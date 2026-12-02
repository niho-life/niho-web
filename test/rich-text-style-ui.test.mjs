import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { findLayer } from "./editor-layer-fixtures.mjs";
import { JSDOM } from "jsdom";
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: "https://editor.example.test" });
for (const key of ["window", "document", "HTMLElement", "HTMLInputElement", "Element", "Event", "MouseEvent"]) globalThis[key] = dom.window[key];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PageEditor } = await import("@niho/web/editor");
const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));

// CMS の本文を入れる要素の「本文の要素」の見た目を、右パネルから種類ごとに編集する。
const blocks = {};
const article = (style) => ({ type: "element", id: "article-body", tag: "div", ...(style ? { style } : {}), children: [
  { type: "element", id: "body-paragraph", tag: "p", children: [{ type: "text", text: "本文の段落" }] },
  { type: "element", id: "body-heading", tag: "h2", children: [{ type: "text", text: "本文の見出し" }] }] });
const page = (...nodes) => ({ ...structuredClone(fixture), body: [...structuredClone(fixture.body), ...structuredClone(nodes)] });
const partRow = (name) => [...right().querySelectorAll("button.e-slot")].find((node) => node.querySelector(".e-slot-name")?.textContent === name);
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const left = () => document.querySelector('[aria-label="サイト・ページ・レイヤー"]');
const right = () => document.querySelector('[aria-label="インスペクタ"]');
const button = (text, root = document) => [...root.querySelectorAll("button")].find((node) => node.textContent === text || node.getAttribute("aria-label") === text || node.title === text)
  ?? (() => { const id = / · ([^ ]+)$/.exec(text)?.[1]; return id ? root.querySelector(`[data-node-id="${id}"] button.e-layer`) : undefined; })();
