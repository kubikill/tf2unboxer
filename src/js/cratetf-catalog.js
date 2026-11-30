"use strict";

const ITEMS_URL = process.env.BACKEND_URL ? `${process.env.BACKEND_URL.replace(/\/+$/, "")}/items` : null;
const CACHE_KEY = "unboxertf-cratetf-skus";
const LAST_CHECK_KEY = "unboxertf-cratetf-lastcheck";
const MIN_CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 hours
const FETCH_TIMEOUT_MS = 15 * 1000;

// SKUs in crate.tf's format, e.g. "5021;6"
let catalog = new Set();

function loadCachedCatalog() {
    try {
        const cached = JSON.parse(localStorage.getItem(CACHE_KEY));
        if (Array.isArray(cached)) {
            catalog = new Set(cached);
        }
    } catch (err) {
        console.warn("Ignoring unreadable crate.tf catalog cache", err);
    }
}

function isCheckDue() {
    try {
        const lastCheck = Number(localStorage.getItem(LAST_CHECK_KEY)) || 0;
        const now = Date.now();
        return lastCheck > now || now - lastCheck >= MIN_CHECK_INTERVAL_MS;
    } catch {
        return true;
    }
}

async function refreshCatalog(onUpdate) {
    try {
        localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
    } catch {
        // rare case when localStorage is full or disabled
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
        const res = await fetch(ITEMS_URL, { signal: controller.signal });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }
        const skus = await res.json();
        if (!Array.isArray(skus) || !skus.every(sku => typeof sku === "string")) {
            throw new Error("Unexpected response format");
        }

        catalog = new Set(skus);
        try {
            localStorage.setItem(CACHE_KEY, JSON.stringify(skus));
        } catch (err) {
            console.warn("Couldn't cache the crate.tf catalog", err);
        }
        onUpdate();
    } catch (err) {
        console.warn("Couldn't fetch the crate.tf catalog from backend, using cached data", err);
    } finally {
        clearTimeout(timeout);
    }
}

function initCrateTfCatalog(onUpdate) {
    loadCachedCatalog();
    if (ITEMS_URL && isCheckDue()) {
        refreshCatalog(onUpdate);
    }
}

function isOnCrateTf(sku) {
    return catalog.has(sku);
}

export {
    initCrateTfCatalog,
    isOnCrateTf
};
