import assert from "node:assert/strict";
import { publicNodeSelector } from "./public-selector.mjs";
import { test } from "node:test";
import { cssForSitePresentation, initializeSitePresentation, parsePageDocument, parseSitePresentation, presentationAssetDocument } from "@niho/web/core";
import { renderPageToHtml, renderSitePageToHtml } from "@niho/web/server";
import { createExternalFramePolicy } from "@niho/web";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SitePageRenderer } from "@niho/web/react";
import { samePresentationRuntimeDocument } from "../dist/presentation-runtime.js";

const element = (id, tag, text, style) => ({ type: "element", id, tag, ...(style ? { style } : {}), children: text === undefined ? [] : [{ type: "text", text }] });
const page = (siteId, locale, pageId, body) => ({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title: pageId, tokens: {}, body });
test("presentation runtime can be reused across style and text-only immutable edits", () => {
  const before = parsePageDocument(page("synthetic", "ja", "home", [element("heading", "h1", "Before", { base: { fontSize: 28 } })]));
  const heading = before.body[0];
  const styled = { ...before, body: [{ ...heading, style: { ...heading.style, base: { ...heading.style.base, fontSize: 29 } } }] };
  assert.equal(samePresentationRuntimeDocument(before, styled), true);
  const textChanged = { ...styled, body: [{ ...styled.body[0], children: [{ type: "text", text: "After" }] }] };
  assert.equal(samePresentationRuntimeDocument(styled, textChanged), true);
  const structureChanged = { ...styled, body: [{ ...styled.body[0], children: [...styled.body[0].children, element("extra", "span", "New")] }] };
  assert.equal(samePresentationRuntimeDocument(styled, structureChanged), false);
  const attributeChanged = { ...styled, body: [{ ...styled.body[0], attrs: { id: "new-id" } }] };
  assert.equal(samePresentationRuntimeDocument(styled, attributeChanged), false);

  const loopBefore = parsePageDocument(page("synthetic", "ja", "loop", [{
    type: "element", id: "loop", tag: "div", interaction: { type: "loop-box", speed: 60, pauseOnHover: true },
    children: [{ ...element("card", "div", undefined, { base: { backgroundColor: "#fff" } }), children: [element("loop-text", "p", "Before")] }]
  }]));
  const loopRoot = loopBefore.body[0];
  const card = loopRoot.children[0];
  const cardText = card.children[0];
  const loopTextChanged = { ...loopBefore, body: [{ ...loopRoot, children: [{ ...card, children: [{ ...cardText, children: [{ type: "text", text: "After" }] }] }] }] };
  const loopStyleChanged = { ...loopBefore, body: [{ ...loopRoot, children: [{ ...card, style: { ...card.style, base: { ...card.style.base, backgroundColor: "#f00" } } }] }] };
  assert.equal(samePresentationRuntimeDocument(loopBefore, loopTextChanged), false);
  assert.equal(samePresentationRuntimeDocument(loopBefore, loopStyleChanged), false);
});
const site = (siteId = "synthetic", locale = "en") => ({
  schemaVersion: 1, siteId, locale, version: "site-v7:deps-a1", reset: "neutral-v1", tokens: {},
  layout: { base: { display: "flex", flexDirection: "column", alignItems: "center", width: "100%" } },
  fonts: [{ family: "Synthetic Sans", sources: [{ url: "https://media.example.test/fonts/synthetic.woff2", format: "woff2" }], weight: "100 900", display: "swap", unicodeRange: "U+0000-00FF" }],
  shared: {
    header: page(siteId, locale, "shared-header", [element("header-nav", "header", "Shared header")]),
    footer: page(siteId, locale, "shared-footer", [element("footer-note", "footer", "Shared footer")]),
  },
});
const siteWithMenu = (siteId = "synthetic", locale = "en") => {
  const presentation = site(siteId, locale);
  presentation.shared.header.body[0].children.push({ type: "element", id: "menu-trigger-node", tag: "a", attrs: { id: "menu-trigger", href: "#site-menu" }, children: [{ type: "text", text: "Menu" }] });
  presentation.overlays = [{ id: "site-menu", label: "Site menu", triggerIds: ["menu-trigger"], closeIds: ["menu-close"], document:
    page(siteId, locale, "shared-menu", [{ type: "element", id: "menu-panel", tag: "nav", children: [
      { type: "element", id: "menu-first", tag: "a", attrs: { href: "/one" }, children: [{ type: "text", text: "First menu item" }] },
      { type: "element", id: "menu-close-node", tag: "a", attrs: { id: "menu-close", href: "#site-menu" }, children: [{ type: "text", text: "Close" }] },
    ] }]) }];
  return presentation;
};

test("public runtime toggles VideoWithButton by click and native media events, then cleans up", async () => {
  const document = page("synthetic", "en", "video", [{ type: "element", id: "video-box", tag: "div", interaction: { type: "video-toggle" }, children: [
    { type: "element", id: "movie", tag: "video", attrs: { src: "/intro.mp4", "aria-label": "Intro", controls: true }, children: [] },
    { type: "element", id: "toggle", tag: "button", attrs: { type: "button", "aria-label": "動画を視聴", "aria-pressed": "false" }, children: [{ type: "text", text: "見る" }] }
  ] }]);
  const dom = new JSDOM(`<!doctype html><body>${renderPageToHtml(document)}</body>`), video = dom.window.document.querySelector("video"), control = dom.window.document.querySelector("button");
  let paused = true, plays = 0, pauses = 0;
  Object.defineProperty(video, "paused", { configurable: true, get: () => paused });
  Object.defineProperty(video, "ended", { configurable: true, get: () => false });
  video.play = () => { plays++; paused = false; video.dispatchEvent(new dom.window.Event("play")); return Promise.resolve(); };
  video.pause = () => { pauses++; paused = true; video.dispatchEvent(new dom.window.Event("pause")); };
  const cleanup = initializeSitePresentation(dom.window.document);
  control.click(); await Promise.resolve();
  // 英語のページなので、再生中の文言は英語になる。
  assert.equal(plays, 1); assert.equal(control.getAttribute("aria-label"), "Pause video"); assert.equal(control.getAttribute("aria-pressed"), "true"); assert.equal(control.textContent, "Pause");
  control.click(); assert.equal(pauses, 1); assert.equal(control.getAttribute("aria-label"), "動画を視聴"); assert.equal(control.getAttribute("aria-pressed"), "false"); assert.equal(control.textContent, "見る");
  paused = false; video.dispatchEvent(new dom.window.Event("play")); assert.equal(control.getAttribute("aria-pressed"), "true", "native controls also synchronize the button");
  cleanup(); assert.equal(control.getAttribute("aria-label"), "動画を視聴"); assert.equal(control.getAttribute("aria-pressed"), "false"); assert.equal(control.textContent, "見る");
  control.click(); assert.equal(plays, 1, "cleanup removes the binding"); dom.window.close();
});

test("Lottie runtime mounts only the fixed canonical iframe when motion is allowed and fully cleans up", () => {
  const document = page("synthetic", "en", "lottie", [{ type: "element", id: "motion", tag: "div", embed: { provider: "lottie", title: "Calm loading animation", source: "https://lottie.host/123e4567-e89b-42d3-a456-426614174000/calm.json" }, children: [] }]);
  const dom = new JSDOM(`<!doctype html><body>${renderPageToHtml(document)}</body>`), root = dom.window.document.querySelector('[data-nw-embed="lottie"]');
  assert.ok(root.querySelector('[data-nw-lottie-fallback][role="img"]')); assert.equal(root.querySelector("iframe"), null, "SSR is static");
  let reduced = false, listeners = [];
  dom.window.matchMedia = () => ({ get matches() { return reduced; }, addEventListener: (_type, listener) => listeners.push(listener), removeEventListener: (_type, listener) => { listeners = listeners.filter((entry) => entry !== listener); } });
  const editCleanup = initializeSitePresentation(dom.window.document, { interactive: false });
  assert.equal(root.querySelector("iframe"), null, "edit mode never loads the player"); editCleanup();
  reduced = true;
  const cleanup = initializeSitePresentation(dom.window.document);
  assert.equal(root.querySelector("iframe"), null, "reduced motion prevents the initial request");
  reduced = false; listeners.forEach((listener) => listener(new dom.window.Event("change")));
  const frame = root.querySelector("iframe");
  assert.equal(frame.getAttribute("src"), "https://lottie.host/embed/123e4567-e89b-42d3-a456-426614174000/calm.json");
  assert.equal(frame.getAttribute("sandbox"), "allow-scripts"); assert.equal(frame.getAttribute("referrerpolicy"), "no-referrer"); assert.equal(frame.getAttribute("loading"), "lazy");
  assert.equal(frame.getAttribute("title"), "Calm loading animation"); assert.equal(frame.getAttribute("tabindex"), "-1"); assert.equal(frame.style.pointerEvents, "none");
  assert.equal(frame.hasAttribute("allow"), false); assert.equal(frame.hasAttribute("allowfullscreen"), false);
  reduced = true; listeners.forEach((listener) => listener(new dom.window.Event("change"))); assert.equal(root.querySelector("iframe"), null);
  reduced = false; listeners.forEach((listener) => listener(new dom.window.Event("change"))); assert.ok(root.querySelector("iframe"));
  const fallback = root.querySelector('[data-nw-lottie-fallback]'); cleanup();
  assert.equal(root.querySelector("iframe"), null); assert.ok(fallback.isConnected); assert.equal(listeners.length, 0);
  reduced = false; listeners.forEach((listener) => listener(new dom.window.Event("change"))); assert.equal(root.querySelector("iframe"), null);
  root.dataset.nwLottieSource = "https://untrusted.example/animation.json";
  const invalidCleanup = initializeSitePresentation(dom.window.document); assert.equal(root.querySelector("iframe"), null, "runtime revalidates the canonical origin"); invalidCleanup(); dom.window.close();
});

