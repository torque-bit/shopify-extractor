// ============================================================
// SHOPIFY ORDER BUILDER
// REBUILT SCRIPT.JS
// ============================================================
//
// FEATURES
//
// 1. Selection stored in matchedRows[].selected
// 2. Export only selected products
// 3. Cart only selected products
// 4. Select All / Unselect All
// 5. Available Only
// 6. Reset
// 7. Fast SKU Maps
// 8. Excel column detection
// 9. Circular percentage loader
// 10. DataTables sorting/search without pagination
// 11. Original Shopify SKU preserved
// 12. Shopify Variant ID displayed
// 13. Shopify Variant Name displayed
// 14. Variant options displayed when available
// 15. Quantity preserved
// 16. Search does not destroy selection
// 17. Cart uses Shopify Variant ID
// 18. CSV includes Variant ID + Variant Name
//
// ============================================================

// ============================================================
// SHOPIFY SUPPLIER NAME
// ============================================================
//
// Recognises known Shopify stores and gives them a proper
// supplier name for downloaded files.
//
// Example:
// BAD Workwear
// Ringers Western
// Aussie Pacific
//
// Unknown stores automatically use their domain name.
//
// ============================================================

const KNOWN_SHOPIFY_STORES = {
    "badworkwear.com.au": "BAD_Workwear",
    "www.badworkwear.com.au": "BAD_Workwear",

    "wholesale.ringerswestern.com": "Ringers_Western",
    "ringerswestern.com": "Ringers_Western",
    "www.ringerswestern.com": "Ringers_Western",

    "aussiepacific.com.au": "Aussie_Pacific",
    "www.aussiepacific.com.au": "Aussie_Pacific"
};

// ============================================================
// GLOBAL DATA
// ============================================================

let shopifyProducts = [];

let matchedRows = [];

let productTable = null;

let skuMap = new Map();

let skuLowerMap = new Map();

let barcodeMap = new Map();
let barcodeLoading = false;

let descriptionMap = new Map();


// ============================================================
// COLOUR MAP
// ============================================================

const colourMap = {

    "BLACK": "BLK",
    "WHITE": "WHI",
    "WHEAT": "WHE",
    "NAVY": "NAV",
    "ORANGE": "ORG",
    "YELLOW": "YEL",
    "RED": "RED",
    "GREEN": "GRN",
    "BLUE": "BLU",
    "GREY": "GRY",
    "GRAY": "GRY",
    "CHARCOAL": "CHA",
    "PINK": "PNK",
    "PURPLE": "PUR",
    "MAROON": "MAR",
    "BROWN": "BRN",
    "KHAKI": "KHA",
    "STONE": "STN",
    "BEIGE": "BEI",
    "LIME": "LIM",
    "TEAL": "TEA",
    "AQUA": "AQU",
    "ROYAL": "RYL",
    "SKY": "SKY",
    "HI VIS ORANGE": "HVO",
    "HI VIS YELLOW": "HVY"

};


// ============================================================
// SKU CONVERSION
// ============================================================

function convertSku(sku) {

    if (!sku)
        return "";

    let converted =
        String(sku).trim();

    Object.entries(colourMap).forEach(
        ([full, short]) => {

            const regex =
                new RegExp(full, "ig");

            converted =
                converted.replace(
                    regex,
                    short
                );

        }
    );

    return converted;

}


// ============================================================
// NORMALISE TEXT
// ============================================================

function normalise(value) {

    if (
        value === null ||
        value === undefined
    ) {

        return "";

    }

    return String(value)
        .trim()
        .toUpperCase();

}


// ============================================================
// NORMALISE EXCEL COLUMN NAME
// ============================================================

function normaliseColumnName(value) {

    return normalise(value)
        .replace(
            /[\s_-]+/g,
            ""
        );

}


// ============================================================
// HTML ESCAPE
// ============================================================

function escapeHtml(value) {

    return String(value ?? "")
        .replace(
            /&/g,
            "&amp;"
        )
        .replace(
            /</g,
            "&lt;"
        )
        .replace(
            />/g,
            "&gt;"
        )
        .replace(
            /"/g,
            "&quot;"
        )
        .replace(
            /'/g,
            "&#039;"
        );

}


// ============================================================
// LOADER
// ============================================================

function showLoader(
    message = "Loading...",
    percent = 0
) {

    const loader =
        document.getElementById(
            "loader"
        );

    if (!loader)
        return;

    loader.style.display =
        "flex";

    updateLoader(
        message,
        percent
    );

}


// ============================================================
// UPDATE LOADER
// ============================================================

function updateLoader(
    message = "Loading...",
    percent = 0,
    details = ""
) {

    const loader =
        document.getElementById(
            "loader"
        );

    if (!loader)
        return;


    percent =
        Math.max(
            0,
            Math.min(
                100,
                Number(percent) || 0
            )
        );


    const percentage =
        document.getElementById(
            "progressPercentage"
        );

    if (percentage) {

        percentage.textContent =
            `${Math.round(percent)}%`;

    }


    const circle =
        document.getElementById(
            "progressCircle"
        );

    if (circle) {

        const radius = 52;

        const circumference =
            2 * Math.PI * radius;

        const offset =
            circumference -
            (
                percent / 100
            ) * circumference;

        circle.style.strokeDasharray =
            circumference;

        circle.style.strokeDashoffset =
            offset;

    }


    const text =
        document.getElementById(
            "loaderText"
        );

    if (text) {

        text.textContent =
            message;

    }


    const detail =
        document.getElementById(
            "loaderDetails"
        );

    if (detail) {

        detail.textContent =
            details;

    }

}


// ============================================================
// HIDE LOADER
// ============================================================

function hideLoader() {

    const loader =
        document.getElementById(
            "loader"
        );

    if (!loader)
        return;

    loader.style.display =
        "none";

}


// ============================================================
// STATUS
// ============================================================

function setStatus(
    message,
    type = "normal"
) {

    const status =
        document.getElementById(
            "status"
        );

    if (!status)
        return;

    status.textContent =
        message;

    status.className = "";

    if (type === "success") {

        status.classList.add(
            "flash-success"
        );

    }

    if (type === "error") {

        status.classList.add(
            "flash-error"
        );

    }

    if (type === "warning") {

        status.classList.add(
            "flash-warning"
        );

    }

}


// ============================================================
// GET VARIANT NAME
// ============================================================
//
// Shopify gives us:
//
// title
// option1
// option2
// option3
//
// Example:
//
// title   = "Tan"
// option1 = "Tan"
// option2 = null
// option3 = null
//
// If option values exist, combine them.
//
// ============================================================

function getVariantName(product) {

    if (!product)
        return "";


    // Preferred field

    if (
        product.variantName &&
        String(product.variantName).trim()
    ) {

        return String(
            product.variantName
        ).trim();

    }


    // Shopify variant title

    if (
        product.variantTitle &&
        String(product.variantTitle).trim()
    ) {

        return String(
            product.variantTitle
        ).trim();

    }


    // Build from options

    const options = [

        product.option1,

        product.option2,

        product.option3

    ]
        .filter(
            value =>
                value !== null &&
                value !== undefined &&
                String(value).trim() !== ""
        )
        .map(
            value =>
                String(value).trim()
        );


    if (options.length > 0) {

        return options.join(
            " / "
        );

    }


    return "";

}


// ============================================================
// GET VARIANT ID
// ============================================================

function getVariantId(product) {

    if (!product)
        return "";


    return (
        product.variantId ||
        product.variant_id ||
        ""
    );

}


// ============================================================
// GET ORIGINAL SKU
// ============================================================

function getOriginalSku(product) {

    if (!product)
        return "";


    return normalise(
        product.originalSku ||
        product.sku ||
        ""
    );

}


