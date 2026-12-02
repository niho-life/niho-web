import { MANAGED_FORM_MAX_BODY, managedFormNotification, parseManagedFormSchemas, parseManagedFormSubmission, type ManagedFormSchema } from "./managed-forms.js";
import type { ManagedD1, ManagedPublicHtmlCache } from "./managed-sites.js";
import { servePublicStudioAsset } from "./managed-assets.js";
import { MANAGED_CURRENT_FONT_STYLESHEET_PATH, MANAGED_FONT_STYLESHEET_PATH, MANAGED_FONT_SUBSET_PATH, MANAGED_FONT_TEXT_VERSION, managedFontStylesheetKey,
  managedFontSubsetKey, managedFontTextKey, validManagedFontSubsetFace, type ManagedFontSubsetFace, type ManagedFontText } from "./managed-public-fonts.js";
import { MANAGED_EMBED_REF, parseManagedPublicPolicy, type ManagedPublicPolicy } from "./managed-embed-contract.js";
import { MAX_MANAGED_SITE_REDIRECTS, parseManagedSiteRedirects, type ManagedSiteRedirect } from "../src/managed-site-redirects.js";
import type { ManagedSiteSeoSettings } from "../src/managed-seo-settings.js";

const MAX_PUBLISHED_SITE_REDIRECTS = 25_000 + MAX_MANAGED_SITE_REDIRECTS;

export type PublishedSiteReadObjectStore = {
  get(key: string): Promise<{ json<T>(): Promise<T>; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> } | null>;
};
export type PublishedSiteObjectStore = PublishedSiteReadObjectStore & {
  put(key: string, value: string, options: { onlyIf: Headers }): Promise<unknown>;
};

export type PublishedRoute = {
  readonly pageId: string;
  readonly locale: string;
  readonly path: string;
  readonly sourceRevision: number;
  readonly artifactKey: string;
  readonly digest: string;
  readonly contentType: "text/html; charset=utf-8";
  readonly contentSecurityPolicy: string;
  readonly embeds?: readonly PublishedRouteEmbed[];
  /** このページで送れるフォーム（#731）。送信の検査は、この一覧だけで行う。 */
  readonly forms?: readonly ManagedFormSchema[];
  readonly title?: string;
  readonly description?: string;
  /** Legacy manifests may contain page text until the next publication. */
  readonly text?: string;
  readonly textArtifactKey?: string;
  readonly textDigest?: string;
  readonly lastModified?: string;
  readonly noindex?: boolean;
  readonly caseSensitive?: true;
  readonly sourcePath?: string;
  readonly cmsReleaseId?: string;
  /** CMS 詳細の route のコレクション名。llms.txt でページを種類ごとに分ける。 */
  readonly collection?: string;
};

/**
 * 公開中のページ1つ（公開範囲が public で、この公開の版に入っているもの）。route を持たない項目0件の詳細テンプレートも含む。
 * `path` はページ自身の公開パス。詳細テンプレートは項目の URL の親パス（route の `sourcePath` と同じ値）。
 */
export type PublishedPage = {
  readonly pageId: string;
  readonly locale: string;
  readonly revision: number;
  readonly path: string;
  readonly cmsReleaseId?: string;
};

export type PublishedRouteEmbed = { readonly refId: string; readonly src: string };
export type PublishedDiscoveryFile = {
  readonly path: "/sitemap.xml" | "/robots.txt" | "/llms.txt" | "/llms-full.txt";
  readonly artifactKey: string;
  readonly digest: string;
  readonly contentType: "application/xml; charset=utf-8" | "text/plain; charset=utf-8";
};

export type PublishedSiteManifest = {
  readonly formatVersion: 1;
  readonly siteId: string;
  readonly publicationId: string;
  readonly createdAt: string;
  readonly routes: readonly PublishedRoute[];
  readonly redirects?: readonly ManagedSiteRedirect[];
  readonly siteName?: string;
  readonly siteDescription?: string;
  readonly robotsPolicy?: "index" | "noindex";
  readonly publicPolicyVersion?: string;
  readonly publicDomainVersion?: string;
  readonly siteStylesVersion?: string;
  readonly publicBaseUrl?: string;
  readonly publicPolicy?: ManagedPublicPolicy;
  readonly discoveryFiles?: readonly PublishedDiscoveryFile[];
  /** この公開で使った言語ごとの CMS release。公開中の CMS の版は、公開 route ではなくこの値で決める。 */
  readonly cmsReleases?: Readonly<Record<string, string>>;
  /** 公開中のページと、その版。Studio だけが読む。無い manifest は旧形式。 */
  readonly pages?: readonly PublishedPage[];
  /** 公開中の書体 CSS（サイト共通の fonts の定義）の sha256。版の無い `/_niho/fonts.css` がこの CSS を返す。 */
  readonly fontStylesheet?: string;
};

export type PreparedPublishedSite = {
  readonly expectedVersion: string;
  readonly manifestKey: string;
  readonly manifestVersion: string;
  readonly artifactKey: string;
  readonly artifactDigest: string;
  readonly contentSecurityPolicy: string;
};
export type PreparedPublishedManifest = {
  readonly expectedVersion: string;
  readonly manifestKey: string;
  readonly manifestVersion: string;
};

export const DEFAULT_PUBLISHED_CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src https: data:; media-src https:; font-src https: data:; frame-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const HASH = /^[0-9a-f]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const SAFE_LOCALE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u;
const SAFE_PATH = /^\/(?:[A-Za-z0-9._~!$&'()*+,;=:@%+-]+(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%+-]+)*)?$/u;
const DISCOVERY_PATHS = ["/sitemap.xml", "/robots.txt", "/llms.txt"] as const;
const RETIRED_DISCOVERY_PATH = "/llms-full.txt";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort(), expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function parsePublishedEmbeds(value: unknown): readonly PublishedRouteEmbed[] | null {
  if (!Array.isArray(value) || value.length > 100) return null;
  const seen = new Set<string>(), embeds: PublishedRouteEmbed[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate) || !exactKeys(candidate, ["refId", "src"])
      || typeof candidate.refId !== "string" || !MANAGED_EMBED_REF.test(candidate.refId)
      || seen.has(candidate.refId) || typeof candidate.src !== "string" || candidate.src.length > 8192) return null;
    let url: URL;
    try { url = new URL(candidate.src); } catch { return null; }
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
    seen.add(candidate.refId);
    embeds.push({ refId: candidate.refId, src: candidate.src });
  }
  return embeds;
}

export async function sha256Text(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const MANIFEST_KEYS = ["formatVersion", "siteId", "publicationId", "createdAt", "routes", "redirects", "siteName", "siteDescription", "robotsPolicy",
  "publicPolicyVersion", "publicDomainVersion", "siteStylesVersion", "publicBaseUrl", "publicPolicy", "discoveryFiles", "cmsReleases", "fontStylesheet", "pages"] as const;
const PAGE_KEYS = ["pageId", "locale", "revision", "path", "cmsReleaseId"] as const;
const ROUTE_KEYS = ["pageId", "locale", "path", "sourceRevision", "artifactKey", "digest", "contentType", "contentSecurityPolicy", "embeds", "forms", "title",
  "description", "text", "textArtifactKey", "textDigest", "lastModified", "noindex", "caseSensitive", "sourcePath", "cmsReleaseId", "collection"] as const;
const DISCOVERY_FILE_KEYS = ["path", "artifactKey", "digest", "contentType"] as const;
/** 後の版が足した項目は読み飛ばし、この版が知っている項目だけを残す。切り戻した公開 Worker も新しい形式の manifest を配信できる。 */
function knownKeys(value: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]));
}

/**
 * 公開 manifest を読む。知らない項目は無視し、知っている項目は形を厳密に確かめる。
 * 公開中のページの一覧（`pages`）は Studio だけが `pages: "strict"` で読む。公開 Worker は使わないので読まずに捨て、一覧の崩れで配信を止めない。
 */
