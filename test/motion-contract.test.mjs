import assert from "node:assert/strict";
import { publicNodeSelector } from "./public-selector.mjs";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertPersistableStyles, detachRemovedSiteStyles, DocumentValidationError, generatePageCss, pageScopeKey, parseComponentLibrary, parsePageDocument, parseSiteStyles, resolvePageDocument } from "@niho/web/core";
import { renderPageToHtml } from "@niho/web/server";
import { canvasCss, cssForDocument } from "../dist/css.js";
import { carouselPreset, togglePreset } from "../dist/interaction-presets.js";

const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));
const doc = () => structuredClone(fixture);
const reject = (input, blocks = {}, options) => assert.throws(() => parsePageDocument(input, blocks, options), DocumentValidationError);
const withBase = (declarations) => { const input = doc(); input.body[0].style.base = declarations; return input; };
const withStyle = (style) => { const input = doc(); input.body[0].children[2].style = style; return input; };
const link = (scope) => `[data-nw-key="${scope}"] [data-nw-owner="${scope}"][data-nw-node="link"]`;

test("transform, transition and carousel properties support standard CSS values", () => {
  for (const declarations of [{ translate: "calc(10px + 2px)" }, { translate: "1001px" }, { rotate: "1turn" }, { scale: "105%" },
    { transitionDuration: "6s" }, { transitionTimingFunction: "cubic-bezier(0, 0, 1, 1)" }, { transform: "rotate(10deg)" },
    { overflowX: "clip" }, { scrollSnapType: "y mandatory" }]) {
    assert.doesNotThrow(() => assertPersistableStyles(parsePageDocument(withBase(declarations))), JSON.stringify(declarations));
  }
  for (const declarations of [{ translate: "1px;color:red" }, { skew: 181 }, { skew: "1deg 2deg 3deg" },
    { animation: "spin 1s" }]) reject(withBase(declarations));
  for (const declarations of [{ translate: "1px 2px 3px 4px" }, { rotate: "45" }, { transitionDuration: "-1s" },
    { transitionTimingFunction: "steps(0)" }, { scrollSnapAlign: "left" }, { rotate: { token: "space" } }]) {
    assert.throws(() => assertPersistableStyles(parsePageDocument(withBase(declarations))), DocumentValidationError);
  }
  for (const easing of ["cubic-bezier(.2, .8, .4, 1)", "cubic-bezier(+.2, 0, 1, 1)", "steps(+4, end)", "linear(0, 1)", "linear(0 0%, .5 60%, 1 100%)", "inherit", "revert-layer"]) {
    assert.doesNotThrow(() => assertPersistableStyles(parsePageDocument(withBase({ transitionTimingFunction: easing, animationTimingFunction: easing }))));
  }
  for (const easing of ["cubic-bezier(2, 0, 1, 1)", "steps(1, jump-none)", "steps(0)", "inherit, ease"]) {
    assert.throws(() => assertPersistableStyles(parsePageDocument(withBase({ transitionTimingFunction: easing }))), DocumentValidationError);
  }
  assert.ok(generatePageCss(withBase({ fontSmoothing: "antialiased" })).includes("-webkit-font-smoothing:antialiased;"));
  assert.throws(() => assertPersistableStyles(parsePageDocument(withBase({ fontSmoothing: "unsafe" }))), DocumentValidationError);
  const css = generatePageCss(withBase({ translate: "12px -4px", rotate: -15, scale: "1 1.2", skew: "12deg -5deg", transformOrigin: "left top", overflowX: "auto", scrollSnapType: "x mandatory" }));
  for (const part of ["translate:12px -4px;", "rotate:-15deg;", "scale:1 1.2;", "transform:skew(12deg,-5deg);", "transform-origin:left top;", "overflow-x:auto;", "scroll-snap-type:x mandatory;"]) assert.ok(css.includes(part), part);
});

