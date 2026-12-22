"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Segmented } from "./editor-fields.js";
import { pathForNodeId } from "./layers.js";
import { nodeAt, walkNodes } from "./node-tree.js";
import type { ElementNode, PageDocument, PageNode } from "./types.js";

/**
 * トグル（details）の編集。STUDIO と同じく「トグル」タブで既定の開閉を決める。
 * 閉じたままでは中身を選べないので、編集キャンバスだけで開く。この開閉は表示の状態で、文書には保存しない。
 */
export type CanvasToggles = {
  /** 編集キャンバスで開いている details（描画した ID）。 */
  open: ReadonlySet<string>;
  /** 選択に対応する details。中身を選んでいるときは一番内側、リストの行を選んでいるときは行の中の最初のもの。 */
  active: string | undefined;
  setOpen: (id: string, open: boolean) => void;
};

const isToggle = (node: PageNode): node is ElementNode & { tag: "details" } => node.type === "element" && node.tag === "details";
const firstToggle = (nodes: readonly PageNode[]): ElementNode | undefined => {
  for (const node of nodes) {
    if (isToggle(node)) return node;
    const inner = node.type === "element" ? firstToggle(node.children) : undefined;
    if (inner) return inner;
  }
  return undefined;
};

/** 選択を見せるために開く details を、外側から順に返す。repeated はリストの行として描いたノードの ID。 */
export function togglesForSelection(rendered: PageDocument, selectedId: string | undefined, repeated: (id: string) => boolean): string[] {
  const path = pathForNodeId(rendered, selectedId);
  if (!path || !selectedId) return [];
  const chain = path.map((_, depth) => nodeAt(rendered, path.slice(0, depth + 1)));
  const result = chain.filter(isToggle).map(({ id }) => id);
  const selected = chain.at(-1), parent = chain.at(-2);
  // 行のカードを選んだときは、その行の中身を編集できるように開く。行の外側の要素を選んだだけでは開かない。
  const rowCard = repeated(selectedId) && !(parent && parent.type !== "text" && repeated(parent.id));
  const inside = rowCard && selected?.type === "element" && !isToggle(selected) ? firstToggle(selected.children) : undefined;
  return inside ? [...result, inside.id] : result;
}

export function useCanvasToggles({ target, rendered, selectedId, repeated }: {
  /** 開いている文書。変わったら開閉を初期状態へ戻す。 */
  target: string;
  rendered: PageDocument | undefined;
  selectedId: string | undefined;
  repeated: (id: string) => boolean;
}): CanvasToggles {
  const [view, setView] = useState<{ target: string; key: string; states: ReadonlyMap<string, boolean> }>({ target: "", key: "", states: new Map() });
  const chosen = rendered ? togglesForSelection(rendered, selectedId, repeated) : [];
  const key = JSON.stringify([selectedId ?? null, chosen]);
  let states = view.target === target ? view.states : new Map<string, boolean>();
  // 選択が変わったときだけ開く。選択中に閉じたトグルは、選び直すまで閉じたままにする。
  // 前に開いたトグルは閉じない。閉じると下の要素が動き、続けてクリックする位置がずれる。
  if (view.target !== target || view.key !== key) {
    states = new Map([...states, ...chosen.map((id) => [id, true] as const)]);
    setView({ target, key, states });
  }
  const setOpen = useCallback((id: string, open: boolean) => setView((current) => current.states.get(id) === open ? current
    : { ...current, states: new Map([...current.states, [id, open]]) }), []);
  const toggles = useMemo(() => rendered ? walkNodes(rendered).flatMap(({ node }) => isToggle(node) ? [node] : []) : [], [rendered]);
  const open = useMemo(() => new Set(toggles.filter((node) => states.get(node.id) ?? node.attrs?.open === true).map(({ id }) => id)), [toggles, states]);
  return { open, active: chosen.at(-1), setOpen };
}

/** 選択中のトグルの上辺に出す札。中身の表示をキャンバスで切り替える。 */
export function CanvasToggleTag({ body, selector, revision, open, setOpen }: {
  body: HTMLElement; selector: string;
  /** 描画した文書。変わったら対象の要素を探し直す。 */
  revision: PageDocument;
  open: boolean; setOpen: (open: boolean) => void;
}) {
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    const element = body.querySelector<HTMLElement>(selector), view = body.ownerDocument.defaultView;
    // 箱を持たない（display: contents の）トグルには、札を置く位置がない。
    if (!element || view?.getComputedStyle(element).display === "contents") { setPlace(null); return; }
    const update = () => {
      const rect = element.getBoundingClientRect();
      // 上辺の右寄りにまたがせる。続けて並ぶ見出しの文字（左）にも、右端の開閉の印にも重ねない。
      setPlace({ left: Math.max(150, rect.right + (view?.scrollX ?? 0) - 48), top: Math.max(13, rect.top + (view?.scrollY ?? 0)) });
    };
    update();
    // 上にある要素の高さが変わると位置だけが動くので、body の大きさも見る。
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(element); observer?.observe(body);
    view?.addEventListener("scroll", update, true);
    return () => { observer?.disconnect(); view?.removeEventListener("scroll", update, true); };
  }, [body, selector, revision]);
  return place && <button type="button" className="nw-toggle-tag" style={place} aria-expanded={open}
    aria-label={open ? "トグルを閉じる（編集中の表示）" : "トグルを開く（編集中の表示）"} title="編集中の表示だけを切り替えます。公開ページの開閉は変わりません。"
    onClick={() => setOpen(!open)}><span aria-hidden="true">{open ? "▾" : "▸"}</span>トグルを{open ? "閉じる" : "開く"}</button>;
}

/** 右パネルの「トグル」タブ。 */
export function ToggleSettings({ canvasOpen, setCanvasOpen, defaultOpen, setDefaultOpen, disabled, lock, parts, choose }: {
  canvasOpen: boolean | undefined;
  setCanvasOpen: (open: boolean) => void;
  defaultOpen: boolean;
  setDefaultOpen: (open: boolean) => void;
  disabled: boolean;
  lock: string | undefined;
  parts: readonly { id: string; index: number; heading: boolean; label: string }[];
  choose: (index: number) => void;
}) {
  return <section className="e-sec" aria-label="トグル">
    <h3>トグル</h3>
    <div className="e-field" title="編集中の表示だけを切り替えます。公開ページの開閉は変わりません。"><span>編集中の表示</span>
      <Segmented label="編集中の表示" value={canvasOpen === undefined ? undefined : canvasOpen ? "open" : "closed"} disabled={canvasOpen === undefined}
        options={[{ value: "open", text: "開く" }, { value: "closed", text: "閉じる" }]} onChange={(value) => setCanvasOpen(value === "open")} /></div>
    <label className="e-check" title="公開ページを開いたときから中身を表示します。"><input type="checkbox" checked={defaultOpen} disabled={disabled || !!lock}
      onChange={(event) => setDefaultOpen(event.target.checked)} />デフォルトで表示{lock && <small className="e-help">ロック: {lock}</small>}</label>
    <h4>見出しと中身</h4>
    <ul className="e-form-items">{parts.map(({ id, index, heading, label }) => <li key={id}><button type="button" onClick={() => choose(index)}>
      {heading ? "見出し" : "中身"}: {label}<span aria-hidden="true">→</span></button></li>)}</ul>
  </section>;
}
