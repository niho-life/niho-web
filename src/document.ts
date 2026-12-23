import { mergeSiteStyles, parseSiteStyles, resolvePageStyles, type SiteStyles } from "./site-styles.js";
import type {
  BlockContract, BlockContracts, BlockSlot, ComponentLibrary, ComponentPropField, DesignToken, ElementAttributes, ElementInteraction, ElementNode, ElementTag, NodeStyle, PageDocument, PageImage, PageMeta, PageNode, PropRule, PublicPropValue, StateName, TextStyle
} from "./types.js";
import { COMPONENT_LIMITS, expandDocument, instancesOf } from "./component-expand.js";
import { isStyleProperty, parseAnimationNames, parseKeyframes, parseStyle, parseTextStyles, parseTokens, richTextStyleTags } from "./style-values.js";
import { DocumentValidationError, fail, identifier, isSafePublicLink, isSafePublicUrl, keys, line, localeCode, parseAssetReference, publicImageSrcSet, publicImageUrl, record, string } from "./validation-utils.js";
import { isIconName } from "./icons.js";
import { parseEmbedDescriptor } from "./embeds.js";
import { parseCarouselBinding } from "./carousel.js";
import { CAROUSEL_ITEM_LIST_ROW_LIMITS, parseItemList, projectItemLists } from "./item-list.js";
import { NODE_LIMIT, PROJECTED_NODE_LIMIT } from "./node-limits.js";

