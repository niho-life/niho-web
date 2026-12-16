"use client";

import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { AlignGrid, Collapse, ColorField, FontField, PercentField, Row, Segmented, SelectField, Stepper, Toggle, UnitField, fontChoices, weightChoices, type Align, type Choice, type Pending, type RowStatus } from "./editor-fields.js";
import { nodeAt, walkNodes, type EditorOperation, type NodePath } from "./editor-model.js";
import type { EditorBlockRegistry } from "./editor-types.js";
import { colorParts, editingWidthLabel, expandBox, resolveValue, tierName, tokenUsage, type EditorTier, type FieldState, type TierKey } from "./style-model.js";
import { differsFromWider, nodeStyleValueAt, styleWriteOperations, textStyleValueAt, widerStyleValues } from "./style-cascade.js";
import { MotionFields, type StyleState } from "./editor-style-motion.js";
import { animationProperties, isStyleProperty, stylePanelProperties, styleTokenKind, textStyleProperties } from "./style-values.js";
import type { ComponentNode, ElementNode, InstanceNode, PageDocument, PageNode, StyleProperty, StyleValue } from "./types.js";

type Values = Partial<Record<StyleProperty, StyleValue | undefined>>;
/** wide: 選んだ段から上の幅すべて（mobile first の通常の指定）。only: 次の段の手前まで。 */
export type InspectorTab = "text" | "image" | "box" | "transform" | "settings" | "data";
export type StyleInspectorProps = {
  document: PageDocument;
  /** 「外観」の背景色の直後に差し込むホスト側の欄（素材の背景画像など）。 */
  appearanceExtra?: ReactNode;
  backgroundSelected?: boolean;
  sharedImage?: boolean;
  /** 保存済み文書の fingerprint（JSON）。保存前の項目に印を付ける。 */
  saved?: string | undefined;
  node: ElementNode | ComponentNode | InstanceNode;
  path: NodePath;
  /** 複数選択時の対象。スタイル変更を全対象へ同じ履歴操作として適用する。 */
  targets?: readonly { node: ElementNode | ComponentNode | InstanceNode; path: NodePath }[];
  commonOnly?: boolean;
  blocks: EditorBlockRegistry;
  tiers: readonly EditorTier[];
  /** 編集する段。表示している幅の段（tierForWidth）を渡す。 */
  tier: TierKey;
  width: number;
  setWidth: (width: number) => void;
  apply: (operation: EditorOperation | readonly EditorOperation[]) => string | undefined;
  preview: (operation: EditorOperation | readonly EditorOperation[] | null) => void;
  pending: Pending;
  fieldKey: string;
  disabled: boolean;
  reason: (field: string) => string | undefined;
  notify: (message: string) => void;
  /** 編集中の状態。通常以外では状態に使える見た目だけを表示し、キャンバスに強制表示する。 */
  styleState?: StyleState;
  setStyleState?: (state: StyleState) => void;
  /** workspaceが状態選択を外側に置く場合は、変形欄の重複した状態選択を隠す。 */
  stateControl?: "local" | "external";
  /** slot は base / responsive だけ、pseudo は通常の宣言と状態だけを編集する。 */
  scope?: "node" | "slot" | "pseudo";
  /** このほかに出さない見た目（本文の要素の背景画像フィルターなど）。 */
  omit?: readonly StyleProperty[];
  /** 指定時は、この見た目だけ編集対象の欄にする。 */
  only?: readonly StyleProperty[];
  /** InspectorのStudio準拠タブ。省略すると既存の一括表示として扱う。 */
  tab?: InspectorTab;
  /** `token:名前` / `textStyle:名前` → 定義した場所（「サイト共通」「このページ」など）。テキストスタイルと共通カラーの候補をその場所で分けて出す。 */
  origins?: Readonly<Record<string, string>> | undefined;
};

const textTags = new Set("h1 h2 h3 h4 h5 h6 p span a li strong em small blockquote figcaption time".split(" "));
const lengths = ["px", "%", "rem", "vw", "vh"];
const auto: Choice[] = [["auto", "自動"]];
const sizes: Choice[] = [["auto", "自動"], ["fit-content", "内容に合わせる"], ["min-content", "内容の最小幅"], ["max-content", "内容の最大幅"]];
const displays: Choice[] = [["block", "通常"], ["flex", "横並び・縦並び"], ["grid", "グリッド"], ["inline", "文中に並べる"], ["inline-block", "文中に並べる（サイズ指定可）"], ["inline-flex", "文中で横並び・縦並び"], ["inline-grid", "文中のグリッド"], ["none", "非表示"]];
const directions = [{ value: "column", text: "縦", icon: "↓" }, { value: "row", text: "横", icon: "→" }, { value: "wrap", text: "横（折り返し）", icon: "↩" }, { value: "row-reverse", text: "横（逆順）", icon: "←" }, { value: "column-reverse", text: "縦（逆順）", icon: "↑" }] as const;
const aligns = [{ value: "left", text: "左" }, { value: "center", text: "中央" }, { value: "right", text: "右" }, { value: "justify", text: "両端" }] as const;
const columns = [1, 2, 3, 4].map((count) => ({ value: `repeat(${count}, minmax(0, 1fr))`, text: `${count} 列` }));
const positions: Choice[] = [["static", "通常"], ["relative", "相対"], ["absolute", "絶対"], ["fixed", "固定"], ["sticky", "追従"]];
const overflows: Choice[] = [["visible", "表示"], ["hidden", "隠す"], ["auto", "スクロール"], ["clip", "切り取る"], ["scroll", "常にスクロール"]];
const borders: Choice[] = [["none", "なし"], ["solid", "実線"], ["dashed", "破線"], ["dotted", "点線"], ["double", "二重線"]];
const selfAligns: Choice[] = [["auto", "親に合わせる"], ["flex-start", "先頭"], ["center", "中央"], ["flex-end", "末尾"], ["stretch", "引き伸ばす"], ["baseline", "文字の基準線"]];
const contentAligns: Choice[] = [["normal", "標準"], ["flex-start", "先頭"], ["center", "中央"], ["flex-end", "末尾"], ["stretch", "引き伸ばす"], ["space-between", "両端"], ["space-around", "均等（外側半分）"], ["space-evenly", "均等"]];
const wrapChoices: Choice[] = [["normal", "標準"], ["break-word", "長い単語を折る"], ["anywhere", "必要な位置で折る"]];
const wordBreakChoices: Choice[] = [["normal", "標準"], ["break-all", "文字単位で折る"], ["keep-all", "単語を保つ"], ["break-word", "長い単語を折る"]];
const listStyleChoices: Choice[] = [["none", "なし"], ["disc", "黒丸"], ["circle", "白丸"], ["square", "四角"], ["decimal", "番号"], ["decimal-leading-zero", "ゼロ付き番号"], ["lower-alpha", "小文字アルファベット"], ["upper-alpha", "大文字アルファベット"], ["lower-roman", "小文字ローマ数字"], ["upper-roman", "大文字ローマ数字"]];
const fits: Choice[] = [["fill", "引き伸ばす"], ["contain", "全体を収める"], ["cover", "全体を覆う"], ["none", "元のサイズ"], ["scale-down", "縮小のみ"]];
const objectPositions: Choice[] = [["center", "中央"], ["top", "上"], ["bottom", "下"], ["left", "左"], ["right", "右"], ["left top", "左上"], ["right top", "右上"], ["left bottom", "左下"], ["right bottom", "右下"]];
const aspectRatios: Choice[] = [["auto", "自動"], ["1 / 1", "1:1"], ["4 / 3", "4:3"], ["3 / 2", "3:2"], ["16 / 9", "16:9"], ["3 / 4", "3:4（縦長）"], ["2 / 3", "2:3（縦長）"]];
const clipShapeChoices: Choice[] = [["none", "なし"], ["house", "家"]];
/** 角ごとの横と縦の半径を「/」で分けた、小石の形の例。自由に書き換えられる。 */
const pebbleShapes: Choice[] = [
  ["58% 42% 53% 47% / 46% 54% 46% 54%", "小石 1"], ["44% 56% 41% 59% / 57% 42% 58% 43%", "小石 2"],
  ["63% 37% 48% 52% / 55% 58% 42% 45%", "小石 3"], ["50% 50% 38% 62% / 42% 47% 53% 58%", "小石 4"]
];
const elliptical = (value: StyleValue | undefined) => typeof value === "string" && value.includes("/");
const hasText = (node: PageNode): boolean => node.type === "text" ? !!node.text.trim() : node.type === "element" && node.children.some(hasText);
const norm = (value: unknown): Align | undefined => value === "flex-start" || value === "start" ? "start" : value === "flex-end" || value === "end" ? "end" : value === "center" ? "center" : undefined;
const flip = (value: Align | undefined): Align | undefined => value === "start" ? "end" : value === "end" ? "start" : value;
const flexValue = (value: Align) => value === "center" ? "center" : `flex-${value}`;
type PersistableStylesModule = typeof import("./persistable-styles.js");
let persistableStylesModule: PersistableStylesModule | undefined, persistableStylesLoading: Promise<PersistableStylesModule> | undefined;
function loadPersistableStyles(): Promise<PersistableStylesModule> {
  return persistableStylesLoading ??= import("./persistable-styles.js").then((module) => persistableStylesModule = module);
}

