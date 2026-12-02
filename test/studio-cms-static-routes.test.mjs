import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const bundle = await build({
  stdin: { contents: 'export { prepareManagedCmsStaticRoutes } from "./studio/managed-cms-static.ts"; export { managedCmsCollectionKey, managedCmsItemRouteKey } from "./studio/managed-page-publication.ts"; export { PublicationInputs } from "./studio/managed-publication-inputs.ts"; export { emptyManagedPublicPolicy } from "./studio/managed-embed-contract.ts";',
    resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
  bundle: true, format: "esm", platform: "node", target: "node22", write: false
});
const { emptyManagedPublicPolicy, managedCmsCollectionKey, managedCmsItemRouteKey, prepareManagedCmsStaticRoutes, PublicationInputs } =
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

test("a template in one language leaves another language's generic list while its items stay generic", async () => {
  const english = { ...snapshot, releaseId: "release-en", locale: "en", schema: { collections: snapshot.schema.collections
    .map((collection) => ({ ...collection, pathPrefix: collection.pathPrefix.replace("/cms/", "/en/cms/") })) }, items: [
    { collectionId: "posts", itemId: "one", path: "/en/cms/posts/one", values: { title: "One", slug: "one" } }
  ] };
  const englishPaths = (prepared) => rendered(prepared).then((routes) => paths(routes.filter(({ locale }) => locale === "en")));
  const japaneseTemplate = detailRoutes(["posts"], { one: "/articles/one", two: "/articles/two" });
  const kept = await prepare({ snapshots: [snapshot, english], detailRoutes: japaneseTemplate });
  assert.deepEqual(await englishPaths(kept), ["/en/cms", "/en/cms/posts", "/en/cms/posts/one"],
    "English items without an English template keep their generic list; a collection with no English items has no list");
  assert.equal(kept.redirects.some(({ locale }) => locale === "en"), false);

  // 案内する項目が無い言語では、空の一覧も CMS の入口も出さない（空のページを index させない）。
  const empty = await prepare({ snapshots: [snapshot, { ...english, items: [] }], detailRoutes: japaneseTemplate });
  assert.deepEqual(await englishPaths(empty), []);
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
