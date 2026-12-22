import assert from "node:assert/strict";
import { publicNodeSelector } from "./public-selector.mjs";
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
const { renderPageToHtml } = await import("@niho/web/server");
const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const right = () => document.querySelector('[aria-label="インスペクタ"]');
const group = (name, root = right()) => root.querySelector(`[role="group"][aria-label="${name}"]`);
const button = (text, root = document) => [...root.querySelectorAll("button")].find((node) => node.textContent === text || node.getAttribute("aria-label") === text || node.title === text) ?? (() => { const id = / · ([^ ]+)$/.exec(text)?.[1]; return id ? root.querySelector(`[data-node-id="${id}"] button.e-layer`) : undefined; })();
const field = (text, root = document) => [...root.querySelectorAll("label")].find((node) => node.querySelector("span")?.textContent === text);
const input = (text, root = document) => field(text, root)?.querySelector("input,textarea,select");
const check = (text, root = right()) => [...root.querySelectorAll("label.e-check")].find((node) => node.textContent === text)?.querySelector("input");
const frame = () => document.querySelector("iframe");
const pageCss = () => frame().contentDocument.querySelector("style[data-nw-style]").textContent;
const canvasNodeValue = (id, name) => frame().contentDocument.querySelector(`[data-nw-node="${id}"]`)?.style.getPropertyValue(name) ?? "";
const canvasExtra = () => [...frame().contentDocument.querySelectorAll("style")].at(-1).textContent;
const publishedCss = (document) => renderPageToHtml(document).match(/<style data-nw-style="[^"]+">([^]*?)<\/style>/)[1];
async function click(target) { assert.ok(target); await act(async () => target.click()); await flush(); }
async function clickLayer(label, scope = document) { const target = await findLayer(() => button(label, scope), click, scope); assert.ok(target, label); await click(target); }
async function toggle(target) { assert.ok(target); await act(async () => target.click()); await flush(); }
async function editorTab(name) { const target = [...document.querySelectorAll('.e-inspector-tabs [role="tab"]')].find((node) => node.textContent === name); assert.ok(target, name); if (target.getAttribute("aria-selected") !== "true") await click(target); }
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
/** ブラウザの再読込と同じく、エディタを開き直して保存済みの文書を読み直す。 */
let reloadEditor = async () => {};
async function setup(options = {}) {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  const calls = { saves: [] }; let stored = structuredClone(options.document ?? fixture), version = "v1";
  const adapter = {
    listSites: async () => [{ id: "demo", name: "デモサイト", domains: ["https://example.test"] }],
    listPages: async () => [{ siteId: "demo", pageId: "home", locale: "ja-JP", title: "ホーム" }],
    readDocument: async () => ({ document: structuredClone(stored), version }),
    saveDraft: async (request) => { calls.saves.push(structuredClone(request)); stored = { ...structuredClone(request.document), revision: stored.revision + 1 }; version = `v${Number(version.slice(1)) + 1}`; return { status: "saved", version, revision: stored.revision }; },
    prepareRelease: async () => { throw new Error("not used"); }, release: async () => { throw new Error("not used"); }
  };
  let mount = 0;
  const render = async () => {
    await act(async () => root.render(createElement(PageEditor, { key: ++mount, adapter, ...options.props }))); await flush();
    await act(async () => frame().dispatchEvent(new dom.window.Event("load")));
  };
  await render(); reloadEditor = render;
  return { calls, stored: () => stored, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}
const stateSelect = () => right().querySelector('select[aria-label="状態"]');

test("a link's hover and focus look is created with the keyboard, forced on the canvas, saved and reproduced in published CSS", async () => {
  const app = await setup({ props: { builder: { motions: [{ id: "quiet-pulse", label: "静かな強調", description: "説明的プリセット", style: { states: { focus: { scale: 1.04 } } } }] } } });
  try {
    await clickLayer("a · link"); await editorTab("変形");
    const transformText = right().textContent;
    assert.equal(input("動きのプリセット", right()), undefined);
    assert.ok(!transformText.includes("説明的プリセット"));
    assert.ok(transformText.indexOf("イージング") < transformText.indexOf("時間") && transformText.indexOf("時間") < transformText.indexOf("遅延"));
    assert.ok(group("移動") && group("拡大・縮小") && group("傾き"));
    const condition = stateSelect();
    assert.deepEqual([...condition.options].map((option) => option.textContent), ["通常", "ホバー", "フォーカス", "押している間"]);
    assert.equal(right().querySelector('[role="group"][aria-label="編集する状態"]'), null);
    await change(condition, "hover"); assert.equal(condition.value, "hover"); assert.equal(condition.title, "ホバー中の見た目を編集");
    assert.equal(right().querySelector(".e-state-note"), null);
    assert.equal(field("幅", right()), undefined); assert.equal(right().querySelector('[aria-label="編集する幅"]'), null);
    assert.equal(check("キーボードのフォーカス時も同じ見た目にする").checked, true);
    input("文字色", right()).focus();
    await change(input("文字色", right()), "#c0392b");
    await change(input("Y", group("移動")), "-2");
    assert.ok(canvasExtra().includes('[data-nw-node="link"]{color:#c0392b;translate:0 -2px;}'), "the canvas shows the hover look without a pointer");
    assert.ok(canvasExtra().includes("*{animation:none!important;transition:none!important}"));
    await change(stateSelect(), "normal");
    await editorTab("ボックス"); assert.ok(input("幅", right()));
    await editorTab("変形");
    await change(input("時間", right()), "0.2");
    await click(button("下書き保存"));
    const saved = app.calls.saves[0].document.body[0].children[2].style;
    assert.deepEqual(saved.states, { hover: { color: "#c0392b", translate: "0 -2px" }, focus: { color: "#c0392b", translate: "0 -2px" } });
    assert.equal(saved.base.transitionDuration, 200);
    await reloadEditor();
    const css = publishedCss(app.stored());
    assert.notEqual(pageCss(), css, "the canvas keeps style values on nodes while public CSS stays static");
    assert.ok(pageCss().includes('[data-nw-node="link"]:hover{color:var(--nw-Node-link-state-hover-color);translate:var(--nw-Node-link-state-hover-translate);}'));
    assert.equal(canvasNodeValue("link", "--nw-Node-link-state-hover-color"), "#c0392b");
    assert.equal(canvasNodeValue("link", "--nw-Node-link-state-hover-translate"), "0 -2px");
    assert.ok(css.includes(`@media (hover:hover){${publicNodeSelector(app.stored(), "link")}:hover{color:#c0392b;translate:0 -2px;}}`));
    assert.ok(css.includes(`${publicNodeSelector(app.stored(), "link")}:focus-visible{color:#c0392b;translate:0 -2px;}`));
    assert.ok(css.includes(`@media (prefers-reduced-motion:no-preference){${publicNodeSelector(app.stored(), "link")}{transition-property:color,translate;transition-duration:200ms;}}`));
  } finally { await app.cleanup(); }
});

test("print and selection conditions open in the editor, and selection exposes only editable colors", async () => {
  const source = structuredClone(fixture), heading = source.body[0].children.find((node) => node.id === "heading");
  heading.style = { when: [
    { media: "selection", declarations: { color: "#2b2824", backgroundColor: "#e4d6c3" } },
    { media: "print", declarations: { display: "none" } }
  ] };
  const app = await setup({ document: source });
  const condition = (label) => [...right().querySelectorAll(".e-slot")]
    .find((target) => target.querySelector(".e-slot-name")?.textContent === label);
  try {
    await clickLayer("h1 · heading"); await editorTab("ボックス");
    await click(condition("文字選択中"));
    await editorTab("ボックス");
    assert.ok(input("背景色", right()));
    assert.equal(input("幅", right()), undefined);
    await editorTab("テキスト");
    assert.ok(input("文字色", right()));
    assert.equal(input("フォント", right()), undefined);
    assert.equal(input("文字サイズ", right()), undefined);
    await change(input("文字色", right()), "#123456");
    await click(button("下書き保存"));
    const saved = app.calls.saves[0].document.body[0].children.find((node) => node.id === "heading").style.when;
    assert.deepEqual(saved[0], { media: "selection", declarations: { color: "#123456", backgroundColor: "#e4d6c3" } });
    assert.deepEqual(saved[1], { media: "print", declarations: { display: "none" } });

    await reloadEditor(); await clickLayer("h1 · heading"); await editorTab("ボックス");
    assert.ok(condition("印刷時"));
    await click(condition("印刷時"));
    assert.match(right().textContent, /条件: 印刷時/);
  } finally { await app.cleanup(); }
});

test("transform inspector edits both scale and skew axes and renders safe skew CSS", async () => {
  const app = await setup();
  try {
    await clickLayer("section · hero"); await editorTab("変形");
    await change(input("X", group("拡大・縮小")), "125");
    await change(input("Y", group("拡大・縮小")), "150");
    await change(input("X", group("傾き")), "12");
    await change(input("Y", group("傾き")), "5");
    await click(button("下書き保存"));
    assert.equal(app.calls.saves[0].document.body[0].style.base.scale, "1.25 1.5");
    assert.equal(app.calls.saves[0].document.body[0].style.base.skew, "12deg 5deg");
    assert.ok(pageCss().includes("scale:var(--nw-Node-hero-base-scale);transform:var(--nw-Node-hero-base-skew);"));
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-base-scale"), "1.25 1.5");
    assert.equal(canvasNodeValue("hero", "--nw-Node-hero-base-skew"), "skew(12deg,5deg)");
  } finally { await app.cleanup(); }
});

test("a section hidden only on tablets is marked in layers, cannot hide everywhere and reaches the published CSS", async () => {
  const app = await setup();
  try {
    await clickLayer("section · hero"); await editorTab("設定");
    await toggle(check("タブレット 768px〜"));
    await change(document.querySelector('[aria-label="表示幅"]'), "768");
    const layer = document.querySelector('[data-node-id="hero"]');
    assert.ok(layer.classList.contains("is-hidden-here")); assert.ok(layer.textContent.includes("この幅で非表示"));
    await toggle(check("基本")); await toggle(check("PC 1280px〜"));
    assert.ok(document.body.textContent.includes("どこかの幅では表示してください。"));
    assert.equal(check("PC 1280px〜").checked, true);
    await click(button("下書き保存"));
    assert.deepEqual(app.calls.saves[0].document.body[0].style.hidden, [{ minWidth: 0, maxWidth: 1279 }]);
    const css = publishedCss(app.stored());
    assert.ok(css.endsWith(`@media (max-width:1279.98px){${publicNodeSelector(app.stored(), "hero")}{display:none}}`));
  } finally { await app.cleanup(); }
});

test("Studio uses the mobile width label and selects page settings from the canvas", async () => {
  const app = await setup({ props: { siteSettingsInDashboard: true } });
  try {
    await clickLayer("section · hero"); await editorTab("設定");
    assert.equal(right().querySelector('select[aria-label="編集する対象"]'), null);
    assert.equal(check("スマホ").checked, true);
    assert.equal(check("タブレット 768px〜").checked, true);
    assert.equal(check("PC 1280px〜").checked, true);
    await click(frame().contentDocument.body.firstElementChild);
    assert.equal(right().querySelector(".e-inspector-context strong").textContent, "ホーム");
  } finally { await app.cleanup(); }
});

test("appear settings stay free of explanations and are saved", async () => {
  const app = await setup();
  try {
    await clickLayer("section · hero"); await editorTab("変形");
    assert.ok(!right().textContent.includes("動きを減らす設定の利用者には動きなしで表示します。"));
    await change(input("登場の効果", right()), "fade-up");
    await change(input("登場の時間", right()), "0.8");
    await click(right().querySelector('[aria-label="登場のきっかけ"] button[title="画面に入ったとき"]'));
    assert.ok(!right().textContent.includes("画面に入ったときはスクロール量に合わせて動きます。"));
    assert.equal(input("登場の時間", right()).disabled, true);
    await click(button("下書き保存"));
    assert.deepEqual(app.calls.saves[0].document.body[0].style.appear, { effect: "fade-up", trigger: "view", duration: 800, delay: 0 });
    assert.ok(publishedCss(app.stored()).includes("@supports (animation-timeline: view())"));
  } finally { await app.cleanup(); }
});

test("motion is stopped while editing, replays on demand and in preview, where states are not forced", async () => {
  const doc = structuredClone(fixture); doc.body[0].children[2].style = { states: { hover: { color: "#c0392b" } } }; doc.body[0].style.appear = { effect: "fade", trigger: "load", duration: 500, delay: 0 };
  const app = await setup({ document: doc });
  try {
    const play = button("アニメーションを再生");
    assert.equal(play.getAttribute("aria-pressed"), "false");
    assert.ok(canvasExtra().includes("*{animation:none!important;transition:none!important}"));
    const before = frame().contentDocument.querySelector("[data-nw-scope]");
    await click(play);
    assert.equal(button("アニメーションを再生").getAttribute("aria-pressed"), "true");
    assert.ok(!canvasExtra().includes("animation:none"));
    assert.notEqual(frame().contentDocument.querySelector("[data-nw-scope]"), before, "the page is drawn again so the appear effect plays");
    await click(button("アニメーションを再生"));
    await clickLayer("a · link"); await editorTab("変形"); await change(stateSelect(), "hover");
    assert.ok(canvasExtra().includes('[data-nw-node="link"]{color:#c0392b;}'));
    await click(button("プレビュー"));
    assert.equal(button("アニメーションを再生").getAttribute("aria-pressed"), "true"); assert.equal(button("アニメーションを再生").disabled, true);
    assert.ok(!canvasExtra().includes("link") && !canvasExtra().includes("animation:none"));
  } finally { await app.cleanup(); }
});

test("toggle and carousel presets are inserted from the palette and the browser never toggles details in the canvas", async () => {
  const app = await setup();
  try {
    const palette = (name) => [...document.querySelectorAll('[aria-label="要素を追加"] button')].find((node) => node.textContent.endsWith(name));
    await click(palette("トグル（開閉）")); await click(palette("カルーセル"));
    const details = frame().contentDocument.querySelector("details"), summary = details.querySelector("summary");
    assert.equal(details.open, true, "the inserted toggle was selected, so its content is shown for editing");
    const view = frame().contentWindow, event = new view.MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => summary.dispatchEvent(event)); await flush();
    assert.equal(event.defaultPrevented, true); assert.equal(frame().contentDocument.querySelector("details").open, true);
    const carousel = frame().contentDocument.querySelector('[aria-label="カルーセル"]');
    assert.equal(carousel.getAttribute("tabindex"), "0"); assert.equal(carousel.getAttribute("role"), "region");
    const carouselId = carousel.getAttribute("data-nw-node");
    assert.ok(pageCss().includes(`overflow-x:var(--nw-Node-${carouselId}-base-overflowX);`) && pageCss().includes(`scroll-snap-type:var(--nw-Node-${carouselId}-base-scrollSnapType);`));
    assert.equal(canvasNodeValue(carouselId, `--nw-Node-${carouselId}-base-overflowX`), "auto");
    assert.equal(canvasNodeValue(carouselId, `--nw-Node-${carouselId}-base-scrollSnapType`), "x mandatory");
    await click(button("下書き保存"));
    const body = app.calls.saves[0].document.body;
    assert.deepEqual(body.slice(-2).map((node) => node.tag), ["details", "div"]);
    assert.equal(body.at(-2).children[0].tag, "summary");
    assert.equal(body.at(-2).attrs, undefined, "opening a toggle in the canvas is not saved");
  } finally { await app.cleanup(); }
});

