import assert from "node:assert/strict";
import { publicNodeSelector } from "./public-selector.mjs";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertPersistableStyles, DocumentValidationError, generatePageCss, pageScopeKey, parsePageDocument } from "@niho/web/core";
import { renderPageToHtml } from "@niho/web/server";

const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));
const doc = () => structuredClone(fixture);
const reject = (input) => assert.throws(() => assertPersistableStyles(parsePageDocument(input)), DocumentValidationError);
const withStyles = () => {
  const input = doc();
  input.tokens.brand = { type: "color", value: "#195640", label: "メイン" };
  input.tokens.title = { type: "length", value: "2rem" };
  input.textStyles = {
    heading: { label: "見出し", base: { fontSize: 24, fontWeight: 700, lineHeight: 1.3 }, responsive: [{ minWidth: 768, declarations: { fontSize: { token: "title" } } }] },
    body: { base: { fontSize: 16, lineHeight: 1.6 } },
    unused: { label: "未使用", base: { fontSize: 40 } }
  };
  input.body[0].children[0].style = { textStyle: "heading" };
  input.body[0].children[1].style = { textStyle: "heading", base: { fontSize: 18 } };
  input.body[0].children[2].style = { textStyle: "body" };
  return input;
};

test("old documents keep the same output shape and CSS", () => {
  const input = doc(), result = parsePageDocument(input);
  assert.equal(Object.hasOwn(result, "textStyles"), false);
  assert.ok(Object.values(result.tokens).every((token) => !Object.hasOwn(token, "label")));
  assert.equal(JSON.stringify(result), JSON.stringify(input));
  const scope = pageScopeKey(input);
  assert.equal(generatePageCss(input), [
    `[data-nw-key="${scope}"]{box-sizing:border-box;--nw-bodyFont:sans-serif;--nw-ink:#172d25;--nw-space:1.5rem;}`,
    `[data-nw-key="${scope}"] [data-nw-node][data-nw-node]{box-sizing:border-box;}`,
    `${publicNodeSelector(input, "hero")}{color:var(--nw-ink);display:flex;flex-direction:column;font-family:var(--nw-bodyFont);gap:16px;padding:var(--nw-space);}`,
    `@media (min-width:768px){${publicNodeSelector(input, "hero")}{margin:0 auto;max-width:64rem;}}`
  ].join("\n"));
});

test("token labels are optional display names with closed validation", () => {
  const input = doc(); input.tokens.ink.label = "  文字の色  ";
  assert.equal(parsePageDocument(input).tokens.ink.label, "  文字の色  ");
  for (const label of ["", "   ", "a".repeat(61), "改\n行", "tab\there", 3, null]) { const copy = doc(); copy.tokens.ink.label = label; reject(copy); }
  const unknown = doc(); unknown.tokens.ink.description = "x"; reject(unknown);
});

test("text styles validate names, properties, tokens and responsive rules", () => {
  const input = withStyles(), result = parsePageDocument(input);
  assert.deepEqual(result.textStyles, input.textStyles);
  assert.equal(result.body[0].children[0].style.textStyle, "heading");
  const cases = [
    (copy) => { copy.body[0].children[0].style.textStyle = "missing"; },
    (copy) => { copy.body[0].children[0].style.textStyle = 1; },
    (copy) => { copy.textStyles.heading.base.color = "#ff0000"; },
    (copy) => { copy.textStyles.heading.base.width = 10; },
    (copy) => { copy.textStyles.heading.base.fontSize = { token: "brand" }; },
    (copy) => { copy.textStyles.heading.base.fontSize = { token: "nothing" }; },
    (copy) => { copy.textStyles.heading.base.fontSize = "1rem;color:red"; },
    (copy) => { delete copy.textStyles.heading.base; },
    (copy) => { copy.textStyles.heading.extra = true; },
    (copy) => { copy.textStyles.heading.label = ""; },
    (copy) => { copy.textStyles.Heading = copy.textStyles.heading; },
    (copy) => { copy.textStyles["1st"] = { base: {} }; },
    (copy) => { copy.textStyles.heading.responsive = [{ minWidth: 100, declarations: {} }]; },
    (copy) => { copy.textStyles.heading.responsive = [{ minWidth: 1024, declarations: {} }, { minWidth: 768, declarations: {} }]; },
    (copy) => { copy.textStyles.heading.responsive = [{ minWidth: 768, declarations: {} }, { minWidth: 768, declarations: {} }]; },
    (copy) => { copy.textStyles.heading.responsive = Array.from({ length: 13 }, (_, index) => ({ minWidth: 400 + index, declarations: {} })); },
    (copy) => { copy.textStyles.heading.responsive[0].declarations.color = "red"; },
    (copy) => { copy.textStyles = []; },
    (copy) => { for (let index = 0; index < 65; index++) copy.textStyles[`s${index}`] = { base: {} }; },
    (copy) => { copy.textStyles = JSON.parse('{"__proto__":{"base":{}}}'); }
  ];
  for (const mutate of cases) { const copy = withStyles(); mutate(copy); reject(copy); }
  const component = withStyles();
  component.body.push({ type: "component", id: "notice", block: "Notice", props: {}, style: { textStyle: "body" } });
  assert.equal(parsePageDocument(component, { Notice: { props: {} } }).body.at(-1).style.textStyle, "body");
});

