import { collectionPublicPath } from "../src/collection-model.js";
import {
  cmsItemKey, cmsLocalizationItemKey, cmsPublicValues, collectCmsLocalizationUnits, createCmsLocalizationOverlay, materializeCmsLocalizedItem,
  parseCmsLocalizationOverlay, STUDIO_CMS_LOCALIZATION_OPTIONS, type CmsItemRevision, type CmsReleaseSnapshot
} from "../src/cms-v2.js";
import { cmsLocalizedSchema, cmsLocalizationTargetLocale } from "./managed-cms-localization.js";
import { localizationBlobKey, type CmsStore, type Site } from "./managed-cms-store.js";

async function snapshotId(siteId: string, locale: string, values: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([siteId, locale, values]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return "live_" + Array.from(digest.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function snapshotRedirects(routeTable: Awaited<ReturnType<CmsStore["routeTable"]>>) {
  return routeTable.reservations.flatMap((reservation) => reservation.kind === "redirect" && reservation.owner === "cms"
    ? [{ from: reservation.path, to: reservation.targetPath }] : []);
}

export function managedCmsDraftItems(store: CmsStore, site: Site, collections?: ReadonlySet<string>): Promise<CmsItemRevision[]> {
  return Promise.all(Object.entries(site.state.items)
    .filter(([, meta]) => meta.removedAt === null && (!collections || collections.has(meta.collectionId)))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, meta]) => store.item(site.siteId, site.state.locale, meta)));
}

/** 公開版の順序に下書きの値を当てはめ、未公開の項目を後ろに足す。 */
export async function orderManagedCmsDraftItems(store: CmsStore, siteId: string, locale: string,
  items: CmsItemRevision[], publishedReleaseId: string | undefined): Promise<CmsItemRevision[]> {
  if (!publishedReleaseId || items.length < 2) return items;
  const published = (await store.releaseItemPaths(siteId, publishedReleaseId, locale)).map(({ key }) => key);
  const positions = new Map(published.map((key, index) => [key, index]));
  const position = (item: CmsItemRevision) => positions.get(cmsItemKey(item)) ?? published.length;
  return [...items].sort((left, right) => position(left) - position(right));
}

export async function managedCmsLocalizedDraftItems(store: CmsStore, site: Site, sourceItems: readonly CmsItemRevision[], targetLocale: string): Promise<CmsItemRevision[]> {
  const targetItems: CmsItemRevision[] = [];
  for (const sourceItem of sourceItems) {
    const collection = await collectCmsLocalizationUnits(site.state.schema, sourceItem, targetLocale, STUDIO_CMS_LOCALIZATION_OPTIONS);
    const itemKey = cmsLocalizationItemKey(sourceItem.collectionId, sourceItem.itemId);
    const pointer = site.state.localizations?.[itemKey];
    let overlay = createCmsLocalizationOverlay(collection);
    if (pointer) {
      const object = await store.bucket.get(localizationBlobKey(site.siteId, targetLocale, itemKey, pointer.revision));
      if (!object) throw new Error("CMS localization overlay unavailable");
      overlay = parseCmsLocalizationOverlay(await object.json(), collection);
      if (overlay.version !== pointer.version) throw new Error("CMS localization overlay version mismatch");
    }
    const revision = await snapshotId(site.siteId, targetLocale, [sourceItem.revision, overlay.version]);
    const materialized = materializeCmsLocalizedItem(overlay, collection, {
      revision, sourceRevision: sourceItem.revision, fallback: "source"
    });
    if (materialized.status === "ready") targetItems.push(materialized.item);
  }
  return targetItems;
}

export async function managedLivePreviewCmsSnapshots(store: CmsStore, site: Site, publishedReleases: ReadonlyMap<string, string>): Promise<readonly CmsReleaseSnapshot[]> {
  const sourceLocale = site.state.locale;
  const sourceTable = await store.routeTable(site, "cms.read", sourceLocale);
  const draftItems = await managedCmsDraftItems(store, site);
  const sourceItems = await orderManagedCmsDraftItems(store, site.siteId, sourceLocale, draftItems, publishedReleases.get(sourceLocale));
  const sourceSchema = site.state.schema;
  const sourceSnapshot: CmsReleaseSnapshot = {
    contractVersion: 2,
    releaseId: await snapshotId(site.siteId, sourceLocale, [site.generation, sourceLocale, sourceItems.map(({ revision }) => revision), sourceTable.revision]),
    siteId: site.siteId,
    locale: sourceLocale,
    routeTableRevision: sourceTable.revision,
    routeTable: sourceTable,
    schema: sourceSchema,
    items: sourceItems.map((item) => {
      const collection = sourceSchema.collections.find(({ id }) => id === item.collectionId)!;
      // 共有プレビューも公開物と同じで、正確な位置を含めない。
      return { ...item, values: cmsPublicValues(collection, item.values), path: collectionPublicPath(collection, item.values) };
    }),
    redirects: snapshotRedirects(sourceTable),
    assetManifest: await store.publicAssets(sourceSchema, sourceItems)
  };
  const snapshots: CmsReleaseSnapshot[] = [sourceSnapshot];

  let targetLocale: string;
  try { targetLocale = cmsLocalizationTargetLocale(sourceLocale); } catch { return snapshots; }
  const targetSchema = cmsLocalizedSchema(sourceSchema, targetLocale);
  const targetTable = await store.routeTable(site, "cms.read", targetLocale);
  const localized = await managedCmsLocalizedDraftItems(store, site, draftItems, targetLocale);
  const ordered = await orderManagedCmsDraftItems(store, site.siteId, targetLocale, localized, publishedReleases.get(targetLocale));
  const targetItems = ordered.flatMap((item) => {
    const localizedCollection = targetSchema.collections.find(({ id }) => id === item.collectionId);
    return localizedCollection ? [{ ...item, values: cmsPublicValues(localizedCollection, item.values),
      path: collectionPublicPath(localizedCollection, item.values, localizedCollection.pathField ? "/" + targetLocale : "") }] : [];
  });
  snapshots.push({
    contractVersion: 2,
    releaseId: await snapshotId(site.siteId, targetLocale, [site.generation, targetLocale, targetItems.map(({ revision }) => revision), targetTable.revision]),
    siteId: site.siteId,
    locale: targetLocale,
    sourceLocale,
    routeTableRevision: targetTable.revision,
    routeTable: targetTable,
    schema: targetSchema,
    items: targetItems,
    redirects: snapshotRedirects(targetTable),
    assetManifest: await store.publicAssets(targetSchema, targetItems)
  });
  return snapshots;
}