test("the Add panel exposes accessible Basic, Parts and Sections tabs and click placement uses the selected destination", async () => {
  const app = await setup();
  try {
    await click(button("追加"));
    const panel = document.querySelector('[aria-label="要素を追加"]');
    const tabs = [...panel.querySelectorAll('.e-add-tabs [role="tab"]')];
    assert.deepEqual(tabs.map((tab) => tab.textContent), ["Basic", "Parts", "Sections"]);
    assert.deepEqual(tabs.map((tab) => tab.getAttribute("aria-label")), ["基本要素", "パーツ", "セクション"]);
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
    assert.ok(panel.querySelector('.e-preset-preview[data-preset="section"]'), "basic items also use an original skeleton preview");
    const css = document.querySelector(".nw-editor style").textContent;
    assert.ok(css.includes(".e-add-tabs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))"));
    assert.ok(css.includes(".e-palette .e-preset-card{min-width:0"), "template cards can shrink in the narrow overlay panel");
    await act(async () => tabs[0].dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))); await flush();
    assert.equal(tabs[1].getAttribute("aria-selected"), "true");
    assert.equal(document.activeElement, tabs[1]);

    await change(input("追加・移動先", panel), "hero");
    await click(tabs[1]);
    const partLabels = [...panel.querySelectorAll(".e-preset-card")].map((node) => node.textContent);
    for (const label of ["ボタン", "カード", "見出しセット", "リスト"]) assert.ok(partLabels.some((text) => text.endsWith(label)), label);
    await click([...panel.querySelectorAll(".e-preset-card")].find((node) => node.textContent.endsWith("カード")));

    await click([...panel.querySelectorAll('.e-add-tabs [role="tab"]')].find((node) => node.textContent === "Sections"));
    const sectionLabels = [...panel.querySelectorAll(".e-preset-card")].map((node) => node.textContent);
    for (const label of ["ヘッダー", "ヒーロー", "特徴グリッド", "ボタン付きの案内", "よくある質問", "フッター"]) assert.ok(sectionLabels.some((text) => text.endsWith(label)), label);
    await click(button("下書き保存"));
    const hero = app.calls.saves[0].document.body.find((node) => node.id === "hero");
    assert.equal(hero.children.at(-1).tag, "article");
    assert.equal(hero.children.at(-1).children[0].children[0].text, "カードの見出し");
  } finally { await app.cleanup(); }
});

