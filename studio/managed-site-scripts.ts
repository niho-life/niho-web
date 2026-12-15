import { SITE_SCRIPT_LIMITS, SITE_SCRIPT_SHA256, siteScriptObjectKey } from "../src/site-scripts.js";
import type { CmsStore } from "./managed-cms-store.js";
import type { ManagedActor, ManagedD1 } from "./managed-sites.js";

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
}

async function owner(db: ManagedD1, actor: ManagedActor, projectId: string, siteId: string): Promise<boolean> {
  const row = await db.prepare(`SELECT 1 AS allowed FROM sites AS site JOIN project_members AS member ON member.project_id = site.project_id
    WHERE site.id = ?1 AND site.project_id = ?2 AND member.access_subject = ?3 AND member.role = 'owner' LIMIT 1`)
    .bind(siteId, projectId, actor.subject).first<{ readonly allowed: number }>();
  return row?.allowed === 1;
}

async function digest(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength); copy.set(bytes);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", copy));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function immutableHeaders(sha256: string): Headers {
  return new Headers({ "Cache-Control": "private, max-age=31536000, immutable", "Content-Type": "text/javascript; charset=utf-8",
    "ETag": `"${sha256}"`, "X-Content-Type-Options": "nosniff" });
}

async function boundedBody(request: Request): Promise<Uint8Array | null> {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > SITE_SCRIPT_LIMITS.fileBytes) { await reader.cancel("too large"); return null; }
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

/** owner-only source registration/read. Source objects are immutable and scoped by Site. */
export async function managedSiteScriptOperation(request: Request, store: CmsStore, actor: ManagedActor,
  projectId: string, siteId: string, sha256?: string): Promise<Response> {
  if (!await owner(store.db, actor, projectId, siteId)) return json({ error: "forbidden" }, 403);
  const url = new URL(request.url);
  if (url.search || url.hash) return json({ error: "invalid_request" }, 400);
  if (sha256 !== undefined) {
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method_not_allowed" }, 405);
    if (!SITE_SCRIPT_SHA256.test(sha256)) return json({ error: "not_found" }, 404);
    const object = await store.bucket.get(siteScriptObjectKey(siteId, sha256));
    if (!object) return json({ error: "not_found" }, 404);
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength > SITE_SCRIPT_LIMITS.fileBytes || await digest(bytes) !== sha256) return json({ error: "script_unavailable" }, 503);
    return new Response(request.method === "HEAD" ? null : bytes, { headers: immutableHeaders(sha256) });
  }
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!actor.cli && (request.headers.get("Origin") !== url.origin || request.headers.get("Sec-Fetch-Site") !== "same-origin"))
    return json({ error: "invalid_request" }, 400);
  const contentLength = request.headers.get("Content-Length");
  if (contentLength !== null && (!/^\d+$/u.test(contentLength) || Number(contentLength) > SITE_SCRIPT_LIMITS.fileBytes))
    return json({ error: /^\d+$/u.test(contentLength) ? "too_large" : "invalid_request" }, /^\d+$/u.test(contentLength) ? 413 : 400);
  const bytes = await boundedBody(request);
  if (!bytes) return json({ error: "too_large" }, 413);
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return json({ error: "invalid_utf8" }, 422); }
  const sha = await digest(bytes), key = siteScriptObjectKey(siteId, sha);
  const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const stored = await store.bucket.put(key, source, { onlyIf: new Headers({ "If-None-Match": "*" }) });
  if (stored === null) {
    const existing = await store.bucket.get(key);
    const saved = existing && new Uint8Array(await existing.arrayBuffer());
    if (!saved || saved.byteLength !== bytes.byteLength || await digest(saved) !== sha) return json({ error: "immutable_collision" }, 503);
  }
  return json({ sha256: sha, bytes: bytes.byteLength });
}
