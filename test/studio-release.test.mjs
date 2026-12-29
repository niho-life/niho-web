import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { build } from "esbuild";
import { pendingMigrations, readReleaseSettings, registeredManagedSite, releaseTaskEnv, smokeStudio, workerReleaseVersion, writeConfig } from "../studio/release.mjs";

const env = {
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  STUDIO_DATABASE_ID: "dddddddd-eeee-4444-8888-ffffffffffff",
  STUDIO_ORIGIN: "https://studio.example.test",
  PUBLIC_SITES_ORIGIN: "https://public.example.test",
  PUBLIC_SITES_PREVIEW_ORIGIN: "https://preview.example.test",
  LIVE_PREVIEW_ORIGIN: "https://draft.example.test",
  STUDIO_ACCESS_ISSUER: "https://access.example.test",
  STUDIO_ACCESS_AUDIENCE: "b".repeat(64),
  STUDIO_SMOKE_PROJECT_ID: "project-fixture",
  STUDIO_SMOKE_SITE_ID: "site-fixture",
  STUDIO_SMOKE_PUBLIC_PATH: "/s/example/",
  STUDIO_SMOKE_ACCESS_CLIENT_ID: `${"c".repeat(32)}.access`,
  STUDIO_SMOKE_ACCESS_CLIENT_SECRET: "e".repeat(64),
  STUDIO_TURNSTILE_SITE_KEY: "0x4AAAAAAA-fixture_key"
};
const capabilities = (siteId, ids = ["pages.read"]) => Response.json({ apiVersion: "v1", siteId, operations: ids.map((id) => ({ id })) });

