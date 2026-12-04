// ===================================================
// Shopify Engine
// ===================================================

class ShopifyEngine {

    constructor() {

        this.products = [];

        this.skuMap = new Map();

        this.barcodeMap = new Map();

        this.store = "";

        this.totalLoaded = 0;

        this.lastBarcodeStats = null;

        this.sessionId = "";

    }

    setSessionId(sessionId) {
        this.sessionId = String(sessionId || "");
        window.ShopifySessionId = this.sessionId;
    }

    reset() {

        this.products = [];

        this.skuMap.clear();

        this.barcodeMap.clear();

        this.totalLoaded = 0;

        this.lastBarcodeStats = null;

    }

    async load(storeUrl, onProgress = null) {

        this.reset();

        this.store =
            ShopifyConfig.normalizeStoreUrl(storeUrl);

        log("Loading Store:", this.store);

        let page = 1;

        while (true) {

            this.emitProgress(
                onProgress,
                {
                    stage: "catalogue-page",
                    page,
                    variantsLoaded: this.products.length,
                    message: `Loading Shopify catalogue page ${page}...`
                }
            );

            const success =
                await this.loadPage(page);

            // A normal empty page ends pagination. Network, login and
            // permission errors are thrown by loadPage and are NOT treated
            // as the end of the catalogue.
            if (!success)
                break;

            page++;

        }

        this.emitProgress(
            onProgress,
            {
                stage: "catalogue-complete",
                variantsLoaded: this.products.length,
                message: `Loaded ${this.products.length.toLocaleString()} Shopify variants.`
            }
        );

        if (
            AppConfig.enrichBarcodes !== false &&
            this.products.length > 0
        ) {

            await this.enrichBarcodes(
                onProgress
            );

        }

        this.rebuildInternalBarcodeMap();

        log(
            "Products Loaded:",
            this.products.length
        );

        log(
            "Barcode enrichment:",
            this.lastBarcodeStats
        );

        return this.products;

    }

    async loadSafeStylePublic() {
        this.reset();
        const params = new URLSearchParams({ store: this.store });
        const response = await fetch(
            ShopifyConfig.getApiUrl(`/api/safestyle/public-catalogue?${params.toString()}`),
            { headers: { "Accept": "application/json" }, cache: "no-store" }
        );
        let payload = {};
        try { payload = await response.json(); } catch (_) {}
        if (!response.ok || !Array.isArray(payload.products)) {
            throw new Error(payload.error || `SafeStyle public catalogue failed (HTTP ${response.status}).`);
        }
        this.addProducts(payload.products);
        this.rebuildInternalBarcodeMap();
        this.lastBarcodeStats = {
            productHandles: 0, productsNeedingBarcode: 0, cacheHits: 0,
            proxyBatches: 0, upstreamFetched: 0, serverCacheHits: 0,
            successfulRequests: 0, failedRequests: 0, missingHandles: 0,
            barcodesBefore: this.countBarcodes(), barcodesAdded: 0,
            barcodesTotal: this.countBarcodes(), publicCatalogue: true
        };
        return this.products;
    }

    async loadPage(page) {

        const url =
            ShopifyConfig.getProductsUrl(
                this.store,
                page
            );

        const status =
            document.getElementById("status");

        if (status) {

            status.innerHTML =
                `Loading page ${page}...`;

        }

        let response;

        try {
            response = await fetch(url, {
                method: "GET",
                headers: {
                    "Accept": "application/json",
                    ...ShopifyConfig.getSessionHeaders()
                },
                cache: "no-store"
            });
        }
        catch (err) {
            console.error("Catalogue request failed:", err);
            throw new Error(
                "Could not connect to the Shopify backend. Check your internet connection and Render service."
            );
        }

        if (!response.ok) {
            let body = {};
            try { body = await response.json(); } catch (_) {}

            if (response.status === 401) {
                throw new Error(
                    body.error || "Your wholesale login session has expired. Please log in again."
                );
            }

            if (response.status === 502 && [401, 403].includes(Number(body.upstreamStatus))) {
                throw new Error(
                    `Shopify denied catalogue access (HTTP ${body.upstreamStatus}). If this wholesale store requires login, use the Login to Wholesale Store fields above. If you are already logged in, the store may use a login method that needs a supported integration.`
                );
            }

            throw new Error(
                body.error ||
                `Shopify catalogue request failed with HTTP ${response.status}. The catalogue was not treated as complete.`
            );
        }

        let data;
        try {
            data = await response.json();
        } catch (_) {
            throw new Error("Shopify returned an invalid catalogue response.");
        }

        if (!Array.isArray(data.products)) {
            throw new Error("Shopify did not return a valid products list.");
        }

        if (data.products.length === 0) {
            return false;
        }

        this.addProducts(data.products);

        return true;

    }

