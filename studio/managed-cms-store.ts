import { CMS_DELIVERY_RENDERER_VERSION, serializeCmsDeliverySnapshot } from "../src/cms-delivery-contract.js";
import { starterCollection } from "./managed-cms-model.js";
import { assetKey, type ResolvedAssetMap } from "../src/assets.js";
import { collectCmsReleaseAssetReferences, parseCmsReleaseAssetManifest, parseCmsRouteTable, type CmsItemRevision, type CmsPublicAsset, type CmsReleasePin, type CmsReleaseSnapshot, type CmsRouteTable, type CmsSchema } from "../src/cms-v2.js";
import { parseCmsPublicAssets } from "../src/cms-v2-assets.js";
import type { AssetReference } from "../src/types.js";
import type { ManagedD1 } from "./managed-sites.js";
import { MIGRATED_PROVIDER, STUDIO_UPLOAD_PROVIDER, resolveStudioAssets, studioAssetDimensions, studioAssetReferencesInUrls } from "./managed-assets.js";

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
export type CmsPublishCommit = {
  readonly gateSql: string;
  readonly gateValues: readonly unknown[];
  readonly statements: (generation: string) => readonly ReturnType<ManagedD1["prepare"]>[];
};

function shiftCmsPublicationGate(sql: string): string {
  return sql.replace(/\?(\d+)/gu, (placeholder, index: string) => {
    const value = Number(index);
    return value > 10 ? `?${value + 5}` : placeholder;
  });
}

type Receipt = { operation: string; input_digest: string; result_json: string; transaction_id: string };