const tags = new Set("div section article header footer main nav aside h1 h2 h3 h4 h5 h6 p span a img picture source video ul ol li dl dt dd strong em b i small blockquote figure figcaption br hr time details summary form label input textarea select option button fieldset legend table caption colgroup col thead tbody tfoot tr th td svg g path circle ellipse line polyline polygon rect".split(" "));
const voidTags = new Set(["img", "source", "br", "hr", "input", "col"]);
const svgTags = new Set(["svg", "g", "path", "circle", "ellipse", "line", "polyline", "polygon", "rect"]);
const svgGraphicTags = new Set(["g", "path", "circle", "ellipse", "line", "polyline", "polygon", "rect"]);
const svgShapeTags = new Set(["path", "circle", "ellipse", "line", "polyline", "polygon", "rect"]);
const phrasing = new Set("span a img strong em b i small br time label input textarea select button svg".split(" "));
const disabledTags = new Set(["input", "textarea", "select", "option", "button", "fieldset"]);
const phrasingParents = new Set("p span h1 h2 h3 h4 h5 h6 a strong em b i small time summary label button option legend".split(" "));
// 開閉（details / summary）は JS なしで動く。summary の中にリンクや入れ子の開閉は置けない。
const interactive = new Set(["a", "video", "details", "summary", "label", "input", "textarea", "select", "button"]);
const globalAttributes = ["id", "title", "lang", "dir", "role", "hidden", "tabIndex", "aria-label", "aria-labelledby", "aria-describedby", "aria-hidden", "aria-current", "aria-pressed"];
const svgPaintAttributes = ["fill", "stroke", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeMiterlimit", "strokeDasharray", "strokeDashoffset", "strokeOpacity", "fillRule", "fillOpacity", "opacity"];
const tagAttributes: Partial<Record<ElementTag, string[]>> = {
  a: ["href", "target", "rel", "hrefLang"], img: ["src", "srcSet", "alt", "width", "height", "loading", "decoding"],
  source: ["srcSet", "type", "media"], video: ["src", "poster", "width", "height", "controls", "loop", "muted", "preload", "playsInline"],
  ol: ["start", "reversed"], li: ["value"], time: ["dateTime"], details: ["open"],
  form: ["name", "autocomplete"], label: ["htmlFor"],
  input: ["type", "name", "placeholder", "required", "value", "checked", "disabled", "autocomplete", "accept"],
  textarea: ["name", "placeholder", "required", "disabled", "autocomplete", "rows"],
  select: ["name", "required", "disabled", "autocomplete"], option: ["value", "disabled"],
  button: ["type", "name", "value", "disabled"], fieldset: ["name", "disabled"],
  th: ["scope", "colSpan", "rowSpan", "headers"], td: ["colSpan", "rowSpan", "headers"],
  svg: ["width", "height", "viewBox", "preserveAspectRatio", "focusable", ...svgPaintAttributes],
  g: [...svgPaintAttributes], path: ["d", ...svgPaintAttributes],
  circle: ["cx", "cy", "r", ...svgPaintAttributes], ellipse: ["cx", "cy", "rx", "ry", ...svgPaintAttributes],
  line: ["x1", "y1", "x2", "y2", ...svgPaintAttributes], polyline: ["points", ...svgPaintAttributes], polygon: ["points", ...svgPaintAttributes],
  rect: ["x", "y", "width", "height", "rx", "ry", ...svgPaintAttributes]
};
export const elementAttributeNames = Object.freeze([...new Set([...globalAttributes, ...Object.values(tagAttributes).flat()])]);
// data-nw と data-nw-* は renderer/runtime、data-managed-embed-* は Studio の埋め込みの runtime が使う。編集者が付けると公開時に同じ埋め込みが重なる。
export const DATA_ATTRIBUTE_PATTERN_SOURCE = "^data-(?!nw(?:-|$)|managed-embed-)[a-z][a-z0-9-]{0,40}$";
const dataAttribute = new RegExp(DATA_ATTRIBUTE_PATTERN_SOURCE, "u");
export const isElementAttributeName = (value: unknown): value is string => typeof value === "string" && (elementAttributeNames.includes(value) || dataAttribute.test(value));
const svgNumberPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;
function svgNumber(value: unknown, path: string, minimum?: number): void {
  const number = typeof value === "number" ? value : typeof value === "string" && svgNumberPattern.test(value) ? Number(value) : Number.NaN;
  if (!Number.isFinite(number) || minimum !== undefined && number < minimum) fail(path, "invalid SVG number");
}
function svgNumberList(value: unknown, path: string, minimumItems: number, even = false, minimum?: number): void {
  const text = string(value, path, 16000).trim();
  const values = text ? text.split(/[\s,]+/u) : [];
  if (values.length < minimumItems || even && values.length % 2 !== 0 || values.some((entry) => !svgNumberPattern.test(entry) || !Number.isFinite(Number(entry)) || minimum !== undefined && Number(entry) < minimum)) fail(path, "invalid SVG number list");
}
function svgPaint(value: unknown, path: string): void {
  const text = string(value, path, 256);
  if (!/^(?:none|currentColor|transparent|[a-zA-Z]+|#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?)\([0-9.%+\-\s,/]+\))$/u.test(text) || /url\s*\(/iu.test(text)) fail(path, "unsafe SVG paint");
}
function svgAttribute(value: unknown, name: string, tag: ElementTag, path: string): boolean {
  if (!svgTags.has(tag) || !tagAttributes[tag]?.includes(name)) return false;
  if (["cx", "cy", "x", "y", "x1", "y1", "x2", "y2", "strokeDashoffset"].includes(name)) svgNumber(value, path);
  else if (name === "strokeWidth") svgNumber(value, path, 0);
  else if (name === "strokeMiterlimit") svgNumber(value, path, 1);
  else if (["width", "height", "r", "rx", "ry"].includes(name)) svgNumber(value, path, 0);
  else if (["opacity", "fillOpacity", "strokeOpacity"].includes(name)) {
    svgNumber(value, path, 0); const number = Number(value); if (number > 1) fail(path, "SVG opacity must be between 0 and 1");
  } else if (name === "viewBox") {
    svgNumberList(value, path, 4); const values = String(value).trim().split(/[\s,]+/u).map(Number);
    if (values.length !== 4 || values[2]! <= 0 || values[3]! <= 0) fail(path, "invalid SVG viewBox");
  } else if (name === "d") {
    const text = string(value, path, 16000);
    if (!text.length || !/^[MmZzLlHhVvCcSsQqTtAa0-9eE+.,\-\s]+$/u.test(text)) fail(path, "invalid SVG path data");
  } else if (name === "points") svgNumberList(value, path, tag === "polygon" ? 6 : 4, true);
  else if (name === "fill" || name === "stroke") svgPaint(value, path);
  else if (name === "strokeDasharray") {
    if (value !== "none") svgNumberList(value, path, 1, false, 0);
  } else if (name === "strokeLinecap" && !["butt", "round", "square"].includes(String(value))) fail(path, "invalid SVG line cap");
  else if (name === "strokeLinejoin" && !["miter", "round", "bevel"].includes(String(value))) fail(path, "invalid SVG line join");
  else if (name === "fillRule" && !["nonzero", "evenodd"].includes(String(value))) fail(path, "invalid SVG fill rule");
  else if (name === "preserveAspectRatio" && !/^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?: (?:meet|slice))?)$/u.test(String(value))) fail(path, "invalid SVG preserveAspectRatio");
  else if (name === "focusable" && typeof value !== "boolean" && !["true", "false"].includes(String(value))) fail(path, "invalid SVG focusable");
  return true;
}
function attributes(value: unknown, tag: ElementTag, path: string, asset = false, insideForm = false): ElementAttributes {
  const source = record(value, path), result: ElementAttributes = {};
  const allowed = [...globalAttributes, ...(tagAttributes[tag] ?? [])];
  keys(source, [...allowed, ...Object.keys(source).filter((name) => dataAttribute.test(name))], path);
  const dataNames = Object.keys(source).filter((name) => name.startsWith("data-"));
  if (dataNames.length > 8) fail(path, "too many data attributes");
  for (const [name, value] of Object.entries(source)) {
    const at = `${path}.${name}`;
    if (dataAttribute.test(name)) {
      string(value, at, 256);
    } else if (svgAttribute(value, name, tag, at)) {
      // SVG attributes are parsed above and preserved byte-for-byte.
    } else if (["hidden", "reversed", "open", "controls", "loop", "muted", "playsInline", "required", "checked", "disabled"].includes(name)) {
      if (typeof value !== "boolean") fail(at, "expected boolean");
    } else if (["width", "height", "start", "tabIndex", "rows", "colSpan", "rowSpan"].includes(name) || name === "value" && tag === "li") {
      if ((name === "colSpan" || name === "rowSpan") && typeof value === "string" && /^\d+$/u.test(value)) {
        const number = Number(value), maximum = name === "colSpan" ? 1000 : 65534;
        if (number < (name === "rowSpan" ? 0 : 1) || number > maximum) fail(at, "invalid table span");
        result[name] = value; continue;
      }
      if (typeof value !== "number" || !Number.isSafeInteger(value) || Math.abs(value) > 100000 ||
          (["width", "height", "rows", "colSpan"].includes(name) && value <= 0) || (name === "rows" && value > 100) ||
          (name === "colSpan" && value > 1000) || (name === "rowSpan" && (value < 0 || value > 65534)) || (name === "tabIndex" && ![-1, 0].includes(value))) fail(at, "invalid integer attribute");
    } else {
      const text = string(value, at, 2048);
      if (name === "href" && !isSafePublicLink(text)) fail(at, "unsafe URL");
      if (name === "src") publicImageUrl(text, at);
      if (name === "poster") publicImageUrl(text, at);
      if (name === "srcSet") publicImageSrcSet(text, at);
      if (name === "media" && !/^\((?:min|max)-width: [1-9]\d{1,3}px\)$/.test(text)) fail(at, "unsupported media condition");
      if (name === "type" && tag === "source" && !["image/avif", "image/webp", "image/png", "image/jpeg"].includes(text)) fail(at, "unsupported image type");
      // number・date は、一覧の範囲の絞り込みに使う、フォームの外の入力欄だけ（フォームの送信は受け付けない）。
      if (name === "type" && tag === "input" && !["text", "email", "tel", "radio", "checkbox", "file", "submit", "search", "password"].includes(text)
        && !(!insideForm && ["number", "date"].includes(text))) fail(at, "unsupported input type");
      if (name === "type" && tag === "button" && !["button", "submit"].includes(text)) fail(at, "unsupported button type");
      if (name === "id") identifier(text, at);
      if (name === "name" && !/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(text)) fail(at, "invalid form identifier");
      if (name === "htmlFor" && !/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(text)) fail(at, "invalid form identifier");
      if (name === "placeholder" && (text.length > 300 || /[\u0000-\u001f\u007f]/u.test(text))) fail(at, "invalid placeholder");
      if (name === "value" && text.length > 500) fail(at, "form value is too long");
      if (name === "autocomplete" && !["on", "off", "name", "email", "tel", "current-password", "new-password"].includes(text)) fail(at, "unsupported autocomplete value");
      if (name === "accept" && (tag !== "input" || !/^(?:[a-z]+\/[a-z0-9.+*-]+|\.[a-z0-9]+)(?:\s*,\s*(?:[a-z]+\/[a-z0-9.+*-]+|\.[a-z0-9]+)){0,15}$/i.test(text))) fail(at, "invalid file accept list");
      if (["aria-labelledby", "aria-describedby"].includes(name) && !/^[A-Za-z][A-Za-z0-9_-]*(?: [A-Za-z][A-Za-z0-9_-]*)*$/.test(text)) fail(at, "invalid ID references");
      if (name === "aria-hidden" && !["true", "false"].includes(text)) fail(at, "invalid aria-hidden");
      if (name === "aria-pressed" && tag !== "button") fail(at, "aria-pressed requires a button");
      if (name === "aria-pressed" && !["true", "false"].includes(text)) fail(at, "invalid aria-pressed");
      if (name === "aria-current" && !["page", "step", "location", "date", "time", "true", "false"].includes(text)) fail(at, "invalid aria-current");
      if (name === "scope" && !["row", "col", "rowgroup", "colgroup"].includes(text)) fail(at, "invalid table header scope");
      if (name === "headers" && !/^[A-Za-z][A-Za-z0-9_-]*(?: [A-Za-z][A-Za-z0-9_-]*)*$/u.test(text)) fail(at, "invalid table header references");
      if (name === "target" && !["_blank", "_self"].includes(text)) fail(at, "unsupported target");
      if (name === "rel" && !/^(?:noopener|noreferrer|nofollow|sponsored|ugc)(?: (?:noopener|noreferrer|nofollow|sponsored|ugc))*$/.test(text)) fail(at, "unsupported rel");
      if (name === "dir" && !["ltr", "rtl", "auto"].includes(text)) fail(at, "invalid direction");
      if (name === "lang" && !/^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(text)) fail(at, "invalid language");
      if (name === "role" && !["banner", "navigation", "main", "contentinfo", "complementary", "region", "group", "list", "listitem", "img", "presentation", "none", "note"].includes(text)) fail(at, "unsupported role");
      if (name === "loading" && !["lazy", "eager"].includes(text)) fail(at, "invalid loading");
      if (name === "decoding" && !["async", "sync", "auto"].includes(text)) fail(at, "invalid decoding");
      if (name === "preload" && !["none", "metadata", "auto"].includes(text)) fail(at, "invalid preload");
    }
    result[name] = value as string | number | boolean;
  }
  if (tag === "img" && asset && (Object.hasOwn(result, "src") || Object.hasOwn(result, "srcSet"))) fail(path, "img uses either URL sources or asset");
  if (tag === "img" && (!asset && typeof result.src !== "string" || typeof result.alt !== "string")) fail(path, asset ? "img requires alt" : "img requires src and alt");
  if (tag === "source" && asset && Object.hasOwn(result, "srcSet")) fail(path, "source uses either URL source or asset");
  if (tag === "video" && asset && Object.hasOwn(result, "src")) fail(path, "video uses either URL source or asset");
  if (tag === "video" && ![result["aria-label"], result.title].some((label) => typeof label === "string" && !!label.trim())) fail(path, "video requires an accessible label");
  if (tag === "form" && typeof result.name !== "string") fail(path, "form requires name");
  if (tag === "label" && typeof result.htmlFor !== "string") fail(path, "label requires htmlFor");
  if (tag === "fieldset" && typeof result.name !== "string") fail(path, "radio fieldset requires name");
  if (tag === "textarea" || tag === "select" || tag === "input" && result.type !== "submit") {
    const standaloneChoice = tag === "input" && !insideForm && ["radio", "checkbox"].includes(String(result.type));
    if (standaloneChoice && Object.hasOwn(result, "name")) fail(path, "standalone choice must not have a name");
    if (!standaloneChoice && typeof result.name !== "string") fail(path, "form control requires name");
  }
  if (tag === "input") {
    const type = String(result.type ?? "text");
    if (result.type === undefined) result.type = "text";
    if ((type === "password" || type === "file") && Object.hasOwn(result, "value")) fail(path, "password and file values cannot be persisted");
    if (Object.hasOwn(result, "checked") && !["radio", "checkbox"].includes(type)) fail(path, "checked is only valid for radio and checkbox");
    if (Object.hasOwn(result, "accept") && type !== "file") fail(path, "accept is only valid for file inputs");
  }
  if (tag === "button" && result.type === undefined) result.type = "button";
  return result;
}

function prop(value: unknown, rule: PropRule, path: string): PublicPropValue {
  switch (rule.type) {
    case "string": return string(value, path, Math.min(rule.maxLength ?? 4096, 4096));
    case "url": {
      if (!isSafePublicUrl(value)) fail(path, "unsafe URL prop");
      return value;
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value) || value < (rule.min ?? -Number.MAX_SAFE_INTEGER) || value > (rule.max ?? Number.MAX_SAFE_INTEGER)) fail(path, "invalid numeric prop");
      return value;
    }
    case "boolean": {
      if (typeof value !== "boolean") fail(path, "expected boolean prop");
      return value;
    }
    case "enum": {
      if (typeof value !== "string" || !rule.values.includes(value)) fail(path, "invalid enum prop");
      return value;
    }
    default: return fail(path, "unsupported prop contract");
  }
}