const field = (text, root = document) => [...root.querySelectorAll("label")].find((node) => node.querySelector("span")?.textContent === text);
const input = (text, root = document) => field(text, root)?.querySelector("input,textarea,select");
const captions = () => [...right().querySelectorAll(".e-field")].map((node) => node.querySelector("span")?.textContent);
const heading = () => right().querySelector(".e-inspector-content h2")?.textContent ?? right().querySelector(".e-inspector-context strong")?.textContent;
const tab = (name) => [...right().querySelectorAll('[role="tab"]')].find((node) => node.textContent === name);
const selectTab = async (name) => click(tab(name));
const slotRow = (name) => [...right().querySelectorAll("button.e-slot")].find((node) => node.querySelector(".e-slot-name")?.textContent === name);
const frame = () => document.querySelector('iframe[title="ページのライブキャンバス"]');
const canvas = () => frame().contentDocument;
const canvasCss = () => canvas().querySelector("style[data-nw-style]").textContent;
const canvasNodeValue = (id, name) => canvas().querySelector(`[data-nw-node="${id}"]`)?.style.getPropertyValue(name) ?? "";
const editorCss = () => [...canvas().querySelectorAll("style")].map((node) => node.textContent).join("\n");
const card = (name) => document.querySelector(`article.e-part-card[aria-label="${name}"]`);
const openPanel = () => click(document.querySelector('nav[aria-label="編集ツール"] button[title="コンポーネント"]'));
async function click(target) { assert.ok(target); await act(async () => target.click()); await flush(); }
async function clickLayer(label, scope = document) { const target = await findLayer(() => button(label, scope), click, scope); assert.ok(target, label); await click(target); }
async function canvasClick(selector) { const view = frame().contentWindow, target = view.document.querySelector(selector); assert.ok(target, selector); await act(async () => target.dispatchEvent(new view.MouseEvent("click", { bubbles: true, cancelable: true }))); await flush(); }
async function change(target, value) {
  assert.ok(target);
  await act(async () => {
    const prototype = target.tagName === "SELECT" ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(target, value);
    target.dispatchEvent(new dom.window.Event(target.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  if (target.tagName !== "SELECT") await act(async () => target.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true })));
  await flush();
}
async function loadCanvas() { await act(async () => frame().dispatchEvent(new dom.window.Event("load"))); await flush(); }
async function setup(options = {}) {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  const calls = { saves: [], librarySaves: [] }; let stored = structuredClone(options.document ?? page()), version = "v1", storedLibrary = options.library ? structuredClone(options.library) : undefined, libraryVersion = 1;
  const components = storedLibrary && {
    readLibrary: async () => ({ library: structuredClone(storedLibrary), version: `lib-${libraryVersion}` }),
    saveLibrary: async (request) => { calls.librarySaves.push(structuredClone(request)); storedLibrary = { ...structuredClone(request.library), revision: storedLibrary.revision + 1 }; libraryVersion++; return { status: "saved", version: `lib-${libraryVersion}`, revision: storedLibrary.revision }; },
    listUsage: async () => []
  };
  const adapter = {
    listSites: async () => [{ id: "demo", name: "デモサイト", domains: ["https://example.test"] }],
    listPages: async () => [{ siteId: "demo", pageId: "home", locale: "ja-JP", title: "ホーム" }],
    readDocument: async () => ({ document: structuredClone(stored), version }),
    saveDraft: async (request) => { calls.saves.push(structuredClone(request)); stored = { ...structuredClone(request.document), revision: stored.revision + 1 }; version = `v${Number(version.slice(1)) + 1}`; return { status: "saved", version, revision: stored.revision }; },
    prepareRelease: async () => { throw new Error("not used"); }, release: async () => { throw new Error("not used"); },
    ...(components ? { components } : {})
  };
  await act(async () => root.render(createElement(PageEditor, { adapter, blocks: options.blocks ?? blocks, ...options.props })));
  for (let attempt = 0; attempt < 5 && !frame(); attempt++) await flush();
  await loadCanvas();
  return { calls, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}


test("a body element lists its rich text parts and saves one part's design without touching the element", async () => {
  const app = await setup({ document: page(article({ base: { display: "flex", flexDirection: "column" }, richText: { h2: { base: { fontSize: 24 } } } })) });
  try {
    await clickLayer("ボックス · article-body", left());
    await selectTab("ボックス");
    assert.ok(right().textContent.includes("本文の要素"));
    assert.ok(partRow("見出し2").textContent.includes("見た目を指定しています"));
    assert.ok(partRow("段落").textContent.includes("既定の見た目"));
    await click(partRow("段落"));
    assert.equal(heading(), "本文の要素 · 段落");
    assert.equal(tab("テキスト").getAttribute("aria-selected"), "true");
    // 本文の要素は base / responsive だけ。文字スタイルは出さない。
    assert.ok(input("文字サイズ", right()));
    assert.ok(!input("テキストスタイル", right()));
    // 背景画像フィルターは本文の要素全体に掛かってしまうため出さない（影は出す）。
    await selectTab("ボックス");
    assert.ok(input("ボックスの影", right()));
    assert.ok(!input("背景画像フィルター", right()));
    await selectTab("テキスト");
    await change(input("文字サイズ", right()), "18");
    assert.ok(canvasCss().includes('[data-nw-node="article-body"]>:where(p){font-size:var(--nw-Node-article-body-rich-p-base-fontSize);}'));
    assert.equal(canvasNodeValue("article-body", "--nw-Node-article-body-rich-p-base-fontSize"), "18px");
    assert.ok(field("文字サイズ", right()).querySelector(".e-dot"), "the changed part field is marked as unsaved");
    await click(button("下書き保存"));
    const saved = app.calls.saves[0].document.body.at(-1);
    assert.deepEqual(saved.style, { base: { display: "flex", flexDirection: "column" }, richText: { h2: { base: { fontSize: 24 } }, p: { base: { fontSize: 18 } } } });
    assert.equal(heading(), "本文の要素 · 段落", "saving keeps the part selected");
    await click(button("要素全体に戻る", right()));
    assert.ok(partRow("段落"), "going back shows the element and its part list again");
    assert.ok(partRow("段落").textContent.includes("見た目を指定しています"));
  } finally { await app.cleanup(); }
});

test("ordinary boxes without a CMS body show no rich text parts", async () => {
  const app = await setup({ document: page(article()) });
  try {
    await clickLayer("ボックス · article-body", left());
    await selectTab("ボックス");
    assert.equal(partRow("段落"), undefined);
    assert.ok(!right().textContent.includes("本文の要素"));
  } finally { await app.cleanup(); }
});
