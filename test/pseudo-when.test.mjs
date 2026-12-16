import assert from "node:assert/strict";
import { test } from "node:test";
import { collectAssetReferences } from "../dist/assets.js";
import { DocumentValidationError, composeSiteFrame, generatePageCss, nodeClassNames, pageScopeKey, parseComponentLibrary, parsePageDocument, parseSiteStylesWithFrame, projectItemLists, resolvePageDocument } from "@niho/web/core";
import { renderPageToHtml } from "@niho/web/server";
import { editDocument, editDocumentById, normalizeNodeFragment } from "@niho/web/editor-model";
import { detachInstance } from "../dist/component-model.js";
import { createEditorNodeClipboard, parseEditorNodeClipboard } from "../dist/editor-fragment.js";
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
  assert.equal(editDocumentById(next, { type: "remove", nodeId: "trigger" }).body[0].style?.when, undefined);
  next = editDocumentById(next, { type: "removeWhen", nodeId: "target", index: 0 });
  assert.equal(next.body[1].style.when, undefined);
});

test("印刷と文字選択の条件付き見た目は公開CSSと編集往復に残る", () => {
  const input = parsePageDocument(document([element("target", "div", [text("文章")], {
    base: { display: "flex" },
    when: [
      { media: "print", declarations: { display: "none" } },
      { media: "selection", declarations: { backgroundColor: "#e4d6c3", color: "#2b2824" } }
    ]
  })]));
  const css = generatePageCss(input), name = nodeClassNames(input).get("target"), selector = `[data-nw-key="${pageScopeKey(input)}"] .${name}.${name}`;
  const canvas = cssForDocument(input, {}, { inlineStyleValues: true }), canvasSelector = `[data-nw-key="${pageScopeKey(input)}"] [data-nw-owner="${pageScopeKey(input)}"][data-nw-node="target"]`;
  assert.ok(css.includes(`@media print{${selector}{display:none;}}`), css);
  assert.ok(css.includes(`${selector}::selection{background-color:#e4d6c3;color:#2b2824;}`), css);
  assert.ok(css.indexOf(`${selector}{display:flex;}`) < css.indexOf(`@media print{${selector}{display:none;}}`), css);
  assert.ok(canvas.includes(`@media print{${canvasSelector}{display:var(--nw-Node-target-when-0-display);}}`), canvas);
  const edited = editDocumentById(input, { type: "whenStyle", nodeId: "target", index: 1, property: "color", value: "#ffffff" });
  assert.deepEqual(edited.body[0].style.when[1], { media: "selection", declarations: { backgroundColor: "#e4d6c3", color: "#ffffff" } });
  assert.deepEqual(parsePageDocument(edited), edited);
  assert.throws(() => parsePageDocument(document([element("invalid", "div", [], {
    when: [{ media: "selection", declarations: { fontSize: "14px" } }]
  })])));
});

const findNode = (nodes, id) => {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = node.children && findNode(node.children, id);
    if (found) return found;
  }
};
const conditional = (node, extra = {}) => ({ node, state: "hover", ...extra, declarations: { color: "#ff0000" } });
const link = (id, label = id) => ({ type: "element", id, tag: "a", attrs: { href: `/${id}` }, children: [text(label)] });

test("共通の枠の when は枠の ID の接頭辞に合わせて付け替える", () => {
  const menu = element("menuBtn", "details", [element("menuSummary", "summary", [text("メニュー")])]);
  const icon = element("menuIcon", "span", [], { pseudo: { after: { content: "+" } }, when: [{ node: "menuBtn", state: "open", pseudo: "after", declarations: { opacity: 0.5 } }] });
  const { frame } = parseSiteStylesWithFrame({ frame: { "ja-JP": { header: [menu, icon], footer: [] } } });
  const composed = parsePageDocument(composeSiteFrame(document([element("menuBtn", "p", [text("本文の同名の要素")])]), frame));
  const header = composed.body[0].children, [composedMenu, composedIcon] = header;
  assert.notEqual(composedMenu.id, "menuBtn");
  assert.deepEqual(composedIcon.style.when.map(({ node }) => node), [composedMenu.id]);
  const names = nodeClassNames(composed);
  assert.ok(generatePageCss(composed).includes(`:has(.${names.get(composedMenu.id)}[open]) .${names.get(composedIcon.id)}::after{opacity:0.5;}`));
});

