import type { DesignToken, ElementNode, ItemList, ItemListField, ItemListImageValue, ItemListSourceValue, ItemListValue, PageDocument, PageNode } from "./types.js";
import { fail, identifier, isSafePublicLink, keys, line, parseAssetReference, publicImageUrl, record, string } from "./validation-utils.js";
import { parseStyleValue } from "./style-values.js";
import { remapWhenTargets } from "./node-tree.js";
import { PROJECTED_NODE_LIMIT } from "./node-limits.js";

export const ITEM_LIST_LIMITS = Object.freeze({ fields: 24, rows: 100, labelLength: 80, textLength: 100000, altLength: 1000 });
export const CAROUSEL_ITEM_LIST_ROW_LIMITS = Object.freeze({ min: 2, max: 64 });
const textTargets = new Set(["div", "section", "article", "header", "footer", "main", "nav", "aside", "h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "a", "li", "dt", "dd", "strong", "em", "b", "i", "small", "blockquote", "figcaption", "time"]);
const labelReferences = ["aria-labelledby", "aria-describedby", "headers"] as const;

export function canOmitEmptyListText(node: ElementNode): boolean {
  return (node.tag === "p" || node.tag === "a") && !node.attrs?.id && node.children.every((child) =>
    child.type === "text" || child.type === "element" && child.tag === "br" && !child.attrs?.id);
}

function imageValue(value: unknown, path: string, sourceTarget: boolean | undefined): ItemListImageValue | ItemListSourceValue {
  const source = record(value, path);
  if (Object.hasOwn(source, "asset")) {
    keys(source, sourceTarget === true ? ["asset"] : ["asset", "alt"], path);
    const asset = parseAssetReference(source.asset, `${path}.asset`);
    if (sourceTarget === true) return { asset };
    if (sourceTarget === undefined && source.alt === undefined) return { asset };
    return { asset, alt: string(source.alt, `${path}.alt`, ITEM_LIST_LIMITS.altLength) };
  }
  keys(source, sourceTarget === true ? ["src"] : ["src", "alt"], path);
  const src = publicImageUrl(source.src, `${path}.src`);
  if (sourceTarget === true) return { src };
  if (sourceTarget === undefined && source.alt === undefined) return { src };
  return { src, alt: string(source.alt, `${path}.alt`, ITEM_LIST_LIMITS.altLength) };
}

function valueFor(kind: ItemListField["kind"], value: unknown, path: string, tokens?: Record<string, DesignToken>, imageTarget?: "img" | "source"): ItemListValue {
  if (value === null) return null;
  if (kind === "image") return imageValue(value, path, imageTarget === "source" ? true : imageTarget === "img" ? false : undefined);
  if (kind === "backgroundImage") {
    if (value === "none") return value;
    const source = record(value, path);
    keys(source, ["asset"], path);
    return { asset: parseAssetReference(source.asset, `${path}.asset`) };
  }
  if (kind === "backgroundColor" || kind === "color") {
    if (value !== null && typeof value === "object" && tokens === undefined) {
      const source = record(value, path);
      keys(source, ["token"], path);
      return { token: identifier(source.token, `${path}.token`) };
    }
    return parseStyleValue(kind, value, tokens ?? {}, path) as ItemListValue;
  }
  const result = string(value, path, kind === "text" ? ITEM_LIST_LIMITS.textLength : 2048);
  if (kind === "link" && !isSafePublicLink(result)) fail(path, "unsafe URL");
  return result;
}

function templateElements(template: ElementNode, path: string): Map<string, ElementNode> {
  const result = new Map<string, ElementNode>(), pending: { node: PageNode; path: string }[] = [{ node: template, path }];
  const htmlIds = new Set<string>(), references: { ids: string; path: string }[] = [];
  while (pending.length) {
    const current = pending.pop()!;
    if (current.node.type !== "element") fail(current.path, "static list template supports ordinary elements only");
    const node = current.node;
    if (node.tag === "form" || ["input", "textarea", "select", "option", "button", "fieldset", "legend", "label"].includes(node.tag)) fail(current.path, "forms are not supported in a static list template");
    if (node !== template && (node.tag === "ul" || node.tag === "ol") || node.itemList) fail(current.path, "nested lists are not supported in a static list template");
    if (node.interaction || node.embed || node.icon) fail(current.path, "interactive repeated content is not supported");
    if (node.attrs?.htmlFor !== undefined) fail(current.path, "form label references are not supported in a static list template");
    if (typeof node.attrs?.id === "string") htmlIds.add(node.attrs.id);
    for (const key of labelReferences) {
      const ids = node.attrs?.[key];
      if (typeof ids === "string") references.push({ ids, path: `${current.path}.attrs.${key}` });
    }
    result.set(node.id, node);
    node.children.forEach((child, index) => {
      if (child.type === "component" || child.type === "instance") fail(`${current.path}.children[${index}]`, "components are not supported in a static list template");
      if (child.type === "element") pending.push({ node: child, path: `${current.path}.children[${index}]` });
    });
  }
  for (const reference of references) {
    if (reference.ids.split(" ").some((id) => !htmlIds.has(id))) fail(reference.path, "static list label references must be inside the same template");
  }
  return result;
}

/** Parse the shared wire/storage payload. When template is supplied, bindings are checked against it. */
export function parseItemList(input: unknown, path: string, template?: ElementNode, tokens?: Record<string, DesignToken>): ItemList {
  const source = record(input, path);
  keys(source, ["fields", "rows"], path);
  if (!Array.isArray(source.fields) || source.fields.length < 1 || source.fields.length > ITEM_LIST_LIMITS.fields) fail(`${path}.fields`, `static list requires 1-${ITEM_LIST_LIMITS.fields} fields`);
  if (!Array.isArray(source.rows) || source.rows.length > ITEM_LIST_LIMITS.rows) fail(`${path}.rows`, "static list supports at most 100 rows");
  const targets = template ? templateElements(template, path.replace(/\.itemList$/u, ".children[0]")) : undefined;
  const fieldIds = new Set<string>(), bindings = new Set<string>();
  const fields = source.fields.map((raw, index): ItemListField => {
    const at = `${path}.fields[${index}]`, field = record(raw, at);
    keys(field, ["id", "label", "kind", "binding", "omitWhenEmpty"], at);
    const id = identifier(field.id, `${at}.id`);
    if (fieldIds.has(id)) fail(`${at}.id`, "duplicate static list field ID");
    fieldIds.add(id);
    if (field.kind !== "text" && field.kind !== "image" && field.kind !== "link" && field.kind !== "backgroundImage" && field.kind !== "backgroundColor" && field.kind !== "color") fail(`${at}.kind`, "unsupported static list field kind");
    const binding = field.binding === undefined ? undefined : identifier(field.binding, `${at}.binding`);
    const target = binding === undefined ? undefined : targets?.get(binding);
    if (field.omitWhenEmpty !== undefined && (field.omitWhenEmpty !== true || field.kind !== "text" || !binding || target && !canOmitEmptyListText(target))) {
      fail(`${at}.omitWhenEmpty`, "only text bound to an optional paragraph or link can be omitted");
    }
    if (binding !== undefined) {
      const key = `${field.kind}:${binding}`;
      if (bindings.has(key)) fail(`${at}.binding`, "duplicate static list binding");
      bindings.add(key);
      if (targets && !target) fail(`${at}.binding`, "static list binding is outside its template");
      if (target && field.kind === "image" && target.tag === "source" && ![...targets!.values()].some((candidate) => candidate.tag === "picture" && candidate.children.includes(target))) {
        fail(`${at}.binding`, "static list source binding must be directly inside picture");
      }
      if (target && (field.kind === "image" ? target.tag !== "img" && target.tag !== "source" : field.kind === "link" ? target.tag !== "a" : field.kind === "text" && (!textTargets.has(target.tag) || !!target.icon || !!target.embed))) fail(`${at}.binding`, "static list binding does not fit its field kind");
    }
    return { id, label: line(field.label, `${at}.label`, ITEM_LIST_LIMITS.labelLength), kind: field.kind,
      ...(binding === undefined ? {} : { binding }), ...(field.omitWhenEmpty === true ? { omitWhenEmpty: true } : {}) };
  });
  const rowIds = new Set<string>();
  const rows = source.rows.map((raw, index) => {
    const at = `${path}.rows[${index}]`, row = record(raw, at);
    keys(row, ["id", "values"], at);
    const id = identifier(row.id, `${at}.id`);
    if (rowIds.has(id)) fail(`${at}.id`, "duplicate static list row ID");
    rowIds.add(id);
    const values = record(row.values, `${at}.values`);
    keys(values, fields.map((field) => field.id), `${at}.values`);
    if (Object.keys(values).length !== fields.length) fail(`${at}.values`, "static list row must contain every field");
    return { id, values: Object.fromEntries(fields.map((field) => {
      const target = field.binding === undefined ? undefined : targets?.get(field.binding);
      const imageTarget = target?.tag === "source" ? "source" : targets ? "img" : undefined;
      return [field.id, valueFor(field.kind, values[field.id], `${at}.values.${field.id}`, tokens, imageTarget)];
    })) };
  });
  return { fields, rows };
}

export type ItemListOrigin = { listId: string; rowId: string; templateNodeId: string };
export type ItemListProjection = { document: PageDocument; origins: ReadonlyMap<string, ItemListOrigin> };

function hasItemList(nodes: readonly PageNode[]): boolean {
  for (const node of nodes) if (node.type === "element" && (node.itemList || hasItemList(node.children))) return true;
  return false;
}

/** 静的リストの行として描いた要素の ID。行を足した直後の選択など、描画の前にも同じ値を求められる。 */
export function projectedId(listId: string, rowId: string, templateId: string): string {
  let hash = 14695981039346656037n;
  const identity = `${listId}\u0000${rowId}\u0000${templateId}`;
  for (let index = 0; index < identity.length; index++) {
    hash ^= BigInt(identity.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 1099511628211n);
  }
  return `il_${hash.toString(36)}`;
}

function elements(root: ElementNode): Map<string, ElementNode> {
  const result = new Map<string, ElementNode>(), pending = [root];
  while (pending.length) { const node = pending.pop()!; result.set(node.id, node); for (const child of node.children) if (child.type === "element") pending.push(child); }
  return result;
}

function applyValues(root: ElementNode, list: ItemList, row: ItemList["rows"][number]): void {
  const targets = elements(root);
  const omitted = new Set<string>();
  const imageBindings = new Set(list.fields.filter((field) => field.kind === "image").map((field) => field.binding));
  for (const field of list.fields) {
    if (!field.binding) continue;
    const target = targets.get(field.binding);
    if (!target) continue;
    const value = row.values[field.id] ?? null;
    if (field.kind === "text") {
      if (field.omitWhenEmpty && (value === null || value === "")) { omitted.add(target.id); continue; }
      const lines = typeof value === "string" ? value.split(/\r\n?|\n/u) : [""];
      if (lines.length > 2500) fail("$.body", "too many expanded nodes");
      const lineBreak = target.children.find((child): child is ElementNode => child.type === "element" && child.tag === "br");
      target.children = lines.flatMap((text, index): PageNode[] => index === 0 ? [{ type: "text", text }] : [
        { type: "element", id: `${target.id}\u0000line${index}`, tag: "br", children: [], ...(lineBreak?.style ? { style: lineBreak.style } : {}) }, { type: "text", text }
      ]);
    }
    else if (field.kind === "link") {
      target.attrs ??= {};
      if (typeof value === "string" && value) target.attrs.href = value; else delete target.attrs.href;
      if (!Object.keys(target.attrs).length) delete target.attrs;
    } else if (field.kind === "image") {
      target.attrs ??= {};
      if (target.tag === "source") {
        delete target.attrs.src;
        if (value && typeof value === "object" && "asset" in value) { target.asset = { ...value.asset }; delete target.attrs.srcSet; }
        else if (value && typeof value === "object" && "src" in value) { delete target.asset; target.attrs.srcSet = value.src; }
        else omitted.add(target.id);
      } else {
        const picture = [...targets.values()].find((node) => node.tag === "picture" && node.children.includes(target));
        if (picture && !picture.children.some((child) => child.type === "element" && child.tag === "source" && imageBindings.has(child.id))) {
          picture.children = picture.children.filter((child) => child.type !== "element" || child.tag !== "source");
        }
        delete target.attrs.srcSet;
        if (value && typeof value === "object" && "asset" in value && "alt" in value && typeof value.alt === "string") { target.asset = { ...value.asset }; delete target.attrs.src; target.attrs.alt = value.alt; }
        else if (value && typeof value === "object" && "src" in value && "alt" in value && typeof value.alt === "string") { delete target.asset; target.attrs.src = value.src; target.attrs.alt = value.alt; }
        else omitted.add(target.id);
      }
    } else if (value !== null) {
      const base = (target.style ??= {}).base ??= {};
      if (field.kind === "backgroundImage" && (value === "none" || typeof value === "object" && "asset" in value)) base.backgroundImage = value === "none" ? value : { asset: { ...value.asset } };
      else if ((field.kind === "backgroundColor" || field.kind === "color") && (typeof value === "string" || typeof value === "object" && "token" in value)) base[field.kind] = typeof value === "object" ? { token: value.token } : value;
    }
  }
  if (omitted.size) {
    const keep = (node: PageNode): boolean => {
      if (node.type !== "element") return true;
      if (omitted.has(node.id)) return false;
      node.children = node.children.filter(keep);
      return node.tag !== "picture" || node.children.at(-1)?.type === "element" && (node.children.at(-1) as ElementNode).tag === "img";
    };
    root.children = root.children.filter(keep);
  }
}

/** Expand canonical list templates into ordinary render nodes and remove all itemList metadata. */
export function projectItemLists(document: PageDocument, nodeLimit = PROJECTED_NODE_LIMIT): ItemListProjection {
  const origins = new Map<string, ItemListOrigin>(), used = new Set<string>();
  // Most pages do not contain a static list. Preserve their document identity and
  // avoid cloning the entire tree on every editor/render pass.
  if (!hasItemList(document.body)) return { document, origins };
  const usedHtmlIds = new Set<string>();
  let nodeCount = 0, textLength = 0;
  const spend = (node: PageNode): void => {
    if (++nodeCount > nodeLimit) fail("$.body", "too many expanded nodes");
    if (node.type === "text" && (textLength += node.text.length) > 1000000) fail("$.body", "too much expanded text");
  };
  const collectOutside = (nodes: readonly PageNode[]): void => {
    for (const node of nodes) {
      spend(node);
      if (node.type === "text") continue;
      used.add(node.id);
      if (node.type === "element") {
        if (typeof node.attrs?.id === "string") usedHtmlIds.add(node.attrs.id);
        if (!node.itemList) collectOutside(node.children);
      }
    }
  };
  collectOutside(document.body);
  const expand = (source: ElementNode, itemList: ItemList, templateChildren: PageNode[]): ElementNode[] => {
    const template = templateChildren[0] as ElementNode, templateIds = new Set(elements(template).keys());
    return itemList.rows.map((row) => {
      const clone = structuredClone(template);
      applyValues(clone, itemList, row);
      const htmlIds = new Map<string, string>();
      const targets = elements(clone);
      for (const node of targets.values()) {
        if (typeof node.attrs?.id !== "string") continue;
        const id = projectedId(source.id, row.id, node.id);
        if (usedHtmlIds.has(id)) fail("$.body", "static list generated duplicate HTML ID");
        usedHtmlIds.add(id); htmlIds.set(node.attrs.id, id); node.attrs.id = id;
      }
      for (const node of targets.values()) {
        const attrs = node.attrs;
        if (!attrs) continue;
        for (const key of labelReferences) {
          const ids = attrs[key];
          if (typeof ids !== "string") continue;
          attrs[key] = ids.split(" ").map((id) => {
            const label = htmlIds.get(id);
            if (!label) fail("$.body", "static list row is missing its label target");
            return label;
          }).join(" ");
        }
        if (typeof attrs.href === "string" && attrs.href.startsWith("#")) {
          const target = htmlIds.get(attrs.href.slice(1));
          if (target) attrs.href = `#${target}`;
        }
      }
      const rowIds = new Map<string, string>();
      const rename = (node: PageNode): void => {
        spend(node);
        if (node.type !== "element") return;
        const templateNodeId = node.id, id = projectedId(source.id, row.id, templateNodeId);
        if (used.has(id)) fail("$.body", "static list generated duplicate node ID");
        used.add(id); node.id = id; rowIds.set(templateNodeId, id);
        if (!templateNodeId.includes("\u0000")) origins.set(id, { listId: source.id, rowId: row.id, templateNodeId });
        node.children.forEach(rename);
      };
      rename(clone);
      // テンプレートの中を指す when は同じ行の複製へ。空欄で省いた要素を指すものは外し、一覧の外を指すものはそのまま。
      remapWhenTargets([clone], (id) => rowIds.get(id) ?? (templateIds.has(id) ? undefined : id));
      return clone;
    });
  };
  const visit = (nodes: readonly PageNode[]): PageNode[] => nodes.map((source): PageNode => {
    if (source.type !== "element") return source;
    const { itemList, children: templateChildren, ...ordinary } = source;
    if (itemList) return { ...ordinary, children: expand(source, itemList, templateChildren) };
    if (source.interaction?.type === "carousel" && source.interaction.binding.slideIds.length === 1) {
      const markerId = source.interaction.binding.slideIds[0];
      const marker = templateChildren.find((child): child is ElementNode => child.type === "element" && child.id === markerId && child.tag === "div" && !!child.itemList);
      if (marker?.itemList) {
        const slides = expand(marker, marker.itemList, marker.children);
        const children = templateChildren.flatMap((child) => child === marker ? slides : visit([child]));
        return { ...ordinary, interaction: { ...source.interaction, binding: { ...source.interaction.binding, slideIds: slides.map((slide) => slide.id) } }, children };
      }
    }
    return { ...ordinary, children: visit(templateChildren) };
  });
  return { document: { ...document, body: visit(document.body) }, origins };
}

export type ItemListRowChange = { type: "add" | "duplicate" | "remove" } | { type: "move"; to: number };
export const itemListRowLimits = (list: ElementNode): { readonly min: number; readonly max: number } =>
  list.tag === "div" ? CAROUSEL_ITEM_LIST_ROW_LIMITS : { min: 0, max: ITEM_LIST_LIMITS.rows };

/** 行を増減・並べ替えできない理由。できるときは undefined。 */
export function itemListRowProblem(list: ElementNode, rowId: string, change: ItemListRowChange): string | undefined {
  const rows = list.itemList?.rows ?? [], at = rows.findIndex(({ id }) => id === rowId), { min, max } = itemListRowLimits(list);
  if (at < 0) return "選択した行が見つかりません。";
  if (change.type === "remove") return rows.length <= min ? `このリストには${min}行以上が必要です。` : undefined;
  if (change.type !== "move") return rows.length >= max ? `行は${max}件までです。` : undefined;
  return change.to < 0 || change.to >= rows.length || change.to === at ? "これ以上は移動できません。" : undefined;
}

/** 選んだ行を基準に行を変え、変更後に選ぶ行も返す。行が無くなったときの rowId は undefined。 */
export function changeItemListRow(source: ItemList, rowId: string, change: ItemListRowChange, newRowId: string): { itemList: ItemList; rowId: string | undefined } {
  const itemList = structuredClone(source), { rows } = itemList, at = rows.findIndex(({ id }) => id === rowId);
  if (at < 0) throw new Error("選択した行が見つかりません。");
  if (change.type === "remove") {
    rows.splice(at, 1);
    return { itemList, rowId: (rows[at] ?? rows[at - 1])?.id };
  }
  if (change.type === "move") {
    const [row] = rows.splice(at, 1);
    rows.splice(change.to, 0, row!);
    return { itemList, rowId };
  }
  const values = change.type === "duplicate" ? structuredClone(rows[at]!.values) : Object.fromEntries(itemList.fields.map(({ id }) => [id, null]));
  rows.splice(at + 1, 0, { id: newRowId, values });
  return { itemList, rowId: newRowId };
}
