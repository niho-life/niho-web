import {
  CMS_V2_OPERATIONS, checkCmsReleaseApply, checkCmsSchemaApply, checkCmsWriteVersion,
  cmsLegacyCollections, cmsRoleCapabilities, cmsWorkspaceItem, discoverCmsContract, parseCmsApplyInput,
  parseCmsDraftWrite, parseCmsReleaseInput, parseCmsSchemaPlanInput,
  planCmsMigrationWithRouteTables, planCmsRelease,
  cmsLocalizationItemKey, cmsLocalizationStatus, collectCmsLocalizationUnits, materializeCmsLocalizedItem, STUDIO_CMS_LOCALIZATION_OPTIONS,
  createCmsLocalizationOverlay, editCmsLocalizedValue, parseCmsLocalizationItemKey, parseCmsLocalizationOverlay,
  reviewCmsLocalizedValue, type CmsItemRevision, type CmsLocalizationOverlay, type CmsSchema,
  type CmsCollection, type CmsMigrationDraft, type CmsProblem, type CmsReleaseInput, type CmsReleaseProposal, type CmsRouteBoundMigration,
  type CmsPublicAsset, type CmsReleaseContext, type CmsReleaseSnapshot, type CmsV2Operation
} from "../src/cms-v2.js";
import { parseEditingLocalizationInput } from "../src/editing-localization.js";
import { cmsCollection, cmsId, cmsItemKey, parseCmsValues } from "../src/cms-v2-schema.js";
import { cmsDetailBasePath, cmsPageBindingProblems, parseCmsPageBindings } from "../src/cms-page-bindings.js";
import { readPageSource, type PageSourceRow } from "./managed-page-source.js";
import { readManagedSiteStyles } from "./managed-site-styles.js";
import { assetKey, type AssetReference } from "../src/assets.js";
import { collectionPublicPath, isDisplayableImageUrl, parseCollectionValues, type CollectionItem, type CollectionValues } from "../src/collection-model.js";
import { DocumentValidationError, keys, record } from "../src/validation-utils.js";
import { OPERATION_KEY_HEADER, UUID_V4 } from "../src/studio-cli-auth.js";
import { MANAGED_CMS_EXTRA_OPERATIONS } from "../src/managed-cms-operations.js";
import {
  CmsStore, MAX_BODY, MAX_ITEMS, MAX_REDIRECTS, MAX_RELEASE_BODY, MAX_RETAINED_BYTES, MAX_SNAPSHOT, blobSize, cmsPathReserved, dateNow, digest,
  iso, itemBlobKey, localizationBlobKey, nowSeconds, opaque, type CmsCapability, type CmsScope, type ItemMeta, type Site
} from "./managed-cms-store.js";
import { collectionPath, localizationReleaseContext, planCmsDraftRelease, previewContent, releaseContext } from "./managed-cms-release.js";
import { cmsLocalizedSchema, cmsLocalizationBlockingFieldIds, cmsLocalizationItem, cmsLocalizationOverview, cmsLocalizationReady, cmsLocalizationSummary, cmsLocalizationTargetLocale, type CmsLocalizationView } from "./managed-cms-localization.js";
import { cmsDraftMatchesPublishedValues, cmsSameValueShape } from "./managed-cms-model.js";
import { managedCmsPublicationBase, managedRegistration, publishCmsRelease, type CmsReleasePublication } from "./managed-sites.js";
import { managedCmsDetailRoutes, managedCmsItemRouteKey, managedPagePublicationFailureReason } from "./managed-page-publication.js";
import { resolvePublicationBase } from "./managed-publication-commit.js";
import { editionPageKey, readPublishedEdition, type PublishedEdition } from "./managed-edition.js";
import {
  CMS_TRANSLATION_QUEUED_MESSAGE, cmsTranslationJobView, endCmsTranslationJob, queueCmsTranslation, readCmsTranslationJob, saveCmsAutoTranslate,
  translateCmsItemNow
} from "./managed-cms-auto-translate.js";

const PLAN_TTL = 10 * 60;
const PREVIEW_TTL = 5 * 60;
const LIST_SIZE = 10;
const MAX_ITEM_SAVE_BODY = 128 * 1024;
const VERSION_HEADER = "X-Studio-CMS-Version";
const LEGACY = {
  "cms.schema": ["GET", "cms.read", 0],
  "cms.list": ["GET", "cms.read", 1],
  "cms.read": ["GET", "cms.read", 2],
  "cms.create": ["POST", "cms.edit", 1],
  "cms.save": ["PUT", "cms.edit", 2],
  "cms.publish-now": ["POST", "cms.publish", 2],
  "cms.operation-status": ["GET", "cms.read", 1]
} as const;
type LegacyOp = keyof typeof LEGACY;
type Operation = CmsV2Operation | keyof typeof MANAGED_CMS_EXTRA_OPERATIONS;
const MUTATIONS = new Set<Operation>([
  "cms.items.create", "cms.items.save", "cms.items.remove", "cms.items.restore", "cms.schema.apply",
  "cms.release.apply", "cms.localization.items.command"
]);
/** 撤去した操作（#528）。古い画面や CLI からの要求に、理由を返す。 */
const REMOVED_OPERATIONS: Readonly<Record<string, string>> = {
  "cms.schedule.create": "予約公開は無くなりました。項目は CMS の画面か cms-publish で公開します。",
  "cms.schedule.cancel": "予約公開は無くなりました。残っている予約はありません。",
  "cms.schedule.status": "予約公開は無くなりました。残っている予約はありません。",
  "cms.localization.release.plan": "英語は、日本語の項目と一緒に公開します。項目の「公開する」（cms-publish）を使ってください。",
  "cms.localization.release.apply": "英語は、日本語の項目と一緒に公開します。項目の「公開する」（cms-publish）を使ってください。"
};
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: {
  "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin", "X-Robots-Tag": "noindex"
} });
const error = (code: string, status: number) => json({ error: code }, status);
const conflict = () => json({ status: "conflict" }, 409);
const notFound = () => error("not_found", 404);
const forbidden = () => error("forbidden", 403);
const invalid = () => error("invalid_request", 400);
const tokenId = (value: unknown) => typeof value === "string" && /^token_[a-f0-9]{32}$/u.test(value);
const parseOperationId = (value: unknown) => cmsId(value, "operationId");

function exact(value: Record<string, unknown>, names: readonly string[]) {
  keys(value, names, "request");
  if (Object.keys(value).length !== names.length) throw new DocumentValidationError("request", "missing key");
}

async function readBody(request: Request, scope: CmsScope, maxBytes = MAX_BODY) {
  if (!scope.actor.cli && (request.headers.get("Origin") !== new URL(request.url).origin || request.headers.get("Sec-Fetch-Site") !== "same-origin")) return null;
  if (request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") return null;
  const declared = request.headers.get("Content-Length");
  if (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > maxBytes)) return null;
  const reader = request.body?.getReader(), bytes = new Uint8Array(maxBytes);
  if (!reader) return null;
  let size = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (size + chunk.value.length > maxBytes) { await reader.cancel(); return null; }
    bytes.set(chunk.value, size);
    size += chunk.value.length;
  }
  try { return record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size))), "request"); }
  catch { return null; }
}

type Mutation = { readonly site: Site; readonly capability: CmsCapability; readonly operation: string; readonly operationId: string; readonly inputDigest: string };
async function mutationObjectId(prefix: string, mutation: Mutation, target: { collectionId?: string; itemId?: string } = {}) {
  const { site, operationId, inputDigest } = mutation;
  const stable = await digest({ siteId: site.siteId, actorId: site.actor.id, operationId, inputDigest, ...target });
  return `${prefix}_${stable.slice(0, 32)}`;
}
async function replay(store: CmsStore, mutation: Mutation) {
  const { site, capability, operationId, operation, inputDigest } = mutation;
  const receipt = await store.receipt(site, capability, operationId);
  return receipt === null ? null : receipt.operation === operation && receipt.input_digest === inputDigest
    ? json(JSON.parse(receipt.result_json) as unknown) : error("duplicate_operation", 409);
}

async function mutate(store: CmsStore, mutation: Mutation, change: Omit<Parameters<CmsStore["commit"]>[2], "operation" | "operationId" | "inputDigest">) {
  const { site, capability, ...scope } = mutation;
  if (change.state.retainedBytes > MAX_RETAINED_BYTES || blobSize(change.state) > 256 * 1024) return error("quota_exceeded", 409);
  const committed = await store.commit(site, capability, { ...scope, ...change });
  if (!committed) {
    const same = await replay(store, mutation);
    if (same) return same;
    return await store.site(site, capability) ? conflict() : forbidden();
  }
  return json(change.result);
}

/**
 * release（言語ごとに1つ）を保存し、この要求の中で公開まで終える（#528）。項目の公開（日英）と公開計画の適用が共通で使う。
 * 受領記録は公開と同じ batch で書くので、同じ operation ID の再送は受領記録から同じ結果を返す。
 * 公開できない入力は 422 `validation_failed`、版の競合は 409、保存先の障害は 503 `host_failure`。
 */
async function publishRelease(store: CmsStore, mutation: Mutation, releases: readonly CmsReleaseSnapshot[], change: {
  readonly at: string; readonly result: object; readonly tokenHash?: string; readonly revisions?: readonly CmsItemRevision[];
  readonly expectedEdition?: string; readonly edition?: PublishedEdition; readonly legacy?: boolean;
}) {
  const { site, capability, operation, operationId, inputDigest } = mutation;
  const revisions = change.revisions ?? [];
  // release の保存の大きさは、公開の中で前の release と比べて足す（上限を超えるときは何も保存しない）。
  const storedBytes = revisions.reduce((sum, item) => sum + blobSize(item), 0);
  let published: CmsReleasePublication;
  try {
    published = await publishCmsRelease(store, site, releases, { operation, at: change.at, storedBytes,
      receipt: { operationId, inputDigest, result: change.result }, revisions,
      ...(change.tokenHash === undefined ? {} : { tokenHash: change.tokenHash }) },
      { ...(change.expectedEdition === undefined ? {} : { expectedEdition: change.expectedEdition }), ...(change.edition ? { edition: change.edition } : {}) });
  } catch (cause) {
    console.error("NIHO Studio CMS publication failed", cause instanceof Error ? cause.name : "UnknownError");
    // 利用者が直せる理由（時間をおいて再公開する、など）があれば返す。
    const reason = managedPagePublicationFailureReason(cause);
    return json({ error: "host_failure", ...(reason ? { problems: [{ message: reason }] } : {}) }, 503);
  }
  if (published.status === "published") return json({ ...change.result, publicationTarget: published.publicationTarget });
  if (published.status === "quota_exceeded") return error("quota_exceeded", 409);
  if (published.status === "invalid") {
    const { code, message, url } = published.problem;
    return json({ error: "validation_failed", reason: message, failedUrl: url, problems: [{ code, message, url }] }, 422);
  }
  const same = await replay(store, mutation);
  if (same) return same;
  if (!await store.site(site, capability)) return forbidden();
  return change.legacy ? error("version_conflict", 409) : conflict();
}