    addProducts(products) {

        products.forEach(product => {

            const variants =
                Array.isArray(product.variants)
                    ? product.variants
                    : [];

            variants.forEach(variant => {

                const sku =
                    (variant.sku || "")
                        .trim()
                        .toUpperCase();

                const mappedSku =
                    convertSku(sku);

                const item = {

                    productId: product.id,

                    title: product.title,

                    // Shopify variant
                    variantId: variant.id,
                    variantName: variant.title || "",

                    // Shopify options
                    option1: variant.option1 || "",
                    option2: variant.option2 || "",
                    option3: variant.option3 || "",

                    supplier:
                        product.vendor || "",

                    originalSku: sku,

                    sku: sku,

                    mappedSku: mappedSku,

                    // products.json may not expose this.
                    // Missing values are enriched later from /products/{handle}.js.
                    barcode:
                        variant.barcode || "",

                    wholesalePrice:
                        product.dataSource === "PUBLIC_CATALOGUE"
                            ? null
                            : Number(variant.price || 0),

                    price:
                        product.dataSource === "PUBLIC_CATALOGUE"
                            ? null
                            : Number(variant.price || 0),

                    rrp:
                        product.dataSource === "PUBLIC_CATALOGUE"
                            ? (variant.price == null ? null : Number(variant.price))
                            : Number(variant.compare_at_price || 0),

                    stock:
                        product.dataSource === "PUBLIC_CATALOGUE"
                            ? null
                            : (variant.inventory_quantity ?? 0),

                    available:
                        product.dataSource === "PUBLIC_CATALOGUE"
                            ? null
                            : variant.available,

                    dataSource:
                        product.dataSource || "WHOLESALE_OR_PUBLIC_SHOPIFY",

                    sourceLabel:
                        product.sourceLabel || "Shopify catalogue",

                    inventoryItemId:
                        variant.inventory_item_id,

                    inventoryPolicy:
                        variant.inventory_policy,

                    image:
                        product.image?.src || "",

                    // Important: use Shopify's real handle.
                    // Do not rebuild it from the title.
                    handle:
                        product.handle || ""

                };

                this.products.push(item);

                this.totalLoaded++;

                if (sku)
                    this.skuMap.set(sku, item);

                if (mappedSku)
                    this.skuMap.set(mappedSku, item);

                if (item.barcode)
                    this.barcodeMap.set(
                        String(item.barcode),
                        item
                    );

            });

        });

    }

    // ===================================================
    // BARCODE ENRICHMENT
    // ===================================================

