import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { renderPageToHtml } from "@niho/web/server";
import { build } from "esbuild";

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: 'export { preparePublishedSiteBatch } from "./managed-publication.ts"; export { parsePublishedSiteManifest } from "./published-site-manifest.ts"; export { managedPagePublicationFailureReason } from "./managed-page-publication.ts";',
    resolveDir: fileURLToPath(new URL("../studio/", import.meta.url)), loader: "ts"
  },
  bundle: true, format: "esm", platform: "node", target: "node22", write: false
});
const { managedPagePublicationFailureReason, parsePublishedSiteManifest, preparePublishedSiteBatch } =
  await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));

function fixture() {
  const objects = new Map(), reads = [], writes = [];
  return {
    objects, reads, writes,
    bucket: {
      async get(key) {
        reads.push(key);
        const value = objects.get(key);
        return value === undefined ? null : { json: async () => JSON.parse(value), text: async () => value };
      },
      async put(key, value, options) {
        assert.equal(options.onlyIf.get("If-None-Match"), "*");
        await new Promise((resolve) => setImmediate(resolve));
        writes.push(key);
        if (objects.has(key)) return null;
        objects.set(key, value);
        return {};
      }
    }
  };
}

const siteId = "site_example";
const defaults = { siteId, expectedVersion: "initial", currentManifestKey: null };
const detail = { pageId: "detail", locale: "ja" };
const retained = { pageId: "retained", locale: "ja" };
const inactive = { pageId: "inactive", locale: "ja" };
function route(page, path, text = path) {
  return { ...page, path, sourceRevision: 1, html: "<h1>" + text + "</h1>", title: text };
}

const manyRoutes = () => Array.from({ length: 20 }, (_, index) => route({ pageId: "page" + index, locale: "ja" }, "/p/" + index));

test("a page larger than the published HTML limit stops publication with a reason", async () => {
  const { bucket } = fixture();
  const oversized = { ...route(retained, "/large"), html: "a".repeat(2_000_001) };
  const error = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "large", publicBaseUrl: "https://sites.example", routes: [oversized] })
    .then(() => assert.fail("the publication must stop"), (reason) => reason);
  assert.match(error.message, /managed publication HTML too large/u);
  assert.match(managedPagePublicationFailureReason(error), /200万字まで/u);
});

test("route artifacts are stored several at a time, and the manifest only after all of them", async () => {
  const { bucket, objects, writes } = fixture();
  let inFlight = 0, peak = 0;
  const put = bucket.put;
  bucket.put = async (key, value, options) => {
    peak = Math.max(peak, ++inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    try { return await put(key, value, options); } finally { inFlight--; }
  };
  const result = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "parallel", routes: manyRoutes() });
  assert.equal(peak, 6, "the Worker opens at most six connections at once");
  assert.equal(writes.at(-1), result.manifestKey);
  const manifest = JSON.parse(objects.get(result.manifestKey));
  assert.equal(manifest.routes.length, 20);
  for (const { artifactKey } of manifest.routes) assert.ok(objects.has(artifactKey), artifactKey);
});

test("a failed artifact write reports that route and writes no manifest", async () => {
  const { bucket, writes } = fixture();
  const put = bucket.put;
  bucket.put = async (key, value, options) => {
    if (value === "<h1>/p/3</h1>") throw new Error("storage unavailable");
    return put(key, value, options);
  };
  const failed = [];
  await assert.rejects(preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "failed", routes: manyRoutes(),
    onRouteWriteFailure: (path) => failed.push(path) }), /storage unavailable/u);
  assert.deepEqual(failed, ["/p/3"]);
  assert.equal(writes.some((key) => key.includes("/manifests/")), false);
});

test("legacy page publication manifest matches the pre-change output", async () => {
  const { bucket, objects } = fixture();
  const document = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));
  const result = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "first", routes: [{
    pageId: "home", locale: "ja", path: "/", sourceRevision: 1, html: renderPageToHtml(document), title: "Home", lastModified: "2026-01-01T00:00:00.000Z"
  }] });
  const manifest = JSON.parse(objects.get(result.manifestKey));
  manifest.createdAt = "2026-01-01T00:00:00.000Z";
  assert.equal(createHash("sha256").update(JSON.stringify(manifest)).digest("hex"), "2dcd6a566f1359d1327b3e5d05221d1cbd5744fe054905e4e30990bb48235598");
});

