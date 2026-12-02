import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL("../studio/managed-publication.ts", import.meta.url))],
  bundle: true, format: "esm", platform: "node", target: "node22", write: false
});
const { parsePublishedSiteManifest, preparePublishedManifest, preparePublishedSiteBatch } =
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
const defaults = { siteId, expectedVersion: "initial", currentManifestKey: null, replacePages: [] };
const detail = { pageId: "detail", locale: "ja" };
const retained = { pageId: "retained", locale: "ja" };
const inactive = { pageId: "inactive", locale: "ja" };
function route(page, path, text = path) {
  return { ...page, path, sourceRevision: 1, html: "<h1>" + text + "</h1>", title: text };
}

test("batch publication stores each URL before reading the next and writes one final manifest", async () => {
  const { bucket, objects, reads, writes } = fixture();
  const initial = await preparePublishedSiteBatch({
    ...defaults, bucket, publicationId: "first",
    routes: [route(detail, "/items/old"), route(detail, "/items/deleted"), route(retained, "/keep"), route(inactive, "/hide")]
  });
  writes.length = 0;
  reads.length = 0;
  const replacePages = [];
  const nextRoutes = [route(detail, "/items/a", "First new item"), route(detail, "/items/b", "Second new item")];
  async function* renderRoutes() {
    for (const [index, input] of nextRoutes.entries()) {
      assert.equal(writes.length, index, "previous HTML was written");
      yield input;
    }
    replacePages.push(detail);
  }
  const published = await preparePublishedSiteBatch({
    ...defaults, bucket, publicationId: "second", expectedVersion: initial.manifestVersion,
    currentManifestKey: initial.manifestKey, replacePages, activePages: [detail, retained],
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
    expectedVersion: original.manifestVersion, routes: [route(detail, "/keep")]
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
    replaceAll: true, publicBaseUrl: "https://sites.example",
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
    currentManifestKey: first.manifestKey, replacePages: [retained], routes: [route(retained, "/keep", "Kept")] });
  assert.deepEqual(manifest(carried).cmsReleases, { ja: "release_ja", en: "release_en" }, "a publication without CMS keeps the previous releases");
  const parsed = manifest(carried);
  for (const cmsReleases of [[], { ja: "bad id" }, { "not a locale": "release_ja" }, { ja: 1 }]) {
    assert.equal(parsePublishedSiteManifest({ ...parsed, cmsReleases }, siteId), null, JSON.stringify(cmsReleases));
  }
  await assert.rejects(preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "third", expectedVersion: carried.manifestVersion,
    currentManifestKey: carried.manifestKey, replacePages: [], routes: [], cmsReleases: { ja: "bad id" } }), /CMS releases/u);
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
  const publicPolicy = { frameOrigins: ["https://frame.example"], resourceOrigins: ["https://media.example"], seo };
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

test("rewriting a manifest for new redirects keeps every known field, including ones a later Studio writes", async () => {
  const { bucket, objects } = fixture();
  const published = await preparePublishedSiteBatch({ ...defaults, bucket, publicationId: "first", siteName: "Example",
    publicBaseUrl: "https://sites.example/s/site_example", routes: [route(retained, "/keep")] });
  // 後の版の Studio が書いた manifest（言語ごとの CMS release と、この版が知らない項目を持つ）。
  const written = { ...JSON.parse(objects.get(published.manifestKey)), cmsReleases: { ja: "release_ja" }, laterField: 1 };
  objects.set(published.manifestKey, JSON.stringify(written));
  const rewritten = await preparePublishedManifest({ bucket, siteId, publicationId: "second", expectedVersion: published.manifestVersion,
    currentManifestKey: published.manifestKey, publicBaseUrl: "https://sites.example/s/site_example",
    redirects: [{ locale: "ja", fromPath: "/old", toPath: "/keep" }] });
  const manifest = JSON.parse(objects.get(rewritten.manifestKey));
  assert.deepEqual(manifest.cmsReleases, { ja: "release_ja" }, "the per-language CMS releases survive a redirect change");
  assert.equal(manifest.siteName, "Example");
  assert.deepEqual(manifest.redirects, [{ locale: "ja", fromPath: "/old", toPath: "/keep" }]);
  assert.equal(manifest.publicationId, "second");
  assert.equal(Object.hasOwn(manifest, "laterField"), false, "a field this version does not know is not carried");
});
