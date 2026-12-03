import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { findLayer } from "./editor-layer-fixtures.mjs";
import { JSDOM } from "jsdom";
import { parseComponentLibrary, parsePageDocument } from "@niho/web/core";
import { collectLocalizationUnits, createLocalizationOverlay } from "@niho/web/localization";
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: "https://editor.example.test" });
for (const key of ["window", "document", "HTMLElement", "HTMLInputElement", "Element", "Event", "MouseEvent"]) globalThis[key] = dom.window[key];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PageEditor } = await import("@niho/web/editor");
const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));

const header = () => ({
  id: "site_header", name: "サイトヘッダー", kind: "navigation", version: 1,
  root: { type: "element", id: "n1", tag: "nav", attrs: { "aria-label": "サイト内" }, children: [
    { type: "element", id: "n2", tag: "a", attrs: { href: "/" }, children: [{ type: "text", text: "ホーム" }] },
    { type: "element", id: "n3", tag: "a", attrs: { href: "/about" }, children: [{ type: "text", text: "紹介" }] }
  ] },
  props: { secondLabel: { label: "2つ目のリンク", node: "n3", field: "text" } }
});
const heading = () => ({
  id: "section_heading", name: "セクション見出し", kind: "section", version: 1,
  root: { type: "element", id: "n1", tag: "h2", children: [{ type: "text", text: "お知らせ" }] },
  props: { title: { label: "見出しの文字", node: "n1", field: "text" } }
});
const spare = () => ({ id: "spare", name: "予備の帯", kind: "part", version: 1, root: { type: "element", id: "n1", tag: "div", children: [{ type: "element", id: "n2", tag: "p", children: [{ type: "text", text: "予備" }] }] } });
// 一覧の並び（種類順）と配列の順を変えておく。
const library = () => ({ schemaVersion: 1, siteId: "demo", revision: 1, tokens: {}, components: [spare(), heading(), header()] });
const page = (instance = {}) => ({ ...structuredClone(fixture), body: [{ type: "instance", id: "top_nav", component: "site_header", ...instance }, ...structuredClone(fixture.body)] });
const target = (pageId) => ({ siteId: "demo", pageId, locale: "ja-JP" });
// role の無い共通枠は、ページ一覧の kind（shared）から種類を補う。
const defaultUsage = () => [
  { target: target("home"), title: "ホーム", role: "page", components: { site_header: 1 } },
  { target: target("other"), title: "別ページ", role: "template", components: { site_header: 1, section_heading: 1 } },
  { target: target("chrome"), title: "サイトの共通枠", reach: 2, components: { site_header: 1 } }
];

const flush = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
const advance = async (t, ms) => { await act(async () => t.mock.timers.tick(ms)); await flush(); };
async function waitFor(condition, description, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}
const button = (text, scope = document) => [...scope.querySelectorAll("button")].find((node) => node.textContent === text || node.getAttribute("aria-label") === text) ?? (() => { const id = / · ([^ ]+)$/.exec(text)?.[1]; return id ? scope.querySelector(`[data-node-id="${id}"] button.e-layer`) : undefined; })();
const layerButton = (label, scope = document) => [...scope.querySelectorAll("button.e-layer")].find((node) => node.querySelector(".e-layer-label")?.textContent === label);
const input = (text, scope = document) => [...scope.querySelectorAll("label")].find((node) => node.querySelector("span")?.textContent === text)?.querySelector("input,textarea,select");
async function openLayers() {
  const tab = document.querySelector('nav[aria-label="編集ツール"] button[title="レイヤー"]');
  if (tab && tab.getAttribute("aria-pressed") !== "true") { await act(async () => tab.click()); await flush(); }
}
async function click(target, scope) {
  if (typeof target === "string" && !scope && (target.includes("·") || target.startsWith("◇ "))) await openLayers();
  if (typeof target === "string" && !scope && target === "コンポーネントにする") await editorTab("設定");
  const lookup = () => typeof target === "string" ? target.startsWith("◇ ") ? layerButton(target.slice(2), scope) : button(target, scope) : target;
  const isLayer = typeof target === "string" && (target.includes(" · ") || target.startsWith("◇ "));
  const element = isLayer ? await findLayer(lookup, click, scope) : lookup();
  assert.ok(element, String(target)); await act(async () => element.click()); await flush();
}
async function editorTab(name) {
  const target = [...document.querySelectorAll('.e-inspector-tabs [role="tab"]')].find((node) => node.textContent === name);
  if (target && target.getAttribute("aria-selected") !== "true") await click(target);
}
async function change(target, value) {
  assert.ok(target);
  await act(async () => {
    const prototype = target.tagName === "TEXTAREA" ? dom.window.HTMLTextAreaElement.prototype : target.tagName === "SELECT" ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(target, value);
    target.dispatchEvent(new dom.window.Event(target.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  if (target.tagName !== "SELECT") await act(async () => target.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true })));
  await flush();
}
const pageRow = (title) => [...document.querySelectorAll("button.e-page")].find((node) => node.querySelector(".e-page-name")?.textContent === title);
const canvas = () => document.querySelector('iframe[title="ページのライブキャンバス"]');
const rendered = (id) => canvas().contentDocument.querySelector(`[data-nw-node="${id}"]`);
const canvasNodeValue = (id, name) => rendered(id)?.style.getPropertyValue(name) ?? "";
const canvasTokenValue = (name) => [...canvas().contentDocument.querySelectorAll("[data-nw-scope]")].map((node) => node.style.getPropertyValue(`--nw-${name}`)).find(Boolean) ?? "";
async function loadCanvas() { const frame = canvas(); assert.ok(frame); await act(async () => frame.dispatchEvent(new dom.window.Event("load"))); await flush(); }
async function canvasEvent(id, type) {
  const frame = canvas(), element = rendered(id); assert.ok(element, id);
  await act(async () => element.dispatchEvent(new frame.contentWindow.MouseEvent(type, { bubbles: true, cancelable: true }))); await flush();
}
// jsdom には DragEvent が無いため、React が読む dataTransfer だけを持つイベントを送る。
async function drag(target, type, win = dom.window) {
  const event = new win.MouseEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { effectAllowed: "", dropEffect: "", setData() {}, getData: () => "" } });
  await act(async () => target.dispatchEvent(event)); await flush();
}
const card = (name) => document.querySelector(`article.e-part-card[aria-label="${name}"]`);
const siteCard = (name) => document.querySelector(`article.e-site-component[aria-label="${name}"]`);
const cardNames = () => [...document.querySelectorAll("article.e-part-card:not(.e-site-component)")].map((node) => node.getAttribute("aria-label"));
const dialog = () => document.querySelector('[role="dialog"]');
const openPanel = () => click(document.querySelector('nav[aria-label="編集ツール"] button[title="コンポーネント"]'));
async function openPage(title) { await click(document.querySelector('nav[aria-label="編集ツール"] button[title="ページ"]')); await click(pageRow(title)); await openPanel(); }
const text = () => document.body.textContent;
const status = () => document.querySelector(".e-status").textContent;
const right = () => document.querySelector('[aria-label="インスペクタ"]');
const stateSelect = () => right().querySelector('select[aria-label="状態"]');
const canvasExtra = () => [...canvas().contentDocument.querySelectorAll("style")].at(-1).textContent;

