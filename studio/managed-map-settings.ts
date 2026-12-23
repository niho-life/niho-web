/** サイトの地図の画像（タイル）の配信元。公開設定で替えられ、無ければ地理院タイル（淡色地図）。 */
export type ManagedMapSettings = { tileUrl: string; attribution: string; attributionUrl?: string };

/**
 * 既定の配信元。申込み・キー・料金が要らず、出典の表示だけで使える（https://maps.gsi.go.jp/development/ichiran.html）。
 * 広い範囲（zoom 8 以下）は、海岸線のもとになったデータの表記も要る。
 */
export const DEFAULT_MAP_SETTINGS = {
  tileUrl: "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png",
  attribution: "地理院タイル",
  attributionUrl: "https://maps.gsi.go.jp/development/ichiran.html",
  lowZoomAttribution: "Shoreline data is derived from: United States. National Imagery and Mapping Agency. \"Vector Map Level 0 (VMAP0).\" Bethesda, MD: Denver, CO: The Agency; USGS Information Services, 1997."
} as const;

// CSP の source とそのまま照らせる文字だけ。port と認証情報は書けない。
const TILE_URL = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+\/[A-Za-z0-9._~%/&=?+{}-]*$/u;
const TILE_PARTS = ["{z}", "{x}", "{y}"] as const;

function isTileUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 500 || !TILE_URL.test(value)) return false;
  if (TILE_PARTS.some((part) => value.split(part).length !== 2)) return false;
  return !/[{}]/u.test(TILE_PARTS.reduce<string>((rest, part) => rest.replace(part, ""), value));
}

function isAttributionUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 500 || !/^https:\/\/[^\s"'<>\\]+$/u.test(value)) return false;
  try { const url = new URL(value); return !url.username && !url.password; } catch { return false; }
}

/**
 * 公開設定の `map`。undefined は既定（`tileUrl` が null のときを含む）、null は不正な値。
 * 配信元を替えるときは、出典の表示（`attribution`）が要る。
 */
export function parseManagedMapSettings(value: unknown): ManagedMapSettings | null | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some((key) => key !== "tileUrl" && key !== "attribution" && key !== "attributionUrl")) return null;
  const { tileUrl = null, attribution = null, attributionUrl = null } = value as Record<string, unknown>;
  if (tileUrl === null) return attribution === null && attributionUrl === null ? undefined : null;
  const text = typeof attribution === "string" ? attribution.trim() : "";
  if (!isTileUrl(tileUrl) || !text || text.length > 200 || /[\u0000-\u001f\u007f]/u.test(text)
    || attributionUrl !== null && !isAttributionUrl(attributionUrl)) return null;
  return { tileUrl, attribution: text, ...(attributionUrl === null ? {} : { attributionUrl }) };
}

/** 画像の URL の、CSP の img-src に書く範囲（最初の `{` より前の、最後の `/` まで）。 */
export function mapTileSource(tileUrl: string): string {
  const fixed = tileUrl.slice(0, tileUrl.indexOf("{"));
  return fixed.slice(0, fixed.lastIndexOf("/") + 1);
}
