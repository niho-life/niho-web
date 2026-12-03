import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { DocumentValidationError, parsePageDocument, projectItemLists } from "@niho/web/core";
import { collectAssetReferences } from "@niho/web/assets";
import { editDocument, editDocumentById } from "@niho/web/editor-model";
import { renderPageToHtml } from "@niho/web/server";
import { parsePageOperation } from "../dist/editing-page-operations.js";
import { inspectPageDocument } from "@niho/web/core";
import { operationQueue, queuePageEdit } from "../dist/editor-operation-queue.js";

const page = () => ({ schemaVersion: 1, siteId: "demo", pageId: "home", locale: "ja", revision: 1, title: "Static list", tokens: {}, body: [{
  type: "element", id: "cards", tag: "ul", itemList: {
    fields: [
      { id: "title", label: "タイトル", kind: "text", binding: "card-title" },
      { id: "url", label: "リンク", kind: "link", binding: "card-link" },
      { id: "photo", label: "画像", kind: "image", binding: "card-image" }
    ],
    rows: [
      { id: "first", values: { title: "一件目", url: "/first", photo: { asset: { provider: "uploads", id: "first" }, alt: "海" } } },
      { id: "second", values: { title: "二件目", url: "/second", photo: { src: "/second.webp", alt: "山" } } }
    ]
  }, children: [{ type: "element", id: "card-template", tag: "li", children: [
    { type: "element", id: "card-image", tag: "img", attrs: { src: "/placeholder.webp", alt: "" }, children: [] },
    { type: "element", id: "card-title", tag: "h2", children: [{ type: "text", text: "見出し" }] },
    { type: "element", id: "card-link", tag: "a", attrs: { href: "/" }, children: [{ type: "text", text: "詳しく見る" }] }
  ] }]
}] });

test("static list preserves one canonical template and projects stable ordinary cards", () => {
  const canonical = parsePageDocument(page()), first = projectItemLists(canonical), again = projectItemLists(canonical);
  assert.equal(canonical.body[0].children.length, 1);
  assert.equal(first.document.body[0].itemList, undefined);
  assert.equal(first.document.body[0].children.length, 2);
  assert.deepEqual(first.document.body[0].children.map((row) => row.id), again.document.body[0].children.map((row) => row.id));
  assert.equal(new Set(first.document.body[0].children.flatMap((row) => [row.id, ...row.children.map((child) => child.id)])).size, 8);
  assert.ok([...first.origins.values()].some((origin) => origin.rowId === "second" && origin.templateNodeId === "card-title"));
  const reordered = parsePageDocument({ ...canonical, body: [{ ...canonical.body[0], itemList: { ...canonical.body[0].itemList, rows: [...canonical.body[0].itemList.rows].reverse() } }] });
  const reorderedProjection = projectItemLists(reordered);
  const ids = (projection, rowId) => [...projection.origins].filter(([, origin]) => origin.rowId === rowId).map(([id]) => id).sort();
  assert.deepEqual(ids(first, "first"), ids(reorderedProjection, "first"));
});

test("renderer and asset collection use projected row values", () => {
  const canonical = parsePageDocument(page());
  assert.deepEqual(collectAssetReferences(canonical).map(({ reference, target }) => [reference, target]), [[{ provider: "uploads", id: "first" }, "itemList"]]);
  const html = renderPageToHtml(canonical, {}, { assets: { "uploads:first": { src: "/resolved-first.webp" } } });
  const document = new JSDOM(html).window.document, cards = [...document.querySelectorAll("ul > li")];
  assert.equal(cards.length, 2);
  assert.equal(cards[0].querySelector("h2").textContent, "一件目");
  assert.equal(cards[0].querySelector("a").getAttribute("href"), "/first");
  assert.equal(cards[0].querySelector("img").getAttribute("src"), "/resolved-first.webp");
  assert.equal(cards[1].querySelector("img").getAttribute("src"), "/second.webp");
  assert.doesNotMatch(html, /itemList/u);
});