export function parsePublishedSiteManifest(value: unknown, siteId: string,
  options: { readonly pages?: "strict" | "ignore" } = {}): PublishedSiteManifest | null {
  if (!SAFE_ID.test(siteId) || !isRecord(value)
    || value.formatVersion !== 1 || value.siteId !== siteId || typeof value.publicationId !== "string" || !SAFE_ID.test(value.publicationId)
    || typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt)) || !Array.isArray(value.routes)
    || Object.hasOwn(value, "siteName") && (typeof value.siteName !== "string" || value.siteName.length > 300)
    || Object.hasOwn(value, "siteDescription") && (typeof value.siteDescription !== "string" || value.siteDescription.length > 1000)
    || Object.hasOwn(value, "publicPolicyVersion") && (typeof value.publicPolicyVersion !== "string" || !value.publicPolicyVersion || value.publicPolicyVersion.length > 200 || /[\u0000-\u001f\u007f]/u.test(value.publicPolicyVersion))
    || Object.hasOwn(value, "publicDomainVersion") && (typeof value.publicDomainVersion !== "string" || !value.publicDomainVersion || value.publicDomainVersion.length > 200 || /[\u0000-\u001f\u007f]/u.test(value.publicDomainVersion))
    || Object.hasOwn(value, "siteStylesVersion") && (typeof value.siteStylesVersion !== "string" || !value.siteStylesVersion || value.siteStylesVersion.length > 200 || /[\u0000-\u001f\u007f]/u.test(value.siteStylesVersion))
    || Object.hasOwn(value, "publicBaseUrl") && (typeof value.publicBaseUrl !== "string" || value.publicBaseUrl.length > 512 || !validPublicBaseUrl(value.publicBaseUrl))
    || Object.hasOwn(value, "robotsPolicy") && value.robotsPolicy !== "index" && value.robotsPolicy !== "noindex"
    || Object.hasOwn(value, "cmsReleases") && !validCmsReleases(value.cmsReleases)
    || Object.hasOwn(value, "fontStylesheet") && (typeof value.fontStylesheet !== "string" || !HASH.test(value.fontStylesheet))) return null;
  const redirects = Object.hasOwn(value, "redirects") ? parseManagedSiteRedirects(Array.isArray(value.redirects)
    ? value.redirects.map((redirect) => isRecord(redirect) ? knownKeys(redirect, ["locale", "fromPath", "toPath"]) : redirect) : value.redirects,
  MAX_PUBLISHED_SITE_REDIRECTS, { includeCmsPaths: true }) : undefined;
  if (redirects === null) return null;
  const pages = options.pages === "strict" && Object.hasOwn(value, "pages") ? parsePublishedPages(value.pages) : undefined;
  if (pages === null) return null;
  // 公開設定も、後の版が足した項目は無視して読み、知っている項目だけを残す（切り戻した版も新しい manifest を配信できる）。
  const publicPolicy = Object.hasOwn(value, "publicPolicy")
    ? parseManagedPublicPolicy(value.publicPolicy, "https://publication.invalid", { ignoreUnknownKeys: true }) : undefined;
  if (publicPolicy === null) return null;
  if (Object.hasOwn(value, "discoveryFiles")) {
    if (!Array.isArray(value.discoveryFiles) || value.discoveryFiles.length < DISCOVERY_PATHS.length
      || value.discoveryFiles.length > DISCOVERY_PATHS.length + 1) return null;
    const seenFiles = new Set<string>();
    for (const candidate of value.discoveryFiles) {
      if (!isRecord(candidate) || typeof candidate.path !== "string" || candidate.path !== RETIRED_DISCOVERY_PATH && !(DISCOVERY_PATHS as readonly string[]).includes(candidate.path)
        || seenFiles.has(candidate.path) || typeof candidate.digest !== "string" || !HASH.test(candidate.digest)
        || candidate.artifactKey !== `managed-sites/${siteId}/artifacts/${candidate.digest}.${candidate.path.slice(1)}`
        || candidate.contentType !== (candidate.path === "/sitemap.xml" ? "application/xml; charset=utf-8" : "text/plain; charset=utf-8")) return null;
      seenFiles.add(candidate.path);
    }
    if (DISCOVERY_PATHS.some((path) => !seenFiles.has(path))) return null;
  }
  const seenPaths = new Set<string>(), routes: Record<string, unknown>[] = [];
  for (const candidate of value.routes) {
    const hasEmbeds = isRecord(candidate) && Object.hasOwn(candidate, "embeds");
    if (!isRecord(candidate) || typeof candidate.pageId !== "string" || !SAFE_ID.test(candidate.pageId)
      || typeof candidate.locale !== "string" || !SAFE_LOCALE.test(candidate.locale)
      || typeof candidate.path !== "string" || !SAFE_PATH.test(candidate.path)
      || candidate.path !== "/" && candidate.path.endsWith("/")
      || !Number.isSafeInteger(candidate.sourceRevision) || Number(candidate.sourceRevision) < 1
      || typeof candidate.digest !== "string" || !HASH.test(candidate.digest)
      || candidate.artifactKey !== `managed-sites/${siteId}/artifacts/${candidate.digest}.html`
      || candidate.contentType !== "text/html; charset=utf-8"
      || typeof candidate.contentSecurityPolicy !== "string" || candidate.contentSecurityPolicy.length > 2048
      || /[\u0000-\u001f\u007f]/u.test(candidate.contentSecurityPolicy)
      || Object.hasOwn(candidate, "title") && (typeof candidate.title !== "string" || candidate.title.length > 500 || /[\u0000-\u001f\u007f]/u.test(candidate.title))
      || Object.hasOwn(candidate, "description") && (typeof candidate.description !== "string" || candidate.description.length > 1000 || /[\u0000-\u001f\u007f]/u.test(candidate.description))
      || Object.hasOwn(candidate, "text") && (typeof candidate.text !== "string" || candidate.text.length > 40_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(candidate.text))
      || Object.hasOwn(candidate, "text") && Object.hasOwn(candidate, "textArtifactKey")
      || Object.hasOwn(candidate, "textArtifactKey") !== Object.hasOwn(candidate, "textDigest")
      || Object.hasOwn(candidate, "textDigest") && (typeof candidate.textDigest !== "string" || !HASH.test(candidate.textDigest)
        || candidate.textArtifactKey !== `managed-sites/${siteId}/texts/${candidate.textDigest}.txt`)
      || Object.hasOwn(candidate, "lastModified") && (typeof candidate.lastModified !== "string" || !Number.isFinite(Date.parse(candidate.lastModified)))
      || Object.hasOwn(candidate, "caseSensitive") && candidate.caseSensitive !== true
      || Object.hasOwn(candidate, "sourcePath") && (typeof candidate.sourcePath !== "string" || !SAFE_PATH.test(candidate.sourcePath))
      || Object.hasOwn(candidate, "cmsReleaseId") && (typeof candidate.cmsReleaseId !== "string" || !SAFE_ID.test(candidate.cmsReleaseId))
      || Object.hasOwn(candidate, "collection") && (typeof candidate.collection !== "string" || !candidate.collection || candidate.collection.length > 100 || /[\u0000-\u001f\u007f]/u.test(candidate.collection))
      || Object.hasOwn(candidate, "noindex") && typeof candidate.noindex !== "boolean") return null;
    const embeds = hasEmbeds ? parsePublishedEmbeds(Array.isArray(candidate.embeds)
      ? candidate.embeds.map((embed) => isRecord(embed) ? knownKeys(embed, ["refId", "src"]) : embed) : candidate.embeds) : undefined;
    if (embeds === null) return null;
    const forms = Object.hasOwn(candidate, "forms") ? parseManagedFormSchemas(candidate.forms, { ignoreUnknownKeys: true }) : undefined;
    if (forms === null) return null;
    if (seenPaths.has(candidate.path)) return null;
    seenPaths.add(candidate.path);
    routes.push({ ...knownKeys(candidate, ROUTE_KEYS), ...(embeds ? { embeds } : {}), ...(forms ? { forms } : {}) });
  }
  const { pages: _unreadPages, ...known } = knownKeys(value, MANIFEST_KEYS);
  return { ...known, routes, ...(redirects ? { redirects } : {}), ...(publicPolicy ? { publicPolicy } : {}), ...(pages ? { pages } : {}),
    ...(Array.isArray(value.discoveryFiles) ? { discoveryFiles: value.discoveryFiles.map((file) => knownKeys(file as Record<string, unknown>, DISCOVERY_FILE_KEYS)) } : {})
  } as unknown as PublishedSiteManifest;
}

/** 公開中のページの一覧。公開 Worker は使わないが、形は他の項目と同じく確かめる。 */
function parsePublishedPages(value: unknown): PublishedPage[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>(), pages: PublishedPage[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate) || typeof candidate.pageId !== "string" || !SAFE_ID.test(candidate.pageId)
      || typeof candidate.locale !== "string" || !SAFE_LOCALE.test(candidate.locale)
      || !Number.isSafeInteger(candidate.revision) || Number(candidate.revision) < 1
      || typeof candidate.path !== "string" || !SAFE_PATH.test(candidate.path) || candidate.path !== "/" && candidate.path.endsWith("/")
      || Object.hasOwn(candidate, "cmsReleaseId") && (typeof candidate.cmsReleaseId !== "string" || !SAFE_ID.test(candidate.cmsReleaseId))) return null;
    const key = candidate.pageId + "\u0000" + candidate.locale;
    if (seen.has(key)) return null;
    seen.add(key);
    pages.push(knownKeys(candidate, PAGE_KEYS) as PublishedPage);
  }
  return pages;
}

function validCmsReleases(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= 50 && entries.every(([locale, releaseId]) => SAFE_LOCALE.test(locale)
    && typeof releaseId === "string" && SAFE_ID.test(releaseId));
}

function validPublicBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash
      && (url.pathname === "/" || !url.pathname.endsWith("/")) && !url.pathname.includes("//");
  } catch { return false; }
}

async function putImmutable(bucket: PublishedSiteObjectStore, key: string, value: string): Promise<void> {
  const result = await bucket.put(key, value, { onlyIf: new Headers({ "If-None-Match": "*" }) });
  // A conditional conflict is expected for an identical content-addressed object.
  if (result === null) return;
}

/** 版付きの書体 CSS を、ページの公開物と同じく中身の hash で一度だけ保存する。 */
export async function putPublishedFontStylesheet(bucket: PublishedSiteObjectStore, siteId: string, stylesheet: { readonly digest: string; readonly css: string }): Promise<void> {
  await putImmutable(bucket, managedFontStylesheetKey(siteId, stylesheet.digest), stylesheet.css);
}

function withoutLegacyText({ text: _text, textArtifactKey: _key, textDigest: _digest, ...route }: PublishedRoute): PublishedRoute {
  return route;
}

/** Studio が読む。公開中のページの一覧が崩れていたら、旧形式として扱わずに公開を止める。 */
async function readPublishedManifest(bucket: PublishedSiteObjectStore, siteId: string, key: string): Promise<PublishedSiteManifest> {
  const prefix = "managed-sites/" + siteId + "/manifests/";
  if (!key.startsWith(prefix) || !key.endsWith(".json") || !HASH.test(key.slice(prefix.length, -5))) {
    throw new Error("invalid current publication manifest key");
  }
  const object = await bucket.get(key);
  if (!object) throw new Error("current publication manifest missing");
  const manifest = parsePublishedSiteManifest(await object.json<unknown>(), siteId, { pages: "strict" });
  if (!manifest) throw new Error("current publication manifest invalid");
  return manifest;
}

export async function loadPublishedSiteManifest(bucket: PublishedSiteObjectStore, siteId: string, key: string | null): Promise<PublishedSiteManifest | null> {
  return key === null ? null : readPublishedManifest(bucket, siteId, key);
}

