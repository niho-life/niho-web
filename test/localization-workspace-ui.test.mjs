import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { createLocalizationMemory } from "../examples/localization-workspace-memory.mjs";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://studio.example.test/translations", pretendToBeVisual: true });
for (const key of ["window", "document", "navigator", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLIFrameElement", "Element", "Node", "Event", "MouseEvent", "KeyboardEvent", "FocusEvent", "MessageEvent", "DOMParser", "File"]) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { LocalizationItemWorkspace, LocalizationWorkspace } = await import("../dist/localization-workspace.js");

const M = (id) => `⟦${id}⟧`;
const flush = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
const advance = async (t, ms) => { await act(async () => t.mock.timers.tick(ms)); await flush(); };
async function waitFor(condition, description, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}
/** 読み上げに近い名前（aria-label か、aria-hidden を除いた文字）。 */
const nameOf = (node) => {
  if (node.getAttribute("aria-label")) return node.getAttribute("aria-label");
  const copy = node.cloneNode(true);
  copy.querySelectorAll("[aria-hidden=true]").forEach((hidden) => hidden.remove());
  return copy.textContent.replace(/\s+/gu, " ").trim();
};
const buttons = (scope = document) => [...scope.querySelectorAll("button")];
const button = (name, scope = document) => buttons(scope).find((node) => nameOf(node) === name);
const click = async (target, label = "button") => { assert.ok(target, `${label} not found`); await act(async () => target.click()); await flush(); };
const press = async (name, scope) => click(button(name, scope), name);
async function key(node, keyName, options = {}) {
  let event;
  await act(async () => { event = new dom.window.KeyboardEvent("keydown", { key: keyName, bubbles: true, cancelable: true, ...options }); node.dispatchEvent(event); });
  await flush();
  return event;
}
const rows = () => [...document.querySelectorAll(".lw-row")];
const rowTitles = () => rows().map((row) => row.querySelector(".cw-row-title").textContent);
const card = (unitId) => document.querySelector(`.lw-unit[data-unit-id="${unitId}"]`);
const input = (unitId) => card(unitId).querySelector(".lw-input");
const commands = (memory, action) => memory.named("command").filter((call) => !action || call.input.action === action);
const dialog = () => document.querySelector('[role="dialog"]');
async function edit(unitId, build) {
  const target = input(unitId);
  await act(async () => { build(target); target.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  await flush();
}
const setText = (unitId, text) => edit(unitId, (target) => target.replaceChildren(document.createTextNode(text)));
const inputText = (unitId) => [...input(unitId).childNodes].map((node) => node.nodeType === 3 ? node.textContent : `[${node.getAttribute("data-mark")}]`).join("");

async function setup(props) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container), navigations = [];
  let current = { onNavigate: (state) => navigations.push(state), pollInterval: 10, ...props };
  const render = async (next = {}) => { current = { ...current, ...next }; await act(async () => root.render(createElement(LocalizationWorkspace, current))); await flush(); };
  await render();
  return { navigations, render, container, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}
async function setupEmbeddedItem({ adapter, itemKey = "YWJvdXQ", keepCurrent = false, publish, renderRichText, autosaveDelay = 1000, translationText }) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(LocalizationItemWorkspace, {
    adapter, itemKey, keepCurrent, autosaveDelay, onBack: () => {}, ...(publish ? { publish } : {}), ...(renderRichText ? { renderRichText } : {}),
    ...(translationText ? { translationText } : {}), pollInterval: 10,
  })));
  await flush();
  return { container, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}
async function openRow(title) {
  await click([...document.querySelectorAll("button.cw-row-open")].find((node) => node.querySelector(".cw-row-title").textContent === title), title);
}

test("list: staged loading, groups, band, filters, search and excluded reasons", async () => {
  const memory = createLocalizationMemory();
  const app = await setup({ adapter: memory.adapter });
  try {
    assert.deepEqual(memory.named("listItems").map((call) => call.input.cursor), [null, "p2", "p4"], "follows nextCursor until null");
    assert.deepEqual([...document.querySelectorAll(".cw-nav button")].map(nameOf), ["すべて（5 件）", "固定ページ（2 件・未翻訳 2 件）", "共通部分（1 件）", "記事（2 件・未翻訳 1 件）"]);
    const band = document.querySelector(".lw-band");
    assert.equal(band.querySelector("h2").textContent, "English版");
    assert.ok(band.textContent.includes("公開中：10/1 の公開（2026/10/1 10:00）"));
    assert.ok(band.textContent.includes("翻訳済み 1/4"));
    assert.ok(button("English版を公開…"));
    assert.deepEqual([...document.querySelectorAll(".cw-filters button")].map(nameOf), ["未翻訳（3 件）", "英語あり（1 件）", "すべて（5 件）", "対象外（1 件）"]);
    assert.equal(document.querySelector('.cw-filters button[aria-pressed="true"]').textContent.replace(/\s+/gu, " ").trim(), "未翻訳（3 件）");
    assert.deepEqual(rowTitles(), ["トップ", "私たちについて", "お知らせ一覧"]);
    await press("すべて（5 件）", document.querySelector(".cw-filters"));
    assert.deepEqual(rowTitles(), ["トップ", "私たちについて", "フッター", "お知らせ一覧", "会員向けのお知らせ"]);
    const byTitle = (title) => rows().find((row) => row.querySelector(".cw-row-title").textContent === title);
    assert.ok(byTitle("トップ").textContent.includes("未翻訳"));
    assert.ok(byTitle("トップ").querySelector(".lw-cell-reviewed").textContent.includes("1/3"), "a translation for the current source counts, automatic or manual");
    assert.ok(byTitle("私たちについて").textContent.includes("日本語の方が新しい"), "an item whose translation source is old is identified as stale");
    assert.ok(!byTitle("私たちについて").textContent.includes("未翻訳"));
    assert.deepEqual([byTitle("私たちについて").querySelector(".lw-pill").dataset.lwState, byTitle("私たちについて").querySelector(".lw-pill").dataset.lwItemState], ["source-newer", "source-changed"]);
    assert.ok(byTitle("私たちについて").textContent.includes("含むもの：ページ本文 · 案内カード"));
    assert.ok(byTitle("私たちについて").textContent.includes("原文に未公開の下書き"));
    assert.ok(byTitle("フッター").textContent.includes("英語あり"));
    assert.equal(byTitle("フッター").querySelector(".lw-pill").dataset.lwState, "reviewed");
    assert.equal(document.querySelector(".lw-rows-head").textContent, "題名状態翻訳済み最終更新");
    assert.doesNotMatch(document.body.textContent, /確認済み|未確認|要対応/, "the list never mentions a review step");
    assert.equal(byTitle("会員向けのお知らせ").querySelector(".cw-row-sub").textContent, "/members/news");
    assert.equal(document.querySelector(".lw-excluded-reason h3").textContent.replace(/\s+/gu, " ").trim(), "会員だけが読むページなので訳しません。1 件");
    assert.equal(document.querySelector(".lw-excluded").open, false, "対象外は通常の一覧では閉じている");
    assert.equal(document.querySelector(".lw-excluded summary").textContent.replace(/\s+/gu, " ").trim(), "対象外 1 件");
    assert.equal(byTitle("トップ").querySelector(".lw-source-link").getAttribute("href"), "https://cms.example.test/items/aG9tZQ");
    assert.equal(byTitle("トップ").querySelector(".lw-source-link").getAttribute("rel"), "noopener noreferrer");
    await click(document.querySelector(".lw-excluded summary"), "対象外");
    assert.equal(document.querySelector(".lw-excluded").open, true);
    for (const row of rows()) assert.ok(row.querySelector(".lw-pill .lw-shape"), "state has a shape as well as words");
    assert.ok(!document.body.textContent.includes("⟦"), "internal mark tokens are never shown");

    const filters = document.querySelector(".cw-filters");
    await press("未翻訳（3 件）", filters);
    assert.deepEqual(rowTitles(), ["トップ", "私たちについて", "お知らせ一覧"]);
    await press("対象外（1 件）", filters);
    assert.deepEqual(rowTitles(), ["会員向けのお知らせ"]);
    await press("すべて（5 件）", filters);
    const search = document.querySelector(".cw-search input");
    await act(async () => { Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(search, "/members"); search.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
    assert.deepEqual(rowTitles(), ["会員向けのお知らせ"], "search matches the address");
    await act(async () => { Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(search, ""); search.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
    await press("共通部分（1 件）");
    assert.deepEqual(rowTitles(), ["フッター"]);
    assert.equal(document.querySelector(".cw-list-title h2").textContent, "共通部分");
  } finally { await app.cleanup(); }
});

test("list and editor: a legacy draft item is untranslated, while draft and reviewed units are both translated", async () => {
  const memory = createLocalizationMemory();
  const adapter = { ...memory.adapter, listItems: async (input, signal) => {
    const result = await memory.adapter.listItems(input, signal);
    return { ...result, items: result.items.map((item) => item.key === "Zm9vdGVy" ? { ...item, state: "draft" } : item) };
  } };
  const app = await setup({ adapter });
  try {
    await press("すべて（5 件）", document.querySelector(".cw-filters"));
    const footer = rows().find((row) => row.querySelector(".cw-row-title").textContent === "フッター");
    assert.ok(footer.textContent.includes("未翻訳"));
    assert.deepEqual([footer.querySelector(".lw-pill").dataset.lwState, footer.querySelector(".lw-pill").dataset.lwItemState], ["untranslated", "draft"]);
    await openRow("私たちについて");
    // 欄の状態の札は、気にするものだけ（原文が変わった・原文のまま）に出す。訳あり・未翻訳は入力の中身で分かる（#678）。
    const head = (unitId) => card(unitId).querySelector(".lw-unit-head .lw-pill");
    assert.equal(head("title"), null, "a reviewed translation has no badge");
    assert.equal(card("title").dataset.state, "reviewed");
    assert.deepEqual([head("intro").textContent, head("intro").dataset.lwUnitState, head("intro").dataset.lwState], ["日本語の方が新しい", "review-needed", "source-newer"], "an outdated translation is identified as stale");
    await press("一覧へ");
    await openRow("トップ");
    assert.equal(head("title"), null, "a current translation is available without review");
    assert.equal(card("title").dataset.state, "draft");
    assert.equal(head("lead"), null, "an untranslated field is just an empty input");
    assert.equal(card("lead").dataset.state, "missing");
    assert.deepEqual([head("cover").textContent, head("cover").dataset.lwUnitState], ["原文のまま", "source"]);
    assert.doesNotMatch(document.querySelector(".lw-item").textContent, /確認済み|未確認|自動翻訳（|手修正（/);
  } finally { await app.cleanup(); }
});

test("editor: an outdated translation can adopt a candidate even when the wording is the same", async () => {
  const memory = createLocalizationMemory();
  const adapter = { ...memory.adapter, loadItem: async (input, signal) => {
    const result = await memory.adapter.loadItem(input, signal);
    if (result.status !== "ready") return result;
    return { ...result, item: { ...result.item, units: result.item.units.map((unit) => unit.unitId === "intro" && unit.state === "review-needed" && unit.value !== null
      ? { ...unit, candidate: { candidateId: "same-wording", value: unit.value } } : unit) } };
  } };
  const app = await setup({ adapter });
  try {
    await press("すべて（5 件）", document.querySelector(".cw-filters"));
    await openRow("私たちについて");
    assert.equal(card("intro").dataset.state, "review-needed");
    // 確認の操作は無いので、同じ文の翻訳案でも採用できないと今の原文に結び付けられず未翻訳のまま残る
    await click(button("翻訳案を使う", card("intro")), "adopt same wording");
    assert.deepEqual(commands(memory, "adopt-candidate").map((call) => [call.input.unitId, call.input.candidateId]), [["intro", "same-wording"]]);
  } finally { await app.cleanup(); }
});

test("embedded CMS item: a stale translation can be kept as is, and the translation is published from the top bar (#678)", async () => {
  const memory = createLocalizationMemory();
  const published = [];
  const app = await setupEmbeddedItem({ adapter: memory.adapter, keepCurrent: true,
    publish: async () => { published.push(true); return { text: "英語を公開しました。", error: false }; } });
  try {
    const bar = () => document.querySelector(".cw-editor-bar");
    assert.equal(bar().querySelector(".cw-back"), null, "the language tabs go back, so the bar has no back button");
    assert.equal(bar().querySelector(".lw-item-title"), null, "the title is already on the source tab");
    assert.equal(buttons().some((node) => nameOf(node).includes("確認済み")), false, "there is no review action");
    assert.equal(button("このままにする", card("title")), undefined, "only a translation of an older source can be kept");
    await click(button("公開する", bar()), "publish while stale");
    assert.equal(published.length, 0, "a field whose source changed stops the publish before asking the host");
    assert.match(document.querySelector('.cw-banner[data-tone="error"] p').textContent, /日本語が変わった欄が 1 つあります/u);
    await click(button("このままにする", card("intro")), "keep current");
    assert.deepEqual(commands(memory, "review-current").map((call) => [call.input.itemKey, call.input.unitId]), [["YWJvdXQ", "intro"]]);
    assert.equal(card("intro").dataset.state, "reviewed");
    assert.equal(button("このままにする", card("intro")), undefined);
    await click(button("公開する", bar()), "publish");
    assert.equal(published.length, 1);
    assert.equal(document.querySelector('.cw-banner[data-tone="info"] p').textContent, "英語を公開しました。");
  } finally { await app.cleanup(); }
});

test("embedded CMS item: an HTML body is shown formatted and edited in the host rich text editor; emptying it clears the translation (#708)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const memory = createLocalizationMemory();
  const SOURCE = "<h2>見出し</h2><p>本文の<strong>太字</strong>です。</p><script>alert(1)</script>";
  // 「紹介文」を CMS の本文（HTML の欄）にする。値は HTML の文字列のまま往復する
  const asHtml = (unit) => unit?.unitId === "intro" ? { ...unit, format: "html", source: SOURCE, previousSource: unit.previousSource === null ? null : "<p>前の本文</p>" } : unit;
  const withHtml = (item) => item ? { ...item, units: item.units.map(asHtml) } : item;
  const adapter = { ...memory.adapter,
    loadItem: async (input, signal) => { const result = await memory.adapter.loadItem(input, signal); return result.status === "ready" ? { ...result, item: withHtml(result.item) } : result; },
    command: async (input, signal) => { const result = await memory.adapter.command(input, signal); return result.unit ? { ...result, unit: asHtml(result.unit), ...(result.item ? { item: withHtml(result.item) } : {}) } : result; } };
  const edited = [];
  const renderRichText = (props) => createElement("textarea", { className: "fake-rich", id: props.id, "aria-labelledby": props.labelId, value: props.value,
    // Studio の編集欄と同じく、ホストの本文の許可リストで無害化した値を渡す（ここでは入れた値をそのまま渡す）
    onChange: (event) => { edited.push(event.target.value); props.onChange(event.target.value); } });
  const app = await setupEmbeddedItem({ adapter, renderRichText });
  try {
    const intro = () => card("intro");
    assert.ok(intro().querySelector(".lw-source .lw-html"), "the default sanitizer is used without a host one");
    assert.equal(intro().querySelector(".lw-source .lw-html h2")?.textContent, "見出し", "the source body is shown formatted");
    assert.equal(intro().querySelector(".lw-source .lw-html strong")?.textContent, "太字");
    assert.equal(intro().querySelector(".lw-source .lw-html script"), null, "the source is sanitized before it is shown");
    assert.equal(intro().querySelector(".lw-input"), null, "no plain HTML text input");
    const editor = () => intro().querySelector("textarea.fake-rich");
    assert.ok(editor(), "the host rich text editor edits the translation");
    assert.equal(intro().querySelector("details.lw-previous .lw-html p")?.textContent, "前の本文", "the previous source is formatted too");
    const type = async (value) => { await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(editor(), value);
      editor().dispatchEvent(new window.Event("input", { bubbles: true }));
    }); await flush(); };
    await type("<h2>Heading</h2><p>Body in <strong>bold</strong>.</p>");
    await advance(t, 1000);
    assert.deepEqual(commands(memory, "set-value").map((call) => [call.input.unitId, call.input.value]), [["intro", "<h2>Heading</h2><p>Body in <strong>bold</strong>.</p>"]]);
    await type("<p></p>");
    await advance(t, 1000);
    assert.deepEqual(commands(memory, "clear-value").map((call) => call.input.unitId), ["intro"], "an empty body clears the translation");
    assert.equal(commands(memory, "set-value").length, 1, "an empty body is not saved as HTML");
    // 埋め込み・表・線だけの本文は空ではない（訳を消さない）
    const embedOnly = '<div data-type="embed_code"><iframe src="https://www.youtube-nocookie.com/embed/demo"></iframe></div>';
    await type(embedOnly);
    await advance(t, 1000);
    assert.deepEqual(commands(memory, "set-value").at(-1).input.value, embedOnly, "an embed-only body is content, not an empty body");
    await type("<p></p><hr>");
    await advance(t, 1000);
    assert.equal(commands(memory, "clear-value").length, 1, "a rule is content too");
  } finally { await app.cleanup(); }
});

test("embedded Studio CMS refreshes every unit version after a save", async () => {
  const memory = createLocalizationMemory(), base = memory.adapter;
  let revision = 1;
  const submittedVersions = [];
  const loadCurrent = async (input, signal) => {
    const result = await base.loadItem(input, signal);
    return result.status === "ready" ? { ...result, item: { ...result.item,
      units: result.item.units.map((unit) => ({ ...unit, version: `cms-${revision}` })) } } : result;
  };
  const adapter = {
    ...base,
    loadItem: loadCurrent,
    async command(input, signal) {
      submittedVersions.push(input.expectedVersion);
      const item = memory.state.items.find((entry) => entry.key === input.itemKey);
      const unit = item.units.find((entry) => entry.unitId === input.unitId);
      const result = await base.command({ ...input, expectedVersion: `v${unit.version}` }, signal);
      if (result.status !== "applied" && result.status !== "conflict") return result;
      if (result.status === "applied") revision++;
      const current = await loadCurrent({ itemKey: input.itemKey }, signal);
      return { ...result, unit: current.item.units.find((entry) => entry.unitId === input.unitId), item: current.item };
    },
  };
  const app = await setupEmbeddedItem({ adapter, autosaveDelay: 0 });
  try {
    await setText("title", "A better title");
    await waitFor(() => submittedVersions.length >= 1, "first refreshed unit version");
    assert.equal(submittedVersions[0], "cms-1");
    await setText("intro", "A small workshop in town.");
    await waitFor(() => submittedVersions.length >= 2, "second refreshed unit version");
    assert.deepEqual(submittedVersions, ["cms-1", "cms-2"], "the second field uses the refreshed item-wide version");
    assert.equal(card("title").dataset.state === "conflict" || card("intro").dataset.state === "conflict", false);
  } finally { await app.cleanup(); }
});

test("list: 対象外は理由ごとにまとまり、理由でも検索できる", async () => {
  const memory = createLocalizationMemory();
  const original = memory.state.items.find((item) => item.excluded);
  memory.state.items.push({ ...structuredClone(original), key: "c3RhZmY", title: "スタッフ用カレンダー", path: "/staff/calendar", excluded: "スタッフ向けです。" });
  const app = await setup({ adapter: memory.adapter });
  try {
    await press("対象外（2 件）", document.querySelector(".cw-filters"));
    assert.deepEqual([...document.querySelectorAll(".lw-excluded-reason h3")].map(nameOf), ["会員だけが読むページなので訳しません。1 件", "スタッフ向けです。1 件"]);
    assert.deepEqual([...document.querySelectorAll(".lw-excluded-reason")].map((section) => section.querySelector(".cw-row-title").textContent), ["会員向けのお知らせ", "スタッフ用カレンダー"]);
    const search = document.querySelector(".cw-search input");
    await act(async () => { Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(search, "スタッフ向け"); search.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
    assert.deepEqual(rowTitles(), ["スタッフ用カレンダー"]);
    assert.equal(document.querySelector(".lw-excluded").open, true);
  } finally { await app.cleanup(); }
});

test("initial release readiness and disconnected translator are visible in the band", async () => {
  const memory = createLocalizationMemory();
  memory.state.current = null;
  memory.state.settings.connected = false;
  memory.setBlockers([{ id: "first-release", message: "公開ページの訳が揃っていません。", itemKey: null }]);
  const app = await setup({ adapter: memory.adapter });
  try {
    const band = document.querySelector(".lw-band");
    assert.ok(band.textContent.includes("初回公開までに必要な準備が 1 件あります"));
    assert.ok(band.textContent.includes("English版を公開…」で理由を確認できます"));
    assert.ok(band.textContent.includes("翻訳サービスがつながっていません"));
    assert.ok(band.textContent.includes("訳文は手入力できます"));
    assert.ok(button("English版を公開…"), "公開できない理由を読む操作は残す");
  } finally { await app.cleanup(); }
});

test("read-only viewers see the release owner and editor roles needed to proceed", async () => {
  const memory = createLocalizationMemory();
  memory.state.current = null;
  memory.state.settings.connected = false;
  memory.setPermissions([]);
  memory.setBlockers([{ id: "first-release", message: "公開ページの訳が揃っていません。", itemKey: null }]);
  const app = await setup({ adapter: memory.adapter });
  try {
    const band = document.querySelector(".lw-band");
    assert.ok(band.textContent.includes("公開する権限のある人に確認してください"));
    assert.ok(band.textContent.includes("編集権限がある人は訳文を手入力できます"));
    assert.equal(button("English版を公開…"), undefined);
  } finally { await app.cleanup(); }
});

test("list: an edit destination opens the host editor and unsafe links fall back to the inline view", async () => {
  const memory = createLocalizationMemory();
  const adapter = { ...memory.adapter, editLink: (key) => key === "YWJvdXQ" ? "/studio/pages/about?locale=en" : "javascript:alert(1)" };
  const app = await setup({ adapter });
  try {
    const edit = document.querySelector('a.cw-row-open[data-item-key="YWJvdXQ"]');
    assert.equal(edit?.getAttribute("href"), "/studio/pages/about?locale=en");
    assert.equal(edit?.getAttribute("referrerpolicy"), "no-referrer");
    assert.ok(document.querySelector('button.cw-row-open[data-item-key="aG9tZQ"]'));
    assert.ok(!document.querySelector('a.cw-row-open[data-item-key="aG9tZQ"]'));
  } finally { await app.cleanup(); }
});

test("source catalog advances automatically and reloads when current", async () => {
  const memory = createLocalizationMemory({ catalogRounds: 3 });
  const app = await setup({ adapter: memory.adapter });
  try {
    await waitFor(() => memory.named("advanceCatalog").length === 3 && memory.named("listItems").length >= 6, "source catalog refresh");
    assert.equal(memory.named("advanceCatalog").length, 3, "the screen advances the catalog without a button");
    assert.ok(!document.querySelector(".lw-band").textContent.includes("原文を取り込んでいます"));
    assert.ok(memory.named("listItems").length >= 6, "the list is read again after the catalog is current");
  } finally { await app.cleanup(); }
});

test("editor: source and translation side by side, autosave about a second after typing, and candidate", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const memory = createLocalizationMemory();
  const app = await setup({ adapter: memory.adapter });
  try {
    await openRow("トップ");
    assert.deepEqual(app.navigations.at(-1), { view: "item", itemKey: "aG9tZQ" });
    assert.deepEqual([...document.querySelectorAll(".lw-unit")].map((node) => node.dataset.unitId), ["title", "lead", "body", "cover"]);
    assert.deepEqual([...card("title").querySelectorAll(".lw-col-label")].map((node) => node.textContent), ["日本語（読むだけ）", "English"]);
    assert.equal(card("title").querySelector(".lw-source .lw-text").textContent, "海の見える工房");
    assert.equal(inputText("title"), "Workshop by the sea");
    assert.equal(card("title").querySelector(".lw-unit-head .lw-pill"), null, "a current translation is available without review or a badge");
    assert.ok(document.querySelector(".lw-item-meta").textContent.includes("翻訳済み 1/3"));
    assert.doesNotMatch(document.querySelector(".lw-item").textContent, /確認済み|未確認/);
    assert.equal(input("title").getAttribute("role"), "textbox");
    assert.equal(input("title").getAttribute("aria-multiline"), "false");
    assert.ok(input("title").getAttribute("aria-labelledby").split(" ").every((id) => document.getElementById(id)), "the input is labelled by the unit and the language");
    assert.ok(document.querySelector(".lw-section"), "sections are shown");
    assert.ok(document.body.textContent.includes("CMS で開く"));
    assert.equal(document.querySelector('.cw-editor-actions a').getAttribute("href"), "https://cms.example.test/items/aG9tZQ");

    await setText("title", "Workshop by");
    await setText("title", "Workshop by the sea!");
    assert.equal(card("title").querySelector(".lw-unit-head .lw-pill"), null);
    assert.doesNotMatch(card("title").querySelector(".lw-unit-head").textContent, /未確認|手修正|自動翻訳/);
    assert.equal(document.querySelector(".cw-editor-status .cw-save-state").textContent, "保存中…");
    await advance(t, 500);
    assert.equal(commands(memory).length, 0, "waits before saving");
    await advance(t, 500);
    assert.equal(commands(memory).length, 1, "saves once");
    const sent = commands(memory)[0].input;
    assert.deepEqual({ ...sent, operationId: "x" }, { itemKey: "aG9tZQ", operationId: "x", unitId: "title", expectedVersion: "v1", expectedSourceVersion: "s1", action: "set-value", value: "Workshop by the sea!" });
    assert.match(sent.operationId, /^[A-Za-z0-9_-]{16,64}$/);
    assert.equal(memory.state.items[0].units[0].value, "Workshop by the sea!");
    await flush();
    assert.equal(document.querySelector(".cw-editor-status .cw-save-state").textContent, "保存しました");

    assert.equal(buttons().some((node) => nameOf(node).includes("確認済み")), false, "there is no review action");
    assert.equal(commands(memory, "review-current").length + commands(memory, "review-image").length, 0);

    const lead = card("lead");
    assert.ok(lead.querySelector(".lw-candidate").textContent.includes("Open"));
    await click(button("翻訳案を使う", lead), "adopt");
    assert.equal(commands(memory, "adopt-candidate")[0].input.candidateId, "c-lead-1");
    assert.equal(inputText("lead"), "Open [m0]. Contact us at [m1].", "the input is rebuilt from the adopted candidate");
    assert.notEqual(card("lead").dataset.state, "missing");
    assert.equal(card("lead").querySelector(".lw-unit-head .lw-pill"), null);
    assert.equal(card("lead").querySelector(".lw-note").textContent, "翻訳案を入れました。");
    const row = await (async () => { await press("一覧へ"); return rows().find((entry) => entry.querySelector(".cw-row-title").textContent === "トップ"); })();
    assert.equal(document.activeElement, row.querySelector("button.cw-row-open"), "focus returns to the row");
    assert.ok(row.querySelector(".lw-cell-reviewed").textContent.includes("2/3"), "the row is updated from the command summary");
  } finally { await app.cleanup(); }
});

test("clear: emptying a translation clears it with the autosave, without a button (#678)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const memory = createLocalizationMemory();
  const app = await setup({ adapter: memory.adapter });
  try {
    await openRow("トップ");
    assert.equal(button("訳を消す"), undefined, "there is no clear button");
    await setText("title", "");
    assert.equal(card("title").querySelector(".cw-error"), null, "an empty input is not an error");
    assert.equal(commands(memory).length, 0, "waits before saving");
    await advance(t, 1000);
    assert.deepEqual({ ...commands(memory, "clear-value")[0].input, operationId: "x" }, { itemKey: "aG9tZQ", operationId: "x", unitId: "title", expectedVersion: "v1", expectedSourceVersion: "s1", action: "clear-value" });
    assert.equal(commands(memory, "set-value").length, 0, "an empty input is not saved as text");
    assert.equal(card("title").dataset.state, "missing");
    assert.equal(document.querySelector(".cw-editor-status .cw-save-state").textContent, "保存しました");
    await setText("title", "Work");
    await setText("title", " ");
    await advance(t, 1300);
    assert.equal(commands(memory).length, 1, "typing into an untranslated field and emptying it again sends nothing");
  } finally { await app.cleanup(); }
});

test("conflict: another editor's change or a new source is never overwritten", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const memory = createLocalizationMemory();
  const app = await setup({ adapter: memory.adapter, autosaveDelay: 50 });
  try {
    await openRow("トップ");
    memory.externalEdit("aG9tZQ", "title", "Seaside workshop");
    await setText("title", "My title");
    await advance(t, 50);
    assert.equal(commands(memory).length, 1);
    assert.equal(memory.state.items[0].units[0].value, "Seaside workshop", "the other editor's text stays");
    const box = card("title").querySelector(".lw-conflict");
    assert.ok(box.textContent.includes("ほかの人が先にこの項目を直しました"));
    assert.equal(inputText("title"), "My title", "my input stays on screen");
    await setText("title", "My title 2");
    await advance(t, 50);
    assert.equal(commands(memory).length, 1, "no further saves while in conflict");
    await click(button("最新を読み込む", card("title")), "reload");
    assert.equal(inputText("title"), "Seaside workshop");
    await setText("title", "Seaside workshop!");
    await advance(t, 50);
    assert.equal(commands(memory).at(-1).input.expectedVersion, "v2");
    assert.equal(memory.state.items[0].units[0].value, "Seaside workshop!");

    memory.changeSource("aG9tZQ", "title", "海の見える小さな工房");
    memory.publishSource("aG9tZQ", "title");
    await setText("title", "Small workshop");
    await advance(t, 50);
    assert.ok(card("title").querySelector(".lw-conflict").textContent.includes("原文が更新されました"));
    assert.equal(memory.state.items[0].units[0].value, "Seaside workshop!");
  } finally { await app.cleanup(); }
});

test("marks: chips cannot be deleted, a missing chip blocks saving, and chips may move", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const memory = createLocalizationMemory();
  const app = await setup({ adapter: memory.adapter, autosaveDelay: 50 });
  try {
    await openRow("トップ");
    const chips = () => [...input("lead").querySelectorAll(".lw-mark")];
    assert.deepEqual(chips().map((chip) => chip.getAttribute("aria-label")), ["印「営業時間」", "印「メールアドレス」"], "a missing unit starts with the source chips");
    assert.ok(chips().every((chip) => chip.getAttribute("contenteditable") === "false"));
    assert.deepEqual([...card("lead").querySelectorAll(".lw-source .lw-mark")].map((chip) => chip.textContent.replace(/印「.*」$/u, "")), ["営業時間", "メールアドレス"]);
    assert.ok(!card("lead").textContent.includes("⟦"));

    await edit("lead", (target) => { const [first, second] = chips(); target.replaceChildren("Open ", first, ". Mail ", second, "."); });
    await advance(t, 50);
    assert.equal(commands(memory, "set-value").at(-1).input.value, `Open ${M("m0")}. Mail ${M("m1")}.`);

    const after = input("lead").childNodes[2];
    await act(async () => { const selection = dom.window.getSelection(); selection.removeAllRanges(); const range = document.createRange(); range.setStart(after, 0); range.collapse(true); selection.addRange(range); });
    const backspace = await key(input("lead"), "Backspace");
    assert.equal(backspace.defaultPrevented, true, "Backspace next to a chip does nothing");
    assert.ok(card("lead").textContent.includes("札は消せません"));
    const typing = await key(input("lead"), "a");
    assert.equal(typing.defaultPrevented, false, "ordinary typing is not blocked");

    const saved = commands(memory).length;
    await edit("lead", () => chips()[1].remove());
    assert.ok(card("lead").querySelector(".cw-error").textContent.includes("札が足りません：メールアドレス"));
    assert.equal(input("lead").getAttribute("aria-invalid"), "true");
    await advance(t, 150);
    assert.equal(commands(memory).length, saved, "a missing chip blocks saving");
    await click(button("札を元に戻す", card("lead")), "restore");
    assert.equal(chips().length, 2);
    assert.equal(card("lead").querySelector(".cw-error"), null);

    await edit("lead", (target) => { const [first, second] = chips(); target.replaceChildren(document.createTextNode("Mail "), second, document.createTextNode(", open "), first); });
    await advance(t, 50);
    assert.equal(commands(memory, "set-value").at(-1).input.value, `Mail ${M("m1")}, open ${M("m0")}`, "chips can move");

    const rich = () => [...input("body").querySelectorAll(".lw-mark")];
    assert.deepEqual(rich().map((chip) => chip.textContent), ["〔リンク", "リンク〕"]);
    await edit("body", (target) => { const [open, close] = rich(); target.replaceChildren(open, "Click here", close, " for details."); });
    await advance(t, 50);
    assert.deepEqual(commands(memory, "set-value").at(-1).input.value, { kind: "rich-text", children: [{ type: "element", id: "l1", tag: "a", children: [{ type: "text", text: "Click here" }] }, { type: "text", text: " for details." }] });
    await edit("body", (target) => { const [open, close] = rich(); target.replaceChildren(close, "x", open); });
    assert.ok(card("body").querySelector(".cw-error").textContent.includes("札の並びが原文と合いません"));
  } finally { await app.cleanup(); }
});

