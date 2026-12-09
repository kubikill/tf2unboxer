import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFile, execFileSync } from "node:child_process";
import { parseArgs, promisify } from "node:util";
import { fileURLToPath } from "node:url";

export const toolsDir = path.dirname(fileURLToPath(import.meta.url));
export const rootDir = path.resolve(toolsDir, "..");
export const execFileAsync = promisify(execFile);
export const AVIF_QUALITY = 55;

export function fail(message) {
    console.error(`Error: ${message}`);
    process.exit(1);
}

export function parseCli(usage, options) {
    let args;
    try {
        args = parseArgs({ allowPositionals: true, options: { ...options, help: { type: "boolean", short: "h" } } });
    } catch (err) {
        fail(`${err.message}\n\n${usage}`);
    }
    if (args.values.help) {
        console.log(usage);
        process.exit(0);
    }
    return args;
}

export function findTfDir(explicit) {
    const candidates = explicit ? [explicit] : [
        process.env.TF2_DIR,
        path.join(os.homedir(), ".local/share/Steam/steamapps/common/Team Fortress 2/tf"),
        path.join(os.homedir(), ".steam/steam/steamapps/common/Team Fortress 2/tf"),
        path.join(os.homedir(), ".var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common/Team Fortress 2/tf"),
        path.join(os.homedir(), "Library/Application Support/Steam/steamapps/common/Team Fortress 2/tf"),
        "C:/Program Files (x86)/Steam/steamapps/common/Team Fortress 2/tf",
    ].filter(Boolean);
    const found = candidates.find(dir => fs.existsSync(path.join(dir, "resource", "tf_english.txt")));
    if (!found) {
        fail(`could not find the TF2 "tf" directory (tried: ${candidates.join(", ")}). Pass --tf-dir or set TF2_DIR.`);
    }
    return found;
}

export function readText(file) {
    const buf = fs.readFileSync(file);
    if (buf[0] === 0xff && buf[1] === 0xfe) {
        return buf.subarray(2).toString("utf16le");
    }
    if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
        return buf.subarray(3).toString("utf8");
    }
    return buf.toString("utf8");
}

export function loadScript(file, expression) {
    const context = vm.createContext({});
    return vm.runInContext(`${fs.readFileSync(file, "utf8")}\n;(${expression})`, context, { filename: file });
}

const VDF = loadScript(path.join(toolsDir, "vdfparser.js"), "VDF");

export function parseVdf(file) {
    if (!fs.existsSync(file)) {
        fail(`missing file ${file}`);
    }
    return VDF.parse(readText(file));
}

export function hasCommand(command) {
    try {
        execFileSync(command, ["-h"], { stdio: "ignore" });
        return true;
    } catch (err) {
        return err.code === undefined;
    }
}

export function encodeAvif(src, dest) {
    const quality = String(AVIF_QUALITY);
    return execFileAsync("avifenc", ["-q", quality, "--qalpha", quality, "-y", "420", "-s", "4", "-j", "1", src, dest]);
}

export async function runPool(items, worker, limit = os.availableParallelism()) {
    let next = 0;
    let done = 0;
    const showProgress = process.stderr.isTTY && items.length > 1;
    const run = async () => {
        while (next < items.length) {
            await worker(items[next++]);
            if (showProgress) {
                process.stderr.write(`\r${++done}/${items.length}`);
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
    if (showProgress) {
        process.stderr.write("\r\x1b[K");
    }
}
