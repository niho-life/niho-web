import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { cmsPageBindingProblems, parseCmsItemRevision, parseCmsPageBindings, parseCmsSchema, resolveCmsPageBindings } from "@niho/web/cms-v2";
import { initializeSitePresentation, parsePageDocument } from "@niho/web/core";
import { EditorPageRenderer } from "../dist/editor-renderer.js";
import { renderManagedPageBody } from "../dist/managed-page-body.js";
import { clusterCmsMapPoints, formatCmsMapArea, isInCmsMapArea, parseCmsMapArea } from "../dist/cms-map.js";
import { pageCmsBindingsSchema } from "../dist/editing-page-operations.js";
import { listFilterInsertionPresets } from "../dist/builder.js";

// CMS の一覧・詳細の地図（#969）。公開物には丸めた位置だけを出し、地図のプログラムは枠が近づいたときに読む。

const element = (id, tag, children = [], attrs) => ({ type: "element", id, tag, ...(attrs ? { attrs } : {}), children });
const text = (value) => [{ type: "text", text: value }];
const schema = parseCmsSchema({ contractVersion: 2, siteId: "demo", schemaRevision: "s1", retiredFields: [], collections: [{ id: "spots", label: "場所", addLabel: "追加",
  icon: "document", ordering: "manual", pathPrefix: null, titleField: "title", slugField: "slug", imageField: null, subtitleField: null,
  capabilities: { create: true, duplicate: true, remove: true, unpublish: true, schedule: true }, fields: [
    { fieldId: "title", key: "title", label: "名前", type: "text", required: true, placement: "main" },
    { fieldId: "slug", key: "slug", label: "URL", type: "slug", required: true, placement: "side" },
    { fieldId: "place", key: "place", label: "所在地", type: "location", precision: "approximate", placement: "side" }] }] });
const item = (itemId, title, place) => parseCmsItemRevision({ collectionId: "spots", itemId, locale: "ja", siteId: "demo", schemaRevision: "s1", revision: "r-" + itemId,
  values: { title, slug: itemId, ...(place === undefined ? {} : { place }) } }, schema);
// 公開の版の値（丸め済み）。位置を出さない項目は null。
const items = [item("north", "北の店", { lat: 35.32, lng: 139.55 }), item("south", "南の店", { lat: 35.3, lng: 139.48 }), item("hidden", "住所のない店", null)];
const page = parsePageDocument({ schemaVersion: 1, siteId: "demo", pageId: "find", locale: "ja", revision: 1, title: "探す", tokens: {}, body: [
  element("map", "div"), element("area", "button", text("この範囲で絞る"), { type: "button" }), element("status", "p", text("件数")), element("empty", "p", text("ありません。")),
  element("clear", "button", text("すべて外す"), { type: "button" }), element("min", "input", [], { type: "date", name: "min", "aria-label": "開始日" }),
  element("list", "div", [element("card", "article", [element("card-title", "h2", text("題")), element("card-link", "a", text("詳しく"), { href: "/find" })])])
] });
const listBinding = (extra = {}) => ({ templateNodeId: "card", collectionId: "spots", limit: 100, fields: [{ nodeId: "card-title", target: "text", fieldId: "title" }], ...extra });
const bindings = (list) => parseCmsPageBindings({ schemaVersion: 1, siteId: "demo", pageId: "find", locale: "ja", lists: [list] }, page);
const withArea = listBinding({ refine: { statusNodeId: "status", emptyNodeId: "empty", clearNodeId: "clear", filters: [] }, map: { frameNodeId: "map", fieldId: "place", areaButtonNodeId: "area" } });
const html = (value, source = items) => renderManagedPageBody(resolveCmsPageBindings(page, value, { schema, items: source }), { blocks: {} });

test("map bindings need an empty frame, a location field and a clear button for the area button", () => {
  const plain = bindings(listBinding({ map: { frameNodeId: "map", fieldId: "place" } }));
  assert.deepEqual(cmsPageBindingProblems(page, plain, schema), []);
  assert.throws(() => bindings(listBinding({ map: { frameNodeId: "map", fieldId: "place", areaButtonNodeId: "area" } })), /refine\.clearNodeId/u);
  assert.doesNotThrow(() => bindings(listBinding({ map: { frameNodeId: "map", fieldId: "place" }, more: true, limit: 3 })));
  assert.throws(() => bindings(listBinding({ map: { frameNodeId: "map", fieldId: "place" }, more: true, limit: 26 })), /list limit/u);
  assert.throws(() => bindings(listBinding({ map: { frameNodeId: "map", fieldId: "place", zoom: 3 } })));
  for (const [map, message] of [[{ frameNodeId: "card", fieldId: "place" }, "繰り返す要素の外"], [{ frameNodeId: "list", fieldId: "place" }, "中身の無い"],
    [{ frameNodeId: "map", fieldId: "title" }, "位置のフィールド"]]) {
    const problems = cmsPageBindingProblems(page, bindings(listBinding({ map })), schema);
    assert.ok(problems.some((problem) => problem.message.includes(message)), message);
  }
});

