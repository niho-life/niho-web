import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { createAdapter, schema } from "./collection-fixtures.mjs";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://host.example.test/studio" });
for (const key of ["window", "document", "navigator", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "Element", "Node", "Event", "MouseEvent", "KeyboardEvent", "FocusEvent", "DOMParser", "File"]) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CollectionWorkspace } = await import("../dist/collection-workspace.js");

const flush = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
const advance = async (t, ms) => { await act(async () => t.mock.timers.tick(ms)); await flush(); };
async function waitFor(condition, description, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}
const nameOf = (node) => (node.getAttribute("aria-label") || node.textContent).replace(/\s+/gu, " ").trim();
const buttons = (scope = document) => [...scope.querySelectorAll("button")];
const button = (name, scope = document) => buttons(scope).find((node) => nameOf(node) === name);
const click = async (target) => { assert.ok(target, "button not found"); await act(async () => target.click()); await flush(); };
const press = async (name, scope) => { const target = button(name, scope); assert.ok(target, `button ${name}`); await click(target); };
const valueSetter = (node) => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value").set;
async function type(node, value) {
  assert.ok(node, "input not found");
  await act(async () => { valueSetter(node).call(node, value); node.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
}
async function key(node, keyName, options = {}) { await act(async () => node.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: keyName, bubbles: true, cancelable: true, ...options }))); await flush(); }
async function chooseFile(input, file) {
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => input.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
  await flush();
}
const field = (key) => document.querySelector(`[data-field="${key}"]`);
const rows = () => [...document.querySelectorAll(".cw-row")];
const rowTitles = () => rows().map((row) => row.querySelector(".cw-row-title").textContent);
const lastSave = (fixture) => fixture.named("saveDraft").at(-1)?.input;

async function setup(props) {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container), navigations = [];
  let current = { onNavigate: (state) => navigations.push(state), ...props };
  const render = async (next = {}) => { current = { ...current, ...next }; await act(async () => root.render(createElement(CollectionWorkspace, current))); await flush(); };
  await render();
  return { navigations, render, container, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}
async function openRow(title) {
  const target = [...document.querySelectorAll("button.cw-row-open")].find((node) => node.querySelector(".cw-row-title").textContent === title);
  await click(target);
}

test("list: nav, counts, rows, search and tabs follow the definitions and both orderings", async () => {
  const fixture = createAdapter();
  const app = await setup({ adapter: fixture.adapter });
  try {
    const nav = [...document.querySelectorAll(".cw-nav button")];
    assert.deepEqual(nav.map(nameOf), ["記事（5 件）", "サークル（3 件）", "カテゴリ（2 件）"]);
    assert.equal(nav[0].getAttribute("aria-current"), "page");
    // 行の寄せ方とメニューの折り返しは自分で決める（ホストのボタンの共通スタイルの中央寄せを受けない・320px ではみ出さない）
    const css = document.querySelector(".nw-collection style").textContent;
    assert.ok(css.includes(".cw-row-open{display:flex;align-items:center;justify-content:flex-start;"));
    assert.ok(css.includes(".cw-nav ul{display:flex;flex-wrap:wrap;gap:4px}"));
    assert.equal(document.querySelector(".cw-list-title h2").textContent, "記事");
    assert.equal(document.querySelector(".cw-count").textContent, "5 件");
    assert.deepEqual([...document.querySelectorAll(".cw-filters button")].map(nameOf), ["すべて（5 件）", "公開中（3 件）", "下書き（2 件）"]);
    assert.deepEqual(rowTitles(), ["秋の読書会のお知らせ", "冬至のキャンドルナイト", "夏祭りのふりかえり", "工房の見学レポート", "海辺の朝さんぽ"]);
    const byTitle = (title) => rows().find((row) => row.querySelector(".cw-row-title").textContent === title);
    assert.ok(byTitle("海辺の朝さんぽ").textContent.includes("公開中"));
    assert.ok(byTitle("海辺の朝さんぽ").querySelector(".cw-row-sub").textContent.includes("/posts/morning-walk"));
    assert.equal(byTitle("海辺の朝さんぽ").querySelector(".cw-cell-published time").textContent, "2026/10/20 18:00");
    assert.ok(byTitle("海辺の朝さんぽ").querySelector(".cw-cell-updated").textContent.includes("編集担当（架空）"));
    assert.equal(byTitle("海辺の朝さんぽ").querySelector(".cw-thumb img").getAttribute("src"), "https://media.example.test/p1.jpg?w=160");
    assert.ok(byTitle("工房の見学レポート").textContent.includes("変更あり"));
    assert.ok(byTitle("工房の見学レポート").textContent.includes("前回の公開に失敗"));
    assert.ok(byTitle("秋の読書会のお知らせ").textContent.includes("下書き"));
    assert.ok(byTitle("夏祭りのふりかえり").textContent.includes("反映中"));
    assert.ok(byTitle("冬至のキャンドルナイト").textContent.includes("予約 10/30 9:00"));
    for (const row of rows()) assert.ok(row.querySelector(".cw-pill").textContent.trim(), "status is written in words, not only color");

    await type(document.querySelector(".cw-search input"), "工房");
    assert.deepEqual(rowTitles(), ["工房の見学レポート"]);
    await type(document.querySelector(".cw-search input"), "存在しない");
    assert.ok(document.body.textContent.includes("「存在しない」に当てはまる記事はありません。"));
    await press("絞り込みをやめる");
    await press("下書き（2 件）");
    assert.equal(button("下書き（2 件）").getAttribute("aria-pressed"), "true");
    assert.deepEqual(rowTitles(), ["秋の読書会のお知らせ", "冬至のキャンドルナイト"]);
    await press("公開中（3 件）");
    assert.deepEqual(rowTitles(), ["夏祭りのふりかえり", "工房の見学レポート", "海辺の朝さんぽ"]);
    assert.ok(button("新しく書く"));

    await press("サークル（3 件）");
    assert.deepEqual(app.navigations.at(-1), { collectionId: "circles", itemId: null });
    assert.deepEqual(rowTitles(), ["写真散歩", "将棋クラブ", "朝ヨガの会"], "manual ordering: no order first, then ascending");
    assert.ok(rows().every((row) => row.querySelector(".cw-thumb").dataset.shape === "round"));
    assert.equal(rows()[2].querySelector(".cw-thumb img").getAttribute("src"), "/media/c1.svg?w=160");
    assert.ok(rows()[2].querySelector(".cw-row-sub").textContent.includes("朝ヨガの会の主催（架空）"), "subtitle is shown under the title");
    await press("「写真散歩」の操作");
    assert.deepEqual([...document.querySelectorAll('[role="menu"] button')].map(nameOf), ["開く"], "capabilities false hide duplicate, unpublish and remove");
    await key(document.activeElement, "Escape");
    assert.equal(document.activeElement, button("「写真散歩」の操作"));
    await press("カテゴリ（2 件）");
    assert.equal(button("追加する"), undefined, "create false hides the add button");
    assert.deepEqual(rowTitles(), ["地域", "イベント"]);
  } finally { await app.cleanup(); }
});