export const metaLimits = { descriptionLength: 500, altLength: 300, structuredData: 16 } as const;
/** HTTPS か / から始まる同一サイト内のパス。#id は画像・アイコンに使えない。 */
function assetUrl(value: unknown, path: string): string {
  return publicImageUrl(value, path);
}
/** src（URL）か asset（素材参照）のどちらか一方を持つ。 */
export function parsePageImage(input: unknown, path: string): PageImage {
  const source = record(input, path);
  keys(source, ["src", "asset", "alt"], path);
  if ((source.src === undefined) === (source.asset === undefined)) fail(path, "image uses either src or asset");
  const alt = line(source.alt, `${path}.alt`, metaLimits.altLength, true);
  return source.asset === undefined ? { src: assetUrl(source.src, `${path}.src`), alt } : { asset: parseAssetReference(source.asset, `${path}.asset`), alt };
}
/** 公開メタ情報を検証して新しいオブジェクトを返す。false・空配列は保存しない。 */
export function parsePageMeta(input: unknown, path = "$.meta"): PageMeta {
  const source = record(input, path), result: PageMeta = {};
  keys(source, ["description", "ogImage", "favicon", "noindex", "withoutSiteFrame", "targetReviewBeforePublish", "structuredData"], path);
  if (source.description !== undefined) result.description = line(source.description, `${path}.description`, metaLimits.descriptionLength);
  if (source.ogImage !== undefined) result.ogImage = parsePageImage(source.ogImage, `${path}.ogImage`);
  if (source.favicon !== undefined) result.favicon = assetUrl(source.favicon, `${path}.favicon`);
  if (source.noindex !== undefined) {
    if (typeof source.noindex !== "boolean") fail(`${path}.noindex`, "expected boolean");
    if (source.noindex) result.noindex = true;
  }
  if (source.withoutSiteFrame !== undefined) {
    if (typeof source.withoutSiteFrame !== "boolean") fail(`${path}.withoutSiteFrame`, "expected boolean");
    if (source.withoutSiteFrame) result.withoutSiteFrame = true;
  }
  if (source.targetReviewBeforePublish !== undefined) {
    if (typeof source.targetReviewBeforePublish !== "boolean") fail(`${path}.targetReviewBeforePublish`, "expected boolean");
    result.targetReviewBeforePublish = source.targetReviewBeforePublish;
  }
  if (source.structuredData !== undefined) {
    const at = `${path}.structuredData`;
    if (!Array.isArray(source.structuredData) || source.structuredData.length > metaLimits.structuredData) fail(at, "expected an ID array within limits");
    const ids = Array.from(source.structuredData as unknown[], (id, index) => identifier(id, `${at}[${index}]`));
    if (new Set(ids).size !== ids.length) fail(at, "duplicate ID");
    if (ids.length) result.structuredData = ids;
  }
  return result;
}

