import { parseManagedFormSchemas, type ManagedFormSchema } from "./managed-forms.js";
import { MANAGED_EMBED_REF, parseManagedPublicPolicy, type ManagedPublicPolicy } from "./managed-embed-contract.js";
import { MAX_MANAGED_SITE_REDIRECTS, parseManagedSiteRedirects, type ManagedSiteRedirect } from "../src/managed-site-redirects.js";

export const MAX_PUBLISHED_SITE_REDIRECTS = 25_000 + MAX_MANAGED_SITE_REDIRECTS;

export type PublishedSiteReadObjectStore = {
  get(key: string): Promise<{ json<T>(): Promise<T>; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> } | null>;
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
  /** この route の HTML が順番どおりに読む owner 登録 module。 */
  readonly scripts?: readonly PublishedRouteScript[];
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
  /** 描画が読んだ入力の記録。Studio だけが読み、次の公開で入力が同じ route を描かない。公開 Worker は読まない。 */
  readonly inputs?: PublishedRouteInputs;
  /** CMS 詳細の route のコレクション名。llms.txt でページを種類ごとに分ける。 */
  readonly collection?: string;
};

/** 描画が読んだ入力の名前（名前の順）と、名前ごとの digest を並べた hash。 */
export type PublishedRouteInputs = { readonly digest: string; readonly names: readonly string[] };

/**
 * 公開中のページ1つ（公開範囲が public で、この公開の版に入っているもの）。route を持たない項目0件の詳細テンプレートも含む。
 * `path` はページ自身の公開パス。詳細テンプレートは項目の URL の親パス（route の `sourcePath` と同じ値）。
 */
export type PublishedPage = {
  readonly pageId: string;
  readonly locale: string;
  readonly revision: number;
  readonly path: string;
  /** 編集一覧・パンくずに使う短いページ名。旧 manifest では無い。 */
  readonly title?: string;
  readonly cmsReleaseId?: string;
};

export type PublishedRouteEmbed = { readonly refId: string; readonly src: string };
export type PublishedRouteScript = { readonly sha256: string };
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
  /** 公開した転送一覧（`managed_sites.redirect_version`）の版。違えば、転送一覧に未公開の変更がある。 */
  readonly redirectVersion?: string;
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

export const HASH = /^[0-9a-f]{64}$/u;
export const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/u;
export const SAFE_LOCALE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u;
export const SAFE_PATH = /^\/(?:[A-Za-z0-9._~!$&'()*+,;=:@%+-]+(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%+-]+)*)?$/u;
export const DISCOVERY_PATHS = ["/sitemap.xml", "/robots.txt", "/llms.txt"] as const;
export const RETIRED_DISCOVERY_PATH = "/llms-full.txt";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort(), expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

export function parsePublishedEmbeds(value: unknown): readonly PublishedRouteEmbed[] | null {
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
  "publicPolicyVersion", "publicDomainVersion", "siteStylesVersion", "redirectVersion", "publicBaseUrl", "publicPolicy", "discoveryFiles", "cmsReleases", "fontStylesheet", "pages"] as const;
const PAGE_KEYS = ["pageId", "locale", "revision", "path", "title", "cmsReleaseId"] as const;
const ROUTE_KEYS = ["pageId", "locale", "path", "sourceRevision", "artifactKey", "digest", "contentType", "contentSecurityPolicy", "embeds", "forms", "title",
  "description", "text", "textArtifactKey", "textDigest", "lastModified", "noindex", "caseSensitive", "sourcePath", "cmsReleaseId", "collection", "scripts"] as const;
const DISCOVERY_FILE_KEYS = ["path", "artifactKey", "digest", "contentType"] as const;
const MAX_ROUTE_INPUT_NAMES = 2000;
/** 後の版が足した項目は読み飛ばし、この版が知っている項目だけを残す。切り戻した公開 Worker も新しい形式の manifest を配信できる。 */
function knownKeys(value: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]));
}

/**
 * 公開 manifest を読む。知らない項目は無視し、知っている項目は形を厳密に確かめる。
 * 公開中のページの一覧（`pages`）は Studio だけが `pages: "strict"` で読む。公開 Worker は使わないので読まずに捨て、一覧の崩れで配信を止めない。
 * route の入力の記録（`inputs`）も Studio だけが読む。形が崩れた記録は無いものとして読み、その route を描き直す。
 */
