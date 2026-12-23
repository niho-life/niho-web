import { cmsChoiceTemplateInput, cmsReaderFilterKind, cmsRefineNodeIds, isCmsBooleanFilter, isCmsChoiceFilter, type CmsPageListRefine,
  type CmsPageReaderFilter, type CmsPageSortOption } from "./cms-list-refine.js";
import type { CmsPageListBinding } from "./cms-page-bindings.js";
import type { CmsCollection, CmsField } from "./cms-v2-schema.js";
import type { walkNodes } from "./node-tree.js";
import type { PageNode } from "./types.js";

type Entry = ReturnType<typeof walkNodes>[number];
type Option = { readonly id: string; readonly label: string };

const text = (node: PageNode): string => node.type === "text" ? node.text : node.type === "element" ? node.children.map(text).join("") : "";
const headingTags = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "legend"]);

/** 候補の名前。要素の名前が無ければ文字やラベルを使い、入力欄やボタンは、前にある見出し（まとまりの名前）を付ける。 */
function describe(entry: Entry, entries: readonly Entry[]): string {
  const { node, path } = entry;
  if (node.type !== "element") return "";
  const label = () => entries.find((other) => other.node.type === "element" && other.node.tag === "label" && other.path.length < path.length && inside(other.path, path));
  const caption = String(node.attrs?.["aria-label"] ?? "") || text(node).trim() || (node.tag === "input" && label() ? text(label()!.node).trim() : "");
  const own = node.name ?? (caption.slice(0, 20) || node.tag);
  if (["input", "label", "button"].includes(node.tag)) for (let depth = path.length - 1; depth >= 0; depth -= 1) {
    const heading = entries.find((other) => other.node.type === "element" && headingTags.has(other.node.tag) && other.path.length === depth + 1
      && inside(path.slice(0, depth), other.path) && other.path[depth]! < path[depth]! && text(other.node).trim());
    if (heading) return `${text(heading.node).trim().slice(0, 20)} › ${own}（${node.id}）`;
  }
  return `${own}（${node.id}）`;
}

const inside = (outer: readonly number[], inner: readonly number[]) => outer.every((index, depth) => inner[depth] === index);

/** 選択肢の見本の候補。チェックボックスかラジオ1つと文字を持つ、一番内側の要素。 */
function choiceTemplates(nodes: readonly Entry[], type: "checkbox" | "radio" | undefined): Entry[] {
  const found = nodes.filter(({ node }) => node.type === "element" && ["label", "div", "li", "span", "p"].includes(node.tag)
    && !!cmsChoiceTemplateInput(node) && (!type || cmsChoiceTemplateInput(node)!.attrs?.type === type));
  return found.filter((outer) => !found.some((inner) => inner !== outer && inner.path.length > outer.path.length
    && outer.path.every((index, depth) => inner.path[depth] === index)));
}

const inputs = (nodes: readonly Entry[], type: "checkbox" | "number" | "date") => nodes.filter(({ node }) =>
  node.type === "element" && node.tag === "input" && node.attrs?.type === type && (type !== "checkbox" || node.attrs.name === undefined));

/** 件数と0件の説明の候補。絞り込みの入力欄と並ぶ文字（まとまりの見出しなど）は、自動で選ばないよう後ろに置く。 */
export function cmsResultMessageNodes(nodes: readonly Entry[], entries: readonly Entry[]): Entry[] {
  const filterInputs = entries.filter(({ node }) => node.type === "element" && node.tag === "input" && ["checkbox", "radio", "number", "date"].includes(String(node.attrs?.type)));
  const besideInput = ({ path }: Entry) => filterInputs.some((input) => input.path.length >= path.length && inside(path.slice(0, -1), input.path));
  const messages = nodes.filter(({ node }) => node.type === "element" && ["div", "section", "article", "p", "span", "small", "aside"].includes(node.tag)
    && node.children.every(({ type }) => type === "text"));
  return [...messages.filter((entry) => !besideInput(entry)), ...messages.filter(besideInput)];
}