/** @internal インスタンスの検証に使う部品の外形（外枠のタグと公開 props の field）。 */
export type ComponentShape = { readonly tag: ElementTag; readonly props: ReadonlyMap<string, ComponentPropField> };
/** @internal 文書の body と部品の root で共有する検証状態。ノード数と文字数は usage へ合算する。 */
export type NodeContext = {
  readonly blocks: BlockContracts;
  /** parsePageDocument は正規化コピーを返す。編集直後の検証では入力を再利用する。 */
  readonly copy?: boolean;
  /** 共通枠の開閉操作に限り、form 外の type=button を許可する。 */
  readonly allowStandaloneButtons?: boolean;
  /** ノード数の上限。省略は保存する文書の上限。 */
  readonly nodeLimit?: number;
  readonly tokens: Record<string, DesignToken>;
  /** インスタンスの style は部品ライブラリと文書の tokens を重ねて検証する。 */
  readonly instanceTokens: Record<string, DesignToken>;
  /** 文書の文字スタイル。部品の root では持たない。 */
  readonly textStyles?: Readonly<Record<string, TextStyle>>;
  readonly components: ReadonlyMap<string, ComponentShape> | undefined;
  readonly ids: Set<string>;
  readonly htmlIds: Set<string>;
  readonly formLabels: Map<string, { path: string; insideForm: boolean }>;
  readonly formControls: { id?: string; accessibleName?: string; path: string; insideForm: boolean; externalLabel?: boolean; wrappedLabel?: boolean }[];
  readonly usage: { nodes: number; text: number; itemLists?: true };
};
/** @internal form control と label の文書全体参照を検査する。 */
export function validateFormReferences(context: NodeContext): void {
  for (const control of context.formControls) {
    const label = control.id ? context.formLabels.get(control.id) : undefined;
    if (!control.accessibleName && !control.wrappedLabel && (!label || label.insideForm !== control.insideForm || !control.insideForm && !control.externalLabel)) fail(control.path, "form control requires an accessible label");
  }
  for (const [id, label] of context.formLabels) if (!context.formControls.some((control) => control.id === id && control.insideForm === label.insideForm && (label.insideForm || control.externalLabel))) fail(label.path, "label target is not a form control");
}
/** list は一覧（itemList）のテンプレートの中にあるとき、その一覧の ID。 */
type ConditionalNode = { readonly id: string; readonly path: string; readonly tag?: ElementTag; readonly style?: NodeStyle; readonly list?: string };
function validateStateTarget(state: StateName, target: ConditionalNode, path: string): void {
  if (state === "checked" && target.tag !== "input") fail(path, "checked state requires an input");
  if (state === "open" && target.tag !== "details") fail(path, "open state requires details");
  if (state === "disabled" && (!target.tag || !disabledTags.has(target.tag))) fail(path, "disabled state requires a form control");
}
/** 擬似要素と when は全ノードを読んだ後で、void 制約と文書内参照をまとめて検査する。 */
export function validateConditionalStyles(nodes: readonly PageNode[], components: ReadonlyMap<string, ComponentShape> | undefined, rootPath = "$.body"): void {
  const entries: ConditionalNode[] = [];
  const visit = (children: readonly PageNode[], path: string, list: string | undefined) => children.forEach((node, index) => {
    if (node.type === "text") return;
    const at = `${path}[${index}]`, tag = node.type === "element" ? node.tag : node.type === "instance" ? components?.get(node.component)?.tag : undefined;
    entries.push({ id: node.id, path: at, ...(tag ? { tag } : {}), ...(node.style ? { style: node.style } : {}), ...(list === undefined ? {} : { list }) });
    if (node.type === "element") visit(node.children, `${at}.children`, node.itemList ? node.id : list);
  });
  visit(nodes, rootPath, undefined);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (const entry of entries) {
    if (entry.style?.pseudo && entry.tag && voidTags.has(entry.tag)) fail(`${entry.path}.style.pseudo`, "void elements cannot have pseudo layers");
    for (const state of Object.keys(entry.style?.states ?? {}) as StateName[]) validateStateTarget(state, entry, `${entry.path}.style.states.${state}`);
    for (const [pseudo, layer] of Object.entries(entry.style?.pseudo ?? {})) {
      for (const state of Object.keys(layer?.states ?? {}) as StateName[]) validateStateTarget(state, entry, `${entry.path}.style.pseudo.${pseudo}.states.${state}`);
    }
    for (const [index, when] of (entry.style?.when ?? []).entries()) {
      const at = `${entry.path}.style.when[${index}]`;
      if ("media" in when) {
        if (when.pseudo && !entry.style?.pseudo?.[when.pseudo]) fail(`${at}.pseudo`, "conditional style requires its pseudo layer");
        continue;
      }
      const target = byId.get(when.node);
      if (!target) fail(`${at}.node`, "conditional style target does not exist");
      // 一覧の行は公開時に複製され ID が変わるので、テンプレートの中は同じテンプレートの中からだけ指せる。
      if (target.list !== undefined && target.list !== entry.list) fail(`${at}.node`, "conditional style cannot target a static list template from outside");
      if (when.state) validateStateTarget(when.state, target, `${at}.state`);
      if (when.pseudo && !entry.style?.pseudo?.[when.pseudo]) fail(`${at}.pseudo`, "conditional style requires its pseudo layer");
    }
  }
}
/** @internal */
export const reservedPropNames: readonly string[] = ["__proto__", "prototype", "constructor"];
/** @internal */
export const isElementTag = (value: unknown): value is ElementTag => typeof value === "string" && tags.has(value);
/** @internal */
export function componentShapes(library: ComponentLibrary): Map<string, ComponentShape> {
  return new Map(library.components.map((component): [string, ComponentShape] =>
    [component.id, { tag: component.root.tag, props: new Map(Object.entries(component.props ?? {}).map(([name, prop]) => [name, prop.field])) }]));
}
function instanceProps(value: unknown, shape: ComponentShape, path: string): { props?: Record<string, string> } {
  if (value === undefined) return {};
  const source = record(value, path), props: Record<string, string> = {};
  if (Object.keys(source).length > COMPONENT_LIMITS.instanceProps) fail(path, "too many instance props");
  for (const [name, raw] of Object.entries(source)) {
    identifier(name, path);
    if (reservedPropNames.includes(name)) fail(path, "reserved prop name");
    // 公開をやめた名前の値も保持するため、文字列としてだけ検証する。
    const field = shape.props.get(name), at = `${path}.${name}`;
    if (field === "href" || field === "src") {
      if (field === "href") {
        if (!isSafePublicLink(raw)) fail(at, "unsafe URL");
      } else if (!isSafePublicUrl(raw)) fail(at, "unsafe URL");
      props[name] = raw;
    } else props[name] = string(raw, at, field === "alt" ? 2048 : 4096);
  }
  return { props };
}
const nonBlank = (value: unknown) => typeof value === "string" && value.length <= 200 && !!value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
/** @internal registry は信頼できるコードだが、selector と UI に出す slot 宣言の形だけは確かめる。 */
export function blockSlots(contract: BlockContract, at: string): Readonly<Record<string, BlockSlot>> {
  const slots = contract.slots ?? {};
  for (const [name, slot] of Object.entries(slots)) {
    const textProp = slot.text === undefined || Object.hasOwn(contract.props, slot.text) && contract.props[slot.text]!.type === "string";
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(name) || reservedPropNames.includes(name) || !nonBlank(slot.label) || !textProp ||
        slot.style !== undefined && (!Array.isArray(slot.style) || !slot.style.every(isStyleProperty)) ||
        slot.data !== undefined && (!nonBlank(slot.data.reason) || !nonBlank(slot.data.source))) fail(`${at}.block`, "invalid block slot contract");
  }
  return slots;
}
/** 宣言された領域に、その領域で許可されたプロパティだけを指定できる。 */
function slotStyles(value: unknown, contract: BlockContract, tokens: Record<string, DesignToken>, at: string): { slots?: Record<string, NodeStyle> } {
  const declared = blockSlots(contract, at);
  if (value === undefined) return {};
  const source = record(value, `${at}.slots`), slots: Record<string, NodeStyle> = {};
  for (const [name, raw] of Object.entries(source)) {
    const path = `${at}.slots.${name}`;
    if (!Object.hasOwn(declared, name)) fail(path, "unknown block slot");
    // 状態・登場・幅別の非表示・文字スタイルは領域では使えない。
    const style = parseStyle(raw, tokens, path, {}, false), allowed: readonly string[] = declared[name]!.style ?? [];
    for (const declarations of [style.base ?? {}, ...(style.responsive ?? []).map((entry) => entry.declarations)]) {
      if (Object.keys(declarations).some((property) => !allowed.includes(property))) fail(path, "style not allowed in this slot");
    }
    slots[name] = style;
  }
  return { slots };
}

