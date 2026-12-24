import { resolvePageLink } from "./presentation-links.js";
import { resolvePageStyles, type SiteStyles } from "./site-styles.js";
import { createContext, createElement, Fragment, memo, useContext, useMemo, useRef, type ComponentType, type CSSProperties, type ReactElement, type ReactNode } from "react";
import type { BlockContract, CarouselBinding, PageDocument, PageNode, PublicImageRenderHints, PublicPropValue, SitePresentation, SitePresentationExternalFrame, SitePresentationHostView, SitePresentationOverlay } from "./types.js";
import { parsePageDocument } from "./document.js";
import { canvasNodeStyleValues, canvasTokenStyleValues, cssForDocument, nodeClassNames, pageScope, pageScopeKey, resolveViewportHeightUnits, sameCanvasCssShape } from "./css.js";
/**
 * @internal 編集画面のキャンバスの中では true。ホストが自分の表示部品で PageRenderer を描いても、
 * ノードに data-nw-owner を出し、CSS も属性で選ぶ（エディタの選択・編集の境界が owner を使うため）。
 */
export const NodeOwnerAttributesContext = createContext(false);
import { parseResolvedAssets, resolvedAsset, type ResolvedAssetMap } from "./assets.js";
import { cssForValidatedSitePresentation, parseSitePresentation, presentationLayoutDocument, sitePresentationHostViewKey } from "./presentation.js";
import { editorRendererToken, editorRendererTokenProp } from "./editor-renderer-token.js";
import { iconGlyph } from "./icons.js";
import { publicRenderText } from "./render-text.js";
import { projectItemLists } from "./item-list.js";
import { isFrameOriginAllowed, isTrustedNihoTravelEmbedSource, nihoTravelPreviewSource, normalizeEmbedSource, parseBlankEmbedRegistry, resolveBlankEmbed, type BlankEmbedRegistry } from "./embeds.js";

export type BlockDefinition = BlockContract & {
  /** ホストアプリが所有する同期 React コンポーネント。JSON から実行コードを読まない。 */
  component: ComponentType<Record<string, PublicPropValue>>;
};
export type BlockRegistry = Readonly<Record<string, BlockDefinition>>;
export type OverlayBinding = Pick<SitePresentationOverlay, "id" | "triggerIds" | "closeIds">;
/** 実行コード側だけで指定する外部frame policy。snapshotから権限を要求できず、popup権限はpopupSourcesに一致するときだけ返す。 */
export type ExternalFramePolicy = (frame: Readonly<SitePresentationExternalFrame>) => "blocked" | "opaque" | "retain-origin" | "retain-origin-popups";
export function createExternalFramePolicy({ parentOrigin, sources, siteSources, popupSources = [] }: { parentOrigin: string; sources: readonly string[]; siteSources?: readonly string[]; popupSources?: readonly string[] }): ExternalFramePolicy {
  const parent = new URL(parentOrigin);
  const parseSources = (list: readonly string[] | undefined) => {
    if (!Array.isArray(list) || list.length > 16) throw new Error("Invalid external frame policy");
    return list.map((source) => {
      if (typeof source !== "string") throw new Error("Invalid external frame policy");
      const url = new URL(source);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.origin === parent.origin) throw new Error("Frame origin retention requires a trusted external HTTPS source");
      return url;
    });
  };
  const allowed = parseSources(sources);
  const siteAllowed = siteSources === undefined ? undefined : parseSources(siteSources);
  const popupAllowed = parseSources(popupSources);
  const matches = (source: URL, candidate: URL, prefix: boolean) => source.origin === candidate.origin && (source.pathname === candidate.pathname || prefix && candidate.pathname.startsWith(source.pathname.endsWith("/") ? source.pathname : `${source.pathname}/`));
  return (frame) => {
    let url: URL;
    try { url = new URL(frame.src); } catch { return siteAllowed ? "blocked" : "opaque"; }
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return siteAllowed ? "blocked" : "opaque";
    // siteSources を渡さない従来の使い方: sources との完全一致だけがorigin維持、他はopaque。
    if (siteAllowed === undefined) {
      if (!allowed.some((source) => matches(source, url, false))) return "opaque";
      return popupAllowed.some((source) => matches(source, url, false)) ? "retain-origin-popups" : "retain-origin";
    }
    // サイト単位の許可の外は読み込まない。許可の中でも、origin維持は実行コードの上限（sources）にも一致するときだけで、
    // 一致しない不変embedなどは権限なし（allow-same-originなし）のopaque iframeにする。
    if (!siteAllowed.some((source) => matches(source, url, true))) return "blocked";
    if (!allowed.some((source) => matches(source, url, true))) return "opaque";
    return popupAllowed.some((source) => matches(source, url, true)) ? "retain-origin-popups" : "retain-origin";
  };
}
export type PageRendererProps = {
  document: unknown; blocks?: BlockRegistry;
  siteStyles?: SiteStyles;
  /** ホストが解決した素材。描画前に検証する。 */
  assets?: ResolvedAssetMap;
  /** 解決できない素材画像。既定は描画しない。placeholder はエディター用。 */
  missingAssets?: "omit" | "placeholder";
  /** @internal SitePageRendererが検証済みの表示専用URL対応を渡す。 */
  links?: SitePresentation["links"];
  /** @internal SitePageRendererが検証済みoverlay controlへ付ける既知属性。 */
  overlayBindings?: readonly OverlayBinding[];
  /** @internal SitePageRendererが検証済みhost block viewを解決する。 */
  hostViews?: readonly SitePresentationHostView[];
  /** @internal host view文書に既知属性だけを付ける。 */
  hostViewBinding?: SitePresentationHostView;
  /** display-only host viewの優先方法。公開hostはfallback/offで実componentを選べる。 */
  hostViewMode?: "prefer" | "fallback" | "off";
  externalFramePolicy?: ExternalFramePolicy;
  /** trusted host code が作った Blank iframe registry。文書の key を固定 URL と sandbox へ解決する。 */
  blankEmbeds?: BlankEmbedRegistry;
  /**
   * @internal エディターのキャンバスだけが渡す。viewportHeight は viewport 高さの単位を倍率 100% の高さの px に置き換える基準、
   * siteOrigin は文書の root-relative な画像 URL（`/x.svg`）をサイトの公開 origin で解決する（キャンバスの iframe は Studio の origin のため）。
   */
  canvas?: { viewportHeight?: number | undefined; siteOrigin?: string | undefined; /** Studio previewだけで標準media操作を許可する。 */ interactive?: boolean | undefined; /** 直接編集した節点 ID ごとの世代。変わった節点は key が変わり、React が DOM を作り直す。 */ nodeGenerations?: Readonly<Record<string, number>> | undefined } | undefined;
  /** @internal Studio-native publication supplies trusted, generated image hints without mutating the saved page document. */
  imageHints?: Readonly<Record<string, PublicImageRenderHints>> | undefined;
};

