import { cmsArray, cmsId, cmsItemKey, uniqueCmsKeys, type CmsField, type CmsItemRevision, type CmsProblem, type CmsSchema } from "./cms-v2-schema.js";
import type { CmsReleaseItemTimes } from "./cms-v2-release.js";
import { collectionDisplayText, isCollectionDisplayValueField, isIsoTimestamp } from "./collection-model.js";
import { cmsChoiceTemplateInput, cmsReaderFilterKind, cmsReaderFilterValue, cmsRefineNodeIds, cmsSortValue, isCmsBooleanFilter, isCmsChoiceFilter, parseCmsListRefine,
  repeatCmsChoiceTemplate, type CmsChoiceOption, type CmsPageListRefine, type CmsPageReaderFilter } from "./cms-list-refine.js";
import { cmsMapNodeIds, cmsMapPosition, parseCmsPageMap, type CmsPageListMap, type CmsPageMap } from "./cms-map.js";
import { parsePageDocument, type PageParseOptions } from "./document.js";
import { PROJECTED_NODE_LIMIT } from "./node-limits.js";
import { validatePagePath } from "./pages.js";
import type { AssetReference, BlockContracts, ElementNode, PageDocument, PageNode } from "./types.js";
import { fail, identifier, keys, localeCode, parseAssetReference, record, string } from "./validation-utils.js";
import { remapCarouselBinding } from "./carousel.js";

export const cmsBindingAttributes = ["title", "aria-label", "alt", "dateTime"] as const;
type BindingAttribute = typeof cmsBindingAttributes[number];
type MappingTarget = { readonly target: "text" | "image" | "link" | "rich-text" }
  | { readonly target: "attribute"; readonly attribute: BindingAttribute }
  | { readonly target: "detail-link"; readonly path: string };
export const cmsDatePatterns = ["YYYY/MM/DD", "YYYY/M/D", "YYYY.MM.DD", "YYYY-MM-DD", "YYYY年M月D日", "MMM D, YYYY", "D MMM YYYY"] as const;
export type CmsDatePattern = typeof cmsDatePatterns[number];
/** `datetime` 型を text に出すときの表示形式。`timeZone` は IANA 名で、省略は UTC。 */
export type CmsPageDateFormat = { readonly pattern: CmsDatePattern; readonly timeZone?: string };
/** `hideWhenEmpty` は true なら結び付けた要素、文字列ならその祖先の節点 ID の要素を、値が空のとき出さない。 */
export type CmsPageFieldBinding = { readonly nodeId: string; readonly fieldId: string; readonly format?: CmsPageDateFormat; readonly hideWhenEmpty?: true | string } & MappingTarget;
/** `equals` は値の一致、`includes` は参照・複数選択の値の配列が指定した ID を含むこと。どちらか一方だけを指定する。
 * `includes: { current: true }` は参照の field が、詳細で表示中の項目の ID を含むこと（同じ文書に `detail` が要る）。 */
export type CmsPageListFilter = { readonly fieldId: string; readonly equals: string } | { readonly fieldId: string; readonly includes: string | { readonly current: true } };
export type CmsPageListSearch = {
  readonly inputNodeId: string;
  readonly statusNodeId: string;
  readonly emptyNodeId: string;
  readonly fieldIds: readonly string[];
};
export type CmsPageListBinding = {
  readonly templateNodeId: string;
  readonly collectionId: string;
  readonly limit: number;
  /** true なら limit 件を先に表示し、残りを開閉できる「もっとみる」に入れる。残りの項目は一覧と同じ配置で並ぶ。 */
  readonly more?: true;
  /** 「もっとみる」の見た目と文字に使う、ページの要素の ID（more のときだけ）。その要素は元の位置には出さない。 */
  readonly moreButtonNodeId?: string;
  /** true なら、この一覧の項目が0件のときページを noindex にする（検索に出さず、sitemap からも外れる）。 */
  readonly noindexWhenEmpty?: true;
  readonly filter?: CmsPageListFilter;
  /** true なら、一覧と詳細が同じコレクションのとき、表示中の項目を一覧から外す。 */
  readonly excludeCurrent?: true;
  readonly order?: { readonly fieldId: string; readonly direction: "asc" | "desc" };
  /** 公開済みの一覧項目だけを、同じHTML上で絞り込む軽量検索。 */
  readonly search?: CmsPageListSearch;
  /** 読み手が操作する絞り込みと並べ替え。`search` と同じく、同じHTML上で動く。 */
  readonly refine?: CmsPageListRefine;
  /** 一覧の項目を地図に並べる。一覧は公開項目をすべて出す。 */
  readonly map?: CmsPageListMap;
  readonly fields: readonly CmsPageFieldBinding[];
  readonly references?: readonly CmsPageReferenceListBinding[];
};
/** Repeats a child template using the referenced items, in the field's stored order. */
export type CmsPageReferenceListBinding = {
  readonly templateNodeId: string;
  /** Reference field on the parent item; each referenced item is read from its target collection. */
  readonly fieldId: string;
  /** Field mappings use the referenced collection's field IDs. */
  readonly fields: readonly CmsPageFieldBinding[];
};
/** 詳細ページの head を項目の値にする。配列は field ID を順に見て、最初の空でない値を使う。 */
/** 記事の書き手。参照先の項目の題名を、構造化データの author にする。 */
export type CmsPageDetailAuthor = {
  /** 参照の field。複数の参照があれば先頭の項目を使う。 */
  readonly fieldId: string;
  /** 参照先が、この複数選択の field にこの選択肢を持てば Organization、持たなければ Person。省略時は Person。 */
  readonly organization?: { readonly fieldId: string; readonly includes: string };
};
export type CmsPageDetailSeo = {
  readonly title?: readonly string[];
  /** title の先頭以外の field を使ったときだけ、後ろに付ける。 */
  readonly titleSuffix?: string;
  /** 題の書式。`{value}` を1つ含み、選んだ欄の値（titleSuffix を付けた後）で置き換える。例「{value}の記事｜サイト名」。 */
  readonly titleFormat?: string;
  readonly description?: readonly string[];
  /** 説明の書式。`{value}` を1つ含み、選んだ欄の値で置き換える。 */
  readonly descriptionFormat?: string;
  /** image 型の field。 */
  readonly image?: readonly string[];
  /** datetime 型の field。構造化データ（Article）の datePublished に使う。 */
  readonly datePublished?: readonly string[];
  /** datetime 型の field。構造化データ（Article）の dateModified に使う。値が無ければ datePublished と同じ。 */
  readonly dateModified?: readonly string[];
  readonly author?: CmsPageDetailAuthor;
};
/** CMS 詳細の項目から選んだ、構造化データ（Article）の日付と書き手。項目のデータだけから決まる。 */
export type CmsDetailArticle = {
  readonly datePublished?: string;
  readonly dateModified?: string;
  readonly author?: { readonly type: "Person" | "Organization"; readonly name: string };
};
export type CmsPageDetailBinding = {
  readonly collectionId: string;
  readonly slugFieldId: string;
  /** 項目の URL の親。省略時はページ自身のパス。 */
  readonly basePath?: string;
  readonly filter?: { readonly fieldId: string } & ({ readonly includes: string } | { readonly excludes: string });
  readonly seo?: CmsPageDetailSeo;
  /** 表示中の項目1件の地図。 */
  readonly map?: CmsPageMap;
  readonly fields: readonly CmsPageFieldBinding[];
  readonly references?: readonly CmsPageReferenceListBinding[];
};
export type CmsPageBindingsDocument = Pick<PageDocument, "siteId" | "pageId" | "locale"> & {
  readonly schemaVersion: 1;
  readonly lists: readonly CmsPageListBinding[];
  readonly detail?: CmsPageDetailBinding;
};
/**
 * 結び付けの解決が release から読んだもの。公開は、これを route の入力として記録し、次の公開で同じなら描かない。
 * `collection` はその collection の全項目（一覧の絞り込み・並び）、`slug` は詳細の項目の選択、`item` は1件（参照・itemId での選択）。
 */
export type CmsPageBindingRead = { readonly kind: "schema" } | { readonly kind: "collection"; readonly collectionId: string }
  | { readonly kind: "slug"; readonly collectionId: string; readonly fieldId: string; readonly slug: string }
  | { readonly kind: "item"; readonly collectionId: string; readonly itemId: string };
export type CmsPageBindingSource = { readonly schema: CmsSchema; readonly items: readonly (CmsItemRevision & CmsReleaseItemTimes)[];
  readonly onRead?: (read: CmsPageBindingRead) => void;
  /** 一覧に並べた項目（「もっとみる」で隠す項目を含む）。公開は一覧の更新日時に使う。 */
  readonly onList?: (items: readonly (CmsItemRevision & CmsReleaseItemTimes)[]) => void;
  /**
   * 項目の、この言語の詳細ページの path。null なら詳細ページが無く、詳細へリンクする（`detail-link` を持つ）一覧・参照の繰り返しに並べない。
   * 省略時と undefined（決められない）は並べる。
   */
  readonly itemDetailPath?: (item: CmsItemRevision) => string | null | undefined };
type Target = Pick<PageDocument, "siteId" | "pageId" | "locale">;
/** 詳細へリンクする結び付けなら、詳細ページの無い項目を除く関数（#780）。 */
function detailPageFilter(fields: readonly CmsPageFieldBinding[], itemDetailPath: CmsPageBindingSource["itemDetailPath"]) {
  return itemDetailPath && fields.some(({ target }) => target === "detail-link")
    ? (item: CmsItemRevision) => itemDetailPath(item) !== null : undefined;
}

export function matchesCmsPageDetailItem(detail: CmsPageDetailBinding, item: Pick<CmsItemRevision, "collectionId" | "values">): boolean {
  if (item.collectionId !== detail.collectionId) return false;
  const { filter } = detail;
  if (!filter) return true;
  const value = item.values[filter.fieldId];
  const options = Array.isArray(value) ? value : [];
  return "includes" in filter ? options.includes(filter.includes) : !options.includes(filter.excludes);
}

