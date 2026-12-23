import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import {
  cancelCmsSchedule, checkCmsReleaseApply, checkCmsReplay, checkCmsSchemaApply, checkCmsWriteVersion,
  cmsItemKey, cmsLegacyCollections, cmsOperationStatus, cmsRoleCapabilities, cmsWorkspaceItem, collectCmsLocalizationUnits,
  discoverCmsContract, dueCmsSchedule, parseCmsDiscovery, parseCmsDraftWrite, parseCmsItemRevision, parseCmsReleaseAssetManifest, parseCmsSchema,
  parseCmsRouteTable, parseCmsSchemaPlanInput, planCmsMigrationWithRouteTables, planCmsRelease, planCmsRouteTable,
  planCmsSchedule, removeCmsItem, parseCmsPageBindings, resolveCmsPageBindings, restoreCmsItem, revalidateCmsRelease, cmsPageBindingProblems,
} from "@niho/web/cms-v2";
import { assetKey } from "@niho/web/assets";
import { initializeSitePresentation, parsePageDocument } from "@niho/web/core";
import { renderPageToHtml } from "@niho/web/server";
import { parseCollectionSchemaResult } from "@niho/web/collection-model";
import { pageCmsBindingsSchema } from "../dist/editing-page-operations.js";
import { listFilterInsertionPresets } from "../dist/builder.js";
import { circlesDefinition, postsDefinition, tagsDefinition } from "./collection-fixtures.mjs";
import { cmsDetailArticle } from "../dist/cms-page-bindings.js";
import { renderManagedPageBody } from "../dist/managed-page-body.js";

const siteId = "demo-site", locale = "ja", now = "2026-11-26T10:00:00Z", later = "2026-11-26T12:00:00Z";
const owner = { siteId, actorId: "owner-fake" }, editor = { siteId, actorId: "editor-fake" };
// These guards measure synchronous algorithm cost, not time spent waiting for a busy host.
function cpuTimeMs(started) {
  const elapsed = process.cpuUsage(started);
  return (elapsed.user + elapsed.system) / 1_000;
}
const fieldId = (key) => key === null ? null : `field-${key}`;
const definition = (source) => ({ ...source, titleField: fieldId(source.titleField), slugField: fieldId(source.slugField),
  imageField: fieldId(source.imageField), subtitleField: fieldId(source.subtitleField),
  fields: source.fields.filter(({ key }) => key !== "related").map((field) => ({ ...field, fieldId: fieldId(field.key) })) });
const schema = () => parseCmsSchema({ contractVersion: 2, siteId, schemaRevision: "schema-1", retiredFields: [], collections: [definition(postsDefinition()), definition(tagsDefinition())] });
const post = { collectionId: "posts", itemId: "post-1", locale }, tag = { collectionId: "tags", itemId: "tag-1", locale };
const presentation = { subtitle: null, imageUrl: null, path: null, updatedAt: now, updatedBy: null, order: null };
const digest = (input) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const pin = ({ collectionId, itemId, revision }) => ({ collectionId, itemId, revision });

test("CMS rich-text bindings replace a text placeholder only through the host projection", () => {
  const model = schema(), pageId = "article";
  const article = parseCmsItemRevision({ ...post, siteId, schemaRevision: model.schemaRevision, revision: "rev-rich", values: {
    "field-title": "Story", "field-slug": "story", "field-body": "<h2>Heading</h2>"
  } }, model);
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "Story", tokens: {}, body: [
    { type: "element", tag: "div", id: "story-body", children: [{ type: "text", text: "本文の位置" }] },
    { type: "element", tag: "p", id: "story-paragraph", children: [] }
  ] });
  const bindings = { schemaVersion: 1, siteId, pageId, locale, lists: [], detail: { collectionId: "posts", slugFieldId: "field-slug",
    fields: [{ nodeId: "story-body", target: "rich-text", fieldId: "field-body" }] } };
  const source = { schema: model, items: [article] }, detail = { slug: "story" };
  assert.throws(() => resolveCmsPageBindings(page, bindings, source, { detail }), /rich-text projection/u);
  const projected = resolveCmsPageBindings(page, bindings, source, { detail,
    richText: (value, newId) => [{ type: "element", id: newId(), tag: "h2", children: [{ type: "text", text: value }] }] });
  assert.equal(projected.body[0].children[0].tag, "h2");
  assert.equal(projected.body[0].children[0].children[0].text, "<h2>Heading</h2>");
  const paragraph = structuredClone(bindings);
  paragraph.detail.fields[0].nodeId = "story-paragraph";
  assert.throws(() => resolveCmsPageBindings(page, paragraph, source, { detail }), /要素または属性が無効/u);
  const wrongField = structuredClone(bindings);
  wrongField.detail.fields[0].fieldId = "field-title";
  assert.throws(() => resolveCmsPageBindings(page, wrongField, source, { detail }), /型が一致しません/u);
});

test("CMS detail seo takes the first non-empty field, adds the suffix only to a fallback title, and validates field types", () => {
  const model = schema(), pageId = "article";
  const item = (values) => parseCmsItemRevision({ ...post, siteId, schemaRevision: model.schemaRevision, revision: "rev-seo", values: { "field-slug": "story", "field-title": "題名", ...values } }, model);
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "テンプレート", meta: { description: "テンプレートの説明" }, tokens: {},
    body: [{ type: "element", tag: "h1", id: "heading", children: [{ type: "text", text: "仮" }] }] });
  const bindings = (seo) => ({ schemaVersion: 1, siteId, pageId, locale, lists: [], detail: { collectionId: "posts", slugFieldId: "field-slug", seo,
    fields: [{ nodeId: "heading", target: "text", fieldId: "field-title" }] } });
  const seo = { title: ["field-summary", "field-title"], titleSuffix: " | 活動", description: ["field-summary"], image: ["field-cover"] };
  const richTextText = (value) => value.replace(/<[^>]+>/gu, "");
  const resolve = (values, input = seo) => resolveCmsPageBindings(page, bindings(input), { schema: model, items: [item(values)] },
    { detail: { slug: "story" }, richTextText });
  const cover = { provider: "fixture", id: "cover-1" };
  const first = resolve({ "field-summary": "  見出し\nです ", "field-cover": cover });
  assert.equal(first.title, "見出し です", "the first field has no suffix");
  assert.equal(first.meta.description, "見出し です");
  assert.deepEqual(first.meta.ogImage, { asset: cover, alt: "見出し です" });
  const fallback = resolve({ "field-summary": "" });
  assert.equal(fallback.title, "題名 | 活動", "a later field gets the suffix");
  assert.equal(fallback.meta?.description, undefined, "an item without a description or body never shows the template's own description");
  assert.equal(fallback.meta?.ogImage, undefined);
  assert.equal(resolve({ "field-summary": "", "field-body": "<p>本文の<strong>冒頭</strong>です。</p>" }).meta.description, "本文の冒頭です。",
    "an empty description falls back to the beginning of the body");
  const long = resolve({ "field-summary": "あ".repeat(400) }).meta.description;
  assert.equal(long.length, 120, "descriptions are clipped to about 120 characters");
  assert.ok(long.endsWith("…"));
  assert.equal(resolve({ "field-summary": "あ".repeat(400) }).title.length, 300);
  assert.equal(resolve({}, { description: ["field-summary"] }).title, "テンプレート");
  assert.throws(() => resolve({}, { title: ["field-cover"] }), /型が一致しません|head に結び付ける/u);
  assert.throws(() => resolve({}, { image: ["field-title"] }), /head に結び付ける/u);
  assert.throws(() => resolve({}, { title: ["field-missing"] }), /head に結び付ける/u);
  for (const invalid of [{}, { title: [] }, { title: ["a", "b", "c", "d", "e"] }, { title: ["field-title"], titleSuffix: "x" }, { title: ["a", "b"], titleSuffix: "" },
    { title: ["a", "b"], titleSuffix: "x".repeat(61) }, { title: ["a", "a"] }, { extra: 1 }]) {
    assert.throws(() => parseCmsPageBindings(bindings(invalid), page), undefined, JSON.stringify(invalid));
  }
});

test("CMS detail seo picks the Article dates and writer only from the item", () => {
  const tags = tagsDefinition();
  tags.fields.push({ key: "kinds", label: "種別", type: "select", multiple: true, options: [{ id: "org", label: "組織" }], placement: "side" });
  const model = parseCmsSchema({ contractVersion: 2, siteId, schemaRevision: "schema-1", retiredFields: [], collections: [definition(postsDefinition()), definition(tags)] });
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId: "article", locale, revision: 1, title: "テンプレート", tokens: {},
    body: [{ type: "element", tag: "h1", id: "heading", children: [{ type: "text", text: "仮" }] }] });
  const bindings = (seo) => parseCmsPageBindings({ schemaVersion: 1, siteId, pageId: "article", locale, lists: [], detail: { collectionId: "posts", slugFieldId: "field-slug", seo,
    fields: [{ nodeId: "heading", target: "text", fieldId: "field-title" }] } }, page);
  const writer = (itemId, title, kinds) => parseCmsItemRevision({ ...tag, itemId, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + itemId,
    values: { "field-title": title, ...(kinds ? { "field-kinds": kinds } : {}) } }, model);
  const writers = [writer("person", "  書き手\nの名前 "), writer("company", "NIHO", ["org"])];
  const article = (values, seo = { datePublished: ["field-eventAt"], author: { fieldId: "field-category", organization: { fieldId: "field-kinds", includes: "org" } } }) =>
    cmsDetailArticle(bindings(seo), { schema: model, items: [...writers, parseCmsItemRevision({ ...post, siteId, schemaRevision: model.schemaRevision, revision: "rev-story",
      values: { "field-slug": "story", "field-title": "題名", ...values } }, model)] }, { slug: "story" });
  assert.deepEqual(article({ "field-eventAt": "2026-10-01T09:00:00+09:00", "field-category": ["person"] }),
    { datePublished: "2026-10-01T09:00:00+09:00", dateModified: "2026-10-01T09:00:00+09:00", author: { type: "Person", name: "書き手 の名前" } },
    "dateModified falls back to datePublished and the writer's title is one line");
  assert.deepEqual(article({ "field-category": ["company"] }).author, { type: "Organization", name: "NIHO" }, "the writer's kind decides Organization");
  assert.equal(article({}), undefined, "no date and no writer leave the Article as it was");
  assert.deepEqual(article({ "field-category": ["company"] }, { author: { fieldId: "field-category" } }).author, { type: "Person", name: "NIHO" },
    "without a kind rule every writer is a Person");
  assert.equal(article({}, { title: ["field-title"] }), undefined, "an Article without date or writer bindings is unchanged");
  // release の項目の時刻（#704）は、結び付けた日付の field より優先する。時刻の無い項目だけが field を使う。
  const released = (values, times, seo) => cmsDetailArticle(bindings(seo ?? { datePublished: ["field-eventAt"] }), { schema: model, items: [{ ...parseCmsItemRevision({ ...post, siteId,
    schemaRevision: model.schemaRevision, revision: "rev-story", values: { "field-slug": "story", "field-title": "題名", ...values } }, model), ...times }] }, { slug: "story" });
  // 公開日は編集者の日付の欄を優先し、更新日は内容の変更の時刻と更新日の欄の遅いほう（#704）。
  assert.deepEqual(released({ "field-eventAt": "2026-10-01T09:00:00+09:00" }, { firstPublishedAt: "2026-11-01T00:00:00.000Z", contentModifiedAt: "2026-11-05T00:00:00.000Z" }),
    { datePublished: "2026-10-01T09:00:00+09:00", dateModified: "2026-11-05T00:00:00.000Z" }, "the editor's date wins and a later content time moves dateModified");
  assert.deepEqual(released({ "field-eventAt": "2026-10-01T09:00:00+09:00" }, { firstPublishedAt: "2026-09-01T00:00:00.000Z", contentModifiedAt: "2026-09-01T00:00:00.000Z" },
    { datePublished: ["field-eventAt"], dateModified: ["field-eventAt"] }), { datePublished: "2026-10-01T09:00:00+09:00", dateModified: "2026-10-01T09:00:00+09:00" },
    "a later update field wins over an earlier content time");
  assert.deepEqual(released({}, { firstPublishedAt: "2026-11-01T00:00:00.000Z", contentModifiedAt: "2026-11-03T00:00:00.000Z" }, { title: ["field-title"] }),
    { datePublished: "2026-11-01T00:00:00.000Z", dateModified: "2026-11-03T00:00:00.000Z" }, "without a date field the release times are used");
  assert.deepEqual(released({ "field-eventAt": "2026-12-01T09:00:00+09:00" }, { contentModifiedAt: "2026-11-05T00:00:00.000Z" }),
    { datePublished: "2026-12-01T09:00:00+09:00", dateModified: "2026-12-01T09:00:00+09:00" }, "the modified date never precedes the published date");
  const problems = (seo) => cmsPageBindingProblems(page, bindings(seo), model).map(({ message }) => message);
  assert.deepEqual(problems({ datePublished: ["field-title"] }), ["head に結び付けるフィールドがないか、型が一致しません。"]);
  assert.deepEqual(problems({ author: { fieldId: "field-title" } }), ["書き手には、項目を参照するフィールドが必要です。"]);
  assert.deepEqual(problems({ author: { fieldId: "field-category", organization: { fieldId: "field-kinds", includes: "missing" } } }),
    ["書き手の種別には、参照先の複数選択フィールドの有効な選択肢が必要です。"]);
  for (const invalid of [{ datePublished: [] }, { author: {} }, { author: { fieldId: "field-category", extra: 1 } },
    { author: { fieldId: "field-category", organization: { fieldId: "field-kinds" } } }]) {
    assert.throws(() => bindings(invalid), undefined, JSON.stringify(invalid));
  }
});

test("CMS page projection filters single selects and resolves only approved asset references", () => {
  const model = schema(), pageId = "articles", cover = { provider: "cms-fixture", id: "cover-1" };
  const article = parseCmsItemRevision({ ...post, siteId, schemaRevision: model.schemaRevision, revision: "rev-1", values: {
    "field-title": '<b>"Story"</b>', "field-slug": "story", "field-kind": ["news"], "field-cover": cover,
    "field-source": "https://example.test/story"
  } }, model);
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "Stories", tokens: {}, body: [
    { type: "element", tag: "article", id: "story", children: [
      { type: "element", tag: "a", id: "story-link", attrs: { href: "/" }, children: [{ type: "text", text: "Title" }] },
      { type: "element", tag: "img", id: "story-cover", attrs: { src: "/fallback.png", alt: "Cover" }, children: [] }
    ] }
  ] });
  const bindings = { schemaVersion: 1, siteId, pageId, locale, lists: [{ templateNodeId: "story", collectionId: "posts", limit: 10,
    filter: { fieldId: "field-kind", equals: "news" }, fields: [
      { nodeId: "story-link", target: "text", fieldId: "field-title" }, { nodeId: "story-link", target: "link", fieldId: "field-source" },
      { nodeId: "story-cover", target: "image", fieldId: "field-cover" }
    ] }] };
  assert.throws(() => parsePageDocument({ ...page, cmsBindings: bindings }), /unknown field/u);
  const excluded = { ...article, itemId: "excluded", revision: "rev-2", values: { ...article.values, "field-kind": ["report"] } };
  const projected = resolveCmsPageBindings(page, bindings, { schema: model, items: [article, excluded] });
  assert.equal(projected.body.length, 1);
  assert.equal(page.body[0].children[1].attrs.src, "/fallback.png");
  assert.deepEqual(projected.body[0].children[1].asset, cover);
  const html = renderPageToHtml(projected, {}, { assets: { [assetKey(cover)]: { src: "https://assets.example.test/cover.webp" } } });
  assert.match(html, /href="https:\/\/example\.test\/story"/u);
  assert.match(html, /src="https:\/\/assets\.example\.test\/cover\.webp"/u);
  assert.match(html, /&lt;b&gt;&quot;Story&quot;&lt;\/b&gt;/u);
  const emptyUrl = parseCmsItemRevision({ ...post, siteId, schemaRevision: model.schemaRevision, revision: "rev-empty-url",
    values: { ...article.values, "field-source": "" } }, model);
  const withoutOptionalLink = resolveCmsPageBindings(page, bindings, { schema: model, items: [emptyUrl] });
  assert.equal(withoutOptionalLink.body[0].children[0].attrs?.href, undefined);
  assert.doesNotMatch(renderPageToHtml(withoutOptionalLink, {}), /href=""/u);
  assert.throws(() => resolveCmsPageBindings(page, bindings, { schema: model, items: [{ ...article, siteId: "wrong-site" }] }), /scope mismatch/u);
  assert.throws(() => resolveCmsPageBindings(page, bindings, { schema: model, items: [{ ...article,
    values: { ...article.values, "field-cover": "https://untrusted.example.test/cover.jpg" } }] }), /expected a JSON object/u);
  const invalid = structuredClone(bindings);
  invalid.lists[0].fields[0].fieldId = "field-missing";
  assert.throws(() => resolveCmsPageBindings(page, invalid, { schema: model, items: [article] }), /フィールド/u);
});