test("images: pick and go back to the source image", async () => {
  const memory = createLocalizationMemory();
  const app = await setup({ adapter: memory.adapter });
  try {
    await openRow("トップ");
    const cover = () => card("cover");
    assert.ok(cover().textContent.includes("日本語と同じ画像を使います。"));
    await click(button("素材から選ぶ", cover()), "pick");
    assert.deepEqual(commands(memory, "set-image")[0].input.image, { kind: "image-url", src: "https://media.example.test/cover-en.svg" });
    assert.equal(cover().querySelector(".lw-target img").getAttribute("src"), "https://media.example.test/cover-en.svg");
    assert.equal(cover().querySelector(".lw-unit-head .lw-pill"), null, "a replaced image for the current source is used without review");
    assert.equal(cover().querySelector(".lw-note").textContent, "画像を差し替えました。");
    assert.equal(button("確認済みにする", cover()), undefined);
    assert.equal(commands(memory, "review-image").length, 0);
    await click(button("日本語と同じに戻す", cover()), "reset image");
    assert.equal(commands(memory, "set-image").at(-1).input.image, null);
    assert.ok(cover().textContent.includes("日本語と同じ画像を使います。"));
    assert.equal(cover().querySelector(".lw-unit-head .lw-pill").textContent, "原文のまま");
  } finally { await app.cleanup(); }
});

