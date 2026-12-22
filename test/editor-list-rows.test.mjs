import assert from "node:assert/strict";
import { test } from "node:test";
import { findLayer } from "./editor-layer-fixtures.mjs";
import { JSDOM } from "jsdom";
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: "https://editor.example.test" });
for (const key of ["window", "document", "HTMLElement", "HTMLInputElement", "Element", "Event", "MouseEvent"]) globalThis[key] = dom.window[key];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PageEditor, projectLayers } = await import("@niho/web/editor");
const { changeItemListRow, itemListRowProblem } = await import("../dist/item-list.js");

const text = (value) => ({ type: "text", text: value });
const node = (id, tag, children, extra = {}) => ({ type: "element", id, tag, ...extra, children });
const page = (body) => ({ schemaVersion: 1, siteId: "demo", pageId: "home", locale: "ja-JP", revision: 1, title: "ホーム", tokens: {}, body });
const rows = [["row-1", "友達と行けますか？", "もちろんです。"], ["row-2", "予約は必要ですか？", "不要です。"], ["row-3", "駐車場はありますか？", null]];
const faq = (count = 3) => page([
  node("section", "section", [node("lead", "p", [text("よくある質問")]), node("faq", "ul", [node("item", "li", [
    node("toggle", "div", [node("icon", "i", [text("keyboard_arrow_down")]), node("question", "p", [text("質問")])]),
    node("answer", "p", [text("回答")])
  ])], { itemList: { fields: [
    { id: "q", label: "質問", kind: "text", binding: "question" }, { id: "a", label: "回答", kind: "text", binding: "answer", omitWhenEmpty: true }
  ], rows: rows.slice(0, count).map(([id, q, a]) => ({ id, values: { q, a } })) } })], { attrs: { id: "faq" } })
]);
const carousel = () => page([node("carousel", "div", [
  node("slides", "div", [node("slide", "article", [node("slide-title", "p", [text("見出し")])])], { itemList: { fields: [
    { id: "t", label: "見出し", kind: "text", binding: "slide-title" }
  ], rows: [{ id: "one", values: { t: "1枚目" } }, { id: "two", values: { t: "2枚目" } }] } }),
  node("prev", "button", [text("前へ")], { attrs: { type: "button" } }), node("next", "button", [text("次へ")], { attrs: { type: "button" } })
], { interaction: { type: "carousel", binding: { slideIds: ["slides"], previousId: "prev", nextId: "next" } } })]);

test("レイヤーは静的リストの行を番号付きで並べ、各行は保存文書のひな形を指す", () => {
  const document = faq(), layers = projectLayers(document);
  const items = layers.filter(({ row }) => row?.root);
  assert.deepEqual(items.map(({ label, row, sourceId, path, depth, parentId }) => [row.number, label, sourceId, path, depth, parentId]), [
    [1, "友達と行けますか？", "item", [0, 1, 0], 2, "faq"], [2, "予約は必要ですか？", "item", [0, 1, 0], 2, "faq"], [3, "駐車場はありますか？", "item", [0, 1, 0], 2, "faq"]
  ]);
  assert.equal(new Set(layers.map(({ id }) => id)).size, layers.length, "行ごとに別の ID を持つ");
  assert.equal(layers.filter(({ sourceId }) => sourceId === "answer").length, 2, "空欄で表示しない要素は、その行のレイヤーにも出さない");
  assert.deepEqual(layers.filter(({ sourceId }) => sourceId === "icon").map(({ label, kind }) => [label, kind]), [["アイコン", "image"], ["アイコン", "image"], ["アイコン", "image"]]);
  assert.deepEqual(layers.filter(({ sourceId }) => sourceId === "toggle").map(({ label }) => label)[0], "ボックス: 友達と行けますか？", "アイコンの名前を内容として出さない");
  assert.equal(layers.find(({ id }) => id === "faq").label, "箇条書き: 友達と行けますか？", "リストの名前にも、ひな形の仮の文字を出さない");
  assert.deepEqual(document, faq(), "保存文書は変えない");
});

test("行の無いリストはひな形を、カルーセルはデータを持つ箱の下に各スライドを出す", () => {
  assert.deepEqual(projectLayers(faq(0)).filter(({ parentId }) => parentId === "faq").map(({ id, row }) => [id, row]), [["item", undefined]]);
  const layers = projectLayers(carousel());
  assert.deepEqual(layers.filter(({ depth }) => depth === 1).map(({ id }) => id), ["slides", "prev", "next"]);
  assert.deepEqual(layers.filter(({ row }) => row?.root).map(({ label, parentId }) => [label, parentId]), [["1枚目", "slides"], ["2枚目", "slides"]]);
});

