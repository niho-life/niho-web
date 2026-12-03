import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { parsePageDocument } from "../dist/document.js";

const bundle = await build({
  stdin: { contents: 'export * from "./studio/managed-cms-rich-text.ts"; export { prepareManagedCmsStaticRoutes } from "./studio/managed-cms-static.ts"; export { escapeHtml } from "./studio/managed-cms-model.ts";',
    resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
  bundle: true, format: "esm", platform: "node", target: "node22", write: false
});
const { cmsRichTextNodes, cmsRichTextPlainText, cmsRichTextProjection, decodeCmsReleaseRichText, escapeHtml, prepareManagedCmsStaticRoutes, renderCmsRichTextHtml } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);

const convert = (html) => {
  let counter = 0;
  return cmsRichTextNodes(html, () => `rich-${++counter}`);
};
const render = (html) => renderCmsRichTextHtml(convert(html), () => true);
const pageWith = (html) => parsePageDocument({ schemaVersion: 1, siteId: "site", pageId: "page", locale: "ja", revision: 1, title: "Title", tokens: {},
  body: [{ type: "element", id: "body", tag: "div", children: convert(html) }] });

test("CMS rich text keeps formatting and passes the page document rules", () => {
  const html = '<h1 id="index_top">見出し</h1><h5 id="other">小見出し</h5><p>本文<br><b>太字</b><i>斜体</i></p>'
    + '<ul>前置き<li>一つ<ul><li>入れ子</li></ul></li></ul><ol><li>順序</li></ol><blockquote><p>引用</p></blockquote>'
    + '<figure><img src="https://media.example.test/a.webp" alt="写真" width="640" height="480"><figcaption>説明</figcaption></figure>'
    + '<p><a href="https://example.test/" target="_blank">外部</a><a href="/contact">内部</a><a href="#index_top">目次</a></p>';
  assert.equal(render(html), '<h2 id="index_top">見出し</h2><h4>小見出し</h4><p>本文<br><strong>太字</strong><em>斜体</em></p>'
    + '<ul><li>前置き</li><li>一つ<ul><li>入れ子</li></ul></li></ul><ol><li>順序</li></ol><blockquote><p>引用</p></blockquote>'
    + '<figure><img src="https://media.example.test/a.webp" alt="写真" width="640" height="480" style="max-width:100%;height:auto;"><figcaption>説明</figcaption></figure>'
    + '<p><a href="https://example.test/" target="_blank" rel="noopener">外部</a><a href="/contact">内部</a><a href="#index_top">目次</a></p>');
  pageWith(html);
});

test("CMS rich text preserves safe styles on headings, paragraphs, inline spans, lists, images and quotes", () => {
  const html = '<h2 style="font-size: 1.5rem; text-align: center">見出し</h2>'
    + '<p style="text-align: center; margin: 0 0 1rem; color: #6a4a3a">本文<span style="font-weight: 700; position: fixed">太字</span></p>'
    + '<ul style="margin-left: 1rem"><li style="text-align: right">項目</li></ul>'
    + '<figure style="margin: 0 auto"><img src="https://media.example.test/a.webp" alt="写真" style="width: 100%; max-width: 640px; height: auto; object-fit: cover; background-image: url(https://evil.example.test/a.png)"></figure>'
    + '<blockquote style="margin: 0; padding: 0 1rem"><p>引用</p></blockquote>';
  const document = pageWith(html), [heading, paragraph, list, figure, quote] = document.body[0].children;
  assert.deepEqual(heading.style?.base, { fontSize: "1.5rem", textAlign: "center" });
  assert.deepEqual(paragraph.style?.base, { textAlign: "center", marginTop: "0", marginRight: "0", marginBottom: "1rem", marginLeft: "0", color: "#6a4a3a" });
  assert.deepEqual(paragraph.children[1].style?.base, { fontWeight: "700" });
  assert.deepEqual(list.style?.base, { marginLeft: "1rem" });
  assert.deepEqual(list.children[0].style?.base, { textAlign: "right" });
  assert.deepEqual(figure.style?.base, { marginTop: "0", marginRight: "auto", marginBottom: "0", marginLeft: "auto" });
  assert.deepEqual(figure.children[0].style?.base, { width: "100%", maxWidth: "640px", height: "auto", objectFit: "cover" });
  assert.deepEqual(quote.style?.base, { marginTop: "0", marginRight: "0", marginBottom: "0", marginLeft: "0",
    paddingTop: "0", paddingRight: "1rem", paddingBottom: "0", paddingLeft: "1rem" });

  const output = render(html);
  assert.match(output, /<h2 style="font-size:1.5rem;text-align:center;">見出し<\/h2><p style="text-align:center;margin-top:0;margin-right:0;margin-bottom:1rem;margin-left:0;color:#6a4a3a;">本文<span style="font-weight:700;">太字<\/span><\/p>/u);
  assert.match(output, /<img src="https:\/\/media\.example\.test\/a\.webp" alt="写真" style="width:100%;max-width:640px;height:auto;object-fit:cover;">/u);
  assert.doesNotMatch(output, /position:fixed|background-image|evil\.example/u);
});