test("release: blockers stop the flow; prepare n/m, confirm with the time left, apply n/m", async () => {
  const memory = createLocalizationMemory();
  const app = await setup({ adapter: memory.adapter });
  try {
    await press("English版を公開…");
    let box = dialog();
    assert.ok(box.textContent.includes("まだ公開できません。次の 3 件を直してから"));
    assert.equal(button("準備を始める", box), undefined, "cannot proceed while there are reasons");
    assert.equal(memory.named("prepareRelease").length, 0);
    await click(buttons(box).find((node) => nameOf(node) === "開く"), "open blocker");
    assert.equal(dialog(), null);
    assert.deepEqual(app.navigations.at(-1), { view: "item", itemKey: "aG9tZQ" });
    await press("一覧へ");

    memory.setBlockers([]);
    await press("English版を公開…");
    box = dialog();
    assert.ok(box.textContent.includes("公開できない理由はありません"));
    await press("準備を始める", box);
    const prepares = memory.named("prepareRelease").map((call) => call.input);
    assert.equal(prepares.length, 3, "prepare is repeated with the resume token until ready");
    assert.deepEqual(prepares[0], { operation: "publish", releaseId: null, expectedVersion: "o1", expectedCurrentVersion: "r2", resumeToken: null });
    assert.match(prepares[1].resumeToken, /^prep-/);
    box = dialog();
    assert.ok(box.textContent.includes("https://example.test/en/"));
    assert.ok(box.textContent.includes("4 ページ"));
    assert.ok(box.textContent.includes("新しく出るページ（1）") && box.textContent.includes("私たちについて") && box.textContent.includes("外れるページ（0）"), "the pages that come and go are listed");
    assert.match(box.querySelector('[role="timer"]').textContent, /残り [12]:\d\d/);
    assert.ok(!box.textContent.includes("confirm-"), "the confirmation token is not shown");
    await press("English版を公開する", box);
    const applies = memory.named("applyRelease").map((call) => call.input);
    assert.equal(applies.length, 2);
    assert.match(applies[0].confirmationToken, /^confirm-/);
    assert.equal(applies[0].resumeToken, null);
    assert.deepEqual({ ...applies[1], resumeToken: "x" }, { confirmationToken: null, resumeToken: "x" });
    assert.ok(dialog().textContent.includes("English版を公開しました（今回の公開）"));
    await key(document.activeElement, "Escape");
    assert.equal(dialog(), null);
    assert.ok(document.querySelector(".lw-band").textContent.includes("公開中：今回の公開"));
  } finally { await app.cleanup(); }
});

