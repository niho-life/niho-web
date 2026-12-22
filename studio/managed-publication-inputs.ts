import { assetKey } from "../src/assets.js";
import type { CmsPageBindingRead, CmsPageBindingSource } from "../src/cms-page-bindings.js";
import type { CmsPublicAsset, CmsReleaseSnapshot } from "../src/cms-v2.js";
import type { ManagedLocalBusinessSeo } from "../src/managed-seo-settings.js";
import type { SiteStylesVersion } from "../src/site-styles.js";
import type { AssetReference } from "../src/types.js";
import { MIGRATED_PROVIDER, isStudioAssetReference, studioAssetReferencesInUrls } from "./managed-assets.js";
import { cmsRichTextNodes, decodeCmsReleaseRichText } from "./managed-cms-rich-text.js";
import type { PublicationAssetSources } from "./managed-cms-store.js";
import type { ManagedPublicPolicy } from "./managed-embed-contract.js";
import { localizedPathIdentity, localizedRoutes, type LocalizedRoutes } from "./managed-locale-links.js";
import { managedFontStylesheet } from "./managed-public-fonts.js";
import type { EmbedScope, ManagedEmbedConnection, PublicAssetLookup } from "./managed-public-policy.js";
import { sha256Text, type PublishedRouteInputs } from "./published-site-manifest.js";

declare const __STUDIO_RENDERER_VERSION__: string;

/**
 * 描画のコードの版。Studio の build が公開生成と入力の読み取りの bundle の hash を埋める（studio/build.mjs）。
 * 描画を変えるコードを配備した後の最初の公開で、すべての route を描き直す。
 */
export function managedRendererVersion(): string {
  return typeof __STUDIO_RENDERER_VERSION__ === "string" ? __STUDIO_RENDERER_VERSION__ : "development";
}

export type ManagedPageAlternate = { readonly pageId: string; readonly locale: string; readonly path: string; readonly noindex?: boolean; readonly title?: string };
export type ManagedBreadcrumbPage = Pick<ManagedPageAlternate, "locale" | "path" | "noindex" | "title">;
/** 言語と path で、この公開の版のページ（CMS の汎用 route を含む）を引く。 */
export type ManagedBreadcrumbPages = (locale: string, path: string) => ManagedBreadcrumbPage | undefined;
export type CmsRouteKind = "root" | "list" | "item";
type ImageSize = { readonly width: number; readonly height: number };
type CmsEntry = CmsReleaseSnapshot["items"][number];

const catalogKey = (locale: string, path: string) => `${locale}\u0000${path}`;

/**
 * 項目の内容が変わった時刻の最大（#704）。一覧の更新日時に使う。
 * 時刻の無い項目（旧形式の release・取込の release）を含むときは決められないので undefined。
 */
export function latestCmsContentModifiedAt(items: readonly Pick<CmsEntry, "contentModifiedAt">[]): string | undefined {
  let latest: string | undefined;
  for (const { contentModifiedAt } of items) {
    if (!contentModifiedAt) return undefined;
    if (!latest || Date.parse(contentModifiedAt) > Date.parse(latest)) latest = contentModifiedAt;
  }
  return latest;
}

/**
 * 公開後に公開中となるページの目録。対訳・言語切替・リンクはページ（`alternates`）から、
 * パンくずは CMS の汎用 route（`additional`）も含めて引く。同じ言語と path は後のものが勝つ。
 */
export class PublicationCatalog {
  readonly routes: LocalizedRoutes;
  private readonly groups = new Map<string, ManagedPageAlternate[]>();
  private readonly pages = new Map<string, ManagedBreadcrumbPage>();
  private readonly pagePaths = new Map<string, string>();

  constructor(readonly alternates: readonly ManagedPageAlternate[], additional: readonly ManagedBreadcrumbPage[] = []) {
    for (const page of alternates) {
      const identity = localizedPathIdentity(page.locale, page.path);
      const group = this.groups.get(identity);
      if (group) group.push(page);
      else this.groups.set(identity, [page]);
    }
    for (const page of [...alternates, ...additional]) this.pages.set(catalogKey(page.locale, page.path), page);
    for (const { pageId, locale, path } of alternates) if (!this.pagePaths.has(publicationPageKey(pageId, locale))) this.pagePaths.set(publicationPageKey(pageId, locale), path);
    this.routes = localizedRoutes(alternates);
  }

