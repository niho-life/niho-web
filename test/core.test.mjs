import assert from "node:assert/strict";
import { publicNodeSelector } from "./public-selector.mjs";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertPersistableStyles, createBlankEmbedRegistry, DocumentValidationError, generatePageCss, isSafePublicUrl, normalizeEmbedSource, pageScope, pageScopeKey, parsePageScope, parseBlankEmbedRegistry, parsePageDocument, validateDocument } from "@niho/web";
import { parsePageScope as parsePageScopeCore, validateDocument as validateCore } from "@niho/web/core";

const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));
const doc = () => structuredClone(fixture);
const reject = (input, blocks = {}) => assert.throws(() => assertPersistableStyles(parsePageDocument(input, blocks)), DocumentValidationError);

test("v1 document round trips without retaining mutable input references", () => {
  const input = doc(), result = parsePageDocument(input);
  assert.deepEqual(result, input);
  input.body[0].children[0].children[0].text = "changed";
  input.body[0].style.base.padding.token = "changed";
  assert.equal(result.body[0].children[0].children[0].text, "海のそばで過ごす");
  assert.deepEqual(result.body[0].style.base.padding, { token: "space" });
  assert.deepEqual(validateDocument(doc()), validateCore(doc()));
});

test("schema version, identity, unknown fields and malformed objects fail closed", () => {
  for (const input of [null, [], "html", { ...doc(), schemaVersion: 2 }, { ...doc(), revision: 0 },
    { ...doc(), revision: 1.5 }, { ...doc(), siteId: "a\"]body{" }, { ...doc(), locale: "ja\n" },
    { ...doc(), title: "" }, { ...doc(), script: "alert(1)" }, { ...doc(), body: {} }]) reject(input);
  const input = doc();
  input.body[0].attrs = JSON.parse('{"__proto__":{"polluted":true}}');
  reject(input);
  assert.equal({}.polluted, undefined);
});

test("only safe HTTPS, root relative and fragment URLs are allowed", () => {
  for (const url of ["https://example.com/image.jpg?a=1&b=2", "/about", "/images/a.webp", "#heading"]) assert.ok(isSafePublicUrl(url), url);
  for (const url of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "java\nscript:alert(1)", "data:image/svg+xml,<svg/>",
    "http://example.com", "//example.com", "/\\example.com", "/%2fexample.com", "/%5cexample.com", "/%0aexample.com", "/%zz", "https://user:pass@example.com", "https://example.com/\" onload=evil", "about", " https://example.com",
    "http://user:pass@example.com", "http://", "http://example.com/\" onload=evil"]) {
    assert.equal(isSafePublicUrl(url), false, url);
    const input = doc(); input.body[0].children[2].attrs.href = url;
    // リンク先だけは http の URL を許可する（読み込み先の isSafePublicUrl は https のまま）。
    if (url === "http://example.com") assert.equal(parsePageDocument(input).body[0].children[2].attrs.href, url);
    else reject(input);
  }
});

test("scriptable tags and attributes, arbitrary HTML and JS are rejected", () => {
  for (const tag of ["script", "iframe", "style", "link", "object", "svg", "math", "custom-widget"]) {
    const input = doc(); input.body[0].tag = tag; reject(input);
  }
  for (const attrs of [{ onClick: "alert(1)" }, { onclick: "alert(1)" }, { style: "color:red" }, { srcDoc: "<script>" },
    { dangerouslySetInnerHTML: "<script>" }, { className: "global" }, { "data-nw-scope": "other" }, { target: "other" }]) {
    const input = doc(); input.body[0].attrs = attrs; reject(input);
  }
  const input = doc(); input.body[0].html = "<b>raw</b>"; reject(input);
});

test("フォーム要素は閉じた属性・安全な入れ子・アクセシブルなラベルだけを受け付ける", () => {
  const valid = doc(); valid.body = [{ type: "element", id: "contact", tag: "form", attrs: { name: "contact", autocomplete: "on", "aria-label": "お問い合わせ" }, children: [
    { type: "element", id: "email-label", tag: "label", attrs: { htmlFor: "email" }, children: [{ type: "text", text: "メール" }] },
    { type: "element", id: "email", tag: "input", attrs: { id: "email", type: "email", name: "email", placeholder: "name@example.com", required: true, autocomplete: "email" }, children: [] },
    { type: "element", id: "plan-label", tag: "label", attrs: { htmlFor: "plan" }, children: [{ type: "text", text: "プラン" }] },
    { type: "element", id: "plan", tag: "select", attrs: { id: "plan", name: "plan" }, children: [
      { type: "element", id: "plan-a", tag: "option", attrs: { value: "a" }, children: [{ type: "text", text: "プランA" }] }
    ] },
    { type: "element", id: "send", tag: "button", attrs: { type: "submit" }, children: [{ type: "text", text: "送信" }] }
  ] }];
  assert.deepEqual(parsePageDocument(valid).body, valid.body);
  const titled = structuredClone(valid);
  titled.body[0].children.splice(0, 1);
  titled.body[0].children[0].attrs["aria-label"] = "";
  titled.body[0].children[0].attrs.title = "メールアドレス";
  assert.doesNotThrow(() => parsePageDocument(titled));
  for (const change of [
    (value) => { value.body[0].attrs.action = "https://example.com/collect"; },
    (value) => { value.body[0].attrs.method = "post"; },
    (value) => { value.body[0].children[1].attrs.type = "date"; },
    (value) => { value.body[0].children[1].attrs.onclick = "alert(1)"; },
    (value) => { value.body[0].children[1].children = [{ type: "text", text: "bad" }]; },
    (value) => { value.body[0].children[0].attrs.htmlFor = "missing"; },
    (value) => { value.body[0].children[3].children = []; },
    (value) => { value.body[0].children.push({ type: "element", id: "nested", tag: "form", attrs: { name: "nested" }, children: [] }); },
    (value) => { value.body[0].children[1].attrs.type = "password"; value.body[0].children[1].attrs.value = "secret"; }
  ]) { const invalid = structuredClone(valid); change(invalid); reject(invalid); }
  const standalone = doc(); standalone.body = [valid.body[0].children[1]]; reject(standalone);
});

