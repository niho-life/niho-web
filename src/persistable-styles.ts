// Browser/Worker 向け bundle は JSON を createRequire する Node entry ではなく、自己完結の ESM build を使う。
import { lexer } from "css-tree/dist/csstree.esm";
import { cssPropertyNames } from "./css-property-data.js";
import type { SiteFrameLocale, SiteStyles } from "./site-styles.js";
import { declarationCss, fontFamilyCss, parseAnimationNames } from "./style-values.js";
import type { ComponentLibrary, DesignToken, Keyframes, NodeStyle, PageDocument, PageNode, StyleDeclarations, StyleProperty, StyleValue, TextStyle } from "./types.js";
import { fail } from "./validation-utils.js";

export type PersistableStylesInput = PageDocument | SiteStyles | ComponentLibrary | {
  readonly document?: PageDocument;
  readonly siteStyles?: SiteStyles;
  readonly componentLibrary?: ComponentLibrary;
};

type TokenResolution = { cache: Map<string, string | number>; work: number };
const tokenResolution = (): TokenResolution => ({ cache: new Map(), work: 0 });
const maxExpandedValue = 16_384;

function expandCssVariables(value: string, tokens: Readonly<Record<string, DesignToken>>, stack: readonly string[], path: string, resolution: TokenResolution): string {
  let result = "", position = 0;
  const append = (part: string) => {
    resolution.work += part.length + 1;
    if (result.length + part.length > maxExpandedValue || resolution.work > 1_000_000) fail(path, "CSS token expansion exceeds its limit");
    result += part;
  };
  for (const match of value.matchAll(/var\(\s*--([a-z][A-Za-z0-9-]*)\s*\)/giu)) {
    append(value.slice(position, match.index));
    append(resolvedTokenCssValue(match[1]!, tokens, stack, path, resolution));
    position = match.index + match[0].length;
  }
  append(value.slice(position));
  return result;
}

function resolvedTokenValue(name: string, tokens: Readonly<Record<string, DesignToken>>, stack: readonly string[], path: string, resolution = tokenResolution()): string | number {
  const cached = resolution.cache.get(name);
  if (cached !== undefined) return cached;
  const token = tokens[name];
  if (!token) fail(path, "unknown token");
  if (stack.includes(name)) fail(path, "circular token reference");
  const value = typeof token.value === "number" ? token.value : expandCssVariables(token.value, tokens, [...stack, name], path, resolution);
  resolution.cache.set(name, value);
  return value;
}

function resolvedTokenCssValue(name: string, tokens: Readonly<Record<string, DesignToken>>, stack: readonly string[], path: string, resolution: TokenResolution): string {
  const value = resolvedTokenValue(name, tokens, stack, path, resolution), token = tokens[name]!;
  return typeof value === "number" && token.type === "length" ? `${value}px` : String(value);
}

// css-tree の文法の照合は重く、同じ値が共通スタイル・ページ・部品に何度も出る。通った組だけを覚える。
const grammarMatches = new Set<string>();
function matchesGrammar(cssName: string, cssValue: string): boolean {
  const key = `${cssName}:${cssValue}`;
  if (grammarMatches.has(key)) return true;
  if (lexer.matchProperty(cssName, cssValue).error) return false;
  if (grammarMatches.size >= 10_000) grammarMatches.clear();
  grammarMatches.add(key);
  return true;
}

function valueForGrammar(property: StyleProperty, value: StyleValue, tokens: Readonly<Record<string, DesignToken>>, path: string): string {
  const resolution = tokenResolution();
  const raw = typeof value === "object" ? resolvedTokenCssValue(value.token, tokens, [], path, resolution) : value;
  const expanded = typeof raw === "string" ? expandCssVariables(raw, tokens, [], path, resolution) : raw;
  const declaration = declarationCss(property, expanded);
  const cssName = property === "backgroundFilter" ? "filter" : property === "fontSmoothing" ? "-webkit-font-smoothing" : cssPropertyNames[property as keyof typeof cssPropertyNames];
  if (!cssName) return String(expanded);
  const marker = `${cssName}:`, start = declaration.lastIndexOf(marker);
  const cssValue = start < 0 ? String(expanded) : declaration.slice(start + marker.length, declaration.indexOf(";", start));
  // css-tree 3.2.1 does not resolve env(); the browser substitutes it as a typed value at computed-value time.
  return cssValue.replace(/env\(\s*[-A-Za-z0-9_]+(?:\s*,[^()]*)?\)/giu, "0px");
}

