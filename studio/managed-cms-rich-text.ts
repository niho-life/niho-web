import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { declarationCss, isStyleProperty, parseStyle } from "../src/style-values.js";
import { assertPersistableStyleValue } from "../src/persistable-styles.js";
import type { ElementAttributes, ElementNode, ElementTag, NodeStyle, PageNode, StyleProperty, StyleValue } from "../src/types.js";
import { isSafePublicLink, isSafePublicUrl } from "../src/validation-utils.js";
import { escapeHtml } from "./managed-cms-model.js";

/**
 * CMS の本文（richText の HTML）を公開ページの要素へ変換します。許可した要素と属性だけを組み立てます。
 * `script`・`style`・`iframe`・フォームなどは中身ごと落とし、知らない要素は外して中身を残します。表は行ごとの段落にします。
 * 画像の origin と CSP は、固定ページと同じ公開の制限が後で確かめます。
 */

type SourceNode = DefaultTreeAdapterTypes.ChildNode;
type SourceElement = DefaultTreeAdapterTypes.Element;
/** depth は作る要素の深さ、level は元の HTML をたどる深さです。 */
type Context = { readonly phrasing: boolean; readonly link: boolean; readonly depth: number; readonly level: number };

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
const MAX_DEPTH = 24;
const MAX_SOURCE_LEVEL = 128;
const DROPPED = new Set(("script style template iframe frame frameset object embed applet noscript noembed noframes svg math link meta base title head "
  + "form input button select option optgroup textarea canvas audio video source track param picture map area dialog portal slot datalist output").split(" "));
const BLOCKS: ReadonlyMap<string, ElementTag> = new Map<string, ElementTag>([["p", "p"], ["pre", "p"], ["tr", "p"], ["h1", "h2"], ["h2", "h2"],
  ["h3", "h3"], ["h4", "h4"], ["h5", "h4"], ["h6", "h4"], ["ul", "ul"], ["ol", "ol"], ["blockquote", "blockquote"], ["figure", "figure"],
  ["figcaption", "figcaption"], ["div", "div"]]);
const INLINE: ReadonlyMap<string, ElementTag> = new Map<string, ElementTag>([["strong", "strong"], ["b", "strong"], ["em", "em"], ["i", "em"], ["small", "small"]]);
/** 段落と見出しの中身は、公開ページでも文の要素だけです。 */
const TEXT_ONLY = new Set<ElementTag>(["p", "h2", "h3", "h4"]);
/** 本文節点は文字組み・余白・境界線・画像サイズのみ。配置と位置指定はページ側で決めます。 */
const RICH_TEXT_STYLE_PROPERTIES = new Set<StyleProperty>([
  "color", "backgroundColor", "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "wordSpacing", "fontVariantEastAsian", "textAlign",
  "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight", "margin", "marginTop", "marginRight", "marginBottom", "marginLeft",
  "padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderColor", "borderTopColor", "borderRightColor", "borderBottomColor",
  "borderLeftColor", "borderWidth", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderStyle", "borderTopStyle",
  "borderRightStyle", "borderBottomStyle", "borderLeftStyle", "borderRadius", "objectFit", "overflowWrap", "wordBreak", "listStyleType",
  "listStylePosition", "verticalAlign", "fontStyle", "textDecorationLine"
]);
const RICH_TEXT_SHORTHAND_SIDES: Partial<Record<StyleProperty, readonly [StyleProperty, StyleProperty, StyleProperty, StyleProperty]>> = {
  margin: ["marginTop", "marginRight", "marginBottom", "marginLeft"],
  padding: ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"],
  borderWidth: ["borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"],
  borderStyle: ["borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle"],
  borderColor: ["borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor"]
};
/** 目次の飛び先（STUDIO の見出し ID）。ページの他の要素と重ならない形だけを残します。 */
const HEADING_ID = /^index_[A-Za-z0-9_-]{1,64}$/u;
const REL = /^(?:noopener|noreferrer|nofollow|sponsored|ugc)$/u;
const SIZE = /^[1-9]\d{0,4}$/u;

