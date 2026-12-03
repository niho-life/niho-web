import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePageDocument, projectItemLists } from "@niho/web/core";
import { editDocument, editDocumentById } from "@niho/web/editor-model";
import { operationQueue, queuePageEdit, queuePageTravel } from "../dist/editor-operation-queue.js";
import { parsePageOperation } from "../dist/editing-page-operations.js";
import { convertItemListNode } from "../dist/item-list-conversion.js";

const shell = (body) => parsePageDocument({ schemaVersion: 1, siteId: "demo", pageId: "home", locale: "ja", revision: 1, title: "Cards", tokens: {}, body });
const card = (suffix, title, photo, style = { base: { padding: 12 } }) => ({
  type: "element", id: `row-${suffix}`, tag: "li", style, children: [
    { type: "element", id: `title-${suffix}`, tag: "h2", children: [{ type: "text", text: title.split("\n")[0] }, ...(title.includes("\n") ? [{ type: "element", id: `break-${suffix}`, tag: "br", children: [] }, { type: "text", text: title.split("\n")[1] }] : [])] },
    { type: "element", id: `photo-${suffix}`, tag: "img", attrs: { src: photo, alt: `写真${suffix}` }, children: [] },
    { type: "element", id: `link-${suffix}`, tag: "a", attrs: { href: `/card/${suffix}` }, children: [{ type: "text", text: "詳しく見る" }] }
  ]
});
const ordinary = () => shell([{ type: "element", id: "cards", tag: "ul", style: { base: { display: "grid", gap: 16 } }, children: [
  card("a", "海辺\n二行目", "/a.webp"), card("b", "山の家", "/b.webp")
] }]);

test("homogeneous ordinary cards become typed rows with deterministic IDs and round-trip values", () => {
  const before = ordinary(), operation = parsePageOperation({ type: "itemListConversion", nodeId: "cards", enabled: true }, "$operation");
  const converted = editDocumentById(before, operation), list = converted.body[0];
  assert.equal(list.id, "cards");
  assert.deepEqual(list.itemList.rows.map(({ id }) => id), ["row-a", "row-b"]);
  assert.equal(new Set(list.itemList.fields.map(({ id }) => id)).size, list.itemList.fields.length);
  const text = list.itemList.fields.find(({ binding }) => binding === "title-a");
  const photo = list.itemList.fields.find(({ binding }) => binding === "photo-a");
  const href = list.itemList.fields.find(({ binding, kind }) => binding === "link-a" && kind === "link");
  assert.deepEqual([text.kind, photo.kind, href.kind], ["text", "image", "link"]);
  assert.equal(list.itemList.rows[0].values[text.id], "海辺\n二行目");
  assert.deepEqual(list.itemList.rows[1].values[photo.id], { src: "/b.webp", alt: "写真b" });
  assert.equal(list.itemList.rows[1].values[href.id], "/card/b");

  const reordered = structuredClone(converted);
  reordered.body[0].itemList.rows.reverse();
  assert.deepEqual(reordered.body[0].itemList.rows.map(({ id }) => id), ["row-b", "row-a"]);
  assert.deepEqual(reordered.body[0].itemList.fields.map(({ id }) => id), list.itemList.fields.map(({ id }) => id));

  const detached = editDocumentById(converted, parsePageOperation({ type: "itemListConversion", nodeId: "cards", enabled: false }, "$operation"));
  const cards = detached.body[0].children;
  assert.deepEqual(cards.map((entry) => entry.children[0].children.map((part) => part.type === "text" ? part.text : part.tag)), [["海辺", "br", "二行目"], ["山の家"]]);
  assert.deepEqual(cards.map((entry) => entry.children[2].attrs.href), ["/card/a", "/card/b"]);
  const attachedAgain = editDocumentById(detached, { type: "itemListConversion", nodeId: "cards", enabled: true });
  assert.deepEqual(attachedAgain.body[0].itemList.rows.map(({ values }) => Object.values(values)), converted.body[0].itemList.rows.map(({ values }) => Object.values(values)));
});

test("a single block card keeps its designer element and selected ID while becoming one editable row", () => {
  const source = { type: "element", id: "rental-card", name: "カード", tag: "article", attrs: { title: "注目" }, style: { base: { padding: 20, borderRadius: 8 } }, children: [
    { type: "element", id: "rental-title", tag: "h3", children: [{ type: "text", text: "一軒家" }] }
  ] };
  const result = convertItemListNode(source, true), kept = result.children[0].children[0];
  assert.equal(result.id, source.id);
  assert.equal(result.name, source.name);
  assert.equal(kept.tag, "article");
  assert.deepEqual(kept.attrs, source.attrs);
  assert.deepEqual(kept.style, source.style);
  assert.equal(result.itemList.rows.length, 1);
  assert.doesNotThrow(() => shell([result]));
});

