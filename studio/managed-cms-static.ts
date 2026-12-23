import { assetKey } from "../src/assets.js";
import { collectionDisplayText, galleryEntries, isCollectionDisplayValueField, type CollectionImageValue } from "../src/collection-model.js";
import type { CmsPublicAsset, CmsReleaseSnapshot } from "../src/cms-v2.js";
import { managedOrganizationJsonLd, managedVerificationTags } from "../src/managed-seo-settings.js";
import { openGraphLocale } from "../src/pages.js";
import { CMS_TABLE_OF_CONTENTS_ITEM_CSS } from "../src/presentation.js";
import { escapeHtml } from "./managed-cms-model.js";
import { cmsRichTextNodes, cmsRichTextPlainText, decodeCmsReleaseRichText, renderCmsRichTextHtml } from "./managed-cms-rich-text.js";
import { emptyManagedPublicPolicy, type ManagedPublicPolicy } from "./managed-embed-contract.js";
import { managedPublicHead, publicResourceSource } from "./managed-public-policy.js";
import { ManagedPagePublicationError, managedBreadcrumb, managedCmsCollectionKey, managedCmsItemRouteKey,
  type ManagedCmsDetailRoutes } from "./managed-page-publication.js";
import { PublicationInputs, latestCmsContentModifiedAt, type CmsRouteKind, type RouteReader } from "./managed-publication-inputs.js";
import { managedPreviewHref, managedPreviewResource, type ManagedPreviewUrlRewrite } from "./managed-preview-urls.js";
import type { PublicationAssetSources } from "./managed-cms-store.js";
import type { ManagedSiteRedirect } from "../src/managed-site-redirects.js";
import type { PublishedRouteInput } from "./managed-publication.js";
import { sha256Text, type PublishedRoute } from "./published-site-manifest.js";

export function cmsCollectionPath(prefix: string | null): string | null {
  return prefix === null ? null : prefix.slice(0, -1);
}

export function previewCmsContent(schema: CmsReleaseSnapshot["schema"], item: CmsReleaseSnapshot["items"][number]) {
  const collection = schema.collections.find(({ id }) => id === item.collectionId)!;
  const title = String(item.values[collection.titleField] ?? "");
  const fields = collection.fields.filter(({ fieldId, type }) => fieldId !== collection.titleField && fieldId !== collection.slugField && fieldId !== collection.pathField
    && ["text", "longText", "richText", "datetime"].includes(type));
  return { title, fields: fields.map((field) => ({ label: field.label, text: String(item.values[field.fieldId] ?? "") })) };
}

type CmsStaticRoute = { readonly pageId: string; readonly locale: string; readonly path: string; readonly title?: string;
  readonly kind: CmsRouteKind; readonly collectionId?: string; readonly itemId?: string };
/** 公開する CMS の汎用 route。`snapshot` は、その route の言語の release。 */
export type CmsStaticRouteCandidate = CmsStaticRoute & { readonly snapshot: CmsReleaseSnapshot; readonly lastModified?: string };

function routePath(snapshot: CmsReleaseSnapshot, kind: CmsRouteKind, collectionId?: string, itemId?: string): string | null {
  if (kind === "root") return snapshot.sourceLocale && snapshot.sourceLocale !== snapshot.locale ? `/${snapshot.locale}/cms` : "/cms";
  if (kind === "list") {
    const collection = snapshot.schema.collections.find(({ id }) => id === collectionId);
    return collection ? cmsCollectionPath(collection.pathPrefix) : null;
  }
  return snapshot.items.find((item) => item.collectionId === collectionId && item.itemId === itemId)?.path ?? null;
}

function publicImage(image: CollectionImageValue | null, asset: (key: string) => CmsPublicAsset | undefined, include: (url: string) => boolean): string {
  const resolved = image === null || typeof image === "string" ? undefined : asset(assetKey(image));
  if (!resolved || !include(resolved.url)) return "";
  const width = resolved.width === null ? "" : ` width="${resolved.width}"`;
  const height = resolved.height === null ? "" : ` height="${resolved.height}"`;
  return `<img src="${escapeHtml(resolved.url)}" alt="${escapeHtml(resolved.altText)}"${width}${height}>`;
}

function releaseRichText(value: string) {
  let counter = 0;
  return cmsRichTextNodes(decodeCmsReleaseRichText(value), () => `cms-text-${++counter}`);
}

