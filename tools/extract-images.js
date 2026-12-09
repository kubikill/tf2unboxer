#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";
import { toolsDir, rootDir, fail, parseCli, findTfDir, loadScript, parseVdf, hasCommand, encodeAvif, execFileAsync, runPool, AVIF_QUALITY } from "./common.js";

const DATASETS = {
    items: { file: "src/js/itemnames.js", exportName: "dataItems", outDir: "src/images/item" },
    crates: { file: "src/js/cratenames.js", exportName: "dataCrates", outDir: "src/images/crate" },
};

const USAGE = `Usage: node tools/extract-images.js [img names...] [options]

Extracts item and crate icons from TF2's VPK files into src/images/item and
src/images/crate as .png (losslessly compressed with optipng or zopflipng) and
.avif (quality ${AVIF_QUALITY}, encoded with avifenc).

By default, images that were already exported (both .png and .avif exist) are
skipped. Pass img names (e.g. captain_kringle) to extract just those, overwriting
existing files.

Options:
  --tf-dir <path>   TF2 "tf" directory (default: $TF2_DIR or the usual Steam locations)
  -f, --force       Re-extract every image, overwriting existing files
  -n, --dry-run     Report what would be extracted without writing files
  -h, --help        Show this message`;

class VpkArchive {
    constructor(dirPath) {
        this.dirPath = dirPath;
        this.prefix = dirPath.slice(0, -"_dir.vpk".length);
        this.entries = new Map();
        this.handles = new Map();

        const buf = fs.readFileSync(dirPath);
        if (buf.readUInt32LE(0) !== 0x55aa1234) {
            fail(`${dirPath} is not a VPK file`);
        }
        const version = buf.readUInt32LE(4);
        const treeSize = buf.readUInt32LE(8);
        const headerSize = version === 2 ? 28 : 12;
        this.dataStart = headerSize + treeSize;

        let offset = headerSize;
        const readString = () => {
            const end = buf.indexOf(0, offset);
            const str = buf.toString("latin1", offset, end);
            offset = end + 1;
            return str;
        };
        for (let ext; (ext = readString());) {
            for (let dir; (dir = readString());) {
                for (let name; (name = readString());) {
                    const preloadSize = buf.readUInt16LE(offset + 4);
                    const entry = {
                        archive: buf.readUInt16LE(offset + 6),
                        offset: buf.readUInt32LE(offset + 8),
                        length: buf.readUInt32LE(offset + 12),
                        preload: buf.subarray(offset + 18, offset + 18 + preloadSize),
                    };
                    offset += 18 + preloadSize;
                    const fullPath = dir === " " ? `${name}.${ext}` : `${dir}/${name}.${ext}`;
                    this.entries.set(fullPath.toLowerCase(), entry);
                }
            }
        }
    }

    has(file) {
        return this.entries.has(file.toLowerCase());
    }

    read(file) {
        const entry = this.entries.get(file.toLowerCase());
        if (!entry) {
            return null;
        }
        if (entry.length === 0) {
            return Buffer.from(entry.preload);
        }
        const archivePath = entry.archive === 0x7fff ? this.dirPath : `${this.prefix}_${String(entry.archive).padStart(3, "0")}.vpk`;
        const start = entry.archive === 0x7fff ? this.dataStart + entry.offset : entry.offset;
        if (!this.handles.has(archivePath)) {
            this.handles.set(archivePath, fs.openSync(archivePath, "r"));
        }
        const data = Buffer.alloc(entry.length);
        fs.readSync(this.handles.get(archivePath), data, 0, entry.length, start);
        return Buffer.concat([entry.preload, data]);
    }
}

class GameFiles {
    constructor(tfDir) {
        this.tfDir = tfDir;
        this.archives = ["tf2_textures_dir.vpk", "tf2_misc_dir.vpk"]
            .map(name => path.join(tfDir, name))
            .filter(file => fs.existsSync(file))
            .map(file => new VpkArchive(file));
    }

    has(file) {
        file = file.replaceAll("\\", "/");
        return fs.existsSync(path.join(this.tfDir, file)) || this.archives.some(archive => archive.has(file));
    }