test("CMS list search projects release-only text and filters each SSR list with q without weakening no-JS output", () => {
  const model = schema(), pageId = "searchable-guides";
  const item = (id, values) => parseCmsItemRevision({ ...post, itemId: id, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + id,
    values: { "field-title": id, "field-slug": id, ...values } }, model);
  const items = [
    item("guide", { "field-title": "ＧＵＩＤＥ 入門", "field-summary": "最初の手引き", "field-keywords": ["alias", "start"], "field-kind": ["news"],
      "field-body": "<p>安全な本文</p>" }),
    item("other", { "field-title": "別の質問", "field-summary": "短い回答", "field-keywords": ["other"], "field-kind": ["report"],
      "field-body": "<p>&lt;script&gt; \"quote\"</p>" }),
    ...Array.from({ length: 27 }, (_, index) => item(`article-${index + 3}`, { "field-title": `記事 ${index + 3}`, "field-summary": "通常の記事" })),
    item("article-30", { "field-title": "30件目の末尾", "field-summary": "末尾一致" })
  ];
  const controls = (suffix) => [
    { type: "element", tag: "input", id: `search-${suffix}`, attrs: { type: "search", name: `search-${suffix}`, "aria-label": "検索" }, children: [] },
    { type: "element", tag: "p", id: `status-${suffix}`, children: [{ type: "text", text: "件数" }] },
    { type: "element", tag: "p", id: `empty-${suffix}`, children: [{ type: "text", text: "該当する項目はありません。" }] },
    { type: "element", tag: "article", id: `card-${suffix}`, style: { base: { display: "flex" } }, children: [
      { type: "element", tag: "h2", id: `title-${suffix}`, children: [{ type: "text", text: "Title" }] }
    ] }
  ];
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "Guides", tokens: {}, body: [...controls("a"), ...controls("b"), ...controls("zero")] });
  const list = (suffix, extra = {}) => ({ templateNodeId: `card-${suffix}`, collectionId: "posts", limit: 100,
    search: { inputNodeId: `search-${suffix}`, statusNodeId: `status-${suffix}`, emptyNodeId: `empty-${suffix}`,
      fieldIds: ["field-title", "field-summary", "field-keywords", "field-kind", "field-body"] },
    fields: [{ nodeId: `title-${suffix}`, target: "text", fieldId: "field-title" }], ...extra });
  const bindings = { schemaVersion: 1, siteId, pageId, locale, lists: [list("a", { limit: 1 }), list("b"), list("zero", { filter: { fieldId: "field-title", equals: "missing" } })] };
  const projected = resolveCmsPageBindings(page, bindings, { schema: model, items }, { richTextText: (value) => value.replace(/<[^>]+>/gu, "") });
  const firstInput = projected.body.find(({ id }) => id === "search-a");
  assert.equal(firstInput.attrs.disabled, true, "the no-JS input stays disabled");
  assert.equal(projected.body.filter((node) => node.attrs?.["data-nw-cms-search-item"] === "card-a").length, 30, "SSR keeps all 30 released items");
  const html = renderManagedPageBody(projected, { blocks: {} });
  assert.match(html, /data-nw-cms-search-text="[^"]*&amp;lt;script&amp;gt;[^"]*&quot;/u, "generated search text is attribute-escaped");
  assert.doesNotMatch(html, /data-nw-cms-search-text="[^"]*<script/u);
  const dom = new JSDOM(`<!doctype html><html lang="ja"><body>${html}</body></html>`, { url: "https://example.com/guides?q=guide%20%E3%81%8A%E7%9F%A5%E3%82%89%E3%81%9B" });
  const document = dom.window.document, inputs = [...document.querySelectorAll("input[type=search]")];
  assert.equal(document.querySelectorAll("[data-nw-cms-search-item][hidden]").length, 0, "without the runtime the full SSR lists remain visible");
  const cleanup = initializeSitePresentation(document);
  assert.equal(inputs[0].disabled, false);
  assert.equal(dom.window.getComputedStyle(document.querySelector('[data-nw-cms-search-item="card-a"][hidden]')).display, "none", "author display styles cannot reveal a filtered item");
  assert.equal(document.querySelectorAll('[data-nw-cms-search-item="card-a"]:not([hidden])').length, 1, "NFKC, case and AND terms match title plus select label");
  assert.equal(document.querySelector('[data-nw-cms-search-status="card-a"]').textContent, "1件");
  assert.equal(document.querySelector('[data-nw-cms-search-status="card-zero"]').textContent, "0件", "an empty SSR result still initializes its live status");
  assert.equal(document.querySelector('[data-nw-cms-search-empty="card-zero"]').hidden, false);
  inputs[0].value = "末尾一致";
  inputs[0].dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.equal(document.querySelectorAll('[data-nw-cms-search-item="card-a"]:not([hidden])').length, 1);
  assert.match(document.querySelector('[data-nw-cms-search-item="card-a"]:not([hidden])').textContent, /30件目/u, "the 30th item remains searchable");
  inputs[0].value = "news";
  inputs[0].dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.equal(document.querySelectorAll('[data-nw-cms-search-item="card-a"]:not([hidden])').length, 0, "select IDs are not public search terms");
  inputs[0].value = "見つからない";
  inputs[0].dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.equal(document.querySelector('[data-nw-cms-search-empty="card-a"]').hidden, false);
  assert.equal(document.querySelectorAll('[data-nw-cms-search-item="card-b"]:not([hidden])').length, 1, "a second list keeps its own DOM scope");
  assert.equal(dom.window.location.search, "?q=%E8%A6%8B%E3%81%A4%E3%81%8B%E3%82%89%E3%81%AA%E3%81%84");
  cleanup();
  assert.equal(inputs[0].disabled, true);
  assert.equal(document.querySelectorAll("[data-nw-cms-search-item][hidden]").length, 0);
  dom.window.close();

  assert.throws(() => parseCmsPageBindings({ ...bindings, lists: [{ ...list("a"), more: true }] }, page), /list limit/u, "a show-more list takes the page size");
  assert.doesNotThrow(() => parseCmsPageBindings({ ...bindings, lists: [list("a", { limit: 12, more: true })] }, page));
  assert.throws(() => resolveCmsPageBindings(page, { ...bindings, lists: [{ ...list("a"), search: { ...list("a").search, fieldIds: ["field-cover"] } }] },
    { schema: model, items }), /一覧検索に使えません/u);
  assert.throws(() => resolveCmsPageBindings(page, { ...bindings, lists: [{ ...list("a"), search: { ...list("a").search, inputNodeId: "card-a" } }] },
    { schema: model, items }), /検索入力/u);
  assert.throws(() => parseCmsPageBindings({ ...bindings, lists: [list("a"), { ...list("b"), search: { ...list("b").search, inputNodeId: "search-a" } }] }, page), /searchNodes|distinct/u);
  assert.doesNotThrow(() => parseCmsPageBindings({ ...bindings, lists: [list("a", { limit: 500 })] }, page));
  assert.throws(() => parseCmsPageBindings({ ...bindings, lists: [{ ...list("a"), limit: 501 }] }, page), /list limit/u);
  assert.throws(() => parseCmsPageBindings({ ...bindings, lists: [{ ...list("a"), search: undefined, limit: 26 }] }, page), /list limit/u);
  const tooMany = [...items, ...Array.from({ length: 471 }, (_, index) => item(`overflow-${index}`, { "field-title": `Overflow ${index}` }))];
  assert.throws(() => resolveCmsPageBindings(page, { ...bindings, lists: [list("a")] }, { schema: model, items: tooMany }), /500件まで/u);
});

test("A show-more list with search pages through the matching items, and keeps the native disclosure without JavaScript (#969)", () => {
  const model = schema(), pageId = "more-guides";
  const items = Array.from({ length: 30 }, (_, index) => {
    const title = `案内 ${String(index + 1).padStart(2, "0")}`;
    return parseCmsItemRevision({ ...post, itemId: `guide-${index + 1}`, siteId, schemaRevision: model.schemaRevision, revision: `rev-${index + 1}`,
      values: { "field-title": title, "field-slug": `guide-${index + 1}` } }, model);
  });
  // 追加パネルの「キーワード検索」は、form の外に置く検索欄。
  const searchBox = listFilterInsertionPresets.find(({ id }) => id === "list-filter-search").create({ id: () => "word" });
  for (const tag of ["article", "li"]) {
    const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "Guides", tokens: {}, body: [
      searchBox,
      { type: "element", tag: "p", id: "status", children: [{ type: "text", text: "件数" }] },
      { type: "element", tag: "p", id: "empty", children: [{ type: "text", text: "該当する項目はありません。" }] },
      { type: "element", tag: tag === "li" ? "ul" : "div", id: "cards", children: [{ type: "element", tag, id: "card", style: { base: { display: "flex" } }, children: [
        { type: "element", tag: "a", id: "link", attrs: { href: "/find" }, children: [{ type: "text", text: "Title" }] }] }] }
    ] });
    const bindings = { schemaVersion: 1, siteId, pageId, locale, lists: [{ templateNodeId: "card", collectionId: "posts", limit: 12, more: true,
      search: { inputNodeId: "word", statusNodeId: "status", emptyNodeId: "empty", fieldIds: ["field-title"] },
      fields: [{ nodeId: "link", target: "text", fieldId: "field-title" }] }] };
    assert.equal(schemaAccepts(pageCmsBindingsSchema, bindings), true);
    assert.deepEqual(cmsPageBindingProblems(page, parseCmsPageBindings(bindings, page), model), []);
    const html = renderManagedPageBody(resolveCmsPageBindings(page, bindings, { schema: model, items }), { blocks: {} });
    const open = (query = "") => {
      const dom = new JSDOM(`<!doctype html><html lang="ja"><body>${html}</body></html>`, { url: "https://example.com/guides" + query });
      const document = dom.window.document, all = () => [...document.querySelectorAll("[data-nw-cms-search-item]")];
      const shown = () => [...document.querySelectorAll("[data-nw-cms-search-item]:not([hidden]):not([data-nw-cms-later])")].map((node) => node.textContent);
      const more = () => document.querySelector("[data-nw-cms-more]"), folded = () => document.querySelectorAll("details [data-nw-cms-search-item]").length;
      const status = () => document.querySelector("[data-nw-cms-search-status]").textContent;
      return { dom, document, all, shown, more, folded, status };
    };
    const plain = open();
    assert.equal(plain.all().length, 30, `${tag}: every item is in the HTML`);
    assert.equal(plain.folded(), 18, `${tag}: without the runtime the rest sits in the native disclosure`);
    plain.dom.window.close();

    const { dom, document, all, shown, more, folded, status } = open();
    const cleanup = initializeSitePresentation(document);
    assert.equal(status(), "30件");
    assert.equal(shown().length, 12);
    assert.equal(folded(), 0);
    assert.ok(all().every((node) => node.parentElement === all()[0].parentElement), `${tag}: the items share one container`);
    assert.equal(dom.window.getComputedStyle(all()[12]).display, "none");
    const summary = more().querySelector("summary");
    assert.equal(summary.getAttribute("role"), "button");
    summary.click();
    assert.equal(shown().length, 24);
    assert.equal(document.activeElement, document.body, "the button stays while more items remain");
    summary.click();
    assert.equal(shown().length, 30);
    assert.equal(more().hidden, true);
    assert.equal(document.activeElement, all()[24].querySelector("a"), "keyboard users move to the first item that appeared");
    const word = document.querySelector('input[type="search"]');
    const type = (value) => { word.value = value; word.dispatchEvent(new dom.window.Event("input", { bubbles: true })); };
    type("案内");
    assert.equal(shown().length, 12, "a new condition starts from the first page");
    assert.equal(more().hidden, false);
    type("案内 2");
    assert.equal(status(), "12件");
    assert.equal(shown().length, 12);
    assert.equal(more().hidden, true);
    assert.equal(document.querySelector("[data-nw-cms-search-empty]").hidden, true);
    type("なし");
    assert.equal(status(), "0件");
    assert.equal(more().hidden, true);
    cleanup();
    assert.equal(folded(), 18, `${tag}: cleanup restores the SSR structure`);
    assert.equal(document.querySelectorAll("[data-nw-cms-later]").length, 0);
    assert.equal(more().hidden, false);
    assert.equal(summary.hasAttribute("role"), false);
    dom.window.close();
    const shared = open("?q=%E6%A1%88%E5%86%85+2");
    initializeSitePresentation(shared.document);
    assert.equal(shared.shown().length, 12, "a shared URL restores the same result");
    assert.equal(shared.status(), "12件");
    shared.dom.window.close();
  }
});

test("A CMS list can publish 500 items, beyond the authored document limit (#969)", () => {
  const model = schema(), pageId = "large-list";
  const items = Array.from({ length: 500 }, (_, index) => parseCmsItemRevision({ ...post, itemId: `large-${index}`, siteId,
    schemaRevision: model.schemaRevision, revision: `rev-${index}`, values: { "field-title": `項目 ${index}`, "field-slug": `large-${index}`, "field-summary": "あ".repeat(4000) } }, model));
  const cell = (index) => ({ type: "element", tag: "span", id: `cell-${index}`, children: [{ type: "text", text: "項目" }] });
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "Large", tokens: {}, body: [
    { type: "element", tag: "input", id: "word", attrs: { type: "search", name: "word", "aria-label": "検索" }, children: [] },
    { type: "element", tag: "p", id: "status", children: [{ type: "text", text: "件数" }] },
    { type: "element", tag: "p", id: "empty", children: [{ type: "text", text: "該当する項目はありません。" }] },
    { type: "element", tag: "div", id: "cards", children: [{ type: "element", tag: "article", id: "card",
      children: Array.from({ length: 8 }, (_, index) => cell(index)) }] }
  ] });
  const bindings = { schemaVersion: 1, siteId, pageId, locale, lists: [{ templateNodeId: "card", collectionId: "posts", limit: 500,
    search: { inputNodeId: "word", statusNodeId: "status", emptyNodeId: "empty", fieldIds: ["field-title", "field-summary"] }, fields: [] }] };
  const projected = resolveCmsPageBindings(page, bindings, { schema: model, items });
  const html = renderManagedPageBody(projected, { blocks: {} });
  const search = [...html.matchAll(/data-nw-cms-search-text="([^"]*)"/gu)].map((match) => match[1]);
  assert.equal(search.length, 500);
  assert.ok(search.every((value) => value.length <= 1000), "search text is shortened for large lists");
  assert.ok(html.length < 2_000_000, `the page fits in the published HTML limit: ${html.length}`);
  // 投影後の文書は描画の印を含むので、同じ量の要素を持つ手書きの文書で、保存する文書の上限を確かめる。
  const spans = Array.from({ length: 5000 }, (_, index) => cell(`n${index}`));
  assert.throws(() => parsePageDocument({ ...page, body: [{ type: "element", tag: "div", id: "many", children: spans }] }), /too many nodes/u,
    "an authored document keeps the smaller limit");
});

test("CMS image fields fill an empty alt with the item title and keep authored or decorative alt text", () => {
  const model = schema(), pageId = "articles", cover = { provider: "cms-fixture", id: "cover-1" };
  const item = (id, values) => parseCmsItemRevision({ ...post, itemId: id, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + id,
    values: { "field-title": "  鎌倉の\n記事 ", "field-slug": id, ...values } }, model);
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "Stories", tokens: {}, body: [
    { type: "element", tag: "article", id: "story", children: [
      { type: "element", tag: "img", id: "story-cover", attrs: { src: "/fallback.png", alt: "" }, children: [] },
      { type: "element", tag: "img", id: "story-badge", attrs: { src: "/badge.svg", alt: "" }, children: [] },
      { type: "element", tag: "img", id: "story-named", attrs: { src: "/named.png", alt: "作者が書いた説明" }, children: [] }
    ] }
  ] });
  const bindings = { schemaVersion: 1, siteId, pageId, locale, lists: [{ templateNodeId: "story", collectionId: "posts", limit: 10, fields: [
    { nodeId: "story-cover", target: "image", fieldId: "field-cover" }, { nodeId: "story-named", target: "image", fieldId: "field-cover" }
  ] }] };
  const imageOrigins = new Map();
  const projected = resolveCmsPageBindings(page, bindings, { schema: model, items: [item("with-cover", { "field-cover": cover }), item("without-cover", {})] },
    { onBoundImage: (id, origin) => imageOrigins.set(id, origin) });
  assert.deepEqual(imageOrigins.get(projected.body[1].children[0].id), { collectionId: "posts", itemId: "without-cover", fieldId: "field-cover", alt: "" });
  assert.deepEqual(imageOrigins.get(projected.body[0].children[0].id), { collectionId: "posts", itemId: "with-cover", fieldId: "field-cover", alt: "鎌倉の 記事" });
  assert.equal(imageOrigins.has(projected.body[0].children[1].id), false);
  const alts = projected.body.map((card) => card.children.map((image) => image.attrs.alt));
  assert.deepEqual(alts, [["鎌倉の 記事", "", "作者が書いた説明"], ["", "", "作者が書いた説明"]],
    "only a bound image with a value takes the title; decorative images and authored alt text stay as they are");

  // alt の結び付けが画像の後にあっても、すべての結び付けの後で判定する。値のある alt はそのまま。
  const ordered = structuredClone(bindings);
  ordered.lists[0].fields.push({ nodeId: "story-cover", target: "attribute", attribute: "alt", fieldId: "field-summary" });
  const altFrom = (summary) => resolveCmsPageBindings(page, ordered, { schema: model,
    items: [item("ordered", { "field-cover": cover, "field-summary": summary })] }).body[0].children[0].attrs.alt;
  assert.equal(altFrom(""), "鎌倉の 記事");
  assert.equal(altFrom("写真の説明"), "写真の説明");
});

test("CMS list more lays the remaining cards out in the list's own container and can borrow a page button's look", () => {
  const model = schema(), pageId = "articles";
  const item = (id) => parseCmsItemRevision({ ...post, itemId: id, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + id,
    values: { "field-title": id, "field-slug": id } }, model);
  const articles = ["one", "two", "three"].map(item);
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "Stories", tokens: {}, body: [
    { type: "element", tag: "div", id: "grid", style: { base: { display: "flex", flexWrap: "wrap", gap: "20px" } }, children: [
      { type: "element", tag: "article", id: "story", style: { base: { width: "calc(33.3% - 20px)" } }, children: [
        { type: "element", tag: "h2", id: "title", children: [{ type: "text", text: "Title" }] }
      ] }
    ] },
    { type: "element", tag: "div", id: "more-button", style: { base: { width: 282, borderRadius: 20, backgroundColor: "#ffffff" } },
      children: [{ type: "element", tag: "p", id: "more-label", children: [{ type: "text", text: " 記事をもっと見る " }] }] }
  ] });
  const bindings = { schemaVersion: 1, siteId, pageId, locale, lists: [{ templateNodeId: "story", collectionId: "posts", limit: 1, more: true,
    moreButtonNodeId: "more-button", fields: [{ nodeId: "title", fieldId: "field-title", target: "text" }] }] };
  const projected = resolveCmsPageBindings(page, bindings, { schema: model, items: articles });
  assert.deepEqual(projected.body.map((node) => node.id), ["grid"], "the button node leaves its original place");
  const disclosure = projected.body[0].children[1], summary = disclosure.children[0];
  assert.equal(disclosure.tag, "details");
  assert.deepEqual(disclosure.style.base, { display: "contents" });
  assert.equal(summary.children[0].tag, "span");
  assert.deepEqual(summary.children[0].style, page.body[1].style, "the summary carries the button's look");
  assert.equal(summary.children[0].children[0].text, "記事をもっと見る");

  const html = renderPageToHtml(projected);
  // 公開出力は同じ宣言の規則を束ねるので、::details-content の selector がほかの selector と並ぶことがある。
  assert.match(html, /::details-content(?:,[^{}]+)?\{display:contents;\}/u);
  const dom = new JSDOM(html), { window } = dom;
  try {
    const details = window.document.querySelector("details"), hiddenCard = details.querySelector(":scope > article");
    assert.equal(window.getComputedStyle(details).display, "contents");
    assert.equal(window.getComputedStyle(hiddenCard).display, "none", "closed cards stay hidden");
    details.open = true;
    assert.notEqual(window.getComputedStyle(hiddenCard).display, "none");
  } finally { window.close(); }

  const fallback = resolveCmsPageBindings(page, { ...bindings, lists: [{ ...bindings.lists[0], moreButtonNodeId: undefined }] }, { schema: model, items: articles });
  assert.equal(fallback.body.length, 2, "without a button binding the page node stays where it is");
  assert.equal(fallback.body[0].children[1].children[0].children[0].text, "もっとみる");
  const disabled = parseCmsPageBindings({ ...bindings, lists: [{ ...bindings.lists[0], more: undefined }] }, page);
  assert.equal(disabled.lists[0].moreButtonNodeId, "more-button");
  const hidden = resolveCmsPageBindings(page, disabled, { schema: model, items: articles });
  assert.deepEqual(hidden.body.map((node) => node.id), ["grid"]);
  assert.deepEqual(hidden.body[0].children.map((node) => node.tag), ["article"]);
  const restored = { ...disabled, lists: [{ ...disabled.lists[0], more: true }] };
  assert.deepEqual(resolveCmsPageBindings(page, restored, { schema: model, items: articles }), projected);
  const searchable = parsePageDocument({ ...page, body: [...page.body,
    { type: "element", tag: "input", id: "search-box", attrs: { type: "search", name: "q", "aria-label": "検索" }, children: [] },
    { type: "element", tag: "p", id: "search-empty", children: [{ type: "text", text: "該当なし" }] }
  ] });
  const search = { inputNodeId: "search-box", statusNodeId: "more-label", emptyNodeId: "search-empty", fieldIds: ["field-title"] };
  assert.throws(() => resolveCmsPageBindings(searchable, { ...disabled, lists: [{ ...disabled.lists[0], search }] },
    { schema: model, items: articles }), /検索の要素は、他の結び付けや「もっとみる」と共用できません/u);
  const wrapped = parsePageDocument({ ...page, body: [{ type: "element", tag: "section", id: "wrapper", children: page.body }] });
  assert.throws(() => resolveCmsPageBindings(wrapped, { ...bindings, lists: [{ ...bindings.lists[0], moreButtonNodeId: "wrapper" }] }, { schema: model, items: articles }),
    /もっとみる/u, "an ancestor of the list cannot be the button");
  for (const moreButtonNodeId of ["missing", "title"]) {
    assert.throws(() => resolveCmsPageBindings(page, { ...bindings, lists: [{ ...bindings.lists[0], moreButtonNodeId }] }, { schema: model, items: articles }),
      /もっとみる/u, moreButtonNodeId);
  }
});