async function setup(options = {}) {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  const calls = { order: [], reads: [], saves: [], prepares: [], releases: [], libraryReads: [], librarySaves: [], usage: [] };
  let stored = structuredClone(options.document ?? page()), version = "v1", storedLibrary = structuredClone(options.library ?? library()), libraryVersion = 1;
  const components = {
    readLibrary: async (siteId) => {
      calls.order.push("readLibrary"); calls.libraryReads.push(siteId);
      const custom = options.readLibrary && await options.readLibrary(siteId);
      if (custom) return custom;
      return { library: structuredClone(storedLibrary), version: `lib-${libraryVersion}` };
    },
    saveLibrary: async (request) => {
      calls.order.push("saveLibrary"); calls.librarySaves.push(structuredClone(request));
      const custom = options.saveLibrary && await options.saveLibrary(request);
      if (custom) return custom;
      storedLibrary = { ...structuredClone(request.library), revision: storedLibrary.revision + 1 }; libraryVersion++;
      return { status: "saved", version: `lib-${libraryVersion}`, revision: storedLibrary.revision };
    },
    listUsage: async (siteId) => { calls.usage.push(siteId); if (options.listUsage) return options.listUsage(); return defaultUsage(); }
  };
  const adapter = {
    listSites: async () => [{ id: "demo", name: "デモサイト", domains: ["https://example.test"] }],
    listPages: async () => {
      calls.order.push("listPages");
      return [{ siteId: "demo", pageId: "home", locale: "ja-JP", title: "ホーム" }, { siteId: "demo", pageId: "other", locale: "ja-JP", title: "別ページ" }, { siteId: "demo", pageId: "chrome", locale: "ja-JP", title: "サイトの共通枠", kind: "shared" }];
    },
    readDocument: async (request) => { calls.order.push("readDocument"); calls.reads.push(structuredClone(request)); return { document: { ...structuredClone(stored), pageId: request.pageId }, version, releases: [{ revision: 1, label: "最初の公開" }], ...(options.readOnly ? { readOnly: options.readOnly } : {}), ...(options.locks ? { locks: options.locks } : {}) }; },
    saveDraft: async (request) => {
      calls.order.push("saveDraft"); calls.saves.push(structuredClone(request));
      const custom = options.saveDraft && await options.saveDraft(request);
      if (custom) return custom;
      stored = { ...structuredClone(request.document), revision: stored.revision + 1 }; version = `v${Number(version.slice(1)) + 1}`; return { status: "saved", version, revision: stored.revision };
    },
    prepareRelease: async (request) => { calls.prepares.push(structuredClone(request)); return { ...request, confirmationToken: "reviewed-token", domain: "https://example.test", changes: [] }; },
    release: async (request) => { calls.releases.push(structuredClone(request)); return { status: "released", snapshot: { document: stored, version: "released-v3" } }; },
    ...(options.components === false ? {} : { components }), ...options.adapter
  };
  await act(async () => root.render(createElement(PageEditor, { adapter, ...(options.blocks ? { blocks: options.blocks } : {}), ...(options.insertableBlocks ? { insertableBlocks: options.insertableBlocks } : {}), ...options.props })));
  for (let attempt = 0; attempt < 5 && !canvas(); attempt++) await flush();
  if (canvas()) await loadCanvas();
  // ほかのスタッフがコンポーネントライブラリを保存した状態を作る。
  const host = { saveRemotely: (update) => { storedLibrary = update(structuredClone(storedLibrary)); libraryVersion++; } };
  return { calls, adapter, host, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}
const memoryStorage = () => {
  const data = new Map();
  return { data, get length() { return data.size; }, key: (index) => [...data.keys()][index] ?? null, getItem: (key) => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => { data.set(key, String(value)); }, removeItem: (key) => { data.delete(key); } };
};
const libraryBanner = () => document.querySelector('[aria-label="端末に残っていたコンポーネントの変更"]');
const withComponent = (id, update) => (source) => ({ ...source, components: source.components.map((component) => component.id === id ? update(component) : component) });
async function renameCard(from, to) { await click(button("名前を変更", card(from))); await change(input("コンポーネント名", dialog()), to); await click(button("変更する", dialog())); }
const twoSites = {
  listSites: async () => [{ id: "demo", name: "デモサイト", domains: ["https://example.test"] }, { id: "other", name: "別サイト", domains: ["https://other.example.test"] }],
  listPages: async (siteId) => siteId === "demo" ? [{ siteId: "demo", pageId: "home", locale: "ja-JP", title: "ホーム" }] : []
};
const otherSiteLibrary = (siteId) => siteId === "other" ? { library: { ...library(), siteId: "other" }, version: "other-1" } : undefined;

test("shared documents stay out of pages and remain editable as site components without a component adapter", async () => {
  const app = await setup({ components: false, document: fixture });
  try {
    assert.deepEqual(app.calls.order, ["listPages", "readDocument"]);
    assert.equal(pageRow("サイトの共通枠"), undefined);
    await openPanel();
    const panel = document.querySelector('section[aria-label="コンポーネント"]');
    assert.deepEqual([...panel.querySelectorAll("h3")].map((node) => node.textContent), ["サイト全体", "業務ブロック"]);
    assert.ok(siteCard("サイトの共通枠"));
    assert.equal(document.querySelector('input[aria-label="コンポーネントを検索"]')?.placeholder, "名前で検索");
    await click(button("コンポーネントを編集", siteCard("サイトの共通枠"))); await loadCanvas();
    assert.ok(document.querySelector(".e-part-banner").textContent.includes("サイト全体のコンポーネント「サイトの共通枠」を編集中"));
    assert.ok(text().includes("公開すると、このコンポーネントを使用するページに反映されます"));
    assert.ok(!text().includes("キャンバスまたはレイヤーで要素を選択して編集します"));
    await click("h1 · heading"); await change(input("テキスト"), "共通ヘッダー"); await click("下書き保存");
    assert.deepEqual(app.calls.saves[0].target, target("chrome"));
    await click("section · hero");
    assert.equal(button("コンポーネントにする"), undefined);
    assert.equal(document.querySelector(".e-hold"), null); assert.equal(button("公開").getAttribute("title"), "公開前に対象と差分を確認");
    await click("公開"); assert.equal(Object.hasOwn(app.calls.prepares[0], "componentsVersion"), false);
  } finally { await app.cleanup(); }
});

test("localized component navigation keeps host page kinds and returns to the original page", async () => {
  const reads = [];
  const config = { schemaVersion: 1, siteId: "demo", sourceLocale: "ja", defaultLocale: "ja", enabledLocales: ["ja", "en"],
    documentLocales: { ja: "ja-JP", en: "en-US" }, glossaryVersion: "g1", contextVersion: "c1" };
  const pageEntries = [
    { siteId: "demo", pageId: "home", title: "ホーム", locales: { ja: { state: "source" }, en: { state: "missing" } } },
    { siteId: "demo", pageId: "other", title: "別ページ", locales: { ja: { state: "source" }, en: { state: "missing" } } },
    { siteId: "demo", pageId: "chrome", title: "サイトの共通枠", locales: { ja: { state: "source" }, en: { state: "missing" } } }
  ];
  const app = await setup({ components: false, document: fixture, adapter: {
    readDocument: async (request) => { reads.push(structuredClone(request)); return { document: { ...structuredClone(fixture), pageId: request.pageId, locale: request.locale }, version: "v1" }; },
    localization: {
      readSite: async () => ({ config, pages: pageEntries, version: "site-v1" }),
      readPage: async (request) => {
        const sourceDocument = { ...structuredClone(fixture), pageId: request.pageId, locale: "ja-JP" };
        const collection = await collectLocalizationUnits(config, sourceDocument, "en");
        return { sourceDocument, sourceVersion: "v1", overlay: createLocalizationOverlay(collection), version: "loc-v1" };
      }
    }
  } });
  try {
    assert.equal(pageRow("サイトの共通枠"), undefined);
    await openPage("別ページ");
    assert.ok(siteCard("サイトの共通枠"));
    await click("English");
    assert.ok(siteCard("サイトの共通枠"));
    await click(button("コンポーネントを編集", siteCard("サイトの共通枠")));
    assert.ok(document.querySelector(".e-part-banner")?.textContent.includes("サイトの共通枠"));
    await click("ページに戻る");
    assert.deepEqual(reads.at(-1), { siteId: "demo", pageId: "other", locale: "en-US" });
    assert.equal(document.querySelector('.e-project-context .e-crumb-page')?.textContent, "別ページ");
  } finally { await app.cleanup(); }
});

test("the library and page list are ready before the panel sorts, searches and summarizes usage", async () => {
  const app = await setup();
  try {
    assert.deepEqual(app.calls.order.slice(0, 3), ["readLibrary", "listPages", "readDocument"]); assert.deepEqual(app.calls.usage, ["demo"]);
    await openLayers();
    assert.ok(layerButton("サイトヘッダー"), "instance layers show the component name");
    assert.equal(rendered("top_nav--n2").textContent, "ホーム");
    await openPanel();
    assert.deepEqual([...document.querySelectorAll('section[aria-label="コンポーネント"] h3')].map((node) => node.textContent), ["サイト全体", "再利用", "業務ブロック"]);
    assert.ok(siteCard("サイトの共通枠"));
    assert.deepEqual(cardNames(), ["サイトヘッダー", "セクション見出し", "予備の帯"]);
    assert.ok(card("サイトヘッダー").textContent.includes("ナビゲーション · 3件で使用"));
    assert.ok(card("セクション見出し").textContent.includes("セクション · 1件で使用"));
    assert.ok(card("予備の帯").textContent.includes("パーツ · 未使用"));
    const thumbnail = card("サイトヘッダー").querySelector("iframe");
    assert.equal(thumbnail.getAttribute("aria-hidden"), "true"); assert.equal(thumbnail.getAttribute("tabindex"), "-1"); assert.equal(thumbnail.getAttribute("sandbox"), "allow-same-origin");
    await act(async () => thumbnail.dispatchEvent(new dom.window.Event("load"))); await flush();
    assert.ok(thumbnail.contentDocument.body.textContent.includes("紹介"));
    const search = document.querySelector('input[type="search"][aria-label="コンポーネントを検索"]');
    assert.equal(search.placeholder, "名前で検索");
    await change(search, "見出し"); assert.deepEqual(cardNames(), ["セクション見出し"]);
    await change(search, "ヘッダー"); assert.deepEqual(cardNames(), ["サイトヘッダー"]);
    await change(search, "存在しない"); assert.deepEqual(cardNames(), []); assert.ok(text().includes("「存在しない」に一致する再利用コンポーネントはありません。"));
  } finally { await app.cleanup(); }
});

test("component library and page catalog load in parallel before the first page document", async () => {
  let resolveLibrary, resolvePages;
  const libraryRead = new Promise((resolve) => { resolveLibrary = resolve; });
  const pagesRead = new Promise((resolve) => { resolvePages = resolve; });
  let libraryStarted = false, pagesStarted = false;
  const app = await setup({
    readLibrary: () => { libraryStarted = true; return libraryRead; },
    adapter: { listPages: () => { pagesStarted = true; return pagesRead; } }
  });
  try {
    assert.equal(libraryStarted, true);
    assert.equal(pagesStarted, true, "the catalog request should not wait for the library response");
    assert.equal(app.calls.reads.length, 0, "page documents still wait for both required inputs");
    resolvePages([{ siteId: "demo", pageId: "home", locale: "ja-JP", title: "ホーム" }]);
    await flush();
    assert.equal(app.calls.reads.length, 0, "the editor must wait for component validation data");
    resolveLibrary({ library: library(), version: "lib-1" });
    await waitFor(() => !!canvas(), "initial page document after parallel catalog reads");
    await loadCanvas();
    assert.equal(app.calls.reads.length, 1);
  } finally { await app.cleanup(); }
});

test("opening an instance node chooses its inspector tab from the destination component", async () => {
  const app = await setup();
  try {
    await openPage("ホーム"); await canvasEvent("top_nav--n3", "dblclick");
    assert.ok(document.querySelector(".e-part-banner")?.textContent.includes("サイトヘッダー"));
    assert.equal(document.querySelector('.e-inspector-tabs [role="tab"][aria-selected="true"]')?.textContent, "テキスト");
  } finally { await app.cleanup(); }
});

test("dirty page and site-component navigation uses the existing guard and saves each document target", async () => {
  const app = await setup();
  try {
    await change(input("ページタイトル"), "保存するホーム"); await openPanel();
    await click(button("コンポーネントを編集", siteCard("サイトの共通枠")));
    assert.equal(dialog()?.getAttribute("aria-label"), "未保存の変更"); await click(button("保存して移動", dialog())); await flush(); await loadCanvas();
    assert.deepEqual(app.calls.saves[0].target, target("home")); assert.deepEqual(app.calls.reads.at(-1), target("chrome"));
    assert.ok(document.querySelector(".e-part-banner").textContent.includes("サイト全体のコンポーネント"));
    await click("h1 · heading"); await change(input("テキスト"), "保存するサイトヘッダー");
    await click(button("ページに戻る", document.querySelector(".e-part-banner")));
    assert.equal(dialog()?.getAttribute("aria-label"), "未保存の変更"); await click(button("保存して移動", dialog())); await flush(); await loadCanvas();
    assert.deepEqual(app.calls.saves[1].target, target("chrome")); assert.deepEqual(app.calls.reads.at(-1), target("home"));
    assert.equal(pageRow("ホーム").getAttribute("aria-current"), "page");
  } finally { await app.cleanup(); }
});

test("switching from a site component to a reusable master shows only the active editor and returns safely", async () => {
  const app = await setup();
  try {
    await openPage("別ページ");
    await openPanel(); await click(button("コンポーネントを編集", siteCard("サイトの共通枠"))); await loadCanvas();
    await click(button("コンポーネントを編集", card("セクション見出し"))); await loadCanvas();
    assert.equal(document.querySelectorAll(".e-part-banner").length, 1);
    assert.ok(document.querySelector(".e-part-banner").textContent.includes("セクション見出し"));
    assert.equal(right().querySelector('h2')?.textContent.includes("コンポーネント本体"), true);
    assert.equal(right().textContent.includes("保存先"), false);
    assert.equal(button("コンポーネントを編集", siteCard("サイトの共通枠")).disabled, false);
    await click(button("コンポーネントを編集", siteCard("サイトの共通枠"))); await loadCanvas();
    assert.equal(document.querySelectorAll(".e-part-banner").length, 1);
    assert.ok(document.querySelector(".e-part-banner").textContent.includes("サイトの共通枠"));
    await click(button("ページに戻る", document.querySelector(".e-part-banner"))); await loadCanvas();
    assert.equal(document.querySelector(".e-part-banner"), null);
    assert.deepEqual(app.calls.reads.at(-1), target("other"));
    assert.equal(app.calls.saves.length, 0);
    assert.equal(app.calls.librarySaves.length, 0);
  } finally { await app.cleanup(); }
});

test("site components keep their own read-only policy", async () => {
  const policy = { reason: "サイト共通ナビは管理画面が管理します。" };
  const app = await setup({ components: false, document: fixture, adapter: {
    readDocument: async (request) => ({ document: { ...structuredClone(fixture), pageId: request.pageId }, version: "v1", releases: [], ...(request.pageId === "chrome" ? { readOnly: policy } : {}) })
  } });
  try {
    await openPanel(); await click(button("コンポーネントを編集", siteCard("サイトの共通枠"))); await flush(); await loadCanvas();
    assert.ok(text().includes("コンポーネント（読み取り専用）")); assert.ok(text().includes(policy.reason));
    await click("h1 · heading"); assert.equal(input("テキスト").disabled, true); assert.equal(button("下書き保存").disabled, true);
  } finally { await app.cleanup(); }
});

test("配置 adds an instance to the page draft without saving the library", async () => {
  const app = await setup();
  try {
    await openPanel(); await click(button("配置", card("予備の帯")));
    assert.ok(rendered("node_1--n2"), "the placed instance renders resolved");
    assert.ok(card("予備の帯").textContent.includes("1件で使用"));
    assert.equal(button("削除", card("予備の帯")).disabled, true);
    await click("下書き保存");
    assert.equal(app.calls.librarySaves.length, 0);
    const saved = app.calls.saves[0].document;
    assert.deepEqual(saved.body.at(-1), { type: "instance", id: "node_1", component: "spare" });
    assert.doesNotThrow(() => parsePageDocument(saved, {}, { components: parseComponentLibrary(library()) }));
  } finally { await app.cleanup(); }
});

test("コンポーネントにする registers the selection and saves the library before the page", async () => {
  const app = await setup();
  try {
    await click("section · hero"); await editorTab("設定"); assert.ok(!text().includes("選んだ要素を再利用コンポーネントに登録し、ほかのページでも使えるようにします。"));
    await click("コンポーネントにする");
    assert.equal(dialog().getAttribute("aria-label"), "コンポーネントにする"); assert.equal(input("種類", dialog()).value, "section");
    await click(button("登録する", dialog())); assert.ok(dialog().textContent.includes("コンポーネント名を入力してください。"));
    await change(input("コンポーネント名", dialog()), "サイトヘッダー"); await click(button("登録する", dialog()));
    assert.ok(dialog().textContent.includes("同じ名前のコンポーネントがあります。"));
    await change(input("コンポーネント名", dialog()), "紹介セクション"); await click(button("登録する", dialog()));
    assert.equal(dialog(), null);
    assert.ok(layerButton("紹介セクション")); assert.ok(text().includes("ページごとに変えられる値はありません。"));
    assert.equal(rendered("hero--n2").textContent, "海のそばで過ごす");
    assert.equal(button("公開").disabled, true);
    await click("下書き保存");
    assert.deepEqual(app.calls.order.filter((call) => call.startsWith("save")), ["saveLibrary", "saveDraft"]);
    assert.equal(app.calls.librarySaves[0].expectedVersion, "lib-1"); assert.equal(app.calls.librarySaves[0].siteId, "demo");
    const sent = parseComponentLibrary(app.calls.librarySaves[0].library), created = sent.components.find((component) => component.name === "紹介セクション");
    assert.deepEqual([created.kind, created.version, created.root.id, created.root.tag], ["section", 1, "n1", "section"]);
    const draft = parsePageDocument(app.calls.saves[0].document, {}, { components: sent });
    assert.deepEqual(draft.body[1], { type: "instance", id: "hero", component: created.id });
    assert.equal(button("下書き保存").disabled, true); assert.equal(button("公開").disabled, false);
    // コンポーネントとページの履歴は別。ページが使うコンポーネントを消す取り消しは止め、ページ側を戻した後ならコンポーネントも戻せる。
    await openPanel(); await click(button("コンポーネントを編集", card("紹介セクション"))); await loadCanvas();
    await click("元に戻す"); assert.ok(text().includes("コンポーネントとページの内容が合わなくなるため、この操作はできません。")); assert.ok(card("紹介セクション"));
    await click(button("ページに戻る", document.querySelector(".e-part-banner"))); await loadCanvas();
    await click("元に戻す"); assert.ok(button("section · hero"));
    await click(button("コンポーネントを編集", card("紹介セクション"))); await loadCanvas();
    await click("元に戻す"); assert.equal(card("紹介セクション"), null); assert.equal(document.querySelector(".e-part-banner"), null, "the removed master leaves component mode");
  } finally { await app.cleanup(); }
});

test("名前に非対応の部品保存先は名前付きページ要素の登録前に拒否する", async () => {
  const documentWithNamedHero = structuredClone(fixture);
  documentWithNamedHero.body.find((node) => node.type === "element" && node.id === "hero").name = "名前付きヒーロー";
  const app = await setup({ document: documentWithNamedHero });
  try {
    await click("section · hero"); await click("コンポーネントにする");
    await change(input("コンポーネント名", dialog()), "名前付き部品"); await click(button("登録する", dialog()));
    assert.ok(dialog().textContent.includes("コンポーネントの保存先は要素の名前に対応していません"));
    assert.equal(app.calls.librarySaves.length, 0); assert.equal(app.calls.saves.length, 0);
    assert.equal(button("下書き保存").disabled, true); assert.equal(button("元に戻す").disabled, true);
    assert.ok(document.querySelector('[data-node-id="hero"] button.e-layer'));
  } finally { await app.cleanup(); }
});

test("master edits reach the page instance, history and banner, and bump the saved version", async () => {
  const app = await setup();
  try {
    await openPanel(); await click(button("コンポーネントを編集", card("サイトヘッダー"))); await loadCanvas();
    assert.equal(document.querySelector(".e-part-banner [role=status]").textContent, "◇ コンポーネント「サイトヘッダー」を編集中 · 保存後、使用するページには各ページの次回公開時に反映されます");
    assert.ok(card("サイトヘッダー").textContent.includes("編集中")); assert.equal(button("公開").disabled, true);
    assert.ok(text().includes("コンポーネント本体")); assert.ok(text().includes("サイトの共通枠サイト全体")); assert.ok(text().includes("別ページテンプレート")); assert.ok(text().includes("ホームページ（編集中・未保存を含む）"));
    await click("a · n2"); await change(input("テキスト"), "トップ");
    assert.equal(rendered("n2").textContent, "トップ"); assert.equal(document.querySelector(".e-status").textContent, "未保存の変更あり");
    await click("元に戻す"); assert.equal(rendered("n2").textContent, "ホーム");
    await click("やり直す"); assert.equal(rendered("n2").textContent, "トップ");
    await click(button("ページに戻る", document.querySelector(".e-part-banner"))); await loadCanvas();
    assert.equal(document.querySelector(".e-part-banner"), null);
    assert.equal(rendered("top_nav--n2").textContent, "トップ");
    assert.equal(button("公開").disabled, true); assert.equal(document.querySelector(".e-hold").textContent, "コンポーネントの変更を保存してから公開を確認してください。");
    await click("下書き保存");
    assert.equal(app.calls.saves.length, 0, "an unchanged page is not saved");
    const sent = app.calls.librarySaves[0].library;
    assert.deepEqual(sent.components.map(({ id, version }) => [id, version]), [["spare", 1], ["section_heading", 1], ["site_header", 2]]);
    assert.equal(sent.components.at(-1).root.children[0].children[0].text, "トップ");
    assert.equal(button("下書き保存").disabled, true); assert.equal(button("公開").disabled, false); assert.deepEqual(app.calls.usage, ["demo", "demo"]);
    // ダブルクリックで、インスタンス内の対応するノードを選んだ状態でコンポーネントの編集を開く。
    await canvasEvent("top_nav--n3", "click"); await editorTab("設定"); assert.equal(input("2つ目のリンク")?.value, "紹介");
    await canvasEvent("top_nav--n3", "dblclick"); await loadCanvas();
    assert.ok(document.querySelector(".e-part-banner")); assert.equal(document.querySelector('.e-inspector-tabs [role="tab"][aria-selected="true"]')?.textContent, "テキスト"); assert.equal(input("テキスト")?.value, "紹介");
  } finally { await app.cleanup(); }
});

test("a read-only source document keeps the canonical shared-component editor writable", async () => {
  const app = await setup({ readOnly: { reason: "原文は業務編集画面が正本です。", editUrl: "/staff/business/public-text/home" } });
  try {
    assert.equal(input("ページタイトル").disabled, true);
    await openPanel();
    assert.equal(button("配置", card("予備の帯")).disabled, true, "page insertion remains blocked");
    await click(button("コンポーネントを編集", card("サイトヘッダー"))); await loadCanvas();
    await click("a · n2");
    assert.equal(input("テキスト").disabled, false, "the separate component master keeps its own authority");
    await change(input("テキスト"), "共通トップ"); await click("下書き保存");
    assert.equal(app.calls.librarySaves.length, 1); assert.equal(app.calls.saves.length, 0);
    assert.equal(app.calls.librarySaves[0].library.components.find((component) => component.id === "site_header").root.children[0].children[0].text, "共通トップ");
  } finally { await app.cleanup(); }
});

test("master public props and settings are edited in component mode", async () => {
  const app = await setup();
  try {
    await openPanel(); await click(button("コンポーネントを編集", card("セクション見出し"))); await loadCanvas();
    assert.ok(text().includes("別ページテンプレート")); assert.equal(input("種類").value, "section");
    await change(input("種類"), "part"); await change(input("コンポーネント名"), "小見出し");
    assert.ok(document.querySelector(".e-part-banner").textContent.includes("「小見出し」"));
    await click(document.querySelector('button[aria-label="「見出しの文字」の公開をやめる"]'));
    await click("h2 · n1"); await editorTab("設定");
    const checkbox = [...document.querySelectorAll("label.e-check")].find((label) => label.textContent === "ページごとに変えられるようにする（文字）").querySelector("input");
    assert.equal(checkbox.checked, false);
    await click(checkbox); assert.equal(input("値の名前（文字）").value, "文字");
    await change(input("値の名前（文字）"), "見出し");
    await click("下書き保存");
    const saved = app.calls.librarySaves[0].library.components.find((component) => component.id === "section_heading");
    assert.deepEqual([saved.name, saved.kind, saved.version], ["小見出し", "part", 2]);
    assert.deepEqual(saved.props, { n1_text: { label: "見出し", node: "n1", field: "text" } });
  } finally { await app.cleanup(); }
});

test("page values override public props, can return to the master value and stale values are cleaned", async () => {
  const app = await setup({ document: page({ props: { oldLabel: "旧" } }) });
  try {
    await click("◇ サイトヘッダー");
    assert.ok(text().includes("配置したコンポーネント · ナビゲーション · 3件で使用")); assert.ok(!text().includes("外枠の見た目はこのページだけに適用されます。"));
    assert.equal(input("2つ目のリンク").value, "紹介"); assert.ok(text().includes("コンポーネント本体の値を使用中"));
    await change(input("2つ目のリンク"), "会社概要");
    assert.equal(rendered("top_nav--n3").textContent, "会社概要"); assert.ok(text().includes("このページだけの値"));
    await click("コンポーネント本体の値に戻す"); assert.equal(rendered("top_nav--n3").textContent, "紹介"); assert.ok(text().includes("コンポーネント本体の値を使用中"));
    await change(input("2つ目のリンク"), "会社概要"); await change(input("2つ目のリンク"), "紹介");
    assert.ok(text().includes("コンポーネント本体の値を使用中"), "a value equal to the master removes the override");
    assert.ok(text().includes("コンポーネントの更新で使われなくなった値が1件あります。"));
    await click("整理する"); assert.ok(!text().includes("使われなくなった値"));
    await change(input("2つ目のリンク"), "会社概要"); await click("下書き保存");
    assert.deepEqual(app.calls.saves[0].document.body[0], { type: "instance", id: "top_nav", component: "site_header", props: { secondLabel: "会社概要" } });
    await click("元に戻す"); await click("元に戻す"); await click("◇ サイトヘッダー");
    assert.ok(text().includes("コンポーネントの更新で使われなくなった値が1件あります。"), "cleaning stale values was one history step");
  } finally { await app.cleanup(); }
});

test("canvas drag and drop moves an instance as one block and never drops inside it", async () => {
  const app = await setup();
  try {
    await canvasEvent("top_nav--n2", "click");
    assert.equal(rendered("top_nav").getAttribute("draggable"), "true"); assert.equal(rendered("top_nav--n2").getAttribute("draggable"), null);
    const win = canvas().contentWindow;
    await drag(rendered("top_nav--n2"), "dragstart", win); await drag(rendered("lead"), "dragover", win); await drag(rendered("lead"), "drop", win);
    await openLayers(); assert.ok(layerButton("サイトヘッダー").getAttribute("aria-pressed") === "true", "the moved instance stays selected");
    const palette = [...document.querySelectorAll('section[aria-label="要素を追加"] button')].find((node) => node.textContent.endsWith("テキスト"));
    await drag(palette, "dragstart"); await drag(rendered("top_nav--n3"), "dragover", win); await drag(rendered("top_nav--n3"), "drop", win);
    await click("下書き保存");
    const saved = app.calls.saves[0].document, hero = saved.body.find((node) => node.id === "hero");
    assert.deepEqual(hero.children.map((node) => node.id), ["heading", "node_1", "top_nav", "lead", "link"]);
    assert.equal(hero.children[1].tag, "p", "a drop on a node inside the instance lands before the instance");
  } finally { await app.cleanup(); }
});

test("コンポーネントを解除 asks for confirmation and saves an element with the instance id", async () => {
  const app = await setup();
  try {
    await click("◇ サイトヘッダー"); await click("コンポーネントを解除");
    assert.equal(dialog().getAttribute("aria-label"), "コンポーネントを解除");
    assert.ok(dialog().textContent.includes("この箇所は通常の要素になり、今後はコンポーネント本体の変更を受けません。ページごとの値と外枠の見た目はそのまま残ります。"));
    await click(button("キャンセル", dialog())); assert.equal(dialog(), null); assert.ok(layerButton("サイトヘッダー"));
    await click("コンポーネントを解除"); await click(button("解除する", dialog()));
    assert.ok(button("nav · top_nav")); assert.equal(rendered("top_nav").tagName, "NAV");
    await click("下書き保存");
    const saved = app.calls.saves[0].document.body[0];
    assert.deepEqual([saved.type, saved.id, saved.tag], ["element", "top_nav", "nav"]); assert.equal(app.calls.librarySaves.length, 0);
  } finally { await app.cleanup(); }
});

test("library save conflicts and failures keep both edits and skip the page save", async () => {
  let mode = "conflict";
  const app = await setup({ saveLibrary: async () => { if (mode === "throw409") throw { status: 409 }; if (mode === "throw") throw new Error("offline"); return { status: "conflict" }; } });
  try {
    await openPanel(); await click(button("名前を変更", card("予備の帯")));
    assert.equal(dialog().getAttribute("aria-label"), "名前を変更"); assert.equal(input("コンポーネント名", dialog()).value, "予備の帯");
    await change(input("コンポーネント名", dialog()), "予備の帯 改"); await click(button("変更する", dialog()));
    assert.ok(card("予備の帯 改")); assert.equal(document.querySelector(".e-status").textContent, "未保存の変更あり");
    await change(input("ページタイトル"), "保持するタイトル");
    await click("下書き保存");
    assert.ok(text().includes("コンポーネントの保存が競合しました（409）。ほかの保存でコンポーネントが更新されています。コンポーネントとページの変更は保持しています。「コンポーネントを読み直す」で最新の内容を読み込んでください。"));
    assert.equal(status(), "コンポーネントが競合しています");
    mode = "throw409"; await click("下書き保存"); assert.ok(text().includes("コンポーネントの保存が競合しました（409）")); assert.equal(status(), "コンポーネントが競合しています");
    mode = "throw"; await click("下書き保存"); assert.ok(text().includes("コンポーネントを保存できませんでした。コンポーネントとページの変更を保持しています。時間をおいて再試行してください。"));
    assert.equal(app.calls.saves.length, 0); assert.equal(app.calls.librarySaves.length, 3);
    assert.ok(app.calls.librarySaves.every((request) => request.expectedVersion === "lib-1"));
    assert.equal(input("ページタイトル").value, "保持するタイトル"); assert.ok(card("予備の帯 改")); assert.equal(button("下書き保存").disabled, false);
  } finally { await app.cleanup(); }
});

test("release requests bind componentsVersion and publishing waits for saved components", async () => {
  const app = await setup();
  try {
    await click("公開"); assert.equal(app.calls.prepares[0].componentsVersion, "lib-1");
    const affected = dialog().querySelector(".e-affected");
    assert.ok(affected.textContent.includes("影響するコンポーネント・ページ・サイト設定")); assert.ok(affected.textContent.includes("コンポーネントサイトヘッダーこのページで1か所に配置"));
    await click("編集に戻る");
    await openPanel(); await click(button("複製", card("予備の帯"))); assert.ok(card("予備の帯 のコピー"));
    assert.equal(button("公開").disabled, true); assert.equal(button("戻す内容を確認").disabled, true);
    assert.equal(document.querySelector(".e-hold").textContent, "コンポーネントの変更を保存してから公開を確認してください。");
    await click("下書き保存"); assert.equal(button("公開").disabled, false);
    await click("公開"); assert.equal(app.calls.prepares[1].componentsVersion, "lib-2");
    await act(async () => dialog().querySelector('input[type="checkbox"]').click()); await click("この内容を公開");
    assert.equal(app.calls.releases[0].componentsVersion, "lib-2");
    await click(button("複製", card("予備の帯")));
    await openPage("別ページ");
    assert.equal(dialog(), null, "page switches keep unsaved components without asking");
    assert.equal(app.calls.reads.at(-1).pageId, "other");
    assert.ok(card("予備の帯 のコピー 2")); assert.equal(app.calls.libraryReads.length, 1); assert.equal(document.querySelector(".e-status").textContent, "未保存の変更あり");
  } finally { await app.cleanup(); }
});

test("削除 stays disabled while a component is used and removes unused ones after confirmation", async () => {
  const app = await setup();
  try {
    await openPanel();
    for (const name of ["サイトヘッダー", "セクション見出し"]) { assert.equal(button("削除", card(name)).disabled, true); assert.ok(card(name).textContent.includes("使用中のため削除できません")); }
    await click(button("削除", card("予備の帯")));
    assert.equal(dialog().getAttribute("aria-label"), "コンポーネントを削除"); assert.ok(dialog().textContent.includes("「予備の帯」を削除します。この操作は保存すると確定します。"));
    assert.equal(button("削除する", dialog()).className, "e-danger");
    await click(button("削除する", dialog())); assert.equal(card("予備の帯"), null);
    await click("下書き保存");
    assert.deepEqual(app.calls.librarySaves[0].library.components.map((component) => component.id), ["section_heading", "site_header"]);
  } finally { await app.cleanup(); }
  const unknown = await setup({ listUsage: async () => { throw new Error("offline"); } });
  try {
    await openPanel();
    assert.ok(card("予備の帯").textContent.includes("使用状況を取得できません"));
    assert.equal(button("削除", card("予備の帯")).disabled, true); assert.ok(card("予備の帯").textContent.includes("使用状況を確認できないため削除できません"));
  } finally { await unknown.cleanup(); }
});

test("insertableBlocks restrictions disable 配置 for components containing other blocks", async () => {
  const blocks = { Notice: { label: "お知らせ", props: { heading: { type: "string", required: true } }, component: ({ heading }) => createElement("p", null, heading) } };
  const notice = { id: "notice_box", name: "お知らせ枠", kind: "section", version: 1, root: { type: "element", id: "n1", tag: "section", children: [{ type: "component", id: "n2", block: "Notice", props: { heading: "お知らせ" } }] } };
  const app = await setup({ blocks, insertableBlocks: [], library: { ...library(), components: [...library().components, notice] } });
  try {
    await openPanel();
    assert.equal(button("配置", card("お知らせ枠")).disabled, true);
    assert.ok(card("お知らせ枠").textContent.includes("追加が許可されていない業務ブロックを含むため配置できません"));
    assert.equal(button("配置", card("予備の帯")).disabled, false);
    const panel = document.querySelector('section[aria-label="コンポーネント"]');
    assert.deepEqual([...panel.querySelectorAll("h3")].map((node) => node.textContent), ["サイト全体", "再利用", "業務ブロック"]);
  } finally { await app.cleanup(); }
});

test("a failed library read shows a notice and still loads pages without components", async () => {
  const app = await setup({ document: fixture, readLibrary: async () => { throw new Error("offline"); } });
  try {
    assert.ok(text().includes("再利用コンポーネントを読み込めませんでした。配置済みのページは表示できない場合があります。"));
    assert.deepEqual(app.calls.order, ["readLibrary", "listPages", "readDocument"]); assert.deepEqual(app.calls.usage, []);
    assert.equal(input("ページタイトル").value, fixture.title);
    await click("section · hero"); assert.equal(button("コンポーネントにする"), undefined);
    await click("公開"); assert.equal(Object.hasOwn(app.calls.prepares[0], "componentsVersion"), false);
  } finally { await app.cleanup(); }
});

test("autosave saves changed components before the page and pauses without saving the page after a library failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let fail = false;
  const app = await setup({ props: { autosave: { delayMs: 100 } }, saveLibrary: async () => fail ? { status: "conflict" } : undefined });
  try {
    await openPanel(); await click(button("名前を変更", card("予備の帯"))); await change(input("コンポーネント名", dialog()), "予備の帯 改"); await click(button("変更する", dialog()));
    await change(input("ページタイトル"), "自動保存するタイトル");
    await advance(t, 100);
    await waitFor(() => app.calls.librarySaves.length === 1 && app.calls.saves.length === 1 && status().startsWith("保存済み"), "initial component and page autosave");
    assert.deepEqual(app.calls.order.filter((call) => call.startsWith("save")), ["saveLibrary", "saveDraft"]);
    assert.equal(app.calls.librarySaves[0].trigger, "autosave"); assert.equal(app.calls.saves[0].trigger, "autosave");
    assert.ok(app.calls.librarySaves[0].library.components.some((component) => component.name === "予備の帯 改"));
    assert.ok(status().startsWith("保存済み"));
    await click(button("複製", card("予備の帯 改"))); await advance(t, 100); await waitFor(() => app.calls.librarySaves.length === 2, "component-only autosave");
    assert.equal(app.calls.librarySaves.length, 2, "a component-only change is autosaved"); assert.equal(app.calls.saves.length, 1);
    fail = true;
    await click(button("複製", card("予備の帯 改"))); await change(input("ページタイトル"), "コンポーネントに失敗した後のタイトル"); await advance(t, 100);
    await waitFor(() => app.calls.librarySaves.length === 3 && status() === "コンポーネントが競合しています" && text().includes("コンポーネントの保存が競合しました（409）"), "component library conflict notice");
    assert.equal(app.calls.librarySaves.length, 3); assert.equal(app.calls.saves.length, 1, "the page is not saved after the component library failed");
    assert.equal(status(), "コンポーネントが競合しています"); assert.ok(text().includes("コンポーネントの保存が競合しました（409）"));
    await advance(t, 400); assert.equal(app.calls.librarySaves.length, 3, "autosave pauses after a failure");
  } finally { await app.cleanup(); }
});

