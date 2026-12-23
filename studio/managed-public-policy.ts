import { createElement } from "react";
import type { BlockRegistry } from "../src/react.js";
import type { AssetReference, ElementAttributes, ElementNode, EmbedDescriptor, NodeStyle, PageDocument, PageNode, PublicImageRenderHints, PublicPropValue } from "../src/types.js";
import { assetKey, collectAssetReferences, type ResolvedAsset } from "../src/assets.js";
import type { CmsPublicAsset } from "../src/cms-v2.js";
import { isSafePublicUrl } from "../src/validation-utils.js";
import { publicRenderText } from "../src/render-text.js";
import { isFrameOriginAllowed, MANAGED_EMBED_REF, managedEmbedContract, registeredNihoEmbed, type ManagedPublicPolicy } from "./managed-embed-contract.js";
import { DEFAULT_MAP_SETTINGS, mapTileSource, type ManagedMapSettings } from "./managed-map-settings.js";
import { kamakuraOgImageUrl, kamakuraResponsiveImageSrcSet, kamakuraResponsiveImageUrl, responsiveImageVariants, studioImageSrcSet } from "./kamakura-public-images.js";
import { BACKGROUND_IMAGE_BANDS, backgroundImageCandidates } from "../src/css.js";
import type { ManagedD1 } from "./managed-sites.js";

declare const __PUBLIC_NIHO_EMBEDS_PATH__: string;
declare const __PUBLIC_PRESENTATION_PATH__: string;
declare const __PUBLIC_FORMS_PATH__: string;
declare const __PUBLIC_MAP_PATH__: string;
declare const __PUBLIC_FORMS_SITE_KEY__: string;
export const publicScriptPaths = {
  nihoEmbeds: typeof __PUBLIC_NIHO_EMBEDS_PATH__ === "string" ? __PUBLIC_NIHO_EMBEDS_PATH__ : null,
  presentation: typeof __PUBLIC_PRESENTATION_PATH__ === "string" ? __PUBLIC_PRESENTATION_PATH__ : null,
  forms: typeof __PUBLIC_FORMS_PATH__ === "string" ? __PUBLIC_FORMS_PATH__ : null,
  map: typeof __PUBLIC_MAP_PATH__ === "string" ? __PUBLIC_MAP_PATH__ : null
};
/** フォームの Turnstile の site key（公開値）。build のときに入れる。無ければフォームを含むページを公開しない。 */
export const publicFormsSiteKey: string | null = typeof __PUBLIC_FORMS_SITE_KEY__ === "string" && /^[0-9A-Za-z_-]{8,100}$/u.test(__PUBLIC_FORMS_SITE_KEY__) ? __PUBLIC_FORMS_SITE_KEY__ : null;
/** Turnstile の script と確認の枠の配信元。フォームのあるページだけ CSP に足す。 */
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

export type EmbedScope = { siteId: string; pageId: string; locale: string; parentOrigin: string; publicPath: string };
export type PublishedEmbed = { refId: string; src: URL };

/** 登録した埋め込みの接続。公開の入力として、公開1回に1度だけ読む。 */
export type ManagedEmbedConnection = { readonly pageId: string; readonly locale: string; readonly publicPath: string; readonly refId: string; readonly src: string };

/** Site の、この公開 origin の埋め込みの接続をすべて読む。ref の順。 */
export async function managedEmbedConnections(db: ManagedD1, siteId: string, parentOrigin: string): Promise<ManagedEmbedConnection[]> {
  const connections = await db.prepare(`SELECT page_id, locale, public_path, ref_id, src FROM managed_embed_connections
    WHERE site_id = ?1 AND parent_origin = ?2 ORDER BY ref_id`).bind(siteId, parentOrigin)
    .all<{ page_id: string; locale: string; public_path: string; ref_id: string; src: string }>();
  if (!connections.success) return [];
  return (connections.results ?? []).map(({ page_id, locale, public_path, ref_id, src }) => ({ pageId: page_id, locale, publicPath: public_path, refId: ref_id, src }));
}

/**
 * ページの埋め込みのうち、公開設定が許す接続。接続は `connections` が返す（そのページ・言語・公開 path のもの、ref の順）。
 * 埋め込みが無いか、許す埋め込み先が無ければ接続を引かない。
 */