test("a host insertion catalog reaches the real palette and uses unique IDs for the whole subtree", async () => {
  const builder = { insertions: [{ id: "feature-card", label: "特徴カード", group: "カスタム", glyph: "◇", create: ({ id }) => ({
    type: "element", id: id(), tag: "article", children: [
      { type: "element", id: id(), tag: "h2", children: [{ type: "text", text: "特徴" }] },
      { type: "element", id: id(), tag: "p", children: [{ type: "text", text: "説明" }] }
    ]
  }) }] };
  const app = await setup({ props: { builder } });
  try {
    const panel = document.querySelector('[aria-label="要素を追加"]');
    const labels = [...panel.querySelectorAll(".e-preset-card")].map((node) => node.textContent);
    assert.ok(!labels.some((label) => /横並び|グリッド/.test(label)), "opt-in layout presets remain absent");
    assert.ok(labels.some((label) => label.endsWith("特徴カード")), "a host preset without category defaults to Basic");
    const preset = [...panel.querySelectorAll(".e-preset-card")].find((node) => node.textContent.endsWith("特徴カード"));
    await click(preset); await click(button("下書き保存"));
    const card = app.calls.saves[0].document.body.at(-1), ids = [card.id, ...card.children.map((child) => child.id)];
    assert.equal(card.tag, "article"); assert.equal(new Set(ids).size, ids.length); assert.ok(ids.every((id) => /^node_\d+$/.test(id)));
  } finally { await app.cleanup(); }
});

test("business blocks show motion controls only for permitted keys", async () => {
  const doc = structuredClone(fixture); doc.body.push({ type: "component", id: "notice", block: "Notice", props: {} });
  const blocks = { Notice: { label: "お知らせ", props: {}, styleProperties: ["backgroundColor", "states"], component: () => createElement("p", null, "お知らせ") } };
  const app = await setup({ document: doc, props: { blocks } });
  try {
    await clickLayer("お知らせ · notice"); await editorTab("変形");
    assert.ok(stateSelect());
    assert.equal(input("登場の効果", right()), undefined); assert.equal(check("基本"), undefined); assert.equal(input("回転", right()), undefined);
    await change(stateSelect(), "hover"); await change(input("背景色", right()), "#eef3ef");
    await click(button("下書き保存"));
    assert.deepEqual(app.calls.saves[0].document.body.at(-1).style, { states: { hover: { backgroundColor: "#eef3ef" }, focus: { backgroundColor: "#eef3ef" } } });
  } finally { await app.cleanup(); }
});
