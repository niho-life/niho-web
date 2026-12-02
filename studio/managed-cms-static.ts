import { assetKey } from "../src/assets.js";
import { galleryEntries, type CollectionImageValue } from "../src/collection-model.js";
import type { CmsPublicAsset, CmsReleaseSnapshot } from "../src/cms-v2.js";
import { managedVerificationTags } from "../src/managed-seo-settings.js";
import { openGraphLocale } from "../src/pages.js";
import { escapeHtml } from "./managed-cms-model.js";
import { cmsRichTextNodes, cmsRichTextPlainText, decodeCmsReleaseRichText, renderCmsRichTextHtml } from "./managed-cms-rich-text.js";
import { emptyManagedPublicPolicy, type ManagedPublicPolicy } from "./managed-embed-contract.js";
import { managedPublicHead, publicResourceSource } from "./managed-public-policy.js";
import { ManagedPagePublicationError, managedBreadcrumb, managedCmsCollectionKey, managedCmsItemRouteKey, type ManagedBreadcrumbPages,
  type ManagedCmsDetailRoutes } from "./managed-page-publication.js";
import type { ManagedSiteRedirect } from "../src/managed-site-redirects.js";
import { sha256Text, type PublishedRoute, type PublishedRouteInput } from "./managed-publication.js";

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

type RouteKind = "root" | "list" | "item";
type CmsStaticRoute = Omit<PublishedRouteInput, "html"> & { readonly kind: RouteKind; readonly collectionId?: string; readonly itemId?: string };
type ServedRoute = (snapshot: CmsReleaseSnapshot, kind: RouteKind, collectionId?: string, itemId?: string) => boolean;

function routePath(snapshot: CmsReleaseSnapshot, kind: RouteKind, collectionId?: string, itemId?: string): string | null {
  if (kind === "root") return snapshot.sourceLocale && snapshot.sourceLocale !== snapshot.locale ? `/${snapshot.locale}/cms` : "/cms";
  if (kind === "list") {
    const collection = snapshot.schema.collections.find(({ id }) => id === collectionId);
    return collection ? cmsCollectionPath(collection.pathPrefix) : null;
  }
  return snapshot.items.find((item) => item.collectionId === collectionId && item.itemId === itemId)?.path ?? null;
}

function publicImage(image: CollectionImageValue | null, assets: ReadonlyMap<string, CmsPublicAsset>, include: (url: string) => boolean): string {
  const asset = image === null || typeof image === "string" ? undefined : assets.get(assetKey(image));
  if (!asset || !include(asset.url)) return "";
  const width = asset.width === null ? "" : ` width="${asset.width}"`;
  const height = asset.height === null ? "" : ` height="${asset.height}"`;
  return `<img src="${escapeHtml(asset.url)}" alt="${escapeHtml(asset.altText)}"${width}${height}>`;
}

/** release の本文（richText）に置いた画像の src。 */
function richTextImageUrls(snapshot: CmsReleaseSnapshot): string[] {
  const rich = new Set(snapshot.schema.collections.flatMap(({ id, fields }) => fields.filter(({ type }) => type === "richText").map(({ fieldId }) => `${id}\u0000${fieldId}`)));
  const urls: string[] = [];
  const walk = (nodes: ReturnType<typeof releaseRichText>) => {
    for (const node of nodes) {
      if (node.type !== "element") continue;
      if (node.tag === "img" && typeof node.attrs?.src === "string") urls.push(node.attrs.src);
      walk(node.children);
    }
  };
  for (const item of snapshot.items) {
    for (const [fieldId, value] of Object.entries(item.values)) {
      if (typeof value === "string" && rich.has(`${item.collectionId}\u0000${fieldId}`)) walk(releaseRichText(value));
    }
  }
  return urls;
}

function releaseRichText(value: string) {
  let counter = 0;
  return cmsRichTextNodes(decodeCmsReleaseRichText(value), () => `cms-text-${++counter}`);
}

function jsonLd(value: unknown): string {
  return `<script type="application/ld+json">${JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")}</script>`;
}

