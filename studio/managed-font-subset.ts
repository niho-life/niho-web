// 和文の書体を、サイトで使う字だけの WOFF2 にする（#491）。Worker の中で harfbuzz の subset と woff2 の圧縮を WASM で動かす。
// WASM と glue は studio/font-subset-wasm.mjs が build のときに用意する。
import harfbuzzWasm from "niho-font-subset:harfbuzz.wasm";
import woff2Wasm from "niho-font-subset:woff2.wasm";
import { createWoff2Module } from "niho-font-subset:woff2-glue";

export type FontSubset = {
  /** WOFF2 の中身。 */
  readonly woff2: Uint8Array;
  /** サブセットに入れた字（code point の昇順）。元の書体に無い字は入らない。CSS の unicode-range に使う。 */
  readonly codepoints: readonly number[];
};

/** 残す名前表の ID。著作権（0）・名前（1–6）・ライセンス（13, 14）。OFL の書体は著作権とライセンスを伴わせる。 */
const NAME_IDS = [0, 1, 2, 3, 4, 5, 6, 13, 14];
const HB_MEMORY_MODE_WRITABLE = 2;
const HB_SUBSET_SETS_NAME_ID = 4;
const HB_SUBSET_SETS_LAYOUT_FEATURE_TAG = 6;

type HarfBuzz = {
  readonly memory: WebAssembly.Memory;
  malloc(size: number): number; free(pointer: number): void; _initialize(): void;
  hb_blob_create(data: number, length: number, mode: number, userData: number, destroy: number): number;
  hb_blob_destroy(blob: number): void; hb_blob_get_data(blob: number, length: number): number; hb_blob_get_length(blob: number): number;
  hb_face_create(blob: number, index: number): number; hb_face_destroy(face: number): void; hb_face_reference_blob(face: number): number;
  hb_set_add(set: number, value: number): void; hb_set_clear(set: number): void; hb_set_invert(set: number): void;
  hb_subset_input_create_or_fail(): number; hb_subset_input_destroy(input: number): void;
  hb_subset_input_unicode_set(input: number): number; hb_subset_input_set(input: number, kind: number): number;
  hb_subset_or_fail(face: number, input: number): number;
};

const toModule = (value: WebAssembly.Module | Uint8Array<ArrayBuffer>) => value instanceof WebAssembly.Module ? value : new WebAssembly.Module(value);

let harfbuzz: HarfBuzz | undefined;
function loadHarfBuzz(): HarfBuzz {
  if (!harfbuzz) {
    harfbuzz = new WebAssembly.Instance(toModule(harfbuzzWasm), {}).exports as unknown as HarfBuzz;
    harfbuzz._initialize();
  }
  return harfbuzz;
}

let woff2: Promise<{ compress(font: Uint8Array): Uint8Array | false }> | undefined;
function loadWoff2() {
  woff2 ??= new Promise((resolve, reject) => {
    const module: Record<string, unknown> = {
      instantiateWasm(imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
        const compiled = toModule(woff2Wasm);
        const instance = new WebAssembly.Instance(compiled, imports);
        receive(instance, compiled);
        return instance.exports;
      },
      onRuntimeInitialized() { resolve(module as unknown as { compress(font: Uint8Array): Uint8Array | false }); },
      onAbort(reason: unknown) { reject(new Error(`woff2 の初期化に失敗: ${String(reason)}`)); },
      print() {}, printErr() {}
    };
    createWoff2Module(module);
  });
  return woff2;
}

