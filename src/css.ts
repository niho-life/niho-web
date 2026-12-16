import { resolvePageStyles, type SiteStyles } from "./site-styles.js";
import type { AppearEffect, BlockContracts, DesignToken, NodeStyle, PageDocument, PageNode, PseudoName, StateName, StateProperty, StyleDeclarations, StyleProperty, When } from "./types.js";
import { parsePageDocument } from "./document.js";
import { animationProperties, declarationCss, fontFamilyCss, motionProperties, parseAnimationNames, richTextPartSelector, richTextStyleParts, tokenCssValue } from "./style-values.js";
import { parseResolvedAssets, resolvedAsset, type ResolvedAssetMap } from "./assets.js";
import { identifier, localeCode } from "./validation-utils.js";
import { cssPropertyNames, cssShorthandLonghands } from "./css-property-data.js";
import { rewriteTokenVariables } from "./style-values.js";
import { assertPersistableStyles } from "./persistable-styles.js";

/** 長さを付けて区切るため、異なる ID の組み合わせが同じ scope にならない。 */
export function pageScope(document: Pick<PageDocument, "siteId" | "pageId" | "locale" | "revision">): string {
  return "nw-" + [document.siteId, document.pageId, document.locale, String(document.revision)]
    .map((value) => `${value.length}-${value}`).join("-");
}
/**
 * scope 名の短い別名。文書の CSS の selector・data-nw-owner・scope の根の data-nw-key に使う。
 * scope 名は Site ID と page ID を含み長いので、全ノードの属性と全規則に繰り返すと HTML が大きくなる。
 * 根の data-nw-scope は元の scope 名のまま残し、文書の識別子は parsePageScope で戻せる。
 */
export function pageScopeKey(document: Pick<PageDocument, "siteId" | "pageId" | "locale" | "revision">): string {
  const value = pageScope(document);
  // 53bit の非暗号 hash（cyrb53）。1ページに並ぶ文書は数個なので、衝突は実用上起きない。
  let first = 0xdeadbeef, second = 0x41c6ce57;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 2654435761);
    second = Math.imul(second ^ code, 1597334677);
  }
  first = Math.imul(first ^ (first >>> 16), 2246822507) ^ Math.imul(second ^ (second >>> 13), 3266489909);
  second = Math.imul(second ^ (second >>> 16), 2246822507) ^ Math.imul(first ^ (first >>> 13), 3266489909);
  return "nw" + (4294967296 * (2097151 & second) + (first >>> 0)).toString(36);
}
const nodeClassCache = new WeakMap<readonly PageNode[], { readonly key: string; readonly names: ReadonlyMap<string, string> }>();
// 文字だけの編集など、ノードの並びが変わらない新しい本文では同じ対応表を返し、描画の使い回しを壊さない。
const lastNodeClasses = new Map<string, ReadonlyMap<string, string>>();
const lastNodeClassesLimit = 32;
/**
 * 公開出力でノードを選ぶ class 名（ノード ID → class）。文書の短い別名と本文の出現順から作るので、
 * 入れ子の別文書の class と重ならない。ブラウザは class で規則を振り分けるため、各ノードは自分の規則だけを照合する。
 */
