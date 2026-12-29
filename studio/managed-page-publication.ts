import { componentUsage, resolvePageDocument } from "../src/components.js";
import type { ComponentLibrary } from "../src/types.js";
import { persistableDocumentValidator } from "../src/persistable-styles.js";
import { uniqueAssetReferences } from "../src/assets.js";
import type { PageDocument, PageNode } from "../src/core.js";
import { createBlankEmbedRegistry } from "../src/embeds.js";
import { pageScope } from "../src/css.js";
import { managedOrganizationJsonLd, managedVerificationTags, type ManagedLocalBusinessSeo, type ManagedSiteSeoSettings } from "../src/managed-seo-settings.js";
import type { SiteStyles } from "../src/site-styles.js";
import { siteScriptObjectKey, siteScriptsForPage, type SiteScript } from "../src/site-scripts.js";
import { composeSiteFrame, siteFramePageCss } from "../src/site-frame.js";
import { projectItemLists } from "../src/item-list.js";
import { renderPageHead, resolvePageMetadata, validatePagePath, type PageMetadata } from "../src/pages.js";
import type { CmsPublicAsset, CmsReleaseSnapshot } from "../src/cms-v2.js";
import { cmsDetailArticle, cmsRichTextContainerIds, matchesCmsPageDetailItem, resolveCmsPageBindings, type CmsDetailArticle, type CmsPageBindingsDocument } from "../src/cms-page-bindings.js";
import { cmsRichTextProjection, cmsRichTextText } from "./managed-cms-rich-text.js";
import { documentResourceUrls, studioAssetReferencesInUrls } from "./managed-assets.js";
import type { CmsStore } from "./managed-cms-store.js";
import { emptyManagedPublicPolicy, managedBlockContracts, readManagedPublicPolicy, type ManagedPublicPolicy } from "./managed-embed-contract.js";
import { managedEmbedConnections, managedPublicBlocks, planManagedPublicRender, publicFormsSiteKey, publishedEmbeds, type PublicAssetLookup,
  type PublicImageDimensions, type PublishedEmbed } from "./managed-public-policy.js";
import { extractManagedForms, type ManagedFormSchema } from "./managed-forms.js";
import { kamakuraOgImageUrl } from "./kamakura-public-images.js";
import type { PublishedEdition } from "./managed-edition.js";
import { preparePublishedSiteBatch, putPublishedFontStylesheet, putPublishedSiteScript, type PublishedRouteInput, type PublishedSiteObjectStore } from "./managed-publication.js";
import type { PublishedRoute } from "./published-site-manifest.js";
import type { ManagedSiteRedirect } from "../src/managed-site-redirects.js";
import { inspectManagedHtmlSeo } from "../src/managed-html-seo-checks.js";
import { localizeSiteLinks, localizedPathIdentity } from "./managed-locale-links.js";
import type { ManagedCmsStaticRoutes } from "./managed-cms-static.js";
import { CMS_ROUTE_INPUTS, PAGE_ROUTE_INPUTS, PublicationCatalog, PublicationInputs, latestCmsContentModifiedAt, publicationPageKey, publicationPath,
  type ManagedBreadcrumbPages, type ManagedPageAlternate, type RouteReader } from "./managed-publication-inputs.js";
import { presentationOverlayCss, presentationRichTextCss } from "../src/presentation.js";
import { MANAGED_CURRENT_FONT_STYLESHEET_PATH, managedFontStylesheet, managedFontsForPage, managedFontText, usedFontFamilies } from "./managed-public-fonts.js";
import { managedPreviewDocument, managedPreviewResource, type ManagedPreviewUrlRewrite } from "./managed-preview-urls.js";
import type { EditorReleaseWarningCode } from "../src/editor-types.js";
import { DocumentValidationError } from "../src/validation-utils.js";

