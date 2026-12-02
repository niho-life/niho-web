import { neutralStyleValue, type EditorOperation, type NodePath } from "./editor-model.js";
import type { EditorTier, TierKey } from "./style-model.js";
import { textStyleProperties } from "./style-values.js";
import type { ComponentNode, ElementNode, InstanceNode, PageDocument, StyleDeclarations, StyleProperty, StyleValue } from "./types.js";

/**
 * GUI の見た目の書込み（STUDIO と同じ考え方）。文書は mobile-first のまま（base がすべての幅、responsive がその幅から上の上書き）。
 *
 * 表示している段 k で値を変えると:
 * 1. 段 k と、k から狭い側へ続く「k と同じ値の段」が新しい値になる。狭い段で値が違う欄（上書き）は、その値を残す。
 * 2. 広い段（k より上）の見た目は変えない。
 * 3. 広い段に値が無く、残す値も決められない欄は、広い段にも同じ値が効く（spread に入れて知らせる）。
 *
 * 書く場所: 同じ値の続きの一番狭い段 lo に書き、lo より上で k までの段の同じ欄の指定は外す。k の1つ上の段に自分の指定が無ければ、
 * 変更前の値をその段へ書いて広い段を保つ。余白・枠線の太さは一括指定と上下左右をまとめて1つの欄として比べる。
 * CLI（niho-edit）の responsive は、今までどおり段を明示して書く。
 */
export type StylePlanValues = Partial<Record<StyleProperty, StyleValue | undefined>>;
export type StylePlan = { readonly writes: readonly { readonly breakpoint: TierKey; readonly values: StylePlanValues }[]; readonly spread: readonly StyleProperty[] };
type StyledNode = ElementNode | ComponentNode | InstanceNode;

