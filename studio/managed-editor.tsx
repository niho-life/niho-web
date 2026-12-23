import { defineBuilder } from "../src/builder.js";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { StudioPageEditor } from "./editor-performance.js";
import { parseResolvedAssets } from "../src/assets.js";
import { DocumentValidationError, parsePageDocument } from "../src/core.js";
import { pageScope } from "../src/css.js";
import { cmsId, parseCmsItemRevision, parseCmsSchema } from "../src/cms-v2-schema.js";
import { parseCmsPageBindings, resolveCmsPageBindings, type CmsImageOrigin } from "../src/cms-page-bindings.js";
import { cmsRichTextProjection, cmsRichTextText } from "./managed-cms-rich-text.js";
import { sameTarget } from "../src/editor-model.js";
import { createProjectEditorAdapter } from "../src/project-editor-adapter.js";
import { createEditingApiSiteSettingsFacade, createPageEditingApiClient, supportsPageNodeNames } from "../src/editing-client.js";
import { createBrowserRecoveryStore, parseRevisionPage, UnavailableRevisionError } from "../src/history.js";
import { siteFontFaceCss } from "../src/site-fonts.js";
import { siteFramePageCss } from "../src/site-frame.js";
import type { SiteStyles, SiteStylesVersion } from "../src/site-styles.js";
import { parseUsage } from "../src/component-session.js";
import { managedPageValidation } from "./managed-page-source.js";
import type {
  EditorAdapter, EditorCanvasPreviewProps, EditorPage, EditorPageChange, EditorReleaseWarning,
  EditorSaveResult, EditorSite, EditorSnapshot, EditorTarget
} from "../src/editor-types.js";
import { parseProjectSite, type Project } from "../src/projects.js";
import { MANAGED_EMBED_REF, managedBlockContracts, parseManagedEmbedSample, type ManagedEmbedSample } from "./managed-embed-contract.js";
import { ManagedEmbedCanvasContext, ManagedEmbedSamplesContext, managedEditorBlocks } from "./managed-embed-editor.js";
import { createManagedAssetLibrary } from "./managed-asset-library.js";
import { ManagedLivePreviewToolbarLink } from "./managed-live-preview-ui.js";

const VERSION = /^[^\u0000-\u001f\u007f]{1,200}$/u;
/** 結び付けの画面へ返る CMS の項目の上限。サーバーはサイトの全項目を返すので、サイトの項目数の上限（managed-cms-store の MAX_ITEMS）に合わせる。 */
const CMS_BINDING_ITEMS_MAX = 500;
const STRUCTURED_DATA_PRESETS = [
  { id: "profileOrganization", label: "団体の紹介", description: "CMS 詳細の項目を団体の紹介として出します。" },
  { id: "profilePerson", label: "人物の紹介", description: "CMS 詳細の項目を人物の紹介として出します。" },
  { id: "localBusiness", label: "店舗・事業所", description: "このページを事業所として出します。" },
  { id: "faqPage", label: "よくある質問", description: "本文の「開閉」から質問と回答を出します。" },
  { id: "place", label: "場所", description: "このページを場所として出します。" }
] as const;

class ManagedApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly failedUrl?: string, readonly failureMessage?: string, readonly failedPath?: string) { super(code); }
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("編集APIの応答が正しくありません。");
  return value as Record<string, unknown>;
}
function safeHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
}
async function api(path: string, method: "GET" | "POST" | "PUT", body: Record<string, unknown> | undefined, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(path, {
    method, signal, cache: "no-store", credentials: "same-origin",
    headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  if (!response.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) throw new ManagedApiError(503, "invalid_response");
  const value = await response.json() as unknown;
  if (!response.ok) {
    const source = record(value), code = typeof source.error === "string" ? source.error : "request_failed";
    throw new ManagedApiError(response.status, code, typeof source.failedUrl === "string" ? source.failedUrl : undefined,
      typeof source.message === "string" ? source.message : typeof source.reason === "string" ? source.reason : undefined,
      typeof source.path === "string" ? source.path : undefined);
  }
  return value;
}
function target(value: unknown): EditorTarget {
  const source = record(value);
  if (typeof source.siteId !== "string" || typeof source.pageId !== "string" || typeof source.locale !== "string") throw new Error("編集対象が正しくありません。");
  return { siteId: source.siteId, pageId: source.pageId, locale: source.locale };
}
function page(value: unknown): EditorPage {
  const source = record(value), checked = target(source);
  if (typeof source.title !== "string" || typeof source.path !== "string" || source.kind !== "page"
    || source.visibility !== "public" && source.visibility !== "private" || typeof source.published !== "boolean") throw new Error("ページ一覧が正しくありません。");
  const translationStatus = source.translationStatus === "untranslated" || source.translationStatus === "available" || source.translationStatus === "source-newer"
    ? source.translationStatus : undefined;
  const alternate = source.alternatePage === undefined ? undefined : record(source.alternatePage);
  if (alternate && (typeof alternate.pageId !== "string" || typeof alternate.locale !== "string")) throw new Error("対応するページが正しくありません。");
  return { ...checked, title: source.title, path: source.path, kind: "page", visibility: source.visibility, published: source.published,
    ...(alternate ? { alternatePage: { pageId: alternate.pageId as string, locale: alternate.locale as string } } : {}),
    ...(translationStatus ? { translationStatus } : {}) };
}
type Catalog = { readonly sites: readonly EditorSite[]; readonly pages: readonly EditorPage[];
  readonly version?: string; readonly versions?: ReadonlyMap<string, string> };
const pageKey = (target: EditorTarget) => `${target.pageId}/${target.locale}`;
function catalog(value: unknown): Catalog {
  const source = record(value);
  if (!Array.isArray(source.sites) || source.sites.length !== 1 || !Array.isArray(source.pages) || source.pages.length > 500) throw new Error("ページ一覧が正しくありません。");
  const siteSource = record(source.sites[0]);
  const site = parseProjectSite({ id: siteSource.id, name: siteSource.name, domains: siteSource.domains }, "catalog.sites[0]");
  if (site.domains.length === 0) throw new Error("サイト情報が正しくありません。");
  if (typeof source.version !== "string" || !VERSION.test(source.version)) throw new Error("ページ一覧の版が正しくありません。");
  const versions = new Map<string, string>();
  const pages = source.pages.map((entry) => {
    const parsed = page(entry), { version } = record(entry);
    if (typeof version !== "string" || !VERSION.test(version)) throw new Error("ページの版が正しくありません。");
    versions.set(pageKey(parsed), version);
    return parsed;
  });
  return { sites: [site], version: source.version, pages, versions };
}
function snapshot(source: Record<string, unknown>, checkedTarget: EditorTarget, shared: SiteStylesVersion): EditorSnapshot {
  const document = parsePageDocument(source.document, managedBlockContracts, managedPageValidation(shared.styles, shared.componentLibrary));
  if (document.siteId !== checkedTarget.siteId || document.pageId !== checkedTarget.pageId || document.locale !== checkedTarget.locale || typeof source.version !== "string" || !VERSION.test(source.version)) throw new Error("ページ文書が正しくありません。");
  if (!Array.isArray(source.releases) || source.releases.length > 50 || source.releases.some((entry) => {
    const item = record(entry); return !Number.isSafeInteger(item.revision) || Number(item.revision) < 1 || typeof item.label !== "string";
  })) throw new Error("公開履歴が正しくありません。");
  return { document, version: source.version, hasSavedDraft: source.hasSavedDraft === true, releases: source.releases as { revision: number; label: string }[],
    ...(source.cmsBindings === undefined ? {} : { cmsBindings: source.cmsBindings === null ? null : parseCmsPageBindings(source.cmsBindings, checkedTarget) }) };
}

type ManagedCanvasStyles = { readonly fontCss: string; readonly frame: SiteStyles["frame"] };
type ManagedPageEmbedSamples = { readonly target: EditorTarget; readonly samples: ReadonlyMap<string, ManagedEmbedSample> };

function pageEmbedSamples(value: unknown): ReadonlyMap<string, ManagedEmbedSample> {
  const samples = new Map<string, ManagedEmbedSample>();
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [refId, sample] of Object.entries(value)) {
      const parsed = parseManagedEmbedSample(sample);
      if (MANAGED_EMBED_REF.test(refId) && parsed) samples.set(refId, parsed);
    }
  }
  return samples;
}