/** @internal 文書の body と部品の root を同じ規則で検証し、新しいノードを返す。 */
export function parseNodes(input: unknown, path: string, context: NodeContext, depth = 0, parent?: string, insideLink = false, inline = false, insideForm = false, ancestorInteraction?: ElementInteraction["type"], insideLabel = false): PageNode[] {
  if (!Array.isArray(input)) fail(path, "expected node array");
  if (depth > 48 || input.length > (context.nodeLimit ?? NODE_LIMIT)) fail(path, "document exceeds limits");
  if (context.copy === false) {
    input.forEach((raw, index) => { parseNode(raw, `${path}[${index}]`, context, depth, parent, insideLink, inline, insideForm, ancestorInteraction, insideLabel); });
    return input as PageNode[];
  }
  return input.map((raw, index) => parseNode(raw, `${path}[${index}]`, context, depth, parent, insideLink, inline, insideForm, ancestorInteraction, insideLabel));
}
export const PAGE_NODE_NAME_MAX_LENGTH = 80;
export const PAGE_NODE_NAME_CONTROL_PATTERN = "[\\u0000-\\u001F\\u007F-\\u009F]";
const pageNodeNameControl = new RegExp(PAGE_NODE_NAME_CONTROL_PATTERN, "u");
export function parsePageNodeName(value: unknown, at: string): string {
  if (typeof value !== "string" || !value.length || value.length > 2 * PAGE_NODE_NAME_MAX_LENGTH || [...value].length > PAGE_NODE_NAME_MAX_LENGTH || pageNodeNameControl.test(value)) fail(at, "invalid node name");
  return value;
}

