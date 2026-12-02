import { planCmsRelease, type CmsItemRevision, type CmsProblem, type CmsReleaseContext, type CmsReleasePin, type CmsReleaseSnapshot, type CmsRouteTable } from "../src/cms-v2.js";
import { cmsItemKey } from "../src/cms-v2-schema.js";
import { escapeHtml } from "./managed-cms-model.js";
import { cmsCollectionPath as collectionPath, previewCmsContent as previewContent } from "./managed-cms-static.js";
import { CmsStore, cmsPathReserved, opaque, type Site } from "./managed-cms-store.js";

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

export async function releaseContext(store: CmsStore, site: Site, pins: readonly CmsReleasePin[],
  published?: CmsReleaseSnapshot | null): Promise<CmsReleaseContext> {
  const [approved, currentRoutes] = await Promise.all([
    store.approvedPins(site, pins), store.routeTable(site, "cms.publish")
  ]);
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
    publicRichText: ({ html }) => escapeHtml(html)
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
 * 1回の要求の中で使う CmsStore。release は不変なので、releaseId ごとに1回だけ読む。
 * `remember` した release（同じ公開で作る、まだ保存していない別の言語の release）も、保存済みの release と同じように返す。
 */
export function requestCmsStore(store: CmsStore): CmsStore & { remember(snapshot: CmsReleaseSnapshot): void } {
  const releases = new Map<string, Promise<CmsReleaseSnapshot>>();
  const key = (siteId: string, releaseId: string) => `${siteId}\u0000${releaseId}`;
  const scoped = Object.create(store) as CmsStore & { remember(snapshot: CmsReleaseSnapshot): void };
  scoped.snapshot = (siteId, releaseId) => {
    let loaded = releases.get(key(siteId, releaseId));
    if (!loaded) {
      loaded = store.snapshot.call(scoped, siteId, releaseId);
      releases.set(key(siteId, releaseId), loaded);
      loaded.catch(() => releases.delete(key(siteId, releaseId)));
    }
    return loaded;
  };
  scoped.remember = (snapshot) => { releases.set(key(snapshot.siteId, snapshot.releaseId), Promise.resolve(snapshot)); };
  return scoped;
}
