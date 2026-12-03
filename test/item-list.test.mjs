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
import { affectedBySiteStyles, tokenUsage } from "../dist/style-model.js";
import { assetPlacement } from "../dist/editor-assets.js";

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

const carouselPage = () => ({ schemaVersion: 1, siteId: "demo", pageId: "gallery", locale: "ja", revision: 1, title: "Carousels", tokens: {}, body: [
  { type: "element", id: "ordinary-carousel", tag: "div", interaction: { type: "carousel", binding: {
    slideIds: ["ordinary-one", "ordinary-two"], nextIds: ["ordinary-next"], loop: false, swipe: true
  } }, children: [
    { type: "element", id: "ordinary-one", tag: "div", children: [{ type: "text", text: "通常1" }] },
    { type: "element", id: "ordinary-two", tag: "div", children: [{ type: "text", text: "通常2" }] },
    { type: "element", id: "ordinary-next", tag: "a", attrs: { href: "#ordinary-carousel" }, children: [{ type: "text", text: "次" }] }
  ] },
  { type: "element", id: "data-carousel", tag: "div", interaction: { type: "carousel", binding: {
    slideIds: ["gallery-data"], previousIds: ["gallery-previous"], nextIds: ["gallery-next"], playPauseIds: ["gallery-pause"],
    autoplayMs: 4000, fadeMs: 600, initiallyPlaying: false, loop: true, swipe: true
  } }, children: [
    { type: "element", id: "gallery-data", tag: "div", itemList: { fields: [
      { id: "narrow", label: "小さい画像", kind: "image", binding: "slide-narrow" },
      { id: "wide", label: "大きい画像", kind: "image", binding: "slide-wide" },
      { id: "photo", label: "通常画像", kind: "image", binding: "slide-image" },
      { id: "title", label: "見出し", kind: "text", binding: "slide-title" },
      { id: "description", label: "説明", kind: "text", binding: "slide-description" }
    ], rows: [
      { id: "first", values: { narrow: { src: "/first-small.webp" }, wide: { asset: { provider: "uploads", id: "first-wide" } }, photo: { src: "/first.webp", alt: "海" }, title: "海辺", description: "一件目" } },
      { id: "second", values: { narrow: null, wide: { src: "/second-wide.webp" }, photo: { asset: { provider: "uploads", id: "second" }, alt: "山" }, title: "山の家", description: "二件目" } }
    ] }, children: [
      { type: "element", id: "slide-template", tag: "div", children: [
        { type: "element", id: "slide-picture", tag: "picture", children: [
          { type: "element", id: "slide-narrow", tag: "source", attrs: { srcSet: "/placeholder-small.webp", media: "(max-width: 767px)", type: "image/webp" }, children: [] },
          { type: "element", id: "slide-wide", tag: "source", attrs: { srcSet: "/placeholder-wide.webp", media: "(min-width: 768px)", type: "image/webp" }, children: [] },
          { type: "element", id: "slide-image", tag: "img", attrs: { src: "/placeholder.webp", alt: "" }, children: [] }
        ] },
        { type: "element", id: "slide-title", tag: "h2", children: [{ type: "text", text: "見出し" }] },
        { type: "element", id: "slide-description", tag: "p", children: [{ type: "text", text: "説明" }] }
      ] }
    ] },
    { type: "element", id: "gallery-previous", tag: "a", attrs: { href: "#data-carousel" }, children: [{ type: "text", text: "前" }] },
    { type: "element", id: "gallery-next", tag: "a", attrs: { href: "#data-carousel" }, children: [{ type: "text", text: "次" }] },
    { type: "element", id: "gallery-pause", tag: "a", attrs: { href: "#data-carousel" }, children: [{ type: "text", text: "停止" }] }
  ] }
] });

const styledPage = () => {
  const input = page(), list = input.body[0], template = list.children[0];
  input.tokens = { brand: { type: "color", value: "#245544" }, space: { type: "length", value: "12px" } };
  template.style = { base: { padding: 20, backgroundImage: { asset: { provider: "uploads", id: "common" } }, backgroundColor: "#ffffff", color: "#222222" }, responsive: [{ minWidth: 768, declarations: { padding: 32, backgroundColor: "#f5f5f5" } }] };
  list.itemList.fields.push(
    { id: "background", label: "背景画像", kind: "backgroundImage", binding: "card-template" },
    { id: "surface", label: "背景色", kind: "backgroundColor", binding: "card-template" },
    { id: "ink", label: "文字色", kind: "color", binding: "card-template" }
  );
  Object.assign(list.itemList.rows[0].values, { background: { asset: { provider: "uploads", id: "row-background" } }, surface: { token: "brand" }, ink: "#ffffff" });
  Object.assign(list.itemList.rows[1].values, { background: "none", surface: null, ink: { token: "brand" } });
  return input;
};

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

