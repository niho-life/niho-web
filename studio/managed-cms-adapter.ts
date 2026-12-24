/**
 * Studio 内サイトの CMS を、鎌倉と同じコレクション画面（CollectionWorkspace）で編集する adapter（#678）。
 *
 * - 一覧・読込・保存・作成・公開は、共通の編集 API v1 の `cms.*`（Studio 内サイトも同じ形で返す）を使う。
 * - 取り下げと削除は CMS v2 の公開計画（`cms.release.*`）と `cms.items.remove` を使う。公開中の項目の削除は、取り下げてから消す。
 * - 画像の参照は、項目を読むときに素材ライブラリで解決して覚える（imageUrl は同期で返す）。
 * - 画像の欄の「画像を選ぶ」は、ホストの素材の画面（chooseAsset）でライブラリから選ぶか上げる。
 * - 公開は日本語と、そろっていれば英語を1回で出す（#528）。英語を更新しなかったときは、控えめな一文を公開の知らせに添える
 *   （英語は公開の必須ではない。英語の訳がまだ無い項目では何も添えない）。予約公開は無い。
 * - 非公開にすると、英語の公開中の版も一緒に外れる。英語があるときだけ、確認にその一言を足す。
 * - 本文への画像の追加は、公開の素材の許可と合わせるまで受け付けない。
 */
import { assetKey, type AssetLibraryAdapter, type AssetReference, type LibraryAsset } from "../src/assets.js";
import { cmsLocalizationItemKey, type CmsCollection, type CmsItemRevision, type CmsReleaseSnapshot, type CmsSchema } from "../src/cms-v2.js";
import {
  collectionPublicPath, parseCollectionItem, type CollectionAdapter, type CollectionDefinition, type CollectionFieldError, type CollectionImageValue, type CollectionItem,
  type CollectionValues
} from "../src/collection-model.js";
import { createPageEditingApiClient, EditingApiClientError, type EditingApiClient } from "../src/editing-client.js";
import { cmsDraftMatchesPublishedValues, redirectsForCmsRelease } from "./managed-cms-model.js";
import { managedLivePreviewPageUrl } from "./managed-live-preview-links.js";

/**
 * 項目の画面の置き場所を欄の型で決める（STUDIO と同じ、#910）。中央はタイトルと本文（リッチテキスト・ギャラリー）だけにし、
 * ほかの欄は右の列に置く。隠す欄（移行用の欄など）は隠したまま。設定の画面で置き場所を選ばなくてよい。
 */
export function arrangeCmsEditorFields(definition: CollectionDefinition): CollectionDefinition {
  return { ...definition, fields: definition.fields.map((field) => {
    if (field.placement === "hidden") return field;
    const placement = field.key === definition.titleField || field.type === "richText" || field.type === "gallery" ? "main" : "side";
    return field.placement === placement ? field : { ...field, placement };
  }) };
}

/** 422 の詳細を画面の問題の一覧にする。欄の問題（配列）はそのまま、公開できない理由（reason）は欄に属さない問題として出す。 */
function validationErrors(details: unknown): CollectionFieldError[] {
  if (Array.isArray(details)) return details as CollectionFieldError[];
  const reason = details && typeof details === "object" ? (details as { reason?: unknown }).reason : undefined;
  return typeof reason === "string" && reason ? [{ field: "_base", message: reason }] : [];
}

export type ManagedCmsAdapterOptions = {
  readonly projectId: string;
  readonly siteId: string;
  /** 公開サイトの origin（プレビューの URL に使う）。無ければプレビューを出さない。 */
  readonly publicOrigin: string | null;
  /** 有効な共有ライブプレビューの基点 URL。設定されていれば下書き項目を開く。 */
  readonly livePreviewUrl?: string | null | undefined;
  /** プロジェクト設定を開く同一 Studio origin の URL。 */
  readonly livePreviewSettingsHref?: string;
  readonly assets: AssetLibraryAdapter;
  /** 素材の画面を開き、選んだ素材を返す（閉じたら null）。無ければ画像はファイルを選んで上げる。 */
  readonly chooseAsset?: (signal: AbortSignal) => Promise<LibraryAsset | null>;
  /** テスト用。既定は window.fetch。 */
  readonly fetch?: typeof fetch;
  readonly origin?: string;
};
type Current = { snapshot: CmsReleaseSnapshot | null; locale: string; routeTableRevision: string };
type Confirmation = { operationId: string; confirmationToken: string };

