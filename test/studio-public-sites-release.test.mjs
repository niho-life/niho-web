import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { classifyPublicReleaseMigrations, readPublicSitesReleaseSettings, smokePublicSitesPreview, writePublicSitesConfig } from "../studio/public-sites-release.mjs";

const env = {
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  STUDIO_DATABASE_ID: "dddddddd-eeee-4444-8888-ffffffffffff",
  STUDIO_ORIGIN: "https://studio.example.test",
  PUBLIC_SITES_ORIGIN: "https://sites.example.test",
  PUBLIC_SITES_PREVIEW_ORIGIN: "https://preview-fixture-worker.account.workers.dev",
  PUBLIC_SITES_WORKER_NAME: "preview-fixture-worker",
  PUBLIC_SITES_SMOKE_PATH: "/s/example-site/"
};

test("public release settings require distinct HTTPS origins and a preview-only worker", () => {
  assert.throws(() => readPublicSitesReleaseSettings({}), /CLOUDFLARE_ACCOUNT_ID/u);
  assert.throws(() => readPublicSitesReleaseSettings({ ...env, PUBLIC_SITES_ORIGIN: env.STUDIO_ORIGIN }), /PUBLIC_SITES_ORIGIN/u);
  assert.throws(() => readPublicSitesReleaseSettings({ ...env, PUBLIC_SITES_PREVIEW_ORIGIN: env.PUBLIC_SITES_ORIGIN }), /PUBLIC_SITES_PREVIEW_ORIGIN/u);
  assert.throws(() => readPublicSitesReleaseSettings({ ...env, PUBLIC_SITES_WORKER_NAME: "niho-web-public-sites",
    PUBLIC_SITES_PREVIEW_ORIGIN: "https://niho-web-public-sites.account.workers.dev" }), /PUBLIC_SITES_WORKER_NAME/u);
  assert.throws(() => readPublicSitesReleaseSettings({ ...env, PUBLIC_SITES_PREVIEW_ORIGIN: "https://preview.account.workers.dev" }), /PUBLIC_SITES_PREVIEW_ORIGIN/u);
  assert.throws(() => readPublicSitesReleaseSettings({ ...env, PUBLIC_SITES_SMOKE_PATH: "/s/example-site/../../other" }), /PUBLIC_SITES_SMOKE_PATH/u);
  assert.equal(readPublicSitesReleaseSettings(env).hostname, "preview-fixture-worker.account.workers.dev");
});

test("public release allows pending known Studio-only migrations but blocks required and unknown migrations", () => {
  assert.deepEqual(classifyPublicReleaseMigrations([
    "0022_managed_site_redirect_versions.sql", "0024_managed_one_step_publish.sql",
    "0025_managed_site_imports.sql", "0026_managed_site_styles.sql", "0027_managed_site_publication_history_details.sql",
    "0028_managed_site_assets.sql", "0029_site_migration_import_grant.sql", "0030_translation_provenance.sql",
    "0032_managed_site_asset_metadata.sql"
  ]), { required: [], unknown: [] });
  assert.deepEqual(classifyPublicReleaseMigrations([
    "0021_managed_page_sources.sql", "0022_managed_site_redirect_versions.sql"
  ]), { required: ["0021_managed_page_sources.sql"], unknown: [] });
  // 公開 Worker が書体 CSS の後ろに和文のサブセットの面を足すので、表が先に要る。
  assert.deepEqual(classifyPublicReleaseMigrations(["0031_managed_font_subsets.sql"]), { required: ["0031_managed_font_subsets.sql"], unknown: [] });
  assert.deepEqual(classifyPublicReleaseMigrations(["0034_project_archive.sql"]), { required: ["0034_project_archive.sql"], unknown: [] });
  assert.deepEqual(classifyPublicReleaseMigrations(["0028_unreviewed_migration.sql"]), {
    required: [], unknown: ["0028_unreviewed_migration.sql"]
  });
});

test("public release writes a private Wrangler config on the dedicated preview workers.dev hostname", () => {
  const directory = mkdtempSync(join(tmpdir(), "niho-public-sites-release-test-"));
  try {
    const settings = readPublicSitesReleaseSettings(env);
    const configPath = writePublicSitesConfig(directory, settings);
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    assert.equal(config.name, env.PUBLIC_SITES_WORKER_NAME);
    assert.equal(config.workers_dev, true);
    assert.equal(Object.hasOwn(config, "routes"), false);
    assert.equal(config.d1_databases[0].database_id, env.STUDIO_DATABASE_ID);
    assert.deepEqual(config.vars, { PUBLIC_SITES_PREVIEW_ORIGIN: env.PUBLIC_SITES_PREVIEW_ORIGIN });
    assert.equal(config.main, resolve(new URL("../studio/", import.meta.url).pathname, "public-sites-worker.ts"));
    assert.ok(existsSync(join(directory, "migrations", "0016_static_page_publication.sql")));
    assert.ok(existsSync(join(directory, "migrations", "0021_managed_page_sources.sql")));
    assert.ok(existsSync(join(directory, "migrations", "0017_managed_public_embeds.sql")));
    assert.ok(existsSync(join(directory, "migrations", "0018_managed_public_domains.sql")));
    assert.ok(existsSync(join(directory, "migrations", "0019_managed_site_redirects.sql")));
    assert.ok(existsSync(join(directory, "migrations", "0020_managed_published_paths.sql")));
    assert.ok(existsSync(join(directory, "migrations", "0022_managed_site_redirect_versions.sql")));
    assert.ok(existsSync(join(directory, "migrations", "0023_managed_site_primary_host.sql")));
    assert.ok(existsSync(join(directory, "migrations", "0024_managed_one_step_publish.sql")));
    assert.equal(statSync(configPath).mode & 0o777, 0o600);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("public release smoke requires HTML and both noindex directives", async () => {
  const settings = readPublicSitesReleaseSettings(env);
  const accepted = new Response("<!doctype html><html><head></head><body>preview</body></html>", {
    headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex, nofollow" }
  });
  assert.equal((await smokePublicSitesPreview(settings, async (url, options) => {
    assert.equal(url, `${settings.previewOrigin}${settings.smokePath}`);
    assert.equal(options.redirect, "error");
    return accepted;
  })).bytes, Buffer.byteLength("<!doctype html><html><head></head><body>preview</body></html>"));
  await assert.rejects(() => smokePublicSitesPreview(settings, async () => new Response("<html>", {
    headers: { "Content-Type": "text/html", "X-Robots-Tag": "noindex" }
  })), /HTTP 200 の HTML と noindex, nofollow/u);
});
