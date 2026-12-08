# Shopify Order Builder V5

A web-based Shopify order builder that keeps the existing HTML/CSS/JavaScript interface and uses a Node.js/Express backend for Shopify catalogue and barcode requests.

## What is included

- Existing Excel upload and SKU matching workflow.
- Existing product table, search, filters, quantity editing, selection and CSV export.
- Existing Shopify cart flow using real Shopify variant IDs.
- Server-side Shopify `/products.json` catalogue requests.
- Server-side `/products/{handle}.js` barcode enrichment.
- Per-product-handle batching, bounded concurrency, throttling, retries and in-memory barcode caching.
- Optional classic Shopify customer email/password login session.
- Login cookies held in server memory only; credentials are not persisted.
- Catalogue network/login/permission errors are reported rather than silently treated as the end of pagination.
- HTTPS-only upstream URL validation and private/reserved IP protection.

## Important login compatibility

The optional login panel supports the **classic Shopify customer account flow** when the store exposes a standard email/password form at `/account/login`.

It cannot automatically complete:
- Shopify new customer accounts that use email one-time codes;
- CAPTCHA or anti-bot challenges;
- SSO/external identity-provider login;
- two-factor flows that require an interactive verification step;
- custom supplier portals with a non-standard authentication process.

Those flows need an approved API or a specifically supported authentication integration. The backend does not bypass supplier access controls.

The login email/password is sent to this application over HTTPS. The server uses it only to attempt the login and does not save it. Shopify session cookies are kept in server memory for up to four hours by default. They are removed when the user logs out, the session expires, or the Render process restarts/sleeps. The browser keeps the temporary session token in memory only; refreshing the page requires logging in again.

## Project structure

```text
shopify-extractor/
├── server.js
├── package.json
├── render.yaml
├── .env.example
└── public/
    ├── index.html
    ├── runtime-config.js
    ├── config.js
    ├── shopify.js
    ├── cart.js
    ├── script.js
    └── styles.css
```

## Run locally

Requires Node.js 20+ (Node 22 recommended).

```bash
npm install
npm start
```

Open `http://localhost:3000`.

Do not open `public/index.html` directly using `file://`; the application needs the Express backend.

## Deploy the complete website on Render

This project serves the frontend and API from the same Render service. This is the recommended deployment because the frontend can call `/api/...` on the same origin, avoiding the need for a separate GitHub Pages API configuration.

1. Push the complete project folder to a GitHub repository. Do not upload `.env` files or credentials.
2. Sign in to Render.
3. Choose **New → Blueprint**.
4. Connect the GitHub repository containing `render.yaml`.
5. Render detects the Node service named `shopify-order-builder`.
6. Deploy the service.
7. Open the Render URL, for example `https://shopify-order-builder.onrender.com`.
8. Confirm the health endpoint at `https://YOUR-RENDER-URL/api/health` returns JSON with `"ok": true`.
9. Open the root Render URL to use the website.

The Render build runs `npm install` in the cloud. npm does not need to be installed on your work laptop to use the hosted website.

### Render environment settings

The included `render.yaml` sets conservative Shopify request limits and temporary login session settings. The most relevant values are:

```text
UPSTREAM_CONCURRENCY=2
UPSTREAM_MIN_INTERVAL_MS=350
UPSTREAM_TIMEOUT_MS=15000
UPSTREAM_RETRIES=3
SHOPIFY_SESSION_TTL_MS=14400000
MAX_SHOPIFY_SESSIONS=50
```

Keep the upstream concurrency conservative to reduce Shopify 429 responses.

## Use the website

### Public Shopify catalogue

1. Open the Render website.
2. Enter the wholesale Shopify store URL, such as `https://wholesale.ringerswestern.com`.
3. Click **Load Products**.
4. Upload the Excel file when required.
5. Continue using the existing matching, selection, quantity, cart and export functions.

### Login-protected classic Shopify storefront

1. Enter the wholesale store URL.
2. Expand **Wholesale login**.
3. Enter the wholesale account email and password.
4. Click **Login to Store**.
5. After the login panel says Connected, click **Load Products**.
6. If the store uses a modern OTP, CAPTCHA, SSO or custom login flow, the application will report that it needs a different authorised connection method.

**SafeStyle / Cloudflare Turnstile:** the screenshot you supplied shows Cloudflare's successful human-verification widget on the normal SafeStyle sign-in page. That check is completed in the browser; a server-side HTTP login cannot inherit that browser verification automatically. This version detects the Cloudflare challenge and reports it clearly instead of pretending that login succeeded. It does not bypass or automate the challenge. For a reliable wholesale connection, ask SafeStyle for an approved API/integration or an authorised automation access method. A user-completed browser session would require a separate interactive-browser integration; it is not enabled in this version.

