import assert from "node:assert/strict";
import { publicNodeSelector } from "./public-selector.mjs";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { findLayer } from "./editor-layer-fixtures.mjs";
import { tagsDefinition } from "./collection-fixtures.mjs";
import { parseCmsSchema, resolveCmsPageBindings } from "@niho/web/cms-v2";
import { JSDOM } from "jsdom";
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: "https://editor.example.test" });
for (const key of ["window", "document", "HTMLElement", "HTMLInputElement", "Element", "Event", "MouseEvent"]) globalThis[key] = dom.window[key];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PageEditor } = await import("@niho/web/editor");
const { renderPageToHtml } = await import("@niho/web/server");
const { parsePageDocument } = await import("@niho/web/core");
const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));
const { UnitField } = await import("../dist/editor-fields.js");

test("cancelled or unmounted CSS inputs never apply a pending validation", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container), applied = [];
  let resolve;
  const render = () => root.render(createElement(UnitField, {
    caption: "幅", fieldKey: "width", value: 10, units: ["px"],
    apply: (value) => { applied.push(value); }, validate: () => new Promise((done) => { resolve = done; })
  }));
  await act(async () => render());
  await change(container.querySelector("input"), "20");
  await click(button("入力を取り消す", container));
  await act(async () => resolve(undefined));
  assert.deepEqual(applied, []);
  await change(container.querySelector("input"), "30");
  await act(async () => root.unmount());
  await act(async () => resolve(undefined));
  assert.deepEqual(applied, []);
  container.remove();
});

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const left = () => document.querySelector('[aria-label="サイト・ページ・レイヤー"]');
const right = () => document.querySelector('[aria-label="インスペクタ"]');
const button = (text, root = document) => [...root.querySelectorAll("button")].find((node) => node.textContent === text || node.getAttribute("aria-label") === text || node.title === text) ?? (text.includes(" · ") ? root.querySelector(`[data-node-id="${text.split(" · ").at(-1)}"] button.e-layer`) : undefined);
const field = (text, root = document) => [...root.querySelectorAll("label")].find((node) => node.querySelector("span")?.textContent === text);
const input = (text, root = document) => field(text, root)?.querySelector("input,textarea,select");
const frame = () => document.querySelector("iframe");
const canvasCss = () => frame().contentDocument.querySelector("style[data-nw-style]").textContent;
const canvasNodeValue = (id, name) => frame().contentDocument.querySelector(`[data-nw-node="${id}"]`)?.style.getPropertyValue(name) ?? "";
const canvasTokenValue = (name) => [...frame().contentDocument.querySelectorAll("[data-nw-scope]")].map((node) => node.style.getPropertyValue(`--nw-${name}`)).find(Boolean) ?? "";
async function click(target) { assert.ok(target); await act(async () => target.click()); await flush(); }
async function clickLayer(label, scope = document) { const target = await findLayer(() => button(label, scope), click, scope); assert.ok(target, label); await click(target); }
async function key(target, value) { assert.ok(target); await act(async () => target.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: value, bubbles: true }))); await flush(); }
/** 表示幅を変える。編集する段は表示幅の段（右パネル上の帯に出る）。 */
async function showWidth(value) { await change(document.querySelector('[aria-label="表示幅"]'), String(value)); }
const band = () => right().querySelector(".e-tierbar")?.textContent;
async function editorTab(name) { const target = [...document.querySelectorAll('.e-inspector-tabs [role="tab"]')].find((node) => node.textContent === name); assert.ok(target, name); if (target.getAttribute("aria-selected") !== "true") await click(target); }
async function canvasClick(selector, modifiers = {}) { const view = frame().contentWindow, target = view.document.querySelector(selector); assert.ok(target, selector); await act(async () => target.dispatchEvent(new view.MouseEvent("click", { bubbles: true, cancelable: true, ...modifiers }))); await flush(); }
async function type(target, value) {
  assert.ok(target);
  await act(async () => {
    const prototype = target.tagName === "SELECT" ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(target, value);
    target.dispatchEvent(new dom.window.Event(target.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}
async function change(target, value) {
  await type(target, value);
  if (target.tagName !== "SELECT") await act(async () => target.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true })));
  await flush();
}
/** ブラウザの再読込と同じく、エディタを開き直して保存済みの文書を読み直す。 */
let reloadEditor = async () => {};
async function setup(options = {}) {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  const calls = { saves: [] }; let stored = structuredClone(options.document ?? fixture), version = "v1";
  const adapter = {
    listSites: async () => [{ id: "demo", name: "デモサイト", domains: ["https://example.test"] }],
    listPages: async () => [{ siteId: stored.siteId, pageId: stored.pageId, locale: stored.locale, title: stored.title }],
    readDocument: async () => ({ document: structuredClone(stored), version, ...(options.presentation ? { presentation: structuredClone(options.presentation) } : {}) }),
    saveDraft: async (request) => { calls.saves.push(structuredClone(request)); stored = { ...structuredClone(request.document), revision: stored.revision + 1 }; version = `v${Number(version.slice(1)) + 1}`; return { status: "saved", version, revision: stored.revision }; },
    prepareRelease: async () => { throw new Error("not used"); }, release: async () => { throw new Error("not used"); },
    ...options.adapter
  };
  let mount = 0;
  const render = async () => {
    await act(async () => root.render(createElement(PageEditor, { key: ++mount, adapter, ...options.props }))); await flush();
    await act(async () => frame().dispatchEvent(new dom.window.Event("load")));
  };
  await render(); reloadEditor = render;
  return { calls, stored: () => stored, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}

test("飾りレイヤーを同じ外観・位置パネルで編集しても when を保って保存する", async () => {
  const source = structuredClone(fixture), link = source.body[0].children[2];
  link.style = { ...link.style, pseudo: { before: { content: "", base: { position: "absolute", left: 0, backgroundColor: "#112233" } } },
    when: [{ node: "heading", state: "hover", pseudo: "before", declarations: { left: 8, backgroundColor: "#334455" } }] };
  const app = await setup({ document: source });
  try {
    await canvasClick('[data-nw-node="link"]'); await editorTab("ボックス");
    const pseudo = [...right().querySelectorAll("button")].find((entry) => entry.textContent.includes("飾り（前）"));
    await click(pseudo);
    assert.ok(input("背景色", right())); assert.ok(input("左から", right()));
    await change(input("背景色", right()), "#abcdef"); await change(input("左から", right()), "12");
    await click(button("下書き保存"));
    const saved = app.calls.saves[0].document.body[0].children[2].style;
    assert.equal(saved.pseudo.before.base.backgroundColor, "#abcdef");
    assert.equal(saved.pseudo.before.base.left, 12);
    assert.deepEqual(saved.when, source.body[0].children[2].style.when);
  } finally { await app.cleanup(); }
});

test("不透明度の保存値、継承値とスライダーを同じパーセントで表示する", async () => {
  const source = structuredClone(fixture);
  source.body[0].style = {
    base: { ...source.body[0].style?.base, opacity: "1" },
    responsive: [{ minWidth: 768, declarations: { opacity: "0.5" } }, { minWidth: 1280, declarations: { opacity: 0 } }]
  };
  const app = await setup({ document: source });
  const textbox = () => input("不透明度", right());
  const slider = () => right().querySelector('[aria-label="不透明度のスライダー"]');
  const expectPercent = (value) => {
    assert.equal(textbox().value || textbox().placeholder, String(value));
    assert.equal(slider().value, String(value));
  };
  try {
    await canvasClick('[data-nw-node="hero"]'); await editorTab("ボックス");
    expectPercent(0);
    await showWidth(768); expectPercent(50);
    await showWidth(375); expectPercent(100);
    await change(textbox(), "1"); expectPercent(1);
    await click(button("下書き保存"));
    assert.equal(app.stored().body[0].style.base.opacity, 0.01);
    await reloadEditor();
    await canvasClick('[data-nw-node="hero"]'); await editorTab("ボックス"); await showWidth(375);
    expectPercent(1);
  } finally { await app.cleanup(); }
});

test("CMS list items appear on the canvas and selecting one edits only the shared design", async () => {
  const { siteId, pageId, locale } = fixture;
  const categories = { ...tagsDefinition(), titleField: "field-title", fields: [{ ...tagsDefinition().fields[0], fieldId: "field-title" }] };
  const schema = parseCmsSchema({ contractVersion: 2, siteId, schemaRevision: "schema-1", retiredFields: [],
    collections: [categories, { ...categories, id: "events", label: "イベント" }] });
  const titles = Array.from({ length: 8 }, (_, index) => `人物 ${index + 1}`);
  const items = titles.map((title, index) => ({ siteId, locale, schemaRevision: schema.schemaRevision, collectionId: "tags",
    itemId: `person-${index + 1}`, revision: `revision-${index + 1}`, values: { "field-title": title } })).reverse();
  const cmsBindings = { schemaVersion: 1, siteId, pageId, locale, lists: [{ templateNodeId: "hero", collectionId: "tags", limit: 8,
    order: { fieldId: "field-title", direction: "asc" }, fields: [{ nodeId: "heading", fieldId: "field-title", target: "text" }] }] };
  const app = await setup({ adapter: {
    readDocument: async () => ({ document: structuredClone(fixture), version: "v1", cmsBindings }),
    cmsBindings: {
      read: async () => ({ schema, items: [] }),
      readListCanvas: async () => (document, bindings) => {
        const origins = new Map();
        const projected = resolveCmsPageBindings(document, bindings, { schema, items }, {
          onRepeatedNode: (rendered, template) => origins.set(rendered, template)
        });
        return { document: projected, origins };
      }
    }
  } });
  try {
    const headings = () => [...frame().contentDocument.querySelectorAll("h1")];
    await until(() => headings().length === 8);
    assert.deepEqual(headings().map((heading) => heading.textContent), titles);
    const selected = headings()[1].dataset.nwNode;
    await canvasClick(`[data-nw-node="${selected}"]`);
    await editorTab("データ");
    assert.equal(input("コレクション", right()).value, "tags");
    await key(frame().contentDocument.body, "Enter");
    assert.equal(input("コレクション", right()), undefined);
    await editorTab("ボックス");
    await change(input("幅", right()), "120");
    assert.ok(headings().every((heading) => canvasNodeValue(heading.dataset.nwNode, `--nw-Node-${heading.dataset.nwNode}-base-width`) === "120px"));
    const card = headings()[1].parentElement.dataset.nwNode;
    const view = frame().contentWindow;
    await act(async () => view.document.body.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    assert.ok([...view.document.querySelectorAll("style")].some((style) => style.textContent.includes(`[data-nw-node="${card}"]{outline:`)));
    assert.equal(input("コレクション", right()).value, "tags");
    await click(button("下書き保存"));
    const saved = app.calls.saves[0].document;
    assert.equal(saved.body.length, 1);
    assert.equal(saved.body[0].children[0].id, "heading");
    assert.equal(saved.body[0].children[0].children[0].text, fixture.body[0].children[0].children[0].text);
    assert.equal(saved.body[0].children[0].style.base.width, 120);

    const heading = headings()[1], lead = heading.nextElementSibling;
    await canvasClick(`[data-nw-node="${heading.dataset.nwNode}"]`, { metaKey: true });
    assert.equal(heading.draggable, true);
    lead.getBoundingClientRect = () => ({ top: 0, bottom: 30, height: 30, left: 0, width: 100 });
    const dataTransfer = { setData() {} };
    for (const [target, type] of [[heading, "dragstart"], [lead, "drop"]]) {
      const event = new view.MouseEvent(type, { bubbles: true, cancelable: true, clientY: 25 });
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      await act(async () => target.dispatchEvent(event));
    }
    assert.ok(headings().every((node) => node.previousElementSibling?.tagName === "P"));
    await click(button("下書き保存"));
    assert.deepEqual(app.calls.saves[1].document.body[0].children.map(({ id }) => id), ["lead", "heading", "link"]);
    await click(button("接続", left()));
    await click(button("イベント", left()));
    await editorTab("データ");
    assert.equal(input("コレクション", right()).value, "events");
    assert.ok(frame().contentDocument.querySelector('article[data-nw-node^="cms-template-"]'), "the new list stays editable before its data is available");
    assert.equal(headings().length, 8, "the existing list still shows its CMS items");
    assert.doesNotMatch(right().textContent, /表示するCMS項目はありません/u);
  } finally { await app.cleanup(); }
});

test("CMS list loading, retry and an empty list are distinct from a single-item preview", async () => {
  const { siteId, pageId, locale } = fixture;
  const schema = parseCmsSchema({ contractVersion: 2, siteId, schemaRevision: "schema-1", retiredFields: [],
    collections: [{ ...tagsDefinition(), titleField: "field-title", fields: [{ ...tagsDefinition().fields[0], fieldId: "field-title" }] }] });
  const cmsBindings = { schemaVersion: 1, siteId, pageId, locale, lists: [{ templateNodeId: "hero", collectionId: "tags", limit: 6, fields: [] }] };
  let fail, requests = 0;
  const first = new Promise((_resolve, reject) => { fail = reject; });
  const app = await setup({ adapter: {
    readDocument: async () => ({ document: structuredClone(fixture), version: "v1", cmsBindings }),
    cmsBindings: {
      read: async () => ({ schema, items: [{ collectionId: "tags", itemId: "one", revision: "rev-one", label: "見本" }] }),
      readListCanvas: async () => ++requests === 1 ? first : (document, bindings) => ({
        document: resolveCmsPageBindings(document, bindings, { schema, items: [] }), origins: new Map(), itemCount: 0
      })
    }
  } });
  try {
    await click(button("レイヤー", left()));
    await clickLayer("セクション · hero", left());
    await editorTab("データ");
    assert.match(right().textContent, /CMS一覧を読み込んでいます/u);
    await act(async () => fail(new Error("fixture unavailable")));
    assert.match(right().querySelector('[role="alert"]').textContent, /CMS一覧を読み込めませんでした/u);
    await click(button("再試行", right()));
    assert.equal(requests, 2);
    assert.match(right().textContent, /表示するCMS項目はありません/u);
    assert.equal(right().querySelector('[role="alert"]'), null);
    assert.equal(frame().contentDocument.querySelector('[data-nw-node="hero"]'), null);
    assert.equal(input("プレビューする CMS 項目", right()), undefined);
  } finally { await app.cleanup(); }
});

test("a shared color is created, applied to two elements, recolored live and saved as token references", async () => {
  const app = await setup();
  try {
    await click(button("スタイル", left()));
    await click(button("カラーを追加", left()));
    assert.ok(left().textContent.includes("カラー 1"));
    await canvasClick("h1"); await click(button("選択中の要素の文字色に適用", left()));
    await canvasClick("p"); await click(button("選択中の要素の文字色に適用", left()));
    assert.ok(left().textContent.includes("2 か所に反映されます"));
    assert.deepEqual([...left().querySelectorAll(".e-usage button")].map((node) => node.textContent), ["海のそばで過ごす", "同じ文書を複数の公開サイトで描画できます。"]);
    const stableCss = canvasCss();
    await type(input("色", left()), "#00aa00");
    assert.equal(canvasCss(), stableCss, "editing a color keeps the canvas stylesheet unchanged");
    assert.equal(canvasTokenValue("color-1"), "#00aa00", "typing updates the scope variable before it is committed");
    assert.equal(button("下書き保存").disabled, true);
    await act(async () => input("色", left()).dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }))); await flush();
    const css = canvasCss();
    assert.equal(canvasTokenValue("color-1"), "#00aa00");
    for (const id of ["heading", "lead"]) {
      assert.ok(css.includes(`[data-nw-node="${id}"]{color:var(--nw-Node-${id}-base-color);}`), id);
      assert.equal(canvasNodeValue(id, `--nw-Node-${id}-base-color`), "var(--nw-color-1)", id);
    }
    await click(button("下書き保存"));
    const saved = app.calls.saves[0].document;
    assert.deepEqual(saved.tokens["color-1"], { type: "color", value: "#00aa00", label: "カラー 1" });
    assert.deepEqual(saved.body[0].children[0].style.base.color, { token: "color-1" });
    assert.deepEqual(saved.body[0].children[1].style.base.color, { token: "color-1" });
    // 使用中のカラーの削除は、今の見た目の値へ切り離してから消す。
    await click(button("このカラーを削除", left()));
    assert.ok(left().textContent.includes("使用中の 2 か所は今の見た目のまま個別の指定に変わります。"));
    await click(button("削除する", left())); await click(button("下書き保存"));
    const detached = app.calls.saves[1].document;
    assert.equal(detached.tokens["color-1"], undefined); assert.equal(detached.body[0].children[0].style.base.color, "#00aa00");
  } finally { await app.cleanup(); }
});