test("transitions include conditional declarations and use pseudo timing for pseudo conditions", () => {
  const input = doc(), scope = pageScopeKey(input), selector = publicNodeSelector(input, "link");
  input.body[0].children[2].style = {
    base: { transitionDuration: "300ms", transitionTimingFunction: "steps(4, end)" },
    when: [{ node: "link", state: "hover", declarations: { visibility: "visible", opacity: 1, width: "100%", transitionDelay: "0ms" } }]
  };
  input.body[0].children[0].style = {
    pseudo: { before: { content: "", base: { transitionDuration: "200ms", transitionTimingFunction: "cubic-bezier(.2,.8,.4,1)" } } },
    when: [{ node: "link", state: "hover", pseudo: "before", declarations: { opacity: 1 } }]
  };
  const rules = generatePageCss(input).split("\n");
  assert.ok(rules.includes(`@media (prefers-reduced-motion:no-preference){${selector}{transition-property:opacity,visibility,width;transition-duration:300ms;transition-timing-function:steps(4, end);}}`));
  assert.ok(rules.includes(`@media (prefers-reduced-motion:no-preference) and (hover:hover){${selector}:hover{transition-delay:0ms;}}`));
  assert.ok(rules.includes(`@media (prefers-reduced-motion:no-preference){${publicNodeSelector(input, "heading")}::before{transition-property:opacity;transition-duration:200ms;transition-timing-function:cubic-bezier(.2,.8,.4,1);}}`));
});

test("state styles accept standard properties and reject invalid states and values", () => {
  const input = doc(); input.tokens.accent = { type: "color", value: "#c0392b" };
  input.body[0].children[2].style = { states: { hover: { color: { token: "accent" }, translate: "0 -2px", textDecorationLine: "underline" }, focus: { backgroundColor: "#fff8e6", borderColor: "#195640" }, active: { opacity: 0.8, scale: 0.98, rotate: 2, skew: "2deg 3deg" } } };
  assert.deepEqual(parsePageDocument(input).body[0].children[2].style, input.body[0].children[2].style);
  for (const states of [{ hover: { width: 10 } }, { hover: { display: "none" } }, { hover: { fontSize: 20 } }, { hover: { transitionDuration: 200 } }]) {
    assert.doesNotThrow(() => assertPersistableStyles(parsePageDocument(withStyle({ states }))));
  }
  // 背景画像と背景画像フィルターは、状態の規則では要素全体に掛かるので持たない。
  for (const states of [{ visited: { color: "red" } }, { hover: { color: { token: "space" } } },
    { hover: { color: "red;}" } }, { hover: [] }, [], { hover: { backgroundImage: { asset: { provider: "uploads", id: "x" } } } },
    { focus: { backgroundFilter: "grayscale(1)" } }]) reject(withStyle({ states }));
});

test("appear and hidden ranges validate effects, timing and ordered non-overlapping widths", () => {
  for (const appear of [{ effect: "fade", trigger: "load", duration: 100, delay: 0 }, { effect: "zoom", trigger: "view", duration: 3000, delay: 3000, easing: "linear" }]) assert.doesNotThrow(() => parsePageDocument(withStyle({ appear })));
  for (const appear of [{ effect: "spin", trigger: "load", duration: 600, delay: 0 }, { effect: "fade", trigger: "click", duration: 600, delay: 0 }, { effect: "fade", trigger: "load", duration: 50, delay: 0 },
    { effect: "fade", trigger: "load", duration: 3001, delay: 0 }, { effect: "fade", trigger: "load", duration: 600.5, delay: 0 }, { effect: "fade", trigger: "load", duration: 600, delay: -1 },
    { effect: "fade", trigger: "load", duration: 600, delay: 0, easing: "cubic-bezier(0,0,1,1)" }, { effect: "fade", trigger: "load", duration: 600, delay: 0, script: "x" }, { effect: "fade", trigger: "load", delay: 0 }]) reject(withStyle({ appear }));
  for (const hidden of [[{ minWidth: 0, maxWidth: 767 }, { minWidth: 1280 }], [{ minWidth: 768, maxWidth: 1279 }], [{ minWidth: 0 }], []]) assert.doesNotThrow(() => parsePageDocument(withStyle({ hidden })), JSON.stringify(hidden));
  for (const hidden of [[{ minWidth: 0, maxWidth: 800 }, { minWidth: 768 }], [{ minWidth: 1280 }, { minWidth: 0, maxWidth: 767 }], [{ minWidth: 100, maxWidth: 200 }], [{ minWidth: 768, maxWidth: 768 }],
    [{ minWidth: 768 }, { minWidth: 1280 }], [{ minWidth: 768.5, maxWidth: 900 }], [{ minWidth: 768, maxWidth: 4000 }], [{ minWidth: "768" }], Array.from({ length: 13 }, (_, index) => ({ minWidth: 320 + index * 2, maxWidth: 321 + index * 2 })), {}]) reject(withStyle({ hidden }));
});

