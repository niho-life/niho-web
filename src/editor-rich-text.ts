import type { ElementNode, ElementTag, PageNode } from "./types.js";
import type { SitePresentationLinks } from "./types.js";
import { resolvePageLink } from "./presentation-links.js";
import { isSafePublicLink } from "./validation-utils.js";

const inlineTags = new Set<ElementTag>(["a", "strong", "em", "span", "small", "br", "img"]);
const blockTags = new Set<ElementTag>(["p", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "ul", "ol"]);
const id = () => `edit_${crypto.randomUUID().replaceAll("-", "")}`;

/** 文字だけのリンクやトグルの見出し。箱やアイコンを含むものは、中の文字を持つ要素を編集する。 */
const inlineTextTags = new Set<ElementTag>(["strong", "em", "b", "i", "small", "span", "br"]);
const onlyText = (nodes: readonly PageNode[]): boolean => nodes.every((node) => node.type === "text" ||
  node.type === "element" && inlineTextTags.has(node.tag) && !node.icon && !node.embed && onlyText(node.children));

export function isDirectlyEditable(node: PageNode): node is ElementNode {
  return node.type === "element" && (/^(?:p|h[1-6]|span)$/.test(node.tag) || node.tag === "summary" && onlyText(node.children) ||
    node.tag === "a" && node.children.length > 0 && onlyText(node.children) ||
    (node.tag === "div" && node.attrs?.role === "group" && node.attrs?.["aria-label"] === "リッチテキスト"));
}

/** 静的リストの行の値は改行だけを持つ文字列なので、contenteditable の中身を文字と改行へ直して読む。 */
export function readEditableText(root: HTMLElement): string {
  const read = (node: Node): string => Array.from(node.childNodes).map((child) => {
    if (child.nodeType === 3) return child.textContent ?? "";
    if (child.nodeType !== 1) return "";
    const tag = (child as Element).tagName.toLowerCase();
    return tag === "br" ? "\n" : `${(tag === "div" || tag === "p") && child.previousSibling ? "\n" : ""}${read(child)}`;
  }).join("");
  // 末尾の改行の直後には、ブラウザが行を見せるための br を 1 つ足す。要素 ID のある br は元の値の改行なので残す。
  const text = read(root).replaceAll("\u00a0", " "), last = root.lastElementChild;
  return last && last === root.lastChild && last.tagName.toLowerCase() === "br" && !last.hasAttribute("data-nw-node") ? text.replace(/\n$/u, "") : text;
}

/** Browser contenteditable markup is only an input format; it is never saved as HTML. */
export function readEditableChildren(root: HTMLElement, original: ElementNode, links?: SitePresentationLinks): PageNode[] {
  const old = new Map<string, ElementNode>(), claimed = new Set<string>();
  const visit = (node: PageNode): void => {
    if (node.type !== "element") return;
    old.set(node.id, node);
    node.children.forEach(visit);
  };
  original.children.forEach(visit);
  const compact = (nodes: PageNode[]): PageNode[] => nodes.reduce<PageNode[]>((result, node) => {
    const last = result.at(-1);
    if (last?.type === "text" && node.type === "text") last.text += node.text;
    else result.push(node);
    return result;
  }, []);
  const sourceFor = (element: Element, tag: ElementTag): ElementNode | undefined => {
    const nodeId = element.getAttribute("data-nw-node"), previous = nodeId ? old.get(nodeId) : undefined;
    const compatibleHeading = previous && /^(?:p|h[1-6])$/.test(previous.tag) && /^(?:p|h[1-6])$/.test(tag);
    const compatibleEmphasis = previous && (((previous.tag === "b" || previous.tag === "strong") && (tag === "b" || tag === "strong")) ||
      ((previous.tag === "i" || previous.tag === "em") && (tag === "i" || tag === "em")));
    if (!previous || previous.tag !== tag && !compatibleHeading && !compatibleEmphasis || claimed.has(previous.id)) return undefined;
    claimed.add(previous.id);
    return previous;
  };
  const elementNode = (element: Element, tag: ElementTag, children: PageNode[]): ElementNode => {
    const previous = sourceFor(element, tag), attrs = previous?.attrs ? { ...previous.attrs } : {};
    const preservedTag = previous && (((previous.tag === "b" || previous.tag === "strong") && (tag === "b" || tag === "strong")) ||
      ((previous.tag === "i" || previous.tag === "em") && (tag === "i" || tag === "em"))) ? previous.tag : tag;
    if (tag === "a") {
      const href = element.getAttribute("href") ?? "/";
      if (!isSafePublicLink(href)) throw new Error("リンク先には安全なhttp・https、サイト内URL、mailto、telを指定してください。");
      // 表示用aliasがDOMへ反映されていても、文字だけの編集では原稿のhrefを保持する。
      const originalHref = previous?.attrs?.href;
      attrs.href = typeof originalHref === "string" && links && href === resolvePageLink(originalHref, links) ? originalHref : href;
    }
    return { type: "element", id: previous?.id ?? id(), ...(previous?.name === undefined ? {} : { name: previous.name }), tag: preservedTag, ...(Object.keys(attrs).length ? { attrs } : {}),
      ...(previous?.style ? { style: previous.style } : {}), children };
  };
  const inline = (container: Node): PageNode[] => {
    const result: PageNode[] = [];
    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType === 3) { result.push({ type: "text", text: child.textContent ?? "" }); continue; }
      if (child.nodeType !== 1) continue;
      const element = child as Element, raw = element.tagName.toLowerCase();
      const tag = (raw === "b" ? "strong" : raw === "i" ? "em" : raw) as ElementTag;
      if (tag === "br") result.push(elementNode(element, "br", []));
      else if (tag === "img") {
        const existingId = element.getAttribute("data-nw-node");
        if (existingId && old.get(existingId)?.tag === "img") result.push(elementNode(element, "img", []));
      }
      else if (inlineTags.has(tag)) result.push(elementNode(element, tag, inline(element)));
      else if (raw === "div" || raw === "p") {
        if (result.length) result.push({ type: "element", id: id(), tag: "br", children: [] });
        result.push(...inline(element));
      } else result.push(...inline(element));
    }
    return compact(result);
  };
  if (original.tag !== "div") {
    const children = inline(root);
    return children.length ? children : [{ type: "text", text: "" }];
  }
  const blocks: PageNode[] = [];
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === 3) {
      if (child.textContent?.trim()) blocks.push({ type: "element", id: id(), tag: "p", children: [{ type: "text", text: child.textContent }] });
      continue;
    }
    if (child.nodeType !== 1) continue;
    const element = child as Element, raw = element.tagName.toLowerCase();
    const tag = raw as ElementTag;
    if (tag === "ul" || tag === "ol") {
      const items = Array.from(element.children).filter((item) => item.tagName.toLowerCase() === "li")
        .map((item) => elementNode(item, "li", inline(item)));
      if (items.length) blocks.push(elementNode(element, tag, items));
    } else if (blockTags.has(tag)) blocks.push(elementNode(element, tag, inline(element)));
    else blocks.push(elementNode(element, "p", inline(element)));
  }
  return blocks.length ? blocks : [{ type: "element", id: id(), tag: "p", children: [{ type: "text", text: "" }] }];
}