test("editor: opens an item, splits main and side, and autosaves once about a second after editing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fixture = createAdapter();
  const app = await setup({ adapter: fixture.adapter, itemLanguages: {
    source: "日本語", target: "English", targetHref: ({ collectionId, itemId }) => `/translations/${collectionId}/${itemId}`,
  } });
  try {
    await openRow("海辺の朝さんぽ");
    const languages = document.querySelector('.cw-language-tabs');
    assert.equal(languages.querySelector('[aria-current="page"]').textContent, "日本語（編集中）");
    assert.equal(languages.querySelector('a').getAttribute('href'), '/translations/posts/p1');
    assert.equal(languages.querySelector('a').getAttribute('target'), '_blank');
    assert.equal(languages.querySelector('a').getAttribute('rel'), 'noopener noreferrer');
    assert.deepEqual(app.navigations.at(-1), { collectionId: "posts", itemId: "p1" });
    assert.deepEqual(fixture.named("loadItem").at(-1).input, { collectionId: "posts", itemId: "p1" });
    const mainKeys = [...document.querySelectorAll(".cw-editor-main [data-field]")].map((node) => node.dataset.field);
    const sideKeys = [...document.querySelectorAll(".cw-editor-side [data-field]")].map((node) => node.dataset.field);
    assert.deepEqual(mainKeys, ["title", "cover", "body"]);
    assert.deepEqual(sideKeys, ["slug", "category", "related", "keywords", "kind", "days", "eventAt", "source", "summary"]);
    assert.ok(document.querySelector(".cw-editor-side .cw-side-section h3").textContent === "公開");
    assert.equal(field("slug").querySelector("input").value, "morning-walk", "アドレスは右の列の欄で見える");
    assert.equal(document.querySelector(".cw-facts").textContent.includes("アドレス"), false, "アドレスの欄があれば公開の欄に重ねて出さない");
    assert.equal(document.querySelector(".cw-editor-bar .cw-language-tabs") !== null, true, "言語の切り替えは上の帯の中");
    assert.equal(field("cover").querySelector(".cw-hint").textContent, "一覧と記事の上に出ます。");
    assert.equal(document.querySelector(".cw-editor-actions a").getAttribute("href"), "https://preview.example.test/posts/p1");
    assert.equal(button("公開中").disabled, true);
    for (const input of document.querySelectorAll(".cw-editor input:not([type=file]), .cw-editor textarea, .cw-editor [contenteditable]")) {
      const labelled = input.getAttribute("aria-label") || input.getAttribute("aria-labelledby") || document.querySelector(`label[for="${input.id}"]`) || input.closest("label");
      assert.ok(labelled, `input ${input.id} has a label`);
    }

    const title = document.getElementById(document.querySelector('[data-field="title"] label').htmlFor);
    await type(title, "海辺の朝");
    await type(title, "海辺の朝さんぽ（改）");
    assert.equal(document.querySelector(".cw-save-state").textContent, "保存中…");
    assert.equal(button("変更を公開する").disabled, false);
    await advance(t, 500);
    assert.equal(fixture.named("saveDraft").length, 0, "waits before saving");
    await advance(t, 500);
    assert.equal(fixture.named("saveDraft").length, 1, "saves once");
    assert.equal(lastSave(fixture).version, "v1");
    assert.equal(lastSave(fixture).values.title, "海辺の朝さんぽ（改）");
    assert.deepEqual(Object.keys(lastSave(fixture).values), ["title", "cover", "body", "slug", "category", "related", "keywords", "kind", "days", "eventAt", "source", "summary"]);
    await flush();
    assert.equal(document.querySelector(".cw-save-state").textContent, "保存しました");
    assert.ok(document.querySelector(".cw-editor-status").textContent.includes("変更あり"));
    await type(title, "海辺の朝さんぽ（再）");
    await advance(t, 1000);
    assert.equal(fixture.named("saveDraft").length, 2);
    assert.equal(lastSave(fixture).version, "v101", "the next save uses the version the first save returned");
  } finally { await app.cleanup(); }
});

