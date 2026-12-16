import { cssPropertyNames } from "./css-property-data.js";
import type { Appear, AppearEffect, BackgroundImageLayer, BackgroundImageValue, DesignToken, HiddenRange, Keyframes, MotionEasing, NodeStyle, PseudoLayer, PseudoName, RichTextStylePart, StateDeclarations, StateName, StateProperty, StyleDeclarations, StyleProperty, StyleValue, TextStyle, TextStyleDeclarations, TextStyleProperty, TokenKind } from "./types.js";
import { fail, identifier, keys, parseAssetReference, record } from "./validation-utils.js";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 100000;
// 表示を壊す過大値を拒否する。上限は単位ごと（負値は絶対値）。
const lengthLimits: Record<string, number> = { px: 10000, rem: 1000, em: 1000, ch: 1000, "%": 1000, vh: 1000, dvh: 1000, vw: 1000, vmin: 1000, vmax: 1000 };
const length = (v: string) => {
  const match = /^(?:0|-?(\d+(?:\.\d+)?|\.\d+)(px|rem|em|%|vh|dvh|vw|vmin|vmax|ch))$/.exec(v);
  return !!match && (v === "0" || Number(match[1]) <= lengthLimits[match[2]!]!);
};
// 固定値の percent - px だけを dimension の calc として許可する。任意の CSS
// 関数や変数は通さず、STUDIO の安全な幅変換で必要な式だけを保持する。
const calculatedDimension = (v: string) => {
  const match = /^calc\(\s*(\d+(?:\.\d+)?|\.\d+)%\s+([+-])\s+(\d+(?:\.\d+)?|\.\d+)px\s*\)$/.exec(v);
  return !!match && Number(match[1]) <= 1000 && Number(match[3]) <= lengthLimits.px!;
};
const positiveLength = (v: string) => length(v) && !v.startsWith("-");
const color = (v: string) => /^(?:#[\da-f]{3}|#[\da-f]{4}|#[\da-f]{6}|#[\da-f]{8}|transparent|currentColor|black|white|red|green|blue|gray|grey|navy|teal|orange|purple|yellow|rebeccapurple)$/i.test(v);
const fontFamily = (v: string) => /^[A-Za-z][A-Za-z0-9 -]*(?:,\s*[A-Za-z][A-Za-z0-9 -]*)*$/.test(v);
const oneOf = (...values: string[]) => (v: string) => values.includes(v);
const shorthand = (v: string, negative = false, auto = false) => {
  const parts = v.split(/\s+/);
  return parts.length >= 1 && parts.length <= 4 && parts.every((p) => (auto && p === "auto") || (negative ? length(p) : positiveLength(p)));
};

// 限定した Grid 文法。関数・文字列・任意 CSS を通さない。
function splitOutside(value: string, delimiter: "space" | "comma"): string[] {
  let depth = 0, start = 0;
  const parts: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    if (value[i] === ")") depth--;
    if (depth < 0 || depth > 4) return [];
    if (depth === 0 && (delimiter === "comma" ? value[i] === "," : value[i] === " ")) {
      if (value.slice(start, i).trim()) parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth) return [];
  if (value.slice(start).trim()) parts.push(value.slice(start).trim());
  return parts;
}
function track(value: string, depth = 0): boolean {
  if (depth > 3) return false;
  if (positiveLength(value) || /^(?:\d+(?:\.\d+)?)fr$/.test(value) || ["auto", "min-content", "max-content"].includes(value)) return true;
  if (value.startsWith("minmax(") && value.endsWith(")")) {
    const args = splitOutside(value.slice(7, -1), "comma");
    return args.length === 2 && args.every((v) => track(v, depth + 1));
  }
  return false;
}
function grid(value: string): boolean {
  if (value === "none") return true;
  const parts = splitOutside(value, "space");
  return parts.length > 0 && parts.length <= 12 && parts.every((part) => {
    if (track(part)) return true;
    if (!part.startsWith("repeat(") || !part.endsWith(")")) return false;
    const args = splitOutside(part.slice(7, -1), "comma");
    return args.length === 2 && /^(?:[1-9]|[1-9]\d|auto-fit|auto-fill)$/.test(args[0]!) && track(args[1]!);
  });
}

// 変形・遷移。関数や任意の文字列は通さない。
const translateLimits: Record<string, number> = { px: 1000, rem: 64, em: 64, ch: 64, "%": 100, vh: 100, vw: 100, vmin: 100, vmax: 100 };
const translatePart = (v: string) => {
  const match = /^(?:0|-?(\d+(?:\.\d+)?|\.\d+)(px|rem|em|%|vh|vw|vmin|vmax|ch))$/.exec(v);
  return !!match && (v === "0" || Number(match[1]) <= translateLimits[match[2]!]!);
};
const pair = (v: string, part: (value: string) => boolean) => { const parts = v.split(" "); return parts.length <= 2 && parts.every(part); };
const scalePart = (v: string) => /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(v) && Number(v) <= 5;
const skewPart = (v: string) => { const match = /^(-?(?:\d+(?:\.\d+)?|\.\d+))deg$/.exec(v); return !!match && Math.abs(Number(match[1])) <= 180; };
const time = (v: string) => { const match = /^(\d+(?:\.\d+)?|\.\d+)(s|ms)$/.exec(v); return !!match && Number(match[1]) * (match[2] === "s" ? 1000 : 1) <= 5000; };
const shadow = (v: string) => {
  if (v === "none") return true;
  const colorValue = String.raw`(?:#[\da-fA-F]{3,8}|(?:rgb|rgba)\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0(?:\.\d+)?|1(?:\.0+)?))?\)|black|white|transparent|currentColor)`;
  const distance = String.raw`-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|rem|em)`;
  const match = new RegExp(`^${colorValue} (${distance})(?: (${distance})){1,3}(?: inset)?$`).exec(v);
  if (!match) return false;
  return [...v.matchAll(new RegExp(distance, "g"))].every((part) => Math.abs(Number.parseFloat(part[0])) <= 10000);
};
const backgroundFilter = (value: string) => {
  if (value === "none") return true;
  const parts = value.match(/(?:grayscale|sepia|saturate|brightness)\((?:\d+(?:\.\d+)?|\.\d+)%?\)/g);
  if (!parts || parts.join(" ") !== value || parts.length > 3) return false;
  const names = new Set<string>();
  return parts.every((part) => {
    const match = /^(grayscale|sepia|saturate|brightness)\((\d+(?:\.\d+)?|\.\d+)(%)?\)$/.exec(part)!;
    if (names.has(match[1]!)) return false;
    names.add(match[1]!);
    const number = Number(match[2]), normalized = match[3] ? number / 100 : number;
    return normalized <= (match[1] === "saturate" || match[1] === "brightness" ? 2 : 1);
  });
};
export const easings: readonly MotionEasing[] = ["ease", "ease-in", "ease-out", "ease-in-out", "linear"];
const cssWideKeywords = new Set(["inherit", "initial", "revert", "revert-layer", "unset"]);
const cssNumber = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`;
function validLinearTimingFunction(value: string): boolean {
  const match = /^linear\((.*)\)$/iu.exec(value);
  if (!match) return false;
  const stops = splitOutside(match[1]!, "comma");
  if (stops.length < 2 || stops.length > 128) return false;
  return stops.every((stop) => {
    const parts = stop.trim().split(/\s+/u);
    return parts.length >= 1 && parts.length <= 2 && new RegExp(`^${cssNumber}$`, "iu").test(parts[0]!)
      && (parts[1] === undefined || new RegExp(`^${cssNumber}%$`, "iu").test(parts[1]!));
  });
}
function validTimingFunction(value: string): boolean {
  const values = splitOutside(value, "comma");
  if (!values.length || values.length > 64) return false;
  if (values.length === 1 && cssWideKeywords.has(values[0]!.toLowerCase())) return true;
  return values.every((entry) => {
    const normalized = entry.toLowerCase();
    if (cssWideKeywords.has(normalized)) return false;
    if (easings.includes(normalized as MotionEasing) || normalized === "step-start" || normalized === "step-end" || /^var\(--[a-z][a-z0-9-]*\)$/u.test(normalized)) return true;
    if (validLinearTimingFunction(normalized)) return true;
    const cubic = new RegExp(`^cubic-bezier\\(\\s*(${cssNumber})\\s*,\\s*(${cssNumber})\\s*,\\s*(${cssNumber})\\s*,\\s*(${cssNumber})\\s*\\)$`, "iu").exec(normalized);
    if (cubic) return Number(cubic[1]) >= 0 && Number(cubic[1]) <= 1 && Number(cubic[3]) >= 0 && Number(cubic[3]) <= 1
      && [cubic[2], cubic[4]].every((part) => Number.isFinite(Number(part)));
    const steps = /^steps\(\s*(\+?\d+)\s*(?:,\s*(jump-start|jump-end|jump-none|jump-both|start|end)\s*)?\)$/u.exec(normalized);
    const count = steps ? Number(steps[1]) : 0;
    return !!steps && Number.isSafeInteger(count) && count > 0 && !(steps[2] === "jump-none" && count < 2);
  });
}
const transitionPropertyNames = new Set([...Object.values(cssPropertyNames), "all", "none", "initial", "inherit", "unset", "revert", "revert-layer"]);
function validTransitionProperty(value: string): boolean {
  const properties = splitOutside(value, "comma").map((property) => property.trim().toLowerCase());
  const singleOnly = new Set(["all", "none", "initial", "inherit", "unset", "revert", "revert-layer"]);
  return properties.length > 0 && properties.length <= 64
    && properties.every((property) => transitionPropertyNames.has(property))
    && (!properties.some((property) => singleOnly.has(property)) || properties.length === 1);
}
export const origins = ["left top", "center top", "right top", "left center", "center", "right center", "left bottom", "center bottom", "right bottom"] as const;

/** unit: 数値だけの指定に付ける単位（px は px フラグ）。 */
type PropertySpec = { kind?: TokenKind; px?: boolean; unit?: "deg" | "ms"; valid: (value: string) => boolean };
const dimension: PropertySpec = { kind: "length", px: true, valid: (v) => positiveLength(v) || ["auto", "min-content", "max-content", "fit-content", "none"].includes(v) };
const dimensionWithCalc: PropertySpec = { ...dimension, valid: (v) => dimension.valid(v) || calculatedDimension(v) };
const offset: PropertySpec = { kind: "length", px: true, valid: (v) => length(v) || v === "auto" };
const nonnegative: PropertySpec = { kind: "length", px: true, valid: positiveLength };
const margin: PropertySpec = { kind: "length", px: true, valid: (v) => shorthand(v, true, true) };
const padding: PropertySpec = { kind: "length", px: true, valid: (v) => shorthand(v) };
// 角ごとの横と縦の半径を「/」で分けた楕円の指定（小石の形）も受け付ける。各側は 1〜4 個の長さ。
const radius: PropertySpec = { kind: "length", px: true, valid: (v) => {
  const sides = v.split("/");
  return sides.length <= 2 && sides.every((side) => shorthand(side.trim()));
} };
const unitNumber = (v: string) => /^\d+(?:\.\d+)?$/.test(v) && Number(v) <= 1000;
// 横 / 縦 の比。各数は 0 より大きく 10000 以下。数 1 つは「横 / 1」と同じ。
const ratioPart = (v: string) => /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(v) && Number(v) > 0 && Number(v) <= 10000;
const aspectRatio = (v: string) => {
  if (v === "auto") return true;
  const parts = v.split("/").map((part) => part.trim());
  return parts.length <= 2 && parts.every(ratioPart);
};
// 背景・画像の位置。キーワードか 0〜100% を 1〜2 個。
const position = (v: string) => {
  const parts = v.split(" ");
  if (parts.length < 1 || parts.length > 2) return false;
  const part = (value: string) => ["left", "center", "right", "top", "bottom"].includes(value) || /^(?:\d+(?:\.\d+)?|\.\d+)%$/.test(value) && Number.parseFloat(value) <= 100;
  return parts.every(part);
};
/**
 * 形の切り抜き。文書には名前だけを保存し、形は trusted code の閉じた一覧から描く。
 * house は角の丸い家の形（2次曲線を 4 分割した多角形。要素の大きさに合わせて伸びる）。
 */
export const clipShapePolygons: Readonly<Record<string, string>> = Object.freeze({
  house: "polygon(5% 100%,95% 100%,97.2% 99.7%,98.8% 98.8%,99.7% 97.2%,100% 95%,100% 43%,99.7% 40.4%,99% 38.1%,97.6% 36%,95.8% 34.3%,55% 3.6%,52.5% 2.2%,50% 1.8%,47.5% 2.2%,45% 3.6%,4.2% 34.3%,2.4% 36%,1.1% 38.1%,0.3% 40.4%,0% 43%,0% 95%,0.3% 97.2%,1.3% 98.8%,2.8% 99.7%)"
});
export const clipShapes: readonly string[] = Object.freeze(["none", ...Object.keys(clipShapePolygons)]);
const specs: Partial<Record<StyleProperty, PropertySpec>> = {
  color: { kind: "color", valid: color }, backgroundColor: { kind: "color", valid: color }, borderColor: { kind: "color", valid: color },
  fontFamily: { kind: "fontFamily", valid: fontFamily }, fontSize: nonnegative,
  fontWeight: { kind: "number", valid: (v) => ["normal", "bold"].includes(v) || /^\d+$/.test(v) && +v >= 1 && +v <= 1000 },
  lineHeight: { kind: "number", valid: (v) => v === "normal" || positiveLength(v) || unitNumber(v) },
  letterSpacing: { kind: "length", px: true, valid: (v) => length(v) || v === "normal" },
  wordSpacing: { kind: "length", px: true, valid: (v) => length(v) || v === "normal" },
  fontVariantEastAsian: { valid: oneOf("normal", "proportional-width") }, textAlign: { valid: oneOf("left", "right", "center", "start", "end", "justify") },
  width: dimensionWithCalc, height: dimensionWithCalc, minWidth: dimensionWithCalc, maxWidth: dimensionWithCalc, minHeight: dimension, maxHeight: dimension,
  margin, marginTop: offset, marginRight: offset, marginBottom: offset, marginLeft: offset,
  padding, paddingTop: nonnegative, paddingRight: nonnegative, paddingBottom: nonnegative, paddingLeft: nonnegative,
  display: { valid: oneOf("block", "inline", "inline-block", "flex", "inline-flex", "grid", "inline-grid", "contents", "none") },
  flexDirection: { valid: oneOf("row", "row-reverse", "column", "column-reverse") },
  flexWrap: { valid: oneOf("nowrap", "wrap", "wrap-reverse") },
  justifyContent: { valid: oneOf("start", "end", "center", "flex-start", "flex-end", "space-between", "space-around", "space-evenly") },
  alignItems: { valid: oneOf("start", "end", "center", "stretch", "baseline", "flex-start", "flex-end") },
  alignSelf: { valid: oneOf("auto", "start", "end", "center", "stretch", "baseline", "flex-start", "flex-end") },
  alignContent: { valid: oneOf("normal", "start", "end", "center", "stretch", "flex-start", "flex-end", "space-between", "space-around", "space-evenly") },
  flexGrow: { kind: "number", valid: unitNumber }, flexShrink: { kind: "number", valid: unitNumber }, flexBasis: dimension,
  gap: nonnegative, rowGap: nonnegative, columnGap: nonnegative,
  gridTemplateColumns: { valid: grid }, gridTemplateRows: { valid: grid },
  gridColumn: { valid: (v) => /^(?:auto|[1-9]\d?(?:\s*\/\s*(?:[1-9]\d?|-1))?|span [1-9]\d?)$/.test(v) },
  gridRow: { valid: (v) => /^(?:auto|[1-9]\d?(?:\s*\/\s*(?:[1-9]\d?|-1))?|span [1-9]\d?)$/.test(v) },
  position: { valid: oneOf("static", "relative", "absolute", "fixed", "sticky") },
  top: offset, right: offset, bottom: offset, left: offset,
  zIndex: { kind: "number", valid: (v) => v === "auto" || /^-?\d+$/.test(v) && Math.abs(+v) <= 9999 },
  borderWidth: nonnegative, borderTopWidth: nonnegative, borderRightWidth: nonnegative, borderBottomWidth: nonnegative, borderLeftWidth: nonnegative,
  borderStyle: { valid: oneOf("none", "solid", "dashed", "dotted", "double") },
  borderTopStyle: { valid: oneOf("none", "solid", "dashed", "dotted", "double") }, borderRightStyle: { valid: oneOf("none", "solid", "dashed", "dotted", "double") },
  borderBottomStyle: { valid: oneOf("none", "solid", "dashed", "dotted", "double") }, borderLeftStyle: { valid: oneOf("none", "solid", "dashed", "dotted", "double") },
  borderTopColor: { kind: "color", valid: color }, borderRightColor: { kind: "color", valid: color }, borderBottomColor: { kind: "color", valid: color }, borderLeftColor: { kind: "color", valid: color },
  borderRadius: radius, overflow: { valid: oneOf("visible", "hidden", "clip", "auto", "scroll") },
  overflowWrap: { valid: oneOf("normal", "break-word", "anywhere") }, wordBreak: { valid: oneOf("normal", "break-all", "keep-all", "break-word") },
  listStyleType: { valid: oneOf("none", "disc", "circle", "square", "decimal", "decimal-leading-zero", "lower-alpha", "upper-alpha", "lower-roman", "upper-roman") },
  listStylePosition: { valid: oneOf("inside", "outside") },
  verticalAlign: { kind: "length", px: true, valid: (v) => length(v) || ["baseline", "top", "middle", "bottom", "text-top", "text-bottom", "sub", "super"].includes(v) },
  objectFit: { valid: oneOf("fill", "contain", "cover", "none", "scale-down") },
  objectPosition: { valid: position }, aspectRatio: { valid: aspectRatio }, clipShape: { valid: (v) => clipShapes.includes(v) },
  opacity: { kind: "number", valid: (v) => /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(v) },
  backgroundSize: { valid: oneOf("auto", "cover", "contain") },
  backgroundPosition: { valid: position },
  backgroundRepeat: { valid: oneOf("no-repeat", "repeat", "repeat-x", "repeat-y") },
  backgroundFilter: { valid: backgroundFilter },
  fontStyle: { valid: oneOf("normal", "italic") }, textDecorationLine: { valid: oneOf("none", "underline", "line-through") },
  writingMode: { valid: oneOf("horizontal-tb", "vertical-rl", "vertical-lr") }, boxShadow: { valid: shadow }, textShadow: { valid: shadow },
  outlineOffset: offset,
  translate: { kind: "length", px: true, valid: (v) => pair(v, translatePart) },
  rotate: { unit: "deg", valid: (v) => { const match = /^(-?(?:\d+(?:\.\d+)?|\.\d+))deg$/.exec(v); return !!match && Math.abs(Number(match[1])) <= 360; } },
  scale: { kind: "number", valid: (v) => pair(v, scalePart) }, skew: { unit: "deg", valid: (v) => pair(v, skewPart) },
  transformOrigin: { valid: oneOf(...origins) },
  transitionDuration: { unit: "ms", valid: time }, transitionDelay: { unit: "ms", valid: time }, transitionTimingFunction: { valid: validTimingFunction },
  overflowX: { valid: oneOf("visible", "hidden", "auto", "scroll") },
  scrollSnapType: { valid: oneOf("none", "x mandatory", "x proximity") }, scrollSnapAlign: { valid: oneOf("none", "start", "center", "end") }
};
/** Studio の専用パネルが扱う既存プロパティ。これ以外は「その他の指定」で値だけを編集する。 */
export const stylePanelProperties: readonly StyleProperty[] = Object.freeze(Object.keys(specs) as StyleProperty[]);
/** 状態スタイルで使えるプロパティ。 */
export const stateProperties: readonly StateProperty[] = Object.freeze([
  ...Object.keys(cssPropertyNames).filter((name) => name !== "backgroundImage"), "backgroundFilter", "clipShape", "fontSmoothing", "skew"
] as StateProperty[]);
/** モーションプリセットが変更できる状態プロパティ。通常の状態スタイルは標準 CSS 全体を受ける。 */
export const motionStateProperties: readonly StateProperty[] = Object.freeze([
  "color", "backgroundColor", "borderColor", "opacity", "textDecorationLine", "translate", "rotate", "scale", "skew"
] as StateProperty[]);
export const stateNames: readonly StateName[] = ["hover", "focus", "focusWithin", "active", "checked", "open", "disabled"];
export const pseudoNames = ["before", "after"] as const;
export const MAX_WHEN_RULES = 16;
/** 本文の要素の種類。順は GUI の一覧と生成する CSS の順。 */
export const richTextStyleParts: readonly RichTextStylePart[] = Object.freeze(["p", "h2", "h3", "h4", "ul", "ol", "li", "a", "strong", "blockquote", "figure", "figcaption", "img", "nav"]);
/** 本文の要素の見た目を持てる要素（CMS の rich-text の結び付け先と同じ）。 */
export const richTextStyleTags: readonly string[] = Object.freeze(["div", "section", "article"]);
/**
 * 本文の要素では持てない見た目。背景画像は素材の参照になり、背景画像フィルターは通常のノードでは ::before に分けて掛けるが、
 * 本文の要素の規則ではその要素全体（文字・画像を含む）に掛かってしまうため。
 */
export const richTextUnsupportedProperties: readonly string[] = Object.freeze(["backgroundImage", "backgroundFilter"]);
const richTextProperties: readonly string[] = Object.freeze(stylePanelProperties.filter((property) =>
  !richTextUnsupportedProperties.includes(property) && !property.startsWith("animation")));
/** 本文を入れる要素の selector から、その種類の本文の要素を指す selector。:where で詳細度を足さず、本文の要素自身の指定（後に出る）が勝つ。 */
export function richTextPartSelector(container: string, part: RichTextStylePart): string {
  if (part === "li") return `${container}>:where(ul,ol)>:where(li)`;
  if (part === "a" || part === "strong" || part === "img" || part === "figcaption") return `${container} :where(${part})`;
  return `${container}>:where(${part})`;
}
export const appearEffects: readonly AppearEffect[] = ["fade", "fade-up", "fade-down", "fade-left", "fade-right", "zoom"];
/** 遷移の指定。通常の規則には出さず、状態スタイルを持つノードの動きの規則だけに出す。 */
export const motionProperties: readonly StyleProperty[] = ["transitionDuration", "transitionDelay", "transitionTimingFunction"];
/** 構造化 keyframes を参照するノードで保存できる animation longhand。shorthand は受け付けない。 */
export const animationProperties: readonly StyleProperty[] = Object.freeze([
  "animationName", "animationDuration", "animationTimingFunction", "animationDelay", "animationIterationCount",
  "animationDirection", "animationFillMode", "animationTimeline", "animationRange"
]);
export const stylePropertyNames = Object.freeze([...stateProperties]);
const stylePropertySet = new Set<string>(stylePropertyNames);
export const isStyleProperty = (value: unknown): value is StyleProperty => typeof value === "string" && stylePropertySet.has(value);
export const textStyleProperties: readonly TextStyleProperty[] = ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "wordSpacing", "fontVariantEastAsian", "fontStyle", "textDecorationLine"];
/** token を参照できるプロパティの型。参照できなければ undefined。 */
export const styleTokenKind = (property: StyleProperty): TokenKind | undefined => specs[property]?.kind ?? "value";
/** 数値だけの指定を px として扱うプロパティ。 */
export const stylePxNumber = (property: StyleProperty): boolean => !!specs[property]?.px;
function label(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length > 60 || !value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) fail(path, "invalid label");
  return value;
}
function tokenName(name: string, path: string): void {
  identifier(name, path);
  if (!/^[a-z][A-Za-z0-9-]*$/.test(name)) fail(path, "invalid name");
}
const animationPropertySet = new Set<string>(animationProperties);
const animationList = (value: string): string[] => {
  const values = splitOutside(value, "comma");
  return values.length > 0 && values.length <= 8 ? values : [];
};
/** animation-name の安全な論理名。公開 CSS の scope 名への書換えでも共有する。 */
export function parseAnimationNames(value: unknown, path: string): string[] {
  if (typeof value !== "string") fail(path, "animation name must be a string");
  const names = animationList(value);
  if (!names.length) fail(path, "invalid animation name list");
  for (const name of names) if (name !== "none") tokenName(name, path);
  return names;
}
function animationValue(property: StyleProperty, value: string, path: string): void {
  const list = animationList(value);
  if (!list.length) fail(path, "invalid animation value list");
  if (property === "animationName") { parseAnimationNames(value, path); return; }
  if (property === "animationDuration" || property === "animationDelay") {
    const allowNegative = property === "animationDelay";
    if (list.some((entry) => {
      const match = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(ms|s)$/u.exec(entry);
      return !match || !allowNegative && match[1]!.startsWith("-") || Math.abs(Number(match[1]) * (match[2] === "s" ? 1000 : 1)) > 60_000;
    })) fail(path, "animation time is outside its limit");
  }
  if (property === "animationIterationCount" && list.some((entry) => entry !== "infinite" && !/^(?:\d+(?:\.\d+)?|\.\d+)$/u.test(entry) || entry !== "infinite" && Number(entry) > 1000))
    fail(path, "animation iteration count is outside its limit");
  if (property === "animationTimingFunction" && !validTimingFunction(value)) fail(path, "unsupported animation timing function");
  if (property === "animationDirection" && list.some((entry) => !["normal", "reverse", "alternate", "alternate-reverse"].includes(entry))) fail(path, "invalid animation direction");
  if (property === "animationFillMode" && list.some((entry) => !["none", "forwards", "backwards", "both"].includes(entry))) fail(path, "invalid animation fill mode");
  if (property === "animationTimeline" && list.some((entry) => !["auto", "none", "view()"].includes(entry))) fail(path, "unsupported animation timeline");
  if (property === "animationRange" && list.some((entry) => entry !== "normal" && !/^(?:(?:cover|contain|entry|exit|entry-crossing|exit-crossing)(?:\s+(?:100|\d?\d)(?:\.\d+)?%)?)(?:\s+(?:(?:cover|contain|entry|exit|entry-crossing|exit-crossing)(?:\s+(?:100|\d?\d)(?:\.\d+)?%)?))?$/u.test(entry)))
    fail(path, "unsupported animation range");
}
const forbiddenFunctions = new Set(["url", "src", "image", "image-set", "-webkit-image-set", "element", "paint", "attr"]);
const cssLengthLimits: Readonly<Record<string, number>> = Object.freeze({
  px: 10000, rem: 1000, em: 1000, ex: 1000, cap: 1000, ch: 1000, ic: 1000, lh: 1000, rlh: 1000,
  "%": 1000, vw: 1000, vh: 1000, vi: 1000, vb: 1000, vmin: 1000, vmax: 1000,
  svw: 1000, svh: 1000, svi: 1000, svb: 1000, lvw: 1000, lvh: 1000, lvi: 1000, lvb: 1000,
  dvw: 1000, dvh: 1000, dvi: 1000, dvb: 1000, cqw: 1000, cqh: 1000, cqi: 1000, cqb: 1000, cqmin: 1000, cqmax: 1000
});

/** Browser・Worker・CLI で共有する、保存可能な CSS 値の字句境界。文法は保存境界の assertPersistableStyles で検査する。 */
export function assertSafeCssValue(value: string, tokens: Readonly<Record<string, DesignToken>> | undefined, path: string): void {
  if (!value || value.length > 1024 || value !== value.trim() || /[;{}!\\<\u0000-\u001f\u007f]/u.test(value)) fail(path, "unsupported style value");
  let quote = "", depth = 0;
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    if (quote) { if (character === quote) quote = ""; continue; }
    if (character === '"' || character === "'") { quote = character; continue; }
    if (character === ":") fail(path, "unsupported style value");
    // 引用符の外の /* は、出力した CSS のそれ以降を閉じるまでコメントにしてしまう。
    if (character === "/" && value[index + 1] === "*" || character === "*" && value[index + 1] === "/") fail(path, "CSS comments are not allowed");
    if (character === "(") { if (++depth > 32) fail(path, "CSS value is too deeply nested"); }
    else if (character === ")" && --depth < 0) fail(path, "unbalanced CSS value");
  }
  if (quote || depth) fail(path, "unbalanced CSS value");
  for (const match of value.matchAll(/(?<![-\w])(-?[_a-zA-Z][_a-zA-Z0-9-]*)\s*\(/gu)) {
    if (forbiddenFunctions.has(match[1]!.toLowerCase()) || match[1]!.toLowerCase() === "expression") fail(path, "unsupported style value");
  }
  const variables = [...value.matchAll(/var\(\s*(--[a-z][A-Za-z0-9-]*)\s*\)/giu)];
  if ((value.match(/var\s*\(/giu) ?? []).length !== variables.length) fail(path, "CSS variable fallback is not allowed");
  for (const match of variables) if (tokens && !Object.hasOwn(tokens, match[1]!.slice(2))) fail(path, "unknown token");
  // 指数表記（1e5px）も数として上限を当てる。
  for (const match of value.matchAll(/(?<![\w.])(-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(px|rem|em|ex|cap|ch|ic|lh|rlh|%|vw|vh|vi|vb|vmin|vmax|svw|svh|svi|svb|lvw|lvh|lvi|lvb|dvw|dvh|dvi|dvb|cqw|cqh|cqi|cqb|cqmin|cqmax|ms|s)(?![A-Za-z0-9_-])/giu)) {
    const amount = Math.abs(Number(match[1])), unit = match[2]!.toLowerCase();
    const limit = unit === "s" ? 3600 : unit === "ms" ? 3_600_000 : cssLengthLimits[unit];
    if (limit !== undefined && amount > limit) fail(path, "CSS numeric value exceeds its limit");
  }
}

const tokenVariable = (name: string, flags: string) => {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(String.raw`[vV][aA][rR]\(\s*--` + escaped + String.raw`\s*\)`, flags);
};
/** 値の中に token の var(--name) があるか。token の削除・改名の参照検査で、{ token } と同じく参照として数える。 */
export function referencesTokenVariable(value: string, name: string): boolean {
  return tokenVariable(name, "u").test(value);
}
/** 値の中の var(--from) を var(--to) にする。token の改名で使う。 */
export function renameTokenVariables(value: string, from: string, to: string): string {
  return value.replace(tokenVariable(from, "gu"), `var(--${to})`);
}

export function rewriteTokenVariables(value: string): string {
  return value.replace(/var\(\s*--([a-z][A-Za-z0-9-]*)\s*\)/giu, "var(--nw-$1)");
}

export function tokenCssValue(token: DesignToken): string {
  const value = typeof token.value === "number" && token.type === "length" ? `${token.value}px` : String(token.value);
  return rewriteTokenVariables(value);
}
/** CSS family names containing numeric words require a quoted string (e.g. Font Awesome 6 Brands). */
export function fontFamilyCss(value: string): string {
  const families: string[] = [];
  let quote = "", start = 0;
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    if (quote) { if (character === quote) quote = ""; continue; }
    if (character === '"' || character === "'") quote = character;
    else if (character === ",") { families.push(value.slice(start, index)); start = index + 1; }
  }
  families.push(value.slice(start));
  return families.map((family) => {
    const name = family.trim();
    if (/^(?:"[^"]*"|'[^']*')$/u.test(name)) return name;
    return name.split(/\s+/).some((word) => /^-?\d/.test(word)) ? JSON.stringify(name) : name;
  }).join(", ");
}
export function parseTokens(value: unknown, path: string, checkReferences = true): Record<string, DesignToken> {
  const source = record(value, path), result: Record<string, DesignToken> = {};
  if (Object.keys(source).length > 128) fail(path, "too many tokens");
  const tokenNames = Object.fromEntries(Object.keys(source).map((name) => [name, { type: "value", value: "initial" } satisfies DesignToken]));
  for (const [name, raw] of Object.entries(source)) {
    tokenName(name, path);
    const token = record(raw, `${path}.${name}`);
    keys(token, ["type", "value", "label"], `${path}.${name}`);
    const type = token.type;
    if (typeof type !== "string" || !["color", "length", "fontFamily", "number", "value"].includes(type)) fail(path, "unknown token type");
    if (!(typeof token.value === "string" || finite(token.value)) || type === "value" && typeof token.value !== "string") fail(path, "invalid token value");
    const parsed = { type, value: token.value } as DesignToken;
    if (type === "number") { if (!finite(token.value)) fail(`${path}.${name}`, "invalid token value"); }
    else {
      const text = String(token.value);
      assertSafeCssValue(text, checkReferences ? tokenNames : undefined, `${path}.${name}.value`);
      if (type === "color" && text.startsWith("#") && !/^#[\da-f]{3}(?:[\da-f]|[\da-f]{3}|[\da-f]{5})?$/iu.test(text)) fail(`${path}.${name}.value`, "unsupported style value");
    }
    if (token.label !== undefined) parsed.label = label(token.label, `${path}.${name}.label`);
    result[name] = parsed;
  }
  return result;
}
function literal(property: StyleProperty, value: unknown, path: string): string {
  const spec = specs[property];
  if (!(typeof value === "string" || finite(value))) fail(path, "invalid style value");
  const text = typeof value === "number" && spec?.px ? `${value}px` : typeof value === "number" && spec?.unit ? `${value}${spec.unit}` : String(value);
  if (property === "zIndex" && /^-?\d+$/u.test(text) && Math.abs(Number(text)) > 9999) fail(path, "CSS numeric value exceeds its limit");
  assertSafeCssValue(text, undefined, path);
  if (animationPropertySet.has(property)) animationValue(property, text, path);
  // css-tree を遅延読込みする前にも、専用欄で判定できる明白な誤入力は即時に止める。
  if (spec?.kind === "color" && text.startsWith("#") && !/^#[\da-f]{3}(?:[\da-f]|[\da-f]{3}|[\da-f]{5})?$/iu.test(text)) fail(path, "unsupported style value");
  if (spec?.kind === "length" && /^[a-z][\w-]*$/iu.test(text) && !spec.valid(text)) fail(path, "unsupported style value");
  if (property === "transitionTimingFunction" && !validTimingFunction(text)) fail(path, "unsupported timing function");
  if (property === "transitionProperty" && !validTransitionProperty(text)) fail(path, "unsupported transition property list");
  if ((property === "backgroundFilter" || property === "clipShape" || property === "skew") && !spec?.valid(text)) fail(path, "unsupported style value");
  if (property === "fontSmoothing" && !["none", "antialiased", "subpixel-antialiased"].includes(text)) fail(path, "unsupported font smoothing value");
  return text;
}
/** 単一の style 値を通常の style と同じ規則で検証する。 */
export function parseStyleValue(property: StyleProperty, value: unknown, tokens: Record<string, DesignToken>, path: string, valuePath = path): StyleValue {
  if (value !== null && typeof value === "object") {
    if (animationPropertySet.has(property)) fail(valuePath, "animation values cannot use tokens");
    if (property === "transitionProperty") fail(valuePath, "transition properties cannot use tokens");
    const reference = record(value, valuePath);
    keys(reference, ["token"], valuePath);
    if (typeof reference.token !== "string" || !Object.hasOwn(tokens, reference.token)) fail(path, "unknown token");
    const token = tokens[reference.token]!;
    const expected = specs[property]?.kind;
    if (expected && token.type !== expected && token.type !== "value") fail(path, "incompatible token type");
    return { token: reference.token };
  }
  const text = literal(property, value, valuePath);
  assertSafeCssValue(text, tokens, valuePath);
  return value as string | number;
}
/** URL・token・数値は受け付けず、素材参照だけを通す。 */
function backgroundImageLayer(value: unknown, tokens: Record<string, DesignToken>, path: string): BackgroundImageLayer {
  if (typeof value === "string") {
    assertSafeCssValue(value, tokens, path);
    if (!/^(?:repeating-)?(?:linear|radial|conic)-gradient\(/iu.test(value)) fail(path, "background image strings must be gradients");
    return value;
  }
  const source = record(value, path);
  keys(source, ["asset"], path);
  return { asset: parseAssetReference(source.asset, `${path}.asset`) };
}
function backgroundImage(value: unknown, tokens: Record<string, DesignToken>, path: string): BackgroundImageValue | "none" | BackgroundImageLayer[] {
  if (value === "none") return value;
  if (Array.isArray(value)) {
    if (!value.length || value.length > 16) fail(path, "invalid background image layers");
    return value.map((layer, index) => backgroundImageLayer(layer, tokens, `${path}[${index}]`));
  }
  const layer = backgroundImageLayer(value, tokens, path);
  if (typeof layer === "string") fail(path, "a gradient background must be a layer array");
  return layer;
}
function declarations(value: unknown, tokens: Record<string, DesignToken>, path: string, allowed?: readonly string[]): StyleDeclarations {
  const source = record(value, path), result: StyleDeclarations = {};
  for (const [name, raw] of Object.entries(source)) {
    // 背景画像は素材参照だけ。文字スタイル（allowed あり）では受け付けない。
    if (name === "backgroundImage" && !allowed) { result.backgroundImage = backgroundImage(raw, tokens, `${path}.${name}`); continue; }
    if (!isStyleProperty(name) || allowed && !allowed.includes(name)) fail(`${path}.${name}`, "unknown style property");
    if (name.startsWith("animation") && !animationPropertySet.has(name)) fail(`${path}.${name}`, "unsupported animation property");
    const property = name as StyleProperty;
    result[property] = parseStyleValue(property, raw, tokens, path, `${path}.${name}`);
  }
  if (result.transform !== undefined && result.skew !== undefined) fail(path, "transform and skew cannot be combined");
  if (result.clipPath !== undefined && result.clipShape !== undefined) fail(path, "clipPath and clipShape cannot be combined");
  return result;
}
/** ページまたはサイトの一つの scope が持てる構造化 animation 定義の上限。 */
export const KEYFRAME_LIMITS = Object.freeze({ definitions: 64, frames: 64, offsets: 16, declarationsPerFrame: 64, declarations: 512 });
export function parseKeyframes(value: unknown, tokens: Record<string, DesignToken>, path: string, maxDefinitions: number = KEYFRAME_LIMITS.definitions,
  maxDeclarations: number = KEYFRAME_LIMITS.declarations): Keyframes {
  const source = record(value, path), result: Keyframes = {};
  if (Object.keys(source).length > maxDefinitions) fail(path, "too many keyframes");
  let declarationCount = 0;
  for (const [name, raw] of Object.entries(source)) {
    tokenName(name, path);
    const at = `${path}.${name}`, definition = record(raw, at);
    keys(definition, ["frames"], at);
    if (!Array.isArray(definition.frames) || !definition.frames.length || definition.frames.length > KEYFRAME_LIMITS.frames) fail(`${at}.frames`, "invalid keyframe frame count");
    const frames = definition.frames.map((rawFrame, index) => {
      const frameAt = `${at}.frames[${index}]`, frame = record(rawFrame, frameAt);
      keys(frame, ["at", "declarations"], frameAt);
      if (!Array.isArray(frame.at) || !frame.at.length || frame.at.length > KEYFRAME_LIMITS.offsets) fail(`${frameAt}.at`, "invalid keyframe offsets");
      const offsets = frame.at.map((offset, offsetIndex) => {
        if (typeof offset !== "number" || !Number.isFinite(offset) || offset < 0 || offset > 100) fail(`${frameAt}.at[${offsetIndex}]`, "keyframe offset must be between 0 and 100");
        return offset;
      });
      if (new Set(offsets).size !== offsets.length) fail(`${frameAt}.at`, "duplicate keyframe offset");
      const parsed = declarations(frame.declarations, tokens, `${frameAt}.declarations`);
      // keyframes の素材は公開の素材一覧に集めないので、値が無言で落ちる。
      if (parsed.backgroundImage !== undefined) fail(`${frameAt}.declarations.backgroundImage`, "keyframes cannot use background images");
      const count = Object.keys(parsed).length;
      if (count > KEYFRAME_LIMITS.declarationsPerFrame || (declarationCount += count) > maxDeclarations) fail(`${frameAt}.declarations`, "too many keyframe declarations");
      if (Object.keys(parsed).some((property) => animationPropertySet.has(property))) fail(`${frameAt}.declarations`, "animation declarations cannot be nested in keyframes");
      return { at: offsets, declarations: parsed };
    });
    result[name] = { frames };
  }
  return result;
}
function responsive(value: unknown, tokens: Record<string, DesignToken>, path: string, allowed?: readonly string[]): { minWidth: number; declarations: StyleDeclarations }[] {
  if (!Array.isArray(value) || value.length > 12) fail(path, "invalid responsive styles");
  let previous = 0;
  return value.map((raw, index) => {
    const at = `${path}.responsive[${index}]`, entry = record(raw, at);
    keys(entry, ["minWidth", "declarations"], at);
    if (typeof entry.minWidth !== "number" || !Number.isInteger(entry.minWidth) || entry.minWidth < 320 || entry.minWidth > 3840 || entry.minWidth <= previous) fail(at, "minWidth must increase within 320–3840");
    previous = entry.minWidth;
    return { minWidth: entry.minWidth, declarations: declarations(entry.declarations, tokens, `${at}.declarations`, allowed) };
  });
}
/**
 * ノードの状態と、擬似要素を指定しない when では持てない見た目。背景画像フィルターは通常 ::before に分けて掛けるが、
 * 状態・when の規則では要素全体（文字・画像を含む）の filter になり、背景画像はその ::before と食い違い、段ごとの版も選び直せないため。
 */
const conditionalUnsupportedProperties: readonly string[] = Object.freeze(["backgroundImage", "backgroundFilter"]);
function rejectConditionalBackground(values: StyleDeclarations, path: string): void {
  const unsupported = conditionalUnsupportedProperties.find((property) => Object.hasOwn(values, property));
  if (unsupported) fail(`${path}.${unsupported}`, "states and when rules cannot use background images or background filters");
}
function parseStates(value: unknown, tokens: Record<string, DesignToken>, path: string): NonNullable<NodeStyle["states"]> {
  const source = record(value, path), result: NonNullable<NodeStyle["states"]> = {};
  keys(source, stateNames, path);
  for (const name of stateNames) if (source[name] !== undefined) result[name] = declarations(source[name], tokens, `${path}.${name}`) as StateDeclarations;
  return result;
}
function decorativeText(value: unknown, path: string): string {
  if (typeof value !== "string" || [...value].length > 200 || /[\u0000-\u001f\u007f]/u.test(value)) fail(path, "invalid decorative content");
  return value;
}
function parsePseudo(value: unknown, tokens: Record<string, DesignToken>, path: string): NonNullable<NodeStyle["pseudo"]> {
  const source = record(value, path), result: NonNullable<NodeStyle["pseudo"]> = {};
  keys(source, pseudoNames, path);
  for (const name of pseudoNames) {
    if (source[name] === undefined) continue;
    const at = `${path}.${name}`, layer = record(source[name], at);
    keys(layer, ["content", "base", "responsive", "states"], at);
    const parsed: PseudoLayer = { content: decorativeText(layer.content, `${at}.content`) };
    if (layer.base !== undefined) parsed.base = declarations(layer.base, tokens, `${at}.base`);
    if (layer.responsive !== undefined) parsed.responsive = responsive(layer.responsive, tokens, at);
    if (layer.states !== undefined) parsed.states = parseStates(layer.states, tokens, `${at}.states`);
    const sets = [parsed.base, ...(parsed.responsive ?? []).map((entry) => entry.declarations), ...Object.values(parsed.states ?? {})];
    if (sets.some((values) => values?.transform !== undefined) && sets.some((values) => values?.skew !== undefined)) fail(at, "transform and skew cannot be combined on one pseudo layer");
    if (sets.some((values) => values?.clipPath !== undefined) && sets.some((values) => values?.clipShape !== undefined)) fail(at, "clipPath and clipShape cannot be combined on one pseudo layer");
    result[name] = parsed;
  }
  return result;
}
function parseWhen(value: unknown, tokens: Record<string, DesignToken>, path: string): NonNullable<NodeStyle["when"]> {
  if (!Array.isArray(value) || value.length > MAX_WHEN_RULES) fail(path, "invalid conditional styles");
  return value.map((raw, index) => {
    const at = `${path}[${index}]`, source = record(raw, at);
    keys(source, ["media", "node", "state", "attr", "pseudo", "declarations"], at);
    if (source.media !== undefined) {
      if (source.media !== "print" && source.media !== "selection") fail(`${at}.media`, "unsupported conditional media");
      keys(source, source.media === "print" ? ["media", "pseudo", "declarations"] : ["media", "declarations"], at);
      if (source.pseudo !== undefined && !(pseudoNames as readonly unknown[]).includes(source.pseudo)) fail(`${at}.pseudo`, "unsupported pseudo layer");
      const parsed = declarations(source.declarations, tokens, `${at}.declarations`);
      if (source.media === "selection") {
        for (const property of Object.keys(parsed)) if (property !== "color" && property !== "backgroundColor") fail(`${at}.declarations.${property}`, "selection styles support color and backgroundColor only");
      }
      return { media: source.media, ...(source.pseudo === undefined ? {} : { pseudo: source.pseudo as PseudoName }), declarations: parsed };
    }
    const node = identifier(source.node, `${at}.node`);
    if ((source.state === undefined) === (source.attr === undefined)) fail(at, "state and attr are mutually exclusive");
    const condition = source.state !== undefined
      ? (!(stateNames as readonly unknown[]).includes(source.state) ? fail(`${at}.state`, "unsupported state") : { state: source.state as StateName })
      : (() => {
        const attr = record(source.attr, `${at}.attr`);
        keys(attr, ["name", "equals"], `${at}.attr`);
        if (typeof attr.name !== "string" || !/^data-[a-z][a-z0-9-]{0,79}$/u.test(attr.name)) fail(`${at}.attr.name`, "invalid data attribute");
        const equals = attr.equals === undefined ? {} : { equals: decorativeText(attr.equals, `${at}.attr.equals`) };
        return { attr: { name: attr.name as `data-${string}`, ...equals } };
      })();
    if (source.pseudo !== undefined && !(pseudoNames as readonly unknown[]).includes(source.pseudo)) fail(`${at}.pseudo`, "unsupported pseudo layer");
    const parsed = declarations(source.declarations, tokens, `${at}.declarations`);
    // 擬似要素の when は、擬似要素の base と同じくその擬似要素に掛かるので受け付ける。
    if (source.pseudo === undefined) rejectConditionalBackground(parsed, `${at}.declarations`);
    return { node, ...condition, ...(source.pseudo === undefined ? {} : { pseudo: source.pseudo as typeof pseudoNames[number] }), declarations: parsed };
  });
}
function milliseconds(value: unknown, min: number, max: number, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) fail(path, `expected an integer from ${min} to ${max}`);
  return value;
}
function parseAppear(value: unknown, path: string): Appear {
  const source = record(value, path);
  keys(source, ["effect", "trigger", "duration", "delay", "easing"], path);
  if (typeof source.effect !== "string" || !(appearEffects as readonly string[]).includes(source.effect)) fail(`${path}.effect`, "unsupported effect");
  if (source.trigger !== "load" && source.trigger !== "view") fail(`${path}.trigger`, "unsupported trigger");
  const result: Appear = { effect: source.effect as AppearEffect, trigger: source.trigger, duration: milliseconds(source.duration, 100, 3000, `${path}.duration`), delay: milliseconds(source.delay, 0, 3000, `${path}.delay`) };
  if (source.easing !== undefined) {
    if (typeof source.easing !== "string" || !(easings as readonly string[]).includes(source.easing)) fail(`${path}.easing`, "unsupported easing");
    result.easing = source.easing as MotionEasing;
  }
  return result;
}
/** 昇順・重なりなし。maxWidth の無い範囲は最後だけ。 */
function parseHidden(value: unknown, path: string): HiddenRange[] {
  if (!Array.isArray(value) || value.length > 12) fail(path, "invalid hidden ranges");
  let previous = -1, open = false;
  return value.map((raw, index) => {
    const at = `${path}[${index}]`, entry = record(raw, at), min = entry.minWidth;
    keys(entry, ["minWidth", "maxWidth"], at);
    if (open || typeof min !== "number" || !Number.isInteger(min) || !(min === 0 || min >= 320 && min <= 3840) || min <= previous) fail(at, "hidden ranges must increase without overlap");
    if (entry.maxWidth === undefined) { open = true; return { minWidth: min }; }
    const max = entry.maxWidth;
    if (typeof max !== "number" || !Number.isInteger(max) || max <= min || max > 3840) fail(`${at}.maxWidth`, "maxWidth must be greater than minWidth");
    previous = max;
    return { minWidth: min, maxWidth: max };
  });
}
/** extras: 状態・登場・幅別の非表示・文字スタイル。業務ブロックの表示領域では受け付けない。 */
export function parseStyle(value: unknown, tokens: Record<string, DesignToken>, path: string, textStyles: Readonly<Record<string, TextStyle>> = {}, extras = true,
  allowed?: readonly string[]): NodeStyle {
  const source = record(value, path), result: NodeStyle = {};
  keys(source, extras ? ["textStyle", "base", "responsive", "states", "pseudo", "when", "appear", "hidden", "richText"] : ["base", "responsive"], path);
  if (source.textStyle !== undefined) {
    if (typeof source.textStyle !== "string" || !Object.hasOwn(textStyles, source.textStyle)) fail(`${path}.textStyle`, "unknown text style");
    result.textStyle = source.textStyle;
  }
  if (source.base !== undefined) result.base = declarations(source.base, tokens, `${path}.base`, allowed);
  if (source.responsive !== undefined) result.responsive = responsive(source.responsive, tokens, path, allowed);
  if (source.states !== undefined) {
    result.states = parseStates(source.states, tokens, `${path}.states`);
    for (const [state, values] of Object.entries(result.states)) rejectConditionalBackground(values, `${path}.states.${state}`);
  }
  if (source.pseudo !== undefined) result.pseudo = parsePseudo(source.pseudo, tokens, `${path}.pseudo`);
  if (result.pseudo?.before && [result.base, ...(result.responsive ?? []).map((entry) => entry.declarations)].some((values) => values?.backgroundFilter !== undefined))
    fail(`${path}.pseudo.before`, "before is reserved for the background filter");
  if (source.when !== undefined) result.when = parseWhen(source.when, tokens, `${path}.when`);
  if (source.appear !== undefined) result.appear = parseAppear(source.appear, `${path}.appear`);
  if (source.hidden !== undefined) result.hidden = parseHidden(source.hidden, `${path}.hidden`);
  // 登場の animation ショートハンドは、同じ要素の作者の animation を上書きする。
  if (result.appear && [result.base, ...(result.responsive ?? []).map((entry) => entry.declarations), ...Object.values(result.states ?? {}),
    ...(result.when ?? []).filter((entry) => entry.pseudo === undefined).map((entry) => entry.declarations)].some((values) => values?.animationName !== undefined))
    fail(`${path}.appear`, "appear cannot be combined with animationName on the same node");
  const nodeDeclarations = [result.base, ...(result.responsive ?? []).map((entry) => entry.declarations), ...Object.values(result.states ?? {})];
  if (nodeDeclarations.some((values) => values?.transform !== undefined) && nodeDeclarations.some((values) => values?.skew !== undefined))
    fail(path, "transform and skew cannot be combined on one node");
  if (nodeDeclarations.some((values) => values?.clipPath !== undefined) && nodeDeclarations.some((values) => values?.clipShape !== undefined))
    fail(path, "clipPath and clipShape cannot be combined on one node");
  if (source.richText !== undefined) {
    const parts = record(source.richText, `${path}.richText`), richText: Partial<Record<RichTextStylePart, NodeStyle>> = {};
    keys(parts, richTextStyleParts, `${path}.richText`);
    for (const part of richTextStyleParts) {
      if (parts[part] === undefined) continue;
      const at = `${path}.richText.${part}`, style = parseStyle(parts[part], tokens, at, {}, false, richTextProperties);
      for (const [where, values] of [["base", style.base], ...(style.responsive ?? []).map((entry, index) => [`responsive[${index}].declarations`, entry.declarations] as const)] as const) {
        const unsupported = richTextUnsupportedProperties.find((property) => values && Object.hasOwn(values, property));
        if (unsupported) fail(`${at}.${where}.${unsupported}`, "rich text parts cannot use background images or background filters");
      }
      richText[part] = style;
    }
    result.richText = richText;
  }
  return result;
}
/** ページ文書またはサイト共通スタイルの各スコープが持てるテキストスタイルの数。 */
export const MAX_TEXT_STYLES = 64;
/** ページとサイト共通スタイルを合成した、参照解決用の上限。 */
export const MAX_EFFECTIVE_TEXT_STYLES = MAX_TEXT_STYLES * 2;
export function parseTextStyles(value: unknown, tokens: Record<string, DesignToken>, path: string,
  maxStyles = MAX_TEXT_STYLES): Record<string, TextStyle> {
  const source = record(value, path), result: Record<string, TextStyle> = {};
  if (Object.keys(source).length > maxStyles) fail(path, "too many text styles");
  for (const [name, raw] of Object.entries(source)) {
    tokenName(name, path);
    const at = `${path}.${name}`, entry = record(raw, at);
    keys(entry, ["label", "base", "responsive"], at);
    const style: TextStyle = { ...(entry.label === undefined ? {} : { label: label(entry.label, `${at}.label`) }), base: declarations(entry.base, tokens, `${at}.base`, textStyleProperties) as TextStyleDeclarations };
    if (entry.responsive !== undefined) style.responsive = responsive(entry.responsive, tokens, at, textStyleProperties) as NonNullable<TextStyle["responsive"]>;
    result[name] = style;
  }
  return result;
}
export function declarationCss(property: StyleProperty, value: StyleValue): string {
  if (property === "skew") {
    const cssValue = typeof value === "object" ? `var(--nw-${value.token})` : rewriteTokenVariables(literal(property, value, property));
    return `transform:skew(${cssValue.split(" ").join(",")});`;
  }
  if (property === "clipShape") return `clip-path:${clipShapePolygons[String(value)] ?? "none"};`;
  if (property === "fontSmoothing") {
    const cssValue = typeof value === "object" ? `var(--nw-${value.token})` : rewriteTokenVariables(literal(property, value, property));
    return `-webkit-font-smoothing:${cssValue};`;
  }
  const cssName = property === "backgroundFilter" ? "background-filter" : cssPropertyNames[property as keyof typeof cssPropertyNames]
    ?? property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  let cssValue = typeof value === "object" ? `var(--nw-${value.token})` : rewriteTokenVariables(literal(property, value, property));
  if (property === "fontFamily" && typeof value !== "object") cssValue = fontFamilyCss(cssValue);
  if (property === "backdropFilter") return `-webkit-backdrop-filter:${cssValue};${cssName}:${cssValue};`;
  if (property === "textSizeAdjust") return `-webkit-text-size-adjust:${cssValue};${cssName}:${cssValue};`;
  return `${cssName}:${cssValue};`;
}
