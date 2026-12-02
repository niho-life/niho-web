import { assetKey, uniqueAssetReferences } from "../src/assets.js";
import { collectCmsLocalizationUnits, createCmsLocalizationOverlay, parseCmsLocalizationOverlay, cmsLocalizationItemKey, STUDIO_CMS_LOCALIZATION_OPTIONS } from "../src/cms-v2-localization.js";
import { cmsReleaseAssetUses } from "../src/cms-v2-assets.js";
import { planCmsRelease } from "../src/cms-v2.js";
import { cmsArray, cmsCollection, cmsId, cmsItemKey, parseCmsValues, type CmsItemRevision } from "../src/cms-v2-schema.js";
import { cmsPageBindingProblems, parseCmsPageBindings, type CmsPageBindingsDocument } from "../src/cms-page-bindings.js";
import { parsePageDocument, type PageDocument } from "../src/core.js";
import { buildSiteImportCmsLocalization, importPageUrl, parseSiteImportPlan, parseSiteImportTarget, resolveSiteImportSourceVersion, SITE_IMPORT_DIGEST, siteImportDigest, siteImportResourceId } from "../src/managed-site-import.js";
import { MANAGED_EMBED_REF, managedBlockContracts, parseManagedPublicPolicy, registeredNihoEmbed } from "./managed-embed-contract.js";
import { walkNodes } from "../src/node-tree.js";
import { validatePagePath } from "../src/pages.js";
import { fail, identifier, keys, line, localeCode, record } from "../src/validation-utils.js";
import { blobSize, cmsPathReserved, dateNow, itemBlobKey, localizationBlobKey, MAX_RETAINED_BYTES, MAX_SNAPSHOT, migratedAssetManifestKey, opaque, routeTableKey, snapshotKey,
  type CmsState, type CmsStore } from "./managed-cms-store.js";
import { localizationReleaseContext, planCmsLocalizationRelease } from "./managed-cms.js";
import { cmsLocalizationTargetLocale } from "./managed-cms-localization.js";
import { releaseContext } from "./managed-cms-release.js";
import { storePageSource } from "./managed-page-source.js";
import { putManagedSiteStyles } from "./managed-site-styles.js";
import type { ManagedD1 } from "./managed-sites.js";

type Target = ReturnType<typeof parseSiteImportTarget>;
type Plan = ReturnType<typeof parseSiteImportPlan>;
type ImportScopePlan = {
  formatVersion: 1;
  sourceOrigin: string;
  sourceSiteId: string;
  locale: string;
  pages: Plan["pages"];
  assetReferences: string[];
  assetDigests: Array<{ contentSha256: string; byteLength: number }>;
  assetManifestDigest: string | null;
  cms: Plan["cms"];
  redirects: Plan["redirects"];
  scheduled: Plan["scheduled"];
  hasFrame: boolean;
};
type Run = { site_id: string; source_digest: string; plan_digest: string; actor_subject: string; actor_client_id: string | null;
  verification_origin: string; home_version: string; setup_id: string };
type Scope = { db: ManagedD1; store: CmsStore; target: Target; run: Run; plan: ImportScopePlan };

// Also used inside each committing statement so member, host and publication checks cover races during R2 writes.
const verificationFence = `EXISTS (
  SELECT 1 FROM sites AS site JOIN managed_sites AS managed ON managed.site_id = site.id
  JOIN project_members AS member ON member.project_id = site.project_id
  JOIN managed_site_hosts AS host ON host.site_id = site.id
  JOIN managed_site_publication_state AS publication ON publication.site_id = site.id
  WHERE site.id = ?1 AND site.project_id = ?2 AND member.access_subject = ?3 AND member.role = 'owner'
    AND (NOT EXISTS (SELECT 1 FROM managed_site_imports AS active_import WHERE active_import.site_id = site.id
          AND active_import.actor_client_id IS NOT NULL)
      OR EXISTS (SELECT 1 FROM managed_site_imports AS active_import
        JOIN studio_cli_grants AS grant ON grant.client_id = active_import.actor_client_id
          AND grant.project_id = site.project_id AND grant.site_id = site.id AND grant.capability = 'site.migration-import'
          AND grant.delegated_by_subject = member.access_subject
        WHERE active_import.site_id = site.id AND active_import.actor_subject = ?3
          AND (grant.expires_at IS NULL OR grant.expires_at > unixepoch())))
    AND host.hostname = ?4 AND host.path_prefix = '/s/' || managed.slug AND host.enabled = 1 AND host.noindex = 1
    AND publication.manifest_key IS NULL
    AND NOT EXISTS (SELECT 1 FROM managed_page_publications WHERE site_id = site.id)
    AND NOT EXISTS (SELECT 1 FROM managed_cms_releases WHERE site_id = site.id)
)`;
const planIndexKey = (run: Run) => `sites/${run.site_id}/migration/plans/${run.plan_digest}.index-v1.json`;
const planFrameKey = (run: Run) => `sites/${run.site_id}/migration/plans/${run.plan_digest}.frame.json`;
const runFence = `EXISTS (SELECT 1 FROM managed_site_imports WHERE site_id = ?1 AND plan_digest = ?5 AND actor_subject = ?3)`;
const guardValues = ({ target, run }: Scope) => [target.siteId, target.projectId, run.actor_subject, new URL(target.verificationOrigin).hostname, run.plan_digest] as const;
const conflict = () => ({ error: "migration_conflict" });

function scopeWithoutPageDigests(plan: ImportScopePlan) {
  return { ...plan, pages: plan.pages.map(({ digest: _digest, ...page }) => page) };
}

function parseImportScopePlan(value: unknown): ImportScopePlan | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const plan = value as ImportScopePlan;
  if (plan.formatVersion !== 1 || typeof plan.sourceOrigin !== "string" || typeof plan.sourceSiteId !== "string" || typeof plan.locale !== "string"
    || !Array.isArray(plan.pages) || plan.pages.some((page) => !page || typeof page.sourceUrl !== "string" || typeof page.sourcePageId !== "string"
      || typeof page.locale !== "string" || typeof page.digest !== "string" || !SITE_IMPORT_DIGEST.test(page.digest))
    || !Array.isArray(plan.assetReferences) || plan.assetReferences.some((reference) => typeof reference !== "string")
    || !Array.isArray(plan.assetDigests) || plan.assetDigests.some((asset) => !asset || typeof asset !== "object"
      || typeof asset.contentSha256 !== "string" || !SITE_IMPORT_DIGEST.test(asset.contentSha256)
      || typeof asset.byteLength !== "number" || !Number.isSafeInteger(asset.byteLength) || asset.byteLength < 1)
    || !Array.isArray(plan.redirects) || !Array.isArray(plan.scheduled) || typeof plan.hasFrame !== "boolean"
    || (plan.assetDigests.length === 0 ? plan.assetManifestDigest !== null
      : typeof plan.assetManifestDigest !== "string" || !SITE_IMPORT_DIGEST.test(plan.assetManifestDigest))
    || plan.cms !== null && (!plan.cms || typeof plan.cms !== "object" || !Array.isArray(plan.cms.items))) return null;
  return plan;
}

async function storedScopePlan(store: CmsStore, run: Run): Promise<ImportScopePlan | null> {
  const object = await store.bucket.get(planIndexKey(run));
  if (!object) return null;
  try { return parseImportScopePlan(await object.json<unknown>()); } catch { return null; }
}