test("work recovery restores drafts with instances and keeps drafts the current library cannot resolve", async () => {
  const removed = [], store = (document) => {
    let entry = { target: target("home"), baseVersion: "v1", baseRevision: 1, document, updatedAt: "2026-10-21T01:02:00.000Z" };
    return { read: () => entry, write: (next) => { entry = structuredClone(next); }, remove: (place) => { removed.push(place.pageId); entry = null; } };
  };
  const restorable = await setup({ props: { recovery: store(page({ props: { secondLabel: "端末の値" } })) } });
  try {
    await flush();
    const banner = document.querySelector(".e-recovery"); assert.ok(banner, "the draft with an instance is offered");
    await click(button("復元する", banner));
    assert.equal(rendered("top_nav--n3").textContent, "端末の値"); assert.equal(status(), "未保存の変更あり");
  } finally { await restorable.cleanup(); }
  const missing = page(); missing.body[0].component = "removed_component";
  const unresolved = await setup({ props: { recovery: store(missing) } });
  try {
    await flush();
    assert.equal(document.querySelector(".e-recovery"), null);
    assert.ok(text().includes("端末に残っていた変更がありますが、コンポーネントの現在の内容と合わないため復元できません。"));
    assert.deepEqual(removed, [], "the unresolved draft is kept in the store");
  } finally { await unresolved.cleanup(); }
});

