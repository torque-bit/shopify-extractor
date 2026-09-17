'use strict';

const express = require('express');
const dns = require('node:dns').promises;
const net = require('node:net');
const path = require('node:path');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');

const UPSTREAM_CONCURRENCY = clampInt(process.env.UPSTREAM_CONCURRENCY, 1, 6, 2);
const UPSTREAM_MIN_INTERVAL_MS = clampInt(process.env.UPSTREAM_MIN_INTERVAL_MS, 0, 5000, 350);
const UPSTREAM_TIMEOUT_MS = clampInt(process.env.UPSTREAM_TIMEOUT_MS, 2000, 60000, 15000);
const UPSTREAM_RETRIES = clampInt(process.env.UPSTREAM_RETRIES, 0, 6, 3);
const BARCODE_CACHE_TTL_MS = clampInt(process.env.BARCODE_CACHE_TTL_MS, 60000, 7 * 24 * 60 * 60 * 1000, 24 * 60 * 60 * 1000);
const MAX_HANDLES_PER_BATCH = clampInt(process.env.MAX_HANDLES_PER_BATCH, 1, 250, 100);
const MAX_CACHE_ENTRIES = clampInt(process.env.MAX_CACHE_ENTRIES, 100, 50000, 10000);

const configuredOrigins = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);

const barcodeCache = new Map();
const throttleStates = new Map();

app.disable('x-powered-by');
app.use(express.json({ limit: '128kb' }));
app.use(corsMiddleware);
app.use(express.static(PUBLIC_DIR, {
    etag: true,
    maxAge: process.env.NODE_ENV === 'production' ? '5m' : 0
}));

app.get('/api/health', (req, res) => {
    res.json({
        ok: true,
        service: 'shopify-order-builder-api',
        cacheEntries: barcodeCache.size,
        upstreamConcurrency: UPSTREAM_CONCURRENCY,
        upstreamMinIntervalMs: UPSTREAM_MIN_INTERVAL_MS
    });
});

app.get('/api/shopify/catalogue', async (req, res) => {
    try {
        const store = await normalizeAndValidateStore(req.query.store);
        const page = clampInt(req.query.page, 1, 10000, 1);
        const limit = clampInt(req.query.limit, 1, 250, 250);

        const url = new URL('/products.json', store);
        url.searchParams.set('limit', String(limit));
        url.searchParams.set('page', String(page));

        const result = await fetchJsonWithRetry(url.toString(), store);

        res.set('Cache-Control', 'no-store');
        res.status(result.status).json(result.data);
    }
    catch (error) {
        sendApiError(res, error);
    }
});

app.get('/api/shopify/product', async (req, res) => {
    try {
        const store = await normalizeAndValidateStore(req.query.store);
        const handle = validateHandle(req.query.handle);
        const result = await getBarcodeDataForHandle(store, handle);

        res.set('Cache-Control', 'no-store');
        res.json({ ok: true, ...result });
    }
    catch (error) {
        sendApiError(res, error);
    }
});