test("details and summary make a script-free toggle with closed attributes and nesting", () => {
  const toggle = (attrs, children) => { const input = doc(); input.body.push({ type: "element", id: "faq", tag: "details", ...(attrs ? { attrs } : {}), children }); return input; };
  const summary = (id = "question", children = [{ type: "text", text: "質問" }]) => ({ type: "element", id, tag: "summary", children });
  const answer = { type: "element", id: "answer", tag: "p", children: [{ type: "text", text: "答え" }] };
  const valid = toggle({ open: true }, [summary(), answer]);
  assert.deepEqual(parsePageDocument(valid).body.at(-1), valid.body.at(-1));
  assert.match(renderPageToHtml(valid), /<details open="" data-nw-node="faq"[^>]*><summary data-nw-node="question"[^>]*>質問<\/summary><p/);
  assert.doesNotThrow(() => parsePageDocument(toggle(undefined, [answer])));
  for (const input of [toggle({ open: "true" }, [summary(), answer]), toggle({ onclick: "alert(1)" }, [summary(), answer]), toggle({ onToggle: "x" }, [summary(), answer]), toggle(undefined, [answer, summary()]),
    toggle(undefined, [{ type: "text", text: " " }, summary(), answer]), toggle(undefined, [summary("a"), summary("b")]), toggle(undefined, [summary("q", [{ type: "element", id: "inner", tag: "a", attrs: { href: "/" }, children: [] }]), answer]),
    toggle(undefined, [summary("q", [{ type: "element", id: "inner", tag: "div", children: [] }])])]) reject(input);
  const outside = doc(); outside.body[0].children.push(summary()); reject(outside);
  const inLink = doc(); inLink.body[0].children[2].children = [{ type: "element", id: "faq", tag: "details", children: [] }]; reject(inLink);
  const inParagraph = doc(); inParagraph.body[0].children[1].children.push({ type: "element", id: "faq", tag: "details", children: [] }); reject(inParagraph);
  let counter = 0; const id = () => `preset_${++counter}`;
  const presets = doc(); presets.body.push(carouselPreset(id), togglePreset(id));
  const parsed = parsePageDocument(presets);
  assert.deepEqual(parsed.body.at(-2).attrs, { role: "region", "aria-label": "カルーセル", tabIndex: 0 });
  assert.equal(parsed.body.at(-1).children[0].tag, "summary");
  assert.ok(generatePageCss(presets).includes("scroll-snap-type:x mandatory;"));
});