const LIMIT = 25;
/** 一覧が出せる公開項目の数。Studio の CMS が1サイトに持てる項目数（500）と同じ。 */
const LIST_ITEMS_LIMIT = 500;
/** 100件を超える一覧の検索に使う文字の合計。公開する HTML の大きさ（200万字まで）に収める。 */
const LARGE_LIST_SEARCH_TEXT = 500_000;
const NODE_LIMIT_MESSAGE = "一覧を展開するとページの要素が多すぎます。一覧の件数か、繰り返す要素の中の要素を減らしてください。";
export const CMS_PAGE_BINDINGS_MAX_BYTES = 64 * 1024;
const fieldText = new Set(["text", "longText", "slug", "datetime"]);
/** 作り手が決める並びに使える型。数値は大きさで、ほかは文字で並べる。 */
const orderable = (type: CmsField["type"] | undefined) => type !== undefined && (fieldText.has(type) || type === "number");
const textTags = new Set("div section article header footer main nav aside h1 h2 h3 h4 h5 h6 p span a li dt dd strong em b i small blockquote figure figcaption time".split(" "));
const listTags = new Set(["div", "article", "section", "li"]);
const richTextTags = new Set(["div", "article", "section"]);
const searchFieldTypes = new Set(["text", "longText", "richText", "select", "tags", "slug"]);
const searchMessageTags = new Set("div section article p span small aside".split(" "));
const choiceTemplateTags = new Set("label div li span p".split(" "));
/** 詳細の項目 URL の親になるパス。`basePath` があればそれ、なければページのパス。 */
export function cmsDetailBasePath(detail: Pick<CmsPageDetailBinding, "basePath"> | undefined, pagePath: string): string {
  return detail?.basePath ?? pagePath;
}
/**
 * 詳細の項目の本文（`target: "rich-text"`）を入れる要素の ID。結び付けを解決した後も同じ ID のまま残るので、公開時に本文の既定の組み方を当てられる。
 * 一覧のカードは繰り返しのたびに ID を作り直すため含めない。
 */
export function cmsRichTextContainerIds(bindings: Pick<CmsPageBindingsDocument, "detail">): string[] {
  return [...new Set((bindings.detail?.fields ?? []).filter(({ target }) => target === "rich-text").map(({ nodeId }) => nodeId))];
}
/** 項目 URL（親パス + `/{slug}`）を作れない親パスなら true。 */
export function cmsDetailBaseInvalid(basePath: string): boolean {
  return basePath === "/" || basePath === "/cms" || basePath.startsWith("/cms/") || validatePagePath(basePath + "/item") !== null;
}
const validSlug = /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/u;

function dateFormat(input: unknown, path: string): CmsPageDateFormat {
  const source = record(input, path);
  keys(source, ["pattern", "timeZone"], path);
  if (!cmsDatePatterns.includes(source.pattern as CmsDatePattern)) fail(path + ".pattern", "unsupported date pattern");
  if (source.timeZone === undefined) return { pattern: source.pattern as CmsDatePattern };
  const timeZone = string(source.timeZone, path + ".timeZone", 64);
  try { new Intl.DateTimeFormat(undefined, { timeZone }); } catch { fail(path + ".timeZone", "unsupported time zone"); }
  return { pattern: source.pattern as CmsDatePattern, timeZone };
}

const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 日時を指定の時間帯で整形する。日時として読めない値は呼び出し側が元の文字列のまま出す。 */
function formatDate(value: string, format: CmsPageDateFormat): string | undefined {
  const time = Date.parse(value);
  if (Number.isNaN(time)) return undefined;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: format.timeZone ?? "UTC", year: "numeric", month: "numeric", day: "numeric" }).formatToParts(time);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  const y = String(part("year")), m = part("month"), d = part("day"), two = (n: number) => String(n).padStart(2, "0");
  switch (format.pattern) {
    case "YYYY/MM/DD": return y + "/" + two(m) + "/" + two(d);
    case "YYYY/M/D": return y + "/" + m + "/" + d;
    case "YYYY.MM.DD": return y + "." + two(m) + "." + two(d);
    case "YYYY-MM-DD": return y + "-" + two(m) + "-" + two(d);
    case "YYYY年M月D日": return y + "年" + m + "月" + d + "日";
    case "MMM D, YYYY": return monthNames[m - 1] + " " + d + ", " + y;
    case "D MMM YYYY": return d + " " + monthNames[m - 1] + " " + y;
  }
}

function fieldBindings(input: unknown, path: string): CmsPageFieldBinding[] {
  const bindings = cmsArray(input, path, 80).map((entry, index): CmsPageFieldBinding => {
    const at = path + "[" + index + "]", value = record(entry, at);
    keys(value, ["nodeId", "fieldId", "target", "hideWhenEmpty", ...(value.target === "text" ? ["format"] : value.target === "attribute" ? ["attribute"] : value.target === "detail-link" ? ["path"] : [])], at);
    const hide = value.hideWhenEmpty;
    if (hide !== undefined && hide !== true) identifier(hide, at + ".hideWhenEmpty");
    const base = { nodeId: identifier(value.nodeId, at + ".nodeId"), fieldId: cmsId(value.fieldId, at + ".fieldId"),
      ...(value.format === undefined ? {} : { format: dateFormat(value.format, at + ".format") }),
      ...(hide === undefined ? {} : { hideWhenEmpty: hide as true | string }) };
    if (value.target === "text" || value.target === "image" || value.target === "link" || value.target === "rich-text") return { ...base, target: value.target };
    if (value.target === "attribute") {
      if (!cmsBindingAttributes.includes(value.attribute as BindingAttribute)) fail(at + ".attribute", "unsupported CMS attribute");
      return { ...base, target: value.target, attribute: value.attribute as BindingAttribute };
    }
    if (value.target === "detail-link") {
      const path = string(value.path, at + ".path", 200);
      if (path === "/" || validatePagePath(path + "/item") !== null) fail(at + ".path", "invalid detail page path");
      return { ...base, target: value.target, path };
    }
    return fail(at + ".target", "unsupported CMS binding target");
  });
  uniqueCmsKeys(bindings.map((binding) => binding.nodeId + "/" + (binding.target === "attribute" ? binding.attribute : binding.target === "detail-link" ? "link" : binding.target)), path);
  return bindings;
}

function referenceListBindings(input: unknown, path: string): CmsPageReferenceListBinding[] {
  return cmsArray(input, path, 12).map((entry, index): CmsPageReferenceListBinding => {
    const at = path + "[" + index + "]", value = record(entry, at);
    keys(value, ["templateNodeId", "fieldId", "fields"], at);
    return { templateNodeId: identifier(value.templateNodeId, at + ".templateNodeId"), fieldId: cmsId(value.fieldId, at + ".fieldId"),
      fields: fieldBindings(value.fields, at + ".fields") };
  });
}

function parseDetailSeo(input: unknown, path: string): CmsPageDetailSeo {
  const source = record(input, path);
  keys(source, ["title", "titleSuffix", "titleFormat", "description", "descriptionFormat", "image", "datePublished", "dateModified", "author"], path);
  const ids = (value: unknown, at: string) => {
    const list = cmsArray(value, at, 4).map((id, index) => cmsId(id, at + "[" + index + "]"));
    if (!list.length || new Set(list).size !== list.length) fail(at, "expected 1 to 4 distinct field IDs");
    return list;
  };
  const title = source.title === undefined ? undefined : ids(source.title, path + ".title");
  const description = source.description === undefined ? undefined : ids(source.description, path + ".description");
  const image = source.image === undefined ? undefined : ids(source.image, path + ".image");
  const datePublished = source.datePublished === undefined ? undefined : ids(source.datePublished, path + ".datePublished");
  const dateModified = source.dateModified === undefined ? undefined : ids(source.dateModified, path + ".dateModified");
  let author: CmsPageDetailAuthor | undefined;
  if (source.author !== undefined) {
    const at = path + ".author", value = record(source.author, at);
    keys(value, ["fieldId", "organization"], at);
    let organization: CmsPageDetailAuthor["organization"];
    if (value.organization !== undefined) {
      const rule = record(value.organization, at + ".organization");
      keys(rule, ["fieldId", "includes"], at + ".organization");
      organization = { fieldId: cmsId(rule.fieldId, at + ".organization.fieldId"), includes: cmsId(rule.includes, at + ".organization.includes") };
    }
    author = { fieldId: cmsId(value.fieldId, at + ".fieldId"), ...(organization ? { organization } : {}) };
  }
  let titleSuffix: string | undefined;
  if (source.titleSuffix !== undefined) {
    titleSuffix = string(source.titleSuffix, path + ".titleSuffix", 60);
    if (!titleSuffix || /[\u0000-\u001f\u007f]/u.test(titleSuffix)) fail(path + ".titleSuffix", "invalid title suffix");
    if (!title || title.length < 2) fail(path + ".titleSuffix", "title suffix needs a title fallback field");
  }
  // 書式は `{value}` をちょうど1つ含む。値の差し込み先が無い書式や、欄の無い書式は受け付けない。
  const format = (value: unknown, at: string, max: number, fields: readonly string[] | undefined) => {
    const text = string(value, at, max);
    if (/[\u0000-\u001f\u007f]/u.test(text) || text.split("{value}").length !== 2) fail(at, "format needs exactly one {value}");
    if (!fields) fail(at, "format needs a field");
    return text;
  };
  const titleFormat = source.titleFormat === undefined ? undefined : format(source.titleFormat, path + ".titleFormat", 120, title);
  const descriptionFormat = source.descriptionFormat === undefined ? undefined : format(source.descriptionFormat, path + ".descriptionFormat", 300, description);
  if (!title && !description && !image && !datePublished && !dateModified && !author) fail(path, "SEO bindings are empty");
  return { ...(title ? { title } : {}), ...(titleSuffix === undefined ? {} : { titleSuffix }), ...(titleFormat === undefined ? {} : { titleFormat }),
    ...(description ? { description } : {}), ...(descriptionFormat === undefined ? {} : { descriptionFormat }), ...(image ? { image } : {}),
    ...(datePublished ? { datePublished } : {}), ...(dateModified ? { dateModified } : {}), ...(author ? { author } : {}) };
}

