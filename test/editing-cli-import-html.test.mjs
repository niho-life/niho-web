import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runImportHtml } from "../cli/niho-edit-import-html.mjs";
import { parsePageDocument } from "../dist/document.js";
import { generatePageCss } from "../dist/css.js";
import { parseSiteStylesWithFrame } from "../dist/site-frame.js";
import { assertPersistableStyles } from "../dist/persistable-styles.js";

const origin = "https://studio.example", siteId = "sample-site";
async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), "niho-import-html-")), input = join(root, "input"), out = join(root, "site");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(out, ".niho"), { recursive: true });
  await mkdir(join(out, "site", "scripts"), { recursive: true });
  await mkdir(input);
  await writeFile(join(out, ".niho", "state.json"), JSON.stringify({ formatVersion: 1, origin, siteId, files: {} }));
  await writeFile(join(out, ".niho", "context.json"), JSON.stringify({ formatVersion: 1, siteId, pages: [], publicPaths: [], breakpointSettings: null }));
  await writeFile(join(out, "site", "styles.json"), JSON.stringify({ tokens: { existing: { type: "color", value: "#000000" } } }));
  await writeFile(join(out, "site", "public.json"), JSON.stringify({ domain: { hostname: null, pathPrefix: "", noindex: true },
    origins: { frameOrigins: [], resourceOrigins: [], scriptOrigins: [], connectOrigins: [] } }));
  const uploads = [], emitted = [];
  const deps = { origin, siteId, async uploadAsset(source) { uploads.push(source); return { provider: "studio-upload", id: `img_${String(uploads.length).padStart(24, "0")}` }; },
    emit(value) { emitted.push(value); } };
  return { root, input, out, uploads, emitted, deps, read: async (path) => JSON.parse(await readFile(join(out, path), "utf8")) };
}
function find(nodes, id) {
  for (const node of nodes) {
    if (node.type !== "text" && node.id === id) return node;
    if (node.type === "element") { const found = find(node.children, id); if (found) return found; }
  }
  return null;
}