    async enrichBarcodes(onProgress = null) {

        const groupedProducts =
            this.groupVariantsByHandle();

        const barcodesBefore =
            this.countBarcodes();

        const groupsNeedingBarcode =
            [...groupedProducts.entries()]
                .filter(
                    ([handle, variants]) =>
                        handle &&
                        variants.some(
                            variant => !variant.barcode
                        )
                );

        const stats = {

            productHandles:
                groupedProducts.size,

            productsNeedingBarcode:
                groupsNeedingBarcode.length,

            cacheHits: 0,

            proxyBatches: 0,

            upstreamFetched: 0,

            serverCacheHits: 0,

            successfulRequests: 0,

            failedRequests: 0,

            missingHandles:
                this.products.filter(
                    product =>
                        !product.handle &&
                        !product.barcode
                ).length,

            barcodesBefore,

            barcodesAdded: 0,

            barcodesTotal:
                barcodesBefore

        };

        this.lastBarcodeStats = stats;

        if (groupsNeedingBarcode.length === 0) {

            this.emitProgress(
                onProgress,
                {
                    stage: "barcode-complete",
                    current: 0,
                    total: 0,
                    stats,
                    message: "Barcode enrichment not required."
                }
            );

            return stats;

        }

        const cache =
            this.loadBarcodeCache();

        const requestQueue = [];

        let completed = 0;

        for (
            const [handle, variants]
            of groupsNeedingBarcode
        ) {

            const cachedVariants =
                cache.products?.[handle];

            if (
                Array.isArray(cachedVariants)
            ) {

                const added =
                    this.applyBarcodeData(
                        variants,
                        cachedVariants
                    );

                stats.barcodesAdded +=
                    added;

                stats.cacheHits++;

                completed++;

                this.emitBarcodeProgress(
                    onProgress,
                    completed,
                    groupsNeedingBarcode.length,
                    stats,
                    `Using cached barcodes for ${handle}`
                );

            }
            else {

                requestQueue.push({
                    handle,
                    variants
                });

            }

        }

        const batchSize =
            Math.max(
                1,
                Math.min(
                    100,
                    Number(
                        AppConfig.barcodeBatchSize || 20
                    )
                )
            );

        const jobByHandle =
            new Map(
                requestQueue.map(
                    job => [job.handle, job]
                )
            );

        for (
            let offset = 0;
            offset < requestQueue.length;
            offset += batchSize
        ) {

            const batchJobs =
                requestQueue.slice(
                    offset,
                    offset + batchSize
                );

            const handles =
                batchJobs.map(
                    job => job.handle
                );

            stats.proxyBatches++;

            const batchResponse =
                await this.fetchBarcodeBatch(
                    handles
                );

            if (!batchResponse) {

                stats.failedRequests +=
                    batchJobs.length;

                completed +=
                    batchJobs.length;

                this.emitBarcodeProgress(
                    onProgress,
                    completed,
                    groupsNeedingBarcode.length,
                    stats,
                    `Barcode batch failed (${completed.toLocaleString()} / ${groupsNeedingBarcode.length.toLocaleString()})`
                );

                continue;

            }

            const results =
                Array.isArray(batchResponse.results)
                    ? batchResponse.results
                    : [];

            const seenHandles =
                new Set();

            results.forEach(
                result => {

                    const handle =
                        result?.handle || "";

                    if (!handle)
                        return;

                    seenHandles.add(handle);

                    const job =
                        jobByHandle.get(handle);

                    if (!job)
                        return;

                    if (
                        result.ok &&
                        Array.isArray(result.variants)
                    ) {

                        const added =
                            this.applyBarcodeData(
                                job.variants,
                                result.variants
                            );

                        stats.barcodesAdded +=
                            added;

                        cache.products[handle] =
                            result.variants;

                        stats.successfulRequests++;

                        if (result.cached)
                            stats.serverCacheHits++;
                        else
                            stats.upstreamFetched++;

                    }
                    else {

                        stats.failedRequests++;

                        console.warn(
                            "Barcode product failed:",
                            handle,
                            result?.status || "",
                            result?.error || ""
                        );

                    }

                }
            );

            // Defensive accounting if the backend omitted any requested handle.
            batchJobs.forEach(
                job => {
                    if (!seenHandles.has(job.handle)) {
                        stats.failedRequests++;
                    }
                }
            );

            completed +=
                batchJobs.length;

            stats.barcodesTotal =
                this.countBarcodes();

            this.emitBarcodeProgress(
                onProgress,
                completed,
                groupsNeedingBarcode.length,
                stats,
                `Retrieving barcodes ${completed.toLocaleString()} / ${groupsNeedingBarcode.length.toLocaleString()}`
            );

        }

        cache.cachedAt =
            Date.now();

        this.saveBarcodeCache(
            cache
        );

        stats.barcodesTotal =
            this.countBarcodes();

        stats.barcodesAdded =
            Math.max(
                0,
                stats.barcodesTotal -
                stats.barcodesBefore
            );

        this.lastBarcodeStats = stats;

        this.emitProgress(
            onProgress,
            {
                stage: "barcode-complete",
                current:
                    groupsNeedingBarcode.length,
                total:
                    groupsNeedingBarcode.length,
                stats,
                message:
                    `Barcode enrichment complete: ${stats.barcodesTotal.toLocaleString()} variants with barcodes.`
            }
        );

        return stats;

    }