export function createManagedEditorAdapter(initial: Catalog, project: Project, onCanvasStyles?: (styles: ManagedCanvasStyles) => void,
  onEmbedSamples?: (page: ManagedPageEmbedSamples) => void): EditorAdapter {
  let current = initial;
  const base = `/api/projects/${encodeURIComponent(project.id)}/sites/${encodeURIComponent(project.site.id)}/editor`;
  const editingApi = createPageEditingApiClient({ origin: typeof window === "undefined" ? "https://studio.invalid" : window.location.origin,
    siteId: project.site.id, basePath: "/api/edit/v1", credentials: "same-origin", preferLegacyDiscovery: true });
  type SiteStylesSnapshot = Awaited<ReturnType<typeof editingApi.readSiteStyles>>;
  let siteStylesRead: Promise<SiteStylesSnapshot> | undefined;
  let siteStylesCache: { readonly snapshot: SiteStylesSnapshot; readonly expiresAt: number } | undefined;
  const invalidateSiteStyles = () => { siteStylesRead = undefined; siteStylesCache = undefined; };
  const waitForSignal = <T,>(pending: Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (!signal) return pending;
    if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
    return new Promise((resolve, reject) => {
      const abort = () => { signal.removeEventListener("abort", abort); reject(new DOMException("Aborted", "AbortError")); };
      signal.addEventListener("abort", abort, { once: true });
      pending.then((value) => { signal.removeEventListener("abort", abort); resolve(value); }, (error) => {
        signal.removeEventListener("abort", abort); reject(error);
      });
    });
  };
  const readSiteStyles = (signal?: AbortSignal, refresh = false): Promise<SiteStylesSnapshot> => {
    if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
    if (!refresh && siteStylesCache && siteStylesCache.expiresAt > Date.now()) return waitForSignal(Promise.resolve(siteStylesCache.snapshot), signal);
    let pending = siteStylesRead;
    if (!pending) {
      pending = editingApi.readSiteStyles();
      siteStylesRead = pending;
      void pending.then((snapshot) => {
        if (siteStylesRead !== pending) return;
        siteStylesRead = undefined;
        siteStylesCache = { snapshot, expiresAt: Date.now() + 2000 };
        const { fonts, frame } = snapshot.draft.styles;
        const fontCss = (fonts ?? []).flatMap((face) => {
          // 公開と同じく HTTPS の配信元だけを使う。許可する配信元はエディターの CSP が制限する。
          const sources = face.sources.filter(({ url }) => /^https:\/\//iu.test(url));
          return sources.length ? [siteFontFaceCss({ ...face, sources })] : [];
        }).join("\n");
        onCanvasStyles?.({ fontCss, frame });
      }, () => { if (siteStylesRead === pending) invalidateSiteStyles(); });
    }
    return waitForSignal(pending, signal);
  };
  const sharedEditingApi = {
    ...editingApi,
    readSiteStyles,
    async editSiteStyles(input: Parameters<typeof editingApi.editSiteStyles>[0], signal?: AbortSignal) {
      try { return await editingApi.editSiteStyles(input, signal); }
      finally { invalidateSiteStyles(); }
    }
  };
  // 共通スタイルは下書きに保存し、右上の「公開」でサイトと一緒に公開する。スタイルだけの公開は置かない。
  const { publishSiteStyles: _publishSiteStyles, ...siteSettings } = createEditingApiSiteSettingsFacade(sharedEditingApi, project.site.id, { title: project.site.name, locale: "ja" });
  const readSharedDraft = async (siteId: string, signal: AbortSignal, refresh = false): Promise<SiteStylesVersion> => {
    if (siteId !== project.site.id) throw new Error("プロジェクト外のサイトは参照できません。");
    return (await readSiteStyles(signal, refresh)).draft;
  };
  const refresh = async (signal: AbortSignal) => { current = catalog(await api(`${base}/catalog`, "GET", undefined, signal)); return current; };
  const conflict = async <T,>(run: () => Promise<T>): Promise<T | { status: "conflict" }> => {
    try { return await run(); } catch (error) { if (error instanceof ManagedApiError && error.status === 409) return { status: "conflict" }; throw error; }
  };
  return {
    components: {
      nodeNames: true,
      async readLibrary(siteId, signal) {
        const { version, componentLibrary } = await readSharedDraft(siteId, signal, true);
        return { version, library: componentLibrary ?? { schemaVersion: 1, siteId, revision: 1, tokens: {}, components: [] } };
      },
      async saveLibrary(request, signal) {
        if (request.siteId !== project.site.id || request.library.siteId !== project.site.id) throw new Error("別サイトには保存できません。");
        const result = await sharedEditingApi.editSiteStyles({ expectedVersion: request.expectedVersion,
          edits: [{ type: "componentLibrary", value: request.library }] }, signal);
        if (result.status === "conflict") return result;
        if (result.status !== "saved" || !result.componentLibrary) throw new Error("コンポーネントを保存できませんでした。");
        return { status: "saved", version: result.version, revision: result.componentLibrary.revision };
      },
      async listUsage(siteId, signal) {
        if (siteId !== project.site.id) throw new Error("別サイトは参照できません。");
        const value = record(await api(base + "/component-usage", "GET", undefined, signal));
        const usage = parseUsage(value.usage, siteId);
        if (!usage) throw new Error("部品の使用状況を読み込めませんでした。");
        return usage;
      }
    },
    listSites: async () => current.sites.map((site) => ({ ...site, structuredData: STRUCTURED_DATA_PRESETS })),
    listPages: async (siteId, signal) => {
      if (siteId !== project.site.id) throw new Error("別サイトは参照できません。");
      return (await refresh(signal)).pages;
    },
    // フォームの完了ページの候補（#731）。同じ言語の、公開中の通常ページ。最終の判定は公開時にもう一度行う。
    listFormCompletionPages: async (target, signal) => {
      if (target.siteId !== project.site.id) throw new Error("別サイトは参照できません。");
      return (await refresh(signal)).pages.filter((page) => page.locale === target.locale && page.pageId !== target.pageId && page.kind === "page"
        && !!page.path && page.visibility !== "private" && page.published === true)
        .map((page) => ({ ...page, visibility: "public" as const, published: true }));
    },
    readDocument: async (input, signal) => {
      const [value, shared] = await Promise.all([
        api(`${base}/${encodeURIComponent(input.pageId)}`, "GET", undefined, signal), readSharedDraft(input.siteId, signal)
      ]);
      const source = record(value), page = snapshot(source, input, shared);
      if (onEmbedSamples && !signal.aborted) onEmbedSamples({ target: input, samples: pageEmbedSamples(source.embedSamples) });
      return page;
    },
    async listRevisions(request, signal) {
      if (request.target.siteId !== project.site.id) throw new Error("プロジェクト外の履歴は参照できません。");
      const query = request.cursor === undefined ? "" : `?cursor=${encodeURIComponent(request.cursor)}`;
      return parseRevisionPage(await api(`${base}/${encodeURIComponent(request.target.pageId)}/history${query}`, "GET", undefined, signal));
    },
    async readRevision(request, signal) {
      if (request.target.siteId !== project.site.id) throw new Error("プロジェクト外の履歴は参照できません。");
      const value = record(await api(`${base}/${encodeURIComponent(request.target.pageId)}/history-read`, "POST", { id: request.id }, signal).catch((error) => {
        if (error instanceof ManagedApiError && error.code === "revision_unavailable") throw new UnavailableRevisionError();
        throw error;
      }));
      const shared = await readSharedDraft(request.target.siteId, signal);
      const document = parsePageDocument(value.document, managedBlockContracts, managedPageValidation(shared.styles, shared.componentLibrary));
      if (document.siteId !== request.target.siteId || document.pageId !== request.target.pageId || document.locale !== request.target.locale) throw new Error("履歴の対象が一致しません。");
      return { document, siteStyles: shared.styles };
    },
    assetResolver: {
      async resolveAssets({ siteId, references }, signal) {
        if (siteId !== project.site.id) throw new Error("別サイトの素材は参照できません。");
        const value = record(await api(`/api/edit/v1/sites/${encodeURIComponent(siteId)}/operations/assets.resolve`, "POST", { references }, signal));
        return parseResolvedAssets(value.assets);
      }
    },
    // レイヤーの名前を変えられるかは、編集 API の discover（pages.name）で決める。GUI と niho-edit で同じ判定にする。
    async discoverPageNodeNames(target, signal) {
      if (target.siteId !== project.site.id) return false;
      const discovery = await editingApi.discover(signal);
      return supportsPageNodeNames(discovery, "pages.apply") || supportsPageNodeNames(discovery, "pages.save");
    },
    cmsBindings: {
      itemHref(target, { collectionId, itemId }) {
        if (target.siteId !== project.site.id) return undefined;
        const query = new URLSearchParams({ collection: collectionId, item: itemId });
        if (target.locale.toLowerCase().startsWith("en")) query.set("language", "en");
        return `/projects/${encodeURIComponent(project.id)}/sites/${encodeURIComponent(project.site.id)}/cms?${query}`;
      },
      async readListCanvas(input, signal) {
        const [raw, shared] = await Promise.all([
          api(`${base}/${encodeURIComponent(input.pageId)}/cms-list-data`, "GET", undefined, signal),
          readSharedDraft(input.siteId, signal)
        ]);
        const value = record(raw), schema = parseCmsSchema(value.schema);
        if (schema.siteId !== input.siteId || !Array.isArray(value.items) || value.items.length > CMS_BINDING_ITEMS_MAX) throw new Error("CMS の項目が正しくありません。");
        const items = value.items.map((item) => parseCmsItemRevision(item, schema));
        if (items.some(({ locale }) => locale !== input.locale)) throw new Error("CMS の言語が一致しません。");
        return (document, bindings) => {
          if (document.siteId !== input.siteId || document.pageId !== input.pageId || document.locale !== input.locale) return undefined;
          const origins = new Map<string, string>();
          const images = new Map<string, CmsImageOrigin>();
          let itemCount = 0;
          const projected = resolveCmsPageBindings(document, bindings, { schema, items, onList: (items) => { itemCount += items.length; } }, {
            blocks: managedBlockContracts, page: managedPageValidation(shared.styles, shared.componentLibrary), richText: cmsRichTextProjection({ released: false }),
            richTextText: cmsRichTextText({ released: false }),
            onRepeatedNode: (renderedId, templateId) => origins.set(renderedId, templateId),
            onBoundImage: (renderedId, origin) => images.set(renderedId, origin)
          });
          return projected ? { document: projected, origins, images, itemCount } : undefined;
        };
      },
      async read(input, signal) {
        const value = record(await api(`${base}/${encodeURIComponent(input.pageId)}/cms-bindings`, "GET", undefined, signal));
        const schema = parseCmsSchema(value.schema);
        if (schema.siteId !== input.siteId || !Array.isArray(value.items) || value.items.length > CMS_BINDING_ITEMS_MAX) throw new Error("CMS の項目が正しくありません。");
        const items = value.items.map((raw) => {
          const item = record(raw);
          if (typeof item.label !== "string" || item.label.length > 500) throw new Error("CMS の項目名が正しくありません。");
          return { collectionId: cmsId(item.collectionId, "collectionId"), itemId: cmsId(item.itemId, "itemId"),
            revision: cmsId(item.revision, "revision"), label: item.label };
        });
        return { schema, items };
      },
      async preview(input, signal) {
        const path = `${base}/${encodeURIComponent(input.target.pageId)}`;
        const body = { expectedVersion: input.expectedVersion, document: input.document, cmsBindings: input.cmsBindings,
          collectionId: input.item.collectionId, itemId: input.item.itemId, revision: input.item.revision };
        const plan = record(await api(path + "/cms-preview-plan", "POST", body, signal));
        if (typeof plan.previewId !== "string" || !/^token_[a-f0-9]{32}$/u.test(plan.previewId)) throw new Error("プレビューを開始できません。");
        const value = record(await api(path + "/cms-preview", "POST", { ...body, previewId: plan.previewId }, signal));
        const shared = await readSharedDraft(input.target.siteId, signal);
        const document = parsePageDocument(value.document, managedBlockContracts, { ...managedPageValidation(shared.styles, shared.componentLibrary), projected: true });
        if (document.siteId !== input.target.siteId || document.pageId !== input.target.pageId || document.locale !== input.target.locale) throw new Error("プレビューの対象が一致しません。");
        return document;
      }
    },
    saveDraft: (input, signal) => conflict(async () => {
      const value = record(await api(`${base}/${encodeURIComponent(input.target.pageId)}/draft`, "PUT", { expectedVersion: input.expectedVersion, document: input.document,
        ...(input.cmsBindings === undefined ? {} : { cmsBindings: input.cmsBindings }) }, signal).catch((error: unknown) => {
        // 文書の検査に落ちた位置と理由を、編集画面の保存の失敗に出す。
        if (error instanceof ManagedApiError && error.code === "validation_failed" && error.failedPath && error.failureMessage) throw new DocumentValidationError(error.failedPath, error.failureMessage);
        throw error;
      }));
      if (value.status !== "saved" || typeof value.version !== "string" || !VERSION.test(value.version) || !Number.isSafeInteger(value.revision)) throw new Error("保存結果が正しくありません。");
      return { status: "saved", version: value.version, revision: Number(value.revision) } satisfies EditorSaveResult;
    }) as Promise<EditorSaveResult>,
    pagePathEditable: true,
    pageChangeActions: ["create", "update", "visibility", "delete"],
    changePageNow: (change: EditorPageChange, signal: AbortSignal, pageVersion?: string) => conflict(async () => {
      if (change.action === "duplicate") throw new Error("このページ操作は利用できません。");
      const expectedVersion = change.action === "create" ? current.version : pageVersion ?? current.versions?.get(pageKey(change.target));
      if (!expectedVersion) return { status: "conflict" as const };
      const value = record(await api(`${base}/page-changes`, "POST", { expectedVersion, change }, signal));
      if (value.status !== "applied") throw new Error("ページ操作の結果が正しくありません。");
      return { status: "applied" as const, page: page(value.page) };
    }),
    ...siteSettings
  };
}

/** 未公開の変更の一覧が変わりうる書込み。終わったら（失敗でも）一覧を読み直す。 */
const PUBLICATION_WRITES = ["saveDraft", "applyOperations", "releaseSet", "changePageNow", "applyPageChange",
  "saveSiteSettings"] as const satisfies readonly (keyof EditorAdapter)[];
const PUBLICATION_REFRESH_DELAY_MS = 1_000;
export function notifyPublicationWrites(adapter: EditorAdapter, notify: () => void): EditorAdapter {
  const after = <T,>(write: (...args: never[]) => Promise<T>, owner: object) => async (...args: never[]) => {
    try { return await write.apply(owner, args); } finally { notify(); }
  };
  const wrapped: Record<string, unknown> = { ...adapter };
  for (const name of PUBLICATION_WRITES) {
    const write = adapter[name] as ((...args: never[]) => Promise<unknown>) | undefined;
    if (typeof write === "function") wrapped[name] = after(write, adapter);
  }
  if (adapter.components) wrapped.components = { ...adapter.components, saveLibrary: after(adapter.components.saveLibrary as (...args: never[]) => Promise<unknown>, adapter.components) };
  return wrapped as unknown as EditorAdapter;
}

type PublicationChange = { readonly kind: "page"; readonly pageId: string; readonly title: string; readonly path: string; readonly locale: string; readonly reason: string }
  | { readonly kind: "shared"; readonly id: string; readonly label: string; readonly appliesToAllPages: true };
type PublicationHistoryEntry = { readonly releaseId: string; readonly createdAt: string; readonly actorName: string | null;
  readonly changedPaths: readonly string[] | null; readonly changedPathCount: number | null; readonly current: boolean };
type PublicationPageName = { readonly path: string; readonly title: string };

const PAGE_CHANGE_LABELS: Readonly<Record<string, string>> = { new: "新しいページ", draft: "内容を変更", path: "URL を変更", visibility: "公開・非公開を変更" };
const PUBLICATION_SHARED_IDS = new Set(["public-policy", "public-domain", "site-styles", "redirects", "cms-schema"]);
/** 言語コードをスタッフが読める名前にする（ja → 日本語）。 */
export function publicationLocaleLabel(locale: string): string {
  if (locale === "ja") return "日本語";
  if (locale === "en") return "英語";
  try { return new Intl.DisplayNames(["ja"], { type: "language" }).of(locale) ?? locale; } catch { return locale; }
}
/** 未公開の変更の1行の補足（「英語・内容を変更」など）。 */
export function publicationChangeDetail(change: PublicationChange): string {
  if (change.kind === "shared") return "全ページに反映";
  return [publicationLocaleLabel(change.locale), PAGE_CHANGE_LABELS[change.reason] ?? "内容を変更"].join("・");
}
/** パスに当たるページ名。独自ドメインの無いサイトは共有配信の `/s/<slug>` が付くので、外して引き直す。 */
export function publicationPageTitle(path: string, pages: readonly PublicationPageName[]): string | undefined {
  const exact = pages.find((page) => page.path === path)?.title;
  if (exact !== undefined) return exact;
  const shared = /^\/s\/[^/]+(\/.*)?$/u.exec(path);
  return shared ? pages.find((page) => page.path === (shared[1] || "/"))?.title : undefined;
}
/** 公開履歴の1件で変わった URL を、ページ名と CMS の項目の件数にまとめる（URL を並べない）。 */
export function publicationHistorySummary(release: Pick<PublicationHistoryEntry, "changedPaths" | "changedPathCount">,
  pages: readonly PublicationPageName[]): string {
  if (release.changedPathCount === null) return "変更の記録がありません";
  if (release.changedPathCount === 0) return "変更なし";
  const titled = (release.changedPaths ?? []).map((path) => publicationPageTitle(path, pages));
  const named = [...new Set(titled.flatMap((title) => title ?? []))];
  const others = release.changedPathCount - titled.filter((title) => title !== undefined).length;
  const parts: string[] = [];
  if (named.length) parts.push(named.slice(0, 3).join("、") + (named.length > 3 ? ` ほか${named.length - 3}ページ` : ""));
  if (others > 0) parts.push(`${named.length ? "ほかに " : ""}CMS の項目など ${others}件`);
  return parts.join("・");
}

/**
 * 右上の「公開」。押すと未公開の変更の一覧と「公開する」を出し、確定でサイトの公開（site.publish）を呼ぶ。
 * CMS の項目は CMS の画面で項目ごとに公開する。`hold` は、未保存の編集など、今は公開できない理由。
 */
export function ManagedPublicationPanel({ siteId, catalogPath, writes, hold, currentTarget }: { readonly siteId: string; readonly catalogPath: string;
  readonly writes: EventTarget; readonly hold?: string | undefined; readonly currentTarget?: { readonly pageId: string; readonly locale: string } | null }) {
  const panel = useRef<HTMLDetailsElement>(null);
  const [pageNames, setPageNames] = useState<readonly PublicationPageName[]>([]);
  const [changes, setChanges] = useState<readonly PublicationChange[]>([]);
  const [version, setVersion] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const initializedSelection = useRef(false);
  const [previewLink, setPreviewLink] = useState<{ readonly url: string; readonly expiresAt: string;
    readonly affectedUrls: readonly string[]; readonly warnings: readonly EditorReleaseWarning[]; readonly version: string } | null>(null);
  const [history, setHistory] = useState<{ readonly currentReleaseId: string | null; readonly releases: readonly PublicationHistoryEntry[] }>({ currentReleaseId: null, releases: [] });
  const [message, setMessage] = useState("");
  const [publicationResult, setPublicationResult] = useState<{ readonly urls: readonly string[]; readonly elapsedMs: number;
    readonly warnings: readonly EditorReleaseWarning[]; readonly undoReleaseId: string | null } | null>(null);
  const [busy, setBusy] = useState<"publish" | "preview" | "rollback" | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  useEffect(() => {
    if (busy !== "publish" && busy !== "preview") return;
    const startedAt = performance.now();
    const timer = window.setInterval(() => setElapsedSeconds(Math.floor((performance.now() - startedAt) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);
  const endpoint = `/api/edit/v1/sites/${encodeURIComponent(siteId)}/operations`;
  const refresh = async (signal: AbortSignal): Promise<{ readonly version: string; readonly changes: readonly PublicationChange[] }> => {
    const value = record(await api(`${endpoint}/site.publication-changes`, "GET", undefined, signal));
    if (typeof value.version !== "string" || !Array.isArray(value.changes) || value.changes.length > 1003) throw new Error("未公開変更の一覧が正しくありません。");
    const next = value.changes.map((raw): PublicationChange | null => {
      const change = record(raw);
      const locale = change.kind === "page" ? record(change.target).locale : undefined;
      const target = change.kind === "page" ? record(change.target) : undefined;
      if (change.kind === "page" && typeof change.title === "string" && typeof change.path === "string" && typeof target?.pageId === "string"
        && typeof locale === "string" && locale.length <= 35 && typeof change.reason === "string")
        return { kind: "page", pageId: target.pageId, title: change.title, path: change.path, locale, reason: change.reason };
      if (change.kind === "shared" && typeof change.id === "string" && PUBLICATION_SHARED_IDS.has(change.id)
        && typeof change.label === "string" && change.appliesToAllPages === true)
        return { kind: "shared", id: change.id, label: change.label, appliesToAllPages: true };
      if (change.kind === "shared" && typeof change.id === "string") return null;
      // 知らない種類の変更（新しいサーバーが足したもの）は一覧に出さない。
      if (typeof change.kind === "string" && change.kind !== "page" && change.kind !== "shared") return null;
      throw new Error("未公開変更の一覧が正しくありません。");
    }).filter((change): change is PublicationChange => change !== null);
    setPreviewLink(null);
    setChanges(next);
    setVersion(value.version);
    const key = (change: PublicationChange) => change.kind === "page" ? `page:${change.pageId}:${change.locale}` : `shared:${change.id}`;
    const existing = new Set(next.map(key));
    const current = !initializedSelection.current && next.find((change) => change.kind === "page"
      && change.pageId === currentTarget?.pageId && change.locale === currentTarget?.locale);
    if (current) initializedSelection.current = true;
    setSelected((previous) => new Set(current ? [key(current)] : [...previous].filter((entry) => existing.has(entry))));
    return { version: value.version, changes: next };
  };
  const refreshHistory = async (signal: AbortSignal) => {
    const value = record(await api(`${endpoint}/site.publication-history`, "GET", undefined, signal));
    if (value.currentReleaseId !== null && typeof value.currentReleaseId !== "string"
      || !Array.isArray(value.releases) || value.releases.length > 50) throw new Error("公開履歴が正しくありません。");
    const releases = value.releases.map((raw): PublicationHistoryEntry => {
      const release = record(raw);
      if (typeof release.releaseId !== "string" || typeof release.createdAt !== "string"
        || !Number.isFinite(Date.parse(release.createdAt))
        || release.actorName !== null && typeof release.actorName !== "string"
        || release.changedPaths !== null && (!Array.isArray(release.changedPaths) || release.changedPaths.length > 100
          || release.changedPaths.some((path) => typeof path !== "string" || path.length > 512))
        || release.changedPathCount !== null && (!Number.isSafeInteger(release.changedPathCount) || Number(release.changedPathCount) < 0)
        || typeof release.current !== "boolean") throw new Error("公開履歴が正しくありません。");
      return { releaseId: release.releaseId, createdAt: release.createdAt, actorName: release.actorName,
        changedPaths: release.changedPaths as string[] | null, changedPathCount: release.changedPathCount as number | null, current: release.current };
    });
    const next = { currentReleaseId: value.currentReleaseId as string | null, releases };
    setHistory(next);
    return next;
  };
  useEffect(() => {
    initializedSelection.current = false;
    setSelected(new Set());
    setPreviewLink(null);
    setMessage("");
    const controller = new AbortController();
    void Promise.all([refresh(controller.signal), refreshHistory(controller.signal)])
      .catch(() => setMessage("未公開変更または公開履歴を読み込めませんでした。"));
    return () => controller.abort();
  }, [siteId, currentTarget?.pageId, currentTarget?.locale]);
  // 編集画面での保存・公開・ページ操作のあと、件数と履歴を読み直す（続けて保存しても1回にまとめる）。
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void Promise.all([refresh(controller.signal), refreshHistory(controller.signal)]).catch(() => undefined);
      }, PUBLICATION_REFRESH_DELAY_MS);
    };
    writes.addEventListener("change", changed);
    return () => { writes.removeEventListener("change", changed); controller.abort(); if (timer !== undefined) clearTimeout(timer); };
  }, [siteId, writes, currentTarget?.pageId, currentTarget?.locale]);
  // 公開履歴の URL をページ名で出すため、開いたときにページの一覧を読む。読めなければ件数だけを出す。
  const refreshPageNames = async (signal: AbortSignal) => {
    const value = record(await api(catalogPath, "GET", undefined, signal));
    if (!Array.isArray(value.pages)) return;
    setPageNames(value.pages.flatMap((raw) => {
      const page = record(raw);
      return typeof page.path === "string" && typeof page.title === "string" && page.title ? [{ path: page.path, title: page.title }] : [];
    }));
  };
  // 開いた面は、外を押すか Esc で閉じる。
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const element = panel.current;
      if (element?.open && event.target instanceof Node && !element.contains(event.target)) element.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      const element = panel.current;
      if (event.key !== "Escape" || !element?.open || !element.contains(document.activeElement)) return;
      element.open = false;
      element.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, []);
  const publish = async () => {
    if (busy || hold || !version || !selected.size) return;
    const startedAt = performance.now();
    // 見せた一覧の版で公開する。一覧が後から変わっていれば、公開せずに一覧を読み直す。
    const shown = { version, changes, selected: new Set(selected) };
    setBusy("publish"); setMessage(""); setPublicationResult(null);
    setElapsedSeconds(0);
    const controller = new AbortController();
    try {
      const previousHistory = await refreshHistory(controller.signal);
      const selection = { scope: "selection", pages: shown.changes.flatMap((change) => change.kind === "page" && shown.selected.has(`page:${change.pageId}:${change.locale}`)
        ? [{ pageId: change.pageId, locale: change.locale }] : []), shared: shown.changes.flatMap((change) => change.kind === "shared" && shown.selected.has(`shared:${change.id}`) ? [change.id] : []) };
      const value = record(await api(`${endpoint}/site.publish`, "POST", { expectedVersion: shown.version, ...selection }, controller.signal));
      if (value.status === "conflict") setMessage("変更が同時に更新されました。一覧を確認してください。");
      else if (value.status === "failed" && typeof value.failedUrl === "string" && typeof value.message === "string")
        setMessage(`${value.failedUrl} の生成に失敗しました。${value.message}`);
      else if (value.status === "released" && Array.isArray(value.urls) && value.urls.length <= 1000
        && value.urls.every((url) => typeof url === "string" && url.length <= 2048 && /^https:\/\//u.test(url))
        && Number.isSafeInteger(value.elapsedMs) && Number(value.elapsedMs) >= 0 && Number(value.elapsedMs) <= 600_000
        && Array.isArray(value.warnings) && value.warnings.length <= 100 && value.warnings.every((warning) => {
          if (!warning || typeof warning !== "object" || Array.isArray(warning)) return false;
          const entry = warning as Record<string, unknown>;
          // 知らない code の警告も、message をそのまま出す。
          return typeof entry.code === "string" && entry.code.length > 0 && entry.code.length <= 80
            && typeof entry.message === "string" && entry.message.length <= 1000;
        })) {
        const urls = value.urls as string[], elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));
        const warnings: EditorReleaseWarning[] = (value.warnings as Record<string, string>[]).map(({ code, message }) => ({ code: code!, message: message! }));
        setPublicationResult({ urls, elapsedMs, warnings, undoReleaseId: urls.length ? previousHistory.currentReleaseId : null });
        if (currentTarget && shown.selected.has(`page:${currentTarget.pageId}:${currentTarget.locale}`)) initializedSelection.current = false;
        setMessage(`${shown.selected.size}件の変更を公開しました。${warnings.length ? `SEO の注意が ${warnings.length}件あります。` : ""}`);
      }
      else throw new Error("公開結果が正しくありません。");
      await refresh(controller.signal);
      await refreshHistory(controller.signal);
    } catch (error) {
      // 直せば公開できる入力の問題（CMS の定義の変更で移せない値など）は、その理由を出す。
      setMessage(error instanceof ManagedApiError && error.status === 409
        ? "未公開の変更の一覧が更新されました。一覧を確認してから、もう一度公開してください。"
        : error instanceof ManagedApiError && error.status === 422 && error.failureMessage
          ? `公開できませんでした。${error.failureMessage}`
          : "変更を公開できませんでした。時間をおいて再読込してください。");
      await refresh(controller.signal).catch(() => undefined);
    } finally { setBusy(null); }
  };
  const preview = async () => {
    if (busy || hold || !version || !selected.size) return;
    const shown = { version, changes, selected: new Set(selected) };
    setBusy("preview"); setMessage(""); setPreviewLink(null);
    setElapsedSeconds(0);
    const controller = new AbortController();
    try {
      const selection = { scope: "selection", pages: shown.changes.flatMap((change) => change.kind === "page" && shown.selected.has(`page:${change.pageId}:${change.locale}`)
        ? [{ pageId: change.pageId, locale: change.locale }] : []), shared: shown.changes.flatMap((change) => change.kind === "shared" && shown.selected.has(`shared:${change.id}`) ? [change.id] : []) };
      const value = record(await api(`${endpoint}/site.publication-preview`, "POST", { expectedVersion: shown.version, ...selection }, controller.signal));
      const warnings = Array.isArray(value.warnings) ? value.warnings.flatMap((raw): EditorReleaseWarning[] => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
        const warning = raw as Record<string, unknown>;
        return typeof warning.code === "string" && !!warning.code && warning.code.length <= 80
          && typeof warning.message === "string" && warning.message.length <= 1000 ? [{ code: warning.code, message: warning.message }] : [];
      }) : [];
      if (!safeHttpsUrl(value.url)
        || typeof value.expiresAt !== "string" || !Number.isFinite(Date.parse(value.expiresAt))
        || !Array.isArray(value.affectedUrls) || value.affectedUrls.length > 1000 || value.affectedUrls.some((url) => !safeHttpsUrl(url))
        || !Array.isArray(value.warnings) || value.warnings.length > 100 || warnings.length !== value.warnings.length)
        throw new Error("プレビュー結果が正しくありません。");
      setPreviewLink({ version: shown.version, url: value.url, expiresAt: value.expiresAt, affectedUrls: value.affectedUrls as string[], warnings });
      setMessage("選択内容のプレビューを作成しました。新しいタブで確認できます。");
    } catch (error) {
      setMessage(error instanceof ManagedApiError && error.status === 409
        ? "変更が同時に更新されました。一覧を確認してからプレビューを作り直してください。"
        : error instanceof ManagedApiError && error.status === 422 && error.failureMessage ? `プレビューを作成できませんでした。${error.failureMessage}`
          : "プレビューを作成できませんでした。時間をおいて再試行してください。");
      await refresh(controller.signal).catch(() => undefined);
    } finally { setBusy(null); }
  };
  const rollback = async (releaseId: string) => {
    if (busy || !history.currentReleaseId || releaseId === history.currentReleaseId) return;
    setBusy("rollback"); setMessage("");
    const controller = new AbortController();
    try {
      const current = await refreshHistory(controller.signal);
      if (!current.currentReleaseId || current.currentReleaseId === releaseId) { setMessage("現在の公開版はすでに切り替わっています。"); return; }
      const result = record(await api(`${endpoint}/site.publication-rollback`, "POST",
        { expectedVersion: current.currentReleaseId, releaseId }, controller.signal));
      let rolledBack = false;
      if (result.status === "conflict") setMessage("公開版が同時に更新されました。履歴を確認してください。");
      else if (result.status === "rolled_back" && result.releaseId === releaseId) {
        rolledBack = true;
        setPublicationResult(null);
        setMessage("選んだ公開版に戻しました。");
      } else throw new Error("公開版を戻せませんでした。");
      const refreshed = await Promise.allSettled([refreshHistory(controller.signal), refresh(controller.signal)]);
      if (rolledBack && refreshed.some(({ status }) => status === "rejected")) {
        setMessage("選んだ公開版に戻しました。画面の再読み込みに失敗しました。再読込してください。");
      }
    } catch (error) {
      setMessage(error instanceof ManagedApiError && error.status === 409
        ? "公開版が同時に更新されました。履歴を確認してください。"
        : "公開版を戻せませんでした。時間をおいて再読込してください。");
      await refreshHistory(controller.signal).catch(() => undefined);
    } finally { setBusy(null); }
  };
  const pageTitle = (url: string) => {
    let path = url;
    try { path = new URL(url).pathname; } catch { /* URL でなければそのまま */ }
    return publicationPageTitle(path, pageNames) ?? path;
  };
  return <details ref={panel} className="studio-publication-panel is-publish" onToggle={(event) => {
      if (event.target !== event.currentTarget || !event.currentTarget.open) return;
      const controller = new AbortController();
      setMessage("");
      void Promise.all([refresh(controller.signal), refreshHistory(controller.signal)])
        .catch(() => setMessage("未公開の変更または公開履歴を読み込めませんでした。"));
      void refreshPageNames(controller.signal).catch(() => undefined);
    }}>
    <summary aria-label={changes.length ? `公開（未公開の変更 ${changes.length}件）` : "公開"}>公開{changes.length > 0 && <span className="studio-publication-mark">{changes.length}</span>}</summary>
    <div className="studio-publication-popover" role="group" aria-label="未公開の変更と公開履歴">
      {changes.length ? <>
        <label className="studio-publication-select-all"><input type="checkbox" disabled={!!busy} checked={selected.size === changes.length}
          onChange={(event) => { initializedSelection.current = true; setPreviewLink(null); setMessage(""); setSelected(event.currentTarget.checked
            ? new Set(changes.map((change) => change.kind === "page" ? `page:${change.pageId}:${change.locale}` : `shared:${change.id}`)) : new Set()); }} />すべて選択</label>
        <ul className="studio-publication-changes" aria-label="未公開の変更">{changes.map((change) => {
          const key = change.kind === "page" ? `page:${change.pageId}:${change.locale}` : `shared:${change.id}`;
          return <li key={key}><label><input type="checkbox" disabled={!!busy} checked={selected.has(key)} onChange={(event) => {
            const checked = event.currentTarget.checked;
            initializedSelection.current = true;
            setPreviewLink(null); setMessage(""); setSelected((current) => { const next = new Set(current); if (checked) next.add(key); else next.delete(key); return next; });
          }} /><span><strong>{change.kind === "shared" ? change.label : change.title}</strong>
            <span>{change.kind === "page" ? `${change.path}・${publicationChangeDetail(change)}` : publicationChangeDetail(change)}</span></span></label></li>;
        })}</ul></> : <p>未公開の変更はありません。</p>}
      <div className="studio-publication-actions">
        <button className="studio-secondary" type="button" aria-busy={busy === "preview"} disabled={!!busy || !version || !selected.size || !!hold} onClick={() => void preview()}>
          {busy === "preview" ? <><span className="studio-spinner" aria-hidden="true" />準備中…</> : "選択内容をプレビュー"}
        </button>
        <button className="studio-publication-publish" type="button" aria-busy={busy === "publish"} disabled={!!busy || !version || !selected.size || !!hold} onClick={() => void publish()}>
          {busy === "publish" ? <><span className="studio-spinner" aria-hidden="true" />公開中…</> : `選択した${selected.size}件を公開`}
        </button>
      </div>
      {previewLink && previewLink.version === version && <div className="studio-publication-preview-link"><a href={previewLink.url} target="_blank" rel="noreferrer">選択内容のプレビューを新しいタブで開く</a>
        <small>{new Date(previewLink.expiresAt).toLocaleString("ja-JP")}まで</small>
        <details><summary>反映するURL（{previewLink.affectedUrls.length}件）</summary>
          {previewLink.affectedUrls.length > 0 && <ul>{previewLink.affectedUrls.map((url) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{pageTitle(url)}</a></li>)}</ul>}
          {previewLink.warnings.length > 0 && <ul>{previewLink.warnings.map((warning, index) => <li key={`${warning.code}:${index}`}>{warning.message}</li>)}</ul>}
        </details></div>}
      {hold && <p className="studio-publication-hold">{hold}</p>}
      {(busy === "publish" || busy === "preview") && !message && <div className="studio-publication-note">
        <p role="status">{busy === "publish" ? "公開ページを準備しています。準備が完了すると公開先に反映されます。" : "プレビューを準備しています。"}</p>
        <progress aria-label={busy === "publish" ? "公開処理中" : "プレビューの準備中"} /> <span>経過時間 {elapsedSeconds} 秒</span>
      </div>}
      {message && <p role="status">{message}</p>}
      {publicationResult && (publicationResult.urls.length > 0 || publicationResult.warnings.length > 0) && <details>
        <summary>公開したページ{publicationResult.warnings.length ? "と SEO の注意" : ""}（{publicationResult.urls.length}件・{(publicationResult.elapsedMs / 1000).toFixed(1)}秒）</summary>
        <ul className="studio-publication-changes">{publicationResult.urls.map((url) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{pageTitle(url)}</a></li>)}</ul>
        {publicationResult.warnings.length > 0 && <ul>{publicationResult.warnings.map((warning, index) => <li key={`${warning.code}:${index}`}>{warning.message}</li>)}</ul>}
        {publicationResult.undoReleaseId && <button className="studio-secondary" type="button" disabled={!!busy} onClick={() => void rollback(publicationResult.undoReleaseId!)}>元に戻す</button>}
      </details>}
      <details className="studio-publication-history">
        <summary>公開履歴 {history.releases.length}件</summary>
        {history.releases.length ? <ol>{history.releases.map((release) => <li key={release.releaseId}>
          <p className="studio-publication-history-head">
            <strong>{new Date(release.createdAt).toLocaleString("ja-JP", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</strong>
            <span>{release.actorName ?? "実行者の記録なし"}</span>
            {release.current && <span className="studio-publication-current">公開中</span>}
          </p>
          <p>{publicationHistorySummary(release, pageNames)}</p>
          {!release.current && <button className="studio-secondary" type="button" disabled={!!busy || !history.currentReleaseId}
            onClick={() => void rollback(release.releaseId)}>{busy ? "処理中…" : "この版に戻す"}</button>}
        </li>)}</ol> : <p>公開履歴はありません。</p>}
      </details>
    </div>
  </details>;
}

/** Studio 内サイトのフォームは、メールで通知できる欄だけを出す（#731）。ファイル・パスワード・検索・確認入力と、それを含む Form3 は外す。 */
const MANAGED_BUILDER = defineBuilder({ omitInsertions: ["form-3", "form-file", "form-password", "form-search", "form-confirm"] });

const CanvasStyles = createContext<ManagedCanvasStyles | undefined>(undefined);
function ManagedCanvasPreview({ children, document, mode }: EditorCanvasPreviewProps) {
  const styles = useContext(CanvasStyles), forms = useContext(ManagedEmbedSamplesContext);
  const scope = `[data-nw-scope="${pageScope(document)}"]`;
  const liveForms = mode !== "history" && forms?.target && sameTarget(forms.target, document)
    ? { samples: forms.samples, target: forms.target } : undefined;
  return <ManagedEmbedCanvasContext.Provider value={liveForms}>
    <style>{(styles?.fontCss ?? "") + siteFramePageCss(document, styles?.frame, scope)}</style>{children}
  </ManagedEmbedCanvasContext.Provider>;
}

export function ManagedEditor({ project, actorId }: { readonly project: Project; readonly actorId: string }) {
  const writes = useMemo(() => new EventTarget(), []);
  const [canvasStyles, setCanvasStyles] = useState<{ siteId: string; styles: ManagedCanvasStyles }>();
  const [formSamples, setFormSamples] = useState<ManagedPageEmbedSamples>();
  const adapter = useMemo(() => {
    const initial = { sites: [{ id: project.site.id, name: project.site.name, domains: project.site.domains }], pages: [] };
    const managed = createManagedEditorAdapter(initial, project, (styles) => setCanvasStyles({ siteId: project.site.id, styles }), setFormSamples);
    return notifyPublicationWrites(createProjectEditorAdapter(managed, project), () => writes.dispatchEvent(new Event("change")));
  }, [project, writes]);
  const recovery = useMemo(() => createBrowserRecoveryStore({ scope: actorId }), [actorId]);
  const base = `/api/projects/${encodeURIComponent(project.id)}/sites/${encodeURIComponent(project.site.id)}/editor`;
  const blocks = useMemo(() => managedEditorBlocks(base, (target, refId, sample) => {
    setFormSamples((page) => {
      if (!page || !sameTarget(page.target, target)) return page;
      const samples = new Map(page.samples);
      samples.set(refId, sample);
      return { target, samples };
    });
  }), [base]);
  const assets = useMemo(() => createManagedAssetLibrary(project.site.id), [project.site.id]);
  return <main className="studio-editor studio-managed-editor"><CanvasStyles.Provider value={canvasStyles?.siteId === project.site.id ? canvasStyles.styles : undefined}>
    <ManagedEmbedSamplesContext.Provider value={formSamples}>
      <StudioPageEditor adapter={adapter} blocks={blocks} assets={assets} builder={MANAGED_BUILDER} siteSettingsInDashboard enableUrlEmbeds autosave recovery={recovery} previewComponent={ManagedCanvasPreview}
        toolbarStart={<a href={`/projects/${encodeURIComponent(project.id)}/sites/${encodeURIComponent(project.site.id)}`}>ダッシュボード</a>}
        publishControl={({ hold, target }) => <ManagedPublicationPanel siteId={project.site.id} catalogPath={`${base}/catalog`} writes={writes} hold={hold} currentTarget={target} />}
        toolbarAction={({ pagePath }) => <ManagedLivePreviewToolbarLink siteId={project.site.id} path={pagePath} />} />
    </ManagedEmbedSamplesContext.Provider>
  </CanvasStyles.Provider></main>;
}
