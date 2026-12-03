import type { EditorOperation } from "./editor-model.js";
import { nodeAt } from "./node-tree.js";
import type { ItemList, ItemListFieldKind, PageDocument, PageNode } from "./types.js";

export const contentModeDesignMessage = "配置や見た目を変えるには、デザイン編集に戻ってください。";

export function isContentListField(kind: ItemListFieldKind): boolean {
  return kind === "text" || kind === "image" || kind === "backgroundImage";
}

function sameValue(left: unknown, right: unknown): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

function preservesListStructure(before: ItemList, after: ItemList): boolean {
  if (!sameValue(before.fields, after.fields) || before.rows.length !== after.rows.length) return false;
  const designFields = before.fields.filter(({ kind }) => !isContentListField(kind));
  return before.rows.every((row, index) => {
    const other = after.rows[index]!;
    return row.id === other.id && designFields.every(({ id }) => sameValue(row.values[id], other.values[id]));
  });
}

/** Typing and line breaks may change; existing inline elements and their attributes are kept. */
function textStructure(nodes: readonly PageNode[]): PageNode[] {
  return nodes.flatMap((node): PageNode[] => {
    if (node.type === "text") return [];
    if (node.type !== "element") return [node];
    if (node.tag === "br" && !node.children.length && Object.keys(node).length === 4) return [];
    return [{ ...node, children: textStructure(node.children) }];
  });
}

/** Controls and shortcuts share this check before committing or previewing a document operation. */
export function isContentOperation(document: PageDocument, operation: EditorOperation): boolean {
  switch (operation.type) {
    case "text":
    case "image":
      return true;
    case "attribute": {
      const node = nodeAt(document, operation.path);
      return operation.name === "alt" && node.type === "element" && node.tag === "img";
    }
    case "replaceChildren": {
      const node = nodeAt(document, operation.path);
      return node.type === "element" && sameValue(textStructure(node.children), textStructure(operation.children));
    }
    case "itemList": {
      const node = nodeAt(document, operation.path);
      return node.type === "element" && !!node.itemList && preservesListStructure(node.itemList, operation.value);
    }
    default:
      return false;
  }
}