export function parseCmsPageBindings(input: unknown, target?: Target): CmsPageBindingsDocument {
  const path = "$bindings", value = record(input, path);
  keys(value, ["schemaVersion", "siteId", "pageId", "locale", "lists", "detail"], path);
  if (value.schemaVersion !== 1) fail(path + ".schemaVersion", "unsupported CMS page bindings version");
  const scope = { siteId: identifier(value.siteId, path + ".siteId"), pageId: identifier(value.pageId, path + ".pageId"), locale: localeCode(value.locale, path + ".locale") };
  if (target && (scope.siteId !== target.siteId || scope.pageId !== target.pageId || scope.locale !== target.locale)) fail(path, "CMS page binding scope mismatch");
  const lists = cmsArray(value.lists, path + ".lists", 12).map((entry, index): CmsPageListBinding => {
    const at = path + ".lists[" + index + "]", source = record(entry, at);
    keys(source, ["templateNodeId", "collectionId", "limit", "more", "moreButtonNodeId", "noindexWhenEmpty", "filter", "excludeCurrent", "order", "search", "refine", "map", "fields", "references"], at);
    const limit = source.limit;
    // 「もっとみる」の一覧の limit は1回に出す件数。検索・絞り込み・地図だけの一覧は全件を出す。
    const listLimit = source.more !== true && (source.search !== undefined || source.refine !== undefined || source.map !== undefined) ? LIST_ITEMS_LIMIT : LIMIT;
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > listLimit) fail(at + ".limit", "invalid CMS list limit");
    const value = { templateNodeId: identifier(source.templateNodeId, at + ".templateNodeId"), collectionId: cmsId(source.collectionId, at + ".collectionId"), limit,
      ...(source.more === undefined ? {} : source.more === true ? { more: true as const } : fail(at + ".more", "more must be true")),
      ...(source.moreButtonNodeId === undefined ? {} : { moreButtonNodeId: identifier(source.moreButtonNodeId, at + ".moreButtonNodeId") }),
      ...(source.noindexWhenEmpty === undefined ? {} : source.noindexWhenEmpty === true ? { noindexWhenEmpty: true as const } : fail(at + ".noindexWhenEmpty", "noindexWhenEmpty must be true")),
      fields: fieldBindings(source.fields, at + ".fields"), ...(source.references === undefined ? {} : { references: referenceListBindings(source.references, at + ".references") }) };
    if (source.excludeCurrent !== undefined && source.excludeCurrent !== true) fail(at + ".excludeCurrent", "excludeCurrent must be true");
    const filter = source.filter === undefined ? undefined : record(source.filter, at + ".filter");
    const order = source.order === undefined ? undefined : record(source.order, at + ".order");
    const search = source.search === undefined ? undefined : record(source.search, at + ".search");
    if (search) {
      keys(search, ["inputNodeId", "statusNodeId", "emptyNodeId", "fieldIds"], at + ".search");
    }
    if (filter) keys(filter, ["fieldId", "equals", "includes"], at + ".filter");
    if (filter && (filter.equals === undefined) === (filter.includes === undefined)) fail(at + ".filter", "filter needs exactly one of equals or includes");
    if (order) keys(order, ["fieldId", "direction"], at + ".order");
    if (order && order.direction !== "asc" && order.direction !== "desc") fail(at + ".order.direction", "invalid CMS order direction");
    let includes: string | { readonly current: true } | undefined;
    if (filter?.includes !== undefined) {
      if (typeof filter.includes === "object" && filter.includes !== null) {
        const current = record(filter.includes, at + ".filter.includes");
        keys(current, ["current"], at + ".filter.includes");
        if (current.current !== true) fail(at + ".filter.includes.current", "current must be true");
        includes = { current: true };
      } else includes = string(filter.includes, at + ".filter.includes", 2048);
    }
    const map = source.map === undefined ? undefined : parseCmsPageMap(source.map, at + ".map", true);
    const refine = source.refine === undefined ? undefined : parseCmsListRefine(source.refine, at + ".refine", map?.areaButtonNodeId !== undefined);
    if (refine) {
      if (search ? refine.statusNodeId !== undefined || refine.emptyNodeId !== undefined : refine.statusNodeId === undefined || refine.emptyNodeId === undefined) {
        fail(at + ".refine", "refine takes statusNodeId and emptyNodeId only without search");
      }
    }
    // 範囲で絞った後に元へ戻せるように、「すべて外す」を持つ一覧だけに置く。
    if (map?.areaButtonNodeId !== undefined && !refine?.clearNodeId) fail(at + ".map", "areaButtonNodeId needs refine.clearNodeId");
    const searchFieldIds = search ? cmsArray(search.fieldIds, at + ".search.fieldIds", 20)
      .map((fieldId, fieldIndex) => cmsId(fieldId, `${at}.search.fieldIds[${fieldIndex}]`)) : undefined;
    if (searchFieldIds && (!searchFieldIds.length || new Set(searchFieldIds).size !== searchFieldIds.length)) fail(at + ".search.fieldIds", "expected distinct search field IDs");
    return { ...value,
      ...(filter ? { filter: includes === undefined
        ? { fieldId: cmsId(filter.fieldId, at + ".filter.fieldId"), equals: string(filter.equals, at + ".filter.equals", 2048) }
        : { fieldId: cmsId(filter.fieldId, at + ".filter.fieldId"), includes } } : {}),
      ...(source.excludeCurrent ? { excludeCurrent: true as const } : {}),
      ...(order ? { order: { fieldId: cmsId(order.fieldId, at + ".order.fieldId"), direction: order.direction as "asc" | "desc" } } : {}),
      ...(search && searchFieldIds ? { search: { inputNodeId: identifier(search.inputNodeId, at + ".search.inputNodeId"),
        statusNodeId: identifier(search.statusNodeId, at + ".search.statusNodeId"), emptyNodeId: identifier(search.emptyNodeId, at + ".search.emptyNodeId"),
        fieldIds: searchFieldIds } } : {}),
      ...(refine ? { refine } : {}),
      ...(map ? { map } : {}) };
  });
  const detail = value.detail === undefined ? undefined : record(value.detail, path + ".detail");
  if (detail) keys(detail, ["collectionId", "slugFieldId", "basePath", "filter", "seo", "map", "fields", "references"], path + ".detail");
  const basePath = detail?.basePath === undefined ? undefined : string(detail.basePath, path + ".detail.basePath", 200);
  if (basePath !== undefined && cmsDetailBaseInvalid(basePath)) fail(path + ".detail.basePath", "invalid CMS detail base path");
  const detailFilterPath = path + ".detail.filter";
  const detailFilter = detail?.filter === undefined ? undefined : record(detail.filter, detailFilterPath);
  if (detailFilter) {
    keys(detailFilter, ["fieldId", "includes", "excludes"], detailFilterPath);
    if ((detailFilter.includes === undefined) === (detailFilter.excludes === undefined)) fail(detailFilterPath, "filter needs exactly one of includes or excludes");
  }
  const document: CmsPageBindingsDocument = { schemaVersion: 1, ...scope, lists, ...(detail ? { detail: {
    collectionId: cmsId(detail.collectionId, path + ".detail.collectionId"),
    slugFieldId: cmsId(detail.slugFieldId, path + ".detail.slugFieldId"), ...(basePath === undefined ? {} : { basePath }),
    ...(detailFilter ? { filter: { fieldId: cmsId(detailFilter.fieldId, detailFilterPath + ".fieldId"), ...(detailFilter.includes === undefined
      ? { excludes: cmsId(detailFilter.excludes, detailFilterPath + ".excludes") }
      : { includes: cmsId(detailFilter.includes, detailFilterPath + ".includes") }) } } : {}),
    ...(detail.seo === undefined ? {} : { seo: parseDetailSeo(detail.seo, path + ".detail.seo") }),
    ...(detail.map === undefined ? {} : { map: parseCmsPageMap(detail.map, path + ".detail.map", false) }), fields: fieldBindings(detail.fields, path + ".detail.fields"),
    ...(detail.references === undefined ? {} : { references: referenceListBindings(detail.references, path + ".detail.references") })
  } } : {}) };
  uniqueCmsKeys([...lists.map(({ templateNodeId }) => templateNodeId), ...lists.flatMap(({ references }) => references?.map(({ templateNodeId }) => templateNodeId) ?? []),
    ...(document.detail?.references?.map(({ templateNodeId }) => templateNodeId) ?? [])], path + ".templates");
  uniqueCmsKeys([...lists.flatMap(({ search, refine, map }) => [...(search ? [search.inputNodeId, search.statusNodeId, search.emptyNodeId] : []),
    ...(refine ? cmsRefineNodeIds(refine) : []), ...(map ? cmsMapNodeIds(map) : [])]), ...(document.detail?.map ? [document.detail.map.frameNodeId] : [])], path + ".searchNodes");
  if (new TextEncoder().encode(JSON.stringify(document)).byteLength > CMS_PAGE_BINDINGS_MAX_BYTES) fail(path, "CMS page bindings are too large");
  return document;
}

function elementIndex(body: readonly PageNode[], templateIds: Set<string>, parentTemplate?: string,
  index = new Map<string, { node: ElementNode; template?: string; parentTemplate?: string; nested?: true }>()) {
  for (const node of body) {
    if (node.type !== "element") continue;
    const root = templateIds.has(node.id), template = root ? node.id : parentTemplate;
    index.set(node.id, { node, ...(template ? { template } : {}), ...(parentTemplate ? { parentTemplate } : {}), ...(root && parentTemplate ? { nested: true } : {}) });
    elementIndex(node.children, templateIds, template, index);
  }
  return index;
}

export function cmsPageFieldMatches(field: CmsField, binding: Pick<CmsPageFieldBinding, "target"> & { readonly attribute?: BindingAttribute }): boolean {
  if (binding.target === "image") return field.type === "image";
  if (binding.target === "link") return field.type === "url";
  if (binding.target === "rich-text") return field.type === "richText";
  if (binding.target === "detail-link") return field.type === "slug";
  if (binding.attribute === "dateTime") return field.type === "datetime";
  return fieldText.has(field.type) || binding.target === "text" && (field.type === "url" || isCollectionDisplayValueField(field));
}

function validMappingNode(node: ElementNode, binding: CmsPageFieldBinding): boolean {
  if (node.embed || node.icon) return false;
  if (binding.target === "text") return textTags.has(node.tag) && node.children.every((child) => child.type === "text");
  if (binding.target === "image") return node.tag === "img";
  // 本文は段落や見出しを含むため、区切りの要素の中身にします。元の中身は仮の文字だけにします。
  if (binding.target === "rich-text") return richTextTags.has(node.tag) && node.children.every((child) => child.type === "text");
  if (binding.target === "link" || binding.target === "detail-link") return node.tag === "a";
  if (binding.target === "attribute" && binding.attribute === "alt") return node.tag === "img";
  if (binding.target === "attribute" && binding.attribute === "dateTime") return node.tag === "time";
  return true;
}

function containsNode(node: ElementNode, id: string): boolean {
  return node.id === id || node.children.some((child) => child.type === "element" && containsNode(child, id));
}

function emptyValue(value: unknown): boolean {
  return value === null || value === undefined || typeof value === "string" && value.trim() === "" || Array.isArray(value) && value.length === 0;
}

function repeatable(node: ElementNode): boolean {
  return node.tag !== "form" && node.attrs?.id === undefined && node.children.every((child) => child.type === "text" || child.type === "element" && repeatable(child));
}

function findElement(nodes: readonly PageNode[], id: string): ElementNode | undefined {
  for (const node of nodes) {
    if (node.type !== "element") continue;
    if (node.id === id) return node;
    const found = findElement(node.children, id);
    if (found) return found;
  }
  return undefined;
}
function plainText(nodes: readonly PageNode[]): string {
  return nodes.map((node) => node.type === "text" ? node.text : node.type === "element" ? plainText(node.children) : "").join("");
}

