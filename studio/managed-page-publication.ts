import { assetKey, uniqueAssetReferences } from "../src/assets.js";
import { parsePageDocument, type PageDocument, type PageNode } from "../src/core.js";
import { createBlankEmbedRegistry } from "../src/embeds.js";
import { pageScope } from "../src/css.js";
import { managedVerificationTags, type ManagedLocalBusinessSeo, type ManagedSiteSeoSettings } from "../src/managed-seo-settings.js";
import type { SiteStyles } from "../src/site-styles.js";
import { composeSiteFrame } from "../src/site-frame.js";
import { renderPageHead, resolvePageMetadata, validatePagePath, type PageMetadata } from "../src/pages.js";
import type { CmsPublicAsset, CmsReleaseSnapshot } from "../src/cms-v2.js";
import { cmsDetailArticle, cmsRichTextContainerIds, matchesCmsPageDetailItem, resolveCmsPageBindings, type CmsDetailArticle, type CmsPageBindingsDocument } from "../src/cms-page-bindings.js";
import { cmsRichTextProjection, cmsRichTextText } from "./managed-cms-rich-text.js";
import { documentResourceUrls, studioAssetReferencesInUrls } from "./managed-assets.js";
import type { CmsStore } from "./managed-cms-store.js";
import { emptyManagedPublicPolicy, managedBlockContracts, readManagedPublicPolicy, type ManagedPublicPolicy } from "./managed-embed-contract.js";
import { readPageSource, type PageSourceRow } from "./managed-page-source.js";
import { managedPublicBlocks, planManagedPublicRender, publicFormsSiteKey, resolvePublishedEmbeds, type PublicImageDimensions } from "./managed-public-policy.js";
import { extractManagedForms, type ManagedFormSchema } from "./managed-forms.js";
import { readManagedPublishedSiteStyles, readManagedSiteStyles, siteStylesForPublication } from "./managed-site-styles.js";
import { kamakuraOgImageUrl } from "./kamakura-public-images.js";
import { loadPublishedSiteManifest, preparePublishedSiteBatch, putPublishedFontStylesheet, type PublishedRouteInput } from "./managed-publication.js";
import type { ManagedSiteRedirect } from "../src/managed-site-redirects.js";
import { inspectManagedHtmlSeo } from "../src/managed-html-seo-checks.js";
import { localizeSiteLinks, localizedPathIdentity } from "./managed-locale-links.js";
import { presentationDisclosureCss, presentationOverlayCss, presentationResetCss, presentationRichTextCss } from "../src/presentation.js";
import { managedFontStylesheet, managedFontStylesheetPath, managedFontsForPage, managedFontText } from "./managed-public-fonts.js";
import type { EditorReleaseWarning } from "../src/editor-types.js";
import { DocumentValidationError } from "../src/validation-utils.js";
import type { ManagedD1 } from "./managed-sites.js";