const canvasCssText = (css: string, canvas: PageRendererProps["canvas"]) => canvas?.viewportHeight ? resolveViewportHeightUnits(css, canvas.viewportHeight) : css;
const rootRelative = (value: string) => value.startsWith("/") && !value.startsWith("//");
const embedAllow = { map: undefined, youtube: "encrypted-media; picture-in-picture; fullscreen", vimeo: "picture-in-picture; fullscreen" } as const;
/** 埋め込みの中身は、埋め込みの箱（flex の縦並び）の高さいっぱいに広げる。箱の高さが % で決まらないときも flex で伸ばす。 */
const embedPlayerStyle: CSSProperties = { display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0, width: "100%", height: "100%" };
const embedLabel = { map: "Map", youtube: "YouTube", vimeo: "Vimeo", lottie: "Lottie", facebook: "Facebook", x: "X", instagram: "Instagram", blank: "Blank", url: "外部URL" } as const;
const emptyBlocks: BlockRegistry = Object.freeze({});
const emptyOverlayBindings: readonly OverlayBinding[] = Object.freeze([]);
const emptyHostViews: readonly SitePresentationHostView[] = Object.freeze([]);
const emptyAssets: ResolvedAssetMap = Object.freeze({});
function withSiteOrigin(attrs: Record<string, unknown>, siteOrigin: string): void {
  if (typeof attrs.src === "string" && rootRelative(attrs.src)) attrs.src = siteOrigin + attrs.src;
  if (typeof attrs.poster === "string" && rootRelative(attrs.poster)) attrs.poster = siteOrigin + attrs.poster;
  if (typeof attrs.srcSet === "string") attrs.srcSet = attrs.srcSet.split(",").map((entry) => { const trimmed = entry.trim(); return rootRelative(trimmed) ? siteOrigin + trimmed : trimmed; }).join(", ");
}

type VideoInteractionChild = { role: "video" | "button"; ready: boolean };
function carouselAttributes(attrs: Record<string, unknown>, nodeId: string, rootId: string, key: string, binding: CarouselBinding): void {
  if (rootId === nodeId) {
    attrs["data-nw-carousel"] = key;
    attrs["data-nw-carousel-loop"] = String(binding.loop !== false);
    attrs["data-nw-carousel-swipe"] = String(binding.swipe === true);
    if (binding.fadeMs !== undefined) attrs["data-nw-carousel-fade"] = binding.fadeMs;
    if (binding.autoplayMs !== undefined) attrs["data-nw-carousel-autoplay"] = binding.autoplayMs;
    if (binding.initiallyPlaying === false) attrs["data-nw-carousel-paused"] = "true";
  }
  const slide = binding.slideIds.indexOf(nodeId);
  if (slide >= 0) {
    attrs["data-nw-carousel-slide"] = slide;
    attrs["aria-hidden"] = slide === 0 ? "false" : "true";
    if (slide !== 0) attrs.hidden = true;
  }
  if (binding.previousIds?.includes(nodeId)) attrs["data-nw-carousel-previous"] = "";
  if (binding.nextIds?.includes(nodeId)) attrs["data-nw-carousel-next"] = "";
  if (binding.playPauseIds?.includes(nodeId)) {
    attrs["data-nw-carousel-play-pause"] = "";
    attrs["aria-pressed"] = String(binding.initiallyPlaying === false);
  }
}