// ============================================================
// BUILD PRODUCT INDEXES
// ============================================================

function buildProductIndexes() {

    skuMap =
        new Map();

    skuLowerMap =
        new Map();

    barcodeMap =
        new Map();

    descriptionMap =
        new Map();


    shopifyProducts.forEach(
        product => {

            if (!product)
                return;


            // ------------------------------------------
            // ORIGINAL SKU
            // ------------------------------------------

            const originalSku =
                getOriginalSku(
                    product
                );


            if (originalSku) {

                skuMap.set(
                    originalSku,
                    product
                );

                skuLowerMap.set(
                    originalSku.toLowerCase(),
                    product
                );

            }


            // ------------------------------------------
            // MAPPED SKU
            // ------------------------------------------

            const mappedSku =
                normalise(
                    product.mappedSku ||
                    convertSku(
                        originalSku
                    )
                );


            if (mappedSku) {

                skuMap.set(
                    mappedSku,
                    product
                );

                skuLowerMap.set(
                    mappedSku.toLowerCase(),
                    product
                );

            }


            // ------------------------------------------
            // BARCODE
            // ------------------------------------------

            const barcode =
                normalise(
                    product.barcode
                );


            if (barcode) {

                barcodeMap.set(
                    barcode,
                    product
                );

            }


            // ------------------------------------------
            // DESCRIPTION
            // ------------------------------------------

            const title =
                normalise(
                    product.title
                );


            if (
                title &&
                !descriptionMap.has(title)
            ) {

                descriptionMap.set(
                    title,
                    product
                );

            }

        }
    );

}


// ============================================================
// DATATABLE
// ============================================================

function initDataTable() {

    const table =
        document.querySelector(
            "table"
        );

    if (!table)
        return;


    if (
        $.fn.DataTable.isDataTable(
            table
        )
    ) {

        $(table)
            .DataTable()
            .destroy();

    }


    productTable =
        $(table).DataTable({

            destroy: true,

            paging: false,

            info: false,

            ordering: true,

            searching: true,

            responsive: true,

            autoWidth: false,

            deferRender: true,

            scrollCollapse: true,

            fixedHeader: true,

            stateSave: false,

            dom: "t",

            order: [
                [2, "asc"]
            ],

            columnDefs: [

                {
                    orderable: false,
                    targets: [
                        0,
                        6
                    ]
                }

            ],

            language: {

                search: "🔍 Search:",

                zeroRecords:
                    "No matching products found.",

                emptyTable:
                    "No products loaded."

            }

        });

}


// ============================================================
// SELECT ALL
// ============================================================

function toggleSelectAll(
    masterCheckbox
) {

    if (!masterCheckbox)
        return;


    const selected =
        !!masterCheckbox.checked;


    matchedRows.forEach(
        row => {

            if (row.found) {

                row.selected =
                    selected;

            }
            else {

                row.selected =
                    false;

            }

        }
    );


    updateCheckboxes();

    updateSelectAll();

    updateSummary();

}


// ============================================================
// SELECT ALL PRODUCTS
// ============================================================

function selectAllProducts() {

    matchedRows.forEach(
        row => {

            row.selected =
                !!row.found;

        }
    );


    updateCheckboxes();

    updateSelectAll();

    updateSummary();

}


// ============================================================
// UNSELECT ALL
// ============================================================

function unselectAllProducts() {

    matchedRows.forEach(
        row => {

            row.selected =
                false;

        }
    );


    updateCheckboxes();

    updateSelectAll();

    updateSummary();

}


// ============================================================
// SELECT AVAILABLE ONLY
// ============================================================

function selectAvailableOnly() {

    showLoader(
        "Selecting available products...",
        0
    );


    setTimeout(() => {

        matchedRows.forEach(
            row => {

                row.selected =
                    !!(
                        row.found &&
                        row.product &&
                        row.product.available
                    );

            }
        );


        updateCheckboxes();

        updateSelectAll();

        updateSummary();


        updateLoader(
            "Available products selected.",
            100
        );


        setStatus(
            "Available products selected.",
            "success"
        );


        setTimeout(
            hideLoader,
            300
        );

    }, 20);

}


// ============================================================
// UPDATE CHECKBOXES
// ============================================================

function updateCheckboxes() {

    document
        .querySelectorAll(
            ".cartSelect"
        )
        .forEach(
            checkbox => {

                const index =
                    Number(
                        checkbox.dataset.rowIndex
                    );

                const row =
                    matchedRows[index];


                if (!row) {

                    checkbox.checked =
                        false;

                    return;

                }


                checkbox.checked =
                    !!row.selected;

            }
        );

}


// ============================================================
// UPDATE MASTER CHECKBOX
// ============================================================

function updateSelectAll() {

    const master =
        document.getElementById(
            "selectAll"
        );

    if (!master)
        return;


    const selectableRows =
        matchedRows.filter(
            row => row.found
        );


    const selectedRows =
        selectableRows.filter(
            row => row.selected
        );


    if (
        selectableRows.length === 0
    ) {

        master.checked =
            false;

        master.indeterminate =
            false;

        return;

    }


    master.checked =
        selectedRows.length ===
        selectableRows.length;


    master.indeterminate =
        selectedRows.length > 0 &&
        selectedRows.length <
        selectableRows.length;

}


// ============================================================
// INDIVIDUAL SELECTION
// ============================================================

function changeSelection(
    index,
    checked
) {

    const row =
        matchedRows[index];


    if (!row)
        return;


    row.selected =
        !!checked;


    updateSelectAll();

    updateSummary();

}


// ============================================================
// SUMMARY
// ============================================================

function updateSummary() {

    const total =
        matchedRows.length;


    const found =
        matchedRows.filter(
            row => row.found
        ).length;


    const notFound =
        total -
        found;


    const available =
        matchedRows.filter(
            row =>
                row.found &&
                row.product &&
                row.product.available
        ).length;


    const notAvailable =
        found -
        available;


    const selected =
        matchedRows.filter(
            row =>
                row.selected &&
                row.found
        ).length;


    const totalElement =
        document.getElementById(
            "totalProducts"
        );

    if (totalElement) {

        totalElement.innerText =
            total;

    }


    const selectedElement =
        document.getElementById(
            "selectedProducts"
        );

    if (selectedElement) {

        selectedElement.innerHTML =
            `${selected}<small> / ${total}</small>`;

    }


    const foundElement =
        document.getElementById(
            "foundProducts"
        );

    if (foundElement) {

        foundElement.innerText =
            found;

    }


    const notFoundElement =
        document.getElementById(
            "notFoundProducts"
        );

    if (notFoundElement) {

        notFoundElement.innerText =
            notFound;

    }


    const availableElement =
        document.getElementById(
            "availableProducts"
        );

    if (availableElement) {

        availableElement.innerText =
            available;

    }


    const notAvailableElement =
        document.getElementById(
            "notAvailableProducts"
        );

    if (notAvailableElement) {

        notAvailableElement.innerText =
            notAvailable;

    }

}



// ============================================================
// WHOLESALE STORE LOGIN
// ============================================================

