import { parseManagedFormSchemas, type ManagedFormSchema } from "./managed-forms.js";
import { MANAGED_FONT_TEXT_VERSION, managedFontStylesheetKey, managedFontTextKey, type ManagedFontText } from "./managed-public-fonts.js";
import type { ManagedPublicPolicy } from "./managed-embed-contract.js";
import { parseManagedSiteRedirects, type ManagedSiteRedirect } from "../src/managed-site-redirects.js";
import type { ManagedSiteSeoSettings } from "../src/managed-seo-settings.js";
import { publishedSiteScriptObjectKey } from "../src/site-scripts.js";
import { DISCOVERY_PATHS, HASH, MAX_PUBLISHED_SITE_REDIRECTS, SAFE_ID, SAFE_LOCALE, SAFE_PATH, parsePublishedEmbeds,
  parsePublishedPages, parseRouteInputs, readPublishedManifest, redirectedRoutePaths, sha256Text, validCmsReleases,
  type PublishedDiscoveryFile, type PublishedPage, type PublishedRoute, type PublishedRouteEmbed, type PublishedRouteInputs,
  type PublishedSiteManifest, type PublishedSiteReadObjectStore } from "./published-site-manifest.js";

export type PublishedSiteObjectStore = PublishedSiteReadObjectStore & {
  put(key: string, value: string, options: { onlyIf: Headers }): Promise<unknown>;
};

/** 書いた公開物をメモリにだけ置き、読むときはメモリを先に見る。選択内容プレビューの公開物を保存先に残さないために使う。 */
export function publicationOverlayStore(base: PublishedSiteReadObjectStore): PublishedSiteObjectStore {
  const written = new Map<string, string>();
  return {
    async put(key, value) { written.set(key, value); return {}; },
    async get(key) {
      const value = written.get(key);
      if (value === undefined) return base.get(key);
      return { json: async <T>() => JSON.parse(value) as T, text: async () => value,
        arrayBuffer: async () => new TextEncoder().encode(value).buffer as ArrayBuffer };
    }
  };
}

export type PreparedPublishedSite = {
  readonly expectedVersion: string;
  readonly manifestKey: string;
  readonly manifestVersion: string;
  readonly artifactKey: string;
  readonly artifactDigest: string;
  readonly contentSecurityPolicy: string;
};
export type PreparedPublishedManifest = {
  readonly expectedVersion: string;
  readonly manifestKey: string;
  readonly manifestVersion: string;
};

/** 公開する1ページの HTML の上限（文字数）。 */
const MAX_PUBLISHED_HTML = 2_000_000;
export const DEFAULT_PUBLISHED_CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src https: data:; media-src https:; font-src https: data:; frame-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

async function putImmutable(bucket: PublishedSiteObjectStore, key: string, value: string): Promise<void> {
  const result = await bucket.put(key, value, { onlyIf: new Headers({ "If-None-Match": "*" }) });
  // A conditional conflict is expected for an identical content-addressed object.
  if (result === null) return;
}

/** 版付きの書体 CSS を、ページの公開物と同じく中身の hash で一度だけ保存する。 */
export async function putPublishedFontStylesheet(bucket: PublishedSiteObjectStore, siteId: string, stylesheet: { readonly digest: string; readonly css: string }): Promise<void> {
  await putImmutable(bucket, managedFontStylesheetKey(siteId, stylesheet.digest), stylesheet.css);
}

function withoutLegacyText({ text: _text, textArtifactKey: _key, textDigest: _digest, ...route }: PublishedRoute): PublishedRoute {
  return route;
}

async function writePublishedManifest(bucket: PublishedSiteObjectStore, manifest: PublishedSiteManifest,
  expectedVersion: string): Promise<PreparedPublishedManifest> {
  const manifestText = JSON.stringify(manifest);
  const manifestVersion = await sha256Text(manifestText);
  const manifestKey = "managed-sites/" + manifest.siteId + "/manifests/" + manifestVersion + ".json";
  await putImmutable(bucket, manifestKey, manifestText);
  return { expectedVersion, manifestKey, manifestVersion };
}

