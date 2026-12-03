import { isSafePublicUrl } from "../src/validation-utils.js";
import { isStudioAssetDeliveryUrl } from "./managed-assets.js";
import type { CmsBucket } from "./managed-cms-store.js";
import type { ManagedProjectRegistration } from "./managed-sites.js";
import { publishedHomeRoute } from "./public-sites-worker.js";
import { readPublishedManifest } from "./published-site-manifest.js";

const MAX_HEAD_BYTES = 256 * 1024;
const MAX_CACHED_THUMBNAILS = 100;
const MANAGED_READ_CONCURRENCY = 6;
const MANAGED_READ_TIMEOUT_MS = 2_000;
const cachesByBucket = new WeakMap<CmsBucket, Map<string, string | null>>();

function decodeOgAttribute(value: string): string {
  return value.replace(/&(?:amp|quot|apos|#39|#x27);/giu, (entity) => {
    switch (entity.toLowerCase()) {
      case "&amp;": return "&";
      case "&quot;": return '"';
      default: return "'";
    }
  });
}

export function ogImageFromHtml(html: string): string | null {
  for (const match of html.matchAll(/<meta\b[^>]*>/giu)) {
    const attributes = new Map<string, string>();
    for (const attribute of match[0].matchAll(/\b(property|content)\s*=\s*(["'])(.*?)\2/gisu)) {
      attributes.set(attribute[1]!.toLowerCase(), decodeOgAttribute(attribute[3]!.trim()));
    }
    if (attributes.get("property")?.toLowerCase() === "og:image") return attributes.get("content") ?? null;
  }
  return null;
}

export function safeDirectoryImage(value: unknown): URL | null {
  if (!isSafePublicUrl(value) || !/^https:\/\//iu.test(value)) return null;
  const url = new URL(value);
  return url.hash || url.href.length > 2048 ? null : url;
}

async function managedThumbnail(bucket: CmsBucket, site: ManagedProjectRegistration, manifestKey: string, publicOrigin: string,
  privateOrigins: readonly string[], signal: AbortSignal): Promise<string | null> {
  const manifest = await readPublishedManifest(bucket, site.site_id, manifestKey);
  const route = publishedHomeRoute(manifest);
  if (!route) return null;
  signal.throwIfAborted();
  const object = await bucket.get(route.artifactKey, { range: { offset: 0, length: MAX_HEAD_BYTES } });
  if (!object) throw new Error("published home HTML missing");
  const bytes = await object.arrayBuffer();
  const html = new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, MAX_HEAD_BYTES)));
  const start = html.indexOf("<head>");
  if (start === -1) return null;
  const end = html.indexOf("</head>", start);
  const image = safeDirectoryImage(ogImageFromHtml(html.slice(start + "<head>".length, end === -1 ? undefined : end)));
  if (!image || privateOrigins.includes(image.origin)) return null;
  const siteOrigin = manifest.publicBaseUrl ? new URL(manifest.publicBaseUrl).origin
    : site.public_domain ? `https://${site.public_domain}` : publicOrigin;
  return image.origin === siteOrigin || manifest.publicPolicy?.resourceOrigins.includes(image.origin)
    || isStudioAssetDeliveryUrl(image.href, publicOrigin) ? image.href : null;
}

/** 認可済みの一覧行だけを受け取り、公開版ごとの結果を保持する。失敗した読み取りは次の要求で試せる。 */
export async function managedDirectoryThumbnails(bucket: CmsBucket | undefined, sites: readonly ManagedProjectRegistration[],
  publicOrigin: string, privateOrigins: readonly string[]): Promise<ReadonlyMap<string, string | null>> {
  const thumbnails = new Map<string, string | null>();
  const published = sites.flatMap((site) => site.published_manifest_key ? [{ site, key: site.published_manifest_key }] : []);
  if (!bucket || !published.length) return thumbnails;
  let cache = cachesByBucket.get(bucket);
  if (!cache) cachesByBucket.set(bucket, cache = new Map());
  const completed = cache;
  const controller = new AbortController();
  let next = 0, timeout: ReturnType<typeof setTimeout> | undefined;
  const read = async () => {
    while (!controller.signal.aborted) {
      const entry = published[next++];
      if (!entry) return;
      const { site, key } = entry;
      const cacheKey = JSON.stringify([key, site.public_domain, publicOrigin, privateOrigins]);
      try {
        const cached = completed.get(cacheKey);
        const image = cached === undefined ? await managedThumbnail(bucket, site, key, publicOrigin, privateOrigins, controller.signal) : cached;
        if (controller.signal.aborted) return;
        completed.delete(cacheKey);
        completed.set(cacheKey, image);
        if (completed.size > MAX_CACHED_THUMBNAILS) completed.delete(completed.keys().next().value!);
        thumbnails.set(site.site_id, image);
      } catch { /* 公開版の取得に失敗しても、一覧はほかの Site と一緒に返す。 */ }
    }
  };
  const deadline = new Promise<void>((resolve) => {
    timeout = setTimeout(() => { controller.abort(); resolve(); }, MANAGED_READ_TIMEOUT_MS);
  });
  try { await Promise.race([Promise.all(Array.from({ length: Math.min(MANAGED_READ_CONCURRENCY, published.length) }, read)), deadline]); }
  finally { clearTimeout(timeout); }
  return thumbnails;
}