test("first release: confirmation names the page groups, automatic drafts and exclusions", async () => {
  const memory = createLocalizationMemory({ firstRelease: true });
  memory.setBlockers([]);
  const app = await setup({ adapter: memory.adapter });
  try {
    await press("English版を公開…");
    await press("準備を始める", dialog());
    const box = dialog();
    assert.ok(box.textContent.includes("今回公開するもの"));
    assert.ok(box.textContent.includes("固定ページ") && box.textContent.includes("自動翻訳のまま 1"));
    assert.ok(box.textContent.includes("記事") && box.textContent.includes("自動翻訳のまま 2"));
    assert.ok(box.textContent.includes("訳さないページ（1）"));
    assert.ok(box.textContent.includes("/en/") && box.textContent.includes("日本語版のページはそのまま"));
  } finally { await app.cleanup(); }
});

test("release: an interrupted publish resumes from the band, and the confirmation can expire", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const memory = createLocalizationMemory({ pending: "apply" });
  const app = await setup({ adapter: memory.adapter });
  try {
    const band = document.querySelector(".lw-band");
    assert.ok(band.textContent.includes("前回の公開が途中です。"));
    assert.equal(button("English版を公開…").disabled, true, "no new publish while one is in progress");
    await press("続ける", band);
    assert.deepEqual(memory.named("applyRelease")[0].input, { confirmationToken: null, resumeToken: "apply-1" });
    assert.ok(dialog().textContent.includes("English版を公開しました"));
    await press("閉じる", dialog());
  } finally { await app.cleanup(); }

  const second = createLocalizationMemory({ planTtl: 1100 });
  second.setBlockers([]);
  const other = await setup({ adapter: second.adapter });
  try {
    const held = second.hold("prepareRelease", 1);
    await press("English版を公開…");
    await press("準備を始める", dialog());
    assert.ok(dialog().textContent.includes("準備 1/3"), "the second round is still running");
    // 途中で閉じる → 帯の「続ける」から resumeToken で続ける
    await key(document.activeElement, "Escape");
    assert.equal(dialog(), null);
    await flush();
    const band = document.querySelector(".lw-band");
    assert.ok(band.textContent.includes("前回の公開が途中です。"), band.textContent);
    await press("続ける", band);
    const resumed = second.named("prepareRelease").at(-1).input;
    assert.match(resumed.resumeToken, /^prep-/);
    assert.ok(dialog().textContent.includes("準備ができました"));
    await advance(t, 1600);
    assert.ok(dialog().textContent.includes("公開の確認期限が切れたか"));
    assert.ok(button("準備し直す", dialog()));
    await act(async () => held.release());
    await flush();
    assert.ok(dialog().textContent.includes("公開の確認期限が切れたか"), "the late response of the closed dialog is ignored");
  } finally { await other.cleanup(); }
});

