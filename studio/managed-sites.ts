import { parseManagedEmbedLook, type ManagedEmbedLook } from "../src/managed-embed-block.js";
import { CmsStore, blobSize, cmsPathReserved, dateNow, digest, itemBlobKey, nowSeconds,
  type CmsReleaseCommit, type CmsReleaseRecords, type CmsReleaseStorage, type Site } from "./managed-cms-store.js";
import { managedCmsDraftItems, managedCmsLocalizedDraftItems, managedLivePreviewCmsSnapshots, orderManagedCmsDraftItems } from "./managed-live-preview-cms.js";
import { cmsLocalizedSchema, cmsLocalizationTargetLocale } from "./managed-cms-localization.js";
import { livePreviewOrigin as parseLivePreviewOrigin, livePreviewToken, livePreviewUrl, publicationPreviewToken,
  type PublicationPreviewRecord } from "./managed-live-preview.js";
import { planCmsSchemaPublication, type CmsSchemaPublicationProblem } from "./managed-cms-release.js";
import { ManagedPagePublicationError, managedCmsDetailRoutes, managedPagePublicationFailureMessage, prepareManagedPagePublicationBatch,
  managedCmsItemRouteKey, renderManagedPage, type ManagedPublicationRouteCandidate,
  type ManagedPageAlternate, type ManagedPagePublicationTarget, type ManagedPublicationCurrent } from "./managed-page-publication.js";
import { MAX_PUBLICATION_HISTORY_PATHS, commitPublication, preparePublicationSql, publicationCommitStatements, publicationGates, resolvePublicationBase,
  type PublicationSql, type PublicationStatement } from "./managed-publication-commit.js";
import { loadPublishedSiteManifest, sha256Text, type PublishedPage, type PublishedRoute, type PublishedSiteManifest } from "./published-site-manifest.js";
import { editionPageKey, importConfirmedPages, readPublishedEdition, type PublishedEdition } from "./managed-edition.js";
import { prepareManagedCmsStaticRoutes } from "./managed-cms-static.js";
import { publicationOverlayStore, type PublishedSiteObjectStore } from "./managed-publication.js";
import { MAX_MANAGED_PAGE_BYTES, managedPageValidation, readPageSource, readPageSourceObject, storePageSource, type PageSourceRow } from "./managed-page-source.js";
import { assertPersistableStyles, parsePageDocument, type PageDocument, type PageNode } from "../src/core.js";
import { composeSiteFrame } from "../src/site-frame.js";
import { uniqueAssetReferences } from "../src/assets.js";
import { documentResourceUrls, studioAssetReferencesInUrls } from "./managed-assets.js";
import { DocumentValidationError, pageDocumentProblem } from "../src/validation-utils.js";
import { cmsDetailArticle, cmsDetailBaseInvalid, cmsDetailBasePath, cmsPageBindingProblems, cmsRichTextContainerIds, matchesCmsPageDetailItem,
  parseCmsPageBindings, resolveCmsPageBindings, type CmsPageBindingsDocument } from "../src/cms-page-bindings.js";
import { cmsRichTextProjection, cmsRichTextText } from "./managed-cms-rich-text.js";
import { cmsId, cmsItemKey } from "../src/cms-v2-schema.js";
import type { CmsItemRevision, CmsReleaseSnapshot, CmsSchema } from "../src/cms-v2.js";
import { isEditingApiVersion } from "../src/editing-client.js";
import { createPageEditingApi, type EditingActor, type EditingCapability, type EditingLivePreviewHostAdapter, type EditingPageTarget,
  type EditingPageRestoreResult, type EditingPublicationChanges, type EditingPublicationTarget, type EditingSitePublicationHistory, type EditingSitePublicationRollbackResult,
  type EditingSitePublicationPreviewResult, type EditingSitePublishInput, type EditingSitePublishResult } from "../src/editing-api.js";
import type { EditingPageApplied } from "../src/editing-page-operations.js";
import { walkNodes } from "../src/node-tree.js";
import { normalizePageChange, pageChangeProblems } from "../src/editor-model.js";
import type { EditorPage, EditorPageChange } from "../src/editor-types.js";
import { applyManagedEmbedLook, defaultManagedPublicPolicy, emptyManagedPublicPolicy, isFrameOriginAllowed, MANAGED_EMBED_REF, managedBlockContracts, managedEmbedPreviewUrl, managedEmbedSample,
  parseManagedEmbedLookQuery, parseManagedPublicPolicy, readManagedPublicPolicy, registeredNihoEmbed,
  type ManagedEmbedSample, type ManagedPublicPolicy } from "./managed-embed-contract.js";
import { parseManagedSiteSeoSettings } from "../src/managed-seo-settings.js";
import { MAX_MANAGED_SITE_REDIRECTS, parseManagedSiteRedirects, type ManagedSiteRedirect } from "../src/managed-site-redirects.js";
import { managedComponentUsage, managedSiteStylesAdapter, readManagedSiteStyles, siteStylesForPublication } from "./managed-site-styles.js";
import { managedSiteScriptOperation } from "./managed-site-scripts.js";
import { PublicationCatalog, PublicationInputs } from "./managed-publication-inputs.js";
import { localizedPathIdentity } from "./managed-locale-links.js";
import { validatePagePath } from "../src/pages.js";
import { usedFontFamilies } from "./managed-public-fonts.js";
import type { SiteStyles, SiteStylesVersion } from "../src/site-styles.js";
import { siteScriptObjectKey, siteScriptsForPage } from "../src/site-scripts.js";
import { componentUsage, resolvePageDocument } from "../src/components.js";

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
  readonly public_path_prefix: string | null;
  readonly published_manifest_key: string | null;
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
  readonly public_path_prefix: string | null;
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

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const LOCALE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u;
const MANIFEST_VERSION = /^[0-9a-f]{64}$/u;
// The shared /s/{slug} host can be primary while no custom host is configured. A custom host
// is the other primary row, whether it owns the host root or a path below it.
const PRIMARY_DOMAIN = "(SELECT host.hostname FROM managed_site_hosts AS host WHERE host.site_id = ms.site_id AND host.is_primary = 1 AND host.path_prefix <> ('/s/' || ms.slug) LIMIT 1)";
const PRIMARY_PATH_PREFIX = "(SELECT host.path_prefix FROM managed_site_hosts AS host WHERE host.site_id = ms.site_id AND host.is_primary = 1 AND host.path_prefix <> ('/s/' || ms.slug) LIMIT 1)";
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
export function managedPageUrl(origin: string, slug: string, path: string, customDomain?: string | null, pathPrefix = ""): string {
  return customDomain ? `https://${customDomain}${pathPrefix}${path}` : `${origin}/s/${slug}${path}`;
}

function normalizeManagedPublicDomain(value: unknown, requestHost: string, publicHost: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > 253 || value !== value.trim() || /[\u0000-\u0020\u007f/:?#@\\]/u.test(value)) return null;
  const domain = value.toLowerCase();
  if (domain.length < 4 || domain === requestHost || domain === publicHost ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(domain)) return null;
  return domain;
}

/** Empty is the host root. Custom prefixes use the same conservative path grammar as pages. */
export function normalizeManagedPublicPathPrefix(value: unknown): string | null {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || value === "/" || value !== value.trim() || validatePagePath(value) !== null) return null;
  const first = value.split("/")[1];
  if (first === "s" || first === "_niho" || first === "cdn-cgi") return null;
  return value;
}

// Avoid LIKE here: `_` is a valid path character and must never become a SQL wildcard.
function managedHostOverlapWhere(host: string, hostname: string, siteId: string, pathPrefix: string): string {
  return `${host}.hostname = ${hostname} AND ${host}.site_id <> ${siteId} AND ${host}.enabled = 1 AND (
    ${pathPrefix} = '' OR ${host}.path_prefix IN ('', '/') OR ${host}.path_prefix = ${pathPrefix}
    OR substr(${pathPrefix}, 1, length(${host}.path_prefix) + 1) = ${host}.path_prefix || '/'
    OR substr(${host}.path_prefix, 1, length(${pathPrefix}) + 1) = ${pathPrefix} || '/')`;
}

async function managedHostOverlaps(db: ManagedD1, hostname: string, siteId: string, pathPrefix: string): Promise<boolean> {
  const row = await db.prepare(`SELECT 1 AS found FROM managed_site_hosts AS host
    WHERE ${managedHostOverlapWhere("host", "?1", "?2", "?3")} LIMIT 1`)
    .bind(hostname, siteId, pathPrefix).first<{ found: number }>();
  return row !== null;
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
      db.prepare("INSERT INTO managed_sites (site_id, slug, created_by_subject, public_policy_json) VALUES (?1, ?2, ?3, ?4)")
        .bind(siteId, body.slug, actor.subject, JSON.stringify({ ...defaultManagedPublicPolicy(), ga4MeasurementId: null })),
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

export async function managedRegistration(db: ManagedD1, projectId: string, siteId: string): Promise<{
  readonly slug: string; readonly public_domain: string | null; readonly site_name: string; readonly public_policy_json: string;
} | null> {
  return db.prepare(`SELECT ms.slug, ${PRIMARY_DOMAIN} AS public_domain, s.name AS site_name, ms.public_policy_json
    FROM managed_sites AS ms JOIN sites AS s ON s.id = ms.site_id WHERE s.project_id = ?1 AND s.id = ?2 LIMIT 1`)
    .bind(projectId, siteId).first();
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

async function validateStudioPublicPolicy(input: unknown, origin: string, siteId: string, store?: CmsStore) {
  const migrated = await store?.readMigratedAssetManifest(siteId);
  return parseManagedPublicPolicy(input, origin, { studioAssetOrigin: store?.publicOrigin,
    migratedSeoImages: new Set(Array.from(migrated?.values() ?? [], ({ url }) => new URL(url, origin).href)) });
}

async function managedPublicSettings(request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, origin: string, store?: CmsStore): Promise<Response> {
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
  // 送らなかった設定は今の値を引き継ぐ（古い GUI/CLI や別欄の保存で新しい項目を消さない）。
  if (settingsInput && typeof settingsInput === "object" && !Array.isArray(settingsInput)) {
    let candidate = settingsInput as Record<string, unknown>;
    const current = await db.prepare(`SELECT public_policy_json FROM managed_sites WHERE site_id = ?1 AND ${ownerScope}`)
      .bind(siteId, projectId, actor.subject).first<{ public_policy_json: string }>();
    try {
      const currentPolicy = current && parseManagedPublicPolicy(JSON.parse(current.public_policy_json), origin, { ignoreUnknownKeys: true });
      if (currentPolicy) for (const key of ["frameOrigins", "resourceOrigins", "scriptOrigins", "connectOrigins"] as const) {
        if (!Object.hasOwn(candidate, key)) candidate = { ...candidate, [key]: currentPolicy[key] };
      }
      if (currentPolicy && !Object.hasOwn(candidate, "seo")) candidate = { ...candidate,
        seo: { ...currentPolicy.seo, ...(Object.hasOwn(candidate, "ga4MeasurementId") ? { ga4MeasurementId: candidate.ga4MeasurementId as string | null } : {}) } };
      if (currentPolicy?.forms && !Object.hasOwn(candidate, "forms")) candidate = { ...candidate, forms: currentPolicy.forms };
      if (currentPolicy?.map && !Object.hasOwn(candidate, "map")) candidate = { ...candidate, map: currentPolicy.map };
      settingsInput = candidate;
    } catch { return json({ error: "invalid_settings" }, 500); }
  }
  const settings = await validateStudioPublicPolicy(settingsInput, origin, siteId, store);
  if (!settings) return json({ error: "invalid_settings" }, 422);
  const version = opaqueVersion();
  const [result] = await db.batch([db.prepare(`UPDATE managed_sites SET public_policy_json = ?4, public_policy_version = ?5
    WHERE site_id = ?1 AND public_policy_version = ?6 AND ${ownerScope}`)
    .bind(siteId, projectId, actor.subject, JSON.stringify({ ...settings, ga4MeasurementId: settings.seo.ga4MeasurementId }), version, body.expectedVersion)]);
  return changed(result) ? json({ settings, version }) : json({ error: "conflict" }, 409);
}

async function managedPublicSeoSettings(request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, origin: string,
  store?: CmsStore): Promise<Response> {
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
    if (!await validateStudioPublicPolicy(policy, origin, siteId, store)) return json({ error: "invalid_settings" }, 422);
  } catch { return json({ error: "invalid_settings" }, 500); }
  const version = opaqueVersion();
  const [result] = await db.batch([db.prepare(`UPDATE managed_sites SET public_policy_json = ?4, public_policy_version = ?5
    WHERE site_id = ?1 AND public_policy_version = ?6 AND ${ownerScope}`)
    .bind(siteId, projectId, actor.subject, JSON.stringify({ ...policy, ga4MeasurementId: seo.ga4MeasurementId }), version, body.expectedVersion)]);
  return changed(result) ? json({ settings: seo, version }) : json({ error: "conflict" }, 409);
}

/** 転送の一覧は下書き。公開版（manifest の `redirects`）は、サイトの公開で切り替える。 */
async function managedSiteRedirects(request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string): Promise<Response> {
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
  const version = opaqueVersion(), expectedVersion = body.expectedVersion;
  const owner: PublicationSql = (bind) => `EXISTS (SELECT 1 FROM sites AS s JOIN project_members AS member ON member.project_id = s.project_id
    WHERE s.id = ${bind(siteId)} AND s.project_id = ${bind(projectId)} AND member.access_subject = ${bind(actor.subject)} AND member.role = 'owner')`;
  const expectedRedirects: PublicationSql = (bind) =>
    `EXISTS (SELECT 1 FROM managed_sites WHERE site_id = ${bind(siteId)} AND redirect_version = ${bind(expectedVersion)})`;
  const results = await db.batch([
    preparePublicationSql(db, (bind) => `DELETE FROM managed_site_redirects WHERE site_id = ${bind(siteId)} AND ${expectedRedirects(bind)} AND ${owner(bind)}`),
    preparePublicationSql(db, (bind) => `INSERT INTO managed_site_redirects (site_id, locale, from_path, to_path)
      SELECT ${bind(siteId)}, json_extract(value, '$.locale'), json_extract(value, '$.fromPath'), json_extract(value, '$.toPath')
      FROM json_each(${bind(JSON.stringify(redirects))}) WHERE ${expectedRedirects(bind)} AND ${owner(bind)}`),
    preparePublicationSql(db, (bind) => `UPDATE managed_sites SET redirect_version = ${bind(version)}
      WHERE site_id = ${bind(siteId)} AND redirect_version = ${bind(expectedVersion)} AND ${owner(bind)}`)
  ]);
  return changed(results[2]) ? json({ redirects, version }) : json({ error: "conflict" }, 409);
}

async function managedPublicDomain(request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, origin: string): Promise<Response> {
  const ownerScope = `EXISTS (SELECT 1 FROM sites AS s JOIN project_members AS member ON member.project_id = s.project_id
    WHERE s.id = ?1 AND s.project_id = ?2 AND member.access_subject = ?3 AND member.role = 'owner')`;
  const sharedHostname = new URL(origin).hostname.toLowerCase();
  if (request.method === "GET") {
    const row = await db.prepare(`SELECT ${PRIMARY_DOMAIN} AS domain,
        COALESCE(${PRIMARY_PATH_PREFIX}, '') AS path_prefix,
        COALESCE((SELECT host.noindex FROM managed_site_hosts AS host WHERE host.site_id = ms.site_id AND host.is_primary = 1
          AND host.path_prefix <> ('/s/' || ms.slug) LIMIT 1), 1) AS noindex,
        ms.public_domain_version AS version
      FROM managed_sites AS ms WHERE ms.site_id = ?1 AND ${ownerScope}`)
      .bind(siteId, projectId, actor.subject).first<{ domain: string | null; path_prefix: string; noindex: number; version: string }>();
    return row ? json({ domain: row.domain, pathPrefix: row.path_prefix, noindex: row.noindex === 1, version: row.version }) : json({ error: "forbidden" }, 403);
  }
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const owner = await db.prepare(`SELECT ${PRIMARY_DOMAIN} AS domain,
      COALESCE(${PRIMARY_PATH_PREFIX}, '') AS path_prefix FROM managed_sites AS ms
      WHERE ms.site_id = ?1 AND ${ownerScope}`)
    .bind(siteId, projectId, actor.subject).first<{ domain: string | null; path_prefix: string }>();
  if (!owner) return json({ error: "forbidden" }, 403);
  const body = await readJson(request, actor, MAX_MUTATION_BODY);
  if (!body || Object.keys(body).some((key) => !["domain", "expectedVersion", "noindex", "pathPrefix"].includes(key))
    || !Object.hasOwn(body, "domain") || !Object.hasOwn(body, "expectedVersion") || !Object.hasOwn(body, "noindex")
    || typeof body.expectedVersion !== "string" || typeof body.noindex !== "boolean") return json({ error: "invalid_request" }, 400);
  const domain = normalizeManagedPublicDomain(body.domain, new URL(request.url).hostname, new URL(origin).hostname);
  if (body.domain !== null && !domain) return json({ error: "invalid_domain" }, 422);
  // Older editors omit this field when changing noindex. Preserve the saved scope
  // for the same hostname; an explicit empty string still moves it to root.
  const pathPrefix = normalizeManagedPublicPathPrefix(Object.hasOwn(body, "pathPrefix")
    ? body.pathPrefix : domain === owner.domain ? owner.path_prefix : "");
  if (pathPrefix === null || !domain && pathPrefix !== "") return json({ error: "invalid_path_prefix" }, 422);
  if (domain && await managedHostOverlaps(db, domain, siteId, pathPrefix)) return json({ error: "domain_taken" }, 409);
  const version = opaqueVersion();
  let results: readonly D1Result<unknown>[];
  try {
    results = await db.batch([
      // This guarded first write is the batch admission point. A competing root/ancestor/child
      // registration makes the whole remaining batch a no-op, including the version switch.
      db.prepare(`UPDATE managed_sites SET public_domain_version = ?5
        WHERE site_id = ?1 AND public_domain_version = ?6 AND ${ownerScope}
          AND (?4 IS NULL OR NOT EXISTS (SELECT 1 FROM managed_site_hosts AS host
            WHERE ${managedHostOverlapWhere("host", "?4", "?1", "?8")}))`)
        .bind(siteId, projectId, actor.subject, domain, version, body.expectedVersion, body.noindex ? 1 : 0, pathPrefix),
      db.prepare(`DELETE FROM managed_site_hosts WHERE site_id = ?1 AND is_primary = 1
        AND path_prefix <> (SELECT '/s/' || slug FROM managed_sites WHERE site_id = ?1) AND EXISTS (
        SELECT 1 FROM managed_sites AS ms WHERE ms.site_id = ?1 AND ms.public_domain_version = ?5 AND ${ownerScope})`)
        .bind(siteId, projectId, actor.subject, domain, version),
      db.prepare(`UPDATE managed_site_hosts SET is_primary = CASE WHEN ?4 IS NULL THEN 1 ELSE 0 END
        WHERE site_id = ?1 AND hostname = ?7 AND path_prefix = (SELECT '/s/' || slug FROM managed_sites WHERE site_id = ?1)
          AND EXISTS (SELECT 1 FROM managed_sites AS ms WHERE ms.site_id = ?1 AND ms.public_domain_version = ?5 AND ${ownerScope})`)
        .bind(siteId, projectId, actor.subject, domain, version, body.expectedVersion, sharedHostname),
      ...(domain ? [db.prepare(`INSERT INTO managed_site_hosts (hostname, path_prefix, site_id, noindex, is_primary)
        SELECT ?4, ?8, ?1, ?7, 1 WHERE EXISTS (
          SELECT 1 FROM managed_sites AS ms WHERE ms.site_id = ?1 AND ms.public_domain_version = ?5 AND ${ownerScope})`)
        .bind(siteId, projectId, actor.subject, domain, version, body.expectedVersion, body.noindex ? 1 : 0, pathPrefix)] : []),
    ]);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed: managed_site_hosts\./u.test(error.message)) return json({ error: "domain_taken" }, 409);
    throw error;
  }
  if (changed(results[0])) return json({ domain, pathPrefix: domain ? pathPrefix : "", noindex: domain ? body.noindex : true, version });
  if (domain && await managedHostOverlaps(db, domain, siteId, pathPrefix)) return json({ error: "domain_taken" }, 409);
  return json({ error: "conflict" }, 409);
}