test("duplicate IDs, void children and invalid HTML nesting cannot break hydration", () => {
  const duplicate = doc(); duplicate.body.push(structuredClone(duplicate.body[0])); reject(duplicate);
  const duplicateHtmlId = doc(); duplicateHtmlId.body[0].attrs.id = "same";
  duplicateHtmlId.body[0].children[0].attrs = { id: "same" }; reject(duplicateHtmlId);
  const voidChild = doc(); voidChild.body[0].tag = "br"; reject(voidChild);
  const paragraph = doc(); paragraph.body[0].tag = "p"; reject(paragraph);
  const nestedAnchor = doc(); nestedAnchor.body[0].tag = "a"; reject(nestedAnchor);
  const list = doc(); list.body[0].tag = "ul"; reject(list);
  const image = doc(); image.body = [{ type: "element", id: "photo", tag: "img", attrs: { src: "/photo.webp" }, children: [] }]; reject(image);
  image.body[0].attrs.alt = ""; assert.doesNotThrow(() => parsePageDocument(image));
});

test("picture requires source elements before exactly one fallback image", () => {
  const source = () => ({ type: "element", id: "source", tag: "source", attrs: { srcSet: "/image.avif", type: "image/avif" }, children: [] });
  const image = (id = "image") => ({ type: "element", id, tag: "img", attrs: { src: "/image.jpg", alt: "風景" }, children: [] });
  const picture = (children) => { const input = doc(); input.body = [{ type: "element", id: "picture", tag: "picture", children }]; return input; };

  assert.doesNotThrow(() => parsePageDocument(picture([source(), image()])));
  assert.doesNotThrow(() => parsePageDocument(picture([image()])));
  reject(picture([source()]));
  reject(picture([image("first"), image("second")]));
  reject(picture([image(), source()]));
});

test("built-in icons and native videos use closed, accessible document shapes", () => {
  const media = doc();
  media.body = [
    { type: "element", id: "icon", tag: "span", icon: "check", attrs: { role: "img", "aria-label": "完了" }, children: [] },
    { type: "element", id: "clip", tag: "video", attrs: { src: "https://media.example.test/clip.mp4", poster: "/poster.webp", "aria-label": "紹介動画", controls: true, loop: false, muted: true, preload: "metadata", playsInline: true }, children: [] },
    { type: "element", id: "managed", tag: "video", asset: { provider: "uploads", id: "clip" }, attrs: { title: "施設案内" }, children: [] }
  ];
  assert.deepEqual(parsePageDocument(media).body, media.body);
  for (const change of [
    (value) => { value.body[0].icon = "<svg onload=alert(1)>"; },
    (value) => { value.body[0].children = [{ type: "text", text: "arbitrary glyph" }]; },
    (value) => { delete value.body[0].attrs["aria-label"]; },
    (value) => { value.body[0].attrs["aria-hidden"] = "true"; },
    (value) => { value.body[1].attrs.src = "javascript:alert(1)"; },
    (value) => { value.body[1].attrs.src = "http://media.example.test/clip.mp4"; },
    (value) => { value.body[1].attrs.preload = "script"; },
    (value) => { delete value.body[1].attrs["aria-label"]; },
    (value) => { value.body[2].attrs.src = "/other.mp4"; },
    (value) => { value.body[2].children = [{ type: "text", text: "fallback" }]; }
  ]) { const invalid = structuredClone(media); change(invalid); reject(invalid); }
  const linked = doc();
  linked.body = [{ type: "element", id: "link", tag: "a", attrs: { href: "/watch" }, children: [media.body[1]] }];
  reject(linked);
});