test("text appearance properties accept CSS grammar and reject incompatible tokens", () => {
  const input = doc();
  input.body[0].style.base = { ...input.body[0].style.base, fontStyle: "italic", textDecorationLine: "line-through" };
  const css = generatePageCss(input);
  for (const part of ["font-style:italic;", "text-decoration-line:line-through;"]) assert.ok(css.includes(part), part);
  for (const [property, value] of [["fontStyle", "invalid"], ["textDecorationLine", "none underline"], ["fontStyle", { token: "space" }], ["textDecorationLine", "none;color:red"]]) {
    const copy = doc(); copy.body[0].style.base[property] = value; reject(copy);
  }
});

test("native layout additions serialize as a closed style vocabulary", () => {
  const input = doc();
  input.body[0].style.base = { ...input.body[0].style.base, alignContent: "space-between", borderTopStyle: "solid", borderRightStyle: "dashed", borderBottomStyle: "dotted", borderLeftStyle: "double",
    borderTopColor: "#112233", borderRightColor: "transparent", borderBottomColor: "#010203", borderLeftColor: "#abcdef", overflowWrap: "anywhere", wordBreak: "break-word" };
  const css = generatePageCss(input);
  for (const part of ["align-content:space-between;", "border-top-style:solid;", "border-right-style:dashed;", "border-bottom-style:dotted;", "border-left-style:double;", "border-top-color:#112233;", "overflow-wrap:anywhere;", "word-break:break-word;"]) assert.ok(css.includes(part), part);
  for (const [property, value] of [["alignContent", "invalid"], ["borderTopStyle", "invalid"], ["borderLeftColor", "red;display:none"], ["overflowWrap", "normal anywhere"], ["wordBreak", "invalid"]]) {
    const copy = doc(); copy.body[0].style.base[property] = value; reject(copy);
  }
});

test("list markers and inline image alignment survive document validation and scoped CSS", () => {
  const input = doc();
  input.body[0].children.push({ type: "element", id: "list", tag: "ol", style: { base: { listStyleType: "decimal", listStylePosition: "outside" }, responsive: [{ minWidth: 768, declarations: { listStylePosition: "inside" } }] }, children: [
    { type: "element", id: "item", tag: "li", children: [{ type: "text", text: "項目" }] }
  ] });
  input.body[0].children.push({ type: "element", id: "photo", tag: "img", attrs: { src: "/photo.png", alt: "写真" }, style: { base: { verticalAlign: "bottom" }, responsive: [{ minWidth: 768, declarations: { verticalAlign: -2 } }] }, children: [] });
  const parsed = parsePageDocument(input), css = generatePageCss(parsed);
  for (const fragment of ["list-style-type:decimal;", "list-style-position:outside;", "list-style-position:inside;", "vertical-align:bottom;", "vertical-align:-2px;"]) assert.ok(css.includes(fragment), fragment);
  assert.ok(renderPageToHtml(parsed).includes("<ol"));
  for (const [property, value] of [["listStyleType", "url(https://example.test/a.svg)"], ["listStyleType", "decimal;color:red"], ["listStylePosition", "inside outside"], ["verticalAlign", "10001px"]]) {
    const copy = doc(); copy.body[0].style.base[property] = value; reject(copy);
  }
});