function managedEmbedPageScope(row: ManagedPageRow, origin: string) {
  return {
    publicOrigin: row.public_domain ? `https://${row.public_domain}` : origin,
    publicPath: new URL(managedPageUrl(origin, row.slug, row.path, row.public_domain, row.public_path_prefix ?? "")).pathname
  };
}

async function scopedEmbedUrl(db: ManagedD1, actor: ManagedActor, row: ManagedPageRow, refId: string, origin: string) {
  const { publicOrigin, publicPath } = managedEmbedPageScope(row, origin);
  const connection = await db.prepare(`SELECT connection.src
    FROM managed_embed_connections AS connection JOIN sites AS site ON site.id = connection.site_id
    JOIN project_members AS member ON member.project_id = site.project_id
    WHERE connection.site_id = ?1 AND connection.page_id = ?2 AND connection.locale = ?3 AND connection.ref_id = ?4
      AND connection.parent_origin = ?5 AND connection.public_path = ?6 AND site.project_id = ?7
      AND member.access_subject = ?8 AND member.role IN ('owner', 'editor')`)
    .bind(row.site_id, row.page_id, row.locale, refId, publicOrigin, publicPath, row.project_id, actor.subject).first<{ src: string }>();
  return connection ? registeredNihoEmbed(connection.src, publicOrigin, publicPath) : null;
}

async function readManagedEmbed(request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, pageId: string, origin: string, preview: boolean): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const allowed = preview ? ["refId", "locale", "background", "accent", "look"] : ["refId", "locale"];
  if ([...query.keys()].some((key) => !allowed.includes(key) || query.getAll(key).length !== 1)) {
    return json({ error: "invalid_request" }, 400);
  }
  const refId = query.get("refId"), locale = query.get("locale"), background = query.get("background"), accent = query.get("accent");
  const look: ManagedEmbedLook | undefined = query.has("look") ? parseManagedEmbedLookQuery(query.get("look")!) ?? undefined : undefined;
  if (!refId || !MANAGED_EMBED_REF.test(refId) || !locale || !LOCALE.test(locale) ||
    (preview && background !== "white" && background !== "transparent") ||
    (accent && !/^[a-f0-9]{6}$/iu.test(accent)) || (query.has("look") && look === undefined)) {
    return json({ error: "invalid_request" }, 400);
  }
  const row = await pageRow(db, projectId, siteId, pageId, locale);
  if (!row) return json({ error: "forbidden" }, 403);
  const { publicOrigin } = managedEmbedPageScope(row, origin);
  const url = await scopedEmbedUrl(db, actor, row, refId, origin);
  if (!url) return json({ error: "forbidden" }, 403);
  const policyRow = await db.prepare("SELECT public_policy_json FROM managed_sites WHERE site_id = ?1")
    .bind(siteId).first<{ public_policy_json: string }>();
  const policy = policyRow && parseManagedPublicPolicy(JSON.parse(policyRow.public_policy_json), origin, { ignoreUnknownKeys: true });
  if (!policy || !isFrameOriginAllowed(policy.frameOrigins, url.origin, publicOrigin)) return json({ error: "embed_origin_not_allowed" }, 422);
  if (!preview) return json({ src: url.href });
  const previewUrl = managedEmbedPreviewUrl(url, locale, background === "transparent" ? background : "white", accent === "" ? null : accent ?? undefined, look);
  return new Response(null, { status: 302, headers: { Location: previewUrl.href, "Cache-Control": "no-store" } });
}

async function registerManagedEmbed(request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, pageId: string, origin: string): Promise<Response> {
  const body = await readJson(request, actor, MAX_MUTATION_BODY);
  if (!body || typeof body.locale !== "string" || !LOCALE.test(body.locale)) return json({ error: "invalid_request" }, 400);
  const keys = Object.keys(body);
  const knownKeys = keys.every((key) => ["src", "refId", "locale", "accent", "look"].includes(key));
  const sourceInput = knownKeys && typeof body.src === "string" && !Object.hasOwn(body, "refId");
  const referenceInput = knownKeys && !Object.hasOwn(body, "src") && typeof body.refId === "string" && MANAGED_EMBED_REF.test(body.refId);
  const accent = body.accent;
  const look: ManagedEmbedLook | undefined = body.look === undefined ? undefined : parseManagedEmbedLook(body.look) ?? undefined;
  if (!(sourceInput || referenceInput) || accent !== undefined && accent !== null &&
    (typeof accent !== "string" || !/^[a-f0-9]{6}$/iu.test(accent)) || body.look !== undefined && !look) return json({ error: "invalid_request" }, 400);
  const row = await pageRow(db, projectId, siteId, pageId, body.locale);
  if (!row) return json({ error: "forbidden" }, 403);
  const { publicOrigin, publicPath } = managedEmbedPageScope(row, origin);
  let url: URL | null;
  if (referenceInput) {
    url = await scopedEmbedUrl(db, actor, row, body.refId as string, origin);
    if (!url) return json({ error: "forbidden" }, 403);
  } else url = registeredNihoEmbed(body.src, publicOrigin, publicPath);
  if (!url) return json({ error: "invalid_embed_url" }, 422);
  if (accent === null) url.searchParams.delete("accent");
  else if (accent !== undefined) url.searchParams.set("accent", accent.toLowerCase());
  if (look !== undefined) applyManagedEmbedLook(url, look);
  const policyRow = await db.prepare("SELECT public_policy_json, public_policy_version FROM managed_sites WHERE site_id = ?1")
    .bind(row.site_id).first<{ public_policy_json: string; public_policy_version: string }>();
  const policy = policyRow && parseManagedPublicPolicy(JSON.parse(policyRow.public_policy_json), origin, { ignoreUnknownKeys: true });
  if (!policy || !isFrameOriginAllowed(policy.frameOrigins, url.origin, publicOrigin)) return json({ error: "embed_origin_not_allowed" }, 422);
  const refId = opaqueId("emb");
  const [result] = await db.batch([db.prepare(`INSERT INTO managed_embed_connections (site_id, page_id, locale, ref_id, parent_origin, public_path, src)
    SELECT p.site_id, p.page_id, p.locale, ?1, ?2, ?3, ?4
    FROM managed_pages AS p JOIN managed_sites AS ms ON ms.site_id = p.site_id JOIN sites AS s ON s.id = p.site_id
    JOIN project_members AS member ON member.project_id = s.project_id
    WHERE p.site_id = ?5 AND p.page_id = ?6 AND p.locale = ?7 AND p.path = ?8 AND ms.public_policy_version = ?9
      AND s.project_id = ?10 AND member.access_subject = ?11 AND member.role IN ('owner', 'editor')`)
    .bind(refId, publicOrigin, publicPath, url.href, row.site_id, row.page_id, row.locale, row.path, policyRow!.public_policy_version, row.project_id, actor.subject)]);
  const sample = managedEmbedSample(url);
  return changed(result) ? json({ refId, ...(sample ? { sample } : {}) }, 201) : json({ error: "conflict" }, 409);
}

export async function managedProjectRegistrations(db: ManagedD1, subject: string): Promise<Map<string, ManagedProjectRegistration>> {
  const result = await db.prepare(`
    SELECT p.id AS project_id, s.id AS site_id, ms.slug, ${PRIMARY_DOMAIN} AS public_domain, ${PRIMARY_PATH_PREFIX} AS public_path_prefix,
           publication_state.manifest_key AS published_manifest_key,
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
      LEFT JOIN managed_site_publication_state AS publication_state ON publication_state.site_id = s.id
     WHERE member.access_subject = ?1 AND p.archived_at IS NULL
     ORDER BY p.name COLLATE NOCASE, p.id
     LIMIT 100
  `).bind(subject).all<ManagedProjectRegistration>();
  if (!result.success) throw new Error("managed registration query failed");
  return new Map((result.results ?? []).map((row) => [`${row.project_id}\u0000${row.site_id}`, row]));
}

