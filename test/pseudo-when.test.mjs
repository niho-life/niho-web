import assert from "node:assert/strict";
import { test } from "node:test";
import { collectAssetReferences } from "../dist/assets.js";
import { generatePageCss, nodeClassNames, pageScopeKey, parsePageDocument } from "@niho/web/core";
import { renderPageToHtml } from "@niho/web/server";
import { editDocumentById } from "@niho/web/editor-model";
import { cssForDocument } from "../dist/css.js";

const document = (body) => ({ schemaVersion: 1, siteId: "demo", pageId: "pseudo", locale: "ja-JP", revision: 1, title: "擬似要素", tokens: {}, body });
const element = (id, tag = "div", children = [], style) => ({ type: "element", id, tag, ...(style ? { style } : {}), children });
const text = (value) => ({ type: "text", text: value });

test("擬似要素と拡張状態を公開・キャンバスの本来の pseudo selector へ出す", () => {
  const bookmark = element("bookmark", "button", [text("保存")], {
    base: { position: "relative" },
    states: { hover: { backgroundColor: "#112233", padding: 12 }, focusWithin: { color: "#223344" }, disabled: { opacity: 0.5 } },
    pseudo: {
      before: { content: "", base: { position: "absolute", left: 0, top: 0, width: 2, height: "100%", backgroundColor: "#cc3300" } },
      after: { content: "×", base: { position: "absolute", right: 0, color: "#ffffff", backgroundImage: ["repeating-linear-gradient(45deg,#000 0,#000 1px,transparent 1px,transparent 3px)"] }, responsive: [{ minWidth: 768, declarations: { right: 8 } }], states: { hover: { color: "#ff0000" } } }
    }
  }); bookmark.attrs = { type: "button" };
  const form = element("controls", "form", [bookmark]); form.attrs = { name: "controls", "aria-label": "controls" };
  const input = document([form]);
  const parsed = parsePageDocument(input), selector = `[data-nw-key="${pageScopeKey(parsed)}"] .${nodeClassNames(parsed).get("bookmark")}.${nodeClassNames(parsed).get("bookmark")}`;
  const published = generatePageCss(parsed), canvas = cssForDocument(parsed, {}, { inlineStyleValues: true });
  assert.ok(published.includes(`${selector}::before`));
  assert.ok(canvas.includes(`[data-nw-key="${pageScopeKey(parsed)}"] [data-nw-owner="${pageScopeKey(parsed)}"][data-nw-node="bookmark"]::before`));
  for (const css of [published, canvas]) { assert.ok(css.includes("content:\"×\";")); assert.ok(css.includes(":focus-within{")); assert.ok(css.includes(":disabled{")); }
  assert.ok(published.includes(`@media (hover:hover){${selector}:hover{background-color:#112233;padding:12px;}}`));
  assert.ok(published.includes(`${selector}::before{content:\"\";`));
  assert.ok(published.includes(`${selector}:hover::after{color:#ff0000;}`));
  assert.ok(published.includes("repeating-linear-gradient"));
});

test("pseudo は ul・details・picture・flex の内容モデルと子の数を変えない", () => {
  const decoration = { pseudo: { before: { content: "", base: { color: "#123456" } }, after: { content: "飾り", base: { position: "absolute" } } } };
  const input = document([
    element("list", "ul", [element("item", "li", [text("項目")])], decoration),
    element("details", "details", [element("summary", "summary", [text("詳細")]), element("body", "div", [text("本文")])], decoration),
    element("picture", "picture", [
      { type: "element", id: "source", tag: "source", attrs: { srcSet: "/a.webp", type: "image/webp" }, children: [] },
      { type: "element", id: "image", tag: "img", attrs: { src: "/a.jpg", alt: "写真" }, children: [] }
    ], decoration),
    element("flex", "div", [element("one"), element("two")], { base: { display: "flex" }, ...decoration })
  ]);
  const parsed = parsePageDocument(input), counts = parsed.body.map((node) => node.children.length);
  assert.deepEqual(counts, [1, 2, 2, 2]);
  const html = renderPageToHtml(parsed);
  assert.equal((html.match(/data-nw-node="item"/g) ?? []).length, 1);
  assert.ok(/<details[^>]*><summary/u.test(html));
  assert.ok(html.indexOf("<picture") < html.indexOf("<source") && html.indexOf("<source") < html.indexOf("<img"));
  assert.equal((html.match(/data-nw-node="(?:one|two)"/g) ?? []).length, 2);
  const invalid = structuredClone(input); invalid.body[2].children[1].style = decoration;
  assert.throws(() => parsePageDocument(invalid), /void elements cannot have pseudo layers/u);
});

test("pseudo・擬似要素の状態・when の背景素材を公開用の参照に含める", () => {
  const asset = (id) => ({ asset: { provider: "uploads", id } });
  const input = document([element("target", "div", [], {
    pseudo: { after: { content: "", base: { backgroundImage: [asset("base"), "linear-gradient(red, blue)"] },
      responsive: [{ minWidth: 768, declarations: { backgroundImage: asset("wide") } }],
      states: { focus: { backgroundImage: asset("focus") } } } },
    when: [{ node: "target", attr: { name: "data-active" }, pseudo: "after", declarations: { backgroundImage: asset("when") } }]
  })]);
  const references = collectAssetReferences(parsePageDocument(input));
  assert.deepEqual(references.map(({ reference }) => reference.id).sort(), ["base", "focus", "when", "wide"]);
  assert.ok(references.some(({ reference, breakpoint }) => reference.id === "wide" && breakpoint === 768));
});