app.post('/api/shopify/barcodes', async (req, res) => {
    try {
        const store = await normalizeAndValidateStore(req.body?.store);
        const rawHandles = Array.isArray(req.body?.handles) ? req.body.handles : [];
        const handles = [...new Set(rawHandles.map(validateHandle))];

        if (handles.length === 0) {
            return res.json({
                ok: true,
                store,
                results: [],
                stats: emptyBatchStats()
            });
        }

        if (handles.length > MAX_HANDLES_PER_BATCH) {
            const error = new Error(`Too many product handles in one batch. Maximum is ${MAX_HANDLES_PER_BATCH}.`);
            error.statusCode = 400;
            throw error;
        }

        const stats = emptyBatchStats();
        const results = new Array(handles.length);
        let nextIndex = 0;

        const worker = async () => {
            while (true) {
                const index = nextIndex++;
                if (index >= handles.length) return;

                const handle = handles[index];

                try {
                    const result = await getBarcodeDataForHandle(store, handle);
                    results[index] = {
                        handle,
                        ok: true,
                        cached: result.cached,
                        variants: result.variants
                    };

                    stats.successful++;
                    if (result.cached) stats.cacheHits++;
                    else stats.upstreamFetched++;
                    stats.variantsReturned += result.variants.length;
                }
                catch (error) {
                    results[index] = {
                        handle,
                        ok: false,
                        cached: false,
                        variants: [],
                        status: Number(error.upstreamStatus || error.statusCode || 502),
                        error: safeErrorMessage(error)
                    };
                    stats.failed++;
                }
            }
        };

        const workers = Math.min(UPSTREAM_CONCURRENCY, handles.length);
        await Promise.all(Array.from({ length: workers }, worker));

        stats.total = handles.length;

        res.set('Cache-Control', 'no-store');
        res.json({ ok: true, store, results, stats });
    }
    catch (error) {
        sendApiError(res, error);
    }
});

app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use((req, res) => {
    res.status(404).json({ ok: false, error: 'Not found.' });
});

app.use((error, req, res, next) => {
    console.error('Unhandled server error:', error);
    if (res.headersSent) return next(error);
    sendApiError(res, error);
});

app.listen(PORT, () => {
    console.log(`Shopify Order Builder listening on http://localhost:${PORT}`);
    console.log(`Upstream concurrency=${UPSTREAM_CONCURRENCY}, min interval=${UPSTREAM_MIN_INTERVAL_MS}ms, retries=${UPSTREAM_RETRIES}`);
});