async function writePublishedManifest(bucket: PublishedSiteObjectStore, manifest: PublishedSiteManifest,
  expectedVersion: string): Promise<PreparedPublishedManifest> {
  const manifestText = JSON.stringify(manifest);
  const manifestVersion = await sha256Text(manifestText);
  const manifestKey = "managed-sites/" + manifest.siteId + "/manifests/" + manifestVersion + ".json";
  await putImmutable(bucket, manifestKey, manifestText);
  return { expectedVersion, manifestKey, manifestVersion };
}

export async function preparePublishedManifest(input: {
  readonly bucket: PublishedSiteObjectStore;
  readonly siteId: string;
  readonly publicationId: string;
  readonly expectedVersion: string;
  readonly currentManifestKey: string | null;
  readonly publicBaseUrl: string;
  readonly redirects?: readonly ManagedSiteRedirect[];
  /** `redirects` で置き換えるとき、前回の公開の転送のうち残すもの（CMS の公開が作った転送など）。同じ転送元では一覧より優先する。 */
  readonly keepPreviousRedirect?: (redirect: ManagedSiteRedirect) => boolean;
  readonly omitRoute?: { readonly pageId: string; readonly locale: string };
  /** 前回の manifest が旧形式で持たない公開中の版の記録。Studio が読んだ公開版から渡し、書く manifest を新形式にする。 */
  readonly edition?: PublishedEditionRecord;
}): Promise<PreparedPublishedManifest> {
  const { bucket, siteId, publicationId } = input;
  if (!SAFE_ID.test(siteId) || !SAFE_ID.test(publicationId) || !input.expectedVersion || input.expectedVersion.length > 200
    || !input.currentManifestKey) {
    throw new Error("invalid managed manifest update input");
  }
  const previous = await readPublishedManifest(bucket, siteId, input.currentManifestKey);
  const routes = previous.routes.map(withoutLegacyText);
  const omitRoute = input.omitRoute;
  const activeRoutes = omitRoute
    ? routes.filter((route) => route.pageId !== omitRoute.pageId || route.locale !== omitRoute.locale)
    : routes;
  const keptRedirects = input.redirects === undefined || !input.keepPreviousRedirect ? []
    : (previous.redirects ?? []).filter((redirect) => input.keepPreviousRedirect!(redirect));
  // 残す転送は、同じ転送元の新しい一覧の転送より優先する（公開時に CMS の転送が勝つのと同じ）。
  const keptSources = new Set(keptRedirects.map(({ fromPath }) => fromPath));
  const redirects = input.redirects === undefined ? previous.redirects : parseManagedSiteRedirects(
    [...input.redirects.filter(({ fromPath }) => !keptSources.has(fromPath)), ...keptRedirects], MAX_PUBLISHED_SITE_REDIRECTS, { includeCmsPaths: true });
  if (input.redirects !== undefined && !redirects) throw new Error("invalid managed publication redirects");
  const createdAt = new Date().toISOString();
  const discoveryFiles = await createDiscoveryFiles(bucket, siteId, activeRoutes, {
    publicBaseUrl: input.publicBaseUrl, siteName: previous.siteName ?? "", siteDescription: previous.siteDescription ?? "",
    robotsPolicy: previous.robotsPolicy ?? "index", redirects: redirects ?? undefined, seo: previous.publicPolicy?.seo
  });
  // 前回の公開の項目（読込みで知っている項目だけに整えてある）を引き継ぎ、この操作で変わる項目だけを置き換える。
  // 項目を1つずつ写すと、後で足した項目（言語ごとの CMS release など）を落とす。
  const { redirects: _previousRedirects, ...kept } = previous;
  const pages = (previous.pages ?? input.edition?.pages)?.filter((page) => !omitRoute
    || page.pageId !== omitRoute.pageId || page.locale !== omitRoute.locale);
  const cmsReleases = previous.cmsReleases ?? input.edition?.cmsReleases;
  if (cmsReleases && !validCmsReleases(cmsReleases)) throw new Error("invalid managed publication CMS releases");
  const siteStylesVersion = previous.siteStylesVersion ?? input.edition?.siteStylesVersion;
  const manifest: PublishedSiteManifest = {
    ...kept, formatVersion: 1, siteId, publicationId, createdAt, routes: activeRoutes,
    ...(redirects ? { redirects } : {}), publicBaseUrl: input.publicBaseUrl, discoveryFiles,
    ...(pages ? { pages: checkedPublishedPages([...pages].sort(comparePages)) } : {}), ...(cmsReleases ? { cmsReleases } : {}),
    ...(siteStylesVersion ? { siteStylesVersion } : {})
  };
  return writePublishedManifest(bucket, manifest, input.expectedVersion);
}

/** 旧形式の manifest から新形式を書くときに足す、公開中の版の記録。 */
export type PublishedEditionRecord = {
  readonly pages: readonly PublishedPage[];
  readonly cmsReleases: Readonly<Record<string, string>>;
  readonly siteStylesVersion: string;
};

function comparePages(a: PublishedPage, b: PublishedPage): number {
  return a.path.localeCompare(b.path) || a.locale.localeCompare(b.locale) || a.pageId.localeCompare(b.pageId);
}

type PublishedPageKey = Pick<PublishedRoute, "pageId" | "locale">;

export type PublishedRouteInput = PublishedPageKey & {
  readonly path: string;
  readonly sourceRevision: number;
  readonly html: string;
  readonly contentSecurityPolicy?: string;
  readonly embeds?: readonly PublishedRouteEmbed[];
  readonly forms?: readonly ManagedFormSchema[];
  readonly title?: string;
  readonly description?: string;
  readonly noindex?: boolean;
  readonly isPublic?: boolean;
  readonly lastModified?: string;
  readonly caseSensitive?: true;
  readonly sourcePath?: string;
  readonly cmsReleaseId?: string;
  readonly collection?: string;
  /** family ごとに描く字。HTML の公開物の横（`<digest>.font-text.json`）に保存する。配信には使わない。 */
  readonly fontText?: ManagedFontText;
};

type PublishedSiteInput = {
  readonly bucket: PublishedSiteObjectStore;
  readonly siteId: string;
  readonly publicationId: string;
  readonly siteName?: string;
  readonly siteDescription?: string;
  readonly robotsPolicy?: "index" | "noindex";
  readonly publicPolicyVersion?: string;
  readonly publicDomainVersion?: string;
  readonly siteStylesVersion?: string;
  readonly publicPolicy?: ManagedPublicPolicy;
  readonly publicBaseUrl?: string;
  readonly expectedVersion: string;
  readonly currentManifestKey: string | null;
  readonly redirects?: readonly ManagedSiteRedirect[];
  /** この公開で使った言語ごとの CMS release。省略すると前回の公開の値を引き継ぐ。 */
  readonly cmsReleases?: Readonly<Record<string, string>>;
  /** この公開で描いた公開中のページ。前回の公開のページのうち置き換えないものは引き継ぐ。省略すると `pages` を書かない。 */
  readonly pages?: readonly PublishedPage[];
  /** 前回の manifest が `pages` を持たない旧形式のときに引き継ぐ、Studio が読んだ公開版のページ。 */
  readonly previousPages?: readonly PublishedPage[];
  /** 公開中の書体 CSS の sha256。省略すると前回の公開の値を引き継ぎ、null は書体 CSS 無し。CSS は先に保存しておく。 */
  readonly fontStylesheet?: string | null;
};

type PreparedPublishedRoute = Pick<PublishedRoute, "pageId" | "locale" | "path"> &
  Pick<PreparedPublishedSite, "artifactKey" | "artifactDigest" | "contentSecurityPolicy">;
type PreparedPublishedSiteBatch = PreparedPublishedManifest & {
  readonly artifacts: ReadonlyMap<string, PreparedPublishedRoute>;
  readonly routes: readonly PublishedRoute[];
  readonly changedPaths: readonly string[];
  /** 転送が応答するので配信されない route のパス。 */
  readonly redirectedPaths: readonly string[];
};

function pageKey({ pageId, locale }: PublishedPageKey): string {
  if (!SAFE_ID.test(pageId) || !SAFE_LOCALE.test(locale)) throw new Error("invalid managed publication page");
  return pageId + "\u0000" + locale;
}

/** 前回の公開のページのうち置き換えないものと、この公開で描いたページ。 */
function nextPublishedPages(previous: readonly PublishedPage[], published: readonly PublishedPage[],
  replacePages: ReadonlySet<string>, activePages: ReadonlySet<string> | undefined): PublishedPage[] {
  const pages = new Map<string, PublishedPage>();
  for (const page of previous) {
    const key = pageKey(page);
    if (!replacePages.has(key) && (!activePages || activePages.has(key))) pages.set(key, page);
  }
  for (const { pageId, locale, revision, path, cmsReleaseId } of published) {
    pages.set(pageKey({ pageId, locale }), { pageId, locale, revision, path, ...(cmsReleaseId !== undefined ? { cmsReleaseId } : {}) });
  }
  return checkedPublishedPages([...pages.values()].sort(comparePages));
}

/** 公開 Worker が読めない一覧を書くと配信が止まるので、書く前に読込みと同じ規則で確かめる。 */
function checkedPublishedPages(pages: readonly PublishedPage[]): PublishedPage[] {
  const checked = parsePublishedPages(pages);
  if (!checked) throw new Error("invalid managed publication page");
  return checked;
}

