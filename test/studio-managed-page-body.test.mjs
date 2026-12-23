import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { parseCmsItemRevision, parseCmsSchema, resolveCmsPageBindings } from "@niho/web/cms-v2";
import { parsePageDocument } from "@niho/web/core";
import { renderPageToHtml } from "@niho/web/server";
import { createBlankEmbedRegistry } from "../dist/embeds.js";
import { pageScope } from "../dist/css.js";
import { renderManagedPageBody } from "../dist/managed-page-body.js";
import { composeSiteFrame, parseSiteStylesWithFrame, siteFramePageCss } from "../dist/site-frame.js";
import { postsDefinition, tagsDefinition } from "./collection-fixtures.mjs";

// 公開ページの本文は、枠の有無によらず編集画面のキャンバスと同じ描画器（renderManagedPageBody）で描く。
// 枠の無いページは以前、公開用の parser で読み直す PageRenderer（renderPageToHtml）で描いていた。その出力と同じであることを確かめる。
const ORIGIN = "https://sites.example";
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: 'export { renderManagedPage } from "./studio/managed-page-publication.ts"; export { managedPublicBlocks, planManagedPublicRender, managedPublicHead } from "./studio/managed-public-policy.ts"; export { emptyManagedPublicPolicy } from "./studio/managed-embed-contract.ts"; export { localizeSiteLinks, localizedRoutes } from "./studio/managed-locale-links.ts";',
    resolveDir: fileURLToPath(new URL("..", import.meta.url))
  },
  bundle: true, format: "esm", platform: "node", target: "node22", write: false,
  define: { __PUBLIC_NIHO_EMBEDS_PATH__: JSON.stringify("/_niho/niho-embeds-012345abcdef.js"), __PUBLIC_PRESENTATION_PATH__: JSON.stringify("/_niho/presentation-012345abcdef.js") },
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(`${process.cwd()}/studio-page-body-test.mjs`);' }
});
const { renderManagedPage, managedPublicBlocks, planManagedPublicRender, managedPublicHead, emptyManagedPublicPolicy, localizeSiteLinks, localizedRoutes } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString("base64")}`);

const element = (id, tag, children = [], extra = {}) => ({ type: "element", id, tag, children, ...extra });
const text = (value) => ({ type: "text", text: value });

test("public carousel clock records the first visible image before the runtime and preloads the next", async () => {
  const head = await managedPublicHead({ carouselClock: true });
  const source = head.scripts.match(/<script>([\s\S]*?)<\/script>/u)?.[1];
  assert.ok(source);
  assert.ok(head.csp.includes(`'sha256-${createHash("sha256").update(source).digest("base64")}'`));
  const dom = new JSDOM(`<!doctype html><html><head>${head.scripts}</head><body><div data-nw-carousel="hero" data-nw-carousel-autoplay="4000"><div data-nw-carousel-slide="0"><img src="/one"></div><div data-nw-carousel-slide="1" hidden><img src="/two" loading="lazy"></div></div></body></html>`, {
    url: "https://sites.example", runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(window) { window.requestAnimationFrame = callback => { callback(); return 1; }; window.matchMedia = () => ({ matches: false }); }
  });
  const { window } = dom, root = window.document.querySelector("[data-nw-carousel]"), image = root.querySelector("img");
  image.getBoundingClientRect = () => ({ top: 0, left: 0, bottom: 100, right: 100, width: 100, height: 100 });
  let signaled = 0; root.addEventListener("nw-carousel-visible", () => signaled++);
  image.dispatchEvent(new window.Event("load"));
  assert.ok(Number(root.dataset.nwCarouselVisibleAt) > 0);
  assert.equal(signaled, 1);
  assert.equal(root.querySelector('[data-nw-carousel-slide="1"] img').getAttribute("loading"), "eager");
  image.dispatchEvent(new window.Event("load")); assert.equal(signaled, 1, "responsive image reloads do not restart the clock");
  dom.window.close();
});
const siteStyles = {
  tokens: { brand: { type: "color", value: "#0055aa" }, gap: { type: "length", value: "24px" } },
  textStyles: { lead: { base: { fontSize: "18px", fontWeight: "700" }, responsive: [{ minWidth: 960, declarations: { fontSize: "22px" } }] } }
};
/** 保存した文書を読むときと同じく、検証した文書。公開はこれを読み直さずに描く。 */
const validated = (document) => parsePageDocument(document, managedPublicBlocks, { siteStyles });
const page = (pageId, body, extra = {}) => validated({ schemaVersion: 1, siteId: "body-test", pageId, locale: "ja", revision: 1, title: pageId, tokens: {}, body, ...extra });
const policy = { ...emptyManagedPublicPolicy(), resourceOrigins: ["https://media.example.test"],
  frameOrigins: ["https://www.youtube-nocookie.com", "https://www.google.com", "https://booking.example.test"] };
const assetManifest = [{ reference: { provider: "studio", id: "hero" }, url: "https://media.example.test/hero.jpg", width: 1600, height: 900, altText: "海" }];
const embeds = [{ refId: "managed-1", src: new URL("https://booking.example.test/embed/1") }];

/** 公開ページの HTML から本文（scoped style と本文）を取り出す。 */
const bodyOf = (html) => html.slice(html.indexOf("<body>") + "<body>".length, html.lastIndexOf("</body>"));
test("managed publication expands static list rows before link, image policy and SEO processing", async () => {
  const document = page("static-list", [element("equipment", "ul", [element("equipment-card", "li", [
    element("equipment-title", "h2"), element("equipment-link", "a", [text("詳細")]), element("equipment-image", "img", [], { attrs: { src: "/placeholder.webp", alt: "" } })
  ])], { itemList: {
    fields: [
      { id: "title", label: "名前", kind: "text", binding: "equipment-title" },
      { id: "url", label: "リンク", kind: "link", binding: "equipment-link" },
      { id: "photo", label: "写真", kind: "image", binding: "equipment-image" }
    ],
    rows: [
      { id: "first", values: { title: "カメラ\n標準セット", url: "/guide", photo: { asset: { provider: "studio", id: "hero" }, alt: "製品写真" } } },
      { id: "second", values: { title: "マイク", url: "/guide", photo: { src: "https://blocked.example.test/equipment.jpg", alt: "マイク写真" } } }
    ]
  } })]);
  const output = await publish(document, { prefix: "/sites/demo", publicPath: "/sites/demo" });
  const dom = new JSDOM(bodyOf(output.html));
  const cards = [...dom.window.document.querySelectorAll("ul > li")];
  assert.equal(cards.length, 2);
  const heading = cards[0].querySelector("h2");
  assert.deepEqual([...heading.childNodes].map((node) => node.nodeName === "BR" ? "\n" : node.textContent), ["カメラ", "\n", "標準セット"]);
  assert.equal(cards[0].querySelector("img").getAttribute("src"), "https://media.example.test/hero.jpg");
  assert.doesNotMatch(output.html, /blocked\.example\.test/u);
  assert.equal(cards[0].querySelector("a").getAttribute("href"), "/sites/demo/guide");
  dom.window.close();
});

test("lists in a shared frame bind values through the prefixed template IDs", async () => {
  const lists = element("frame-list", "ul", [element("frame-li", "li", [element("frame-label", "p", [text("見本テキスト")])])], { itemList: {
    fields: [{ id: "label", label: "テキスト", kind: "text", binding: "frame-label" }],
    rows: [{ id: "first", values: { label: "共通行1" } }, { id: "second", values: { label: "共通行2" } }]
  } });
  const framedStyles = parseSiteStylesWithFrame({ ...siteStyles, frame: { ja: { header: [element("frame-header", "header", [lists])], footer: [] } } });
  const framed = composeSiteFrame(page("frame-list-host", [element("intro", "p", [text("固定ページ")])]), framedStyles.frame);
  const output = await publish(framed, { siteStyles: framedStyles });
  assert.match(output.html, /共通行1/u);
  assert.match(output.html, /共通行2/u);
  assert.doesNotMatch(output.html, /見本テキスト/u);
});
const publish = (document, extra = {}) => renderManagedPage({ document, policy, origin: ORIGIN, prefix: "", path: "/", alternatePath: "/", publicPath: "/",
  siteName: "Body test", embeds, assets: assetManifest, siteStyles, ...extra });
/** 以前の枠の無いページの描画: 公開用の parser で読み直し、PageRenderer で描く。 */
function previousUnframedBody(document) {
  const plan = planManagedPublicRender(parsePageDocument(document, managedPublicBlocks, { siteStyles }), policy, ORIGIN, embeds, assetManifest);
  return renderPageToHtml(plan.document, managedPublicBlocks, { siteStyles, assets: plan.assets, imageHints: plan.imageHints,
    blankEmbeds: createBlankEmbedRegistry({ parentOrigin: ORIGIN, entries: [], frameOrigins: policy.frameOrigins }) });
}

const normal = page("normal", [
  element("title", "h1", [text("海のそばの家")], { style: { textStyle: "lead", base: { color: { token: "brand" } } } }),
  element("intro", "p", [text("鎌倉の"), element("intro-link", "a", [text("会社案内")], { attrs: { href: "/about" } }), text("です。")],
    { style: { base: { marginTop: { token: "gap" } }, responsive: [{ minWidth: 768, declarations: { marginTop: "32px" } }] } }),
  element("outbound", "a", [text("外部")], { attrs: { href: "https://example.test/", target: "_blank" } }),
  element("faq", "details", [element("faq-q", "summary", [text("質問")]), element("faq-a", "p", [text("答え")])]),
  element("list", "ul", [element("item", "li", [text("項目")])]),
  element("contact", "form", [element("name", "input", [], { attrs: { name: "name", autocomplete: "name", "aria-label": "名前" } })])
]);
const images = page("images", [
  element("main", "main", [
    element("hero", "img", [], { asset: { provider: "studio", id: "hero" }, attrs: { alt: "海" } }),
    element("url-image", "img", [], { attrs: { src: "https://media.example.test/photo.jpg", alt: "写真" } }),
    element("srcset-only", "img", [], { attrs: { src: "https://blocked.example.test/only.jpg", srcSet: "https://media.example.test/only.jpg", alt: "許可外の src と候補" } }),
    element("blocked-image", "img", [], { attrs: { src: "https://blocked.example.test/x.jpg", alt: "許可外" } }),
    element("art", "picture", [
      element("art-source", "source", [], { attrs: { srcSet: "https://media.example.test/art.webp", media: "(min-width: 768px)" } }),
      element("art-img", "img", [], { attrs: { src: "https://media.example.test/art.jpg", alt: "絵" } })
    ]),
    element("backdrop", "section", [text("背景")], { style: { base: { backgroundImage: { asset: { provider: "studio", id: "hero" } } } } }),
    element("backdrop-2", "section", [text("背景2")], { style: { base: { backgroundImage: { asset: { provider: "studio", id: "hero" } } } } }),
    element("clip", "video", [], { attrs: { src: "https://media.example.test/clip.mp4", "aria-label": "動画" } }),
    element("missing-video", "video", [], { attrs: { title: "動画なし" } })
  ])
]);
const embedded = page("embeds", [
  element("youtube", "div", [], { embed: { provider: "youtube", title: "紹介動画", source: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" } }),
  element("map", "div", [], { embed: { provider: "map", title: "地図", source: "https://www.google.com/maps/embed?pb=synthetic-fixture" } }),
  element("blocked", "div", [], { embed: { provider: "url", title: "許可外", source: "https://blocked.example.test/embed" } }),
  element("booking", "div", [], { embed: { provider: "url", title: "予約", source: "https://booking.example.test/embed/view" } }),
  element("empty", "div", [], { embed: { provider: "map", title: "未設定" } }),
  { type: "component", id: "managed", block: "ManagedEmbed", props: { refId: "managed-1", background: "transparent", initialHeight: 480 } },
  { type: "component", id: "unknown-managed", block: "ManagedEmbed", props: { refId: "missing", background: "transparent", initialHeight: 320 } }
]);
const noindex = page("hidden", [element("note", "p", [text("検索に出さない")])], { meta: { noindex: true, description: "非公開の説明" } });

/** CMS の一覧と詳細（リッチテキストを含む）。保存した文書と同じく、結び付けの解決で検証した文書。 */
function cmsPages() {
  const fieldId = (key) => key === null ? null : `field-${key}`;
  const definition = (source) => ({ ...source, titleField: fieldId(source.titleField), slugField: fieldId(source.slugField),
    imageField: fieldId(source.imageField), subtitleField: fieldId(source.subtitleField),
    fields: source.fields.filter(({ key }) => key !== "related").map((field) => ({ ...field, fieldId: fieldId(field.key) })) });
  const siteId = "body-test", locale = "ja";
  const schema = parseCmsSchema({ contractVersion: 2, siteId, schemaRevision: "schema-1", retiredFields: [], collections: [definition(postsDefinition()), definition(tagsDefinition())] });
  const item = (itemId, title, slug) => parseCmsItemRevision({ collectionId: "posts", itemId, locale, siteId, schemaRevision: schema.schemaRevision, revision: `rev-${itemId}`,
    values: { "field-title": title, "field-slug": slug, "field-body": "<p>本文</p>", "field-source": `https://example.test/${slug}` } }, schema);
  const items = [item("p1", "海辺の朝", "morning"), item("p2", "読書会", "books")];
  const listPage = page("news", [element("story", "article", [
    element("story-link", "a", [text("題")], { attrs: { href: "/" } }), element("story-cover", "img", [], { attrs: { src: "https://media.example.test/fallback.jpg", alt: "" } })
  ])]);
  const list = resolveCmsPageBindings(listPage, { schemaVersion: 1, siteId, pageId: "news", locale, lists: [{ templateNodeId: "story", collectionId: "posts", limit: 10, fields: [
    { nodeId: "story-link", target: "text", fieldId: "field-title" }, { nodeId: "story-link", target: "link", fieldId: "field-source" }] }] },
  { schema, items }, { blocks: managedPublicBlocks, page: { siteStyles } });
  const detailPage = page("story", [element("story-title", "h1", [text("題")]), element("story-body", "div", [text("本文の位置")])]);
  const detail = resolveCmsPageBindings(detailPage, { schemaVersion: 1, siteId, pageId: "story", locale, lists: [], detail: { collectionId: "posts", slugFieldId: "field-slug",
    fields: [{ nodeId: "story-title", target: "text", fieldId: "field-title" }, { nodeId: "story-body", target: "rich-text", fieldId: "field-body" }] } },
  { schema, items }, { blocks: managedPublicBlocks, page: { siteStyles }, detail: { slug: "morning" },
    richText: (value, newId) => [element(newId(), "h2", [text("見出し")]), element(newId(), "p", [text(value.replace(/<[^>]+>/gu, ""))])] });
  return { list, detail };
}