test("CMS item: a direct target-language link opens the target tab and keeps the URL in sync", async () => {
  const fixture = createAdapter(), languages = [];
  const app = await setup({ adapter: fixture.adapter, initialCollectionId: "posts", initialItemId: "p1", itemLanguages: {
    source: "日本語", target: "English", initialLanguage: "target", onLanguageChange: (language) => languages.push(language),
    targetHref: () => "/translations/posts/p1", renderTarget: () => createElement("div", { "data-test-target": "true" }, "英語の編集"),
  } });
  try {
    assert.equal(document.querySelector('.cw-language-tabs [aria-current="page"]').textContent, "English");
    assert.ok(document.querySelector('[data-test-target="true"]'));
    await press("日本語", document.querySelector(".cw-language-tabs"));
    assert.equal(document.querySelector('.cw-language-tabs [aria-current="page"]').textContent, "日本語");
    await press("English", document.querySelector(".cw-language-tabs"));
    assert.deepEqual(languages, ["source", "target"]);
  } finally { await app.cleanup(); }
});

test("editor: conflict never overwrites and reloads on request; invalid shows errors under fields", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let mode = "conflict";
  const fixture = createAdapter({
    saveDraft: async (input) => {
      if (mode === "conflict") { mode = "ok"; fixture.store.posts.get("p1").title = "ほかの人の題名"; fixture.store.posts.get("p1").values.title = "ほかの人の題名"; fixture.store.posts.get("p1").version = "v9"; return { status: "conflict", item: structuredClone(fixture.store.posts.get("p1")) }; }
      if (mode === "invalid") return { status: "invalid", errors: [{ field: "slug", message: "このアドレスはほかの記事が使っています。" }, { field: "", message: "全体の確かめに失敗しました。" }] };
      return undefined;
    },
  });
  const app = await setup({ adapter: fixture.adapter, autosaveDelay: 20, initialCollectionId: "posts", initialItemId: "p1", itemLanguages: {
    source: "日本語", target: "English", targetHref: () => "/translations/posts/p1",
    renderTarget: () => createElement("div", { "data-test-target": "true" }, "英語の編集"),
  } });
  try {
    assert.equal(app.navigations.length, 0, "the initial view does not navigate");
    const title = () => document.querySelector('[data-field="title"] textarea');
    await type(title(), "わたしの題名");
    await advance(t, 20);
    const alert = document.querySelector('.cw-banner[role="alert"]');
    assert.ok(alert.textContent.includes("ほかの人が先に保存しました"));
    assert.ok(alert.textContent.includes("いま直したところは消えます"));
    await type(title(), "わたしの題名2");
    await advance(t, 20);
    assert.equal(fixture.named("saveDraft").length, 1, "no further save while in conflict");
    assert.equal(button("変更を公開する")?.disabled ?? button("公開する")?.disabled ?? true, true);
    await press("最新を読み込む");
    assert.equal(title().value, "ほかの人の題名");
    assert.equal(document.querySelector('.cw-banner[role="alert"]'), null);

    mode = "invalid";
    await type(document.querySelector('[data-field="slug"] input'), "taken");
    await advance(t, 20);
    assert.equal(field("slug").querySelector(".cw-error").textContent, "このアドレスはほかの記事が使っています。");
    assert.equal(field("slug").querySelector("input").getAttribute("aria-invalid"), "true");
    assert.ok(field("slug").querySelector("input").getAttribute("aria-describedby").includes(field("slug").querySelector(".cw-error").id));
    assert.ok(document.body.textContent.includes("全体の確かめに失敗しました。"));
    assert.equal(document.querySelector(".cw-save-state").textContent, "保存できませんでした（直すところがあります）");
    assert.equal(fixture.named("saveDraft").at(-1).input.version, "v9");
  } finally { await app.cleanup(); }
});

test("editor: publish stops on required and slug errors with focus, then flushes the draft and publishes", async () => {
  const fixture = createAdapter();
  Object.assign(fixture.store.posts.get("p2"), { title: "" });
  Object.assign(fixture.store.posts.get("p2").values, { title: "", slug: "日本語のアドレス" });
  const app = await setup({ adapter: fixture.adapter, autosaveDelay: 5000, initialCollectionId: "posts", initialItemId: "p2" });
  try {
    await press("公開する");
    assert.equal(fixture.named("publish").length, 0);
    assert.equal(field("title").querySelector(".cw-error").textContent, "入力してください。");
    assert.ok(field("slug").querySelector(".cw-error").textContent.includes("半角の英数字"));
    assert.equal(document.activeElement, field("title").querySelector("textarea"), "focus moves to the first invalid field");
    assert.ok(document.querySelector('.cw-banner[role="alert"]').textContent.includes("公開できません"));
    await type(field("title").querySelector("textarea"), "秋の読書会");
    assert.equal(field("title").querySelector(".cw-error"), null, "editing clears the field error");
    const sideToggle = document.querySelector(".cw-side-toggle"), side = document.querySelector(".cw-editor-side");
    await click(sideToggle);
    assert.equal(side.hidden, true);
    await press("公開する");
    assert.equal(side.hidden, false, "an error in a side field opens the closed properties");
    assert.equal(sideToggle.getAttribute("aria-expanded"), "true");
    assert.equal(document.activeElement, field("slug").querySelector("input"));
    await type(field("slug").querySelector("input"), "book-club");
    await press("公開する");
    await flush();
    const order = fixture.calls.map((call) => call.name).filter((name) => name === "saveDraft" || name === "publish");
    assert.deepEqual(order, ["saveDraft", "publish"], "the waiting draft is saved before publishing");
    assert.equal(fixture.named("publish")[0].input.version, "v101");
    assert.ok(document.querySelector('.cw-banner[role="status"]').textContent.includes("公開しました。サイトに出るまで少しかかります。"));
    assert.equal(button("反映中").disabled, true);
  } finally { await app.cleanup(); }
});