type UnitOptions = { units?: readonly string[]; numberUnit?: string; numberLabel?: string; keywords?: readonly Choice[]; extra?: ReactNode; value?: StyleValue | undefined; fallback?: string | number; apply?: (value: StyleValue | undefined) => string | undefined; status?: RowStatus; key?: string };
type Ui = {
  document: PageDocument; tier: TierKey; disabled: boolean; uid: string;
  can: (property: StyleProperty) => boolean;
  state: (property: StyleProperty) => FieldState;
  effective: (property: StyleProperty) => string | number | undefined;
  set: (values: Values) => string | undefined;
  report: (error: string | undefined) => void;
  status: (properties: StyleProperty[], valueLabel?: string) => RowStatus;
  size: (property: "width" | "height", caption: string) => ReactNode;
  unit: (property: StyleProperty, caption: string, options?: UnitOptions) => ReactNode;
  select: (property: StyleProperty, caption: string, choices: readonly Choice[], number?: boolean) => ReactNode;
};

/** 右パネルの見た目の編集。表示している幅の段を編集し（STUDIO と同じく、別の値を持たない狭い段にも効く）、この段の上書き・継承・保存前を表示する。 */
export function StyleInspector(props: StyleInspectorProps) {
  const { document, node, path, blocks, tiers, tier, apply, preview, pending, fieldKey, disabled, reason, notify } = props;
  const uid = useId();
  const [overridesOnly, setOverridesOnly] = useState(false);
  const targets = props.targets?.length ? props.targets : [{ node, path }];
  const allowed = node.type === "component" ? blocks[node.block]?.styleProperties : undefined, slot = props.scope === "slot", pseudo = props.scope === "pseudo";
  const can = (property: StyleProperty | "textStyle" | "states" | "appear" | "hidden") => !(slot && ["textStyle", "states", "appear", "hidden"].includes(property))
    && !(pseudo && ["textStyle", "appear", "hidden"].includes(property))
    && (!props.only || ["textStyle", "states", "appear", "hidden"].includes(property) || props.only.includes(property as StyleProperty))
    && !(props.omit as readonly string[] | undefined)?.includes(property)
    && !(props.commonOnly && ["states", "appear", "hidden"].includes(property))
    && targets.every((target) => { const properties = target.node.type === "component" ? blocks[target.node.block]?.styleProperties : undefined; return !properties || properties.includes(property); });
  const styleState = props.styleState ?? "normal", normal = styleState === "normal";
  const index = Math.max(0, tiers.findIndex((entry) => entry.key === tier)), current = tiers[index] ?? { key: "base" as const, start: 0, end: null, label: "基本" };
  const tone = index === 0 ? 0 : (index - 1) % 2 + 1, next = tiers[index + 1], start = current.start;
  const saved = useMemo(() => {
    if (!props.saved) return undefined;
    try { return walkNodes(JSON.parse(props.saved) as PageDocument).find(({ node: entry }) => entry.type !== "text" && entry.id === node.id)?.node as ElementNode | ComponentNode | undefined; } catch { return undefined; }
  }, [props.saved, node.id]);
  const styleLabel = (name: string | undefined) => name ? document.textStyles?.[name]?.label ?? name : "";
  // 書込みは base と responsive の両方に及ぶことがある（style-cascade.ts）ので、両方のロックを確かめる。
  const lock = (property: StyleProperty) => reason(`style.base.${property}`) ?? (tiers.length > 1 ? reason("style.responsive") : undefined);
  const key = (property: string) => `${fieldKey}-${tier}-${property}`;
  const plan = (values: Values) => targets.map((target) => styleWriteOperations(document, target.node, target.path, tiers, tier, values));
  const combine = (operations: EditorOperation[]): EditorOperation | readonly EditorOperation[] => operations.length === 1 ? operations[0]! : operations;
  const operation = (values: Values) => combine(plan(values).flatMap((entry) => entry.operations));
  const set = (values: Values) => {
    const planned = plan(values), error = apply(combine(planned.flatMap((entry) => entry.operations)));
    // 広い段に残す値が無い欄は、広い段にも同じ値が効く。そのことを知らせる。
    if (!error && next && planned.some((entry) => entry.spread.length)) notify(`${tierName(next)} にこの欄の値が無いため、広い幅にも同じ値を使います。`);
    return error;
  };
  // ⟲: この段を1つ上の段と同じ値にする。対象ごとに広い段の値が違うので、対象ごとに計画する。
  const resetToWider = (properties: StyleProperty[]) => {
    const operations = targets.flatMap((target) => styleWriteOperations(document, target.node, target.path, tiers, tier, widerStyleValues(document, target.node, tiers, tier, properties)).operations);
    return operations.length ? apply(combine(operations)) : undefined;
  };
  // 欄の値は、この段で効くノードの値（狭い段の指定を含む）。ノードに値が無ければ、テキストスタイルの値を継承として出す。
  const fieldOf = (target: ElementNode | ComponentNode | InstanceNode, property: StyleProperty): FieldState => {
    const own = nodeStyleValueAt(target, property, start);
    if (own !== undefined) return { own, overriddenAt: [] };
    const value = textStyleValueAt(document, target, property, start), textStyle = target.style?.textStyle;
    return value === undefined || !textStyle ? { overriddenAt: [] } : { inherited: { value, from: "base", via: "textStyle", textStyle }, overriddenAt: [] };
  };
  const report = (error: string | undefined) => { if (error) notify(error); };
  const validateLoaded = (module: PersistableStylesModule, property: StyleProperty, value: StyleValue): string | undefined => {
    try { module.assertPersistableStyleValue(property, value, document.tokens); return undefined; }
    catch (error) { return error instanceof Error ? error.message : "CSS の値が正しくありません。"; }
  };
  const validate = (property: StyleProperty, value: StyleValue | undefined): string | undefined | Promise<string | undefined> => {
    if (value === undefined) return undefined;
    return persistableStylesModule ? validateLoaded(persistableStylesModule, property, value)
      : loadPersistableStyles().then((module) => validateLoaded(module, property, value));
  };
  const draft = (property: StyleProperty) => (value: StyleValue | undefined | null) => preview(value === null ? null : operation({ [property]: value }));
  const statesFor = (property: StyleProperty) => targets.map((target) => fieldOf(target.node, property));
  const mixed = (property: StyleProperty) => {
    const values = statesFor(property).map((value) => JSON.stringify(resolveValue(document, value.own ?? value.inherited?.value)));
    return values.length > 1 && values.some((value) => value !== values[0]);
  };
  const state = (property: StyleProperty) => {
    const value = fieldOf(node, property);
    if (!mixed(property)) return value;
    return { overriddenAt: value.overriddenAt };
  };
  const effective = (property: StyleProperty) => { if (mixed(property)) return undefined; const value = fieldOf(node, property); return resolveValue(document, value.own ?? value.inherited?.value); };
  const text = (value: StyleValue | undefined) => value === undefined ? undefined : typeof value === "object" ? document.tokens[value.token]?.label ?? value.token : String(value);
  function status(properties: StyleProperty[], valueLabel?: string): RowStatus {
    const states = properties.map((property) => fieldOf(node, property)), from = states[0]!.inherited;
    const isMixed = properties.some(mixed);
    const source = from && styleLabel(from.textStyle), sourceLong = from && `テキストスタイル『${styleLabel(from.textStyle)}』から継承`;
    const inheritedOnly = states.every((entry) => entry.own === undefined) && !!from;
    // 1つ上の段と値が違う場合だけ、この段の上書きとして示す。
    const own = targets.some((target) => properties.some((property) => differsFromWider(document, target.node, tiers, tier, property)));
    const specified = states.some((entry) => entry.own !== undefined || entry.inherited !== undefined);
    const widthStatus = next && (own ? editingWidthLabel(next) + "とは異なる指定" : specified ? editingWidthLabel(next) + "と同じ指定" : undefined);
    return {
      own, lock: properties.map(lock).find(Boolean), mixed: isMixed,
      reset: () => report(resetToWider(properties)),
      overridden: !isMixed ? widthStatus : undefined,
      inherited: !isMixed && inheritedOnly ? `継承: ${source}${valueLabel ? ` · ${valueLabel}` : ""}` : undefined,
      inheritedTitle: !isMixed && inheritedOnly ? `${sourceLong}${valueLabel ? `（${valueLabel}）` : ""}` : undefined,
      unsaved: targets.length === 1 && properties.some((property, at) => JSON.stringify(saved ? nodeStyleValueAt(saved, property, start) : undefined) !== JSON.stringify(states[at]!.own))
    };
  }
  const tokenChoices = (property: StyleProperty): Choice[] => Object.entries(document.tokens).filter(([, token]) => token.type === styleTokenKind(property)).map(([name, token]) => [name, token.label ?? name]);
  // 色の候補はサイト共通を先に、このページでよく使う色を多い順に並べる。透明・透明度の段階・このページで使わない色は「その他の色」に畳む。
  const colorUses = (name: string) => { const usage = tokenUsage(document, name); return usage.nodes.length + usage.textStyles.length; };
  const colorTokens = Object.entries(document.tokens).filter(([, token]) => token.type === "color").map(([name, token]) => ({ name, label: token.label ?? name, value: String(token.value), origin: props.origins?.[`token:${name}`],
    uses: colorUses(name), more: (colorParts(String(token.value))?.alpha ?? 100) < 100 || colorUses(name) === 0 }))
    .sort((a, b) => Number(b.origin === "サイト共通") - Number(a.origin === "サイト共通") || b.uses - a.uses);
  const valueAt = (target: ElementNode | ComponentNode | InstanceNode, property: StyleProperty) => {
    const field = fieldOf(target, property);
    return resolveValue(document, field.own ?? field.inherited?.value);
  };
  const layoutParent = (childPath: NodePath) => {
    for (let depth = childPath.length - 1; depth > 0; depth--) {
      const ancestor = nodeAt(document, childPath.slice(0, depth));
      if (ancestor?.type !== "element") return undefined;
      if (valueAt(ancestor, "display") !== "contents") return ancestor;
    }
    return undefined;
  };
  const parent = layoutParent(path);
  const parentDisplay = String(parent && valueAt(parent, "display"));
  const flexParent = ["flex", "inline-flex"].includes(parentDisplay);
  const verticalFlex = flexParent && !!parent && ["column", "column-reverse"].includes(String(valueAt(parent, "flexDirection")));
  const gridParent = ["grid", "inline-grid"].includes(parentDisplay);
  const canAlignInParent = !slot && (flexParent || gridParent) && targets.every((target) =>
    layoutParent(target.path) === parent && !["absolute", "fixed"].includes(String(valueAt(target.node, "position"))));
  const parentAlignmentCaption = verticalFlex ? "親の中での横揃え" : "親の中での縦揃え";
  const ui: Ui = {
    document, tier, disabled, uid, state, effective, set, report, status,
    can: (property) => can(property),
    size: (property, caption) => {
      if (!can(property)) return null;
      const units = property === "height" ? [...lengths, "dvh"] : lengths;
      const supportsFlex = can("flexGrow") && can("flexBasis") && (property === "height" ? verticalFlex : !verticalFlex);
      if (!supportsFlex) return ui.unit(property, caption, { units, keywords: sizes });
      const grow = Number(effective("flexGrow")), basis = String(effective("flexBasis") ?? "");
      const size = effective(property), flexSize = grow > 0 && grow <= 1000 && (basis === "0" || basis === "0px") && (size === undefined || size === "auto");
      const properties: StyleProperty[] = flexSize ? ["flexGrow", "flexBasis", property] : [property, "flexGrow", "flexBasis"];
      const applySize = (value: StyleValue | undefined): string | undefined => {
        const match = typeof value === "string" ? /^(\d+(?:\.\d+)?|\.\d+)flex$/.exec(value) : null;
        if (match) {
          const ratio = Number(match[1]);
          if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1000) return "flex の比率は 0 より大きく 1000 以下で指定してください。";
          const blocked = lock("flexGrow") ?? lock("flexBasis");
          if (blocked) return blocked;
          return set({ [property]: "auto", flexGrow: ratio, flexBasis: "0px" });
        }
        if (typeof value === "string" && value.endsWith("flex")) return "flex の比率は 0 より大きい数値で指定してください。";
        if (value === undefined && flexSize) return set({ [property]: undefined, flexGrow: undefined, flexBasis: undefined });
        if (!flexSize) return set({ [property]: value });
        const blocked = lock("flexGrow") ?? lock("flexBasis");
        if (blocked) return blocked;
        const inheritedGrow = Number(resolveValue(document, state("flexGrow").inherited?.value));
        const inheritedBasis = resolveValue(document, state("flexBasis").inherited?.value);
        return set({ [property]: value, flexGrow: inheritedGrow > 0 ? 0 : undefined, flexBasis: inheritedBasis !== undefined ? "auto" : undefined });
      };
      return <UnitField key={key(property)} caption={caption} value={flexSize ? `${grow}flex` : state(property).own}
        units={[...units, "flex"]} keywords={sizes} tokens={tokenChoices(property)} apply={applySize} pending={pending} fieldKey={key(property)}
        disabled={disabled || !!lock(property)} status={status(properties)} placeholder={text(state(property).inherited?.value)}
        validate={(value) => typeof value === "string" && value.endsWith("flex") ? undefined : validate(property, value)} />;
    },
    unit: (property, caption, options = {}) => can(property) && <UnitField key={options.key ?? key(property)} caption={caption} value={"value" in options ? options.value : state(property).own}
      units={options.units ?? lengths} numberUnit={options.numberUnit ?? "px"} numberLabel={options.numberLabel ?? "数値"} keywords={options.keywords ?? []} tokens={tokenChoices(property)}
      apply={options.apply ?? ((value) => set({ [property]: value }))} preview={options.apply ? undefined : draft(property)} pending={pending} fieldKey={options.key ?? key(property)}
      disabled={disabled || !!lock(property)} status={options.status ?? status([property])} placeholder={text(state(property).inherited?.value ?? options.fallback)} extra={options.extra}
      validate={(value) => validate(property, value)} />,
    select: (property, caption, choices, number = false) => {
      const inherited = state(property).inherited?.value, own = state(property).own;
      const tokens = tokenChoices(property).map(([name, title]): Choice => [`@${name}`, `共通: ${title}`]), all = [...choices, ...tokens];
      const inheritedKey = inherited === undefined ? undefined : typeof inherited === "object" ? `@${inherited.token}` : String(inherited);
      return can(property) && <SelectField key={key(property)} caption={caption} value={own === undefined ? undefined : typeof own === "object" ? `@${own.token}` : String(own)} options={all}
        parse={(value) => value.startsWith("@") ? { token: value.slice(1) } : number && /^\d+$/.test(value) ? Number(value) : value}
        apply={(value) => set({ [property]: value })} disabled={disabled || !!lock(property)} status={status([property], inheritedKey && (all.find(([name]) => name === inheritedKey)?.[1] ?? inheritedKey))} />;
    }
  };
  const ownDeclarations = normal ? tier === "base" ? node.style?.base : node.style?.responsive?.find(({ minWidth }) => minWidth === tier)?.declarations
    : node.style?.states?.[styleState];
  const panelProperties = new Set<string>(stylePanelProperties);
  // パネルに欄の無い指定（アニメーションの longhand を含む）は、値のあるものだけを「その他の指定」に出す。値は CLI・AI で足す。
  // アニメーションは広い段の値もこの段に効くので、ほかの欄と同じく表示している段で効く値を読む。
  const animationPropertySet = new Set<string>(animationProperties);
  const otherValues = new Map<StyleProperty, StyleValue>();
  for (const [property, value] of Object.entries(ownDeclarations ?? {})) if (property !== "backgroundImage" && isStyleProperty(property)
    && (!panelProperties.has(property) || animationPropertySet.has(property)) && can(property)) otherValues.set(property, value as StyleValue);
  if (normal && !slot) for (const property of animationProperties) {
    const value = state(property).own;
    if (value !== undefined && can(property) && !otherValues.has(property)) otherValues.set(property, value);
  }
  const otherStyles = [...otherValues];
  const color = (property: StyleProperty, caption: string, none = false) => {
    if (!can(property)) return null;
    const value = state(property), inherited = resolveValue(document, value.inherited?.value);
    return <ColorField key={key(property)} caption={caption} value={value.own} tokens={colorTokens} inherited={typeof inherited === "string" ? inherited : undefined}
      apply={(next) => set({ [property]: next })} preview={draft(property)} pending={pending} fieldKey={key(property)} disabled={disabled || !!lock(property)} status={status([property])}
      placeholder={text(value.inherited?.value)} none={none ? { value: value.inherited ? "transparent" : undefined } : undefined} validate={(next) => validate(property, next)} />;
  };
  const toggle = (property: StyleProperty, caption: string, on: string, off: string, icon: string) => {
    if (!can(property)) return null;
    const value = state(property), pressed = effective(property) === on;
    return <Toggle key={key(property)} text={caption} icon={icon} pressed={pressed} disabled={disabled || !!lock(property)}
      onChange={() => report(set({ [property]: !pressed ? on : value.own === on && resolveValue(document, value.inherited?.value) !== on ? undefined : off }))} />;
  };
  const segment = (properties: StyleProperty[], caption: string, control: ReactNode) => properties.some(can) && <Row key={key(properties.join("+"))} caption={caption} group status={status(properties)}>{control}</Row>;
  const fontHint = (() => { const value = state("fontFamily").inherited?.value; return value === undefined ? undefined : typeof value === "object" ? text(value) : fontChoices.find(([name]) => name === String(value))?.[1] ?? String(value); })();

  const element = node.type === "element" ? node : undefined;
  // 業務ブロックと部品のインスタンスは中身を判定できないため、文字の見た目も編集できるようにする。
  const textual = node.type === "component" || node.type === "instance" || !!element && (textTags.has(element.tag) || hasText(element)) || textStyleProperties.some((property) => state(property).own !== undefined);
  const display = String(effective("display") ?? ""), flex = display === "flex" || display === "inline-flex", grid = display === "grid" || display === "inline-grid";
  const position = String(effective("position") ?? "static");
  const textStyles = Object.entries(document.textStyles ?? {});
  const textStyleValues = targets.map((target) => target.node.style?.textStyle ?? "");
  const mixedTextStyle = textStyleValues.length > 1 && textStyleValues.some((value) => value !== textStyleValues[0]);
  const applyTextStyle = (name: string | undefined, detach = false) => {
    const operations = targets.map((target): EditorOperation => ({ type: "nodeTextStyle", path: target.path, name, ...(detach ? { detach: true } : {}) }));
    return apply(operations.length === 1 ? operations[0]! : operations);
  };
  // テキストスタイルの候補は定義した場所（サイト共通・このページ）で分ける。場所が 1 つだけなら見出しを付けない。
  const styleGroups = new Map<string, typeof textStyles>();
  for (const entry of textStyles) { const origin = props.origins?.[`textStyle:${entry[0]}`] ?? ""; styleGroups.set(origin, [...(styleGroups.get(origin) ?? []), entry]); }
  const styleOptions = (entries: typeof textStyles) => entries.map(([name, style]) => <option key={name} value={name}>{style.label ?? name}</option>);
  const motionVisible = !slot && (["states", "appear", "hidden", "translate", "rotate", "scale", "skew", "transformOrigin", "transitionDuration", "transitionDelay", "transitionTimingFunction"] as const).some(can);
  const show = (section: InspectorTab) => !props.tab || props.tab === section;
  const appearanceExtra = slot ? undefined : props.appearanceExtra;
  const imageControls = !props.commonOnly && element?.tag === "img" && (can("objectFit") || can("objectPosition"));
  const hasWidthDetails = !!next || targets.some((target) => !!target.node.style?.textStyle);
  return <div className="e-inspector" data-tab={props.tab} data-tone={tone} data-overrides-only={normal && next && overridesOnly ? true : undefined}>
    {normal && tiers.length > 1 && <p className="e-tierbar" role="status" title="この幅で変えた値は、狭い幅で別の値を指定していない欄にも使います。">
      <strong>{editingWidthLabel(current)}</strong> を編集中</p>}
    {normal && hasWidthDetails && <details className="e-tier-details">
      <summary>幅ごとの指定と継承</summary>
      {next && <button type="button" className="e-small" aria-pressed={overridesOnly} onClick={() => setOverridesOnly((value) => !value)}>この幅で上書きした欄のみ</button>}
      {next && <p className="e-help e-no-width-overrides" role="status">このパネルに上書きした欄はありません。</p>}
    </details>}
    {normal && allowed && <p className="e-help">{slot ? "この領域で変更できる見た目だけを表示しています。" : "このブロックで変更できる見た目だけを表示しています。"}</p>}
    {show("image") && normal && imageControls && <section className="e-sec">
      <h3>{props.sharedImage ? "画像枠の共通デザイン" : "画像の表示"}</h3>
      {ui.select("objectFit", "画像の収まり", fits)}
      {ui.unit("objectPosition", "画像の位置", { units: [], keywords: objectPositions })}
    </section>}
    {show("text") && normal && textual && (can("textStyle") || textStyleProperties.some(can) || can("color") || can("textAlign")) && <section className="e-sec"><h3>テキスト</h3>
      {can("textStyle") && <Row caption="テキストスタイル" htmlFor={`${uid}-ts`} status={{ unsaved: targets.length === 1 && (saved?.style?.textStyle ?? "") !== (node.style?.textStyle ?? ""), lock: reason("style.textStyle"), mixed: mixedTextStyle }}>
        <span className="e-inline"><select id={`${uid}-ts`} aria-label="テキストスタイル" value={mixedTextStyle ? "__mixed__" : node.style?.textStyle ?? ""} disabled={disabled || !!reason("style.textStyle")}
          onChange={(event) => report(applyTextStyle(event.target.value && event.target.value !== "__mixed__" ? event.target.value : undefined))}>
          {mixedTextStyle && <option value="__mixed__" disabled>混在</option>}<option value="">なし</option>{styleGroups.size > 1 ? [...styleGroups].map(([origin, entries]) => <optgroup key={origin} label={origin || "この文書"}>{styleOptions(entries)}</optgroup>) : styleOptions(textStyles)}
        </select>
        {targets.some((target) => !!target.node.style?.textStyle) && <button type="button" className="e-small" title="今の見た目のまま、この要素だけの指定に変えます" disabled={disabled || !!reason("style.textStyle")} onClick={() => report(applyTextStyle(undefined, true))}>切り離す</button>}</span>
      </Row>}
      {color("color", "文字色")}
      {can("fontFamily") && <FontField key={key("fontFamily")} caption="フォント" value={state("fontFamily").own} fonts={fontChoices} tokens={tokenChoices("fontFamily")} apply={(value) => set({ fontFamily: value })}
        preview={draft("fontFamily")} pending={pending} fieldKey={key("fontFamily")} disabled={disabled || !!lock("fontFamily")} status={status(["fontFamily"], fontHint)} validate={(value) => validate("fontFamily", value)} />}
      <div className="e-grid2">{ui.unit("fontSize", "文字サイズ", { units: ["px", "rem", "em", "%", "vw"] })}{ui.select("fontWeight", "文字の太さ", weightChoices, true)}</div>
      <div className="e-grid2">{ui.unit("lineHeight", "行間", { units: ["", "px", "%", "rem", "em"], numberUnit: "", numberLabel: "倍", keywords: [["normal", "標準"]] })}{ui.unit("letterSpacing", "字間", { units: ["px", "em", "rem"] })}</div>
      {/* 普段は使わない文字の設定は、指定が無ければ畳む（STUDIO の「なし」の小さな欄と同じ考え方）。 */}
      {(["wordSpacing", "fontVariantEastAsian"] as const).some(can) && <Collapse key={key("text-more")} title="そのほかの文字の設定"
        initial={(["wordSpacing", "fontVariantEastAsian"] as const).some((property) => state(property).own !== undefined)}>
        {ui.unit("wordSpacing", "単語間隔", { units: ["px", "em", "rem"], keywords: [["normal", "標準"]] })}
        {ui.select("fontVariantEastAsian", "日本語の字幅", [["normal", "標準"], ["proportional-width", "プロポーショナル"]])}
      </Collapse>}
      {segment(["textAlign"], "文字揃え", <Segmented label="文字揃え" value={String(effective("textAlign") ?? "")} options={aligns} disabled={disabled || !!lock("textAlign")} onChange={(value) => report(set({ textAlign: value }))} />)}
      {(can("fontStyle") || can("textDecorationLine")) && <div className="e-actions">{toggle("fontStyle", "斜体", "italic", "normal", "I")}{toggle("textDecorationLine", "下線", "underline", "none", "U")}</div>}
    </section>}
    {show("transform") && motionVisible && <>
      <MotionFields document={document} node={node} saved={saved} path={path} tiers={tiers} state={styleState} setState={props.setStyleState ?? (() => undefined)} showStateControl={props.stateControl !== "external"} apply={apply} preview={preview} pending={pending}
        fieldKey={fieldKey} disabled={disabled} reason={reason} notify={notify} can={can} colorTokens={colorTokens}
        tier={{ key: String(tier), get: (property) => state(property).own, set, preview: (values) => preview(values === null ? null : operation(values)), status: (property) => status([property]), lock, effective }} section="transform" />
    </>}
    {show("settings") && motionVisible && <MotionFields document={document} node={node} saved={saved} path={path} tiers={tiers} state={styleState} setState={props.setStyleState ?? (() => undefined)} showStateControl={props.stateControl !== "external"} apply={apply} preview={preview} pending={pending}
      fieldKey={`${fieldKey}-settings`} disabled={disabled} reason={reason} notify={notify} can={can} colorTokens={colorTokens}
      tier={{ key: String(tier), get: (property) => state(property).own, set, preview: (values) => preview(values === null ? null : operation(values)), status: (property) => status([property]), lock, effective }} section="settings" />}
    {show("box") && normal && props.backgroundSelected && appearanceExtra}
    {show("box") && normal && <Layout ui={ui} flex={flex} grid={grid} flow={!!element || slot}
      parentAlignment={canAlignInParent ? ui.select("alignSelf", parentAlignmentCaption, selfAligns) : null} />}
    {show("box") && normal && (!!appearanceExtra || (["backgroundColor", "borderRadius", "borderWidth", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderStyle", "borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle", "borderColor", "borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor", "opacity", "boxShadow", "textShadow", "outlineOffset", "backgroundFilter", "clipShape"] as const).some(can)) && <section className="e-sec"><h3>外観</h3>
      {color("backgroundColor", "背景色", true)}
      {!props.backgroundSelected && appearanceExtra}
      {can("borderRadius") && <Corners key={key("radius")} ui={ui} />}
      {ui.select("clipShape", "形で切り抜く", clipShapeChoices)}
      {(["borderWidth", "borderStyle"] as const).some(can) && <div className="e-grid2">{ui.unit("borderWidth", "枠線の太さ", { units: ["px", "rem", "em"] })}{ui.select("borderStyle", "枠線の種類", borders)}</div>}
      {(["borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"] as const).some(can) && <Collapse key={key("border-width-sides")} title="辺ごとの太さ"
        initial={!can("borderWidth") || (["borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"] as const).some((property) => state(property).own !== undefined)}>
        <div className="e-box"><div className="e-grid2">{(["borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"] as const).map((property, at) =>
          ui.unit(property, `${["上", "右", "下", "左"][at]}の枠線の太さ`, { units: ["px", "rem", "em"] }))}</div></div>
      </Collapse>}
      {color("borderColor", "枠線の色")}
      {(["borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle", "borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor"] as const).some(can) && <Collapse key={key("border-side-details")} title="辺ごとの種類・色"
        initial={(["borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle", "borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor"] as const).some((property) => state(property).own !== undefined)}>
        <div className="e-box"><div className="e-grid2">{(["Top", "Right", "Bottom", "Left"] as const).flatMap((side, at) => {
          const style = `border${side}Style` as StyleProperty, colorProperty = `border${side}Color` as StyleProperty, label = ["上", "右", "下", "左"][at];
          return [ui.select(style, `${label}の枠線の種類`, borders), color(colorProperty, `${label}の枠線の色`)];
        })}</div></div>
      </Collapse>}
      {can("opacity") && <PercentField key={key("opacity")} caption="不透明度" value={state("opacity").own} apply={(value) => set({ opacity: value })} preview={draft("opacity")} pending={pending} fieldKey={key("opacity")}
        disabled={disabled || !!lock("opacity")} status={status(["opacity"])} effective={effective("opacity")} />}
      {(["boxShadow", "textShadow", "backgroundFilter", "outlineOffset"] as const).some(can) && <Collapse key={key("effects")} title="影・フィルター"
        initial={(["boxShadow", "textShadow", "backgroundFilter", "outlineOffset"] as const).some((property) => state(property).own !== undefined)}>
        {ui.unit("boxShadow", "ボックスの影", { units: [], keywords: [["none", "なし"]] })}
        {ui.unit("textShadow", "文字の影", { units: [], keywords: [["none", "なし"]] })}
        {ui.unit("backgroundFilter", "背景画像フィルター", { units: [] })}
        {ui.unit("outlineOffset", "アウトライン位置", { units: ["px", "rem", "em"] })}
      </Collapse>}
    </section>}
    {show("box") && normal && (["position", "top", "right", "bottom", "left", "zIndex", "overflow"] as const).some(can) && <section className="e-sec"><h3>位置</h3>
      {ui.select("position", "配置の基準", positions)}
      {position !== "static" && <div className="e-grid2">{ui.unit("top", "上から", { keywords: auto })}{ui.unit("right", "右から", { keywords: auto })}{ui.unit("bottom", "下から", { keywords: auto })}{ui.unit("left", "左から", { keywords: auto })}</div>}
      {can("zIndex") && <Stepper key={key("zIndex")} caption="重ね順" value={state("zIndex").own} apply={(value) => set({ zIndex: value })} preview={draft("zIndex")} pending={pending} fieldKey={key("zIndex")}
        disabled={disabled || !!lock("zIndex")} status={status(["zIndex"])} placeholder={text(state("zIndex").inherited?.value)} />}
      {ui.select("overflow", "はみ出し", overflows)}
    </section>}
    {show("box") && normal && (["flexGrow", "flexShrink", "flexBasis", "gridColumn", "gridRow", "alignSelf", "objectFit", "objectPosition", "overflowWrap", "wordBreak", "writingMode", "listStyleType", "listStylePosition", "verticalAlign"] as const).some(can) && <Collapse key={key("detail-section")} title="詳細">
      <div className="e-grid2">{ui.unit("flexGrow", "伸びる比率", { units: [""], numberUnit: "" })}{ui.unit("flexShrink", "縮む比率", { units: [""], numberUnit: "" })}</div>
      {ui.unit("flexBasis", "基準サイズ", { keywords: sizes })}
      <div className="e-grid2">{ui.unit("gridColumn", "グリッドの列位置", { units: [] })}{ui.unit("gridRow", "グリッドの行位置", { units: [] })}</div>
      {!canAlignInParent && ui.select("alignSelf", "親の中での揃え", selfAligns)}
      {ui.select("overflowWrap", "長い文字の折り返し", wrapChoices)}
      {ui.select("wordBreak", "単語の改行", wordBreakChoices)}
      {!props.commonOnly && (element?.tag === "ul" || element?.tag === "ol" || element?.tag === "li") && <div className="e-grid2">{ui.select("listStyleType", "リストの印", listStyleChoices)}{ui.select("listStylePosition", "印の位置", [["outside", "外側"], ["inside", "内側"]])}</div>}
      {!props.commonOnly && (element?.tag === "img" || element?.tag === "video") && ui.unit("verticalAlign", "行内の縦位置", { units: ["px", "rem", "em", "%"], keywords: [["baseline", "基準線"], ["top", "上"], ["middle", "中央"], ["bottom", "下"], ["text-top", "文字の上端"], ["text-bottom", "文字の下端"], ["sub", "下付き"], ["super", "上付き"]] })}
      {ui.select("writingMode", "文字の向き", [["horizontal-tb", "横書き"], ["vertical-rl", "縦書き（右から）"], ["vertical-lr", "縦書き（左から）"]])}
      {!props.commonOnly && (element?.tag === "video" || slot) && ui.select("objectFit", element?.tag === "video" ? "動画の収まり" : "画像の収まり", fits)}
      {!props.commonOnly && (element?.tag === "video" || slot) && ui.unit("objectPosition", element?.tag === "video" ? "動画の位置" : "画像の位置", { units: [], keywords: objectPositions })}
    </Collapse>}
    {show("box") && normal && otherStyles.length > 0 && <section className="e-sec"><h3>その他の指定</h3>
      {/* 入力は uncontrolled なので、値が変わったら（取り消し・やり直し・AI の変更）作り直して表示を合わせる。 */}
      {otherStyles.map(([property, value]) => <OtherStyleField key={`${key(property)}:${JSON.stringify(value)}`} property={property} value={value} tokens={document.tokens}
        disabled={disabled || !!lock(property)} apply={(next) => set({ [property]: next })} />)}
    </section>}
  </div>;
}

function OtherStyleField({ property, value, tokens, disabled, apply }: {
  property: StyleProperty; value: StyleValue; tokens: PageDocument["tokens"]; disabled: boolean;
  apply: (value: StyleValue | undefined) => string | undefined;
}) {
  const [problem, setProblem] = useState("");
  const shown = typeof value === "object" ? `var(--${value.token})` : String(value);
  const save = async (input: string) => {
    const next = input.trim();
    if (!next) { setProblem(apply(undefined) ?? ""); return; }
    try {
      const { assertPersistableStyleValue } = await import("./persistable-styles.js");
      assertPersistableStyleValue(property, next, tokens);
      setProblem(apply(next) ?? "");
    } catch (error) { setProblem(error instanceof Error ? error.message : "CSS の値が正しくありません。"); }
  };
  return <div className="e-row"><label><span>{property}</span><input aria-label={property} defaultValue={shown} disabled={disabled}
    onBlur={(event) => { if (event.currentTarget.value !== shown) void save(event.currentTarget.value); }}
    onKeyDown={(event) => { if (event.key === "Enter" && event.currentTarget.value !== shown) { event.preventDefault(); void save(event.currentTarget.value); } }} /></label>
    <button type="button" className="e-small" disabled={disabled} onClick={() => setProblem(apply(undefined) ?? "")}>削除</button>
    {problem && <small className="e-help e-problem" role="alert">{problem}</small>}</div>;
}

function Layout({ ui, flex, grid, flow, parentAlignment }: { ui: Ui; flex: boolean; grid: boolean; flow: boolean; parentAlignment: ReactNode }) {
  const limits = (["minWidth", "maxWidth", "minHeight", "maxHeight"] as const);
  const layout = (["width", "height", "aspectRatio", "margin", "padding", ...limits] as StyleProperty[]).some(ui.can) || (["marginTop", "paddingTop"] as StyleProperty[]).some(ui.can);
  const flowProperties: StyleProperty[] = ["display", "flexDirection", "flexWrap", "justifyContent", "alignItems", "alignContent", "gap", "rowGap", "columnGap", "gridTemplateColumns", "gridTemplateRows"];
  if (!layout && !parentAlignment && !(flow && flowProperties.some(ui.can))) return null;
  return <section className="e-sec"><h3>レイアウト</h3>
    <div className="e-grid2">{ui.size("width", "幅")}{ui.size("height", "高さ")}</div>
    <Box key={`${ui.tier}-margin`} ui={ui} kind="margin" />
    <Box key={`${ui.tier}-padding`} ui={ui} kind="padding" />
    {flow && <Flow ui={ui} flex={flex} grid={grid} />}
    {(parentAlignment || ui.can("aspectRatio") || limits.some(ui.can)) && <Collapse title="サイズと親ボックスの詳細">
      {parentAlignment}
      {ui.unit("aspectRatio", "縦横比", { units: [], keywords: aspectRatios })}
      <div className="e-grid2">{ui.unit("minWidth", "最小幅", { keywords: auto })}{ui.unit("maxWidth", "最大幅", { keywords: [["none", "制限なし"]] })}
        {ui.unit("minHeight", "最小高さ", { keywords: auto })}{ui.unit("maxHeight", "最大高さ", { keywords: [["none", "制限なし"]] })}</div>
    </Collapse>}
  </section>;
}

/** 一括 1 欄 ⇔ 上右下左 4 欄。切替は 1 回の操作（1 回の undo で戻る）。 */
function Box({ ui, kind }: { ui: Ui; kind: "margin" | "padding" }) {
  const caption = kind === "margin" ? "マージン" : "パディング", short = caption;
  const sides = (["Top", "Right", "Bottom", "Left"] as const).map((side) => `${kind}${side}` as StyleProperty);
  const own = sides.map((property) => ui.state(property).own), [choice, setChoice] = useState(false);
  if (![kind, ...sides].some(ui.can)) return null;
  // undo で shorthand が戻った時は、一時的な表示選択を残して4欄表示にしない。
  const split = (choice && ui.state(kind).own === undefined) || own.some((value) => value !== undefined) || !ui.can(kind);
  function toggle() {
    if (split) {
      const defined = own.filter((value): value is StyleValue => value !== undefined);
      setChoice(false);
      if (!defined.length) return;
      const same = defined.length === 4 && defined.every((value) => JSON.stringify(value) === JSON.stringify(defined[0]));
      ui.report(ui.set({ [kind]: same ? defined[0] : own[0] ?? defined[0], ...Object.fromEntries(sides.map((property) => [property, undefined])) }));
    } else {
      setChoice(true);
      const shorthand = ui.state(kind).own;
      if (shorthand === undefined) return;
      const parts = typeof shorthand === "object" ? [shorthand, shorthand, shorthand, shorthand] : expandBox(shorthand);
      ui.report(ui.set({ [kind]: undefined, ...Object.fromEntries(sides.map((property, at) => [property, own[at] ?? parts[at]])) }));
    }
  }
  const mode = ui.can(kind) && sides.every(ui.can) && <button type="button" className="e-mode e-small" aria-pressed={split} aria-label={`${caption}を上下左右で個別に指定`} title="上下左右で個別に指定" disabled={ui.disabled} onClick={toggle}>上下左右</button>;
  const keywords = kind === "margin" ? auto : [];
  if (!split) return <>{ui.unit(kind, caption, { keywords, extra: mode })}</>;
  return <div className="e-box"><div className="e-box-head"><span className="e-cap-text">{caption}</span>{mode}</div>
    <div className="e-grid2">{sides.map((property, at) => ui.unit(property, `${["上", "右", "下", "左"][at]}の${short}`, { keywords }))}</div></div>;
}

/**
 * 角丸は 1 つの値の 1〜4 個の並び（左上・右上・右下・左下）。
 * 「/」で横と縦の半径を分けた楕円の指定（小石の形）は、文字の 1 欄と形の例で扱う。
 */
function Corners({ ui }: { ui: Ui }) {
  const own = ui.state("borderRadius").own, resolved = resolveValue(ui.document, own), [choice, setChoice] = useState(false), [shapeChoice, setShapeChoice] = useState(false);
  const shaped = elliptical(resolved) || shapeChoice && own === undefined;
  const parts = resolved === undefined || elliptical(resolved) ? undefined : expandBox(resolved);
  const split = !shaped && (choice || !!parts && new Set(parts.map(String)).size > 1);
  const css = (value: string | number) => typeof value === "number" ? `${value}px` : value;
  function toggle() {
    setChoice(!split);
    if (split && parts && new Set(parts.map(String)).size > 1) ui.report(ui.set({ borderRadius: parts[0] }));
  }
  function toggleShape() {
    if (!shaped) { setChoice(false); setShapeChoice(true); return; }
    setShapeChoice(false);
    // 楕円をやめるときは、横の半径の先頭（左上）を全体の角丸にする。
    if (elliptical(resolved)) ui.report(ui.set({ borderRadius: String(resolved).split("/")[0]!.trim().split(/\s+/)[0]! }));
  }
  const shapeMode = <button type="button" className="e-mode e-small" aria-pressed={shaped} aria-label="角丸を楕円（小石の形）で指定" title="楕円（小石の形）で指定" disabled={ui.disabled} onClick={toggleShape}>楕円</button>;
  if (shaped) return <>{ui.unit("borderRadius", "角の形", { units: [], keywords: pebbleShapes, extra: shapeMode })}</>;
  const mode = <><button type="button" className="e-mode e-small" aria-pressed={split} aria-label="角丸を四隅で個別に指定" title="四隅で個別に指定" disabled={ui.disabled} onClick={toggle}>四隅</button>{shapeMode}</>;
  if (!split) return <>{ui.unit("borderRadius", "角丸", { units: ["px", "%", "rem"], extra: mode })}</>;
  return <div className="e-box"><div className="e-box-head"><span className="e-cap-text">角丸</span>{mode}</div>
    <div className="e-grid2">{["左上", "右上", "右下", "左下"].map((corner, at) => ui.unit("borderRadius", `${corner}の角丸`, {
      units: ["px", "%", "rem"], key: `${ui.uid}-${ui.tier}-radius-${at}`, value: parts?.[at], status: at === 0 ? ui.status(["borderRadius"]) : {},
      apply: (value) => {
        const next = (parts ?? [0, 0, 0, 0]).map(css); next[at] = value === undefined ? "0" : typeof value === "object" ? css(resolveValue(ui.document, value) ?? 0) : css(value);
        return ui.set({ borderRadius: new Set(next).size === 1 ? (value ?? 0) : next.join(" ") });
      }
    }))}</div></div>;
}

function AxisAlignment({ axis, value, disabled, onChange }: { axis: "horizontal" | "vertical"; value: Align | undefined; disabled: boolean; onChange: (value: Align) => void }) {
  const options: readonly { value: Align; text: string }[] = axis === "horizontal"
    ? [{ value: "start", text: "左" }, { value: "center", text: "中央" }, { value: "end", text: "右" }]
    : [{ value: "start", text: "上" }, { value: "center", text: "中央" }, { value: "end", text: "下" }];
  const label = axis === "horizontal" ? "横方向" : "縦方向";
  function chooseByKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const previous = axis === "horizontal" ? "ArrowLeft" : "ArrowUp", next = axis === "horizontal" ? "ArrowRight" : "ArrowDown";
    if (![previous, next, "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const at = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : (index + (event.key === next ? 1 : -1) + options.length) % options.length;
    onChange(options[at]!.value);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button")[at]?.focus();
  }
  return <div className="e-axis-wrap"><span>{label}</span><div className="e-axis" role="group" aria-label={`${label}の配置`}>{options.map((option, index) => <button type="button" key={option.value}
    aria-label={`${label}を${option.text}に揃える`} aria-pressed={value === option.value} disabled={disabled} onClick={() => onChange(option.value)} onKeyDown={(event) => chooseByKey(event, index)}>{option.text}</button>)}</div></div>;
}

function Flow({ ui, flex, grid }: { ui: Ui; flex: boolean; grid: boolean }) {
  const properties: StyleProperty[] = ["display", "flexDirection", "flexWrap", "justifyContent", "alignItems", "alignContent", "gap", "rowGap", "columnGap", "gridTemplateColumns", "gridTemplateRows"];
  if (!properties.some(ui.can)) return null;
  const direction = String(ui.effective("flexDirection") ?? "row"), column = direction.startsWith("column"), reverse = direction.endsWith("reverse");
  const wrap = ui.effective("flexWrap");
  const main = reverse ? flip(norm(ui.effective("justifyContent"))) : norm(ui.effective("justifyContent")), cross = norm(ui.effective("alignItems"));
  const x = column ? cross : main, y = column ? main : cross;
  const spread = ui.effective("justifyContent") === "space-between";
  const lock = (property: StyleProperty) => !!ui.status([property]).lock;
  const row = (properties: StyleProperty[], caption: string, control: ReactNode) => properties.some(ui.can) && <Row caption={caption} group status={ui.status(properties)}>{control}</Row>;
  const setPlacement = (nx: Align, ny: Align) => {
    const mainAxis = column ? ny : nx, crossAxis = column ? nx : ny;
    ui.report(ui.set({ justifyContent: flexValue((reverse ? flip(mainAxis) : mainAxis)!), alignItems: flexValue(crossAxis) }));
  };
  const setHorizontal = (value: Align) => ui.report(ui.set(column
    ? { alignItems: flexValue(value) }
    : { justifyContent: flexValue((reverse ? flip(value) : value)!) }));
  const setVertical = (value: Align) => ui.report(ui.set(column
    ? { justifyContent: flexValue((reverse ? flip(value) : value)!) }
    : { alignItems: flexValue(value) }));
  const horizontalProperty: StyleProperty = column ? "alignItems" : "justifyContent", verticalProperty: StyleProperty = column ? "justifyContent" : "alignItems";
  const gap = ui.effective("gap") ?? 0;
  const gaps = (ui.can("columnGap") || ui.can("rowGap")) ? <div className="e-grid2">
    {ui.unit("columnGap", "横のギャップ", { fallback: gap })}{ui.unit("rowGap", "縦のギャップ", { fallback: gap })}
  </div> : ui.unit("gap", "ギャップ");
  return <div className="e-flow">
    {!flex && !grid && ui.select("display", "配置方式", displays)}
    {flex && <>
      {row(["flexDirection", "flexWrap"], "方向", <Segmented label="方向" options={directions} value={direction === "row" && wrap === "wrap" ? "wrap" : direction as typeof directions[number]["value"]}
        disabled={ui.disabled || lock("flexDirection") || lock("flexWrap")} onChange={(value) => {
          const inherited = resolveValue(ui.document, ui.state("flexWrap").inherited?.value);
          ui.report(ui.set({ flexDirection: value === "wrap" ? "row" : value, flexWrap: value === "wrap" ? "wrap" : inherited === "wrap" || inherited === "wrap-reverse" ? "nowrap" : undefined }));
        }} />)}
      {gaps}
      {row(["justifyContent", "alignItems"], "中身の配置", <><div className="e-placement"><AlignGrid label="9点配置" value={spread ? undefined : [x, y]} disabled={ui.disabled || lock("justifyContent") || lock("alignItems")} onChange={setPlacement} />
        <div className="e-axis-controls"><AxisAlignment axis="horizontal" value={spread ? undefined : x} disabled={ui.disabled || lock(horizontalProperty)} onChange={setHorizontal} />
          <AxisAlignment axis="vertical" value={y} disabled={ui.disabled || lock(verticalProperty)} onChange={setVertical} /></div></div><Toggle text="均等に配置" pressed={spread} disabled={ui.disabled || lock("justifyContent")} onChange={() => {
        const own = ui.state("justifyContent");
        ui.report(ui.set({ justifyContent: !spread ? "space-between" : own.own === "space-between" && resolveValue(ui.document, own.inherited?.value) !== "space-between" ? undefined : "flex-start" }));
      }} /></>)}
      {/* 複数行の揃えは折り返すときだけ効くので、折り返し・指定があるときだけ出す。 */}
      {(ui.effective("flexWrap") === "wrap" || ui.effective("flexWrap") === "wrap-reverse" || ui.state("alignContent").own !== undefined) && ui.select("alignContent", "複数行の揃え", contentAligns)}
    </>}
    {grid && <>
      {row(["gridTemplateColumns"], "列の数", <Segmented label="列の数" options={columns} value={String(ui.effective("gridTemplateColumns") ?? "")} disabled={ui.disabled || lock("gridTemplateColumns")} onChange={(value) => ui.report(ui.set({ gridTemplateColumns: value }))} />)}
      {gaps}
    </>}
    {(flex || grid) && (["display", "gap", "gridTemplateColumns", "gridTemplateRows"] as const).some(ui.can) && <Collapse title="配置の詳細">
      {ui.select("display", "配置方式", displays)}
      {(ui.can("columnGap") || ui.can("rowGap")) && ui.unit("gap", "ギャップ")}
      {grid && <div className="e-grid2">
        {ui.unit("gridTemplateColumns", "列の構成", { units: [], key: `${ui.uid}-${ui.tier}-columns` })}
        {ui.unit("gridTemplateRows", "行の構成", { units: [] })}
      </div>}
    </Collapse>}
  </div>;
}