test("state, motion, appear and hidden CSS respect hover devices, focus, reduced motion and rule order", () => {
  const input = doc(), scope = pageScopeKey(input), selector = publicNodeSelector(input, "link");
  input.body[0].children[2].style = { base: { transitionDuration: 200, transitionTimingFunction: "ease-out" }, responsive: [{ minWidth: 768, declarations: { transitionDuration: "0.4s" } }],
    states: { hover: { color: "#ff0000", translate: "0 -2px" }, focus: { color: "#ff0000", textDecorationLine: "underline" }, active: { scale: 0.98, skew: "2deg 3deg" } } };
  input.body[0].style.appear = { effect: "fade-up", trigger: "load", duration: 600, delay: 100 };
  input.body[0].children[0].style = { appear: { effect: "zoom", trigger: "view", duration: 600, delay: 0, easing: "ease-in-out" }, hidden: [{ minWidth: 768, maxWidth: 1279 }, { minWidth: 1440 }] };
  input.body[0].children[1].style = { hidden: [{ minWidth: 0, maxWidth: 767 }] };
  const css = generatePageCss(input), rules = css.split("\n");
  const hover = `@media (hover:hover){${selector}:hover{color:#ff0000;translate:0 -2px;}}`, focus = `${selector}:focus-visible{color:#ff0000;text-decoration-line:underline;}`, active = `${selector}:active{scale:0.98;transform:skew(2deg,3deg);}`;
  for (const rule of [hover, focus, active]) assert.ok(rules.includes(rule), rule);
  assert.ok(rules.indexOf(hover) < rules.indexOf(focus) && rules.indexOf(focus) < rules.indexOf(active));
  assert.ok(rules.includes(`@media (prefers-reduced-motion:no-preference){${selector}{transition-property:color,translate,scale,transform,text-decoration-color;transition-duration:200ms;transition-timing-function:ease-out;}}`));
  assert.ok(rules.includes(`@media (prefers-reduced-motion:no-preference) and (min-width:768px){${selector}{transition-duration:0.4s;}}`));
  assert.ok(!css.includes(`@media (min-width:768px){${selector}{}}`), "transition-only entries do not leave empty rules");
  assert.ok(rules.includes(`@media (prefers-reduced-motion:no-preference){${publicNodeSelector(input, "hero")}{animation:${scope}-fade-up 600ms ease 100ms both}}`));
  assert.ok(rules.includes(`@media (prefers-reduced-motion:no-preference){@supports (animation-timeline: view()){${publicNodeSelector(input, "heading")}{animation:${scope}-zoom auto ease-in-out both;animation-timeline:view();animation-range:entry 0% entry 60%}}}`));
  assert.deepEqual(rules.filter((rule) => rule.startsWith("@keyframes")), [`@keyframes ${scope}-fade-up{from{opacity:0;translate:0 24px}}`, `@keyframes ${scope}-zoom{from{opacity:0;scale:.92}}`]);
  for (const rule of rules) if (/animation|transition/.test(rule)) assert.ok(rule.startsWith("@media (prefers-reduced-motion:no-preference)"), rule);
  const hidden = [`@media (min-width:768px) and (max-width:1279.98px){${publicNodeSelector(input, "heading")}{display:none}}`,
    `@media (min-width:1440px){${publicNodeSelector(input, "heading")}{display:none}}`, `@media (max-width:767.98px){${publicNodeSelector(input, "lead")}{display:none}}`];
  assert.deepEqual(rules.slice(-3), hidden);
  // 状態スタイルの無いノードの遷移の指定は出さない。
  const still = withStyle({ base: { transitionDuration: 300, color: "#123456" } });
  assert.ok(!generatePageCss(still).includes("transition"));
  const html = renderPageToHtml(input);
  assert.ok(!/style="|hidden=""/.test(html.replace(/<style[^]*?<\/style>/, "")), "initial HTML never hides content inline");
});

test("old documents keep their exact output and editor canvas options stay internal", () => {
  const input = doc(), parsed = parsePageDocument(input);
  assert.equal(JSON.stringify(parsed), JSON.stringify(input));
  assert.ok(!/hover|keyframes|reduced-motion|display:none/.test(generatePageCss(input)));
  const styled = withStyle({ states: { hover: { color: "#ff0000" } }, base: { transitionDuration: 200 }, appear: { effect: "fade", trigger: "load", duration: 500, delay: 0 } });
  const document = parsePageDocument(styled), scope = pageScopeKey(document);
  assert.equal(canvasCss(document, { forceState: { nodeId: "link", state: "hover" }, motion: "paused" }), `${link(scope)}[data-nw-node="link"]{color:#ff0000;}\n[data-nw-key="${scope}"],[data-nw-key="${scope}"] *{animation:none!important;transition:none!important}`);
  assert.equal(canvasCss(document, { motion: "play" }), "");
  assert.equal(canvasCss(document, { forceState: { nodeId: "heading", state: "hover" } }), "");
});

test("structured keyframes validate bounded definitions and emit scoped longhands only when motion is allowed", () => {
  const input = doc(), scope = pageScopeKey(input);
  input.keyframes = { pulse: { frames: [
    { at: [0, 50], declarations: { opacity: 0, translate: "0 8px" } },
    { at: [100], declarations: { opacity: 1, translate: "0 0" } }
  ] } };
  input.body[0].style = { base: { animationName: "pulse", animationDuration: "1s", animationTimingFunction: "ease-in-out",
    animationDelay: "100ms", animationIterationCount: "2", animationDirection: "alternate", animationFillMode: "both",
    animationTimeline: "view()", animationRange: "entry 0% entry 60%" } };
  const parsed = parsePageDocument(input);
  assert.doesNotThrow(() => assertPersistableStyles(parsed));
  const css = generatePageCss(input), selector = publicNodeSelector(input, "hero"), scoped = `nw-${scope}-pulse`;
  assert.ok(css.includes(`@media (prefers-reduced-motion:no-preference){@supports (animation-timeline: view()){${selector}{animation-delay:100ms;animation-direction:alternate;animation-duration:1s;animation-fill-mode:both;animation-iteration-count:2;animation-name:${scoped};animation-range:entry 0% entry 60%;animation-timeline:view();animation-timing-function:ease-in-out;}}}`), css);
  assert.ok(css.includes(`@media (prefers-reduced-motion:no-preference){@keyframes ${scoped}{0%,50%{opacity:0;translate:0 8px;}100%{opacity:1;translate:0 0;}}}`), css);
  assert.equal(css.split(`@keyframes ${scoped}`).length - 1, 1);
  assert.equal(canvasCss(parsed, { motion: "paused" }), `[data-nw-key="${scope}"],[data-nw-key="${scope}"] *{animation:none!important;transition:none!important}`);

  const missing = structuredClone(input); missing.body[0].style.base.animationName = "unknown"; reject(missing);
  const injected = structuredClone(input); injected.body[0].style.base.animationDuration = "1s;color:red"; reject(injected);
  const tooMany = structuredClone(input); tooMany.keyframes = Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`motion${index}`, input.keyframes.pulse])); reject(tooMany);
  const tooManyFrames = structuredClone(input); tooManyFrames.keyframes.pulse.frames = Array.from({ length: 65 }, (_, at) => ({ at: [at], declarations: { opacity: 0 } })); reject(tooManyFrames);
  const tooManyDeclarations = structuredClone(input); tooManyDeclarations.keyframes = Object.fromEntries(Array.from({ length: 9 }, (_, definition) => [`motion${definition}`, {
    frames: Array.from({ length: 57 }, (_, at) => ({ at: [at], declarations: { opacity: 0 } }))
  }]));
  tooManyDeclarations.body[0].style.base.animationName = "motion0"; reject(tooManyDeclarations);
});