/** Reports each broken reference with the page, collection and field it affects. */
export function cmsPageBindingProblems(page: PageDocument, bindings: CmsPageBindingsDocument, schema: CmsSchema): CmsProblem[] {
  if (schema.siteId !== page.siteId || bindings.siteId !== page.siteId || bindings.pageId !== page.pageId || bindings.locale !== page.locale) fail("$bindings", "CMS page binding scope mismatch");
  const allReferences = [...bindings.lists.flatMap(({ references }) => references ?? []), ...(bindings.detail?.references ?? [])];
  const nodes = elementIndex(page.body, new Set([...bindings.lists.map(({ templateNodeId }) => templateNodeId), ...allReferences.map(({ templateNodeId }) => templateNodeId)]));
  const problems: CmsProblem[] = [];
  const moreButtonRoots = bindings.lists.flatMap(({ moreButtonNodeId }) => {
    const button = moreButtonNodeId && nodes.get(moreButtonNodeId)?.node;
    return button ? [button] : [];
  });
  const searchReservedNodes = new Set([
    ...bindings.lists.map(({ templateNodeId }) => templateNodeId),
    ...(bindings.detail?.fields.map(({ nodeId }) => nodeId) ?? [])
  ]);
  const allTemplates = [...bindings.lists, ...allReferences].map(({ templateNodeId }) => templateNodeId);
  /** 地図の枠と範囲のボタンは、繰り返しの外にあり、ほかの結び付けに使っていないもの。 */
  function checkMap(map: CmsPageListMap, field: (id: string) => CmsField | undefined, problem: (message: string, fieldId?: string) => void) {
    // 一覧と詳細の両方で使う。詳細の枠は、ほかの一覧の繰り返しの中にも置けない。
    for (const id of cmsMapNodeIds(map)) {
      const entry = nodes.get(id);
      if (!entry || entry.template !== undefined || allTemplates.some((template) => containsNode(entry.node, template))
        || searchReservedNodes.has(id) || moreButtonRoots.some((button) => button.id === id || containsNode(button, id))) {
        problem("地図の要素は、繰り返す要素の外にあり、ほかの結び付けに使っていないものを指定してください。（" + id + "）");
      }
    }
    const frame = nodes.get(map.frameNodeId)?.node;
    if (!frame || frame.tag !== "div" && frame.tag !== "section" || frame.children.length) problem("地図の枠には、中身の無い div か section を指定してください。");
    if (map.areaButtonNodeId !== undefined) {
      const button = nodes.get(map.areaButtonNodeId)?.node;
      if (button?.tag !== "button" || button.attrs?.type !== "button") problem("地図の範囲で絞る要素には、type=button のボタンを指定してください。");
    }
    if (field(map.fieldId)?.type !== "location") problem("地図には位置のフィールドを指定してください。", map.fieldId);
  }
  function checkRefine(refine: CmsPageListRefine, field: (id: string) => CmsField | undefined,
    problem: (message: string, fieldId?: string) => void) {
    // 条件の要素は、繰り返しの外にあり、ほかの結び付けや「もっとみる」と重ならない。
    for (const id of cmsRefineNodeIds(refine)) {
      const entry = nodes.get(id);
      if (!entry || entry.template !== undefined || allTemplates.some((template) => containsNode(entry.node, template))
        || searchReservedNodes.has(id) || moreButtonRoots.some((button) => button.id === id || containsNode(button, id))) {
        problem("絞り込みと並べ替えの要素は、繰り返す要素の外にあり、ほかの結び付けに使っていないものを指定してください。（" + id + "）");
      }
    }
    const node = (id: string) => nodes.get(id)?.node;
    const inputOf = (id: string, type: string) => { const found = node(id); return found?.tag === "input" && found.attrs?.type === type ? found : undefined; };
    const template = (id: string, types: readonly string[]) => {
      const found = node(id), input = found && choiceTemplateTags.has(found.tag) ? cmsChoiceTemplateInput(found) : undefined;
      return !!input && types.includes(String(input.attrs?.type));
    };
    for (const filter of refine.filters) {
      const definition = field(filter.fieldId), kind = cmsReaderFilterKind(definition?.type);
      if (isCmsChoiceFilter(filter)) {
        if (kind !== "choice") problem("選択肢で絞り込めるのは、選択・タグ・参照のフィールドです。", filter.fieldId);
        if (!template(filter.templateNodeId, ["checkbox", "radio"])) problem("選択肢の見本には、name の無いチェックボックスかラジオを1つと文字を持つ要素を指定してください。", filter.fieldId);
      } else if (isCmsBooleanFilter(filter)) {
        if (kind !== "boolean") problem("この絞り込みは、はい/いいえのフィールドだけで使えます。", filter.fieldId);
        const input = inputOf(filter.inputNodeId, "checkbox");
        if (!input || input.attrs?.name !== undefined) problem("はい/いいえの絞り込みには、name の無いチェックボックスを指定してください。", filter.fieldId);
      } else {
        if (kind !== "range") problem("範囲で絞り込めるのは、数値と日時のフィールドです。", filter.fieldId);
        const type = definition?.type === "datetime" ? "date" : "number";
        for (const id of [filter.minNodeId, filter.maxNodeId]) {
          if (id !== undefined && !inputOf(id, type)) problem(type === "date" ? "日時の範囲には、日付の入力欄を指定してください。" : "数値の範囲には、数値の入力欄を指定してください。", filter.fieldId);
        }
        if (filter.timeZone !== undefined && definition?.type !== "datetime") problem("時間帯は日時の絞り込みにだけ指定します。", filter.fieldId);
      }
    }
    if (refine.sort) {
      if (!template(refine.sort.templateNodeId, ["radio"])) problem("並べ替えの見本には、name の無いラジオを1つと文字を持つ要素を指定してください。");
      for (const { fieldId } of refine.sort.options.slice(1)) if (!orderable(field(fieldId!)?.type)) problem("このフィールドは並べ替えに使えません。", fieldId);
    }
    if (refine.clearNodeId !== undefined) {
      const button = node(refine.clearNodeId);
      if (button?.tag !== "button" || button.attrs?.type !== "button") problem("条件を外すボタンには、type=button のボタンを指定してください。");
    }
    for (const id of [refine.statusNodeId, refine.emptyNodeId]) {
      const found = id === undefined ? undefined : node(id);
      if (id !== undefined && (!found || !searchMessageTags.has(found.tag) || found.children.some(({ type }) => type !== "text"))) {
        problem("件数と0件の表示には、単純なテキスト要素を指定してください。");
      }
    }
  }
  function check(source: CmsPageListBinding | CmsPageDetailBinding, path: string) {
    const collection = schema.collections.find(({ id }) => id === source.collectionId);
    const problem = (message: string, fieldId?: string, collectionId = source.collectionId, problemPath = path) => problems.push({ code: "binding", message, path: problemPath, pageId: page.pageId, locale: page.locale,
      collectionId, ...(fieldId === undefined ? {} : { fieldId }) });
    if (!collection) { problem("結び付け先のコレクションがありません。"); return; }
    const field = (id: string) => collection.fields.find(({ fieldId }) => fieldId === id);
    const template = "templateNodeId" in source ? source.templateNodeId : undefined;
    if ("templateNodeId" in source) {
      const root = nodes.get(source.templateNodeId);
      if (!root || root.nested || !listTags.has(root.node.tag) || !repeatable(root.node)) problem("繰り返す要素とその内側の要素を確認してください。");
      if ("moreButtonNodeId" in source && source.moreButtonNodeId !== undefined) {
        const button = findElement(page.body, source.moreButtonNodeId);
        // 繰り返す要素の中の要素も、繰り返す要素を含む祖先も使えない（ボタンは元の位置から外すため、一覧ごと消える）。
        if (!button || root && findElement([root.node], source.moreButtonNodeId) || findElement([button], source.templateNodeId)) {
          problem("「もっとみる」の要素は、繰り返す要素の外にあるページの要素を指定してください。");
        }
      }
      if (source.filter) {
        const definition = field(source.filter.fieldId), { filter } = source;
        if ("includes" in filter) {
          if (!definition || definition.type !== "reference" && !(definition.type === "select" && definition.multiple)) problem("includes は参照または複数選択のフィールドだけで使えます。", filter.fieldId);
          else if (typeof filter.includes === "object") {
            if (!bindings.detail) problem("表示中の項目での絞り込みには詳細の結び付けが要ります。", filter.fieldId);
            else if (definition.type !== "reference" || definition.collectionId !== bindings.detail.collectionId) problem("表示中の項目で絞り込む参照の参照先が、詳細のコレクションと違います。", filter.fieldId);
          } else if (definition.type === "select" && !definition.options.some(({ id }) => id === filter.includes)) problem("絞り込みの選択肢がフィールドにありません。", filter.fieldId);
        } else if (!definition || !(fieldText.has(definition.type) || definition.type === "select" && !definition.multiple && definition.options.some(({ id }) => id === filter.equals))) {
          problem("このフィールドは絞り込みに使えません。", filter.fieldId);
        }
      }
      if (source.excludeCurrent) {
        if (!bindings.detail) problem("表示中の項目を除くには詳細の結び付けが要ります。");
        else if (bindings.detail.collectionId !== source.collectionId) problem("表示中の項目を除くには、一覧と詳細が同じコレクションである必要があります。");
      }
      if (source.order && !orderable(field(source.order.fieldId)?.type)) problem("このフィールドは並べ替えに使えません。", source.order.fieldId);
      if (source.search) {
        const { search } = source;
        const control = (id: string) => nodes.get(id);
        const input = control(search.inputNodeId), status = control(search.statusNodeId), empty = control(search.emptyNodeId);
        const outsideTemplate = (entry: ReturnType<typeof control>) => !!entry && entry.template === undefined
          && !containsNode(entry.node, source.templateNodeId);
        if (!outsideTemplate(input) || input!.node.tag !== "input" || input!.node.attrs?.type !== "search" || input!.node.children.length) {
          problem("検索入力は、繰り返す要素の外にある type=search の input を指定してください。", undefined, source.collectionId, path + ".search.inputNodeId");
        }
        for (const [name, entry] of [["statusNodeId", status], ["emptyNodeId", empty]] as const) {
          if (!outsideTemplate(entry) || !searchMessageTags.has(entry!.node.tag) || entry!.node.children.some(({ type }) => type !== "text")) {
            problem("検索の表示要素は、繰り返す要素の外にある単純なテキスト要素を指定してください。", undefined, source.collectionId, path + ".search." + name);
          }
        }
        for (const id of [search.inputNodeId, search.statusNodeId, search.emptyNodeId]) {
          if (searchReservedNodes.has(id) || moreButtonRoots.some((button) => button.id === id || containsNode(button, id))) problem("検索の要素は、他の結び付けや「もっとみる」と共用できません。", undefined, source.collectionId, path + ".search");
        }
        for (const fieldId of search.fieldIds) {
          const definition = field(fieldId);
          if (!definition || !searchFieldTypes.has(definition.type)) problem("このフィールドは一覧検索に使えません。", fieldId, source.collectionId, path + ".search.fieldIds");
        }
      }
      if (source.refine) checkRefine(source.refine, field, (message, fieldId) => problem(message, fieldId, source.collectionId, path + ".refine"));
      if (source.map) checkMap(source.map, field, (message, fieldId) => problem(message, fieldId, source.collectionId, path + ".map"));
    } else {
      if (source.map) checkMap(source.map, field, (message, fieldId) => problem(message, fieldId, source.collectionId, path + ".map"));
      if (collection.slugField !== source.slugFieldId || field(source.slugFieldId)?.type !== "slug") {
        problem("詳細 URL に使うスラッグのフィールドがありません。", source.slugFieldId);
      }
      const { filter } = source;
      if (filter) {
        const definition = field(filter.fieldId);
        const option = "includes" in filter ? filter.includes : filter.excludes;
        if (definition?.type !== "select" || !definition.multiple || !definition.options.some(({ id }) => id === option)) {
          problem("詳細の絞り込みには複数選択フィールドの有効な選択肢が必要です。", filter.fieldId);
        }
      }
    }
    if ("seo" in source && source.seo) {
      for (const [name, ids] of [["title", source.seo.title], ["description", source.seo.description], ["image", source.seo.image],
        ["date", source.seo.datePublished], ["date", source.seo.dateModified]] as const) {
        for (const id of ids ?? []) {
          const definition = field(id);
          if (!definition || (name === "image" ? definition.type !== "image" : name === "date" ? definition.type !== "datetime" : !fieldText.has(definition.type))) {
            problem("head に結び付けるフィールドがないか、型が一致しません。", id);
          }
        }
      }
      const { author } = source.seo;
      if (author) {
        const definition = field(author.fieldId);
        const target = definition?.type === "reference" ? schema.collections.find(({ id }) => id === definition.collectionId) : undefined;
        if (!target) problem("書き手には、項目を参照するフィールドが必要です。", author.fieldId);
        else if (author.organization) {
          const rule = author.organization, kind = target.fields.find(({ fieldId }) => fieldId === rule.fieldId);
          if (kind?.type !== "select" || !kind.multiple || !kind.options.some(({ id }) => id === rule.includes)) {
            problem("書き手の種別には、参照先の複数選択フィールドの有効な選択肢が必要です。", rule.fieldId, target.id);
          }
        }
      }
    }
    const checkFields = (fields: readonly CmsPageFieldBinding[], sourceCollection: CmsSchema["collections"][number], expectedTemplate: string | undefined,
      fieldPath: string) => fields.forEach((binding, index) => {
        const entry = nodes.get(binding.nodeId), definition = sourceCollection.fields.find(({ fieldId }) => fieldId === binding.fieldId);
        const fieldProblem = (message: string) => problem(message, binding.fieldId, sourceCollection.id, fieldPath + "[" + index + "]");
        if (!entry || entry.template !== expectedTemplate || !validMappingNode(entry.node, binding)) fieldProblem("結び付け先の要素または属性が無効です。");
        if (!definition || !cmsPageFieldMatches(definition, binding)) fieldProblem("結び付け先のフィールドがないか、型が一致しません。");
        if (binding.format && definition?.type !== "datetime") fieldProblem("日時の表示形式は日時のフィールドだけに指定できます。");
        if (typeof binding.hideWhenEmpty === "string") {
          const ancestor = nodes.get(binding.hideWhenEmpty);
          if (!ancestor || ancestor.template !== expectedTemplate || ancestor.node.id === expectedTemplate || !containsNode(ancestor.node, binding.nodeId)) {
            fieldProblem("空なら出さない祖先の要素が無効です。");
          }
        }
      });
    checkFields(source.fields, collection, template, path + ".fields");
    for (const [index, reference] of (source.references ?? []).entries()) {
      const referencePath = path + ".references[" + index + "]", root = nodes.get(reference.templateNodeId);
      if (!root || root.template !== reference.templateNodeId || root.parentTemplate !== template || !listTags.has(root.node.tag) || !repeatable(root.node)) {
        problem("参照先を繰り返す要素とその内側の要素を確認してください。", reference.fieldId, collection.id, referencePath);
      }
      const referenceField = field(reference.fieldId);
      if (!referenceField || referenceField.type !== "reference") {
        problem("参照先を繰り返すフィールドは参照型である必要があります。", reference.fieldId, collection.id, referencePath);
        continue;
      }
      const targetCollection = schema.collections.find(({ id }) => id === referenceField.collectionId);
      if (!targetCollection) {
        problem("参照先のコレクションがありません。", reference.fieldId, collection.id, referencePath);
        continue;
      }
      checkFields(reference.fields, targetCollection, reference.templateNodeId, referencePath + ".fields");
    }
  }
  bindings.lists.forEach((list, index) => check(list, "$bindings.lists[" + index + "]"));
  // 条件の要素どうし（検索の要素を含む）は入れ子にできない。選択肢の見本を複製すると、中の別の要素が壊れる。
  const controls = bindings.lists.flatMap((list, index) => [...(list.search ? [list.search.inputNodeId, list.search.statusNodeId, list.search.emptyNodeId] : []),
    ...(list.refine ? cmsRefineNodeIds(list.refine) : []), ...(list.map ? cmsMapNodeIds(list.map) : [])].map((id) => ({ id, index, list })));
  for (const { id, index, list } of controls) {
    const node = nodes.get(id)?.node;
    if (list.refine && node && controls.some((other) => other.id !== id && containsNode(node, other.id))) {
      problems.push({ code: "binding", message: "絞り込みと並べ替えの要素は、ほかの条件の要素を含められません。（" + id + "）", path: "$bindings.lists[" + index + "].refine",
        pageId: page.pageId, locale: page.locale, collectionId: list.collectionId });
    }
  }
  if (bindings.detail) check(bindings.detail, "$bindings.detail");
  return problems;
}