export function ListRefineFields({ list, collection, nodes, entries, used, change }: {
  list: CmsPageListBinding; collection: CmsCollection;
  /** 繰り返す要素と「もっとみる」の外の要素。 */
  nodes: readonly Entry[]; entries: readonly Entry[];
  /** 他の一覧や検索が使っている要素。 */
  used: ReadonlySet<string>;
  change(list: CmsPageListBinding): void;
}) {
  const refine = list.refine;
  const taken = new Set([...used, ...(refine ? cmsRefineNodeIds(refine) : [])]);
  const takenPaths = entries.filter(({ node }) => node.type === "element" && taken.has(node.id));
  // 使っている要素と、その中の要素や外側の要素は選べない（選択肢の見本の中の入力欄など）。
  const available = (entry: Entry) => !takenPaths.some((other) => inside(other.path, entry.path) || inside(entry.path, other.path));
  const options = (candidates: readonly Entry[], current?: string): Option[] => candidates
    .filter((entry) => (entry.node as { id: string }).id === current || available(entry))
    .map((entry) => ({ id: (entry.node as { id: string }).id, label: describe(entry, entries) }));
  const free = (candidates: readonly Entry[]) => options(candidates)[0]?.id;
  const messages = cmsResultMessageNodes(nodes, entries);
  const buttons = nodes.filter(({ node }) => node.type === "element" && node.tag === "button" && node.attrs?.type === "button");
  const radios = choiceTemplates(nodes, "radio");

  /** 型に合う部品が空いていれば、その欄の絞り込みを返す。 */
  function newFilter(field: CmsField): CmsPageReaderFilter | undefined {
    const kind = cmsReaderFilterKind(field.type);
    if (kind === "choice") {
      const several = field.type === "tags" || (field.type === "select" || field.type === "reference") && field.multiple;
      const template = free(choiceTemplates(nodes, several ? "checkbox" : "radio")) ?? free(choiceTemplates(nodes, undefined));
      return template ? { fieldId: field.fieldId, templateNodeId: template } : undefined;
    }
    if (kind === "boolean") { const input = free(inputs(nodes, "checkbox")); return input ? { fieldId: field.fieldId, inputNodeId: input } : undefined; }
    const [min, max] = options(inputs(nodes, field.type === "datetime" ? "date" : "number")).map(({ id }) => id);
    return min ? { fieldId: field.fieldId, minNodeId: min, ...(max ? { maxNodeId: max } : {}), ...(field.type === "datetime" ? { timeZone: "Asia/Tokyo" } : {}) } : undefined;
  }
  /** 件数と0件の説明の要素。検索があれば検索の要素を使う。 */
  const result = () => {
    if (list.search) return {};
    const [statusNodeId, emptyNodeId] = options(messages).map(({ id }) => id);
    return statusNodeId && emptyNodeId ? { statusNodeId, emptyNodeId } : undefined;
  };
  function set(next: CmsPageListRefine | undefined) {
    const { refine: _refine, ...without } = list;
    // 絞り込む一覧は全件を出すので limit は使わない。「もっとみる」では1回に出す件数なので、変えない。
    if (next && (next.filters.length || next.sort || list.map?.areaButtonNodeId)) change({ ...without, refine: next });
    else change({ ...without, limit: list.search ? list.limit : Math.min(list.limit, 25) });
  }
  const base = (): CmsPageListRefine | undefined => {
    if (refine) return refine;
    const messageNodes = result();
    if (!messageNodes) return undefined;
    const clear = free(buttons);
    return { filters: [], ...messageNodes, ...(clear ? { clearNodeId: clear } : {}) };
  };
  const filterable = collection.fields.filter((field) => cmsReaderFilterKind(field.type) && !refine?.filters.some(({ fieldId }) => fieldId === field.fieldId));
  const orderable = collection.fields.filter(({ type }) => ["text", "longText", "slug", "datetime", "number"].includes(type));
  const replaceFilter = (index: number, filter: CmsPageReaderFilter) => set({ ...refine!, filters: refine!.filters.map((entry, i) => i === index ? filter : entry) });
  const sort = refine?.sort;
  const replaceOption = (index: number, option: CmsPageSortOption) => set({ ...refine!, sort: { ...sort!, options: sort!.options.map((entry, i) => i === index ? option : entry) } });

  const nodeSelect = (label: string, current: string | undefined, candidates: readonly Entry[], select: (id: string | undefined) => void, none?: string) => {
    const list = options(candidates, current);
    return <label className="e-field"><span>{label}</span><select value={current ?? ""} onChange={(event) => select(event.target.value || undefined)}>
      {none !== undefined && <option value="">{none}</option>}
      {current !== undefined && !list.some(({ id }) => id === current) && <option value={current}>{current}（要素なし）</option>}
      {list.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
    </select></label>;
  };

  const canAdd = !!base();
  return <fieldset>
    <legend>読み手の絞り込みと並べ替え</legend>
    {!canAdd && <p className="e-help">件数と0件の説明の要素が要ります。追加パネルの「一覧の絞り込み」の「件数と条件解除」を、繰り返す要素の外に置いてください。</p>}
    {refine?.filters.map((filter, index) => {
      const field = collection.fields.find(({ fieldId }) => fieldId === filter.fieldId);
      return <fieldset key={filter.fieldId}>
        <legend>{field?.label ?? filter.fieldId}</legend>
        {isCmsChoiceFilter(filter) ? nodeSelect("選択肢の見本", filter.templateNodeId, choiceTemplates(nodes, undefined), (id) => id && replaceFilter(index, { ...filter, templateNodeId: id }))
          : isCmsBooleanFilter(filter) ? nodeSelect("チェックボックス", filter.inputNodeId, inputs(nodes, "checkbox"), (id) => id && replaceFilter(index, { ...filter, inputNodeId: id }))
          : <>
            {(["minNodeId", "maxNodeId"] as const).map((key) => <div key={key}>{nodeSelect(key === "minNodeId" ? "下限の入力欄" : "上限の入力欄", filter[key],
              inputs(nodes, field?.type === "datetime" ? "date" : "number"), (id) => {
                // 下限と上限の少なくとも一方は残す。
                const min = key === "minNodeId" ? id : filter.minNodeId, max = key === "maxNodeId" ? id : filter.maxNodeId;
                if (min || max) replaceFilter(index, { fieldId: filter.fieldId, ...(min ? { minNodeId: min } : {}), ...(max ? { maxNodeId: max } : {}),
                  ...(filter.timeZone ? { timeZone: filter.timeZone } : {}) });
              }, "なし")}</div>)}
            {field?.type === "datetime" && <label className="e-field"><span>タイムゾーン</span><input value={filter.timeZone ?? ""} placeholder="UTC" onChange={(event) => {
              const { timeZone: _zone, ...rest } = filter;
              replaceFilter(index, event.target.value ? { ...rest, timeZone: event.target.value } : rest);
            }} /></label>}
          </>}
        <button type="button" onClick={() => set({ ...refine, filters: refine.filters.filter((_, i) => i !== index) })}>この絞り込みを外す</button>
      </fieldset>;
    })}
    <label className="e-field"><span>絞り込みを足す</span><select value="" disabled={!canAdd || !filterable.length || (refine?.filters.length ?? 0) >= 8} onChange={(event) => {
      const field = filterable.find(({ fieldId }) => fieldId === event.target.value), next = base(), filter = field && newFilter(field);
      if (next && filter) set({ ...next, filters: [...next.filters, filter] });
    }}>
      <option value="">フィールドを選択</option>
      {filterable.map((field) => <option key={field.fieldId} value={field.fieldId} disabled={!newFilter(field)}>{field.label}{newFilter(field) ? "" : "（部品を置いてください）"}</option>)}
    </select></label>
    {sort ? <fieldset>
      <legend>並べ替え</legend>
      {nodeSelect("選択肢の見本", sort.templateNodeId, radios, (id) => id && set({ ...refine!, sort: { ...sort, templateNodeId: id } }))}
      {sort.options.map((option, index) => <fieldset key={index}>
        <legend>{index ? `並び順 ${index + 1}` : "最初の並び"}</legend>
        <label className="e-field"><span>表示する名前</span><input value={option.label} maxLength={80} onChange={(event) => replaceOption(index, { ...option, label: event.target.value })} /></label>
        {index > 0 && <>
          <label className="e-field"><span>並べ替えるフィールド</span><select value={option.fieldId ?? ""} onChange={(event) => {
            // 表示する名前を変えていなければ、選んだフィールドの名前にする。
            const labelOf = (id: string | undefined) => orderable.find(({ fieldId }) => fieldId === id)?.label;
            const label = option.label === labelOf(option.fieldId) ? labelOf(event.target.value) ?? option.label : option.label;
            replaceOption(index, { ...option, fieldId: event.target.value, label });
          }}>
            {orderable.map(({ fieldId, label }) => <option key={fieldId} value={fieldId}>{label}</option>)}</select></label>
          <label className="e-field"><span>向き</span><select value={option.direction ?? "asc"} onChange={(event) => replaceOption(index, { ...option, direction: event.target.value === "desc" ? "desc" : "asc" })}>
            <option value="asc">昇順（小さい順）</option><option value="desc">降順（大きい順）</option></select></label>
          {sort.options.length > 2 && <button type="button" onClick={() => set({ ...refine!, sort: { ...sort, options: sort.options.filter((_, i) => i !== index) } })}>この並び順を外す</button>}
        </>}
      </fieldset>)}
      <button type="button" disabled={!orderable.length || sort.options.length >= 12} onClick={() => set({ ...refine!, sort: { ...sort,
        options: [...sort.options, { label: orderable[0]!.label, fieldId: orderable[0]!.fieldId, direction: "desc" }] } })}>並び順を足す</button>
      <button type="button" onClick={() => { const { sort: _sort, ...rest } = refine!; set(rest); }}>並べ替えを外す</button>
    </fieldset> : <button type="button" disabled={!canAdd || !orderable.length || !free(radios)} onClick={() => {
      const next = base(), template = free(radios);
      if (next && template) set({ ...next, sort: { templateNodeId: template, options: [{ label: "標準の順" }, { label: orderable[0]!.label, fieldId: orderable[0]!.fieldId, direction: "asc" }] } });
    }}>並べ替えを足す</button>}
    {refine && nodeSelect("条件をすべて外すボタン", refine.clearNodeId, buttons, (id) => {
      const { clearNodeId: _clear, ...rest } = refine;
      set(id ? { ...rest, clearNodeId: id } : rest);
    }, "なし")}
    {refine && !list.search && <>
      {nodeSelect("件数表示", refine.statusNodeId, messages, (id) => id && set({ ...refine, statusNodeId: id }))}
      {nodeSelect("0件の説明", refine.emptyNodeId, messages, (id) => id && set({ ...refine, emptyNodeId: id }))}
    </>}
  </fieldset>;
}