test("page keyframes override site definitions and component animations use the same validated definitions", () => {
  const definition = (opacity) => ({ frames: [{ at: [0], declarations: { opacity } }, { at: [100], declarations: { opacity: 1 } }] });
  const input = doc(); input.keyframes = { pulse: definition(0.25) }; input.body[0].style = { base: { animationName: "pulse", animationDuration: "500ms" } };
  const css = generatePageCss(input, {}, undefined, { keyframes: { pulse: definition(0) } });
  assert.ok(css.includes("0%{opacity:0.25;}"), css); assert.ok(!css.includes("0%{opacity:0;}"), css);
  const sharedOnly = structuredClone(input); delete sharedOnly.keyframes;
  assert.doesNotThrow(() => parsePageDocument(sharedOnly, {}, { siteStyles: { keyframes: { pulse: definition(0) } } }));

  const componentLibrary = parseComponentLibrary({ schemaVersion: 1, siteId: input.siteId, revision: 1, tokens: {}, components: [{
    id: "animated", name: "Animated", kind: "part", version: 1,
    root: { type: "element", id: "root", tag: "div", style: { base: { animationName: "pulse", animationDuration: "1s" } }, children: [] }
  }] });
  assert.doesNotThrow(() => assertPersistableStyles({ siteStyles: { keyframes: { pulse: definition(0) } }, componentLibrary }));
  assert.throws(() => assertPersistableStyles({ siteStyles: {}, componentLibrary }), /unknown animation name/u);
  const page = doc(); page.body.push({ type: "instance", id: "animated-instance", component: "animated" });
  const parsed = parsePageDocument(page, {}, { components: componentLibrary, siteStyles: { keyframes: { pulse: definition(0) } } });
  const expanded = resolvePageDocument(parsed, componentLibrary, {}, { keyframes: { pulse: definition(0) } }).document;
  assert.match(generatePageCss(expanded), /animation-name:nw-[A-Za-z0-9-]+-pulse/u);
});