test("CMS lists and references that link to details leave out items without a detail page in the language (#780)", () => {
  const withRelated = { ...definition(postsDefinition()), fields: postsDefinition().fields.map((field) => ({ ...field, fieldId: fieldId(field.key) })) };
  const model = parseCmsSchema({ contractVersion: 2, siteId, schemaRevision: "schema-1", retiredFields: [],
    collections: [withRelated, definition(circlesDefinition()), definition(tagsDefinition())] });
  const revision = (collectionId, id, values) => parseCmsItemRevision({ collectionId, itemId: id, locale, siteId, schemaRevision: model.schemaRevision,
    revision: "rev-" + id, values: { "field-title": id, "field-slug": id, ...values } }, model);
  const circles = ["open", "closed"].map((id) => revision("circles", id, {}));
  const articles = ["one", "two", "three"].map((id) => revision("posts", id, { "field-related": ["open", "closed"] }));
  const element = (id, tag, children = [], attrs) => ({ type: "element", id, tag, children, ...(attrs ? { attrs } : {}) });
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId: "home", locale, revision: 1, title: "Home", tokens: {}, body: [
    element("card", "article", [element("card-link", "a", [{ type: "text", text: "Title" }], { href: "/posts" }),
      element("related", "div", [element("related-link", "a", [{ type: "text", text: "Circle" }], { href: "/circles" })])]),
    element("plain", "article", [element("plain-title", "h2", [{ type: "text", text: "Title" }])])
  ] });
  const bindings = { schemaVersion: 1, siteId, pageId: "home", locale, lists: [
    { templateNodeId: "card", collectionId: "posts", limit: 1, more: true, noindexWhenEmpty: true, fields: [{ nodeId: "card-link", fieldId: "field-title", target: "text" },
      { nodeId: "card-link", fieldId: "field-slug", target: "detail-link", path: "/posts" }],
    references: [{ templateNodeId: "related", fieldId: "field-related", fields: [{ nodeId: "related-link", fieldId: "field-slug", target: "detail-link", path: "/circles" }] }] },
    { templateNodeId: "plain", collectionId: "posts", limit: 5, fields: [{ nodeId: "plain-title", fieldId: "field-title", target: "text" }] }] };
  // 詳細ページ（テンプレートか汎用の詳細）を持つのは記事の one・three と、サークルの open だけ。
  const detailPaths = new Map([["posts/one", "/posts/one"], ["posts/three", "/posts/three"], ["circles/open", "/circles/open"]]);
  const listed = [];
  const resolve = (itemDetailPath) => resolveCmsPageBindings(page, bindings, { schema: model, items: [...articles, ...circles],
    onList: (entries) => listed.push(entries.map(({ itemId }) => itemId)), itemDetailPath });
  const html = renderPageToHtml(resolve((item) => detailPaths.get(`${item.collectionId}/${item.itemId}`) ?? null));
  assert.deepEqual([...html.matchAll(/href="([^"]+)"/gu)].map(([, href]) => href),
    ["/posts/one", "/circles/open", "/posts/three", "/circles/open"], "linked cards and references skip items without a detail page");
  assert.match(html, /<details[^>]*><summary[^>]*>もっとみる/u, "the show-more count follows the items that are left");
  assert.equal((html.match(/<h2/gu) ?? []).length, 3, "a list that does not link to details keeps every item");
  assert.deepEqual(listed, [["one", "three"], ["one", "two", "three"]]);

  // 詳細ページが1件も無ければ一覧は空で、noindexWhenEmpty でページを検索に出さない。決められない（undefined）項目は並べる。
  assert.equal(resolve(() => null).meta?.noindex, true);
  assert.equal(renderPageToHtml(resolve(() => undefined)).match(/href="\/posts\//gu).length, 3);
  assert.equal(resolve(undefined).meta?.noindex, undefined);
});

test("CMS list more keeps the first page visible and puts the remaining cards in an accessible disclosure", () => {
  const model = schema(), pageId = "articles";
  const item = (id) => parseCmsItemRevision({ ...post, itemId: id, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + id,
    values: { "field-title": id, "field-slug": id, "field-summary": "first\nsecond" } }, model);
  const articles = ["one", "two", "three", "four"].map(item);
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "Stories", tokens: {}, body: [
    { type: "element", tag: "div", id: "grid", children: [
      { type: "element", tag: "article", id: "story", children: [
        { type: "element", tag: "h2", id: "title", children: [{ type: "text", text: "Title" }] },
        { type: "element", tag: "p", id: "summary", children: [] }
      ] }
    ] }
  ] });
  const bindings = { schemaVersion: 1, siteId, pageId, locale, lists: [{ templateNodeId: "story", collectionId: "posts", limit: 1, more: true,
    fields: [{ nodeId: "title", fieldId: "field-title", target: "text" }, { nodeId: "summary", fieldId: "field-summary", target: "text" }] }] };
  const projected = resolveCmsPageBindings(page, bindings, { schema: model, items: articles });
  assert.equal(projected.body[0].children.length, 2, "one card plus the disclosure");
  assert.equal(projected.body[0].children[0].children[0].children[0].text, "one");
  assert.deepEqual(projected.body[0].children[0].children[1].children.map((node) => node.type === "text" ? node.text : node.tag), ["first", "br", "second"]);
  const html = renderPageToHtml(projected);
  const dom = new JSDOM(html);
  try {
    const disclosure = dom.window.document.querySelector("details");
    assert.ok(disclosure);
    assert.equal(disclosure.querySelector("summary").textContent, "もっとみる");
    assert.equal(disclosure.querySelectorAll(":scope > article").length, 3);
    assert.equal(disclosure.open, false);
    disclosure.querySelector("summary").click();
    assert.equal(disclosure.open, true);
  } finally { dom.window.close(); }
  const englishPage = parsePageDocument({ ...page, locale: "en" });
  const english = resolveCmsPageBindings(englishPage, { ...bindings, locale: "en" }, { schema: model, items: articles.map((entry) => ({ ...entry, locale: "en" })) });
  assert.match(renderPageToHtml(english), /<summary[^>]*>See more<\/summary>/u);

  const listPage = parsePageDocument({ ...page, pageId: "article-list", body: [{ type: "element", tag: "ul", id: "article-list",
    style: { base: { display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "20px" } },
    children: [{ type: "element", tag: "li", id: "story", children: page.body[0].children[0].children }] }] });
  const listBindings = { ...bindings, pageId: "article-list" };
  const listProjection = resolveCmsPageBindings(listPage, listBindings, { schema: model, items: articles });
  const listHtml = renderPageToHtml(listProjection);
  const listDom = new JSDOM(listHtml);
  try {
    const list = listDom.window.document.querySelector("ul");
    assert.equal(list.children.length, 2, "one visible list item and one valid disclosure wrapper");
    const disclosure = list.children[1].querySelector("details");
    assert.ok(disclosure);
    assert.equal(disclosure.querySelector(":scope > ul").children.length, 3, "overflow items remain list items inside a nested list");
    disclosure.open = true;
    assert.equal(listDom.window.getComputedStyle(disclosure.querySelector(":scope > ul")).display, "grid", "the nested list keeps the list's own layout");
  } finally { listDom.window.close(); }
  const orderedPage = parsePageDocument({ ...listPage, pageId: "ordered-article-list", body: [{ ...listPage.body[0], id: "ordered-list", tag: "ol", attrs: { start: 7, reversed: true } }] });
  const orderedProjection = resolveCmsPageBindings(orderedPage, { ...listBindings, pageId: "ordered-article-list" }, { schema: model, items: articles });
  const orderedDom = new JSDOM(renderPageToHtml(orderedProjection));
  try {
    const overflowList = orderedDom.window.document.querySelector("details > ol");
    assert.ok(overflowList);
    assert.equal(overflowList.getAttribute("start"), "6", "overflow numbering continues after the initially visible reversed item");
    assert.equal(overflowList.hasAttribute("reversed"), true);
  } finally { orderedDom.window.close(); }
  const reversedPage = parsePageDocument({ ...listPage, pageId: "reversed-article-list", body: [{ ...listPage.body[0], id: "reversed-list", tag: "ol", attrs: { reversed: true } }] });
  const reversedProjection = resolveCmsPageBindings(reversedPage, { ...listBindings, pageId: "reversed-article-list" }, { schema: model, items: articles });
  const reversedDom = new JSDOM(renderPageToHtml(reversedProjection));
  try {
    const lists = reversedDom.window.document.querySelectorAll("ol");
    assert.equal(lists[0].getAttribute("start"), "4", "the visible reversed list uses the original total item count");
    assert.equal(lists[1].getAttribute("start"), "3", "overflow numbering continues when the source omits start");
  } finally { reversedDom.window.close(); }
  const orderedWithSiblingsPage = parsePageDocument({ ...listPage, pageId: "ordered-list-siblings", body: [{ type: "element", tag: "ol", id: "ordered-list-siblings", children: [
    { type: "element", tag: "li", id: "before", children: [{ type: "text", text: "before" }] }, listPage.body[0].children[0],
    { type: "element", tag: "li", id: "after", children: [{ type: "text", text: "after" }] }
  ] }] });
  const orderedWithSiblings = resolveCmsPageBindings(orderedWithSiblingsPage, { ...listBindings, pageId: "ordered-list-siblings" }, { schema: model, items: articles });
  const siblingsDom = new JSDOM(renderPageToHtml(orderedWithSiblings));
  try {
    const list = siblingsDom.window.document.querySelector("ol");
    const directItems = [...list.children];
    assert.equal(directItems[2].getAttribute("value"), "5", "the disclosure reserves all hidden item numbers before following siblings");
    assert.equal(orderedWithSiblings.body[0].children[2].style.base.listStyleType, "none", "the disclosure wrapper does not add a visible list marker");
    assert.equal(directItems[2].querySelector("details > ol").getAttribute("start"), "3", "the nested list starts after preceding siblings and visible items");
  } finally { siblingsDom.window.close(); }
  const orderedValueSiblingPage = parsePageDocument({ ...orderedWithSiblingsPage, pageId: "ordered-list-value-sibling", body: [{
    ...orderedWithSiblingsPage.body[0], id: "ordered-list-value-sibling",
    children: [{ ...orderedWithSiblingsPage.body[0].children[0], attrs: { value: 10 } }, ...orderedWithSiblingsPage.body[0].children.slice(1)]
  }] });
  const orderedValueSibling = resolveCmsPageBindings(orderedValueSiblingPage, { ...listBindings, pageId: "ordered-list-value-sibling" }, { schema: model, items: articles });
  const valueSiblingDom = new JSDOM(renderPageToHtml(orderedValueSibling));
  try {
    const directItems = [...valueSiblingDom.window.document.querySelector("ol").children];
    assert.equal(directItems[1].getAttribute("value"), "11", "the first CMS item follows a preceding li value reset");
    assert.equal(directItems[2].querySelector("details > ol").getAttribute("start"), "12");
    assert.equal(directItems[2].getAttribute("value"), "14", "the disclosure reserves the final hidden value before later siblings");
  } finally { valueSiblingDom.window.close(); }
  assert.throws(() => parseCmsPageBindings({ ...bindings, lists: [{ ...bindings.lists[0], more: false }] }), /more/u);
});

test("CMS list filters accept includes for references and multiple selects and reject other forms", () => {
  const model = schema(), pageId = "articles";
  const item = (id, values) => parseCmsItemRevision({ ...post, itemId: id, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + id,
    values: { "field-title": id, "field-slug": id, ...values } }, model);
  const items = [item("a", { "field-category": ["tag-1"], "field-days": ["mon", "sat"] }), item("b", { "field-category": ["tag-2"], "field-days": ["sat"] }),
    item("c", { "field-category": [], "field-days": ["mon"] })];
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "Stories", tokens: {}, body: [
    { type: "element", tag: "article", id: "story", children: [{ type: "element", tag: "a", id: "story-link", attrs: { href: "/" }, children: [{ type: "text", text: "Title" }] }] }
  ] });
  const bind = (filter) => ({ schemaVersion: 1, siteId, pageId, locale, lists: [{ templateNodeId: "story", collectionId: "posts", limit: 10,
    ...(filter ? { filter } : {}), fields: [{ nodeId: "story-link", target: "text", fieldId: "field-title" }] }] });
  const titles = (filter) => resolveCmsPageBindings(page, bind(filter), { schema: model, items }).body.map((node) => node.children[0].children[0].text);
  assert.deepEqual(titles({ fieldId: "field-days", includes: "sat" }), ["a", "b"]);
  assert.deepEqual(titles({ fieldId: "field-days", includes: "mon" }), ["a", "c"]);
  assert.deepEqual(titles({ fieldId: "field-category", includes: "tag-2" }), ["b"]);
  assert.deepEqual(titles({ fieldId: "field-category", includes: "missing-tag" }), []);
  assert.throws(() => titles({ fieldId: "field-days", equals: "sat" }), /絞り込みに使えません/u, "equals still rejects multiple selects");
  assert.deepEqual(titles({ fieldId: "field-kind", equals: "news" }), []);
  assert.equal(parseCmsPageBindings(bind({ fieldId: "field-days", includes: "sat" }), { siteId, pageId, locale }).lists[0].filter.includes, "sat");
  for (const filter of [{ fieldId: "field-days" }, { fieldId: "field-days", equals: "sat", includes: "sat" }, { fieldId: "field-days", includes: 1 }]) {
    assert.throws(() => parseCmsPageBindings(bind(filter), { siteId, pageId, locale }), /filter|string/u);
  }
  assert.throws(() => resolveCmsPageBindings(page, bind({ fieldId: "field-title", includes: "a" }), { schema: model, items }), /includes/u);
  assert.throws(() => resolveCmsPageBindings(page, bind({ fieldId: "field-kind", includes: "news" }), { schema: model, items }), /includes/u);
  assert.throws(() => resolveCmsPageBindings(page, bind({ fieldId: "field-days", includes: "fri" }), { schema: model, items }), /選択肢/u);
});

test("CMS detail templates can use opposite filters on the same collection", () => {
  const model = schema(), pageId = "story-detail";
  const item = (slug, days) => parseCmsItemRevision({ ...post, itemId: slug, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + slug,
    values: { "field-title": slug, "field-slug": slug, ...(days === undefined ? {} : { "field-days": days }) } }, model);
  const items = [item("weekend", ["sat", "mon"]), item("weekday", ["mon"]), item("undated", undefined)];
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "Story", tokens: {}, body: [
    { type: "element", tag: "h1", id: "story-title", children: [{ type: "text", text: "Title" }] }
  ] });
  const bind = (filter) => ({ schemaVersion: 1, siteId, pageId, locale, lists: [], detail: { collectionId: "posts", slugFieldId: "field-slug",
    filter, fields: [{ nodeId: "story-title", target: "text", fieldId: "field-title" }] } });
  const resolve = (filter, detail) => resolveCmsPageBindings(page, bind(filter), { schema: model, items }, { detail });
  const includes = { fieldId: "field-days", includes: "sat" }, excludes = { fieldId: "field-days", excludes: "sat" };
  assert.equal(resolve(includes, { slug: "weekend" }).body[0].children[0].text, "weekend");
  assert.equal(resolve(includes, { itemId: "weekday" }), null);
  assert.equal(resolve(excludes, { slug: "weekend" }), null);
  assert.equal(resolve(excludes, { slug: "weekday" }).body[0].children[0].text, "weekday");
  assert.equal(resolve(excludes, { itemId: "undated" }).body[0].children[0].text, "undated");
  assert.throws(() => resolve({ ...includes, excludes: "sat" }, { slug: "weekend" }), /exactly one/u);
  assert.throws(() => resolve({ fieldId: "field-kind", excludes: "news" }, { slug: "weekend" }), /複数選択/u);
  assert.throws(() => resolve({ fieldId: "field-days", includes: "fri" }, { slug: "weekend" }), /有効な選択肢/u);
});