function jsonLd(value: unknown): string {
  return `<script type="application/ld+json">${JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")}</script>`;
}

type CmsMetadataSource = { readonly schema: () => CmsReleaseSnapshot["schema"]; readonly item: (collectionId: string, itemId: string) => CmsReleaseSnapshot["items"][number] | undefined };

function cmsMetadata(source: CmsMetadataSource, kind: CmsRouteKind, collectionId?: string, itemId?: string): { title: string; description: string } {
  if (kind === "root") return { title: "CMS", description: "" };
  const schema = source.schema();
  const collection = schema.collections.find(({ id }) => id === collectionId);
  if (!collection) return { title: "CMS", description: "" };
  if (kind === "list") return { title: collection.label, description: "" };
  const item = source.item(collectionId!, itemId!);
  if (!item) return { title: collection.label, description: "" };
  // 公開 release の本文はエスケープした HTML です。説明文には文字だけを使います。
  const rich = new Set(collection.fields.filter(({ type }) => type === "richText").map(({ fieldId }) => fieldId));
  const presentation = previewCmsContent(schema, { ...item, values: Object.fromEntries(Object.entries(item.values).map(([fieldId, value]) =>
    [fieldId, rich.has(fieldId) && typeof value === "string" ? cmsRichTextPlainText(releaseRichText(value)) : value])) });
  const text = presentation.fields.map(({ text: value }) => value).filter(Boolean).join(" ");
  return { title: presentation.title, description: text.replace(/\s+/gu, " ").trim().slice(0, 500) };
}

async function cmsPageId(snapshot: CmsReleaseSnapshot, kind: CmsRouteKind, collectionId?: string, itemId?: string) {
  const digest = await sha256Text(`${snapshot.locale}\u0000${kind}\u0000${collectionId ?? ""}\u0000${itemId ?? ""}`);
  return `cms_${digest.slice(0, 40)}`;
}

async function routeCandidates(snapshot: CmsReleaseSnapshot): Promise<CmsStaticRoute[]> {
  const candidates: CmsStaticRoute[] = [];
  const source: CmsMetadataSource = { schema: () => snapshot.schema,
    item: (collectionId, itemId) => snapshot.items.find((item) => item.itemId === itemId && item.collectionId === collectionId) };
  const add = async (kind: CmsRouteKind, collectionId?: string, itemId?: string) => {
    const path = routePath(snapshot, kind, collectionId, itemId);
    if (!path) return;
    const pageId = await cmsPageId(snapshot, kind, collectionId, itemId);
    candidates.push({ pageId, locale: snapshot.locale, path, title: cmsMetadata(source, kind, collectionId, itemId).title,
      kind, ...(collectionId ? { collectionId } : {}), ...(itemId ? { itemId } : {}) });
  };
  await add("root");
  for (const collection of snapshot.schema.collections) await add("list", collection.id);
  for (const item of snapshot.items) if (item.path) await add("item", item.collectionId, item.itemId);
  return candidates;
}