test("Facebook runtime waits for explicit activation, revalidates canonical data and keeps the link fallback", () => {
  const source = "https://www.facebook.com/example.page/posts/123456789";
  const document = page("synthetic", "ja", "facebook", [{ type: "element", id: "post", tag: "div", embed: { provider: "facebook", title: "Facebook のお知らせ", source }, children: [] }]);
  const dom = new JSDOM(`<!doctype html><body>${renderPageToHtml(document)}</body>`), root = dom.window.document.querySelector('[data-nw-embed="facebook"]');
  const button = root.querySelector("[data-nw-facebook-load]"), link = root.querySelector("[data-nw-facebook-link]");
  assert.equal(root.querySelector("iframe"), null); assert.equal(button.hidden, true); assert.equal(link.getAttribute("href"), source);
  const staticCleanup = initializeSitePresentation(dom.window.document, { interactive: false });
  assert.equal(button.hidden, true); button.click(); assert.equal(root.querySelector("iframe"), null); staticCleanup();
  const cleanup = initializeSitePresentation(dom.window.document);
  assert.equal(button.hidden, false); assert.equal(root.querySelector("iframe"), null, "runtime reveal alone makes no third-party request");
  button.click();
  const frame = root.querySelector("iframe[data-nw-facebook-frame]");
  assert.equal(root.querySelector("[data-nw-facebook-status]").style.visibility, "hidden");
  assert.equal(frame.getAttribute("src"), "https://www.facebook.com/plugins/post.php?href=https%3A%2F%2Fwww.facebook.com%2Fexample.page%2Fposts%2F123456789");
  assert.equal(frame.getAttribute("title"), "Facebook のお知らせ"); assert.equal(frame.getAttribute("sandbox"), "allow-scripts allow-same-origin");
  assert.equal(frame.getAttribute("referrerpolicy"), "no-referrer"); assert.equal(frame.getAttribute("loading"), "lazy");
  assert.equal(frame.hasAttribute("allow"), false); assert.equal(frame.hasAttribute("allowfullscreen"), false); assert.equal(link.isConnected, true); assert.equal(button.hidden, true);
  cleanup(); assert.equal(root.querySelector("iframe"), null); assert.equal(button.hidden, true); assert.equal(link.isConnected, true);
  assert.equal(root.querySelector("[data-nw-facebook-status]").style.visibility, "");
  button.click(); assert.equal(root.querySelector("iframe"), null, "cleanup removes the activation listener");
  root.dataset.nwFacebookSource = "https://evil.example/post"; link.setAttribute("href", "https://evil.example/post");
  const invalidCleanup = initializeSitePresentation(dom.window.document); assert.equal(button.hidden, true); button.click(); assert.equal(root.querySelector("iframe"), null); invalidCleanup(); dom.window.close();
});

test("X runtime は別originの固定HTTPS endpointが無いか不正ならfail closedにする", () => {
  const source = "https://x.com/example/status/1234567890123456789";
  const document = page("synthetic", "ja", "x", [{ type: "element", id: "x", tag: "div", embed: { provider: "x", source, title: "X のお知らせ" }, children: [] }]);
  for (const xPostFrameUrl of [undefined, "http://frame.example.test/x.html", "https://user@frame.example.test/x.html", "https://frame.example.test/x.html?mode=post", "https://frame.example.test/x.html#post", "https://site.example.test/x.html"]) {
    const dom = new JSDOM(`<!doctype html><body>${renderPageToHtml(document)}</body>`, { url: "https://site.example.test/page" });
    const root = dom.window.document.querySelector('[data-nw-embed="x"]'), button = root.querySelector("[data-nw-social-load]");
    const cleanup = initializeSitePresentation(dom.window.document, { ...(xPostFrameUrl ? { xPostFrameUrl } : {}) });
    assert.equal(button.hidden, true, xPostFrameUrl); button.click(); assert.equal(root.querySelector("iframe"), null, xPostFrameUrl); cleanup(); dom.window.close();
  }
});

test("X runtime は明示操作後だけ固定endpointへcanonical URLだけを渡しcleanupする", () => {
  const source = "https://x.com/example/status/1234567890123456789", xPostFrameUrl = "https://frame.example.test/widgets/x-post.html";
  const document = page("synthetic", "ja", "x", [{ type: "element", id: "x", tag: "div", embed: { provider: "x", source, title: "X のお知らせ" }, children: [] }]);
  const dom = new JSDOM(`<!doctype html><body>${renderPageToHtml(document)}</body>`, { url: "https://site.example.test/page" });
  const root = dom.window.document.querySelector('[data-nw-embed="x"]'), button = root.querySelector("[data-nw-social-load]");
  const staticCleanup = initializeSitePresentation(dom.window.document, { interactive: false, xPostFrameUrl }); assert.equal(button.hidden, true); staticCleanup();
  const cleanup = initializeSitePresentation(dom.window.document, { xPostFrameUrl });
  assert.equal(button.hidden, false); assert.equal(root.querySelector("iframe"), null, "buttonを表示しただけでは外部通信しない");
  button.click();
  const frame = root.querySelector("iframe[data-nw-x-frame]"), frameUrl = new URL(frame.getAttribute("src"));
  assert.equal(`${frameUrl.origin}${frameUrl.pathname}`, xPostFrameUrl); assert.deepEqual([...frameUrl.searchParams], [["url", source]]);
  assert.match(frame.getAttribute("src"), /\?url=https%3A%2F%2Fx\.com%2Fexample%2Fstatus%2F1234567890123456789$/u);
  assert.equal(frame.hasAttribute("srcdoc"), false); assert.equal(frame.getAttribute("sandbox"), "allow-scripts allow-same-origin"); assert.equal(frame.getAttribute("referrerpolicy"), "no-referrer");
  assert.equal(frame.getAttribute("loading"), "lazy"); assert.equal(frame.getAttribute("title"), "X のお知らせ"); assert.equal(frame.hasAttribute("allow"), false); assert.equal(frame.hasAttribute("allowfullscreen"), false);
  assert.equal(root.querySelector("[data-nw-social-status]").style.visibility, "hidden"); assert.equal(button.hidden, true); assert.ok(root.querySelector("[data-nw-social-link]").isConnected);
  assert.match(root.querySelector("[data-nw-x-fallback][role=status]").textContent, /表示されない場合/);
  cleanup();
  assert.equal(root.querySelector("iframe"), null); assert.equal(root.querySelector("[data-nw-x-fallback]"), null); assert.equal(button.hidden, true); assert.equal(root.querySelector("[data-nw-social-status]").style.visibility, "");
  button.click(); assert.equal(root.querySelector("iframe"), null, "cleanup は activation listener も除く"); dom.window.close();
});

test("X runtime は初期化後のcanonical sourceまたは外部リンク改変も拒否する", () => {
  const source = "https://x.com/example/status/1234567890123456789";
  const document = page("synthetic", "ja", "x", [{ type: "element", id: "x", tag: "div", embed: { provider: "x", source, title: "X のお知らせ" }, children: [] }]);
  for (const tamper of ["source", "link"]) {
    const dom = new JSDOM(`<!doctype html><body>${renderPageToHtml(document)}</body>`, { url: "https://site.example.test/page" });
    const root = dom.window.document.querySelector('[data-nw-embed="x"]'), button = root.querySelector("[data-nw-social-load]");
    const cleanup = initializeSitePresentation(dom.window.document, { xPostFrameUrl: "https://frame.example.test/widgets/x-post.html" });
    if (tamper === "source") root.dataset.nwSocialSource = "https://evil.example.test/post";
    else root.querySelector("[data-nw-social-link]").setAttribute("href", "https://evil.example.test/post");
    button.click(); assert.equal(root.querySelector("iframe"), null, tamper); cleanup(); dom.window.close();
  }
});

test("Instagram runtime は明示操作後だけopaque srcdocを生成してcleanupする", () => {
  const source = "https://www.instagram.com/reel/AbCdEf12345/";
  const document = page("synthetic", "ja", "instagram", [{ type: "element", id: "instagram", tag: "div", embed: { provider: "instagram", source, title: "Instagram のお知らせ" }, children: [] }]);
  const dom = new JSDOM(`<!doctype html><body>${renderPageToHtml(document)}</body>`, { url: "https://site.example.test/page" });
  const root = dom.window.document.querySelector('[data-nw-embed="instagram"]'), button = root.querySelector("[data-nw-social-load]");
  const cleanup = initializeSitePresentation(dom.window.document); assert.equal(button.hidden, false); assert.equal(root.querySelector("iframe"), null);
  button.click(); const frame = root.querySelector("iframe[data-nw-instagram-frame]"), srcdoc = frame.getAttribute("srcdoc");
  assert.equal(frame.hasAttribute("src"), false); assert.equal(frame.getAttribute("sandbox"), "allow-scripts"); assert.ok(srcdoc.includes("instagram-media")); assert.ok(srcdoc.includes("https://www.instagram.com/embed.js")); assert.ok(srcdoc.includes(source));
  assert.ok(srcdoc.includes(">Instagram で投稿を見る</a>"), "the link inside the frame follows the page locale");
  cleanup(); assert.equal(root.querySelector("iframe"), null); assert.equal(button.hidden, true); dom.window.close();

  const english = new JSDOM(`<!doctype html><body>${renderPageToHtml({ ...document, locale: "en" })}</body>`, { url: "https://site.example.test/page" });
  const englishRoot = english.window.document.querySelector('[data-nw-embed="instagram"]'), englishCleanup = initializeSitePresentation(english.window.document);
  englishRoot.querySelector("[data-nw-social-load]").click();
  assert.ok(englishRoot.querySelector("iframe[data-nw-instagram-frame]").getAttribute("srcdoc").includes(">View the post on Instagram</a>"));
  englishCleanup(); english.window.close();
});

