"use client";

import { useEffect, useId, useMemo, useRef } from "react";
import type { CmsPageBindingsDocument } from "./cms-page-bindings.js";
import { editDocument, nodeAt, walkNodes, type EditorOperation, type NodePath } from "./editor-model.js";
import { StyleInspector, type StyleInspectorProps } from "./editor-style-inspector.js";
import type { EditorBlockRegistry } from "./editor-types.js";
import { declarationsAt } from "./style-model.js";
import { isStyleProperty, richTextStyleParts, richTextStyleTags, richTextUnsupportedProperties } from "./style-values.js";
import type { ElementNode, ElementTag, NodeStyle, PageDocument, PageNode, RichTextStylePart } from "./types.js";
import { DocumentValidationError } from "./validation-utils.js";

// CMS の本文を入れる要素の「本文の要素」（段落・見出しなど）の見た目。業務ブロックの表示領域（block-slot-panel）と同じ作りで、
// 見た目は StyleInspector を本文の要素の見た目で使い、操作は richTextStyle へ写す。文書は変更せず、操作はエディターの apply / preview へ渡す。

export const richTextPartLabels: Readonly<Record<RichTextStylePart, string>> = Object.freeze({
  p: "段落", h2: "見出し2", h3: "見出し3", h4: "見出し4", ul: "箇条書き", ol: "番号付きリスト", li: "リストの項目", a: "リンク",
  strong: "太字", blockquote: "引用", figure: "図", figcaption: "図の説明", img: "画像", nav: "目次"
});
const partHints: Readonly<Partial<Record<RichTextStylePart, string>>> = Object.freeze({
  li: "本文の直下の箇条書き・番号付きリストの項目", a: "本文の中のすべてのリンク", strong: "本文の中のすべての太字", img: "本文の中のすべての画像",
  figcaption: "本文の中のすべての図の説明", nav: "本文の目次の置き場"
});

/** CMS の rich-text の結び付け先の要素 ID（詳細と一覧のカード）。 */
export function richTextTargetIds(bindings: CmsPageBindingsDocument | null | undefined): ReadonlySet<string> {
  const fields = [...bindings?.detail?.fields ?? [], ...(bindings?.lists ?? []).flatMap((list) => list.fields)];
  return new Set(fields.filter(({ target }) => target === "rich-text").map(({ nodeId }) => nodeId));
}
/** 本文の要素の見た目を編集できる要素か。結び付け先、または既に本文の要素の見た目を持つ要素。 */
export function richTextEditable(node: PageNode | undefined, targets: ReadonlySet<string>): node is ElementNode {
  return node?.type === "element" && richTextStyleTags.includes(node.tag) && (targets.has(node.id) || !!node.style?.richText);
}
/** StyleInspector とタブの判定に渡す、本文の要素に見立てたノード。style はその種類の見た目。 */
export function richTextPartNode(node: ElementNode, part: RichTextStylePart): ElementNode {
  return { type: "element", id: node.id, tag: part as ElementTag, ...(node.style?.richText?.[part] ? { style: node.style.richText[part] } : {}), children: [] };
}

const problem = (error: unknown) => error instanceof DocumentValidationError ? "文書のルールに合いません。値と単位を確認してください。" : error instanceof Error ? error.message : "入力を適用できません。";
/**
 * StyleInspector の変更を richTextStyle の並びにする。問題があれば理由を返す。
 * 本文の要素の見た目をノードの style に見立てた 1 ノードの文書で同じ操作を試し、変わった宣言だけを書く。「〜だけ」の範囲もノードと同じになる。
 */
export function richTextOperations(document: PageDocument, path: NodePath, part: RichTextStylePart, operation: EditorOperation): EditorOperation[] | string {
  let node: PageNode;
  try { node = nodeAt(document, path); } catch { return "要素が見つかりません。"; }
  if (node.type !== "element" || !richTextStyleTags.includes(node.tag) || !richTextStyleParts.includes(part)) return "本文の要素が見つかりません。";
  if (operation.type !== "style" && operation.type !== "styles" && operation.type !== "styleRange") return "本文の要素では変更できない操作です。";
  const before: NodeStyle = node.style?.richText?.[part] ?? {};
  let after: NodeStyle;
  try {
    const probe: PageDocument = { ...document, body: [{ type: "element", id: node.id, tag: "div", style: before, children: [] }] };
    const result = editDocument(probe, { ...operation, path: [0] }).body[0];
    after = result?.type === "element" ? result.style ?? {} : {};
  } catch (error) { return problem(error); }
  const widths = [...new Set([...before.responsive ?? [], ...after.responsive ?? []].map((entry) => entry.minWidth))].sort((a, b) => a - b);
  return (["base", ...widths] as (number | "base")[]).flatMap((breakpoint) => {
    const old = declarationsAt(before, breakpoint) ?? {}, next = declarationsAt(after, breakpoint) ?? {};
    return [...new Set([...Object.keys(old), ...Object.keys(next)])].filter(isStyleProperty).filter((property) => JSON.stringify(old[property]) !== JSON.stringify(next[property]))
      .map((property): EditorOperation => ({ type: "richTextStyle", path, part, breakpoint, property, value: next[property] }));
  });
}