/** sfnt（TrueType・OpenType）の cmap が字形を持つ code point。format 4 と 12 を読む。 */
export function cmapCodepoints(font: Uint8Array): Set<number> {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const tag = view.getUint32(0);
  if (tag !== 0x00010000 && tag !== 0x4f54544f && tag !== 0x74727565) throw new Error("sfnt ではない書体です");
  let cmap = -1;
  for (let index = 0, count = view.getUint16(4); index < count; index++) {
    const record = 12 + index * 16;
    if (view.getUint32(record) === 0x636d6170) cmap = view.getUint32(record + 8);
  }
  if (cmap < 0) throw new Error("cmap がありません");
  const subtables = new Map<string, number>();
  for (let index = 0, count = view.getUint16(cmap + 2); index < count; index++) {
    const record = cmap + 4 + index * 8, offset = cmap + view.getUint32(record + 4);
    subtables.set(`${view.getUint16(record)}/${view.getUint16(record + 2)}/${view.getUint16(offset)}`, offset);
  }
  const codepoints = new Set<number>();
  const format12 = subtables.get("3/10/12") ?? subtables.get("0/4/12") ?? subtables.get("0/6/12");
  if (format12 !== undefined) {
    for (let index = 0, count = view.getUint32(format12 + 12); index < count; index++) {
      const group = format12 + 16 + index * 12, start = view.getUint32(group), end = view.getUint32(group + 4), glyph = view.getUint32(group + 8);
      for (let code = start; code <= end; code++) if (glyph + code - start) codepoints.add(code);
    }
    return codepoints;
  }
  const format4 = subtables.get("3/1/4") ?? subtables.get("0/3/4") ?? subtables.get("0/4/4");
  if (format4 === undefined) throw new Error("読める cmap（format 4・12）がありません");
  const segments = view.getUint16(format4 + 6) / 2, ends = format4 + 14, starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2, rangeOffsets = deltas + segments * 2;
  for (let segment = 0; segment < segments; segment++) {
    const end = view.getUint16(ends + segment * 2), start = view.getUint16(starts + segment * 2);
    const delta = view.getInt16(deltas + segment * 2), rangeOffset = view.getUint16(rangeOffsets + segment * 2);
    for (let code = start; code <= end && code !== 0xffff; code++) {
      let glyph = 0;
      if (!rangeOffset) glyph = (code + delta) & 0xffff;
      else {
        const at = rangeOffsets + segment * 2 + rangeOffset + (code - start) * 2;
        const raw = view.getUint16(at);
        glyph = raw ? (raw + delta) & 0xffff : 0;
      }
      if (glyph) codepoints.add(code);
    }
  }
  return codepoints;
}

/**
 * sfnt の書体を、指定した字だけに絞った WOFF2 にする。元の書体に無い字は入れない。
 * 字の形・字間・組版の機能（layout feature）は元のまま残す。名前表は著作権・名前・ライセンスだけを残す。
 * 絞った後の cmap が、入れた字とちょうど同じかを確かめ、違えば失敗にする。
 */
export async function subsetFontToWoff2(source: Uint8Array, requested: Iterable<number>): Promise<FontSubset> {
  const available = cmapCodepoints(source);
  const codepoints = [...new Set(requested)].filter((code) => available.has(code)).sort((a, b) => a - b);
  if (!codepoints.length) throw new Error("書体に入れる字がありません");
  const hb = loadHarfBuzz();
  const pointer = hb.malloc(source.byteLength);
  if (!pointer) throw new Error("harfbuzz のメモリを確保できません");
  // 失敗しても、共有の WASM のメモリに入力・face・subset を残さない（同じ isolate で次の作り直しを続けられるように）。
  let face = 0, input = 0, subset = 0, ttf = new Uint8Array(), length = 0;
  try {
    new Uint8Array(hb.memory.buffer).set(source, pointer);
    const blob = hb.hb_blob_create(pointer, source.byteLength, HB_MEMORY_MODE_WRITABLE, 0, 0);
    face = hb.hb_face_create(blob, 0);
    hb.hb_blob_destroy(blob);
    input = hb.hb_subset_input_create_or_fail();
    if (!input) throw new Error("harfbuzz の subset を始められません");
    const unicodes = hb.hb_subset_input_unicode_set(input);
    for (const code of codepoints) hb.hb_set_add(unicodes, code);
    const names = hb.hb_subset_input_set(input, HB_SUBSET_SETS_NAME_ID);
    hb.hb_set_clear(names);
    for (const id of NAME_IDS) hb.hb_set_add(names, id);
    // 組版の機能（palt・vert など）はすべて残し、見た目を変えない。
    const features = hb.hb_subset_input_set(input, HB_SUBSET_SETS_LAYOUT_FEATURE_TAG);
    hb.hb_set_clear(features);
    hb.hb_set_invert(features);
    subset = hb.hb_subset_or_fail(face, input);
    if (!subset) throw new Error("harfbuzz の subset に失敗しました");
    const result = hb.hb_face_reference_blob(subset);
    const offset = hb.hb_blob_get_data(result, 0);
    length = hb.hb_blob_get_length(result);
    ttf = new Uint8Array(hb.memory.buffer).slice(offset, offset + length);
    hb.hb_blob_destroy(result);
  } finally {
    if (input) hb.hb_subset_input_destroy(input);
    if (subset) hb.hb_face_destroy(subset);
    if (face) hb.hb_face_destroy(face);
    hb.free(pointer);
  }
  if (!length) throw new Error("harfbuzz の subset が空です");
  const kept = cmapCodepoints(ttf);
  if (kept.size !== codepoints.length || codepoints.some((code) => !kept.has(code))) throw new Error("絞った書体の字が、求めた字と合いません");
  const compressed = (await loadWoff2()).compress(ttf);
  if (!compressed || !compressed.byteLength) throw new Error("woff2 の圧縮に失敗しました");
  return { woff2: new Uint8Array(compressed), codepoints };
}