export function nodeClassNames(document: Pick<PageDocument, "siteId" | "pageId" | "locale" | "revision" | "body">): ReadonlyMap<string, string> {
  const key = pageScopeKey(document), cached = nodeClassCache.get(document.body);
  if (cached?.key === key) return cached.names;
  const names = new Map<string, string>();
  const visit = (nodes: readonly PageNode[]) => {
    for (const node of nodes) {
      if (node.type === "text") continue;
      if (!names.has(node.id)) names.set(node.id, `${key}-${names.size.toString(36)}`);
      if (node.type === "element") visit(node.children);
    }
  };
  visit(document.body);
  const previous = lastNodeClasses.get(key);
  const result = previous && previous.size === names.size && [...names].every(([id, name]) => previous.get(id) === name) ? previous : names;
  lastNodeClasses.delete(key);
  if (lastNodeClasses.size >= lastNodeClassesLimit) lastNodeClasses.delete(lastNodeClasses.keys().next().value!);
  lastNodeClasses.set(key, result);
  nodeClassCache.set(document.body, { key, names: result });
  return result;
}
export type PageScopeIdentity = Pick<PageDocument, "siteId" | "pageId" | "locale" | "revision">;
/** 公開DOMの data-nw-scope から、元の文書識別子とrevisionを安全に復元する。 */
export function parsePageScope(value: unknown): PageScopeIdentity | undefined {
  if (typeof value !== "string" || value.length > 500 || !value.startsWith("nw-")) return undefined;
  const parts: string[] = [];
  let offset = 3;
  for (let index = 0; index < 4; index++) {
    const delimiter = value.indexOf("-", offset);
    if (delimiter < 0) return undefined;
    const lengthText = value.slice(offset, delimiter);
    if (!/^(?:0|[1-9][0-9]*)$/u.test(lengthText)) return undefined;
    const length = Number(lengthText), start = delimiter + 1, end = start + length;
    if (!Number.isSafeInteger(length) || end > value.length) return undefined;
    if (index < 3 ? value[end] !== "-" : end !== value.length) return undefined;
    parts.push(value.slice(start, end));
    offset = end + 1;
  }
  try {
    if (!/^[1-9][0-9]*$/u.test(parts[3]!)) return undefined;
    const revision = Number(parts[3]);
    if (!Number.isSafeInteger(revision)) return undefined;
    const identity = {
      siteId: identifier(parts[0], "$scope.siteId"),
      pageId: identifier(parts[1], "$scope.pageId"),
      locale: localeCode(parts[2], "$scope.locale"),
      revision
    };
    return pageScope(identity) === value ? identity : undefined;
  } catch {
    return undefined;
  }
}
// 遷移は状態スタイルを持つノードの動きの規則だけに出す。
const motion = new Set<string>([...motionProperties, "transitionProperty"]);
const animations = new Set<string>(animationProperties);
const isolatedBackgroundProperties = new Set<string>(["backgroundImage", "backgroundSize", "backgroundPosition", "backgroundRepeat", "backgroundFilter"]);
const canvasMotionProperties = new Set<string>([...motionProperties, "transitionProperty"]);
type CanvasValueTier = "base" | `responsive-${number}` | `state-${StateName}` | `pseudo-${PseudoName}-base` | `pseudo-${PseudoName}-responsive-${number}` | `pseudo-${PseudoName}-state-${StateName}` | `when-${number}` | `text-base` | `text-responsive-${number}` | `slot-${string}-base` | `slot-${string}-responsive-${number}` | `rich-${string}-base` | `rich-${string}-responsive-${number}`;
// Document token names start with a lowercase letter; the uppercase namespace cannot collide with them.
const canvasValueName = (nodeId: string, tier: CanvasValueTier, property: string) => `--nw-Node-${nodeId}-${tier}-${property}`;
function canvasCssValue(property: string, value: StyleDeclarations[keyof StyleDeclarations], assets: ResolvedAssetMap): string | undefined {
  if (property === "backgroundImage") {
    return backgroundImageCss(value as StyleDeclarations["backgroundImage"], assets);
  }
  if (value === undefined || typeof value === "object" && !("token" in value)) return undefined;
  const declaration = declarationCss(property as StyleProperty, value);
  const cssName = property === "backgroundFilter" ? "background-filter" : property === "skew" ? "transform" : property === "clipShape" ? "clip-path"
    : property === "fontSmoothing" ? "-webkit-font-smoothing"
    : cssPropertyNames[property as keyof typeof cssPropertyNames] ?? property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  const marker = `${cssName}:`, start = declaration.lastIndexOf(marker);
  return start < 0 ? undefined : declaration.slice(start + marker.length, declaration.indexOf(";", start));
}
function canvasVariableDeclarations(values: StyleDeclarations, assets: ResolvedAssetMap, nodeId: string, tier: CanvasValueTier, mode: "all" | "withoutIsolatedBackground" | "isolatedBackground" = "all"): string {
  return styleDeclarationOrder(values).filter((property) => !canvasMotionProperties.has(property) && !animations.has(property)
    && (mode === "all" || (mode === "isolatedBackground" ? isolatedBackgroundProperties.has(property) : !isolatedBackgroundProperties.has(property))))
    .map((property) => {
      const value = canvasCssValue(property, values[property], assets);
      if (value === undefined) return "";
      const cssName = property === "backgroundFilter" ? "filter" : property === "skew" ? "transform" : property === "clipShape" ? "clip-path"
        : property === "fontSmoothing" ? "-webkit-font-smoothing" : property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
      const valueName = `var(${canvasValueName(nodeId, tier, property)})`;
      return property === "textSizeAdjust" ? `-webkit-text-size-adjust:${valueName};${cssName}:${valueName};` : `${cssName}:${valueName};`;
    }).join("");
}
function putCanvasValues(target: Record<string, string>, values: StyleDeclarations | undefined, assets: ResolvedAssetMap, nodeId: string, tier: CanvasValueTier): void {
  if (!values) return;
  for (const property of Object.keys(values) as (keyof StyleDeclarations)[]) {
    const value = canvasCssValue(property, values[property], assets);
    if (value !== undefined) target[canvasValueName(nodeId, tier, property)] = value;
  }
}
/** 編集キャンバスのノードへ設定する値だけの CSS 変数。公開描画には使わない。 */
export function canvasNodeStyleValues(node: Exclude<PageNode, { type: "text" | "instance" }>, textStyles: PageDocument["textStyles"], assets: ResolvedAssetMap = {}, viewportHeight?: number): Record<string, string> {
  const result: Record<string, string> = {};
  if (node.style?.textStyle) {
    const style = textStyles?.[node.style.textStyle];
    if (style) {
      putCanvasValues(result, style.base, assets, node.id, "text-base");
      for (const responsive of style.responsive ?? []) putCanvasValues(result, responsive.declarations, assets, node.id, `text-responsive-${responsive.minWidth}`);
    }
  }
  if (node.style) {
    const isolatedBackground = [node.style.base, ...(node.style.responsive ?? []).map((entry) => entry.declarations)].some((values) => values?.backgroundFilter !== undefined);
    const base = isolatedBackground && node.style.base?.position === "static" ? { ...node.style.base, position: "relative" } : node.style.base;
    putCanvasValues(result, base, assets, node.id, "base");
    for (const responsive of node.style.responsive ?? []) {
      const declarations = isolatedBackground && responsive.declarations.position === "static" ? { ...responsive.declarations, position: "relative" } : responsive.declarations;
      putCanvasValues(result, declarations, assets, node.id, `responsive-${responsive.minWidth}`);
    }
    for (const state of ["hover", "focus", "focusWithin", "active", "checked", "open", "disabled"] as const) putCanvasValues(result, node.style.states?.[state], assets, node.id, `state-${state}`);
    for (const pseudo of ["before", "after"] as const) {
      const layer = node.style.pseudo?.[pseudo];
      if (!layer) continue;
      putCanvasValues(result, layer.base, assets, node.id, `pseudo-${pseudo}-base`);
      for (const entry of layer.responsive ?? []) putCanvasValues(result, entry.declarations, assets, node.id, `pseudo-${pseudo}-responsive-${entry.minWidth}`);
      for (const state of ["hover", "focus", "focusWithin", "active", "checked", "open", "disabled"] as const) putCanvasValues(result, layer.states?.[state], assets, node.id, `pseudo-${pseudo}-state-${state}`);
    }
    node.style.when?.forEach((entry, index) => putCanvasValues(result, entry.declarations, assets, node.id, `when-${index}`));
    if (node.style.appear) {
      result[canvasValueName(node.id, "base", "appearDuration")] = `${node.style.appear.duration}ms`;
      result[canvasValueName(node.id, "base", "appearDelay")] = `${node.style.appear.delay}ms`;
      result[canvasValueName(node.id, "base", "appearEasing")] = node.style.appear.easing ?? "ease";
    }
  }
  if (node.type === "component") for (const [slot, style] of Object.entries(node.slots ?? {})) {
    putCanvasValues(result, style.base, assets, node.id, `slot-${slot}-base`);
    for (const responsive of style.responsive ?? []) putCanvasValues(result, responsive.declarations, assets, node.id, `slot-${slot}-responsive-${responsive.minWidth}`);
  }
  if (node.type === "element") for (const part of richTextStyleParts) {
    const style = node.style?.richText?.[part];
    if (!style) continue;
    putCanvasValues(result, style.base, assets, node.id, `rich-${part}-base`);
    for (const responsive of style.responsive ?? []) putCanvasValues(result, responsive.declarations, assets, node.id, `rich-${part}-responsive-${responsive.minWidth}`);
  }
  if (viewportHeight) for (const [name, value] of Object.entries(result)) result[name] = resolveViewportHeightUnits(value, viewportHeight);
  return result;
}
/** 編集キャンバスの scope に設定する文書 token の CSS 変数。 */
export function canvasTokenStyleValues(tokens: Record<string, DesignToken>, viewportHeight?: number): Record<string, string> {
  const result = Object.fromEntries(Object.entries(tokens).map(([name, token]) => [
    `--nw-${name}`, token.type === "fontFamily" ? fontFamilyCss(tokenCssValue(token)) : tokenCssValue(token)
  ]));
  if (viewportHeight) for (const [name, value] of Object.entries(result)) result[name] = resolveViewportHeightUnits(value, viewportHeight);
  return result;
}
const contains = (shorthand: string, longhand: string, seen = new Set<string>()): boolean => {
  if (seen.has(shorthand)) return false;
  seen.add(shorthand);
  return (cssShorthandLonghands[shorthand as keyof typeof cssShorthandLonghands] ?? []).some((child) => child === longhand || contains(child, longhand, seen));
};
/** background-image を替える宣言（backgroundImage と、それを含むショートハンド）。 */
const backgroundImageSetters = new Set<string>(["backgroundImage", ...Object.keys(cssShorthandLonghands).filter((shorthand) => contains(shorthand, "backgroundImage"))]);
/** @internal Keep normalization verification in the same shorthand order as the renderer. */
export function styleDeclarationOrder(values: StyleDeclarations): (StyleProperty | "backgroundImage")[] {
  const properties = (Object.keys(values) as (StyleProperty | "backgroundImage")[]).sort();
  const remaining = new Set(properties), ordered: (StyleProperty | "backgroundImage")[] = [];
  while (remaining.size) {
    const next = [...remaining].sort().find((candidate) => ![...remaining].some((other) => other !== candidate && contains(other, candidate)))!;
    ordered.push(next);
    remaining.delete(next);
  }
  return ordered;
}
/**
 * 背景画像の版を選ぶ画面の幅の段（min〜max の CSS px）。最後の段は max を超えても同じ。
 * 背景画像の要素の幅は分からないので、画面の幅を上限として見込む。
 */