test("native shared context renders outside the editable scope, preserves a 5px empty box and is excluded from page save", async () => {
  const shared = (pageId, id, text) => ({ schemaVersion: 1, siteId: "demo", pageId, locale: "ja-JP", revision: 1, title: pageId, tokens: {}, body: [{ type: "element", id, tag: pageId === "header" ? "header" : "footer", children: [{ type: "text", text }] }] });
  const header = shared("header", "shared_head", "SHARED_HEADER_MUST_NOT_SAVE");
  header.body.push({ type: "element", id: "shared_menu_trigger_node", tag: "a", attrs: { id: "shared-menu-trigger", href: "#shared-menu" }, children: [{ type: "text", text: "MENU" }] });
  const menu = shared("shared-menu", "shared_menu", "SHARED_MENU_DRAFT_MUST_NOT_SAVE");
  menu.body[0].tag = "nav";
  menu.body[0].children.push({ type: "element", id: "shared_menu_link", tag: "a", attrs: { href: "/other" }, children: [{ type: "text", text: "OTHER" }] });
  menu.body[0].children.push({ type: "element", id: "shared_menu_anchor", tag: "a", attrs: { href: "#about" }, children: [{ type: "text", text: "ABOUT" }] });
  menu.body[0].children.push({ type: "element", id: "shared_menu_close_node", tag: "a", attrs: { id: "shared-menu-close", href: "#shared-menu" }, children: [{ type: "text", text: "CLOSE" }] });
  const presentation = { schemaVersion: 1, siteId: "demo", locale: "ja-JP", version: "presentation-v1", reset: "neutral-v1", tokens: {}, fonts: [], shared: { header, footer: shared("footer", "shared_foot", "SHARED_FOOTER_MUST_NOT_SAVE") }, overlays: [{ id: "shared-menu", label: "共有メニュー", document: menu, triggerIds: ["shared-menu-trigger"], closeIds: ["shared-menu-close"] }] };
  const source = structuredClone(fixture);
  source.body[0].attrs = { id: "about" };
  source.body[0].children[0].style = { base: { borderTopStyle: "solid", borderTopColor: "#334455", overflowWrap: "anywhere", wordBreak: "break-word" } };
  source.body[0].style.base.alignContent = "space-between";
  source.body[0].children.push({ type: "element", id: "bullet", tag: "div", style: { base: { width: "5px", height: "5px", backgroundColor: "#123456" } }, children: [] });
  const app = await setup({ document: source, presentation });
  try {
    const frameDocument = frame().contentDocument;
    assert.ok(frameDocument.body.textContent.includes("SHARED_HEADER_MUST_NOT_SAVE"));
    assert.ok(frameDocument.body.textContent.includes("SHARED_FOOTER_MUST_NOT_SAVE"));
    assert.ok(frameDocument.body.textContent.includes("SHARED_MENU_DRAFT_MUST_NOT_SAVE"));
    assert.equal(frameDocument.querySelector("[data-nw-overlay]").hidden, true);
    const css = [...frameDocument.querySelectorAll("style")].map((node) => node.textContent).join("\n");
    assert.match(css, /\[data-nw-node="bullet"\]\{background-color:var\(--nw-Node-bullet-base-backgroundColor\);height:var\(--nw-Node-bullet-base-height\);width:var\(--nw-Node-bullet-base-width\);\}/);
    assert.equal(canvasNodeValue("bullet", "--nw-Node-bullet-base-backgroundColor"), "#123456");
    assert.equal(canvasNodeValue("bullet", "--nw-Node-bullet-base-width"), "5px");
    assert.equal(css.includes("min-height:48px"), false);
    await click(button("プレビュー"));
    await canvasClick("[data-nw-overlay-open]");
    assert.equal(frameDocument.querySelector("[data-nw-overlay]").hidden, false);
    const ordinaryLink = frameDocument.querySelector('[data-nw-node="shared_menu_link"]');
    const blocked = new (frame().contentWindow.MouseEvent)("click", { bubbles: true, cancelable: true });
    ordinaryLink.dispatchEvent(blocked); assert.equal(blocked.defaultPrevented, true, "preview keeps ordinary navigation blocked");
    await canvasClick("[data-nw-overlay-open]");
    assert.equal(frameDocument.querySelector("[data-nw-overlay]").hidden, false);
    let scrolled = 0; frameDocument.getElementById("about").scrollIntoView = () => { scrolled++; };
    const anchor = frameDocument.querySelector('[data-nw-node="shared_menu_anchor"]'), anchorClick = new (frame().contentWindow.MouseEvent)("click", { bubbles: true, cancelable: true });
    anchor.dispatchEvent(anchorClick); await flush();
    assert.equal(anchorClick.defaultPrevented, true); assert.equal(scrolled, 1); assert.equal(frameDocument.querySelector("[data-nw-overlay]").hidden, true, "menu closes before scrolling to the same-page target");
    await canvasClick("[data-nw-overlay-open]");
    await canvasClick("[data-nw-overlay-close=shared-menu]:not([data-nw-overlay-backdrop])");
    assert.equal(frameDocument.querySelector("[data-nw-overlay]").hidden, true);
    await click(button("編集に戻る"));
    await canvasClick("h1"); await editorTab("ボックス");
    assert.ok(right().textContent.includes("辺ごとの種類・色"));
    assert.ok(right().textContent.includes("長い文字の折り返し"));
    await change(input("幅", right()), "99%");
    await click(button("下書き保存"));
    assert.equal(app.calls.saves[0].presentationVersion, "presentation-v1");
    assert.equal(JSON.stringify(app.calls.saves[0].document).includes("SHARED_HEADER_MUST_NOT_SAVE"), false);
    assert.equal(JSON.stringify(app.calls.saves[0].document).includes("SHARED_FOOTER_MUST_NOT_SAVE"), false);
    assert.equal(JSON.stringify(app.calls.saves[0].document).includes("SHARED_MENU_DRAFT_MUST_NOT_SAVE"), false);
    assert.deepEqual(app.calls.saves[0].document.body[0].children[0].style.base, { borderTopStyle: "solid", borderTopColor: "#334455", overflowWrap: "anywhere", wordBreak: "break-word", width: "99%" });
    assert.deepEqual(app.calls.saves[0].document.body[0].children.at(-1).style.base, { width: "5px", height: "5px", backgroundColor: "#123456" });
  } finally { await app.cleanup(); }
});

