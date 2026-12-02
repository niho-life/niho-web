import { collectionPublicPath } from "../src/collection-model.js";
import {
  cmsLocalizationItemKey, collectCmsLocalizationUnits, createCmsLocalizationOverlay, materializeCmsLocalizedItem,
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

export async function managedLivePreviewCmsSnapshots(store: CmsStore, site: Site): Promise<readonly CmsReleaseSnapshot[]> {
  const sourceLocale = site.state.locale;
  const sourceTable = await store.routeTable(site, "cms.read", sourceLocale);
  const sourceItems: CmsItemRevision[] = await Promise.all(Object.entries(site.state.items)
    .filter(([, meta]) => meta.removedAt === null)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, meta]) => store.item(site.siteId, sourceLocale, meta)));
  const sourceSchema = site.state.schema;
  const sourceSnapshot: CmsReleaseSnapshot = {
    contractVersion: 2,
    releaseId: await snapshotId(site.siteId, sourceLocale, [site.generation, sourceLocale, sourceItems.map(({ revision }) => revision), sourceTable.revision]),
    siteId: site.siteId,
    locale: sourceLocale,
    routeTableRevision: sourceTable.revision,
    routeTable: sourceTable,
    schema: sourceSchema,
    items: sourceItems.map((item) => ({ ...item,
      path: collectionPublicPath(sourceSchema.collections.find(({ id }) => id === item.collectionId)!, item.values) })),
    redirects: snapshotRedirects(sourceTable),
    assetManifest: await store.publicAssets(sourceSchema, sourceItems)
  };
  const snapshots: CmsReleaseSnapshot[] = [sourceSnapshot];

  let targetLocale: string;
  try { targetLocale = cmsLocalizationTargetLocale(sourceLocale); } catch { return snapshots; }
  const targetSchema = cmsLocalizedSchema(sourceSchema, targetLocale);
  const targetTable = await store.routeTable(site, "cms.read", targetLocale);
  const targetItems: CmsReleaseSnapshot["items"][number][] = [];
  for (const sourceItem of sourceItems) {
    const collection = await collectCmsLocalizationUnits(sourceSchema, sourceItem, targetLocale, STUDIO_CMS_LOCALIZATION_OPTIONS);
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
      revision,
      sourceRevision: sourceItem.revision,
      fallback: "source"
    });
    if (materialized.status !== "ready") continue;
    const localizedCollection = targetSchema.collections.find(({ id }) => id === sourceItem.collectionId);
    if (!localizedCollection) continue;
    targetItems.push({ ...materialized.item, path: collectionPublicPath(localizedCollection, materialized.item.values,
      localizedCollection.pathField ? "/" + targetLocale : "") });
  }
  const targetRevisions = targetItems as readonly CmsItemRevision[];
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
    assetManifest: await store.publicAssets(targetSchema, targetRevisions)
  });
  return snapshots;
}