test("標準埋め込みは閉じた provider ごとの URL だけを正規化する", () => {
  const sources = [
    ["youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["youtube", "https://youtube.com/embed/dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["youtube", "https://youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["youtube", "https://youtu.be/dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["youtube", "https://youtu.be/dQw4w9WgXcQ?si=ShareToken_1", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["vimeo", "https://vimeo.com/123456789", "https://player.vimeo.com/video/123456789"],
    ["vimeo", "https://player.vimeo.com/video/123456789?h=Unlisted_1", "https://player.vimeo.com/video/123456789?h=Unlisted_1"],
    ["map", "https://www.google.com/maps/embed?pb=!1m18!2m3%20Public%20Place", "https://www.google.com/maps/embed?pb=!1m18!2m3%20Public%20Place"],
    ["map", "https://maps.google.com/maps?q=Harbor+Park&z=14&output=embed", "https://maps.google.com/maps?q=Harbor+Park&z=14&output=embed"],
    ["map", "https://maps.google.com/maps?output=embed&z=13&q=Harbor%20Park", "https://maps.google.com/maps?q=Harbor+Park&z=13&output=embed"],
    ["lottie", "https://lottie.host/123E4567-E89B-42D3-A456-426614174000/intro-animation.json", "https://lottie.host/embed/123e4567-e89b-42d3-a456-426614174000/intro-animation.json"],
    ["lottie", "https://lottie.host/embed/123e4567-e89b-42d3-a456-426614174000/intro.lottie", "https://lottie.host/embed/123e4567-e89b-42d3-a456-426614174000/intro.lottie"],
    ["facebook", "https://facebook.com/example.page/posts/123456789/", "https://www.facebook.com/example.page/posts/123456789"],
    ["facebook", "https://www.facebook.com/Engineering/posts/a-public-announcement/1091181673044313/", "https://www.facebook.com/Engineering/posts/1091181673044313"],
    ["facebook", "https://www.facebook.com/permalink.php?story_fbid=pfbid012345678901234567890&id=123456789", "https://www.facebook.com/permalink.php?story_fbid=pfbid012345678901234567890&id=123456789"],
    ["x", "https://x.com/Example_Account/status/1234567890123456789/", "https://x.com/example_account/status/1234567890123456789"],
    ["instagram", "https://instagram.com/p/AbCdEf_123-/", "https://www.instagram.com/p/AbCdEf_123-/"],
    ["instagram", "https://www.instagram.com/reel/ZYX987_-abc", "https://www.instagram.com/reel/ZYX987_-abc/"],
    ["url", "https://PUBLIC.example.test/embed/booking?experience=sea-kayak&locale=ja", "https://public.example.test/embed/booking?experience=sea-kayak&locale=ja"]
  ];
  for (const [provider, source, expected] of sources) assert.equal(normalizeEmbedSource(provider, source), expected);
  const input = doc(); input.body = sources.map(([provider, source], index) => ({
    type: "element", id: `embed_${index}`, tag: "div", embed: { provider, title: `${provider} preview`, source }, children: []
  }));
  const parsed = parsePageDocument(input);
  assert.deepEqual(parsed.body.map((node) => node.embed.source), sources.map((entry) => entry[2]));
  const empty = doc(); empty.body = [{ type: "element", id: "map", tag: "div", embed: { provider: "map", title: "地図" }, children: [] }];
  assert.deepEqual(parsePageDocument(empty).body, empty.body);
});

test("標準埋め込みは任意 iframe データと不正な provider URL を拒否する", () => {
  const invalidSources = [
    ["youtube", "http://youtube.com/watch?v=dQw4w9WgXcQ"], ["youtube", "https://user@example.com/watch?v=dQw4w9WgXcQ"],
    ["youtube", "https://youtube.com:443/watch?v=dQw4w9WgXcQ"], ["youtube", "https://youtube.com/watch?v=dQw4w9WgXcQ&autoplay=1"],
    ["youtube", "https://youtube.com/watch?v=short"], ["youtube", "https://youtube.com/embed/dQw4w9WgXcQ#x"],
    ["youtube", "javascript:alert(1)"], ["youtube", "<iframe src=\"https://youtu.be/dQw4w9WgXcQ\"></iframe>"],
    ["vimeo", "https://vimeo.com/channels/staffpicks/123456789"], ["vimeo", "https://vimeo.com/123456789?autoplay=1"],
    ["vimeo", "https://player.vimeo.com/video/not-a-number"], ["map", "https://www.google.com/maps/embed/v1/place?key=public&query=place"],
    ["map", "https://maps.google.com/maps/embed?pb=!1m18!2m3"], ["map", "https://www.google.com/maps/embed?pb=!1m18!2m3&output=embed"],
    ["map", "https://maps.google.com/maps?q=Harbor+Park&z=14&output=embed&redirect=1"],
    ["map", "https://maps.google.com/maps?q=Harbor+Park&z=99&output=embed"],
    ["map", "https://maps.google.com/maps?q=%3Ciframe%3E&z=14&output=embed"],
    ["map", "https://www.google.com/maps/embed?pb=!1m18%3Cscript%3E"],
    ["lottie", "http://lottie.host/123e4567-e89b-42d3-a456-426614174000/a.json"],
    ["lottie", "https://user@lottie.host/123e4567-e89b-42d3-a456-426614174000/a.json"],
    ["lottie", "https://lottie.host:443/123e4567-e89b-42d3-a456-426614174000/a.json"],
    ["lottie", "https://www.lottie.host/123e4567-e89b-42d3-a456-426614174000/a.json"],
    ["lottie", "https://lottie.host/not-a-uuid/a.json"],
    ["lottie", "https://lottie.host/123e4567-e89b-42d3-a456-426614174000/folder/a.json"],
    ["lottie", "https://lottie.host/embed/123e4567-e89b-42d3-a456-426614174000/a.json/extra"],
    ["lottie", "https://lottie.host/123e4567-e89b-42d3-a456-426614174000/a.js"],
    ["lottie", "https://lottie.host/123e4567-e89b-42d3-a456-426614174000/a%20b.json"],
    ["lottie", "https://lottie.host/123e4567-e89b-42d3-a456-426614174000/a.json?autoplay=1"],
    ["lottie", "https://lottie.host/123e4567-e89b-42d3-a456-426614174000/a.json?"],
    ["lottie", "https://lottie.host/123e4567-e89b-42d3-a456-426614174000/a.json#fragment"],
    ["lottie", "https://lottie.host/123e4567-e89b-42d3-a456-426614174000/a.json#"],
    ["facebook", "http://www.facebook.com/example/posts/123456789"],
    ["facebook", "https://user@www.facebook.com/example/posts/123456789"],
    ["facebook", "https://www.facebook.com:443/example/posts/123456789"],
    ["facebook", "//www.facebook.com/example/posts/123456789"],
    ["facebook", "https://m.facebook.com/example/posts/123456789"],
    ["facebook", "https://www.facebook.com/example/videos/123456789"],
    ["facebook", "https://www.facebook.com/groups/public/permalink/123456789"],
    ["facebook", "https://www.facebook.com/share/p/AbCdEf/"],
    ["facebook", "https://www.facebook.com/example/posts/123456789?comment_id=1"],
    ["facebook", "https://www.facebook.com/example/posts/123456789#comments"],
    ["facebook", "https://www.facebook.com/example%2Fposts%2F123456789"],
    ["facebook", "https://www.facebook.com/example/posts/123%2F456"],
    ["facebook", "https://www.facebook.com/example/posts/a%2Fslug/123456789"],
    ["facebook", "https://www.facebook.com/example/posts/one/two/123456789"],
    ["facebook", "https://www.facebook.com/example/../other/posts/123456789"],
    ["facebook", "https://www.facebook.com/example/%2e%2e/other/posts/123456789"],
    ["facebook", "https://www.facebook.com/example..page/posts/123456789"],
    ["facebook", `https://www.facebook.com/${"1".repeat(33)}/posts/123456789`],
    ["facebook", "https://www.facebook.com/permalink.php?story_fbid=123456789&id=123&next=https%3A%2F%2Fevil.example"],
    ["facebook", "https://www.facebook.com/permalink.php?id=123&story_fbid=123456789"],
    ["facebook", "https://www.facebook.com/permalink.php?story_fbid=123456789%26id%3D123&id=123"],
    ["facebook", "<iframe src=\"https://www.facebook.com/example/posts/123456789\"></iframe>"],
    ["x", "http://x.com/example/status/123456789"],
    ["x", "https://user@x.com/example/status/123456789"],
    ["x", "https://x.com:443/example/status/123456789"],
    ["x", "https://www.x.com/example/status/123456789"],
    ["x", "https://twitter.com/example/status/123456789"],
    ["x", "https://x.com/example/status/not-numeric"],
    ["x", "https://x.com/example/status/123456789?ref=share"],
    ["x", "https://x.com/example/status/123456789#reply"],
    ["x", "https://x.com/example/status/123456789/extra"],
    ["x", "https://x.com/example/../other/status/123456789"],
    ["x", "https://x.com/example%2Fother/status/123456789"],
    ["x", `https://x.com/${"a".repeat(16)}/status/123456789`],
    ["x", "<blockquote><a href=\"https://x.com/example/status/123456789\"></a></blockquote>"],
    ["instagram", "http://www.instagram.com/p/AbCdEf12345/"],
    ["instagram", "https://user@www.instagram.com/p/AbCdEf12345/"],
    ["instagram", "https://www.instagram.com:443/p/AbCdEf12345/"],
    ["instagram", "https://m.instagram.com/p/AbCdEf12345/"],
    ["instagram", "https://www.instagram.com/example/"],
    ["instagram", "https://www.instagram.com/tv/AbCdEf12345/"],
    ["instagram", "https://www.instagram.com/p/AbCdEf12345/?utm_source=embed"],
    ["instagram", "https://www.instagram.com/p/AbCdEf12345/#comments"],
    ["instagram", "https://www.instagram.com/p/AbCdEf12345/extra"],
    ["instagram", "https://www.instagram.com/p/../reel/AbCdEf12345/"],
    ["instagram", "https://www.instagram.com/p/AbCd%2FEf12345/"],
    ["instagram", "<script src=\"https://www.instagram.com/embed.js\"></script>"],
    ["url", "http://public.example.test/embed"],
    ["url", "https://user:secret@public.example.test/embed"],
    ["url", "https://public.example.test:443/embed"],
    ["url", "https://public.example.test/embed#section"],
    ["url", "https://public.example.test/embed?next=%0Ajavascript%3Aalert(1)"],
    ["url", "https://invalid;host.test/embed"],
    ["url", "<iframe src=\"https://public.example.test/embed\"></iframe>"]
  ];
  for (const [provider, source] of invalidSources) assert.throws(() => normalizeEmbedSource(provider, source), Error, `${provider}: ${source}`);
  assert.equal(normalizeEmbedSource("url", "https://public.example.test/embed?q=walking%20tour"), "https://public.example.test/embed?q=walking%20tour");
  const base = { type: "element", id: "embed", tag: "div", embed: { provider: "youtube", title: "動画", source: "https://youtu.be/dQw4w9WgXcQ" }, children: [] };
  for (const change of [
    (node) => { node.embed.provider = "other"; }, (node) => { node.embed.title = ""; }, (node) => { node.embed.sandbox = "allow-scripts"; },
    (node) => { node.embed.src = "https://example.test"; }, (node) => { node.tag = "iframe"; }, (node) => { node.asset = { provider: "uploads", id: "x" }; },
    (node) => { node.icon = "check"; }, (node) => { node.children = [{ type: "text", text: "fallback" }]; }
  ]) { const input = doc(); input.body = [structuredClone(base)]; change(input.body[0]); reject(input); }
});

test("Blank 埋め込みは文書に短い key だけを保存し、trusted registry を厳格に検証する", () => {
  assert.equal(normalizeEmbedSource("blank", "public-guide"), "public-guide");
  for (const value of ["https://embed.example.test/guide", "Public", "a_b", "-bad", "a".repeat(33), "a<script>"]) assert.throws(() => normalizeEmbedSource("blank", value));
  const input = doc(); input.body = [{ type: "element", id: "blank", tag: "div", embed: { provider: "blank", title: "公開ガイド", source: "public-guide" }, children: [] }];
  assert.deepEqual(parsePageDocument(input).body[0].embed, { provider: "blank", title: "公開ガイド", source: "public-guide" });
  for (const source of ["https://embed.example.test/guide", "unknown key", "../guide", "public-guide?x=1"]) {
    const unsafe = structuredClone(input); unsafe.body[0].embed.source = source; reject(unsafe);
  }
  const registry = createBlankEmbedRegistry({ parentOrigin: "https://site.example.test", entries: [
    { key: "public-guide", label: "公開ガイド", src: "https://embed.example.test/public/guide", sandbox: "same-origin-scripts-forms" }
  ] });
  assert.deepEqual(parseBlankEmbedRegistry(registry), registry);
  const invalid = [
    { parentOrigin: "http://site.example.test", entries: [] },
    { parentOrigin: "https://site.example.test/path", entries: [] },
    { parentOrigin: "https://site.example.test", entries: [{ key: "x", label: "X", src: "http://embed.example.test/x", sandbox: "strict" }] },
    { parentOrigin: "https://site.example.test", entries: [{ key: "x", label: "X", src: "https://user@embed.example.test/x", sandbox: "strict" }] },
    { parentOrigin: "https://site.example.test", entries: [{ key: "x", label: "X", src: "https://embed.example.test/x?q=1", sandbox: "strict" }] },
    { parentOrigin: "https://site.example.test", entries: [{ key: "x", label: "X", src: "https://embed.example.test/x?", sandbox: "strict" }] },
    { parentOrigin: "https://site.example.test", entries: [{ key: "x", label: "X", src: "https://embed.example.test/x#part", sandbox: "strict" }] },
    { parentOrigin: "https://site.example.test", entries: [{ key: "x", label: "X", src: "https://embed.example.test/x#", sandbox: "strict" }] },
    { parentOrigin: "https://site.example.test", entries: [{ key: "x", label: "X", src: "https://embed.example.test:443/x", sandbox: "strict" }] },
    { parentOrigin: "https://site.example.test", entries: [{ key: "x", label: "X", src: "https://embed.example.test/x", sandbox: "allow-popups" }] },
    { parentOrigin: "https://site.example.test", entries: [{ key: "x", label: "X", src: "https://site.example.test/x", sandbox: "same-origin-scripts" }] },
    { parentOrigin: "https://site.example.test", entries: [{ key: "x", label: "X", src: "https://embed.example.test/x", sandbox: "strict" }, { key: "x", label: "Y", src: "https://embed.example.test/y", sandbox: "strict" }] },
    { parentOrigin: "https://site.example.test", entries: Array.from({ length: 17 }, (_, index) => ({ key: `x${index}`, label: `X ${index}`, src: `https://embed.example.test/x${index}`, sandbox: "strict" })) }
  ];
  for (const value of invalid) assert.throws(() => createBlankEmbedRegistry(value));
  for (const sandbox of ["constructor", "toString", "__proto__"]) {
    assert.throws(() => parseBlankEmbedRegistry({ parentOrigin: "https://site.example.test", entries: [{ key: "x", label: "X", src: "https://embed.example.test/x", sandbox }] }), /sandbox/u);
  }
  assert.throws(() => parseBlankEmbedRegistry({ parentOrigin: "https://site.example.test", entries: [], script: "alert(1)" }));
});

test("depth and node limits reject pathological documents", () => {
  const deep = doc(); let children = deep.body;
  for (let i = 0; i < 50; i++) {
    const node = { type: "element", id: `n${i}`, tag: "div", children: [] }; children.push(node); children = node.children;
  }
  reject(deep);
  const wide = doc(); wide.body = Array.from({ length: 5001 }, () => ({ type: "text", text: "a" })); reject(wide);
  const large = doc(); large.body = Array.from({ length: 11 }, () => ({ type: "text", text: "a".repeat(100000) })); reject(large);
});

test("CSS uses document scoped selectors and mobile first overrides", () => {
  const input = doc(), css = generatePageCss(input), scope = pageScope(input), key = pageScopeKey(input);
  assert.ok(css.includes(`${publicNodeSelector(input, "hero")}{`));
  assert.ok(css.includes("--nw-ink:#172d25;"));
  assert.ok(css.includes("color:var(--nw-ink);"));
  assert.ok(css.includes("gap:16px;"));
  assert.ok(css.includes(`@media (min-width:768px){[data-nw-key="${key}"]`));
  // 短い別名も文書ごとに異なり、scope 名より十分短い。
  assert.notEqual(key, pageScopeKey({ ...input, siteId: "another" }));
  assert.notEqual(key, pageScopeKey({ ...input, revision: 2 }));
  assert.match(key, /^nw[0-9a-z]{1,11}$/u);
  assert.ok(css.indexOf("padding:var(--nw-space)") < css.indexOf("@media"));
  assert.notEqual(scope, pageScope({ ...input, siteId: "another" }));
  assert.notEqual(scope, pageScope({ ...input, revision: 2 }));
  assert.notEqual(pageScope({ ...input, siteId: "a-b", pageId: "c" }), pageScope({ ...input, siteId: "a", pageId: "b-c" }));
});

test("CSS emits gap shorthand before axis-specific gap overrides", () => {
  const input = doc();
  input.body[0].style.base = { display: "flex", gap: 16, columnGap: 26, rowGap: 32 };
  const css = generatePageCss(input), selector = publicNodeSelector(input, "hero");
  const declarations = css.slice(css.indexOf(`${selector}{`) + selector.length + 1).split("}")[0];
  assert.ok(declarations.indexOf("gap:16px;") < declarations.indexOf("column-gap:26px;"));
  assert.ok(declarations.indexOf("gap:16px;") < declarations.indexOf("row-gap:32px;"));
});

test("page scope reverses to the exact source identity and rejects malformed scopes", () => {
  const identity = { siteId: "site-a", pageId: "home-page", locale: "ja-JP", revision: 7 };
  const scope = pageScope(identity);
  assert.deepEqual(parsePageScope(scope), identity);
  assert.deepEqual(parsePageScopeCore(scope), identity);
  for (const invalid of [scope.slice(0, -1), `${scope}-extra`, "nw-999999999999999999999-a-1-b-5-ja-JP-1-1", "nw-1-a-1-b-5-ja-JP-1-0", "nw-1-a-1-b-1-x-1-1"]) {
    assert.equal(parsePageScope(invalid), undefined);
  }
});

test("color, typography, dimensions, spacing, flex/grid and position CSS compile", () => {
  const input = doc(); input.body[0].style.base = {
    backgroundColor: "#fff", borderColor: "currentColor", fontFamily: "Open Sans, sans-serif", fontSize: 18,
    fontWeight: 600, lineHeight: 1.5, letterSpacing: "-0.01em", textAlign: "center",
    width: "100%", minHeight: "20rem", maxWidth: "64rem", margin: "-1rem auto 0", padding: "1rem 2rem",
    display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(16rem, 1fr))", gridTemplateRows: "auto 1fr",
    gridColumn: "1 / 3", gridRow: "span 2", gap: "1rem", rowGap: 12,
    flexGrow: 1, flexShrink: 0, flexBasis: "auto", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center",
    position: "sticky", top: 0, left: "-2px", zIndex: 10, borderRadius: "1rem", borderWidth: 1, borderStyle: "solid", overflow: "hidden", opacity: 0.9, objectFit: "cover"
  };
  const css = generatePageCss(input);
  assert.ok(css.includes("grid-template-columns:repeat(auto-fit, minmax(16rem, 1fr));"));
  assert.ok(css.includes("font-size:18px;")); assert.ok(css.includes("line-height:1.5;"));
});

