"use strict";

/*
Markup:
data-tooltip       - tooltip text (plain text, not HTML)
data-tooltipclass  - optional extra classes for the tooltip, e.g. "tooltipbonus colorunusual"
Placement classes on the element (default: tooltiptop):
    tooltiptop, tooltipleft, tooltipright, tooltipbottom,
    tooltiptopleft, tooltiptopright, tooltipbottomleft, tooltipbottomright
    tooltipmobile<placement> - used instead on narrow portrait screens
*/

const MARGIN_PX = 8; // Minimum distance from the viewport edges
const MOBILE_QUERY = window.matchMedia("(orientation: portrait) and (max-aspect-ratio: 7 / 10)");
const PLACEMENTS = ["topleft", "topright", "bottomleft", "bottomright", "top", "bottom", "left", "right"];
const OPPOSITE = {
    top: "bottom",
    bottom: "top",
    left: "right",
    right: "left",
    topleft: "bottomleft",
    topright: "bottomright",
    bottomleft: "topleft",
    bottomright: "topright"
};

let tooltip;
let current = null;

function getPlacement(el) {
    const prefixes = MOBILE_QUERY.matches ? ["tooltipmobile", "tooltip"] : ["tooltip"];
    for (const prefix of prefixes) {
        for (const placement of PLACEMENTS) {
            if (el.classList.contains(prefix + placement)) {
                return placement;
            }
        }
    }
    return "top";
}

function getCoords(placement, rect, w, h) {
    const centerX = rect.left + (rect.width - w) / 2;
    const centerY = rect.top + (rect.height - h) / 2;
    const insetX = rect.width * 0.1;
    const insetY = rect.height * 0.1;
    switch (placement) {
        case "bottom": return { x: centerX, y: rect.bottom };
        case "left": return { x: rect.left - w, y: centerY };
        case "right": return { x: rect.right, y: centerY };
        case "topleft": return { x: rect.left + insetX - w, y: rect.top + insetY - h };
        case "topright": return { x: rect.right - insetX, y: rect.top + insetY - h };
        case "bottomleft": return { x: rect.left + insetX - w, y: rect.bottom - insetY };
        case "bottomright": return { x: rect.right - insetX, y: rect.bottom - insetY };
        default: /* top */ return { x: centerX, y: rect.top - h };
    }
}

const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

function position(el) {
    const rect = el.getBoundingClientRect();
    const w = tooltip.offsetWidth;
    const h = tooltip.offsetHeight;
    const maxX = document.documentElement.clientWidth - MARGIN_PX - w;
    const maxY = document.documentElement.clientHeight - MARGIN_PX - h;

    const fits = (placement, c) => placement === "left" || placement === "right"
        ? c.x >= MARGIN_PX && c.x <= maxX
        : c.y >= MARGIN_PX && c.y <= maxY;

    const preferred = getPlacement(el);
    let coords = getCoords(preferred, rect, w, h);
    if (!fits(preferred, coords)) {
        const opposite = getCoords(OPPOSITE[preferred], rect, w, h);
        if (fits(OPPOSITE[preferred], opposite)) {
            coords = opposite;
        }
    }

    tooltip.style.left = `${clamp(coords.x, MARGIN_PX, maxX)}px`;
    tooltip.style.top = `${clamp(coords.y, MARGIN_PX, maxY)}px`;
}

function show(el) {
    const text = el.dataset.tooltip;
    const rect = el.getBoundingClientRect();
    if (!text || (rect.width === 0 && rect.height === 0)) {
        hide();
        return;
    }
    current = el;
    tooltip.textContent = text;
    tooltip.className = `tooltipbox ${el.dataset.tooltipclass || ""}`;
    tooltip.style.left = "0";
    tooltip.style.top = "0";
    tooltip.style.visibility = "hidden";
    tooltip.style.display = "block";
    position(el);
    tooltip.style.visibility = "visible";
}

function hide() {
    current = null;
    tooltip.style.display = "none";
}

function bonusTooltipAttrs(text, colorClass = "") {
    const escaped = String(text).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    return `data-tooltip="${escaped}" data-tooltipclass="tooltipbonus ${colorClass}"`;
}

function initTooltips() {
    tooltip = document.createElement("div");
    tooltip.id = "tooltip";
    tooltip.className = "tooltipbox";
    tooltip.setAttribute("role", "tooltip");
    tooltip.style.display = "none";
    document.body.append(tooltip);

    document.addEventListener("pointerover", e => {
        const el = e.target.closest("[data-tooltip]");
        if (el) {
            if (el !== current) {
                show(el);
            }
        } else if (e.pointerType !== "touch") {
            hide();
        }
    });
    document.addEventListener("pointerout", e => {
        if (e.pointerType !== "touch" && current && !current.contains(e.relatedTarget)) {
            hide();
        }
    });
    document.addEventListener("pointerdown", e => {
        if (e.pointerType !== "touch" || !current || !current.contains(e.target)) {
            hide();
        }
    }, true);
    document.addEventListener("focusin", e => {
        const el = e.target.closest("[data-tooltip]");
        if (el && e.target.matches(":focus-visible")) {
            show(el);
        }
    });
    document.addEventListener("focusout", hide);
    document.addEventListener("keydown", e => {
        if (e.key === "Escape") {
            hide();
        }
    });
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
}

export {
    initTooltips,
    bonusTooltipAttrs
};
