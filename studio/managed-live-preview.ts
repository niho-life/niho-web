export type LivePreviewDatabase = {
  prepare(query: string): {
    bind(...values: readonly unknown[]): {
      first<T>(): Promise<T | null>;
      all<T>(): Promise<{ readonly success: boolean; readonly results?: readonly T[]; readonly meta?: { readonly changes?: number } }>;
    };
  };
};

type LivePreviewState = {
  readonly site_id: string;
  readonly slug: string;
  readonly version: number | null;
  readonly enabled: number | null;
};

const LIVE_ROUTE = /^\/live\/([a-z0-9][a-z0-9-]{0,62})(?:\/(.*))?$/u;
const PUBLICATION_ROUTE = /^\/publication\/([a-z0-9][a-z0-9-]{0,62})\/([a-f0-9]{32})(?:\/(.*))?$/u;
const PREVIEW_MAX_REQUESTS_PER_MINUTE = 300;

export function livePreviewOrigin(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 253) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port
      && url.origin === value && url.pathname === "/" && !url.search && !url.hash ? url.origin : null;
  } catch {
    return null;
  }
}

function validSecret(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]{32,512}$/u.test(value);
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

export async function livePreviewToken(secret: string, siteId: string, version: number): Promise<string> {
  if (!validSecret(secret) || !Number.isSafeInteger(version) || version < 1) throw new TypeError("invalid live preview signing input");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(siteId + ":" + String(version))));
  return base64url(signature.slice(0, 16));
}

async function tokenMatches(secret: string, siteId: string, version: number, provided: string): Promise<boolean> {
  let expected: string;
  try { expected = await livePreviewToken(secret, siteId, version); } catch { return false; }
  if (expected.length !== provided.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) difference |= expected.charCodeAt(index) ^ provided.charCodeAt(index);
  return difference === 0;
}

export function publicationPreviewToken(secret: string, siteId: string, previewId: string, expiresAt: number): Promise<string> {
  if (!/^[a-f0-9]{32}$/u.test(previewId) || !Number.isSafeInteger(expiresAt) || expiresAt < 1) throw new TypeError("invalid publication preview signing input");
  return livePreviewToken(secret, `${siteId}:publication:${previewId}`, expiresAt);
}

export async function publicationPreviewTokenMatches(secret: string, siteId: string, previewId: string, expiresAt: number, provided: string): Promise<boolean> {
  let expected: string;
  try { expected = await publicationPreviewToken(secret, siteId, previewId, expiresAt); } catch { return false; }
  if (expected.length !== provided.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) difference |= expected.charCodeAt(index) ^ provided.charCodeAt(index);
  return difference === 0;
}

export function livePreviewUrl(origin: string, slug: string, token: string): string {
  return origin + "/live/" + slug + "/?token=" + token;
}

function privateHeaders(contentType = "text/html; charset=utf-8"): Headers {
  return new Headers({
    "Cache-Control": "private, no-store",
    "Content-Type": contentType,
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
  });
}

export function livePreviewNotFound(): Response {
  return new Response("<!doctype html><html lang=\"ja\"><meta charset=\"utf-8\"><meta name=\"robots\" content=\"noindex, nofollow\"><title>ページが見つかりません</title><main><h1>ページが見つかりません</h1></main></html>",
    { status: 404, headers: privateHeaders() });
}

function requestPath(pathname: string): string | null {
  if (pathname.length > 2048 || pathname.includes("\\") || /%2f|%5c/iu.test(pathname)) return null;
  let path: string;
  try { path = decodeURIComponent(pathname); } catch { return null; }
  if (!path.startsWith("/") || path.startsWith("//") || /[\u0000-\u001f\u007f]/u.test(path)) return null;
  if (path.length > 1 && path.endsWith("/")) path = path.replace(/\/+$/u, "");
  if (path.split("/").some((part) => part === "." || part === "..")) return null;
  return path;
}

function previewCookie(request: Request, name: string): string | null {
  const cookies = request.headers.get("Cookie") ?? "";
  for (const part of cookies.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    return /^[A-Za-z0-9_-]{22}$/u.test(value) ? value : null;
  }
  return null;
}

