import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const SUBJECT_MAX_BYTES = 2048;

export function profilePath() {
  return join(homedir(), ".config", "niho-web", "edit-profile.json");
}

function plainRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function safeText(value, maximum) {
  return typeof value === "string" && value.length > 0 && Buffer.byteLength(value, "utf8") <= maximum
    && !/[\u0000-\u001f\u007f]/u.test(value);
}

export function exactHttpsOrigin(value, code = "invalid_origin") {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password && parsed.href === `${parsed.origin}/`
      && !parsed.search && !parsed.hash) return parsed.origin;
  } catch { /* Use the stable caller-provided error below. */ }
  const error = new Error(code); error.code = code; throw error;
}

export function publicSiteOrigin(value) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password) return parsed.origin;
  } catch { /* Use the stable error below. */ }
  const error = new Error("invalid_site_url"); error.code = "invalid_site_url"; throw error;
}

export function accessTokenSubject(token) {
  if (typeof token !== "string" || token.length > 4096 || /[\u0000-\u001f\u007f]/u.test(token)) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]+$/u.test(part))) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return plainRecord(claims) && safeText(claims.sub, SUBJECT_MAX_BYTES) ? claims.sub : null;
  } catch { return null; }
}

function validProfile(value) {
  if (!plainRecord(value) || Object.keys(value).sort().join(",") !== "origin,siteId,subject,version" || value.version !== 1
    || !IDENTIFIER.test(value.siteId ?? "") || !safeText(value.subject, SUBJECT_MAX_BYTES)) return null;
  try { return { version: 1, origin: exactHttpsOrigin(value.origin), siteId: value.siteId, subject: value.subject }; }
  catch { return null; }
}

export async function readProfile(path = profilePath()) {
  let source;
  try { source = await readFile(path, { encoding: "utf8" }); }
  catch (error) {
    const wrapped = new Error(error?.code === "ENOENT" ? "profile_not_configured" : "profile_unavailable");
    wrapped.code = wrapped.message; throw wrapped;
  }
  if (Buffer.byteLength(source, "utf8") > 16 * 1024) {
    const error = new Error("invalid_profile"); error.code = error.message; throw error;
  }
  let parsed;
  try { parsed = JSON.parse(source); } catch { /* handled below */ }
  const profile = validProfile(parsed);
  if (!profile) { const error = new Error("invalid_profile"); error.code = error.message; throw error; }
  return profile;
}

export async function writeProfile(profile, path = profilePath()) {
  const checked = validProfile(profile);
  if (!checked) { const error = new Error("invalid_profile"); error.code = error.message; throw error; }
  const directory = dirname(path), temporary = join(directory, `.edit-profile-${randomUUID()}.tmp`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  try {
    await writeFile(temporary, `${JSON.stringify(checked)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await rename(temporary, path);
    await chmod(path, 0o600);
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
}

async function boundedJson(response) {
  const length = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(length) && length > MAX_JSON_BYTES) {
    await response.body?.cancel().catch(() => {});
    const error = new Error("response_too_large"); error.code = error.message; throw error;
  }
  const chunks = [];
  let size = 0;
  if (response.body) {
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_JSON_BYTES) {
          await reader.cancel().catch(() => {});
          const error = new Error("response_too_large"); error.code = error.message; throw error;
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))); }
  catch { const error = new Error("invalid_response"); error.code = error.message; throw error; }
}

export async function studioGet(origin, path, token, fetcher = fetch) {
  let response;
  try {
    response = await fetcher(`${origin}${path}`, {
      method: "GET", credentials: "omit", cache: "no-store", redirect: "manual", referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(30_000), headers: { Accept: "application/json", "User-Agent": "niho-edit/0.1.0", "cf-access-token": token }
    });
  } catch (cause) { const error = new Error("transport_error", { cause }); error.code = error.message; throw error; }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    const error = new Error("access_redirect"); error.code = error.message; error.status = response.status; throw error;
  }
  const body = await boundedJson(response);
  if (!response.ok) {
    const code = plainRecord(body) && /^[a-z][a-z0-9_]{0,63}$/u.test(body.error ?? "") ? body.error : "request_failed";
    const error = new Error(code); error.code = code; error.status = response.status; throw error;
  }
  return body;
}

export function parseSession(value) {
  if (!plainRecord(value) || value.status !== "authenticated" || !safeText(value.subject, SUBJECT_MAX_BYTES)
    || !safeText(value.email, 320)) { const error = new Error("invalid_response"); error.code = error.message; throw error; }
  return { subject: value.subject, email: value.email };
}

function projectEntry(value) {
  if (!plainRecord(value) || !plainRecord(value.project) || !plainRecord(value.project.site) || !plainRecord(value.summary)
    || !IDENTIFIER.test(value.project.id ?? "") || !IDENTIFIER.test(value.project.site.id ?? "")
    || value.summary.projectId !== value.project.id || value.summary.siteId !== value.project.site.id
    || !safeText(value.project.name, 120) || !safeText(value.project.site.name, 120)
    || !Array.isArray(value.project.site.domains) || value.project.site.domains.length > 20) return null;
  const domains = [];
  for (const domain of value.project.site.domains) {
    try { domains.push(exactHttpsOrigin(domain)); } catch { return null; }
  }
  let publishedOrigin = null;
  if (value.summary.publishedUrl !== null) {
    try { publishedOrigin = publicSiteOrigin(value.summary.publishedUrl); } catch { return null; }
  }
  return { projectId: value.project.id, projectName: value.project.name, siteId: value.project.site.id,
    siteName: value.project.site.name, domains, publishedOrigin };
}

export function directoryEntries(value) {
  if (!plainRecord(value) || value.status !== "ready" || !Array.isArray(value.entries) || value.entries.length > 100) {
    const error = new Error("invalid_response"); error.code = error.message; throw error;
  }
  const entries = value.entries.map(projectEntry);
  if (entries.some((entry) => entry === null)) { const error = new Error("invalid_response"); error.code = error.message; throw error; }
  return entries;
}

export function selectSiteByPublicOrigin(directory, requestedOrigin) {
  const wanted = publicSiteOrigin(requestedOrigin);
  const matches = directoryEntries(directory).filter((entry) => entry.domains.includes(wanted) || entry.publishedOrigin === wanted);
  if (matches.length !== 1) {
    const code = matches.length === 0 ? "site_not_found" : "ambiguous_site";
    const error = new Error(code); error.code = code; throw error;
  }
  return matches[0];
}

export function selectProfileSite(directory, siteId) {
  const matches = directoryEntries(directory).filter((entry) => entry.siteId === siteId);
  if (matches.length !== 1) {
    const code = matches.length === 0 ? "profile_site_unavailable" : "ambiguous_site";
    const error = new Error(code); error.code = code; throw error;
  }
  return matches[0];
}

export function editingAbilities(discovery) {
  const ids = new Set(Array.isArray(discovery?.operations) ? discovery.operations.map((operation) => operation?.id) : []);
  return { "pages.read": ids.has("pages.read"), "pages.edit": ids.has("pages.apply") || ids.has("pages.save"), "site.publish": ids.has("site.publish") };
}

export function requireEditingAbilities(abilities) {
  const missing = Object.entries(abilities).filter(([, allowed]) => allowed !== true).map(([name]) => name);
  if (missing.length) { const error = new Error("insufficient_permissions"); error.code = error.message; error.details = { reason: `不足している権限: ${missing.join(", ")}` }; throw error; }
}
