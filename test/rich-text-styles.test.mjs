import assert from "node:assert/strict";
import { test } from "node:test";
import { generatePageCss, parsePageDocument } from "@niho/web/core";
import { canvasNodeStyleValues, sameCanvasCssShape } from "../dist/css.js";
import { editDocumentById } from "../dist/editor-model.js";
import { parsePageOperation } from "../dist/editing-page-operations.js";
import { breakpointUsageCount, editorTiers, tokenUsage } from "../dist/style-model.js";
import { diffDocuments } from "../dist/history.js";
import { richTextOperations, richTextTargetIds } from "../dist/rich-text-style-panel.js";
import { publicNodeSelector } from "./public-selector.mjs";

// CMS の本文を入れる要素の「本文の要素」の見た目（style.richText）。値は記事テンプレートの移行元の指定に近い架空の値。
const paragraph = (id, text, style) => ({ type: "element", id, tag: "p", ...(style ? { style } : {}), children: [{ type: "text", text }] });
const body = (style, tag = "div") => ({ type: "element", id: "article-body", tag, style, children: [paragraph("lead", "本文", { base: { fontSize: 12 } })] });
const doc = (...nodes) => ({ schemaVersion: 1, siteId: "s", pageId: "p", locale: "ja", revision: 1, title: "記事", tokens: { accent: { type: "color", value: "#63a109" } }, body: nodes });
const richText = {
  p: { base: { fontSize: 16, lineHeight: 2, marginTop: 20, marginBottom: 15 }, responsive: [{ minWidth: 481, declarations: { fontSize: 18 } }] },
  h2: { base: { backgroundColor: "#ecf9da", borderLeftWidth: 5, borderLeftStyle: "solid", borderLeftColor: { token: "accent" }, paddingLeft: 15 } },
  li: { base: { paddingTop: 5, paddingBottom: 5 } },
  a: { base: { color: { token: "accent" } } },
  img: { base: { borderRadius: 24 } }
};

test("only the elements that receive a CMS body accept rich text styles, with the node style allowlist", () => {
  for (const tag of ["div", "section", "article"]) assert.ok(parsePageDocument(doc(body({ richText }, tag))).body[0].style.richText.p, tag);
  assert.throws(() => parsePageDocument(doc(paragraph("x", "本文", { richText: { p: { base: { fontSize: 16 } } } }))), /rich text styles require a div, section or article element/u);
  assert.throws(() => parsePageDocument(doc(body({ richText: { table: { base: { fontSize: 16 } } } }))), /style\.richText: unknown field/u);
  // 本文の要素は base / responsive だけ。状態・登場・文字スタイルは持てない。
  assert.throws(() => parsePageDocument(doc(body({ richText: { p: { base: { fontSize: 16 }, states: { hover: { color: "#000000" } } } } }))), /style\.richText\.p: unknown field/u);
  assert.throws(() => parsePageDocument(doc(body({ richText: { p: { base: { fontSize: "javascript:alert(1)" } } } }))), /style\.richText\.p\.base/u);
  assert.throws(() => parsePageDocument(doc(body({ richText: { a: { base: { color: { token: "missing" } } } } }))), /style\.richText\.a\.base/u);
  // 背景画像は素材の参照になり、背景画像フィルターは本文の要素全体に掛かるため、本文の要素では持てない。
  assert.throws(() => parsePageDocument(doc(body({ richText: { p: { base: { backgroundImage: { asset: { provider: "library", id: "photo-1" } } } } } }))), /style\.richText\.p\.base\.backgroundImage/u);
  assert.throws(() => parsePageDocument(doc(body({ richText: { h2: { base: {}, responsive: [{ minWidth: 768, declarations: { backgroundFilter: "grayscale(1)" } }] } } }))), /style\.richText\.h2\.responsive\[0\]\.declarations\.backgroundFilter/u);
});

test("widths that only rich text parts use are editor tiers and count as used", () => {
  const document = parsePageDocument(doc(body({ richText: { p: { base: { fontSize: 16 }, responsive: [{ minWidth: 1234, declarations: { fontSize: 18 } }] } } })));
  assert.ok(editorTiers(document).some(({ key }) => key === 1234), "the width can be chosen to see and change the part");
  assert.equal(breakpointUsageCount(document, 1234), 1);
});

test("rich text parts become child rules that lose to the body element's own styles", () => {
  const page = parsePageDocument(doc(body({ base: { display: "flex" }, richText })));
  const css = generatePageCss(page);
  const node = (id) => publicNodeSelector(page, id);
  const box = node("article-body");
  for (const rule of [
    `${box}>:where(p){font-size:16px;line-height:2;margin-bottom:15px;margin-top:20px;}`,
    `@media (min-width:481px){${box}>:where(p){font-size:18px;}}`,
    `${box}>:where(h2){background-color:#ecf9da;border-left-color:var(--nw-accent);border-left-style:solid;border-left-width:5px;padding-left:15px;}`,
    // 項目は本文の直下のリストだけ（目次の一覧は含めない）、リンク・画像は中のすべて。
    `${box}>:where(ul,ol)>:where(li){padding-bottom:5px;padding-top:5px;}`,
    `${box} :where(a){color:var(--nw-accent);}`,
    `${box} :where(img){border-radius:24px;}`
  ]) assert.ok(css.includes(rule), rule);
  // 同じ詳細度で、本文の要素自身の規則（子の訪問）が後に出る。
  assert.ok(css.indexOf(`${box}>:where(p){`) < css.indexOf(`${node("lead")}{font-size:12px;}`));
});