test("native preview allows details toggling while host views remain read-only and absent from saved drafts", async () => {
  const blocks = { PreviewBlock: { props: { variant: { type: "enum", values: ["exact"], required: true } }, component: () => null } };
  const shared = (pageId, tag) => ({ schemaVersion: 1, siteId: "demo", pageId, locale: "ja-JP", revision: 1, title: pageId, tokens: {}, body: [{ type: "element", id: `${pageId}_root`, tag, children: [] }] });
  const source = { schemaVersion: 1, siteId: "demo", pageId: "details-page", locale: "ja-JP", revision: 1, title: "Details", tokens: {}, body: [
    { type: "element", id: "faq", tag: "details", children: [
      { type: "element", id: "faq_summary", tag: "summary", children: [{ type: "text", text: "FAQ question" }] },
      { type: "element", id: "faq_answer", tag: "p", children: [{ type: "text", text: "FAQ answer" }] },
    ] },
    { type: "component", id: "preview_block", block: "PreviewBlock", props: { variant: "exact" } },
  ] };
  const presentation = { schemaVersion: 1, siteId: "demo", locale: "ja-JP", version: "details-host-v1", reset: "neutral-v1", tokens: {}, fonts: [],
    shared: { header: shared("header", "header"), footer: shared("footer", "footer") }, hostViews: [{ id: "preview-exact", block: "PreviewBlock", props: { variant: "exact" },
      document: { schemaVersion: 1, siteId: "demo", pageId: "preview-exact-view", locale: "ja-JP", revision: 1, title: "View", tokens: {}, body: [{ type: "element", id: "view_copy", tag: "p", children: [{ type: "text", text: "HOST_VIEW_MUST_NOT_SAVE" }] }, { type: "element", id: "view_frame", tag: "div", children: [] }] },
      externalFrames: [{ nodeId: "view_frame", src: "https://embed.example.test/read-only", title: "Read only" }] }] };
  const app = await setup({ document: source, presentation, props: { blocks } });
  try {
    const frameDocument = frame().contentDocument;
    assert.equal(frame().getAttribute("sandbox"), "allow-same-origin allow-scripts");
    assert.equal(frameDocument.querySelector('iframe[data-nw-node="view_frame"]').getAttribute("sandbox"), "allow-scripts");
    assert.ok(frameDocument.body.textContent.includes("HOST_VIEW_MUST_NOT_SAVE"));
    await canvasClick('[data-nw-node="view_copy"]'); await editorTab("ボックス"); await change(input("幅", right()), "80%");
    assert.equal(frameDocument.querySelector("details").open, false);
    await click(button("プレビュー"));
    await canvasClick("summary");
    assert.equal(frameDocument.querySelector("details").open, true, "preview capture must not suppress native details behavior");
    await click(button("編集に戻る"));
    await canvasClick('[data-nw-node="faq"]'); await editorTab("ボックス"); await change(input("幅", right()), "90%");
    await click(button("下書き保存"));
    assert.equal(app.calls.saves[0].presentationVersion, "details-host-v1");
    assert.equal(JSON.stringify(app.calls.saves[0].document).includes("HOST_VIEW_MUST_NOT_SAVE"), false);
    assert.equal(app.calls.saves[0].document.body[1].style.base.width, "80%", "host descendant selection edits the containing body component");
    assert.equal(app.calls.saves[0].document.body[0].attrs?.open, undefined, "preview-only disclosure state is not persisted");
  } finally { await app.cleanup(); }
});

test("editing the canonical overlay shows and saves only its own selectable nodes", async () => {
  const shared = (pageId, id, tag, text) => ({ schemaVersion: 1, siteId: "demo", pageId, locale: "ja-JP", revision: 1, title: pageId, tokens: {}, body: [{ type: "element", id, tag, children: [{ type: "text", text }] }] });
  const document = shared("shared-menu", "menu_editable", "nav", "EDITABLE_MENU_ONLY");
  const presentation = { schemaVersion: 1, siteId: "demo", locale: "ja-JP", version: "presentation-menu-v1", reset: "neutral-v1", tokens: {}, fonts: [],
    shared: { header: shared("header", "shared_head", "header", "HEADER_NOT_SAVED"), footer: shared("footer", "shared_foot", "footer", "FOOTER_NOT_SAVED") },
    overlays: [{ id: "site-menu", label: "メニュー", document: shared("shared-menu", "published_menu", "nav", "PUBLISHED_MENU_NOT_SHOWN"), triggerIds: ["open-menu"], closeIds: ["close-menu"] }] };
  const app = await setup({ document, presentation });
  try {
    const frameDocument = frame().contentDocument;
    assert.equal(frameDocument.querySelector("[data-nw-overlay]").hidden, false);
    assert.ok(frameDocument.body.textContent.includes("EDITABLE_MENU_ONLY"));
    assert.equal(frameDocument.body.textContent.includes("PUBLISHED_MENU_NOT_SHOWN"), false);
    await canvasClick('[data-nw-node="menu_editable"]'); await editorTab("ボックス"); await change(input("幅", right()), "88%");
    await click(button("下書き保存"));
    assert.equal(app.calls.saves[0].document.pageId, "shared-menu");
    assert.equal(app.calls.saves[0].document.body[0].style.base.width, "88%");
    assert.equal(JSON.stringify(app.calls.saves[0].document).includes("HEADER_NOT_SAVED"), false);
  } finally { await app.cleanup(); }
});

test("a menu span with a line break edits only its own document, preserves its link and reloads", async () => {
  const shared = (pageId, body) => ({ schemaVersion: 1, siteId: "demo", pageId, locale: "ja-JP", revision: 1, title: pageId, tokens: {}, body });
  const label = { type: "element", id: "menu_label", tag: "span", style: { base: { color: "#123456" } }, children: [{ type: "text", text: "Menu label" }, { type: "element", id: "menu_break", tag: "br", children: [] }] };
  const document = shared("shared-menu", [{ type: "element", id: "menu_link", tag: "a", attrs: { href: "/#about" }, children: [label] }]);
  const header = shared("header", [{ ...structuredClone(label), children: [{ type: "text", text: "HEADER_STAYS_UNCHANGED" }] }]);
  const presentation = { schemaVersion: 1, siteId: "demo", locale: "ja-JP", version: "menu-span-v1", reset: "neutral-v1", tokens: {}, fonts: [], shared: { header, footer: shared("footer", []) },
    overlays: [{ id: "site-menu", label: "メニュー", document, triggerIds: ["open-menu"], closeIds: ["close-menu"] }] };
  const app = await setup({ document, presentation });
  try {
    const frameDocument = frame().contentDocument, view = frame().contentWindow;
    const outside = frameDocument.querySelector('[data-nw-presentation-header] [data-nw-node="menu_label"]');
    await act(async () => outside.dispatchEvent(new view.MouseEvent("dblclick", { bubbles: true, cancelable: true }))); await flush();
    assert.notEqual(outside.contentEditable, "true", "shared text with the same node ID must not become editable");
    const own = frameDocument.querySelector('[data-nw-overlay-editing] [data-nw-node="menu_label"]');
    await act(async () => own.dispatchEvent(new view.MouseEvent("dblclick", { bubbles: true, cancelable: true }))); await flush();
    assert.equal(own.contentEditable, "true");
    own.firstChild.textContent = "Edited menu label";
    await act(async () => own.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true }))); await flush();
    await click(button("下書き保存"));
    const saved = app.calls.saves[0].document, link = saved.body[0], savedLabel = link.children[0];
    assert.equal(saved.pageId, "shared-menu"); assert.equal(link.attrs.href, "/#about");
    assert.equal(savedLabel.children[0].text, "Edited menu label"); assert.equal(savedLabel.children[1].id, "menu_break");
    assert.deepEqual(savedLabel.style, label.style);
    assert.equal(JSON.stringify(saved).includes("HEADER_STAYS_UNCHANGED"), false);
    await reloadEditor();
    assert.ok(frame().contentDocument.querySelector('[data-nw-overlay-editing]').textContent.includes("Edited menu label"));
  } finally { await app.cleanup(); }
});