async function writePublishedRoute(bucket: PublishedSiteObjectStore, siteId: string, input: PublishedRouteInput, lastModified: string,
  knownArtifacts: Set<string>, previous?: PublishedRoute) {
  const { pageId, locale, path, sourceRevision, html, title, description } = input;
  const contentSecurityPolicy = input.contentSecurityPolicy ?? DEFAULT_PUBLISHED_CSP;
  const embeds = input.embeds === undefined ? undefined : parsePublishedEmbeds(input.embeds);
  const forms = input.forms === undefined ? undefined : parseManagedFormSchemas(input.forms);
  pageKey(input);
  if (!SAFE_PATH.test(path) || path !== "/" && path.endsWith("/")
    || !Number.isSafeInteger(sourceRevision) || sourceRevision < 1 || !html || html.length > 2_000_000
    || contentSecurityPolicy.length > 2048 || /[\u0000-\u001f\u007f]/u.test(contentSecurityPolicy)
    || title !== undefined && (title.length > 500 || /[\u0000-\u001f\u007f]/u.test(title))
    || description !== undefined && (description.length > 1000 || /[\u0000-\u001f\u007f]/u.test(description))
    || input.lastModified !== undefined && !Number.isFinite(Date.parse(input.lastModified))) {
    throw new Error("invalid managed publication input");
  }
  if (input.embeds !== undefined && !embeds) throw new Error("invalid managed publication embeds");
  if (input.forms !== undefined && !forms) throw new Error("invalid managed publication forms");
  if (input.fontText !== undefined && (input.fontText.v !== MANAGED_FONT_TEXT_VERSION
    || Object.values(input.fontText.families).some((chars) => typeof chars !== "string" || chars.length > 200_000))) throw new Error("invalid managed publication font text");

  const artifactDigest = await sha256Text(html);
  const artifactKey = "managed-sites/" + siteId + "/artifacts/" + artifactDigest + ".html";
  if (!knownArtifacts.has(artifactKey)) {
    await putImmutable(bucket, artifactKey, html);
    knownArtifacts.add(artifactKey);
  }
  // 同じ HTML は同じ文書から作るので、字の記録も HTML の hash で引ける。前の版の公開物にも足すため、HTML が既にあっても書く。
  if (input.fontText) {
    const key = managedFontTextKey(artifactKey);
    if (!knownArtifacts.has(key)) { await putImmutable(bucket, key, JSON.stringify(input.fontText)); knownArtifacts.add(key); }
  }
  const artifact = { pageId, locale, path, artifactKey, artifactDigest, contentSecurityPolicy };
  if (input.isPublic === false) return { artifact, route: null };

  // A rebuild can change HTML without publishing a new version of the page's content.
  const previousContentDate = previous && previous.pageId === pageId && previous.locale === locale
    && previous.sourceRevision === sourceRevision
    && (previous.cmsReleaseId === input.cmsReleaseId || previous.digest === artifactDigest) ? previous.lastModified : undefined;
  const route: PublishedRoute = { pageId, locale, path, sourceRevision, artifactKey, digest: artifactDigest,
    contentType: "text/html; charset=utf-8", contentSecurityPolicy, ...(embeds ? { embeds } : {}), ...(forms?.length ? { forms } : {}),
    ...(title !== undefined ? { title } : {}), ...(description !== undefined ? { description } : {}),
    lastModified: input.lastModified ?? previousContentDate ?? lastModified,
    ...(input.noindex ? { noindex: true } : {}), ...(input.caseSensitive ? { caseSensitive: true } : {}),
    ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}), ...(input.cmsReleaseId ? { cmsReleaseId: input.cmsReleaseId } : {}),
    ...(input.collection ? { collection: input.collection } : {}) };
  return { artifact, route };
}

/** Consume one rendered URL at a time and write a single immutable manifest after all URLs are ready. */
export async function preparePublishedSiteBatch(input: PublishedSiteInput & {
  readonly routes: Iterable<PublishedRouteInput> | AsyncIterable<PublishedRouteInput>;
  readonly replacePages: readonly PublishedPageKey[];
  readonly replaceAll?: boolean;
  readonly activePages?: readonly PublishedPageKey[];
}): Promise<PreparedPublishedSiteBatch> {
  const { bucket, siteId, publicationId, siteName, siteDescription, robotsPolicy, publicBaseUrl } = input;
  if (!SAFE_ID.test(siteId) || !SAFE_ID.test(publicationId) || !input.expectedVersion || input.expectedVersion.length > 200
    || siteName !== undefined && siteName.length > 300 || siteDescription !== undefined && siteDescription.length > 1000
    || robotsPolicy !== undefined && robotsPolicy !== "index" && robotsPolicy !== "noindex") throw new Error("invalid managed publication input");
  const redirects = input.redirects === undefined ? undefined : parseManagedSiteRedirects(input.redirects, MAX_PUBLISHED_SITE_REDIRECTS, { includeCmsPaths: true });
  if (input.redirects !== undefined && !redirects) throw new Error("invalid managed publication redirects");

  const previous = input.currentManifestKey ? await readPublishedManifest(bucket, siteId, input.currentManifestKey) : null;
  const cmsReleases = input.cmsReleases ?? previous?.cmsReleases;
  if (cmsReleases && !validCmsReleases(cmsReleases)) throw new Error("invalid managed publication CMS releases");
  const fontStylesheet = input.fontStylesheet === undefined ? previous?.fontStylesheet : input.fontStylesheet ?? undefined;
  if (fontStylesheet !== undefined && !HASH.test(fontStylesheet)) throw new Error("invalid managed publication font stylesheet");
  const createdAt = new Date().toISOString();
  const artifacts = new Map<string, PreparedPublishedRoute>();
  const previousByPath = new Map(previous?.routes.map((route) => [route.path, route]));
  const knownArtifacts = new Set(previous?.routes.map(({ artifactKey }) => artifactKey));
  const newRoutes: PublishedRoute[] = [];
  for await (const candidate of input.routes) {
    if (artifacts.has(candidate.path)) throw new Error("duplicate published route path");
    const { artifact, route } = await writePublishedRoute(bucket, siteId, candidate, createdAt, knownArtifacts, previousByPath.get(candidate.path));
    artifacts.set(artifact.path, artifact);
    if (route) newRoutes.push(route);
  }

  const replacePages = new Set(input.replacePages.map(pageKey));
  const activePages = input.activePages && new Set(input.activePages.map(pageKey));
  const retained = input.replaceAll ? [] : (previous?.routes ?? []).filter((route) => {
    const key = pageKey(route);
    return !replacePages.has(key) && (!activePages || activePages.has(key));
  });
  if (retained.some(({ path }) => artifacts.has(path))) throw new Error("published route is already owned by another page");
  const routes = [...retained.map(withoutLegacyText), ...newRoutes];
  routes.sort((a, b) => a.path.localeCompare(b.path) || a.locale.localeCompare(b.locale) || a.pageId.localeCompare(b.pageId));
  // ページの一覧は route と同じ規則で引き継ぐ。旧形式の前回の manifest では、呼び出し元が読んだ公開版のページを使う。
  const basePages = input.replaceAll || !previous ? [] : previous.pages ?? input.previousPages;
  const pages = input.pages === undefined || basePages === undefined ? undefined
    : nextPublishedPages(basePages, input.pages, replacePages, activePages);
  const discoveryFiles = publicBaseUrl ? await createDiscoveryFiles(bucket, siteId, routes, {
    publicBaseUrl, siteName: siteName ?? "", siteDescription: siteDescription ?? "", robotsPolicy: robotsPolicy ?? "index", redirects: redirects ?? undefined,
    seo: input.publicPolicy?.seo
  }) : undefined;
  const manifest: PublishedSiteManifest = {
    formatVersion: 1, siteId, publicationId, createdAt, routes, ...(redirects ? { redirects } : {}),
    ...(siteName !== undefined ? { siteName } : {}), ...(siteDescription !== undefined ? { siteDescription } : {}),
    ...(robotsPolicy !== undefined ? { robotsPolicy } : {}), ...(input.publicPolicyVersion !== undefined ? { publicPolicyVersion: input.publicPolicyVersion } : {}),
    ...(input.publicDomainVersion !== undefined ? { publicDomainVersion: input.publicDomainVersion } : {}),
    ...(input.siteStylesVersion !== undefined ? { siteStylesVersion: input.siteStylesVersion } : {}),
    ...(input.publicPolicy !== undefined ? { publicPolicy: input.publicPolicy } : {}),
    ...(publicBaseUrl !== undefined ? { publicBaseUrl } : {}), ...(discoveryFiles ? { discoveryFiles } : {}),
    ...(cmsReleases ? { cmsReleases } : {}), ...(fontStylesheet ? { fontStylesheet } : {}), ...(pages ? { pages } : {})
  };
  const prepared = await writePublishedManifest(bucket, manifest, input.expectedVersion);
  const changedPaths = new Set(previousByPath.keys());
  for (const route of routes) {
    const old = previousByPath.get(route.path);
    if (old && old.digest === route.digest && old.contentSecurityPolicy === route.contentSecurityPolicy
      && old.noindex === route.noindex && JSON.stringify(old.embeds) === JSON.stringify(route.embeds)
      && JSON.stringify(old.forms) === JSON.stringify(route.forms)) changedPaths.delete(route.path);
    else changedPaths.add(route.path);
  }
  const oldRedirects = new Map(previous?.redirects?.map((redirect) => [redirect.fromPath, redirect.toPath]));
  const nextRedirects = new Map(redirects?.map((redirect) => [redirect.fromPath, redirect.toPath]));
  for (const [path, destination] of oldRedirects) if (nextRedirects.get(path) !== destination) changedPaths.add(path);
  for (const [path, destination] of nextRedirects) if (oldRedirects.get(path) !== destination) changedPaths.add(path);
  return { ...prepared, artifacts, routes, changedPaths: [...changedPaths].sort(), redirectedPaths: [...redirectedRoutePaths(routes, redirects ?? undefined)] };
}

export async function preparePublishedSite(input: PublishedSiteInput & PublishedRouteInput & {
  readonly activeRouteKeys?: readonly PublishedPageKey[];
}): Promise<PreparedPublishedSite> {
  const { artifacts, expectedVersion, manifestKey, manifestVersion } = await preparePublishedSiteBatch({
    ...input, routes: [input], replacePages: [input], ...(input.activeRouteKeys ? { activePages: input.activeRouteKeys } : {})
  });
  const { artifactKey, artifactDigest, contentSecurityPolicy } = artifacts.get(input.path)!;
  return { expectedVersion, manifestKey, manifestVersion, artifactKey, artifactDigest, contentSecurityPolicy };
}

function xmlEscape(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]!);
}