async function currentSnapshot(store: CmsStore, site: Site) {
  return site.state.current ? store.snapshot(site.siteId, site.state.current.id) : null;
}

function storedItem(site: Site, collectionId: string, itemId: string) {
  return site.state.items[cmsItemKey({ collectionId, itemId })] ?? null;
}

async function cmsLocalizationView(store: CmsStore, site: Site, collectionId: string, itemId: string, targetLocale: string,
  publishedSnapshot?: CmsReleaseSnapshot | null, targetSnapshot?: CmsReleaseSnapshot | null): Promise<CmsLocalizationView | null> {
  const meta = storedItem(site, collectionId, itemId);
  if (!meta || meta.removedAt !== null) return null;
  const draftSource = await store.item(site.siteId, site.state.locale, meta);
  if (targetLocale === draftSource.locale) throw new DocumentValidationError("targetLocale", "source and target locales must differ");
  const sourceSnapshot = publishedSnapshot === undefined ? await currentSnapshot(store, site) : publishedSnapshot;
  const targetRelease = site.state.localizedReleases?.[targetLocale] ?? null;
  const currentTarget = targetSnapshot === undefined
    ? targetRelease ? await store.snapshot(site.siteId, targetRelease.id) : null
    : targetSnapshot;
  const sourcePin = sourceSnapshot?.locale === draftSource.locale
    ? sourceSnapshot.items.find((pin) => pin.collectionId === collectionId && pin.itemId === itemId) : undefined;
  const source = sourcePin ? await store.item(site.siteId, draftSource.locale, sourcePin) : draftSource;
  const sourceSchema = sourcePin ? sourceSnapshot!.schema : site.state.schema;
  const sourceDraftPending = !sourcePin || draftSource.revision !== sourcePin.revision;
  const collection = await collectCmsLocalizationUnits(sourceSchema, source, targetLocale, STUDIO_CMS_LOCALIZATION_OPTIONS);
  const overlay = await cmsLocalizationOverlay(store, site, collection);
  const targetPin = currentTarget?.locale === targetLocale
    ? currentTarget.items.find((pin) => pin.collectionId === collectionId && pin.itemId === itemId) : undefined;
  const targetItem = targetPin ? await store.item(site.siteId, targetLocale, targetPin) : null;
  return { schema: sourceSchema, source, sourceDraftPending, collection, overlay, targetPublished: targetItem !== null,
    targetSourceRevision: targetItem?.sourceRevision ?? null, updatedAt: meta.updatedAt };
}

/** 英語の画面と同じ原文（公開中の日本語があればそれ、無ければ下書き）の、項目の訳の view。項目が無ければ null。 */
export function cmsLocalizationViewFor(store: CmsStore, site: Site, collectionId: string, itemId: string) {
  return cmsLocalizationView(store, site, collectionId, itemId, cmsLocalizationTargetLocale(site.state.locale));
}

/** 公開中（公開 manifest が使う CMS release）の元の言語の項目と、その公開版。公開していなければ null。 */
export async function cmsPublishedSource(store: CmsStore, site: Site, collectionId: string, itemId: string) {
  const context = await editorContext(store, site);
  const pin = context.current?.locale === site.state.locale
    ? context.current.items.find((entry) => entry.collectionId === collectionId && entry.itemId === itemId) : undefined;
  return pin ? { source: await store.item(site.siteId, site.state.locale, pin), edition: context.edition } : null;
}

/** 公開中の、元の言語と翻訳先の CMS release。無ければ null。 */
export async function cmsPublishedLocales(store: CmsStore, site: Site) {
  const target = site.state.localizedReleases?.[cmsLocalizationTargetLocale(site.state.locale)];
  const [source, translated] = await Promise.all([currentSnapshot(store, site), target ? store.snapshot(site.siteId, target.id) : null]);
  return { source, target: translated };
}

async function cmsLocalizationOverlay(store: CmsStore, site: Site, collection: Awaited<ReturnType<typeof collectCmsLocalizationUnits>>): Promise<CmsLocalizationOverlay> {
  const itemKey = cmsLocalizationItemKey(collection.identity.collectionId, collection.identity.itemId);
  const pointer = site.state.localizations?.[itemKey];
  let overlay: CmsLocalizationOverlay;
  if (!pointer) overlay = createCmsLocalizationOverlay(collection);
  else {
    const blob = await store.bucket.get(localizationBlobKey(site.siteId, collection.identity.targetLocale, itemKey, pointer.revision));
    if (!blob) throw new Error("CMS localization overlay unavailable");
    overlay = parseCmsLocalizationOverlay(await blob.json(), collection);
    if (overlay.version !== pointer.version) throw new Error("CMS localization overlay version mismatch");
  }
  return overlay;
}

async function cmsLocalizationViews(store: CmsStore, site: Site): Promise<CmsLocalizationView[]> {
  const targetLocale = cmsLocalizationTargetLocale(site.state.locale);
  const { source: sourceSnapshot, target: targetSnapshot } = await cmsPublishedLocales(store, site);
  const metas = Object.values(site.state.items).filter((meta) => meta.removedAt === null);
  const views = await Promise.all(metas.map((meta) => cmsLocalizationView(store, site, meta.collectionId, meta.itemId, targetLocale,
    sourceSnapshot, targetSnapshot)));
  return views.filter((view): view is CmsLocalizationView => view !== null);
}

/**
 * 一覧の「公開中」は、公開中の版（公開 manifest）が使う CMS release の項目で決める。サイト全体の復元の後も公開ページと食い違わない。
 * 公開は要求の中で終わるので、配信待ちと予約は無い（#528）。`edition` は項目の公開が同じ要求で使い回す。
 */
async function editorContext(store: CmsStore, site: Site) {
  const [published, templates] = await Promise.all([managedCmsPublicationBase(store, site.siteId, site.state.locale), cmsDetailTemplates(store, site)]);
  return { current: published.snapshot, publishedAt: published.publishedAt, edition: published.edition, detailPrefixes: templates.prefixes };
}

/**
 * 元の言語の公開ページにある詳細テンプレートの、collection ごとの基準パス（項目のページは `基準パス/slug`）。`paths` は設定の画面に見せる。
 * `prefixes` は編集画面に見せる項目のアドレスの前置き。汎用の詳細（`/cms/…`）は詳細テンプレートのページへ転送されるので、
 * collection の項目をすべて表す詳細テンプレート（絞り込みが無く、同じ slug の欄を使う）が1つの基準パスだけあれば `基準パス + "/"`。
 * テンプレートが無い・絞り込みで分かれる collection は汎用の前置きのまま。公開の経路（URL 表の予約）はどちらも使わない。
 */
async function cmsDetailTemplates(store: CmsStore, site: Site) {
  const rows = await store.db.prepare(`SELECT page.page_id, page.path, version.bindings_json FROM managed_pages AS page
      JOIN managed_page_versions AS version ON version.site_id = page.site_id AND version.page_id = page.page_id
       AND version.locale = page.locale AND version.revision = page.current_revision
     WHERE page.site_id = ?1 AND page.locale = ?2 AND page.visibility = 'public' AND version.bindings_json IS NOT NULL`)
    .bind(site.siteId, site.state.locale).all<{ page_id: string; path: string; bindings_json: string }>();
  const bases = new Map<string, Set<string>>(), mixed = new Set<string>();
  for (const row of rows.results ?? []) {
    let detail;
    try { detail = parseCmsPageBindings(JSON.parse(row.bindings_json), { siteId: site.siteId, pageId: row.page_id, locale: site.state.locale }).detail; }
    catch { continue; }
    if (!detail) continue;
    const collection = site.state.schema.collections.find(({ id }) => id === detail.collectionId);
    const base = cmsDetailBasePath(detail, row.path);
    bases.set(detail.collectionId, (bases.get(detail.collectionId) ?? new Set<string>()).add(base));
    if (!collection || collection.pathField || collection.pathPrefix === null || collection.slugField !== detail.slugFieldId
      || detail.filter || base === "/") mixed.add(detail.collectionId);
  }
  const paths: ReadonlyMap<string, readonly string[]> = new Map([...bases].map(([collectionId, set]) => [collectionId, [...set].sort()] as const));
  const prefixes: ReadonlyMap<string, string> = new Map([...paths].flatMap(([collectionId, list]) =>
    !mixed.has(collectionId) && list.length === 1 ? [[collectionId, list[0]! + "/"] as const] : []));
  return { paths, prefixes };
}

/** 編集画面に見せる項目のアドレス。詳細テンプレートの前置きがあれば、汎用の前置き（`/cms/…/`）と差し替える。 */
function cmsDisplayPath(collection: CmsCollection, values: CmsItemRevision["values"], prefixes: ReadonlyMap<string, string>): string | null {
  const path = collectionPublicPath(collection, values), prefix = prefixes.get(collection.id);
  return path !== null && prefix !== undefined && collection.pathPrefix !== null && path.startsWith(collection.pathPrefix)
    ? prefix + path.slice(collection.pathPrefix.length) : path;
}

/**
 * 公開中の項目の詳細ページの URL（元の言語と訳）。公開していなければ null。
 * 公開と同じ決め方（詳細テンプレートのページ、無ければ汎用の詳細）で、公開中の版のページと release から求め、
 * 公開 Worker が配信している route にあるものだけを返す。下書きのアドレスは、公開するまで開けないので使わない。
 */
async function publishedItemUrls(store: CmsStore, site: Site, item: { readonly collectionId: string; readonly itemId: string }) {
  const edition = await readPublishedEdition(store, site.siteId);
  let targetLocale: string | null = null;
  try { targetLocale = cmsLocalizationTargetLocale(site.state.locale); } catch { targetLocale = null; }
  const [base, templates] = await Promise.all([
    resolvePublicationBase(store.db, site.siteId, { mode: { kind: "live", published: edition }, publicOrigin: store.publicOrigin ?? null }),
    publishedDetailTemplates(store, site.siteId, edition, item.collectionId)
  ]);
  const served = new Set(edition.manifest?.routes.map((route) => JSON.stringify([route.locale, route.path])));
  const url = async (locale: string): Promise<string | null> => {
    const releaseId = edition.cmsReleases.get(locale);
    if (!base || !releaseId) return null;
    const generic = (await store.snapshot(site.siteId, releaseId)).items.find((pin) => cmsItemKey(pin) === cmsItemKey(item))?.path;
    const path = [templates.items.get(managedCmsItemRouteKey(locale, item.collectionId, item.itemId)), generic]
      .find((candidate) => candidate && served.has(JSON.stringify([locale, candidate])));
    return path ? base.url + path : null;
  };
  const [source, target] = await Promise.all([url(site.state.locale), targetLocale === null ? null : url(targetLocale)]);
  return { source, target };
}