/** @internal depth はノードを含む配列の深さ。 */
export function parseNode(raw: unknown, at: string, context: NodeContext, depth = 0, parent?: string, insideLink = false, inline = false, insideForm = false, ancestorInteraction?: ElementInteraction["type"], insideLabel = false): PageNode {
  const node = record(raw, at), { blocks, tokens, ids, htmlIds, usage } = context;
  if (++usage.nodes > (context.nodeLimit ?? NODE_LIMIT)) fail(at, "too many nodes");
  if (node.type === "text") {
    keys(node, ["type", "text"], at);
    const text = string(node.text, `${at}.text`, 100000);
    usage.text += text.length;
    if (usage.text > 1000000) fail(at, "too much text");
    if (["ul", "ol", "dl", "picture", "select", "table", "colgroup", "thead", "tbody", "tfoot", "tr", "svg", "g", ...svgShapeTags].includes(parent ?? "") && text.trim()) fail(at, "text not allowed in this parent");
    return context.copy === false ? node as unknown as PageNode : { type: "text", text };
  }
  if (node.type === "instance" && !context.components) fail(at, "component instance requires a component library");
  if (node.type !== "element" && node.type !== "component" && node.type !== "instance") fail(`${at}.type`, "unknown node type");
  keys(node, node.type === "element" ? ["type", "id", "name", "tag", "formCompletionPageId", "asset", "icon", "embed", "interaction", "itemList", "attrs", "style", "children"] : node.type === "component" ? ["type", "id", "name", "block", "props", "style", "slots"] : ["type", "id", "name", "component", "props", "style"], at);
  const name = node.name === undefined ? {} : { name: parsePageNodeName(node.name, `${at}.name`) };
  const id = identifier(node.id, `${at}.id`);
  if (ids.has(id)) fail(`${at}.id`, "duplicate node ID");
  ids.add(id);
  const style = node.style === undefined ? {} : { style: parseStyle(node.style, node.type === "instance" ? context.instanceTokens : tokens, `${at}.style`, context.textStyles) };
  // 本文の要素の見た目は、CMS の本文を入れられる要素（rich-text の結び付け先と同じ要素）だけが持てる。
  if (style.style?.richText && !(node.type === "element" && typeof node.tag === "string" && richTextStyleTags.includes(node.tag))) fail(`${at}.style.richText`, "rich text styles require a div, section or article element");
  const constrainedParent = parent === "ul" || parent === "ol" ? ["li"] : parent === "dl" ? ["dt", "dd"] : parent === "picture" ? ["source", "img"] : parent === "select" ? ["option"]
    : parent === "table" ? ["caption", "colgroup", "thead", "tbody", "tfoot"] : parent === "colgroup" ? ["col"]
    : ["thead", "tbody", "tfoot"].includes(parent ?? "") ? ["tr"] : parent === "tr" ? ["th", "td"]
    : parent === "svg" || parent === "g" ? [...svgGraphicTags] : undefined;
  if (node.type === "instance") {
    const component = identifier(node.component, `${at}.component`), shape = context.components?.get(component);
    if (!shape) fail(`${at}.component`, "unknown component");
    // 展開後の root と同じ入れ子規則。内側の規則は展開後の文書で検証する。
    if (inline && !phrasing.has(shape.tag) || constrainedParent && !constrainedParent.includes(shape.tag) || svgTags.has(parent ?? "") || insideLink && interactive.has(shape.tag) || shape.tag === "summary" && parent !== "details") fail(at, "invalid HTML content nesting");
    const props = instanceProps(node.props, shape, `${at}.props`);
    return context.copy === false ? node as unknown as PageNode : { type: "instance", id, ...name, component, ...props, ...style };
  }
  if (node.type === "component") {
    if (inline || constrainedParent) fail(at, "component requires a flow content parent");
    const block = identifier(node.block, `${at}.block`);
    if (!Object.hasOwn(blocks, block)) fail(`${at}.block`, "unregistered block");
    const contract = blocks[block]!;
    const sourceProps = record(node.props, `${at}.props`), props: Record<string, PublicPropValue> = {};
    keys(sourceProps, Object.keys(contract.props), `${at}.props`);
    for (const [name, rule] of Object.entries(contract.props)) {
      if (["__proto__", "prototype", "constructor", "key", "ref", "children", "dangerouslySetInnerHTML"].includes(name) || /^on/i.test(name)) fail(`${at}.props`, "unsafe prop contract");
      if (!Object.hasOwn(sourceProps, name)) {
        if (rule.required) fail(`${at}.props.${name}`, "required prop missing");
      } else props[name] = prop(sourceProps[name], rule, `${at}.props.${name}`);
    }
    const slots = slotStyles(node.slots, contract, tokens, at);
    return context.copy === false ? node as unknown as PageNode : { type: "component", id, ...name, block, props, ...style, ...slots };
  }
  if (!isElementTag(node.tag)) fail(`${at}.tag`, "unsupported element");
  const tag = node.tag;
  if (insideLabel && interactive.has(tag) && !["input", "textarea", "select"].includes(tag)) fail(at, "interactive element inside label");
  if (node.formCompletionPageId !== undefined && tag !== "form") fail(`${at}.formCompletionPageId`, "only form can have a completion page");
  const formCompletion = node.formCompletionPageId === undefined ? {} : { formCompletionPageId: identifier(node.formCompletionPageId, `${at}.formCompletionPageId`) };
  if (inline && !phrasing.has(tag) || constrainedParent && !constrainedParent.includes(tag) || insideLink && interactive.has(tag)) fail(at, "invalid HTML content nesting");
  if (["caption", "colgroup", "thead", "tbody", "tfoot"].includes(tag) && parent !== "table" || tag === "col" && parent !== "colgroup" || tag === "tr" && !["thead", "tbody", "tfoot"].includes(parent ?? "") || ["th", "td"].includes(tag) && parent !== "tr") fail(at, "invalid table content nesting");
  if (tag !== "svg" && svgTags.has(tag) && parent !== "svg" && parent !== "g") fail(at, "SVG graphics require an svg parent");
  if (tag === "form" && insideForm) fail(at, "forms cannot be nested");
  const buttonAttrs = node.attrs && typeof node.attrs === "object" && !Array.isArray(node.attrs) ? node.attrs as Record<string, unknown> : undefined;
  const standaloneButton = tag === "button" && (buttonAttrs?.type === "button" || context.allowStandaloneButtons && buttonAttrs?.type !== "submit");
  const standaloneChoice = tag === "input" && ["checkbox", "radio"].includes(String(buttonAttrs?.type)) && !Object.hasOwn(buttonAttrs ?? {}, "name");
  // 公開済み CMS 一覧の検索と範囲の絞り込みは送信しないため、検索・数値・日付の欄は form の外に置ける。accessible name は通常どおり必須。
  const standaloneSearch = tag === "input" && ["search", "number", "date"].includes(String(buttonAttrs?.type));
  if (["label", "input", "textarea", "select", "button", "fieldset"].includes(tag) && !insideForm && tag !== "label" && !standaloneButton && !standaloneChoice && !standaloneSearch
    && !(tag === "button" && ancestorInteraction === "video-toggle")) fail(at, "form control requires a form parent");
  if (tag === "option" && parent !== "select") fail(at, "option requires select parent");
  if (tag === "legend" && parent !== "fieldset") fail(at, "legend requires fieldset parent");
  if (tag === "summary" && parent !== "details") fail(at, "summary must be the first child of details");
  if (tag === "source" && parent !== "picture") fail(at, "source requires a picture parent");
  if (node.asset !== undefined && tag !== "img" && tag !== "video" && !(tag === "source" && parent === "picture")) fail(`${at}.asset`, "only img, video, or picture source can reference an asset");
  if (node.icon !== undefined && (tag !== "span" || !isIconName(node.icon))) fail(`${at}.icon`, "unsupported built-in icon");
  if (node.embed !== undefined && tag !== "div") fail(`${at}.embed`, "only div can contain a standard embed");
  let interaction: { interaction?: ElementInteraction } = {};
  let carouselInput: Record<string, unknown> | undefined;
  if (node.interaction !== undefined) {
    const descriptor = record(node.interaction, `${at}.interaction`);
    if (tag !== "div" || node.asset !== undefined || node.icon !== undefined || node.embed !== undefined || ancestorInteraction === "loop-box") fail(`${at}.interaction`, "unsupported interaction descriptor");
    if (descriptor.type === "video-toggle") {
      keys(descriptor, ["type"], `${at}.interaction`);
      interaction = { interaction: { type: "video-toggle" } };
    } else if (descriptor.type === "loop-box") {
      keys(descriptor, ["type", "speed", "pauseOnHover"], `${at}.interaction`);
      if (typeof descriptor.speed !== "number" || !Number.isFinite(descriptor.speed) || descriptor.speed < 0 || descriptor.speed > 1000) fail(`${at}.interaction.speed`, "speed must be between 0 and 1000 px/sec");
      if (typeof descriptor.pauseOnHover !== "boolean") fail(`${at}.interaction.pauseOnHover`, "expected boolean");
      interaction = { interaction: { type: "loop-box", speed: descriptor.speed, pauseOnHover: descriptor.pauseOnHover } };
    } else if (descriptor.type === "carousel" && ancestorInteraction !== "carousel") {
      keys(descriptor, ["type", "binding"], `${at}.interaction`);
      carouselInput = record(descriptor.binding, `${at}.interaction.binding`);
    } else fail(`${at}.interaction`, "unsupported interaction descriptor");
  }
  const asset = node.asset === undefined ? {} : { asset: parseAssetReference(node.asset, `${at}.asset`) };
  const icon = node.icon === undefined ? {} : { icon: node.icon };
  const embed = node.embed === undefined ? {} : { embed: parseEmbedDescriptor(node.embed, `${at}.embed`) };
  const attrs = node.attrs === undefined ? {} : { attrs: attributes(node.attrs, tag, `${at}.attrs`, !!asset.asset, insideForm) };
  const htmlId = attrs.attrs?.id;
  if (typeof htmlId === "string") {
    if (htmlIds.has(htmlId)) fail(`${at}.attrs.id`, "duplicate HTML ID");
    htmlIds.add(htmlId);
  }
  if (tag === "label" && typeof attrs.attrs?.htmlFor === "string") context.formLabels.set(attrs.attrs.htmlFor, { path: `${at}.attrs.htmlFor`, insideForm });
  if (["input", "textarea", "select"].includes(tag) && !(tag === "input" && attrs.attrs?.type === "submit")) context.formControls.push({
    ...(typeof htmlId === "string" ? { id: htmlId } : {}),
    ...([attrs.attrs?.["aria-label"], attrs.attrs?.title].find((value) => typeof value === "string" && value.trim()) ? { accessibleName: String([attrs.attrs?.["aria-label"], attrs.attrs?.title].find((value) => typeof value === "string" && value.trim())) } : {}),
    ...(!insideForm && tag === "input" && ["checkbox", "radio"].includes(String(attrs.attrs?.type)) && !Object.hasOwn(attrs.attrs ?? {}, "name") ? { externalLabel: true } : {}),
    ...(insideLabel ? { wrappedLabel: true } : {}), path: at, insideForm
  });
  if (tag === "img" && !attrs.attrs) fail(at, "img requires attributes");
  if (tag === "video" && !attrs.attrs) fail(at, "video requires attributes");
  if (node.icon !== undefined && (attrs.attrs?.role !== "img" || typeof attrs.attrs["aria-label"] !== "string" || !attrs.attrs["aria-label"].trim() || attrs.attrs["aria-hidden"] === "true")) fail(at, "icon requires role img and aria-label");
  const children = parseNodes(node.children, `${at}.children`, context, depth + 1, tag, insideLink || interactive.has(tag) && tag !== "details" && tag !== "label", tag !== "svg" && (inline || phrasingParents.has(tag)), insideForm || tag === "form", carouselInput ? "carousel" : interaction.interaction?.type ?? ancestorInteraction, insideLabel || tag === "label");
  if (carouselInput) {
    const path = `${at}.interaction.binding`, nodes = new Map<string, ElementNode>();
    const collect = (input: readonly PageNode[]) => {
      for (const child of input) {
        if (child.type !== "element") continue;
        nodes.set(child.id, child);
        collect(child.children);
      }
    };
    collect(children);
    const binding = parseCarouselBinding(carouselInput, nodes, path, true);
    const direct = new Set(children.flatMap((child) => child.type === "element" && ["div", "article", "section"].includes(child.tag) ? [child.id] : []));
    if (binding.slideIds.some((id) => !direct.has(id))) fail(path, "carousel slides must be direct flow children");
    const dataLists: ElementNode[] = [];
    const collectDataLists = (input: readonly PageNode[]) => {
      for (const child of input) if (child.type === "element") {
        if (child.tag === "div" && child.itemList) dataLists.push(child);
        collectDataLists(child.children);
      }
    };
    collectDataLists(children);
    if (dataLists.length) {
      const marker = dataLists[0];
      if (dataLists.length !== 1 || binding.slideIds.length !== 1 || binding.slideIds[0] !== marker?.id || !children.includes(marker!)) {
        fail(path, "carousel static data must be its single direct slide binding");
      }
    }
    nodes.clear();
    collect(children.filter((child) => child.type !== "element" || !binding.slideIds.includes(child.id)));
    for (const id of [...(binding.previousIds ?? []), ...(binding.nextIds ?? []), ...(binding.playPauseIds ?? [])]) {
      const control = nodes.get(id);
      if (control?.tag !== "a" || typeof control.attrs?.href !== "string" || !control.attrs.href.startsWith("#")) fail(path, "carousel control must be a fragment link outside the slides");
    }
    interaction = { interaction: { type: "carousel", binding } };
  }
  if (voidTags.has(tag) && children.length) fail(at, "void element cannot have children");
  if (svgShapeTags.has(tag) && children.length) fail(at, "SVG shape cannot have children");
  if ((tag === "video" || node.icon !== undefined || node.embed !== undefined) && children.length) fail(at, "media element cannot have children");
  if (tag === "label" && !children.some((child) => child.type === "text" ? !!child.text.trim() : true)) fail(at, "label requires text");
  if (tag === "label") {
    let controls = 0, caption = false;
    const inspectLabel = (nodes: readonly PageNode[]): void => {
      for (const child of nodes) {
        if (child.type === "text") { if (child.text.trim()) caption = true; }
        else if (child.type === "element") {
          if (["input", "textarea", "select"].includes(child.tag)) controls++;
          else inspectLabel(child.children);
        }
      }
    };
    inspectLabel(children);
    if (controls > 1 || controls && !caption && typeof attrs.attrs?.["aria-label"] !== "string") fail(at, "wrapped label requires one control and a caption");
  }
  if (tag === "button" && !children.some((child) => child.type === "text" ? !!child.text.trim() : true) && typeof attrs.attrs?.["aria-label"] !== "string") fail(at, "button requires an accessible caption");
  if (tag === "option" && (!children.length || children.some((child) => child.type !== "text") || !children.some((child) => child.type === "text" && child.text.trim()))) fail(at, "option requires text");
  if (tag === "select" && !children.some((child) => child.type === "element" && child.tag === "option")) fail(at, "select requires options");
  if (tag === "fieldset") {
    const legends = children.flatMap((child, index) => child.type === "element" && child.tag === "legend" ? [index] : []);
    if (legends.length !== 1 || legends[0] !== 0) fail(`${at}.children`, "fieldset requires one first legend");
    const radios = children.filter((child): child is ElementNode => child.type === "element" && child.tag === "input" && child.attrs?.type === "radio");
    if (!radios.length || children.slice(1).some((child) => child.type !== "element" || child.tag !== "label" && !(child.tag === "input" && child.attrs?.type === "radio")) ||
        radios.some((radio) => radio.attrs?.name !== attrs.attrs?.name)) fail(`${at}.children`, "fieldset requires one named radio group");
  }
  if (tag === "details") {
    const summaries = children.flatMap((child, index) => (child.type === "element" ? child.tag : child.type === "instance" ? context.components!.get(child.component)!.tag : "") === "summary" ? [index] : []);
    if (summaries.length > 1 || summaries.length === 1 && summaries[0] !== 0) fail(`${at}.children`, "summary must be the first child of details");
  }
  if (tag === "picture") {
    const childTags = children.flatMap((child) => child.type === "element" ? [child.tag] : child.type === "instance" ? [context.components!.get(child.component)!.tag] : []);
    if (childTags[childTags.length - 1] !== "img" || childTags.filter((childTag) => childTag === "img").length !== 1) {
      fail(`${at}.children`, "picture requires source elements followed by one img");
    }
  }
  if (tag === "table") {
    const childTags = children.flatMap((child) => child.type === "element" ? [child.tag] : child.type === "instance" ? [context.components!.get(child.component)!.tag] : []);
    if (childTags.filter((childTag) => childTag === "caption").length > 1 || childTags.filter((childTag) => childTag === "thead").length > 1 || childTags.filter((childTag) => childTag === "tfoot").length > 1) fail(`${at}.children`, "table sections must be unique");
    const rank = (childTag: ElementTag): number => childTag === "caption" ? 0 : childTag === "colgroup" ? 1 : childTag === "thead" ? 2 : childTag === "tbody" ? 3 : 4;
    if (childTags.some((childTag, index) => index > 0 && rank(childTag) < rank(childTags[index - 1]!))) fail(`${at}.children`, "table children are out of order");
    const headerIds = new Set<string>(), headerReferences: { value: string; path: string }[] = [];
    const collectTableCells = (nodes: readonly PageNode[], path: string): void => nodes.forEach((child, index) => {
      if (child.type !== "element") return;
      const childPath = `${path}[${index}]`;
      if (child.tag === "table") return;
      if (child.tag === "th" && typeof child.attrs?.id === "string") headerIds.add(child.attrs.id);
      if ((child.tag === "th" || child.tag === "td") && typeof child.attrs?.headers === "string") headerReferences.push({ value: child.attrs.headers, path: `${childPath}.attrs.headers` });
      collectTableCells(child.children, `${childPath}.children`);
    });
    collectTableCells(children, `${at}.children`);
    for (const reference of headerReferences) if (reference.value.split(" ").some((id) => !headerIds.has(id))) fail(reference.path, "table headers must reference th elements in the same table");
    const caption = children.find((child): child is ElementNode => child.type === "element" && child.tag === "caption");
    const containsTable = (nodes: readonly PageNode[]): boolean => nodes.some((child) => child.type === "element" && (child.tag === "table" || containsTable(child.children)));
    if (caption && containsTable(caption.children)) fail(`${at}.children`, "caption cannot contain a table");
  }
  if (tag === "colgroup" && !children.some((child) => child.type === "element" && child.tag === "col" || child.type === "instance" && context.components!.get(child.component)!.tag === "col")) fail(`${at}.children`, "colgroup requires col children");
  if (["thead", "tbody", "tfoot"].includes(tag) && !children.some((child) => child.type === "element" && child.tag === "tr" || child.type === "instance" && context.components!.get(child.component)!.tag === "tr")) fail(`${at}.children`, `${tag} requires rows`);
  if (tag === "tr" && !children.some((child) => child.type === "element" && ["th", "td"].includes(child.tag) || child.type === "instance" && ["th", "td"].includes(context.components!.get(child.component)!.tag))) fail(`${at}.children`, "tr requires cells");
  if (interaction.interaction?.type === "video-toggle") {
    const [video, button] = children;
    if (children.length !== 2 || video?.type !== "element" || video.tag !== "video" || button?.type !== "element" || button.tag !== "button" ||
        video.attrs?.controls === false || button.attrs?.type !== "button" || button.children.length !== 1 || button.children[0]?.type !== "text") fail(`${at}.children`, "video-toggle requires one controlled video followed by one text button");
  }
  if (interaction.interaction?.type === "loop-box" && !children.length) fail(`${at}.children`, "loop-box requires content");
  let itemList = {};
  if (node.itemList !== undefined) {
    const carouselList = tag === "div";
    if (!carouselList && tag !== "ul" && tag !== "ol") fail(`${at}.itemList`, "static list requires ul, ol, or a carousel data div");
    if (carouselList && ancestorInteraction !== "carousel") fail(`${at}.itemList`, "div static list is only supported as carousel data");
    const templateTag = carouselList ? "div" : "li";
    if (children.length !== 1 || children[0]?.type !== "element" || children[0].tag !== templateTag) fail(`${at}.children`, `static list requires one ${templateTag} template`);
    const parsed = parseItemList(node.itemList, `${at}.itemList`, children[0], tokens);
    if (carouselList && (parsed.rows.length < CAROUSEL_ITEM_LIST_ROW_LIMITS.min || parsed.rows.length > CAROUSEL_ITEM_LIST_ROW_LIMITS.max)) {
      fail(`${at}.itemList.rows`, `carousel static list requires ${CAROUSEL_ITEM_LIST_ROW_LIMITS.min}-${CAROUSEL_ITEM_LIST_ROW_LIMITS.max} rows`);
    }
    itemList = { itemList: parsed };
    context.usage.itemLists = true;
  }
  return context.copy === false ? node as unknown as PageNode : { type: "element", id, ...name, tag, ...formCompletion, ...asset, ...icon, ...embed, ...interaction, ...itemList, ...attrs, ...style, children };
}

