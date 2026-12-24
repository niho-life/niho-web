/**
 * Studio 内サイトの CMS（#678）。一覧と項目の画面は鎌倉と同じコレクション画面（CollectionWorkspace）で、
 * STUDIO と同じく表の一覧・上部の公開・自動保存・「…」の操作にする。項目の「英語」は訳文の画面を同じ項目の中に出す。
 * 定義（コレクションとフィールド）とごみ箱は、一覧の「⚙ 設定」から開く小さな画面にまとめる。予約公開は無い（owner の決定）。
 */
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import { cmsLocalizationItemKey, type CmsCollection, type CmsDiscovery, type CmsProblem, type CmsReleaseSnapshot, type CmsSchema } from "../src/cms-v2.js";
import { CollectionWorkspace } from "../src/collection-workspace.js";
import type { CollectionFieldType } from "../src/collection-model.js";
import { starterCollection } from "./managed-cms-model.js";
import { createManagedAssetLibrary } from "./managed-asset-library.js";
import { ManagedAssetPicker } from "./managed-asset-picker.js";
import type { LibraryAsset } from "../src/assets.js";
import { createManagedCmsAdapter } from "./managed-cms-adapter.js";
import { createStudioRichText } from "./rich-text-editor.js";
import { useManagedLivePreviewUrl } from "./managed-live-preview-ui.js";
import type { ProjectCmsRoute } from "./project-routes.mjs";

const ManagedCmsTranslation = lazy(() => import("./managed-cms-localization-workspace.js").then((module) => ({ default: module.ManagedCmsTranslation })));

export type ManagedCmsWorkspaceProps = { readonly projectId: string; readonly siteId: string; readonly origin: string | null;
  readonly route?: ProjectCmsRoute; readonly initialLanguage?: "target" };
type ItemSummary = { id: string; title: string; revision: string; removedAt: string | null; status: string };
type List = { items: ItemSummary[]; nextCursor: string | null };
type Current = { snapshot: CmsReleaseSnapshot | null; locale: string; routeTableRevision: string; collectionRoot: string;
  /** collection ごとの詳細テンプレートの基準パス（項目のページは `基準パス/slug`）。 */
  templatePaths?: Readonly<Record<string, readonly string[]>> };
type Confirmation = { operationId: string; confirmationToken: string };
type SchemaPlan = Confirmation & { candidate: { schema: CmsSchema; changes: { collectionId: string; fieldId: string; kind: "add" | "rename" | "convert" | "remove" }[]; items: unknown[]; removedItems: unknown[] } };
type Settings = { schema: CmsSchema; current: Current; owner: boolean };

class RequestFailed extends Error {
  constructor(readonly status: number, readonly explanation: string | null, readonly problems: CmsProblem[] = []) { super("CMS request failed"); }
}
function failureMessage(error: unknown) {
  if (!(error instanceof RequestFailed)) return "CMS を読み込めませんでした。時間をおいて再度お試しください。";
  if (error.explanation) return error.explanation;
  if (error.status === 401) return "セッションが切れました。ページを読み込み直してください。";
  if (error.status === 403) return "この操作を行う権限がありません。";
  if (error.status === 409) return "編集中に内容が更新されました。画面を読み込み直して、操作をやり直してください。";
  return "操作が完了しませんでした。内容を確認して再度お試しください。";
}

const CMS_FIELD_TYPES: readonly CollectionFieldType[] = ["text", "longText", "richText", "number", "boolean", "location", "url", "image", "select", "reference", "tags", "datetime", "slug", "gallery"];
const CMS_FIELD_LABELS: Readonly<Record<CollectionFieldType, string>> = {
  text: "短いテキスト", longText: "複数行テキスト", richText: "リッチテキスト", url: "URL", image: "画像", select: "選択肢",
  reference: "別コレクションの項目", tags: "タグ", datetime: "日時", slug: "スラッグ", gallery: "画像ギャラリー",
  number: "数値", boolean: "はい/いいえ", location: "位置（緯度・経度）"
};
/** 版（schemaRevision）を除いて定義が同じか。一覧の更新で版だけ進んだ下書きを「変更あり」にしない。 */
const sameDefinition = (a: CmsSchema, b: CmsSchema) => JSON.stringify({ ...a, schemaRevision: "" }) === JSON.stringify({ ...b, schemaRevision: "" });
/** 保存で値が消える・変わるフィールドの名前。保存ボタンの近くに出す（確認の段階は足さない。#528）。 */
function definitionImpact(before: CmsSchema, after: CmsSchema) {
  const removed: string[] = [], converted: string[] = [];
  for (const collection of before.collections) {
    const next = after.collections.find(({ id }) => id === collection.id);
    if (!next) { removed.push(`コレクション「${collection.label}」`); continue; }
    for (const field of collection.fields) {
      const kept = next.fields.find(({ fieldId }) => fieldId === field.fieldId);
      if (!kept) removed.push(`「${field.label}」`);
      else if (kept.type !== field.type) converted.push(`「${kept.label}」`);
    }
  }
  return { removed, converted };
}