test("imports only supported Google Maps iframes as editable map embeds", async (t) => {
  const ws = await workspace(t);
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head><style>iframe { display: block; width: 100%; height: 360px; }</style></head>
    <body><iframe id="map" title="地図" src="https://maps.google.com/maps?q=Harbor+Park&z=14&output=embed"></iframe></body></html>`);
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const page = parsePageDocument(await ws.read("pages/ja/index.json")), map = find(page.body, "map"), report = await ws.read("import-report.json");
  assert.equal(map.tag, "div");
  assert.deepEqual(map.embed, { provider: "map", title: "地図", source: "https://maps.google.com/maps?q=Harbor+Park&z=14&output=embed" });
  assert.equal(map.style.base.width, "100%");
  assert.equal(map.style.base.height, "360px");
  assert.ok(report.rewrites.some(({ code }) => code === "google_maps_iframe"));
  assert.ok(!report.rewrites.some(({ code, tag }) => code === "tag_rewritten" && tag === "iframe"));

  const inline = await workspace(t);
  await writeFile(join(inline.input, "index.html"), '<!doctype html><html><body><p id="caption">本文 <iframe id="map" title="地図" src="https://maps.google.com/maps?q=Harbor+Park&z=14&output=embed"></iframe> 続き</p></body></html>');
  await runImportHtml(inline.input, inline.out, { locale: "ja" }, inline.deps);
  const inlinePage = parsePageDocument(await inline.read("pages/ja/index.json")), caption = find(inlinePage.body, "caption"), inlineMap = find(inlinePage.body, "map");
  assert.equal(caption.tag, "p");
  assert.equal(inlineMap.tag, "span");
  assert.equal(inlineMap.embed, undefined);

  const unsupported = await workspace(t);
  await writeFile(join(unsupported.input, "index.html"), '<!doctype html><html><body><iframe id="frame" title="外部" src="https://example.test/embed"></iframe></body></html>');
  await runImportHtml(unsupported.input, unsupported.out, { locale: "ja" }, unsupported.deps);
  const fallback = find((await unsupported.read("pages/ja/index.json")).body, "frame"), fallbackReport = await unsupported.read("import-report.json");
  assert.equal(fallback.tag, "div");
  assert.equal(fallback.embed, undefined);
  assert.ok(fallbackReport.rewrites.some(({ code, tag }) => code === "tag_rewritten" && tag === "iframe"));
});

test("import-html converts cascade, shorthand, state/when, media, keyframes, assets, JS and meta into existing contracts", async (t) => {
  const ws = await workspace(t);
  await writeFile(join(ws.input, "photo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(join(ws.input, "page.css"), `
    :root { --brand: #123456; --space: 12px; --font: 'Noto Sans JP', serif; }
    * { box-sizing: border-box; }
    html { background-color: var(--brand); }
    body { margin: 0; font-family: var(--font); font-weight: 400; }
    .card { padding-left: 3px; padding: var(--space); color: blue; }
    #card { color: red !important; }
    .card:hover { opacity: .8; }
    .card:focus, .card:focus-visible { outline-width: 2px; }
    .card:focus-within { outline-color: var(--brand); }
    .card:active { transform: scale(.98); }
    button:disabled { opacity: .4; }
    details[open] { border-width: 1px; }
    .toggle:checked + .panel { display: block; }
    .toggle:checked ~ .panel > .card:is(article):not(.missing) { visibility: visible; }
    main :where(.panel[data-kind="target"]) p:last-child { line-height: 1.5; }
    .card::before { content: "★"; color: var(--brand); }
    .card::after { content: ""; display: block; }
    .card { background-image: url(photo.png); min-width: clamp(240px, 50%, 640px); }
    @media (max-width: 639px) { .panel { display: none; } }
    @media (min-width: 900px) { .card { width: 50%; } }
    @media (hover: hover) { .card:hover { opacity: .7; } }
    @media (prefers-reduced-motion: reduce) { .card { animation: none; } }
    @media print { .card { display: none; } }
    @supports (display: grid) { .panel { gap: 4px; } }
    .card:has(> img) { color: green; }
    .card::selection { color: red; }
    .card { mask-image: url(photo.png); }
    @import "remote.css";
    @layer components { .card { display: grid; } }
    @container card (min-width: 300px) { .card { gap: 8px; } }
    @font-face { font-family: Example; src: url(photo.png); }
    @keyframes pulse { from { opacity: 0; } 50%, to { opacity: 1; } }
    .card { animation: pulse 1s ease-in-out infinite; }
  `);
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head>
    <title>取込ページ</title><meta name="description" content="説明"><meta name="robots" content="noindex">
    <link rel="stylesheet" href="page.css"><link rel="icon" href="favicon.ico">
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP">
  </head><body><main><custom-box><h1>見出し</h1></custom-box>
    <input id="toggle" class="toggle" type="checkbox" aria-label="切替">
    <section id="panel" class="panel" data-kind="target"><article id="card" class="card" tabindex="0"><img src="photo.png" alt="写真"><img src="data:image/png;base64,iVBORw0KGgo=" alt="埋込"><p>本文</p></article></section>
    <details id="disclosure" open><summary>詳細</summary><p>内容</p></details><button id="action" disabled>操作</button>
    <script>document.querySelector('.panel'); document.body.classList.add('js');</script>
  </main></body></html>`);
  const googleCss = `@font-face{font-family:"Noto Sans JP";font-style:normal;font-weight:400;font-display:swap;src:url(https://fonts.gstatic.com/s/noto/v1/regular.woff2) format("woff2");unicode-range:U+0020-007E}
    @font-face{font-family:"Noto Sans JP";font-style:normal;font-weight:700;font-display:swap;src:url(https://fonts.gstatic.com/s/noto/v1/bold.woff2) format("woff2");unicode-range:U+0020-007E}`;
  ws.deps.fetch = async (url, init) => {
    assert.equal(new URL(url).hostname, "fonts.googleapis.com");
    assert.equal(init.redirect, "manual");
    return new Response(googleCss, { status: 200, headers: { "content-type": "text/css" } });
  };

  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const page = await ws.read("pages/ja/index.json"), styles = await ws.read("site/styles.json"), report = await ws.read("import-report.json");
  assert.equal(page.title, "取込ページ");
  assert.deepEqual(page.meta, { description: "説明", noindex: true, withoutSiteFrame: true });
  assert.equal(page.body[0].style.base.minHeight, "100dvh");
  assert.deepEqual(styles.fonts, [{ family: "Noto Sans JP", sources: [{ url: "https://fonts.gstatic.com/s/noto/v1/regular.woff2", format: "woff2" }],
    style: "normal", weight: 400, display: "swap", unicodeRange: "U+0020-007E" }]);
  assert.ok((await ws.read("site/public.json")).origins.resourceOrigins.includes("https://fonts.gstatic.com"));
  assert.deepEqual(styles.tokens.brand, { type: "color", value: "#123456" });
  assert.deepEqual(styles.tokens.space, { type: "length", value: "12px" });
  assert.deepEqual(styles.keyframes.pulse.frames.map(({ at }) => at), [[0], [50, 100]]);
  assert.equal(styles.scripts[0].pages[0], "index");
  assert.match(await readFile(join(ws.out, "site", "scripts", "index-import.js"), "utf8"), /querySelector/u);

  const card = find(page.body, "card"), panel = find(page.body, "panel"), disclosure = find(page.body, "disclosure"), action = find(page.body, "action");
  assert.deepEqual(card.style.base.padding, { token: "space" });
  assert.equal(card.style.base.paddingLeft, undefined, "the later winning shorthand removes an older longhand");
  assert.equal(card.style.base.color, "red");
  assert.equal(card.style.states.hover.opacity, ".7");
  assert.equal(card.style.states.focus.outlineWidth, "2px");
  assert.deepEqual(card.style.states.focusWithin.outlineColor, { token: "brand" });
  assert.equal(card.style.states.active.transform, "scale(.98)");
  assert.equal(action.style.states.disabled.opacity, ".4");
  assert.equal(disclosure.style.states.open.borderWidth, "1px");
  assert.equal(card.style.pseudo.before.content, "★");
  assert.equal(card.style.pseudo.after.content, "");
  assert.equal(card.style.base.animationName, "pulse");
  assert.equal(card.style.base.minWidth, "clamp(240px,50%,640px)");
  assert.equal(card.style.base.backgroundImage.asset.provider, "studio-upload");
  assert.equal(card.children[0].asset.provider, "studio-upload");
  assert.equal(card.children[1].asset.provider, "studio-upload");
  assert.equal(card.children[0].attrs.src, undefined);
  assert.deepEqual(panel.style.when[0], { node: "toggle", state: "checked", declarations: { display: "block" } });
  assert.ok(card.style.when.some(({ media, declarations }) => media === "selection" && declarations.color === "red"));
  assert.ok(card.style.when.some(({ media, declarations }) => media === "print" && declarations.display === "none"));
  assert.ok(panel.style.responsive.some((entry) => entry.minWidth === 640 && entry.declarations.display === "revert"));
  assert.ok(card.style.responsive.some((entry) => entry.minWidth === 900 && entry.declarations.width === "50%"));

  assert.ok(report.rewrites.some(({ code }) => code === "tag_rewritten"));
  assert.ok(report.warnings.some(({ code }) => code === "supports_assumed_true"));
  assert.ok(report.warnings.some(({ code }) => code === "reduced_motion_handled"));
  assert.ok(report.warnings.some(({ code }) => code === "font_face_requires_registration"));
  assert.ok(report.rewrites.some(({ code }) => code === "google_fonts_registered"));
  assert.ok(!report.warnings.some(({ code }) => code === "google_font_requires_registration"));
  assert.ok(report.warnings.some(({ code }) => code === "script_class_dependency"));
  assert.ok(!report.dropped.some(({ code }) => code === "unsupported_media"));
  assert.ok(!report.dropped.some(({ code }) => code === "unsupported_pseudo_element"));
  assert.ok(report.dropped.some(({ code }) => code === "unsupported_url_value"));
  assert.ok(report.dropped.some(({ code }) => code === "unsupported_selector"));
  assert.ok(report.dropped.filter(({ code }) => code === "unsupported_at_rule").length >= 3);
  assert.equal(ws.uploads.length, 2, "local references are deduplicated and the data URI is uploaded once");
  assert.equal(ws.emitted[0].status, "imported");
  assert.ok((await ws.read(".niho/context.json")).pages.some(({ pageId }) => pageId === "index"));

  const parsedStyles = parseSiteStylesWithFrame(styles), parsedPage = parsePageDocument(page, {}, { siteStyles: parsedStyles });
  assert.doesNotThrow(() => assertPersistableStyles({ document: parsedPage, siteStyles: parsedStyles }));
});