function localePathIdentity(locale: string, path: string): string {
  const localePrefix = `/${locale.split("-")[0]!.toLowerCase()}`;
  return path === localePrefix ? "/" : path.startsWith(`${localePrefix}/`) ? path.slice(localePrefix.length) : path;
}

/** 1行の文。リンクの書式を壊す文字（[ ] ( ) \\）と、行頭で見出し・引用・箇条書きになる記号だけをエスケープする。 */
function markdownText(value: string): string {
  const source = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, " ");
  return source.replace(/\s+/gu, " ").trim().replace(/[\\\[\]()]/gu, "\\$&").replace(/^([#>*+-])/u, "\\$1");
}

const DAY_LABELS: Record<string, string> = { Monday: "月", Tuesday: "火", Wednesday: "水", Thursday: "木", Friday: "金", Saturday: "土", Sunday: "日" };
/**
 * llms.txt（https://llmstxt.org）。サイトの要約（`>`）、基本情報（公開設定の事業所と SNS）、ページを言語×種類（固定ページ・CMS のコレクション）ごとの節に並べる。
 * 値は公開設定と各ページの題名・説明だけから作り、本文は読み直さない。
 */
function llmsText(routes: readonly PublishedRoute[], absolute: (route: PublishedRoute) => string,
  input: { readonly siteName: string; readonly siteDescription: string; readonly seo?: ManagedSiteSeoSettings | undefined }): string {
  const lines = [`# ${markdownText(input.siteName || "Site")}`];
  const summary = markdownText(input.siteDescription);
  if (summary) lines.push("", `> ${summary}`);
  const business = input.seo?.localBusiness, sameAs = input.seo?.organization?.sameAs ?? [];
  const facts: string[] = [];
  if (business) {
    const { postalCode, addressRegion, addressLocality, streetAddress } = business.address;
    facts.push(`- 名称: ${markdownText(business.name)}`, `- 所在地: 〒${markdownText(postalCode)} ${markdownText(addressRegion + addressLocality + streetAddress)}`);
    if (business.access) facts.push(`- アクセス: ${markdownText(business.access)}`);
    if (business.openingHours.length) facts.push(`- 営業時間: ${business.openingHours.map(({ days, opens, closes }) =>
      `${days.length === 7 ? "毎日" : days.map((day) => DAY_LABELS[day]).join("・")} ${opens}〜${closes}`).join("、")}`);
    if (business.priceSummary) facts.push(`- 料金: ${markdownText(business.priceSummary)}`);
    if (business.maximumAttendeeCapacity) facts.push(`- 定員: 最大${business.maximumAttendeeCapacity}名`);
    if (business.telephone) facts.push(`- 電話: ${markdownText(business.telephone)}`);
    if (business.hasMap) facts.push(`- 地図: ${business.hasMap}`);
    facts.push(`- ウェブサイト: ${business.url}`);
  } else if (input.seo?.organization && (input.seo.organization.address || input.seo.organization.legalName || input.seo.organization.telephone)) {
    // 事業所の情報が無いサイト（会社など）は、組織の情報から基本情報を作る（#730）。
    const organization = input.seo.organization;
    facts.push(`- 名称: ${markdownText(organization.legalName ?? organization.name)}`);
    if (organization.address) {
      const { postalCode, addressRegion, addressLocality, streetAddress } = organization.address;
      facts.push(`- 所在地: 〒${markdownText(postalCode)} ${markdownText(addressRegion + addressLocality + streetAddress)}`);
    }
    if (organization.telephone) facts.push(`- 電話: ${markdownText(organization.telephone)}`);
    facts.push(`- ウェブサイト: ${organization.url}`);
  }
  if (sameAs.length) facts.push(`- SNS: ${sameAs.join(" ")}`);
  if (facts.length) lines.push("", "## 基本情報", "", ...facts);
  // 言語ごとに、固定ページを先に、CMS のコレクションをその後に並べる。節の順は route の出現順。
  const sections = new Map<string, string[]>();
  const english = (locale: string) => locale.toLowerCase().startsWith("en");
  for (const route of routes) {
    const kind = route.collection ?? (english(route.locale) ? "Pages" : "ページ");
    const heading = `${kind}${english(route.locale) ? " (English)" : ""}`;
    const key = `${route.locale}\u0000${route.collection ? 1 : 0}\u0000${heading}`;
    const line = `- [${markdownText(route.title || route.path)}](${absolute(route)})${route.description ? `: ${markdownText(route.description)}` : ""}`;
    sections.set(key, [...(sections.get(key) ?? []), line]);
  }
  const order = [...sections.keys()].sort((a, b) => {
    const [la, ca] = a.split("\u0000"), [lb, cb] = b.split("\u0000");
    return Number(english(la!)) - Number(english(lb!)) || la!.localeCompare(lb!) || Number(ca) - Number(cb);
  });
  // 見出しはリンクにならないので、改行と制御文字だけを除く。
  const heading = (value: string) => value.replace(/[\u0000-\u001f\u007f\s]+/gu, " ").trim();
  for (const key of order) lines.push("", `## ${heading(key.split("\u0000")[2]!)}`, "", ...sections.get(key)!);
  return lines.join("\n");
}

/** 大文字小文字の正規化で同じ route へ戻る転送は、301 の繰り返しを避けるため route が応答する。 */
function redirectYieldsToRoute(route: PublishedRoute, redirect: ManagedSiteRedirect): boolean {
  return !route.pageId.startsWith("cms_") && !route.caseSensitive && route.path === redirect.fromPath
    && route.path.toLowerCase() === redirect.toPath.toLowerCase();
}

/** 公開 Worker が転送で応答する route のパス。この route は配信されないので、sitemap や重複の検査に含めない。 */
export function redirectedRoutePaths(routes: readonly PublishedRoute[], redirects: readonly ManagedSiteRedirect[] | undefined): Set<string> {
  const byPath = new Map(redirects?.map((redirect) => [redirect.fromPath, redirect]));
  return new Set(routes.flatMap((route) => {
    const redirect = byPath.get(route.path);
    return redirect && !redirectYieldsToRoute(route, redirect) ? [route.path] : [];
  }));
}

async function createDiscoveryFiles(bucket: PublishedSiteObjectStore, siteId: string, servedRoutes: readonly PublishedRoute[], input: {
  readonly publicBaseUrl: string; readonly siteName: string; readonly siteDescription: string; readonly robotsPolicy: "index" | "noindex";
  readonly redirects?: readonly ManagedSiteRedirect[] | undefined;
  /** 公開設定の SEO。事業所（localBusiness）と SNS（organization.sameAs）を llms.txt の基本情報に使う。 */
  readonly seo?: ManagedSiteSeoSettings | undefined;
}): Promise<PublishedDiscoveryFile[]> {
  const redirected = redirectedRoutePaths(servedRoutes, input.redirects);
  const allRoutes = servedRoutes.filter(({ path }) => !redirected.has(path));
  let base: URL;
  try { base = new URL(input.publicBaseUrl); } catch { throw new Error("invalid managed publication public base URL"); }
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) throw new Error("invalid managed publication public base URL");
  const routes = input.robotsPolicy === "noindex" ? [] : allRoutes.filter((route) => !route.noindex);
  const absolute = (route: PublishedRoute) => new URL(route.path.replace(/^\//u, ""), base.href.endsWith("/") ? base : `${base.href}/`).href;
  const groups = new Map<string, PublishedRoute[]>();
  for (const route of routes) {
    const key = localePathIdentity(route.locale, route.path);
    groups.set(key, [...(groups.get(key) ?? []), route]);
  }
  const sitemapEntries = routes.map((route) => {
    const alternatives = groups.get(localePathIdentity(route.locale, route.path)) ?? [];
    const languages = alternatives.length > 1 ? alternatives.map((other) =>
      `<xhtml:link rel="alternate" hreflang="${xmlEscape(other.locale.toLowerCase())}" href="${xmlEscape(absolute(other))}"/>`).join("") : "";
    const lastmod = route.lastModified && Number.isFinite(Date.parse(route.lastModified))
      ? `<lastmod>${xmlEscape(new Date(route.lastModified).toISOString())}</lastmod>` : "";
    return `<url><loc>${xmlEscape(absolute(route))}</loc>${lastmod}${languages}</url>`;
  }).join("");
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${sitemapEntries}</urlset>`;
  const robots = input.robotsPolicy === "noindex" ? "User-agent: *\nAllow: /\n"
    : `User-agent: *\nAllow: /\nSitemap: ${new URL("sitemap.xml", base.href.endsWith("/") ? base : `${base.href}/`).href}\n`;
  const markdown = llmsText(routes, absolute, input);
  const bodies = new Map<string, { body: string; contentType: PublishedDiscoveryFile["contentType"] }>([
    ["/sitemap.xml", { body: sitemap, contentType: "application/xml; charset=utf-8" }],
    ["/robots.txt", { body: robots, contentType: "text/plain; charset=utf-8" }],
    ["/llms.txt", { body: markdown.slice(0, 900_000), contentType: "text/plain; charset=utf-8" }]
  ]);
  const files: PublishedDiscoveryFile[] = [];
  for (const path of DISCOVERY_PATHS) {
    const { body, contentType } = bodies.get(path)!;
    const digest = await sha256Text(body);
    const artifactKey = `managed-sites/${siteId}/artifacts/${digest}.${path.slice(1)}`;
    await putImmutable(bucket, artifactKey, body);
    files.push({ path, artifactKey, digest, contentType });
  }
  return files;
}

type PublicDatabase = Pick<ManagedD1, "prepare"> & {
  prepare(query: string): {
    bind(...values: readonly unknown[]): { first<T>(): Promise<T | null>; all<T>(): Promise<{ readonly success: boolean; readonly results?: readonly T[] }> };
  };
};
type PublicEnv = {
  readonly DB: PublicDatabase;
  readonly CMS_OBJECTS: PublishedSiteReadObjectStore;
  readonly ASSETS?: { fetch(request: Request): Promise<Response> };
  readonly PUBLIC_SITES_ORIGIN?: string;
  readonly PUBLIC_SITES_PREVIEW_ORIGIN?: string;
  readonly PUBLIC_HTML_CACHE?: ManagedPublicHtmlCache;
  /** フォームの通知メール（#731）。Cloudflare Email Service の binding。無ければフォームの送信は 503。 */
  readonly FORM_EMAIL?: { send(message: { readonly to: string; readonly from: string; readonly subject: string; readonly html: string; readonly text: string; readonly replyTo?: string }): Promise<unknown> };
  /** Turnstile の secret（wrangler secret）。値はログ・応答に出さない。 */
  readonly TURNSTILE_SECRET_KEY?: string;
  /** 接続元 IP ごとの送信の回数制限（Workers の Rate Limiting binding。任意）。 */
  readonly FORM_RATE_LIMIT?: { limit(options: { key: string }): Promise<{ success: boolean }> };
};
type HostRow = { readonly site_id: string; readonly path_prefix: string; readonly noindex: number; readonly slug: string };
type PointerRow = { readonly manifest_key: string | null };
type CacheWriteContext = { waitUntil(promise: Promise<unknown>): void };
export type PublishedSiteHost = HostRow & { readonly path: string; readonly missingRootSlash: boolean };

const LOOKUP_TTL_MS = 5_000;
const MAX_LOOKUPS = 256;
const MAX_CACHED_MANIFESTS = 32;
const EDGE_CACHE_SECONDS = 3600;
const NOINDEX_DISCOVERY_ETAGS: Readonly<Record<string, string>> = {
  "/sitemap.xml": '"418dbdd4fc8c089c5e66a57636e085689ab9f24e3a9393b6fa7cf854ccb07bac"',
  "/robots.txt": '"16ceb5ee3e0dc13aa9adf31a3ebbe45a1d965b8c2b9f72eaf84e5911e140ed95"',
  "/llms.txt": '"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"',
};
type Lookup<T> = Map<string, { readonly value: T; readonly expiresAt: number }>;
type PublicationLookups = {
  readonly hosts: Lookup<readonly HostRow[]>;
  readonly pointers: Lookup<string | null>;
  readonly manifests: Map<string, PublishedSiteManifest>;
};
const lookupsByDatabase = new WeakMap<PublicDatabase, PublicationLookups>();

function publicationLookups(db: PublicDatabase): PublicationLookups {
  let lookups = lookupsByDatabase.get(db);
  if (!lookups) {
    lookups = { hosts: new Map(), pointers: new Map(), manifests: new Map() };
    lookupsByDatabase.set(db, lookups);
  }
  return lookups;
}

function cachedLookup<T>(entries: Lookup<T>, key: string): T | undefined {
  const entry = entries.get(key);
  if (entry && entry.expiresAt > Date.now()) return entry.value;
  entries.delete(key);
}

function rememberLookup<T>(entries: Lookup<T>, key: string, value: T, startedAt: number): void {
  entries.delete(key);
  if (entries.size >= MAX_LOOKUPS) {
    const oldest = entries.keys().next();
    if (!oldest.done) entries.delete(oldest.value);
  }
  entries.set(key, { value, expiresAt: startedAt + LOOKUP_TTL_MS });
}

async function publicHosts(db: PublicDatabase, entries: Lookup<readonly HostRow[]>, hostname: string, refresh = false): Promise<readonly HostRow[]> {
  const cached = refresh ? undefined : cachedLookup(entries, hostname);
  if (cached !== undefined) return cached;
  const startedAt = Date.now();
  const result = await db.prepare(`SELECT host.site_id, host.path_prefix, host.noindex, site.slug FROM managed_site_hosts AS host
    JOIN managed_sites AS site ON site.site_id = host.site_id
    WHERE host.hostname = ?1 AND host.enabled = 1 ORDER BY length(host.path_prefix) DESC LIMIT 100`).bind(hostname).all<HostRow>();
  if (!result.success) throw new Error("managed site host query failed");
  const hosts = result.results ?? [];
  rememberLookup(entries, hostname, hosts, startedAt);
  return hosts;
}

/** Resolve a registered host through the same short-lived lookup cache as public delivery. */
export async function resolvePublishedSiteHost(request: Request, db: PublicDatabase, refresh = false): Promise<PublishedSiteHost | null> {
  const url = new URL(request.url), hostname = url.hostname.toLowerCase();
  if (!hostname || hostname.length > 253 || /[^a-z0-9.-]/u.test(hostname)) return null;
  const hosts = await publicHosts(db, publicationLookups(db).hosts, hostname, refresh);
  for (const host of hosts) {
    const resolved = resolveSitePath(url.pathname, host.path_prefix);
    if (resolved) return { ...host, ...resolved };
  }
  return null;
}

async function publishedPointer(db: PublicDatabase, entries: Lookup<string | null>, siteId: string, refresh = false): Promise<string | null> {
  const cached = refresh ? undefined : cachedLookup(entries, siteId);
  if (cached !== undefined) return cached;
  const startedAt = Date.now();
  const row = await db.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?1 LIMIT 1")
    .bind(siteId).first<PointerRow>();
  if (row?.manifest_key) rememberLookup(entries, siteId, row.manifest_key, startedAt);
  else entries.delete(siteId);
  return row?.manifest_key ?? null;
}

async function publishedManifest(env: PublicEnv, entries: PublicationLookups, siteId: string, key: string): Promise<PublishedSiteManifest | null> {
  const cached = entries.manifests.get(key);
  if (cached) return cached;
  const object = await env.CMS_OBJECTS.get(key);
  if (!object) return null;
  const raw = await object.json<unknown>();
  const manifest = parsePublishedSiteManifest(raw, siteId);
  if (!manifest) return null;
  if (entries.manifests.size >= MAX_CACHED_MANIFESTS) {
    const oldest = entries.manifests.keys().next();
    if (!oldest.done) entries.manifests.delete(oldest.value);
  }
  entries.manifests.set(key, manifest);
  return manifest;
}

function noindexHeader(enabled: boolean): Headers {
  const headers = new Headers({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin" });
  if (enabled) headers.set("X-Robots-Tag", "noindex, nofollow");
  return headers;
}

function notFound(noindex: boolean): Response {
  const headers = noindexHeader(noindex);
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  return new Response("<!doctype html><html lang=\"ja\"><meta charset=\"utf-8\"><meta name=\"robots\" content=\"noindex, nofollow\"><title>ページが見つかりません</title><main><h1>ページが見つかりません</h1><p>お探しのページは移動したか、公開を終了しました。</p></main></html>", { status: 404, headers });
}

function xmlHeader(noindex: boolean): Headers {
  const headers = noindexHeader(noindex);
  headers.set("Content-Type", "application/xml; charset=utf-8");
  headers.set("Cache-Control", "no-cache");
  return headers;
}

function unavailable(noindex: boolean): Response {
  const headers = noindexHeader(noindex);
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", "text/plain; charset=utf-8");
  return new Response("Published page unavailable", { status: 503, headers });
}

function isConfiguredPreview(url: URL, env: PublicEnv): boolean {
  if (!env.PUBLIC_SITES_PREVIEW_ORIGIN) return false;
  try { return new URL(env.PUBLIC_SITES_PREVIEW_ORIGIN).origin === url.origin; }
  catch { return false; }
}

function resolveSitePath(pathname: string, prefix: string): { readonly path: string; readonly missingRootSlash: boolean } | null {
  if (prefix === "" || prefix === "/") return { path: pathname || "/", missingRootSlash: false };
  if (pathname === prefix) return { path: "/", missingRootSlash: true };
  if (!pathname.startsWith(`${prefix}/`)) return null;
  return { path: pathname.slice(prefix.length) || "/", missingRootSlash: false };
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header || header.length > 2048) return false;
  return header.split(",").some((candidate) => candidate.trim() === "*" || candidate.trim() === etag || candidate.trim() === `W/${etag}`);
}

function matchPublishedPage(manifest: PublishedSiteManifest, path: string) {
  const exact = manifest.routes.find((candidate) => candidate.path === path);
  const route = exact ?? manifest.routes.find((candidate) => path.endsWith("/") && candidate.path === path.slice(0, -1));
  if (!route) return null;
  return { route, robotsPolicy: manifest.robotsPolicy, publicationId: manifest.publicationId, trailingSlash: !exact };
}

async function htmlCache(env: PublicEnv): Promise<ManagedPublicHtmlCache | undefined> {
  if (env.PUBLIC_HTML_CACHE) return env.PUBLIC_HTML_CACHE;
  try {
    return await globalThis.caches?.open("niho-public-html-v1");
  } catch { return undefined; }
}

async function publishedHtml(request: Request, url: URL, env: PublicEnv, siteId: string, publicationId: string, route: PublishedRoute,
  noindex: boolean, context?: CacheWriteContext): Promise<Response> {
  const etag = `"${route.digest}"`;
  const headers = noindexHeader(noindex);
  headers.set("Content-Type", route.contentType);
  headers.set("Content-Security-Policy", route.contentSecurityPolicy);
  headers.set("Cache-Control", "no-cache");
  headers.set("ETag", etag);
  const notModified = etagMatches(request.headers.get("If-None-Match"), etag);
  const status = notModified ? 304 : 200;
  const sendBody = !notModified && request.method !== "HEAD";
  const cache = await htmlCache(env);
  const key = new Request(`${url.origin}/_niho-cache/publication/${siteId}/${publicationId}/${route.digest}`);
  if (cache) {
    try {
      const cached = await cache.match(key);
      if (cached?.status === 200 && cached.headers.get("ETag") === etag && cached.body) {
        if (!sendBody) void cached.body.cancel().catch(() => undefined);
        return new Response(sendBody ? cached.body : null, { status, headers });
      }
    } catch { /* Cache API is an optional optimization. */ }
  }
  const object = await env.CMS_OBJECTS.get(route.artifactKey);
  if (!object) return unavailable(noindex);
  const html = await object.text();
  if (cache) {
    const stored = new Response(html, { headers: { "Cache-Control": `public, max-age=${EDGE_CACHE_SECONDS}`, "ETag": etag } });
    const write = Promise.resolve().then(() => cache.put(key, stored)).catch(() => undefined);
    if (context) context.waitUntil(write);
    else await write;
  }
  return new Response(sendBody ? html : null, { status, headers });
}

function redirectSlash(url: URL, pathname: string, noindex: boolean): Response {
  const target = new URL(url.href);
  target.pathname = pathname;
  const headers = noindexHeader(noindex);
  headers.set("Cache-Control", "no-store");
  headers.set("Location", target.href);
  return new Response(null, { status: 301, headers });
}

async function publishedDiscovery(request: Request, env: PublicEnv, path: string, manifest: PublishedSiteManifest,
  noindex: boolean): Promise<Response | null> {
  if (path === RETIRED_DISCOVERY_PATH) return notFound(noindex);
  if (!(DISCOVERY_PATHS as readonly string[]).includes(path)) return null;
  const responseNoindex = noindex || manifest.robotsPolicy === "noindex";
  const file = manifest.discoveryFiles?.find((candidate) => candidate.path === path);
  if (!file) return notFound(noindex);
  const headers = path === "/sitemap.xml" ? xmlHeader(responseNoindex) : noindexHeader(responseNoindex);
  if (path !== "/sitemap.xml") headers.set("Content-Type", "text/plain; charset=utf-8");
  headers.set("Cache-Control", "no-cache");
  if (responseNoindex) {
    const body = path === "/sitemap.xml"
      ? `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"></urlset>`
      : path === "/robots.txt" ? "User-agent: *\nAllow: /\n" : "";
    const etag = NOINDEX_DISCOVERY_ETAGS[path]!;
    headers.set("ETag", etag);
    const notModified = etagMatches(request.headers.get("If-None-Match"), etag);
    return new Response(request.method === "HEAD" || notModified ? null : body, { status: notModified ? 304 : 200, headers });
  }
  const etag = `"${file.digest}"`;
  headers.set("ETag", etag);
  const notModified = etagMatches(request.headers.get("If-None-Match"), etag);
  if (notModified) return new Response(null, { status: 304, headers });
  if (request.method === "HEAD") return new Response(null, { status: 200, headers });
  const artifact = await env.CMS_OBJECTS.get(file.artifactKey);
  if (!artifact) return unavailable(noindex);
  const body = await artifact.text();
  return new Response(body, { status: 200, headers });
}

/** 中身の hash を path に持つ書体 CSS。公開物として保存済みのものだけを長く cache させて返す。 */
async function publishedFontStylesheet(request: Request, env: PublicEnv, siteId: string, digest: string): Promise<Response> {
  const headers = noindexHeader(true);
  headers.set("Content-Type", "text/css; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("ETag", `"${digest}"`);
  if (etagMatches(request.headers.get("If-None-Match"), `"${digest}"`)) return new Response(null, { status: 304, headers });
  try {
    const artifact = await env.CMS_OBJECTS.get(managedFontStylesheetKey(siteId, digest));
    if (!artifact) return notFound(true);
    return new Response(request.method === "HEAD" ? null : await artifact.text(), { status: 200, headers });
  } catch { return unavailable(true); }
}

/**
 * 公開中の書体 CSS（版なし）。manifest が指すサイト共通の CSS の後ろに、作ったサブセットの面を足す（後に書いた面が優先され、
 * サブセットに無い字だけを分割版から読む）。HTML を公開し直さずに中身を差し替えられるよう、短く cache させて ETag で確かめる。
 * 本文の後で読むので、取り直しは最初の描画を止めない。サブセットの行を読めなければ分割版だけを返す。
 */
async function currentFontStylesheet(request: Request, env: PublicEnv, siteId: string, digest: string | undefined): Promise<Response> {
  let faces: ManagedFontSubsetFace[] = [];
  try {
    const rows = await env.DB.prepare("SELECT family, digest, css FROM managed_font_subsets WHERE site_id = ?1 ORDER BY family")
      .bind(siteId).all<{ family: string; digest: string; css: string }>();
    faces = rows.success ? (rows.results ?? []).filter(validManagedFontSubsetFace) : [];
  } catch { faces = []; }
  if (!digest && !faces.length) return notFound(true);
  // ETag は足す面の CSS 全体の hash も含める（WOFF2 が同じでも descriptor が変われば変える）。
  const overlay = faces.map((face) => face.css).join("\n");
  const etag = faces.length ? `"${digest ?? "none"}.${(await sha256Text(overlay)).slice(0, 32)}"` : `"${digest}"`;
  const headers = noindexHeader(true);
  headers.set("Content-Type", "text/css; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=600, stale-while-revalidate=86400");
  headers.set("ETag", etag);
  if (etagMatches(request.headers.get("If-None-Match"), etag)) return new Response(null, { status: 304, headers });
  try {
    const artifact = digest ? await env.CMS_OBJECTS.get(managedFontStylesheetKey(siteId, digest)) : null;
    if (digest && !artifact) return unavailable(true);
    const css = [artifact ? await artifact.text() : "", ...faces.map((face) => face.css)].filter(Boolean).join("\n");
    return new Response(request.method === "HEAD" ? null : css, { status: 200, headers });
  } catch { return unavailable(true); }
}

/** 作ったサブセットの WOFF2。中身の hash を名前に持つので長く cache させる。 */
async function publishedFontSubset(request: Request, env: PublicEnv, siteId: string, digest: string): Promise<Response> {
  const headers = noindexHeader(true);
  headers.set("Content-Type", "font/woff2");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("ETag", `"${digest}"`);
  if (etagMatches(request.headers.get("If-None-Match"), `"${digest}"`)) return new Response(null, { status: 304, headers });
  try {
    const artifact = await env.CMS_OBJECTS.get(managedFontSubsetKey(siteId, digest));
    if (!artifact) return notFound(true);
    return new Response(request.method === "HEAD" ? null : await artifact.arrayBuffer(), { status: 200, headers });
  } catch { return unavailable(true); }
}

/** 応答する転送。転送が無い、または転送先が大文字小文字の正規化で同じ route に戻るなら null。 */
function servedRedirect(manifest: PublishedSiteManifest, path: string): ManagedSiteRedirect | null {
  const redirect = manifest.redirects?.find((candidate) => candidate.fromPath === path);
  return redirect && !manifest.routes.some((route) => redirectYieldsToRoute(route, redirect)) ? redirect : null;
}

/** 大文字小文字だけが違う、CMS 以外の公開 route。 */
function caseVariantRoute(manifest: PublishedSiteManifest, path: string): PublishedRoute | undefined {
  return manifest.routes.find((candidate) => !candidate.pageId.startsWith("cms_") && !candidate.caseSensitive
    && candidate.path.toLowerCase() === path.toLowerCase() && candidate.path !== path);
}

function movedPermanently(url: URL, host: HostRow, toPath: string, noindex: boolean): Response {
  const prefix = host.path_prefix === "/" ? "" : host.path_prefix.replace(/\/+$/u, "");
  const target = new URL(url.href);
  target.pathname = `${prefix}${toPath}`;
  const headers = noindexHeader(noindex);
  headers.set("Cache-Control", "public, max-age=300");
  headers.set("Location", target.href);
  return new Response(null, { status: 301, headers });
}

function publishedRedirect(url: URL, host: HostRow, manifest: PublishedSiteManifest, path: string, noindex: boolean): Response | null {
  const redirect = servedRedirect(manifest, path);
  return redirect ? movedPermanently(url, host, redirect.toPath, noindex) : null;
}

function publishedCaseRedirect(url: URL, host: HostRow, manifest: PublishedSiteManifest, path: string, noindex: boolean): Response | null {
  const route = caseVariantRoute(manifest, path);
  return route ? movedPermanently(url, host, route.path, noindex) : null;
}

/**
 * 移行前のサイトの `.html` 付きの URL（`/index.html`・`/about.html`・`/en/index.html`）を、拡張子の無い正規の URL へ1回で転送する。
 * 拡張子を外したパスの転送・公開 route・大文字小文字だけが違う route の順に探し、どれも無ければ null（404）。
 */
function publishedHtmlExtensionRedirect(url: URL, host: HostRow, manifest: PublishedSiteManifest, path: string, noindex: boolean): Response | null {
  const match = /^(.*?)(?:\/index)?\.html$/iu.exec(path);
  if (!match) return null;
  const canonical = match[1] || "/";
  const toPath = servedRedirect(manifest, canonical)?.toPath
    ?? manifest.routes.find((route) => route.path === canonical)?.path
    ?? caseVariantRoute(manifest, canonical)?.path;
  return toPath ? movedPermanently(url, host, toPath, noindex) : null;
}

/** サイトの接頭辞の下の、フォームの送信先（#731）。 */
export const PUBLIC_FORM_SUBMIT_PATH = "/_niho/forms/submit";
const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
/** フォームの通知の送信元。Studio の招待と同じ送信用ドメイン。 */
export const MANAGED_FORM_MAIL_FROM = "no-reply@studio-mail.niho.life";

/**
 * フォームの送信を受け、公開版のフォームの一覧だけで検査し、通知先へメールで送る（#731）。
 * 送信内容は D1・R2・ログに残さない。メールを送れなければ 503 を返し、成功とは扱わない。
 */
async function publishedFormSubmit(request: Request, env: PublicEnv, url: URL, host: HostRow, lookups: PublicationLookups): Promise<Response> {
  const respond = (status: number, body: Record<string, unknown>) => {
    const headers = noindexHeader(true);
    headers.set("Cache-Control", "no-store");
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(JSON.stringify(body), { status, headers });
  };
  if (request.method !== "POST") return respond(405, { error: "method_not_allowed" });
  if (request.headers.get("Origin") !== url.origin) return respond(403, { error: "forbidden" });
  if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) return respond(415, { error: "unsupported_media_type" });
  if (!env.FORM_EMAIL || !env.TURNSTILE_SECRET_KEY) return respond(503, { error: "forms_not_configured" });
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declared) && declared > MANAGED_FORM_MAX_BODY) return respond(413, { error: "too_large" });
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MANAGED_FORM_MAX_BODY) return respond(413, { error: "too_large" });
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw) as Record<string, unknown>; } catch { return respond(400, { error: "invalid_request" }); }
  // path はページの location.pathname。共有の公開 origin のトップのように、末尾の `/` は1つだけ許す。
  if (!isRecord(body) || !exactKeys(body, ["fields", "formId", "path", "turnstileToken"]) || typeof body.path !== "string" || body.path.length > 2048
    || !SAFE_PATH.test(body.path.length > 1 ? body.path.replace(/\/$/u, "") : body.path) || typeof body.formId !== "string" || typeof body.turnstileToken !== "string"
    || !body.turnstileToken || body.turnstileToken.length > 2048) return respond(400, { error: "invalid_request" });
  const page = resolveSitePath(body.path, host.path_prefix);
  if (!page) return respond(400, { error: "invalid_request" });
  const pointer = await publishedPointer(env.DB, lookups.pointers, host.site_id);
  const manifest = pointer ? await publishedManifest(env, lookups, host.site_id, pointer) : null;
  const route = manifest ? matchPublishedPage(manifest, page.path)?.route : undefined;
  const form = route?.forms?.find(({ id }) => id === body.formId);
  if (!manifest || !form) return respond(404, { error: "form_not_found" });
  const remoteIp = request.headers.get("CF-Connecting-IP") ?? "";
  if (env.FORM_RATE_LIMIT && !(await env.FORM_RATE_LIMIT.limit({ key: `${host.site_id}:${remoteIp}` })).success) return respond(429, { error: "rate_limited" });
  const submission = parseManagedFormSubmission(body.fields, form);
  if (!submission.ok) return respond(400, { error: "invalid_fields", fields: submission.errors });
  let verified = false;
  try {
    const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: body.turnstileToken, ...(remoteIp ? { remoteip: remoteIp } : {}) });
    const result = await fetch(TURNSTILE_VERIFY_URL, { method: "POST", body: form, signal: AbortSignal.timeout(10_000) });
    const outcome = await result.json() as { success?: unknown; hostname?: unknown; action?: unknown };
    verified = result.ok && outcome.success === true && outcome.hostname === url.hostname && outcome.action === "form";
  } catch { return respond(503, { error: "turnstile_unavailable" }); }
  if (!verified) return respond(403, { error: "turnstile_failed" });
  const recipients = manifest.publicPolicy?.forms?.notifyEmails ?? [];
  if (!recipients.length) return respond(503, { error: "forms_not_configured" });
  const mail = managedFormNotification({ siteName: manifest.siteName ?? "", form, pageUrl: `${url.origin}${body.path}`, receivedAt: new Date(), entries: submission.entries });
  try {
    for (const to of recipients) await env.FORM_EMAIL.send({ to, from: MANAGED_FORM_MAIL_FROM, ...mail, ...(submission.replyTo ? { replyTo: submission.replyTo } : {}) });
  } catch {
    // 送信内容・宛先・送信 API の詳細は出さない。件数を数えるための印だけを残す。
    console.error("Managed form delivery failed", host.site_id, form.id);
    return respond(503, { error: "delivery_failed" });
  }
  return respond(200, { ok: true, ...(form.completionPath ? { completionPath: form.completionPath } : {}) });
}

