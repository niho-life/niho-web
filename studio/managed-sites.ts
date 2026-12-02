import { CmsStore, blobSize, cmsPathReserved, dateNow, digest, nowSeconds,
  routeTableKey, snapshotKey, type CmsReleaseCommit, type CmsReleaseRecords, type Site } from "./managed-cms-store.js";
import { managedLivePreviewCmsSnapshots } from "./managed-live-preview-cms.js";
import { livePreviewOrigin as parseLivePreviewOrigin, livePreviewToken, livePreviewUrl } from "./managed-live-preview.js";
import { planCmsDraftRelease } from "./managed-cms-release.js";
import { ManagedPagePublicationError, managedCmsDetailRoutes, managedPagePublicationFailureMessage, prepareManagedPagePublicationBatch,
  managedCmsItemRouteKey, renderManagedPage,
  type ManagedPageAlternate, type ManagedPagePublicationTarget, type ManagedPublicationCurrent } from "./managed-page-publication.js";
import { MAX_PUBLICATION_HISTORY_PATHS, commitPublication, preparePublicationSql, publicationCommitStatements, publicationGates, resolvePublicationBase,
  type PublicationCommit, type PublicationSql, type PublicationStatement } from "./managed-publication-commit.js";
import { localizedPathIdentity } from "./managed-locale-links.js";
import { loadPublishedSiteManifest, preparePublishedManifest, type PreparedPublishedManifest, type PublishedPage, type PublishedRoute, type PublishedSiteManifest } from "./managed-publication.js";
import { editionPageKey, editionRecord, importConfirmedPages, readPublishedEdition, type PublishedEdition } from "./managed-edition.js";
import { prepareManagedCmsStaticRoutes } from "./managed-cms-static.js";
import { MAX_MANAGED_PAGE_BYTES, readPageSource, readPageSourceObject, storePageSource, type PageSourceRow } from "./managed-page-source.js";
import { parsePageDocument, type PageDocument, type PageNode } from "../src/core.js";
import { composeSiteFrame } from "../src/site-frame.js";
import { assetKey, uniqueAssetReferences } from "../src/assets.js";
import { documentResourceUrls, studioAssetReferencesInUrls } from "./managed-assets.js";
import { DocumentValidationError } from "../src/validation-utils.js";
import { cmsDetailArticle, cmsDetailBaseInvalid, cmsDetailBasePath, cmsPageBindingProblems, cmsRichTextContainerIds, matchesCmsPageDetailItem,
  parseCmsPageBindings, resolveCmsPageBindings, type CmsPageBindingsDocument } from "../src/cms-page-bindings.js";
import { cmsDraftMatchesPublishedValues } from "./managed-cms-model.js";
import { cmsRichTextProjection, cmsRichTextText } from "./managed-cms-rich-text.js";
import { cmsId, cmsItemKey } from "../src/cms-v2-schema.js";
import type { CmsItemRevision, CmsReleaseSnapshot } from "../src/cms-v2.js";
import type { CmsRouteReservation } from "../src/cms-v2-routes.js";
import { collectionPublicPath } from "../src/collection-model.js";
import { isEditingApiVersion } from "../src/editing-client.js";
import { createPageEditingApi, type EditingActor, type EditingCapability, type EditingLivePreviewHostAdapter, type EditingPageTarget,
  type EditingPublicationChanges, type EditingSitePublicationHistory, type EditingSitePublicationRollbackResult,
  type EditingSitePublishInput, type EditingSitePublishResult } from "../src/editing-api.js";
import type { EditingPageApplied } from "../src/editing-page-operations.js";
import { normalizePageChange, pageChangeProblems } from "../src/editor-model.js";
import type { EditorPage, EditorPageChange, EditorPublishPageInput } from "../src/editor-types.js";
import { matchesTemplatePath, validatePagePath } from "../src/pages.js";
import { managedBlockContracts, parseManagedPublicPolicy, readManagedPublicPolicy, registeredNihoEmbed } from "./managed-embed-contract.js";
import type { ManagedPublicPolicy } from "./managed-embed-contract.js";
import { parseManagedSiteSeoSettings } from "../src/managed-seo-settings.js";
import { parseManagedSiteRedirects, type ManagedSiteRedirect } from "../src/managed-site-redirects.js";
import { managedSiteStylesAdapter, readManagedPublishedSiteStyles, readManagedSiteStyles, siteStylesForPublication } from "./managed-site-styles.js";
import type { EditingSiteStylesPublishRequest, EditingSiteStylesPublishResult } from "../src/editing-site-styles.js";

type D1Meta = { readonly changes?: number };
type D1Result<T> = { readonly results?: readonly T[]; readonly success: boolean; readonly meta?: D1Meta };
type D1Statement = {
  bind(...values: readonly unknown[]): D1Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<D1Result<T>>;
};
export type ManagedD1 = {
  prepare(query: string): D1Statement;
  batch<T>(statements: readonly D1Statement[]): Promise<readonly D1Result<T>[]>;
};
export type ManagedPublicHtmlCache = {
  match(request: Request): Promise<Response | undefined | null>;
  put(request: Request, response: Response): Promise<void>;
};
export type ManagedActor = {
  readonly subject: string;
  readonly email: string;
  readonly cliClientId?: string;
  /** CLI はブラウザの Origin / Sec-Fetch-Site を持たない。 */
  readonly cli: boolean;
};
export type ManagedProjectRegistration = {
  readonly project_id: string;
  readonly site_id: string;
  readonly slug: string;
  readonly public_domain: string | null;
  readonly published_page_count: number;
  readonly published_path: string | null;
  readonly updated_at: number | null;
  readonly last_published_at: number | null;
};

type ManagedPageRow = PageSourceRow & {
  readonly project_id: string;
  readonly site_id: string;
  readonly slug: string;
  readonly public_domain: string | null;
  readonly cms_locale: string;
  readonly title: string;
  readonly path: string;
  readonly visibility: "public" | "private";
  readonly current_version: string;
  readonly page_catalog_version: string;
  readonly current_revision: number;
  readonly published_revision: number | null;
  readonly bindings_json: string | null;
  readonly source_revision: number | null;
};

const CMS_DETAIL_SLUG = /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/u;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const LOCALE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u;
const MANIFEST_VERSION = /^[0-9a-f]{64}$/u;
const PRIMARY_DOMAIN = "(SELECT host.hostname FROM managed_site_hosts AS host WHERE host.site_id = ms.site_id AND host.is_primary = 1 AND host.path_prefix = '' LIMIT 1)";
const MAX_EDITOR_BODY = MAX_MANAGED_PAGE_BYTES;
const MAX_MUTATION_BODY = 16 * 1024;


function responseHeaders(contentType = "application/json; charset=utf-8"): Headers {
  return new Headers({
    "Cache-Control": "no-store",
    "Content-Type": contentType,
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY"
  });
}
function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: responseHeaders() });
}
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort(), wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}
function hasExactDeletePageChangeKeys(value: unknown): boolean {
  const change = record(value);
  if (change?.action !== "delete") return true;
  const target = record(change.target);
  return exactKeys(change, ["action", "target"]) && target !== null && exactKeys(target, ["siteId", "pageId", "locale"]);
}
function changed(result: D1Result<unknown> | undefined): boolean {
  // D1 may include rows changed by triggers in `meta.changes`; a guarded single-row
  // mutation is successful when at least its target row changed.
  return result?.success === true && (result.meta?.changes ?? 0) >= 1;
}
function safeTitle(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 120 && !/[\u0000-\u001f\u007f]/u.test(value);
}
type ManagedSeoWarning = { code: "missing-description" | "missing-alt" | "japanese-in-english" | "duplicate-title" | "duplicate-description" | "broken-internal-link"; message: string };

function boundedManagedSeoWarnings(warnings: readonly ManagedSeoWarning[]): ManagedSeoWarning[] {
  return warnings.slice(0, 100).map((warning) => ({ ...warning,
    message: warning.message.length <= 1000 ? warning.message : `${warning.message.slice(0, 999).replace(/[\uD800-\uDBFF]$/u, "")}…`
  }));
}

function seoComparisonKey(value: string | undefined): string | null {
  const normalized = value?.trim().replace(/\s+/gu, " ").toLocaleLowerCase();
  return normalized || null;
}

function opaqueVersion(): string { return `p.${crypto.randomUUID()}`; }
function opaqueId(prefix: string): string { return `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`; }
function managedProjectD1FailureKind(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/CHECK constraint/iu.test(message)) return "d1-check-constraint";
  if (/FOREIGN KEY constraint/iu.test(message)) return "d1-foreign-key-constraint";
  if (/UNIQUE constraint/iu.test(message)) return "d1-unique-constraint";
  return "d1-error";
}

export function publicSitesOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && url.origin === value && url.pathname === "/" && !url.search && !url.hash ? value : null;
  } catch { return null; }
}
export function managedPageUrl(origin: string, slug: string, path: string, customDomain?: string | null): string {
  return customDomain ? `https://${customDomain}${path}` : `${origin}/s/${slug}${path}`;
}

function normalizeManagedPublicDomain(value: unknown, requestHost: string, publicHost: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > 253 || value !== value.trim() || /[\u0000-\u0020\u007f/:?#@\\]/u.test(value)) return null;
  const domain = value.toLowerCase();
  if (domain.length < 4 || domain === requestHost || domain === publicHost ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(domain)) return null;
  return domain;
}

export async function readJson(request: Request, actor: ManagedActor, maximum: number): Promise<Record<string, unknown> | null> {
  if (!actor.cli && (request.headers.get("Origin") !== new URL(request.url).origin || request.headers.get("Sec-Fetch-Site") !== "same-origin")) return null;
  if (request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") return null;
  const declared = request.headers.get("Content-Length");
  if (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > maximum)) return null;
  const reader = request.body?.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maximum) { await reader.cancel(); return null; }
      chunks.push(chunk.value);
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown); }
  catch { return null; }
}

function initialDocument(siteId: string, pageId: string, locale: string, title: string): PageDocument {
  return parsePageDocument({
    schemaVersion: 1, siteId, pageId, locale, revision: 1, title, tokens: {},
    body: [{ type: "element", id: "main", tag: "main", children: [
      { type: "element", id: "heading", tag: "h1", children: [{ type: "text", text: title }] }
    ] }]
  });
}

export async function createManagedProject(request: Request, store: CmsStore, actor: ManagedActor, origin: string, previewOrigin?: string | null): Promise<Response> {
  const { db, bucket } = store;
  const body = await readJson(request, actor, MAX_MUTATION_BODY);
  if (!body || !exactKeys(body, ["title", "slug", "locale"]) || !safeTitle(body.title)
    || typeof body.slug !== "string" || body.slug.length > 63 || !SLUG.test(body.slug)
    || typeof body.locale !== "string" || body.locale.length > 40 || !LOCALE.test(body.locale)) return json({ error: "invalid_request" }, 400);
  if (origin === new URL(request.url).origin) return json({ error: "public_origin_must_be_separate" }, 503);
  const existing = await db.prepare("SELECT 1 AS found FROM managed_sites WHERE slug = ?1 LIMIT 1").bind(body.slug).first<{ readonly found: number }>();
  if (existing) return json({ error: "slug_taken" }, 409);

  const projectId = opaqueId("project"), siteId = opaqueId("site"), pageId = "home", version = opaqueVersion();
  const document = initialDocument(siteId, pageId, body.locale, body.title);
  const source = await storePageSource(bucket, document, version);
  if (!source) return json({ error: "invalid_document" }, 400);
  const displayName = actor.email.length <= 120 ? actor.email : "Project owner";
  const hostname = new URL(origin).hostname.toLowerCase(), previewHostname = previewOrigin ? new URL(previewOrigin).hostname.toLowerCase() : null;
  const expectedStatementCount = 8 + (previewHostname && previewHostname !== hostname ? 1 : 0);
  let results: readonly D1Result<unknown>[];
  try {
    results = await db.batch([
      db.prepare("INSERT INTO projects (id, name) VALUES (?1, ?2)").bind(projectId, body.title),
      db.prepare("INSERT INTO sites (id, project_id, name, public_origin) VALUES (?1, ?2, ?3, NULL)").bind(siteId, projectId, body.title),
      db.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name, email) VALUES (?1, ?2, 'owner', ?3, ?4)").bind(projectId, actor.subject, displayName, actor.email),
      db.prepare("INSERT INTO managed_sites (site_id, slug, created_by_subject) VALUES (?1, ?2, ?3)").bind(siteId, body.slug, actor.subject),
      db.prepare("INSERT INTO managed_pages (site_id, page_id, locale, title, path, visibility, current_version, current_revision) VALUES (?1, ?2, ?3, ?4, '/', 'public', ?5, 1)")
        .bind(siteId, pageId, body.locale, body.title, version),
      db.prepare(`INSERT INTO managed_page_versions (site_id, page_id, locale, revision, document_json, kind, created_by_subject,
                                                       document_key, document_digest, link_index_json)
                  VALUES (?1, ?2, ?3, 1, '{}', 'initial', ?4, ?5, ?6, ?7)`)
        .bind(siteId, pageId, body.locale, actor.subject, source.key, source.digest, source.linkIndex),
      db.prepare("INSERT INTO managed_site_hosts (hostname, path_prefix, site_id, noindex, is_primary) VALUES (?1, ?2, ?3, 0, 1)")
        .bind(hostname, `/s/${body.slug}`, siteId),
      ...(previewHostname && previewHostname !== hostname ? [db.prepare("INSERT INTO managed_site_hosts (hostname, path_prefix, site_id, noindex) VALUES (?1, ?2, ?3, 1)")
        .bind(previewHostname, `/s/${body.slug}`, siteId)] : []),
      db.prepare("INSERT INTO managed_site_audit (id, project_id, site_id, actor_subject, action, page_id) VALUES (?1, ?2, ?3, ?4, 'site.created', 'home')")
        .bind(crypto.randomUUID(), projectId, siteId, actor.subject)
    ]);
  } catch (error) {
    if (error instanceof Error && /(?:UNIQUE|managed_sites\.slug)/iu.test(error.message)) return json({ error: "slug_taken" }, 409);
    console.error("NIHO Studio managed project D1 batch failed", managedProjectD1FailureKind(error));
    throw error;
  }
  const failedStatements = results.flatMap((result, index) => result.success ? [] : [index]);
  if (results.length !== expectedStatementCount || failedStatements.length) {
    console.error("NIHO Studio managed project D1 batch returned an invalid result", failedStatements.length ? failedStatements : "statement-count-mismatch");
    throw new Error("managed project batch failed");
  }
  return json({ status: "created", projectId, siteId, editorPath: `/projects/${projectId}/sites/${siteId}/editor` }, 201);
}

export async function managedRegistration(db: ManagedD1, projectId: string, siteId: string): Promise<{ readonly slug: string; readonly public_domain: string | null; readonly site_name: string } | null> {
  return db.prepare(`SELECT ms.slug, ${PRIMARY_DOMAIN} AS public_domain, s.name AS site_name FROM managed_sites AS ms JOIN sites AS s ON s.id = ms.site_id WHERE s.project_id = ?1 AND s.id = ?2 LIMIT 1`)
    .bind(projectId, siteId).first<{ readonly slug: string; readonly public_domain: string | null; readonly site_name: string }>();
}

async function managedMemberRegistration(db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string): Promise<{ readonly slug: string; readonly public_domain: string | null; readonly site_name: string } | null> {
  return db.prepare(`
    SELECT ms.slug, ${PRIMARY_DOMAIN} AS public_domain, s.name AS site_name
      FROM project_members AS member
      JOIN sites AS s ON s.project_id = member.project_id
      JOIN managed_sites AS ms ON ms.site_id = s.id
     WHERE member.access_subject = ?1 AND member.project_id = ?2 AND s.id = ?3
       AND member.role IN ('owner', 'editor')
     LIMIT 1
  `).bind(actor.subject, projectId, siteId).first<{ readonly slug: string; readonly public_domain: string | null; readonly site_name: string }>();
}

async function managedPublicSettings(request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, origin: string): Promise<Response> {
  const ownerScope = `EXISTS (SELECT 1 FROM sites AS s JOIN project_members AS member ON member.project_id = s.project_id
    WHERE s.id = ?1 AND s.project_id = ?2 AND member.access_subject = ?3 AND member.role = 'owner')`;
  if (request.method === "GET") {
    const row = await db.prepare(`SELECT public_policy_json, public_policy_version FROM managed_sites WHERE site_id = ?1 AND ${ownerScope}`)
      .bind(siteId, projectId, actor.subject).first<{ public_policy_json: string; public_policy_version: string }>();
    if (!row) return json({ error: "forbidden" }, 403);
    const settings = parseManagedPublicPolicy(JSON.parse(row.public_policy_json), origin, { ignoreUnknownKeys: true });
    return settings ? json({ settings, version: row.public_policy_version }) : json({ error: "invalid_settings" }, 500);
  }
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const owner = await db.prepare(`SELECT 1 AS allowed WHERE ${ownerScope}`)
    .bind(siteId, projectId, actor.subject).first<{ allowed: number }>();
  if (!owner) return json({ error: "forbidden" }, 403);
  const body = await readJson(request, actor, MAX_MUTATION_BODY);
  if (!body || !exactKeys(body, ["settings", "expectedVersion"]) || typeof body.expectedVersion !== "string") return json({ error: "invalid_request" }, 400);
  let settingsInput = body.settings;
  // 送らなかった SEO とフォームの通知先は、今の値を引き継ぐ（origin だけの保存で消さない）。
  if (settingsInput && typeof settingsInput === "object" && !Array.isArray(settingsInput) && (!Object.hasOwn(settingsInput, "seo") || !Object.hasOwn(settingsInput, "forms"))) {
    const current = await db.prepare(`SELECT public_policy_json FROM managed_sites WHERE site_id = ?1 AND ${ownerScope}`)
      .bind(siteId, projectId, actor.subject).first<{ public_policy_json: string }>();
    try {
      const currentPolicy = current && parseManagedPublicPolicy(JSON.parse(current.public_policy_json), origin, { ignoreUnknownKeys: true });
      if (currentPolicy && !Object.hasOwn(settingsInput, "seo")) settingsInput = { ...settingsInput,
        seo: { ...currentPolicy.seo, ...(Object.hasOwn(settingsInput, "ga4MeasurementId") ? { ga4MeasurementId: (settingsInput as Record<string, unknown>).ga4MeasurementId as string | null } : {}) } };
      if (currentPolicy?.forms && !Object.hasOwn(settingsInput as object, "forms")) settingsInput = { ...(settingsInput as object), forms: currentPolicy.forms };
    } catch { return json({ error: "invalid_settings" }, 500); }
  }
  const settings = parseManagedPublicPolicy(settingsInput, origin);
  if (!settings) return json({ error: "invalid_settings" }, 422);
  const version = opaqueVersion();
  const [result] = await db.batch([db.prepare(`UPDATE managed_sites SET public_policy_json = ?4, public_policy_version = ?5
    WHERE site_id = ?1 AND public_policy_version = ?6 AND ${ownerScope}`)
    .bind(siteId, projectId, actor.subject, JSON.stringify({ ...settings, ga4MeasurementId: settings.seo.ga4MeasurementId }), version, body.expectedVersion)]);
  return changed(result) ? json({ settings, version }) : json({ error: "conflict" }, 409);
}

async function managedPublicSeoSettings(request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, origin: string): Promise<Response> {
  const ownerScope = `EXISTS (SELECT 1 FROM sites AS s JOIN project_members AS member ON member.project_id = s.project_id
    WHERE s.id = ?1 AND s.project_id = ?2 AND member.access_subject = ?3 AND member.role = 'owner')`;
  if (request.method === "GET") {
    const row = await db.prepare(`SELECT public_policy_json, public_policy_version FROM managed_sites WHERE site_id = ?1 AND ${ownerScope}`)
      .bind(siteId, projectId, actor.subject).first<{ public_policy_json: string; public_policy_version: string }>();
    if (!row) return json({ error: "forbidden" }, 403);
    try {
      const policy = parseManagedPublicPolicy(JSON.parse(row.public_policy_json), origin, { ignoreUnknownKeys: true });
      return policy ? json({ settings: policy.seo, version: row.public_policy_version }) : json({ error: "invalid_settings" }, 500);
    } catch { return json({ error: "invalid_settings" }, 500); }
  }
  if (request.method !== "POST" && request.method !== "PUT") return json({ error: "method_not_allowed" }, 405);
  const body = await readJson(request, actor, MAX_MUTATION_BODY);
  if (!body || !exactKeys(body, ["settings", "expectedVersion"]) || typeof body.expectedVersion !== "string") return json({ error: "invalid_request" }, 400);
  const seo = parseManagedSiteSeoSettings(body.settings);
  if (!seo) return json({ error: "invalid_settings" }, 422);
  const current = await db.prepare(`SELECT public_policy_json, public_policy_version FROM managed_sites WHERE site_id = ?1 AND ${ownerScope}`)
    .bind(siteId, projectId, actor.subject).first<{ public_policy_json: string; public_policy_version: string }>();
  if (!current) return json({ error: "forbidden" }, 403);
  let policy: ManagedPublicPolicy;
  try {
    const parsed = parseManagedPublicPolicy(JSON.parse(current.public_policy_json), origin, { ignoreUnknownKeys: true });
    if (!parsed) return json({ error: "invalid_settings" }, 500);
    policy = { ...parsed, seo };
    if (!parseManagedPublicPolicy(policy, origin)) return json({ error: "invalid_settings" }, 422);
  } catch { return json({ error: "invalid_settings" }, 500); }
  const version = opaqueVersion();
  const [result] = await db.batch([db.prepare(`UPDATE managed_sites SET public_policy_json = ?4, public_policy_version = ?5
    WHERE site_id = ?1 AND public_policy_version = ?6 AND ${ownerScope}`)
    .bind(siteId, projectId, actor.subject, JSON.stringify({ ...policy, ga4MeasurementId: seo.ga4MeasurementId }), version, body.expectedVersion)]);
  return changed(result) ? json({ settings: seo, version }) : json({ error: "conflict" }, 409);
}

async function managedSiteRedirects(request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string,
  origin: string, store?: CmsStore): Promise<Response> {
  const ownerScope = `EXISTS (SELECT 1 FROM sites AS s JOIN project_members AS member ON member.project_id = s.project_id
    WHERE s.id = ?1 AND s.project_id = ?2 AND member.access_subject = ?3 AND member.role = 'owner')`;
  if (request.method === "GET") {
    const result = await db.prepare(`SELECT ms.redirect_version, redirect.locale, redirect.from_path, redirect.to_path
      FROM managed_sites AS ms LEFT JOIN managed_site_redirects AS redirect ON redirect.site_id = ms.site_id
      WHERE ms.site_id = ?1 AND ${ownerScope} ORDER BY redirect.from_path`)
      .bind(siteId, projectId, actor.subject).all<{ redirect_version: string; locale: string | null; from_path: string | null; to_path: string | null }>();
    const rows = result.results ?? [];
    if (!rows.length) return json({ error: "forbidden" }, 403);
    const redirects = rows.flatMap((row): ManagedSiteRedirect[] => row.locale === null || row.from_path === null || row.to_path === null
      ? [] : [{ locale: row.locale, fromPath: row.from_path, toPath: row.to_path }]);
    return json({ redirects, version: rows[0]!.redirect_version });
  }
  if (request.method !== "PUT") return json({ error: "method_not_allowed" }, 405);
  const body = await readJson(request, actor, 512 * 1024);
  if (!body || !exactKeys(body, ["redirects", "expectedVersion"]) || typeof body.expectedVersion !== "string") return json({ error: "invalid_request" }, 400);
  const redirects = parseManagedSiteRedirects(body.redirects, undefined, { includeCmsPaths: true });
  if (!redirects) return json({ error: "invalid_redirects" }, 422);
  const current = await db.prepare(`SELECT redirect_version FROM managed_sites WHERE site_id = ?1 AND ${ownerScope}`)
    .bind(siteId, projectId, actor.subject).first<{ redirect_version: string }>();
  if (!current) return json({ error: "forbidden" }, 403);
  const [registration, state] = await Promise.all([
    managedRegistration(db, projectId, siteId),
    db.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?1 LIMIT 1")
      .bind(siteId).first<{ version: string; manifest_key: string | null }>()
  ]);
  if (!registration) return json({ error: "forbidden" }, 403);
  let preparedManifest: PreparedPublishedManifest | null = null;
  if (state?.manifest_key) {
    if (!store) return json({ error: "publication_storage_unavailable" }, 503);
    // 公開中の転送のうち、保存前の一覧と転送元・転送先が一致しないもの（CMS の URL 変更や詳細テンプレートが作った転送）は残す。
    // 公開時と同じく、同じ転送元では CMS の転送が一覧の転送より優先する。
    const siteRedirectRows = await db.prepare("SELECT from_path, to_path FROM managed_site_redirects WHERE site_id = ?1").bind(siteId)
      .all<{ from_path: string; to_path: string }>();
    if (!siteRedirectRows.success) return json({ error: "publication_storage_unavailable" }, 503);
    const siteRedirects = new Set((siteRedirectRows.results ?? []).map(({ from_path, to_path }) => from_path + "\u0000" + to_path));
    try {
      // 前回の manifest が旧形式でも、新しい manifest には公開中のページと CMS release を書く。
      const edition = await readPublishedEdition(store, siteId, { version: state.version, manifestKey: state.manifest_key });
      // 転送の保存は、公開版の基点を保たず、今の host 設定から基点を作り直す（これまでの挙動）。
      const base = await resolvePublicationBase(db, siteId, { mode: { kind: "hosts" }, publicOrigin: origin });
      if (!base) throw new Error("managed public origin unavailable");
      preparedManifest = await preparePublishedManifest({ bucket: store.bucket, siteId, publicationId: crypto.randomUUID(),
        expectedVersion: state.version, currentManifestKey: state.manifest_key, redirects,
        keepPreviousRedirect: ({ fromPath, toPath }) => !siteRedirects.has(fromPath + "\u0000" + toPath),
        publicBaseUrl: base.url, edition: editionRecord(edition) });
    } catch { return json({ error: "publication_artifact_generation_failed" }, 503); }
  }
  const version = opaqueVersion();
  const expectedVersion = body.expectedVersion;
  const owner: PublicationSql = (bind) => `EXISTS (SELECT 1 FROM sites AS s JOIN project_members AS member ON member.project_id = s.project_id
    WHERE s.id = ${bind(siteId)} AND s.project_id = ${bind(projectId)} AND member.access_subject = ${bind(actor.subject)} AND member.role = 'owner')`;
  const expectedRedirects = (bind: (value: unknown) => string) =>
    `EXISTS (SELECT 1 FROM managed_sites WHERE site_id = ${bind(siteId)} AND redirect_version = ${bind(expectedVersion)})`;
  const replaceRedirects: PublicationStatement[] = [
    (bind, admitted) => `DELETE FROM managed_site_redirects WHERE site_id = ${bind(siteId)} AND ${expectedRedirects(bind)} AND ${admitted}`,
    (bind, admitted) => `INSERT INTO managed_site_redirects (site_id, locale, from_path, to_path)
      SELECT ${bind(siteId)}, json_extract(value, '$.locale'), json_extract(value, '$.fromPath'), json_extract(value, '$.toPath')
      FROM json_each(${bind(JSON.stringify(redirects))}) WHERE ${expectedRedirects(bind)} AND ${admitted}`,
    (bind, admitted) => `UPDATE managed_sites SET redirect_version = ${bind(version)}
      WHERE site_id = ${bind(siteId)} AND redirect_version = ${bind(expectedVersion)} AND ${admitted}`
  ];
  if (!preparedManifest) {
    const results = await db.batch(replaceRedirects.map((statement) => preparePublicationSql(db, (bind) => statement(bind, owner(bind)))));
    return changed(results[2]) ? json({ redirects, version }) : json({ error: "conflict" }, 409);
  }
  const commit = publicationCommitStatements(db, { siteId, projectId, actor,
    expected: { version: preparedManifest.expectedVersion, manifestKey: state!.manifest_key },
    next: { version: preparedManifest.manifestVersion, manifestKey: preparedManifest.manifestKey },
    changedPaths: redirects.map(({ fromPath }) => fromPath), gates: [owner], before: replaceRedirects,
    committed: [publicationGates.siteVersions(siteId, { redirect: version })] });
  const { committed, results } = await commitPublication(store!, commit);
  return committed && changed(results[commit.before + 2]) ? json({ redirects, version }) : json({ error: "conflict" }, 409);
}