test("Loop Box fills the viewport with inert safe copies, pauses, honors reduced motion and cleans up", async () => {
  const document = page("synthetic", "en", "loop", [{ type: "element", id: "loop", tag: "div", interaction: { type: "loop-box", speed: 60, pauseOnHover: true },
    attrs: { "aria-label": "Highlights" }, style: { base: { display: "flex", flexDirection: "row", gap: 0, overflow: "hidden" } }, children: [
      { type: "element", id: "link", tag: "a", attrs: { id: "featured", href: "/details" }, children: [{ type: "text", text: "Original link" }] },
      { type: "element", id: "photo", tag: "img", attrs: { src: "/photo.webp", alt: "Photo", width: 200, height: 100 }, children: [] }
    ] }]);
  const dom = new JSDOM(`<!doctype html><body>${renderPageToHtml(document)}</body>`, { url: "https://example.test" });
  const root = dom.window.document.querySelector("[data-nw-loop-box]"), track = root.querySelector("[data-nw-loop-box-track]"), mount = root.querySelector("[data-nw-loop-box-clones]");
  Object.defineProperty(root, "clientWidth", { configurable: true, value: 500 });
  root.getBoundingClientRect = () => ({ width: 500, height: 100, top: 0, right: 500, bottom: 100, left: 0, x: 0, y: 0, toJSON() {} });
  track.getBoundingClientRect = () => ({ width: 200, height: 100, top: 0, right: 200, bottom: 100, left: 0, x: 0, y: 0, toJSON() {} });
  let reduced = false, mediaListeners = [];
  dom.window.matchMedia = () => ({ get matches() { return reduced; }, addEventListener: (_type, listener) => mediaListeners.push(listener), removeEventListener: (_type, listener) => { mediaListeners = mediaListeners.filter((entry) => entry !== listener); } });
  const animations = [];
  dom.window.HTMLElement.prototype.animate = function (frames, options) {
    const animation = { frames, options, pauses: 0, plays: 0, cancelled: false, pause() { this.pauses++; }, play() { this.plays++; }, cancel() { this.cancelled = true; } };
    animations.push(animation); return animation;
  };
  const cleanup = initializeSitePresentation(dom.window.document);
  assert.equal(mount.children.length, 5, "copies cover the 500px viewport beyond one 200px sequence");
  assert.equal(animations.length, 6); assert.equal(animations[0].options.duration, 200 / 60 * 1000); assert.equal(animations[0].frames[1].transform, "translate3d(-200px,0,0)");
  const copy = mount.firstElementChild;
  assert.equal(copy.getAttribute("aria-hidden"), "true"); assert.equal(copy.hasAttribute("inert"), true);
  assert.equal(copy.hasAttribute("data-nw-loop-box-track"), false, "runtime markers are not duplicated");
  assert.equal(copy.querySelector("#featured"), null); assert.equal(copy.querySelector("a").hasAttribute("href"), false); assert.equal(copy.querySelector("a").tabIndex, -1);
  assert.equal(copy.querySelector("img").getAttribute("src"), "/photo.webp"); assert.equal(copy.querySelector("img").getAttribute("loading"), "lazy");
  assert.notEqual(copy.querySelector("img").style.visibility, "hidden", "image marquees keep their visual content");
  assert.equal(root.querySelector('[data-nw-loop-box-track] #featured').getAttribute("href"), "/details", "the accessible original is unchanged");
  root.dispatchEvent(new dom.window.MouseEvent("mouseenter")); assert.ok(animations.every((animation) => animation.pauses === 1));
  root.dispatchEvent(new dom.window.MouseEvent("mouseleave")); assert.ok(animations.every((animation) => animation.plays === 1));
  reduced = true; mediaListeners.forEach((listener) => listener(new dom.window.Event("change"))); await new Promise((resolve) => dom.window.setTimeout(resolve, 0));
  assert.equal(mount.children.length, 0); assert.ok(animations.every((animation) => animation.cancelled));
  reduced = false; mediaListeners.forEach((listener) => listener(new dom.window.Event("change"))); await new Promise((resolve) => dom.window.setTimeout(resolve, 0));
  assert.equal(mount.children.length, 5);
  const count = animations.length; cleanup(); assert.equal(mount.children.length, 0); assert.equal(root.getAttribute("style"), null);
  dom.window.dispatchEvent(new dom.window.Event("resize")); await new Promise((resolve) => dom.window.setTimeout(resolve, 0));
  assert.equal(mount.children.length, 0); assert.equal(animations.length, count, "cleanup removes resize and media listeners");
  root.dataset.nwLoopSpeed = "0"; const stopped = initializeSitePresentation(dom.window.document);
  assert.equal(mount.children.length, 0); assert.equal(animations.length, count, "speed 0 keeps the original static"); stopped(); dom.window.close();
});

test("Loop Box flexDirection selects the horizontal or vertical axis and reverse sign", () => {
  for (const [direction, expected] of [["row", "translate3d(-100px,0,0)"], ["row-reverse", "translate3d(100px,0,0)"], ["column", "translate3d(0,-100px,0)"], ["column-reverse", "translate3d(0,100px,0)"]]) {
    const document = page("synthetic", "en", `loop-${direction}`, [{ type: "element", id: "loop", tag: "div", interaction: { type: "loop-box", speed: 50, pauseOnHover: false },
      style: { base: { display: "flex", flexDirection: direction, gap: 0, overflow: "hidden" } }, children: [element("card", "p", "Card")] }]);
    const dom = new JSDOM(`<!doctype html><body>${renderPageToHtml(document)}</body>`), root = dom.window.document.querySelector("[data-nw-loop-box]"), track = root.querySelector("[data-nw-loop-box-track]");
    Object.defineProperties(root, { clientWidth: { configurable: true, value: 300 }, clientHeight: { configurable: true, value: 300 } });
    root.getBoundingClientRect = () => ({ width: 300, height: 300, top: 0, right: 300, bottom: 300, left: 0, x: 0, y: 0, toJSON() {} });
    track.getBoundingClientRect = () => ({ width: 100, height: 100, top: 0, right: 100, bottom: 100, left: 0, x: 0, y: 0, toJSON() {} });
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    let frames; dom.window.HTMLElement.prototype.animate = (keyframes) => { frames ??= keyframes; return { cancel() {}, pause() {}, play() {} }; };
    const cleanup = initializeSitePresentation(dom.window.document);
    assert.equal(frames[1].transform, expected, direction); cleanup(); dom.window.close();
  }
});