export function parsePublishedSiteManifest(value: unknown, siteId: string,
  options: { readonly pages?: "strict" | "ignore"; readonly inputs?: boolean } = {}): PublishedSiteManifest | null {
  if (!SAFE_ID.test(siteId) || !isRecord(value)
    || value.formatVersion !== 1 || value.siteId !== siteId || typeof value.publicationId !== "string" || !SAFE_ID.test(value.publicationId)
    || typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt)) || !Array.isArray(value.routes)
    || Object.hasOwn(value, "siteName") && (typeof value.siteName !== "string" || value.siteName.length > 300)
    || Object.hasOwn(value, "siteDescription") && (typeof value.siteDescription !== "string" || value.siteDescription.length > 1000)
    || Object.hasOwn(value, "publicPolicyVersion") && (typeof value.publicPolicyVersion !== "string" || !value.publicPolicyVersion || value.publicPolicyVersion.length > 200 || /[\u0000-\u001f\u007f]/u.test(value.publicPolicyVersion))
    || Object.hasOwn(value, "publicDomainVersion") && (typeof value.publicDomainVersion !== "string" || !value.publicDomainVersion || value.publicDomainVersion.length > 200 || /[\u0000-\u001f\u007f]/u.test(value.publicDomainVersion))
    || Object.hasOwn(value, "siteStylesVersion") && (typeof value.siteStylesVersion !== "string" || !value.siteStylesVersion || value.siteStylesVersion.length > 200 || /[\u0000-\u001f\u007f]/u.test(value.siteStylesVersion))
    || Object.hasOwn(value, "redirectVersion") && (typeof value.redirectVersion !== "string" || !value.redirectVersion || value.redirectVersion.length > 200 || /[\u0000-\u001f\u007f]/u.test(value.redirectVersion))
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
    let scripts: PublishedRouteScript[] | undefined;
    if (Object.hasOwn(candidate, "scripts")) {
      if (!Array.isArray(candidate.scripts) || candidate.scripts.length > 16) return null;
      scripts = [];
      const seen = new Set<string>();
      for (const value of candidate.scripts) {
        if (!isRecord(value) || typeof value.sha256 !== "string" || !HASH.test(value.sha256) || seen.has(value.sha256)) return null;
        seen.add(value.sha256); scripts.push({ sha256: value.sha256 });
      }
    }
    if (seenPaths.has(candidate.path)) return null;
    seenPaths.add(candidate.path);
    const inputs = options.inputs ? parseRouteInputs(candidate.inputs) : undefined;
    routes.push({ ...knownKeys(candidate, ROUTE_KEYS), ...(embeds ? { embeds } : {}), ...(forms ? { forms } : {}),
      ...(scripts?.length ? { scripts } : {}), ...(inputs ? { inputs } : {}) });
  }
  const { pages: _unreadPages, ...known } = knownKeys(value, MANIFEST_KEYS);
  return { ...known, routes, ...(redirects ? { redirects } : {}), ...(publicPolicy ? { publicPolicy } : {}), ...(pages ? { pages } : {}),
    ...(Array.isArray(value.discoveryFiles) ? { discoveryFiles: value.discoveryFiles.map((file) => knownKeys(file as Record<string, unknown>, DISCOVERY_FILE_KEYS)) } : {})
  } as unknown as PublishedSiteManifest;
}

export function parseRouteInputs(value: unknown): PublishedRouteInputs | undefined {
  if (!isRecord(value) || typeof value.digest !== "string" || !HASH.test(value.digest) || !Array.isArray(value.names)
    || value.names.length > MAX_ROUTE_INPUT_NAMES
    || value.names.some((name) => typeof name !== "string" || !name || name.length > 2048)) return undefined;
  return { digest: value.digest, names: value.names as string[] };
}

/** 公開中のページの一覧。公開 Worker は使わないが、形は他の項目と同じく確かめる。 */
export function parsePublishedPages(value: unknown): PublishedPage[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>(), pages: PublishedPage[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate) || typeof candidate.pageId !== "string" || !SAFE_ID.test(candidate.pageId)
      || typeof candidate.locale !== "string" || !SAFE_LOCALE.test(candidate.locale)
      || !Number.isSafeInteger(candidate.revision) || Number(candidate.revision) < 1
      || typeof candidate.path !== "string" || !SAFE_PATH.test(candidate.path) || candidate.path !== "/" && candidate.path.endsWith("/")
      || Object.hasOwn(candidate, "title") && (typeof candidate.title !== "string" || candidate.title.length > 300 || /[\u0000-\u001f\u007f]/u.test(candidate.title))
      || Object.hasOwn(candidate, "cmsReleaseId") && (typeof candidate.cmsReleaseId !== "string" || !SAFE_ID.test(candidate.cmsReleaseId))) return null;
    const key = candidate.pageId + "\u0000" + candidate.locale;
    if (seen.has(key)) return null;
    seen.add(key);
    pages.push(knownKeys(candidate, PAGE_KEYS) as PublishedPage);
  }
  return pages;
}

export function validCmsReleases(value: unknown): boolean {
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

/** Studio が読む。公開中のページの一覧が崩れていたら、旧形式として扱わずに公開を止める。 */
export async function readPublishedManifest(bucket: PublishedSiteReadObjectStore, siteId: string, key: string): Promise<PublishedSiteManifest> {
  const prefix = "managed-sites/" + siteId + "/manifests/";
  if (!key.startsWith(prefix) || !key.endsWith(".json") || !HASH.test(key.slice(prefix.length, -5))) {
    throw new Error("invalid current publication manifest key");
  }
  const object = await bucket.get(key);
  if (!object) throw new Error("current publication manifest missing");
  const manifest = parsePublishedSiteManifest(await object.json<unknown>(), siteId, { pages: "strict", inputs: true });
  if (!manifest) throw new Error("current publication manifest invalid");
  return manifest;
}

export async function loadPublishedSiteManifest(bucket: PublishedSiteReadObjectStore, siteId: string, key: string | null): Promise<PublishedSiteManifest | null> {
  return key === null ? null : readPublishedManifest(bucket, siteId, key);
}

/** 大文字小文字の正規化で同じ route へ戻る転送は、301 の繰り返しを避けるため route が応答する。 */
export function redirectYieldsToRoute(route: PublishedRoute, redirect: ManagedSiteRedirect): boolean {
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