test("the edited tier follows the shown width; a tablet override is marked, reset to the wider value and published", async () => {
  const app = await setup();
  try {
    await clickLayer("section · hero"); await editorTab("ボックス");
    assert.equal(band(), "PC 1280px〜 を編集中");
    // PC で変えた値は、別の値を持たない狭い段にも効く。
    await change(input("幅", right()), "80%");
    await showWidth(375); assert.equal(band(), "基本 〜767px を編集中"); assert.equal(input("幅", right()).value, "80");
    await showWidth(768); assert.equal(band(), "タブレット 768〜1279px を編集中");
    assert.equal(document.querySelector(".e-editing-width").textContent, "編集対象 タブレット 768〜1279px");
    const details = right().querySelector(".e-tier-details");
    await click(details.querySelector("summary"));
    assert.equal(details.open, true);
    assert.equal(field("幅", right()).querySelector(".e-hint").textContent, "PC 1280px〜と同じ指定");
    const direction = () => right().querySelector('[role="group"][aria-label="方向"]');
    assert.ok(!direction().closest(".e-row").classList.contains("e-own"));
    // タブレットで変えると、タブレットと同じ値だったスマホも変わる。PC には前の値を書いて保つ。
    await click(direction().querySelector('[aria-label="横"]'));
    const row = direction().closest(".e-row");
    assert.ok(row.classList.contains("e-own"), "PC と違う値はこの段の上書き"); assert.ok(row.textContent.includes("保存前"));
    assert.equal(row.querySelector(".e-hint").textContent, "PC 1280px〜とは異なる指定");
    const filter = button("この幅で上書きした欄のみ", right());
    await click(filter);
    assert.equal(filter.getAttribute("aria-pressed"), "true");
    assert.ok(row.closest(".e-inspector").hasAttribute("data-overrides-only"));
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-base-flexDirection"), "row");
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-responsive-1280-flexDirection"), "column");
    // ⟲ で PC と同じ値に戻すと、元の指定に戻る。
    await click(button("方向を広い幅と同じ値に戻す", right()));
    assert.ok(!canvasCss().includes("--nw-Node-hero-responsive-1280-flexDirection")); assert.ok(!direction().closest(".e-row").classList.contains("e-own"));
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-base-flexDirection"), "column");
    await click(direction().querySelector('[aria-label="横"]'));
    // 選択を変えても、表示幅の段のまま。
    await clickLayer("h1 · heading"); assert.equal(band(), "タブレット 768〜1279px を編集中");
    await click(button("下書き保存"));
    const saved = app.calls.saves[0].document.body[0].style;
    assert.equal(saved.base.width, "80%"); assert.equal(saved.base.flexDirection, "row");
    assert.deepEqual(saved.responsive, [{ minWidth: 768, declarations: { maxWidth: "64rem", margin: "0 auto" } }, { minWidth: 1280, declarations: { flexDirection: "column" } }]);
    await reloadEditor();
    const html = renderPageToHtml(app.stored()), published = html.match(/<style data-nw-style="[^"]+">([^]*?)<\/style>/)[1];
    assert.ok(published.includes("@media (min-width:1280px)") && published.includes("flex-direction:column;") && published.includes("flex-direction:row;"));
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-responsive-1280-flexDirection"), "column");
    assert.notEqual(canvasCss(), published, "the editor keeps dynamic values on canvas nodes while public CSS stays static");
  } finally { await app.cleanup(); }
});

test("the width override filter includes background position when it is the only change", async () => {
  const doc = structuredClone(fixture);
  doc.body[0].style.base.backgroundPosition = "top";
  doc.body[0].style.responsive.push({ minWidth: 1280, declarations: { backgroundPosition: "center" } });
  const { createMemoryAssetLibrary } = await import("../examples/memory-asset-library.mjs");
  const app = await setup({ document: doc, props: { assets: createMemoryAssetLibrary({ siteId: "demo", seed: [] }) } });
  try {
    await clickLayer("section · hero");
    await editorTab("ボックス");
    await showWidth(768);
    await click(right().querySelector(".e-tier-details summary"));
    await click(button("この幅で上書きした欄のみ", right()));
    assert.ok(input("背景の位置", right()).closest(".e-own"));
    assert.ok(!input("背景のサイズ", right()).closest(".e-own"));
  } finally { await app.cleanup(); }
});

test("editing at PC with no narrower override writes all widths without a notice", async () => {
  const app = await setup();
  try {
    await clickLayer("section · hero"); await editorTab("ボックス");
    await change(document.querySelector('[aria-label="表示幅"]'), "1440");
    await change(input("幅", right()), "80%");
    assert.equal(document.querySelector(".e-notice"), null);
  } finally { await app.cleanup(); }
});

test("the tier band and explicit alignment controls keep viewport, axis, undo and position behavior", async () => {
  const source = structuredClone(fixture);
  Object.assign(source.body[0].style.base, { flexDirection: "row-reverse", justifyContent: "flex-start", alignItems: "flex-end", position: "static", zIndex: 2, overflow: "hidden" });
  const app = await setup({ document: source });
  try {
    await clickLayer("section · hero"); await editorTab("ボックス");
    // 段を選ぶ箱は無く、表示幅の段を細い帯で示す。
    assert.equal(right().querySelector(".e-tier-details"), null); assert.equal(right().querySelector('[aria-label="編集する幅"]'), null);
    assert.equal(band(), "PC 1280px〜 を編集中");
    await showWidth(768); assert.equal(band(), "タブレット 768〜1279px を編集中");

    const placement = right().querySelector('[role="group"][aria-label="9点配置"]');
    assert.ok(!placement.closest(".e-row").classList.contains("e-own"), "PC と同じ値は上書きではない");
    assert.equal(right().querySelector('[aria-label="横方向を右に揃える"]').getAttribute("aria-pressed"), "true", "row-reverse is converted to the visual horizontal axis");
    assert.equal(right().querySelector('[aria-label="縦方向を下に揃える"]').getAttribute("aria-pressed"), "true");
    await click(right().querySelector('[aria-label="横方向を左に揃える"]'));
    // タブレットとスマホに書き、PC に前の値を残す。
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-base-justifyContent"), "flex-end");
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-responsive-1280-justifyContent"), "flex-start");
    await click(button("元に戻す"));
    assert.equal(right().querySelector('[aria-label="横方向を右に揃える"]').getAttribute("aria-pressed"), "true", "axis edits remain one undo step");

    const direction = right().querySelector('[role="group"][aria-label="方向"]');
    await click(direction.querySelector('[aria-label="縦（逆順）"]'));
    assert.equal(right().querySelector('[aria-label="横方向を右に揃える"]').getAttribute("aria-pressed"), "true", "column-reverse maps alignItems to the horizontal selector");
    assert.equal(right().querySelector('[aria-label="縦方向を下に揃える"]').getAttribute("aria-pressed"), "true", "column-reverse flips justifyContent on the vertical selector");
    const horizontalRight = right().querySelector('[aria-label="横方向を右に揃える"]');
    horizontalRight.focus(); await key(horizontalRight, "ArrowLeft");
    assert.equal(document.activeElement.getAttribute("aria-label"), "横方向を中央に揃える");
    const verticalBottom = right().querySelector('[aria-label="縦方向を下に揃える"]');
    verticalBottom.focus(); await key(verticalBottom, "ArrowUp");
    assert.equal(document.activeElement.getAttribute("aria-label"), "縦方向を中央に揃える");
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-base-alignItems"), "center");
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-base-justifyContent"), "center");
    await click(button("均等に配置", right()));
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-base-justifyContent"), "space-between");

    assert.deepEqual([...right().querySelectorAll(".e-sec>h3")].map((node) => node.textContent), ["レイアウト", "外観", "位置"], "値の無いアニメーションの欄で「その他の指定」を出さない");
    for (const caption of ["マージン", "パディング", "ギャップ", "配置の基準", "重ね順", "はみ出し"]) assert.ok(field(caption, right()), caption);
    assert.ok(right().querySelector('[role="group"][aria-label="方向"]'));
    assert.equal(input("上から", right()), undefined, "offsets stay conditional while position is static");
    await change(input("配置の基準", right()), "absolute"); assert.ok(input("上から", right()));
    await click(button("下書き保存"));
    const style = app.calls.saves[0].document.body[0].style, pc = style.responsive.find((entry) => entry.minWidth === 1280).declarations;
    assert.deepEqual({ direction: style.base.flexDirection, horizontal: style.base.alignItems, vertical: style.base.justifyContent, position: style.base.position },
      { direction: "column-reverse", horizontal: "center", vertical: "space-between", position: "absolute" });
    assert.deepEqual({ direction: pc.flexDirection, horizontal: pc.alignItems, vertical: pc.justifyContent, position: pc.position },
      { direction: "row-reverse", horizontal: "flex-end", vertical: "flex-start", position: "static" }, "PC は前の見た目のまま");
  } finally { await app.cleanup(); }
});

test("the inspector aligns a child in its parent on the current width and can select the parent", async () => {
  const source = structuredClone(fixture);
  Object.assign(source.body[0].style.base, { display: "flex", flexDirection: "row", alignItems: "flex-start" });
  const app = await setup({ document: source });
  try {
    await clickLayer("h1 · heading"); await editorTab("ボックス");
    const align = () => input("親の中での縦揃え", right());
    assert.ok(align());
    await change(align(), "center");
    assert.equal(canvasNodeValue("heading", "--nw-Node-heading-base-alignSelf"), "center");
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-base-alignItems"), "flex-start");
    await click(button("元に戻す"));
    assert.equal(align().value, "");
    const view = frame().contentWindow;
    await act(async () => view.document.body.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true })));
    await flush();
    assert.equal(right().querySelector(".e-inspector-context strong").textContent, "セクション");
    assert.ok([...right().querySelectorAll(".e-row")].some((row) => row.textContent.includes("中身の配置")));
    assert.equal(align(), undefined);
  } finally { await app.cleanup(); }
});

test("child alignment follows the parent that lays out a display-contents list", async () => {
  const source = structuredClone(fixture);
  const hero = source.body[0];
  hero.style.base.flexDirection = "row";
  const style = { base: { display: "contents" } };
  hero.children = [{ type: "element", id: "list", tag: "ul", style, children: [
    { type: "element", id: "entry", tag: "li", style, children: hero.children }
  ] }];
  const app = await setup({ document: source });
  try {
    await canvasClick("h1");
    await editorTab("ボックス");
    await change(input("親の中での縦揃え", right()), "center");
    assert.equal(canvasNodeValue("heading", "--nw-Node-heading-base-alignSelf"), "center");
    assert.equal(canvasNodeValue("entry", "--nw-Node-entry-base-alignSelf"), "");
  } finally { await app.cleanup(); }
});

