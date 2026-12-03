import type { CmsPageBindingsDocument } from "./cms-page-bindings.js";
import type { NodePath } from "./node-tree.js";
import type { ElementNode, PageDocument, PageNode } from "./types.js";

type ContentPhoto = { node: ElementNode; path: NodePath; title: string; alt: string; number: number };
const isHeading = (node: ElementNode) => /^h[1-6]$/.test(node.tag);

function text(node: PageNode): string {
  if (node.type === "text") return node.text;
  return node.type === "element" ? node.children.map(text).join("") : "";
}

function firstHeading(nodes: readonly PageNode[]): string {
  for (const node of nodes) {
    if (node.type !== "element") continue;
    const title = isHeading(node) ? text(node) : firstHeading(node.children);
    if (title.trim()) return title.trim();
  }
  return "";
}

export function contentPhotos(document: PageDocument, cms: CmsPageBindingsDocument | null | undefined): ContentPhoto[] {
  const repeats = new Set([
    ...(cms?.lists.flatMap((list) => [list.templateNodeId, ...(list.references ?? []).map((reference) => reference.templateNodeId)]) ?? []),
    ...(cms?.detail?.references?.map((reference) => reference.templateNodeId) ?? [])
  ]);
  const cmsContent = new Set(cms?.detail?.fields.filter(({ target }) => target === "image" || target === "rich-text").map(({ nodeId }) => nodeId));
  const photos: ContentPhoto[] = [];

  // A heading (including a header box) names following siblings until the next heading.
  // Cards can keep their heading inside a separate text box next to the photo.
  function visit(nodes: readonly PageNode[], parent: NodePath, inheritedTitle: string) {
    let title = inheritedTitle;
    for (const [index, node] of nodes.entries()) {
      if (node.type !== "element" || node.itemList || node.embed || repeats.has(node.id) || cmsContent.has(node.id)) continue;
      const path = [...parent, index];
      if (isHeading(node)) title = text(node).trim() || title;
      else if (node.tag === "header") title = firstHeading(node.children) || title;

      if (node.tag === "img" && (node.asset || node.attrs?.src)) {
        photos.push({ node, path, title, alt: String(node.attrs?.alt ?? "").trim(), number: photos.length + 1 });
      } else if (node.children.length) {
        const childTitle = ["article", "li", "figure"].includes(node.tag) ? firstHeading(node.children) || title : title;
        visit(node.children, path, childTitle);
      }
    }
  }

  visit(document.body, [], "");
  return photos;
}
