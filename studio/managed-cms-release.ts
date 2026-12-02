import { planCmsRelease, revalidateCmsRelease, type CmsItemRevision, type CmsProblem, type CmsReleaseContext, type CmsReleasePin, type CmsReleaseSnapshot, type CmsRouteTable } from "../src/cms-v2.js";
import { cmsItemKey } from "../src/cms-v2-schema.js";
import { isIsoTimestamp } from "../src/collection-model.js";
import { cmsLocalizedSchema } from "./managed-cms-localization.js";
import { managedCmsPublicationBase, publishCmsRelease, type ManagedD1 } from "./managed-sites.js";
import { escapeHtml } from "./managed-cms-model.js";
import { cmsCollectionPath as collectionPath, previewCmsContent as previewContent } from "./managed-cms-static.js";
import {
  CmsStore, MAX_ITEMS, cmsPathReserved, dateNow, iso, nowSeconds, opaque, type Site, type Job, type JobPayload
} from "./managed-cms-store.js";

export { escapeHtml };

export { collectionPath, previewContent };

export function releaseImpacts(snapshot: CmsReleaseSnapshot, currentRoutes: CmsRouteTable): CmsProblem[] {
  const listPaths = snapshot.schema.collections.flatMap(({ pathPrefix }) => {
    const path = collectionPath(pathPrefix);
    return path === null ? [] : [path];
  });
  const root = snapshot.sourceLocale && snapshot.sourceLocale !== snapshot.locale ? `/${snapshot.locale}/cms` : "/cms";
  const localized = snapshot.sourceLocale !== undefined && snapshot.sourceLocale !== snapshot.locale;
  const allowedCmsPath = localized
    ? (path: string) => path === root || path.startsWith(`${root}/`)
    : cmsPathReserved;
  const fixedRoutes = new Set<string>(), priorCmsPaths = new Set<string>();
  for (const entry of currentRoutes.reservations) {
    if (entry.kind === "cms-item" || entry.kind === "redirect" && entry.owner === "cms") priorCmsPaths.add(entry.path);
    else if (entry.kind !== "reserved" || !entry.reservationId.startsWith("cms_route_")) fixedRoutes.add(entry.path);
  }
  const explicitCollections = new Set(snapshot.schema.collections.filter(({ pathField }) => pathField).map(({ id }) => id));
  const explicitItemPaths = new Set<string>();
  const paths = [root, ...listPaths].map((path) => ({ path, allowed: allowedCmsPath(path) }));
  for (const { path, collectionId } of snapshot.items) {
    if (path === null) continue;
    if (explicitCollections.has(collectionId)) explicitItemPaths.add(path);
    paths.push({ path, allowed: explicitItemPaths.has(path) || allowedCmsPath(path) });
  }
  paths.push(...snapshot.redirects.map(({ from, to }) => ({ path: from,
    allowed: allowedCmsPath(from) || explicitItemPaths.has(to) || priorCmsPaths.has(from) })));
  const seen = new Set<string>();
  return paths.flatMap(({ path, allowed }): CmsProblem[] => {
    const invalid = !allowed || fixedRoutes.has(path) || seen.has(path);
    seen.add(path);
    return invalid ? [{ code: "route", path, message: "CMS の一覧・詳細・転送パスが固定ページまたは別の CMS パスと重複しています。" }] : [];
  });
}

const stringList = (value: unknown) => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

/**
 * 前回の release に含まれていて時刻の無い項目（旧形式・取込の release）の初期の時刻（#704）。前回の release の項目がすべて時刻を持てば何も読まない。
 * 1. その collection の詳細テンプレートが Article の公開日・更新日に割り当てた欄（`detail.seo`）の値。更新日が無ければ公開日。
 * 2. 無ければ、前回の release を公開した時刻（全項目が同じ時刻になるが、以後は項目ごとに固定される）。
 */