test("import-html stops safely before uploads and leaves pulled files unchanged on source and output failures", async (t) => {
  const ws = await workspace(t), beforeStyles = await readFile(join(ws.out, "site", "styles.json"), "utf8"), beforeState = await readFile(join(ws.out, ".niho", "state.json"), "utf8");
  await writeFile(join(ws.input, "index.html"), "<!doctype html><html><head><link rel=stylesheet href=missing.css></head><body><p>本文</p></body></html>");
  await assert.rejects(runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps), (error) => error.code === "import_missing_file");
  assert.equal(ws.uploads.length, 0);
  assert.equal(await readFile(join(ws.out, "site", "styles.json"), "utf8"), beforeStyles);
  assert.equal(await readFile(join(ws.out, ".niho", "state.json"), "utf8"), beforeState);
  await assert.rejects(readFile(join(ws.out, "pages", "ja", "index.json")));

  await writeFile(join(ws.input, "index.html"), "<!doctype html><html><head><title>Invalid nesting</title></head><body><input name=x></body></html>");
  await assert.rejects(runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps), (error) => error.code === "import_output_invalid");
  assert.equal(await readFile(join(ws.out, "site", "styles.json"), "utf8"), beforeStyles);
});

test("cascade respects selector specificity, stylesheet order, pseudo states and responsive shorthand", async (t) => {
  const ws = await workspace(t);
  await mkdir(join(ws.input, "css")); await mkdir(join(ws.input, "images"));
  await writeFile(join(ws.input, "images", "photo.png"), Buffer.from([1, 2, 3]));
  await writeFile(join(ws.input, "css", "page.css"), `
    :root { --Brand: #123456; --Brand: #abcdef; }
    .card { color: blue; padding-left: 3px; background: url(../images/photo.png) center / cover no-repeat #123456; }
    :is(#card, .other) { color: red; }
    :where(#card) { color: green; }
    .card::before, .card::after { content: ""; }
    .card:hover::before { color: blue; }
    .toggle:checked + .card::after { opacity: .5; }
    @media (min-width: 640px) { .card { padding: 10px; } }
    @media (max-width: 899px) { .card { display: none; } }
    .card { width: clamp(200px, 50%, 700px); }
  `);
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head>
    <style>.card { color: yellow; }</style><link rel="stylesheet" href="css/page.css">
    <style>.card { color: orange; } body { margin: 0; }</style>
    </head><body><input id="toggle" class="toggle" type="checkbox" aria-label="切替"><div id="card" class="card">本文</div></body></html>`);
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const page = await ws.read("pages/ja/index.json"), styles = await ws.read("site/styles.json");
  const card = find(page.body, "card");
  assert.equal(card.style.base.color, "red");
  assert.equal(card.style.base.backgroundPosition, "center");
  assert.equal(card.style.base.backgroundSize, "cover");
  assert.equal(card.style.base.backgroundRepeat, "no-repeat");
  assert.equal(card.style.base.backgroundColor, "#123456");
  assert.equal(card.style.pseudo.before.states.hover.color, "blue");
  assert.deepEqual(card.style.when[0], { node: "toggle", state: "checked", pseudo: "after", declarations: { opacity: ".5" } });
  const wide = card.style.responsive.find(({ minWidth }) => minWidth === 640);
  assert.equal(wide.declarations.padding, "10px");
  assert.equal(wide.declarations.paddingLeft, undefined);
  assert.equal(card.style.responsive.find(({ minWidth }) => minWidth === 900).declarations.display, "revert");
  assert.equal(styles.tokens.brand.value, "#abcdef");
  assert.equal(ws.uploads[0].name, "photo.png");
});

test("import-html preserves per-property transition timing on base and checked when rules", async (t) => {
  const ws = await workspace(t);
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head><style>
    .menu { -webkit-font-smoothing: antialiased; opacity: 0; visibility: hidden; transform: translateY(-8px); transition: opacity .2s, transform .3s cubic-bezier(.2,.8,.4,1), visibility 0s .5s; }
    .toggle:checked + .menu { opacity: 1; visibility: visible; transform: translateY(0); transition: opacity .3s, transform .3s cubic-bezier(.2,.8,.4,1); }
  </style></head><body><input id="toggle" class="toggle" type="checkbox" aria-label="Menu"><div id="menu" class="menu">Menu</div></body></html>`);
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const page = parsePageDocument(await ws.read("pages/ja/index.json")), menu = find(page.body, "menu"), report = await ws.read("import-report.json");
  const css = generatePageCss(page);
  assert.equal(menu.style.base.fontSmoothing, "antialiased");
  assert.equal(menu.style.base.transitionProperty, "opacity,transform,visibility");
  assert.equal(menu.style.base.transitionDuration, ".2s,.3s,0s");
  assert.equal(menu.style.base.transitionDelay, "0s,0s,.5s");
  assert.equal(menu.style.base.transitionTimingFunction, "ease,cubic-bezier(.2,.8,.4,1),ease");
  assert.deepEqual(menu.style.when[0], { node: "toggle", state: "checked", declarations: {
    opacity: "1", transform: "translateY(0)", transitionProperty: "opacity,transform", transitionDuration: ".3s,.3s",
    transitionDelay: "0s,0s", transitionTimingFunction: "ease,cubic-bezier(.2,.8,.4,1)", visibility: "visible"
  } });
  assert.ok(!report.warnings.some(({ code }) => code === "transition_timing_compacted"));
  assert.ok(css.includes("transition-property:opacity,transform,visibility;transition-duration:.2s,.3s,0s;transition-delay:0s,0s,.5s;transition-timing-function:ease,cubic-bezier(.2,.8,.4,1),ease;"), css);
  assert.ok(css.includes("transition-property:opacity,transform;transition-duration:.3s,.3s;transition-delay:0s,0s;transition-timing-function:ease,cubic-bezier(.2,.8,.4,1);"), css);
  assert.ok(!report.dropped.some(({ code }) => code === "unsupported_transition_shorthand" || code === "unsupported_transition_targets"));
});

