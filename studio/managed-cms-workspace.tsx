import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import { cmsLocalizationItemKey, type CmsCollection, type CmsDiscovery, type CmsItemRevision, type CmsProblem, type CmsReleasePin, type CmsReleaseSnapshot, type CmsSchema } from "../src/cms-v2.js";
import { cmsDraftMatchesPublishedValues, redirectsForCmsRelease, starterCollection } from "./managed-cms-model.js";
import { CmsGalleryField, CmsImageField } from "./managed-cms-image-field.js";
import { createManagedAssetLibrary } from "./managed-asset-library.js";
import { createStudioRichText } from "./rich-text-editor.js";
import type { AssetLibraryAdapter } from "../src/assets.js";
import { FieldView, type FieldContext, type ReferenceCandidates } from "../src/collection-fields.js";
import { collectionPublicPath, sanitizeRichTextHtml, type CollectionFieldType, type CollectionItemSummary, type CollectionValues, type CollectionValue } from "../src/collection-model.js";

const ManagedCmsTranslation = lazy(() => import("./managed-cms-localization-workspace.js").then((module) => ({ default: module.ManagedCmsTranslation })));

export type ManagedCmsWorkspaceProps = { readonly projectId: string; readonly siteId: string; readonly origin: string | null };
type ItemSummary = { id: string; title: string; revision: string; removedAt: string | null; scheduleId: string | null; status: string; scheduledAt: string | null };
type List = { items: ItemSummary[]; nextCursor: string | null };
type ItemRead = { item: CmsItemRevision; summary: ItemSummary };
type Current = { snapshot: CmsReleaseSnapshot | null; locale: string; routeTableRevision: string; collectionRoot: string };
type Confirmation = { operationId: string; confirmationToken: string };
type SchemaPlan = Confirmation & { candidate: { schema: CmsSchema; changes: { collectionId: string; fieldId: string; kind: "add" | "rename" | "convert" | "remove" }[]; items: unknown[]; removedItems: unknown[] } };
type Preview = { title: string; fields: { label: string; text: string }[] };
type Settings = { schema: CmsSchema; current: Current; owner: boolean };
/** 公開要求の中で反映が終わらなかった公開。完了するまで状態を読み直し、ボタンの近くに結果を出す。 */
type PendingRelease = { itemId: string; title: string; operationId: string; withdraw: boolean };
const RELEASE_POLL_MS = 5_000;
const RELEASE_POLL_LIMIT = 120;
const NO_BODY_IMAGE = "本文には画像を入れられません。画像は画像の欄から選んでください。";
function releaseMessage(state: string, withdraw: boolean, title?: string) {
  const name = title === undefined ? "" : `「${title || "無題"}」の`;
  if (state === "delivered") return withdraw ? `${name}公開を取り下げました。` : `${name}公開が完了しました。`;
  if (state === "dead") return `${name}公開に失敗しました。公開中の内容は維持されています。`;
  return `${name}公開を反映しています。完了するとここに表示します。`;
}
function referenceSummary(summary: ItemSummary): CollectionItemSummary {
  return { id: summary.id, title: summary.title, subtitle: null, imageUrl: null, path: null,
    status: summary.status in STATUS ? summary.status as CollectionItemSummary["status"] : "draft",
    publishedAt: null, updatedAt: null, updatedBy: null, scheduledAt: summary.scheduledAt, publishFailed: false, order: null };
}
/** 本文の "/" から始まる画像は同じサイトの path として残す（公開側は CSP と素材の許可で別に確かめる）。 */
const sanitizeBody = (html: string) => sanitizeRichTextHtml(html, { isImageSrcAllowed: (src) => src.startsWith("/") && !src.startsWith("//") });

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

const STATUS: Readonly<Record<string, string>> = {
  draft: "下書き", published: "公開中", changed: "変更あり", publishing: "反映中", scheduled: "予約済み"
};
const CMS_FIELD_TYPES: readonly CollectionFieldType[] = ["text", "longText", "richText", "url", "image", "select", "reference", "tags", "datetime", "slug", "gallery"];
const CMS_FIELD_LABELS: Readonly<Record<CollectionFieldType, string>> = {
  text: "短いテキスト", longText: "複数行テキスト", richText: "リッチテキスト", url: "URL", image: "画像", select: "選択肢",
  reference: "別コレクションの項目", tags: "タグ", datetime: "日時", slug: "スラッグ", gallery: "画像ギャラリー"
};
const sameItem = (a: CmsReleasePin, b: CmsReleasePin) => a.collectionId === b.collectionId && a.itemId === b.itemId;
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