async function rateLimit(db: LivePreviewDatabase, siteId: string, request: Request): Promise<boolean> {
  const address = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(siteId + "\u0000" + address)));
  const requestKey = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const now = Math.floor(Date.now() / 1000);
  const windowStart = Math.floor(now / 60) * 60;
  const row = await db.prepare("INSERT INTO managed_live_preview_rate_limits (site_id, request_key, window_start, request_count) " +
      "VALUES (?1, ?2, ?3, 1) ON CONFLICT(site_id, request_key, window_start) " +
      "DO UPDATE SET request_count = request_count + 1 RETURNING request_count")
    .bind(siteId, requestKey, windowStart).first<{ readonly request_count: number }>();
  if (row === null) return false;
  if (now % 17 === 0) {
    await db.prepare("DELETE FROM managed_live_preview_rate_limits WHERE site_id = ?1 AND window_start < ?2")
      .bind(siteId, windowStart - 120).all();
  }
  return row.request_count <= PREVIEW_MAX_REQUESTS_PER_MINUTE;
}

export async function managedLivePreviewRequest(input: {
  readonly request: Request;
  readonly db: LivePreviewDatabase;
  readonly origin: unknown;
  readonly secret: unknown;
  readonly render: (siteId: string, slug: string, path: string, prefix: string) => Promise<Response | null>;
}): Promise<Response> {
  const { request, db } = input;
  const origin = livePreviewOrigin(input.origin);
  const url = new URL(request.url);
  if (!origin || url.origin !== origin || url.hash || request.method !== "GET" && request.method !== "HEAD") return livePreviewNotFound();
  const match = LIVE_ROUTE.exec(url.pathname);
  if (!match) return livePreviewNotFound();
  const [, slug, suffix = ""] = match;
  if (!slug) return livePreviewNotFound();
  const path = requestPath(suffix ? "/" + suffix : "/");
  if (path === null) return livePreviewNotFound();
  const cookieName = "__Secure-niho-preview-" + slug;
  let token: string | null;
  if (url.search) {
    const values = url.searchParams.getAll("token");
    if (values.length !== 1 || url.search !== "?token=" + values[0] || !/^[A-Za-z0-9_-]{22}$/u.test(values[0]!)) return livePreviewNotFound();
    token = values[0]!;
  } else token = previewCookie(request, cookieName);
  if (!token) return livePreviewNotFound();

  let state: LivePreviewState | null;
  let allowed = false;
  try {
    state = await db.prepare("SELECT managed.slug, managed.site_id, preview.version, preview.enabled " +
      "FROM managed_sites AS managed JOIN sites AS site ON site.id = managed.site_id JOIN projects AS project ON project.id = site.project_id " +
      "LEFT JOIN managed_live_previews AS preview ON preview.site_id = managed.site_id " +
      "WHERE managed.slug = ?1 AND project.archived_at IS NULL LIMIT 1").bind(slug).first<LivePreviewState>();
    if (state) allowed = await rateLimit(db, state.site_id, request);
  } catch {
    return livePreviewNotFound();
  }
  if (!state || !allowed) return livePreviewNotFound();
  const secret = input.secret;
  if (state.enabled !== 1 || typeof state.version !== "number" || !Number.isSafeInteger(state.version) || !validSecret(secret)
    || !await tokenMatches(secret, state.site_id, state.version, token)) return livePreviewNotFound();

  if (url.search) {
    if (request.method !== "GET") return livePreviewNotFound();
    const cleanPath = suffix ? url.pathname : "/live/" + slug + "/";
    const headers = privateHeaders("text/plain; charset=utf-8");
    headers.set("Location", origin + cleanPath);
    headers.set("Set-Cookie", `${cookieName}=${token}; Path=/live/${slug}/; HttpOnly; Secure; SameSite=Strict`);
    return new Response(null, { status: 302, headers });
  }

  try {
    const response = await input.render(state.site_id, slug, path, "/live/" + slug);
    if (response === null || response.status === 404) return livePreviewNotFound();
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "private, no-store");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Robots-Tag", "noindex, nofollow");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return new Response(request.method === "HEAD" ? null : response.body, { status: response.status, headers });
  } catch {
    return new Response("Live preview unavailable", { status: 503, headers: privateHeaders("text/plain; charset=utf-8") });
  }
}

export type PublicationPreviewRecord = { readonly format: "publication-preview/1"; readonly siteId: string; readonly slug: string;
  readonly previewId: string; readonly expectedVersion: string; readonly manifestKey: string; readonly publicationBaseUrl?: string;
  readonly createdAt: string; readonly expiresAt: number };

