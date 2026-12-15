import { ITEM_LIST_LIMITS, projectItemLists } from "./item-list.js";
import { remapWhenTargets } from "./node-tree.js";
import type { ElementNode, ItemList, ItemListField, ItemListImageValue, ItemListValue, PageDocument, PageNode } from "./types.js";

const textTags = new Set(["div", "section", "article", "header", "footer", "main", "nav", "aside", "h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "a", "li", "dt", "dd", "strong", "em", "b", "i", "small", "blockquote", "figcaption", "time"]);
const cardTags = new Set(["div", "section", "article", "aside", "figure"]);
const forbiddenTags = new Set(["form", "input", "textarea", "select", "option", "button", "fieldset", "legend", "label"]);
const idAttributes = new Set(["id", "htmlFor", "aria-labelledby", "aria-describedby"]);

export function isItemListConversionTarget(node: ElementNode): boolean {
  return cardTags.has(node.tag) || node.tag === "ul" || node.tag === "ol";
}

type Candidate = { kind: ItemListField["kind"]; binding: string; path: readonly number[]; label: string };

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${stable(entry)}`).join(",")}}`;
  return JSON.stringify(value);
}

function hash(value: string): string {
  let result = 2166136261;
  for (let index = 0; index < value.length; index++) result = Math.imul(result ^ value.charCodeAt(index), 16777619);
  return (result >>> 0).toString(36);
}

function generatedId(owner: string, suffix: string): string {
  const prefix = owner.slice(0, Math.max(1, 70 - suffix.length));
  return `${prefix}_${suffix}_${hash(owner + "\u0000" + suffix)}`.slice(0, 80);
}

function plainText(node: ElementNode): string | undefined {
  if (!textTags.has(node.tag) || !node.children.every((child) => child.type === "text" || child.type === "element" && child.tag === "br" && Object.keys(child).every((key) => ["type", "id", "tag", "children"].includes(key)) && child.children.length === 0)) return undefined;
  // HTML で折り畳まれるテキストノード内の改行は空白にし、br を表の改行として引き継ぐ。
  return node.children.map((child) => child.type === "text" ? child.text.replace(/\r\n?|\n/gu, " ") : "\n").join("");
}

function at(root: ElementNode, path: readonly number[]): ElementNode {
  let node = root;
  for (const index of path) {
    const child: PageNode | undefined = node.children[index];
    if (!child || child.type !== "element") throw new Error("カードの要素構造が行ごとに異なります。");
    node = child;
  }
  return node;
}

function inspect(root: ElementNode): Candidate[] {
  const result: Candidate[] = [], counts = { text: 0, image: 0, link: 0 };
  const visit = (node: ElementNode, path: number[]): void => {
    if (node.itemList) throw new Error("入れ子の静的リストはリスト化できません。");
    if (forbiddenTags.has(node.tag)) throw new Error(`フォーム要素 <${node.tag}> を含むカードはリスト化できません。`);
    if (node.interaction || node.embed || node.icon) throw new Error(`操作や埋め込みを持つ要素 <${node.tag}> は繰り返せません。`);
    if (Object.keys(node.attrs ?? {}).some((name) => idAttributes.has(name))) throw new Error(`HTML ID または参照属性を持つ要素 <${node.tag}> は繰り返せません。`);
    if (node.tag === "source") throw new Error("source を含む画像は、幅別の画像を保ったままリスト化できません。");
    if (node.tag === "img") {
      if (node.attrs?.srcSet !== undefined) throw new Error("srcSet を持つ画像は値を失わずにリスト化できません。");
      result.push({ kind: "image", binding: node.id, path, label: node.name ?? `画像 ${++counts.image}` });
    }
    if (node.tag === "a") result.push({ kind: "link", binding: node.id, path, label: `${node.name ?? `リンク ${++counts.link}`} URL` });
    if (plainText(node) !== undefined) result.push({ kind: "text", binding: node.id, path, label: node.name ?? `テキスト ${++counts.text}` });
    for (const [index, child] of node.children.entries()) {
      if (child.type === "component" || child.type === "instance") throw new Error("コンポーネントを含むカードはリスト化できません。");
      if (child.type === "element" && plainText(node) === undefined) visit(child, [...path, index]);
    }
  };
  visit(root, []);
  if (!result.length) throw new Error("表の列にできるテキスト、画像、リンクがカード内にありません。");
  if (result.length > ITEM_LIST_LIMITS.fields) throw new Error(`リスト化できる列は${ITEM_LIST_LIMITS.fields}件までです。`);
  return result;
}

function comparable(node: ElementNode): unknown {
  const attrs = { ...node.attrs };
  if (node.tag === "img") { delete attrs.src; delete attrs.alt; }
  if (node.tag === "a") delete attrs.href;
  const fixed = {
    type: node.type, name: node.name, tag: node.tag, formCompletionPageId: node.formCompletionPageId,
    ...(node.tag === "img" ? {} : { asset: node.asset }), icon: node.icon, embed: node.embed, interaction: node.interaction,
    ...(Object.keys(attrs).length ? { attrs } : {}), style: node.style
  };
  return fixed;
}

function value(node: ElementNode, kind: ItemListField["kind"]): ItemListValue {
  if (kind === "text") return plainText(node) ?? "";
  if (kind === "link") return typeof node.attrs?.href === "string" ? node.attrs.href : null;
  const alt = typeof node.attrs?.alt === "string" ? node.attrs.alt : "";
  if (node.asset) return { asset: structuredClone(node.asset), alt } satisfies ItemListImageValue;
  return typeof node.attrs?.src === "string" ? { src: node.attrs.src, alt } satisfies ItemListImageValue : null;
}

function buildList(rows: readonly ElementNode[]): ItemList {
  const template = rows[0]!, candidates = inspect(template);
  for (const [rowIndex, row] of rows.entries()) for (const candidate of candidates) {
    const current = at(row, candidate.path), canonical = at(template, candidate.path);
    if (current.tag !== canonical.tag) throw new Error(`${rowIndex + 1}行目の <${current.tag}> は共通テンプレートの <${canonical.tag}> とタグが異なります。`);
    if (stable(comparable(current)) !== stable(comparable(canonical))) {
      throw new Error(`${rowIndex + 1}行目の <${current.tag}> は固定の属性、スタイル、または構造が共通テンプレートと異なります。`);
    }
  }
  const fields = candidates.map((candidate): ItemListField => ({
    id: `f_${candidate.kind}_${hash(candidate.path.join(".") + ":" + candidate.kind)}`,
    label: candidate.label, kind: candidate.kind, binding: candidate.binding
  }));
  return { fields, rows: rows.map((row) => ({ id: row.id, values: Object.fromEntries(candidates.map((candidate, index) => [fields[index]!.id, value(at(row, candidate.path), candidate.kind)])) })) };
}

function ensureEquivalent(rows: readonly ElementNode[]): void {
  const template = rows[0]!, candidates = inspect(template), byPath = new Map(candidates.map((candidate) => [candidate.path.join("."), candidate]));
  const compare = (left: ElementNode, right: ElementNode, path: number[], row: number): void => {
    const candidate = byPath.get(path.join("."));
    if (left.tag !== right.tag) throw new Error(`${row + 1}行目のタグ <${right.tag}> が共通テンプレートの <${left.tag}> と異なります。`);
    if (stable(comparable(left)) !== stable(comparable(right))) throw new Error(`${row + 1}行目の <${right.tag}> は固定の属性、スタイル、または構造が共通テンプレートと異なります。`);
    if (candidate?.kind === "text") {
      if (plainText(right) === undefined) throw new Error(`${row + 1}行目の <${right.tag}> に共通テンプレートへ引き継げない装飾や要素があります。`);
      return;
    }
    if (left.children.length !== right.children.length) throw new Error(`${row + 1}行目の子要素数が共通テンプレートと異なります。`);
    for (const [index, child] of left.children.entries()) {
      const other = right.children[index];
      if (child.type !== other?.type) throw new Error(`${row + 1}行目の要素構造が共通テンプレートと異なります。`);
      if (child.type === "text") { if (child.text !== (other as typeof child).text) throw new Error(`${row + 1}行目の固定テキストが共通テンプレートと異なります。`); }
      else if (child.type === "element") compare(child, other as ElementNode, [...path, index], row);
      else throw new Error("コンポーネントを含むカードはリスト化できません。");
    }
  };
  rows.slice(1).forEach((row, index) => compare(template, row, [], index + 1));
}

/** 行の when が同じ行の中を指すなら、1行目（テンプレート）の同じ位置の要素へそろえる。別の行を指す when はそろえられない。 */
function alignWhen(rows: readonly ElementNode[]): ElementNode[] {
  const owners = new Map<string, number>();
  const own = (node: PageNode, row: number): void => {
    if (node.type === "text") return;
    owners.set(node.id, row);
    if (node.type === "element") node.children.forEach((child) => own(child, row));
  };
  rows.forEach(own);
  return rows.map((source, index) => {
    const row = structuredClone(source), ids = new Map<string, string>();
    const pair = (node: ElementNode, template: ElementNode): void => {
      ids.set(node.id, template.id);
      node.children.forEach((child, childIndex) => {
        const other = template.children[childIndex];
        if (child.type === "element" && other?.type === "element") pair(child, other);
      });
    };
    pair(row, rows[0]!);
    remapWhenTargets([row], (id) => {
      const owner = owners.get(id);
      if (owner === undefined) return id;
      if (owner !== index) throw new Error(`${index + 1}行目の見た目の条件（when）が${owner + 1}行目の要素を指しているため、共通テンプレートにそろえられません。条件は同じ行の中か一覧の外の要素を指すようにしてください。`);
      return ids.get(id) ?? id;
    });
    return row;
  });
}

function detach(node: ElementNode): ElementNode {
  const document: PageDocument = { schemaVersion: 1, siteId: "conversion", pageId: "conversion", locale: "ja", revision: 1, title: "conversion", tokens: {}, body: [structuredClone(node)] };
  return projectItemLists(document).document.body[0] as ElementNode;
}

/** Convert one supported ordinary card/list to the canonical static-list state, or detach it. */
export function convertItemListNode(source: ElementNode, enabled: boolean): ElementNode {
  if (!enabled) {
    if (!source.itemList) throw new Error("静的リストを選択してください。");
    return detach(source);
  }
  if (source.itemList) throw new Error("選択した要素はすでに静的リストです。");
  const divList = source.tag === "div" && source.children.every((child) => child.type === "element" && child.tag === "li");
  if ((source.tag === "ul" || source.tag === "ol" || divList) && source.children.length) {
    const rows = alignWhen(source.children.map((child) => {
      if (child.type !== "element" || child.tag !== "li") throw new Error("リスト化できるのは、すべての直下要素が li の ul/ol です。");
      return child;
    }));
    ensureEquivalent(rows);
    const converted = structuredClone(source);
    if (divList) {
      converted.tag = "ul";
      const base = converted.style?.base;
      converted.style = { ...converted.style, base: { ...(base?.margin === undefined ? { margin: 0 } : {}),
        ...(base?.padding === undefined && base?.paddingLeft === undefined ? { paddingLeft: 0 } : {}), ...base } };
    }
    return { ...converted, itemList: buildList(rows), children: [structuredClone(rows[0]!)] };
  }
  if (source.tag === "ul" || source.tag === "ol") throw new Error("空の通常リストには共通テンプレートがないためリスト化できません。");
  if (!cardTags.has(source.tag)) throw new Error(`単独でリスト化できるカードは div、section、article、aside、figure です（選択中: <${source.tag}>）。`);
  inspect(source);
  const templateId = generatedId(source.id, "template"), cardId = generatedId(source.id, "card");
  const ids = new Set<string>();
  const collect = (node: PageNode): void => { if (node.type !== "text") { ids.add(node.id); if (node.type === "element") node.children.forEach(collect); } };
  collect(source);
  if (ids.has(templateId) || ids.has(cardId)) throw new Error("リスト化に必要な内部IDが既存要素と重複します。要素IDを変更してから再試行してください。");
  const { id, name, ...ordinary } = structuredClone(source), card: ElementNode = { ...ordinary, id: cardId };
  // カードの ID が変わるので、カード自身を指す when を付け替える（そのままだと外側の ul を指す）。
  remapWhenTargets([card], (target) => target === id ? cardId : target);
  const template: ElementNode = { type: "element", id: templateId, tag: "li", style: { base: { display: "contents" } }, children: [card] };
  return { type: "element", id, ...(name ? { name } : {}), tag: "ul", style: { base: { display: "contents" } }, itemList: buildList([template]), children: [template] };
}
