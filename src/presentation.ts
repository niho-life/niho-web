import { CAROUSEL_CONTROL_LIMIT, CAROUSEL_SLIDE_LIMIT, parseCarousel } from "./carousel.js";
import { parsePresentationLinks } from "./presentation-links.js";
import { blockSlots, parsePageDocument } from "./document.js";
import { cssForDocument, pageScope } from "./css.js";
import { parseResolvedAssets, type ResolvedAssetMap } from "./assets.js";
import { parseStyle, parseTokens } from "./style-values.js";
import { SITE_FONT_LIMITS, parseSiteFontFace, siteFontFaceCss } from "./site-fonts.js";
import type { BlockContracts, ComponentNode, ElementNode, PageDocument, PageNode, PublicPropValue, SitePresentation, SitePresentationExternalFrame, SitePresentationHostView, SitePresentationOverlay } from "./types.js";
import { fail, identifier, keys, line, localeCode, record } from "./validation-utils.js";

export const SITE_PRESENTATION_LIMITS = Object.freeze({ fonts: SITE_FONT_LIMITS.faces, sourcesPerFont: SITE_FONT_LIMITS.sourcesPerFont, versionLength: 256, unicodeRangeLength: SITE_FONT_LIMITS.unicodeRangeLength, overlays: 8, bindingsPerOverlay: 16, overlayLabelLength: 160,
  hostViews: 64, hostViewBytes: 5_000_000, hostViewNodes: 20_000, framesPerView: 8, carouselSlides: CAROUSEL_SLIDE_LIMIT, carouselControls: CAROUSEL_CONTROL_LIMIT });
const emptyCompactSharedSnapshot = (document: PageDocument): boolean => document.body.length === 0
  && Object.keys(document.tokens).length === 0 && document.meta === undefined && document.textStyles === undefined && document.keyframes === undefined;

function elements(document: PageDocument): Map<string, ElementNode> {
  const result = new Map<string, ElementNode>();
  const visit = (nodes: PageNode[]) => nodes.forEach((node) => {
    if (node.type === "component" || node.type === "instance") throw new Error("host view documents cannot contain components or instances");
    if (node.type === "element") { result.set(node.id, node); visit(node.children); }
  });
  visit(document.body);
  return result;
}

const propsKey = (block: string, props: Readonly<Record<string, PublicPropValue>>) => `${block}\n${JSON.stringify(Object.fromEntries(Object.entries(props).sort(([left], [right]) => left.localeCompare(right))))}`;

function normalizedBlockProps(block: string, input: unknown, siteId: string, locale: string, blocks: BlockContracts, path: string): Record<string, PublicPropValue> {
  const document = parsePageDocument({ schemaVersion: 1, siteId, pageId: "host-view-props", locale, revision: 1, title: "Host view props", tokens: {},
    body: [{ type: "component", id: "host-view-block", block, props: input }] }, blocks);
  const node = document.body[0] as ComponentNode;
  if (node.type !== "component") fail(path, "invalid host view props");
  return node.props;
}

