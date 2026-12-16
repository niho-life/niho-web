"use client";

import { useMemo } from "react";
import { editDocument, nodeAt, walkNodes, type EditorOperation, type NodePath } from "./editor-model.js";
import { StyleInspector, type StyleInspectorProps } from "./editor-style-inspector.js";
import type { EditorBlockRegistry } from "./editor-types.js";
import { declarationsAt } from "./style-model.js";
import { isStyleProperty, stateNames } from "./style-values.js";
import type { ElementNode, NodeStyle, PageDocument, PageNode, PseudoLayer, PseudoName, StateName, StyleDeclarations, When } from "./types.js";

export type DecorationChoice = { of: string; kind: "pseudo"; pseudo: PseudoName } | { of: string; kind: "when"; index: number };
const pseudoLabels: Record<PseudoName, string> = { before: "飾り（前）", after: "飾り（後）" };
const stateLabels: Record<StateName, string> = {
  hover: "ホバー", focus: "フォーカス", focusWithin: "内側のフォーカス", active: "押下", checked: "選択", open: "開閉", disabled: "無効"
};

const replaceAt = (nodes: readonly PageNode[], path: NodePath, next: PageNode): PageNode[] => {
  const [index, ...rest] = path;
  return nodes.map((node, at) => at !== index ? node : !rest.length ? next : node.type === "element" ? { ...node, children: replaceAt(node.children, rest, next) } : node);
};
// 擬似要素や when の宣言だけを既存パネルへ投影する。文字色も常に編集できるよう、
// 投影先は文字を持つ要素として扱う（実文書の子や翻訳単位は増やさない）。
const syntheticNode = (id: string, style: NodeStyle): ElementNode => ({ type: "element", id, tag: "div", style, children: [{ type: "text", text: "飾り" }] });
const layerStyle = (layer: PseudoLayer): NodeStyle => ({ ...(layer.base ? { base: layer.base } : {}), ...(layer.responsive ? { responsive: layer.responsive } : {}), ...(layer.states ? { states: layer.states } : {}) });
const labelFor = (document: PageDocument, entry: When) => {
  if ("media" in entry) return entry.media === "print" ? "印刷時" : "文字選択中";
  const target = walkNodes(document).find(({ node }) => node.type !== "text" && node.id === entry.node)?.node;
  const name = target && target.type !== "text" ? target.name ?? target.id : entry.node;
  return `${name} · ${entry.state ? stateLabels[entry.state] : entry.attr!.equals === undefined ? entry.attr!.name : `${entry.attr!.name} = ${entry.attr!.equals}`}`;
};

/** 既存の飾りと when の一覧。条件の新設はせず、when は既存条件の宣言編集と削除だけを提供する。 */
export function PseudoWhenList({ document, node, choose, remove, disabled }: {
  document: PageDocument; node: Exclude<PageNode, { type: "text" }>; choose: (choice: DecorationChoice) => void; remove: (index: number) => void; disabled: boolean;
}) {
  const pseudos = (["before", "after"] as const).filter((name) => !!node.style?.pseudo?.[name]), when = node.style?.when ?? [];
  if (!pseudos.length && !when.length) return null;
  return <section className="e-sec" aria-label="飾りと条件付きの見た目"><h3>飾りと条件付きの見た目</h3>
    {!!pseudos.length && <ul className="e-slot-list">{pseudos.map((pseudo) => <li key={pseudo}><button type="button" className="e-slot" disabled={disabled} onClick={() => choose({ of: node.id, kind: "pseudo", pseudo })}>
      <span className="e-slot-name">{pseudoLabels[pseudo]}</span><small>色・大きさ・位置を編集</small>
    </button></li>)}</ul>}
    {!!when.length && <><h4>条件</h4><p className="e-help">条件は読み取り専用です。</p><ul className="e-slot-list">{when.map((entry, index) => <li key={`${index}-${"media" in entry ? entry.media : entry.node}`}>
      <button type="button" className="e-slot" disabled={disabled} onClick={() => choose({ of: node.id, kind: "when", index })}><span className="e-slot-name">{labelFor(document, entry)}</span><small>{entry.pseudo ? pseudoLabels[entry.pseudo] : "要素本体"}</small></button>
      <button type="button" className="e-small" disabled={disabled} onClick={() => remove(index)}>削除</button>
    </li>)}</ul></>}
  </section>;
}