test("batch publication stores every URL and writes one final manifest", async () => {
  const { bucket, objects, reads, writes } = fixture();
  const initial = await preparePublishedSiteBatch({
    ...defaults, bucket, publicationId: "first",
    routes: [route(detail, "/items/old"), route(detail, "/items/deleted"), route(retained, "/keep"), route(inactive, "/hide")]
  });
  writes.length = 0;
  reads.length = 0;
  const nextRoutes = [route(detail, "/items/a", "First new item"), route(detail, "/items/b", "Second new item")];
  async function* renderRoutes() {
    yield* nextRoutes;
  }
  // 取込のページ反映だけが、前回の公開の route を残す。
  const published = await preparePublishedSiteBatch({
    ...defaults, bucket, publicationId: "second", expectedVersion: initial.manifestVersion,
    currentManifestKey: initial.manifestKey, retain: (previous) => previous.pageId === retained.pageId,
    publicBaseUrl: "https://sites.example/s/site_example", siteName: "Example", routes: renderRoutes()
  });

  assert.equal(published.expectedVersion, initial.manifestVersion);
  assert.deepEqual([...published.artifacts.keys()], ["/items/a", "/items/b"]);
  assert.equal(published.artifacts.get("/items/a").pageId, detail.pageId);
  assert.equal(published.artifacts.get("/items/a").locale, detail.locale);
  assert.equal(objects.get(published.artifacts.get("/items/a").artifactKey), nextRoutes[0].html);
  const manifest = parsePublishedSiteManifest(JSON.parse(objects.get(published.manifestKey)), siteId);
  assert.ok(manifest);
  assert.deepEqual(manifest.routes.map(({ path }) => path), ["/items/a", "/items/b", "/keep"]);
  assert.equal(manifest.routes[2].artifactKey, initial.artifacts.get("/keep").artifactKey);
  assert.deepEqual(reads.filter((key) => key.includes("/manifests/")), [initial.manifestKey]);
  assert.deepEqual(writes, [
    manifest.routes[0].artifactKey,
    manifest.routes[1].artifactKey,
    ...manifest.discoveryFiles.map(({ artifactKey }) => artifactKey),
    published.manifestKey
  ]);
  const sitemap = objects.get(manifest.discoveryFiles.find(({ path }) => path === "/sitemap.xml").artifactKey);
  assert.match(sitemap, /https:\/\/sites\.example\/s\/site_example\/items\/b/u);
  assert.doesNotMatch(sitemap, /\/(?:hide|items\/old|items\/deleted)</u);
  assert.equal(reads.some((key) => key.includes("/texts/")), false);
  assert.deepEqual(manifest.discoveryFiles.map(({ path }) => path), ["/sitemap.xml", "/robots.txt", "/llms.txt"]);
  assert.equal(parsePublishedSiteManifest({ ...manifest, routes: [...manifest.routes, manifest.routes[0]] }, siteId), null);
});

test("a duplicate path in a publication does not write a new manifest", async () => {
  const { bucket, writes } = fixture();
  const original = await preparePublishedSiteBatch({
    ...defaults, bucket, publicationId: "first", routes: [route(retained, "/keep")]
  });
  writes.length = 0;
  await assert.rejects(preparePublishedSiteBatch({
    ...defaults, bucket, publicationId: "duplicate", routes: [route(retained, "/same"), route(detail, "/same")]
  }), /duplicate published route path/u);
  await assert.rejects(preparePublishedSiteBatch({
    ...defaults, bucket, publicationId: "occupied", currentManifestKey: original.manifestKey,
    expectedVersion: original.manifestVersion, retain: () => true, routes: [route(detail, "/keep")]
  }), /published route is already owned by another page/u);
  assert.ok(writes.every((key) => !key.includes("/manifests/")));
});