test("import-html preserves transition targets separately from unrelated state changes", async (t) => {
  const ws = await workspace(t);
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head><style>
    .menu { color: #123456; transition: color .2s ease; -webkit-mask-image: linear-gradient(90deg, #000 82%, transparent); mask-image: linear-gradient(90deg, #000 82%, transparent); }
    .menu:hover { color: #456789; outline: 2px solid #abcdef; }
    .menu::after { content: ""; opacity: 0; transition: opacity .3s ease; }
    .menu:hover::after { opacity: 1; outline: 1px solid #fedcba; }
  </style></head><body><a id="menu" class="menu" href="#menu">Menu</a></body></html>`);
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const page = parsePageDocument(await ws.read("pages/ja/index.json")), menu = find(page.body, "menu");
  const report = await ws.read("import-report.json"), css = generatePageCss(page);
  assert.equal(menu.style.base.transitionProperty, "color");
  assert.equal(menu.style.base.maskImage, "linear-gradient(90deg,#000 82%,transparent)");
  assert.equal(menu.style.pseudo.after.base.transitionProperty, "opacity");
  assert.match(css, /transition-property:color;/);
  assert.match(css, /transition-property:opacity;/);
  assert.doesNotMatch(css, /transition-property:[^;]*outline/);
  assert.ok(!report.dropped.some(({ code }) => code === "unsupported_transition_targets"));
});

test("Google Fonts import only requests exact CSS2 URLs and rejects redirects", async (t) => {
  const ws = await workspace(t), requests = [];
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head>
    <style>p { font-family: "Noto Sans JP", sans-serif; }</style>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400">
    <link rel="stylesheet" href="https://fonts.googleapis.com.attacker.example/css2?family=Noto+Sans+JP">
    </head><body><p>本文</p></body></html>`);
  ws.deps.fetch = async (url, init) => {
    requests.push({ url, init });
    return new Response(null, { status: 302, headers: { location: "https://attacker.example/font.css" } });
  };
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const styles = await ws.read("site/styles.json"), publicJson = await ws.read("site/public.json"), report = await ws.read("import-report.json");
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0].url).hostname, "fonts.googleapis.com");
  assert.equal(requests[0].init.redirect, "manual");
  assert.equal(styles.fonts, undefined);
  assert.deepEqual(publicJson.origins.resourceOrigins, []);
  assert.ok(report.warnings.some(({ code }) => code === "google_font_requires_registration"));
  assert.ok(report.warnings.some(({ code }) => code === "remote_stylesheet"));
});