  /** 言語の接頭辞を除いた path が `identity` のページ。目録の順。 */
  group(identity: string): readonly ManagedPageAlternate[] { return this.groups.get(identity) ?? []; }
  page(locale: string, path: string): ManagedBreadcrumbPage | undefined { return this.pages.get(catalogKey(locale, path)); }
  /** ページ（ID と言語）の公開中の path。目録で最初のもの。 */
  pagePath(pageId: string, locale: string): string | undefined { return this.pagePaths.get(publicationPageKey(pageId, locale)); }
  /** 公開後に配信されるパス。SEO の検査に使う。 */
  paths(): string[] { return [...this.pages.values()].map(({ path }) => path); }
}

/** 公開1回の入力。描画は、ここから引いたものだけで描き、D1・R2 を読まない。 */
export type PublicationSources = {
  readonly origin: string;
  readonly prefix: string;
  readonly slashlessRoot?: boolean;
  readonly siteName: string;
  readonly policy: ManagedPublicPolicy;
  readonly styles?: SiteStylesVersion;
  /** PUBLIC_IMAGE_RESIZING=cloudflare のときの Studio 画像 origin。 */
  readonly imageResizeOrigin?: string | undefined;
  /** Studio の素材の配信 origin（PUBLIC_SITES_ORIGIN）。本文などに URL で置いた、この Site の素材を引く。 */
  readonly assetOrigin?: string | undefined;
  readonly catalog?: PublicationCatalog;
  /** ページの版（文書と結び付け）の digest。key は `pageId\0locale`。 */
  readonly pages?: ReadonlyMap<string, string>;
  readonly embeds?: readonly ManagedEmbedConnection[];
  readonly assets?: PublicationAssetSources;
  /** CMS の汎用 route を作る、言語ごとの release（言語切替の順）。 */
  readonly snapshots?: readonly CmsReleaseSnapshot[];
  /** CMS の汎用 route の公開 path。出さない route は null。 */
  readonly cmsRoute?: (locale: string, kind: CmsRouteKind, collectionId?: string, itemId?: string) => string | null;
  /** CMS の項目の、その言語の詳細ページ（テンプレートか汎用の詳細）の公開 path。無ければ null（`prepareManagedCmsStaticRoutes` の `itemDetailPath`）。 */
  readonly cmsItemDetailPath?: (locale: string, collectionId: string, itemId: string) => string | null;
};