function nativeCarousels(nodes: readonly PageNode[]) {
  const result = new Map<string, { rootId: string; binding: CarouselBinding }>();
  const collect = (body: readonly PageNode[]) => {
    for (const node of body) {
      if (node.type !== "element") continue;
      if (node.interaction?.type === "carousel") {
        const { binding } = node.interaction, entry = { rootId: node.id, binding };
        for (const id of [node.id, ...binding.slideIds, ...(binding.previousIds ?? []), ...(binding.nextIds ?? []), ...(binding.playPauseIds ?? [])]) result.set(id, entry);
      }
      collect(node.children);
    }
  };
  collect(nodes);
  return result.size ? result : undefined;
}
function hasCmsAttribute(nodes: readonly PageNode[], name: "data-nw-cms-search-status" | "data-nw-cms-map"): boolean {
  return nodes.some((node) => node.type === "element" &&
    (typeof node.attrs?.[name] === "string" || hasCmsAttribute(node.children, name)));
}
type PageNodeRenderer = (node: PageNode, videoInteraction?: VideoInteractionChild) => ReactNode;
type MemoizedPageNodeProps = { node: PageNode; videoInteraction: VideoInteractionChild | undefined; context: readonly unknown[]; renderNode: PageNodeRenderer };
const MemoizedPageNode = memo(function MemoizedPageNode({ node, videoInteraction, renderNode }: MemoizedPageNodeProps): ReactNode {
  return renderNode(node, videoInteraction);
}, (previous, next) => {
  const changedContext = previous.context.flatMap((value, index) => value === next.context[index] ? [] : [index]);
  return previous.node === next.node && previous.videoInteraction?.role === next.videoInteraction?.role &&
    previous.videoInteraction?.ready === next.videoInteraction?.ready && previous.context.length === next.context.length && !changedContext.length;
});

/** Strict public renderer: untrusted documents are parsed and validated before rendering. */
export function PageRenderer(props: PageRendererProps): ReactElement {
  const trusted = (props as PageRendererProps & { [editorRendererTokenProp]?: unknown })[editorRendererTokenProp] === editorRendererToken;
  return PageRendererCore(props, trusted);
}

