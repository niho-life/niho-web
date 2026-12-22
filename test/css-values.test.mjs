import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { assertPersistableStyles, DocumentValidationError, generatePageCss, PageRenderer, parsePageDocument } from "@niho/web";
import { editDocument } from "../dist/editor-model.js";
import { assertSafeCssValue, isStyleProperty } from "../dist/style-values.js";
import { persistableDocumentValidator } from "../dist/persistable-styles.js";
import { canvasNodeStyleValues, canvasTokenStyleValues, cssForDocument } from "../dist/css.js";
import { renderPageToHtml } from "@niho/web/server";
import { parseComponentLibrary, parseSiteStyles } from "@niho/web/core";

const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));
const documentWith = (declarations) => {
  const document = structuredClone(fixture);
  document.tokens.fluid = { type: "length", value: "clamp(1rem, 2vw, 3rem)" };
  document.tokens.tint = { type: "color", value: "oklch(70% 0.12 30)" };
  document.tokens.effect = { type: "value", value: "blur(3px)" };
  Object.assign(document.body[0].style.base, declarations);
  return document;
};
const persistable = (input) => { const parsed = parsePageDocument(input); assertPersistableStyles(parsed); return parsed; };

test("legacy public HTML, CSS and canvas values match the pre-change output", () => {
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  assert.equal(digest(cssForDocument(fixture)), "8ee380644a3f7744478b888d17a9d9939f9ca73325deeffb84c26788761b659c");
  assert.equal(digest(cssForDocument(fixture, {}, { inlineStyleValues: true, nodeSelector: "attribute" })), "1bd61982787ebe47f37ec1b9926e6fb0192b6f718533f2dda55f073135e39088");
  const values = fixture.body.filter((node) => node.type !== "text").map((node) => canvasNodeStyleValues(node, fixture.textStyles));
  assert.equal(digest(JSON.stringify(values)), "674b15e895116b3c8f4d974d7f27ab24cc247023871b434174855f2aae342f6b");
  assert.equal(digest(JSON.stringify(canvasTokenStyleValues(fixture.tokens))), "752d84e4be1db6101a6fd2a34537db961a0ff387817f3627265757dfeae01fb0");
  assert.equal(digest(renderPageToHtml(fixture)), "a4873f23039eef71bdabb05fdb9684cf05504f1cb0efc45541655181e81692bf");
});

test("standard CSS values, logical properties, tokens and layered backgrounds render identically in public and canvas CSS", () => {
  const document = persistable(documentWith({
    width: "clamp(20rem, 80vw, 60rem)", minHeight: "min(100dvh, 60rem)", paddingInline: "env(safe-area-inset-left)",
    color: "rgba(12, 34, 56, .7)", backgroundColor: "var(--tint)", filter: "blur(3px)", mixBlendMode: "multiply",
    backdropFilter: "blur(6px)", inset: "1rem", margin: "1rem", marginTop: "2rem",
    backgroundImage: ["linear-gradient(135deg, rgba(0,0,0,.1), oklch(80% .1 30))", { asset: { provider: "uploads", id: "hero" } }],
    backgroundSize: "cover, contain", backgroundPosition: "center, 20% 30%", backgroundRepeat: "no-repeat, repeat"
  }));
  const assets = { "uploads:hero": { src: "/hero.webp" } };
  const publicCss = generatePageCss(document, {}, assets);
  const canvas = renderToString(createElement(PageRenderer, { document, assets, canvas: {} }));
  for (const expected of ["clamp(20rem, 80vw, 60rem)", "min(100dvh, 60rem)", "env(safe-area-inset-left)", "rgba(12, 34, 56, .7)",
    "var(--nw-tint)", "filter:blur(3px)", "mix-blend-mode:multiply", "backdrop-filter:blur(6px)", "inset:1rem",
    "linear-gradient(135deg, rgba(0,0,0,.1), oklch(80% .1 30)),url(\"/hero.webp\")", "background-size:cover, contain"]) {
    assert.ok(publicCss.includes(expected), expected);
    const value = expected.includes(":") ? expected.slice(expected.indexOf(":") + 1) : expected;
    assert.ok(canvas.includes(value.replaceAll('"', "&quot;")) || canvas.includes(value), `canvas: ${expected}`);
  }
});