test("unframed pages render the same body through the editor canvas renderer as the strict public renderer did", async () => {
  const { list, detail } = cmsPages();
  assert.equal(list.body.length, 2, "one article per CMS item");
  assert.equal(detail.body[1].children[0].tag, "h2", "the rich text replaces the placeholder");
  for (const [name, document, extra] of [["normal", normal], ["images", images], ["embeds", embedded], ["noindex", noindex],
    ["cms list", list], ["cms detail", detail, { cmsDetailItem: true, richTextNodeIds: ["story-body"] }],
    ["without site frame", validated({ ...normal, meta: { withoutSiteFrame: true } })]]) {
    const published = await publish(document, extra);
    assert.equal(bodyOf(published.html), previousUnframedBody(document), name);
  }
  // 公開の手当て（素材・候補・埋め込み）が本文に出ていることも確かめる。
  const imageBody = bodyOf((await publish(images)).html), embedBody = bodyOf((await publish(embedded)).html);
  assert.match(imageBody, /src="https:\/\/media\.example\.test\/hero\.jpg"[^>]*width="1600"/u);
  assert.match(imageBody, /<img alt="海" fetchPriority="high"/u);
  assert.match(imageBody, /data-nw-lazy-bg=""/u);
  assert.match(embedBody, /src="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ"/u);
  assert.match(embedBody, /data-managed-embed-ref="managed-1"/u);
  assert.doesNotMatch(embedBody, /blocked\.example\.test/u);
  assert.match((await publish(noindex)).html, /<meta name="robots" content="noindex, nofollow">/u);
});