test("flex width and dvh height round-trip through the inspector, undo, and published CSS", async () => {
  const source = structuredClone(fixture);
  source.body[0].style.base.flexDirection = "row";
  source.body[0].children[0].style = { base: { width: 240 } };
  const app = await setup({ document: source });
  try {
    await clickLayer("h1 · heading"); await editorTab("ボックス");
    const widthUnit = () => field("幅", right()).querySelector("select");
    await change(widthUnit(), "u:flex");
    assert.equal(input("幅", right()).value, "1", "fixed width becomes a 1 flex ratio");
    assert.match(canvasCss(), /flex-basis:var\(--nw-Node-heading-base-flexBasis\);flex-grow:var\(--nw-Node-heading-base-flexGrow\);width:var\(--nw-Node-heading-base-width\);/);
    assert.equal(canvasNodeValue("heading", "--nw-Node-heading-base-flexBasis"), "0px");
    assert.equal(canvasNodeValue("heading", "--nw-Node-heading-base-flexGrow"), "1");
    assert.equal(canvasNodeValue("heading", "--nw-Node-heading-base-width"), "auto");
    await change(input("幅", right()), "2");
    await click(button("元に戻す"));
    assert.equal(input("幅", right()).value, "1", "the ratio change is one undo step");
    await click(button("やり直す"));
    assert.equal(input("幅", right()).value, "2");
    await change(input("幅", right()), "0");
    assert.ok(right().textContent.includes("flex の比率は 0 より大きく"));
    assert.equal(button("下書き保存").disabled, true);
    await change(input("幅", right()), "2");
    await change(input("高さ", right()), "100dvh");
    await click(button("下書き保存"));
    const saved = app.calls.saves[0].document.body[0].children[0].style.base;
    assert.deepEqual({ width: saved.width, flexGrow: saved.flexGrow, flexBasis: saved.flexBasis, height: saved.height },
      { width: "auto", flexGrow: 2, flexBasis: "0px", height: "100dvh" });
    await reloadEditor();
    await clickLayer("h1 · heading"); await editorTab("ボックス");
    assert.equal(widthUnit().value, "u:flex");
    assert.equal(field("高さ", right()).querySelector("select").value, "u:dvh");
    const published = renderPageToHtml(app.stored());
    assert.match(published, /flex-basis:0px;flex-grow:2;height:100dvh;width:auto;/);
  } finally { await app.cleanup(); }
});