test("version history and the 409 comparison read page documents with instances through the library", async () => {
  let conflicted = true;
  const entry = { id: "rev-1", revision: 1, kind: "draft", createdAt: "2026-10-20T09:00:00.000Z", actor: "デモ編集者" };
  const app = await setup({
    adapter: { listRevisions: async () => ({ entries: [entry] }), readRevision: async () => ({ document: page({ props: { secondLabel: "過去の値" } }) }) },
    saveDraft: async () => conflicted ? { status: "conflict" } : undefined
  });
  try {
    await click("履歴"); await click([...document.querySelectorAll("button.e-version")].find((node) => !node.classList.contains("is-current")));
    await loadCanvas(); assert.equal(rendered("top_nav--n3").textContent, "過去の値");
    await click("キャンセル"); await click("履歴"); await loadCanvas();
    await change(input("ページタイトル"), "競合するタイトル"); await click("下書き保存");
    assert.ok(dialog().textContent.includes("保存内容が競合しています")); assert.ok(!dialog().textContent.includes("最新の内容を取得できませんでした"));
    assert.ok(dialog().querySelector("table.e-diff").textContent.includes("競合するタイトル"));
    conflicted = false;
  } finally { await app.cleanup(); }
});

test("hover styles edit an instance's outer box on the page and nodes inside a component master", async () => {
  const app = await setup();
  try {
    await click("◇ サイトヘッダー"); await editorTab("変形"); await change(stateSelect(), "hover"); await change(input("背景色", right()), "#eef3ef");
    assert.ok(canvasExtra().includes('[data-nw-node="top_nav"]') && canvasExtra().includes("background-color:#eef3ef"), "the hover look is forced on the instance root");
    await change(stateSelect(), "normal");
    await openPanel(); await click(button("コンポーネントを編集", card("サイトヘッダー"))); await loadCanvas();
    await click("a · n2"); await editorTab("変形"); await change(stateSelect(), "hover"); await change(input("文字色", right()), "#ff0000");
    assert.ok(canvasExtra().includes('[data-nw-node="n2"]') && canvasExtra().includes("color:#ff0000"));
    await change(stateSelect(), "normal"); await click(button("ページに戻る", document.querySelector(".e-part-banner"))); await loadCanvas();
    await click("下書き保存");
    assert.deepEqual(app.calls.saves[0].document.body[0].style.states.hover, { backgroundColor: "#eef3ef" });
    assert.deepEqual(app.calls.librarySaves[0].library.components.find((component) => component.id === "site_header").root.children[0].style.states.hover, { color: "#ff0000" });
  } finally { await app.cleanup(); }
});