function prefixedNodes(nodes: readonly PageNode[], prefix: string, slashlessRoot: boolean): PageNode[] {
  return nodes.map((node): PageNode => {
    if (node.type !== "element") return node;
    const attrs = node.attrs && { ...node.attrs };
    if (attrs) {
      for (const name of ["href", "src", "srcSet", "poster"] as const) {
        const value = attrs[name];
        if (typeof value === "string" && value.startsWith("/") && !value.startsWith("//")) {
          attrs[name] = publicationPath(prefix, value, name === "href" && slashlessRoot);
        }
      }
    }
    return { ...node, ...(attrs ? { attrs } : {}), children: prefixedNodes(node.children, prefix, slashlessRoot) };
  });
}
/** 検証済みの文書の root-relative な URL に接頭辞を付ける。枠の有無によらず、文書を document API で読み直さない。 */
function prefixedDocument(document: PageDocument, prefix: string, slashlessRoot: boolean): PageDocument {
  const meta = document.meta && structuredClone(document.meta);
  const copy = { ...document, ...(meta ? { meta } : {}), body: prefixedNodes(document.body, prefix, slashlessRoot) };
  if (copy.meta?.favicon?.startsWith("/") && !copy.meta.favicon.startsWith("//")) copy.meta.favicon = `${prefix}${copy.meta.favicon}`;
  if (copy.meta?.ogImage && "src" in copy.meta.ogImage && copy.meta.ogImage.src.startsWith("/") && !copy.meta.ogImage.src.startsWith("//")) {
    copy.meta.ogImage.src = `${prefix}${copy.meta.ogImage.src}`;
  }
  return copy;
}
function escapeAttribute(value: string): string { return value.replace(/[&<>"']/gu, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!); }
const PUBLIC_SYSTEM_FONT_STYLE = '<style>html{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Hiragino Sans","Yu Gothic","Meiryo",sans-serif}</style>';

const PAGE_TEXT_BLOCK_TAGS = new Set(["article", "aside", "blockquote", "dd", "details", "div", "dl", "dt", "fieldset", "figcaption",
  "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "li", "main", "nav", "ol", "p", "section", "ul"]);

function pageNodeText(nodes: readonly PageNode[]): string {
  const parts: string[] = [];
  const visit = (node: PageNode) => {
    if (node.type === "text") {
      parts.push(node.text);
      return;
    }
    if (node.type !== "element") return;
    if (node.tag === "br") {
      parts.push(" ");
      return;
    }
    const isBlock = PAGE_TEXT_BLOCK_TAGS.has(node.tag);
    if (isBlock) parts.push(" ");
    node.children.forEach(visit);
    if (isBlock) parts.push(" ");
  };
  nodes.forEach(visit);
  return parts.join("").replace(/\s+/gu, " ").trim();
}

function faqSchemaEntities(nodes: readonly PageNode[]): Record<string, unknown>[] {
  const entities: Record<string, unknown>[] = [];
  const visit = (node: PageNode) => {
    if (node.type !== "element") return;
    if (node.tag === "details") {
      const summary = node.children.find((child) => child.type === "element" && child.tag === "summary");
      if (summary?.type === "element") {
        const question = pageNodeText(summary.children);
        const answer = pageNodeText(node.children.filter((child) => child !== summary));
        if (question && answer) entities.push({ "@type": "Question", name: question,
          acceptedAnswer: { "@type": "Answer", text: answer } });
      }
    }
    node.children.forEach(visit);
  };
  nodes.forEach(visit);
  return entities;
}

function managedSeoUrl(value: string, origin: string, prefix: string): string {
  return /^https:\/\//iu.test(value) ? value
    : `${origin}${prefix && value.startsWith("/") && value !== prefix && !value.startsWith(`${prefix}/`) ? `${prefix}${value}` : value}`;
}

function managedSiteMetadata(metadata: PageMetadata, seo: ManagedSiteSeoSettings, fallbackSiteName: string, origin: string, prefix: string,
  publicUrl: string, forceNoindex = false): PageMetadata {
  const siteName = seo.siteName ?? fallbackSiteName;
  const description = metadata.description ?? seo.description ?? metadata.openGraph.description;
  const image = metadata.openGraph.image ?? (seo.defaultOgImage ? { url: kamakuraOgImageUrl(managedSeoUrl(seo.defaultOgImage, origin, prefix)), alt: siteName } : undefined);
  const icon = metadata.icon ?? (seo.favicon ? managedSeoUrl(seo.favicon, origin, prefix) : undefined);
  const noindex = forceNoindex || seo.robotsPolicy === "noindex" || metadata.robots === "noindex, nofollow";
  const { canonical, ...withoutCanonical } = metadata;
  return {
    ...withoutCanonical,
    ...(noindex ? {} : canonical ? { canonical: publicUrl } : {}),
    ...(description ? { description } : {}),
    ...(icon ? { icon } : {}),
    robots: noindex ? "noindex, nofollow" : "index, follow",
    openGraph: { ...metadata.openGraph, ...(description ? { description } : {}), siteName, url: publicUrl, ...(image ? { image } : {}) }
  };
}

type ManagedCmsDetailHead = { readonly title: string; readonly description?: string; readonly image?: string; readonly article?: CmsDetailArticle };
export type { ManagedBreadcrumbPage, ManagedBreadcrumbPages, ManagedPageAlternate } from "./managed-publication-inputs.js";

/** ホーム、同じ言語で公開中の親ページ、このページの順に並べる。 */
export function managedBreadcrumb(input: { readonly locale: string; readonly path: string; readonly origin: string; readonly prefix: string; readonly siteName: string;
  readonly ownName: string; readonly pages: ManagedBreadcrumbPages; readonly keepNoindex: boolean; readonly slashlessRoot?: boolean;
}): Record<string, unknown> | null {
  const { locale, path, origin, prefix } = input;
  const language = locale.split("-")[0]!.toLowerCase();
  if (localizedPathIdentity(locale, path) === "/") return null;
  const pageAt = (value: string) => input.pages(locale, value);
  const localeHome = `/${language}`;
  const home = pageAt(localeHome) ? localeHome : pageAt("/") ? "/" : null;
  const items = [{ name: input.ownName, path }];
  for (let parent = path.slice(0, path.lastIndexOf("/")); parent && parent !== home && parent !== localeHome; parent = parent.slice(0, parent.lastIndexOf("/"))) {
    const page = pageAt(parent);
    if (page?.title && (input.keepNoindex || !page.noindex)) items.unshift({ name: page.title, path: parent });
  }
  if (home && (input.keepNoindex || !pageAt(home)?.noindex)) items.unshift({ name: input.siteName, path: home });
  if (items.length < 2) return null;
  return { "@type": "BreadcrumbList", "@id": `${origin}${prefix}${path}#breadcrumb`,
    itemListElement: items.map(({ name, path: itemPath }, index) => ({
      "@type": "ListItem", position: index + 1, name, item: origin + publicationPath(prefix, itemPath, input.slashlessRoot)
    })) };
}

/** サイトに1件の事業所。@id はサイトで1つで、各ページはこの @id で参照する。 */
function localBusinessEntity(business: ManagedLocalBusinessSeo, origin: string, prefix: string, seo: ManagedSiteSeoSettings): Record<string, unknown> {
  return { "@type": "LocalBusiness", "@id": `${origin}${prefix}/#localbusiness`, name: business.name, url: business.url,
    ...(seo.description ? { description: seo.description } : {}), ...(business.image ? { image: business.image } : {}),
    ...(business.telephone ? { telephone: business.telephone } : {}), address: postalAddress(business),
    ...(business.geo ? { geo: { "@type": "GeoCoordinates", latitude: business.geo.latitude, longitude: business.geo.longitude } } : {}),
    ...(business.hasMap ? { hasMap: business.hasMap } : {}),
    ...(business.openingHours.length ? { openingHoursSpecification: business.openingHours.map(({ days, opens, closes }) =>
      ({ "@type": "OpeningHoursSpecification", dayOfWeek: days, opens, closes })) } : {}),
    ...(business.priceRange ? { priceRange: business.priceRange } : {}),
    ...(business.maximumAttendeeCapacity ? { maximumAttendeeCapacity: business.maximumAttendeeCapacity } : {}),
    ...(seo.organization ? { parentOrganization: { "@id": `${origin}${prefix}/#organization` } } : {}) };
}
function postalAddress(business: ManagedLocalBusinessSeo): Record<string, unknown> {
  return { "@type": "PostalAddress", ...business.address };
}
function managedStructuredData(document: PageDocument, publicUrl: string, origin: string, prefix: string, fallbackSiteName: string, seo = emptyManagedPublicPolicy().seo,
  detail?: ManagedCmsDetailHead, breadcrumb?: Record<string, unknown> | null, home = false,
  localBusiness: () => ManagedLocalBusinessSeo | undefined = () => seo.localBusiness, slashlessRoot = false): string {
  const siteName = seo.siteName ?? fallbackSiteName;
  const description = document.meta?.description ?? seo.description;
  const siteRoot = `${origin}${prefix}`;
  const homeUrl = origin + publicationPath(prefix, "/", slashlessRoot);
  const graph: Record<string, unknown>[] = [
    { "@type": "WebSite", "@id": `${homeUrl}#website`, url: homeUrl, name: siteName, inLanguage: document.locale, ...(seo.description ? { description: seo.description } : {}) },
    { "@type": "WebPage", "@id": `${publicUrl}#webpage`, url: publicUrl, name: document.title,
      inLanguage: document.locale, isPartOf: { "@id": `${homeUrl}#website` }, ...(description ? { description } : {}) }
  ];
  if (seo.organization) graph.push(managedOrganizationJsonLd(seo.organization, siteRoot));
  if (breadcrumb) graph.push(breadcrumb);
  // 事業所はサイトに1件。全項目は各言語のトップだけに出し、事業所を扱うページは WebPage の about で同じ @id を参照する。
  // 事業所を読むのは、トップと、事業所・会場を扱うページだけ（ほかのページの出力は事業所の情報に依らない）。
  const structured = document.meta?.structuredData ?? [];
  const business = home || structured.includes("localBusiness") || structured.includes("place") ? localBusiness() : undefined;
  const businessId = `${origin}${prefix}/#localbusiness`;
  if (business) {
    if (home) graph.push(localBusinessEntity(business, origin, prefix, seo));
    if (home || structured.includes("localBusiness")) graph[1] = { ...graph[1], about: { "@id": businessId } };
  }
  const types: Record<string, string> = {
    organization: "Organization", localBusiness: "LocalBusiness", website: "WebSite", webPage: "WebPage", article: "Article",
    faqPage: "FAQPage", place: "Place"
  };
  let hasProfile = false;
  for (const id of structured) {
    if (id === "organization" && seo.organization) continue;
    if (id === "profileOrganization" || id === "profilePerson") {
      if (detail && !hasProfile) {
        const profile = { name: detail.title, url: publicUrl, ...(detail.description ? { description: detail.description } : {}) };
        graph.push({ "@type": "ProfilePage", "@id": `${publicUrl}#profile`, ...profile,
          mainEntity: { "@type": id === "profileOrganization" ? "Organization" : "Person", "@id": `${publicUrl}#entity`, ...profile,
            ...(detail.image ? { image: detail.image } : {}) } });
        hasProfile = true;
      }
      continue;
    }
    const type = types[id];
    if (business && id === "localBusiness") continue;
    if (business && id === "place") {
      // 貸切の会場。事業所の中の場所として、住所と最大収容人数を持つ。
      graph.push({ "@type": "EventVenue", "@id": `${publicUrl}#place`, name: detail?.title ?? document.title, url: publicUrl,
        ...(detail?.description ?? description ? { description: detail?.description ?? description } : {}), address: postalAddress(business),
        ...(business.maximumAttendeeCapacity ? { maximumAttendeeCapacity: business.maximumAttendeeCapacity } : {}), containedInPlace: { "@id": businessId } });
      continue;
    }
    if (id === "localBusiness" || id === "place" || id === "faqPage") {
      const name = detail?.title ?? document.title;
      const entry: Record<string, unknown> = { "@type": type, "@id": `${publicUrl}#${id}`, name, url: publicUrl,
        ...(detail?.description ?? description ? { description: detail?.description ?? description } : {}) };
      if (id === "faqPage") {
        const mainEntity = faqSchemaEntities(document.body);
        if (!mainEntity.length) continue;
        entry.mainEntity = mainEntity;
      }
      graph.push(entry);
      continue;
    }
    if (id === "article" && detail) {
      // 書き手が項目に無ければサイトの組織を書き手にする。日付と書き手は項目のデータだけから決め、公開し直しても変わらない。
      const organization = seo.organization ? { "@id": `${siteRoot}/#organization` } : undefined;
      const { article } = detail, author = article?.author ? { "@type": article.author.type, name: article.author.name } : organization;
      graph.push({ "@type": "Article", "@id": `${publicUrl}#${id}`, name: detail.title, headline: detail.title, url: publicUrl,
        ...(detail.image ? { image: detail.image } : {}), ...(detail.description ? { description: detail.description } : {}),
        ...(article?.datePublished ? { datePublished: article.datePublished } : {}), ...(article?.dateModified ? { dateModified: article.dateModified } : {}),
        ...(author ? { author } : {}), ...(organization ? { publisher: organization } : {}) });
      continue;
    }
    if (type) graph.push({ "@type": type, "@id": `${publicUrl}#${id}`, name: siteName, url: homeUrl,
      ...(description ? { description } : {}) });
  }
  return `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": graph })
    .replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")}</script>`;
}

/** 対訳は、この公開の版のページ（同じページの言語ごとの版）だけから選ぶ。 */
function managedPageHreflang(locale: string, path: string, origin: string, prefix: string,
  hidden: boolean, candidate?: PageDocument, candidatePages: () => readonly ManagedPageAlternate[] = () => [], slashlessRoot = false): string {
  if (hidden) return "";
  const alternates: { locale: string; url: string }[] = [];
  const identity = localizedPathIdentity(locale, path);
  for (const page of candidatePages()) {
    if (page.noindex || localizedPathIdentity(page.locale, page.path) !== identity) continue;
    alternates.push({ locale: page.locale.toLowerCase(), url: origin + publicationPath(prefix, page.path, slashlessRoot) });
  }
  const ownUrl = origin + publicationPath(prefix, path, slashlessRoot);
  if (candidate && !alternates.some(({ locale: alternateLocale, url }) => alternateLocale === candidate.locale.toLowerCase()
    && url === ownUrl)) alternates.push({ locale: candidate.locale.toLowerCase(), url: ownUrl });
  alternates.sort((first, second) => first.locale.localeCompare(second.locale));
  if (alternates.length < 2) return "";
  const tags = alternates.map(({ locale, url }) => `<link rel="alternate" hreflang="${escapeAttribute(locale)}" href="${escapeAttribute(url)}">`);
  const fallback = alternates.find(({ locale }) => locale === "ja") ?? alternates[0]!;
  tags.push(`<link rel="alternate" hreflang="x-default" href="${escapeAttribute(fallback.url)}">`);
  return tags.join("");
}

/**
 * Render one page of the immutable publication.
 * `document` は検証済みの文書（保存した文書の読込み・CMS の結び付けの解決で検証し、枠は composeSiteFrame で合成済み）。ここでは読み直さない。
 */
export async function renderManagedPage(input: {
  readonly document: PageDocument;
  readonly policy: ManagedPublicPolicy;
  readonly origin: string;
  readonly prefix: string;
  readonly path: string;
  readonly alternatePath: string;
  readonly publicPath: string;
  readonly slashlessRoot?: boolean;
  readonly siteName: string;
  readonly embeds: readonly PublishedEmbed[];
  /** ページが使える素材。配列なら、配列の素材と `imageDimensions` から引く。 */
  readonly assets?: readonly CmsPublicAsset[] | PublicAssetLookup;
  readonly siteStyles?: SiteStyles;
  readonly forceNoindex?: boolean;
  readonly includeCandidate?: boolean;
  /** この公開の版のページ。対訳・言語切替・リンク・パンくずを引く。 */
  readonly catalog?: Pick<RouteReader, "alternates" | "localizedRoutes" | "breadcrumbs">;
  /** CMS 詳細で項目が決まっているとき true。構造化データに項目の head を使う。 */
  readonly cmsDetailItem?: boolean;
  /** CMS 詳細の項目から選んだ、Article の日付と書き手。 */
  readonly cmsArticle?: CmsDetailArticle;
  /** CMS の本文を入れた要素の ID。本文の既定の組み方（段落の余白など）を当てる。 */
  readonly richTextNodeIds?: readonly string[];
  /** PUBLIC_IMAGE_RESIZING=cloudflare のときの Studio 画像 origin。無ければ srcset を作らない。 */
  readonly imageResizeOrigin?: string | undefined;
  /** 素材の URL ごとの寸法。寸法の無い URL の画像に使う（`assets` が配列のとき）。 */
  readonly imageDimensions?: PublicImageDimensions;
  /** 公開1回の入力。事業所の情報と書体の定義を引き、route の入力として記録する。無ければ公開設定とスタイルの値を使う。 */
  readonly inputs?: Pick<RouteReader, "localBusiness" | "fontFamilies">;
  /** このページで送れるフォーム（#731）。あれば runtime と Turnstile を読み、送信先と site key を head に置く。 */
  readonly forms?: readonly ManagedFormSchema[];
  /** 選択内容プレビューだけ。検証済み文書のサイト内移動と素材 URL を候補配信先へ写す。 */
  readonly previewUrls?: ManagedPreviewUrlRewrite;
  /** owner 登録 module。この描画面で実行する順序。 */
  readonly siteScripts?: readonly SiteScript[];
  /** 応答の CSP を固定値に置き換える描画（live プレビュー）。公開用の CSP の上限（2048 字）は確かめない。 */
  readonly replacesContentSecurityPolicy?: boolean;
}) {
  const { origin, prefix, path, alternatePath, publicPath, siteName, embeds, forceNoindex, catalog, slashlessRoot = false } = input;
  const { document } = projectItemLists(input.document);
  const policy = input.previewUrls ? { ...input.policy, seo: { ...input.policy.seo,
    ...(input.policy.seo.favicon ? { favicon: managedPreviewResource(input.policy.seo.favicon, input.previewUrls) } : {}),
    ...(input.policy.seo.defaultOgImage ? { defaultOgImage: managedPreviewResource(input.policy.seo.defaultOgImage, input.previewUrls) } : {})
  } } : input.policy;
  // 同じ Site のリンクと言語切替を、このページの言語の公開ページへ合わせてから接頭辞を付ける。
  const localized = catalog ? localizeSiteLinks(document, { path: alternatePath, origin, routes: catalog.localizedRoutes }) : document;
  const preparedDocument = input.previewUrls ? managedPreviewDocument(localized, input.previewUrls) : prefixedDocument(localized, prefix, slashlessRoot);
  const plan = planManagedPublicRender(preparedDocument, policy, origin, embeds, input.assets, input.imageResizeOrigin, input.imageDimensions, prefix);
  const rendered = plan.document;
  // Validate the document path before projecting canonical and OpenGraph URLs onto the shared prefix.
  const resolved = resolvePageMetadata({ document: rendered, domain: origin, path, visibility: "public", assets: plan.assets });
  const publicUrl = `${origin}${publicPath}`;
  // サイトの favicon は、公開を許した URL（plan.siteFavicon）だけを出す。CSP の画像と同じ判定にそろえる。
  const { favicon: _siteFavicon, ...seo } = policy.seo;
  const metadata = managedSiteMetadata(resolved, { ...seo, defaultOgImage: plan.siteOgImage,
    ...(plan.siteFavicon ? { favicon: plan.siteFavicon } : {}) }, siteName, origin, prefix, publicUrl, forceNoindex);
  // 書体はサイト共通の版付き CSS にまとめ、使うページだけが <link> で読む（HTML の大きさに含めない）。
  const siteFonts = await managedFontStylesheet(input.siteStyles, policy.resourceOrigins);
  input.inputs?.fontFamilies(usedFontFamilies(rendered, input.siteStyles));
  const pageFonts = siteFonts ? managedFontsForPage(rendered, input.siteStyles, siteFonts) : { sources: [], inlineCss: "", external: false };
  const fontSources = pageFonts.sources;
  const fontStylesheet = siteFonts?.digest && pageFonts.external ? { digest: siteFonts.digest, css: siteFonts.css } : null;
  const [{ renderManagedPageBody }, alternates, runtime] = await Promise.all([
    // 描画器は動的に読み、ページを描かない Worker の route では react-dom/server を読み込まない。
    import("../src/managed-page-body.js"),
    managedPageHreflang(document.locale, alternatePath, origin, prefix,
      metadata.robots === "noindex, nofollow", input.includeCandidate ? document : undefined,
      catalog ? () => catalog.alternates(document.locale, alternatePath) : undefined, slashlessRoot),
    plan.head(policy.seo.ga4MeasurementId, fontSources, pageFonts.external ? ["'self'"] : undefined, !!input.forms?.length,
      input.siteScripts?.length ? [`${origin}${prefix}/_niho/scripts/`, ...policy.scriptOrigins] : [], policy.connectOrigins)
  ]);
  const breadcrumb = catalog ? managedBreadcrumb({ locale: rendered.locale, path: alternatePath, origin, prefix,
    siteName: policy.seo.siteName ?? siteName, pages: catalog.breadcrumbs, keepNoindex: policy.seo.robotsPolicy === "noindex", slashlessRoot,
    ownName: input.cmsDetailItem ? rendered.title : catalog.breadcrumbs(rendered.locale, alternatePath)?.title ?? rendered.title }) : null;
  const detail = input.cmsDetailItem ? { title: metadata.title,
    ...(metadata.description ? { description: metadata.description } : {}),
    ...(metadata.openGraph.image ? { image: metadata.openGraph.image.url } : {}), ...(input.cmsArticle ? { article: input.cmsArticle } : {}) } : undefined;
  const frameOverlays = input.siteStyles?.frame?.[rendered.locale]?.overlays ?? [];
  const head = renderPageHead(metadata) + plan.preloads + alternates + managedVerificationTags(policy.seo)
    + managedStructuredData(rendered, publicUrl, origin, prefix, siteName, policy.seo, detail, breadcrumb, localizedPathIdentity(rendered.locale, alternatePath) === "/",
      input.inputs ? () => input.inputs!.localBusiness() : undefined, slashlessRoot);
  // 枠の有無によらず、編集画面のキャンバスと同じ描画器で描く。
  const body = renderManagedPageBody(rendered, { blocks: managedPublicBlocks, siteStyles: input.siteStyles, assets: plan.assets, imageHints: plan.imageHints,
    blankEmbeds: createBlankEmbedRegistry({ parentOrigin: origin, entries: [], frameOrigins: policy.frameOrigins }) });
  const frameOverlayStyle = frameOverlays.length ? `<style>${presentationOverlayCss("[data-nw-frame]")}</style>` : "";
  // 編集画面のキャンバスと同じく body の余白は 0。枠のあるページは移行元と同じ reset で描く。
  const scope = `[data-nw-scope="${pageScope(rendered)}"]`;
  const publicCss = "body{margin:0}" + siteFramePageCss(rendered, input.siteStyles?.frame, scope)
    + presentationRichTextCss(scope, input.richTextNodeIds ?? []) + plan.css;
  // 外部の書体 CSS は本文の後で読み、最初の描画を止めない（swap の書体は届いた後に差し替わる）。
  // font-display:block の定義（アイコン）だけは head に書き、代替書体で合字の名前などが見えないようにする。
  // 版の無い CSS を指し、書体の定義やサブセットが変わっても HTML を作り直さずに済むようにする（サブセットの面もこの CSS が足す）。
  const fontLink = pageFonts.external ? `<link rel="stylesheet" href="${escapeAttribute(`${prefix}${MANAGED_CURRENT_FONT_STYLESHEET_PATH}`)}">` : "";
  const publicStyle = `<style>${pageFonts.inlineCss}${publicCss}</style>`;
  // フォームの runtime の設定。実行しない JSON なので CSP の script-src の対象外。`<` は escape して script を閉じさせない。
  const formsConfig = input.forms?.length && publicFormsSiteKey ? `<script type="application/json" id="nw-forms-config">${JSON.stringify({
    siteKey: publicFormsSiteKey, submitPath: `${prefix}/_niho/forms/submit`, forms: input.forms.map(({ id }) => id) }).replace(/</gu, "\\u003c")}</script>` : "";
  if (!input.replacesContentSecurityPolicy && runtime.csp.length > 2048) throw new Error("managed publication CSP exceeds 2048 bytes");
  const siteScriptTags = (input.siteScripts ?? []).map(({ sha256 }) => `<script type="module" src="${escapeAttribute(`${prefix}/_niho/scripts/${sha256}.js`)}"></script>`).join("");
  const html = `<!doctype html><html lang="${escapeAttribute(rendered.locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${PUBLIC_SYSTEM_FONT_STYLE}${publicStyle}${head}${frameOverlayStyle}${formsConfig}${runtime.scripts}</head><body>${body}${fontLink}${siteScriptTags}</body></html>`;
  // 和文のサブセットを作る材料として、family ごとに描く字を公開物の横に残す。
  const fontText = managedFontText(rendered, input.siteStyles);
  return { html, contentSecurityPolicy: runtime.csp, metadata, document: rendered, fontStylesheet, fontText };
}

export type ManagedPagePublicationTarget = {
  readonly siteId: string;
  readonly pageId: string;
  readonly locale: string;
  readonly path: string;
  readonly title: string;
  readonly sourceRevision: number;
  /** 描くページの版（文書と結び付け）の digest。route の入力として記録し、同じなら描かない。 */
  readonly source: string;
  /** この公開で公開するページ。入力が前回と同じでも描き、SEO の検査の結果を返す。 */
  readonly inspect?: boolean;
  readonly public: boolean;
  readonly bindings?: CmsPageBindingsDocument | null;
  readonly cmsSnapshot?: CmsReleaseSnapshot | null;
  readonly previousPath?: string;
  readonly lastModified?: string;
  readonly readDocument: () => Promise<PageDocument>;
};

const CMS_DETAIL_SLUG = /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/u;
/** 描いているページの先で、文書を読み始めておくページの数。 */
const PAGE_READ_AHEAD = 2;

/** 詳細テンプレートの URL を決めるのに要る項目。 */
type ManagedCmsDetailTarget = Pick<ManagedPagePublicationTarget, "locale" | "path" | "public" | "bindings" | "cmsSnapshot">;

function detailItemPath(target: ManagedCmsDetailTarget, item: CmsReleaseSnapshot["items"][number]): string | null {
  const detail = target.bindings?.detail;
  if (!detail || !matchesCmsPageDetailItem(detail, item)) return null;
  const slug = item.values[detail.slugFieldId];
  if (typeof slug !== "string" || !CMS_DETAIL_SLUG.test(slug)
    || validatePagePath(`${target.path}/${slug.toLowerCase()}`) !== null) return null;
  return `${target.path}/${slug}`;
}

function publicationPaths(target: ManagedPagePublicationTarget): string[] {
  if (!target.public) return [];
  if (!target.bindings) return [target.path];
  if (!target.cmsSnapshot) return [];
  if (!target.bindings.detail) return target.bindings.lists.length ? [target.path] : [];
  return target.cmsSnapshot.items.flatMap((item) => detailItemPath(target, item) ?? []);
}

export type ManagedCmsDetailRoutes = {
  /** 公開する詳細テンプレートを持つ collection。`managedCmsCollectionKey` で言語ごとに持つ。 */
  readonly collections: ReadonlySet<string>;
  /** `managedCmsItemRouteKey` ごとの詳細ページの公開パス。 */
  readonly items: ReadonlyMap<string, string>;
};

export const managedCmsItemRouteKey = (locale: string, collectionId: string, itemId: string) =>
  `${locale}\u0000${collectionId}\u0000${itemId}`;
export const managedCmsCollectionKey = (locale: string, collectionId: string) => `${locale}\u0000${collectionId}`;

/**
 * 公開する詳細テンプレートと、それが表す CMS 項目の URL。CMS の汎用 route（`/cms/...`）はこの URL に譲る。
 * collection の汎用 route を作り直す公開では、その collection を使うページも必ず作り直すため、対象ページだけで判断できる。
 */
export function managedCmsDetailRoutes(targets: readonly ManagedCmsDetailTarget[]): ManagedCmsDetailRoutes {
  const collections = new Set<string>(), items = new Map<string, string>();
  for (const target of targets) {
    const detail = target.public ? target.bindings?.detail : undefined;
    if (!detail || !target.cmsSnapshot) continue;
    collections.add(managedCmsCollectionKey(target.locale, detail.collectionId));
    for (const item of target.cmsSnapshot.items) {
      const path = detailItemPath(target, item);
      const key = managedCmsItemRouteKey(target.locale, item.collectionId, item.itemId);
      // 複数のテンプレートが同じ項目を表すときも、公開ごとに転送先が変わらないようにする。
      if (path && (!items.has(key) || path < items.get(key)!)) items.set(key, path);
    }
  }
  return { collections, items };
}

/**
 * 公開するページのフォーム（#731）。送れないフォームと、通知先・Turnstile の鍵が無いサイトは公開を止める。
 * 完了ページは同じ言語の公開中のページだけを、公開の接頭辞付きの path にする（`pagePath` が route の入力として記録する）。
 */
function publishedForms(document: PageDocument, policy: ManagedPublicPolicy, pagePath: (pageId: string, locale: string) => string | undefined,
  prefix: string, slashlessRoot: boolean): ManagedFormSchema[] {
  const { forms, problems } = extractManagedForms(document, (form) => {
    const path = form.formCompletionPageId ? pagePath(form.formCompletionPageId, document.locale) : undefined;
    return path === undefined ? null : publicationPath(prefix, path, slashlessRoot);
  });
  if (problems.length) throw new Error(`managed form ${problems[0]!.code}`);
  if (!forms.length) return [];
  if (!policy.forms?.notifyEmails.length) throw new Error("managed form notify missing");
  if (!publicFormsSiteKey) throw new Error("managed form turnstile missing");
  return forms;
}

export class ManagedPagePublicationError extends Error {
  constructor(readonly url: string, options?: ErrorOptions) {
    super("managed page artifact generation failed", options);
    this.name = "ManagedPagePublicationError";
  }
}

const publicationFailureMessages: Readonly<Record<string, string>> = {
  "managed form unsupported_control": "フォームにファイルかパスワードの欄があります。Studio のフォームでは送れないので、外してから公開してください。",
  "managed form duplicate_name": "1つのフォームの中に、同じ名前の欄があります。欄の名前を変えてから公開してください。",
  "managed form missing_submit": "フォームに送信ボタンがありません。送信ボタンを置いてから公開してください。",
  "managed form too_many_controls": "フォームの欄が30を超えています。欄を減らしてから公開してください。",
  "managed form notify missing": "フォームの通知先がありません。公開設定の「フォームの通知先」を保存してから公開してください。",
  "managed form turnstile missing": "この Studio では、フォームの送信の確認（Turnstile）の設定がありません。運用の担当に連絡してください。",
  "managed page source missing": "保存済みのページ文書が見つかりません。ページを保存し直してから再公開してください。",
  "managed page source unavailable": "ページ文書を読み込めませんでした。時間をおいて再公開してください。",
  "managed page source digest mismatch": "保存済みのページ文書に不整合があります。ページを再保存してから再公開してください。",
  "managed page source scope mismatch": "ページ文書の対象が一致しません。ページを開き直して再公開してください。",
  "publication state unavailable": "公開状態を読み込めませんでした。時間をおいて再公開してください。",
  "managed publication target scope mismatch": "公開対象サイトの情報が一致しません。ページを開き直して再公開してください。",
  "managed public policy unreadable": "サイトの公開設定（SEO・計測・埋め込み先・素材の配信元）を読めませんでした。サイト設定を開いて保存し直してから、再公開してください。",
  "missing CMS release": "CMS に結び付いたページの言語の CMS がまだ公開されていません。先に CMS の項目を公開してから、サイトを公開してください。",
  "duplicate published route path": "公開する URL が、ほかのページか CMS 項目の URL と重なっています。ページのパスか CMS 項目のスラッグを変えてから公開してください。",
  "published route is already owned by another page": "公開する URL が、ほかのページか CMS 項目の URL と重なっています。ページのパスか CMS 項目のスラッグを変えてから公開してください。",
  "managed publication CSP exceeds 2048 bytes": "JavaScript の読込先・通信先を含むセキュリティ設定が 2048 文字を超えています。公開設定の origin を減らしてから再公開してください。",
  "managed publication HTML too large": "ページが大きすぎて公開できません（HTML は200万字まで）。一覧に出す項目を絞り込むか、繰り返す要素の中の要素を減らしてから再公開してください。"
};

/** 利用者が直せる、既知の失敗の理由。知らない失敗（一時的な障害など）は undefined。任意の描画・保存のエラーは渡さない。 */
export function managedPagePublicationFailureReason(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 8; depth++) {
    if (current instanceof DocumentValidationError) {
      const detail = `${current.path}: ${current.reason}`.replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, 180).trim();
      return `ページ文書の検証に失敗しました（${detail}）。`;
    }
    if (!(current instanceof Error)) break;
    const known = publicationFailureMessages[current.message];
    if (known) return known;
    current = current.cause;
  }
  return undefined;
}

/** Return a safe, actionable reason without forwarding arbitrary renderer or storage errors. */
export function managedPagePublicationFailureMessage(error: unknown): string {
  return managedPagePublicationFailureReason(error) ?? "ページ文書・CMS 項目・公開設定を検証できませんでした。内容を確認して再公開してください。";
}

/** 公開の基にする版と Site の設定。呼び出し元が読んで CAS に使う値で、公開の準備では読み直さない。 */
export type ManagedPublicationCurrent = {
  readonly published: PublishedEdition;
  readonly siteName: string;
  readonly policyJson: string;
  readonly policyVersion: string;
  readonly domainVersion: string;
  readonly styleDraftVersion: string;
  readonly stylePublishedVersion: string;
};

/** この公開で作る route。HTML を作る前に、対象のページと CMS の release だけから決まる。 */
export type ManagedPublicationRouteCandidate = Pick<PublishedRoute, "pageId" | "locale" | "path" | "cmsReleaseId">;

/** 選択内容プレビューだけ: 開いた1 route だけを作り、公開物を `bucket`（メモリ上）へ書く。 */
export type ManagedPublicationSingleRoute = {
  /** 候補（公開物と同じ順）から作る route の path を選ぶ。null なら route を作らず、転送だけの manifest にする。 */
  readonly select: (candidates: readonly ManagedPublicationRouteCandidate[]) => string | null;
  readonly bucket: PublishedSiteObjectStore;
  /** 書体 CSS とサイトスクリプトを、プレビューの作成時に保存済み。閲覧のたびには書かない。 */
  readonly sharedFilesStored?: boolean;
};

/** パンくずと対訳で、`path` の route の noindex を読むことがあるページか（同じページの言語ごとの版と、親のページ）。 */
function relatedPublicationPath(route: Pick<ManagedPublicationRouteCandidate, "locale" | "path">, locale: string, path: string): boolean {
  const own = localizedPathIdentity(route.locale, route.path), other = localizedPathIdentity(locale, path);
  return other === "/" || own === other || own.startsWith(`${other}/`);
}

/** 描いた route を数える口。テストが、入力が同じ route を描かないことを確かめるのに使う。 */
export const managedRouteRenders: { observe?: ((route: { readonly pageId: string; readonly locale: string; readonly path: string }) => void) | undefined } = {};

/**
 * 固定ページ・CMS 詳細の route を1つ描く。入力は `reader` から引き、D1・R2 を読まない。
 * 結び付けの解決が読んだ release の項目・一覧、目録・素材・埋め込みは、引いた関数が route の入力として記録する。
 */
async function renderPageRoute(reader: RouteReader, target: ManagedPagePublicationTarget, document: PageDocument, path: string,
  richTextText: (value: string) => string, previewUrls?: ManagedPreviewUrlRewrite) {
  const { origin, prefix, policy, siteName, imageResizeOrigin, slashlessRoot = false } = reader.sources;
  const { styles: siteStyles, componentLibrary } = reader.sources.styles!;
  if (componentLibrary) {
    const used = Object.keys(componentUsage(document, componentLibrary));
    if (used.length) {
      for (const id of used) reader.read(`component:${id}`);
      reader.read("component-tokens");
      document = resolvePageDocument(document, componentLibrary, managedBlockContracts, siteStyles).document;
    }
  }
  const bindings = target.bindings ?? null, snapshot = reader.snapshot;
  const selection = bindings?.detail ? { slug: path.slice(target.path.length + 1) } : undefined;
  const projected = bindings && snapshot
    ? resolveCmsPageBindings(document, bindings, reader.cmsSource(), {
      blocks: managedBlockContracts, page: { siteStyles },
      richText: cmsRichTextProjection({ released: true }), richTextText,
      ...(selection ? { detail: selection } : {})
    })
    : document;
  if (!projected) return null;
  const cmsArticle = bindings?.detail && snapshot && selection ? cmsDetailArticle(bindings, reader.cmsSource(), selection) : undefined;
  // 共通の枠は CMS の結び付けを解決した後の本文を包む。以降の素材・CSP・SEO 検査は枠も含めて走る。
  const framed = projectItemLists(composeSiteFrame(projected, siteStyles.frame)).document;
  const publicPath = publicationPath(prefix, path, slashlessRoot);
  const embeds = publishedEmbeds(framed, { siteId: projected.siteId, pageId: projected.pageId, locale: projected.locale, parentOrigin: origin, publicPath: prefix + path },
    policy, reader.embedConnections);
  const canonicalPath = /[A-Z]/u.test(path) ? path.toLowerCase() : path;
  // URL で置いたこの Site の Studio 素材（本文の画像など）も、素材の参照と同じく公開を許す。
  // 画像で選んだファビコンと共有画像も、同じ URL の Studio 素材として引く。
  const seoImageUrls = [framed.meta?.favicon, policy.seo.favicon, policy.seo.defaultOgImage].filter((url): url is string => typeof url === "string");
  const references = [...uniqueAssetReferences(framed),
    ...studioAssetReferencesInUrls(documentResourceUrls(framed.body), reader.sources.assetOrigin),
    ...seoImageUrls.flatMap((url) => {
      const asset = reader.seoImageAsset(url);
      return asset ? [asset.reference] : [];
    })];
  const forms = publishedForms(framed, policy, reader.pagePath, prefix, slashlessRoot);
  const rendered = await renderManagedPage({ document: framed, policy, origin, prefix, path: canonicalPath, alternatePath: path, publicPath, siteName, embeds, slashlessRoot,
    assets: reader.pageAssets(references), imageResizeOrigin, siteStyles, catalog: reader, inputs: reader,
    ...(bindings?.detail ? { cmsDetailItem: true, richTextNodeIds: cmsRichTextContainerIds(bindings) } : {}),
    ...(cmsArticle ? { cmsArticle } : {}), ...(forms.length ? { forms } : {}), ...(previewUrls ? { previewUrls } : {}),
    siteScripts: siteScriptsForPage(siteStyles.scripts, target.pageId) });
  return { rendered, embeds, forms };
}

/**
 * 公開1回の route をすべて作り、manifest を1つ書く。route の一覧は毎回、対象のページと CMS の release から全部作る。
 * 前回の公開の route が読んだ入力の digest が今も同じなら描かず、前回の公開物と記録を使う。
 */
export async function prepareManagedPagePublicationBatch(input: {
  readonly store: CmsStore;
  readonly targets: readonly ManagedPagePublicationTarget[];
  readonly siteId?: string;
  readonly current: ManagedPublicationCurrent;
  readonly policyMode?: "current" | "published";
  readonly domainMode?: "current" | "published";
  /** 取込のページ反映だけ: 前回の公開の route のうち、この公開でも残すもの。ほかの公開は、route をすべて作る。 */
  readonly retain?: (route: PublishedRoute) => boolean;
  readonly siteStyles: SiteStyles;
  readonly siteStylesVersion: string;
  readonly componentLibrary?: ComponentLibrary;
  readonly publishSiteStyles?: boolean;
  readonly publicationId: string;
  readonly publicUrl: URL;
  readonly publicPrefix: string;
  /** CMS の汎用 route。 */
  readonly cms?: ManagedCmsStaticRoutes;
  readonly redirects: readonly ManagedSiteRedirect[];
  /** `redirects` の基にした転送一覧の版。サイトの公開は転送一覧（下書き）の版、ほかの公開は公開中の版の値。 */
  readonly redirectVersion?: string;
  /** この公開で使った言語ごとの CMS release。省略すると前回の公開の値を引き継ぐ。 */
  readonly cmsReleases?: Readonly<Record<string, string>>;
  readonly previewUrls?: ManagedPreviewUrlRewrite;
  readonly singleRoute?: ManagedPublicationSingleRoute;
}) {
  const { singleRoute } = input;
  const { store, targets, publicUrl, publicPrefix, current, siteStylesVersion, retain } = input;
  const siteId = input.siteId ?? targets[0]?.siteId;
  if (!siteId || targets.some((target) => target.siteId !== siteId)) throw new Error("managed publication target scope mismatch");
  const origin = publicUrl.origin;
  const publicBaseUrl = origin + publicPrefix;
  // 共有ホストとプレビューにはサイト固有の実行コードを含めない。登録済みのスタイルはそのまま保持する。
  const siteStyles = !input.previewUrls && store.publicOrigin && origin !== store.publicOrigin && !publicPrefix
    ? input.siteStyles : { ...input.siteStyles, scripts: [] };
  const slashlessRoot = Boolean(publicPrefix && !input.previewUrls && store.slashlessRootUrl === publicBaseUrl);
  const siteName = current.siteName;
  const edition = current.published;
  const manifest = edition.manifest;
  const publishedPolicy = readManagedPublicPolicy(input.policyMode === "published" && edition.publicPolicy ? edition.publicPolicy
    : JSON.parse(current.policyJson), origin);
  const previewResourceOrigin = input.previewUrls ? new URL(input.previewUrls.resourceBase).origin : undefined;
  const policy = previewResourceOrigin ? { ...publishedPolicy,
    resourceOrigins: [...new Set([...publishedPolicy.resourceOrigins, previewResourceOrigin])] } : publishedPolicy;
  const policyVersion = input.policyMode === "published"
    ? edition.publicPolicyVersion ?? (edition.manifest ? current.policyVersion : "initial") : current.policyVersion;
  const domainVersion = (input.domainMode ?? input.policyMode) === "published"
    ? edition.publicDomainVersion ?? (edition.manifest ? current.domainVersion : "initial") : current.domainVersion;

  // ページの文書は、描く route と noindex を知るのに要るときだけ、1回だけ読む。
  const documents = new Map<ManagedPagePublicationTarget, Promise<PageDocument>>();
  // 同じ記事の抜粋と検索の字は多くの route の一覧に出るので、本文を字にするのは公開1回につき1回にする。
  const plainTexts = new Map<string, string>(), toPlainText = cmsRichTextText({ released: true });
  const richTextText = (value: string) => {
    let text = plainTexts.get(value);
    if (text === undefined) plainTexts.set(value, text = toPlainText(value));
    return text;
  };
  // 共通スタイルと部品の検査は重いので、公開1回につき1回にする。失敗は、読んだページの失敗として返す。
  let validateDocument: ((document: PageDocument) => void) | undefined;
  const documentOf = (target: ManagedPagePublicationTarget) => {
    let document = documents.get(target);
    if (!document) {
      document = target.readDocument().then((value) => {
        (validateDocument ??= persistableDocumentValidator(input.siteStyles, input.componentLibrary))(value);
        return value;
      }).catch((error) => { throw new ManagedPagePublicationError(`${origin}${publicPrefix}${target.path}`, { cause: error }); });
      documents.set(target, document);
    }
    return document;
  };
  const candidates: ManagedPublicationRouteCandidate[] = [
    ...targets.flatMap((target) => publicationPaths(target).map((path) => ({ pageId: target.pageId, locale: target.locale, path,
      ...(target.bindings && target.cmsSnapshot ? { cmsReleaseId: target.cmsSnapshot.releaseId } : {}) }))),
    ...(input.cms?.routes ?? []).map(({ pageId, locale, path, snapshot }) => ({ pageId, locale, path, cmsReleaseId: snapshot.releaseId }))
  ].sort((a, b) => a.path.localeCompare(b.path) || a.locale.localeCompare(b.locale) || a.pageId.localeCompare(b.pageId));
  let selectedRoute: ManagedPublicationRouteCandidate | undefined;
  if (singleRoute) {
    // すべての route を描くときは公開物の書込みが確かめる、URL の重なり。
    const paths = new Set<string>();
    for (const { path } of candidates) {
      if (paths.has(path)) throw new ManagedPagePublicationError(origin + publicPrefix + path, { cause: new Error("duplicate published route path") });
      paths.add(path);
    }
    const path = singleRoute.select(candidates);
    selectedRoute = candidates.find((candidate) => candidate.path === path);
  }
  /** この呼出しで描く route か。プレビューは選んだ1つだけ。 */
  const rendersPath = (path: string) => !singleRoute || path === selectedRoute?.path;
  const alternatePages: ManagedPageAlternate[] = retain ? (manifest?.routes ?? []).filter(retain) : [];
  for (const target of targets) {
    const paths = publicationPaths(target);
    const previous = manifest?.routes.find((route) => route.pageId === target.pageId
      && route.locale === target.locale && route.sourceRevision === target.sourceRevision);
    const sourceNoindex = policy.seo.robotsPolicy === "noindex" ? true
      : !paths.length || singleRoute && !(selectedRoute && paths.some((path) => relatedPublicationPath(selectedRoute, target.locale, path))) ? false
      : previous && manifest?.robotsPolicy !== "noindex" ? previous.noindex === true
      : await documentOf(target).then((document) => document.meta?.noindex === true);
    alternatePages.push(...paths.map((path) => ({ pageId: target.pageId, locale: target.locale, path, noindex: sourceNoindex,
      ...(target.bindings?.detail ? {} : { title: target.title }) })));
  }
  const catalog = new PublicationCatalog(alternatePages, input.cms?.pages ?? []);
  const redirects = input.redirects;
  const knownPaths = [...catalog.paths(), ...redirects.map(({ fromPath }) => fromPath)].map((path) => publicationPath(publicPrefix, path, slashlessRoot));
  // サーバーが出す警告は、知っている code だけ（クライアントは知らない code も受け取る）。
  const warnings: { code: EditorReleaseWarningCode; message: string }[] = [];
  function inspect(route: PublishedRouteInput & { readonly html: string }) {
    if (warnings.length >= 100) return;
    const pageUrl = origin + publicationPath(publicPrefix, route.path, slashlessRoot);
    if (!route.description?.trim()) warnings.push({ code: "missing-description", message: "検索結果に出す説明文がありません: " + route.path });
    warnings.push(...inspectManagedHtmlSeo(route.html, { locale: route.locale, pageUrl, knownPaths }));
  }

  // 公開1回の入力。素材と埋め込みの接続は Site の分を1回ずつ読む。
  const [assets, embeds] = await Promise.all([store.publicationAssets(siteId), managedEmbedConnections(store.db, siteId, origin)]);
  const inputs = new PublicationInputs({ origin, prefix: publicPrefix, slashlessRoot, siteName, policy, styles: { version: siteStylesVersion, styles: siteStyles, ...(input.componentLibrary ? { componentLibrary: input.componentLibrary } : {}) },
    imageResizeOrigin: store.imageResizeOrigin, assetOrigin: store.publicOrigin, catalog, pages: new Map(targets.map((target) => [publicationPageKey(target.pageId, target.locale), target.source])),
    embeds, assets, snapshots: input.cms?.snapshots ?? [], ...(input.cms ? { cmsRoute: input.cms.route, cmsItemDetailPath: input.cms.itemDetailPath } : {}) });
  const previousByPath = new Map((manifest?.routes ?? []).map((route) => [route.path, route]));
  /** 前回の同じ path の route が読んだ入力が、今も同じなら、その route。 */
  async function unchanged(route: { readonly pageId: string; readonly locale: string; readonly path: string }, snapshot: CmsReleaseSnapshot | null, requiredInputs: readonly string[] = []) {
    const previous = previousByPath.get(route.path);
    if (!previous?.inputs || previous.pageId !== route.pageId || previous.locale !== route.locale
      || requiredInputs.some((name) => !previous.inputs!.names.includes(name))) return null;
    return await inputs.unchanged(previous.inputs, snapshot) ? previous : null;
  }
  let renderedRoutes = 0, reusedRoutes = 0;
  const rendering = (reader: RouteReader, names: readonly string[], route: { readonly pageId: string; readonly locale: string; readonly path: string }) => {
    for (const name of names) reader.read(name);
    managedRouteRenders.observe?.({ pageId: route.pageId, locale: route.locale, path: route.path });
    renderedRoutes++;
  };

  let activeUrl = origin + publicPrefix + "/";
  // 公開中の書体 CSS は、ページの HTML と manifest より先に1回だけ保存し、manifest に sha256 を残す（/_niho/fonts.css が返す）。
  const siteFontStylesheet = await managedFontStylesheet(siteStyles, policy.resourceOrigins);
  if (siteFontStylesheet?.digest && !singleRoute?.sharedFilesStored) await putPublishedFontStylesheet(store.bucket, siteId, { digest: siteFontStylesheet.digest, css: siteFontStylesheet.css });
  // script 本文は style metadata と照合してから、公開物の content-addressed key へ一度だけ写す。
  if (!singleRoute?.sharedFilesStored) await Promise.all((siteStyles.scripts ?? []).map(async (script) => {
    const object = await store.bucket.get(siteScriptObjectKey(siteId, script.sha256));
    if (!object) throw new Error("managed site script missing");
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength !== script.bytes) throw new Error("managed site script size mismatch");
    const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    await putPublishedSiteScript(store.bucket, siteId, script.sha256, source);
  }));
  // CMS 詳細の更新日時は、表す項目の版が変わったときだけ変える。前回の公開の release は1回だけ読む。
  const previousReleases = new Map<string, Promise<CmsReleaseSnapshot | null>>();
  const previousRelease = (releaseId: string) => {
    let loaded = previousReleases.get(releaseId);
    if (!loaded) { loaded = store.snapshot(siteId, releaseId).catch(() => null); previousReleases.set(releaseId, loaded); }
    return loaded;
  };
  const detailItem = (detail: NonNullable<CmsPageBindingsDocument["detail"]>, snapshot: CmsReleaseSnapshot, slug: string) =>
    snapshot.items.find((item) => matchesCmsPageDetailItem(detail, item) && item.values[detail.slugFieldId] === slug);
  async function sameDetailItem(current: CmsReleaseSnapshot["items"][number] | undefined, previousReleaseId: string) {
    if (!current) return false;
    const previous = (await previousRelease(previousReleaseId))?.items
      .find((item) => item.collectionId === current.collectionId && item.itemId === current.itemId);
    return previous?.revision === current.revision;
  }
  const withSiteScripts = <T extends { readonly html: string; readonly contentSecurityPolicy?: string }>(rendered: T, scripts: readonly SiteScript[]) => {
    if (!scripts.length && !policy.connectOrigins.length) return rendered;
    const add = (csp: string, directive: "script-src" | "connect-src", sources: readonly string[]) => csp.replace(
      new RegExp(`${directive} ([^;]+)`, "u"), (_match, current: string) => `${directive} ${[...new Set([
        ...current.split(/\s+/u).filter((value) => value && value !== "'none'"), ...sources
      ])].sort().join(" ") || "'none'"}`);
    let contentSecurityPolicy = rendered.contentSecurityPolicy ?? "";
    if (scripts.length) contentSecurityPolicy = add(contentSecurityPolicy, "script-src", [`${origin}${publicPrefix}/_niho/scripts/`, ...policy.scriptOrigins]);
    contentSecurityPolicy = add(contentSecurityPolicy, "connect-src", policy.connectOrigins);
    if (contentSecurityPolicy.length > 2048) throw new Error("managed publication CSP exceeds 2048 bytes");
    const tags = scripts.map(({ sha256 }) => `<script type="module" src="${escapeAttribute(`${publicPrefix}/_niho/scripts/${sha256}.js`)}"></script>`).join("");
    if (scripts.length && !rendered.html.includes("</body>")) throw new Error("managed publication HTML body missing");
    return { ...rendered, contentSecurityPolicy, html: scripts.length ? rendered.html.replace("</body>", `${tags}</body>`) : rendered.html };
  };
  /** 描画に関係なく、この公開の版と前回の公開から決まる route の項目。 */
  async function pageRouteMetadata(target: ManagedPagePublicationTarget, path: string) {
    const bindings = target.bindings ?? null, snapshot = target.cmsSnapshot;
    const previousPath = target.previousPath === undefined ? path : target.previousPath + path.slice(target.path.length);
    const previousRoute = manifest?.routes.find((route) => route.pageId === target.pageId && route.locale === target.locale
      && route.path === previousPath && route.sourceRevision === target.sourceRevision);
    let lastModified = !previousRoute || previousRoute.cmsReleaseId === snapshot?.releaseId
      ? previousRoute?.lastModified ?? target.lastModified : undefined;
    const item = bindings?.detail && snapshot ? detailItem(bindings.detail, snapshot, path.slice(target.path.length + 1)) : undefined;
    // CMS 詳細の更新日時は、項目の内容が変わって公開した時刻（#704）。
    if (item?.contentModifiedAt) lastModified = item.contentModifiedAt;
    // 時刻の無い項目（旧形式の release）は、別の項目の公開で release が変わっても、この項目の版が同じなら前回のまま。
    else if (!lastModified && previousRoute?.lastModified && previousRoute.cmsReleaseId
      && await sameDetailItem(item, previousRoute.cmsReleaseId)) lastModified = previousRoute.lastModified;
    return { previousRoute, pageId: target.pageId, locale: target.locale, path, sourceRevision: target.sourceRevision,
      ...(lastModified ? { lastModified } : {}), ...(bindings && snapshot ? { caseSensitive: true as const, sourcePath: target.path, cmsReleaseId: snapshot.releaseId } : {}),
      ...(bindings?.detail && snapshot ? { collection: snapshot.schema.collections.find(({ id }) => id === bindings.detail!.collectionId)?.label ?? bindings.detail.collectionId } : {}) };
  }
  async function* routes(): AsyncGenerator<PublishedRouteInput> {
    for (const [index, target] of targets.entries()) {
      if (!target.public) {
        // 非公開にするページも、保存した文書が読めることを確かめる。
        if (!singleRoute) await documentOf(target);
        continue;
      }
      const bindings = target.bindings ?? null;
      const snapshot = target.cmsSnapshot ?? null;
      if (bindings && !snapshot) throw new ManagedPagePublicationError(`${origin}${publicPrefix}${target.path}`);
      for (const path of publicationPaths(target)) {
        if (!rendersPath(path)) continue;
        activeUrl = `${origin}${publicPrefix}${path}`;
        try {
          const { previousRoute, ...metadata } = await pageRouteMetadata(target, path);
          const reused = !target.inspect && await unchanged(metadata, snapshot);
          if (reused) {
            reusedRoutes++;
            yield { ...metadata, reused };
            continue;
          }
          // 続くページの文書も読み始め、読込の待ちを重ねる。読込の失敗は、そのページを処理するときに返る。
          for (const next of targets.slice(index + 1, index + 1 + PAGE_READ_AHEAD)) void documentOf(next).catch(() => undefined);
          const document = await documentOf(target);
          const reader = inputs.reader(snapshot);
          rendering(reader, [...PAGE_ROUTE_INPUTS, `page:${target.pageId}:${target.locale}`], metadata);
          const result = await renderPageRoute(reader, target, document, path, richTextText, input.previewUrls);
          if (!result) continue;
          const { rendered, embeds, forms } = result;
          const scripts = siteScriptsForPage(siteStyles.scripts, target.pageId).map(({ sha256 }) => ({ sha256 }));
          // CMS の一覧を持つページは、ページが同じ版のあいだ、並べた項目の内容が変わった時刻の最大を更新日時にする（前回より戻さない）。
          const listedAt = !bindings?.detail && previousRoute ? latestCmsContentModifiedAt(reader.listed) : undefined;
          const listModified = listedAt && (!previousRoute?.lastModified || Date.parse(listedAt) > Date.parse(previousRoute.lastModified))
            ? listedAt : listedAt && previousRoute?.lastModified;
          const route = { ...metadata, ...(listModified ? { lastModified: listModified } : {}), html: rendered.html, contentSecurityPolicy: rendered.contentSecurityPolicy,
            embeds: embeds.map(({ refId, src }) => ({ refId, src: src.href })), title: rendered.document.title,
            description: rendered.metadata.description ?? "",
            noindex: rendered.metadata.robots === "noindex, nofollow",
            ...(rendered.fontText ? { fontText: rendered.fontText } : {}), ...(forms.length ? { forms } : {}), ...(scripts.length ? { scripts } : {}), inputs: await inputs.record(reader.names, snapshot) };
          inspect(route);
          yield route;
        } catch (error) { throw new ManagedPagePublicationError(activeUrl, { cause: error }); }
      }
    }
    const cms = input.cms;
    for (const candidate of cms?.routes ?? []) {
      if (!rendersPath(candidate.path)) continue;
      activeUrl = origin + publicPrefix + candidate.path;
      const metadata = { pageId: candidate.pageId, locale: candidate.locale, path: candidate.path, sourceRevision: 1,
        cmsReleaseId: candidate.snapshot.releaseId, ...(candidate.lastModified ? { lastModified: candidate.lastModified } : {}) };
      const reused = await unchanged(metadata, candidate.snapshot, ["site-scripts"]);
      if (reused) {
        reusedRoutes++;
        yield { ...metadata, reused };
        continue;
      }
      const reader = inputs.reader(candidate.snapshot);
      rendering(reader, CMS_ROUTE_INPUTS, metadata);
      const scripts = siteScriptsForPage(siteStyles.scripts, candidate.pageId);
      const rendered = withSiteScripts(await cms!.render(candidate, reader), scripts);
      const route = { ...metadata, ...rendered, ...(scripts.length ? { scripts: scripts.map(({ sha256 }) => ({ sha256 })) } : {}), inputs: await inputs.record(reader.names, candidate.snapshot) };
      inspect(route);
      yield route;
    }
  }
  // 公開中のページの一覧は、この公開の対象のページ。
  const pages = targets.filter((target) => target.public).map((target) => ({ pageId: target.pageId, locale: target.locale,
    revision: target.sourceRevision, path: target.path, title: target.title,
    ...(target.cmsSnapshot ? { cmsReleaseId: target.cmsSnapshot.releaseId } : {}) }));
  let prepared: Awaited<ReturnType<typeof preparePublishedSiteBatch>>;
  try {
    prepared = await preparePublishedSiteBatch({ bucket: singleRoute?.bucket ?? store.bucket, siteId, publicationId: input.publicationId,
      expectedVersion: edition.version, currentManifestKey: edition.manifestKey, ...(edition.manifest ? { currentManifest: edition.manifest } : {}), ...(retain ? { retain } : {}),
      publicPolicyVersion: policyVersion, publicDomainVersion: domainVersion, publicPolicy: publishedPolicy,
      ...(input.redirectVersion === undefined ? {} : { redirectVersion: input.redirectVersion }),
      siteStylesVersion, cmsReleases: input.cmsReleases ?? Object.fromEntries(edition.cmsReleases),
      pages, previousPages: [...edition.pages.values()], routes: routes(), redirects,
      siteName: policy.seo.siteName ?? siteName, siteDescription: policy.seo.description ?? "",
      robotsPolicy: policy.seo.robotsPolicy, publicBaseUrl, slashlessRoot, fontStylesheet: siteFontStylesheet?.digest ?? null,
      onRouteWriteFailure: (path) => { activeUrl = origin + publicPrefix + path; } });
  } catch (error) {
    if (error instanceof ManagedPagePublicationError) throw error;
    throw new ManagedPagePublicationError(activeUrl, { cause: error });
  }
  // route の公開物（path と HTML の digest）が前回の公開から変わったページ。公開記録は、描き直して変わったページにだけ書く。
  const routeArtifacts = (routes: readonly PublishedRoute[]) => {
    const pages = new Map<string, string[]>();
    for (const { pageId, locale, path, digest } of routes) {
      const key = publicationPageKey(pageId, locale);
      pages.set(key, [...pages.get(key) ?? [], `${path}\u0000${digest}`]);
    }
    return new Map([...pages].map(([key, artifacts]) => [key, artifacts.sort().join("\n")]));
  };
  const before = routeArtifacts(manifest?.routes ?? []), after = routeArtifacts(prepared.routes);
  const changedPages: ReadonlySet<string> = new Set(targets.map(({ pageId, locale }) => publicationPageKey(pageId, locale))
    .filter((key) => before.get(key) !== after.get(key)));
  return { ...prepared, changedPages, expectedManifestKey: edition.manifestKey, policyVersion, domainVersion,
    expectedPolicyVersion: current.policyVersion, expectedDomainVersion: current.domainVersion,
    expectedSiteStyleDraftVersion: current.styleDraftVersion, expectedSiteStylePublishedVersion: current.stylePublishedVersion,
    siteStylesVersion, publishSiteStyles: input.publishSiteStyles === true,
    candidates, fontStylesheet: siteFontStylesheet?.digest ?? null,
    renderedRoutes, reusedRoutes, warnings: warnings.slice(0, 100) };
}
