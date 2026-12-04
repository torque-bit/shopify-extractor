# Shopify Order Builder V5.3

A web-based Shopify order builder that keeps the existing HTML/CSS/JavaScript interface and uses a Node.js/Express backend for Shopify catalogue and barcode requests.

## What is included

- Existing Excel upload and SKU matching workflow.
- Existing product table, search, filters, quantity editing, selection and CSV export.
- Existing Shopify cart flow using real Shopify variant IDs.
- Server-side Shopify `/products.json` catalogue requests.
- Server-side `/products/{handle}.js` barcode enrichment.
- Per-product-handle batching, bounded concurrency, throttling, retries and in-memory barcode caching.
- Optional classic Shopify customer email/password login session for compatible stores.
- SafeStyle public-catalogue fallback that labels every row and export as public catalogue data, never as wholesale portal data.
- Login cookies held in server memory only; credentials are not persisted.
- Catalogue network/login/permission errors are reported rather than silently treated as the end of pagination.
- HTTPS-only upstream URL validation and private/reserved IP protection.

## Important login compatibility and SafeStyle behaviour

The optional login panel supports the **classic Shopify customer account flow** only when a store exposes a standard email/password form at `/account/login`.

SafeStyle Wholesale (`https://wholesale.safestyle.com.au/`) returns HTTP 404 for the standard `/account/login` and `/products.json` paths tested for this integration. Its storefront homepage is publicly readable and exposes public product/collection pages, but its account-specific wholesale authentication and data endpoints are not documented in this project. The extractor therefore does not submit SafeStyle credentials to an assumed Shopify login endpoint.

For SafeStyle, the application now follows this behaviour:

1. It first attempts the normal Shopify catalogue route.
2. If that route fails, it calls the SafeStyle public-catalogue scraper.
3. Public products are labelled `PUBLIC CATALOGUE — NOT WHOLESALE` in the results table and Excel export.
4. The public listing price, when exposed by the public product page, is shown under `Public Price / RRP`; the `WholesalePrice` field stays blank.
5. Public catalogue stock quantity and account availability are unknown, so Stock stays blank and Available shows `UNKNOWN`.
6. Public pages may not expose every SKU, barcode or variant ID. Missing values stay blank; public-only rows may therefore not support adding items to a wholesale cart.

**Important limitation:** SafeStyle wholesale prices and account-specific stock availability are not yet connected. To implement that part reliably, SafeStyle must provide an approved API/integration, documented portal endpoints and authentication method, or an authorised integration account. Cloudflare verification must be completed through SafeStyle's approved sign-in flow; this project does not bypass it.

Other classic Shopify login compatibility limitations include new customer accounts that use email one-time codes, SSO/external identity providers and multi-factor flows.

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

### SafeStyle public fallback

Enter `https://wholesale.safestyle.com.au/` and click **Load Products**. If the standard Shopify JSON endpoint is unavailable, the backend attempts to read the public SafeStyle homepage, collection pages and product pages. Check the `Data Source` column before using the data: public-only values are not account-specific wholesale pricing or stock.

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