test("the editor canvas keeps rich text values in variables and rebuilds the sheet only when parts change", () => {
  const before = parsePageDocument(doc(body({ richText })));
  const values = canvasNodeStyleValues(before.body[0], {});
  assert.equal(values["--nw-Node-article-body-rich-p-base-fontSize"], "16px");
  assert.equal(values["--nw-Node-article-body-rich-p-responsive-481-fontSize"], "18px");
  const valueOnly = editDocumentById(before, { type: "richTextStyle", nodeId: "article-body", part: "p", breakpoint: "base", property: "fontSize", value: 15 });
  assert.equal(sameCanvasCssShape(before, valueOnly), true);
  const newPart = editDocumentById(before, { type: "richTextStyle", nodeId: "article-body", part: "h3", breakpoint: "base", property: "fontSize", value: "1.2rem" });
  assert.equal(sameCanvasCssShape(before, newPart), false);
});

test("the richTextStyle operation sets and clears one declaration through the closed wire parser", () => {
  const start = parsePageDocument(doc(body({ base: { display: "flex" } })));
  const set = parsePageOperation({ type: "richTextStyle", nodeId: "article-body", part: "h3", breakpoint: 481, property: "fontSize", value: "1.2rem" }, "$op");
  const styled = editDocumentById(start, set);
  assert.deepEqual(styled.body[0].style, { base: { display: "flex" }, richText: { h3: { responsive: [{ minWidth: 481, declarations: { fontSize: "1.2rem" } }] } } });
  // 空になった指定は残さない。
  assert.deepEqual(editDocumentById(styled, { ...set, value: undefined }).body[0].style, { base: { display: "flex" } });
  assert.throws(() => parsePageOperation({ ...set, part: "table" }, "$op"), /\$op\.part/u);
  assert.throws(() => parsePageOperation({ ...set, property: "behavior" }, "$op"), /\$op/u);
  assert.throws(() => editDocumentById(parsePageDocument(doc(paragraph("x", "本文"))), { ...set, nodeId: "x" }), /div・section・article/u);
  // 追加する要素の style でも同じ形を受け付ける。
  assert.equal(parsePageOperation({ type: "add", parentId: null, node: { ...body({ richText }), children: [] } }, "$op").node.style.richText.p.base.fontSize, 16);
  assert.throws(() => parsePageOperation({ type: "add", parentId: null, node: { ...body({ richText: { p: { textStyle: "lead" } } }), children: [] } }, "$op"), /richText\.p/u);
});

test("shared colors used by rich text parts are counted and the change shows in the diff", () => {
  const before = parsePageDocument(doc(body({ richText })));
  const usage = tokenUsage(before, "accent").nodes;
  assert.deepEqual(usage.map(({ richText: part, property }) => [part, property]).sort(), [["a", "color"], ["h2", "borderLeftColor"]]);
  const after = editDocumentById(before, { type: "richTextStyle", nodeId: "article-body", part: "p", breakpoint: "base", property: "lineHeight", value: 1.8 });
  const changes = diffDocuments(before, after);
  assert.ok(changes.some(({ path, before: old, after: next }) => path.includes("本文の要素 p") && old.includes("2") && next.includes("1.8")), JSON.stringify(changes));
});

test("inspector edits on a part become richTextStyle operations for that part only", () => {
  const document = parsePageDocument(doc(body({ richText })));
  const operations = richTextOperations(document, [0], "p", { type: "styles", path: [0], breakpoint: "base", values: { fontSize: 17, color: "#4b3123" } });
  const byProperty = (a, b) => a.property < b.property ? -1 : 1;
  assert.deepEqual([...operations].sort(byProperty), [
    { type: "richTextStyle", path: [0], part: "p", breakpoint: "base", property: "color", value: "#4b3123" },
    { type: "richTextStyle", path: [0], part: "p", breakpoint: "base", property: "fontSize", value: 17 }
  ]);
  assert.match(String(richTextOperations(document, [0], "p", { type: "hidden", path: [0], ranges: [] })), /変更できない/u);
  assert.match(String(richTextOperations(parsePageDocument(doc(paragraph("x", "本文"))), [0], "p", { type: "style", path: [0], breakpoint: "base", property: "fontSize", value: 1 })), /見つかりません/u);
  assert.deepEqual([...richTextTargetIds({ siteId: "s", pageId: "p", locale: "ja", lists: [{ templateNodeId: "card", collectionId: "posts", limit: 3,
    fields: [{ nodeId: "card-excerpt", fieldId: "body", target: "rich-text" }] }],
    detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "article-body", fieldId: "body", target: "rich-text" }, { nodeId: "title", fieldId: "title", target: "text" }] } })].sort(),
  ["article-body", "card-excerpt"]);
});