test("removed site keyframes remain available to nested page references", () => {
  const input = doc(), definition = { frames: [{ at: [0], declarations: { opacity: 0 } }] };
  input.body[0].children[0].style = { base: { animationName: "pulse" } };
  const detached = detachRemovedSiteStyles(input, { keyframes: { pulse: definition } }, {});
  assert.deepEqual(detached.keyframes, { pulse: definition });
  assert.doesNotThrow(() => parsePageDocument(detached));
});

test("expanded components allow the combined site and page keyframe limits", () => {
  const input = doc(), definition = { frames: [{ at: [0], declarations: { opacity: 0 } }] };
  const siteStyles = { keyframes: Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`motion${i}`, definition])) };
  input.keyframes = { local: definition };
  input.body.push({ type: "instance", id: "part-instance", component: "part" });
  const components = parseComponentLibrary({ schemaVersion: 1, siteId: input.siteId, revision: 1, tokens: {},
    components: [{ id: "part", name: "Part", kind: "part", version: 1, root: { type: "element", id: "root", tag: "div", children: [] } }] });
  assert.doesNotThrow(() => parsePageDocument(input, {}, { components, siteStyles }));
  input.keyframes = { ...input.keyframes, ...siteStyles.keyframes };
  assert.throws(() => parsePageDocument(input, {}, { components, siteStyles }), /too many keyframes/u);
});

test("block slots reject state, appear, hidden and text style keys while instances accept them", () => {
  const blocks = { Cards: { props: {}, slots: { cta: { label: "ボタン", style: ["color", "backgroundColor"] } } } };
  const block = (slots) => { const input = doc(); input.body.push({ type: "component", id: "cards", block: "Cards", props: {}, slots }); return input; };
  assert.doesNotThrow(() => parsePageDocument(block({ cta: { base: { color: "#fff" } } }), blocks));
  for (const extra of [{ states: { hover: { color: "#000" } } }, { appear: { effect: "fade", trigger: "load", duration: 500, delay: 0 } }, { hidden: [{ minWidth: 0, maxWidth: 767 }] }, { textStyle: "heading" }]) {
    const input = block({ cta: { base: { color: "#fff" }, ...extra } }); input.textStyles = { heading: { base: { fontSize: 24 } } };
    reject(input, blocks);
  }
  const component = { id: "button", name: "ボタン", kind: "part", version: 1, root: { type: "element", id: "n1", tag: "a", attrs: { href: "/" }, style: { states: { hover: { color: "#195640" } }, hidden: [{ minWidth: 1280 }] }, children: [{ type: "text", text: "予約" }] } };
  const components = parseComponentLibrary({ schemaVersion: 1, siteId: "demo", revision: 1, tokens: {}, components: [component] });
  const page = doc(); page.body.push({ type: "instance", id: "reserve", component: "button", style: { states: { hover: { backgroundColor: "#eef3ef" }, focus: { color: "#000" } }, appear: { effect: "fade", trigger: "view", duration: 500, delay: 0 } } });
  const resolved = resolvePageDocument(parsePageDocument(page, {}, { components }), components).document.body.at(-1);
  assert.deepEqual(resolved.style, { states: { hover: { color: "#195640", backgroundColor: "#eef3ef" }, focus: { color: "#000" } }, appear: { effect: "fade", trigger: "view", duration: 500, delay: 0 }, hidden: [{ minWidth: 1280 }] });
  const wider = structuredClone(page); wider.body.at(-1).style.states.hover.width = 10; assert.doesNotThrow(() => parsePageDocument(wider, {}, { components }));
});