function comparePages(a: PublishedPage, b: PublishedPage): number {
  return a.path.localeCompare(b.path) || a.locale.localeCompare(b.locale) || a.pageId.localeCompare(b.pageId);
}

type PublishedPageKey = Pick<PublishedRoute, "pageId" | "locale">;

type PublishedRouteMetadata = PublishedPageKey & {
  readonly path: string;
  readonly sourceRevision: number;
  readonly isPublic?: boolean;
  readonly lastModified?: string;
  readonly caseSensitive?: true;
  readonly sourcePath?: string;
  readonly cmsReleaseId?: string;
  /** CMS 詳細の route のコレクション名。llms.txt でページを種類ごとに分ける。 */
  readonly collection?: string;
};
/** 描いた route、または入力が前回と同じで描かずに前回の公開物を使う route（`reused`）。 */
export type PublishedRouteInput = PublishedRouteMetadata & ({
  readonly html: string;
  readonly contentSecurityPolicy?: string;
  readonly embeds?: readonly PublishedRouteEmbed[];
  readonly forms?: readonly ManagedFormSchema[];
  readonly scripts?: readonly { readonly sha256: string }[];
  readonly title?: string;
  readonly description?: string;
  readonly noindex?: boolean;
  /** family ごとに描く字。HTML の公開物の横（`<digest>.font-text.json`）に保存する。配信には使わない。 */
  readonly fontText?: ManagedFontText;
  /** 描画が読んだ入力の記録。 */
  readonly inputs?: PublishedRouteInputs;
  readonly reused?: never;
} | {
  /** 前回の公開の、同じ path の route。公開物と、描画で決まる項目（CSP・埋め込み・フォーム・題名・説明・noindex・入力の記録）を使う。 */
  readonly reused: PublishedRoute;
  readonly html?: never;
});

type PublishedSiteInput = {
  readonly bucket: PublishedSiteObjectStore;
  readonly siteId: string;
  readonly publicationId: string;
  readonly siteName?: string;
  readonly siteDescription?: string;
  readonly robotsPolicy?: "index" | "noindex";
  readonly publicPolicyVersion?: string;
  readonly publicDomainVersion?: string;
  readonly siteStylesVersion?: string;
  readonly redirectVersion?: string;
  readonly publicPolicy?: ManagedPublicPolicy;
  readonly publicBaseUrl?: string;
  readonly slashlessRoot?: boolean;
  readonly expectedVersion: string;
  readonly currentManifestKey: string | null;
  readonly redirects?: readonly ManagedSiteRedirect[];
  /** この公開で使った言語ごとの CMS release。省略すると前回の公開の値を引き継ぐ。 */
  readonly cmsReleases?: Readonly<Record<string, string>>;
  /** この公開の公開中のページ。`retain` のときは、前回の公開のページのうち同じページの無いものを引き継ぐ。省略すると `pages` を書かない。 */
  readonly pages?: readonly PublishedPage[];
  /** 前回の manifest が `pages` を持たない旧形式のときに引き継ぐ、Studio が読んだ公開版のページ。 */
  readonly previousPages?: readonly PublishedPage[];
  /** 公開中の書体 CSS の sha256。省略すると前回の公開の値を引き継ぎ、null は書体 CSS 無し。CSS は先に保存しておく。 */
  readonly fontStylesheet?: string | null;
};

type PreparedPublishedRoute = Pick<PublishedRoute, "pageId" | "locale" | "path"> &
  Pick<PreparedPublishedSite, "artifactKey" | "artifactDigest" | "contentSecurityPolicy">;
type PreparedPublishedSiteBatch = PreparedPublishedManifest & {
  readonly artifacts: ReadonlyMap<string, PreparedPublishedRoute>;
  readonly routes: readonly PublishedRoute[];
  readonly changedPaths: readonly string[];
  /** 転送が応答するので配信されない route のパス。 */
  readonly redirectedPaths: readonly string[];
};

