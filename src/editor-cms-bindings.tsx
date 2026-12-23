import { useEffect, useState, type ReactNode } from "react";
import { cmsBindingAttributes, cmsDatePatterns, cmsPageBindingProblems, cmsPageFieldMatches, parseCmsPageBindings, type CmsPageBindingsDocument, type CmsDatePattern, type CmsPageFieldBinding, type CmsPageListBinding } from "./cms-page-bindings.js";
import type { CmsCollection } from "./cms-v2-schema.js";
import { cmsRefineNodeIds } from "./cms-list-refine.js";
import { cmsMapNodeIds } from "./cms-map.js";
import { cmsMapAreaButtons, cmsMapFrames, CmsMapFields } from "./editor-cms-map.js";
import { cmsResultMessageNodes, ListRefineFields } from "./editor-cms-refine.js";
import { walkNodes } from "./node-tree.js";
import type { EditorCmsBindingsAdapter, EditorTarget } from "./editor-types.js";
import type { PageDocument } from "./types.js";

const mappingLabels: Record<CmsPageFieldBinding["target"], string> = {
  text: "テキスト", "rich-text": "本文（書式付き）", image: "画像", link: "リンク", "detail-link": "詳細ページへのリンク", attribute: "属性"
};
type Catalog = Awaited<ReturnType<EditorCmsBindingsAdapter["read"]>>;
type Scope = { type: "list"; id: string } | { type: "detail" };
type Draft = { base: string; list?: CmsPageListBinding | undefined; detail?: CmsPageBindingsDocument["detail"] };
type Props = {
  adapter: EditorCmsBindingsAdapter; target: EditorTarget; document: PageDocument; version: string;
  saved: CmsPageBindingsDocument | null; disabled: boolean; path?: string;
  apply(bindings: CmsPageBindingsDocument | null): void;
  show(document: PageDocument): void;
};

export function useCmsCatalog(adapter: EditorCmsBindingsAdapter | undefined, target: EditorTarget | undefined, enabled: boolean) {
  const [result, setResult] = useState<{ adapter: EditorCmsBindingsAdapter; target: EditorTarget; catalog?: Catalog }>();
  const current = result?.adapter === adapter && result?.target === target ? result : undefined;
  useEffect(() => {
    if (!enabled || !adapter || !target || current) return;
    const controller = new AbortController();
    void adapter.read(target, controller.signal).then((catalog) => {
      if (!controller.signal.aborted) setResult({ adapter, target, catalog });
    }, () => { if (!controller.signal.aborted) setResult({ adapter, target }); });
    return () => controller.abort();
  }, [enabled, adapter, target, current]);
  return { catalog: current?.catalog, failed: !!current && !current.catalog, reload: () => setResult(undefined) };
}

type CatalogState = ReturnType<typeof useCmsCatalog>;

export function CmsCatalogContent({ state, children }: { state: CatalogState; children(catalog: Catalog): ReactNode }) {
  if (state.catalog) return children(state.catalog);
  if (state.failed) return <><p role="alert">CMS を読み込めませんでした。</p><button type="button" className="e-small" onClick={state.reload}>再読込</button></>;
  return <p className="e-help" role="status">CMS を読み込んでいます。</p>;
}

