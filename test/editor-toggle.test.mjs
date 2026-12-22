import assert from "node:assert/strict";
import { test } from "node:test";
import { findLayer } from "./editor-layer-fixtures.mjs";
import { JSDOM } from "jsdom";
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: "https://editor.example.test" });
for (const key of ["window", "document", "HTMLElement", "HTMLInputElement", "Element", "Event", "MouseEvent"]) globalThis[key] = dom.window[key];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PageEditor } = await import("@niho/web/editor");
const { editDocument, editDocumentById } = await import("@niho/web/editor-model");
const { renderPageToHtml } = await import("@niho/web/server");
const { readEditableText } = await import("../dist/editor-rich-text.js");

const text = (value) => ({ type: "text", text: value });
const node = (id, tag, children, extra = {}) => ({ type: "element", id, tag, ...extra, children });
const page = (body) => ({ schemaVersion: 1, siteId: "demo", pageId: "home", locale: "ja-JP", revision: 1, title: "ホーム", tokens: {}, body });
const plain = () => page([
  node("intro", "p", [text("案内")]),
  node("first", "details", [node("first-title", "summary", [text("持ち物")]), node("first-body", "div", [node("first-text", "p", [text("タオル")])])]),
  node("second", "details", [node("second-title", "summary", [text("駐車場")]), node("second-text", "p", [text("ありません")])])
]);
const faq = () => page([
  node("faq", "ul", [node("item", "li", [node("toggle", "details", [
    node("heading", "summary", [node("question", "span", [text("質問")])]),
    node("panel", "div", [node("answer", "p", [text("回答")])])
  ])])], { itemList: { fields: [
    { id: "q", label: "質問", kind: "text", binding: "question" }, { id: "a", label: "回答", kind: "text", binding: "answer" }
  ], rows: [
    { id: "row-1", values: { q: "友達と行けますか？", a: "もちろんです。" } }, { id: "row-2", values: { q: "予約は必要ですか？", a: "不要です。" } }
  ] } })
]);

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const frame = () => document.querySelector("iframe");
const canvas = () => frame().contentDocument;
const inCanvas = (id) => canvas().querySelector(`[data-nw-node="${id}"]`);
const byText = (value) => [...canvas().querySelectorAll("p[data-nw-node],span[data-nw-node]")].find((item) => item.textContent === value);
const right = () => document.querySelector('[aria-label="インスペクタ"]');
const tag = () => canvas().querySelector(".nw-toggle-tag");
const button = (value, root = document) => [...root.querySelectorAll("button")].find((item) => item.textContent === value || item.getAttribute("aria-label") === value);
const activeTab = () => document.querySelector('.e-inspector-tabs [role="tab"][aria-selected="true"]')?.textContent;
async function click(target) { assert.ok(target); await act(async () => target.click()); await settle(); }
async function fire(target, name) {
  assert.ok(target); const event = new (target.ownerDocument.defaultView.MouseEvent)(name, { bubbles: true, cancelable: true });
  await act(async () => target.dispatchEvent(event)); await settle(); return event;
}
async function key(target, value) {
  await act(async () => target.dispatchEvent(new (target.ownerDocument.defaultView.KeyboardEvent)("keydown", { key: value, bubbles: true, cancelable: true }))); await settle();
}
// jsdom は contentEditable を属性へ反映しないため、プロパティで確かめてから、ブラウザと同じ属性を付ける。
function beginEditing(target) {
  assert.equal(target.contentEditable, "true"); assert.ok(canvas().querySelector(".nw-text-toolbar"));
  target.setAttribute("contenteditable", "true");
}
async function clickLayer(id) {
  await click(button("レイヤー"));
  await click(await findLayer(() => document.querySelector(`[data-node-id="${id}"] button.e-layer`), click));
}
async function setup(source) {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  let stored = structuredClone(source), version = 1; const saves = [];
  const adapter = {
    listSites: async () => [{ id: "demo", name: "デモサイト", domains: ["https://example.test"] }],
    listPages: async () => [{ siteId: "demo", pageId: "home", locale: "ja-JP", title: "ホーム" }],
    readDocument: async () => ({ document: structuredClone(stored), version: `v${version}` }),
    saveDraft: async (request) => {
      saves.push(structuredClone(request.document)); stored = { ...structuredClone(request.document), revision: stored.revision + 1 };
      return { status: "saved", version: `v${++version}`, revision: stored.revision };
    },
    prepareRelease: async () => { throw new Error("not used"); }, release: async () => { throw new Error("not used"); }
  };
  await act(async () => root.render(createElement(PageEditor, { adapter }))); await settle();
  await act(async () => frame().dispatchEvent(new dom.window.Event("load"))); await settle();
  return { saves, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}

test("選んだトグルを編集キャンバスだけで開き、札と右パネルで閉じられる", async () => {
  const app = await setup(plain());
  try {
    assert.deepEqual([inCanvas("first").open, inCanvas("second").open], [false, false]);
    const event = await fire(inCanvas("first-title"), "click");
    assert.equal(event.defaultPrevented, true, "ブラウザの開閉ではなく、編集の選択として扱う");
    assert.deepEqual([inCanvas("first").open, inCanvas("second").open], [true, false]);
    assert.equal(tag().textContent, "▾トグルを閉じる");

    await click(tag());
    assert.equal(inCanvas("first").open, false, "選択中でも閉じられる");
    assert.equal(tag().getAttribute("aria-expanded"), "false");
    await fire(inCanvas("first-title"), "click");
    assert.equal(inCanvas("first").open, true, "見出しをもう一度クリックすると開く");

    await clickLayer("second-text");
    assert.deepEqual([inCanvas("first").open, inCanvas("second").open], [true, true], "レイヤーで中身を選んでも開き、前に開いたトグルは動かさない");

    await clickLayer("second");
    assert.equal(activeTab(), "トグル");
    const view = right().querySelector('[role="group"][aria-label="編集中の表示"]');
    assert.equal(button("開く", view).getAttribute("aria-pressed"), "true");
    await click(button("閉じる", view));
    assert.equal(inCanvas("second").open, false);
    await click([...right().querySelectorAll(".e-form-items button")].find((item) => item.textContent.startsWith("中身: ありません")));
    assert.equal(inCanvas("second").open, true);
    assert.equal(right().querySelector("textarea").value, "ありません");

    await click(button("プレビュー"));
    assert.deepEqual([inCanvas("first").open, inCanvas("second").open], [false, false], "プレビューは公開ページと同じ初期状態にする");
    assert.equal(tag(), null);
    assert.equal(app.saves.length, 0);
    assert.equal(button("下書き保存").disabled, true, "編集中の開閉は未保存の変更にならない");
  } finally { await app.cleanup(); }
});

test("トグルの見出しと中身をダブルクリックで編集し、デフォルトで表示を保存する", async () => {
  const app = await setup(plain());
  try {
    for (const [id, value] of [["first-title", "必要なもの"], ["first-text", "タオルと水着"]]) {
      await fire(inCanvas(id), "click"); await fire(inCanvas(id), "dblclick");
      beginEditing(inCanvas(id));
      const caret = await fire(inCanvas(id), "click");
      assert.equal(caret.defaultPrevented, id === "first-title", "見出しの編集中のクリックで開閉しない");
      const space = new (canvas().defaultView.KeyboardEvent)("keydown", { key: " ", bubbles: true, cancelable: true });
      await act(async () => inCanvas(id).dispatchEvent(space));
      assert.equal(space.defaultPrevented, id === "first-title", "見出しの中の Space は、ブラウザの開閉ではなく文字として入れる");
      if (id === "first-title") assert.equal(inCanvas(id).textContent, "持ち物 ");
      inCanvas(id).textContent = value;
      await key(inCanvas(id), "Escape");
      assert.equal(inCanvas(id).textContent, value);
      assert.equal(canvas().querySelector(".nw-text-toolbar"), null);
      assert.equal(inCanvas("first").open, true);
    }
    await clickLayer("first");
    const initial = [...right().querySelectorAll("label.e-check")].find((item) => item.textContent === "デフォルトで表示").querySelector("input");
    assert.equal(initial.checked, false);
    await click(initial); await click(button("下書き保存"));
    assert.deepEqual(app.saves[0].body[1].attrs, { open: true });
    assert.equal(app.saves[0].body[1].children[0].children[0].text, "必要なもの");
    assert.equal(app.saves[0].body[1].children[1].children[0].children[0].text, "タオルと水着");
    assert.match(renderPageToHtml(app.saves[0]), /<details[^>]* open/u);
  } finally { await app.cleanup(); }
});

test("静的リストのトグルは選んだ行だけを開き、回答をその行の値として編集する", async () => {
  const app = await setup(faq());
  try {
    const open = () => [...canvas().querySelectorAll("details")].map((item) => item.open);
    await fire(byText("予約は必要ですか？"), "click");
    assert.deepEqual(open(), [false, true]);

    await fire(byText("不要です。"), "dblclick");
    const answer = byText("不要です。");
    beginEditing(answer);
    assert.equal(canvas().querySelector('.nw-text-toolbar button[aria-label="太字"]'), null, "行の値は文字だけなので装飾は出さない");
    answer.innerHTML = "いつでもどうぞ。<br>当日も使えます。";
    await key(answer, "Escape");
    assert.equal(activeTab(), "テキスト");
    const field = [...right().querySelectorAll("label")].find((item) => item.querySelector("span")?.textContent === "2行目の回答");
    assert.equal(field.querySelector("textarea").value, "いつでもどうぞ。\n当日も使えます。");
    assert.deepEqual(open(), [false, true]);

    await key(canvas().body, "Escape");
    assert.equal(activeTab(), "データ");
    assert.equal(document.querySelector('.e-item-list-heading [role="status"]').textContent, "2行目を選択中");

    await click(button("1行目を選択"));
    assert.deepEqual(open(), [true, true], "データの行を選んでも、その行の中身を見せる");

    await click(button("下書き保存"));
    const saved = app.saves[0].body[0];
    assert.deepEqual(saved.itemList.rows.map(({ values }) => values.a), ["もちろんです。", "いつでもどうぞ。\n当日も使えます。"]);
    assert.deepEqual(saved.children, faq().body[0].children, "全行で共通のひな形は変えない");
  } finally { await app.cleanup(); }
});

test("要素をトグルの中と見出しの直後へドラッグして入れられる", async () => {
  const app = await setup(plain());
  try {
    const drag = async (target, type, clientY = 0) => {
      const event = new (canvas().defaultView.Event)(type, { bubbles: true, cancelable: true });
      Object.assign(event, { clientX: 0, clientY, altKey: false, dataTransfer: { setData() {}, getData: () => "", effectAllowed: "", dropEffect: "", types: [] } });
      await act(async () => target.dispatchEvent(event)); await settle();
    };
    await fire(inCanvas("intro"), "click");
    await drag(inCanvas("intro"), "dragstart"); await drag(inCanvas("first-title"), "dragover"); await drag(inCanvas("first-title"), "drop");
    assert.deepEqual([...inCanvas("first").children].map((item) => item.dataset.nwNode), ["first-title", "intro", "first-body"], "見出しは先頭のまま、その直後に入る");

    inCanvas("second").getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 });
    await drag(inCanvas("intro"), "dragstart"); await drag(inCanvas("second"), "dragover", 50); await drag(inCanvas("second"), "drop", 50);
    assert.deepEqual([...inCanvas("second").children].map((item) => item.dataset.nwNode), ["second-title", "second-text", "intro"]);
    assert.equal(inCanvas("second").open, true, "入れた要素を選んだままなので、移動先も開く");
  } finally { await app.cleanup(); }
});

