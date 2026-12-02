// アイコンの書体（合字の Material Icons や Font Awesome）を、サイトで使う字だけに絞る。
// 使う字が増えたら手で作り直す（docs/site-styles-contract.md の「アイコンの書体」）。
// 使い方:
//   niho-edit --studio ... pull <dir>
//   npm i --no-save subset-font@2.9.0
//   node scripts/subset-icon-fonts.mjs <pull した dir> <出力 dir> --family "Material Icons" --family "Font Awesome 6 Brands" ...
// 出力: <sha256 先頭16桁>-<元の名前>-subset.woff2（版付きの素材の置き場へ上げる）と、URL を差し替えた fonts.json。
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

const LIGATURE = /^[0-9a-z_]+$/u;

function fontFamilies(value, tokens) {
  const family = typeof value === "object" && value !== null ? tokens[value.token]?.value : value;
  return typeof family === "string" ? family.split(",").map((name) => name.trim()) : [];
}

/**
 * 文書（ページ・共通の枠）の中で、指定した書体で描く字を集める。ノードの書体はノードの指定、文字スタイル、token の順に見る。
 * 書体は親から継承し、幅ごとの指定（responsive）があれば、どれかの幅で使う書体をすべて数える。
 * 返り値: 書体の名前 → 描く文字列（合字の名前や1字）の集合。
 */
export function collectIconText(documents, families, site = {}) {
  const wanted = new Set(families), used = new Map(families.map((family) => [family, new Set()]));
  for (const document of documents) {
    const tokens = { ...site.tokens, ...document.tokens }, textStyles = { ...site.textStyles, ...document.textStyles };
    const names = (values) => values.flatMap((value) => fontFamilies(value, tokens)).filter((name) => wanted.has(name));
    const responsive = (style) => (style?.responsive ?? []).map((entry) => entry.declarations.fontFamily).filter((value) => value !== undefined);
    // CSS は文字スタイル → ノードの順に出るので、ノードの base はどの幅でも文字スタイルに勝つ。base が無ければ親から継承する。
    const familiesOf = (node, inherited) => {
      const style = node.style ?? {}, text = style.textStyle ? textStyles[style.textStyle] : undefined;
      const base = style.base?.fontFamily !== undefined ? [style.base.fontFamily]
        : text?.base?.fontFamily !== undefined ? [text.base.fontFamily, ...responsive(text)] : undefined;
      return new Set([...(base ? names(base) : [...inherited, ...names(responsive(text))]), ...names(responsive(style))]);
    };
    const visit = (nodes, inherited) => {
      for (const node of nodes ?? []) {
        if (node.type !== "element") continue;
        const own = familiesOf(node, inherited);
        const text = node.children.filter((child) => child.type === "text").map((child) => child.text).join("").trim();
        if (text) for (const family of own) used.get(family).add(text);
        visit(node.children, own);
      }
    };
    visit(document.body, new Set());
  }
  return used;
}

/** pull した dir のページと、共通の枠（言語ごとの header・footer・overlay）を文書の形で読む。 */
export function readPulledDocuments(dir) {
  const styles = JSON.parse(readFileSync(join(dir, "site", "styles.json"), "utf8"));
  const documents = [];
  const pages = join(dir, "pages");
  for (const locale of readdirSync(pages)) for (const file of readdirSync(join(pages, locale))) {
    if (file.endsWith(".json")) documents.push(JSON.parse(readFileSync(join(pages, locale, file), "utf8")));
  }
  for (const frame of Object.values(styles.frame ?? {})) {
    documents.push({ tokens: frame.tokens ?? {}, textStyles: frame.textStyles ?? {},
      body: [...frame.header, ...frame.footer, ...(frame.overlays ?? []).flatMap((overlay) => overlay.body)] });
  }
  return { styles, documents };
}

async function openFont(subsetFont, harfbuzz, bytes) {
  const { Blob, Buffer: HbBuffer, Face, Font, shape } = harfbuzz;
  const sfnt = await subsetFont(bytes, "", { keepAllGlyphs: true, targetFormat: "truetype" });
  const face = new Face(new Blob(sfnt), 0), font = new Font(face);
  return {
    unicodes: new Set(face.collectUnicodes()),
    glyph: (code) => font.glyph(code) ?? 0,
    path: (glyph) => font.glyphToPath(glyph),
    shape(text) {
      const buffer = new HbBuffer();
      buffer.addText(text); buffer.guessSegmentProperties(); shape(font, buffer);
      return buffer.getGlyphInfos().map((info) => info.codepoint);
    }
  };
}