function assertValue(property: StyleProperty, value: StyleValue, tokens: Readonly<Record<string, DesignToken>>, path: string): void {
  if (property === "clipShape" || property === "skew") return;
  const cssName = property === "backgroundFilter" ? "filter" : property === "fontSmoothing" ? "-webkit-font-smoothing" : cssPropertyNames[property as keyof typeof cssPropertyNames];
  if (!cssName) fail(path, "unknown CSS property");
  const cssValue = valueForGrammar(property, value, tokens, path);
  if (property === "fontSmoothing") {
    if (!["none", "antialiased", "subpixel-antialiased"].includes(cssValue)) fail(path, "invalid font smoothing value");
    return;
  }
  // css-tree の文法だけでは判定できない範囲制約。
  if ((property === "transitionDuration" || property === "animationDuration") && /(?:^|,)\s*-\d+(?:\.\d+)?(?:ms|s)\b/iu.test(cssValue)
    || /\bsteps\(\s*0\s*[,)]/iu.test(cssValue)) fail(path, `invalid value for ${cssName}`);
  if (!matchesGrammar(cssName, cssValue)) fail(path, `invalid value for ${cssName}`);
}

/** エディターの CSS 値欄が遅延読込みして使う、保存境界と同じ単一値の文法検査。 */
export function assertPersistableStyleValue(property: StyleProperty, value: StyleValue,
  tokens: Readonly<Record<string, DesignToken>>, path = `$.style.${property}`): void {
  assertValue(property, value, tokens, path);
}

function assertDeclarations(values: StyleDeclarations | undefined, tokens: Readonly<Record<string, DesignToken>>, path: string): void {
  if (!values) return;
  for (const [name, value] of Object.entries(values)) {
    const at = `${path}.${name}`;
    if (name === "backgroundImage") {
      const layers = Array.isArray(value) ? value : [value];
      for (const [index, layer] of layers.entries()) if (typeof layer === "string" && layer !== "none") {
        const expanded = expandCssVariables(layer, tokens, [], `${at}[${index}]`, tokenResolution());
        if (!matchesGrammar("background-image", expanded)) fail(`${at}[${index}]`, "invalid background image");
      }
      continue;
    }
    assertValue(name as StyleProperty, value as StyleValue, tokens, at);
  }
}

function assertAnimationReference(values: StyleDeclarations | undefined, keyframes: Readonly<Keyframes>, path: string): void {
  if (values?.animationName === undefined) return;
  for (const name of parseAnimationNames(values.animationName, `${path}.animationName`)) if (name !== "none" && !Object.hasOwn(keyframes, name)) fail(`${path}.animationName`, "unknown animation name");
}