test("editor: image, reference, tags, select, datetime, url and rich text change values in the contract shapes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reject = false;
  const fixture = createAdapter({ uploadImage: async () => reject ? { status: "rejected", reason: "size" } : undefined });
  const app = await setup({ adapter: fixture.adapter, autosaveDelay: 10, initialCollectionId: "posts", initialItemId: "p1" });
  const settle = async () => { await advance(t, 10); };
  try {
    assert.equal(field("cover").querySelector("img").getAttribute("src"), "https://media.example.test/p1.jpg?w=480");
    const photo = new File(["x"], "photo.jpg", { type: "image/jpeg" });
    await chooseFile(field("cover").querySelector('input[type="file"]'), photo);
    assert.equal(fixture.named("uploadImage")[0].input.collectionId, "posts");
    assert.equal(fixture.named("uploadImage")[0].input.file, photo);
    await settle();
    assert.match(lastSave(fixture).values.cover, /^https:\/\/media\.example\.test\/upload-\d+\.jpg$/u);
    // 画像を押すと「置き換える・外す」のメニュー（ボタンを常に並べない、#910）
    assert.equal(button("カバー画像を外す"), undefined);
    await press("カバー画像を変える");
    await press("画像を外す");
    await settle();
    assert.equal(lastSave(fixture).values.cover, null);
    assert.ok(field("cover").querySelector(".cw-image-add"), "画像が無いときは点線の枠から選ぶ");
    reject = true;
    await chooseFile(field("cover").querySelector('input[type="file"]'), photo);
    assert.ok(field("cover").querySelector('[role="alert"]').textContent.includes("画像が大きすぎます"));
    reject = false;

    const categorySearch = field("category").querySelector('input[type="search"]');
    await type(categorySearch, "イベ");
    await press("イベント", field("category"));
    await settle();
    assert.deepEqual(lastSave(fixture).values.category, ["t2"]);
    await type(field("category").querySelector('input[type="search"]'), "地");
    await press("地域", field("category"));
    await settle();
    assert.deepEqual(lastSave(fixture).values.category, ["t1"], "single reference replaces");
    await press("「地域」を外す");
    await settle();
    assert.deepEqual(lastSave(fixture).values.category, []);
    await type(field("related").querySelector('input[type="search"]'), "将棋");
    await press("将棋クラブ", field("related"));
    await type(field("related").querySelector('input[type="search"]'), "ヨガ");
    await press("朝ヨガの会", field("related"));
    await settle();
    assert.deepEqual(lastSave(fixture).values.related, ["c2", "c1"]);

    const tag = field("keywords").querySelector('input[type="text"]');
    await type(tag, "朝"); await key(tag, "Enter");
    await type(tag, "朝"); await key(tag, "Enter");
    await type(tag, "  散歩  "); await press("足す", field("keywords"));
    await press("「海」を外す");
    await settle();
    assert.deepEqual(lastSave(fixture).values.keywords, ["朝", "散歩"]);
    await type(tag, "変換中"); await key(tag, "Enter", { isComposing: true });
    assert.equal(field("keywords").querySelectorAll(".cw-chip").length, 2, "Enter while composing does not add");

    // 1 つだけ選ぶ選択肢はプルダウン（ラベルが欄に結ばれ、選択肢は名前で読める）
    const kind = field("kind").querySelector("select");
    assert.equal(document.querySelector(`label[for="${kind.id}"]`).textContent, "種類");
    assert.deepEqual([...kind.options].map((option) => option.textContent), ["なし", "お知らせ", "レポート"]);
    const choose = async (select, value) => { await act(async () => { select.value = value; select.dispatchEvent(new dom.window.Event("change", { bubbles: true })); }); };
    await choose(kind, "news");
    await settle();
    assert.deepEqual(lastSave(fixture).values.kind, ["news"]);
    await choose(kind, "");
    await settle();
    assert.deepEqual(lastSave(fixture).values.kind, []);
    const day = (label) => [...field("days").querySelectorAll("label")].find((node) => node.textContent.trim() === label).querySelector("input");
    await click(day("月")); await click(day("土")); await click(day("月"));
    await settle();
    assert.deepEqual(lastSave(fixture).values.days, ["sat"]);

    await type(field("eventAt").querySelector('input[type="datetime-local"]'), "2026-11-03T10:30");
    await settle();
    assert.equal(lastSave(fixture).values.eventAt, "2026-11-03T01:30:00.000Z");
    assert.equal(field("eventAt").querySelector("input").value, "2026-11-03T10:30");
    await press("開催日時を消す");
    await settle();
    assert.equal(lastSave(fixture).values.eventAt, null);
    await type(field("source").querySelector('input[type="url"]'), "https://example.test/a");
    await type(field("summary").querySelector("textarea"), "説明の文");
    await settle();
    assert.equal(lastSave(fixture).values.source, "https://example.test/a");
    assert.equal(lastSave(fixture).values.summary, "説明の文");

    const area = field("body").querySelector('[contenteditable="true"]');
    assert.equal(area.innerHTML, "<p>朝の海辺を歩きました。</p>");
    for (const name of ["段落", "見出し", "小見出し", "太字", "斜体", "箇条書き", "番号付き", "引用"]) await press(name, field("body"));
    await act(async () => { area.innerHTML = '<p onclick="x()">本文<script>bad()</script> <b>強く</b></p>'; area.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
    await settle();
    assert.equal(lastSave(fixture).values.body, "<p>本文 <strong>強く</strong></p>");
    await chooseFile(field("body").querySelector('input[type="file"]'), photo);
    await settle();
    assert.match(lastSave(fixture).values.body, /^<p>本文 <strong>強く<\/strong><\/p><p><img src="https:\/\/media\.example\.test\/upload-\d+\.jpg" alt="" width="1200" height="800"><\/p>$/u);
    await press("リンク", field("body"));
    await type(field("body").querySelector('input[type="url"]'), "javascript:alert(1)");
    await press("リンクにする", field("body"));
    assert.ok(field("body").querySelector(".cw-error").textContent.includes("https://"));

    const saved = lastSave(fixture).values;
    for (const key of ["category", "related", "keywords", "kind", "days"]) assert.ok(Array.isArray(saved[key]), key);
    for (const key of ["title", "body", "slug", "source", "summary"]) assert.equal(typeof saved[key], "string", key);
  } finally { await app.cleanup(); }
});

test("editor: image controls keep stable asset references through load, upload, preview and clear", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reference = { provider: "kamakura-upload", id: "123e4567-e89b-42d3-a456-426614174000" };
  const fixture = createAdapter();
  fixture.store.posts.get("p1").values.cover = reference;
  fixture.adapter.imageUrl = (image, width) => typeof image === "string" ? `${image}?w=${width}` : `/assets/${image.id}/preview?w=${width}`;
  const uploads = [];
  fixture.adapter.uploadAsset = async (input) => { uploads.push(input); return { status: "uploaded", reference }; };
  const app = await setup({ adapter: fixture.adapter, autosaveDelay: 10, initialCollectionId: "posts", initialItemId: "p1" });
  const settle = async () => { await advance(t, 10); };
  try {
    assert.equal(field("cover").querySelector("img").getAttribute("src"), `/assets/${reference.id}/preview?w=480`);
    await press("カバー画像を変える");
    assert.ok(button("画像を外す"), "loaded references remain removable");
    await key(document.activeElement, "Escape");

    const photo = new File(["x"], "new-cover.jpg", { type: "image/jpeg" });
    await chooseFile(field("cover").querySelector('input[type="file"]'), photo);
    await settle();
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].collectionId, "posts");
    assert.equal(uploads[0].file, photo);
    assert.deepEqual(lastSave(fixture).values.cover, reference);
    assert.equal(field("cover").querySelector("img").getAttribute("src"), `/assets/${reference.id}/preview?w=480`);

    await press("カバー画像を変える");
    await press("画像を外す");
    await settle();
    assert.equal(lastSave(fixture).values.cover, null);
  } finally { await app.cleanup(); }
});