Do not use another person's credentials or store passwords in source code, GitHub, or the URL field.

## API endpoints

- `GET /api/health`
- `POST /api/shopify/login`
- `POST /api/shopify/logout`
- `GET /api/shopify/catalogue?store=https://example.com&page=1&limit=250`
- `GET /api/shopify/product?store=https://example.com&handle=product-handle`
- `POST /api/shopify/barcodes`

Authenticated requests use the `X-Shopify-Session` header. The token is temporary and is not a Shopify password or a Shopify customer credential.

## Separate GitHub Pages frontend (optional)

The default deployment serves both frontend and backend from Render. If you deliberately host the frontend separately on GitHub Pages:

1. Set `public/runtime-config.js` `apiBaseUrl` to the Render backend URL.
2. Set the Render environment variable `ALLOWED_ORIGINS` to the exact GitHub Pages origin, e.g. `https://YOUR_USERNAME.github.io`. Do not include a page path or trailing slash. For a custom domain, use its exact origin, e.g. `https://orders.example.com`.
3. In `public/runtime-config.js`, set `apiBaseUrl` to the backend's full Render URL, e.g. `https://shopify-order-builder.onrender.com`.
4. Redeploy the backend and reload the frontend.

The backend now validates and normalises allowed origins, handles browser `OPTIONS` preflight requests, and returns a clear error when the frontend origin is not on the allow-list. Do not use `*` as an origin allow-list. The app's catalogue and barcode requests go through the backend; the browser should not fetch Shopify `/products.json` directly.

For the simplest deployment, serve the frontend and API together from the same Render URL and leave `apiBaseUrl` blank.

## Validation

Run the JavaScript syntax checks with:

```bash
npm run check
```

A passing syntax check confirms the source parses; it does not prove that a particular wholesale store permits catalogue access or supports classic Shopify login. Test each supplier portal with an authorised account before relying on it for orders.


## V5.3 performance update — on-demand barcodes

The initial product catalogue load no longer requests barcode enrichment. Product rows, SKU indexes, and any barcodes already present in the catalogue are loaded first. To retrieve missing barcodes, click **Load Barcodes** after the catalogue has loaded.

Barcode enrichment continues to use the existing backend `/api/shopify/barcodes` endpoint, bounded concurrency, and browser/server caches. The table and lookup indexes are rebuilt after retrieval so barcode values become available to search, matching, and export.

This change avoids the extra per-product barcode requests during the initial catalogue load. It does not change the supplier authentication or catalogue endpoint used by the backend.


## V5.4 — SafeStyle public catalogue support

This version adds a separate SafeStyle reader while retaining the existing Shopify supplier workflow and on-demand barcode retrieval.

### SafeStyle account choices
- WORKLOCKER – EDWARDSTOWN (IWS21500)
- TRADIES WORKWEAR (WA)

The account selector is currently a user-facing account label/context only. It does **not** authenticate the extractor into the selected account. The SafeStyle login page uses its own portal and Cloudflare verification; this version opens the genuine portal in a separate browser tab and does not automate or bypass that verification.

### What SafeStyle data is loaded
- Public product name, SKU, product URL and image from the public `Shop All` catalogue.
- Public RRP where displayed.
- Public availability from `https://wholesale.safestyle.com.au/api/portal/public-stock?subsidiary=2`. Values are interpreted as in stock (`1`), out of stock (`0`), or expected date (`d:...`).
- The stock endpoint's `subsidiary=2` mapping to either selected account is **not verified**. The app displays this limitation in its status message.
- Barcode lookup remains on-demand: clicking **Load Barcodes** requests each public product detail page and extracts its displayed barcode.

### Important limitations
- Wholesale prices are not available in the public catalogue and are not fabricated. The Wholesale Price column says `NOT AVAILABLE (WHOLESALE)` for SafeStyle.
- The SafeStyle portal account selection does not currently pass an authenticated wholesale session into the app. Account-specific wholesale price, stock, ordering and verified variant/cart IDs need a vendor-supported API or an authorised integration method.
- SafeStyle Build Cart is blocked because public catalogue product IDs are not confirmed Shopify variant IDs. CSV/export and Excel SKU matching remain available.
- Other Shopify suppliers continue to use the existing `/products.json` and existing login/barcode flows.

### Run / deploy
Use the existing Render deployment configuration. The service requires Node.js 20+ and Express; no npm installation is required on the work laptop when using the hosted Render service.
