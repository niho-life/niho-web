import { starterCollection } from "./managed-cms-model.js";
import { assetKey, type ResolvedAssetMap } from "../src/assets.js";
import { collectCmsReleaseAssetReferences, parseCmsReleaseAssetManifest, parseCmsRouteTable, type CmsItemRevision, type CmsPublicAsset, type CmsReleasePin, type CmsReleaseSnapshot, type CmsRouteTable, type CmsSchema } from "../src/cms-v2.js";
import { parseCmsPublicAssets } from "../src/cms-v2-assets.js";
import type { AssetReference } from "../src/types.js";
import type { ManagedD1 } from "./managed-sites.js";
import type { AfterPublish, PublicationBind, PublicationSql, PublicationStatement } from "./managed-publication-commit.js";
import { MIGRATED_PROVIDER, STUDIO_UPLOAD_PROVIDER, resolveStudioAssets, studioPublicAssets } from "./managed-assets.js";
import {
  byteLength, cmsContentKey, decodeCmsRelease, encodeCmsRelease, isStoredCmsRelease, sha256Hex, storedCmsReleaseDigests, type CmsContentBlob
} from "./managed-cms-release-storage.js";

export type CmsBucket = {
  get(key: string): Promise<{ json<T>(): Promise<T>; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> } | null>;
  head(key: string): Promise<{ size: number; checksums?: { sha256?: ArrayBuffer } } | null>;
  put(key: string, value: string | ArrayBuffer | ReadableStream<Uint8Array>, options: { onlyIf: Headers; sha256?: ArrayBuffer })
    : Promise<{ size: number; checksums?: { sha256?: ArrayBuffer } } | null>;
};
/** Resolve only existing, non-deleted images that the host permits this site to publish. */
export type CmsPublicAssetResolver = (input: {
  readonly siteId: string;
  readonly references: readonly Readonly<AssetReference>[];
}) => Promise<readonly CmsPublicAsset[]>;
export type CmsActor = { readonly id: string; readonly clientId?: string; readonly cli: boolean };
export type CmsCapability = "cms.read" | "cms.edit" | "cms.publish" | "cms.schema.apply";
export type CmsScope = { readonly projectId: string; readonly siteId: string; readonly actor: CmsActor };
export type ItemMeta = CmsReleasePin & { updatedAt: string; removedAt: string | null };
export type CmsState = {
  locale: string;
  schema: CmsSchema;
  items: Record<string, ItemMeta>;
  localizations?: Record<string, { revision: string; version: number }>;
  current: { id: string; at: string } | null;
  localizedReleases?: Record<string, { id: string; at: string; routeTableRevision: string }>;
  routeTableRevision?: string;
  retainedBytes: number;
};
export type Site = CmsScope & { readonly generation: string | null; readonly slug: string; readonly role: "owner" | "editor"; readonly state: CmsState };
export type JobPayload = { keys: readonly string[] } | { releaseId: string; expectedReleaseId: string | null; pins: readonly string[];
  locale?: string; sourceReleaseId?: string | null; expectedPublishedReleaseId?: string | null };
export type Job = {
  id: string; site_id: string; project_id: string; actor_id: string; client_id: string | null;
  kind: "verify" | "release" | "schedule"; payload_json: string; scheduled_at: number; attempts: number;
  state: "pending" | "delivered" | "dead" | "cancelled"; lease_id: string | null;
};
/** CMS の release を公開版と同じ batch で確定するときに、一緒に書く記録。 */
export type CmsReleaseRecords = {
  /** CMS の監査に書く操作名。 */
  readonly operation: string;
  /** 公開した日時。CMS の state の公開日時になる。 */
  readonly at: string;
  /** この公開で新しく保持する byte 数（release の一覧・前の release に無い内容の blob・revision）。 */
  readonly storedBytes: number;
  /** 操作の受領記録。同じ operation ID の再送に、同じ結果を返す。 */
  readonly receipt?: { readonly operationId: string; readonly inputDigest: string; readonly result: object };
  /** 確認トークン。期限内のときだけ公開する。 */
  readonly tokenHash?: string;
  /** 一緒に登録する項目の revision（訳の公開）。 */
  readonly revisions?: readonly CmsItemRevision[];
  /** 予約の配信。この lease を持つ job のときだけ公開し、配信済みにする。 */
  readonly job?: { readonly id: string; readonly leaseId: string };
};

/** 公開版の切替に足す、CMS の条件と文。`after` の最初の文が CMS の state を切り替える。 */
export type CmsReleaseCommit = {
  readonly state: CmsState;
  readonly gates: readonly PublicationSql[];
  readonly after: readonly PublicationStatement[];
};

type Receipt = { operation: string; input_digest: string; result_json: string; transaction_id: string };

