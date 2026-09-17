# Shopify Order Builder v4 - CORS/429 Proxy Edition

This version keeps the existing Shopify URL input, table, matching, cart and Excel export, but moves Shopify catalogue/barcode fetching behind a small Node/Express backend.

## Why this version exists

Direct browser requests to Shopify product `.js` endpoints can fail because:

1. **CORS** - Shopify might not send `Access-Control-Allow-Origin` for your browser origin.
2. **HTTP 429** - sending many product requests at once can trigger rate limiting.

The backend now handles both problems:

- Browser -> your backend API
- Backend -> Shopify public endpoints
- bounded concurrency (default 2)
- minimum interval between upstream requests (default 350 ms)
- `Retry-After` support
- exponential retry/backoff for 429/5xx
- in-memory server barcode cache (default 24 hours)
- browser barcode cache (default 6 hours)
- SSRF protections: only HTTPS, fixed Shopify-style paths, private/reserved hosts blocked

## Project layout

```text
shopify-order-builder-proxy/
├── server.js
├── package.json
├── render.yaml
├── .env.example
├── .gitignore
├── .github/
│   └── workflows/
│       └── pages.yml
└── public/
    ├── index.html
    ├── runtime-config.js
    ├── config.js
    ├── shopify.js
    ├── cart.js
    ├── script.js
    ├── styles.css
    └── .nojekyll
```

## Local run

Requires Node.js 20+ (Node 22 recommended).

```bash
npm install
npm start
```

Open:

```text
http://localhost:3000
```

Do **not** open `public/index.html` with `file://` for normal use.

## API endpoints

- `GET /api/health`
- `GET /api/shopify/catalogue?store=https://example.com&page=1&limit=250`
- `GET /api/shopify/product?store=https://example.com&handle=product-handle`
- `POST /api/shopify/barcodes`

Barcode batch body:

```json
{
  "store": "https://www.ringerswestern.com",
  "handles": [
    "granger-mens-loose-straight-wide-leg-jean",
    "holster-belt"
  ]
}
```

## GitHub Pages + Render deployment

GitHub Pages is static hosting. It cannot execute `server.js`, so the intended free deployment is:

```text
GitHub Pages (frontend)
        |
        v
Render Free Web Service (Node API)
        |
        v
Shopify public product endpoints
```

### 1. Push this repository to GitHub

Create a new **public** GitHub repository, then from this project folder:

```bash
git init
git add .
git commit -m "Add Shopify order builder proxy"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPOSITORY.git
git push -u origin main
```

### 2. Deploy backend on Render

Option A - Blueprint (easy because `render.yaml` is included):

1. Sign in to Render.
2. **New -> Blueprint**.
3. Connect the GitHub repository.
4. Select the `main` branch.
5. Render detects `render.yaml`.
6. When asked for `ALLOWED_ORIGINS`, enter your GitHub Pages account origin:

```text
https://YOUR_USERNAME.github.io
```

If you also want local browser development directly against Render:

```text
https://YOUR_USERNAME.github.io,http://localhost:3000,http://127.0.0.1:3000
```

7. Deploy.
8. Copy the Render service URL, for example:

```text
https://shopify-order-builder-api-xxxx.onrender.com
```

9. Check health:

```text
https://shopify-order-builder-api-xxxx.onrender.com/api/health
```

You should see JSON with `"ok": true`.

### 3. Configure GitHub Pages frontend to use Render

Edit:

```text
public/runtime-config.js
```

Change:

```js
window.ShopifyOrderBuilderRuntime = {
    apiBaseUrl: ""
};
```

to:

```js
window.ShopifyOrderBuilderRuntime = {
    apiBaseUrl: "https://YOUR-RENDER-SERVICE.onrender.com"
};
```

Then commit and push:

```bash
git add public/runtime-config.js
git commit -m "Configure production API URL"
git push
```

### 4. Enable GitHub Pages

In GitHub:

1. Open the repository.
2. **Settings -> Pages**.
3. Under **Build and deployment**, choose **GitHub Actions**.
4. The included `.github/workflows/pages.yml` publishes the `public/` folder whenever you push to `main`.
5. Open **Actions** and verify the `Deploy frontend to GitHub Pages` workflow is green.
6. Your site will normally be:

```text
https://YOUR_USERNAME.github.io/YOUR_REPOSITORY/
```

### 5. Test production

1. Open your GitHub Pages URL.
2. Enter a Shopify store URL, for example:

```text
https://www.ringerswestern.com
```

3. Click **Load Products**.
4. Browser DevTools should now show requests to your Render domain under `/api/...`, not direct barcode requests to `ringerswestern.com/products/*.js`.
5. The Render service makes the Shopify requests server-side and returns barcode data to the page.

## Rate-limit tuning

Defaults are deliberately conservative:

```text
UPSTREAM_CONCURRENCY=2
UPSTREAM_MIN_INTERVAL_MS=350
UPSTREAM_RETRIES=3
```

If Shopify still returns 429, try:

```text
UPSTREAM_CONCURRENCY=1
UPSTREAM_MIN_INTERVAL_MS=700
UPSTREAM_RETRIES=4
```

If the store handles the load comfortably, you can cautiously try:

```text
UPSTREAM_CONCURRENCY=3
UPSTREAM_MIN_INTERVAL_MS=300
```

Do not jump straight back to concurrency 8.

## Caching

The browser caches barcode payloads for 6 hours. The backend caches them in memory for 24 hours.

Render Free web services do not provide persistent local disk, and free services can restart/spin down, so the backend cache is an optimization, not permanent storage. The browser cache remains useful across page reloads until its TTL expires.

## Important security note

The backend does **not** expose a generic `fetch any URL` proxy. It accepts a store origin plus page/product handle and constructs only the supported Shopify product endpoints. It also rejects private/local/reserved destinations.