test("home-native visual properties remain declarative and reject CSS injection", () => {
  const input = doc();
  input.body[0].style.base = {
    ...input.body[0].style.base,
    backgroundImage: "none",
    display: "contents",
    writingMode: "vertical-rl",
    boxShadow: "rgba(0, 0, 0, 0.25) 0px 1px 3px inset",
    textShadow: "#112233 1px 2px 0px",
    outlineOffset: "-2px",
    backgroundFilter: "grayscale(0.2) sepia(0.1)"
  };
  const css = generatePageCss(input);
  for (const part of ["background-image:none;", "filter:grayscale(0.2) sepia(0.1);", "::before{content:\"\";position:absolute", "display:contents;", "writing-mode:vertical-rl;", "box-shadow:rgba(0, 0, 0, 0.25) 0px 1px 3px inset;", "text-shadow:#112233 1px 2px 0px;", "outline-offset:-2px;"]) assert.ok(css.includes(part), part);
  assert.equal(/\[data-nw-node="hero"\]\{[^}]*filter:/.test(css), false, "background filter never affects foreground content");
  for (const [property, value] of [
    ["backgroundImage", "url(https://example.com/x)"],
    ["writingMode", "vertical-rl;display:none"],
    ["boxShadow", "0 0 1px red;position:fixed"],
    ["boxShadow", "0 0 1px url(x)"],
    ["textShadow", "1px"],
    ["outlineOffset", "invalid"],
    ["backgroundFilter", "blur(20px)"],
    ["backgroundFilter", "saturate(3)"],
    ["backgroundFilter", "grayscale(0.2);color:red"]
  ]) {
    const copy = doc(); copy.body[0].style.base[property] = value; reject(copy);
  }
});

test("numeric words in font family names remain valid CSS for both literal and token fonts", () => {
  const input = doc();
  input.tokens.icons = { type: "fontFamily", value: "Font Awesome 6 Brands, sans-serif" };
  input.body[0].style.base.fontFamily = "Font Awesome 6 Brands";
  const css = generatePageCss(input);
  assert.ok(css.includes('font-family:"Font Awesome 6 Brands";'));
  assert.ok(css.includes('--nw-icons:"Font Awesome 6 Brands", sans-serif;'));
});

test("oversized lengths and stacking orders are rejected at unit specific limits", () => {
  const accept = (declarations) => { const copy = doc(); copy.body[0].style.base = declarations; assert.doesNotThrow(() => parsePageDocument(copy), JSON.stringify(declarations)); };
  const deny = (declarations) => { const copy = doc(); copy.body[0].style.base = declarations; reject(copy); };
  for (const declarations of [{ width: "10000px" }, { width: 10000 }, { marginTop: -10000 }, { width: "1000rem" }, { fontSize: "1000em" }, { width: "1000ch" },
    { width: "1000%" }, { height: "1000vh" }, { height: "1000dvh" }, { width: "1000vw" }, { width: "1000vmin" }, { width: "1000vmax" }, { marginLeft: "-1000rem" }, { zIndex: 9999 }, { zIndex: -9999 }, { zIndex: "auto" }]) accept(declarations);
  for (const declarations of [{ width: "10001px" }, { width: 10001 }, { marginTop: -10001 }, { width: "1001rem" }, { fontSize: "1000.5em" }, { width: "1001%" },
    { height: "1001vh" }, { height: "1001dvh" }, { letterSpacing: "-1001em" }, { padding: "1rem 1001rem" }, { gridTemplateColumns: "repeat(2, minmax(0, 10001px))" }, { zIndex: 10000 }, { zIndex: -10000 }, { zIndex: 99999 }]) deny(declarations);
  const token = doc(); token.tokens.space.value = "1001rem"; reject(token);
  const numeric = doc(); numeric.tokens.space.value = 10001; reject(numeric);
});

test("text style rules come before node rules, group their users and skip unused styles", () => {
  const input = withStyles(), css = generatePageCss(input), scope = pageScopeKey(input);
  const node = (id) => publicNodeSelector(input, id);
  const heading = `${node("heading")},${node("lead")}{font-size:24px;font-weight:700;line-height:1.3;}`;
  const headingTablet = `@media (min-width:768px){${node("heading")},${node("lead")}{font-size:var(--nw-title);}}`;
  const body = `${node("link")}{font-size:16px;line-height:1.6;}`;
  for (const rule of [heading, headingTablet, body]) assert.ok(css.includes(rule), rule);
  assert.ok(css.indexOf(body) < css.indexOf(heading), "styles are sorted by name");
  assert.ok(css.indexOf(headingTablet) < css.indexOf(`${node("hero")}{`));
  assert.ok(css.indexOf(headingTablet) < css.indexOf(`${node("lead")}{font-size:18px;}`));
  assert.ok(css.indexOf("box-sizing:border-box;}") < css.indexOf(body));
  assert.ok(!css.includes("font-size:40px"));
  assert.ok(css.includes("--nw-brand:#195640;"));
  const html = renderPageToHtml(input);
  assert.ok(!html.includes("textStyle") && !html.includes("data-nw-text"));
  assert.match(html, /<h1 data-nw-node="heading" class="[^"]+">/);
});