test("native presentation is generic and canvas/SSR share one reset, font and scoped composition", () => {
  const document = page("synthetic-two", "fr", "business", [element("body-copy", "p", "Body copy")]);
  const presentation = site("synthetic-two", "fr");
  const parsed = parseSitePresentation(presentation, document);
  const output = cssForSitePresentation(parsed, document);
  const html = renderSitePageToHtml(document, parsed);
  assert.match(output.css, /@font-face\{font-family:"Synthetic Sans"/);
  assert.match(output.css, /:where\(h1,h2,h3,h4,h5,h6,p,ul,ol,dl,dd,figure,blockquote\)\{margin:0;padding:0\}/);
  assert.match(output.css, /details:not\(\[open\]\)>:not\(summary\)\{display:none!important\}/);
  assert.match(output.css, /summary::-webkit-details-marker\{display:none\}/);
  assert.ok(html.includes(output.css));
  for (const text of ["Shared header", "Body copy", "Shared footer"]) assert.ok(html.includes(text), text);
  // 公開出力では、各文書のノードの class がその文書の別名から始まる。layout/header/body/footer が重ならない。
  const owners = [...html.matchAll(/data-nw-node="[^"]+" class="(nw[0-9a-z]+)-[0-9a-z]+"/g)].map((match) => match[1]);
  assert.ok(new Set(owners).size >= 3, "layout/header/body/footer scopes must not collide");
  assert.equal(parsed.siteId, "synthetic-two");
  const dom = new JSDOM(html);
  const root = dom.window.document.querySelector('[data-nw-node="layout"]');
  assert.equal(dom.window.getComputedStyle(root).display, "flex", "native layout must actually match its generated CSS selector");
  const slot = dom.window.document.querySelector('[data-nw-presentation-body]');
  assert.equal(dom.window.getComputedStyle(slot).display, "contents", "composition wrappers must not add authored layout boxes");
  dom.window.close();
});

test("canonical shared page is substituted only in its native slot", () => {
  const presentation = site(), edited = page("synthetic", "en", "shared-header", [element("edited-nav", "header", "Edited header")]);
  const html = renderSitePageToHtml(edited, presentation);
  assert.equal((html.match(/Edited header/g) ?? []).length, 1);
  assert.equal(html.includes("Body copy"), false);
  assert.ok(html.includes("Shared footer"));
});

test("generic second-site overlay renders hidden, substitutes its canonical document and collects it once", () => {
  const document = page("second-site", "fr", "body", [element("body-copy", "p", "Second body")]);
  const presentation = parseSitePresentation(siteWithMenu("second-site", "fr"), document);
  const html = renderSitePageToHtml(document, presentation);
  assert.match(html, /id="site-menu"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*hidden=""/);
  assert.match(html, /id="menu-trigger"[^>]*aria-controls="site-menu"[^>]*aria-expanded="false"[^>]*data-nw-overlay-open="site-menu"/);
  assert.match(html, /id="menu-close"[^>]*data-nw-overlay-close="site-menu"/);
  assert.equal((html.match(/First menu item/g) ?? []).length, 1);
  const edited = page("second-site", "fr", "shared-menu", [element("edited-menu", "nav", "Edited menu")]);
  const editedHtml = renderSitePageToHtml(edited, presentation);
  assert.equal((editedHtml.match(/Edited menu/g) ?? []).length, 1);
  assert.equal(editedHtml.includes("First menu item"), false);
  assert.match(editedHtml, /data-nw-overlay-editing=""/);
  const assets = presentationAssetDocument(edited, presentation);
  assert.equal(assets.body.filter((node) => node.id === "edited-menu").length, 1);
  assert.equal(assets.body.some((node) => node.id === "menu-panel"), false);
});

test("presentation schema rejects hostile resources, mismatched targets, extras and unbounded input", () => {
  const document = page("synthetic", "en", "body", []);
  const reject = (mutate) => { const input = structuredClone(site()); mutate(input); assert.throws(() => parseSitePresentation(input, document)); };
  reject((input) => { input.fonts[0].sources[0].url = "javascript:alert(1)"; });
  reject((input) => { input.fonts[0].sources[0].url = "http://media.example.test/font.woff2"; });
  reject((input) => { input.fonts[0].sources[0].format = "truetype"; });
  reject((input) => { input.fonts[0].unicodeRange = "U+0000-00FF;src:url(x)"; });
  reject((input) => { input.fonts[0].script = "alert(1)"; });
  reject((input) => { input.fonts[0].weight = "900 100"; });
  reject((input) => { input.shared.header.siteId = "other"; });
  reject((input) => { input.shared.footer.pageId = "shared-header"; });
  reject((input) => { input.siteId = "other"; });
  reject((input) => { input.fonts = Array.from({ length: 513 }, () => input.fonts[0]); });
  reject((input) => { input.overlays = siteWithMenu().overlays; input.overlays[0].id = "bad target"; });
  reject((input) => { input.overlays = siteWithMenu().overlays; input.overlays[0].document.siteId = "foreign"; });
  reject((input) => { input.overlays = siteWithMenu().overlays; input.overlays[0].document.pageId = "shared-header"; });
  reject((input) => { input.overlays = siteWithMenu().overlays; input.overlays[0].closeIds = ["menu-trigger"]; });
  reject((input) => { input.overlays = siteWithMenu().overlays; input.overlays.push({ ...structuredClone(input.overlays[0]), id: "menu-trigger", document: { ...input.overlays[0].document, pageId: "second-menu" }, triggerIds: ["second-trigger"], closeIds: ["second-close"] }); });
  reject((input) => { input.overlays = Array.from({ length: 9 }, (_, index) => ({ ...siteWithMenu().overlays[0], id: `menu-${index}`, document: { ...siteWithMenu().overlays[0].document, pageId: `menu-page-${index}` }, triggerIds: [`trigger-${index}`], closeIds: [`close-${index}`] })); });
});

test("trusted overlay runtime opens, traps focus, closes and fully cleans up", () => {
  const document = page("synthetic", "en", "body", []), html = renderSitePageToHtml(document, siteWithMenu());
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: "https://example.test" });
  const root = dom.window.document, toggle = root.getElementById("menu-trigger"), overlay = root.getElementById("site-menu"), closeControl = root.getElementById("menu-close");
  const cleanup = initializeSitePresentation(root);
  root.documentElement.style.overflow = "clip";
  root.documentElement.style.scrollbarGutter = "auto";
  overlay.querySelector("nav").insertAdjacentHTML("afterbegin", '<a href="/hidden" style="display:none">Invisible item</a>');
  toggle.focus(); toggle.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  toggle.click();
  assert.equal(overlay.hidden, false); assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(root.documentElement.style.overflow, "hidden");
  assert.equal(root.activeElement.textContent, "First menu item", "focus starts at a visible content control");
  toggle.focus(); root.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Tab", code: "Tab", bubbles: true, cancelable: true }));
  assert.equal(root.activeElement.textContent, "First menu item", "focus cannot escape the dialog");
  closeControl.focus(); closeControl.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Tab", code: "Tab", bubbles: true, cancelable: true }));
  assert.equal(root.activeElement.textContent, "First menu item", "Tab wraps to the first content control");
  root.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
  assert.equal(overlay.hidden, true); assert.equal(toggle.getAttribute("aria-expanded"), "false"); assert.equal(root.activeElement, toggle); assert.equal(root.documentElement.style.overflow, "clip");
  toggle.click(); assert.equal(overlay.hidden, false);
  const navigation = root.querySelector('[data-nw-node="menu-panel"]').querySelector('a[href="/one"]');
  const event = new dom.window.Event("click", { bubbles: true, cancelable: true });
  navigation.dispatchEvent(event); assert.equal(overlay.hidden, true); assert.equal(event.defaultPrevented, false);
  toggle.click();
  const previewClick = new dom.window.Event("click", { bubbles: true, cancelable: true });
  previewClick.preventDefault(); navigation.dispatchEvent(previewClick);
  assert.equal(overlay.hidden, true); assert.equal(root.activeElement, toggle, "blocked preview navigation returns focus to the opener");
  toggle.click(); assert.equal(overlay.hidden, false); cleanup();
  assert.equal(overlay.hidden, true); assert.equal(root.documentElement.style.overflow, "clip");
  assert.equal(root.documentElement.style.scrollbarGutter, "auto");
  toggle.click(); assert.equal(overlay.hidden, true, "cleanup removes control listeners");
  dom.window.close();
});

test("background asset references remain native through parse, asset collection and render", () => {
  const backgroundImage = { asset: { provider: "synthetic-assets", id: "hero" } };
  const document = page("synthetic", "en", "business", [element("hero", "section", undefined, { base: { width: "100%", height: "5px", backgroundImage } })]);
  const parsed = parsePageDocument(document), presentation = parseSitePresentation(site(), parsed);
  const merged = presentationAssetDocument(parsed, presentation);
  assert.deepEqual(parsed.body[0].style.base.backgroundImage, backgroundImage);
  assert.deepEqual(merged.body.find((node) => node.id === "hero").style.base.backgroundImage, backgroundImage);
  const html = renderSitePageToHtml(parsed, presentation, {}, { assets: { "synthetic-assets:hero": { src: "https://media.example.test/hero.webp" } } });
  for (const declaration of ["background-image:url(\"https://media.example.test/hero.webp\");", "height:5px;", "width:100%;"]) assert.ok(html.includes(declaration), declaration);
  assert.equal(html.includes("min-height:48px"), false);
});

const hostBlocks = {
  Gallery: { props: { variant: { type: "enum", values: ["wide", "compact"], required: true } }, slots: { image: { label: "画像", style: ["height"] } }, component: () => "REAL HOST COMPONENT" },
};
function siteWithHostView() {
  const presentation = site();
  presentation.hostViews = [{
    id: "gallery-wide", block: "Gallery", props: { variant: "wide" },
    document: page("synthetic", "en", "host-gallery-wide", [{ type: "element", id: "gallery-root", tag: "section", children: [
      { type: "element", id: "previous", tag: "a", attrs: { href: "#gallery-root" }, children: [{ type: "text", text: "Previous" }] },
      { type: "element", id: "next", tag: "a", attrs: { href: "#gallery-root" }, children: [{ type: "text", text: "Next" }] },
      { type: "element", id: "pause", tag: "a", attrs: { href: "#gallery-root" }, children: [{ type: "text", text: "Pause" }] },
      { type: "element", id: "slide-one", tag: "div", style: { base: { backgroundImage: { asset: { provider: "gallery", id: "one" } } } }, children: [{ type: "text", text: "REAL SLIDE ONE" }] },
      { type: "element", id: "slide-two", tag: "div", children: [{ type: "text", text: "REAL SLIDE TWO" }] },
      { type: "element", id: "map", tag: "div", children: [] },
    ] }]),
    slotBindings: { image: ["slide-one", "slide-two"] },
    externalFrames: [{ nodeId: "map", src: "https://maps.example.test/embed/exact?place=NIHO%20Kamakura", title: "Read only map", allowFullScreen: true, frameKey: "gallery-map", autoHeightMax: 900 }],
    carousel: { rootId: "gallery-root", slideIds: ["slide-one", "slide-two"], previousIds: ["previous"], nextIds: ["next"], playPauseIds: ["pause"], autoplayMs: 4000, loop: true, swipe: true },
  }];
  return presentation;
}

