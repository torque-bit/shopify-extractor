'use strict';

const express = require('express');
const dns = require('node:dns').promises;
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');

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
const SHOPIFY_SESSION_TTL_MS = clampInt(process.env.SHOPIFY_SESSION_TTL_MS, 5 * 60 * 1000, 24 * 60 * 60 * 1000, 4 * 60 * 60 * 1000);
const MAX_SHOPIFY_SESSIONS = clampInt(process.env.MAX_SHOPIFY_SESSIONS, 1, 500, 50);

const configuredOrigins = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);

const barcodeCache = new Map();
const throttleStates = new Map();
// Authenticated Shopify cookies are held in memory only. They are never logged or persisted.
const shopifySessions = new Map();
const loginAttemptWindows = new Map();

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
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
        activeShopifySessions: shopifySessions.size,
        upstreamConcurrency: UPSTREAM_CONCURRENCY,
        upstreamMinIntervalMs: UPSTREAM_MIN_INTERVAL_MS
    });
});

app.post('/api/shopify/login', async (req, res) => {
    try {
        enforceLoginRateLimit(req.ip || req.socket.remoteAddress || 'unknown');
        const store = await normalizeAndValidateStore(req.body?.store);
        const email = String(req.body?.email || '').trim();
        const password = String(req.body?.password || '');

        if (!email || !password || email.length > 320 || password.length > 1024) {
            const error = new Error('Enter your wholesale account email and password.');
            error.statusCode = 400;
            throw error;
        }

        const session = await loginToClassicShopify(store, email, password);
        const sessionId = crypto.randomBytes(32).toString('hex');

        if (shopifySessions.size >= MAX_SHOPIFY_SESSIONS) {
            const oldestKey = shopifySessions.keys().next().value;
            if (oldestKey) shopifySessions.delete(oldestKey);
        }

        shopifySessions.set(sessionId, {
            store,
            cookies: session.cookies,
            cacheScope: sessionId,
            expiresAt: Date.now() + SHOPIFY_SESSION_TTL_MS
        });

        res.set('Cache-Control', 'no-store');
        res.json({
            ok: true,
            sessionId,
            expiresAt: Date.now() + SHOPIFY_SESSION_TTL_MS,
            message: 'Wholesale login accepted for this temporary server session.'
        });
    }
    catch (error) {
        sendApiError(res, error);
    }
});

app.post('/api/shopify/logout', (req, res) => {
    const sessionId = String(req.headers['x-shopify-session'] || '');
    if (sessionId) shopifySessions.delete(sessionId);
    res.json({ ok: true });
});

app.get('/api/shopify/catalogue', async (req, res) => {
    try {
        const store = await normalizeAndValidateStore(req.query.store);
        const page = clampInt(req.query.page, 1, 10000, 1);
        const limit = clampInt(req.query.limit, 1, 250, 250);

        const url = new URL('/products.json', store);
        url.searchParams.set('limit', String(limit));
        url.searchParams.set('page', String(page));

        const session = getShopifySession(req, store);
        const result = await fetchJsonWithRetry(url.toString(), store, session);

        res.set('Cache-Control', 'no-store');
        res.status(result.status).json(result.data);
    }
    catch (error) {
        sendApiError(res, error);
    }
});

app.get('/api/safestyle/public-catalogue', async (req, res) => {
    try {
        const store = await normalizeAndValidateStore(req.query.store);
        const hostname = new URL(store).hostname.toLowerCase();
        if (hostname !== 'wholesale.safestyle.com.au') {
            const error = new Error('The SafeStyle public catalogue fallback is only enabled for wholesale.safestyle.com.au.');
            error.statusCode = 400;
            throw error;
        }
        const products = await scrapeSafeStylePublicCatalogue(store);
        if (!products.length) {
            const error = new Error('SafeStyle public pages were reached, but no product records could be extracted. The page structure may have changed or access may be restricted.');
            error.statusCode = 502;
            throw error;
        }
        res.set('Cache-Control', 'no-store');
        res.json({
            ok: true,
            store,
            source: 'PUBLIC_CATALOGUE',
            sourceLabel: 'PUBLIC CATALOGUE — NOT WHOLESALE PORTAL DATA',
            wholesaleAuthenticated: false,
            products
        });
    } catch (error) {
        sendApiError(res, error);
    }
});