export function publishedEmbeds(document: PageDocument, scope: EmbedScope, policy: ManagedPublicPolicy,
  connections: (scope: EmbedScope) => readonly Pick<ManagedEmbedConnection, "refId" | "src">[]): PublishedEmbed[] {
  if (!policy.frameOrigins.length) return [];
  const refs = new Set<string>();
  const collect = (nodes: readonly PageNode[]) => {
    for (const node of nodes) {
      if (node.type === "element") collect(node.children);
      if (node.type === "component" && node.block === "ManagedEmbed" &&
        typeof node.props.refId === "string" && MANAGED_EMBED_REF.test(node.props.refId)) refs.add(node.props.refId);
    }
  };
  collect(document.body);
  if (!refs.size) return [];
  return connections(scope).flatMap(({ refId, src }) => {
    if (!refs.has(refId)) return [];
    const url = registeredNihoEmbed(src, scope.parentOrigin, scope.publicPath);
    return url && isFrameOriginAllowed(policy.frameOrigins, url.origin, scope.parentOrigin) ? [{ refId, src: url }] : [];
  });
}

/**
 * 背景画像の遅延読み込み。html に data-nw-js を付け、data-nw-lazy-bg の要素の背景画像を、画面に近づくまで止める
 * （LAZY_BACKGROUND_CSS）。JavaScript が動かなければ、属性が付かないので従来どおりすべて読む。
 */
const LAZY_BACKGROUND_SCRIPT = `(()=>{const d=document;d.documentElement.setAttribute("data-nw-js","");d.addEventListener("DOMContentLoaded",()=>{const l=d.querySelectorAll("[data-nw-lazy-bg]"),s=e=>e.removeAttribute("data-nw-lazy-bg");if(!("IntersectionObserver"in window)){l.forEach(s);return}const o=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){s(e.target);o.unobserve(e.target)}},{rootMargin:"100% 0px"});l.forEach(e=>o.observe(e))})})();`;
// 本文の module が遅れても、最初に見えた画像から時間を数えられるよう、画像の描画直前に記録する。
const CAROUSEL_PAINT_SCRIPT = `(()=>{document.documentElement.setAttribute("data-nw-carousel-clock","");document.addEventListener("load",e=>{const i=e.target;if(!(i instanceof HTMLImageElement))return;const s=i.closest('[data-nw-carousel-slide="0"]'),r=s&&s.closest('[data-nw-carousel]');if(!r||r.hasAttribute("data-nw-carousel-visible-seen"))return;requestAnimationFrame(()=>{const b=i.getBoundingClientRect();if(r.hasAttribute("data-nw-carousel-visible-seen")||document.visibilityState!=="visible"||!b.width||!b.height||b.bottom<=0||b.top>=innerHeight||b.right<=0||b.left>=innerWidth)return;r.setAttribute("data-nw-carousel-visible-seen","");r.setAttribute("data-nw-carousel-visible-at",String(Date.now()));if(r.hasAttribute("data-nw-carousel-autoplay")&&!r.hasAttribute("data-nw-carousel-paused")&&!matchMedia("(prefers-reduced-motion: reduce)").matches)r.querySelectorAll('[data-nw-carousel-slide="1"] img[loading="lazy"]').forEach(n=>n.setAttribute("loading","eager"));r.dispatchEvent(new Event("nw-carousel-visible"))})},true)})();`;
export const LAZY_BACKGROUND_CSS = "html[data-nw-js] [data-nw-lazy-bg]{background-image:none!important}html[data-nw-js] [data-nw-lazy-bg]::before{background-image:none!important}";
async function inlineScriptHash(source: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
}

const GOOGLE_TAG = "https://www.googletagmanager.com";
// Google タグの公式の CSP 指定（GA4）。Google タグは送信先（測定 ID）ごとに host を変え、
// analytics.google.com 自体へも送る。CSP の "*." は親ドメイン自体に一致しないので明示する。
const GA4_CSP = {
  script: ["https://*.googletagmanager.com"],
  image: ["https://*.google-analytics.com", "https://*.googletagmanager.com"],
  connect: ["https://*.google-analytics.com", "https://*.analytics.google.com", "https://analytics.google.com", "https://*.googletagmanager.com"]
} as const;

