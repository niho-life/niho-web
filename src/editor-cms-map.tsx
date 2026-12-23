import type { CmsPageListMap } from "./cms-map.js";
import type { CmsCollection } from "./cms-v2-schema.js";
import type { walkNodes } from "./node-tree.js";

type Entry = ReturnType<typeof walkNodes>[number];

/** 地図の枠の候補。中身の無い div か section。 */
export const cmsMapFrames = (nodes: readonly Entry[]) => nodes.filter(({ node }) => node.type === "element" && (node.tag === "div" || node.tag === "section") && !node.children.length);
export const cmsMapAreaButtons = (nodes: readonly Entry[]) => nodes.filter(({ node }) => node.type === "element" && node.tag === "button" && node.attrs?.type === "button");

const options = (nodes: readonly Entry[]) => nodes.flatMap(({ node }) => node.type === "element" ? [{ id: node.id, label: node.name ?? node.tag + " · " + node.id }] : []);

/**
 * 一覧・詳細の地図の設定。`buttons` を渡すのは一覧だけで、`areaButtonAllowed` は「すべて外す」を持つか、用意できる一覧。
 */
export function CmsMapFields({ map, collection, frames, buttons, areaButtonAllowed, disabled, label, change }: {
  map: CmsPageListMap | undefined; collection: CmsCollection; frames: readonly Entry[];
  buttons?: readonly Entry[]; areaButtonAllowed?: boolean; disabled?: boolean; label: string;
  change(map: CmsPageListMap | undefined): void;
}) {
  const locations = collection.fields.filter(({ type }) => type === "location");
  if (!map && !locations.length) return null;
  const frameOptions = options(frames), buttonOptions = options(buttons ?? []);
  return <>
    <label className="e-field"><input type="checkbox" checked={!!map} disabled={!map && (disabled || !frameOptions.length)}
      onChange={(event) => change(event.target.checked ? { frameNodeId: frameOptions[0]!.id, fieldId: locations[0]!.fieldId } : undefined)} /> <span>{label}</span></label>
    {!map && !frameOptions.length && <p className="e-help">地図は、「地図の枠」（中身の無い div か section）を追加してから選びます。</p>}
    {map && <fieldset>
      <legend>地図</legend>
      <label className="e-field"><span>地図の枠</span><select value={map.frameNodeId} onChange={(event) => change({ ...map, frameNodeId: event.target.value })}>
        {!frameOptions.some(({ id }) => id === map.frameNodeId) && <option value={map.frameNodeId}>{map.frameNodeId}（要素なし）</option>}
        {frameOptions.map(({ id, label: name }) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label className="e-field"><span>位置のフィールド</span><select value={map.fieldId} onChange={(event) => change({ ...map, fieldId: event.target.value })}>
        {!locations.some(({ fieldId }) => fieldId === map.fieldId) && <option value={map.fieldId}>{map.fieldId}（位置の型ではありません）</option>}
        {locations.map(({ fieldId, label: name }) => <option key={fieldId} value={fieldId}>{name}</option>)}</select></label>
      {buttons && (areaButtonAllowed
        ? <label className="e-field"><span>範囲で絞るボタン</span><select value={map.areaButtonNodeId ?? ""} onChange={(event) => {
            const { areaButtonNodeId: _button, ...without } = map;
            change(event.target.value ? { ...without, areaButtonNodeId: event.target.value } : without);
          }}><option value="">使わない</option>
            {map.areaButtonNodeId && !buttonOptions.some(({ id }) => id === map.areaButtonNodeId) && <option value={map.areaButtonNodeId}>{map.areaButtonNodeId}（要素なし）</option>}
            {buttonOptions.map(({ id, label: name }) => <option key={id} value={id}>{name}</option>)}</select></label>
        : <p className="e-help">地図の範囲で絞るには、件数・0件の説明と「すべて外す」のボタン（部品「件数と条件解除」）を置きます。</p>)}
    </fieldset>}
  </>;
}