test("at the tablet width a flex ratio switches to a fixed width for tablet and phone while PC keeps the ratio", async () => {
  const source = structuredClone(fixture);
  source.body[0].style.base.flexDirection = "row";
  source.body[0].children[0].style = { base: { width: "auto", flexGrow: 2, flexBasis: "0px" } };
  const app = await setup({ document: source });
  try {
    await clickLayer("h1 · heading"); await editorTab("ボックス"); await showWidth(768);
    assert.equal(field("幅", right()).querySelector("select").value, "u:flex");
    await change(field("幅", right()).querySelector("select"), "u:px");
    await click(button("下書き保存"));
    const node = app.calls.saves[0].document.body[0].children[0];
    assert.deepEqual(node.style.base, { width: 2 });
    assert.deepEqual(node.style.responsive, [{ minWidth: 1280, declarations: { width: "auto", flexGrow: 2, flexBasis: "0px" } }]);
    assert.match(renderPageToHtml(app.stored()), /@media \(min-width:1280px\)\{(?:[^{}]*\{[^{}]*\})*[^{}]*\{[^{}]*flex-basis:0px;flex-grow:2;width:auto;/);
  } finally { await app.cleanup(); }
});

test("height flex divides a vertical parent's remaining space and switches back to a fixed height", async () => {
  const source = structuredClone(fixture);
  source.body[0].style.base.height = 480;
  source.body[0].children[0].style = { base: { height: 80 } };
  const app = await setup({ document: source });
  try {
    await clickLayer("h1 · heading"); await editorTab("ボックス");
    const heightUnit = () => field("高さ", right()).querySelector("select");
    assert.ok([...heightUnit().options].some((option) => option.value === "u:flex"));
    assert.ok(![...field("幅", right()).querySelector("select").options].some((option) => option.value === "u:flex"), "the cross axis does not claim the same grow ratio");
    await change(heightUnit(), "u:flex");
    await change(input("高さ", right()), "2");
    assert.match(canvasCss(), /flex-basis:var\(--nw-Node-heading-base-flexBasis\);flex-grow:var\(--nw-Node-heading-base-flexGrow\);height:var\(--nw-Node-heading-base-height\);/);
    assert.equal(canvasNodeValue("heading", "--nw-Node-heading-base-flexGrow"), "2");
    assert.equal(canvasNodeValue("heading", "--nw-Node-heading-base-height"), "auto");
    await click(button("元に戻す"));
    assert.equal(input("高さ", right()).value, "1");
    await click(button("やり直す"));
    await click(button("下書き保存"));
    const saved = app.calls.saves[0].document.body[0].children[0].style.base;
    assert.deepEqual({ height: saved.height, flexGrow: saved.flexGrow, flexBasis: saved.flexBasis }, { height: "auto", flexGrow: 2, flexBasis: "0px" });
    await reloadEditor(); await clickLayer("h1 · heading"); await editorTab("ボックス");
    assert.equal(heightUnit().value, "u:flex");
    await change(heightUnit(), "u:px");
    await click(button("下書き保存"));
    const fixed = app.calls.saves[1].document.body[0].children[0].style.base;
    assert.deepEqual({ height: fixed.height, flexGrow: fixed.flexGrow, flexBasis: fixed.flexBasis }, { height: 2, flexGrow: undefined, flexBasis: undefined });
    assert.match(renderPageToHtml(app.stored()), /height:2px;/);
  } finally { await app.cleanup(); }
});

test("at PC a height flex from the phone value switches to a fixed height without leaving the phone grow active", async () => {
  const source = structuredClone(fixture);
  source.body[0].children[0].style = { base: { height: "auto", flexGrow: 2, flexBasis: "0px" }, responsive: [{ minWidth: 768, declarations: { flexGrow: 3 } }] };
  const app = await setup({ document: source });
  try {
    await clickLayer("h1 · heading"); await editorTab("ボックス");
    const heightUnit = () => field("高さ", right()).querySelector("select");
    assert.equal(heightUnit().value, "u:flex");
    await change(heightUnit(), "u:px");
    await click(button("下書き保存"));
    // スマホは別の値（flex 2）なので残す。タブレットから上は固定の高さにし、スマホの flex を引き継がない（初期値を書く）。
    const node = app.calls.saves[0].document.body[0].children[0];
    assert.deepEqual(node.style.base, { height: "auto", flexGrow: 2, flexBasis: "0px" });
    assert.deepEqual(node.style.responsive, [{ minWidth: 768, declarations: { height: 3, flexGrow: 0, flexBasis: "auto" } }]);
    assert.match(renderPageToHtml(app.stored()), /@media \(min-width:768px\)\{(?:[^{}]*\{[^{}]*\})*[^{}]*\{[^{}]*flex-basis:auto;flex-grow:0;height:3px;/);
  } finally { await app.cleanup(); }
});

test("invalid width and color values are rejected and the previous values are saved", async () => {
  const app = await setup();
  try {
    await clickLayer("section · hero"); await editorTab("ボックス"); await change(input("幅", right()), "50%");
    await change(input("幅", right()), "abc");
    assert.equal(input("幅", right()).value, "abc"); assert.ok(field("幅", right()).querySelector('[role="alert"]'));
    assert.equal(button("下書き保存").disabled, true);
    await change(input("背景色", right()), "red;display:none");
    assert.ok(field("背景色", right()).querySelector('[role="alert"]'));
    assert.ok(!canvasCss().includes("display:none"));
    await click(button("入力を取り消す", field("幅", right()))); await click(button("入力を取り消す", field("背景色", right())));
    assert.equal(input("幅", right()).value, "50");
    await change(input("幅", right()), "1px 2px");
    assert.ok(field("幅", right()).querySelector('[role="alert"]'), "遅延読込みした CSS 文法検査の理由を出す");
    assert.equal(button("下書き保存").disabled, true);
    await click(button("入力を取り消す", field("幅", right())));
    await click(button("下書き保存"));
    const base = app.calls.saves[0].document.body[0].style.base;
    assert.equal(base.width, "50%"); assert.equal(base.backgroundColor, undefined);
  } finally { await app.cleanup(); }
});

test("switching margins between one value and four sides is undone in one step", async () => {
  const app = await setup();
  try {
    await clickLayer("section · hero"); await editorTab("ボックス"); await showWidth(768);
    assert.equal(input("マージン", right()).value, "0 auto");
    await click(button("マージンを上下左右で個別に指定", right()));
    assert.equal(input("マージン", right()), undefined);
    assert.equal(input("上のマージン", right()).value, "0");
    assert.equal(input("右のマージン", right()).value, ""); assert.equal(field("右のマージン", right()).querySelector("select").value, "k:auto");
    await click(button("元に戻す"));
    assert.equal(button("下書き保存").disabled, true);
    await clickLayer("section · hero"); await editorTab("ボックス");
    assert.equal(input("マージン", right()).value, "0 auto");
    await click(button("マージンを上下左右で個別に指定", right()));
    await change(input("左のマージン", right()), "24");
    await click(button("マージンを上下左右で個別に指定", right()));
    assert.equal(input("マージン", right()).value, "0");
    await click(button("元に戻す")); await clickLayer("section · hero"); await editorTab("ボックス");
    assert.equal(input("左のマージン", right()).value, "24");
    await click(button("下書き保存"));
    assert.deepEqual(app.calls.saves[0].document.body[0].style.responsive[0].declarations, { maxWidth: "64rem", marginTop: "0", marginRight: "auto", marginBottom: "0", marginLeft: 24 });
  } finally { await app.cleanup(); }
});

test("pebble corners, a house clip and an aspect ratio are chosen from the inspector, shown on the canvas and saved", async () => {
  const app = await setup();
  const saved = (property) => { const style = app.calls.saves.at(-1).document.body[0].style; return [style.base, ...(style.responsive ?? []).map((entry) => entry.declarations)].find((values) => values?.[property] !== undefined)?.[property]; };
  try {
    await clickLayer("section · hero"); await editorTab("ボックス");
    assert.equal(field("角の形", right()), undefined);
    await click(button("角丸を楕円（小石の形）で指定", right()));
    assert.ok(field("角の形", right())); assert.equal(field("角丸", right()), undefined);
    await change(field("角の形", right()).querySelector("select"), "k:58% 42% 53% 47% / 46% 54% 46% 54%");
    assert.equal(field("角の形", right()).querySelector("select").value, "k:58% 42% 53% 47% / 46% 54% 46% 54%");
    await change(input("角の形", right()), "50% 40% / 30% 60%");
    assert.equal(input("角の形", right()).value, "50% 40% / 30% 60%");
    await change(input("形で切り抜く", right()), "house");
    await change(field("縦横比", right()).querySelector("select"), "k:16 / 9");
    assert.ok(canvasCss().includes("clip-path:var(--nw-Node-hero-"), "the canvas reads the clip from the node value");
    assert.match(frame().contentDocument.querySelector('[data-nw-node="hero"]').getAttribute("style"), /polygon\(5% 100%/);
    await click(button("下書き保存"));
    assert.equal(saved("borderRadius"), "50% 40% / 30% 60%"); assert.equal(saved("clipShape"), "house"); assert.equal(saved("aspectRatio"), "16 / 9");
    // 楕円をやめると、横の半径の先頭を全体の角丸にする。
    await click(button("角丸を楕円（小石の形）で指定", right()));
    assert.equal(field("角の形", right()), undefined); assert.equal(input("角丸", right()).value, "50");
  } finally { await app.cleanup(); }
});

test("business blocks show only the appearance fields they allow", async () => {
  const doc = structuredClone(fixture); doc.body.push({ type: "component", id: "notice", block: "Notice", props: { heading: "表示名" } }, { type: "component", id: "free", block: "Free", props: {} });
  const blocks = {
    Notice: { label: "お知らせ", props: { heading: { type: "string", required: true } }, styleProperties: ["marginTop", "backgroundColor"], component: ({ heading }) => createElement("p", null, heading) },
    Free: { label: "自由", props: {}, component: () => createElement("p", null, "自由") }
  };
  const app = await setup({ document: doc, props: { blocks } });
  try {
    await clickLayer("お知らせ · notice"); await editorTab("ボックス");
    assert.ok(right().textContent.includes("このブロックで変更できる見た目だけを表示しています。"));
    for (const caption of ["文字色", "幅", "マージン", "右のマージン", "パディング", "配置の基準", "角丸", "テキストスタイル", "不透明度"]) assert.equal(field(caption, right()), undefined, caption);
    assert.ok(input("背景色", right())); assert.ok(input("上のマージン", right()));
    await change(input("背景色", right()), "#fff8e6"); await change(input("上のマージン", right()), "32");
    await click(button("下書き保存"));
    const saved = app.calls.saves[0].document.body.at(-2);
    assert.deepEqual(saved.style.base, { backgroundColor: "#fff8e6", marginTop: 32 }); assert.deepEqual(saved.props, { heading: "表示名" });
    await clickLayer("自由 · free"); await editorTab("テキスト"); assert.ok(input("文字色", right()));
    await editorTab("ボックス"); assert.ok(input("幅", right()));
  } finally { await app.cleanup(); }
});

test("text styles are applied from the style panel, shown as inherited values and detached without changing the appearance", async () => {
  const app = await setup({ props: { breakpoints: [{ minWidth: 768, label: "タブレット" }, { minWidth: 1280, label: "PC" }] } });
  try {
    await click(button("スタイル", left())); await click(button("テキスト", left()));
    await click(button("テキストスタイルを追加", left()));
    await change(input("タブレット 768px〜 のサイズ", left()), "20");
    await canvasClick("h1"); await click(button("選択中の要素に適用", left()));
    assert.ok(canvasCss().includes('[data-nw-node="heading"]{font-size:var(--nw-Node-heading-text-base-fontSize);font-weight:var(--nw-Node-heading-text-base-fontWeight);line-height:var(--nw-Node-heading-text-base-lineHeight);}'));
    assert.ok(canvasCss().includes('@media (min-width:768px){') && canvasCss().includes('[data-nw-node="heading"]{font-size:var(--nw-Node-heading-text-responsive-768-fontSize);}'));
    assert.equal(canvasNodeValue("heading", "--nw-Node-heading-text-base-fontSize"), "16px");
    assert.equal(canvasNodeValue("heading", "--nw-Node-heading-text-responsive-768-fontSize"), "20px");
    assert.equal(input("テキストスタイル", right()).value, "text-1");
    assert.ok(field("文字サイズ", right()).textContent.includes("継承: テキスト 1"));
    assert.equal(field("文字サイズ", right()).querySelector(".e-hint").title, "テキストスタイル『テキスト 1』から継承");
    assert.ok(field("文字の太さ", right()).textContent.includes("継承: テキスト 1 · 標準"));
    assert.equal(input("文字サイズ", right()).placeholder, "20", "表示中の PC で効くテキストスタイルの値");
    const before = canvasCss().replace(/\n/g, "");
    await click(button("切り離す", field("テキストスタイル", right())));
    assert.equal(input("テキストスタイル", right()).value, "");
    const after = canvasCss();
    assert.ok(after.includes('[data-nw-node="heading"]{font-size:var(--nw-Node-heading-base-fontSize);font-weight:var(--nw-Node-heading-base-fontWeight);line-height:var(--nw-Node-heading-base-lineHeight);}'));
    assert.ok(after.includes('[data-nw-node="heading"]{font-size:var(--nw-Node-heading-responsive-768-fontSize);}'));
    assert.equal(canvasNodeValue("heading", "--nw-Node-heading-base-fontSize"), "16px");
    assert.equal(canvasNodeValue("heading", "--nw-Node-heading-responsive-768-fontSize"), "20px");
    assert.notEqual(before, after.replace(/\n/g, ""));
    await click(button("下書き保存"));
    const heading = app.calls.saves[0].document.body[0].children[0];
    assert.deepEqual(heading.style, { base: { fontSize: 16, fontWeight: 400, lineHeight: 1.6 }, responsive: [{ minWidth: 768, declarations: { fontSize: 20 } }] });
    assert.deepEqual(app.calls.saves[0].document.textStyles["text-1"].responsive, [{ minWidth: 768, declarations: { fontSize: 20 } }]);
  } finally { await app.cleanup(); }
});

test("editing at the phone width keeps wider widths, is undone in one step and reaches the published CSS", async () => {
  const app = await setup();
  try {
    await clickLayer("section · hero"); await editorTab("ボックス"); await showWidth(375);
    assert.equal(band(), "基本 〜767px を編集中");
    const direction = () => right().querySelector('[role="group"][aria-label="方向"]');
    await click(direction().querySelector('[aria-label="横"]'));
    // スマホだけが変わる。タブレット（768px〜）に前の値を書いて広い幅を保つ。
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-base-flexDirection"), "row");
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-responsive-768-flexDirection"), "column");
    assert.ok(direction().closest(".e-row").classList.contains("e-own"));
    await click(button("元に戻す")); await clickLayer("section · hero");
    assert.doesNotMatch(canvasCss(), /@media \(min-width:768px\)\{[^}]*hero"\]\{[^}]*flex-direction/);
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-base-flexDirection"), "column");
    await click(right().querySelector('[role="group"][aria-label="方向"] [aria-label="横"]'));
    // 広い段に値も初期値も無い欄は、広い段にも同じ値が効くことを知らせる。
    await clickLayer("p · lead"); await editorTab("テキスト"); await change(input("文字色", right()), "#ff0000");
    assert.ok(document.querySelector(".e-notice").textContent.includes("タブレット 768px〜 にこの欄の値が無いため、広い幅にも同じ値を使います。"));
    await click(button("元に戻す"));
    await click(button("下書き保存"));
    const saved = app.calls.saves[0].document.body[0].style;
    assert.equal(saved.base.flexDirection, "row");
    assert.deepEqual(saved.responsive, [{ minWidth: 768, declarations: { maxWidth: "64rem", margin: "0 auto", flexDirection: "column" } }]);
    const html = renderPageToHtml(app.stored()), published = html.match(/<style data-nw-style="[^"]+">([^]*?)<\/style>/)[1];
    assert.ok(published.includes(`@media (min-width:768px){${publicNodeSelector(app.stored(), "hero")}{flex-direction:column;margin:0 auto;max-width:64rem;}}`));
  } finally { await app.cleanup(); }
});

test("structured keyframes are listed read-only and animation longhands round-trip through other styles", async () => {
  const source = structuredClone(fixture);
  source.keyframes = { pulse: { frames: [{ at: [0, 50], declarations: { opacity: 0 } }, { at: [100], declarations: { opacity: 1 } }] } };
  source.body[0].style = { ...(source.body[0].style ?? {}), base: {
    ...(source.body[0].style?.base ?? {}), animationName: "pulse", animationDuration: "1s", animationFillMode: "both"
  } };
  const app = await setup({ document: source });
  try {
    await canvasClick('[data-nw-node="hero"]'); await editorTab("ボックス");
    assert.ok([...right().querySelectorAll("h3")].some((heading) => heading.textContent === "その他の指定"));
    assert.equal(input("animationName", right()).value, "pulse");
    assert.equal(input("animationDuration", right()).value, "1s");
    assert.equal(input("animationDelay", right()), undefined, "値の無いアニメーションの欄は出さない");
    const duration = input("animationDuration", right()); assert.equal(duration.disabled, false); duration.focus(); await type(duration, "2s");
    assert.equal(duration.value, "2s"); await key(duration, "Enter"); await flush();
    assert.equal(right().querySelector('[role="alert"]')?.textContent, undefined);
    await flush();
    assert.equal(input("animationDuration", right()).value, "2s");
    await click(button("元に戻す"));
    assert.equal(input("animationDuration", right()).value, "1s", "取り消すと、その他の指定の表示も前の値に戻る");
    await click(button("やり直す"));
    assert.equal(input("animationDuration", right()).value, "2s", "やり直しも表示に出る");
    await click(button("下書き保存"));
    assert.equal(app.stored().body[0].style.base.animationDuration, "2s");
    await reloadEditor(); await canvasClick('[data-nw-node="hero"]'); await editorTab("ボックス");
    assert.equal(input("animationDuration", right()).value, "2s");
    await click(button("スタイル", left()));
    const list = left().querySelector('[aria-label="キーフレーム一覧"]');
    assert.ok(list); assert.match(list.textContent, /pulse/u); assert.match(list.textContent, /0% \/ 50%、100%/u);
    assert.doesNotMatch(list.textContent, /longhand|読み取り表示|まだありません/u, "専門用語の説明は出さない");
  } finally { await app.cleanup(); }
});

test("without animation values or keyframes the inspector and style library show no animation fields", async () => {
  const source = structuredClone(fixture);
  delete source.keyframes;
  const app = await setup({ document: source });
  try {
    for (const selector of ['[data-nw-node="hero"]', '[data-nw-node="lead"]']) {
      await canvasClick(selector); await editorTab("ボックス");
      assert.equal(right().querySelector('input[aria-label^="animation"]'), null, `${selector}: 空のアニメーションの欄は出さない`);
      assert.ok(![...right().querySelectorAll("h3")].some((heading) => heading.textContent === "その他の指定"), `${selector}: 値が無ければ節も出さない`);
    }
    await click(button("スタイル", left()));
    assert.equal(left().querySelector('[aria-label="キーフレーム一覧"]'), null, "キーフレームが無ければ節を出さない");
    assert.doesNotMatch(left().textContent, /キーフレーム/u);
  } finally { await app.cleanup(); }
});

/** サイト共通スタイルを読み書きできるホスト。ページの h1 はサイト共通のカラーを参照する。 */
function siteStyleHost() {
  const saves = [], publishes = []; let settings = { title: "デモサイト", locale: "ja", tokens: { brand: { type: "color", value: "#336655", label: "ブランド" } } }, version = 1;
  let publishedVersion = 1, publishedStyles = {};
  const page = structuredClone(fixture); page.body[0].children[0].style = { base: { color: { token: "brand" } } };
  const rewrite = (value, from, to) => {
    if (Array.isArray(value)) return value.map((entry) => rewrite(entry, from, to));
    if (!value || typeof value !== "object") return value;
    if (Object.keys(value).length === 1 && value.token === from) return { token: to };
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, rewrite(entry, from, to)]));
  };
  const stylesOnly = (value) => ({ ...(value.tokens ? { tokens: structuredClone(value.tokens) } : {}), ...(value.textStyles ? { textStyles: structuredClone(value.textStyles) } : {}) });
  return { saves, publishes, page, adapter: {
    readSiteSettings: async () => ({ settings: structuredClone(settings), version: `s${version}`, publishedVersion: `p${publishedVersion}`, publishedStyles: structuredClone(publishedStyles) }),
    saveSiteSettings: async (request) => {
      saves.push(structuredClone(request)); settings = structuredClone(request.settings); version++;
      for (const rename of request.styleRenames ?? []) if (rename.styleKind === "token") Object.assign(page, rewrite(page, rename.from, rename.to));
      return { status: "saved", version: `s${version}`, styles: structuredClone(settings) };
    },
    publishSiteStyles: async (request) => {
      publishes.push(structuredClone(request)); publishedStyles = stylesOnly(settings);
      publishedVersion++; return { status: "published", version: `p${publishedVersion}`, styles: structuredClone(publishedStyles) };
    }
  } };
}
const libraryRow = (name) => [...left().querySelectorAll(".e-lib-row")].find((node) => node.querySelector(".e-lib-name")?.textContent === name);
const sitePageHold = "ページの変更を保存してからサイト共通スタイルを編集してください。";
async function openSiteColor(name) { await click(button("スタイル", left())); await click(button("サイト共通", left())); await click(libraryRow(name)); }

test("site-wide color and name inputs are committed while typing in the site scope", async () => {
  const host = siteStyleHost(), app = await setup({ document: host.page, adapter: host.adapter });
  try {
    await openSiteColor("ブランド");
    assert.ok(libraryRow("ブランド").textContent.includes("定義内 0 か所"), "the site library count is scoped to shared definitions");
    assert.ok(left().textContent.includes("共通定義内では未使用です。ページへの参照は変更後の全ページ確認に表示します。"), "page references are not reported as missing when the site definition document has no body");
    // サイト共通の欄の入力途中は「ページの未確定の入力」に数えず、欄を止めない。
    await type(input("色", left()), "#zz");
    assert.equal(input("色", left()).disabled, false); assert.equal(input("色", left()).closest(".e-frame").dataset.pending, "true");
    assert.ok(!left().textContent.includes(sitePageHold));
    await act(async () => input("色", left()).dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }))); await flush();
    assert.ok(field("色", left()).querySelector('[role="alert"]'), "無効な値は理由を出して入力を残す");
    await change(input("色", left()), "#00aa00");
    assert.equal(field("色", left()).querySelector('[role="alert"]'), null); assert.equal(input("色", left()).closest(".e-frame").dataset.pending, undefined);
    const review = document.querySelector('[aria-label="サイト共通スタイルの変更確認"]');
    assert.ok(review?.textContent.includes("サイト共通スタイルの変更"), "確定するとサイト共通スタイルの変更確認を出す");
    assert.ok(review.textContent.includes("1 ページの参照または見た目に反映されます。"));
    await change(input("名前", left()), "ブランド色");
    assert.equal(input("名前", left()).disabled, false); assert.ok(libraryRow("ブランド色"));
    await click(button("サイト共通スタイルを保存"));
    assert.deepEqual(host.saves[0].settings.tokens.brand, { type: "color", value: "#00aa00", label: "ブランド色" });
    assert.equal(app.calls.saves.length, 0, "ページの下書きは保存しない");
  } finally { await app.cleanup(); }
});

