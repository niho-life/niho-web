import type { ElementTag, EmbedProvider, PageDocument, PageNode } from "./types.js";
import { projectItemLists, projectedId } from "./item-list.js";
import { indexedNodesById } from "./node-tree.js";

export type LayerKind = "box" | "image" | "text" | "component" | "instance";
/** 静的リストの行。number は画面に出す行番号（1 から）、root は行そのもの（リスト直下の要素）。 */
export type LayerRow = { listId: string; rowId: string; number: number; root: boolean };
export type LayerEntry = {
  id: string;
  /** 保存文書の要素の ID。静的リストの行では共通のひな形を指し、複数の行で同じになる。 */
  sourceId: string;
  row?: LayerRow;
  parentId: string | null;
  /** 保存文書での位置。 */
  path: number[];
  depth: number;
  kind: LayerKind;
  label: string;
  node: Exclude<PageNode, { type: "text" }>;
  hasChildren: boolean;
};
export type LayerLabels = {
  blocks?: Readonly<Record<string, string>>;
  components?: ReadonlyMap<string, string>;
};

const textTags = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "span", "label", "button", "a"]);
/** アイコン用フォントの i は、文字がアイコンの名前（keyboard_arrow_down など）なので内容として扱わない。 */
const isIconText = (node: PageNode): boolean => node.type === "element" && node.tag === "i" && node.children.length === 1
  && node.children[0]?.type === "text" && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u.test(node.children[0].text.trim());
const firstText = (node: PageNode): string => {
  if (node.type === "text") return node.text;
  if (node.type !== "element" || isIconText(node)) return "";
  for (const child of node.children) {
    const value = firstText(child);
    if (value.trim()) return value;
  }
  return "";
};
const plain = (node: PageNode): string => node.type === "text" ? node.text : node.type === "element" && !isIconText(node) ? node.children.map(plain).join(" ") : "";
const searchableText = (node: PageNode): string => {
  if (node.type === "text") return node.text;
  if (node.type === "element") return node.children.map(searchableText).join(" ");
  const props = node.props ?? {};
  return Object.values(props).filter((value): value is string => typeof value === "string").join(" ");
};
const excerpt = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 32);
const embedLabels: Record<EmbedProvider, string> = { map: "Map", youtube: "YouTube", vimeo: "Vimeo", lottie: "Lottie", facebook: "Facebook", x: "X", instagram: "Instagram", blank: "Blank", url: "外部URL" };

/** 要素の種類の表示名。レイヤー行・移動先・インスペクタの見出しで共通に使う。 */
export const elementTypeLabel: Record<ElementTag, string> = {
  div: "ボックス", section: "セクション", article: "記事", header: "ヘッダー", footer: "フッター", main: "メイン領域", nav: "ナビゲーション", aside: "補足領域",
  h1: "見出し1", h2: "見出し2", h3: "見出し3", h4: "見出し4", h5: "見出し5", h6: "見出し6", p: "段落", span: "インラインテキスト",
  a: "リンク", img: "画像", picture: "画像領域", source: "画像候補", video: "動画", ul: "箇条書き", ol: "番号付きリスト", li: "リスト項目",
  dl: "説明リスト", dt: "説明見出し", dd: "説明内容", strong: "強調", em: "強勢", b: "太字", i: "斜体", small: "補足テキスト",
  blockquote: "引用", figure: "図版", figcaption: "図版説明", br: "改行", hr: "区切り", time: "日時", details: "トグル", summary: "トグルの見出し",
  form: "フォーム", label: "項目ラベル", input: "入力欄", textarea: "複数行入力", select: "選択メニュー", option: "選択肢", button: "ボタン", fieldset: "選択肢グループ", legend: "グループ見出し",
  table: "表", caption: "表題", colgroup: "列グループ", col: "列", thead: "表の見出し", tbody: "表の本文", tfoot: "表のフッター", tr: "表の行", th: "見出しセル", td: "セル",
  svg: "SVG", g: "SVGグループ", path: "SVGパス", circle: "円", ellipse: "楕円", line: "線", polyline: "折れ線", polygon: "多角形", rect: "四角形"
};
/** レイヤー一覧以外でも使う、要素の意味・明示名に基づく表示名。 */
export function layerTypeLabel(node: Exclude<PageNode, { type: "text" }>, labels: LayerLabels = {}): string {
  if (node.name !== undefined) return node.name;
  if (node.type === "component") return labels.blocks?.[node.block] ?? "コンポーネント";
  if (node.type === "instance") return labels.components?.get(node.component) ?? "コンポーネント";
  if (node.icon || isIconText(node)) return "アイコン";
  if (node.embed) return embedLabels[node.embed.provider];
  if (node.tag === "video") return "動画";
  if (node.tag === "img" || node.tag === "picture") return "画像";
  if (textTags.has(node.tag)) {
    const value = excerpt(plain(node));
    return value || "テキスト";
  }
  return elementTypeLabel[node.tag] ?? "ボックス";
}