test("CMS rich text resolves box shorthand and side declarations in source order", () => {
  const shorthandWins = pageWith('<p style="margin-left: 24px; margin: 0; border-left-width: 4px; border-width: 1px">先</p>').body[0].children[0];
  const longhandWins = pageWith('<p style="margin: 0; margin-left: 24px; border-width: 1px; border-left-width: 4px">後</p>').body[0].children[0];
  assert.equal(shorthandWins.style?.base?.marginLeft, "0");
  assert.equal(shorthandWins.style?.base?.marginTop, "0");
  assert.equal(shorthandWins.style?.base?.borderLeftWidth, "1px");
  assert.equal(shorthandWins.style?.base?.borderTopWidth, "1px");
  assert.equal(longhandWins.style?.base?.marginLeft, "24px");
  assert.equal(longhandWins.style?.base?.marginTop, "0");
  assert.equal(longhandWins.style?.base?.borderLeftWidth, "4px");
  assert.equal(longhandWins.style?.base?.borderTopWidth, "1px");
  assert.equal(render('<p style="margin-left: 24px; margin: 0">先</p>'), '<p style="margin-left:0;margin-top:0;margin-right:0;margin-bottom:0;">先</p>');
  assert.equal(render('<p style="margin: 0; margin-left: 24px">後</p>'), '<p style="margin-top:0;margin-right:0;margin-bottom:0;margin-left:24px;">後</p>');
});

test("CMS static detail renders validated inline styles with a matching CSP", async () => {
  const snapshot = {
    releaseId: "release-1", locale: "ja", sourceLocale: "ja", assetManifest: [],
    schema: { collections: [{ id: "posts", label: "記事", titleField: "title", slugField: "slug", pathPrefix: "/cms/posts/", fields: [
      { fieldId: "title", type: "text", label: "題名" }, { fieldId: "slug", type: "text", label: "slug" }, { fieldId: "body", type: "richText", label: "本文" }
    ] }] },
    items: [{ collectionId: "posts", itemId: "one", path: "/cms/posts/one", values: {
      title: "記事", slug: "one", body: '<p style="text-align: center; position: fixed">本文</p>'
    } }]
  };
  const prepared = await prepareManagedCmsStaticRoutes({ snapshots: [snapshot], previousRoutes: [], origin: "https://example.test", prefix: "", siteName: "Example" });
  const routes = [];
  for await (const route of prepared.renderRoutes()) routes.push(route);
  const detail = routes.find(({ path }) => path === "/cms/posts/one");
  assert.ok(detail);
  assert.match(detail.html, /<p style="text-align:center;">本文<\/p>/u);
  assert.match(detail.contentSecurityPolicy, /style-src 'unsafe-inline'/u);
  assert.doesNotMatch(detail.html, /position:fixed/u);
  assert.doesNotMatch(detail.html, /<style>/u, "a body without a table of contents adds no style");
});

test("CMS static detail gives the generated table of contents the same item spacing as published pages", async () => {
  const { CMS_TABLE_OF_CONTENTS_ITEM_CSS } = await import("../dist/presentation.js");
  const snapshot = {
    releaseId: "release-1", locale: "ja", sourceLocale: "ja", assetManifest: [],
    schema: { collections: [{ id: "posts", label: "記事", titleField: "title", slugField: "slug", pathPrefix: "/cms/posts/", fields: [
      { fieldId: "title", type: "text", label: "題名" }, { fieldId: "slug", type: "text", label: "slug" }, { fieldId: "body", type: "richText", label: "本文" }
    ] }] },
    items: [{ collectionId: "posts", itemId: "one", path: "/cms/posts/one", values: {
      title: "記事", slug: "one", body: '<div></div><h2 id="index_a">最初の章</h2><h3 id="index_b">節</h3>'
    } }]
  };
  const prepared = await prepareManagedCmsStaticRoutes({ snapshots: [snapshot], previousRoutes: [], origin: "https://example.test", prefix: "", siteName: "Example" });
  const routes = [];
  for await (const route of prepared.renderRoutes()) routes.push(route);
  const detail = routes.find(({ path }) => path === "/cms/posts/one");
  assert.equal(CMS_TABLE_OF_CONTENTS_ITEM_CSS, "margin:0 0 16px;padding:5px 0;line-height:2");
  assert.ok(detail.html.includes(`<style>main>div>nav>ul>li{${CMS_TABLE_OF_CONTENTS_ITEM_CSS}}</style></head>`));
  assert.match(detail.html, /<main><h1>記事<\/h1><div><nav><ul><li>/u, "the rule matches the generated table of contents");
  assert.match(detail.contentSecurityPolicy, /style-src 'unsafe-inline'/u);
});

