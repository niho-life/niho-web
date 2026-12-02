import { createElement } from "react";
import type { BlockRegistry } from "../src/react.js";
import type { AssetReference, ElementAttributes, ElementNode, EmbedDescriptor, PageDocument, PageNode, PublicImageRenderHints, PublicPropValue } from "../src/types.js";
import { assetKey, collectAssetReferences, type ResolvedAsset } from "../src/assets.js";
import type { CmsPublicAsset } from "../src/cms-v2.js";
import { isSafePublicUrl } from "../src/validation-utils.js";
import { publicRenderText } from "../src/render-text.js";
import { MANAGED_EMBED_REF, managedEmbedContract, registeredNihoEmbed, type ManagedPublicPolicy } from "./managed-embed-contract.js";
import { kamakuraOgImageUrl, kamakuraResponsiveImageSrcSet, kamakuraResponsiveImageUrl, studioImageSrcSet } from "./kamakura-public-images.js";
import type { ManagedD1 } from "./managed-sites.js";

declare const __PUBLIC_NIHO_EMBEDS_PATH__: string;
declare const __PUBLIC_PRESENTATION_PATH__: string;
export const publicScriptPaths = {
  nihoEmbeds: typeof __PUBLIC_NIHO_EMBEDS_PATH__ === "string" ? __PUBLIC_NIHO_EMBEDS_PATH__ : null,
  presentation: typeof __PUBLIC_PRESENTATION_PATH__ === "string" ? __PUBLIC_PRESENTATION_PATH__ : null
};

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
    return url && policy.frameOrigins.includes(url.origin) ? [{ refId, src: url }] : [];
  });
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
  const source = `window.dataLayer=window.dataLayer||[];function gtag(){window.dataLayer.push(arguments)}gtag("js",new Date());gtag("config","${measurementId}",{allow_google_signals:false,allow_ad_personalization_signals:false,page_location:location.origin+location.pathname});`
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
  measurementId = null, scriptUrls = [], frameSources = [], imageSources = [], mediaSources = [], fontSources = [], styleSources = [], inlineStyles = false, resolveEmbed = false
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
} = {}) {
  const analytics = await ga4PublicTag(measurementId);
  const directive = (name: string, values: Iterable<string>) => {
    const sources = [...new Set(values)].sort();
    return `${name} ${sources.length ? sources.join(" ") : "'none'"}`;
  };
  return {
    scripts: scriptUrls.map((url) => `<script type="module" src="${url.pathname}"></script>`).join("") + (analytics?.scripts ?? ""),
    csp: [
      "default-src 'none'",
      directive("script-src", [...scriptUrls.map(({ href }) => href), ...(analytics?.scriptSources ?? [])]),
      directive("style-src", [...styleSources, ...(inlineStyles ? ["'unsafe-inline'"] : [])]),
      directive("img-src", [...imageSources, ...(analytics?.imageSources ?? [])]),
      directive("media-src", mediaSources), directive("font-src", fontSources), directive("frame-src", frameSources),
      directive("connect-src", [...(resolveEmbed ? ["'self'"] : []), ...(analytics?.connectSources ?? [])]),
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

export function planManagedPublicRender(document: PageDocument, policy: ManagedPublicPolicy, parentOrigin: string, embeds: readonly PublishedEmbed[],
  assetManifest: readonly CmsPublicAsset[] | PublicAssetLookup = [], studioImageOrigin?: string, imageDimensions: PublicImageDimensions = new Map()) {
  const frames = new Set<string>(), images = new Set<string>(), media = new Set<string>();
  let presentation = false, managedEmbed = false;
  let prioritizedImage = false;
  // main があれば、その前（共通のヘッダー）の画像は遅らせず、優先も付けない。優先は本文（main）の最初の画像に付ける。
  const hasMain = (nodes: readonly PageNode[]): boolean => nodes.some((node) => node.type === "element" && (node.tag === "main" || hasMain(node.children)));
  let region: "before-main" | "content" = hasMain(document.body) ? "before-main" : "content";
  const imageHints: Record<string, PublicImageRenderHints> = {};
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
    if (node.type !== "element") return node;
    if (node.attrs?.["data-nw-overlay"] !== undefined) presentation = true;
    if (node.embed) {
      const origin = frameOrigin(node.embed);
      const needsPresentation = ["lottie", "facebook", "instagram"].includes(node.embed.provider);
      if (!origin || !policy.frameOrigins.includes(origin) || needsPresentation && !publicScriptPaths.presentation) {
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
    if (node.tag === "main" && region === "before-main") region = "content";
    const children = project(node.children);
    if (node.interaction?.type === "video-toggle") {
      const video = children[0];
      if (video?.type !== "element" || video.tag !== "video") {
        const { interaction: _interaction, ...wrapper } = node;
        return { ...wrapper, children: children.slice(0, 1) };
      }
    }
    if (node.interaction) presentation = true;
    const fallback = children.at(-1), original = node.children.at(-1);
    if (node.tag === "picture" && fallback?.type === "element" && fallback.tag !== "img" && original?.type === "element") {
      const source = children.find((child): child is ElementNode => child.type === "element" && child.tag === "source" && typeof child.attrs?.srcSet === "string");
      const alternative = source?.attrs?.srcSet;
      if (typeof alternative !== "string") return { ...node, tag: "span", children: [fallback] };
      const attrs: ElementAttributes = { ...original.attrs, src: alternative };
      delete attrs.srcSet;
      children[children.length - 1] = { ...original, attrs };
    }
    if (node.tag === "img") {
      if (!node.asset && attrs && typeof attrs.src === "string" && attrs.width === undefined && attrs.height === undefined) {
        const size = assets.size(absolute(attrs.src));
        if (size) { attrs.width = size.width; attrs.height = size.height; }
      }
      const assetUrl = node.asset ? assets.asset(node.asset)?.url : undefined;
      const imageSource = node.asset ? (resource(assetUrl) ? assetUrl : undefined) : typeof attrs?.src === "string" ? attrs.src : undefined;
      const hints: PublicImageRenderHints = {};
      if (!attrs?.srcSet && imageSource) {
        // 画像そのものの幅（素材の記録）。分かれば、それより広い候補を出さない。
        const intrinsicWidth = (node.asset ? assets.asset(node.asset)?.width : assets.size(absolute(imageSource))?.width) ?? undefined;
        const candidates = kamakuraResponsiveImageSrcSet(imageSource, intrinsicWidth)
          ?? (studioImageOrigin ? studioImageSrcSet(imageSource, studioImageOrigin, intrinsicWidth) : null);
        if (candidates) {
          hints.srcSet = candidates;
          hints.sizes = "100vw";
          if (!node.asset && attrs && typeof attrs.src === "string") attrs.src = kamakuraResponsiveImageUrl(attrs.src) ?? attrs.src;
        }
      } else if (attrs?.srcSet) hints.sizes = "100vw";

      const hasSource = !!imageSource || typeof attrs?.srcSet === "string";
      if (region === "before-main") { /* 最初の画面にあるので既定の読み込みのまま */ }
      else if (hasSource && !prioritizedImage && attrs?.loading !== "lazy") {
        hints.fetchPriority = "high";
        prioritizedImage = true;
      } else if (hasSource) {
        if (attrs?.loading === undefined) hints.loading = "lazy";
        if (attrs?.decoding === undefined) hints.decoding = "async";
      }
      if (Object.keys(hints).length) imageHints[node.id] = hints;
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
    resolvedAssets[key] = { src: optimized ?? asset.url, ...(asset.width === null ? {} : { width: asset.width }), ...(asset.height === null ? {} : { height: asset.height }) };
    if (target === "video") media.add(source);
    else if (target !== "ogImage") images.add(source);
  }
  const scriptUrls = [managedEmbed ? publicScriptPaths.nihoEmbeds : null, presentation ? publicScriptPaths.presentation : null]
    .flatMap((path) => path ? [new URL(path, parentOrigin)] : []);
  return {
    document: rendered,
    assets: resolvedAssets,
    imageHints,
    head: (measurementId: string | null, fontSources?: readonly string[], styleSources?: readonly string[]) => managedPublicHead({
      measurementId, scriptUrls, frameSources: frames, imageSources: images, mediaSources: media, ...(fontSources ? { fontSources } : {}),
      ...(styleSources ? { styleSources } : {}),
      inlineStyles: true, resolveEmbed: managedEmbed
    })
  };
}

export const managedPublicBlocks = {
  ManagedEmbed: {
    ...managedEmbedContract,
    component: ({ refId, background, initialHeight }: Record<string, PublicPropValue>) => createElement("div", {
      "data-managed-embed-ref": refId, "data-managed-embed-background": background, "data-managed-embed-height": initialHeight,
      "data-nw-slot": "frame", style: { minHeight: Number(initialHeight), overflow: "hidden" }
    }, createElement("p", { "data-managed-embed-status": "", role: "status" }))
  }
} satisfies BlockRegistry;