export function CmsBindingsPanel({ scope, state, listStatus, retryList, detailOpen, toggleDetail, ...props }: Props & {
  scope: Scope | undefined; state: CatalogState; listStatus: "loading" | "error" | "empty" | undefined; retryList(): void;
  detailOpen: boolean; toggleDetail(open: boolean): void;
}) {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(() => new Map());
  if (!scope) return null;
  const listId = scope.type === "list" ? scope.id : undefined;
  const saved = props.saved ?? { schemaVersion: 1 as const, ...props.target, lists: [] };
  const index = saved.lists.findIndex(({ templateNodeId }) => templateNodeId === listId);
  const key = listId ? "list:" + listId : "detail";
  const base = JSON.stringify((scope.type === "list" ? saved.lists[index] : saved.detail) ?? null);
  const pending = drafts.get(key);
  const draft = pending?.base === base ? pending : undefined;
  const { detail: _detail, ...withoutDetail } = saved;
  // 適用するのは表示中のリストか詳細ページの変更だけ。ほかの設定の下書きは保つ。
  const working = !draft ? saved : scope.type === "list"
    ? { ...saved, lists: saved.lists.flatMap((list, offset) => offset === index ? draft.list ? [draft.list] : [] : [list]) }
    : draft.detail ? { ...saved, detail: draft.detail } : withoutDetail;
  const content = <CmsCatalogContent state={state}>{(catalog) =>
    <BindingForm key={key} {...props} catalog={catalog} scope={scope} working={working}
      listIndex={draft && !draft.list ? -1 : index}
      setWorking={(bindings) => setDrafts((current) => new Map(current).set(key, scope.type === "detail"
        ? { base, detail: bindings.detail }
        : { base, list: bindings.lists.length === saved.lists.length ? bindings.lists[index] : undefined }))}
      apply={(bindings) => {
        props.apply(bindings);
        setDrafts((current) => { const next = new Map(current); next.delete(key); return next; });
      }} />}</CmsCatalogContent>;
  if (scope.type === "detail") return <details className="e-inspector-content" open={detailOpen} onToggle={(event) => toggleDetail(event.currentTarget.open)}>
    <summary>CMS 詳細ページ</summary>
    {detailOpen && content}
  </details>;
  return <section className="e-inspector-content" id="e-inspector-panel" role="tabpanel" aria-labelledby="e-inspector-tab-data">
    {listStatus === "loading" && <p className="e-help" role="status">CMS一覧を読み込んでいます。</p>}
    {listStatus === "error" && <><p role="alert">CMS一覧を読み込めませんでした。</p><button type="button" className="e-small" onClick={retryList}>再試行</button></>}
    {listStatus === "empty" && <p className="e-help" role="status">表示するCMS項目はありません。</p>}
    {content}
  </section>;
}