async function connectShopifyLogin() {
    const storeInput = document.getElementById("shopifyUrl");
    const emailInput = document.getElementById("shopifyEmail");
    const passwordInput = document.getElementById("shopifyPassword");
    const status = document.getElementById("shopifyLoginStatus");

    try {
        const store = ShopifyConfig.normalizeStoreUrl(storeInput?.value || "");
        const email = String(emailInput?.value || "").trim();
        const password = String(passwordInput?.value || "");

        if (!email || !password) {
            throw new Error("Enter your wholesale email and password.");
        }

        if (status) status.textContent = "Connecting securely...";

        const response = await fetch(ShopifyConfig.getLoginUrl(), {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Accept": "application/json"
            },
            body: JSON.stringify({ store, email, password }),
            cache: "no-store"
        });

        let result = {};
        try { result = await response.json(); } catch (_) {}

        if (!response.ok || !result.sessionId) {
            throw new Error(result.error || `Login failed (HTTP ${response.status}).`);
        }

        window.ShopifySessionId = result.sessionId;
        if (typeof shopifyEngine !== "undefined") {
            shopifyEngine.setSessionId(result.sessionId);
        }

        if (passwordInput) passwordInput.value = "";
        if (status) status.textContent = "Connected to " + new URL(store).hostname;
        setStatus("Wholesale login connected. You can now load products.", "success");
    }
    catch (error) {
        console.error("Wholesale login failed:", error);
        if (status) status.textContent = "Not connected";
        setStatus(error.message || "Wholesale login failed.", "error");
        alert(error.message || "Unable to log in to the wholesale store.");
    }
}

async function disconnectShopifyLogin() {
    const sessionId = String(window.ShopifySessionId || "");

    try {
        if (sessionId) {
            await fetch(ShopifyConfig.getLogoutUrl(), {
                method: "POST",
                headers: {
                    ...ShopifyConfig.getSessionHeaders()
                },
                cache: "no-store"
            });
        }
    }
    catch (error) {
        console.warn("Wholesale logout request failed:", error);
    }

    window.ShopifySessionId = "";
    if (typeof shopifyEngine !== "undefined") {
        shopifyEngine.setSessionId("");
    }

    const status = document.getElementById("shopifyLoginStatus");
    if (status) status.textContent = "Not connected";
    setStatus("Wholesale login session disconnected.", "success");
}

// ============================================================
// SAFESTYLE PUBLIC CATALOGUE
// ============================================================

function isSafeStyleStore() {
    const value = document.getElementById("shopifyUrl")?.value || "";
    try { return new URL(ShopifyConfig.normalizeStoreUrl(value)).hostname.endsWith("safestyle.com.au"); }
    catch (_) { return false; }
}

function updateSafeStylePanel() {
    const panel = document.getElementById("safeStylePanel");
    const button = document.getElementById("safeStylePortalButton");
    const active = isSafeStyleStore();
    if (panel) panel.style.display = active ? "block" : "none";
    if (button) button.style.display = active ? "inline-block" : "none";
}

function openSafeStylePortal() {
    window.open("https://wholesale.safestyle.com.au/portal/login", "_blank", "noopener,noreferrer");
}

async function loadSafeStylePublicCatalogue() {
    const account = document.getElementById("safeStyleAccount")?.value || "worklocker-edwardstown";
    const accountLabel = account === "tradies-wa" ? "TRADIES WORKWEAR (WA)" : "WORKLOCKER – EDWARDSTOWN (IWS21500)";
    updateLoader("Loading SafeStyle public catalogue...", 10, "Wholesale portal authentication is not being automated.");
    setStatus("Retrieving SafeStyle public catalogue and public stock feed...", "info");
    const response = await fetch(`/api/safestyle/catalogue?account=${encodeURIComponent(account)}`, { headers: { Accept: "application/json" }, cache: "no-store" });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !Array.isArray(result.products)) throw new Error(result.error || `SafeStyle catalogue failed (HTTP ${response.status}).`);

    shopifyEngine.reset();
    shopifyEngine.store = "https://wholesale.safestyle.com.au";
    shopifyEngine.addProducts(result.products);
    const extras = new Map(result.products.map(p => [String(p.sku || "").toUpperCase(), p]));
    shopifyProducts = shopifyEngine.products;
    shopifyProducts.forEach(item => {
        const extra = extras.get(String(item.originalSku || "").toUpperCase()) || {};
        item.supplier = "SafeStyle (PUBLIC CATALOGUE)";
        item.dataSource = "PUBLIC CATALOGUE";
        item.wholesalePrice = null;
        item.price = null;
        item.rrp = Number(extra.rrp || 0);
        item.publicAvailability = extra.publicAvailability || "NOT AVAILABLE";
        item.stockSource = extra.stockSource || result.stockSource || "NOT AVAILABLE";
        item.available = Boolean(extra.stockAvailable);
        item.stock = item.publicAvailability;
        item.variantId = null; // SafeStyle portal product IDs are not Shopify cart variant IDs.
        item.handle = extra.handle || item.handle;
        item.productUrl = extra.url || "";
    });

    buildProductIndexes();
    matchedRows = shopifyProducts.map(product => ({
        found: true,
        code: getOriginalSku(product),
        mappedCode: normalise(product.mappedSku || convertSku(getOriginalSku(product))),
        description: product.title || "",
        qty: Number(AppConfig?.defaultQty || 1),
        selected: true,
        product
    }));
    render();
    const barcodeButton = document.getElementById("loadBarcodesButton");
    if (barcodeButton) barcodeButton.disabled = shopifyProducts.length === 0;
    updateLoader(`Loaded ${shopifyProducts.length.toLocaleString()} SafeStyle public products.`, 100, "No wholesale prices imported. Barcode lookup remains on-demand.");
    setStatus(`Loaded ${shopifyProducts.length.toLocaleString()} SafeStyle products for ${accountLabel}. PUBLIC CATALOGUE data only. Stock feed: ${result.stockSource}. Account-to-stock mapping is unverified.`, "warning");
}

// ============================================================
// LOAD SHOPIFY PRODUCTS
// ============================================================