test("CMS bindings repeat referenced items in field order on list cards and detail pages", () => {
  const posts = definition(postsDefinition());
  posts.fields.push({ fieldId: "field-related", key: "related", label: "Related circles", type: "reference", multiple: true, collectionId: "circles", placement: "side" });
  const circles = definition(circlesDefinition());
  circles.fields.push({ fieldId: "field-posts", key: "posts", label: "Related posts", type: "reference", multiple: true, collectionId: "posts", placement: "side" });
  const model = parseCmsSchema({ contractVersion: 2, siteId, schemaRevision: "schema-references", retiredFields: [],
    collections: [posts, circles, definition(tagsDefinition())] });
  const postItem = (id, related = [], cover = null) => parseCmsItemRevision({ collectionId: "posts", itemId: id, siteId,
    schemaRevision: model.schemaRevision, locale, revision: "rev-" + id,
    values: { "field-title": id, "field-slug": id, "field-related": related, "field-cover": cover } }, model);
  const circleItem = (id, title, postIds = [], photo = null, host = title) => parseCmsItemRevision({ collectionId: "circles", itemId: id, siteId,
    schemaRevision: model.schemaRevision, locale, revision: "rev-" + id,
    values: { "field-title": title, "field-slug": id, "field-posts": postIds, "field-photo": photo, "field-host": host } }, model);
  const postA = postItem("post-a", [], { provider: "fixture", id: "post-photo-a" }), postB = postItem("post-b", ["circle-b", "circle-empty", "circle-a"], { provider: "fixture", id: "post-photo-b" });
  const circleA = circleItem("circle-a", "Circle A", ["post-b", "post-a"], { provider: "fixture", id: "circle-photo-a" });
  const circleB = circleItem("circle-b", "Circle B", [], { provider: "fixture", id: "circle-photo-b" });
  const circleEmpty = circleItem("circle-empty", "Empty circle", [], null, "");
  const page = (pageId, body) => parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "References", tokens: {}, body });
  const element = (id, tag, children, attrs) => ({ type: "element", id, tag, children, ...(attrs ? { attrs } : {}) });
  const text = (value) => [{ type: "text", text: value }];

  const listPage = page("posts", [element("post-card", "article", [element("post-title", "h2", text("Title")),
    element("circle-list", "ul", [element("circle-ref", "li", [element("circle-photo", "img", [], { src: "/fallback.png", alt: "Circle" }),
      element("circle-link", "a", text("Circle"), { href: "/circles" })])])])]);
  const listBindings = { schemaVersion: 1, siteId, pageId: "posts", locale, lists: [{ templateNodeId: "post-card", collectionId: "posts", limit: 1,
    fields: [{ nodeId: "post-title", fieldId: "field-title", target: "text" }], references: [{ templateNodeId: "circle-ref", fieldId: "field-related", fields: [
      { nodeId: "circle-photo", fieldId: "field-photo", target: "image" }, { nodeId: "circle-link", fieldId: "field-title", target: "text" },
      { nodeId: "circle-link", fieldId: "field-slug", target: "detail-link", path: "/circles" },
      { nodeId: "circle-ref", fieldId: "field-host", target: "attribute", attribute: "title", hideWhenEmpty: true }
    ] }] }] };
  const listResult = resolveCmsPageBindings(listPage, listBindings, { schema: model, items: [postB, circleA, circleB, circleEmpty] });
  const repeatedCircles = listResult.body[0].children[1].children;
  assert.deepEqual(repeatedCircles.map(({ children }) => children[1].children[0].text), ["Circle B", "Circle A"]);
  assert.deepEqual(repeatedCircles.map(({ children }) => children[1].attrs.href), ["/circles/circle-b", "/circles/circle-a"]);
  assert.deepEqual(repeatedCircles.map(({ children }) => children[0].asset), [circleB.values["field-photo"], circleA.values["field-photo"]]);
  assert.deepEqual(repeatedCircles.map(({ attrs }) => attrs.title), ["Circle B", "Circle A"], "empty reference roots are omitted");
  assert.throws(() => resolveCmsPageBindings(listPage, listBindings, { schema: model, items: [postB, circleA, circleB, circleEmpty] }, {
    listItemRevisions: [{ collectionId: "posts", itemId: "other-site-item", revision: "rev-other-site-item" }]
  }), /CMS item scope mismatch/u);

  const detailPage = page("circle", [element("circle-title", "h1", text("Name")),
    element("post-list", "ul", [element("post-ref", "li", [element("post-photo", "img", [], { src: "/fallback.png", alt: "Post" }),
      element("post-link", "a", text("Post"), { href: "/posts" })])])]);
  const detailBindings = { schemaVersion: 1, siteId, pageId: "circle", locale, lists: [], detail: { collectionId: "circles", slugFieldId: "field-slug",
    fields: [{ nodeId: "circle-title", fieldId: "field-title", target: "text" }], references: [{ templateNodeId: "post-ref", fieldId: "field-posts", fields: [
      { nodeId: "post-photo", fieldId: "field-cover", target: "image" }, { nodeId: "post-link", fieldId: "field-title", target: "text" },
      { nodeId: "post-link", fieldId: "field-slug", target: "detail-link", path: "/posts" }
    ] }] } };
  const detailResult = resolveCmsPageBindings(detailPage, detailBindings, { schema: model, items: [circleA, postA, postB] }, { detail: { slug: "circle-a" } });
  const referencedPosts = detailResult.body[1].children;
  assert.deepEqual(referencedPosts.map(({ children }) => children[1].children[0].text), ["post-b", "post-a"]);
  assert.deepEqual(referencedPosts.map(({ children }) => children[1].attrs.href), ["/posts/post-b", "/posts/post-a"]);
  assert.deepEqual(referencedPosts.map(({ children }) => children[0].asset), [postB.values["field-cover"], postA.values["field-cover"]]);
});

test("CMS list filters can follow the current detail item and exclude it from same-collection lists", () => {
  const full = (source) => ({ ...source, titleField: fieldId(source.titleField), slugField: fieldId(source.slugField), imageField: fieldId(source.imageField),
    subtitleField: fieldId(source.subtitleField), fields: source.fields.map((field) => ({ ...field, fieldId: fieldId(field.key) })) });
  const model = parseCmsSchema({ contractVersion: 2, siteId, schemaRevision: "schema-1", retiredFields: [],
    collections: [full(postsDefinition()), full(circlesDefinition()), full(tagsDefinition())] });
  const circle = { collectionId: "circles", itemId: "c1", locale }, pageId = "circle-detail";
  const item = (target, id, values) => parseCmsItemRevision({ ...target, itemId: id, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + id,
    values: { "field-title": id, "field-slug": id, ...values } }, model);
  const items = [item(circle, "c1", {}), item(circle, "c2", {}), item(circle, "c3", {}),
    item(post, "a", { "field-related": ["c1"], "field-category": ["tag-1"] }), item(post, "b", { "field-related": ["c2"] }),
    item(post, "c", { "field-related": ["c3", "c1"] }), item(post, "d", { "field-related": [] })];
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "Circle", tokens: {}, body: [
    { type: "element", tag: "h1", id: "head", children: [{ type: "text", text: "Name" }] },
    { type: "element", tag: "article", id: "story", children: [{ type: "element", tag: "a", id: "story-link", attrs: { href: "/" }, children: [{ type: "text", text: "Title" }] }] },
    { type: "element", tag: "li", id: "other", children: [{ type: "element", tag: "span", id: "other-name", children: [{ type: "text", text: "Name" }] }] }
  ] });
  const list = (extra) => ({ templateNodeId: "story", collectionId: "posts", limit: 10, fields: [{ nodeId: "story-link", target: "text", fieldId: "field-title" }], ...extra });
  const other = (extra) => ({ templateNodeId: "other", collectionId: "circles", limit: 2, order: { fieldId: "field-title", direction: "asc" },
    fields: [{ nodeId: "other-name", target: "text", fieldId: "field-title" }], ...extra });
  const bind = (lists, detail = { collectionId: "circles", slugFieldId: "field-slug", fields: [{ nodeId: "head", target: "text", fieldId: "field-title" }] }) => ({ schemaVersion: 1, siteId, pageId, locale, lists, ...(detail ? { detail } : {}) });
  const resolve = (bindings, slug = "c1") => resolveCmsPageBindings(page, bindings, { schema: model, items }, { detail: { slug } });
  const names = (document) => document.body.slice(1).map((node) => node.children[0].children[0].text).filter((name) => name !== "Name" && name !== "Title");
  const filter = { fieldId: "field-related", includes: { current: true } };
  assert.deepEqual(names(resolve(bind([list({ filter })]))), ["a", "c"], "single and multiple references containing the current item");
  assert.deepEqual(names(resolve(bind([list({ filter })]), "c2")), ["b"]);
  assert.deepEqual(names(resolve(bind([list({ filter })]), "c3")), ["c"]);
  assert.deepEqual(names(resolve(bind([list({ filter: { fieldId: "field-related", includes: "c1" } })]), "c2")), ["a", "c"], "string includes is unchanged");
  assert.deepEqual(parseCmsPageBindings(bind([list({ filter })]), { siteId, pageId, locale }).lists[0].filter, filter);
  // excludeCurrent は、同じコレクションの一覧から表示中の項目だけを外し、件数は除いた後に数える。
  assert.deepEqual(names(resolve(bind([other({ excludeCurrent: true })]))), ["c2", "c3"], "limit counts after exclusion");
  assert.deepEqual(names(resolve(bind([other()]))), ["c1", "c2"]);
  assert.equal(parseCmsPageBindings(bind([other({ excludeCurrent: true })]), { siteId, pageId, locale }).lists[0].excludeCurrent, true);
  for (const invalid of [{ current: false }, { current: true, extra: 1 }, {}]) {
    assert.throws(() => parseCmsPageBindings(bind([list({ filter: { fieldId: "field-related", includes: invalid } })]), { siteId, pageId, locale }), /current|unknown field/u);
  }
  assert.throws(() => parseCmsPageBindings(bind([other({ excludeCurrent: false })]), { siteId, pageId, locale }), /excludeCurrent/u);
  // 詳細が無い、または詳細と別のコレクションなら拒否する。
  assert.throws(() => resolveCmsPageBindings(page, bind([list({ filter })], null), { schema: model, items }), /詳細の結び付け/u);
  assert.throws(() => resolveCmsPageBindings(page, bind([other({ excludeCurrent: true })], null), { schema: model, items }), /詳細の結び付け/u);
  assert.throws(() => resolve(bind([list({ filter: { fieldId: "field-category", includes: { current: true } } })])), /詳細のコレクションと違います/u);
  assert.throws(() => resolve(bind([list({ filter })], { collectionId: "posts", slugFieldId: "field-slug", fields: [{ nodeId: "head", target: "text", fieldId: "field-title" }] })), /詳細のコレクションと違います/u);
  assert.throws(() => resolve(bind([list({ excludeCurrent: true })])), /同じコレクション/u);
  assert.throws(() => resolve(bind([list({ filter: { fieldId: "field-days", includes: { current: true } } })])), /詳細のコレクションと違います/u);
});

// discovery の JSON Schema の部分集合（type・const・enum・pattern・長さ・oneOf・object・array）だけを確かめる。
function schemaAccepts(schema, value) {
  if (schema === true) return true;
  if (schema === false) return false;
  if (schema.oneOf) return schema.oneOf.filter((entry) => schemaAccepts(entry, value)).length === 1;
  if ("const" in schema && value !== schema.const) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === "string" && (typeof value !== "string" || schema.pattern && !new RegExp(schema.pattern, "u").test(value)
    || schema.minLength !== undefined && value.length < schema.minLength || schema.maxLength !== undefined && value.length > schema.maxLength)) return false;
  if (schema.type === "integer" && (!Number.isInteger(value) || schema.minimum !== undefined && value < schema.minimum || schema.maximum !== undefined && value > schema.maximum)) return false;
  if (schema.type === "array") return Array.isArray(value) && (schema.minItems === undefined || value.length >= schema.minItems)
    && (schema.maxItems === undefined || value.length <= schema.maxItems) && (!schema.uniqueItems || new Set(value).size === value.length)
    && value.every((entry) => schemaAccepts(schema.items, entry));
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value) || (schema.required ?? []).some((key) => !(key in value))) return false;
    return Object.entries(value).every(([key, entry]) => schema.properties?.[key] ? schemaAccepts(schema.properties[key], entry)
      : schema.additionalProperties !== false && schemaAccepts(schema.additionalProperties ?? true, entry));
  }
  return true;
}

test("CMS list refine: readers filter and sort released items with the insertion presets (#969)", () => {
  const posts = postsDefinition();
  posts.fields.push({ key: "fee", label: "料金", type: "number", unit: "円", placement: "side" },
    { key: "open", label: "体験できる", type: "boolean", placement: "side" });
  const model = parseCmsSchema({ contractVersion: 2, siteId, schemaRevision: "schema-1", retiredFields: [], collections: [definition(posts), definition(tagsDefinition())] });
  const item = (collectionId, itemId, values) => parseCmsItemRevision({ collectionId, itemId, locale, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + itemId,
    values: { "field-title": itemId, ...(collectionId === "posts" ? { "field-slug": itemId } : {}), ...values } }, model);
  const items = [
    item("posts", "yoga", { "field-title": "朝ヨガ", "field-days": ["mon"], "field-category": ["tag-health"], "field-fee": 500, "field-open": true, "field-eventAt": "2026-12-01T00:00:00Z" }),
    item("posts", "night", { "field-title": "夜の会", "field-days": ["sat"], "field-category": ["tag-social"], "field-fee": 3000, "field-open": false, "field-eventAt": "2026-12-20T16:00:00Z" }),
    item("posts", "talk", { "field-title": "相談室", "field-days": ["mon", "sat"] }),
    item("tags", "tag-health", { "field-title": "健康" }),
    item("tags", "tag-social", { "field-title": "交流" }),
    item("tags", "tag-unused", { "field-title": "使わない分類" })
  ];
  let serial = 0;
  const preset = (name) => listFilterInsertionPresets.find(({ id }) => id === "list-filter-" + name).create({ id: () => "p" + ++serial });
  const parts = { days: preset("choice"), category: preset("single"), fee: preset("number"), date: preset("date"), open: preset("boolean"), sort: preset("sort"), result: preset("result") };
  const template = (part) => part.children[1].children[0].id;
  const [minFee, , maxFee] = parts.fee.children[1].children, [minDate, , maxDate] = parts.date.children[1].children;
  const [status, empty, clear] = parts.result.children;
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId: "find", locale, revision: 1, title: "探す", tokens: {}, body: [
    { type: "element", tag: "input", id: "word", attrs: { type: "search", name: "word", "aria-label": "検索" }, children: [] },
    ...Object.values(parts),
    { type: "element", tag: "div", id: "cards", children: [{ type: "element", tag: "article", id: "card", style: { base: { display: "flex" } }, children: [
      { type: "element", tag: "h2", id: "card-title", children: [{ type: "text", text: "Title" }] }] }] }
  ] });
  const list = { templateNodeId: "card", collectionId: "posts", limit: 100,
    search: { inputNodeId: "word", statusNodeId: status.id, emptyNodeId: empty.id, fieldIds: ["field-title"] },
    refine: { clearNodeId: clear.id, filters: [
      { fieldId: "field-days", templateNodeId: template(parts.days) },
      { fieldId: "field-category", templateNodeId: template(parts.category) },
      { fieldId: "field-fee", minNodeId: minFee.id, maxNodeId: maxFee.id },
      { fieldId: "field-eventAt", minNodeId: minDate.id, maxNodeId: maxDate.id, timeZone: "Asia/Tokyo" },
      { fieldId: "field-open", inputNodeId: parts.open.children[0].id }
    ], sort: { templateNodeId: template(parts.sort), options: [{ label: "標準の順" }, { label: "安い順", fieldId: "field-fee", direction: "asc" },
      { label: "高い順", fieldId: "field-fee", direction: "desc" }] } },
    fields: [{ nodeId: "card-title", target: "text", fieldId: "field-title" }] };
  const bindings = { schemaVersion: 1, siteId, pageId: "find", locale, lists: [list] };
  assert.equal(schemaAccepts(pageCmsBindingsSchema, bindings), true);
  assert.deepEqual(cmsPageBindingProblems(page, parseCmsPageBindings(bindings, page), model), []);
  const projected = resolveCmsPageBindings(page, bindings, { schema: model, items });
  const html = renderManagedPageBody(projected, { blocks: {} });
  const open = (query = "") => {
    const dom = new JSDOM(`<!doctype html><html lang="ja"><body>${html}</body></html>`, { url: "https://example.com/find" + query });
    const document = dom.window.document;
    const titles = () => [...document.querySelectorAll("article:not([hidden]) h2")].map((node) => node.textContent);
    const box = (label) => [...document.querySelectorAll("label")].find((node) => node.textContent.trim() === label).querySelector("input");
    const change = (input, value) => {
      if (value === undefined) input.click(); else { input.value = value; input.dispatchEvent(new dom.window.Event("change", { bubbles: true })); }
    };
    const field = (label) => document.querySelector(`input[aria-label="${label}"]`);
    return { dom, document, titles, box, change, field, count: () => document.querySelector("[data-nw-cms-search-status]").textContent };
  };

  const still = open();
  assert.deepEqual(still.titles(), ["朝ヨガ", "夜の会", "相談室"], "without the runtime every released item is readable");
  assert.equal(still.box("月").disabled, true, "controls wait for the runtime");
  assert.deepEqual([...still.document.querySelectorAll('[role="group"]')].map((node) => node.getAttribute("aria-label")), ["曜日", "カテゴリ", "並び順"]);
  assert.deepEqual([...still.document.querySelectorAll('[role="group"][aria-label="カテゴリ"] label')].map((node) => node.textContent.trim()), ["すべて", "健康", "交流"],
    "reference options are the titles of the used items, and a single choice starts with all");
  still.dom.window.close();

  const page1 = open(), { document, titles, box, change, field, count, dom } = page1;
  const cleanup = initializeSitePresentation(document);
  assert.equal(count(), "3件");
  assert.equal(box("月").disabled, false);
  assert.ok(box("すべて").name && box("すべて").name === box("健康").name, "radios share a name for arrow key navigation");
  change(box("月"));
  assert.deepEqual(titles(), ["朝ヨガ", "相談室"]);
  change(box("土"));
  assert.deepEqual(titles(), ["朝ヨガ", "夜の会", "相談室"], "choices of one field are OR");
  change(box("交流"));
  assert.deepEqual(titles(), ["夜の会"], "different fields are AND");
  change(box("すべて"));
  change(box("土"));
  change(field("下限"), "1");
  assert.deepEqual(titles(), ["朝ヨガ"], "an item without a number leaves a range");
  change(field("下限"), "");
  change(field("上限"), "500");
  assert.deepEqual(titles(), ["朝ヨガ"]);
  change(field("上限"), "");
  change(field("開始日"), "2026-12-21");
  assert.deepEqual(titles(), [], "no item is both on monday and from the 21st");
  assert.equal(document.querySelector("[data-nw-cms-search-empty]").hidden, false);
  change(box("月"));
  assert.deepEqual(titles(), ["夜の会"], "dates are compared in the filter time zone");
  change(field("開始日"), "");
  change(box("条件名"));
  assert.deepEqual(titles(), ["朝ヨガ"], "boolean keeps only true");
  change(box("条件名"));
  const word = document.querySelector('input[type="search"]');
  word.value = "会";
  word.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.deepEqual(titles(), ["夜の会"], "keyword search combines with filters");
  word.value = "";
  word.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  change(box("高い順"));
  assert.deepEqual(titles(), ["夜の会", "朝ヨガ", "相談室"], "missing values come last in either direction");
  change(box("安い順"));
  assert.deepEqual(titles(), ["朝ヨガ", "夜の会", "相談室"]);
  change(box("高い順"));
  change(box("月"));
  assert.equal(count(), "2件");
  const shared = new URL(dom.window.location.href);
  assert.deepEqual(shared.searchParams.getAll("f_field-days"), ["mon"]);
  assert.equal(shared.searchParams.get("sort"), "field-fee:desc");
  const reopened = open(shared.search);
  initializeSitePresentation(reopened.document);
  assert.deepEqual(reopened.titles(), ["朝ヨガ", "相談室"], "a shared URL restores the same result");
  assert.equal(reopened.box("月").checked, true);
  assert.equal(reopened.box("高い順").checked, true);
  reopened.dom.window.close();

  const before = dom.window.location.search;
  clearButton().click();
  assert.equal(count(), "3件");
  assert.equal(dom.window.location.search, "");
  assert.deepEqual(titles(), ["朝ヨガ", "夜の会", "相談室"]);
  assert.equal(box("すべて").checked, true);
  assert.equal(box("標準の順").checked, true);
  dom.window.history.replaceState(null, "", before);
  dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
  assert.deepEqual(titles(), ["朝ヨガ", "相談室"], "going back restores the previous conditions");
  cleanup();
  assert.deepEqual(titles(), ["朝ヨガ", "夜の会", "相談室"], "cleanup restores the SSR order");
  assert.equal(box("月").disabled, true);
  dom.window.close();
  function clearButton() { return [...document.querySelectorAll("button")].find((node) => node.textContent === "条件をすべて外す"); }

  const invalid = (edit, pattern) => {
    const copy = structuredClone(bindings);
    edit(copy.lists[0]);
    assert.throws(() => resolveCmsPageBindings(page, copy, { schema: model, items }), pattern);
  };
  invalid((value) => { value.more = true; }, /invalid CMS list limit/u);
  invalid((value) => { value.refine.statusNodeId = status.id; }, /only without search/u);
  invalid((value) => { delete value.search; value.fields = []; }, /only without search/u);
  invalid((value) => { value.refine.filters[0].fieldId = "field-title"; }, /選択肢で絞り込めるのは/u);
  invalid((value) => { value.refine.filters[2].minNodeId = minDate.id; }, /duplicate CMS identifier/u);
  invalid((value) => { value.refine.filters[4].inputNodeId = "card-title"; }, /繰り返す要素の外/u);
  invalid((value) => { value.refine.sort.templateNodeId = template(parts.days); }, /duplicate CMS identifier|ラジオ/u);
  invalid((value) => { value.refine.sort.options[1].fieldId = "field-days"; }, /並べ替えに使えません/u);
  invalid((value) => { value.refine.sort.options[0] = { label: "安い順", fieldId: "field-fee", direction: "asc" }; }, /first sort option/u);
});

