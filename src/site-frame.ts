import { parsePageDocument } from "./document.js";
import { publicRenderText } from "./render-text.js";
import { managedBlockContracts } from "./managed-embed-block.js";
import { presentationDisclosureCss, presentationResetCss, SITE_PRESENTATION_LIMITS } from "./presentation.js";
import { parseSiteFontFaces } from "./site-fonts.js";
import { parseSiteScripts } from "./site-scripts.js";
import { parseSiteStyles, type SiteFrame, type SiteFrameLocale, type SiteFrameOverlay, type SiteStyles } from "./site-styles.js";
import { MAX_TEXT_STYLES, parseStyle, parseTextStyles, parseTokens } from "./style-values.js";
import type { ComponentNode, ElementNode, PageDocument, PageNode } from "./types.js";
import { fail, identifier, keys, line, localeCode, record } from "./validation-utils.js";

export const SITE_FRAME_LIMITS = Object.freeze({ locales: 8, nodeIdLength: 60, overlays: SITE_PRESENTATION_LIMITS.overlays,
  bindingsPerOverlay: SITE_PRESENTATION_LIMITS.bindingsPerOverlay, overlayLabelLength: SITE_PRESENTATION_LIMITS.overlayLabelLength });

function parseFrameLocale(input: unknown, locale: string, site: SiteStyles, path: string): SiteFrameLocale {
  const entry = record(input, path);
  keys(entry, ["header", "footer", "overlays", "tokens", "textStyles", "layout"], path);
  if (!Array.isArray(entry.header) || !Array.isArray(entry.footer)) fail(path, "header and footer must be arrays");
  const tokens = parseTokens(entry.tokens ?? {}, `${path}.tokens`);
  const effective = { ...site.tokens, ...tokens };
  const textStyles = entry.textStyles === undefined ? undefined : parseTextStyles(entry.textStyles, effective, `${path}.textStyles`);
  const layout = entry.layout === undefined ? undefined : parseStyle(entry.layout, effective, `${path}.layout`, { ...site.textStyles, ...textStyles }, false);
  const part = (name: string, value: unknown, at: string): PageNode[] => {
    if (!Array.isArray(value)) fail(at, "frame body must be an array");
    // ページの節点と同じ検証を通す。サイトの値は継承として解決し、枠へは書き戻さない。
    const document = parsePageDocument({ schemaVersion: 1, siteId: "frame", pageId: `frame-${name}`, locale, revision: 1, title: "Frame",
      tokens, ...(textStyles ? { textStyles } : {}), body: value }, managedBlockContracts, { allowStandaloneButtons: true,
      siteStyles: { ...(site.tokens ? { tokens: site.tokens } : {}), ...(site.textStyles ? { textStyles: site.textStyles } : {}), ...(site.keyframes ? { keyframes: site.keyframes } : {}) } });
    const visit = (nodes: readonly PageNode[]) => nodes.forEach((node) => {
      if (node.type === "text") return;
      if (node.id.length > SITE_FRAME_LIMITS.nodeIdLength) fail(at, "frame node ID is too long");
      if (node.type !== "element") return;
      // carousel は節点 ID を参照する。公開時に枠の ID へ接頭辞を付けるため、参照が切れる。書き換えずに拒否する。
      if (node.interaction?.type === "carousel") fail(at, "carousel is not allowed in the shared frame because it references node IDs");
      visit(node.children);
    });
    visit(document.body);
    return document.body;
  };
  const header = part("header", entry.header, `${path}.header`), footer = part("footer", entry.footer, `${path}.footer`);
  let overlays: SiteFrameOverlay[] | undefined;
  if (entry.overlays !== undefined) {
    if (!Array.isArray(entry.overlays) || entry.overlays.length > SITE_FRAME_LIMITS.overlays) fail(`${path}.overlays`, "too many overlays");
    const ids = new Set<string>();
    const sources = entry.overlays.map((value, index) => {
      const at = `${path}.overlays[${index}]`, overlay = record(value, at);
      keys(overlay, ["id", "label", "body", "triggerIds", "closeIds"], at);
      const id = identifier(overlay.id, `${at}.id`), label = line(overlay.label, `${at}.label`, SITE_FRAME_LIMITS.overlayLabelLength);
      if (ids.has(id)) fail(`${at}.id`, "duplicate overlay ID");
      ids.add(id);
      return { at, overlay, id, label };
    });
    const bindings = new Set<string>();
    const parseBindings = (overlay: Record<string, unknown>, at: string, name: "triggerIds" | "closeIds") => {
      const input = overlay[name], bindingAt = `${at}.${name}`;
      if (!Array.isArray(input) || !input.length || input.length > SITE_FRAME_LIMITS.bindingsPerOverlay) fail(bindingAt, "invalid bindings");
      return input.map((value, index) => {
        const binding = identifier(value, `${bindingAt}[${index}]`);
        if (ids.has(binding) || bindings.has(binding)) fail(`${bindingAt}[${index}]`, "duplicate overlay or binding ID");
        bindings.add(binding);
        return binding;
      });
    };
    overlays = sources.map(({ at, overlay, id, label }, index): SiteFrameOverlay => ({ id, label,
      body: part(`overlay-${index}`, overlay.body, `${at}.body`),
      triggerIds: parseBindings(overlay, at, "triggerIds"), closeIds: parseBindings(overlay, at, "closeIds") }));
    const htmlIdCounts = new Map<string, number>();
    for (const framePart of [header, footer, ...overlays.map(({ body }) => body)]) {
      for (const [htmlId, count] of countHtmlIds(framePart)) htmlIdCounts.set(htmlId, (htmlIdCounts.get(htmlId) ?? 0) + count);
    }
    for (const [index, overlay] of overlays.entries()) {
      const at = `${path}.overlays[${index}]`;
      if (htmlIdCounts.has(overlay.id)) fail(`${at}.id`, "overlay ID duplicates a frame HTML id");
      for (const name of ["triggerIds", "closeIds"] as const) for (const binding of overlay[name]) {
        if (htmlIdCounts.get(binding) !== 1) fail(`${at}.${name}`, "binding must match exactly one frame HTML id");
      }
    }
  }
  return { header, footer, ...(overlays?.length ? { overlays } : {}), ...(Object.keys(tokens).length ? { tokens } : {}),
    ...(textStyles ? { textStyles } : {}), ...(layout ? { layout } : {}) };
}