async function ga4PublicTag(measurementId: string | null) {
  if (!measurementId) return null;
  // 計測の設定は先に積み、gtag.js（約190KB）は最初の画面の表示を優先して load の後に読む。
  // gtag.js は読み込まれた時点で dataLayer に積んだ config を1回だけ処理し、page_view を1回送る。
  const source = `window.dataLayer=window.dataLayer||[];function gtag(){window.dataLayer.push(arguments)}`
    + `gtag("consent","default",{ad_storage:"denied",ad_user_data:"denied",ad_personalization:"denied"});`
    + `gtag("set",{allow_google_signals:false,allow_ad_personalization_signals:false});`
    + `gtag("js",new Date());gtag("config","${measurementId}",{page_location:location.origin+location.pathname});`
    + `(function(){function l(){var s=document.createElement("script");s.async=true;s.src="${GOOGLE_TAG}/gtag/js?id=${measurementId}";document.head.appendChild(s)}`
    + `if(document.readyState==="complete")setTimeout(l,0);else window.addEventListener("load",function(){setTimeout(l,0)},{once:true})})();`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return {
    scripts: `<script>${source}</script>`,
    scriptSources: [`'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`, ...GA4_CSP.script],
    imageSources: GA4_CSP.image,
    connectSources: GA4_CSP.connect
  };
}

export function publicResourceSource(value: unknown, parentOrigin: string, allowedOrigins: readonly string[],
  approvedAssetUrls?: { has(url: string): boolean }): string | undefined {
  if (!isSafePublicUrl(value) || value.startsWith("#")) return undefined;
  const resolved = new URL(value, parentOrigin), { origin } = resolved;
  if (origin === parentOrigin) return "'self'";
  return allowedOrigins.includes(origin) || approvedAssetUrls?.has(resolved.href) ? origin : undefined;
}

export async function managedPublicHead({
  measurementId = null, scriptUrls = [], frameSources = [], imageSources = [], mediaSources = [], fontSources = [], styleSources = [], inlineStyles = false, resolveEmbed = false,
  lazyBackgrounds = false, carouselClock = false, forms = false, additionalScriptSources = [], additionalConnectSources = []
}: {
  measurementId?: string | null;
  scriptUrls?: readonly URL[];
  frameSources?: Iterable<string>;
  imageSources?: Iterable<string>;
  mediaSources?: Iterable<string>;
  fontSources?: readonly string[];
  /** 外部 CSS の source（版付きの書体 CSS なら 'self'）。 */
  styleSources?: readonly string[];
  inlineStyles?: boolean;
  resolveEmbed?: boolean;
  /** 背景画像の遅延読み込みの script を head に出す。 */
  lazyBackgrounds?: boolean;
  /** カルーセル画像の初回表示を module の読み込み前から記録する。 */
  carouselClock?: boolean;
  /** フォームのあるページ。Turnstile の script と枠、同じ host への送信を許す。form-action は 'none' のまま。 */
  forms?: boolean;
  additionalScriptSources?: readonly string[];
  additionalConnectSources?: readonly string[];
} = {}) {
  const analytics = await ga4PublicTag(measurementId);
  const lazyScriptHash = lazyBackgrounds ? await inlineScriptHash(LAZY_BACKGROUND_SCRIPT) : null;
  const carouselScriptHash = carouselClock ? await inlineScriptHash(CAROUSEL_PAINT_SCRIPT) : null;
  const directive = (name: string, values: Iterable<string>) => {
    const sources = [...new Set(values)].sort();
    return `${name} ${sources.length ? sources.join(" ") : "'none'"}`;
  };
  return {
    scripts: (lazyScriptHash ? `<script>${LAZY_BACKGROUND_SCRIPT}</script>` : "") + (carouselScriptHash ? `<script>${CAROUSEL_PAINT_SCRIPT}</script>` : "")
      + scriptUrls.map((url) => `<script type="module" src="${url.pathname}"></script>`).join("") + (analytics?.scripts ?? ""),
    csp: [
      "default-src 'none'",
      directive("script-src", [...(lazyScriptHash ? [lazyScriptHash] : []), ...(carouselScriptHash ? [carouselScriptHash] : []), ...scriptUrls.map(({ href }) => href), ...additionalScriptSources, ...(forms ? [TURNSTILE_ORIGIN] : []), ...(analytics?.scriptSources ?? [])]),
      directive("style-src", [...styleSources, ...(inlineStyles ? ["'unsafe-inline'"] : [])]),
      directive("img-src", [...imageSources, ...(analytics?.imageSources ?? [])]),
      directive("media-src", mediaSources), directive("font-src", fontSources), directive("frame-src", [...frameSources, ...(forms ? [TURNSTILE_ORIGIN] : [])]),
      directive("connect-src", [...(resolveEmbed || forms ? ["'self'"] : []), ...additionalConnectSources, ...(analytics?.connectSources ?? [])]),
      "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"
    ].join("; ")
  };
}