async function draftVersion(planDigest: string, sourceUrl: string, revision: number): Promise<string> {
  const hash = await siteImportDigest([planDigest, sourceUrl, revision]);
  return `p.${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}

async function begin(db: ManagedD1, store: CmsStore, target: Target, subject: string, sourceDigest: string, value: unknown,
  serviceClientId: string | null) {
  const plan = parseSiteImportPlan(value, target.siteId);
  if (new URL(plan.sourceOrigin).hostname === new URL(target.verificationOrigin).hostname) return conflict();
  for (const { source, target: asset } of plan.assets) {
    if (asset.reference.id !== await siteImportResourceId("asset", target.siteId, assetKey(source))) return conflict();
  }
  if (plan.cms && blobSize(plan.cms.schema) > 256 * 1024) return { error: "invalid_import" };
  const values = [target.siteId, target.projectId, subject, new URL(target.verificationOrigin).hostname] as const;
  const planDigest = await siteImportDigest(plan);
  const assetManifest = plan.assets.length
    ? { formatVersion: 1, siteId: target.siteId, assets: plan.assets.map(({ target: asset }) => asset) }
    : null;
  const assetDigests = [...new Map(plan.assets.map(({ contentSha256, byteLength }) =>
    [contentSha256, { contentSha256, byteLength }])).values()];
  const scopePlan: ImportScopePlan = {
    formatVersion: 1,
    sourceOrigin: plan.sourceOrigin,
    sourceSiteId: plan.sourceSiteId,
    locale: plan.locale,
    pages: plan.pages,
    assetReferences: [...new Set(plan.assets.map(({ target: asset }) => assetKey(asset.reference)))],
    assetDigests,
    assetManifestDigest: assetManifest ? await siteImportDigest(assetManifest) : null,
    cms: plan.cms,
    redirects: plan.redirects,
    scheduled: plan.scheduled,
    hasFrame: plan.frame !== undefined
  };
  const existing = await db.prepare("SELECT * FROM managed_site_imports WHERE site_id = ?1").bind(target.siteId).first<Run>();
  let run: Run;
  if (existing) {
    if (existing.source_digest !== sourceDigest || existing.actor_subject !== subject || existing.actor_client_id !== serviceClientId
      || existing.verification_origin !== target.verificationOrigin) return conflict();
    if (existing.plan_digest !== planDigest) {
      const previousPlan = await storedScopePlan(store, existing);
      if (!previousPlan || await siteImportDigest(scopeWithoutPageDigests(previousPlan))
        !== await siteImportDigest(scopeWithoutPageDigests(scopePlan))) return conflict();
      const changedPages = previousPlan.pages.filter((page, index) => page.digest !== scopePlan.pages[index]?.digest)
        .map(({ sourceUrl }) => sourceUrl);
      if (!changedPages.length) return conflict();
      if (plan.frame !== undefined) {
        const oldFrameObject = await store.bucket.get(planFrameKey(existing));
        if (!oldFrameObject) return conflict();
        let oldFrame: unknown;
        try { oldFrame = await oldFrameObject.json<unknown>(); } catch { return conflict(); }
        const nextFrame = plan.draftFrame ? { published: plan.frame, draft: plan.draftFrame } : plan.frame;
        if (await siteImportDigest(oldFrame) !== await siteImportDigest(nextFrame)) return conflict();
      }
      // Keep receipts for completed pages immutable; only switch the active plan if every changed page is still pending.
      const updated = await db.batch([db.prepare(`UPDATE managed_site_imports SET plan_digest = ?6
        WHERE site_id = ?1 AND source_digest = ?7 AND plan_digest = ?5 AND actor_subject = ?3
          AND actor_client_id IS ?9 AND verification_origin = ?8 AND ${verificationFence}
          AND NOT EXISTS (SELECT 1 FROM managed_site_import_resources
            WHERE site_id = ?1 AND kind = 'page' AND source_key IN (SELECT value FROM json_each(?10)))`)
        .bind(...values, existing.plan_digest, planDigest, sourceDigest, target.verificationOrigin, serviceClientId, JSON.stringify(changedPages))]);
      if (!updated[0]?.success) throw new Error("migration replan transaction failed");
      if (updated[0]?.meta?.changes !== 1) return conflict();
      run = { ...existing, plan_digest: planDigest };
    } else run = existing;
  } else {
    const home = await db.prepare(`SELECT current_version FROM managed_pages WHERE site_id = ?1 AND page_id = 'home' AND locale = ?2
      AND path = '/' AND current_revision = 1`).bind(target.siteId, plan.locale).first<{ current_version: string }>();
    if (!home || await store.bucket.get(migratedAssetManifestKey(target.siteId))) return conflict();
    const starter = await store.site({ ...target, actor: { id: subject, cli: true } }, "cms.schema.apply");
    if (!starter || starter.generation !== null) return conflict();
    const state = plan.cms && { ...starter.state, schema: plan.cms.schema };
    const setupId = crypto.randomUUID();
    const results = await db.batch([
      db.prepare(`INSERT INTO managed_site_imports (site_id, source_digest, plan_digest, actor_subject, verification_origin, home_version, setup_id, actor_client_id)
        SELECT ?1, ?5, ?6, ?3, ?7, ?8, ?10, ?11 WHERE ${verificationFence}
          AND (?11 IS NULL OR EXISTS (SELECT 1 FROM studio_cli_grants AS grant
            WHERE grant.client_id = ?11 AND grant.project_id = ?2 AND grant.site_id = ?1
              AND grant.capability = 'site.migration-import' AND grant.delegated_by_subject = ?3
              AND (grant.expires_at IS NULL OR grant.expires_at > unixepoch())))
          AND (SELECT count(*) FROM managed_pages WHERE site_id = ?1) = 1
          AND EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ?1 AND page_id = 'home' AND locale = ?9 AND current_version = ?8)
          AND EXISTS (SELECT 1 FROM managed_sites WHERE site_id = ?1 AND page_catalog_version = 'initial' AND redirect_version = 'initial')
          AND NOT EXISTS (SELECT 1 FROM managed_cms_state WHERE site_id = ?1)
          AND NOT EXISTS (SELECT 1 FROM managed_site_redirects WHERE site_id = ?1)
        ON CONFLICT(site_id) DO NOTHING`).bind(...values, sourceDigest, planDigest, target.verificationOrigin, home.current_version, plan.locale, setupId, serviceClientId),
      ...(state ? [db.prepare(`INSERT INTO managed_cms_state (site_id, generation, state_json)
        SELECT site_id, ?2, ?3 FROM managed_site_imports WHERE site_id = ?1 AND setup_id = ?4
        ON CONFLICT(site_id) DO NOTHING`).bind(target.siteId, `import_${planDigest}`, JSON.stringify(state), setupId)] : []),
      ...(plan.redirects.length ? [db.prepare(`INSERT INTO managed_site_redirects (site_id, locale, from_path, to_path)
        SELECT ?1, json_extract(value, '$.locale'), json_extract(value, '$.fromPath'), json_extract(value, '$.toPath')
        FROM json_each(?2) WHERE EXISTS (SELECT 1 FROM managed_site_imports WHERE site_id = ?1 AND setup_id = ?3)
        ON CONFLICT(site_id, from_path) DO NOTHING`).bind(target.siteId, JSON.stringify(plan.redirects), setupId),
      db.prepare(`UPDATE managed_sites SET redirect_version = ?2 WHERE site_id = ?1 AND redirect_version = 'initial'
        AND EXISTS (SELECT 1 FROM managed_site_imports WHERE site_id = ?1 AND setup_id = ?3)`)
        .bind(target.siteId, `import_${planDigest}`, setupId)] : [])
    ]);
    if (results.some((result) => !result.success)) throw new Error("migration setup failed");
    if (results[0]?.meta?.changes !== 1) return conflict();
    run = { site_id: target.siteId, source_digest: sourceDigest, plan_digest: planDigest, actor_subject: subject, actor_client_id: serviceClientId,
      verification_origin: target.verificationOrigin, home_version: home.current_version, setup_id: setupId };
  }
  // Keep aliases and frame styles out of the per-request object so each import operation does not
  // parse the full site plan after begin has validated it.
  await store.put(planIndexKey(run), scopePlan);
  if (plan.frame) await store.put(planFrameKey(run), plan.draftFrame
    ? { published: plan.frame, draft: plan.draftFrame } : plan.frame);
  if (assetManifest) await store.put(migratedAssetManifestKey(target.siteId), assetManifest);
  return { status: "prepared", siteId: target.siteId, sourceDigest, planDigest };
}

async function existingReceipt<T>(scope: Scope, kind: "page" | "cms", sourceKey: string) {
  const row = await scope.db.prepare("SELECT receipt_json FROM managed_site_import_resources WHERE site_id = ?1 AND kind = ?2 AND source_key = ?3")
    .bind(scope.target.siteId, kind, sourceKey).first<{ receipt_json: string }>();
  return row ? JSON.parse(row.receipt_json) as T : null;
}

async function archiveDeferredPage(scope: Scope, input: Record<string, unknown>, page: { sourceUrl: string; pageId: string; locale: string; path: string }) {
  if (input.published !== undefined || input.draft !== undefined || input.publishedCmsBindings !== undefined || input.draftCmsBindings !== undefined
    || input.connections !== undefined) return { error: "invalid_import" };
  const { db, store, target, plan, run } = scope;
  const deferred = record(input.deferred, "page.deferred");
  keys(deferred, ["sourcePageId", "published", "draft"], "page.deferred");
  const pageId = identifier(deferred.sourcePageId, "page.deferred.sourcePageId");
  const sourceScope = { siteId: plan.sourceSiteId, pageId, locale: page.locale };
  const published = deferred.published === null ? null : resolveSiteImportSourceVersion(deferred.published, sourceScope, "page.deferred.published");
  const draft = resolveSiteImportSourceVersion(deferred.draft, sourceScope, "page.deferred.draft");
  if (!published?.deferredCms && !draft.deferredCms) return { error: "invalid_import" };
  const prior = await existingReceipt<{ status: "deferred" }>(scope, "page", page.sourceUrl);
  if (prior) return prior.status === "deferred" ? prior : conflict();
  await store.put(`sites/${target.siteId}/migration/deferred-pages/${run.plan_digest}/${page.pageId}.json`, deferred);
  const receipt = { ...page, status: "deferred", reason: "cms-block-conversion" };
  const result = await db.prepare(`INSERT INTO managed_site_import_resources (site_id, kind, source_key, target_id, receipt_json, transaction_id)
    SELECT ?1, 'page', ?6, ?7, ?8, ?9 WHERE ${verificationFence} AND ${runFence} ON CONFLICT DO NOTHING`)
    .bind(...guardValues(scope), page.sourceUrl, page.pageId, JSON.stringify(receipt), crypto.randomUUID()).all();
  if (!result.success) throw new Error("migration deferred page transaction failed");
  return result.meta?.changes === 1 ? receipt : conflict();
}

async function importPage(scope: Scope, value: unknown) {
  const { db, target, run, plan } = scope;
  const input = record(value, "page");
  keys(input, ["sourceUrl", "sourcePageId", "path", "locale", "title", "visibility", "published", "draft", "publishedCmsBindings", "draftCmsBindings", "connections", "deferred"], "page");
  const sourceUrl = importPageUrl(input.sourceUrl, plan.sourceOrigin, "page.sourceUrl"), { path, visibility } = input;
  const sourcePageId = identifier(input.sourcePageId, "page.sourcePageId");
  const locale = localeCode(input.locale, "page.locale"), title = line(input.title, "page.title", 120);
  if (typeof path !== "string" || validatePagePath(path) || cmsPathReserved(path) || path === "/" && locale !== plan.locale
    || plan.redirects.some(({ fromPath }) => fromPath === path) || visibility !== "public" && visibility !== "private") return { error: "invalid_import" };
  const digest = await siteImportDigest(input);
  if (!plan.pages.some((page) => page.sourceUrl === sourceUrl && page.sourcePageId === sourcePageId && page.digest === digest)) return conflict();
  const pageId = path === "/" ? "home" : await siteImportResourceId("page", target.siteId, sourceUrl);
  if (input.deferred !== undefined) return archiveDeferredPage(scope, input, { sourceUrl, pageId, locale, path });
  const firstRevision = pageId === "home" ? 2 : 1;
  const publishedRevision = input.published === null ? null : firstRevision;
  // draft: null は「下書きは公開版と同じ」。取り込みの準備で決め、別の版を作らずに公開版を下書きとして指す。
  const draftIsPublished = input.draft === null;
  if (draftIsPublished && (publishedRevision === null || input.draftCmsBindings !== undefined)) return { error: "invalid_import" };
  const draftRevision = publishedRevision === null ? firstRevision : draftIsPublished ? publishedRevision : firstRevision + 1;
  const parseDocument = (raw: unknown, revision: number) => {
    const document = parsePageDocument(raw, managedBlockContracts);
    if (document.siteId !== target.siteId || document.pageId !== pageId || document.locale !== locale || document.revision !== revision) {
      fail("page", "document does not belong to the planned target revision");
    }
    const assets = new Set(plan.assetReferences);
    if (uniqueAssetReferences(document).some((reference) => !assets.has(assetKey(reference)))) fail("page", "unmapped page asset");
    return document;
  };
  const published = publishedRevision === null ? null : parseDocument(input.published, publishedRevision);
  const draft = draftIsPublished ? published! : parseDocument(input.draft, draftRevision);
  const cmsSite = plan.cms ? await scope.store.site({ ...target, actor: { id: run.actor_subject, cli: true } }, "cms.schema.apply") : null;
  if (plan.cms && (!cmsSite || await siteImportDigest(cmsSite.state.schema) !== await siteImportDigest(plan.cms.schema))) return conflict();
  const parseBindings = (raw: unknown, document: PageDocument, at: string): CmsPageBindingsDocument | null => {
    if (raw === undefined || raw === null) return null;
    if (!cmsSite || !plan.cms) return fail(at, "CMS bindings require an imported CMS schema");
    const bindings = parseCmsPageBindings(raw, document);
    const problems = cmsPageBindingProblems(document, bindings, cmsSite.state.schema);
    if (problems.length) return fail(at, problems.map(({ message }) => message).join(" "));
    return bindings;
  };
  if (published === null && input.publishedCmsBindings != null) return { error: "invalid_import" };
  const publishedBindings = published === null ? null : parseBindings(input.publishedCmsBindings, published, "page.publishedCmsBindings");
  const draftBindings = draftIsPublished ? publishedBindings : parseBindings(input.draftCmsBindings, draft, "page.draftCmsBindings");
  const refs = new Set([draft, ...(published ? [published] : [])].flatMap((document) => walkNodes(document).flatMap(({ node }) =>
    node.type === "component" && node.block === "ManagedEmbed" ? [node.props.refId] : [])));
  const policy = refs.size ? await db.prepare("SELECT slug, public_policy_json, public_policy_version FROM managed_sites WHERE site_id = ?1")
    .bind(target.siteId).first<{ slug: string; public_policy_json: string; public_policy_version: string }>() : null;
  const frameOrigins = policy && parseManagedPublicPolicy(JSON.parse(policy.public_policy_json), target.verificationOrigin, { ignoreUnknownKeys: true })?.frameOrigins;
  const publicPath = policy ? `/s/${policy.slug}${path}` : "";
  const connections = cmsArray(input.connections ?? [], "page.connections", 100).map((raw, index) => {
    const at = `page.connections[${index}]`, entry = record(raw, at);
    keys(entry, ["refId", "src"], at);
    if (typeof entry.refId !== "string" || !MANAGED_EMBED_REF.test(entry.refId) || !refs.delete(entry.refId)) fail(at, "unexpected embed reference");
    const src = registeredNihoEmbed(entry.src, target.verificationOrigin, publicPath);
    if (!src || !frameOrigins?.includes(src.origin)) fail(at, "embed connection is outside the configured verification scope");
    return { refId: entry.refId, src: src.href };
  });
  if (refs.size) return { error: "invalid_import" };
  const prior = await existingReceipt<{ version: string; publishedRevision: number | null; draftRevision: number }>(scope, "page", sourceUrl);
  if (prior) {
    const current = await db.prepare(`SELECT managed.current_version, draft.bindings_json AS draft_bindings_json,
        (SELECT imported.bindings_json FROM managed_page_versions AS imported WHERE imported.site_id = managed.site_id
          AND imported.page_id = managed.page_id AND imported.locale = managed.locale AND imported.revision = ?4) AS published_bindings_json
      FROM managed_pages AS managed JOIN managed_page_versions AS draft ON draft.site_id = managed.site_id AND draft.page_id = managed.page_id
        AND draft.locale = managed.locale AND draft.revision = managed.current_revision
      WHERE managed.site_id = ?1 AND managed.page_id = ?2 AND managed.locale = ?3`)
      .bind(target.siteId, pageId, locale, prior.publishedRevision).first<{
        current_version: string; draft_bindings_json: string | null; published_bindings_json: string | null;
      }>();
    const expectedDraftBindings = draftBindings ? JSON.stringify(draftBindings) : null;
    const expectedPublishedBindings = publishedBindings ? JSON.stringify(publishedBindings) : null;
    return current?.current_version === prior.version && current.draft_bindings_json === expectedDraftBindings
      && current.published_bindings_json === expectedPublishedBindings ? prior : conflict();
  }
  const version = await draftVersion(run.plan_digest, sourceUrl, draftRevision), transaction = crypto.randomUUID(), documents: {
    document: PageDocument; version: string; bindingsJson: string | null;
  }[] = [
    ...(published ? [{ document: published, version: await draftVersion(run.plan_digest, sourceUrl, published.revision),
      bindingsJson: publishedBindings ? JSON.stringify(publishedBindings) : null }] : []),
    ...(draftIsPublished ? [] : [{ document: draft, version, bindingsJson: draftBindings ? JSON.stringify(draftBindings) : null }])
  ];
  const sources = [];
  for (const entry of documents) {
    const source = await storePageSource(scope.store.bucket, entry.document, entry.version);
    if (!source) return { error: "invalid_import" };
    sources.push({ revision: entry.document.revision, ...source });
  }
    const receipt = { status: "imported", sourceUrl, sourcePageId, pageId, locale, path, version, publishedRevision, draftRevision };
  const receiptFence = "EXISTS (SELECT 1 FROM managed_site_import_resources WHERE site_id = ?1 AND kind = 'page' AND source_key = ?2 AND transaction_id = ?3)";
  const results = await db.batch([
    db.prepare(`INSERT INTO managed_site_import_resources (site_id, kind, source_key, target_id, receipt_json, transaction_id)
      SELECT ?1, 'page', ?6, ?7, ?8, ?12 WHERE ${verificationFence} AND ${runFence}
        AND (?13 IS NULL OR EXISTS (SELECT 1 FROM managed_sites WHERE site_id = ?1 AND public_policy_version = ?13))
        AND NOT EXISTS (SELECT 1 FROM managed_embed_connections WHERE site_id = ?1 AND ref_id IN (SELECT value FROM json_each(?14)))
        AND ((?7 = 'home' AND EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ?1 AND page_id = ?7 AND locale = ?9 AND current_version = ?11))
          OR (?7 <> 'home' AND NOT EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ?1 AND (page_id = ?7 OR path = ?10))))
      ON CONFLICT DO NOTHING`).bind(...guardValues(scope), sourceUrl, pageId, JSON.stringify(receipt), locale, path, run.home_version, transaction, policy?.public_policy_version ?? null,
        JSON.stringify(connections.map(({ refId }) => refId))),
    ...(pageId === "home" ? [db.prepare(`UPDATE managed_pages SET title = ?4, visibility = ?5, current_revision = ?6, current_version = ?8,
        source_page_id = ?9, updated_at = unixepoch()
      WHERE site_id = ?1 AND page_id = 'home' AND locale = ?7 AND ${receiptFence}`)
      .bind(target.siteId, sourceUrl, transaction, title, visibility, draftRevision, locale, version, sourcePageId)] : [db.prepare(`INSERT INTO managed_pages
      (site_id, page_id, locale, title, path, visibility, current_version, current_revision, source_page_id)
      SELECT ?1, ?4, ?5, ?6, ?7, ?8, ?10, ?9, ?11 WHERE ${receiptFence}`)
      .bind(target.siteId, sourceUrl, transaction, pageId, locale, title, path, visibility, draftRevision, version, sourcePageId)]),
    ...(connections.length ? [db.prepare(`INSERT INTO managed_embed_connections (site_id, page_id, locale, ref_id, parent_origin, public_path, src)
      SELECT ?1, ?4, ?5, json_extract(value, '$.refId'), ?6, ?7, json_extract(value, '$.src')
      FROM json_each(?8) WHERE ${receiptFence}`)
      .bind(target.siteId, sourceUrl, transaction, pageId, locale, target.verificationOrigin, publicPath, JSON.stringify(connections))] : []),
    ...sources.map(({ revision, key, digest, linkIndex }) => {
      const entry = documents.find(({ document }) => document.revision === revision)!;
      return db.prepare(`INSERT INTO managed_page_versions
        (site_id, page_id, locale, revision, document_json, kind, created_by_subject, bindings_json, document_key, document_digest, link_index_json)
        SELECT ?1, ?4, ?5, ?6, '{}', 'initial', ?7, ?8, ?9, ?10, ?11 WHERE ${receiptFence}`)
        .bind(target.siteId, sourceUrl, transaction, pageId, locale, revision, run.actor_subject, entry.bindingsJson, key, digest, linkIndex);
    }),
    ...(pageId === "home" ? [db.prepare(`DELETE FROM managed_page_versions WHERE site_id = ?1 AND page_id = 'home' AND locale = ?4 AND revision = 1 AND ${receiptFence}`)
      .bind(target.siteId, sourceUrl, transaction, locale)] : []),
    db.prepare(`UPDATE managed_sites SET page_catalog_version = ?4 WHERE site_id = ?1 AND ${receiptFence}`)
      .bind(target.siteId, sourceUrl, transaction, `catalog.${version}`),
    db.prepare(`INSERT INTO managed_site_audit (id, project_id, site_id, actor_subject, action, page_id)
      SELECT ?4, ?5, ?1, ?6, 'page.saved', ?7 WHERE ${receiptFence}`)
      .bind(target.siteId, sourceUrl, transaction, crypto.randomUUID(), target.projectId, run.actor_subject, pageId)
  ]);
  if (results.some((result) => !result.success)) throw new Error("migration page transaction failed");
  return results[0]?.meta?.changes === 1 ? receipt : conflict();
}

async function importCmsItem(scope: Scope, value: unknown) {
  const { db, store, target, run, plan } = scope;
  if (!plan.cms) return conflict();
  const input = record(value, "item");
  keys(input, ["collectionId", "itemId", "published", "draft", "translations"], "item");
  const collectionId = cmsId(input.collectionId, "item.collectionId"), sourceItemId = cmsId(input.itemId, "item.itemId");
  const sourceKey = cmsItemKey({ collectionId, itemId: sourceItemId });
  const digest = await siteImportDigest(input);
  if (!plan.cms.items.some((item) => cmsItemKey(item) === sourceKey && item.digest === digest)) return conflict();
  const itemId = await siteImportResourceId("item", target.siteId, sourceKey), itemKey = cmsItemKey({ collectionId, itemId });
  const site = await store.site({ ...target, actor: { id: run.actor_subject, cli: true } }, "cms.schema.apply");
  if (!site || await siteImportDigest(site.state.schema) !== await siteImportDigest(plan.cms.schema)) return conflict();
  const localizationKey = cmsLocalizationItemKey(collectionId, itemId);
  const prior = await existingReceipt<{ draftRevision: string; draftLocalizationRevision?: string | null }>(scope, "cms", sourceKey);
  if (prior) return site.state.items[itemKey]?.revision === prior.draftRevision && site.state.items[itemKey]?.removedAt === null
    && (prior.draftLocalizationRevision ?? null) === (site.state.localizations?.[localizationKey]?.revision ?? null) ? prior : conflict();
  if (site.state.items[itemKey] || Object.keys(site.state.items).length >= 500) return conflict();
  const collection = cmsCollection(plan.cms.schema, collectionId);
  const makeRevision = (raw: unknown, version: "published" | "draft"): CmsItemRevision => ({
    siteId: target.siteId, schemaRevision: plan.cms!.schema.schemaRevision, collectionId, itemId, locale: plan.locale,
    revision: `rev_${version}_${digest}_${itemId.slice(5, 36)}`, values: parseCmsValues(raw, collection)
  });
  const published = input.published === null ? null : makeRevision(input.published, "published");
  // draft: null は「下書きは公開版と同じ」（値も訳も同じ）。別の revision を作らない。
  if (input.draft === null && !published) return { error: "invalid_import" };
  const draft = input.draft === null ? published! : makeRevision(input.draft, "draft");
  const revisions = published && draft !== published ? [published, draft] : [draft];
  const assets = new Set(plan.assetReferences);
  for (const { reference } of cmsReleaseAssetUses(plan.cms.schema, revisions)) {
    if (reference === null || !assets.has(assetKey(reference))) return { error: "invalid_import" };
  }
  const translation = await buildSiteImportCmsLocalization(plan.cms.schema, published, draft, input.translations);
  const publishedLocalizationRevision = translation?.published && published ? published.revision : null;
  const draftLocalizationRevision = translation?.draft ? draft.revision : null;
  const retainedBytes = site.state.retainedBytes + revisions.reduce((total, revision) => total + blobSize(revision), 0)
    + (translation?.published ? blobSize(translation.published) : 0)
    + (translation?.draft && draftLocalizationRevision !== publishedLocalizationRevision ? blobSize(translation.draft) : 0);
  if (retainedBytes > MAX_RETAINED_BYTES) return conflict();
  for (const revision of revisions) await store.put(itemBlobKey(target.siteId, plan.locale, revision), revision);
  if (translation?.published && publishedLocalizationRevision) await store.put(localizationBlobKey(target.siteId, translation.targetLocale,
    localizationKey, publishedLocalizationRevision), translation.published);
  if (translation?.draft && draftLocalizationRevision && draftLocalizationRevision !== publishedLocalizationRevision) await store.put(
    localizationBlobKey(target.siteId, translation.targetLocale, localizationKey, draftLocalizationRevision), translation.draft);
  const state: CmsState = { ...site.state, retainedBytes, items: { ...site.state.items,
    [itemKey]: { collectionId, itemId, revision: draft.revision, updatedAt: dateNow(), removedAt: null }
  }, ...(translation?.draft && draftLocalizationRevision ? { localizations: { ...site.state.localizations,
    [localizationKey]: { revision: draftLocalizationRevision, version: translation.draft.version }
  } } : {}) };
  const receipt = { status: "imported", collectionId, sourceItemId, itemId, publishedRevision: published?.revision ?? null, draftRevision: draft.revision,
    ...(translation ? { targetLocale: translation.targetLocale, publishedLocalizationRevision, draftLocalizationRevision } : {}) };
  const generation = crypto.randomUUID();
  const receiptFence = "EXISTS (SELECT 1 FROM managed_site_import_resources WHERE site_id = ?1 AND kind = 'cms' AND source_key = ?2)";
  const stateFence = `EXISTS (SELECT 1 FROM managed_cms_state WHERE site_id = ?1 AND generation = ?2)`;
  const results = await db.batch([
    db.prepare(`UPDATE managed_cms_state SET generation = ?8, state_json = ?9
      WHERE site_id = ?1 AND generation = ?6 AND ${verificationFence} AND ${runFence}
        AND NOT EXISTS (SELECT 1 FROM managed_site_import_resources WHERE site_id = ?1 AND kind = 'cms' AND source_key = ?7)`)
      .bind(...guardValues(scope), site.generation, sourceKey, generation, JSON.stringify(state)),
    db.prepare(`INSERT INTO managed_site_import_resources (site_id, kind, source_key, target_id, receipt_json, transaction_id)
      SELECT ?1, 'cms', ?3, ?4, ?5, ?2 WHERE ${stateFence}`).bind(target.siteId, generation, sourceKey, itemId, JSON.stringify(receipt)),
    ...revisions.map((revision) => db.prepare(`INSERT INTO managed_cms_revisions (site_id, revision, collection_id, item_id, locale, schema_revision)
      SELECT ?1, ?3, ?4, ?5, ?6, ?7 WHERE ${receiptFence} AND EXISTS (SELECT 1 FROM managed_cms_state WHERE site_id = ?1 AND generation = ?8)`)
      .bind(target.siteId, sourceKey, revision.revision, collectionId, itemId, plan.locale, revision.schemaRevision, generation)),
    db.prepare(`INSERT INTO managed_cms_audit (id, site_id, actor_id, operation) SELECT ?2, ?1, ?3, 'cms.migration-import' WHERE ${stateFence}`)
      .bind(target.siteId, generation, run.actor_subject)
  ]);
  if (results.some((result) => !result.success)) throw new Error("migration CMS transaction failed");
  return results[0]?.meta?.changes === 1 ? receipt : conflict();
}

type ImportedPage = { status: string; sourcePageId: string; pageId: string; locale: string; version: string;
  publishedRevision: number | null; draftRevision: number };
type ImportedItem = { collectionId: string; itemId: string; publishedRevision: string | null; publishedLocalizationRevision?: string | null };

/**
 * 取り込んだ公開版を、次の全ページ公開の対象にします。固定ページの公開ポインターと CMS release を一度に確定し、
 * 公開 manifest は切り替えません。下書きは保ちます。
 */
async function finalizeImport(scope: Scope, verified: boolean) {
  const { db, store, target, run, plan } = scope;
  const stored = await db.prepare("SELECT kind, receipt_json FROM managed_site_import_resources WHERE site_id = ?1")
    .bind(target.siteId).all<{ kind: "page" | "cms"; receipt_json: string }>();
  if (!stored.success || !stored.results) throw new Error("migration receipt lookup failed");
  const receipts = <T>(kind: "page" | "cms") => stored.results!.filter((row) => row.kind === kind).map((row) => JSON.parse(row.receipt_json) as T);
  const pages = receipts<ImportedPage>("page"), items = receipts<ImportedItem>("cms");
  if (pages.length !== plan.pages.length || pages.some(({ status }) => status !== "imported")
    || items.length !== (plan.cms?.items.length ?? 0)) return { error: "migration_incomplete" };
  const published = pages.filter(({ publishedRevision }) => publishedRevision !== null), pointers = JSON.stringify(published);
  const japanesePublishedBySource = new Map(pages.filter(({ publishedRevision, locale }) => publishedRevision !== null
    && locale.split("-", 1)[0]!.toLowerCase() === "ja").map(({ sourcePageId, publishedRevision }) => [sourcePageId, publishedRevision!]));
  const englishVersions = pages.flatMap((page) => {
    const sourceRevision = page.locale.split("-", 1)[0]!.toLowerCase() === "en"
      ? japanesePublishedBySource.get(page.sourcePageId) : undefined;
    if (sourceRevision === undefined) return [];
    return [...new Set([page.publishedRevision, page.draftRevision].filter((revision): revision is number => revision !== null))]
      .map((revision) => ({ ...page, revision, sourceRevision }));
  });
  const stampEnglishProvenance = englishVersions.map((page) => db.prepare(`UPDATE managed_page_versions
    SET source_revision = ?6 WHERE site_id = ?1 AND page_id = ?7 AND locale = ?8 AND revision = ?9 AND kind = 'initial'
      AND source_revision IS NULL AND ${verificationFence} AND ${runFence}
      AND EXISTS (SELECT 1 FROM managed_pages AS translated
        JOIN managed_pages AS source ON source.site_id = translated.site_id AND source.source_page_id = translated.source_page_id
          AND lower(substr(source.locale, 1, 2)) = 'ja'
        JOIN managed_page_versions AS source_version ON source_version.site_id = source.site_id
          AND source_version.page_id = source.page_id AND source_version.locale = source.locale AND source_version.revision = ?6
        WHERE translated.site_id = ?1 AND translated.page_id = ?7 AND translated.locale = ?8
          AND translated.source_page_id = ?10)`)
      .bind(...guardValues(scope), page.sourceRevision, page.pageId, page.locale, page.revision, page.sourcePageId));
  const site = plan.cms ? await store.site({ ...target, actor: { id: run.actor_subject, cli: true } }, "cms.publish") : null;
  if (plan.cms && !site) return conflict();
  const releasePrefix = `release_import_${run.plan_digest.slice(0, 32)}_`;
  const pointerMatches = async (revision: string) => (await db.prepare(`SELECT count(*) AS count FROM json_each(?2) AS entry
      JOIN managed_pages AS page ON page.site_id = ?1 AND page.page_id = json_extract(entry.value, '$.pageId')
        AND page.locale = json_extract(entry.value, '$.locale') AND ${revision}`)
    .bind(target.siteId, pointers).first<{ count: number }>())?.count === published.length;
  const receipt = { status: "finalized", siteId: target.siteId, sourceDigest: run.source_digest, planDigest: run.plan_digest,
    publishedPages: published.length };
  if (site ? site.state.current?.id.startsWith(releasePrefix)
    : await pointerMatches("page.published_revision = json_extract(entry.value, '$.publishedRevision')")) return receipt;
  if (!verified) return { error: "verification_target_required" };
  // 公開版と下書きを別々に保持し、ページ公開版と同じ確定で設定する。
  let draftFrameStyles: Awaited<ReturnType<typeof putManagedSiteStyles>> | null = null;
  let publishedFrameStyles: Awaited<ReturnType<typeof putManagedSiteStyles>> | null = null;
  let frameBytes = 0;
  if (plan.hasFrame) {
    const state = await db.prepare("SELECT draft_version, published_version FROM managed_site_styles WHERE site_id = ?1")
      .bind(target.siteId).first<{ draft_version: string; published_version: string }>();
    if (!state || state.draft_version !== "initial" || state.published_version !== "initial") return conflict();
    const frame = await store.bucket.get(planFrameKey(run));
    if (!frame) return conflict();
    let frameValue: NonNullable<Plan["frame"]>, draftFrameValue: NonNullable<Plan["frame"]>;
    try {
      const storedFrame = record(await frame.json<unknown>(), "import.frame");
      if (Object.hasOwn(storedFrame, "published") || Object.hasOwn(storedFrame, "draft")) {
        keys(storedFrame, ["published", "draft"], "import.frame");
        frameValue = storedFrame.published as NonNullable<Plan["frame"]>;
        draftFrameValue = storedFrame.draft as NonNullable<Plan["frame"]>;
      } else frameValue = draftFrameValue = storedFrame as NonNullable<Plan["frame"]>;
    } catch { return conflict(); }
    publishedFrameStyles = await putManagedSiteStyles(store, target.siteId, { frame: frameValue });
    const sameFrame = await siteImportDigest(frameValue) === await siteImportDigest(draftFrameValue);
    draftFrameStyles = sameFrame ? publishedFrameStyles : await putManagedSiteStyles(store, target.siteId, { frame: draftFrameValue });
    frameBytes = draftFrameStyles.bytes + (sameFrame ? 0 : publishedFrameStyles.bytes);
  }
  const setFrame = (guard: string) => `UPDATE managed_site_styles SET draft_version = ?8, draft_key = ?9, draft_digest = ?10,
      published_version = ?11, published_key = ?12, published_digest = ?13, retained_bytes = retained_bytes + ?14,
      updated_at = unixepoch(), updated_by_subject = ?3
    WHERE site_id = ?1 AND draft_version = 'initial' AND published_version = 'initial' AND ${guard}`;
  const frameValues = draftFrameStyles && publishedFrameStyles
    ? [draftFrameStyles.version, draftFrameStyles.key, draftFrameStyles.digest,
      publishedFrameStyles.version, publishedFrameStyles.key, publishedFrameStyles.digest, frameBytes] as const : null;
  // Every imported page must still be the imported draft: a later edit means the plan no longer describes the site.
  const unchanged = `(SELECT count(*) FROM json_each(?6) AS entry JOIN managed_pages AS page ON page.site_id = ?1
      AND page.page_id = json_extract(entry.value, '$.pageId') AND page.locale = json_extract(entry.value, '$.locale')
    WHERE page.current_version = json_extract(entry.value, '$.version') AND page.published_revision IS NULL) = ?7`;
  const setPointers = (entries: "?3" | "?6", guard: string) => `UPDATE managed_pages SET published_revision = json_extract(entry.value, '$.publishedRevision')
    FROM json_each(${entries}) AS entry WHERE managed_pages.site_id = ?1 AND managed_pages.page_id = json_extract(entry.value, '$.pageId')
      AND managed_pages.locale = json_extract(entry.value, '$.locale') AND ${guard}`;
  if (!site) {
    const guard = `${verificationFence} AND ${runFence} AND ${unchanged}`;
    // 枠は、ページの公開版を確定する前の「未確定」の条件で先に書く（同じバッチで一緒に確定する）。
    const results = await db.batch([
      ...stampEnglishProvenance,
      ...(frameValues ? [db.prepare(setFrame(guard)).bind(...guardValues(scope), pointers, published.length, ...frameValues)] : []),
      db.prepare(setPointers("?6", guard)).bind(...guardValues(scope), pointers, published.length)
    ]);
    if (results.some((result) => !result.success)) throw new Error("migration finalize transaction failed");
    return stampEnglishProvenance.every((_, index) => results[index]?.meta?.changes === 1)
      && results.at(-1)?.meta?.changes === published.length
      && (!frameValues || results[stampEnglishProvenance.length]?.meta?.changes === 1) ? receipt : conflict();
  }
  if (site.state.current || site.state.localizedReleases || await siteImportDigest(site.state.schema) !== await siteImportDigest(plan.cms!.schema)) return conflict();
  const pins = items.flatMap(({ collectionId, itemId, publishedRevision }) =>
    publishedRevision === null ? [] : [{ collectionId, itemId, revision: publishedRevision }]);
  const context = await releaseContext(store, site, pins);
  const source = planCmsRelease({ siteId: target.siteId, locale: site.state.locale, schemaRevision: site.state.schema.schemaRevision,
    routeTableRevision: context.routeTable.revision, expectedReleaseId: null, items: pins, redirects: [] }, opaque(releasePrefix.slice(0, -1)), context);
  if (source.status !== "ready") return source.status === "invalid" ? { error: "invalid_import", problems: source.problems } : conflict();
  const targetLocale = cmsLocalizationTargetLocale(site.state.locale);
  const sourceItems = await Promise.all(pins.map((pin) => store.item(target.siteId, site.state.locale, pin)));
  const translated = new Map(items.map((item) => [cmsItemKey(item), item.publishedLocalizationRevision ?? null]));
  const overlays = await Promise.all(sourceItems.map(async (item) => {
    const units = await collectCmsLocalizationUnits(site.state.schema, item, targetLocale, STUDIO_CMS_LOCALIZATION_OPTIONS), revision = translated.get(cmsItemKey(item));
    if (!revision) return createCmsLocalizationOverlay(units);
    const blob = await store.bucket.get(localizationBlobKey(target.siteId, targetLocale, cmsLocalizationItemKey(item.collectionId, item.itemId), revision));
    if (!blob) throw new Error("migration translation unavailable");
    return parseCmsLocalizationOverlay(await blob.json(), units);
  }));
  const targetRevisions = await Promise.all(sourceItems.map(async ({ collectionId, itemId }) => ({ collectionId, itemId,
    revision: `rev_import_${await siteImportDigest([run.plan_digest, targetLocale, collectionId, itemId])}` })));
  const at = dateNow(), released = source.proposal.snapshot;
  const putRelease = (snapshot: typeof released) => Promise.all([
    store.put(routeTableKey(target.siteId, snapshot.locale, snapshot.routeTable.revision), snapshot.routeTable),
    store.put(snapshotKey(target.siteId, snapshot.releaseId), snapshot)
  ]);
  // 翻訳先は、これから確定する原文 release の公開パスも予約済みとして計画する。
  await putRelease(released);
  const localizedContext = await localizationReleaseContext(store, { ...site, state: { ...site.state,
    current: { id: released.releaseId, at }, routeTableRevision: released.routeTable.revision } }, targetLocale);
  const localized = await planCmsLocalizationRelease({ schema: site.state.schema, sourceLocale: site.state.locale, targetLocale, sourceItems,
    overlays, targetRevisions, redirects: [], routeTableRevision: localizedContext.routeTable.revision, expectedReleaseId: null,
    releaseId: opaque(`${releasePrefix}${targetLocale}`), context: localizedContext,
    publicAssets: (schema, entries) => store.publicAssets(schema, entries) });
  if (localized.status !== "ready") return localized.status === "invalid" ? { error: "invalid_import", problems: localized.problems } : conflict();
  const translatedRelease = localized.proposal.snapshot, snapshots = [released, translatedRelease];
  const retainedBytes = site.state.retainedBytes + localized.revisions.reduce((total, item) => total + blobSize(item), 0)
    + snapshots.reduce((total, snapshot) => total + blobSize(snapshot) + blobSize(snapshot.routeTable), 0);
  if (snapshots.some((snapshot) => blobSize(snapshot) > MAX_SNAPSHOT) || retainedBytes > MAX_RETAINED_BYTES) return conflict();
  await Promise.all([putRelease(translatedRelease),
    ...localized.revisions.map((item) => store.put(itemBlobKey(target.siteId, targetLocale, item), item))]);
  const state: CmsState = { ...site.state, retainedBytes, current: { id: released.releaseId, at }, routeTableRevision: released.routeTable.revision,
    localizedReleases: { [targetLocale]: { id: translatedRelease.releaseId, at, routeTableRevision: translatedRelease.routeTable.revision } } };
  const generation = opaque("tx");
  const guard = "EXISTS (SELECT 1 FROM managed_cms_state WHERE site_id = ?2 AND generation = ?1)";
  const results = await db.batch([
    ...stampEnglishProvenance,
    db.prepare(`UPDATE managed_cms_state SET generation = ?9, state_json = ?10
      WHERE site_id = ?1 AND generation = ?8 AND ${verificationFence} AND ${runFence} AND ${unchanged}`)
      .bind(...guardValues(scope), pointers, published.length, site.generation, generation, JSON.stringify(state)),
    db.prepare(setPointers("?3", "EXISTS (SELECT 1 FROM managed_cms_state WHERE site_id = ?1 AND generation = ?2)"))
      .bind(target.siteId, generation, pointers),
    ...(frameValues ? [db.prepare(`UPDATE managed_site_styles SET draft_version = ?3, draft_key = ?4, draft_digest = ?5,
        published_version = ?6, published_key = ?7, published_digest = ?8, retained_bytes = retained_bytes + ?9, updated_at = unixepoch()
      WHERE site_id = ?1 AND draft_version = 'initial' AND published_version = 'initial'
        AND EXISTS (SELECT 1 FROM managed_cms_state WHERE site_id = ?1 AND generation = ?2)`)
      .bind(target.siteId, generation, ...frameValues)] : []),
    ...localized.revisions.map((item) => db.prepare(`INSERT INTO managed_cms_revisions (site_id, revision, collection_id, item_id, locale, schema_revision)
      SELECT ?2, ?3, ?4, ?5, ?6, ?7 WHERE ${guard}`)
      .bind(generation, target.siteId, item.revision, item.collectionId, item.itemId, targetLocale, item.schemaRevision)),
    ...(await Promise.all(snapshots.map(async (snapshot) => [
      db.prepare(`INSERT INTO managed_cms_releases (site_id, release_id) SELECT ?2, ?3 WHERE ${guard}`)
        .bind(generation, target.siteId, snapshot.releaseId),
      await store.deliveryEvent(generation, snapshot, guard)
    ]))).flat(),
    db.prepare(`INSERT INTO managed_cms_audit (id, site_id, actor_id, operation) SELECT ?1, ?2, ?3, 'cms.migration-import' WHERE ${guard}`)
      .bind(generation, target.siteId, run.actor_subject)
  ]);
  if (results.some((result) => !result.success)) throw new Error("migration finalize transaction failed");
  const frameResultIndex = stampEnglishProvenance.length + 2;
  return stampEnglishProvenance.every((_, index) => results[index]?.meta?.changes === 1)
    && results[stampEnglishProvenance.length]?.meta?.changes === 1
    && results[stampEnglishProvenance.length + 1]?.meta?.changes === published.length
    && (!frameValues || results[frameResultIndex]?.meta?.changes === 1) ? receipt : conflict();
}

async function verifiedTarget(store: CmsStore, siteId: string, projectId: string, subject: string, previewOrigin: string | null, target: Target,
  serviceClientId: string | null) {
  if (!previewOrigin || target.verificationOrigin !== previewOrigin || target.siteId !== siteId || target.projectId !== projectId) return false;
  return !!await store.db.prepare(`SELECT 1 AS allowed WHERE ${verificationFence}
    AND (?5 IS NULL OR EXISTS (SELECT 1 FROM studio_cli_grants AS grant
      WHERE grant.client_id = ?5 AND grant.project_id = ?2 AND grant.site_id = ?1
        AND grant.capability = 'site.migration-import' AND grant.delegated_by_subject = ?3
        AND (grant.expires_at IS NULL OR grant.expires_at > unixepoch())))`)
    .bind(siteId, projectId, subject, new URL(previewOrigin).hostname, serviceClientId).first<{ allowed: number }>();
}

async function importScope(store: CmsStore, target: Target, subject: string, sourceDigest: string, serviceClientId: string | null): Promise<Scope | null> {
  const { db } = store, { siteId, verificationOrigin } = target;
  const run = await db.prepare("SELECT * FROM managed_site_imports WHERE site_id = ?1").bind(siteId).first<Run>();
  if (!run || run.source_digest !== sourceDigest || run.actor_subject !== subject || run.actor_client_id !== serviceClientId
    || run.verification_origin !== verificationOrigin) return null;
  // begin で厳密に検証した外部プランから作った小さな実行索引。digest を含むキーへ
  // 保存し、owner・target・run は毎回照合する。全サイトの本文・alias は再読込しない。
  const plan = await storedScopePlan(store, run);
  if (!plan) return null;
  return { db, store, target, run, plan };
}

function siteImportChecksumBytes(digest: string): ArrayBuffer {
  const checksum = new ArrayBuffer(32), bytes = new Uint8Array(checksum);
  for (let index = 0; index < bytes.length; index++) bytes[index] = Number.parseInt(digest.slice(index * 2, index * 2 + 2), 16);
  return checksum;
}

function siteImportChecksumHex(checksum: ArrayBuffer): string {
  return Array.from(new Uint8Array(checksum), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function matchesStoredSiteImportAsset(object: { size: number; checksums?: { sha256?: ArrayBuffer } } | null,
  contentDigest: string, byteLength: number): boolean {
  if (!object || object.size !== byteLength) return false;
  const checksum = object.checksums?.sha256;
  // Legacy uploads were hashed before R2.put; newer uploads expose R2's verified checksum.
  return checksum === undefined || siteImportChecksumHex(checksum) === contentDigest;
}

function isInvalidSiteImportAssetChecksum(error: unknown): boolean {
  return error instanceof Error && /\b(?:10013|10014|10037)\b/u.test(error.message);
}

export async function managedSiteImportAsset(store: CmsStore, siteId: string, projectId: string, subject: string,
  previewOrigin: string | null, request: Request, contentDigest: string, serviceClientId: string | null = null) {
  let target: Target;
  try {
    target = parseSiteImportTarget({ projectId: request.headers.get("X-Import-Project"), siteId,
      verificationOrigin: request.headers.get("X-Import-Verification-Origin") });
  } catch { return { error: "invalid_import" }; }
  const sourceDigest = request.headers.get("X-Import-Source-Digest");
  if (!sourceDigest || !SITE_IMPORT_DIGEST.test(sourceDigest) || request.headers.get("Content-Type") !== "application/octet-stream") {
    return { error: "invalid_import" };
  }
  if (!await verifiedTarget(store, siteId, projectId, subject, previewOrigin, target, serviceClientId)) return { error: "verification_target_required" };
  const scope = await importScope(store, target, subject, sourceDigest, serviceClientId);
  const asset = scope?.plan.assetDigests.find(({ contentSha256 }) => contentSha256 === contentDigest);
  if (!scope || !asset) return conflict();
  const body = request.body;
  if (!body || request.headers.get("Content-Length") !== String(asset.byteLength)) return { error: "invalid_import" };
  const key = `sites/${siteId}/migration/assets/${contentDigest}`;
  const existing = await store.db.prepare("SELECT 1 AS found FROM managed_site_import_asset_blobs WHERE site_id = ?1 AND content_digest = ?2")
    .bind(siteId, contentDigest).first<{ found: number }>();
  if (existing) {
    return await matchesStoredSiteImportAsset(await store.bucket.head(key), contentDigest, asset.byteLength)
      ? { status: "imported", contentSha256: contentDigest } : conflict();
  }

  let stored;
  try {
    stored = await store.bucket.put(key, body, { sha256: siteImportChecksumBytes(contentDigest),
      onlyIf: new Headers({ "If-None-Match": "*" }) });
  } catch (error) {
    if (isInvalidSiteImportAssetChecksum(error)) return { error: "invalid_import" };
    throw error;
  }
  if (stored ? !matchesStoredSiteImportAsset(stored, contentDigest, asset.byteLength)
    || stored.checksums?.sha256 === undefined : !matchesStoredSiteImportAsset(await store.bucket.head(key), contentDigest, asset.byteLength)) return conflict();

  const result = await store.db.prepare(`INSERT INTO managed_site_import_asset_blobs (site_id, content_digest)
    SELECT ?1, ?6 WHERE ${verificationFence} AND ${runFence} ON CONFLICT DO NOTHING`)
    .bind(...guardValues(scope), contentDigest).all();
  if (!result.success) throw new Error("migration asset transaction failed");
  if (result.meta?.changes !== 1 && !await verifiedTarget(store, siteId, projectId, subject, previewOrigin, target, serviceClientId)) return conflict();
  return { status: "imported", contentSha256: contentDigest };
}

export async function managedSiteImport(store: CmsStore, siteId: string, projectId: string, subject: string,
  previewOrigin: string | null, body: Record<string, unknown>, serviceClientId: string | null = null) {
  const { db } = store;
  let target: Target;
  try {
    keys(body, ["target", "sourceDigest", "action", "payload"], "import");
    target = parseSiteImportTarget(body.target);
    if (typeof body.sourceDigest !== "string" || !SITE_IMPORT_DIGEST.test(body.sourceDigest)) return { error: "invalid_import" };
  } catch { return { error: "invalid_import" }; }
  const verified = await verifiedTarget(store, siteId, projectId, subject, previewOrigin, target, serviceClientId);
  // 確定後は release があるため新規取込の条件を外れる。確定の再送だけは、同じ対象なら受領内容を返す。
  if (!verified && (body.action !== "finalize" || target.siteId !== siteId || target.projectId !== projectId
    || target.verificationOrigin !== previewOrigin)) return { error: "verification_target_required" };
  if (body.action === "begin") return begin(db, store, target, subject, body.sourceDigest, body.payload, serviceClientId);
  if (body.action !== "page" && body.action !== "cms" && body.action !== "finalize") return { error: "invalid_import" };
  const scope = await importScope(store, target, subject, body.sourceDigest, serviceClientId);
  if (body.action === "finalize") return scope ? finalizeImport(scope, verified) : verified ? conflict() : { error: "verification_target_required" };
  if (!scope) return conflict();
  const { plan } = scope;
  if (plan.assetDigests.length) {
    const count = await db.prepare("SELECT count(*) AS count FROM managed_site_import_asset_blobs WHERE site_id = ?1")
      .bind(siteId).first<{ count: number }>();
    if (count?.count !== plan.assetDigests.length) return conflict();
    const assets = await store.bucket.get(migratedAssetManifestKey(siteId));
    if (!assets || await siteImportDigest(await assets.json()) !== plan.assetManifestDigest) return conflict();
  }
  return body.action === "page" ? importPage(scope, body.payload) : importCmsItem(scope, body.payload);
}