const boxGroups = {
  margin: ["margin", "marginTop", "marginRight", "marginBottom", "marginLeft"],
  padding: ["padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft"],
  borderWidth: ["borderWidth", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"]
} as const satisfies Record<string, readonly StyleProperty[]>;
type BoxGroup = keyof typeof boxGroups;
const boxGroupOf = (property: StyleProperty): BoxGroup | undefined =>
  (Object.keys(boxGroups) as BoxGroup[]).find((group) => (boxGroups[group] as readonly string[]).includes(property));

const ownAt = (node: StyledNode, key: TierKey): StyleDeclarations | undefined =>
  key === "base" ? node.style?.base : node.style?.responsive?.find((entry) => entry.minWidth === key)?.declarations;
/** base（幅 0）から広い順ではなく、効く順（狭い → 広い）に並べた宣言。start より広い段は含めない。 */
const entriesUpTo = (node: StyledNode, start: number): StyleDeclarations[] => [
  ...(node.style?.base ? [node.style.base] : []),
  ...[...(node.style?.responsive ?? [])].sort((a, b) => a.minWidth - b.minWidth).filter((entry) => entry.minWidth <= start).map((entry) => entry.declarations)
];
/** 幅 start で効くノード自身の宣言（狭い段の指定を含む）。表示用で、余白の一括指定と辺の重なりは解かない。 */
export const nodeDeclarationsAt = (node: StyledNode, start: number): StyleDeclarations => Object.assign({}, ...entriesUpTo(node, start)) as StyleDeclarations;
/** ノード自身の宣言から決まる、幅 start での値。 */
export function nodeStyleValueAt(node: StyledNode, property: StyleProperty, start: number): StyleValue | undefined {
  let value: StyleValue | undefined;
  for (const declarations of entriesUpTo(node, start)) if (declarations[property] !== undefined) value = declarations[property];
  return value;
}
/** ノードの値が無いときに使う文字スタイルの値（幅 start）。 */
export function textStyleValueAt(document: PageDocument, node: StyledNode, property: StyleProperty, start: number): StyleValue | undefined {
  const name = node.style?.textStyle, style = name ? document.textStyles?.[name] : undefined;
  if (!style || !(textStyleProperties as readonly string[]).includes(property)) return undefined;
  let value = (style.base as StyleDeclarations)[property];
  for (const entry of [...(style.responsive ?? [])].sort((a, b) => a.minWidth - b.minWidth)) {
    const next = (entry.declarations as StyleDeclarations)[property];
    if (entry.minWidth <= start && next !== undefined) value = next;
  }
  return value;
}
export const styleValueAt = (document: PageDocument, node: StyledNode, property: StyleProperty, start: number): StyleValue | undefined =>
  nodeStyleValueAt(node, property, start) ?? textStyleValueAt(document, node, property, start);

/** 一括指定（1〜4 個の値）を上・右・下・左に分ける。 */
function expandShorthand(value: StyleValue): StyleValue[] {
  if (typeof value !== "string") return [value, value, value, value];
  const parts = value.trim().split(/\s+/);
  const [top, right = top, bottom = top, left = right] = parts as [string, string?, string?, string?];
  return [top, right, bottom, left];
}
/** 幅 start での上・右・下・左の値。CSS と同じく、宣言ごとに一括指定を先に、上下左右を後に当てる。 */
export function boxSidesAt(node: StyledNode, group: BoxGroup, start: number): (StyleValue | undefined)[] {
  const [shorthand, ...sides] = boxGroups[group];
  const result: (StyleValue | undefined)[] = [undefined, undefined, undefined, undefined];
  for (const declarations of entriesUpTo(node, start)) {
    const all = declarations[shorthand];
    if (all !== undefined) expandShorthand(all).forEach((value, index) => { result[index] = value; });
    sides.forEach((side, index) => { if (declarations[side] !== undefined) result[index] = declarations[side]; });
  }
  return result;
}

/** 計画の書込みを当てたノード（見え方の確認用）。 */
function withWrites(node: StyledNode, writes: ReadonlyMap<TierKey, StylePlanValues>): StyledNode {
  const base: StyleDeclarations = { ...node.style?.base }, responsive = (node.style?.responsive ?? []).map((entry) => ({ minWidth: entry.minWidth, declarations: { ...entry.declarations } }));
  for (const [key, values] of writes) {
    let declarations: StyleDeclarations | undefined = key === "base" ? base : responsive.find((entry) => entry.minWidth === key)?.declarations;
    if (!declarations) { declarations = {}; responsive.push({ minWidth: key as number, declarations }); }
    for (const [property, value] of Object.entries(values) as [StyleProperty, StyleValue | undefined][]) if (value === undefined) delete declarations[property]; else declarations[property] = value;
  }
  return { ...node, style: { ...node.style, base, responsive } } as StyledNode;
}
/** 段 tier（表示中の段）で values を書く計画。返す writes は段ごとの宣言の設定（undefined は削除）で、順番に依らない。 */
export function planStyleWrite(document: PageDocument, node: StyledNode, tiers: readonly EditorTier[], tier: TierKey, values: StylePlanValues): StylePlan {
  const index = tiers.findIndex((entry) => entry.key === tier);
  if (index < 0) return { writes: [{ breakpoint: tier, values: { ...values } }], spread: [] };
  const writes = new Map<TierKey, StylePlanValues>(), spread = new Set<StyleProperty>();
  const put = (key: TierKey, property: StyleProperty, value: StyleValue | undefined) => {
    const entry = writes.get(key) ?? {};
    entry[property] = value;
    writes.set(key, entry);
  };
  const next = tiers[index + 1], nextOwn = next ? ownAt(node, next.key) : undefined;
  // 1回の編集（例: flex の比率を固定の幅に変える＝幅・伸び・基準をまとめて書く）は1つの欄として、全部の値が同じ段を「同じ値」とみなす。
  const properties = Object.keys(values) as StyleProperty[];
  const groups = [...new Set(properties.flatMap((property) => boxGroupOf(property) ?? []))], plain = properties.filter((property) => !boxGroupOf(property));
  const signature = (at: number) => JSON.stringify([...groups.map((group) => boxSidesAt(node, group, tiers[at]!.start)), ...plain.map((property) => styleValueAt(document, node, property, tiers[at]!.start))]);
  const current = signature(index);
  let lo = index;
  while (lo > 0 && signature(lo - 1) === current) lo--;
  // 1. 同じ値の続きの一番狭い段 lo へ書き、その上で k までの段の指定を外す。
  // 値を消すとき、lo の下の段に値があると、消すだけではその値が見えてしまう。初期値があれば初期値を書く。
  for (const property of properties) {
    const below = values[property] === undefined && lo > 0 && !boxGroupOf(property) ? styleValueAt(document, node, property, tiers[lo - 1]!.start) : undefined;
    put(tiers[lo]!.key, property, below === undefined ? values[property] : neutralStyleValue(property) ?? undefined);
  }
  const members = [...groups.flatMap((group) => boxGroups[group]), ...plain];
  for (let at = lo + 1; at <= index; at++) {
    const own = ownAt(node, tiers[at]!.key);
    for (const member of members) if (own?.[member] !== undefined) put(tiers[at]!.key, member, undefined);
  }
  if (next) {
    // 2. 広い段の見た目を保つ。余白・枠線の太さは1つ上の段の辺ごとに、変わってしまう辺だけ前の値を書く。
    for (const group of groups) {
      const [shorthand, ...sides] = boxGroups[group];
      if (nextOwn?.[shorthand] !== undefined) continue;
      const old = boxSidesAt(node, group, next.start), now = boxSidesAt(withWrites(node, writes), group, next.start);
      sides.forEach((side, at) => {
        if (nextOwn?.[side] !== undefined || JSON.stringify(old[at]) === JSON.stringify(now[at])) return;
        if (old[at] !== undefined) put(next.key, side, old[at]); else spread.add(side);
      });
    }
    // ノードの値は文字スタイルより強いので、広い段へ1つ書くと、その上の文字スタイルの段の値も隠れる。
    // 書いた後の見え方を段ごとに確かめ、自分の指定がある段まで、変わってしまう段に変更前の値を書く。
    for (const property of plain) {
      for (let at = index + 1; at < tiers.length; at++) {
        const entry = tiers[at]!;
        if (ownAt(node, entry.key)?.[property] !== undefined) break;
        const old = styleValueAt(document, node, property, entry.start), now = styleValueAt(document, withWrites(node, writes), property, entry.start);
        if (JSON.stringify(old) === JSON.stringify(now)) continue;
        const kept = old ?? neutralStyleValue(property);
        if (kept === undefined) { spread.add(property); break; }
        put(entry.key, property, kept);
      }
      // 3. 広い段の指定が、すぐ下の段と同じ値になったら外す（見え方は変わらない。⟲ で元の指定に戻る）。
      for (let at = index + 1; at < tiers.length; at++) {
        const simulated = withWrites(node, writes), entry = tiers[at]!, own = ownAt(simulated, entry.key)?.[property];
        const below = own === undefined ? undefined : nodeStyleValueAt(simulated, property, tiers[at - 1]!.start);
        if (below !== undefined && JSON.stringify(below) === JSON.stringify(own)) put(entry.key, property, undefined);
      }
    }
  }
  return { writes: [...writes].map(([breakpoint, entry]) => ({ breakpoint, values: entry })), spread: [...spread] };
}

/** planStyleWrite を、どのホストでも使える styles 操作の並びにする（1回の履歴で適用する）。 */
export function styleWriteOperations(document: PageDocument, node: StyledNode, path: NodePath, tiers: readonly EditorTier[], tier: TierKey, values: StylePlanValues): { operations: EditorOperation[]; spread: readonly StyleProperty[] } {
  const plan = planStyleWrite(document, node, tiers, tier, values);
  return { operations: plan.writes.map(({ breakpoint, values: entry }): EditorOperation => ({ type: "styles", path, breakpoint, values: entry })), spread: plan.spread };
}

/** 欄の比べる値。余白・枠線の太さの一括指定は上下左右のすべて、各辺はその辺だけ。 */
function fieldSignature(document: PageDocument, node: StyledNode, property: StyleProperty, start: number): string {
  const group = boxGroupOf(property);
  if (!group) return JSON.stringify(styleValueAt(document, node, property, start));
  const sides = boxSidesAt(node, group, start), index = (boxGroups[group] as readonly string[]).indexOf(property);
  return JSON.stringify(index === 0 ? sides : sides[index - 1]);
}
/** STUDIO の「この幅で上書きしている欄」: 1つ上の段と値が違う。一番広い段では常に false。 */
export function differsFromWider(document: PageDocument, node: StyledNode, tiers: readonly EditorTier[], tier: TierKey, property: StyleProperty): boolean {
  const index = tiers.findIndex((entry) => entry.key === tier), next = tiers[index + 1];
  if (index < 0 || !next) return false;
  return fieldSignature(document, node, property, tiers[index]!.start) !== fieldSignature(document, node, property, next.start);
}
/** ⟲ で書く値: この段を1つ上の段と同じ値にする。余白・枠線の太さは一括指定を外し、上下左右を広い段の値にする。 */
export function widerStyleValues(document: PageDocument, node: StyledNode, tiers: readonly EditorTier[], tier: TierKey, properties: readonly StyleProperty[]): StylePlanValues {
  const next = tiers[tiers.findIndex((entry) => entry.key === tier) + 1], values: StylePlanValues = {};
  if (!next) return values;
  for (const property of properties) {
    const group = boxGroupOf(property);
    if (!group) { values[property] = styleValueAt(document, node, property, next.start); continue; }
    const [shorthand, ...sides] = boxGroups[group], wider = boxSidesAt(node, group, next.start);
    values[shorthand] = undefined;
    sides.forEach((side, at) => { values[side] = wider[at]; });
  }
  return values;
}