/** 要素の中の最初の文字。要素を見分けるための短い抜き出し。 */
export const layerContent = (node: PageNode): string => excerpt(firstText(node));

/** レイヤー一覧では、名前のない構造要素に種類と先頭の内容を表示する。 */
export function layerLabel(node: Exclude<PageNode, { type: "text" }>, labels: LayerLabels = {}): string {
  const base = layerTypeLabel(node, labels);
  if (node.type !== "element" || node.name !== undefined || node.icon || isIconText(node) || node.embed || textTags.has(node.tag)
    || ["img", "picture", "video"].includes(node.tag)) return base;
  const accessibleName = [node.attrs?.["aria-label"], node.attrs?.title]
    .find((value): value is string => typeof value === "string" && value.trim() !== "");
  const content = excerpt(accessibleName ?? firstText(node));
  return content ? `${elementTypeLabel[node.tag] ?? "ボックス"}: ${content}` : base;
}

export function layerKind(node: Exclude<PageNode, { type: "text" }>): LayerKind {
  if (node.type === "component") return "component";
  if (node.type === "instance") return "instance";
  if (node.icon || isIconText(node) || node.embed || node.tag === "video" || node.tag === "img" || node.tag === "picture" || node.tag === "svg") return "image";
  return textTags.has(node.tag) ? "text" : "box";
}

/** 行は番号で区別し、名前にはその行の内容を出す。ひな形に付けた名前は全行に共通なので前に添える。 */
function rowLabel(node: Exclude<PageNode, { type: "text" }>, labels: LayerLabels): string {
  const content = excerpt(firstText(node));
  return node.name !== undefined && content ? `${node.name}: ${content}` : content || layerTypeLabel(node, labels);
}

/**
 * PageDocument の順序と親子関係を投影する。静的リストは、共通のひな形ではなくキャンバスに描く行を並べる。
 * ID が各行の正本で、path は現在文書でだけ有効な派生値。
 */