test("host block views require exact normalized props, render in a distinct scope, and remain outside the page document", () => {
  const document = page("synthetic", "en", "body", [{ type: "component", id: "gallery-block", block: "Gallery", props: { variant: "wide" }, slots: { image: { base: { height: "240px" } } } }]);
  const presentation = parseSitePresentation(siteWithHostView(), document, hostBlocks);
  const html = renderSitePageToHtml(document, presentation, hostBlocks, { assets: { "gallery:one": { src: "https://media.example.test/one.webp" } } });
  assert.match(html, /data-nw-host-view="gallery-wide"/);
  assert.match(html, /REAL SLIDE ONE/); assert.match(html, /REAL SLIDE TWO/);
  assert.match(html, /data-nw-carousel-slide="1"[^>]*hidden=""/);
  assert.match(html, /iframe[^>]*src="https:\/\/maps\.example\.test\/embed\/exact\?place=NIHO%20Kamakura"[^>]*title="Read only map"/);
  assert.match(html, /iframe[^>]*sandbox="allow-scripts"/); assert.equal(/iframe[^>]* allow=/.test(html), false, "view descriptors cannot add feature permissions");
  assert.match(html, /style="width:100%;height:100%;border:0;display:block"/);
  assert.match(html, /data-nw-slot="image"/); assert.match(html, /height:240px/);
  const owners = [...html.matchAll(/data-nw-node="[^"]+" class="(nw[0-9a-z]+)-[0-9a-z]+"/g)].map((match) => match[1]);
  assert.ok(new Set(owners).size >= 4, "host view uses its own owner scope");
  assert.equal(document.body[0].type, "component"); assert.equal(Object.hasOwn(document, "hostViews"), false);
  const assets = presentationAssetDocument(document, presentation);
  assert.ok(assets.body.some((node) => node.id === "gallery-root"), "view assets are collected through the transient presentation document");
  assert.throws(() => renderSitePageToHtml({ ...document, body: [{ ...document.body[0], props: { variant: "compact" } }] }, presentation, hostBlocks), /host view is missing/);
  const changed = { ...document, body: [element("before", "p", "Before"), { ...document.body[0], props: { variant: "compact" } }, element("after", "p", "After")] };
  const canvas = renderToStaticMarkup(createElement(SitePageRenderer, { document: changed, presentation, blocks: hostBlocks, canvas: { viewportHeight: 900 } }));
  assert.match(canvas, /Before.*REAL HOST COMPONENT.*After/u);
  assert.doesNotMatch(canvas, /data-nw-host-view="gallery-wide"/u);
  const withoutComponent = { Gallery: { ...hostBlocks.Gallery, component: undefined } };
  const placeholder = renderToStaticMarkup(createElement(SitePageRenderer, { document: changed, presentation, blocks: withoutComponent, canvas: { viewportHeight: 900 } }));
  assert.match(placeholder, /Before.*data-nw-missing-host-view=""[^>]*role="status"[^>]*>このブロックの表示例はありません.*After/u);
  assert.throws(() => renderSitePageToHtml(changed, presentation, withoutComponent), /host view is missing/u);
  assert.match(renderSitePageToHtml(document, presentation, hostBlocks, { hostViewMode: "fallback" }), /REAL HOST COMPONENT/);
  assert.doesNotMatch(renderSitePageToHtml(document, presentation, hostBlocks, { hostViewMode: "off" }), /data-nw-host-view="/);
});

test("host view validation rejects duplicates, hostile frames, cross-target documents, executable recursion and overlapping bindings", () => {
  const document = page("synthetic", "en", "body", [{ type: "component", id: "gallery-block", block: "Gallery", props: { variant: "wide" } }]);
  const reject = (mutate) => { const input = siteWithHostView(); mutate(input); assert.throws(() => parseSitePresentation(input, document, hostBlocks)); };
  reject((input) => input.hostViews.push(structuredClone(input.hostViews[0])));
  reject((input) => { input.hostViews[0].document.siteId = "foreign"; });
  reject((input) => { input.hostViews[0].document.locale = "ja"; });
  reject((input) => { input.hostViews[0].document.pageId = "shared-header"; });
  reject((input) => { input.hostViews[0].externalFrames[0].src = "javascript:alert(1)"; });
  reject((input) => { input.hostViews[0].externalFrames[0].src = "https://maps.example.test/embed%0ajavascript:alert(1)"; });
  reject((input) => { input.hostViews[0].externalFrames[0].sandbox = "allow-scripts"; });
  reject((input) => { input.hostViews[0].externalFrames[0].autoHeightMax = 9000; });
  reject((input) => { input.hostViews[0].document.body.push({ type: "component", id: "recursive", block: "Gallery", props: { variant: "wide" } }); });
  reject((input) => { input.hostViews[0].carousel.nextIds = ["slide-one"]; });
  reject((input) => { input.hostViews[0].props = { variant: "unknown" }; });
});

test("frame auto-height accepts only its opaque matching window and restores styles on cleanup", () => {
  const document = page("synthetic", "en", "body", [{ type: "component", id: "gallery-block", block: "Gallery", props: { variant: "wide" } }]);
  const html = renderSitePageToHtml(document, siteWithHostView(), hostBlocks);
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: "https://example.test" });
  const frame = dom.window.document.querySelector("iframe"), wrapper = frame.closest("[data-nw-host-view]");
  const cleanup = initializeSitePresentation(dom.window.document);
  const message = (source, origin, data) => dom.window.dispatchEvent(new dom.window.MessageEvent("message", { source, origin, data }));
  message(frame.contentWindow, "https://maps.example.test", { type: "niho-native-frame-size", frameKey: "gallery-map", height: 640 });
  assert.notEqual(wrapper.style.height, "640px");
  message(frame.contentWindow, "null", { type: "niho-native-frame-size", frameKey: "other", height: 640 });
  assert.notEqual(wrapper.style.height, "640px");
  message(frame.contentWindow, "null", { type: "niho-native-frame-size", frameKey: "gallery-map", height: 640 });
  assert.equal(frame.style.height, "640px"); assert.equal(wrapper.style.height, "640px");
  message(frame.contentWindow, "null", { type: "niho-native-frame-size", frameKey: "gallery-map", height: 901 });
  assert.equal(wrapper.style.height, "640px");
  cleanup(); assert.equal(wrapper.style.height, ""); assert.equal(frame.style.height, "100%"); dom.window.close();
});

test("frame auto-height accepts only the matching trusted origin and requests it directly", () => {
  const document = page("synthetic", "en", "body", [{ type: "component", id: "gallery-block", block: "Gallery", props: { variant: "wide" } }]);
  const policy = createExternalFramePolicy({ parentOrigin: "https://example.test", sources: ["https://maps.example.test/embed/exact"] });
  const html = renderSitePageToHtml(document, siteWithHostView(), hostBlocks, { externalFramePolicy: policy });
  assert.match(html, /data-nw-frame-origin="https:\/\/maps\.example\.test"/);
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: "https://example.test" });
  const frame = dom.window.document.querySelector("iframe"), wrapper = frame.closest("[data-nw-host-view]"), requests = [];
  frame.contentWindow.postMessage = (data, targetOrigin) => requests.push({ data, targetOrigin });
  const cleanup = initializeSitePresentation(dom.window.document);
  assert.deepEqual(requests, [{ data: { type: "niho-native-frame-request-size", frameKey: "gallery-map" }, targetOrigin: "https://maps.example.test" }]);
  const message = (source, origin, data) => dom.window.dispatchEvent(new dom.window.MessageEvent("message", { source, origin, data }));
  const valid = { type: "niho-native-frame-size", frameKey: "gallery-map", height: 640 };
  message(frame.contentWindow, "null", valid);
  message(frame.contentWindow, "https://other.example.test", valid);
  message({}, "https://maps.example.test", valid);
  assert.notEqual(wrapper.style.height, "640px");
  message(frame.contentWindow, "https://maps.example.test", valid);
  assert.equal(frame.style.height, "640px"); assert.equal(wrapper.style.height, "640px");
  cleanup(); assert.equal(wrapper.style.height, ""); assert.equal(frame.style.height, "100%"); dom.window.close();
});

test("two components using one host view keep independent carousel state", () => {
  const document = page("synthetic", "en", "body", ["one", "two"].map((id) => ({ type: "component", id, block: "Gallery", props: { variant: "wide" } })));
  const html = renderSitePageToHtml(document, siteWithHostView(), hostBlocks);
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: "https://example.test" });
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const roots = [...dom.window.document.querySelectorAll("[data-nw-host-view]")], cleanup = initializeSitePresentation(dom.window.document);
  roots[0].querySelector("[data-nw-carousel-next]").dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.equal(roots[0].querySelectorAll("[data-nw-carousel-slide]")[1].hidden, false);
  assert.equal(roots[1].querySelectorAll("[data-nw-carousel-slide]")[0].hidden, false);
  cleanup(); dom.window.close();
});