/** 公開中の版の、この collection の詳細テンプレートが表す項目の URL。公開の処理（`managedCmsDetailRoutes`）と同じ規則で決める。 */
async function publishedDetailTemplates(store: CmsStore, siteId: string, edition: PublishedEdition, collectionId: string) {
  const pages = [...edition.pages.values()].filter((page) => page.cmsReleaseId !== undefined);
  const { results } = await store.db.prepare(`SELECT version.page_id, version.locale, version.bindings_json FROM json_each(?2) AS target
      CROSS JOIN managed_page_versions AS version
      WHERE version.site_id = ?1 AND version.page_id = json_extract(target.value, '$.pageId') AND version.locale = json_extract(target.value, '$.locale')
        AND version.revision = json_extract(target.value, '$.revision') AND json_extract(version.bindings_json, '$.detail.collectionId') = ?3`)
    .bind(siteId, JSON.stringify(pages.map(({ pageId, locale, revision }) => ({ pageId, locale, revision }))), collectionId)
    .all<{ page_id: string; locale: string; bindings_json: string }>();
  return managedCmsDetailRoutes(await Promise.all((results ?? []).map(async (row) => {
    const page = edition.pages.get(editionPageKey(row.page_id, row.locale))!;
    const bindings = parseCmsPageBindings(JSON.parse(row.bindings_json), { siteId, pageId: row.page_id, locale: row.locale });
    return { locale: row.locale, path: page.path, public: true, bindings, cmsSnapshot: await store.snapshot(siteId, page.cmsReleaseId!) };
  })));
}

type EditorContext = Awaited<ReturnType<typeof editorContext>>;
function workspaceItem(site: Site, item: CmsItemRevision, meta: ItemMeta, context: EditorContext, imageUrl: string | null = null): CollectionItem {
  const collection = cmsCollection(site.state.schema, item.collectionId);
  const current = context.current;
  const selected = current?.items.find((pin) => cmsItemKey(pin) === cmsItemKey(item));
  const subtitle = collection.subtitleField === null ? null : item.values[collection.subtitleField];
  // 公開日時は、その項目を最後に（内容が変わって）公開した時刻。ほかの項目の公開では変わらない。
  // 時刻の無い項目（旧形式の release）は、公開中の release を公開した時刻。
  const entry = cmsWorkspaceItem(site.state.schema, item, {
    draftRevision: item.revision, publishedRevision: selected?.revision ?? null, publishedAt: selected ? selected.contentModifiedAt ?? context.publishedAt : null,
    deliveryState: { state: "idle" }, schedule: null, tombstone: null
  }, { subtitle: typeof subtitle === "string" && subtitle ? subtitle : null, imageUrl,
    path: cmsDisplayPath(collection, item.values, context.detailPrefixes),
    updatedAt: meta.updatedAt, updatedBy: null, order: null })!;
  if (entry.status === "changed" && selected && current && cmsSameValueShape(current.schema, site.state.schema, item.collectionId)
    && cmsDraftMatchesPublishedValues(current.schema, item.collectionId, item.values, selected.values)) {
    return { ...entry, status: "published" };
  }
  return entry;
}

/** Resolve the configured draft covers in one batch, using the same site assets as the item editor. */
async function workspaceCoverUrls(store: CmsStore, siteId: string, imageField: string | null, items: readonly CmsItemRevision[]) {
  const urls = new Map<string, string>();
  if (imageField === null) return urls;
  const references = new Map<string, AssetReference>();
  const itemAssets = new Map<string, string>();
  for (const { itemId, values } of items) {
    const image = values[imageField];
    if (isDisplayableImageUrl(image)) urls.set(itemId, image);
    else if (image && typeof image === "object" && "provider" in image) {
      const key = assetKey(image);
      references.set(key, image);
      itemAssets.set(itemId, key);
    }
  }
  if (!references.size) return urls;
  try {
    const resolved = await store.resolveMigratedAssets(siteId, [...references.values()]);
    for (const [itemId, key] of itemAssets) {
      const url = resolved[key]?.src;
      if (isDisplayableImageUrl(url)) urls.set(itemId, url);
    }
  } catch {
    console.error("NIHO Studio CMS cover lookup failed");
  }
  return urls;
}

async function saveDraft(store: CmsStore, mutation: Mutation, input: {
  collectionId: string; itemId: string; values: CollectionValues; create: boolean; legacy: boolean;
}) {
  const { site } = mutation;
  const itemId = input.create ? await mutationObjectId("item", mutation) : input.itemId;
  const item: CmsItemRevision = {
    siteId: site.siteId, schemaRevision: site.state.schema.schemaRevision, collectionId: input.collectionId, itemId,
    locale: site.state.locale, revision: await mutationObjectId("rev", mutation, { collectionId: input.collectionId, itemId }), values: input.values
  };
  const meta: ItemMeta = { collectionId: item.collectionId, itemId: item.itemId, revision: item.revision, updatedAt: dateNow(), removedAt: null };
  const state = { ...site.state, items: { ...site.state.items, [cmsItemKey(meta)]: meta }, retainedBytes: site.state.retainedBytes + blobSize(item) };
  if (Object.keys(state.items).length > MAX_ITEMS || state.retainedBytes > MAX_RETAINED_BYTES) return error("quota_exceeded", 409);
  let result;
  if (input.legacy) {
    const { imageField } = cmsCollection(site.state.schema, item.collectionId);
    const [context, covers] = await Promise.all([editorContext(store, site), workspaceCoverUrls(store, site.siteId, imageField, [item])]);
    result = { ...(input.create ? {} : { status: "saved" }), item: await withAutoTranslate(store, site, workspaceItem(site, item, meta, context, covers.get(itemId)), item) };
  } else result = { status: input.create ? "created" : "saved", item };
  await store.put(itemBlobKey(site.siteId, item.locale, item), item);
  return mutate(store, mutation, { state, revisions: [item], result });
}

async function storePlan<T>(store: CmsStore, site: Site, capability: CmsCapability, operation: string,
  operationId: string, candidate: T) {
  const expires = nowSeconds() + PLAN_TTL, payload = { operation, operationId, candidate };
  if (blobSize(payload) > MAX_SNAPSHOT - MAX_BODY) return null;
  const confirmationToken = await store.makeToken(site, capability, operation, payload, expires);
  return confirmationToken ? { ...payload, siteId: site.siteId, actorId: site.actor.id, expiresAt: iso(expires), confirmationToken } : null;
}

async function readPlan<T>(store: CmsStore, site: Site, capability: CmsCapability, operation: string,
  operationId: string, token: unknown) {
  if (!tokenId(token)) return null;
  const row = await store.readToken<{ operationId: string; candidate: T }>(site, capability, operation, token as string);
  if (!row || row.payload.operationId !== operationId) return null;
  return { siteId: site.siteId, actorId: site.actor.id, operationId, operation, candidate: row.payload.candidate,
    expiresAt: iso(row.expires), confirmationToken: token as string };
}

async function migrationContext(store: CmsStore, site: Site, capability: CmsCapability) {
  const [drafts, routeTable, pages] = await Promise.all([
    Promise.all(Object.values(site.state.items).map(async (meta): Promise<CmsMigrationDraft> => ({
      item: await store.item(site.siteId, site.state.locale, meta), tombstoned: meta.removedAt !== null
    }))),
    store.routeTable(site, capability),
    store.db.prepare(`SELECT ms.bindings_generation, bound.*
      FROM managed_sites AS ms LEFT JOIN (
        SELECT v.site_id, v.page_id, v.locale, v.revision, v.document_json, v.document_key, v.document_digest, v.bindings_json FROM managed_pages AS p
        JOIN managed_page_versions AS v ON v.site_id = p.site_id AND v.page_id = p.page_id
          AND v.locale = p.locale AND v.revision = p.current_revision WHERE v.bindings_json IS NOT NULL
      ) AS bound ON bound.site_id = ms.site_id WHERE ms.site_id = ?`)
      .bind(site.siteId).all<{ bindings_generation: number } & (PageSourceRow & { bindings_json: string } | { bindings_json: null })>()
  ]);
  if (!pages.success || !pages.results?.length) throw new Error("managed CMS binding lookup failed");
  const bindingsGeneration = pages.results[0]!.bindings_generation;
  const { styles: siteStyles, componentLibrary } = (await readManagedSiteStyles(store, site.siteId)).draft;
  const bindings = await Promise.all(pages.results.flatMap((row) => row.bindings_json === null ? [] : [
    readPageSource(store, row, siteStyles, componentLibrary).then((page) => ({ page, bindings: parseCmsPageBindings(JSON.parse(row.bindings_json), page) }))
  ]));
  const fixed = new Set(routeTable.reservations.flatMap((entry) =>
    entry.kind === "fixed-page" || (entry.kind === "reserved" && !entry.reservationId.startsWith("cms_route_")) ? [entry.path] : []));
  return { drafts, routeTables: [routeTable], bindingsGeneration, impact: (_before: Site["state"]["schema"], after: Site["state"]["schema"]): CmsProblem[] => {
    const paths = after.collections.flatMap(({ pathPrefix }) => {
      const path = collectionPath(pathPrefix);
      return path === null ? [] : [path];
    });
    return [
      ...paths.filter((path, i) => !cmsPathReserved(path) || path === "/cms" || fixed.has(path) || paths.indexOf(path) !== i)
        .map((path): CmsProblem => ({ code: "route", path, message: "一覧 URL を /cms 配下の空いているパスに指定してください。" })),
      ...bindings.flatMap(({ page, bindings }) => cmsPageBindingProblems(page, bindings, after))
    ];
  } };
}