test("共有ライブプレビューは日本語と英語の CMS 内部リンクをプレビュー path に保つ", async () => {
  const schema = { collections: [{ id: "posts", label: "記事", titleField: "title", slugField: "slug", pathPrefix: "/cms/posts/", fields: [
    { fieldId: "title", type: "text", label: "題名" }, { fieldId: "slug", type: "text", label: "slug" }, { fieldId: "body", type: "richText", label: "本文" }
  ] }] };
  const snapshots = ["ja", "en"].map((locale) => ({
    releaseId: `release-${locale}`, locale, sourceLocale: "ja", assetManifest: [], schema,
    items: [{ collectionId: "posts", itemId: "one", locale, path: locale === "ja" ? "/cms/posts/one" : "/en/cms/posts/one", values: {
      title: locale === "ja" ? "記事" : "Article", slug: "one", body: '<p><a href="/about?from=cms#top">ページ</a></p>'
    } }]
  }));
  const prepared = await prepareManagedCmsStaticRoutes({ snapshots, previousRoutes: [], origin: "https://draft.example.test", prefix: "/live/site/",
    siteName: "Example", rewriteInternalLinks: true });
  const routes = [];
  for await (const route of prepared.renderRoutes(new Map())) routes.push(route);
  for (const path of ["/cms/posts/one", "/en/cms/posts/one"]) {
    const detail = routes.find((route) => route.path === path);
    assert.ok(detail, path);
    assert.match(detail.html, /href="\/live\/site\/about\?from=cms#top"/u, path);
  }
});

test("CMS long text keeps line breaks in the body but normalizes SEO descriptions", async () => {
  const snapshot = {
    releaseId: "release-1", locale: "en", sourceLocale: "ja", assetManifest: [],
    schema: { collections: [{ id: "circles", label: "Circles", titleField: "title", slugField: "slug", pathPrefix: "/en/circles/", fields: [
      { fieldId: "title", type: "text", label: "Title" }, { fieldId: "slug", type: "text", label: "slug" },
      { fieldId: "body", type: "longText", label: "Body" }
    ] }] },
    items: [{ collectionId: "circles", itemId: "one", path: "/en/circles/one", values: {
      title: "Circle", slug: "one", body: "First paragraph.\nSecond paragraph."
    } }]
  };
  const prepared = await prepareManagedCmsStaticRoutes({ snapshots: [snapshot], previousRoutes: [], origin: "https://example.test", prefix: "", siteName: "Example" });
  const routes = [];
  for await (const route of prepared.renderRoutes()) routes.push(route);
  const detail = routes.find(({ path }) => path === "/en/circles/one");
  assert.ok(detail);
  assert.equal(detail.description, "First paragraph. Second paragraph.");
  assert.match(detail.html, /<meta name="description" content="First paragraph\. Second paragraph\."(?=>)/u);
  assert.match(detail.html, /<p>First paragraph\.<br>Second paragraph\.<\/p>/u);
});

test("CMS rich text drops unsupported and unsafe inline CSS", () => {
  const output = render('<p style="position: fixed; z-index: 9; background-image: url(https://evil.example.test/a.png); text-align: center; color: expression(alert(1))">本文</p>');
  assert.equal(output, '<p style="text-align:center;">本文</p>');
  pageWith('<p style="position: fixed; z-index: 9; background-image: url(https://evil.example.test/a.png); text-align: center; color: expression(alert(1))">本文</p>');
});

test("CMS rich text drops active content and unsafe URLs", () => {
  const html = '<script>alert(1)</script><style>p{}</style><iframe src="https://evil.example.test/"></iframe><svg><script>alert(2)</script></svg>'
    + '<form action="/x"><input name="a"></form><p onclick="alert(3)" style="color:red">残る<a href="javascript:alert(4)">リンク</a></p>'
    + '<img src="data:image/png;base64,AAAA" alt="x"><img src="http://insecure.example.test/a.png"><img src="x" onerror="alert(5)">'
    + '<a href="//evil.example.test/">相対</a><math><mi>x</mi></math><template><p>隠す</p></template>';
  const output = render(html);
  assert.equal(output, '<p style="color:red;">残るリンク</p>相対');
  assert.doesNotMatch(output, /alert|script|iframe|javascript|onerror|onclick|data:/u);
  pageWith(html);
});