async function loadProducts() {

    const barcodeButtonAtStart = document.getElementById("loadBarcodesButton");
    if (barcodeButtonAtStart) {
        barcodeButtonAtStart.disabled = true;
        barcodeButtonAtStart.textContent = "Load Barcodes";
    }

    showLoader(
        "Loading Shopify products...",
        0
    );


    setStatus(
        "Connecting to Shopify..."
    );


    try {

        const input =
            document.getElementById(
                "shopifyUrl"
            );


        if (!input) {

            throw new Error(
                "Shopify URL input not found."
            );

        }


        const store =
            input.value.trim();


        if (!store) {

            throw new Error(
                "Please enter the Shopify store URL."
            );

        }

        // SafeStyle uses a custom portal rather than Shopify's standard
        // /products.json and /account/login endpoints. Load its public data
        // through the dedicated read-only backend route.
        if (new URL(ShopifyConfig.normalizeStoreUrl(store)).hostname.endsWith("safestyle.com.au")) {
            await loadSafeStylePublicCatalogue();
            return;
        }

        // The temporary authenticated session is held in memory only.
        shopifyEngine.setSessionId(window.ShopifySessionId || "");

        updateLoader(
            "Downloading Shopify catalogue...",
            10,
            "Loading product pages and variants."
        );


        // ====================================================
        // SHOPIFY LOAD + BARCODE ENRICHMENT
        //
        // shopifyEngine.load() returns ONE ROW PER VARIANT.
        // Catalogue and barcode requests go through our Node proxy.
        // The backend handles CORS, safe Shopify throttling, 429 backoff,
        // caching and bounded concurrency. The Shopify store URL still
        // comes from the existing input box.
        // ====================================================

        shopifyProducts =
            await shopifyEngine.load(
                store,
                progress => {

                    if (!progress)
                        return;

                    if (
                        progress.stage ===
                        "catalogue-page"
                    ) {

                        updateLoader(
                            progress.message ||
                                "Downloading Shopify catalogue...",
                            15,
                            `${Number(
                                progress.variantsLoaded || 0
                            ).toLocaleString()} variants loaded so far.`
                        );

                        return;

                    }


                    if (
                        progress.stage ===
                        "catalogue-complete"
                    ) {

                        updateLoader(
                            "Shopify catalogue loaded.",
                            30,
                            `${Number(
                                progress.variantsLoaded || 0
                            ).toLocaleString()} variants found. Barcode lookup has not started.`
                        );

                        return;

                    }


                    if (
                        progress.stage ===
                        "barcode-progress"
                    ) {

                        const current =
                            Number(
                                progress.current || 0
                            );

                        const total =
                            Number(
                                progress.total || 0
                            );

                        const ratio =
                            total > 0
                                ? current / total
                                : 1;

                        const percent =
                            30 +
                            ratio * 50;

                        const stats =
                            progress.stats || {};

                        updateLoader(
                            progress.message ||
                                "Retrieving product barcodes...",
                            percent,
                            `${Number(
                                stats.barcodesTotal || 0
                            ).toLocaleString()} barcodes found • ${Number(
                                stats.cacheHits || 0
                            ).toLocaleString()} browser cached • ${Number(
                                stats.serverCacheHits || 0
                            ).toLocaleString()} server cached • ${Number(
                                stats.failedRequests || 0
                            ).toLocaleString()} failed`
                        );

                        return;

                    }


                    if (
                        progress.stage ===
                        "barcode-complete"
                    ) {

                        const stats =
                            progress.stats || {};

                        updateLoader(
                            "Barcode enrichment complete.",
                            82,
                            `${Number(
                                stats.barcodesTotal || 0
                            ).toLocaleString()} barcodes available • ${Number(
                                stats.barcodesAdded || 0
                            ).toLocaleString()} added`
                        );

                    }

                }
            );


        updateLoader(
            `Loaded ${shopifyProducts.length.toLocaleString()} variants. Building indexes...`,
            86
        );


        buildProductIndexes();


        updateLoader(
            "Preparing results...",
            92
        );


        matchedRows =
            shopifyProducts.map(
                product => ({

                    found: true,

                    code:
                        getOriginalSku(
                            product
                        ),

                    mappedCode:
                        normalise(
                            product.mappedSku ||
                            convertSku(
                                getOriginalSku(
                                    product
                                )
                            )
                        ),

                    description:
                        product.title ||
                        "",

                    qty:
                        Number(
                            AppConfig?.defaultQty ||
                            1
                        ),

                    selected:
                        true,

                    product:
                        product

                })
            );


        render();


        updateLoader(
            `Loaded ${shopifyProducts.length.toLocaleString()} Shopify variants.`,
            100,
            "Barcode lookup is waiting. Click Load Barcodes when you need it."
        );

        const barcodeButton = document.getElementById("loadBarcodesButton");
        if (barcodeButton) barcodeButton.disabled = shopifyProducts.length === 0;

        setStatus(
            `Loaded ${shopifyProducts.length.toLocaleString()} Shopify variants. Barcodes not requested yet.`,
            "success"
        );

    }

    catch (error) {

        console.error(
            "Shopify loading error:",
            error
        );


        setStatus(
            error.message || "Failed to load Shopify products.",
            "error"
        );


        alert(
            error.message ||
            "Unable to load Shopify products."
        );

    }

    finally {

        setTimeout(
            hideLoader,
            500
        );

    }

}


// ============================================================
// LOAD BARCODES ON DEMAND
// ============================================================

async function loadSafeStyleBarcodes() {
    const button = document.getElementById("loadBarcodesButton");
    const handles = [...new Set(shopifyProducts.map(p => p.handle).filter(Boolean))];
    if (!handles.length) throw new Error("SafeStyle product page references are missing; no barcode lookup can be made.");
    if (button) { button.disabled = true; button.textContent = "Loading Barcodes..."; }
    showLoader("Retrieving SafeStyle barcodes...", 5);
    try {
        const response = await fetch("/api/safestyle/barcodes", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ handles }), cache: "no-store"
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !Array.isArray(result.results)) throw new Error(result.error || `SafeStyle barcode lookup failed (HTTP ${response.status}).`);
        const byHandle = new Map(result.results.map(row => [row.handle, row.barcode || ""]));
        let found = 0;
        shopifyProducts.forEach(product => {
            const barcode = byHandle.get(product.handle) || "";
            if (barcode) { product.barcode = barcode; found++; }
        });
        buildProductIndexes();
        render();
        updateLoader("SafeStyle barcode lookup complete.", 100, `${found.toLocaleString()} barcodes found from ${handles.length.toLocaleString()} product pages.`);
        setStatus(`SafeStyle barcode lookup complete: ${found.toLocaleString()} barcodes found. Public catalogue data only.`, "success");
        if (button) button.textContent = "Refresh Barcodes";
    } finally {
        if (button) button.disabled = false;
        setTimeout(hideLoader, 500);
    }
}

async function loadBarcodes() {

    if (barcodeLoading) return;

    if (!shopifyProducts.length) {
        setStatus("Load products before requesting barcodes.", "warning");
        return;
    }

    const button = document.getElementById("loadBarcodesButton");
    barcodeLoading = true;
    if (button) {
        button.disabled = true;
        button.textContent = "Loading Barcodes...";
    }

    showLoader("Preparing barcode lookup...", 0);
    setStatus("Barcode retrieval started...", "info");

    try {
        if (isSafeStyleStore()) {
            await loadSafeStyleBarcodes();
            return;
        }

        const stats = await shopifyEngine.loadBarcodes(progress => {
            if (!progress) return;

            if (progress.stage === "barcode-progress") {
                const current = Number(progress.current || 0);
                const total = Number(progress.total || 0);
                const percent = total ? Math.round((current / total) * 100) : 0;
                const details = progress.stats || {};

                updateLoader(
                    progress.message || "Retrieving barcodes...",
                    percent,
                    `${current.toLocaleString()} / ${total.toLocaleString()} products processed • ${Number(details.barcodesTotal || 0).toLocaleString()} barcodes found`
                );
            }
        });

        // Rebuild the lookup maps and redraw the table so newly retrieved
        // barcodes appear immediately without losing selected quantities.
        buildProductIndexes();
        render();

        const total = Number(stats?.barcodesTotal || 0);
        const added = Number(stats?.barcodesAdded || 0);
        const failed = Number(stats?.failedRequests || 0);

        updateLoader(
            "Barcode retrieval complete.",
            100,
            `${total.toLocaleString()} barcodes available • ${added.toLocaleString()} added`
        );

        setStatus(
            `Barcode retrieval complete: ${total.toLocaleString()} barcodes available, ${added.toLocaleString()} newly added${failed ? `, ${failed.toLocaleString()} product requests failed` : ""}.`,
            failed ? "warning" : "success"
        );

        if (button) button.textContent = "Refresh Barcodes";
    }
    catch (error) {
        console.error("Barcode retrieval error:", error);
        setStatus(error.message || "Unable to retrieve barcodes.", "error");
        if (button) button.textContent = "Retry Barcodes";
    }
    finally {
        barcodeLoading = false;
        if (button) button.disabled = false;
        setTimeout(hideLoader, 500);
    }
}


// ============================================================
// EXCEL INPUT
// ============================================================

const excelInput =
    document.getElementById(
        "excelFile"
    );


if (excelInput) {

    excelInput.addEventListener(
        "change",
        handleExcel
    );

}


// ============================================================
// HANDLE EXCEL
// ============================================================

