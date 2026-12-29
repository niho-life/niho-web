import { MANAGED_FORM_MAX_BODY, managedFormNotification, parseManagedFormSubmission } from "./managed-forms.js";
import type { ManagedD1, ManagedPublicHtmlCache } from "./managed-sites.js";
import { servePublicStudioAsset } from "./managed-assets.js";
import { MANAGED_CURRENT_FONT_STYLESHEET_PATH, MANAGED_FONT_STYLESHEET_PATH, MANAGED_FONT_SUBSET_PATH, managedFontStylesheetKey,
  managedFontSubsetKey, validManagedFontSubsetFace, type ManagedFontSubsetFace } from "./managed-public-fonts.js";
import { MANAGED_EMBED_REF } from "./managed-embed-contract.js";
import type { ManagedSiteRedirect } from "../src/managed-site-redirects.js";
import { DISCOVERY_PATHS, RETIRED_DISCOVERY_PATH, SAFE_PATH, exactKeys, isRecord, parsePublishedSiteManifest, redirectYieldsToRoute, sha256Text,
  type PublishedRoute, type PublishedSiteManifest, type PublishedSiteReadObjectStore } from "./published-site-manifest.js";
import { publishedSiteScriptObjectKey } from "../src/site-scripts.js";
import { addPageActions, pageActionsPolicy } from "./public-page-actions.js";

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
type HostRow = { readonly site_id: string; readonly path_prefix: string; readonly noindex: number; readonly is_primary: number; readonly slug: string };
type PointerRow = { readonly manifest_key: string | null };
type CacheWriteContext = { waitUntil(promise: Promise<unknown>): void };
export type PublishedSiteHost = HostRow & { readonly path: string; readonly missingRootSlash: boolean };

const LOOKUP_TTL_MS = 5_000;
const MAX_LOOKUPS = 256;
const MAX_CACHED_MANIFESTS = 32;
const EDGE_CACHE_SECONDS = 3600;
export const PUBLIC_BASE_HEADER = "X-Niho-Public-Base";
const NOINDEX_DISCOVERY_ETAGS: Readonly<Record<string, string>> = {
  "/sitemap.xml": '"418dbdd4fc8c089c5e66a57636e085689ab9f24e3a9393b6fa7cf854ccb07bac"',
  "/robots.txt": '"16ceb5ee3e0dc13aa9adf31a3ebbe45a1d965b8c2b9f72eaf84e5911e140ed95"',
  "/llms.txt": '"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"',
};
type Lookup<T> = Map<string, { readonly value: T; readonly expiresAt: number }>;
type PublicationLookups = {
  readonly pointers: Lookup<string | null>;
  readonly manifests: Map<string, PublishedSiteManifest>;
};
const lookupsByDatabase = new WeakMap<PublicDatabase, PublicationLookups>();

