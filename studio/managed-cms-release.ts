import { planCmsMigration, planCmsRelease, type CmsItemRevision, type CmsProblem, type CmsReleaseContext, type CmsReleasePin, type CmsReleaseSnapshot, type CmsRouteTable, type CmsSchema } from "../src/cms-v2.js";
import { cmsItemKey } from "../src/cms-v2-schema.js";
import { isIsoTimestamp } from "../src/collection-model.js";
import { escapeHtml } from "./managed-cms-model.js";
import { cmsLocalizedSchema } from "./managed-cms-localization.js";
import { cmsCollectionPath as collectionPath, previewCmsContent as previewContent } from "./managed-cms-static.js";
import { CmsStore, cmsPathReserved, dateNow, iso, opaque, type Site } from "./managed-cms-store.js";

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
 * 元の言語の release の計画の入力。`published` は公開中の版が使う release（省略すると CMS の state の release）で、
 * 項目の時刻はこの release から引き継ぐ。
 * `migrated` は、まだ登録していない項目の版（定義の変更で公開中の値を移した版）で、渡すとその版だけを読む。
 */
export async function releaseContext(store: CmsStore, site: Site, pins: readonly CmsReleasePin[],
  published?: CmsReleaseSnapshot | null, migrated?: readonly CmsItemRevision[]): Promise<CmsReleaseContext> {
  const [approved, currentRoutes, previous] = await Promise.all([
    migrated ? [] : store.approvedPins(site, pins), store.routeTable(site, "cms.publish"),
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
  const revisions = new Map(migrated ? migrated.map((item) => [item.revision, item] as const) : await Promise.all(approved.map(async (pin) =>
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

/** Plan one release that publishes the saved drafts and keeps every other published pin. Used by cms-publish (the per-item CMS publication). */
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

/**
 * 訳の release の計画の入力。`revisions` は release に入れる訳の版（読み直さない）。
 * `schema` は訳の公開中の release の定義のまま計画するとき（取り下げ）に渡す。省くと今の定義の訳の形。
 * `previous` は項目の時刻を引き継ぐ、その言語の前回の release。省くと CMS の state の訳の release を読む。
 */
export async function localizationReleaseContext(store: CmsStore, site: Site, targetLocale: string,
  revisions: readonly CmsItemRevision[] = [], options: { readonly schema?: CmsSchema; readonly previous?: CmsReleaseSnapshot | null } = {}): Promise<CmsReleaseContext> {
  const schema = options.schema ?? cmsLocalizedSchema(site.state.schema, targetLocale);
  const current = site.state.localizedReleases?.[targetLocale];
  const [routeTable, publicAssets, previous] = await Promise.all([
    store.routeTable(site, "cms.publish", targetLocale),
    store.publicAssets(schema, revisions),
    options.previous !== undefined ? options.previous : current ? store.snapshot(site.siteId, current.id) : null
  ]);
  const initialTimes = await cmsInitialItemTimes(store, site.siteId, targetLocale, previous);
  const revisionByKey = new Map(revisions.map((item) => [cmsItemKey(item), item]));
  return {
    schema, locale: targetLocale, sourceLocale: site.state.locale,
    currentReleaseId: current?.id ?? null, routeTable, publicAssets,
    readRevision: (pin) => revisionByKey.get(cmsItemKey(pin)), isRemoved: () => false,
    impact: (snapshot) => releaseImpacts(snapshot, routeTable),
    publicRichText: ({ html }) => escapeHtml(html), now: dateNow(), previous, ...(initialTimes ? { initialTimes } : {})
  };
}

/** 定義の変更の公開で、移せなかった値（項目と欄）。 */
export type CmsSchemaPublicationProblem = CmsProblem & { readonly locale: string };
export type CmsSchemaPublication =
  | { readonly status: "ready"; readonly releases: readonly CmsReleaseSnapshot[]; readonly revisions: readonly CmsItemRevision[] }
  | { readonly status: "invalid"; readonly problems: readonly CmsSchemaPublicationProblem[] }
  | { readonly status: "conflict" };

/**
 * CMS の定義の変更をサイトの公開で出す（#528）。`published`（公開中の版が使う言語ごとの release）のうち今の定義と版が違う release を、
 * 公開中の項目の値（下書きの値ではない）を今の定義へ移した新しい版で作り直す。消したコレクションの項目は外す。
 * 移せない値は invalid（言語・項目・欄）。訳の URL 表は、同じ公開で出す元の言語の release の公開パスを予約済みにする。
 */
export async function planCmsSchemaPublication(store: CmsStore, site: Site,
  published: readonly CmsReleaseSnapshot[]): Promise<CmsSchemaPublication> {
  const { schema, locale: sourceLocale } = site.state;
  const stale = published.filter((snapshot) => snapshot.schema.schemaRevision !== schema.schemaRevision);
  const problems: CmsSchemaPublicationProblem[] = [], releases: CmsReleaseSnapshot[] = [], revisions: CmsItemRevision[] = [];
  const sourceRevisions = new Map<string, string>();
  /** 公開中の release の項目の版を読み、今の定義へ移した新しい版にする（release の並びのまま）。 */
  const migrate = async (base: CmsReleaseSnapshot, next: CmsSchema) => {
    const items = await Promise.all(base.items.map((pin) => store.item(site.siteId, base.locale, pin)));
    const migration = planCmsMigration(base.schema, next, items.map((item) => ({ item, tombstoned: false })));
    problems.push(...migration.problems.map((problem) => ({ ...problem, locale: base.locale })));
    const migrated = new Map(migration.items.map((item) => [cmsItemKey(item), item]));
    return items.flatMap((item): CmsItemRevision[] => {
      const values = migrated.get(cmsItemKey(item))?.values;
      if (!values) return [];
      const sourceRevision = item.sourceRevision === undefined ? undefined : sourceRevisions.get(item.sourceRevision) ?? item.sourceRevision;
      const revision: CmsItemRevision = { siteId: site.siteId, schemaRevision: schema.schemaRevision, collectionId: item.collectionId,
        itemId: item.itemId, locale: item.locale, revision: opaque("rev"), ...(sourceRevision === undefined ? {} : { sourceRevision }), values };
      if (base.locale === sourceLocale) sourceRevisions.set(item.revision, revision.revision);
      return [revision];
    });
  };
  const pins = (items: readonly CmsItemRevision[]) => items.map(({ collectionId, itemId, revision }) => ({ collectionId, itemId, revision }));
  let planningSite = site;
  const source = stale.find((snapshot) => snapshot.locale === sourceLocale);
  if (source) {
    const items = await migrate(source, schema);
    if (problems.length) return { status: "invalid", problems };
    const context = await releaseContext(store, site, pins(items), source, items);
    const planned = planCmsRelease({ siteId: site.siteId, locale: sourceLocale, schemaRevision: schema.schemaRevision,
      routeTableRevision: context.routeTable.revision, expectedReleaseId: context.currentReleaseId, items: pins(items), redirects: source.redirects },
    opaque("release"), context);
    if (planned.status === "conflict") return { status: "conflict" };
    if (planned.status === "invalid") return { status: "invalid", problems: planned.problems.map((problem) => ({ ...problem, locale: sourceLocale })) };
    const release = planned.proposal.snapshot;
    store.remember(release);
    releases.push(release);
    revisions.push(...items);
    planningSite = { ...site, state: { ...site.state, current: { id: release.releaseId, at: dateNow() }, routeTableRevision: release.routeTable.revision } };
  }
  for (const target of stale.filter((snapshot) => snapshot.locale !== sourceLocale)) {
    const items = await migrate(target, cmsLocalizedSchema(schema, target.locale));
    if (problems.length) return { status: "invalid", problems };
    const context = await localizationReleaseContext(store, planningSite, target.locale, items, { previous: target });
    const planned = planCmsRelease({ siteId: site.siteId, locale: target.locale, schemaRevision: schema.schemaRevision,
      routeTableRevision: context.routeTable.revision, expectedReleaseId: context.currentReleaseId, items: pins(items), redirects: target.redirects },
    opaque("release"), context);
    if (planned.status === "conflict") return { status: "conflict" };
    if (planned.status === "invalid") return { status: "invalid", problems: planned.problems.map((problem) => ({ ...problem, locale: target.locale })) };
    releases.push(planned.proposal.snapshot);
    revisions.push(...items);
  }
  return { status: "ready", releases, revisions };
}
