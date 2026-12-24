import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: "https://editor.example.test" });
for (const key of ["window", "document", "HTMLElement", "HTMLInputElement", "Element", "Event", "MouseEvent"]) globalThis[key] = dom.window[key];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PageEditor } = await import("@niho/web/editor");
const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const frame = () => document.querySelector("iframe");
const right = () => document.querySelector('[aria-label="インスペクタ"]');
const button = (text, root = document) => [...root.querySelectorAll("button")].find((node) => node.textContent === text || node.getAttribute("aria-label") === text);
const field = (text, root = document) => [...root.querySelectorAll("label")].find((node) => node.querySelector("span")?.textContent === text);
const input = (text, root = document) => field(text, root)?.querySelector("input,textarea,select");
const tabs = () => [...right().querySelectorAll('.e-inspector-tabs [role="tab"]')].map((node) => node.textContent);
async function click(target) { assert.ok(target); await act(async () => target.click()); await flush(); }
async function editorTab(name) { const target = [...document.querySelectorAll('.e-inspector-tabs [role="tab"]')].find((node) => node.textContent === name); assert.ok(target, name); if (target.getAttribute("aria-selected") !== "true") await click(target); }
async function canvasEvent(selector, type, init = {}) {
  const view = frame().contentWindow, target = view.document.querySelector(selector); assert.ok(target, selector);
  await act(async () => target.dispatchEvent(new (type.startsWith("key") ? view.KeyboardEvent : view.MouseEvent)(type, { bubbles: true, cancelable: true, ...init }))); await flush();
  return view.document.querySelector(selector);
}
async function setup(options = {}) {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  const stored = structuredClone(options.document ?? fixture);
  const adapter = {
    listSites: async () => [{ id: "demo", name: "デモサイト", domains: ["https://example.test"] }],
    listPages: async () => [{ siteId: stored.siteId, pageId: stored.pageId, locale: stored.locale, title: stored.title }],
    readDocument: async () => ({ document: structuredClone(stored), version: "v1" }),
    saveDraft: async () => { throw new Error("not used"); }, prepareRelease: async () => { throw new Error("not used"); }, release: async () => { throw new Error("not used"); },
    ...options.adapter
  };
  await act(async () => root.render(createElement(PageEditor, { adapter }))); await flush();
  await act(async () => frame().dispatchEvent(new dom.window.Event("load")));
  return { cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}

test("PageEditor inserts and saves CMS bindings and includes edits that only change bindings", async () => {
  let saved;
  const app = await setup({ adapter: {
    readDocument: async () => ({ document: structuredClone(fixture), version: "v1", cmsBindings: null }),
    cmsBindings: {
      read: async () => ({ schema: { siteId: fixture.siteId, collections: [{ id: "posts", label: "記事", titleField: "title", slugField: null,
        fields: [{ fieldId: "title", label: "タイトル", type: "text" }] }] }, items: [] })
    },
    saveDraft: async (request) => {
      saved = request;
      return { status: "saved", version: request.expectedVersion === "v1" ? "v2" : "v3", revision: request.document.revision + 1 };
    }
  } });
  try {
    await click(button("接続"));
    const connection = document.querySelector('#e-connect-panel');
    assert.equal(document.querySelector('#e-connect-tab-collections').getAttribute("aria-selected"), "true");
    await click(button("記事", connection));
    assert.deepEqual(tabs(), ["ボックス", "変形", "設定", "データ"]);
    assert.equal(right().querySelector('#e-inspector-tab-box').getAttribute("aria-selected"), "true");
    await click(button("元に戻す", right()));
    assert.equal(frame().contentDocument.querySelector('article[data-nw-node^="cms-template-"]'), null);
    await click(button("やり直す", right()));
    const list = frame().contentDocument.querySelector('article[data-nw-node^="cms-template-"]');
    assert.ok(list);
    await canvasEvent(`[data-nw-node="${list.dataset.nwNode}"]`, "click");
    await editorTab("データ");
    await click(button("下書き保存", right()));
    assert.equal(saved.cmsBindings.lists[0].limit, 6);
    assert.ok(saved.document.body.some(({ id }) => id === saved.cmsBindings.lists[0].templateNodeId));
    const before = saved;
    await act(async () => {
      const count = input("表示件数", right());
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(count, "3");
      count.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await click(button("結び付けを適用", right()));
    assert.equal(button("下書き保存", right()).disabled, false);
    await click(button("下書き保存", right()));
    assert.equal(saved.expectedVersion, "v2");
    assert.equal(saved.cmsBindings.lists[0].limit, 3);
    assert.deepEqual(saved.document.body, before.document.body);
  } finally { await app.cleanup(); }
});
test("the existing CMS binding editor configures a public list search without hand-authored runtime attributes", async () => {
  let saved;
  const page = structuredClone(fixture);
  page.body = [
    { type: "element", id: "guide-search", tag: "input", attrs: { type: "search", name: "guide-search", "aria-label": "検索" }, children: [] },
    { type: "element", id: "guide-status", tag: "p", children: [{ type: "text", text: "件数" }] },
    { type: "element", id: "guide-empty", tag: "p", children: [{ type: "text", text: "該当する項目はありません" }] },
    { type: "element", id: "guide-card", tag: "article", children: [
      { type: "element", id: "guide-title", tag: "h2", children: [{ type: "text", text: "Title" }] }
    ] }
  ];
  const cmsBindings = { schemaVersion: 1, siteId: page.siteId, pageId: page.pageId, locale: page.locale, lists: [{ templateNodeId: "guide-card", collectionId: "posts", limit: 6,
    fields: [{ nodeId: "guide-title", fieldId: "title", target: "text" }] }] };
  const app = await setup({ document: page, adapter: {
    readDocument: async () => ({ document: structuredClone(page), version: "v1", cmsBindings }),
    cmsBindings: { read: async () => ({ schema: { siteId: page.siteId, collections: [{ id: "posts", label: "記事", titleField: "title", slugField: "slug", fields: [
      { fieldId: "title", label: "タイトル", type: "text" }, { fieldId: "summary", label: "要約", type: "longText" },
      { fieldId: "cover", label: "画像", type: "image" }, { fieldId: "slug", label: "アドレス", type: "slug" }
    ] }] }, items: [] }) },
    saveDraft: async (request) => { saved = request; return { status: "saved", version: "v2", revision: request.document.revision + 1 }; }
  } });
  try {
    await canvasEvent('[data-nw-node="guide-card"]', "click");
    await editorTab("データ");
    const toggle = [...right().querySelectorAll("label")].find((label) => label.textContent.includes("公開一覧を検索できるようにする"))?.querySelector("input");
    assert.equal(toggle?.disabled, false);
    await click(toggle);
    const count = [...right().querySelectorAll("label")].find((label) => label.textContent.includes("表示件数"))?.querySelector("input[type=number]");
    assert.equal(count?.max, "500", "search lists expose the same item limit as the parser and runtime");
    assert.equal(count?.value, "500");
    assert.equal(count?.disabled, true, "search always includes the complete released list");
    const more = [...right().querySelectorAll("label")].find((label) => label.textContent.includes("「もっとみる」を表示"))?.querySelector("input");
    await click(more);
    assert.deepEqual([count?.max, count?.value, count?.disabled], ["25", "6", false], "a show-more list takes the page size");
    assert.equal(toggle?.checked, true, "show-more keeps the search");
    await click(more);
    const searchFieldset = [...right().querySelectorAll("fieldset")].find((fieldset) => fieldset.querySelector("legend")?.textContent === "一覧の検索");
    assert.ok(searchFieldset);
    const summary = [...searchFieldset.querySelectorAll("label")].find((label) => label.textContent.includes("要約"))?.querySelector("input");
    await click(summary);
    await click(button("結び付けを適用", right()));
    await click(button("下書き保存", right()));
    assert.deepEqual(saved.cmsBindings.lists[0].search, {
      inputNodeId: "guide-search", statusNodeId: "guide-status", emptyNodeId: "guide-empty", fieldIds: ["title", "summary"]
    });
    assert.equal(saved.document.body.some((node) => Object.keys(node.attrs ?? {}).some((name) => name.startsWith("data-nw-cms-search"))), false,
      "runtime markers are generated at publication, not stored in the PageDocument");
  } finally { await app.cleanup(); }
});
test("the CMS detail settings choose which items get pages, format the search title, and keep empty lists out of search", async () => {
  let saved;
  const template = fixture.body[0].id;
  const detail = { collectionId: "tags", slugFieldId: "slug", basePath: "/posts/category", fields: [] };
  const app = await setup({ adapter: {
    readDocument: async () => ({ document: structuredClone(fixture), version: "v1",
      cmsBindings: { schemaVersion: 1, siteId: fixture.siteId, pageId: fixture.pageId, locale: fixture.locale,
        lists: [{ templateNodeId: template, collectionId: "posts", limit: 6, filter: { fieldId: "tags", includes: { current: true } }, fields: [] }], detail } }),
    cmsBindings: {
      read: async () => ({ schema: { siteId: fixture.siteId, collections: [
        { id: "posts", label: "記事", titleField: "title", slugField: "slug", fields: [{ fieldId: "title", label: "タイトル", type: "text" }, { fieldId: "slug", label: "アドレス", type: "slug" },
          { fieldId: "tags", label: "タグ", type: "reference", multiple: true, collectionId: "tags" }] },
        { id: "tags", label: "タグ", titleField: "title", slugField: "slug", fields: [{ fieldId: "title", label: "名前", type: "text" }, { fieldId: "slug", label: "アドレス", type: "slug" },
          { fieldId: "usage", label: "用途", type: "select", multiple: true, options: [{ id: "post-category", label: "記事のカテゴリ" }] },
          { fieldId: "featuredPost", label: "代表記事", type: "reference", multiple: false, collectionId: "posts" },
          { fieldId: "relatedPosts", label: "関連する記事", type: "reference", multiple: true, collectionId: "posts" }] }] }, items: [] })
    },
    saveDraft: async (request) => { saved = request; return { status: "saved", version: "v2", revision: request.document.revision + 1 }; }
  } });
  const choose = async (caption, value) => {
    const target = input(caption, right()); assert.ok(target, caption);
    await act(async () => {
      Object.getOwnPropertyDescriptor(target.tagName === "SELECT" ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype, "value").set.call(target, value);
      target.dispatchEvent(new dom.window.Event(target.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    });
    await flush();
  };
  try {
    await click([...right().querySelectorAll("summary")].find((entry) => entry.textContent === "CMS 詳細ページ"));
    const detailFilter = [...right().querySelectorAll("label")].find((node) => node.textContent.includes("ページを出す項目の絞り込み")).querySelector("select");
    assert.ok([...detailFilter.options].some(({ value }) => value === "usage"), "a supported multi-select field is available");
    assert.equal([...detailFilter.options].some(({ value }) => value === "featuredPost" || value === "relatedPosts"), false,
      "single and multiple reference fields are not offered as detail filters");
    await choose("ページを出す項目の絞り込み", "usage");
    await choose("値", "post-category");
    await choose("検索結果の題に使う欄", "title");
    await choose("題の書式（{value} に欄の値）", "{value}の記事｜デモサイト");
    await choose("検索結果の説明に使う欄", "title");
    await choose("説明の書式（{value} に欄の値）", "{value}に関する記事の一覧です。");
    assert.equal(input("0件ならページを検索に出さない", right()), undefined);
    await click(button("結び付けを適用", right()));
    await canvasEvent(`[data-nw-node="${template}"]`, "click");
    await editorTab("データ");
    await click(input("0件ならページを検索に出さない", right()));
    await click(button("結び付けを適用", right()));
    await click(button("下書き保存", right()));
    assert.deepEqual(saved.cmsBindings.detail, { ...detail, filter: { fieldId: "usage", includes: "post-category" },
      seo: { title: ["title"], titleFormat: "{value}の記事｜デモサイト", description: ["title"], descriptionFormat: "{value}に関する記事の一覧です。" } });
    assert.equal(saved.cmsBindings.lists[0].noindexWhenEmpty, true);
  } finally { await app.cleanup(); }
});
/** サイト共通のカラーとテキストスタイルを持つホストと、このページだけの定義を 1 つずつ持つ文書。 */
function siteStyled() {
  const settings = { title: "デモサイト", locale: "ja", tokens: { brand: { type: "color", value: "#336655", label: "ブランド" } }, textStyles: { heading: { label: "見出し", base: { fontSize: 28, fontWeight: 700 } } } };
  const page = structuredClone(fixture);
  page.tokens = { ...page.tokens, accent: { type: "color", value: "#f2b705", label: "アクセント" } };
  page.textStyles = { note: { label: "注記", base: { fontSize: 12 } } };
  return { page, adapter: { readSiteSettings: async () => ({ settings: structuredClone(settings), version: "s1" }), saveSiteSettings: async () => { throw new Error("not used"); } } };
}

test("canvas text is committed by ⌘Enter, Esc or leaving the element, with a visible hint and no finish-only button", async () => {
  const app = await setup();
  try {
    let heading = await canvasEvent("h1", "dblclick");
    assert.equal(heading.contentEditable, "true");
    const toolbar = frame().contentDocument.querySelector(".nw-text-toolbar");
    assert.ok(toolbar); assert.equal([...toolbar.querySelectorAll("button")].map((node) => node.textContent).includes("完了"), false, "no finish button");
    assert.match(toolbar.getAttribute("title"), /⌘Enter/);
    assert.equal(toolbar.querySelector(".nw-text-hint")?.textContent, "Esc で確定・⌘Z で取り消し", "the hint is visible, not only a tooltip");
    heading.firstChild.textContent = "直接編集した見出し";
    heading = await canvasEvent("h1", "keydown", { key: "Enter", metaKey: true });
    // jsdom は contentEditable を反映属性として実装しないため、属性とツールバーの有無で判定する。
    const editing = () => heading.getAttribute("contenteditable") === "true" || !!frame().contentDocument.querySelector(".nw-text-toolbar");
    assert.equal(editing(), false, "⌘Enter commits and leaves editing");
    assert.equal(tabs()[0], "テキスト"); await editorTab("テキスト");
    assert.equal(input("テキスト", right()).value, "直接編集した見出し");
    heading = await canvasEvent("h1", "dblclick"); assert.equal(editing(), true); heading.firstChild.textContent = "Esc で確定した見出し";
    heading = await canvasEvent("h1", "keydown", { key: "Escape" });
    assert.equal(editing(), false); assert.equal(heading.textContent, "Esc で確定した見出し", "Esc keeps the typed text (#678)");
    assert.equal(input("テキスト", right()).value, "Esc で確定した見出し");
    await click(button("元に戻す"));
    assert.equal(frame().contentDocument.querySelector("h1").textContent, "直接編集した見出し", "undo cancels the committed edit");
    heading = await canvasEvent("h1", "dblclick"); heading.firstChild.textContent = "枠の外で確定";
    await act(async () => heading.dispatchEvent(new (frame().contentWindow.FocusEvent)("focusout", { bubbles: true }))); await flush();
    assert.equal(input("テキスト", right()).value, "枠の外で確定", "leaving the element commits like STUDIO");
  } finally { await app.cleanup(); }
});

test("a canvas text edit committed by Esc is recorded once and undo leaves the canvas matching the draft", async () => {
  const app = await setup();
  try {
    const original = fixture.body[0].children[0].children[0].text;
    let heading = await canvasEvent("h1", "dblclick"); heading.firstChild.textContent = "Esc で確定する変更";
    // ブラウザは contenteditable を外すと blur を送る。確定の途中のその blur で、同じ編集を二度確定しないことも確かめる。
    const removeAttribute = heading.removeAttribute.bind(heading);
    heading.removeAttribute = (name) => { removeAttribute(name); if (name === "contenteditable") heading.dispatchEvent(new (frame().contentWindow.FocusEvent)("focusout", { bubbles: true })); };
    heading = await canvasEvent("h1", "keydown", { key: "Escape" });
    assert.equal(heading.textContent, "Esc で確定する変更");
    assert.equal(input("テキスト", right()).value, "Esc で確定する変更");
    await click(button("元に戻す"));
    assert.equal(frame().contentDocument.querySelector("h1").textContent, original, "one undo reaches the original text");
    assert.equal(input("テキスト", right()).value, original);
  } finally { await app.cleanup(); }
});


function twoSections() {
  const page = structuredClone(fixture);
  page.body = ["a", "b"].map((id) => ({ type: "element", id, tag: "section", children: [{ type: "element", id: `${id}-p`, tag: "p", children: [{ type: "text", text: id }] }] }));
  return page;
}
const topLevelIds = () => [...frame().contentDocument.querySelectorAll("[data-nw-node]")].filter((node) => !node.parentElement.closest("[data-nw-node]")).map((node) => node.dataset.nwNode);
async function addText() {
  await click(button("追加"));
  const target = document.querySelector('.e-preset-preview[data-preset="text"]')?.closest("button"); assert.ok(target);
  await click(target);
}

test("adding an element puts it right after the selected element, and an explicit destination keeps its meaning", async () => {
  const app = await setup({ document: twoSections() });
  try {
    await canvasEvent('[data-nw-node="a"]', "click");
    await addText();
    const ids = topLevelIds();
    assert.equal(ids.length, 3); assert.equal(ids[0], "a"); assert.equal(ids[2], "b"); assert.notEqual(ids[1], "a");
    // 何も選ばない追加は従来どおり末尾。
    await click(button("追加"));
    const destination = document.querySelector('select[aria-label="追加・移動先"]');
    await act(async () => { Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value").set.call(destination, "b"); destination.dispatchEvent(new dom.window.Event("change", { bubbles: true })); }); await flush();
    await canvasEvent('[data-nw-node="a"]', "click");
    await addText();
    assert.equal(frame().contentDocument.querySelector('[data-nw-node="b"]').children.length, 2, "an explicit destination wins over the selection");
    assert.equal(topLevelIds().length, 3);
  } finally { await app.cleanup(); }
});

test("adding with nothing selected appends to the end of the page", async () => {
  const app = await setup({ document: twoSections() });
  try {
    await addText();
    const ids = topLevelIds();
    assert.equal(ids.length, 3); assert.deepEqual(ids.slice(0, 2), ["a", "b"]);
  } finally { await app.cleanup(); }
});

test("the text tab lists text styles and shared colors under the place they are defined", async () => {
  const host = siteStyled(), app = await setup({ document: host.page, adapter: host.adapter });
  try {
    await canvasEvent("h1", "click"); await editorTab("テキスト");
    const select = input("テキストスタイル", right());
    const groups = Object.fromEntries([...select.querySelectorAll("optgroup")].map((group) => [group.label, [...group.querySelectorAll("option")].map((option) => option.textContent)]));
    assert.deepEqual(groups, { "サイト共通": ["見出し"], "このページ": ["注記"] });
    await click(button("文字色の候補を開く", right()));
    const pop = right().querySelector(".e-pop"), colors = Object.fromEntries([...pop.querySelectorAll(".e-pop-group")].map((group) => [group.getAttribute("aria-label"), [...group.querySelectorAll(".e-token")].map((node) => node.textContent)]));
    assert.deepEqual(colors, { "このページ": ["ink"] }, "page colors keep their own name when they have no label, and only colors this page uses come first");
    assert.deepEqual([...pop.querySelectorAll(".e-pop-more .e-token")].map((node) => node.textContent), ["ブランド", "アクセント"], "colors this page does not use are folded, site colors first");
  } finally { await app.cleanup(); }
});

test("without site-wide styles the candidates stay in one list", async () => {
  const page = structuredClone(fixture); page.textStyles = { note: { label: "注記", base: { fontSize: 12 } } };
  const app = await setup({ document: page });
  try {
    await canvasEvent("h1", "click"); await editorTab("テキスト");
    const select = input("テキストスタイル", right());
    assert.equal(select.querySelector("optgroup"), null); assert.ok([...select.options].some((option) => option.textContent === "注記"));
    await click(button("文字色の候補を開く", right()));
    assert.deepEqual([...right().querySelectorAll(".e-pop-group")].map((group) => group.getAttribute("aria-label")), ["共通カラー"]);
  } finally { await app.cleanup(); }
});

test("the four tabs reach the existing settings and the transform tab orders transform, animation and appearance like STUDIO", async () => {
  const app = await setup();
  try {
    await canvasEvent("h1", "click");
    assert.deepEqual(tabs(), ["テキスト", "ボックス", "変形", "設定"]);
    await editorTab("変形");
    assert.deepEqual([...right().querySelectorAll(".e-inspector-content h4")].map((node) => node.textContent), ["トランスフォーム", "移動", "拡大・縮小", "傾き", "アニメーション", "登場"]);
    for (const name of ["イージング", "時間", "遅延"]) { const control = input(name, right()); assert.ok(control, name); assert.equal(control.disabled, true, `${name} waits for a hover, focus or active style`); }
    assert.ok(!right().textContent.includes("ホバー・フォーカス・押している間の見た目を作ると使えます。")); assert.equal([...right().querySelectorAll("h4")].find((node) => node.textContent === "アニメーション").title, "ホバー・フォーカス・押している間の見た目を作ると使えます。");
    assert.ok(input("回転", right())); assert.ok(right().querySelector('[aria-label="変形の原点"]'));
    await editorTab("設定"); assert.ok(input("文字の種類", right())); assert.ok(right().querySelector(".e-widths"), "visible widths live in settings");
    await editorTab("ボックス"); assert.ok(input("幅", right())); assert.ok(input("配置方式", right())); assert.equal(input("テキスト", right()), undefined);
    await editorTab("テキスト"); assert.ok(input("文字サイズ", right())); assert.ok(input("テキストスタイル", right()));
  } finally { await app.cleanup(); }
});

test("the transition controls accept conditional styles and keep a custom easing selectable", async () => {
  const source = structuredClone(fixture), heading = source.body[0].children.find((node) => node.id === "heading");
  heading.style = { base: { transitionDuration: 300, transitionTimingFunction: "cubic-bezier(.2,.8,.4,1)" },
    when: [{ node: "link", state: "hover", declarations: { color: "#123456" } }] };
  const app = await setup({ document: source });
  try {
    await canvasEvent("h1", "click"); await editorTab("変形");
    assert.equal(input("時間", right()).disabled, false);
    const easing = input("イージング", right());
    assert.equal(easing.disabled, false);
    assert.ok([...easing.options].some((option) => option.value === "cubic-bezier(.2,.8,.4,1)"));
  } finally { await app.cleanup(); }
});

test("an SVG opens the box tabs instead of an empty image tab", async () => {
  const source = structuredClone(fixture);
  source.body[0].children.push({ type: "element", id: "mark", tag: "svg", attrs: { viewBox: "0 0 10 10", width: "40", height: "40" }, children: [
    { type: "element", id: "mark-path", tag: "path", attrs: { d: "M1 5 L4 8 L9 1", stroke: "currentColor", fill: "none" }, children: [] }
  ] });
  const app = await setup({ document: source });
  try {
    await canvasEvent('[data-nw-node="mark"]', "click");
    assert.deepEqual(tabs(), ["ボックス", "変形", "設定"]);
    assert.equal(right().querySelector('#e-inspector-tab-box').getAttribute("aria-selected"), "true");
    assert.ok(input("幅", right()), "the box tab has the size fields");
  } finally { await app.cleanup(); }
});

test("canvas clicks select a group, and direct clicks and layer rows select the nested element", async () => {
  const page = structuredClone(fixture);
  const children = page.body[0].children;
  page.body[0].children = [{ type: "element", tag: "div", id: "group", children }];
  const app = await setup({ document: page });
  const selected = (id) => document.querySelector(`[data-node-id="${id}"] [role=treeitem][aria-selected=true]`);
  try {
    await click(button("レイヤー"));
    await canvasEvent("h1", "click");
    assert.ok(selected("group"));
    await canvasEvent("h1", "keydown", { key: "Enter" });
    assert.ok(selected("heading"));
    await canvasEvent("h1", "keydown", { key: "Escape" });
    assert.ok(selected("group"));
    await click(document.querySelector('[data-node-id="heading"] [role=treeitem]'));
    assert.ok(selected("heading"));
    await canvasEvent("h1", "keydown", { key: "Escape" });
    await canvasEvent("h1", "click", { metaKey: true });
    assert.ok(selected("heading"));
  } finally { await app.cleanup(); }
});

/** 特商法の表と同じ形: 表 > 行 > 項目名と、文字全体がリンクの値。 */
function contactTable() {
  const page = structuredClone(fixture), text = (value) => [{ type: "text", text: value }];
  const row = (id, value) => ({ type: "element", tag: "div", id: `${id}-row`, children: [{ type: "element", tag: "p", id: `${id}-label`, children: text(id) }, value] });
  page.body = [{ type: "element", tag: "section", id: "root", children: [{ type: "element", tag: "div", id: "table", children: [
    row("mail", { type: "element", tag: "a", id: "mail-link", attrs: { href: "mailto:old@example.test" }, children: text("info@example.test") }),
    row("phone", { type: "element", tag: "p", id: "phone-value", children: text("000") })
  ] }] }];
  return page;
}
const node = (id) => `[data-nw-node="${id}"]`;
const selectedLayer = () => document.querySelector("[role=treeitem][aria-selected=true]")?.closest("[data-node-id]")?.dataset.nodeId;
const hovered = () => [...frame().contentDocument.querySelectorAll("[data-nw-hover]")].map((element) => element.dataset.nwNode);

test("clicking the same place again selects one level deeper, and the hover outline shows the next target", async () => {
  const app = await setup({ document: contactTable() });
  try {
    await click(button("レイヤー"));
    await canvasEvent(node("mail-link"), "mousemove");
    assert.deepEqual(hovered(), ["mail-row"]);
    await canvasEvent(node("mail-link"), "click");
    assert.equal(selectedLayer(), "mail-row");
    assert.deepEqual(hovered(), ["mail-link"], "the next target is shown without moving the pointer");
    await canvasEvent(node("mail-link"), "click");
    assert.equal(selectedLayer(), "mail-link");
    await canvasEvent(node("mail-link"), "click");
    assert.equal(selectedLayer(), "mail-link", "the deepest element stays selected");
    await canvasEvent(node("phone-value"), "click");
    assert.equal(selectedLayer(), "phone-row", "another box starts from its group again");
    for (const expected of ["table", "root"]) {
      await canvasEvent(node("phone-value"), "keydown", { key: "Escape" });
      assert.equal(selectedLayer(), expected);
    }
    for (const expected of ["phone-row", "phone-value"]) {
      await canvasEvent(node("phone-value"), "click");
      assert.equal(selectedLayer(), expected);
    }
    await canvasEvent(node("mail-link"), "mousemove", { metaKey: true });
    assert.deepEqual(hovered(), ["mail-link"], "⌘ points at the element that ⌘-click selects");
    await canvasEvent(node("mail-link"), "mouseout");
    assert.deepEqual(hovered(), [], "leaving the canvas clears the outline");
  } finally { await app.cleanup(); }
});

test("Shift-clicking inside the selected box toggles the box instead of selecting it together with its child", async () => {
  const app = await setup({ document: contactTable() });
  try {
    await click(button("レイヤー"));
    await canvasEvent(node("mail-link"), "click");
    await canvasEvent(node("phone-value"), "click", { shiftKey: true });
    const ids = () => [...document.querySelectorAll("[role=treeitem][aria-selected=true]")].map((item) => item.closest("[data-node-id]").dataset.nodeId).sort();
    assert.deepEqual(ids(), ["mail-row", "phone-row"]);
    await canvasEvent(node("phone-value"), "click", { shiftKey: true });
    assert.deepEqual(ids(), ["mail-row"]);
  } finally { await app.cleanup(); }
});

test("double-clicking a text link edits its text in place, keeps its destination, and the text tab edits the destination", async () => {
  const app = await setup({ document: contactTable() });
  try {
    let link = await canvasEvent(node("mail-link"), "dblclick");
    assert.equal(link.contentEditable, "true");
    link.firstChild.textContent = "help@example.test";
    link = await canvasEvent(node("mail-link"), "keydown", { key: "Escape" });
    assert.equal(link.textContent, "help@example.test");
    assert.equal(link.getAttribute("href"), "mailto:old@example.test");
    assert.equal(right().querySelector('.e-inspector-tabs [aria-selected="true"]').textContent, "テキスト");
    assert.equal(input("テキスト", right()).value, "help@example.test");
    const destination = input("リンク先 URL", right());
    assert.equal(destination.value, "mailto:old@example.test");
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(destination, "mailto:help@example.test");
      destination.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await act(async () => destination.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }))); await flush();
    assert.equal(frame().contentDocument.querySelector(node("mail-link")).getAttribute("href"), "mailto:help@example.test");
    await editorTab("設定");
    assert.equal(input("リンク先 URL", right()).value, "mailto:help@example.test");
  } finally { await app.cleanup(); }
});

test("a link that contains an image or an icon is not edited as one text", async () => {
  const page = contactTable(), link = page.body[0].children[0].children[0].children[1];
  link.children.push({ type: "element", tag: "span", id: "mail-icon", icon: "arrow-right", attrs: { role: "img", "aria-label": "矢印" }, children: [] });
  const app = await setup({ document: page });
  try {
    const element = await canvasEvent(node("mail-link"), "dblclick");
    assert.notEqual(element.getAttribute("contenteditable"), "true");
    assert.equal(frame().contentDocument.querySelector(".nw-text-toolbar"), null);
  } finally { await app.cleanup(); }
});

test("a name is editable and saved only after discovery enables the setting", async () => {
  const legacy = await setup({ adapter: { discoverPageNodeNames: async () => false } });
  try {
    await canvasEvent("h1", "click");
    await editorTab("設定");
    assert.equal(input("要素の名前", right()), undefined);
  } finally { await legacy.cleanup(); }

  const writes = [];
  const enabled = await setup({ adapter: {
    discoverPageNodeNames: async () => true,
    saveDraft: async ({ document }) => {
      writes.push(document);
      return { status: "saved", version: `v${writes.length + 1}`, revision: document.revision + 1 };
    }
  } });
  async function changeName(value) {
    const target = input("要素の名前", right());
    assert.ok(target);
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(target, value);
      target.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await act(async () => target.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true })));
    await flush();
  }
  try {
    await canvasEvent("h1", "click");
    await editorTab("設定");
    await changeName("ヒーロー見出し");
    await click(button("レイヤー"));
    assert.match(document.querySelector('[data-node-id="heading"]').textContent, /ヒーロー見出し/);
    await click(button("下書き保存"));
    assert.equal(writes[0].body[0].children[0].name, "ヒーロー見出し");
    await changeName("新しい名前");
    await changeName("");
    await click(button("元に戻す"));
    assert.equal(input("要素の名前", right()).value, "新しい名前");
    await click(button("元に戻す"));
    assert.equal(input("要素の名前", right()).value, "ヒーロー見出し");
    await click(button("元に戻す"));
    assert.equal(input("要素の名前", right()).value, "");
    await click(button("下書き保存"));
    assert.equal(Object.hasOwn(writes[1].body[0].children[0], "name"), false);
  } finally { await enabled.cleanup(); }
});

test("the publish button shows which page and language it publishes before it is pressed (#678)", async () => {
  const page = structuredClone(fixture);
  const app = await setup({ document: page, adapter: {
    listPages: async () => [{ siteId: page.siteId, pageId: page.pageId, locale: page.locale, title: "会社案内", path: "/about" }]
  } });
  try {
    const target = right().querySelector(".e-publish-target");
    const language = new Intl.DisplayNames(["ja"], { type: "language" }).of(page.locale);
    assert.match(language, /^日本語/u);
    assert.equal(target?.textContent, `公開の対象: 会社案内（${language}・/about）`);
    assert.equal(button("公開", right()).getAttribute("aria-describedby"), target.id, "the button's description names the target");
  } finally { await app.cleanup(); }
});

test("an element's existing aria-label is editable from the settings tab (#678)", async () => {
  const page = structuredClone(fixture);
  page.body = [{ type: "element", id: "booking", tag: "section", attrs: { "aria-label": "予約フォーム" },
    children: [{ type: "element", id: "booking-p", tag: "p", children: [{ type: "text", text: "Booking" }] }] }];
  const app = await setup({ document: page });
  try {
    await canvasEvent('[data-nw-node="booking"]', "click");
    await editorTab("設定");
    const label = input("アクセシブルな名前", right());
    assert.equal(label?.value, "予約フォーム");
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(label, "Booking form");
      label.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await act(async () => label.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true })));
    await flush();
    assert.equal(frame().contentDocument.querySelector('[data-nw-node="booking"]').getAttribute("aria-label"), "Booking form");
    await canvasEvent('[data-nw-node="booking-p"]', "click");
    await editorTab("設定");
    assert.equal(input("アクセシブルな名前", right()), undefined, "elements without an aria-label do not get an extra field");
  } finally { await app.cleanup(); }
});