test("Google Fonts import combines responsive weight and style declarations", async (t) => {
  const ws = await workspace(t);
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head>
    <style>
      p { font-family: Roboto; font-weight: 400; font-style: normal; }
      @media (min-width: 768px) { p { font-weight: 700; } }
      @media (min-width: 1024px) { p { font-style: italic; } }
    </style>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Roboto:ital,wght@0,1;400,700&display=swap">
    </head><body><p>Text</p></body></html>`);
  const faces = [
    [400, "normal"], [700, "normal"], [400, "italic"], [700, "italic"]
  ].map(([weight, style]) => `@font-face{font-family:Roboto;font-style:${style};font-weight:${weight};src:url(https://fonts.gstatic.com/s/roboto/v1/${weight}-${style}.woff2) format("woff2")}`).join("\n");
  ws.deps.fetch = async () => new Response(faces, { status: 200, headers: { "content-type": "text/css" } });
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const styles = await ws.read("site/styles.json");
  assert.deepEqual(styles.fonts.map(({ weight, style }) => `${weight}-${style}`).sort(), ["400-normal", "700-italic", "700-normal"]);
});

test("import-html stores print and selection styles as editable conditions", async (t) => {
  const ws = await workspace(t);
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head><style>
    ::selection { background: #e4d6c3; color: #2b2824; }
    @media print {
      .hide { display: none; }
      .note::after { display: none; }
    }
    #hide { transition: color .2s; }
    .hide:hover { color: #333333; }
    </style></head><body><main><p>選択する文</p><button id="hide" class="hide">印刷では隠す</button><span id="note" class="note">注記</span></main></body></html>`);
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const page = await ws.read("pages/ja/index.json"), report = await ws.read("import-report.json"), css = generatePageCss(page);
  const root = page.body[0], button = find(page.body, "hide"), note = find(page.body, "note");
  assert.deepEqual(root.style.when.find(({ media }) => media === "selection")?.declarations, { color: "#2b2824", backgroundColor: "#e4d6c3" });
  assert.ok(button.style.when.some(({ media, declarations }) => media === "print" && declarations.display === "none"));
  assert.ok(note.style.pseudo.after);
  assert.ok(note.style.when.some(({ media, pseudo, declarations }) => media === "print" && pseudo === "after" && declarations.display === "none"));
  assert.equal(button.style.base.transitionDuration, ".2s");
  assert.match(css, /@media print\{/);
  assert.match(css, /::selection\{/);
  assert.ok(!report.dropped.some(({ code }) => ["unsupported_media", "unsupported_pseudo_element"].includes(code)));
  assert.ok(!report.dropped.some(({ code }) => code === "unsupported_transition_targets"));
  assert.throws(() => parsePageDocument({ ...page, body: [{ ...root, style: { ...root.style, when: [{ media: "selection", declarations: { fontSize: "14px" } }] } }] }));
});

test("import proposes site breakpoints only for an empty site", async (t) => {
  const ws = await workspace(t);
  await writeFile(join(ws.out, ".niho", "context.json"), JSON.stringify({
    formatVersion: 1, siteId, pages: [], publicPaths: [],
    breakpointSettings: { version: "v1", settings: { base: { name: "PC", previewWidth: 1280 }, breakpoints: [] } }
  }));
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head><style>
    @media (max-width: 639px) { p { color: red; } }
    @media (min-width: 900px) { p { color: blue; } }
    </style></head><body><p>本文</p></body></html>`);
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const context = await ws.read(".niho/context.json");
  assert.deepEqual(context.pendingBreakpointSettings.breakpoints.map(({ minWidth }) => minWidth), [640, 900]);
  assert.equal(context.breakpointSettings.version, "v1");
});

test("nested symlinks and missing local assets stop before writing or uploading", async (t) => {
  const ws = await workspace(t);
  await mkdir(join(ws.root, "outside"));
  await writeFile(join(ws.root, "outside", "photo.png"), Buffer.from([1, 2, 3]));
  await symlink(join(ws.root, "outside"), join(ws.input, "linked"));
  await writeFile(join(ws.input, "index.html"), '<!doctype html><html><body><img src="linked/photo.png" alt="写真"></body></html>');
  await assert.rejects(runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps), (error) => error.code === "import_unsafe_input");
  await rm(join(ws.input, "linked"));
  await assert.rejects(runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps), (error) => error.code === "import_missing_file");
  assert.equal(ws.uploads.length, 0);
  await assert.rejects(readFile(join(ws.out, "pages", "ja", "index.json")));
});

test("multiple HTML pages share assets and scripts and commit only after all pages convert", async (t) => {
  const ws = await workspace(t);
  await writeFile(join(ws.input, "photo.png"), Buffer.from([1, 2, 3]));
  const document = (title) => `<!doctype html><html><head><title>${title}</title><style>:root{--accent:#123456;--family:'Noto Sans JP'} p{color:var(--accent);font-family:var(--family);font-weight:400}</style>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400"></head>
    <body><p>${title}</p><a id="next" href="./second.html?from=first#section">次へ</a><img src="photo.png" alt="写真"><script type="module">document.body.dataset.ready = 'yes';</script></body></html>`;
  ws.deps.fetch = async () => new Response('@font-face{font-family:"Noto Sans JP";font-weight:400;font-style:normal;src:url(https://fonts.gstatic.com/s/noto/v1/regular.woff2) format("woff2");unicode-range:U+0020-007E}',
    { status: 200, headers: { "content-type": "text/css" } });
  await writeFile(join(ws.input, "first.html"), document("一"));
  await writeFile(join(ws.input, "second.html"), '<!doctype html><html><body><img src="missing.png" alt="写真"></body></html>');
  const oldStyles = await readFile(join(ws.out, "site", "styles.json"), "utf8");
  await assert.rejects(runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps), (error) => error.code === "import_missing_file");
  assert.equal(await readFile(join(ws.out, "site", "styles.json"), "utf8"), oldStyles);
  await assert.rejects(readFile(join(ws.out, "pages", "ja", "first.json")));
  ws.uploads.length = 0;
  await writeFile(join(ws.input, "second.html"), document("二"));
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const report = await ws.read("import-report.json"), styles = await ws.read("site/styles.json");
  assert.deepEqual(report.pages.map(({ page }) => page.pageId), ["first", "second"]);
  assert.deepEqual(styles.scripts[0].pages, ["first", "second"]);
  assert.equal(styles.scripts.length, 1);
  assert.equal(styles.fonts.length, 1);
  assert.ok((await ws.read("site/public.json")).origins.resourceOrigins.includes("https://fonts.gstatic.com"));
  assert.equal(ws.uploads.length, 1);
  assert.equal((await ws.read("pages/ja/second.json")).title, "二");
  assert.equal(find((await ws.read("pages/ja/first.json")).body, "next").attrs.href, "/second?from=first#section");
});

