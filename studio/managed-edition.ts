import type { CmsBucket, CmsState } from "./managed-cms-store.js";
import type { ManagedPublicPolicy } from "./managed-embed-contract.js";
import { loadPublishedSiteManifest, type PublishedEditionRecord, type PublishedPage, type PublishedSiteManifest } from "./managed-publication.js";
import type { ManagedD1 } from "./managed-sites.js";
import type { ManagedSiteRedirect } from "../src/managed-site-redirects.js";

/** 公開中の版。「公開中か」「公開中の版はどれか」は、公開 Worker が配信している manifest だけから決める。 */
export type PublishedEdition = {
  /** `managed_site_publication_state.version`。公開の CAS に使う。 */
  readonly version: string;
  readonly manifestKey: string | null;
  readonly manifest: PublishedSiteManifest | null;
  /** 公開中のページ。key は `editionPageKey`。 */
  readonly pages: ReadonlyMap<string, PublishedPage>;
  /** 言語ごとの公開中の CMS release。 */
  readonly cmsReleases: ReadonlyMap<string, string>;
  readonly siteStylesVersion: string;
  /** manifest に記録された版。無ければ null（旧形式）。 */
  readonly publicPolicyVersion: string | null;
  readonly publicDomainVersion: string | null;
  readonly publicPolicy: ManagedPublicPolicy | null;
  readonly redirects: readonly ManagedSiteRedirect[];
  readonly publicBaseUrl: string | null;
};

export type PublicationPointer = { readonly version: string; readonly manifestKey: string | null };
type EditionStore = { readonly db: ManagedD1; readonly bucket: CmsBucket };

export const editionPageKey = (pageId: string, locale: string): string => `${pageId}\u0000${locale}`;

/**
 * 公開中の版を読む。`pointer` を渡すと、呼び出し元が CAS に使う版と同じ manifest を読む。
 * manifest の無い Site は空の版（取込で確定しただけのページは `importConfirmedPages`）。
 */
export async function readPublishedEdition(store: EditionStore, siteId: string, pointer?: PublicationPointer): Promise<PublishedEdition> {
  const current = pointer ?? await readPublicationPointer(store.db, siteId);
  const manifest = await loadPublishedSiteManifest(store.bucket, siteId, current.manifestKey);
  if (!manifest?.pages) return legacyEditionFromD1(store.db, siteId, current, manifest);
  return publishedEdition(current, manifest, new Map(manifest.pages.map((page) => [editionPageKey(page.pageId, page.locale), page])),
    new Map(Object.entries(manifest.cmsReleases ?? {})), manifest.siteStylesVersion ?? "initial");
}

/** 新しい manifest に書く、公開中の版の記録。旧形式の版を新形式にするときにも使う。 */
export function editionRecord(edition: PublishedEdition): PublishedEditionRecord {
  return { pages: [...edition.pages.values()], cmsReleases: Object.fromEntries(edition.cmsReleases), siteStylesVersion: edition.siteStylesVersion };
}

async function readPublicationPointer(db: ManagedD1, siteId: string): Promise<PublicationPointer> {
  const row = await db.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?1 LIMIT 1")
    .bind(siteId).first<{ version: string; manifest_key: string | null }>();
  if (!row) throw new Error("publication state unavailable");
  return { version: row.version, manifestKey: row.manifest_key };
}

function publishedEdition(pointer: PublicationPointer, manifest: PublishedSiteManifest | null, pages: ReadonlyMap<string, PublishedPage>,
  cmsReleases: ReadonlyMap<string, string>, siteStylesVersion: string): PublishedEdition {
  return { version: pointer.version, manifestKey: pointer.manifestKey, manifest, pages, cmsReleases, siteStylesVersion,
    publicPolicyVersion: manifest?.publicPolicyVersion ?? null, publicDomainVersion: manifest?.publicDomainVersion ?? null,
    publicPolicy: manifest?.publicPolicy ?? null, redirects: manifest?.redirects ?? [], publicBaseUrl: manifest?.publicBaseUrl ?? null };
}