const forbidden = { status: "forbidden" } as const;
const notFound = { status: "not_found" } as const;

class ManagedCmsRequestError extends Error {
  constructor(readonly status: number, readonly code: string | null) { super("CMS request failed"); }
}

/** 公開できなかった理由（422 の欄の問題の最初か、欄に属さない理由）。 */
function publishFailureReason(details: unknown): string | null {
  const reason = Array.isArray(details) ? (details[0] as { message?: unknown } | undefined)?.message
    : details && typeof details === "object" ? (details as { reason?: unknown }).reason : undefined;
  return typeof reason === "string" && reason ? reason : null;
}

/**
 * 英語の画面の「公開する」（#528）。日本語の画面と同じ項目の公開（`cms.publish-now`）を呼び、日本語の下書きと英語を1回で出す。
 * 英語だけを出す入口は無い。英語を出さなかったときは、その理由を返す。
 */
export async function publishCmsItemWithTranslation(options: Pick<ManagedCmsAdapterOptions, "projectId" | "siteId" | "fetch" | "origin">,
  target: { readonly collectionId: string; readonly itemId: string }, signal?: AbortSignal): Promise<{ readonly error: boolean; readonly text: string }> {
  const { projectId, siteId } = options, { collectionId, itemId } = target;
  const fetcher = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const origin = options.origin ?? window.location.origin;
  // 公開する日本語の版（下書き）を読む。英語の画面は公開中の日本語を原文に見せているので、下書きの版はここで知る。
  const response = await fetcher(`/api/projects/${encodeURIComponent(projectId)}/sites/${encodeURIComponent(siteId)}/cms/v2/cms.items.read`, {
    method: "POST", cache: "no-store", credentials: "same-origin", ...(signal ? { signal } : {}),
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ siteId, collectionId, itemId }) });
  const draft = await response.json().catch(() => null) as { item?: { revision?: unknown } } | null;
  if (response.status === 403) return { error: true, text: "公開する権限がありません。" };
  if (!response.ok || typeof draft?.item?.revision !== "string") return { error: true, text: "公開できませんでした。もう一度試してください。" };
  const common = createPageEditingApiClient({ origin, siteId, basePath: "/api/edit/v1", credentials: "same-origin",
    headers: { "X-Studio-CMS-Version": "2" }, fetch: fetcher });
  try {
    const result = await common.publishCmsItemNow({ siteId, collectionId, itemId }, draft.item.revision, crypto.randomUUID(), signal);
    if (result.status === "conflict") return { error: true, text: "ほかの編集と重なりました。もう一度「公開する」を押してください。" };
    if (result.locales.some((locale) => locale.split("-", 1)[0] === "en")) return { error: false, text: "日本語と英語を公開しました。" };
    // 英語は公開の後で自動で訳して公開する（#909）。
    const queued = result.warnings.find(({ code }) => code === "translation-queued");
    if (queued) return { error: false, text: `日本語を公開しました。${queued.message}` };
    return { error: true, text: result.warnings.map(({ message }) => message).join("") || "英語は公開しませんでした。" };
  } catch (error) {
    if (error instanceof EditingApiClientError && error.status === 403) return { error: true, text: "公開する権限がありません。" };
    // 公開できない入力（422）と保存先の障害（503）は、サーバーが返す理由を出す。
    const reason = error instanceof EditingApiClientError ? publishFailureReason(error.details) : null;
    return { error: true, text: reason ? `公開できませんでした。${reason}` : "公開できませんでした。もう一度試してください。" };
  }
}

/** 自動翻訳の状態を、項目の画面の英語の公開状態にする。 */
function englishPublications(state: unknown, status: "ready" | "accepted") {
  const mapped = state === "queued" ? "queued" : state === "running" ? "translating" : state === "failed" ? "retryable-failure" : null;
  return { status, englishPublications: mapped ? [{ key: "en", label: "英語", publication: { state: mapped, retryable: mapped === "retryable-failure" } }] : [] };
}

