import { fail, keys, record } from "./validation-utils.js";

export type SiteScript = { readonly name: string; readonly sha256: string; readonly bytes: number; readonly pages?: readonly string[] };

export const SITE_SCRIPT_LIMITS = Object.freeze({ files: 16, fileBytes: 256 * 1024, totalBytes: 1024 * 1024 });
export const SITE_SCRIPT_NAME = /^[a-z][a-z0-9-]{0,40}$/u;
export const SITE_SCRIPT_SHA256 = /^[a-f0-9]{64}$/u;
const PAGE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u;

/** SiteStyles に保存する script metadata。本文・markup は受け付けない。 */
export function parseSiteScripts(input: unknown, path = "$.site.scripts"): SiteScript[] {
  if (!Array.isArray(input) || input.length > SITE_SCRIPT_LIMITS.files) fail(path, "too many site scripts");
  const names = new Set<string>(), hashes = new Set<string>();
  let total = 0;
  return input.map((value, index) => {
    const at = `${path}[${index}]`, source = record(value, at);
    keys(source, ["name", "sha256", "bytes", "pages"], at);
    if (typeof source.name !== "string" || !SITE_SCRIPT_NAME.test(source.name)) fail(`${at}.name`, "invalid site script name");
    if (names.has(source.name)) fail(`${at}.name`, "duplicate site script name");
    if (typeof source.sha256 !== "string" || !SITE_SCRIPT_SHA256.test(source.sha256)) fail(`${at}.sha256`, "invalid site script digest");
    if (hashes.has(source.sha256)) fail(`${at}.sha256`, "duplicate site script digest");
    if (!Number.isSafeInteger(source.bytes) || Number(source.bytes) < 0 || Number(source.bytes) > SITE_SCRIPT_LIMITS.fileBytes)
      fail(`${at}.bytes`, "invalid site script byte length");
    let pages: string[] | undefined;
    if (source.pages !== undefined) {
      if (!Array.isArray(source.pages) || source.pages.length > 500 || source.pages.some((page) => typeof page !== "string" || !PAGE_ID.test(page)))
        fail(`${at}.pages`, "invalid site script pages");
      pages = [...source.pages];
      if (new Set(pages).size !== pages.length) fail(`${at}.pages`, "duplicate site script page");
    }
    total += Number(source.bytes);
    if (total > SITE_SCRIPT_LIMITS.totalBytes) fail(path, "site script bytes exceed limit");
    names.add(source.name); hashes.add(source.sha256);
    return { name: source.name, sha256: source.sha256, bytes: Number(source.bytes), ...(pages === undefined ? {} : { pages }) };
  });
}

export function siteScriptsForPage(scripts: readonly SiteScript[] | undefined, pageId: string): SiteScript[] {
  return (scripts ?? []).filter(({ pages }) => pages === undefined || pages.includes(pageId));
}

export function siteScriptObjectKey(siteId: string, sha256: string): string {
  if (!SITE_SCRIPT_SHA256.test(sha256)) throw new TypeError("invalid site script digest");
  return `sites/${encodeURIComponent(siteId)}/scripts/${sha256}.js`;
}

export function publishedSiteScriptObjectKey(siteId: string, sha256: string): string {
  if (!SITE_SCRIPT_SHA256.test(sha256)) throw new TypeError("invalid site script digest");
  return `managed-sites/${siteId}/artifacts/${sha256}.js`;
}