test("行の文字を変えずに編集を終えても、未保存の変更を作らない", async () => {
  const app = await setup(faq());
  try {
    await fire(byText("友達と行けますか？"), "click"); await fire(byText("友達と行けますか？"), "dblclick");
    await key(byText("友達と行けますか？"), "Escape");
    assert.equal(button("下書き保存").disabled, true);
    await clickLayer("answer");
    assert.ok([...right().querySelectorAll("label span")].some((item) => item.textContent === "1行目の回答"), "レイヤーで選んでも、選んでいた行の値を編集する");
  } finally { await app.cleanup(); }
});

test("行の値が改行で終わっていても、別の文字を直しただけでは末尾の改行を消さない", async () => {
  const source = faq(); source.body[0].itemList.rows[1].values.a = "不要です。\n";
  const app = await setup(source);
  try {
    await fire(byText("予約は必要ですか？"), "click");
    const answer = byText("不要です。"); await fire(answer, "dblclick"); beginEditing(answer);
    assert.equal(answer.lastChild.nodeName, "BR"); answer.firstChild.data = "いりません。";
    await key(answer, "Escape"); await click(button("下書き保存"));
    assert.equal(app.saves.at(-1).body[0].itemList.rows[1].values.a, "いりません。\n");
  } finally { await app.cleanup(); }
});