function pageKey({ pageId, locale }: PublishedPageKey): string {
  if (!SAFE_ID.test(pageId) || !SAFE_LOCALE.test(locale)) throw new Error("invalid managed publication page");
  return pageId + "\u0000" + locale;
}

/** 前回の公開のページ（`retain` のときだけ引き継ぐ）と、この公開のページ。同じページはこの公開のものを使う。 */
function nextPublishedPages(previous: readonly PublishedPage[], published: readonly PublishedPage[]): PublishedPage[] {
  const pages = new Map<string, PublishedPage>();
  for (const page of previous) pages.set(pageKey(page), page);
  for (const { pageId, locale, revision, path, title, cmsReleaseId } of published) {
    pages.set(pageKey({ pageId, locale }), { pageId, locale, revision, path, ...(title !== undefined ? { title } : {}),
      ...(cmsReleaseId !== undefined ? { cmsReleaseId } : {}) });
  }
  return checkedPublishedPages([...pages.values()].sort(comparePages));
}

/** 公開 Worker が読めない一覧を書くと配信が止まるので、書く前に読込みと同じ規則で確かめる。 */
function checkedPublishedPages(pages: readonly PublishedPage[]): PublishedPage[] {
  const checked = parsePublishedPages(pages);
  if (!checked) throw new Error("invalid managed publication page");
  return checked;
}