test("conditional cascade restores shorthands at boundaries and honors normal importance", async (t) => {
  const ws = await workspace(t);
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head><style>
    .card { padding: 10px; color: red !important; }
    @media (max-width: 639px) { .card { padding-left: 20px; } }
    .card:hover { color: blue; background-color: green; }
    .card::before { content: "x"; color: red !important; }
    .card:hover::before { color: blue; opacity: .5; }
  </style></head><body><div id="card" class="card">本文</div></body></html>`);
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const card = find((await ws.read("pages/ja/index.json")).body, "card");
  assert.equal(card.style.base.paddingLeft, "20px");
  assert.equal(card.style.responsive.find(({ minWidth }) => minWidth === 640).declarations.padding, "10px");
  assert.equal(card.style.states.hover.color, undefined);
  assert.equal(card.style.states.hover.backgroundColor, "green");
  assert.equal(card.style.pseudo.before.states.hover.color, undefined);
  assert.equal(card.style.pseudo.before.states.hover.opacity, ".5");
});

test("imports grouped definitions, wrapped choices, empty SVG paths and font shorthands without phantom pseudos", async (t) => {
  const ws = await workspace(t);
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head><style>
    :root { --ease: cubic-bezier(.2,.7,.2,1); --family: serif; }
    *, *::before, *::after { box-sizing: border-box; }
    body { font: 400 15.5px/2.05 var(--family); }
    h1 { font: italic 600 clamp(20px, 4vw, 40px)/1.2 var(--family); animation: appear 2s .2s var(--ease) both; }
    @keyframes appear { from { opacity: 0; } to { opacity: 1; } }
  </style></head><body><h1>見出し</h1><svg><path d="" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></path></svg>
    <dl><div><dt>項目</dt><dd>内容</dd></div></dl><iframe title="地図" src="https://example.org"></iframe>
    <label><input type="checkbox">確認</label></body></html>`);
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const page = await ws.read("pages/ja/index.json"), report = await ws.read("import-report.json");
  const root = page.body[0], heading = root.children.find((node) => node.tag === "h1");
  assert.equal(root.style.base.fontSize, "15.5px");
  assert.equal(root.style.base.lineHeight, "2.05");
  assert.equal(heading.style.base.fontSize, "clamp(20px,4vw,40px)");
  assert.equal(heading.style.base.animationTimingFunction, "var(--ease)");
  assert.equal(root.style.pseudo, undefined);
  const path = root.children.find((node) => node.tag === "svg").children[0];
  assert.equal(path.attrs?.d, undefined);
  assert.equal(path.attrs?.strokeWidth, "1.5");
  assert.equal(path.attrs?.strokeLinecap, "round");
  assert.equal(path.attrs?.strokeLinejoin, "round");
  assert.ok(report.rewrites.some(({ code }) => code === "grouped_definition_list"));
  assert.ok(report.dropped.some(({ code }) => code === "rewritten_attribute"));
  assert.ok(!report.dropped.some(({ code, attribute }) => code === "unsupported_attribute" && attribute === "stroke-width"));
});