test("style fields mix with existing fields and only override the projected base style", () => {
  const canonical = parsePageDocument(styledPage()), before = structuredClone(canonical.body[0].children[0]);
  const projected = projectItemLists(canonical), [first, second] = projected.document.body[0].children;
  assert.deepEqual(canonical.body[0].children[0], before, "the canonical template stays unchanged");
  assert.deepEqual(first.style.base, { padding: 20, backgroundImage: { asset: { provider: "uploads", id: "row-background" } }, backgroundColor: { token: "brand" }, color: "#ffffff" });
  assert.deepEqual(second.style.base, { padding: 20, backgroundImage: "none", backgroundColor: "#ffffff", color: { token: "brand" } }, "null keeps the shared background color");
  assert.deepEqual(first.style.responsive, before.style.responsive, "responsive declarations stay intact");
  assert.deepEqual(projected.origins.get(first.id), { listId: "cards", rowId: "first", templateNodeId: "card-template" });
  assert.deepEqual(projected.document.body[0].children.map((row) => row.children[1].children[0].text), ["一件目", "二件目"]);
  const html = renderPageToHtml(canonical, {}, { assets: { "uploads:common": { src: "/common.webp" }, "uploads:row-background": { src: "/row-background.webp" }, "uploads:first": { src: "/first.webp" } } });
  assert.match(html, /row-background\.webp/u, "rendering resolves the projected background source");
  assert.doesNotMatch(html, /common\.webp/u, "row values replace or explicitly clear the shared background source");
});