test("CMS rich text normalizes nesting that the page document does not allow", () => {
  const html = '<p>段落<span><div>中の区切り</div></span></p><a href="/a"><a href="/b">二重</a></a><li>一覧の外</li>'
    + '<table><tbody><tr><th>項目</th><td>値</td></tr></tbody></table><h2><ul><li>見出し内の一覧</li></ul></h2>'
    + "<div>".repeat(60) + "深い入れ子" + "</div>".repeat(60);
  const document = pageWith(html);
  assert.match(cmsRichTextPlainText(document.body), /段落.*中の区切り.*二重.*一覧の外.*項目 値.*見出し内の一覧.*深い入れ子/u);
});

test("CMS rich text survives pathological nesting and never repeats a heading ID on one page", () => {
  for (const tag of ["div", "span", "ul", "table"]) {
    const html = `<${tag}>`.repeat(5_000) + "底の文字" + `</${tag}>`.repeat(5_000);
    assert.match(cmsRichTextPlainText(pageWith(html).body), /底の文字/u, tag);
  }
  const project = cmsRichTextProjection({ released: true });
  let counter = 0;
  const newId = () => `rich-${++counter}`, value = escapeHtml('<h2 id="index_a">題</h2>');
  const nodes = [...project(value, newId), ...project(value, newId)];
  assert.deepEqual(nodes.map((node) => node.attrs?.id), ["index_a", undefined]);
});

test("CMS release rich text is decoded once and rendered with escaped text and allowed images", () => {
  const source = '<p>"引用" &amp; &lt;記号&gt;</p><img src="https://blocked.example.test/a.png" alt="x">';
  assert.equal(decodeCmsReleaseRichText(escapeHtml(source)), source);
  assert.equal(renderCmsRichTextHtml(convert(source), () => false), "<p>&quot;引用&quot; &amp; &lt;記号&gt;</p>");
  assert.equal(cmsRichTextPlainText(convert("<h2>題</h2><p>本文</p>")), "題 本文");
});

test("CMS rich text builds the table of contents from h2 and h3 headings at the empty placeholder", () => {
  const html = '<p>前置き</p><div></div><h2 id="index_a">最初の<strong>章</strong></h2><p>本文</p><h3 id="index_b">節</h3>'
    + '<h4 id="index_c">細目</h4><h2>飛び先の無い見出し</h2><div></div>';
  const document = pageWith(html), [, toc, , , , , , second] = document.body[0].children;
  assert.equal(toc.tag, "nav");
  const items = toc.children[0].children;
  assert.deepEqual(items.map((item) => [item.children[0].attrs.href, cmsRichTextPlainText(item.children), item.style?.base?.paddingLeft]),
    [["#index_a", "最初の章", undefined], ["#index_b", "節", "64px"]]);
  assert.deepEqual(second.children, [], "only the first placeholder becomes the table of contents");
  assert.match(render(html), /<nav><ul><li><a href="#index_a">最初の章<\/a><\/li><li style="padding-left:64px;"><a href="#index_b">節<\/a><\/li><\/ul><\/nav>/u);
  assert.equal(cmsRichTextPlainText(document.body[0].children), "前置き 最初の章 本文 節 細目 飛び先の無い見出し", "the generated table of contents stays out of descriptions");
  assert.equal(render('<div></div><p>見出しなし</p>'), "<div></div><p>見出しなし</p>");
  assert.equal(render('<div class="box"></div><h2 id="index_a">題</h2>'), '<div></div><h2 id="index_a">題</h2>', "a styled empty box is not a placeholder");
  assert.equal(render('<div data-type="table_of_contents"><ul><li>古い目次</li></ul></div><h2 id="index_a">題</h2>'),
    '<nav><ul><li><a href="#index_a">題</a></li></ul></nav><h2 id="index_a">題</h2>');
});

test("CMS rich text keeps http links but never http images or dangerous schemes", () => {
  const html = '<p><a href="http://example.test/shop" target="_blank">店</a><a href="javascript:alert(1)">危険</a><a href="data:text/html,x">データ</a></p>'
    + '<img src="http://example.test/a.png" alt="x">';
  assert.equal(render(html), '<p><a href="http://example.test/shop" target="_blank" rel="noopener">店</a>危険データ</p>');
  pageWith(html);
});

test("CMS rich text images fit the body column unless the source sizes them", () => {
  const [plain, sized] = pageWith('<img src="https://media.example.test/a.webp" alt="">'
    + '<img src="https://media.example.test/b.webp" alt="" style="max-width: 640px; height: 320px">').body[0].children;
  assert.deepEqual(plain.style.base, { maxWidth: "100%", height: "auto" });
  assert.deepEqual(sized.style.base, { maxWidth: "640px", height: "320px" });
});