export async function publishedSiteRequest(request: Request, env: PublicEnv, context?: CacheWriteContext,
  resolvedHost?: PublishedSiteHost): Promise<Response> {
  const url = new URL(request.url);
  const configuredPreview = isConfiguredPreview(url, env);
  const bypassCache = request.headers.get("Cache-Control")?.toLowerCase().split(",").some((value) => value.trim() === "no-cache") ?? false;
  if (/^\/_niho\/(?:niho-embeds|presentation|forms)-[a-f0-9]{12}\.js$/u.test(url.pathname)) {
    if (!env.ASSETS || url.search || request.method !== "GET" && request.method !== "HEAD") return notFound(true);
    try {
      const asset = await env.ASSETS.fetch(request);
      if (asset.status === 404) return notFound(true);
      if (!asset.ok) return unavailable(true);
      const headers = noindexHeader(true);
      headers.set("Content-Type", asset.headers.get("Content-Type") ?? "text/javascript; charset=utf-8");
      headers.set("Cache-Control", "public, max-age=31536000, immutable");
      return new Response(request.method === "HEAD" ? null : asset.body, { status: asset.status, headers });
    } catch { return unavailable(true); }
  }
  if (env.PUBLIC_SITES_ORIGIN && url.origin === env.PUBLIC_SITES_ORIGIN) {
    const asset = await servePublicStudioAsset(request, url, env);
    if (asset) return asset;
  }
  const lookups = publicationLookups(env.DB);
  let hosts: readonly HostRow[] = [];
  let selected: { readonly host: HostRow; readonly path: string; readonly missingRootSlash: boolean } | null = resolvedHost
    ? { host: resolvedHost, path: resolvedHost.path, missingRootSlash: resolvedHost.missingRootSlash } : null;
  if (!selected) {
    const hostname = url.hostname.toLowerCase();
    if (!hostname || hostname.length > 253 || /[^a-z0-9.-]/u.test(hostname)) return notFound(configuredPreview);
    try {
      hosts = await publicHosts(env.DB, lookups.hosts, hostname, bypassCache);
    } catch (error) {
      if (configuredPreview) return unavailable(true);
      throw error;
    }
    for (const host of hosts) {
      const resolved = resolveSitePath(url.pathname, host.path_prefix);
      if (resolved) { selected = { host, ...resolved }; break; }
    }
  }
  let noindex = configuredPreview || selected?.host.noindex === 1 || hosts.length > 0 && hosts.every((host) => host.noindex === 1);
  if (!selected) return notFound(noindex);
  if (selected.path === PUBLIC_FORM_SUBMIT_PATH) return publishedFormSubmit(request, env, url, selected.host, lookups);
  if (request.method !== "GET" && request.method !== "HEAD") return notFound(noindex);
  const { host, path, missingRootSlash } = selected;
  const fontStylesheet = MANAGED_FONT_STYLESHEET_PATH.exec(path);
  if (fontStylesheet) return publishedFontStylesheet(request, env, host.site_id, fontStylesheet[1]!);
  const fontSubset = MANAGED_FONT_SUBSET_PATH.exec(path);
  if (fontSubset) return publishedFontSubset(request, env, host.site_id, fontSubset[1]!);
  try {
    const cachedPointer = bypassCache ? undefined : cachedLookup(lookups.pointers, host.site_id);
    let pointer = await publishedPointer(env.DB, lookups.pointers, host.site_id, bypassCache);
    if (!pointer) return notFound(noindex);
    let manifest = await publishedManifest(env, lookups, host.site_id, pointer);
    if (!manifest) return unavailable(noindex);
    const discovery = await publishedDiscovery(request, env, path, manifest, noindex);
    if (discovery) return discovery;
    if (path === MANAGED_CURRENT_FONT_STYLESHEET_PATH) return currentFontStylesheet(request, env, host.site_id, manifest.fontStylesheet);
    let page = matchPublishedPage(manifest, path);
    if (!page && cachedPointer && !bypassCache) {
      const latest = await publishedPointer(env.DB, lookups.pointers, host.site_id, true);
      if (latest && latest !== pointer) {
        pointer = latest;
        manifest = await publishedManifest(env, lookups, host.site_id, pointer) ?? manifest;
        page = matchPublishedPage(manifest, path);
      }
    }
    const pageNoindex = page
      ? configuredPreview || host.noindex === 1 || page.route.noindex === true || page.robotsPolicy === "noindex"
      : noindex;
    const redirect = publishedRedirect(url, host, manifest, path, pageNoindex);
    if (redirect) return redirect;
    if (!page) return publishedCaseRedirect(url, host, manifest, path, noindex)
      ?? publishedHtmlExtensionRedirect(url, host, manifest, path, noindex)
      ?? notFound(noindex);
    const { route, publicationId, trailingSlash } = page;
    noindex = pageNoindex;
    if (missingRootSlash) return redirectSlash(url, `${url.pathname}/`, noindex);
    if (trailingSlash) return redirectSlash(url, url.pathname.slice(0, -1), noindex);
    const embedRefs = url.searchParams.getAll("_niho_embed");
    if (embedRefs.length) {
      const requestedRef = embedRefs[0];
      if (embedRefs.length !== 1 || url.searchParams.size !== 1 || request.method !== "GET"
        || !requestedRef || !MANAGED_EMBED_REF.test(requestedRef)) return notFound(noindex);
      const embed = route.embeds?.find(({ refId }) => refId === requestedRef);
      if (!embed) return notFound(noindex);
      const headers = noindexHeader(noindex);
      headers.set("Cache-Control", "no-store");
      headers.set("Content-Type", "application/json; charset=utf-8");
      return new Response(JSON.stringify({ src: embed.src }), { status: 200, headers });
    }
    return await publishedHtml(request, url, env, host.site_id, publicationId, route, noindex, context);
  } catch (error) {
    if (noindex) return unavailable(true);
    throw error;
  }
}

export default {
  async fetch(request: Request, env: PublicEnv, context: CacheWriteContext): Promise<Response> {
    try { return await publishedSiteRequest(request, env, context); }
    catch (error) {
      console.error("Published site request failed", error instanceof Error ? error.name : "UnknownError");
      const noindex = isConfiguredPreview(new URL(request.url), env);
      const headers = noindexHeader(noindex);
      headers.set("Cache-Control", "no-store");
      headers.set("Content-Type", "text/plain; charset=utf-8");
      return new Response("Service Unavailable", { status: 503, headers });
    }
  }
};