/** 公開 route の内部パスは "/" のまま、公開 URL を組むときだけルートの表記を選ぶ。 */
export function publicationPath(prefix: string, path: string, slashlessRoot = false): string {
  return prefix && slashlessRoot && /^\/(?=[?#]|$)/u.test(path) ? prefix + path.slice(1) : prefix + path;
}

export const publicationPageKey = (pageId: string, locale: string) => `${pageId}\u0000${locale}`;

/**
 * すべての固定ページ・CMS 詳細の route が読む、公開全体の入力。
 * `policy` は事業所の情報（`business`）を、`styles` は書体の定義（`fonts:<family>`）を除いた値で、それらは読んだ route だけが記録する。
 */
export const PAGE_ROUTE_INPUTS = ["renderer", "base", "site", "policy", "styles", "env"] as const;
/** すべての CMS の汎用 route が読む、公開全体の入力。 */
export const CMS_ROUTE_INPUTS = ["renderer", "base", "site", "policy", "site-scripts"] as const;

/** route の CMS の release から読む入力。digest は、その route が今使う release で計算する。 */
const RELEASE_INPUTS = new Set(["cms-schema", "cms-item", "cms-list", "cms-slug", "cms-asset", "cms-asset-url", "cms-detail"]);

/** キーを並べた JSON。同じ値は同じ文字列になる。 */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => !entry || typeof entry !== "object" || Array.isArray(entry) ? entry
    : Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
}

function absoluteUrl(url: string, origin: string): string {
  try { return new URL(url, origin).href; } catch { return url; }
}

/** release の本文（richText）に置いた画像の src。 */
function richTextImageUrls(snapshot: CmsReleaseSnapshot): string[] {
  const rich = new Set(snapshot.schema.collections.flatMap(({ id, fields }) => fields.filter(({ type }) => type === "richText").map(({ fieldId }) => `${id}\u0000${fieldId}`)));
  const urls: string[] = [];
  const walk = (nodes: ReturnType<typeof cmsRichTextNodes>) => {
    for (const node of nodes) {
      if (node.type !== "element") continue;
      if (node.tag === "img" && typeof node.attrs?.src === "string") urls.push(node.attrs.src);
      walk(node.children);
    }
  };
  for (const item of snapshot.items) {
    for (const [fieldId, value] of Object.entries(item.values)) {
      if (typeof value !== "string" || !rich.has(`${item.collectionId}\u0000${fieldId}`)) continue;
      let counter = 0;
      walk(cmsRichTextNodes(decodeCmsReleaseRichText(value), () => `cms-text-${++counter}`));
    }
  }
  return urls;
}

type CmsIndex = {
  readonly items: ReadonlyMap<string, CmsEntry>;
  readonly collections: ReadonlyMap<string, readonly CmsEntry[]>;
  readonly assets: ReadonlyMap<string, CmsPublicAsset>;
  readonly assetUrls: ReadonlyMap<string, readonly CmsPublicAsset[]>;
  readonly itemDigests: Map<CmsEntry, Promise<string>>;
};

/**
 * 公開1回の入力を引く表と、route が読んだ入力の digest。
 * 依存の名前は `種類:引数` で、最後の引数だけが `:` を含められる。digest は名前から今の入力で決まる。
 */
export class PublicationInputs {
  private readonly digests = new Map<string, Promise<string>>();
  private readonly cmsIndexes = new Map<CmsReleaseSnapshot, CmsIndex>();
  private readonly embedIndex = new Map<string, ManagedEmbedConnection[]>();
  private readonly sizes = new Map<string, ImageSize>();
  private readonly migratedAssetsByUrl = new Map<string, CmsPublicAsset>();
  private textAssetUrls: ReadonlySet<string> | undefined;

  constructor(readonly sources: PublicationSources) {
    for (const connection of sources.embeds ?? []) {
      const key = [connection.pageId, connection.locale, connection.publicPath].join("\u0000");
      this.embedIndex.set(key, [...this.embedIndex.get(key) ?? [], connection]);
    }
    // URL で置いた画像の寸法。サイト内の path と完全な URL は、公開 origin で同じ URL にそろえる。
    for (const [url, size] of sources.assets?.dimensions ?? []) this.sizes.set(absoluteUrl(url, sources.origin), size);
    for (const asset of sources.assets?.migrated.values() ?? []) this.migratedAssetsByUrl.set(absoluteUrl(asset.url, sources.origin), asset);
  }

  get catalog(): PublicationCatalog { return this.sources.catalog ?? (this.emptyCatalog ??= new PublicationCatalog([])); }
  private emptyCatalog: PublicationCatalog | undefined;

  /** 1つの route の描画が読む入力。`snapshot` は、その route が使う CMS の release。 */
  reader(snapshot: CmsReleaseSnapshot | null): RouteReader { return new RouteReader(this, snapshot); }

  /** route の記録。名前ごとの今の digest を、名前の順に並べた hash。 */
  async record(names: Iterable<string>, snapshot: CmsReleaseSnapshot | null): Promise<PublishedRouteInputs> {
    const sorted = [...new Set(names)].sort();
    return { digest: await this.combined(sorted, snapshot), names: sorted };
  }

  /** 前回の記録が、今の入力でも同じ digest になるか。 */
  async unchanged(record: PublishedRouteInputs, snapshot: CmsReleaseSnapshot | null): Promise<boolean> {
    return await this.combined(record.names, snapshot) === record.digest;
  }

  private async combined(names: readonly string[], snapshot: CmsReleaseSnapshot | null): Promise<string> {
    const parts = await Promise.all(names.map(async (name) => [name, await this.digest(name, snapshot)]));
    return sha256Text(JSON.stringify(parts));
  }

  digest(name: string, snapshot: CmsReleaseSnapshot | null): Promise<string> {
    const kind = name.split(":", 1)[0]!;
    const key = RELEASE_INPUTS.has(kind) ? `${snapshot?.releaseId ?? ""}\u0000${name}` : name;
    let digest = this.digests.get(key);
    if (!digest) {
      digest = this.compute(kind, name.slice(kind.length + 1), snapshot);
      this.digests.set(key, digest);
    }
    return digest;
  }

  private async compute(kind: string, rest: string, snapshot: CmsReleaseSnapshot | null): Promise<string> {
    const args = (count: number) => {
      const parts = rest.split(":");
      return [...parts.slice(0, count - 1), parts.slice(count - 1).join(":")];
    };
    const { sources } = this;
    const hash = (value: unknown) => sha256Text(canonical(value));
    switch (kind) {
      case "renderer": return managedRendererVersion();
      case "base": return sources.origin + sources.prefix + (sources.slashlessRoot ? "\u0000slashless-root" : "");
      case "site": return hash(sources.siteName);
      // 事業所の情報は、読んだ route だけが `business` として記録する。
      case "policy": return hash({ ...sources.policy, seo: { ...sources.policy.seo, localBusiness: undefined } });
      case "business": return hash(sources.policy.seo.localBusiness ?? null);
      // 書体の定義は、ページが参照する family ごとに `fonts:<family>` として記録する。
      case "styles": return sources.styles ? hash({ ...sources.styles.styles, fonts: undefined }) : "";
      case "site-scripts": return hash(sources.styles?.styles.scripts ?? []);
      case "component": return hash(sources.styles?.componentLibrary?.components.find(({ id }) => id === rest) ?? null);
      case "component-tokens": return hash(sources.styles?.componentLibrary?.tokens ?? null);
      case "fonts": {
        const styles = sources.styles?.styles;
        const sheet = await managedFontStylesheet(styles, sources.policy.resourceOrigins);
        // ページの書体の CSP・head の定義・外部 CSS を読むか（managedFontsForPage）と、字を集める family か（managedFontText）。
        return hash([(styles?.fonts ?? []).some(({ family }) => family.toLowerCase() === rest), sheet?.subsets.has(rest) ?? false,
          sheet?.families.get(rest) ?? null, sheet?.inline.get(rest) ?? null, sheet?.external.has(rest) ?? false]);
      }
      case "env": return hash([sources.imageResizeOrigin ?? null, sources.assetOrigin ?? null]);
      case "page": {
        const [pageId, locale] = args(2);
        return sources.pages?.get(publicationPageKey(pageId!, locale!)) ?? "absent";
      }
      case "embeds": {
        const [pageId, locale, publicPath] = args(3);
        return hash(this.embeds(pageId!, locale!, publicPath!).map(({ refId, src }) => [refId, src]));
      }
      case "asset": {
        const separator = rest.indexOf(":");
        return hash(separator < 0 ? null : this.asset({ provider: rest.slice(0, separator), id: rest.slice(separator + 1) }) ?? null);
      }
      case "asset-size": return hash(this.sizes.get(rest) ?? null);
      case "migrated-asset-url": return hash(this.migratedAsset(rest) ?? null);
      case "catalog-identity": return hash(this.catalog.group(rest).map(({ locale, path, noindex }) => [locale, path, noindex === true]));
      case "catalog-link": {
        const [locale, path] = args(2);
        return this.catalog.routes.linkTarget(locale!, path!) ?? "";
      }
      case "catalog-page": {
        const [pageId, locale] = args(2);
        return this.catalog.pagePath(pageId!, locale!) ?? "";
      }
      case "catalog-path": {
        const [locale, path] = args(2);
        const page = this.catalog.page(locale!, path!);
        return page ? hash([page.title ?? null, page.noindex === true]) : "";
      }
      case "cms-route": {
        const [locale, routeKind, collectionId, itemId] = args(4);
        return sources.cmsRoute?.(locale!, routeKind as CmsRouteKind, collectionId || undefined, itemId || undefined) ?? "";
      }
      case "cms-locales": return hash((sources.snapshots ?? []).slice(0, 3).map(({ locale }) => locale));
      case "cms-text-asset": return hash(this.cmsTextAssetUrls().has(rest));
    }
    if (!RELEASE_INPUTS.has(kind)) return `unknown:${crypto.randomUUID()}`;
    if (!snapshot) return "absent";
    const index = this.cmsIndex(snapshot);
    switch (kind) {
      case "cms-schema": return hash(snapshot.schema);
      case "cms-item": {
        const [collectionId, itemId] = args(2);
        const item = index.items.get(`${collectionId}\u0000${itemId}`);
        return item ? this.itemDigest(index, item) : "absent";
      }
      case "cms-list": return hash(await Promise.all((index.collections.get(rest) ?? []).map(async (item) => [item.itemId, await this.itemDigest(index, item)])));
      case "cms-slug": {
        const [collectionId, fieldId, slug] = args(3);
        const items = (index.collections.get(collectionId!) ?? []).filter((item) => item.values[fieldId!] === slug);
        return hash(await Promise.all(items.map(async (item) => [item.itemId, await this.itemDigest(index, item)])));
      }
      case "cms-asset": return hash(index.assets.get(rest) ?? null);
      case "cms-asset-url": return hash(index.assetUrls.get(rest) ?? []);
      // collection の項目ごとの詳細ページ。テンプレートの公開・非公開で変わり、詳細へリンクする一覧を描き直す（#780）。
      case "cms-detail": {
        const detailPath = sources.cmsItemDetailPath;
        return detailPath ? hash((index.collections.get(rest) ?? []).map((item) => [item.itemId, detailPath(snapshot.locale, rest, item.itemId)])) : "absent";
      }
    }
    return `unknown:${crypto.randomUUID()}`;
  }

  private itemDigest(index: CmsIndex, item: CmsEntry): Promise<string> {
    let digest = index.itemDigests.get(item);
    if (!digest) {
      // 項目の時刻は、詳細の構造化データ（Article）の日付になる。
      digest = sha256Text(canonical([item.values, item.path, item.firstPublishedAt ?? null, item.contentModifiedAt ?? null]));
      index.itemDigests.set(item, digest);
    }
    return digest;
  }

  /** release の項目・素材を引く表。release ごとに1回作る。 */
  cmsIndex(snapshot: CmsReleaseSnapshot): CmsIndex {
    let index = this.cmsIndexes.get(snapshot);
    if (index) return index;
    const items = new Map<string, CmsEntry>(), collections = new Map<string, CmsEntry[]>();
    for (const item of snapshot.items) {
      const key = `${item.collectionId}\u0000${item.itemId}`;
      if (!items.has(key)) items.set(key, item);
      const collection = collections.get(item.collectionId);
      if (collection) collection.push(item);
      else collections.set(item.collectionId, [item]);
    }
    const assets = new Map<string, CmsPublicAsset>(), assetUrls = new Map<string, CmsPublicAsset[]>();
    for (const asset of snapshot.assetManifest) {
      assets.set(assetKey(asset.reference), asset);
      const url = absoluteUrl(asset.url, this.sources.origin);
      assetUrls.set(url, [...assetUrls.get(url) ?? [], asset]);
    }
    index = { items, collections, assets, assetUrls, itemDigests: new Map() };
    this.cmsIndexes.set(snapshot, index);
    return index;
  }

  /** ページの素材の参照を、Studio に上げた素材と移行した素材から引く。 */
  asset(reference: AssetReference): CmsPublicAsset | undefined {
    const assets = this.sources.assets;
    if (isStudioAssetReference(reference)) return assets?.studio.get(reference.id);
    return reference.provider === MIGRATED_PROVIDER ? assets?.migrated.get(assetKey(reference)) : undefined;
  }

  migratedAsset(url: string): CmsPublicAsset | undefined { return this.migratedAssetsByUrl.get(url); }

  size(url: string): ImageSize | undefined { return this.sizes.get(url); }

  /**
   * CMS の本文に URL で置いた、この Site の Studio 素材の URL（公開 origin で絶対にしたもの）。すべての言語の release から1回だけ作る。
   * 素材の配信 URL から素材の記録を引けたものだけで、別の Site の素材は入らない。
   */
  cmsTextAssetUrls(): ReadonlySet<string> {
    this.textAssetUrls ??= new Set(studioAssetReferencesInUrls((this.sources.snapshots ?? []).flatMap(richTextImageUrls), this.sources.assetOrigin)
      .flatMap((reference) => {
        const asset = this.asset(reference);
        return asset ? [absoluteUrl(asset.url, this.sources.origin)] : [];
      }));
    return this.textAssetUrls;
  }

  embeds(pageId: string, locale: string, publicPath: string): readonly ManagedEmbedConnection[] {
    return this.embedIndex.get([pageId, locale, publicPath].join("\u0000")) ?? [];
  }
}

/**
 * 1つの route の描画が読む入力。引いたものを依存の名前として記録する。
 * CMS の項目・一覧・素材は、引く関数が記録する（結び付けの解決は `cmsSource` の `onRead`）。
 */
export class RouteReader {
  readonly names = new Set<string>();
  /** 結び付けの解決が一覧に並べた項目。一覧のページの更新日時に使う。 */
  readonly listed: CmsEntry[] = [];

  constructor(readonly inputs: PublicationInputs, readonly snapshot: CmsReleaseSnapshot | null) {}

  read(name: string): void { this.names.add(name); }

  get sources(): PublicationSources { return this.inputs.sources; }

  /** 同じページの言語ごとの版（言語の接頭辞を除いた path が同じ）。目録の順。 */
  alternates(locale: string, path: string): readonly ManagedPageAlternate[] {
    const identity = localizedPathIdentity(locale, path);
    this.read(`catalog-identity:${identity}`);
    return this.inputs.catalog.group(identity);
  }

  /** 言語切替とリンクの対応。 */
  readonly localizedRoutes: LocalizedRoutes = {
    counterparts: (locale, path) => {
      this.read(`catalog-identity:${localizedPathIdentity(locale, path)}`);
      return this.inputs.catalog.routes.counterparts(locale, path);
    },
    linkTarget: (locale, path) => {
      this.read(`catalog-link:${locale}:${path}`);
      return this.inputs.catalog.routes.linkTarget(locale, path);
    }
  };

  /** パンくずに使う、言語と path のページ。 */
  readonly breadcrumbs: ManagedBreadcrumbPages = (locale, path) => {
    this.read(`catalog-path:${locale}:${path}`);
    return this.inputs.catalog.page(locale, path);
  };

  /** ページ（ID と言語）の公開中の path。フォームの完了ページに使う。 */
  readonly pagePath = (pageId: string, locale: string): string | undefined => {
    this.read(`catalog-page:${pageId}:${locale}`);
    return this.inputs.catalog.pagePath(pageId, locale);
  };

  /** 事業所の情報（公開設定の SEO の `localBusiness`）。 */
  localBusiness(): ManagedLocalBusinessSeo | undefined {
    this.read("business");
    return this.sources.policy.seo.localBusiness;
  }

  /** ページが参照する書体の family（小文字）。family ごとの書体の定義を、route の入力として記録する。 */
  fontFamilies(families: Iterable<string>): void {
    for (const family of families) this.read(`fonts:${family}`);
  }

  /** 埋め込みの接続。 */
  readonly embedConnections = (scope: EmbedScope): readonly ManagedEmbedConnection[] => {
    this.read(`embeds:${scope.pageId}:${scope.locale}:${scope.publicPath}`);
    return this.inputs.embeds(scope.pageId, scope.locale, scope.publicPath);
  };

  /**
   * ページの素材の引き方。文書の参照を Studio・移行の素材で引き、route の release の素材を同じ参照より優先する。
   * 引き方の順は、参照ごとに素材を引いて release の素材で上書きした一覧と同じ（後の素材の寸法が勝つ）。
   */
  pageAssets(references: readonly AssetReference[]): PublicAssetLookup {
    const ordered = [...references.filter(isStudioAssetReference), ...references.filter((reference) => !isStudioAssetReference(reference))];
    const resolved = new Map<string, CmsPublicAsset>();
    for (const reference of ordered) {
      const key = assetKey(reference);
      this.read(`asset:${key}`);
      const asset = this.inputs.asset(reference);
      if (asset) resolved.set(key, asset);
    }
    const merged = new Map([...resolved].map(([key, asset]) => [key, this.snapshot ? this.cmsAsset(key) ?? asset : asset] as const));
    const origin = this.sources.origin;
    const urlOf = (asset: CmsPublicAsset) => absoluteUrl(asset.url, origin);
    const releaseOnly = (url: string) => this.snapshot ? this.cmsAssetUrl(url).filter((asset) => !resolved.has(assetKey(asset.reference))) : [];
    return {
      asset: (reference) => {
        const key = assetKey(reference);
        return (this.snapshot ? this.cmsAsset(key) : undefined) ?? resolved.get(key);
      },
      approved: (url) => [...merged.values()].some((asset) => urlOf(asset) === url) || releaseOnly(url).length > 0,
      size: (url) => {
        const sized = (asset: CmsPublicAsset) => asset.width !== null && asset.height !== null && urlOf(asset) === url;
        const last = (assets: readonly CmsPublicAsset[]) => [...assets].reverse().find(sized);
        const asset = last(releaseOnly(url)) ?? last([...merged.values()]);
        if (asset) return { width: asset.width!, height: asset.height! };
        this.read(`asset-size:${url}`);
        return this.inputs.size(url);
      }
    };
  }

  /** 結び付けの解決に渡す release。読んだ項目・一覧を記録する。 */
  cmsSource(): CmsPageBindingSource {
    const snapshot = this.requireSnapshot(), detailPath = this.sources.cmsItemDetailPath;
    return { schema: snapshot.schema, items: snapshot.items, onRead: (read: CmsPageBindingRead) => {
      if (read.kind === "schema") this.read("cms-schema");
      else if (read.kind === "collection") this.read(`cms-list:${read.collectionId}`);
      else if (read.kind === "slug") this.read(`cms-slug:${read.collectionId}:${read.fieldId}:${read.slug}`);
      else this.read(`cms-item:${read.collectionId}:${read.itemId}`);
    }, onList: (items) => { this.listed.push(...items as readonly CmsEntry[]); },
    // CMS の汎用 route を作らない公開（取込のページ反映）では決められないので、項目を外さない。記録は残し、次の公開で描き直す。
    itemDetailPath: (item) => {
      this.read(`cms-detail:${item.collectionId}`);
      return detailPath ? detailPath(snapshot.locale, item.collectionId, item.itemId) : undefined;
    } };
  }

  cmsSchema(): CmsReleaseSnapshot["schema"] {
    this.read("cms-schema");
    return this.requireSnapshot().schema;
  }

  cmsItem(collectionId: string, itemId: string): CmsEntry | undefined {
    this.read(`cms-item:${collectionId}:${itemId}`);
    return this.inputs.cmsIndex(this.requireSnapshot()).items.get(`${collectionId}\u0000${itemId}`);
  }

  /** collection の全項目。release の順。 */
  cmsCollection(collectionId: string): readonly CmsEntry[] {
    this.read(`cms-list:${collectionId}`);
    return this.inputs.cmsIndex(this.requireSnapshot()).collections.get(collectionId) ?? [];
  }

  cmsAsset(key: string): CmsPublicAsset | undefined {
    this.read(`cms-asset:${key}`);
    return this.inputs.cmsIndex(this.requireSnapshot()).assets.get(key);
  }

  /** CMS の本文に URL で置いた、この Site の Studio 素材の URL か（URL は公開 origin で絶対にしたもの）。 */
  cmsTextAsset(url: string): boolean {
    this.read(`cms-text-asset:${url}`);
    return this.inputs.cmsTextAssetUrls().has(url);
  }

  /** 共有画像・ファビコンの URL を、この Site のアップロード素材と移行された素材から引く。 */
  seoImageAsset(url: string): CmsPublicAsset | undefined {
    this.read("env");
    const [reference] = studioAssetReferencesInUrls([url], this.sources.assetOrigin);
    if (reference) {
      this.read(`asset:${assetKey(reference)}`);
      return this.inputs.asset(reference);
    }
    const normalized = absoluteUrl(url, this.sources.origin);
    this.read(`migrated-asset-url:${normalized}`);
    return this.inputs.migratedAsset(normalized);
  }

  /** release の素材のうち、URL（公開 origin で絶対にしたもの）が同じもの。release の順。 */
  cmsAssetUrl(url: string): readonly CmsPublicAsset[] {
    this.read(`cms-asset-url:${url}`);
    return this.inputs.cmsIndex(this.requireSnapshot()).assetUrls.get(url) ?? [];
  }

  /** CMS の汎用 route の公開 path。出さない route は null。 */
  cmsRoute(locale: string, kind: CmsRouteKind, collectionId?: string, itemId?: string): string | null {
    this.read(`cms-route:${locale}:${kind}:${collectionId ?? ""}:${itemId ?? ""}`);
    return this.sources.cmsRoute?.(locale, kind, collectionId, itemId) ?? null;
  }

  /** 言語切替に並べる、CMS の汎用 route の言語（先頭の3つ）。 */
  cmsLocales(): readonly CmsReleaseSnapshot[] {
    this.read("cms-locales");
    return (this.sources.snapshots ?? []).slice(0, 3);
  }

  private requireSnapshot(): CmsReleaseSnapshot {
    if (!this.snapshot) throw new Error("missing CMS release");
    return this.snapshot;
  }
}