export async function cmsInitialItemTimes(store: CmsStore, siteId: string, locale: string,
  previous: CmsReleaseSnapshot | null): Promise<CmsReleaseContext["initialTimes"]> {
  if (!previous?.items.some((item) => !item.firstPublishedAt || !item.contentModifiedAt)) return undefined;
  const [released, bound] = await Promise.all([
    store.db.prepare("SELECT released_at FROM managed_cms_releases WHERE site_id = ?1 AND release_id = ?2")
      .bind(siteId, previous.releaseId).first<{ released_at: number }>(),
    // 公開中と編集中の版の結び付け。公開中の版を先に見る。
    store.db.prepare(`SELECT version.bindings_json FROM managed_pages AS page JOIN managed_page_versions AS version
        ON version.site_id = page.site_id AND version.page_id = page.page_id AND version.locale = page.locale
       AND version.revision IN (page.published_revision, page.current_revision)
      WHERE page.site_id = ?1 AND page.locale = ?2 AND version.bindings_json IS NOT NULL
      ORDER BY CASE WHEN version.revision = page.published_revision THEN 0 ELSE 1 END, page.path, page.page_id`)
      .bind(siteId, locale).all<{ bindings_json: string }>()
  ]);
  if (!bound.success) throw new Error("CMS template lookup failed");
  const fields = new Map<string, { readonly published: string[]; readonly modified: string[] }>();
  for (const { bindings_json } of bound.results ?? []) {
    let detail: { collectionId?: unknown; seo?: { datePublished?: unknown; dateModified?: unknown } } | undefined;
    try { detail = (JSON.parse(bindings_json) as { detail?: typeof detail }).detail; } catch { continue; }
    if (!detail || typeof detail.collectionId !== "string" || !detail.seo) continue;
    const entry = fields.get(detail.collectionId) ?? { published: [], modified: [] };
    for (const id of stringList(detail.seo.datePublished)) if (!entry.published.includes(id)) entry.published.push(id);
    for (const id of stringList(detail.seo.dateModified)) if (!entry.modified.includes(id)) entry.modified.push(id);
    fields.set(detail.collectionId, entry);
  }
  const releasedAt = released ? iso(released.released_at) : undefined;
  return (item) => {
    const ids = fields.get(item.collectionId);
    const date = (list: readonly string[] | undefined) => list?.map((id) => item.values[id]).find(isIsoTimestamp);
    const published = date(ids?.published), modified = date(ids?.modified) ?? published;
    const firstPublishedAt = published ?? releasedAt, contentModifiedAt = modified ?? releasedAt;
    return { ...(firstPublishedAt ? { firstPublishedAt } : {}), ...(contentModifiedAt ? { contentModifiedAt } : {}) };
  };
}

/**
 * 元の言語の release の計画に渡す入力。`published` は公開中の版が使う release（省略すると CMS の state の release）で、
 * 項目の時刻はこの release から引き継ぐ。
 */
export async function releaseContext(store: CmsStore, site: Site, pins: readonly CmsReleasePin[],
  published?: CmsReleaseSnapshot | null): Promise<CmsReleaseContext> {
  const [approved, currentRoutes, previous] = await Promise.all([
    store.approvedPins(site, pins), store.routeTable(site, "cms.publish"),
    published !== undefined ? published : site.state.current ? store.snapshot(site.siteId, site.state.current.id) : null
  ]);
  const initialTimes = await cmsInitialItemTimes(store, site.siteId, site.state.locale, previous);
  const cmsOwned = (entry: CmsRouteTable["reservations"][number]) => entry.kind === "cms-item"
    || entry.kind === "redirect" && entry.owner === "cms"
    || entry.kind === "reserved" && entry.reservationId.startsWith("cms_route_");
  const routeTable = published !== undefined && (published?.releaseId ?? null) !== (site.state.current?.id ?? null)
    ? { ...currentRoutes, reservations: [...currentRoutes.reservations.filter((entry) => !cmsOwned(entry)),
      ...(published?.routeTable?.reservations.filter(cmsOwned) ?? [])] }
    : currentRoutes;
  const revisions = new Map(await Promise.all(approved.map(async (pin) =>
    [pin.revision, await store.item(site.siteId, site.state.locale, pin)] as const)));
  const publicAssets = await store.publicAssets(site.state.schema, [...revisions.values()]);
  return {
    schema: site.state.schema, locale: site.state.locale, currentReleaseId: site.state.current?.id ?? null,
    routeTable, publicAssets,
    readRevision: (pin) => revisions.get(pin.revision),
    isRemoved: (pin) => !site.state.items[cmsItemKey(pin)] || site.state.items[cmsItemKey(pin)]!.removedAt !== null,
    impact: (snapshot) => releaseImpacts(snapshot, routeTable),
    // Worker runs without a DOM parser. This initial renderer preserves rich text as inert text.
    publicRichText: ({ html }) => escapeHtml(html), now: dateNow(), previous, ...(initialTimes ? { initialTimes } : {})
  };
}