export type DetailSelection = { readonly slug: string } | { readonly itemId: string };
/** richText の値を要素へ変える処理は、HTML の解析と許可する要素を持つ host が渡します。ID は `newId` で作ります。 */
export type CmsRichTextProjection = (value: string, newId: () => string) => PageNode[];
export type CmsImageOrigin = { readonly collectionId: string; readonly itemId: string; readonly fieldId: string; readonly alt: string };

type ProjectionOptions = { readonly detail?: DetailSelection; readonly blocks?: BlockContracts; readonly page?: PageParseOptions;
  readonly richText?: CmsRichTextProjection;
  /** 繰り返しを表示するエディターで、描画した要素から編集対象の要素に戻す。 */
  readonly onRepeatedNode?: (renderedId: string, templateId: string) => void;
  readonly onBoundImage?: (renderedId: string, origin: CmsImageOrigin) => void;
  /** richText の値の文字だけ。本文の冒頭の抜粋に使う。無ければ長文の field から抜粋する。 */
  readonly richTextText?: (value: string) => string; readonly listItemRevisions?: readonly Pick<CmsItemRevision, "collectionId" | "itemId" | "revision">[] };

function listItems(list: CmsPageListBinding, items: readonly CmsItemRevision[], schema: CmsSchema, current?: CmsItemRevision,
  source?: Pick<CmsPageBindingSource, "onRead" | "itemDetailPath">): CmsItemRevision[] {
  const { filter } = list;
  const currentFilter = !!filter && "includes" in filter && typeof filter.includes === "object";
  // 表示中の項目が要る一覧は、詳細が無ければ何も出さない（保存時の検証で通常は起きない）。
  if (!current && (currentFilter || list.excludeCurrent)) return [];
  source?.onRead?.({ kind: "collection", collectionId: list.collectionId });
  // 件数の上限・「もっとみる」・0件の noindex は、詳細ページの無い項目を除いた後の項目に掛かる。
  const linked = detailPageFilter(list.fields, source?.itemDetailPath);
  const selected = items.filter((item) => {
    if (item.collectionId !== list.collectionId) return false;
    if (list.excludeCurrent && current && item.itemId === current.itemId) return false;
    if (linked && !linked(item)) return false;
    if (!filter) return true;
    const value = item.values[filter.fieldId];
    if ("includes" in filter) return Array.isArray(value) && value.includes(typeof filter.includes === "object" ? current!.itemId : filter.includes);
    return value === filter.equals || Array.isArray(value) && value.length === 1 && value[0] === filter.equals;
  });
  const { order } = list;
  const complete = !!(list.search || list.refine || list.map);
  const itemLimit = complete || list.more ? LIST_ITEMS_LIMIT : list.limit;
  if (complete && selected.length > LIST_ITEMS_LIMIT) fail("$bindings.lists", `検索・絞り込み・地図の対象は${LIST_ITEMS_LIMIT}件までです。公開項目を絞り込んでください。`);
  if (list.more && selected.length > LIST_ITEMS_LIMIT) fail("$bindings.lists", `show-more list exceeds ${LIST_ITEMS_LIMIT} items`);
  if (!order) return selected.slice(0, itemLimit);
  const type = schema.collections.find(({ id }) => id === list.collectionId)?.fields.find(({ fieldId }) => fieldId === order.fieldId)?.type;
  // 値の無い項目は、向きによらず後ろに並べる。
  const sortable = (value: unknown): value is string | number => type === "number" ? typeof value === "number" : typeof value === "string";
  return selected.sort((a, b) => {
    const x = a.values[order.fieldId], y = b.values[order.fieldId];
    if (!sortable(x) || !sortable(y)) return Number(sortable(y)) - Number(sortable(x));
    const difference = type === "datetime" ? Math.sign(Date.parse(x as string) - Date.parse(y as string)) : x < y ? -1 : x > y ? 1 : 0;
    return order.direction === "asc" ? difference : -difference;
  }).slice(0, itemLimit);
}

function applyMapping(node: ElementNode, binding: CmsPageFieldBinding, item: CmsItemRevision, richText: (value: string) => PageNode[],
  textNodes: (value: string) => PageNode[], field: CmsField | undefined, locale: string): void {
  const value = item.values[binding.fieldId];
  // 数値・はい/いいえ・位置は、値が無くても要素の仮の文字を残さない。
  if (binding.target === "text" && field && isCollectionDisplayValueField(field)) {
    const text = collectionDisplayText(field, value, locale);
    node.children = text ? [{ type: "text", text }] : [];
    return;
  }
  if (value === null || value === undefined) return;
  switch (binding.target) {
    case "image": {
      node.asset = parseAssetReference(value, "$binding.image");
      if (node.attrs) {
        delete node.attrs.src;
        delete node.attrs.srcSet;
      }
      return;
    }
    case "text": {
      const text = string(value, "$binding.text", 100000);
      const displayText = binding.format ? formatDate(text, binding.format) ?? text : text;
      node.children = field?.type === "longText" ? textNodes(displayText) : [{ type: "text", text: displayText }];
      return;
    }
    case "rich-text":
      node.children = value === "" ? [] : richText(string(value, "$binding.richText", 2_000_000));
      return;
    case "link":
      if (value === "") {
        if (node.attrs) {
          delete node.attrs.href;
          if (Object.keys(node.attrs).length === 0) delete node.attrs;
        }
        return;
      }
      (node.attrs ??= {}).href = string(value, "$binding.link", 2048);
      return;
    case "detail-link": {
      if (typeof value !== "string" || !validSlug.test(value) || validatePagePath(binding.path + "/" + value.toLowerCase()) !== null) fail("$binding.link", "invalid CMS detail link");
      (node.attrs ??= {}).href = binding.path + "/" + value;
      return;
    }
    case "attribute":
      (node.attrs ??= {})[binding.attribute] = string(value, "$binding.attribute", 2048);
  }
}