function prefixedNodes(nodes: readonly PageNode[], prefix: string): PageNode[] {
  return nodes.map((node): PageNode => {
    if (node.type !== "element") return node;
    const attrs = node.attrs && { ...node.attrs };
    if (attrs) {
      for (const name of ["href", "src", "srcSet", "poster"] as const) {
        const value = attrs[name];
        if (typeof value === "string" && value.startsWith("/") && !value.startsWith("//")) attrs[name] = `${prefix}${value}`;
      }
    }
    return { ...node, ...(attrs ? { attrs } : {}), children: prefixedNodes(node.children, prefix) };
  });
}
function prefixedDocument(document: PageDocument, prefix: string, siteStyles?: SiteStyles): PageDocument {
  const meta = document.meta && structuredClone(document.meta);
  const copy = { ...document, ...(meta ? { meta } : {}), body: prefixedNodes(document.body, prefix) };
  if (copy.meta?.favicon?.startsWith("/") && !copy.meta.favicon.startsWith("//")) copy.meta.favicon = `${prefix}${copy.meta.favicon}`;
  if (copy.meta?.ogImage && "src" in copy.meta.ogImage && copy.meta.ogImage.src.startsWith("/") && !copy.meta.ogImage.src.startsWith("//")) {
    copy.meta.ogImage.src = `${prefix}${copy.meta.ogImage.src}`;
  }
  // frame がある場合は、直前までに検証済みのページと枠を composeSiteFrame が結合した文書。
  // overlay の runtime 属性を含む生成済みの枠を document API へ再投入しない。
  return siteStyles?.frame?.[document.locale] ? copy : parsePageDocument(copy, managedBlockContracts, siteStyles ? { siteStyles } : {});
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
type ManagedBreadcrumbPage = Pick<ManagedPageAlternate, "locale" | "path" | "noindex" | "title">;
export type ManagedBreadcrumbPages = ReadonlyMap<string, ManagedBreadcrumbPage>;
const breadcrumbPageKey = (locale: string, path: string) => `${locale}\u0000${path}`;

/** ホーム、同じ言語で公開中の親ページ、このページの順に並べる。 */
export function managedBreadcrumb(input: { readonly locale: string; readonly path: string; readonly origin: string; readonly prefix: string; readonly siteName: string;
  readonly ownName: string; readonly pages: ManagedBreadcrumbPages; readonly keepNoindex: boolean;
}): Record<string, unknown> | null {
  const { locale, path, origin, prefix } = input;
  const language = locale.split("-")[0]!.toLowerCase();
  if (localizedPathIdentity(locale, path) === "/") return null;
  const pageAt = (value: string) => input.pages.get(breadcrumbPageKey(locale, value));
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
    itemListElement: items.map(({ name, path: itemPath }, index) => ({ "@type": "ListItem", position: index + 1, name, item: `${origin}${prefix}${itemPath}` })) };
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
    ...(seo.organization ? { parentOrganization: { "@id": `${origin}/#organization` } } : {}) };
}
function postalAddress(business: ManagedLocalBusinessSeo): Record<string, unknown> {
  return { "@type": "PostalAddress", ...business.address };
}
function managedStructuredData(document: PageDocument, publicUrl: string, origin: string, prefix: string, fallbackSiteName: string, seo = emptyManagedPublicPolicy().seo,
  detail?: ManagedCmsDetailHead, breadcrumb?: Record<string, unknown> | null, home = false): string {
  const siteName = seo.siteName ?? fallbackSiteName;
  const description = document.meta?.description ?? seo.description;
  const graph: Record<string, unknown>[] = [
    { "@type": "WebSite", "@id": `${origin}/#website`, url: `${origin}/`, name: siteName, inLanguage: document.locale, ...(seo.description ? { description: seo.description } : {}) },
    { "@type": "WebPage", "@id": `${publicUrl}#webpage`, url: publicUrl, name: document.title,
      inLanguage: document.locale, isPartOf: { "@id": `${origin}/#website` }, ...(description ? { description } : {}) }
  ];
  if (seo.organization) graph.push({ "@type": "Organization", "@id": `${origin}/#organization`, name: seo.organization.name,
    url: seo.organization.url, ...(seo.organization.logo ? { logo: seo.organization.logo } : {}), ...(seo.organization.sameAs.length ? { sameAs: seo.organization.sameAs } : {}) });
  if (breadcrumb) graph.push(breadcrumb);
  // 事業所はサイトに1件。全項目は各言語のトップだけに出し、事業所を扱うページは WebPage の about で同じ @id を参照する。
  const business = seo.localBusiness, businessId = `${origin}${prefix}/#localbusiness`;
  const structured = document.meta?.structuredData ?? [];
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
      const organization = seo.organization ? { "@id": `${origin}/#organization` } : undefined;
      const { article } = detail, author = article?.author ? { "@type": article.author.type, name: article.author.name } : organization;
      graph.push({ "@type": "Article", "@id": `${publicUrl}#${id}`, name: detail.title, headline: detail.title, url: publicUrl,
        ...(detail.image ? { image: detail.image } : {}), ...(detail.description ? { description: detail.description } : {}),
        ...(article?.datePublished ? { datePublished: article.datePublished } : {}), ...(article?.dateModified ? { dateModified: article.dateModified } : {}),
        ...(author ? { author } : {}), ...(organization ? { publisher: organization } : {}) });
      continue;
    }
    if (type) graph.push({ "@type": type, "@id": `${publicUrl}#${id}`, name: siteName, url: origin,
      ...(description ? { description } : {}) });
  }
  return `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": graph })
    .replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")}</script>`;
}

export type ManagedPageAlternate = { readonly pageId: string; readonly locale: string; readonly path: string; readonly noindex?: boolean; readonly title?: string };