test("style fields reject CSS, remote backgrounds, and invalid color token references", () => {
  const invalid = (mutate, pattern, options) => {
    const input = styledPage(); mutate(input.body[0].itemList.rows[0].values, input);
    assert.throws(() => parsePageDocument(input, {}, options), (error) => error instanceof DocumentValidationError && pattern.test(error.message));
  };
  invalid((values) => { values.background = "url(https://example.test/a.webp)"; }, /expected a JSON object/u);
  invalid((values) => { values.background = { asset: { provider: "uploads", id: "safe" }, css: "cover" }; }, /unknown field/u);
  invalid((values) => { values.surface = "url(https://example.test/a.webp)"; }, /unsupported style value/u);
  invalid((values) => { values.ink = "red;display:none"; }, /unsupported style value/u);
  invalid((values) => { values.surface = { token: "missing" }; }, /unknown token/u);
  invalid((values) => { values.surface = { token: "space" }; }, /incompatible token type/u);

  const siteToken = styledPage(); siteToken.body[0].itemList.rows[0].values.surface = { token: "shared-brand" };
  assert.doesNotThrow(() => parsePageDocument(siteToken, {}, { siteStyles: { tokens: { "shared-brand": { type: "color", value: "#123456" } } } }));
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

test("static and data-backed carousels render together with direct stable slides and existing controls", () => {
  const canonical = parsePageDocument(carouselPage()), first = projectItemLists(canonical);
  const ordinary = first.document.body[0], carousel = first.document.body[1];
  assert.deepEqual(ordinary.interaction.binding.slideIds, ["ordinary-one", "ordinary-two"]);
  assert.equal(carousel.children.some(({ id }) => id === "gallery-data"), false, "the storage marker is not rendered");
  assert.equal(carousel.interaction.binding.slideIds.length, 2);
  assert.deepEqual(carousel.children.slice(0, 2).map(({ id }) => id), carousel.interaction.binding.slideIds);
  assert.deepEqual(carousel.interaction.binding, {
    slideIds: carousel.interaction.binding.slideIds, previousIds: ["gallery-previous"], nextIds: ["gallery-next"], playPauseIds: ["gallery-pause"],
    autoplayMs: 4000, fadeMs: 600, initiallyPlaying: false, loop: true, swipe: true
  });
  const firstIds = [...first.origins].filter(([, origin]) => origin.listId === "gallery-data" && origin.rowId === "first").map(([id]) => id).sort();
  const reordered = carouselPage(); reordered.body[1].children[0].itemList.rows.reverse();
  const secondProjection = projectItemLists(parsePageDocument(reordered));
  const reorderedIds = [...secondProjection.origins].filter(([, origin]) => origin.listId === "gallery-data" && origin.rowId === "first").map(([id]) => id).sort();
  assert.deepEqual(reorderedIds, firstIds, "row order does not change generated IDs");

  const html = renderPageToHtml(canonical, {}, { assets: {
    "uploads:first-wide": { src: "/resolved-wide.webp" }, "uploads:second": { src: "/resolved-second.webp" }
  } });
  const document = new JSDOM(html).window.document, root = document.querySelector('[data-nw-node="data-carousel"]');
  const slides = [...root.children].filter((child) => child.hasAttribute("data-nw-carousel-slide"));
  assert.equal(slides.length, 2);
  assert.deepEqual(slides.map((slide) => slide.getAttribute("data-nw-carousel-slide")), ["0", "1"]);
  assert.equal(root.getAttribute("data-nw-carousel-autoplay"), "4000");
  assert.equal(root.getAttribute("data-nw-carousel-fade"), "600");
  assert.equal(root.getAttribute("data-nw-carousel-paused"), "true");
  assert.ok(root.querySelector('[data-nw-node="gallery-previous"][data-nw-carousel-previous]'));
  assert.ok(root.querySelector('[data-nw-node="gallery-next"][data-nw-carousel-next]'));
  assert.ok(root.querySelector('[data-nw-node="gallery-pause"][data-nw-carousel-play-pause]'));
  assert.equal(slides[0].querySelector('source[media="(max-width: 767px)"]').getAttribute("srcset"), "/first-small.webp");
  assert.equal(slides[0].querySelector('source[media="(min-width: 768px)"]').getAttribute("srcset"), "/resolved-wide.webp");
  assert.equal(slides[0].querySelector("img").getAttribute("src"), "/first.webp");
  assert.equal(slides[1].querySelector('source[media="(max-width: 767px)"]'), null, "an empty candidate is omitted alone");
  assert.equal(slides[1].querySelector("img").getAttribute("src"), "/resolved-second.webp");
});

test("carousel source assets fall back to img when unresolved and source values keep strict image shape", () => {
  const input = carouselPage(), canonical = parsePageDocument(input);
  assert.deepEqual(collectAssetReferences(canonical).filter(({ target }) => target === "itemList").map(({ reference }) => reference), [
    { provider: "uploads", id: "first-wide" }, { provider: "uploads", id: "second" }
  ]);
  const html = new JSDOM(renderPageToHtml(canonical, {}, { assets: { "uploads:second": { src: "/second.webp" } } })).window.document;
  const first = html.querySelector('[data-nw-node="data-carousel"] [data-nw-carousel-slide="0"]');
  assert.equal(first.querySelector('source[media="(min-width: 768px)"]'), null);
  assert.equal(first.querySelector("img").getAttribute("src"), "/first.webp");
  const picked = assetPlacement(canonical, {
    provider: "uploads", id: "picked", siteId: "demo", kind: "image", status: "ready", name: "picked.webp", mimeType: "image/webp", bytes: 10,
    alt: "sourceには保存しない説明", version: "v1", updatedAt: "2026-12-04T00:00:00Z"
  }, { purpose: "itemList", path: [1, 0], rowId: "first", fieldId: "narrow" });
  assert.deepEqual(picked.operation.value.rows[0].values.narrow, { asset: { provider: "uploads", id: "picked" } });

  input.body[1].children[0].itemList.rows[0].values.narrow = { srcSet: "/unsafe.webp 2x" };
  assert.throws(() => parsePageDocument(input), /unknown field/u);
  input.body[1].children[0].itemList.rows[0].values.narrow = { src: "javascript:alert(1)" };
  assert.throws(() => parsePageDocument(input), /image URL|unsafe/u);
});

test("carousel data validation enforces its sole marker, row limits, and controls outside repeated slides", () => {
  const reject = (mutate, pattern) => {
    const input = carouselPage(); mutate(input);
    assert.throws(() => parsePageDocument(input), (error) => error instanceof DocumentValidationError && pattern.test(error.message));
  };
  reject((input) => { input.body[1].children[0].itemList.rows.length = 1; }, /requires 2-64 rows/u);
  reject((input) => { const row = input.body[1].children[0].itemList.rows[0]; input.body[1].children[0].itemList.rows = Array.from({ length: 65 }, (_, index) => ({ ...structuredClone(row), id: `row-${index}` })); }, /requires 2-64 rows/u);
  reject((input) => { input.body[1].interaction.binding.slideIds.push("gallery-next"); }, /bindings overlap|direct flow children|single direct slide binding/u);
  reject((input) => { input.body[1].interaction.binding.nextIds = ["slide-title"]; }, /outside the slides/u);
  reject((input) => { input.body[1].children[0].children[0].children[0].tag = "div"; }, /source requires a picture parent|source binding must be directly inside picture|binding does not fit/u);
});

test("pages.apply itemList edits and list detachment use the same carousel rows", () => {
  const canonical = parsePageDocument(carouselPage()), value = structuredClone(canonical.body[1].children[0].itemList);
  value.rows.reverse();
  const changed = editDocumentById(canonical, parsePageOperation({ type: "itemList", nodeId: "gallery-data", value }, "$operation"));
  assert.deepEqual(changed.body[1].children[0].itemList.rows.map(({ id }) => id), ["second", "first"]);
  const detached = editDocumentById(changed, parsePageOperation({ type: "itemListConversion", nodeId: "gallery-data", enabled: false }, "$operation"));
  const carousel = detached.body[1];
  assert.equal(carousel.children.some(({ id }) => id === "gallery-data"), false);
  assert.deepEqual(carousel.children.slice(0, 2).map(({ id }) => id), carousel.interaction.binding.slideIds);
  assert.equal(carousel.interaction.binding.slideIds.length, 2);
  assert.doesNotThrow(() => parsePageDocument(detached));

  const queued = queuePageEdit(operationQueue(changed), changed, [{ type: "itemListConversion", path: [1, 0], enabled: false }], editDocument, editDocumentById);
  assert.equal(queued.queue.fallback, false);
  const restored = queued.queue.past[0].inverse.reduce((doc, operation) => editDocumentById(doc, operation), queued.document);
  assert.deepEqual(restored, changed);
});

test("static list validation rejects unsafe or foreign repeated structures", () => {
  const base = page(), list = base.body[0];
  const invalid = (change, pattern) => assert.throws(() => parsePageDocument({ ...base, body: [{ ...list, ...change }] }), (error) => error instanceof DocumentValidationError && pattern.test(error.message));
  invalid({ itemList: { ...list.itemList, fields: [{ ...list.itemList.fields[0], binding: "foreign" }], rows: [{ id: "row", values: { title: "x" } }] } }, /outside its template/u);
  invalid({ children: [{ ...list.children[0], children: [...list.children[0].children, { type: "element", id: "nested", tag: "ul", children: [{ type: "element", id: "nested-li", tag: "li", children: [] }] }] }] }, /nested lists/u);
  invalid({ children: [{ ...list.children[0], attrs: { "aria-labelledby": "other-row" } }] }, /inside the same template/u);
  invalid({ itemList: { ...list.itemList, rows: [{ id: "bad", values: { title: "x", url: "javascript:alert(1)", photo: null } }] } }, /unsafe URL/u);
});

test("FAQ rows keep native disclosures, local labels and optional answer content when reordered", () => {
  const input = page();
  input.body[0].children[0].children = [{ type: "element", tag: "details", id: "question-box", children: [
    { type: "element", tag: "summary", id: "summary", attrs: { id: "question-label" }, children: [
      { type: "element", tag: "span", id: "question-text", children: [] }
    ] },
    { type: "element", tag: "div", id: "answer-box", attrs: { "aria-labelledby": "question-label" }, children: [
      { type: "element", tag: "p", id: "answer-text", children: [] },
      { type: "element", tag: "p", id: "extra-text", children: [] },
      { type: "element", tag: "a", id: "answer-link", children: [] }
    ] }
  ] }];
  const fields = [
    { id: "question", label: "質問", kind: "text", binding: "question-text" },
    { id: "answer", label: "回答", kind: "text", binding: "answer-text" },
    { id: "extra", label: "補足", kind: "text", binding: "extra-text", omitWhenEmpty: true },
    { id: "link", label: "リンク名", kind: "text", binding: "answer-link", omitWhenEmpty: true },
    { id: "url", label: "リンク先", kind: "link", binding: "answer-link" }
  ];
  const rows = [
    { id: "first", values: { question: "質問1", answer: "回答\n続き", extra: "補足", link: "詳細", url: "#question-label" } },
    { id: "second", values: { question: "質問2", answer: "回答2", extra: null, link: "", url: null } }
  ];
  input.body[0].itemList = { fields, rows };
  const render = () => [...new JSDOM(renderPageToHtml(parsePageDocument(input))).window.document.querySelectorAll("details")];
  const [first, second] = render();
  const label = first.querySelector("summary").id;
  assert.notEqual(label, second.querySelector("summary").id);
  assert.equal(first.querySelector("div").getAttribute("aria-labelledby"), label);
  assert.equal(first.querySelector("a").getAttribute("href"), `#${label}`);
  assert.equal(first.querySelectorAll("p").length, 2);
  assert.equal(first.querySelectorAll("br").length, 1);
  assert.equal(second.querySelectorAll("p").length, 1);
  assert.equal(second.querySelector("a"), null);
  assert.equal(first.open, false);
  input.body[0].itemList.rows.reverse();
  assert.equal(render()[1].querySelector("summary").id, label);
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

test("itemList wire operation checks token shape before document token resolution", () => {
  const canonical = parsePageDocument(styledPage()), value = structuredClone(canonical.body[0].itemList);
  value.rows[0].values.surface = { token: "not-yet-known" };
  const operation = parsePageOperation({ type: "itemList", nodeId: "cards", value }, "$.operations[0]");
  assert.throws(() => editDocumentById(canonical, operation), /unknown token/u);
  value.rows[0].values.surface = { token: "bad name" };
  assert.throws(() => parsePageOperation({ type: "itemList", nodeId: "cards", value }, "$.operations[0]"), /identifier/u);
});

test("itemList background assets are collected, picked, and replaced through shared asset paths", () => {
  const canonical = parsePageDocument(styledPage());
  assert.deepEqual(collectAssetReferences(canonical).filter(({ target }) => target === "itemList").map(({ reference }) => reference), [
    { provider: "uploads", id: "first" }, { provider: "uploads", id: "row-background" }
  ]);
  const picked = assetPlacement(canonical, {
    provider: "uploads", id: "picked", siteId: "demo", kind: "image", status: "ready", name: "picked.webp", mimeType: "image/webp", bytes: 10,
    alt: "不要", version: "v1", updatedAt: "2026-12-04T00:00:00Z"
  }, { purpose: "itemList", path: [0], rowId: "second", fieldId: "background" });
  assert.deepEqual(picked.operation.value.rows[1].values.background, { asset: { provider: "uploads", id: "picked" } });
  const replaced = editDocument(canonical, { type: "replaceAsset", from: { provider: "uploads", id: "row-background" }, to: { provider: "uploads", id: "replacement" } });
  assert.deepEqual(replaced.body[0].itemList.rows[0].values.background, { asset: { provider: "uploads", id: "replacement" } });
});

test("itemList color token usage participates in usage, replacement, deletion, and site-style impact paths", () => {
  const canonical = parsePageDocument(styledPage());
  assert.deepEqual(tokenUsage(canonical, "brand").nodes.filter(({ itemList }) => itemList).map(({ nodeId, property, itemList }) => ({ nodeId, property, itemList })), [
    { nodeId: "cards", property: "backgroundColor", itemList: { rowId: "first", fieldId: "surface" } },
    { nodeId: "cards", property: "color", itemList: { rowId: "second", fieldId: "ink" } }
  ]);
  canonical.tokens.dark = { type: "color", value: "#245544" };
  const replaced = editDocument(canonical, { type: "tokenReplace", from: "brand", to: "dark" });
  assert.deepEqual(replaced.body[0].itemList.rows[0].values.surface, { token: "dark" });
  assert.deepEqual(replaced.body[0].itemList.rows[1].values.ink, { token: "dark" });
  const literal = editDocument(canonical, { type: "token", name: "brand" });
  assert.equal(literal.body[0].itemList.rows[0].values.surface, "#245544");
  assert.equal(literal.body[0].itemList.rows[1].values.ink, "#245544");

  const sharedInput = styledPage();
  delete sharedInput.tokens.brand;
  const before = { tokens: { brand: { type: "color", value: "#245544" } } }, after = { tokens: { brand: { type: "color", value: "#884422" } } };
  const shared = parsePageDocument(sharedInput, {}, { siteStyles: before });
  assert.equal(affectedBySiteStyles(shared, before, after), true);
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