    read(file) {
        file = file.replaceAll("\\", "/");
        const loose = path.join(this.tfDir, file);
        if (fs.existsSync(loose)) {
            return fs.readFileSync(loose);
        }
        return this.archives.find(archive => archive.has(file))?.read(file) ?? null;
    }
}

const FORMATS = {
    0: { bpp: 4, decode: (s, i) => [s[i], s[i + 1], s[i + 2], s[i + 3]] },
    1: { bpp: 4, decode: (s, i) => [s[i + 3], s[i + 2], s[i + 1], s[i]] },
    2: { bpp: 3, decode: (s, i) => [s[i], s[i + 1], s[i + 2], 255] },
    3: { bpp: 3, decode: (s, i) => [s[i + 2], s[i + 1], s[i], 255] },
    4: { bpp: 2 },
    5: { bpp: 1, decode: (s, i) => [s[i], s[i], s[i], 255] },
    6: { bpp: 2, decode: (s, i) => [s[i], s[i], s[i], s[i + 1]] },
    8: { bpp: 1, decode: (s, i) => [0, 0, 0, s[i]] },
    11: { bpp: 4, decode: (s, i) => [s[i + 1], s[i + 2], s[i + 3], s[i]] },
    12: { bpp: 4, decode: (s, i) => [s[i + 2], s[i + 1], s[i], s[i + 3]] },
    13: { block: 8, dxt: 1 },
    14: { block: 16, dxt: 3 },
    15: { block: 16, dxt: 5 },
    16: { bpp: 4, decode: (s, i) => [s[i + 2], s[i + 1], s[i], 255] },
    17: { bpp: 2 },
    18: { bpp: 2 },
    19: { bpp: 2 },
    20: { block: 8, dxt: 1 },
    21: { bpp: 2 },
};

function imageSize(format, width, height) {
    if (format.block) {
        return Math.max(1, Math.ceil(width / 4)) * Math.max(1, Math.ceil(height / 4)) * format.block;
    }
    return width * height * format.bpp;
}

function rgb565(value) {
    const r = (value >> 11) & 31, g = (value >> 5) & 63, b = value & 31;
    return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)];
}

function decodeDxt(src, width, height, type) {
    const out = Buffer.alloc(width * height * 4);
    const blocksX = Math.max(1, Math.ceil(width / 4));
    const blocksY = Math.max(1, Math.ceil(height / 4));
    const blockSize = type === 1 ? 8 : 16;
    for (let by = 0; by < blocksY; by++) {
        for (let bx = 0; bx < blocksX; bx++) {
            const base = (by * blocksX + bx) * blockSize;
            const colorBase = type === 1 ? base : base + 8;

            const alphas = new Array(16).fill(255);
            if (type === 3) {
                for (let i = 0; i < 16; i++) {
                    const nibble = (src[base + (i >> 1)] >> ((i & 1) * 4)) & 15;
                    alphas[i] = nibble * 17;
                }
            } else if (type === 5) {
                const a0 = src[base], a1 = src[base + 1];
                const table = [a0, a1];
                if (a0 > a1) {
                    for (let i = 1; i < 7; i++) table.push(Math.round(((7 - i) * a0 + i * a1) / 7));
                } else {
                    for (let i = 1; i < 5; i++) table.push(Math.round(((5 - i) * a0 + i * a1) / 5));
                    table.push(0, 255);
                }
                const low = src[base + 2] | (src[base + 3] << 8) | (src[base + 4] << 16);
                const high = src[base + 5] | (src[base + 6] << 8) | (src[base + 7] << 16);
                for (let i = 0; i < 8; i++) alphas[i] = table[(low >> (3 * i)) & 7];
                for (let i = 0; i < 8; i++) alphas[i + 8] = table[(high >> (3 * i)) & 7];
            }

            const c0 = src.readUInt16LE(colorBase), c1 = src.readUInt16LE(colorBase + 2);
            const p0 = rgb565(c0), p1 = rgb565(c1);
            const colors = [[...p0, 255], [...p1, 255]];
            if (c0 > c1 || type !== 1) {
                colors.push(p0.map((v, i) => Math.round((2 * v + p1[i]) / 3)).concat(255));
                colors.push(p0.map((v, i) => Math.round((v + 2 * p1[i]) / 3)).concat(255));
            } else {
                colors.push(p0.map((v, i) => Math.round((v + p1[i]) / 2)).concat(255));
                colors.push([0, 0, 0, 0]);
            }
            const indices = src.readUInt32LE(colorBase + 4);

            for (let i = 0; i < 16; i++) {
                const x = bx * 4 + (i & 3), y = by * 4 + (i >> 2);
                if (x >= width || y >= height) continue;
                const color = colors[(indices >> (2 * i)) & 3];
                const o = (y * width + x) * 4;
                out[o] = color[0];
                out[o + 1] = color[1];
                out[o + 2] = color[2];
                out[o + 3] = type === 1 ? color[3] : alphas[i];
            }
        }
    }
    return out;
}