test("release preflight rejects missing settings and unsuitable Access credentials without printing values", () => {
  assert.throws(() => readReleaseSettings({}), /CLOUDFLARE_ACCOUNT_ID/u);
  const privateValue = "unsafe-private-value";
  assert.throws(() => readReleaseSettings({ ...env, STUDIO_DATABASE_ID: privateValue }), (error) => {
    assert.match(error.message, /STUDIO_DATABASE_ID/u);
    assert.ok(!error.message.includes(privateValue));
    return true;
  });
  assert.throws(() => readReleaseSettings({ ...env, PUBLIC_SITES_ORIGIN: env.STUDIO_ORIGIN }), /PUBLIC_SITES_ORIGIN/u);
  assert.throws(() => readReleaseSettings({ ...env, PUBLIC_SITES_PREVIEW_ORIGIN: env.PUBLIC_SITES_ORIGIN }), /PUBLIC_SITES_PREVIEW_ORIGIN/u);
  assert.throws(() => readReleaseSettings({ ...env, LIVE_PREVIEW_ORIGIN: undefined }), /LIVE_PREVIEW_ORIGIN/u);
  assert.throws(() => readReleaseSettings({ ...env, LIVE_PREVIEW_ORIGIN: env.PUBLIC_SITES_ORIGIN }), /LIVE_PREVIEW_ORIGIN/u);
  assert.throws(() => readReleaseSettings({ ...env, LIVE_PREVIEW_ORIGIN: env.PUBLIC_SITES_PREVIEW_ORIGIN }), /LIVE_PREVIEW_ORIGIN/u);
  assert.throws(() => readReleaseSettings({ ...env, STUDIO_SMOKE_PUBLIC_ORIGIN: "https://other.example.test" }), /STUDIO_SMOKE_PUBLIC_ORIGIN/u);
  assert.throws(() => readReleaseSettings({ ...env, STUDIO_SMOKE_CANONICAL_ORIGIN: "https://other.example.test" }), /STUDIO_SMOKE_CANONICAL_ORIGIN/u);
  assert.throws(() => readReleaseSettings({ ...env, STUDIO_SMOKE_PUBLIC_PATH: "/s/example/../../unexpected" }), /STUDIO_SMOKE_PUBLIC_PATH/u);
  assert.throws(() => readReleaseSettings({ ...env, STUDIO_WORKER_CPU_LIMIT_MS: "29999" }), /STUDIO_WORKER_CPU_LIMIT_MS/u);
  assert.throws(() => readReleaseSettings({ ...env, STUDIO_WORKER_CPU_LIMIT_MS: "300001" }), /STUDIO_WORKER_CPU_LIMIT_MS/u);
  assert.throws(() => readReleaseSettings({ ...env, STUDIO_WORKER_CPU_LIMIT_MS: "max" }), /STUDIO_WORKER_CPU_LIMIT_MS/u);
  assert.throws(() => readReleaseSettings({ ...env, STUDIO_SMOKE_ACCESS_CLIENT_ID: "fixture-user@example.test" }), /STUDIO_SMOKE_ACCESS_CLIENT_ID/u);
  assert.throws(() => readReleaseSettings({ ...env, STUDIO_SMOKE_ACCESS_CLIENT_SECRET: undefined }), /STUDIO_SMOKE_ACCESS_CLIENT_SECRET/u);
  const secret = `${"s".repeat(40)} private`;
  assert.throws(() => readReleaseSettings({ ...env, STUDIO_SMOKE_ACCESS_CLIENT_SECRET: secret }), (error) => {
    assert.match(error.message, /STUDIO_SMOKE_ACCESS_CLIENT_SECRET/u);
    assert.ok(!error.message.includes(secret));
    return true;
  });
  for (const invalid of ["", "cloudflare ", "fixture-invalid-image-resizing"]) {
    assert.throws(() => readReleaseSettings({ ...env, PUBLIC_IMAGE_RESIZING: invalid }), {
      message: "PUBLIC_IMAGE_RESIZING が未設定か、形式が正しくありません。",
    });
  }
  const settings = readReleaseSettings(env);
  assert.equal(settings.site, env.STUDIO_SMOKE_SITE_ID);
  assert.equal(settings.clientId, env.STUDIO_SMOKE_ACCESS_CLIENT_ID);
  assert.equal(settings.smokePublicOrigin, env.PUBLIC_SITES_ORIGIN);
  assert.equal(settings.smokeCanonicalOrigin, env.PUBLIC_SITES_ORIGIN);
  assert.equal(settings.cpuLimitMs, null, "targets keep the account CPU default unless an explicit plan-verified limit is supplied");
  assert.equal(readReleaseSettings({ ...env, STUDIO_WORKER_CPU_LIMIT_MS: "300000" }).cpuLimitMs, 300000);
  assert.equal(readReleaseSettings({ ...env, STUDIO_SMOKE_PUBLIC_ORIGIN: env.PUBLIC_SITES_PREVIEW_ORIGIN }).smokePublicOrigin, env.PUBLIC_SITES_PREVIEW_ORIGIN);
  assert.equal(readReleaseSettings({ ...env, STUDIO_SMOKE_CANONICAL_ORIGIN: env.PUBLIC_SITES_PREVIEW_ORIGIN }).smokeCanonicalOrigin, env.PUBLIC_SITES_PREVIEW_ORIGIN);
  assert.equal(readReleaseSettings({ ...env, LIVE_PREVIEW_ORIGIN: "https://draft.example.test" }).livePreviewOrigin, "https://draft.example.test");
});

test("release requires the Turnstile site key and passes it only to the Studio build", () => {
  // 鍵が無い・形が違うと、配備の前に止まる（値は出さない）。
  assert.throws(() => readReleaseSettings({ ...env, STUDIO_TURNSTILE_SITE_KEY: undefined }), /STUDIO_TURNSTILE_SITE_KEY/u);
  const invalid = "has space";
  assert.throws(() => readReleaseSettings({ ...env, STUDIO_TURNSTILE_SITE_KEY: invalid }), (error) => {
    assert.match(error.message, /STUDIO_TURNSTILE_SITE_KEY/u);
    assert.ok(!error.message.includes(invalid));
    return true;
  });
  const settings = readReleaseSettings(env);
  assert.equal(settings.turnstileSiteKey, env.STUDIO_TURNSTILE_SITE_KEY);
  const source = { ...env, CLOUDFLARE_API_TOKEN: "token", LIVE_PREVIEW_SECRET: "f".repeat(64), PATH: "/usr/bin" };
  // 以前は STUDIO_* をまとめて消していたので、build に site key が渡らず、フォームを含むページを公開できなかった。
  assert.equal(releaseTaskEnv("studio:build", settings, source).STUDIO_TURNSTILE_SITE_KEY, env.STUDIO_TURNSTILE_SITE_KEY);
  for (const task of ["test", "studio:typecheck", "studio:build"]) {
    const taskEnv = releaseTaskEnv(task, settings, source);
    assert.equal(taskEnv.PATH, "/usr/bin");
    for (const key of ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "STUDIO_DATABASE_ID", "STUDIO_SMOKE_ACCESS_CLIENT_SECRET", "PUBLIC_SITES_ORIGIN",
      "LIVE_PREVIEW_ORIGIN", "LIVE_PREVIEW_SECRET"]) {
      assert.equal(Object.hasOwn(taskEnv, key), false, `${task} must not receive ${key}`);
    }
    if (task !== "studio:build") assert.equal(Object.hasOwn(taskEnv, "STUDIO_TURNSTILE_SITE_KEY"), false, `${task} does not need the site key`);
  }
});