export function projectLayers(document: PageDocument, labels: LayerLabels = {}): LayerEntry[] {
  const result: LayerEntry[] = [], projection = projectItemLists(document);
  const projected = (id: string) => indexedNodesById(projection.document, id)[0]?.node;
  const layerChildren = (node: PageNode): readonly PageNode[] => node.type === "element" && node.tag !== "svg" ? node.children : [];
  function push(node: Exclude<PageNode, { type: "text" }>, path: readonly number[], depth: number, parentId: string | null, row?: LayerRow, shown = node, hasRows = false): void {
    // SVG はキャンバスとレイヤーの両方で一つの箱として扱い、内部の図形を GUI の編集対象にしない。
    result.push({ id: node.id, sourceId: row ? projection.origins.get(node.id)!.templateNodeId : node.id, ...(row ? { row } : {}), parentId, path: [...path], depth,
      kind: layerKind(node), label: row?.root ? rowLabel(node, labels) : layerLabel(shown, labels), node, hasChildren: hasRows || layerChildren(node).some((child) => child.type !== "text") });
  }
  function visitRow(node: PageNode, depth: number, parentId: string, row: LayerRow): void {
    if (node.type === "text") return;
    const templateId = projection.origins.get(node.id)?.templateNodeId;
    const path = pathForNodeId(document, templateId);
    if (!path) return;
    push(node, path, depth, parentId, row);
    layerChildren(node).forEach((child) => visitRow(child, depth + 1, node.id, { ...row, root: false }));
  }
  function visit(nodes: readonly PageNode[], parentPath: readonly number[], parentId: string | null): void {
    nodes.forEach((node, index) => {
      if (node.type === "text") return;
      const path = [...parentPath, index], template = node.type === "element" && node.itemList ? node.children[0] : undefined;
      const rows = node.type === "element" && node.itemList && template?.type === "element"
        ? node.itemList.rows.flatMap(({ id: rowId }, at) => {
          const item = projected(projectedId(node.id, rowId, template.id));
          return item ? [{ item, row: { listId: node.id, rowId, number: at + 1, root: true } }] : [];
        }) : [];
      // 名前には、ひな形の仮の文字ではなく実際に出る行の内容を使う。
      const drawn = rows.length && node.type === "element" ? { ...node, children: rows.map(({ item }) => item) } : projected(node.id);
      push(node, path, path.length - 1, parentId, undefined, drawn && drawn.type !== "text" ? drawn : node, rows.length > 0);
      // 行が無いリストでも共通のデザインを選べるよう、そのときだけひな形を出す。
      if (rows.length) rows.forEach(({ item, row }) => visitRow(item, path.length, node.id, row));
      else visit(layerChildren(node), path, node.id);
    });
  }
  visit(document.body, [], null);
  return result;
}

/** 配列位置は保持せず、現在の文書から安定 ID の path を引き直す。 */
export function pathForNodeId(document: PageDocument, id: string | null | undefined): number[] | null {
  if (!id) return null;
  const entry = indexedNodesById(document, id)[0];
  return entry ? [...entry.path] : null;
}

export function visibleLayers(entries: readonly LayerEntry[], expanded: ReadonlySet<string>): LayerEntry[] {
  const hidden = new Set<string>();
  const result: LayerEntry[] = [];
  for (const entry of entries) {
    if (entry.parentId && hidden.has(entry.parentId)) hidden.add(entry.id);
    else result.push(entry);
    if (entry.hasChildren && !expanded.has(entry.id)) hidden.add(entry.id);
  }
  return result;
}

export function layerSearchMatches(entries: readonly LayerEntry[], query: string): Set<string> {
  const matches = new Set<string>();
  const normalize = (value: string) => value.normalize("NFKC").replace(/\s+/gu, " ").toLowerCase();
  const needle = normalize(query).trim();
  if (!needle) return matches;
  // 子の文字も検索し、名前を付けて表示ラベルが置き換わった後も本文から見つける。
  for (const entry of entries) {
    if (normalize(entry.label).includes(needle) || normalize(searchableText(entry.node)).includes(needle)) matches.add(entry.id);
  }
  return matches;
}

/** 表示倍率はページ幅と独立し、作業領域へ収める場合も 100% を越えて拡大しない。 */
export function fitCanvasScale(pageWidth: number, availableWidth: number): number {
  if (!Number.isFinite(pageWidth) || pageWidth <= 0 || !Number.isFinite(availableWidth) || availableWidth <= 0) return 1;
  return Math.max(0.1, Math.min(1, availableWidth / pageWidth));
}

/** 倍率後も作業領域の高さを使えるよう、iframe が持つ実寸の viewport 高を返す。 */
export function canvasViewportHeight(scale: number, availableHeight: number, minimum = 800): number {
  const floor = Number.isFinite(minimum) && minimum > 0 ? minimum : 800;
  if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(availableHeight) || availableHeight <= 0) return floor;
  return Math.max(floor, Math.ceil(availableHeight / scale));
}
