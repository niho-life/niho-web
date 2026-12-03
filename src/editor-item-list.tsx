"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isContentListField } from "./editor-content-mode.js";
import type { EditorOperation, NodePath } from "./editor-model.js";
import { canOmitEmptyListText, CAROUSEL_ITEM_LIST_ROW_LIMITS, ITEM_LIST_LIMITS } from "./item-list.js";
import type { ElementNode, ItemList, ItemListField, ItemListImageValue, ItemListSourceValue, ItemListValue } from "./types.js";

const textTargets = new Set(["div", "section", "article", "header", "footer", "main", "nav", "aside", "h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "a", "li", "dt", "dd", "strong", "em", "b", "i", "small", "blockquote", "figcaption", "time"]);

function templateTargets(root: ElementNode): ElementNode[] {
  const result: ElementNode[] = [], pending = [root];
  while (pending.length) { const node = pending.shift()!; result.push(node); for (const child of node.children) if (child.type === "element") pending.push(child); }
  return result;
}
function fits(field: ItemListField, node: ElementNode): boolean {
  return field.kind === "image" ? node.tag === "img" || node.tag === "source" : field.kind === "link" ? node.tag === "a" : field.kind === "text" ? textTargets.has(node.tag) && !node.icon && !node.embed : true;
}
const image = (value: unknown): ItemListImageValue | ItemListSourceValue | null => value && typeof value === "object" && ("asset" in value || "src" in value) ? value as ItemListImageValue | ItemListSourceValue : null;
const kindLabels: Record<ItemListField["kind"], string> = { text: "テキスト", image: "画像", link: "リンク", backgroundImage: "背景画像", backgroundColor: "背景色", color: "文字色" };
const elementLabels: Partial<Record<ElementNode["tag"], string>> = { p: "段落", h1: "見出し1", h2: "見出し2", h3: "見出し3", img: "画像", source: "幅別画像", a: "リンク", li: "カード" };
const colorText = (value: ItemListValue | undefined): string => value && typeof value === "object" && "token" in value ? `@${value.token}` : typeof value === "string" ? value : "";
const colorValue = (value: string): ItemListValue => value === "" ? null : value.startsWith("@") ? { token: value.slice(1) } : value;

export function ItemListPanel({ node, path, disabled, contentOnly = false, apply, editTemplate, rowId, selectRow, restoreFocus, pickImage }: {
  node: ElementNode; path: NodePath; disabled: boolean; contentOnly?: boolean;
  apply: (operation: EditorOperation) => string | undefined;
  editTemplate: () => void;
  rowId?: string;
  selectRow: (rowId: string) => void;
  restoreFocus: (listId: string, target: HTMLButtonElement) => void;
  pickImage?: (rowId: string, fieldId: string) => void;
}) {
  const source = node.itemList!;
  const [draft, setDraft] = useState<ItemList>(() => structuredClone(source));
  const [failure, setFailure] = useState<string>();
  const [wide, setWide] = useState(false);
  const [newKind, setNewKind] = useState<ItemListField["kind"]>("text");
  const draggedRow = useRef<string | null>(null);
  const currentRow = useRef<HTMLTableRowElement>(null);
  const designButton = useRef<HTMLButtonElement>(null);
  const currentIndex = draft.rows.findIndex((row) => row.id === rowId);
  useEffect(() => setDraft(structuredClone(source)), [node.id, source]);
  useLayoutEffect(() => {
    const row = currentRow.current;
    const viewport = row?.closest<HTMLElement>(".e-item-list-scroll");
    if (row && viewport) {
      const bounds = viewport.getBoundingClientRect();
      const header = viewport.querySelector("thead")?.getBoundingClientRect().height ?? 0;
      const top = bounds.top + header + 4;
      const bottom = bounds.bottom - 8;
      const position = row.getBoundingClientRect();
      if (position.top < top || position.height > bottom - top) viewport.scrollTop += position.top - top;
      else if (position.bottom > bottom) viewport.scrollTop += position.bottom - bottom;
    }
    const target = row?.querySelector<HTMLButtonElement>("th button") ?? designButton.current;
    if (target) restoreFocus(node.id, target);
  }, [node.id, rowId, currentIndex, restoreFocus]);
  const targets = useMemo(() => templateTargets(node.children[0] as ElementNode), [node.children]);
  const rowLimits = node.tag === "div" ? CAROUSEL_ITEM_LIST_ROW_LIMITS : { min: 0, max: ITEM_LIST_LIMITS.rows };
  const commit = (next = draft) => {
    const error = apply({ type: "itemList", path, value: next });
    setFailure(error);
    if (error) setDraft(structuredClone(source));
  };
  const update = (change: (next: ItemList) => void, immediate = false) => {
    const next = structuredClone(draft); change(next); setDraft(next); if (immediate) commit(next);
  };
  const addRow = () => update((next) => next.rows.push({ id: `row-${crypto.randomUUID()}`, values: Object.fromEntries(next.fields.map((field) => [field.id, null])) }), true);
  const move = (from: number, to: number) => update((next) => { const [row] = next.rows.splice(from, 1); next.rows.splice(to, 0, row!); }, true);
  const remove = (index: number) => update((next) => { next.rows.splice(index, 1); }, true);
  const addField = () => update((next) => {
    const id = `field-${crypto.randomUUID()}`;
    next.fields.push({ id, kind: newKind, label: kindLabels[newKind] });
    next.rows.forEach((row) => { row.values[id] = null; });
  }, true);
  const removeField = (index: number) => update((next) => {
    const [field] = next.fields.splice(index, 1);
    next.rows.forEach((row) => { delete row.values[field!.id]; });
  }, true);
  const moveField = (index: number, step: -1 | 1) => update((next) => {
    const [field] = next.fields.splice(index, 1);
    next.fields.splice(index + step, 0, field!);
  }, true);

  return <div className="e-item-list-panel" data-wide={wide || undefined}>
    {failure && <p className="e-notice" role="alert">変更を保存できませんでした。{failure}</p>}
    <div className="e-item-list-heading"><div><small>{draft.rows.length} 行 · {draft.fields.length} 列</small><small role="status">{currentIndex >= 0 && `${currentIndex + 1}行目を選択中`}</small></div><button type="button" className="e-small" aria-pressed={wide} onClick={() => setWide(!wide)}>{wide ? "表を戻す" : "表を広げる"}</button>{!contentOnly && <button ref={designButton} type="button" className="e-small" disabled={disabled} onClick={editTemplate}>共通デザインを編集</button>}</div>
    {!contentOnly && <details><summary>列と共通デザインの結び付け</summary>
      <div className="e-item-list-actions"><select aria-label="追加する列の種類" value={newKind} disabled={disabled} onChange={(event) => setNewKind(event.target.value as ItemListField["kind"])}>
        {Object.entries(kindLabels).map(([kind, label]) => <option value={kind} key={kind}>{label}</option>)}
      </select><button type="button" disabled={disabled || draft.fields.length >= ITEM_LIST_LIMITS.fields} onClick={addField}>列を追加</button></div>
      {draft.fields.map((field, fieldIndex) => <fieldset className="e-item-list-field" key={field.id}>
        <legend>{kindLabels[field.kind]}</legend>
        <input aria-label={`${fieldIndex + 1}列目の名前`} value={field.label} disabled={disabled} maxLength={ITEM_LIST_LIMITS.labelLength} onChange={(event) => update((next) => { next.fields[fieldIndex]!.label = event.target.value; })} onBlur={() => {
          if (field.label.trim()) commit(); else update((next) => { next.fields[fieldIndex]!.label = source.fields[fieldIndex]!.label; });
        }} />
        <select aria-label={`${field.label}の結び付け先`} value={field.binding ?? ""} disabled={disabled} onChange={(event) => update((next) => {
          const selected = next.fields[fieldIndex]!, target = targets.find(({ id }) => id === event.target.value);
          if (target) selected.binding = target.id; else delete selected.binding;
          if (!target || !canOmitEmptyListText(target)) delete selected.omitWhenEmpty;
          if (selected.kind === "image") for (const row of next.rows) {
            const value = image(row.values[selected.id]);
            if (!value) continue;
            if (target?.tag === "source") row.values[selected.id] = "asset" in value ? { asset: value.asset } : { src: value.src };
            else if (target?.tag === "img" && !("alt" in value)) row.values[selected.id] = { ...value, alt: "" };
          }
        }, true)}><option value="">結び付けない</option>{targets.filter((target) => fits(field, target)).map((target, index) => <option value={target.id} key={target.id} disabled={draft.fields.some((other) => other.id !== field.id && other.kind === field.kind && other.binding === target.id)}>{target.name ?? `${elementLabels[target.tag] ?? target.tag} ${index + 1}`}</option>)}</select>
        {field.kind === "text" && targets.some((target) => field.binding === target.id && canOmitEmptyListText(target)) && <label>
          <input type="checkbox" checked={field.omitWhenEmpty === true} disabled={disabled} onChange={(event) => update((next) => {
            const selected = next.fields[fieldIndex]!;
            if (event.target.checked) selected.omitWhenEmpty = true; else delete selected.omitWhenEmpty;
          }, true)} />空欄の行では表示しない
        </label>}
        <div className="e-item-list-actions"><button type="button" aria-label={`${field.label}の列を左へ`} disabled={disabled || fieldIndex === 0} onClick={() => moveField(fieldIndex, -1)}>←</button>
          <button type="button" aria-label={`${field.label}の列を右へ`} disabled={disabled || fieldIndex === draft.fields.length - 1} onClick={() => moveField(fieldIndex, 1)}>→</button>
          <button type="button" aria-label={`${field.label}の列を削除`} disabled={disabled || draft.fields.length === 1} onClick={() => removeField(fieldIndex)}>削除</button></div>
      </fieldset>)}
    </details>}
    <div className="e-item-list-scroll"><table className="e-item-list-table"><thead><tr><th scope="col">行</th>{draft.fields.map((field) => <th scope="col" key={field.id}>{field.label}</th>)}{!contentOnly && <th scope="col">操作</th>}</tr></thead><tbody>{draft.rows.map((row, rowIndex) => <tr key={row.id} ref={row.id === rowId ? currentRow : undefined} aria-current={row.id === rowId || undefined} onFocus={() => selectRow(row.id)}
      onDragOver={(event) => { if (!disabled && !contentOnly && draggedRow.current) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; } }} onDrop={(event) => {
        if (disabled || contentOnly || !draggedRow.current) return;
        event.preventDefault();
        const from = draft.rows.findIndex(({ id }) => id === draggedRow.current);
        draggedRow.current = null;
        if (from !== -1 && from !== rowIndex) move(from, rowIndex);
      }}><th scope="row"><button type="button" title={contentOnly ? undefined : "ドラッグして並び替え"} aria-label={`${rowIndex + 1}行目を選択`} draggable={!disabled && !contentOnly} onClick={() => selectRow(row.id)} onDragStart={(event) => {
        if (disabled || contentOnly) return;
        draggedRow.current = row.id;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(rowIndex + 1));
      }} onDragEnd={() => { draggedRow.current = null; }}>{rowIndex + 1}</button></th>{draft.fields.map((field) => {
      const value = row.values[field.id];
      if (contentOnly && !isContentListField(field.kind)) return <td key={field.id}>{colorText(value)}</td>;
      if (field.kind === "text" || field.kind === "link") {
        const input = { "aria-label": `${rowIndex + 1}行目 ${field.label}`, value: typeof value === "string" ? value : "", disabled,
          onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => update((next) => { next.rows[rowIndex]!.values[field.id] = event.target.value || null; }), onBlur: () => commit() };
        return <td key={field.id}>{field.kind === "text" ? <textarea {...input} rows={2} /> : <input {...input} type="url" />}</td>;
      }
      if (field.kind === "image") {
        const current = image(value), src = current && "src" in current ? current.src : "", selectedAsset = current && "asset" in current;
        const target = field.binding ? targets.find(({ id }) => id === field.binding) : undefined, sourceField = target?.tag === "source";
        return <td key={field.id} className="e-item-list-image"><input aria-label={`${rowIndex + 1}行目 ${field.label} URL`} type="url" placeholder={selectedAsset ? "素材を選択済み" : "画像URL"} value={src} disabled={disabled} onChange={(event) => update((next) => { const old = image(next.rows[rowIndex]!.values[field.id]); next.rows[rowIndex]!.values[field.id] = event.target.value ? sourceField ? { src: event.target.value } : { src: event.target.value, alt: old && "alt" in old ? old.alt : "" } : null; })} onBlur={() => commit()} />
          {!sourceField && <input aria-label={`${rowIndex + 1}行目 ${field.label} 代替テキスト`} type="text" placeholder="画像の説明" value={current && "alt" in current ? current.alt : ""} disabled={disabled || !current} onChange={(event) => update((next) => { const old = image(next.rows[rowIndex]!.values[field.id]); if (old) next.rows[rowIndex]!.values[field.id] = { ...old, alt: event.target.value }; })} onBlur={() => commit()} />}
          {pickImage && <button type="button" className="e-small" disabled={disabled} onClick={() => pickImage(row.id, field.id)}>素材を選ぶ</button>}
          {current && <button type="button" className="e-small" disabled={disabled} onClick={() => update((next) => { next.rows[rowIndex]!.values[field.id] = null; }, true)}>画像を外す</button>}</td>;
      }
      if (field.kind === "backgroundImage") {
        const selectedAsset = value && value !== "none" && typeof value === "object" && "asset" in value;
        return <td key={field.id} className="e-item-list-image"><span>{selectedAsset ? "素材を選択済み" : value === "none" ? "画像なし" : "共通指定"}</span>
          {pickImage && <button type="button" className="e-small" disabled={disabled} onClick={() => pickImage(row.id, field.id)}>素材を選ぶ</button>}
          <button type="button" className="e-small" disabled={disabled || value === "none"} onClick={() => update((next) => { next.rows[rowIndex]!.values[field.id] = "none"; }, true)}>画像なし</button>
          <button type="button" className="e-small" disabled={disabled || value === null} onClick={() => update((next) => { next.rows[rowIndex]!.values[field.id] = null; }, true)}>共通指定に戻す</button></td>;
      }
      return <td key={field.id}><input aria-label={`${rowIndex + 1}行目 ${field.label}`} type="text" placeholder="#色コード / @共通色名" value={colorText(value)} disabled={disabled}
        onChange={(event) => update((next) => { next.rows[rowIndex]!.values[field.id] = colorValue(event.target.value); })} onBlur={() => commit()} /></td>;
    })}{!contentOnly && <td><div className="e-item-list-actions"><button type="button" aria-label={`${rowIndex + 1}行目を上へ`} disabled={disabled || rowIndex === 0} onClick={() => move(rowIndex, rowIndex - 1)}>↑</button><button type="button" aria-label={`${rowIndex + 1}行目を下へ`} disabled={disabled || rowIndex === draft.rows.length - 1} onClick={() => move(rowIndex, rowIndex + 1)}>↓</button><button type="button" aria-label={`${rowIndex + 1}行目を削除`} disabled={disabled || draft.rows.length <= rowLimits.min} onClick={() => remove(rowIndex)}>削除</button></div></td>}</tr>)}</tbody></table></div>
    {!contentOnly && <button type="button" disabled={disabled || draft.rows.length >= rowLimits.max} onClick={addRow}>行を追加</button>}
  </div>;
}