test("site-wide style keys rename through one edit and publish from the style panel", async () => {
  const host = siteStyleHost(), app = await setup({ document: host.page, adapter: {
    ...host.adapter,
    readDocument: async () => ({ document: structuredClone(host.page), version: "v1" })
  } });
  try {
    await openSiteColor("ブランド");
    await change(input("識別名", left()), "brandPrimary");
    assert.equal(input("識別名", left()).value, "brandPrimary");
    await click(button("サイト共通スタイルを保存"));
    assert.deepEqual(host.saves[0].styleRenames, [{ type: "rename", styleKind: "token", from: "brand", to: "brandPrimary" }]);
    assert.ok(host.saves[0].settings.tokens.brandPrimary);
    assert.equal(host.saves[0].settings.tokens.brand, undefined);
    assert.deepEqual(host.page.body[0].children[0].style.base.color, { token: "brandPrimary" }, "the host applies page-reference updates in the same edit transaction");
    await click(button("サイト共通", left()));
    assert.ok(button("サイト共通スタイルを公開"), left().textContent);
    assert.equal(button("サイト共通スタイルを公開").disabled, false);
    await click(button("サイト共通スタイルを公開"));
    assert.deepEqual(host.publishes, [{ siteId: "demo", expectedDraftVersion: "s2", expectedPublishedVersion: "p1" }]);
    assert.ok(left().textContent.includes("公開中の全ページに最新の共通スタイルが反映されています。"));
  } finally { await app.cleanup(); }
});

test("a host that publishes styles with the site shows no style publish button and points to the site publication", async () => {
  const host = siteStyleHost();
  const { publishSiteStyles: _removed, ...adapter } = host.adapter;
  const app = await setup({ document: host.page, adapter: { ...adapter, readDocument: async () => ({ document: structuredClone(host.page), version: "v1" }) } });
  try {
    await openSiteColor("ブランド");
    await change(input("色", left()), "#00aa00");
    await click(button("サイト共通スタイルを保存"));
    assert.equal(host.saves.length, 1);
    await click(button("サイト共通", left()));
    assert.equal(button("サイト共通スタイルを公開"), undefined, "styles are published by the site publication");
    assert.equal(left().querySelector('[aria-label="サイト共通スタイルの公開"]'), null);
    // 未公開かどうかは右上の「公開」の印と一覧で分かるので、常時の説明は出さない。保存の結果だけ出す。
    assert.equal(left().textContent.includes("未公開"), false);
    assert.ok(left().textContent.includes("サイト設定を保存しました。"));
    assert.equal(host.publishes.length, 0);
  } finally { await app.cleanup(); }
});

test("the editor validates a page with the current site draft and no page style-version fence", async () => {
  const page = structuredClone(fixture);
  page.body[0].children[0].style = { base: { color: { token: "siteInk" } } };
  const refreshed = { title: "デモサイト", locale: "ja", tokens: { siteInk: { type: "color", value: "#123456", label: "最新カラー" } } };
  let settingsReads = 0;
  const app = await setup({ document: page, adapter: {
    readSiteSettings: async () => { settingsReads++; return { settings: structuredClone(refreshed), version: "draft-2" }; },
    saveSiteSettings: async () => ({ status: "saved", version: "draft-3" }),
    readDocument: async () => ({ document: structuredClone(page), version: "v1" })
  } });
  try {
    assert.ok(settingsReads >= 1);
    await click(button("スタイル", left()));
    await click(button("サイト共通", left()));
    assert.ok(libraryRow("最新カラー"), "the editor adopts the settings snapshot used to validate the page");
  } finally { await app.cleanup(); }
});

test("unsaved page changes and page inputs keep site-wide styles locked and say why", async () => {
  const host = siteStyleHost(), app = await setup({ document: host.page, adapter: host.adapter });
  try {
    // ページの欄に入力途中の値が残る間は止める。
    await clickLayer("section · hero"); await change(input("幅", right()), "abc");
    await openSiteColor("ブランド");
    assert.equal(input("色", left()).disabled, true); assert.equal(input("名前", left()).disabled, true);
    assert.ok(left().textContent.includes(sitePageHold));
    await click(button("入力を取り消す", field("幅", right())));
    assert.equal(input("色", left()).disabled, false); assert.ok(!left().textContent.includes(sitePageHold));
    // ページの未保存の変更がある間も止め、下書きを保存すると編集できる。
    await change(input("幅", right()), "50%");
    assert.equal(input("色", left()).disabled, true); assert.ok(left().textContent.includes(sitePageHold));
    await click(button("下書き保存"));
    assert.equal(input("色", left()).disabled, false); assert.ok(!left().textContent.includes(sitePageHold));
    await change(input("色", left()), "#00aa00");
    assert.ok(document.querySelector('[aria-label="サイト共通スタイルの変更確認"]'));
  } finally { await app.cleanup(); }
});

async function until(condition, message = "the editor did not reach the expected state") { for (let attempt = 0; attempt < 50 && !condition(); attempt++) await flush(); assert.ok(condition(), message); }
const review = () => document.querySelector('[aria-label="サイト共通スタイルの変更確認"]');