test("unpublish asks the host for one more sentence, such as the English page going private too (#528)", async () => {
  const fixture = createAdapter(), notes = [];
  const adapter = { ...fixture.adapter, async unpublishNote(target) { notes.push(target); return target.itemId === "p1" ? "英語のページも非公開になります。" : null; } };
  const app = await setup({ adapter });
  try {
    await click(button("「海辺の朝さんぽ」の操作"));
    await press("非公開にする");
    await flush();
    const dialog = document.querySelector('[role="dialog"]');
    assert.ok(dialog.textContent.includes("サイトから外れます。もう一度公開するまで、このアドレスは開けなくなります。英語のページも非公開になります。"));
    assert.deepEqual(notes, [{ collectionId: "posts", itemId: "p1" }]);
    await press("やめる");
    assert.equal(fixture.named("unpublish").length, 0);
    // 英語が無い項目では足さない。読めないときも、いつもの文だけで確かめる。
    await openRow("工房の見学レポート");
    await press("その他の操作");
    await press("非公開にする");
    await flush();
    assert.ok(document.querySelector('[role="dialog"]').textContent.includes("このアドレスは開けなくなります。"));
    assert.equal(document.querySelector('[role="dialog"]').textContent.includes("英語のページ"), false);
  } finally { await app.cleanup(); }
});

