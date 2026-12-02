import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const bundle = await build({
  stdin: { contents: 'export { prepareManagedCmsStaticRoutes } from "./studio/managed-cms-static.ts"; export { managedCmsCollectionKey, managedCmsDetailRoutes, managedCmsItemRouteKey } from "./studio/managed-page-publication.ts"; export { PublicationInputs } from "./studio/managed-publication-inputs.ts"; export { emptyManagedPublicPolicy } from "./studio/managed-embed-contract.ts";',
    resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
  bundle: true, format: "esm", platform: "node", target: "node22", write: false
});
const { emptyManagedPublicPolicy, managedCmsCollectionKey, managedCmsDetailRoutes, managedCmsItemRouteKey, prepareManagedCmsStaticRoutes, PublicationInputs } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);

const fields = [{ fieldId: "title", type: "text", label: "題名" }, { fieldId: "slug", type: "text", label: "slug" }];
const snapshot = {
  releaseId: "release-2", locale: "ja", sourceLocale: "ja", assetManifest: [], redirects: [],
  schema: { collections: [
    { id: "posts", label: "記事", titleField: "title", slugField: "slug", pathPrefix: "/cms/posts/", fields },
    { id: "circles", label: "サークル", titleField: "title", slugField: "slug", pathPrefix: "/cms/circles/", fields }
  ] },
  items: [
    { collectionId: "posts", itemId: "one", path: "/cms/posts/one", values: { title: "One", slug: "one" } },
    { collectionId: "posts", itemId: "two", path: "/cms/posts/two", values: { title: "Two", slug: "two" } },
    { collectionId: "circles", itemId: "walk", path: "/cms/circles/walk", values: { title: "Walk", slug: "walk" } }
  ]
};
const prepare = (input = {}) => prepareManagedCmsStaticRoutes({ snapshots: [snapshot], previousRoutes: [], origin: "https://example.test",
  prefix: "", siteName: "Example", policy: undefined, ...input });
const rendered = async (prepared) => {
  const routes = [];
  for await (const route of prepared.renderRoutes()) routes.push(route);
  return routes;
};
const paths = (routes) => routes.map(({ path }) => path).sort();
const detailRoutes = (collections, items) => ({ collections: new Set(collections.map((id) => managedCmsCollectionKey("ja", id))),
  items: new Map(Object.entries(items).map(([itemId, path]) => [managedCmsItemRouteKey("ja", itemId === "walk" ? "circles" : "posts", itemId), path])) });

test("a site without detail templates keeps every generic CMS route", async () => {
  const prepared = await prepare();
  assert.deepEqual(paths(await rendered(prepared)), ["/cms", "/cms/circles", "/cms/circles/walk", "/cms/posts", "/cms/posts/one", "/cms/posts/two"]);
  assert.deepEqual(prepared.redirects, []);
});

test("a collection with a detail template moves its items there and drops its generic list", async () => {
  // テンプレートの絞り込みに入らない項目（two）は、汎用の詳細を残して公開 URL を失わない。
  const prepared = await prepare({ detailRoutes: detailRoutes(["posts"], { one: "/articles/one" }) });
  const routes = await rendered(prepared);
  assert.deepEqual(paths(routes), ["/cms", "/cms/circles", "/cms/circles/walk", "/cms/posts/two"]);
  assert.deepEqual(prepared.redirects, [{ locale: "ja", fromPath: "/cms/posts/one", toPath: "/articles/one" }]);
  const root = routes.find(({ path }) => path === "/cms");
  assert.equal(root.noindex, false);
  assert.match(root.html, /href="\/cms\/circles"/u);
  assert.doesNotMatch(root.html, /href="\/cms\/posts"/u, "the root does not link to a list that is not published");
  assert.deepEqual(prepared.pages.map(({ path }) => path).sort(), ["/cms", "/cms/circles", "/cms/circles/walk", "/cms/posts/two"]);
  assert.equal(prepared.routeKeys.length, 6, "every generic route is replaced so an earlier publication cannot keep it");
});

test("the CMS root is left out when every list has a detail template", async () => {
  const prepared = await prepare({ detailRoutes: detailRoutes(["posts", "circles"], { one: "/articles/one", two: "/articles/two", walk: "/circles/walk" }) });
  assert.deepEqual(await rendered(prepared), []);
  assert.equal(prepared.routeKeys.length, 6, "an earlier root and lists are replaced");
  assert.deepEqual(prepared.redirects.map(({ fromPath, toPath }) => [fromPath, toPath]),
    [["/cms/posts/one", "/articles/one"], ["/cms/posts/two", "/articles/two"], ["/cms/circles/walk", "/circles/walk"]]);
});