test("one site-wide color change is confirmed against every page that uses it and reaches each page's published CSS", async () => {
  const host = siteStyleHost(), about = structuredClone(fixture);
  about.pageId = "about"; about.title = "私たちについて"; about.body[0].children[0].style = { base: { color: { token: "brand" } } };
  const app = await setup({ document: host.page, adapter: { ...host.adapter,
    listPages: async () => [{ siteId: "demo", pageId: "home", locale: "ja-JP", title: "ホーム" }, { siteId: "demo", pageId: "about", locale: "ja-JP", title: "私たちについて" }],
    readDocument: async (target) => ({ document: structuredClone(target.pageId === "about" ? about : host.page), version: "v1" }) } });
  try {
    await openSiteColor("ブランド");
    await change(input("色", left()), "#00aa00");
    await until(() => review()?.textContent.includes("2 ページの参照または見た目に反映されます。"));
    assert.ok(review().textContent.includes("ホーム · ja-JP")); assert.ok(review().textContent.includes("私たちについて · ja-JP"));
    assert.ok(review().textContent.includes("#336655")); assert.ok(review().textContent.includes("#00aa00"), "the diff against the saved settings is shown before saving");
    await click(button("サイト共通スタイルを保存"));
    assert.equal(host.saves.length, 1);
    assert.deepEqual(host.saves[0].previousStyles, { tokens: { brand: { type: "color", value: "#336655", label: "ブランド" } } });
    assert.equal(host.saves[0].settings.tokens.brand.value, "#00aa00");
    for (const page of [host.page, about]) assert.match(renderPageToHtml(page, {}, { siteStyles: host.saves[0].settings }), /--nw-brand:#00aa00;/);
    assert.equal(app.calls.saves.length, 0, "no page draft is written for a site-wide change");
    await until(() => canvasTokenValue("brand") === "#00aa00", "the canvas shows the saved site color");
  } finally { await app.cleanup(); }
});

test("a 409 on the site-wide save keeps the edited value and shows the latest settings for comparison", async () => {
  const host = siteStyleHost();
  let other = null; // 別の人が先に保存した設定
  const adapter = { ...host.adapter,
    readSiteSettings: async () => other ? { settings: structuredClone(other), version: "s2" } : host.adapter.readSiteSettings(),
    saveSiteSettings: async (request) => { host.saves.push(structuredClone(request)); return other ? { status: "conflict" } : host.adapter.saveSiteSettings(request); } };
  const app = await setup({ document: host.page, adapter });
  try {
    await openSiteColor("ブランド");
    await change(input("色", left()), "#00aa00");
    await until(() => review()?.textContent.includes("1 ページの参照または見た目に反映されます。"));
    other = { title: "デモサイト", locale: "ja", tokens: { brand: { type: "color", value: "#aa0000", label: "ブランド" } } };
    await click(button("サイト共通スタイルを保存"));
    await until(() => review()?.textContent.includes("サイト設定が競合しました（409）。入力を保持しています。"));
    assert.equal(host.saves.filter((save) => save.settings.tokens.brand.value === "#00aa00").length, 0, "the stale version is detected before the write");
    assert.equal(input("色", left()).value, "#00aa00", "the edited value stays");
    const compare = [...review().querySelectorAll("details summary")].find((node) => node.textContent === "競合した最新設定と比較");
    assert.ok(compare); assert.ok(compare.parentElement.textContent.includes("#aa0000")); assert.ok(compare.parentElement.textContent.includes("#00aa00"));
    assert.equal(app.calls.saves.length, 0);
    await click(button("サイトの変更を取り消す"));
    assert.equal(review(), null, "discarding restores the saved settings");
  } finally { await app.cleanup(); }
});

test("deleting a referenced site-wide color reaches the shared operation and shows its usages", async () => {
  const host = siteStyleHost(), app = await setup({ document: host.page, adapter: { ...host.adapter,
    saveSiteSettings: async (request) => {
      host.saves.push(structuredClone(request));
      return { status: "referenced", usages: [{ kind: "page", id: "home", locale: "ja-JP", path: "body.hero" }] };
    } } });
  try {
    await openSiteColor("ブランド");
    await click(button("このカラーを削除", left())); await click(button("削除する", left()));
    assert.ok(review(), "the deletion is represented by the same site style edit flow");
    await click(button("サイト共通スタイルを保存"));
    await until(() => review()?.textContent.includes("使用中の共通値は削除できません: home (ja-JP): body.hero"));
    assert.equal(host.saves.length, 1);
    assert.equal(libraryRow("ブランド"), undefined, "the unsaved edit stays visible after refusal");
  } finally { await app.cleanup(); }
});

test("a host without site settings shows neither the site scope nor owners and keeps page-only styles", async () => {
  const app = await setup();
  try {
    await click(button("スタイル", left()));
    assert.equal(document.querySelector('[aria-label="スタイルの保存先"]'), null);
    assert.equal(button("サイト共通", left()), undefined); assert.equal(button("このページ", left()), undefined);
    assert.equal(left().querySelectorAll(".e-lib-row").length, 1, "the fixture's own color");
    await click(button("カラーを追加", left()));
    assert.equal(left().querySelectorAll(".e-lib-row").length, 2, "page-only colors are still created");
    assert.equal(review(), null); assert.equal(button("サイト共通へ移す", left()), undefined);
  } finally { await app.cleanup(); }
});

test("the style panel opens on the site palette, shows this page only for page-owned values and folds unused colors", async () => {
  const host = siteStyleHost(), app = await setup({ document: host.page, adapter: host.adapter });
  try {
    await click(button("スタイル", left()));
    const scope = () => document.querySelector('[aria-label="スタイルの保存先"]');
    // サイトに色があるのでサイト共通を開く。ページにも自分の色があるので「このページ」も出す。
    assert.equal(scope().querySelector('[aria-pressed="true"]').textContent, "サイト共通");
    assert.deepEqual([...scope().querySelectorAll("button")].map((node) => node.textContent), ["サイト共通", "このページ"]);
    await click(button("このページ", left()));
    assert.equal(left().querySelector(".e-lib-idle"), null, "every color of the page is used");
    await click(button("カラーを追加", left()));
    const idle = left().querySelector(".e-lib-idle");
    assert.equal(idle.querySelector("summary").textContent, "その他の色（1）", "a color this page does not use is folded");
    assert.equal(idle.open, true, "the color just added stays open inside the folded list");
    // 欄の色の候補は、サイト共通を先に並べ、このページで使わない色は「その他の色」に畳む。
    await canvasClick("h1"); await editorTab("テキスト");
    await click(button("文字色の候補を開く", right()));
    assert.deepEqual([...right().querySelectorAll('[aria-label="文字色の候補"] .e-pop-group')].map((node) => node.getAttribute("aria-label")), ["サイト共通", "このページ"]);
    const more = right().querySelector('[aria-label="文字色の候補"] .e-pop-more');
    assert.equal(more.querySelector("summary").textContent, "その他の色（1）"); assert.equal(more.open, false);
  } finally { await app.cleanup(); }
});

test("before migration a site without colors opens the page palette, and a page without its own values shows only the site palette", async () => {
  // サイトに色以外の値（長さ）しか無いあいだも、移行前として「このページ」を開く。
  const empty = { readSiteSettings: async () => ({ settings: { title: "デモサイト", locale: "ja", tokens: { gap: { type: "length", value: 8 } } }, version: "s1", publishedVersion: "p1", publishedStyles: {} }),
    saveSiteSettings: async () => ({ status: "saved", version: "s2", styles: {} }), publishSiteStyles: async () => ({ status: "published", version: "p2", styles: {} }) };
  let app = await setup({ adapter: empty });
  try {
    await click(button("スタイル", left()));
    assert.equal(document.querySelector('[aria-label="スタイルの保存先"] [aria-pressed="true"]').textContent, "このページ");
  } finally { await app.cleanup(); }
  const host = siteStyleHost(), page = structuredClone(host.page);
  page.tokens = {}; page.body[0].style = { base: { display: "flex", flexDirection: "column" } };
  app = await setup({ document: page, adapter: host.adapter });
  try {
    await click(button("スタイル", left()));
    assert.equal(document.querySelector('[aria-label="スタイルの保存先"]'), null);
    assert.ok(libraryRow("ブランド"), "the site palette is shown");
  } finally { await app.cleanup(); }
  // ページの最後の値を消すと、「このページ」を選んでいてもサイト共通に戻る。
  const owned = structuredClone(host.page);
  owned.tokens = { accent: { type: "color", value: "#123456", label: "アクセント" } }; owned.body[0].style = { base: { display: "flex", flexDirection: "column", color: { token: "accent" } } };
  app = await setup({ document: owned, adapter: siteStyleHost().adapter });
  try {
    await click(button("スタイル", left())); await click(button("このページ", left()));
    await click(libraryRow("アクセント")); await click(button("このカラーを削除", left())); await click(button("削除する", left()));
    assert.equal(document.querySelector('[aria-label="スタイルの保存先"]'), null);
    assert.ok(libraryRow("ブランド"), "the site palette is shown again");
  } finally { await app.cleanup(); }
});

test("the site palette lists the colors this page uses most on top and folds transparent and unused colors", async () => {
  const tokens = { brand: { type: "color", value: "#336655", label: "ブランド" }, ink: { type: "color", value: "#222222", label: "墨" },
    clear: { type: "color", value: "#ffffff00", label: "透明（白）" }, gray: { type: "color", value: "#818181", label: "グレー #818181" } };
  const adapter = { readSiteSettings: async () => ({ settings: { title: "デモサイト", locale: "ja", tokens }, version: "s1", publishedVersion: "p1", publishedStyles: { tokens } }),
    saveSiteSettings: async () => ({ status: "saved", version: "s2", styles: { tokens } }), publishSiteStyles: async () => ({ status: "published", version: "p2", styles: { tokens } }) };
  const page = structuredClone(fixture);
  page.tokens = {}; page.body[0].style = { base: { display: "flex", flexDirection: "column", color: { token: "ink" }, backgroundColor: { token: "clear" } } };
  page.body[0].children[0].style = { base: { color: { token: "ink" } } }; page.body[0].children[1].style = { base: { color: { token: "brand" } } };
  const app = await setup({ document: page, adapter });
  try {
    await click(button("スタイル", left()));
    const top = [...left().querySelectorAll(".e-library > .e-lib-list .e-lib-name")].map((node) => node.textContent);
    assert.deepEqual(top, ["墨", "ブランド"], "opaque colors used on this page, most used first");
    const more = left().querySelector(".e-lib-idle");
    assert.equal(more.querySelector("summary").textContent, "その他の色（2）"); assert.equal(more.open, false);
    assert.deepEqual([...more.querySelectorAll(".e-lib-name")].map((node) => node.textContent).sort(), ["グレー #818181", "透明（白）"]);
  } finally { await app.cleanup(); }
});

test("an imported tier is shown separately from the device preset and can reveal hidden layers", async () => {
  const source = structuredClone(fixture);
  source.body[0].style.responsive.push({ minWidth: 900, declarations: { width: "75%" } });
  const heading = source.body[0].children.find((node) => node.id === "heading");
  heading.style = { ...heading.style, hidden: [{ minWidth: 900, maxWidth: 1000 }] };
  const app = await setup({ document: source });
  try {
    await showWidth(899);
    assert.equal(document.querySelector(".e-editing-width").textContent, "編集対象 タブレット 768〜899px");
    await showWidth(900);
    assert.equal(document.querySelector(".e-editing-width").textContent, "編集対象 移行時の指定 900〜1279px");
    assert.equal(button("タブレット 768px").getAttribute("aria-pressed"), "true");
    await click(button("レイヤー"));
    await click(button("この幅で非表示のみ"));
    assert.equal(left().querySelector('[data-node-id="heading"] .e-layer-hidden').textContent, "この幅で非表示");
    assert.equal(left().querySelector('[data-node-id="lead"]'), null);
    assert.ok(left().querySelector('[data-node-id="hero"]'), "hidden nodes retain their parent in the tree");
    await showWidth(1001);
    assert.equal(left().querySelector('[data-node-id="heading"]'), null);
    assert.match(left().textContent, /非表示に設定されたレイヤーはありません/);
  } finally { await app.cleanup(); }
});