function frameOrigin(embed: EmbedDescriptor): string | undefined {
  if (!embed.source || embed.provider === "blank" || embed.provider === "x") return undefined;
  return new URL(embed.source).origin;
}

export type PublicImageDimensions = ReadonlyMap<string, { readonly width: number; readonly height: number }>;

/**
 * ページが使える素材の引き方。URL は公開 origin で絶対にしたもの。公開は、引いた参照・URL を route の入力として記録する。
 * 配列で渡すときは、配列の素材と、URL ごとの寸法（`imageDimensions`）から作る。
 */
export type PublicAssetLookup = {
  readonly asset: (reference: AssetReference) => CmsPublicAsset | undefined;
  /** このページの素材の URL か（許可していない origin でも出してよい）。 */
  readonly approved: (url: string) => boolean;
  readonly size: (url: string) => { readonly width: number; readonly height: number } | undefined;
};

function publicAssetLookup(assetManifest: readonly CmsPublicAsset[], imageDimensions: PublicImageDimensions, parentOrigin: string): PublicAssetLookup {
  const approvedAssetUrls = new Set(assetManifest.map(({ url }) => new URL(url, parentOrigin).href));
  const manifest = new Map(assetManifest.map((asset) => [assetKey(asset.reference), asset]));
  // URL で置いた画像（CMS の本文など）も、同じ URL の素材の寸法が分かれば width・height を出す（読み込み前に縦横比を決める）。
  // サイト内の path と完全な URL は、公開 origin で同じ URL にそろえて照らす。
  const absolute = (url: string) => { try { return new URL(url, parentOrigin).href; } catch { return url; } };
  const sizeByUrl = new Map([...imageDimensions].map(([url, size]) => [absolute(url), size] as const));
  for (const { url, width, height } of assetManifest) if (width !== null && height !== null) sizeByUrl.set(absolute(url), { width, height });
  return { asset: (reference) => manifest.get(assetKey(reference)), approved: (url) => approvedAssetUrls.has(url), size: (url) => sizeByUrl.get(url) };
}

/** 画像の表示幅の見込み（sizes）。節点の幅が px なら、幅の段ごとにその値。それ以外の段は 100vw。 */
export function layoutImageSizes(style: NodeStyle | undefined): string {
  const px = (value: unknown) => typeof value === "number" && value > 0 ? value
    : typeof value === "string" && /^\d+(?:\.\d+)?px$/u.test(value.trim()) ? Number.parseFloat(value) : undefined;
  const tiers = [{ minWidth: 0, width: style?.base?.width }, ...(style?.responsive ?? []).map(({ minWidth, declarations }) => ({ minWidth, width: declarations.width }))];
  const entries: { minWidth: number; size: string }[] = [];
  let current: unknown;
  for (const { minWidth, width } of tiers) {
    if (width !== undefined) current = width;
    const size = px(current) === undefined ? "100vw" : `${px(current)}px`;
    if (entries.at(-1)?.size !== size) entries.push({ minWidth, size });
  }
  return entries.reverse().map(({ minWidth, size }) => minWidth ? `(min-width:${minWidth}px) ${size}` : size).join(", ");
}