test("remove and unpublish only after confirmation, with focus returned; capabilities hide actions", async () => {
  const fixture = createAdapter();
  const app = await setup({ adapter: fixture.adapter });
  try {
    const menuButton = () => button("「海辺の朝さんぽ」の操作");
    await click(menuButton());
    assert.deepEqual([...document.querySelectorAll('[role="menu"] button')].map(nameOf), ["開く", "複製する", "非公開にする", "削除する"]);
    await press("削除する");
    const dialog = document.querySelector('[role="dialog"]');
    assert.ok(dialog.textContent.includes("「海辺の朝さんぽ」を削除しますか？"));
    assert.ok(dialog.contains(document.activeElement));
    const dialogButtons = [...dialog.querySelectorAll("button")];
    dialogButtons.at(-1).focus();
    await key(dialogButtons.at(-1), "Tab");
    assert.equal(document.activeElement, dialogButtons[0], "Tab stays inside the dialog");
    await key(document.activeElement, "Escape");
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(fixture.named("remove").length, 0);
    assert.equal(document.activeElement, menuButton(), "focus returns to the menu button");
    await click(menuButton());
    await press("削除する");
    await press("削除する", document.querySelector('[role="dialog"]'));
    await flush();
    assert.deepEqual(fixture.named("remove")[0].input, { collectionId: "posts", itemId: "p1", version: "v1" });
    assert.ok(document.querySelector('.cw-toast[role="status"]').textContent.includes("削除しました。"));
    assert.equal(rowTitles().includes("海辺の朝さんぽ"), false);

    await openRow("工房の見学レポート");
    await press("その他の操作");
    assert.deepEqual([...document.querySelectorAll('[role="menu"] button')].map(nameOf), ["変更を取り消す", "非公開にする", "複製する", "削除する"]);
    await press("非公開にする");
    await press("やめる");
    assert.equal(fixture.named("unpublish").length, 0);
    await press("その他の操作");
    await press("非公開にする");
    await press("非公開にする", document.querySelector('[role="dialog"]'));
    await flush();
    assert.equal(fixture.named("unpublish").length, 1);
    assert.ok(document.querySelector('.cw-banner[role="status"]').textContent.includes("非公開にしました。"));

    await press("一覧へ");
    await press("サークル（3 件）");
    await openRow("将棋クラブ");
    assert.equal(button("その他の操作"), undefined, "no menu when every action is unavailable");
    assert.equal(document.querySelector(".cw-schedule"), null, "schedule hidden when capability is false");
  } finally { await app.cleanup(); }
});

test("forbidden clears content; adapter swap and close abort old reads and discard late responses", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const forbidden = await setup({ adapter: createAdapter({ loadSchema: async () => ({ status: "forbidden" }) }).adapter });
  try {
    assert.ok(document.body.textContent.includes("コンテンツを見る権限がありません"));
    assert.equal(document.querySelector(".cw-nav"), null);
  } finally { await forbidden.cleanup(); }

  const listForbidden = await setup({ adapter: createAdapter({ listItems: async (input) => input.collectionId === "posts" ? { status: "forbidden" } : undefined }).adapter });
  try {
    assert.ok(document.querySelector(".cw-main").textContent.includes("記事を見る権限がありません"));
    assert.equal(rows().length, 0);
    assert.ok(document.querySelector(".cw-nav").textContent.includes("サークル"));
  } finally { await listForbidden.cleanup(); }

  let deny = false;
  const fixture = createAdapter({ saveDraft: async () => deny ? { status: "forbidden" } : undefined });
  const app = await setup({ adapter: fixture.adapter, autosaveDelay: 10, initialCollectionId: "posts", initialItemId: "p1" });
  try {
    deny = true;
    await type(document.querySelector('[data-field="title"] textarea'), "消える入力");
    await advance(t, 10);
    assert.ok(document.body.textContent.includes("記事を見る権限がありません"));
    assert.equal(document.querySelector('[data-field="title"]'), null);
    assert.equal(document.body.textContent.includes("消える入力"), false);
  } finally { await app.cleanup(); }

  let finishOld, oldSignal;
  const old = createAdapter({ loadSchema: (_input, signal) => { oldSignal = signal; return new Promise((resolve) => { finishOld = resolve; }); } });
  const swapped = await setup({ adapter: old.adapter });
  try {
    const replacement = createAdapter({ loadSchema: async () => ({ ...schema(), collections: [schema().collections[1]] }) });
    await swapped.render({ adapter: replacement.adapter });
    assert.equal(oldSignal.aborted, true);
    await act(async () => finishOld(schema())); await flush();
    assert.deepEqual([...document.querySelectorAll(".cw-nav button")].map(nameOf), ["サークル（3 件）"], "late response from the old adapter is discarded");
  } finally { await swapped.cleanup(); }

  let itemSignal;
  const slow = createAdapter({ loadItem: (_input, signal) => { itemSignal = signal; return new Promise(() => {}); } });
  const closing = await setup({ adapter: slow.adapter, initialCollectionId: "posts", initialItemId: "p1" });
  await closing.cleanup();
  assert.equal(itemSignal.aborted, true);
});