async function managedPublicDomain(request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, origin: string): Promise<Response> {
  const ownerScope = `EXISTS (SELECT 1 FROM sites AS s JOIN project_members AS member ON member.project_id = s.project_id
    WHERE s.id = ?1 AND s.project_id = ?2 AND member.access_subject = ?3 AND member.role = 'owner')`;
  const sharedHostname = new URL(origin).hostname.toLowerCase();
  if (request.method === "GET") {
    const row = await db.prepare(`SELECT ${PRIMARY_DOMAIN} AS domain,
        COALESCE((SELECT host.noindex FROM managed_site_hosts AS host WHERE host.site_id = ms.site_id AND host.is_primary = 1 AND host.path_prefix = '' LIMIT 1), 1) AS noindex,
        ms.public_domain_version AS version
      FROM managed_sites AS ms WHERE ms.site_id = ?1 AND ${ownerScope}`)
      .bind(siteId, projectId, actor.subject).first<{ domain: string | null; noindex: number; version: string }>();
    return row ? json({ domain: row.domain, noindex: row.noindex === 1, version: row.version }) : json({ error: "forbidden" }, 403);
  }
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const owner = await db.prepare(`SELECT 1 AS allowed WHERE ${ownerScope}`)
    .bind(siteId, projectId, actor.subject).first<{ allowed: number }>();
  if (!owner) return json({ error: "forbidden" }, 403);
  const body = await readJson(request, actor, MAX_MUTATION_BODY);
  if (!body || !exactKeys(body, ["domain", "expectedVersion", "noindex"]) || typeof body.expectedVersion !== "string" || typeof body.noindex !== "boolean") return json({ error: "invalid_request" }, 400);
  const domain = normalizeManagedPublicDomain(body.domain, new URL(request.url).hostname, new URL(origin).hostname);
  if (body.domain !== null && !domain) return json({ error: "invalid_domain" }, 422);
  const version = opaqueVersion();
  let results: readonly D1Result<unknown>[];
  try {
    results = await db.batch([
      db.prepare(`DELETE FROM managed_site_hosts WHERE site_id = ?1 AND path_prefix = '' AND EXISTS (
        SELECT 1 FROM managed_sites AS ms WHERE ms.site_id = ?1 AND ms.public_domain_version = ?6 AND ${ownerScope})`)
        .bind(siteId, projectId, actor.subject, domain, version, body.expectedVersion),
      db.prepare(`UPDATE managed_site_hosts SET is_primary = CASE WHEN ?4 IS NULL THEN 1 ELSE 0 END
        WHERE site_id = ?1 AND hostname = ?7 AND path_prefix = (SELECT '/s/' || slug FROM managed_sites WHERE site_id = ?1)
          AND EXISTS (SELECT 1 FROM managed_sites AS ms WHERE ms.site_id = ?1 AND ms.public_domain_version = ?6 AND ${ownerScope})`)
        .bind(siteId, projectId, actor.subject, domain, version, body.expectedVersion, sharedHostname),
      ...(domain ? [db.prepare(`INSERT INTO managed_site_hosts (hostname, path_prefix, site_id, noindex, is_primary)
        SELECT ?4, '', ?1, ?7, 1 WHERE EXISTS (
          SELECT 1 FROM managed_sites AS ms WHERE ms.site_id = ?1 AND ms.public_domain_version = ?6 AND ${ownerScope})`)
        .bind(siteId, projectId, actor.subject, domain, version, body.expectedVersion, body.noindex ? 1 : 0)] : []),
      db.prepare(`UPDATE managed_sites SET public_domain_version = ?5
        WHERE site_id = ?1 AND public_domain_version = ?6 AND ${ownerScope}`)
        .bind(siteId, projectId, actor.subject, domain, version, body.expectedVersion)
    ]);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed: managed_site_hosts\./u.test(error.message)) return json({ error: "domain_taken" }, 409);
    throw error;
  }
  if (results.length && changed(results[results.length - 1])) return json({ domain, noindex: domain ? body.noindex : true, version });
  return json({ error: "conflict" }, 409);
}

async function registerManagedEmbed(request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, pageId: string, origin: string): Promise<Response> {
  const body = await readJson(request, actor, MAX_MUTATION_BODY);
  if (!body || !exactKeys(body, ["src", "locale"]) || typeof body.locale !== "string" || !LOCALE.test(body.locale)) return json({ error: "invalid_request" }, 400);
  const row = await pageRow(db, projectId, siteId, pageId, body.locale);
  if (!row) return json({ error: "forbidden" }, 403);
  const publicOrigin = row.public_domain ? `https://${row.public_domain}` : origin;
  const publicPath = new URL(managedPageUrl(origin, row.slug, row.path, row.public_domain)).pathname;
  const url = registeredNihoEmbed(body.src, publicOrigin, publicPath);
  if (!url) return json({ error: "invalid_embed_url" }, 422);
  const policyRow = await db.prepare("SELECT public_policy_json, public_policy_version FROM managed_sites WHERE site_id = ?1")
    .bind(row.site_id).first<{ public_policy_json: string; public_policy_version: string }>();
  const policy = policyRow && parseManagedPublicPolicy(JSON.parse(policyRow.public_policy_json), origin, { ignoreUnknownKeys: true });
  if (!policy?.frameOrigins.includes(url.origin)) return json({ error: "embed_origin_not_allowed" }, 422);
  const refId = opaqueId("emb");
  const [result] = await db.batch([db.prepare(`INSERT INTO managed_embed_connections (site_id, page_id, locale, ref_id, parent_origin, public_path, src)
    SELECT p.site_id, p.page_id, p.locale, ?1, ?2, ?3, ?4
    FROM managed_pages AS p JOIN managed_sites AS ms ON ms.site_id = p.site_id JOIN sites AS s ON s.id = p.site_id
    JOIN project_members AS member ON member.project_id = s.project_id
    WHERE p.site_id = ?5 AND p.page_id = ?6 AND p.locale = ?7 AND p.path = ?8 AND ms.public_policy_version = ?9
      AND s.project_id = ?10 AND member.access_subject = ?11 AND member.role IN ('owner', 'editor')`)
    .bind(refId, publicOrigin, publicPath, url.href, row.site_id, row.page_id, row.locale, row.path, policyRow!.public_policy_version, row.project_id, actor.subject)]);
  return changed(result) ? json({ refId }, 201) : json({ error: "conflict" }, 409);
}

export async function managedProjectRegistrations(db: ManagedD1, subject: string): Promise<Map<string, ManagedProjectRegistration>> {
  const result = await db.prepare(`
    SELECT p.id AS project_id, s.id AS site_id, ms.slug, ${PRIMARY_DOMAIN} AS public_domain,
           (SELECT count(*) FROM managed_pages AS mp WHERE mp.site_id = s.id AND mp.visibility = 'public' AND mp.published_revision IS NOT NULL) AS published_page_count,
           (SELECT publication.published_path FROM managed_pages AS mp JOIN managed_page_publications AS publication ON publication.id = mp.published_publication_id
             WHERE mp.site_id = s.id AND mp.visibility = 'public' AND mp.published_revision IS NOT NULL
             ORDER BY CASE WHEN publication.published_path = '/' THEN 0 ELSE 1 END, publication.published_path LIMIT 1) AS published_path,
           (SELECT max(mp.updated_at) FROM managed_pages AS mp WHERE mp.site_id = s.id) AS updated_at,
           (SELECT max(pub.created_at) FROM managed_page_publications AS pub WHERE pub.site_id = s.id) AS last_published_at
      FROM project_members AS member
      JOIN projects AS p ON p.id = member.project_id
      JOIN sites AS s ON s.project_id = p.id
      JOIN managed_sites AS ms ON ms.site_id = s.id
     WHERE member.access_subject = ?1
     ORDER BY p.name COLLATE NOCASE, p.id
     LIMIT 100
  `).bind(subject).all<ManagedProjectRegistration>();
  if (!result.success) throw new Error("managed registration query failed");
  return new Map((result.results ?? []).map((row) => [`${row.project_id}\u0000${row.site_id}`, row]));
}

async function pageRow(db: ManagedD1, projectId: string, siteId: string, pageId: string, locale?: string): Promise<ManagedPageRow | null> {
  return db.prepare(`
    SELECT s.project_id AS project_id, s.id AS site_id, ms.slug, ${PRIMARY_DOMAIN} AS public_domain, mp.page_id, mp.locale, mp.title, mp.path, mp.visibility,
           (SELECT locale FROM managed_pages WHERE site_id = s.id AND page_id = 'home' ORDER BY locale LIMIT 1) AS cms_locale,
           mp.current_version, ms.page_catalog_version, mp.current_revision, mp.published_revision, version.revision, version.document_json,
           version.document_key, version.document_digest, version.bindings_json, version.source_revision
      FROM sites AS s
      JOIN managed_sites AS ms ON ms.site_id = s.id
      JOIN managed_pages AS mp ON mp.site_id = s.id
      JOIN managed_page_versions AS version
        ON version.site_id = mp.site_id AND version.page_id = mp.page_id AND version.locale = mp.locale AND version.revision = mp.current_revision
     WHERE s.project_id = ?1 AND s.id = ?2 AND mp.page_id = ?3
       AND (?4 IS NULL OR mp.locale = ?4)
     LIMIT 1
  `).bind(projectId, siteId, pageId, locale ?? null).first<ManagedPageRow>();
}

async function pageCatalog(db: ManagedD1, siteId: string) {
  const result = await db.prepare(`
    SELECT ms.page_catalog_version, mp.page_id, mp.locale, mp.title, mp.path, mp.visibility, mp.published_revision, mp.current_version,
      CASE WHEN lower(substr(mp.locale, 1, 2)) = 'ja' AND mp.published_revision IS NOT NULL THEN
        CASE WHEN NOT EXISTS (SELECT 1 FROM managed_pages AS english WHERE english.site_id = mp.site_id
            AND english.source_page_id = mp.source_page_id AND lower(substr(english.locale, 1, 2)) = 'en'
            AND english.published_revision IS NOT NULL)
          THEN 'untranslated'
          WHEN (SELECT english_version.source_revision FROM managed_pages AS english
            JOIN managed_page_versions AS english_version ON english_version.site_id = english.site_id
              AND english_version.page_id = english.page_id AND english_version.locale = english.locale
              AND english_version.revision = english.published_revision
            WHERE english.site_id = mp.site_id AND english.source_page_id = mp.source_page_id
              AND lower(substr(english.locale, 1, 2)) = 'en' AND english.published_revision IS NOT NULL LIMIT 1) = mp.published_revision
            THEN 'available' ELSE 'source-newer' END
        ELSE NULL END AS translation_status
      FROM managed_sites AS ms
      JOIN managed_pages AS mp ON mp.site_id = ms.site_id
     WHERE ms.site_id = ?1
     ORDER BY CASE mp.path WHEN '/' THEN 0 ELSE 1 END, mp.path, mp.page_id
     LIMIT 500
  `).bind(siteId).all<{
    page_catalog_version: string; page_id: string; locale: string; title: string; path: string;
    visibility: "public" | "private"; published_revision: number | null; current_version: string;
    translation_status: "untranslated" | "available" | "source-newer" | null;
  }>();
  if (!result.success || !result.results?.length) throw new Error("managed pages query failed");
  return { version: result.results[0]!.page_catalog_version, pages: result.results.map((page) => ({
    siteId, pageId: page.page_id, locale: page.locale, title: page.title, path: page.path, version: page.current_version,
    kind: "page" as const, visibility: page.visibility, published: page.published_revision !== null,
    ...(page.translation_status ? { translationStatus: page.translation_status } : {})
  })) };
}

async function releases(db: ManagedD1, row: ManagedPageRow): Promise<readonly { revision: number; label: string }[]> {
  const result = await db.prepare(`
    SELECT source_revision, created_at
      FROM managed_page_publications
     WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3
     ORDER BY created_at DESC, id DESC
     LIMIT 50
  `).bind(row.site_id, row.page_id, row.locale).all<{ readonly source_revision: number; readonly created_at: number }>();
  if (!result.success) throw new Error("managed release history query failed");
  const seen = new Set<number>();
  return (result.results ?? []).flatMap((entry) => {
    if (seen.has(entry.source_revision)) return [];
    seen.add(entry.source_revision);
    return [{ revision: entry.source_revision, label: `版 ${entry.source_revision}（${new Date(entry.created_at * 1000).toLocaleString("ja-JP")}）` }];
  });
}

async function pageRevisionHistory(db: ManagedD1, row: ManagedPageRow, cursor?: string) {
  const before = cursor === undefined ? null : /^rev-([1-9]\d{0,8})$/u.exec(cursor);
  if (cursor !== undefined && !before) return null;
  const result = await db.prepare(`
    SELECT version.revision, version.kind, version.created_at,
           (SELECT max(publication.created_at) FROM managed_page_publications AS publication
             WHERE publication.site_id = version.site_id AND publication.page_id = version.page_id
               AND publication.locale = version.locale AND publication.source_revision = version.revision) AS published_at
      FROM managed_page_versions AS version
     WHERE version.site_id = ?1 AND version.page_id = ?2 AND version.locale = ?3
       AND (?4 IS NULL OR version.revision < ?4)
     ORDER BY version.revision DESC LIMIT 51
  `).bind(row.site_id, row.page_id, row.locale, before ? Number(before[1]) : null)
    .all<{ revision: number; kind: "initial" | "save" | "restore"; created_at: number; published_at: number | null }>();
  if (!result.success) throw new Error("managed page history query failed");
  const entries = (result.results ?? []).slice(0, 50).map((entry) => ({
    id: `rev-${entry.revision}`, revision: entry.revision,
    kind: entry.kind === "restore" ? "rollback" as const : entry.published_at === null ? "draft" as const : "publish" as const,
    createdAt: new Date((entry.published_at ?? entry.created_at) * 1000).toISOString(), actor: "スタッフ",
    label: `版 ${entry.revision}`, snapshotAvailable: true
  }));
  const hasMore = (result.results?.length ?? 0) > 50;
  const next = hasMore && entries.length ? `rev-${entries.at(-1)!.revision}` : undefined;
  return { entries, ...(next ? { next } : {}) };
}

async function pageRevision(db: ManagedD1, row: ManagedPageRow, id: string, store?: CmsStore, siteStyles?: import("../src/site-styles.js").SiteStyles) {
  const match = /^rev-([1-9]\d{0,8})$/u.exec(id);
  if (!match) return null;
  const version = await db.prepare(`SELECT site_id, page_id, locale, revision, document_json, document_key, document_digest FROM managed_page_versions
    WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND revision = ?4 LIMIT 1`)
    .bind(row.site_id, row.page_id, row.locale, Number(match[1])).first<PageSourceRow>();
  if (!version) return null;
  const currentStyles = siteStyles ?? (store ? (await readManagedSiteStyles(store, row.site_id)).draft.styles : undefined);
  const document = await readPageSource(store, version, currentStyles);
  return { document };
}

async function snapshot(db: ManagedD1, row: ManagedPageRow, store?: CmsStore): Promise<Record<string, unknown>> {
  const siteStyles = store ? (await readManagedSiteStyles(store, row.site_id)).draft.styles : undefined;
  const document = await readPageSource(store, row, siteStyles);
  return { document, ...(row.bindings_json ? { cmsBindings: parseCmsPageBindings(JSON.parse(row.bindings_json), document) }
    : store && row.locale === row.cms_locale ? { cmsBindings: null } : {}),
    version: row.current_version, hasSavedDraft: true, releases: await releases(db, row) };
}

async function cmsSite(store: CmsStore | undefined, actor: ManagedActor, row: ManagedPageRow,
  includeExistingLocalizedBinding = false): Promise<Site | null> {
  const site = await store?.site({ projectId: row.project_id, siteId: row.site_id, actor: { id: actor.subject, cli: actor.cli } }, "cms.read");
  return site && (site.state.locale === row.locale || includeExistingLocalizedBinding && row.bindings_json) ? site : null;
}

function pageBindings(input: unknown, page: PageDocument, path: string): CmsPageBindingsDocument | null {
  if (input === null) return null;
  const bindings = parseCmsPageBindings(input, page);
  if (bindings.detail && cmsDetailBaseInvalid(cmsDetailBasePath(bindings.detail, path))) throw new Error("詳細ページの URL を設定してください。");
  return bindings.lists.length || bindings.detail ? bindings : null;
}

async function cmsBindingOptions(store: CmsStore, site: Site) {
  const items = await Promise.all(Object.values(site.state.items).filter(({ removedAt }) => removedAt === null).map(async (pin) => {
    const collection = site.state.schema.collections.find(({ id }) => id === pin.collectionId);
    if (!collection) throw new Error("CMS collection unavailable");
    const item = await store.item(site.siteId, site.state.locale, pin);
    return { collectionId: pin.collectionId, itemId: pin.itemId, revision: pin.revision, label: String(item.values[collection.titleField] ?? pin.itemId).slice(0, 200) };
  }));
  return json({ schema: site.state.schema, items });
}

async function cmsBindingPreviewItems(store: CmsStore, site: Site, bindings: CmsPageBindingsDocument, item: CmsItemRevision): Promise<CmsItemRevision[]> {
  const references = [
    ...(bindings.detail?.collectionId === item.collectionId ? bindings.detail.references ?? [] : []),
    ...bindings.lists.filter(({ collectionId }) => collectionId === item.collectionId).flatMap(({ references: entries }) => entries ?? [])
  ];
  const parent = site.state.schema.collections.find(({ id }) => id === item.collectionId);
  const result = new Map([[cmsItemKey(item), item]]);
  for (const reference of references) {
    const field = parent?.fields.find(({ fieldId }) => fieldId === reference.fieldId);
    const ids = item.values[reference.fieldId];
    if (field?.type !== "reference" || !Array.isArray(ids)) continue;
    for (const itemId of ids) {
      if (typeof itemId !== "string") continue;
      const key = cmsItemKey({ collectionId: field.collectionId, itemId }), pin = site.state.items[key];
      if (!pin || pin.removedAt !== null || result.has(key)) continue;
      const referenced = await store.item(site.siteId, site.state.locale, pin);
      result.set(key, referenced);
    }
  }
  return [...result.values()];
}

async function cmsBindingPreview(request: Request, store: CmsStore, site: Site, actor: ManagedActor, row: ManagedPageRow, read: boolean) {
  const body = await readJson(request, actor, MAX_EDITOR_BODY);
  if (!body || !exactKeys(body, ["expectedVersion", "collectionId", "itemId", "revision", "document", "cmsBindings", ...(read ? ["previewId"] : [])])) return json({ error: "invalid_request" }, 400);
  if (body.expectedVersion !== row.current_version) return json({ status: "conflict" }, 409);
  let document: PageDocument, bindings: CmsPageBindingsDocument | null, key: string;
  let siteStyles: import("../src/site-styles.js").SiteStyles;
  try {
    siteStyles = (await readManagedSiteStyles(store, row.site_id)).draft.styles;
    document = parsePageDocument(body.document, managedBlockContracts, { siteStyles });
    bindings = pageBindings(body.cmsBindings, document, row.path);
    key = cmsItemKey({ collectionId: cmsId(body.collectionId, "collectionId"), itemId: cmsId(body.itemId, "itemId") });
  } catch { return json({ error: "invalid_cms_bindings" }, 422); }
  if (document.siteId !== row.site_id || document.pageId !== row.page_id || document.locale !== row.locale || document.revision !== row.current_revision) return json({ error: "invalid_document" }, 400);
  if (!bindings || (bindings.detail ? bindings.detail.collectionId !== body.collectionId : !bindings.lists.some(({ collectionId }) => collectionId === body.collectionId))) return json({ error: "invalid_cms_bindings" }, 422);
  const problems = cmsPageBindingProblems(document, bindings, site.state.schema);
  if (problems.length) return json({ error: "invalid_cms_bindings", problems }, 422);
  const pin = site.state.items[key];
  if (!pin || pin.removedAt !== null || pin.revision !== body.revision) return json({ error: "not_found" }, 404);
  let item: CmsItemRevision, previewItems: CmsItemRevision[];
  try {
    item = await store.item(site.siteId, site.state.locale, pin);
    previewItems = await cmsBindingPreviewItems(store, site, bindings, item);
  } catch { return json({ error: "invalid_cms_binding_values" }, 422); }
  const scope = await digest({ pageId: row.page_id, locale: row.locale, expectedVersion: row.current_version, schemaRevision: site.state.schema.schemaRevision,
    itemRevisions: previewItems.map(({ collectionId, itemId, revision }) => ({ collectionId, itemId, revision })), document, bindings });
  if (!read) {
    const previewId = await store.makeToken(site, "cms.read", "page-preview", { scope }, nowSeconds() + 300);
    return previewId ? json({ previewId }) : json({ error: "preview_unavailable" }, 409);
  }
  if (typeof body.previewId !== "string" || !/^token_[a-f0-9]{32}$/u.test(body.previewId)) return json({ error: "invalid_request" }, 400);
  const token = await store.readToken<{ scope: string }>(site, "cms.read", "page-preview", body.previewId);
  if (!token || token.expires <= nowSeconds() || token.payload.scope !== scope) return json({ error: "not_found" }, 404);
  let projected: PageDocument | null;
  try { projected = resolveCmsPageBindings(document, bindings, { schema: site.state.schema, items: previewItems }, {
    detail: { itemId: item.itemId }, listItemRevisions: [{ collectionId: item.collectionId, itemId: item.itemId, revision: item.revision }],
    blocks: managedBlockContracts, page: { siteStyles }, richText: cmsRichTextProjection({ released: false }), richTextText: cmsRichTextText({ released: false })
  }); }
  catch { return json({ error: "invalid_cms_binding_values" }, 422); }
  if (!projected || !await store.consumePreview(site, body.previewId, "page-preview")) return json({ error: "not_found" }, 404);
  return json({ document: projected });
}

function discardSupersededDraft(db: ManagedD1, row: ManagedPageRow, version: string): D1Statement {
  return db.prepare(`DELETE FROM managed_page_versions
     WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND revision = ?4
       AND EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND current_version = ?5)
       AND NOT EXISTS (SELECT 1 FROM managed_page_publications
                        WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND source_revision = ?4)`)
    .bind(row.site_id, row.page_id, row.locale, row.current_revision, version);
}

async function saveDraft(request: Request, actor: ManagedActor, row: ManagedPageRow, store?: CmsStore): Promise<Response> {
  const body = await readJson(request, actor, MAX_EDITOR_BODY);
  if (!body || !exactKeys(body, ["expectedVersion", "document", ...(Object.hasOwn(body, "cmsBindings") ? ["cmsBindings"] : [])]) || typeof body.expectedVersion !== "string") return json({ error: "invalid_request" }, 400);
  if (body.expectedVersion !== row.current_version) return json({ status: "conflict" }, 409);
  let submitted: PageDocument;
  try {
    const siteStyles = store ? (await readManagedSiteStyles(store, row.site_id)).draft.styles : undefined;
    submitted = parsePageDocument(body.document, managedBlockContracts, siteStyles ? { siteStyles } : {});
  } catch { return json({ error: "invalid_document" }, 400); }
  if (submitted.siteId !== row.site_id || submitted.pageId !== row.page_id || submitted.locale !== row.locale || submitted.revision !== row.current_revision) return json({ error: "invalid_document" }, 400);
  let bindings: CmsPageBindingsDocument | null;
  try { bindings = pageBindings(Object.hasOwn(body, "cmsBindings") ? body.cmsBindings : row.bindings_json ? JSON.parse(row.bindings_json) : null, submitted, row.path); }
  catch { return json({ error: "invalid_cms_bindings" }, 422); }
  const site = bindings ? await cmsSite(store, actor, row) : null;
  if (bindings && !site) return json({ error: "cms_bindings_unavailable" }, 409);
  const problems = bindings && site ? cmsPageBindingProblems(submitted, bindings, site.state.schema) : [];
  if (problems.length) return json({ error: "invalid_cms_bindings", problems }, 422);
  if (!store) return json({ error: "page_storage_unavailable" }, 503);
  const saved = await persistDraft(store, actor, row, submitted, bindings, site);
  if (saved === "too_large") return json({ error: "invalid_document" }, 400);
  return saved ? json({ status: "saved", version: saved.version, revision: saved.revision }) : json({ status: "conflict" }, 409);
}