test("CMS filters and sorting belong only to the selected list, including on pages with a form", async () => {
  let saved;
  const page = structuredClone(fixture);
  page.body.push({ type: "element", id: "booking", tag: "form", attrs: { name: "booking", "aria-label": "予約フォーム" }, children: [
    { type: "element", id: "booking-email", tag: "input", attrs: { type: "email", name: "email", "aria-label": "メールアドレス" }, children: [] }
  ] }, { type: "element", id: "post-cards", tag: "article", children: [] },
    { type: "element", id: "event-cards", tag: "article", children: [] });
  const fields = [{ fieldId: "title", label: "タイトル", type: "text" }];
  const schema = { siteId: page.siteId, collections: [
    { id: "posts", label: "記事", titleField: "title", slugField: null, fields },
    { id: "events", label: "イベント", titleField: "title", slugField: null, fields }
  ] };
  const cmsBindings = { schemaVersion: 1, siteId: page.siteId, pageId: page.pageId, locale: page.locale, lists: [
    { templateNodeId: "post-cards", collectionId: "posts", limit: 5, order: { fieldId: "title", direction: "asc" }, fields: [] },
    { templateNodeId: "event-cards", collectionId: "events", limit: 8, fields: [] }
  ] };
  const app = await setup({ document: page, adapter: {
    readDocument: async () => ({ document: structuredClone(page), version: "v1", cmsBindings }),
    cmsBindings: { read: async () => ({ schema, items: [] }) },
    saveDraft: async (request) => { saved = request; return { status: "saved", version: "v2", revision: request.document.revision + 1 }; }
  } });
  const choose = async (caption, value) => {
    const select = input(caption, right());
    assert.ok(select, caption);
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });
    await flush();
  };
  try {
    assert.equal(input("絞り込むフィールド", right()), undefined);
    await canvasEvent('[data-nw-node="post-cards"]', "click");
    await editorTab("データ");
    assert.equal(input("コレクション", right()).value, "posts");
    assert.equal(input("並び順", right()).value, "asc");
    await choose("並び順", "desc");
    await canvasEvent('[data-nw-node="booking"]', "click");
    assert.ok(tabs().includes("フォーム"));
    assert.ok(!tabs().includes("データ"));
    assert.doesNotMatch(right().textContent, /CMS と連携|絞り込むフィールド|並べ替えるフィールド/u);

    await canvasEvent('[data-nw-node="event-cards"]', "click");
    await editorTab("データ");
    assert.equal(input("コレクション", right()).value, "events");
    assert.equal(input("絞り込むフィールド", right()).value, "");
    assert.equal(input("並べ替えるフィールド", right()).value, "");
    await choose("並べ替えるフィールド", "title");
    await click(button("結び付けを適用", right()));
    await click(button("下書き保存", right()));
    assert.deepEqual(saved.cmsBindings.lists.map(({ order }) => order), [
      { fieldId: "title", direction: "asc" }, { fieldId: "title", direction: "desc" }
    ]);
    await canvasEvent('[data-nw-node="post-cards"]', "click");
    assert.equal(right().querySelector('#e-inspector-tab-data').getAttribute("aria-selected"), "true", "the data tab stays active across lists");
    assert.equal(input("並び順", right()).value, "desc", "the first list keeps its own unapplied changes");
    await editorTab("ボックス");
    assert.equal(input("絞り込むフィールド", right()), undefined);
  } finally { await app.cleanup(); }
});