test("release: roll back by choosing a version from the history", async () => {
  const memory = createLocalizationMemory();
  const app = await setup({ adapter: memory.adapter });
  try {
    await press("公開の履歴");
    const box = dialog();
    assert.ok(box.textContent.includes("10/1 の公開"));
    assert.ok(box.textContent.includes("公開中"));
    assert.ok(box.textContent.includes("9/15 の公開"));
    await press("「9/15 の公開」に戻す…", box);
    assert.ok(dialog().textContent.includes("「9/15 の公開」"));
    await press("準備を始める", dialog());
    assert.equal(memory.named("prepareRelease")[0].input.operation, "rollback");
    assert.equal(memory.named("prepareRelease")[0].input.releaseId, "en-2026-09-15");
    assert.ok(dialog().textContent.includes("戻す版"));
    await press("この版に戻す", dialog());
    assert.ok(dialog().textContent.includes("「9/15 の公開」に戻しました。"));
  } finally { await app.cleanup(); }
});

test("attention: pages whose source changed (price, terms, legal) are called out above the list and open from there", async () => {
  const memory = createLocalizationMemory();
  const attention = (items) => ({ label: "価格・条件・法務のページ", items });
  let shown = attention([{ key: "YWJvdXQ", title: "私たちについて" }]);
  const adapter = { ...memory.adapter, loadOverview: async (signal) => { const result = await memory.adapter.loadOverview(signal); return { ...result, overview: { ...result.overview, ...(shown ? { attention: shown } : {}) } }; } };
  const app = await setup({ adapter });
  try {
    const band = document.querySelector(".lw-attention");
    assert.ok(band, "the call-out is shown");
    assert.ok(band.textContent.includes("価格・条件・法務のページの原文が更新されています（1 件）"));
    assert.ok(band.textContent.includes("公開中のEnglish版は前の版のままです。訳を直してから、更新を公開してください。"));
    assert.ok(!band.textContent.includes("確認済み"));
    assert.ok(band.compareDocumentPosition(document.querySelector(".cw-list")) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING, "it comes before the list");
    await press("私たちについて", band);
    assert.ok(button("一覧へ"), "the item opens from the call-out");
    await press("一覧へ");
    assert.ok(document.querySelector(".lw-attention"), "and it is still there on the list");
  } finally { await app.cleanup(); }

  shown = attention([]);
  const empty = await setup({ adapter });
  try { assert.equal(document.querySelector(".lw-attention"), null, "nothing is shown when no such page changed"); } finally { await empty.cleanup(); }
  shown = null;
  const omitted = await setup({ adapter });
  try { assert.equal(document.querySelector(".lw-attention"), null, "an adapter that omits it shows nothing"); } finally { await omitted.cleanup(); }
});