test("component-only changes are autosaved on a site without pages", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = await setup({ props: { autosave: { delayMs: 100 } }, adapter: { listPages: async () => [] } });
  try {
    await openPanel(); await click(button("名前を変更", card("予備の帯"))); await change(input("コンポーネント名", dialog()), "ページのない帯"); await click(button("変更する", dialog()));
    await advance(t, 100);
    assert.equal(app.calls.librarySaves.length, 1); assert.equal(app.calls.librarySaves[0].trigger, "autosave");
    assert.ok(app.calls.librarySaves[0].library.components.some((component) => component.name === "ページのない帯"));
    assert.equal(app.calls.saves.length, 0);
  } finally { await app.cleanup(); }
});

test("コンポーネントを読み直す reads the latest components after a 409 and asks before discarding unsaved component changes", async () => {
  let conflicted = true;
  const app = await setup({ saveLibrary: async () => conflicted ? { status: "conflict" } : undefined });
  try {
    await openPanel(); await renameCard("予備の帯", "予備の帯 改");
    await change(input("ページタイトル"), "保持するタイトル");
    // ほかの人が先にコンポーネントを保存した。
    app.host.saveRemotely((source) => ({ ...withComponent("section_heading", (component) => ({ ...component, name: "見出し（更新済み）", version: 2 }))(source), revision: source.revision + 1 }));
    await click("下書き保存");
    assert.equal(status(), "コンポーネントが競合しています"); assert.ok(text().includes("「コンポーネントを読み直す」で最新の内容を読み込んでください。"));
    assert.equal(button("再試行"), undefined); assert.equal(button("比較する"), undefined); assert.equal(app.calls.saves.length, 0);
    await click("コンポーネントを読み直す");
    assert.deepEqual(app.calls.libraryReads, ["demo", "demo"]);
    assert.equal(dialog().getAttribute("aria-label"), "コンポーネントを読み直す");
    assert.ok(dialog().textContent.includes("この画面で保存していない次のコンポーネントの変更は破棄されます。"));
    assert.deepEqual([...dialog().querySelectorAll("li")].map((item) => item.textContent), ["予備の帯 改変更"]);
    await click(button("閉じて編集を続ける", dialog()));
    assert.equal(dialog(), null); assert.ok(card("予備の帯 改"), "closing keeps the unsaved change"); assert.equal(status(), "コンポーネントが競合しています");
    await click("コンポーネントを読み直す");
    const discard = button("最新のコンポーネントを読み込む（コンポーネントの変更を破棄）", dialog());
    assert.equal(discard.className, "e-danger"); await click(discard);
    assert.equal(dialog(), null);
    assert.ok(card("見出し（更新済み）")); assert.ok(card("予備の帯")); assert.equal(card("予備の帯 改"), null);
    assert.ok(text().includes("最新のコンポーネントを読み込みました。保存していなかったコンポーネントの変更は破棄しました。"));
    assert.equal(input("ページタイトル").value, "保持するタイトル", "the page draft is kept"); assert.equal(status(), "未保存の変更あり");
    assert.equal(button("コンポーネントを読み直す"), undefined); assert.equal(button("元に戻す").disabled, false, "page edits stay undoable");
    conflicted = false; await click("下書き保存");
    assert.equal(app.calls.librarySaves.length, 1, "the discarded component change is not saved");
    assert.deepEqual(app.calls.saves.map((request) => request.document.title), ["保持するタイトル"]);
  } finally { await app.cleanup(); }
});

test("コンポーネントを読み直す applies the latest components at once when no component change is unsaved", async () => {
  let conflicted = true;
  const app = await setup({ saveLibrary: async () => conflicted ? { status: "conflict" } : undefined });
  try {
    await openPanel(); await renameCard("予備の帯", "予備の帯 改"); await click("下書き保存");
    assert.equal(status(), "コンポーネントが競合しています");
    await renameCard("予備の帯 改", "予備の帯");
    assert.equal(button("下書き保存").disabled, true); assert.equal(status(), "コンポーネントが競合しています", "the outdated base stays reported");
    app.host.saveRemotely((source) => ({ ...withComponent("section_heading", (component) => ({ ...component, name: "見出し（更新済み）", version: 2 }))(source), revision: source.revision + 1 }));
    const usage = app.calls.usage.length;
    await click("コンポーネントを読み直す");
    assert.equal(dialog(), null, "nothing is discarded, so nothing is confirmed");
    assert.ok(card("見出し（更新済み）")); assert.ok(text().includes("最新のコンポーネントを読み込みました。"));
    assert.equal(status(), "保存済み"); assert.equal(app.calls.usage.length, usage + 1, "usage is read again");
    conflicted = false; await renameCard("予備の帯", "予備の帯 改"); await click("下書き保存");
    assert.equal(app.calls.librarySaves.at(-1).expectedVersion, "lib-2", "the next save is based on the version read again");
    assert.ok(status().startsWith("保存済み"));
  } finally { await app.cleanup(); }
});

test("コンポーネントを読み直す keeps the page content when the page uses a discarded or replaced component", async () => {
  let conflicted = true;
  const app = await setup({ saveLibrary: async () => conflicted ? { status: "conflict" } : undefined });
  try {
    await click("section · hero"); await click("コンポーネントにする"); await change(input("コンポーネント名", dialog()), "紹介セクション"); await click(button("登録する", dialog()));
    assert.equal(rendered("hero--n2").textContent, "海のそばで過ごす");
    await click("下書き保存"); assert.equal(status(), "コンポーネントが競合しています");
    // ほかの保存で、手元で追加したコンポーネントと同じ ID の別のコンポーネントが登録された。新しい ID は乱数なので普通は重ならないが、重なっても取り違えない。
    const id = app.calls.librarySaves[0].library.components.find((component) => component.name === "紹介セクション").id;
    const others = { id, name: "お知らせの帯", kind: "part", version: 1, root: { type: "element", id: "n1", tag: "div", children: [{ type: "element", id: "n2", tag: "p", children: [{ type: "text", text: "別の人のコンポーネント" }] }] } };
    app.host.saveRemotely((source) => ({ ...source, revision: source.revision + 1, components: [...source.components, others] }));
    await click("コンポーネントを読み直す");
    assert.ok(dialog().textContent.includes("編集中のページにある次のコンポーネントは最新の内容と合わないため、コンポーネントを解除して通常の要素にします。文字と見た目はそのまま残ります。"));
    assert.deepEqual([...dialog().querySelectorAll("li")].map((item) => item.textContent), ["紹介セクション追加", "ink変更", "bodyFont変更", "space変更", "紹介セクション解除"]);
    await click(button("最新のコンポーネントを読み込む（コンポーネントとスタイルの変更を破棄）", dialog()));
    assert.ok(text().includes("このページの「紹介セクション」は、コンポーネントを解除して通常の要素にしました。"));
    assert.ok(button("section · hero")); assert.equal(rendered("n2").textContent, "海のそばで過ごす");
    assert.ok(!canvas().contentDocument.body.textContent.includes("別の人のコンポーネント"), "the page does not silently show someone else's component");
    assert.equal(button("元に戻す").disabled, true, "undo cannot bring back the instance that would now show someone else's component");
    await openPanel(); assert.ok(card("お知らせの帯")); assert.equal(card("紹介セクション"), null);
    conflicted = false; await click("下書き保存");
    assert.equal(app.calls.librarySaves.length, 1, "only the conflicting save reached the library");
    const saved = app.calls.saves[0].document;
    assert.deepEqual([saved.body[1].type, saved.body[1].id, saved.body[1].tag], ["element", "hero", "section"]);
  } finally { await app.cleanup(); }
});

test("コンポーネントを読み直す names the component the open page cannot use and succeeds once that instance is detached", async () => {
  const badge = { id: "badge", name: "強調ラベル", kind: "part", version: 1, root: { type: "element", id: "n1", tag: "span", children: [{ type: "text", text: "新着" }] } };
  const doc = structuredClone(fixture); doc.body[0].children[1].children.push({ type: "instance", id: "lead_badge", component: "badge" });
  let conflicted = true;
  const app = await setup({ document: doc, library: { ...library(), components: [...library().components, badge] }, saveLibrary: async () => conflicted ? { status: "conflict" } : undefined });
  try {
    await openPanel(); await renameCard("予備の帯", "予備の帯 改");
    // ほかの人が強調ラベルの外枠を div に変え、段落の中には置けなくなった。
    app.host.saveRemotely((source) => ({ ...withComponent("badge", (component) => ({ ...component, version: 2, root: { ...component.root, tag: "div" } }))(source), revision: source.revision + 1 }));
    await click("下書き保存"); await click("コンポーネントを読み直す");
    assert.equal(dialog().querySelector('[role="alert"]').textContent, "最新のコンポーネントでは、編集中のページを表示できないため読み直せません。ページの「強調ラベル」を「コンポーネントを解除」で通常の要素にするか削除してから、もう一度読み直してください。");
    assert.equal(button("最新のコンポーネントを読み込む（コンポーネントの変更を破棄）", dialog()), undefined);
    await click(button("閉じて編集を続ける", dialog()));
    assert.ok(card("予備の帯 改"), "nothing changes"); assert.equal(status(), "コンポーネントが競合しています");
    await click("◇ 強調ラベル"); await click("コンポーネントを解除"); await click(button("解除する", dialog()));
    await click("コンポーネントを読み直す"); await click(button("最新のコンポーネントを読み込む（コンポーネントの変更を破棄）", dialog()));
    assert.ok(card("予備の帯")); assert.ok(button("span · lead_badge")); assert.equal(rendered("lead_badge").textContent, "新着");
  } finally { await app.cleanup(); }
});