test("calc dimensions are accepted across standard length properties and remain bounded", () => {
  const input = doc();
  input.body[0].style.base = {
    width: "calc(100% - 1px)", height: "calc(50% + 2px)",
    minWidth: "calc(25% - 3px)", maxWidth: "calc(100% - 10px)"
  };
  const css = generatePageCss(input);
  for (const value of ["calc(100% - 1px)", "calc(50% + 2px)", "calc(25% - 3px)", "calc(100% - 10px)"]) {
    assert.ok(css.includes(value));
  }

  const broad = doc(); Object.assign(broad.body[0].style.base, {
    minHeight: "calc(100% - 1px)", maxHeight: "min(80vh, 60rem)", flexBasis: "clamp(10rem, 50%, 40rem)"
  });
  assertPersistableStyles(parsePageDocument(broad));
  for (const declarations of [{ width: "calc(1001% - 1px)" }, { width: "calc(100% - 10001px)" }, { width: "bogus(1px)" }]) {
    const invalid = doc(); invalid.body[0].style.base = declarations; reject(invalid);
  }
});

test("raw CSS, unsafe values, properties and selector escapes are rejected", () => {
  for (const declarations of [
    { color: "red; } body {display:none" }, { color: "var(--foreign)" }, { backgroundColor: "url(https://example.com/x)" },
    { backgroundImage: "url(https://example.com/x)" }, { fontFamily: "x</style><script>alert(1)</script>" },
    { width: "expression(alert(1))" }, { width: "10px!important" },
    { display: "flex; color:red" }, { position: "absolute\n" }, { padding: "-1rem" }, { gap: Number.NaN },
    { gridTemplateColumns: "repeat(3, url(x))" }, { gridTemplateColumns: "repeat(3, minmax(0, 1fr)))" },
    { color: { token: "unknown" } }, { color: { token: "space" } }, { color: { token: "ink", css: "bad" } },
    { "--custom": "red" }, JSON.parse('{"__proto__":"red"}')
  ]) {
    const input = doc(); input.body[0].style.base = declarations; reject(input);
    assert.throws(() => generatePageCss(input), DocumentValidationError);
  }
  for (const responsive of [
    [{ minWidth: 100, declarations: {} }], [{ minWidth: 768, declarations: {} }, { minWidth: 768, declarations: {} }],
    [{ minWidth: 1024, declarations: {} }, { minWidth: 768, declarations: {} }], [{ minWidth: "768", declarations: {} }]
  ]) { const input = doc(); input.body[0].style.responsive = responsive; reject(input); }
});

