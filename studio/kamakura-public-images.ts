import { KAMAKURA_MEDIA_ORIGIN } from "./kamakura-cms-contract.js";

const MAX_IMAGE_WIDTH = 4096;
const RESPONSIVE_IMAGE_WIDTHS = [320, 640, 960, 1280, 1920, 2560] as const;

/**
 * 幅別の候補。画像そのものの幅（素材の記録）が分かれば、それより狭い候補と、その幅ちょうどの候補だけにする。
 * 画像の変換は拡大しないので、元より広い候補を出すと、ブラウザが実際より小さい画像と解釈して縮めて描く。
 */
function candidateWidths(intrinsicWidth?: number): number[] {
  if (intrinsicWidth === undefined || !Number.isFinite(intrinsicWidth) || intrinsicWidth < 1) return [...RESPONSIVE_IMAGE_WIDTHS];
  const width = Math.round(intrinsicWidth);
  const smaller = RESPONSIVE_IMAGE_WIDTHS.filter((candidate) => candidate < width);
  return width >= RESPONSIVE_IMAGE_WIDTHS.at(-1)! ? [...RESPONSIVE_IMAGE_WIDTHS] : [...smaller, width];
}
const TRANSFORMABLE_IMAGE_PATH = /\.(?:avif|jpe?g|png|webp)$/iu;

// 移行素材（studio/os-assets/<uuid> など）は拡張子を持たない。中身は画像変換が判定する。
const EXTENSIONLESS_PATH = /\/[^/.]+$/u;

function kamakuraMediaImage(value: string, extensionless = false): URL | null {
  if (value.length > 8192 || /[\u0000-\u001f\u007f\\]/u.test(value)) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.origin !== KAMAKURA_MEDIA_ORIGIN || url.protocol !== "https:" || url.username || url.password
    || url.search || url.hash || url.pathname.startsWith("/cdn-cgi/")
    || !TRANSFORMABLE_IMAGE_PATH.test(url.pathname) && !(extensionless && EXTENSIONLESS_PATH.test(url.pathname))) return null;
  return url;
}

function transformedUrl(url: URL, width: number): string {
  return `${KAMAKURA_MEDIA_ORIGIN}/cdn-cgi/image/width=${width},format=auto${url.pathname}`;
}

/** 既存の公開画像 origin にある画像だけを、format negotiation 付きの指定幅へ縮小する。 */
export function kamakuraImageUrl(source: string, width: number): string {
  if (!Number.isFinite(width) || width <= 0) return source;
  const url = kamakuraMediaImage(source);
  if (!url) return source;
  return transformedUrl(url, Math.min(MAX_IMAGE_WIDTH, Math.max(16, Math.round(width))));
}

/** OG 画像用。拡張子の無い移行素材も含め、既存の公開画像 origin の画像を 1200px・format negotiation 付きにする。 */
export function kamakuraOgImageUrl(source: string): string {
  const url = kamakuraMediaImage(source, true);
  return url ? transformedUrl(url, 1200) : source;
}

/** 公開 HTML の img 用。Cloudflare が client hints または User-Agent から表示幅に合う画像を選ぶ。 */
export function kamakuraResponsiveImageUrl(source: string): string | null {
  const url = kamakuraMediaImage(source);
  if (!url) return null;
  return `${KAMAKURA_MEDIA_ORIGIN}/cdn-cgi/image/width=auto,format=auto${url.pathname}`;
}

/** 背景画像などに使う、幅別の URL（幅の昇順）。変換できない画像は null。 */
export function responsiveImageVariants(source: string, intrinsicWidth?: number, studioOrigin?: string): { width: number; src: string }[] | null {
  const kamakura = kamakuraMediaImage(source);
  if (kamakura) return candidateWidths(intrinsicWidth).map((width) => ({ width, src: transformedUrl(kamakura, width) }));
  if (!studioOrigin || source.length > 8192) return null;
  let url: URL;
  try { url = new URL(source); } catch { return null; }
  if (url.origin !== studioOrigin || url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !STUDIO_IMAGE_PATH.test(url.pathname)) return null;
  return candidateWidths(intrinsicWidth).map((width) => ({ width, src: `${studioOrigin}/cdn-cgi/image/width=${width},format=auto${url.pathname}` }));
}

/** iPhone を含むブラウザーが Client Hints なしでも選べる幅別画像候補。intrinsicWidth は画像そのものの幅（分かるときだけ）。 */
export function kamakuraResponsiveImageSrcSet(source: string, intrinsicWidth?: number): string | null {
  const url = kamakuraMediaImage(source);
  if (!url) return null;
  return candidateWidths(intrinsicWidth).map((width) => `${transformedUrl(url, width)} ${width}w`).join(", ");
}

const STUDIO_IMAGE_PATH = /^\/_niho\/assets\/img_[a-z0-9]{24}\.(?:avif|jpg|png|webp)$/u;

/** Studio 画像（共通 origin の /_niho/assets/）の幅別候補。gif は動きを保つため対象外。 */
export function studioImageSrcSet(source: string, origin: string, intrinsicWidth?: number): string | null {
  if (source.length > 8192) return null;
  let url: URL;
  try { url = new URL(source); } catch { return null; }
  if (url.origin !== origin || url.protocol !== "https:" || url.username || url.password || url.search || url.hash
    || !STUDIO_IMAGE_PATH.test(url.pathname)) return null;
  return candidateWidths(intrinsicWidth).map((width) => `${origin}/cdn-cgi/image/width=${width},format=auto${url.pathname} ${width}w`).join(", ");
}
