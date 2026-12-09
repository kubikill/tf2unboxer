#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { toolsDir, rootDir, fail, parseCli, findTfDir, loadScript, parseVdf } from "./common.js";

const refPath = path.join(toolsDir, "ref.js");

const LANGUAGES = [
    { prop: "pol", file: "polish", warPaint: " Barwy wojenne" },
    { prop: "sch", file: "schinese", warPaint: " 战绘" },
    { prop: "bra", file: "brazilian", warPaint: " Tinta de Guerra" },
    { prop: "fre", file: "french", warPaint: " Peinture de guerre" },
    { prop: "cze", file: "czech", warPaint: " Válečné maskování", skipItems: true },
    { prop: "hun", file: "hungarian", warPaint: " Harci festés" },
    { prop: "rom", file: "romanian", warPaint: " Vopsea de război", skipItems: true },
    { prop: "swe", file: "swedish", warPaint: " Krigsfärg" },
    { prop: "rus", file: "russian", warPaint: " Боевая краска" },
];

const MANUAL_TRANSLATION_ITEMS = new Set(["770", "452", "764", "765", "766"]);

const DATASETS = {
    crates: { file: "src/js/cratenames.js", exportName: "dataCrates", refName: "crateRef" },
    items: { file: "src/js/itemnames.js", exportName: "dataItems", refName: "itemRef" },
    effects: { file: "src/js/unusualeffects.js", exportName: "dataEffects", refName: "fxRef" },
};

const STEPS = ["refs", "translations", "schema"];

const USAGE = `Usage: node tools/update-data.js [steps...] [options]

Steps (default: all, always run in this order):
  refs           Add missing entries to tools/ref.js
  translations   Fill translations in itemnames.js, cratenames.js, unusualeffects.js
  schema         Assign schema numbers in itemnames.js

Options:
  --tf-dir <path>   TF2 "tf" directory (default: $TF2_DIR or the usual Steam locations)
  -n, --dry-run     Report changes without writing files
  -v, --verbose     List every missing translation
  -h, --help        Show this message`;

function loadTokens(tfDir, name) {
    return parseVdf(path.join(tfDir, "resource", `tf_${name}.txt`)).lang.Tokens;
}

function cleanString(str) {
    return str.replaceAll("\\n", " ").replaceAll("\u0005", "").replaceAll('\\"', '"').replace(/[\u00a0\u202f]/g, " ");
}

function stripThe(str) {
    return str.replace(/^the /i, "");
}