const oneLine = (value: string): string => value.replace(/[\u0000-\u001f\u007f\s]+/gu, " ").trim();
function clip(value: string, max: number): string {
  let result = "";
  for (const character of value) { if (result.length + character.length > max) break; result += character; }
  return result;
}
/** 検索結果とカードに出す説明の長さ。旧サイトと同じく約120字で切り、切ったことを「…」で示す。 */
const SUMMARY_LENGTH = 120;
function summary(value: string): string {
  const line = oneLine(value);
  const clipped = clip(line, SUMMARY_LENGTH);
  return clipped === line ? line : clip(line, SUMMARY_LENGTH - 1).trimEnd() + "…";
}
/** 項目の値から head の title・description・OG 画像を選ぶ。配列の先頭から、最初の空でない値を使う。 */
function seoHead(seo: CmsPageDetailSeo, item: CmsItemRevision): { title?: string; description?: string; image?: AssetReference } {
  const text = (ids: readonly string[] | undefined) => {
    for (const [index, id] of (ids ?? []).entries()) {
      const value = item.values[id];
      const line = typeof value === "string" ? oneLine(value) : "";
      if (line) return { index, line };
    }
    return undefined;
  };
  const title = text(seo.title), description = text(seo.description);
  const formatted = (format: string | undefined, value: string) => format ? format.replace("{value}", () => value) : value;
  let image: AssetReference | undefined;
  for (const id of seo.image ?? []) {
    const value = item.values[id];
    if (value !== null && value !== undefined && value !== "") { image = parseAssetReference(value, "$binding.seoImage"); break; }
  }
  return { ...(title ? { title: clip(formatted(seo.titleFormat, title.index > 0 && seo.titleSuffix ? title.line + seo.titleSuffix : title.line), 300) } : {}),
    ...(description ? { description: summary(formatted(seo.descriptionFormat, description.line)) } : {}), ...(image ? { image } : {}) };
}

function selectedDetailItem<T extends CmsItemRevision>(detail: CmsPageDetailBinding, items: readonly T[], selection: DetailSelection,
  onRead?: CmsPageBindingSource["onRead"]): T | undefined {
  onRead?.("slug" in selection ? { kind: "slug", collectionId: detail.collectionId, fieldId: detail.slugFieldId, slug: selection.slug }
    : { kind: "item", collectionId: detail.collectionId, itemId: selection.itemId });
  const matching = items.filter((item) => matchesCmsPageDetailItem(detail, item) && ("slug" in selection
    ? item.values[detail.slugFieldId] === selection.slug : item.itemId === selection.itemId));
  if (matching.length > 1) fail("$bindings.detail", "ambiguous CMS detail item");
  return matching[0];
}

/**
 * 公開する CMS 詳細の項目から、構造化データ（Article）の日付と書き手を選ぶ。日付の field は配列の先頭から最初に値のあるもの。
 * datePublished は日付の field、無ければ release の項目の初回公開の時刻。dateModified は内容の変更の時刻と日付の field の遅いほうで、
 * どちらも無ければ datePublished。
 * 書き手は参照先の項目の題名で、参照が空なら書き手は無い（公開側でサイトの組織にする）。
 */
export function cmsDetailArticle(bindings: CmsPageBindingsDocument, source: CmsPageBindingSource, selection: DetailSelection): CmsDetailArticle | undefined {
  const detail = bindings.detail, seo = detail?.seo;
  if (!detail) return undefined;
  const item = selectedDetailItem(detail, source.items, selection, source.onRead);
  if (!item) return undefined;
  const date = (ids: readonly string[] | undefined) => ids?.map((id) => item.values[id]).find(isIsoTimestamp);
  const later = (left: string | undefined, right: string | undefined) => !left || right && Date.parse(right) > Date.parse(left) ? right : left;
  // 公開日は編集者の日付の欄を優先し、無ければ初めて公開した時刻。更新日は、内容が変わって公開した時刻と編集者の更新日の欄の遅いほう。
  const datePublished = date(seo?.datePublished) ?? item.firstPublishedAt;
  const modified = later(item.contentModifiedAt, date(seo?.dateModified)) ?? datePublished;
  // 更新日は公開日より前にしない。
  const dateModified = modified && datePublished && Date.parse(modified) < Date.parse(datePublished) ? datePublished : modified;
  let author: CmsDetailArticle["author"];
  if (seo?.author) {
    source.onRead?.({ kind: "schema" });
    const field = source.schema.collections.find(({ id }) => id === item.collectionId)?.fields.find(({ fieldId }) => fieldId === seo.author!.fieldId);
    const value = item.values[seo.author.fieldId], ids = Array.isArray(value) ? value : [value];
    const referencedItem = (collectionId: string, itemId: string) => {
      source.onRead?.({ kind: "item", collectionId, itemId });
      return source.items.filter((entry) => entry.collectionId === collectionId && entry.itemId === itemId);
    };
    const referenced = field?.type === "reference" ? ids.flatMap((id) => typeof id === "string"
      ? referencedItem(field.collectionId, id) : [])[0] : undefined;
    const titleField = referenced ? source.schema.collections.find(({ id }) => id === referenced.collectionId)?.titleField : undefined;
    const title = referenced && titleField ? referenced.values[titleField] : undefined;
    const name = typeof title === "string" ? clip(oneLine(title), 300) : "";
    if (referenced && name) {
      const rule = seo.author.organization, kinds = rule ? referenced.values[rule.fieldId] : undefined;
      author = { type: rule && Array.isArray(kinds) && kinds.includes(rule.includes) ? "Organization" : "Person", name };
    }
  }
  const article = { ...(datePublished ? { datePublished } : {}), ...(dateModified ? { dateModified } : {}), ...(author ? { author } : {}) };
  return Object.keys(article).length ? article : undefined;
}