test("行の追加・複製・移動・削除は選んだ行を基準にし、次に選ぶ行を返す", () => {
  const list = faq().body[0].children[1], source = list.itemList, ids = (result) => result.itemList.rows.map(({ id }) => id);
  const added = changeItemListRow(source, "row-1", { type: "add" }, "new");
  assert.deepEqual([ids(added), added.rowId, added.itemList.rows[1].values], [["row-1", "new", "row-2", "row-3"], "new", { q: null, a: null }]);
  const copied = changeItemListRow(source, "row-2", { type: "duplicate" }, "new");
  assert.deepEqual([ids(copied), copied.itemList.rows[2].values], [["row-1", "row-2", "new", "row-3"], source.rows[1].values]);
  assert.deepEqual(ids(changeItemListRow(source, "row-1", { type: "move", to: 2 }, "new")), ["row-2", "row-3", "row-1"]);
  assert.equal(changeItemListRow(source, "row-3", { type: "remove" }, "new").rowId, "row-2");
  assert.equal(changeItemListRow(faq(1).body[0].children[1].itemList, "row-1", { type: "remove" }, "new").rowId, undefined);
  assert.equal(source.rows.length, 3);
  assert.match(itemListRowProblem(list, "row-1", { type: "move", to: -1 }), /移動できません/u);
  assert.match(itemListRowProblem(carousel().body[0].children[0], "one", { type: "remove" }), /2行以上/u);
  assert.equal(itemListRowProblem(list, "row-1", { type: "remove" }), undefined);
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const canvas = () => document.querySelector("iframe").contentDocument;
const right = () => document.querySelector('[aria-label="インスペクタ"]');
const button = (value, root = document) => [...root.querySelectorAll("button")].find((item) => item.textContent === value || item.getAttribute("aria-label") === value);
const activeTab = () => document.querySelector('.e-inspector-tabs [role="tab"][aria-selected="true"]')?.textContent;
const field = (label) => right().querySelector(`[aria-label="${label}"]`);
const questions = () => [...canvas().querySelectorAll('ul[data-nw-node="faq"] > li')].map((item) => item.querySelector("p").textContent);
const layerRow = (number) => document.querySelector(`[data-list-row="${number}"][data-node-id="item"]`);
const selectedLayers = () => [...document.querySelectorAll('.e-layer[aria-pressed="true"]')].map((item) => item.getAttribute("aria-label") ?? item.textContent);
async function click(target) { assert.ok(target); await act(async () => target.click()); await settle(); }
async function change(target, value) {
  assert.ok(target); const prototype = target.tagName === "TEXTAREA" ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
  await act(async () => { target.focus(); Object.getOwnPropertyDescriptor(prototype, "value").set.call(target, value); target.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  await act(async () => target.blur()); await settle();
}
const openRow = async (number) => {
  if (!document.querySelector(".e-layer-panel:not([hidden])")) await click(button("レイヤー"));
  await findLayer(() => layerRow(number), click);
  await click(layerRow(number).querySelector("button.e-layer"));
};
async function menu(number, label) {
  await act(async () => layerRow(number).querySelector("button.e-layer").dispatchEvent(new dom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))); await settle();
  await click([...document.querySelectorAll('[aria-label="レイヤーの操作"] [role="menuitem"]')].find((item) => item.querySelector("span").textContent === label));
}
async function drag(from, to, clientY) {
  const dataTransfer = { effectAllowed: "", dropEffect: "", setData() {} };
  const fire = async (target, name) => {
    const event = new dom.window.MouseEvent(name, { bubbles: true, cancelable: true, clientY }); Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    await act(async () => target.dispatchEvent(event)); return event;
  };
  to.getBoundingClientRect = () => ({ top: 0, height: 34, bottom: 34, left: 0, right: 100, width: 100 });
  await fire(from, "dragstart"); const over = await fire(to, "dragover"); await fire(to, "drop"); await fire(from, "dragend"); await settle();
  return over.defaultPrevented;
}
async function setup(source) {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  let stored = structuredClone(source), version = 1;
  const adapter = {
    listSites: async () => [{ id: "demo", name: "デモサイト", domains: ["https://example.test"] }],
    listPages: async () => [{ siteId: "demo", pageId: "home", locale: "ja-JP", title: "ホーム" }],
    readDocument: async () => ({ document: structuredClone(stored), version: `v${version}` }),
    saveDraft: async (request) => { stored = { ...structuredClone(request.document), revision: stored.revision + 1 }; return { status: "saved", version: `v${++version}`, revision: stored.revision }; },
    prepareRelease: async () => { throw new Error("not used"); }, release: async () => { throw new Error("not used"); }
  };
  await act(async () => root.render(createElement(PageEditor, { adapter }))); await settle();
  await act(async () => document.querySelector("iframe").dispatchEvent(new dom.window.Event("load"))); await settle();
  return { save: async () => { await click(button("下書き保存")); return stored; }, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}

test("レイヤーで行を選ぶと、その行の値だけを「データ」で直せる", async () => {
  const app = await setup(faq());
  try {
    await openRow(2);
    assert.deepEqual(selectedLayers(), ["2行目 予約は必要ですか？"]);
    assert.equal(activeTab(), "データ");
    assert.equal(right().querySelector(".e-item-list-table"), null, "全行の表ではなく1行分の欄を出す");
    assert.equal(field("2行目 質問").value, "予約は必要ですか？");
    await change(field("2行目 質問"), "予約なしで行けますか？");
    assert.deepEqual(questions(), ["友達と行けますか？", "予約なしで行けますか？", "駐車場はありますか？"]);
    await openRow(3);
    assert.equal(field("3行目 質問").value, "駐車場はありますか？", "行を替えると欄も替わる");
    await click(button("すべての行を表で見る", right()));
    assert.equal(right().querySelectorAll(".e-item-list-table tbody tr").length, 3);
    assert.equal(right().querySelector('.e-item-list-table tr[aria-current="true"] th').textContent, "3");
    const saved = await app.save();
    assert.equal(saved.body[0].children[1].itemList.rows[1].values.q, "予約なしで行けますか？");
    assert.deepEqual(saved.body[0].children[1].children, faq().body[0].children[1].children, "共通のひな形は変えない");
  } finally { await app.cleanup(); }
});

test("行のメニューと「データ」の操作は、選んだ行を複製・移動・追加・削除する", async () => {
  const app = await setup(faq());
  try {
    await openRow(1);
    await act(async () => layerRow(1).querySelector("button.e-layer").dispatchEvent(new dom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }))); await settle();
    const items = [...document.querySelectorAll('[aria-label="レイヤーの操作"] [role="menuitem"]')];
    assert.deepEqual(items.filter((item) => item.disabled && /リストの行/u.test(item.title)).map((item) => item.querySelector("span").textContent), ["ボックスで囲む", "カット", "貼り付け"], "行にできない操作は理由を出して止める");
    await menu(1, "複製");
    assert.deepEqual(questions(), ["友達と行けますか？", "友達と行けますか？", "予約は必要ですか？", "駐車場はありますか？"]);
    assert.deepEqual(selectedLayers(), ["2行目 友達と行けますか？"], "増えた行を選ぶ");
    await click(button("下へ", right()));
    assert.deepEqual(questions(), ["友達と行けますか？", "予約は必要ですか？", "友達と行けますか？", "駐車場はありますか？"]);
    assert.deepEqual(selectedLayers(), ["3行目 友達と行けますか？"], "動かした行を選んだまま");
    await click(button("下に行を追加", right()));
    await change(field("4行目 質問"), "ペットは？");
    assert.equal(questions()[3], "ペットは？");
    await menu(4, "削除");
    assert.deepEqual(questions(), ["友達と行けますか？", "予約は必要ですか？", "友達と行けますか？", "駐車場はありますか？"]);
    await click(button("元に戻す"));
    assert.equal(questions()[3], "ペットは？", "1回の操作を1回で戻せる");
  } finally { await app.cleanup(); }
});

test("最後の行を消すとリストを選び、行の操作は要素の削除にならない", async () => {
  const app = await setup(faq(1));
  try {
    await openRow(1); await menu(1, "削除");
    assert.deepEqual(questions(), []);
    assert.ok(canvas().querySelector('ul[data-nw-node="faq"]'), "リスト自体は残る");
    assert.equal(document.querySelector('[data-node-id="faq"] .e-layer').getAttribute("aria-pressed"), "true");
  } finally { await app.cleanup(); }
});

test("行はレイヤーのドラッグで同じリストの中だけ並べ替えられる", async () => {
  const app = await setup(faq());
  try {
    await openRow(1);
    assert.equal(await drag(layerRow(1), layerRow(3), 30), true);
    assert.deepEqual(questions(), ["予約は必要ですか？", "駐車場はありますか？", "友達と行けますか？"]);
    assert.equal(await drag(layerRow(3), layerRow(1), 2), true);
    assert.deepEqual(questions(), ["友達と行けますか？", "予約は必要ですか？", "駐車場はありますか？"]);
    assert.equal(await drag(layerRow(1), document.querySelector('[data-node-id="lead"]'), 30), false, "リストの外へは置けない");
    assert.deepEqual(questions(), ["友達と行けますか？", "予約は必要ですか？", "駐車場はありますか？"]);
  } finally { await app.cleanup(); }
});

test("キャンバスで選んだ行の要素は、レイヤーでも同じ行の要素を選ぶ", async () => {
  const app = await setup(faq());
  try {
    await click(button("レイヤー"));
    const target = canvas().querySelectorAll('ul[data-nw-node="faq"] > li')[1].querySelectorAll("p")[0];
    await act(async () => target.dispatchEvent(new (canvas().defaultView.MouseEvent)("click", { bubbles: true, cancelable: true, metaKey: true, ctrlKey: true }))); await settle();
    const selected = document.querySelector('.e-layer[aria-pressed="true"]');
    assert.equal(selected.textContent, "予約は必要ですか？");
    assert.equal(document.querySelector('[data-node-id="section"] .e-layer-anchor')?.textContent, "#faq", "リンクの行き先の ID を行の右に出す");
  } finally { await app.cleanup(); }
});
