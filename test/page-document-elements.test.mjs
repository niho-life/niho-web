import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { DocumentValidationError, parseComponentLibrary, parsePageDocument } from "@niho/web/core";
import { PageRenderer } from "@niho/web/react";
import { collectLocalizationUnits, createLocalizationOverlay, materializeLocalizedPage } from "@niho/web/localization";
import { createComponentFromNode } from "../dist/component-model.js";
import { editDocument } from "../dist/editor-model.js";
import { projectLayers } from "../dist/layers.js";

const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));
const text = (value) => ({ type: "text", text: value });
const element = (id, tag, attrs = undefined, children = []) => ({ type: "element", id, tag, ...(attrs ? { attrs } : {}), children });
const document = (body) => ({ ...structuredClone(fixture), siteId: "site", pageId: "page", locale: "ja-JP", body });
const reject = (input, pattern) => assert.throws(() => parsePageDocument(input), (error) => error instanceof DocumentValidationError && pattern.test(error.message));

const table = () => element("prices", "table", { "data-kind": "prices" }, [
  element("caption", "caption", undefined, [text("料金")]),
  element("columns", "colgroup", undefined, [element("label-col", "col"), element("value-col", "col")]),
  element("head", "thead", undefined, [element("head-row", "tr", undefined, [
    element("service-head", "th", { id: "service", scope: "col" }, [text("内容")]),
    element("price-head", "th", { id: "price", scope: "col", colSpan: 1 }, [text("料金")])
  ])]),
  element("body", "tbody", undefined, [element("body-row", "tr", undefined, [
    element("service-cell", "th", { scope: "row" }, [text("相談")]),
    element("price-cell", "td", { headers: "price", rowSpan: 1 }, [text("無料")])
  ])]),
  element("foot", "tfoot", undefined, [element("foot-row", "tr", undefined, [element("note", "td", { colSpan: "2" }, [text("税込")])])])
]);

const svg = () => element("mark", "svg", {
  viewBox: "0 0 100 100", width: 100, height: 100, preserveAspectRatio: "xMidYMid meet", focusable: "false",
  role: "img", "aria-label": "安全な図形", "data-chart": "summary", fill: "none", stroke: "currentColor"
}, [element("group", "g", { opacity: 0.8, strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "bevel", strokeDasharray: "2 4" }, [
  element("path", "path", { d: "M 5 50 C 20 10, 80 10, 95 50 Z", fill: "#abcdef", fillRule: "evenodd" }),
  element("circle", "circle", { cx: 25, cy: 25, r: 10, fillOpacity: 0.5 }),
  element("ellipse", "ellipse", { cx: 50, cy: 50, rx: 20, ry: 10 }),
  element("line", "line", { x1: 0, y1: 0, x2: 100, y2: 100, strokeOpacity: 0.7 }),
  element("polyline", "polyline", { points: "0,80 20,60 40,80" }),
  element("polygon", "polygon", { points: "60,80 80,60 100,80" }),
  element("rect", "rect", { x: 10, y: 70, width: 20, height: 15, rx: 2, ry: 2 })
])]);

test("table and limited SVG nodes round-trip and render their safe attributes", () => {
  const input = document([table(), svg()]);
  const parsed = parsePageDocument(input);
  assert.deepEqual(parsed.body, input.body);
  const html = renderToString(createElement(PageRenderer, { document: input }));
  assert.match(html, /<table[^>]*data-kind="prices"/u);
  assert.match(html, /<th[^>]*scope="col"/u);
  assert.match(html, /<td[^>]*headers="price"[^>]*rowSpan="1"/u);
  assert.match(html, /<svg[^>]*viewBox="0 0 100 100"[^>]*data-chart="summary"/u);
  assert.match(html, /<path[^>]*d="M 5 50 C 20 10, 80 10, 95 50 Z"[^>]*fill-rule="evenodd"/u);
  assert.doesNotMatch(html, /(?:transform|filter|foreignObject|<use|<image)/u);
  const canvas = renderToString(createElement(PageRenderer, { document: input, canvas: {} }));
  const canvasSvg = canvas.match(/<svg[^>]*>/u)?.[0] ?? "";
  assert.match(canvasSvg, /data-nw-owner=/u);
  assert.match(canvasSvg, /viewBox="0 0 100 100"/u);
  assert.match(canvasSvg, /data-chart="summary"/u);
  assert.match(canvas, /<td[^>]*headers="price"[^>]*rowSpan="1"/u);
});