test("The pages discovery schema declares reference repeats, list search, date formats and current-item bindings (#588, #589, #594)", () => {
  const bindings = { schemaVersion: 1, siteId: "site", pageId: "page", locale: "ja", lists: [
    { templateNodeId: "story", collectionId: "posts", limit: 4, more: true, filter: { fieldId: "field-related", includes: { current: true } }, excludeCurrent: true,
      fields: [{ nodeId: "date", fieldId: "field-date", target: "text", format: { pattern: "YYYY/MM/DD", timeZone: "Asia/Tokyo" }, hideWhenEmpty: true },
        { nodeId: "link", fieldId: "field-url", target: "link", hideWhenEmpty: "card" }],
      references: [{ templateNodeId: "related-circle", fieldId: "field-related", fields: [{ nodeId: "related-name", fieldId: "field-title", target: "text" }] }] },
    { templateNodeId: "tag", collectionId: "posts", limit: 100, filter: { fieldId: "field-tags", includes: "tag-1" }, fields: [],
      search: { inputNodeId: "tag-search", statusNodeId: "tag-status", emptyNodeId: "tag-empty", fieldIds: ["field-title", "field-summary"] } }],
  detail: { collectionId: "circles", slugFieldId: "field-slug", fields: [{ nodeId: "head", fieldId: "field-title", target: "text", hideWhenEmpty: true }],
    references: [{ templateNodeId: "related-post", fieldId: "field-posts", fields: [{ nodeId: "related-post-title", fieldId: "field-title", target: "text" }] }] } };
  assert.equal(schemaAccepts(pageCmsBindingsSchema, bindings), true);
  assert.equal(schemaAccepts(pageCmsBindingsSchema, null), true);
  const changed = (edit) => { const copy = structuredClone(bindings); edit(copy); return schemaAccepts(pageCmsBindingsSchema, copy); };
  assert.equal(changed((copy) => { copy.detail.filter = { fieldId: "field-type", includes: "featured" }; }), true);
  assert.equal(changed((copy) => { copy.detail.filter = { fieldId: "field-type", excludes: "featured" }; }), true);
  assert.equal(changed((copy) => { copy.detail.filter = { fieldId: "field-type", includes: "featured", excludes: "regular" }; }), false);
  assert.equal(changed((copy) => { copy.detail.seo = { datePublished: ["field-date"], dateModified: ["field-date"],
    author: { fieldId: "field-writer", organization: { fieldId: "field-kinds", includes: "org" } } }; }), true);
  assert.equal(changed((copy) => { copy.detail.seo = { author: { organization: { fieldId: "field-kinds", includes: "org" } } }; }), false);
  assert.equal(changed((copy) => { copy.detail.filter = { fieldId: "field-type" }; }), false);
  assert.equal(changed((copy) => { copy.lists[0].excludeCurrent = false; }), false);
  assert.equal(changed((copy) => { copy.lists[0].more = false; }), false);
  assert.equal(changed((copy) => { copy.lists[1].limit = 500; }), true);
  assert.equal(changed((copy) => { copy.lists[1].limit = 501; }), false);
  assert.equal(changed((copy) => { copy.lists[1].limit = 1; }), true);
  assert.equal(changed((copy) => { copy.lists[1].more = true; }), false, "a show-more list takes up to 25 per page");
  assert.equal(changed((copy) => { copy.lists[1].more = true; copy.lists[1].limit = 25; }), true);
  assert.equal(changed((copy) => { delete copy.lists[1].search; copy.lists[1].limit = 26; }), false);
  assert.equal(changed((copy) => { copy.lists[1].search.fieldIds = []; }), false);
  assert.equal(changed((copy) => { copy.lists[0].filter.includes = { current: false }; }), false);
  assert.equal(changed((copy) => { copy.lists[0].fields[1].format = { pattern: "YYYY/MM/DD" }; }), false, "format is only for text");
  assert.equal(changed((copy) => { copy.lists[0].fields[0].format.pattern = "DD/MM"; }), false);
  assert.equal(changed((copy) => { copy.lists[0].fields[0].hideWhenEmpty = false; }), false);
});

class MemoryHost {
  schema = schema();
  drafts = new Map();
  state = new Map();
  revisions = new Map();
  receipts = new Map();
  snapshots = new Map();
  schedules = new Map();
  routeTables = [
    { siteId, locale, revision: "routes-ja-1", reservations: [] },
    { siteId, locale: "en", revision: "routes-en-1", reservations: [] },
  ];
  current = null;
  routeBlocked = false;
  sequence = 0;
  newId() { return `v-${++this.sequence}`; }
  constructor() {
    this.add(post, { "field-title": "海辺の案内", "field-slug": "coast", "field-category": [tag.itemId], "field-summary": "案内の下書き" });
    this.add(tag, { "field-title": "散歩" });
  }
  add(target, values) {
    const key = cmsItemKey(target);
    const item = parseCmsItemRevision({ ...target, siteId, revision: this.newId(), schemaRevision: this.schema.schemaRevision, values }, this.schema);
    this.drafts.set(key, item);
    this.revisions.set(item.revision, item);
    this.state.set(key, { publishedRevision: null, publishedAt: null,
      schedule: null, tombstone: null, deliveryState: { state: "idle" }, ...this.state.get(key), draftRevision: item.revision });
    return item;
  }
  target(item) {
    return { ...item, siteId, contractVersion: 2, expectedSchemaRevision: this.schema.schemaRevision, expectedRevision: this.drafts.get(cmsItemKey(item)).revision };
  }
  save(input) {
    const gate = checkCmsWriteVersion(this.schema, input.contractVersion, input.expectedSchemaRevision);
    if (gate.status !== "allowed") return gate;
    const request = parseCmsDraftWrite(input, this.schema, "save"), key = cmsItemKey(request);
    const old = this.drafts.get(key);
    if (!old || this.state.get(key).tombstone || old.revision !== request.expectedRevision) return { status: "conflict" };
    return { status: "saved", item: this.add({ collectionId: request.collectionId, itemId: request.itemId, locale: request.locale }, request.values) };
  }
  remove(target) { this.state.set(cmsItemKey(target), removeCmsItem(this.state.get(cmsItemKey(target)), now)); }
  restore(target) { this.state.set(cmsItemKey(target), restoreCmsItem(this.state.get(cmsItemKey(target)))); }
  getItem(target) { return cmsWorkspaceItem(this.schema, this.drafts.get(cmsItemKey(target)), this.state.get(cmsItemKey(target)), presentation); }
  confirm(scope, operation, candidate) {
    return { ...scope, operation, candidate, operationId: this.newId(), expiresAt: "2026-11-26T11:00:00Z", confirmationToken: this.newId() };
  }
  input(plan) { return { siteId: plan.siteId, operationId: plan.operationId, confirmationToken: plan.confirmationToken }; }
  migrationDrafts() { return [...this.drafts.values()].map((item) => ({ item, tombstoned: this.state.get(cmsItemKey(item)).tombstone !== null })); }
  draftList() { return [...this.drafts.values()].filter((item) => !this.state.get(cmsItemKey(item)).tombstone); }
  planSchema(next, replacements = [], impact) {
    const routeTableVersions = this.routeTables.map(({ locale, revision }) => ({ locale, revision }));
    const request = parseCmsSchemaPlanInput({ siteId, expectedSchemaRevision: this.schema.schemaRevision, routeTableVersions, nextSchema: next, replacements }, siteId);
    const migration = planCmsMigrationWithRouteTables({ before: this.schema, next: request.nextSchema, items: this.migrationDrafts(),
      replacements: request.replacements, routeTables: this.routeTables, expectedRouteTableVersions: request.routeTableVersions, impact });
    assert.ok(migration);
    return { migration, confirmation: this.confirm(editor, "cms.schema.apply", migration) };
  }
  applySchema(scope, confirmation, replacements = [], impact) {
    if (!cmsRoleCapabilities(scope.actorId === owner.actorId ? "owner" : "editor").includes("cms.schema.apply")) return { status: "forbidden" };
    const checked = checkCmsSchemaApply(scope, this.input(confirmation), confirmation, now, this.schema, this.migrationDrafts(), this.routeTables, replacements, impact);
    if (checked.status !== "allowed") return checked;
    // Draft and schema switches are committed together. Previous revisions remain addressable.
    this.schema = checked.candidate.schema;
    for (const { previousRevision: _old, tombstoned: _tombstoned, values, ...target } of checked.candidate.items) this.add(target, values);
    for (const removed of checked.candidate.removedItems) {
      this.drafts.delete(cmsItemKey(removed));
      this.state.delete(cmsItemKey(removed));
    }
    return { status: "applied" };
  }
  context() {
    return { schema: this.schema, locale, currentReleaseId: this.current, routeTable: this.routeTables.find((table) => table.locale === locale),
      isRemoved: (item) => this.state.get(cmsItemKey(item))?.tombstone !== null,
      readRevision: ({ revision }) => this.revisions.get(revision),
      impact: () => this.routeBlocked ? [{ code: "route", path: "/posts/coast", message: "固定ページとの重複" }] : [] };
  }
  planRelease(items = this.draftList().map(pin), redirects = [], options = {}) {
    const context = this.context();
    return planCmsRelease({ siteId, locale, schemaRevision: this.schema.schemaRevision, routeTableRevision: context.routeTable.revision,
      expectedReleaseId: this.current, items, redirects, ...options }, this.newId(), context);
  }
  publish(scope, confirmation, input = this.input(confirmation)) {
    const receiptKey = `${scope.siteId}/${scope.actorId}/${input.operationId}`;
    const requestDigest = digest(input), prior = checkCmsReplay(scope, "cms.release.apply", input.operationId, requestDigest, this.receipts.get(receiptKey));
    if (prior.status !== "not_found") return prior;
    const checked = checkCmsReleaseApply(scope, input, confirmation, now, this.context());
    if (checked.status !== "allowed") return checked;
    const snapshot = checked.candidate.snapshot;
    const result = { releaseId: snapshot.releaseId, locale: snapshot.locale };
    this.commit(snapshot);
    this.receipts.set(receiptKey, { ...scope, operation: "cms.release.apply", operationId: input.operationId, requestDigest, result });
    return cmsOperationStatus(scope, "cms.release.apply", input.operationId, this.receipts.get(receiptKey));
  }
  commit(snapshot) {
    const selected = new Map(snapshot.items.map((item) => [cmsItemKey(item), item.revision]));
    this.current = snapshot.releaseId;
    this.routeTables = this.routeTables.map((table) => table.locale === snapshot.locale ? snapshot.routeTable : table);
    this.snapshots.set(snapshot.releaseId, snapshot);
    for (const [key, value] of this.state) {
      this.state.set(key, { ...value, publishedRevision: selected.get(key) ?? null, publishedAt: selected.has(key) ? now : null });
    }
  }
  // 予約の操作（cms.schedule.*）は契約から外した（#528）。ホストが予約の型を使うときは、release を確かめ直してから持つ。
  schedule(schedule) {
    const checked = revalidateCmsRelease(schedule.proposal, this.context());
    if (checked.status !== "allowed") return checked;
    schedule = structuredClone(schedule);
    this.schedules.set(schedule.id, schedule);
    for (const item of schedule.proposal.snapshot.items) this.state.get(cmsItemKey(item)).schedule = schedule;
    return checked;
  }
  runSchedule(scheduleId, time) {
    const schedule = this.schedules.get(scheduleId);
    if (!schedule || !dueCmsSchedule(schedule, time)) return "not_due";
    const checked = revalidateCmsRelease(schedule.proposal, this.context());
    if (checked.status !== "allowed") {
      schedule.state = "failed";
      return "failed";
    }
    this.commit(checked.candidate.snapshot);
    this.schedules.delete(scheduleId);
    for (const item of schedule.proposal.snapshot.items) this.state.get(cmsItemKey(item)).schedule = null;
    return "published";
  }
}

function revisedSchema(before) {
  const next = structuredClone(before);
  next.schemaRevision = "schema-2";
  const fields = next.collections[0].fields;
  const title = fields.find(({ fieldId }) => fieldId === "field-title");
  title.key = "headline";
  title.label = "見出し";
  const summary = fields.find(({ fieldId }) => fieldId === "field-summary");
  Object.assign(summary, { type: "tags" });
  delete summary.rows;
  delete summary.maxLength;
  const removed = fields.findIndex(({ fieldId }) => fieldId === "field-keywords");
  fields.splice(removed, 1);
  fields.push({ fieldId: "field-added", key: "added", label: "追加", type: "text", placement: "main" });
  return next;
}

function publish(host, plan = host.planRelease()) {
  assert.equal(plan.status, "ready");
  return host.publish(editor, host.confirm(editor, "cms.release.apply", plan.proposal));
}

function largeReleaseFixture(count, changeSlugs = false) {
  const host = new MemoryHost(), sample = host.drafts.get(cmsItemKey(post));
  const revisions = new Map(), items = [], reservations = [];
  for (let index = 0; index < count; index++) {
    const itemId = `post-${index}`, revision = `large-revision-${index}`, oldSlug = `old-${index}`;
    const slug = changeSlugs ? `new-${index}` : oldSlug;
    const item = { ...sample, itemId, revision, values: { ...sample.values, "field-slug": slug, "field-category": [] } };
    revisions.set(revision, item);
    items.push({ collectionId: "posts", itemId, revision });
    reservations.push({ kind: "cms-item", path: `/posts/${oldSlug}`, collectionId: "posts", itemId });
  }
  const routeTable = { siteId, locale, revision: "routes-ja-large", reservations };
  return {
    context: { ...host.context(), routeTable, readRevision: ({ revision }) => revisions.get(revision), isRemoved: () => false },
    input: { siteId, locale, schemaRevision: host.schema.schemaRevision, routeTableRevision: routeTable.revision,
      expectedReleaseId: null, items, redirects: [] },
  };
}

test("release items keep their first-publish and content-modified times while the published values stay the same (#704)", () => {
  const host = new MemoryHost();
  const t1 = "2026-11-01T00:00:00.000Z", t2 = "2026-11-02T00:00:00.000Z", t3 = "2026-11-03T00:00:00.000Z", t4 = "2026-11-04T00:00:00.000Z";
  const plan = (at, previous, initialTimes, context = host.context()) => {
    const planned = planCmsRelease({ siteId, locale, schemaRevision: host.schema.schemaRevision, routeTableRevision: context.routeTable.revision,
      expectedReleaseId: null, items: host.draftList().map(pin), redirects: [] }, host.newId(),
      { ...context, ...(at ? { now: at } : {}), previous, ...(initialTimes ? { initialTimes } : {}) });
    assert.equal(planned.status, "ready", JSON.stringify(planned));
    return planned.proposal.snapshot;
  };
  const times = (snapshot) => Object.fromEntries(snapshot.items.map(({ itemId, firstPublishedAt, contentModifiedAt }) =>
    [itemId, [firstPublishedAt ?? null, contentModifiedAt ?? null]]));
  const first = plan(t1, null);
  assert.deepEqual(times(first), { "post-1": [t1, t1], "tag-1": [t1, t1] }, "an item published for the first time gets both times");

  const draft = host.drafts.get(cmsItemKey(post));
  assert.equal(host.save({ ...host.target(post), values: { ...draft.values, "field-summary": "本文を直した" } }).status, "saved");
  const second = plan(t2, first);
  assert.deepEqual(times(second), { "post-1": [t1, t2], "tag-1": [t1, t1] }, "only the edited item gets a new content time");

  const edited = host.drafts.get(cmsItemKey(post));
  assert.equal(host.save({ ...host.target(post), values: edited.values }).status, "saved");
  assert.notEqual(host.drafts.get(cmsItemKey(post)).revision, edited.revision);
  const third = plan(t3, second);
  assert.deepEqual(times(third), times(second), "saving the same values again changes the revision but not the times");

  // 定義の移行：表示名の変更と field の追加。値が同じ項目の時刻は変えない。
  const next = structuredClone(host.schema);
  next.schemaRevision = "schema-2";
  Object.assign(next.collections[0].fields.find(({ fieldId }) => fieldId === "field-title"), { key: "headline", label: "見出し" });
  next.collections[0].fields.push({ fieldId: "field-added", key: "added", label: "追加", type: "text", placement: "main" });
  const { migration } = host.planSchema(next);
  assert.equal(host.applySchema(owner, host.confirm(owner, "cms.schema.apply", migration)).status, "applied");
  const migrated = plan(t4, third);
  assert.equal(migrated.schema.schemaRevision, "schema-2");
  assert.deepEqual(times(migrated), times(third), "a definition migration keeps the times of items whose values did not change");

  // 確定は確定のときの時刻で付け直す。時刻だけの違いは競合にしない。
  const proposal = { expectedReleaseId: null, snapshot: plan(t4, null) };
  const checked = revalidateCmsRelease(proposal, { ...host.context(), now: later, previous: null });
  assert.equal(checked.status, "allowed");
  assert.equal(checked.candidate.snapshot.items[0].firstPublishedAt, new Date(later).toISOString());

  // 前回の release にあって時刻の無い項目（旧形式）は、今ではなくホストの初期の時刻を引き継ぐ。値が変わった項目は内容の変更の時刻だけが今。
  const legacy = { ...migrated, items: migrated.items.map(({ firstPublishedAt: _first, contentModifiedAt: _modified, ...entry }) => entry) };
  const current = host.drafts.get(cmsItemKey(post));
  assert.equal(host.save({ ...host.target(post), values: { ...current.values, "field-summary": "旧形式の後に直した" } }).status, "saved");
  const seeded = [];
  const initial = (entry) => {
    seeded.push(entry.itemId);
    return entry.itemId === "tag-1" ? { firstPublishedAt: "2025-04-01T09:00:00+09:00", contentModifiedAt: "2025-03-01T00:00:00Z" }
      : { firstPublishedAt: "2025-01-01T00:00:00Z", contentModifiedAt: "2025-02-01T00:00:00Z" };
  };
  assert.deepEqual(times(plan(t4, legacy, initial)), { "post-1": ["2025-01-01T00:00:00.000Z", t4], "tag-1": ["2025-04-01T00:00:00.000Z", "2025-04-01T00:00:00.000Z"] },
    "an earlier content time than the first publication is raised to it");
  assert.deepEqual(seeded.sort(), ["post-1", "tag-1"]);
  assert.deepEqual(times(plan(t4, migrated, () => assert.fail("items with times need no initial time"))), { "post-1": [t1, t4], "tag-1": [t1, t1] });
  // 初期の時刻が無いホストでは、時刻の無い項目は時刻を持たないまま。
  assert.deepEqual(times(plan(t4, legacy)), { "post-1": [null, t4], "tag-1": [null, null] });
  // 取込（時刻を渡さない）は、新しい時刻を付けない。
  assert.deepEqual(times(plan(undefined, null)), { "post-1": [null, null], "tag-1": [null, null] });
});