function decodeVtf(buf) {
    if (buf.toString("latin1", 0, 4) !== "VTF\0") {
        throw new Error("not a VTF file");
    }
    const minor = buf.readUInt32LE(8);
    const headerSize = buf.readUInt32LE(12);
    const width = buf.readUInt16LE(16);
    const height = buf.readUInt16LE(18);
    const flags = buf.readUInt32LE(20);
    const frames = buf.readUInt16LE(24);
    const formatId = buf.readInt32LE(52);
    const mipCount = buf.readUInt8(56);
    const lowFormatId = buf.readInt32LE(57);
    const lowWidth = buf.readUInt8(61);
    const lowHeight = buf.readUInt8(62);
    const depth = minor >= 2 ? Math.max(1, buf.readUInt16LE(63)) : 1;
    const faces = flags & 0x4000 ? 6 : 1;

    const format = FORMATS[formatId];
    if (!format || (!format.decode && !format.dxt)) {
        throw new Error(`unsupported VTF image format ${formatId}`);
    }

    let dataStart;
    if (minor >= 3) {
        const resourceCount = buf.readUInt32LE(68);
        for (let i = 0; i < resourceCount; i++) {
            const entry = 80 + i * 8;
            if (buf[entry] === 0x30 && buf[entry + 1] === 0 && buf[entry + 2] === 0) {
                dataStart = buf.readUInt32LE(entry + 4);
            }
        }
        if (dataStart === undefined) {
            throw new Error("VTF has no high-res image resource");
        }
    } else {
        const lowFormat = FORMATS[lowFormatId];
        dataStart = headerSize + (lowFormat && lowWidth && lowHeight ? imageSize(lowFormat, lowWidth, lowHeight) : 0);
    }

    let offset = dataStart;
    for (let mip = mipCount - 1; mip > 0; mip--) {
        offset += imageSize(format, Math.max(1, width >> mip), Math.max(1, height >> mip)) * frames * faces * depth;
    }
    const size = imageSize(format, width, height);
    const src = buf.subarray(offset, offset + size);
    if (src.length < size) {
        throw new Error("VTF image data is truncated");
    }

    if (format.dxt) {
        return { width, height, rgba: decodeDxt(src, width, height, format.dxt) };
    }
    const rgba = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        rgba.set(format.decode(src, i * format.bpp), i * 4);
    }
    return { width, height, rgba };
}

function encodePng({ width, height, rgba }) {
    const chunk = (type, data) => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(zlib.crc32(body));
        return Buffer.concat([length, body, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 6;
    const stride = width * 4;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        const row = y * (stride + 1);
        raw[row] = 1;
        for (let x = 0; x < stride; x++) {
            const left = x >= 4 ? rgba[y * stride + x - 4] : 0;
            raw[row + 1 + x] = (rgba[y * stride + x] - left) & 0xff;
        }
    }
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", header),
        chunk("IDAT", zlib.deflateSync(raw, { level: 1 })),
        chunk("IEND", Buffer.alloc(0)),
    ]);
}