export function ManagedCmsWorkspace({ projectId, siteId, origin, route, initialLanguage }: ManagedCmsWorkspaceProps) {
  const assets = useMemo(() => createManagedAssetLibrary(siteId), [siteId]);
  const livePreviewUrl = useManagedLivePreviewUrl(siteId);
  // 画像の欄の「画像を選ぶ」で開く素材の画面。選ぶか閉じるまで adapter.chooseAsset を待たせる。
  const [picker, setPicker] = useState<{ readonly resolve: (asset: LibraryAsset | null) => void } | null>(null);
  const chooseAsset = useRef((signal: AbortSignal) => new Promise<LibraryAsset | null>((resolve) => {
    const finish = (asset: LibraryAsset | null) => { signal.removeEventListener("abort", cancel); setPicker(null); resolve(asset); };
    const cancel = () => finish(null);
    if (signal.aborted) { resolve(null); return; }
    signal.addEventListener("abort", cancel, { once: true });
    setPicker({ resolve: finish });
  }));
  const adapter = useMemo(() => createManagedCmsAdapter({ projectId, siteId, publicOrigin: origin, livePreviewUrl,
    livePreviewSettingsHref: `/projects/${encodeURIComponent(projectId)}/sites/${encodeURIComponent(siteId)}`,
    assets, chooseAsset: (signal) => chooseAsset.current(signal) }),
    [projectId, siteId, origin, livePreviewUrl, assets]);
  const renderRichText = useMemo(() => createStudioRichText(), []);
  // 定義を保存したり、ごみ箱から戻したりしたら、コレクション画面を作り直して読み直す。
  const [epoch, setEpoch] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** 今開いている一覧・項目。設定はこのコレクションで開き、作り直した後もここへ戻る。 */
  const [place, setPlace] = useState<ProjectCmsRoute | null>(route ?? null);
  const cmsPath = `/projects/${encodeURIComponent(projectId)}/sites/${encodeURIComponent(siteId)}/cms`;
  return <section className="studio-site-cms" aria-label="CMS">
    <CollectionWorkspace key={epoch} adapter={adapter} renderRichText={renderRichText} removeBehavior={{ toTrash: true, redirects: false }}
      {...(place ? { initialCollectionId: place.collectionId } : {})} {...(place?.itemId ? { initialItemId: place.itemId } : {})} onNavigate={setPlace}
      listActions={<button type="button" className="cw-button" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}><span aria-hidden="true">⚙</span>設定</button>}
      itemLanguages={{ source: "日本語", target: "英語", targetHref: () => cmsPath,
        ...(initialLanguage ? { initialLanguage } : {}),
        renderTarget: ({ collectionId, itemId, onBack, registerBack, onPublished }) => <Suspense fallback={<p role="status">英語の訳文を読み込んでいます…</p>}>
          <ManagedCmsTranslation projectId={projectId} siteId={siteId} itemKey={cmsLocalizationItemKey(collectionId, itemId)} onBack={onBack} registerBack={registerBack} onPublished={onPublished} />
        </Suspense> }} />
    {settingsOpen && <ManagedCmsSettings projectId={projectId} siteId={siteId} collectionId={place?.collectionId ?? null} onClose={() => setSettingsOpen(false)} onChanged={() => setEpoch((value) => value + 1)} />}
    {picker && <ManagedAssetPicker assets={assets} siteId={siteId} onPick={(asset) => picker.resolve(asset)} onClose={() => picker.resolve(null)} />}
  </section>;
}