/** Per-site metadata stays within the D1 state-row budget; snapshots and retained bytes have separate limits. */
export const MAX_ITEMS = 500;
export const MAX_REDIRECTS = 25_000;
export const MAX_BODY = 64 * 1024;
export const MAX_RELEASE_BODY = 4 * 1024 * 1024;
export const MAX_RETAINED_BYTES = 100 * 1024 * 1024;
export const MAX_SNAPSHOT = 2 * 1024 * 1024;
const MIGRATED_URL_ASSET_PROVIDER = MIGRATED_PROVIDER;
/** 移行した素材を参照から解決する。 */
export type MigratedPublicAssetResolver = (references: readonly AssetReference[]) => Promise<CmsPublicAsset[]>;
/** 公開がページの素材を引く表。Studio に上げた素材と移行した素材を、公開1回に1度だけ読む。 */
export type PublicationAssetSources = {
  /** Studio に上げた素材（asset ID ごと）。 */
  readonly studio: ReadonlyMap<string, CmsPublicAsset>;
  /** 移行した素材（`assetKey` ごと）。 */
  readonly migrated: ReadonlyMap<string, CmsPublicAsset>;
  /** 寸法の分かる素材の、URL ごとの寸法。Studio の素材はサイト内の path（/_niho/assets/…）でも引ける。 */
  readonly dimensions: ReadonlyMap<string, { readonly width: number; readonly height: number }>;
};
export const migratedAssetManifestKey = (siteId: string) => `sites/${siteId}/migration/legacy-assets.json`;
export const opaque = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
export const nowSeconds = () => Math.floor(Date.now() / 1000);
export const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
export const dateNow = () => iso(nowSeconds());
export const cmsPathReserved = (path: string) => path === "/cms" || path.startsWith("/cms/");
export const blobSize = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
export const itemBlobKey = (siteId: string, locale: string, pin: CmsReleasePin) =>
  `sites/${siteId}/items/${locale}/${pin.collectionId}/${pin.itemId}/${pin.revision}.json`;
export const snapshotKey = (siteId: string, releaseId: string) => `sites/${siteId}/releases/${releaseId}.json`;

/** release の保存。`bytes` は新しく保持する byte 数で、`write` は、まだ無い内容の blob と release の一覧を書く。 */
export type CmsReleaseStorage = { readonly bytes: number; write(): Promise<void> };

/**
 * 内容の blob は digest をキーにした不変の値なので、isolate の中で使い回す。保存先（bucket）ごとに持ち、大きさに上限を置く。
 * 多く使う release の内容が残るよう、引いたものを新しい側へ移す。
 */
const CONTENT_CACHE_BYTES = 8 * 1024 * 1024;
type ContentCache = { readonly entries: Map<string, { readonly blob: CmsContentBlob; readonly bytes: number }>; total: number };
const contentCaches = new WeakMap<object, ContentCache>();
function contentCache(bucket: object): ContentCache {
  let cache = contentCaches.get(bucket);
  if (!cache) contentCaches.set(bucket, cache = { entries: new Map(), total: 0 });
  return cache;
}
function cachedContent(cache: ContentCache, key: string): CmsContentBlob | undefined {
  const entry = cache.entries.get(key);
  if (!entry) return undefined;
  cache.entries.delete(key);
  cache.entries.set(key, entry);
  return entry.blob;
}
function rememberContent(cache: ContentCache, key: string, blob: CmsContentBlob, bytes: number) {
  if (bytes > CONTENT_CACHE_BYTES / 8 || cache.entries.has(key)) return;
  for (const [oldest, entry] of cache.entries) {
    if (cache.total + bytes <= CONTENT_CACHE_BYTES) break;
    cache.entries.delete(oldest);
    cache.total -= entry.bytes;
  }
  cache.entries.set(key, { blob: deepFreeze(blob), bytes });
  cache.total += bytes;
}
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const entry of Object.values(value)) deepFreeze(entry);
    Object.freeze(value);
  }
  return value;
}
export const localizationBlobKey = (siteId: string, locale: string, itemKey: string, revision: string) =>
  `sites/${siteId}/localizations/${locale}/${itemKey}/${revision}.json`;

function initialState(siteId: string, locale: string): CmsState {
  return {
    locale, schema: { contractVersion: 2, siteId, schemaRevision: "initial", collections: [starterCollection()], retiredFields: [] },
    items: {}, current: null, routeTableRevision: "routes_initial", retainedBytes: 0
  };
}