test("discovery is authorized and v1 cannot write through either a stale or guessed version", () => {
  const host = new MemoryHost();
  assert.deepEqual(discoverCmsContract({ contractVersion: 1, siteId }), { siteId, schemaRevision: null, contractVersion: 1 });
  const discovery = discoverCmsContract(host.schema, cmsRoleCapabilities("editor"));
  assert.equal(discovery.contractVersion, 2);
  assert.deepEqual(parseCmsDiscovery(discovery, siteId), discovery);
  assert.throws(() => parseCmsDiscovery({ ...discovery, contractVersion: 3 }, siteId), /unsupported CMS contract version/u);
  assert.ok(discovery.operations.includes("cms.schema.plan"));
  assert.ok(discovery.operations.includes("cms.localization.items.command"));
  // 英語は項目の公開で日本語と一緒に出し、予約公開は無い（#528）。英語だけの公開と予約の操作は契約に無い。
  for (const removed of ["cms.localization.release.plan", "cms.localization.release.apply", "cms.schedule.create", "cms.schedule.cancel", "cms.schedule.status"]) {
    assert.ok(!discovery.operations.includes(removed), removed);
  }
  assert.throws(() => parseCmsDiscovery({ ...discovery, operations: [...discovery.operations, "cms.schedule.create"] }, siteId), /unknown CMS operation/u);
  assert.ok(!discovery.operations.includes("cms.schema.apply"));
  assert.equal(checkCmsWriteVersion({ contractVersion: 1, siteId }, undefined).status, "allowed");
  assert.equal(checkCmsWriteVersion(host.schema, 1).status, "unsupported_version");
  assert.equal(host.save({ siteId }).status, "unsupported_version");
  assert.equal(host.save({ ...host.target(post), expectedSchemaRevision: "old" }).status, "conflict");
  assert.equal(host.getItem(post).title, "海辺の案内");
  assert.throws(() => parseCollectionSchemaResult({ status: "ready", collections: host.schema.collections }), /unknown field/u);
  assert.throws(() => host.save({ ...host.target(post), values: { title: "old key" } }), /unknown field/u);
});

test("schema plan reports conversion and binding impacts and apply checks scope, role and stale drafts", () => {
  const host = new MemoryHost(), next = revisedSchema(host.schema);
  const { migration, confirmation } = host.planSchema(next, [], () => [{ code: "binding", fieldId: "field-keywords", message: "一覧がフィールドを使用" }]);
  assert.deepEqual(migration.problems.map(({ code }) => code), ["conversion", "binding"]);
  assert.ok(migration.changes.some(({ kind, fieldId }) => kind === "rename" && fieldId === "field-title"));
  assert.ok(migration.changes.some(({ kind, fieldId }) => kind === "add" && fieldId === "field-added"));
  assert.equal(host.applySchema(editor, confirmation).status, "forbidden");
  assert.equal(host.applySchema(owner, confirmation).status, "invalid_confirmation");
  const replacements = [{ ...post, values: { "field-summary": ["案内"] } }];
  const plan = host.planSchema(next, replacements);
  const approved = host.confirm(owner, "cms.schema.apply", plan.migration);
  assert.equal(plan.migration.problems.length, 0);
  assert.equal(host.applySchema(owner, approved, replacements).status, "applied");
  assert.deepEqual(host.getItem(post).values.summary, ["案内"]);
  assert.equal(host.getItem(post).values.headline, "海辺の案内");
  assert.deepEqual(host.schema.retiredFields, [{ collectionId: "posts", fieldId: "field-keywords" }]);
  const reuse = structuredClone(host.schema);
  reuse.schemaRevision = "schema-3";
  reuse.retiredFields = [];
  reuse.collections[0].fields.push({ fieldId: "field-keywords", key: "reused", label: "再利用", type: "tags", placement: "main" });
  assert.throws(() => host.planSchema(reuse), /retired field ID/u);
  const same = { ...structuredClone(host.schema), schemaRevision: "schema-4" };
  const stale = host.confirm(owner, "cms.schema.apply", host.planSchema(same).migration);
  host.add(post, { "field-title": "新しい案内", "field-slug": "coast" });
  assert.equal(host.applySchema(owner, stale).status, "conflict");
});

test("schema plan reports field hint and placement changes and preserves reordered fields", () => {
  const host = new MemoryHost(), next = structuredClone(host.schema);
  next.schemaRevision = "schema-2";
  const fields = next.collections[0].fields;
  fields[0].hint = "記事の見出しを入力";
  fields[1].placement = fields[1].placement === "side" ? "main" : "side";
  [fields[0], fields[1]] = [fields[1], fields[0]];

  const { migration } = host.planSchema(next);
  assert.ok(migration.changes.some(({ kind, fieldId }) => kind === "convert" && fieldId === fields[0].fieldId));
  assert.ok(migration.changes.some(({ kind, fieldId }) => kind === "convert" && fieldId === fields[1].fieldId));
  assert.deepEqual(migration.schema.collections[0].fields.map(({ fieldId }) => fieldId), fields.map(({ fieldId }) => fieldId));
});

test("schema plan keeps incomplete drafts and reports only the problems the change introduces", () => {
  const host = new MemoryHost(), untitled = { collectionId: "posts", itemId: "post-untitled", locale };
  host.add(untitled, {});
  const hidden = structuredClone(host.schema);
  hidden.schemaRevision = "schema-hidden";
  hidden.collections[0].fields.find(({ fieldId }) => fieldId === "field-summary").placement = "hidden";
  assert.deepEqual(host.planSchema(hidden).migration.problems, [], "an empty required title in a draft must not block a placement change");
  const required = structuredClone(host.schema);
  required.schemaRevision = "schema-required";
  required.collections[0].fields.find(({ fieldId }) => fieldId === "field-summary").required = true;
  assert.deepEqual(host.planSchema(required).migration.problems.map(({ itemId, fieldId }) => `${itemId}/${fieldId}`), ["post-untitled/field-summary"]);
});

test("removing a collection keeps its source revisions in the apply conflict check", () => {
  const host = new MemoryHost(), next = structuredClone(host.schema);
  next.schemaRevision = "schema-2";
  next.collections = next.collections.filter(({ id }) => id !== "tags");
  next.collections[0].fields = next.collections[0].fields.filter(({ fieldId }) => fieldId !== "field-category");
  const migration = host.planSchema(next).migration;
  assert.deepEqual(migration.removedItems, [{ collectionId: "tags", itemId: tag.itemId, locale, tombstoned: false, previousRevision: "v-2" }]);
  const confirmation = host.confirm(owner, "cms.schema.apply", migration);
  host.add(tag, { "field-title": "更新されたカテゴリ" });
  assert.equal(host.applySchema(owner, confirmation).status, "conflict");
});

test("schema migrations pin all locale route-table versions and stop when a route is reserved", () => {
  const host = new MemoryHost(), next = { ...structuredClone(host.schema), schemaRevision: "schema-2" };
  const { migration } = host.planSchema(next);
  const confirmation = host.confirm(owner, "cms.schema.apply", migration);
  assert.deepEqual(migration.routeTableVersions, [
    { locale: "en", revision: "routes-en-1" }, { locale: "ja", revision: "routes-ja-1" },
  ]);
  host.routeTables[0] = { ...host.routeTables[0], revision: "routes-ja-2" };
  assert.equal(host.applySchema(owner, confirmation).status, "conflict");

  const blocked = new MemoryHost();
  blocked.routeTables[0].reservations.push({ kind: "fixed-page", path: "/posts/coast", reservationId: "fixed-coast" });
  const blockedPlan = blocked.planSchema({ ...structuredClone(blocked.schema), schemaRevision: "schema-2" });
  assert.ok(blockedPlan.migration.problems.some(({ code, path }) => code === "route" && path === "/posts/coast"));
  assert.throws(() => parseCmsSchemaPlanInput({ siteId, expectedSchemaRevision: blocked.schema.schemaRevision,
    nextSchema: blocked.schema, replacements: [] }, siteId), /routeTableVersions/u);
});

test("release snapshot is immutable, rejects missing published references and keeps exact receipt scope", () => {
  const host = new MemoryHost();
  const bad = host.planRelease([pin(host.drafts.get(cmsItemKey(post)))]);
  assert.equal(bad.problems[0].code, "reference");
  const plan = host.planRelease(undefined, [{ from: "/posts/old-coast", to: "/posts/coast" }]);
  const confirmation = host.confirm(editor, "cms.release.apply", plan.proposal);
  assert.throws(() => checkCmsReleaseApply(editor, { ...host.input(confirmation), siteId: "another-site" }, confirmation, now, host.context()), /CMS site mismatch/u);
  const applied = host.publish(editor, confirmation);
  assert.equal(applied.status, "recorded");
  assert.deepEqual(host.publish(editor, confirmation), applied);
  assert.equal(host.publish(editor, confirmation, { ...host.input(confirmation), confirmationToken: "other" }).status, "conflict");
  assert.equal(host.publish(owner, confirmation).status, "invalid_confirmation");
  assert.equal(cmsOperationStatus({ ...editor, siteId: "second-site" }, "cms.release.apply", confirmation.operationId, [...host.receipts.values()][0]).status, "not_found");
  const previous = host.snapshots.get(applied.result.releaseId);
  assert.throws(() => { previous.items[0].values["field-title"] = "書き換え"; }, TypeError);
  host.add(post, { "field-title": "後から編集", "field-slug": "coast" });
  assert.equal(previous.items[0].values["field-title"], "海辺の案内");
  assert.equal(host.getItem(post).status, "changed");
  const invalidRedirect = host.planRelease(undefined, [{ from: "/posts/coast", to: "/posts/missing" }]);
  assert.ok(invalidRedirect.problems.some(({ code }) => code === "route"));
  const duplicate = { ...post, itemId: "post-2" };
  host.add(duplicate, { "field-title": "パスが同じ", "field-slug": "coast" });
  assert.equal(host.planRelease().problems[0].code, "route");
  assert.throws(() => host.planRelease(undefined, [], { locale: "en" }), /site or locale mismatch/u);
});

test("release assets are pinned to selected image and gallery fields and rechecked at apply", () => {
  const host = new MemoryHost();
  host.schema = parseCmsSchema({ ...host.schema, collections: host.schema.collections.map((collection) =>
    collection.id === "posts" ? { ...collection, fields: [...collection.fields,
      { fieldId: "field-gallery", key: "gallery", type: "gallery", label: "Gallery", captionLabel: "Caption", placement: "main" }] } : collection) });
  const cover = { provider: "fixture", id: "cover" }, slide = { provider: "fixture", id: "slide" };
  const coverAsset = { reference: cover, url: "/media/cover.webp", width: 800, height: 600, altText: "Cover" };
  const slideAsset = { reference: slide, url: "https://images.example.test/slide.webp", width: null, height: null, altText: "" };
  const unused = { ...slideAsset, reference: { provider: "fixture", id: "draft-only" } };
  const selectedValues = { "field-title": "公開記事", "field-slug": "story", "field-cover": cover,
    "field-gallery": [{ id: "", image: slide, caption: "Gallery image" }, { id: "", image: cover, caption: "" }] };
  const draft = host.add(post, selectedValues);
  const context = { ...host.context(), publicAssets: [unused, slideAsset, coverAsset] };
  const input = { siteId, locale, schemaRevision: host.schema.schemaRevision, routeTableRevision: context.routeTable.revision,
    expectedReleaseId: null, items: [pin(draft)], redirects: [] };
  const plan = planCmsRelease(input, "release-assets", context);
  assert.equal(plan.status, "ready");
  const { snapshot } = plan.proposal;
  assert.deepEqual(snapshot.assetManifest, [coverAsset, slideAsset]);
  assert.notEqual(snapshot.assetManifest[0], coverAsset);
  assert.ok(Object.isFrozen(snapshot.assetManifest[0].reference));
  assert.deepEqual(parseCmsReleaseAssetManifest(snapshot.schema, snapshot.items, snapshot.assetManifest), snapshot.assetManifest);
  assert.throws(() => parseCmsReleaseAssetManifest(snapshot.schema, snapshot.items, undefined), /unresolved public asset/u);
  assert.throws(() => parseCmsReleaseAssetManifest(snapshot.schema, snapshot.items, [...snapshot.assetManifest, unused]), /unreferenced public asset/u);
  assert.throws(() => parseCmsReleaseAssetManifest(snapshot.schema, snapshot.items, [coverAsset, { ...slideAsset, url: "//unsafe.example.test/slide" }]), /unsafe image URL/u);
  assert.equal(revalidateCmsRelease(plan.proposal, { ...context, publicAssets: [{ ...coverAsset, width: 801 }, slideAsset] }).status, "conflict");

  const noCover = planCmsRelease(input, "release-assets", { ...context, publicAssets: [slideAsset] });
  assert.equal(noCover.status, "invalid");
  assert.deepEqual(noCover.problems.map(({ fieldId }) => fieldId), ["field-cover", "field-gallery"]);
  for (const unsafeUrl of ["http://images.example.test/cover.png", "https://user:pass@images.example.test/cover.png", "javascript:alert(1)", "/%2fprivate.webp"]) {
    assert.equal(planCmsRelease(input, "release-assets", { ...context, publicAssets: [{ ...coverAsset, url: unsafeUrl }, slideAsset] }).status, "invalid");
  }
  const raw = host.add(post, { ...selectedValues, "field-cover": coverAsset.url,
    "field-gallery": [{ id: "", image: slideAsset.url, caption: "Raw URL" }] });
  const rawPlan = planCmsRelease({ ...input, items: [pin(raw)] }, "release-assets", context);
  assert.equal(rawPlan.status, "invalid");
  assert.deepEqual(rawPlan.problems.map(({ fieldId }) => fieldId), ["field-cover", "field-gallery"]);

  const textOnly = planCmsRelease({ ...input, items: [] }, "release-text-only", context);
  assert.equal(textOnly.status, "ready");
  const { assetManifest: _assetManifest, ...legacy } = textOnly.proposal.snapshot;
  assert.deepEqual(parseCmsReleaseAssetManifest(legacy.schema, legacy.items, undefined), []);
  assert.equal(revalidateCmsRelease({ ...textOnly.proposal, snapshot: legacy }, context).status, "allowed");
});

test("release routes reject fixed, template, and redirect-source conflicts and pin a slug-change redirect", () => {
  const fixed = new MemoryHost();
  fixed.routeTables[0].reservations.push({ kind: "fixed-page", path: "/posts/coast", reservationId: "fixed-coast" });
  assert.ok(fixed.planRelease().problems.some(({ code, path }) => code === "route" && path === "/posts/coast"));

  const template = new MemoryHost();
  template.routeTables[0].reservations.push({ kind: "template", path: "/posts/[slug]", reservationId: "post-template" });
  assert.ok(template.planRelease().problems.some(({ code }) => code === "route"));

  const redirectSource = new MemoryHost();
  redirectSource.routeTables[0].reservations.push({ kind: "fixed-page", path: "/posts/old-coast", reservationId: "old-coast-page" });
  assert.ok(redirectSource.planRelease(undefined, [{ from: "/posts/old-coast", to: "/posts/coast" }]).problems.some(({ code }) => code === "route"));

  const itemSource = new MemoryHost();
  publish(itemSource);
  assert.ok(itemSource.planRelease(undefined, [{ from: "/posts/coast", to: "/posts/new-coast" }]).problems.some(({ code, path }) => code === "route" && path === "/posts/coast"));

  const host = new MemoryHost();
  publish(host);
  const updated = host.add(post, { "field-title": "新しい海辺の案内", "field-slug": "new-coast", "field-category": [tag.itemId], "field-summary": "案内" });
  const plan = host.planRelease([pin(updated), pin(host.drafts.get(cmsItemKey(tag)))]);
  assert.equal(plan.status, "ready");
  const table = plan.proposal.snapshot.routeTable;
  assert.equal(plan.proposal.snapshot.routeTableRevision, "route_v-3");
  assert.equal(table.revision, "route_v-7");
  assert.ok(table.reservations.some((entry) => entry.kind === "cms-item" && entry.path === "/posts/new-coast"));
  assert.ok(table.reservations.some((entry) => entry.kind === "redirect" && entry.owner === "cms"
    && entry.path === "/posts/coast" && entry.targetPath === "/posts/new-coast"));
  assert.deepEqual(plan.proposal.snapshot.redirects, [{ from: "/posts/coast", to: "/posts/new-coast" }]);
  const confirmation = host.confirm(editor, "cms.release.apply", plan.proposal);
  assert.equal(host.publish(editor, confirmation).status, "recorded");
  assert.equal(host.routeTables.find((entry) => entry.locale === "ja").revision, table.revision);
});

test("CMS release routes preserve the case of legacy slugs", () => {
  const host = new MemoryHost();
  const current = host.drafts.get(cmsItemKey(post));
  const legacyCase = host.add(post, { ...current.values, "field-slug": "Legacy-Case" });
  const selectedTag = host.drafts.get(cmsItemKey(tag));
  const plan = host.planRelease([pin(legacyCase), pin(selectedTag)]);

  assert.equal(plan.status, "ready");
  assert.ok(plan.proposal.snapshot.routeTable.reservations.some((entry) => entry.kind === "cms-item" && entry.path === "/posts/Legacy-Case"));
  assert.equal(plan.proposal.snapshot.items.find(({ itemId }) => itemId === legacyCase.itemId).path, "/posts/Legacy-Case");
});