async function pageRow(db: ManagedD1, projectId: string, siteId: string, pageId: string, locale?: string): Promise<ManagedPageRow | null> {
  return db.prepare(`
    SELECT s.project_id AS project_id, s.id AS site_id, ms.slug, ${PRIMARY_DOMAIN} AS public_domain, ${PRIMARY_PATH_PREFIX} AS public_path_prefix,
           mp.page_id, mp.locale, mp.title, mp.path, mp.visibility,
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
    SELECT ms.page_catalog_version, mp.page_id, mp.source_page_id, mp.locale, mp.title, mp.path, mp.visibility, mp.published_revision, mp.current_version,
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
    page_catalog_version: string; page_id: string; source_page_id: string | null; locale: string; title: string; path: string;
    visibility: "public" | "private"; published_revision: number | null; current_version: string;
    translation_status: "untranslated" | "available" | "source-newer" | null;
  }>();
  if (!result.success || !result.results?.length) throw new Error("managed pages query failed");
  const languageOf = (locale: string) => locale.toLowerCase().split("-")[0];
  const groups = new Map<string, (typeof result.results)[number][]>();
  for (const page of result.results) {
    if (!page.source_page_id) continue;
    const collection = groups.get(page.source_page_id) ?? [];
    collection.push(page);
    groups.set(page.source_page_id, collection);
  }
  return { version: result.results[0]!.page_catalog_version, pages: result.results.map((page) => {
    const language = languageOf(page.locale);
    const group = groups.get(page.source_page_id ?? "") ?? [];
    const sameLanguage = group.filter((entry) => languageOf(entry.locale) === language);
    const otherLanguage = group.filter((entry) => languageOf(entry.locale) === (language === "ja" ? "en" : "ja"));
    const alternate = (language === "ja" || language === "en") && sameLanguage.length === 1 && otherLanguage.length === 1
      ? otherLanguage[0] : undefined;
    return {
      siteId, pageId: page.page_id, locale: page.locale, title: page.title, path: page.path, version: page.current_version,
      kind: "page" as const, visibility: page.visibility, published: page.published_revision !== null,
      ...(alternate ? { alternatePage: { pageId: alternate.page_id, locale: alternate.locale } } : {}),
      ...(page.translation_status ? { translationStatus: page.translation_status } : {})
    };
  }) };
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
    label: `版 ${entry.revision}`
  }));
  const hasMore = (result.results?.length ?? 0) > 50;
  const next = hasMore && entries.length ? `rev-${entries.at(-1)!.revision}` : undefined;
  return { entries, ...(next ? { next } : {}) };
}

async function pageRevision(db: ManagedD1, row: ManagedPageRow, id: string, store?: CmsStore, sharedVersion?: SiteStylesVersion) {
  const match = /^rev-([1-9]\d{0,8})$/u.exec(id);
  if (!match) return null;
  const version = await db.prepare(`SELECT site_id, page_id, locale, revision, document_json, document_key, document_digest FROM managed_page_versions
    WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND revision = ?4 LIMIT 1`)
    .bind(row.site_id, row.page_id, row.locale, Number(match[1])).first<PageSourceRow>();
  if (!version) return null;
  const shared = sharedVersion ?? (store ? (await readManagedSiteStyles(store, row.site_id)).draft : undefined);
  try {
    return { document: await readPageSource(store, version, shared?.styles, shared?.componentLibrary) };
  } catch (error) {
    if (error instanceof DocumentValidationError) return { status: "incompatible" } as const;
    throw error;
  }
}

/** 保存したページにある埋め込みの種類だけを解決する。接続 URL は編集画面へ返さない。 */
async function managedEmbedSamples(db: ManagedD1, row: ManagedPageRow, document: PageDocument, origin: string, shared?: SiteStylesVersion): Promise<Record<string, ManagedEmbedSample>> {
  if (shared?.componentLibrary && Object.keys(componentUsage(document, shared.componentLibrary)).length) {
    document = resolvePageDocument(document, shared.componentLibrary, managedBlockContracts, shared.styles).document;
  }
  const refs = new Set<string>();
  for (const { node } of walkNodes(document)) {
    if (node.type === "component" && node.block === "ManagedEmbed" &&
      typeof node.props.refId === "string" && MANAGED_EMBED_REF.test(node.props.refId)) refs.add(node.props.refId);
  }
  if (!refs.size) return {};
  const { publicOrigin, publicPath } = managedEmbedPageScope(row, origin);
  const result = await db.prepare(`SELECT connection.ref_id, connection.src, site.public_policy_json
    FROM managed_embed_connections AS connection JOIN managed_sites AS site ON site.site_id = connection.site_id
    WHERE connection.site_id = ?1 AND connection.page_id = ?2 AND connection.locale = ?3
      AND connection.parent_origin = ?4 AND connection.public_path = ?5
      AND connection.ref_id IN (SELECT value FROM json_each(?6))`)
    .bind(row.site_id, row.page_id, row.locale, publicOrigin, publicPath, JSON.stringify([...refs]))
    .all<{ ref_id: string; src: string; public_policy_json: string }>();
  const connections = result.success ? result.results ?? [] : [];
  const first = connections[0];
  if (!first) return {};
  const policy = parseManagedPublicPolicy(JSON.parse(first.public_policy_json), origin, { ignoreUnknownKeys: true });
  if (!policy?.frameOrigins.length) return {};
  return Object.fromEntries(connections.flatMap(({ ref_id, src }) => {
    const url = registeredNihoEmbed(src, publicOrigin, publicPath);
    const sample = url && isFrameOriginAllowed(policy.frameOrigins, url.origin, publicOrigin) ? managedEmbedSample(url) : undefined;
    return sample ? [[ref_id, sample]] : [];
  }));
}

/** CMS の訳の言語。訳に対応しない言語は null。 */
function cmsTargetLocale(sourceLocale: string): string | null {
  try { return cmsLocalizationTargetLocale(sourceLocale); } catch { return null; }
}

/** CMS の結び付けを持てるページ。原文と訳の言語のページで、GUI と niho-edit のどちらでも同じ。取り込んだ結び付けを持つページは、言語によらず含める。 */
function acceptsCmsBindings(row: ManagedPageRow, sourceLocale = row.cms_locale): boolean {
  return row.locale === sourceLocale || row.locale === cmsTargetLocale(sourceLocale) || !!row.bindings_json;
}

async function snapshot(db: ManagedD1, row: ManagedPageRow, origin: string, store?: CmsStore): Promise<Record<string, unknown>> {
  const shared = store ? (await readManagedSiteStyles(store, row.site_id)).draft : undefined;
  const document = await readPageSource(store, row, shared?.styles, shared?.componentLibrary);
  const [pageReleases, embedSamples] = await Promise.all([
    releases(db, row),
    managedEmbedSamples(db, row, document, origin, shared).catch(() => ({}))
  ]);
  return { document, ...(row.bindings_json ? { cmsBindings: parseCmsPageBindings(JSON.parse(row.bindings_json), document) }
    : store && acceptsCmsBindings(row) ? { cmsBindings: null } : {}),
    ...(Object.keys(embedSamples).length ? { embedSamples } : {}),
    version: row.current_version, hasSavedDraft: true, releases: pageReleases };
}

async function cmsSite(store: CmsStore | undefined, actor: ManagedActor, row: ManagedPageRow): Promise<Site | null> {
  const site = await store?.site({ projectId: row.project_id, siteId: row.site_id, actor: { id: actor.subject, cli: actor.cli } }, "cms.read");
  return site && acceptsCmsBindings(row, site.state.locale) ? site : null;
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

/** ページの言語で出す CMS の下書き。訳のページは訳の下書き（訳の無い欄は原文の値）を使う。対応しない言語は null。 */
async function pageCmsDraft(store: CmsStore, site: Site, row: ManagedPageRow, items: CmsItemRevision[]): Promise<{ schema: CmsSchema; items: CmsItemRevision[] } | null> {
  const { schema, locale } = site.state;
  if (row.locale === locale) return { schema, items };
  return row.locale === cmsTargetLocale(locale)
    ? { schema: cmsLocalizedSchema(schema, row.locale), items: await managedCmsLocalizedDraftItems(store, site, items, row.locale) } : null;
}

async function cmsListCanvasData(store: CmsStore, site: Site, row: ManagedPageRow) {
  const bindings = row.bindings_json && parseCmsPageBindings(JSON.parse(row.bindings_json), {
    siteId: row.site_id, pageId: row.page_id, locale: row.locale
  });
  if (!bindings || bindings.detail || !bindings.lists.length) return json({ error: "not_found" }, 404);
  const { schema } = site.state;
  const collections = new Set(bindings.lists.map(({ collectionId }) => collectionId));
  for (const list of bindings.lists) {
    const fields = schema.collections.find(({ id }) => id === list.collectionId)?.fields;
    for (const reference of list.references ?? []) {
      const field = fields?.find(({ fieldId }) => fieldId === reference.fieldId);
      if (field?.type === "reference") collections.add(field.collectionId);
    }
  }
  const [drafts, edition] = await Promise.all([managedCmsDraftItems(store, site, collections), readPublishedEdition(store, site.siteId)]);
  const draft = await pageCmsDraft(store, site, row, drafts);
  if (!draft) return json({ error: "not_found" }, 404);
  return json({ schema: draft.schema,
    items: await orderManagedCmsDraftItems(store, site.siteId, row.locale, draft.items, edition.cmsReleases.get(row.locale)) });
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
  let shared: SiteStylesVersion;
  try {
    shared = (await readManagedSiteStyles(store, row.site_id)).draft;
    document = parsePageDocument(body.document, managedBlockContracts, managedPageValidation(shared.styles, shared.componentLibrary));
    bindings = pageBindings(body.cmsBindings, document, row.path);
    key = cmsItemKey({ collectionId: cmsId(body.collectionId, "collectionId"), itemId: cmsId(body.itemId, "itemId") });
  } catch { return json({ error: "invalid_cms_bindings" }, 422); }
  if (document.siteId !== row.site_id || document.pageId !== row.page_id || document.locale !== row.locale || document.revision !== row.current_revision) return json({ error: "invalid_document" }, 400);
  if (!bindings || (bindings.detail ? bindings.detail.collectionId !== body.collectionId : !bindings.lists.some(({ collectionId }) => collectionId === body.collectionId))) return json({ error: "invalid_cms_bindings" }, 422);
  const problems = cmsPageBindingProblems(document, bindings, site.state.schema);
  if (problems.length) return json({ error: "invalid_cms_bindings", problems }, 422);
  const pin = site.state.items[key];
  if (!pin || pin.removedAt !== null || pin.revision !== body.revision) return json({ error: "not_found" }, 404);
  let draft: Awaited<ReturnType<typeof pageCmsDraft>>;
  try {
    const source = await store.item(site.siteId, site.state.locale, pin);
    draft = await pageCmsDraft(store, site, row, await cmsBindingPreviewItems(store, site, bindings, source));
  } catch { return json({ error: "invalid_cms_binding_values" }, 422); }
  const previewItems = draft?.items ?? [], item = previewItems.find((entry) => cmsItemKey(entry) === key);
  if (!draft || !item) return json({ error: "not_found" }, 404);
  const scope = await digest({ pageId: row.page_id, locale: row.locale, expectedVersion: row.current_version, schemaRevision: site.state.schema.schemaRevision,
    itemRevisions: previewItems.map(({ collectionId, itemId, revision }) => ({ collectionId, itemId, revision })), document, bindings, sharedVersion: shared.version });
  if (!read) {
    const previewId = await store.makeToken(site, "cms.read", "page-preview", { scope }, nowSeconds() + 300);
    return previewId ? json({ previewId }) : json({ error: "preview_unavailable" }, 409);
  }
  if (typeof body.previewId !== "string" || !/^token_[a-f0-9]{32}$/u.test(body.previewId)) return json({ error: "invalid_request" }, 400);
  const token = await store.readToken<{ scope: string }>(site, "cms.read", "page-preview", body.previewId);
  if (!token || token.expires <= nowSeconds() || token.payload.scope !== scope) return json({ error: "not_found" }, 404);
  let projected: PageDocument | null;
  try { projected = resolveCmsPageBindings(document, bindings, { schema: draft.schema, items: previewItems }, {
    detail: { itemId: item.itemId }, listItemRevisions: [{ collectionId: item.collectionId, itemId: item.itemId, revision: item.revision }],
    blocks: managedBlockContracts, page: managedPageValidation(shared.styles, shared.componentLibrary), richText: cmsRichTextProjection({ released: false }), richTextText: cmsRichTextText({ released: false })
  }); }
  catch { return json({ error: "invalid_cms_binding_values" }, 422); }
  if (!projected || !await store.consumePreview(site, body.previewId, "page-preview")) return json({ error: "not_found" }, 404);
  return json({ document: projected });
}

/**
 * 保存で置き換えた下書きの版を消す。公開記録が指す版と、ページの公開の版（published_revision）は残す。
 * 取込は公開記録を作らずに published_revision を立てるので、公開記録だけを見ると公開の版を消そうとして trigger に止められる（#788）。
 */
function discardSupersededDraft(db: ManagedD1, row: ManagedPageRow, version: string): D1Statement {
  return db.prepare(`DELETE FROM managed_page_versions
     WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND revision = ?4
       AND EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND current_version = ?5
                     AND (published_revision IS NULL OR published_revision <> ?4))
       AND NOT EXISTS (SELECT 1 FROM managed_page_publications
                        WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND source_revision = ?4)`)
    .bind(row.site_id, row.page_id, row.locale, row.current_revision, version);
}

async function saveDraft(request: Request, actor: ManagedActor, row: ManagedPageRow, store?: CmsStore): Promise<Response> {
  const body = await readJson(request, actor, MAX_EDITOR_BODY);
  if (!body || !exactKeys(body, ["expectedVersion", "document", ...(Object.hasOwn(body, "cmsBindings") ? ["cmsBindings"] : [])]) || typeof body.expectedVersion !== "string") return json({ error: "invalid_request" }, 400);
  if (body.expectedVersion !== row.current_version) return json({ status: "conflict" }, 409);
  let submitted: PageDocument, shared: SiteStylesVersion | undefined;
  try {
    shared = store ? (await readManagedSiteStyles(store, row.site_id)).draft : undefined;
    submitted = parsePageDocument(body.document, managedBlockContracts, managedPageValidation(shared?.styles, shared?.componentLibrary));
    assertPersistableStyles({ document: submitted, ...(shared?.styles ? { siteStyles: shared.styles } : {}), ...(shared?.componentLibrary ? { componentLibrary: shared.componentLibrary } : {}) });
  } catch (error) {
    // 文書の検査に落ちた位置と理由を返す（編集 API の pages.save と同じ形）。
    const problem = pageDocumentProblem(error, body.document);
    return problem ? json({ error: "validation_failed", ...problem }, 422) : json({ error: "invalid_document" }, 400);
  }
  if (submitted.siteId !== row.site_id || submitted.pageId !== row.page_id || submitted.locale !== row.locale || submitted.revision !== row.current_revision) return json({ error: "invalid_document" }, 400);
  let bindings: CmsPageBindingsDocument | null;
  try { bindings = pageBindings(Object.hasOwn(body, "cmsBindings") ? body.cmsBindings : row.bindings_json ? JSON.parse(row.bindings_json) : null, submitted, row.path); }
  catch { return json({ error: "invalid_cms_bindings" }, 422); }
  const site = bindings ? await cmsSite(store, actor, row) : null;
  if (bindings && !site) return json({ error: "cms_bindings_unavailable" }, 409);
  const problems = bindings && site ? cmsPageBindingProblems(submitted, bindings, site.state.schema) : [];
  if (problems.length) return json({ error: "invalid_cms_bindings", problems }, 422);
  if (!store) return json({ error: "page_storage_unavailable" }, 503);
  const saved = await persistDraft(store, actor, row, submitted, bindings, site, shared);
  if (saved === "too_large") return json({ error: "invalid_document" }, 400);
  return saved ? json({ status: "saved", version: saved.version, revision: saved.revision }) : json({ status: "conflict" }, 409);
}

type DraftReceipt = { actorId: string; operationId: string; inputHash: string };
/** 版の復元で書く下書き。訳の元の版は、戻す版のものを引き継ぐ。 */
type DraftRestore = { readonly sourceRevision: number | null };
async function persistDraft(store: CmsStore, actor: ManagedActor, row: ManagedPageRow, submitted: PageDocument,
  bindings: CmsPageBindingsDocument | null, site: Site | null, shared?: SiteStylesVersion, receipt?: DraftReceipt, restore?: DraftRestore): Promise<EditingPageApplied | "too_large" | null> {
  const { db, bucket } = store;
  const revision = row.current_revision + 1, version = opaqueVersion(), stored = { ...submitted, revision };
  const sourcePublished = !restore && row.locale.split("-", 1)[0]!.toLowerCase() === "en" ? await db.prepare(`SELECT source.published_revision
      FROM managed_pages AS translated JOIN managed_pages AS source
        ON source.site_id = translated.site_id AND source.source_page_id = translated.source_page_id
       AND lower(substr(source.locale, 1, 2)) = 'ja'
     WHERE translated.site_id = ?1 AND translated.page_id = ?2 AND translated.locale = ?3 LIMIT 1`)
    .bind(row.site_id, row.page_id, row.locale).first<{ published_revision: number | null }>() : null;
  const sourceRevision = restore ? restore.sourceRevision : sourcePublished?.published_revision ?? null;
  const bindingsJson = bindings ? JSON.stringify(bindings) : null;
  const source = await storePageSource(bucket, stored, version, shared?.styles, shared?.componentLibrary);
  if (!source) return "too_large";
  if (new TextEncoder().encode((bindingsJson ?? "")).length > MAX_EDITOR_BODY) return "too_large";
  const result = { status: "applied", version, revision } as const;
  const receiptJson = receipt ? JSON.stringify({ ...result, documentKey: source.key, documentDigest: source.digest }) : null;
  const results = await db.batch([
    db.prepare(`UPDATE managed_pages SET current_version = ?1, current_revision = ?2, updated_at = unixepoch()
                 WHERE site_id = ?3 AND page_id = ?4 AND locale = ?5 AND current_version = ?6
                   AND (?8 IS NULL OR ?8 = COALESCE((SELECT json_extract(state_json, '$.schema.schemaRevision')
                     FROM managed_cms_state WHERE site_id = ?3), 'initial'))
                   AND (?12 IS NULL OR ?12 = (SELECT draft_version FROM managed_site_styles WHERE site_id = ?3))
                   AND (?9 IS NULL OR NOT EXISTS (SELECT 1 FROM managed_page_operations WHERE site_id = ?3 AND actor_id = ?9 AND operation_id = ?10))
                   AND EXISTS (SELECT 1 FROM sites AS s JOIN project_members AS member ON member.project_id = s.project_id
                                WHERE s.id = ?3 AND member.access_subject = ?7 AND member.role IN ('owner', 'editor')
                                  AND (?11 IS NULL OR member.role = 'owner' AND EXISTS (SELECT 1 FROM studio_cli_grants AS grant
                                    WHERE grant.site_id = ?3 AND grant.project_id = s.project_id AND grant.delegated_by_subject = ?7
                                      AND grant.client_id = ?11 AND grant.capability = 'pages.edit' AND (grant.expires_at IS NULL OR grant.expires_at > unixepoch()))))`)
      .bind(version, revision, row.site_id, row.page_id, row.locale, row.current_version, actor.subject, site?.state.schema.schemaRevision ?? null,
        receipt?.actorId ?? null, receipt?.operationId ?? null, actor.cliClientId ?? null, shared?.componentLibrary ? shared.version : null),
    db.prepare(`INSERT INTO managed_page_versions (site_id, page_id, locale, revision, document_json, kind, created_by_subject, bindings_json,
                                                     document_key, document_digest, link_index_json, source_revision)
                SELECT site_id, page_id, locale, ?2, '{}', ?12, ?3, ?7, ?8, ?9, ?10, ?11 FROM managed_pages
                 WHERE site_id = ?1 AND page_id = ?4 AND locale = ?5 AND current_version = ?6`)
      .bind(row.site_id, revision, actor.subject, row.page_id, row.locale, version, bindingsJson, source.key, source.digest, source.linkIndex, sourceRevision,
        restore ? "restore" : "save"),
    db.prepare(`INSERT INTO managed_site_audit (id, project_id, site_id, actor_subject, action, page_id)
                SELECT ?1, s.project_id, s.id, ?2, ?7, ?3 FROM sites AS s
                 WHERE s.id = ?4 AND EXISTS (SELECT 1 FROM managed_pages WHERE site_id = s.id AND page_id = ?3 AND locale = ?5 AND current_version = ?6)`)
      .bind(crypto.randomUUID(), actor.subject, row.page_id, row.site_id, row.locale, version, restore ? "page.restored" : "page.saved"),
    discardSupersededDraft(db, row, version),
    ...(receipt ? [db.prepare(`INSERT INTO managed_page_operations (site_id, actor_id, operation_id, input_hash, result_json)
      SELECT site_id, ?1, ?2, ?3, ?4 FROM managed_pages WHERE site_id = ?5 AND page_id = ?6 AND locale = ?7 AND current_version = ?8`)
      .bind(receipt.actorId, receipt.operationId, receipt.inputHash, receiptJson, row.site_id, row.page_id, row.locale, version)] : [])
  ]);
  if (!changed(results[0]) || !changed(results[1]) || !changed(results[2]) || receipt && !changed(results[4])) return null;
  return { ...result, document: stored };
}

const RESTORE_STYLES_MISMATCH = "この版は今の共通スタイル・共通部品・CMS の設定と合わないため、下書きに戻せません。";
const RESTORE_CMS_MISMATCH = "この版の CMS の結び付けが今の CMS の定義と合わないため、下書きに戻せません。";
/** 選んだ版を、新しい下書きの版にする。公開はしない（公開はサイトの公開で出す）。 */
async function restorePageDraft(store: CmsStore, actor: ManagedActor, row: ManagedPageRow,
  input: { readonly expectedVersion: string; readonly revision: number }): Promise<EditingPageRestoreResult> {
  if (input.expectedVersion !== row.current_version) return { status: "conflict" };
  const source = await store.db.prepare(`SELECT site_id, page_id, locale, revision, document_json, document_key, document_digest, bindings_json, source_revision
      FROM managed_page_versions WHERE site_id = ?1 AND page_id = ?2 AND locale = ?3 AND revision = ?4`)
    .bind(row.site_id, row.page_id, row.locale, input.revision).first<PageSourceRow & { bindings_json: string | null; source_revision: number | null }>();
  if (!source) return { status: "not_found" };
  const shared = (await readManagedSiteStyles(store, row.site_id)).draft;
  let document: PageDocument, bindings: CmsPageBindingsDocument | null;
  try {
    document = { ...(await readPageSource(store, source, shared.styles, shared.componentLibrary)), revision: row.current_revision };
    bindings = source.bindings_json === null ? null : pageBindings(JSON.parse(source.bindings_json), document, row.path);
  } catch { return { status: "invalid", message: RESTORE_STYLES_MISMATCH }; }
  const site = bindings ? await cmsSite(store, actor, row) : null;
  if (bindings && (!site || cmsPageBindingProblems(document, bindings, site.state.schema).length)) return { status: "invalid", message: RESTORE_CMS_MISMATCH };
  const saved = await persistDraft(store, actor, row, document, bindings, site, shared, undefined, { sourceRevision: source.source_revision });
  if (saved === "too_large") return { status: "invalid", message: "ページ本文がサイズ上限を超えています。" };
  if (!saved) return { status: "conflict" };
  return { status: "restored", snapshot: { document: saved.document, version: saved.version, editorState: { releases: await releases(store.db, row) },
    ...(bindings || acceptsCmsBindings(row) ? { cmsBindings: bindings } : {}) } };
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
  // styles の draft はサイトの公開で出す。styles だけの公開は無い。
  const styleStorage = managedSiteStylesAdapter(store, projectId);
  const load = (target: EditingPageTarget) => actor ? pageRow(db, projectId, siteId, target.pageId, target.locale) : Promise.resolve(null);
  let sharedRead: Promise<SiteStylesVersion> | undefined;
  const draftShared = () => sharedRead ??= readManagedSiteStyles(store, siteId).then(({ draft }) => draft);
  const doc = async (row: ManagedPageRow) => {
    const shared = await draftShared();
    return readPageSource(store, row, shared.styles, shared.componentLibrary);
  };
  const bindings = (row: ManagedPageRow, page: PageDocument) => row.bindings_json ? parseCmsPageBindings(JSON.parse(row.bindings_json), page) : null;
  return createPageEditingApi({
    pageCmsBindings: true,
    // ノードの名前（レイヤー名）は本文と一緒に保存・版の履歴に残り、公開の HTML には出ない（#708）。
    pageNodeNames: true,
    validationContext: async () => {
      const shared = await draftShared();
      return { blocks: managedBlockContracts, ...managedPageValidation(shared.styles, shared.componentLibrary) };
    },
    authenticate: async () => editingActor,
    async authorize(_editingActor, capability, scope) {
      if (scope.siteId !== siteId || !["pages.read", "pages.edit", "pages.history.read", "pages.publish", "assets.read", "site.settings.read", "site.settings.write"].includes(capability)) return false;
      actor = await actorFor(capability === "pages.history.read" && scope.sitePublicationHistory ? "pages.publish" : capability);
      if (!actor || !await memberAllowed(actor)) return false;
      return !(scope.livePreviewWrite || scope.siteScriptsWrite) || capability === "site.settings.write" && await ownerExists(actor.subject);
    },
    async resolveAssets(_editingActor, _siteId, references) {
      return store.resolveMigratedAssets(siteId, references);
    },
    async readPage(_editingActor, target) {
      const row = await load(target);
      if (!row) return null;
      const document = await doc(row), shared = await draftShared();
      return { document, version: row.current_version, editorState: { releases: await releases(db, row) },
        ...(shared.componentLibrary ? { componentsVersion: shared.version } : {}),
        ...(acceptsCmsBindings(row) ? { cmsBindings: bindings(row, document) } : {}) };
    },
    async savePage(_editingActor, target, expectedVersion, submitted) {
      const row = await load(target);
      if (!row || !actor || row.current_version !== expectedVersion || row.current_revision !== submitted.revision) return { status: "conflict" };
      const current = bindings(row, submitted), site = current ? await cmsSite(store, actor, row) : null;
      if (current && (!site || cmsPageBindingProblems(submitted, current, site.state.schema).length)) return { status: "conflict" };
      const saved = await persistDraft(store, actor, row, submitted, current, site, await draftShared());
      if (saved === "too_large") return { status: "conflict" };
      return saved ? { status: "saved", version: saved.version, document: saved.document } : { status: "conflict" };
    },
    async listPageHistory(_editingActor, target, cursor) {
      const row = await load(target);
      return row ? pageRevisionHistory(db, row, cursor) : null;
    },
    async readPageHistoryRevision(_editingActor, target, id) {
      const row = await load(target);
      const history = row ? await pageRevision(db, row, id, store, await draftShared()) : null;
      return history && "document" in history ? history : null;
    },
    async readPageCatalog() {
      const catalog = await pageCatalog(db, siteId);
      return { version: catalog.version, pages: catalog.pages.map(({ version: _version, ...page }) => page) };
    },
    async readPublicationChanges() {
      if (!actor) return null;
      return (await managedPublicationSnapshot(store, actor, projectId, siteId))?.changes ?? null;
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
      return publishManagedPages(store, actor, projectId, siteId, publicOrigin, input) as Promise<EditingSitePublishResult>;
    },
    async prepareSitePublicationPreview(_editingActor, requestedSiteId, input) {
      const origin = parseLivePreviewOrigin(options.livePreviewOrigin), secret = options.livePreviewSecret;
      if (!publicOrigin || !actor || requestedSiteId !== siteId || !origin || !secret) return { status: "conflict" };
      const registration = await managedRegistration(db, projectId, siteId);
      if (!registration) return { status: "conflict" };
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      return publishManagedPages(store, actor, projectId, siteId, publicOrigin, input,
        { kind: "create", origin, secret, slug: registration.slug, id }) as Promise<EditingSitePublicationPreviewResult | EditingSitePublishResult>;
    },
    async changePageNow(_editingActor, _siteId, expectedVersion, change) {
      if (!actor) return { status: "invalid" };
      const result = await changePageOnce(store, actor, projectId, siteId, expectedVersion, change);
      if (result.status === "unavailable") throw new Error("managed page storage unavailable");
      return result.status === "invalid" ? { status: "invalid", field: result.field, reason: result.reason } : result;
    },
    async restorePageRevision(_editingActor, target, input) {
      if (!actor || target.siteId !== siteId) return { status: "conflict" };
      const row = await load(target);
      if (!row) return { status: "not_found" };
      return restorePageDraft(store, actor, row, input);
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
        const shared = await draftShared();
        const document = await readPageSourceObject(store.bucket, {
          site_id: target.siteId, page_id: target.pageId, locale: target.locale, revision: applied.revision
        }, documentKey, documentDigest, shared.styles, shared.componentLibrary);
        return { ...applied, document };
      };
      const row = await load(target);
      if (!row || !actor) return { status: "not_found" };
      const repeated = await lookup();
      if (repeated) return repeated;
      const document = await doc(row), site = await cmsSite(store, actor, row), shared = await draftShared();
      const proposed = transaction.prepare({ document, version: row.current_version, componentsVersion: shared.version, ...(site ? { cmsBindings: bindings(row, document) } : {}) },
        { blocks: managedBlockContracts, ...managedPageValidation(shared.styles, shared.componentLibrary), ...(site ? { cmsSchema: site.state.schema, cmsPagePath: row.path } : {}) });
      if (proposed.status !== "ready") return proposed;
      let sidecar: CmsPageBindingsDocument | null;
      try { sidecar = pageBindings(proposed.cmsBindings ?? null, proposed.document, row.path); }
      catch { return { status: "validation_failed", index: Math.max(0, proposed.journal.input.operations.length - 1), reason: "詳細ページの URL を設定してください。" }; }
      if (!store) return { status: "not_found" };
      let result: Awaited<ReturnType<typeof persistDraft>>;
      try {
        assertPersistableStyles({ document: proposed.document, siteStyles: shared.styles, ...(shared.componentLibrary ? { componentLibrary: shared.componentLibrary } : {}) });
        result = await persistDraft(store, actor, row, proposed.document, sidecar, sidecar ? site : null, shared, receipt);
      } catch (error) {
        if (error instanceof DocumentValidationError) return { status: "validation_failed", index: Math.max(0, proposed.journal.input.operations.length - 1), reason: error.message };
        throw error;
      }
      if (result === "too_large") return { status: "validation_failed", index: Math.max(0, proposed.journal.input.operations.length - 1), reason: "ページ本文がサイズ上限を超えています。" };
      return result ?? await lookup() ?? { status: "conflict" };
    } },
    siteStyles: {
      read: async (_editingActor, targetSiteId) => actor ? styleStorage.read(actor, targetSiteId) : null,
      edit: async (_editingActor, targetSiteId, input) => actor
        ? styleStorage.edit(actor, targetSiteId, input) : { status: "conflict" }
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
  /** 下書きから公開するページの、読んだときの版。null のページ（公開中の版で描き直すだけ）は版を条件にせず、公開記録が変わっていないことを確かめる。 */
  readonly expectedVersion: string | null;
  readonly expectedPublicationId: string | null;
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
  /** 公開する転送一覧の版。転送一覧を公開するときだけ、読んだときの版のままであることを確かめる。 */
  readonly redirectVersion?: string;
  readonly prepared: { readonly expectedVersion: string; readonly expectedManifestKey: string | null;
    readonly manifestVersion: string; readonly manifestKey: string;
    readonly changedPaths: readonly string[];
    readonly expectedPolicyVersion: string; readonly expectedDomainVersion: string; readonly expectedSiteStyleDraftVersion: string;
    readonly expectedSiteStylePublishedVersion: string; readonly siteStylesVersion: string; readonly publishSiteStyles: boolean };
  readonly writes: readonly ManagedPagePublicationWrite[];
  /** CMS の定義の変更を出すときの、CMS の release の確定（条件と文）と、この公開で作る release の ID。 */
  readonly cms?: { readonly commit: CmsReleaseCommit; readonly releaseIds: readonly string[] };
}): Promise<boolean> {
  const { store, actor, siteId, projectId, catalogVersion, redirectVersion, prepared, writes, cms } = input, { db } = store;
  if (new Set(writes.map(({ row }) => `${row.page_id}\u0000${row.locale}`)).size !== writes.length) return false;
  const client = actor.cliClientId ?? null;
  const access: PublicationSql = (bind) => pagePublishAccess(bind(siteId), bind(projectId), bind(actor.subject), bind(client));
  const siteGates = [publicationGates.siteVersions(siteId, { catalog: catalogVersion, policy: prepared.expectedPolicyVersion,
    domain: prepared.expectedDomainVersion, ...(redirectVersion === undefined ? {} : { redirect: redirectVersion }) }),
  publicationGates.project(siteId, projectId), access, ...cms?.commit.gates ?? []];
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
    // 下書きから描くページの無い公開。スタイルの文と pointer が、それぞれ切り替える前の状態を確かめる。
    const commit = publicationCommitStatements(db, { ...pointer, gates: siteGates, before: [publishStyles], committed: [committedStyles],
      after: cms?.commit.after ?? [] });
    const { committed, results } = await commitPublication(store, commit);
    return committed && (!cms || changed(results[commit.after]));
  }
  const entries = writes.map((write) => ({
    auditId: crypto.randomUUID(), pageId: write.row.page_id, locale: write.row.locale, expectedVersion: write.expectedVersion,
    expectedPublicationId: write.expectedPublicationId,
    sourceRevision: write.sourceRevision, revision: write.revision, action: write.action, auditAction: write.auditAction,
    publicationId: write.publicationId, cmsReleaseId: write.cmsReleaseId, cmsSchemaRevision: write.cmsSchemaRevision,
    publishedPath: write.publishedPath, artifactKey: write.artifactKey, artifactDigest: write.artifactDigest,
    manifestKey: prepared.manifestKey, contentType: write.artifactKey ? "text/html; charset=utf-8" : null,
    contentSecurityPolicy: write.contentSecurityPolicy, updateCurrent: write.updateCurrent,
    currentVersion: write.currentVersion ?? null, copy: write.copy ?? null
  }));
  const payload = JSON.stringify(entries), expectedCount = entries.length, nextCatalogVersion = `catalog.${opaqueVersion()}`;
  // 下書きから公開するページは読んだときの版のまま、ほかのページは公開記録が読んだときのままで、公開する版と CMS release がある。
  // 公開中の版で描き直すだけのページは、そのページの下書きの保存と競合しない。
  const pagesGate: PublicationSql = (bind) => `${bind(expectedCount)} = (SELECT count(*) FROM json_each(${bind(payload)}) AS expected
      JOIN managed_pages AS candidate ON candidate.site_id = ${bind(siteId)}
        AND candidate.page_id = json_extract(expected.value, '$.pageId') AND candidate.locale = json_extract(expected.value, '$.locale')
      WHERE (candidate.current_version = json_extract(expected.value, '$.expectedVersion')
          OR json_extract(expected.value, '$.expectedVersion') IS NULL
            AND candidate.published_publication_id IS json_extract(expected.value, '$.expectedPublicationId'))
        AND (json_extract(expected.value, '$.cmsReleaseId') IS NULL OR EXISTS (
          SELECT 1 FROM managed_cms_releases WHERE site_id = candidate.site_id AND release_id = json_extract(expected.value, '$.cmsReleaseId'))
          OR json_extract(expected.value, '$.cmsReleaseId') IN (SELECT value FROM json_each(${bind(JSON.stringify(cms?.releaseIds ?? []))})))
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
    // CMS の state の切替を最初に置く（pointer が切り替わったときだけ効く）。
    after: [...cms?.commit.after ?? [],
      ...writes.flatMap((write) => write.copy && write.currentVersion ? [discardSupersededDraft(db, write.row, write.currentVersion)] : [])]
  });
  const { committed, results } = await commitPublication(store, commit);
  return committed && (!cms || changed(results[commit.after])) && results[commit.audit!]?.meta?.changes === expectedCount && changed(results[commit.before])
    && results[commit.before + 2]?.meta?.changes === expectedCount && results[commit.before + 3]?.meta?.changes === expectedCount
    && changed(results[commit.before + 4]);
}