test("table content models and attributes reject malformed structures", () => {
  const cases = [
    document([element("bad", "table", undefined, [element("cell", "td", undefined, [text("x")])])]),
    document([element("bad", "table", undefined, [element("body", "tbody", undefined, [element("row", "tr", undefined, [element("cell", "td", undefined, [text("x")])])]), element("caption", "caption", undefined, [text("late")])])]),
    document([element("bad", "table", undefined, [element("row", "tr", undefined, [element("cell", "td", undefined, [text("x")])]), element("body", "tbody", undefined, [element("row2", "tr", undefined, [element("cell2", "td", undefined, [text("y")])])])])]),
    document([element("bad", "tr", undefined, [element("cell", "td", undefined, [text("x")])])]),
    document([element("bad", "table", undefined, [element("row", "tr", undefined, [])])]),
    document([element("bad", "table", undefined, [element("row", "tr", undefined, [element("cell", "td", { scope: "col" }, [text("x")])])])]),
    document([element("bad", "table", undefined, [element("row", "tr", undefined, [element("cell", "td", { headers: "missing" }, [text("x")])])])]),
    document([element("bad", "table", undefined, [element("caption", "caption", undefined, [element("nested", "div", undefined, [element("nested-table", "table")])])])])
  ];
  for (const input of cases) reject(input, /table|unknown (?:key|field)|rows|cells|nesting/u);
  const invalidSpan = document([table()]); invalidSpan.body[0].children[2].children[0].children[1].attrs.colSpan = 1001;
  reject(invalidSpan, /span|integer/u);
});

test("inline SVG uses its own content model and tables require explicit sections", () => {
  for (const tag of ["p", "span", "a", "button"]) {
    const attrs = tag === "a" ? { href: "/" } : tag === "button" ? { type: "button" } : undefined;
    const input = document([element("outer", tag, attrs, [
      element("icon", "svg", { viewBox: "0 0 10 10" }, [
        element("group", "g", undefined, [element("square", "rect", { width: 10, height: 10 })])
      ])
    ])]);
    assert.deepEqual(parsePageDocument(input).body, input.body);
    assert.match(renderToString(createElement(PageRenderer, { document: input })), /<svg[^>]*><g[^>]*><rect/u);
  }
  reject(document([element("table", "table", undefined, [
    element("row", "tr", undefined, [element("cell", "td", undefined, [text("x")])])
  ])]), /nesting/u);
});

test("limited SVG rejects executable/resource elements and unsafe geometry or paint", () => {
  const invalid = [
    () => { const value = svg(); value.children[0].children.push(element("use", "use", { href: "#shape" })); return value; },
    () => { const value = svg(); value.children[0].attrs.transform = "scale(2)"; return value; },
    () => { const value = svg(); value.children[0].attrs.filter = "url(#blur)"; return value; },
    () => { const value = svg(); value.children[0].attrs.fill = "url(#gradient)"; return value; },
    () => { const value = svg(); value.children[0].attrs.strokeWidth = -1; return value; },
    () => { const value = svg(); value.children[0].attrs.strokeDasharray = "2 -1"; return value; },
    () => { const value = svg(); value.children[0].children[0].attrs.d = "M0 0<script>"; return value; },
    () => { const value = svg(); value.children[0].children[4].attrs.points = "0,0 10"; return value; },
    () => { const value = svg(); value.children.push(element("html", "div", undefined, [])); return value; },
    () => { const value = svg(); value.children.push(text("not SVG text")); return value; }
  ];
  for (const change of invalid) reject(document([change()]), /unsupported|unknown (?:key|field)|unsafe SVG|invalid SVG|nesting|text not allowed/u);
  const tooLong = svg(); tooLong.children[0].children[0].attrs.d = `M${"0 ".repeat(8000)}0`;
  reject(document([tooLong]), /string is too long|invalid string|invalid SVG/u);
});