function corsMiddleware(req, res, next) {
    const origin = req.headers.origin;

    if (!origin) return next();

    if (!isAllowedOrigin(origin, req)) {
        return res.status(403).json({
            ok: false,
            error: `Origin not allowed: ${origin}. Set ALLOWED_ORIGINS on the backend if this is your GitHub Pages site.`
        });
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
    res.setHeader('Access-Control-Max-Age', '86400');

    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
}

function isAllowedOrigin(origin, req) {
    if (configuredOrigins.length > 0) {
        return configuredOrigins.includes(origin);
    }

    try {
        const url = new URL(origin);
        const hostname = url.hostname.toLowerCase();

        if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
        if (url.protocol === 'https:' && hostname.endsWith('.github.io')) return true;

        const requestHost = String(req.headers.host || '').toLowerCase();
        return requestHost && requestHost === url.host.toLowerCase();
    }
    catch {
        return false;
    }
}

async function getBarcodeDataForHandle(store, handle) {
    const cacheKey = `${store}|${handle}`;
    const cached = getCache(cacheKey);

    if (cached) {
        return { cached: true, variants: cached };
    }

    const url = new URL(`/products/${encodeURIComponent(handle)}.js`, store).toString();
    const result = await fetchJsonWithRetry(url, store);

    if (result.status < 200 || result.status >= 300) {
        const error = new Error(`Shopify returned HTTP ${result.status} for ${handle}.`);
        error.statusCode = 502;
        error.upstreamStatus = result.status;
        throw error;
    }

    const variants = Array.isArray(result.data?.variants)
        ? result.data.variants.map(variant => ({
            id: variant.id,
            sku: String(variant.sku || '').trim().toUpperCase(),
            barcode: variant.barcode ? String(variant.barcode).trim() : ''
        }))
        : [];

    setCache(cacheKey, variants);
    return { cached: false, variants };
}

async function fetchJsonWithRetry(url, storeOrigin) {
    let lastError;

    for (let attempt = 0; attempt <= UPSTREAM_RETRIES; attempt++) {
        try {
            await waitForStoreSlot(storeOrigin);
            const response = await safeFetch(url);
            const status = response.status;

            if (response.ok) {
                const data = await response.json();
                return { status, data };
            }

            const transient = status === 429 || status >= 500;

            if (!transient || attempt >= UPSTREAM_RETRIES) {
                const body = await readSmallBody(response);
                const error = new Error(`Upstream Shopify request failed with HTTP ${status}${body ? `: ${body}` : ''}`);
                error.statusCode = status === 404 ? 404 : 502;
                error.upstreamStatus = status;
                throw error;
            }

            const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
            const backoffMs = retryAfterMs ?? exponentialBackoff(attempt, status === 429 ? 1500 : 750);
            await delay(backoffMs);
        }
        catch (error) {
            lastError = error;

            if (error.upstreamStatus && error.upstreamStatus !== 429 && error.upstreamStatus < 500) {
                throw error;
            }

            if (attempt >= UPSTREAM_RETRIES) throw error;

            await delay(exponentialBackoff(attempt, 900));
        }
    }

    throw lastError || new Error('Shopify request failed.');
}

async function safeFetch(initialUrl) {
    let currentUrl = initialUrl;

    for (let redirectCount = 0; redirectCount <= 5; redirectCount++) {
        await validatePublicUrl(currentUrl);

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

        let response;
        try {
            response = await fetch(currentUrl, {
                method: 'GET',
                redirect: 'manual',
                signal: controller.signal,
                headers: {
                    'Accept': 'application/json, text/javascript, */*;q=0.8',
                    'User-Agent': 'Shopify-Order-Builder/4.0 (+public-product-data)'
                }
            });
        }
        finally {
            clearTimeout(timeout);
        }

        if (![301, 302, 303, 307, 308].includes(response.status)) {
            return response;
        }

        const location = response.headers.get('location');
        if (!location) return response;
        currentUrl = new URL(location, currentUrl).toString();
    }

    const error = new Error('Too many upstream redirects.');
    error.statusCode = 502;
    throw error;
}

async function normalizeAndValidateStore(input) {
    if (!input || typeof input !== 'string') {
        const error = new Error('Shopify store URL is required.');
        error.statusCode = 400;
        throw error;
    }

    let parsed;
    try {
        parsed = new URL(input.trim());
    }
    catch {
        const error = new Error('Invalid Shopify store URL.');
        error.statusCode = 400;
        throw error;
    }

    if (parsed.protocol !== 'https:') {
        const error = new Error('Shopify store URL must use HTTPS.');
        error.statusCode = 400;
        throw error;
    }

    if (parsed.username || parsed.password) {
        const error = new Error('Store URL must not contain credentials.');
        error.statusCode = 400;
        throw error;
    }

    parsed.pathname = '/';
    parsed.search = '';
    parsed.hash = '';

    const origin = parsed.origin;
    await validatePublicUrl(origin);
    return origin;
}

function validateHandle(value) {
    const handle = String(value || '').trim();

    if (!handle || handle.length > 200 || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(handle)) {
        const error = new Error(`Invalid Shopify product handle: ${handle || '(empty)'}`);
        error.statusCode = 400;
        throw error;
    }

    return handle;
}

async function validatePublicUrl(value) {
    const url = new URL(value);

    if (url.protocol !== 'https:') {
        const error = new Error('Only HTTPS upstream URLs are allowed.');
        error.statusCode = 400;
        throw error;
    }

    const hostname = url.hostname.toLowerCase();

    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
        const error = new Error('Private/local upstream hosts are not allowed.');
        error.statusCode = 400;
        throw error;
    }

    if (net.isIP(hostname)) {
        if (isPrivateOrReservedIp(hostname)) {
            const error = new Error('Private/reserved upstream IP addresses are not allowed.');
            error.statusCode = 400;
            throw error;
        }
        return;
    }

    let addresses;
    try {
        addresses = await dns.lookup(hostname, { all: true, verbatim: true });
    }
    catch {
        const error = new Error(`Unable to resolve upstream host: ${hostname}`);
        error.statusCode = 400;
        throw error;
    }

    if (!addresses.length || addresses.some(entry => isPrivateOrReservedIp(entry.address))) {
        const error = new Error('Upstream host resolves to a private/reserved address.');
        error.statusCode = 400;
        throw error;
    }
}