type DraftReceipt = { actorId: string; operationId: string; inputHash: string };
async function persistDraft(store: CmsStore, actor: ManagedActor, row: ManagedPageRow, submitted: PageDocument,
  bindings: CmsPageBindingsDocument | null, site: Site | null, receipt?: DraftReceipt): Promise<EditingPageApplied | "too_large" | null> {
  const { db, bucket } = store;
  const revision = row.current_revision + 1, version = opaqueVersion(), stored = { ...submitted, revision };
  const sourcePublished = row.locale.split("-", 1)[0]!.toLowerCase() === "en" ? await db.prepare(`SELECT source.published_revision
      FROM managed_pages AS translated JOIN managed_pages AS source
        ON source.site_id = translated.site_id AND source.source_page_id = translated.source_page_id
       AND lower(substr(source.locale, 1, 2)) = 'ja'
     WHERE translated.site_id = ?1 AND translated.page_id = ?2 AND translated.locale = ?3 LIMIT 1`)
    .bind(row.site_id, row.page_id, row.locale).first<{ published_revision: number | null }>() : null;
  const sourceRevision = sourcePublished?.published_revision ?? null;
  const bindingsJson = bindings ? JSON.stringify(bindings) : null;
  const source = await storePageSource(bucket, stored, version);
  if (!source) return "too_large";
  if (new TextEncoder().encode((bindingsJson ?? "")).length > MAX_EDITOR_BODY) return "too_large";
  const result = { status: "applied", version, revision } as const;
  const receiptJson = receipt ? JSON.stringify({ ...result, documentKey: source.key, documentDigest: source.digest }) : null;
  const results = await db.batch([
    db.prepare(`UPDATE managed_pages SET current_version = ?1, current_revision = ?2, updated_at = unixepoch()
                 WHERE site_id = ?3 AND page_id = ?4 AND locale = ?5 AND current_version = ?6
                   AND (?8 IS NULL OR ?8 = COALESCE((SELECT json_extract(state_json, '$.schema.schemaRevision')
                     FROM managed_cms_state WHERE site_id = ?3), 'initial'))
                   AND (?9 IS NULL OR NOT EXISTS (SELECT 1 FROM managed_page_operations WHERE site_id = ?3 AND actor_id = ?9 AND operation_id = ?10))
                   AND EXISTS (SELECT 1 FROM sites AS s JOIN project_members AS member ON member.project_id = s.project_id
                                WHERE s.id = ?3 AND member.access_subject = ?7 AND member.role IN ('owner', 'editor')
                                  AND (?11 IS NULL OR member.role = 'owner' AND EXISTS (SELECT 1 FROM studio_cli_grants AS grant
                                    WHERE grant.site_id = ?3 AND grant.project_id = s.project_id AND grant.delegated_by_subject = ?7
                                      AND grant.client_id = ?11 AND grant.capability = 'pages.edit' AND (grant.expires_at IS NULL OR grant.expires_at > unixepoch()))))`)
      .bind(version, revision, row.site_id, row.page_id, row.locale, row.current_version, actor.subject, site?.state.schema.schemaRevision ?? null,
        receipt?.actorId ?? null, receipt?.operationId ?? null, actor.cliClientId ?? null),
    db.prepare(`INSERT INTO managed_page_versions (site_id, page_id, locale, revision, document_json, kind, created_by_subject, bindings_json,
                                                     document_key, document_digest, link_index_json, source_revision)
                SELECT site_id, page_id, locale, ?2, '{}', 'save', ?3, ?7, ?8, ?9, ?10, ?11 FROM managed_pages
                 WHERE site_id = ?1 AND page_id = ?4 AND locale = ?5 AND current_version = ?6`)
      .bind(row.site_id, revision, actor.subject, row.page_id, row.locale, version, bindingsJson, source.key, source.digest, source.linkIndex, sourceRevision),
    db.prepare(`INSERT INTO managed_site_audit (id, project_id, site_id, actor_subject, action, page_id)
                SELECT ?1, s.project_id, s.id, ?2, 'page.saved', ?3 FROM sites AS s
                 WHERE s.id = ?4 AND EXISTS (SELECT 1 FROM managed_pages WHERE site_id = s.id AND page_id = ?3 AND locale = ?5 AND current_version = ?6)`)
      .bind(crypto.randomUUID(), actor.subject, row.page_id, row.site_id, row.locale, version),
    discardSupersededDraft(db, row, version),
    ...(receipt ? [db.prepare(`INSERT INTO managed_page_operations (site_id, actor_id, operation_id, input_hash, result_json)
      SELECT site_id, ?1, ?2, ?3, ?4 FROM managed_pages WHERE site_id = ?5 AND page_id = ?6 AND locale = ?7 AND current_version = ?8`)
      .bind(receipt.actorId, receipt.operationId, receipt.inputHash, receiptJson, row.site_id, row.page_id, row.locale, version)] : [])
  ]);
  if (!changed(results[0]) || !changed(results[1]) || !changed(results[2]) || receipt && !changed(results[4])) return null;
  return { ...result, document: stored };
}

export function managedPageEditingApi(request: Request, store: CmsStore, projectId: string, siteId: string, publicOrigin: string | null, editingActor: EditingActor,
  actorFor: (capability: EditingCapability) => Promise<ManagedActor | null>, options: {
    readonly cacheMembership?: boolean;
    readonly livePreviewOrigin?: string | null;
    readonly livePreviewSecret?: string;
  } = {}): Promise<Response> {
  const db = store.db;
  let actor: ManagedActor | null = null;
  const membershipCache = new Map<string, Promise<boolean>>();
  const memberAllowed = (managedActor: ManagedActor): Promise<boolean> => {
    if (!options.cacheMembership) return managedMemberRegistration(db, managedActor, projectId, siteId).then(Boolean);
    let result = membershipCache.get(managedActor.subject);
    if (!result) {
      result = managedMemberRegistration(db, managedActor, projectId, siteId).then(Boolean);
      membershipCache.set(managedActor.subject, result);
    }
    return result;
  };
  const memberRole = async (subject: string): Promise<"owner" | "editor" | null> => {
    const row = await db.prepare(`SELECT member.role FROM project_members AS member
      JOIN sites AS site ON site.project_id = member.project_id
      WHERE member.access_subject = ?1 AND member.project_id = ?2 AND site.id = ?3 AND member.role IN ('owner', 'editor') LIMIT 1`)
      .bind(subject, projectId, siteId).first<{ readonly role: "owner" | "editor" }>();
    return row?.role ?? null;
  };
  const ownerExists = async (subject: string): Promise<boolean> => await memberRole(subject) === "owner";
  const livePreviewAdapter: EditingLivePreviewHostAdapter = {
    async read(_editingActor, targetSiteId) {
      if (targetSiteId !== siteId) return null;
      const row = await db.prepare("SELECT version, enabled, issued_at, issued_by FROM managed_live_previews WHERE site_id = ?1 LIMIT 1")
        .bind(siteId).first<{ readonly version: number; readonly enabled: number; readonly issued_at: string | null; readonly issued_by: string | null }>();
      if (!row) return { enabled: false, url: null, version: 0, issuedAt: null, issuedBy: null };
      if (row.enabled !== 1) return { enabled: false, url: null, version: row.version, issuedAt: null, issuedBy: null };
      const origin = parseLivePreviewOrigin(options.livePreviewOrigin), secret = options.livePreviewSecret;
      if (!origin || !secret || !row.issued_at || !row.issued_by) throw new Error("live preview configuration unavailable");
      const token = await livePreviewToken(secret, siteId, row.version);
      return { enabled: true, url: livePreviewUrl(origin, (await managedRegistration(db, projectId, siteId))!.slug, token),
        version: row.version, issuedAt: row.issued_at, issuedBy: row.issued_by };
    },
    async issue(_editingActor, targetSiteId, input) {
      if (targetSiteId !== siteId || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0
        || input.expectedVersion >= Number.MAX_SAFE_INTEGER) return { status: "conflict" };
      const authorizedActor = actor;
      if (!authorizedActor || !await ownerExists(authorizedActor.subject)) return { status: "forbidden" };
      const origin = parseLivePreviewOrigin(options.livePreviewOrigin), secret = options.livePreviewSecret;
      if (!origin || !secret) throw new Error("live preview configuration unavailable");
      const issuedAt = new Date().toISOString(), issuedBy = authorizedActor.email.trim() || authorizedActor.subject;
      const row = await db.prepare("INSERT INTO managed_live_previews (site_id, version, enabled, issued_at, issued_by) " +
        "SELECT ?1, ?2 + 1, 1, ?3, ?4 WHERE EXISTS (SELECT 1 FROM sites AS site JOIN project_members AS member " +
        "ON member.project_id = site.project_id WHERE site.id = ?1 AND site.project_id = ?5 AND member.access_subject = ?6 AND member.role = 'owner') " +
        "ON CONFLICT(site_id) DO UPDATE SET version = managed_live_previews.version + 1, enabled = 1, issued_at = excluded.issued_at, issued_by = excluded.issued_by " +
        "WHERE managed_live_previews.version = ?2 AND EXISTS (SELECT 1 FROM sites AS site JOIN project_members AS member " +
        "ON member.project_id = site.project_id WHERE site.id = ?1 AND site.project_id = ?5 AND member.access_subject = ?6 AND member.role = 'owner') " +
        "RETURNING version")
        .bind(siteId, input.expectedVersion, issuedAt, issuedBy, projectId, authorizedActor.subject)
        .first<{ readonly version: number }>();
      if (!row) return await ownerExists(authorizedActor.subject) ? { status: "conflict" } : { status: "forbidden" };
      const token = await livePreviewToken(secret, siteId, row.version);
      const registration = await managedRegistration(db, projectId, siteId);
      if (!registration) return { status: "conflict" };
      return { status: "issued", enabled: true, version: row.version, url: livePreviewUrl(origin, registration.slug, token), issuedAt, issuedBy };
    },
    async disable(_editingActor, targetSiteId, input) {
      if (targetSiteId !== siteId || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0
        || input.expectedVersion >= Number.MAX_SAFE_INTEGER) return { status: "conflict" };
      const authorizedActor = actor;
      if (!authorizedActor || !await ownerExists(authorizedActor.subject)) return { status: "forbidden" };
      const row = await db.prepare("INSERT INTO managed_live_previews (site_id, version, enabled, issued_at, issued_by) " +
        "SELECT ?1, ?2 + 1, 0, NULL, NULL WHERE EXISTS (SELECT 1 FROM sites AS site JOIN project_members AS member " +
        "ON member.project_id = site.project_id WHERE site.id = ?1 AND site.project_id = ?5 AND member.access_subject = ?6 AND member.role = 'owner') " +
        "ON CONFLICT(site_id) DO UPDATE SET version = managed_live_previews.version + 1, enabled = 0, issued_at = NULL, issued_by = NULL " +
        "WHERE managed_live_previews.version = ?2 AND EXISTS (SELECT 1 FROM sites AS site JOIN project_members AS member " +
        "ON member.project_id = site.project_id WHERE site.id = ?1 AND site.project_id = ?5 AND member.access_subject = ?6 AND member.role = 'owner') " +
        "RETURNING version")
        .bind(siteId, input.expectedVersion, null, null, projectId, authorizedActor.subject)
        .first<{ readonly version: number }>();
      if (!row) return await ownerExists(authorizedActor.subject) ? { status: "conflict" } : { status: "forbidden" };
      return { status: "disabled", enabled: false, version: row.version };
    }
  };
  const publishSiteStyles = async (managedActor: ManagedActor, targetSiteId: string,
    input: EditingSiteStylesPublishRequest): Promise<EditingSiteStylesPublishResult> => {
    if (!publicOrigin || targetSiteId !== siteId) return { status: "conflict" };
    const snapshot = await managedPublicationSnapshot(store, managedActor, projectId, targetSiteId);
    if (!snapshot || snapshot.styles.draft.version !== input.expectedDraftVersion
      || snapshot.styles.published.version !== input.expectedPublishedVersion
      || input.expectedDraftVersion === input.expectedPublishedVersion) return { status: "conflict" };
    const result = await publishManagedPages(store, managedActor, projectId, targetSiteId, publicOrigin,
      { expectedVersion: snapshot.changes.version, scope: "site" }, undefined, input);
    if (result.status === "conflict") return { status: "conflict" };
    if (result.status === "failed") return { status: "failed", failedUrl: result.failedUrl, message: result.message };
    return { status: "published", version: input.expectedDraftVersion, styles: snapshot.styles.draft.styles,
      urls: result.urls, elapsedMs: result.elapsedMs, warnings: result.warnings };
  };
  const styleStorage = managedSiteStylesAdapter(store, projectId, publishSiteStyles);
  const load = (target: EditingPageTarget) => actor ? pageRow(db, projectId, siteId, target.pageId, target.locale) : Promise.resolve(null);
  const draftStyles = async () => (await readManagedSiteStyles(store, siteId)).draft.styles;
  const doc = async (row: ManagedPageRow) => readPageSource(store, row, await draftStyles());
  const bindings = (row: ManagedPageRow, page: PageDocument) => row.bindings_json ? parseCmsPageBindings(JSON.parse(row.bindings_json), page) : null;
  return createPageEditingApi({
    pageCmsBindings: true,
    // ノードの名前（レイヤー名）は本文と一緒に保存・版の履歴に残り、公開の HTML には出ない（#708）。
    pageNodeNames: true,
    validationContext: async () => ({ blocks: managedBlockContracts, siteStyles: await draftStyles() }),
    authenticate: async () => editingActor,
    async authorize(_editingActor, capability, scope) {
      if (scope.siteId !== siteId || !["pages.read", "pages.edit", "pages.history.read", "pages.publish", "assets.read", "site.settings.read", "site.settings.write"].includes(capability)) return false;
      actor = await actorFor(capability === "pages.history.read" && scope.sitePublicationHistory ? "pages.publish" : capability);
      if (!actor || !await memberAllowed(actor)) return false;
      return !scope.livePreviewWrite || capability === "site.settings.write" && await ownerExists(actor.subject);
    },
    async resolveAssets(_editingActor, _siteId, references) {
      return store.resolveMigratedAssets(siteId, references);
    },
    async readPage(_editingActor, target) {
      const row = await load(target);
      if (!row) return null;
      const document = await doc(row);
      return { document, version: row.current_version, editorState: { releases: await releases(db, row) },
        ...(row.bindings_json || row.locale === row.cms_locale ? { cmsBindings: bindings(row, document) } : {}) };
    },
    async savePage(_editingActor, target, expectedVersion, submitted) {
      const row = await load(target);
      if (!row || !actor || row.current_version !== expectedVersion || row.current_revision !== submitted.revision) return { status: "conflict" };
      const current = bindings(row, submitted), site = current ? await cmsSite(store, actor, row, true) : null;
      if (current && (!site || cmsPageBindingProblems(submitted, current, site.state.schema).length)) return { status: "conflict" };
      const saved = await persistDraft(store, actor, row, submitted, current, site);
      if (saved === "too_large") return { status: "conflict" };
      return saved ? { status: "saved", version: saved.version, document: saved.document } : { status: "conflict" };
    },
    async listPageHistory(_editingActor, target, cursor) {
      const row = await load(target);
      return row ? pageRevisionHistory(db, row, cursor) : null;
    },
    async readPageHistoryRevision(_editingActor, target, id) {
      const row = await load(target);
      return row ? pageRevision(db, row, id, store, await draftStyles()) : null;
    },
    async readPageCatalog() {
      const catalog = await pageCatalog(db, siteId);
      return { version: catalog.version, pages: catalog.pages.map(({ version: _version, ...page }) => page) };
    },
    async readPublicationChanges() {
      if (!actor) return null;
      return (await managedPublicationSnapshot(store, actor, projectId, siteId, { cmsDrafts: true }))?.changes ?? null;
    },
    async readSitePublicationHistory(_editingActor, requestedSiteId) {
      if (!actor || requestedSiteId !== siteId) return null;
      return managedSitePublicationHistoryData(db, siteId);
    },
    async rollbackSitePublication(_editingActor, requestedSiteId, input) {
      if (!actor || requestedSiteId !== siteId) return { status: "conflict" };
      return rollbackManagedSitePublicationNow(store, actor, projectId, siteId, input);
    },
    async publishSiteNow(_editingActor, requestedSiteId, input) {
      if (!publicOrigin || !actor || requestedSiteId !== siteId) return { status: "conflict" };
      return publishManagedPages(store, actor, projectId, siteId, publicOrigin, input);
    },
    async changePageNow(_editingActor, _siteId, expectedVersion, change) {
      if (!actor) return { status: "invalid" };
      const result = await changePageOnce(store, actor, projectId, siteId, publicOrigin, expectedVersion, change);
      if (!(result instanceof Response)) return result;
      if (result.status === 409) return { status: "conflict" };
      if (result.status === 400) return { status: "invalid" };
      throw new Error("managed page change failed");
    },
    async publishPageNow(_editingActor, target, input) {
      if (!publicOrigin) throw new Error("managed public site origin unavailable");
      if (!actor || target.siteId !== siteId || input.action === "restore" && (!Number.isSafeInteger(input.revision) || input.revision! < 1)
        || input.action === "publish" && input.revision !== undefined) return { status: "conflict" };
      const row = await load(target);
      if (!row) return { status: "conflict" };
      const result = await publishPageOnce(store, actor, row, publicOrigin, input);
      if (result instanceof Response) {
        const value = await result.json() as { error?: string; failedUrl?: string; message?: string };
        if (result.status === 409 && (value.error === "version_conflict" || !value.message)) return { status: "conflict" };
        if ((result.status === 409 || result.status === 422) && value.message) return { status: "invalid", message: value.message };
        if (result.status === 503 && value.failedUrl) return { status: "failed", failedUrl: value.failedUrl, message: value.message ?? "ページの公開生成に失敗しました。" };
        throw new Error("managed direct publish failed");
      }
      const { document, version, releases, cmsBindings } = result.snapshot;
      return { ...result, snapshot: { document, version, editorState: { releases },
        ...(cmsBindings === undefined ? {} : { cmsBindings }) } };
    },
    pageOperations: { async transact(actorIdentity, target, transaction) {
      const { operationId, inputHash, dryRun } = transaction;
      const receipt = { actorId: actorIdentity.subject, operationId, inputHash };
      const lookup = async () => {
        if (dryRun) return null;
        const existing = await db.prepare(`SELECT input_hash, result_json FROM managed_page_operations WHERE site_id = ?1 AND actor_id = ?2 AND operation_id = ?3`)
          .bind(siteId, receipt.actorId, operationId).first<{ input_hash: string; result_json: string }>();
        if (!existing) return null;
        if (existing.input_hash !== inputHash) return { status: "duplicate_operation" as const };
        const result = JSON.parse(existing.result_json) as EditingPageApplied | (Omit<EditingPageApplied, "document"> & { documentKey: string; documentDigest: string });
        if ("document" in result) return result;
        const { documentKey, documentDigest, ...applied } = result;
        const document = await readPageSourceObject(store.bucket, {
          site_id: target.siteId, page_id: target.pageId, locale: target.locale, revision: applied.revision
        }, documentKey, documentDigest, await draftStyles());
        return { ...applied, document };
      };
      const row = await load(target);
      if (!row || !actor) return { status: "not_found" };
      const repeated = await lookup();
      if (repeated) return repeated;
      const document = await doc(row), site = await cmsSite(store, actor, row, true);
      const proposed = transaction.prepare({ document, version: row.current_version, ...(site ? { cmsBindings: bindings(row, document) } : {}) },
        { blocks: managedBlockContracts, siteStyles: await draftStyles(), ...(site ? { cmsSchema: site.state.schema, cmsPagePath: row.path } : {}) });
      if (proposed.status !== "ready") return proposed;
      let sidecar: CmsPageBindingsDocument | null;
      try { sidecar = pageBindings(proposed.cmsBindings ?? null, proposed.document, row.path); }
      catch { return { status: "validation_failed", index: Math.max(0, proposed.journal.input.operations.length - 1), reason: "詳細ページの URL を設定してください。" }; }
      if (!store) return { status: "not_found" };
      const result = await persistDraft(store, actor, row, proposed.document, sidecar, sidecar ? site : null, receipt);
      if (result === "too_large") return { status: "validation_failed", index: Math.max(0, proposed.journal.input.operations.length - 1), reason: "ページ本文がサイズ上限を超えています。" };
      return result ?? await lookup() ?? { status: "conflict" };
    } },
    siteStyles: {
      read: async (_editingActor, targetSiteId) => actor ? styleStorage.read(actor, targetSiteId) : null,
      edit: async (_editingActor, targetSiteId, input) => actor
        ? styleStorage.edit(actor, targetSiteId, input) : { status: "conflict" },
      publish: async (_editingActor, targetSiteId, input) => actor
        ? styleStorage.publish(actor, targetSiteId, input) : { status: "conflict" }
    },
    livePreview: livePreviewAdapter,
  }, { maxPageBodyBytes: MAX_MANAGED_PAGE_BYTES, trustedPageStorage: true })(request);
}

/** Fence mutations against membership changes or revoked CLI delegation during artifact generation. */
function pagePublishAccess(site: string, project: string, subject: string, client: string): string {
  return `EXISTS (SELECT 1 FROM project_members AS member
    WHERE member.project_id = ${project} AND member.access_subject = ${subject} AND member.role IN ('owner', 'editor')
      AND (${client} IS NULL OR member.role = 'owner' AND EXISTS (SELECT 1 FROM studio_cli_grants AS grant
        WHERE grant.site_id = ${site} AND grant.project_id = ${project} AND grant.delegated_by_subject = ${subject}
          AND grant.client_id = ${client} AND grant.capability = 'pages.publish'
          AND (grant.expires_at IS NULL OR grant.expires_at > unixepoch()))))`;
}

type ManagedPagePublicationWrite = {
  readonly row: ManagedPageRow;
  readonly expectedVersion: string;
  readonly sourceRevision: number;
  readonly revision: number;
  readonly action: "publish" | "rollback";
  readonly auditAction: "page.published" | "page.restored";
  readonly publicationId: string;
  readonly cmsReleaseId: string | null;
  readonly cmsSchemaRevision: string | null;
  readonly publishedPath: string;
  readonly artifactKey: string | null;
  readonly artifactDigest: string | null;
  readonly contentSecurityPolicy: string | null;
  readonly updateCurrent: boolean;
  readonly currentVersion?: string;
  readonly copy?: { readonly kind: "save" | "restore"; readonly bindingsJson: string | null;
    readonly documentKey: string; readonly documentDigest: string; readonly linkIndex: string };
};