test("一覧の行の when は同じ行の要素へ付け替え、一覧の外からテンプレートの中は指せない", () => {
  const list = (outside) => document([{ type: "element", id: "cards", tag: "ul", itemList: {
    fields: [{ id: "title", label: "タイトル", kind: "text", binding: "card-link" }],
    rows: [{ id: "first", values: { title: "一件目" } }, { id: "second", values: { title: "二件目" } }]
  }, children: [{ type: "element", id: "card", tag: "li", children: [
    link("card-link", "見出し"),
    element("card-mark", "span", [], { when: [conditional("card-link"), conditional("outside")] })
  ] }] }, element("outside", "div", [], outside ? { when: [conditional("card-link")] } : undefined)]);
  const projected = projectItemLists(parsePageDocument(list(false))).document;
  const rows = projected.body[0].children;
  assert.equal(rows.length, 2);
  for (const row of rows) {
    const [rowLink, mark] = row.children;
    assert.notEqual(rowLink.id, "card-link");
    assert.deepEqual(mark.style.when.map(({ node }) => node), [rowLink.id, "outside"]);
  }
  assert.doesNotThrow(() => parsePageDocument(projected));
  assert.throws(() => parsePageDocument(list(true)), (error) => error instanceof DocumentValidationError && /static list template/u.test(error.message));
});

const whenLibrary = () => parseComponentLibrary({ schemaVersion: 1, siteId: "demo", revision: 1, tokens: {}, components: [{
  id: "chip", name: "チップ", kind: "part", version: 1,
  root: { type: "element", id: "n1", tag: "div", style: { when: [{ node: "n1", attr: { name: "data-active" }, declarations: { color: "#00aa00" } }] }, children: [
    link("n2", "部品のリンク"),
    element("n3", "span", [], { when: [conditional("n2")] })
  ] }
}, {
  id: "pair", name: "組", kind: "part", version: 1,
  root: { type: "element", id: "n1", tag: "div", children: [link("n2", "外側のリンク"), { type: "instance", id: "n3", component: "chip", style: { when: [conditional("n2")] } }] }
}] });

test("部品の展開では部品の定義の when だけを付け替え、インスタンスの上書きはページのノードを指したままにする", () => {
  const components = whenLibrary();
  const page = parsePageDocument(document([link("n2", "ページのリンク"),
    { type: "instance", id: "i1", component: "chip", style: { when: [conditional("n2")] } }]), {}, { components });
  const resolved = resolvePageDocument(page, components).document;
  const root = findNode(resolved.body, "i1");
  assert.deepEqual(root.style.when.map(({ node }) => node), ["i1", "n2"]);
  assert.deepEqual(findNode(resolved.body, "i1--n3").style.when.map(({ node }) => node), ["i1--n2"]);
  const nested = resolvePageDocument(parsePageDocument(document([{ type: "instance", id: "i2", component: "pair" }]), {}, { components }), components).document;
  assert.deepEqual(findNode(nested.body, "i2--n3").style.when.map(({ node }) => node), ["i2--n3", "i2--n2"], "入れ子の部品の上書きは外側の部品のノードを指す");
  assert.deepEqual(findNode(nested.body, "i2--n3--n3").style.when.map(({ node }) => node), ["i2--n3--n2"]);
});

test("部品の切り離しは when を切り離した後の ID へ付け替える", () => {
  const components = whenLibrary();
  const page = parsePageDocument(document([link("n2", "ページのリンク"),
    { type: "instance", id: "i1", component: "chip", style: { when: [conditional("n2")] } }]), {}, { components });
  const detached = detachInstance(page, [1], components);
  const root = detached.body[1];
  assert.equal(root.id, "i1");
  assert.deepEqual(root.style.when.map(({ node }) => node), ["i1", "n2"]);
  const [innerLink, mark] = root.children;
  assert.equal(innerLink.id, "n2_copy1");
  assert.deepEqual(mark.style.when.map(({ node }) => node), ["n2_copy1"]);
});