/** 1つの書体を、使う字（合字の名前・1字）だけに絞り、全部が元と同じ形になるかを確かめる。 */
export async function subsetFace(subsetFont, harfbuzz, source, texts) {
  const full = await openFont(subsetFont, harfbuzz, source), checks = [], letters = new Set(), codes = [];
  const toCode = new Map([...full.unicodes].filter((code) => code >= 0xe000).map((code) => [full.glyph(code), code]));
  for (const text of texts) {
    if ([...text].length === 1 && full.glyph(text.codePointAt(0))) {
      codes.push(text.codePointAt(0)); checks.push([text, full.glyph(text.codePointAt(0)), text.codePointAt(0)]);
    } else if (LIGATURE.test(text)) {
      const glyphs = full.shape(text);
      if (glyphs.length !== 1 || !glyphs[0] || !toCode.has(glyphs[0])) throw new Error(`合字にならない: ${text}`);
      for (const letter of text) letters.add(letter);
      codes.push(toCode.get(glyphs[0])); checks.push([text, glyphs[0], text]);
    } else throw new Error(`書体に無い字: ${text}`);
  }
  // 合字の名前の字と合字の先の字だけを残し、レイアウトの閉包を止める。残した字だけでできる合字（＝使う名前）だけが残る。
  const woff2 = await subsetFont(source, [...letters].join("") + String.fromCodePoint(...codes),
    { targetFormat: "woff2", ...(letters.size ? { noLayoutClosure: true } : {}) });
  const subset = await openFont(subsetFont, harfbuzz, woff2);
  for (const [label, glyph, input] of checks) {
    const got = typeof input === "string" ? subset.shape(input) : [subset.glyph(input)];
    if (got.length !== 1 || !got[0] || subset.path(got[0]) !== full.path(glyph)) throw new Error(`絞った書体で形が変わる: ${label}`);
  }
  return woff2;
}

async function main() {
  const [dir, outDir, ...rest] = process.argv.slice(2);
  const families = rest.flatMap((value, index) => rest[index - 1] === "--family" ? [value] : []);
  if (!dir || !outDir || !families.length) throw new Error("使い方: node scripts/subset-icon-fonts.mjs <pull した dir> <出力 dir> --family <書体> ...");
  let subsetFont, harfbuzz;
  try { subsetFont = (await import("subset-font")).default; harfbuzz = await import("harfbuzzjs"); }
  catch { throw new Error("subset-font が要ります: npm i --no-save subset-font@2.9.0"); }
  const { styles, documents } = readPulledDocuments(dir);
  const used = collectIconText(documents, families, styles);
  mkdirSync(outDir, { recursive: true });
  const fonts = [];
  for (const face of styles.fonts ?? []) {
    const texts = used.get(face.family);
    if (!texts) { fonts.push(face); continue; }
    if (face.sources.length !== 1 || face.sources[0].format !== "woff2") throw new Error(`woff2 の URL 1つだけの書体にしてください: ${face.family}`);
    const url = new URL(face.sources[0].url), response = await fetch(url);
    if (!response.ok) throw new Error(`書体を読めません: ${url.href}`);
    const woff2 = Buffer.from(await subsetFace(subsetFont, harfbuzz, Buffer.from(await response.arrayBuffer()), [...texts].sort()));
    const name = `${createHash("sha256").update(woff2).digest("hex").slice(0, 16)}-${basename(url.pathname, ".woff2").replace(/^[0-9a-f]{16}-/u, "")}-subset.woff2`;
    writeFileSync(join(outDir, name), woff2);
    fonts.push({ ...face, sources: [{ url: new URL(name, url).href, format: "woff2" }] });
    console.log(JSON.stringify({ family: face.family, weight: face.weight, icons: [...texts].sort(), from: url.href, to: name, bytes: woff2.length }));
  }
  writeFileSync(join(outDir, "fonts.json"), `${JSON.stringify(fonts, null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