test("the language switch keeps the same body on an unframed page", async () => {
  const routes = [{ pageId: "home", locale: "ja", path: "/" }, { pageId: "home", locale: "en", path: "/en" }];
  const switcher = page("home", [element("lang-nav", "nav", [
    element("to-en", "a", [text("English")], { attrs: { href: "/en", hrefLang: "en", lang: "en" } }),
    element("to-fr", "a", [text("Français")], { attrs: { href: "/fr", hrefLang: "fr", lang: "fr" } })
  ], { attrs: { "aria-label": "言語" } }), element("about", "a", [text("会社")], { attrs: { href: "/en/about" } })]);
  const catalog = { alternates: () => routes, localizedRoutes: localizedRoutes(routes), breadcrumbs: () => undefined };
  const published = await publish(switcher, { catalog });
  const localized = localizeSiteLinks(switcher, { path: "/", origin: ORIGIN, routes: catalog.localizedRoutes });
  assert.equal(bodyOf(published.html), previousUnframedBody(localized));
  assert.match(bodyOf(published.html), /<a href="\/en" hrefLang="en" lang="en"/u);
  assert.doesNotMatch(bodyOf(published.html), /Français/u, "a switch to a language without a page is left out");
});

test("canvas and publication apply the same paragraph reset only to pages using the site's frame", async () => {
  const framedStyles = parseSiteStylesWithFrame({ frame: { ja: { header: [], footer: [] } } });
  for (const [document, resetsMargins] of [
    [normal, true],
    [validated({ ...normal, meta: { withoutSiteFrame: true } }), false],
    [validated({ ...normal, locale: "en" }), false]
  ]) {
    const scope = `[data-nw-scope="${pageScope(document)}"]`;
    const css = siteFramePageCss(document, framedStyles.frame, scope);
    assert.equal(css.includes("p,ul,ol"), resetsMargins);
    const framed = composeSiteFrame(document, framedStyles.frame);
    const output = await publish(framed, { siteStyles: framedStyles });
    assert.ok(output.html.includes(`body{margin:0}${css}`));
  }
});