function matchKey(str) {
    return stripThe(cleanString(str)).replace(/['"]/g, "").replace(/\s+/g, " ").trim();
}

function isUnmatchable(name) {
    return name === "DUMMY" || name.includes("#ITEM#") || name.includes(" | ");
}

function keysByValue(ref) {
    const map = new Map();
    for (const [key, value] of Object.entries(ref)) {
        if (!map.has(value)) {
            map.set(value, []);
        }
        map.get(value).push(key);
    }
    return map;
}

async function loadDataset(info) {
    const file = path.join(rootDir, info.file);
    const module = await import(pathToFileURL(file).href);
    const original = fs.readFileSync(file, "utf8");
    return { ...info, path: file, data: module[info.exportName], original };
}

function serializeDataset(dataset) {
    const entries = Object.entries(dataset.data).map(([id, obj]) => {
        const fields = Object.entries(obj).map(([key, value]) => `        ${key}: ${JSON.stringify(value)}`);
        return `    ${id}: {\n${fields.join(",\n")}\n    }`;
    });
    const trailing = dataset.original.endsWith("\n") ? "\n" : "";
    return `export let ${dataset.exportName} = {\n${entries.join(",\n")}\n}${trailing}`;
}

function updateRefs(refs, datasets, english, englishWp, itemsGame) {
    const itemsGameTokens = new Set();
    for (const item of Object.values(itemsGame.items)) {
        if (typeof item.item_name === "string" && item.item_name.startsWith("#")) {
            itemsGameTokens.add(item.item_name.substring(1).toLowerCase());
        }
    }

    const used = new Set(Object.values(refs).flatMap(ref => Object.keys(ref)));
    const tokenList = Object.entries(english)
        .filter(([key, value]) => typeof value === "string" && !key.startsWith("[english]"))
        .map(([key, value]) => ({ key, value: matchKey(value) }));

    const findToken = (name, preferred) => {
        const target = matchKey(name);
        const matches = tokenList.filter(token => token.value === target && !used.has(token.key));
        return (matches.find(token => preferred(token.key)) ?? matches[0])?.key;
    };

    const preferredFor = {
        crateRef: key => itemsGameTokens.has(key.toLowerCase()),
        itemRef: key => itemsGameTokens.has(key.toLowerCase()),
        fxRef: key => key.startsWith("Attrib_Particle"),
    };

    const added = { crateRef: [], itemRef: [], fxRef: [], wpRef: [] };
    const missing = { crateRef: [], itemRef: [], fxRef: [], wpRef: [] };

    for (const dataset of Object.values(datasets)) {
        const ref = refs[dataset.refName];
        const known = new Set(Object.values(ref));
        for (const entry of Object.values(dataset.data)) {
            const name = entry.eng;
            if (known.has(name) || isUnmatchable(name) || (dataset.refName === "itemRef" && name.includes(" War Paint"))) {
                continue;
            }
            const key = findToken(name, preferredFor[dataset.refName]);
            if (key) {
                ref[key] = name;
                used.add(key);
                known.add(name);
                added[dataset.refName].push([key, name]);
            } else {
                missing[dataset.refName].push(name);
            }
        }
    }

    const wpKeyPattern = /^9_\d+_field \{ field_number: 2 \}$/;
    const knownWp = new Set(Object.values(refs.wpRef));
    for (const entry of Object.values(datasets.items.data)) {
        const name = entry.eng;
        if (!name.endsWith(" War Paint") || knownWp.has(name)) {
            continue;
        }
        const base = name.substring(0, name.length - " War Paint".length);
        const key = Object.keys(englishWp).find(k => wpKeyPattern.test(k) && englishWp[k] === base && !used.has(k));
        if (key) {
            refs.wpRef[key] = name;
            used.add(key);
            knownWp.add(name);
            added.wpRef.push([key, name]);
        } else {
            missing.wpRef.push(name);
        }
    }

    return { added, missing };
}

function writeRefFile(added, dryRun) {
    const text = fs.readFileSync(refPath, "utf8");
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const lines = text.split(eol);
    for (const [refName, entries] of Object.entries(added)) {
        if (entries.length === 0) {
            continue;
        }
        const start = lines.indexOf(`const ${refName} = {`);
        const end = lines.indexOf("}", start);
        if (start === -1 || end === -1) {
            fail(`could not find "const ${refName} = {" block in ${refPath}`);
        }
        lines.splice(end, 0, ...entries.map(([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)},`));
    }
    const output = lines.join(eol);
    if (output !== text && !dryRun) {
        fs.writeFileSync(refPath, output);
    }
    return output !== text;
}

function updateTranslations(refs, datasets, languages) {
    const report = [];
    for (const lang of languages) {
        const result = { lang: lang.prop, changed: 0, missing: {} };
        for (const [name, dataset] of Object.entries(datasets)) {
            result.missing[name] = [];
            if (name === "items" && lang.skipItems) {
                continue;
            }
            const refKeys = keysByValue(refs[dataset.refName]);
            const wpKeys = name === "items" ? keysByValue(refs.wpRef) : new Map();
            for (const [id, entry] of Object.entries(dataset.data)) {
                if (name === "items" && MANUAL_TRANSLATION_ITEMS.has(id) && entry[lang.prop] !== undefined) {
                    continue;
                }
                const before = entry[lang.prop];
                for (const key of refKeys.get(entry.eng) ?? []) {
                    const translated = typeof lang.tokens[key] === "string" ? cleanString(lang.tokens[key]) : undefined;
                    if (translated !== undefined && translated.toLowerCase() !== entry.eng.toLowerCase()) {
                        entry[lang.prop] = translated;
                    }
                }
                for (const key of wpKeys.get(entry.eng) ?? []) {
                    const translated = lang.wpTokens[key];
                    if (typeof translated === "string") {
                        entry[lang.prop] = cleanString(translated + lang.warPaint);
                    }
                }
                if (entry[lang.prop] !== before) {
                    result.changed++;
                }
                if (entry[lang.prop] === undefined && !isUnmatchable(entry.eng)) {
                    result.missing[name].push(entry.eng);
                }
            }
        }
        report.push(result);
    }
    return report;
}

function updateSchema(itemRef, wpRef, items, itemsGame) {
    const refKeysByValue = keysByValue(itemRef);
    const itemsByName = new Map();
    for (const [id, entry] of Object.entries(items)) {
        for (const name of [entry.eng, `The ${entry.eng}`]) {
            if (!itemsByName.has(name)) {
                itemsByName.set(name, id);
            }
        }
    }
    const wpItemsByDef = new Map();
    for (const [key, value] of Object.entries(wpRef)) {
        const def = key.match(/_([0-9]+)_/)?.[1];
        const id = itemsByName.get(value);
        if (def && id) {
            wpItemsByDef.set(def, id);
        }
    }

    const refKeyByLower = new Map(Object.keys(itemRef).map(key => [key.toLowerCase(), key]));
    const original = new Map(Object.entries(items).map(([id, entry]) => [id, entry.schema]));
    const assign = (id, defindex) => {
        items[id].schema = parseInt(defindex);
    };

    for (const [defindex, vdfItem] of Object.entries(itemsGame.items)) {
        const vdfName = vdfItem.name;
        if (typeof vdfName !== "string") {
            continue;
        }
        const refKeys = new Set();
        const nameKey = typeof vdfItem.item_name === "string" && vdfItem.item_name.startsWith("#")
            ? refKeyByLower.get(vdfItem.item_name.substring(1).toLowerCase())
            : undefined;
        if (nameKey) {
            refKeys.add(nameKey);
        }
        for (const key of refKeysByValue.get(vdfName) ?? []) {
            refKeys.add(key);
        }
        if (vdfName.startsWith("The ")) {
            for (const key of refKeysByValue.get(vdfName.substring(4)) ?? []) {
                refKeys.add(key);
            }
        }
        if (itemRef.hasOwnProperty(vdfName)) {
            refKeys.add(vdfName);
        }
        for (const key of refKeys) {
            const id = itemsByName.get(itemRef[key]);
            if (id) {
                assign(id, defindex);
            }
        }

        const paintkit = vdfName.match(/^Paintkit ([0-9]+)$/)?.[1];
        if (paintkit && wpItemsByDef.has(paintkit)) {
            assign(wpItemsByDef.get(paintkit), defindex);
        }
    }

    const changes = Object.entries(items)
        .filter(([id, entry]) => entry.schema !== original.get(id))
        .map(([id, entry]) => [entry.eng, original.get(id), entry.schema]);
    const missing = Object.values(items).filter(entry => entry.schema === undefined && !isUnmatchable(entry.eng)).map(entry => entry.eng);
    return { changes, missing };
}

function printList(title, list, indent = "  ") {
    if (list.length === 0) {
        return;
    }
    console.log(`${indent}${title} (${list.length}):`);
    for (const line of list) {
        console.log(`${indent}  ${line}`);
    }
}

async function main() {
    const args = parseCli(USAGE, {
        "tf-dir": { type: "string" },
        "dry-run": { type: "boolean", short: "n" },
        verbose: { type: "boolean", short: "v" },
    });
    const unknownSteps = args.positionals.filter(step => !STEPS.includes(step));
    if (unknownSteps.length > 0) {
        fail(`unknown step(s): ${unknownSteps.join(", ")}\n\n${USAGE}`);
    }
    const steps = new Set(args.positionals.length > 0 ? args.positionals : STEPS);
    const dryRun = Boolean(args.values["dry-run"]);
    const verbose = Boolean(args.values.verbose);

    const tfDir = findTfDir(args.values["tf-dir"]);
    console.log(`Using TF2 files from ${tfDir}${dryRun ? " (dry run)" : ""}`);

    const refs = loadScript(refPath, "{ crateRef, itemRef, fxRef, wpRef }");
    const datasets = {};
    for (const [name, info] of Object.entries(DATASETS)) {
        datasets[name] = await loadDataset(info);
    }

    let itemsGame;
    const getItemsGame = () => itemsGame ??= parseVdf(path.join(tfDir, "scripts", "items", "items_game.txt")).items_game;

    if (steps.has("refs")) {
        console.log("\n== Refs ==");
        const english = loadTokens(tfDir, "english");
        const englishWp = loadTokens(tfDir, "proto_obj_defs_english");
        const { added, missing } = updateRefs(refs, datasets, english, englishWp, getItemsGame());
        for (const refName of Object.keys(added)) {
            console.log(`${refName}: ${added[refName].length} added, ${missing[refName].length} not found`);
            printList("Added", added[refName].map(([key, value]) => `${key} -> ${value}`));
            printList("Not found", missing[refName]);
        }
        if (writeRefFile(added, dryRun)) {
            console.log(dryRun ? "Would update tools/ref.js" : "Updated tools/ref.js");
        }
    }

    if (steps.has("translations")) {
        console.log("\n== Translations ==");
        const languages = LANGUAGES.map(lang => ({
            ...lang,
            tokens: loadTokens(tfDir, lang.file),
            wpTokens: loadTokens(tfDir, `proto_obj_defs_${lang.file}`),
        }));
        for (const result of updateTranslations(refs, datasets, languages)) {
            const counts = Object.entries(result.missing).map(([name, list]) => `${list.length} ${name}`).join(", ");
            console.log(`${result.lang}: ${result.changed} changed, missing ${counts}`);
            if (verbose) {
                for (const [name, list] of Object.entries(result.missing)) {
                    printList(`Missing ${name}`, list);
                }
            }
        }
    }

    if (steps.has("schema")) {
        console.log("\n== Schema ==");
        const { changes, missing } = updateSchema(refs.itemRef, refs.wpRef, datasets.items.data, getItemsGame());
        console.log(`${changes.length} schema numbers changed, ${missing.length} items without a schema number`);
        printList("Changed", changes.map(([name, from, to]) => `${name}: ${from ?? "none"} -> ${to}`));
        printList("Missing", missing);
    }

    console.log("");
    for (const dataset of Object.values(datasets)) {
        const output = serializeDataset(dataset);
        if (output !== dataset.original) {
            if (!dryRun) {
                fs.writeFileSync(dataset.path, output);
            }
            console.log(`${dryRun ? "Would update" : "Updated"} ${dataset.file}`);
        }
    }
}

await main();