test("CSS groups selectors for a shared text style across 1,000 elements", () => {
  const input = {
    schemaVersion: 1, siteId: "synthetic", pageId: "css-users", locale: "ja", revision: 1, title: "CSS users", tokens: {},
    textStyles: { body: { base: { fontSize: 16 } } },
    body: Array.from({ length: 1000 }, (_, index) => ({ type: "element", id: `node-${index}`, tag: "p", style: { textStyle: "body" }, children: [] }))
  };
  const css = generatePageCss(input);
  // 1つの規則に、利用ノード 1,000 個のセレクタを束ねる。
  assert.equal(css.split("\n").filter((rule) => rule.includes("font-size:16px;")).length, 1);
  assert.equal((css.match(new RegExp(`\\.${publicNodeSelector(input, "node-0").split(".")[1]}`, "g")) ?? []).length, 2);
  assert.equal((css.match(/ \.nw[0-9a-z]+-[0-9a-z]+\.nw[0-9a-z]+-[0-9a-z]+/g) ?? []).length, 1000);
  assert.ok(css.includes("font-size:16px;"));
});

test("isolated filtered backgrounds anchor static nodes at base and responsive widths", () => {
  const document = { schemaVersion: 1, siteId: "synthetic", pageId: "background", locale: "en", revision: 1, title: "Background", tokens: {}, body: [{ type: "element", id: "filtered", tag: "div", children: [], style: { base: { position: "static", backgroundFilter: "sepia(0.2)" }, responsive: [{ minWidth: 768, declarations: { position: "static" } }] } }] };
  const css = generatePageCss(document);
  assert.equal(css.includes("position:static"), false);
  assert.ok((css.match(/position:relative/g) ?? []).length >= 2);
});

test("published CSS selects nodes by class with the same rule order and specificity as the attribute selectors", async () => {
  const { cssForDocument, nodeClassNames } = await import("../dist/css.js");
  const input = withStyles();
  const hero = input.body[0];
  hero.style.states = { hover: { color: "#ff0000" }, focus: { color: "#00ff00" } };
  hero.style.appear = { effect: "fade-up", trigger: "load", duration: 400, delay: 0 };
  hero.style.hidden = [{ minWidth: 1280 }];
  hero.style.base.backgroundFilter = "sepia(0.2)";
  hero.children.push({ type: "element", id: "more", tag: "details", style: { base: { display: "contents" } }, children: [
    { type: "element", id: "more-summary", tag: "summary", style: { textStyle: "body" }, children: [{ type: "text", text: "もっと見る" }] },
    { type: "element", id: "more-body", tag: "p", style: { base: { color: "#123456" }, responsive: [{ minWidth: 768, declarations: { color: "#654321" } }] }, children: [{ type: "text", text: "中身" }] }
  ] });
  const document = parsePageDocument(input), key = pageScopeKey(document);
  const published = cssForDocument(document), attribute = cssForDocument(document, {}, { nodeSelector: "attribute" });
  // class を属性の形に戻すと、属性で選ぶ出力と1文字も違わない（規則の順序・宣言・@media が同じ）。
  let restored = published.replace(`[data-nw-key="${key}"] [data-nw-node][data-nw-node]{box-sizing:border-box;}`,
    `[data-nw-key="${key}"] [data-nw-owner="${key}"][data-nw-node]{box-sizing:border-box;}`);
  for (const [nodeId, name] of nodeClassNames(document)) {
    restored = restored.replace(new RegExp(`\\.${name}\\.${name}(?![0-9a-z-])`, "gu"), `[data-nw-owner="${key}"][data-nw-node="${nodeId}"]`);
  }
  assert.equal(restored, attribute);
  // ノードの規則の selector は、どちらも根の別名＋2つの単純 selector（詳細度 0,3,0）。
  for (const nodeId of ["hero", "heading", "more-body"]) {
    const name = nodeClassNames(document).get(nodeId);
    assert.match(published, new RegExp(`\\[data-nw-key="${key}"\\] \\.${name}\\.${name}[{,:]`, "u"), nodeId);
  }
  assert.doesNotMatch(published, /data-nw-owner/u);
  // 公開 HTML はノードに class を付け、owner 属性を出さない。キャンバスは今のまま owner で選ぶ。
  const html = renderPageToHtml(document);
  assert.ok(html.includes(`data-nw-node="more-body" class="${nodeClassNames(document).get("more-body")}"`));
  assert.doesNotMatch(html, /data-nw-owner/u);
});