type Context = Pick<StyleInspectorProps, "tiers" | "tier" | "width" | "setWidth" | "pending" | "fieldKey" | "disabled" | "tab" | "styleState" | "setStyleState">;
function view(document: PageDocument, path: NodePath, id: string, style: NodeStyle) {
  const node = syntheticNode(id, style);
  return { node, document: { ...document, body: replaceAt(document.body, path, node) } };
}
const probeDocument = (document: PageDocument, id: string, style: NodeStyle): PageDocument => ({ ...document, body: [syntheticNode(id, style)] });
function changedProperties(before: StyleDeclarations | undefined, after: StyleDeclarations | undefined) {
  const old = before ?? {}, next = after ?? {};
  return [...new Set([...Object.keys(old), ...Object.keys(next)])].filter(isStyleProperty).filter((property) => JSON.stringify(old[property]) !== JSON.stringify(next[property]));
}
function pseudoOperations(document: PageDocument, path: NodePath, pseudo: PseudoName, operation: EditorOperation): EditorOperation[] | string {
  const owner = nodeAt(document, path);
  if (owner.type === "text") return "飾りレイヤーが見つかりません。";
  const layer = owner.style?.pseudo?.[pseudo];
  if (!layer || !["style", "styles", "styleRange", "resize", "state"].includes(operation.type)) return "飾りレイヤーでは変更できない操作です。";
  const before = layerStyle(layer), probe = probeDocument(document, owner.id, before);
  let after: NodeStyle;
  try {
    const result = editDocument(probe, { ...operation, path: [0] } as EditorOperation, {}, [], undefined, undefined, false).body[0];
    after = result?.type === "element" ? result.style ?? {} : {};
  } catch (error) { return error instanceof Error ? error.message : "入力を適用できません。"; }
  const widths = [...new Set([...before.responsive ?? [], ...after.responsive ?? []].map((entry) => entry.minWidth))].sort((a, b) => a - b);
  const normal = (["base", ...widths] as (number | "base")[]).flatMap((breakpoint) => changedProperties(declarationsAt(before, breakpoint), declarationsAt(after, breakpoint))
    .map((property): EditorOperation => ({ type: "pseudoStyle", path, pseudo, breakpoint, property, value: declarationsAt(after, breakpoint)?.[property] })));
  const states = stateNames.flatMap((state) => {
    const properties = changedProperties(before.states?.[state], after.states?.[state]);
    return properties.length ? [{ type: "pseudoState", path, pseudo, state, values: Object.fromEntries(properties.map((property) => [property, after.states?.[state]?.[property]])) } as EditorOperation] : [];
  });
  return [...normal, ...states];
}

function savedStyle(saved: string | undefined, id: string, derive: (node: Exclude<PageNode, { type: "text" }>) => NodeStyle): string | undefined {
  if (!saved) return undefined;
  try {
    const node = walkNodes(JSON.parse(saved) as PageDocument).find(({ node }) => node.type !== "text" && node.id === id)?.node;
    return node && node.type !== "text" ? JSON.stringify({ body: [syntheticNode(id, derive(node))] }) : undefined;
  } catch { return undefined; }
}