function assertStyle(style: NodeStyle | undefined, tokens: Readonly<Record<string, DesignToken>>, keyframes: Readonly<Keyframes>, path: string): void {
  if (!style) return;
  assertDeclarations(style.base, tokens, `${path}.base`);
  assertAnimationReference(style.base, keyframes, `${path}.base`);
  for (const [index, entry] of (style.responsive ?? []).entries()) {
    assertDeclarations(entry.declarations, tokens, `${path}.responsive[${index}].declarations`);
    assertAnimationReference(entry.declarations, keyframes, `${path}.responsive[${index}].declarations`);
  }
  for (const [state, values] of Object.entries(style.states ?? {})) {
    assertDeclarations(values, tokens, `${path}.states.${state}`);
    assertAnimationReference(values, keyframes, `${path}.states.${state}`);
  }
  for (const [pseudo, layer] of Object.entries(style.pseudo ?? {})) {
    assertDeclarations(layer.base, tokens, `${path}.pseudo.${pseudo}.base`);
    assertAnimationReference(layer.base, keyframes, `${path}.pseudo.${pseudo}.base`);
    for (const [index, entry] of (layer.responsive ?? []).entries()) {
      const at = `${path}.pseudo.${pseudo}.responsive[${index}].declarations`;
      assertDeclarations(entry.declarations, tokens, at); assertAnimationReference(entry.declarations, keyframes, at);
    }
    for (const [state, values] of Object.entries(layer.states ?? {})) {
      const at = `${path}.pseudo.${pseudo}.states.${state}`;
      assertDeclarations(values, tokens, at); assertAnimationReference(values, keyframes, at);
    }
  }
  for (const [index, entry] of (style.when ?? []).entries()) {
    const at = `${path}.when[${index}].declarations`;
    assertDeclarations(entry.declarations, tokens, at); assertAnimationReference(entry.declarations, keyframes, at);
  }
  for (const [part, nested] of Object.entries(style.richText ?? {})) assertStyle(nested, tokens, keyframes, `${path}.richText.${part}`);
}

function assertTextStyles(styles: Readonly<Record<string, TextStyle>> | undefined, tokens: Readonly<Record<string, DesignToken>>, path: string): void {
  for (const [name, style] of Object.entries(styles ?? {})) {
    assertDeclarations(style.base, tokens, `${path}.${name}.base`);
    for (const [index, entry] of (style.responsive ?? []).entries()) assertDeclarations(entry.declarations, tokens, `${path}.${name}.responsive[${index}].declarations`);
  }
}

/** instanceTokens: インスタンスの style は、文書の解析と同じく部品ライブラリの tokens に文書側の tokens を重ねて検査する。 */
function assertNodes(nodes: readonly PageNode[], tokens: Readonly<Record<string, DesignToken>>, keyframes: Readonly<Keyframes>, path: string,
  instanceTokens: Readonly<Record<string, DesignToken>> = tokens): void {
  for (const [index, node] of nodes.entries()) {
    if (node.type === "text") continue;
    const at = `${path}[${index}]`;
    assertStyle(node.style, node.type === "instance" ? instanceTokens : tokens, keyframes, `${at}.style`);
    if (node.type === "component") for (const [slot, style] of Object.entries(node.slots ?? {})) assertStyle(style, tokens, keyframes, `${at}.slots.${slot}`);
    if (node.type === "element") assertNodes(node.children, tokens, keyframes, `${at}.children`, instanceTokens);
  }
}

function assertKeyframes(keyframes: Readonly<Keyframes> | undefined, tokens: Readonly<Record<string, DesignToken>>, path: string): void {
  for (const [name, definition] of Object.entries(keyframes ?? {})) for (const [index, frame] of definition.frames.entries())
    assertDeclarations(frame.declarations, tokens, `${path}.${name}.frames[${index}].declarations`);
}

function assertTokens(tokens: Readonly<Record<string, DesignToken>>, path: string): void {
  const resolution = tokenResolution();
  for (const [name, token] of Object.entries(tokens)) {
    const value = resolvedTokenValue(name, tokens, [], `${path}.${name}.value`, resolution);
    const text = (typeof value === "number" && token.type === "length" ? `${value}px` : String(value))
      .replace(/env\(\s*[-A-Za-z0-9_]+(?:\s*,[^()]*)?\)/giu, "0px");
    const error = token.type === "color" ? lexer.matchProperty("color", text).error
      : token.type === "length" ? lexer.matchProperty("width", text).error
      : token.type === "fontFamily" ? lexer.matchProperty("font-family", fontFamilyCss(text)).error
      : token.type === "number" ? lexer.matchType("number", text).error : null;
    if (error) fail(`${path}.${name}.value`, `invalid ${token.type} token`);
  }
}