test("CMS item paths override the slug route and keep the same field value across locales", async () => {
  const source = schema();
  const collection = { ...source.collections[0], pathField: "field-route", fields: [...source.collections[0].fields,
    { fieldId: "field-route", key: "public_path", label: "Public path", type: "text", placement: "side" }] };
  const model = parseCmsSchema({ ...source, collections: [collection, source.collections[1]] });
  assert.equal(model.collections[0].pathField, "field-route");
  assert.equal(cmsLegacyCollections(model)[0].pathField, "public_path");
  assert.throws(() => parseCmsSchema({ ...model, collections: [{ ...collection, pathField: "field-slug" }] }), /field type does not fit/u);
  assert.throws(() => parseCmsSchema({ ...model, collections: [{ ...collection, pathField: "missing-field" }] }), /unknown field ID/u);
  const item = { ...post, siteId, revision: "rev-1", schemaRevision: model.schemaRevision,
    values: { "field-title": "Article", "field-slug": "article", "field-route": "/archive/Legacy-Case" } };
  const localized = await collectCmsLocalizationUnits(model, item, "en");
  assert.ok(localized.fields.some(({ identity }) => identity.fieldId === "field-title"));
  assert.ok(!localized.fields.some(({ identity }) => identity.fieldId === "field-route"));

  const release = (entry, reservations = []) => {
    const routeTable = { siteId, locale: entry.locale, revision: "routes-1", reservations };
    return planCmsRelease({ siteId, locale: entry.locale, schemaRevision: model.schemaRevision, routeTableRevision: routeTable.revision,
      expectedReleaseId: null, items: [pin(entry)], redirects: [] }, "release-1", {
      schema: model, locale: entry.locale, sourceLocale: locale, currentReleaseId: null, routeTable,
      readRevision: () => entry, isRemoved: () => false
    });
  };
  for (const [entry, path] of [[item, "/archive/Legacy-Case"], [{ ...item, locale: "en" }, "/en/archive/Legacy-Case"]]) {
    const plan = release(entry);
    assert.equal(plan.status, "ready");
    const { snapshot } = plan.proposal;
    assert.equal(snapshot.items[0].path, path);
    assert.equal(snapshot.items[0].values["field-route"], item.values["field-route"]);
    assert.equal(snapshot.items[0].path, path);
    assert.equal(release(entry, [{ kind: "reserved", path, reservationId: "already-reserved" }]).status, "invalid");
  }
  for (const path of ["", "/", "https://example.test/a", "//example.test/a", "/a?x=y", "/a/../b", "/a/"]) {
    const plan = release({ ...item, values: { ...item.values, "field-route": path } });
    assert.equal(plan.status, "invalid");
    assert.ok(plan.problems.some(({ fieldId, code }) => fieldId === "field-route" && code === "route"));
  }

  const host = new MemoryHost();
  host.routeTables[0].reservations.push({ kind: "fixed-page", path: "/fixed", reservationId: "already-reserved" });
  const next = { ...model, schemaRevision: "schema-2" };
  const replacement = (path) => [{ ...post, values: { "field-route": path } }];
  assert.ok(host.planSchema(next, replacement("/fixed")).migration.problems.some(({ code, path }) => code === "route" && path === "/fixed"));
  assert.ok(host.planSchema(next, replacement("/posts")).migration.problems.some(({ code, path }) => code === "route" && path === "/posts"));
  assert.ok(host.planSchema(next, replacement("/invalid/")).migration.problems.some(({ code, fieldId }) => code === "route" && fieldId === "field-route"));
  assert.deepEqual(host.planSchema(next, replacement("/archive/new")).migration.problems, []);

  const jaRoutes = { siteId, locale: "ja", revision: "routes-ja", reservations: [] };
  const enRoutes = { siteId, locale: "en", revision: "routes-en", reservations: [
    { kind: "fixed-page", path: "/en/archive/Legacy-Case", reservationId: "en-fixed" }
  ] };
  const enItem = { ...item, locale: "en", revision: "rev-en" };
  const migrationInput = { before: model, next: { ...model, schemaRevision: "schema-3" }, items: [
    { item, tombstoned: false }, { item: enItem, tombstoned: false }
  ], routeTables: [jaRoutes, enRoutes], expectedRouteTableVersions: [
    { locale: "en", revision: "routes-en" }, { locale: "ja", revision: "routes-ja" }
  ], sourceLocale: "ja" };
  const englishConflict = planCmsMigrationWithRouteTables(migrationInput);
  assert.ok(englishConflict.problems.some(({ path }) => path === "/en/archive/Legacy-Case"));

  const listConflict = planCmsMigrationWithRouteTables({ ...migrationInput,
    items: [{ item, tombstoned: false }, { item: { ...enItem, values: { ...enItem.values, "field-route": "/cms/posts" } }, tombstoned: false }],
    routeTables: [jaRoutes, { ...enRoutes, reservations: [] }] });
  assert.ok(listConflict.problems.some(({ locale: problemLocale, path }) => problemLocale === "en" && path === "/en/cms/posts"));
});

test("fixed-page redirect targets are accepted and conflicting sources remain invalid without duplicate reservations", () => {
  const fixedTarget = new MemoryHost();
  fixedTarget.routeTables[0].reservations.push({ kind: "fixed-page", path: "/About", reservationId: "about-page" });
  const release = fixedTarget.planRelease([], [{ from: "/old", to: "/About" }]);
  assert.equal(release.status, "ready");

  const routePlan = planCmsRouteTable({
    current: { siteId, locale, revision: "routes-ja-1", reservations: [
      { kind: "fixed-page", path: "/about", reservationId: "about-page" },
    ] },
    siteId, locale, expectedRevision: "routes-ja-1", nextRevision: "routes-ja-2",
    routes: [{ collectionId: "posts", itemId: "post-1", path: "/posts/coast" }],
    redirects: [
      { from: "/posts/coast", to: "/about" },
      { from: "/old", to: "/about" },
      { from: "/old", to: "/about" },
    ],
  });
  assert.ok(routePlan.problems.some(({ path }) => path === "/posts/coast"));
  assert.ok(routePlan.problems.some(({ path }) => path === "/old"));
  assert.equal(routePlan.table.reservations.filter(({ kind, path }) => kind === "redirect" && path === "/posts/coast").length, 0);
  assert.equal(routePlan.table.reservations.filter(({ kind, path }) => kind === "redirect" && path === "/old").length, 1);

  const hostRedirect = planCmsRouteTable({
    current: { siteId, locale, revision: "routes-ja-1", reservations: [
      { kind: "fixed-page", path: "/about", reservationId: "about-page" },
      { kind: "redirect", path: "/old", targetPath: "/about", owner: "host" },
    ] },
    siteId, locale, expectedRevision: "routes-ja-1", nextRevision: "routes-ja-2", routes: [],
    redirects: [{ from: "/old", to: "/about" }],
  });
  assert.ok(hostRedirect.problems.some(({ path }) => path === "/old"));
  assert.equal(hostRedirect.table.reservations.filter(({ kind, path }) => kind === "redirect" && path === "/old").length, 1);

  const itemSource = new MemoryHost();
  publish(itemSource);
  const updated = itemSource.add(post, { "field-title": "新しい海辺の案内", "field-slug": "new-coast", "field-category": [tag.itemId], "field-summary": "案内" });
  const generatedConflict = itemSource.planRelease([pin(updated), pin(itemSource.drafts.get(cmsItemKey(tag)))], [{ from: "/posts/coast", to: "/posts/other" }]);
  assert.equal(generatedConflict.status, "invalid");
  assert.ok(generatedConflict.problems.some(({ code, path }) => code === "route" && path === "/posts/coast"));
});

test("retained host redirects are revalidated and long release IDs still produce bounded route revisions", () => {
  const staleTarget = new MemoryHost();
  staleTarget.routeTables[0] = { siteId, locale, revision: "routes-ja-2", reservations: [
    { kind: "cms-item", path: "/posts/coast", collectionId: "posts", itemId: "coast" },
    { kind: "redirect", path: "/legacy", targetPath: "/posts/coast", owner: "host" },
  ] };
  const invalid = staleTarget.planRelease([], []);
  assert.equal(invalid.status, "invalid");
  assert.ok(invalid.problems.some(({ code, path }) => code === "route" && path === "/legacy"));

  const host = new MemoryHost(), releaseId = "r".repeat(128), routeTable = host.routeTables.find((table) => table.locale === locale);
  const plan = planCmsRelease({ siteId, locale, schemaRevision: host.schema.schemaRevision, routeTableRevision: routeTable.revision,
    expectedReleaseId: null, items: [], redirects: [] }, releaseId, host.context());
  assert.equal(plan.status, "ready");
  assert.ok(plan.proposal.snapshot.routeTable.revision.length <= 128);
});

test("release and schema plans accept the route table revision identifier format", () => {
  const host = new MemoryHost();
  host.routeTables[0] = { ...host.routeTables[0], revision: "routes:1" };
  assert.equal(host.planRelease().status, "ready");
  const nextSchema = { ...structuredClone(host.schema), schemaRevision: "schema-route-revision" };
  const { migration } = host.planSchema(nextSchema);
  assert.equal(migration.routeTableVersions.find(({ locale: value }) => value === locale)?.revision, "routes:1");
});

test("route planning indexes fixed paths for large CMS collections", () => {
  const routes = Array.from({ length: 25_000 }, (_, index) => ({
    collectionId: "posts", itemId: `post-${index}`, path: `/posts/post-${index}`
  }));
  const started = process.cpuUsage();
  const plan = planCmsRouteTable({ current: { siteId, locale, revision: "routes-ja-1", reservations: [] },
    siteId, locale, expectedRevision: "routes-ja-1", nextRevision: "routes-ja-2", routes, redirects: [] });
  assert.equal(plan.problems.length, 0);
  assert.equal(plan.table.reservations.length, routes.length);
  assert.ok(cpuTimeMs(started) < 5_000, "25,000 fixed path candidates should be planned without quadratic scans");
});

test("schema migration indexes existing CMS routes and release planning rejects an oversized route table", () => {
  const host = new MemoryHost(), sample = host.drafts.get(cmsItemKey(post)), count = 25_000;
  const items = [], reservations = [];
  for (let index = 0; index < count; index++) {
    const itemId = `migration-post-${index}`, revision = `migration-revision-${index}`, slug = `migration-${index}`;
    const item = { ...sample, itemId, revision, values: { ...sample.values, "field-slug": slug, "field-category": [] } };
    items.push({ item, tombstoned: false });
    reservations.push({ kind: "cms-item", path: `/posts/${slug}`, collectionId: "posts", itemId });
  }
  const routeTable = { siteId, locale, revision: "routes-ja-migration", reservations };
  const nextSchema = { ...structuredClone(host.schema), schemaRevision: "schema-migration" };
  const started = process.cpuUsage();
  const migration = planCmsMigrationWithRouteTables({ before: host.schema, next: nextSchema, items, routeTables: [routeTable],
    expectedRouteTableVersions: [{ locale, revision: routeTable.revision }] });
  assert.ok(migration);
  assert.deepEqual(migration.problems, []);
  assert.ok(cpuTimeMs(started) < 5_000, "25,000 existing CMS routes should be checked without quadratic scans");

  host.routeTables[0] = { siteId, locale, revision: "routes-ja-full", reservations: Array.from({ length: 100_000 }, (_, index) => ({
    kind: "fixed-page", path: `/fixed/page-${index}`, reservationId: `fixed-${index}`,
  })) };
  const overflow = planCmsRelease({ siteId, locale, schemaRevision: host.schema.schemaRevision, routeTableRevision: "routes-ja-full",
    expectedReleaseId: null, items: [], redirects: [{ from: "/legacy", to: "/fixed/page-0" }] }, "release-full", host.context());
  assert.equal(overflow.status, "invalid");
  assert.ok(overflow.problems.some(({ code, message }) => code === "route" && message.includes("上限")));
});

test("release planning indexes prior item routes and rejects generated redirects over the limit", () => {
  const large = largeReleaseFixture(25_000), started = process.cpuUsage();
  const unchanged = planCmsRelease(large.input, "large-release", large.context);
  assert.equal(unchanged.status, "ready");
  assert.ok(cpuTimeMs(started) < 5_000, "25,000 existing CMS routes should be matched without quadratic scans");

  const changing = largeReleaseFixture(12_501, true);
  const explicitRedirects = Array.from({ length: 12_500 }, (_, index) => ({
    from: `/legacy-${index}`, to: `/posts/new-${index}`,
  }));
  const overflow = planCmsRelease({ ...changing.input, redirects: explicitRedirects }, "large-release", changing.context);
  assert.equal(overflow.status, "invalid");
  assert.ok(overflow.problems.some(({ code, message }) => code === "route" && message.includes("上限")));
});

test("the schedule model pins content, detects new collisions and lets a host retry with a fresh plan", () => {
  const host = new MemoryHost();
  const first = planCmsSchedule("s1", later, now, host.planRelease().proposal);
  assert.equal(host.schedule(first).status, "allowed");
  host.add(post, { "field-title": "予約の後で編集した下書き", "field-slug": "new-coast" });
  assert.equal(host.runSchedule(first.id, now), "not_due");
  assert.equal(host.runSchedule(first.id, later), "published");
  assert.equal(host.snapshots.get(host.current).items[0].path, "/posts/coast");
  assert.equal(host.getItem(post).status, "changed");
  const replacement = planCmsSchedule("s2", later, now, host.planRelease().proposal);
  assert.equal(host.schedule(replacement).status, "allowed");
  host.routeBlocked = true;
  assert.equal(host.runSchedule(replacement.id, later), "failed");
  assert.equal(host.snapshots.get(host.current).items[0].path, "/posts/coast");
  assert.equal(host.getItem(post).publishFailed, true);
  assert.equal(host.runSchedule(replacement.id, later), "not_due");
  assert.equal(dueCmsSchedule(cancelCmsSchedule(replacement), later), false);
});

test("withdraw and delete hide an item, restoring recovers the draft and leaves prior snapshots intact", () => {
  const host = new MemoryHost();
  const published = publish(host);
  assert.throws(() => host.remove(tag), /withdraw/u);
  const withdrawn = publish(host, host.planRelease([]));
  assert.equal(withdrawn.status, "recorded");
  host.remove(tag);
  assert.equal(host.getItem(tag), null);
  const next = { ...structuredClone(host.schema), schemaRevision: "schema-2" };
  // Clear the post’s draft reference before migrating while its target is in the trash.
  host.add(post, { "field-title": "海辺の案内", "field-slug": "coast" });
  const migration = host.planSchema(next).migration;
  assert.equal(migration.items.find(({ collectionId }) => collectionId === "tags").tombstoned, true);
  assert.equal(host.applySchema(owner, host.confirm(owner, "cms.schema.apply", migration)).status, "applied");
  host.restore(tag);
  assert.equal(host.getItem(tag).status, "draft");
  assert.equal(host.getItem(tag).title, "散歩");
  assert.equal(host.snapshots.get(published.result.releaseId).items.length, 2);
});

test("deletion waits for pending delivery and schedule cancellation only accepts a pending schedule", () => {
  const host = new MemoryHost();
  const state = host.state.get(cmsItemKey(post));
  state.deliveryState = { state: "pending", releaseId: "release-in-flight" };
  assert.throws(() => removeCmsItem(state, now), /pending delivery/u);
  state.deliveryState = { state: "idle" };
  const scheduled = planCmsSchedule("s-pending", later, now, host.planRelease().proposal);
  assert.equal(cancelCmsSchedule(scheduled).state, "cancelled");
  assert.throws(() => cancelCmsSchedule({ ...scheduled, state: "failed" }), /pending schedule/u);
});

test("CollectionWorkspace displays v2-derived status and failure without changing its adapter contract", async (t) => {
  const dom = new JSDOM("<!doctype html><main></main>", { url: "https://example.test/studio" });
  for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "MouseEvent"]) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT"));
  t.after(() => dom.window.close());
  const { createElement, act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { CollectionWorkspace } = await import("../dist/collection-workspace.js");
  const host = new MemoryHost();
  publish(host);
  host.add(post, { "field-title": "新しい海辺の案内", "field-slug": "coast" });
  host.state.get(cmsItemKey(post)).schedule = { id: "s-failed", at: later, state: "failed" };
  const root = createRoot(document.querySelector("main"));
  const adapter = {
    async loadSchema() { return { status: "ready", collections: cmsLegacyCollections(host.schema) }; },
    async listItems({ collectionId }) {
      const { values: _values, version: _version, ...item } = host.getItem(post);
      return { status: "ready", collectionId, items: [item] };
    },
  };
  try {
    await act(async () => root.render(createElement(CollectionWorkspace, { adapter, initialCollectionId: "posts" })));
    await act(async () => {});
    assert.match(document.querySelector('[data-status="changed"]').textContent, /変更あり/u);
    assert.match(document.querySelector('[data-status="failed"]').textContent, /前回の公開に失敗/u);
    assert.match(document.body.textContent, /新しい海辺の案内/u);
    host.state.get(cmsItemKey(post)).deliveryState = { state: "pending", releaseId: host.current };
    await act(async () => root.render(createElement(CollectionWorkspace, { key: "pending", adapter, initialCollectionId: "posts" })));
    await act(async () => {});
    assert.match(document.querySelector('[data-status="publishing"]').textContent, /反映中/u);
    Object.assign(host.state.get(cmsItemKey(post)), { publishedRevision: null, publishedAt: null, deliveryState: { state: "idle" }, schedule: { id: "s-next", at: later, state: "scheduled" } });
    await act(async () => root.render(createElement(CollectionWorkspace, { key: "scheduled", adapter, initialCollectionId: "posts" })));
    await act(async () => {});
    assert.match(document.querySelector('[data-status="scheduled"]').textContent, /予約/u);
  } finally {
    await act(async () => root.unmount());
  }
});

test("CMS bindings format datetime fields per pattern and time zone, and keep the raw value without format", () => {
  const model = schema(), pageId = "article";
  const values = { "field-title": "題名", "field-slug": "story", "field-eventAt": "2026-11-27T20:00:00Z", "field-source": "https://example.test/story" };
  const article = parseCmsItemRevision({ ...post, siteId, schemaRevision: model.schemaRevision, revision: "rev-date", values }, model);
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "T", tokens: {}, body: [
    { type: "element", tag: "p", id: "when", children: [{ type: "text", text: "仮" }] }, { type: "element", tag: "p", id: "src", children: [{ type: "text", text: "仮" }] }
  ] });
  const bind = (fields) => ({ schemaVersion: 1, siteId, pageId, locale, lists: [], detail: { collectionId: "posts", slugFieldId: "field-slug", fields } });
  const text = (format, id = "when", fieldId = "field-eventAt") => {
    const projected = resolveCmsPageBindings(page, bind([{ nodeId: id, target: "text", fieldId, ...(format ? { format } : {}) }]), { schema: model, items: [article] }, { detail: { slug: "story" } });
    return projected.body.find((node) => node.id === id).children[0].text;
  };
  const expected = { "YYYY/MM/DD": "2026/11/28", "YYYY/M/D": "2026/11/28", "YYYY.MM.DD": "2026.11.28", "YYYY-MM-DD": "2026-11-28", "YYYY年M月D日": "2026年11月28日", "MMM D, YYYY": "Nov 28, 2026", "D MMM YYYY": "28 Nov 2026" };
  for (const [pattern, output] of Object.entries(expected)) assert.equal(text({ pattern, timeZone: "Asia/Tokyo" }), output, pattern);
  assert.equal(text({ pattern: "YYYY/MM/DD" }), "2026/11/27", "UTC by default");
  const early = parseCmsItemRevision({ ...post, siteId, schemaRevision: model.schemaRevision, revision: "rev-early", values: { ...values, "field-eventAt": "2025-12-04T01:00:00Z" } }, model);
  const earlyText = (pattern) => resolveCmsPageBindings(page, bind([{ nodeId: "when", target: "text", fieldId: "field-eventAt", format: { pattern, timeZone: "Asia/Tokyo" } }]),
    { schema: model, items: [early] }, { detail: { slug: "story" } }).body[0].children[0].text;
  assert.equal(earlyText("YYYY/M/D"), "2025/12/4", "no zero padding");
  assert.equal(earlyText("YYYY/MM/DD"), "2025/12/04");
  assert.equal(text({ pattern: "YYYY/MM/DD", timeZone: "UTC" }), "2026/11/27");
  assert.equal(text(undefined), "2026-11-27T20:00:00Z", "no format keeps the raw string");
  assert.equal(text(undefined, "src", "field-source"), "https://example.test/story", "a url field renders as text");
  const round = parseCmsPageBindings(bind([{ nodeId: "when", target: "text", fieldId: "field-eventAt", format: { pattern: "YYYY/MM/DD", timeZone: "Asia/Tokyo" }, hideWhenEmpty: "when" }]), page);
  assert.deepEqual(parseCmsPageBindings(round, page), round);
  const plain = { nodeId: "when", target: "text", fieldId: "field-eventAt" };
  for (const invalid of [{ pattern: "DD/MM/YYYY" }, { pattern: "YYYY/MM/DD", timeZone: "Mars/Base" }, { pattern: "YYYY/MM/DD", timeZone: 9 }, { pattern: "YYYY/MM/DD", extra: 1 }, {}]) {
    assert.throws(() => parseCmsPageBindings(bind([{ ...plain, format: invalid }]), page), undefined, JSON.stringify(invalid));
  }
  assert.throws(() => parseCmsPageBindings(bind([{ ...plain, target: "link", format: { pattern: "YYYY/MM/DD" } }]), page));
  assert.throws(() => text({ pattern: "YYYY/MM/DD" }, "when", "field-title"), /日時のフィールド/u);
  assert.throws(() => text({ pattern: "YYYY/MM/DD" }, "src", "field-source"), /日時のフィールド/u);
  const attribute = bind([{ nodeId: "when", target: "attribute", attribute: "title", fieldId: "field-source" }]);
  assert.throws(() => resolveCmsPageBindings(page, attribute, { schema: model, items: [article] }, { detail: { slug: "story" } }), /型が一致しません/u);
});