export async function digest(value: unknown): Promise<string> {
  const encoded = JSON.stringify(value, (_key, entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
    return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(encoded)));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Both paths resolve site and project together. Service tokens require a live grant from a current owner.
const auth = (project: string, site: string, actor: string, client: string, capability: string) => `
  FROM sites AS s JOIN managed_sites AS ms ON ms.site_id = s.id
  JOIN project_members AS m ON m.project_id = s.project_id
  LEFT JOIN studio_cli_grants AS g ON g.project_id = s.project_id AND g.site_id = s.id
       AND g.client_id = ${client} AND g.capability = ${capability} AND g.delegated_by_subject = m.access_subject
 WHERE s.project_id = ${project} AND s.id = ${site} AND (
       (${client} IS NULL AND m.access_subject = ${actor} AND m.role IN ('owner', 'editor') AND (${capability} <> 'cms.schema.apply' OR m.role = 'owner'))
    OR (${client} IS NOT NULL AND m.role = 'owner' AND g.client_id IS NOT NULL AND (g.expires_at IS NULL OR g.expires_at > unixepoch()))
 )`;
const AUTH = auth("?1", "?2", "?3", "?4", "?5");

function scopeValues(scope: CmsScope, capability: CmsCapability) {
  return [scope.projectId, scope.siteId, scope.actor.id, scope.actor.clientId ?? null, capability] as const;
}

export class CmsStore {
  /** 1回の要求の中で読んだ release（保存した形と、値を持つ形）。release は不変なので、同じ要求の中では1回だけ読む。 */
  private readonly storedReleases = new Map<string, Promise<unknown>>();
  private readonly releases = new Map<string, Promise<CmsReleaseSnapshot>>();
  private readonly pendingContent = new Map<string, Promise<CmsContentBlob>>();

  /** `afterPublish` は、公開版の切替が成立した後に1回だけ呼ぶ（`commitPublication`）。 */
  constructor(readonly db: ManagedD1, readonly bucket: CmsBucket, readonly resolvePublicAssets?: CmsPublicAssetResolver,
    readonly publicOrigin?: string, readonly publicImageResizing = false, readonly afterPublish?: AfterPublish) {}

  /** PUBLIC_IMAGE_RESIZING=cloudflare のときだけ、Studio 画像の srcset を作る origin。 */
  get imageResizeOrigin(): string | undefined { return this.publicImageResizing ? this.publicOrigin : undefined; }

  async publicAssets(schema: CmsSchema, items: readonly CmsItemRevision[]) {
    const references = collectCmsReleaseAssetReferences(schema, items);
    if (!references.length) return [];
    const isMigrated = ({ provider }: AssetReference) => provider === MIGRATED_URL_ASSET_PROVIDER || provider === STUDIO_UPLOAD_PROVIDER;
    const external = references.filter(isMigrated);
    const ordinary = references.filter((reference) => !isMigrated(reference));
    const resolved = ordinary.length && this.resolvePublicAssets
      ? await this.resolvePublicAssets({ siteId: schema.siteId, references: ordinary }) : [];
    return [...resolved, ...await this.migratedPublicAssets(schema.siteId, external)];
  }

  migratedPublicAssets(siteId: string, references: readonly AssetReference[]): Promise<CmsPublicAsset[]> {
    return this.migratedPublicAssetResolver(siteId)(references);
  }

  /** Reuse the immutable migration manifest across routes in one publication. */
  migratedPublicAssetResolver(siteId: string): MigratedPublicAssetResolver {
    let manifest: Promise<ReadonlyMap<string, CmsPublicAsset> | null> | undefined;
    return async (references: readonly AssetReference[]) => {
      const uploaded = await resolveStudioAssets(this.db, siteId, references.filter(({ provider }) => provider === STUDIO_UPLOAD_PROVIDER), this.publicOrigin);
      const migrated = references.filter(({ provider }) => provider === MIGRATED_URL_ASSET_PROVIDER);
      if (!migrated.length) return uploaded;
      const assets = await (manifest ??= this.readMigratedAssetManifest(siteId));
      const resolved = migrated.flatMap((reference) => {
        const asset = assets?.get(assetKey(reference));
        return asset ? [asset] : [];
      });
      return [...uploaded, ...resolved];
    };
  }

  /** 公開の入力の素材。移行の目録と Studio の素材の行を1回ずつ読む。寸法は同じ読み込みから作る。 */
  async publicationAssets(siteId: string): Promise<PublicationAssetSources> {
    const [migrated, studio] = await Promise.all([this.readMigratedAssetManifest(siteId), studioPublicAssets(this.db, siteId, this.publicOrigin)]);
    const sized = (asset: CmsPublicAsset) => asset.width !== null && asset.height !== null ? [[asset.url, { width: asset.width, height: asset.height }] as const] : [];
    return {
      studio: new Map(studio.map((asset) => [asset.reference.id, asset])), migrated: migrated ?? new Map(),
      dimensions: new Map([...[...migrated?.values() ?? []].flatMap(sized),
        ...studio.flatMap((asset) => sized(asset).flatMap((entry) => [entry, [new URL(asset.url).pathname, entry[1]] as const]))])
    };
  }

  private async readMigratedAssetManifest(siteId: string): Promise<ReadonlyMap<string, CmsPublicAsset> | null> {
    // Migration manifests live in the same private bucket as immutable CMS revisions.
    // Only stable references in the explicitly migrated provider can select these URLs.
    const object = await this.bucket.get(migratedAssetManifestKey(siteId));
    if (!object) return null;
    const manifest = await object.json<unknown>();
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)
      || (manifest as any).formatVersion !== 1 || (manifest as any).siteId !== siteId
      || !Array.isArray((manifest as any).assets)) return null;
    return parseCmsPublicAssets((manifest as any).assets);
  }

  async resolveMigratedAssets(siteId: string, references: readonly AssetReference[]): Promise<ResolvedAssetMap> {
    return Object.fromEntries((await this.migratedPublicAssets(siteId, references)).map((asset) => [assetKey(asset.reference), {
      src: asset.url, ...(asset.width === null ? {} : { width: asset.width }), ...(asset.height === null ? {} : { height: asset.height })
    }]));
  }

  async site(scope: CmsScope, capability: CmsCapability): Promise<Site | null> {
    const row = await this.db.prepare(`SELECT ms.slug, m.role,
       (SELECT locale FROM managed_pages WHERE site_id = s.id AND page_id = 'home' ORDER BY locale LIMIT 1) AS locale,
       (SELECT generation FROM managed_cms_state WHERE site_id = s.id) AS generation,
       (SELECT state_json FROM managed_cms_state WHERE site_id = s.id) AS state_json
       ${AUTH} LIMIT 1`).bind(...scopeValues(scope, capability))
      .first<{ slug: string; role: Site["role"]; locale: string; generation: string | null; state_json: string | null }>();
    return row ? { ...scope, slug: row.slug, role: row.role, generation: row.generation,
      state: row.state_json === null ? initialState(scope.siteId, row.locale) : JSON.parse(row.state_json) as CmsState } : null;
  }

  async put(key: string, value: unknown) {
    const candidate = JSON.stringify(value);
    if (await this.bucket.put(key, candidate, { onlyIf: new Headers({ "If-None-Match": "*" }) }) !== null) return;
    const existing = await this.bucket.get(key);
    if (existing === null || JSON.stringify(await existing.json()) !== candidate) throw new Error("CMS immutable object collision");
  }

  async item(siteId: string, locale: string, pin: CmsReleasePin): Promise<CmsItemRevision> {
    const object = await this.bucket.get(itemBlobKey(siteId, locale, pin));
    if (!object) throw new Error("CMS revision unavailable");
    const item = await object.json<CmsItemRevision>();
    if (item.siteId !== siteId || item.locale !== locale || item.collectionId !== pin.collectionId || item.itemId !== pin.itemId || item.revision !== pin.revision)
      throw new Error("CMS revision scope mismatch");
    return item;
  }

  /** 値を持つ release。保存した一覧と、参照する内容の blob から作る。 */
  snapshot(siteId: string, releaseId: string): Promise<CmsReleaseSnapshot> {
    const key = snapshotKey(siteId, releaseId);
    let loaded = this.releases.get(key);
    if (!loaded) {
      loaded = this.readSnapshot(siteId, releaseId);
      this.releases.set(key, loaded);
      loaded.catch(() => this.releases.delete(key));
    }
    return loaded;
  }

  private async readSnapshot(siteId: string, releaseId: string): Promise<CmsReleaseSnapshot> {
    const stored = await this.storedRelease(siteId, releaseId);
    const snapshot = isStoredCmsRelease(stored)
      ? decodeCmsRelease(stored, await this.contentBlobs(siteId, storedCmsReleaseDigests(stored)))
      // 旧形式（値を内包した snapshot）。鎌倉の本番 Site の公開中の release が新形式になったら、この分岐を削除する。
      : stored as CmsReleaseSnapshot;
    if (snapshot.contractVersion !== 2 || snapshot.siteId !== siteId || snapshot.releaseId !== releaseId || snapshot.schema.siteId !== siteId)
      throw new Error("CMS snapshot scope mismatch");
    return { ...snapshot, assetManifest: parseCmsReleaseAssetManifest(snapshot.schema, snapshot.items, snapshot.assetManifest) };
  }

  /** 保存した release（新形式は参照の一覧、旧形式は値を内包した snapshot）。 */
  private storedRelease(siteId: string, releaseId: string): Promise<unknown> {
    const key = snapshotKey(siteId, releaseId);
    let loaded = this.storedReleases.get(key);
    if (!loaded) {
      loaded = this.bucket.get(key).then((object) => {
        if (!object) throw new Error("CMS snapshot unavailable");
        return object.json<unknown>();
      });
      this.storedReleases.set(key, loaded);
      loaded.catch(() => this.storedReleases.delete(key));
    }
    return loaded;
  }

  /** 内容の blob を digest ごとに1回だけ読む。読んだ blob は digest と照らし、isolate の中で使い回す。 */
  private async contentBlobs(siteId: string, digests: readonly string[]): Promise<(digest: string) => CmsContentBlob> {
    const loaded = new Map(await Promise.all([...new Set(digests)].map(async (digest) => [digest, await this.contentBlob(siteId, digest)] as const)));
    return (digest) => {
      const blob = loaded.get(digest);
      if (!blob) throw new Error("CMS release content unavailable");
      return blob;
    };
  }

  private contentBlob(siteId: string, digest: string): Promise<CmsContentBlob> {
    const key = cmsContentKey(siteId, digest), cache = contentCache(this.bucket);
    const cached = cachedContent(cache, key);
    if (cached) return Promise.resolve(cached);
    let pending = this.pendingContent.get(key);
    if (!pending) {
      pending = (async () => {
        const object = await this.bucket.get(key);
        if (!object) throw new Error("CMS release content unavailable");
        const text = await object.text();
        if (await sha256Hex(text) !== digest) throw new Error("CMS release content digest mismatch");
        const blob = JSON.parse(text) as CmsContentBlob;
        rememberContent(cache, key, blob, byteLength(text));
        return blob;
      })();
      this.pendingContent.set(key, pending);
      pending.catch(() => this.pendingContent.delete(key));
    }
    return pending;
  }

  /**
   * release の保存。内容・定義・URL 表・転送・公開素材を digest ごとの blob にし、`bases`（同じ言語の前の release）が参照しない blob だけを書く。
   * 保持容量に足す `bytes` は、release の一覧と、書く blob の大きさ。旧形式の前の release は参照を持たないので、すべての blob を書く。
   */
  async releaseStorage(snapshot: CmsReleaseSnapshot, bases: readonly (string | null | undefined)[]): Promise<CmsReleaseStorage> {
    const { siteId, releaseId } = snapshot;
    const { release, blobs } = await encodeCmsRelease(snapshot);
    const known = new Set<string>();
    for (const base of new Set(bases)) {
      if (!base || base === releaseId) continue;
      // 読めない前の release は参照の重複を除かない（多めに数え、blob は書き直さない）。
      const stored = await this.storedRelease(siteId, base).catch(() => null);
      if (isStoredCmsRelease(stored)) for (const digest of storedCmsReleaseDigests(stored)) known.add(digest);
    }
    const fresh = [...blobs].filter(([digest]) => !known.has(digest));
    const body = JSON.stringify(release);
    return {
      bytes: byteLength(body) + fresh.reduce((total, [, text]) => total + byteLength(text), 0),
      write: async () => {
        const cache = contentCache(this.bucket);
        // 一覧より先に内容を書く。同じ digest の blob は同じ内容なので、既にあれば書かない。
        await Promise.all(fresh.map(async ([digest, text]) => {
          const key = cmsContentKey(siteId, digest);
          await this.bucket.put(key, text, { onlyIf: new Headers({ "If-None-Match": "*" }) });
          rememberContent(cache, key, JSON.parse(text) as CmsContentBlob, byteLength(text));
        }));
        await this.put(snapshotKey(siteId, releaseId), release);
        this.storedReleases.set(snapshotKey(siteId, releaseId), Promise.resolve(release));
      }
    };
  }

  async approvedPins(site: Site, pins: readonly CmsReleasePin[]) {
    if (!pins.length) return [];
    const scope = scopeValues(site, "cms.publish");
    // D1 allows at most 100 bound parameters per statement; keep the five auth/site values in every chunk.
    const pinChunkSize = 100 - scope.length;
    const revisionRows = new Map<string, { revision: string; collection_id: string; item_id: string; locale: string; schema_revision: string }>();
    for (let offset = 0; offset < pins.length; offset += pinChunkSize) {
      const chunk = pins.slice(offset, offset + pinChunkSize);
      const rows = await this.db.prepare(`SELECT revision, collection_id, item_id, locale, schema_revision FROM managed_cms_revisions
         WHERE site_id = ?2 AND revision IN (${chunk.map((_, i) => `?${i + 6}`).join(",")})
         AND EXISTS (SELECT 1 ${AUTH})`).bind(...scope, ...chunk.map((pin) => pin.revision)).all<{
          revision: string; collection_id: string; item_id: string; locale: string; schema_revision: string;
        }>();
      if (!rows.success || !rows.results) throw new Error("CMS revision lookup failed");
      for (const row of rows.results) revisionRows.set(row.revision, row);
    }
    return pins.filter((pin) => {
      const row = revisionRows.get(pin.revision);
      return row?.collection_id === pin.collectionId && row.item_id === pin.itemId
        && row.locale === site.state.locale && row.schema_revision === site.state.schema.schemaRevision;
    });
  }

  /** Compose the locale snapshot with fixed paths and redirect sources, which are site-wide. */
  async routeTable(site: Site, capability: CmsCapability, locale = site.state.locale): Promise<CmsRouteTable> {
    let stored: CmsRouteTable | null = null;
    const localized = site.state.localizedReleases?.[locale];
    const revision = locale === site.state.locale ? site.state.routeTableRevision : localized?.routeTableRevision;
    const published = locale === site.state.locale ? site.state.current : localized ?? null;
    const release = published ? await this.snapshot(site.siteId, published.id) : null;
    if (revision && revision !== "routes_initial") {
      // URL 表は、その言語の公開中の release が持つ（state の版と release は同じ確定で切り替わる）。
      if (release?.routeTable?.revision !== revision) throw new Error("CMS route table unavailable");
      stored = release.routeTable;
    }
    const snapshot = !stored && !revision ? release : null;
    if (!stored && snapshot?.routeTable) stored = snapshot.routeTable;
    const legacyReservations = snapshot ? [
      ...snapshot.items.flatMap((item) => item.path ? [{ kind: "cms-item" as const, path: item.path,
        collectionId: item.collectionId, itemId: item.itemId }] : []),
      ...snapshot.redirects.map(({ from, to }) => ({ kind: "redirect" as const, path: from, targetPath: to, owner: "cms" as const }))
    ] : [];
    const base = stored ?? { siteId: site.siteId, locale,
      revision: snapshot?.routeTableRevision ?? (snapshot ? `routes_${await digest(legacyReservations)}` : "routes_initial"),
      reservations: legacyReservations };
    const paths = await this.db.prepare(`WITH host_paths AS (
      SELECT page_id, path, visibility, published_revision FROM managed_pages WHERE site_id = ?2
      UNION ALL
      SELECT NULL, redirect.from_path, NULL, NULL FROM managed_site_redirects AS redirect WHERE redirect.site_id = ?2
        AND NOT EXISTS (SELECT 1 FROM managed_pages AS page WHERE page.site_id = ?2 AND page.path = redirect.from_path)
    ) SELECT * FROM host_paths WHERE EXISTS (SELECT 1 ${AUTH}) ORDER BY path, page_id`)
      .bind(...scopeValues(site, capability)).all<{ page_id: string | null; path: string; visibility: string | null; published_revision: number | null }>();
    if (!paths.success || !paths.results) throw new Error("CMS route lookup failed");
    const fixed = await Promise.all(paths.results.map(async ({ page_id, path, visibility, published_revision }) => ({
      kind: visibility === "public" && published_revision !== null ? "fixed-page" as const : "reserved" as const, path,
      reservationId: `managed_page_${(await digest({ siteId: site.siteId, locale, page_id, path })).slice(0, 32)}`
    })));
    const otherReleases = [
      ...(site.state.current && site.state.locale !== locale ? [{ locale: site.state.locale, releaseId: site.state.current.id }] : []),
      ...Object.entries(site.state.localizedReleases ?? {}).flatMap(([releasedLocale, release]) =>
        releasedLocale !== locale ? [{ locale: releasedLocale, releaseId: release.id }] : [])
    ].sort((left, right) => left.locale.localeCompare(right.locale));
    // All locales share one URL namespace; reserve the published CMS paths from other locales.
    const foreignPaths = new Map<string, string>();
    const foreignSnapshots = await Promise.all(otherReleases.map(async (release) => ({ ...release,
      snapshot: await this.snapshot(site.siteId, release.releaseId) })));
    for (const { locale: releasedLocale, snapshot: release } of foreignSnapshots) {
      for (const path of [
        ...release.items.flatMap((item) => item.path ? [item.path] : []),
        ...release.redirects.map(({ from }) => from)
      ]) foreignPaths.set(path, releasedLocale);
    }
    const foreignCms = await Promise.all([...foreignPaths].map(async ([path, releasedLocale]) => ({
      kind: "reserved" as const, path,
      reservationId: `cms_locale_route_${(await digest({ locale: releasedLocale, path })).slice(0, 32)}`
    })));
    const withoutOldFixed = base.reservations.filter((reservation) => !((reservation.kind === "fixed-page" || reservation.kind === "reserved")
      && (reservation.reservationId.startsWith("managed_page_") || reservation.reservationId.startsWith("cms_locale_route_"))));
    const next = parseCmsRouteTable({ siteId: site.siteId, locale, revision: base.revision,
      reservations: [...withoutOldFixed, ...fixed, ...foreignCms] }, site.siteId, locale);
    const unchanged = JSON.stringify(next.reservations) === JSON.stringify(base.reservations);
    return unchanged ? next : parseCmsRouteTable({ ...next, revision: `routes_${await digest(next.reservations)}` }, site.siteId, locale);
  }

  async receipt(site: Site, capability: CmsCapability, operationId: string) {
    return this.db.prepare(`SELECT operation, input_digest, result_json, transaction_id FROM managed_cms_receipts
      WHERE site_id = ?2 AND actor_id = ?3 AND operation_id = ?6 AND EXISTS (SELECT 1 ${AUTH})`)
      .bind(...scopeValues(site, capability), operationId).first<Receipt>();
  }

  async deliveryForReceipt(site: Site, id: string) {
    return this.db.prepare(`SELECT j.state, j.failure, r.released_at FROM managed_cms_outbox AS j
      LEFT JOIN managed_cms_releases AS r ON r.release_id = j.id AND r.site_id = j.site_id
      WHERE j.site_id = ?2 AND j.actor_id = ?3 AND j.receipt_id = ?6 AND j.kind = 'release' AND EXISTS (SELECT 1 ${AUTH})`)
      .bind(...scopeValues(site, "cms.read"), id).first<{ state: Job["state"]; failure: string | null; released_at: number | null }>();
  }

  async makeToken(site: Site, capability: CmsCapability, purpose: string, payload: unknown, expiresAt: number) {
    const token = opaque("token");
    const result = await this.db.prepare(`INSERT INTO managed_cms_tokens (token_hash, site_id, actor_id, purpose, payload_json, expires_at)
      SELECT ?6, ?2, ?3, ?7, ?8, ?9 WHERE EXISTS (SELECT 1 ${AUTH}) AND
      (SELECT count(*) FROM managed_cms_tokens WHERE site_id = ?2 AND actor_id = ?3 AND purpose = ?7 AND expires_at > unixepoch()) < 100`)
      .bind(...scopeValues(site, capability), await digest(token), purpose, JSON.stringify(payload), expiresAt).all();
    if (!result.success) throw new Error("CMS token write failed");
    return result.meta?.changes === 1 ? token : null;
  }

  async readToken<T>(site: Site, capability: CmsCapability, purpose: string, token: string) {
    const row = await this.db.prepare(`SELECT payload_json, expires_at FROM managed_cms_tokens
      WHERE site_id = ?2 AND actor_id = ?3 AND token_hash = ?6 AND purpose = ?7 AND EXISTS (SELECT 1 ${AUTH})`)
      .bind(...scopeValues(site, capability), await digest(token), purpose).first<{ payload_json: string; expires_at: number }>();
    return row ? { payload: JSON.parse(row.payload_json) as T, expires: row.expires_at } : null;
  }

  async consumePreview(site: Site, token: string, purpose: "preview" | "page-preview" = "preview") {
    const found = await this.db.prepare(`DELETE FROM managed_cms_tokens WHERE token_hash = ?6 AND site_id = ?2
      AND actor_id = ?3 AND purpose = ?8 AND expires_at > unixepoch()
      AND (SELECT generation FROM managed_cms_state WHERE site_id = ?2) IS ?7 AND EXISTS (SELECT 1 ${AUTH}) RETURNING token_hash`)
      .bind(...scopeValues(site, "cms.read"), await digest(token), site.generation, purpose).first<{ token_hash: string }>();
    return found !== null;
  }

  async historicalSnapshot(site: Site, releaseId: string) {
    const row = await this.db.prepare(`SELECT release_id FROM managed_cms_releases
      WHERE site_id = ?2 AND release_id = ?6 AND EXISTS (SELECT 1 ${AUTH})`)
      .bind(...scopeValues(site, "cms.read"), releaseId).first<{ release_id: string }>();
    return row ? this.snapshot(site.siteId, row.release_id) : null;
  }

  async jobs(site: Site, capability: CmsCapability, id?: string) {
    const results = await this.db.prepare(`SELECT id, site_id, actor_id, kind, payload_json, scheduled_at, state
      FROM managed_cms_outbox WHERE site_id = ?2 AND kind IN ('release', 'schedule') AND
      ((?6 IS NULL AND state = 'pending') OR id = ?6) AND EXISTS (SELECT 1 ${AUTH}) ORDER BY scheduled_at, id`)
      .bind(...scopeValues(site, capability), id ?? null).all<Job>();
    if (!results.success || !results.results) throw new Error("CMS job lookup failed");
    return results.results;
  }

  async commit(site: Site, capability: CmsCapability, change: {
    operation: string; operationId: string; inputDigest: string; result: object; state: CmsState;
    revisions?: readonly CmsItemRevision[]; job?: { id: string; kind: Job["kind"]; at: number; payload: JobPayload };
    cancel?: string; tokenHash?: string; requireFreeSlot?: boolean; bindingsGeneration?: number;
  }): Promise<boolean> {
    const transactionId = opaque("tx"), auditGuard = "EXISTS (SELECT 1 FROM managed_cms_receipts WHERE transaction_id = ?1)";
    const { operation, operationId, inputDigest, state, result, job, revisions, cancel } = change;
    const statements = [
      this.db.prepare(`INSERT INTO managed_cms_receipts (site_id, actor_id, operation_id, operation, input_digest, transaction_id, result_json)
        SELECT ?2, ?3, ?6, ?7, ?8, ?9, ?10 WHERE EXISTS (SELECT 1 ${AUTH})
          AND (SELECT generation FROM managed_cms_state WHERE site_id = ?2) IS ?11
          AND (?12 IS NULL OR EXISTS (SELECT 1 FROM managed_cms_outbox WHERE site_id = ?2 AND id = ?12 AND kind = 'schedule' AND state = 'pending'))
          AND (?13 IS NULL OR EXISTS (SELECT 1 FROM managed_cms_tokens WHERE token_hash = ?13 AND site_id = ?2 AND actor_id = ?3 AND expires_at > unixepoch()))
          AND (?14 = 0 OR (SELECT count(*) FROM managed_cms_outbox WHERE site_id = ?2 AND state = 'pending' AND kind IN ('release', 'schedule')) < 25)
          AND (?15 IS NULL OR (SELECT bindings_generation FROM managed_sites WHERE site_id = ?2) = ?15)
        ON CONFLICT(site_id, actor_id, operation_id) DO NOTHING`).bind(...scopeValues(site, capability), operationId, operation,
        inputDigest, transactionId, JSON.stringify(result), site.generation, cancel ?? null, change.tokenHash ?? null, Number(change.requireFreeSlot ?? false), change.bindingsGeneration ?? null),
      this.db.prepare(`INSERT INTO managed_cms_state (site_id, generation, state_json) SELECT ?2, ?1, ?3 WHERE ${auditGuard}
        ON CONFLICT(site_id) DO UPDATE SET generation = excluded.generation, state_json = excluded.state_json`)
        .bind(transactionId, site.siteId, JSON.stringify(state)),
      this.db.prepare(`INSERT INTO managed_cms_audit (id, site_id, actor_id, operation) SELECT ?1, ?2, ?3, ?4 WHERE ${auditGuard}`)
        .bind(transactionId, site.siteId, site.actor.id, operation),
      ...(revisions ?? []).map((item) => this.db.prepare(`INSERT INTO managed_cms_revisions (site_id, revision, collection_id, item_id, locale, schema_revision)
        SELECT ?2, ?3, ?4, ?5, ?6, ?7 WHERE ${auditGuard}`)
        .bind(transactionId, site.siteId, item.revision, item.collectionId, item.itemId, item.locale, item.schemaRevision)),
      this.db.prepare(`INSERT INTO managed_cms_outbox (id, site_id, actor_id, client_id, receipt_id, kind, payload_json, scheduled_at, available_at)
        SELECT ?2, ?3, ?4, ?5, ?1, ?6, ?7, ?8, ?8 WHERE ${auditGuard}`).bind(transactionId, job?.id ?? transactionId,
        site.siteId, site.actor.id, site.actor.clientId ?? null, job?.kind ?? "verify",
        JSON.stringify(job?.payload ?? { keys: (revisions ?? []).map((item) => itemBlobKey(site.siteId, item.locale, item)) }), job?.at ?? nowSeconds())
    ];
    if (cancel) statements.push(this.db.prepare(`UPDATE managed_cms_outbox SET state = 'cancelled', lease_id = NULL, lease_until = NULL
      WHERE id = ?2 AND site_id = ?3 AND ${auditGuard}`).bind(transactionId, cancel, site.siteId));
    const results = await this.db.batch(statements);
    if (results.length !== statements.length || results.some((entry) => !entry.success)) throw new Error("CMS transaction failed");
    return results[0]?.meta?.changes === 1;
  }

  /**
   * `snapshot` を公開した後の CMS の state。元の言語は `current` を、訳はその言語の release を進める。
   * 保存の上限を超えるときは null。
   */
  releasedState(site: Site, snapshot: CmsReleaseSnapshot, at: string, storedBytes: number): CmsState | null {
    const released = { id: snapshot.releaseId, at, routeTableRevision: snapshot.routeTable.revision };
    const retainedBytes = site.state.retainedBytes + storedBytes;
    const state = snapshot.locale === site.state.locale
      ? { ...site.state, current: { id: released.id, at }, routeTableRevision: released.routeTableRevision, retainedBytes }
      : { ...site.state, localizedReleases: { ...(site.state.localizedReleases ?? {}), [snapshot.locale]: released }, retainedBytes };
    return blobSize(snapshot) > MAX_SNAPSHOT || retainedBytes > MAX_RETAINED_BYTES || blobSize(state) > 256 * 1024 ? null : state;
  }

  /**
   * CMS の release を、公開版の切替と同じ batch で確定する条件と文。CMS の公開の入口と `publish --changed` が共通で使う。
   * 条件は、公開の権限・CMS の state の generation・確認トークン・未記録の operation ID・予約の lease。
   * 文は pointer が切り替わったときだけ効き、CMS の state・release の記録・監査・revision・受領記録・予約の完了を書く。
   */
  releaseCommit(site: Site, snapshot: CmsReleaseSnapshot, records: CmsReleaseRecords): CmsReleaseCommit | null {
    const state = this.releasedState(site, snapshot, records.at, records.storedBytes);
    if (!state) return null;
    const generation = opaque("tx"), { siteId } = site, { receipt, tokenHash, job } = records;
    const access: PublicationSql = (bind) => `EXISTS (SELECT 1 ${auth(bind(site.projectId), bind(siteId), bind(site.actor.id),
      bind(site.actor.clientId ?? null), bind("cms.publish"))})`;
    const gates: PublicationSql[] = [access,
      (bind) => `(SELECT generation FROM managed_cms_state WHERE site_id = ${bind(siteId)}) IS ${bind(site.generation)}`,
      ...tokenHash === undefined ? [] : [(bind: PublicationBind) => `EXISTS (SELECT 1 FROM managed_cms_tokens
        WHERE token_hash = ${bind(tokenHash)} AND site_id = ${bind(siteId)} AND actor_id = ${bind(site.actor.id)} AND expires_at > unixepoch())`],
      ...receipt === undefined ? [] : [(bind: PublicationBind) => `NOT EXISTS (SELECT 1 FROM managed_cms_receipts
        WHERE site_id = ${bind(siteId)} AND actor_id = ${bind(site.actor.id)} AND operation_id = ${bind(receipt.operationId)})`],
      ...job === undefined ? [] : [(bind: PublicationBind) => `EXISTS (SELECT 1 FROM managed_cms_outbox
        WHERE site_id = ${bind(siteId)} AND id = ${bind(job.id)} AND state = 'pending' AND lease_id = ${bind(job.leaseId)} AND lease_until > unixepoch())`]];
    // state を切り替えた後の文は、この公開の generation になったときだけ効く。
    const committed = (bind: PublicationBind) =>
      `EXISTS (SELECT 1 FROM managed_cms_state WHERE site_id = ${bind(siteId)} AND generation = ${bind(generation)})`;
    const after: PublicationStatement[] = [
      (bind, switched) => `INSERT INTO managed_cms_state (site_id, generation, state_json)
        SELECT ${bind(siteId)}, ${bind(generation)}, ${bind(JSON.stringify(state))}
        WHERE ${switched} AND (SELECT generation FROM managed_cms_state WHERE site_id = ${bind(siteId)}) IS ${bind(site.generation)}
        ON CONFLICT(site_id) DO UPDATE SET generation = excluded.generation, state_json = excluded.state_json`,
      (bind) => `INSERT INTO managed_cms_releases (site_id, release_id) SELECT ${bind(siteId)}, ${bind(snapshot.releaseId)} WHERE ${committed(bind)}`,
      (bind) => `INSERT INTO managed_cms_audit (id, site_id, actor_id, operation)
        SELECT ${bind(generation)}, ${bind(siteId)}, ${bind(site.actor.id)}, ${bind(records.operation)} WHERE ${committed(bind)}`,
      ...(records.revisions ?? []).map((item): PublicationStatement => (bind) => `INSERT INTO managed_cms_revisions
          (site_id, revision, collection_id, item_id, locale, schema_revision)
        SELECT ${bind(siteId)}, ${bind(item.revision)}, ${bind(item.collectionId)}, ${bind(item.itemId)}, ${bind(item.locale)}, ${bind(item.schemaRevision)}
        WHERE ${committed(bind)}`),
      ...receipt === undefined ? [] : [(bind: PublicationBind) => `INSERT INTO managed_cms_receipts
          (site_id, actor_id, operation_id, operation, input_digest, transaction_id, result_json)
        SELECT ${bind(siteId)}, ${bind(site.actor.id)}, ${bind(receipt.operationId)}, ${bind(records.operation)}, ${bind(receipt.inputDigest)},
          ${bind(generation)}, ${bind(JSON.stringify(receipt.result))} WHERE ${committed(bind)}`],
      ...job === undefined ? [] : [(bind: PublicationBind) => `UPDATE managed_cms_outbox
        SET state = 'delivered', lease_id = NULL, lease_until = NULL, failure = NULL
        WHERE site_id = ${bind(siteId)} AND id = ${bind(job.id)} AND ${committed(bind)}`]
    ];
    return { state, gates, after };
  }
}