test("lastmod tracks the content version independently of rebuilt HTML", async () => {
  const { bucket, objects } = fixture();
  const lastModified = "2024-01-23T04:05:06.000Z";
  const page = { ...route(retained, "/keep"), lastModified };
  const detailOne = { ...route(detail, "/items/one"), lastModified, cmsReleaseId: "release-1" };
  const detailTwo = { ...route(detail, "/items/two"), lastModified, cmsReleaseId: "release-1" };
  const original = await preparePublishedSiteBatch({
    ...defaults, bucket, publicationId: "original", routes: [page, detailOne, detailTwo]
  });
  const rebuilt = await preparePublishedSiteBatch({
    ...defaults, bucket, publicationId: "rebuild", expectedVersion: original.manifestVersion, currentManifestKey: original.manifestKey,
    publicBaseUrl: "https://sites.example",
    routes: [
      { ...page, html: "Rebuilt HTML", lastModified: undefined },
      { ...detailOne, html: "Updated article", lastModified: undefined, cmsReleaseId: "release-2" },
      { ...detailTwo, lastModified: undefined, cmsReleaseId: "release-2" }
    ]
  });
  const manifest = JSON.parse(objects.get(rebuilt.manifestKey));
  const routes = new Map(manifest.routes.map((route) => [route.path, route]));
  assert.equal(routes.get("/keep").lastModified, lastModified);
  assert.notEqual(routes.get("/items/one").lastModified, lastModified);
  assert.equal(routes.get("/items/two").lastModified, lastModified);
  assert.equal(routes.get("/items/one").cmsReleaseId, "release-2");
  assert.deepEqual(rebuilt.changedPaths, ["/items/one", "/keep"]);
});

test("discovery lists only routes the public Worker serves, leaving out paths a redirect answers", async () => {
  const { bucket, objects } = fixture();
  const page = (pageId) => ({ pageId, locale: "ja" });
  const published = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "first", publicBaseUrl: "https://sites.example/s/site_example",
    routes: [route(page("keep"), "/keep"), route(page("moved"), "/companies/maker"), route(page("mixed"), "/Mixed")],
    redirects: [{ locale: "ja", fromPath: "/companies/maker", toPath: "/creators/maker" }, { locale: "ja", fromPath: "/Mixed", toPath: "/mixed" }] });
  const manifest = parsePublishedSiteManifest(JSON.parse(objects.get(published.manifestKey)), siteId);
  const sitemap = objects.get(manifest.discoveryFiles.find(({ path }) => path === "/sitemap.xml").artifactKey);
  assert.match(sitemap, /\/keep</u);
  assert.doesNotMatch(sitemap, /\/companies\/maker</u, "a route answered by a redirect is not listed");
  assert.match(sitemap, /\/Mixed</u, "a redirect that only changes the case is answered by the route itself");
  assert.deepEqual(published.redirectedPaths, ["/companies/maker"]);
});

test("the manifest records the CMS releases a publication used and keeps them when a publication does not read CMS", async () => {
  const { bucket, objects } = fixture();
  const first = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "first", routes: [route(retained, "/keep")],
    cmsReleases: { ja: "release_ja", en: "release_en" } });
  const manifest = (prepared) => parsePublishedSiteManifest(JSON.parse(objects.get(prepared.manifestKey)), siteId);
  assert.deepEqual(manifest(first).cmsReleases, { ja: "release_ja", en: "release_en" });
  const carried = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "second", expectedVersion: first.manifestVersion,
    currentManifestKey: first.manifestKey, routes: [route(retained, "/keep", "Kept")] });
  assert.deepEqual(manifest(carried).cmsReleases, { ja: "release_ja", en: "release_en" }, "a publication without CMS keeps the previous releases");
  const parsed = manifest(carried);
  for (const cmsReleases of [[], { ja: "bad id" }, { "not a locale": "release_ja" }, { ja: 1 }]) {
    assert.equal(parsePublishedSiteManifest({ ...parsed, cmsReleases }, siteId), null, JSON.stringify(cmsReleases));
  }
  await assert.rejects(preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "third", expectedVersion: carried.manifestVersion,
    currentManifestKey: carried.manifestKey, routes: [], cmsReleases: { ja: "bad id" } }), /CMS releases/u);
});