export const BACKGROUND_IMAGE_BANDS = Object.freeze([{ min: 0, max: 480 }, { min: 481, max: 840 }, { min: 841, max: 1280 }, { min: 1281, max: 1920 }] as const);
/**
 * 幅 cssWidth に描く背景画像の、画素密度 1・2 ごとの版（重なる版は低い密度に寄せる）。
 * 背景は 3 倍の密度の差がほとんど見えず、読む量だけが増えるので、3 倍の画面も 2 倍の版を使う。
 */
export function backgroundImageCandidates(variants: readonly { width: number; src: string }[], cssWidth: number): { src: string; density: number }[] {
  const result: { src: string; density: number }[] = [];
  for (const density of [1, 2]) {
    const variant = variants.find(({ width }) => width >= cssWidth * density) ?? variants.at(-1)!;
    if (!result.some(({ src }) => src === variant.src)) result.push({ src: variant.src, density });
  }
  return result;
}
const imageSet = (variants: readonly { width: number; src: string }[], cssWidth: number) =>
  `image-set(${backgroundImageCandidates(variants, cssWidth).map(({ src, density }) => `url("${src}") ${density}x`).join(",")})`;
const bandFor = (minWidth: number) => [...BACKGROUND_IMAGE_BANDS].reverse().find(({ min }) => min <= minWidth)!;
function backgroundImageCss(reference: StyleDeclarations["backgroundImage"], assets: ResolvedAssetMap, cssWidth?: number): string | undefined {
  if (reference === undefined) return undefined;
  if (reference === "none") return "none";
  const array = Array.isArray(reference), layers = array ? reference : [reference];
  const resolved = layers.map((layer) => {
    if (typeof layer === "string") return rewriteTokenVariables(layer);
    const asset = resolvedAsset(assets, layer.asset);
    if (!asset) return array ? "none" : undefined;
    return cssWidth !== undefined && asset.variants?.length ? imageSet(asset.variants, cssWidth) : `url("${asset.src}")`;
  });
  return resolved.some((layer) => layer === undefined) ? undefined : resolved.join(",");
}
/**
 * その段の規則の背景画像に版があれば、より広い画面の段で版を選び直す宣言（[段の最小の幅, 宣言]）。
 * 次に背景画像を替える段（until。background のショートハンドを含む）からは出さないので、規則の並び順によらず作者の指定が勝つ。
 */
function backgroundBands(values: StyleDeclarations | undefined, assets: ResolvedAssetMap, minWidth: number, until: number): [number, string][] {
  const reference = values?.backgroundImage;
  if (!reference || reference === "none") return [];
  const first = backgroundImageCss(reference, assets, bandFor(minWidth).max), fallback = backgroundImageCss(reference, assets);
  if (!first || first === fallback) return [];
  let previous = first;
  return BACKGROUND_IMAGE_BANDS.filter(({ min }) => min > minWidth && min < until).flatMap(({ min, max }): [number, string][] => {
    const current = backgroundImageCss(reference, assets, max);
    if (!current) return [];
    if (current === previous) return []; // 小さい画像は広い段でも同じ版
    previous = current;
    return [[min, `background-image:${current};`]];
  });
}
function declarations(values: StyleDeclarations, assets: ResolvedAssetMap, mode: "all" | "withoutIsolatedBackground" | "isolatedBackground" = "all", minWidth?: number): string {
  return styleDeclarationOrder(values).filter((property) => !motion.has(property) && !animations.has(property)
    && (mode === "all" || (mode === "isolatedBackground" ? isolatedBackgroundProperties.has(property) : !isolatedBackgroundProperties.has(property))))
    .map((property) => {
      if (property === "backgroundFilter") return `filter:${declarationCss(property, values[property]!).slice("background-filter:".length)}`;
      if (property !== "backgroundImage") return declarationCss(property, values[property]!);
      // src は parseResolvedAssets で引用符・空白・<> を拒否済み。解決できない宣言だけ省く。
      const fallback = backgroundImageCss(values.backgroundImage, assets);
      if (!fallback) return "";
      // 版があれば、この段の画面の幅に合う版を image-set で選ぶ（url は image-set を読めないブラウザ向け）。
      const responsive = minWidth === undefined ? fallback : backgroundImageCss(values.backgroundImage, assets, bandFor(minWidth).max) ?? fallback;
      return responsive === fallback ? `background-image:${fallback};` : `background-image:${fallback};background-image:${responsive};`;
    }).join("");
}
const reduced = "@media (prefers-reduced-motion:no-preference)";
const scopedAnimationName = (scope: string, name: string) => `nw-${scope}-${name}`;
function animationDeclarations(values: StyleDeclarations | undefined, scope: string): string {
  if (!values) return "";
  return styleDeclarationOrder(values).filter((property): property is StyleProperty => property !== "backgroundImage" && animations.has(property)).map((property) => {
    const value = values[property];
    if (value === undefined) return "";
    if (property !== "animationName") return declarationCss(property, value);
    const names = parseAnimationNames(value, "$.animationName").map((name) => name === "none" ? name : scopedAnimationName(scope, name));
    return `animation-name:${names.join(",")};`;
  }).join("");
}
const transitionNames: readonly [StateProperty, string][] = [["color", "color"], ["backgroundColor", "background-color"], ["borderColor", "border-color"], ["opacity", "opacity"],
  ["translate", "translate"], ["rotate", "rotate"], ["scale", "scale"], ["transform", "transform"], ["skew", "transform"], ["visibility", "visibility"], ["textDecorationLine", "text-decoration-color"]];
function transitionPropertyName(property: string): string | undefined {
  if (property === "backgroundImage" || property.startsWith("animation") || motion.has(property)) return undefined;
  if (property === "skew") return "transform";
  if (property === "textDecorationLine") return "text-decoration-color";
  if (property === "backgroundFilter") return "filter";
  if (property === "clipShape") return "clip-path";
  if (property === "fontSmoothing") return "-webkit-font-smoothing";
  return cssPropertyNames[property as keyof typeof cssPropertyNames] ?? property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}
/** @internal The emitted transition-property list follows state and conditional rules. */
export function stateTransitionProperties(style: NodeStyle | undefined, pseudo?: "before" | "after"): string[] {
  const stateRules = pseudo ? style?.pseudo?.[pseudo]?.states : style?.states;
  const used = new Set([
    ...Object.values(stateRules ?? {}).flatMap((values) => Object.keys(values)),
    ...(style?.when ?? []).filter((entry) => "node" in entry && entry.pseudo === pseudo).flatMap((entry) => Object.keys(entry.declarations))
  ]);
  if (!used.size) return [];
  const explicit = pseudo ? style?.pseudo?.[pseudo]?.base?.transitionProperty : style?.base?.transitionProperty;
  if (typeof explicit === "string") return explicit.split(",").map((property) => property.trim()).filter(Boolean);
  const known = new Set(transitionNames.filter(([property]) => used.has(property)).map(([, css]) => css));
  const extra = [...new Set([...used].map(transitionPropertyName).filter((name): name is string => !!name && !known.has(name)))].sort();
  return [...known, ...extra];
}
// 動き始めの姿だけを持つ。終わりは要素の通常の見た目なので、動かない環境では内容がそのまま見える。
const keyframes: Record<AppearEffect, string> = { fade: "opacity:0", "fade-up": "opacity:0;translate:0 24px", "fade-down": "opacity:0;translate:0 -24px",
  "fade-left": "opacity:0;translate:24px 0", "fade-right": "opacity:0;translate:-24px 0", zoom: "opacity:0;scale:.92" };