async function schemaOperation(store: CmsStore, site: Site, capability: CmsCapability, operation: "cms.schema.plan" | "cms.schema.apply",
  body: Record<string, unknown>, mutation: Mutation | null) {
  if (operation === "cms.schema.plan") {
    const input = parseCmsSchemaPlanInput(body, site.siteId);
    if (input.expectedSchemaRevision !== site.state.schema.schemaRevision) return conflict();
    const { drafts, routeTables, impact } = await migrationContext(store, site, capability);
    const proposed = { ...input.nextSchema, schemaRevision: opaque("schema") };
    const migration = planCmsMigrationWithRouteTables({ before: site.state.schema, next: proposed, items: drafts,
      replacements: input.replacements, routeTables, expectedRouteTableVersions: input.routeTableVersions, sourceLocale: site.state.locale, impact });
    if (!migration) return conflict();
    if (migration.problems.length) return json({ status: "invalid", problems: migration.problems }, 422);
    const plan = await storePlan(store, site, capability, "cms.schema.apply", opaque("op"), { migration, replacements: input.replacements });
    if (!plan) return error("plan_unavailable", 409);
    return json({ status: "ready", plan: { ...plan, candidate: migration } });
  }
  const input = parseCmsApplyInput(body, site.siteId);
  const plan = await readPlan<{ migration: CmsRouteBoundMigration; replacements: ReturnType<typeof parseCmsSchemaPlanInput>["replacements"] }>(
    store, site, capability, operation, input.operationId, input.confirmationToken);
  if (!plan) return notFound();
  const { drafts, routeTables, impact, bindingsGeneration } = await migrationContext(store, site, capability);
  const check = checkCmsSchemaApply(siteScope(site), input, { ...plan, operation, candidate: plan.candidate.migration }, dateNow(),
    site.state.schema, drafts, routeTables, plan.candidate.replacements, impact, site.state.locale);
  if (check.status !== "allowed") return json(check, 409);
  const items: Site["state"]["items"] = {}, revisions = await Promise.all(check.candidate.items.map(async (draft): Promise<CmsItemRevision> => {
    const { collectionId, itemId, values, locale } = draft;
    const prior = site.state.items[cmsItemKey(draft)]!;
    const revision = await mutationObjectId("rev", mutation!, { collectionId, itemId });
    items[cmsItemKey(draft)] = { ...prior, revision, updatedAt: dateNow() };
    return { siteId: site.siteId, schemaRevision: check.candidate.schema.schemaRevision, collectionId, itemId, revision, locale, values };
  }));
  const state = { ...site.state, schema: check.candidate.schema, items,
    retainedBytes: site.state.retainedBytes + revisions.reduce((total, revision) => total + blobSize(revision), 0) };
  if (state.retainedBytes > MAX_RETAINED_BYTES || blobSize(state) > 256 * 1024) return error("quota_exceeded", 409);
  await Promise.all(revisions.map((item) => store.put(itemBlobKey(site.siteId, item.locale, item), item)));
  return mutate(store, mutation!, { state, revisions, bindingsGeneration, tokenHash: await digest(input.confirmationToken),
    result: { status: "recorded", operationId: input.operationId, result: { schemaRevision: state.schema.schemaRevision } } });
}

const siteScope = (site: Site) => ({ siteId: site.siteId, actorId: site.actor.id });

/** 公開計画（取り下げなど、元の言語の release を選んで作り直す）。予約（日時 `at`）は無くした（#528）。 */
async function releaseOperation(store: CmsStore, site: Site, capability: CmsCapability,
  operation: "cms.release.plan" | "cms.release.apply", body: Record<string, unknown>, mutation: Mutation | null) {
  if (operation === "cms.release.plan") {
    if (Object.hasOwn(body, "at")) return json({ error: "operation_removed", reason: REMOVED_OPERATIONS["cms.schedule.create"] }, 410);
    const input = parseCmsReleaseInput(body);
    if (input.locale !== site.state.locale || input.items.length > MAX_ITEMS || input.redirects.length > MAX_REDIRECTS) return invalid();
    const context = await releaseContext(store, site, input.items);
    const ready = planCmsRelease(input, opaque("release"), context);
    if (ready.status === "invalid") return json({ ...ready, problems: releaseProblems(site, context.previous ?? null, ready.problems) }, 422);
    if (ready.status !== "ready") return json(ready, 409);
    const plan = await storePlan(store, site, capability, "cms.release.apply", opaque("op"), ready.proposal);
    return plan ? json({ status: "ready", plan }) : error("plan_unavailable", 409);
  }
  const input = parseCmsApplyInput(body, site.siteId);
  const plan = await readPlan<CmsReleaseProposal>(store, site, capability, operation, input.operationId, input.confirmationToken);
  if (!plan) return notFound();
  // release は releaseId ごとの不変オブジェクトなので、項目の時刻は確定した時刻ではなく計画した時刻にする。
  // 失敗した確定を秒が変わってからやり直すと、書いた release と食い違い、公開できなくなる。
  const plannedAt = iso(Date.parse(plan.expiresAt) / 1000 - PLAN_TTL);
  const checked = checkCmsReleaseApply(siteScope(site), input, { ...plan, operation }, dateNow(),
    { ...await releaseContext(store, site, plan.candidate.snapshot.items), now: plannedAt });
  if (checked.status !== "allowed") return json(checked, 409);
  const { snapshot } = checked.candidate, at = dateNow();
  store.remember(snapshot);
  // 元の言語の release から外した項目は、訳の公開中の版からも同じ確定で外す（英語だけが公開に残らないように。#528）。
  const localized = await withdrawnTranslations(store, site, snapshot, at);
  if (localized.status === "conflict") return conflict();
  if (localized.status === "invalid") {
    const message = localized.problems[0]?.message ?? "訳の公開中の版を更新できません。";
    return json({ error: "validation_failed", reason: message, problems: localized.problems.slice(0, 100) }, 422);
  }
  const releases = [snapshot, ...(localized.status === "ready" ? [localized.snapshot] : [])];
  const revisions = localized.status === "ready" ? localized.revisions : [];
  await Promise.all(revisions.map((item) => store.put(itemBlobKey(site.siteId, item.locale, item), item)));
  return publishRelease(store, mutation!, releases, { at, tokenHash: await digest(input.confirmationToken), revisions,
    result: { status: "published", operationId: input.operationId, result: { releaseId: snapshot.releaseId, locale: snapshot.locale, publishedAt: at,
      locales: releases.map(({ locale }) => locale) } } });
}

/**
 * 元の言語の新しい release（`source`）に無い項目を、訳の公開中の release から外した release。外す項目が無ければ unchanged。
 * 外した項目への参照は訳の側から外し、必須の参照が空になった訳も外す。訳の release の定義のまま計画する。
 */
async function withdrawnTranslations(store: CmsStore, site: Site, source: CmsReleaseSnapshot, at: string): Promise<
  | { readonly status: "unchanged" } | { readonly status: "conflict" } | { readonly status: "invalid"; readonly problems: readonly CmsProblem[] }
  | { readonly status: "ready"; readonly snapshot: CmsReleaseSnapshot; readonly revisions: readonly CmsItemRevision[] }> {
  let targetLocale: string;
  try { targetLocale = cmsLocalizationTargetLocale(site.state.locale); } catch { return { status: "unchanged" }; }
  const current = site.state.localizedReleases?.[targetLocale];
  if (!current) return { status: "unchanged" };
  const base = await store.snapshot(site.siteId, current.id), kept = new Set(source.items.map((pin) => cmsItemKey(pin)));
  if (base.items.every((pin) => kept.has(cmsItemKey(pin)))) return { status: "unchanged" };
  const others = await Promise.all(base.items.filter((pin) => kept.has(cmsItemKey(pin))).map((pin) => store.item(site.siteId, targetLocale, pin)));
  const previous = new Set(others), resolved = resolveLocalizedReferences(base.schema, others);
  const revisions = resolved.revisions.map((item) => previous.has(item) ? item : { ...item, revision: opaque("rev") });
  const planningSite = { ...site, state: { ...site.state, current: { id: source.releaseId, at }, routeTableRevision: source.routeTable.revision } };
  const context = await localizationReleaseContext(store, planningSite, targetLocale, revisions, { schema: base.schema, previous: base });
  const items = revisions.map(({ collectionId, itemId, revision }) => ({ collectionId, itemId, revision }));
  const planned = planCmsRelease({ siteId: site.siteId, locale: targetLocale, schemaRevision: base.schema.schemaRevision,
    routeTableRevision: context.routeTable.revision, expectedReleaseId: context.currentReleaseId, items, redirects: base.redirects }, opaque("release"), context);
  if (planned.status === "conflict") return { status: "conflict" };
  if (planned.status === "invalid") return { status: "invalid", problems: planned.problems };
  return { status: "ready", snapshot: planned.proposal.snapshot, revisions: revisions.filter((item) => !previous.has(item)) };
}

function itemSummary(site: Site, draft: CmsItemRevision, meta: ItemMeta, context: EditorContext) {
  const { values: _values, version: _version, ...summary } = workspaceItem(site, draft, meta, context);
  return { ...summary, revision: draft.revision, removedAt: meta.removedAt };
}

async function readItems(store: CmsStore, site: Site, body: Record<string, unknown>) {
  const { collectionId, deleted, cursor } = body;
  exact(body, cursor === undefined ? ["siteId", "collectionId", "deleted"] : ["siteId", "collectionId", "deleted", "cursor"]);
  if (typeof deleted !== "boolean" || (cursor !== undefined && !tokenId(cursor))) return invalid();
  const id = cmsId(collectionId, "collectionId"), collection = site.state.schema.collections.find(({ id: entry }) => entry === id);
  if (!collection) return notFound();
  const items = Object.values(site.state.items).filter((item) => item.collectionId === collection.id && (item.removedAt !== null) === deleted)
    .sort((a, b) => a.itemId < b.itemId ? -1 : 1);
  let last = "";
  if (typeof cursor === "string") {
    const entry = await store.readToken<{ collectionId: string; deleted: boolean; generation: string | null; last: string }>(site, "cms.read", "cursor", cursor);
    if (!entry || entry.expires <= nowSeconds() || entry.payload.collectionId !== collection.id || entry.payload.deleted !== deleted) return notFound();
    if (entry.payload.generation !== site.generation) return conflict();
    last = entry.payload.last;
  }
  const page = items.filter((item) => item.itemId > last).slice(0, LIST_SIZE + 1);
  const context = await editorContext(store, site);
  const result = await Promise.all(page.slice(0, LIST_SIZE).map(async (item) =>
    itemSummary(site, await store.item(site.siteId, site.state.locale, item), item, context)));
  const nextCursor = page.length > LIST_SIZE
    ? await store.makeToken(site, "cms.read", "cursor", { collectionId, deleted, generation: site.generation, last: page[LIST_SIZE - 1]!.itemId }, nowSeconds() + PREVIEW_TTL)
    : null;
  return json({ collectionId, items: result, nextCursor });
}