test("ノードの状態と擬似要素の無い when では、背景画像と背景画像フィルターを拒否する", () => {
  // 状態・when の規則では、背景画像フィルターが要素全体（文字・画像を含む）の filter: になってしまう。
  const asset = { asset: { provider: "uploads", id: "hover" } };
  for (const declarations of [{ backgroundFilter: "grayscale(1)" }, { backgroundImage: asset }, { backgroundImage: ["linear-gradient(red, blue)"] }]) {
    const states = document([element("target", "div", [], { base: { backgroundImage: asset }, states: { hover: declarations } })]);
    assert.throws(() => parsePageDocument(states), /cannot use background images or background filters/u, JSON.stringify(declarations));
    const when = document([element("target", "div", [], { when: [{ node: "target", attr: { name: "data-active" }, declarations }] })]);
    assert.throws(() => parsePageDocument(when), /cannot use background images or background filters/u, JSON.stringify(declarations));
  }
  // 擬似要素の層は、base と同じくその擬似要素に掛かるので従来どおり受け付ける。
  const pseudo = document([element("target", "div", [], {
    pseudo: { after: { content: "", base: { backgroundImage: asset }, states: { hover: { backgroundFilter: "grayscale(1)", backgroundImage: asset } } } },
    when: [{ node: "target", attr: { name: "data-active" }, pseudo: "after", declarations: { backgroundFilter: "sepia(0.5)" } }]
  })]);
  assert.doesNotThrow(() => parsePageDocument(pseudo));
});

test("背景フィルターと before の競合を拒否し after は許可する", () => {
  const style = { base: { backgroundFilter: "sepia(0.2)" }, pseudo: { before: { content: "" } } };
  assert.throws(() => parsePageDocument(document([element("target", "div", [], style)])), /reserved for the background filter/u);
  style.pseudo = { after: { content: "" } };
  assert.doesNotThrow(() => parsePageDocument(document([element("target", "div", [], style)])));
});

test("when は最小共通祖先と一意 class を使い、隣の組を巻き込まない", () => {
  const form = element("form", "form", [
    element("row-a", "div", [
      { type: "element", id: "check-a", tag: "input", attrs: { id: "a", type: "checkbox", name: "a", "aria-label": "A" }, children: [] },
      element("box-a", "span", [], { pseudo: { after: { content: "", base: { opacity: 0 } } }, when: [{ node: "check-a", state: "checked", pseudo: "after", declarations: { opacity: 1, backgroundColor: "#008800" } }] })
    ]),
    element("row-b", "div", [
      { type: "element", id: "check-b", tag: "input", attrs: { id: "b", type: "checkbox", name: "b", "aria-label": "B" }, children: [] },
      element("box-b", "span", [], { pseudo: { after: { content: "", base: { opacity: 0 } } } })
    ])
  ], undefined);
  form.attrs = { name: "checks", "aria-label": "checks" };
  const parsed = parsePageDocument(document([form])), css = generatePageCss(parsed), names = nodeClassNames(parsed), scope = `[data-nw-key="${pageScopeKey(parsed)}"]`;
  const expected = `${scope} .${names.get("row-a")}.${names.get("row-a")}:has(.${names.get("check-a")}:checked) .${names.get("box-a")}::after{background-color:#008800;opacity:1;}`;
  assert.ok(css.includes(expected), css);
  assert.ok(!css.includes(`:has(.${names.get("check-a")}:checked) .${names.get("box-b")}`));
  const self = structuredClone(parsed); self.body[0].style = { when: [{ node: "form", attr: { name: "data-tone", equals: "dark" }, declarations: { color: "#ffffff" } }] };
  assert.ok(generatePageCss(self).includes(`${scope} .${names.get("form")}.${names.get("form")}[data-tone="dark"]{color:#ffffff;}`));
});

test("when の参照整合性と編集操作は pseudo・when を保って往復する", () => {
  const trigger = element("trigger", "a", [text("切替")]); trigger.attrs = { href: "/toggle" };
  const input = parsePageDocument(document([trigger, element("target", "div", [], {
    pseudo: { before: { content: "", base: { left: 0, color: "#111111" } } },
    when: [{ node: "trigger", state: "hover", declarations: { color: "#222222", left: 4 } }]
  })]));
  let next = editDocumentById(input, { type: "pseudoStyle", nodeId: "target", pseudo: "before", breakpoint: "base", property: "left", value: 12 });
  next = editDocumentById(next, { type: "whenStyle", nodeId: "target", index: 0, property: "color", value: "#333333" });
  assert.equal(next.body[1].style.pseudo.before.base.left, 12);
  assert.deepEqual(next.body[1].style.when, [{ node: "trigger", state: "hover", declarations: { color: "#333333", left: 4 } }]);
  assert.deepEqual(parsePageDocument(next), next);
  assert.throws(() => editDocumentById(next, { type: "remove", nodeId: "trigger" }), /conditional style target does not exist/u);
  next = editDocumentById(next, { type: "removeWhen", nodeId: "target", index: 0 });
  assert.equal(next.body[1].style.when, undefined);
});