    groupVariantsByHandle() {

        const grouped =
            new Map();

        this.products.forEach(
            product => {

                const handle =
                    product.handle || "";

                if (!handle)
                    return;

                if (!grouped.has(handle)) {

                    grouped.set(
                        handle,
                        []
                    );

                }

                grouped.get(handle)
                    .push(product);

            }
        );

        return grouped;

    }

    async fetchBarcodeBatch(handles) {

        const url =
            ShopifyConfig.getBarcodeBatchUrl();

        const retries =
            Math.max(
                0,
                Number(
                    AppConfig.barcodeBatchRetries || 0
                )
            );

        for (
            let attempt = 0;
            attempt <= retries;
            attempt++
        ) {

            const controller =
                new AbortController();

            const timeout =
                setTimeout(
                    () => controller.abort(),
                    Math.max(
                        5000,
                        Number(
                            AppConfig.barcodeBatchTimeoutMs || 90000
                        )
                    )
                );

            try {

                const response =
                    await fetch(
                        url,
                        {
                            method: "POST",
                            headers: {
                                "Content-Type": "application/json",
                                "Accept": "application/json",
                                ...ShopifyConfig.getSessionHeaders()
                            },
                            body:
                                JSON.stringify({
                                    store:
                                        this.store,
                                    handles
                                }),
                            signal:
                                controller.signal
                        }
                    );

                clearTimeout(timeout);

                if (response.ok) {

                    return await response.json();

                }

                let message =
                    `Barcode proxy returned HTTP ${response.status}.`;

                try {
                    const body = await response.json();
                    if (body?.error)
                        message = body.error;
                }
                catch (_) {}

                if (attempt >= retries) {
                    console.warn(message);
                    return null;
                }

            }

            catch (error) {

                clearTimeout(timeout);

                if (attempt >= retries) {

                    console.warn(
                        "Barcode proxy request failed:",
                        error
                    );

                    return null;

                }

            }

            await this.delay(
                1000 * (attempt + 1)
            );

        }

        return null;

    }

    applyBarcodeData(localVariants, detailVariants) {

        let added = 0;

        const byVariantId =
            new Map();

        const bySku =
            new Map();

        detailVariants.forEach(
            variant => {

                const id =
                    variant.id !== undefined &&
                    variant.id !== null
                        ? String(variant.id)
                        : "";

                const sku =
                    (variant.sku || "")
                        .trim()
                        .toUpperCase();

                if (id)
                    byVariantId.set(id, variant);

                if (sku)
                    bySku.set(sku, variant);

            }
        );

        localVariants.forEach(
            product => {

                if (product.barcode)
                    return;

                const id =
                    product.variantId !== undefined &&
                    product.variantId !== null
                        ? String(product.variantId)
                        : "";

                const sku =
                    (product.originalSku || product.sku || "")
                        .trim()
                        .toUpperCase();

                const matched =
                    (
                        id &&
                        byVariantId.get(id)
                    ) ||
                    (
                        sku &&
                        bySku.get(sku)
                    );

                if (
                    matched &&
                    matched.barcode
                ) {

                    product.barcode =
                        String(matched.barcode)
                            .trim();

                    added++;

                }

            }
        );

        return added;

    }