/** Commit all page history and the new manifest pointer in one D1 transaction. */
async function commitManagedPagePublicationBatch(input: {
  readonly store: CmsStore;
  readonly actor: ManagedActor;
  readonly siteId: string;
  readonly projectId: string;
  readonly catalogVersion: string;
  /** publish --changed: the CMS release that is switched in the same batch as the pages. */
  readonly cms?: { readonly snapshot: CmsReleaseSnapshot; readonly commit: CmsReleaseCommit };
  readonly prepared: { readonly expectedVersion: string; readonly expectedManifestKey: string | null;
    readonly manifestVersion: string; readonly manifestKey: string;
    readonly changedPaths: readonly string[];
    readonly expectedPolicyVersion: string; readonly expectedDomainVersion: string; readonly expectedSiteStyleDraftVersion: string;
    readonly expectedSiteStylePublishedVersion: string; readonly siteStylesVersion: string; readonly publishSiteStyles: boolean };
  readonly writes: readonly ManagedPagePublicationWrite[];
}): Promise<boolean> {
  const { store, actor, siteId, projectId, catalogVersion, cms, prepared, writes } = input, { db } = store;
  if (new Set(writes.map(({ row }) => `${row.page_id}\u0000${row.locale}`)).size !== writes.length) return false;
  const client = actor.cliClientId ?? null;
  const access: PublicationSql = (bind) => pagePublishAccess(bind(siteId), bind(projectId), bind(actor.subject), bind(client));
  // CMS の state と release の記録は、CMS の公開と同じ文で batch の最後に置き、公開目録が新しい版になったときだけ通す。
  const cmsStatements: readonly PublicationStatement[] = cms?.commit.after ?? [];
  const siteGates = [publicationGates.siteVersions(siteId, { catalog: catalogVersion, policy: prepared.expectedPolicyVersion,
    domain: prepared.expectedDomainVersion }), publicationGates.project(siteId, projectId), access, ...cms?.commit.gates ?? []];
  const committedStyleVersion = prepared.publishSiteStyles ? prepared.siteStylesVersion : prepared.expectedSiteStylePublishedVersion;
  const publishing = prepared.publishSiteStyles ? 1 : 0;
  const publishStyles: PublicationStatement = (bind, admitted) => `UPDATE managed_site_styles SET
      published_version = CASE WHEN ${bind(publishing)} = 1 THEN draft_version ELSE published_version END,
      published_key = CASE WHEN ${bind(publishing)} = 1 THEN draft_key ELSE published_key END,
      published_digest = CASE WHEN ${bind(publishing)} = 1 THEN draft_digest ELSE published_digest END,
      updated_at = CASE WHEN ${bind(publishing)} = 1 THEN unixepoch() ELSE updated_at END,
      updated_by_subject = CASE WHEN ${bind(publishing)} = 1 THEN ${bind(actor.subject)} ELSE updated_by_subject END
    WHERE site_id = ${bind(siteId)} AND draft_version = ${bind(prepared.expectedSiteStyleDraftVersion)}
      AND published_version = ${bind(prepared.expectedSiteStylePublishedVersion)}
      AND (${bind(publishing)} = 0 OR draft_version = ${bind(prepared.siteStylesVersion)}) AND ${admitted}`;
  const committedStyles: PublicationSql = (bind) => `EXISTS (SELECT 1 FROM managed_site_styles WHERE site_id = ${bind(siteId)}
    AND draft_version = ${bind(prepared.expectedSiteStyleDraftVersion)} AND published_version = ${bind(committedStyleVersion)})`;
  const pointer = { siteId, projectId, actor, expected: { version: prepared.expectedVersion, manifestKey: prepared.expectedManifestKey },
    next: { version: prepared.manifestVersion, manifestKey: prepared.manifestKey }, changedPaths: prepared.changedPaths };
  if (!writes.length) {
    // 共通設定・スタイル・CMS だけの公開。スタイルの文と pointer が、それぞれ切り替える前の状態を確かめる。
    const commit = publicationCommitStatements(db, { ...pointer, gates: siteGates, before: [publishStyles],
      committed: [committedStyles], after: cmsStatements });
    const { committed, results } = await commitPublication(store, commit);
    return committed && (!cms || changed(results[commit.after]));
  }
  const entries = writes.map((write) => ({
    auditId: crypto.randomUUID(), pageId: write.row.page_id, locale: write.row.locale, expectedVersion: write.expectedVersion,
    sourceRevision: write.sourceRevision, revision: write.revision, action: write.action, auditAction: write.auditAction,
    publicationId: write.publicationId, cmsReleaseId: write.cmsReleaseId, cmsSchemaRevision: write.cmsSchemaRevision,
    publishedPath: write.publishedPath, artifactKey: write.artifactKey, artifactDigest: write.artifactDigest,
    manifestKey: prepared.manifestKey, contentType: write.artifactKey ? "text/html; charset=utf-8" : null,
    contentSecurityPolicy: write.contentSecurityPolicy, updateCurrent: write.updateCurrent,
    currentVersion: write.currentVersion ?? null, copy: write.copy ?? null
  }));
  const payload = JSON.stringify(entries), expectedCount = entries.length, nextCatalogVersion = `catalog.${opaqueVersion()}`;
  // 公開するページはすべて、読んだときの版のままで、公開する版と CMS release がある。
  const pagesGate: PublicationSql = (bind) => `${bind(expectedCount)} = (SELECT count(*) FROM json_each(${bind(payload)}) AS expected
      JOIN managed_pages AS candidate ON candidate.site_id = ${bind(siteId)}
        AND candidate.page_id = json_extract(expected.value, '$.pageId') AND candidate.locale = json_extract(expected.value, '$.locale')
      WHERE candidate.current_version = json_extract(expected.value, '$.expectedVersion')
        AND (json_extract(expected.value, '$.cmsReleaseId') IS NULL OR json_extract(expected.value, '$.cmsReleaseId') = ${bind(cms?.snapshot.releaseId ?? null)} OR EXISTS (
          SELECT 1 FROM managed_cms_releases WHERE site_id = candidate.site_id AND release_id = json_extract(expected.value, '$.cmsReleaseId')))
        AND EXISTS (SELECT 1 FROM managed_page_versions WHERE site_id = candidate.site_id AND page_id = candidate.page_id
          AND locale = candidate.locale AND revision = json_extract(expected.value, '$.sourceRevision')))`;
  const stylesGate: PublicationSql = (bind) => `EXISTS (SELECT 1 FROM managed_site_styles WHERE site_id = ${bind(siteId)}
    AND draft_version = ${bind(prepared.expectedSiteStyleDraftVersion)} AND published_version = ${bind(prepared.expectedSiteStylePublishedVersion)})`;
  const auditedEntries = (bind: (value: unknown) => string) =>
    `FROM json_each(${bind(payload)}) AS entry JOIN managed_site_audit AS audit ON audit.id = json_extract(entry.value, '$.auditId')`;
  const commit = publicationCommitStatements(db, { ...pointer,
    audits: entries.map(({ auditId, pageId, auditAction }) => ({ id: auditId, pageId, action: auditAction })),
    gates: [pagesGate, ...siteGates, stylesGate],
    before: [
      publishStyles,
      (bind, admitted) => `INSERT INTO managed_page_versions (site_id, page_id, locale, revision, document_json, kind, created_by_subject,
          bindings_json, document_key, document_digest, link_index_json)
        SELECT ${bind(siteId)}, json_extract(entry.value, '$.pageId'), json_extract(entry.value, '$.locale'),
          json_extract(entry.value, '$.revision'), '{}', json_extract(entry.value, '$.copy.kind'), ${bind(actor.subject)},
          json_extract(entry.value, '$.copy.bindingsJson'), json_extract(entry.value, '$.copy.documentKey'),
          json_extract(entry.value, '$.copy.documentDigest'), json_extract(entry.value, '$.copy.linkIndex')
        ${auditedEntries(bind)}
        WHERE json_type(entry.value, '$.copy') = 'object' AND ${admitted} AND changes() = 1`,
      (bind, admitted) => `INSERT INTO managed_page_publications (id, site_id, page_id, locale, source_revision, action, published_by_subject,
          cms_release_id, cms_schema_revision, published_path, path, artifact_key, artifact_digest, manifest_key, content_type, content_security_policy)
        SELECT json_extract(entry.value, '$.publicationId'), ${bind(siteId)}, json_extract(entry.value, '$.pageId'), json_extract(entry.value, '$.locale'),
          json_extract(entry.value, '$.revision'), json_extract(entry.value, '$.action'), ${bind(actor.subject)},
          json_extract(entry.value, '$.cmsReleaseId'), json_extract(entry.value, '$.cmsSchemaRevision'),
          json_extract(entry.value, '$.publishedPath'), json_extract(entry.value, '$.publishedPath'),
          json_extract(entry.value, '$.artifactKey'), json_extract(entry.value, '$.artifactDigest'), json_extract(entry.value, '$.manifestKey'),
          json_extract(entry.value, '$.contentType'), json_extract(entry.value, '$.contentSecurityPolicy')
        ${auditedEntries(bind)}
        WHERE ${admitted} AND EXISTS (SELECT 1 FROM managed_site_styles WHERE site_id = ${bind(siteId)} AND published_version = ${bind(committedStyleVersion)})`,
      (bind, admitted) => `UPDATE managed_pages AS mp SET
          published_revision = json_extract(entry.value, '$.revision'),
          published_publication_id = json_extract(entry.value, '$.publicationId'),
          current_revision = CASE WHEN json_extract(entry.value, '$.updateCurrent') = 1
            THEN json_extract(entry.value, '$.revision') ELSE mp.current_revision END,
          current_version = CASE WHEN json_extract(entry.value, '$.updateCurrent') = 1
            THEN json_extract(entry.value, '$.currentVersion') ELSE mp.current_version END,
          updated_at = unixepoch()
        ${auditedEntries(bind)}
        WHERE mp.site_id = ${bind(siteId)} AND mp.page_id = json_extract(entry.value, '$.pageId') AND mp.locale = json_extract(entry.value, '$.locale')
          AND ${admitted} AND changes() = ${bind(expectedCount)}`,
      (bind, admitted) => `UPDATE managed_sites SET page_catalog_version = ${bind(nextCatalogVersion)}
        WHERE site_id = ${bind(siteId)} AND page_catalog_version = ${bind(catalogVersion)} AND ${admitted} AND changes() = ${bind(expectedCount)}`
    ],
    committed: [publicationGates.siteVersions(siteId, { catalog: nextCatalogVersion }),
      (bind) => `EXISTS (SELECT 1 FROM managed_site_styles WHERE site_id = ${bind(siteId)} AND published_version = ${bind(committedStyleVersion)})`],
    after: [...writes.flatMap((write) => write.copy && write.currentVersion ? [discardSupersededDraft(db, write.row, write.currentVersion)] : []),
      ...cmsStatements]
  });
  const { committed, results } = await commitPublication(store, commit);
  const discards = commit.statements.length - commit.after - cmsStatements.length;
  return committed && results[commit.audit!]?.meta?.changes === expectedCount && changed(results[commit.before])
    && results[commit.before + 2]?.meta?.changes === expectedCount && results[commit.before + 3]?.meta?.changes === expectedCount
    && changed(results[commit.before + 4]) && (!cms || changed(results[commit.after + discards]));
}

type ManagedPublicationCandidate = {
  readonly project_id: string; readonly site_id: string; readonly slug: string; readonly public_domain: string | null;
  readonly cms_locale: string; readonly page_id: string; readonly locale: string; readonly title: string; readonly path: string;
  readonly visibility: "public" | "private"; readonly current_version: string; readonly page_catalog_version: string;
  readonly current_revision: number; readonly published_revision: number | null;
  readonly current_detail_base_path: string | null;
  // 以下は D1 の最後の公開記録。公開中かどうかの判断には使わず、公開記録の書込みと、非公開から戻すページの最後の公開版に使う。
  readonly published_path: string | null; readonly published_at: number | null;
  readonly published_manifest_key: string | null; readonly published_publication_id: string | null;
  readonly cms_release_id: string | null; readonly cms_schema_revision: string | null;
};

type ManagedPublicationSource = PageSourceRow & { readonly bindings_json: string | null; readonly source_revision: number | null };

type ManagedCmsDraft = { readonly item: CmsItemRevision; readonly path: string | null; readonly title: string; readonly reason: "new" | "draft" };
/** Unpublished CMS items of the source locale. Empty while any CMS release or schedule is waiting, so publishing cannot break it. */
type ManagedCmsPublication = { readonly site: Site; readonly current: CmsReleaseSnapshot | null;
  readonly pending: readonly string[]; readonly drafts: readonly ManagedCmsDraft[] };

type ManagedPublicationSnapshot = {
  readonly version: string; readonly publicationVersion: string; readonly manifestKey: string | null;
  readonly catalogVersion: string; readonly policyVersion: string; readonly domainVersion: string;
  readonly policyJson: string; readonly siteName: string;
  readonly manifest: PublishedSiteManifest | null; readonly pages: readonly ManagedPublicationCandidate[];
  /** 公開中の版。公開中のページ・CMS release・共通スタイルの版はここから読む。 */
  readonly published: PublishedEdition;
  /** 取込で確定しただけで、まだ描いていないページ。次の全ページ公開と移行の公開で描く。 */
  readonly importConfirmed: ReadonlyMap<string, PublishedPage>;
  readonly styles: Awaited<ReturnType<typeof readManagedSiteStyles>>;
  readonly publishedStyleVersion: string;
  readonly changes: EditingPublicationChanges;
  readonly cms: ManagedCmsPublication | null;
};

async function managedCmsPublication(store: CmsStore, actor: ManagedActor, projectId: string, siteId: string,
  withDrafts: boolean, edition: PublishedEdition): Promise<ManagedCmsPublication | null> {
  const site = await store.site({ projectId, siteId,
    actor: { id: actor.subject, cli: actor.cli, ...(actor.cliClientId ? { clientId: actor.cliClientId } : {}) } }, "cms.publish");
  if (!site) return null;
  // 訳の release も元の言語の公開版を前提にするので、言語を問わず公開待ちがあれば CMS を含めない。
  const pending = (await store.jobs(site, "cms.publish")).map(({ id }) => id);
  // 一覧の版は generation と公開待ちだけで決まる。項目は一覧と publish --changed のときだけ読む。
  if (pending.length || !withDrafts) return { site, current: null, pending, drafts: [] };
  const current = await publishedCmsSnapshotForLocale(store, siteId, site.state.locale, edition) ?? null;
  const published = new Map((current?.items ?? []).map((pin) => [cmsItemKey(pin), pin.revision]));
  const metas = Object.entries(site.state.items).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).flatMap(([key, meta]) => {
    if (meta.removedAt !== null) return [];
    const revision = published.get(key);
    return revision === meta.revision ? [] : [{ meta, reason: revision === undefined ? "new" as const : "draft" as const }];
  });
  const publishedItems = new Map((current?.items ?? []).map((pin) => [cmsItemKey(pin), pin]));
  const loaded = await Promise.all(metas.map(async ({ meta, reason }) => ({ item: await store.item(siteId, site.state.locale, meta), reason })));
  // 下書きの revision が公開版と違っても、値が同じなら未公開の変更として扱わない。
  // ただし定義を変えた後は、全項目を新しい定義の revision で公開し直す必要があるので、値が同じでも含める。
  const sameSchema = current?.schema.schemaRevision === site.state.schema.schemaRevision;
  const drafts = loaded.filter(({ item, reason }) => {
    const pinned = reason === "draft" && current && sameSchema ? publishedItems.get(cmsItemKey(item)) : undefined;
    return !pinned || !cmsDraftMatchesPublishedValues(current!.schema, item.collectionId, item.values, pinned.values);
  }).map(({ item, reason }): ManagedCmsDraft => {
    const collection = site.state.schema.collections.find(({ id }) => id === item.collectionId);
    if (!collection) throw new Error("CMS collection unavailable");
    return { item, reason, path: collectionPublicPath(collection, item.values),
      title: (String(item.values[collection.titleField] ?? "") || item.itemId).slice(0, 200) };
  });
  return { site, current, pending, drafts };
}

type PublicationSiteState = {
  readonly version: string; readonly manifest_key: string | null; readonly page_catalog_version: string;
  readonly public_policy_json: string; readonly public_policy_version: string; readonly public_domain_version: string;
  readonly site_name: string;
};

/** 公開の CAS に使う pointer と、Site の目録・共通設定・ドメインの版。 */
function publicationSiteState(db: ManagedD1, siteId: string, projectId: string): Promise<PublicationSiteState | null> {
  return db.prepare(`SELECT state.version, state.manifest_key, ms.page_catalog_version, ms.public_policy_json,
      ms.public_policy_version, ms.public_domain_version, s.name AS site_name
    FROM managed_site_publication_state AS state JOIN managed_sites AS ms ON ms.site_id = state.site_id
    JOIN sites AS s ON s.id = ms.site_id WHERE state.site_id = ?1 AND s.project_id = ?2`)
    .bind(siteId, projectId).first<PublicationSiteState>();
}

/** 公開の準備に渡す、読んだときの版。 */
function publicationCurrent(edition: ManagedPublicationSnapshot): ManagedPublicationCurrent {
  return { published: edition.published, siteName: edition.siteName, policyJson: edition.policyJson,
    policyVersion: edition.policyVersion, domainVersion: edition.domainVersion,
    styleDraftVersion: edition.styles.draft.version, stylePublishedVersion: edition.styles.published.version };
}

async function managedPublicationSnapshot(store: CmsStore, actor: ManagedActor, projectId: string, siteId: string,
  options: { readonly cmsDrafts?: boolean } = {}): Promise<ManagedPublicationSnapshot | null> {
  const { db } = store;
  const registration = await managedMemberRegistration(db, actor, projectId, siteId);
  if (!registration) return null;
  const state = await publicationSiteState(db, siteId, projectId);
  if (!state) return null;
  const pageResult = await db.prepare(`SELECT s.project_id, mp.site_id, ms.slug, ${PRIMARY_DOMAIN} AS public_domain,
      COALESCE((SELECT locale FROM managed_pages WHERE site_id = mp.site_id AND page_id = 'home' ORDER BY locale LIMIT 1), mp.locale) AS cms_locale,
      mp.page_id, mp.locale, mp.title, mp.path, mp.visibility, mp.current_version, ms.page_catalog_version,
      mp.current_revision, mp.published_revision, mp.published_publication_id,
      CASE WHEN json_type(current_version.bindings_json, '$.detail.basePath') = 'text'
        THEN json_extract(current_version.bindings_json, '$.detail.basePath') END AS current_detail_base_path,
      publication.published_path, publication.created_at AS published_at, publication.manifest_key AS published_manifest_key,
      publication.cms_release_id, publication.cms_schema_revision
    FROM managed_pages AS mp JOIN managed_sites AS ms ON ms.site_id = mp.site_id JOIN sites AS s ON s.id = mp.site_id
    JOIN managed_page_versions AS current_version ON current_version.site_id = mp.site_id AND current_version.page_id = mp.page_id
      AND current_version.locale = mp.locale AND current_version.revision = mp.current_revision
    LEFT JOIN managed_page_publications AS publication ON publication.id = mp.published_publication_id
      AND publication.site_id = mp.site_id AND publication.page_id = mp.page_id AND publication.locale = mp.locale
    WHERE mp.site_id = ?1 AND s.project_id = ?2 ORDER BY mp.path, mp.locale LIMIT 500`)
    .bind(siteId, projectId).all<ManagedPublicationCandidate>();
  if (!pageResult.success || !pageResult.results) throw new Error("managed publication page lookup failed");
  const published = await readPublishedEdition(store, siteId, { version: state.version, manifestKey: state.manifest_key });
  const importConfirmed = await importConfirmedPages(db, siteId, published);
  const styles = await readManagedSiteStyles(store, siteId);
  const publishedStyleVersion = published.siteStylesVersion;
  const changes: EditingPublicationChanges["changes"][number][] = [];
  for (const page of pageResult.results) {
    const key = editionPageKey(page.page_id, page.locale);
    // 取込で確定しただけのページは、次の全ページ公開で出る公開済みのページとして扱う。
    const publishedPage = published.pages.get(key) ?? importConfirmed.get(key);
    const livePath = page.current_detail_base_path ?? page.path;
    let reason: "new" | "draft" | "path" | "visibility" | null = null;
    if (page.visibility === "private") reason = publishedPage ? "visibility" : null;
    else if (!publishedPage) reason = page.published_revision === null ? "new" : "visibility";
    else if (publishedPage.path !== livePath) reason = "path";
    else if (page.current_revision !== publishedPage.revision) reason = "draft";
    if (reason) changes.push({ kind: "page", target: { siteId, pageId: page.page_id, locale: page.locale }, title: page.title, path: page.path, reason });
  }
  const cms = await managedCmsPublication(store, actor, projectId, siteId, options.cmsDrafts === true, published);
  for (const { item, path, title, reason } of cms?.drafts ?? []) {
    changes.push({ kind: "cms", target: { siteId, collectionId: item.collectionId, itemId: item.itemId, locale: item.locale }, title, path, reason });
  }
  if (published.publicPolicyVersion !== state.public_policy_version) {
    changes.push({ kind: "shared", id: "public-policy", label: "サイト共通設定", appliesToAllPages: true });
  }
  if (published.publicDomainVersion !== state.public_domain_version) {
    changes.push({ kind: "shared", id: "public-domain", label: "公開ドメイン", appliesToAllPages: true });
  }
  if (publishedStyleVersion !== styles.draft.version) {
    changes.push({ kind: "shared", id: "site-styles", label: "サイト共通スタイルと共通の枠", appliesToAllPages: true });
  }
  const version = `changes.${await digest({ publicationVersion: state.version, manifestKey: state.manifest_key,
    catalogVersion: state.page_catalog_version, policyVersion: state.public_policy_version, domainVersion: state.public_domain_version,
    styleDraftVersion: styles.draft.version, stylePublishedVersion: styles.published.version,
    cms: cms ? [cms.site.generation, cms.pending] : null,
    pages: pageResult.results.map(({ page_id, locale, current_version, current_revision, published_revision, path, visibility }) =>
      [page_id, locale, current_version, current_revision, published_revision, path, visibility]) })}`;
  return { version, publicationVersion: state.version, manifestKey: state.manifest_key,
    catalogVersion: state.page_catalog_version, policyVersion: state.public_policy_version, domainVersion: state.public_domain_version,
    policyJson: state.public_policy_json, siteName: state.site_name,
    manifest: published.manifest, pages: pageResult.results, published, importConfirmed, styles, publishedStyleVersion,
    changes: { version, changes }, cms };
}

function publicationSourceKey(pageId: string, locale: string, revision: number): string {
  return `${pageId}\u0000${locale}\u0000${revision}`;
}

/** Read complete page versions only for pages that this publication will render. */
async function managedPublicationSources(db: ManagedD1, siteId: string,
  targets: readonly { readonly pageId: string; readonly locale: string; readonly revision: number }[]): Promise<Map<string, ManagedPublicationSource>> {
  const unique = new Map(targets.map((target) => [publicationSourceKey(target.pageId, target.locale, target.revision), target]));
  const sources = new Map<string, ManagedPublicationSource>();
  if (!unique.size) return sources;
  // A JSON target list keeps this to one indexed D1 lookup without a growing placeholder list.
  const result = await db.prepare(`SELECT version.site_id, version.page_id, version.locale, version.revision,
      version.document_json, version.document_key, version.document_digest, version.bindings_json, version.source_revision
    FROM json_each(?2) AS target
    CROSS JOIN managed_page_versions AS version
    WHERE version.site_id = ?1
      AND version.page_id = json_extract(target.value, '$.pageId')
      AND version.locale = json_extract(target.value, '$.locale')
      AND version.revision = json_extract(target.value, '$.revision')`)
    .bind(siteId, JSON.stringify([...unique.values()])).all<ManagedPublicationSource>();
  if (!result.success || !result.results) throw new Error("managed publication source lookup failed");
  for (const source of result.results) sources.set(publicationSourceKey(source.page_id, source.locale, source.revision), source);
  return sources;
}

const liveDetailSlug = /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/u;

function livePreviewDocument(document: PageDocument): PageDocument {
  const unavailable = (id: string, message: string): PageNode => ({ type: "element", id, tag: "div", attrs: { role: "status" },
    children: [{ type: "text", text: message }] });
  const visit = (nodes: readonly PageNode[], insideForm = false): PageNode[] => nodes.map((node): PageNode => {
    if (node.type === "component" && node.block === "ManagedEmbed") {
      return unavailable(node.id, "外部サービスの埋め込みはライブプレビューでは表示できません。");
    }
    if (node.type !== "element") return node;
    if (node.embed) return unavailable(node.id, "外部サービスの埋め込みはライブプレビューでは表示できません。");
    const attrs = node.attrs ? { ...node.attrs } : undefined;
    const children = visit(node.children, insideForm || node.tag === "form");
    if (node.tag === "form") {
      if (attrs) for (const key of ["action", "method", "target", "name", "enctype", "acceptCharset"]) delete attrs[key];
      return { ...node, tag: "div", ...(attrs ? { attrs: { ...attrs, "aria-disabled": true } } : {}), children: [
        ...children, { type: "element", id: node.id + "-preview-note", tag: "p", attrs: { role: "status" },
          children: [{ type: "text", text: "ライブプレビューではフォームを送信できません。" }] }
      ] };
    }
    if (insideForm && attrs && ["input", "select", "textarea"].includes(node.tag)) attrs.disabled = true;
    if (insideForm && attrs && node.tag === "button") attrs.type = "button";
    return { ...node, ...(attrs ? { attrs } : {}), children };
  });
  return { ...document, body: visit(document.body) };
}