/** 新しい項目のアドレスに使う文字（読み違えやすい l・o・0・1 を除いた 32 文字）。 */
const SLUG_LETTERS = "abcdefghijkmnpqrstuvwxyz23456789";
/**
 * 作った項目の最初の値。アドレス（slug）の欄があれば 8 文字を付け、書き始めからプレビューを開けるようにする（STUDIO と同じ、#910）。
 * 公開するまでは自由に変えられる。GUI の「新しく書く」と niho-edit の作成は同じこの処理を通る。
 * 文字は操作から決めるので、同じ操作 ID の再送は同じアドレスの同じ項目になる。
 */
async function newItemValues(collection: CmsCollection, mutation: Mutation) {
  if (!collection.slugField || collection.pathField) return parseCmsValues({}, collection);
  const stable = await mutationObjectId("slug", mutation);
  const slug = Array.from({ length: 8 }, (_, index) => SLUG_LETTERS[Number.parseInt(stable.slice(5 + index * 2, 7 + index * 2), 16) & 31]).join("");
  return parseCmsValues({ [collection.slugField]: slug }, collection);
}

async function itemOperation(store: CmsStore, site: Site, operation: Operation, body: Record<string, unknown>, mutation: Mutation | null) {
  if (operation === "cms.items.list") return readItems(store, site, body);
  const id = cmsId(body.collectionId, "collectionId"), collection = site.state.schema.collections.find(({ id: entry }) => entry === id);
  if (!collection) return notFound();
  if (operation === "cms.items.create") {
    exact(body, ["siteId", "collectionId", "contractVersion", "expectedSchemaRevision"]);
    if (body.contractVersion !== 2) return error("unsupported_version", 409);
    if (body.expectedSchemaRevision !== site.state.schema.schemaRevision) return conflict();
    if (!collection.capabilities.create) return forbidden();
    return saveDraft(store, mutation!, { collectionId: collection.id, itemId: opaque("item"), values: await newItemValues(collection, mutation!), create: true, legacy: false });
  }
  const itemId = cmsId(body.itemId, "itemId");
  const item = storedItem(site, collection.id, itemId);
  if (operation === "cms.items.read") {
    exact(body, ["siteId", "collectionId", "itemId"]);
    if (!item || item.removedAt !== null) return notFound();
    const [draft, context] = await Promise.all([store.item(site.siteId, site.state.locale, item), editorContext(store, site)]);
    return json({ item: draft, summary: itemSummary(site, draft, item, context) });
  }
  if (operation === "cms.items.public-urls") {
    exact(body, ["siteId", "collectionId", "itemId"]);
    if (!item || item.removedAt !== null) return notFound();
    return json({ status: "ready", ...await publishedItemUrls(store, site, item) });
  }
  if (!item || (operation === "cms.items.restore" ? item.removedAt === null : item.removedAt !== null)) return notFound();
  if (body.contractVersion !== 2) return error("unsupported_version", 409);
  if (body.expectedSchemaRevision !== site.state.schema.schemaRevision || body.expectedRevision !== item.revision) return conflict();
  const action = operation === "cms.items.save" ? "save" : operation === "cms.items.remove" ? "remove" : "restore";
  exact(body, ["siteId", "contractVersion", "expectedSchemaRevision", "expectedRevision", "locale", "collectionId", "itemId", ...(action === "save" ? ["values"] : [])]);
  if (body.locale !== site.state.locale) return notFound();
  if (action === "save") {
    const input = parseCmsDraftWrite(body, site.state.schema, action);
    return saveDraft(store, mutation!, { collectionId: collection.id, itemId, values: input.values, create: false, legacy: false });
  }
  parseCmsDraftWrite(body, site.state.schema, action);
  if (action === "remove") {
    if (!collection.capabilities.remove) return forbidden();
    const { current } = await editorContext(store, site), key = cmsItemKey(item);
    if (current?.items.some((pin) => cmsItemKey(pin) === key)) return conflict();
  }
  const next = { ...item, removedAt: action === "remove" ? dateNow() : null, updatedAt: dateNow() };
  return mutate(store, mutation!, { state: { ...site.state, items: { ...site.state.items, [cmsItemKey(item)]: next } },
    result: { status: action === "remove" ? "removed" : "restored" } });
}

async function localizationOperation(store: CmsStore, site: Site, operation: Operation, body: Record<string, unknown>, mutation: Mutation | null) {
  if (operation === "cms.localization.overview" || operation === "cms.localization.items.list") {
    exact(body, ["siteId"]);
    const views = await cmsLocalizationViews(store, site);
    if (operation === "cms.localization.overview") return json({ status: "ready", overview: cmsLocalizationOverview({
      schema: site.state.schema, sourceLocale: site.state.locale, views, canEdit: site.role === "owner" || site.role === "editor", translator: !!store.translator
    }) });
    const items = views.map(cmsLocalizationSummary).sort((a, b) => a.groupId.localeCompare(b.groupId) || a.key.localeCompare(b.key));
    return json({ status: "ready", items, nextCursor: null });
  }
  if (operation === "cms.localization.items.read") {
    exact(body, ["siteId", "itemKey"]);
    const identity = parseCmsLocalizationItemKey(body.itemKey), targetLocale = cmsLocalizationTargetLocale(site.state.locale);
    const view = await cmsLocalizationView(store, site, identity.collectionId, identity.itemId, targetLocale);
    if (!view) return json({ status: "not_found" }, 404);
    // 公開後の自動翻訳の状態（予約・実行中・今の公開中の日本語に対する失敗）を英語の画面に出す（#909）。
    const itemKey = body.itemKey as string;
    const job = store.translator ? cmsTranslationJobView(await readCmsTranslationJob(store.db, site.siteId, itemKey), itemKey, view.source.revision) : null;
    return json({ status: "ready", item: { ...cmsLocalizationItem(view), job } });
  }
  if (operation === "cms.localization.jobs.read") {
    exact(body, ["siteId", "jobId"]);
    // 予約は項目ごとに1つなので、jobId は項目の key。
    const itemKey = typeof body.jobId === "string" && body.jobId.length <= 128 ? body.jobId : null;
    const identity = parseCmsLocalizationItemKey(itemKey), targetLocale = cmsLocalizationTargetLocale(site.state.locale);
    const view = await cmsLocalizationView(store, site, identity.collectionId, identity.itemId, targetLocale);
    if (!view) return json({ status: "not_found" }, 404);
    const job = store.translator ? cmsTranslationJobView(await readCmsTranslationJob(store.db, site.siteId, itemKey!), itemKey!, view.source.revision) : null;
    return json({ status: "ready", job: job ?? { jobId: itemKey, state: "done", message: null } });
  }
  if (operation === "cms.localization.items.translate") {
    exact(body, ["siteId", "itemKey", "operationId"]);
    if (typeof body.operationId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(body.operationId)) return invalid();
    const itemKey = body.itemKey as string;
    parseCmsLocalizationItemKey(itemKey);
    if (!store.translator) return json({ status: "invalid", message: "Studio CMS の自動翻訳サービスは未接続です。訳文を入力してください。" });
    const job = await translateCmsItemNow(store, site, itemKey, store.translator);
    if (job === "forbidden") return forbidden();
    if (job === "not_found") return json({ status: "not_found" }, 404);
    return json({ status: "queued", job });
  }
  if (operation !== "cms.localization.items.command") return notFound();
  const input = parseEditingLocalizationInput("localization.items.command", Object.fromEntries(Object.entries(body).filter(([key]) => key !== "siteId")));
  if (input.operationId !== mutation?.operationId) return invalid();
  const identity = parseCmsLocalizationItemKey(input.itemKey), targetLocale = cmsLocalizationTargetLocale(site.state.locale);
  const view = await cmsLocalizationView(store, site, identity.collectionId, identity.itemId, targetLocale);
  if (!view) return notFound();
  const item = cmsLocalizationItem(view), unit = item.units.find((entry) => entry.unitId === input.unitId);
  if (!unit) return notFound();
  const field = view.collection.fields.find((entry) => entry.unitId === input.unitId);
  if (!field) return notFound();
  const conflictResult = (current: CmsLocalizationView) => {
    const currentItem = cmsLocalizationItem(current), currentUnit = currentItem.units.find((entry) => entry.unitId === input.unitId);
    return currentUnit ? json({ status: "conflict", unit: currentUnit, summary: cmsLocalizationSummary(current) }, 409) : notFound();
  };
  // 欄ごとの版で比べる（同じ項目のほかの欄の保存では競合にしない）。原文の版は項目ごと。
  if (input.expectedSourceVersion !== view.source.revision || input.expectedVersion !== unit.version) return conflictResult(view);
  let overlay: CmsLocalizationOverlay;
  const address = { fieldId: field.identity.fieldId, captionKey: field.captionKey };
  switch (input.action) {
    case "set-value":
      overlay = editCmsLocalizedValue(view.overlay, view.collection, { ...address, value: input.value, expectedVersion: view.overlay.version });
      break;
    case "review-current":
      overlay = reviewCmsLocalizedValue(view.overlay, view.collection, { ...address, expectedVersion: view.overlay.version });
      break;
    case "adopt-candidate": {
      const candidate = "candidate" in unit && unit.candidate?.candidateId === input.candidateId ? unit.candidate : null;
      if (!candidate) return conflictResult(view);
      overlay = editCmsLocalizedValue(view.overlay, view.collection, { ...address, value: candidate.value, expectedVersion: view.overlay.version });
      break;
    }
    case "clear-value":
      overlay = parseCmsLocalizationOverlay({ ...view.overlay, version: view.overlay.version + 1,
        entries: view.overlay.entries.filter((entry) => entry.unitId !== input.unitId) }, view.collection);
      break;
    default:
      return json({ status: "invalid", message: "CMS 翻訳ではこの操作を使えません。" }, 422);
  }
  const itemKey = cmsLocalizationItemKey(identity.collectionId, identity.itemId), revision = await mutationObjectId("loc", mutation!, {
    collectionId: identity.collectionId, itemId: identity.itemId
  });
  const size = blobSize(overlay), retainedBytes = site.state.retainedBytes + size;
  if (retainedBytes > MAX_RETAINED_BYTES) return error("quota_exceeded", 409);
  await store.put(localizationBlobKey(site.siteId, targetLocale, itemKey, revision), overlay);
  const localizations = { ...(site.state.localizations ?? {}), [itemKey]: { revision, version: overlay.version } };
  const nextView = { ...view, overlay };
  const nextItem = cmsLocalizationItem(nextView), nextUnit = nextItem.units.find((entry) => entry.unitId === input.unitId);
  if (!nextUnit) return notFound();
  const result = { status: "applied", unit: nextUnit, summary: cmsLocalizationSummary(nextView) };
  const committed = await store.commit(site, "cms.edit", { operation: mutation!.operation, operationId: mutation!.operationId,
    inputDigest: mutation!.inputDigest, result, state: { ...site.state, localizations, retainedBytes } });
  if (committed) return json(result);
  const repeated = await replay(store, mutation!);
  if (repeated) return repeated;
  const latest = await store.site({ projectId: site.projectId, siteId: site.siteId, actor: site.actor }, "cms.edit");
  if (!latest) return forbidden();
  const current = await cmsLocalizationView(store, latest, identity.collectionId, identity.itemId, targetLocale);
  return current ? conflictResult(current) : notFound();
}