test("the public reader ignores fields a later version adds and still checks the fields it knows", async () => {
  const { bucket, objects } = fixture();
  const published = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "first", publicBaseUrl: "https://sites.example/s/site_example",
    routes: [{ ...route(retained, "/keep"), embeds: [{ refId: "emb_" + "a".repeat(32), src: "https://embed.example/form" }] }],
    redirects: [{ locale: "ja", fromPath: "/old", toPath: "/keep" }] });
  const manifest = parsePublishedSiteManifest(JSON.parse(objects.get(published.manifestKey)), siteId);
  assert.ok(manifest);
  const later = { ...manifest, laterField: { any: "value" }, cmsReleases: { ja: "release_ja", en: "release_en" },
    routes: manifest.routes.map((entry) => ({ ...entry, laterRouteField: 1, embeds: entry.embeds.map((embed) => ({ ...embed, laterEmbedField: true })) })),
    redirects: manifest.redirects.map((redirect) => ({ ...redirect, laterRedirectField: "x" })),
    discoveryFiles: manifest.discoveryFiles.map((file) => ({ ...file, laterFileField: 2 })) };
  const read = parsePublishedSiteManifest(later, siteId);
  assert.ok(read, "a rolled-back public Worker still serves a manifest written by a later Studio");
  assert.deepEqual(read, { ...manifest, cmsReleases: { ja: "release_ja", en: "release_en" } }, "unknown fields are dropped");
  for (const cmsReleases of [[], { ja: "bad id" }, { "not a locale": "release_ja" }, { ja: 1 }]) {
    assert.equal(parsePublishedSiteManifest({ ...later, cmsReleases }, siteId), null, JSON.stringify(cmsReleases));
  }
  assert.equal(parsePublishedSiteManifest({ ...later, robotsPolicy: "sometimes" }, siteId), null, "known fields stay strict");
  assert.equal(parsePublishedSiteManifest({ ...later, routes: [{ ...later.routes[0], noindex: "yes" }] }, siteId), null);
  const { routes: _routes, ...withoutRoutes } = later;
  assert.equal(parsePublishedSiteManifest(withoutRoutes, siteId), null, "required fields stay required");
});

test("the public reader ignores policy fields a later version adds and still checks the policy fields it knows", async () => {
  const { bucket, objects } = fixture();
  const seo = { siteName: "Example", description: null, defaultOgImage: null, verificationTags: [{ name: "google-site-verification", content: "abc" }],
    organization: { name: "Example", url: "https://organization.example", logo: null, sameAs: [] }, robotsPolicy: "index", ga4MeasurementId: "G-ABCDEF1" };
  const publicPolicy = { frameOrigins: ["https://frame.example"], resourceOrigins: ["https://media.example"], scriptOrigins: [], connectOrigins: [], seo };
  const published = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "first", publicBaseUrl: "https://sites.example/s/site_example",
    publicPolicy, routes: [route(retained, "/keep")] });
  const manifest = parsePublishedSiteManifest(JSON.parse(objects.get(published.manifestKey)), siteId);
  assert.deepEqual(manifest.publicPolicy, publicPolicy);
  // 後の版が SEO と組織・確認タグ・最上位に項目を足した設定。
  const later = { ...manifest, publicPolicy: { ...publicPolicy, laterPolicyField: ["x"],
    seo: { ...seo, laterSeoField: "x", organization: { ...seo.organization, laterOrganizationField: 1 },
      verificationTags: seo.verificationTags.map((tag) => ({ ...tag, laterTagField: true })) } } };
  const read = parsePublishedSiteManifest(later, siteId);
  assert.ok(read, "a rolled-back public Worker still serves a manifest whose policy has a later field");
  assert.deepEqual(read.publicPolicy, publicPolicy, "unknown policy fields are dropped");
  assert.equal(parsePublishedSiteManifest({ ...later, publicPolicy: { ...later.publicPolicy, resourceOrigins: ["http://media.example"] } }, siteId), null,
    "known policy fields stay strict");
  assert.equal(parsePublishedSiteManifest({ ...later, publicPolicy: { ...later.publicPolicy, seo: { ...later.publicPolicy.seo, robotsPolicy: "sometimes" } } }, siteId), null);
  const { siteName: _siteName, ...seoWithoutName } = later.publicPolicy.seo;
  assert.equal(parsePublishedSiteManifest({ ...later, publicPolicy: { ...later.publicPolicy, seo: seoWithoutName } }, siteId), null,
    "required policy fields stay required");
});