function makeItemsGameLookup(itemsGame) {
    const prefabs = itemsGame.prefabs ?? {};
    const getField = (obj, field, seen = new Set()) => {
        if (obj[field] !== undefined) {
            return obj[field];
        }
        for (const name of (obj.prefab ?? "").split(" ").filter(Boolean)) {
            if (prefabs[name] && !seen.has(name)) {
                seen.add(name);
                const value = getField(prefabs[name], field, seen);
                if (value !== undefined) {
                    return value;
                }
            }
        }
        return undefined;
    };
    const prefabChain = (obj, seen = new Set()) => {
        const names = [];
        for (const name of (obj.prefab ?? "").split(" ").filter(Boolean)) {
            if (prefabs[name] && !seen.has(name)) {
                seen.add(name);
                names.push(name, ...prefabChain(prefabs[name], seen));
            }
        }
        return names;
    };
    const defindexByToken = new Map();
    for (const [defindex, item] of Object.entries(itemsGame.items)) {
        const token = getField(item, "item_name");
        const key = typeof token === "string" && token.startsWith("#") ? token.substring(1).toLowerCase() : null;
        if (key && !defindexByToken.has(key)) {
            defindexByToken.set(key, defindex);
        }
    }
    return {
        isRenderedIcon: defindex => {
            const item = itemsGame.items[defindex];
            return Boolean(item) && prefabChain(item).some(name => name.startsWith("paintkit"));
        },
        imageFor: defindex => {
            const item = itemsGame.items[defindex];
            const image = item && getField(item, "image_inventory");
            return typeof image === "string" && image !== "" ? image : null;
        },
        defindexForToken: token => token === undefined ? undefined : defindexByToken.get(token.toLowerCase()),
    };
}

function findTexture(files, imagePath) {
    const parseBaseTexture = vmt => vmt?.toString("utf8").match(/"?\$basetexture"?\s+"?([^"\s]+)"?/i)?.[1];
    for (const variant of [`${imagePath}_large`, imagePath]) {
        const large = variant !== imagePath;
        const direct = `materials/${variant}.vtf`;
        if (files.has(direct)) {
            return { file: direct, large };
        }
        const base = parseBaseTexture(files.read(`materials/${variant}.vmt`));
        const viaVmt = base && `materials/${base.replace(/\.vtf$/i, "")}.vtf`;
        if (viaVmt && files.has(viaVmt)) {
            return { file: viaVmt, large };
        }
    }
    return null;
}