async function writePublishedRoute(bucket: PublishedSiteObjectStore, siteId: string, input: PublishedRouteInput, lastModified: string,
  knownArtifacts: Set<string>, previous?: PublishedRoute) {
  const { pageId, locale, path, sourceRevision } = input;
  const reused = input.reused;
  const rendered = reused ? { contentSecurityPolicy: reused.contentSecurityPolicy, embeds: reused.embeds, forms: reused.forms, title: reused.title,
    description: reused.description, noindex: reused.noindex, inputs: reused.inputs, scripts: reused.scripts } : input;
  const { title, description } = rendered;
  const contentSecurityPolicy = rendered.contentSecurityPolicy ?? DEFAULT_PUBLISHED_CSP;
  const embeds = rendered.embeds === undefined ? undefined : parsePublishedEmbeds(rendered.embeds);
  const forms = rendered.forms === undefined ? undefined : parseManagedFormSchemas(rendered.forms);
  const scripts = rendered.scripts;
  pageKey(input);
  // 大きすぎるページは、理由を示して公開を止める（件数の多い一覧で起こりやすい）。
  if (!reused && input.html && input.html.length > MAX_PUBLISHED_HTML) throw new Error("managed publication HTML too large");
  if (!SAFE_PATH.test(path) || path !== "/" && path.endsWith("/")
    || !Number.isSafeInteger(sourceRevision) || sourceRevision < 1 || !reused && !input.html
    || contentSecurityPolicy.length > 2048 || /[\u0000-\u001f\u007f]/u.test(contentSecurityPolicy)
    || title !== undefined && (title.length > 500 || /[\u0000-\u001f\u007f]/u.test(title))
    || description !== undefined && (description.length > 1000 || /[\u0000-\u001f\u007f]/u.test(description))
    || input.lastModified !== undefined && !Number.isFinite(Date.parse(input.lastModified))) {
    throw new Error("invalid managed publication input");
  }
  if (rendered.embeds !== undefined && !embeds) throw new Error("invalid managed publication embeds");
  if (rendered.forms !== undefined && !forms) throw new Error("invalid managed publication forms");
  if (scripts !== undefined && (!Array.isArray(scripts) || scripts.length > 16 || scripts.some(({ sha256 }) => !HASH.test(sha256))
    || new Set(scripts.map(({ sha256 }) => sha256)).size !== scripts.length)) throw new Error("invalid managed publication scripts");
  if (rendered.inputs !== undefined && !parseRouteInputs(rendered.inputs)) throw new Error("invalid managed publication route inputs");

  let artifactDigest: string, artifactKey: string;
  if (reused) {
    // 入力が前回と同じ route は、前回の公開物をそのまま使う（同じ path・ページの、この Site の公開物）。
    if (reused.path !== path || reused.pageId !== pageId || reused.locale !== locale || !HASH.test(reused.digest)
      || reused.artifactKey !== `managed-sites/${siteId}/artifacts/${reused.digest}.html`) throw new Error("invalid managed publication input");
    artifactDigest = reused.digest;
    artifactKey = reused.artifactKey;
  } else {
    if (input.fontText !== undefined && (input.fontText.v !== MANAGED_FONT_TEXT_VERSION
      || Object.values(input.fontText.families).some((chars) => typeof chars !== "string" || chars.length > 200_000))) throw new Error("invalid managed publication font text");
    artifactDigest = await sha256Text(input.html);
    artifactKey = "managed-sites/" + siteId + "/artifacts/" + artifactDigest + ".html";
    // key は保存の前に予約し、同時に進む同じ中身の route が重ねて書かないようにする。保存に失敗した公開は全体が失敗する。
    if (!knownArtifacts.has(artifactKey)) {
      knownArtifacts.add(artifactKey);
      await putImmutable(bucket, artifactKey, input.html);
    }
    // 同じ HTML は同じ文書から作るので、字の記録も HTML の hash で引ける。前の版の公開物にも足すため、HTML が既にあっても書く。
    if (input.fontText) {
      const key = managedFontTextKey(artifactKey);
      if (!knownArtifacts.has(key)) { knownArtifacts.add(key); await putImmutable(bucket, key, JSON.stringify(input.fontText)); }
    }
  }
  const artifact = { pageId, locale, path, artifactKey, artifactDigest, contentSecurityPolicy };
  if (input.isPublic === false) return { artifact, route: null };

  // A rebuild can change HTML without publishing a new version of the page's content.
  const previousContentDate = previous && previous.pageId === pageId && previous.locale === locale
    && previous.sourceRevision === sourceRevision
    && (previous.cmsReleaseId === input.cmsReleaseId || previous.digest === artifactDigest) ? previous.lastModified : undefined;
  const route: PublishedRoute = { pageId, locale, path, sourceRevision, artifactKey, digest: artifactDigest,
    contentType: "text/html; charset=utf-8", contentSecurityPolicy, ...(embeds ? { embeds } : {}), ...(forms?.length ? { forms } : {}),
    ...(scripts?.length ? { scripts: scripts.map(({ sha256 }) => ({ sha256 })) } : {}),
    ...(title !== undefined ? { title } : {}), ...(description !== undefined ? { description } : {}),
    lastModified: input.lastModified ?? previousContentDate ?? lastModified,
    ...(rendered.noindex ? { noindex: true } : {}), ...(input.caseSensitive ? { caseSensitive: true } : {}),
    ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}), ...(input.cmsReleaseId ? { cmsReleaseId: input.cmsReleaseId } : {}),
    ...(input.collection ? { collection: input.collection } : {}), ...(rendered.inputs ? { inputs: rendered.inputs } : {}) };
  return { artifact, route };
}

export async function putPublishedSiteScript(bucket: PublishedSiteObjectStore, siteId: string, sha256: string, source: string): Promise<void> {
  if (!HASH.test(sha256) || await sha256Text(source) !== sha256) throw new Error("managed site script digest mismatch");
  await putImmutable(bucket, publishedSiteScriptObjectKey(siteId, sha256), source);
}

/** 公開物を同時に保存する route の数。Worker が1回の要求で同時に開ける接続の数に合わせる。 */
const PUBLISHED_ROUTE_WRITE_CONCURRENCY = 6;

/**
 * Consume one rendered URL at a time, store up to PUBLISHED_ROUTE_WRITE_CONCURRENCY of them at once,
 * and write a single immutable manifest after all URLs are stored.
 * route の一覧は `routes` だけで作る。前回の公開の route を残すのは、取込のページ反映（`retain`）だけ。
 */