    rebuildInternalBarcodeMap() {

        this.barcodeMap.clear();

        this.products.forEach(
            product => {

                if (product.barcode) {

                    this.barcodeMap.set(
                        String(product.barcode),
                        product
                    );

                }

            }
        );

    }

    countBarcodes() {

        return this.products.reduce(
            (count, product) =>
                count +
                (product.barcode ? 1 : 0),
            0
        );

    }

    emitBarcodeProgress(
        onProgress,
        current,
        total,
        stats,
        message
    ) {

        this.emitProgress(
            onProgress,
            {
                stage: "barcode-progress",
                current,
                total,
                stats,
                message
            }
        );

    }

    emitProgress(onProgress, payload) {

        if (
            typeof onProgress === "function"
        ) {

            try {

                onProgress(payload);

            }

            catch (error) {

                console.warn(
                    "Shopify progress callback failed:",
                    error
                );

            }

        }

    }

    delay(ms) {

        return new Promise(
            resolve =>
                setTimeout(resolve, ms)
        );

    }

    // ===================================================
    // BARCODE CACHE
    // ===================================================

    getBarcodeCacheKey() {

        return `shopifyBarcodeCache:${this.store}`;

    }

    loadBarcodeCache() {

        const emptyCache = {
            cachedAt: Date.now(),
            products: {}
        };

        if (
            AppConfig.cacheBarcodes === false ||
            typeof localStorage === "undefined"
        ) {

            return emptyCache;

        }

        try {

            const raw =
                localStorage.getItem(
                    this.getBarcodeCacheKey()
                );

            if (!raw)
                return emptyCache;

            const parsed =
                JSON.parse(raw);

            const ageMs =
                Date.now() -
                Number(parsed.cachedAt || 0);

            const maxAgeMs =
                Math.max(
                    1,
                    Number(
                        AppConfig.barcodeCacheMinutes || 360
                    )
                ) *
                60 *
                1000;

            if (
                ageMs < 0 ||
                ageMs > maxAgeMs ||
                !parsed.products ||
                typeof parsed.products !== "object"
            ) {

                localStorage.removeItem(
                    this.getBarcodeCacheKey()
                );

                return emptyCache;

            }

            return parsed;

        }

        catch (error) {

            console.warn(
                "Unable to read barcode cache:",
                error
            );

            return emptyCache;

        }

    }

    saveBarcodeCache(cache) {

        if (
            AppConfig.cacheBarcodes === false ||
            typeof localStorage === "undefined"
        ) {

            return;

        }

        try {

            localStorage.setItem(
                this.getBarcodeCacheKey(),
                JSON.stringify(cache)
            );

        }

        catch (error) {

            // Storage quota/private-mode problems should never break loading.
            console.warn(
                "Unable to save barcode cache:",
                error
            );

        }

    }

    // ===================================================
    // LOOKUPS
    // ===================================================

    findBySku(code) {

        if (!code)
            return null;

        code = code.trim().toUpperCase();

        if (this.skuMap.has(code))
            return this.skuMap.get(code);

        return null;

    }

    findByBarcode(barcode) {

        if (!barcode)
            return null;

        return this.barcodeMap.get(
            String(barcode).trim()
        );

    }

    search(text) {

        if (!text)
            return this.products;

        text =
            text
                .trim()
                .toUpperCase();

        return this.products.filter(p =>

            (p.title || "")
                .toUpperCase()
                .includes(text)

            ||

            (p.originalSku || "")
                .includes(text)

            ||

            (p.mappedSku || "")
                .includes(text)

            ||

            String(p.barcode || "")
                .toUpperCase()
                .includes(text)

            ||

            (p.supplier || "")
                .toUpperCase()
                .includes(text)

        );

    }

}

const shopifyEngine = new ShopifyEngine();
