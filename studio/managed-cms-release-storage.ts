import type { CmsItemKey, CmsPublicAsset, CmsRedirect, CmsReleaseSnapshot, CmsRouteTable, CmsSchema } from "../src/cms-v2.js";
import type { CollectionValues } from "../src/collection-model.js";

/**
 * CMS の release の保存の形（#528 段階5）。
 * release は項目の内容への参照の一覧で、項目の内容・定義・URL 表・転送・公開素材は、内容の digest をキーにした不変の blob として1回だけ保存する。
 */
export const CMS_RELEASE_STORAGE = 2;

/** 内容の digest をキーにした、不変の blob。 */
export const cmsContentKey = (siteId: string, digest: string) => `sites/${siteId}/cms/content/${digest}.json`;

export type CmsContentBlob =
  | { readonly kind: "item"; readonly siteId: string; readonly locale: string; readonly collectionId: string; readonly itemId: string; readonly values: CollectionValues }
  | { readonly kind: "schema"; readonly schema: CmsSchema }
  | { readonly kind: "routes"; readonly siteId: string; readonly locale: string; readonly reservations: CmsRouteTable["reservations"] }
  | { readonly kind: "redirects"; readonly siteId: string; readonly locale: string; readonly redirects: readonly CmsRedirect[] }
  | { readonly kind: "assets"; readonly siteId: string; readonly assets: readonly CmsPublicAsset[] };

export type StoredCmsReleaseItem = CmsItemKey & {
  readonly revision: string;
  readonly sourceRevision?: string;
  readonly contentDigest: string;
  readonly path: string | null;
  readonly firstPublishedAt?: string;
  readonly contentModifiedAt?: string;
};

/** 保存した release。項目ごとの内容の参照と、定義・URL 表・転送・公開素材の参照だけを持つ。 */
export type StoredCmsRelease = {
  readonly contractVersion: 2;
  readonly storage: typeof CMS_RELEASE_STORAGE;
  readonly releaseId: string;
  readonly siteId: string;
  readonly locale: string;
  readonly sourceLocale?: string;
  readonly routeTableRevision: string;
  readonly schema: string;
  readonly routeTable: { readonly revision: string; readonly digest: string };
  readonly redirects: string;
  readonly assetManifest: string;
  readonly items: readonly StoredCmsReleaseItem[];
};

const DIGEST = /^[0-9a-f]{64}$/u;

export function isStoredCmsRelease(value: unknown): value is StoredCmsRelease {
  return !!value && typeof value === "object" && (value as { storage?: unknown }).storage === CMS_RELEASE_STORAGE;
}

export async function sha256Hex(text: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;

/** release を、保存する一覧と、digest ごとの blob の本文にする。 */
export async function encodeCmsRelease(snapshot: CmsReleaseSnapshot): Promise<{ readonly release: StoredCmsRelease; readonly blobs: ReadonlyMap<string, string> }> {
  const blobs = new Map<string, string>();
  // blob の本文はキーの順も含めて保つ（URL 表の比べ方など、読む側は順を変えない）。同じ公開の経路は同じ順で作るので、同じ内容は同じ digest になる。
  const add = async (blob: CmsContentBlob) => {
    const body = JSON.stringify(blob), digest = await sha256Hex(body);
    blobs.set(digest, body);
    return digest;
  };
  const { siteId, locale } = snapshot;
  const [schema, routes, redirects, assetManifest, ...contents] = await Promise.all([
    add({ kind: "schema", schema: snapshot.schema }),
    add({ kind: "routes", siteId, locale, reservations: snapshot.routeTable.reservations }),
    add({ kind: "redirects", siteId, locale, redirects: snapshot.redirects }),
    add({ kind: "assets", siteId, assets: snapshot.assetManifest }),
    ...snapshot.items.map((item) => add({ kind: "item", siteId, locale, collectionId: item.collectionId, itemId: item.itemId, values: item.values }))
  ]);
  const release: StoredCmsRelease = {
    contractVersion: 2, storage: CMS_RELEASE_STORAGE, releaseId: snapshot.releaseId, siteId, locale,
    ...(snapshot.sourceLocale ? { sourceLocale: snapshot.sourceLocale } : {}), routeTableRevision: snapshot.routeTableRevision,
    schema: schema!, routeTable: { revision: snapshot.routeTable.revision, digest: routes! }, redirects: redirects!, assetManifest: assetManifest!,
    items: snapshot.items.map((item, index) => ({ collectionId: item.collectionId, itemId: item.itemId, revision: item.revision,
      ...(item.sourceRevision === undefined ? {} : { sourceRevision: item.sourceRevision }), contentDigest: contents[index]!, path: item.path,
      ...(item.firstPublishedAt ? { firstPublishedAt: item.firstPublishedAt } : {}),
      ...(item.contentModifiedAt ? { contentModifiedAt: item.contentModifiedAt } : {}) }))
  };
  return { release, blobs };
}

/** release が参照する blob の digest。 */
export function storedCmsReleaseDigests(release: StoredCmsRelease): string[] {
  return [release.schema, release.routeTable.digest, release.redirects, release.assetManifest, ...release.items.map(({ contentDigest }) => contentDigest)];
}

/** 保存した release と、参照する blob から、値を持つ release を作る。blob の対象が release と合わなければ失敗する。 */
export function decodeCmsRelease(release: StoredCmsRelease, blob: (digest: string) => CmsContentBlob): CmsReleaseSnapshot {
  const { siteId, locale } = release;
  if (storedCmsReleaseDigests(release).some((digest) => !DIGEST.test(digest))) throw new Error("CMS release reference invalid");
  const schemaBlob = blob(release.schema), routes = blob(release.routeTable.digest), redirects = blob(release.redirects), assets = blob(release.assetManifest);
  if (schemaBlob.kind !== "schema" || schemaBlob.schema.siteId !== siteId
    || routes.kind !== "routes" || routes.siteId !== siteId || routes.locale !== locale
    || redirects.kind !== "redirects" || redirects.siteId !== siteId || redirects.locale !== locale
    || assets.kind !== "assets" || assets.siteId !== siteId) throw new Error("CMS release content scope mismatch");
  const schema = schemaBlob.schema;
  const items = release.items.map((entry) => {
    const content = blob(entry.contentDigest);
    if (content.kind !== "item" || content.siteId !== siteId || content.locale !== locale
      || content.collectionId !== entry.collectionId || content.itemId !== entry.itemId) throw new Error("CMS release content scope mismatch");
    return { siteId, schemaRevision: schema.schemaRevision, collectionId: entry.collectionId, itemId: entry.itemId, locale, revision: entry.revision,
      ...(entry.sourceRevision === undefined ? {} : { sourceRevision: entry.sourceRevision }), values: content.values, path: entry.path,
      ...(entry.firstPublishedAt ? { firstPublishedAt: entry.firstPublishedAt } : {}),
      ...(entry.contentModifiedAt ? { contentModifiedAt: entry.contentModifiedAt } : {}) };
  });
  return { contractVersion: 2, releaseId: release.releaseId, siteId, locale, ...(release.sourceLocale ? { sourceLocale: release.sourceLocale } : {}),
    routeTableRevision: release.routeTableRevision,
    routeTable: { siteId, locale, revision: release.routeTable.revision, reservations: routes.reservations },
    schema, items, redirects: redirects.redirects, assetManifest: assets.assets };
}