test("each generic CMS route records only the release entries and routes it reads", async () => {
  const prepared = await prepare({ detailRoutes: detailRoutes(["posts"], { one: "/articles/one" }) });
  const inputs = new PublicationInputs({ origin: "https://example.test", prefix: "", siteName: "Example", policy: emptyManagedPublicPolicy(),
    snapshots: [snapshot], cmsRoute: prepared.route });
  const reads = async (path) => {
    const route = prepared.routes.find((candidate) => candidate.path === path);
    const reader = inputs.reader(route.snapshot);
    await prepared.render(route, reader);
    return [...reader.names];
  };
  const item = await reads("/cms/posts/two");
  assert.ok(item.includes("cms-item:posts:two") && item.includes("cms-schema"));
  assert.equal(item.some((name) => name.startsWith("cms-list:") || name === "cms-item:posts:one"), false,
    "an item route does not depend on the other items of its collection");
  assert.ok((await reads("/cms/circles")).includes("cms-list:circles"), "a list depends on every item of its collection");
  const root = await reads("/cms");
  assert.ok(root.includes("cms-route:ja:list:posts:") && root.includes("cms-route:ja:list:circles:"),
    "the entry depends on which lists are published, not on their items");
  assert.equal(root.some((name) => name.startsWith("cms-item:")), false);
});

const englishSchema = { collections: snapshot.schema.collections
  .map((collection) => ({ ...collection, pathPrefix: collection.pathPrefix.replace("/cms/", "/en/cms/") })) };
const englishPaths = (prepared) => rendered(prepared).then((routes) => paths(routes.filter(({ locale }) => locale === "en")));

test("a template in one language removes the collection's generic list and details in a language without a template (#776)", async () => {
  const english = { ...snapshot, releaseId: "release-en", locale: "en", schema: englishSchema, items: [
    { collectionId: "posts", itemId: "one", path: "/en/cms/posts/one", values: { title: "One", slug: "one" } },
    { collectionId: "circles", itemId: "walk", path: "/en/cms/circles/walk", values: { title: "Walk", slug: "walk" } }
  ] };
  // どの言語にもテンプレートが無い collection は、今どおり汎用の一覧と詳細を出す。
  assert.deepEqual(await englishPaths(await prepare({ snapshots: [snapshot, english] })),
    ["/en/cms", "/en/cms/circles", "/en/cms/circles/walk", "/en/cms/posts", "/en/cms/posts/one"]);

  const japaneseTemplate = detailRoutes(["posts"], { one: "/articles/one", two: "/articles/two" });
  const prepared = await prepare({ snapshots: [snapshot, english], detailRoutes: japaneseTemplate });
  assert.deepEqual(await englishPaths(prepared), ["/en/cms", "/en/cms/circles", "/en/cms/circles/walk"],
    "an English item of a collection with a Japanese template has no generic detail, and its collection no generic list");
  assert.equal(prepared.route("en", "item", "posts", "one"), null, "pages that read the English route see that it is gone");
  assert.equal(prepared.pages.some(({ path }) => path.startsWith("/en/cms/posts")), false, "the sitemap leaves it out");
  assert.equal(prepared.redirects.some(({ locale }) => locale === "en"), false, "the generic URL answers 404, not a redirect");

  // 案内する項目が無い言語では、空の一覧も CMS の入口も出さない（空のページを index させない）。
  const empty = await prepare({ snapshots: [snapshot, { ...english, items: english.items.filter(({ collectionId }) => collectionId === "posts") }],
    detailRoutes: japaneseTemplate });
  assert.deepEqual(await englishPaths(empty), []);
});