export function ManagedCmsWorkspace({ projectId, siteId, origin }: ManagedCmsWorkspaceProps) {
  const base = `/api/projects/${projectId}/sites/${siteId}/cms/v2`;
  const [settings, setSettings] = useState<Settings | null>(null);
  const [collectionId, setCollectionId] = useState("");
  const [deleted, setDeleted] = useState(false);
  const [list, setList] = useState<List>({ items: [], nextCursor: null });
  const [item, setItem] = useState<CmsItemRevision | null>(null);
  const [itemStatus, setItemStatus] = useState<ItemSummary | null>(null);
  const [values, setValues] = useState<CollectionValues>({});
  const [editorEpoch, setEditorEpoch] = useState(0);
  const [references, setReferences] = useState<Readonly<Record<string, ReferenceCandidates>>>({});
  const [publishing, setPublishing] = useState<"publish" | "withdraw" | null>(null);
  const [pendingRelease, setPendingRelease] = useState<PendingRelease | null>(null);
  /** 予約は「公開する」の横の ▾ から開く（STUDIO と同じく常には出さない。#678）。 */
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [definitionOpen, setDefinitionOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [showTranslation, setShowTranslation] = useState(false);
  const [at, setAt] = useState("");
  const [newCollection, setNewCollection] = useState({ label: "", slug: "" });
  const [schemaDraft, setSchemaDraft] = useState<CmsSchema | null>(null);
  /** 下書きの元にした定義。保存の基準版にし、読み直しで settings が進んでも、編集中の下書きの基準は動かさない。 */
  const [schemaBase, setSchemaBase] = useState<CmsSchema | null>(null);
  const [schemaCollectionId, setSchemaCollectionId] = useState("");
  const [schemaProblems, setSchemaProblems] = useState<CmsProblem[]>([]);
  const [schemaReplacements, setSchemaReplacements] = useState<Record<string, string>>({});
  const [schemaReplacementProblems, setSchemaReplacementProblems] = useState<Record<string, CmsProblem>>({});
  const [busy, setBusy] = useState(false);
  const assetLibrary = useMemo(() => createManagedAssetLibrary(siteId), [siteId]);
  const renderRichText = useMemo(() => createStudioRichText(), []);
  const timeZone = useMemo(() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Tokyo"; } catch { return "Asia/Tokyo"; } }, []);
  const baseId = useId();
  const pendingKeys = useRef(new Map<string, string>());
  const pendingPlans = useRef(new Map<string, Confirmation>());
  const requestedReferences = useRef(new Set<string>());
  const [feedback, setFeedback] = useState("");
  const currentCollection = settings?.schema.collections.find(({ id }) => id === collectionId);
  const dirty = item !== null && JSON.stringify(item.values) !== JSON.stringify(values);
  /** 反映待ちの公開が終わったとき、そのとき開いている一覧と項目だけを読み直す。 */
  const view = useRef({ collectionId, deleted, itemId: item?.itemId ?? null, dirty });
  view.current = { collectionId, deleted, itemId: item?.itemId ?? null, dirty };
  const itemRevision = useRef<string | null>(null);
  itemRevision.current = item?.revision ?? null;
  const busyNow = useRef(false);
  busyNow.current = busy;
  const editableSchema = schemaDraft ?? settings?.schema ?? null;
  const editableCollection = editableSchema?.collections.find(({ id }) => id === schemaCollectionId)
    ?? editableSchema?.collections.find(({ id }) => id === collectionId) ?? editableSchema?.collections[0];
  const schemaChanged = !!schemaBase && !!schemaDraft && !sameDefinition(schemaDraft, schemaBase);
  const impact = schemaBase && schemaDraft ? definitionImpact(schemaBase, schemaDraft) : { removed: [], converted: [] };
  // 下書きに変更が無ければ、読み直した最新の定義に合わせる（変更があれば基準版を保ち、保存で競合として扱う）。
  useEffect(() => {
    if (!settings || !schemaDraft || !schemaBase || settings.schema.schemaRevision === schemaBase.schemaRevision || schemaChanged) return;
    setSchemaDraft(settings.schema); setSchemaBase(settings.schema);
  }, [settings]);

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

  async function loadList(id: string, removed: boolean, cursor?: string, signal?: AbortSignal) {
    if (!id) { setList({ items: [], nextCursor: null }); return; }
    const result = await call<List>("cms.items.list", { collectionId: id, deleted: removed, ...(cursor ? { cursor } : {}) }, undefined, signal);
    if (!signal?.aborted) setList((previous) => ({ items: cursor ? [...previous.items, ...result.items] : result.items, nextCursor: result.nextCursor }));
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

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setBusy(true);
      try {
        const next = await loadSettings(controller.signal);
        if (controller.signal.aborted) return;
        const id = next.schema.collections[0]?.id ?? "";
        setCollectionId(id);
        await loadList(id, false, undefined, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) setFeedback(failureMessage(error));
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    })();
    return () => controller.abort();
  }, [base]);

  // 「一覧を更新」は置かず、画面に戻ったときに一覧と状態を読み直す（開いている項目の入力は書き換えない。#678）。
  useEffect(() => {
    // focus と visibilitychange は続けて届くので、読み直しの途中なら重ねない。
    let reading = false;
    const onReturn = () => {
      if (document.visibilityState === "hidden" || reading || busyNow.current) return;
      reading = true;
      const shown = view.current, startRevision = itemRevision.current;
      void (async () => {
        try {
          await Promise.all([loadSettings(), loadList(shown.collectionId, shown.deleted)]);
          if (!shown.itemId || shown.dirty || view.current.itemId !== shown.itemId) return;
          const read = await call<ItemRead>("cms.items.read", { collectionId: shown.collectionId, itemId: shown.itemId });
          // 読む間に保存・公開・切替・入力があれば、この結果は古いので使わない（保存した内容を巻き戻さない）。
          if (view.current.itemId !== shown.itemId || view.current.dirty || busyNow.current || itemRevision.current !== startRevision) return;
          setItemStatus(read.summary);
          // ほかの人が保存した内容に合わせる。
          if (read.item.revision !== startRevision) showItemKeepingFeedback(read.item, read.summary);
        } catch { /* 表示の更新だけ。操作のときにもう一度読む。 */ }
        finally { reading = false; }
      })();
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => { window.removeEventListener("focus", onReturn); document.removeEventListener("visibilitychange", onReturn); };
  }, [base]);

  useEffect(() => {
    if (!item || !currentCollection) return;
    for (const field of currentCollection.fields) {
      if (field.type === "reference" && !requestedReferences.current.has(field.collectionId)) void loadReferences(field.collectionId);
    }
  }, [item, currentCollection, references]);

  useEffect(() => {
    if (!pendingRelease) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined, attempts = 0;
    const check = async () => {
      let state = "pending";
      try {
        state = (await call<{ delivery: { state: string } }>("cms.release.status", { operationId: pendingRelease.operationId }, false, controller.signal)).delivery.state;
      } catch { if (controller.signal.aborted) return; }
      if (controller.signal.aborted) return;
      if (state === "pending" && ++attempts < RELEASE_POLL_LIMIT) { timer = setTimeout(() => void check(), RELEASE_POLL_MS); return; }
      setPendingRelease(null);
      setFeedback(state === "pending" ? "反映の完了を確認できませんでした。少し待ってから画面を読み込み直して、状態を確かめてください。"
        : releaseMessage(state, pendingRelease.withdraw, pendingRelease.title));
      const shown = view.current;
      try {
        // 公開中の版（「公開を取り下げる」の表示の元）も読み直す。
        await Promise.all([loadSettings(controller.signal), loadList(shown.collectionId, shown.deleted, undefined, controller.signal)]);
        if (shown.itemId === pendingRelease.itemId && !controller.signal.aborted) {
          const summary = (await call<ItemRead>("cms.items.read", { collectionId: shown.collectionId, itemId: shown.itemId }, false, controller.signal)).summary;
          if (!controller.signal.aborted && view.current.itemId === shown.itemId) setItemStatus(summary);
        }
      } catch { /* 状態の表示だけ。画面に戻ったときにも読み直す。 */ }
    };
    timer = setTimeout(() => void check(), RELEASE_POLL_MS);
    return () => { controller.abort(); if (timer !== undefined) clearTimeout(timer); };
  }, [pendingRelease]);

  function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFeedback("");
    void action().catch((error) => setFeedback(failureMessage(error))).finally(() => setBusy(false));
  }
  function showItemKeepingFeedback(next: CmsItemRevision, summary: ItemSummary) {
    setItem(next); setItemStatus(summary); setValues(next.values); setEditorEpoch((epoch) => epoch + 1);
  }
  function showItem(next: CmsItemRevision | null, summary: ItemSummary | null = null) {
    setShowTranslation(false); setScheduleOpen(false);
    setItem(next); setItemStatus(summary); setValues(next?.values ?? {});
    setEditorEpoch((epoch) => epoch + 1); setPreview(null); setAt("");
  }
  function confirmDiscardChanges(): boolean {
    if (!dirty) return true;
    if (!window.confirm("保存していない変更を破棄して切り替えますか？")) return false;
    setValues(item!.values);
    setEditorEpoch((epoch) => epoch + 1);
    return true;
  }
  /** 項目の作成・保存・削除の後は、そのコレクションを参照先にする欄の候補（項目名）を読み直す。 */
  function invalidateReferences(targetId: string) {
    requestedReferences.current.delete(targetId);
    setReferences((previous) => {
      if (!(targetId in previous)) return previous;
      const next = { ...previous };
      delete next[targetId];
      return next;
    });
  }
  /** 参照の欄に出す候補（参照先コレクションの項目名）。参照先ごとに1回だけ全ページを読む。 */
  async function loadReferences(targetId: string) {
    requestedReferences.current.add(targetId);
    setReferences((previous) => ({ ...previous, [targetId]: { status: "loading" } }));
    try {
      const items: CollectionItemSummary[] = [];
      let cursor: string | null = null;
      do {
        const page: List = await call<List>("cms.items.list", { collectionId: targetId, deleted: false, ...(cursor ? { cursor } : {}) });
        items.push(...page.items.map(referenceSummary));
        cursor = page.nextCursor;
      } while (cursor && items.length < 500);
      setReferences((previous) => ({ ...previous, [targetId]: { status: "ready", items } }));
    } catch (error) {
      requestedReferences.current.delete(targetId);
      setReferences((previous) => ({ ...previous, [targetId]: { status: error instanceof RequestFailed && error.status === 403 ? "forbidden" : "error" } }));
    }
  }
  async function readItem(id: string) {
    return call<ItemRead>("cms.items.read", { collectionId, itemId: id });
  }
  async function refresh() {
    if (!confirmDiscardChanges()) return;
    requestedReferences.current.clear(); setReferences({});
    const next = await loadSettings();
    const id = next.schema.collections.some(({ id }) => id === collectionId) ? collectionId : next.schema.collections[0]?.id ?? "";
    if (id !== collectionId) { showItem(null); setCollectionId(id); }
    await loadList(id, deleted);
    if (item && id === collectionId) {
      const selected = await readItem(item.itemId);
      showItem(selected.item, selected.summary);
    }
  }
  async function create() {
    if (!confirmDiscardChanges()) return;
    const next = await call<{ item: CmsItemRevision }>("cms.items.create",
      { collectionId, contractVersion: 2, expectedSchemaRevision: settings!.schema.schemaRevision }, true);
    showItem(next.item, { id: next.item.itemId, title: "", revision: next.item.revision, removedAt: null, scheduleId: null, status: "draft", scheduledAt: null });
    invalidateReferences(collectionId);
    await loadList(collectionId, false);
  }
  async function save() {
    const { itemId, revision, locale, schemaRevision } = item!;
    const next = await call<{ item: CmsItemRevision }>("cms.items.save",
      { collectionId, itemId, locale, contractVersion: 2, expectedSchemaRevision: schemaRevision, expectedRevision: revision, values }, true);
    showItem(next.item, itemStatus ? { ...itemStatus, revision: next.item.revision, status: itemStatus.status === "published" ? "changed" : itemStatus.status } : null);
    invalidateReferences(collectionId);
    await loadList(collectionId, false);
    setFeedback("下書きを保存しました。");
  }
  async function release(withdraw: boolean, scheduled = false) {
    const draft = item!, operation = scheduled ? "cms.schedule.create" : "cms.release.apply";
    const signature = JSON.stringify([operation, draft.revision, withdraw, scheduled ? at : null]);
    const { plan, result } = await applyPlan<{ result: { releaseId: string; scheduleId?: string } }>(signature, operation, async () => {
      const now = await call<Current>("cms.release.current", {}), snapshot = now.snapshot;
      const selected = (snapshot?.items ?? []).filter((pin) => !sameItem(pin, draft));
      const pins = await Promise.all(selected.map(async ({ revision, itemId, collectionId, values }) => {
        if (snapshot?.schema.schemaRevision === draft.schemaRevision) return { revision, itemId, collectionId };
        const latest = (await call<{ item: CmsItemRevision }>("cms.items.read", { collectionId, itemId })).item;
        if (!snapshot || !cmsDraftMatchesPublishedValues(snapshot.schema, collectionId, latest.values, values)) {
          throw new RequestFailed(409, "定義の更新前に公開した内容があります。現在の定義で公開する項目を確認してください。");
        }
        return { revision: latest.revision, itemId, collectionId };
      }));
      if (!withdraw) pins.push({ itemId: draft.itemId, collectionId, revision: draft.revision });
      const oldPath = snapshot?.items.find((pin) => sameItem(pin, draft))?.path;
      const path = collectionPublicPath(currentCollection!, draft.values);
      const redirects = redirectsForCmsRelease(snapshot?.redirects ?? [], oldPath ?? null, path, withdraw);
      const input = { locale: now.locale, schemaRevision: draft.schemaRevision, routeTableRevision: now.routeTableRevision,
        expectedReleaseId: snapshot?.releaseId ?? null, items: pins, redirects,
        ...(scheduled ? { at: new Date(at).toISOString() } : {}) };
      return (await call<{ plan: Confirmation }>("cms.release.plan", input)).plan;
    });
    await refresh();
    if (scheduled) {
      const status = await call<{ status: string }>("cms.schedule.status", { scheduleId: result.result.scheduleId! });
      setScheduleOpen(false); setAt("");
      setFeedback(status.status === "scheduled" ? "公開を予約しました。" : status.status === "released" ? "予約した公開が反映されました。" : "予約した公開に失敗しました。公開内容を確認して再計画してください。");
      return;
    }
    // 公開は通常この要求の中で反映まで終わる。終わらなかったときだけ、完了まで状態を読み直す。
    const status = await call<{ delivery: { state: string } }>("cms.release.status", { operationId: plan.operationId });
    if (status.delivery.state === "pending") {
      setPendingRelease({ itemId: draft.itemId, title: String(draft.values[currentCollection!.titleField] ?? ""), operationId: plan.operationId, withdraw });
    }
    setFeedback(releaseMessage(status.delivery.state, withdraw));
  }
  async function publishItem(withdraw: boolean) {
    setPublishing(withdraw ? "withdraw" : "publish");
    try { await release(withdraw); } finally { setPublishing(null); }
  }
  async function remove(summary: ItemSummary, restore: boolean) {
    if (!confirmDiscardChanges()) return;
    const { schema, current } = settings!;
    await call(restore ? "cms.items.restore" : "cms.items.remove",
      { collectionId, itemId: summary.id, expectedRevision: summary.revision, locale: current.locale,
        contractVersion: 2, expectedSchemaRevision: schema.schemaRevision }, true);
    showItem(null);
    invalidateReferences(collectionId);
    await loadList(collectionId, deleted);
    setFeedback(restore ? "下書きへ復元しました。" : "ごみ箱へ移しました。");
  }
  function updateSchemaDraft(update: (schema: CmsSchema) => CmsSchema) {
    if (!settings) return;
    const next = update(schemaDraft ?? settings.schema);
    setSchemaDraft(next);
  }
  function startSchemaEditing() {
    if (!settings) return;
    setSchemaDraft(settings.schema); setSchemaBase(settings.schema); setSchemaCollectionId(collectionId || settings.schema.collections[0]?.id || "");
    setSchemaProblems([]); setSchemaReplacements({}); setSchemaReplacementProblems({});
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
      if (["image", "gallery", "select", "reference", "tags"].includes(field.type)) {
        try { value = JSON.parse(raw); }
        catch { throw new RequestFailed(400, `${field.label}: 画像・選択肢・参照・タグの値は有効なJSONで入力してください。`); }
      }
      const group = groups.get(key) ?? { collectionId: problem.collectionId, itemId: problem.itemId, locale: problem.locale, values: {} };
      group.values[problem.fieldId] = value; groups.set(key, group);
    }
    return [...groups.values()];
  }
  /** 定義の保存。サーバーが全項目を新しい定義へ移せるかを確かめ、問題が無ければそのまま反映する。 */
  async function saveSchema() {
    if (!settings || !confirmDiscardChanges()) return;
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
    const selected = next.schema.collections.some(({ id }) => id === schemaCollectionId) ? schemaCollectionId : next.schema.collections[0]?.id ?? "";
    showItem(null); setCollectionId(selected); await loadList(selected, false);
    requestedReferences.current.clear(); setReferences({});
    setSchemaDraft(next.schema); setSchemaBase(next.schema); setSchemaProblems([]); setSchemaReplacements({}); setSchemaReplacementProblems({});
    setFeedback("保存しました。");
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
      : existing;
    updateField(collection.id, fieldId, () => next);
  }
  async function selectCollection(id: string, discardConfirmed = false) {
    if (!discardConfirmed && !confirmDiscardChanges()) return;
    showItem(null); setCollectionId(id); setDeleted(false);
    await loadList(id, false);
  }

  // 項目を開いているときは、結果を保存・公開のボタンのすぐ下に出す。
  const feedbackNearDefinition = definitionOpen;
  const feedbackNearItem = !feedbackNearDefinition && item !== null && !showTranslation;
  const fieldContext = (collection: CmsCollection, itemId: string): FieldContext => ({
    baseId, timeZone, pathPrefix: collection.pathField ? null : collection.pathPrefix, isTitle: false, publishedSlug: null, redirect: null,
    self: { collectionId: collection.id, itemId }, imageSrc: () => null,
    upload: async () => ({ error: NO_BODY_IMAGE }), uploadAsset: async () => ({ error: NO_BODY_IMAGE }),
    references: (id) => references[id] ?? { status: "loading" }, retryReferences: (id) => void loadReferences(id),
    renderRichText, sanitize: sanitizeBody
  });

  return <section className="studio-native-cms" aria-label="CMS">
    {feedback && !feedbackNearItem && !feedbackNearDefinition && <p role="status">{feedback}</p>}
    {!settings ? busy ? <p role="status">CMS を読み込んでいます…</p> : <button onClick={() => run(refresh)}>再読み込み</button> : <>
      <div className="studio-site-hub-actions">
        <label>コレクション <select value={collectionId} disabled={busy || !settings.schema.collections.length}
          onChange={(event) => { const id = event.target.value; run(() => selectCollection(id)); }}>
          {settings.schema.collections.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        {origin && settings.current.snapshot && <a href={origin + settings.current.collectionRoot} target="_blank" rel="noreferrer">公開ページを開く</a>}
      </div>
      {settings.owner && <details className="studio-native-cms-definition" onToggle={(event) => {
        const open = event.currentTarget.open;
        setDefinitionOpen(open);
        if (open && !schemaDraft) startSchemaEditing();
      }}>
        <summary>コレクションの設定</summary>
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
              <label>一覧の URL <input value={editableCollection.pathPrefix ?? ""} placeholder="/cms/posts/" onChange={(event) => updateSchemaDraft((schema) => ({
                ...schema, collections: schema.collections.map((entry) => entry.id === editableCollection.id ? { ...entry, pathPrefix: event.target.value || null } : entry)
              }))} /></label>
              <details className="studio-native-cms-more">
              <summary>そのほかの設定</summary>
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
                  <label className="studio-native-cms-required"><input type="checkbox" checked={field.required ?? false} onChange={(event) => updateField(editableCollection.id, field.fieldId, (current) => ({ ...current, required: event.target.checked }))} /> 必須</label>
                  <span className="studio-native-cms-row-actions">
                    <button type="button" aria-label="上へ" title="上へ" disabled={busy || index === 0} onClick={() => reorderField(editableCollection.id, field.fieldId, -1)}>↑</button>
                    <button type="button" aria-label="下へ" title="下へ" disabled={busy || index === editableCollection.fields.length - 1} onClick={() => reorderField(editableCollection.id, field.fieldId, 1)}>↓</button>
                    <button type="button" disabled={busy || editableCollection.fields.length === 1 || field.fieldId === editableCollection.titleField && !editableCollection.fields.some((candidate) => candidate.fieldId !== field.fieldId && candidate.type === "text")}
                      onClick={() => removeField(editableCollection, field.fieldId)}>削除</button>
                  </span>
                  <details className="studio-native-cms-field-more">
                    <summary>詳細</summary>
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
              const where = [problem.itemId ? `「${itemTitle || "無題の項目"}」` : null, field ? `「${field.label}」` : null].filter(Boolean).join("の");
              const replacementKey = `${problem.locale}/${problem.collectionId}/${problem.itemId}/${problem.fieldId}`;
              const listValue = field && ["image", "gallery", "select", "reference", "tags"].includes(field.type);
              return <li key={`${problem.code}/${problem.collectionId}/${problem.itemId}/${problem.fieldId}/${index}`}>
                {where && <strong>{where}: </strong>}{problem.message}
                {(problem.code === "conversion" || problem.code === "value") && problem.collectionId && problem.itemId && problem.locale && problem.fieldId && <label>
                  新しい値 <textarea value={schemaReplacements[replacementKey] ?? ""}
                    placeholder={listValue ? '例: ["値1", "値2"]' : "値を入力"}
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
              aria-describedby={impact.removed.length > 0 || impact.converted.length > 0 ? `${baseId}-schema-impact` : undefined}>保存</button>
            <button type="button" disabled={busy || !schemaChanged} onClick={() => { setSchemaDraft(settings.schema); setSchemaBase(settings.schema); setSchemaProblems([]); setSchemaReplacements({}); setSchemaReplacementProblems({}); }}>変更を取り消す</button>
          </div>
          {feedback && feedbackNearDefinition && <p className="studio-native-cms-feedback" role="status">{feedback}</p>}
        </div>}
      </details>}
      {currentCollection && <div className="studio-native-cms-columns">
        <div>
          <div className="studio-site-hub-actions">
            <button disabled={busy} aria-pressed={deleted} onClick={() => run(async () => {
              if (!confirmDiscardChanges()) return;
              showItem(null); setDeleted(!deleted); await loadList(collectionId, !deleted);
            })}>{deleted ? "項目一覧に戻る" : "ごみ箱"}</button>
            {!deleted && currentCollection.capabilities.create && <button disabled={busy} onClick={() => run(create)}>項目を追加</button>}
          </div>
          {list.items.length === 0 && <p>{deleted ? "ごみ箱は空です。" : "項目がありません。"}</p>}
          <ul aria-label={deleted ? "ごみ箱" : "項目一覧"}>
            {list.items.map((summary) => <li key={summary.id}>
              {deleted ? <><span>{summary.title || "無題"}</span> <button disabled={busy} onClick={() => run(() => remove(summary, true))}>復元</button></>
                : <button disabled={busy} aria-current={item?.itemId === summary.id ? "true" : undefined}
                  onClick={() => run(async () => {
                    if (!confirmDiscardChanges()) return;
                    const selected = await readItem(summary.id);
                    showItem(selected.item, selected.summary);
                  })}>
                  {summary.title || "無題"} <small>{STATUS[summary.status]}{summary.scheduledAt ? "・予約あり" : ""}</small>
                </button>}
            </li>)}
          </ul>
          {list.nextCursor && <button disabled={busy} onClick={() => run(() => loadList(collectionId, deleted, list.nextCursor!))}>次の項目を表示</button>}
        </div>
        {item && <div className="studio-native-cms-item">
          {showTranslation ? <>
            <button type="button" disabled={busy} onClick={() => setShowTranslation(false)}>日本語 CMS に戻る</button>
            <Suspense fallback={<p>翻訳を読み込んでいます…</p>}>
              <ManagedCmsTranslation projectId={projectId} siteId={siteId}
                itemKey={cmsLocalizationItemKey(collectionId, item.itemId)}
                onBack={() => setShowTranslation(false)} registerBack={() => {}} />
            </Suspense>
          </> : <>
          <div className="studio-site-hub-actions">
            {(item.locale === "ja" || item.locale === "en") && <button type="button" disabled={busy || dirty} onClick={() => setShowTranslation(true)}>
              {item.locale === "ja" ? "English の訳文" : "日本語の訳文"}
            </button>}
          </div>
          <form className="nw-collection studio-native-cms-form" onSubmit={(event) => { event.preventDefault(); run(save); }}>
            <fieldset className="studio-native-cms-fields" disabled={busy}>
              {currentCollection.fields.map((field) => <CmsFieldEditor key={`${collectionId}/${item.itemId}/${item.revision}/${field.fieldId}/${editorEpoch}`} siteId={siteId} assets={assetLibrary} field={field} value={values[field.fieldId] ?? null}
                context={fieldContext(currentCollection, item.itemId)} disabled={busy} update={(value) => setValues((previous) => ({ ...previous, [field.fieldId]: value }))} />)}
            </fieldset>
            <button className="cw-button" disabled={busy || !dirty}>下書きを保存</button>
          </form>
          <div className="studio-site-hub-actions studio-native-cms-publish">
            <button disabled={busy || dirty} onClick={() => run(async () => {
              const { previewId } = await call<{ previewId: string }>("cms.preview.prepare",
                { collectionId, itemId: item.itemId, revision: item.revision });
              setPreview((await call<{ preview: Preview }>("cms.preview.read", { previewId })).preview);
            })}>下書きをプレビュー</button>
            <span className="studio-native-cms-split">
              <button disabled={busy || dirty || pendingRelease?.itemId === item.itemId} onClick={() => run(() => publishItem(false))}>
                {publishing === "publish" ? "公開しています…" : "公開する"}</button>
              {currentCollection.capabilities.schedule && !itemStatus?.scheduleId && itemStatus?.status !== "published" && <button type="button" aria-label="日時を指定して公開" title="日時を指定して公開"
                aria-haspopup="dialog" aria-expanded={scheduleOpen} disabled={busy || dirty} onClick={() => setScheduleOpen(!scheduleOpen)}>▾</button>}
              {scheduleOpen && currentCollection.capabilities.schedule && !itemStatus?.scheduleId && itemStatus?.status !== "published" && <form className="studio-native-cms-popover" role="dialog" aria-label="日時を指定して公開"
                onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setScheduleOpen(false); } }}
                onSubmit={(event) => { event.preventDefault(); run(() => release(false, true)); }}>
                <label>公開する日時 <input type="datetime-local" required autoFocus value={at} onChange={(event) => setAt(event.target.value)} /></label>
                <button disabled={busy || dirty || !at}>予約する</button>
              </form>}
            </span>
            {settings.current.snapshot?.items.some((pin) => sameItem(pin, item)) &&
              <button disabled={busy || dirty || pendingRelease?.itemId === item.itemId} onClick={() => run(() => publishItem(true))}>
                {publishing === "withdraw" ? "取り下げています…" : "公開を取り下げる"}</button>}
          </div>
          {itemStatus && <p className="studio-native-cms-state">状態: {pendingRelease?.itemId === item.itemId ? STATUS.publishing : STATUS[itemStatus.status] ?? itemStatus.status}
            {itemStatus.scheduledAt && itemStatus.status !== "scheduled" ? "・予約あり" : ""}{dirty ? "・保存していない変更あり" : ""}</p>}
          {feedback && <p className="studio-native-cms-feedback" role="status">{feedback}</p>}
          {preview && <section aria-label="下書きプレビュー">
            <h2>{preview.title || "無題"}</h2>
            {preview.fields.map(({ label, text }, index) => <div key={index}><strong>{label}</strong><p>{text}</p></div>)}
            <button type="button" onClick={() => setPreview(null)}>プレビューを閉じる</button>
          </section>}

          {itemStatus && <div className="studio-site-hub-actions">
            {itemStatus.scheduleId && <button disabled={busy} onClick={() => run(async () => {
              if (!confirmDiscardChanges()) return;
              await call("cms.schedule.cancel", { scheduleId: itemStatus.scheduleId }, true);
              await refresh();
              setFeedback("予約を取り消しました。");
            })}>予約を取り消す</button>}
            {itemStatus.status === "draft" && !itemStatus.scheduleId && currentCollection.capabilities.remove &&
              <button disabled={busy || dirty} onClick={() => run(() => remove(itemStatus, false))}>ごみ箱へ移す</button>}
          </div>}
          </>}
        </div>}
      </div>}
    </>}
  </section>;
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
  if (field.type === "reference") return <>
    <label>参照先 <select disabled={disabled} value={field.collectionId} onChange={(event) => update({ ...field, collectionId: event.target.value })}>
      {collections.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    <label><input type="checkbox" disabled={disabled} checked={field.multiple} onChange={(event) => update({ ...field, multiple: event.target.checked })} /> 複数選択</label>
  </>;
  if (field.type === "gallery") return <label>説明欄の名前 <input disabled={disabled} value={field.captionLabel} maxLength={80} onChange={(event) => update({ ...field, captionLabel: event.target.value })} /></label>;
  return null;
}

/**
 * 項目の値の入力。画像は Studio の素材ライブラリ、それ以外は鎌倉の CMS と同じ部品（本文はリッチテキスト、
 * 選択肢・参照は名前、タグは札、日時は日付と時刻）で、スタッフが読める形のまま編集する。
 */
function CmsFieldEditor({ field, value, disabled, update, siteId, assets, context }: {
  siteId: string; assets: AssetLibraryAdapter; context: FieldContext;
  field: CmsCollection["fields"][number]; value: CollectionValue; disabled: boolean; update: (value: CollectionValue) => void;
}) {
  if (field.type === "image") return <CmsImageField label={field.label} value={value} disabled={disabled} siteId={siteId} assets={assets} update={update} />;
  if (field.type === "gallery") return <CmsGalleryField label={field.label} captionLabel={field.captionLabel} value={value} disabled={disabled} siteId={siteId} assets={assets} update={update} />;
  return <FieldView field={field} value={value} error={undefined} context={context} onChange={update} />;
}