export { localizationReleaseContext };

type CmsLocalizationReleasePlan =
  | { readonly status: "ready"; readonly proposal: CmsReleaseProposal; readonly revisions: readonly CmsItemRevision[];
      readonly omittedItems: readonly { readonly collectionId: string; readonly itemId: string; readonly missingFieldIds: readonly string[] }[] }
  | { readonly status: "invalid"; readonly problems: readonly CmsProblem[] }
  | { readonly status: "conflict" };

function resolveLocalizedReferences(schema: CmsSchema, input: readonly CmsItemRevision[]) {
  const revisions = [...input], omittedItems: { collectionId: string; itemId: string; missingFieldIds: readonly string[] }[] = [];
  for (let changed = true; changed;) {
    changed = false;
    const included = new Set(revisions.map((item) => cmsItemKey(item)));
    for (let index = revisions.length - 1; index >= 0; index--) {
      const item = revisions[index]!, collection = cmsCollection(schema, item.collectionId);
      let values = item.values, emptied: string[] = [];
      for (const field of collection.fields) {
        const ids = values[field.fieldId];
        if (field.type !== "reference" || !Array.isArray(ids)) continue;
        const kept = ids.filter((id) => included.has(cmsItemKey({ collectionId: field.collectionId, itemId: String(id) })));
        if (kept.length === ids.length) continue;
        values = { ...values, [field.fieldId]: kept };
        if (field.required && !kept.length) emptied = [...emptied, field.fieldId];
      }
      if (emptied.length) {
        revisions.splice(index, 1);
        omittedItems.push({ collectionId: item.collectionId, itemId: item.itemId, missingFieldIds: emptied });
        changed = true;
      } else if (values !== item.values) revisions[index] = { ...item, values };
    }
  }
  return { revisions, omittedItems };
}

export async function planCmsLocalizationRelease(input: {
  readonly schema: CmsSchema;
  readonly sourceLocale: string;
  readonly targetLocale: string;
  readonly sourceItems: readonly CmsItemRevision[];
  readonly overlays: readonly CmsLocalizationOverlay[];
  readonly targetRevisions: readonly { readonly collectionId: string; readonly itemId: string; readonly revision: string }[];
  readonly redirects: CmsReleaseInput["redirects"];
  readonly routeTableRevision: string;
  readonly expectedReleaseId: string | null;
  readonly releaseId: string;
  readonly context: CmsReleaseContext;
  readonly publicAssets: (schema: CmsSchema, items: readonly CmsItemRevision[]) => Promise<readonly CmsPublicAsset[]>;
}): Promise<CmsLocalizationReleasePlan> {
  if (input.sourceItems.length !== input.overlays.length || input.sourceItems.length !== input.targetRevisions.length) return { status: "conflict" };
  const revisions: CmsItemRevision[] = [], omittedItems: { collectionId: string; itemId: string; missingFieldIds: readonly string[] }[] = [], problems: CmsProblem[] = [];
  for (let index = 0; index < input.sourceItems.length; index++) {
    const source = input.sourceItems[index]!, overlay = input.overlays[index]!, target = input.targetRevisions[index]!;
    if (target.collectionId !== source.collectionId || target.itemId !== source.itemId) return { status: "conflict" };
    const collection = await collectCmsLocalizationUnits(input.schema, source, input.targetLocale, STUDIO_CMS_LOCALIZATION_OPTIONS);
    const status = cmsLocalizationStatus(overlay, collection);
    if (!cmsLocalizationReady(status)) {
      omittedItems.push({ collectionId: source.collectionId, itemId: source.itemId, missingFieldIds: cmsLocalizationBlockingFieldIds(status, collection) });
      continue;
    }
    const materialized = materializeCmsLocalizedItem(overlay, collection, { revision: target.revision, sourceRevision: source.revision, fallback: "omit" });
    if (materialized.status === "omitted") {
      omittedItems.push({ collectionId: source.collectionId, itemId: source.itemId, missingFieldIds: materialized.missingFieldIds });
    } else if (materialized.status === "invalid") {
      problems.push(...materialized.problems.map((problem) => ({ ...problem, collectionId: source.collectionId, itemId: source.itemId })));
    } else revisions.push(materialized.item);
  }
  if (problems.length) return { status: "invalid", problems };
  // 参照は同じ言語の release の中で解決する。訳の無い項目への参照は訳の側から外し、必須の参照が空になった項目は訳から外す。
  const resolved = resolveLocalizedReferences(input.schema, revisions);
  revisions.splice(0, revisions.length, ...resolved.revisions);
  omittedItems.push(...resolved.omittedItems);
  const schema = cmsLocalizedSchema(input.schema, input.targetLocale);
  const revisionByKey = new Map(revisions.map((item) => [cmsItemKey(item), item]));
  const planned = planCmsRelease({ siteId: schema.siteId, locale: input.targetLocale, schemaRevision: schema.schemaRevision,
    routeTableRevision: input.routeTableRevision, expectedReleaseId: input.expectedReleaseId,
    items: revisions.map(({ collectionId, itemId, revision }) => ({ collectionId, itemId, revision })), redirects: input.redirects },
  input.releaseId, { ...input.context, schema, locale: input.targetLocale, sourceLocale: input.sourceLocale,
    publicAssets: await input.publicAssets(schema, revisions), readRevision: (pin) => revisionByKey.get(cmsItemKey(pin)) });
  if (planned.status !== "ready") return planned.status === "invalid"
    ? { status: "invalid", problems: planned.problems } : { status: "conflict" };
  return { status: "ready", proposal: planned.proposal, revisions, omittedItems };
}

/** 項目の公開の警告。英語（訳）を出さなかった理由。日本語の公開は止めない（owner の決定。英語は公開の必須にしない）。 */
type CmsPublishWarning = { readonly code: "translation-missing" | "translation-incomplete" | "translation-unavailable" | "translation-queued";
  readonly message: string; readonly fieldIds?: readonly string[] };
type CmsLocalizedPublication =
  | { readonly status: "ready"; readonly snapshot: CmsReleaseSnapshot; readonly revisions: readonly CmsItemRevision[] }
  | { readonly status: "skipped"; readonly warning: CmsPublishWarning };
const LANGUAGE_NAMES: Readonly<Record<string, string>> = { ja: "日本語", en: "英語" };
const languageName = (locale: string) => LANGUAGE_NAMES[locale.split("-", 1)[0]!.toLowerCase()] ?? locale;

/**
 * 項目の訳（英語）の release を計画する。訳がそろっていれば、訳の公開中の項目にこの項目の新しい版を入れた release を返す。
 * `site` の `current` は、同じ公開で出す元の言語の release（訳の URL 表は、その公開パスを予約済みにする）。
 * 訳の公開中の項目は、ここで1回だけ読む。新しい版は、この項目と、参照を外して値が変わった項目だけ。
 */
export async function planLocalizedItemRelease(store: CmsStore, site: Site, source: CmsItemRevision, targetLocale: string): Promise<CmsLocalizedPublication> {
  const target = languageName(targetLocale), original = languageName(site.state.locale), key = cmsItemKey(source);
  const skipped = (code: CmsPublishWarning["code"], reason: string, fieldIds: readonly string[] = []): CmsLocalizedPublication => ({ status: "skipped",
    warning: { code, message: `${reason}${target}は公開せず、${original}だけを公開しました。`, ...(fieldIds.length ? { fieldIds } : {}) } });
  if (!site.state.localizations?.[cmsLocalizationItemKey(source.collectionId, source.itemId)]) return skipped("translation-missing", `${target}の訳がまだありません。`);
  const collection = await collectCmsLocalizationUnits(site.state.schema, source, targetLocale, STUDIO_CMS_LOCALIZATION_OPTIONS);
  const overlay = await cmsLocalizationOverlay(store, site, collection), status = cmsLocalizationStatus(overlay, collection);
  const incomplete = `訳の無い欄か、${original}が変わった欄があります。`;
  if (!cmsLocalizationReady(status)) return skipped("translation-incomplete", incomplete, cmsLocalizationBlockingFieldIds(status, collection));
  const localized = materializeCmsLocalizedItem(overlay, collection, { revision: opaque("rev"), sourceRevision: source.revision, fallback: "omit" });
  if (localized.status === "omitted") return skipped("translation-incomplete", incomplete, localized.missingFieldIds);
  if (localized.status === "invalid") return skipped("translation-unavailable", `${target}の訳を公開できません。${localized.problems[0]?.message ?? ""}`);
  const current = site.state.localizedReleases?.[targetLocale] ?? null;
  const base = current ? await store.snapshot(site.siteId, current.id) : null;
  if (base && base.locale !== targetLocale) return skipped("translation-unavailable", `${target}の公開中の版を読めません。`);
  const others = await Promise.all((base?.items ?? []).filter((pin) => cmsItemKey(pin) !== key).map((pin) => store.item(site.siteId, targetLocale, pin)));
  // 参照は同じ言語の release の中で解決する。訳の無い項目への参照は訳の側から外す。
  const resolved = resolveLocalizedReferences(site.state.schema, [...others, localized.item]);
  const omitted = resolved.omittedItems.find((entry) => cmsItemKey(entry) === key);
  if (omitted) return skipped("translation-incomplete", `${target}の参照先が公開されていません。`, omitted.missingFieldIds);
  // 参照を外して値が変わった項目は、新しい版にする（同じ版の中身は変えない）。
  const previous = new Set(others);
  const revisions = resolved.revisions.map((item) => previous.has(item) || item === localized.item ? item : { ...item, revision: opaque("rev") });
  const kept = new Set(others.map(({ revision }) => revision));
  const context = await localizationReleaseContext(store, site, targetLocale, revisions, { previous: base });
  const planned = planCmsRelease({ siteId: site.siteId, locale: targetLocale, schemaRevision: site.state.schema.schemaRevision,
    routeTableRevision: context.routeTable.revision, expectedReleaseId: context.currentReleaseId,
    items: revisions.map(({ collectionId, itemId, revision }) => ({ collectionId, itemId, revision })), redirects: base?.redirects ?? [] },
  opaque("release"), context);
  if (planned.status === "conflict") return skipped("translation-unavailable", `${target}の公開中の版が変わりました。もう一度公開してください。`);
  if (planned.status === "invalid") return skipped("translation-unavailable", `${target}の訳を公開できません。${planned.problems[0]?.message ?? ""}`);
  return { status: "ready", snapshot: planned.proposal.snapshot, revisions: revisions.filter(({ revision }) => !kept.has(revision)) };
}

