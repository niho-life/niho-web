import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCmsItemRevision, parseCmsPageBindings, parseCmsSchema, resolveCmsPageBindings } from "@niho/web/cms-v2";
import { parsePageDocument } from "@niho/web/core";
import { pageCmsBindingsSchema } from "../dist/editing-page-operations.js";
import { postsDefinition } from "./collection-fixtures.mjs";

// カテゴリ別の記事一覧: タグの詳細ページに「表示中のタグを含む記事」の一覧を置く。値は架空。
const siteId = "demo-site", locale = "ja", pageId = "category-template";
const fieldId = (key) => key === null ? null : `field-${key}`;
const full = (source) => ({ ...source, titleField: fieldId(source.titleField), slugField: fieldId(source.slugField), imageField: fieldId(source.imageField),
  subtitleField: fieldId(source.subtitleField), fields: source.fields.map((field) => ({ ...field, fieldId: fieldId(field.key) })) });
const tags = () => ({ id: "tags", label: "タグ", addLabel: "追加する", icon: "tag", ordering: "manual", pathPrefix: null,
  titleField: "title", slugField: "slug", imageField: null, subtitleField: null,
  capabilities: { create: true, duplicate: false, remove: false, unpublish: false, schedule: false },
  fields: [{ key: "title", label: "名前", type: "text", required: true, placement: "main" }, { key: "slug", label: "アドレス", type: "slug", required: true, placement: "side" },
    { key: "usage", label: "用途", type: "select", multiple: true, options: [{ id: "post-category", label: "記事のカテゴリ" }], placement: "side" }] });
const posts = () => {
  const definition = postsDefinition();
  return { ...definition, fields: definition.fields.filter((field) => field.key !== "related")
    .map((field) => field.key === "category" ? { ...field, label: "タグ", multiple: true } : field) };
};
const model = parseCmsSchema({ contractVersion: 2, siteId, schemaRevision: "schema-1", retiredFields: [], collections: [full(posts()), full(tags())] });
const item = (collectionId, id, values) => parseCmsItemRevision({ collectionId, itemId: id, locale, siteId, schemaRevision: model.schemaRevision, revision: "rev-" + id,
  values: { "field-title": id, "field-slug": id, ...values } }, model);
const items = [
  item("tags", "education", { "field-title": "教育", "field-usage": ["post-category"] }),
  item("tags", "tourism", { "field-title": "観光", "field-usage": ["post-category"] }),
  item("tags", "go", { "field-title": "囲碁", "field-usage": [] }),
  item("posts", "school", { "field-category": ["education"] }), item("posts", "museum", { "field-category": ["education", "go"] }),
  item("posts", "harbor", { "field-category": ["go"] })
];
const page = parsePageDocument({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: "記事のカテゴリ", tokens: {}, body: [
  { type: "element", tag: "h1", id: "category-name", children: [{ type: "text", text: "カテゴリ名" }] },
  { type: "element", tag: "article", id: "post-card", children: [{ type: "element", tag: "h2", id: "post-title", children: [{ type: "text", text: "記事" }] }] }
] });
const bindings = (detail = {}, list = {}) => ({ schemaVersion: 1, siteId, pageId, locale,
  lists: [{ templateNodeId: "post-card", collectionId: "posts", limit: 10, filter: { fieldId: "field-category", includes: { current: true } }, noindexWhenEmpty: true,
    fields: [{ nodeId: "post-title", target: "text", fieldId: "field-title" }], ...list }],
  detail: { collectionId: "tags", slugFieldId: "field-slug", basePath: "/posts/category", filter: { fieldId: "field-usage", includes: "post-category" },
    seo: { title: ["field-title"], titleFormat: "{value}の記事｜サイト名", description: ["field-title"], descriptionFormat: "「{value}」に関する記事の一覧です。" },
    fields: [{ nodeId: "category-name", target: "text", fieldId: "field-title" }], ...detail } });
const resolve = (slug, input = bindings()) => resolveCmsPageBindings(page, input, { schema: model, items }, { detail: { slug } });
const titles = (document) => document.body.slice(1).map((node) => node.children[0].children[0].text);

test("a category page lists the posts that reference the shown tag, with a title and description made from its name", () => {
  const education = resolve("education");
  assert.equal(education.body[0].children[0].text, "教育");
  assert.deepEqual(titles(education), ["school", "museum"]);
  assert.equal(education.title, "教育の記事｜サイト名");
  assert.equal(education.meta.description, "「教育」に関する記事の一覧です。");
  assert.equal(education.meta.noindex, undefined, "a category with posts stays indexable");
  // 書式は値の中の $ 記号を置換の指定として扱わない。
  assert.equal(resolveCmsPageBindings(page, bindings(), { schema: model, items: items.map((entry) => entry.itemId === "education" ? { ...entry, values: { ...entry.values, "field-title": "$& 教育" } } : entry) },
    { detail: { slug: "education" } }).title, "$& 教育の記事｜サイト名");
});

test("only tags marked for posts get pages, and a marked tag without posts is noindex", () => {
  assert.equal(resolve("go"), null, "tags not marked as a post category have no page");
  const tourism = resolve("tourism");
  assert.deepEqual(titles(tourism), []);
  assert.equal(tourism.meta.noindex, true);
  assert.equal(resolve("tourism", bindings({}, { noindexWhenEmpty: undefined })).meta?.noindex, undefined, "without the option an empty list keeps the page indexable");
});

test("bindings accept the new options only in their closed shape", () => {
  const target = { siteId, pageId, locale };
  const parsed = parseCmsPageBindings(bindings(), target);
  assert.equal(parsed.lists[0].noindexWhenEmpty, true);
  assert.equal(parsed.detail.seo.titleFormat, "{value}の記事｜サイト名");
  assert.deepEqual(parsed.detail.filter, { fieldId: "field-usage", includes: "post-category" });
  assert.throws(() => parseCmsPageBindings(bindings({}, { noindexWhenEmpty: false }), target), /noindexWhenEmpty/u);
  for (const titleFormat of ["教育の記事", "{value}と{value}", "x".repeat(121) + "{value}"]) {
    assert.throws(() => parseCmsPageBindings(bindings({ seo: { title: ["field-title"], titleFormat } }), target), /titleFormat/u, titleFormat.slice(0, 20));
  }
  assert.throws(() => parseCmsPageBindings(bindings({ seo: { title: ["field-title"], descriptionFormat: "{value}" } }), target), /descriptionFormat: format needs a field/u);
  // API の schema にも同じ項目がある。
  const detail = pageCmsBindingsSchema.anyOf?.find((entry) => entry.type === "object") ?? pageCmsBindingsSchema;
  const json = JSON.stringify(detail);
  for (const name of ["noindexWhenEmpty", "titleFormat", "descriptionFormat"]) assert.ok(json.includes(`"${name}"`), name);
});