test("the list map marks only released locations, and a list without any location shows no frame", () => {
  const output = html(bindings(listBinding({ map: { frameNodeId: "map", fieldId: "place" } })));
  const document = new JSDOM(output).window.document;
  const cards = [...document.querySelectorAll("article")];
  assert.deepEqual(cards.map((card) => card.getAttribute("data-nw-cms-map-position")), ["35.32,139.55", "35.3,139.48", null],
    "an item without a released location stays in the list only");
  assert.equal(cards[2].hasAttribute("data-nw-cms-map-item"), false);
  const frame = document.querySelector("[data-nw-cms-map]");
  assert.equal(frame.getAttribute("data-nw-cms-map"), "card");
  assert.equal(frame.hidden, false);
  assert.match(output, /@media \(scripting: none\)/u, "without JavaScript only the list shows");

  const empty = new JSDOM(html(bindings(listBinding({ map: { frameNodeId: "map", fieldId: "place" } })), [items[2]])).window.document;
  assert.equal(empty.querySelector("[data-nw-cms-map]").hidden, true);
});

test("the editor canvas, whose scripts are off, keeps the map frame and says the map shows on the public page", () => {
  const document = resolveCmsPageBindings(page, bindings(listBinding({ map: { frameNodeId: "map", fieldId: "place" } })), { schema, items });
  const canvas = renderToString(createElement(EditorPageRenderer, { document, canvas: {} }));
  assert.doesNotMatch(canvas, /@media \(scripting: none\)/u);
  assert.match(canvas, /\[data-nw-cms-map\]::after\{content:"地図は公開ページに表示します"/u);
  assert.match(canvas, /:is\(\[data-nw-cms-map\],\[data-nw-cms-map-area\]\)\[hidden\]\{display:none!important\}/u);
  assert.doesNotMatch(renderToString(createElement(EditorPageRenderer, { document })), /地図は公開ページに表示します/u, "the public page has no editor text");
});

test("the detail map carries the released location on the frame and hides without one", () => {
  const detail = { schemaVersion: 1, siteId: "demo", pageId: "find", locale: "ja", lists: [],
    detail: { collectionId: "spots", slugFieldId: "slug", map: { frameNodeId: "map", fieldId: "place" }, fields: [] } };
  const parsed = parseCmsPageBindings(detail, page);
  const resolve = (slug) => resolveCmsPageBindings(page, parsed, { schema, items }, { detail: { slug } });
  const frame = (slug) => resolve(slug).body.find((node) => node.id === "map").attrs;
  assert.equal(frame("north")["data-nw-cms-map-position"], "35.32,139.55");
  assert.equal(frame("north")["data-nw-cms-map-label"], "北の店");
  assert.equal(frame("hidden").hidden, true);
  assert.equal(frame("hidden")["data-nw-cms-map-position"], undefined);
  // 詳細の地図も、一覧と同じく枠と位置のフィールドを確かめる。
  assert.deepEqual(cmsPageBindingProblems(page, parsed, schema), []);
  for (const [map, message] of [[{ frameNodeId: "list", fieldId: "place" }, "中身の無い"], [{ frameNodeId: "card", fieldId: "place" }, "中身の無い"],
    [{ frameNodeId: "map", fieldId: "title" }, "位置のフィールド"]]) {
    const problems = cmsPageBindingProblems(page, parseCmsPageBindings({ ...detail, detail: { ...detail.detail, map } }, page), schema);
    assert.ok(problems.some((problem) => problem.message.includes(message)), message);
  }
});

test("the area from the map filters the list, is kept in the URL and is cleared with the other conditions", () => {
  const value = bindings(withArea);
  const start = (url) => {
    const dom = new JSDOM(`<!doctype html><html lang="ja"><body>${html(value)}</body></html>`, { url });
    initializeSitePresentation(dom.window.document);
    return dom;
  };
  const shown = (dom) => [...dom.window.document.querySelectorAll("article")].filter((card) => !card.hidden).map((card) => card.querySelector("h2").textContent);
  const count = (dom) => dom.window.document.querySelector("[data-nw-cms-search-status]").textContent;
  const dom = start("https://example.test/find");
  const frame = dom.window.document.querySelector("[data-nw-cms-map]");
  assert.equal(dom.window.document.querySelector("[data-nw-cms-map-area]").hidden, true, "the button appears once the map has loaded");
  let notified = 0;
  frame.addEventListener("nw-cms-list-change", () => { notified += 1; });
  frame.dispatchEvent(new dom.window.CustomEvent("nw-cms-area", { detail: formatCmsMapArea([35.31, 139.5, 35.4, 139.6]) }));
  assert.deepEqual(shown(dom), ["北の店"], "items without a location are outside every area");
  assert.equal(count(dom), "1件");
  assert.equal(dom.window.location.search, "?bbox=35.31%2C139.5%2C35.4%2C139.6");
  assert.equal(frame.dataset.nwCmsMapView, "35.31,139.5,35.4,139.6");
  assert.equal(notified, 1);
  assert.deepEqual(shown(start(dom.window.location.href)), ["北の店"], "the URL restores the area");
  dom.window.document.querySelector("[data-nw-cms-filter-clear]").click();
  assert.deepEqual(shown(dom), ["北の店", "南の店", "住所のない店"]);
  assert.equal(dom.window.location.search, "");
  assert.equal(frame.dataset.nwCmsMapView, undefined);
});

test("the map program loads only when a frame comes near the screen", async () => {
  const value = bindings(listBinding({ map: { frameNodeId: "map", fieldId: "place" } }));
  const body = html(value).replace('data-nw-cms-map="card"', 'data-nw-cms-map="card" data-nw-cms-map-script="/_niho/map-012345abcdef.js"');
  const dom = new JSDOM(`<!doctype html><body>${body}</body>`, { url: "https://example.test/find" });
  const observed = [], loaded = [];
  let intersect;
  dom.window.IntersectionObserver = class {
    constructor(callback, options) { intersect = callback; this.options = options; }
    observe(target) { observed.push(target); }
    unobserve() {}
    disconnect() {}
  };
  let unmounted = 0;
  const cleanup = initializeSitePresentation(dom.window.document, { loadCmsMap: async (url) => {
    loaded.push(url);
    return { mountCmsMap: () => () => { unmounted += 1; } };
  } });
  assert.equal(observed.length, 1);
  assert.deepEqual(loaded, [], "nothing loads before the frame is near");
  intersect([{ isIntersecting: false, target: observed[0] }]);
  assert.deepEqual(loaded, []);
  intersect([{ isIntersecting: true, target: observed[0] }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(loaded, ["/_niho/map-012345abcdef.js"]);
  cleanup();
  assert.equal(unmounted, 1);
});

test("map areas and clusters", () => {
  assert.deepEqual(parseCmsMapArea("35,139,36,140"), [35, 139, 36, 140]);
  for (const bad of ["35,139,36", "36,139,35,140", "35,140,36,139", "a,139,36,140", "", "35,139,36,140,1"]) assert.equal(parseCmsMapArea(bad), undefined, bad);
  assert.equal(isInCmsMapArea([35.5, 139.5], [35, 139, 36, 140]), true);
  assert.equal(isInCmsMapArea([35.5, -179], [35, 170, 36, 190]), true, "an area across the date line");
  assert.equal(isInCmsMapArea([34, 139.5], [35, 139, 36, 140]), false);
  assert.deepEqual(clusterCmsMapPoints([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 200, y: 0 }, { x: 205, y: 4 }], 40), [[0, 1], [2, 3]]);
});

test("map bindings are part of the CLI contract and the insertion panel", () => {
  const schemaText = JSON.stringify(pageCmsBindingsSchema);
  assert.match(schemaText, /areaButtonNodeId/u);
  assert.deepEqual(listFilterInsertionPresets.filter(({ id }) => id.startsWith("list-map")).map(({ id }) => id), ["list-map", "list-map-area"]);
});

// 公開の描画: 地図のあるページだけに、地図のプログラムと画像の配信元を CSP で許す。
const ORIGIN = "https://sites.example";
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: 'export { renderManagedPage } from "./studio/managed-page-publication.ts"; export { parseManagedPublicPolicy, emptyManagedPublicPolicy } from "./studio/managed-embed-contract.ts";',
    resolveDir: fileURLToPath(new URL("..", import.meta.url))
  },
  bundle: true, format: "esm", platform: "node", target: "node22", write: false,
  define: { __PUBLIC_NIHO_EMBEDS_PATH__: JSON.stringify("/_niho/niho-embeds-012345abcdef.js"), __PUBLIC_PRESENTATION_PATH__: JSON.stringify("/_niho/presentation-012345abcdef.js"),
    __PUBLIC_MAP_PATH__: JSON.stringify("/_niho/map-012345abcdef.js") },
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(`${process.cwd()}/studio-map-test.mjs`);' }
});
const { renderManagedPage, parseManagedPublicPolicy, emptyManagedPublicPolicy } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString("base64")}`);

async function publish(document, policy) {
  return renderManagedPage({ document, policy, origin: ORIGIN, prefix: "/s/demo", path: "/find", alternatePath: "/find", publicPath: "/s/demo/find",
    siteName: "Demo", embeds: [], assets: [], forceNoindex: false });
}
const directive = (csp, name) => csp.split("; ").find((part) => part.startsWith(name + " ")).split(" ").slice(1);

test("publication adds the map program and tile source only to pages with a marked map", async () => {
  const projected = resolveCmsPageBindings(page, bindings(listBinding({ map: { frameNodeId: "map", fieldId: "place" } })), { schema, items });
  const withMap = await publish(projected, emptyManagedPublicPolicy());
  assert.deepEqual(directive(withMap.contentSecurityPolicy, "img-src"), ["data:", "https://cyberjapandata.gsi.go.jp/xyz/pale/"]);
  assert.ok(directive(withMap.contentSecurityPolicy, "script-src").includes(`${ORIGIN}/s/demo/_niho/map-012345abcdef.js`));
  assert.ok(withMap.html.includes('src="/s/demo/_niho/presentation-012345abcdef.js"'));
  assert.equal(withMap.html.includes('src="/s/demo/_niho/map-'), false, "the map program is not loaded with a script tag");
  const frame = new JSDOM(withMap.html).window.document.querySelector("[data-nw-cms-map]");
  assert.equal(frame.getAttribute("data-nw-cms-map-script"), "/s/demo/_niho/map-012345abcdef.js");
  assert.equal(frame.getAttribute("data-nw-cms-map-attribution"), "地理院タイル");
  assert.ok(frame.hasAttribute("data-nw-cms-map-low-attribution"));

  const custom = parseManagedPublicPolicy({ frameOrigins: [], resourceOrigins: [], map: { tileUrl: "https://tiles.example.net/a/{z}/{x}/{y}.png", attribution: "© 配信元", attributionUrl: null } }, ORIGIN);
  const own = await publish(projected, custom);
  assert.deepEqual(directive(own.contentSecurityPolicy, "img-src"), ["data:", "https://tiles.example.net/a/"]);
  assert.equal(new JSDOM(own.html).window.document.querySelector("[data-nw-cms-map]").hasAttribute("data-nw-cms-map-low-attribution"), false);

  const nothing = resolveCmsPageBindings(page, bindings(listBinding({ map: { frameNodeId: "map", fieldId: "place" } })), { schema, items: [items[2]] });
  for (const document of [page, nothing]) {
    const output = await publish(document, emptyManagedPublicPolicy());
    assert.deepEqual(directive(output.contentSecurityPolicy, "img-src"), ["'none'"]);
    assert.equal(output.contentSecurityPolicy.includes("map-012345abcdef"), false);
    assert.equal(output.html.includes("data-nw-cms-map-script"), false);
  }
});

test("public settings accept only an HTTPS tile template with an attribution", () => {
  const parse = (map) => parseManagedPublicPolicy({ frameOrigins: [], resourceOrigins: [], map }, ORIGIN);
  const tileUrl = "https://tiles.example.net/{z}/{x}/{y}.png";
  assert.deepEqual(parse({ tileUrl, attribution: " © 配信元 ", attributionUrl: "https://tiles.example.net/terms" }).map,
    { tileUrl, attribution: "© 配信元", attributionUrl: "https://tiles.example.net/terms" });
  assert.equal(parse({ tileUrl: null, attribution: null, attributionUrl: null }).map, undefined, "all null is the default provider");
  assert.equal(parse(undefined).map, undefined);
  for (const bad of [
    { tileUrl: "http://tiles.example.net/{z}/{x}/{y}", attribution: "a" }, { tileUrl: "https://tiles.example.net:8443/{z}/{x}/{y}", attribution: "a" },
    { tileUrl: "https://user@tiles.example.net/{z}/{x}/{y}", attribution: "a" }, { tileUrl: "https://tiles.example.net/{z}/{x}", attribution: "a" },
    { tileUrl: "https://tiles.example.net/{z}/{x}/{y}/{s}", attribution: "a" }, { tileUrl: "https://tiles.example.net/{z};/{x}/{y}", attribution: "a" },
    { tileUrl, attribution: "" }, { tileUrl }, { attribution: "a" }, { tileUrl, attribution: "a", attributionUrl: "javascript:alert(1)" }, { tileUrl, attribution: "a", other: 1 }
  ]) assert.equal(parse(bad), null, JSON.stringify(bad));
});