test("token definitions validate types and cannot inject custom CSS", () => {
  for (const token of [{ type: "color", value: "red;display:none" }, { type: { toString: null }, value: "red" }, { type: "url", value: "https://example.com" },
    { type: "length", value: "calc(1px + 2px)" }, { type: "number", value: "1" }, { type: "fontFamily", value: "sans-serif;/*" }]) {
    const input = doc(); input.tokens.ink = token; reject(input);
  }
  const input = doc(); input.tokens.weight = { type: "number", value: 600 };
  input.body[0].style.base.fontWeight = { token: "weight" };
  assert.ok(generatePageCss(input).includes("font-weight:var(--nw-weight)"));
  input.tokens.weight.value = 1001; reject(input);
});

test("component registry allows only explicitly declared primitive public props", () => {
  const input = doc(); input.body.push({ type: "component", id: "dynamic", block: "PublicNotice", props: { heading: "Hello", count: 3, active: true, tone: "info", href: "/about" } });
  const blocks = { PublicNotice: { props: {
    heading: { type: "string", required: true, maxLength: 40 }, count: { type: "number", min: 0, max: 10 }, active: { type: "boolean" },
    tone: { type: "enum", values: ["info", "warning"] }, href: { type: "url" }
  } } };
  assert.deepEqual(parsePageDocument(input, blocks), input);
  reject(input);
  for (const props of [{ heading: "Hello", onClick: "evil" }, {}, { heading: {} }, { heading: "Hello", count: 11 },
    { heading: "Hello", count: Infinity }, { heading: "Hello", active: "true" }, { heading: "Hello", tone: "other" },
    { heading: "Hello", href: "javascript:alert(1)" }]) {
    const copy = structuredClone(input); copy.body.at(-1).props = props; reject(copy, blocks);
  }
  const inherited = Object.create({ PublicNotice: blocks.PublicNotice }); reject(input, inherited);
  const unsafeContract = { PublicNotice: { props: { onClick: { type: "string" } } } }; reject(input, unsafeContract);
  const inParagraph = doc(); inParagraph.body[0].children[1].children = [input.body.at(-1)]; reject(inParagraph, blocks);
});