test("detaching materializes multiline values, null photos, ordering and empty lists as ordinary nodes", () => {
  const converted = editDocumentById(ordinary(), { type: "itemListConversion", nodeId: "cards", enabled: true });
  const list = structuredClone(converted.body[0]), text = list.itemList.fields.find(({ kind }) => kind === "text"), photo = list.itemList.fields.find(({ kind }) => kind === "image");
  list.itemList.rows = [
    { ...list.itemList.rows[1], values: { ...list.itemList.rows[1].values, [text.id]: "先頭\n続き", [photo.id]: null } },
    list.itemList.rows[0]
  ];
  const detached = convertItemListNode(list, false);
  assert.equal(detached.children.length, 2);
  assert.deepEqual(detached.children[0].children[0].children.map((node) => node.type === "text" ? node.text : node.tag), ["先頭", "br", "続き"]);
  assert.equal(detached.children[0].children.some((node) => node.type === "element" && node.tag === "img"), false);
  const empty = structuredClone(list); empty.itemList.rows = [];
  assert.deepEqual(convertItemListNode(empty, false).children, []);
});

test("conversion refuses every non-preservable difference before editing", () => {
  const style = ordinary(); style.body[0].children[1].style.base.padding = 13;
  assert.throws(() => editDocumentById(style, { type: "itemListConversion", nodeId: "cards", enabled: true }), /2行目.*スタイル/u);
  const tag = ordinary(); tag.body[0].children[1].children[0].tag = "h3";
  assert.throws(() => editDocumentById(tag, { type: "itemListConversion", nodeId: "cards", enabled: true }), /2行目.*タグ/u);
  const srcSet = ordinary(); srcSet.body[0].children[0].children[1].attrs.srcSet = "/a.webp 2x";
  assert.throws(() => editDocumentById(srcSet, { type: "itemListConversion", nodeId: "cards", enabled: true }), /srcSet/u);
  const htmlId = ordinary(); htmlId.body[0].children[0].children[0].attrs = { id: "heading-a" };
  assert.throws(() => editDocumentById(htmlId, { type: "itemListConversion", nodeId: "cards", enabled: true }), /HTML ID/u);
  const formatted = ordinary(); formatted.body[0].children[1].children[0].children = [{
    type: "element", id: "strong-text", tag: "strong", children: [{ type: "text", text: "見出し" }]
  }];
  assert.throws(() => editDocumentById(formatted, { type: "itemListConversion", nodeId: "cards", enabled: true }), /2行目.*装飾/u);
});

test("converting a div of list-item cards keeps every row and removes browser default indent", () => {
  const before = ordinary(); before.body[0].tag = "div";
  const result = editDocumentById(before, { type: "itemListConversion", nodeId: "cards", enabled: true }).body[0];
  assert.equal(result.tag, "ul");
  assert.equal(result.style.base.paddingLeft, 0);
  assert.equal(result.itemList.rows.length, 2);
});

test("converting a text node with source line breaks preserves HTML whitespace and explicit br", () => {
  const before = ordinary(), title = before.body[0].children[0].children[0];
  title.children[0].text = "海辺\r\nの家";
  const converted = editDocumentById(before, { type: "itemListConversion", nodeId: "cards", enabled: true });
  const data = converted.body[0].itemList, boundTitle = data.fields.find(({ binding }) => binding === title.id);
  assert.equal(data.rows[0].values[boundTitle.id], "海辺 の家\n二行目");
  const detached = editDocumentById(converted, { type: "itemListConversion", nodeId: "cards", enabled: false });
  assert.deepEqual(detached.body[0].children[0].children[0].children.map((node) => node.type === "text" ? node.text : node.tag), ["海辺 の家", "br", "二行目"]);
});

test("conversion is one narrow stable-ID change with exact API undo and normal locks", () => {
  const before = ordinary(), apply = (document, operation) => editDocumentById(document, operation), local = { type: "itemListConversion", path: [0], enabled: true };
  const queued = queuePageEdit(operationQueue(before), before, [local], editDocument, apply);
  assert.equal(queued.queue.fallback, false);
  assert.deepEqual(queued.queue.pending, [{ type: "itemListConversion", nodeId: "cards", enabled: true }]);
  assert.equal(queued.queue.past.length, 1);
  assert.equal(queued.queue.past[0].inverse.length, 2);
  const undoneDocument = queued.queue.past[0].inverse.reduce(apply, queued.document);
  const undone = queuePageTravel(queued.queue, queued.document, undoneDocument, "undo", apply);
  assert.equal(undone.fallback, false);
  assert.deepEqual(undoneDocument, before);
  const redone = undone.future[0].forward.reduce(apply, undoneDocument);
  assert.deepEqual(projectItemLists(redone).document.body[0].children.length, 2);
  assert.throws(() => editDocumentById(before, { type: "itemListConversion", nodeId: "cards", enabled: true }, {}, [{ nodeId: "title-b", fields: ["children"], reason: "CMS" }]), /データ連動値.*CMS/u);
});