test("native carousel starts deterministically, supports manual controls, pauses for reduced motion and cleans up", () => {
  const document = page("synthetic", "en", "body", [{ type: "component", id: "gallery-block", block: "Gallery", props: { variant: "wide" } }]);
  const html = renderSitePageToHtml(document, siteWithHostView(), hostBlocks, { assets: { "gallery:one": { src: "https://media.example.test/one.webp" } } });
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: "https://example.test" });
  let intervalCalls = 0;
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  dom.window.setInterval = () => { intervalCalls++; return 7; };
  const root = dom.window.document, slides = [...root.querySelectorAll("[data-nw-carousel-slide]")], next = root.querySelector("[data-nw-carousel-next]");
  const cleanup = initializeSitePresentation(root);
  assert.equal(slides[0].hidden, false); assert.equal(slides[1].hidden, true); assert.equal(intervalCalls, 0, "reduced motion disables autoplay");
  next.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.equal(slides[0].hidden, true); assert.equal(slides[1].hidden, false);
  cleanup();
  assert.equal(slides[0].hidden, false); assert.equal(slides[1].hidden, true);
  next.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.equal(slides[0].hidden, false, "cleanup removes carousel listeners");
  dom.window.close();
});

test("native carousel pauses on hover and focus, and its play control supports Space", () => {
  const document = page("synthetic", "en", "body", [{ type: "component", id: "gallery-block", block: "Gallery", props: { variant: "wide" } }]);
  const html = renderSitePageToHtml(document, siteWithHostView(), hostBlocks, { assets: { "gallery:one": { src: "https://media.example.test/one.webp" } } });
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: "https://example.test" });
  const callbacks = new Map(); let sequence = 0, clears = 0;
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  dom.window.setInterval = (callback) => { const id = ++sequence; callbacks.set(id, callback); return id; };
  dom.window.clearInterval = (id) => { callbacks.delete(id); clears++; };
  const root = dom.window.document, container = root.querySelector("[data-nw-host-view]"), play = root.querySelector("[data-nw-carousel-play-pause]");
  container.querySelector("[data-nw-carousel]").getClientRects = () => [{}];
  const cleanup = initializeSitePresentation(root);
  assert.equal(callbacks.size, 1);
  container.dispatchEvent(new dom.window.MouseEvent("mouseenter")); assert.equal(callbacks.size, 0);
  container.dispatchEvent(new dom.window.MouseEvent("mouseleave")); assert.equal(callbacks.size, 1);
  container.dispatchEvent(new dom.window.FocusEvent("focusin", { bubbles: true })); assert.equal(callbacks.size, 0);
  container.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true, relatedTarget: root.body })); assert.equal(callbacks.size, 1);
  play.dispatchEvent(new dom.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, code: "Space" }));
  assert.equal(play.getAttribute("aria-pressed"), "true"); assert.equal(callbacks.size, 0);
  cleanup(); assert.ok(clears >= 3);
  play.dispatchEvent(new dom.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, code: "Space" }));
  assert.equal(play.getAttribute("aria-pressed"), "false", "cleanup restores state and removes keyboard listeners");
  dom.window.close();
});

test("only the displayed carousel advances after 15 seconds, and its stop control cancels autoplay", () => {
  const presentation = siteWithHostView();
  presentation.hostViews[0].carousel.autoplayMs = 15_000;
  const document = page("synthetic", "en", "body", ["desktop", "mobile"].map((id) => ({
    type: "component", id, block: "Gallery", props: { variant: "wide" }
  })));
  const dom = new JSDOM(renderSitePageToHtml(document, presentation, hostBlocks));
  const { window } = dom;
  const [desktop, mobile] = window.document.querySelectorAll("[data-nw-carousel]");
  const mobileWrapper = mobile.closest("[data-nw-host-view]");
  mobile.style.display = "contents";
  mobileWrapper.style.display = "none";
  const observed = new Map(), timers = new Map();
  let showDesktop = true, nextTimer = 0;
  desktop.getClientRects = () => showDesktop ? [{}] : [];
  mobile.getClientRects = () => [];
  window.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(root) { this.root = root; observed.set(root, this.callback); }
    disconnect() { observed.delete(this.root); }
  };
  window.setInterval = (advance, delay) => { timers.set(++nextTimer, { advance, delay }); return nextTimer; };
  window.clearInterval = (id) => timers.delete(id);
  const active = (root) => root.querySelector('[data-nw-carousel-slide][aria-hidden="false"]').dataset.nwCarouselSlide;
  const cleanup = initializeSitePresentation(window.document);
  assert.equal(timers.size, 1);
  const [desktopTimer] = timers.values();
  assert.equal(desktopTimer.delay, 15_000);
  desktopTimer.advance();
  assert.deepEqual([active(desktop), active(mobile)], ["1", "0"]);

  showDesktop = false;
  mobileWrapper.style.display = "contents";
  observed.get(desktop)();
  window.dispatchEvent(new window.Event("resize"));
  assert.equal(timers.size, 1);
  const [mobileTimer] = timers.values();
  mobileTimer.advance();
  assert.deepEqual([active(desktop), active(mobile)], ["1", "1"]);
  const toggle = mobile.querySelector("[data-nw-carousel-play-pause]");
  toggle.click();
  assert.equal(toggle.getAttribute("aria-pressed"), "true");
  assert.equal(timers.size, 0);
  observed.get(mobile)();
  assert.equal(timers.size, 0, "layout changes leave the user pause in effect");
  toggle.click();
  assert.equal(toggle.getAttribute("aria-pressed"), "false");
  assert.equal(timers.size, 1);
  const [resumedTimer] = timers.values();
  resumedTimer.advance();
  assert.equal(active(mobile), "0", "autoplay wraps after the last slide");
  cleanup();
  assert.equal(timers.size, 0);
  assert.equal(observed.size, 0);
  window.close();
});

test("carousel counts from first image visibility, preloads and waits for the next image", () => {
  const dom = new JSDOM(`<!doctype html><html data-nw-carousel-clock><body><div data-nw-carousel="hero" data-nw-carousel-autoplay="4000" data-nw-carousel-visible-at="1000"><div data-nw-carousel-slide="0"><img src="/one"></div><div data-nw-carousel-slide="1" hidden><img src="/two" loading="lazy"></div></div></body></html>`, { url: "https://example.test" });
  const { window } = dom, root = window.document.querySelector("[data-nw-carousel]"), slides = root.querySelectorAll("[data-nw-carousel-slide]");
  const second = slides[1].querySelector("img"); let loaded = false, timeoutCallback, timeoutDelay, intervalCallback;
  Object.defineProperty(second, "complete", { get: () => loaded });
  Object.defineProperty(second, "naturalWidth", { get: () => loaded ? 100 : 0 });
  root.getClientRects = () => [{}];
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.setTimeout = (callback, delay) => { timeoutCallback = callback; timeoutDelay = delay; return 1; };
  window.clearTimeout = () => { timeoutCallback = undefined; };
  window.setInterval = (callback) => { intervalCallback = callback; return 2; };
  window.clearInterval = () => { intervalCallback = undefined; };
  const realNow = Date.now; Date.now = () => 3500;
  try {
    const cleanup = initializeSitePresentation(window.document);
    assert.equal(timeoutDelay, 1500, "elapsed time is deducted from the first interval");
    assert.equal(second.getAttribute("loading"), "eager");
    timeoutCallback();
    assert.equal(slides[0].hidden, false, "the current image remains until the next is loaded");
    loaded = true; second.dispatchEvent(new window.Event("load"));
    assert.equal(slides[1].hidden, false);
    assert.ok(intervalCallback, "subsequent transitions keep the configured interval");
    cleanup(); assert.equal(second.getAttribute("loading"), "lazy");
  } finally { Date.now = realNow; dom.window.close(); }
});

test("a late runtime advances immediately after the first image has already been visible for the interval", () => {
  const dom = new JSDOM(`<!doctype html><html data-nw-carousel-clock><body><div data-nw-carousel="hero" data-nw-carousel-autoplay="4000" data-nw-carousel-visible-at="1000"><div data-nw-carousel-slide="0"></div><div data-nw-carousel-slide="1" hidden></div></div></body></html>`);
  const { window } = dom, root = window.document.querySelector("[data-nw-carousel]");
  root.getClientRects = () => [{}]; window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  let delay; window.setTimeout = (_callback, value) => { delay = value; return 1; }; window.clearTimeout = () => {};
  const realNow = Date.now; Date.now = () => 7000;
  try { const cleanup = initializeSitePresentation(window.document); assert.equal(delay, 0); cleanup(); }
  finally { Date.now = realNow; dom.window.close(); }
});

test("a first image loaded outside the viewport starts the regular timer, and a pause cancels an image wait", () => {
  const dom = new JSDOM(`<!doctype html><html data-nw-carousel-clock><body><div data-nw-carousel="hero" data-nw-carousel-autoplay="4000"><div data-nw-carousel-slide="0"><img src="/one"></div><div data-nw-carousel-slide="1" hidden><img src="/two" loading="lazy"></div></div></body></html>`);
  const { window } = dom, root = window.document.querySelector("[data-nw-carousel]"), images = root.querySelectorAll("img"), slides = root.querySelectorAll("[data-nw-carousel-slide]");
  let firstLoaded = false, nextLoaded = false, advance;
  Object.defineProperty(images[0], "complete", { get: () => firstLoaded });
  Object.defineProperty(images[1], "complete", { get: () => nextLoaded });
  root.getClientRects = () => [{}]; window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.setInterval = callback => { advance = callback; return 1; }; window.clearInterval = () => { advance = undefined; };
  const cleanup = initializeSitePresentation(window.document);
  assert.equal(advance, undefined, "the first image is not loaded yet");
  firstLoaded = true; images[0].dispatchEvent(new window.Event("load"));
  assert.ok(advance, "an off-screen image need not emit a visible timestamp");
  advance(); assert.equal(slides[0].hidden, false);
  root.dispatchEvent(new window.MouseEvent("mouseenter"));
  nextLoaded = true; images[1].dispatchEvent(new window.Event("load"));
  assert.equal(slides[0].hidden, false, "an image arriving during a pause cannot advance");
  root.dispatchEvent(new window.MouseEvent("mouseleave")); assert.ok(advance);
  cleanup(); dom.window.close();
});