test("a private template does not keep its language's generic details, and the template filter keeps them only where the template is (#776)", async () => {
  // ja のテンプレートは公開・絞り込みで two を外す。en のテンプレートは公開か非公開。
  const item = (locale, itemId, audience) => ({ collectionId: "posts", itemId, path: `${locale === "ja" ? "" : "/en"}/cms/posts/${itemId}`,
    values: { title: itemId, slug: itemId, audience } });
  const japanese = { ...snapshot, items: [item("ja", "one", []), item("ja", "two", ["featured"])] };
  const english = { ...snapshot, releaseId: "release-en", locale: "en", schema: englishSchema, items: [item("en", "one", []), item("en", "two", ["featured"])] };
  const filter = { fieldId: "audience", excludes: "featured" };
  const template = (locale, cmsSnapshot, visible) => ({ siteId: "site", pageId: `articles-${locale}`, locale, title: "記事", sourceRevision: 1, source: "source",
    path: locale === "ja" ? "/articles" : "/en/articles", public: visible, cmsSnapshot, readDocument: async () => { throw new Error("not read"); },
    bindings: { schemaVersion: 1, siteId: "site", pageId: `articles-${locale}`, locale, lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", filter, fields: [] } } });
  // 汎用の英語の詳細は前回の公開で出ていた（#776 の公開中の route）。route は毎回作るので、次の公開で外れる。
  const previousRoutes = [{ pageId: "cms_previous", locale: "en", path: "/en/cms/posts/one", sourceRevision: 1 }];
  const publish = (englishPublic) => prepare({ snapshots: [japanese, english], previousRoutes,
    detailRoutes: managedCmsDetailRoutes([template("ja", japanese, true), template("en", english, englishPublic)]) });

  const hidden = await publish(false);
  assert.deepEqual(paths(hidden.routes), ["/cms/posts/two"], "only the Japanese item outside the Japanese template's filter stays generic");
  assert.deepEqual(hidden.redirects, [{ locale: "ja", fromPath: "/cms/posts/one", toPath: "/articles/one" }]);

  const shown = await publish(true);
  assert.deepEqual(paths(shown.routes), ["/cms/posts/two", "/en/cms/posts/two"]);
  assert.deepEqual(shown.redirects.map(({ fromPath, toPath }) => [fromPath, toPath]),
    [["/cms/posts/one", "/articles/one"], ["/en/cms/posts/one", "/en/articles/one"]]);

  // ja の汎用の詳細（two）は en の route を読む（hreflang）。テンプレートの公開・非公開で、その入力の値が変わる。
  const reads = async (prepared) => {
    const inputs = new PublicationInputs({ origin: "https://example.test", prefix: "", siteName: "Example", policy: emptyManagedPublicPolicy(),
      snapshots: [japanese, english], cmsRoute: prepared.route });
    const route = prepared.routes.find(({ path }) => path === "/cms/posts/two");
    const reader = inputs.reader(route.snapshot);
    const { html } = await prepared.render(route, reader);
    const name = "cms-route:en:item:posts:two";
    assert.ok(reader.names.has(name));
    return { html, digest: await inputs.digest(name, route.snapshot) };
  };
  const [before, after] = [await reads(shown), await reads(hidden)];
  assert.notEqual(before.digest, after.digest);
  assert.match(before.html, /hreflang="en" href="https:\/\/example\.test\/en\/cms\/posts\/two"/u);
  assert.doesNotMatch(after.html, /hreflang="en"/u);
});

test("one function decides an item's detail page (template, generic or none), and pages with lists record it (#780)", async () => {
  const english = { ...snapshot, releaseId: "release-en", locale: "en", schema: englishSchema, items: [
    { collectionId: "posts", itemId: "one", path: "/en/cms/posts/one", values: { title: "One", slug: "one" } },
    { collectionId: "circles", itemId: "walk", path: "/en/cms/circles/walk", values: { title: "Walk", slug: "walk" } }
  ] };
  const template = (locale, cmsSnapshot, visible) => ({ siteId: "site", pageId: `articles-${locale}`, locale, title: "記事", sourceRevision: 1, source: "source",
    path: locale === "ja" ? "/articles" : "/en/articles", public: visible, cmsSnapshot, readDocument: async () => { throw new Error("not read"); },
    bindings: { schemaVersion: 1, siteId: "site", pageId: `articles-${locale}`, locale, lists: [], detail: { collectionId: "posts", slugFieldId: "slug", fields: [] } } });
  const publish = (englishPublic) => prepare({ snapshots: [snapshot, english],
    detailRoutes: managedCmsDetailRoutes([template("ja", snapshot, true), template("en", english, englishPublic)]) });
  const hidden = await publish(false), shown = await publish(true);
  assert.equal(hidden.itemDetailPath("ja", "posts", "one"), "/articles/one");
  assert.equal(hidden.itemDetailPath("en", "posts", "one"), null, "an English item whose English template is private has no detail page");
  assert.equal(shown.itemDetailPath("en", "posts", "one"), "/en/articles/one");
  assert.equal(hidden.itemDetailPath("en", "circles", "walk"), "/en/cms/circles/walk", "a collection without templates keeps its generic detail");
  assert.equal(hidden.itemDetailPath("en", "posts", "missing"), null);

  // ページの一覧は、collection の項目の詳細ページを入力に記録する。テンプレートの公開・非公開で値が変わり、ページを描き直す。
  const recorded = async (prepared) => {
    const inputs = new PublicationInputs({ origin: "https://example.test", prefix: "", siteName: "Example", policy: emptyManagedPublicPolicy(),
      snapshots: [snapshot, english], cmsRoute: prepared.route, cmsItemDetailPath: prepared.itemDetailPath });
    const reader = inputs.reader(english);
    assert.equal(reader.cmsSource().itemDetailPath(english.items[0]), prepared.itemDetailPath("en", "posts", "one"));
    assert.ok(reader.names.has("cms-detail:posts"));
    return inputs.digest("cms-detail:posts", english);
  };
  assert.notEqual(await recorded(hidden), await recorded(shown));
  assert.equal(await recorded(hidden), await recorded(await publish(false)));
});

test("the CMS entry of a site whose collections have no lists follows its generic items", async () => {
  // 一覧を持たない collection（pathPrefix: null）だけの Site。入口の有無は汎用の詳細の有無で決まる。
  const unlisted = { ...snapshot, schema: { collections: [{ ...snapshot.schema.collections[0], pathPrefix: null }] },
    items: [{ collectionId: "posts", itemId: "one", path: "/notes/one", values: { title: "One", slug: "one" } }] };
  const first = await prepare({ snapshots: [unlisted] });
  assert.deepEqual(paths(await rendered(first)), ["/cms", "/notes/one"], "publishing the first item also creates the entry");
  const emptied = await prepare({ snapshots: [{ ...unlisted, items: [] }] });
  assert.deepEqual(paths(await rendered(emptied)), [], "removing the last item renders no entry");
  assert.deepEqual(emptied.pages, [], "nothing generic is left to serve, so the manifest, sitemap and llms.txt drop it");
});