export function planManagedPublicRender(document: PageDocument, policy: ManagedPublicPolicy, parentOrigin: string, embeds: readonly PublishedEmbed[],
  assetManifest: readonly CmsPublicAsset[] | PublicAssetLookup = [], studioImageOrigin?: string, imageDimensions: PublicImageDimensions = new Map(),
  pathPrefix = "") {
  const frames = new Set<string>(), images = new Set<string>(), media = new Set<string>();
  let presentation = false, managedEmbed = false, carouselClock = false, map = false;
  const runtimeUrl = (path: string) => new URL(`${pathPrefix}${path}`, parentOrigin);
  /** CMS の地図の枠に、地図を描くプログラムと画像の配信元を書く。位置の無い枠は出さないので、何も読まない。 */
  const mapAttributes = (tiles: ManagedMapSettings | undefined): ElementAttributes => {
    const source = tiles ?? DEFAULT_MAP_SETTINGS;
    // data: は、拡大・縮小のときに Leaflet が読み込みを中止するために差し替える 1px の画像。
    images.add(mapTileSource(source.tileUrl)).add("data:");
    return { "data-nw-cms-map-script": runtimeUrl(publicScriptPaths.map!).pathname, "data-nw-cms-map-tiles": source.tileUrl,
      "data-nw-cms-map-attribution": source.attribution,
      ...(source.attributionUrl ? { "data-nw-cms-map-attribution-url": source.attributionUrl } : {}),
      ...(tiles ? {} : { "data-nw-cms-map-low-attribution": DEFAULT_MAP_SETTINGS.lowZoomAttribution }) };
  };
  let prioritizedImage = false;
  // main があれば、その前（共通のヘッダー）の画像は遅らせず、優先も付けない。優先は本文（main）の最初の画像に付ける。
  const hasMain = (nodes: readonly PageNode[]): boolean => nodes.some((node) => node.type === "element" && (node.tag === "main" || hasMain(node.children)));
  let region: "before-main" | "content" = hasMain(document.body) ? "before-main" : "content";
  const imageHints: Record<string, PublicImageRenderHints> = {};
  let heroBackground: { readonly style?: NodeStyle } | undefined;
  const embedByRef = new Map(embeds.map(({ refId, src }) => [refId, src.origin]));
  const assets = Array.isArray(assetManifest) ? publicAssetLookup(assetManifest, imageDimensions, parentOrigin) : assetManifest as PublicAssetLookup;
  const absolute = (url: string) => { try { return new URL(url, parentOrigin).href; } catch { return url; } };
  const resource = (value: unknown) => publicResourceSource(value, parentOrigin, policy.resourceOrigins, { has: assets.approved });
  const resourceAttributes = ["src", "srcSet", "poster"] as const;
  const fallbackImage = (node: ElementNode): ElementNode => {
    const alt = node.attrs?.alt;
    const attrs = typeof alt === "string" && alt ? { role: "img", "aria-label": alt } : { "aria-hidden": "true" };
    return { type: "element", id: node.id, tag: "span", attrs, ...(node.style && { style: node.style }), children: [] };
  };
  const project = (nodes: readonly PageNode[]): PageNode[] => nodes.map((node): PageNode => {
    if (node.type === "component" && node.block === "ManagedEmbed") {
      const origin = embedByRef.get(String(node.props.refId));
      if (!origin || !publicScriptPaths.nihoEmbeds) return { type: "element", id: node.id, tag: "div", children: [] };
      frames.add(origin);
      managedEmbed = true;
      return node;
    }
    // main 自身の背景画像も本文として扱うため、背景画像の判定より前に main に入る。
    if (node.type === "element" && node.tag === "main" && region === "before-main") region = "content";
    // 背景画像（要素とコンポーネント）: main より前（共通のヘッダー）はそのまま、main の最初の背景画像は先に読み（preload）、
    // それ以外は遅延読み込み。
    if (node.type === "element" || node.type === "component") {
      const backgroundTiers = [node.style?.base, ...(node.style?.responsive ?? []).map(({ declarations }) => declarations)];
      if (backgroundTiers.some((values) => values?.backgroundImage && values.backgroundImage !== "none")) {
        if (region === "before-main") { /* 最初の画面 */ }
        else if (!heroBackground) heroBackground = node;
        else imageHints[node.id] = { ...imageHints[node.id], lazyBackground: true };
      }
    }
    if (node.type !== "element") return node;
    if (node.attrs?.["data-nw-overlay"] !== undefined || node.attrs?.["data-nw-cms-search-input"] !== undefined || node.attrs?.["data-nw-cms-filter"] !== undefined
      || node.attrs?.["data-nw-cms-search-status"] !== undefined) presentation = true;
    if (node.embed) {
      const origin = frameOrigin(node.embed);
      const needsPresentation = ["lottie", "facebook", "instagram"].includes(node.embed.provider);
      if (!origin || !isFrameOriginAllowed(policy.frameOrigins, origin, parentOrigin) || needsPresentation && !publicScriptPaths.presentation) {
        return { ...node, embed: { provider: node.embed.provider, title: node.embed.title } };
      }
      presentation ||= needsPresentation;
      frames.add(origin);
    }
    const attrs = node.attrs && { ...node.attrs };
    if (attrs) for (const key of resourceAttributes) {
      if (attrs[key] !== undefined && !resource(attrs[key])) delete attrs[key];
    }
    if (node.tag === "img" && !node.asset && !attrs?.src) {
      if (!attrs?.srcSet) return fallbackImage(node);
      attrs.src = attrs.srcSet;
    }
    if (node.tag === "video" && !node.asset && !attrs?.src) {
      const caption = [attrs?.["aria-label"], attrs?.title].find((value): value is string => typeof value === "string" && !!value.trim()) ?? publicRenderText(document.locale).video;
      return { type: "element", id: node.id, tag: "span", ...(node.style && { style: node.style }),
        children: [{ type: "text", text: caption }] };
    }
    const children = project(node.children);
    if (node.interaction?.type === "video-toggle") {
      const video = children[0];
      if (video?.type !== "element" || video.tag !== "video") {
        const { interaction: _interaction, ...wrapper } = node;
        return { ...wrapper, children: children.slice(0, 1) };
      }
    }
    if (node.interaction) presentation = true;
    if (node.interaction?.type === "carousel" && node.interaction.binding.autoplayMs && node.interaction.binding.initiallyPlaying !== false) carouselClock = true;
    const fallback = children.at(-1), original = node.children.at(-1);
    if (node.tag === "picture" && fallback?.type === "element" && fallback.tag !== "img" && original?.type === "element") {
      const source = children.find((child): child is ElementNode => child.type === "element" && child.tag === "source" && typeof child.attrs?.srcSet === "string");
      const alternative = source?.attrs?.srcSet;
      if (typeof alternative !== "string") return { ...node, tag: "span", children: [fallback] };
      const attrs: ElementAttributes = { ...original.attrs, src: alternative };
      delete attrs.srcSet;
      children[children.length - 1] = { ...original, attrs };
    }
    // picture の source も img と同じく、変換した幅別の候補にする（原寸の 1 本のままだと、その幅の画面で原寸を読む）。
    if (node.tag === "picture") {
      const image = children.at(-1);
      const imageSizes = image?.type === "element" && image.tag === "img" ? imageHints[image.id]?.sizes : undefined;
      for (const source of children) {
        if (source.type !== "element" || source.tag !== "source" || typeof source.attrs?.srcSet !== "string") continue;
        const url = source.attrs.srcSet, intrinsicWidth = assets.size(absolute(url))?.width;
        const candidates = kamakuraResponsiveImageSrcSet(url, intrinsicWidth) ?? (studioImageOrigin ? studioImageSrcSet(url, studioImageOrigin, intrinsicWidth) : null);
        if (candidates) imageHints[source.id] = { srcSet: candidates, sizes: imageSizes ?? "100vw" };
      }
    }
    if (node.tag === "img") {
      if (!node.asset && attrs && typeof attrs.src === "string" && attrs.width === undefined && attrs.height === undefined) {
        const size = assets.size(absolute(attrs.src));
        if (size) { attrs.width = size.width; attrs.height = size.height; }
      }
      const assetUrl = node.asset ? assets.asset(node.asset)?.url : undefined;
      const imageSource = node.asset ? (resource(assetUrl) ? assetUrl : undefined) : typeof attrs?.src === "string" ? attrs.src : undefined;
      const hints: PublicImageRenderHints = {};
      let candidateSizes = false;
      if (!attrs?.srcSet && imageSource) {
        // 画像そのものの幅（素材の記録）。分かれば、それより広い候補を出さない。
        const intrinsicWidth = (node.asset ? assets.asset(node.asset)?.width : assets.size(absolute(imageSource))?.width) ?? undefined;
        const candidates = kamakuraResponsiveImageSrcSet(imageSource, intrinsicWidth)
          ?? (studioImageOrigin ? studioImageSrcSet(imageSource, studioImageOrigin, intrinsicWidth) : null);
        if (candidates) {
          hints.srcSet = candidates;
          candidateSizes = true;
          if (!node.asset && attrs && typeof attrs.src === "string") attrs.src = kamakuraResponsiveImageUrl(attrs.src) ?? attrs.src;
        }
      } else if (attrs?.srcSet) candidateSizes = true;

      const hasSource = !!imageSource || typeof attrs?.srcSet === "string";
      if (region === "before-main") { /* 最初の画面にあるので既定の読み込みのまま */ }
      else if (hasSource && !prioritizedImage && attrs?.loading !== "lazy") {
        hints.fetchPriority = "high";
        prioritizedImage = true;
      } else if (hasSource) {
        if (attrs?.loading === undefined) hints.loading = "lazy";
        if (attrs?.decoding === undefined) hints.decoding = "async";
      }
      // 遅延読み込みの画像は、ブラウザが実際の表示幅で候補を選ぶ（sizes=auto）。それ以外は節点の幅から見込む。
      if (candidateSizes) {
        const lazy = (hints.loading ?? attrs?.loading) === "lazy";
        hints.sizes = `${lazy ? "auto, " : ""}${layoutImageSizes(node.style)}`;
      }
      if (Object.keys(hints).length) imageHints[node.id] = hints;
    }
    if (attrs?.["data-nw-cms-map"] !== undefined && attrs.hidden !== true && publicScriptPaths.map && publicScriptPaths.presentation) {
      Object.assign(attrs, mapAttributes(policy.map));
      presentation = map = true;
    }
    return { ...node, ...(attrs && { attrs }), children };
  });
  const body = project(document.body);
  const collectMedia = (nodes: readonly PageNode[]) => {
    for (const node of nodes) {
      if (node.type !== "element") continue;
      if (node.tag !== "video" || typeof node.attrs?.src === "string") {
        for (const key of resourceAttributes) {
          const source = resource(node.attrs?.[key]);
          if (source) (node.tag === "video" && key === "src" ? media : images).add(source);
        }
      }
      collectMedia(node.children);
    }
  };
  collectMedia(body);
  const meta = document.meta && { ...document.meta };
  const faviconSource = resource(meta?.favicon);
  if (faviconSource) images.add(faviconSource);
  else if (meta) delete meta.favicon;
  // ページに favicon が無ければ、サイトの favicon を描画時に使う（managedSiteMetadata）。
  const siteFaviconSource = faviconSource ? undefined : resource(policy.seo.favicon);
  if (siteFaviconSource) images.add(siteFaviconSource);
  const defaultOgSource = resource(policy.seo.defaultOgImage);
  if (defaultOgSource) images.add(defaultOgSource);
  if (meta?.ogImage && "src" in meta.ogImage) {
    const source = resource(meta.ogImage.src);
    if (!source) delete meta.ogImage;
    else {
      images.add(source);
      meta.ogImage = { ...meta.ogImage, src: kamakuraOgImageUrl(meta.ogImage.src) };
    }
  }
  const rendered = { ...document, body, ...(meta && { meta }) };
  const resolvedAssets: Record<string, ResolvedAsset> = {};
  for (const { reference, target } of collectAssetReferences(rendered)) {
    const key = assetKey(reference), asset = assets.asset(reference);
    const source = resource(asset?.url);
    if (!asset || !source) continue;
    const optimized = target === "video" ? null : target === "ogImage"
      ? kamakuraOgImageUrl(asset.url) : kamakuraResponsiveImageUrl(asset.url);
    const variants = target === "background" ? responsiveImageVariants(asset.url, asset.width ?? undefined, studioImageOrigin) : null;
    resolvedAssets[key] = { ...resolvedAssets[key], src: resolvedAssets[key]?.src ?? optimized ?? asset.url, ...(asset.width === null ? {} : { width: asset.width }),
      ...(asset.height === null ? {} : { height: asset.height }), ...(variants?.length ? { variants } : {}) };
    if (target === "video") media.add(source);
    else if (target !== "ogImage") images.add(source);
  }
  const scriptUrls = [managedEmbed ? publicScriptPaths.nihoEmbeds : null, presentation ? publicScriptPaths.presentation : null]
    .flatMap((path) => path ? [runtimeUrl(path)] : []);
  const lazyBackgrounds = Object.values(imageHints).some(({ lazyBackground }) => lazyBackground);
  return {
    document: rendered,
    assets: resolvedAssets,
    imageHints,
    /** head に出す、最初の背景画像の先読み（画面の幅の段ごと）。 */
    preloads: heroBackground ? backgroundPreloads(heroBackground.style, resolvedAssets) : "",
    /** ページに favicon が無いとき、head に出してよいサイトの favicon（許可された origin か、この Site の素材として引けた URL）。 */
    siteFavicon: siteFaviconSource ? policy.seo.favicon : undefined,
    siteOgImage: defaultOgSource ? policy.seo.defaultOgImage : null,
    /** 背景画像を遅延読み込みにするときの CSS（公開 CSS に足す）。 */
    css: lazyBackgrounds ? LAZY_BACKGROUND_CSS : "",
    head: (measurementId: string | null, fontSources?: readonly string[], styleSources?: readonly string[], forms = false,
      additionalScriptSources: readonly string[] = [], additionalConnectSources: readonly string[] = []) => managedPublicHead({
      measurementId, scriptUrls: forms && publicScriptPaths.forms ? [...scriptUrls, runtimeUrl(publicScriptPaths.forms)] : scriptUrls, frameSources: frames, imageSources: images, mediaSources: media, ...(fontSources ? { fontSources } : {}),
      ...(styleSources ? { styleSources } : {}),
      inlineStyles: true, resolveEmbed: managedEmbed, lazyBackgrounds, carouselClock, forms, additionalConnectSources,
      // 地図のプログラムは枠が画面に近づいたときに読むので、<script> は出さずに CSP だけに足す。
      additionalScriptSources: map ? [...additionalScriptSources, runtimeUrl(publicScriptPaths.map!).href] : additionalScriptSources
    })
  };
}