/** Per-site metadata stays within the D1 state-row budget; snapshots and retained bytes have separate limits. */
export const MAX_ITEMS = 500;
export const MAX_REDIRECTS = 25_000;
export const MAX_BODY = 64 * 1024;
export const MAX_RELEASE_BODY = 4 * 1024 * 1024;
export const MAX_RETAINED_BYTES = 100 * 1024 * 1024;
export const MAX_SNAPSHOT = 2 * 1024 * 1024;
const MIGRATED_URL_ASSET_PROVIDER = MIGRATED_PROVIDER;
/** 移行した素材を参照から解決する。dimensions は同じ目録から、素材の URL ごとの寸法を返す。 */
export type MigratedPublicAssetResolver = ((references: readonly AssetReference[]) => Promise<CmsPublicAsset[]>) & {
  readonly dimensions: () => Promise<ReadonlyMap<string, { readonly width: number; readonly height: number }>>;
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
export const routeTableKey = (siteId: string, locale: string, revision: string) => `sites/${siteId}/routes/${locale}/${revision}.json`;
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
const AUTH = `
  FROM sites AS s JOIN managed_sites AS ms ON ms.site_id = s.id
  JOIN project_members AS m ON m.project_id = s.project_id
  LEFT JOIN studio_cli_grants AS g ON g.project_id = s.project_id AND g.site_id = s.id
       AND g.client_id = ?4 AND g.capability = ?5 AND g.delegated_by_subject = m.access_subject
 WHERE s.project_id = ?1 AND s.id = ?2 AND (
       (?4 IS NULL AND m.access_subject = ?3 AND m.role IN ('owner', 'editor') AND (?5 <> 'cms.schema.apply' OR m.role = 'owner'))
    OR (?4 IS NOT NULL AND m.role = 'owner' AND g.client_id IS NOT NULL AND (g.expires_at IS NULL OR g.expires_at > unixepoch()))
 )`;

function scopeValues(scope: CmsScope, capability: CmsCapability) {
  return [scope.projectId, scope.siteId, scope.actor.id, scope.actor.clientId ?? null, capability] as const;
}

export class CmsStore {
  constructor(readonly db: ManagedD1, readonly bucket: CmsBucket, readonly resolvePublicAssets?: CmsPublicAssetResolver,
    readonly publicOrigin?: string, readonly publicImageResizing = false) {}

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

  /** 本文などに URL で置いた、この Site の Studio 素材。素材の記録にある ID だけを返し、別の Site の素材は含めない。 */
  async studioAssetsForUrls(siteId: string, urls: Iterable<string>): Promise<CmsPublicAsset[]> {
    return resolveStudioAssets(this.db, siteId, studioAssetReferencesInUrls(urls, this.publicOrigin), this.publicOrigin);
  }

  /** Reuse the immutable migration manifest across routes in one publication. */
  migratedPublicAssetResolver(siteId: string): MigratedPublicAssetResolver {
    let manifest: Promise<ReadonlyMap<string, CmsPublicAsset> | null> | undefined;
    const resolve = async (references: readonly AssetReference[]) => {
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
    // 同じ目録の読み込みを使い回す。寸法の分かる素材（移行した素材と、Studio に上げた素材）だけを、URL ごとに返す。
    const dimensions = async () => new Map([
      ...[...((await (manifest ??= this.readMigratedAssetManifest(siteId)))?.values() ?? [])]
        .flatMap(({ url, width, height }) => width !== null && height !== null ? [[url, { width, height }] as const] : []),
      ...await studioAssetDimensions(this.db, siteId, this.publicOrigin)
    ]);
    return Object.assign(resolve, { dimensions });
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

  async deliveryEvent(transaction: string, snapshot: CmsReleaseSnapshot, guard: string) {
    const { snapshotDigest } = await serializeCmsDeliverySnapshot(snapshot);
    return this.db.prepare(`INSERT INTO managed_cms_delivery_events
      (site_id, sequence, release_id, locale, snapshot_digest, renderer_version)
      SELECT ?2, COALESCE((SELECT max(sequence) FROM managed_cms_delivery_events WHERE site_id = ?2), 0) + 1, ?3, ?4, ?5, ?6
      WHERE ${guard}`).bind(transaction, snapshot.siteId, snapshot.releaseId, snapshot.locale, snapshotDigest, CMS_DELIVERY_RENDERER_VERSION);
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

  async snapshot(siteId: string, releaseId: string): Promise<CmsReleaseSnapshot> {
    const object = await this.bucket.get(snapshotKey(siteId, releaseId));
    if (!object) throw new Error("CMS snapshot unavailable");
    const snapshot = await object.json<CmsReleaseSnapshot>();
    if (snapshot.contractVersion !== 2 || snapshot.siteId !== siteId || snapshot.releaseId !== releaseId || snapshot.schema.siteId !== siteId)
      throw new Error("CMS snapshot scope mismatch");
    return { ...snapshot, assetManifest: parseCmsReleaseAssetManifest(snapshot.schema, snapshot.items, snapshot.assetManifest) };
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
    if (revision && revision !== "routes_initial") {
      const object = await this.bucket.get(routeTableKey(site.siteId, locale, revision));
      if (!object) throw new Error("CMS route table unavailable");
      stored = await object.json<CmsRouteTable>();
    }
    const published = locale === site.state.locale ? site.state.current : localized ?? null;
    const snapshot = !stored && !revision && published ? await this.snapshot(site.siteId, published.id) : null;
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
    cancel?: string; tokenHash?: string; requireFreeSlot?: boolean; bindingsGeneration?: number; publishedSnapshot?: CmsReleaseSnapshot;
    publication?: CmsPublishCommit;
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
          ${change.publication ? `AND (${shiftCmsPublicationGate(change.publication.gateSql)})` : ""}
        ON CONFLICT(site_id, actor_id, operation_id) DO NOTHING`).bind(...scopeValues(site, capability), operationId, operation,
        inputDigest, transactionId, JSON.stringify(result), site.generation, cancel ?? null, change.tokenHash ?? null, Number(change.requireFreeSlot ?? false), change.bindingsGeneration ?? null,
        ...(change.publication?.gateValues ?? [])),
      this.db.prepare(`INSERT INTO managed_cms_state (site_id, generation, state_json) SELECT ?2, ?1, ?3 WHERE ${auditGuard}
        ON CONFLICT(site_id) DO UPDATE SET generation = excluded.generation, state_json = excluded.state_json`)
        .bind(transactionId, site.siteId, JSON.stringify(state)),
      this.db.prepare(`INSERT INTO managed_cms_audit (id, site_id, actor_id, operation) SELECT ?1, ?2, ?3, ?4 WHERE ${auditGuard}`)
        .bind(transactionId, site.siteId, site.actor.id, operation),
      ...(change.publishedSnapshot ? [
        this.db.prepare(`INSERT INTO managed_cms_releases (site_id, release_id) SELECT ?2, ?3 WHERE ${auditGuard}`)
          .bind(transactionId, site.siteId, change.publishedSnapshot.releaseId),
        await this.deliveryEvent(transactionId, change.publishedSnapshot, auditGuard)
      ] : []),
      ...(revisions ?? []).map((item) => this.db.prepare(`INSERT INTO managed_cms_revisions (site_id, revision, collection_id, item_id, locale, schema_revision)
        SELECT ?2, ?3, ?4, ?5, ?6, ?7 WHERE ${auditGuard}`)
        .bind(transactionId, site.siteId, item.revision, item.collectionId, item.itemId, item.locale, item.schemaRevision)),
      ...(change.publication?.statements(transactionId) ?? []),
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

  /** The CMS state after `snapshot` becomes the published release: the source locale moves `current`, a translation moves its own pointer. */
  releasedState(site: Site, snapshot: CmsReleaseSnapshot): CmsState {
    const released = { id: snapshot.releaseId, at: dateNow(), routeTableRevision: snapshot.routeTable.revision };
    return snapshot.locale === site.state.locale
      ? { ...site.state, current: { id: released.id, at: released.at }, routeTableRevision: released.routeTableRevision }
      : { ...site.state, localizedReleases: { ...(site.state.localizedReleases ?? {}), [snapshot.locale]: released } };
  }

  /** Release ledger, delivery event and audit rows. `guard` may refer to ?1 (generation) and ?2 (site). */
  async releaseRecords(site: Site, snapshot: CmsReleaseSnapshot, generation: string, guard: string, operation: string) {
    return [
      this.db.prepare(`INSERT INTO managed_cms_releases (site_id, release_id) SELECT ?2, ?3 WHERE ${guard}`)
        .bind(generation, site.siteId, snapshot.releaseId),
      await this.deliveryEvent(generation, snapshot, guard),
      this.db.prepare(`INSERT INTO managed_cms_audit (id, site_id, actor_id, operation) SELECT ?1, ?2, ?3, ?4 WHERE ${guard}`)
        .bind(generation, site.siteId, site.actor.id, operation)
    ];
  }

  async publish(site: Site, job: Job, snapshot: CmsReleaseSnapshot, extra?: CmsPublishCommit) {
    await this.put(routeTableKey(site.siteId, snapshot.locale, snapshot.routeTable.revision), snapshot.routeTable);
    const state = this.releasedState(site, snapshot);
    const generation = opaque("tx");
    const guard = "EXISTS (SELECT 1 FROM managed_cms_state WHERE site_id = ?2 AND generation = ?1)";
    const statements = [
      this.db.prepare(`UPDATE managed_cms_state SET generation = ?6, state_json = ?7 WHERE site_id = ?2 AND generation = ?8
        AND EXISTS (SELECT 1 ${AUTH})
        AND EXISTS (SELECT 1 FROM managed_cms_outbox WHERE site_id = ?2 AND id = ?9 AND state = 'pending' AND lease_id = ?10
          AND lease_until > unixepoch()) ${extra ? `AND (${extra.gateSql})` : ""}`)
        .bind(...scopeValues(site, "cms.publish"), generation, JSON.stringify(state), site.generation, job.id, job.lease_id, ...(extra?.gateValues ?? [])),
      ...(extra?.statements(generation) ?? []),
      ...await this.releaseRecords(site, snapshot, generation, guard, "cms.release.delivered"),
      this.db.prepare(`UPDATE managed_cms_outbox SET state = 'delivered', lease_id = NULL, lease_until = NULL, failure = NULL
        WHERE site_id = ?2 AND id = ?3 AND ${guard}`).bind(generation, site.siteId, job.id)
    ];
    const result = await this.db.batch(statements);
    if (result.length !== statements.length || result.some((entry) => !entry.success)) throw new Error("CMS publication transaction failed");
    return result[0]?.meta?.changes === 1;
  }
}