test("framed and unframed pages share one renderer; only the strict parser rejected the frame's overlay attributes", async () => {
  const frameElement = (id, tag, children = [], attrs) => element(id, tag, children, attrs ? { attrs } : {});
  const home = frameElement("site-home", "a", [text("ホーム")], { href: "/" });
  const menuOpen = frameElement("site-menu-open", "button", [text("メニュー")], { id: "site-menu-open", type: "button" });
  const footer = [frameElement("site-footer", "footer", [text("共通フッター")])];
  const overlays = [{ id: "site-menu", label: "サイトメニュー", triggerIds: ["site-menu-open"], closeIds: ["site-menu-close"],
    body: [frameElement("site-menu-panel", "nav", [frameElement("site-menu-close", "button", [text("閉じる")], { id: "site-menu-close", type: "button" })])] }];
  for (const frame of [{ ja: { header: [frameElement("site-header", "header", [home])], footer } },
    { ja: { header: [frameElement("site-header", "header", [home, menuOpen])], footer, overlays } }]) {
    // 枠は Site のスタイルの保存で検証し、検証済みのページと合成する（公開と同じ）。
    const framedStyles = parseSiteStylesWithFrame({ ...siteStyles, frame });
    const framed = composeSiteFrame(normal, framedStyles.frame);
    const published = await publish(framed, { siteStyles: framedStyles });
    const plan = planManagedPublicRender(framed, policy, ORIGIN, embeds, assetManifest);
    const options = { siteStyles: framedStyles, assets: plan.assets, imageHints: plan.imageHints,
      blankEmbeds: createBlankEmbedRegistry({ parentOrigin: ORIGIN, entries: [], frameOrigins: policy.frameOrigins }) };
    const body = renderManagedPageBody(plan.document, { blocks: managedPublicBlocks, ...options });
    assert.equal(bodyOf(published.html), body);
    assert.match(body, /data-nw-node="nwframe-f-site-footer"/u);
    if (framedStyles.frame.ja.overlays) {
      // 枠の overlay の制御に付く属性は、公開用の parser が受け付けない。枠のあるページを PageRenderer で描けなかった理由。
      assert.match(body, /data-nw-overlay="site-menu"/u);
      assert.throws(() => renderPageToHtml(plan.document, managedPublicBlocks, options), /unknown field/u);
    } else assert.equal(body, renderPageToHtml(plan.document, managedPublicBlocks, options));
    // 枠のある言語でも、枠を外したページの本文は枠の無いサイトのページと同じ。
    const unframed = validated({ ...normal, meta: { withoutSiteFrame: true } });
    assert.equal(bodyOf((await publish(composeSiteFrame(unframed, framedStyles.frame), { siteStyles: framedStyles })).html), previousUnframedBody(unframed));
  }
});