test("data attributes are bounded, reserved names and class remain closed", () => {
  const valid = document([element("box", "div", { "data-state": "ready", "data-version-2": "v2", "data-managed": "yes" })]);
  assert.deepEqual(parsePageDocument(valid).body[0].attrs, valid.body[0].attrs);
  for (const attrs of [
    { "data-NAME": "x" }, { "data-nw-owner": "other" }, { "data-managed-embed-ref": "emb_00000000000000000000000000000000" },
    { "data-managed-embed-status": "" }, { "data-a": "x".repeat(257) }, { class: "global" },
    Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`data-k${index}`, String(index)]))
  ]) reject(document([element("box", "div", attrs)]), /unknown (?:key|field)|string is too long|invalid string|too many data/u);
});

test("standalone choices and type=button require the existing accessible-name contract", () => {
  const valid = document([
    element("choice-label", "label", { htmlFor: "choice" }, [text("表示する")]),
    element("choice", "input", { id: "choice", type: "checkbox", checked: false }),
    element("radio-label", "label", { htmlFor: "radio" }, [text("選ぶ")]),
    element("radio", "input", { id: "radio", type: "radio" }),
    element("action", "button", { type: "button" }, [text("切り替える")])
  ]);
  assert.doesNotThrow(() => parsePageDocument(valid));
  const named = structuredClone(valid); named.body[1].attrs.name = "choice"; reject(named, /must not have a name|form parent/u);
  const unlabeled = structuredClone(valid); unlabeled.body.splice(0, 1); reject(unlabeled, /accessible label/u);
  const submit = document([element("action", "button", { type: "submit" }, [text("送信")])]); reject(submit, /form parent/u);
  const searchLabel = document([element("search-label", "label", { htmlFor: "search" }, [text("検索")]), element("search", "input", { id: "search", type: "search", name: "query" })]);
  reject(searchLabel, /label target|accessible label/u);
});

test("wrapped labels accept one named choice and reject nested or empty labels", () => {
  const choice = () => element("choice", "input", { type: "checkbox" });
  const valid = document([element("label", "label", undefined, [
    choice(), element("caption", "span", undefined, [text("確認")])
  ])]);
  assert.doesNotThrow(() => parsePageDocument(valid));
  reject(document([element("label", "label", undefined, [choice()])]), /caption/u);
  reject(document([element("label", "label", undefined, [
    choice(), element("second", "input", { type: "checkbox" }), text("確認")
  ])]), /one control/u);
  reject(document([element("label", "label", undefined, [
    element("nested", "label", undefined, [text("確認")])
  ])]), /inside label/u);
});

test("duplicate, localization, component extraction and SVG GUI projection preserve opaque values", async () => {
  const source = document([element("box", "div", { "data-record": "keep" }, [table(), svg()])]);
  const duplicated = editDocument(source, { type: "duplicate", path: [0] });
  assert.equal(duplicated.body[1].attrs["data-record"], "keep");
  assert.equal(duplicated.body[1].children[1].attrs["data-chart"], "summary");
  const copiedTable = duplicated.body[1].children[0];
  const copiedPriceHeader = copiedTable.children[2].children[0].children[1];
  const copiedPriceCell = copiedTable.children[3].children[0].children[1];
  assert.notEqual(copiedPriceHeader.attrs.id, "price");
  assert.equal(copiedPriceCell.attrs.headers, copiedPriceHeader.attrs.id);

  const config = { schemaVersion: 1, siteId: "site", sourceLocale: "ja", defaultLocale: "ja", enabledLocales: ["ja", "en"], documentLocales: { ja: "ja-JP", en: "en-US" }, glossaryVersion: "g1", contextVersion: "c1" };
  const collection = await collectLocalizationUnits(config, source, "en");
  const localized = await materializeLocalizedPage(config, source, collection, createLocalizationOverlay(collection));
  assert.equal(localized.document.body[0].attrs["data-record"], "keep");
  assert.deepEqual(localized.document.body[0].children[1].attrs, source.body[0].children[1].attrs);

  const library = parseComponentLibrary({ schemaVersion: 1, siteId: "site", revision: 1, tokens: {}, components: [] });
  const extracted = createComponentFromNode(source, [0], library, { name: "データ表示", kind: "part" });
  assert.equal(extracted.library.components[0].root.attrs["data-record"], "keep");
  assert.equal(extracted.library.components[0].root.children[1].attrs["data-chart"], "summary");

  const layers = projectLayers(document([svg()]));
  assert.deepEqual(layers.map(({ id }) => id), ["mark"]);
  assert.equal(layers[0].hasChildren, false);
});
