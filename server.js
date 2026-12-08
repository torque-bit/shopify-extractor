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

// SafeStyle public catalogue. This endpoint deliberately does not attempt
// portal authentication, Cloudflare solving, or account-cookie extraction.
app.get('/api/safestyle/catalogue', async (req, res) => {
    try {
        const pageUrl = 'https://wholesale.safestyle.com.au/collections/shop-all';
        const pageResponse = await fetchWithTimeout(pageUrl, {
            headers: { 'Accept': 'text/html,application/xhtml+xml' }
        });
        if (!pageResponse.ok) {
            const error = new Error(`SafeStyle public catalogue returned HTTP ${pageResponse.status}.`);
            error.statusCode = 502;
            throw error;
        }
        const html = await pageResponse.text();
        const products = parseSafeStyleCollection(html);
        if (!products.length) {
            const error = new Error('SafeStyle catalogue page loaded, but no product cards could be recognised.');
            error.statusCode = 502;
            throw error;
        }

        // The public stock feed currently exposes subsidiary=2. Its mapping
        // to the user's selected wholesale account has not been verified.
        let availability = {};
        let stockSource = 'PUBLIC STOCK FEED (subsidiary 2; account mapping unverified)';
        try {
            const stockResponse = await fetchWithTimeout('https://wholesale.safestyle.com.au/api/portal/public-stock?subsidiary=2', {
                headers: { 'Accept': 'application/json' }
            });
            if (stockResponse.ok) {
                const stockData = await stockResponse.json();
                availability = stockData?.availability && typeof stockData.availability === 'object'
                    ? stockData.availability : {};
            } else {
                stockSource = 'PUBLIC CATALOGUE ONLY (stock feed unavailable)';
            }
        } catch (_) {
            stockSource = 'PUBLIC CATALOGUE ONLY (stock feed unavailable)';
        }

        for (const product of products) {
            const raw = availability[product.sku];
            product.publicAvailability = raw === 1 ? 'IN STOCK'
                : raw === 0 ? 'OUT OF STOCK'
                : (typeof raw === 'string' && raw.startsWith('d:') ? `EXPECTED ${raw.slice(2)}` : 'NOT AVAILABLE');
            product.stockAvailable = raw === 1;
            product.stockSource = raw === undefined ? 'NOT AVAILABLE' : stockSource;
            // Keep Shopify-compatible shape for the existing SKU matching UI.
            product.vendor = 'SafeStyle';
            product.variants = [{
                id: null,
                title: 'Default',
                sku: product.sku,
                barcode: '',
                price: '0',
                compare_at_price: product.rrp || null,
                available: raw === 1,
                inventory_quantity: raw === 1 ? 1 : 0,
                option1: '', option2: '', option3: ''
            }];
        }

        res.set('Cache-Control', 'no-store');
        res.json({
            ok: true,
            source: 'PUBLIC CATALOGUE',
            stockSource,
            selectedAccount: String(req.query.account || ''),
            accountMappingVerified: false,
            products
        });
    } catch (error) {
        sendApiError(res, error);
    }
});

function parseSafeStyleCollection(html) {
    const output = [];
    const seen = new Set();
    const nameRe = /<div[^>]*class=["'][^"']*collection-widget-product-name[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;
    let match;
    while ((match = nameRe.exec(html))) {
        const before = html.slice(Math.max(0, match.index - 7000), match.index);
        const after = html.slice(match.index, Math.min(html.length, match.index + 5000));
        const skuMatch = after.match(/class=["'][^"']*collection-widget-product-sku[^"']*["'][^>]*>\s*SKU:\s*([^<\s]+)/i);
        const name = decodeHtmlText(match[1]);
        if (!skuMatch || !name) continue;
        const sku = decodeHtmlText(skuMatch[1]).trim();
        if (!sku || seen.has(sku)) continue;
        seen.add(sku);
        const hrefs = [...before.matchAll(/href=["'](https:\/\/wholesale\.safestyle\.com\.au\/products\/[^"']+|\/products\/[^"']+)["']/gi)];
        const href = hrefs.length ? hrefs[hrefs.length - 1][1] : '';
        const imageMatches = [...before.matchAll(/<img[^>]+class=["'][^"']*collection-widget-product-image[^"']*["'][^>]+src=["']([^"']+)["']/gi)];
        const imageMatch = imageMatches.length ? imageMatches[imageMatches.length - 1]
            : before.match(/<img[^>]+src=["']([^"']+)["'][^>]+class=["'][^"']*collection-widget-product-image/i);
        const rrpMatch = after.match(/collection-widget-product-rrp[^>]*>\s*RRP\s*\$?([0-9,.]+)/i);
        const idMatch = after.match(/data-product-id=["'](\d+)["']/i);
        const handleMatch = href.match(/\/products\/([^/?#]+)/i);
        output.push({
            id: idMatch ? Number(idMatch[1]) : null,
            title: name,
            handle: handleMatch ? handleMatch[1] : '',
            sku,
            image: imageMatch ? absoluteSafeStyleUrl(imageMatch[1]) : '',
            rrp: rrpMatch ? Number(rrpMatch[1].replace(/,/g, '')) : 0,
            url: href ? absoluteSafeStyleUrl(href) : ''
        });
    }
    return output;
}

function decodeHtmlText(value) {
    return String(value || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
        .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/\s+/g, ' ').trim();
}

function absoluteSafeStyleUrl(value) {
    try {
        const url = new URL(String(value || ''), 'https://wholesale.safestyle.com.au');
        if (url.origin !== 'https://wholesale.safestyle.com.au' && url.hostname !== 'assets.safestyle.com.au') return '';
        return url.toString();
    } catch { return ''; }
}

async function fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
        return await fetch(url, { ...options, signal: controller.signal, redirect: 'follow' });
    } finally {
        clearTimeout(timer);
    }
}

app.post('/api/safestyle/barcodes', async (req, res) => {
    try {
        const handles = [...new Set((Array.isArray(req.body?.handles) ? req.body.handles : [])
            .map(value => String(value || '').trim())
            .filter(value => /^[a-z0-9-]{1,180}$/i.test(value)))].slice(0, 100);
        const results = [];
        for (const handle of handles) {
            try {
                const url = `https://wholesale.safestyle.com.au/products/${encodeURIComponent(handle)}`;
                const response = await fetchWithTimeout(url, { headers: { Accept: 'text/html' } });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const html = await response.text();
                const match = html.match(/Barcode:\s*<\/[^>]+>\s*([^<\s]+)/i)
                    || html.match(/Barcode:\s*([^<\s]+)/i);
                results.push({ handle, barcode: match ? decodeHtmlText(match[1]) : '' });
            } catch (error) {
                results.push({ handle, barcode: '', error: error.message });
            }
        }
        res.set('Cache-Control', 'no-store');
        res.json({ ok: true, results });
    } catch (error) {
        sendApiError(res, error);
    }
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

async function loginToClassicShopify(store, email, password) {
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