function cmsMetadata(snapshot: CmsReleaseSnapshot, kind: RouteKind, collectionId?: string, itemId?: string): { title: string; description: string } {
  if (kind === "root") return { title: "CMS", description: "" };
  const collection = snapshot.schema.collections.find(({ id }) => id === collectionId);
  if (!collection) return { title: "CMS", description: "" };
  if (kind === "list") return { title: collection.label, description: "" };
  const item = snapshot.items.find((candidate) => candidate.collectionId === collectionId && candidate.itemId === itemId);
  if (!item) return { title: collection.label, description: "" };
  // 公開 release の本文はエスケープした HTML です。説明文には文字だけを使います。
  const rich = new Set(collection.fields.filter(({ type }) => type === "richText").map(({ fieldId }) => fieldId));
  const presentation = previewCmsContent(snapshot.schema, { ...item, values: Object.fromEntries(Object.entries(item.values).map(([fieldId, value]) =>
    [fieldId, rich.has(fieldId) && typeof value === "string" ? cmsRichTextPlainText(releaseRichText(value)) : value])) });
  const text = presentation.fields.map(({ text: value }) => value).filter(Boolean).join(" ");
  return { title: presentation.title, description: text.replace(/\s+/gu, " ").trim().slice(0, 500) };
}

async function cmsPageId(snapshot: CmsReleaseSnapshot, kind: RouteKind, collectionId?: string, itemId?: string) {
  const digest = await sha256Text(`${snapshot.locale}\u0000${kind}\u0000${collectionId ?? ""}\u0000${itemId ?? ""}`);
  return `cms_${digest.slice(0, 40)}`;
}

async function routeCandidates(snapshot: CmsReleaseSnapshot): Promise<CmsStaticRoute[]> {
  const candidates: CmsStaticRoute[] = [];
  const add = async (kind: RouteKind, collectionId?: string, itemId?: string) => {
    const path = routePath(snapshot, kind, collectionId, itemId);
    if (!path) return;
    const pageId = await cmsPageId(snapshot, kind, collectionId, itemId);
    const metadata = cmsMetadata(snapshot, kind, collectionId, itemId);
    candidates.push({ pageId, locale: snapshot.locale, path, sourceRevision: 1, title: metadata.title, description: metadata.description,
      kind, ...(collectionId ? { collectionId } : {}), ...(itemId ? { itemId } : {}) });
  };
  await add("root");
  for (const collection of snapshot.schema.collections) await add("list", collection.id);
  for (const item of snapshot.items) if (item.path) await add("item", item.collectionId, item.itemId);
  return candidates;
}