/** CMS の汎用 route を1つ描く。release・目録・設定は `reader` から引き、引いたものを route の入力として記録する。 */
async function renderCmsRoute(candidate: CmsStaticRoute, reader: RouteReader, rewriteInternalLinks = false,
  previewUrls?: ManagedPreviewUrlRewrite) {
  const { origin, prefix, siteName, policy } = reader.sources;
  const { path, kind } = candidate;
  const locale = reader.snapshot!.locale;
  const metadataSource: CmsMetadataSource = { schema: () => reader.cmsSchema(), item: (collectionId, itemId) => reader.cmsItem(collectionId, itemId) };
  const { title, description: itemDescription } = cmsMetadata(metadataSource, kind, candidate.collectionId, candidate.itemId);
  const entry = kind === "item" ? reader.cmsItem(candidate.collectionId!, candidate.itemId!) : undefined;
  const collection = kind === "root" ? undefined : reader.cmsSchema().collections.find(({ id }) => id === candidate.collectionId);
  const publicUrl = `${origin}${prefix}${path}`;
  const imageSources = new Set<string>();
  // release の公開素材の一覧と、本文に URL で置いたこの Site の Studio 素材は、URL の完全一致で許す。
  // この Site の素材から選んだサイトのファビコンと共有画像も許す。
  const seoImages = new Set([policy.seo.favicon, policy.seo.defaultOgImage].flatMap((url) => url ? [new URL(url, origin).href] : []));
  const approvedAssetUrls = { has: (url: string) => reader.cmsAssetUrl(url).length > 0 || reader.cmsTextAsset(url)
    || seoImages.has(url) && reader.seoImageAsset(url) !== undefined };
  const include = (url: string) => {
    const source = publicResourceSource(url, origin, policy.resourceOrigins, approvedAssetUrls);
    if (source) imageSources.add(source);
    return source !== undefined;
  };
  let body: string;
  let description = itemDescription;
  if (entry && collection) {
    const asset = (key: string) => reader.cmsAsset(key);
    body = collection.fields.filter(({ fieldId }) => fieldId !== collection.titleField && fieldId !== collection.slugField && fieldId !== collection.pathField)
      .map((field) => {
        const { fieldId, type } = field;
        const value = entry.values[fieldId];
        if (isCollectionDisplayValueField(field)) {
          const text = collectionDisplayText(field, value, locale);
          return text ? `<p>${type === "number" ? `${escapeHtml(field.label)}: ` : ""}${escapeHtml(text)}</p>` : "";
        }
        if (type === "image" && value && typeof value === "object" && "provider" in value) return publicImage(value, asset, include);
        if (type === "gallery") return galleryEntries(value).map(({ image, caption }) => {
          const rendered = publicImage(image, asset, include);
          return rendered ? `<figure>${rendered}${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""}</figure>` : "";
        }).join("");
        if (typeof value !== "string" || !["text", "longText", "richText", "datetime"].includes(type)) return "";
        if (type === "richText") return `<div>${renderCmsRichTextHtml(releaseRichText(value), include, rewriteInternalLinks ? prefix : undefined,
          previewUrls ? { href: (url) => managedPreviewHref(url, previewUrls), resource: (url) => managedPreviewResource(url, previewUrls) } : undefined)}</div>`;
        return `<p>${escapeHtml(value).replaceAll("\n", "<br>")}</p>`;
      }).join("");
  } else {
    const links = kind === "list" && collection
      ? reader.cmsCollection(collection.id).filter((item) => item.path).map((item) => ({ path: item.path!, title: String(item.values[collection.titleField] ?? "") }))
      : reader.cmsSchema().collections.flatMap((item) => {
        const collectionRoute = reader.cmsRoute(locale, "list", item.id);
        return collectionRoute ? [{ path: collectionRoute, title: item.label }] : [];
      });
    body = `<ul>${links.map((link) => `<li><a href="${escapeHtml(prefix + link.path)}">${escapeHtml(link.title)}</a></li>`).join("")}</ul>`;
  }
  const seo = policy.seo, effectiveSiteName = seo.siteName ?? siteName;
  const faviconSource = seo.favicon && previewUrls ? managedPreviewResource(seo.favicon, previewUrls) : seo.favicon;
  const faviconCandidate = faviconSource && (/^https:\/\//iu.test(faviconSource) ? faviconSource : `${prefix}${faviconSource}`);
  const favicon = faviconCandidate && include(faviconCandidate) ? (/^https:\/\//iu.test(faviconCandidate) ? faviconCandidate : `${origin}${faviconCandidate}`) : undefined;
  description ||= seo.description ?? "";
  const noindex = seo.robotsPolicy === "noindex";
  const ogImageSource = seo.defaultOgImage && previewUrls ? managedPreviewResource(seo.defaultOgImage, previewUrls) : seo.defaultOgImage;
  const ogImageCandidate = ogImageSource && (/^https:\/\//iu.test(ogImageSource)
    ? ogImageSource : `${prefix}${ogImageSource}`);
  const ogImage = ogImageCandidate && (include(ogImageCandidate) ? ogImageCandidate : undefined);
  const head = await managedPublicHead({ measurementId: policy.seo.ga4MeasurementId, imageSources, inlineStyles: true });
  const metadata = [
    `<meta name="robots" content="${noindex ? "noindex, nofollow" : "index, follow"}">`,
    ...(description ? [`<meta name="description" content="${escapeHtml(description)}">`, `<meta property="og:description" content="${escapeHtml(description)}">`] : []),
    `<meta property="og:type" content="${kind === "item" ? "article" : "website"}">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`, `<meta property="og:locale" content="${escapeHtml(openGraphLocale(locale))}">`,
    `<meta property="og:site_name" content="${escapeHtml(effectiveSiteName)}">`, `<meta property="og:url" content="${escapeHtml(publicUrl)}">`,
    ...(ogImage ? [`<meta property="og:image" content="${escapeHtml(/^https:\/\//iu.test(ogImage) ? ogImage : `${origin}${ogImage}`)}">`, `<meta property="og:image:alt" content="${escapeHtml(effectiveSiteName)}">`] : []),
    ...(!noindex ? [`<link rel="canonical" href="${escapeHtml(publicUrl)}">`] : []),
    ...(favicon ? [`<link rel="icon" href="${escapeHtml(favicon)}">`, `<link rel="apple-touch-icon" href="${escapeHtml(favicon)}">`] : [])
  ].join("") + managedVerificationTags(seo);
  const alternatives: { locale: string; url: string }[] = [];
  for (const other of reader.cmsLocales()) {
    const otherPath = reader.cmsRoute(other.locale, kind, candidate.collectionId, candidate.itemId);
    if (otherPath) alternatives.push({ locale: other.locale.toLowerCase(), url: `${origin}${prefix}${otherPath}` });
  }
  let links = "";
  if (!noindex && alternatives.length > 1) {
    const fallback = alternatives.find(({ locale: alternative }) => alternative === "ja") ?? alternatives[0]!;
    links = alternatives.map(({ locale: alternative, url }) => `<link rel="alternate" hreflang="${escapeHtml(alternative)}" href="${escapeHtml(url)}">`).join("")
      + `<link rel="alternate" hreflang="x-default" href="${escapeHtml(fallback.url)}">`;
  }
  const breadcrumb = managedBreadcrumb({ locale, path, origin, prefix, siteName: effectiveSiteName,
    ownName: title, pages: reader.breadcrumbs, keepNoindex: noindex, slashlessRoot: reader.sources.slashlessRoot ?? false });
  const structured = jsonLd({ "@context": "https://schema.org", "@graph": [
    { "@type": "WebSite", "@id": `${origin}/#website`, url: `${origin}/`, name: effectiveSiteName, ...(seo.description ? { description: seo.description } : {}) },
    ...(seo.organization ? [managedOrganizationJsonLd(seo.organization, origin)] : []),
    { "@type": kind === "item" ? "Article" : "CollectionPage", "@id": `${publicUrl}#page`, url: publicUrl, headline: title,
      inLanguage: locale, isPartOf: { "@id": `${origin}/#website` }, ...(description ? { description } : {}),
      // 記事の日付は、release の項目の時刻（初回公開・内容の変更）。時刻の無い項目は出さない。
      ...(entry?.firstPublishedAt ? { datePublished: entry.firstPublishedAt } : {}), ...(entry?.contentModifiedAt ? { dateModified: entry.contentModifiedAt } : {}) },
    ...(breadcrumb ? [breadcrumb] : [])
  ] });
  // 本文から生成した目次（本文の div 直下の nav>ul>li）の項目には、ページの公開と同じ既定を付ける。h3 の字下げ（style 属性）が勝つ。
  const tocStyle = body.includes("<nav><ul>") ? `<style>main>div>nav>ul>li{${CMS_TABLE_OF_CONTENTS_ITEM_CSS}}</style>` : "";
  return { html: `<!doctype html><html lang="${escapeHtml(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>${metadata}${links}${structured}${head.scripts}${tocStyle}</head><body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`,
    contentSecurityPolicy: head.csp, noindex, title, description: itemDescription || seo.description || "" };
}

export type ManagedCmsStaticRoutes = Awaited<ReturnType<typeof prepareManagedCmsStaticRoutes>>;

/**
 * 公開する CMS の汎用 route と、詳細テンプレートへの転送を決める。route は毎回、すべての言語の release から全部作る。
 * 描画は `render` が1つずつ行う（公開は、入力が前回と同じ route を描かない）。
 */
export async function prepareManagedCmsStaticRoutes(input: {
  readonly snapshots: readonly CmsReleaseSnapshot[];
  readonly previousRoutes: readonly PublishedRoute[];
  /** CMS の release を今回変えた言語。その言語の route の更新日時は、公開物が変わったときに今にする。 */
  readonly updatedLocales?: readonly string[];
  readonly origin: string;
  readonly prefix: string;
  readonly siteName: string;
  readonly policy?: ManagedPublicPolicy;
  /** 詳細テンプレートが表す項目はテンプレートの URL へ転送し、一覧を出さない。テンプレートの無い言語の、その collection の汎用の詳細も出さない。 */
  readonly detailRoutes?: ManagedCmsDetailRoutes;
  /** 特定の route だけを描く呼び出しでは、その route 以外の HTML を作らない。 */
  readonly includeRoute?: (route: Readonly<CmsStaticRoute>) => boolean;
  /** 共有ライブプレビューでは、サイト内リンクを専用 path 配下へ留める。 */
  readonly rewriteInternalLinks?: boolean;
  readonly previewUrls?: ManagedPreviewUrlRewrite;
  /** ページ本文と CMS 本文が参照する、この Site の Studio 素材。 */
  readonly assets?: PublicationAssetSources;
  readonly assetOrigin?: string | undefined;
  readonly imageResizeOrigin?: string | undefined;
}) {
  const policy = input.policy ?? emptyManagedPublicPolicy();
  const detail = input.detailRoutes;
  const candidates = await Promise.all(input.snapshots.map(async (snapshot) => ({ snapshot, routes: await routeCandidates(snapshot) })));
  const previousPaths = new Map(input.previousRoutes.map((route) => [route.path, route]));
  const detailPath = (locale: string, collectionId?: string, itemId?: string) => collectionId && itemId
    ? detail?.items.get(managedCmsItemRouteKey(locale, collectionId, itemId)) : undefined;
  const templatedIn = (locale: string, collectionId: string) => detail?.collections.has(managedCmsCollectionKey(locale, collectionId)) ?? false;
  const routeKey = (locale: string, kind: CmsRouteKind, collectionId = "", itemId = "") => [locale, kind, collectionId, itemId].join("\u0000");
  const candidateKeys = new Set(candidates.flatMap(({ routes }) => routes.map((route) => routeKey(route.locale, route.kind, route.collectionId, route.itemId))));
  const byLocale = new Map(input.snapshots.map((snapshot) => [snapshot.locale, snapshot]));
  /**
   * 項目の、その言語の詳細ページの公開 path。詳細テンプレートが表せばその URL、無ければ汎用の詳細の URL、どちらも無ければ null。
   * どこかの言語でテンプレートを使う collection は、テンプレートの無い（非公開の）言語では汎用の詳細を出さない（#776）。
   * 汎用 route と、ページの CMS の一覧（#780）の両方が、これだけで項目の詳細ページの有無を決める。
   */
  const itemDetailPath = (locale: string, collectionId: string, itemId: string): string | null => {
    const template = detailPath(locale, collectionId, itemId);
    if (template) return template;
    if (!templatedIn(locale, collectionId) && input.snapshots.some((other) => templatedIn(other.locale, collectionId))) return null;
    const snapshot = byLocale.get(locale);
    return snapshot && candidateKeys.has(routeKey(locale, "item", collectionId, itemId)) ? routePath(snapshot, "item", collectionId, itemId) : null;
  };
  // 汎用の詳細を残す項目。詳細ページがテンプレートではない項目（テンプレートのある言語では、その絞り込みに入らない項目）。
  const genericItem = (locale: string, collectionId: string, itemId: string) => !detailPath(locale, collectionId, itemId)
    && itemDetailPath(locale, collectionId, itemId) !== null;
  // 一覧は汎用の詳細へ案内する。その言語にテンプレートがあるか、案内する汎用の詳細が1件も無ければ出さない（空の一覧を index させない）。
  const genericItems = (snapshot: CmsReleaseSnapshot, collectionId?: string) => snapshot.items.some((item) =>
    (collectionId === undefined || item.collectionId === collectionId) && genericItem(snapshot.locale, item.collectionId, item.itemId));
  const listed = (snapshot: CmsReleaseSnapshot, collectionId: string) => !templatedIn(snapshot.locale, collectionId) && genericItems(snapshot, collectionId);
  // CMS の入口は、一覧を持てる collection をすべて詳細テンプレートに譲ったときは出さない。
  const served = (snapshot: CmsReleaseSnapshot, kind: CmsRouteKind, collectionId?: string, itemId?: string): boolean => {
    if (!candidateKeys.has(routeKey(snapshot.locale, kind, collectionId, itemId))) return false;
    if (kind === "item") return genericItem(snapshot.locale, collectionId!, itemId!);
    if (kind === "list") return listed(snapshot, collectionId ?? "");
    // CMS の入口も、案内する一覧（一覧を持たない collection だけなら汎用の詳細）が無い言語では出さない。
    const lists = snapshot.schema.collections.filter(({ pathPrefix }) => pathPrefix !== null);
    return lists.length ? lists.some(({ id }) => served(snapshot, "list", id)) : genericItems(snapshot);
  };
  /** 公開後の、CMS の汎用 route の公開 path。出さない route は null。 */
  const route = (locale: string, kind: CmsRouteKind, collectionId?: string, itemId?: string): string | null => {
    const snapshot = byLocale.get(locale);
    return snapshot && served(snapshot, kind, collectionId, itemId) ? routePath(snapshot, kind, collectionId, itemId) : null;
  };
  const all = candidates.flatMap(({ snapshot, routes }) => routes.map((candidate) => ({ snapshot, candidate })));
  const redirects: ManagedSiteRedirect[] = all.flatMap(({ candidate }) => {
    const toPath = candidate.kind === "item" ? detailPath(candidate.locale, candidate.collectionId, candidate.itemId) : undefined;
    return toPath ? [{ locale: candidate.locale, fromPath: candidate.path, toPath }] : [];
  });
  // 詳細は項目の内容が変わった時刻、一覧は並ぶ項目のその最大（#704）。時刻の無い項目（旧形式の release）は、これまでどおり前回の公開から決める。
  const contentModifiedAt = (snapshot: CmsReleaseSnapshot, { kind, collectionId, itemId }: CmsStaticRoute) => kind === "item"
    ? snapshot.items.find((item) => item.collectionId === collectionId && item.itemId === itemId)?.contentModifiedAt
    : kind === "list" ? latestCmsContentModifiedAt(snapshot.items.filter((item) => item.collectionId === collectionId && item.path)) : undefined;
  const routes: CmsStaticRouteCandidate[] = all.filter(({ snapshot, candidate }) =>
    served(snapshot, candidate.kind, candidate.collectionId, candidate.itemId) && (!input.includeRoute || input.includeRoute(candidate)))
    .map(({ snapshot, candidate }) => {
      const previous = previousPaths.get(candidate.path);
      const lastModified = contentModifiedAt(snapshot, candidate)
        ?? (!input.updatedLocales?.includes(snapshot.locale) && previous?.pageId === candidate.pageId ? previous.lastModified : undefined);
      return { ...candidate, snapshot, ...(lastModified ? { lastModified } : {}) };
    });
  const render = async (candidate: CmsStaticRouteCandidate, reader: RouteReader) => {
    try { return await renderCmsRoute(candidate, reader, input.rewriteInternalLinks, input.previewUrls); }
    catch (error) { throw new ManagedPagePublicationError(input.origin + input.prefix + candidate.path, { cause: error }); }
  };
  /** すべての route を描く（公開の外で、ページの目録を持たずに描くとき）。 */
  async function* renderRoutes(): AsyncGenerator<PublishedRouteInput> {
    const inputs = new PublicationInputs({ origin: input.origin, prefix: input.prefix, siteName: input.siteName, policy, snapshots: input.snapshots,
      ...(input.assets ? { assets: input.assets } : {}), assetOrigin: input.assetOrigin, imageResizeOrigin: input.imageResizeOrigin, cmsRoute: route });
    for (const candidate of routes) {
      const rendered = await render(candidate, inputs.reader(candidate.snapshot));
      yield { pageId: candidate.pageId, locale: candidate.locale, path: candidate.path, sourceRevision: 1, cmsReleaseId: candidate.snapshot.releaseId,
        ...rendered, ...(candidate.lastModified ? { lastModified: candidate.lastModified } : {}) };
    }
  }
  const pages = routes.map(({ locale, path, title }) => ({ locale, path, ...(title === undefined ? {} : { title }), noindex: policy.seo.robotsPolicy === "noindex" }));
  // 出さない route も含めた、作りうる汎用 route。取込の CMS 反映は、前回の公開のこれらを置き換える。
  const routeKeys = all.map(({ candidate: { pageId, locale } }) => ({ pageId, locale }));
  /** 汎用 route のパス。前回の公開で同じパスに作った転送は、今回の `redirects` で置き換える。 */
  const staticPaths = new Set(all.map(({ candidate }) => candidate.path));
  return { snapshots: input.snapshots, routes, render, route, itemDetailPath, renderRoutes, pages, routeKeys, redirects, staticPaths };
}