test("コンポーネントを読み直す detaches a removed component on a page that uses site-wide styles", async () => {
  const doc = structuredClone(fixture); doc.body[0].children[1].style = { base: { color: { token: "brand" } } };
  let conflicted = true;
  const app = await setup({ document: doc, saveLibrary: async () => conflicted ? { status: "conflict" } : undefined,
    adapter: { readSiteSettings: async () => ({ settings: { title: "デモ", locale: "ja", tokens: { brand: { type: "color", value: "#336655" } } }, version: "s1" }) } });
  try {
    await openPanel(); await click(button("配置", card("予備の帯"))); await renameCard("セクション見出し", "見出し 改");
    // ほかの人が、保存済みの文書では使われていない予備の帯を削除して保存した。
    app.host.saveRemotely((source) => ({ ...source, revision: source.revision + 1, components: source.components.filter((component) => component.id !== "spare") }));
    await click("下書き保存"); await click("コンポーネントを読み直す");
    assert.equal(dialog().querySelector('[role="alert"]'), null, "the site-wide color does not block the reload");
    assert.deepEqual([...dialog().querySelectorAll("li")].map((item) => item.textContent), ["見出し 改変更", "予備の帯解除"]);
    await click(button("最新のコンポーネントを読み込む（コンポーネントの変更を破棄）", dialog()));
    assert.ok(text().includes("このページの「予備の帯」は、コンポーネントを解除して通常の要素にしました。")); assert.equal(rendered("node_1").textContent, "予備");
    conflicted = false; await click("下書き保存");
    const saved = app.calls.saves[0].document;
    assert.deepEqual([saved.body.at(-1).type, saved.body.at(-1).id], ["element", "node_1"]);
    assert.deepEqual(saved.body[0].children[1].style.base.color, { token: "brand" }, "the page keeps referring to the site-wide color");
  } finally { await app.cleanup(); }
});

// 強調ラベルはライブラリの写しの brand で色を付け、サイト共通にも同名の brand がある。
// 開くホームはコンポーネントを使わない。別ページは強調ラベルを置き、共通枠は brand をページで上書きしたうえで置く。
function brandBadgeSite(options = {}) {
  const brand = () => ({ type: "color", value: "#336655" });
  const badge = { id: "badge", name: "強調ラベル", kind: "part", version: 1, root: { type: "element", id: "n1", tag: "span", style: { base: { color: { token: "brand" } } }, children: [{ type: "text", text: "新着" }] } };
  const withBadge = (tokens) => { const doc = structuredClone(fixture); Object.assign(doc.tokens, tokens); doc.body[0].children[1].children.push({ type: "instance", id: "lead_badge", component: "badge" }); return doc; };
  const documents = { home: structuredClone(fixture), other: withBadge({}), chrome: withBadge({ brand: brand() }) };
  return setup({ ...options, library: { ...library(), tokens: { brand: brand() }, components: [...library().components, badge] }, adapter: {
    readDocument: async (request) => ({ document: { ...structuredClone(documents[request.pageId]), pageId: request.pageId }, version: "v1", releases: [{ revision: 1, label: "最初の公開" }] }),
    readSiteSettings: async () => ({ settings: { title: "デモ", locale: "ja", tokens: { brand: brand() } }, version: "s1" }),
    saveSiteSettings: async () => ({ status: "saved", version: "s2" })
  } });
}
/** スタイル欄の「サイト共通」で brand を色の候補から選んだ色に変え、影響の確認を返す。 */
async function changeSiteBrand(value) {
  await click(document.querySelector('nav[aria-label="編集ツール"] button[title="スタイル"]'));
  const styles = document.querySelector('section[aria-label="共通スタイル"]');
  await click("サイト共通", styles.querySelector('[aria-label="スタイルの保存先"]'));
  await click([...styles.querySelectorAll(".e-lib-row")].find((row) => row.querySelector(".e-lib-name").textContent === "brand"));
  await click(styles.querySelector('button[aria-label="色の候補を開く"]'));
  const picker = styles.querySelector('input[type="color"][aria-label="色を選ぶ"]'); assert.ok(picker);
  await act(async () => { Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(picker, value); picker.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
  const review = () => styles.querySelector('[aria-label="サイト共通スタイルの変更確認"]');
  for (let attempt = 0; attempt < 5 && (!review() || review().textContent.includes("確認中")); attempt++) await flush();
  assert.ok(review()); return review();
}

test("site-wide style changes count pages whose component instances change with them", async () => {
  const app = await brandBadgeSite();
  try {
    const review = await changeSiteBrand("#aa2200");
    assert.equal(review.querySelector("p").textContent, "1 ページの参照または見た目に反映されます。");
    assert.deepEqual([...review.querySelectorAll("li")].map((item) => item.textContent), ["別ページ · ja-JP"], "a page that overrides brand keeps its look");
    assert.equal(button("サイト共通スタイルを保存", review).disabled, false);
  } finally { await app.cleanup(); }
});

test("site-wide styles cannot be saved while the pages that place components cannot be checked", async () => {
  const app = await brandBadgeSite({ readLibrary: async () => { throw new Error("offline"); } });
  try {
    assert.ok(text().includes("コンポーネントを読み込めませんでした。"));
    const review = await changeSiteBrand("#aa2200");
    assert.equal(review.querySelector('[role="alert"]').textContent, "影響を検証できません。参照の種類・ページの取得権限を確認してください。編集内容は保持しています。");
    assert.equal(button("サイト共通スタイルを保存", review).disabled, true);
  } finally { await app.cleanup(); }
});

test("unsaved component changes are kept on the device per site and offered again after reopening", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { createBrowserRecoveryStore } = await import("../dist/history.js");
  const storage = memoryStorage(), key = "niho-web:recovery:v1:staff-a:library/demo", store = () => createBrowserRecoveryStore({ scope: "staff-a", storage });
  const first = await setup({ props: { recovery: store() } });
  try {
    await openPanel(); await renameCard("予備の帯", "端末の帯");
    await advance(t, 800);
    const stored = JSON.parse(storage.data.get(key));
    assert.deepEqual(Object.keys(stored), ["v", "siteId", "baseVersion", "changed", "baseTokens", "library", "updatedAt"]);
    assert.deepEqual([stored.siteId, stored.baseVersion, stored.changed], ["demo", "lib-1", { spare: 1 }]);
    assert.ok(stored.library.components.some((component) => component.name === "端末の帯"));
  } finally { await first.cleanup(); }
  // 保存しないまま開き直した（ホストのライブラリは元のまま）。
  const second = await setup({ props: { recovery: store() } });
  try {
    await flush();
    const banner = libraryBanner();
    assert.ok(banner.textContent.includes("保存されていないコンポーネントの変更があります")); assert.ok(banner.textContent.includes("復元するコンポーネント: 端末の帯（変更）"));
    assert.ok(banner.closest(".e-right"));
    assert.match(banner.textContent, /使用するページの次回公開時に反映/);
    await openPanel(); assert.ok(card("予備の帯"), "nothing is applied before restoring");
    await click(button("復元する", libraryBanner()));
    assert.equal(libraryBanner(), null); assert.ok(card("端末の帯")); assert.equal(status(), "未保存の変更あり");
    assert.equal(document.querySelector(".e-notice"), null);
    await click("下書き保存"); await flush();
    assert.equal(second.calls.librarySaves[0].library.components.find((component) => component.id === "spare").name, "端末の帯");
    assert.equal(storage.data.has(key), false, "a successful save removes the device copy");
  } finally { await second.cleanup(); }
});

test("recovered component changes skip components saved again later, and 破棄 removes them", async () => {
  const removed = [], recovered = withComponent("site_header", (component) => ({ ...component, name: "端末のヘッダー" }))(withComponent("spare", (component) => ({ ...component, name: "端末の帯" }))(library()));
  const original = { siteId: "demo", baseVersion: "lib-1", changed: { spare: 1, site_header: 1 }, library: recovered, updatedAt: "2026-10-21T01:02:00.000Z" };
  let entry = structuredClone(original);
  const store = { read: () => null, write: () => {}, remove: () => {}, readLibrary: () => entry && structuredClone(entry), writeLibrary: (next) => { entry = structuredClone(next); }, removeLibrary: (siteId) => { removed.push(siteId); entry = null; } };
  // 退避した後、ほかの人がヘッダーを変更して保存した。
  const newer = () => ({ ...withComponent("site_header", (component) => ({ ...component, version: 2, root: { ...component.root, attrs: { "aria-label": "グローバル" } } }))(library()), revision: 2 });
  const app = await setup({ library: newer(), props: { recovery: store } });
  try {
    await flush();
    const banner = libraryBanner();
    assert.ok(banner.textContent.includes("復元するコンポーネント: 端末の帯（変更）"));
    assert.ok(banner.textContent.includes("ほかの保存で変更されたため復元しないコンポーネント: 端末のヘッダー"));
    await click(button("復元する", libraryBanner()));
    await openPanel(); assert.ok(card("端末の帯")); assert.ok(card("サイトヘッダー"), "the newer header is kept"); assert.equal(card("端末のヘッダー"), null);
    await click("下書き保存");
    const sent = app.calls.librarySaves[0].library.components;
    assert.equal(sent.find((component) => component.id === "site_header").root.attrs["aria-label"], "グローバル");
    assert.equal(sent.find((component) => component.id === "spare").name, "端末の帯");
  } finally { await app.cleanup(); }
  entry = structuredClone(original);
  const again = await setup({ library: newer(), props: { recovery: store } });
  try {
    await flush();
    await click(button("破棄", libraryBanner()));
    assert.equal(libraryBanner(), null); assert.equal(entry, null); assert.equal(removed.at(-1), "demo");
    await openPanel(); assert.ok(card("予備の帯"), "破棄 does not change the library");
  } finally { await again.cleanup(); }
});

test("two editors add components to the same library under different IDs, so the later one is restored instead of rebuilt", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { createBrowserRecoveryStore } = await import("../dist/history.js");
  // 2つの編集画面が同じ保存先を使う。読み込んだ version が最新でなければ保存は競合する。
  let latest = library(), saves = 1;
  const shared = {
    readLibrary: async () => ({ library: structuredClone(latest), version: `lib-${saves}` }),
    saveLibrary: async (request) => {
      if (request.expectedVersion !== `lib-${saves}`) return { status: "conflict" };
      latest = { ...structuredClone(request.library), revision: latest.revision + 1 }; saves++;
      return { status: "saved", version: `lib-${saves}`, revision: latest.revision };
    }
  };
  const storage = memoryStorage(), recovery = () => createBrowserRecoveryStore({ scope: "staff-a", storage });
  // 1つ目の画面で予備の帯を複製し、保存しないまま閉じた（コンポーネントの変更は端末に残る）。
  const first = await setup({ ...shared, props: { recovery: recovery() } });
  try { await openPanel(); await click(button("複製", card("予備の帯"))); await advance(t, 800); } finally { await first.cleanup(); }
  const { changed } = JSON.parse(storage.data.get("niho-web:recovery:v1:staff-a:library/demo")), [added] = Object.keys(changed);
  assert.deepEqual(changed, { [added]: null });
  // 同じライブラリを開いていた2つ目の画面で「コンポーネントにする」を使い、先に保存した。
  const second = await setup(shared);
  try {
    await click("section · hero"); await click("コンポーネントにする"); await change(input("コンポーネント名", dialog()), "紹介セクション"); await click(button("登録する", dialog()));
    await click("下書き保存"); assert.ok(status().startsWith("保存済み"));
  } finally { await second.cleanup(); }
  const saved = latest.components.find((component) => component.name === "紹介セクション").id;
  assert.notEqual(added, saved);
  // 1つ目の画面を開き直すと、複製したコンポーネントは先の保存と ID が重ならないため、作り直さずに復元して保存できる。
  const again = await setup({ ...shared, props: { recovery: recovery() } });
  try {
    await flush();
    assert.ok(libraryBanner().textContent.includes("復元するコンポーネント: 予備の帯 のコピー（追加）"));
    assert.ok(!libraryBanner().textContent.includes("ほかの保存で変更されたため復元しないコンポーネント"));
    await click(button("復元する", libraryBanner())); await click("下書き保存");
    assert.deepEqual(latest.components.slice(-2).map((component) => [component.id, component.name]), [[saved, "紹介セクション"], [added, "予備の帯 のコピー"]]);
  } finally { await again.cleanup(); }
});