test("CMS bindings hide the bound element or a scoped ancestor when the value is empty", () => {
  const model = schema(), pageId = "articles";
  const make = (id, values) => parseCmsItemRevision({ ...post, itemId: id, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + id, values: { "field-title": id, "field-slug": id, ...values } }, model);
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "T", tokens: {}, body: [
    { type: "element", tag: "article", id: "card", children: [
      { type: "element", tag: "h2", id: "card-title", children: [{ type: "text", text: "仮" }] },
      { type: "element", tag: "div", id: "card-row", children: [{ type: "element", tag: "span", id: "card-summary", children: [{ type: "text", text: "仮" }] }] },
      { type: "element", tag: "p", id: "card-note", children: [{ type: "text", text: "仮" }] }
    ] },
    { type: "element", tag: "div", id: "outside", children: [{ type: "element", tag: "span", id: "outside-text", children: [{ type: "text", text: "仮" }] }] }
  ] });
  const ids = (nodes) => nodes.flatMap((node) => node.type === "element" ? [node.id.replace(/^cms-item-\d+$/u, "cms-item"), ...ids(node.children)] : []);
  const list = (fields) => ({ schemaVersion: 1, siteId, pageId, locale, lists: [{ templateNodeId: "card", collectionId: "posts", limit: 5, fields }] });
  const fields = [{ nodeId: "card-title", target: "text", fieldId: "field-title" },
    { nodeId: "card-summary", target: "text", fieldId: "field-summary", hideWhenEmpty: "card-row" }, { nodeId: "card-note", target: "text", fieldId: "field-summary", hideWhenEmpty: true }];
  const items = [make("a", { "field-summary": "説明" }), make("b", { "field-summary": "   " }), make("c", {}), make("d", { "field-summary": "" })];
  const projected = resolveCmsPageBindings(page, list(fields), { schema: model, items });
  const cards = projected.body.slice(0, 4).map((card) => card.children.map((child) => child.tag));
  assert.deepEqual(cards[0], ["h2", "div", "p"]);
  for (const empty of cards.slice(1)) assert.deepEqual(empty, ["h2"]);
  assert.equal(ids(projected.body).filter((id) => id === "outside").length, 1);
  const detail = (hide) => ({ schemaVersion: 1, siteId, pageId, locale, lists: [], detail: { collectionId: "posts", slugFieldId: "field-slug",
    fields: [{ nodeId: "outside-text", target: "text", fieldId: "field-summary", hideWhenEmpty: hide }] } });
  const body = (hide, item) => resolveCmsPageBindings(page, detail(hide), { schema: model, items: [item] }, { detail: { slug: item.values["field-slug"] } }).body;
  assert.equal(body("outside", items[2]).length, 1, "the ancestor is removed in a detail page");
  assert.equal(body("outside", items[2])[0].id, "card");
  assert.equal(body(true, items[2]).find((node) => node.id === "outside").children.length, 0);
  assert.equal(body("outside", items[0]).length, 2, "a filled value keeps the element");
  assert.equal(body("outside", items[0])[1].children[0].children[0].text, "説明");
  for (const hide of ["card", "card-row", "outside-text-missing", "card-title"]) {
    assert.throws(() => body(hide, items[2]), /祖先の要素が無効/u, hide);
  }
  const inList = structuredClone(list(fields));
  inList.lists[0].fields[1].hideWhenEmpty = "outside";
  assert.throws(() => resolveCmsPageBindings(page, inList, { schema: model, items }), /祖先の要素が無効/u, "ancestor outside the template");
  inList.lists[0].fields[1].hideWhenEmpty = "card";
  assert.throws(() => resolveCmsPageBindings(page, inList, { schema: model, items }), /祖先の要素が無効/u, "the template root is not allowed");
  inList.lists[0].fields[1].hideWhenEmpty = false;
  assert.throws(() => parseCmsPageBindings(inList, page));
});

test("CMS list cards show the beginning of the body when the subtitle is empty", () => {
  const model = parseCmsSchema({ contractVersion: 2, siteId, schemaRevision: "schema-1", retiredFields: [],
    collections: [definition({ ...postsDefinition(), subtitleField: "summary" }), definition(tagsDefinition())] });
  const card = (itemId, values) => parseCmsItemRevision({ ...post, itemId, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + itemId,
    values: { "field-title": itemId, "field-slug": itemId, ...values } }, model);
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId: "articles", locale, revision: 1, title: "Articles", tokens: {}, body: [
    { type: "element", tag: "article", id: "card", children: [{ type: "element", tag: "p", id: "card-summary", children: [{ type: "text", text: "抜粋" }] }] }
  ] });
  const bindings = { schemaVersion: 1, siteId, pageId: "articles", locale, lists: [{ templateNodeId: "card", collectionId: "posts", limit: 6,
    order: { fieldId: "field-slug", direction: "asc" }, fields: [{ nodeId: "card-summary", target: "text", fieldId: "field-summary" }] }] };
  const projected = resolveCmsPageBindings(page, bindings, { schema: model, items: [
    card("a-written", { "field-summary": "書いた要約", "field-body": "<p>本文A</p>" }),
    card("b-empty", { "field-summary": "", "field-body": "<p>本文の<strong>冒頭</strong>です。</p>" }),
    card("c-nothing", { "field-summary": "" })
  ] }, { richTextText: (value) => value.replace(/<[^>]+>/gu, "") });
  assert.deepEqual(projected.body.map((node) => node.children[0].children.map(({ text }) => text).join("")),
    ["書いた要約", "本文の冒頭です。", ""]);
  // 空の副題を隠すカードでも、本文の冒頭で補った値があれば出す。
  const hiding = structuredClone(bindings);
  hiding.lists[0].fields[0].hideWhenEmpty = true;
  const hidden = resolveCmsPageBindings(page, hiding, { schema: model, items: [
    card("b-empty", { "field-summary": "", "field-body": "<p>本文の冒頭です。</p>" }), card("c-nothing", { "field-summary": "" })
  ] }, { richTextText: (value) => value.replace(/<[^>]+>/gu, "") });
  assert.deepEqual(hidden.body.map((node) => node.children.map((child) => child.children.map(({ text }) => text).join(""))),
    [["本文の冒頭です。"], []]);
});

const measureFields = [
  { fieldId: "field-price", key: "price", label: "料金", type: "number", unit: "円", placement: "side" },
  { fieldId: "field-open", key: "open", label: "予約できる", type: "boolean", placement: "side" },
  { fieldId: "field-approximate", key: "approximate", label: "おおよその場所", type: "location", precision: "approximate", placement: "side" },
  { fieldId: "field-hidden", key: "hidden", label: "非公開の場所", type: "location", precision: "hidden", required: true, placement: "side" },
  { fieldId: "field-exact", key: "exact", label: "正確な場所", type: "location", precision: "exact", placement: "side" },
];
const withMeasureFields = (model) => parseCmsSchema({ ...model, collections: model.collections.map((collection) =>
  collection.id === "posts" ? { ...collection, fields: [...collection.fields, ...measureFields] } : collection) });
const here = { lat: 35.319123, lng: 139.546987, address: "架空市見本町1-2" };

test("a release publishes locations only as precisely as their fields allow and keeps the exact values in the revisions", () => {
  const host = new MemoryHost();
  host.schema = withMeasureFields(host.schema);
  const values = { "field-title": "公開記事", "field-slug": "story", "field-price": 85000, "field-open": true,
    "field-approximate": here, "field-hidden": here, "field-exact": here };
  const draft = host.add(post, values);
  const input = { siteId, locale, schemaRevision: host.schema.schemaRevision, routeTableRevision: host.context().routeTable.revision,
    expectedReleaseId: null, items: [pin(draft)], redirects: [] };
  const plan = planCmsRelease(input, "release-locations", host.context());
  assert.equal(plan.status, "ready", JSON.stringify(plan.problems));
  const published = plan.proposal.snapshot.items[0].values;
  assert.deepEqual(published["field-approximate"], { lat: 35.32, lng: 139.55, address: here.address });
  assert.equal(published["field-hidden"], null);
  assert.deepEqual(published["field-exact"], here);
  assert.deepEqual([published["field-price"], published["field-open"]], [85000, true]);
  assert.doesNotMatch(JSON.stringify({ ...published, "field-exact": undefined }), /35\.319123|139\.546987/u);
  assert.deepEqual(draft.values["field-approximate"], here, "the revision keeps the exact value");
  assert.equal(revalidateCmsRelease(plan.proposal, host.context()).status, "allowed", "applying re-plans to the same published values");

  // 必須は正確な元の値で確かめる。住所だけの値は、緯度・経度の必須を満たさない。
  const missing = host.add(post, { ...values, "field-hidden": { address: "架空市" } });
  const invalid = planCmsRelease({ ...input, items: [pin(missing)] }, "release-missing", host.context());
  assert.equal(invalid.status, "invalid");
  assert.deepEqual(invalid.problems.map(({ fieldId }) => fieldId), ["field-hidden"]);
});

test("changing a boolean field to text treats 'no' as an empty value", () => {
  const host = new MemoryHost();
  host.schema = withMeasureFields(host.schema);
  host.add(post, { "field-title": "公開記事", "field-slug": "story", "field-open": false });
  const next = { ...host.schema, schemaRevision: "schema-2", collections: host.schema.collections.map((collection) => collection.id !== "posts" ? collection
    : { ...collection, fields: collection.fields.map((field) => field.fieldId === "field-open" ? { fieldId: field.fieldId, key: field.key, label: field.label, type: "text", placement: "side" } : field) }) };
  const { migration } = host.planSchema(next);
  assert.deepEqual(migration.problems, []);
  assert.equal(migration.items.find((item) => item.itemId === post.itemId).values["field-open"], "");
});

test("CMS bindings show numbers, yes/no values and addresses as text and hide them when there is nothing to show", () => {
  const model = withMeasureFields(schema()), pageId = "articles";
  const make = (itemId, values) => parseCmsItemRevision({ ...post, itemId, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + itemId,
    values: { "field-title": itemId, "field-slug": itemId, ...values } }, model);
  const items = [
    make("cheap", { "field-price": 500, "field-open": true, "field-exact": here }),
    make("unpriced", { "field-open": false, "field-exact": { lat: 1, lng: 2 } }),
    make("dear", { "field-price": 85000, "field-open": false }),
  ];
  const cell = (id) => ({ type: "element", tag: "p", id, children: [{ type: "text", text: "仮の文字" }] });
  const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "T", tokens: {}, body: [
    { type: "element", tag: "article", id: "card", children: [cell("card-title"), cell("card-price"), cell("card-open"), cell("card-address")] }
  ] });
  const bindings = (direction, extra = {}) => ({ schemaVersion: 1, siteId, pageId, locale, lists: [{ templateNodeId: "card", collectionId: "posts", limit: 6,
    order: { fieldId: "field-price", direction }, fields: [
      { nodeId: "card-title", target: "text", fieldId: "field-title" },
      { nodeId: "card-price", target: "text", fieldId: "field-price", ...extra },
      { nodeId: "card-open", target: "text", fieldId: "field-open", ...extra },
      { nodeId: "card-address", target: "text", fieldId: "field-exact", ...extra },
    ] }] });
  const texts = (projected) => projected.body.map((card) => card.children.map((child) => child.children.map(({ text }) => text).join("")));
  assert.deepEqual(texts(resolveCmsPageBindings(page, bindings("asc"), { schema: model, items })),
    [["cheap", "500円", "予約できる", here.address], ["dear", "85,000円", "", ""], ["unpriced", "", "", ""]],
    "no placeholder text is left, and items without a number come last in either direction");
  assert.deepEqual(texts(resolveCmsPageBindings(page, bindings("desc"), { schema: model, items })).map(([title]) => title), ["dear", "cheap", "unpriced"]);
  const hidden = resolveCmsPageBindings(page, bindings("asc", { hideWhenEmpty: true }), { schema: model, items });
  assert.deepEqual(hidden.body.map((card) => card.children.length), [4, 2, 1], "a no and an address-less location count as empty");
  assert.deepEqual(cmsPageBindingProblems(page, parseCmsPageBindings(bindings("asc"), page), model), []);
  for (const fieldIdName of ["field-price", "field-open", "field-exact"]) {
    const attribute = bindings("asc");
    attribute.lists[0].fields = [{ nodeId: "card-title", target: "attribute", attribute: "title", fieldId: fieldIdName }];
    assert.throws(() => resolveCmsPageBindings(page, attribute, { schema: model, items }), /型が一致しません/u, fieldIdName);
  }
  const unordered = bindings("asc");
  unordered.lists[0].order.fieldId = "field-open";
  assert.ok(cmsPageBindingProblems(page, parseCmsPageBindings(unordered, page), model).some(({ message }) => message === "このフィールドは並べ替えに使えません。"));
  const filtered = bindings("asc");
  filtered.lists[0].filter = { fieldId: "field-price", equals: "500" };
  assert.ok(cmsPageBindingProblems(page, parseCmsPageBindings(filtered, page), model).length, "numbers are not a fixed equals filter");
});

test("CMS list refine: a condition element cannot hold another condition's element (#969)", () => {
  const element = (id, tag, children = [], attrs) => ({ type: "element", id, tag, ...(attrs ? { attrs } : {}), children });
  const page = parsePageDocument({ schemaVersion: 1, siteId: "demo", pageId: "find", locale: "ja", revision: 1, title: "探す", tokens: {}, body: [
    element("min", "input", [], { type: "number", name: "min", "aria-label": "下限" }),
    element("group", "div", [element("status", "p", [{ type: "text", text: "件数" }])]),
    element("empty", "p", [{ type: "text", text: "ありません。" }]),
    element("card", "article", [element("card-title", "h2", [{ type: "text", text: "題" }])])
  ] });
  const schema = parseCmsSchema({ contractVersion: 2, siteId: "demo", schemaRevision: "s1", retiredFields: [], collections: [{ id: "shops", label: "店舗", addLabel: "追加",
    icon: "document", ordering: "manual", pathPrefix: null, titleField: "title", slugField: null, imageField: null, subtitleField: null,
    capabilities: { create: true, duplicate: true, remove: true, unpublish: true, schedule: true }, fields: [
      { fieldId: "title", key: "title", label: "名前", type: "text", required: true, placement: "main" },
      { fieldId: "fee", key: "fee", label: "料金", type: "number", placement: "side" }] }] });
  const bindings = (statusNodeId) => ({ schemaVersion: 1, siteId: "demo", pageId: "find", locale: "ja", lists: [{ templateNodeId: "card", collectionId: "shops", limit: 100,
    refine: { statusNodeId, emptyNodeId: "empty", filters: [{ fieldId: "fee", minNodeId: "min" }] }, fields: [{ nodeId: "card-title", target: "text", fieldId: "title" }] }] });
  assert.deepEqual(cmsPageBindingProblems(page, parseCmsPageBindings(bindings("status"), page), schema), []);
  // 件数の文章を絞り込みの結果で書き換えても、ほかの条件の要素が消えない組み合わせだけを保存する。
  assert.notDeepEqual(cmsPageBindingProblems(page, parseCmsPageBindings(bindings("group"), page), schema), []);
});

test("CMS list refine: two lists keep their own URL conditions, and an empty list still shows its count (#969)", async () => {
  const element = (id, tag, children = [], attrs) => ({ type: "element", id, tag, ...(attrs ? { attrs } : {}), children });
  const text = (value) => [{ type: "text", text: value }];
  const section = (name) => [
    element(name + "-choice", "div", [element(name + "-option", "label", [element(name + "-option-input", "input", [], { id: name + "-option-input", type: "checkbox" }), ...text("種類")], { htmlFor: name + "-option-input" })]),
    element(name + "-min", "input", [], { type: "number", name: "min", "aria-label": "下限" }),
    element(name + "-status", "p", text("件数")), element(name + "-empty", "p", text("ありません。")),
    element(name + "-card", "article", [element(name + "-title", "h2", text("題"))])
  ];
  const page = parsePageDocument({ schemaVersion: 1, siteId: "demo", pageId: "find", locale: "ja", revision: 1, title: "探す", tokens: {}, body: [...section("a"), ...section("b")] });
  const schema = parseCmsSchema({ contractVersion: 2, siteId: "demo", schemaRevision: "s1", retiredFields: [], collections: [{ id: "shops", label: "店舗", addLabel: "追加",
    icon: "document", ordering: "manual", pathPrefix: null, titleField: "title", slugField: null, imageField: null, subtitleField: null,
    capabilities: { create: true, duplicate: true, remove: true, unpublish: true, schedule: true }, fields: [
      { fieldId: "title", key: "title", label: "名前", type: "text", required: true, placement: "main" },
      { fieldId: "kind", key: "kind", label: "種類", type: "select", multiple: true, options: [{ id: "cafe", label: "カフェ" }], placement: "side" },
      { fieldId: "fee", key: "fee", label: "料金", type: "number", placement: "side" }] }] });
  const list = (name) => ({ templateNodeId: name + "-card", collectionId: "shops", limit: 100,
    refine: { statusNodeId: name + "-status", emptyNodeId: name + "-empty", filters: [{ fieldId: "kind", templateNodeId: name + "-option" }, { fieldId: "fee", minNodeId: name + "-min" }] },
    fields: [{ nodeId: name + "-title", target: "text", fieldId: "title" }] });
  const bindings = parseCmsPageBindings({ schemaVersion: 1, siteId: "demo", pageId: "find", locale: "ja", lists: [list("a"), list("b")] }, page);
  const items = [10, 20].map((fee, index) => parseCmsItemRevision({ collectionId: "shops", itemId: "shop-" + index, locale: "ja", siteId: "demo", schemaRevision: "s1", revision: "r" + index,
    values: { title: "店" + index, kind: ["cafe"], fee } }, schema));
  const start = (source, url) => {
    const html = renderManagedPageBody(resolveCmsPageBindings(page, bindings, { schema, items: source }), { blocks: {} });
    const dom = new JSDOM(`<!doctype html><html lang="ja"><body>${html}</body></html>`, { url });
    initializeSitePresentation(dom.window.document);
    return dom;
  };
  const type = (dom, index, value) => {
    const input = dom.window.document.querySelectorAll('input[type="number"]')[index];
    input.value = value;
    input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  };
  const counts = (dom) => [...dom.window.document.querySelectorAll("[data-nw-cms-search-status]")].map((node) => node.textContent);

  const dom = start(items, "https://example.test/find?utm=a");
  type(dom, 0, "15");
  type(dom, 1, "5");
  assert.equal(dom.window.location.search, "?utm=a&min_fee.a-card=15&min_fee.b-card=5");
  assert.deepEqual(counts(dom), ["1件", "2件"]);
  assert.deepEqual(counts(start(items, dom.window.location.href)), ["1件", "2件"], "a shared URL restores each list");
  assert.deepEqual(counts(start(items, "https://example.test/find?min_fee=15")), ["1件", "1件"], "a plain name applies to every list");

  // 対象が0件で選択肢が作られなくても、件数と0件の説明は出る。
  const empty = start([], "https://example.test/find");
  assert.deepEqual(counts(empty), ["0件", "0件"]);
  assert.deepEqual([...empty.window.document.querySelectorAll("[data-nw-cms-search-empty]")].map((node) => node.hidden), [false, false]);
});