/** 押した行・ボタンが消えてフォーカスを失ったときだけ、次に操作する要素へ移す。 */
function useFocusWhenLost<T extends HTMLElement>(active: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const element = ref.current, focused = element?.ownerDocument.activeElement;
    if (active && element && (!focused || focused === element.ownerDocument.body)) element.focus();
  }, [active]);
  return ref;
}
function PartRow({ part, styled, choose, disabled, focus }: { part: RichTextStylePart; styled: boolean; choose: () => void; disabled: boolean; focus: boolean }) {
  const id = useId(), button = useFocusWhenLost<HTMLButtonElement>(focus), hint = partHints[part];
  return <li><button ref={button} type="button" className="e-slot" aria-labelledby={`${id}-name`} aria-describedby={`${id}-state`} disabled={disabled} onClick={choose}>
    <span id={`${id}-name`} className="e-slot-name">{richTextPartLabels[part]}</span>
    <small id={`${id}-state`}>{styled ? "見た目を指定しています" : "既定の見た目"}{hint ? `（${hint}）` : ""}</small>
  </button></li>;
}
/** 本文の要素の一覧。行を選ぶとその種類の見た目を編集する。focus は「要素全体に戻る」で戻った種類。 */
export function RichTextPartList({ node, choose, disabled, focus }: { node: ElementNode; choose: (part: RichTextStylePart) => void; disabled: boolean; focus?: RichTextStylePart | undefined }) {
  return <section className="e-sec" aria-label="本文の要素"><h3>本文の要素</h3>
    <p className="e-help">CMS の本文の段落・見出しなどの見た目を、種類ごとに決めます。本文の中で個別に指定した見た目のほうが優先されます。</p>
    <ul className="e-slot-list">{richTextStyleParts.map((part) => <PartRow key={part} part={part} styled={!!node.style?.richText?.[part]} choose={() => choose(part)} disabled={disabled} focus={focus === part} />)}</ul>
  </section>;
}

function replaceAt(nodes: readonly PageNode[], path: NodePath, next: PageNode): PageNode[] {
  const [index, ...rest] = path;
  return nodes.map((node, at) => at !== index ? node : !rest.length ? next : node.type === "element" ? { ...node, children: replaceAt(node.children, rest, next) } : node);
}
/** StyleInspector に渡す、エディターの段・表示幅・入力中の状態。fieldKey は本文の要素の種類ごとに分ける。 */
export type RichTextStyleContext = Pick<StyleInspectorProps, "tiers" | "tier" | "width" | "setWidth" | "pending" | "fieldKey" | "disabled" | "tab">;
/** 選んだ本文の要素の見た目。base / responsive だけを持つため、StyleInspector は表示領域と同じ範囲（scope="slot"）で出す。 */
export function RichTextPartInspector({ document, node, path, part, blocks, saved, back, apply, preview, reason, notify, style }: {
  document: PageDocument; node: ElementNode; path: NodePath; part: RichTextStylePart; blocks: EditorBlockRegistry;
  /** 保存済み文書の fingerprint。本文の要素の保存済みの見た目と比べて「保存前」を付ける。 */
  saved: string | undefined;
  back: () => void;
  apply: (operations: readonly EditorOperation[]) => string | undefined;
  preview: (operations: readonly EditorOperation[] | null) => void;
  reason: (field: string) => string | undefined;
  notify: (message: string) => void;
  style: RichTextStyleContext;
}) {
  const heading = useFocusWhenLost<HTMLHeadingElement>(true);
  const view = useMemo(() => {
    const pseudo = richTextPartNode(node, part);
    return { node: pseudo, document: { ...document, body: replaceAt(document.body, path, pseudo) } };
  }, [document, node, path, part]);
  // StyleInspector は保存済みの文書から同じ ID のノードの style を読むため、保存済みの本文の要素の見た目をその style にした文書を渡す。
  const savedPart = useMemo(() => {
    if (saved === undefined) return undefined;
    try {
      const before = walkNodes(JSON.parse(saved) as PageDocument).find(({ node: entry }) => entry.type === "element" && entry.id === node.id)?.node as ElementNode | undefined;
      return JSON.stringify({ body: before ? [richTextPartNode(before, part)] : [] });
    } catch { return undefined; }
  }, [saved, node.id, part]);
  const convert = (operation: EditorOperation | readonly EditorOperation[]) => (Array.isArray(operation) ? operation : [operation]).map((next) => richTextOperations(document, path, part, next));
  const run = (operation: EditorOperation | readonly EditorOperation[]) => {
    const converted = convert(operation), failure = converted.find((next): next is string => typeof next === "string");
    return failure ?? apply(converted.flatMap((next) => typeof next === "string" ? [] : next));
  };
  const draft = (operation: EditorOperation | readonly EditorOperation[] | null) => {
    if (!operation) { preview(null); return; }
    const converted = convert(operation);
    if (!converted.some((next) => typeof next === "string")) preview(converted.flatMap((next) => typeof next === "string" ? [] : next));
  };
  return <>
    <h2 ref={heading} tabIndex={-1}>本文の要素 · {richTextPartLabels[part]}</h2>
    <div className="e-actions"><button type="button" disabled={style.disabled} onClick={back}>要素全体に戻る</button></div>
    {partHints[part] && <p className="e-help">{partHints[part]}に効きます。</p>}
    <StyleInspector {...style} scope="slot" omit={richTextUnsupportedProperties.filter(isStyleProperty)} document={view.document} node={view.node} path={path} blocks={blocks} saved={savedPart} apply={run} preview={draft}
      reason={(field) => reason(field === "style" || field.startsWith("style.") ? `style.richText.${part}${field.slice(5)}` : field)} notify={notify} />
  </>;
}