const stateSuffix = (state: StateName) => state === "focus" ? ":focus-visible" : state === "focusWithin" ? ":focus-within"
  : state === "open" ? "[open]" : `:${state}`;
const stateRule = (selector: string, state: StateName, body: string, pseudo = "") => {
  const rule = `${selector}${stateSuffix(state)}${pseudo}{${body}}`;
  return state === "hover" ? `@media (hover:hover){${rule}}` : rule;
};
const cssString = (value: string) => JSON.stringify(value).replaceAll("<", "\\3c ").replaceAll(">", "\\3e ")
  .replaceAll(" ", "\\2028 ").replaceAll(" ", "\\2029 ");
/** @internal エディターのキャンバス用。forceState は選択中の要素へ状態の見た目を擬似クラスなしで重ね、paused は動きを止める。 */
export type CanvasCssOptions = { forceState?: { nodeId: string; state: StateName } | undefined; motion?: "paused" | "play" | undefined; /** @internal Keep dynamic declarations out of the editor's style sheet. */ inlineStyleValues?: boolean | undefined;
  /** @internal ノードの選び方。キャンバス（inlineStyleValues）は属性、公開出力は class が既定。 */
  nodeSelector?: "attribute" | "class" | undefined };
/** @internal True when an immutable value-only edit leaves the editor stylesheet structure unchanged. */
export function sameCanvasCssShape(previous: PageDocument, next: PageDocument): boolean {
  if (previous === next) return true;
  if (pageScope(previous) !== pageScope(next)) return false;
  const sameKeys = (left: object | undefined, right: object | undefined): boolean => {
    if (left === right) return true;
    if (!left || !right) return false;
    const leftKeys = Object.keys(left).sort(), rightKeys = Object.keys(right).sort();
    return leftKeys.length === rightKeys.length && leftKeys.every((key, index) => key === rightKeys[index]);
  };
  // 背景画像と animation longhand はキャンバスの inline CSS 変数にせず stylesheet 本文へ出すため、値の変更でも再生成する。
  const sameDeclarations = (left: StyleDeclarations | undefined, right: StyleDeclarations | undefined): boolean =>
    sameKeys(left, right) && left?.backgroundImage === right?.backgroundImage
      && animationProperties.every((property) => left?.[property] === right?.[property]);
  const sameStyle = (left: NodeStyle | undefined, right: NodeStyle | undefined): boolean => {
    if (left === right) return true;
    if (!left || !right || left.textStyle !== right.textStyle || left.appear !== right.appear || left.hidden !== right.hidden ||
      !sameDeclarations(left.base, right.base)) return false;
    const leftResponsive = left.responsive ?? [], rightResponsive = right.responsive ?? [];
    if (leftResponsive.length !== rightResponsive.length || leftResponsive.some((entry, index) => {
      const candidate = rightResponsive[index];
      return !candidate || entry.minWidth !== candidate.minWidth || !sameDeclarations(entry.declarations, candidate.declarations);
    })) return false;
    for (const state of ["hover", "focus", "focusWithin", "active", "checked", "open", "disabled"] as const) {
      if (!sameDeclarations(left.states?.[state], right.states?.[state])) return false;
    }
    const leftPseudo = left.pseudo ?? {}, rightPseudo = right.pseudo ?? {};
    if (!sameKeys(leftPseudo, rightPseudo)) return false;
    for (const pseudo of ["before", "after"] as const) {
      const a = leftPseudo[pseudo], b = rightPseudo[pseudo];
      if (!a && !b) continue;
      if (!a || !b || a.content !== b.content || !sameDeclarations(a.base, b.base)) return false;
      const ar = a.responsive ?? [], br = b.responsive ?? [];
      if (ar.length !== br.length || ar.some((entry, index) => entry.minWidth !== br[index]?.minWidth || !sameDeclarations(entry.declarations, br[index]?.declarations))) return false;
      for (const state of ["hover", "focus", "focusWithin", "active", "checked", "open", "disabled"] as const) if (!sameDeclarations(a.states?.[state], b.states?.[state])) return false;
    }
    const leftWhen = left.when ?? [], rightWhen = right.when ?? [];
    if (leftWhen.length !== rightWhen.length || leftWhen.some((entry, index) => {
      const candidate = rightWhen[index];
      if ("media" in entry) return !candidate || JSON.stringify(entry) !== JSON.stringify(candidate);
      if (!candidate || "media" in candidate) return true;
      return !candidate || entry.node !== candidate.node || entry.state !== candidate.state || entry.pseudo !== candidate.pseudo
        || entry.attr?.name !== candidate.attr?.name || entry.attr?.equals !== candidate.attr?.equals || !sameDeclarations(entry.declarations, candidate.declarations);
    })) return false;
    const leftRich = left.richText ?? {}, rightRich = right.richText ?? {};
    if (!sameKeys(leftRich, rightRich) || richTextStyleParts.some((part) => !sameStyle(leftRich[part], rightRich[part]))) return false;
    return true;
  };
  const sameNodes = (left: readonly PageNode[], right: readonly PageNode[]): boolean => {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      const previousNode = left[index]!, nextNode = right[index]!;
      if (previousNode === nextNode) continue;
      if (previousNode.type === "text") {
        if (nextNode.type !== "text") return false;
        continue;
      }
      if (nextNode.type === "text" || previousNode.type !== nextNode.type || previousNode.id !== nextNode.id || !sameStyle(previousNode.style, nextNode.style)) return false;
      if (previousNode.type === "element" && nextNode.type === "element") {
        // 埋め込みの有無で、埋め込みの箱の既定の規則（cssForDocument）が増減する。
        const contentsDetails = (node: typeof previousNode) => node.tag === "details" && node.style?.base?.display === "contents";
        if (previousNode.tag !== nextNode.tag || !previousNode.embed !== !nextNode.embed || contentsDetails(previousNode) !== contentsDetails(nextNode)
          || !sameNodes(previousNode.children, nextNode.children)) return false;
      } else if (previousNode.type === "component" && nextNode.type === "component") {
        const leftSlots = previousNode.slots ?? {}, rightSlots = nextNode.slots ?? {};
        if (!sameKeys(leftSlots, rightSlots) || Object.keys(leftSlots).some((slot) => !sameStyle(leftSlots[slot], rightSlots[slot]))) return false;
      }
    }
    return true;
  };
  if (JSON.stringify(previous.keyframes ?? {}) !== JSON.stringify(next.keyframes ?? {})) return false;
  const leftTextStyles = previous.textStyles ?? {}, rightTextStyles = next.textStyles ?? {};
  return sameNodes(previous.body, next.body) && sameKeys(leftTextStyles, rightTextStyles) &&
    Object.keys(leftTextStyles).every((name) => sameStyle(leftTextStyles[name], rightTextStyles[name]));
}
/** @internal 文書の CSS の後に置く、キャンバスだけの規則。 */
export function canvasCss(document: PageDocument, options: CanvasCssOptions, assets: ResolvedAssetMap = {}): string {
  const rules: string[] = [], scope = pageScopeKey(document), forced = options.forceState;
  if (forced) {
    const visit = (nodes: PageNode[]): NodeStyle | undefined => { for (const node of nodes) { if (node.type === "text") continue; if (node.id === forced.nodeId) return node.style; if (node.type === "element") { const found = visit(node.children); if (found) return found; } } return undefined; };
    const style = visit(document.body), values = style?.states?.[forced.state];
    if (values && Object.keys(values).length) rules.push(`[data-nw-key="${scope}"] [data-nw-owner="${scope}"][data-nw-node="${forced.nodeId}"][data-nw-node="${forced.nodeId}"]{${options.inlineStyleValues ? canvasVariableDeclarations(values, assets, forced.nodeId, `state-${forced.state}`) : declarations(values, assets)}}`);
    for (const pseudo of ["before", "after"] as const) {
      const pseudoValues = style?.pseudo?.[pseudo]?.states?.[forced.state];
      if (pseudoValues && Object.keys(pseudoValues).length) rules.push(`[data-nw-key="${scope}"] [data-nw-owner="${scope}"][data-nw-node="${forced.nodeId}"][data-nw-node="${forced.nodeId}"]::${pseudo}{${options.inlineStyleValues ? canvasVariableDeclarations(pseudoValues, assets, forced.nodeId, `pseudo-${pseudo}-state-${forced.state}`) : declarations(pseudoValues, assets)}}`);
    }
  }
  if (options.motion === "paused") rules.push(`[data-nw-key="${scope}"],[data-nw-key="${scope}"] *{animation:none!important;transition:none!important}`);
  return rules.join("\n");
}
/**
 * @internal エディターのキャンバス用。キャンバスの iframe の高さは表示倍率で変わる（作業領域÷倍率）ため、
 * `vh`／`dvh`／`svh`／`lvh` を基準の viewport 高さ（倍率 100% のときの高さ）の px に置き換え、倍率でレイアウトが変わらないようにする。
 * 公開の描画には使わない。数の直前が識別子の文字のときは置き換えない（scope 名などを壊さない）。
 */