app.get('/api/shopify/product', async (req, res) => {
    try {
        const store = await normalizeAndValidateStore(req.query.store);
        const handle = validateHandle(req.query.handle);
        const session = getShopifySession(req, store);
        const result = await getBarcodeDataForHandle(store, handle, session);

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
        const session = getShopifySession(req, store);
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
                    const result = await getBarcodeDataForHandle(store, handle, session);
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

function normaliseOrigin(value) {
    try {
        const parsed = new URL(String(value || '').trim());
        if (!['http:', 'https:'].includes(parsed.protocol)) return '';
        return parsed.origin;
    } catch {
        return '';
    }
}

function corsMiddleware(req, res, next) {
    const requestOrigin = req.headers.origin;

    // Same-origin requests do not need CORS headers. Requests without an
    // Origin header are also valid (health checks, server-to-server calls).
    if (!requestOrigin) {
        if (req.method === 'OPTIONS') return res.sendStatus(204);
        return next();
    }

    const origin = normaliseOrigin(requestOrigin);
    if (!origin || !isAllowedOrigin(origin, req)) {
        return res.status(403).json({
            ok: false,
            error: `CORS blocked this website origin (${requestOrigin}). Add the exact website origin to ALLOWED_ORIGINS on the backend, without a path or trailing slash.`
        });
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, X-Shopify-Session');
    res.setHeader('Access-Control-Max-Age', '86400');

    // The app uses an explicit temporary session header, not cross-origin
    // browser cookies, so Access-Control-Allow-Credentials is intentionally
    // not enabled.
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    return next();
}

function isAllowedOrigin(origin, req) {
    const normalisedConfigured = configuredOrigins
        .map(normaliseOrigin)
        .filter(Boolean);

    if (normalisedConfigured.length > 0) {
        return normalisedConfigured.includes(origin);
    }

    try {
        const url = new URL(origin);
        const hostname = url.hostname.toLowerCase();

        if (hostname === 'localhost' || hostname === '127.0.0.1') return true;

        // Same-host deployments (the recommended Render setup) are allowed.
        const requestHost = String(req.headers.host || '').toLowerCase();
        return requestHost && requestHost === url.host.toLowerCase();
    } catch {
        return false;
    }
}

function enforceLoginRateLimit(clientIp) {
    const now = Date.now();
    const windowMs = 15 * 60 * 1000;
    const maxAttempts = 8;
    const existing = loginAttemptWindows.get(clientIp);

    if (!existing || now - existing.startedAt >= windowMs) {
        loginAttemptWindows.set(clientIp, { startedAt: now, attempts: 1 });
        return;
    }

    if (existing.attempts >= maxAttempts) {
        const error = new Error('Too many login attempts. Wait 15 minutes before trying again.');
        error.statusCode = 429;
        throw error;
    }

    existing.attempts++;
}

function getShopifySession(req, store) {
    const sessionId = String(req.headers['x-shopify-session'] || '').trim();
    if (!sessionId) return null;

    const session = shopifySessions.get(sessionId);
    if (!session) {
        const error = new Error('Your wholesale login session has expired. Please log in again.');
        error.statusCode = 401;
        throw error;
    }

    if (session.expiresAt <= Date.now()) {
        shopifySessions.delete(sessionId);
        const error = new Error('Your wholesale login session has expired. Please log in again.');
        error.statusCode = 401;
        throw error;
    }

    if (session.store !== store) {
        const error = new Error('This login session belongs to a different Shopify store. Please log in to the selected store.');
        error.statusCode = 403;
        throw error;
    }

    session.expiresAt = Date.now() + SHOPIFY_SESSION_TTL_MS;
    return session;
}

function storeResponseCookies(response, session, responseUrl) {
    if (!session || !responseUrl || new URL(responseUrl).origin !== session.store) return;
    let cookies = [];
    if (typeof response.headers.getSetCookie === 'function') {
        cookies = response.headers.getSetCookie();
    } else {
        const combined = response.headers.get('set-cookie');
        if (combined) cookies = [combined];
    }

    for (const cookie of cookies) {
        const first = String(cookie).split(';', 1)[0];
        const separator = first.indexOf('=');
        if (separator <= 0) continue;
        const name = first.slice(0, separator).trim();
        const value = first.slice(separator + 1).trim();
        if (!name) continue;
        if (/max-age=0|expires=Thu, 01 Jan 1970/i.test(cookie)) {
            session.cookies.delete(name);
        } else {
            session.cookies.set(name, value);
        }
    }
}

function extractFormInputs(html) {
    const forms = String(html || '').match(/<form\b[^>]*>[\s\S]*?<\/form>/gi) || [];
    const loginForm = forms.find(form =>
        /customer\[email\]/i.test(form) &&
        /customer\[password\]/i.test(form)
    );

    if (!loginForm) return null;

    const formTag = loginForm.match(/^<form\b([^>]*)>/i);
    const actionMatch = formTag?.[1]?.match(/\baction\s*=\s*["']([^"']+)["']/i);
    const methodMatch = formTag?.[1]?.match(/\bmethod\s*=\s*["']([^"']+)["']/i);
    const action = actionMatch ? actionMatch[1] : '/account/login';
    const method = methodMatch ? methodMatch[1].toUpperCase() : 'POST';

    const fields = new URLSearchParams();
    const inputRegex = /<input\b([^>]*)>/gi;
    let match;
    while ((match = inputRegex.exec(loginForm)) !== null) {
        const attrs = match[1];
        const name = attrs.match(/\bname\s*=\s*["']([^"']+)["']/i)?.[1];
        if (!name) continue;
        const value = attrs.match(/\bvalue\s*=\s*["']([^"']*)["']/i)?.[1] || '';
        const type = attrs.match(/\btype\s*=\s*["']([^"']+)["']/i)?.[1] || 'text';
        if (type.toLowerCase() === 'hidden') fields.set(name, value);
    }

    return { action, method, fields };
}

function isHumanVerificationPage(html, responseUrl = '') {
    const source = String(html || '').toLowerCase();
    const url = String(responseUrl || '').toLowerCase();

    return (
        url.includes('/cdn-cgi/challenge') ||
        source.includes('cf-turnstile') ||
        source.includes('challenges.cloudflare.com/turnstile') ||
        source.includes('cf-chl-') ||
        source.includes('verify you are human') ||
        source.includes('checking your browser') ||
        source.includes('cloudflare ray id')
    );
}

async function scrapeSafeStylePublicCatalogue(store) {
    const headers = {
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'User-Agent': 'Mozilla/5.0 (compatible; ProductCatalogueReader/1.0)',
        'Accept-Language': 'en-AU,en;q=0.9'
    };
    const homepageUrl = new URL('/', store).toString();
    const homepageResponse = await fetchWithTimeout(homepageUrl, { headers }, UPSTREAM_TIMEOUT_MS);
    if (!homepageResponse.ok) {
        const error = new Error(`SafeStyle public homepage returned HTTP ${homepageResponse.status}.`);
        error.statusCode = 502;
        error.upstreamStatus = homepageResponse.status;
        throw error;
    }
    const homepageHtml = await homepageResponse.text();
    if (isHumanVerificationPage(homepageHtml, homepageResponse.url || homepageUrl)) {
        const error = new Error('SafeStyle public catalogue is currently showing Cloudflare human verification to the server. Open the portal in your browser or request an approved catalogue/API feed.');
        error.statusCode = 422;
        error.code = 'HUMAN_VERIFICATION_REQUIRED';
        throw error;
    }

    const collectionUrls = new Set([new URL('/collections/all', store).toString()]);
    for (const match of homepageHtml.matchAll(/href\s*=\s*["']([^"']*\/collections\/[^"'#?]+)["']/gi)) {
        try {
            const url = new URL(decodeHtml(match[1]), store);
            if (url.origin === store && !/\/collections\/(?:all|frontpage)\/products/i.test(url.pathname)) {
                collectionUrls.add(url.toString());
            }
        } catch (_) { /* ignore malformed links */ }
    }

    const productUrls = new Set();
    const maxCollectionPages = 12;
    for (const collectionUrl of [...collectionUrls].slice(0, 80)) {
        for (let page = 1; page <= maxCollectionPages; page++) {
            const pageUrl = new URL(collectionUrl);
            if (page > 1) pageUrl.searchParams.set('page', String(page));
            const response = await fetchWithTimeout(pageUrl.toString(), { headers }, UPSTREAM_TIMEOUT_MS);
            if (!response.ok) break;
            const html = await response.text();
            const links = [...html.matchAll(/href\s*=\s*["']([^"']*\/products\/[^"'?#]+)["']/gi)];
            let addedOnPage = 0;
            for (const link of links) {
                try {
                    const url = new URL(decodeHtml(link[1]), store);
                    if (url.origin !== store) continue;
                    const clean = `${url.origin}${url.pathname}`;
                    if (!productUrls.has(clean)) {
                        productUrls.add(clean);
                        addedOnPage++;
                    }
                } catch (_) { /* ignore malformed links */ }
            }
            if (page > 1 && addedOnPage === 0) break;
        }
        if (collectionUrl.includes('/collections/all') && productUrls.size > 0) break;
    }

    // The homepage may contain featured product links even when collection
    // pages are hidden or have a different theme structure.
    for (const link of homepageHtml.matchAll(/href\s*=\s*["']([^"']*\/products\/[^"'?#]+)["']/gi)) {
        try {
            const url = new URL(decodeHtml(link[1]), store);
            if (url.origin === store) productUrls.add(`${url.origin}${url.pathname}`);
        } catch (_) { /* ignore */ }
    }

    const urls = [...productUrls].slice(0, 400);
    const products = [];
    let next = 0;
    const worker = async () => {
        while (next < urls.length) {
            const url = urls[next++];
            try {
                const response = await fetchWithTimeout(url, { headers }, UPSTREAM_TIMEOUT_MS);
                if (!response.ok) continue;
                const html = await response.text();
                const product = extractSafeStylePublicProduct(html, url);
                if (product) products.push(product);
            } catch (_) { /* skip individual public product pages */ }
        }
    };
    await Promise.all(Array.from({ length: Math.min(4, urls.length) }, worker));
    products.sort((a, b) => a.title.localeCompare(b.title));
    return products;
}

function extractSafeStylePublicProduct(html, productUrl) {
    const decoded = String(html || '');
    const jsonBlocks = [];
    for (const match of decoded.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
        try { jsonBlocks.push(JSON.parse(match[1].trim())); } catch (_) { /* ignore invalid JSON-LD */ }
    }
    const findProduct = value => {
        if (!value) return null;
        if (Array.isArray(value)) {
            for (const item of value) { const found = findProduct(item); if (found) return found; }
            return null;
        }
        if (typeof value !== 'object') return null;
        const type = value['@type'];
        if (type === 'Product' || (Array.isArray(type) && type.includes('Product'))) return value;
        if (value['@graph']) return findProduct(value['@graph']);
        for (const child of Object.values(value)) {
            if (child && typeof child === 'object') { const found = findProduct(child); if (found) return found; }
        }
        return null;
    };
    const structured = jsonBlocks.map(findProduct).find(Boolean);
    let embeddedProduct = null;
    for (const match of decoded.matchAll(/<script[^>]*(?:id=["']ProductJson[^"']*["']|data-product-json)[^>]*>([\s\S]*?)<\/script>/gi)) {
        try { const candidate = JSON.parse(match[1].trim()); if (candidate && (candidate.variants || candidate.title)) { embeddedProduct = candidate; break; } } catch (_) { /* ignore */ }
    }
    const title = decodeHtml(embeddedProduct?.title || structured?.name || extractMeta(decoded, 'og:title') || extractTitle(decoded));
    if (!title) return null;
    const handle = new URL(productUrl).pathname.split('/').filter(Boolean).pop() || '';
    const offersRaw = structured?.offers;
    const offers = Array.isArray(offersRaw) ? offersRaw : (offersRaw ? [offersRaw] : []);
    const variants = Array.isArray(embeddedProduct?.variants) ? embeddedProduct.variants.map(variant => ({
        id: variant.id || '', title: decodeHtml(variant.public_title || variant.title || 'Default'),
        sku: String(variant.sku || '').trim(), barcode: String(variant.barcode || '').trim(),
        price: variant.price != null ? Number(variant.price) / (Number(variant.price) > 100 ? 100 : 1) : null,
        compare_at_price: variant.compare_at_price != null ? Number(variant.compare_at_price) / (Number(variant.compare_at_price) > 100 ? 100 : 1) : null,
        inventory_quantity: null, available: typeof variant.available === 'boolean' ? variant.available : null, inventory_policy: ''
    })) : offers.map((offer, index) => ({
        id: '', title: decodeHtml(offer.name || (offers.length > 1 ? `Variant ${index + 1}` : 'Default')),
        sku: String(offer.sku || structured?.sku || '').trim(), barcode: '', price: null, compare_at_price: null,
        inventory_quantity: null, available: null, inventory_policy: ''
    }));
    const firstPrice = variants.find(variant => variant.price != null)?.price ?? offers.find(offer => offer.price != null)?.price ?? structured?.offers?.price ?? null;
    if (!variants.length) {
        variants.push({ id: '', title: 'Public listing', sku: String(structured?.sku || '').trim(), barcode: '', price: null, compare_at_price: null, inventory_quantity: null, available: null, inventory_policy: '' });
    }
    const price = firstPrice != null && Number.isFinite(Number(firstPrice)) ? Number(firstPrice) : null;
    const image = Array.isArray(structured?.image) ? structured.image[0] : (structured?.image || extractMeta(decoded, 'og:image') || '');
    return {
        id: '',
        title,
        handle,
        vendor: decodeHtml(embeddedProduct?.vendor || structured?.brand?.name || structured?.brand || 'SafeStyle'),
        image: image ? { src: image } : null,
        variants: variants.map(variant => ({ ...variant, price: variant.price ?? price })),
        dataSource: 'PUBLIC_CATALOGUE',
        sourceLabel: 'PUBLIC CATALOGUE — NOT WHOLESALE PORTAL DATA',
        productUrl,
        publicPrice: price
    };
}

function extractMeta(html, property) {
    const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = [
        new RegExp(`<meta[^>]+property=["']${escaped}["'][^>]+content=["']([^"']*)["']`, 'i'),
        new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+property=["']${escaped}["']`, 'i')
    ];
    for (const pattern of patterns) { const match = html.match(pattern); if (match) return decodeHtml(match[1]); }
    return '';
}
function extractTitle(html) {
    return decodeHtml((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s*[|–-]\s*SafeStyle.*$/i, '').trim();
}
async function fetchWithTimeout(url, options, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try { return await fetch(url, { ...options, signal: controller.signal, redirect: 'follow' }); }
    finally { clearTimeout(timer); }
}

function decodeHtml(value) {
    return String(value || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).trim();
}

async function loginToClassicShopify(store, email, password) {
    if (new URL(store).hostname.toLowerCase() === 'wholesale.safestyle.com.au') {
        const error = new Error('SafeStyle uses a custom wholesale portal login, not the standard Shopify /account/login flow. This extractor will not submit your credentials to an assumed login endpoint. Use the normal SafeStyle portal for sign-in; an approved SafeStyle API or documented integration is required to retrieve account-specific wholesale prices and stock.');
        error.statusCode = 422;
        error.code = 'SAFESTYLE_CUSTOM_LOGIN_REQUIRED';
        throw error;
    }
    const session = { store, cookies: new Map(), expiresAt: Date.now() + SHOPIFY_SESSION_TTL_MS };
    const loginPageUrl = new URL('/account/login', store).toString();
    const pageResponse = await safeFetch(loginPageUrl, session);

    if (!pageResponse.ok) {
        const error = new Error(`Shopify login page returned HTTP ${pageResponse.status}. The store may require a different login flow or block automated access.`);
        error.statusCode = 502;
        error.upstreamStatus = pageResponse.status;
        throw error;
    }

    const html = await pageResponse.text();

    // Cloudflare Turnstile / challenge pages must be completed by a person
    // in the supplier's own browser. Do not attempt to bypass the challenge.
    if (isHumanVerificationPage(html, pageResponse.url || loginPageUrl)) {
        const error = new Error(
            'SafeStyle is showing Cloudflare human verification (Turnstile). The automated server login cannot complete this check. Please sign in through the normal SafeStyle website, or ask SafeStyle for an approved API/integration or automation access method.'
        );
        error.statusCode = 422;
        error.code = 'HUMAN_VERIFICATION_REQUIRED';
        throw error;
    }

    const form = extractFormInputs(html);
    if (!form) {
        const error = new Error('A classic Shopify email/password login form was not found. This store may use new customer accounts, one-time codes, SSO, CAPTCHA or another protected login method. This login method cannot complete that flow.');
        error.statusCode = 422;
        throw error;
    }

    form.fields.set('form_type', 'customer_login');
    form.fields.set('utf8', '✓');
    form.fields.set('customer[email]', email);
    form.fields.set('customer[password]', password);

    const actionUrl = new URL(form.action, loginPageUrl).toString();
    if (new URL(actionUrl).origin !== store) {
        const error = new Error('This store redirects login to an external identity provider. Use its approved sign-in integration; external SSO login is not handled by this classic Shopify login flow.');
        error.statusCode = 422;
        throw error;
    }
    await validatePublicUrl(actionUrl);

    const loginResponse = await safeFetch(actionUrl, session, {
        method: form.method === 'GET' ? 'GET' : 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Origin': store,
            'Referer': loginPageUrl
        },
        body: form.method === 'GET' ? undefined : form.fields.toString(),
        followRedirects: false
    });

    // Shopify classic login usually redirects to /account on success.
    let finalResponse = loginResponse;
    let redirects = 0;
    while ([301, 302, 303, 307, 308].includes(finalResponse.status) && redirects < 5) {
        const location = finalResponse.headers.get('location');
        if (!location) break;
        const nextUrl = new URL(location, actionUrl).toString();
        await validatePublicUrl(nextUrl);
        const nextMethod = [301, 302, 303].includes(finalResponse.status) ? 'GET' : form.method;
        finalResponse = await safeFetch(nextUrl, session, {
            method: nextMethod,
            headers: { 'Referer': actionUrl }
        });
        redirects++;
    }

    const resultHtml = await finalResponse.text();
    const stillLoginForm = /customer\[password\]/i.test(resultHtml) &&
        (/account\/login/i.test(finalResponse.url || '') || /incorrect|invalid|could not find an account|password/i.test(resultHtml));
    const hasSessionCookie = [...session.cookies.keys()].some(name =>
        /secure_customer_sig|_secure_session_id|customer_authentication_token|_shopify_s|_shopify_y/i.test(name)
    );
    const appearsLoggedIn = /account\/logout|customer_logout_link|log out|sign out/i.test(resultHtml);

    if (stillLoginForm || (!hasSessionCookie && !appearsLoggedIn)) {
        const error = new Error('Shopify did not confirm a successful login. Check the credentials. If the store uses OTP, CAPTCHA, SSO or new customer accounts, this classic login method is not supported.');
        error.statusCode = 401;
        throw error;
    }

    return session;
}

async function getBarcodeDataForHandle(store, handle, session = null) {
    const cacheKey = `${store}|${session?.cacheScope || 'public'}|${handle}`;
    const cached = getCache(cacheKey);

    if (cached) {
        return { cached: true, variants: cached };
    }

    const url = new URL(`/products/${encodeURIComponent(handle)}.js`, store).toString();
    const result = await fetchJsonWithRetry(url, store, session);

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

async function fetchJsonWithRetry(url, storeOrigin, session = null) {
    let lastError;

    for (let attempt = 0; attempt <= UPSTREAM_RETRIES; attempt++) {
        try {
            await waitForStoreSlot(storeOrigin);
            const response = await safeFetch(url, session);
            const status = response.status;

            if (response.ok) {
                const contentType = String(response.headers.get('content-type') || '').toLowerCase();
                const bodyText = await response.text();
                let data;

                try {
                    data = JSON.parse(bodyText);
                } catch {
                    const looksLikeLogin = /account\/login|customer\[password\]|sign in|log in/i.test(bodyText);
                    const error = new Error(
                        looksLikeLogin
                            ? 'Shopify returned a login page instead of product JSON. Connect to this wholesale store using the login panel, then try again.'
                            : `Shopify returned a non-JSON response${contentType ? ` (${contentType})` : ''}. The store may require an authorised login or may be blocking automated requests.`
                    );
                    error.statusCode = 401;
                    error.upstreamStatus = status;
                    throw error;
                }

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

async function safeFetch(initialUrl, session = null, initialOptions = {}) {
    let currentUrl = initialUrl;

    const followRedirects = initialOptions.followRedirects !== false;
    const fetchOptions = { ...initialOptions };
    delete fetchOptions.followRedirects;

    for (let redirectCount = 0; redirectCount <= 5; redirectCount++) {
        await validatePublicUrl(currentUrl);

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

        let response;
        try {
            const headers = {
                'Accept': 'application/json, text/javascript, */*;q=0.8',
                'User-Agent': 'Shopify-Order-Builder/5.0 (+authorised-storefront-session)',
                ...(initialOptions.headers || {})
            };
            // Never forward a store's cookies to a different host during redirects.
            if (session?.cookies?.size && new URL(currentUrl).origin === session.store) {
                const cookieHeader = [...session.cookies.entries()]
                    .map(([name, value]) => `${name}=${value}`).join('; ');
                headers.Cookie = cookieHeader;
            }

            response = await fetch(currentUrl, {
                ...fetchOptions,
                method: fetchOptions.method || 'GET',
                redirect: 'manual',
                signal: controller.signal,
                headers
            });

            storeResponseCookies(response, session, currentUrl);
        }
        finally {
            clearTimeout(timeout);
        }

        if (![301, 302, 303, 307, 308].includes(response.status) || !followRedirects) {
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