export async function preparePublishedSiteBatch(input: PublishedSiteInput & {
  readonly routes: Iterable<PublishedRouteInput> | AsyncIterable<PublishedRouteInput>;
  /** 取込のページ反映だけ: 前回の公開の route のうち、この公開でも残すもの。 */
  readonly retain?: (route: PublishedRoute) => boolean;
  /** `currentManifestKey` の manifest を呼び出し元が同じ要求で読んでいれば、それを使い、読み直さない。 */
  readonly currentManifest?: PublishedSiteManifest;
  /** 保存に失敗した route の path。保存は重ねて進むので、呼び出し元が最後に描いた route とは限らない。 */
  readonly onRouteWriteFailure?: (path: string) => void;
}): Promise<PreparedPublishedSiteBatch> {
  const { bucket, siteId, publicationId, siteName, siteDescription, robotsPolicy, publicBaseUrl } = input;
  if (!SAFE_ID.test(siteId) || !SAFE_ID.test(publicationId) || !input.expectedVersion || input.expectedVersion.length > 200
    || siteName !== undefined && siteName.length > 300 || siteDescription !== undefined && siteDescription.length > 1000
    || robotsPolicy !== undefined && robotsPolicy !== "index" && robotsPolicy !== "noindex") throw new Error("invalid managed publication input");
  const redirects = input.redirects === undefined ? undefined : parseManagedSiteRedirects(input.redirects, MAX_PUBLISHED_SITE_REDIRECTS, { includeCmsPaths: true });
  if (input.redirects !== undefined && !redirects) throw new Error("invalid managed publication redirects");

  const previous = input.currentManifestKey ? input.currentManifest ?? await readPublishedManifest(bucket, siteId, input.currentManifestKey) : null;
  const cmsReleases = input.cmsReleases ?? previous?.cmsReleases;
  if (cmsReleases && !validCmsReleases(cmsReleases)) throw new Error("invalid managed publication CMS releases");
  const fontStylesheet = input.fontStylesheet === undefined ? previous?.fontStylesheet : input.fontStylesheet ?? undefined;
  if (fontStylesheet !== undefined && !HASH.test(fontStylesheet)) throw new Error("invalid managed publication font stylesheet");
  const createdAt = new Date().toISOString();
  const artifacts = new Map<string, PreparedPublishedRoute>();
  const previousByPath = new Map(previous?.routes.map((route) => [route.path, route]));
  const knownArtifacts = new Set(previous?.routes.map(({ artifactKey }) => artifactKey));
  const newRoutes: PublishedRoute[] = [];
  const paths = new Set<string>();
  const writes: { readonly path: string; readonly result: ReturnType<typeof writePublishedRoute> }[] = [];
  const inFlight = new Set<Promise<void>>();
  let failed = false;
  try {
    for await (const candidate of input.routes) {
      if (failed) break;
      if (paths.has(candidate.path)) throw new Error("duplicate published route path");
      paths.add(candidate.path);
      const result = writePublishedRoute(bucket, siteId, candidate, createdAt, knownArtifacts, previousByPath.get(candidate.path));
      writes.push({ path: candidate.path, result });
      const settled: Promise<void> = result.then(() => undefined, () => { failed = true; }).then(() => { inFlight.delete(settled); });
      inFlight.add(settled);
      if (inFlight.size >= PUBLISHED_ROUTE_WRITE_CONCURRENCY) await Promise.race(inFlight);
    }
  } finally {
    // manifest を書く前にも、失敗を返す前にも、始めた保存を終える。
    await Promise.all(inFlight);
  }
  // 結果は route の順に集め、失敗は順で最初の route を返す。
  for (const { path, result } of writes) {
    const { artifact, route } = await result.catch((error: unknown) => { input.onRouteWriteFailure?.(path); throw error; });
    artifacts.set(artifact.path, artifact);
    if (route) newRoutes.push(route);
  }

  const retain = input.retain;
  const retained = retain ? (previous?.routes ?? []).filter((route) => retain(route)) : [];
  if (retained.some(({ path }) => artifacts.has(path))) throw new Error("published route is already owned by another page");
  const routes = [...retained.map(withoutLegacyText), ...newRoutes];
  routes.sort((a, b) => a.path.localeCompare(b.path) || a.locale.localeCompare(b.locale) || a.pageId.localeCompare(b.pageId));
  // ページの一覧は route と同じ規則で引き継ぐ。旧形式の前回の manifest では、呼び出し元が読んだ公開版のページを使う。
  const basePages = !retain || !previous ? [] : previous.pages ?? input.previousPages;
  const pages = input.pages === undefined || basePages === undefined ? undefined : nextPublishedPages(basePages, input.pages);
  const discoveryFiles = publicBaseUrl ? await createDiscoveryFiles(bucket, siteId, routes, {
    publicBaseUrl, siteName: siteName ?? "", siteDescription: siteDescription ?? "", robotsPolicy: robotsPolicy ?? "index", redirects: redirects ?? undefined,
    seo: input.publicPolicy?.seo, slashlessRoot: input.slashlessRoot ?? false
  }) : undefined;
  const manifest: PublishedSiteManifest = {
    formatVersion: 1, siteId, publicationId, createdAt, routes, ...(redirects ? { redirects } : {}),
    ...(siteName !== undefined ? { siteName } : {}), ...(siteDescription !== undefined ? { siteDescription } : {}),
    ...(robotsPolicy !== undefined ? { robotsPolicy } : {}), ...(input.publicPolicyVersion !== undefined ? { publicPolicyVersion: input.publicPolicyVersion } : {}),
    ...(input.publicDomainVersion !== undefined ? { publicDomainVersion: input.publicDomainVersion } : {}),
    ...(input.siteStylesVersion !== undefined ? { siteStylesVersion: input.siteStylesVersion } : {}),
    ...(input.redirectVersion !== undefined ? { redirectVersion: input.redirectVersion } : {}),
    ...(input.publicPolicy !== undefined ? { publicPolicy: input.publicPolicy } : {}),
    ...(publicBaseUrl !== undefined ? { publicBaseUrl } : {}), ...(discoveryFiles ? { discoveryFiles } : {}),
    ...(cmsReleases ? { cmsReleases } : {}), ...(fontStylesheet ? { fontStylesheet } : {}), ...(pages ? { pages } : {})
  };
  const prepared = await writePublishedManifest(bucket, manifest, input.expectedVersion);
  const changedPaths = new Set(previousByPath.keys());
  for (const route of routes) {
    const old = previousByPath.get(route.path);
    if (old && old.digest === route.digest && old.contentSecurityPolicy === route.contentSecurityPolicy
      && old.noindex === route.noindex && JSON.stringify(old.embeds) === JSON.stringify(route.embeds)
      && JSON.stringify(old.forms) === JSON.stringify(route.forms)) changedPaths.delete(route.path);
    else changedPaths.add(route.path);
  }
  const oldRedirects = new Map(previous?.redirects?.map((redirect) => [redirect.fromPath, redirect.toPath]));
  const nextRedirects = new Map(redirects?.map((redirect) => [redirect.fromPath, redirect.toPath]));
  for (const [path, destination] of oldRedirects) if (nextRedirects.get(path) !== destination) changedPaths.add(path);
  for (const [path, destination] of nextRedirects) if (oldRedirects.get(path) !== destination) changedPaths.add(path);
  return { ...prepared, artifacts, routes, changedPaths: [...changedPaths].sort(), redirectedPaths: [...redirectedRoutePaths(routes, redirects ?? undefined)] };
}