export function PseudoLayerInspector({ document, owner, path, pseudo, blocks, saved, back, apply, preview, reason, notify, style }: {
  document: PageDocument; owner: Exclude<PageNode, { type: "text" }>; path: NodePath; pseudo: PseudoName; blocks: EditorBlockRegistry; saved?: string | undefined;
  back: () => void; apply: (operations: readonly EditorOperation[]) => string | undefined; preview: (operations: readonly EditorOperation[] | null) => void;
  reason: (field: string) => string | undefined; notify: (message: string) => void; style: Context;
}) {
  const layer = owner.style?.pseudo?.[pseudo]!;
  const current = useMemo(() => view(document, path, owner.id, layerStyle(layer)), [document, owner.id, layer, path]);
  const convert = (input: EditorOperation | readonly EditorOperation[]) => (Array.isArray(input) ? input : [input]).map((operation) => pseudoOperations(document, path, pseudo, operation));
  const run = (input: EditorOperation | readonly EditorOperation[]) => { const converted = convert(input), error = converted.find((entry): entry is string => typeof entry === "string"); return error ?? apply(converted.flatMap((entry) => typeof entry === "string" ? [] : entry)); };
  const draft = (input: EditorOperation | readonly EditorOperation[] | null) => { if (!input) return preview(null); const converted = convert(input); if (!converted.some((entry) => typeof entry === "string")) preview(converted.flatMap((entry) => typeof entry === "string" ? [] : entry)); };
  return <><h2>{pseudoLabels[pseudo]}</h2><div className="e-actions"><button type="button" disabled={style.disabled} onClick={back}>要素全体に戻る</button></div>
    <StyleInspector {...style} scope="pseudo" document={current.document} node={current.node} path={path} blocks={blocks}
      saved={savedStyle(saved, owner.id, (node) => layerStyle(node.style?.pseudo?.[pseudo] ?? { content: "" }))} apply={run} preview={draft} reason={reason} notify={notify} />
  </>;
}

export function WhenInspector({ document, owner, path, index, blocks, saved, back, remove, apply, preview, reason, notify, style }: {
  document: PageDocument; owner: Exclude<PageNode, { type: "text" }>; path: NodePath; index: number; blocks: EditorBlockRegistry; saved?: string | undefined;
  back: () => void; remove: () => void; apply: (operations: readonly EditorOperation[]) => string | undefined; preview: (operations: readonly EditorOperation[] | null) => void;
  reason: (field: string) => string | undefined; notify: (message: string) => void; style: Omit<Context, "styleState" | "setStyleState">;
}) {
  const entry = owner.style?.when?.[index]!;
  const current = useMemo(() => view(document, path, owner.id, { base: entry.declarations }), [document, owner.id, entry, path]);
  const convert = (input: EditorOperation | readonly EditorOperation[]) => (Array.isArray(input) ? input : [input]).flatMap((operation): EditorOperation[] => {
    if (operation.type !== "style" && operation.type !== "styles" && operation.type !== "styleRange" && operation.type !== "resize") return [];
    let after: NodeStyle;
    try { const result = nodeAt(editDocument(probeDocument(document, owner.id, { base: entry.declarations }), { ...operation, path: [0] } as EditorOperation, {}, [], undefined, undefined, false), [0]); after = result?.type === "element" ? result.style ?? {} : {}; }
    catch { return []; }
    return changedProperties(entry.declarations, after.base).map((property) => ({ type: "whenStyle", path, index, property, value: after.base?.[property] }));
  });
  return <><h2>条件付きの見た目</h2><p className="e-help">条件: {labelFor(document, entry)}／対象: {entry.pseudo ? pseudoLabels[entry.pseudo] : "要素本体"}</p>
    <div className="e-actions"><button type="button" disabled={style.disabled} onClick={back}>要素全体に戻る</button><button type="button" disabled={style.disabled} onClick={remove}>条件を削除</button></div>
    <StyleInspector {...style} tiers={style.tiers.slice(0, 1)} tier="base" scope="slot" document={current.document} node={current.node} path={path} blocks={blocks}
      {...("media" in entry && entry.media === "selection" ? { only: ["color", "backgroundColor"] as const } : {})}
      saved={savedStyle(saved, owner.id, (node) => ({ base: node.style?.when?.[index]?.declarations ?? {} }))}
      apply={(operation) => apply(convert(operation))} preview={(operation) => preview(operation ? convert(operation) : null)} reason={reason} notify={notify} />
  </>;
}