test("the CMS binding editor builds reader filters and sorting from the insertion presets (#969)", async () => {
  const { listFilterInsertionPresets } = await import("../dist/builder.js");
  let saved, serial = 0;
  const preset = (name) => listFilterInsertionPresets.find(({ id }) => id === "list-filter-" + name).create({ id: () => "part-" + ++serial });
  const parts = { choice: preset("choice"), number: preset("number"), date: preset("date"), boolean: preset("boolean"), sort: preset("sort"), result: preset("result") };
  const page = structuredClone(fixture);
  page.body = [...Object.values(parts), { type: "element", id: "shop-card", tag: "article", children: [
    { type: "element", id: "shop-title", tag: "h2", children: [{ type: "text", text: "Title" }] }] }];
  const cmsBindings = { schemaVersion: 1, siteId: page.siteId, pageId: page.pageId, locale: page.locale, lists: [{ templateNodeId: "shop-card", collectionId: "shops", limit: 6,
    fields: [{ nodeId: "shop-title", fieldId: "title", target: "text" }] }] };
  const app = await setup({ document: page, adapter: {
    readDocument: async () => ({ document: structuredClone(page), version: "v1", cmsBindings }),
    cmsBindings: { read: async () => ({ schema: { siteId: page.siteId, collections: [{ id: "shops", label: "店舗", titleField: "title", slugField: null, fields: [
      { fieldId: "title", label: "名前", type: "text" },
      { fieldId: "kind", label: "種類", type: "select", multiple: true, options: [{ id: "cafe", label: "カフェ" }] },
      { fieldId: "fee", label: "料金", type: "number" }, { fieldId: "opened", label: "開店日", type: "datetime" },
      { fieldId: "parking", label: "駐車場", type: "boolean" }] }] }, items: [] }) },
    saveDraft: async (request) => { saved = request; return { status: "saved", version: "v2", revision: request.document.revision + 1 }; }
  } });
  const add = async (value) => {
    const target = input("絞り込みを足す", right()); assert.ok(target);
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value").set.call(target, value);
      target.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });
    await flush();
  };
  try {
    await canvasEvent('[data-nw-node="shop-card"]', "click");
    await editorTab("データ");
    await click([...right().querySelectorAll("label")].find((label) => label.textContent.includes("「もっとみる」を表示")).querySelector("input"));
    for (const field of ["kind", "fee", "opened", "parking"]) await add(field);
    await click(button("並べ替えを足す", right()));
    const sortField = input("並べ替えるフィールド", right());
    const pick = async (value) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value").set.call(sortField, value);
        sortField.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      });
      await flush();
    };
    // 名前を変えていない並び順は、選んだフィールドの名前になる。
    await pick("fee");
    assert.equal([...right().querySelectorAll("label")].filter((label) => label.textContent.includes("表示する名前")).at(-1).querySelector("input").value, "料金");
    await pick("title");
    await click(button("結び付けを適用", right()));
    await click(button("下書き保存", right()));
    const [list] = saved.cmsBindings.lists;
    const controls = (part) => part.children[1].children;
    const [status, empty, clear] = parts.result.children.map(({ id }) => id);
    assert.deepEqual([list.more, list.limit], [true, 6], "adding filters keeps the show-more page size");
    assert.deepEqual(list.refine, {
      statusNodeId: status, emptyNodeId: empty, clearNodeId: clear,
      filters: [
        { fieldId: "kind", templateNodeId: controls(parts.choice)[0].id },
        { fieldId: "fee", minNodeId: controls(parts.number)[0].id, maxNodeId: controls(parts.number)[2].id },
        { fieldId: "opened", minNodeId: controls(parts.date)[0].id, maxNodeId: controls(parts.date)[2].id, timeZone: "Asia/Tokyo" },
        { fieldId: "parking", inputNodeId: parts.boolean.children[0].id }
      ],
      sort: { templateNodeId: controls(parts.sort)[0].id, options: [{ label: "標準の順" }, { label: "名前", fieldId: "title", direction: "asc" }] }
    });
    // GUI で作った設定は、サーバーと CLI の検証をそのまま通る。
    const { parseCmsPageBindings } = await import("../dist/cms-page-bindings.js");
    assert.doesNotThrow(() => parseCmsPageBindings(saved.cmsBindings, saved.document));
  } finally { await app.cleanup(); }
});