test("contenteditable の改行を行の値の改行に直す", () => {
  const read = (html) => { const root = document.createElement("p"); root.innerHTML = html; return readEditableText(root); };
  assert.equal(read("一行目<br>二行目"), "一行目\n二行目");
  assert.equal(read("一行目<br><br>"), "一行目\n");
  assert.equal(read("一行目<div>二行目</div>"), "一行目\n二行目");
  assert.equal(read("a&nbsp;b"), "a b");
  assert.equal(read("<br>"), "");
  assert.equal(read('回答<br data-nw-node="line">'), "回答\n", "元の値の末尾の改行は残す");
  assert.equal(read('回答<br data-nw-node="line"><br>'), "回答\n");
});

test("open はトグルだけに設定でき、false では属性を残さない", () => {
  const opened = editDocument(plain(), { type: "booleanAttribute", path: [1], name: "open", value: true });
  assert.deepEqual(opened.body[1].attrs, { open: true });
  assert.equal(editDocument(opened, { type: "booleanAttribute", path: [1], name: "open", value: false }).body[1].attrs, undefined);
  assert.deepEqual(editDocumentById(plain(), { type: "booleanAttribute", nodeId: "second", name: "open", value: true }).body[2].attrs, { open: true });
  assert.throws(() => editDocument(plain(), { type: "booleanAttribute", path: [0], name: "open", value: true }), /切り替えられない/u);
});