test("the live page URL is a visible link beside the status, follows the language and publication, and is absent without a live page", async () => {
  const plain = await setup({ adapter: createAdapter().adapter, initialCollectionId: "posts", initialItemId: "p1" });
  try { assert.equal(document.querySelector(".cw-public-link"), null, "URL を返さないホストには出さない"); }
  finally { await plain.cleanup(); }

  const fixture = createAdapter(), reads = [];
  let urls = { source: "https://www.example.test/posts/morning-walk", target: "https://www.example.test/en/posts/morning-walk", later: "ignored" }, fail = false, published;
  fixture.adapter.loadPublicUrls = async (target) => { reads.push(target); if (fail) throw new Error("private upstream detail"); return urls; };
  const itemLanguages = { source: "日本語", target: "English", targetHref: () => "/translations/posts/p1",
    renderTarget: ({ onPublished }) => { published = onPublished; return createElement("div", { "data-test-target": "true" }, "英語の編集"); } };
  const link = () => document.querySelector(".cw-editor-bar .cw-public-link");
  const returnToWindow = async () => { await act(async () => dom.window.dispatchEvent(new dom.window.Event("focus"))); await flush(); };
  const app = await setup({ adapter: fixture.adapter, autosaveDelay: 10, initialCollectionId: "posts", initialItemId: "p1", itemLanguages });
  try {
    assert.deepEqual(reads, [{ collectionId: "posts", itemId: "p1" }], "開いたときに1回だけ読む");
    assert.equal(link().getAttribute("href"), "https://www.example.test/posts/morning-walk");
    assert.equal(link().querySelector(".cw-public-link-text").textContent, "www.example.test/posts/morning-walk");
    assert.equal(link().title, "https://www.example.test/posts/morning-walk", "縮めて見せても全体が分かる");
    assert.equal(link().target, "_blank");
    assert.equal(link().rel, "noopener noreferrer");
    assert.equal(nameOf(link()), "公開ページ: www.example.test/posts/morning-walk（新しいタブで開く）");
    assert.ok(link().closest(".cw-editor-status"), "公開の状態の横に出す");

    await press("English", document.querySelector(".cw-language-tabs"));
    assert.equal(link().getAttribute("href"), "https://www.example.test/en/posts/morning-walk", "英語の画面では英語のページ");
    urls = { source: urls.source, target: "https://www.example.test/en/posts/walk" };
    await act(async () => published()); await flush();
    assert.equal(link().getAttribute("href"), "https://www.example.test/en/posts/walk", "英語の画面から公開したら読み直す");
    await press("日本語", document.querySelector(".cw-language-tabs"));

    urls = { source: "https://www.example.test/posts/walk-2026", target: null };
    await type(field("slug").querySelector('input[type="text"]'), "walk-2026");
    await press("変更を公開する"); await flush();
    assert.equal(link().getAttribute("href"), "https://www.example.test/posts/walk-2026", "公開したら新しい URL になる");
    await press("English", document.querySelector(".cw-language-tabs"));
    assert.equal(link(), null, "公開していない言語には出さない");
    await press("日本語", document.querySelector(".cw-language-tabs"));

    fail = true;
    await returnToWindow();
    assert.equal(link().getAttribute("href"), "https://www.example.test/posts/walk-2026", "読めなかったときは前のまま");
    fail = false;
    urls = { source: "javascript:alert(1)", target: null };
    await returnToWindow();
    assert.equal(link().getAttribute("href"), "https://www.example.test/posts/walk-2026", "https でない URL はリンクにしない");
    assert.equal(document.body.textContent.includes("private upstream detail"), false);
  } finally { await app.cleanup(); }

  reads.length = 0;
  const draft = await setup({ adapter: fixture.adapter, initialCollectionId: "posts", initialItemId: "p2" });
  try {
    assert.equal(link(), null);
    assert.equal(reads.length, 0, "公開していない項目では読まない");
  } finally { await draft.cleanup(); }

  // 一度も公開していない項目を英語の画面から公開すると、日本語も公開される。日本語の画面に戻ったとき、状態と URL がそろう。
  urls = { source: null, target: null };
  const first = await setup({ adapter: fixture.adapter, autosaveDelay: 60_000, initialCollectionId: "posts", initialItemId: "p2", itemLanguages });
  try {
    await type(field("slug").querySelector('input[type="text"]'), "unsaved-slug");
    await press("English", document.querySelector(".cw-language-tabs"));
    Object.assign(fixture.store.posts.get("p2"), { status: "published", publishedAt: "2026-10-26T01:00:00Z", path: "/posts/book-club" });
    urls = { source: "https://www.example.test/posts/book-club", target: "https://www.example.test/en/posts/book-club" };
    await act(async () => published()); await flush();
    assert.equal(link().getAttribute("href"), urls.target);
    await press("日本語", document.querySelector(".cw-language-tabs"));
    assert.equal(link().getAttribute("href"), urls.source);
    assert.match(document.querySelector(".cw-editor-status").textContent, /変更あり/u, "公開済みで、まだ公開していない直しがある");
    assert.equal(field("slug").querySelector('input[type="text"]').value, "unsaved-slug", "保存していない直しは残る");
  } finally { await first.cleanup(); }
});