/** 保存・編集の境界で使う。tokens・textStyles に加えて、言語ごとの共通の枠と Web フォントの定義を検証して返す。 */
export function parseSiteStylesWithFrame(input: SiteStyles): SiteStyles {
  const fonts = input.fonts === undefined ? [] : parseSiteFontFaces(input.fonts, "$.site.fonts");
  const scripts = input.scripts === undefined ? [] : parseSiteScripts(input.scripts, "$.site.scripts");
  const base = { ...parseSiteStyles(input), ...(fonts.length ? { fonts } : {}), ...(scripts.length ? { scripts } : {}) };
  if (input.frame === undefined) return base;
  const source = record(input.frame, "$.site.frame"), locales = Object.keys(source);
  if (locales.length > SITE_FRAME_LIMITS.locales) fail("$.site.frame", "too many frame locales");
  const frame: SiteFrame = {};
  for (const locale of locales) {
    const at = `$.site.frame.${locale}`;
    localeCode(locale, at);
    frame[locale] = parseFrameLocale(source[locale], locale, base, at);
  }
  return { ...base, ...(locales.length ? { frame } : {}) };
}

/**
 * 枠の節点に接頭辞を付ける。when の参照先は同じ部分（header・footer・各 overlay）の中にしか無いので、同じ接頭辞を付ける。
 * ページの本文と同じ HTML の id（例: footer）は枠の側から外し、ページの側を残す。
 */