test("the manifest records the version of the published redirect list, and only a well-formed version is read", async () => {
  const { bucket, objects } = fixture();
  const published = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "first", publicBaseUrl: "https://sites.example/s/site_example",
    routes: [route(retained, "/keep")], redirects: [{ locale: "ja", fromPath: "/old", toPath: "/keep" }], redirectVersion: "p.redirects-1" });
  const written = JSON.parse(objects.get(published.manifestKey));
  assert.equal(written.redirectVersion, "p.redirects-1");
  assert.deepEqual(written.redirects, [{ locale: "ja", fromPath: "/old", toPath: "/keep" }]);
  assert.equal(parsePublishedSiteManifest(written, siteId).redirectVersion, "p.redirects-1");
  for (const redirectVersion of ["", "x".repeat(201), "bad\u0000", 1]) {
    assert.equal(parsePublishedSiteManifest({ ...written, redirectVersion }, siteId), null, JSON.stringify(redirectVersion));
  }
  const { redirectVersion: _version, ...old } = written;
  assert.equal(parsePublishedSiteManifest(old, siteId).redirectVersion, undefined, "a manifest without the record still reads");
  const next = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "second", expectedVersion: published.manifestVersion,
    currentManifestKey: published.manifestKey, publicBaseUrl: "https://sites.example/s/site_example", routes: [route(retained, "/keep")] });
  assert.equal(Object.hasOwn(JSON.parse(objects.get(next.manifestKey)), "redirectVersion"), false, "a publication writes only the version it published");
});

test("the manifest lists the published pages, and an import publication carries the pages it does not replace, like its routes", async () => {
  const { bucket, objects } = fixture();
  const manifest = (prepared) => parsePublishedSiteManifest(JSON.parse(objects.get(prepared.manifestKey)), siteId, { pages: "strict" });
  const page = (key, revision, path, extra = {}) => ({ ...key, revision, path, ...extra });
  const template = { pageId: "template", locale: "ja" };
  // 項目0件の詳細テンプレートは route を持たないが、公開中のページとして一覧に入る。
  const first = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "first",
    routes: [route(retained, "/keep"), route(detail, "/items/a")],
    pages: [page(retained, 1, "/keep"), page(detail, 1, "/items", { cmsReleaseId: "release_1" }), page(template, 2, "/articles", { cmsReleaseId: "release_1" })] });
  assert.deepEqual(manifest(first).pages, [page(template, 2, "/articles", { cmsReleaseId: "release_1" }),
    page(detail, 1, "/items", { cmsReleaseId: "release_1" }), page(retained, 1, "/keep")]);
  const second = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "second", expectedVersion: first.manifestVersion,
    currentManifestKey: first.manifestKey, retain: (previous) => previous.pageId !== detail.pageId,
    routes: [{ ...route(detail, "/items/b"), sourceRevision: 3 }], pages: [page(detail, 3, "/items", { cmsReleaseId: "release_2" })] });
  assert.deepEqual(manifest(second).pages, [page(template, 2, "/articles", { cmsReleaseId: "release_1" }),
    page(detail, 3, "/items", { cmsReleaseId: "release_2" }), page(retained, 1, "/keep")], "a replaced page takes its new version");
  assert.deepEqual(manifest(second).routes.map(({ path }) => path), ["/items/b", "/keep"]);
  // 取込のほかの公開は、この公開の対象のページだけを一覧にする。
  const rebuilt = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "third", expectedVersion: second.manifestVersion,
    currentManifestKey: second.manifestKey, routes: [route(retained, "/keep")], pages: [page(retained, 1, "/keep")] });
  assert.deepEqual(manifest(rebuilt).pages, [page(retained, 1, "/keep")]);
  await assert.rejects(preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "bad", routes: [], pages: [page(retained, 0, "/keep")] }),
    /invalid managed publication page/u);

  // 旧形式の前回の manifest からは、呼び出し元が読んだ公開版のページを引き継ぐ。`pages` を渡さない公開は一覧を書かない。
  const legacy = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "legacy", routes: [route(retained, "/keep")] });
  assert.equal(Object.hasOwn(manifest(legacy), "pages"), false);
  const upgraded = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "upgraded", expectedVersion: legacy.manifestVersion,
    currentManifestKey: legacy.manifestKey, retain: (previous) => previous.pageId !== detail.pageId, routes: [route(detail, "/items/a")],
    pages: [page(detail, 1, "/items")], previousPages: [page(retained, 1, "/keep"), page(template, 2, "/articles")] });
  assert.deepEqual(manifest(upgraded).pages, [page(template, 2, "/articles"), page(detail, 1, "/items"), page(retained, 1, "/keep")]);
});