test("keyframes also apply to pseudo layers and conditional styles", () => {
  const input = doc(), hero = input.body[0];
  input.keyframes = { pulse: { frames: [{ at: [0], declarations: { opacity: 0 } }, { at: [100], declarations: { opacity: 1 } }] } };
  hero.style = { pseudo: { before: { content: "", base: { animationName: "pulse", animationTimeline: "view()" } } },
    when: [{ node: hero.id, attr: { name: "data-active" }, pseudo: "before", declarations: { animationDuration: "1s" } }] };
  const parsed = parsePageDocument(input), css = generatePageCss(input);
  assert.match(css, /@supports \(animation-timeline: view\(\)\)/u);
  assert.match(css, /::before\{animation-name:nw-/u);
  assert.match(css, /\[data-active\]::before\{animation-duration:1s;/u);
  assert.match(css, /@keyframes nw-/u);
  assert.doesNotMatch(cssForDocument(parsed, {}, { motion: "paused" }), /animation-name:|@keyframes nw-/u);
  const invalid = structuredClone(input); invalid.body[0].style.when[0].declarations.animationName = "missing";
  reject(invalid);
  const invalidPseudo = structuredClone(input); invalidPseudo.body[0].style.pseudo.before.base.animationName = "missing";
  reject(invalidPseudo);
});

test("keyframes reject background images because their assets are not collected for publication", () => {
  const input = doc();
  input.keyframes = { glow: { frames: [{ at: [0], declarations: { backgroundImage: { asset: { provider: "uploads", id: "hero" } } } }, { at: [100], declarations: { opacity: 1 } }] } };
  input.body[0].style = { base: { animationName: "glow", animationDuration: "1s" } };
  assert.throws(() => parsePageDocument(input), /keyframes cannot use background images/u);
  input.keyframes.glow.frames[0].declarations = { backgroundImage: ["linear-gradient(red, blue)"] };
  assert.throws(() => parsePageDocument(input), /keyframes cannot use background images/u);
  assert.throws(() => parseSiteStyles({ keyframes: input.keyframes }), /keyframes cannot use background images/u);
});

test("appear cannot be combined with an authored animation on the same node", () => {
  const input = doc(), appear = { effect: "fade", trigger: "load", duration: 500, delay: 0 };
  input.keyframes = { pulse: { frames: [{ at: [0], declarations: { opacity: 0 } }] } };
  for (const style of [
    { base: { animationName: "pulse", animationDuration: "1s" }, appear },
    { responsive: [{ minWidth: 768, declarations: { animationName: "pulse" } }], appear },
    { states: { hover: { animationName: "pulse" } }, appear },
    { when: [{ node: "hero", attr: { name: "data-open" }, declarations: { animationName: "pulse" } }], appear }
  ]) {
    const page = structuredClone(input); page.body[0].style = style;
    assert.throws(() => parsePageDocument(page), /appear cannot be combined with animationName/u, JSON.stringify(style));
  }
  // 擬似要素の animation は要素の appear と別の箱なので併用できる。
  const pseudo = structuredClone(input);
  pseudo.body[0].style = { pseudo: { after: { content: "", base: { animationName: "pulse", animationDuration: "1s" } } }, appear };
  assert.doesNotThrow(() => parsePageDocument(pseudo));
  // 部品の root の animation にインスタンスの appear を重ねる場合も、展開後の文書で拒否する。
  const components = parseComponentLibrary({ schemaVersion: 1, siteId: input.siteId, revision: 1, tokens: {}, components: [{
    id: "animated", name: "Animated", kind: "part", version: 1,
    root: { type: "element", id: "root", tag: "div", style: { base: { animationName: "pulse", animationDuration: "1s" } }, children: [] }
  }] });
  const instance = structuredClone(input); instance.body.push({ type: "instance", id: "animated-instance", component: "animated", style: { appear } });
  assert.throws(() => parsePageDocument(instance, {}, { components }), /appear cannot be combined with animationName/u);
});

test("transition targets stay explicit and every transition stays inside reduced-motion rules", () => {
  for (const declarations of [{ transition: "opacity 1s" }]) {
    reject(withBase(declarations));
    reject(withStyle({ states: { hover: declarations } }));
  }
  const input = withStyle({ base: { transitionDuration: "200ms", transitionProperty: "color" }, states: { hover: { color: "#123456", opacity: 0.5 } } });
  const css = generatePageCss(input);
  assert.ok(css.includes(`@media (prefers-reduced-motion:no-preference){${publicNodeSelector(input, "link")}{transition-property:color;transition-duration:200ms;}}`), css);
  assert.ok(!css.includes("transition-property:color,opacity"), css);
  assert.ok(!css.replace(/@media \(prefers-reduced-motion:no-preference\)\{[^}]*\}\}/gu, "").includes("transition"), css);
  reject(withBase({ transitionProperty: "color;display:none" }));
});