type LegacyPageRow = {
  readonly page_id: string; readonly locale: string; readonly path: string; readonly visibility: "public" | "private";
  readonly published_revision: number; readonly published_path: string | null; readonly cms_release_id: string | null;
  readonly published_empty_template: number;
};

/** `pages` を持たない旧形式の manifest と、manifest の無い Site の公開中の版を、これまでの fallback と同じ規則で D1 から組み立てる。 */
async function legacyEditionFromD1(db: ManagedD1, siteId: string, pointer: PublicationPointer,
  manifest: PublishedSiteManifest | null): Promise<PublishedEdition> {
  // manifest の無い Site は公開中のページを持たない。取込の確定が D1 にだけ置いた CMS release と共通スタイルで最初の公開を描く。
  if (!manifest) return publishedEdition(pointer, null, new Map(), new Map(Object.entries(await d1CmsReleases(db, siteId))),
    await d1PublishedSiteStylesVersion(db, siteId));
  // 旧形式の分岐。鎌倉の本番 Site で全量を1回公開して新形式にした後に削除する。
  const cmsReleases = new Map(Object.entries(manifest.cmsReleases ?? await d1CmsReleases(db, siteId)));
  const siteStylesVersion = manifest.siteStylesVersion ?? "initial";
  // 公開記録は、D1 が今指す最新の記録ではなく、この manifest の時点の記録を使う（復元で古い manifest に戻したときも同じ版になる）。
  // この manifest で書いた記録を優先し、無ければ、公開履歴でこの manifest までに公開した manifest の記録のうち最新のもの。
  // 時点は時刻ではなく公開履歴の順で決める（manifest の createdAt は描く前の時刻で、同じ公開の記録の commit より前になりうる）。
  // manifest の時点は、その manifest を最初に公開した履歴の行。履歴に無い manifest（版を変えずに書き換えたもの）は pointer の版の行。
  const result = await db.prepare(`WITH history AS (
      SELECT manifest_key, release_id, row_number() OVER (ORDER BY created_at, rowid) AS seq
      FROM managed_site_publication_history WHERE site_id = ?1
    ), manifests AS MATERIALIZED (SELECT manifest_key, min(seq) AS seq FROM history GROUP BY manifest_key),
    point AS (SELECT coalesce((SELECT seq FROM manifests WHERE manifest_key = ?2), (SELECT min(seq) FROM history WHERE release_id = ?3)) AS seq)
    SELECT mp.page_id, mp.locale, mp.path, mp.visibility,
      COALESCE(publication.source_revision, mp.published_revision) AS published_revision,
      publication.published_path, publication.cms_release_id,
      (publication.id IS NOT NULL AND published_version.bindings_json IS NOT NULL AND publication.artifact_key IS NULL) AS published_empty_template
    FROM managed_pages AS mp
    LEFT JOIN managed_page_publications AS publication ON publication.id = (
      SELECT candidate.id FROM managed_page_publications AS candidate
      LEFT JOIN manifests AS published ON published.manifest_key = candidate.manifest_key
      WHERE candidate.site_id = mp.site_id AND candidate.page_id = mp.page_id AND candidate.locale = mp.locale
        AND (candidate.manifest_key IS ?2 OR candidate.manifest_key IS NULL OR published.seq <= (SELECT seq FROM point))
      ORDER BY candidate.manifest_key IS ?2 DESC, published.seq DESC, candidate.rowid DESC LIMIT 1)
    LEFT JOIN managed_page_versions AS published_version ON published_version.site_id = mp.site_id AND published_version.page_id = mp.page_id
      AND published_version.locale = mp.locale AND published_version.revision = publication.source_revision
    WHERE mp.site_id = ?1 AND (mp.published_revision IS NOT NULL OR publication.id IS NOT NULL)`)
    .bind(siteId, pointer.manifestKey, pointer.version).all<LegacyPageRow>();
  if (!result.success || !result.results) throw new Error("legacy publication page lookup failed");
  const routes = new Map(manifest.routes.map((route) => [editionPageKey(route.pageId, route.locale), route]));
  const releaseIds = new Set(cmsReleases.values());
  const pages = new Map<string, PublishedPage>();
  // route を持つページは route の版。route の無いページは、公開中の CMS release で公開した項目0件の詳細テンプレートだけが公開中。
  for (const row of result.results) {
    const key = editionPageKey(row.page_id, row.locale), route = routes.get(key);
    const emptyTemplate = row.published_empty_template !== 0 && row.cms_release_id !== null && releaseIds.has(row.cms_release_id);
    if (!route && !(row.visibility === "public" && emptyTemplate)) continue;
    const cmsReleaseId = route?.cmsReleaseId ?? row.cms_release_id;
    pages.set(key, { pageId: row.page_id, locale: row.locale, revision: route?.sourceRevision ?? row.published_revision,
      path: route?.sourcePath ?? route?.path ?? row.published_path ?? row.path, ...(cmsReleaseId ? { cmsReleaseId } : {}) });
  }
  return publishedEdition(pointer, manifest, pages, cmsReleases, siteStylesVersion);
}