async function localizationReleaseOperation(store: CmsStore, site: Site, operation: Operation, body: Record<string, unknown>) {
  if (operation !== "cms.localization.release.current") return notFound();
  exact(body, ["siteId"]);
  const targetLocale = cmsLocalizationTargetLocale(site.state.locale);
  const current = site.state.localizedReleases?.[targetLocale] ?? null;
  return json({ snapshot: current ? await store.snapshot(site.siteId, current.id) : null, sourceLocale: site.state.locale,
    locale: targetLocale, releaseId: current?.id ?? null, routeTableRevision: (await store.routeTable(site, "cms.read", targetLocale)).revision,
    collectionRoot: `/s/${site.slug}/${targetLocale}/cms` });
}

async function previewOperation(store: CmsStore, site: Site, operation: "cms.preview.prepare" | "cms.preview.read", body: Record<string, unknown>) {
  if (operation === "cms.preview.prepare") {
    exact(body, ["siteId", "collectionId", "itemId", "revision"]);
    const item = storedItem(site, cmsId(body.collectionId, "collectionId"), cmsId(body.itemId, "itemId"));
    if (!item || item.removedAt !== null || item.revision !== body.revision) return notFound();
    const expires = nowSeconds() + PREVIEW_TTL;
    const token = await store.makeToken(site, "cms.read", "preview", { ...item, schemaRevision: site.state.schema.schemaRevision }, expires);
    return token ? json({ previewId: token, expiresAt: iso(expires) }) : forbidden();
  }
  exact(body, ["siteId", "previewId"]);
  if (!tokenId(body.previewId)) return invalid();
  const entry = await store.readToken<ItemMeta & { schemaRevision: string }>(site, "cms.read", "preview", body.previewId as string);
  if (!entry || entry.expires <= nowSeconds() || entry.payload.schemaRevision !== site.state.schema.schemaRevision) return notFound();
  const current = storedItem(site, entry.payload.collectionId, entry.payload.itemId);
  if (!current || current.removedAt !== null || current.revision !== entry.payload.revision) return notFound();
  const item = await store.item(site.siteId, site.state.locale, entry.payload);
  if (!await store.consumePreview(site, body.previewId as string)) return notFound();
  return json({ preview: previewContent(site.state.schema, { ...item, path: null }), expiresAt: iso(entry.expires) });
}

async function executeV2(request: Request, store: CmsStore, scope: CmsScope, route: string) {
  const operation = route as Operation;
  const capability = Object.hasOwn(CMS_V2_OPERATIONS, operation) ? CMS_V2_OPERATIONS[operation as CmsV2Operation]
    : Object.hasOwn(MANAGED_CMS_EXTRA_OPERATIONS, operation) ? MANAGED_CMS_EXTRA_OPERATIONS[operation as keyof typeof MANAGED_CMS_EXTRA_OPERATIONS] : null;
  if (Object.hasOwn(REMOVED_OPERATIONS, route)) return json({ error: "operation_removed", reason: REMOVED_OPERATIONS[route] }, 410);
  if (!capability && route !== "discover") return notFound();
  if (route === "discover") {
    if (request.method !== "GET") return error("method_not_allowed", 405);
    if (request.body !== null) return invalid();
    if (scope.actor.clientId !== undefined) {
      const capabilities = ["cms.read", "cms.edit", "cms.publish"] as const;
      const granted = await Promise.all(capabilities.map((cap) => store.site(scope, cap)));
      const site = granted.find((entry) => entry !== null);
      return site ? json(discoverCmsContract(site.state.schema, capabilities.filter((_, index) => granted[index] !== null))) : forbidden();
    }
    const site = await store.site(scope, "cms.read");
    return site ? json(discoverCmsContract(site.state.schema, cmsRoleCapabilities(site.role))) : forbidden();
  }
  const site = await store.site(scope, capability!);
  if (!site) return forbidden();
  if (request.method !== "POST") return error("method_not_allowed", 405);
  const maxBody = operation === "cms.release.plan" ? MAX_RELEASE_BODY : operation === "cms.items.save" ? MAX_ITEM_SAVE_BODY : MAX_BODY;
  const body = await readBody(request, scope, maxBody);
  if (!body || body.siteId !== site.siteId) return invalid();
  const cap = capability!;
  let mutation: Mutation | null = null;
  if (MUTATIONS.has(operation)) {
    const header = request.headers.get(OPERATION_KEY_HEADER);
    const operationId = operation === "cms.schema.apply" || operation === "cms.release.apply"
      ? parseCmsApplyInput(body, scope.siteId).operationId : parseOperationId(header);
    if (header !== null && header !== operationId) return invalid();
    mutation = { site, capability: cap, operation, operationId, inputDigest: await digest(body) };
    const same = await replay(store, mutation);
    if (same) return same;
  }
  switch (operation) {
    case "cms.schema.read":
      exact(body, ["siteId"]);
      return json(site.state.schema);
    case "cms.schema.plan":
    case "cms.schema.apply":
      return schemaOperation(store, site, cap, operation, body, mutation);
    case "cms.release.plan":
    case "cms.release.apply":
      return releaseOperation(store, site, cap, operation, body, mutation);
    case "cms.release.status": {
      // 互換のため残す。公開は要求の中で終わるので、受領記録の結果をそのまま返す（#528）。
      exact(body, ["siteId", "operationId"]);
      const receipt = await store.receipt(site, cap, parseOperationId(body.operationId));
      if (receipt?.operation !== "cms.release.apply") return json({ status: "not_found" }, 404);
      const result = record(JSON.parse(receipt.result_json), "receipt");
      if (result.status !== "published") return json(result);
      return json({ ...result, delivery: { state: "delivered", failure: null,
        deliveredAt: record(result.result, "receipt.result").publishedAt ?? null } });
    }
    case "cms.release.current": {
      exact(body, ["siteId"]);
      const [snapshot, routeTable, templates] = await Promise.all([currentSnapshot(store, site), store.routeTable(site, cap), cmsDetailTemplates(store, site)]);
      // `templatePaths` は collection ごとの詳細テンプレートの基準パス。設定の画面は、これがある collection の URL をテンプレートのものとして見せる。
      return json({ snapshot, locale: site.state.locale, routeTableRevision: routeTable.revision, collectionRoot: `/s/${site.slug}/cms`,
        templatePaths: Object.fromEntries(templates.paths) });
    }
    case "cms.release.snapshot": {
      exact(body, ["siteId", "releaseId"]);
      const snapshot = await store.historicalSnapshot(site, cmsId(body.releaseId, "releaseId"));
      return snapshot ? json({ snapshot }) : notFound();
    }
    case "cms.preview.prepare":
    case "cms.preview.read":
      return previewOperation(store, site, operation, body);
    case "cms.localization.overview":
    case "cms.localization.items.list":
    case "cms.localization.items.read":
    case "cms.localization.items.command":
    case "cms.localization.items.translate":
    case "cms.localization.jobs.read":
      return localizationOperation(store, site, operation, body, mutation);
    case "cms.localization.release.current":
      return localizationReleaseOperation(store, site, operation, body);
    default:
      return itemOperation(store, site, operation, body, mutation);
  }
}

/**
 * 公開できない理由。定義の変更をまだ公開していない間は、公開中の項目が前の定義の版のままなので release に入れられない。
 * 項目ごとの「選択した版を公開できません。」の代わりに、先に定義を公開することを1回だけ伝える。
 */
function releaseProblems(site: Site, published: CmsReleaseSnapshot | null, problems: readonly CmsProblem[]): readonly CmsProblem[] {
  if (!published || published.schema.schemaRevision === site.state.schema.schemaRevision) return problems;
  const rest = problems.filter(({ code, itemId, fieldId }) => code !== "value" || itemId === undefined || fieldId !== undefined);
  return rest.length === problems.length ? problems : [{ code: "value", message: CMS_DEFINITION_UNPUBLISHED_MESSAGE }, ...rest];
}
const CMS_DEFINITION_UNPUBLISHED_MESSAGE = "CMS の定義の変更がまだ公開されていません。先に、デザインエディタの「公開」（niho-edit は publish）で「CMS の定義」を公開してください。";

function legacyFields(site: Site, problems: readonly CmsProblem[]) {
  return problems.map((problem) => ({ field: site.state.schema.collections.find(({ id }) => id === problem.collectionId)?.fields
    .find(({ fieldId }) => fieldId === problem.fieldId)?.key ?? "_base", message: problem.message }));
}

/**
 * CMS の項目の公開（#528）。日本語の下書きと、訳（英語）がそろっていればその訳を、1つの確定で公開する。
 * 訳が無い・そろっていない・公開できないときは、日本語だけを公開し、理由を `warnings` で返す。
 * 公開中の版・release・URL 表は、この要求の中で1回ずつだけ読む。応答は公開後の項目で、画面は読み直さない。
 */