/**
 * 最初の背景画像の preload。CSS の中の画像はブラウザの先読みに見えないため、head で先に読ませる。
 * 基本の段の画像が効く幅の段ごとに、CSS の image-set と同じ版を imagesrcset で出す。
 */
function backgroundPreloads(style: NodeStyle | undefined, assets: Readonly<Record<string, ResolvedAsset>>): string {
  const reference = style?.base?.backgroundImage;
  if (!reference || reference === "none") return "";
  const asset = Array.isArray(reference) ? reference.find((layer) => typeof layer !== "string") : reference;
  if (!asset) return "";
  const resolved = assets[assetKey(asset.asset)];
  if (!resolved) return "";
  const attr = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  if (!resolved.variants?.length) return `<link rel="preload" as="image" href="${attr(resolved.src)}" fetchpriority="high">`;
  // 広い段で別の背景画像に替わるなら、その幅より狭い段だけ。
  const until = Math.min(...(style?.responsive ?? []).filter(({ declarations }) => declarations.backgroundImage !== undefined).map(({ minWidth }) => minWidth), Infinity);
  return BACKGROUND_IMAGE_BANDS.filter(({ min }) => min < until).map(({ min, max }, index, bands) => {
    const last = index === bands.length - 1, upper = Math.min(last && until === Infinity ? Infinity : max, until - 1);
    const media = [min ? `(min-width:${min}px)` : "", upper !== Infinity ? `(max-width:${upper}px)` : ""].filter(Boolean).join(" and ");
    const srcset = backgroundImageCandidates(resolved.variants!, max).map(({ src, density }) => `${src} ${density}x`).join(", ");
    return `<link rel="preload" as="image" imagesrcset="${attr(srcset)}" media="${media}" fetchpriority="high">`;
  }).join("");
}

export const managedPublicBlocks = {
  ManagedEmbed: {
    ...managedEmbedContract,
    component: ({ refId, background, initialHeight, autoHeight }: Record<string, PublicPropValue>) => createElement("div", {
      "data-managed-embed-ref": refId, "data-managed-embed-background": background, "data-managed-embed-height": initialHeight,
      "data-managed-embed-fixed-height": autoHeight === false ? "" : undefined,
      "data-nw-slot": "frame", style: { minHeight: Number(initialHeight), overflow: "hidden" }
    }, createElement("p", { "data-managed-embed-status": "", role: "status" }))
  }
} satisfies BlockRegistry;