function handleExcel(event) {

    const file =
        event.target.files[0];


    if (!file)
        return;


    showLoader(
        `Reading ${file.name}...`,
        0
    );


    setStatus(
        `Reading ${file.name}...`
    );


    const reader =
        new FileReader();


    reader.onload =
        function(e) {

            try {

                updateLoader(
                    "Opening Excel file...",
                    20
                );


                const workbook =
                    XLSX.read(
                        e.target.result,
                        {
                            type:
                                "binary"
                        }
                    );


                updateLoader(
                    "Reading worksheet...",
                    40
                );


                const sheet =
                    workbook.Sheets[
                        workbook.SheetNames[0]
                    ];


                if (!sheet) {

                    throw new Error(
                        "No worksheet found."
                    );

                }


                const data =
                    XLSX.utils.sheet_to_json(
                        sheet,
                        {
                            defval: ""
                        }
                    );


                updateLoader(
                    `${data.length.toLocaleString()} Excel rows found.`,
                    50
                );


                setTimeout(
                    () => {

                        try {

                            matchProducts(
                                data
                            );

                        }

                        catch (error) {

                            console.error(
                                error
                            );

                            hideLoader();

                            alert(
                                error.message ||
                                "Error matching Excel file."
                            );

                        }

                    },
                    30
                );

            }

            catch (error) {

                console.error(
                    "Excel reading error:",
                    error
                );


                hideLoader();

                setStatus(
                    "Unable to read Excel file.",
                    "error"
                );


                alert(
                    error.message ||
                    "Unable to read Excel file."
                );

            }

        };


    reader.onerror =
        function() {

            hideLoader();

            alert(
                "Unable to read the selected file."
            );

        };


    reader.readAsBinaryString(
        file
    );

}


// ============================================================
// FIND PRODUCT
// ============================================================

function findProduct(
    code,
    mappedCode,
    description
) {

    const cleanCode =
        normalise(code);


    const cleanMapped =
        normalise(mappedCode);


    const cleanDescription =
        normalise(description);


    // ========================================================
    // 1. EXACT ORIGINAL SKU
    // ========================================================

    if (cleanCode) {

        const exact =
            skuMap.get(
                cleanCode
            );

        if (exact)
            return exact;

    }


    // ========================================================
    // 2. EXACT MAPPED SKU
    // ========================================================

    if (cleanMapped) {

        const exactMapped =
            skuMap.get(
                cleanMapped
            );

        if (exactMapped)
            return exactMapped;

    }


    // ========================================================
    // 3. BARCODE
    // ========================================================

    if (cleanCode) {

        const barcode =
            barcodeMap.get(
                cleanCode
            );

        if (barcode)
            return barcode;

    }


    // ========================================================
    // 4. PREFIX
    // ========================================================

    if (cleanCode) {

        const lowerCode =
            cleanCode.toLowerCase();


        const direct =
            skuLowerMap.get(
                lowerCode
            );


        if (direct)
            return direct;


        for (
            const [
                skuLower,
                product
            ]
            of skuLowerMap
        ) {

            if (
                skuLower.startsWith(
                    lowerCode
                )
            ) {

                return product;

            }

        }

    }


    // ========================================================
    // 5. PARTIAL SKU
    // ========================================================

    if (cleanCode) {

        const lowerCode =
            cleanCode.toLowerCase();


        for (
            const [
                skuLower,
                product
            ]
            of skuLowerMap
        ) {

            if (
                skuLower.includes(
                    lowerCode
                )
            ) {

                return product;

            }


            if (
                lowerCode.includes(
                    skuLower
                )
            ) {

                return product;

            }

        }

    }


    // ========================================================
    // 6. EXACT DESCRIPTION
    // ========================================================

    if (cleanDescription) {

        const exactDescription =
            descriptionMap.get(
                cleanDescription
            );


        if (exactDescription)
            return exactDescription;


        // Partial description

        for (
            const [
                productDescription,
                product
            ]
            of descriptionMap
        ) {

            if (
                productDescription.includes(
                    cleanDescription
                )
            ) {

                return product;

            }

        }

    }


    return null;

}


// ============================================================
// MATCH EXCEL PRODUCTS
// ============================================================

function matchProducts(rows) {

    matchedRows = [];


    const totalRows =
        rows.length;


    if (totalRows === 0) {

        hideLoader();

        setStatus(
            "No rows found in the Excel file.",
            "error"
        );

        return;

    }


    // ========================================================
    // DETECT COLUMNS
    // ========================================================

    const columns =
        Object.keys(
            rows[0] || {}
        );


    const columnMap =
        new Map();


    columns.forEach(
        column => {

            columnMap.set(
                normaliseColumnName(
                    column
                ),
                column
            );

        }
    );


    function findColumn(
        possibleNames
    ) {

        for (
            const name
            of possibleNames
        ) {

            const key =
                normaliseColumnName(
                    name
                );


            if (
                columnMap.has(
                    key
                )
            ) {

                return columnMap.get(
                    key
                );

            }

        }

        return null;

    }


    const codeColumn =
        findColumn([
            "Code",
            "LINECODE"
        ]);


    const descriptionColumn =
        findColumn([
            "Description",
            "LINEDESCRIPTION"
        ]);


    const qtyColumn =
        findColumn([
            "Order Qty",
            "ORDERQTY",
            "ORDERATY"
        ]);


    if (!codeColumn) {

        throw new Error(
            "Could not find the Code / LINECODE column in the Excel file."
        );

    }


    if (!descriptionColumn) {

        throw new Error(
            "Could not find the Description / LINEDESCRIPTION column in the Excel file."
        );

    }


    if (!qtyColumn) {

        throw new Error(
            "Could not find the Order Qty / ORDERQTY column in the Excel file."
        );

    }


    // ========================================================
    // MATCH EACH ROW
    // ========================================================

    for (
        let i = 0;
        i < totalRows;
        i++
    ) {

        const row =
            rows[i];


        const code =
            normalise(
                row[codeColumn]
            );


        const description =
            normalise(
                row[descriptionColumn]
            );


        const qty =
            Number(
                row[qtyColumn] || 0
            );


        const mappedCode =
            normalise(
                row.mappedCode ||
                row.MappedCode ||
                convertSku(code)
            );


        const product =
            findProduct(
                code,
                mappedCode,
                description
            );


        matchedRows.push({

            found:
                !!product,

            code,

            mappedCode,

            description,

            qty,

            selected:
                !!product,

            product

        });


        // Progress every 100 rows

        if (
            i % 100 === 0 ||
            i === totalRows - 1
        ) {

            const percent =
                50 +
                (
                    (i + 1) /
                    totalRows
                ) * 45;


            updateLoader(

                `Matching products... ${
                    (
                        i + 1
                    ).toLocaleString()
                } / ${
                    totalRows.toLocaleString()
                }`,

                percent,

                `Code: ${
                    code || "N/A"
                }`

            );

        }

    }


    updateLoader(
        "Building results table...",
        98
    );


    setTimeout(
        () => {

            render();


            const found =
                matchedRows.filter(
                    row =>
                        row.found
                ).length;


            const notFound =
                matchedRows.length -
                found;


            setStatus(

                `Matching complete — ${
                    found.toLocaleString()
                } found, ${
                    notFound.toLocaleString()
                } not found.`,

                "success"

            );


            hideLoader();

        },
        30
    );

}


// ============================================================
// RENDER TABLE
// ============================================================