test("device copies of component changes are never offered on another site", async () => {
  const { createBrowserRecoveryStore } = await import("../dist/history.js");
  const storage = memoryStorage(), store = createBrowserRecoveryStore({ scope: "staff-a", storage });
  const entry = { siteId: "demo", baseVersion: "lib-1", changed: { spare: 1 }, library: withComponent("spare", (component) => ({ ...component, name: "デモの帯" }))(library()), updatedAt: new Date().toISOString() };
  store.writeLibrary(entry);
  const otherFirst = { ...twoSites, listSites: async () => (await twoSites.listSites()).reverse() };
  const app = await setup({ adapter: otherFirst, readLibrary: otherSiteLibrary, props: { recovery: store } });
  try {
    await flush();
    assert.deepEqual(app.calls.libraryReads, ["other"]); assert.equal(libraryBanner(), null, "the demo copy is not offered on the other site");
    await openPanel(); assert.ok(card("予備の帯")); assert.equal(card("デモの帯"), null);
    await change(document.querySelector('select[aria-label="編集するサイト"]'), "demo"); await flush(); await flush();
    assert.ok(libraryBanner().textContent.includes("デモの帯"), "the copy is offered on its own site");
  } finally { await app.cleanup(); }
  // 退避先が別サイトの内容を返しても使わず、その鍵を消す。
  const removed = [], foreign = { read: () => null, write: () => {}, remove: () => {}, readLibrary: () => structuredClone(entry), writeLibrary: () => {}, removeLibrary: (siteId) => { removed.push(siteId); } };
  const other = await setup({ adapter: otherFirst, readLibrary: otherSiteLibrary, props: { recovery: foreign } });
  try {
    await flush();
    assert.equal(libraryBanner(), null); assert.deepEqual(removed, ["other"]);
    await openPanel(); assert.ok(card("予備の帯")); assert.equal(card("デモの帯"), null);
  } finally { await other.cleanup(); }
});

test("discarding unsaved component changes also removes their device copy", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { createBrowserRecoveryStore } = await import("../dist/history.js");
  const storage = memoryStorage(), key = "niho-web:recovery:v1:staff-a:library/demo";
  const app = await setup({ adapter: twoSites, readLibrary: otherSiteLibrary, saveLibrary: async () => ({ status: "conflict" }), props: { recovery: createBrowserRecoveryStore({ scope: "staff-a", storage }) } });
  try {
    await openPanel(); await renameCard("予備の帯", "予備の帯 改"); await advance(t, 800);
    assert.ok(storage.data.has(key));
    await click("下書き保存"); await click("コンポーネントを読み直す"); await click(button("最新のコンポーネントを読み込む（コンポーネントの変更を破棄）", dialog())); await flush();
    assert.equal(storage.data.has(key), false, "コンポーネントを読み直す removes the discarded copy");
    await renameCard("予備の帯", "予備の帯 再"); await advance(t, 800);
    assert.ok(storage.data.has(key));
    await change(document.querySelector('select[aria-label="編集するサイト"]'), "other");
    assert.equal(dialog().getAttribute("aria-label"), "未保存の変更");
    await click(button("変更を破棄して移動", dialog())); await flush();
    assert.equal(storage.data.has(key), false, "leaving the site with 変更を破棄して移動 removes the copy");
    assert.equal(app.calls.libraryReads.at(-1), "other"); assert.equal(libraryBanner(), null);
  } finally { await app.cleanup(); }
});

test("component device copies need a component adapter and a store with the library methods", async () => {
  const calls = [];
  const spy = { read: () => null, write: () => {}, remove: () => {}, readLibrary: (siteId) => { calls.push(`read ${siteId}`); return null; }, writeLibrary: () => { calls.push("write"); }, removeLibrary: () => { calls.push("remove"); } };
  const plain = await setup({ components: false, document: fixture, props: { recovery: spy } });
  try {
    await flush(); await change(input("ページタイトル"), "コンポーネントのないサイト"); await click("下書き保存");
    assert.deepEqual(calls, [], "hosts without components never touch the component copy");
  } finally { await plain.cleanup(); }
  // ページだけの退避ストアでは、コンポーネントの変更を退避せず、従来どおり編集・保存できる。
  const app = await setup({ props: { recovery: { read: () => null, write: () => {}, remove: () => {} } } });
  try {
    await openPanel(); await renameCard("予備の帯", "ページだけの退避");
    assert.equal(libraryBanner(), null); await click("下書き保存");
    assert.equal(app.calls.librarySaves.length, 1); assert.ok(status().startsWith("保存済み"));
  } finally { await app.cleanup(); }
});

test("the project adapter forwards the autosave trigger of component library saves", async () => {
  const { createProjectEditorAdapter } = await import("../dist/project-editor-adapter.js");
  const project = { id: "project_demo", name: "デモ計画", site: { id: "demo", name: "デモサイト", domains: ["https://example.test"] }, members: [] }, sent = [];
  const base = { listSites: async () => [project.site], listPages: async () => [], readDocument: async () => ({ document: fixture, version: "v1" }), saveDraft: async () => ({ status: "conflict" }),
    prepareRelease: async () => { throw new Error("not used"); }, release: async () => ({ status: "conflict" }),
    components: { readLibrary: async () => ({ library: library(), version: "lib-1" }), saveLibrary: async (request) => { sent.push(request); return { status: "saved", version: "lib-2", revision: 2 }; }, listUsage: async () => [] } };
  const wrapped = createProjectEditorAdapter(base, project).components, signal = new AbortController().signal, parsed = parseComponentLibrary(library());
  await wrapped.saveLibrary({ siteId: "demo", library: parsed, expectedVersion: "lib-1", trigger: "autosave" }, signal);
  await wrapped.saveLibrary({ siteId: "demo", library: parsed, expectedVersion: "lib-1" }, signal);
  assert.equal(sent[0].trigger, "autosave"); assert.deepEqual(Object.keys(sent[1]).sort(), ["expectedVersion", "library", "siteId"]);
});

test("コンポーネントにする is disabled before opening a dialog when a descendant has a page-owned lock", async () => {
  const app = await setup({ locks: [{ nodeId: "lead", fields: ["children"], reason: "外部データ" }] });
  try {
    await click("section · hero");
    await editorTab("設定");
    assert.equal(button("コンポーネントにする")?.disabled, true);
    assert.ok(text().includes("ロック: 外部データ"));
    await click("コンポーネントにする");
    assert.equal(dialog(), null);
    assert.equal(app.calls.librarySaves.length, 0); assert.equal(app.calls.saves.length, 0);
    assert.equal(rendered("heading").textContent, "海のそばで過ごす");
  } finally { await app.cleanup(); }
});

for (const variant of ["outside-only", "shared-text-style", "page-override"]) test(`コンポーネントにする preserves site-wide styles used outside the selection across save and reload (${variant})`, async () => {
  const doc = structuredClone(fixture);
  doc.body.push({ type: "element", id: "outside", tag: "p", style: { base: { color: { token: "brand" } } }, children: [{ type: "text", text: "選択範囲外" }] });
  const siteStyles = { tokens: { brand: { type: "color", value: "#336655" }, ink: { type: "color", value: "#112233" }, displaySize: { type: "length", value: 32 } }, textStyles: { headline: { base: { fontSize: { token: "displaySize" }, fontWeight: 700 } } } };
  if (variant !== "outside-only") doc.body[0].children[0].style = { textStyle: "headline", base: { color: { token: variant === "shared-text-style" ? "brand" : "ink" } } };
  if (variant === "page-override") { doc.tokens.displaySize = { type: "length", value: 20 }; doc.textStyles = { headline: { base: { fontSize: { token: "displaySize" }, fontWeight: 600 } } }; }
  const app = await setup({ document: doc, locks: [{ nodeId: "outside", fields: ["children"], reason: "外部データ" }], adapter: { readSiteSettings: async () => ({ settings: { title: "デモ", locale: "ja", ...siteStyles }, version: "s1" }) } });
  try {
    await click("section · hero"); await click("コンポーネントにする");
    await change(input("コンポーネント名", dialog()), "サイトヘッダー"); await click(button("登録する", dialog()));
    assert.ok(dialog().textContent.includes("同じ名前のコンポーネントがあります。"));
    assert.equal(app.calls.librarySaves.length, 0); assert.equal(app.calls.saves.length, 0);
    assert.equal(rendered("heading").textContent, "海のそばで過ごす");
    await change(input("コンポーネント名", dialog()), "共有スタイルのコンポーネント"); await click(button("登録する", dialog()));
    assert.equal(dialog(), null, "unselected site token references must not block component creation");
    await click("下書き保存");
    assert.equal(app.calls.librarySaves.length, 1); assert.equal(app.calls.saves.length, 1);
    const savedLibrary = parseComponentLibrary(app.calls.librarySaves[0].library);
    assert.equal(savedLibrary.components.length, library().components.length + 1, "failed creation does not change the working library");
    const saved = parsePageDocument(app.calls.saves[0].document, {}, { components: savedLibrary, siteStyles });
    assert.equal(Object.hasOwn(saved.tokens, "brand"), false);
    assert.equal(Object.hasOwn(savedLibrary.tokens, "brand"), variant === "shared-text-style");
    assert.equal(Object.hasOwn(saved.textStyles ?? {}, "headline"), variant === "page-override");
    assert.deepEqual(saved.tokens.ink, fixture.tokens.ink);
    if (variant !== "outside-only") {
      const heading = savedLibrary.components.find((component) => component.name === "共有スタイルのコンポーネント").root.children[0];
      assert.equal(heading.style.textStyle, undefined);
      assert.deepEqual(heading.style.base.fontSize, { token: "displaySize" });
      assert.equal(savedLibrary.tokens.displaySize.value, variant === "page-override" ? 20 : 32);
      assert.equal(heading.style.base.fontWeight, variant === "page-override" ? 600 : 700);
    }
    assert.deepEqual(saved.body.at(-1), doc.body.at(-1));
    await openPage("別ページ"); await openPage("ホーム"); await loadCanvas();
    assert.equal(rendered("outside").textContent, "選択範囲外");
    assert.equal(rendered("hero--n2").textContent, "海のそばで過ごす");
    await click("p · outside"); await editorTab("設定"); assert.equal(button("コンポーネントにする")?.disabled, true, "outside locks survive the reload");
  } finally { await app.cleanup(); }
});

test("コンポーネントにする copies site-wide tokens used inside the selection and keeps a page override that equals the site-wide value", async () => {
  // brand はページが共有と同じ値で明示的に上書きし、paper はサイト共通だけにある。選ぶ lead は両方を、選択範囲外の link は paper を使う。
  const siteStyles = { tokens: { brand: { type: "color", value: "#336655" }, paper: { type: "color", value: "#f7f4ec" } } };
  const doc = structuredClone(fixture); doc.tokens.brand = structuredClone(siteStyles.tokens.brand);
  doc.body[0].children[1].style = { base: { color: { token: "brand" }, backgroundColor: { token: "paper" } } };
  doc.body[0].children[2].style = { base: { color: { token: "paper" } } };
  const app = await setup({ document: doc, adapter: { readSiteSettings: async () => ({ settings: { title: "デモ", locale: "ja", ...siteStyles }, version: "s1" }) } });
  try {
    await click("p · lead"); await click("コンポーネントにする");
    await change(input("コンポーネント名", dialog()), "リード文"); await click(button("登録する", dialog()));
    assert.equal(dialog(), null);
    const css = canvas().contentDocument.querySelector("style[data-nw-style]").textContent;
    assert.ok(css.includes('[data-nw-node="lead"]{background-color:var(--nw-Node-lead-base-backgroundColor);color:var(--nw-Node-lead-base-color);}'), "the instance keeps its canvas declarations stable");
    assert.equal(canvasTokenValue("paper"), "#f7f4ec"); assert.equal(canvasTokenValue("brand"), "#336655");
    assert.equal(canvasNodeValue("lead", "--nw-Node-lead-base-backgroundColor"), "var(--nw-paper)");
    assert.equal(canvasNodeValue("lead", "--nw-Node-lead-base-color"), "var(--nw-brand)");
    await click("下書き保存");
    const savedLibrary = parseComponentLibrary(app.calls.librarySaves[0].library), created = savedLibrary.components.find((component) => component.name === "リード文");
    const saved = parsePageDocument(app.calls.saves[0].document, {}, { components: savedLibrary, siteStyles });
    assert.deepEqual(saved.body[0].children.slice(1), [{ type: "instance", id: "lead", component: created.id }, doc.body[0].children[2]]);
    assert.deepEqual(saved.tokens, doc.tokens, "the page override stays page-owned and no site-wide definition is written back");
    assert.deepEqual([created.root.style, savedLibrary.tokens], [doc.body[0].children[1].style, siteStyles.tokens]);
  } finally { await app.cleanup(); }
});