function publicationPreviewRecord(value: unknown, siteId: string, slug: string, previewId: string): PublicationPreviewRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(",");
  if (keys !== "createdAt,expectedVersion,expiresAt,format,manifestKey,previewId,publicationBaseUrl,siteId,slug"
      && keys !== "createdAt,expectedVersion,expiresAt,format,manifestKey,previewId,siteId,slug"
    || record.format !== "publication-preview/1" || record.siteId !== siteId || record.slug !== slug || record.previewId !== previewId
    || typeof record.expectedVersion !== "string" || record.expectedVersion.length > 200
    || typeof record.manifestKey !== "string" || !record.manifestKey.startsWith(`managed-sites/${siteId}/manifests/`)
    || typeof record.createdAt !== "string" || !Number.isFinite(Date.parse(record.createdAt))
    || !Number.isSafeInteger(record.expiresAt) || Number(record.expiresAt) < 1) return null;
  if (record.publicationBaseUrl !== undefined) try {
    const base = new URL(String(record.publicationBaseUrl));
    if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) return null;
  } catch { return null; }
  return record as unknown as PublicationPreviewRecord;
}

/** A one-publication preview: token moves to a private cookie, and the prepared manifest stays immutable. */
export async function managedPublicationPreviewRequest(input: {
  readonly request: Request; readonly db: LivePreviewDatabase; readonly bucket: { get(key: string): Promise<{ json<T>(): Promise<T> } | null> };
  readonly origin: unknown; readonly secret: unknown;
  readonly stale: (siteId: string, expectedVersion: string) => Promise<boolean>;
  readonly render: (record: PublicationPreviewRecord, path: string, prefix: string) => Promise<Response>;
}): Promise<Response | null> {
  const origin = livePreviewOrigin(input.origin), url = new URL(input.request.url);
  if (!origin || url.origin !== origin) return null;
  const match = PUBLICATION_ROUTE.exec(url.pathname);
  if (!match) return null;
  if (url.hash || input.request.method !== "GET" && input.request.method !== "HEAD") return livePreviewNotFound();
  const [, slug, previewId, suffix = ""] = match;
  const path = requestPath(suffix ? "/" + suffix : "/");
  if (!slug || !previewId || path === null) return livePreviewNotFound();
  const cookieName = `__Secure-niho-publication-${previewId}`;
  let token: string | null;
  if (url.searchParams.has("token")) {
    const values = url.searchParams.getAll("token");
    if (values.length !== 1 || url.search !== "?token=" + values[0] || !/^[A-Za-z0-9_-]{22}$/u.test(values[0]!)) return livePreviewNotFound();
    token = values[0]!;
  } else token = previewCookie(input.request, cookieName);
  if (!token) return livePreviewNotFound();
  let site: { readonly site_id: string } | null, record: PublicationPreviewRecord | null;
  try {
    site = await input.db.prepare(`SELECT managed.site_id FROM managed_sites AS managed JOIN sites AS site ON site.id = managed.site_id
      JOIN projects AS project ON project.id = site.project_id WHERE managed.slug = ?1 AND project.archived_at IS NULL LIMIT 1`)
      .bind(slug).first<{ readonly site_id: string }>();
    if (!site || !await rateLimit(input.db, site.site_id, input.request)) return livePreviewNotFound();
    const object = await input.bucket.get(`managed-sites/${site.site_id}/publication-previews/${previewId}.json`);
    record = object ? publicationPreviewRecord(await object.json<unknown>(), site.site_id, slug, previewId) : null;
  } catch { return livePreviewNotFound(); }
  const secret = input.secret;
  if (!record || typeof secret !== "string" || record.expiresAt <= Math.floor(Date.now() / 1000)
    || !await publicationPreviewTokenMatches(secret, site.site_id, previewId, record.expiresAt, token)) return livePreviewNotFound();
  if (url.searchParams.has("token")) {
    if (input.request.method !== "GET") return livePreviewNotFound();
    const headers = privateHeaders("text/plain; charset=utf-8");
    headers.set("Location", origin + url.pathname);
    headers.set("Set-Cookie", `${cookieName}=${token}; Path=/publication/${slug}/${previewId}/; HttpOnly; Secure; SameSite=Strict; Max-Age=86400`);
    return new Response(null, { status: 302, headers });
  }
  if (await input.stale(site.site_id, record.expectedVersion)) {
    return new Response("変更が更新されました。公開画面からプレビューを作り直してください。", { status: 409, headers: privateHeaders("text/plain; charset=utf-8") });
  }
  const response = await input.render(record, path, `/publication/${slug}/${previewId}`);
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store"); headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Robots-Tag", "noindex, nofollow"); headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  if (headers.get("Content-Type")?.startsWith("text/html")) headers.set("Content-Security-Policy",
    "default-src 'none'; script-src 'none'; style-src 'unsafe-inline' https:; img-src https: data:; media-src https:; font-src https: data:; frame-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  return new Response(input.request.method === "HEAD" ? null : response.body, { status: response.status, headers });
}