export type PageParseOptions = {
  /** parseComponentLibrary で検証済みの同じサイトのライブラリ。インスタンスを含む文書の検証に必須。 */
  components?: ComponentLibrary;
  /** 同じサイトの設定。継承値は返すページ JSON に混ぜない。 */
  siteStyles?: SiteStyles;
  /** 共通枠の開閉操作だけで使う。送信ボタンや通常ページの form 契約は緩めない。 */
  allowStandaloneButtons?: boolean;
  /** @internal 部品ライブラリ単体の構造検査。サイト keyframes と組み合わせた保存境界で改めて参照を検査する。 */
  allowUndefinedAnimationNames?: boolean;
  /** @internal CMS の一覧を展開した後の公開・プレビュー用の文書。ノード数の上限を上げる。保存する文書には使わない。 */
  projected?: boolean;
};
function validateAnimationReferences(nodes: readonly PageNode[], definitions: Readonly<Record<string, unknown>>, path: string): void {
  const declarations = (values: NodeStyle["base"], at: string) => {
    if (values?.animationName === undefined) return;
    for (const name of parseAnimationNames(values.animationName, `${at}.animationName`)) if (name !== "none" && !Object.hasOwn(definitions, name)) fail(`${at}.animationName`, "unknown animation name");
  };
  const style = (value: NodeStyle | undefined, at: string): void => {
    if (!value) return;
    declarations(value.base, `${at}.base`);
    value.responsive?.forEach((entry, index) => declarations(entry.declarations, `${at}.responsive[${index}].declarations`));
    for (const [state, values] of Object.entries(value.states ?? {})) declarations(values, `${at}.states.${state}`);
    for (const [pseudo, layer] of Object.entries(value.pseudo ?? {})) {
      declarations(layer.base, `${at}.pseudo.${pseudo}.base`);
      layer.responsive?.forEach((entry, index) => declarations(entry.declarations, `${at}.pseudo.${pseudo}.responsive[${index}].declarations`));
      for (const [state, values] of Object.entries(layer.states ?? {})) declarations(values, `${at}.pseudo.${pseudo}.states.${state}`);
    }
    value.when?.forEach((entry, index) => declarations(entry.declarations, `${at}.when[${index}].declarations`));
    for (const [part, nested] of Object.entries(value.richText ?? {})) style(nested, `${at}.richText.${part}`);
  };
  nodes.forEach((node, index) => {
    if (node.type === "text") return;
    const at = `${path}[${index}]`;
    style(node.style, `${at}.style`);
    if (node.type === "component") for (const [slot, nested] of Object.entries(node.slots ?? {})) style(nested, `${at}.slots.${slot}`);
    if (node.type === "element") validateAnimationReferences(node.children, definitions, `${at}.children`);
  });
}
/**
 * 外部 JSON を検証し、未知フィールドを捨てずに拒否して新しい文書を返す。
 * インスタンスは展開せずに返すが、展開後の文書も検証し、その失敗は $.resolved 以下の位置で返す。
 */
