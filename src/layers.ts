import type { ElementTag, EmbedProvider, PageDocument, PageNode } from "./types.js";
import { indexedNodesById } from "./node-tree.js";

export type LayerKind = "box" | "image" | "text" | "component" | "instance";
export type LayerEntry = {
  id: string;
  parentId: string | null;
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
const plain = (node: PageNode): string => node.type === "text" ? node.text : node.type === "element" ? node.children.map(plain).join(" ") : "";
const firstText = (node: PageNode): string => {
  if (node.type === "text") return node.text;
  if (node.type !== "element") return "";
  for (const child of node.children) {
    const value = firstText(child);
    if (value.trim()) return value;
  }
  return "";
};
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
  if (node.icon) return "アイコン";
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
  if (node.type !== "element" || node.name !== undefined || node.icon || node.embed || textTags.has(node.tag)
    || ["img", "picture", "video"].includes(node.tag)) return base;
  const accessibleName = [node.attrs?.["aria-label"], node.attrs?.title]
    .find((value): value is string => typeof value === "string" && value.trim() !== "");
  const content = excerpt(accessibleName ?? firstText(node));
  return content ? `${elementTypeLabel[node.tag] ?? "ボックス"}: ${content}` : base;
}

export function layerKind(node: Exclude<PageNode, { type: "text" }>): LayerKind {
  if (node.type === "component") return "component";
  if (node.type === "instance") return "instance";
  if (node.icon || node.embed || node.tag === "video" || node.tag === "img" || node.tag === "picture" || node.tag === "svg") return "image";
  return textTags.has(node.tag) ? "text" : "box";
}

/** PageDocument の順序と親子関係をそのまま投影する。ID が各行の正本で、path は現在文書でだけ有効な派生値。 */
export function projectLayers(document: PageDocument, labels: LayerLabels = {}): LayerEntry[] {
  const result: LayerEntry[] = [];
  function visit(nodes: readonly PageNode[], parentPath: readonly number[], parentId: string | null): void {
    nodes.forEach((node, index) => {
      if (node.type === "text") return;
      const path = [...parentPath, index];
      // SVG はキャンバスとレイヤーの両方で一つの箱として扱い、内部の図形を GUI の編集対象にしない。
      const children = node.type === "element" && node.tag !== "svg" ? node.children : [];
      result.push({ id: node.id, parentId, path, depth: path.length - 1, kind: layerKind(node), label: layerLabel(node, labels), node, hasChildren: children.some((child) => child.type !== "text") });
      if (node.type === "element" && node.tag !== "svg") visit(node.children, path, node.id);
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