type ManagedPublicationCandidate = {
  readonly project_id: string; readonly site_id: string; readonly slug: string; readonly public_domain: string | null;
  readonly public_path_prefix: string | null;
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

type ManagedPublicationSnapshot = {
  readonly version: string; readonly publicationVersion: string; readonly manifestKey: string | null;
  readonly catalogVersion: string; readonly policyVersion: string; readonly domainVersion: string; readonly redirectVersion: string;
  readonly policyJson: string; readonly siteName: string;
  readonly manifest: PublishedSiteManifest | null; readonly pages: readonly ManagedPublicationCandidate[];
  /** 公開中の版。公開中のページ・CMS release・共通スタイル・転送の版はここから読む。 */
  readonly published: PublishedEdition;
  /** 取込で確定しただけで、まだ描いていないページ。次のサイトの公開と移行の公開で描く。 */
  readonly importConfirmed: ReadonlyMap<string, PublishedPage>;
  readonly styles: Awaited<ReturnType<typeof readManagedSiteStyles>>;
  readonly publishedStyleVersion: string;
  /** 今（下書き）の CMS の定義の版。CMS の無い Site は null。 */
  readonly cmsSchemaRevision: string | null;
  /** 公開中の CMS release のどれかが、今の CMS の定義と違う版で作られている（定義の変更が未公開）。 */
  readonly cmsSchemaChanged: boolean;
  readonly changes: EditingPublicationChanges;
};

type PublicationSiteState = {
  readonly version: string; readonly manifest_key: string | null; readonly page_catalog_version: string;
  readonly public_policy_json: string; readonly public_policy_version: string; readonly public_domain_version: string;
  readonly redirect_version: string; readonly site_name: string;
};

/** 公開の CAS に使う pointer と、Site の目録・共通設定・ドメイン・転送の一覧の版。 */
function publicationSiteState(db: ManagedD1, siteId: string, projectId: string): Promise<PublicationSiteState | null> {
  return db.prepare(`SELECT state.version, state.manifest_key, ms.page_catalog_version, ms.public_policy_json,
      ms.public_policy_version, ms.public_domain_version, ms.redirect_version, s.name AS site_name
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

/** 公開中の版と、サイトの公開が出す未公開の変更の一覧。CMS の項目は項目ごとに公開するので含めない。CMS の定義の変更は含める。 */
async function managedPublicationSnapshot(store: CmsStore, actor: ManagedActor, projectId: string, siteId: string): Promise<ManagedPublicationSnapshot | null> {
  const { db } = store;
  const registration = await managedMemberRegistration(db, actor, projectId, siteId);
  if (!registration) return null;
  const state = await publicationSiteState(db, siteId, projectId);
  if (!state) return null;
  const pageResult = await db.prepare(`SELECT s.project_id, mp.site_id, ms.slug, ${PRIMARY_DOMAIN} AS public_domain, ${PRIMARY_PATH_PREFIX} AS public_path_prefix,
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
    else if (page.current_revision !== publishedPage.revision || publishedPage.title !== undefined && page.title !== publishedPage.title) reason = "draft";
    if (reason) changes.push({ kind: "page", target: { siteId, pageId: page.page_id, locale: page.locale }, title: page.title, path: page.path, reason });
  }
  if (published.publicPolicyVersion !== state.public_policy_version) {
    changes.push({ kind: "shared", id: "public-policy", label: "サイト共通設定", appliesToAllPages: true });
  }
  if (published.publicDomainVersion !== state.public_domain_version) {
    changes.push({ kind: "shared", id: "public-domain", label: "公開ドメイン", appliesToAllPages: true });
  }
  if (publishedStyleVersion !== styles.draft.version) {
    const label = siteStylesPublicationLabel(styles.draft);
    changes.push({ kind: "shared", id: "site-styles", label, appliesToAllPages: true });
  }
  if (published.redirectVersion !== state.redirect_version) {
    changes.push({ kind: "shared", id: "redirects", label: "転送", appliesToAllPages: true });
  }
  // CMS の定義を変えた後は、公開中の CMS の項目を新しい定義で作り直す（サイトの公開に含める。#528）。
  const cmsSchema = await db.prepare("SELECT json_extract(state_json, '$.schema.schemaRevision') AS schema_revision FROM managed_cms_state WHERE site_id = ?1")
    .bind(siteId).first<{ schema_revision: string | null }>();
  const cmsSchemaRevision = cmsSchema?.schema_revision ?? null;
  const cmsSchemaChanged = cmsSchemaRevision !== null && published.cmsReleases.size > 0
    && (await publishedCmsSnapshots(store, siteId, published)).some((snapshot) => snapshot.schema.schemaRevision !== cmsSchemaRevision);
  if (cmsSchemaChanged) changes.push({ kind: "shared", id: "cms-schema", label: "CMS の定義", appliesToAllPages: true });
  const version = `changes.${await digest({ publicationVersion: state.version, manifestKey: state.manifest_key,
    catalogVersion: state.page_catalog_version, policyVersion: state.public_policy_version, domainVersion: state.public_domain_version,
    redirectVersion: state.redirect_version, styleDraftVersion: styles.draft.version, stylePublishedVersion: styles.published.version, cmsSchemaRevision,
    pages: pageResult.results.map(({ page_id, locale, current_version, current_revision, published_revision, path, visibility }) =>
      [page_id, locale, current_version, current_revision, published_revision, path, visibility]) })}`;
  return { version, publicationVersion: state.version, manifestKey: state.manifest_key,
    catalogVersion: state.page_catalog_version, policyVersion: state.public_policy_version, domainVersion: state.public_domain_version,
    redirectVersion: state.redirect_version, policyJson: state.public_policy_json, siteName: state.site_name,
    manifest: published.manifest, pages: pageResult.results, published, importConfirmed, styles, publishedStyleVersion, cmsSchemaRevision, cmsSchemaChanged,
    changes: { version, changes } };
}

function publicationSourceKey(pageId: string, locale: string, revision: number): string {
  return `${pageId}\u0000${locale}\u0000${revision}`;
}

/** ページの版の digest（保存した文書の bytes と結び付け）。公開は route の入力として記録し、同じなら描かない。 */
async function publicationSourceDigest(source: { readonly document_digest: string | null; readonly document_json: string; readonly bindings_json: string | null }) {
  return sha256Text(JSON.stringify([source.document_digest ?? await sha256Text(source.document_json), source.bindings_json]));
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

export function privateLivePreviewHtml(html: string, fontStylesheet?: { readonly css: string } | null,
  options: { readonly preserveFontLink?: boolean; readonly scriptPrefix?: string } = {}): string {
  const allowedScript = options.scriptPrefix ? new RegExp(`^${options.scriptPrefix.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}/_niho/scripts/[a-f0-9]{64}\\.js$`, "u") : null;
  let result = html
    .replace(/<script\b([^>]*)>[\s\S]*?<\/script\s*>/giu, (tag, attributes: string) => {
      const source = /\bsrc\s*=\s*["']([^"']+)["']/iu.exec(attributes)?.[1];
      return source && allowedScript?.test(source) && /\btype\s*=\s*["']module["']/iu.test(attributes) ? tag : "";
    })
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/giu, '<div role="status">公開内容のプレビューでは埋め込みを表示しません。</div>')
    // 地図を描くプログラムは読み込まないので、空の枠にしない。
    .replace(/(<(div|section)\b[^>]*\bdata-nw-cms-map="[^"]*"[^>]*>)(<\/\2>)/gu, '$1<span role="status">公開内容のプレビューでは地図を表示しません。</span>$3')
    .replace(/<form\b[^>]*>/giu, '<div aria-disabled="true">')
    .replace(/<\/form\s*>/giu, "</div>")
    .replace(/<(input|select|textarea|button)\b(?![^>]*\bdisabled\b)/giu, "<$1 disabled")
    .replace(/<link\b(?=[^>]*\brel\s*=\s*["'](?:canonical|alternate)["'])[^>]*>/giu, "")
    .replace(/<meta\b(?=[^>]*\bproperty\s*=\s*["']og:url["'])[^>]*>/giu, "")
    .replace(/<meta\b(?=[^>]*\bname\s*=\s*["']google-site-verification["'])[^>]*>/giu, "")
    .replace(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][\s\S]*?<\/script\s*>/giu, "");
  if (!options.preserveFontLink) result = result.replace(/<link\b[^>]*href\s*=\s*["'][^"']*\/_niho\/fonts\.css["'][^>]*>/iu,
    fontStylesheet?.css ? "<style>" + fontStylesheet.css + "</style>" : "");
  return result;
}

export function privateLivePreviewContentSecurityPolicy(origin: string, prefix: string, allowSiteScripts = false): string {
  return `default-src 'none'; script-src ${allowSiteScripts ? `${origin}${prefix}/_niho/scripts/` : "'none'"}; style-src 'unsafe-inline' https:; img-src https: data:; media-src https:; font-src https: data:; frame-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

function livePreviewHtmlResponse(html: string, origin: string, prefix: string): Response {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Security-Policy": privateLivePreviewContentSecurityPolicy(origin, prefix,
      /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["'][^"']*\/_niho\/scripts\/[a-f0-9]{64}\.js["']/iu.test(html)),
    "Content-Type": "text/html; charset=utf-8",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow"
  });
  return new Response(html, { status: 200, headers });
}

/** プレビューの閲覧は Studio にログインしない。Site の owner として読む。 */
async function previewOwner(db: ManagedD1, siteId: string, slug: string): Promise<{ readonly projectId: string; readonly actor: ManagedActor } | null> {
  const owner = await db.prepare(`SELECT site.project_id, member.access_subject, member.email
    FROM sites AS site JOIN project_members AS member ON member.project_id = site.project_id
    JOIN managed_sites AS managed ON managed.site_id = site.id
    WHERE site.id = ?1 AND managed.slug = ?2 AND member.role = 'owner'
    ORDER BY member.access_subject LIMIT 1`).bind(siteId, slug)
    .first<{ readonly project_id: string; readonly access_subject: string; readonly email: string }>();
  return owner && { projectId: owner.project_id, actor: { subject: owner.access_subject, email: owner.email, cli: false } };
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
  const owner = await previewOwner(store.db, siteId, slug);
  if (!owner) return null;
  const { actor, projectId } = owner;
  const edition = await managedPublicationSnapshot(store, actor, projectId, siteId);
  if (!edition) return null;
  const { styles, componentLibrary } = edition.styles.draft;
  // スクリプトは下書きのスタイルだけで決まる。CMS の snapshot やページの source を読む前に返す。
  const scriptRequest = /^\/_niho\/scripts\/([a-f0-9]{64})\.js$/u.exec(path);
  if (scriptRequest) {
    const script = styles.scripts?.find(({ sha256, pages }) => sha256 === scriptRequest[1]
      && (pages === undefined || edition.pages.some(({ page_id }) => pages.includes(page_id))));
    if (!script) return null;
    const object = await store.bucket.get(siteScriptObjectKey(siteId, script.sha256));
    if (!object) return null;
    const headers = new Headers({ "Cache-Control": "private, max-age=31536000, immutable", "Content-Type": "text/javascript; charset=utf-8",
      "ETag": `"${script.sha256}"`, "X-Content-Type-Options": "nosniff" });
    return new Response(await object.arrayBuffer(), { headers });
  }
  const cmsSite = await store.site({ projectId, siteId, actor: { id: actor.subject, cli: false } }, "cms.read");
  const currentSources = await managedPublicationSources(store.db, siteId, edition.pages.map(({ page_id, locale, current_revision }) =>
    ({ pageId: page_id, locale, revision: current_revision })));
  const cmsSnapshots = cmsSite ? await managedLivePreviewCmsSnapshots(store, cmsSite, edition.published.cmsReleases) : [];
  const cmsByLocale = new Map(cmsSnapshots.map((snapshot) => [snapshot.locale, snapshot]));
  const policy = readManagedPublicPolicy(JSON.parse(edition.policyJson), origin);
  const safePolicy: ManagedPublicPolicy = { ...policy, frameOrigins: [], scriptOrigins: [], connectOrigins: [],
    seo: { ...policy.seo, ga4MeasurementId: null, robotsPolicy: "noindex" } };
  const targets: ManagedPagePublicationTarget[] = [];
  for (const page of edition.pages) {
    const source = currentSources.get(publicationSourceKey(page.page_id, page.locale, page.current_revision));
    if (!source) continue;
    const identity = { siteId, pageId: page.page_id, locale: page.locale };
    const sourceDocument = () => source.document_key === null
      ? readPageSource(store, source, styles, componentLibrary)
      : source.document_digest ? readPageSourceObject(store.bucket, source, source.document_key, source.document_digest, styles, componentLibrary)
        : Promise.reject(new Error("managed page source unavailable"));
    const parsedBindings = source.bindings_json ? parseCmsPageBindings(JSON.parse(source.bindings_json), identity) : null;
    const cmsSnapshot = cmsByLocale.get(page.locale) ?? null;
    targets.push({ ...identity, path: parsedBindings?.detail ? cmsDetailBasePath(parsedBindings.detail, page.path) : page.path,
      title: page.title, sourceRevision: page.current_revision, source: await publicationSourceDigest(source), public: true,
      ...(parsedBindings ? { bindings: parsedBindings } : {}), ...(cmsSnapshot ? { cmsSnapshot } : {}),
      readDocument: sourceDocument });
  }
  const detailRoutes = managedCmsDetailRoutes(targets);
  const assetSources = await store.publicationAssets(siteId);
  const cmsStatic = cmsSnapshots.length ? await prepareManagedCmsStaticRoutes({ snapshots: cmsSnapshots, previousRoutes: [], origin, prefix,
    siteName: edition.siteName, policy: safePolicy, detailRoutes, assets: assetSources, assetOrigin: store.publicOrigin,
    imageResizeOrigin: store.imageResizeOrigin }) : null;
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
        if (validatePagePath(itemPath) === null) pageAlternates.push({ pageId: "cms_" + item.itemId, locale: item.locale, path: itemPath, noindex: true,
          title: typeof itemTitle === "string" && itemTitle ? itemTitle : item.itemId });
      }
    } else pageAlternates.push({ pageId: target.pageId, locale: target.locale, path: target.path, title: target.title, noindex: true });
  }
  const cmsAlternates: ManagedPageAlternate[] = (cmsStatic?.pages ?? []).map((page) => ({ pageId: "cms_" + page.locale, locale: page.locale, path: page.path,
    title: page.title ?? page.path, noindex: true }));
  const alternates = [...pageAlternates, ...cmsAlternates];
  const catalog = new PublicationCatalog(alternates, cmsStatic?.pages ?? []);
  const pageInputs = new PublicationInputs({ origin, prefix, siteName: edition.siteName, policy: safePolicy,
    styles: { version: edition.styles.draft.version, styles }, assets: assetSources, assetOrigin: store.publicOrigin,
    imageResizeOrigin: store.imageResizeOrigin, snapshots: cmsSnapshots, catalog, ...(cmsStatic ? { cmsRoute: cmsStatic.route, cmsItemDetailPath: cmsStatic.itemDetailPath } : {}) });
  // 項目の URL を持つテンプレートのうち、その項目を表すもの（同じコレクションで絞り込みに合う）だけを選ぶ。
  // 同じ言語の CMS は全コレクションの項目を持つので、別のコレクションのテンプレートを選ぶと項目が見つからず 404 になる。
  const detailRoute = targets.flatMap((candidate) => {
    const detail = candidate.bindings?.detail;
    if (!detail || !candidate.cmsSnapshot) return [];
    return candidate.cmsSnapshot.items.flatMap((item) => matchesCmsPageDetailItem(detail, item)
      && candidate.path + "/" + String(item.values[detail.slugFieldId]) === path
      && detailRoutes.items.get(managedCmsItemRouteKey(candidate.locale, item.collectionId, item.itemId)) === path ? [{ target: candidate, item }] : []);
  }).sort((left, right) => left.target.pageId.localeCompare(right.target.pageId))[0];
  const target = targets.find((candidate) => !candidate.bindings?.detail && candidate.path === path) ?? detailRoute?.target;
  if (target) {
    const source = currentSources.get(publicationSourceKey(target.pageId, target.locale, target.sourceRevision));
    if (!source) return null;
    let document = await target.readDocument();
    if (componentLibrary && Object.keys(componentUsage(document, componentLibrary)).length)
      document = resolvePageDocument(document, componentLibrary, managedBlockContracts, styles).document;
    const reader = pageInputs.reader(target.cmsSnapshot ?? null);
    let cmsArticle: ReturnType<typeof cmsDetailArticle> | undefined;
    if (target.bindings) {
      if (!target.cmsSnapshot) return null;
      const detail = target.bindings.detail;
      const slugValue = detail && detailRoute ? detailRoute.item.values[detail.slugFieldId] : "";
      if (detail && (typeof slugValue !== "string" || !liveDetailSlug.test(slugValue))) return null;
      const cmsSource = reader.cmsSource();
      const projected = resolveCmsPageBindings(document, target.bindings, cmsSource, {
        blocks: managedBlockContracts, page: managedPageValidation(styles, componentLibrary), richText: cmsRichTextProjection({ released: false }),
        richTextText: cmsRichTextText({ released: false }), ...(detail ? { detail: { slug: slugValue as string } } : {})
      });
      if (!projected) return null;
      document = projected;
      if (detail) cmsArticle = cmsDetailArticle(target.bindings, cmsSource, { slug: slugValue as string });
    }
    document = livePreviewDocument(composeSiteFrame(document, styles.frame));
    const references = [...uniqueAssetReferences(document), ...studioAssetReferencesInUrls(documentResourceUrls(document.body), store.publicOrigin)];
    const rendered = await renderManagedPage({ document, policy: safePolicy, origin, prefix, path, alternatePath: path, publicPath: prefix + path,
      siteName: edition.siteName, embeds: [], assets: reader.pageAssets(references), imageResizeOrigin: store.imageResizeOrigin,
      siteStyles: styles, forceNoindex: true, catalog: reader, inputs: reader,
      ...(target.bindings?.detail ? { cmsDetailItem: true, richTextNodeIds: cmsRichTextContainerIds(target.bindings) } : {}),
      ...(cmsArticle ? { cmsArticle } : {}), forms: [], siteScripts: siteScriptsForPage(styles.scripts, target.pageId), replacesContentSecurityPolicy: true });
    return livePreviewHtmlResponse(privateLivePreviewHtml(rendered.html, rendered.fontStylesheet, { scriptPrefix: prefix }), origin, prefix);
  }
  if (cmsStatic) {
    // 汎用の詳細（`/cms/…`）は、公開と同じく詳細テンプレートのページへ転送する（下書きの項目も）。
    const moved = cmsStatic.redirects.find(({ fromPath }) => fromPath === path);
    if (moved) return new Response(null, { status: 302, headers: { "Cache-Control": "no-store", "Location": prefix + moved.toPath } });
    const directCms = await prepareManagedCmsStaticRoutes({ snapshots: cmsSnapshots, previousRoutes: [], includeRoute: (route) => route.path === path,
      origin, prefix, siteName: edition.siteName, policy: safePolicy, detailRoutes,
      rewriteInternalLinks: true, assets: assetSources, assetOrigin: store.publicOrigin, imageResizeOrigin: store.imageResizeOrigin });
    for await (const route of directCms.renderRoutes()) {
      if (route.path === path && typeof route.html === "string") {
        const scripts = siteScriptsForPage(styles.scripts, route.pageId);
        const tags = scripts.map(({ sha256 }) => `<script type="module" src="${prefix}/_niho/scripts/${sha256}.js"></script>`).join("");
        const html = tags && route.html.includes("</body>") ? route.html.replace("</body>", `${tags}</body>`) : route.html;
        return livePreviewHtmlResponse(privateLivePreviewHtml(html, undefined, { scriptPrefix: prefix }), origin, prefix);
      }
    }
  }
  return null;
}

const cmsReleaseIds = (snapshots: readonly CmsReleaseSnapshot[]) => Object.fromEntries(snapshots.map(({ locale, releaseId }) => [locale, releaseId]));

/** 公開中の版が使う言語ごとの CMS release。 */
async function publishedCmsSnapshots(store: CmsStore, siteId: string, published: PublishedEdition) {
  return Promise.all([...published.cmsReleases.values()].map((id) => store.snapshot(siteId, id)));
}

/** 公開中の版が使う、その言語の CMS release と、その release を公開した日時。 */
export async function managedCmsPublicationBase(store: CmsStore, siteId: string, locale: string) {
  const published = await readPublishedEdition(store, siteId);
  const releaseId = published.cmsReleases.get(locale);
  const released = releaseId ? await store.db.prepare("SELECT released_at FROM managed_cms_releases WHERE site_id = ?1 AND release_id = ?2")
    .bind(siteId, releaseId).first<{ released_at: number }>() : null;
  return { version: published.version, edition: published, snapshot: releaseId ? await store.snapshot(siteId, releaseId) : null,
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

/** 選択ページが、まだ公開していない共通 token・文字スタイル・書体を必要としていないかを調べる。 */
function unpublishedSiteStyleDependencies(document: PageDocument, draft: SiteStyles, published: SiteStyles): string[] {
  const dependencies = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== "object") return;
    if ("token" in value && typeof value.token === "string" && !Object.hasOwn(document.tokens, value.token)
      && Object.hasOwn(draft.tokens ?? {}, value.token) && !Object.hasOwn(published.tokens ?? {}, value.token)) dependencies.add(`token「${value.token}」`);
    for (const entry of Object.values(value)) visit(entry);
  };
  visit(document.body); visit(document.textStyles);
  const nodes = (list: readonly PageNode[]): void => { for (const node of list) {
    if (node.type === "text") continue;
    const name = node.style?.textStyle;
    if (name && !Object.hasOwn(document.textStyles ?? {}, name) && Object.hasOwn(draft.textStyles ?? {}, name)
      && !Object.hasOwn(published.textStyles ?? {}, name)) dependencies.add(`文字スタイル「${name}」`);
    if (node.type === "element") nodes(node.children);
  } };
  nodes(document.body);
  const draftFonts = new Set((draft.fonts ?? []).map(({ family }) => family.toLowerCase()));
  const publishedFonts = new Set((published.fonts ?? []).map(({ family }) => family.toLowerCase()));
  for (const family of usedFontFamilies(document, draft)) if (draftFonts.has(family) && !publishedFonts.has(family)) dependencies.add(`書体「${family}」`);
  return [...dependencies].slice(0, 5);
}

function siteStylesPublicationLabel(shared: SiteStylesVersion): string {
  return shared.componentLibrary ? "サイト共通スタイル・共通の枠・部品ライブラリ" : "サイト共通スタイルと共通の枠";
}

/** 部品を置いたページは、単独公開でも公開中の部品で同じ文書を展開できることを確かめる。 */
function compatibleWithPublishedComponents(document: PageDocument, published: SiteStylesVersion): boolean {
  if (!walkNodes(document).some(({ node }) => node.type === "instance")) return true;
  try { parsePageDocument(document, managedBlockContracts, managedPageValidation(published.styles, published.componentLibrary)); return true; }
  catch { return false; }
}

function publicationAffectedPaths(input: { readonly current: PublishedSiteManifest | null; readonly next: readonly ManagedPublicationRouteCandidate[];
  readonly selected: ReadonlySet<string>; readonly selectedShared: ReadonlySet<string>;
  readonly redirects: readonly ManagedSiteRedirect[] }): string[] {
  const affected = new Set<string>();
  const routes: readonly (ManagedPublicationRouteCandidate & Pick<PublishedRoute, "inputs">)[] = [...(input.current?.routes ?? []), ...input.next];
  const allPages = [...input.selectedShared].some((id) => id === "public-policy" || id === "public-domain" || id === "site-styles");
  if (allPages) for (const route of routes) affected.add(route.path);
  if (input.selectedShared.has("cms-schema")) for (const route of routes) {
    if (route.cmsReleaseId || route.pageId.startsWith("cms_")) affected.add(route.path);
  }
  const selectedTargets = [...input.selected].map((key) => {
    const [pageId = "", locale = ""] = key.split("\u0000");
    const paths = routes.filter((route) => route.pageId === pageId && route.locale === locale).map(({ path }) => path);
    return { pageId, locale, paths };
  });
  for (const target of selectedTargets) {
    for (const path of target.paths) affected.add(path);
    for (const route of routes) {
      const names = route.inputs?.names ?? [];
      if (names.some((name) => name === `catalog-page:${target.pageId}:${target.locale}`
        || target.paths.some((path) => name === `catalog-identity:${localizedPathIdentity(target.locale, path)}`
          || name === `catalog-link:${route.locale}:${path}` || name === `catalog-path:${route.locale}:${path}`))) {
        affected.add(route.path);
      }
    }
  }
  const previous = new Map((input.current?.redirects ?? []).map(({ fromPath, toPath }) => [fromPath, toPath]));
  const next = new Map(input.redirects.map(({ fromPath, toPath }) => [fromPath, toPath]));
  for (const [path, destination] of previous) if (next.get(path) !== destination) affected.add(path);
  for (const [path, destination] of next) if (previous.get(path) !== destination) affected.add(path);
  return [...affected].sort();
}

/** 定義の変更で移せなかった値の、言語・項目・欄の名前つきの理由（サイトの公開の 422）。 */
function cmsSchemaPublicationFailure(site: Site, published: readonly CmsReleaseSnapshot[], problems: readonly CmsSchemaPublicationProblem[]): EditingSitePublishResult {
  const describe = (problem: CmsSchemaPublicationProblem) => {
    const collection = site.state.schema.collections.find(({ id }) => id === problem.collectionId)
      ?? published.flatMap(({ schema }) => schema.collections).find(({ id }) => id === problem.collectionId);
    const item = published.find(({ locale }) => locale === problem.locale)?.items.find((entry) => entry.collectionId === problem.collectionId && entry.itemId === problem.itemId);
    const title = collection && item && collection.titleField ? item.values[collection.titleField] : undefined;
    const field = collection?.fields.find(({ fieldId }) => fieldId === problem.fieldId)?.label;
    const language = problem.locale === site.state.locale ? "" : `（${problem.locale}）`;
    const target = [collection ? `「${collection.label}」` : "", problem.itemId ? `の「${typeof title === "string" && title ? title : problem.itemId}」` : "",
      field ? `の「${field}」` : ""].join("");
    return `${target}${language}${target ? "：" : ""}${problem.message}`;
  };
  return { status: "invalid", reason: `CMS の定義の変更を、公開中の項目に移せません。${problems[0] ? describe(problems[0]) : ""}`.slice(0, 1000),
    problems: problems.slice(0, 100).map((problem) => ({ message: describe(problem).slice(0, 1000), locale: problem.locale,
      ...(problem.collectionId ? { collectionId: problem.collectionId } : {}), ...(problem.itemId ? { itemId: problem.itemId } : {}),
      ...(problem.fieldId ? { fieldId: problem.fieldId } : {}) })) };
}

/** 選択内容プレビュー。作成は最初に開く route を、閲覧は要求された route だけを作る。公開物はどちらもメモリにだけ置く。 */
type PublicationPreviewRequest = { readonly origin: string; readonly slug: string; readonly id: string } & (
  | { readonly kind: "create"; readonly secret: string }
  | { readonly kind: "view"; readonly path: string; readonly fingerprint: string });
type PreparedPublicationPreview = { readonly status: "prepared"; readonly bucket: PublishedSiteObjectStore; readonly manifestKey: string };

/**
 * プレビューに含めた内容の digest。選んだ変更の版と、選んでいない部分に使う公開中の版だけから作り、
 * 選んでいないページ・共通変更の下書きでは変わらない。公開の準備が読む入力を増やすときは、ここにも足す。
 */
function publicationPreviewFingerprint(edition: ManagedPublicationSnapshot, input: EditingSitePublishInput, publicationBaseUrl: string): Promise<string> {
  if (input.scope !== "selection") return digest({ changes: edition.version, siteName: edition.siteName, publicationBaseUrl });
  const live = edition.published, shared = new Set(input.shared);
  const selected = new Set(input.pages.map(({ pageId, locale }) => editionPageKey(pageId, locale)));
  const pages = edition.pages.flatMap((page) => {
    const key = editionPageKey(page.page_id, page.locale);
    if (selected.has(key)) return [JSON.stringify(["draft", page.page_id, page.locale, page.current_revision, page.path, page.current_detail_base_path,
      page.title, page.visibility])];
    const version = live.pages.get(key) ?? edition.importConfirmed.get(key);
    // 題名のない旧 manifest のページは、公開の準備と同じくカタログの題名を使う。
    return version ? [JSON.stringify(["published", page.page_id, page.locale, version.revision, version.path, version.title ?? page.title,
      version.cmsReleaseId ?? null])] : [];
  }).sort();
  return digest({ manifestKey: edition.manifestKey, siteName: edition.siteName, publicationBaseUrl, pages, cmsReleases: Object.fromEntries(live.cmsReleases),
    siteStyles: shared.has("site-styles") ? edition.styles.draft.version : edition.publishedStyleVersion,
    // 公開設定・転送を記録していない公開版（初回の公開の前と旧形式）では、選んでいなくても今の値を使う。
    policy: shared.has("public-policy") || edition.manifest && !live.publicPolicy ? [edition.policyVersion, edition.policyJson] : null,
    domain: shared.has("public-domain") ? edition.domainVersion : null,
    redirects: shared.has("redirects") || !edition.manifest ? edition.redirectVersion : null,
    cmsSchema: shared.has("cms-schema") ? edition.cmsSchemaRevision : null });
}

/**
 * サイトの公開（#528）。未公開の変更（ページの本文・URL・公開範囲、styles の draft、SEO・公開許可、転送、ドメイン）を
 * まとめて公開する。対象は毎回、公開版のすべてのページで、入力が前回と同じ route は描かない。CMS の項目は項目ごとに公開する。
 * `migration-pages`・`migration-finalize` は取込（#492）の検証 host への段階反映だけに使う。
 */
async function publishManagedPages(store: CmsStore, actor: ManagedActor, projectId: string, siteId: string,
  publicOrigin: string, input: EditingSitePublishInput, preview?: PublicationPreviewRequest): Promise<EditingSitePublishResult | EditingSitePublicationPreviewResult | PreparedPublicationPreview> {
  // 公開中の CMS release は、未公開の変更の一覧と公開物の準備で1回だけ読む（CmsStore が要求の中で release を使い回す）。
  const { db } = store;
  const startedAt = Date.now();
  const migrationPages = input.scope === "migration-pages";
  const migrationFinalize = input.scope === "migration-finalize";
  const migrationScope = migrationPages || migrationFinalize;
  const selective = input.scope === "selection";
  const edition = await managedPublicationSnapshot(store, actor, projectId, siteId);
  if (!edition) return { status: "conflict" };
  const live = edition.published;
  // ドメインの設定はすぐ効く。HTML（canonical など）は、ドメインの設定が前回の公開から変わったときに、今の host 設定から基点を作り直す。
  // 取込は検証 host に出す。取込の manifest は、前に CMS の公開が共有 origin で manifest を作っていても、noindex の検証 host を指す。
  const selectedShared = new Set(selective ? input.shared : edition.changes.changes.flatMap((change) => change.kind === "shared" ? [change.id] : []));
  const domainChanged = !migrationScope && selectedShared.has("public-domain") && live.publicDomainVersion !== edition.domainVersion;
  const previewPrefix = preview ? `/publication/${preview.slug}/${preview.id}` : null;
  const initialSharedPrefix = selective && !selectedShared.has("public-domain") && !live.publicBaseUrl && !edition.manifest
    ? `/s/${edition.pages[0]?.slug ?? ""}` : null;
  const publicationBase = initialSharedPrefix ? { origin: publicOrigin, url: publicOrigin + initialSharedPrefix, prefix: initialSharedPrefix }
    : await resolvePublicationBase(db, siteId, { publicOrigin,
      mode: migrationScope ? { kind: "migration", projectId } : domainChanged ? { kind: "hosts" } : { kind: "live", published: live } });
  if (!publicationBase) return { status: "conflict" };
  const publicationTarget = { siteName: edition.siteName, publicBaseUrl: publicationBase.url };
  const base = preview ? { origin: preview.origin, url: preview.origin + previewPrefix!, prefix: previewPrefix! } : publicationBase;
  if (migrationScope) {
    try {
      const policy = parseManagedPublicPolicy(JSON.parse(edition.policyJson), base.origin, { ignoreUnknownKeys: true });
      if (policy?.seo.robotsPolicy !== "noindex") return { status: "conflict" };
    } catch { return { status: "conflict" }; }
  }
  const view = preview?.kind === "view" ? preview : undefined;
  const fingerprint = preview ? await publicationPreviewFingerprint(edition, input, publicationBase.url) : "";
  // 閲覧は、含めていない変更が後から保存されても続けられるように、一覧の版ではなく含めた内容で確かめる。
  if (view ? fingerprint !== view.fingerprint : edition.version !== input.expectedVersion) return { status: "conflict" };

  if (selective) {
    const pendingPages = new Set(edition.changes.changes.flatMap((change) => change.kind === "page"
      ? [editionPageKey(change.target.pageId, change.target.locale)] : []));
    const pendingShared = new Set(edition.changes.changes.flatMap((change) => change.kind === "shared" ? [change.id] : []));
    const unknown = input.pages.find(({ pageId, locale }) => !pendingPages.has(editionPageKey(pageId, locale)))
      ?? input.shared.find((id) => !pendingShared.has(id));
    if (unknown) return { status: "invalid", reason: "選択した変更は、現在の未公開変更の一覧にありません。一覧を更新して選び直してください。", problems: [] };
  }

  // サイトの公開は、未公開の変更があるページを今の下書きで描く。取込のページ反映は、選んだページを公開済みの版で描く。
  const selected = new Set<string>();
  if (input.scope === "migration-pages") {
    for (const { pageId, locale } of input.pages) {
      const page = edition.pages.find((candidate) => candidate.page_id === pageId && candidate.locale === locale);
      if (!page || page.visibility !== "public" || page.published_revision === null) return { status: "conflict" };
      selected.add(pageId + "\u0000" + locale);
    }
  } else if (!migrationFinalize) {
    if (selective) for (const { pageId, locale } of input.pages) selected.add(editionPageKey(pageId, locale));
    else for (const change of edition.changes.changes) if (change.kind === "page") selected.add(change.target.pageId + "\u0000" + change.target.locale);
  }
  const publishStyles = !migrationScope && selectedShared.has("site-styles") && edition.styles.draft.version !== edition.publishedStyleVersion;
  if (migrationPages && edition.manifest && [...selected].every((key) => {
    const page = edition.pages.find((candidate) => candidate.page_id + "\u0000" + candidate.locale === key);
    const route = edition.manifest!.routes.find((candidate) => candidate.pageId + "\u0000" + candidate.locale === key);
    return page?.published_revision !== null && page?.published_revision !== undefined && route?.sourceRevision === page.published_revision;
  })) return { status: "released", urls: [], elapsedMs: Date.now() - startedAt, warnings: [], publicationTarget };
  // 失敗を返す URL は、公開版・検証 host の基点か、host 設定から作ったホームの URL。
  const baseUrl = migrationScope || !domainChanged && live.publicBaseUrl ? base.url : base.url + "/";
  const prefix = base.prefix;
  if (migrationFinalize) {
    if (!edition.manifest) return { status: "conflict" };
    const routeRevisions = new Map(edition.manifest.routes.map((route) => [route.pageId + "\u0000" + route.locale, route.sourceRevision]));
    const incomplete = edition.pages.some((page) => page.published_revision !== null && page.visibility === "public"
      && routeRevisions.get(page.page_id + "\u0000" + page.locale) !== page.published_revision);
    if (incomplete) return { status: "conflict" };
  }
  // プレビューで最初に開く route の順。
  const orderedPageKeys = input.scope === "selection" ? input.pages.map(({ pageId, locale }) => editionPageKey(pageId, locale)) : [...selected];
  let initialPath: string | null = null;
  const selectPreviewRoute = (candidates: readonly ManagedPublicationRouteCandidate[]): string | null => {
    if (view) return view.path;
    const initial = orderedPageKeys.flatMap((key) => candidates.filter((route) => editionPageKey(route.pageId, route.locale) === key))[0]
      ?? candidates.find(({ path }) => path === "/") ?? candidates[0];
    return initialPath = initial?.path ?? null;
  };
  const previewBucket = preview && publicationOverlayStore(store.bucket);
  const targets: ManagedPagePublicationTarget[] = [];
  const writes: ManagedPagePublicationWrite[] = [];
  let prepared: NonNullable<Awaited<ReturnType<typeof prepareManagedPagePublicationBatch>>>;
  let prepareMs: number;
  // CMS の定義の変更を出すときの、新しい定義の release（言語ごと）と、公開中の値を移した項目の版。
  let cmsPublication: { readonly site: Site; readonly releases: readonly CmsReleaseSnapshot[]; readonly revisions: readonly CmsItemRevision[] } | null = null;
  // 転送は、サイトの公開では転送一覧（下書き）を、取込では前回の公開の転送を出す。manifest には出した一覧の版を記録する。
  let manifestRedirectVersion: string | null;
  let expectedRedirectVersion: string | null = null;
  let candidateRedirects: readonly ManagedSiteRedirect[] = [];
  try {
    const styles = publishStyles ? edition.styles.draft
      : await siteStylesForPublication(store, siteId, edition.styles.published, edition.publishedStyleVersion);
    // Migration publishes one page per request. Avoid decoding every locale's full CMS
    // release for fixed pages; a CMS-bound page loads only the release it needs below.
    let cmsSnapshots = migrationPages ? [] : await publishedCmsSnapshots(store, siteId, live);
    if (!migrationScope && selectedShared.has("cms-schema") && edition.cmsSchemaChanged) {
      // CMS の定義を変えた後は、公開中の項目の値を新しい定義へ移した release を、このサイトの公開と同じ確定で出す（#528）。
      const cmsSite = await store.site({ projectId, siteId, actor: { id: actor.subject, cli: actor.cli,
        ...(actor.cliClientId ? { clientId: actor.cliClientId } : {}) } }, "cms.publish");
      if (!cmsSite) return { status: "invalid", reason: "CMS の定義の変更を公開する権限がありません。CMS を公開できる人が公開してください。", problems: [] };
      const planned = await planCmsSchemaPublication(store, cmsSite, cmsSnapshots);
      if (planned.status === "conflict") return { status: "conflict" };
      if (planned.status === "invalid") return cmsSchemaPublicationFailure(cmsSite, cmsSnapshots, planned.problems);
      cmsPublication = { site: cmsSite, releases: planned.releases, revisions: planned.revisions };
      const replaced = new Set(planned.releases.map(({ locale }) => locale));
      cmsSnapshots = [...cmsSnapshots.filter(({ locale }) => !replaced.has(locale)), ...planned.releases];
    }
    const cmsMigrated = new Map((cmsPublication?.releases ?? []).map((snapshot) => [snapshot.locale, snapshot]));
    const cmsById = new Map(cmsSnapshots.map((snapshot) => [snapshot.releaseId, snapshot]));
    const cmsByLocale = new Map(cmsSnapshots.map((snapshot) => [snapshot.locale, snapshot]));
    // 公開は毎回、公開版のすべてのページと、取込で確定しただけのページを対象にし、入力が前回と同じ route を描かない。取込の公開だけが一部のページを描く。
    const pagesToPublish = edition.pages.flatMap((page) => {
      const key = editionPageKey(page.page_id, page.locale);
      if (migrationFinalize || migrationPages && !selected.has(key)) return [];
      const current = !migrationPages && selected.has(key);
      const version = current ? undefined : live.pages.get(key) ?? edition.importConfirmed.get(key);
      if (!current && !version) return [];
      return [{ page, current, revision: version?.revision ?? page.current_revision, version }];
    });
    const sources = await managedPublicationSources(db, siteId,
      pagesToPublish.map(({ page, revision }) => ({ pageId: page.page_id, locale: page.locale, revision })));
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
        // 下書きから描くページは、その言語の公開中の CMS release で描く。公開中の版で描くページは、その版の release のまま。
        // CMS の定義の変更を出す公開では、どちらもその言語の新しい定義の release で描く。
        let cms: CmsReleaseSnapshot | undefined;
        if (bindings) {
          const releaseId = version?.cmsReleaseId;
          if (cmsMigrated.has(page.locale)) cms = cmsMigrated.get(page.locale);
          else if (current) cms = cmsByLocale.get(page.locale);
          else if (releaseId) cms = cmsById.get(releaseId) ?? await store.snapshot(siteId, releaseId);
        }
        if (bindings && (!cms || cms.locale !== page.locale)) throw new Error("missing CMS release");
        if (cms) cmsById.set(cms.releaseId, cms);
        // 項目の URL は詳細の親パス基準。ページ自身のパスは公開しない。
        if (bindings?.detail) path = cmsDetailBasePath(bindings.detail, pagePath);
        // 題名のない旧 manifest は、従来と同じカタログの値を引き継ぐ。route の題名は SEO 用や CMS 項目の題名。
        const publishedTitle = version?.title ?? page.title;
        let selectedDocument: Promise<PageDocument> | undefined;
        // 閲覧は、作成時に確かめた同じ版のページを描く。共通スタイルの下書きは後から変わりうるので読まない。
        if (!view && current && selective && !selectedShared.has("site-styles") && edition.styles.draft.version !== edition.publishedStyleVersion) {
          selectedDocument = readPageSource(store, source, edition.styles.draft.styles, edition.styles.draft.componentLibrary);
          const document = await selectedDocument;
          const dependencies = unpublishedSiteStyleDependencies(document, edition.styles.draft.styles, styles.styles);
          if (dependencies.length) return { status: "invalid", reason: `選択したページは未公開の共通スタイル（${dependencies.join("、")}）を使っています。「共通スタイル」も選んでください。`, problems: [] };
          if (!compatibleWithPublishedComponents(document, styles)) {
            return { status: "invalid", reason: `選択したページの共通部品または個別設定を、現在の公開版では表示できません。「${siteStylesPublicationLabel(edition.styles.draft)}」も選んでください。`, problems: [] };
          }
        }
        targets.push({ ...target, path, title: current || !selective ? page.title : publishedTitle, public: current ? page.visibility === "public" : true, sourceRevision: revision,
          source: await publicationSourceDigest(source), ...(current ? { inspect: true } : {}), ...(bindings ? { bindings } : {}), ...(cms ? { cmsSnapshot: cms } : {}),
          readDocument: () => selectedDocument ?? readPageSource(store, source, styles.styles, styles.componentLibrary) });
        if (!current && !unrecorded) continue;
        const row: ManagedPageRow = { ...source, project_id: page.project_id, site_id: page.site_id, slug: page.slug,
          public_domain: page.public_domain, public_path_prefix: page.public_path_prefix, cms_locale: page.cms_locale, title: page.title, path: pagePath, visibility: page.visibility,
          current_version: page.current_version, page_catalog_version: page.page_catalog_version, current_revision: page.current_revision,
          published_revision: page.published_revision, bindings_json: bindingsJson };
        writes.push({ row, expectedVersion: current ? page.current_version : null, expectedPublicationId: page.published_publication_id,
          sourceRevision: source.revision, revision: source.revision,
          action: "publish", auditAction: "page.published", publicationId: crypto.randomUUID(),
          cmsReleaseId: cms?.releaseId ?? null, cmsSchemaRevision: cms?.schema.schemaRevision ?? null,
          publishedPath: path, artifactKey: null, artifactDigest: null, contentSecurityPolicy: null,
          updateCurrent: current, ...(current ? { currentVersion: opaqueVersion() } : {}) });
      } catch (error) { throw new ManagedPagePublicationError(base.origin + prefix + path, { cause: error }); }
    }
    // サイトの公開は今の共通設定（SEO・公開許可）を出す。取込は公開中の版の設定のまま。
    const policyMode = migrationScope || selective && !selectedShared.has("public-policy") ? "published" : "current";
    const policy = policyMode === "published" && !live.publicPolicy && !edition.manifest
      ? emptyManagedPublicPolicy()
      : readManagedPublicPolicy(policyMode === "published" && live.publicPolicy ? live.publicPolicy : JSON.parse(edition.policyJson), base.origin);
    const previewUrls = preview ? { previewPrefix: prefix, resourceBase: publicationBase.url,
      siteBases: [...new Set([publicationBase.url, live.publicBaseUrl, `${publicOrigin}/s/${preview.slug}`].filter((value): value is string => !!value))] } : undefined;
    const cms = migrationPages ? undefined : await prepareManagedCmsStaticRoutes({
      snapshots: cmsSnapshots, previousRoutes: edition.manifest?.routes ?? [], origin: base.origin, prefix, siteName: edition.siteName, policy,
      detailRoutes: managedCmsDetailRoutes(targets), ...(previewUrls ? { rewriteInternalLinks: true, previewUrls } : {}) });
    const redirectRows = await db.prepare(`SELECT ms.redirect_version, redirect.locale, redirect.from_path, redirect.to_path
      FROM managed_sites AS ms LEFT JOIN managed_site_redirects AS redirect ON redirect.site_id = ms.site_id
      WHERE ms.site_id = ?1 ORDER BY redirect.from_path`).bind(siteId)
      .all<{ redirect_version: string; locale: string | null; from_path: string | null; to_path: string | null }>();
    if (!redirectRows.success || !redirectRows.results?.length) throw new Error("managed redirect lookup failed");
    // 一覧を読む間に転送が保存されたら、公開しない（公開の確定の条件でも転送の版を確かめる）。
    if (redirectRows.results[0]!.redirect_version !== edition.redirectVersion) return { status: "conflict" };
    const draftRedirects = redirectRows.results.flatMap((row): ManagedSiteRedirect[] => row.locale === null || row.from_path === null || row.to_path === null
      ? [] : [{ locale: row.locale, fromPath: row.from_path, toPath: row.to_path }]);
    const useDraftRedirects = !migrationScope && (!selective || selectedShared.has("redirects")) || !edition.manifest;
    expectedRedirectVersion = !migrationScope ? edition.redirectVersion : null;
    manifestRedirectVersion = useDraftRedirects ? edition.redirectVersion : live.redirectVersion;
    let redirectSources = useDraftRedirects ? draftRedirects : migrationPages ? edition.manifest!.redirects ?? [] : live.redirects;
    let excludedUnselectedMove = false;
    if (selective) {
      const unselectedMoves = edition.pages.flatMap((page) => {
        const published = live.pages.get(editionPageKey(page.page_id, page.locale));
        const currentPath = page.current_detail_base_path ?? page.path;
        return published && !selected.has(editionPageKey(page.page_id, page.locale)) && published.path !== currentPath
          ? [{ from: published.path, to: currentPath }] : [];
      });
      redirectSources = redirectSources.filter((redirect) => {
        const excluded = unselectedMoves.some((move) => redirect.fromPath === move.from && redirect.toPath === move.to);
        excludedUnselectedMove ||= excluded;
        return !excluded;
      });
      for (const key of selected) {
        const page = edition.pages.find((candidate) => editionPageKey(candidate.page_id, candidate.locale) === key);
        const published = live.pages.get(key);
        const currentPath = page?.current_detail_base_path ?? page?.path;
        if (page && published && currentPath && published.path !== currentPath) {
          redirectSources = [...redirectSources.filter(({ fromPath }) => fromPath !== published.path),
            { locale: page.locale, fromPath: published.path, toPath: currentPath }];
        }
      }
      if (!selectedShared.has("redirects") || excludedUnselectedMove) manifestRedirectVersion = live.redirectVersion;
    }
    candidateRedirects = publicReleaseRedirects(redirectSources, cmsSnapshots, cms);
    // 取込のページ反映は選んだページを、取込の CMS 反映は CMS の汎用 route を置き換え、ほかの route は前回の公開のまま残す。
    const replaced = migrationPages ? selected : migrationFinalize ? new Set(cms!.routeKeys.map(({ pageId, locale }) => editionPageKey(pageId, locale))) : null;
    const prepareStartedAt = Date.now();
    prepared = await prepareManagedPagePublicationBatch({ store, siteId, targets,
      ...(replaced ? { retain: (route: PublishedRoute) => !replaced.has(editionPageKey(route.pageId, route.locale)) } : {}),
      current: { ...publicationCurrent(edition), policyJson: JSON.stringify(policy) }, publicationId: crypto.randomUUID(), publicUrl: new URL(base.url), publicPrefix: prefix,
      policyMode, domainMode: migrationScope || selective && !selectedShared.has("public-domain") ? "published" : "current",
      siteStyles: styles.styles, siteStylesVersion: styles.version, ...(styles.componentLibrary ? { componentLibrary: styles.componentLibrary } : {}), publishSiteStyles: publishStyles,
      // 移行のページ反映は CMS の release を読み込まないので、公開中の版の release を引き継ぐ。
      cmsReleases: migrationPages ? Object.fromEntries(live.cmsReleases) : cmsReleaseIds(cmsSnapshots),
      ...(cms ? { cms } : {}), redirects: candidateRedirects, ...(previewUrls ? { previewUrls } : {}),
      ...(previewBucket ? { singleRoute: { select: selectPreviewRoute, bucket: previewBucket, sharedFilesStored: view !== undefined } } : {}),
      ...(manifestRedirectVersion === null ? {} : { redirectVersion: manifestRedirectVersion }) });
    prepareMs = Date.now() - prepareStartedAt;
  } catch (error) {
    const problem = cmsPublicationProblem(error, baseUrl);
    if (!view && (selective || preview) && problem && problem.code !== "value") return { status: "invalid", reason: problem.message, problems: [{ message: problem.message }] };
    return { status: "failed", failedUrl: error instanceof ManagedPagePublicationError ? error.url : baseUrl,
      message: managedPagePublicationFailureMessage(error) };
  }

  if (preview && previewBucket) {
    if (preview.kind === "view") return { status: "prepared", bucket: previewBucket, manifestKey: prepared.manifestKey };
    if (initialPath === null) return { status: "invalid", reason: "プレビューできる公開ページがありません。公開するページを選び直してください。", problems: [] };
    const expires = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
    const record: PublicationPreviewRecord = { format: "publication-preview/2", siteId, slug: preview.slug, previewId: preview.id,
      ...(input.scope === "selection" ? { selection: { scope: "selection", pages: input.pages.map(({ pageId, locale }) => ({ pageId, locale })), shared: input.shared } } : {}),
      fingerprint, publicationBaseUrl: publicationBase.url, ...(prepared.fontStylesheet ? { fontStylesheet: prepared.fontStylesheet } : {}),
      scripts: prepared.siteScripts, createdAt: new Date().toISOString(), expiresAt: expires };
    const stored = await store.bucket.put(`managed-sites/${siteId}/publication-previews/${preview.id}.json`, JSON.stringify(record),
      { onlyIf: new Headers({ "If-None-Match": "*" }) });
    if (stored === null) throw new Error("publication preview id conflict");
    const token = await publicationPreviewToken(preview.secret, siteId, preview.id, expires);
    const affectedPaths = publicationAffectedPaths({ current: edition.manifest, next: prepared.candidates, selected, selectedShared, redirects: candidateRedirects });
    return { url: `${preview.origin}${previewPrefix}${initialPath}?token=${token}`, expiresAt: new Date(expires * 1000).toISOString(),
      affectedUrls: affectedPaths.map((path) => publicationBase.origin + publicationBase.prefix + path), warnings: [] };
  }

  const writtenPages = writes.map((write) => {
    const artifact = [...prepared.artifacts.values()].find(({ pageId, locale }) => pageId === write.row.page_id && locale === write.row.locale);
    return { ...write, artifactKey: artifact?.artifactKey ?? null, artifactDigest: artifact?.artifactDigest ?? null,
      contentSecurityPolicy: artifact?.contentSecurityPolicy ?? null };
  });
  let cmsCommit: CmsReleaseCommit | undefined;
  if (cmsPublication) {
    const { site: cmsSite, releases, revisions } = cmsPublication;
    const storage = await cmsReleaseStorage(store, cmsSite, releases, live.cmsReleases);
    const storedBytes = storage.bytes + revisions.reduce((sum, item) => sum + blobSize(item), 0);
    const commit = store.releaseCommit(cmsSite, releases, { operation: "cms.schema.published", at: dateNow(), storedBytes, revisions });
    if (!commit) return { status: "invalid", reason: "CMS の保存容量の上限を超えるため、CMS の定義の変更を公開できません。", problems: [] };
    cmsCommit = commit;
    // 項目の版と release は、公開物の準備と検証が通ってから保存する。
    await Promise.all([...revisions.map((item) => store.put(itemBlobKey(siteId, item.locale, item), item)), storage.write()]);
  }
  if (!await commitManagedPagePublicationBatch({ store, actor, siteId, projectId, catalogVersion: edition.catalogVersion,
    ...(expectedRedirectVersion !== null ? { redirectVersion: expectedRedirectVersion } : {}), prepared, writes: writtenPages,
    ...(cmsCommit && cmsPublication ? { cms: { commit: cmsCommit, releaseIds: cmsPublication.releases.map(({ releaseId }) => releaseId) } } : {}) })) {
    return { status: "conflict" };
  }

  const urls = prepared.changedPaths.map((path) => base.origin + prefix + path);
  const warnings = boundedManagedSeoWarnings([...prepared.warnings, ...publishedMetadataWarnings(prepared.routes, prepared.changedPaths, prepared.redirectedPaths)]);
  const elapsedMs = Date.now() - startedAt;
  // 公開の時間の内訳を Worker のログで追う。CPU time（描画）は呼び出しログに出る。
  console.log("NIHO Studio publication", { renderedRoutes: prepared.renderedRoutes, reusedRoutes: prepared.reusedRoutes, prepareMs, elapsedMs });
  return { status: "released", urls, elapsedMs, warnings, publicationTarget };
}

/**
 * 選択内容プレビューの1ページ。記録した選択から、開いた path の route だけをメモリ上に作る。
 * `stale` は、含めた内容が変わったか公開されて、作成時の内容を作れないとき。
 */
export async function prepareManagedPublicationPreviewPage(input: {
  readonly store: CmsStore; readonly record: PublicationPreviewRecord; readonly path: string; readonly origin: string;
}): Promise<PreparedPublicationPreview | { readonly status: "stale" } | { readonly status: "failed"; readonly path: string; readonly message: string }> {
  const { store, record, path, origin } = input, { siteId, slug, previewId } = record;
  const owner = store.publicOrigin ? await previewOwner(store.db, siteId, slug) : null;
  if (!owner || !store.publicOrigin) throw new Error("publication preview site unavailable");
  const result = await publishManagedPages(store, owner.actor, owner.projectId, siteId, store.publicOrigin,
    record.selection ? { expectedVersion: "", ...record.selection } : { expectedVersion: "" }, { kind: "view", origin, slug, id: previewId, path, fingerprint: record.fingerprint });
  if ("url" in result || result.status === "released") throw new Error("unexpected publication preview result");
  if (result.status === "prepared") return result;
  if (result.status !== "failed") return { status: "stale" };
  const base = `${origin}/publication/${slug}/${previewId}`;
  return { status: "failed", path: result.failedUrl.startsWith(`${base}/`) ? result.failedUrl.slice(base.length) : path, message: result.message };
}

/**
 * 言語ごとの release（同じ確定で出す日英）の保存。公開中の版と CMS の state の、同じ言語の release が参照しない内容だけを書く。
 * 項目を1件直した公開で増えるのは、その項目の内容と release の一覧だけ。
 */
function cmsReleaseStorage(store: CmsStore, site: Site, releases: readonly CmsReleaseSnapshot[],
  published: ReadonlyMap<string, string>): Promise<CmsReleaseStorage> {
  return store.releaseStorage(releases, releases.flatMap(({ locale }) => [published.get(locale),
    (locale === site.state.locale ? site.state.current : site.state.localizedReleases?.[locale])?.id]));
}

/** CMS の公開の結果。保存先の障害は例外で返す。 */
export type CmsReleasePublication =
  | { readonly status: "published"; readonly urls: readonly string[]; readonly publicationTarget?: EditingPublicationTarget }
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

/** CMS の公開で作り直すページの D1 の行。題名と、公開記録を書くときに公開記録が変わっていないことの確認に使う。 */
type ManagedCmsBoundPage = {
  readonly page_id: string; readonly locale: string; readonly title: string;
  readonly published_revision: number | null; readonly published_publication_id: string | null;
};

/**
 * CMS の release を、その要求の中で公開する（#528）。CMS の項目の公開（日英）と公開計画の適用が、すべてこれを通る。
 * 今の公開版に新しい release（言語ごとに1つ。日本語と英語を一緒に出せる）を入れた公開物を、ページの公開と同じ準備で作り、
 * 公開版の切替と、CMS の state・release の記録・項目の公開記録・受領記録・監査を1つの batch で確定する。
 * release と URL 表は、公開物の準備と検証が通ってから保存する。
 * `expectedEdition` を渡すと、その公開版を基に計画した release だけを公開する。`edition` は呼び出し元が同じ要求で読んだ公開版で、
 * pointer が同じなら読み直さない。
 */
export async function publishCmsRelease(store: CmsStore, site: Site, releases: readonly CmsReleaseSnapshot[], records: CmsReleaseRecords,
  options: { readonly expectedEdition?: string; readonly edition?: PublishedEdition } = {}): Promise<CmsReleasePublication> {
  const nextByLocale = new Map(releases.map((release) => [release.locale, release]));
  const { db } = store, siteId = site.siteId, actor: ManagedActor = {
    subject: site.actor.id, email: "", cli: site.actor.cli,
    ...(site.actor.clientId ? { cliClientId: site.actor.clientId } : {})
  };
  const state = await publicationSiteState(db, siteId, site.projectId);
  if (!state || options.expectedEdition !== undefined && state.version !== options.expectedEdition) return { status: "conflict" };
  const published = options.edition && options.edition.version === state.version && options.edition.manifestKey === state.manifest_key
    ? options.edition : await readPublishedEdition(store, siteId, { version: state.version, manifestKey: state.manifest_key });
  // CMS の公開は、今の公開版の基点に出す。
  const base = await resolvePublicationBase(db, siteId, { mode: { kind: "live", published }, publicOrigin: store.publicOrigin ?? null });
  if (!base) throw new Error("managed public origin unavailable");
  const publicationTarget = records.operation === "cms.publish-now"
    ? { siteName: state.site_name, publicBaseUrl: base.url } : undefined;
  const { receipt } = records;
  const storage = await cmsReleaseStorage(store, site, releases, published.cmsReleases);
  // 上限を超えるときは、公開物も release も保存しない。
  const cmsCommit = store.releaseCommit(site, releases, { ...records, storedBytes: records.storedBytes + storage.bytes,
    ...(publicationTarget && receipt ? { receipt: { ...receipt, result: { ...receipt.result, publicationTarget } } } : {}) });
  if (!cmsCommit) return { status: "quota_exceeded" };
  const manifest = published.manifest;
  const pageResult = await db.prepare(`SELECT mp.page_id, mp.locale, mp.title, mp.published_revision, mp.published_publication_id
    FROM managed_pages AS mp JOIN sites AS s ON s.id = mp.site_id
    WHERE mp.site_id = ?1 AND s.project_id = ?2 ORDER BY mp.path, mp.locale LIMIT 500`).bind(siteId, site.projectId).all<ManagedCmsBoundPage>();
  if (!pageResult.success || !pageResult.results) throw new Error("managed published page lookup failed");

  const prefix = base.prefix;
  const styleSnapshot = await readManagedSiteStyles(store, siteId);
  const { styles, componentLibrary, version: siteStylesVersion } = await siteStylesForPublication(store, siteId, styleSnapshot.published, published.siteStylesVersion);
  const previousSnapshots = await publishedCmsSnapshots(store, siteId, published);
  const snapshots = [...previousSnapshots.filter(({ locale }) => !nextByLocale.has(locale)), ...releases];
  const snapshotsById = new Map(snapshots.map((snapshot) => [snapshot.releaseId, snapshot]));
  const targets: ManagedPagePublicationTarget[] = [], updatedBindings: ManagedPagePublicationTarget[] = [];
  const rows = new Map<string, ManagedCmsBoundPage>();
  const rowsByKey = new Map(pageResult.results.map((row) => [editionPageKey(row.page_id, row.locale), row]));
  // 対象は公開中の版のすべてのページ。入力が前回と同じ route は描かない。取込で確定しただけのページは、次の全ページ公開まで描かない。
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
        // CMS に結び付いたページは、その言語の新しい release で描く。ほかの言語は公開中の版の release のまま。
        const releaseId = publishedPage.cmsReleaseId, next = nextByLocale.get(page.locale);
        const cms = !bindings ? undefined : next
          ?? (!releaseId ? undefined : snapshotsById.get(releaseId) ?? await store.snapshot(siteId, releaseId));
        if (bindings && !cms) throw new Error("missing CMS release");
        if (cms) snapshotsById.set(cms.releaseId, cms);
        const catalogTitle = publishedPage.title ?? page.title;
        const target = { ...identity, path: bindings?.detail ? cmsDetailBasePath(bindings.detail, path) : path, title: catalogTitle,
          sourceRevision: publishedPage.revision, public: true, source: await publicationSourceDigest(source),
          ...(bindings && cms ? { bindings, cmsSnapshot: cms } : {}),
          readDocument: () => readPageSource(store, source, styles, componentLibrary) };
        targets.push(target);
        // D1 の公開記録が公開中の版と同じページだけ、新しい release の公開記録を足す。
        if (cms && cms === next && page.published_publication_id !== null && target.sourceRevision === page.published_revision) {
          updatedBindings.push(target);
          rows.set(key, page);
        }
      } catch (error) { throw new ManagedPagePublicationError(base.origin + prefix + path, { cause: error }); }
    }

    const policy = readManagedPublicPolicy(published.publicPolicy ?? JSON.parse(state.public_policy_json), base.origin);
    const cms = await prepareManagedCmsStaticRoutes({ snapshots, previousRoutes: manifest?.routes ?? [], updatedLocales: [...nextByLocale.keys()],
      origin: base.origin, prefix, siteName: state.site_name, policy, detailRoutes: managedCmsDetailRoutes(targets) });
    const cmsRedirectSources = new Set(previousSnapshots.flatMap((snapshot) => snapshot.redirects.map(({ from }) => from)));
    const pageRedirects = published.redirects.filter(({ fromPath }) => !cmsRedirectSources.has(fromPath));
    prepared = await prepareManagedPagePublicationBatch({ store, siteId, targets,
      current: { published, siteName: state.site_name, policyJson: state.public_policy_json, policyVersion: state.public_policy_version,
        domainVersion: state.public_domain_version, styleDraftVersion: styleSnapshot.draft.version, stylePublishedVersion: styleSnapshot.published.version },
      publicationId: crypto.randomUUID(), publicUrl: new URL(base.url), publicPrefix: prefix, cmsReleases: cmsReleaseIds(snapshots),
      cms, policyMode: "published", siteStyles: styles, siteStylesVersion, ...(componentLibrary ? { componentLibrary } : {}),
      // 転送は公開中の版のまま（転送一覧の下書きは出さない）。CMS の転送は公開時に合成する。
      redirects: publicReleaseRedirects(pageRedirects, snapshots, cms), ...(published.redirectVersion ? { redirectVersion: published.redirectVersion } : {}) });
  } catch (error) {
    const problem = cmsPublicationProblem(error, base.url);
    if (problem) return { status: "invalid", problem };
    throw error;
  }
  // 公開記録は、新しい release で描き直して route の公開物が変わったページにだけ書く。
  const entries = updatedBindings.filter((target) => prepared.changedPages.has(editionPageKey(target.pageId, target.locale))).map((target) => {
    const row = rows.get(`${target.pageId}\u0000${target.locale}`)!;
    const artifact = [...prepared.artifacts.values()].find((candidate) => candidate.pageId === target.pageId && candidate.locale === target.locale);
    const next = nextByLocale.get(target.locale)!;
    return { auditId: crypto.randomUUID(), pageId: target.pageId, locale: target.locale,
      sourceRevision: target.sourceRevision, revision: target.sourceRevision, publicationId: crypto.randomUUID(), cmsReleaseId: next.releaseId,
      cmsSchemaRevision: next.schema.schemaRevision, publishedPath: target.path, artifactKey: artifact?.artifactKey ?? null,
      artifactDigest: artifact?.artifactDigest ?? null, contentSecurityPolicy: artifact?.contentSecurityPolicy ?? null,
      manifestKey: prepared.manifestKey, publishedPublicationId: row.published_publication_id, publishedRevision: row.published_revision };
  });
  const payload = JSON.stringify(entries), expectedCount = entries.length;
  const siteVersions = publicationGates.siteVersions(siteId, { catalog: state.page_catalog_version,
    policy: prepared.expectedPolicyVersion, domain: prepared.expectedDomainVersion });
  // 公開記録を足すページは、公開記録が読んだときのまま（下書きの保存とは競合しない）。監査の文だけがこの条件を確かめる。
  const pagesGate: PublicationSql = (bind) => `${bind(expectedCount)} = (SELECT count(*) FROM json_each(${bind(payload)}) AS expected
    JOIN managed_pages AS page ON page.site_id = ${bind(siteId)} AND page.page_id = json_extract(expected.value, '$.pageId')
      AND page.locale = json_extract(expected.value, '$.locale')
    WHERE page.published_revision = json_extract(expected.value, '$.publishedRevision')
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
  // release と内容は、公開物の準備と検証が通ってから保存する。公開できない入力（422）を繰り返しても、容量に数えない object を残さない。
  await storage.write();
  const { committed, results } = await commitPublication(store, commit);
  // pointer と CMS の state は、同じ条件でそろって切り替わる。pointer が動かなければ、何も変えていない。
  if (!committed || !changed(results[commit.after])) return { status: "conflict" };
  return { status: "published", urls: prepared.changedPaths.map((path) => base.origin + prefix + path), ...(publicationTarget ? { publicationTarget } : {}) };
}

type ManagedPageChange = Exclude<EditorPageChange, { action: "duplicate" }>;
/**
 * ページの変更の結果。invalid は利用者が直せる誤りで、`code` は GUI の管理用 route の今の error（editing API は 422 `validation_failed`）。
 * unavailable は保存先の障害。
 */
type ManagedPageChangeResult =
  | { readonly status: "applied"; readonly page: EditorPage }
  | { readonly status: "conflict" }
  | { readonly status: "invalid"; readonly code: "invalid_page_change" | "invalid_document" | "invalid_redirects";
      readonly field: "title" | "path" | "change"; readonly reason: string }
  | { readonly status: "unavailable" };
const pageChangeInvalid = (code: Extract<ManagedPageChangeResult, { status: "invalid" }>["code"], field: "title" | "path" | "change", reason: string) =>
  ({ status: "invalid", code, field, reason }) as const;
/** GUI の管理用 route の応答。表示は今のまま（入力の誤りは 400 の field・message、転送の検査は 422）。 */
function pageChangeResponse(result: ManagedPageChangeResult): Response {
  switch (result.status) {
    case "applied": return json(result);
    case "conflict": return json({ error: "version_conflict" }, 409);
    case "unavailable": return json({ error: "page_storage_unavailable" }, 503);
    case "invalid": return result.code === "invalid_page_change"
      ? json({ error: result.code, field: result.field, message: result.reason }, 400)
      : json({ error: result.code }, result.code === "invalid_redirects" ? 422 : 400);
  }
}

/** 公開中のページを動かしたときの、転送一覧（下書き）。公開中の URL から新しい URL への転送を足す。変わらなければ null。 */
function movedPageRedirects(rows: readonly ManagedSiteRedirect[], move: { readonly locale: string; readonly livePath: string;
  readonly from: string; readonly to: string }): ManagedSiteRedirect[] | null {
  const { locale, livePath, from, to } = move;
  // 新しい URL はページになるので転送元にしない。前の下書きの URL を指していた転送は、新しい URL を指す。
  let next = rows.filter(({ fromPath }) => fromPath !== to)
    .map((redirect) => redirect.toPath === from ? { ...redirect, toPath: to } : redirect);
  // 公開中の URL から動かすときだけ、公開中の URL からの転送を足す（下書きの URL からの転送は作らない）。
  if (from === livePath && to !== livePath) next = [...next.filter(({ fromPath }) => fromPath !== livePath), { locale, fromPath: livePath, toPath: to }];
  next.sort((first, second) => first.fromPath.localeCompare(second.fromPath));
  const sorted = [...rows].sort((first, second) => first.fromPath.localeCompare(second.fromPath));
  return JSON.stringify(sorted) === JSON.stringify(next) ? null : next;
}

/**
 * ページの作成・ページ情報（題名・URL・公開範囲）の変更。下書きに保存するだけで、公開版は切り替えない（#528）。
 * 公開中のページの URL を変えたときの転送は、転送一覧（下書き）に足す。どちらもサイトの公開で出る。
 */
async function changePageOnce(store: CmsStore, actor: ManagedActor, projectId: string, siteId: string,
  expectedVersion: string, change: ManagedPageChange): Promise<ManagedPageChangeResult> {
  const { db } = store;
  const catalog = await pageCatalog(db, siteId);
  const previous = change.action === "create" ? undefined : catalog.pages.find((page) =>
    page.siteId === change.target.siteId && page.pageId === change.target.pageId && page.locale === change.target.locale);
  if ((change.action === "create" ? catalog.version : previous?.version) !== expectedVersion) return { status: "conflict" };
  const [problem] = pageChangeProblems(change, catalog.pages, { id: siteId, name: "Managed site", domains: [] });
  if (problem) return pageChangeInvalid("invalid_page_change", problem.field, problem.message);
  if ((change.action === "create" || change.action === "update" && change.path !== previous?.path) && cmsPathReserved(change.path))
    return pageChangeInvalid("invalid_page_change", "path", "/cms は CMS の公開 URL に使います。");
  if (change.action === "update" && previous?.path === "/" && change.path !== "/")
    return pageChangeInvalid("invalid_page_change", "path", "ホームのURLは変更できません。");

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
    if (!changed(results[0])) return { status: "conflict" };
    const { version: _version, ...page } = current;
    return { status: "applied" as const, page };
  }
  let resultPage: EditorPage;
  let statements: D1Statement[];
  if (change.action === "create") {
    const pageId = opaqueId("page"), { locale, title, path } = change;
    const source = await storePageSource(store.bucket, initialDocument(siteId, pageId, locale, title), version);
    if (!source) return pageChangeInvalid("invalid_document", "title", "ページの本文がサイズ上限を超えています。");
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
        .bind(auditId, projectId, siteId, actor.subject, pageId, locale),
      db.prepare(`UPDATE managed_sites SET page_catalog_version = ?1 WHERE site_id = ?2
          AND page_catalog_version = ?3 AND EXISTS (SELECT 1 FROM managed_site_audit WHERE id = ?4)`)
        .bind(`catalog.${version}`, siteId, catalog.version, auditId)
    ];
    resultPage = { siteId, pageId, locale, title, path, kind: "page", visibility: "public", published: false };
  } else {
    const { pageId, locale } = change.target;
    const current = previous!;
    const { title, path, visibility } = change.action === "update" ? { ...current, title: change.title, path: change.path } : { ...current, visibility: change.visibility };
    const auditAction = change.action === "update" ? "page.updated" : "page.visibility";
    let replaced: { readonly version: string; readonly redirects: readonly ManagedSiteRedirect[] } | null = null;
    if (path !== current.path && visibility === "public") {
      // 公開中の URL は、公開中の版（manifest）で決める。取込で確定しただけのページも公開中として扱う。
      const published = await readPublishedEdition(store, siteId);
      const key = editionPageKey(pageId, locale);
      const livePath = (published.pages.get(key) ?? (await importConfirmedPages(db, siteId, published)).get(key))?.path;
      if (livePath !== undefined) {
        const redirectRows = await db.prepare(`SELECT ms.redirect_version, redirect.locale, redirect.from_path, redirect.to_path
          FROM managed_sites AS ms LEFT JOIN managed_site_redirects AS redirect ON redirect.site_id = ms.site_id
          WHERE ms.site_id = ?1 ORDER BY redirect.from_path`).bind(siteId)
          .all<{ redirect_version: string; locale: string | null; from_path: string | null; to_path: string | null }>();
        if (!redirectRows.success || !redirectRows.results?.length) return { status: "unavailable" };
        const rows = redirectRows.results.flatMap((row): ManagedSiteRedirect[] => row.locale === null || row.from_path === null || row.to_path === null
          ? [] : [{ locale: row.locale, fromPath: row.from_path, toPath: row.to_path }]);
        const moved = movedPageRedirects(rows, { locale, livePath, from: current.path, to: path });
        if (moved) {
          const redirects = parseManagedSiteRedirects(moved, undefined, { includeCmsPaths: true });
          if (!redirects) return pageChangeInvalid("invalid_redirects", "path", moved.length > MAX_MANAGED_SITE_REDIRECTS
            ? `転送一覧が上限の ${MAX_MANAGED_SITE_REDIRECTS} 件を超えます。不要な転送を消してから URL を変えてください。`
            : "この URL の変更で足す転送が、転送一覧の検査に通りません。転送一覧を確かめてください。");
          replaced = { version: redirectRows.results[0]!.redirect_version, redirects };
        }
      }
    }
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
        AND page_catalog_version = ${bind(catalog.version)} AND ${admitted}`
    ];
    const access: PublicationSql = (bind) => pagePublishAccess(bind(siteId), bind(projectId), bind(actor.subject), bind(actor.cliClientId ?? null));
    // 監査の行が変更の全体を受け付ける。以後の文は、監査が書けたときだけ効く。
    const audited = (bind: (value: unknown) => string) => `EXISTS (SELECT 1 FROM managed_site_audit WHERE id = ${bind(auditId)})`;
    statements = [
      preparePublicationSql(db, (bind) => `INSERT INTO managed_site_audit (id, project_id, site_id, actor_subject, action, page_id)
        SELECT ${bind(auditId)}, ${bind(projectId)}, ${bind(siteId)}, ${bind(actor.subject)}, ${bind(auditAction)}, ${bind(pageId)}
        WHERE EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ${bind(siteId)} AND page_id = ${bind(pageId)}
            AND locale = ${bind(locale)} AND current_version = ${bind(expectedVersion)})
          AND ${publicationGates.siteVersions(siteId, { catalog: catalog.version, ...(replaced ? { redirect: replaced.version } : {}) })(bind)}
          AND ${publicationGates.project(siteId, projectId)(bind)} AND ${access(bind)}`),
      ...changeStatements.map((statement) => preparePublicationSql(db, (bind) => statement(bind, audited(bind))))
    ];
    const { version: _version, ...page } = current;
    resultPage = { ...page, title, path, visibility };
  }
  const results = await db.batch(statements);
  if (results.some((result) => !result.success)) throw new Error("managed page mutation batch failed");
  if (!changed(results[0])) return { status: "conflict" };
  if (change.action !== "create" && !changed(results[1])) return { status: "conflict" };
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
  const state = await db.prepare(`SELECT state.version, state.manifest_key, site.name AS site_name
    FROM managed_site_publication_state AS state JOIN sites AS site ON site.id = state.site_id
    JOIN project_members AS member ON member.project_id = site.project_id
    WHERE state.site_id = ?1 AND site.project_id = ?2 AND member.access_subject = ?3
      AND member.role IN ('owner', 'editor') LIMIT 1`).bind(siteId, projectId, actor.subject)
    .first<{ readonly version: string; readonly manifest_key: string | null; readonly site_name: string }>();
  if (!state) return { status: "not_found" };
  if (state.version !== input.expectedVersion || state.version === input.releaseId || !state.manifest_key) return { status: "conflict" };
  const target = await db.prepare(`SELECT manifest_key FROM managed_site_publication_history
    WHERE site_id = ?1 AND release_id = ?2 LIMIT 1`).bind(siteId, input.releaseId).first<{ readonly manifest_key: string }>();
  if (!target) return { status: "not_found" };
  const [currentManifest, targetManifest] = await Promise.all([
    loadPublishedSiteManifest(bucket, siteId, state.manifest_key), loadPublishedSiteManifest(bucket, siteId, target.manifest_key)
  ]);
  if (!targetManifest) return { status: "not_found" };
  const base = await resolvePublicationBase(db, siteId, {
    mode: { kind: "live", published: { publicBaseUrl: targetManifest.publicBaseUrl ?? null } }, publicOrigin: store.publicOrigin ?? null
  });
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
  return { status: "rolled_back", releaseId: input.releaseId,
    ...(base ? { publicationTarget: { siteName: state.site_name, publicBaseUrl: base.url } } : {}) };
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

/** Project 名と Site 名を、Site scope と owner 権限の中で読み書きする（GUI と CLI 共通）。 */
export async function managedProjectIdentityOperation(
  request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, operation: "read" | "save"
): Promise<Response> {
  const ownerScope = `EXISTS (SELECT 1 FROM project_members AS member
    WHERE member.project_id = ?1 AND member.access_subject = ?2 AND member.role = 'owner')`;
  if (operation === "read") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const row = await db.prepare(`SELECT project.name AS project_name, site.name AS site_name, site.identity_version AS version
      FROM projects AS project JOIN sites AS site ON site.project_id = project.id
      WHERE project.id = ?1 AND site.id = ?3 AND ${ownerScope}`)
      .bind(projectId, actor.subject, siteId).first<{ project_name: string; site_name: string; version: string }>();
    return row ? json({ projectName: row.project_name, siteName: row.site_name, version: row.version }) : json({ error: "forbidden" }, 403);
  }
  if (request.method !== "PUT") return json({ error: "method_not_allowed" }, 405);
  const body = await readJson(request, actor, MAX_MUTATION_BODY);
  if (!body || !exactKeys(body, ["expectedVersion", "projectName", "siteName"])
    || typeof body.expectedVersion !== "string" || body.expectedVersion.length === 0 || body.expectedVersion.length > 200
    || !safeTitle(body.projectName) || !safeTitle(body.siteName)) return json({ error: "invalid_request" }, 400);
  const projectName = body.projectName.trim(), siteName = body.siteName.trim(), version = opaqueVersion();
  const [siteUpdate, projectUpdate] = await db.batch([
    db.prepare(`UPDATE sites SET name = ?4, identity_version = ?5
      WHERE id = ?1 AND project_id = ?2 AND identity_version = ?3
        AND EXISTS (SELECT 1 FROM project_members AS member
          WHERE member.project_id = ?2 AND member.access_subject = ?6 AND member.role = 'owner')`)
      .bind(siteId, projectId, body.expectedVersion, siteName, version, actor.subject),
    db.prepare(`UPDATE projects SET name = ?3
      WHERE id = ?1 AND EXISTS (SELECT 1 FROM sites AS site
        WHERE site.id = ?2 AND site.project_id = ?1 AND site.identity_version = ?4 AND site.name = ?5)
        AND EXISTS (SELECT 1 FROM project_members AS member
          WHERE member.project_id = ?1 AND member.access_subject = ?6 AND member.role = 'owner')`)
      .bind(projectId, siteId, projectName, version, siteName, actor.subject)
  ]);
  if (!changed(siteUpdate)) return json({ error: "conflict" }, 409);
  if (!changed(projectUpdate)) return json({ error: "identity_update_failed" }, 500);
  return json({ projectName, siteName, version });
}

/** GUI と CLI が共有する managed page operation dispatcher。 */
export async function managedEditorOperation(
  request: Request, db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, action: string, origin: string, store?: CmsStore
): Promise<Response> {
  const registration = await managedMemberRegistration(db, actor, projectId, siteId);
  if (!registration) return json({ error: "forbidden" }, 403);
  if (action === "/editor/public-settings") return managedPublicSettings(request, db, actor, projectId, siteId, origin, store);
  const siteScript = /^\/editor\/site-scripts(?:\/([a-f0-9]{64}))?$/u.exec(action);
  if (siteScript) return store ? managedSiteScriptOperation(request, store, actor, projectId, siteId, siteScript[1]) : json({ error: "not_found" }, 404);
  if (action === "/editor/seo-settings") return managedPublicSeoSettings(request, db, actor, projectId, siteId, origin, store);
  if (action === "/editor/redirects") return managedSiteRedirects(request, db, actor, projectId, siteId);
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
  if (action === "/editor/component-usage") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    if (!store) return json({ error: "page_storage_unavailable" }, 503);
    return json({ usage: await managedComponentUsage(store, siteId) });
  }
  if (action === "/editor/page-changes") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!store) return json({ error: "page_storage_unavailable" }, 503);
    const body = await readJson(request, actor, MAX_MUTATION_BODY), change = normalizePageChange(body?.change);
    if (!body || !exactKeys(body, ["expectedVersion", "change"]) || !isEditingApiVersion(body.expectedVersion)
      || !change || change.action === "duplicate" || !hasExactDeletePageChangeKeys(body.change))
      return json({ error: "invalid_request" }, 400);
    return pageChangeResponse(await changePageOnce(store, actor, projectId, siteId, body.expectedVersion, change));
  }
  const match = /^\/editor\/([A-Za-z][A-Za-z0-9_-]{0,79})(\/draft|\/history|\/history-read|\/embed-connection|\/embed-preview|\/cms-bindings|\/cms-preview-plan|\/cms-preview|\/cms-list-data)?$/u.exec(action);
  if (!match) return json({ error: "not_found" }, 404);
  const pageId = match[1]!;
  if (match[2] === "/embed-connection" && request.method === "POST") return registerManagedEmbed(request, db, actor, projectId, siteId, pageId, origin);
  if (match[2] === "/embed-connection" || match[2] === "/embed-preview") {
    return request.method === "GET" ? readManagedEmbed(request, db, actor, projectId, siteId, pageId, origin, match[2] === "/embed-preview")
      : json({ error: "method_not_allowed" }, 405);
  }
  const row = await pageRow(db, projectId, siteId, pageId);
  if (!row) return json({ error: "forbidden" }, 403);
  if (!match[2]) return request.method === "GET" ? json(await snapshot(db, row, origin, store)) : json({ error: "method_not_allowed" }, 405);
  if (match[2] === "/draft") return request.method === "PUT" ? saveDraft(request, actor, row, store) : json({ error: "method_not_allowed" }, 405);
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
    if (history && "status" in history) return json({ error: "revision_unavailable" }, 422);
    return history ? json(history) : json({ error: "not_found" }, 404);
  }
  const listData = match[2] === "/cms-list-data";
  const site = await cmsSite(store, actor, row);
  if (!store || !site) return json({ error: "not_found" }, 404);
  if (listData) return request.method === "GET" ? cmsListCanvasData(store, site, row) : json({ error: "method_not_allowed" }, 405);
  if (match[2] === "/cms-bindings") return request.method === "GET" ? cmsBindingOptions(store, site) : json({ error: "method_not_allowed" }, 405);
  return request.method === "POST" ? cmsBindingPreview(request, store, site, actor, row, match[2] === "/cms-preview") : json({ error: "method_not_allowed" }, 405);
}

export async function managedDashboardOverview(db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string, origin: string): Promise<Record<string, unknown> | null> {
  const registration = await db.prepare(`
    SELECT ms.slug, ${PRIMARY_DOMAIN} AS public_domain, ${PRIMARY_PATH_PREFIX} AS public_path_prefix,
           (SELECT publication.published_path FROM managed_pages AS mp JOIN managed_page_publications AS publication ON publication.id = mp.published_publication_id
             WHERE mp.site_id = s.id AND mp.visibility = 'public' AND mp.published_revision IS NOT NULL
             ORDER BY CASE WHEN publication.published_path = '/' THEN 0 ELSE 1 END, publication.published_path LIMIT 1) AS published_path,
           (SELECT count(*) FROM managed_pages AS mp WHERE mp.site_id = s.id AND mp.visibility = 'public' AND mp.published_revision IS NOT NULL) AS published_page_count,
           (SELECT max(pub.created_at) FROM managed_page_publications AS pub WHERE pub.site_id = s.id) AS last_published_at
      FROM project_members AS member JOIN sites AS s ON s.project_id = member.project_id JOIN managed_sites AS ms ON ms.site_id = s.id
     WHERE member.access_subject = ?1 AND member.project_id = ?2 AND s.id = ?3 LIMIT 1
  `).bind(actor.subject, projectId, siteId).first<{ readonly slug: string; readonly public_domain: string | null; readonly public_path_prefix: string | null; readonly published_path: string | null; readonly published_page_count: number; readonly last_published_at: number | null }>();
  if (!registration) return null;
  const audit = await db.prepare(`SELECT change.id, change.action, change.page_id, change.created_at,
      (SELECT page.title FROM managed_pages AS page WHERE page.site_id = change.site_id AND page.page_id = change.page_id
        ORDER BY CASE WHEN lower(page.locale) = 'ja' OR lower(page.locale) LIKE 'ja-%' THEN 0 ELSE 1 END, page.locale LIMIT 1) AS page_title
    FROM managed_site_audit AS change WHERE change.site_id = ?1 ORDER BY change.created_at DESC, change.id DESC LIMIT 20`)
    .bind(siteId).all<{ readonly id: string; readonly action: string; readonly page_id: string | null; readonly page_title: string | null; readonly created_at: number }>();
  if (!audit.success) throw new Error("managed audit query failed");
  const labels: Record<string, string> = { "site.created": "サイトを作成", "page.created": "ページを作成", "page.saved": "下書きを保存", "page.published": "ページを公開", "page.restored": "版を下書きに戻す", "page.updated": "ページ情報を更新", "page.visibility": "公開範囲を更新" };
  return {
    publicationStatus: registration.published_page_count > 0 ? "published" : "unpublished",
    publishedUrl: registration.published_path ? managedPageUrl(origin, registration.slug, registration.published_path, registration.public_domain, registration.public_path_prefix ?? "") : null,
    lastPublishedAt: registration.last_published_at === null ? null : new Date(registration.last_published_at * 1000).toISOString(),
    publishedPageCount: registration.published_page_count,
    assetBytes: null,
    recentChanges: (audit.results ?? []).map((entry) => ({ id: `change_${entry.id.replaceAll("-", "")}`,
      label: `${labels[entry.action] ?? "サイトを更新"}${entry.page_id ? `: ${entry.page_title ?? "削除済みページ"}` : ""}`,
      changedAt: new Date(entry.created_at * 1000).toISOString() }))
  };
}