function withPrefix(nodes: readonly PageNode[], prefix: string, pageHtmlIds: ReadonlySet<string>): PageNode[] {
  const style = (node: ElementNode | ComponentNode) => node.style?.when ? { style: { ...node.style, when: node.style.when.map((entry) => "node" in entry ? ({ ...entry, node: prefix + entry.node }) : entry) } } : {};
  return nodes.map((node): PageNode => {
    if (node.type === "component") return { ...node, id: prefix + node.id, ...style(node) };
    if (node.type !== "element") return node;
    const children = withPrefix(node.children, prefix, pageHtmlIds);
    const itemList = node.itemList ? { ...node.itemList, fields: node.itemList.fields.map((field) => field.binding ? { ...field, binding: prefix + field.binding } : field) } : undefined;
    const copy = { ...node, id: prefix + node.id, children, ...(itemList ? { itemList } : {}), ...style(node) };
    if (copy.attrs?.id === undefined || !pageHtmlIds.has(String(copy.attrs.id))) return copy;
    const { id: _htmlId, ...attrs } = copy.attrs, { attrs: _attrs, ...rest } = copy;
    return Object.keys(attrs).length ? { ...rest, attrs } : rest;
  });
}
function uniqueNodeId(used: Set<string>, requested: string): string {
  let candidate = requested, suffix = 1;
  while (used.has(candidate)) candidate = `${requested}-${suffix++}`;
  used.add(candidate);
  return candidate;
}
function uniqueHtmlId(used: Set<string>, requested: string): string {
  return uniqueNodeId(used, requested);
}
function bindFrameControls(nodes: readonly PageNode[], overlays: readonly SiteFrameOverlay[]): PageNode[] {
  return nodes.map((node): PageNode => {
    if (node.type !== "element") return node;
    const htmlId = typeof node.attrs?.id === "string" ? node.attrs.id : undefined;
    const opens = htmlId ? overlays.find((overlay) => overlay.triggerIds.includes(htmlId)) : undefined;
    const closes = htmlId ? overlays.find((overlay) => overlay.closeIds.includes(htmlId)) : undefined;
    const attrs = { ...(node.attrs ?? {}) };
    if (opens) {
      attrs["aria-controls"] = opens.id;
      attrs["aria-expanded"] = "false";
      attrs["data-nw-overlay-open"] = opens.id;
    }
    if (closes) attrs["data-nw-overlay-close"] = closes.id;
    return { ...node, ...(opens || closes ? { attrs } : {}), children: bindFrameControls(node.children, overlays) };
  });
}
function bindOverlayHtmlIds(frameParts: readonly (readonly PageNode[])[], pageHtmlIds: ReadonlySet<string>, base: string,
  overlays: readonly SiteFrameOverlay[]): { parts: PageNode[][]; overlays: SiteFrameOverlay[] } {
  const used = new Set<string>([...pageHtmlIds, ...overlays.map(({ id }) => id)]);
  for (const part of frameParts) for (const id of htmlIds(part)) used.add(id);
  const idsByOverlay = new Map<string, string>();
  overlays.forEach((overlay, index) => {
    idsByOverlay.set(overlay.id, pageHtmlIds.has(overlay.id) ? uniqueHtmlId(used, `${base}-overlay-${index}`) : overlay.id);
  });
  const effective = overlays.map((overlay) => ({ ...overlay, id: idsByOverlay.get(overlay.id)! }));
  const bindings = new Map<string, string>();
  for (const overlay of effective) {
    for (const id of [...overlay.triggerIds, ...overlay.closeIds]) {
      if (pageHtmlIds.has(id) && !bindings.has(id)) bindings.set(id, uniqueHtmlId(used, `${base}-binding-${bindings.size}`));
    }
  }
  const remap = (nodes: readonly PageNode[]): PageNode[] => nodes.map((node): PageNode => {
    if (node.type !== "element") return node;
    const id = typeof node.attrs?.id === "string" ? bindings.get(node.attrs.id) : undefined;
    return { ...node, ...(id ? { attrs: { ...node.attrs, id } } : {}), children: remap(node.children) };
  });
  return { parts: frameParts.map(remap), overlays: effective.map((overlay) => ({ ...overlay,
    triggerIds: overlay.triggerIds.map((id) => bindings.get(id) ?? id), closeIds: overlay.closeIds.map((id) => bindings.get(id) ?? id),
    body: remap(overlay.body) })) };
}
function htmlIds(nodes: readonly PageNode[], result = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (node.type !== "element") continue;
    if (node.attrs?.id !== undefined) result.add(String(node.attrs.id));
    htmlIds(node.children, result);
  }
  return result;
}
function countHtmlIds(nodes: readonly PageNode[], result = new Map<string, number>()): Map<string, number> {
  for (const node of nodes) {
    if (node.type !== "element") continue;
    if (node.attrs?.id !== undefined) {
      const id = String(node.attrs.id);
      result.set(id, (result.get(id) ?? 0) + 1);
    }
    countHtmlIds(node.children, result);
  }
  return result;
}
function hasMain(nodes: readonly PageNode[]): boolean {
  return nodes.some((node) => node.type === "element" && (node.tag === "main" || hasMain(node.children)));
}
function ids(nodes: readonly PageNode[], result: string[] = []): string[] {
  for (const node of nodes) { if (node.type === "text") continue; result.push(node.id); if (node.type === "element") ids(node.children, result); }
  return result;
}

function siteFrameForPage(document: Pick<PageDocument, "locale" | "meta">, frame: SiteFrame | undefined): SiteFrameLocale | undefined {
  return document.meta?.withoutSiteFrame ? undefined : frame?.[document.locale];
}