test("img elements can reference a library asset instead of a URL and still require alt", () => {
  const image = (node) => { const input = doc(); input.body[0].children.push({ type: "element", id: "photo", tag: "img", children: [], ...node }); return input; };
  const input = image({ asset: { provider: "uploads", id: "sea-1.webp" }, attrs: { alt: "" } }), result = parsePageDocument(input);
  assert.deepEqual(result, input);
  input.body[0].children[3].asset.id = "changed";
  assert.equal(result.body[0].children[3].asset.id, "sea-1.webp");
  reject(image({ asset: { provider: "uploads", id: "sea" } }));
  reject(image({ asset: { provider: "uploads", id: "sea" }, attrs: {} }));
  reject(image({ asset: { provider: "uploads", id: "sea" }, attrs: { alt: "", src: "/sea.webp" } }));
  const div = doc(); div.body[0].asset = { provider: "uploads", id: "sea" }; reject(div);
  for (const asset of [{ provider: "1uploads", id: "sea" }, { provider: "up:loads", id: "sea" }, { provider: "uploads", id: "" }, { provider: "uploads", id: "../sea" },
    { provider: "uploads", id: "a/b" }, { provider: "uploads", id: "a b" }, { provider: "uploads", id: "a".repeat(129) }, { provider: "uploads", id: "sea", src: "/x.webp" },
    { provider: "uploads" }, "uploads:sea", null]) reject(image({ asset, attrs: { alt: "" } }));
});