test("the preview runs the reader filters, sorting and clear button of a CMS list (#969)", async () => {
  const { parseCmsItemRevision, parseCmsSchema, resolveCmsPageBindings } = await import("@niho/web/cms-v2");
  const { listFilterInsertionPresets } = await import("../dist/builder.js");
  let serial = 0;
  const preset = (name) => listFilterInsertionPresets.find(({ id }) => id === "list-filter-" + name).create({ id: () => "part-" + ++serial });
  const parts = { choice: preset("choice"), sort: preset("sort"), result: preset("result") };
  const controls = (part) => part.children[1].children;
  const [statusNodeId, emptyNodeId, clearNodeId] = parts.result.children.map(({ id }) => id);
  const schema = parseCmsSchema({ contractVersion: 2, siteId: fixture.siteId, schemaRevision: "s1", retiredFields: [], collections: [{ id: "shops", label: "店舗", addLabel: "追加",
    icon: "document", ordering: "manual", pathPrefix: null, titleField: "title", slugField: null, imageField: null, subtitleField: null,
    capabilities: { create: true, duplicate: true, remove: true, unpublish: true, schedule: true }, fields: [
      { fieldId: "title", key: "title", label: "名前", type: "text", required: true, placement: "main" },
      { fieldId: "kind", key: "kind", label: "種類", type: "select", multiple: true, options: [{ id: "cafe", label: "カフェ" }, { id: "bar", label: "バー" }], placement: "side" },
      { fieldId: "fee", key: "fee", label: "料金", type: "number", placement: "side" }] }] });
  const items = [["a", "高い喫茶", "cafe", 900], ["b", "安い喫茶", "cafe", 300], ["c", "酒場", "bar", 600]].map(([itemId, title, kind, fee]) => parseCmsItemRevision({
    collectionId: "shops", itemId, locale: fixture.locale, siteId: fixture.siteId, schemaRevision: "s1", revision: "r-" + itemId, values: { title, kind: [kind], fee } }, schema));
  const page = structuredClone(fixture);
  page.body = [...Object.values(parts), { type: "element", id: "shop-list", tag: "div", children: [{ type: "element", id: "shop-card", tag: "article", children: [
    { type: "element", id: "shop-title", tag: "h2", children: [{ type: "text", text: "Title" }] },
    { type: "element", id: "shop-link", tag: "a", attrs: { href: "/shops" }, children: [{ type: "text", text: "詳しく" }] }] }] }];
  const cmsBindings = { schemaVersion: 1, siteId: page.siteId, pageId: page.pageId, locale: page.locale, lists: [{ templateNodeId: "shop-card", collectionId: "shops", limit: 100,
    refine: { statusNodeId, emptyNodeId, clearNodeId, filters: [{ fieldId: "kind", templateNodeId: controls(parts.choice)[0].id }],
      sort: { templateNodeId: controls(parts.sort)[0].id, options: [{ label: "標準の順" }, { label: "安い順", fieldId: "fee", direction: "asc" }] } },
    fields: [{ nodeId: "shop-title", fieldId: "title", target: "text" }] }] };
  const app = await setup({ document: page, adapter: {
    readDocument: async () => ({ document: structuredClone(page), version: "v1", cmsBindings }),
    cmsBindings: { read: async () => ({ schema, items }),
      readListCanvas: async () => (document, value) => ({ document: resolveCmsPageBindings(document, value, { schema, items }), sourceIds: new Map() }) }
  } });
  const inFrame = (selector) => [...frame().contentDocument.querySelectorAll(selector)];
  const titles = () => inFrame("article").filter((card) => !card.hidden).map((card) => card.querySelector("h2").textContent);
  const choice = (text) => inFrame("label").find((label) => label.textContent.trim() === text);
  const choose = async (target) => { assert.ok(target); await act(async () => target.click()); await flush(); };
  try {
    assert.deepEqual(titles(), ["高い喫茶", "安い喫茶", "酒場"]);
    await click(button("プレビュー"));
    await choose(choice("カフェ"));
    assert.equal(choice("カフェ").control.checked, true);
    assert.deepEqual(titles(), ["高い喫茶", "安い喫茶"], "a choice filters the list in the preview");
    await choose(choice("安い順"));
    assert.equal(choice("安い順").control.checked, true, "the chosen order stays chosen");
    assert.deepEqual(titles(), ["安い喫茶", "高い喫茶"]);
    await choose(inFrame("[data-nw-cms-filter-clear]")[0]);
    assert.equal(choice("カフェ").control.checked, false);
    assert.deepEqual(titles().toSorted(), ["安い喫茶", "酒場", "高い喫茶"].toSorted());
    // ほかのリンクは、これまでどおりプレビューでは移動しない。
    const link = inFrame("article a")[0], leave = new (frame().contentWindow.MouseEvent)("click", { bubbles: true, cancelable: true });
    await act(async () => { link.dispatchEvent(leave); });
    assert.equal(leave.defaultPrevented, true);
  } finally { await app.cleanup(); }
});