/** 公開 release の本文はエスケープした文字列です。`escapeHtml` の逆変換で元の HTML に戻します。 */
export function decodeCmsReleaseRichText(value: string): string {
  const entities: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
  return value.replace(/&(amp|lt|gt|quot|#39);/gu, (_match, name: string) => entities[name]!);
}

/** 深すぎる入れ子は、再帰せずに文字だけを順に取り出します。 */
function sourceText(nodes: readonly SourceNode[]): PageNode[] {
  const pending = [...nodes].reverse();
  let text = "";
  while (pending.length) {
    const node = pending.pop()!;
    if (node.nodeName === "#text") text += (node as DefaultTreeAdapterTypes.TextNode).value;
    else if ("tagName" in node && node.namespaceURI === HTML_NAMESPACE && !DROPPED.has(node.tagName)) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) pending.push(node.childNodes[index]!);
    }
  }
  return text ? [{ type: "text", text }] : [];
}

/** `headingIds` を共有すると、1ページに本文が複数回出ても見出し ID は重複しません。 */
export function cmsRichTextNodes(html: string, newId: () => string, headingIds = new Set<string>()): PageNode[] {
  const attribute = (element: SourceElement, name: string) => element.attrs.find((entry) => entry.name === name && !entry.namespace)?.value;
  function style(source: SourceElement): NodeStyle | undefined {
    const raw = attribute(source, "style")?.trim();
    if (!raw || raw.length > 4096) return undefined;
    const base: Partial<Record<StyleProperty, StyleValue>> = {};
    for (const declaration of raw.split(";").slice(0, 64)) {
      const separator = declaration.indexOf(":");
      if (separator < 1) continue;
      const cssName = declaration.slice(0, separator).trim().toLowerCase();
      const propertyName = cssName.replace(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase());
      if (!isStyleProperty(propertyName) || !RICH_TEXT_STYLE_PROPERTIES.has(propertyName)) continue;
      const value = declaration.slice(separator + 1).trim();
      if (!value || value.length > 256) continue;
      try {
        const parsed = parseStyle({ base: { [propertyName]: value } }, {}, "richText.style", {}, false).base?.[propertyName];
        if (typeof parsed !== "string") continue;
        assertPersistableStyleValue(propertyName, parsed, {});
        const sides = RICH_TEXT_SHORTHAND_SIDES[propertyName];
        if (!sides) { base[propertyName] = parsed; continue; }
        const parts = parsed.split(/\s+/u);
        const values = [parts[0], parts[1] ?? parts[0], parts[2] ?? parts[0], parts[3] ?? parts[1] ?? parts[0]];
        for (let index = 0; index < sides.length; index++) base[sides[index]!] = values[index]!;
      } catch { /* Ignore unsupported or unsafe CSS declarations individually. */ }
    }
    return Object.keys(base).length ? { base } : undefined;
  }
  const element = (tag: ElementTag, children: PageNode[], attrs?: ElementAttributes, nodeStyle?: NodeStyle): ElementNode =>
    ({ type: "element", id: newId(), tag, ...(attrs && Object.keys(attrs).length ? { attrs } : {}), ...(nodeStyle ? { style: nodeStyle } : {}), children });

  function image(source: SourceElement): PageNode[] {
    const src = attribute(source, "src")?.trim();
    if (!src || src.startsWith("#") || !isSafePublicUrl(src)) return [];
    const attrs: ElementAttributes = { src, alt: (attribute(source, "alt") ?? "").slice(0, 500) };
    for (const name of ["width", "height"] as const) {
      const size = attribute(source, name)?.trim();
      if (size && SIZE.test(size)) attrs[name] = Number(size);
    }
    // 本文の幅に収め、縦横比を保つ。元の HTML に指定があればそれを使う。
    const base = style(source)?.base ?? {};
    return [element("img", [], attrs, { base: { ...base, maxWidth: base.maxWidth ?? "100%", height: base.height ?? "auto" } })];
  }

  const inside = (context: Context): Context => ({ ...context, depth: context.depth + 1, level: context.level + 1 });

  function link(source: SourceElement, context: Context): PageNode[] {
    const href = attribute(source, "href")?.trim();
    if (context.link || !href || !isSafePublicLink(href)) return convert(source.childNodes, { ...context, level: context.level + 1 });
    const attrs: ElementAttributes = { href };
    const rel = (attribute(source, "rel") ?? "").split(/\s+/u).filter((token) => REL.test(token));
    if (attribute(source, "target") === "_blank") {
      attrs.target = "_blank";
      if (!rel.includes("noopener")) rel.push("noopener");
    }
    if (rel.length) attrs.rel = [...new Set(rel)].join(" ");
    return [element("a", convert(source.childNodes, { ...inside(context), phrasing: true, link: true }), attrs, style(source))];
  }

  /** ul / ol の直下は li だけです。ほかの内容は項目にまとめます。 */
  function listItems(nodes: readonly SourceNode[], context: Context): PageNode[] {
    const items: PageNode[] = [];
    let loose: PageNode[] = [];
    const flush = () => {
      if (loose.some((node) => node.type !== "text" || node.text.trim())) items.push(element("li", loose));
      loose = [];
    };
    for (const node of nodes) {
      if ("tagName" in node && node.tagName === "li" && node.namespaceURI === HTML_NAMESPACE) {
        flush();
        items.push(element("li", convert(node.childNodes, inside(context)), undefined, style(node)));
      } else loose.push(...convert([node], inside(context)));
    }
    flush();
    return items;
  }

  function convert(nodes: readonly SourceNode[], context: Context): PageNode[] {
    return nodes.flatMap((node): PageNode[] => {
      if (node.nodeName === "#text") {
        const text = (node as DefaultTreeAdapterTypes.TextNode).value;
        return text ? [{ type: "text", text }] : [];
      }
      if (!("tagName" in node) || node.namespaceURI !== HTML_NAMESPACE || DROPPED.has(node.tagName)) return [];
      const name = node.tagName;
      if (context.depth >= MAX_DEPTH || context.level >= MAX_SOURCE_LEVEL) return sourceText([node]);
      const unwrapped = () => convert(node.childNodes, { ...context, level: context.level + 1 });
      if (name === "br") return [element("br", [])];
      if (name === "hr") return context.phrasing ? [] : [element("hr", [])];
      if (name === "img") return image(node);
      if (name === "a") return link(node, context);
      if (name === "span") {
        const children = convert(node.childNodes, { ...inside(context), phrasing: true });
        const nodeStyle = style(node);
        return nodeStyle ? [element("span", children, undefined, nodeStyle)] : children;
      }
      if (name === "td" || name === "th") return [...unwrapped(), { type: "text", text: " " }];
      const inline = INLINE.get(name);
      if (inline) return [element(inline, convert(node.childNodes, { ...inside(context), phrasing: true }), undefined, style(node))];
      // li は一覧の中でだけ使えます。一覧の外に置かれた li は区切りの要素にします。
      const block = name === "li" ? "div" : BLOCKS.get(name);
      if (!block || context.phrasing) return unwrapped();
      if (block === "ul" || block === "ol") {
        const items = listItems(node.childNodes, inside(context));
        return items.length ? [element(block, items, undefined, style(node))] : [];
      }
      // 目次の置き場（STUDIO の本文の、属性も中身も無い <div></div>。`data-type="table_of_contents"` の形も同じ）。
      // 最初の 1 つを nav にし、変換後の見出しから目次を作り直す。
      if (block === "div" && !toc && (!node.attrs.length && !node.childNodes.length || attribute(node, "data-type") === "table_of_contents")) {
        toc = element("nav", []);
        return [toc];
      }
      const attrs: ElementAttributes = {};
      const id = attribute(node, "id");
      if (/^h[2-4]$/u.test(block) && id && HEADING_ID.test(id) && !headingIds.has(id)) {
        headingIds.add(id);
        attrs.id = id;
      }
      return [element(block, convert(node.childNodes, { ...inside(context), phrasing: TEXT_ONLY.has(block) }), attrs, style(node))];
    });
  }

  let toc: ElementNode | undefined;
  const nodes = convert(parseFragment(html).childNodes, { phrasing: false, link: false, depth: 0, level: 0 });
  if (toc) {
    const list = tableOfContents(nodes, element);
    // 見出しが無ければ、空の nav（目印）を出さず元の空の div のままにする。
    if (list.length) toc.children = list;
    else toc.tag = "div";
  }
  return nodes;
}