test("English publication state is a small mark that refreshes itself, and retry stays independent from item values, autosave, version, and unmount", async () => {
  const plain = await setup({ adapter: createAdapter().adapter, initialCollectionId: "posts", initialItemId: "p1" });
  try { assert.equal(document.querySelector(".cw-english-mark"), null, "optional adapter が無いホストには出さない"); }
  finally { await plain.cleanup(); }

  const fixture = createAdapter(), englishCalls = [];
  let readState = { state: "retryable-failure", retryable: true, updatedAt: "2026-10-27T00:00:00Z" };
  let failRead = false, lateResolve, lateSignal;
  fixture.adapter.loadEnglishPublications = async (target, signal) => {
    englishCalls.push({ kind: "read", target, signal });
    if (lateResolve !== undefined) return new Promise((resolve) => { lateSignal = signal; lateResolve = resolve; });
    if (failRead) throw new Error("private upstream detail");
    return { status: "ready", englishPublications: [{ key: "post", label: "記事ページ", publication: readState }] };
  };
  fixture.adapter.retryEnglishPublications = async (target, signal) => {
    englishCalls.push({ kind: "retry", target, signal });
    return { status: "accepted", englishPublications: [{ key: "post", label: "記事ページ", publication: { state: "queued", retryable: false } }] };
  };
  const app = await setup({ adapter: fixture.adapter, autosaveDelay: 20, initialCollectionId: "posts", initialItemId: "p1", itemLanguages: {
    source: "日本語", target: "English", targetHref: () => "/translations/posts/p1",
    renderTarget: () => createElement("div", { "data-test-target": "true" }, "英語の編集"),
  } });
  const reads = () => englishCalls.filter(({ kind }) => kind === "read").length;
  const returnToWindow = async () => { await act(async () => dom.window.dispatchEvent(new dom.window.Event("focus"))); await flush(); };
  try {
    const mark = () => document.querySelector(".cw-language-tabs .cw-english-mark");
    await waitFor(() => mark(), "English mark");
    assert.match(mark().textContent, /失敗（再試行可能）/u, "英語版の状態は English のタブの横に小さく出す（#678）");
    assert.equal(document.body.textContent.includes("翻訳画面で訳を用意してください"), false, "説明の文を画面の上に大きく出さない");
    assert.equal(button("状態を更新"), undefined, "状態は自動で読み直すので、更新ボタンを置かない（#678）");
    assert.equal(document.body.textContent.includes("cms:posts"), false, "raw page ID は表示しない");
    assert.deepEqual(englishCalls[0].target, { collectionId: "posts", itemId: "p1" });
    await press("English", document.querySelector(".cw-language-tabs"));
    assert.ok(document.querySelector('[data-test-target="true"]'));
    assert.match(mark().textContent, /失敗（再試行可能）/u, "English タブでも状態が見える");
    await press("日本語", document.querySelector(".cw-language-tabs"));

    const title = document.querySelector('[data-field="title"] textarea');
    const versionBefore = fixture.store.posts.get("p1").version;
    const readsBeforeSave = reads();
    await type(title, "英語の再試行中も残る日本語の変更");
    await waitFor(() => fixture.named("saveDraft").length === 1, "Japanese autosave"); await flush();
    assert.equal(fixture.named("saveDraft")[0].input.version, versionBefore);
    await waitFor(() => reads() > readsBeforeSave, "English state reloaded after the save changed the version"); await flush();
    await press("その他の操作");
    await press("英語公開を再試行");
    readState = { state: "queued", retryable: false }; // サーバーも再試行を受け付けた後の状態を返す
    assert.equal(title.value, "英語の再試行中も残る日本語の変更");
    assert.equal(mark(), null, "受け付けた後（処理待ち）は手当てが要らないので印を出さない（#910）");
    assert.match(document.body.textContent, /再試行を受け付けました/u);
    assert.equal(fixture.named("loadItem").length, 1, "英語操作は項目を読み直さない");
    assert.equal(fixture.named("saveDraft").length, 1, "英語操作は日本語を保存し直さない");

    readState = { state: "retryable-failure", retryable: true };
    await returnToWindow();
    assert.match(mark().textContent, /失敗（再試行可能）/u, "画面に戻ったときに読み直す");
    failRead = true;
    await returnToWindow();
    assert.match(mark().textContent, /失敗（再試行可能）/u, "読めなかったときは前の状態のまま");
    assert.equal(title.value, "英語の再試行中も残る日本語の変更");
    assert.equal(document.body.textContent.includes("private upstream detail"), false);

    failRead = false;
    readState = { state: "published", retryable: false };
    await returnToWindow();
    assert.equal(mark(), null, "公開済みになったら印を消す");

    // 項目を閉じた後の遅い応答は abort し、一覧へ反映しない。
    lateResolve = null;
    await returnToWindow();
    assert.ok(lateSignal && !lateSignal.aborted);
    await press("一覧へ");
    assert.equal(lateSignal.aborted, true);
    await act(async () => lateResolve({ status: "ready", englishPublications: [{ key: "post", label: "内部ID", publication: { state: "retryable-failure", retryable: true } }] }));
    await flush();
    assert.equal(document.body.textContent.includes("内部ID"), false);
  } finally { await app.cleanup(); }
});

test("leaving the editor saves first, restores row focus, and beforeunload guards unsaved edits", async () => {
  const fixture = createAdapter();
  const app = await setup({ adapter: fixture.adapter, autosaveDelay: 10_000 });
  try {
    await openRow("秋の読書会のお知らせ");
    await type(document.querySelector('[data-field="title"] textarea'), "秋の読書会（改）");
    const leave = new dom.window.Event("beforeunload", { cancelable: true });
    dom.window.dispatchEvent(leave);
    assert.equal(leave.defaultPrevented, true);
    await press("一覧へ");
    await flush();
    assert.equal(fixture.named("saveDraft").length, 1, "the waiting draft is saved before going back");
    assert.deepEqual(app.navigations.at(-1), { collectionId: "posts", itemId: null });
    assert.equal(document.activeElement.dataset.itemId, "p2");
    const after = new dom.window.Event("beforeunload", { cancelable: true });
    dom.window.dispatchEvent(after);
    assert.equal(after.defaultPrevented, false);

    await press("新しく書く");
    const created = fixture.named("createItem");
    assert.equal(created.length, 1);
    assert.equal(document.activeElement, document.querySelector('[data-field="title"] textarea'), "a new draft focuses its title");
    assert.equal(app.navigations.at(-1).itemId.startsWith("new"), true);
  } finally { await app.cleanup(); }
});
