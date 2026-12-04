// ==========================================
// Shopify AJAX Cart
// ==========================================

class CartManager {

    constructor() {

        this.store = "";

        this.items = [];

    }

    setStore(storeUrl) {

        this.store =
            ShopifyConfig.normalizeStoreUrl(storeUrl);

    }

    clear() {

        this.items = [];

    }

    add(variantId, qty) {

        if (!variantId)
            return;

        qty = Number(qty);

        if (qty <= 0)
            return;

        this.items.push({

            id: Number(variantId),

            quantity: qty

        });

    }

    // 3.2
        buildFromSelection() {

        this.clear();

        const selected =
            document.querySelectorAll(".cartSelect:checked");

        selected.forEach(cb => {

            const row =
                matchedRows[
                    cb.dataset.index
                ];

            if (!row.product)
                return;

            this.add(

                row.product.variantId,

                row.qty

            );

        });

    }

    // 3.3
    //     async upload() {

    //     if (this.items.length === 0) {

    //         alert("No products selected.");

    //         return;

    //     }

    //     const endpoint =
    //         ShopifyConfig.getCartAddUrl(this.store);

    //     document.getElementById("status").innerHTML =
    //         "Building Shopify cart...";

    //     for (const item of this.items) {

    //         const response =
    //             await fetch(endpoint, {

    //                 method: "POST",

    //                 headers: {

    //                     "Content-Type":
    //                         "application/json"

    //                 },

    //                 body: JSON.stringify(item)

    //             });

    //         if (!response.ok) {

    //             console.error(

    //                 "Failed:",

    //                 item

    //             );

    //         }

    //     }

    // }

    canUseAjaxCart() {

        try {

            return (
                window.location.origin ===
                new URL(this.store).origin
            );

        }

        catch (error) {

            return false;

        }

    }


    async upload() {

        if (this.items.length === 0) {

            alert("No products selected.");

            return false;

        }

        const endpoint =
            ShopifyConfig.getCartAddUrl(this.store);

        try {

            for (const item of this.items) {

                const response =
                    await fetch(endpoint, {

                        method: "POST",

                        credentials: "include",

                        headers: {

                            "Content-Type":"application/json",

                            "Accept":"application/json"

                        },

                        body: JSON.stringify(item)

                    });

                if (!response.ok) {

                    console.warn(

                        "AJAX rejected",

                        response.status

                    );

                    return false;

                }

            }

            return true;

        }

        catch(err){

            console.warn(err);

            return false;

        }

    }


    openLegacyCart() {

        const items = [];

        this.items.forEach(item => {

            items.push(

                `${item.id}:${item.quantity}`

            );

        });

        const url =

            `${this.store}/cart/${items.join(",")}`;

        window.open(

            url,

            "_blank"

        );

    }

    // 3.4
    //     async checkout() {

    //     await this.upload();

    //     window.open(

    //         ShopifyConfig.getCartUrl(this.store),

    //         "_blank"

    //     );

    // }
    async checkout() {

        // GitHub Pages / Render are cross-origin from the Shopify store.
        // Avoid an unnecessary cart/add.js CORS failure and directly use
        // Shopify's cart permalink format in that case.
        if (!this.canUseAjaxCart()) {

            console.log(
                "Cross-origin storefront detected; using Shopify cart URL."
            );

            this.openLegacyCart();

            return;

        }

        // Same-origin use can still take advantage of Shopify AJAX cart.
        const ajaxWorked =
            await this.upload();

        if (ajaxWorked) {

            console.log("Using AJAX Cart");

            window.open(

                ShopifyConfig.getCartUrl(this.store),

                "_blank"

            );

            return;

        }

        console.log("Falling back to Cart URL");

        this.openLegacyCart();

    }

}

const cartManager =
    new CartManager();