test("published CSS groups node rules by tier, one @media per width, and merges equal declarations within a tier", async () => {
  const { cssForDocument } = await import("../dist/css.js");
  const box = (id, color, wide) => ({ type: "element", id, tag: "div", style: { base: { color }, responsive: [{ minWidth: 768, declarations: { color: wide } }, { minWidth: 1280, declarations: { padding: 8 } }] }, children: [] });
  const document = parsePageDocument({ schemaVersion: 1, siteId: "synthetic", pageId: "tiers", locale: "ja", revision: 1, title: "Tiers", tokens: {},
    textStyles: { body: { base: { fontSize: 16 }, responsive: [{ minWidth: 768, declarations: { fontSize: 18 } }] } },
    body: [box("a", "#111111", "#222222"), box("b", "#111111", "#333333"), { type: "element", id: "c", tag: "p", style: { textStyle: "body", base: { fontSize: 20 } }, children: [] }] });
  const rules = cssForDocument(document).split("\n"), a = publicNodeSelector(document, "a"), b = publicNodeSelector(document, "b"), c = publicNodeSelector(document, "c");
  // 文字スタイル（幅別を含む）→ 基本の段 → 幅の昇順。同じ要素の基本は幅別より前で、ノード個別の指定が文字スタイルに勝つ。
  const text = rules.indexOf(`${c}{font-size:16px;}`), textWide = rules.indexOf(`@media (min-width:768px){${c}{font-size:18px;}}`);
  const base = rules.indexOf(`${a},${b}{color:#111111;}`), nodeBase = rules.indexOf(`${c}{font-size:20px;}`);
  const w768 = rules.indexOf(`@media (min-width:768px){${a}{color:#222222;}${b}{color:#333333;}}`), w1280 = rules.indexOf(`@media (min-width:1280px){${a},${b}{padding:8px;}}`);
  for (const index of [text, textWide, base, nodeBase, w768, w1280]) assert.ok(index >= 0, rules.join("\n"));
  assert.ok(text < textWide && textWide < base && base < nodeBase && nodeBase < w768 && w768 < w1280);
  assert.equal(rules.filter((rule) => rule.startsWith("@media (min-width:768px){[")).length, 2, "the text style keeps its own rule; node rules share one @media");
  // 疑似要素の規則は束ねない。知らない疑似要素（::details-content）が並びにあると、ブラウザは規則全体を捨てる。
  const disclosure = parsePageDocument({ schemaVersion: 1, siteId: "synthetic", pageId: "pseudo", locale: "ja", revision: 1, title: "Pseudo", tokens: {}, body: [
    { type: "element", id: "more", tag: "details", style: { base: { display: "contents" } }, children: [] },
    { type: "element", id: "flat", tag: "div", style: { base: { display: "contents" } }, children: [] }] });
  const pseudo = cssForDocument(disclosure).split("\n"), more = publicNodeSelector(disclosure, "more"), flat = publicNodeSelector(disclosure, "flat");
  assert.ok(pseudo.includes(`${more}::details-content{display:contents;}`), pseudo.join("\n"));
  assert.ok(pseudo.includes(`${more},${flat}{display:contents;}`), pseudo.join("\n"));
  // キャンバスはノードごとの順のまま（値は CSS 変数）。
  const canvas = cssForDocument(document, {}, { inlineStyleValues: true });
  const aBase = canvas.indexOf('[data-nw-node="a"]{color:var('), aWide = canvas.indexOf('[data-nw-node="a"]{color:var(--nw-Node-a-responsive-768'), bBase = canvas.indexOf('[data-nw-node="b"]{color:var(');
  assert.ok(aBase >= 0 && aBase < aWide && aWide < bBase, canvas);
});