async function publishCmsItemOnce(store: CmsStore, site: Site, draft: CmsItemRevision, item: CollectionItem,
  body: Record<string, unknown>, mutation: Mutation, context: EditorContext) {
  exact(body, ["expectedVersion", "operationId", ...(Object.hasOwn(body, "redirect") ? ["redirect"] : []), ...(Object.hasOwn(body, "translate") ? ["translate"] : [])]);
  if (typeof body.expectedVersion !== "string" || body.redirect !== undefined && typeof body.redirect !== "boolean"
    || body.translate !== undefined && typeof body.translate !== "boolean") return invalid();
  if (body.expectedVersion !== draft.revision) return error("version_conflict", 409);
  const base = context.current;
  if (base) store.remember(base);
  // 公開中の版と同じ版なら、元の言語の release は作り直さない（英語だけが変わる公開）。
  const unchanged = base?.items.some((pin) => cmsItemKey(pin) === cmsItemKey(draft) && pin.revision === draft.revision) === true;
  let source: CmsReleaseSnapshot | null = null;
  if (!unchanged) {
    // URL 表に予約するのは汎用の詳細のパス（`item.path` は編集画面に見せる詳細ページのアドレス）。
    const ready = await planCmsDraftRelease(store, site, base,
      [{ item: draft, path: collectionPublicPath(cmsCollection(site.state.schema, draft.collectionId), draft.values) }], body.redirect === true);
    if (ready.status === "conflict") return error("version_conflict", 409);
    if (ready.status === "invalid") return json({ error: "validation_failed", fields: legacyFields(site, releaseProblems(site, base, ready.problems)) }, 422);
    source = ready.proposal.snapshot;
    store.remember(source);
  }
  let targetLocale: string | null = null;
  try { targetLocale = cmsLocalizationTargetLocale(site.state.locale); } catch { targetLocale = null; }
  const at = dateNow();
  // 訳の URL 表は、同じ公開で出す元の言語の release の公開パスを予約済みにする。
  const localized = targetLocale === null ? null : await planLocalizedItemRelease(store,
    source ? { ...site, state: { ...site.state, current: { id: source.releaseId, at }, routeTableRevision: source.routeTable.revision } } : site,
    draft, targetLocale);
  const releases = [...(source ? [source] : []), ...(localized?.status === "ready" ? [localized.snapshot] : [])];
  // 英語の自動翻訳（#909）。翻訳器があれば、項目の設定（`translate` で変える。既定はオン）がオンで、英語に直すところがあるときに、
  // 公開の後で訳して公開する予約をする。そろった訳は今までどおり同じ公開で出す（設定がオフでも変えない）。
  const itemKey = store.translator && targetLocale !== null ? cmsLocalizationItemKey(draft.collectionId, draft.itemId) : null;
  const autoTranslate = itemKey === null ? undefined : typeof body.translate === "boolean" ? body.translate
    : (await readCmsTranslationJob(store.db, site.siteId, itemKey).catch(() => null))?.auto_publish !== 0;
  const queue = autoTranslate === true && localized?.status === "skipped"
    && (localized.warning.code === "translation-missing" || localized.warning.code === "translation-incomplete");
  // 応答の公開日時は、その項目を最後に（内容が変わって）公開した時刻。
  const publishedAt = source ? source.items.find((entry) => cmsItemKey(entry) === cmsItemKey(draft))?.contentModifiedAt ?? at : item.publishedAt ?? at;
  const warnings: readonly CmsPublishWarning[] = queue ? [{ code: "translation-queued", message: CMS_TRANSLATION_QUEUED_MESSAGE }]
    : localized?.status === "skipped" ? [localized.warning] : [];
  const result = { status: "published", operationId: mutation.operationId,
    item: { ...item, status: "published", publishedAt, ...(autoTranslate === undefined ? {} : { autoTranslate }) },
    locales: releases.map(({ locale }) => locale), warnings };
  let response: Response;
  // 元の言語も訳も変わらなければ、何も切り替えない。
  if (!releases.length) {
    const [base, registration] = await Promise.all([
      resolvePublicationBase(store.db, site.siteId, { mode: { kind: "live", published: context.edition }, publicOrigin: store.publicOrigin ?? null }),
      managedRegistration(store.db, site.projectId, site.siteId)
    ]);
    response = json({ ...result, ...(base && registration ? { publicationTarget: { siteName: registration.site_name, publicBaseUrl: base.url } } : {}) });
  } else {
    const revisions = localized?.status === "ready" ? localized.revisions : [];
    await Promise.all(revisions.map((entry) => store.put(itemBlobKey(site.siteId, entry.locale, entry), entry)));
    // 計画の基にした公開版のときだけ公開する。
    response = await publishRelease(store, mutation, releases, { at, expectedEdition: context.edition.version, edition: context.edition, legacy: true,
      revisions, result });
  }
  // 予約と設定の保存は公開が成功した後。保存に失敗しても公開の応答は成功のまま（ログだけ）。
  if (itemKey !== null && response.ok) {
    try {
      if (queue) await queueCmsTranslation(store.db, { siteId: site.siteId, itemKey, revision: draft.revision, projectId: site.projectId, actor: site.actor });
      else {
        if (typeof body.translate === "boolean") await saveCmsAutoTranslate(store.db, site.siteId, itemKey, body.translate);
        // 英語が同じ公開で出た、または自動で出さないことにした項目は、前の予約・失敗を残さない。
        if (autoTranslate === false || localized?.status === "ready") await endCmsTranslationJob(store.db, site.siteId, itemKey);
      }
    } catch (cause) {
      console.error("NIHO Studio CMS translation queue failed", cause instanceof Error ? cause.name : "UnknownError");
    }
  }
  return response;
}

/** 自動翻訳の翻訳器があるとき、項目の「英語も自動で訳して公開する」を項目に添える（GUI の「公開 ▾」）。 */
async function withAutoTranslate(store: CmsStore, site: Site, item: CollectionItem, target: { collectionId: string; itemId: string }): Promise<CollectionItem> {
  if (!store.translator) return item;
  try { cmsLocalizationTargetLocale(site.state.locale); } catch { return item; }
  const row = await readCmsTranslationJob(store.db, site.siteId, cmsLocalizationItemKey(target.collectionId, target.itemId));
  return { ...item, autoTranslate: row?.auto_publish !== 0 };
}

export function managedCmsLegacySpec(operation: string) {
  return Object.hasOwn(LEGACY, operation) ? LEGACY[operation as LegacyOp] : null;
}

async function executeLegacy(request: Request, store: CmsStore, scope: CmsScope, route: string) {
  const [name, ...args] = route.split("/"), operation = name as LegacyOp, spec = managedCmsLegacySpec(operation);
  if (!spec || args.length !== spec[2]) return notFound();
  const [method, capability] = spec;
  if (request.method !== method) return error("method_not_allowed", 405);
  const site = await store.site(scope, capability);
  if (!site) return forbidden();
  if (method === "GET" && request.body !== null) return invalid();
  if (operation === "cms.schema") {
    // 項目のアドレスの前置きは、編集画面に見せる詳細ページのもの（項目の `path` と同じ）。
    const { prefixes } = await cmsDetailTemplates(store, site);
    return json({ collections: cmsLegacyCollections(site.state.schema).map((definition) =>
      prefixes.has(definition.id) ? { ...definition, pathPrefix: prefixes.get(definition.id)! } : definition) });
  }
  if (operation === "cms.operation-status") {
    const id = args[0]!;
    if (!UUID_V4.test(id.toLowerCase())) return invalid();
    const receipt = await store.receipt(site, capability, id);
    if (!receipt) return json({ status: "unknown", operationId: id });
    // 互換のため残す。公開は要求の中で終わり、受領記録は公開と同じ確定で書くので、記録の結果をそのまま返す（#528）。
    return json({ status: "completed", operationId: id, httpStatus: 200, result: JSON.parse(receipt.result_json) as unknown });
  }
  let body: Record<string, unknown> | null = null, mutation: Mutation | null = null;
  if (method !== "GET") {
    const requestedVersion = request.headers.get(VERSION_HEADER) === "2" ? 2 : undefined;
    if (checkCmsWriteVersion(site.state.schema, requestedVersion, site.state.schema.schemaRevision).status !== "allowed")
      return error("unsupported_version", 409);
    body = await readBody(request, scope);
    if (!body || typeof body.operationId !== "string" || !UUID_V4.test(body.operationId.toLowerCase())) return invalid();
    const header = request.headers.get(OPERATION_KEY_HEADER);
    if (header !== null && header !== body.operationId) return invalid();
    mutation = { site, capability, operation, operationId: body.operationId, inputDigest: await digest({ args, body }) };
    const same = await replay(store, mutation);
    if (same) return same;
  }
  const collectionId = cmsId(args[0], "collectionId"), collection = site.state.schema.collections.find(({ id }) => id === collectionId);
  if (!collection) return notFound();
  if (operation === "cms.create") {
    exact(body!, ["operationId"]);
    if (!collection.capabilities.create) return forbidden();
    return saveDraft(store, mutation!, { collectionId, itemId: opaque("item"), values: await newItemValues(collection, mutation!), create: true, legacy: true });
  }
  const context = await editorContext(store, site);
  if (operation === "cms.list") {
    const rows = await Promise.all(Object.values(site.state.items).filter((item) => item.collectionId === collectionId && item.removedAt === null)
      .map(async (meta) => ({ meta, item: await store.item(site.siteId, site.state.locale, meta) })));
    const covers = await workspaceCoverUrls(store, site.siteId, collection.imageField, rows.map(({ item }) => item));
    const items = rows.map(({ item, meta }) => {
      const { version: _version, values: _values, ...summary } = workspaceItem(site, item, meta, context, covers.get(item.itemId));
      return summary;
    });
    return json({ collectionId, items });
  }
  const itemId = cmsId(args[1], "itemId"), meta = storedItem(site, collectionId, itemId);
  if (!meta || meta.removedAt !== null) return notFound();
  const draft = await store.item(site.siteId, site.state.locale, meta);
  const covers = await workspaceCoverUrls(store, site.siteId, collection.imageField, [draft]);
  const item = workspaceItem(site, draft, meta, context, covers.get(itemId));
  if (operation === "cms.read") return json({ item: await withAutoTranslate(store, site, item, { collectionId, itemId }) });
  if (operation === "cms.save") {
    exact(body!, ["expectedVersion", "operationId", "values"]);
    if (body!.expectedVersion !== draft.revision) return json({ error: "version_conflict", current: item }, 409);
    const definition = cmsLegacyCollections(site.state.schema).find(({ id }) => id === collectionId)!;
    const rawValues = record(body!.values, "values");
    keys(rawValues, definition.fields.map(({ key }) => key), "values");
    const normalized = parseCollectionValues(rawValues, definition);
    const values = parseCmsValues(Object.fromEntries(collection.fields.map(({ fieldId, key }) => [fieldId, normalized[key]])), collection);
    return saveDraft(store, mutation!, { collectionId, itemId, values, create: false, legacy: true });
  }
  return publishCmsItemOnce(store, site, draft, item, body!, mutation!, context);
}

export async function managedCmsApi(request: Request, store: CmsStore, scope: CmsScope, operation: string, version: 1 | 2) {
  if (new URL(request.url).search) return invalid();
  try {
    return version === 2 ? await executeV2(request, store, scope, operation) : await executeLegacy(request, store, scope, operation);
  } catch (failure) {
    if (failure instanceof DocumentValidationError) return invalid();
    throw failure;
  }
}