test("permissions: the site's list of allowed actions decides what the screen shows", async () => {
  const editor = createLocalizationMemory({ permissions: ["edit", "review", "translate"] });
  let app = await setup({ adapter: editor.adapter });
  try {
    assert.equal(button("English版を公開…"), undefined, "editors cannot publish");
    await press("公開の履歴");
    assert.equal(buttons(dialog()).filter((node) => nameOf(node).endsWith("に戻す…")).length, 0, "editors cannot roll back");
    await press("閉じる", dialog());
    await press("設定");
    assert.ok(document.body.textContent.includes("オフのときは、変わった箇所を未翻訳にするだけです。"));
    assert.ok(document.body.textContent.includes("人が直した訳は上書きせず"));
    assert.doesNotMatch(document.querySelector(".lw-settings").textContent, /未確認|確認してから|確認した訳|確認済み/);
    assert.ok(document.body.textContent.includes("設定を変える権限がありません"));
    assert.equal(document.querySelector('.lw-settings input[type="checkbox"]').disabled, true);
    assert.equal(button("保存する"), undefined);
  } finally { await app.cleanup(); }

  const viewer = createLocalizationMemory({ permissions: [] });
  app = await setup({ adapter: viewer.adapter });
  try {
    await openRow("トップ");
    assert.ok(document.body.textContent.includes("訳文を直す権限がありません"));
    assert.equal(input("title").getAttribute("aria-readonly"), "true");
    assert.equal(input("title").getAttribute("contenteditable"), "false");
    assert.equal(button("確認済みにする"), undefined);
    assert.equal(button("翻訳案を作る"), undefined);
    assert.equal(button("翻訳案を使う"), undefined);
    assert.equal(button("素材から選ぶ"), undefined);
    await setText("title", "typed anyway");
    await flush();
    assert.equal(commands(viewer).length, 0, "read-only inputs never save");
  } finally { await app.cleanup(); }

  const owner = createLocalizationMemory();
  app = await setup({ adapter: owner.adapter, initialView: "settings" });
  try {
    assert.equal(document.querySelector('[aria-labelledby="lw-settings-glossary"]'), null, "adapters without a glossary show no glossary");
    const checkbox = document.querySelector('.lw-settings input[type="checkbox"]');
    await click(checkbox, "checkbox");
    await press("保存する");
    assert.deepEqual(owner.named("saveSettings")[0].input, { expectedVersion: "set1", autoDraft: false });
    assert.ok(document.body.textContent.includes("保存しました。"));
  } finally { await app.cleanup(); }

  const denied = createLocalizationMemory();
  denied.state.forbidden = true;
  app = await setup({ adapter: denied.adapter });
  try { assert.ok(document.body.textContent.includes("翻訳を見る権限がありません")); } finally { await app.cleanup(); }
});