async function d1CmsReleases(db: ManagedD1, siteId: string): Promise<Record<string, string>> {
  const row = await db.prepare("SELECT state_json FROM managed_cms_state WHERE site_id = ?1").bind(siteId).first<{ state_json: string }>();
  const state = row ? JSON.parse(row.state_json) as Pick<CmsState, "locale" | "current" | "localizedReleases"> : null;
  const releases: Record<string, string> = Object.fromEntries(Object.entries(state?.localizedReleases ?? {}).map(([locale, release]) => [locale, release.id]));
  if (state?.current) releases[state.locale] = state.current.id;
  return releases;
}

async function d1PublishedSiteStylesVersion(db: ManagedD1, siteId: string): Promise<string> {
  const row = await db.prepare("SELECT published_version FROM managed_site_styles WHERE site_id = ?1 LIMIT 1").bind(siteId)
    .first<{ published_version: string }>();
  return row?.published_version ?? "initial";
}

type ImportConfirmedRow = {
  readonly page_id: string; readonly locale: string; readonly path: string; readonly published_revision: number;
  readonly published_bound: number; readonly published_detail_base_path: string | null;
};

/**
 * 取込の確定（finalize）が D1 にだけ置いた公開版で、まだ一度も描いていないページ。公開中の版ではない。
 * 次の全ページ公開と移行の公開だけがこの版で描き、公開の一覧では公開済みとして扱う。取込が manifest を書くようになったら削除する。
 */
export async function importConfirmedPages(db: ManagedD1, siteId: string, edition: PublishedEdition): Promise<ReadonlyMap<string, PublishedPage>> {
  const result = await db.prepare(`SELECT mp.page_id, mp.locale, mp.path, mp.published_revision,
      (published_version.bindings_json IS NOT NULL) AS published_bound,
      CASE WHEN json_type(published_version.bindings_json, '$.detail.basePath') = 'text'
        THEN json_extract(published_version.bindings_json, '$.detail.basePath') END AS published_detail_base_path
    FROM managed_pages AS mp
    LEFT JOIN managed_page_versions AS published_version ON published_version.site_id = mp.site_id AND published_version.page_id = mp.page_id
      AND published_version.locale = mp.locale AND published_version.revision = mp.published_revision
    WHERE mp.site_id = ?1 AND mp.visibility = 'public' AND mp.published_revision IS NOT NULL AND mp.published_publication_id IS NULL`)
    .bind(siteId).all<ImportConfirmedRow>();
  if (!result.success || !result.results) throw new Error("import-confirmed page lookup failed");
  const pages = new Map<string, PublishedPage>();
  for (const row of result.results) {
    const key = editionPageKey(row.page_id, row.locale);
    if (edition.pages.has(key)) continue;
    // CMS に結び付いたページは、その言語の公開中の CMS release で描く。
    const cmsReleaseId = row.published_bound ? edition.cmsReleases.get(row.locale) : undefined;
    pages.set(key, { pageId: row.page_id, locale: row.locale, revision: row.published_revision,
      path: row.published_detail_base_path ?? row.path, ...(cmsReleaseId ? { cmsReleaseId } : {}) });
  }
  return pages;
}