test("background images accept only library asset references and bounded background values", () => {
  const input = doc();
  Object.assign(input.body[0].style.base, { backgroundImage: { asset: { provider: "uploads", id: "wave" } }, backgroundSize: "cover", backgroundPosition: "top left", backgroundRepeat: "no-repeat" });
  assert.deepEqual(parsePageDocument(input), input);
  const percent = structuredClone(input); percent.body[0].style.base.backgroundPosition = "50% 50%";
  assert.match(generatePageCss(percent), /background-position:50% 50%/);
  const css = generatePageCss(input);
  assert.ok(css.includes("background-position:top left;background-repeat:no-repeat;background-size:cover;color:var(--nw-ink);"));
  assert.ok(!css.includes("background-image"));
  for (const declarations of [{ backgroundImage: "url(/a.webp)" }, { backgroundImage: "/a.webp" }, { backgroundImage: { token: "ink" } }, { backgroundImage: 1 },
    { backgroundImage: { asset: { provider: "uploads", id: "a" }, url: "/a.webp" } }, { backgroundImage: { asset: { provider: "uploads", id: "a", src: "/a.webp" } } },
    { backgroundImage: { asset: "uploads:a" } }, { backgroundImage: {} }, { backgroundSize: 10 },
    { backgroundPosition: "center;color:red" }, { backgroundPosition: "50% 50% 50%" }]) {
    const copy = doc(); copy.body[0].style.base = declarations; reject(copy);
  }
});