export function resolveViewportHeightUnits(css: string, viewportHeight: number): string {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return css;
  return css.replace(/(?<![\w.-])(-?(?:\d+(?:\.\d+)?|\.\d+))(?:dvh|svh|lvh|vh)\b/g, (_match, value: string) => `${Number((Number(value) * viewportHeight / 100).toFixed(3))}px`);
}
function hasEmbed(nodes: readonly PageNode[]): boolean {
  return nodes.some((node) => node.type === "element" && (!!node.embed || hasEmbed(node.children)));
}
/** @internal 検証済み文書と素材マップだけで利用。公開 API は必ず再検証する。 */
export function cssForDocument(document: PageDocument, assets: ResolvedAssetMap = {}, options: CanvasCssOptions = {}): string {
  // 根は data-nw-key、ノードは data-nw-owner の短い別名で選ぶ。詳細度は従来の scope 名と同じ。
  const key = pageScopeKey(document), scope = `[data-nw-key="${key}"]`;
  const rules: string[] = [];
  const tokens = options.inlineStyleValues ? "" : Object.entries(document.tokens).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([name, token]) => `--nw-${name}:${token.type === "fontFamily" ? fontFamilyCss(tokenCssValue(token)) : tokenCssValue(token)};`).join("");
  // box sizing の規則も文書の外には出さない。
  const owner = `[data-nw-owner="${key}"]`;
  // 公開出力はノードを class で選ぶ（詳細度は属性3つと同じ 0,3,0）。キャンバスは選択・編集の境界に owner 属性を使う。
  const classes = (options.nodeSelector ?? (options.inlineStyleValues ? "attribute" : "class")) === "class" ? nodeClassNames(document) : undefined;
  const select = (nodeId: string) => {
    const name = classes?.get(nodeId);
    return name ? `${scope} .${name}.${name}` : `${scope} ${owner}[data-nw-node="${nodeId}"]`;
  };
  rules.push(`${scope}{box-sizing:border-box;${tokens}}`, classes ? `${scope} [data-nw-node][data-nw-node]{box-sizing:border-box;}` : `${scope} ${owner}[data-nw-node]{box-sizing:border-box;}`);
  // 埋め込みの箱は、高さの指定が無ければ外枠の高さいっぱいに広げ、中の iframe を flex で伸ばす。
  // :where で詳細度を 0 にし、節点に書いた display・高さが常に勝つ。
  if (hasEmbed(document.body)) rules.push(`${scope} :where([data-nw-embed]){display:flex;flex-direction:column;height:100%}`);
  // 文字スタイルはノード規則より前に出す。selector の詳細度が同じなので、後に出るノード個別の指定が全幅で勝つ。
  const users = new Map<string, { selector: string; nodeId: string }[]>();
  (function collect(nodes: PageNode[]): void {
    for (const node of nodes) {
      if (node.type === "text") continue;
      if (node.style?.textStyle) {
        let selectors = users.get(node.style.textStyle);
        if (!selectors) { selectors = []; users.set(node.style.textStyle, selectors); }
        selectors.push({ selector: select(node.id), nodeId: node.id });
      }
      if (node.type === "element") collect(node.children);
    }
  })(document.body);
  for (const [name, style] of Object.entries(document.textStyles ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const styleUsers = users.get(name);
    if (!styleUsers?.length) continue;
    if (options.inlineStyleValues) {
      for (const { selector, nodeId } of styleUsers) {
        const base = canvasVariableDeclarations(style.base, assets, nodeId, "text-base");
        if (base) rules.push(`${selector}{${base}}`);
        for (const responsive of style.responsive ?? []) {
          const body = canvasVariableDeclarations(responsive.declarations, assets, nodeId, `text-responsive-${responsive.minWidth}`);
          if (body) rules.push(`@media (min-width:${responsive.minWidth}px){${selector}{${body}}}`);
        }
      }
    } else {
      const selector = styleUsers.map(({ selector }) => selector).join(",");
      if (Object.keys(style.base).length) rules.push(`${selector}{${declarations(style.base, assets)}}`);
      for (const responsive of style.responsive ?? []) {
        if (Object.keys(responsive.declarations).length) rules.push(`@media (min-width:${responsive.minWidth}px){${selector}{${declarations(responsive.declarations, assets)}}}`);
      }
    }
  }
  // 公開出力は、ノード規則を段（基本 → 幅の昇順）ごとにまとめ、各段の中で宣言が同じ規則の selector を束ねる。
  // 同じ要素に当たる規則の前後（基本 → 幅別）と文字スタイルとの前後は変わらない。キャンバスはノードごとの順のまま。
  const tiered = !options.inlineStyleValues;
  const baseTier: [string, string][] = [], widthTiers = new Map<number, [string, string][]>();
  const pushBase = (selector: string, body: string) => { if (tiered) baseTier.push([selector, body]); else rules.push(`${selector}{${body}}`); };
  const pushWidth = (minWidth: number, selector: string, body: string) => {
    if (!tiered) { rules.push(`@media (min-width:${minWidth}px){${selector}{${body}}}`); return; }
    let tier = widthTiers.get(minWidth);
    if (!tier) widthTiers.set(minWidth, tier = []);
    tier.push([selector, body]);
  };
  function visit(nodes: PageNode[]): void {
    for (const node of nodes) {
      if (node.type === "text") continue;
      const selector = select(node.id);
      // The UA content wrapper is a flex item in modern details; fill the authored box.
      if (node.type === "element" && node.tag === "details") pushBase(`${selector}::details-content`, "width:100%;min-width:0;");
      // display:contents の details は、中身の箱も contents にして親の配置に並べる。閉じているときの中身はここで隠す
      // （中身の箱が contents だと、ブラウザの既定では隠れない）。
      if (node.type === "element" && node.tag === "details" && node.style?.base?.display === "contents") {
        pushBase(`${selector}::details-content`, "display:contents;");
        pushBase(`${selector}:not([open])>:not(summary)`, "display:none!important;");
      }
      const isolatedBackground = [node.style?.base, ...(node.style?.responsive ?? []).map((entry) => entry.declarations)]
        .some((values) => values?.backgroundFilter !== undefined);
      const boxDeclarations = (values: StyleDeclarations, tier: CanvasValueTier) => {
        const adjusted = isolatedBackground && values.position === "static" ? { ...values, position: "relative" } : values;
        return options.inlineStyleValues ? canvasVariableDeclarations(adjusted, assets, node.id, tier, isolatedBackground ? "withoutIsolatedBackground" : "all")
          : declarations(adjusted, assets, isolatedBackground ? "withoutIsolatedBackground" : "all", tier === "base" ? 0 : Number(String(tier).slice("responsive-".length)));
      };
      // 遷移だけの指定は動きの規則に出すので、空の規則を残さない（旧文書の空の規則はそのまま）。
      const motionOnly = (values: StyleDeclarations) => Object.keys(values).some((property) => motion.has(property) || animations.has(property)) && !declarations(values, assets);
      if (node.style?.base && !motionOnly(node.style.base)) pushBase(selector, `${isolatedBackground ? `isolation:isolate;${node.style?.base?.position ? "" : "position:relative;"}` : ""}${boxDeclarations(node.style.base, "base")}`);
      else if (isolatedBackground) pushBase(selector, "isolation:isolate;position:relative;");
      for (const responsive of node.style?.responsive ?? []) {
        if (!motionOnly(responsive.declarations)) pushWidth(responsive.minWidth, selector, boxDeclarations(responsive.declarations, `responsive-${responsive.minWidth}`));
      }
      if (isolatedBackground) {
        const base = options.inlineStyleValues ? canvasVariableDeclarations(node.style?.base ?? {}, assets, node.id, "base", "isolatedBackground") : declarations(node.style?.base ?? {}, assets, "isolatedBackground", 0);
        pushBase(`${selector}::before`, `content:"";position:absolute;inset:0;width:100%;height:100%;border-radius:inherit;pointer-events:none;z-index:-1;${base}`);
        for (const responsive of node.style?.responsive ?? []) {
          const body = options.inlineStyleValues ? canvasVariableDeclarations(responsive.declarations, assets, node.id, `responsive-${responsive.minWidth}`, "isolatedBackground") : declarations(responsive.declarations, assets, "isolatedBackground", responsive.minWidth);
          if (body) pushWidth(responsive.minWidth, `${selector}::before`, body);
        }
      }
      for (const pseudo of ["before", "after"] as const) {
        const layer = node.style?.pseudo?.[pseudo];
        if (!layer) continue;
        const base = options.inlineStyleValues ? canvasVariableDeclarations(layer.base ?? {}, assets, node.id, `pseudo-${pseudo}-base`) : declarations(layer.base ?? {}, assets);
        pushBase(`${selector}::${pseudo}`, `content:${cssString(layer.content)};${base}`);
        for (const entry of layer.responsive ?? []) {
          const body = options.inlineStyleValues ? canvasVariableDeclarations(entry.declarations, assets, node.id, `pseudo-${pseudo}-responsive-${entry.minWidth}`) : declarations(entry.declarations, assets, "all", entry.minWidth);
          if (body) pushWidth(entry.minWidth, `${selector}::${pseudo}`, body);
        }
        for (const state of ["hover", "focus", "focusWithin", "active", "checked", "open", "disabled"] as const) {
          const values = layer.states?.[state];
          if (values && Object.keys(values).length) rules.push(stateRule(selector, state, options.inlineStyleValues
            ? canvasVariableDeclarations(values, assets, node.id, `pseudo-${pseudo}-state-${state}`) : declarations(values, assets), `::${pseudo}`));
          const property = typeof values?.transitionProperty === "string" ? values.transitionProperty : "";
          const timing = motionProperties.filter((name) => values?.[name] !== undefined).map((name) => options.inlineStyleValues
            ? `${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:var(${canvasValueName(node.id, `pseudo-${pseudo}-state-${state}`, name)});`
            : declarationCss(name, values![name]!)).join("");
          if (property || timing) {
            const media = state === "hover" ? "(prefers-reduced-motion:no-preference) and (hover:hover)" : "(prefers-reduced-motion:no-preference)";
            rules.push(`@media ${media}{${selector}${stateSuffix(state)}::${pseudo}{${property ? `transition-property:${property};` : ""}${timing}}}`);
          }
        }
        const properties = stateTransitionProperties(node.style, pseudo).join(",");
        const timing = (values: StyleDeclarations | undefined, tier: CanvasValueTier, includeProperty = true) => {
          const property = typeof values?.transitionProperty === "string" ? values.transitionProperty : "";
          const propertyRule = includeProperty && property ? options.inlineStyleValues ? `transition-property:var(${canvasValueName(node.id, tier, "transitionProperty")});` : `transition-property:${property};` : "";
          const timingRules = motionProperties.filter((name) => values?.[name] !== undefined).map((name) => options.inlineStyleValues
            ? `${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:var(${canvasValueName(node.id, tier, name)});`
            : declarationCss(name, values![name]!)).join("");
          return `${propertyRule}${timingRules}`;
        };
        const baseTiming = timing(layer.base, `pseudo-${pseudo}-base`, false), widthTiming = (layer.responsive ?? []).map((entry) => [entry.minWidth, timing(entry.declarations, `pseudo-${pseudo}-responsive-${entry.minWidth}`)] as const).filter(([, body]) => body);
        if (properties && (baseTiming || widthTiming.length)) {
          rules.push(`${reduced}{${selector}::${pseudo}{transition-property:${properties};${baseTiming}}}`);
          for (const [minWidth, body] of widthTiming) rules.push(`${reduced} and (min-width:${minWidth}px){${selector}::${pseudo}{${body}}}`);
        }
      }
      // 背景画像の版: その段の背景画像が効く範囲（次に背景画像を替える段の手前まで）で、広い画面の段の版を選び直す。
      if (!options.inlineStyleValues) {
        const target = isolatedBackground ? `${selector}::before` : selector;
        const tiers = [{ minWidth: 0, values: node.style?.base }, ...(node.style?.responsive ?? []).map(({ minWidth, declarations }) => ({ minWidth, values: declarations }))];
        tiers.forEach(({ minWidth, values }, index) => {
          // background:none のようなショートハンドも背景画像を替えるので、その段から版を出さない。
          const until = tiers.slice(index + 1).find((next) => Object.keys(next.values ?? {}).some((property) => backgroundImageSetters.has(property)))?.minWidth ?? Infinity;
          for (const [bandMin, body] of backgroundBands(values, assets, minWidth, until)) pushWidth(bandMin, target, body);
        });
      }
      if (node.type === "component") for (const [slot, style] of Object.entries(node.slots ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
        // ブロックが data-nw-slot を付けた内側の要素。繰り返すカード等、同じ領域のすべてに適用する。
        const inner = `${selector} [data-nw-slot="${slot}"]`;
        if (style.base) pushBase(inner, options.inlineStyleValues ? canvasVariableDeclarations(style.base, assets, node.id, `slot-${slot}-base`) : declarations(style.base, assets));
        for (const responsive of style.responsive ?? []) pushWidth(responsive.minWidth, inner, options.inlineStyleValues ? canvasVariableDeclarations(responsive.declarations, assets, node.id, `slot-${slot}-responsive-${responsive.minWidth}`) : declarations(responsive.declarations, assets));
      }
      // CMS の本文の要素。本文の要素自身の規則は子の訪問で後に出るので、同じ詳細度で本文側の指定が勝つ。
      if (node.type === "element" && node.style?.richText) for (const part of richTextStyleParts) {
        const style = node.style.richText[part];
        if (!style) continue;
        const inner = richTextPartSelector(selector, part);
        if (style.base && Object.keys(style.base).length) rules.push(`${inner}{${options.inlineStyleValues ? canvasVariableDeclarations(style.base, assets, node.id, `rich-${part}-base`) : declarations(style.base, assets)}}`);
        for (const responsive of style.responsive ?? []) rules.push(`@media (min-width:${responsive.minWidth}px){${inner}{${options.inlineStyleValues ? canvasVariableDeclarations(responsive.declarations, assets, node.id, `rich-${part}-responsive-${responsive.minWidth}`) : declarations(responsive.declarations, assets)}}}`);
      }
      if (node.type === "element") visit(node.children);
    }
  }
  visit(document.body);
  if (tiered) {
    // 宣言が同じ規則は、段の中で最初に出る位置に selector を束ねる。疑似クラス・疑似要素（":" を含む）は束ねない。
    // ブラウザが知らない疑似要素（::details-content など）が並びに1つあると、規則全体が捨てられるため。
    const merged = (entries: readonly [string, string][]) => {
      const out: { selectors: string[]; body: string }[] = [], groups = new Map<string, string[]>();
      for (const [selector, body] of entries) {
        const selectors = selector.includes(":") ? undefined : groups.get(body);
        if (selectors) { selectors.push(selector); continue; }
        out.push({ selectors: [selector], body });
        if (!selector.includes(":")) groups.set(body, out.at(-1)!.selectors);
      }
      return out.map(({ selectors, body }) => `${selectors.join(",")}{${body}}`);
    };
    rules.push(...merged(baseTier));
    for (const minWidth of [...widthTiers.keys()].sort((a, b) => a - b)) rules.push(`@media (min-width:${minWidth}px){${merged(widthTiers.get(minWidth)!).join("")}}`);
  }
  // 状態 → 動き（遷移・登場）→ 幅別の非表示の順。非表示は最後なので、どの段の display より優先する。
  const styled: { selector: string; nodeId: string; style: NodeStyle }[] = [];
  (function each(nodes: PageNode[]): void {
    for (const node of nodes) {
      if (node.type === "text") continue;
      if (node.style) styled.push({ selector: select(node.id), nodeId: node.id, style: node.style });
      if (node.type === "element") each(node.children);
    }
  })(document.body);
  for (const { selector, nodeId, style } of styled) for (const state of ["hover", "focus", "focusWithin", "active", "checked", "open", "disabled"] as const) {
    const values = style.states?.[state];
    if (values && Object.keys(values).length) {
      const body = options.inlineStyleValues ? canvasVariableDeclarations(values, assets, nodeId, `state-${state}`) : declarations(values, assets);
      if (body) rules.push(stateRule(selector, state, body));
    }
    const property = typeof values?.transitionProperty === "string" ? values.transitionProperty : "";
    const timing = motionProperties.filter((name) => values?.[name] !== undefined).map((name) => options.inlineStyleValues
      ? `${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:var(${canvasValueName(nodeId, `state-${state}`, name)});`
      : declarationCss(name, values![name]!)).join("");
    if (property || timing) {
      const media = state === "hover" ? "(prefers-reduced-motion:no-preference) and (hover:hover)" : "(prefers-reduced-motion:no-preference)";
      rules.push(`@media ${media}{${selector}${stateSuffix(state)}{${property ? `transition-property:${property};` : ""}${timing}}}`);
    }
  }
  const parents = new Map<string, string | null>();
  (function mapParents(nodes: readonly PageNode[], parent: string | null): void {
    for (const node of nodes) if (node.type !== "text") {
      parents.set(node.id, parent);
      if (node.type === "element") mapParents(node.children, node.id);
    }
  })(document.body, null);
  const nodeOnly = (nodeId: string) => {
    const className = classes?.get(nodeId);
    return className ? `.${className}` : `${owner}[data-nw-node="${nodeId}"]`;
  };
  const ancestors = (nodeId: string): (string | null)[] => {
    const result: (string | null)[] = [nodeId];
    let current = parents.get(nodeId) ?? null;
    while (current !== null) { result.push(current); current = parents.get(current) ?? null; }
    result.push(null);
    return result;
  };
  const paused = options.motion === "paused", effects = new Set<AppearEffect>(), usedAnimations = new Set<string>(), name = (effect: AppearEffect) => `${pageScopeKey(document)}-${effect}`;
  const animationRule = (target: string, values: StyleDeclarations | undefined, media = "(prefers-reduced-motion:no-preference)", timeline = false) => {
    if (paused || !values) return;
    if (values.animationName !== undefined) for (const animationName of parseAnimationNames(values.animationName, "$.animationName")) if (animationName !== "none") usedAnimations.add(animationName);
    const body = animationDeclarations(values, key);
    if (body) rules.push(`@media ${media}{${timeline ? `@supports (animation-timeline: view()){${target}{${body}}}` : `${target}{${body}}`}}`);
  };
  const hasTimeline = (values: StyleDeclarations | undefined) => typeof values?.animationTimeline === "string"
    && values.animationTimeline.split(",").some((value) => !["auto", "none"].includes(value.trim()));
  const animationStyle = (selector: string, style: NodeStyle, pseudo = "") => {
    const timeline = [style.base, ...(style.responsive ?? []).map((entry) => entry.declarations), ...Object.values(style.states ?? {})].some(hasTimeline);
    animationRule(`${selector}${pseudo}`, style.base, undefined, timeline);
    for (const entry of style.responsive ?? []) animationRule(`${selector}${pseudo}`, entry.declarations, `(prefers-reduced-motion:no-preference) and (min-width:${entry.minWidth}px)`, timeline);
    for (const [state, values] of Object.entries(style.states ?? {})) animationRule(`${selector}${stateSuffix(state as StateName)}${pseudo}`, values,
      state === "hover" ? "(prefers-reduced-motion:no-preference) and (hover:hover)" : undefined, timeline);
  };
  const conditionSuffix = (entry: Extract<When, { node: string }>): string => entry.state ? stateSuffix(entry.state)
    : `[${entry.attr!.name}${entry.attr!.equals === undefined ? "" : `=${cssString(entry.attr!.equals)}`}]`;
  for (const { nodeId, style } of styled) for (const [index, entry] of (style.when ?? []).entries()) {
    let selector: string;
    if ("media" in entry) selector = `${select(nodeId)}${entry.media === "selection" ? "::selection" : entry.pseudo ? `::${entry.pseudo}` : ""}`;
    else {
      const condition = conditionSuffix(entry), common = ancestors(nodeId).find((candidate) => ancestors(entry.node).includes(candidate)) ?? null;
      const commonSelector = common === null ? scope : select(common);
      const guarded = common === entry.node ? `${commonSelector}${condition}` : `${commonSelector}:has(${nodeOnly(entry.node)}${condition})`;
      const target = common === nodeId ? guarded : `${guarded} ${nodeOnly(nodeId)}`;
      selector = `${target}${entry.pseudo ? `::${entry.pseudo}` : ""}`;
    }
    const body = options.inlineStyleValues ? canvasVariableDeclarations(entry.declarations, assets, nodeId, `when-${index}`) : declarations(entry.declarations, assets);
    if (body) {
      const rule = `${selector}{${body}}`;
      rules.push("media" in entry ? entry.media === "print" ? `@media print{${rule}}` : rule
        : entry.state === "hover" ? `@media (hover:hover){${rule}}` : rule);
    }
    if ("media" in entry) continue;
    const whenProperty = typeof entry.declarations.transitionProperty === "string" ? entry.declarations.transitionProperty : "";
    const whenPropertyRule = whenProperty ? options.inlineStyleValues ? `transition-property:var(${canvasValueName(nodeId, `when-${index}`, "transitionProperty")});` : `transition-property:${whenProperty};` : "";
    const whenTiming = `${whenPropertyRule}${motionProperties.filter((property) => entry.declarations[property] !== undefined).map((property) => options.inlineStyleValues
      ? `${property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:var(${canvasValueName(nodeId, `when-${index}`, property)});`
      : declarationCss(property, entry.declarations[property]!)).join("")}`;
    if (whenTiming) rules.push(`${reduced}${entry.state === "hover" ? " and (hover:hover)" : ""}{${selector}{${whenTiming}}}`);
    animationRule(selector, entry.declarations, entry.state === "hover" ? "(prefers-reduced-motion:no-preference) and (hover:hover)" : undefined,
      hasTimeline(entry.declarations) || hasTimeline(style.base));
  }
  for (const { selector, nodeId, style } of paused ? [] : styled) {
    const properties = stateTransitionProperties(style).join(",");
    const timing = (values: StyleDeclarations | undefined, nodeId: string, tier: CanvasValueTier, includeProperty = true) => {
      const property = typeof values?.transitionProperty === "string" ? values.transitionProperty : "";
      const propertyRule = includeProperty && property ? options.inlineStyleValues ? `transition-property:var(${canvasValueName(nodeId, tier, "transitionProperty")});` : `transition-property:${property};` : "";
      const timingRules = motionProperties.filter((name) => values?.[name] !== undefined).map((name) => options.inlineStyleValues
        ? `${name === "skew" ? "transform" : name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:var(${canvasValueName(nodeId, tier, name)});`
        : declarationCss(name, values![name]!)).join("");
      return `${propertyRule}${timingRules}`;
    };
    const base = timing(style.base, nodeId, "base", false), widths = (style.responsive ?? []).map((entry) => [entry.minWidth, timing(entry.declarations, nodeId, `responsive-${entry.minWidth}`)] as const).filter(([, body]) => body);
    if (properties && (base || widths.length)) {
      rules.push(`${reduced}{${selector}{transition-property:${properties};${base}}}`);
      for (const [minWidth, body] of widths) rules.push(`${reduced} and (min-width:${minWidth}px){${selector}{${body}}}`);
    }
    animationStyle(selector, style);
    for (const [pseudo, layer] of Object.entries(style.pseudo ?? {})) animationStyle(selector, layer, `::${pseudo}`);
    const appear = style.appear;
    if (!appear) continue;
    effects.add(appear.effect);
    const easing = appear.easing ?? "ease";
    const duration = options.inlineStyleValues ? `var(${canvasValueName(nodeId, "base", "appearDuration")})` : `${appear.duration}ms`;
    const delay = options.inlineStyleValues ? `var(${canvasValueName(nodeId, "base", "appearDelay")})` : `${appear.delay}ms`;
    const easingValue = options.inlineStyleValues ? `var(${canvasValueName(nodeId, "base", "appearEasing")})` : easing;
    rules.push(appear.trigger === "load" ? `${reduced}{${selector}{animation:${name(appear.effect)} ${duration} ${easingValue} ${delay} both}}`
      : `${reduced}{@supports (animation-timeline: view()){${selector}{animation:${name(appear.effect)} auto ${easingValue} both;animation-timeline:view();animation-range:entry 0% entry 60%}}}`);
  }
  if (!paused) (function slotAnimations(nodes: readonly PageNode[]): void {
    for (const node of nodes) {
      if (node.type === "component") for (const [slot, style] of Object.entries(node.slots ?? {}))
        animationStyle(`${select(node.id)} [data-nw-slot="${slot}"]`, style);
      if (node.type === "element") slotAnimations(node.children);
    }
  })(document.body);
  // keyframes は文書 scope 付きの名前で、使われた効果だけ。
  for (const effect of [...effects].sort()) rules.push(`@keyframes ${name(effect)}{from{${keyframes[effect]}}}`);
  for (const animationName of [...usedAnimations].sort()) {
    const definition = document.keyframes?.[animationName];
    if (!definition) continue;
    const frames = definition.frames.map((frame) => `${frame.at.map((at) => `${at}%`).join(",")}{${declarations(frame.declarations, assets)}}`).join("");
    rules.push(`${reduced}{@keyframes ${scopedAnimationName(key, animationName)}{${frames}}}`);
  }
  for (const { selector, style } of styled) for (const range of style.hidden ?? []) {
    const media = [range.minWidth ? `(min-width:${range.minWidth}px)` : "", range.maxWidth === undefined ? "" : `(max-width:${range.maxWidth}.98px)`].filter(Boolean).join(" and ");
    rules.push(media ? `@media ${media}{${selector}{display:none}}` : `${selector}{display:none}`);
  }
  const extra = canvasCss(document, options, assets);
  if (extra) rules.push(extra);
  return rules.join("\n");
}
export function generatePageCss(input: unknown, blocks: BlockContracts = {}, assets?: unknown, siteStyles?: SiteStyles): string {
  const document = parsePageDocument(input, blocks, siteStyles ? { siteStyles } : {});
  assertPersistableStyles({ document, ...(siteStyles ? { siteStyles } : {}) });
  return cssForDocument(resolvePageStyles(document, siteStyles), assets === undefined ? {} : parseResolvedAssets(assets));
}