function BindingForm({ adapter, target, document, version, saved, disabled, path, apply, show, catalog, scope, working, listIndex, setWorking }: Props & {
  catalog: Catalog; scope: Scope; working: CmsPageBindingsDocument; listIndex: number; setWorking(bindings: CmsPageBindingsDocument): void;
}) {
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [itemKey, setItemKey] = useState("");
  const [previewRequest, setPreviewRequest] = useState<AbortController>();
  useEffect(() => () => previewRequest?.abort(), [previewRequest]);
  const { schema } = catalog, collections = schema.collections;
  const entries = walkNodes(document);
  const previewCollection = scope.type === "detail" ? working.detail?.collectionId : !adapter.readListCanvas ? working.lists[listIndex]?.collectionId : undefined;
  const items = catalog.items.filter((item) => item.collectionId === previewCollection);
  const selectedItem = items.find((item) => item.collectionId + "/" + item.itemId === itemKey);
  const capableDetailCollections = collections.filter((collection) => collection.slugField !== null);
  const detailCollection = capableDetailCollections.find(({ id }) => id === working.detail?.collectionId);
  const withDetail = (collection: CmsCollection) => setWorking({ ...working, detail: { collectionId: collection.id, slugFieldId: collection.slugField!, ...(working.detail?.basePath === undefined ? {} : { basePath: working.detail.basePath }),
    ...(working.detail?.seo && working.detail.collectionId === collection.id ? { seo: working.detail.seo } : {}), fields: [] } });
  const listTargets = (rootId: string) => {
    const root = entries.find(({ node }) => node.type === "element" && node.id === rootId);
    return root ? entries.filter(({ path }) => root.path.every((index, depth) => path[depth] === index)) : [];
  };
  const elementOptions = (nodes: ReturnType<typeof walkNodes>) => nodes.flatMap(({ node }) => node.type === "element"
    ? [{ id: node.id, label: node.name ?? node.tag + " · " + node.id }] : []);
  const templates = elementOptions(entries.filter(({ node }) => node.type === "element" && ["div", "article", "section", "li"].includes(node.tag)));
  const repeated = new Set(working.lists.flatMap(({ templateNodeId }) => listTargets(templateNodeId)));
  function replaceList(index: number, updated: CmsPageListBinding) {
    let next = updated;
    // 「すべて外す」を外したら、範囲で絞るボタンも使えない。範囲だけに使っていた絞り込みの要素も外す。
    if (next.map?.areaButtonNodeId !== undefined && !next.refine?.clearNodeId) {
      const { areaButtonNodeId: _button, ...map } = next.map;
      next = { ...next, map };
    }
    if (next.refine && !next.refine.filters.length && !next.refine.sort && next.map?.areaButtonNodeId === undefined) {
      const { refine: _refine, ...without } = next;
      next = { ...without, limit: without.search || without.map ? without.limit : Math.min(without.limit, 25) };
    }
    setWorking({ ...working, lists: working.lists.map((entry, offset) => index === offset ? next : entry) });
  }
  /** 一覧・詳細の検索、絞り込み、地図が使っている要素。`except` の一覧の地図は除く（選び直せるように）。 */
  const listControls = (except?: number) => new Set([...working.lists.flatMap((list, offset) => [
    ...(list.search ? [list.search.inputNodeId, list.search.statusNodeId, list.search.emptyNodeId] : []),
    ...(list.refine ? cmsRefineNodeIds(list.refine) : []),
    ...(list.map && offset !== except ? cmsMapNodeIds(list.map) : [])]),
    ...(working.detail?.map && except !== undefined ? [working.detail.map.frameNodeId] : [])]);
  function checkedBindings() {
    const bindings = parseCmsPageBindings(working, target), problems = cmsPageBindingProblems(document, bindings, schema);
    if (problems[0]) throw new Error(problems[0].message);
    return bindings;
  }
  function applyBindings() {
    setError("");
    try {
      const bindings = checkedBindings();
      apply(bindings.lists.length || bindings.detail ? bindings : null);
    } catch (problem) { setError(problem instanceof Error ? problem.message : "CMS の結び付けを確認してください。"); }
  }
  async function preview() {
    if (!selectedItem) return;
    setError("");
    const controller = new AbortController();
    setPreviewRequest(controller);
    try {
      const cmsBindings = checkedBindings();
      setBusy(true);
      const projected = await adapter.preview({ target, expectedVersion: version, document, cmsBindings, item: selectedItem }, controller.signal);
      if (!controller.signal.aborted) show(projected);
    } catch { if (!controller.signal.aborted) setError("CMS の実データをプレビューできませんでした。結び付けと項目を確認してください。"); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <fieldset disabled={disabled || busy} style={{ margin: 0, padding: 0, border: 0 }}>
    {working.lists.map((list, index) => {
      if (scope.type !== "list" || index !== listIndex) return null;
      const collection = collections.find(({ id }) => id === list.collectionId);
      const textFields = collection?.fields.filter(({ type }) => ["text", "longText", "datetime", "slug"].includes(type)) ?? [];
      const sortFields = collection?.fields.filter((field) => textFields.includes(field) || field.type === "number") ?? [];
      const filterFields = collection?.fields.filter((field) => textFields.includes(field) || field.type === "select" || field.type === "reference") ?? [];
      const filterField = filterFields.find(({ fieldId }) => fieldId === list.filter?.fieldId);
      const searchFields = collection?.fields.filter(({ type }) => ["text", "longText", "richText", "select", "tags", "slug"].includes(type)) ?? [];
      const root = entries.find(({ node }) => node.type === "element" && node.id === list.templateNodeId);
      const moreButtons = new Set(working.lists.flatMap(({ moreButtonNodeId }) => moreButtonNodeId ? [moreButtonNodeId] : []));
      const buttonPaths = entries.flatMap(({ node, path }) => node.type === "element" && moreButtons.has(node.id) ? [path] : []);
      const separateFromTemplate = root ? entries.filter(({ path: candidate }) => {
        const shared = Math.min(candidate.length, root.path.length);
        return Array.from({ length: shared }).some((_, depth) => candidate[depth] !== root.path[depth])
          && !buttonPaths.some((path) => path.every((index, depth) => candidate[depth] === index));
      }) : [];
      const searchInputs = elementOptions(separateFromTemplate.filter(({ node }) => node.type === "element" && node.tag === "input" && node.attrs?.type === "search"));
      const searchMessages = elementOptions(cmsResultMessageNodes(separateFromTemplate, entries));
      const searchReady = searchFields.length > 0 && searchInputs.length > 0 && searchMessages.length > 1;
      const mapNodes = separateFromTemplate.filter((entry) => !repeated.has(entry) && !listControls(index).has((entry.node as { id: string }).id));
      const resultIds = [list.refine?.statusNodeId ?? searchMessages[0]?.id, list.refine?.emptyNodeId ?? searchMessages[1]?.id];
      /** 範囲で絞るボタンを選んだ一覧に、件数・0件の説明・「すべて外す」を用意する。 */
      const areaRefine = (areaButtonNodeId: string): CmsPageListBinding["refine"] | undefined => {
        if (list.refine?.clearNodeId) return list.refine;
        const clear = cmsMapAreaButtons(mapNodes).map(({ node }) => (node as { id: string }).id).find((id) => id !== areaButtonNodeId);
        if (!clear) return undefined;
        const [statusNodeId, emptyNodeId] = resultIds;
        const messages = list.search ? {} : statusNodeId && emptyNodeId ? { statusNodeId, emptyNodeId } : undefined;
        return messages && { filters: [], ...messages, ...list.refine, clearNodeId: clear };
      };
      return <div key={scope.id}>
        <label className="e-field"><span>コレクション</span><select value={list.collectionId} onChange={(event) => replaceList(index, { templateNodeId: list.templateNodeId, collectionId: event.target.value, limit: list.limit, fields: [] })}>
          {!collection && <option value={list.collectionId}>{list.collectionId}</option>}{collections.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <label className="e-field"><span>繰り返す要素</span><select value={list.templateNodeId} onChange={(event) => replaceList(index, { ...list, templateNodeId: event.target.value, fields: [] })}>
          {!templates.some(({ id }) => id === list.templateNodeId) && <option value={list.templateNodeId}>{list.templateNodeId}（要素なし）</option>}
          {templates.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <label className="e-field"><span>表示件数</span><input type="number" min={1} max={list.search || list.refine || list.map ? 100 : 25} disabled={!!list.search || !!list.refine || !!list.map} value={list.search || list.refine || list.map ? 100 : list.limit || ""} onChange={(event) => replaceList(index, { ...list, limit: Number(event.target.value) })} /></label>
        <label className="e-field"><input type="checkbox" checked={list.more === true} disabled={!!list.refine || !!list.map} onChange={(event) => {
          const { more: _more, ...without } = list;
          if (!event.target.checked) replaceList(index, { ...without, limit: Math.min(without.limit, 25) });
          else {
            const { search: _search, ...plain } = without;
            replaceList(index, { ...plain, limit: Math.min(plain.limit, 25), more: true });
          }
        }} /> <span>「もっとみる」を表示</span></label>
        <label className="e-field"><input type="checkbox" checked={list.search !== undefined} disabled={!list.search && (!list.refine && !searchReady || !searchFields.length || !searchInputs.length || list.more === true)} onChange={(event) => {
          const { search, more: _more, ...without } = list;
          // 件数と0件の説明は、検索と読み手の条件で1組を使う。
          if (!event.target.checked) {
            replaceList(index, without.refine ? { ...without, refine: { ...without.refine, statusNodeId: search!.statusNodeId, emptyNodeId: search!.emptyNodeId } }
              : { ...without, limit: without.map ? without.limit : Math.min(without.limit, 25) });
            return;
          }
          const { statusNodeId, emptyNodeId, ...rest } = without.refine ?? { filters: [] };
          replaceList(index, { ...without, ...(without.refine ? { refine: rest as typeof without.refine } : {}), search: { inputNodeId: searchInputs[0]!.id,
            statusNodeId: statusNodeId ?? searchMessages[0]!.id, emptyNodeId: emptyNodeId ?? searchMessages[1]!.id,
            fieldIds: [searchFields.find(({ fieldId }) => fieldId === collection?.titleField)?.fieldId ?? searchFields[0]!.fieldId] } });
        }} /> <span>公開一覧を検索できるようにする</span></label>
        {list.search && <fieldset>
          <legend>一覧の検索</legend>
          <label className="e-field"><span>検索入力</span><select value={list.search.inputNodeId} onChange={(event) => replaceList(index, { ...list, search: { ...list.search!, inputNodeId: event.target.value } })}>
            {!searchInputs.some(({ id }) => id === list.search!.inputNodeId) && <option value={list.search.inputNodeId}>{list.search.inputNodeId}（要素なし）</option>}
            {searchInputs.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select></label>
          <label className="e-field"><span>件数表示</span><select value={list.search.statusNodeId} onChange={(event) => replaceList(index, { ...list, search: { ...list.search!, statusNodeId: event.target.value } })}>
            {!searchMessages.some(({ id }) => id === list.search!.statusNodeId) && <option value={list.search.statusNodeId}>{list.search.statusNodeId}（要素なし）</option>}
            {searchMessages.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select></label>
          <label className="e-field"><span>0件の説明</span><select value={list.search.emptyNodeId} onChange={(event) => replaceList(index, { ...list, search: { ...list.search!, emptyNodeId: event.target.value } })}>
            {!searchMessages.some(({ id }) => id === list.search!.emptyNodeId) && <option value={list.search.emptyNodeId}>{list.search.emptyNodeId}（要素なし）</option>}
            {searchMessages.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select></label>
          <span>検索するフィールド</span>
          {searchFields.map(({ fieldId, label }) => <label className="e-field" key={fieldId}><input type="checkbox" checked={list.search!.fieldIds.includes(fieldId)}
            disabled={list.search!.fieldIds.length === 1 && list.search!.fieldIds[0] === fieldId} onChange={(event) => replaceList(index, { ...list, search: { ...list.search!,
              fieldIds: event.target.checked ? [...list.search!.fieldIds, fieldId] : list.search!.fieldIds.filter((id) => id !== fieldId) } })} /> <span>{label}</span></label>)}
        </fieldset>}
        {collection && <ListRefineFields list={list} collection={collection} entries={entries} nodes={separateFromTemplate.filter((entry) => !repeated.has(entry))}
          used={new Set([...working.lists.flatMap((other, offset) => [...(other.search ? [other.search.inputNodeId, other.search.statusNodeId, other.search.emptyNodeId] : []),
            ...(offset !== index && other.refine ? cmsRefineNodeIds(other.refine) : [])]),
            ...working.lists.flatMap((other) => other.map ? cmsMapNodeIds(other.map) : []), ...(working.detail?.map ? [working.detail.map.frameNodeId] : [])])}
          change={(updated) => replaceList(index, updated)} />}
        {collection && <CmsMapFields map={list.map} collection={collection} label="項目を地図に並べる" disabled={list.more === true}
          areaButtonAllowed={!!list.refine?.clearNodeId || cmsMapAreaButtons(mapNodes).length > 1 && (!!list.search || resultIds.every(Boolean))}
          frames={cmsMapFrames(mapNodes)} buttons={cmsMapAreaButtons(mapNodes)}
          change={(map) => {
            const { map: _map, ...without } = list;
            if (!map) { replaceList(index, { ...without, limit: without.search || without.refine ? without.limit : Math.min(without.limit, 25) }); return; }
            const refine = map.areaButtonNodeId ? areaRefine(map.areaButtonNodeId) : without.refine;
            replaceList(index, { ...without, ...(refine ? { refine } : {}), map });
          }} />}
        <label className="e-field"><input type="checkbox" checked={list.noindexWhenEmpty === true} onChange={(event) => {
          const { noindexWhenEmpty: _noindex, ...without } = list;
          replaceList(index, event.target.checked ? { ...without, noindexWhenEmpty: true } : without);
        }} /> <span>0件ならページを検索に出さない</span></label>
        <label className="e-field"><span>絞り込むフィールド</span><select value={list.filter?.fieldId ?? ""} onChange={(event) => {
          const { filter: _filter, ...without } = list;
          replaceList(index, event.target.value ? { ...without, filter: { fieldId: event.target.value, ...(["reference"].includes(collection?.fields.find(({ fieldId }) => fieldId === event.target.value)?.type ?? "") || collection?.fields.some((field) => field.fieldId === event.target.value && field.type === "select" && field.multiple) ? { includes: "" } : { equals: "" }) } } : without);
        }}><option value="">絞り込みなし</option>{filterFields.map(({ fieldId, label }) => <option key={fieldId} value={fieldId}>{label}</option>)}</select></label>
        {list.filter && "includes" in list.filter && typeof list.filter.includes === "object"
          ? <p className="e-field"><span>含む値: 表示中の項目</span></p>
          : list.filter && <label className="e-field"><span>{"includes" in list.filter ? "含む値" : "一致する値"}</span>{filterField?.type === "select"
            ? <select value={"includes" in list.filter ? String(list.filter.includes) : list.filter.equals} onChange={(event) => replaceList(index, { ...list, filter: "includes" in list.filter! ? { fieldId: list.filter!.fieldId, includes: event.target.value } : { fieldId: list.filter!.fieldId, equals: event.target.value } })}><option value="">選択</option>{filterField.options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select>
            : <input value={"includes" in list.filter ? String(list.filter.includes) : list.filter.equals} onChange={(event) => replaceList(index, { ...list, filter: "includes" in list.filter! ? { fieldId: list.filter!.fieldId, includes: event.target.value } : { fieldId: list.filter!.fieldId, equals: event.target.value } })} />}</label>}
        {list.filter && "includes" in list.filter && filterField?.type === "reference"
          && (typeof list.filter.includes === "object" || filterField.collectionId === working.detail?.collectionId)
          && <label className="e-field"><span>表示中の項目で絞る</span><input type="checkbox" checked={typeof list.filter.includes === "object"}
            onChange={(event) => replaceList(index, { ...list, filter: { fieldId: list.filter!.fieldId, includes: event.target.checked ? { current: true } : "" } })} /></label>}
        {(list.excludeCurrent || working.detail && working.detail.collectionId === list.collectionId)
          && <label className="e-field"><span>表示中の項目を除く</span><input type="checkbox" checked={list.excludeCurrent === true}
            onChange={(event) => { const { excludeCurrent: _excludeCurrent, ...without } = list; replaceList(index, event.target.checked ? { ...without, excludeCurrent: true } : without); }} /></label>}
        <label className="e-field"><span>並べ替えるフィールド</span><select value={list.order?.fieldId ?? ""} onChange={(event) => {
          const { order: _order, ...without } = list;
          replaceList(index, event.target.value ? { ...without, order: { fieldId: event.target.value, direction: "desc" } } : without);
        }}><option value="">CMS 公開版の順序</option>{sortFields.map(({ fieldId, label }) => <option key={fieldId} value={fieldId}>{label}</option>)}</select></label>
        {list.order && <label className="e-field"><span>並び順</span><select value={list.order.direction} onChange={(event) => replaceList(index, { ...list, order: { fieldId: list.order!.fieldId, direction: event.target.value === "asc" ? "asc" : "desc" } })}><option value="desc">降順</option><option value="asc">昇順</option></select></label>}
        {collection && <FieldMappings collection={collection} nodes={elementOptions(listTargets(list.templateNodeId))} selectedNode={scope.id}
          value={list.fields} change={(fields) => replaceList(index, { ...list, fields })} />}
        <button type="button" onClick={() => setWorking({ ...working, lists: working.lists.filter((_, offset) => offset !== index) })}>リストの結び付けを解除</button>
      </div>;
    })}
    {scope.type === "detail" && !working.detail && capableDetailCollections[0] && path && path !== "/" && <button type="button" onClick={() => withDetail(capableDetailCollections[0]!)}>CMS 詳細ページにする</button>}
    {scope.type === "detail" && working.detail && <>
      {path && <p className="e-help">公開 URL は {working.detail.basePath ?? path}/スラッグ です。</p>}
      <label className="e-field"><span>コレクション</span><select value={working.detail.collectionId} onChange={(event) => {
        const next = capableDetailCollections.find(({ id }) => id === event.target.value);
        if (next) withDetail(next);
      }}>{!detailCollection && <option value={working.detail.collectionId}>{working.detail.collectionId}</option>}{capableDetailCollections.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select></label>
      {detailCollection && <DetailFilter collection={detailCollection} detail={working.detail} change={(detail) => setWorking({ ...working, detail })} />}
      {detailCollection && <DetailSeo collection={detailCollection} detail={working.detail} change={(detail) => setWorking({ ...working, detail })} />}
      {detailCollection && <CmsMapFields map={working.detail.map} collection={detailCollection} label="この項目の地図を置く"
        frames={cmsMapFrames(entries.filter((entry) => !repeated.has(entry) && !listControls().has((entry.node as { id: string }).id)))}
        change={(map) => {
          const { map: _map, ...without } = working.detail!;
          setWorking({ ...working, detail: map ? { ...without, map: { frameNodeId: map.frameNodeId, fieldId: map.fieldId } } : without });
        }} />}
      {detailCollection && <FieldMappings collection={detailCollection} nodes={elementOptions(entries.filter((entry) => !repeated.has(entry)))} selectedNode={undefined}
        value={working.detail.fields} change={(fields) => setWorking({ ...working, detail: { ...working.detail!, fields } })} />}
      <button type="button" onClick={() => { const { detail: _detail, ...without } = working; setWorking(without); }}>詳細ページの結び付けを解除</button>
    </>}
    {items.length > 0 && <><label className="e-field"><span>プレビューする CMS 項目</span><select value={itemKey} onChange={(event) => setItemKey(event.target.value)}><option value="">項目を選択</option>
      {items.map((item) => <option key={item.collectionId + "/" + item.itemId} value={item.collectionId + "/" + item.itemId}>{item.label}</option>)}</select></label>
      <button type="button" disabled={!selectedItem} onClick={() => void preview()}>実データでプレビュー</button></>}
    {(scope.type === "list" || working.detail || saved?.detail) && <button type="button" onClick={applyBindings}>結び付けを適用</button>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}

function FieldMappings({ collection, nodes, selectedNode, value, change }: {
  collection: CmsCollection; nodes: readonly { id: string; label: string }[]; selectedNode: string | undefined;
  value: readonly CmsPageFieldBinding[]; change(value: readonly CmsPageFieldBinding[]): void;
}) {
  const replace = (index: number, entry: CmsPageFieldBinding) => change(value.map((current, i) => i === index ? entry : current));
  return <div>
    {value.map((entry, index) => {
      const fields = collection.fields.filter((field) => cmsPageFieldMatches(field, entry));
      return <fieldset key={index}>
        <legend>値の結び付け {index + 1}</legend>
        <label className="e-field"><span>要素</span><select value={entry.nodeId} onChange={(event) => replace(index, { ...entry, nodeId: event.target.value })}>
          {!nodes.some(({ id }) => id === entry.nodeId) && <option value={entry.nodeId}>{entry.nodeId}（要素なし）</option>}
          {nodes.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label className="e-field"><span>値の種類</span><select value={entry.target} onChange={(event) => {
          const target = event.target.value as CmsPageFieldBinding["target"];
          const base = { nodeId: entry.nodeId, fieldId: entry.fieldId, ...(entry.hideWhenEmpty === undefined ? {} : { hideWhenEmpty: entry.hideWhenEmpty }) };
          const next: CmsPageFieldBinding = target === "attribute" ? { ...base, target, attribute: "title" } : target === "detail-link" ? { ...base, target, path: "" } : { ...base, target };
          replace(index, { ...next, fieldId: collection.fields.find((field) => cmsPageFieldMatches(field, next))?.fieldId ?? "" });
        }}>{Object.entries(mappingLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        {entry.target === "attribute" && <label className="e-field"><span>属性</span><select value={entry.attribute} onChange={(event) => {
          const next = { ...entry, attribute: event.target.value as typeof entry.attribute };
          replace(index, { ...next, fieldId: collection.fields.find((field) => cmsPageFieldMatches(field, next))?.fieldId ?? "" });
        }}>{cmsBindingAttributes.map((attribute) => <option key={attribute}>{attribute}</option>)}</select></label>}
        {entry.target === "detail-link" && <label className="e-field"><span>詳細ページのパス</span><input value={entry.path} placeholder="/articles" onChange={(event) => replace(index, { ...entry, path: event.target.value })} /></label>}
        <label className="e-field"><span>フィールド</span><select value={entry.fieldId} onChange={(event) => {
          const { format: _format, ...rest } = entry;
          replace(index, collection.fields.find(({ fieldId }) => fieldId === event.target.value)?.type === "datetime" ? { ...entry, fieldId: event.target.value } : { ...rest, fieldId: event.target.value } as CmsPageFieldBinding);
        }}>
          {!fields.some(({ fieldId }) => fieldId === entry.fieldId) && <option value={entry.fieldId}>フィールドを選択</option>}
          {fields.map(({ fieldId, label }) => <option key={fieldId} value={fieldId}>{label}</option>)}
        </select></label>
        {entry.target === "text" && collection.fields.find(({ fieldId }) => fieldId === entry.fieldId)?.type === "datetime" && <>
          <label className="e-field"><span>日時の表示形式</span><select value={entry.format?.pattern ?? ""} onChange={(event) => {
            const { format: _format, ...rest } = entry;
            replace(index, event.target.value ? { ...rest, format: { pattern: event.target.value as CmsDatePattern, timeZone: entry.format?.timeZone ?? "Asia/Tokyo" } } as CmsPageFieldBinding : rest as CmsPageFieldBinding);
          }}><option value="">元の文字列</option>{cmsDatePatterns.map((pattern) => <option key={pattern} value={pattern}>{pattern}</option>)}</select></label>
          {entry.format && <label className="e-field"><span>タイムゾーン</span><input value={entry.format.timeZone ?? ""} placeholder="Asia/Tokyo" onChange={(event) => replace(index, { ...entry, format: { pattern: entry.format!.pattern, ...(event.target.value ? { timeZone: event.target.value } : {}) } })} /></label>}
        </>}
        <label className="e-field"><input type="checkbox" checked={entry.hideWhenEmpty !== undefined} onChange={(event) => {
          const { hideWhenEmpty: _hide, ...rest } = entry;
          replace(index, event.target.checked ? { ...rest, hideWhenEmpty: true } as CmsPageFieldBinding : rest as CmsPageFieldBinding);
        }} /> <span>値が空なら出さない{typeof entry.hideWhenEmpty === "string" ? "（祖先 " + entry.hideWhenEmpty + " ごと）" : ""}</span></label>
        <button type="button" onClick={() => change(value.filter((_, i) => i !== index))}>この結び付けを解除</button>
      </fieldset>;
    })}
    <button type="button" disabled={!nodes.length || value.length >= 80} onClick={() => {
      const node = nodes.find(({ id }) => id === selectedNode) ?? nodes[0];
      if (node) change([...value, { nodeId: node.id, fieldId: collection.titleField, target: "text" }]);
    }}>フィールドを結び付ける</button>
  </div>;
}

type Detail = NonNullable<CmsPageBindingsDocument["detail"]>;
/** 詳細ページを出す項目の絞り込み。項目の複数選択・参照の欄が、値を含む（含まない）項目だけページを出す。 */
function DetailFilter({ collection, detail, change }: { collection: CmsCollection; detail: Detail; change: (detail: Detail) => void }) {
  const fields = collection.fields.filter((field) => field.type === "select" && field.multiple);
  const field = fields.find(({ fieldId }) => fieldId === detail.filter?.fieldId), filter = detail.filter;
  const mode = filter && "excludes" in filter ? "excludes" : "includes", value = filter ? ("excludes" in filter ? filter.excludes : filter.includes) : "";
  const set = (fieldId: string, nextMode: "includes" | "excludes", nextValue: string) => {
    const { filter: _filter, ...without } = detail;
    change(fieldId ? { ...without, filter: nextMode === "excludes" ? { fieldId, excludes: nextValue } : { fieldId, includes: nextValue } } : without);
  };
  if (!fields.length && !filter) return null;
  return <>
    <label className="e-field"><span>ページを出す項目の絞り込み</span><select value={filter?.fieldId ?? ""} onChange={(event) => set(event.target.value, mode, "")}>
      <option value="">すべての項目</option>{fields.map(({ fieldId, label }) => <option key={fieldId} value={fieldId}>{label}</option>)}</select></label>
    {filter && <label className="e-field"><span>条件</span><select value={mode} onChange={(event) => set(filter.fieldId, event.target.value === "excludes" ? "excludes" : "includes", value)}>
      <option value="includes">値を含む項目だけ</option><option value="excludes">値を含まない項目だけ</option></select></label>}
    {filter && <label className="e-field"><span>値</span>{field?.type === "select"
      ? <select value={value} onChange={(event) => set(filter.fieldId, mode, event.target.value)}><option value="">選択</option>{field.options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select>
      : <input value={value} onChange={(event) => set(filter.fieldId, mode, event.target.value)} />}</label>}
  </>;
}
/** 検索結果の題と説明。項目の欄の値を、書式（`{value}` を1つ含む）に差し込む。書式が空なら値そのまま。 */
function DetailSeo({ collection, detail, change }: { collection: CmsCollection; detail: Detail; change: (detail: Detail) => void }) {
  const textFields = collection.fields.filter(({ type }) => ["text", "longText", "slug"].includes(type));
  const seo = detail.seo ?? {};
  const update = (next: NonNullable<Detail["seo"]>) => {
    const { seo: _seo, ...without } = detail;
    change(Object.keys(next).length ? { ...without, seo: next } : without);
  };
  const setFirst = (key: "title" | "description", fieldId: string) => {
    const { [key]: current, [key === "title" ? "titleFormat" : "descriptionFormat"]: format, ...rest } = seo as Record<string, unknown>;
    const others = ((current as string[] | undefined) ?? []).slice(1).filter((id) => id !== fieldId);
    // 題の欄を外すときは、予備の欄に付ける titleSuffix も外す（欄の無い指定は保存できない）。
    if (!fieldId && key === "title") delete rest.titleSuffix;
    update((fieldId ? { ...rest, [key]: [fieldId, ...others], ...(format === undefined ? {} : { [key === "title" ? "titleFormat" : "descriptionFormat"]: format }) } : rest) as NonNullable<Detail["seo"]>);
  };
  const setFormat = (key: "titleFormat" | "descriptionFormat", value: string) => {
    const { [key]: _format, ...rest } = seo;
    update(value ? { ...rest, [key]: value } : rest);
  };
  return <>
    <label className="e-field"><span>検索結果の題に使う欄</span><select value={seo.title?.[0] ?? ""} onChange={(event) => setFirst("title", event.target.value)}>
      <option value="">ページの題</option>{textFields.map(({ fieldId, label }) => <option key={fieldId} value={fieldId}>{label}</option>)}</select></label>
    {seo.title && <label className="e-field"><span>題の書式（{"{value}"} に欄の値）</span><input value={seo.titleFormat ?? ""} placeholder="{value}" onChange={(event) => setFormat("titleFormat", event.target.value)} /></label>}
    <label className="e-field"><span>検索結果の説明に使う欄</span><select value={seo.description?.[0] ?? ""} onChange={(event) => setFirst("description", event.target.value)}>
      <option value="">本文の冒頭</option>{textFields.map(({ fieldId, label }) => <option key={fieldId} value={fieldId}>{label}</option>)}</select></label>
    {seo.description && <label className="e-field"><span>説明の書式（{"{value}"} に欄の値）</span><input value={seo.descriptionFormat ?? ""} placeholder="{value}" onChange={(event) => setFormat("descriptionFormat", event.target.value)} /></label>}
  </>;
}
