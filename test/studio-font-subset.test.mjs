import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { fontSubsetWasmPlugin } from "../studio/font-subset-wasm.mjs";

const require = createRequire(import.meta.url);
const decompress = require("wawoff2/decompress");
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../studio/managed-font-subset.ts", import.meta.url))],
  bundle: true, format: "esm", platform: "neutral", target: "es2022", write: false,
  plugins: [fontSubsetWasmPlugin({ mode: "binary" })]
});
const { cmapCodepoints, subsetFontToWoff2 } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);

// テスト用の和文の書体: devDependency の Noto Sans JP（SIL OFL 1.1）の分割ファイルの1つを sfnt に戻して使う。
const noto = require.resolve("@fontsource-variable/noto-sans-jp/package.json").replace(/package\.json$/u, "files/");
async function sourceFont(slice) {
  return new Uint8Array(await decompress(await readFile(`${noto}noto-sans-jp-${slice}-wght-normal.woff2`)));
}

test("a Japanese font is cut down to the requested characters as WOFF2, keeping only what the font has", async () => {
  const source = await sourceFont(119);
  const available = cmapCodepoints(source);
  assert.ok(available.size > 100, "the slice has characters");
  const wanted = [...available].slice(0, 40);
  const missing = 0x1f600; // 絵文字は書体に無い
  assert.equal(available.has(missing), false);
  const result = await subsetFontToWoff2(source, [...wanted, missing, wanted[0]]);
  assert.deepEqual(result.codepoints, [...wanted].sort((a, b) => a - b), "characters the font lacks are left out");
  assert.equal(new TextDecoder("latin1").decode(result.woff2.subarray(0, 4)), "wOF2");
  const roundTrip = new Uint8Array(await decompress(Buffer.from(result.woff2)));
  assert.deepEqual([...cmapCodepoints(roundTrip)].sort((a, b) => a - b), result.codepoints);
  assert.ok(result.woff2.byteLength < source.byteLength / 2, `${result.woff2.byteLength} < ${source.byteLength}`);
  // 元にある著作権とライセンスの名前（ID 0・13・14）を残す。
  const names = nameIds(roundTrip), sourceNames = nameIds(source);
  assert.ok(sourceNames.has(0) && sourceNames.has(14), "the source font carries its copyright and license URL");
  for (const id of [0, 13, 14].filter((id) => sourceNames.has(id))) assert.ok(names.has(id), `name ID ${id}`);
});

test("subsetting refuses a font without any requested character and a file that is not a font", async () => {
  const source = await sourceFont(119);
  await assert.rejects(subsetFontToWoff2(source, [0x1f600]), /入れる字がありません/u);
  await assert.rejects(subsetFontToWoff2(new TextEncoder().encode("not a font at all"), [0x3042]), /sfnt ではない/u);
});

function nameIds(font) {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  let name = -1;
  for (let index = 0; index < view.getUint16(4); index++) if (view.getUint32(12 + index * 16) === 0x6e616d65) name = view.getUint32(12 + index * 16 + 8);
  const ids = new Set();
  for (let index = 0; index < view.getUint16(name + 2); index++) ids.add(view.getUint16(name + 6 + index * 12 + 6));
  return ids;
}

test("the Worker bundle imports the WASM as modules and never generates code at run time", async (t) => {
  const outdir = await mkdtemp(join(tmpdir(), "niho-font-subset-"));
  t.after(() => rm(outdir, { recursive: true, force: true }));
  const result = await build({
    entryPoints: [fileURLToPath(new URL("../studio/managed-font-subset.ts", import.meta.url))],
    outfile: join(outdir, "worker.js"), bundle: true, format: "esm", platform: "browser", target: "es2022", minify: true, write: false,
    plugins: [fontSubsetWasmPlugin({ mode: "worker", outdir })]
  });
  const code = result.outputFiles[0].text;
  // Worker は実行時にバイト列から WASM を作れず、要求の処理中は new Function も使えない。
  const imports = [...code.matchAll(/from"(\.\/font-subset\/[^"]+\.wasm)"/gu)].map((match) => match[1]);
  assert.equal(imports.length, 2, code.slice(0, 300));
  assert.deepEqual((await readdir(join(outdir, "font-subset"))).sort(), imports.map((path) => path.slice("./font-subset/".length)).sort());
  assert.doesNotMatch(code, /new Function|\bFunction\(|base64,[A-Za-z0-9+/]{64}/u);
  assert.ok(code.length < 100_000, `glue only: ${code.length}`);
});