test("the generated property set keeps standard camelCase names and excludes closed properties", () => {
  for (const property of ["paddingInline", "insetBlockStart", "filter", "mixBlendMode", "backdropFilter", "transform"]) assert.equal(isStyleProperty(property), true, property);
  for (const property of ["all", "animation", "content", "--custom", "WebkitBackdropFilter"]) assert.equal(isStyleProperty(property), false, property);
});

test("token variables resolve through numeric lengths and quoted font-family commas", () => {
  const document = documentWith({ width: "var(--nested)", fontFamily: "var(--family)" });
  document.tokens.space = { type: "length", value: 16 };
  document.tokens.nested = { type: "length", value: "calc(VAR(--space) * 2)" };
  document.tokens.family = { type: "fontFamily", value: '"A, B", sans-serif' };
  const parsed = persistable(document), css = generatePageCss(parsed);
  assert.match(css, /--nw-nested:calc\(var\(--nw-space\) \* 2\)/u);
  assert.match(css, /--nw-family:"A, B", sans-serif/u);
  assert.match(css, /width:var\(--nw-nested\)/u);
});

test("token expansion is bounded for repeated references and cycles", () => {
  const document = documentWith({});
  document.tokens.a0 = { type: "value", value: "x" };
  for (let index = 1; index <= 30; index++) document.tokens[`a${index}`] = {
    type: "value", value: `var(--a${index - 1}) var(--a${index - 1})`
  };
  assert.throws(() => assertPersistableStyles(parsePageDocument(document)), /expansion exceeds its limit/u);
  document.tokens.a0.value = "var(--a1)";
  assert.throws(() => assertPersistableStyles(parsePageDocument(document)), /circular token reference/u);
});

test("lexical safety rejects separators, URL-producing functions, bad variables and numeric limits", () => {
  const unsafe = ["red;color:blue", "red{color:blue", "red}", "10px!important", "x\\79", "<style", "line\nbreak",
    "url(/x)", "src(x)", "image(foo)", "image-set(url(x) 1x)", "element(#x)", "paint(foo)", "attr(data-x)",
    "var(--missing)", "var(--fluid, 1rem)", "10001px", "3601s", "1e5px", "1E5px", "-1e5px", ".5e5px", "1e+5px", "1e4s"];
  for (const value of unsafe) assert.throws(() => parsePageDocument(documentWith({ width: value })), DocumentValidationError, value);
  const long = "x".repeat(1025);
  assert.throws(() => parsePageDocument(documentWith({ width: long })), DocumentValidationError);
});

test("strict grammar rejects a safe-looking value and custom transform pairs are exclusive", () => {
  const invalid = parsePageDocument(documentWith({ width: "1px 2px" }));
  assert.throws(() => assertPersistableStyles(invalid), DocumentValidationError);
  assert.throws(() => parsePageDocument(documentWith({ transform: "translateX(1px)", skew: "2deg" })), DocumentValidationError);
  assert.throws(() => parsePageDocument(documentWith({ clipPath: "inset(1px)", clipShape: "house" })), DocumentValidationError);
  const acrossTiers = documentWith({ transform: "translateX(1px)" });
  acrossTiers.body[0].style.responsive = [{ minWidth: 768, declarations: { skew: "2deg" } }];
  assert.throws(() => parsePageDocument(acrossTiers), DocumentValidationError);
  const richText = documentWith({ filter: "blur(2px)" });
  richText.body[0].style.richText = { p: { base: { filter: "blur(2px)" } } };
  assert.throws(() => parsePageDocument(richText), DocumentValidationError, "richText keeps its previous property allowlist");
});