test("release version tag records the exact clean Git revision", () => {
  const sha = "a".repeat(40);
  assert.deepEqual(workerReleaseVersion(sha), { tag: `niho-web-${sha}`, message: `niho-web ${sha}` });
  for (const invalid of ["", "a".repeat(39), "a".repeat(40) + "b", "A".repeat(40)]) {
    assert.throws(() => workerReleaseVersion(invalid), /Git SHA/u);
  }
});

test("release parses Wrangler list and blocks pending migrations outside the additive allowlist", () => {
  const list = (rows) => ["Resource location: remote", "Migrations to be applied:", "│ Name │", ...rows.map((name) => `│ ${name} │`)].join("\n");
  assert.deepEqual(pendingMigrations("✅ No migrations to apply!\n"), []);
  const additive = ["0015_cms_delivery.sql", "0016_static_page_publication.sql",
    "0017_managed_public_embeds.sql", "0018_managed_public_domains.sql", "0019_managed_site_redirects.sql", "0020_managed_published_paths.sql",
    "0021_managed_page_sources.sql", "0022_managed_site_redirect_versions.sql",
    "0023_managed_site_primary_host.sql", "0024_managed_one_step_publish.sql", "0025_managed_site_imports.sql",
    "0026_managed_site_styles.sql"];
  assert.deepEqual(pendingMigrations(list(additive)), additive);
  // 素材の名前・既定の代替テキストの列（#708 の 9）も、列の追加だけなので配備前に適用できる。
  assert.deepEqual(pendingMigrations(list(["0032_managed_site_asset_metadata.sql"])), ["0032_managed_site_asset_metadata.sql"]);
  // 書体のサブセットの表（#747）は表の追加だけ。公開 Worker の release が必須にするので、Studio release が先に適用できる。
  const subsets = ["0031_managed_font_subsets.sql", "0032_managed_site_asset_metadata.sql"];
  assert.deepEqual(pendingMigrations(list(subsets)), subsets);
  const archive = ["0034_project_archive.sql"];
  assert.deepEqual(pendingMigrations(list(archive)), archive);
  // CMS の自動翻訳の予約の表（#909）は表の追加だけなので、配備前に適用できる。
  const translationJobs = ["0035_cms_translation_jobs.sql"];
  assert.deepEqual(pendingMigrations(list(translationJobs)), translationJobs);
  // Project / Site 名の同時更新用の既定値付き列追加（#949）は旧 Worker と互換。
  const identityVersion = ["0036_project_site_identity_version.sql"];
  assert.deepEqual(pendingMigrations(list(identityVersion)), identityVersion);
  assert.throws(() => pendingMigrations(list(["0015_cms_delivery.sql", "0016_drop_old_table.sql"])), /一致しません/u);
  assert.throws(() => pendingMigrations("unknown Wrangler output"), /読み取れません/u);
});

// D1 はファイル名で適用済みを判定する。配備先に適用した名前を変えると、同じ SQL を再実行して配備が止まる。
test("applied D1 migration file names stay fixed", () => {
  for (const name of ["0016_static_page_publication.sql", "0017_managed_public_embeds.sql", "0018_managed_public_domains.sql",
    "0019_managed_site_redirects.sql", "0020_managed_published_paths.sql", "0021_managed_page_sources.sql",
    "0022_managed_site_redirect_versions.sql", "0023_managed_site_primary_host.sql", "0024_managed_one_step_publish.sql",
    "0025_managed_site_imports.sql", "0026_managed_site_styles.sql", "0033_managed_live_preview.sql"]) {
    assert.ok(existsSync(new URL(`../studio/migrations/${name}`, import.meta.url)), name);
  }
});