test("preserves pseudo elements generated only within a width range", async (t) => {
  const ws = await workspace(t);
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head><style>
    .badge::after { display: block; width: 20px; }
    @media (min-width: 900px) { .badge::after { content: ""; } }
    @media (min-width: 1200px) { .badge::after { content: none; } }
  </style></head><body><div id="badge" class="badge">本文</div></body></html>`);
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const layer = find((await ws.read("pages/ja/index.json")).body, "badge").style.pseudo.after;
  assert.equal(layer.content, "");
  assert.equal(layer.base.display, "none");
  assert.equal(layer.responsive.find(({ minWidth }) => minWidth === 900).declarations.display, "block");
  assert.equal(layer.responsive.find(({ minWidth }) => minWidth === 1200).declarations.display, "none");
});

test("reads escaped raster data URLs and reports SVG backgrounds for rasterization", async (t) => {
  const ws = await workspace(t);
  await writeFile(join(ws.input, "index.html"), `<!doctype html><html><head><style>
    :root { color: red; }
    .raster { background-image: url("data:image/png,%89PNG"); }
    .vector { background-image: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'/%3E"); }
  </style></head><body><div id="raster" class="raster"></div><div class="vector"></div></body></html>`);
  await runImportHtml(ws.input, ws.out, { locale: "ja" }, ws.deps);
  const page = await ws.read("pages/ja/index.json"), report = await ws.read("import-report.json");
  assert.equal(page.body[0].style.base.color, "red");
  assert.equal(find(page.body, "raster").style.base.backgroundImage.asset.provider, "studio-upload");
  assert.deepEqual([...ws.uploads[0].bytes], [0x89, 0x50, 0x4e, 0x47]);
  assert.ok(report.warnings.some(({ code }) => code === "svg_data_uri_requires_rasterization"));
});