/** h2・h3 の見出し（飛び先の id があるもの）の一覧。h3 は一段下げます。見出しが無ければ空です。 */
function tableOfContents(nodes: readonly PageNode[], element: (tag: ElementTag, children: PageNode[], attrs?: ElementAttributes, nodeStyle?: NodeStyle) => ElementNode): PageNode[] {
  const items: PageNode[] = [];
  const visit = (list: readonly PageNode[]) => {
    for (const node of list) {
      if (node.type !== "element") continue;
      const id = node.attrs?.id;
      if ((node.tag === "h2" || node.tag === "h3") && typeof id === "string") {
        const text = cmsRichTextPlainText(node.children);
        if (text) items.push(element("li", [element("a", [{ type: "text", text }], { href: `#${id}` })], undefined,
          node.tag === "h3" ? { base: { paddingLeft: "64px" } } : undefined));
      } else visit(node.children);
    }
  };
  visit(nodes);
  return items.length ? [element("ul", items)] : [];
}

/** 1ページ分の本文の変換。公開 release の値は `released` を指定してエスケープを戻します。 */
export function cmsRichTextProjection({ released }: { readonly released: boolean }) {
  const headingIds = new Set<string>();
  return (value: string, newId: () => string): PageNode[] => cmsRichTextNodes(released ? decodeCmsReleaseRichText(value) : value, newId, headingIds);
}