test("glossary settings: the glossary is listed without a review state or a review action", async () => {
  const memory = createLocalizationMemory({ glossary: true, firstRelease: true });
  let app = await setup({ adapter: memory.adapter, initialView: "settings" });
  try {
    const glossary = document.querySelector('[aria-labelledby="lw-settings-glossary"]');
    assert.ok(glossary);
    assert.equal(glossary.querySelector("h3").textContent, "用語集");
    assert.ok(glossary.textContent.includes("版：demo-glossary-v1"));
    assert.ok(glossary.textContent.includes("NIHONIHO"));
    assert.ok(glossary.textContent.includes("光町Hikari"));
    assert.doesNotMatch(glossary.textContent, /確認/);
    assert.equal(buttons(glossary).length, 0, "there is no glossary review action");
    assert.equal(button("この用語集を確認済みにする"), undefined);
    assert.equal((await memory.adapter.loadOverview(new AbortController().signal)).overview.blockers.some((entry) => entry.id === "glossary-review"), false, "the glossary review is not a release condition");
    assert.equal(memory.named("saveSettings").length, 0, "the screen never sends reviewGlossaryVersion");
  } finally { await app.cleanup(); }

  for (const reviewed of [true, false]) {
    const legacy = createLocalizationMemory({ glossary: { version: "demo-glossary-v1", entries: [{ source: "NIHO", target: "NIHO" }], reviewed } });
    app = await setup({ adapter: legacy.adapter, initialView: "settings" });
    try {
      const glossary = document.querySelector('[aria-labelledby="lw-settings-glossary"]');
      assert.ok(glossary.textContent.includes("NIHONIHO"));
      assert.doesNotMatch(glossary.textContent, /確認/, "the stored review flag is not shown");
      assert.equal(buttons(glossary).length, 0);
    } finally { await app.cleanup(); }
  }
});

