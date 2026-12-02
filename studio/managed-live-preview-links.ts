/** Build an item or page URL under the shared preview cookie scope. */
export function managedLivePreviewPageUrl(baseUrl: string, path: string | null | undefined): string | null {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.length > 2048
    || path.includes("\\") || /[?#\u0000-\u001f\u007f]/u.test(path) || /%2f|%5c/iu.test(path)) return null;
  let decoded: string;
  try { decoded = decodeURIComponent(path); } catch { return null; }
  if (decoded.split("/").some((part) => part === "." || part === "..")) return null;
  try {
    const base = new URL(baseUrl);
    if (base.protocol !== "https:" || !/^\/live\/[a-z0-9][a-z0-9-]{0,62}\/$/u.test(base.pathname)
      || !/^\?token=[A-Za-z0-9_-]{22}$/u.test(base.search) || base.hash) return null;
    const basePath = base.pathname;
    const target = path === "/" ? new URL(base.href) : new URL(path.slice(1), base.origin + basePath);
    target.search = base.search;
    return target.origin === base.origin && target.pathname.startsWith(basePath) && target.search === base.search && !target.hash
      ? target.href : null;
  } catch { return null; }
}