function assertDocument(document: PageDocument, inherited: Readonly<Record<string, DesignToken>> = {}, inheritedKeyframes: Readonly<Keyframes> = {},
  library?: ComponentLibrary): void {
  const tokens = { ...inherited, ...document.tokens };
  const keyframes = { ...inheritedKeyframes, ...document.keyframes };
  assertTokens(tokens, "$.tokens");
  assertTextStyles(document.textStyles, tokens, "$.textStyles");
  assertKeyframes(document.keyframes, tokens, "$.keyframes");
  assertNodes(document.body, tokens, keyframes, "$.body", library ? { ...library.tokens, ...tokens } : tokens);
}

function assertFrame(frame: Readonly<Record<string, SiteFrameLocale>> | undefined, tokens: Readonly<Record<string, DesignToken>>, keyframes: Readonly<Keyframes>): void {
  for (const [locale, value] of Object.entries(frame ?? {})) {
    const effective = { ...tokens, ...value.tokens };
    assertTokens(effective, `$.site.frame.${locale}.tokens`);
    assertTextStyles(value.textStyles, effective, `$.site.frame.${locale}.textStyles`);
    assertStyle(value.layout, effective, keyframes, `$.site.frame.${locale}.layout`);
    assertNodes(value.header, effective, keyframes, `$.site.frame.${locale}.header`);
    assertNodes(value.footer, effective, keyframes, `$.site.frame.${locale}.footer`);
    for (const [index, overlay] of (value.overlays ?? []).entries()) assertNodes(overlay.body, effective, keyframes, `$.site.frame.${locale}.overlays[${index}].body`);
  }
}

function assertSiteStyles(styles: SiteStyles): void {
  const tokens = styles.tokens ?? {};
  assertTokens(tokens, "$.site.tokens");
  assertTextStyles(styles.textStyles, tokens, "$.site.textStyles");
  assertKeyframes(styles.keyframes, tokens, "$.site.keyframes");
  assertFrame(styles.frame, tokens, styles.keyframes ?? {});
}

function assertLibrary(library: ComponentLibrary, inherited: Readonly<Record<string, DesignToken>> = {}, keyframes: Readonly<Keyframes> = {}): void {
  const tokens = { ...inherited, ...library.tokens };
  assertTokens(tokens, "$.componentLibrary.tokens");
  for (const [index, component] of library.components.entries()) assertNodes([component.root], tokens, keyframes, `$.componentLibrary.components[${index}].root`);
}

/**
 * 共通スタイルと部品を検査し、それに対してページの文書を検査する関数を返す。
 * 公開は同じ共通スタイルで多くのページを検査するので、共通の分は1回だけ検査する。
 */
export function persistableDocumentValidator(siteStyles?: SiteStyles, componentLibrary?: ComponentLibrary): (document: PageDocument) => void {
  const tokens = siteStyles?.tokens ?? {}, keyframes = siteStyles?.keyframes ?? {};
  if (siteStyles) assertSiteStyles(siteStyles);
  if (componentLibrary) assertLibrary(componentLibrary, tokens, keyframes);
  return (document) => assertDocument(document, tokens, keyframes, componentLibrary);
}

/** Studio の全保存経路・公開準備・CLI check/push が共有する CSS 文法の最終検査。 */
export function assertPersistableStyles(input: PersistableStylesInput): void {
  if ("schemaVersion" in input && "body" in input) { assertDocument(input as PageDocument); return; }
  if ("schemaVersion" in input && "components" in input) { assertLibrary(input as ComponentLibrary); return; }
  if ("document" in input || "siteStyles" in input || "componentLibrary" in input) {
    const bundle = input as Exclude<PersistableStylesInput, PageDocument | SiteStyles | ComponentLibrary>;
    const validate = persistableDocumentValidator(bundle.siteStyles, bundle.componentLibrary);
    if (bundle.document) validate(bundle.document);
    return;
  }
  assertSiteStyles(input as SiteStyles);
}