async function renderCmsRoute(snapshot: CmsReleaseSnapshot, candidate: CmsStaticRoute, input: {
  readonly origin: string;
  readonly prefix: string;
  readonly siteName: string;
  readonly policy: ManagedPublicPolicy;
  readonly alternates: readonly CmsReleaseSnapshot[];
  readonly breadcrumbPages: ManagedBreadcrumbPages;
  readonly served: ServedRoute;
  /** 本文に URL で置いた、この Site の Studio 素材。公開素材の一覧と同じく、URL の完全一致で許す。 */
  readonly richTextAssets: readonly CmsPublicAsset[];
  /** 共有ライブプレビューでは、サイト内リンクをこのプレビューの cookie path 配下へ留める。 */
  readonly rewriteInternalLinks?: boolean;
}) {
  const { origin, prefix, siteName, policy } = input;
  const { path, kind } = candidate;
  const entry = kind === "item" ? snapshot.items.find((item) => item.itemId === candidate.itemId
    && item.collectionId === candidate.collectionId) : undefined;
  const collection = kind === "root" ? undefined : snapshot.schema.collections.find(({ id }) => id === candidate.collectionId);
  const publicUrl = `${origin}${prefix}${path}`;
  const imageSources = new Set<string>();
  const approvedAssetUrls = new Set([...snapshot.assetManifest, ...input.richTextAssets].map(({ url }) => new URL(url, origin).href));
  const include = (url: string) => {
    const source = publicResourceSource(url, origin, policy.resourceOrigins, approvedAssetUrls);
    if (source) imageSources.add(source);
    return source !== undefined;
  };
  let body: string;
  let description = candidate.description;
  if (entry && collection) {
    const assets = new Map(snapshot.assetManifest.map((asset) => [assetKey(asset.reference), asset] as const));
    body = collection.fields.filter(({ fieldId }) => fieldId !== collection.titleField && fieldId !== collection.slugField && fieldId !== collection.pathField)
      .map(({ fieldId, type }) => {
        const value = entry.values[fieldId];
        if (type === "image" && value && typeof value === "object" && "provider" in value) return publicImage(value, assets, include);
        if (type === "gallery") return galleryEntries(value).map(({ image, caption }) => {
          const rendered = publicImage(image, assets, include);
          return rendered ? `<figure>${rendered}${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""}</figure>` : "";
        }).join("");
        if (typeof value !== "string" || !["text", "longText", "richText", "datetime"].includes(type)) return "";
        if (type === "richText") return `<div>${renderCmsRichTextHtml(releaseRichText(value), include, input.rewriteInternalLinks ? prefix : undefined)}</div>`;
        return `<p>${escapeHtml(value).replaceAll("\n", "<br>")}</p>`;
      }).join("");
  } else {
    const links = kind === "list" && collection
      ? snapshot.items.filter((item) => item.collectionId === collection.id && item.path).map((item) => ({ path: item.path!, title: String(item.values[collection.titleField] ?? "") }))
      : snapshot.schema.collections.flatMap((item) => {
        const collectionRoute = cmsCollectionPath(item.pathPrefix);
        return collectionRoute && input.served(snapshot, "list", item.id) ? [{ path: collectionRoute, title: item.label }] : [];
      });
    body = `<ul>${links.map((link) => `<li><a href="${escapeHtml(prefix + link.path)}">${escapeHtml(link.title)}</a></li>`).join("")}</ul>`;
  }
  const seo = policy.seo, effectiveSiteName = seo.siteName ?? siteName;
  const faviconCandidate = seo.favicon && (/^https:\/\//iu.test(seo.favicon) ? seo.favicon : `${prefix}${seo.favicon}`);
  const favicon = faviconCandidate && include(faviconCandidate) ? (/^https:\/\//iu.test(faviconCandidate) ? faviconCandidate : `${origin}${faviconCandidate}`) : undefined;
  const head = await managedPublicHead({ measurementId: policy.seo.ga4MeasurementId, imageSources, inlineStyles: true });
  description ||= seo.description ?? "";
  const noindex = seo.robotsPolicy === "noindex";
  const ogImageCandidate = seo.defaultOgImage && (/^https:\/\//iu.test(seo.defaultOgImage)
    ? seo.defaultOgImage : `${prefix}${seo.defaultOgImage}`);
  const ogImage = ogImageCandidate && (include(ogImageCandidate) ? ogImageCandidate : undefined);
  const metadata = [
    `<meta name="robots" content="${noindex ? "noindex, nofollow" : "index, follow"}">`,
    ...(description ? [`<meta name="description" content="${escapeHtml(description)}">`, `<meta property="og:description" content="${escapeHtml(description)}">`] : []),
    `<meta property="og:type" content="${kind === "item" ? "article" : "website"}">`,
    `<meta property="og:title" content="${escapeHtml(candidate.title ?? "CMS")}">`, `<meta property="og:locale" content="${escapeHtml(openGraphLocale(snapshot.locale))}">`,
    `<meta property="og:site_name" content="${escapeHtml(effectiveSiteName)}">`, `<meta property="og:url" content="${escapeHtml(publicUrl)}">`,
    ...(ogImage ? [`<meta property="og:image" content="${escapeHtml(/^https:\/\//iu.test(ogImage) ? ogImage : `${origin}${ogImage}`)}">`, `<meta property="og:image:alt" content="${escapeHtml(effectiveSiteName)}">`] : []),
    ...(!noindex ? [`<link rel="canonical" href="${escapeHtml(publicUrl)}">`] : []),
    ...(favicon ? [`<link rel="icon" href="${escapeHtml(favicon)}">`, `<link rel="apple-touch-icon" href="${escapeHtml(favicon)}">`] : [])
  ].join("") + managedVerificationTags(seo);
  const alternatives: { locale: string; url: string }[] = [];
  for (const other of input.alternates.slice(0, 3)) {
    const otherPath = routePath(other, kind, candidate.collectionId, candidate.itemId);
    if (otherPath && input.served(other, kind, candidate.collectionId, candidate.itemId)) alternatives.push({ locale: other.locale.toLowerCase(), url: `${origin}${prefix}${otherPath}` });
  }
  let links = "";
  if (!noindex && alternatives.length > 1) {
    const fallback = alternatives.find(({ locale }) => locale === "ja") ?? alternatives[0]!;
    links = alternatives.map(({ locale, url }) => `<link rel="alternate" hreflang="${escapeHtml(locale)}" href="${escapeHtml(url)}">`).join("")
      + `<link rel="alternate" hreflang="x-default" href="${escapeHtml(fallback.url)}">`;
  }
  const breadcrumb = managedBreadcrumb({ locale: snapshot.locale, path, origin, prefix, siteName: effectiveSiteName,
    ownName: candidate.title ?? "CMS", pages: input.breadcrumbPages, keepNoindex: noindex });
  const structured = jsonLd({ "@context": "https://schema.org", "@graph": [
    { "@type": "WebSite", "@id": `${origin}/#website`, url: `${origin}/`, name: effectiveSiteName, ...(seo.description ? { description: seo.description } : {}) },
    ...(seo.organization ? [{ "@type": "Organization", "@id": `${origin}/#organization`, name: seo.organization.name, url: seo.organization.url,
      ...(seo.organization.logo ? { logo: seo.organization.logo } : {}), ...(seo.organization.sameAs.length ? { sameAs: seo.organization.sameAs } : {}) }] : []),
    { "@type": kind === "item" ? "Article" : "CollectionPage", "@id": `${publicUrl}#page`, url: publicUrl, headline: candidate.title ?? "CMS",
      inLanguage: snapshot.locale, isPartOf: { "@id": `${origin}/#website` }, ...(description ? { description } : {}) },
    ...(breadcrumb ? [breadcrumb] : [])
  ] });
  return { html: `<!doctype html><html lang="${escapeHtml(snapshot.locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(candidate.title ?? "CMS")}</title>${metadata}${links}${structured}${head.scripts}</head><body><main><h1>${escapeHtml(candidate.title ?? "CMS")}</h1>${body}</main></body></html>`,
    contentSecurityPolicy: head.csp, noindex };
}

/** Enumerate route metadata, then render each stored CMS snapshot one URL at a time. */
export async function prepareManagedCmsStaticRoutes(input: {
  readonly snapshots: readonly CmsReleaseSnapshot[];
  readonly previousRoutes: readonly PublishedRoute[];
  readonly updatedLocale?: string;
  readonly includeRoute?: (route: Readonly<CmsStaticRoute>) => boolean;
  readonly origin: string;
  readonly prefix: string;
  readonly siteName: string;
  readonly policy?: ManagedPublicPolicy;
  /** 詳細テンプレートが表す項目はテンプレートの URL へ転送し、その言語の一覧を出さない。 */
  readonly detailRoutes?: ManagedCmsDetailRoutes;
  /** 本文に URL で置いた画像の URL から、この Site の Studio 素材を返す。無ければ本文の画像は公開素材の一覧と resourceOrigins だけで許す。 */
  readonly studioAssetsForUrls?: (urls: readonly string[]) => Promise<readonly CmsPublicAsset[]>;
  /** 共有ライブプレビューでは、サイト内リンクを専用 path 配下へ留める。 */
  readonly rewriteInternalLinks?: boolean;
}) {
  const policy = input.policy ?? emptyManagedPublicPolicy();
  const detail = input.detailRoutes;
  const candidates = await Promise.all(input.snapshots.map(async (snapshot) => ({ snapshot, routes: await routeCandidates(snapshot) })));
  const previousPaths = new Map(input.previousRoutes.map((route) => [route.path, route]));
  const detailPath = (locale: string, collectionId?: string, itemId?: string) => collectionId && itemId
    ? detail?.items.get(managedCmsItemRouteKey(locale, collectionId, itemId)) : undefined;
  // 一覧は汎用の詳細へ案内する。その言語にテンプレートがあるか、案内する汎用の詳細が1件も無ければ出さない（空の一覧を index させない）。
  const genericItems = (snapshot: CmsReleaseSnapshot, collectionId?: string) => snapshot.items.some((item) => item.path
    && (collectionId === undefined || item.collectionId === collectionId) && !detailPath(snapshot.locale, item.collectionId, item.itemId));
  const listed = (snapshot: CmsReleaseSnapshot, collectionId: string) => !detail?.collections.has(managedCmsCollectionKey(snapshot.locale, collectionId))
    && genericItems(snapshot, collectionId);
  const routeKey = (locale: string, kind: RouteKind, collectionId = "", itemId = "") => [locale, kind, collectionId, itemId].join("\u0000");
  const candidateKeys = new Map(candidates.flatMap(({ routes }) => routes.map((route) =>
    [routeKey(route.locale, route.kind, route.collectionId, route.itemId), `${route.pageId}\u0000${route.locale}`] as const)));
  const included = candidates.flatMap(({ snapshot, routes }) => {
    const chosen = routes.filter((route) => !input.includeRoute || input.includeRoute(route));
    // CMS の入口は、並ぶ一覧も、出すかどうか（一覧の無い collection では汎用の詳細の有無）も、一覧や項目の変更で変わる。
    // 最後の項目を消したときは作り直す route が無いので、入口は小さいページとして毎回作り直して決める。
    const root = routes.filter((route) => route.kind === "root" && !chosen.includes(route));
    return [...root, ...chosen].map((route) => ({ snapshot, route }));
  });
  const includedKeys = new Set(included.map(({ route }) => `${route.pageId}\u0000${route.locale}`));
  const previousKeys = new Set(input.previousRoutes.map(({ pageId, locale }) => `${pageId}\u0000${locale}`));
  // 公開後に残る route。今回作り直す route は詳細テンプレートとの関係で決め、それ以外は前回の公開のまま残る。
  // CMS の入口は、一覧を持てる collection をすべて詳細テンプレートに譲ったときは出さない。
  const served: ServedRoute = (snapshot, kind, collectionId, itemId) => {
    const key = candidateKeys.get(routeKey(snapshot.locale, kind, collectionId, itemId));
    if (!key) return false;
    if (input.includeRoute && !includedKeys.has(key)) return previousKeys.has(key);
    if (kind === "item") return !detailPath(snapshot.locale, collectionId, itemId);
    if (kind === "list") return listed(snapshot, collectionId ?? "");
    // CMS の入口も、案内する一覧（一覧を持たない collection だけなら汎用の詳細）が無い言語では出さない。
    const lists = snapshot.schema.collections.filter(({ pathPrefix }) => pathPrefix !== null);
    return lists.length ? lists.some(({ id }) => served(snapshot, "list", id)) : genericItems(snapshot);
  };
  const redirects: ManagedSiteRedirect[] = included.flatMap(({ route }) => {
    const toPath = route.kind === "item" ? detailPath(route.locale, route.collectionId, route.itemId) : undefined;
    return toPath ? [{ locale: route.locale, fromPath: route.path, toPath }] : [];
  });
  // 本文の画像の URL から、この Site の Studio 素材を1回だけ引く（作り直す route があるときだけ）。
  let studioAssets: Promise<readonly CmsPublicAsset[]> | undefined;
  const richTextAssets = () => studioAssets ??= input.studioAssetsForUrls
    ? input.studioAssetsForUrls([...new Set(included.flatMap(({ snapshot }) => richTextImageUrls(snapshot)))]) : Promise.resolve([]);
  async function* renderRoutes(breadcrumbPages: ManagedBreadcrumbPages): AsyncGenerator<PublishedRouteInput> {
    for (const { snapshot, route } of included) {
      if (!served(snapshot, route.kind, route.collectionId, route.itemId)) continue;
      try {
        const rendered = await renderCmsRoute(snapshot, route, { origin: input.origin, prefix: input.prefix, siteName: input.siteName,
          policy, alternates: input.snapshots, breadcrumbPages, served, richTextAssets: await richTextAssets(),
          ...(input.rewriteInternalLinks ? { rewriteInternalLinks: true } : {}) });
        const previous = previousPaths.get(route.path);
        const lastModified = snapshot.locale !== input.updatedLocale && previous?.pageId === route.pageId ? previous.lastModified : undefined;
        const { kind: _kind, collectionId: _collectionId, itemId: _itemId, ...metadata } = route;
        yield { ...metadata, html: rendered.html, contentSecurityPolicy: rendered.contentSecurityPolicy, noindex: rendered.noindex,
          cmsReleaseId: snapshot.releaseId,
          description: route.description || policy.seo.description || "", ...(lastModified ? { lastModified } : {}) };
      } catch (error) {
        throw new ManagedPagePublicationError(input.origin + input.prefix + route.path, { cause: error });
      }
    }
  }
  const pages = candidates.flatMap(({ snapshot, routes }) => routes.filter((route) => served(snapshot, route.kind, route.collectionId, route.itemId))
    .map(({ locale, path, title }) => ({ locale, path, ...(title === undefined ? {} : { title }), noindex: policy.seo.robotsPolicy === "noindex" })));
  // 出さない route も置換対象に含め、前回の公開に残る汎用 route を外す。
  const routeKeys = included.map(({ route: { pageId, locale } }) => ({ pageId, locale }));
  /** 今回作り直す汎用 route のパス。前回の公開で同じパスに作った転送は、今回の `redirects` で置き換える。 */
  const staticPaths = new Set(included.map(({ route }) => route.path));
  return { renderRoutes, pages, routeKeys, redirects, staticPaths };
}