function xmlEscape(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]!);
}

function localePathIdentity(locale: string, path: string): string {
  const localePrefix = `/${locale.split("-")[0]!.toLowerCase()}`;
  return path === localePrefix ? "/" : path.startsWith(`${localePrefix}/`) ? path.slice(localePrefix.length) : path;
}

/** 1行の文。リンクの書式を壊す文字（[ ] ( ) \\）と、行頭で見出し・引用・箇条書きになる記号だけをエスケープする。 */
function markdownText(value: string): string {
  const source = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, " ");
  return source.replace(/\s+/gu, " ").trim().replace(/[\\\[\]()]/gu, "\\$&").replace(/^([#>*+-])/u, "\\$1");
}

const DAY_LABELS: Record<string, string> = { Monday: "月", Tuesday: "火", Wednesday: "水", Thursday: "木", Friday: "金", Saturday: "土", Sunday: "日" };
/**
 * llms.txt（https://llmstxt.org）。サイトの要約（`>`）、基本情報（公開設定の事業所と SNS）、ページを言語×種類（固定ページ・CMS のコレクション）ごとの節に並べる。
 * 値は公開設定と各ページの題名・説明だけから作り、本文は読み直さない。
 */
function llmsText(routes: readonly PublishedRoute[], absolute: (route: PublishedRoute) => string,
  input: { readonly siteName: string; readonly siteDescription: string; readonly seo?: ManagedSiteSeoSettings | undefined }): string {
  const lines = [`# ${markdownText(input.siteName || "Site")}`];
  const summary = markdownText(input.siteDescription);
  if (summary) lines.push("", `> ${summary}`);
  const business = input.seo?.localBusiness, sameAs = input.seo?.organization?.sameAs ?? [];
  const facts: string[] = [];
  if (business) {
    const { postalCode, addressRegion, addressLocality, streetAddress } = business.address;
    facts.push(`- 名称: ${markdownText(business.name)}`, `- 所在地: 〒${markdownText(postalCode)} ${markdownText(addressRegion + addressLocality + streetAddress)}`);
    if (business.access) facts.push(`- アクセス: ${markdownText(business.access)}`);
    if (business.openingHours.length) facts.push(`- 営業時間: ${business.openingHours.map(({ days, opens, closes }) =>
      `${days.length === 7 ? "毎日" : days.map((day) => DAY_LABELS[day]).join("・")} ${opens}〜${closes}`).join("、")}`);
    if (business.priceSummary) facts.push(`- 料金: ${markdownText(business.priceSummary)}`);
    if (business.maximumAttendeeCapacity) facts.push(`- 定員: 最大${business.maximumAttendeeCapacity}名`);
    if (business.telephone) facts.push(`- 電話: ${markdownText(business.telephone)}`);
    if (business.hasMap) facts.push(`- 地図: ${business.hasMap}`);
    facts.push(`- ウェブサイト: ${business.url}`);
  } else if (input.seo?.organization && (input.seo.organization.address || input.seo.organization.legalName || input.seo.organization.telephone)) {
    // 事業所の情報が無いサイト（会社など）は、組織の情報から基本情報を作る（#730）。
    const organization = input.seo.organization;
    facts.push(`- 名称: ${markdownText(organization.legalName ?? organization.name)}`);
    if (organization.address) {
      const { postalCode, addressRegion, addressLocality, streetAddress } = organization.address;
      facts.push(`- 所在地: 〒${markdownText(postalCode)} ${markdownText(addressRegion + addressLocality + streetAddress)}`);
    }
    if (organization.telephone) facts.push(`- 電話: ${markdownText(organization.telephone)}`);
    facts.push(`- ウェブサイト: ${organization.url}`);
  }
  if (sameAs.length) facts.push(`- SNS: ${sameAs.join(" ")}`);
  if (facts.length) lines.push("", "## 基本情報", "", ...facts);
  // 言語ごとに、固定ページを先に、CMS のコレクションをその後に並べる。節の順は route の出現順。
  const sections = new Map<string, string[]>();
  const english = (locale: string) => locale.toLowerCase().startsWith("en");
  for (const route of routes) {
    const kind = route.collection ?? (english(route.locale) ? "Pages" : "ページ");
    const heading = `${kind}${english(route.locale) ? " (English)" : ""}`;
    const key = `${route.locale}\u0000${route.collection ? 1 : 0}\u0000${heading}`;
    const line = `- [${markdownText(route.title || route.path)}](${absolute(route)})${route.description ? `: ${markdownText(route.description)}` : ""}`;
    sections.set(key, [...(sections.get(key) ?? []), line]);
  }
  const order = [...sections.keys()].sort((a, b) => {
    const [la, ca] = a.split("\u0000"), [lb, cb] = b.split("\u0000");
    return Number(english(la!)) - Number(english(lb!)) || la!.localeCompare(lb!) || Number(ca) - Number(cb);
  });
  // 見出しはリンクにならないので、改行と制御文字だけを除く。
  const heading = (value: string) => value.replace(/[\u0000-\u001f\u007f\s]+/gu, " ").trim();
  for (const key of order) lines.push("", `## ${heading(key.split("\u0000")[2]!)}`, "", ...sections.get(key)!);
  return lines.join("\n");
}

async function createDiscoveryFiles(bucket: PublishedSiteObjectStore, siteId: string, servedRoutes: readonly PublishedRoute[], input: {
  readonly publicBaseUrl: string; readonly siteName: string; readonly siteDescription: string; readonly robotsPolicy: "index" | "noindex";
  readonly slashlessRoot: boolean;
  readonly redirects?: readonly ManagedSiteRedirect[] | undefined;
  /** 公開設定の SEO。事業所（localBusiness）と SNS（organization.sameAs）を llms.txt の基本情報に使う。 */
  readonly seo?: ManagedSiteSeoSettings | undefined;
}): Promise<PublishedDiscoveryFile[]> {
  const redirected = redirectedRoutePaths(servedRoutes, input.redirects);
  const allRoutes = servedRoutes.filter(({ path }) => !redirected.has(path));
  let base: URL;
  try { base = new URL(input.publicBaseUrl); } catch { throw new Error("invalid managed publication public base URL"); }
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) throw new Error("invalid managed publication public base URL");
  const routes = input.robotsPolicy === "noindex" ? [] : allRoutes.filter((route) => !route.noindex);
  const directory = base.href.endsWith("/") ? base.href : `${base.href}/`;
  const absolute = (route: PublishedRoute) => input.slashlessRoot && route.path === "/"
    ? base.href : new URL(route.path.replace(/^\//u, ""), directory).href;
  const groups = new Map<string, PublishedRoute[]>();
  for (const route of routes) {
    const key = localePathIdentity(route.locale, route.path);
    groups.set(key, [...(groups.get(key) ?? []), route]);
  }
  const sitemapEntries = routes.map((route) => {
    const alternatives = groups.get(localePathIdentity(route.locale, route.path)) ?? [];
    const languages = alternatives.length > 1 ? alternatives.map((other) =>
      `<xhtml:link rel="alternate" hreflang="${xmlEscape(other.locale.toLowerCase())}" href="${xmlEscape(absolute(other))}"/>`).join("") : "";
    const lastmod = route.lastModified && Number.isFinite(Date.parse(route.lastModified))
      ? `<lastmod>${xmlEscape(new Date(route.lastModified).toISOString())}</lastmod>` : "";
    return `<url><loc>${xmlEscape(absolute(route))}</loc>${lastmod}${languages}</url>`;
  }).join("");
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${sitemapEntries}</urlset>`;
  const robots = input.robotsPolicy === "noindex" ? "User-agent: *\nAllow: /\n"
    : `User-agent: *\nAllow: /\nSitemap: ${new URL("sitemap.xml", directory).href}\n`;
  const markdown = llmsText(routes, absolute, input);
  const bodies = new Map<string, { body: string; contentType: PublishedDiscoveryFile["contentType"] }>([
    ["/sitemap.xml", { body: sitemap, contentType: "application/xml; charset=utf-8" }],
    ["/robots.txt", { body: robots, contentType: "text/plain; charset=utf-8" }],
    ["/llms.txt", { body: markdown.slice(0, 900_000), contentType: "text/plain; charset=utf-8" }]
  ]);
  const files: PublishedDiscoveryFile[] = [];
  for (const path of DISCOVERY_PATHS) {
    const { body, contentType } = bodies.get(path)!;
    const digest = await sha256Text(body);
    const artifactKey = `managed-sites/${siteId}/artifacts/${digest}.${path.slice(1)}`;
    await putImmutable(bucket, artifactKey, body);
    files.push({ path, artifactKey, digest, contentType });
  }
  return files;
}