test("primary-host migration avoids dynamic SQLite GLOB patterns", () => {
  const migration = readFileSync(new URL("../studio/migrations/0023_managed_site_primary_host.sql", import.meta.url), "utf8");
  assert.match(migration, /substr\(manifest_key,\s*1,\s*length\('managed-sites\/' \|\| site_id \|\| '\/manifests\/'\)\)/u);
  assert.match(migration, /substr\(manifest_key,\s*-5\)\s*=\s*'\.json'/u);
  assert.doesNotMatch(migration, /manifest_key\s+GLOB/iu);
});

test("release parses the manifest pointer as well as registered page revisions", () => {
  const row = (slug, count = 2, manifest = 1) => ({ slug, published_page_count: count, has_publication_manifest: manifest });
  assert.deepEqual(registeredManagedSite(JSON.stringify([{ success: true, results: [row("example-site")] }])),
    { slug: "example-site", publishedPageCount: 2, hasPublicationManifest: true });
  assert.deepEqual(registeredManagedSite(JSON.stringify([{ success: true, results: [row("example-site", 0)] }])),
    { slug: "example-site", publishedPageCount: 0, hasPublicationManifest: true });
  assert.deepEqual(registeredManagedSite(JSON.stringify([{ success: true, results: [row("example-site", 45, 0)] }])),
    { slug: "example-site", publishedPageCount: 45, hasPublicationManifest: false });
  assert.throws(() => registeredManagedSite(JSON.stringify([{ success: true, results: [] }])), /一意に確認/u);
  assert.throws(() => registeredManagedSite(JSON.stringify([{ success: true, results: [row("one"), row("two")] }])), /一意に確認/u);
  assert.throws(() => registeredManagedSite(JSON.stringify([{ success: true, results: [{ slug: "example-site" }] }])), /一意に確認/u);
  assert.throws(() => registeredManagedSite(JSON.stringify([{ success: false, results: [row("example-site")] }])), /一意に確認/u);
  assert.throws(() => registeredManagedSite(JSON.stringify([{ success: true, results: [row("bad--slug")] }])), /一意に確認/u);
  assert.throws(() => registeredManagedSite("unknown Wrangler output"), /読み取れません/u);
});