test("a row image replaces every source in a template picture", () => {
  const input = page(), template = input.body[0].children[0], image = template.children[0];
  template.children[0] = { type: "element", tag: "picture", id: "card-picture", children: [
    { type: "element", tag: "source", id: "card-source", attrs: { srcSet: "/wide.webp", media: "(min-width: 768px)" }, children: [] }, image
  ] };
  const html = renderPageToHtml(parsePageDocument(input), {}, { assets: { "uploads:first": { src: "/resolved-first.webp" } } });
  const document = new JSDOM(html).window.document;
  assert.deepEqual([...document.querySelectorAll("picture img")].map((img) => img.getAttribute("src")), ["/resolved-first.webp", "/second.webp"]);
  assert.equal(document.querySelector("picture source"), null);
});

test("static list validation rejects unsafe or foreign repeated structures", () => {
  const base = page(), list = base.body[0];
  const invalid = (change, pattern) => assert.throws(() => parsePageDocument({ ...base, body: [{ ...list, ...change }] }), (error) => error instanceof DocumentValidationError && pattern.test(error.message));
  invalid({ itemList: { ...list.itemList, fields: [{ ...list.itemList.fields[0], binding: "foreign" }], rows: [{ id: "row", values: { title: "x" } }] } }, /outside its template/u);
  invalid({ children: [{ ...list.children[0], children: [...list.children[0].children, { type: "element", id: "nested", tag: "ul", children: [{ type: "element", id: "nested-li", tag: "li", children: [] }] }] }] }, /nested lists/u);
  invalid({ children: [{ ...list.children[0], attrs: { id: "repeated" } }] }, /HTML ID/u);
  invalid({ itemList: { ...list.itemList, rows: [{ id: "bad", values: { title: "x", url: "javascript:alert(1)", photo: null } }] } }, /unsafe URL/u);
});

test("itemList wire operation atomically edits rows", () => {
  const canonical = parsePageDocument(page()), value = structuredClone(canonical.body[0].itemList);
  value.rows[0].values.title = "更新後";
  const operation = parsePageOperation({ type: "itemList", nodeId: "cards", value }, "$.operations[0]");
  const changed = editDocumentById(canonical, operation);
  assert.equal(changed.body[0].itemList.rows[0].values.title, "更新後");
  assert.equal(canonical.body[0].itemList.rows[0].values.title, "一件目");
  assert.throws(() => parsePageOperation({ type: "itemList", nodeId: "cards", value: { ...value, unknown: true } }, "$.operations[0]"), /unknown field/u);
});

test("itemList edits stay as reversible shared operations instead of full-document fallback", () => {
  const canonical = parsePageDocument(page()), value = structuredClone(canonical.body[0].itemList);
  value.rows[0].values.title = "キュー更新";
  const apply = (document, operation) => editDocumentById(document, operation);
  const queued = queuePageEdit(operationQueue(canonical), canonical, [{ type: "itemList", path: [0], value }], editDocument, apply);
  assert.equal(queued.queue.fallback, false);
  assert.equal(queued.queue.pending.length, 1);
  assert.equal(queued.queue.pending[0].type, "itemList");
  const restored = apply(queued.document, queued.queue.past[0].inverse[0]);
  assert.deepEqual(restored.body[0].itemList, canonical.body[0].itemList);
});

test("CLI outline exposes canonical static-list dimensions", () => {
  const canonical = parsePageDocument(page());
  const outline = inspectPageDocument(canonical, { view: "outline" });
  const list = outline.items.find((item) => item.id === "cards");
  assert.deepEqual(list.itemList, { fields: 3, rows: 2 });
});

test("template deletion clears affected bindings and duplication remaps them", () => {
  const canonical = parsePageDocument(page());
  const removed = editDocument(canonical, { type: "remove", path: [0, 0, 1] });
  assert.equal(removed.body[0].itemList.fields.find((field) => field.id === "title").binding, undefined);
  const duplicated = editDocument(canonical, { type: "duplicate", path: [0] }), copy = duplicated.body[1];
  assert.notEqual(copy.id, "cards");
  const copyIds = new Set([copy.children[0].id, ...copy.children[0].children.map((child) => child.id)]);
  assert.ok(copy.itemList.fields.every((field) => !field.binding || copyIds.has(field.binding)));
  assert.doesNotThrow(() => parsePageDocument(duplicated));
});