async function managedPageHreflang(db: ManagedD1, siteId: string, locale: string, path: string, origin: string, prefix: string,
  hidden: boolean, store?: CmsStore, candidate?: PageDocument,
  candidatePages?: readonly ManagedPageAlternate[], replacedPages: readonly Pick<ManagedPageAlternate, "pageId" | "locale">[] = []): Promise<string> {
  if (hidden) return "";
  const replaced = new Set(replacedPages.map(({ pageId, locale: pageLocale }) => `${pageId}\u0000${pageLocale}`));
  const alternates: { locale: string; url: string }[] = [];
  const identity = localizedPathIdentity(locale, path);
  if (candidatePages !== undefined) {
    for (const page of candidatePages) {
      if (page.noindex || localizedPathIdentity(page.locale, page.path) !== identity) continue;
      alternates.push({ locale: page.locale.toLowerCase(), url: `${origin}${prefix}${page.path}` });
    }
  } else {
    const siteStyles = store ? await readManagedPublishedSiteStyles(store, siteId) : undefined;
    const result = await db.prepare(`SELECT mp.site_id, mp.page_id, mp.locale, version.revision, publication.published_path AS path,
        version.document_json, version.document_key, version.document_digest FROM managed_pages AS mp
      JOIN managed_page_publications AS publication ON publication.id = mp.published_publication_id
      JOIN managed_page_versions AS version ON version.site_id = mp.site_id AND version.page_id = mp.page_id
        AND version.locale = mp.locale AND version.revision = mp.published_revision
      WHERE mp.site_id = ?1 AND mp.visibility = 'public' AND mp.published_revision IS NOT NULL
      ORDER BY mp.locale`).bind(siteId).all<PageSourceRow & { locale: string; path: string }>();
    for (const row of result.results ?? []) {
      if (replaced.has(`${row.page_id}\u0000${row.locale}`)) continue;
      if (localizedPathIdentity(row.locale, row.path) !== identity) continue;
      try {
        const document = await readPageSource(store, row, siteStyles);
        if (!document.meta?.noindex) alternates.push({ locale: row.locale.toLowerCase(), url: `${origin}${prefix}${row.path}` });
      } catch { /* invalid historical documents are omitted from hreflang */ }
    }
  }
  if (candidate && !alternates.some(({ locale: alternateLocale, url }) => alternateLocale === candidate.locale.toLowerCase()
    && url === `${origin}${prefix}${path}`)) alternates.push({ locale: candidate.locale.toLowerCase(), url: `${origin}${prefix}${path}` });
  alternates.sort((first, second) => first.locale.localeCompare(second.locale));
  if (alternates.length < 2) return "";
  const tags = alternates.map(({ locale, url }) => `<link rel="alternate" hreflang="${escapeAttribute(locale)}" href="${escapeAttribute(url)}">`);
  const fallback = alternates.find(({ locale }) => locale === "ja") ?? alternates[0]!;
  tags.push(`<link rel="alternate" hreflang="x-default" href="${escapeAttribute(fallback.url)}">`);
  return tags.join("");
}