test("release builds a private Wrangler config from external settings", () => {
  const directory = mkdtempSync(join(tmpdir(), "niho-studio-release-test-"));
  try {
    const canonicalRoot = "https://docs.example.test/guides";
    const settings = readReleaseSettings({ ...env, PUBLIC_IMAGE_RESIZING: "cloudflare", PUBLIC_SLASHLESS_ROOT_URL: canonicalRoot,
      STUDIO_PROJECT_CREATORS: "operator@example.test" });
    const configPath = writeConfig(directory, settings);
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    assert.equal(config.name, "niho-web-studio");
    assert.equal(config.account_id, undefined);
    assert.equal(config.d1_databases[0].database_id, env.STUDIO_DATABASE_ID);
    assert.equal(config.vars.ACCESS_ISSUER, env.STUDIO_ACCESS_ISSUER);
    assert.equal(config.vars.ACCESS_AUDIENCE, env.STUDIO_ACCESS_AUDIENCE);
    assert.equal(config.vars.STUDIO_ORIGIN, env.STUDIO_ORIGIN);
    assert.equal(config.vars.STUDIO_PROJECT_CREATORS, "operator@example.test");
    assert.equal(config.vars.PUBLIC_SITES_ORIGIN, env.PUBLIC_SITES_ORIGIN);
    assert.equal(config.vars.PUBLIC_SITES_PREVIEW_ORIGIN, env.PUBLIC_SITES_PREVIEW_ORIGIN);
    assert.deepEqual(config.send_email, [{ name: "EMAIL", allowed_sender_addresses: ["no-reply@studio-mail.niho.life"] }]);
    assert.equal(config.limits, undefined);
    assert.deepEqual(config.observability, {
      redact_query_string: true,
      logs: { enabled: true, head_sampling_rate: 1, invocation_logs: true, persist: true }
    });
    assert.equal(config.keep_vars, undefined);
    assert.equal(config.vars.PUBLIC_IMAGE_RESIZING, "cloudflare");
    assert.equal(config.vars.PUBLIC_SLASHLESS_ROOT_URL, canonicalRoot);
    for (const url of [canonicalRoot + "/", canonicalRoot + "?q=1", env.PUBLIC_SITES_ORIGIN + "/guides"]) {
      assert.throws(() => readReleaseSettings({ ...env, PUBLIC_SLASHLESS_ROOT_URL: url }), /PUBLIC_SLASHLESS_ROOT_URL/u);
    }
    assert.deepEqual(config.secrets.required, ["ANTHROPIC_API_KEY", "KAMAKURA_STUDIO_BRIDGE_SECRET", "LIVE_PREVIEW_SECRET"]);
    assert.deepEqual(config.routes.map(({ pattern }) => pattern), ["studio.example.test", "draft.example.test"]);
    assert.equal(config.vars.LIVE_PREVIEW_ORIGIN, env.LIVE_PREVIEW_ORIGIN);
    assert.equal(config.main, resolve(new URL("../studio/", import.meta.url).pathname, "dist/worker.js"));
    assert.ok(existsSync(join(directory, "migrations", "0015_cms_delivery.sql")));
    assert.ok(existsSync(join(directory, "migrations", "0016_static_page_publication.sql")));
    for (const name of ["0021_managed_page_sources.sql", "0017_managed_public_embeds.sql", "0018_managed_public_domains.sql",
      "0019_managed_site_redirects.sql", "0020_managed_published_paths.sql", "0022_managed_site_redirect_versions.sql",
      "0023_managed_site_primary_host.sql", "0024_managed_one_step_publish.sql", "0025_managed_site_imports.sql",
      "0026_managed_site_styles.sql"]) {
      assert.ok(existsSync(join(directory, "migrations", name)));
    }
    assert.equal(statSync(configPath).mode & 0o777, 0o600);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("release uses the explicitly verified paid-plan CPU limit without changing the local Worker limit", () => {
  const directory = mkdtempSync(join(tmpdir(), "niho-studio-release-cpu-test-"));
  try {
    const settings = readReleaseSettings({ ...env, STUDIO_WORKER_CPU_LIMIT_MS: "300000" });
    const configPath = writeConfig(directory, settings);
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    assert.deepEqual(config.limits, { cpu_ms: 300000 });
    const local = JSON.parse(readFileSync(new URL("../studio/wrangler.json", import.meta.url), "utf8"));
    assert.equal(local.limits, undefined);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

function smokeFixture(publishedPageCount, publicResponse, overrides = {}, hasPublicationManifest = true) {
  const settings = readReleaseSettings({ ...env, ...overrides });
  const assets = {
    entry: "/assets/app-aaaaaa111111.js", chunkPath: "/assets/chunks/project-dashboard-AAA11111.js",
    script: Buffer.from("fixture entry"), chunk: Buffer.from("fixture chunk")
  };
  const readRegisteredSite = async (project, site) => {
    assert.equal(project, settings.project);
    assert.equal(site, settings.site);
    return { slug: "example", publishedPageCount, hasPublicationManifest };
  };
  const requests = [];
  const ok = (body, type) => new Response(body, { headers: { "Content-Type": type } });
  async function request(rawUrl, options) {
    const url = new URL(rawUrl);
    requests.push(url.pathname);
    assert.equal(options.redirect, "error");
    if (url.origin === settings.smokePublicOrigin) {
      assert.equal(options.headers["CF-Access-Client-Id"], undefined);
      assert.equal(options.headers["CF-Access-Client-Secret"], undefined);
      assert.equal(url.pathname, settings.publicPath);
      return publicResponse(rawUrl);
    }
    assert.equal(url.origin, settings.studioOrigin);
    assert.equal(options.headers["CF-Access-Client-Id"], env.STUDIO_SMOKE_ACCESS_CLIENT_ID);
    assert.equal(options.headers["CF-Access-Client-Secret"], env.STUDIO_SMOKE_ACCESS_CLIENT_SECRET);
    if (url.pathname === `/api/edit/v1/sites/${settings.site}/capabilities`) return capabilities(settings.site);
    if (url.pathname === assets.entry) return ok(assets.script, "application/javascript");
    if (url.pathname === assets.chunkPath) return ok(assets.chunk, "text/javascript; charset=utf-8");
    assert.fail("Unexpected smoke request");
  }
  return { settings, assets, readRegisteredSite, requests, ok, request };
}

test("release config always requires the distinct live-preview host and secret together", () => {
  const directory = mkdtempSync(join(tmpdir(), "niho-studio-live-preview-release-test-"));
  try {
    const settings = readReleaseSettings(env);
    const configPath = writeConfig(directory, settings);
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    assert.equal(config.vars.LIVE_PREVIEW_ORIGIN, "https://draft.example.test");
    assert.deepEqual(config.routes.map(({ pattern }) => pattern), ["studio.example.test", "draft.example.test"]);
    assert.deepEqual(config.secrets.required, ["ANTHROPIC_API_KEY", "KAMAKURA_STUDIO_BRIDGE_SECRET", "LIVE_PREVIEW_SECRET"]);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("release smoke sends the service token only to Studio and checks build assets and the public page", async () => {
  const { settings, assets, readRegisteredSite, requests, ok, request } = smokeFixture(1,
    (rawUrl) => new Response(`<meta property="og:url" content="${rawUrl}">`, { headers: { "Content-Type": "text/html" } }));
  await smokeStudio(settings, assets, request, readRegisteredSite);
  assert.deepEqual(requests, [`/api/edit/v1/sites/${settings.site}/capabilities`, assets.entry, assets.chunkPath, settings.publicPath]);
  await assert.rejects(() => smokeStudio(settings, assets, (url, options) => url.endsWith(assets.chunkPath)
    ? ok("old chunk", "application/javascript") : request(url, options), readRegisteredSite), /遅延読込 chunk/u);
  await assert.rejects(() => smokeStudio(settings, assets, (url, options) => url.endsWith(settings.publicPath)
    ? ok("<html>unexpected page</html>", "text/html") : request(url, options), readRegisteredSite), /og:url/u);
  await assert.rejects(() => smokeStudio(settings, assets, (url, options) => url.endsWith("/capabilities")
    ? capabilities(settings.site, ["site.settings.read"]) : request(url, options), readRegisteredSite), /pages\.read/u);
  await assert.rejects(() => smokeStudio(settings, assets, (url, options) => url.endsWith("/capabilities")
    ? capabilities("other-site") : request(url, options), readRegisteredSite), /pages\.read/u);
  await assert.rejects(() => smokeStudio(settings, assets, (url, options) => url.endsWith("/capabilities")
    ? Response.json({ error: "forbidden" }, { status: 403 }) : request(url, options), readRegisteredSite), /HTTP 403/u);
  await assert.rejects(() => smokeStudio(settings, assets, () => { throw new TypeError("redirect"); }, readRegisteredSite), /service token/u);
  await assert.rejects(() => smokeStudio(settings, assets, request, async () => ({ slug: "other-site", publishedPageCount: 1 })), /登録済み slug/u);
});

test("release smoke can read the preview origin and still validate the canonical production URL", async () => {
  const { settings, assets, readRegisteredSite, requests, request } = smokeFixture(1,
    () => new Response(`<meta property="og:url" content="${env.PUBLIC_SITES_ORIGIN}${env.STUDIO_SMOKE_PUBLIC_PATH}">`, {
      headers: { "Content-Type": "text/html" }
    }), { STUDIO_SMOKE_PUBLIC_ORIGIN: env.PUBLIC_SITES_PREVIEW_ORIGIN });
  await smokeStudio(settings, assets, request, readRegisteredSite);
  assert.deepEqual(requests, [`/api/edit/v1/sites/${settings.site}/capabilities`, assets.entry, assets.chunkPath, settings.publicPath]);
});

test("release smoke can validate a preview canonical URL independently from the public origin", async () => {
  const { settings, assets, readRegisteredSite, request } = smokeFixture(1,
    () => new Response(`<meta property="og:url" content="${env.PUBLIC_SITES_PREVIEW_ORIGIN}${env.STUDIO_SMOKE_PUBLIC_PATH}">`, {
      headers: { "Content-Type": "text/html" }
    }), {
      STUDIO_SMOKE_PUBLIC_ORIGIN: env.PUBLIC_SITES_PREVIEW_ORIGIN,
      STUDIO_SMOKE_CANONICAL_ORIGIN: env.PUBLIC_SITES_PREVIEW_ORIGIN
    });
  await smokeStudio(settings, assets, request, readRegisteredSite);
  await assert.rejects(() => smokeStudio({ ...settings, smokeCanonicalOrigin: env.PUBLIC_SITES_ORIGIN }, assets, request, readRegisteredSite), /og:url/u);
});

test("release smoke accepts an unpublished managed site only when its public path returns a safe 404", async () => {
  const safeNotFound = () => new Response("<!doctype html><title>Not found</title>", { status: 404, headers: {
    "Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
  } });
  const { settings, assets, readRegisteredSite, requests, ok, request } = smokeFixture(0, safeNotFound);
  await smokeStudio(settings, assets, request, readRegisteredSite);
  assert.deepEqual(requests, [`/api/edit/v1/sites/${settings.site}/capabilities`, assets.entry, assets.chunkPath, settings.publicPath]);
  await assert.rejects(() => smokeStudio(settings, assets, (url, options) => url.endsWith(settings.publicPath)
    ? new Response(null, { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } }) : request(url, options), readRegisteredSite), /安全な404/u);
  await assert.rejects(() => smokeStudio(settings, assets, (url, options) => url.endsWith(settings.publicPath)
    ? new Response(null, { status: 404, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "frame-ancestors 'none'" } })
    : request(url, options), readRegisteredSite), /安全な404/u);
  await assert.rejects(() => smokeStudio(settings, assets, (url, options) => url.endsWith(settings.publicPath)
    ? ok("unexpected published page", "text/html") : request(url, options), readRegisteredSite), /安全な404/u);
  await assert.rejects(() => smokeStudio(settings, assets, request, async () => ({ slug: "another-site", publishedPageCount: 0 })), /登録済み slug/u);
  const pagePath = readReleaseSettings({ ...env, STUDIO_SMOKE_PUBLIC_PATH: "/s/example/about/" });
  await assert.rejects(() => smokeStudio(pagePath, assets, request, readRegisteredSite), /サイト先頭/u);
});

test("release smoke treats page revisions without a manifest as unpublished", async () => {
  const safeNotFound = () => new Response("<!doctype html><title>Not found</title>", { status: 404, headers: {
    "Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
  } });
  const { settings, assets, readRegisteredSite, request } = smokeFixture(45, safeNotFound, {}, false);
  await smokeStudio(settings, assets, request, readRegisteredSite);
});

test("Studio reports missing bindings and invalid settings on its first request, and runs CMS translation every minute", async (t) => {
  const bundle = await build({ entryPoints: [new URL("../studio/worker.ts", import.meta.url).pathname],
    bundle: true, format: "esm", platform: "node", target: "node22", write: false });
  const url = `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`;
  const { default: worker } = await import(url);
  // CMS の公開は要求の中で終わる（#528）。公開後の英語の自動翻訳（#909）だけを、1分ごとの Cron で進める。
  assert.equal(typeof worker.scheduled, "function");
  const config = JSON.parse(readFileSync(new URL("../studio/wrangler.json", import.meta.url), "utf8"));
  assert.deepEqual(config.triggers, { crons: ["* * * * *"] });
  // 翻訳器（Claude API のキー）が無ければ、定期処理は何もしない。
  await worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, { DB: { prepare() { throw new Error("must not read"); } } }, { waitUntil() {} });
  const runtimeEnv = { ACCESS_ISSUER: "invalid-private-issuer", PUBLIC_SITES_ORIGIN: "invalid-private-origin" };
  const warnings = t.mock.method(console, "error", () => {});
  await worker.fetch(new Request("https://studio.example.test/api/session"), runtimeEnv).catch(() => undefined);
  await worker.fetch(new Request("https://studio.example.test/api/session"), runtimeEnv).catch(() => undefined);
  const reports = warnings.mock.calls.filter(({ arguments: [label] }) => /configuration missing or invalid/u.test(String(label)));
  assert.equal(reports.length, 1);
  const [label, names] = reports[0].arguments;
  assert.match(label, /configuration missing or invalid/u);
  for (const name of ["DB", "CMS_OBJECTS", "ACCESS_ISSUER", "ACCESS_AUDIENCE", "PUBLIC_SITES_ORIGIN"]) assert.ok(names.split(", ").includes(name));
  assert.ok(!names.includes("invalid-private"));
});

test("release allows the additive shared live-preview migration", () => {
  const list = (rows) => ["Resource location: remote", "Migrations to be applied:", "│ Name │", ...rows.map((name) => `│ ${name} │`)].join("\n");
  assert.deepEqual(pendingMigrations(list(["0033_managed_live_preview.sql"])), ["0033_managed_live_preview.sql"]);
});