/** Composes renderer input using only the supplied release, or the individually authorized preview revisions. */
export function resolveCmsPageBindings(page: PageDocument, input: unknown, source: CmsPageBindingSource, options: ProjectionOptions = {}): PageDocument | null {
  const bindings = parseCmsPageBindings(input, page), { schema, items, onRead } = source;
  onRead?.({ kind: "schema" });
  const problems = cmsPageBindingProblems(page, bindings, schema);
  if (problems[0]) fail(problems[0].path ?? "$bindings", problems[0].message);
  if (items.some((item) => item.siteId !== page.siteId || item.locale !== page.locale || item.schemaRevision !== schema.schemaRevision)) fail("$bindings", "CMS item scope mismatch");
  const detail = bindings.detail, selection = options.detail;
  const detailItem = detail && selection ? selectedDetailItem(detail, items, selection, onRead) : undefined;
  if (detail && !detailItem) return null;
  const lists = new Map(bindings.lists.map((list) => [list.templateNodeId, list]));
  // 「もっとみる」の見た目に使う要素。開閉が無効なときも元の位置には出さない。
  const moreButtons = new Map(bindings.lists.flatMap((list) => list.moreButtonNodeId
    ? [[list.moreButtonNodeId, findElement(page.body, list.moreButtonNodeId)] as const] : []));
  const listItemRevisions = options.listItemRevisions;
  if (listItemRevisions) uniqueCmsKeys(listItemRevisions.map(({ collectionId, itemId, revision }) => `${cmsItemKey({ collectionId, itemId })}/${revision}`), "$bindings.listItemRevisions");
  const listItemsSource = listItemRevisions?.map(({ collectionId, itemId, revision }) => items.find((item) => item.collectionId === collectionId
    && item.itemId === itemId && item.revision === revision) ?? fail("$bindings.listItemRevisions", "CMS item scope mismatch")) ?? items;
  const fieldDefinitions = new Map(schema.collections.flatMap((collection) => collection.fields.map((field) => [`${collection.id}/${field.fieldId}`, field] as const)));
  /** 値が無いと扱う値。数値・はい/いいえ・位置は、ページに出す文字があるかで判断する（「いいえ」は空）。 */
  const boundValue = (item: CmsItemRevision, fieldId: string): unknown => {
    const field = fieldDefinitions.get(`${item.collectionId}/${fieldId}`);
    return field && isCollectionDisplayValueField(field) ? collectionDisplayText(field, item.values[fieldId], page.locale) : item.values[fieldId];
  };
  const titleFields = new Map(schema.collections.map((collection) => [collection.id, collection.titleField] as const));
  const itemTitle = (item: CmsItemRevision) => {
    const value = item.values[titleFields.get(item.collectionId) ?? ""];
    return typeof value === "string" ? clip(oneLine(value), 300) : "";
  };
  const itemsByKey = new Map(items.map((item) => [cmsItemKey(item), item] as const));
  // data-nw-cms-* は保存契約ではなく、検証済みの binding と公開 release からだけ作る公開用の印。文書の検証の後に足す。
  const marks = new Map<string, Record<string, string | boolean>>();
  const mark = (id: string, attrs: Record<string, string | boolean>) => marks.set(id, { ...marks.get(id), ...attrs });
  const choiceTemplates = new Map<string, { readonly list: CmsPageListBinding; readonly filter?: number }>();
  /** 地図の印の位置と名前。公開する版の値だけを出す（位置が無ければ印を出さない）。 */
  const mapPlace = (item: CmsItemRevision, fieldId: string): Record<string, string> | undefined => {
    const position = cmsMapPosition(item.values[fieldId]);
    return position ? { "data-nw-cms-map-position": position, "data-nw-cms-map-label": clip(itemTitle(item), 120) } : undefined;
  };
  if (detail?.map && detailItem) {
    const place = mapPlace(detailItem, detail.map.fieldId);
    mark(detail.map.frameNodeId, { "data-nw-cms-map": "detail", ...(place ?? { hidden: true }) });
  }
  for (const list of bindings.lists) {
    const scope = list.templateNodeId;
    if (list.map) {
      mark(list.map.frameNodeId, { "data-nw-cms-map": scope, hidden: true });
      if (list.map.areaButtonNodeId) mark(list.map.areaButtonNodeId, { "data-nw-cms-map-area": scope, hidden: true });
    }
    const statusNodeId = list.search?.statusNodeId ?? list.refine?.statusNodeId, emptyNodeId = list.search?.emptyNodeId ?? list.refine?.emptyNodeId;
    if (list.search) mark(list.search.inputNodeId, { "data-nw-cms-search-input": scope, disabled: true });
    if (statusNodeId) mark(statusNodeId, { "data-nw-cms-search-status": scope, hidden: true, role: "status", "aria-live": "polite" });
    if (emptyNodeId) mark(emptyNodeId, { "data-nw-cms-search-empty": scope, hidden: true });
    if (!list.refine) continue;
    const { filters, sort, clearNodeId } = list.refine;
    if (clearNodeId) mark(clearNodeId, { "data-nw-cms-filter-clear": scope, hidden: true });
    filters.forEach((filter, index) => {
      if (isCmsChoiceFilter(filter)) { choiceTemplates.set(filter.templateNodeId, { list, filter: index }); return; }
      const control = (id: string, kind: "boolean" | "min" | "max", param: string) => mark(id,
        { "data-nw-cms-filter": scope, "data-nw-cms-filter-kind": kind, "data-nw-cms-filter-index": String(index), "data-nw-cms-filter-param": param, disabled: true });
      if (isCmsBooleanFilter(filter)) control(filter.inputNodeId, "boolean", "f_" + filter.fieldId);
      else {
        if (filter.minNodeId) control(filter.minNodeId, "min", "min_" + filter.fieldId);
        if (filter.maxNodeId) control(filter.maxNodeId, "max", "max_" + filter.fieldId);
      }
    });
    if (sort) choiceTemplates.set(sort.templateNodeId, { list });
  }
  const collectionField = (collectionId: string, fieldId: string) => fieldDefinitions.get(`${collectionId}/${fieldId}`);
  const entriesByList = new Map<CmsPageListBinding, CmsItemRevision[]>();
  const listEntries = (list: CmsPageListBinding): CmsItemRevision[] => {
    let entries = entriesByList.get(list);
    if (!entries) entriesByList.set(list, entries = listItems(list, listItemsSource, schema, detailItem, source));
    return entries;
  };
  const english = page.locale.toLowerCase().startsWith("en");
  /** 選択肢の絞り込みの選択肢。一覧の項目にある値だけを、定義の順（select）か名前の順で出す。 */
  function filterOptions(list: CmsPageListBinding, filter: CmsPageReaderFilter): CmsChoiceOption[] {
    const definition = collectionField(list.collectionId, filter.fieldId)!;
    const used = new Set(listEntries(list).flatMap((item) => cmsReaderFilterValue("choice", item.values[filter.fieldId], () => undefined) as string[]));
    const byLabel = (options: CmsChoiceOption[]) => options.sort((left, right) => left.label.localeCompare(right.label, page.locale));
    if (definition.type === "select") return definition.options.filter(({ id }) => used.has(id)).map(({ id, label }) => ({ value: id, label }));
    if (definition.type === "tags") return byLabel([...used].map((value) => ({ value, label: value })));
    if (definition.type !== "reference") return [];
    return byLabel([...used].flatMap((itemId) => {
      onRead?.({ kind: "item", collectionId: definition.collectionId, itemId });
      const entry = itemsByKey.get(cmsItemKey({ collectionId: definition.collectionId, itemId }));
      const label = entry ? itemTitle(entry) : "";
      return label ? [{ value: itemId, label }] : [];
    }));
  }
  function choiceNodes(node: ElementNode, parent: ElementNode | undefined): PageNode[] {
    const { list, filter: index } = choiceTemplates.get(node.id)!;
    const filter = index === undefined ? undefined : list.refine!.filters[index]!;
    const single = cmsChoiceTemplateInput(node)?.attrs?.type === "radio";
    const choices: CmsChoiceOption[] = filter
      ? [...(single ? [{ value: "", label: english ? "All" : "すべて", checked: true as const }] : []), ...filterOptions(list, filter)]
      : list.refine!.sort!.options.map((option, position) => ({ value: position ? `${option.fieldId}:${option.direction}` : "", label: option.label,
        ...(position ? {} : { checked: true as const }) }));
    const { nodes, inputIds } = repeatCmsChoiceTemplate(node, choices, newId, (renderedId, templateId) => options.onRepeatedNode?.(renderedId, templateId));
    for (const id of inputIds) {
      mark(id, { "data-nw-cms-filter": list.templateNodeId, "data-nw-cms-filter-kind": filter ? "choice" : "sort",
        ...(index === undefined ? {} : { "data-nw-cms-filter-index": String(index) }), "data-nw-cms-filter-param": filter ? "f_" + filter.fieldId : "sort", disabled: true });
    }
    const size = (entry: PageNode): number => entry.type === "element" ? entry.children.reduce((total, child) => total + size(child), 1) : 0;
    count += nodes.reduce((total, entry) => total + size(entry), 0);
    if (count > PROJECTED_NODE_LIMIT) fail("$bindings", NODE_LIMIT_MESSAGE);
    // 選択肢のまとまりに、読み上げる名前を付ける。
    if (parent?.tag === "div" && parent.attrs?.role === undefined && parent.attrs?.["aria-label"] === undefined) {
      const label = filter ? collectionField(list.collectionId, filter.fieldId)!.label : english ? "Sort" : "並び順";
      parent.attrs = { ...parent.attrs, role: "group", "aria-label": clip(oneLine(label), 80) };
    }
    return nodes;
  }
  /** 読み手の条件と比べる、項目の値。 */
  function itemFilterValues(list: CmsPageListBinding, item: CmsItemRevision): string {
    const v = list.refine!.filters.map((filter) => {
      const definition = collectionField(list.collectionId, filter.fieldId)!;
      const timeZone = !isCmsChoiceFilter(filter) && !isCmsBooleanFilter(filter) ? filter.timeZone : undefined;
      return cmsReaderFilterValue(cmsReaderFilterKind(definition.type)!, item.values[filter.fieldId],
        (value) => formatDate(value, { pattern: "YYYY-MM-DD", ...(timeZone ? { timeZone } : {}) }));
    });
    const s = list.refine!.sort?.options.map((option) => option.fieldId
      ? cmsSortValue(collectionField(list.collectionId, option.fieldId)!.type, item.values[option.fieldId]) : null) ?? [];
    return JSON.stringify({ v, s });
  }
  function itemSearchText(list: CmsPageListBinding, item: CmsItemRevision, count: number): string {
    if (!list.search) return "";
    const collection = schema.collections.find(({ id }) => id === list.collectionId);
    const values = list.search.fieldIds.flatMap((fieldId) => {
      const definition = collection?.fields.find((field) => field.fieldId === fieldId), value = item.values[fieldId];
      if (!definition || value === null || value === undefined) return [];
      if (definition.type === "richText") return typeof value === "string" ? [options.richTextText?.(value) ?? ""] : [];
      if (definition.type === "select") {
        const selected = Array.isArray(value) ? value : [value];
        return selected.flatMap((id) => typeof id === "string" ? [definition.options.find((option) => option.id === id)?.label ?? ""] : []);
      }
      if (definition.type === "tags") return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
      return typeof value === "string" ? [value] : [];
    });
    return clip(oneLine(values.join(" ")), count > 100 ? Math.floor(LARGE_LIST_SEARCH_TEXT / count) : 16_000);
  }
  const referencedItems = (item: CmsItemRevision, reference: CmsPageReferenceListBinding): CmsItemRevision[] => {
    const parent = schema.collections.find(({ id }) => id === item.collectionId);
    const field = parent?.fields.find(({ fieldId }) => fieldId === reference.fieldId);
    const ids = item.values[reference.fieldId];
    if (field?.type !== "reference" || !Array.isArray(ids)) return [];
    const linked = detailPageFilter(reference.fields, source.itemDetailPath);
    return ids.flatMap((id) => {
      if (typeof id !== "string") return [];
      onRead?.({ kind: "item", collectionId: field.collectionId, itemId: id });
      const entry = itemsByKey.get(cmsItemKey({ collectionId: field.collectionId, itemId: id }));
      return entry && (!linked || linked(entry)) ? [entry] : [];
    });
  };
  function directListItemCount(node: PageNode): number {
    if (node.type !== "element" || node.tag !== "li") return 0;
    const list = lists.get(node.id);
    return list ? listEntries(list).length : 1;
  }
  function setOrderedListItemValue(node: PageNode, value: number): PageNode {
    return node.type === "element" && node.tag === "li" ? { ...node, attrs: { ...(node.attrs ?? {}), value } } : node;
  }
  const used = new Set<string>();
  function collectIds(nodes: readonly PageNode[]) {
    for (const node of nodes) {
      if (node.type === "text") continue;
      used.add(node.id);
      if (node.type === "element") collectIds(node.children);
    }
  }
  collectIds(page.body);
  let counter = 0, count = 0;
  function newId(): string {
    let id: string;
    do { id = "cms-item-" + ++counter; } while (used.has(id));
    used.add(id);
    return id;
  }
  function richText(value: string): PageNode[] {
    return options.richText ? options.richText(value, newId) : fail("$bindings", "CMS rich-text binding requires a rich-text projection");
  }
  /** 本文の冒頭の抜粋。本文は最初の richText、無ければ副題以外の最初の長文。 */
  const excerpts = new Map<CmsItemRevision, string>();
  function excerpt(item: CmsItemRevision): string {
    const known = excerpts.get(item);
    if (known !== undefined) return known;
    const text = itemExcerpt(item);
    excerpts.set(item, text);
    return text;
  }
  function itemExcerpt(item: CmsItemRevision): string {
    const collection = schema.collections.find(({ id }) => id === item.collectionId);
    const fields = [...collection?.fields.filter(({ type }) => type === "richText") ?? [],
      ...collection?.fields.filter(({ type, fieldId }) => type === "longText" && fieldId !== collection.subtitleField) ?? []];
    for (const { fieldId, type } of fields) {
      const value = item.values[fieldId];
      if (typeof value !== "string" || !value) continue;
      const text = type === "richText" ? options.richTextText?.(value) ?? "" : value;
      if (oneLine(text)) return summary(text);
    }
    return "";
  }
  /** カードの副題が空なら、本文の冒頭を出す。 */
  function cardItem(item: CmsItemRevision, binding: CmsPageFieldBinding): CmsItemRevision {
    const value = item.values[binding.fieldId];
    const field = fieldDefinitions.get(`${item.collectionId}/${binding.fieldId}`);
    if (binding.target !== "text" || typeof value === "string" && oneLine(value) || field && isCollectionDisplayValueField(field)
      || schema.collections.find(({ id }) => id === item.collectionId)?.subtitleField !== binding.fieldId) return item;
    const text = excerpt(item);
    return text ? { ...item, values: { ...item.values, [binding.fieldId]: text } } : item;
  }
  function textNodes(value: string): PageNode[] {
    const lines = value.replace(/\r\n?/gu, "\n").split("\n");
    count += lines.length - 1;
    if (count > PROJECTED_NODE_LIMIT) fail("$bindings", NODE_LIMIT_MESSAGE);
    return lines.flatMap((line, index) => [...(index ? [{ type: "element" as const, id: newId(), tag: "br" as const, children: [] }] : []),
      ...(line ? [{ type: "text" as const, text: line }] : [])]);
  }
  function projectNode(node: PageNode, item: CmsItemRevision | undefined, fields: readonly CmsPageFieldBinding[], repeated: Map<string, string> | undefined,
    references: readonly CmsPageReferenceListBinding[] | undefined): PageNode {
    if (++count > PROJECTED_NODE_LIMIT) fail("$bindings", NODE_LIMIT_MESSAGE);
    if (node.type !== "element") return node;
    const copy: ElementNode = { ...node, id: repeated ? newId() : node.id, ...(node.attrs ? { attrs: { ...node.attrs } } : {}),
      children: [] };
    if (node.tag === "ol" && node.attrs?.reversed === true && node.attrs.start === undefined && node.children.some((child) =>
      child.type === "element" && child.tag === "li" && lists.get(child.id)?.more === true)) {
      const start = node.children.reduce((total, child) => total + directListItemCount(child), 0);
      copy.attrs = { ...(copy.attrs ?? {}), start };
    }
    copy.children = project(node.children, item, fields, repeated, references, copy);
    if (repeated) {
      repeated.set(node.id, copy.id);
      options.onRepeatedNode?.(copy.id, node.id);
      if (copy.interaction?.type === "carousel") {
        copy.interaction = { type: "carousel", binding: remapCarouselBinding(copy.interaction.binding, (id) => repeated.get(id) ?? id) };
      }
    }
    if (item) {
      let imageFieldId: string | undefined;
      let boundImage = false;
      for (const binding of fields) if (binding.nodeId === node.id) {
        const source = repeated ? cardItem(item, binding) : item;
        applyMapping(copy, binding, source, richText, textNodes, fieldDefinitions.get(`${item.collectionId}/${binding.fieldId}`), page.locale);
        if (binding.target === "image") {
          imageFieldId = binding.fieldId;
          if (!emptyValue(source.values[binding.fieldId])) boundImage = true;
        }
      }
      // CMS の画像 field の画像は内容の画像なので、すべての結び付けの後で alt が空なら項目の題名を使う。
      // 装飾の画像は CMS に結び付けず alt="" のまま。
      if (boundImage && copy.tag === "img" && !copy.attrs?.alt) {
        const title = itemTitle(item);
        if (title) copy.attrs = { ...copy.attrs, alt: title };
      }
      if (copy.tag === "img" && imageFieldId) options.onBoundImage?.(copy.id, {
        collectionId: item.collectionId, itemId: item.itemId, fieldId: imageFieldId, alt: String(copy.attrs?.alt ?? "")
      });
    }
    return copy;
  }
  function project(nodes: readonly PageNode[], item: CmsItemRevision | undefined, fields: readonly CmsPageFieldBinding[], repeated: Map<string, string> | undefined,
    references: readonly CmsPageReferenceListBinding[] | undefined, parent?: ElementNode): PageNode[] {
    // 値が空の結び付けが指す要素（または祖先）は出さない。カードの副題は、本文の冒頭で補った値で判定する。
    const hidden = item ? new Set(fields.flatMap((binding) => binding.hideWhenEmpty !== undefined
      && emptyValue(boundValue(repeated ? cardItem(item, binding) : item, binding.fieldId))
      ? [binding.hideWhenEmpty === true ? binding.nodeId : binding.hideWhenEmpty] : [])) : undefined;
    return nodes.flatMap((node, index) => {
      if (hidden?.size && node.type === "element" && hidden.has(node.id)) return [];
      if (node.type === "element" && moreButtons.has(node.id)) return [];
      if (node.type === "element" && choiceTemplates.has(node.id)) return choiceNodes(node, parent);
      const reference = item && node.type === "element" ? references?.find(({ templateNodeId }) => templateNodeId === node.id) : undefined;
      if (reference) return referencedItems(item!, reference).flatMap((entry) => project([node], entry, reference.fields, new Map(), undefined, parent));
      const list = node.type === "element" ? lists.get(node.id) : undefined;
      if (!list) return [projectNode(node, item, fields, repeated, references)];
      const entries = listEntries(list);
      source.onList?.(entries);
      if (list.noindexWhenEmpty && !entries.length) emptyList = true;
      const card = (entry: CmsItemRevision) => {
        const projected = projectNode(node, entry, list.fields, new Map(), list.references);
        if (projected.type === "element") {
          if (list.search) mark(projected.id, { "data-nw-cms-search-item": list.templateNodeId, "data-nw-cms-search-text": itemSearchText(list, entry, entries.length) });
          if (list.refine) mark(projected.id, { "data-nw-cms-filter-item": list.templateNodeId, "data-nw-cms-filter-values": itemFilterValues(list, entry) });
          const place = list.map && mapPlace(entry, list.map.fieldId);
          if (list.map && place) {
            mark(projected.id, { "data-nw-cms-map-item": list.templateNodeId, ...place });
            // 位置のある項目が無ければ、枠は出さないまま。
            mark(list.map.frameNodeId, { hidden: false });
          }
        }
        return projected;
      };
      const visible = (list.more || !(list.search || list.refine || list.map) ? entries.slice(0, list.limit) : entries).map(card);
      if (!list.more || entries.length <= list.limit) return visible;
      const listParent = node.type === "element" && node.tag === "li" && (parent?.tag === "ul" || parent?.tag === "ol") ? parent : undefined;
      const listItemTemplate = !!listParent;
      const orderedList = listParent?.tag === "ol";
      const reversedList = orderedList && listParent.attrs?.reversed === true;
      const listDirection = reversedList ? -1 : 1;
      let listStart: number | undefined;
      if (orderedList) {
        let nextNumber = typeof listParent.attrs?.start === "number" ? listParent.attrs.start : reversedList
          ? nodes.reduce((total, sibling) => total + directListItemCount(sibling), 0) : 1;
        for (const sibling of nodes.slice(0, index)) {
          const itemCount = directListItemCount(sibling);
          if (!itemCount) continue;
          const value = sibling.type === "element" && typeof sibling.attrs?.value === "number" ? sibling.attrs.value : nextNumber;
          nextNumber = value + listDirection * itemCount;
        }
        listStart = node.type === "element" && typeof node.attrs?.value === "number" ? node.attrs.value : nextNumber;
      }
      const orderedVisible = orderedList ? visible.map((entry, index) => setOrderedListItemValue(entry, listStart! + listDirection * index)) : visible;
      const generatedNodes = (listItemTemplate ? 4 : 2) + (list.moreButtonNodeId ? 1 : 0);
      if (count + generatedNodes > PROJECTED_NODE_LIMIT) fail("$bindings", NODE_LIMIT_MESSAGE);
      count += generatedNodes;
      const defaultLabel = page.locale.toLowerCase().startsWith("en") ? "See more" : "もっとみる";
      const button = list.moreButtonNodeId ? moreButtons.get(list.moreButtonNodeId) : undefined;
      const label = button && plainText(button.children).trim() || defaultLabel;
      // summary は一覧の 1 行を占めて中央に置く。ページの要素を指定したら、その見た目の span に文字を入れる。
      const summary: ElementNode = { type: "element", id: newId(), tag: "summary",
        style: { base: { display: "flex", justifyContent: "center", width: "100%", gridColumn: "1 / -1" } },
        children: button ? [{ type: "element", id: newId(), tag: "span", ...(button.style ? { style: button.style } : {}), children: [{ type: "text", text: label }] }]
          : [{ type: "text", text: label }] };
      const overflow = entries.slice(list.limit).flatMap((entry, index) => {
        const projected = card(entry);
        return [orderedList ? setOrderedListItemValue(projected, listStart! + listDirection * (list.limit + index)) : projected];
      });
      // 入れ子の一覧にも、元の一覧の配置（列・間隔など）を引き継ぐ。
      const overflowList: ElementNode | undefined = listParent ? { type: "element", id: newId(), tag: listParent.tag, ...(listParent.style ? { style: listParent.style } : {}),
        ...(orderedList ? { attrs: { ...(reversedList ? { reversed: true } : {}), start: listStart! + listDirection * list.limit } } : {}), children: overflow } : undefined;
      // details を display:contents にし、残りの項目を一覧と同じ容器の配置で並べる（css.ts が中身の箱も contents にする）。
      const disclosure: ElementNode = { type: "element", id: newId(), tag: "details", style: { base: { display: "contents" } },
        children: [summary, ...(overflowList ? [overflowList] : overflow)] };
      const wrapper: ElementNode | undefined = listParent ? { type: "element", id: newId(), tag: "li",
        ...(orderedList ? { attrs: { value: listStart! + listDirection * (entries.length - 1) } } : {}),
        style: { base: { gridColumn: "1 / -1", listStyleType: "none" } }, children: [disclosure] } : undefined;
      // 検索・絞り込みと併用するときは、公開 runtime が当てはまる項目をこのボタンでページに分ける。
      if (list.search || list.refine) mark((wrapper ?? disclosure).id, { "data-nw-cms-more": list.templateNodeId, "data-nw-cms-more-size": String(list.limit) });
      return wrapper ? [...orderedVisible, wrapper] : [...orderedVisible, disclosure];
    });
  }
  // noindexWhenEmpty の一覧が0件なら true。ページを noindex にする。
  let emptyList = false;
  const body = project(page.body, detailItem, detail?.fields ?? [], undefined, detail?.references);
  const head = detail?.seo && detailItem ? seoHead(detail.seo, detailItem) : {};
  // 詳細の説明は項目の値、無ければ本文の冒頭。テンプレートのページ自身の説明は項目の説明に使わない。
  const description = detailItem ? head.description ?? (excerpt(detailItem) || undefined) : head.description;
  const { description: _templateDescription, ...pageMeta } = page.meta ?? {};
  const projectedMeta = detailItem || head.image ? { ...(detailItem ? pageMeta : page.meta), ...(description === undefined ? {} : { description }),
    ...(head.image ? { ogImage: { asset: head.image, alt: clip(oneLine(head.title ?? page.title), 300) } } : {}) } : page.meta;
  const indexedMeta = emptyList ? { ...projectedMeta, noindex: true } : projectedMeta;
  const meta = indexedMeta && Object.keys(indexedMeta).length ? indexedMeta : undefined;
  const { meta: _pageMeta, ...document } = page;
  const projected = parsePageDocument({ ...document, ...(head.title === undefined ? {} : { title: head.title }), ...(meta ? { meta } : {}), body }, options.blocks, { ...options.page, projected: true });
  const applyMarks = (nodes: readonly PageNode[]) => {
    for (const node of nodes) {
      if (node.type !== "element") continue;
      const attrs = marks.get(node.id);
      if (attrs) {
        node.attrs = { ...node.attrs, ...attrs };
        // 条件の最初の状態は URL から決めるので、作り手が付けたチェックは外す。
        if (attrs["data-nw-cms-filter-kind"] === "boolean") delete node.attrs.checked;
      }
      applyMarks(node.children);
    }
  };
  applyMarks(projected.body);
  return projected;
}