/** Shared by the immutable publication writer and the public fallback renderer. */
export async function renderManagedPage(input: {
  readonly db: ManagedD1;
  readonly store?: CmsStore | undefined;
  readonly document: PageDocument;
  readonly policy: ManagedPublicPolicy;
  readonly origin: string;
  readonly prefix: string;
  readonly path: string;
  readonly alternatePath: string;
  readonly publicPath: string;
  readonly siteName: string;
  readonly embeds: Awaited<ReturnType<typeof resolvePublishedEmbeds>>;
  readonly assets?: readonly CmsPublicAsset[];
  readonly siteStyles?: SiteStyles;
  readonly forceNoindex?: boolean;
  readonly includeCandidate?: boolean;
  readonly alternatePages?: readonly ManagedPageAlternate[];
  readonly breadcrumbPages?: ManagedBreadcrumbPages;
  readonly replacedPages?: readonly Pick<ManagedPageAlternate, "pageId" | "locale">[];
  /** CMS 詳細で項目が決まっているとき true。構造化データに項目の head を使う。 */
  readonly cmsDetailItem?: boolean;
  /** CMS 詳細の項目から選んだ、Article の日付と書き手。 */
  readonly cmsArticle?: CmsDetailArticle;
  /** CMS の本文を入れた要素の ID。本文の既定の組み方（段落の余白など）を当てる。 */
  readonly richTextNodeIds?: readonly string[];
  /** PUBLIC_IMAGE_RESIZING=cloudflare のときの Studio 画像 origin。無ければ srcset を作らない。 */
  readonly imageResizeOrigin?: string | undefined;
  /** 素材の URL ごとの寸法。寸法の無い URL の画像に使う。 */
  readonly imageDimensions?: PublicImageDimensions;
  /** このページで送れるフォーム（#731）。あれば runtime と Turnstile を読み、送信先と site key を head に置く。 */
  readonly forms?: readonly ManagedFormSchema[];
}) {
  const { db, store, document, policy, origin, prefix, path, alternatePath, publicPath, siteName, embeds, forceNoindex } = input;
  // 同じ Site のリンクと言語切替を、このページの言語の公開ページへ合わせてから接頭辞を付ける。
  const localized = input.alternatePages ? localizeSiteLinks(document, { path: alternatePath, origin, routes: input.alternatePages }) : document;
  const plan = planManagedPublicRender(prefixedDocument(localized, prefix, input.siteStyles), policy, origin, embeds, input.assets, input.imageResizeOrigin, input.imageDimensions);
  const rendered = plan.document;
  // Validate the document path before projecting canonical and OpenGraph URLs onto the shared prefix.
  const resolved = resolvePageMetadata({ document: rendered, domain: origin, path, visibility: "public", assets: plan.assets });
  const publicUrl = `${origin}${publicPath}`;
  const metadata = managedSiteMetadata(resolved, policy.seo, siteName, origin, prefix, publicUrl, forceNoindex);
  // 書体はサイト共通の版付き CSS にまとめ、使うページだけが <link> で読む（HTML の大きさに含めない）。
  const siteFonts = await managedFontStylesheet(input.siteStyles, policy.resourceOrigins);
  const pageFonts = siteFonts ? managedFontsForPage(rendered, input.siteStyles, siteFonts) : { sources: [], inlineCss: "", external: false };
  const fontSources = pageFonts.sources;
  const fontStylesheet = siteFonts?.digest && pageFonts.external ? { digest: siteFonts.digest, css: siteFonts.css } : null;
  const hasFrame = !!input.siteStyles?.frame?.[rendered.locale] && !rendered.meta?.withoutSiteFrame;
  const [serverRenderer, frameRenderer, alternates, runtime] = await Promise.all([
    import("../src/server.js"),
    input.siteStyles?.frame?.[rendered.locale] ? import("./managed-page-renderer.js") : Promise.resolve(undefined),
    managedPageHreflang(db, document.siteId, document.locale, alternatePath, origin, prefix,
      metadata.robots === "noindex, nofollow", store, input.includeCandidate ? document : undefined,
      input.alternatePages, input.replacedPages),
    plan.head(policy.seo.ga4MeasurementId, fontSources, fontStylesheet ? ["'self'"] : undefined, !!input.forms?.length)
  ]);
  const breadcrumb = input.breadcrumbPages ? managedBreadcrumb({ locale: rendered.locale, path: alternatePath, origin, prefix,
    siteName: policy.seo.siteName ?? siteName, pages: input.breadcrumbPages, keepNoindex: policy.seo.robotsPolicy === "noindex",
    ownName: input.cmsDetailItem ? rendered.title : input.breadcrumbPages.get(breadcrumbPageKey(rendered.locale, alternatePath))?.title ?? rendered.title }) : null;
  const detail = input.cmsDetailItem ? { title: metadata.title,
    ...(metadata.description ? { description: metadata.description } : {}),
    ...(metadata.openGraph.image ? { image: metadata.openGraph.image.url } : {}), ...(input.cmsArticle ? { article: input.cmsArticle } : {}) } : undefined;
  const frameOverlays = input.siteStyles?.frame?.[rendered.locale]?.overlays ?? [];
  const head = renderPageHead(metadata) + alternates + managedVerificationTags(policy.seo)
    + managedStructuredData(rendered, publicUrl, origin, prefix, siteName, policy.seo, detail, breadcrumb, localizedPathIdentity(rendered.locale, alternatePath) === "/");
  const renderOptions = { blankEmbeds: createBlankEmbedRegistry({ parentOrigin: origin, entries: [], frameOrigins: policy.frameOrigins }), assets: plan.assets,
    imageHints: plan.imageHints,
    ...(input.siteStyles ? { siteStyles: input.siteStyles } : {}) };
  const body = frameRenderer
    // Pages and frame were validated before composition. Keep the trusted renderer behind a dynamic import so
    // Worker routes that do not render pages do not eagerly load react-dom/server into the Worker bundle.
    ? frameRenderer.renderManagedPageFrameToHtml({ document: rendered, blocks: managedPublicBlocks, ...renderOptions, siteStyles: input.siteStyles! })
    : serverRenderer.renderPageToHtml(rendered, managedPublicBlocks, renderOptions);
  const frameOverlayStyle = frameOverlays.length ? `<style>${presentationOverlayCss("[data-nw-frame]")}</style>` : "";
  // 編集画面のキャンバスと同じく body の余白は 0。枠のあるページは移行元と同じ reset で描く。
  const scope = `[data-nw-scope="${pageScope(rendered)}"]`;
  const publicCss = "body{margin:0}" + (hasFrame ? presentationResetCss(scope) : presentationDisclosureCss(scope))
    + presentationRichTextCss(scope, input.richTextNodeIds ?? []);
  // 外部の書体 CSS は本文の後で読み、最初の描画を止めない（swap の書体は届いた後に差し替わる）。
  // font-display:block の定義（アイコン）だけは head に書き、代替書体で合字の名前などが見えないようにする。
  // 版の無い /_niho/fonts.css へ切り替えるのは、それを返す公開 Worker を配備した後（切り戻した Worker でも配信できるように）。
  const fontLink = fontStylesheet ? `<link rel="stylesheet" href="${escapeAttribute(`${prefix}${managedFontStylesheetPath(fontStylesheet.digest)}`)}">` : "";
  const publicStyle = `<style>${pageFonts.inlineCss}${publicCss}</style>`;
  // フォームの runtime の設定。実行しない JSON なので CSP の script-src の対象外。`<` は escape して script を閉じさせない。
  const formsConfig = input.forms?.length && publicFormsSiteKey ? `<script type="application/json" id="nw-forms-config">${JSON.stringify({
    siteKey: publicFormsSiteKey, submitPath: `${prefix}/_niho/forms/submit`, forms: input.forms.map(({ id }) => id) }).replace(/</gu, "\\u003c")}</script>` : "";
  const html = `<!doctype html><html lang="${escapeAttribute(rendered.locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${PUBLIC_SYSTEM_FONT_STYLE}${publicStyle}${head}${frameOverlayStyle}${formsConfig}${runtime.scripts}</head><body>${body}${fontLink}</body></html>`;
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
  readonly public: boolean;
  readonly bindings?: CmsPageBindingsDocument | null;
  readonly cmsSnapshot?: CmsReleaseSnapshot | null;
  readonly previousPath?: string;
  readonly lastModified?: string;
  readonly readDocument: () => Promise<PageDocument>;
};