/** Studio の編集と公開で、本文のブラウザ既定スタイルを揃える。 */
export function siteFramePageCss(document: Pick<PageDocument, "locale" | "meta">, frame: SiteFrame | undefined, scope: string): string {
  return siteFrameForPage(document, frame) ? presentationResetCss(scope) : presentationDisclosureCss(scope);
}

/**
 * 公開時に本文（CMS の結び付けを解決した後）を共通の枠で包む。その言語の枠が無ければ文書をそのまま返す。
 * 枠の節点の ID には接頭辞を付け、本文と重ならないようにする。tokens・textStyles は同名ならページを優先する。
 */
export function composeSiteFrame(document: PageDocument, frame: SiteFrame | undefined): PageDocument {
  const entry = siteFrameForPage(document, frame);
  if (!entry) return document;
  const overlays = entry.overlays ?? [];
  const used = ids(document.body), pageIds = htmlIds(document.body);
  let base = "nwframe", attempt = 0;
  while (used.some((id) => id.startsWith(base))) base = `nwframe${++attempt}x`;
  const bound = bindOverlayHtmlIds([entry.header, entry.footer, ...overlays.map(({ body }) => body)], pageIds, base, overlays);
  const renderedOverlays = bound.overlays;
  const header = withPrefix(bindFrameControls(bound.parts[0]!, renderedOverlays), `${base}-h-`, pageIds);
  const footer = withPrefix(bindFrameControls(bound.parts[1]!, renderedOverlays), `${base}-f-`, pageIds);
  const overlayBodies = renderedOverlays.map((overlay, index) => withPrefix(bindFrameControls(overlay.body, renderedOverlays), `${base}-o-${index}-`, pageIds));
  const nodeIds = new Set(ids(document.body));
  for (const part of [header, footer, ...overlayBodies]) for (const id of ids(part)) nodeIds.add(id);
  // 本文に main が既にあれば、包みは div にして main を二重にしない。
  const main: ElementNode = { type: "element", id: uniqueNodeId(nodeIds, `${base}-main`), tag: hasMain(document.body) ? "div" : "main", children: document.body };
  const dialogs: ElementNode[] = renderedOverlays.map((overlay, index) => ({ type: "element", id: uniqueNodeId(nodeIds, `${base}-o-${index}`), tag: "div",
    attrs: { id: overlay.id, role: "dialog", "aria-modal": "true", "aria-label": overlay.label, tabIndex: -1,
      "data-nw-overlay": overlay.id, hidden: true },
    children: [
      { type: "element", id: uniqueNodeId(nodeIds, `${base}-o-${index}-backdrop`), tag: "button",
        attrs: { type: "button", tabIndex: -1, "aria-hidden": "true", "aria-label": publicRenderText(document.locale).close(overlay.label),
          "data-nw-overlay-backdrop": "", "data-nw-overlay-close": overlay.id }, children: [] },
      { type: "element", id: uniqueNodeId(nodeIds, `${base}-o-${index}-content`), tag: "div", attrs: { "data-nw-overlay-content": "" },
        children: overlayBodies[index]! }
    ] }));
  const root: ElementNode = { type: "element", id: uniqueNodeId(nodeIds, `${base}-root`), tag: "div", ...(renderedOverlays.length ? { attrs: { "data-nw-frame": "" } } : {}), ...(entry.layout ? { style: entry.layout } : {}),
    children: [...header, main, ...footer, ...dialogs] };
  const tokens = { ...entry.tokens, ...document.tokens }, merged = { ...entry.textStyles, ...document.textStyles };
  // 枠とページを足すと上限を超えることがある（取り込んだ鎌倉のトップ）。そのときは、どの節点も使っていないものを外す。
  const textStyles = Object.keys(merged).length > MAX_TEXT_STYLES ? usedTextStyles(merged, [root]) : merged;
  return { ...document, tokens, ...(Object.keys(textStyles).length ? { textStyles } : {}), body: [root] };
}
function usedTextStyles<T>(textStyles: Readonly<Record<string, T>>, nodes: readonly PageNode[]): Record<string, T> {
  const used = new Set<string>();
  const visit = (items: readonly PageNode[]) => { for (const node of items) {
    if (node.type === "text") continue;
    if (node.style?.textStyle) used.add(node.style.textStyle);
    if (node.type === "element") visit(node.children);
  } };
  visit(nodes);
  return Object.fromEntries(Object.entries(textStyles).filter(([name]) => used.has(name)));
}