test("stale responses: a late item, list or adapter response is dropped", async () => {
  const memory = createLocalizationMemory();
  const app = await setup({ adapter: memory.adapter });
  try {
    const held = memory.hold("loadItem");
    await openRow("トップ");
    assert.ok(document.body.textContent.includes("読み込んでいます…"));
    await press("一覧へ");
    await openRow("私たちについて");
    assert.ok(card("intro"), "the second item is open");
    await act(async () => held.release());
    await flush();
    assert.equal(card("lead"), null, "the first item's late response is ignored");
    assert.ok(card("intro"));
    assert.ok(document.querySelector(".lw-changed").textContent.includes("原文が更新された項目（1）"), "changed units are shown first");
    assert.equal(document.querySelector(".lw-changed .cw-hint").textContent, "原文が変わりました。訳を直すか、翻訳案を入れてください。");
    assert.equal(card("intro").querySelector("details summary").textContent, "前の日本語を見る");
    assert.ok(card("intro").querySelector("details").textContent.includes("小さな町の工房です。"));
    assert.ok(document.body.textContent.includes("日本語の未公開の変更は、日本語を公開するとここに出ます。"));
  } finally { await app.cleanup(); }

  const slow = createLocalizationMemory();
  const fresh = createLocalizationMemory({ permissions: ["edit"] });
  const holdList = slow.hold("listItems");
  const other = await setup({ adapter: slow.adapter });
  try {
    await other.render({ adapter: fresh.adapter });
    await act(async () => holdList.release());
    await flush();
    assert.deepEqual(rowTitles(), ["トップ", "私たちについて", "お知らせ一覧"]);
    assert.equal(button("English版を公開…"), undefined, "the new adapter's permissions are used");
    assert.equal(slow.named("listItems").length, 1, "the old adapter is not followed further");
  } finally { await other.cleanup(); }
});

test("translation job and preview frame", async () => {
  const memory = createLocalizationMemory({ frameUrl: "https://frame.example.test/render" });
  const app = await setup({ adapter: memory.adapter, autosaveDelay: 2000 });
  try {
    await openRow("トップ");
    const frame = document.querySelector("iframe.lw-frame");
    assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
    assert.equal(frame.getAttribute("referrerpolicy"), "no-referrer");
    const nonce = /#niho-preview=([A-Za-z0-9_-]{32})$/u.exec(frame.getAttribute("src"))[1];
    assert.deepEqual(memory.named("loadPreview").map((call) => call.input.cursor), [null, "units"]);
    const posted = [];
    frame.contentWindow.postMessage = (message, origin) => posted.push({ message, origin });
    const ready = { type: "niho-localization-preview", protocol: 1, nonce, event: "ready" };
    await act(async () => window.dispatchEvent(new dom.window.MessageEvent("message", { data: ready, source: window })));
    await flush();
    assert.equal(posted.length, 0, "messages from another window are ignored");
    await act(async () => window.dispatchEvent(new dom.window.MessageEvent("message", { data: { ...ready, nonce: "x".repeat(32) }, source: frame.contentWindow })));
    await flush();
    assert.equal(posted.length, 0, "a wrong nonce is ignored");
    await act(async () => window.dispatchEvent(new dom.window.MessageEvent("message", { data: ready, source: frame.contentWindow })));
    await waitFor(() => posted.length === 1, "authenticated preview handshake");
    assert.equal(posted.length, 1);
    assert.equal(posted[0].origin, "*");
    assert.equal(posted[0].message.event, "render");
    assert.equal(posted[0].message.locale, "en");
    assert.equal(posted[0].message.materials.length, 2);
    await setText("title", "Unsaved title");
    await waitFor(() => posted.at(-1)?.message.overrides?.some((entry) => entry.unitId === "title" && entry.value === "Unsaved title"), "preview reflects unsaved text");
    const override = (unitId) => posted.at(-1).message.overrides.find((entry) => entry.unitId === unitId);
    assert.deepEqual(override("title"), { unitId: "title", value: "Unsaved title" }, "unsaved input is shown in the preview");
    assert.deepEqual(override("lead"), { unitId: "lead", value: null });
    assert.equal(posted.at(-1).message.overrides.length, 4, "every unit's current value is sent");
    assert.equal(commands(memory).length, 0);
    await press("360");
    await waitFor(() => posted.at(-1)?.message.width === 360, "preview width update");
    assert.equal(posted.at(-1).message.width, 360);
    await press("日本語", document.querySelector(".lw-preview"));
    await waitFor(() => posted.at(-1)?.message.locale === "ja", "preview locale update");
    assert.equal(posted.at(-1).message.locale, "ja");
    assert.deepEqual(posted.at(-1).message.overrides, []);

    await press("翻訳案を作る");
    await waitFor(() => document.body.textContent.includes("翻訳案ができました"), "translation job completion");
    assert.equal(memory.named("requestTranslation").length, 1);
    assert.ok(memory.named("readJob").length >= 2);
    assert.ok(document.body.textContent.includes("翻訳案ができました"));
    assert.ok(card("body").querySelector(".lw-candidate").textContent.includes("[EN] 詳しくは"));
    assert.equal(inputText("title"), "Unsaved title", "reloading after the job keeps unsaved input");
    await press("一覧へ");
    assert.equal(commands(memory, "set-value").at(-1).input.value, "Unsaved title", "going back saves first");
  } finally { await app.cleanup(); }
});

test("band: a version named after its publish time does not repeat the time", async () => {
  const memory = createLocalizationMemory({ currentLabel: "2026/10/1 10:00 の公開" });
  const app = await setup({ adapter: memory.adapter });
  try {
    const line = document.querySelector(".lw-band .lw-band-line").textContent;
    assert.equal(line, "公開中：2026/10/1 10:00 の公開");
    assert.equal(document.querySelector(".cw-search input").getAttribute("placeholder"), "検索", "the placeholder fits the search box");
    assert.ok(document.querySelector(".cw-search .cw-sr").textContent.includes("題名・アドレス"), "the label still says what is searched");
  } finally { await app.cleanup(); }
});

test("embedded Studio CMS item: the automatic translation button uses the host wording and cannot be pressed twice (#909)", async () => {
  const memory = createLocalizationMemory();
  const text = { action: "今すぐ自動で訳す", running: "英語に自動で訳しています…", done: "英語の訳を入れました。" };
  const app = await setupEmbeddedItem({ adapter: memory.adapter, translationText: text });
  try {
    assert.equal(button("翻訳案を作る"), undefined);
    const start = button(text.action);
    assert.ok(start);
    await act(async () => { start.click(); start.click(); });
    await waitFor(() => document.body.textContent.includes(text.done), "automatic translation completion");
    assert.equal(memory.named("requestTranslation").length, 1, "a second press while requesting is ignored");
    assert.equal(document.body.textContent.includes("翻訳案を作っています"), false);
  } finally { await app.cleanup(); }
});
