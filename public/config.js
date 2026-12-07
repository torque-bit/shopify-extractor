// ===============================================
// Shopify Order Builder Configuration
// ===============================================

const RuntimeConfig =
    window.ShopifyOrderBuilderRuntime || {};

const AppConfig = {

    // Number of products requested from Shopify per catalogue page.
    pageSize: 250,

    // Backend API. Empty means "same origin" (local Node/Render deployment).
    // GitHub Pages must point this to the deployed Render backend.
    apiBaseUrl:
        String(RuntimeConfig.apiBaseUrl || "")
            .replace(/\/+$/, ""),

    // Barcodes are retrieved only when the user clicks Load Barcodes.
    enrichBarcodes: false,

    // Number of handles sent to the backend per browser request.
    // The backend then applies its own safe Shopify concurrency/rate limiting.
    barcodeBatchSize: 20,

    // Browser-side timeout for one barcode batch request.
    barcodeBatchTimeoutMs: 90000,

    // Retry a failed backend batch once. Shopify 429 retry/backoff happens server-side.
    barcodeBatchRetries: 1,

    // Browser cache avoids even calling the backend again during the TTL.
    cacheBarcodes: true,

    // Barcode cache lifetime in minutes (6 hours).
    barcodeCacheMinutes: 360,

    // Automatically remove duplicate SKUs.
    removeDuplicateSku: true,

    // Default quantity.
    defaultQty: 1,

    // Enable console logging.
    debug: true

};


// ===============================================
// Shopify / API Helpers
// ===============================================

const ShopifyConfig = {

    normalizeStoreUrl(input) {

        if (!input)
            throw new Error("Shopify URL is empty.");

        let url = input.trim();

        url = url.split("?")[0];
        url = url.replace(/\/+$/, "");

        const parsed = new URL(url);

        if (parsed.protocol !== "https:") {
            throw new Error(
                "Shopify store URL must use https://"
            );
        }

        return parsed.origin;

    },


    getApiBaseUrl() {

        const base =
            String(AppConfig.apiBaseUrl || "")
                .replace(/\/+$/, "");

        // When served by GitHub Pages, /api/... would otherwise hit GitHub
        // and return 404. Give a clear deployment error instead.
        if (
            !base &&
            window.location.hostname.endsWith(".github.io")
        ) {
            throw new Error(
                "Backend API URL is not configured. Edit public/runtime-config.js and set apiBaseUrl to your Render URL."
            );
        }

        return base;

    },


    getApiUrl(path) {

        const base =
            this.getApiBaseUrl();

        return `${base}${path}`;

    },


    // Product catalogue now goes through our backend proxy.
    // This removes browser CORS dependence completely.
    getProductsUrl(store, page) {

        const params =
            new URLSearchParams({
                store,
                page: String(page),
                limit: String(AppConfig.pageSize)
            });

        return this.getApiUrl(
            `/api/shopify/catalogue?${params.toString()}`
        );

    },


    getBarcodeBatchUrl() {

        return this.getApiUrl(
            "/api/shopify/barcodes"
        );

    },

    getLoginUrl() {
        return this.getApiUrl("/api/shopify/login");
    },

    getLogoutUrl() {
        return this.getApiUrl("/api/shopify/logout");
    },

    getSessionHeaders() {
        const sessionId = String(window.ShopifySessionId || "");
        return sessionId
            ? { "X-Shopify-Session": sessionId }
            : {};
    },


    getHealthUrl() {

        return this.getApiUrl(
            "/api/health"
        );

    },


    // Cart actions still target the Shopify storefront itself.
    // Existing cart.js already falls back to a cart URL if AJAX is blocked.
    getCartAddUrl(store) {

        return `${store}/cart/add.js`;

    },


    getCartUrl(store) {

        return `${store}/cart`;

    }

};


// ===============================================
// Supplier Profiles
// ===============================================

const Suppliers = [

    {
        name: "Ringers Western",
        url: "https://wholesale.ringerswestern.com"
    },

    {
        name: "BAD Workwear",
        url: "https://badworkwear.com.au"
    },

    {
        name: "Aussie Pacific",
        url: "https://www.aussiepacific.com.au"
    }

];


// ===============================================
// Logging
// ===============================================

function log(...args){

    if(AppConfig.debug){

        console.log(...args);

    }

}
