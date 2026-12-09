#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { rootDir, fail, parseCli, hasCommand, encodeAvif, runPool, AVIF_QUALITY } from "./common.js";

const IMAGES_DIR = path.join(rootDir, "src", "images");
const MTIME_TOLERANCE_MS = 5000;

const USAGE = `Usage: node tools/convert-images.js [dirs...] [options]

Creates an .avif (quality ${AVIF_QUALITY}, encoded with avifenc) next to every .png
under src/images that doesn't have one yet, or whose .png is newer than its
.avif (e.g. after replacing the PNG). For images that extract-images can't get 
from the game files (war paints, decorated weapons, skins, effects). 
Pass directories relative to src/images (e.g. item/skins effect) to only convert those.

Options:
  -f, --force       Re-encode every .avif, overwriting existing files
  -n, --dry-run     List what would be converted without writing files
  -h, --help        Show this message`;

function isOutdated(png, avif) {
    const avifStat = fs.statSync(avif, { throwIfNoEntry: false });
    return !avifStat || fs.statSync(png).mtimeMs > avifStat.mtimeMs + MTIME_TOLERANCE_MS;
}

async function main() {
    const args = parseCli(USAGE, {
        force: { type: "boolean", short: "f" },
        "dry-run": { type: "boolean", short: "n" },
    });
    const force = Boolean(args.values.force);
    const dryRun = Boolean(args.values["dry-run"]);

    if (!dryRun && !hasCommand("avifenc")) {
        fail("avifenc was not found in PATH (install libavif tools)");
    }

    const dirs = args.positionals.length > 0 ? args.positionals.map(dir => path.resolve(IMAGES_DIR, dir)) : [IMAGES_DIR];
    const pngs = new Set();
    for (const dir of dirs) {
        if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
            fail(`${path.relative(rootDir, dir)} is not a folder`);
        }
        for (const file of fs.readdirSync(dir, { recursive: true })) {
            if (file.toLowerCase().endsWith(".png")) {
                pngs.add(path.join(dir, file));
            }
        }
    }

    const jobs = [...pngs]
        .sort()
        .map(png => ({ png, avif: png.replace(/\.png$/i, ".avif") }))
        .filter(job => force || isOutdated(job.png, job.avif));

    if (dryRun) {
        console.log(`Would convert ${jobs.length} of ${pngs.size} PNGs`);
        for (const job of jobs) {
            console.log(`  ${path.relative(IMAGES_DIR, job.avif)}`);
        }
        return;
    }

    let converted = 0;
    const failed = [];
    await runPool(jobs, async job => {
        try {
            await encodeAvif(job.png, job.avif);
            converted++;
        } catch (err) {
            failed.push(`${path.relative(IMAGES_DIR, job.png)}: ${err.message}`);
        }
    });

    console.log(`Converted ${converted} of ${pngs.size} PNGs`);
    if (failed.length > 0) {
        console.log(`\nFailed (${failed.length})`);
        for (const line of failed) {
            console.log(`  ${line}`);
        }
        process.exitCode = 1;
    }
}

await main();