function privateLivePreviewHtml(html: string, fontStylesheet?: { readonly css: string } | null): string {
  let result = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/giu, "")
    .replace(/<link\b(?=[^>]*\brel\s*=\s*["'](?:canonical|alternate)["'])[^>]*>/giu, "")
    .replace(/<meta\b(?=[^>]*\bproperty\s*=\s*["']og:url["'])[^>]*>/giu, "")
    .replace(/<meta\b(?=[^>]*\bname\s*=\s*["']google-site-verification["'])[^>]*>/giu, "")
    .replace(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][\s\S]*?<\/script\s*>/giu, "");
  result = result.replace(/<link\b[^>]*href\s*=\s*["'][^"']*\/_niho\/fonts\.css["'][^>]*>/iu,
    fontStylesheet?.css ? "<style>" + fontStylesheet.css + "</style>" : "");
  return result;
}

function livePreviewHtmlResponse(html: string): Response {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'none'; style-src 'unsafe-inline' https:; img-src https: data:; media-src https:; font-src https: data:; frame-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "Content-Type": "text/html; charset=utf-8",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow"
  });
  return new Response(html, { status: 200, headers });
}

export async function renderManagedLivePreviewPage(input: {
  readonly store: CmsStore;
  readonly siteId: string;
  readonly slug: string;
  readonly path: string;
  readonly prefix: string;
  readonly origin: string;
}): Promise<Response | null> {
  const { store, siteId, slug, path, prefix, origin } = input;
  if (path.startsWith("/_niho/assets/") && store.publicOrigin) {
    const response = new Response(null, { status: 302, headers: {
      "Cache-Control": "no-store", "Location": store.publicOrigin + path, "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow"
    } });
    return response;
  }
  const owner = await store.db.prepare(`SELECT site.project_id, member.access_subject, member.email
    FROM sites AS site JOIN project_members AS member ON member.project_id = site.project_id
    JOIN managed_sites AS managed ON managed.site_id = site.id
    WHERE site.id = ?1 AND managed.slug = ?2 AND member.role = 'owner'
    ORDER BY member.access_subject LIMIT 1`).bind(siteId, slug)
    .first<{ readonly project_id: string; readonly access_subject: string; readonly email: string }>();
  if (!owner) return null;
  const actor: ManagedActor = { subject: owner.access_subject, email: owner.email, cli: false };
  const edition = await managedPublicationSnapshot(store, actor, owner.project_id, siteId, { cmsDrafts: true });
  if (!edition) return null;
  const currentSources = await managedPublicationSources(store.db, siteId, edition.pages.map(({ page_id, locale, current_revision }) =>
    ({ pageId: page_id, locale, revision: current_revision })));
  const cmsSnapshots = edition.cms ? await managedLivePreviewCmsSnapshots(store, edition.cms.site) : [];
  const cmsByLocale = new Map(cmsSnapshots.map((snapshot) => [snapshot.locale, snapshot]));
  const styles = edition.styles.draft.styles;
  const policy = readManagedPublicPolicy(JSON.parse(edition.policyJson), origin);
  const safePolicy: ManagedPublicPolicy = { ...policy, frameOrigins: [], seo: { ...policy.seo, ga4MeasurementId: null } };
  const targets: ManagedPagePublicationTarget[] = [];
  for (const page of edition.pages) {
    const source = currentSources.get(publicationSourceKey(page.page_id, page.locale, page.current_revision));
    if (!source) continue;
    const identity = { siteId, pageId: page.page_id, locale: page.locale };
    const sourceDocument = () => source.document_key === null
      ? readPageSource(undefined, source, styles)
      : source.document_digest ? readPageSourceObject(store.bucket, source, source.document_key, source.document_digest, styles)
        : Promise.reject(new Error("managed page source unavailable"));
    const parsedBindings = source.bindings_json ? parseCmsPageBindings(JSON.parse(source.bindings_json), identity) : null;
    const cmsSnapshot = cmsByLocale.get(page.locale) ?? null;
    targets.push({ ...identity, path: parsedBindings?.detail ? cmsDetailBasePath(parsedBindings.detail, page.path) : page.path,
      title: page.title, sourceRevision: page.current_revision, public: true,
      ...(parsedBindings ? { bindings: parsedBindings } : {}), ...(cmsSnapshot ? { cmsSnapshot } : {}),
      readDocument: sourceDocument });
  }
  const detailRoutes = managedCmsDetailRoutes(targets);
  const cmsStatic = cmsSnapshots.length ? await prepareManagedCmsStaticRoutes({ snapshots: cmsSnapshots, previousRoutes: [], origin, prefix,
    siteName: edition.siteName, policy: safePolicy, detailRoutes,
    studioAssetsForUrls: (urls) => store.studioAssetsForUrls(siteId, urls) }) : null;
  const pageAlternates: ManagedPageAlternate[] = [];
  for (const target of targets) {
    if (target.bindings?.detail && target.cmsSnapshot) {
      for (const item of target.cmsSnapshot.items) {
        if (!matchesCmsPageDetailItem(target.bindings.detail, item)) continue;
        const itemSlug = item.values[target.bindings.detail.slugFieldId];
        if (typeof itemSlug !== "string" || !liveDetailSlug.test(itemSlug)) continue;
        const itemPath = target.path + "/" + itemSlug;
        const collection = target.cmsSnapshot.schema.collections.find(({ id }) => id === item.collectionId);
        const itemTitle = collection?.titleField ? item.values[collection.titleField] : null;
        if (validatePagePath(itemPath) === null) pageAlternates.push({ pageId: "cms_" + item.itemId, locale: item.locale, path: itemPath,
          title: typeof itemTitle === "string" && itemTitle ? itemTitle : item.itemId });
      }
    } else pageAlternates.push({ pageId: target.pageId, locale: target.locale, path: target.path, title: target.title });
  }
  const cmsAlternates: ManagedPageAlternate[] = (cmsStatic?.pages ?? []).map((page) => ({ pageId: "cms_" + page.locale, locale: page.locale, path: page.path,
    title: page.title ?? page.path }));
  const alternates = [...pageAlternates, ...cmsAlternates];
  const breadcrumbPages = new Map(alternates.map((page) => [`${page.locale}\u0000${page.path}`, page] as const));
  const detailRoute = targets.flatMap((candidate) => candidate.bindings?.detail && candidate.cmsSnapshot
    ? candidate.cmsSnapshot.items.flatMap((item) => detailRoutes.items.get(managedCmsItemRouteKey(candidate.locale, item.collectionId, item.itemId)) === path
      ? [{ target: candidate, item }] : []) : []).sort((left, right) => left.target.pageId.localeCompare(right.target.pageId))[0];
  const target = targets.find((candidate) => !candidate.bindings?.detail && candidate.path === path) ?? detailRoute?.target;
  if (target) {
    const source = currentSources.get(publicationSourceKey(target.pageId, target.locale, target.sourceRevision));
    if (!source) return null;
    let document = await target.readDocument();
    let cmsArticle: ReturnType<typeof cmsDetailArticle> | undefined;
    if (target.bindings) {
      if (!target.cmsSnapshot) return null;
      const detail = target.bindings.detail;
      const slugValue = detail && detailRoute ? detailRoute.item.values[detail.slugFieldId] : "";
      if (detail && (typeof slugValue !== "string" || !liveDetailSlug.test(slugValue))) return null;
      const cmsSource = { schema: target.cmsSnapshot.schema, items: target.cmsSnapshot.items };
      document = resolveCmsPageBindings(document, target.bindings, cmsSource, {
        blocks: managedBlockContracts, page: { siteStyles: styles }, richText: cmsRichTextProjection({ released: false }),
        richTextText: cmsRichTextText({ released: false }), ...(detail ? { detail: { slug: slugValue as string } } : {})
      }) ?? document;
      if (detail) cmsArticle = cmsDetailArticle(target.bindings, cmsSource, { slug: slugValue as string });
    }
    document = livePreviewDocument(composeSiteFrame(document, styles.frame));
    const assetResolver = store.migratedPublicAssetResolver(siteId);
    const references = [...uniqueAssetReferences(document), ...studioAssetReferencesInUrls(documentResourceUrls(document.body), store.publicOrigin)];
    const assets = new Map((await assetResolver(references)).map((asset) => [assetKey(asset.reference), asset] as const));
    for (const asset of await store.studioAssetsForUrls(siteId, documentResourceUrls(document.body))) assets.set(assetKey(asset.reference), asset);
    for (const asset of target.cmsSnapshot?.assetManifest ?? []) assets.set(assetKey(asset.reference), asset);
    const rendered = await renderManagedPage({ document, policy: safePolicy, origin, prefix, path, alternatePath: path, publicPath: prefix + path,
      siteName: edition.siteName, embeds: [], assets: [...assets.values()], imageResizeOrigin: store.imageResizeOrigin,
      imageDimensions: await assetResolver.dimensions(), siteStyles: styles, forceNoindex: true, alternatePages: alternates, breadcrumbPages,
      ...(target.bindings?.detail ? { cmsDetailItem: true, richTextNodeIds: cmsRichTextContainerIds(target.bindings) } : {}),
      ...(cmsArticle ? { cmsArticle } : {}), forms: [] });
    return livePreviewHtmlResponse(privateLivePreviewHtml(rendered.html, rendered.fontStylesheet));
  }
  if (cmsStatic) {
    const directCms = await prepareManagedCmsStaticRoutes({ snapshots: cmsSnapshots, previousRoutes: [], includeRoute: (route) => route.path === path,
      origin, prefix, siteName: edition.siteName, policy: safePolicy, detailRoutes,
      rewriteInternalLinks: true,
      studioAssetsForUrls: (urls) => store.studioAssetsForUrls(siteId, urls) });
    for await (const route of directCms.renderRoutes(breadcrumbPages)) {
      if (route.path === path) return livePreviewHtmlResponse(privateLivePreviewHtml(route.html));
    }
  }
  return null;
}

function publicationRoute(page: Pick<ManagedPublicationCandidate, "page_id" | "locale">, manifest: PublishedSiteManifest | null) {
  return manifest?.routes.find((route) => route.pageId === page.page_id && route.locale === page.locale);
}

/**
 * 非公開から公開に戻すページの、D1 の最後の公開記録の版。公開中の版に無いページを戻すときだけ使う。
 * 公開記録の無い（取込で確定しただけの）ページは、その言語の公開中の CMS release で描く。
 */
function lastPublishedPage(page: ManagedPublicationCandidate, published: PublishedEdition): PublishedPage | null {
  if (page.published_revision === null) return null;
  const cmsReleaseId = page.cms_release_id ?? (page.published_publication_id === null ? published.cmsReleases.get(page.locale) : undefined);
  return { pageId: page.page_id, locale: page.locale, revision: page.published_revision, path: page.published_path ?? page.path,
    ...(cmsReleaseId ? { cmsReleaseId } : {}) };
}

const cmsReleaseIds = (snapshots: readonly CmsReleaseSnapshot[]) => Object.fromEntries(snapshots.map(({ locale, releaseId }) => [locale, releaseId]));

/** 公開中の版が使う言語ごとの CMS release。 */
async function publishedCmsSnapshots(store: CmsStore, siteId: string, published: PublishedEdition) {
  return Promise.all([...published.cmsReleases.values()].map((id) => store.snapshot(siteId, id)));
}

type ManagedCmsChanges = {
  readonly schemaChanged: boolean;
  readonly collections: ReadonlySet<string>;
};

function managedCmsChanges(previous: CmsReleaseSnapshot | null | undefined, next: CmsReleaseSnapshot): ManagedCmsChanges {
  const schemaChanged = !previous || previous.schema.schemaRevision !== next.schema.schemaRevision;
  const previousPins = new Map((previous?.items ?? []).map((item) => [`${item.collectionId}\u0000${item.itemId}`, item.revision]));
  const nextPins = new Map(next.items.map((item) => [`${item.collectionId}\u0000${item.itemId}`, item.revision]));
  const keys = new Set([...previousPins.keys(), ...nextPins.keys()]);
  const collections = new Set<string>();
  for (const key of keys) {
    if (!schemaChanged && previousPins.get(key) === nextPins.get(key)) continue;
    const collectionId = key.split("\u0000", 1)[0];
    if (collectionId) collections.add(collectionId);
  }
  if (schemaChanged) for (const collection of [...(previous?.schema.collections ?? []), ...next.schema.collections]) collections.add(collection.id);
  return { schemaChanged, collections };
}

function bindingReferenceCollections(bindings: CmsPageBindingsDocument, snapshot: CmsReleaseSnapshot): Set<string> {
  const collections = new Set<string>();
  const collect = (sourceCollectionId: string, references: readonly { readonly fieldId: string }[] | undefined) => {
    if (!references) return;
    const source = snapshot.schema.collections.find(({ id }) => id === sourceCollectionId);
    for (const reference of references) {
      const field = source?.fields.find(({ fieldId }) => fieldId === reference.fieldId);
      if (field?.type === "reference" && field.collectionId) collections.add(field.collectionId);
    }
  };
  for (const list of bindings.lists) collect(list.collectionId, list.references);
  if (bindings.detail) collect(bindings.detail.collectionId, bindings.detail.references);
  return collections;
}

function bindingUsesCmsChanges(bindings: CmsPageBindingsDocument, snapshot: CmsReleaseSnapshot, changes: ManagedCmsChanges): boolean {
  if ([...bindings.lists.map(({ collectionId }) => collectionId), ...(bindings.detail ? [bindings.detail.collectionId] : [])]
    .some((collectionId) => changes.collections.has(collectionId))) return true;
  return [...bindingReferenceCollections(bindings, snapshot)].some((collectionId) => changes.collections.has(collectionId));
}

function cmsStaticRouteAffected(route: { readonly kind?: string; readonly collectionId?: string }, changes: ManagedCmsChanges): boolean {
  if (route.kind === "root") return changes.schemaChanged;
  return (route.kind === "list" || route.kind === "item") && !!route.collectionId && changes.collections.has(route.collectionId);
}

/** 公開中の版のページのうち、CMS に結び付いたものの結び付け。 */
async function managedPublishedPageBindings(db: ManagedD1, siteId: string, published: PublishedEdition) {
  const targets = [...published.pages.values()].map(({ pageId, locale, revision }) => ({ pageId, locale, revision }));
  if (!targets.length) return new Map<string, string>();
  const result = await db.prepare(`SELECT version.page_id, version.locale, version.bindings_json
    FROM json_each(?2) AS target CROSS JOIN managed_page_versions AS version
    WHERE version.site_id = ?1 AND version.page_id = json_extract(target.value, '$.pageId')
      AND version.locale = json_extract(target.value, '$.locale') AND version.revision = json_extract(target.value, '$.revision')
      AND version.bindings_json IS NOT NULL`)
    .bind(siteId, JSON.stringify(targets)).all<{ page_id: string; locale: string; bindings_json: string }>();
  if (!result.success || !result.results) throw new Error("managed published page dependencies are unavailable");
  return new Map(result.results.map(({ page_id, locale, bindings_json }) => [editionPageKey(page_id, locale), bindings_json]));
}

async function publishedCmsSnapshotForLocale(store: CmsStore, siteId: string, locale: string, published: PublishedEdition) {
  const releaseId = published.cmsReleases.get(locale);
  return releaseId ? store.snapshot(siteId, releaseId) : undefined;
}

/** 公開中の版が使う、その言語の CMS release と、その release を公開した日時。 */
export async function managedCmsPublicationBase(store: CmsStore, siteId: string, locale: string) {
  const published = await readPublishedEdition(store, siteId);
  const releaseId = published.cmsReleases.get(locale);
  const released = releaseId ? await store.db.prepare("SELECT released_at FROM managed_cms_releases WHERE site_id = ?1 AND release_id = ?2")
    .bind(siteId, releaseId).first<{ released_at: number }>() : null;
  return { version: published.version, snapshot: releaseId ? await store.snapshot(siteId, releaseId) : null,
    publishedAt: released ? new Date(released.released_at * 1000).toISOString() : null };
}

/** `cms` は今回作り直した CMS の汎用 route。そのパスの転送は、詳細テンプレートへの転送として作り直す。 */
function publicReleaseRedirects(pageRedirects: readonly ManagedSiteRedirect[], cmsSnapshots: readonly CmsReleaseSnapshot[],
  cms?: { readonly redirects: readonly ManagedSiteRedirect[]; readonly staticPaths: ReadonlySet<string> }): ManagedSiteRedirect[] {
  const key = (locale: string, path: string) => locale + "\u0000" + path;
  const redirects = new Map<string, ManagedSiteRedirect>();
  for (const redirect of pageRedirects) if (!cms?.staticPaths.has(redirect.fromPath)) redirects.set(key(redirect.locale, redirect.fromPath), redirect);
  for (const snapshot of cmsSnapshots) for (const { from, to } of snapshot.redirects)
    redirects.set(key(snapshot.locale, from), { locale: snapshot.locale, fromPath: from, toPath: to });
  for (const redirect of cms?.redirects ?? []) redirects.set(key(redirect.locale, redirect.fromPath), redirect);
  // 項目の旧 URL からの CMS の転送も、汎用 route を経ずに詳細テンプレートの URL へ向ける。
  const detail = new Map(cms?.redirects.map((redirect) => [key(redirect.locale, redirect.fromPath), redirect.toPath]));
  return [...redirects.values()].map((redirect) => {
    const toPath = detail.get(key(redirect.locale, redirect.toPath));
    return toPath && toPath !== redirect.fromPath ? { ...redirect, toPath } : redirect;
  });
}

function publishedMetadataWarnings(routes: readonly PublishedRoute[], changedPaths: readonly string[],
  redirectedPaths: readonly string[] = []): ManagedSeoWarning[] {
  const changed = new Set(changedPaths), redirected = new Set(redirectedPaths), warnings: ManagedSeoWarning[] = [];
  // 転送が応答する route は配信されないので、題名・説明の重複に数えない。
  const indexed = routes.filter((route) => !route.noindex && !redirected.has(route.path));
  for (const route of indexed) {
    if (!changed.has(route.path)) continue;
    const title = seoComparisonKey(route.title), description = seoComparisonKey(route.description);
    for (const peer of indexed) {
      if (peer === route || peer.locale !== route.locale) continue;
      if (title && title === seoComparisonKey(peer.title)) warnings.push({ code: "duplicate-title", message: "公開ページ「" + peer.path + "」と title が重複しています。" });
      if (description && description === seoComparisonKey(peer.description)) warnings.push({ code: "duplicate-description", message: "公開ページ「" + peer.path + "」と description が重複しています。" });
      if (warnings.length >= 100) return warnings.slice(0, 100);
    }
  }
  return warnings;
}

type PublishedPageMutation = Pick<ManagedPagePublicationTarget, "pageId" | "locale" | "path" | "public" | "title"> | ManagedPagePublicationTarget;

/** Rebuild the live edition with one explicitly changed source or route. */
async function prepareManagedPublishedPageMutation(store: CmsStore, edition: ManagedPublicationSnapshot, siteId: string,
  origin: string, publicationId: string, mutation: PublishedPageMutation, redirects?: readonly ManagedSiteRedirect[]) {
  const live = edition.published;
  // ページの変更・復元は、今の公開版の基点に出す。
  const base = await resolvePublicationBase(store.db, siteId, { mode: { kind: "live", published: live }, publicOrigin: origin });
  if (!base) throw new Error("managed public origin unavailable");
  const prefix = base.prefix;
  const snapshots = await publishedCmsSnapshots(store, siteId, live);
  const styles = await siteStylesForPublication(store, siteId, edition.styles.published, edition.publishedStyleVersion);
  const snapshotsById = new Map(snapshots.map((snapshot) => [snapshot.releaseId, snapshot]));
  const previousRoutes = edition.manifest?.routes ?? [];
  const targets: ManagedPagePublicationTarget[] = "readDocument" in mutation
    ? [{ ...mutation, path: mutation.bindings?.detail ? cmsDetailBasePath(mutation.bindings.detail, mutation.path) : mutation.path }] : [];
  const pagesToRebuild = edition.pages.flatMap((page) => {
    const selected = page.page_id === mutation.pageId && page.locale === mutation.locale;
    const publishedPage = live.pages.get(editionPageKey(page.page_id, page.locale));
    if (selected && ("readDocument" in mutation || !mutation.public)) return [];
    // 公開中の版に無いページは作り直さない。非公開から公開に戻すページだけは、最後に公開した版を出し直す。
    const version = publishedPage ?? (selected && page.visibility === "private" ? lastPublishedPage(page, live) : null);
    return version ? [{ page, selected, version }] : [];
  });
  const sources = await managedPublicationSources(store.db, siteId,
    pagesToRebuild.map(({ page, version }) => ({ pageId: page.page_id, locale: page.locale, revision: version.revision })));
  for (const { page, selected, version } of pagesToRebuild) {
    const previousPath = version.path;
    let path = selected ? mutation.path : previousPath;
    try {
      const pinned = sources.get(publicationSourceKey(page.page_id, page.locale, version.revision));
      if (!pinned) throw new Error("missing published page source");
      const identity = { siteId, pageId: page.page_id, locale: page.locale };
      const bindings = pinned.bindings_json ? parseCmsPageBindings(JSON.parse(pinned.bindings_json), identity) : null;
      // 詳細の親パスがあれば、ページ自身のパスを変えても項目の公開 URL は動かない。
      if (bindings?.detail?.basePath !== undefined) path = bindings.detail.basePath;
      const releaseId = version.cmsReleaseId;
      const cms = !bindings || !releaseId ? null : snapshotsById.get(releaseId) ?? await store.snapshot(siteId, releaseId);
      if (bindings && (!cms || cms.locale !== page.locale)) throw new Error("missing CMS release");
      if (cms) snapshotsById.set(cms.releaseId, cms);
      const route = publicationRoute(page, edition.manifest);
      const original = selected && !route && page.published_manifest_key
        ? publicationRoute(page, await loadPublishedSiteManifest(store.bucket, siteId, page.published_manifest_key).catch(() => null)) : undefined;
      const lastModified = original?.lastModified
        ?? (page.published_at === null ? undefined : new Date(page.published_at * 1000).toISOString());
      targets.push({ ...identity, path, title: selected ? mutation.title : page.title, public: true, sourceRevision: pinned.revision,
        ...(bindings ? { bindings } : {}), ...(cms ? { cmsSnapshot: cms } : {}),
        ...(selected ? { previousPath, ...(lastModified ? { lastModified } : {}) } : {}),
        readDocument: () => readPageSource(store, pinned, styles.styles) });
    } catch (error) { throw new ManagedPagePublicationError(base.origin + prefix + path, { cause: error }); }
  }
  const policy = readManagedPublicPolicy(live.publicPolicy ?? JSON.parse(edition.policyJson), base.origin);
  const cms = await prepareManagedCmsStaticRoutes({ snapshots, previousRoutes, origin: base.origin, prefix, siteName: edition.siteName, policy,
    detailRoutes: managedCmsDetailRoutes(targets), studioAssetsForUrls: (urls) => store.studioAssetsForUrls(siteId, urls) });
  const prepared = await prepareManagedPagePublicationBatch({ store, siteId, targets, replacePages: [], replaceAll: true,
    current: publicationCurrent(edition), publicationId, publicUrl: new URL(base.url), publicPrefix: prefix, policyMode: "published",
    cmsReleases: cmsReleaseIds(snapshots), siteStyles: styles.styles, siteStylesVersion: styles.version,
    additionalRoutes: cms.renderRoutes, additionalPages: cms.pages,
    redirects: publicReleaseRedirects(redirects ?? live.redirects, snapshots, cms) });
  return { ...prepared, url: base.origin + prefix + mutation.path, urls: prepared.changedPaths.map((path) => base.origin + prefix + path) };
}

async function publishManagedPages(store: CmsStore, actor: ManagedActor, projectId: string, siteId: string,
  publicOrigin: string, input: EditingSitePublishInput,
  requested?: { readonly target: EditingPageTarget; readonly expectedVersion: string },
  expectedSiteStyleVersions?: EditingSiteStylesPublishRequest): Promise<EditingSitePublishResult & { readonly pageSnapshot?: unknown; readonly pageUrl?: string }> {
  const { db } = store;
  const startedAt = Date.now();
  const styleOnly = expectedSiteStyleVersions !== undefined;
  const migrationPages = input.scope === "migration-pages";
  const migrationFinalize = input.scope === "migration-finalize";
  const migrationScope = migrationPages || migrationFinalize;
  const edition = await managedPublicationSnapshot(store, actor, projectId, siteId,
    { cmsDrafts: !requested && !styleOnly && input.scope === "changed" });
  if (!edition) return { status: "conflict" };
  const live = edition.published;
  const publishShared = !requested && !styleOnly && (input.scope === "site" || input.scope === "changed")
    && edition.changes.changes.some((change) => change.kind === "shared");
  // 取込は検証 host、共通設定を含む公開は今の host 設定、それ以外は今の公開版の基点に出す。
  // 取込の manifest は、前に CMS の公開が共有 origin で manifest を作っていても、noindex の検証 host を指す。
  const base = await resolvePublicationBase(db, siteId, { publicOrigin,
    mode: migrationScope ? { kind: "migration", projectId } : publishShared ? { kind: "hosts" } : { kind: "live", published: live } });
  if (!base) return { status: "conflict" };
  if (migrationScope) {
    try {
      const policy = parseManagedPublicPolicy(JSON.parse(edition.policyJson), base.origin, { ignoreUnknownKeys: true });
      if (policy?.seo.robotsPolicy !== "noindex") return { status: "conflict" };
    } catch { return { status: "conflict" }; }
  }
  if (expectedSiteStyleVersions && (edition.styles.draft.version !== expectedSiteStyleVersions.expectedDraftVersion
    || edition.styles.published.version !== expectedSiteStyleVersions.expectedPublishedVersion
    || edition.styles.draft.version === edition.publishedStyleVersion)) return { status: "conflict" };
  if (!requested && edition.version !== input.expectedVersion) return { status: "conflict" };

  const selected = new Set<string>();
  let requestedPage: ManagedPublicationCandidate | undefined;
  if (requested) {
    requestedPage = edition.pages.find((page) => page.page_id === requested.target.pageId && page.locale === requested.target.locale);
    if (!requestedPage || requestedPage.current_version !== requested.expectedVersion || requested.target.siteId !== siteId) return { status: "conflict" };
    selected.add(requestedPage.page_id + "\u0000" + requestedPage.locale);
  } else if (input.scope === "pages" || migrationPages) {
    for (const { pageId, locale } of input.pages) {
      const page = edition.pages.find((candidate) => candidate.page_id === pageId && candidate.locale === locale);
      if (!page || migrationPages && (page.visibility !== "public" || page.published_revision === null)) return { status: "conflict" };
      selected.add(pageId + "\u0000" + locale);
    }
  } else if (input.scope === "changed" && !styleOnly) {
    for (const change of edition.changes.changes) if (change.kind === "page") selected.add(change.target.pageId + "\u0000" + change.target.locale);
  }
  const publishStyles = (publishShared || styleOnly) && edition.styles.draft.version !== edition.publishedStyleVersion;
  // CMS 項目は publish --changed のときだけ、ページ・共通設定と同じ切り替えで公開する。
  const cmsPublish = !requested && !styleOnly && input.scope === "changed" && edition.cms?.drafts.length ? edition.cms : null;
  if (migrationPages && edition.manifest && [...selected].every((key) => {
    const page = edition.pages.find((candidate) => candidate.page_id + "\u0000" + candidate.locale === key);
    const route = edition.manifest!.routes.find((candidate) => candidate.pageId + "\u0000" + candidate.locale === key);
    return page?.published_revision !== null && page?.published_revision !== undefined && route?.sourceRevision === page.published_revision;
  })) return { status: "released", urls: [], elapsedMs: Date.now() - startedAt, warnings: [] };
  if (!selected.size && !publishShared && !styleOnly && !cmsPublish && input.scope !== "all" && !migrationFinalize) {
    return { status: "released", urls: [], elapsedMs: Date.now() - startedAt, warnings: [] };
  }
  // 失敗を返す URL は、これまでどおり、公開版・検証 host の基点か、host 設定から作ったホームの URL。
  const baseUrl = migrationScope || !publishShared && live.publicBaseUrl ? base.url : base.url + "/";
  const prefix = base.prefix;
  if (migrationFinalize) {
    if (!edition.manifest) return { status: "conflict" };
    const routeRevisions = new Map(edition.manifest.routes.map((route) => [route.pageId + "\u0000" + route.locale, route.sourceRevision]));
    const incomplete = edition.pages.some((page) => page.published_revision !== null && page.visibility === "public"
      && routeRevisions.get(page.page_id + "\u0000" + page.locale) !== page.published_revision);
    if (incomplete) return { status: "conflict" };
  }
  const targets: ManagedPagePublicationTarget[] = [];
  const writes: ManagedPagePublicationWrite[] = [];
  let requestedDocument: PageDocument | undefined, requestedBindings: CmsPageBindingsDocument | null = null;
  let prepared: NonNullable<Awaited<ReturnType<typeof prepareManagedPagePublicationBatch>>>;
  let cmsNext: { readonly snapshot: CmsReleaseSnapshot; readonly commit: CmsReleaseCommit } | null = null;
  if (cmsPublish) {
    const failed = (message: string, failedUrl = baseUrl) => ({ status: "failed" as const, failedUrl, message: `CMS 項目を公開できません。${message}` });
    try {
      const planned = await planCmsDraftRelease(store, cmsPublish.site, cmsPublish.current, cmsPublish.drafts, true);
      if (planned.status === "conflict") return { status: "conflict" };
      if (planned.status === "invalid") {
        const [problem] = planned.problems;
        const draft = cmsPublish.drafts.find(({ item }) => item.collectionId === problem?.collectionId && item.itemId === problem?.itemId);
        const path = problem?.path ?? draft?.path;
        return failed(problem?.message ?? "", path ? base.origin + prefix + path : baseUrl);
      }
      const { snapshot } = planned.proposal;
      const commit = store.releaseCommit(cmsPublish.site, snapshot, { operation: "cms.release.published-with-site", at: dateNow(),
        storedBytes: blobSize(snapshot) + blobSize(snapshot.routeTable) });
      if (!commit) return failed("CMS の保存容量が上限を超えています。");
      cmsNext = { snapshot, commit };
    } catch { return failed(""); }
  }
  try {
    const styles = publishStyles ? edition.styles.draft
      : await siteStylesForPublication(store, siteId, edition.styles.published, edition.publishedStyleVersion);
    // Migration publishes one page per request. Avoid decoding every locale's full CMS
    // release for fixed pages; a CMS-bound page loads only the release it needs below.
    const previousCmsSnapshots = migrationPages ? [] : await publishedCmsSnapshots(store, siteId, live);
    const cmsSnapshots = cmsNext ? [...previousCmsSnapshots.filter(({ locale }) => locale !== cmsNext!.snapshot.locale), cmsNext.snapshot] : previousCmsSnapshots;
    const cmsById = new Map(cmsSnapshots.map((snapshot) => [snapshot.releaseId, snapshot]));
    const cmsByLocale = new Map(cmsSnapshots.map((snapshot) => [snapshot.locale, snapshot]));
    const fullRebuild = !edition.manifest || publishShared || styleOnly || input.scope === "all" || input.scope === "site";
    const selectiveRebuild = !fullRebuild && !migrationPages && !migrationFinalize;
    const cmsChanges = cmsNext ? managedCmsChanges(cmsPublish?.current, cmsNext.snapshot) : null;
    const pageKeysToRender = new Set(selected);
    const pageDependencyKeys = new Set<string>();
    const selectedPagePaths: { readonly locale: string; readonly path: string }[] = [];
    const prefetchedSources = new Map<string, ManagedPublicationSource>();
    const noindexDocuments = new Map<string, PageDocument>();
    const noindexChangeKeys = new Set<string>();
    const publishedBindings = selectiveRebuild && cmsChanges?.collections.size
      ? await managedPublishedPageBindings(db, siteId, live) : new Map<string, string>();
    // 公開済みとして扱うページの版。取込で確定しただけのページは、その公開版。
    const publishedVersion = (key: string) => live.pages.get(key) ?? edition.importConfirmed.get(key);
    if (selectiveRebuild) {
      const draftKeys = new Set(edition.changes.changes.flatMap((change) => change.kind === "page" && change.reason === "draft"
        ? [`${change.target.pageId}\u0000${change.target.locale}`] : []));
      const noindexTargets = [...selected].filter((key) => draftKeys.has(key)).flatMap((key) => {
        const page = edition.pages.find((candidate) => `${candidate.page_id}\u0000${candidate.locale}` === key);
        const version = publishedVersion(key);
        if (!page || !version) return [];
        const route = publicationRoute(page, edition.manifest);
        return [{ pageId: page.page_id, locale: page.locale, revision: page.current_revision },
          ...(!route ? [{ pageId: page.page_id, locale: page.locale, revision: version.revision }] : [])];
      });
      for (const [sourceKey, source] of await managedPublicationSources(db, siteId, noindexTargets)) prefetchedSources.set(sourceKey, source);
      for (const key of [...selected].filter((candidate) => draftKeys.has(candidate))) {
        const page = edition.pages.find((candidate) => `${candidate.page_id}\u0000${candidate.locale}` === key);
        const version = publishedVersion(key);
        if (!page || !version) continue;
        const route = publicationRoute(page, edition.manifest);
        const pagePath = page.current_detail_base_path ?? page.path;
        try {
          const currentSource = prefetchedSources.get(publicationSourceKey(page.page_id, page.locale, page.current_revision));
          if (!currentSource) throw new Error("managed publication source is unavailable");
          const currentDocument = await readPageSource(store, currentSource, styles.styles);
          noindexDocuments.set(key, currentDocument);
          if (route && edition.manifest?.robotsPolicy !== "noindex") {
            if ((currentDocument.meta?.noindex === true) !== (route.noindex === true)) noindexChangeKeys.add(key);
          } else if (!route) {
            const publishedSource = prefetchedSources.get(publicationSourceKey(page.page_id, page.locale, version.revision));
            if (!publishedSource) throw new Error("managed publication source is unavailable");
            const publishedDocument = await readPageSource(store, publishedSource, styles.styles);
            if ((currentDocument.meta?.noindex === true) !== (publishedDocument.meta?.noindex === true)) noindexChangeKeys.add(key);
          }
        } catch (error) {
          throw new ManagedPagePublicationError(base.origin + prefix + pagePath, { cause: error });
        }
      }
      // A page route can link to its translated counterpart. Rebuild the counterpart from its
      // published revision when the selected page may change that relationship.
      for (const key of selected) {
        const page = edition.pages.find((candidate) => `${candidate.page_id}\u0000${candidate.locale}` === key);
        if (!page) continue;
        const paths = new Set([page.current_detail_base_path ?? page.path, publishedVersion(key)?.path ?? page.path]);
        selectedPagePaths.push(...[...paths].map((path) => ({ locale: page.locale, path })));
      }
      const hreflangChangeKeys = new Set(edition.changes.changes.flatMap((change) => change.kind === "page"
        && ["new", "path", "visibility"].includes(change.reason)
        ? [`${change.target.pageId}\u0000${change.target.locale}`] : []));
      const selectedIdentities = [...selected].filter((key) => hreflangChangeKeys.has(key) || noindexChangeKeys.has(key)).flatMap((key) => {
        const page = edition.pages.find((candidate) => `${candidate.page_id}\u0000${candidate.locale}` === key);
        if (!page) return [];
        const paths = new Set([page.current_detail_base_path ?? page.path, publishedVersion(key)?.path ?? page.path]);
        return [...paths].map((path) => ({ locale: page.locale, identity: localizedPathIdentity(page.locale, path) }));
      });
      for (const key of selected) {
        const page = edition.pages.find((candidate) => `${candidate.page_id}\u0000${candidate.locale}` === key);
        if (!page) continue;
        const ancestorPaths = new Set([page.current_detail_base_path ?? page.path, publishedVersion(key)?.path ?? page.path]);
        for (const publishedRoute of edition.manifest?.routes ?? []) {
          if (publishedRoute.locale !== page.locale || ![...ancestorPaths].some((ancestor) => publishedRoute.path.startsWith(`${ancestor.replace(/\/$/u, "")}/`))) continue;
          const dependentKey = `${publishedRoute.pageId}\u0000${publishedRoute.locale}`;
          pageKeysToRender.add(dependentKey);
          pageDependencyKeys.add(dependentKey);
        }
      }
      for (const page of edition.pages) {
        const key = `${page.page_id}\u0000${page.locale}`;
        const route = publicationRoute(page, edition.manifest);
        if (selected.has(key) || !route) continue;
        const path = route.sourcePath ?? route.path;
        if (selectedIdentities.some(({ locale, identity }) => locale !== page.locale
          && localizedPathIdentity(page.locale, path) === identity)) {
          pageKeysToRender.add(key);
          pageDependencyKeys.add(key);
        }
      }
      if (cmsChanges?.collections.size) for (const page of edition.pages) {
        const key = `${page.page_id}\u0000${page.locale}`;
        const bindingsJson = publishedBindings.get(key);
        if (selected.has(key) || pageDependencyKeys.has(key) || !bindingsJson) continue;
        try {
          const bindings = parseCmsPageBindings(JSON.parse(bindingsJson), { siteId, pageId: page.page_id, locale: page.locale });
          const releaseId = live.pages.get(key)?.cmsReleaseId;
          const snapshot = cmsByLocale.get(page.locale) ?? (releaseId
            ? cmsById.get(releaseId) ?? await store.snapshot(siteId, releaseId) : undefined);
          if (!snapshot || !bindingUsesCmsChanges(bindings, snapshot, cmsChanges)) continue;
          pageKeysToRender.add(key);
        } catch { throw new Error("managed CMS page dependencies are unavailable"); }
      }
    }
    // 全ページ公開と移行の公開だけが、取込で確定しただけのページをその公開版で描く。
    const renderImportConfirmed = fullRebuild || migrationPages;
    const pagesToPublish = edition.pages.flatMap((page) => {
      const key = editionPageKey(page.page_id, page.locale);
      const selectedForMigration = migrationPages && selected.has(key);
      if (migrationFinalize || migrationPages && !selectedForMigration) return [];
      if (selectiveRebuild && !pageKeysToRender.has(key)) return [];
      const current = !migrationPages && selected.has(key);
      const version = current ? undefined : live.pages.get(key) ?? (renderImportConfirmed ? edition.importConfirmed.get(key) : undefined);
      if (!current && !version) return [];
      return [{ page, current, revision: version?.revision ?? page.current_revision, version }];
    });
    const sources = new Map(prefetchedSources);
    const missingSourceTargets = pagesToPublish.map(({ page, revision }) => ({ pageId: page.page_id, locale: page.locale, revision }))
      .filter((target) => !sources.has(publicationSourceKey(target.pageId, target.locale, target.revision)));
    for (const [sourceKey, source] of await managedPublicationSources(db, siteId, missingSourceTargets)) sources.set(sourceKey, source);
    for (const { page, current, revision, version } of pagesToPublish) {
      const source = sources.get(publicationSourceKey(page.page_id, page.locale, revision));
      if (!source) throw new Error("managed publication source is unavailable");
      const pagePath = version?.path ?? page.path;
      let path = pagePath;
      // 取込で確定した公開版は公開記録がまだない。最初に生成するときに記録し、以後の CMS 公開の対象にする。
      const unrecorded = !current && page.published_publication_id === null;
      try {
        const bindingsJson = source.bindings_json;
        const target = { siteId, pageId: page.page_id, locale: page.locale };
        const bindings = bindingsJson ? parseCmsPageBindings(JSON.parse(bindingsJson), target) : null;
        const cmsBound = !!bindings && page.locale === cmsNext?.snapshot.locale;
        let cms: CmsReleaseSnapshot | undefined;
        if (cmsBound) cms = cmsNext!.snapshot;
        else if (bindings) {
          const releaseId = version?.cmsReleaseId;
          if (current) cms = cmsByLocale.get(page.locale);
          else if (releaseId) cms = cmsById.get(releaseId) ?? await store.snapshot(siteId, releaseId);
        }
        if (bindings && (!cms || cms.locale !== page.locale)) throw new Error("missing CMS release");
        if (cms) cmsById.set(cms.releaseId, cms);
        // 項目の URL は詳細の親パス基準。ページ自身のパスは公開しない。
        if (bindings?.detail) path = cmsDetailBasePath(bindings.detail, pagePath);
        targets.push({ ...target, path, title: page.title, public: current ? page.visibility === "public" : true, sourceRevision: revision,
          ...(bindings ? { bindings } : {}), ...(cms ? { cmsSnapshot: cms } : {}),
          readDocument: async () => {
            if (page === requestedPage && requestedDocument) return requestedDocument;
            const noindexDocument = noindexDocuments.get(`${page.page_id}\u0000${page.locale}`);
            if (noindexDocument) {
              if (page === requestedPage) { requestedDocument = noindexDocument; requestedBindings = bindings; }
              return noindexDocument;
            }
            const document = await readPageSource(store, source, styles.styles);
            if (page === requestedPage) { requestedDocument = document; requestedBindings = bindings; }
            return document;
          } });
        // 公開中のまま新しい CMS release で作り直したページは、D1 の公開記録と同じ版のときだけ、その release の公開記録を足す。
        if (!current && !unrecorded && !(cmsBound && revision === page.published_revision)) continue;
        const row: ManagedPageRow = { ...source, project_id: page.project_id, site_id: page.site_id, slug: page.slug,
          public_domain: page.public_domain, cms_locale: page.cms_locale, title: page.title, path: pagePath, visibility: page.visibility,
          current_version: page.current_version, page_catalog_version: page.page_catalog_version, current_revision: page.current_revision,
          published_revision: page.published_revision, bindings_json: bindingsJson };
        writes.push({ row, expectedVersion: page.current_version, sourceRevision: source.revision, revision: source.revision,
          action: "publish", auditAction: "page.published", publicationId: crypto.randomUUID(),
          cmsReleaseId: cms?.releaseId ?? null, cmsSchemaRevision: cms?.schema.schemaRevision ?? null,
          publishedPath: path, artifactKey: null, artifactDigest: null, contentSecurityPolicy: null,
          updateCurrent: current, ...(current ? { currentVersion: opaqueVersion() } : {}) });
      } catch (error) { throw new ManagedPagePublicationError(base.origin + prefix + path, { cause: error }); }
    }
    const policyMode = publishShared ? "current" : "published";
    const policy = readManagedPublicPolicy(policyMode === "published" && live.publicPolicy
      ? live.publicPolicy : JSON.parse(edition.policyJson), base.origin);
    const includeCmsRoute = selectiveRebuild ? (route: { readonly kind?: string; readonly locale: string; readonly collectionId?: string; readonly itemId?: string; readonly path?: string }) =>
      !!cmsChanges?.collections.size && cmsStaticRouteAffected(route, cmsChanges!)
      || !!route.path && selectedPagePaths.some(({ locale, path }) => locale === route.locale
        && route.path!.startsWith(`${path.replace(/\/$/u, "")}/`)) : undefined;
    const cms = migrationPages ? { renderRoutes: async function* () {}, pages: [], routeKeys: [], redirects: [], staticPaths: new Set<string>() }
      : await prepareManagedCmsStaticRoutes({
        snapshots: cmsSnapshots, previousRoutes: edition.manifest?.routes ?? [],
        ...(cmsNext ? { updatedLocale: cmsNext.snapshot.locale } : {}), origin: base.origin, prefix, siteName: edition.siteName, policy,
        ...(includeCmsRoute ? { includeRoute: includeCmsRoute } : {}), detailRoutes: managedCmsDetailRoutes(targets),
        studioAssetsForUrls: (urls) => store.studioAssetsForUrls(siteId, urls) });
    const previousCmsRoutes = selectiveRebuild && cmsChanges?.collections.size
      ? await prepareManagedCmsStaticRoutes({ snapshots: previousCmsSnapshots, previousRoutes: edition.manifest?.routes ?? [],
        origin: base.origin, prefix, siteName: edition.siteName, policy,
        ...(includeCmsRoute ? { includeRoute: includeCmsRoute } : {}) }) : null;
    const redirectRows = await db.prepare(`SELECT locale, from_path AS fromPath, to_path AS toPath
      FROM managed_site_redirects WHERE site_id = ?1 ORDER BY from_path`).bind(siteId).all<ManagedSiteRedirect>();
    if (!redirectRows.success) throw new Error("managed redirect lookup failed");
    const previousCmsRedirectSources = new Set(previousCmsSnapshots.flatMap((snapshot) => snapshot.redirects.map(({ from }) => from)));
    const redirectSources = migrationPages ? edition.manifest?.redirects ?? redirectRows.results ?? [] : publishShared || !edition.manifest ? redirectRows.results ?? []
      : live.redirects.filter(({ fromPath }) => !cmsNext || !previousCmsRedirectSources.has(fromPath));
    const pageReplacementKeys = selectiveRebuild ? targets.map(({ pageId, locale }) => ({ pageId, locale })) : [];
    const cmsReplacementKeys = selectiveRebuild ? [...(previousCmsRoutes?.routeKeys ?? []), ...cms.routeKeys] : [];
    prepared = await prepareManagedPagePublicationBatch({ store, siteId, targets,
      replacePages: migrationPages ? [...selected].map((key) => { const [pageId, locale] = key.split("\u0000"); return { pageId: pageId!, locale: locale! }; })
        : migrationFinalize ? cms.routeKeys : selectiveRebuild ? [...pageReplacementKeys, ...cmsReplacementKeys] : [],
      replaceAll: fullRebuild && !migrationPages && !migrationFinalize,
      current: publicationCurrent(edition), publicationId: crypto.randomUUID(), publicUrl: new URL(base.url), publicPrefix: prefix,
      policyMode, siteStyles: styles.styles, siteStylesVersion: styles.version, publishSiteStyles: publishStyles,
      // 移行のページ反映は CMS の release を読み込まないので、公開中の版の release を引き継ぐ。
      cmsReleases: migrationPages ? Object.fromEntries(live.cmsReleases) : cmsReleaseIds(cmsSnapshots),
      additionalRoutes: cms.renderRoutes, additionalPages: cms.pages, redirects: publicReleaseRedirects(redirectSources, cmsSnapshots, cms) });
    if (cmsNext) {
      const { snapshot } = cmsNext;
      await store.put(routeTableKey(siteId, snapshot.locale, snapshot.routeTable.revision), snapshot.routeTable);
      await store.put(snapshotKey(siteId, snapshot.releaseId), snapshot);
    }
  } catch (error) {
    return { status: "failed", failedUrl: error instanceof ManagedPagePublicationError ? error.url : baseUrl,
      message: managedPagePublicationFailureMessage(error) };
  }

  const writtenPages = writes.map((write) => {
    const artifact = [...prepared.artifacts.values()].find(({ pageId, locale }) => pageId === write.row.page_id && locale === write.row.locale);
    return { ...write, artifactKey: artifact?.artifactKey ?? null, artifactDigest: artifact?.artifactDigest ?? null,
      contentSecurityPolicy: artifact?.contentSecurityPolicy ?? null };
  });
  if (!await commitManagedPagePublicationBatch({ store, actor, siteId, projectId, catalogVersion: edition.catalogVersion,
    ...(cmsNext ? { cms: cmsNext } : {}), prepared, writes: writtenPages })) return { status: "conflict" };

  const urls = prepared.changedPaths.map((path) => base.origin + prefix + path);
  const warnings = boundedManagedSeoWarnings([...prepared.warnings, ...publishedMetadataWarnings(prepared.routes, prepared.changedPaths, prepared.redirectedPaths)]);
  const output = { status: "released" as const, urls, elapsedMs: Date.now() - startedAt, warnings };
  if (!requestedPage || !requestedDocument) return output;
  const row = await pageRow(db, projectId, siteId, requestedPage.page_id, requestedPage.locale);
  if (!row) return output;
  return { ...output, pageSnapshot: { document: requestedDocument, version: row.current_version, hasSavedDraft: true, releases: await releases(db, row),
    ...(requestedBindings || row.locale === row.cms_locale ? { cmsBindings: requestedBindings } : {}) }, pageUrl: base.origin + prefix + requestedPage.path };
}

/** CMS の公開の結果。保存先の障害は例外で返す。 */
export type CmsReleasePublication =
  | { readonly status: "published"; readonly urls: readonly string[] }
  /** 公開版・CMS の state・確認トークン・権限のどれかが、読んだときから変わった。何も変えていない。 */
  | { readonly status: "conflict" }
  | { readonly status: "quota_exceeded" }
  /** 入力を直せば公開できる失敗（CMS の検証・結び付けの値・URL の衝突）。何も変えていない。 */
  | { readonly status: "invalid"; readonly problem: CmsPublicationProblem };
export type CmsPublicationProblem = { readonly code: "binding" | "route" | "value"; readonly message: string; readonly url: string };

/** 入力を直せば公開できる失敗。ここに無い失敗（保存先の障害など）は 503 にする。 */
const CMS_PUBLICATION_INPUT_FAILURES: Readonly<Record<string, CmsPublicationProblem["code"]>> = {
  "duplicate published route path": "route",
  "published route is already owned by another page": "route",
  "missing CMS release": "binding",
  "managed page source missing": "value",
  "managed page source digest mismatch": "value",
  "managed page source scope mismatch": "value",
  "managed publication target scope mismatch": "value",
  "managed public policy unreadable": "value"
};
const CMS_ROUTE_COLLISION = "公開する URL が、ほかのページか CMS 項目の URL と重なっています。項目のスラッグかページのパスを変えてから公開してください。";

function cmsPublicationProblem(error: unknown, fallbackUrl: string): CmsPublicationProblem | null {
  const url = error instanceof ManagedPagePublicationError ? error.url : fallbackUrl;
  let current = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth++, current = current.cause) {
    const code = current instanceof DocumentValidationError ? "binding" : CMS_PUBLICATION_INPUT_FAILURES[current.message];
    if (code) return { code, url, message: code === "route" ? CMS_ROUTE_COLLISION : managedPagePublicationFailureMessage(error) };
  }
  return null;
}

/** CMS の公開で作り直すページの D1 の行。題名と、公開記録を書くときの CAS に使う。 */
type ManagedCmsBoundPage = {
  readonly page_id: string; readonly locale: string; readonly title: string; readonly current_version: string;
  readonly published_revision: number | null; readonly published_publication_id: string | null;
};

/**
 * CMS の release を、その要求の中で公開する（#528）。GUI・CLI・訳の公開と予約の配信が、すべてこれを通る。
 * 今の公開版に新しい release を入れた公開物を、ページの公開と同じ準備で作り、公開版の切替と、CMS の state・release の記録・
 * 項目の公開記録・受領記録・監査を1つの batch で確定する。release と URL 表は、呼び出し元が先に保存する。
 * `expectedEdition` を渡すと、その公開版を基に計画した release だけを公開する。
 */
export async function publishCmsRelease(store: CmsStore, site: Site, next: CmsReleaseSnapshot, records: CmsReleaseRecords,
  options: { readonly expectedEdition?: string } = {}): Promise<CmsReleasePublication> {
  const cmsCommit = store.releaseCommit(site, next, records);
  if (!cmsCommit) return { status: "quota_exceeded" };
  const { db } = store, siteId = site.siteId, actor: ManagedActor = {
    subject: site.actor.id, email: "", cli: site.actor.cli,
    ...(site.actor.clientId ? { cliClientId: site.actor.clientId } : {})
  };
  const state = await publicationSiteState(db, siteId, site.projectId);
  if (!state || options.expectedEdition !== undefined && state.version !== options.expectedEdition) return { status: "conflict" };
  const published = await readPublishedEdition(store, siteId, { version: state.version, manifestKey: state.manifest_key });
  const manifest = published.manifest;
  const pageResult = await db.prepare(`SELECT mp.page_id, mp.locale, mp.title, mp.current_version, mp.published_revision, mp.published_publication_id
    FROM managed_pages AS mp JOIN sites AS s ON s.id = mp.site_id
    WHERE mp.site_id = ?1 AND s.project_id = ?2 ORDER BY mp.path, mp.locale LIMIT 500`).bind(siteId, site.projectId).all<ManagedCmsBoundPage>();
  if (!pageResult.success || !pageResult.results) throw new Error("managed published page lookup failed");

  // CMS の公開は、今の公開版の基点に出す。
  const base = await resolvePublicationBase(db, siteId, { mode: { kind: "live", published }, publicOrigin: store.publicOrigin ?? null });
  if (!base) throw new Error("managed public origin unavailable");
  const prefix = base.prefix;
  const styleSnapshot = await readManagedSiteStyles(store, siteId);
  const { styles, version: siteStylesVersion } = await siteStylesForPublication(store, siteId, styleSnapshot.published, published.siteStylesVersion);
  const previousSnapshots = await publishedCmsSnapshots(store, siteId, published);
  const snapshots = [...previousSnapshots.filter(({ locale }) => locale !== next.locale), next];
  const snapshotsById = new Map(snapshots.map((snapshot) => [snapshot.releaseId, snapshot]));
  const cmsChanges = managedCmsChanges(previousSnapshots.find(({ locale }) => locale === next.locale), next);
  const targets: ManagedPagePublicationTarget[] = [], updatedBindings: ManagedPagePublicationTarget[] = [];
  const rows = new Map<string, ManagedCmsBoundPage>();
  const rowsByKey = new Map(pageResult.results.map((row) => [editionPageKey(row.page_id, row.locale), row]));
  // 作り直すのは公開中の版のページだけ。取込で確定しただけのページは、次の全ページ公開まで描かない。
  const livePages = [...published.pages.values()].filter((page) => rowsByKey.has(editionPageKey(page.pageId, page.locale)));
  const sources = await managedPublicationSources(db, siteId, livePages.map(({ pageId, locale, revision }) => ({ pageId, locale, revision })));
  let prepared: Awaited<ReturnType<typeof prepareManagedPagePublicationBatch>>;
  try {
    for (const publishedPage of livePages) {
      const key = editionPageKey(publishedPage.pageId, publishedPage.locale), page = rowsByKey.get(key)!;
      const path = publishedPage.path;
      try {
        const source = sources.get(publicationSourceKey(page.page_id, page.locale, publishedPage.revision));
        if (!source) throw new Error("historical published page is unavailable");
        const identity = { siteId, pageId: page.page_id, locale: page.locale };
        const bindings = source.bindings_json ? parseCmsPageBindings(JSON.parse(source.bindings_json), identity) : null;
        if (!bindings) continue;
        const releaseId = publishedPage.cmsReleaseId;
        const oldCms = !releaseId ? undefined : snapshotsById.get(releaseId) ?? await store.snapshot(siteId, releaseId);
        const cms = page.locale === next.locale && bindingUsesCmsChanges(bindings, next, cmsChanges) ? next : oldCms;
        if (!cms) throw new Error("missing CMS release");
        snapshotsById.set(cms.releaseId, cms);
        const bindingUpdated = cms === next;
        if (!bindingUsesCmsChanges(bindings, cms, cmsChanges)) continue;
        const target = { ...identity, path: bindings?.detail ? cmsDetailBasePath(bindings.detail, path) : path, title: page.title,
          sourceRevision: publishedPage.revision, public: true,
          bindings, cmsSnapshot: cms,
          readDocument: () => readPageSource(store, source, styles) };
        targets.push(target);
        // D1 の公開記録が公開中の版と同じページだけ、新しい release の公開記録を足す。
        if (bindingUpdated && page.published_publication_id !== null && target.sourceRevision === page.published_revision) {
          updatedBindings.push(target);
          rows.set(key, page);
        }
      } catch (error) { throw new ManagedPagePublicationError(base.origin + prefix + path, { cause: error }); }
    }

    const policy = readManagedPublicPolicy(published.publicPolicy ?? JSON.parse(state.public_policy_json), base.origin);
    const includeCmsRoute = (routeCandidate: { readonly kind?: string; readonly collectionId?: string }) =>
      cmsStaticRouteAffected(routeCandidate, cmsChanges);
    const cms = await prepareManagedCmsStaticRoutes({ snapshots, previousRoutes: manifest?.routes ?? [], updatedLocale: next.locale,
      origin: base.origin, prefix, siteName: state.site_name, policy, includeRoute: includeCmsRoute, detailRoutes: managedCmsDetailRoutes(targets),
      studioAssetsForUrls: (urls) => store.studioAssetsForUrls(siteId, urls) });
    const previousCmsRoutes = await prepareManagedCmsStaticRoutes({ snapshots: previousSnapshots, previousRoutes: manifest?.routes ?? [],
      origin: base.origin, prefix, siteName: state.site_name, policy, includeRoute: includeCmsRoute });
    const cmsRedirectSources = new Set(previousSnapshots.flatMap((snapshot) => snapshot.redirects.map(({ from }) => from)));
    const pageRedirects = published.redirects.filter(({ fromPath }) => !cmsRedirectSources.has(fromPath));
    const replacePages = [...targets.map(({ pageId, locale }) => ({ pageId, locale })),
      ...previousCmsRoutes.routeKeys, ...cms.routeKeys];
    prepared = await prepareManagedPagePublicationBatch({ store, siteId, targets, replacePages,
      current: { published, siteName: state.site_name, policyJson: state.public_policy_json, policyVersion: state.public_policy_version,
        domainVersion: state.public_domain_version, styleDraftVersion: styleSnapshot.draft.version, stylePublishedVersion: styleSnapshot.published.version },
      publicationId: crypto.randomUUID(), publicUrl: new URL(base.url), publicPrefix: prefix, cmsReleases: cmsReleaseIds(snapshots),
      additionalRoutes: cms.renderRoutes, additionalPages: cms.pages, policyMode: "published", siteStyles: styles, siteStylesVersion,
      redirects: publicReleaseRedirects(pageRedirects, snapshots, cms) });
  } catch (error) {
    const problem = cmsPublicationProblem(error, base.url);
    if (problem) return { status: "invalid", problem };
    throw error;
  }
  const entries = updatedBindings.map((target) => {
    const row = rows.get(`${target.pageId}\u0000${target.locale}`)!;
    const artifact = [...prepared.artifacts.values()].find((candidate) => candidate.pageId === target.pageId && candidate.locale === target.locale);
    return { auditId: crypto.randomUUID(), pageId: target.pageId, locale: target.locale, expectedVersion: row.current_version,
      sourceRevision: target.sourceRevision, revision: target.sourceRevision, publicationId: crypto.randomUUID(), cmsReleaseId: next.releaseId,
      cmsSchemaRevision: next.schema.schemaRevision, publishedPath: target.path, artifactKey: artifact?.artifactKey ?? null,
      artifactDigest: artifact?.artifactDigest ?? null, contentSecurityPolicy: artifact?.contentSecurityPolicy ?? null,
      manifestKey: prepared.manifestKey, publishedPublicationId: row.published_publication_id, publishedRevision: row.published_revision };
  });
  const payload = JSON.stringify(entries), expectedCount = entries.length;
  const siteVersions = publicationGates.siteVersions(siteId, { catalog: state.page_catalog_version,
    policy: prepared.expectedPolicyVersion, domain: prepared.expectedDomainVersion });
  // 公開記録を足すページは、読んだときの版と公開記録のまま。監査の文だけがこの条件を確かめる。
  const pagesGate: PublicationSql = (bind) => `${bind(expectedCount)} = (SELECT count(*) FROM json_each(${bind(payload)}) AS expected
    JOIN managed_pages AS page ON page.site_id = ${bind(siteId)} AND page.page_id = json_extract(expected.value, '$.pageId')
      AND page.locale = json_extract(expected.value, '$.locale')
    WHERE page.current_version = json_extract(expected.value, '$.expectedVersion')
      AND page.published_revision = json_extract(expected.value, '$.publishedRevision')
      AND page.published_publication_id = json_extract(expected.value, '$.publishedPublicationId')
      AND EXISTS (SELECT 1 FROM managed_page_versions AS version WHERE version.site_id = page.site_id
        AND version.page_id = page.page_id AND version.locale = page.locale AND version.revision = json_extract(expected.value, '$.sourceRevision')))`;
  const auditedEntries = (bind: (value: unknown) => string) =>
    `FROM json_each(${bind(payload)}) AS entry JOIN managed_site_audit AS audit ON audit.id = json_extract(entry.value, '$.auditId')`;
  const commit = publicationCommitStatements(db, {
    siteId, projectId: site.projectId, actor, expected: { version: state.version, manifestKey: state.manifest_key },
    next: { version: prepared.manifestVersion, manifestKey: prepared.manifestKey }, changedPaths: prepared.changedPaths,
    audits: entries.map(({ auditId, pageId }) => ({ id: auditId, pageId, action: "page.published" })),
    gates: [pagesGate, siteVersions, ...cmsCommit.gates],
    before: entries.length ? [
      (bind, admitted) => `INSERT INTO managed_page_publications (id, site_id, page_id, locale, source_revision, action, published_by_subject,
          cms_release_id, cms_schema_revision, published_path, path, artifact_key, artifact_digest, manifest_key, content_type, content_security_policy)
        SELECT json_extract(entry.value, '$.publicationId'), ${bind(siteId)}, json_extract(entry.value, '$.pageId'), json_extract(entry.value, '$.locale'),
          json_extract(entry.value, '$.revision'), 'publish', ${bind(actor.subject)}, json_extract(entry.value, '$.cmsReleaseId'),
          json_extract(entry.value, '$.cmsSchemaRevision'), json_extract(entry.value, '$.publishedPath'), json_extract(entry.value, '$.publishedPath'),
          json_extract(entry.value, '$.artifactKey'), json_extract(entry.value, '$.artifactDigest'), json_extract(entry.value, '$.manifestKey'),
          CASE WHEN json_extract(entry.value, '$.artifactKey') IS NULL THEN NULL ELSE 'text/html; charset=utf-8' END,
          json_extract(entry.value, '$.contentSecurityPolicy')
        ${auditedEntries(bind)} WHERE ${admitted}`,
      (bind, admitted) => `UPDATE managed_pages AS page SET published_revision = json_extract(entry.value, '$.revision'),
          published_publication_id = json_extract(entry.value, '$.publicationId'), updated_at = unixepoch()
        ${auditedEntries(bind)}
        WHERE page.site_id = ${bind(siteId)} AND page.page_id = json_extract(entry.value, '$.pageId')
          AND page.locale = json_extract(entry.value, '$.locale') AND ${admitted}`
    ] : [],
    committed: [siteVersions],
    after: cmsCommit.after
  });
  // release と URL 表は、公開物の準備と検証が通ってから保存する。公開できない入力（422）を繰り返しても、容量に数えない object を残さない。
  await store.put(routeTableKey(siteId, next.locale, next.routeTable.revision), next.routeTable);
  await store.put(snapshotKey(siteId, next.releaseId), next);
  const { committed, results } = await commitPublication(store, commit);
  // pointer と CMS の state は、同じ条件でそろって切り替わる。pointer が動かなければ、何も変えていない。
  if (!committed || !changed(results[commit.after])) return { status: "conflict" };
  return { status: "published", urls: prepared.changedPaths.map((path) => base.origin + prefix + path) };
}

const CMS_RELEASE_REQUIRED = "このページの言語の CMS がまだ公開されていません。先に CMS を公開してください。";
const CMS_ROUTES_UNAVAILABLE = "CMS の URL の一覧を読めませんでした。時間をおいて、もう一度公開してください。";
/** 公開を止めた理由を、スタッフが自分で直せる文で返す。 */
function rejected(error: string, message: string, status: 409 | 422 = 422): Response { return json({ error, message }, status); }
function reservedPathOwner(reservation: CmsRouteReservation): string {
  if (reservation.kind === "fixed-page") return "公開中のページ";
  if (reservation.kind === "template") return "別の詳細テンプレートの URL";
  if (reservation.kind === "cms-item" || reservation.kind === "redirect") return "CMS の URL";
  return reservation.reservationId.startsWith("cms_locale_route_") ? "別の言語の CMS の URL" : "ほかのページか、転送一覧の転送元";
}

async function publishPageOnce(store: CmsStore, actor: ManagedActor, row: ManagedPageRow, origin: string, input: EditorPublishPageInput) {
  if (input.expectedVersion !== row.current_version) return json({ error: "version_conflict" }, 409);
  if (input.action === "publish") {
    if (row.bindings_json) {
      const site = await cmsSite(store, actor, row, true);
      // 結び付けは、このページを描く公開中の版の CMS release で確かめる。
      const released = site ? await publishedCmsSnapshotForLocale(store, row.site_id, row.locale, await readPublishedEdition(store, row.site_id)) : undefined;
      if (!site || !released || released.locale !== row.locale) return rejected("cms_release_required", CMS_RELEASE_REQUIRED, 409);
      let routes;
      try { routes = await store.routeTable(site, "cms.read"); }
      catch { return rejected("cms_route_table_unavailable", CMS_ROUTES_UNAVAILABLE, 409); }
      let document: PageDocument, bindings: CmsPageBindingsDocument;
      try {
        const siteStyles = await readManagedPublishedSiteStyles(store, row.site_id);
        document = await readPageSource(store, row, siteStyles);
        bindings = pageBindings(JSON.parse(row.bindings_json), document, row.path)!;
      } catch { return rejected("invalid_cms_bindings", "CMS の結び付けを読めませんでした。結び付けを設定し直してください。"); }
      if (!bindings) return rejected("invalid_cms_bindings", "CMS の結び付けを読めませんでした。結び付けを設定し直してください。");
      const problems = cmsPageBindingProblems(document, bindings, released.schema);
      if (problems.length) return json({ error: "invalid_cms_bindings", problems,
        message: `CMS の結び付けが CMS の定義と合いません: ${problems.slice(0, 3).map(({ message }) => message).join(" / ")}`.slice(0, 400) }, 422);
      let invalidDetail: string | undefined;
      try {
        if (bindings.detail) {
          const detail = bindings.detail, slugs = new Set<string>(), basePath = cmsDetailBasePath(detail, row.path);
          for (const item of released.items.filter((entry) => matchesCmsPageDetailItem(detail, entry))) {
            const slug = item.values[detail.slugFieldId];
            if (typeof slug !== "string" || !CMS_DETAIL_SLUG.test(slug) || validatePagePath(`${basePath}/${slug.toLowerCase()}`) !== null) {
              invalidDetail = typeof slug === "string" && slug
                ? `スラッグ「${slug.slice(0, 80)}」は URL に使えません。英数字と、間に挟む - または _ だけにしてください。`
                : `スラッグが空の項目があります（項目 ${item.itemId}）。`;
              break;
            }
            if (slugs.has(slug)) { invalidDetail = `スラッグ「${slug}」が複数の項目で使われています。`; break; }
            const detailPath = `${basePath}/${slug}`;
            const reservation = routes.reservations.find((entry) => entry.kind === "template"
              ? matchesTemplatePath(entry.path, detailPath) : entry.path === detailPath);
            if (reservation) {
              invalidDetail = `詳細ページの URL ${detailPath} が、${reservedPathOwner(reservation)}と重なっています。`
                + "転送一覧・ページの URL・詳細テンプレートの対象の絞り込みのどれかを見直してください。";
              break;
            }
            slugs.add(slug);
          }
        }
      } catch { invalidDetail = "詳細ページの URL を作れませんでした。詳細テンプレートの結び付けを確かめてください。"; }
      if (invalidDetail) return rejected("invalid_cms_binding_values", invalidDetail.slice(0, 400));
    }
    const result = await publishManagedPages(store, actor, row.project_id, row.site_id, origin,
      { expectedVersion: input.expectedVersion, scope: "changed" },
      { target: { siteId: row.site_id, pageId: row.page_id, locale: row.locale }, expectedVersion: input.expectedVersion });
    if (result.status === "conflict") return json({ error: "version_conflict" }, 409);
    if (result.status === "failed") return json({ error: "publication_artifact_generation_failed", failedUrl: result.failedUrl, message: result.message }, 503);
    const page = result.pageSnapshot as { document: PageDocument; version: string; releases: readonly { revision: number; label: string }[]; cmsBindings?: CmsPageBindingsDocument | null } | undefined;
    if (!page) return json({ error: "publication_snapshot_unavailable" }, 503);
    return { status: "released" as const, url: result.pageUrl ?? managedPageUrl(origin, row.slug, row.path, row.public_domain), warnings: result.warnings, urls: result.urls, elapsedMs: result.elapsedMs,
      snapshot: { document: page.document, version: page.version, hasSavedDraft: true, releases: page.releases, ...(page.cmsBindings === undefined ? {} : { cmsBindings: page.cmsBindings }) } };
  }
  const { db } = store;
  const startedAt = Date.now();
  const sourceRevision = input.revision!;
  const published = await db.prepare(`SELECT cms_release_id, cms_schema_revision FROM managed_page_publications
      WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND source_revision = ?4 ORDER BY rowid DESC LIMIT 1`)
    .bind(row.site_id, row.page_id, row.locale, sourceRevision).first<{ cms_release_id: string | null; cms_schema_revision: string | null }>();
  if (!published) return rejected("revision_not_published", "この版は公開されたことがないため、公開先へ戻せません。", 409);
  const { cms_release_id: cmsReleaseId, cms_schema_revision: cmsSchemaRevision } = published;
  let cmsGeneration: string | null = null;
  if (cmsReleaseId) {
    const site = await cmsSite(store, actor, row);
    if (!site) return rejected("cms_release_required", CMS_RELEASE_REQUIRED, 409);
    try { await store.routeTable(site, "cms.read"); }
    catch { return rejected("cms_route_table_unavailable", CMS_ROUTES_UNAVAILABLE, 409); }
    cmsGeneration = site.generation;
  }
  const publicationId = crypto.randomUUID(), auditId = crypto.randomUUID(), version = opaqueVersion();
  const revision = row.current_revision + 1;
  const source = sourceRevision === row.current_revision ? row
    : await db.prepare(`SELECT site_id, page_id, locale, revision, document_json, document_key, document_digest, bindings_json, source_revision
        FROM managed_page_versions WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND revision = ?4`)
      .bind(row.site_id, row.page_id, row.locale, sourceRevision).first<PageSourceRow & { bindings_json: string | null; source_revision: number | null }>();
  if (!source) return json({ error: "version_conflict" }, 409);
  const fallbackUrl = managedPageUrl(origin, row.slug, row.path, row.public_domain);
  let preparedPublication: Awaited<ReturnType<typeof prepareManagedPublishedPageMutation>>;
  let document: PageDocument, bindings: CmsPageBindingsDocument | null;
  try {
    const edition = await managedPublicationSnapshot(store, actor, row.project_id, row.site_id);
    if (!edition || edition.catalogVersion !== row.page_catalog_version) return json({ error: "version_conflict" }, 409);
    const { styles: siteStyles } = await siteStylesForPublication(store, row.site_id, edition.styles.published, edition.publishedStyleVersion);
    document = parsePageDocument({ ...(await readPageSource(store, source, siteStyles)), revision }, managedBlockContracts, { siteStyles });
    bindings = source.bindings_json === null ? null : parseCmsPageBindings(JSON.parse(source.bindings_json), document);
    const cmsSnapshot = bindings && cmsReleaseId ? await store.snapshot(row.site_id, cmsReleaseId) : null;
    if (bindings && (!cmsSnapshot || cmsSnapshot.locale !== row.locale)) return rejected("cms_release_required", CMS_RELEASE_REQUIRED, 409);
    preparedPublication = await prepareManagedPublishedPageMutation(store, edition, row.site_id, origin, publicationId,
      { siteId: row.site_id, pageId: row.page_id, locale: row.locale, path: row.path, title: row.title, sourceRevision: revision,
        public: row.visibility === "public", ...(bindings ? { bindings } : {}), ...(cmsSnapshot ? { cmsSnapshot } : {}),
        readDocument: async () => document });
  } catch (error) {
    return json({ error: "publication_artifact_generation_failed", failedUrl: error instanceof ManagedPagePublicationError ? error.url : fallbackUrl,
      message: managedPagePublicationFailureMessage(error) }, 503);
  }
  const preparedArtifact = [...preparedPublication.artifacts.values()].find(({ pageId, locale }) => pageId === row.page_id && locale === row.locale);
  const restoredSource = await storePageSource(store.bucket, document, version);
  if (!restoredSource) return json({ error: "page_storage_unavailable" }, 503);
  // 監査の行が公開の全体を受け付ける。以後の文は、監査が書けたときだけ効く。
  const commit = publicationCommitStatements(db, { siteId: row.site_id, projectId: row.project_id, actor,
    expected: { version: preparedPublication.expectedVersion, manifestKey: preparedPublication.expectedManifestKey },
    next: { version: preparedPublication.manifestVersion, manifestKey: preparedPublication.manifestKey },
    changedPaths: preparedPublication.changedPaths,
    audits: [{ id: auditId, pageId: row.page_id, action: "page.restored" }],
    gates: [
      (bind) => `EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ${bind(row.site_id)} AND page_id = ${bind(row.page_id)}
        AND locale = ${bind(row.locale)} AND current_version = ${bind(input.expectedVersion)})`,
      publicationGates.siteVersions(row.site_id, { catalog: row.page_catalog_version,
        policy: preparedPublication.expectedPolicyVersion, domain: preparedPublication.expectedDomainVersion }),
      publicationGates.project(row.site_id, row.project_id),
      (bind) => pagePublishAccess(bind(row.site_id), bind(row.project_id), bind(actor.subject), bind(actor.cliClientId ?? null)),
      ...(cmsGeneration ? [publicationGates.cmsGeneration(row.site_id, cmsGeneration)] : []),
      ...(cmsReleaseId ? [(bind: (value: unknown) => string) => `EXISTS (SELECT 1 FROM managed_cms_releases
        WHERE site_id = ${bind(row.site_id)} AND release_id = ${bind(cmsReleaseId)})`] : []),
      (bind) => `EXISTS (SELECT 1 FROM managed_page_versions WHERE site_id = ${bind(row.site_id)} AND page_id = ${bind(row.page_id)}
        AND locale = ${bind(row.locale)} AND revision = ${bind(sourceRevision)})`
    ],
    before: [
      (bind, admitted) => `INSERT INTO managed_page_versions (site_id, page_id, locale, revision, document_json,
          kind, created_by_subject, bindings_json, document_key, document_digest, link_index_json, source_revision)
        SELECT ${bind(row.site_id)}, ${bind(row.page_id)}, ${bind(row.locale)}, ${bind(revision)}, '{}', 'restore', ${bind(actor.subject)},
          ${bind(source.bindings_json)}, ${bind(restoredSource.key)}, ${bind(restoredSource.digest)}, ${bind(restoredSource.linkIndex)},
          ${bind(source.source_revision)} WHERE ${admitted}`,
      (bind, admitted) => `INSERT INTO managed_page_publications (id, site_id, page_id, locale, source_revision, action, published_by_subject,
          cms_release_id, cms_schema_revision, published_path, path, artifact_key, artifact_digest, manifest_key, content_type, content_security_policy)
        SELECT ${bind(publicationId)}, ${bind(row.site_id)}, ${bind(row.page_id)}, ${bind(row.locale)}, ${bind(revision)}, 'rollback',
          ${bind(actor.subject)}, ${bind(cmsReleaseId)}, ${bind(cmsSchemaRevision)}, ${bind(row.path)}, ${bind(row.path)},
          ${bind(preparedArtifact?.artifactKey ?? null)}, ${bind(preparedArtifact?.artifactDigest ?? null)}, ${bind(preparedPublication.manifestKey)},
          ${bind(preparedArtifact ? "text/html; charset=utf-8" : null)}, ${bind(preparedArtifact?.contentSecurityPolicy ?? null)} WHERE ${admitted}`,
      (bind, admitted) => `UPDATE managed_pages
        SET published_revision = ${bind(revision)}, published_publication_id = ${bind(publicationId)}, current_revision = ${bind(revision)},
          current_version = ${bind(version)}, updated_at = unixepoch()
        WHERE site_id = ${bind(row.site_id)} AND page_id = ${bind(row.page_id)} AND locale = ${bind(row.locale)} AND ${admitted}`,
      (bind, admitted) => `UPDATE managed_sites SET page_catalog_version = ${bind(`catalog.${version}`)}
        WHERE site_id = ${bind(row.site_id)} AND ${admitted}`
    ],
    after: [discardSupersededDraft(db, row, version)]
  });
  const { committed, results } = await commitPublication(store, commit);
  if (!committed || !changed(results[commit.audit!])) return json({ error: "version_conflict" }, 409);
  const warnings = boundedManagedSeoWarnings([...preparedPublication.warnings, ...publishedMetadataWarnings(preparedPublication.routes, preparedPublication.changedPaths, preparedPublication.redirectedPaths)]);
  return { status: "released" as const, snapshot: { document, version, hasSavedDraft: true, releases: await releases(db, row),
    ...(bindings || row.locale === row.cms_locale ? { cmsBindings: bindings } : {}) }, url: preparedPublication.url,
    urls: preparedPublication.urls, elapsedMs: Date.now() - startedAt, warnings };
}

type ManagedPageChange = Exclude<EditorPageChange, { action: "duplicate" }>;

async function changePageOnce(store: CmsStore, actor: ManagedActor, projectId: string, siteId: string,
  publicOrigin: string | null, expectedVersion: string, change: ManagedPageChange) {
  const { db } = store;
  const catalog = await pageCatalog(db, siteId);
  const previous = change.action === "create" ? undefined : catalog.pages.find((page) =>
    page.siteId === change.target.siteId && page.pageId === change.target.pageId && page.locale === change.target.locale);
  if ((change.action === "create" ? catalog.version : previous?.version) !== expectedVersion)
    return json({ error: "version_conflict" }, 409);
  const [problem] = pageChangeProblems(change, catalog.pages, { id: siteId, name: "Managed site", domains: [] });
  if (problem) return json({ error: "invalid_page_change", field: problem.field, message: problem.message }, 400);
  if ((change.action === "create" || change.action === "update" && change.path !== previous?.path) && cmsPathReserved(change.path))
    return json({ error: "invalid_page_change", field: "path", message: "/cms は CMS の公開 URL に使います。" }, 400);
  if (change.action === "update" && previous?.path === "/" && change.path !== "/")
    return json({ error: "invalid_page_change", field: "path", message: "ホームのURLは変更できません。" }, 400);

  const auditId = crypto.randomUUID(), version = opaqueVersion();
  if (change.action === "delete") {
    // 一度も公開していない非公開のページだけを物理削除する（#708 の 5、統括の決定 A）。列・trigger・CHECK は変えない:
    // 1) 条件（版・非公開・ホームでない・公開の記録0件・権限）を満たすときだけ、カタログの版を新しい値へ進める。以降の文はこの新しい版を条件にする。
    // 2) ページの current_revision を、残る版のどれとも一致しない番号へ移す（版の削除禁止 trigger は current/published の版だけを守る。
    //    一度も公開していないので published_revision は NULL）。3) 埋め込みの接続と版を消す。4) ページを消す。
    // 監査の action は CHECK で決まった値だけなので、削除の監査の行は残さない。版の R2 オブジェクトは消さない。
    const { pageId, locale } = change.target, current = previous!, nextCatalog = `catalog.${version}`;
    const guard = "EXISTS (SELECT 1 FROM managed_sites WHERE site_id = ?1 AND page_catalog_version = ?4)";
    const results = await db.batch([
      db.prepare(`UPDATE managed_sites SET page_catalog_version = ?1 WHERE site_id = ?2 AND page_catalog_version = ?3
          AND EXISTS (SELECT 1 FROM managed_pages AS page JOIN sites AS s ON s.id = page.site_id
            WHERE page.site_id = ?2 AND page.page_id = ?4 AND page.locale = ?5 AND page.current_version = ?6
              AND page.visibility = 'private' AND page.path <> '/' AND page.published_revision IS NULL
              AND NOT EXISTS (SELECT 1 FROM managed_page_publications AS publication
                WHERE publication.site_id = page.site_id AND publication.page_id = page.page_id AND publication.locale = page.locale)
              AND s.project_id = ?7 AND ${pagePublishAccess("page.site_id", "s.project_id", "?8", "?9")})`)
        .bind(nextCatalog, siteId, catalog.version, pageId, locale, expectedVersion, projectId, actor.subject, actor.cliClientId ?? null),
      db.prepare(`UPDATE managed_pages SET current_revision = (SELECT max(revision) + 1 FROM managed_page_versions
            WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3)
          WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND ${guard}`).bind(siteId, pageId, locale, nextCatalog),
      db.prepare(`DELETE FROM managed_embed_connections WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND ${guard}`).bind(siteId, pageId, locale, nextCatalog),
      db.prepare(`DELETE FROM managed_page_versions WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND ${guard}`).bind(siteId, pageId, locale, nextCatalog),
      db.prepare(`DELETE FROM managed_pages WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND ${guard}`).bind(siteId, pageId, locale, nextCatalog)
    ]);
    if (results.some((result) => !result.success)) throw new Error("managed page deletion batch failed");
    if (!changed(results[0])) return json({ error: "version_conflict" }, 409);
    const { version: _version, ...page } = current;
    return { status: "applied" as const, page };
  }
  let resultPage: EditorPage;
  let statements: D1Statement[];
  let commit: PublicationCommit | null = null;
  if (change.action === "create") {
    const pageId = opaqueId("page"), { locale, title, path } = change;
    const source = await storePageSource(store.bucket, initialDocument(siteId, pageId, locale, title), version);
    if (!source) return json({ error: "invalid_document" }, 400);
    statements = [
      db.prepare(`INSERT INTO managed_pages (site_id, page_id, locale, title, path, visibility, current_version, current_revision)
          SELECT ?1, ?2, ?3, ?4, ?5, 'public', ?6, 1
          FROM managed_sites AS ms JOIN sites AS s ON s.id = ms.site_id
          WHERE ms.site_id = ?1 AND s.project_id = ?7 AND ms.page_catalog_version = ?8
            AND ${pagePublishAccess("?1", "?7", "?9", "?10")}
            AND NOT EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ?1 AND path = ?5)`)
        .bind(siteId, pageId, locale, title, path, version, projectId, expectedVersion, actor.subject, actor.cliClientId ?? null),
      db.prepare(`INSERT INTO managed_page_versions (site_id, page_id, locale, revision, document_json, kind, created_by_subject,
           document_key, document_digest, link_index_json)
          SELECT site_id, page_id, locale, 1, '{}', 'initial', ?1, ?2, ?3, ?4 FROM managed_pages WHERE site_id = ?5 AND page_id = ?6 AND locale = ?7`)
        .bind(actor.subject, source.key, source.digest, source.linkIndex, siteId, pageId, locale),
      db.prepare(`INSERT INTO managed_site_audit (id, project_id, site_id, actor_subject, action, page_id)
          SELECT ?1, ?2, ?3, ?4, 'page.created', ?5 WHERE EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ?3 AND page_id = ?5 AND locale = ?6)`)
        .bind(auditId, projectId, siteId, actor.subject, pageId, locale)
    ];
    resultPage = { siteId, pageId, locale, title, path, kind: "page", visibility: "public", published: false };
  } else {
    const { pageId, locale } = change.target;
    const current = previous!;
    const { title, path, visibility } = change.action === "update" ? { ...current, title: change.title, path: change.path } : { ...current, visibility: change.visibility };
    const movedFrom = path === current.path ? null : current.path;
    const auditAction = change.action === "update" ? "page.updated" : "page.visibility";
    const currentIsPublic = current.visibility === "public";
    const nextIsPublic = visibility === "public";
    const changesPublishedRouteMetadata = current.published && (movedFrom !== null || currentIsPublic !== nextIsPublic);
    const changesPublishedRoute = current.published && (currentIsPublic !== nextIsPublic
      || currentIsPublic && nextIsPublic && movedFrom !== null);
    let prepared: Awaited<ReturnType<typeof prepareManagedPublishedPageMutation>> | null = null;
    let redirectVersion: string | null = null;
    let redirects: ManagedSiteRedirect[] | null = null;
    let redirectsChanged = false;

    if (changesPublishedRouteMetadata) {
      const redirectState = await db.prepare("SELECT redirect_version FROM managed_sites WHERE site_id = ?1 LIMIT 1")
        .bind(siteId).first<{ redirect_version: string }>();
      const redirectRows = await db.prepare(`SELECT locale, from_path AS fromPath, to_path AS toPath
        FROM managed_site_redirects WHERE site_id = ?1 ORDER BY from_path`).bind(siteId).all<ManagedSiteRedirect>();
      if (!redirectState || !redirectRows.success) return json({ error: "publication_storage_unavailable" }, 503);
      redirectVersion = redirectState.redirect_version;
      const originalRedirects = [...(redirectRows.results ?? [])];
      redirects = originalRedirects.filter(({ fromPath }) => fromPath !== path);
      if (currentIsPublic && nextIsPublic && movedFrom !== null) {
        redirects = redirects.map((redirect) => redirect.toPath === current.path ? { ...redirect, toPath: path } : redirect)
          .filter(({ fromPath }) => fromPath !== current.path);
        redirects.push({ locale, fromPath: current.path, toPath: path });
      } else if (!nextIsPublic) {
        redirects = redirects.filter(({ fromPath }) => fromPath !== current.path);
      }
      redirects.sort((first, second) => first.fromPath.localeCompare(second.fromPath));
      const parsedRedirects = parseManagedSiteRedirects(redirects, undefined, { includeCmsPaths: true });
      if (!parsedRedirects) return json({ error: "invalid_redirects" }, 422);
      redirects = parsedRedirects;
      redirectsChanged = JSON.stringify(originalRedirects.sort((a, b) => a.fromPath.localeCompare(b.fromPath)))
        !== JSON.stringify(redirects);

      if (changesPublishedRoute) {
        if (!publicOrigin) return json({ error: "managed_public_origin_unavailable" }, 503);
        try {
          const edition = await managedPublicationSnapshot(store, actor, projectId, siteId);
          if (!edition || edition.catalogVersion !== catalog.version) return json({ error: "version_conflict" }, 409);
          prepared = await prepareManagedPublishedPageMutation(store, edition, siteId, publicOrigin, crypto.randomUUID(),
            { pageId, locale, path, title, public: nextIsPublic }, redirects);
        } catch (error) {
          return json({ error: "publication_artifact_generation_failed", ...(error instanceof ManagedPagePublicationError ? { failedUrl: error.url } : {}),
            message: managedPagePublicationFailureMessage(error) }, 503);
        }
      }
    }

    const currentCatalogVersion = catalog.version;
    const replaced = redirectsChanged && redirects && redirectVersion ? { version: redirectVersion, redirects } : null;
    const changeStatements: PublicationStatement[] = [
      (bind, admitted) => `UPDATE managed_pages SET title = ${bind(title)}, path = ${bind(path)}, visibility = ${bind(visibility)},
          current_version = ${bind(version)}, updated_at = unixepoch()
        WHERE site_id = ${bind(siteId)} AND page_id = ${bind(pageId)} AND locale = ${bind(locale)} AND current_version = ${bind(expectedVersion)}
          AND ${admitted}
          AND NOT EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ${bind(siteId)} AND path = ${bind(path)}
            AND (page_id <> ${bind(pageId)} OR locale <> ${bind(locale)}))`,
      ...(replaced ? [
        (bind, admitted) => `DELETE FROM managed_site_redirects WHERE site_id = ${bind(siteId)} AND ${admitted}
          AND EXISTS (SELECT 1 FROM managed_sites WHERE site_id = ${bind(siteId)} AND redirect_version = ${bind(replaced.version)})`,
        (bind, admitted) => `INSERT INTO managed_site_redirects (site_id, locale, from_path, to_path)
          SELECT ${bind(siteId)}, json_extract(value, '$.locale'), json_extract(value, '$.fromPath'), json_extract(value, '$.toPath')
          FROM json_each(${bind(JSON.stringify(replaced.redirects))}) WHERE ${admitted}
            AND EXISTS (SELECT 1 FROM managed_sites WHERE site_id = ${bind(siteId)} AND redirect_version = ${bind(replaced.version)})`,
        (bind, admitted) => `UPDATE managed_sites SET redirect_version = ${bind(version)} WHERE site_id = ${bind(siteId)}
          AND redirect_version = ${bind(replaced.version)} AND ${admitted}`
      ] satisfies PublicationStatement[] : []),
      (bind, admitted) => `UPDATE managed_sites SET page_catalog_version = ${bind(`catalog.${version}`)} WHERE site_id = ${bind(siteId)}
        AND page_catalog_version = ${bind(currentCatalogVersion)} AND ${admitted}`
    ];
    const pageAt = (pageVersion: string): PublicationSql => (bind) => `EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ${bind(siteId)}
      AND page_id = ${bind(pageId)} AND locale = ${bind(locale)} AND current_version = ${bind(pageVersion)})`;
    const access: PublicationSql = (bind) => pagePublishAccess(bind(siteId), bind(projectId), bind(actor.subject), bind(actor.cliClientId ?? null));
    if (prepared) {
      // 公開中のページの URL・公開範囲の変更は、同じ transaction で公開版も切り替える。
      commit = publicationCommitStatements(db, { siteId, projectId, actor,
        expected: { version: prepared.expectedVersion, manifestKey: prepared.expectedManifestKey },
        next: { version: prepared.manifestVersion, manifestKey: prepared.manifestKey }, changedPaths: prepared.changedPaths,
        audits: [{ id: auditId, pageId, action: auditAction }],
        gates: [pageAt(expectedVersion), publicationGates.siteVersions(siteId, { catalog: currentCatalogVersion,
          ...(redirectVersion === null ? {} : { redirect: redirectVersion }),
          policy: prepared.expectedPolicyVersion, domain: prepared.expectedDomainVersion }),
        publicationGates.project(siteId, projectId), access],
        before: changeStatements,
        committed: [pageAt(version), publicationGates.siteVersions(siteId, { catalog: `catalog.${version}` })] });
      statements = [...commit.statements];
    } else {
      const audited = (bind: (value: unknown) => string) => `EXISTS (SELECT 1 FROM managed_site_audit WHERE id = ${bind(auditId)})`;
      statements = [
        preparePublicationSql(db, (bind) => `INSERT INTO managed_site_audit (id, project_id, site_id, actor_subject, action, page_id)
          SELECT ${bind(auditId)}, ${bind(projectId)}, ${bind(siteId)}, ${bind(actor.subject)}, ${bind(auditAction)}, ${bind(pageId)}
          WHERE ${pageAt(expectedVersion)(bind)}
            AND ${publicationGates.siteVersions(siteId, { catalog: currentCatalogVersion,
              ...(redirectVersion === null ? {} : { redirect: redirectVersion }) })(bind)}
            AND ${publicationGates.project(siteId, projectId)(bind)} AND ${access(bind)}`),
        ...changeStatements.map((statement) => preparePublicationSql(db, (bind) => statement(bind, audited(bind))))
      ];
    }
    const { version: _version, ...page } = current;
    resultPage = { ...page, title, path, visibility };
  }
  // 公開中のページの変更は公開版も切り替えるので、公開の commit を通す。
  const results = commit ? (await commitPublication(store, commit)).results
    : await db.batch(change.action === "create" ? [...statements, db.prepare(`UPDATE managed_sites SET page_catalog_version = ?1 WHERE site_id = ?2
      AND page_catalog_version = ?3 AND EXISTS (SELECT 1 FROM managed_site_audit WHERE id = ?4)`)
      .bind(`catalog.${version}`, siteId, catalog.version, auditId)] : statements);
  if (results.some((result) => !result.success)) throw new Error("managed page mutation batch failed");
  if (!changed(results[0])) return json({ error: "version_conflict" }, 409);
  if (change.action !== "create" && !changed(results[1])) return json({ error: "version_conflict" }, 409);
  return { status: "applied" as const, page: resultPage };
}

async function managedSitePublicationHistoryData(db: ManagedD1, siteId: string): Promise<EditingSitePublicationHistory | null> {
  const result = await db.prepare(`SELECT state.version AS current_release_id, history.release_id, history.created_at,
      history.actor_name, history.changed_paths_json, history.changed_path_count, history.release_id = state.version AS current
    FROM managed_site_publication_state AS state
    LEFT JOIN managed_site_publication_history AS history ON history.site_id = state.site_id
    WHERE state.site_id = ?1
    ORDER BY history.created_at DESC, history.release_id DESC LIMIT 50`).bind(siteId)
    .all<{ readonly current_release_id: string; readonly release_id: string | null; readonly created_at: number | null;
      readonly actor_name: string | null; readonly changed_paths_json: string | null; readonly changed_path_count: number | null; readonly current: number | null }>();
  if (!result.success) throw new Error("publication history unavailable");
  const rows = result.results ?? [];
  if (!rows.length) return null;
  return {
    currentReleaseId: rows[0]!.current_release_id === "initial" ? null : rows[0]!.current_release_id,
    releases: rows.flatMap(({ release_id, created_at, actor_name, changed_paths_json, changed_path_count, current }) => {
      if (!release_id || created_at === null) return [];
      let changedPaths: string[] | null = null;
      if (changed_paths_json !== null) {
        try {
          const parsed: unknown = JSON.parse(changed_paths_json);
          if (Array.isArray(parsed) && parsed.length <= MAX_PUBLICATION_HISTORY_PATHS
            && parsed.every((path) => typeof path === "string" && path.length <= 512)) changedPaths = parsed;
        } catch { /* Legacy and malformed history still show its timestamp and actor. */ }
      }
      return [{ releaseId: release_id, createdAt: new Date(created_at * 1000).toISOString(), actorName: actor_name,
        changedPaths, changedPathCount: changed_path_count, current: current === 1 }];
    })
  };
}

async function managedSitePublicationHistory(db: ManagedD1, siteId: string): Promise<Response> {
  try {
    const history = await managedSitePublicationHistoryData(db, siteId);
    return history ? json(history) : json({ error: "not_found" }, 404);
  } catch { return json({ error: "publication_history_unavailable" }, 503); }
}

function changedPublicationPaths(before: PublishedSiteManifest | null, after: PublishedSiteManifest): string[] {
  const paths = new Set<string>();
  const previousRoutes = new Map((before?.routes ?? []).map((route) => [route.path, route]));
  const nextRoutes = new Map(after.routes.map((route) => [route.path, route]));
  for (const path of new Set([...previousRoutes.keys(), ...nextRoutes.keys()])) {
    if (JSON.stringify(previousRoutes.get(path)) !== JSON.stringify(nextRoutes.get(path))) paths.add(path);
  }
  const previousRedirects = new Map((before?.redirects ?? []).map((redirect) => [`${redirect.locale}\u0000${redirect.fromPath}`, redirect.toPath]));
  const nextRedirects = new Map((after.redirects ?? []).map((redirect) => [`${redirect.locale}\u0000${redirect.fromPath}`, redirect.toPath]));
  for (const key of new Set([...previousRedirects.keys(), ...nextRedirects.keys()])) {
    if (previousRedirects.get(key) !== nextRedirects.get(key)) paths.add(key.slice(key.indexOf("\u0000") + 1));
  }
  const previousDiscovery = new Map((before?.discoveryFiles ?? []).map((file) => [file.path, `${file.artifactKey}\u0000${file.digest}`]));
  const nextDiscovery = new Map((after.discoveryFiles ?? []).map((file) => [file.path, `${file.artifactKey}\u0000${file.digest}`]));
  for (const path of new Set([...previousDiscovery.keys(), ...nextDiscovery.keys()])) {
    if (previousDiscovery.get(path) !== nextDiscovery.get(path)) paths.add(path);
  }
  return [...paths].sort();
}

async function rollbackManagedSitePublicationNow(store: CmsStore, actor: ManagedActor,
  projectId: string, siteId: string, input: { readonly expectedVersion: string; readonly releaseId: string }): Promise<EditingSitePublicationRollbackResult> {
  if (!MANIFEST_VERSION.test(input.releaseId)) return { status: "not_found" };
  const { db, bucket } = store;
  const state = await db.prepare(`SELECT state.version, state.manifest_key
    FROM managed_site_publication_state AS state JOIN sites AS site ON site.id = state.site_id
    JOIN project_members AS member ON member.project_id = site.project_id
    WHERE state.site_id = ?1 AND site.project_id = ?2 AND member.access_subject = ?3
      AND member.role IN ('owner', 'editor') LIMIT 1`).bind(siteId, projectId, actor.subject)
    .first<{ readonly version: string; readonly manifest_key: string | null }>();
  if (!state) return { status: "not_found" };
  if (state.version !== input.expectedVersion || state.version === input.releaseId || !state.manifest_key) return { status: "conflict" };
  const target = await db.prepare(`SELECT manifest_key FROM managed_site_publication_history
    WHERE site_id = ?1 AND release_id = ?2 LIMIT 1`).bind(siteId, input.releaseId).first<{ readonly manifest_key: string }>();
  if (!target) return { status: "not_found" };
  const [currentManifest, targetManifest] = await Promise.all([
    loadPublishedSiteManifest(bucket, siteId, state.manifest_key), loadPublishedSiteManifest(bucket, siteId, target.manifest_key)
  ]);
  if (!targetManifest) return { status: "not_found" };
  const paths = changedPublicationPaths(currentManifest, targetManifest);
  const rollbackReleaseId = await digest({ siteId, from: state.version, to: input.releaseId, nonce: crypto.randomUUID() });
  // 過去の公開版の manifest を、新しい公開として指し直す。
  const commit = publicationCommitStatements(db, { siteId, projectId, actor,
    expected: { version: input.expectedVersion, manifestKey: state.manifest_key },
    next: { version: rollbackReleaseId, manifestKey: target.manifest_key }, changedPaths: paths,
    gates: [
      (bind) => `EXISTS (SELECT 1 FROM managed_site_publication_history WHERE site_id = ${bind(siteId)}
        AND release_id = ${bind(input.releaseId)} AND manifest_key = ${bind(target.manifest_key)})`,
      publicationGates.project(siteId, projectId),
      (bind) => pagePublishAccess(bind(siteId), bind(projectId), bind(actor.subject), bind(actor.cliClientId ?? null))
    ] });
  if (!(await commitPublication(store, commit)).committed) return { status: "conflict" };
  return { status: "rolled_back", releaseId: input.releaseId };
}

async function rollbackManagedSitePublication(request: Request, store: CmsStore, actor: ManagedActor,
  projectId: string, siteId: string): Promise<Response> {
  const body = await readJson(request, actor, 8 * 1024);
  if (!body || !exactKeys(body, ["expectedVersion", "releaseId"])
    || !isEditingApiVersion(body.expectedVersion)
    || typeof body.releaseId !== "string" || !MANIFEST_VERSION.test(body.releaseId)
    || body.releaseId === body.expectedVersion) return json({ error: "invalid_request" }, 400);
  const result = await rollbackManagedSitePublicationNow(store, actor, projectId, siteId,
    { expectedVersion: body.expectedVersion, releaseId: body.releaseId });
  if (result.status === "conflict") return json({ status: "conflict" }, 409);
  if (result.status === "not_found") return json({ error: "not_found" }, 404);
  return json(result);
}

/** GUI と CLI が共有する managed page operation dispatcher。 */
export async function managedEditorOperation(
  request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, action: string, origin: string, store?: CmsStore
): Promise<Response> {
  const registration = await managedMemberRegistration(db, actor, projectId, siteId);
  if (!registration) return json({ error: "forbidden" }, 403);
  if (action === "/editor/public-settings") return managedPublicSettings(request, db, actor, projectId, siteId, origin);
  if (action === "/editor/seo-settings") return managedPublicSeoSettings(request, db, actor, projectId, siteId, origin);
  if (action === "/editor/redirects") return managedSiteRedirects(request, db, actor, projectId, siteId, origin, store);
  if (action === "/editor/public-domain") return managedPublicDomain(request, db, actor, projectId, siteId, origin);
  if (action === "/editor/publication-history") return request.method === "GET"
    ? managedSitePublicationHistory(db, siteId) : json({ error: "method_not_allowed" }, 405);
  if (action === "/editor/rollback") return request.method === "POST"
    ? store ? rollbackManagedSitePublication(request, store, actor, projectId, siteId) : json({ error: "publication_storage_unavailable" }, 503)
    : json({ error: "method_not_allowed" }, 405);
  if (action === "/editor/catalog") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const catalog = await pageCatalog(db, siteId);
    const domains = registration.public_domain ? [`https://${registration.public_domain}`, origin] : [origin];
    return json({ sites: [{ id: siteId, name: registration.site_name, domains }], ...catalog, pageChangeActions: ["create", "update", "visibility", "delete"], pagePathEditable: true });
  }
  if (action === "/editor/page-changes") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!store) return json({ error: "page_storage_unavailable" }, 503);
    const body = await readJson(request, actor, MAX_MUTATION_BODY), change = normalizePageChange(body?.change);
    if (!body || !exactKeys(body, ["expectedVersion", "change"]) || !isEditingApiVersion(body.expectedVersion)
      || !change || change.action === "duplicate" || !hasExactDeletePageChangeKeys(body.change))
      return json({ error: "invalid_request" }, 400);
    const result = await changePageOnce(store, actor, projectId, siteId, origin, body.expectedVersion, change);
    return result instanceof Response ? result : json(result);
  }
  const match = /^\/editor\/([A-Za-z][A-Za-z0-9_-]{0,79})(\/draft|\/publish|\/history|\/history-read|\/embed-connection|\/cms-bindings|\/cms-preview-plan|\/cms-preview)?$/u.exec(action);
  if (!match) return json({ error: "not_found" }, 404);
  const pageId = match[1]!;
  if (match[2] === "/embed-connection") return request.method === "POST" ? registerManagedEmbed(request, db, actor, projectId, siteId, pageId, origin) : json({ error: "method_not_allowed" }, 405);
  const row = await pageRow(db, projectId, siteId, pageId);
  if (!row) return json({ error: "forbidden" }, 403);
  if (!match[2]) return request.method === "GET" ? json(await snapshot(db, row, store)) : json({ error: "method_not_allowed" }, 405);
  if (match[2] === "/draft") return request.method === "PUT" ? saveDraft(request, actor, row, store) : json({ error: "method_not_allowed" }, 405);
  if (match[2] === "/publish") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!store) return json({ error: "page_storage_unavailable" }, 503);
    const body = await readJson(request, actor, MAX_MUTATION_BODY);
    if (!body || body.action !== "publish" && body.action !== "restore" || !isEditingApiVersion(body.expectedVersion)
      || !exactKeys(body, body.action === "restore" ? ["action", "revision", "expectedVersion"] : ["action", "expectedVersion"])
      || body.action === "restore" && (!Number.isSafeInteger(body.revision) || Number(body.revision) < 1))
      return json({ error: "invalid_request" }, 400);
    const result = await publishPageOnce(store, actor, row, origin, { expectedVersion: body.expectedVersion, action: body.action,
      ...(body.action === "restore" ? { revision: Number(body.revision) } : {}) });
    return result instanceof Response ? result : json(result);
  }
  if (match[2] === "/history") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const url = new URL(request.url), cursorValues = url.searchParams.getAll("cursor");
    if ([...url.searchParams.keys()].some((key) => key !== "cursor") || cursorValues.length > 1) return json({ error: "invalid_request" }, 400);
    const history = await pageRevisionHistory(db, row, cursorValues[0]);
    return history ? json(history) : json({ error: "invalid_request" }, 400);
  }
  if (match[2] === "/history-read") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJson(request, actor, 8 * 1024);
    if (!body || !exactKeys(body, ["id"]) || typeof body.id !== "string") return json({ error: "invalid_request" }, 400);
    const history = await pageRevision(db, row, body.id, store);
    return history ? json(history) : json({ error: "not_found" }, 404);
  }
  const site = await cmsSite(store, actor, row);
  if (!store || !site) return json({ error: "not_found" }, 404);
  if (match[2] === "/cms-bindings") return request.method === "GET" ? cmsBindingOptions(store, site) : json({ error: "method_not_allowed" }, 405);
  return request.method === "POST" ? cmsBindingPreview(request, store, site, actor, row, match[2] === "/cms-preview") : json({ error: "method_not_allowed" }, 405);
}

