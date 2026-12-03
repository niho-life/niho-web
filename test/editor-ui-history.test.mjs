import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { findLayer } from "./editor-layer-fixtures.mjs";
import { JSDOM } from "jsdom";
import { createMemoryPageOperationHost } from "../examples/memory-page-operation-host.mjs";
import { createPageEditingApi } from "@niho/web/editing-api";
import { createPageEditingApiClient } from "@niho/web/editing-client";
import { editDocumentById } from "@niho/web/editor-model";
import { DocumentValidationError, createBlankEmbedRegistry, pageScope, parsePageDocument } from "@niho/web/core";
import { editorShortcuts } from "../dist/editor-shortcuts.js";
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: "https://editor.example.test" });
for (const key of ["window", "document", "HTMLElement", "HTMLInputElement", "Element", "Event", "MouseEvent"]) globalThis[key] = dom.window[key];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PageEditor } = await import("@niho/web/editor");
const { createMemoryAssetLibrary } = await import("../examples/memory-asset-library.mjs");
const { renderPageToHtml } = await import("@niho/web/server");
const { parseResolvedAssets, uniqueAssetReferences } = await import("@niho/web/assets");
const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));
const flush = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
const button = (text) => [...document.querySelectorAll("button")].find((node) => node.textContent === text || node.getAttribute("aria-label") === text);
const input = (text) => [...document.querySelectorAll("label")].find((node) => node.querySelector("span")?.textContent === text)?.querySelector("input,textarea,select");
async function click(text) { const target = button(text); assert.ok(target, text); await act(async () => target.click()); await flush(); }
async function layerById(nodeId) {
  return findLayer(() => document.querySelector(`[data-node-id="${nodeId}"] button.e-layer`), async (toggle) => { await act(async () => toggle.click()); await flush(); });
}
async function clickLayer(nodeId) { const target = await layerById(nodeId); assert.ok(target, nodeId); await act(async () => target.click()); await flush(); }
/** レイヤーの行を右クリックし、メニューの項目を押す（レイヤーの操作は右クリックのメニューにある）。 */
async function layerAction(nodeId, label) {
  const target = await layerById(nodeId); assert.ok(target, nodeId);
  await act(async () => target.dispatchEvent(new dom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))); await flush();
  const item = [...document.querySelectorAll('[role="menu"][aria-label="レイヤーの操作"] [role="menuitem"]')].find((node) => node.querySelector("span")?.textContent === label);
  assert.ok(item, label); assert.equal(item.disabled, false, label); await act(async () => item.click()); await flush();
}
async function editorTab(name) { const target = [...document.querySelectorAll('.e-inspector-tabs [role="tab"]')].find((node) => node.textContent === name); assert.ok(target, name); if (target.getAttribute("aria-selected") !== "true") await act(async () => target.click()); await flush(); }
/** ブラウザの再読込と同じく、エディタを開き直して保存済みの文書を読み直す。 */
let reloadEditor = async () => {};
const pageRow = (title) => [...document.querySelectorAll("button.e-page")].find((node) => node.querySelector(".e-page-name")?.textContent === title);
async function clickPage(title) { const target = pageRow(title); assert.ok(target, title); await act(async () => target.click()); await flush(); }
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
async function setup(options = {}) {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  const calls = { reads: [], saves: [], prepares: [], releases: [] }; let stored = structuredClone(options.document ?? fixture), version = "v1";
  const adapter = {
    listSites: async () => [{ id: "demo", name: "デモサイト", domains: ["https://example.test"] }],
    listPages: async () => [{ siteId: "demo", pageId: "home", locale: "ja-JP", title: "ホーム" }, { siteId: "demo", pageId: "other", locale: "ja-JP", title: "別ページ" }],
    readDocument: async (target) => { calls.reads.push(structuredClone(target)); return { document: { ...structuredClone(stored), pageId: target.pageId, locale: target.locale }, version, releases: [{ revision: 1, label: "最初の公開" }], ...(options.locks ? { locks: options.locks } : {}), ...(options.readOnly ? { readOnly: options.readOnly } : {}), ...(options.englishPublication ? { englishPublication: options.englishPublication } : {}) }; },
    saveDraft: async (request) => {
      calls.saves.push(structuredClone(request));
      if (options.save) return options.save(request);
      stored = { ...structuredClone(request.document), revision: stored.revision + 1 }; version = `v${Number(version.slice(1)) + 1}`; return { status: "saved", version, revision: stored.revision };
    },
    prepareRelease: async (request) => { calls.prepares.push(request); return { ...request, confirmationToken: "reviewed-token", domain: options.domain ?? "https://example.test", changes: [{ path: "見出し", before: "現在の見出し", after: "編集した見出し" }] }; },
    release: async (request) => { calls.releases.push(request); return { status: "released", snapshot: { document: stored, version: "released-v3" } }; },
    ...options.adapter
  };
  let mount = 0;
  const render = async () => {
    await act(async () => root.render(createElement(PageEditor, { key: ++mount, adapter, ...(options.blocks ? { blocks: options.blocks } : {}), ...(options.insertableBlocks ? { insertableBlocks: options.insertableBlocks } : {}), ...(options.assets ? { assets: options.assets } : {}), ...options.props }))); await flush();
    const frame = document.querySelector("iframe"); if (frame) await act(async () => frame.dispatchEvent(new dom.window.Event("load")));
  };
  await render(); reloadEditor = render;
  return { calls, adapter, root, stored: () => stored, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}

const sitePages = () => [
  { siteId: "demo", pageId: "home", locale: "ja-JP", title: "ホーム", path: "/" },
  { siteId: "demo", pageId: "about", locale: "ja-JP", title: "私たちについて", path: "/about" },
  { siteId: "demo", pageId: "badminton", locale: "ja-JP", title: "バドミントン", path: "/circles/badminton" },
  { siteId: "demo", pageId: "go", locale: "ja-JP", title: "囲碁", path: "/circles/kamakura-go", visibility: "private" },
  { siteId: "demo", pageId: "experience", locale: "ja-JP", title: "体験詳細", path: "/experiences/[slug]", kind: "template" },
  { siteId: "demo", pageId: "header", locale: "ja-JP", title: "ヘッダー", kind: "shared" }
];
/** ページ操作とサイト設定を実装したホスト。 */
function pageHost(overrides = {}) {
  const calls = { lists: 0, prepares: [], applies: [], settingsReads: 0, settingsSaves: [] };
  let pages = sitePages(), settings = { title: "デモサイト", description: "サイトの説明", locale: "ja" }, settingsVersion = 1;
  const adapter = {
    listSites: async () => [{ id: "demo", name: "デモサイト", domains: ["https://example.test"], structuredData: [{ id: "organization", label: "組織", description: "運営者の名前とロゴ" }] }, { id: "second", name: "別サイト", domains: ["https://second.example.test"] }],
    listPages: async (siteId) => { calls.lists++; return siteId === "demo" ? structuredClone(pages) : [{ siteId, pageId: "home", locale: "ja-JP", title: "別のホーム", path: "/" }]; },
    preparePageChange: async (change) => {
      calls.prepares.push(structuredClone(change));
      return overrides.prepare?.(change) ?? { change, confirmationToken: "page-token", domain: "https://example.test", impact: { before: "https://example.test/about", after: "https://example.test/company",
        redirect: { from: "https://example.test/about", to: "https://example.test/company" }, linkedFrom: [{ pageId: "home", locale: "ja-JP", title: "ホーム", count: 2 }], navigation: ["ヘッダー"], notes: ["sitemap の URL が変わります。"] } };
    },
    applyPageChange: async (plan) => {
      calls.applies.push(structuredClone(plan));
      if (overrides.apply) return overrides.apply(plan);
      pages = pages.map((page) => page.pageId === plan.change.target.pageId ? { ...page, title: plan.change.title, path: plan.change.path } : page);
      return { status: "applied", page: pages.find((page) => page.pageId === plan.change.target.pageId) };
    },
    readSiteSettings: async () => { calls.settingsReads++; return { settings: structuredClone(settings), version: `s${settingsVersion}` }; },
    saveSiteSettings: async (request) => {
      calls.settingsSaves.push(structuredClone(request));
      if (overrides.saveSettings) return overrides.saveSettings(request);
      if (request.expectedVersion !== `s${settingsVersion}`) return { status: "conflict" };
      settings = request.settings; settingsVersion++; return { status: "saved", version: `s${settingsVersion}` };
    }
  };
  return { calls, adapter, setSettings: (next) => { settings = next; settingsVersion++; } };
}
const dialog = () => document.querySelector('[role="dialog"]');
/** 右レールの対象セレクタから「ページ」「サイト」を開き、その内容を返す。 */
async function panel(name) {
  const select = document.querySelector('.e-inspector-context select[aria-label="編集する対象"]');
  assert.ok(select, name); await change(select, name === "ページ" ? "page" : "site");
  return document.querySelector(".e-right .e-inspector-content");
}
const inputIn = (root, text) => [...root.querySelectorAll("label")].find((node) => node.querySelector("span")?.textContent === text)?.querySelector("input,textarea,select");
const buttonIn = (root, text) => [...root.querySelectorAll("button")].find((node) => node.textContent === text);
async function press(target) { assert.ok(target); await act(async () => target.click()); await flush(); }
const treeShape = (list = document.querySelector(".e-page-tree")) => [...list.children].map((item) => {
  const folder = item.querySelector(":scope > .e-folder");
  return folder ? { [folder.textContent]: treeShape(item.querySelector(":scope > ul")) } : item.querySelector(".e-page-name").textContent;
});

const settle = async () => { await flush(); await flush(); };
const mountedAssetPanel = () => document.querySelector('[aria-label="アセットライブラリ"]');
const assetPanel = () => { const panel = mountedAssetPanel(); return panel && !panel.closest("[hidden]") ? panel : null; };
async function tool(name) { const label = name === "アセット" && !document.querySelector('.e-tools button[title="アセット"]') ? "アップロード" : name; const target = document.querySelector(`.e-tools button[title="${label}"]`); assert.ok(target, label); await act(async () => target.click()); await flush(); }
const { createBrowserRecoveryStore, RecoveryTooLargeError } = await import("../dist/history.js");
const advance = async (t, ms) => { await act(async () => t.mock.timers.tick(ms)); await flush(); };
async function waitFor(condition, description, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}
const status = () => document.querySelector('[role="status"]').textContent;
const toolbarButton = (text) => [...document.querySelectorAll(".e-inspector-actions button,.e-preview-exit")].find((node) => node.textContent === text || node.getAttribute("aria-label") === text);
const homeTarget = { siteId: "demo", pageId: "home", locale: "ja-JP" };
const localTime = (value) => { const date = new Date(value), pad = (number) => String(number).padStart(2, "0"); return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`; };
function memoryStorage() {
  const data = new Map();
  return { get length() { return data.size; }, key: (index) => [...data.keys()][index] ?? null, getItem: (key) => data.has(key) ? data.get(key) : null, setItem: (key, value) => { data.set(key, String(value)); }, removeItem: (key) => { data.delete(key); } };
}
const recoveryKey = "niho-web:recovery:v1:staff:demo/home/ja-JP";

test("a host without the new methods and props keeps manual saving and shows no history, autosave or recovery controls", async () => {
  const app = await setup();
  try {
    assert.equal(toolbarButton("履歴"), undefined); assert.equal(document.querySelector('[role="switch"]'), null);
    assert.equal(document.querySelector(".e-recovery"), null); assert.equal(document.querySelector(".e-versions"), null);
    assert.equal(status(), "保存済み");
    await change(input("ページタイトル"), "手動の編集"); assert.equal(status(), "未保存の変更あり");
    assert.equal(app.calls.saves.length, 0);
    await click("下書き保存"); assert.match(status(), /^保存済み（\d{2}:\d{2}）$/);
    await click("公開"); assert.ok(!dialog().textContent.includes("影響するコンポーネント"));
  } finally { await app.cleanup(); }
});

test("save problems show conflict, login and failure states with retry or compare while keeping the edit", async () => {
  let mode = "auth";
  const app = await setup({ save: async () => {
    if (mode === "auth") throw { status: 401 }; if (mode === "forbidden") throw { status: 403 }; if (mode === "fail") throw new Error("server");
    if (mode === "invalid") throw new DocumentValidationError("$.body[0].children[1]", "icon requires role img and aria-label");
    return mode === "conflict" ? { status: "conflict" } : { status: "saved", version: "v2", revision: 2 };
  } });
  try {
    await change(input("ページタイトル"), "残す編集"); await click("下書き保存");
    assert.equal(status(), "ログインを確認してください"); assert.ok(toolbarButton("再試行")); assert.equal(toolbarButton("比較する"), undefined);
    assert.match(document.querySelector(".e-inspector-actions .e-status-detail").textContent, /再度ログイン/);
    assert.equal(document.querySelector(".e-notice"), null);
    mode = "forbidden"; await press(toolbarButton("再試行")); assert.equal(status(), "ログインを確認してください");
    mode = "fail"; await press(toolbarButton("再試行")); assert.equal(status(), "保存できませんでした");
    // 保存が文書の検査で拒否したら、位置と理由を見せる（#775）。
    mode = "invalid"; await press(toolbarButton("再試行")); assert.equal(status(), "保存できませんでした");
    assert.ok(document.querySelector(".e-inspector-actions .e-status-detail").textContent.includes("$.body[0].children[1]: icon requires role img and aria-label"));
    assert.equal(document.querySelector(".e-notice"), null);
    mode = "conflict"; await press(toolbarButton("再試行"));
    assert.equal(status(), "競合しています"); assert.ok(toolbarButton("比較する")); assert.equal(toolbarButton("再試行"), undefined);
    assert.ok(dialog(), "a manual conflict opens the comparison"); await press(buttonIn(dialog(), "閉じて編集を続ける")); assert.equal(dialog(), null);
    await press(toolbarButton("比較する")); assert.ok(dialog()); await press(buttonIn(dialog(), "閉じて編集を続ける"));
    mode = "saved"; await click("下書き保存");
    assert.match(status(), /^保存済み（\d{2}:\d{2}）$/); assert.equal(toolbarButton("再試行"), undefined); assert.equal(toolbarButton("比較する"), undefined);
    assert.equal(input("ページタイトル").value, "残す編集"); assert.ok(app.calls.saves.every((request) => request.expectedVersion === "v1"));
  } finally { await app.cleanup(); }
});

test("autosave is always on, saves the scheduled target after the delay, waits for valid input and pauses after a conflict", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let version = 1, conflict = false;
  const app = await setup({ props: { autosave: { delayMs: 100 } }, save: async (request) => conflict ? { status: "conflict" } : { status: "saved", version: `v${++version}`, revision: request.document.revision + 1 } });
  try {
    // STUDIO と同じく自動保存は常に有効。切り替えのスイッチと「下書き保存」のボタンは出さない。
    assert.equal(document.querySelector('[role="switch"]'), null); assert.equal(toolbarButton("下書き保存"), undefined);
    assert.equal(document.querySelector(".e-status").classList.contains("is-saved"), true, "読み込んだ文書が保存済みなら「✓」を付ける");
    await change(input("ページタイトル"), "自動で保存"); assert.equal(status(), "自動保存を待っています"); assert.equal(app.calls.saves.length, 0);
    assert.equal(document.querySelector(".e-status").classList.contains("is-saved"), false, "保存を待つ間は「✓」を付けない");
    await advance(t, 100);
    assert.equal(app.calls.saves.length, 1); assert.deepEqual(app.calls.saves[0].target, homeTarget); assert.equal(app.calls.saves[0].expectedVersion, "v1"); assert.equal(app.calls.saves[0].trigger, "autosave");
    assert.equal(app.calls.saves[0].document.title, "自動で保存"); assert.match(status(), /^保存済み（\d{2}:\d{2}）$/);
    await clickLayer("link"); await editorTab("設定"); await change(input("リンク先 URL"), "/news"); await change(input("リンク先 URL"), "javascript:alert(1)");
    assert.equal(status(), "入力を確認中");
    await advance(t, 100); assert.equal(app.calls.saves.length, 1, "no autosave while an invalid input is pending");
    await click("入力を取り消す"); await advance(t, 100);
    assert.equal(app.calls.saves.length, 2); assert.equal(app.calls.saves[1].expectedVersion, "v2"); assert.equal(app.calls.saves[1].document.body[0].children[2].attrs.href, "/news");
    conflict = true; await click("ページ全体"); await change(input("ページタイトル"), "競合する編集"); await advance(t, 100);
    assert.equal(app.calls.saves.length, 3); assert.equal(status(), "競合しています"); assert.ok(toolbarButton("比較する")); assert.equal(dialog(), null);
    await change(input("ページタイトル"), "さらに編集"); await advance(t, 100); assert.equal(app.calls.saves.length, 3, "autosave pauses after a conflict");
  } finally { await app.cleanup(); }
});

test("an offline autosave failure retries once when the connection returns", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let online = true, drop = true, fail = true, version = 1;
  Object.defineProperty(dom.window.navigator, "onLine", { configurable: true, get: () => online });
  const app = await setup({ props: { autosave: { delayMs: 100 } }, save: async (request) => {
    if (drop) { drop = false; online = false; throw new Error("network"); }
    if (fail) throw new Error("server");
    return { status: "saved", version: `v${++version}`, revision: request.document.revision + 1 };
  } });
  try {
    await change(input("ページタイトル"), "オフラインの編集"); await advance(t, 100);
    assert.equal(app.calls.saves.length, 1); assert.equal(status(), "オフラインです"); assert.ok(toolbarButton("再試行"));
    await advance(t, 300); assert.equal(app.calls.saves.length, 1);
    online = true; await act(async () => dom.window.dispatchEvent(new dom.window.Event("online"))); await flush();
    assert.equal(app.calls.saves.length, 2); assert.equal(status(), "保存できませんでした");
    await advance(t, 300); await act(async () => dom.window.dispatchEvent(new dom.window.Event("online"))); await flush();
    assert.equal(app.calls.saves.length, 2, "only one retry per offline failure");
    await click("右パネルを閉じる");
    assert.match(document.querySelector(".e-canvas-feedback .e-status-detail").textContent, /編集内容を保持/);
    assert.equal(document.querySelector(".e-notice"), null);
    fail = false; await press(toolbarButton("再試行")); assert.equal(app.calls.saves.length, 3);
    assert.equal(document.querySelector(".e-canvas-feedback"), null);
    await click("右パネルを開く"); assert.match(status(), /^保存済み/);
  } finally { delete dom.window.navigator.onLine; await app.cleanup(); }
});

test("the unsaved-changes dialog can save and then move, and stays on the page when that save fails", async () => {
  let fail = true;
  const app = await setup({ save: async () => { if (fail) throw new Error("server"); return { status: "saved", version: "v2", revision: 2 }; } });
  try {
    await change(input("ページタイトル"), "移動前の編集"); await clickPage("別ページ");
    await click("保存して移動");
    assert.equal(dialog(), null); assert.equal(status(), "保存できませんでした"); assert.equal(pageRow("ホーム").getAttribute("aria-current"), "page"); assert.equal(input("ページタイトル").value, "移動前の編集");
    fail = false; await clickPage("別ページ"); await click("保存して移動");
    assert.equal(app.calls.saves.length, 2); assert.equal(app.calls.saves[1].document.title, "移動前の編集");
    assert.equal(pageRow("別ページ").getAttribute("aria-current"), "page"); assert.equal(app.calls.reads.at(-1).pageId, "other"); assert.equal(status(), "保存済み");
    await change(input("ページタイトル"), "別の編集"); await change(input("ページタイトル"), "");
    await clickPage("ホーム"); assert.ok(dialog()); assert.equal(buttonIn(dialog(), "保存して移動"), undefined, "pending input cannot be saved");
  } finally { await app.cleanup(); }
});

test("page load failures can be retried in the canvas without losing edits on the open page", async () => {
  const reads = [];
  let failingPage = "home";
  const app = await setup({ adapter: { readDocument: async (target) => {
    reads.push(target.pageId);
    if (target.pageId === failingPage) throw new Error("接続を確認してください。");
    return { document: { ...structuredClone(fixture), ...target }, version: "v1" };
  } } });
  const failure = () => document.querySelector(".e-canvas .e-load-failure");
  try {
    assert.match(failure().textContent, /「ホーム」を開けませんでした。/);
    assert.equal(document.querySelector(".e-notice"), null);
    failingPage = null;
    await press(buttonIn(failure(), "再試行"));
    assert.equal(failure(), null);
    assert.equal(pageRow("ホーム").getAttribute("aria-current"), "page");

    failingPage = "other";
    await clickPage("別ページ");
    assert.match(failure().textContent, /「別ページ」を開けませんでした。/);
    assert.equal(document.querySelector(".e-notice"), null);
    assert.equal(pageRow("ホーム").getAttribute("aria-current"), "page");
    await change(input("ページタイトル"), "開いているページの編集");

    failingPage = null;
    await press(buttonIn(failure(), "再試行"));
    assert.deepEqual(reads, ["home", "home", "other"]);
    assert.equal(input("ページタイトル").value, "開いているページの編集");
    await click("保存して移動");
    assert.deepEqual(reads, ["home", "home", "other", "other"]);
    assert.equal(app.calls.saves[0].document.title, "開いているページの編集");
    assert.equal(pageRow("別ページ").getAttribute("aria-current"), "page");
    assert.equal(failure(), null);
  } finally { await app.cleanup(); }
});

test("the page switcher follows the explicit language counterpart and remembers successful loads with panels closed", async () => {
  const ja = { siteId: "demo", pageId: "home", locale: "ja-JP", title: "ホーム", path: "/", alternatePage: { pageId: "home-en", locale: "en-US" } };
  const en = { siteId: "demo", pageId: "home-en", locale: "en-US", title: "Home", path: "/en", alternatePage: { pageId: "home", locale: "ja-JP" } };
  const another = { siteId: "demo", pageId: "about", locale: "ja-JP", title: "別ページ", path: "/about" };
  const reads = [];
  let fail = true;
  const app = await setup({ adapter: {
    listPages: async () => [ja, en, another],
    readDocument: async (target) => {
      reads.push(target);
      if (target.pageId === en.pageId && fail) throw new Error("テスト用の一時的な失敗");
      return { document: { ...structuredClone(fixture), ...target }, version: "v1" };
    }
  } });
  const summary = () => document.querySelector(".e-canvas .e-page-switcher summary");
  const menu = () => summary().parentElement.querySelector(".e-menu");
  try {
    await clickPage("別ページ"); await clickPage("ホーム");
    await click("レイヤー"); await clickLayer("hero");
    const context = () => document.querySelector(".e-inspector-context strong")?.textContent;
    const selected = context();
    assert.ok(selected);
    await click("左パネルを閉じる");
    await press(summary());
    assert.match(summary().textContent, /ホーム.*日本語/u);
    const alternate = [...menu().querySelectorAll("button")].find((entry) => entry.textContent.includes("英語") && entry.textContent.includes("/en"));
    await press(alternate);
    assert.match(document.querySelector(".e-load-failure").textContent, /Home/u);
    assert.equal(context(), selected);
    assert.match(summary().textContent, /ホーム/u);
    assert.ok(!menu().querySelector('[aria-label="最近開いたページ"]').textContent.includes("Home"));
    fail = false;
    await press(buttonIn(document.querySelector(".e-load-failure"), "再試行"));
    assert.equal(reads.at(-1).pageId, "home-en");
    assert.equal(reads.at(-1).locale, "en-US");
    assert.match(summary().textContent, /Home.*\/en.*英語/u);
    await click("右パネルを閉じる");
    await press(summary());
    await press(menu().querySelector('[aria-label="最近開いたページ"] button'));
    assert.match(summary().textContent, /別ページ/u);
  } finally { await app.cleanup(); }
});

test("the conflict comparison shows the diff, overwrites with the latest version only after confirmation, or discards to the latest", async () => {
  const latest = { ...structuredClone(fixture), title: "他の人のタイトル", revision: 5 };
  function host(saveResults, readFails = 0) {
    let reads = 0, failures = readFails;
    return { save: async () => saveResults.shift(), adapter: { readDocument: async (target) => {
      if (++reads === 1) return { document: { ...structuredClone(fixture), pageId: target.pageId }, version: "v1" };
      if (failures-- > 0) throw new Error("offline");
      return { document: { ...structuredClone(latest), pageId: target.pageId }, version: "v9" };
    } } };
  }
  const app = await setup(host([{ status: "conflict" }, { status: "saved", version: "v10", revision: 6 }], 1));
  try {
    await change(input("ページタイトル"), "私の編集"); await click("下書き保存");
    assert.ok(dialog().textContent.includes("最新の内容を取得できませんでした。編集内容は保持しています。"));
    await press(buttonIn(dialog(), "再試行"));
    const text = dialog().textContent;
    for (const expected of ["変更箇所", "最新の保存内容", "あなたの編集", "ページタイトル", "他の人のタイトル", "私の編集"]) assert.ok(text.includes(expected), expected);
    const overwrite = buttonIn(dialog(), "あなたの編集で上書き保存"); assert.equal(overwrite.disabled, true);
    await act(async () => dialog().querySelector('input[type="checkbox"]').click()); assert.equal(overwrite.disabled, false);
    await press(overwrite);
    assert.equal(app.calls.saves.length, 2); assert.equal(app.calls.saves[1].expectedVersion, "v9"); assert.equal(app.calls.saves[1].document.revision, 5); assert.equal(app.calls.saves[1].document.title, "私の編集");
    assert.equal(dialog(), null); assert.match(status(), /^保存済み/); assert.equal(button("下書き保存").disabled, true);
  } finally { await app.cleanup(); }
  const discard = await setup(host([{ status: "conflict" }]));
  try {
    await change(input("ページタイトル"), "捨てる編集"); await click("下書き保存");
    await press(buttonIn(dialog(), "最新の内容を読み込む（あなたの編集を破棄）"));
    assert.equal(dialog(), null); assert.equal(input("ページタイトル").value, "他の人のタイトル"); assert.equal(status(), "保存済み"); assert.equal(button("下書き保存").disabled, true);
    await change(input("ページタイトル"), "最新から編集"); await click("下書き保存"); assert.equal(discard.calls.saves.at(-1).expectedVersion, "v9");
  } finally { await discard.cleanup(); }
});

test("recovery offers unsaved work after a load, restores it as an undoable edit and is cleared after saving", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const storage = memoryStorage(), store = createBrowserRecoveryStore({ scope: "staff", storage });
  const updatedAt = new Date(Date.now() - 60_000).toISOString();
  store.write({ target: homeTarget, baseVersion: "v1", baseRevision: 1, document: { ...structuredClone(fixture), title: "端末の編集" }, updatedAt });
  const app = await setup({ props: { recovery: store } });
  try {
    await flush();
    const banner = document.querySelector(".e-recovery");
    assert.equal(banner.getAttribute("role"), "status");
    assert.ok(banner.closest(".e-right"));
    assert.ok(banner.textContent.includes(`保存されていない変更があります（${localTime(updatedAt)}）`)); assert.ok(!banner.textContent.includes("その後"));
    await click("右パネルを閉じる");
    await press(buttonIn(document.querySelector(".e-canvas-feedback .e-recovery"), "比較する")); assert.ok(dialog().textContent.includes("端末に残っていた内容")); assert.ok(dialog().textContent.includes("保存済みの内容"));
    await press(buttonIn(dialog(), "閉じる"));
    await click("右パネルを開く");
    await press(buttonIn(document.querySelector(".e-recovery"), "復元する"));
    assert.equal(document.querySelector(".e-recovery"), null); assert.equal(input("ページタイトル").value, "端末の編集"); assert.equal(status(), "未保存の変更あり");
    assert.equal(document.querySelector(".e-notice"), null);
    await click("元に戻す"); assert.equal(input("ページタイトル").value, fixture.title); await click("やり直す");
    await advance(t, 800);
    const stored = JSON.parse(storage.getItem(recoveryKey));
    assert.equal(stored.document.title, "端末の編集"); assert.equal(stored.baseVersion, "v1"); assert.deepEqual(Object.keys(stored), ["v", "target", "baseVersion", "baseRevision", "document", "updatedAt"]);
    await click("下書き保存"); await flush(); assert.equal(storage.getItem(recoveryKey), null);
  } finally { await app.cleanup(); }
});

test("stale recovery compares before restoring, discard removes it, identical entries are dropped and discarded navigation clears it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const storage = memoryStorage(), store = createBrowserRecoveryStore({ scope: "staff", storage });
  const write = (document, baseVersion = "v1") => store.write({ target: homeTarget, baseVersion, baseRevision: 1, document, updatedAt: new Date().toISOString() });
  write({ ...structuredClone(fixture), title: "古い基準の編集" }, "v0");
  let app = await setup({ props: { recovery: store } });
  try {
    await flush(); const banner = document.querySelector(".e-recovery");
    assert.ok(banner.textContent.includes("その後、別の保存がありました。"));
    await press(buttonIn(banner, "復元する")); assert.ok(dialog(), "a stale entry is compared first"); assert.equal(input("ページタイトル").value, fixture.title);
    assert.ok(dialog().textContent.includes("古い基準の編集"));
    await press(buttonIn(dialog(), "復元した内容で編集を続ける")); assert.equal(dialog(), null); assert.equal(input("ページタイトル").value, "古い基準の編集");
  } finally { await app.cleanup(); }
  write({ ...structuredClone(fixture), title: "捨てる退避" });
  app = await setup({ props: { recovery: store } });
  try {
    await flush(); await press(buttonIn(document.querySelector(".e-recovery"), "破棄")); await flush();
    assert.equal(document.querySelector(".e-recovery"), null); assert.equal(storage.getItem(recoveryKey), null); assert.equal(input("ページタイトル").value, fixture.title);
  } finally { await app.cleanup(); }
  write({ ...structuredClone(fixture), revision: 9 });
  app = await setup({ props: { recovery: store } });
  try {
    await flush(); assert.equal(document.querySelector(".e-recovery"), null); assert.equal(storage.getItem(recoveryKey), null);
    await change(input("ページタイトル"), "退避される編集"); await advance(t, 800);
    assert.equal(JSON.parse(storage.getItem(recoveryKey)).document.title, "退避される編集");
    await clickPage("別ページ"); await click("変更を破棄して移動"); await flush();
    assert.equal(storage.getItem(recoveryKey), null);
  } finally { await app.cleanup(); }
  const failing = { read: () => null, write: () => { throw new RecoveryTooLargeError(); }, remove: () => {} };
  app = await setup({ props: { recovery: failing } });
  try {
    await change(input("ページタイトル"), "大きな編集"); await advance(t, 800);
    assert.ok(document.querySelector(".e-notice").textContent.includes("変更が大きすぎるため端末へ退避していません。保存して作業を残してください。"));
  } finally { await app.cleanup(); }
});

function historyHost(overrides = {}) {
  const calls = { lists: [], reads: [], snapshots: [] };
  const old = structuredClone(fixture); old.title = "以前のタイトル"; old.body[0].children[0].children[0].text = "以前の見出し";
  const entries = [
    { id: "rev_3", revision: 3, kind: "autosave", createdAt: "2026-10-21T03:00:00.000Z", actor: "編集AI", actorKind: "machine", delegatedBy: "編集者A",
      operations: [{ type: "style", targetId: "hero", targetType: "element", targetTag: "section", field: "color" }] },
    { id: "rev_2", revision: 2, kind: "snapshot", createdAt: "2026-10-20T02:00:00.000Z", actor: "編集者B", label: "公開前の確認" },
    { id: "rev_1", revision: 1, kind: "publish", createdAt: "2026-10-19T01:00:00.000Z", actor: "編集者A", ...(overrides.expiredSnapshot ? { snapshotAvailable: false } : {}) }
  ];
  const adapter = {
    listRevisions: async (request) => {
      calls.lists.push(structuredClone(request)); const start = request.cursor ? Number(request.cursor) : 0;
      return { entries: entries.slice(start, start + 2), ...(start + 2 < entries.length ? { next: String(start + 2) } : {}) };
    },
    readRevision: async (request) => { calls.reads.push(structuredClone(request)); return { document: { ...structuredClone(old), pageId: request.target.pageId } }; },
    createSnapshot: async (request) => { calls.snapshots.push(structuredClone(request)); return overrides.snapshot?.(request) ?? { status: "saved", entry: { id: "snap_new", revision: 1, kind: "snapshot", createdAt: "2026-10-21T05:00:00.000Z", actor: "あなた", label: request.label } }; }
  };
  return { calls, adapter, entries };
}
const versionRows = () => [...document.querySelectorAll(".e-versions .e-version")];
const historyButton = () => document.querySelector('.e-tools [aria-label="履歴"]');

test("the version panel lists revisions, loads more, shows a revision read-only, compares it and restores it as an edit", async () => {
  const host = historyHost(), app = await setup({ adapter: host.adapter });
  try {
    const rollbackPanel = document.querySelector(".e-left .e-history");
    assert.equal(rollbackPanel.hidden, true, "版の復元操作は履歴パネルに集約する");
    await press(historyButton()); assert.equal(historyButton().getAttribute("aria-pressed"), "true");
    assert.equal(rollbackPanel.hidden, false);
    assert.ok(document.querySelector('.e-left [aria-label="履歴"]')); assert.ok(document.querySelector(".e-inspector-context"));
    assert.deepEqual(host.calls.lists[0], { target: homeTarget });
    assert.deepEqual(versionRows().map((row) => row.querySelector(".e-version-time").textContent), ["現在の編集内容", localTime(host.entries[0].createdAt), localTime(host.entries[1].createdAt)]);
    assert.ok(versionRows()[1].textContent.includes("自動保存") && versionRows()[1].textContent.includes("AI · 編集AI") && versionRows()[1].textContent.includes("委任元: 編集者A"));
    assert.ok(versionRows()[1].textContent.includes("section#hero · 見た目: color"), "履歴は変更値を含めず、操作対象と種別を表示する");
    assert.ok(versionRows()[2].textContent.includes("スナップショット") && versionRows()[2].textContent.includes("公開前の確認"));
    await click("さらに表示"); assert.deepEqual(host.calls.lists[1], { target: homeTarget, cursor: "2" });
    assert.equal(versionRows().length, 4); assert.ok(versionRows()[3].textContent.includes("公開")); assert.equal(versionRows()[3].disabled, false); assert.equal(button("さらに表示"), undefined);
    await press(versionRows()[1]);
    assert.deepEqual(host.calls.reads[0], { target: homeTarget, id: "rev_3" });
    const bar = document.querySelector(".e-history-bar");
    assert.ok(bar.textContent.includes(`${localTime(host.entries[0].createdAt)} · 自動保存`));
    for (const name of ["下書き保存", "公開", "プレビュー", "元に戻す"]) assert.equal(toolbarButton(name).disabled, true, name);
    assert.equal(buttonIn(bar, "公開版をこの版に戻す…"), undefined);
    // STUDIO と同じく、版を選んだときは「この版に戻す」と「キャンセル」だけ（#724）。内部の差分の表は出さない。
    assert.deepEqual([...bar.querySelectorAll("button")].map((node) => node.textContent), ["この版に戻す", "キャンセル"]);
    await press(buttonIn(document.querySelector(".e-history-bar"), "この版に戻す"));
    assert.equal(document.querySelector(".e-history-bar"), null); assert.equal(status(), "未保存の変更あり"); assert.equal(toolbarButton("下書き保存").disabled, false);
    assert.equal(document.querySelector(".e-notice").textContent, `${localTime(host.entries[0].createdAt)} の版に戻しました。公開すると公開中のページに反映されます。`,
      "自動保存なので「保存すると新しい版として記録」とは言わない（#711）");
    await press(historyButton()); assert.equal(input("ページタイトル").value, "以前のタイトル");
    await click("元に戻す"); assert.equal(input("ページタイトル").value, fixture.title);
  } finally { await app.cleanup(); }
});

test("expired history snapshots keep their summaries visible and cannot be opened", async () => {
  const host = historyHost({ expiredSnapshot: true }), app = await setup({ adapter: host.adapter });
  try {
    await press(historyButton()); await click("さらに表示");
    const expired = versionRows()[3];
    assert.ok(expired.textContent.includes("公開"));
    assert.ok(expired.textContent.includes("保存期間を過ぎています"));
    assert.equal(expired.disabled, true);
    assert.equal(host.calls.reads.length, 0);
  } finally { await app.cleanup(); }
});

test("a site-publishing host replaces the page publish with its own control and restores revisions only to the draft", async () => {
  const old = { ...structuredClone(fixture), title: "以前の公開版", revision: 2 };
  const holds = [];
  const app = await setup({ adapter: {
    async listRevisions() { return { entries: [
      { id: "rev-3", revision: 3, kind: "draft", createdAt: "2026-11-21T00:00:00.000Z" },
      { id: "rev-2", revision: 2, kind: "publish", createdAt: "2026-11-20T00:00:00.000Z" }
    ] }; },
    async readRevision() { return { document: old }; }
  }, props: { publishControl: ({ hold }) => { holds.push(hold); return createElement("button", { type: "button", className: "site-publish" }, "サイトを公開"); } } });
  try {
    const right = document.querySelector(".e-inspector-actions");
    assert.ok(right.querySelector(".site-publish"), "the host control sits where the page publish was");
    assert.equal([...right.querySelectorAll("button")].some((node) => node.textContent === "公開"), false, "there is no page-level publish");
    assert.equal(right.querySelector(".e-publish-target"), null);
    assert.equal(holds.at(-1), undefined, "a saved page can be published");
    await press(historyButton()); await press(versionRows()[2]);
    // 公開した版でも、戻すのは下書きへの「この版に戻す」だけ（その後のサイトの公開で反映する）。公開の取り消しはサイトの公開履歴から。
    assert.equal(button("この版を公開先へ復元"), undefined); assert.equal(buttonIn(document.querySelector(".e-history-bar"), "公開版をこの版に戻す…"), undefined);
    assert.equal(document.querySelector('.e-left [aria-label="戻す版"]'), null, "常設の「公開済みの版に戻す」は出さない");
    await press(buttonIn(document.querySelector(".e-history-bar"), "この版に戻す"));
    assert.match(document.querySelector(".e-notice").textContent, /の版に戻しました。公開すると公開中のページに反映されます。/u);
    assert.equal(app.calls.prepares.length, 0);
    assert.equal(app.calls.releases.length, 0);
    assert.equal(holds.at(-1), "保存が終わってから公開してください。", "an unsaved restore holds the site publication");
  } finally { await app.cleanup(); }
});

test("the site publication is held with the read-only reason, not only while saving", async () => {
  // 権限やロックで読み取り専用のページでは、右上の「公開」をその理由で止める（以前のページの公開ボタンと同じ）。
  const readOnly = { reason: "このページは別の人が編集中のため、読み取り専用です。" };
  const holds = [];
  const app = await setup({ readOnly, props: { publishControl: ({ hold }) => { holds.push(hold); return createElement("button", { type: "button", className: "site-publish" }, "サイトを公開"); } } });
  try {
    assert.ok(document.querySelector(".e-inspector-actions .site-publish"));
    assert.equal(holds.at(-1), readOnly.reason);
  } finally { await app.cleanup(); }
});

test("published rollback stays on the page panel when version history is not connected", async () => {
  const app = await setup();
  try {
    const rollbackPanel = document.querySelector(".e-left .e-history");
    assert.equal(rollbackPanel.hidden, false);
    await tool("スタイル");
    assert.equal(rollbackPanel.hidden, true);
  } finally { await app.cleanup(); }
});

test("published revisions can start the rollback confirmation, snapshots require a saved state, and page switches close the panel", async () => {
  let snapshotResult;
  const host = historyHost({ snapshot: () => snapshotResult }), app = await setup({ adapter: host.adapter });
  try {
    await press(historyButton()); await click("さらに表示");
    await press(versionRows()[3]);
    assert.ok(document.querySelector(".e-versions").textContent.includes("版の表示を閉じてから作成できます。"));
    await press(buttonIn(document.querySelector(".e-history-bar"), "公開版をこの版に戻す…"));
    assert.equal(app.calls.prepares[0].action, "rollback"); assert.equal(app.calls.prepares[0].revision, 1); assert.ok(dialog().textContent.includes("版 1 に戻す前の確認"));
    await press(buttonIn(dialog(), "編集に戻る")); assert.equal(document.querySelector(".e-history-bar"), null);
    const plus = document.querySelector('[aria-label="スナップショットを作成"]'); assert.equal(plus.disabled, false);
    await press(plus); const name = inputIn(dialog(), "スナップショット名"); assert.match(name.value, /^スナップショット \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);
    await change(name, "a\u0007b"); await press(buttonIn(dialog(), "作成する")); assert.ok(dialog().textContent.includes("120文字以内")); assert.equal(host.calls.snapshots.length, 0);
    snapshotResult = { status: "conflict" }; await change(inputIn(dialog(), "スナップショット名"), "公開前"); await press(buttonIn(dialog(), "作成する"));
    assert.ok(dialog().textContent.includes("保存先が更新されています（409）。最新の状態を確認してから作成してください。"));
    snapshotResult = undefined; await press(buttonIn(dialog(), "作成する"));
    assert.deepEqual(host.calls.snapshots.at(-1), { target: homeTarget, expectedVersion: "v1", label: "公開前" });
    assert.equal(dialog(), null); assert.ok(versionRows()[1].textContent.includes("公開前")); assert.ok(document.querySelector(".e-notice").textContent.includes("スナップショットを作成しました。"));
    await press(versionRows()[2]); await press(buttonIn(document.querySelector(".e-history-bar"), "この版に戻す"));
    assert.equal(document.querySelector('[aria-label="スナップショットを作成"]').disabled, true, "snapshots need a saved state");
    assert.ok(document.querySelector(".e-versions").textContent.includes("スナップショットは保存済みの状態にだけ作成できます。"));
    await press(versionRows()[4]); assert.equal(buttonIn(document.querySelector(".e-history-bar"), "公開版をこの版に戻す…").disabled, true);
    assert.ok(document.querySelector(".e-versions").textContent.includes("スナップショットは保存済みの状態にだけ作成できます。"));
    await press(buttonIn(document.querySelector(".e-history-bar"), "キャンセル"));
    await click("下書き保存"); assert.equal(document.querySelector('[aria-label="スナップショットを作成"]').disabled, false);
    await click("ページ"); assert.equal(historyButton().getAttribute("aria-pressed"), "false");
    await clickPage("別ページ"); assert.equal(document.querySelector(".e-versions"), null);
  } finally { await app.cleanup(); }
});

test("height auto is shown once in the size control", async () => {
  const doc = structuredClone(fixture); doc.body[0].style.base.height = "auto";
  const app = await setup({ document: doc });
  try {
    await tool("レイヤー"); await clickLayer("hero"); await editorTab("ボックス");
    assert.equal(input("高さ").placeholder, "");
    assert.equal(document.querySelector('select[aria-label="高さの単位"]').selectedOptions[0].textContent, "自動");
  } finally { await app.cleanup(); }
});

test("the tier band names the tier of the shown width in one line", async () => {
  const app = await setup();
  try {
    await tool("レイヤー"); await clickLayer("hero");
    const band = document.querySelector(".e-tierbar");
    assert.equal(band.textContent, "PC 1280px〜 を編集中");
    assert.equal(band.getAttribute("role"), "status");
    assert.ok(band.title.includes("狭い幅で別の値を指定していない欄にも使います"));
    assert.equal(document.querySelector(".e-tier-details"), null);
  } finally { await app.cleanup(); }
});

test("release confirmation shows the plan URL and the affected shared parts, pages and site settings", async () => {
  const app = await setup({ adapter: { prepareRelease: async (request) => ({ ...request, confirmationToken: "t", domain: "https://example.test", changes: [], url: "https://example.test/about-us",
    affected: [{ kind: "shared", name: "ヘッダー", detail: "全ページのナビゲーション" }, { kind: "page", name: "ホーム" }, { kind: "site", name: "サイト共通の設定" }] }) } });
  try {
    await click("公開"); const text = dialog().textContent;
    for (const expected of ["公開URL", "https://example.test/about-us", "影響するコンポーネント・ページ・サイト設定", "コンポーネント", "ヘッダー", "全ページのナビゲーション", "ページ", "サイト設定", "サイト共通の設定"]) assert.ok(text.includes(expected), expected);
  } finally { await app.cleanup(); }
});

test("ページ名だけを許可するホストでは追加・複製・非公開操作を出さずURL入力を読み取り専用にする", async () => {
  const page = { siteId: "demo", pageId: "home", locale: "ja-JP", title: "ホーム", path: "/", kind: "page" };
  const app = await setup({ adapter: { listPages: async () => [page], pageChangeActions: ["update"], pagePathEditable: false,
    preparePageChange: async () => { throw new Error("このテストでは反映しない"); }, applyPageChange: async () => { throw new Error("このテストでは反映しない"); } } });
  try {
    assert.equal(button("ページを追加"), undefined);
    await click("ホーム の操作");
    const menu = document.querySelector('[role="menu"]');
    assert.deepEqual([...menu.querySelectorAll('[role="menuitem"]')].map((node) => node.textContent), ["ページ名を変更"]);
    await click("ページ名を変更");
    assert.equal(dialog().getAttribute("aria-label"), "ページ名を変更");
    const path = [...dialog().querySelectorAll("input")].find((node) => node.value === "/");
    assert.equal(path.readOnly, true);
    assert.ok(dialog().textContent.includes("URL変更はまだ利用できません"));
    await click("キャンセル");
    await panel("ページ");
    assert.ok(button("ページ名を変更"));
    assert.equal(document.querySelector('.e-page-settings [role="switch"]'), null);
  } finally { await app.cleanup(); }
});

test("URL変更対応ホストでもホームのURLは固定し、ページ名だけ変更できると示す", async () => {
  const host = pageHost(), app = await setup({ adapter: { ...host.adapter, pagePathEditable: true } });
  try {
    await click("ホーム の操作");
    assert.ok(button("ページ名を変更"));
    await click("ページ名を変更");
    assert.equal(dialog().getAttribute("aria-label"), "ページ名を変更");
    assert.equal(inputIn(dialog(), "URL パス").readOnly, true);
    assert.ok(dialog().textContent.includes("ホームのURLは固定です"));
    await click("キャンセル");
    await panel("ページ");
    assert.ok(button("ページ名を変更"));
  } finally { await app.cleanup(); }
});

function pageOperationsAdapter(normalize = (document) => document) {
  let canonical = parsePageDocument(fixture), version = "v1";
  const operations = [];
  return {
    operations, saved: () => canonical,
    external(document) { canonical = { ...document, revision: canonical.revision + 1 }; version = `v${canonical.revision}`; },
    adapter: {
      async readDocument() { return { version, document: structuredClone(canonical) }; },
      async applyOperations(request) {
        operations.push(request);
        if (request.baseVersion !== version) return { status: "conflict" };
        let next = canonical;
        for (const operation of request.operations) next = editDocumentById(next, operation);
        canonical = { ...normalize(next), revision: canonical.revision + 1 };
        version = `v${canonical.revision}`;
        return { status: "applied", version, revision: canonical.revision, document: structuredClone(canonical) };
      }
    },
  };
}

test("operation-connected editor saves text and inverse/forward edits, then reloads the canonical draft", async () => {
  const host = pageOperationsAdapter();
  const app = await setup({ adapter: host.adapter });
  try {
    await clickLayer("heading"); await change(input("テキスト"), "海のそばで暮らす");
    await click("下書き保存");
    assert.equal(app.calls.saves.length, 0);
    assert.deepEqual(host.operations[0].operations, [{ type: "text", parentId: "heading", childPath: [0], value: "海のそばで暮らす",
      preconditions: { parentId: "heading", oldValue: fixture.body[0].children[0].children[0].text, textPathContext: [{ type: "target" }] } }]);
    assert.ok(JSON.stringify(host.operations[0]).length < 1024);
    await click("元に戻す"); await click("下書き保存");
    assert.deepEqual(host.operations[1].operations[0].preconditions, { parentId: "heading", oldValue: "海のそばで暮らす", textPathContext: [{ type: "target" }] });
    assert.equal(host.operations[1].operations[0].value, fixture.body[0].children[0].children[0].text);
    await click("やり直す"); await click("下書き保存");
    assert.deepEqual(host.operations[2].operations[0].preconditions, { parentId: "heading", oldValue: fixture.body[0].children[0].children[0].text, textPathContext: [{ type: "target" }] });
    assert.equal(host.operations[2].operations[0].value, "海のそばで暮らす");
    await reloadEditor(); await clickLayer("heading");
    assert.equal(input("テキスト").value, "海のそばで暮らす");
  } finally { await app.cleanup(); }
});

test("operation-connected editor retains the retry ID and reapplies edits made during canonical acknowledgment", async () => {
  const host = pageOperationsAdapter((document) => ({ ...document, meta: { description: "Canonical host field" } }));
  const send = host.adapter.applyOperations;
  let complete, firstResponse;
  const attempts = [];
  host.adapter.applyOperations = async (request) => {
    attempts.push(request);
    if (attempts.length === 1) {
      firstResponse = await send(request);
      throw new Error("response lost");
    }
    if (attempts.length !== 2) return send(request);
    await new Promise((resolve) => { complete = resolve; });
    return firstResponse;
  };
  const app = await setup({ adapter: host.adapter });
  try {
    await change(input("ページタイトル"), "一度目の編集"); await click("下書き保存");
    await click("下書き保存");
    await change(input("ページタイトル"), "応答中にも編集");
    await act(async () => complete()); await flush();
    assert.equal(attempts[0].operationId, attempts[1].operationId);
    assert.equal(input("ページタイトル").value, "応答中にも編集");
    await click("下書き保存");
    assert.equal(attempts[2].baseVersion, "v2");
    assert.notEqual(attempts[2].operationId, attempts[1].operationId);
    assert.deepEqual(attempts[2].operations, [{ type: "title", value: "応答中にも編集" }]);
    await click("元に戻す"); await click("下書き保存");
    assert.deepEqual(attempts[3].operations, [{ type: "title", value: "一度目の編集" }]);
    assert.equal(host.saved().meta.description, "Canonical host field");
    assert.equal(app.calls.saves.length, 0);
  } finally { await app.cleanup(); }
});

test("operation conflict keeps the local queue and retries a CLI write only after review", async () => {
  const storage = createMemoryPageOperationHost([{ document: fixture, version: "v1" }]);
  const api = createPageEditingApi({
    ...storage,
    async authenticate(request) {
      const clientKind = request.headers.get("Authorization") === "Bearer gui" ? "gui" : "cli";
      return { kind: clientKind === "gui" ? "human" : "machine", subject: "editor", clientKind };
    },
    async authorize() { return true; },
  });
  const clientFor = (clientKind) => createPageEditingApiClient({
    origin: "https://edit.example", siteId: homeTarget.siteId, headers: { Authorization: `Bearer ${clientKind}` },
    fetch: (url, options) => api(new Request(url, options))
  });
  const cli = clientFor("cli"), gui = clientFor("gui"), operations = [];
  const app = await setup({ adapter: {
    readDocument: (target, signal) => gui.read(target, signal),
    applyOperations: ({ target, ...request }, signal) => {
      operations.push(request);
      return gui.applyOperations(target, request, signal);
    },
  } });
  try {
    await change(input("ページタイトル"), "GUIの編集");
    const external = await cli.applyOperations(homeTarget, {
      baseVersion: "v1", operationId: crypto.randomUUID(), operations: [{ type: "meta", field: "description", value: "CLIの編集" }]
    });
    assert.equal(external.status, "applied");
    await click("下書き保存");
    let retry;
    await waitFor(() => { retry = button("最新に適用して保存"); return Boolean(retry); }, "operation conflict retry");
    assert.ok(retry?.disabled);
    assert.equal(input("ページタイトル").value, "GUIの編集");
    const confirm = document.querySelector('[role="dialog"] input[type="checkbox"]');
    await act(async () => confirm.click()); await flush();
    await click("最新に適用して保存");
    assert.equal(operations.length, 2);
    assert.equal(operations[1].baseVersion, external.version);
    assert.notEqual(operations[1].operationId, operations[0].operationId);
    // 再適用は画面イベントから非同期で始まるので、hostのjournalへ反映された後で検証する。
    await waitFor(() => storage.readJournal().length >= 2, "reapplied operation journal entry");
    assert.equal(storage.readJournal().length, 2);
    const { document: saved } = await cli.read(homeTarget);
    assert.equal(saved.title, "GUIの編集");
    assert.equal(saved.meta.description, "CLIの編集");
    assert.deepEqual(storage.readJournal().map(({ actor }) => actor.clientKind), ["cli", "gui"]);
    assert.equal(app.calls.saves.length, 0);
  } finally { await app.cleanup(); }
});

test("an overlapping operation conflict retains the draft in the configured recovery store", async () => {
  const host = pageOperationsAdapter(), recovered = [];
  const store = { read: () => null, write: (entry) => recovered.push(entry), remove() {} };
  const app = await setup({ adapter: host.adapter, props: { recovery: store } });
  try {
    await change(input("ページタイトル"), "復元できる GUI の編集");
    host.external({ ...host.saved(), title: "同じ項目を CLI で編集" });
    await click("下書き保存");
    assert.equal(button("最新に適用して保存"), undefined);
    assert.ok(button("あなたの編集で上書き保存")?.disabled);
    assert.equal(recovered.at(-1).document.title, "復元できる GUI の編集");
    assert.equal(input("ページタイトル").value, "復元できる GUI の編集");
  } finally { await app.cleanup(); }
});


test("an operation-connected editor saves duplication and its inverse", async () => {
  const host = pageOperationsAdapter();
  const app = await setup({ adapter: host.adapter });
  try {
    await layerAction("heading", "複製"); await click("下書き保存");
    const copy = host.saved().body[0].children[1];
    assert.notEqual(copy.id, "heading");
    assert.deepEqual(host.operations[0].operations, [{ type: "duplicate", nodeId: "heading" }]);
    await click("元に戻す"); await click("下書き保存");
    assert.deepEqual(host.operations[1].operations, [{ type: "remove", nodeId: copy.id }]);
    assert.equal(app.calls.saves.length, 0);
  } finally { await app.cleanup(); }
});

test("operation-connected autosave sends the queue and falls back for a restored document", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = pageOperationsAdapter(), recovery = {
    read() { return { target: homeTarget, document: { ...fixture, title: "端末に退避した編集" }, baseRevision: fixture.revision, baseVersion: "v1", updatedAt: new Date().toISOString() }; },
    write() {}, remove() {}
  };
  const app = await setup({ adapter: host.adapter, props: { recovery, autosave: { delayMs: 100 } } });
  try {
    await click("破棄");
    await change(input("ページタイトル"), "自動保存する編集");
    await advance(t, 100);
    assert.equal(host.operations.length, 1);
    assert.deepEqual(host.operations[0].operations, [{ type: "title", value: "自動保存する編集" }]);
    assert.equal(app.calls.saves.length, 0);
  } finally { await app.cleanup(); }
  const restored = await setup({ adapter: host.adapter, props: { recovery }, save: async (request) => {
    host.external(request.document);
    return { status: "saved", version: `v${host.saved().revision}`, revision: host.saved().revision };
  } });
  try {
    await click("復元する");
    await click("復元した内容で編集を続ける");
    await click("下書き保存");
    assert.equal(restored.calls.saves.length, 1);
    assert.equal(restored.calls.saves[0].document.title, "端末に退避した編集");
    assert.equal(host.operations.length, 1);
    await change(input("ページタイトル"), "次の編集は操作で保存");
    await click("下書き保存");
    assert.equal(restored.calls.saves.length, 1);
    assert.deepEqual(host.operations[1].operations, [{ type: "title", value: "次の編集は操作で保存" }]);
  } finally { await restored.cleanup(); }
});
