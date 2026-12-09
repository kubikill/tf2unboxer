# Tools

Command-line tools that keep unboxer.tf's data and images in sync with Team Fortress 2's game files.

| Tool | npm script | What it does |
|---|---|---|
| [update-data.js](update-data.js) | `npm run update-data` | Updates string refs, translations and schema numbers |
| [extract-images.js](extract-images.js) | `npm run extract-images` | Extracts item and crate icons from the game files as PNG and AVIF |
| [convert-images.js](convert-images.js) | `npm run convert-images` | Creates AVIFs for PNGs the game files don't provide |

To pass options through npm, put them after `--`, for example `npm run update-data -- -n`.

## Requirements

- **Node.js 26 or newer**. Older Node.js versions may work, but are untested.
- **A local Team Fortress 2 install.** The tools read the game files directly; you don't need to copy anything into the project. They look for the `tf` folder in this order:
  1. the `--tf-dir <path>` option;
  2. the `TF2_DIR` environment variable;
  3. the usual Steam locations on Windows, macOS and Linux (native and Flatpak).
- **For extract-images and convert-images:** the external programs below must be on your `PATH`. Dry runs (`-n`) don't need them.

| Program | Used by | Install |
|---|---|---|
| `avifenc` | extract-images, convert-images | Fedora: `libavif-tools` · Debian/Ubuntu: `libavif-bin` · macOS: `libavif` |
| `optipng` (or `zopflipng` as a fallback) | extract-images | Fedora/Debian/Ubuntu: `optipng` or `zopfli` · macOS: `optipng` |

## update-data

```
npm run update-data -- [steps...] [options]
```

Reads TF2's language files and `items_game.txt` and updates:
- [ref.js](ref.js);
- [itemnames.js](../src/js/itemnames.js), [cratenames.js](../src/js/cratenames.js) and [unusualeffects.js](../src/js/unusualeffects.js).

It replaces the old HTML-based "Import refs and translations" and "Import schema" tools.

### Steps

With no steps given, all three run. They always run in this order, because later steps use the refs from earlier ones.

| Step | What it does |
|---|---|
| `refs` | Adds missing entries to `crateRef`, `itemRef`, `fxRef` and `wpRef` in ref.js. Each entry maps a game string token to the English name used in the data files. |
| `translations` | Fills the translated names (`pol`, `sch`, `bra`, `fre`, `cze`, `hun`, `rom`, `swe`, `rus`) in all three data files. |
| `schema` | Sets each item's `schema` field in itemnames.js to its number (defindex) in `items_game.txt`. |

### Options

| Option | Description |
|---|---|
| `--tf-dir <path>` | Path to TF2's `tf` folder |
| `-n`, `--dry-run` | Report what would change without writing any files |
| `-v`, `--verbose` | List every missing translation, not just the counts |
| `-h`, `--help` | Show usage |

### Game files it reads

- `tf/resource/tf_<language>.txt`
- `tf/resource/tf_proto_obj_defs_<language>.txt` (war paint names)
- `tf/scripts/items/items_game.txt`

### How names are matched

- **Name variations:** names match even when they differ only by a leading "The", straight quotes, line breaks or extra spaces. For example, `'Decorated War Hero' War Paint\nCivilian Grade Keyless Case` in the game files matches `Decorated War Hero War Paint Civilian Grade Keyless Case`.
- **Choosing between tokens:** when several string tokens have the same English text, the one that `items_game.txt` actually uses is preferred. For effects, `Attrib_Particle*` tokens are preferred.
- **War paints:** entries whose `eng` ends in " War Paint" get their translations from the `tf_proto_obj_defs` files instead.
- **Schema numbers:** an item is matched to `items_game.txt` by its name token, its English name with or without "The", or a matching internal item name. War paints are matched through their paintkit number.
- **Unchanged translations:** a language is only filled in when its string differs from the English one.

### Things it doesn't handle

- **Decorated weapons** (`Red Rock Roscoe | Pistol` etc.) and **template items** (`#ITEM# Strangifier`, the killstreak kits, `#ITEM# Unusualifier`) aren't in the game's string files, so the `refs` step lists them as "not found". That's expected.
- **Hand-written translations:** template items 452, 764, 765, 766 and 770 are never overwritten once they have a translation.
- **Czech and Romanian item names** are skipped, as the old tool did, and existing ones are left alone. Crates and effects are still translated in both languages. To include items, remove `skipItems` from those languages in `LANGUAGES` in update-data.js.

### Formatting

The data files are written back in their standard format: 4-space indentation, one field per line, with values written by `JSON.stringify`. Hand formatting in those files won't survive a run. Each file keeps whether or not it ends with a newline. ref.js is edited in place and keeps its CRLF line endings.