test("shorthands precede their longhands in public CSS and canvas variable CSS", () => {
  const document = persistable(documentWith({ margin: "1rem", marginTop: "2rem", border: "1px solid red", borderLeftColor: "blue" }));
  const publicCss = generatePageCss(document);
  assert.ok(publicCss.indexOf("margin:1rem") < publicCss.indexOf("margin-top:2rem"));
  assert.ok(publicCss.indexOf("border:1px solid red") < publicCss.indexOf("border-left-color:blue"));
  const canvas = renderToString(createElement(PageRenderer, { document, canvas: {} }));
  assert.ok(canvas.indexOf("margin:var(") < canvas.indexOf("margin-top:var("));
  assert.ok(canvas.indexOf("border:var(") < canvas.indexOf("border-left-color:var("));
});

test("an unrelated GUI style edit preserves unsupported properties and every background layer", () => {
  const original = persistable(documentWith({
    backdropFilter: "blur(4px)", mixBlendMode: "screen",
    backgroundImage: ["radial-gradient(circle, red, transparent)", { asset: { provider: "uploads", id: "hero" } }]
  }));
  const next = editDocument(original, { type: "style", path: [0], breakpoint: "base", property: "padding", value: "2rem" });
  assert.equal(next.body[0].style.base.backdropFilter, "blur(4px)");
  assert.equal(next.body[0].style.base.mixBlendMode, "screen");
  assert.deepEqual(next.body[0].style.base.backgroundImage, original.body[0].style.base.backgroundImage);
  assertPersistableStyles(next);
});

test("every centralized Studio and CLI persistence boundary invokes strict style validation", () => {
  const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const boundaries = [
    ["studio/managed-page-source.ts", /storePageSource[\s\S]*assertPersistableStyles/u],
    ["studio/managed-site-styles.ts", /putManagedSiteStyles[\s\S]*assertPersistableStyles/u],
    ["studio/managed-page-publication.ts", /prepareManagedPagePublicationBatch[\s\S]*persistableDocumentValidator/u],
    ["src/editing-api.ts", /validatedDocument[\s\S]*assertPersistableStyles/u],
    ["cli/niho-edit-sync.mjs", /validateFiles[\s\S]*assertPersistableStyles/u]
  ];
  for (const [path, pattern] of boundaries) assert.match(source(path), pattern, path);
  const routes = source("studio/managed-sites.ts");
  assert.match(routes, /persistDraft[\s\S]*storePageSource/u, "save/apply/restore");
  assert.match(routes, /createManagedProject[\s\S]*storePageSource/u, "Project creation");
  assert.match(routes, /change\.action === "create"[\s\S]*storePageSource/u, "page creation");
  assert.match(source("studio/managed-site-import.ts"), /storePageSource/u, "migration import");
});

test("the publication validator checks shared styles once and each document against them", () => {
  const siteStyles = { tokens: { brand: { type: "color", value: "#336699" } } };
  const validate = persistableDocumentValidator(siteStyles);
  const shared = parsePageDocument(documentWith({ color: { token: "brand" } }), {}, { siteStyles });
  assert.doesNotThrow(() => validate(shared));
  const invalid = structuredClone(shared);
  invalid.body[0].style.base.width = "not-a-width(";
  for (let attempt = 0; attempt < 2; attempt++) assert.throws(() => validate(invalid), DocumentValidationError);
  const broken = { tokens: { brand: { type: "color", value: "12px" } } };
  assert.throws(() => assertPersistableStyles(broken), DocumentValidationError);
  assert.throws(() => persistableDocumentValidator(broken), DocumentValidationError);
});

test("a CSS value accepted without tokens is still checked against tokens", () => {
  assert.doesNotThrow(() => assertSafeCssValue("var(--missing)", undefined, "$.value"));
  assert.doesNotThrow(() => assertSafeCssValue("var(--missing)", undefined, "$.value"));
  assert.throws(() => assertSafeCssValue("var(--missing)", {}, "$.value"), /unknown token/u);
  // トークンのある文書で通った値も、そのトークンの無い文書では拒否する。
  const tokens = { brand: { type: "color", value: "#123456" } };
  assert.doesNotThrow(() => assertSafeCssValue("var(--brand)", tokens, "$.value"));
  assert.doesNotThrow(() => assertSafeCssValue("var(--brand)", tokens, "$.value"));
  assert.throws(() => assertSafeCssValue("var(--brand)", {}, "$.value"), /unknown token/u);
});