/** Plan one release that publishes the saved drafts and keeps every other published pin. Shared by cms-publish and publish --changed. */
export async function planCmsDraftRelease(store: CmsStore, site: Site, current: CmsReleaseSnapshot | null,
  drafts: readonly { readonly item: CmsItemRevision; readonly path: string | null }[], redirect: boolean) {
  const keys = new Set(drafts.map(({ item }) => cmsItemKey(item)));
  let redirects = current?.redirects ?? [];
  for (const { item, path: after } of drafts) {
    const before = current?.items.find((entry) => cmsItemKey(entry) === cmsItemKey(item))?.path;
    redirects = redirects.flatMap((entry) => {
      if (entry.from === after) return [];
      if (entry.to === before && before !== after) return redirect && after ? [{ from: entry.from, to: after }] : [];
      return [entry];
    });
    if (redirect && before && after && before !== after) redirects = [...redirects, { from: before, to: after }];
  }
  const items = [...(current?.items ?? []).filter((entry) => !keys.has(cmsItemKey(entry))), ...drafts.map(({ item }) => item)]
    .map(({ collectionId, itemId, revision }) => ({ collectionId, itemId, revision }));
  const release = await releaseContext(store, site, items, current);
  return planCmsRelease({ siteId: site.siteId, locale: site.state.locale, schemaRevision: site.state.schema.schemaRevision,
    routeTableRevision: release.routeTable.revision, expectedReleaseId: release.currentReleaseId, items, redirects }, opaque("release"), release);
}

const MAX_ATTEMPTS = 5;
const LEASE_SECONDS = 60;
const RELEASE_JOB_OVERHEAD = 10;
const MAX_JOB_BUDGET = RELEASE_JOB_OVERHEAD + MAX_ITEMS;

// One job of the maximum item set fits in one bounded pass. Publishing completes in its own request (publishCmsRelease);
// Cron only delivers reservations and release jobs recorded before that (#528). Both go away in stage 4.
const JOB_COST = `CASE kind WHEN 'verify' THEN 3 + json_array_length(payload_json, '$.keys')
                     ELSE ${RELEASE_JOB_OVERHEAD} + json_array_length(payload_json, '$.pins') END`;

async function localizedReleaseContext(store: CmsStore, site: Site, snapshot: CmsReleaseSnapshot): Promise<CmsReleaseContext> {
  const [routeTable, revisions] = await Promise.all([
    store.routeTable(site, "cms.publish", snapshot.locale),
    Promise.all(snapshot.items.map((pin) => store.item(site.siteId, snapshot.locale, pin)))
  ]);
  const revisionByKey = new Map(revisions.map((item) => [cmsItemKey(item), item]));
  return { schema: cmsLocalizedSchema(site.state.schema, snapshot.locale), locale: snapshot.locale, sourceLocale: site.state.locale,
    currentReleaseId: site.state.localizedReleases?.[snapshot.locale]?.id ?? null, routeTable,
    publicAssets: await store.publicAssets(snapshot.schema, revisions), readRevision: (pin) => revisionByKey.get(cmsItemKey(pin)),
    isRemoved: (pin) => !site.state.items[cmsItemKey(pin)] || site.state.items[cmsItemKey(pin)]!.removedAt !== null,
    impact: (candidate) => releaseImpacts(candidate, routeTable), publicRichText: ({ html }) => escapeHtml(html) };
}

async function claim(db: ManagedD1, id: string | null, at: number, budget: number) {
  const lease = opaque("lease");
  return db.prepare(`UPDATE managed_cms_outbox SET lease_id = ?1, lease_until = ?2, attempts = attempts + 1
    WHERE id = (SELECT id FROM managed_cms_outbox WHERE (?3 IS NULL OR id = ?3) AND state = 'pending'
      AND available_at <= ?4 AND (lease_until IS NULL OR lease_until <= ?4) AND (${JOB_COST}) <= ?5
      ORDER BY available_at, id LIMIT 1)
    RETURNING *, (${JOB_COST}) AS cost, (SELECT project_id FROM sites WHERE id = site_id) AS project_id`)
    .bind(lease, at + LEASE_SECONDS, id, at, budget).first<Job & { cost: number }>();
}

async function endAttempt(store: CmsStore, job: Job, at: number, outcome: "verified" | "conflict" | "unavailable") {
  const state = outcome === "verified" ? "delivered" : outcome === "conflict" || job.attempts >= MAX_ATTEMPTS ? "dead" : "pending";
  const next = at + Math.min(15 * 60, 2 ** job.attempts * 15);
  const result = await store.db.prepare(`UPDATE managed_cms_outbox SET state = ?3, available_at = ?4, lease_until = NULL, lease_id = NULL, failure = ?5
    WHERE id = ?1 AND lease_id = ?2 AND state = 'pending'`)
    .bind(job.id, job.lease_id, state, next, outcome === "verified" ? null : outcome).all();
  if (!result.success) throw new Error("CMS job acknowledgement failed");
}