/** useEffect を使わず、Next.js の初期 HTML と静的 SSR の両方で本文を返す。 */
function PageRendererCore({ document: input, blocks = emptyBlocks, assets: assetInput, missingAssets = "omit", siteStyles, overlayBindings = emptyOverlayBindings, hostViews = emptyHostViews, hostViewBinding, hostViewMode = "prefer", externalFramePolicy, blankEmbeds: blankEmbedInput, canvas, links, imageHints }: PageRendererProps, trusted: boolean): ReactElement {
  const canonical = trusted ? input as PageDocument : resolvePageStyles(parsePageDocument(input, blocks, siteStyles ? { siteStyles } : {}), siteStyles);
  const document = useMemo(() => projectItemLists(canonical).document, [canonical]);
  const blankEmbeds = useMemo(() => blankEmbedInput === undefined ? undefined : parseBlankEmbedRegistry(blankEmbedInput), [blankEmbedInput]);
  const assets = useMemo(() => assetInput === undefined ? emptyAssets : parseResolvedAssets(assetInput), [assetInput]);
  const carousels = useMemo(() => nativeCarousels(document.body), [document.body]);
  // ノードの data-nw-owner と CSS の selector は scope 名の短い別名（根の data-nw-key）を使う。
  const scope = pageScopeKey(document);
  // 公開出力はノードを class で選び、owner 属性を出さない。キャンバス（ホストの表示部品で描く場合を含む）は
  // 選択・編集の境界に owner を使う。
  const ownerAttributes = useContext(NodeOwnerAttributesContext);
  const classes = canvas || ownerAttributes ? undefined : nodeClassNames(document);
  const owned = (nodeId: string): Record<string, string> => classes ? { className: classes.get(nodeId)! } : { "data-nw-owner": scope };
  const text = publicRenderText(document.locale);
  const context = [blocks, assets, missingAssets, scope, classes, document.locale, document.textStyles, overlayBindings, hostViews, hostViewBinding, hostViewMode, externalFramePolicy, blankEmbeds, canvas, links, carousels, imageHints] as const;
  const videoReady = (node: PageNode | undefined): boolean => node?.type === "element" && node.tag === "video" &&
    (typeof node.attrs?.src === "string" || !!node.asset && !!resolvedAsset(assets, node.asset));
  const render = (node: PageNode, videoInteraction?: VideoInteractionChild, index = 0): ReactElement => createElement(MemoizedPageNode, {
    key: node.type === "text" ? `text:${index}` : canvas?.nodeGenerations?.[node.id] ? `${node.id}~${canvas.nodeGenerations[node.id]}` : node.id, node, videoInteraction, context, renderNode
  });
  function renderNode(node: PageNode, videoInteraction?: VideoInteractionChild): ReactNode {
    if (node.type === "text") return node.text;
    // 部品ライブラリなしの検証で拒否済み。下書きは resolvePageDocument で展開してから描画する。
    if (node.type === "instance") throw new Error("Unresolved component instance: resolve the document before rendering");
    const canvasVariables = canvas ? canvasNodeStyleValues(node, document.textStyles, assets, canvas.viewportHeight) : undefined;
    const hasCanvasVariables = !!canvasVariables && Object.keys(canvasVariables).length > 0;
    const canvasStyle = hasCanvasVariables ? canvasVariables as CSSProperties : undefined;
    const withCanvasStyle = (style?: CSSProperties) => hasCanvasVariables ? { ...style, ...canvasVariables } as CSSProperties : style;
    if (node.type === "component") {
      // 公開の背景画像の遅延読み込みの目印は、コンポーネントの包みに付ける。
      const lazyBackground = imageHints?.[node.id]?.lazyBackground ? { "data-nw-lazy-bg": "" } : {};
      const candidates = hostViews.filter((view) => view.block === node.block);
      const definition = blocks[node.block]!;
      if (candidates.length && hostViewMode !== "off" && (hostViewMode === "prefer" || !definition?.component)) {
        const view = candidates.find((candidate) => sitePresentationHostViewKey(candidate.block, candidate.props) === sitePresentationHostViewKey(node.block, node.props));
        if (view) return createElement("div", { key: node.id, "data-nw-node": node.id, ...owned(node.id), ...lazyBackground, "data-nw-block": node.block, "data-nw-host-view": view.id, ...(canvasStyle ? { style: canvasStyle } : {}) },
          createElement(PageRenderer, { document: view.document, assets, missingAssets, hostViewBinding: view, hostViewMode: "off", overlayBindings, ...(links ? { links } : {}), ...(externalFramePolicy ? { externalFramePolicy } : {}), ...(blankEmbeds ? { blankEmbeds } : {}), ...(canvas ? { canvas } : {}) }));
        if (!canvas) throw new Error(`Registered host view is missing for block props: ${node.block}`);
      }
      if (!definition?.component) {
        if (canvas) return createElement("div", { key: node.id, "data-nw-node": node.id, ...owned(node.id), "data-nw-block": node.block, "data-nw-missing-host-view": "", role: "status", ...(canvasStyle ? { style: canvasStyle } : {}) }, "このブロックの表示例はありません");
        throw new Error(`Registered block has no React component: ${node.block}`);
      }
      // 枠の属性や style をブロックの props へ混ぜない。
      return createElement("div", { key: node.id, "data-nw-node": node.id, ...owned(node.id), ...lazyBackground, "data-nw-block": node.block, ...(canvasStyle ? { style: canvasStyle } : {}) }, createElement(definition.component, node.props));
    }
    const attrs = { ...node.attrs };
    if (imageHints?.[node.id]) {
      const { lazyBackground, ...hints } = imageHints[node.id]!;
      // 公開の画像の候補と読み込み方。picture の source には候補（srcSet・sizes）だけが入る。
      if (node.tag === "img" || node.tag === "source") Object.assign(attrs, hints);
      // 背景画像の遅延読み込みの目印。公開の head の script が、画面に近づいたら外す。
      if (lazyBackground) attrs["data-nw-lazy-bg"] = "";
    }
    if (hasCanvasVariables) Object.assign(attrs, { style: withCanvasStyle((node.attrs as Record<string, unknown> | undefined)?.style as CSSProperties) });
    if (links && typeof attrs.href === "string") attrs.href = resolvePageLink(attrs.href, links);
    if (typeof attrs.autocomplete === "string") { attrs.autoComplete = attrs.autocomplete; delete attrs.autocomplete; }
    if (canvas?.siteOrigin) withSiteOrigin(attrs, canvas.siteOrigin);
    if (hostViewBinding) {
      for (const [slot, ids] of Object.entries(hostViewBinding.slotBindings ?? {})) if (ids.includes(node.id)) attrs["data-nw-slot"] = slot;
      const binding = hostViewBinding.carousel;
      if (binding) carouselAttributes(attrs, node.id, binding.rootId, hostViewBinding.id, binding);
    }
    const nativeCarousel = carousels?.get(node.id);
    if (nativeCarousel && (!canvas || canvas.interactive)) {
      carouselAttributes(attrs, node.id, nativeCarousel.rootId, nativeCarousel.rootId, nativeCarousel.binding);
      if (attrs["data-nw-carousel-previous"] !== undefined || attrs["data-nw-carousel-next"] !== undefined ||
        attrs["data-nw-carousel-play-pause"] !== undefined) attrs.role = "button";
    }
    if (node.interaction?.type === "video-toggle") attrs["data-nw-video-with-button"] = "";
    if (node.interaction?.type === "loop-box") {
      attrs[canvas && !canvas.interactive ? "data-nw-loop-box-static" : "data-nw-loop-box"] = "";
      attrs["data-nw-loop-speed"] = node.interaction.speed;
      attrs["data-nw-loop-pause-hover"] = String(node.interaction.pauseOnHover);
    }
    if (videoInteraction?.role === "video") {
      attrs["data-nw-video"] = "";
      attrs.controls = true;
    }
    if (videoInteraction?.role === "button") {
      attrs["data-nw-video-toggle"] = "";
      attrs["aria-label"] = typeof node.attrs?.["aria-label"] === "string" ? node.attrs["aria-label"] : text.playVideo;
      attrs["aria-pressed"] = "false";
      if (!videoInteraction.ready) attrs.disabled = true;
    }
    const htmlId = typeof attrs.id === "string" ? attrs.id : undefined;
    const opens = htmlId ? overlayBindings.find((overlay) => overlay.triggerIds.includes(htmlId)) : undefined;
    const closes = htmlId ? overlayBindings.find((overlay) => overlay.closeIds.includes(htmlId)) : undefined;
    if (opens) { attrs["aria-controls"] = opens.id; attrs["aria-expanded"] = "false"; attrs["data-nw-overlay-open"] = opens.id; }
    if (closes) attrs["data-nw-overlay-close"] = closes.id;
    if (node.asset) {
      const resolved = resolvedAsset(assets, node.asset);
      if (!resolved && node.tag === "source") return null;
      if (!resolved) return missingAssets === "placeholder" ? createElement("span", { key: node.id, "data-nw-node": node.id, ...owned(node.id), "data-nw-missing-asset": "", role: node.tag === "img" ? "img" : "status", ...(canvasStyle ? { style: canvasStyle } : {}),
        "aria-label": node.tag === "img" ? typeof attrs.alt === "string" && attrs.alt ? attrs.alt : "画像を表示できません" : "動画を表示できません" }) : null;
      attrs[node.tag === "source" ? "srcSet" : "src"] = resolved.src;
      // 寸法を持たない画像にだけ付け、レイアウトのずれを防ぐ。
      if (node.tag === "img" && attrs.width === undefined && attrs.height === undefined && resolved.width !== undefined && resolved.height !== undefined) { attrs.width = resolved.width; attrs.height = resolved.height; }
    }
    if (node.icon) return createElement("span", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id) }, iconGlyph(node.icon));
    // trusted presentation binding は従来どおり空div置換を優先し、標準embedのpolicyへ混ぜない。
    if (node.embed && !hostViewBinding?.externalFrames?.some((candidate) => candidate.nodeId === node.id)) {
      if (!node.embed.source) return missingAssets === "placeholder" ? createElement("div", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id),
        "data-nw-empty-embed": node.embed.provider, role: "status" }, node.embed.provider === "blank" ? "承認済みの埋め込みを選択してください" : `${embedLabel[node.embed.provider]} の URL を設定してください`) : null;
      if (node.embed.provider === "blank") {
        const entry = resolveBlankEmbed(blankEmbeds, node.embed.source);
        if (!entry) return missingAssets === "placeholder" ? createElement("div", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id),
          "data-nw-empty-embed": "blank", role: "status" }, blankEmbeds ? "この埋め込みはホストで承認されていません" : "Blank 埋め込み registry が接続されていません") : null;
        if (canvas && !canvas.interactive) return createElement("div", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id),
          "data-nw-embed": "blank", "data-nw-blank-static": "", role: "status" }, `${entry.label}（プレビューで表示）`);
        return createElement("div", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id), "data-nw-embed": "blank", "data-nw-blank-key": entry.key },
          createElement("div", { "data-nw-blank-player": "", style: embedPlayerStyle },
            createElement("iframe", { src: entry.src, title: node.embed.title, loading: "lazy", referrerPolicy: "strict-origin-when-cross-origin", sandbox: entry.sandboxValue,
              style: { width: "100%", minHeight: 0, flex: "1 1 auto", border: 0, display: "block", ...(canvas ? { pointerEvents: "none" } : {}) } }),
            createElement("a", { href: entry.src, target: "_blank", rel: "noopener noreferrer", "data-nw-blank-fallback": "", style: { flex: "0 0 auto", padding: 8, textAlign: "center" } }, text.openInNewTab(entry.label))));
      }
      if (node.embed.provider === "url") {
        let source: string;
        try { source = normalizeEmbedSource("url", node.embed.source); }
        catch {
          return missingAssets === "placeholder" ? createElement("div", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id),
            "data-nw-empty-embed": "url", role: "status" }, "公開HTTPS URLを確認できません") : null;
        }
        if (canvas && !canvas.interactive) return createElement("div", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id),
          "data-nw-embed": "url", "data-nw-url-static": "", role: "status" }, `${node.embed.title}（プレビューで表示）`);
        const travelBooking = isTrustedNihoTravelEmbedSource(source);
        const sourceUrl = new URL(source);
        const parentOrigin = blankEmbeds?.parentOrigin;
        const isExternal = !!parentOrigin && sourceUrl.origin !== parentOrigin;
        const trustedTravel = isExternal && travelBooking;
        const trustedSchedule = isExternal && sourceUrl.origin === "https://niho.life"
          && /^\/embed\/schedule\/[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(sourceUrl.pathname);
        const preview = !!canvas?.interactive;
        const frameSource = preview && travelBooking ? nihoTravelPreviewSource(source) : source;
        let sandbox = "allow-scripts";
        if (trustedTravel) {
          sandbox = preview ? "allow-scripts allow-same-origin allow-forms"
            : "allow-scripts allow-same-origin allow-forms allow-top-navigation-by-user-activation allow-popups allow-popups-to-escape-sandbox";
        } else if (trustedSchedule) {
          sandbox = preview ? "allow-scripts allow-same-origin"
            : "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox";
        }
        return createElement("div", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id), "data-nw-embed": "url" },
          createElement("div", { "data-nw-url-player": "", style: embedPlayerStyle },
            createElement("iframe", { src: frameSource, title: node.embed.title, loading: "lazy", referrerPolicy: trustedTravel ? "origin" : "no-referrer", sandbox,
              "data-nw-url-embed-frame": "", style: { width: "100%", minHeight: 0, flex: "1 1 auto", border: 0, display: "block" } }),
            // 元URLのリンクは、表示を拒否されうる一般の URL のため。ホストが許可した origin（frameOrigins）と
            // NIHO の予定表は表示できる前提なので出さない。
            trustedSchedule || isFrameOriginAllowed(blankEmbeds?.frameOrigins, sourceUrl.origin, blankEmbeds?.parentOrigin) ? null : createElement("a", { href: frameSource, target: "_blank", rel: "noopener noreferrer", "data-nw-url-fallback": "",
              style: { flex: "0 0 auto", padding: 10, textAlign: "center" } }, text.openOriginal)));
      }
      if (node.embed.provider === "lottie") return createElement("div", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id),
        "data-nw-embed": "lottie", "data-nw-lottie-source": node.embed.source, "data-nw-lottie-title": node.embed.title,
        ...(canvas && !canvas.interactive ? { "data-nw-lottie-static": "" } : {}) },
        createElement("div", { "data-nw-lottie-player": "", style: { display: "grid", width: "100%", height: "100%" } },
          createElement("span", { "data-nw-lottie-fallback": "", role: "img", "aria-label": node.embed.title,
            style: { gridArea: "1 / 1", display: "flex", alignItems: "center", justifyContent: "center", width: "100%", height: "100%" } }, node.embed.title)));
      if (node.embed.provider === "facebook") return createElement("div", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id),
        "data-nw-embed": "facebook", "data-nw-facebook-source": node.embed.source, "data-nw-facebook-title": node.embed.title,
        ...(canvas ? { "data-nw-facebook-canvas": "" } : {}),
        ...(canvas && !canvas.interactive ? { "data-nw-facebook-static": "" } : {}) },
        createElement("div", { "data-nw-facebook-player": "", style: embedPlayerStyle },
          createElement("div", { "data-nw-facebook-frame-mount": "", style: { display: "grid", flex: "1 1 auto", minHeight: 0 } },
            createElement("span", { "data-nw-facebook-status": "", role: "status", style: { gridArea: "1 / 1", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, textAlign: "center" } }, text.socialPending("facebook"))),
          createElement("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "center", gap: 12, padding: 12 } },
            createElement("button", { type: "button", "data-nw-facebook-load": "", hidden: true }, text.socialShow("facebook")),
            createElement("a", { href: node.embed.source, target: "_blank", rel: "noopener noreferrer", "data-nw-facebook-link": "" }, text.socialView("facebook")))));
      if (node.embed.provider === "x" || node.embed.provider === "instagram") {
        const provider = node.embed.provider;
        return createElement("div", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id),
          "data-nw-embed": provider, "data-nw-social-source": node.embed.source, "data-nw-social-title": node.embed.title,
          ...(canvas ? { "data-nw-social-canvas": "" } : {}),
          ...(canvas && !canvas.interactive ? { "data-nw-social-static": "" } : {}) },
          createElement("div", { "data-nw-social-player": "", style: embedPlayerStyle },
            createElement("div", { "data-nw-social-frame-mount": "", style: { display: "grid", flex: "1 1 auto", minHeight: 0 } },
              createElement("span", { "data-nw-social-status": "", role: "status", style: { gridArea: "1 / 1", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, textAlign: "center" } }, text.socialPending(provider))),
            createElement("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "center", gap: 12, padding: 12 } },
              createElement("button", { type: "button", "data-nw-social-load": "", hidden: true }, text.socialShow(provider)),
              createElement("a", { href: node.embed.source, target: "_blank", rel: "noopener noreferrer", "data-nw-social-link": "" }, text.socialView(provider)))));
      }
      const frame = createElement("iframe", {
        src: node.embed.source, title: node.embed.title, loading: "lazy", referrerPolicy: "strict-origin-when-cross-origin",
        sandbox: "allow-scripts allow-same-origin", ...(embedAllow[node.embed.provider] ? { allow: embedAllow[node.embed.provider] } : {}),
        ...(node.embed.provider === "youtube" || node.embed.provider === "vimeo" || node.embed.provider === "map" ? { allowFullScreen: true } : {}),
        style: { width: "100%", height: "100%", flex: "1 1 auto", minHeight: 0, border: 0, display: "block", ...(canvas ? { pointerEvents: "none" } : {}) }
      });
      return createElement("div", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id), "data-nw-embed": node.embed.provider }, frame);
    }
    if (node.tag === "video") {
      if (typeof attrs.src !== "string") return missingAssets === "placeholder" ? createElement("span", { key: node.id, "data-nw-node": node.id, ...owned(node.id), ...(canvasStyle ? { style: canvasStyle } : {}),
        "data-nw-missing-asset": "", role: "status", "aria-label": "動画を選んでください" }, "動画を選んでください") : null;
      if (attrs.controls === undefined) attrs.controls = true;
      if (attrs.preload === undefined) attrs.preload = "metadata";
    }
    if (node.tag === "a" && attrs.target === "_blank") {
      attrs.rel = [...new Set(`${attrs.rel ?? ""} noopener noreferrer`.trim().split(/\s+/))].join(" ");
    }
    // action / method は文書から受け付けない。method=dialog は form が dialog 外なら送信せず、
    // 静的 HTML でも現在 URL へ入力値を誤送信しない。送信処理はホストの trusted code が所有する。
    if (node.tag === "form") attrs.method = "dialog";
    const frame = hostViewBinding?.externalFrames?.find((candidate) => candidate.nodeId === node.id);
    if (frame) {
      const frameAccess = externalFramePolicy?.(frame);
      if (frameAccess === "blocked") return createElement("div", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id), "data-nw-frame-blocked": "", role: "status" }, text.frameBlocked);
      return createElement("iframe", { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id), src: frame.src, title: frame.title,
      loading: frame.loading ?? "lazy", referrerPolicy: frame.referrerPolicy ?? "strict-origin-when-cross-origin", sandbox: frameAccess === "retain-origin-popups"
        ? "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        : frameAccess === "retain-origin" ? "allow-scripts allow-same-origin" : "allow-scripts",
      style: withCanvasStyle({ width: "100%", height: "100%", border: 0, display: "block" }),
      ...(frame.frameKey ? { "data-nw-frame-key": frame.frameKey, "data-nw-frame-max-height": frame.autoHeightMax ?? 1200 } : {}),
      ...(frame.frameKey && (frameAccess === "retain-origin" || frameAccess === "retain-origin-popups") ? { "data-nw-frame-origin": new URL(frame.src).origin } : {}),
      ...(frame.allowFullScreen ? { allowFullScreen: true } : {}) });
    }
    if (node.interaction?.type === "loop-box") {
      const children = node.children.map((child, index) => render(child, undefined, index));
      return createElement(node.tag, { ...attrs, key: node.id, "data-nw-node": node.id, ...owned(node.id) },
        createElement("div", { "data-nw-loop-box-track": "", style: { display: "flex", flexDirection: "inherit", alignItems: "inherit", gap: "inherit", flex: "0 0 auto" } }, ...children),
        createElement("div", { "data-nw-loop-box-clones": "", "aria-hidden": "true", style: { display: "contents" } }));
    }
    // children を渡さないことで React の void element 契約を守る。
    return createElement(node.tag, { ...attrs,
      ...(canvas && node.tag === "video" && (!canvas.interactive || videoInteraction?.role !== "video") ? { onPlay: (event: { currentTarget: { pause(): void } }) => event.currentTarget.pause() } : {}), key: node.id, "data-nw-node": node.id, ...owned(node.id) },
      ...(node.children.length ? node.children.map((child, index) => render(child, node.interaction?.type === "video-toggle"
        ? { role: index === 0 ? "video" : "button", ready: videoReady(node.children[0]) } : undefined, index)) : []));
  }
  const canvasCssCache = useRef<{ document: PageDocument; assets: ResolvedAssetMap; viewportHeight: number | undefined; css: string } | undefined>(undefined);
  const cachedCanvasCss = canvasCssCache.current;
  let styleText: string;
  if (canvas && cachedCanvasCss && cachedCanvasCss.assets === assets && cachedCanvasCss.viewportHeight === canvas.viewportHeight &&
    sameCanvasCssShape(cachedCanvasCss.document, document)) {
    cachedCanvasCss.document = document;
    styleText = cachedCanvasCss.css;
  } else {
    styleText = canvasCssText(cssForDocument(document, assets, { inlineStyleValues: !!canvas, nodeSelector: classes ? "class" : "attribute" }), canvas);
    if (canvas) canvasCssCache.current = { document, assets, viewportHeight: canvas.viewportHeight, css: styleText };
  }
  if (carousels) styleText += classes ? `[data-nw-key="${scope}"] [data-nw-carousel-slide][hidden]{display:none!important}` : `[data-nw-owner="${scope}"][data-nw-carousel-slide][hidden]{display:none!important}`;
  // Author display styles must not make filtered items or the no-JS messages visible.
  if (hasCmsAttribute(document.body, "data-nw-cms-search-status")) {
    const within = classes ? `[data-nw-key="${scope}"] ` : `[data-nw-owner="${scope}"]`;
    // data-nw-cms-later は、「もっとみる」でまだ出していない項目。
    styleText += `${within}:is([data-nw-cms-search-item],[data-nw-cms-filter-item],[data-nw-cms-filter-clear],[data-nw-cms-search-status],[data-nw-cms-search-empty],[data-nw-cms-more])[hidden]{display:none!important}`
      + `${within}[data-nw-cms-later]{display:none!important}`;
  }
  if (hasCmsAttribute(document.body, "data-nw-cms-map")) {
    const within = classes ? `[data-nw-key="${scope}"] ` : `[data-nw-owner="${scope}"]`;
    // 位置の無い地図の枠と範囲のボタンは、作り手の display があっても出さない。JavaScript が使えなければ、枠は出さず一覧だけにする。
    // エディタのキャンバスはスクリプトを止めた iframe なので、枠を隠さず、公開ページで地図になることを書く。
    styleText += `${within}:is([data-nw-cms-map],[data-nw-cms-map-area])[hidden]{display:none!important}`
      + (canvas ? `${within}[data-nw-cms-map]::after{content:"地図は公開ページに表示します";display:block;padding:12px;font-size:14px;line-height:1.5;color:#555}`
        : `@media (scripting: none){${within}[data-nw-cms-map]{display:none!important}}`);
  }
  return createElement(Fragment, null,
    // React 18 HTML-escapes text children inside <style>, which changes CSS selectors.
    // cssForDocument only emits identifiers and values accepted by the closed CSS schema.
    createElement("style", { "data-nw-style": scope, dangerouslySetInnerHTML: { __html: styleText } }),
    createElement("div", { "data-nw-scope": pageScope(document), "data-nw-key": scope, lang: document.locale, ...(canvas ? { style: canvasTokenStyleValues(document.tokens, canvas.viewportHeight) as CSSProperties } : {}) }, ...document.body.map((node, index) => render(node, undefined, index))));
}