test("the live preview render skips the publication CSP limit that publishing still enforces", async () => {
  // live プレビューは応答の CSP を固定値に置き換える。公開用の CSP が上限を超えても、プレビューは 503 にしない。
  const longOrigins = Array.from({ length: 24 }, (_, index) => `https://s${index}.${"a".repeat(80)}.example`);
  const sha256 = "a".repeat(64);
  const input = { policy: { ...policy, scriptOrigins: longOrigins, connectOrigins: longOrigins }, siteScripts: [{ name: "enhance", sha256, bytes: 10 }] };
  const document = page("csp-limit", [element("intro", "p", [text("本文")])]);
  await assert.rejects(publish(document, input), /CSP exceeds 2048/u, "公開では今どおり止める");
  const preview = await publish(document, { ...input, replacesContentSecurityPolicy: true });
  assert.ok(preview.html.includes(`<script type="module" src="/_niho/scripts/${sha256}.js"></script>`));
  assert.ok(preview.contentSecurityPolicy.length > 2048, "置き換える前の CSP は上限を超えている");
});

test("a CMS list whose filters have no choices still loads the runtime that shows its count (#969)", async () => {
  // 対象の項目が0件だと選択肢の入力欄が1つも作られず、件数の要素の印だけが残る。
  // 印は公開時の展開が足すもの（文書には保存できない）。
  const status = element("status", "p", [text("件数")], { attrs: { "data-nw-cms-search-status": "card", hidden: true } });
  const plan = planManagedPublicRender({ ...page("empty-list", []), body: [status] }, policy, ORIGIN, [], []);
  assert.match((await plan.head(null)).scripts, /\/_niho\/presentation-012345abcdef\.js/u);
});