function parsePageDocumentInternal(input: unknown, blocks: BlockContracts, options: PageParseOptions, copy: boolean, resolved = false): PageDocument {
  const source = record(input, "$"), library = options.components;
  keys(source, ["schemaVersion", "siteId", "pageId", "locale", "revision", "title", "meta", "tokens", "textStyles", "keyframes", "body"], "$");
  if (source.schemaVersion !== 1) fail("$.schemaVersion", "unsupported schema version");
  const siteId = identifier(source.siteId, "$.siteId"), pageId = identifier(source.pageId, "$.pageId");
  if (library && library.siteId !== siteId) fail("$.siteId", "component library belongs to another site");
  const locale = localeCode(source.locale, "$.locale");
  if (typeof source.revision !== "number" || !Number.isSafeInteger(source.revision) || source.revision < 1) fail("$.revision", "expected positive safe integer");
  const title = string(source.title, "$.title", 300);
  if (!title.trim()) fail("$.title", "title is required");
  const meta = source.meta === undefined ? {} : parsePageMeta(source.meta, "$.meta");
  const tokens = parseTokens(source.tokens, "$.tokens");
  const effectiveTokens = { ...parseSiteStyles(options.siteStyles ?? {}).tokens, ...tokens };
  const textStyles = source.textStyles === undefined ? undefined : parseTextStyles(source.textStyles, effectiveTokens, "$.textStyles");
  const keyframes = source.keyframes === undefined ? undefined : resolved
    ? parseKeyframes(source.keyframes, effectiveTokens, "$.keyframes", 128, 1024)
    : parseKeyframes(source.keyframes, effectiveTokens, "$.keyframes");
  const effective = mergeSiteStyles({ tokens, ...(textStyles ? { textStyles } : {}), ...(keyframes ? { keyframes } : {}) }, options.siteStyles);
  const nodeLimit = options.projected ? PROJECTED_NODE_LIMIT : NODE_LIMIT;
  const context: NodeContext = {
    blocks, copy, nodeLimit, ...(options.allowStandaloneButtons ? { allowStandaloneButtons: true } : {}), ...effective,
    instanceTokens: library ? { ...library.tokens, ...effective.tokens } : effective.tokens, components: library && componentShapes(library),
    ids: new Set(), htmlIds: new Set(), formLabels: new Map(), formControls: [], usage: { nodes: 0, text: 0 }
  };
  const parsedBody = parseNodes(source.body, "$.body", context);
  const document: PageDocument = copy
    ? { schemaVersion: 1, siteId, pageId, locale, revision: source.revision, title, ...(Object.keys(meta).length ? { meta } : {}), tokens, ...(textStyles ? { textStyles } : {}), ...(keyframes ? { keyframes } : {}), body: parsedBody }
    : { ...source, meta, tokens, ...(textStyles ? { textStyles } : {}), ...(keyframes ? { keyframes } : {}), body: parsedBody } as PageDocument;
  if (!options.allowUndefinedAnimationNames) validateAnimationReferences(document.body, effective.keyframes ?? {}, "$.body");
  validateFormReferences(context);
  validateConditionalStyles(parsedBody, context.components);
  if (context.usage.itemLists) projectItemLists(document, nodeLimit);
  if (library && instancesOf(document.body).length) {
    try {
      const expanded = expandDocument(resolvePageStyles(document, options.siteStyles), library, nodeLimit).document;
      const expandedOptions = { ...(options.siteStyles ? { siteStyles: options.siteStyles } : {}), ...(options.allowUndefinedAnimationNames ? { allowUndefinedAnimationNames: true } : {}),
        ...(options.projected ? { projected: true } : {}) };
      parsePageDocumentInternal(expanded, blocks, expandedOptions, copy, true);
    } catch (error) {
      if (error instanceof DocumentValidationError) throw new DocumentValidationError(`$.resolved${error.path.slice(1)}`, error.reason);
      throw error;
    }
  }
  return document;
}

/** Validate a trusted, already parsed editor document without building a normalized copy. */
export function validatePageDocument(input: unknown, blocks: BlockContracts = {}, options: PageParseOptions = {}): void {
  parsePageDocumentInternal(input, blocks, options, false);
}

/** Parse external JSON, rejecting unknown fields and returning a normalized, independent document. */
export function parsePageDocument(input: unknown, blocks: BlockContracts = {}, options: PageParseOptions = {}): PageDocument {
  return parsePageDocumentInternal(input, blocks, options, true);
}