## extract-images

```
npm run extract-images -- [img names...] [options]
```

For every entry in itemnames.js and cratenames.js:
1. finds the entry's icon in TF2's VPK archives (`tf2_textures_dir.vpk`, `tf2_misc_dir.vpk`) or loose files;
2. converts the texture to:
   - `<img>.png`, compressed losslessly with optipng (or zopflipng);
   - `<img>.avif`, encoded with avifenc;
3. writes both to `src/images/item/` or `src/images/crate/`.

The `img` field of each entry is used as the file name.

### Options

| Option | Description |
|---|---|
| `img names...` | Only extract these images (e.g. `captain_kringle`). They're overwritten even if they already exist. |
| `--tf-dir <path>` | Path to TF2's `tf` folder |
| `-f`, `--force` | Re-extract every image, overwriting existing files |
| `-n`, `--dry-run` | List what would be extracted without decoding or writing anything (takes about a second) |
| `-h`, `--help` | Show usage |

By default, images that already have both a `.png` and an `.avif` are skipped, so a normal run only extracts new entries.

### How icons are found

**Items:**
1. Use the entry's `schema` number. If it doesn't have one, look up its ref token in `items_game.txt`.
2. Take that item's `image_inventory` path.
3. Use the `_large` texture (512×512) if it exists, then fall back to the texture named in the `.vmt` file, then the small icon. The output notes when the small icon was used.

**Crates:** crates have no schema numbers, so they're always found through their `crateRef` token. Run `update-data` first when adding a new crate.

**Shared images:** entries that share an `img` name are tried in turn until one of them can be found.

**Texture formats:** the VTF decoder supports DXT1/3/5 and the common uncompressed formats, in VTF versions 7.0–7.5.

### What it skips

- **War paints and decorated weapons:** the game draws their icons at runtime, so there's no texture to extract. Their count is reported at the end. Add these PNGs by hand and run `convert-images`.
- **Entries with no matching item** in `items_game.txt` (e.g. `DUMMY`) are listed under "Skipped".

## convert-images

```
npm run convert-images -- [folders...] [options]
```

Creates an `.avif` next to every `.png` under `src/images` that doesn't have one yet. It also re-encodes an AVIF when its PNG is more than 5 seconds newer, so after replacing a PNG you can just run it again. The margin stops a fresh `git clone`, which writes the two files a few milliseconds apart, from triggering re-encodes. Use it for images that extract-images can't produce:
- war paints and decorated weapons;
- the wear-level skins in `item/skins/`;
- Unusual effects in `effect/`;
- any PNG added by hand.

### Options

| Option | Description |
|---|---|
| `folders...` | Only convert inside these folders, relative to `src/images` (e.g. `item/skins effect`). Subfolders are included. |
| `-f`, `--force` | Re-encode every AVIF, overwriting existing files |
| `-n`, `--dry-run` | List what would be converted without writing anything |
| `-h`, `--help` | Show usage |

## AVIF settings

Both image tools use `encodeAvif` in [common.js](common.js):

```
avifenc -q 55 --qalpha 55 -y 420 -s 4
```

- **Quality:** `AVIF_QUALITY` in common.js sets quality for both colour and transparency. Lossless transparency (`--qalpha 100`) made files bigger than the old WebPs for almost no visible gain.
- **Re-encoding after a change:** run `npm run convert-images -- -f` to re-encode every AVIF from its PNG. You don't need to extract from the game files again.

Encoding runs one avifenc process per CPU core. The site shows the AVIFs and falls back to the PNGs in browsers without AVIF support.

## Other files

| File | Purpose |
|---|---|
| [ref.js](ref.js) | Maps game string tokens to the English names in the data files (`crateRef`, `itemRef`, `fxRef`, `wpRef`). Maintained by `update-data`, but you can edit it by hand. It's a plain script (not a module) with CRLF line endings. |
| [vdfparser.js](vdfparser.js) | Parser for Valve's KeyValues (VDF) format. |
| [common.js](common.js) | Shared helpers: finding the TF2 folder, reading UTF-16 game files, parsing VDF, encoding AVIFs, and running jobs in parallel. |

## Adding a new case

1. Add the items to itemnames.js and the crate to cratenames.js, each with only `img` and `eng`.
2. `npm run update-data`: adds refs, translations and schema numbers. Check the "not found" lists for anything unexpected.
3. `npm run extract-images`: exports icons for the new entries only.
4. If the case has war paints or other images that can't be extracted, add their PNGs and run `npm run convert-images`.
5. Add the crate and its loot to [crate.js](../src/js/crate.js).