test("the component editor draws library tokens with the same-named site-wide definitions like the page and saves only the library copy", async () => {
  // brand はコンポーネントにした時点の写しで、その後サイト共通の値が変わった。accent はライブラリにだけ、paper はサイト共通にだけある。
  const siteStyles = { tokens: { brand: { type: "color", value: "#336655", label: "ブランド" }, paper: { type: "color", value: "#f7f4ec" } } };
  const tokens = { brand: { type: "color", value: "#aa0000", label: "ブランド" }, accent: { type: "color", value: "#0055aa", label: "アクセント" } };
  const styled = withComponent("site_header", (component) => ({ ...component, root: { ...component.root, style: { base: { color: { token: "brand" }, backgroundColor: { token: "accent" } } } } }));
  const app = await setup({ library: { ...styled(library()), tokens }, adapter: { readSiteSettings: async () => ({ settings: { title: "デモ", locale: "ja", ...siteStyles }, version: "s1" }) } });
  const css = () => canvas().contentDocument.querySelector("style[data-nw-style]").textContent;
  try {
    assert.equal(canvasTokenValue("brand"), "#336655"); assert.equal(canvasTokenValue("accent"), "#0055aa");
    await openPanel(); await click(button("コンポーネントを編集", card("サイトヘッダー"))); await loadCanvas();
    assert.equal(canvasTokenValue("brand"), "#336655"); assert.equal(canvasTokenValue("accent"), "#0055aa");
    assert.ok(css().includes('[data-nw-node="n1"]{background-color:var(--nw-Node-n1-base-backgroundColor);color:var(--nw-Node-n1-base-color);}'));
    assert.equal(canvasNodeValue("n1", "--nw-Node-n1-base-backgroundColor"), "var(--nw-accent)");
    assert.equal(canvasNodeValue("n1", "--nw-Node-n1-base-color"), "var(--nw-brand)");
    assert.ok(!css().includes("--nw-paper"), "site-wide definitions the library does not have are not added to the component");
    await click("a · n2"); await change(input("テキスト"), "トップ");
    assert.equal(canvasTokenValue("brand"), "#336655", "edits keep drawing the site-wide brand");
    await click("下書き保存");
    assert.equal(app.calls.saves.length, 0);
    assert.deepEqual(app.calls.librarySaves[0].library.tokens, tokens, "the library keeps its own copy and gets no site-wide definition");
  } finally { await app.cleanup(); }
});

test("the component editor's style panel names who owns each library token and leaves site-wide values to the site settings", async () => {
  // brand はサイト共通と同名の写し、accent はライブラリにだけ、color-1 はサイト共通にだけある。
  const siteStyles = { tokens: { brand: { type: "color", value: "#336655", label: "ブランド" }, "color-1": { type: "color", value: "#f7f4ec", label: "カラー 1" } } };
  const tokens = { brand: { type: "color", value: "#aa0000", label: "ブランドの写し" }, accent: { type: "color", value: "#0055aa", label: "アクセント" } };
  const styled = withComponent("site_header", (component) => ({ ...component, root: { ...component.root, style: { base: { color: { token: "brand" }, backgroundColor: { token: "accent" } } } } }));
  const app = await setup({ library: { ...styled(library()), tokens }, adapter: {
    readSiteSettings: async () => ({ settings: { title: "デモ", locale: "ja", ...siteStyles }, version: "s1" }), saveSiteSettings: async () => { throw new Error("not used"); } } });
  const styles = () => document.querySelector('section[aria-label="共通スタイル"]'), rows = () => [...styles().querySelectorAll("button.e-lib-row")];
  const row = (name) => rows().find((node) => node.querySelector(".e-lib-name")?.textContent === name);
  const css = () => canvas().contentDocument.querySelector("style[data-nw-style]").textContent;
  try {
    await openPanel(); await click(button("コンポーネントを編集", card("サイトヘッダー"))); await loadCanvas();
    await click(document.querySelector('nav[aria-label="編集ツール"] button[title="スタイル"]'));
    assert.ok(!styles().textContent.includes("サイト共通と同じ名前の値は、ページに置いたときと同じくサイト共通の値で表示します。"));
    assert.deepEqual(rows().map((node) => node.textContent), ["ブランドサイト共通 · #336655 · 1 か所", "アクセントコンポーネント本体 · #0055AA · 1 か所"], "site-only values are not offered");
    // サイト共通の値は名前・色の変更と削除ができない。コンポーネントの中の要素へは適用できる。
    await click("a · n2"); await click(row("ブランド"));
    assert.ok(styles().textContent.includes("サイト共通の値のため、コンポーネントの編集では変更できません。ページに戻り、スタイルの「サイト共通」で変更してください。"));
    assert.deepEqual([input("名前", styles()).disabled, input("色", styles()).disabled, !!button("このカラーを削除", styles())], [true, true, false]);
    await click(button("選択中の要素の文字色に適用", styles()));
    assert.ok(css().includes('[data-nw-node="n2"]{color:var(--nw-Node-n2-base-color);}'));
    assert.equal(canvasNodeValue("n2", "--nw-Node-n2-base-color"), "var(--nw-brand)");
    // ライブラリにだけある値は、これまでどおりコンポーネントの編集で変えられる。
    await click(row("アクセント")); await change(input("色", styles()), "#123456");
    assert.equal(canvasTokenValue("accent"), "#123456");
    // 新しい値の名前は、サイト共通の名前（color-1）を避ける。
    await click(styles().querySelector('button[aria-label="カラーを追加"]'));
    assert.equal(row("カラー 2")?.textContent, "カラー 2コンポーネント本体 · #336655 · 0 か所");
    await click("下書き保存");
    const saved = app.calls.librarySaves[0].library;
    assert.deepEqual(saved.tokens, { ...tokens, accent: { ...tokens.accent, value: "#123456" }, "color-2": { type: "color", value: "#336655", label: "カラー 2" } });
    assert.deepEqual(saved.components.find((component) => component.id === "site_header").root.children[0].style, { base: { color: { token: "brand" } } });
  } finally { await app.cleanup(); }
});

test("component undo cannot change a library token after the site takes ownership of its name", async () => {
  let savedSettings;
  const app = await setup({ library: { ...library(), tokens: { "color-1": { type: "color", value: "#111111", label: "カラー 1" } } }, adapter: {
    readSiteSettings: async () => ({ settings: { title: "デモ", locale: "ja" }, version: "s1" }),
    saveSiteSettings: async ({ settings }) => { savedSettings = structuredClone(settings); return { status: "saved", version: "s2" }; }
  } });
  const styles = () => document.querySelector('section[aria-label="共通スタイル"]');
  try {
    await openPanel(); await click(button("コンポーネントを編集", card("サイトヘッダー"))); await loadCanvas();
    await click(document.querySelector('nav[aria-label="編集ツール"] button[title="スタイル"]'));
    const libraryRow = styles().querySelector("button.e-lib-row"); assert.ok(libraryRow);
    await click(libraryRow); await change(input("色", styles()), "#222222"); await click("下書き保存");
    assert.equal(app.calls.librarySaves.length, 1); assert.equal(app.calls.librarySaves[0].library.tokens["color-1"].value, "#222222");

    await click(button("ページに戻る", document.querySelector(".e-part-banner")));
    await click(document.querySelector('nav[aria-label="編集ツール"] button[title="スタイル"]'));
    await click("サイト共通", styles()); await click(styles().querySelector('button[aria-label="カラーを追加"]'));
    await flush(); await click("サイト共通スタイルを保存"); await flush();
    assert.equal(savedSettings?.tokens?.["color-1"]?.type, "color");

    await openPanel(); await click(button("コンポーネントを編集", card("サイトヘッダー"))); await loadCanvas();
    await click("元に戻す");
    assert.ok(text().includes("サイト共通の値のため、コンポーネントの編集では変更できません。"));
    assert.equal(button("下書き保存").disabled, true, "blocked undo does not dirty the library");
    assert.equal(app.calls.librarySaves.length, 1, "blocked undo cannot save an older shared-token value");
  } finally { await app.cleanup(); }
});

test("the component panel draws thumbnails with the same-named site-wide definitions like the page", async () => {
  // brand はコンポーネントにした時点の写しで、その後サイト共通の値が変わった。accent はライブラリにだけ、paper はサイト共通にだけある。
  const siteStyles = { tokens: { brand: { type: "color", value: "#336655", label: "ブランド" }, paper: { type: "color", value: "#f7f4ec" } } };
  const tokens = { brand: { type: "color", value: "#aa0000", label: "ブランド" }, accent: { type: "color", value: "#0055aa", label: "アクセント" } };
  const styled = withComponent("site_header", (component) => ({ ...component, root: { ...component.root, style: { base: { color: { token: "brand" }, backgroundColor: { token: "accent" } } } } }));
  const app = await setup({ library: { ...styled(library()), tokens }, adapter: { readSiteSettings: async () => ({ settings: { title: "デモ", locale: "ja", ...siteStyles }, version: "s1" }) } });
  try {
    assert.equal(canvasTokenValue("brand"), "#336655", "the page draws the instance with the site-wide brand");
    await openPanel();
    const thumbnail = card("サイトヘッダー").querySelector("iframe");
    await act(async () => thumbnail.dispatchEvent(new dom.window.Event("load"))); await flush();
    const css = thumbnail.contentDocument.querySelector("style[data-nw-style]").textContent;
    assert.ok(css.includes("--nw-brand:#336655;") && css.includes("--nw-accent:#0055aa;"), "the thumbnail draws the same colors as the page");
    // 一覧の見本は公開出力と同じ描画（ノードを class で選ぶ）。
    const n1 = thumbnail.contentDocument.querySelector('[data-nw-node="n1"]').className;
    assert.ok(css.includes(` .${n1}.${n1}{background-color:var(--nw-accent);color:var(--nw-brand);}`));
    assert.ok(!css.includes("--nw-paper"), "site-wide definitions the library does not have are not added to the thumbnail");
  } finally { await app.cleanup(); }
});

test("component thumbnails wait for the site settings instead of drawing the library copy first", async () => {
  let settle;
  const settings = new Promise((resolve) => { settle = resolve; });
  const tokens = { brand: { type: "color", value: "#aa0000", label: "ブランド" } };
  const styled = withComponent("site_header", (component) => ({ ...component, root: { ...component.root, style: { base: { color: { token: "brand" } } } } }));
  const app = await setup({ library: { ...styled(library()), tokens }, adapter: { readSiteSettings: () => settings } });
  try {
    await openPanel();
    assert.ok(card("サイトヘッダー"), "the cards are listed while the site settings load");
    assert.deepEqual([!!card("サイトヘッダー").querySelector(".e-part-thumb"), !!card("サイトヘッダー").querySelector("iframe")], [true, false], "only the frame is shown before the site-wide values are known");
    await act(async () => settle({ settings: { title: "デモ", locale: "ja", tokens: { brand: { type: "color", value: "#336655" } } }, version: "s1" })); await flush();
    const thumbnail = card("サイトヘッダー").querySelector("iframe");
    assert.ok(thumbnail, "the thumbnail is drawn once the site settings are read");
    await act(async () => thumbnail.dispatchEvent(new dom.window.Event("load"))); await flush();
    assert.ok(thumbnail.contentDocument.querySelector("style[data-nw-style]").textContent.includes("--nw-brand:#336655;"));
  } finally { await app.cleanup(); }
});