async function main() {
    const args = parseCli(USAGE, {
        "tf-dir": { type: "string" },
        force: { type: "boolean", short: "f" },
        "dry-run": { type: "boolean", short: "n" },
    });
    const force = Boolean(args.values.force);
    const dryRun = Boolean(args.values["dry-run"]);
    const requested = new Set(args.positionals);

    let compressPng;
    if (!dryRun) {
        if (!hasCommand("avifenc")) {
            fail("avifenc was not found in PATH (install libavif tools)");
        }
        compressPng = hasCommand("optipng")
            ? file => execFileAsync("optipng", ["-quiet", "-o2", "-strip", "all", file])
            : hasCommand("zopflipng")
                ? file => execFileAsync("zopflipng", ["-y", file, file])
                : null;
        if (!compressPng) {
            fail("neither optipng nor zopflipng was found in PATH");
        }
    }

    const tfDir = findTfDir(args.values["tf-dir"]);
    console.log(`Using TF2 files from ${tfDir}${dryRun ? " (dry run)" : ""}`);

    const refs = loadScript(path.join(toolsDir, "ref.js"), "{ crateRef, itemRef }");
    const lookup = makeItemsGameLookup(parseVdf(path.join(tfDir, "scripts", "items", "items_game.txt")).items_game);
    const files = new GameFiles(tfDir);
    if (files.archives.length === 0) {
        fail(`no tf2_textures_dir.vpk or tf2_misc_dir.vpk found in ${tfDir}`);
    }
    const tokensByName = {
        crates: new Map(Object.entries(refs.crateRef).map(([token, name]) => [name, token])),
        items: new Map(Object.entries(refs.itemRef).map(([token, name]) => [name, token])),
    };
    const tmpDir = dryRun ? null : fs.mkdtempSync(path.join(os.tmpdir(), "unboxertf-images-"));
    const removeTmpDir = () => tmpDir && fs.rmSync(tmpDir, { recursive: true, force: true });
    process.once("SIGINT", () => {
        removeTmpDir();
        process.exit(130);
    });

    const extracted = [];
    const skipped = [];
    const failed = [];
    const seen = new Set();
    const resolved = new Set();
    const unresolved = new Map();
    const encodeJobs = [];
    let renderedCount = 0;

    try {
        for (const [name, info] of Object.entries(DATASETS)) {
            const data = (await import(pathToFileURL(path.join(rootDir, info.file)).href))[info.exportName];
            const outDir = path.join(rootDir, info.outDir);
            for (const entry of Object.values(data)) {
                const img = entry.img;
                const key = `${info.outDir}/${img}`;
                if (!img || entry.eng === "DUMMY" || resolved.has(key)) {
                    continue;
                }
                seen.add(img);
                if (requested.size > 0 && !requested.has(img)) {
                    continue;
                }
                const pngPath = path.join(outDir, `${img}.png`);
                const avifPath = path.join(outDir, `${img}.avif`);
                if (!force && requested.size === 0 && fs.existsSync(pngPath) && fs.existsSync(avifPath)) {
                    continue;
                }

                const label = `${img} (${entry.eng})`;
                const defindex = entry.schema ?? lookup.defindexForToken(tokensByName[name].get(entry.eng));
                if (defindex === undefined) {
                    if (!unresolved.has(key)) {
                        unresolved.set(key, `${label}: not found in items_game.txt (no schema number or ref)`);
                    }
                    continue;
                }
                resolved.add(key);
                unresolved.delete(key);
                if (lookup.isRenderedIcon(defindex)) {
                    renderedCount++;
                    continue;
                }
                const imagePath = lookup.imageFor(defindex);
                if (!imagePath) {
                    skipped.push(`${label}: no image_inventory for defindex ${defindex}`);
                    continue;
                }
                const texture = findTexture(files, imagePath);
                if (!texture) {
                    failed.push(`${label}: materials/${imagePath} not found in game files`);
                    continue;
                }

                const line = `${info.outDir}/${img}${texture.large ? "" : " (no _large icon, using the small one)"}`;
                if (dryRun) {
                    extracted.push(line);
                    continue;
                }
                fs.mkdirSync(outDir, { recursive: true });
                const tmpPng = path.join(tmpDir, `${name}-${img}.png`);
                encodeJobs.push({ label, line, texture: texture.file, tmpPng, pngPath, avifPath });
            }
        }

        await runPool(encodeJobs, async job => {
            try {
                fs.writeFileSync(job.tmpPng, encodePng(decodeVtf(files.read(job.texture))));
                await compressPng(job.tmpPng);
                fs.copyFileSync(job.tmpPng, job.pngPath);
                await encodeAvif(job.tmpPng, job.avifPath);
                extracted.push(job.line);
            } catch (err) {
                failed.push(`${job.label}: ${err.message}`);
            } finally {
                fs.rmSync(job.tmpPng, { force: true });
            }
        });
    } finally {
        removeTmpDir();
    }

    skipped.unshift(...unresolved.values());
    for (const img of requested) {
        if (!seen.has(img)) {
            failed.push(`${img}: no item or crate with this img name`);
        }
    }

    const print = (title, list) => {
        console.log(`\n${title} (${list.length})`);
        for (const line of list) {
            console.log(`  ${line}`);
        }
    };
    print(dryRun ? "Would extract" : "Extracted", extracted.sort());
    if (renderedCount > 0) {
        console.log(`\nSkipped ${renderedCount} war paints / decorated weapons (their icons are rendered by the game)`);
    }
    if (skipped.length > 0) {
        print("Skipped", skipped.sort());
    }
    if (failed.length > 0) {
        print("Failed", failed.sort());
        process.exitCode = 1;
    }
}

await main();