/** 説明文の抜粋に使う、richText の値の文字。ページに出す本文と見出し ID を共有しない。 */
export function cmsRichTextText({ released }: { readonly released: boolean }) {
  return (value: string): string => cmsRichTextPlainText(cmsRichTextNodes(released ? decodeCmsReleaseRichText(value) : value, () => "cms-text"));
}

/** 画面や説明文に使う、本文の文字だけを取り出します。作った目次（nav）は見出しと重なるので含めません。 */
export function cmsRichTextPlainText(nodes: readonly PageNode[]): string {
  return nodes.map((node) => node.type === "text" ? node.text : node.type !== "element" || node.tag === "nav" ? ""
    : node.tag === "br" ? " " : `${cmsRichTextPlainText(node.children)}${TEXT_ONLY.has(node.tag) || node.tag === "li" ? " " : ""}`).join("")
    .replace(/\s+/gu, " ").trim();
}

/** ページの要素を使わない CMS の標準ページ向けに、変換した本文を HTML にします。 */
export function renderCmsRichTextHtml(nodes: readonly PageNode[], includeImage: (src: string) => boolean, internalLinkPrefix?: string,
  rewrite?: { readonly href: (value: string) => string; readonly resource: (value: string) => string }): string {
  const rewriteInternalHref = (value: string): string | null => {
    if (!internalLinkPrefix || !value.startsWith("/") || value.startsWith("//")) return null;
    try {
      const parsed = new URL(value, "https://niho-preview.invalid");
      if (parsed.origin !== "https://niho-preview.invalid") return null;
      const prefix = internalLinkPrefix.replace(/\/+$/u, "");
      return `${prefix}${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch { return null; }
  };
  return nodes.map((node) => {
    if (node.type === "text") return escapeHtml(node.text);
    if (node.type !== "element") return "";
    if (node.tag === "img" && !includeImage(String(node.attrs?.src))) return "";
    const attrs = Object.entries(node.attrs ?? {}).map(([name, value]) => {
      const href = name === "href" && typeof value === "string" ? rewrite?.href(value) ?? rewriteInternalHref(value) : null;
      if (href !== null) {
        return ` ${name}="${escapeHtml(href)}"`;
      }
      if ((name === "src" || name === "srcSet" || name === "poster") && typeof value === "string" && rewrite) {
        return ` ${name}="${escapeHtml(rewrite.resource(value))}"`;
      }
      return ` ${name}="${escapeHtml(value)}"`;
    }).join("");
    const css = Object.entries(node.style?.base ?? {}).flatMap(([property, value]) => {
      if (!isStyleProperty(property) || !RICH_TEXT_STYLE_PROPERTIES.has(property) || typeof value === "object") return [];
      try { return [declarationCss(property, value as StyleValue)]; } catch { return []; }
    }).join("");
    const styleAttribute = css ? ` style="${escapeHtml(css)}"` : "";
    if (node.tag === "img" || node.tag === "br" || node.tag === "hr") return `<${node.tag}${attrs}${styleAttribute}>`;
    return `<${node.tag}${attrs}${styleAttribute}>${renderCmsRichTextHtml(node.children, includeImage, internalLinkPrefix, rewrite)}</${node.tag}>`;
  }).join("");
}