test("carousel skips a failed preload and waits until the following image is ready", () => {
  const dom = new JSDOM(`<!doctype html><body><div data-nw-carousel="hero" data-nw-carousel-autoplay="4000"><div data-nw-carousel-slide="0"></div><div data-nw-carousel-slide="1" hidden><img src="/bad"></div><div data-nw-carousel-slide="2" hidden><img src="/good" loading="lazy"></div></div></body>`);
  const { window } = dom, root = window.document.querySelector("[data-nw-carousel]"), slides = root.querySelectorAll("[data-nw-carousel-slide]");
  const bad = slides[1].querySelector("img"), good = slides[2].querySelector("img"); let goodLoaded = false, advance;
  Object.defineProperty(bad, "complete", { get: () => true }); Object.defineProperty(bad, "naturalWidth", { get: () => 0 });
  Object.defineProperty(good, "complete", { get: () => goodLoaded }); Object.defineProperty(good, "naturalWidth", { get: () => goodLoaded ? 100 : 0 });
  root.getClientRects = () => [{}]; window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.setInterval = callback => { advance = callback; return 1; }; window.clearInterval = () => { advance = undefined; };
  const cleanup = initializeSitePresentation(window.document); advance();
  assert.equal(slides[0].hidden, false); assert.equal(slides[1].hidden, true); assert.equal(good.loading ?? good.getAttribute("loading"), "eager");
  goodLoaded = true; good.dispatchEvent(new window.Event("load"));
  assert.equal(slides[2].hidden, false, "the broken slide never appears");
  cleanup(); dom.window.close();
});

test("only trusted host code can retain a different frame origin, including shared slots", () => {
  const presentation = siteWithHostView(), document = page("synthetic", "en", "body", []);
  presentation.shared.header.body = [{ type: "component", id: "header-gallery", block: "Gallery", props: { variant: "wide" } }];
  const externalFramePolicy = createExternalFramePolicy({ parentOrigin: "https://editor.example.test", sources: ["https://maps.example.test/embed/exact"] });
  const html = renderSitePageToHtml(document, presentation, hostBlocks, { externalFramePolicy });
  assert.match(html, /iframe[^>]*sandbox="allow-scripts allow-same-origin"/);
  assert.match(renderSitePageToHtml(document, presentation, hostBlocks), /iframe[^>]*sandbox="allow-scripts"/);
  assert.doesNotMatch(renderSitePageToHtml(document, presentation, hostBlocks, { hostViewMode: "off" }), /data-nw-host-view=/);
  assert.equal(externalFramePolicy({ src: "https://editor.example.test/api/editor" }), "opaque");
  assert.equal(externalFramePolicy({ src: "https://maps.example.test/other" }), "opaque");
  assert.equal(externalFramePolicy({ src: "https://maps.example.test/embed/exact#unexpected" }), "opaque");
  assert.throws(() => createExternalFramePolicy({ parentOrigin: "https://editor.example.test", sources: ["https://editor.example.test/"] }));
  assert.throws(() => createExternalFramePolicy({ parentOrigin: "https://editor.example.test", sources: ["http://maps.example.test/embed/exact"] }));
});

test("site frame sources narrow trusted origins and match path boundaries", () => {
  const policy = createExternalFramePolicy({
    parentOrigin: "https://editor.example.test",
    sources: ["https://maps.example.test/embed", "https://video.example.test/player"],
    siteSources: ["https://maps.example.test/embed"]
  });
  assert.equal(policy({ src: "https://maps.example.test/embed/place?id=1" }), "retain-origin");
  assert.equal(policy({ src: "https://maps.example.test/embedding" }), "blocked");
  assert.equal(policy({ src: "https://video.example.test/player" }), "blocked");
  assert.equal(policy({ src: "https://editor.example.test/embed" }), "blocked");
  assert.equal(policy({ src: "not-a-url" }), "blocked");
  assert.equal(createExternalFramePolicy({ parentOrigin: "https://editor.example.test", sources: ["https://maps.example.test/embed"], siteSources: [] })({ src: "https://maps.example.test/embed" }), "blocked");
  const blocked = renderSitePageToHtml(page("synthetic", "en", "body", [{ type: "component", id: "gallery", block: "Gallery", props: { variant: "wide" } }]), siteWithHostView(), hostBlocks, { externalFramePolicy: createExternalFramePolicy({ parentOrigin: "https://editor.example.test", sources: ["https://maps.example.test/embed"], siteSources: [] }) });
  assert.doesNotMatch(blocked, /<iframe/);
  assert.match(blocked, /data-nw-frame-blocked/);
  assert.throws(() => createExternalFramePolicy({ parentOrigin: "https://editor.example.test", sources: ["https://maps.example.test/embed"], siteSources: ["http://maps.example.test/embed"] }));
});

test("site-allowed frames outside the origin-retaining limit load as opaque and never gain same-origin", () => {
  const policy = createExternalFramePolicy({
    parentOrigin: "https://editor.example.test",
    sources: ["https://maps.example.test/embed"],
    siteSources: ["https://maps.example.test/embed", "https://embeds.example.test/v1/"]
  });
  assert.equal(policy({ src: "https://maps.example.test/embed/place?id=1" }), "retain-origin");
  for (const src of ["https://embeds.example.test/v1/calendar.html", "https://embeds.example.test/v1/calendar.html?view=week", "https://embeds.example.test/v1/a/b.html", "https://embeds.example.test/v1/"]) assert.equal(policy({ src }), "opaque", src);
  // サイト単位の許可の外・https以外・資格情報つき・hashつき・path境界の外・正規化で外へ出るpathは読み込まない。
  for (const src of ["https://embeds.example.test/v1", "https://embeds.example.test/v2/calendar.html", "https://embeds.example.test/v1/../v2/x.html", "https://embeds.example.test/v1/%2e%2e/v2/x.html",
    "https://embeds.example.test:8443/v1/x.html", "https://other.example.test/v1/x.html", "http://embeds.example.test/v1/x.html", "https://user:pass@embeds.example.test/v1/x.html",
    "https://embeds.example.test/v1/x.html#top", "https://maps.example.test/other", "https://editor.example.test/v1/x.html", "javascript:alert(1)", "not-a-url"]) assert.equal(policy({ src }), "blocked", src);
  // 同一originはサイト単位の許可にも入れられない。
  assert.throws(() => createExternalFramePolicy({ parentOrigin: "https://editor.example.test", sources: [], siteSources: ["https://editor.example.test/v1/"] }));
  // siteSourcesを渡さない従来の使い方は変わらない（完全一致だけorigin維持、他はopaque）。
  const legacy = createExternalFramePolicy({ parentOrigin: "https://editor.example.test", sources: ["https://maps.example.test/embed"] });
  assert.equal(legacy({ src: "https://maps.example.test/embed" }), "retain-origin");
  assert.equal(legacy({ src: "https://embeds.example.test/v1/calendar.html" }), "opaque");
  const presentation = siteWithHostView();
  presentation.hostViews[0].externalFrames[0].src = "https://embeds.example.test/v1/calendar.html";
  const html = renderSitePageToHtml(page("synthetic", "en", "body", [{ type: "component", id: "gallery", block: "Gallery", props: { variant: "wide" } }]), presentation, hostBlocks, { externalFramePolicy: policy });
  assert.match(html, /<iframe[^>]*src="https:\/\/embeds\.example\.test\/v1\/calendar\.html"[^>]*sandbox="allow-scripts"/);
  assert.doesNotMatch(html, /allow-same-origin/);
  assert.doesNotMatch(html, /data-nw-frame-blocked/);
});