/** 予約と、要求の中の公開（#528）より前に積んだ release の job を配信する。公開の経路からは呼ばない。段階4で外す。 */
export async function deliverCmsJob(store: CmsStore, id: string | null = null, at = nowSeconds(), budget = MAX_JOB_BUDGET): Promise<number> {
  const job = await claim(store.db, id, at, budget);
  if (!job) return 0;
  if (job.attempts > MAX_ATTEMPTS) {
    await endAttempt(store, job, at, "unavailable");
    return job.cost;
  }
  let outcome: "verified" | "conflict" | "unavailable";
  try {
    if (job.kind === "verify") {
      const { keys } = JSON.parse(job.payload_json) as Extract<JobPayload, { keys: unknown }>;
      if ((await Promise.all(keys.map((key) => store.bucket.get(key)))).some((object) => object === null)) throw new Error("CMS outbox revision unavailable");
      outcome = "verified";
    } else {
      const payload = JSON.parse(job.payload_json) as Extract<JobPayload, { releaseId: string }>;
      const { releaseId, expectedReleaseId, expectedPublishedReleaseId } = payload;
      const site = await store.site({
        siteId: job.site_id, projectId: job.project_id,
        actor: { id: job.actor_id, cli: job.client_id !== null, ...(job.client_id === null ? {} : { clientId: job.client_id }) }
      }, "cms.publish");
      const locale = payload.locale ?? site?.state.locale;
      const currentRelease = site && locale === site.state.locale ? site.state.current : site?.state.localizedReleases?.[locale!];
      const sourceReleaseChanged = site && Object.hasOwn(payload, "sourceReleaseId")
        && (site.state.current?.id ?? null) !== payload.sourceReleaseId;
      if (!site || !locale || (currentRelease?.id ?? null) !== expectedReleaseId || sourceReleaseChanged) {
        outcome = "conflict";
      } else {
        const snapshot = await store.snapshot(site.siteId, releaseId);
        const base = expectedPublishedReleaseId === undefined ? undefined : await managedCmsPublicationBase(store, site.siteId, locale);
        if (snapshot.locale !== locale || snapshot.schema.schemaRevision !== site.state.schema.schemaRevision
          || base && (base.snapshot?.releaseId ?? null) !== expectedPublishedReleaseId) {
          outcome = "conflict";
        } else {
          // Scheduled releases recheck their pins. Any release with assets also rechecks public eligibility before switching the pointer.
          const context = snapshot.locale === site.state.locale
            ? await releaseContext(store, site, snapshot.items, base?.snapshot) : await localizedReleaseContext(store, site, snapshot);
          const valid = job.kind === "schedule" || snapshot.assetManifest.length > 0
            ? revalidateCmsRelease({ expectedReleaseId, snapshot }, context).status === "allowed"
            : snapshot.items.every((pin) => context.isRemoved(pin) === false)
              && context.impact?.(snapshot)?.length === 0;
          if (!valid) outcome = "conflict";
          else {
            // 予約の release は予約のときに保存し、容量にも数えた。公開は要求の中の公開と同じ関数で行う。
            const published = await publishCmsRelease(store, site, snapshot, { operation: "cms.release.delivered", at: dateNow(),
              storedBytes: 0, job: { id: job.id, leaseId: job.lease_id! } }, { stored: true, ...(base ? { expectedEdition: base.version } : {}) });
            if (published.status === "published") return job.cost;
            // 競合は、次の試行で前提を確かめ直す。公開できない入力と容量の超過は、再試行しても変わらない。
            outcome = published.status === "conflict" ? "unavailable" : "conflict";
          }
        }
      }
    }
  } catch {
    outcome = "unavailable";
  }
  await endAttempt(store, job, at, outcome);
  return job.cost;
}

export async function runCmsCron(store: CmsStore) {
  const at = nowSeconds();
  await store.db.prepare("DELETE FROM managed_cms_tokens WHERE expires_at <= ?1").bind(at).all();
  // Only one leased job is worked at a time. The lease also recovers an interrupted invocation.
  let budget = MAX_JOB_BUDGET;
  while (budget >= 3) {
    const cost = await deliverCmsJob(store, null, at, budget);
    if (cost === 0) break;
    budget -= cost;
  }
}