test("the public reader never reads the page list, while Studio checks its shape strictly", async () => {
  const { bucket, objects } = fixture();
  const published = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "first", routes: [route(retained, "/keep")],
    pages: [{ ...retained, revision: 1, path: "/keep" }] });
  const written = JSON.parse(objects.get(published.manifestKey));
  const studio = (value) => parsePublishedSiteManifest(value, siteId, { pages: "strict" });
  const { pages: _pages, ...withoutPages } = written;
  assert.equal(studio(withoutPages).pages, undefined, "an old manifest without the list still reads");
  assert.equal(studio({ ...written, pages: [{ ...written.pages[0], title: "短い名前" }] }).pages[0].title, "短い名前");
  assert.deepEqual(studio({ ...written, pages: [{ ...written.pages[0], laterPageField: true }] }).pages, written.pages,
    "a field a later Studio adds to a page is dropped");
  for (const pages of [{}, [{ ...written.pages[0], revision: 0 }], [{ ...written.pages[0], path: "keep" }], [{ ...written.pages[0], title: "x".repeat(301) }],
    [{ ...written.pages[0], title: "bad\nname" }], [{ ...written.pages[0], cmsReleaseId: "bad id" }],
    [written.pages[0], written.pages[0]], [{ ...written.pages[0], revision: 0, laterPageField: true }]]) {
    assert.equal(studio({ ...written, pages }), null, JSON.stringify(pages));
    // 公開 Worker は一覧を使わないので、崩れていても manifest を読んで配信を続ける。
    const served = parsePublishedSiteManifest({ ...written, pages }, siteId);
    assert.ok(served, JSON.stringify(pages));
    assert.equal(Object.hasOwn(served, "pages"), false);
    assert.deepEqual(served.routes, written.routes);
  }
  // Studio が前回の manifest を読む公開は、一覧が崩れていれば旧形式として扱わずに止まる。
  const broken = JSON.stringify({ ...written, pages: [{ ...written.pages[0], revision: 0 }] });
  const brokenKey = `managed-sites/${siteId}/manifests/${"b".repeat(64)}.json`;
  objects.set(brokenKey, broken);
  await assert.rejects(preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "second", expectedVersion: "v", currentManifestKey: brokenKey,
    routes: [route(retained, "/keep")], pages: [{ ...retained, revision: 1, path: "/keep" }] }), /current publication manifest invalid/u);
});

test("a route whose inputs did not change keeps its artifact and record without writing HTML, and only Studio reads the record", async () => {
  const { bucket, objects, writes } = fixture();
  const inputs = { digest: "a".repeat(64), names: ["page:retained:ja", "renderer"] };
  const first = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "first", publicBaseUrl: "https://sites.example",
    routes: [{ ...route(retained, "/keep"), inputs, lastModified: "2024-01-23T04:05:06.000Z" }] });
  const studio = (prepared) => parsePublishedSiteManifest(JSON.parse(objects.get(prepared.manifestKey)), siteId, { pages: "strict", inputs: true });
  const previous = studio(first).routes[0];
  assert.deepEqual(previous.inputs, inputs);
  assert.equal(Object.hasOwn(parsePublishedSiteManifest(JSON.parse(objects.get(first.manifestKey)), siteId).routes[0], "inputs"), false,
    "the public reader drops the record");
  writes.length = 0;
  const second = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "second", expectedVersion: first.manifestVersion,
    currentManifestKey: first.manifestKey, publicBaseUrl: "https://sites.example",
    routes: [{ pageId: retained.pageId, locale: retained.locale, path: "/keep", sourceRevision: 1, reused: previous }] });
  const reused = studio(second).routes[0];
  assert.equal(reused.artifactKey, previous.artifactKey);
  assert.deepEqual(reused, previous, "the route keeps its artifact, metadata and record");
  assert.equal(writes.some((key) => key.endsWith(".html")), false, "no HTML is written for a reused route");
  assert.deepEqual(second.changedPaths, []);
  await assert.rejects(preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "third", expectedVersion: second.manifestVersion,
    currentManifestKey: second.manifestKey, routes: [{ ...detail, path: "/keep", sourceRevision: 1, reused: previous }] }),
  /invalid managed publication input/u, "a route reuses only its own page's artifact");
  const written = JSON.parse(objects.get(first.manifestKey));
  for (const broken of [{ digest: "x", names: [] }, { digest: "a".repeat(64), names: [1] }, { digest: "a".repeat(64) }]) {
    const read = parsePublishedSiteManifest({ ...written, routes: [{ ...written.routes[0], inputs: broken }] }, siteId, { pages: "strict", inputs: true });
    assert.ok(read, JSON.stringify(broken));
    assert.equal(Object.hasOwn(read.routes[0], "inputs"), false, "a broken record reads as none, so the route is rendered again");
  }
});