test("ノードを削除すると、そのノードを指す when も一緒に外す", () => {
  const trigger = link("trigger", "切替");
  const pair = element("pair", "div", [link("inner", "内側")]);
  const input = parsePageDocument(document([trigger, pair, element("target", "div", [], {
    when: [conditional("trigger"), conditional("inner"), { node: "target", attr: { name: "data-open" }, declarations: { color: "#00ff00" } }]
  })]));
  const removed = editDocumentById(input, { type: "remove", nodeId: "trigger" });
  assert.deepEqual(removed.body[1].style.when.map(({ node }) => node), ["inner", "target"]);
  const both = editDocumentById(removed, { type: "remove", nodeId: "pair" });
  assert.deepEqual(both.body[0].style.when.map(({ node }) => node), ["target"]);
  const none = editDocumentById(both, { type: "removeWhen", nodeId: "target", index: 0 });
  assert.equal(none.body[0].style?.when, undefined);
  assert.deepEqual(input.body[2].style.when.length, 3, "元の文書（取り消し先）は変えない");
});

test("複製と同じ文書への貼り付けは断片の外を指す when を保ち、別の文書や参照先が無いときは外す", () => {
  const source = parsePageDocument(document([link("trigger", "切替"), element("main", "div", [element("card", "div", [link("inside", "内側"),
    element("mark", "span", [], { when: [conditional("trigger"), conditional("inside")] })])])]));
  const duplicated = editDocumentById(source, { type: "duplicate", nodeId: "card" });
  const copy = duplicated.body[1].children[1];
  assert.equal(copy.id, "card_copy1");
  assert.deepEqual(copy.children[1].style.when.map(({ node }) => node), ["trigger", "inside_copy1"]);
  const fragment = [findNode(source.body, "card")];
  const samePage = normalizeNodeFragment(fragment, source, { sameDocument: true });
  assert.deepEqual(samePage[0].children[1].style.when.map(({ node }) => node), ["trigger", "inside_copy1"]);
  const other = parsePageDocument({ ...document([link("trigger", "別ページの同名の要素")]), pageId: "other" });
  const pasted = normalizeNodeFragment(fragment, other);
  assert.deepEqual(pasted[0].children[1].style.when.map(({ node }) => node), ["inside_copy1"]);
  const clipboard = parseEditorNodeClipboard(JSON.parse(JSON.stringify(createEditorNodeClipboard("demo", fragment, "page:pseudo:ja-JP"))));
  assert.equal(clipboard.source, "page:pseudo:ja-JP");
  assert.equal(createEditorNodeClipboard("demo", fragment).source, undefined);
  assert.throws(() => parseEditorNodeClipboard({ ...clipboard, source: 1 }), /コピー形式/u);
  const withoutTrigger = editDocumentById(source, { type: "remove", nodeId: "trigger" });
  const orphan = [findNode(source.body, "card")];
  assert.deepEqual(normalizeNodeFragment(orphan, withoutTrigger, { sameDocument: true })[0].children[1].style.when.map(({ node }) => node), ["inside_copy1"]);
});

test("素材の置換は使用箇所の収集と同じく pseudo・when の背景も置き換える", () => {
  const sea = { provider: "uploads", id: "sea" }, wave = { provider: "uploads", id: "wave" };
  const input = parsePageDocument(document([element("hero", "div", [], {
    pseudo: { after: { content: "", base: { backgroundImage: [{ asset: sea }, "linear-gradient(red, blue)"] },
      responsive: [{ minWidth: 768, declarations: { backgroundImage: { asset: sea } } }], states: { focus: { backgroundImage: { asset: sea } } } } },
    when: [{ node: "hero", attr: { name: "data-active" }, pseudo: "after", declarations: { backgroundImage: { asset: sea } } }]
  })]));
  assert.equal(collectAssetReferences(input).filter(({ reference }) => reference.id === "sea").length, 4);
  const next = editDocument(input, { type: "replaceAsset", from: sea, to: wave });
  assert.deepEqual(collectAssetReferences(next).map(({ reference }) => reference.id), ["wave", "wave", "wave", "wave"]);
});
