import type { SiteFontFace } from "./types.js";
import { fail, isSafePublicUrl, keys, line, record } from "./validation-utils.js";

export const SITE_FONT_LIMITS = Object.freeze({ faces: 512, sourcesPerFont: 4, unicodeRangeLength: 4096 });
const unicodeRange = /^(?:U\+[0-9A-F?]{1,6}(?:-[0-9A-F]{1,6})?)(?:\s*,\s*U\+[0-9A-F?]{1,6}(?:-[0-9A-F]{1,6})?)*$/iu;

/** 安全な woff/woff2 URL と有限な descriptor だけの @font-face 定義。CSS 文字列は受け付けない。 */
export function parseSiteFontFace(input: unknown, path: string, options: { readonly subset?: boolean } = {}): SiteFontFace {
  const source = record(input, path);
  keys(source, ["family", "sources", "style", "weight", "display", "unicodeRange", ...(options.subset ? ["subsetFrom"] : [])], path);
  const family = line(source.family, `${path}.family`, 80);
  if (!/^[A-Za-z][A-Za-z0-9 -]*$/u.test(family)) fail(`${path}.family`, "invalid font family");
  const subsetFrom = source.subsetFrom === undefined ? undefined : parseSubsetFrom(source.subsetFrom, `${path}.subsetFrom`);
  // サブセットを作る面は、作った WOFF2 を公開の後ろで src にするので、sources を空にし unicode-range を持たない。
  if (subsetFrom && (!Array.isArray(source.sources) || source.sources.length || source.unicodeRange !== undefined)) fail(`${path}.subsetFrom`, "a subset face has no sources or unicode range");
  if (!subsetFrom && (!Array.isArray(source.sources) || !source.sources.length) || Array.isArray(source.sources) && source.sources.length > SITE_FONT_LIMITS.sourcesPerFont) fail(`${path}.sources`, "invalid font sources");
  const sources = (source.sources as unknown[]).map((value, index) => {
    const at = `${path}.sources[${index}]`, item = record(value, at);
    keys(item, ["url", "format"], at);
    if (!isSafePublicUrl(item.url) || String(item.url).startsWith("#")) fail(`${at}.url`, "unsafe font URL");
    if (item.format !== "woff2" && item.format !== "woff") fail(`${at}.format`, "unsupported font format");
    return { url: item.url, format: item.format } as SiteFontFace["sources"][number];
  });
  if (source.style !== undefined && source.style !== "normal" && source.style !== "italic") fail(`${path}.style`, "unsupported font style");
  if (source.display !== undefined && !["auto", "block", "swap", "fallback", "optional"].includes(String(source.display))) fail(`${path}.display`, "unsupported font display");
  if (source.weight !== undefined && !(typeof source.weight === "number" && Number.isInteger(source.weight) && source.weight >= 1 && source.weight <= 1000 ||
      typeof source.weight === "string" && /^(?:[1-9]\d{0,2}|1000)(?: (?:[1-9]\d{0,2}|1000))?$/.test(source.weight))) fail(`${path}.weight`, "unsupported font weight");
  if (typeof source.weight === "string") {
    const [min, max = min] = source.weight.split(" ").map(Number);
    if (min! > max!) fail(`${path}.weight`, "font weight range must be ascending");
  }
  if (source.unicodeRange !== undefined && (typeof source.unicodeRange !== "string" || source.unicodeRange.length > SITE_FONT_LIMITS.unicodeRangeLength || !unicodeRange.test(source.unicodeRange))) fail(`${path}.unicodeRange`, "invalid unicode range");
  return { family, sources, ...(source.style === undefined ? {} : { style: source.style as "normal" | "italic" }), ...(source.weight === undefined ? {} : { weight: source.weight as string | number }),
    ...(source.display === undefined ? {} : { display: source.display as NonNullable<SiteFontFace["display"]> }), ...(source.unicodeRange === undefined ? {} : { unicodeRange: source.unicodeRange as string }),
    ...(subsetFrom ? { subsetFrom } : {}) };
}

function parseSubsetFrom(input: unknown, path: string): NonNullable<SiteFontFace["subsetFrom"]> {
  const source = record(input, path);
  keys(source, ["url", "sha256"], path);
  if (!isSafePublicUrl(source.url) || !String(source.url).startsWith("https://")) fail(`${path}.url`, "unsafe font URL");
  if (typeof source.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(source.sha256)) fail(`${path}.sha256`, "invalid sha256");
  return { url: source.url as string, sha256: source.sha256 };
}

/** サイト共通の fonts。サブセットを作る面（subsetFrom）は family ごとに1つまで。 */
export function parseSiteFontFaces(input: unknown, path: string): SiteFontFace[] {
  if (!Array.isArray(input) || input.length > SITE_FONT_LIMITS.faces) fail(path, "too many fonts");
  const faces = input.map((value, index) => parseSiteFontFace(value, `${path}[${index}]`, { subset: true }));
  const subsetFamilies = faces.filter((face) => face.subsetFrom).map((face) => face.family.toLowerCase());
  if (new Set(subsetFamilies).size !== subsetFamilies.length) fail(path, "one subset face per font family");
  return faces;
}

const quote = (value: string) => JSON.stringify(value);
/** 検証済みの定義だけを渡す。 */
export function siteFontFaceCss(face: SiteFontFace): string {
  return `@font-face{font-family:${quote(face.family)};${face.style ? `font-style:${face.style};` : ""}${face.weight ? `font-weight:${face.weight};` : ""}${face.display ? `font-display:${face.display};` : ""}${face.unicodeRange ? `unicode-range:${face.unicodeRange};` : ""}src:${face.sources.map((item) => `url(${quote(item.url)}) format(${quote(item.format)})`).join(",")};}`;
}