function render() {

    const table =
        document.querySelector(
            "table"
        );


    if (
        table &&
        $.fn.DataTable.isDataTable(
            table
        )
    ) {

        $(table)
            .DataTable()
            .destroy();

    }


    const tbody =
        document.getElementById(
            "results"
        );


    if (!tbody)
        return;


    let html = "";


    matchedRows.forEach(
        (row, index) => {

            const product =
                row.product;


            const variantId =
                getVariantId(
                    product
                );


            const variantName =
                getVariantName(
                    product
                );


            const sku =
                getOriginalSku(
                    product
                ) ||
                row.code;


            const mappedSku =
                normalise(
                    product?.mappedSku ||
                    row.mappedCode
                );


            html += `

                <tr>

                    <!-- SELECT -->

                    <td>

                        ${
                            row.found
                            ?

                            `<input
                                type="checkbox"
                                class="cartSelect"
                                data-row-index="${index}"
                                ${
                                    row.selected
                                    ? "checked"
                                    : ""
                                }
                                onchange="
                                    changeSelection(
                                        ${index},
                                        this.checked
                                    )
                                "
                            >`

                            :

                            ""

                        }

                    </td>


                    <!-- STATUS -->

                    <td
                        class="${
                            row.found
                            ? "match"
                            : "nomatch"
                        }"
                    >

                        ${
                            row.found
                            ? "FOUND"
                            : "NOT FOUND"
                        }

                    </td>


                    <!-- PRODUCT -->

                    <td>

                        ${
                            escapeHtml(
                                product?.title ||
                                row.description ||
                                ""
                            )
                        }

                    </td>


                    <!-- SKU -->

                    <td>

                        ${
                            escapeHtml(
                                sku
                            )
                        }

                    </td>


                    <!-- MAPPED SKU -->

                    <td>

                        ${
                            escapeHtml(
                                mappedSku
                            )
                        }

                    </td>


                    <!-- VARIANT ID -->

                    <td>

                        ${
                            escapeHtml(
                                variantId
                            )
                        }

                    </td>


                    <!-- VARIANT NAME -->

                    <td>

                        ${
                            escapeHtml(
                                variantName
                            )
                        }

                    </td>


                    <!-- ORDER QTY -->

                    <td>

                        <input

                            type="number"

                            min="0"

                            class="qtyInput"

                            value="${
                                Number(
                                    row.qty
                                ) || 0
                            }"

                            data-row-index="${index}"

                            onchange="
                                updateQuantity(
                                    ${index},
                                    this.value
                                )
                            "

                        >

                    </td>


                    <!-- WHOLESALE PRICE -->

                    <td>

                        ${
                            product?.dataSource === "PUBLIC CATALOGUE"
                                ? "NOT AVAILABLE (WHOLESALE)"
                                : product?.price !== undefined && product?.price !== null && product?.price !== ""
                                    ? `$${Number(product.price).toFixed(2)}`
                                    : ""
                        }

                    </td>


                    <!-- RRP -->

                    <td>

                        ${
                            product?.rrp !== undefined &&
                            product?.rrp !== null &&
                            product?.rrp !== ""

                            ?

                            `$${Number(
                                product.rrp
                            ).toFixed(2)}`

                            :

                            ""

                        }

                    </td>


                    <!-- BARCODE -->

                    <td>

                        ${
                            escapeHtml(
                                product?.barcode ||
                                ""
                            )
                        }

                    </td>


                    <!-- SUPPLIER -->

                    <td>

                        ${
                            escapeHtml(
                                product?.supplier ||
                                "n/a"
                            )
                        }

                    </td>


                    <!-- STOCK -->

                    <td>

                        ${
                            product?.stock ??
                            "n/a"
                        }

                    </td>


                    <!-- AVAILABLE -->

                    <td
                        class="${
                            product?.available
                            ? "available"
                            : "unavailable"
                        }"
                    >

                        ${
                            product?.dataSource === "PUBLIC CATALOGUE"
                                ? escapeHtml(product?.publicAvailability || "NOT AVAILABLE")
                                : product?.available ? "YES" : "NO"
                        }

                    </td>


                </tr>

            `;

        }
    );


    tbody.innerHTML =
        html;


    initDataTable();


    updateCheckboxes();

    updateSelectAll();

    updateSummary();

}


// ============================================================
// UPDATE QUANTITY
// ============================================================

function updateQuantity(
    index,
    value
) {

    const row =
        matchedRows[index];


    if (!row)
        return;


    let quantity =
        Number(value);


    if (
        !Number.isFinite(
            quantity
        )
    ) {

        quantity = 0;

    }


    if (quantity < 0)
        quantity = 0;


    row.qty =
        quantity;


    const input =
        document.querySelector(
            `.qtyInput[data-row-index="${index}"]`
        );


    if (input) {

        input.value =
            quantity;

    }

}


// ============================================================
// BUILD CART
// ============================================================

async function buildCart() {

    if (matchedRows.some(row => row.selected && row.product && !row.product.variantId)) {
        alert("SafeStyle public catalogue products do not expose verified Shopify variant IDs. The catalogue can be matched and exported, but Build Cart is unavailable until SafeStyle provides an authorised ordering/API integration.");
        return;
    }


    try {

        const selected =
            matchedRows.filter(
                row =>
                    row.selected &&
                    row.found &&
                    row.product
            );


        if (
            selected.length === 0
        ) {

            alert(
                "Please select at least one product."
            );

            return;

        }


        showLoader(
            "Preparing selected products for cart...",
            0
        );


        setStatus(
            `Preparing ${
                selected.length.toLocaleString()
            } selected products...`
        );


        const input =
            document.getElementById(
                "shopifyUrl"
            );


        const store =
            input.value.trim();


        if (!store) {

            throw new Error(
                "Please enter the Shopify store URL."
            );

        }


        cartManager.setStore(
            store
        );


        cartManager.clear();


        let added =
            0;


        selected.forEach(
            row => {

                const product =
                    row.product;


                // IMPORTANT:
                //
                // Always use Shopify Variant ID.
                //
                // NOT mapped SKU.
                //
                // NOT product ID.

                const variantId =
                    getVariantId(
                        product
                    );


                if (!variantId)
                    return;


                const quantity =
                    Number(
                        row.qty
                    );


                if (
                    !Number.isFinite(
                        quantity
                    ) ||
                    quantity <= 0
                ) {

                    return;

                }


                cartManager.add(
                    variantId,
                    quantity
                );


                added++;

            }
        );


        if (added === 0) {

            throw new Error(
                "No valid Shopify variants were selected."
            );

        }


        updateLoader(
            "Sending selected products to Shopify cart...",
            80
        );


        await cartManager.checkout();


        updateLoader(
            "Cart ready.",
            100
        );


        setStatus(
            `${
                added.toLocaleString()
            } selected Shopify variants sent to cart.`,
            "success"
        );

    }

    catch (error) {

        console.error(
            "Build cart error:",
            error
        );


        setStatus(
            "Unable to build Shopify cart.",
            "error"
        );


        alert(
            error.message ||
            "Unable to build Shopify cart."
        );

    }

    finally {

        setTimeout(
            hideLoader,
            500
        );

    }

}


// ============================================================
// RESET
// ============================================================

function resetAll() {

    showLoader(
        "Resetting Order Builder...",
        0
    );


    setTimeout(
        () => {

            const search =
                document.getElementById(
                    "search"
                );


            if (search)
                search.value = "";


            matchedRows.forEach(
                row => {

                    row.selected =
                        !!row.found;

                    row.qty =
                        Number(
                            AppConfig?.defaultQty ||
                            1
                        );

                }
            );


            if (productTable) {

                try {

                    productTable
                        .search("")
                        .columns()
                        .search("");


                    productTable
                        .order([
                            [2, "asc"]
                        ]);


                    productTable.draw();

                }

                catch (error) {

                    console.warn(
                        "DataTable reset warning:",
                        error
                    );

                }

            }


            render();


            updateSummary();

            updateSelectAll();


            window.scrollTo({

                top: 0,

                behavior: "smooth"

            });


            updateLoader(
                "Order Builder reset.",
                100
            );


            setStatus(
                "Order Builder has been reset.",
                "success"
            );


            setTimeout(
                hideLoader,
                300
            );

        },
        30
    );

}


// ============================================================
// EXPORT CSV
// ============================================================

// function exportCSV() {

//     const selectedRows =
//         matchedRows.filter(
//             row =>
//                 row.selected &&
//                 row.found
//         );


//     if (
//         selectedRows.length === 0
//     ) {

//         alert(
//             "Please select at least one product before exporting."
//         );