function isPrivateOrReservedIp(address) {
    if (net.isIPv4(address)) {
        const [a, b, c] = address.split('.').map(Number);

        return (
            a === 0 ||
            a === 10 ||
            a === 127 ||
            (a === 100 && b >= 64 && b <= 127) ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 0 && c === 0) ||
            (a === 192 && b === 0 && c === 2) ||
            (a === 192 && b === 168) ||
            (a === 198 && (b === 18 || b === 19)) ||
            (a === 198 && b === 51 && c === 100) ||
            (a === 203 && b === 0 && c === 113) ||
            a >= 224
        );
    }

    if (net.isIPv6(address)) {
        const normalized = address.toLowerCase();
        if (normalized === '::' || normalized === '::1') return true;
        if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
        if (/^fe[89ab]/.test(normalized)) return true;
        if (normalized.startsWith('2001:db8:')) return true;

        if (normalized.startsWith('::ffff:')) {
            const mapped = normalized.slice('::ffff:'.length);
            if (net.isIPv4(mapped)) return isPrivateOrReservedIp(mapped);
        }
    }

    return false;
}

async function waitForStoreSlot(storeOrigin) {
    let state = throttleStates.get(storeOrigin);

    if (!state) {
        state = { nextAt: 0, chain: Promise.resolve() };
        throttleStates.set(storeOrigin, state);
    }

    let release;
    const currentTurn = new Promise(resolve => { release = resolve; });
    const previousTurn = state.chain;
    state.chain = previousTurn.then(() => currentTurn);

    await previousTurn;

    try {
        const waitMs = Math.max(0, state.nextAt - Date.now());
        if (waitMs > 0) await delay(waitMs);
        state.nextAt = Date.now() + UPSTREAM_MIN_INTERVAL_MS;
    }
    finally {
        release();
    }
}

function getCache(key) {
    const entry = barcodeCache.get(key);
    if (!entry) return null;

    if (entry.expiresAt <= Date.now()) {
        barcodeCache.delete(key);
        return null;
    }

    return entry.variants;
}

function setCache(key, variants) {
    if (barcodeCache.size >= MAX_CACHE_ENTRIES) {
        const firstKey = barcodeCache.keys().next().value;
        if (firstKey) barcodeCache.delete(firstKey);
    }

    barcodeCache.set(key, {
        expiresAt: Date.now() + BARCODE_CACHE_TTL_MS,
        variants
    });
}

function emptyBatchStats() {
    return {
        total: 0,
        successful: 0,
        failed: 0,
        cacheHits: 0,
        upstreamFetched: 0,
        variantsReturned: 0
    };
}

function parseRetryAfter(value) {
    if (!value) return null;

    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);

    const timestamp = Date.parse(value);
    if (!Number.isNaN(timestamp)) return Math.max(0, timestamp - Date.now());

    return null;
}

function exponentialBackoff(attempt, baseMs) {
    const cappedAttempt = Math.min(attempt, 6);
    const jitter = Math.floor(Math.random() * 350);
    return Math.min(30000, baseMs * (2 ** cappedAttempt) + jitter);
}

async function readSmallBody(response) {
    try {
        const text = await response.text();
        return text.replace(/\s+/g, ' ').trim().slice(0, 200);
    }
    catch {
        return '';
    }
}

function sendApiError(res, error) {
    const status = Number(error.statusCode || 500);
    if (status >= 500) console.error(error);

    res.status(status).json({
        ok: false,
        error: safeErrorMessage(error),
        upstreamStatus: error.upstreamStatus || undefined
    });
}

function safeErrorMessage(error) {
    if (error?.name === 'AbortError') return 'Upstream Shopify request timed out.';
    return String(error?.message || 'Unexpected server error.').slice(0, 500);
}

function clampInt(value, min, max, fallback) {
    const number = Number.parseInt(value, 10);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