const CMS_DETAIL_SLUG = /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/u;

function detailItemPath(target: ManagedPagePublicationTarget, item: CmsReleaseSnapshot["items"][number]): string | null {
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
export function managedCmsDetailRoutes(targets: readonly ManagedPagePublicationTarget[]): ManagedCmsDetailRoutes {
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
 * 完了ページは同じ言語の公開中のページだけを、公開の接頭辞付きの path にする。
 */
function publishedForms(document: PageDocument, policy: ManagedPublicPolicy, pages: readonly ManagedPageAlternate[], prefix: string): ManagedFormSchema[] {
  const { forms, problems } = extractManagedForms(document, (form) => {
    const page = form.formCompletionPageId ? pages.find((candidate) => candidate.pageId === form.formCompletionPageId && candidate.locale === document.locale) : undefined;
    return page ? `${prefix}${page.path}` : null;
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
  "managed public policy unreadable": "サイトの公開設定（SEO・計測・埋め込み先・素材の配信元）を読めませんでした。サイト設定を開いて保存し直してから、再公開してください。"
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

/** Render fixed and CMS pages sequentially, then write one manifest. */
export async function prepareManagedPagePublicationBatch(input: {
  readonly store: CmsStore;
  readonly targets: readonly ManagedPagePublicationTarget[];
  readonly siteId?: string;
  readonly policyMode?: "current" | "published";
  readonly replacePages: readonly Pick<ManagedPageAlternate, "pageId" | "locale">[];
  readonly replaceAll?: boolean;
  readonly expectedVersion?: string;
  readonly activePages?: readonly Pick<ManagedPageAlternate, "pageId" | "locale">[];
  readonly siteStyles?: SiteStyles;
  readonly siteStylesVersion?: string;
  readonly publishSiteStyles?: boolean;
  readonly publicationId: string;
  readonly publicUrl: URL;
  readonly publicPrefix: string;
  readonly additionalRoutes?: (pages: ManagedBreadcrumbPages) => AsyncIterable<PublishedRouteInput>;
  readonly additionalPages?: readonly ManagedBreadcrumbPage[];
  readonly redirects?: readonly ManagedSiteRedirect[];
  /** この公開で使った言語ごとの CMS release。省略すると前回の公開の値を引き継ぐ。 */
  readonly cmsReleases?: Readonly<Record<string, string>>;
}) {
  const { store, targets, publicUrl, publicPrefix } = input;
  const siteId = input.siteId ?? targets[0]?.siteId;
  if (!siteId || targets.some((target) => target.siteId !== siteId)) throw new Error("managed publication target scope mismatch");
  const state = await store.db.prepare(`SELECT state.version, state.manifest_key, ms.public_policy_json,
      ms.public_policy_version, ms.public_domain_version, s.name AS site_name
    FROM managed_site_publication_state AS state JOIN managed_sites AS ms ON ms.site_id = state.site_id
    JOIN sites AS s ON s.id = ms.site_id WHERE state.site_id = ?1`)
    .bind(siteId).first<{ version: string; manifest_key: string | null; public_policy_json: string;
      public_policy_version: string; public_domain_version: string; site_name: string }>();
  if (!state) throw new Error("publication state unavailable");
  if (input.expectedVersion !== undefined && state.version !== input.expectedVersion) return null;
  const origin = publicUrl.origin;
  const siteName = state.site_name;
  const styleSnapshot = await readManagedSiteStyles(store, siteId);
  const manifest = await loadPublishedSiteManifest(store.bucket, siteId, state.manifest_key);
  const siteStylesVersion = input.siteStylesVersion ?? (manifest ? manifest.siteStylesVersion ?? "initial" : styleSnapshot.published.version);
  const siteStyles = input.siteStyles ?? (await siteStylesForPublication(store, siteId, styleSnapshot.published, siteStylesVersion)).styles;
  const policy = readManagedPublicPolicy(input.policyMode === "published" && manifest?.publicPolicy ? manifest.publicPolicy
    : JSON.parse(state.public_policy_json), origin);
  const policyVersion = input.policyMode === "published" ? manifest?.publicPolicyVersion ?? state.public_policy_version : state.public_policy_version;
  const domainVersion = input.policyMode === "published" ? manifest?.publicDomainVersion ?? state.public_domain_version : state.public_domain_version;
  const redirectRows = input.redirects === undefined ? await store.db.prepare(`SELECT locale, from_path AS fromPath, to_path AS toPath
    FROM managed_site_redirects WHERE site_id = ?1 ORDER BY from_path`).bind(siteId).all<ManagedSiteRedirect>() : null;
  if (redirectRows && !redirectRows.success) throw new Error("public redirect lookup failed");

  const replaced = new Set(input.replacePages.map(({ pageId, locale }) => `${pageId}\u0000${locale}`));
  const alternatePages: ManagedPageAlternate[] = (input.replaceAll ? [] : manifest?.routes ?? [])
    .filter((route) => !replaced.has(`${route.pageId}\u0000${route.locale}`));
  for (const target of targets) {
    const paths = publicationPaths(target);
    const previous = manifest?.routes.find((route) => route.pageId === target.pageId
      && route.locale === target.locale && route.sourceRevision === target.sourceRevision);
    const sourceNoindex = policy.seo.robotsPolicy === "noindex" ? true
      : !paths.length ? false
      : previous && manifest?.robotsPolicy !== "noindex" ? previous.noindex === true
      : await target.readDocument().then((document) => document.meta?.noindex === true).catch((error) => {
        throw new ManagedPagePublicationError(`${origin}${publicPrefix}${target.path}`, { cause: error });
      });
    alternatePages.push(...paths.map((path) => ({ pageId: target.pageId, locale: target.locale, path, noindex: sourceNoindex,
      ...(target.bindings?.detail ? {} : { title: target.title }) })));
  }

  const breadcrumbPages = new Map([...alternatePages, ...(input.additionalPages ?? [])]
    .map((page) => [breadcrumbPageKey(page.locale, page.path), page]));
  const redirects = input.redirects ?? redirectRows?.results ?? [];
  const knownPaths = [...alternatePages.map(({ path }) => path), ...(input.additionalPages ?? []).map(({ path }) => path),
    ...redirects.map(({ fromPath }) => fromPath)].map((path) => publicPrefix + path);
  const warnings: EditorReleaseWarning[] = [];
  function inspect(route: PublishedRouteInput) {
    if (warnings.length >= 100) return;
    const pageUrl = origin + publicPrefix + route.path;
    if (!route.description?.trim()) warnings.push({ code: "missing-description", message: "検索結果に出す説明文がありません: " + route.path });
    warnings.push(...inspectManagedHtmlSeo(route.html, { locale: route.locale, pageUrl, knownPaths }));
  }

  let activeUrl = origin + publicPrefix + "/";
  // 公開中の書体 CSS は、ページの HTML と manifest より先に1回だけ保存し、manifest に sha256 を残す（/_niho/fonts.css が返す）。
  const siteFontStylesheet = await managedFontStylesheet(siteStyles, policy.resourceOrigins);
  if (siteFontStylesheet?.digest) await putPublishedFontStylesheet(store.bucket, siteId, { digest: siteFontStylesheet.digest, css: siteFontStylesheet.css });
  const resolveAssets = store.migratedPublicAssetResolver(siteId);
  const imageDimensions = await resolveAssets.dimensions();
  // CMS 詳細の更新日時は、表す項目の版が変わったときだけ変える。前回の公開の release は1回だけ読む。
  const previousReleases = new Map<string, Promise<CmsReleaseSnapshot | null>>();
  const previousRelease = (releaseId: string) => {
    let loaded = previousReleases.get(releaseId);
    if (!loaded) { loaded = store.snapshot(siteId, releaseId).catch(() => null); previousReleases.set(releaseId, loaded); }
    return loaded;
  };
  async function sameDetailItem(detail: NonNullable<CmsPageBindingsDocument["detail"]>, snapshot: CmsReleaseSnapshot, previousReleaseId: string, slug: string) {
    const current = snapshot.items.find((item) => matchesCmsPageDetailItem(detail, item) && item.values[detail.slugFieldId] === slug);
    if (!current) return false;
    const previous = (await previousRelease(previousReleaseId))?.items
      .find((item) => item.collectionId === current.collectionId && item.itemId === current.itemId);
    return previous?.revision === current.revision;
  }
  async function* routes(): AsyncGenerator<PublishedRouteInput> {
    for (const target of targets) {
      let document: PageDocument;
      try { document = await target.readDocument(); }
      catch (error) { throw new ManagedPagePublicationError(`${origin}${publicPrefix}${target.path}`, { cause: error }); }
      if (!target.public) continue;
      const bindings = target.bindings ?? null;
      const snapshot = target.cmsSnapshot;
      if (bindings && !snapshot) throw new ManagedPagePublicationError(`${origin}${publicPrefix}${target.path}`);
      for (const path of publicationPaths(target)) {
        activeUrl = `${origin}${publicPrefix}${path}`;
        try {
          const projected = bindings && snapshot
            ? resolveCmsPageBindings(document, bindings, { schema: snapshot.schema, items: snapshot.items }, {
              blocks: managedBlockContracts, page: { siteStyles },
              richText: cmsRichTextProjection({ released: true }), richTextText: cmsRichTextText({ released: true }),
              ...(bindings.detail ? { detail: { slug: path.slice(target.path.length + 1) } } : {})
            })
            : document;
          if (!projected) continue;
          const cmsArticle = bindings?.detail && snapshot
            ? cmsDetailArticle(bindings, { schema: snapshot.schema, items: snapshot.items }, { slug: path.slice(target.path.length + 1) }) : undefined;
          // 共通の枠は CMS の結び付けを解決した後の本文を包む。以降の素材・CSP・SEO 検査は枠も含めて走る。
          const framed = composeSiteFrame(projected, siteStyles.frame);
          const publicPath = `${publicPrefix}${path}`;
          const embeds = await resolvePublishedEmbeds(store.db, framed, {
            siteId: projected.siteId, pageId: projected.pageId, locale: projected.locale, parentOrigin: origin, publicPath
          }, policy);
          // URL で置いたこの Site の Studio 素材（本文の画像など）も、素材の参照と同じく公開を許す。
          const assets = new Map((await resolveAssets([...uniqueAssetReferences(framed),
            ...studioAssetReferencesInUrls(documentResourceUrls(framed.body), store.publicOrigin)]))
            .map((asset) => [assetKey(asset.reference), asset] as const));
          for (const asset of snapshot?.assetManifest ?? []) assets.set(assetKey(asset.reference), asset);
          const canonicalPath = /[A-Z]/u.test(path) ? path.toLowerCase() : path;
          const forms = publishedForms(framed, policy, alternatePages, publicPrefix);
          const rendered = await renderManagedPage({ db: store.db, store, document: framed, policy, origin, prefix: publicPrefix,
            path: canonicalPath, alternatePath: path, publicPath, siteName, embeds, assets: [...assets.values()], imageResizeOrigin: store.imageResizeOrigin, imageDimensions,
            siteStyles, alternatePages, breadcrumbPages, replacedPages: input.replacePages,
            ...(bindings?.detail ? { cmsDetailItem: true, richTextNodeIds: cmsRichTextContainerIds(bindings) } : {}),
            ...(cmsArticle ? { cmsArticle } : {}), ...(forms.length ? { forms } : {}) });
          const previousPath = target.previousPath === undefined ? path : target.previousPath + path.slice(target.path.length);
          const previousRoute = manifest?.routes.find((route) => route.pageId === target.pageId && route.locale === target.locale
            && route.path === previousPath && route.sourceRevision === target.sourceRevision);
          let lastModified = !previousRoute || previousRoute.cmsReleaseId === snapshot?.releaseId
            ? previousRoute?.lastModified ?? target.lastModified : undefined;
          // 別の項目の公開で release が変わっても、この詳細の項目の版が同じなら、更新日時は前回のまま（sitemap の lastmod を揃って変えない）。
          if (!lastModified && previousRoute?.lastModified && previousRoute.cmsReleaseId && bindings?.detail && snapshot
            && await sameDetailItem(bindings.detail, snapshot, previousRoute.cmsReleaseId, path.slice(target.path.length + 1))) lastModified = previousRoute.lastModified;
          const route: PublishedRouteInput = { pageId: target.pageId, locale: target.locale, path, sourceRevision: target.sourceRevision,
            html: rendered.html, contentSecurityPolicy: rendered.contentSecurityPolicy,
            embeds: embeds.map(({ refId, src }) => ({ refId, src: src.href })), title: rendered.document.title,
            description: rendered.metadata.description ?? "",
            noindex: rendered.metadata.robots === "noindex, nofollow",
            ...(lastModified ? { lastModified } : {}), ...(bindings && snapshot ? { caseSensitive: true, sourcePath: target.path, cmsReleaseId: snapshot.releaseId } : {}),
            ...(bindings?.detail && snapshot ? { collection: snapshot.schema.collections.find(({ id }) => id === bindings.detail!.collectionId)?.label ?? bindings.detail.collectionId } : {}),
            ...(rendered.fontText ? { fontText: rendered.fontText } : {}), ...(forms.length ? { forms } : {}) };
          inspect(route);
          yield route;
        } catch (error) { throw new ManagedPagePublicationError(activeUrl, { cause: error }); }
      }
    }
    for await (const route of input.additionalRoutes?.(breadcrumbPages) ?? []) {
      activeUrl = origin + publicPrefix + route.path;
      inspect(route);
      yield route;
    }
  }
  let prepared: Awaited<ReturnType<typeof preparePublishedSiteBatch>>;
  try {
    prepared = await preparePublishedSiteBatch({ bucket: store.bucket, siteId, publicationId: input.publicationId,
      expectedVersion: state.version, currentManifestKey: state.manifest_key, replacePages: input.replacePages,
      ...(input.replaceAll ? { replaceAll: true } : {}),
      publicPolicyVersion: policyVersion, publicDomainVersion: domainVersion, publicPolicy: policy,
      siteStylesVersion, ...(input.cmsReleases ? { cmsReleases: input.cmsReleases } : {}),
      ...(input.activePages ? { activePages: input.activePages } : {}), routes: routes(), redirects,
      siteName: policy.seo.siteName ?? siteName, siteDescription: policy.seo.description ?? "",
      robotsPolicy: policy.seo.robotsPolicy, publicBaseUrl: `${origin}${publicPrefix}`, fontStylesheet: siteFontStylesheet?.digest ?? null });
  } catch (error) {
    if (error instanceof ManagedPagePublicationError) throw error;
    throw new ManagedPagePublicationError(activeUrl, { cause: error });
  }
  return { ...prepared, policyVersion, domainVersion, expectedPolicyVersion: state.public_policy_version,
    expectedDomainVersion: state.public_domain_version,
    expectedSiteStyleDraftVersion: styleSnapshot.draft.version,
    expectedSiteStylePublishedVersion: styleSnapshot.published.version,
    siteStylesVersion, publishSiteStyles: input.publishSiteStyles === true,
    warnings: warnings.slice(0, 100) };
}