//         return;

//     }


//     showLoader(
//         "Preparing selected products for export...",
//         0
//     );


//     setTimeout(
//         () => {

//             try {

//                 const csv = [];


//                 csv.push(

//                     [

//                         "Status",

//                         "Product",

//                         "SKU",

//                         "MappedSKU",

//                         "Variant ID",

//                         "Variant Name",

//                         "Order Qty",

//                         "Wholesale Price",

//                         "RRP",

//                         "Barcode",

//                         "Supplier",

//                         "Stock",

//                         "Available"

//                     ].join(",")

//                 );


//                 selectedRows.forEach(
//                     row => {

//                         const product =
//                             row.product;


//                         const variantId =
//                             getVariantId(
//                                 product
//                             );


//                         const variantName =
//                             getVariantName(
//                                 product
//                             );


//                         csv.push(

//                             [

//                                 row.found
//                                     ? "FOUND"
//                                     : "NOT FOUND",


//                                 csvEscape(
//                                     product?.title ||
//                                     row.description
//                                 ),


//                                 csvEscape(
//                                     getOriginalSku(
//                                         product
//                                     ) ||
//                                     row.code
//                                 ),


//                                 csvEscape(
//                                     product?.mappedSku ||
//                                     row.mappedCode
//                                 ),


//                                 csvEscape(
//                                     variantId
//                                 ),


//                                 csvEscape(
//                                     variantName
//                                 ),


//                                 Number(
//                                     row.qty
//                                 ) || 0,


//                                 product?.price ??
//                                     "",


//                                 product?.rrp ??
//                                     "",


//                                 csvEscape(
//                                     product?.barcode ||
//                                     ""
//                                 ),


//                                 csvEscape(
//                                     product?.supplier ||
//                                     ""
//                                 ),


//                                 product?.stock ??
//                                     "",


//                                 product?.available
//                                     ? "YES"
//                                     : "NO"

//                             ].join(",")

//                         );

//                     }
//                 );


//                 const blob =
//                     new Blob(

//                         [
//                             csv.join(
//                                 "\n"
//                             )
//                         ],

//                         {
//                             type:
//                                 "text/csv;charset=utf-8;"
//                         }

//                     );


//                 const url =
//                     URL.createObjectURL(
//                         blob
//                     );


//                 const link =
//                     document.createElement(
//                         "a"
//                     );


//                 link.href =
//                     url;


//                 // link.download = "Matched_Selected_Results.csv";
                
//                 // ============================================================
//                 // GET THE ACTUAL SHOPIFY STORE URL
//                 // ============================================================

//                 const shopifyInput =
//                     document.getElementById(
//                         "shopifyUrl"
//                     );

//                 const shopifyStoreUrl =
//                     shopifyInput
//                         ? shopifyInput.value.trim()
//                         : "";


//                 // ============================================================
//                 // DOWNLOAD FILENAME
//                 // ============================================================
//                 //
//                 // IMPORTANT:
//                 // Use the Shopify URL, NOT the temporary Blob URL.
//                 //
//                 // ============================================================

//                 link.download =
//                     getDownloadFilename(
//                         shopifyStoreUrl,
//                         "csv"
//                     );

//                 document.body.appendChild(
//                     link
//                 );


//                 link.click();


//                 document.body.removeChild(
//                     link
//                 );


//                 URL.revokeObjectURL(
//                     url
//                 );


//                 setStatus(
//                     `${
//                         selectedRows.length.toLocaleString()
//                     } selected products exported.`,
//                     "success"
//                 );


//             }

//             catch (error) {

//                 console.error(
//                     "Export error:",
//                     error
//                 );


//                 alert(
//                     "Unable to export selected products."
//                 );

//             }

//             finally {

//                 hideLoader();

//             }

//         },
//         30
//     );

// }

// ============================================================
// EXPORT XLSX
// ============================================================
//
// Exports only selected + found products to a real Excel
// .xlsx file.
//
// Filename example:
//
// BAD_Workwear_2026-09-16_13-05-32.xlsx
//
// Uses the same XLSX library already used by handleExcel().
//
// ============================================================

function exportCSV() {

    const selectedRows =
        matchedRows.filter(
            row =>
                row.selected &&
                row.found
        );

    if (
        selectedRows.length === 0
    ) {
        alert(
            "Please select at least one product before exporting."
        );
        return;
    }

    showLoader(
        "Preparing Excel export...",
        0
    );

    setTimeout(
        () => {

            try {

                updateLoader(
                    "Building Excel data...",
                    20
                );

                // ========================================================
                // GET SHOPIFY STORE URL
                // ========================================================

                const shopifyInput =
                    document.getElementById(
                        "shopifyUrl"
                    );

                const shopifyStoreUrl =
                    shopifyInput
                        ? shopifyInput.value.trim()
                        : "";

                // ========================================================
                // BUILD EXCEL DATA
                // ========================================================

                const excelData = [];

                // Header row
                excelData.push([
                    "Status",
                    "Product",
                    "SKU",
                    "MappedSKU",
                    "Variant ID",
                    "Variant Name",
                    "Order Qty",
                    "Wholesale Price",
                    "RRP",
                    "Barcode",
                    "Supplier",
                    "Stock",
                    "Available"
                ]);

                // ========================================================
                // ADD SELECTED PRODUCTS
                // ========================================================

                selectedRows.forEach(
                    (row, index) => {

                        const product =
                            row.product;

                        const variantId =
                            getVariantId(
                                product
                            );

                        const variantName =
                            getVariantName(
                                product
                            );

                        const sku =
                            getOriginalSku(
                                product
                            ) ||
                            row.code;

                        const mappedSku =
                            normalise(
                                product?.mappedSku ||
                                row.mappedCode
                            );

                        const quantity =
                            Number(
                                row.qty
                            ) || 0;

                        const wholesalePrice =
                            product?.price !== undefined &&
                            product?.price !== null &&
                            product?.price !== ""
                                ? Number(product.price)
                                : "";

                        const rrp =
                            product?.rrp !== undefined &&
                            product?.rrp !== null &&
                            product?.rrp !== ""
                                ? Number(product.rrp)
                                : "";

                        const barcode =
                            product?.barcode ||
                            "";

                        const supplier =
                            product?.supplier ||
                            "";

                        const stock =
                            product?.stock ??
                            "";

                        const available =
                            product?.available
                                ? "YES"
                                : "NO";

                        excelData.push([

                            row.found
                                ? "FOUND"
                                : "NOT FOUND",

                            product?.title ||
                            row.description ||
                            "",

                            sku,

                            mappedSku,

                            variantId,

                            variantName,

                            quantity,

                            wholesalePrice,

                            rrp,

                            barcode,

                            supplier,

                            stock,

                            available
                        ]);

                        // Update progress
                        if (
                            index % 100 === 0 ||
                            index === selectedRows.length - 1
                        ) {

                            const percent =
                                20 +
                                (
                                    (index + 1) /
                                    selectedRows.length
                                ) * 60;

                            updateLoader(
                                `Preparing Excel rows... ${
                                    (index + 1).toLocaleString()
                                } / ${
                                    selectedRows.length.toLocaleString()
                                }`,
                                percent
                            );
                        }
                    }
                );

                // ========================================================
                // CREATE WORKSHEET
                // ========================================================

                updateLoader(
                    "Creating Excel worksheet...",
                    85
                );

                const worksheet =
                    XLSX.utils.aoa_to_sheet(
                        excelData
                    );

                // ========================================================
                // COLUMN WIDTHS
                // ========================================================

                worksheet["!cols"] = [

                    { wch: 12 }, // Status
                    { wch: 40 }, // Product
                    { wch: 20 }, // SKU
                    { wch: 20 }, // MappedSKU
                    { wch: 18 }, // Variant ID
                    { wch: 25 }, // Variant Name
                    { wch: 12 }, // Order Qty
                    { wch: 18 }, // Wholesale Price
                    { wch: 15 }, // RRP
                    { wch: 20 }, // Barcode
                    { wch: 25 }, // Supplier
                    { wch: 12 }, // Stock
                    { wch: 12 }  // Available

                ];

                // ========================================================
                // FORMAT HEADER
                // ========================================================

                const headerRange =
                    XLSX.utils.decode_range(
                        worksheet["!ref"]
                    );

                for (
                    let column = headerRange.s.c;
                    column <= headerRange.e.c;
                    column++
                ) {

                    const cellAddress =
                        XLSX.utils.encode_cell({
                            r: 0,
                            c: column
                        });

                    const cell =
                        worksheet[cellAddress];

                    if (cell) {

                        cell.s = {

                            font: {
                                bold: true
                            },

                            alignment: {
                                horizontal: "center",
                                vertical: "center"
                            }

                        };

                    }

                }

                // ========================================================
                // FORMAT PRICE COLUMNS
                // ========================================================

                for (
                    let rowIndex = 1;
                    rowIndex <= headerRange.e.r;
                    rowIndex++
                ) {

                    // Wholesale Price = column H
                    const wholesaleCell =
                        worksheet[
                            XLSX.utils.encode_cell({
                                r: rowIndex,
                                c: 7
                            })
                        ];

                    if (wholesaleCell) {
                        wholesaleCell.z =
                            '$#,##0.00';
                    }

                    // RRP = column I
                    const rrpCell =
                        worksheet[
                            XLSX.utils.encode_cell({
                                r: rowIndex,
                                c: 8
                            })
                        ];

                    if (rrpCell) {
                        rrpCell.z =
                            '$#,##0.00';
                    }

                }

                // ========================================================
                // FREEZE HEADER ROW
                // ========================================================

                worksheet["!freeze"] = {
                    xSplit: 0,
                    ySplit: 1
                };

                // ========================================================
                // CREATE WORKBOOK
                // ========================================================

                updateLoader(
                    "Creating Excel workbook...",
                    92
                );

                const workbook =
                    XLSX.utils.book_new();

                XLSX.utils.book_append_sheet(
                    workbook,
                    worksheet,
                    "Shopify Export"
                );

                // ========================================================
                // DOWNLOAD FILENAME
                // ========================================================

                const filename =
                    getDownloadFilename(
                        shopifyStoreUrl,
                        "xlsx"
                    );

                // ========================================================
                // WRITE XLSX FILE
                // ========================================================

                updateLoader(
                    "Downloading Excel file...",
                    97
                );

                XLSX.writeFile(
                    workbook,
                    filename
                );

                // ========================================================
                // COMPLETE
                // ========================================================

                updateLoader(
                    "Excel export complete.",
                    100
                );

                setStatus(
                    `${selectedRows.length.toLocaleString()} selected products exported to Excel.`,
                    "success"
                );

            }
            catch (error) {

                console.error(
                    "XLSX export error:",
                    error
                );

                setStatus(
                    "Unable to export Excel file.",
                    "error"
                );

                alert(
                    error.message ||
                    "Unable to export Excel file."
                );

            }
            finally {

                setTimeout(
                    hideLoader,
                    500
                );

            }

        },
        30
    );
}