test("pebble radii, clip shapes, aspect ratio and object position accept only bounded values", () => {
  const input = doc();
  Object.assign(input.body[0].style.base, { borderRadius: "58% 42% 53% 47% / 46% 54% 46% 54%", clipShape: "house", aspectRatio: "16 / 9", objectPosition: "50% 30%" });
  assert.deepEqual(parsePageDocument(input), input);
  const css = generatePageCss(input);
  assert.ok(css.includes("aspect-ratio:16 / 9;"));
  assert.ok(css.includes("border-radius:58% 42% 53% 47% / 46% 54% 46% 54%;"));
  assert.match(css, /clip-path:polygon\(5% 100%,95% 100%,[^;]*\);/);
  assert.ok(css.includes("object-position:50% 30%;"));
  assert.ok(!css.includes("clip-shape"));
  const plain = doc(); Object.assign(plain.body[0].style.base, { borderRadius: "72px 48px/56px 72px 48px", aspectRatio: 1.5, clipShape: "none" });
  const plainCss = generatePageCss(parsePageDocument(plain));
  assert.ok(plainCss.includes("border-radius:72px 48px/56px 72px 48px;") && plainCss.includes("aspect-ratio:1.5;") && plainCss.includes("clip-path:none;"));
  assert.ok(!generatePageCss(doc()).includes("clip-path"), "pages without shapes keep their CSS");
  for (const declarations of [{ borderRadius: "1px / " }, { borderRadius: "1px/2px/3px" }, { borderRadius: "1px 2px 3px 4px 5px / 1px" }, { borderRadius: "1px / -2px" },
    { clipShape: "star" }, { clipShape: "url(#house)" }, { clipShape: "polygon(0 0,1px 1px)" },
    { aspectRatio: "16:9" }, { aspectRatio: "1 / 2 / 3" }, { aspectRatio: "-1" }, { objectPosition: "center;color:red" },
    { objectPosition: "50% 50% 50%" }]) {
    const copy = doc(); copy.body[0].style.base = declarations; reject(copy);
  }
});

test("asset-backed images cannot include independent src or srcSet sources", () => {
  const image = { type: "element", id: "managedPhoto", tag: "img", asset: { provider: "uploads", id: "photo" }, attrs: { alt: "Sea" }, children: [] };
  const input = doc(); input.body.push(image);
  assert.ok(parsePageDocument(input));
  for (const attrs of [{ src: "/other.webp" }, { srcSet: "/other.webp" }, { src: "/other.webp", srcSet: "/large.webp" }]) {
    image.attrs = { alt: "Sea", ...attrs }; reject(input);
  }
});