export async function managedDashboardOverview(db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, origin: string): Promise<Record<string, unknown> | null> {
  const registration = await db.prepare(`
    SELECT ms.slug, ${PRIMARY_DOMAIN} AS public_domain,
           (SELECT publication.published_path FROM managed_pages AS mp JOIN managed_page_publications AS publication ON publication.id = mp.published_publication_id
             WHERE mp.site_id = s.id AND mp.visibility = 'public' AND mp.published_revision IS NOT NULL
             ORDER BY CASE WHEN publication.published_path = '/' THEN 0 ELSE 1 END, publication.published_path LIMIT 1) AS published_path,
           (SELECT count(*) FROM managed_pages AS mp WHERE mp.site_id = s.id AND mp.visibility = 'public' AND mp.published_revision IS NOT NULL) AS published_page_count,
           (SELECT max(pub.created_at) FROM managed_page_publications AS pub WHERE pub.site_id = s.id) AS last_published_at
      FROM project_members AS member JOIN sites AS s ON s.project_id = member.project_id JOIN managed_sites AS ms ON ms.site_id = s.id
     WHERE member.access_subject = ?1 AND member.project_id = ?2 AND s.id = ?3 LIMIT 1
  `).bind(actor.subject, projectId, siteId).first<{ readonly slug: string; readonly public_domain: string | null; readonly published_path: string | null; readonly published_page_count: number; readonly last_published_at: number | null }>();
  if (!registration) return null;
  const audit = await db.prepare(`SELECT change.id, change.action, change.page_id, change.created_at,
      (SELECT page.title FROM managed_pages AS page WHERE page.site_id = change.site_id AND page.page_id = change.page_id
        ORDER BY CASE WHEN lower(page.locale) = 'ja' OR lower(page.locale) LIKE 'ja-%' THEN 0 ELSE 1 END, page.locale LIMIT 1) AS page_title
    FROM managed_site_audit AS change WHERE change.site_id = ?1 ORDER BY change.created_at DESC, change.id DESC LIMIT 20`)
    .bind(siteId).all<{ readonly id: string; readonly action: string; readonly page_id: string | null; readonly page_title: string | null; readonly created_at: number }>();
  if (!audit.success) throw new Error("managed audit query failed");
  const labels: Record<string, string> = { "site.created": "サイトを作成", "page.created": "ページを作成", "page.saved": "下書きを保存", "page.published": "ページを公開", "page.restored": "公開版を復元", "page.updated": "ページ情報を更新", "page.visibility": "公開範囲を更新" };
  return {
    publicationStatus: registration.published_page_count > 0 ? "published" : "unpublished",
    publishedUrl: registration.published_path ? managedPageUrl(origin, registration.slug, registration.published_path, registration.public_domain) : null,
    lastPublishedAt: registration.last_published_at === null ? null : new Date(registration.last_published_at * 1000).toISOString(),
    publishedPageCount: registration.published_page_count,
    assetBytes: null,
    recentChanges: (audit.results ?? []).map((entry) => ({ id: `change_${entry.id.replaceAll("-", "")}`,
      label: `${labels[entry.action] ?? "サイトを更新"}${entry.page_id ? `: ${entry.page_title ?? "削除済みページ"}` : ""}`,
      changedAt: new Date(entry.created_at * 1000).toISOString() }))
  };
}