// ============================================================
// CSV ESCAPE
// ============================================================

function csvEscape(value) {

    if (
        value === null ||
        value === undefined
    ) {

        return "";

    }


    const text =
        String(value);


    if (
        text.includes(",") ||
        text.includes('"') ||
        text.includes("\n")
    ) {

        return `"${text.replace(
            /"/g,
            '""'
        )}"`;

    }


    return text;

}


// ============================================================
// SEARCH
// ============================================================
//
// IMPORTANT:
//
// Search uses DataTables.
//
// We do NOT call render()
// for every keystroke.
//
// This preserves selection and
// prevents unnecessary rebuilding.
//
// ============================================================

const searchInput =
    document.getElementById(
        "search"
    );


if (searchInput) {

    searchInput.addEventListener(
        "input",
        function() {

            if (!productTable)
                return;


            productTable
                .search(
                    this.value
                )
                .draw();

        }
    );

}

// ============================================================
// GET SUPPLIER NAME FROM SHOPIFY URL
// ============================================================

function getSupplierNameFromUrl(url) {

    try {

        if (!url) {
            return "Shopify_Export";
        }

        // Make sure the URL has a protocol
        let cleanUrl = String(url).trim();

        if (
            !cleanUrl.startsWith("http://") &&
            !cleanUrl.startsWith("https://")
        ) {
            cleanUrl = "https://" + cleanUrl;
        }

        const parsedUrl = new URL(cleanUrl);

        const hostname =
            parsedUrl.hostname
                .toLowerCase()
                .replace(/^www\./, "");

        // ----------------------------------------------------
        // KNOWN SHOPIFY STORE
        // ----------------------------------------------------

        if (KNOWN_SHOPIFY_STORES[hostname]) {
            return KNOWN_SHOPIFY_STORES[hostname];
        }

        // ----------------------------------------------------
        // UNKNOWN SHOPIFY STORE
        // ----------------------------------------------------

        // Remove www if present
        let supplier = hostname.replace(/^www\./, "");

        // Remove common Shopify subdomain
        supplier = supplier
            .replace(/^shop\./, "")
            .replace(/^wholesale\./, "");

        // Take domain name before .com / .com.au / .au etc.
        supplier = supplier
            .split(".")[0];

        // Convert hyphens/underscores to spaces
        supplier = supplier
            .replace(/[-_]+/g, " ")
            .trim();

        // Convert to title case
        supplier = supplier
            .replace(/\b\w/g, char =>
                char.toUpperCase()
            );

        // Replace spaces with underscores for filename
        supplier = supplier
            .replace(/\s+/g, "_");

        return supplier || "Shopify_Export";

    }
    catch (error) {

        console.warn(
            "Unable to determine supplier name:",
            error
        );

        return "Shopify_Export";
    }
}


// ============================================================
// GET CURRENT TIMESTAMP
// ============================================================
//
// Format:
//
// YYYY-MM-DD_HH-MM-SS
//
// Example:
//
// 2026-09-16_10-05-32
//
// Uses the computer's local date/time.
// ============================================================

function getTimestamp() {

    const now = new Date();

    const pad = number =>
        String(number).padStart(2, "0");

    const date =
        [
            now.getFullYear(),
            pad(now.getMonth() + 1),
            pad(now.getDate())
        ].join("-");

    const time =
        [
            pad(now.getHours()),
            pad(now.getMinutes()),
            pad(now.getSeconds())
        ].join("-");

    return `${date}_${time}`;
}


// ============================================================
// BUILD DOWNLOAD FILENAME
// ============================================================
//
// Example:
//
// BAD_Workwear_2026-09-16_10-05-32.csv
//
// ============================================================

function getDownloadFilename(
    shopifyUrl,
    extension = "csv"
) {

    const supplier =
        getSupplierNameFromUrl(
            shopifyUrl
        );

    const timestamp =
        getTimestamp();

    return `${supplier}_${timestamp}.${extension}`;
}



// ============================================================
// DOM READY
// ============================================================

document.addEventListener(
    "DOMContentLoaded",
    function() {

        updateSummary();

        updateSelectAll();

    }
);

// Show SafeStyle-specific account controls when its portal URL is selected.
window.addEventListener("DOMContentLoaded", () => {
    const storeInput = document.getElementById("shopifyUrl");
    if (storeInput) { storeInput.addEventListener("input", updateSafeStylePanel); updateSafeStylePanel(); }
});