export function createManagedCmsAdapter(options: ManagedCmsAdapterOptions): CollectionAdapter {
  const { projectId, siteId, assets, livePreviewUrl } = options;
  const fetcher = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const origin = options.origin ?? window.location.origin;
  // 書込みは CMS v2 の定義に対して行うので、版の印を付ける（読取りには影響しない）。
  const common: EditingApiClient = createPageEditingApiClient({ origin, siteId, basePath: "/api/edit/v1", credentials: "same-origin",
    headers: { "X-Studio-CMS-Version": "2" }, fetch: fetcher });
  const v2Base = `/api/projects/${encodeURIComponent(projectId)}/sites/${encodeURIComponent(siteId)}/cms/v2`;
  const definitions = new Map<string, CollectionDefinition>();
  const resolvedImages = new Map<string, string>();
  const operationIds = new Map<string, string>();

  const v2 = async <T>(operation: string, input: Record<string, unknown>, signal: AbortSignal, key: string | null = null): Promise<T> => {
    const response = await fetcher(`${v2Base}/${operation}`, { method: "POST", cache: "no-store", signal, credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(key ? { "X-Studio-Operation-Key": key } : {}) }, body: JSON.stringify({ siteId, ...input }) });
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok || body === null) throw new ManagedCmsRequestError(response.status, typeof body?.error === "string" ? body.error : null);
    return body as T;
  };
  /** 選んだ・上げた素材を、画面に渡す参照と表示用の URL にする。URL が引けなくても参照は返す（URL は省く）。 */
  const chosen = async (asset: LibraryAsset, signal: AbortSignal) => {
    const reference = { provider: asset.provider, id: asset.id };
    const resolved = (await assets.resolveAssets({ siteId, references: [reference] }, signal).catch(() => ({} as Record<string, { src: string }>)))[assetKey(reference)];
    if (resolved) resolvedImages.set(assetKey(reference), resolved.src);
    const size = (value: number | undefined) => typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
    const width = size(asset.width), height = size(asset.height);
    return { reference, ...(resolved ? { url: resolved.src } : {}), ...(width ? { width } : {}), ...(height ? { height } : {}) };
  };
  /** 同じ入力の再送には同じ操作 ID を使う（結果が分からないまま押し直しても二重にしない）。 */
  const operationId = (signature: string) => {
    const existing = operationIds.get(signature);
    if (existing) return existing;
    const created = crypto.randomUUID();
    operationIds.set(signature, created);
    return created;
  };
  const settled = (signature: string) => operationIds.delete(signature);
  /** 403・404 は画面の状態にする。それ以外の失敗は投げる（画面は「もう一度」を出す）。 */
  const mapped = (error: unknown) => {
    const status = error instanceof EditingApiClientError || error instanceof ManagedCmsRequestError ? error.status : null;
    if (status === 403) return forbidden;
    if (status === 404) return notFound;
    throw error;
  };

  const loadSchema = async (signal: AbortSignal) => {
    try {
      const collections = (await common.readCmsSchema(signal)).map(arrangeCmsEditorFields);
      definitions.clear();
      for (const definition of collections) definitions.set(definition.id, definition);
      return { status: "ready" as const, collections };
    } catch (error) { return mapped(error); }
  };
  const definitionFor = async (collectionId: string, signal: AbortSignal) => {
    if (!definitions.has(collectionId)) await loadSchema(signal);
    const definition = definitions.get(collectionId);
    if (!definition) throw new ManagedCmsRequestError(404, "not_found");
    return definition;
  };
  /** 画像・ギャラリーの素材参照を解決して覚える。解決できなくても文字の編集は続けられる。 */
  const resolveImages = async (collectionId: string, item: CollectionItem, signal: AbortSignal) => {
    const definition = definitions.get(collectionId);
    if (!definition) return;
    const references: AssetReference[] = [];
    const add = (value: unknown) => {
      if (value && typeof value === "object" && !Array.isArray(value) && typeof (value as AssetReference).provider === "string" && typeof (value as AssetReference).id === "string"
        && !resolvedImages.has(assetKey(value as AssetReference))) references.push(value as AssetReference);
    };
    for (const field of definition.fields) {
      const value = item.values[field.key];
      if (field.type === "image") add(value);
      else if (field.type === "gallery" && Array.isArray(value)) for (const entry of value) add((entry as { image?: unknown }).image);
    }
    if (!references.length) return;
    try {
      const resolved = await assets.resolveAssets({ siteId, references }, signal);
      for (const reference of references) {
        const image = resolved[assetKey(reference)];
        if (image) resolvedImages.set(assetKey(reference), image.src);
      }
    } catch { if (signal.aborted) throw new DOMException("aborted", "AbortError"); }
  };
  const read = async (collectionId: string, itemId: string, signal: AbortSignal) => {
    try {
      await definitionFor(collectionId, signal);
      const item = await common.readCmsItem({ siteId, collectionId, itemId }, signal);
      await resolveImages(collectionId, item, signal);
      return { status: "ready" as const, item };
    } catch (error) { return mapped(error); }
  };
  /** 操作の後の項目を読み直す。読めなければ forbidden / not_found を返す。 */
  const latest = async (collectionId: string, itemId: string, signal: AbortSignal): Promise<CollectionItem | typeof forbidden | typeof notFound> => {
    const result = await read(collectionId, itemId, signal);
    return result.status === "ready" ? result.item : result;
  };
  const isItem = (value: CollectionItem | typeof forbidden | typeof notFound): value is CollectionItem => "values" in value;
  /** 競合のときは最新の項目つきで返す。 */
  const conflictWithLatest = async (collectionId: string, itemId: string, signal: AbortSignal) => {
    const current = await latest(collectionId, itemId, signal);
    return isItem(current) ? { status: "conflict" as const, item: current } : current;
  };
  /** CMS の公開版から、この項目を外した（withdraw）公開計画を作って反映する。反映はこの要求の中で終わる（#528）。 */
  const releaseWithout = async (collectionId: string, itemId: string, signal: AbortSignal) => {
    const [schema, now] = await Promise.all([v2<CmsSchema>("cms.schema.read", {}, signal), v2<Current>("cms.release.current", {}, signal)]);
    const snapshot = now.snapshot;
    const collection: CmsCollection | undefined = schema.collections.find(({ id }) => id === collectionId);
    if (!collection) throw new ManagedCmsRequestError(404, "not_found");
    const draft = (await v2<{ item: CmsItemRevision }>("cms.items.read", { collectionId, itemId }, signal)).item;
    const same = (pin: { collectionId: string; itemId: string }) => pin.collectionId === collectionId && pin.itemId === itemId;
    const selected = (snapshot?.items ?? []).filter((pin) => !same(pin));
    const pins = await Promise.all(selected.map(async ({ revision, itemId: pinItem, collectionId: pinCollection, values }) => {
      if (snapshot?.schema.schemaRevision === draft.schemaRevision) return { revision, itemId: pinItem, collectionId: pinCollection };
      const current = (await v2<{ item: CmsItemRevision }>("cms.items.read", { collectionId: pinCollection, itemId: pinItem }, signal)).item;
      if (!snapshot || !cmsDraftMatchesPublishedValues(snapshot.schema, pinCollection, current.values, values)) throw new ManagedCmsRequestError(409, "version_conflict");
      return { revision: current.revision, itemId: pinItem, collectionId: pinCollection };
    }));
    const oldPath = snapshot?.items.find((pin) => same(pin))?.path ?? null;
    const redirects = redirectsForCmsRelease(snapshot?.redirects ?? [], oldPath, collectionPublicPath(collection, draft.values), true);
    const plan = (await v2<{ plan: Confirmation }>("cms.release.plan", { locale: now.locale, schemaRevision: draft.schemaRevision,
      routeTableRevision: now.routeTableRevision, expectedReleaseId: snapshot?.releaseId ?? null, items: pins, redirects }, signal)).plan;
    // 適用の識別は計画の operationId。別の操作キーは送らない（送るとサーバーが拒む）。
    await v2<{ status?: string }>("cms.release.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken }, signal);
  };
  const published = (item: CollectionItem) => item.status === "published" || item.status === "changed" || item.status === "publishing";

  return {
    loadSchema,

    async listItems({ collectionId }, signal) {
      try { return { status: "ready" as const, collectionId, items: await common.listCmsItems(collectionId, signal) }; }
      catch (error) { return mapped(error); }
    },

    async loadItem({ collectionId, itemId }, signal) { return read(collectionId, itemId, signal); },

    async saveDraft({ collectionId, itemId, version, values }, signal) {
      const signature = JSON.stringify(["save", collectionId, itemId, version, values]);
      try {
        await definitionFor(collectionId, signal);
        const result = await common.saveCmsItem({ siteId, collectionId, itemId }, version, operationId(signature), values, signal);
        settled(signature);
        const item = result.status === "saved" ? result.item : result.current;
        await resolveImages(collectionId, item, signal);
        return { status: result.status, item };
      } catch (error) {
        if (error instanceof EditingApiClientError && (error.status === 400 || error.status === 422)) {
          settled(signature);
          return { status: "invalid" as const, errors: validationErrors(error.details) };
        }
        if (error instanceof EditingApiClientError && typeof error.status === "number" && error.status < 500) settled(signature);
        return mapped(error);
      }
    },

    async publish({ collectionId, itemId, version, redirect, translate }, signal) {
      const signature = JSON.stringify(["publish", collectionId, itemId, version, redirect, translate]);
      try {
        const definition = await definitionFor(collectionId, signal);
        const published = await common.publishCmsItemNow({ siteId, collectionId, itemId }, version, operationId(signature), signal, redirect, translate);
        settled(signature);
        if (published.status === "conflict") return conflictWithLatest(collectionId, itemId, signal);
        // 公開はこの要求の中で完了する（#528）。応答の項目をそのまま使い、読み直さない。
        // 英語は公開の必須ではないので、英語を更新しなかったことは控えめな一文だけにする（訳がまだ無い項目では何も出さない）。
        const item = parseCollectionItem(published.item, definition);
        await resolveImages(collectionId, item, signal);
        // 英語を公開の後で自動で訳すときは、その一文（#909）。
        const queued = published.warnings.find(({ code }) => code === "translation-queued");
        const notice = queued ? queued.message : published.warnings.some(({ code }) => code !== "translation-missing") ? "英語は更新していません。" : "";
        return { status: published.status, item, ...(notice ? { notice } : {}) };
      } catch (error) {
        if (error instanceof EditingApiClientError && error.status === 422) {
          settled(signature);
          return { status: "invalid" as const, errors: validationErrors(error.details) };
        }
        return mapped(error);
      }
    },

    async createItem({ collectionId }, signal) {
      // 作れたと分かるまでは同じ操作 ID を使う（通信の失敗の後に押し直しても2件にしない）。
      const signature = JSON.stringify(["create", collectionId]);
      try {
        await definitionFor(collectionId, signal);
        const item = await common.createCmsItem(collectionId, operationId(signature), signal);
        settled(signature);
        return { status: "created" as const, item };
      } catch (error) { return mapped(error); }
    },

    /**
     * 英語の自動翻訳（#909）の状態。予約→処理待ち、実行中→翻訳中、失敗→再試行できる失敗。ほかは出さない（空）。
     * 予約の無い項目に「未翻訳」を出さない（画面は失敗のときだけ印を出す）。
     */
    async loadEnglishPublications({ collectionId, itemId }, signal) {
      const jobId = cmsLocalizationItemKey(collectionId, itemId);
      return englishPublications((await v2<{ job?: { state?: unknown } }>("cms.localization.jobs.read", { jobId }, signal)).job?.state, "ready");
    },

    loadPublicUrls({ collectionId, itemId }, signal) { return v2("cms.items.public-urls", { collectionId, itemId }, signal); },

    /** 失敗した公開後の翻訳をやり直す（要求の中で訳して公開する）。 */
    async retryEnglishPublications({ collectionId, itemId }, signal) {
      const itemKey = cmsLocalizationItemKey(collectionId, itemId), key = crypto.randomUUID();
      const result = await v2<{ job?: { state?: unknown } }>("cms.localization.items.translate", { itemKey, operationId: key }, signal, key);
      return englishPublications(result.job?.state, "accepted");
    },

    async unpublishNote({ collectionId, itemId }, signal) {
      const english = await v2<{ snapshot?: { items?: { collectionId?: unknown; itemId?: unknown }[] } | null }>("cms.localization.release.current", {}, signal);
      return english.snapshot?.items?.some((pin) => pin.collectionId === collectionId && pin.itemId === itemId) ? "英語のページも非公開になります。" : null;
    },

    async unpublish({ collectionId, itemId, version }, signal) {
      try {
        const before = await latest(collectionId, itemId, signal);
        if (!isItem(before)) return before;
        if (before.version !== version) return { status: "conflict" as const, item: before };
        await releaseWithout(collectionId, itemId, signal);
        const after = await latest(collectionId, itemId, signal);
        return isItem(after) ? { status: "saved" as const, item: after } : after;
      } catch (error) {
        if (error instanceof ManagedCmsRequestError && error.status === 409) return conflictWithLatest(collectionId, itemId, signal);
        return mapped(error);
      }
    },

    async remove({ collectionId, itemId, version }, signal) {
      try {
        const item = await latest(collectionId, itemId, signal);
        if (!isItem(item)) return item;
        if (item.version !== version) return { status: "conflict" as const, item };
        // 公開中なら先にサイトから外す（STUDIO と同じく、削除の1回でサイトからも消える）。
        if (published(item)) await releaseWithout(collectionId, itemId, signal);
        const [schema, now, draft] = await Promise.all([v2<CmsSchema>("cms.schema.read", {}, signal), v2<Current>("cms.release.current", {}, signal),
          v2<{ item: CmsItemRevision }>("cms.items.read", { collectionId, itemId }, signal)]);
        const signature = JSON.stringify(["remove", collectionId, itemId, draft.item.revision]);
        await v2("cms.items.remove", { collectionId, itemId, expectedRevision: draft.item.revision, locale: now.locale,
          contractVersion: 2, expectedSchemaRevision: schema.schemaRevision }, signal, operationId(signature));
        settled(signature);
        return { status: "removed" as const };
      } catch (error) {
        if (error instanceof ManagedCmsRequestError && error.status === 409) return conflictWithLatest(collectionId, itemId, signal);
        return mapped(error);
      }
    },

    async uploadAsset({ file }, signal) {
      const result = await assets.uploadAsset({ siteId, folderId: null, file, name: file.name || "image", mimeType: file.type, bytes: file.size, provider: "studio-upload" }, signal);
      if (result.status !== "uploaded") return { status: "rejected" as const, reason: result.reason === "type" || result.reason === "size" || result.reason === "permission" ? result.reason : "invalid" };
      return { status: "uploaded" as const, ...await chosen(result.asset, signal) };
    },

    ...(options.chooseAsset ? {
      async chooseAsset(_input: { readonly collectionId: string; readonly fieldKey: string }, signal: AbortSignal) {
        const asset = await options.chooseAsset!(signal);
        return asset ? { status: "chosen" as const, ...await chosen(asset, signal) } : { status: "cancelled" as const };
      }
    } : {}),

    // 本文への画像は、公開の素材の許可（CSP・素材 manifest）と合わせるまで受け付けない。画像は画像の欄から選ぶ。
    async uploadImage() { return { status: "rejected" as const, reason: "unsupported" as const }; },

    imageUrl(image: CollectionImageValue) {
      if (typeof image === "string") return image;
      return resolvedImages.get(assetKey(image)) ?? null;
    },

    previewUrl(collectionId, item) {
      const definition = definitions.get(collectionId);
      const path = definition ? collectionPublicPath(definition, item.values) : item.path;
      return livePreviewUrl ? managedLivePreviewPageUrl(livePreviewUrl, path) : null;
    },

    previewUnavailable(collectionId, item) {
      const definition = definitions.get(collectionId);
      const path = definition ? collectionPublicPath(definition, item.values) : item.path;
      if (!path) return { message: "アドレスが決まっていないため、プレビューを開けません。" };
      if (livePreviewUrl === undefined) return null;
      return livePreviewUrl ? null : {
        message: "公開前の見た目を確かめるには、ライブプレビューを有効にしてください。",
        ...(options.livePreviewSettingsHref ? { settingsHref: options.livePreviewSettingsHref } : {})
      };
    },

    isRichTextImageAllowed: (src: string) => src.startsWith("/") && !src.startsWith("//")
  } satisfies CollectionAdapter;
}

export type { CollectionValues };