export type SitePageRendererProps = PageRendererProps & { presentation: unknown };
const StableEditorPageRenderer = memo(PageRenderer);
/**
 * PageEditor と SSR が共有する native site composition。
 * 編集対象が canonical header/footer 自身なら、その文書を該当 slot にだけ置き、本文へ複製しない。
 */
export function SitePageRenderer(props: SitePageRendererProps): ReactElement {
  const trusted = (props as SitePageRendererProps & { [editorRendererTokenProp]?: unknown })[editorRendererTokenProp] === editorRendererToken;
  return SitePageRendererCore(props, trusted);
}

function SitePageRendererCore({ document: input, presentation: presentationInput, blocks = emptyBlocks, assets: assetInput, missingAssets = "omit", siteStyles, hostViewMode = "prefer", externalFramePolicy, blankEmbeds: blankEmbedInput, canvas }: SitePageRendererProps, trusted: boolean): ReactElement {
  const document = trusted ? input as PageDocument : resolvePageStyles(parsePageDocument(input, blocks, siteStyles ? { siteStyles } : {}), siteStyles);
  const blankEmbeds = useMemo(() => blankEmbedInput === undefined ? undefined : parseBlankEmbedRegistry(blankEmbedInput), [blankEmbedInput]);
  const presentation: SitePresentation = trusted ? presentationInput as SitePresentation : parseSitePresentation(presentationInput, document, blocks);
  const assets = useMemo(() => assetInput === undefined ? emptyAssets : parseResolvedAssets(assetInput), [assetInput]);
  const output = useMemo(() => cssForValidatedSitePresentation(presentation, assets), [presentation, assets]);
  const layout = useMemo(() => presentationLayoutDocument(presentation), [presentation]);
  const layoutScope = pageScope(layout), layoutKey = pageScopeKey(layout), shared = presentation.shared;
  const overlays = presentation.overlays ?? [], hostViews = presentation.hostViews ?? [];
  const hostOptions = { hostViews, hostViewMode, ...(presentation.links ? { links: presentation.links } : {}), ...(externalFramePolicy ? { externalFramePolicy } : {}), ...(blankEmbeds ? { blankEmbeds } : {}), ...(canvas ? { canvas } : {}) };
  const PageView = trusted ? StableEditorPageRenderer : PageRenderer;
  const withTrust = (props: PageRendererProps): PageRendererProps => trusted ? Object.assign({}, props, { [editorRendererTokenProp]: editorRendererToken }) as PageRendererProps : props;
  const header: PageDocument = document.pageId === shared.header.pageId ? document : shared.header;
  const footer: PageDocument = document.pageId === shared.footer.pageId ? document : shared.footer;
  const body = document.pageId === shared.header.pageId || document.pageId === shared.footer.pageId ? null
    : overlays.some((overlay) => document.pageId === overlay.document.pageId) ? null
    : createElement("main", { "data-nw-presentation-body": "" }, createElement(PageView, withTrust({ document, blocks, assets, missingAssets, overlayBindings: overlays, ...hostOptions, ...(siteStyles ? { siteStyles } : {}) })));
  return createElement(Fragment, null,
    createElement("style", { "data-nw-presentation-style": output.scope, dangerouslySetInnerHTML: { __html: canvasCssText(output.css, canvas) } }),
    createElement("div", { "data-nw-presentation": output.scope, "data-nw-scope": layoutScope, "data-nw-key": layoutKey, lang: document.locale },
      // layout の CSS（cssForValidatedSitePresentation）は常に class で選ぶ。
      createElement("div", { ...(canvas ? { "data-nw-owner": layoutKey } : {}), className: nodeClassNames(layout).get("layout"), "data-nw-node": "layout" },
      createElement("div", { "data-nw-presentation-header": "" }, createElement(PageView, withTrust({ document: header, blocks, assets, missingAssets, overlayBindings: overlays, ...hostOptions }))),
      body,
      createElement("div", { "data-nw-presentation-footer": "" }, createElement(PageView, withTrust({ document: footer, blocks, assets, missingAssets, overlayBindings: overlays, ...hostOptions }))),
      ...overlays.map((overlay) => {
        const editing = document.pageId === overlay.document.pageId, overlayDocument = editing ? document : overlay.document;
        return createElement("div", { key: overlay.id, id: overlay.id, role: "dialog", "aria-modal": "true", "aria-label": overlay.label, tabIndex: -1, "data-nw-overlay": overlay.id,
          ...(editing ? { "data-nw-overlay-editing": "" } : { hidden: true }) },
          createElement("button", { type: "button", tabIndex: -1, "aria-hidden": "true", "aria-label": publicRenderText(document.locale).close(overlay.label), "data-nw-overlay-backdrop": "", "data-nw-overlay-close": overlay.id }),
          createElement("div", { "data-nw-overlay-content": "" }, createElement(PageView, withTrust({ document: overlayDocument, blocks, assets, missingAssets, overlayBindings: overlays, ...hostOptions }))));
      }))));
}