test("only a trusted popup source receives popup sandbox permissions", () => {
  const source = "https://niho.life/embed/schedule";
  const policy = createExternalFramePolicy({
    parentOrigin: "https://editor.example.test",
    sources: [source],
    siteSources: [source],
    popupSources: [source]
  });
  assert.equal(policy({ src: `${source}/kamakura?view=month` }), "retain-origin-popups");
  assert.equal(policy({ src: "https://niho.life/embed/schedule-other/kamakura" }), "blocked");
  assert.equal(createExternalFramePolicy({ parentOrigin: "https://editor.example.test", sources: [source], siteSources: [source] })({ src: `${source}/kamakura` }), "retain-origin");
  assert.equal(createExternalFramePolicy({ parentOrigin: "https://editor.example.test", sources: [source], siteSources: [source], popupSources: ["https://maps.example.test/embed"] })({ src: `${source}/kamakura` }), "retain-origin");
  assert.equal(createExternalFramePolicy({ parentOrigin: "https://editor.example.test", sources: [source], siteSources: [], popupSources: [source] })({ src: `${source}/kamakura` }), "blocked");

  const presentation = siteWithHostView();
  presentation.hostViews[0].externalFrames[0].src = `${source}/kamakura?view=month`;
  const html = renderSitePageToHtml(page("synthetic", "en", "body", [{ type: "component", id: "gallery", block: "Gallery", props: { variant: "wide" } }]), presentation, hostBlocks, { externalFramePolicy: policy });
  assert.match(html, /sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"/);
});

test("editing keeps frame sizing active without starting interactive controls", () => {
  const document = page("synthetic", "en", "body", [{ type: "component", id: "gallery-block", block: "Gallery", props: { variant: "wide" } }]);
  const dom = new JSDOM(`<!doctype html><body>${renderSitePageToHtml(document, siteWithHostView(), hostBlocks)}</body>`, { url: "https://editor.example.test" });
  const frame = dom.window.document.querySelector("iframe"), messages = [];
  frame.contentWindow.postMessage = (data) => messages.push(data);
  const cleanup = initializeSitePresentation(dom.window.document, { interactive: false });
  assert.deepEqual(messages, [{ type: "niho-native-frame-request-size", frameKey: "gallery-map" }]);
  dom.window.dispatchEvent(new dom.window.MessageEvent("message", { source: frame.contentWindow, origin: "null", data: { type: "niho-native-frame-size", frameKey: "gallery-map", height: 600 } }));
  assert.equal(frame.style.height, "600px");
  dom.window.document.querySelector("[data-nw-carousel-next]").click();
  assert.equal(dom.window.document.querySelectorAll("[data-nw-carousel-slide]")[1].hidden, true);
  cleanup(); frame.dispatchEvent(new dom.window.Event("load"));
  assert.equal(messages.length, 1); dom.window.close();
});

test("native disclosure content fills the authored flex box while keeping native closed state", () => {
  const document = page("synthetic", "en", "body", [{ type: "element", id: "disclosure", tag: "details", style: { base: { display: "flex", flexDirection: "column", alignItems: "flex-start" } }, children: [element("summary", "summary", "Read more"), element("content", "div", "Details")] }]);
  const html = renderSitePageToHtml(document, site(), {});
  assert.ok(html.includes(`${publicNodeSelector(document, "disclosure")}::details-content{width:100%;min-width:0;}`));
  assert.equal(JSDOM.fragment(html).querySelector("details").open, false);
});

test("carousel fade cancels interrupted animations, completes once and restores on cleanup", async () => {
  const document = page("synthetic", "en", "body", [{ type: "component", id: "gallery-block", block: "Gallery", props: { variant: "wide" } }]);
  const presentation = siteWithHostView(); presentation.hostViews[0].carousel.fadeMs = 1200;
  const dom = new JSDOM(`<!doctype html><html><body>${renderSitePageToHtml(document, presentation, hostBlocks)}</body></html>`);
  const root = dom.window.document, slides = [...root.querySelectorAll("[data-nw-carousel-slide]")], next = root.querySelector("[data-nw-carousel-next]");
  const animations = [];
  for (const slide of slides) slide.animate = (_frames, options) => {
    let finish; const animation = { finished: new Promise(resolve => { finish = resolve; }), cancel() { this.cancelled = true; }, finish: () => finish(), options };
    animations.push(animation); return animation;
  };
  const cleanup = initializeSitePresentation(root);
  const click = () => next.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  click(); assert.equal(animations.length, 2); assert.equal(animations[0].options.duration, 1200); assert.ok(slides.every(slide => !slide.hidden));
  click(); assert.ok(animations.slice(0, 2).every(animation => animation.cancelled));
  animations.slice(2).forEach(animation => animation.finish()); await Promise.resolve(); await Promise.resolve();
  assert.equal(slides[0].hidden, false); assert.equal(slides[1].hidden, true);
  click(); cleanup(); assert.ok(animations.every(animation => animation.cancelled));
  assert.equal(slides[0].hidden, false); assert.equal(slides[1].hidden, true); dom.window.close();
  const invalid = siteWithHostView(); invalid.hostViews[0].carousel.fadeMs = 3001;
  assert.throws(() => parseSitePresentation(invalid, document, hostBlocks), /fade duration/);
});

test("host view scopes cannot collide with the target and overlay bindings reach nested views", () => {
  const document = page("synthetic", "en", "body", [{ type: "component", id: "gallery-block", block: "Gallery", props: { variant: "wide" } }]);
  const collision = siteWithHostView(); collision.hostViews[0].document.pageId = "body";
  assert.throws(() => parseSitePresentation(collision, document, hostBlocks), /distinct from the target/);
  assert.throws(() => renderSitePageToHtml(document, collision, hostBlocks), /distinct from the target/);
  const presentation = siteWithHostView(), menu = siteWithMenu(); presentation.overlays = menu.overlays;
  presentation.hostViews[0].document.body[0].children.push({ type: "element", id: "host-menu-trigger", tag: "a", attrs: { id: "menu-trigger", href: "#site-menu" }, children: [{ type: "text", text: "Host menu" }] });
  const dom = new JSDOM(renderSitePageToHtml(document, presentation, hostBlocks));
  const trigger = dom.window.document.querySelector('[data-nw-host-view] [data-nw-overlay-open="site-menu"]');
  assert.ok(trigger); const cleanup = initializeSitePresentation(dom.window.document);
  trigger.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.equal(dom.window.document.querySelector('[data-nw-overlay="site-menu"]').hidden, false);
  cleanup(); dom.window.close();
});


test("表示専用のリンク対応をSSRとcanvasで共有し原稿・共通枠を変更しない", () => {
  const document = page("synthetic", "en", "links", [{ type: "element", id: "link", tag: "a", attrs: { href: "/old?q=1#part" }, children: [{ type: "text", text: "Old" }] }]);
  const presentation = siteWithMenu();
  presentation.hostViews = siteWithHostView().hostViews;
  presentation.hostViews[0].document.body[0].children.push({ type: "element", id: "host-old-link", tag: "a", attrs: { href: "/old#host" }, children: [{ type: "text", text: "Host link" }] });
  document.body.push({ type: "component", id: "gallery-link", block: "Gallery", props: { variant: "wide" } });
  presentation.links = { origin: "https://example.test", sourcePath: "/nested/page", paths: { "/old": "/new", "/one": "/first" } };
  const before = JSON.stringify({ document, presentation });
  for (const canvas of [undefined, { interactive: true, siteOrigin: "https://example.test" }]) {
    const html = renderToStaticMarkup(createElement(SitePageRenderer, { document, presentation, blocks: hostBlocks, ...(canvas ? { canvas } : {}) }));
    assert.match(html, /href="\/new\?q=1#part"/);
    assert.match(html, /href="\/first"/);
    assert.match(html, /href="\/new#host"/);
    assert.match(html, /href="#site-menu"/);
  }
  assert.equal(JSON.stringify({ document, presentation }), before);
  for (const links of [ { ...presentation.links, origin: "javascript:bad" }, { ...presentation.links, paths: { "/old": "https://other.test" } }, { ...presentation.links, sourcePath: "/../x" } ]) assert.throws(() => parseSitePresentation({ ...presentation, links }, document));
});

test("CMS rich text containers get one low-specificity set of body defaults", async () => {
  const { presentationRichTextCss, presentationResetCss } = await import("../dist/presentation.js");
  const root = '[data-nw-scope="s"]';
  assert.equal(presentationRichTextCss(root, []), "");
  assert.equal(presentationRichTextCss(root, ['x"]{}body{color:red']), "", "only identifier node IDs become selectors");
  const css = presentationRichTextCss(root, ["story-body", "story-body", "notes"]);
  const box = `${root} :is([data-nw-node="story-body"],[data-nw-node="notes"])`;
  // Paragraphs and headings span the column and keep the source site's spacing, empty paragraphs keep one line.
  assert.ok(css.includes(`${box}>:where(p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote,figure,nav,div){align-self:stretch}`));
  assert.ok(css.includes(`${box}>:where(p){margin:10px 0;min-height:1em}`));
  assert.ok(css.includes(`${box}>:where(h2,h3,h4,h5,h6){margin:10px 0}`));
  // Lists directly in the body get markers back; the table of contents (nav > ul) does not.
  assert.ok(css.includes(`${box}>:where(ul)>:where(li){margin:10px 0;list-style:disc outside}`));
  assert.doesNotMatch(css, /:where\(ul\)>:where\(li\)[^{]*nav/u);
  // The generated table of contents keeps the source site's item spacing (line height twice the text, 5px above and below, 16px after),
  // without list markers.
  const toc = css.split("}").filter((rule) => rule.includes(":where(nav)>:where(ul)>:where(li)"));
  assert.deepEqual(toc, [`${box}>:where(nav)>:where(ul)>:where(li){margin:0 0 16px;padding:5px 0;line-height:2`]);
  assert.ok(css.includes(`${box} :where(img){vertical-align:bottom;max-width:100%;height:auto}`));
  // Two attribute selectors beat the reset (one) and lose to node rules (scope + owner + node).
  for (const rule of css.split("}").filter(Boolean)) assert.ok(rule.startsWith(`${box}`), rule);
  assert.match(presentationResetCss(root), /\[data-nw-scope="s"\] :where\(h1,h2,h3,h4,h5,h6,p,ul,ol,dl,dd,figure,blockquote\)\{margin:0;padding:0\}/u);
});