/** 「⚙ 設定」: コレクションの定義（オーナー）とごみ箱。毎回の記事の作業の上には置かない（#678）。 */
function ManagedCmsSettings({ projectId, siteId, collectionId, onClose, onChanged }: { readonly projectId: string; readonly siteId: string;
  /** 最初に選ぶコレクション。無い・見つからないときは先頭。 */ readonly collectionId: string | null; readonly onClose: () => void; readonly onChanged: () => void }) {
  const base = `/api/projects/${projectId}/sites/${siteId}/cms/v2`;
  const baseId = useId();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tab, setTab] = useState<"definition" | "trash">("definition");
  const [newCollection, setNewCollection] = useState({ label: "", slug: "" });
  const [schemaDraft, setSchemaDraft] = useState<CmsSchema | null>(null);
  /** 下書きの元にした定義。保存の基準版にし、読み直しで settings が進んでも、編集中の下書きの基準は動かさない。 */
  const [schemaBase, setSchemaBase] = useState<CmsSchema | null>(null);
  const [schemaCollectionId, setSchemaCollectionId] = useState("");
  const [schemaProblems, setSchemaProblems] = useState<CmsProblem[]>([]);
  const [schemaReplacements, setSchemaReplacements] = useState<Record<string, string>>({});
  const [schemaReplacementProblems, setSchemaReplacementProblems] = useState<Record<string, CmsProblem>>({});
  const [trashCollectionId, setTrashCollectionId] = useState("");
  const [trash, setTrash] = useState<List>({ items: [], nextCursor: null });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const dialog = useRef<HTMLDivElement>(null);
  const pendingKeys = useRef(new Map<string, string>());
  const pendingPlans = useRef(new Map<string, Confirmation>());
  const editableSchema = schemaDraft ?? settings?.schema ?? null;
  const editableCollection = editableSchema?.collections.find(({ id }) => id === schemaCollectionId) ?? editableSchema?.collections[0];
  // 詳細テンプレートのある collection の項目の URL は、テンプレートのページで決まる（汎用の「一覧の URL」は公開されない）。
  const templatePaths = (editableCollection && settings?.current.templatePaths?.[editableCollection.id]) || [];
  const schemaChanged = !!schemaBase && !!schemaDraft && !sameDefinition(schemaDraft, schemaBase);
  const impact = schemaBase && schemaDraft ? definitionImpact(schemaBase, schemaDraft) : { removed: [], converted: [] };
  /** 「保存できない理由」で項目の名前を出す（読めたものだけ。ごみ箱の一覧を使う）。 */
  const list = trash;

  async function call<T>(operation: string, input?: Record<string, unknown>, keyed = false, signal?: AbortSignal): Promise<T> {
    const signature = JSON.stringify([operation, input]);
    const operationId = keyed ? pendingKeys.current.get(signature) ?? crypto.randomUUID() : null;
    if (operationId) pendingKeys.current.set(signature, operationId);
    const response = await fetch(`${base}/${operation}`, input === undefined ? { signal: signal ?? null, cache: "no-store" } : {
      method: "POST", cache: "no-store", signal: signal ?? null,
      headers: { "Content-Type": "application/json", ...(operationId ? { "X-Studio-Operation-Key": operationId } : {}) },
      body: JSON.stringify({ siteId, ...input })
    });
    const result = await response.json().catch(() => null);
    if (response.status < 500 && result !== null) pendingKeys.current.delete(signature);
    if (!response.ok) throw new RequestFailed(response.status, result?.problems?.[0]?.message ?? null, Array.isArray(result?.problems) ? result.problems : []);
    if (result === null) throw new RequestFailed(503, null);
    return result as T;
  }

  async function applyPlan<T>(signature: string, operation: string, prepare: () => Promise<Confirmation>) {
    const plan = pendingPlans.current.get(signature) ?? await prepare();
    pendingPlans.current.set(signature, plan);
    try {
      const result = await call<T>(operation, { operationId: plan.operationId, confirmationToken: plan.confirmationToken });
      pendingPlans.current.delete(signature);
      return { plan, result };
    } catch (error) {
      if (error instanceof RequestFailed && error.status < 500) pendingPlans.current.delete(signature);
      throw error;
    }
  }

  async function loadSettings(signal?: AbortSignal) {
    const [discovery, schema, current] = await Promise.all([
      call<CmsDiscovery>("discover", undefined, undefined, signal), call<CmsSchema>("cms.schema.read", {}, undefined, signal),
      call<Current>("cms.release.current", {}, undefined, signal)
    ]);
    const next = { schema, current, owner: discovery.contractVersion === 2 && discovery.operations.includes("cms.schema.apply") };
    if (!signal?.aborted) setSettings(next);
    return next;
  }

  async function loadTrash(id: string, cursor?: string, signal?: AbortSignal) {
    if (!id) { setTrash({ items: [], nextCursor: null }); return; }
    const result = await call<List>("cms.items.list", { collectionId: id, deleted: true, ...(cursor ? { cursor } : {}) }, undefined, signal);
    if (!signal?.aborted) setTrash((previous) => ({ items: cursor ? [...previous.items, ...result.items] : result.items, nextCursor: result.nextCursor }));
  }
  async function restore(summary: ItemSummary) {
    if (!settings) return;
    await call("cms.items.restore", { collectionId: trashCollectionId, itemId: summary.id, expectedRevision: summary.revision, locale: settings.current.locale,
      contractVersion: 2, expectedSchemaRevision: settings.schema.schemaRevision }, true);
    await loadTrash(trashCollectionId);
    setFeedback(`「${summary.title || "無題"}」を下書きに戻しました。`);
    onChanged();
  }

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setBusy(true);
      try {
        const next = await loadSettings(controller.signal);
        if (controller.signal.aborted) return;
        const first = (next.schema.collections.find(({ id }) => id === collectionId) ?? next.schema.collections[0])?.id ?? "";
        setSchemaDraft(next.schema); setSchemaBase(next.schema); setSchemaCollectionId(first); setTrashCollectionId(first);
        if (!next.owner) setTab("trash");
        await loadTrash(first, undefined, controller.signal);
      } catch (error) { if (!controller.signal.aborted) setFeedback(failureMessage(error)); }
      finally { if (!controller.signal.aborted) setBusy(false); }
    })();
    dialog.current?.focus();
    return () => controller.abort();
  }, [base]);

  function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFeedback("");
    void action().catch((error) => setFeedback(failureMessage(error))).finally(() => setBusy(false));
  }
  function updateSchemaDraft(update: (schema: CmsSchema) => CmsSchema) {
    if (!settings) return;
    const next = update(schemaDraft ?? settings.schema);
    setSchemaDraft(next);
  }
  function prepareNewCollection() {
    if (!settings || !newCollection.label.trim() || !/^[a-z0-9]+(-[a-z0-9]+)*$/u.test(newCollection.slug)) return;
    const definition = starterCollection(newCollection.slug, newCollection.label, `/cms/${newCollection.slug}/`);
    updateSchemaDraft((schema) => ({ ...schema, collections: [...schema.collections, definition] }));
    setSchemaCollectionId(definition.id);
    setNewCollection({ label: "", slug: "" });
  }
  function schemaReplacementInput(schema: CmsSchema) {
    const groups = new Map<string, { collectionId: string; itemId: string; locale: string; values: Record<string, unknown> }>();
    for (const [replacementKey, problem] of Object.entries(schemaReplacementProblems)) {
      if ((problem.code !== "conversion" && problem.code !== "value") || !problem.collectionId || !problem.itemId || !problem.locale || !problem.fieldId) continue;
      const key = `${problem.locale}/${problem.collectionId}/${problem.itemId}`;
      const raw = schemaReplacements[replacementKey];
      if (raw === undefined) continue;
      const field = schema.collections.find(({ id }) => id === problem.collectionId)?.fields.find(({ fieldId }) => fieldId === problem.fieldId);
      if (!field) continue;
      let value: unknown = raw;
      if (["image", "gallery", "select", "reference", "tags", "number", "boolean", "location"].includes(field.type)) {
        try { value = JSON.parse(raw); }
        catch { throw new RequestFailed(400, `${field.label}: 画像・選択肢・参照・タグ・数値・はい/いいえ・位置の値は有効なJSONで入力してください。`); }
      }
      const group = groups.get(key) ?? { collectionId: problem.collectionId, itemId: problem.itemId, locale: problem.locale, values: {} };
      group.values[problem.fieldId] = value; groups.set(key, group);
    }
    return [...groups.values()];
  }
  /** 定義の保存。サーバーが全項目を新しい定義へ移せるかを確かめ、問題が無ければそのまま反映する。 */
  async function saveSchema() {
    if (!settings) return;
    const candidate = schemaDraft ?? settings.schema, baseSchema = schemaBase ?? settings.schema;
    if (sameDefinition(candidate, baseSchema)) { setFeedback("定義に変更はありません。"); return; }
    const replacements = schemaReplacementInput(candidate);
    // 適用の結果が分からなかったとき（通信の失敗・5xx）は、同じ計画を同じ operationId で送り直す。新しい計画で全項目を作り直さない。
    const signature = JSON.stringify(["cms.schema.apply", { ...candidate, schemaRevision: "" }, replacements]);
    try {
      await applyPlan(signature, "cms.schema.apply", async () => (await call<{ plan: SchemaPlan }>("cms.schema.plan", {
        expectedSchemaRevision: baseSchema.schemaRevision,
        routeTableVersions: [{ locale: settings.current.locale, revision: settings.current.routeTableRevision }],
        nextSchema: candidate, replacements
      })).plan);
    } catch (error) {
      if (error instanceof RequestFailed && error.problems.length) {
        setSchemaProblems(error.problems);
        setSchemaReplacementProblems((previous) => {
          const next = { ...previous };
          for (const problem of error.problems) {
            if (!problem.collectionId || !problem.itemId || !problem.locale || !problem.fieldId) continue;
            next[`${problem.locale}/${problem.collectionId}/${problem.itemId}/${problem.fieldId}`] = problem;
          }
          return next;
        });
        return;
      }
      throw error;
    }
    const next = await loadSettings();
    if (!next.schema.collections.some(({ id }) => id === schemaCollectionId)) setSchemaCollectionId(next.schema.collections[0]?.id ?? "");
    setSchemaDraft(next.schema); setSchemaBase(next.schema); setSchemaProblems([]); setSchemaReplacements({}); setSchemaReplacementProblems({});
    setFeedback("保存しました。");
    onChanged();
  }
  function updateField(collectionIdValue: string, fieldId: string, update: (field: CmsCollection["fields"][number]) => CmsCollection["fields"][number]) {
    updateSchemaDraft((schema) => ({ ...schema, collections: schema.collections.map((collection) => collection.id !== collectionIdValue ? collection : {
      ...collection, fields: collection.fields.map((field) => field.fieldId === fieldId ? update(field) : field)
    }) }));
  }
  function removeField(collection: CmsCollection, fieldId: string) {
    const fields = collection.fields.filter((field) => field.fieldId !== fieldId);
    if (!fields.length) return;
    const titleField = collection.titleField === fieldId ? fields.find((field) => field.type === "text")?.fieldId ?? collection.titleField : collection.titleField;
    updateSchemaDraft((schema) => ({ ...schema, collections: schema.collections.map((entry) => entry.id !== collection.id ? entry : {
      ...entry, fields, titleField,
      ...(entry.slugField === fieldId ? { slugField: null, pathPrefix: null } : {}),
      ...(entry.pathField === fieldId ? { pathField: null } : {}),
      ...(entry.imageField === fieldId ? { imageField: null } : {}),
      ...(entry.subtitleField === fieldId ? { subtitleField: null } : {})
    }) }));
  }
  function reorderField(collectionIdValue: string, fieldId: string, direction: -1 | 1) {
    updateSchemaDraft((schema) => ({ ...schema, collections: schema.collections.map((collection) => {
      if (collection.id !== collectionIdValue) return collection;
      const index = collection.fields.findIndex((field) => field.fieldId === fieldId), target = index + direction;
      if (index < 0 || target < 0 || target >= collection.fields.length) return collection;
      const fields = [...collection.fields]; [fields[index], fields[target]] = [fields[target]!, fields[index]!];
      return { ...collection, fields };
    }) }));
  }
  function addField(collection: CmsCollection) {
    const existing = new Set([
      ...collection.fields.map(({ fieldId }) => fieldId),
      ...(settings?.schema.retiredFields ?? []).filter(({ collectionId }) => collectionId === collection.id).map(({ fieldId }) => fieldId)
    ]);
    let index = collection.fields.length + 1, fieldId = `field_${index}`;
    while (existing.has(fieldId)) fieldId = `field_${++index}`;
    const field: CmsCollection["fields"][number] = { fieldId, key: fieldId, label: "新しい項目", type: "text", placement: "main" };
    updateSchemaDraft((schema) => ({ ...schema, collections: schema.collections.map((entry) => entry.id === collection.id ? { ...entry, fields: [...entry.fields, field] } : entry) }));
  }
  function changeFieldType(collection: CmsCollection, fieldId: string, type: string) {
    const existing = collection.fields.find((field) => field.fieldId === fieldId);
    if (!existing) return;
    const base = { fieldId, key: existing.key, label: existing.label, placement: existing.placement,
      ...(existing.required === undefined ? {} : { required: existing.required }), ...(existing.hint ? { hint: existing.hint } : {}) };
    const targetCollection = schemaDraft?.collections[0]?.id ?? settings?.schema.collections[0]?.id ?? collection.id;
    const next = type === "text" ? { ...base, type: "text" as const }
      : type === "longText" ? { ...base, type: "longText" as const, rows: 6 }
      : type === "richText" ? { ...base, type: "richText" as const }
      : type === "url" ? { ...base, type: "url" as const }
      : type === "image" ? { ...base, type: "image" as const }
      : type === "select" ? { ...base, type: "select" as const, multiple: false, options: [{ id: "option_1", label: "選択肢 1" }] }
      : type === "reference" ? { ...base, type: "reference" as const, multiple: false, collectionId: targetCollection }
      : type === "tags" ? { ...base, type: "tags" as const }
      : type === "datetime" ? { ...base, type: "datetime" as const }
      : type === "slug" ? { ...base, type: "slug" as const }
      : type === "gallery" ? { ...base, type: "gallery" as const, captionLabel: "説明" }
      : type === "number" ? { ...base, type: "number" as const }
      : type === "location" ? { ...base, type: "location" as const, precision: "exact" as const }
      : type === "boolean" ? { fieldId: base.fieldId, key: base.key, label: base.label, placement: base.placement, ...(base.hint ? { hint: base.hint } : {}), type: "boolean" as const }
      : existing;
    updateField(collection.id, fieldId, () => next);
  }

  // 保存していない定義の変更があるときは、閉じる前に確かめる（背景・Esc・× のどれでも）。
  const close = () => {
    if (busy) return;
    if (schemaChanged && !window.confirm("保存していないコレクションの変更があります。閉じると変更は消えます。閉じますか？")) return;
    onClose();
  };
  return <div className="studio-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div ref={dialog} className="studio-dialog studio-native-cms-settings" role="dialog" aria-modal="true" aria-labelledby={`${baseId}-settings-title`} tabIndex={-1}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); close(); } }}>
      <header className="studio-native-cms-settings-head">
        <h2 id={`${baseId}-settings-title`}>設定</h2>
        <button type="button" aria-label="閉じる" onClick={close} disabled={busy}>×</button>
      </header>
      {settings && <div className="studio-native-cms-tabs" role="tablist" aria-label="設定の種類">
        {settings.owner && <button type="button" role="tab" aria-selected={tab === "definition"} onClick={() => setTab("definition")}>コレクション</button>}
        <button type="button" role="tab" aria-selected={tab === "trash"} onClick={() => setTab("trash")}>ごみ箱</button>
      </div>}
      {!settings ? <p role="status">{busy ? "読み込んでいます…" : feedback}</p> : tab === "trash" ? <div className="studio-native-cms-trash">
        {settings.schema.collections.length > 1 && <label>コレクション <select value={trashCollectionId} disabled={busy}
          onChange={(event) => { const id = event.target.value; setTrashCollectionId(id); run(() => loadTrash(id)); }}>
          {settings.schema.collections.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select></label>}
        {trash.items.length === 0 ? <p>ごみ箱は空です。</p> : <ul aria-label="ごみ箱">{trash.items.map((summary) => <li key={summary.id}>
          <span>{summary.title || "無題"}</span>
          <button type="button" disabled={busy} onClick={() => run(() => restore(summary))}>下書きに戻す</button>
        </li>)}</ul>}
        {trash.nextCursor && <button type="button" disabled={busy} onClick={() => run(() => loadTrash(trashCollectionId, trash.nextCursor!))}>次の項目を表示</button>}
        {feedback && <p className="studio-native-cms-feedback" role="status">{feedback}</p>}
      </div> : <>
        {editableSchema && <div className="studio-native-cms-schema">
          {editableSchema.collections.length > 1 && <label>設定するコレクション <select disabled={busy} value={editableCollection?.id ?? ""} onChange={(event) => setSchemaCollectionId(event.target.value)}>
            {editableSchema.collections.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select></label>}
          {editableCollection && <>
            <fieldset disabled={busy}>
              <legend>コレクション</legend>
              <label>名前 <input value={editableCollection.label} maxLength={80} onChange={(event) => updateSchemaDraft((schema) => ({
                ...schema, collections: schema.collections.map((entry) => entry.id === editableCollection.id ? { ...entry, label: event.target.value } : entry)
              }))} /></label>
              {templatePaths.length > 0 && <div className="studio-native-cms-page-url">
                <span>項目のページの URL</span>
                <p>{templatePaths.map((path) => <code key={path}>{path === "/" ? "" : path}/〜</code>)}</p>
                <small>URL はデザインエディタのテンプレートのページで変えます。</small>
              </div>}
              <details className="studio-native-cms-more">
              <summary>そのほかの設定</summary>
              {templatePaths.length === 0 && <label>一覧の URL <input value={editableCollection.pathPrefix ?? ""} placeholder="/cms/posts/" onChange={(event) => updateSchemaDraft((schema) => ({
                ...schema, collections: schema.collections.map((entry) => entry.id === editableCollection.id ? { ...entry, pathPrefix: event.target.value || null } : entry)
              }))} /></label>}
              <label>一覧の並び順 <select value={editableCollection.ordering} onChange={(event) => updateSchemaDraft((schema) => ({
                ...schema, collections: schema.collections.map((entry) => entry.id === editableCollection.id ? { ...entry, ordering: event.target.value as "publishedAt" | "manual" } : entry)
              }))}><option value="publishedAt">公開日時</option><option value="manual">手動</option></select></label>
              <label>タイトルに使う欄 <select value={editableCollection.titleField} onChange={(event) => updateSchemaDraft((schema) => ({
                ...schema, collections: schema.collections.map((entry) => entry.id === editableCollection.id ? { ...entry, titleField: event.target.value } : entry)
              }))}>{editableCollection.fields.filter(({ type }) => type === "text").map(({ fieldId, label }) => <option key={fieldId} value={fieldId}>{label}</option>)}</select></label>
              <label>項目の URL に使う欄 <select value={editableCollection.slugField ?? ""} onChange={(event) => updateSchemaDraft((schema) => ({
                ...schema, collections: schema.collections.map((entry) => entry.id === editableCollection.id ? { ...entry,
                  slugField: event.target.value || null, pathPrefix: event.target.value ? entry.pathPrefix : null } : entry)
              }))}><option value="">使わない</option>{editableCollection.fields.filter(({ type }) => type === "slug").map(({ fieldId, label }) => <option key={fieldId} value={fieldId}>{label}</option>)}</select></label>
              <label>一覧の説明に使う欄 <select value={editableCollection.subtitleField ?? ""} onChange={(event) => updateSchemaDraft((schema) => ({
                ...schema, collections: schema.collections.map((entry) => entry.id === editableCollection.id ? { ...entry, subtitleField: event.target.value || null } : entry)
              }))}><option value="">使わない</option>{editableCollection.fields.map(({ fieldId, label }) => <option key={fieldId} value={fieldId}>{label}</option>)}</select></label>
              </details>
            </fieldset>
            <h3>フィールド</h3>
            <ol aria-label="フィールド定義">
              {editableCollection.fields.map((field, index) => <li key={field.fieldId}>
                <fieldset disabled={busy} className="studio-native-cms-field-row">
                  <legend className="studio-sr">{field.label || "名前のないフィールド"}</legend>
                  <input aria-label="名前" value={field.label} maxLength={80} onChange={(event) => updateField(editableCollection.id, field.fieldId, (current) => ({ ...current, label: event.target.value }))} />
                  <select aria-label="種類" value={field.type} onChange={(event) => changeFieldType(editableCollection, field.fieldId, event.target.value)}>
                    {CMS_FIELD_TYPES.map((type) => <option key={type} value={type}>{CMS_FIELD_LABELS[type]}</option>)}
                  </select>
                  {field.type === "boolean"
                    // はい/いいえは必須にできない。ほかの行と列をそろえるため、場所だけ残す。
                    ? <label className="studio-native-cms-required studio-native-cms-no-required"><input type="checkbox" disabled tabIndex={-1} /> 必須</label>
                    : field.placement === "hidden"
                    ? <span className="studio-native-cms-hidden-mark" title="項目の画面に出さない欄です（値は保ちます）">非表示</span>
                    : <label className="studio-native-cms-required"><input type="checkbox" checked={field.required ?? false} onChange={(event) => updateField(editableCollection.id, field.fieldId, (current) => ({ ...current, required: event.target.checked }))} /> 必須</label>}
                  <span className="studio-native-cms-row-actions">
                    <button type="button" aria-label="上へ" title="上へ" disabled={busy || index === 0} onClick={() => reorderField(editableCollection.id, field.fieldId, -1)}>↑</button>
                    <button type="button" aria-label="下へ" title="下へ" disabled={busy || index === editableCollection.fields.length - 1} onClick={() => reorderField(editableCollection.id, field.fieldId, 1)}>↓</button>
                    <button type="button" disabled={busy || editableCollection.fields.length === 1 || field.fieldId === editableCollection.titleField && !editableCollection.fields.some((candidate) => candidate.fieldId !== field.fieldId && candidate.type === "text")}
                      onClick={() => removeField(editableCollection, field.fieldId)}>削除</button>
                  </span>
                  <details className="studio-native-cms-field-more">
                    <summary>詳細</summary>
                    <label><input type="checkbox" checked={field.placement === "hidden"} disabled={field.fieldId === editableCollection.titleField}
                      onChange={(event) => updateField(editableCollection.id, field.fieldId, (current) => {
                        // 非表示の欄は必須にできない（入力できない欄で公開が止まらないように）。
                        if (!event.target.checked) return { ...current, placement: "main" };
                        const { required: _required, ...rest } = current; return { ...rest, placement: "hidden" };
                      })} /> 項目の画面に出さない（移行用の欄など。値は保ちます）</label>
                    <label>補足 <input value={field.hint ?? ""} maxLength={600} placeholder="入力欄の下に出す説明" onChange={(event) => updateField(editableCollection.id, field.fieldId, (current) => {
                      if (event.target.value) return { ...current, hint: event.target.value };
                      const { hint: _hint, ...rest } = current; return rest;
                    })} /></label>
                    <CmsSchemaFieldOptions field={field} collections={editableSchema.collections} disabled={busy}
                      update={(next) => updateField(editableCollection.id, field.fieldId, () => next)} />
                  </details>
                </fieldset>
              </li>)}
            </ol>
            <button type="button" disabled={busy || editableCollection.fields.length >= 100} onClick={() => addField(editableCollection)}>フィールドを追加</button>
          </>}
          <details>
            <summary>コレクションを追加</summary>
            <form onSubmit={(event) => { event.preventDefault(); prepareNewCollection(); }}>
              <label>コレクション名 <input value={newCollection.label} maxLength={80} required onChange={(event) => setNewCollection({ ...newCollection, label: event.target.value })} /></label>
              <label>URL に使う名前 <input value={newCollection.slug} pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={44} required placeholder="news" onChange={(event) => setNewCollection({ ...newCollection, slug: event.target.value })} /></label>
              <button disabled={busy}>追加</button>
            </form>
          </details>
          {schemaProblems.length > 0 && <section aria-label="保存できない理由">
            <h3>保存できませんでした</h3>
            <ul>{schemaProblems.map((problem, index) => {
              const field = problem.collectionId && problem.fieldId
                ? editableSchema.collections.find(({ id }) => id === problem.collectionId)?.fields.find(({ fieldId }) => fieldId === problem.fieldId) : undefined;
              const itemTitle = problem.itemId ? list.items.find(({ id }) => id === problem.itemId)?.title : undefined;
              const where = [problem.itemId ? itemTitle !== undefined ? `「${itemTitle || "無題"}」` : "ある項目" : null, field ? `「${field.label}」` : null].filter(Boolean).join("の");
              const replacementKey = `${problem.locale}/${problem.collectionId}/${problem.itemId}/${problem.fieldId}`;
              const example = !field ? "値を入力" : ["image", "gallery", "select", "reference", "tags"].includes(field.type) ? '例: ["値1", "値2"]'
                : field.type === "number" ? "例: 120" : field.type === "boolean" ? "例: true" : field.type === "location" ? '例: {"lat":35.319,"lng":139.546}' : "値を入力";
              return <li key={`${problem.code}/${problem.collectionId}/${problem.itemId}/${problem.fieldId}/${index}`}>
                {where && <strong>{where}: </strong>}{problem.message}
                {(problem.code === "conversion" || problem.code === "value") && problem.collectionId && problem.itemId && problem.locale && problem.fieldId && <label>
                  新しい値 <textarea value={schemaReplacements[replacementKey] ?? ""}
                    placeholder={example}
                    onChange={(event) => setSchemaReplacements((previous) => ({ ...previous, [replacementKey]: event.target.value }))} />
                </label>}
              </li>;
            })}</ul>
            <p>値を入れてから、もう一度「保存」を押してください。</p>
          </section>}
          {(impact.removed.length > 0 || impact.converted.length > 0) && <p className="studio-native-cms-impact" id={`${baseId}-schema-impact`}>
            {impact.removed.length > 0 && `保存すると、${impact.removed.join("・")}の値はすべての項目から消えます。`}
            {impact.converted.length > 0 && `${impact.converted.join("・")}の値は新しい種類に変換します。`}
          </p>}
          <div className="studio-site-hub-actions">
            <button type="button" disabled={busy || !schemaChanged} onClick={() => run(saveSchema)}
              aria-describedby={impact.removed.length > 0 || impact.converted.length > 0 ? `${baseId}-schema-impact` : undefined} className="studio-native-cms-primary">保存</button>
            <button type="button" disabled={busy || !schemaChanged} onClick={() => { setSchemaDraft(settings.schema); setSchemaBase(settings.schema); setSchemaProblems([]); setSchemaReplacements({}); setSchemaReplacementProblems({}); }}>変更を取り消す</button>
          </div>
          {feedback && <p className="studio-native-cms-feedback" role="status">{feedback}</p>}
        </div>}
      </>}
    </div>
  </div>;
}

function CmsSchemaFieldOptions({ field, collections, disabled, update }: {
  field: CmsCollection["fields"][number]; collections: readonly CmsCollection[]; disabled: boolean;
  update: (field: CmsCollection["fields"][number]) => void;
}) {
  if (field.type === "text" || field.type === "url") return <>
    <label>入力例 <input disabled={disabled} value={field.placeholder ?? ""} onChange={(event) => {
      if (event.target.value) update({ ...field, placeholder: event.target.value });
      else { const { placeholder: _placeholder, ...rest } = field; update(rest); }
    }} /></label>
    {field.type === "text" && <label>最大文字数 <input type="number" min="1" max="1000000" disabled={disabled} value={field.maxLength ?? ""}
      onChange={(event) => {
        if (event.target.value) update({ ...field, maxLength: Number(event.target.value) });
        else { const { maxLength: _maxLength, ...rest } = field; update(rest); }
      }} /></label>}
  </>;
  if (field.type === "longText") return <>
    <label>表示する行数 <input type="number" min="1" max="40" disabled={disabled} value={field.rows}
      onChange={(event) => update({ ...field, rows: event.target.value ? Number(event.target.value) : 1 })} /></label>
    <label>最大文字数 <input type="number" min="1" max="1000000" disabled={disabled} value={field.maxLength ?? ""}
      onChange={(event) => {
        if (event.target.value) update({ ...field, maxLength: Number(event.target.value) });
        else { const { maxLength: _maxLength, ...rest } = field; update(rest); }
      }} /></label>
  </>;
  if (field.type === "select") return <>
    <label><input type="checkbox" disabled={disabled} checked={field.multiple} onChange={(event) => update({ ...field, multiple: event.target.checked })} /> 複数選択</label>
    <div aria-label="選択肢">
      {field.options.map((option, index) => <div key={`${field.fieldId}/${index}`}>
        <label>選択肢 <input disabled={disabled} value={option.label} onChange={(event) => update({ ...field, options: field.options.map((entry, i) => i === index ? { ...entry, label: event.target.value } : entry) })} /></label>
        <button type="button" disabled={disabled || field.options.length < 2} onClick={() => update({ ...field, options: field.options.filter((_, i) => i !== index) })}>選択肢を削除</button>
      </div>)}
    </div>
    <button type="button" disabled={disabled || field.options.length >= 200} onClick={() => {
      // 選択肢の ID は保存の識別子なので、画面には出さずに重ならない値を付ける。
      let number = field.options.length + 1;
      while (field.options.some(({ id }) => id === `option_${number}`)) number += 1;
      update({ ...field, options: [...field.options, { id: `option_${number}`, label: `選択肢 ${field.options.length + 1}` }] });
    }}>選択肢を追加</button>
  </>;
  if (field.type === "number") {
    const optionalNumber = (name: "decimals" | "min" | "max", text: string) => {
      if (text === "") { const { [name]: _removed, ...rest } = field; update(rest); }
      else update({ ...field, [name]: Number(text) });
    };
    return <>
      <label>単位 <input disabled={disabled} value={field.unit ?? ""} maxLength={20} placeholder="円・㎡・人 など" onChange={(event) => {
        if (event.target.value) update({ ...field, unit: event.target.value });
        else { const { unit: _unit, ...rest } = field; update(rest); }
      }} /></label>
      <label>小数の桁数 <input type="number" min="0" max="10" disabled={disabled} value={field.decimals ?? ""} onChange={(event) => optionalNumber("decimals", event.target.value)} /></label>
      <label>最小 <input type="number" step="any" disabled={disabled} value={field.min ?? ""} onChange={(event) => optionalNumber("min", event.target.value)} /></label>
      <label>最大 <input type="number" step="any" disabled={disabled} value={field.max ?? ""} onChange={(event) => optionalNumber("max", event.target.value)} /></label>
      <label><input type="checkbox" disabled={disabled} checked={field.grouping !== false} onChange={(event) => {
        if (!event.target.checked) update({ ...field, grouping: false });
        else { const { grouping: _grouping, ...rest } = field; update(rest); }
      }} /> 3桁ごとに区切る（例: 12,000。年などは外す）</label>
    </>;
  }
  if (field.type === "location") return <>
    <label>公開する位置の細かさ <select disabled={disabled} value={field.precision} onChange={(event) => update({ ...field, precision: event.target.value as typeof field.precision })}>
      <option value="exact">正確な位置</option><option value="approximate">おおよその位置（約1km単位に丸める）</option><option value="hidden">出さない</option>
    </select></label>
    <p>住所は入力したとおりに公開します（「出さない」なら住所も出しません）。</p>
  </>;
  if (field.type === "reference") return <>
    <label>参照先 <select disabled={disabled} value={field.collectionId} onChange={(event) => update({ ...field, collectionId: event.target.value })}>
      {collections.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    <label><input type="checkbox" disabled={disabled} checked={field.multiple} onChange={(event) => update({ ...field, multiple: event.target.checked })} /> 複数選択</label>
  </>;
  if (field.type === "gallery") return <label>説明欄の名前 <input disabled={disabled} value={field.captionLabel} maxLength={80} onChange={(event) => update({ ...field, captionLabel: event.target.value })} /></label>;
  return null;
}