function externalFrames(input: unknown, nodes: ReadonlyMap<string, ElementNode>, path: string): SitePresentationExternalFrame[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > SITE_PRESENTATION_LIMITS.framesPerView) fail(path, "too many external frames");
  const ids = new Set<string>();
  return input.map((raw, index) => {
    const at = `${path}[${index}]`, source = record(raw, at);
    keys(source, ["nodeId", "src", "title", "loading", "referrerPolicy", "allowFullScreen", "frameKey", "autoHeightMax"], at);
    const nodeId = identifier(source.nodeId, `${at}.nodeId`), node = nodes.get(nodeId);
    if (!node || node.tag !== "div" || node.children.length) fail(`${at}.nodeId`, "frame target must be an empty div");
    if (ids.has(nodeId)) fail(`${at}.nodeId`, "duplicate frame target");
    ids.add(nodeId);
    // Embed query strings may legitimately contain encoded spaces (for example a
    // Google Maps address). Keep the frame boundary HTTPS-only while rejecting
    // raw/encoded controls, markup delimiters, backslashes and credentials.
    const src = source.src;
    let frameUrl: URL | null = null, decoded = "";
    if (typeof src === "string" && src.length <= 2048 && !/[\s\u0000-\u001f\u007f\\<>"']/u.test(src)) {
      try { decoded = decodeURIComponent(src); frameUrl = new URL(src); } catch {}
    }
    if (typeof src !== "string" || !frameUrl || frameUrl.protocol !== "https:" || !frameUrl.hostname || frameUrl.username || frameUrl.password || /[\u0000-\u001f\u007f\\<>"']/u.test(decoded)) fail(`${at}.src`, "frame URL must be safe HTTPS");
    const title = line(source.title, `${at}.title`, 160);
    if (source.loading !== undefined && source.loading !== "lazy" && source.loading !== "eager") fail(`${at}.loading`, "invalid frame loading");
    if (source.referrerPolicy !== undefined && !["no-referrer", "no-referrer-when-downgrade", "strict-origin-when-cross-origin"].includes(String(source.referrerPolicy))) fail(`${at}.referrerPolicy`, "invalid referrer policy");
    if (source.allowFullScreen !== undefined && typeof source.allowFullScreen !== "boolean") fail(`${at}.allowFullScreen`, "invalid fullscreen flag");
    const frameKey = source.frameKey === undefined ? undefined : identifier(source.frameKey, `${at}.frameKey`);
    if (source.autoHeightMax !== undefined && (frameKey === undefined || typeof source.autoHeightMax !== "number" || !Number.isInteger(source.autoHeightMax) || source.autoHeightMax < 200 || source.autoHeightMax > 4000)) fail(`${at}.autoHeightMax`, "invalid auto height bound");
    return { nodeId, src, title,
      ...(source.loading === undefined ? {} : { loading: source.loading as "lazy" | "eager" }),
      ...(source.referrerPolicy === undefined ? {} : { referrerPolicy: source.referrerPolicy as NonNullable<SitePresentationExternalFrame["referrerPolicy"]> }),
      ...(source.allowFullScreen === undefined ? {} : { allowFullScreen: source.allowFullScreen }),
      ...(frameKey === undefined ? {} : { frameKey }),
      ...(source.autoHeightMax === undefined ? {} : { autoHeightMax: source.autoHeightMax }) };
  });
}

function slotBindings(input: unknown, block: string, blocks: BlockContracts, nodes: ReadonlyMap<string, ElementNode>, path: string): Record<string, string[]> {
  if (input === undefined) return {};
  const source = record(input, path), declared = blockSlots(blocks[block]!, path), result: Record<string, string[]> = {};
  keys(source, Object.keys(declared), path);
  const used = new Set<string>();
  for (const [name, raw] of Object.entries(source)) {
    if (!Array.isArray(raw) || !raw.length || raw.length > 128) fail(`${path}.${name}`, "invalid slot bindings");
    const ids = raw.map((id, index) => identifier(id, `${path}.${name}[${index}]`));
    if (new Set(ids).size !== ids.length || ids.some((id) => !nodes.has(id) || used.has(id))) fail(`${path}.${name}`, "unknown or duplicate slot binding");
    ids.forEach((id) => used.add(id)); result[name] = ids;
  }
  return result;
}

/** 外部 snapshot の presentation を対象ページへ固定して検証する。 */
export function parseSitePresentation(input: unknown, target: Pick<PageDocument, "siteId" | "locale"> & Partial<Pick<PageDocument, "pageId">>, blocks: BlockContracts = {}): SitePresentation {
  const source = record(input, "presentation");
  keys(source, ["schemaVersion", "siteId", "locale", "version", "reset", "tokens", "layout", "fonts", "shared", "compactSharedReferences", "overlays", "hostViews", "links"], "presentation");
  if (source.schemaVersion !== 1) fail("presentation.schemaVersion", "unsupported schema version");
  const siteId = identifier(source.siteId, "presentation.siteId"), locale = localeCode(source.locale, "presentation.locale");
  if (siteId !== target.siteId || locale !== target.locale) fail("presentation", "target mismatch");
  const version = line(source.version, "presentation.version", SITE_PRESENTATION_LIMITS.versionLength);
  if (source.reset !== "neutral-v1") fail("presentation.reset", "unsupported reset");
  const tokens = parseTokens(source.tokens, "presentation.tokens");
  const layout = source.layout === undefined ? undefined : parseStyle(source.layout, tokens, "presentation.layout", {}, false);
  if (!Array.isArray(source.fonts) || source.fonts.length > SITE_PRESENTATION_LIMITS.fonts) fail("presentation.fonts", "too many fonts");
  const fonts = source.fonts.map((value, index) => parseSiteFontFace(value, `presentation.fonts[${index}]`));
  const shared = record(source.shared, "presentation.shared");
  keys(shared, ["header", "footer"], "presentation.shared");
  const header = parsePageDocument(shared.header, blocks), footer = parsePageDocument(shared.footer, blocks);
  let compactSharedReferences: ("header" | "footer")[] | undefined;
  if (source.compactSharedReferences !== undefined) {
    const references = source.compactSharedReferences;
    if (!Array.isArray(references) || references.length > 2 || references.some((value) => value !== "header" && value !== "footer")
      || new Set(references).size !== references.length) fail("presentation.compactSharedReferences", "invalid compact shared references");
    compactSharedReferences = references as ("header" | "footer")[];
    if (compactSharedReferences.includes("header") && !emptyCompactSharedSnapshot(header)
      || compactSharedReferences.includes("footer") && !emptyCompactSharedSnapshot(footer)) {
      fail("presentation.compactSharedReferences", "compact shared reference must contain identity only");
    }
  }
  for (const [name, document] of [["header", header], ["footer", footer]] as const) {
    if (document.siteId !== siteId || document.locale !== locale) fail(`presentation.shared.${name}`, "target mismatch");
  }
  if (header.pageId === footer.pageId) fail("presentation.shared", "shared page IDs must be distinct");
  if (source.overlays !== undefined && (!Array.isArray(source.overlays) || source.overlays.length > SITE_PRESENTATION_LIMITS.overlays)) fail("presentation.overlays", "too many overlays");
  const documentIds = new Set([header.pageId, footer.pageId]), overlayIds = new Set<string>(), bindings = new Set<string>();
  const overlays = (source.overlays as unknown[] | undefined ?? []).map((value, index): SitePresentationOverlay => {
    const path = `presentation.overlays[${index}]`, overlay = record(value, path);
    keys(overlay, ["id", "label", "document", "triggerIds", "closeIds"], path);
    const id = identifier(overlay.id, `${path}.id`), label = line(overlay.label, `${path}.label`, SITE_PRESENTATION_LIMITS.overlayLabelLength);
    if (overlayIds.has(id) || bindings.has(id)) fail(`${path}.id`, "duplicate overlay ID or binding");
    overlayIds.add(id);
    const document = parsePageDocument(overlay.document, blocks);
    if (document.siteId !== siteId || document.locale !== locale) fail(`${path}.document`, "target mismatch");
    if (documentIds.has(document.pageId)) fail(`${path}.document.pageId`, "shared page IDs must be distinct");
    documentIds.add(document.pageId);
    const parseBindings = (input: unknown, name: "triggerIds" | "closeIds") => {
      const at = `${path}.${name}`;
      if (!Array.isArray(input) || !input.length || input.length > SITE_PRESENTATION_LIMITS.bindingsPerOverlay) fail(at, "invalid bindings");
      return input.map((binding, bindingIndex) => {
        const result = identifier(binding, `${at}[${bindingIndex}]`);
        if (overlayIds.has(result) || bindings.has(result)) fail(`${at}[${bindingIndex}]`, "duplicate binding");
        bindings.add(result);
        return result;
      });
    };
    const triggerIds = parseBindings(overlay.triggerIds, "triggerIds"), closeIds = parseBindings(overlay.closeIds, "closeIds");
    return { id, label, document, triggerIds, closeIds };
  });
  if (source.hostViews !== undefined && (!Array.isArray(source.hostViews) || source.hostViews.length > SITE_PRESENTATION_LIMITS.hostViews || JSON.stringify(source.hostViews).length > SITE_PRESENTATION_LIMITS.hostViewBytes)) fail("presentation.hostViews", "host views exceed limits");
  let hostViewNodes = 0;
  const viewIds = new Set<string>(), viewKeys = new Set<string>();
  const hostViews = (source.hostViews as unknown[] | undefined ?? []).map((raw, index): SitePresentationHostView => {
    const path = `presentation.hostViews[${index}]`, view = record(raw, path);
    keys(view, ["id", "block", "props", "document", "slotBindings", "externalFrames", "carousel"], path);
    const id = identifier(view.id, `${path}.id`), block = identifier(view.block, `${path}.block`);
    if (viewIds.has(id)) fail(`${path}.id`, "duplicate host view ID");
    viewIds.add(id);
    const props = normalizedBlockProps(block, view.props, siteId, locale, blocks, `${path}.props`), key = propsKey(block, props);
    if (viewKeys.has(key)) fail(`${path}.props`, "duplicate host view match");
    viewKeys.add(key);
    const document = parsePageDocument(view.document, {});
    if (document.siteId !== siteId || document.locale !== locale) fail(`${path}.document`, "target mismatch");
    if (documentIds.has(document.pageId) || document.pageId === target.pageId) fail(`${path}.document.pageId`, "presentation document IDs must be distinct from the target");
    documentIds.add(document.pageId);
    let nodes: Map<string, ElementNode>;
    try { nodes = elements(document); } catch { return fail(`${path}.document`, "host view cannot contain components or instances"); }
    hostViewNodes += nodes.size;
    if (hostViewNodes > SITE_PRESENTATION_LIMITS.hostViewNodes) fail("presentation.hostViews", "too many host view nodes");
    const slots = slotBindings(view.slotBindings, block, blocks, nodes, `${path}.slotBindings`);
    const frames = externalFrames(view.externalFrames, nodes, `${path}.externalFrames`), binding = parseCarousel(view.carousel, nodes, `${path}.carousel`);
    return { id, block, props, document, ...(Object.keys(slots).length ? { slotBindings: slots } : {}), ...(frames.length ? { externalFrames: frames } : {}), ...(binding ? { carousel: binding } : {}) };
  });
  return { schemaVersion: 1, siteId, locale, version, reset: "neutral-v1", tokens, ...(layout ? { layout } : {}), fonts, shared: { header, footer },
    ...(compactSharedReferences?.length ? { compactSharedReferences } : {}), ...(overlays.length ? { overlays } : {}), ...(hostViews.length ? { hostViews } : {}),
    ...(source.links === undefined ? {} : { links: parsePresentationLinks(source.links) }) };
}

/** renderer用の安定した完全一致key。parseSitePresentationでprops検証後だけ使う。 */
export const sitePresentationHostViewKey = propsKey;

/** layout を既存の閉じた NodeStyle CSS generatorへ渡すための内部文書。 */
export function presentationLayoutDocument(presentation: SitePresentation): PageDocument {
  return { schemaVersion: 1, siteId: presentation.siteId, pageId: `presentation-${presentation.version.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 40) || "v"}`,
    locale: presentation.locale, revision: 1, title: "Site presentation", tokens: presentation.tokens,
    body: [{ type: "element", id: "layout", tag: "div", ...(presentation.layout ? { style: presentation.layout } : {}), children: [] }] };
}

export function presentationLinkResetCss(root: string): string {
  return `${root} :where(a){color:inherit;text-decoration:none}`;
}
/**
 * CMS の本文（rich-text の結び付け先の要素）の既定の組み方。移行元（STUDIO）の本文と同じく、段落と見出しを横幅いっぱいにして
 * 上下に余白を空け、本文直下の箇条書きに印を付ける。詳細度は reset より高く、各要素のスタイル（本文の指定・ページの指定）より低い。
 * 文字の大きさ・書体・色は枠（結び付け先）から継ぐ。目次（nav の中の一覧）には箇条書きの印を付けない。
 */
/** 生成した目次（nav>ul>li）の項目の既定。移行元の STUDIO の目次と同じく、行間は文字の2倍、上下 5px、項目の下に 16px。 */
export const CMS_TABLE_OF_CONTENTS_ITEM_CSS = "margin:0 0 16px;padding:5px 0;line-height:2";
export function presentationRichTextCss(root: string, nodeIds: readonly string[]): string {
  const ids = [...new Set(nodeIds)].filter((id) => /^[A-Za-z][A-Za-z0-9_-]*$/u.test(id));
  if (!ids.length) return "";
  const box = `${root} :is(${ids.map((id) => `[data-nw-node="${id}"]`).join(",")})`;
  return `${box}>:where(p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote,figure,nav,div){align-self:stretch}`
    + `${box}>:where(p){margin:10px 0;min-height:1em}${box}>:where(h1){margin:20px 0}${box}>:where(h2,h3,h4,h5,h6){margin:10px 0}`
    + `${box}>:where(ul,ol){margin:0 0 0 20px}${box}>:where(ul)>:where(li){margin:10px 0;list-style:disc outside}`
    + `${box}>:where(ol)>:where(li){margin:10px 0;list-style:decimal outside}${box}>:where(ul,ol)>:where(li)>:where(p){margin:0}`
    + `${box}>:where(nav)>:where(ul)>:where(li){${CMS_TABLE_OF_CONTENTS_ITEM_CSS}}`
    + `${box} :where(img){vertical-align:bottom;max-width:100%;height:auto}`
    + `${box}>:where(blockquote){margin:10px 0;padding:10px 15px;border-left:3px solid rgba(0,0,0,.15);font-style:italic}`;
}
/** 閉じた details の中身を隠す。details に display（grid など）を指定すると、ブラウザの既定では隠れないため。 */
export function presentationDisclosureCss(root: string): string {
  return `${root} details:not([open])>:not(summary){display:none!important}`;
}
/** reset `neutral-v1`。移行元のサイトの見た目はこの上で作られているので、共通の枠で公開するページにも同じものを出す。 */
export function presentationResetCss(root: string): string {
  return `${root},${root} *{box-sizing:border-box}${root} :where(h1,h2,h3,h4,h5,h6,p,ul,ol,dl,dd,figure,blockquote){margin:0;padding:0}${root} :where(ul,ol){list-style:none}${presentationLinkResetCss(root)}${root} :where(img){max-width:100%}${presentationDisclosureCss(root)}${root} summary{list-style:none}${root} summary::-webkit-details-marker{display:none}`;
}

export function presentationOverlayCss(root: string): string {
  return `${root} [data-nw-overlay][hidden]{display:none!important}${root} [data-nw-overlay]{position:fixed;inset:0;z-index:2147482000;overflow:auto}${root} [data-nw-overlay-backdrop]{position:fixed;inset:0;width:100%;height:100%;margin:0;padding:0;border:0;background:#00000029;cursor:pointer}${root} [data-nw-overlay-content]{position:relative;z-index:1;height:100%;min-height:100%;pointer-events:none}${root} [data-nw-overlay-content] :where(a[href],button,details,summary,[tabindex="0"]){pointer-events:auto}`;
}
export function cssForValidatedSitePresentation(presentation: SitePresentation, assets: ResolvedAssetMap): { css: string; scope: string } {
  const layout = presentationLayoutDocument(presentation), scope = pageScope(layout), root = `[data-nw-presentation="${scope}"]`;
  const fonts = presentation.fonts.map(siteFontFaceCss).join("\n");
  const reset = presentationResetCss(root);
  // Only composition wrappers disappear from layout. Authored boxes keep their own display values.
  const slots = `${root} :where([data-nw-presentation-header],[data-nw-presentation-body],[data-nw-presentation-footer],div[data-nw-scope]){display:contents}`;
  const hostViews = `${root} [data-nw-host-view]>[data-nw-scope]{display:contents}${root} [data-nw-carousel-slide][hidden]{display:none!important}`;
  return { scope, css: [fonts, reset, slots, presentationOverlayCss(root), hostViews, cssForDocument(layout, assets)].filter(Boolean).join("\n") };
}
export function cssForSitePresentation(presentationInput: unknown, target: Pick<PageDocument, "siteId" | "locale">, blocks: BlockContracts = {}, assetInput: unknown = {}): { presentation: SitePresentation; css: string; scope: string } {
  const presentation = parseSitePresentation(presentationInput, target, blocks), assets: ResolvedAssetMap = parseResolvedAssets(assetInput);
  return { presentation, ...cssForValidatedSitePresentation(presentation, assets) };
}

/** 素材解決用。本文・共有文書を1文書へ写すだけで、保存や描画には使わない。 */
export function presentationAssetDocument(document: PageDocument, presentation?: SitePresentation): PageDocument {
  if (!presentation) return document;
  return { ...document, body: [
    ...presentationLayoutDocument(presentation).body,
    ...document.body,
    ...(document.pageId === presentation.shared.header.pageId ? [] : presentation.shared.header.body),
    ...(document.pageId === presentation.shared.footer.pageId ? [] : presentation.shared.footer.body),
    ...(presentation.overlays ?? []).flatMap((overlay) => document.pageId === overlay.document.pageId ? [] : overlay.document.body),
    ...(presentation.hostViews ?? []).flatMap((view) => view.document.body),
  ] };
}