function publicationLookups(db: PublicDatabase): PublicationLookups {
  let lookups = lookupsByDatabase.get(db);
  if (!lookups) {
    lookups = { pointers: new Map(), manifests: new Map() };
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

async function publicHosts(db: PublicDatabase, hostname: string): Promise<readonly HostRow[]> {
  // Project のアーカイブと復元を、公開 HTML の cache を読む前に毎回確認する。
  // 主 host でない host（独自ドメインを持つサイトの共有 origin の写しなど）は、検索に出さない。canonical は主 host を指す。
  const result = await db.prepare(`SELECT host.site_id, host.path_prefix, CASE WHEN host.is_primary = 1 THEN host.noindex ELSE 1 END AS noindex,
      host.is_primary, site.slug
    FROM managed_site_hosts AS host
    JOIN managed_sites AS site ON site.site_id = host.site_id
    JOIN sites AS registry ON registry.id = host.site_id
    JOIN projects AS project ON project.id = registry.project_id
    WHERE host.hostname = ?1 AND host.enabled = 1 AND project.archived_at IS NULL
    ORDER BY length(host.path_prefix) DESC LIMIT 100`).bind(hostname).all<HostRow>();
  if (!result.success) throw new Error("managed site host query failed");
  return result.results ?? [];
}

/** Resolve an active host using the same registration query as public delivery. */
export async function resolvePublishedSiteHost(request: Request, db: PublicDatabase): Promise<PublishedSiteHost | null> {
  const url = new URL(request.url), hostname = url.hostname.toLowerCase();
  if (!hostname || hostname.length > 253 || /[^a-z0-9.-]/u.test(hostname)) return null;
  const hosts = await publicHosts(db, hostname);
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

function strictPublicBase(value: string | null): { readonly value: string; readonly origin: string; readonly hostname: string; readonly prefix: string } | null {
  if (!value || value.length > 512) return null;
  try {
    const url = new URL(value);
    const prefix = url.pathname === "/" ? "" : url.pathname;
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash || prefix.endsWith("/")
      || prefix.includes("//") || prefix.includes("%") || prefix && !SAFE_PATH.test(prefix)
      || value !== `${url.origin}${prefix}`) return null;
    return { value, origin: url.origin, hostname: url.hostname.toLowerCase(), prefix };
  } catch { return null; }
}

function publicBaseRejected(status = 403): Response {
  const headers = noindexHeader(true);
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", "text/plain; charset=utf-8");
  return new Response("Public base rejected", { status, headers });
}

function acknowledgePublicBase(response: Response, value: string): Response {
  const headers = new Headers(response.headers), vary = headers.get("Vary")?.split(",").map((part) => part.trim()).filter(Boolean) ?? [];
  headers.set(PUBLIC_BASE_HEADER, value);
  if (!vary.some((part) => part.toLowerCase() === PUBLIC_BASE_HEADER.toLowerCase())) vary.push(PUBLIC_BASE_HEADER);
  headers.set("Vary", vary.join(", "));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function verifiedPublicBaseRequest(request: Request, env: PublicEnv, context: CacheWriteContext | undefined,
  header: string): Promise<Response> {
  const sourceUrl = new URL(request.url), configuredOrigin = env.PUBLIC_SITES_ORIGIN ? new URL(env.PUBLIC_SITES_ORIGIN).origin : null;
  if (request.method !== "GET" && request.method !== "HEAD") return publicBaseRejected(405);
  if (!configuredOrigin || sourceUrl.origin !== configuredOrigin || sourceUrl.hash || isConfiguredPreview(sourceUrl, env)
    || /%2f|%5c/iu.test(sourceUrl.pathname)) return publicBaseRejected();
  const base = strictPublicBase(header);
  if (!base || isConfiguredPreview(new URL(base.origin), env)) return publicBaseRejected();
  const source = await resolvePublishedSiteHost(request, env.DB);
  if (!source || source.path_prefix !== `/s/${source.slug}`) return publicBaseRejected();
  const primaryHosts = await publicHosts(env.DB, base.hostname);
  const primary = primaryHosts.find((host) => host.site_id === source.site_id && host.is_primary === 1 && host.path_prefix === base.prefix);
  if (!primary) return publicBaseRejected();
  const lookups = publicationLookups(env.DB);
  const bypassCache = request.headers.get("Cache-Control")?.toLowerCase().split(",").some((value) => value.trim() === "no-cache") ?? false;
  const pointer = await publishedPointer(env.DB, lookups.pointers, source.site_id, bypassCache);
  const manifest = pointer ? await publishedManifest(env, lookups, source.site_id, pointer) : null;
  if (!manifest) return unavailable(primary.noindex === 1);
  if (manifest.publicBaseUrl !== base.value) return unavailable(primary.noindex === 1);
  const canonicalUrl = new URL(base.origin);
  canonicalUrl.pathname = source.missingRootSlash && base.prefix ? base.prefix : `${base.prefix}${source.path}` || "/";
  canonicalUrl.search = sourceUrl.search;
  const headers = new Headers(request.headers);
  headers.delete(PUBLIC_BASE_HEADER);
  const canonicalRequest = new Request(canonicalUrl, { method: request.method, headers, redirect: request.redirect });
  const response = await publishedSiteRequest(canonicalRequest, env, context,
    { ...primary, path: source.path, missingRootSlash: base.prefix ? source.missingRootSlash : false }, base.value);
  return acknowledgePublicBase(response, base.value);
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
  noindex: boolean, context?: CacheWriteContext, mode: "public" | "site-script" | "preview" = "public"): Promise<Response> {
  const actions = mode === "public" ? await pageActionsPolicy(route.contentSecurityPolicy) : null;
  const original = `"${route.digest}"`;
  const enhanced = actions ? `"${route.digest}.${actions.version}"` : null;
  const headers = noindexHeader(noindex);
  headers.set("Content-Type", route.contentType);
  headers.set("Content-Security-Policy", route.contentSecurityPolicy);
  headers.set("Cache-Control", "no-cache");
  function respond(body: string | ReadableStream<Uint8Array>, etag: string) {
    if (actions && etag === enhanced) headers.set("Content-Security-Policy", actions.policy);
    headers.set("ETag", etag);
    const notModified = etagMatches(request.headers.get("If-None-Match"), etag);
    const sendBody = !notModified && request.method !== "HEAD";
    if (!sendBody && typeof body !== "string") void body.cancel().catch(() => undefined);
    return new Response(sendBody ? body : null, { status: notModified ? 304 : 200, headers });
  }
  const cache = mode === "preview" ? undefined : await htmlCache(env);
  const cacheUrl = new URL(`/_niho-cache/publication/${siteId}/${publicationId}/${route.digest}`, url.origin);
  if (actions) cacheUrl.searchParams.set("actions", actions.version);
  const key = new Request(cacheUrl);
  if (cache) {
    try {
      const cached = await cache.match(key);
      const etag = cached?.headers.get("ETag");
      if (cached?.status === 200 && cached.body && etag && (etag === original || etag === enhanced)) {
        return respond(cached.body, etag);
      }
    } catch { /* Cache API is an optional optimization. */ }
  }
  const object = await env.CMS_OBJECTS.get(route.artifactKey);
  if (!object) return unavailable(noindex);
  const artifact = await object.text();
  const html = actions ? addPageActions(artifact) : artifact;
  const etag = html === artifact ? original : enhanced ?? original;
  if (cache) {
    const stored = new Response(html, { headers: { "Cache-Control": `public, max-age=${EDGE_CACHE_SECONDS}`, "ETag": etag } });
    const write = Promise.resolve().then(() => cache.put(key, stored)).catch(() => undefined);
    if (context) context.waitUntil(write);
    else await write;
  }
  return respond(html, etag);
}

async function publishedSiteScript(request: Request, env: Pick<PublicEnv, "CMS_OBJECTS">, siteId: string,
  listed: (sha256: string) => boolean, path: string, noindex: boolean): Promise<Response | null> {
  const match = /^\/_niho\/scripts\/([a-f0-9]{64})\.js$/u.exec(path);
  if (!match) return null;
  const sha256 = match[1]!;
  if (request.method !== "GET" && request.method !== "HEAD" || new URL(request.url).search
    || !listed(sha256)) return notFound(noindex);
  const object = await env.CMS_OBJECTS.get(publishedSiteScriptObjectKey(siteId, sha256));
  if (!object) return notFound(noindex);
  const headers = noindexHeader(noindex);
  headers.set("Content-Type", "text/javascript; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("ETag", `"${sha256}"`);
  if (etagMatches(request.headers.get("If-None-Match"), `"${sha256}"`)) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : await object.arrayBuffer(), { headers });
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

/**
 * 候補 manifest の CSS は保存時の bytes のまま保ち、プレビュー応答だけで root 相対の書体 URL を本番配信先へ解決する。
 * CSS は `siteFontFaceCss` が JSON 文字列として生成した `url("...")` だけを対象にする。サブセットの相対
 * `fonts/<digest>.woff2` はプレビュー prefix 配下で配信するため、そのまま残す。
 */
async function publicationPreviewFontStylesheet(response: Response, publicBaseUrl: string): Promise<Response> {
  if (!response.body || response.status !== 200 || !response.headers.get("Content-Type")?.startsWith("text/css")) return response;
  const css = await response.text();
  const rewritten = css.replace(/url\(("(?:[^"\\]|\\.)*")\)/gu, (rule, encoded: string) => {
    let value: unknown;
    try { value = JSON.parse(encoded); } catch { return rule; }
    if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return rule;
    try { return `url(${JSON.stringify(new URL(value, publicBaseUrl).href)})`; } catch { return rule; }
  });
  return new Response(rewritten, { status: response.status, headers: response.headers });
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

/** 公開トップから、同じ Site の公開ルートへ解決する。 */
export function publishedHomeRoute(manifest: PublishedSiteManifest): PublishedRoute | null {
  let path = "/";
  for (let redirects = 0; redirects <= 8; redirects++) {
    const redirect = servedRedirect(manifest, path);
    const page = redirect ? null : matchPublishedPage(manifest, path);
    if (page) return page.route;
    const next = redirect?.toPath ?? caseVariantRoute(manifest, path)?.path;
    if (!next) return null;
    path = next;
  }
  return null;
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
 * GET と空の POST への応答は、独自ドメインの接続の確認（domain-probe.mjs）が見分けに使う。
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

/** Hash-named public runtimes are addressed below the site's registered prefix, then read from the root asset directory. */
async function publishedRuntime(request: Request, env: PublicEnv, url: URL, path: string): Promise<Response | null> {
  const runtime = /^\/_niho\/(niho-embeds|presentation|forms|map)-[a-f0-9]{12}\.js$/u.exec(path);
  if (!runtime) return null;
  if (!env.ASSETS || url.search || request.method !== "GET" && request.method !== "HEAD") return notFound(true);
  try {
    const assetRequest = new Request(new URL(runtime[0], url.origin), { method: request.method, headers: request.headers });
    let asset = await env.ASSETS.fetch(assetRequest);
    const exact = asset.status !== 404;
    if (!exact) asset = await env.ASSETS.fetch(new Request(new URL(`/_niho/${runtime[1]}.js`, url), { method: request.method, headers: request.headers }));
    if (asset.status === 404) return notFound(true);
    if (!asset.ok) return unavailable(true);
    const headers = noindexHeader(true);
    headers.set("Content-Type", asset.headers.get("Content-Type") ?? "text/javascript; charset=utf-8");
    headers.set("Cache-Control", exact ? "public, max-age=31536000, immutable" : "no-cache");
    return new Response(request.method === "HEAD" ? null : asset.body, { status: asset.status, headers });
  } catch { return unavailable(true); }
}

export async function publishedSiteRequest(request: Request, env: PublicEnv, context?: CacheWriteContext,
  resolvedHost?: PublishedSiteHost, expectedPublicBase?: string): Promise<Response> {
  const url = new URL(request.url);
  const requestedPublicBase = request.headers.get(PUBLIC_BASE_HEADER);
  if (requestedPublicBase) return verifiedPublicBaseRequest(request, env, context, requestedPublicBase);
  const configuredPreview = isConfiguredPreview(url, env);
  const bypassCache = request.headers.get("Cache-Control")?.toLowerCase().split(",").some((value) => value.trim() === "no-cache") ?? false;
  const rootRuntime = await publishedRuntime(request, env, url, url.pathname);
  if (rootRuntime) return rootRuntime;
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
      hosts = await publicHosts(env.DB, hostname);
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
  const scopedRuntime = await publishedRuntime(request, env, url, selected.path);
  if (scopedRuntime) return scopedRuntime;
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
    if (expectedPublicBase && manifest.publicBaseUrl !== expectedPublicBase) return unavailable(noindex);
    // 旧版や復元した manifest も配信時に検査する。共有ホスト経由の転送では専用ホストの権限を使わない。
    const dedicatedHost = !!env.PUBLIC_SITES_ORIGIN && url.origin !== env.PUBLIC_SITES_ORIGIN && !configuredPreview
      && !expectedPublicBase && host.is_primary === 1 && !host.path_prefix;
    if (!dedicatedHost && path.startsWith("/_niho/scripts/")) return notFound(noindex);
    const siteScript = await publishedSiteScript(request, env, host.site_id,
      (sha256) => manifest!.routes.some((route) => route.scripts?.some((script) => script.sha256 === sha256)), path, noindex);
    if (siteScript) return siteScript;
    const discovery = await publishedDiscovery(request, env, path, manifest, noindex);
    if (discovery) return discovery;
    if (path === MANAGED_CURRENT_FONT_STYLESHEET_PATH) return currentFontStylesheet(request, env, host.site_id, manifest.fontStylesheet);
    let page = matchPublishedPage(manifest, path);
    if (!page && cachedPointer && !bypassCache) {
      const latest = await publishedPointer(env.DB, lookups.pointers, host.site_id, true);
      if (latest && latest !== pointer) {
        pointer = latest;
        manifest = await publishedManifest(env, lookups, host.site_id, pointer) ?? manifest;
        if (expectedPublicBase && manifest.publicBaseUrl !== expectedPublicBase) return unavailable(noindex);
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
    // 旧版の script がブラウザのキャッシュに残っていても、共有ホストでは実行を許可しない。
    const safeRoute = !dedicatedHost && route.scripts?.length ? { ...route,
      contentSecurityPolicy: route.contentSecurityPolicy.replace(/\s+https:\/\/[^;\s]+\/_niho\/scripts\//gu, "") } : route;
    return await publishedHtml(request, url, env, host.site_id, publicationId, safeRoute, noindex, context,
      dedicatedHost && route.scripts?.length ? "site-script" : "public");
  } catch (error) {
    if (noindex) return unavailable(true);
    throw error;
  }
}

/**
 * 選択内容プレビューの `/_niho/` の素材。ページを生成せず、作成時の記録と保存済みの公開物から返す。
 * 素材の path でなければ null。知らない `/_niho/` の path は 404。
 */
export async function publicationPreviewAssetRequest(request: Request, env: Pick<PublicEnv, "DB" | "CMS_OBJECTS">,
  input: { readonly siteId: string; readonly path: string; readonly publicationBaseUrl: string; readonly fontStylesheet?: string;
    readonly scripts: readonly string[] }): Promise<Response | null> {
  if (!input.path.startsWith("/_niho/")) return null;
  const { siteId, path } = input;
  const subset = MANAGED_FONT_SUBSET_PATH.exec(path);
  if (subset) return publishedFontSubset(request, env as PublicEnv, siteId, subset[1]!);
  const stylesheet = MANAGED_FONT_STYLESHEET_PATH.exec(path);
  if (stylesheet) return publicationPreviewFontStylesheet(await publishedFontStylesheet(request, env as PublicEnv, siteId, stylesheet[1]!), input.publicationBaseUrl);
  if (path === MANAGED_CURRENT_FONT_STYLESHEET_PATH) {
    return publicationPreviewFontStylesheet(await currentFontStylesheet(request, env as PublicEnv, siteId, input.fontStylesheet), input.publicationBaseUrl);
  }
  return notFound(true);
}

/** Serve one prepared manifest without consulting or changing the site's published pointer. */
export async function publicationPreviewManifestRequest(request: Request, env: Pick<PublicEnv, "DB" | "CMS_OBJECTS" | "PUBLIC_HTML_CACHE">,
  input: { readonly siteId: string; readonly slug: string; readonly manifestKey: string; readonly path: string; readonly prefix: string }): Promise<Response> {
  const url = new URL(request.url), noindex = true;
  if (request.method !== "GET" && request.method !== "HEAD") return notFound(noindex);
  const object = await env.CMS_OBJECTS.get(input.manifestKey);
  if (!object) return unavailable(noindex);
  const manifest = parsePublishedSiteManifest(await object.json<unknown>(), input.siteId);
  if (!manifest) return unavailable(noindex);
  const host: HostRow = { site_id: input.siteId, path_prefix: input.prefix, noindex: 1, is_primary: 0, slug: input.slug };
  const page = matchPublishedPage(manifest, input.path);
  const redirect = publishedRedirect(url, host, manifest, input.path, true);
  if (redirect) return redirect;
  if (!page) return notFound(noindex);
  if (page.trailingSlash) return redirectSlash(url, url.pathname.slice(0, -1), noindex);
  // 候補 HTML は private 応答で後処理する。公開 HTML cache には候補版も後処理後の bytes も書かない。
  return publishedHtml(request, url, { DB: env.DB, CMS_OBJECTS: env.CMS_OBJECTS } as PublicEnv,
    input.siteId, page.publicationId, page.route, true, undefined, "preview");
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