test("exponent numbers keep their unit limits while ordinary units still pass", () => {
  for (const value of ["1e3px", "1e-2px", "2em", "1e2rem"]) assert.doesNotThrow(() => persistable(documentWith({ width: value })), value);
});

test("comment markers outside quotes are rejected so they cannot hide the following CSS", () => {
  // token の値 red /* は、公開 CSS の以降の規則（幅別の非表示など）をコメントにしてしまう。
  const token = structuredClone(fixture);
  token.tokens.broken = { type: "color", value: "red /*" };
  token.body[0].style.base.color = { token: "broken" };
  token.body[0].style.hidden = [{ minWidth: 0, maxWidth: 767 }];
  assert.throws(() => parsePageDocument(token), /CSS comments are not allowed/u);
  assert.throws(() => parseSiteStyles({ tokens: { broken: { type: "color", value: "red /*" } } }), /CSS comments are not allowed/u);
  for (const value of ["red /*", "red */", "1px/**/", "linear-gradient(red, blue) /* x */"]) {
    assert.throws(() => parsePageDocument(documentWith({ color: value })), /CSS comments are not allowed/u, value);
  }
  assert.doesNotThrow(() => persistable(documentWith({ fontFamily: '"A /* B */", serif', gridColumn: "1 / 3", aspectRatio: "16 / 9" })));
});

test("instance styles accept component library tokens at every persistence boundary", () => {
  const components = parseComponentLibrary({ schemaVersion: 1, siteId: fixture.siteId, revision: 1, tokens: { accent: { type: "color", value: "#123456" } },
    components: [{ id: "part", name: "Part", kind: "part", version: 1, root: { type: "element", id: "root", tag: "div", children: [] } }] });
  const page = structuredClone(fixture);
  page.body.push({ type: "instance", id: "accented", component: "part", style: { base: { color: { token: "accent" }, borderColor: "var(--accent)" } } });
  const document = parsePageDocument(page, {}, { components });
  assert.doesNotThrow(() => assertPersistableStyles({ document, componentLibrary: components }));
  assert.doesNotThrow(() => assertPersistableStyles({ document, siteStyles: {}, componentLibrary: components }));
  // 部品ライブラリの token は、インスタンス以外のノードからは参照できないまま。
  const element = structuredClone(page);
  element.body[0].style.base.color = { token: "accent" };
  assert.throws(() => parsePageDocument(element, {}, { components }), /unknown token/u);
});

test("a background shorthand in a wider tier stops the earlier image's wider versions", () => {
  const variants = [480, 960, 1280, 1920, 2560, 3840].map((width) => ({ width, src: `/hero-${width}.webp` }));
  const assets = { "uploads:hero": { src: "/hero.webp", variants } };
  const page = structuredClone(fixture);
  page.body[0].style = { base: { backgroundImage: { asset: { provider: "uploads", id: "hero" } } },
    responsive: [{ minWidth: 768, declarations: { background: "none" } }] };
  const css = generatePageCss(persistable(page), {}, assets);
  assert.ok(css.includes("@media (min-width:481px)"), css);
  for (const minWidth of [841, 1281]) {
    const rule = css.match(new RegExp(`@media \\(min-width:${minWidth}px\\)\\{[^@]*`, "u"))?.[0] ?? "";
    assert.ok(!rule.includes("image-set"), `${minWidth}: ${rule}`);
  }
  // backgroundImage で替える段も従来どおり止まる。
  page.body[0].style.responsive[0].declarations = { backgroundImage: "none" };
  const longhand = generatePageCss(persistable(page), {}, assets);
  assert.ok(!/@media \(min-width:(?:841|1281)px\)\{[^@]*image-set/u.test(longhand), longhand);
});
