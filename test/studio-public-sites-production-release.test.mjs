import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { findProductionSmokeAsset, findUploadedReleaseVersionId, parseStableDeployment, readPublicSitesProductionReleaseSettings,
  productionConfigurationFingerprint, smokePublicSitesProduction, verifyReleaseVersionList,
  writePublicSitesProductionConfig } from "../studio/public-sites-production-release.mjs";

const env = {
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  STUDIO_DATABASE_ID: "dddddddd-eeee-4444-8888-ffffffffffff",
  STUDIO_ORIGIN: "https://studio.example.test",
  PUBLIC_SITES_ORIGIN: "https://sites.example.test",
  PUBLIC_SITES_PREVIEW_ORIGIN: "https://niho-web-public-sites-preview.account.workers.dev"
};
const versionId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const releaseMessage = `niho-web production release ${"1".repeat(40)}`;

test("production release settings derive the fixed Worker origin from the preview account suffix", () => {
  assert.throws(() => readPublicSitesProductionReleaseSettings({}), /CLOUDFLARE_ACCOUNT_ID/u);
  assert.throws(() => readPublicSitesProductionReleaseSettings({ ...env, PUBLIC_SITES_ORIGIN: env.STUDIO_ORIGIN }), /PUBLIC_SITES_ORIGIN/u);
  assert.throws(() => readPublicSitesProductionReleaseSettings({ ...env,
    PUBLIC_SITES_PREVIEW_ORIGIN: "https://niho-web-public-sites-preview.example.test" }), /PUBLIC_SITES_PREVIEW_ORIGIN/u);
  const settings = readPublicSitesProductionReleaseSettings(env);
  assert.equal(settings.workerName, "niho-web-public-sites");
  assert.equal(settings.productionOrigin, "https://niho-web-public-sites.account.workers.dev");
});

test("production config keeps the fixed Worker, bindings and workers.dev only", () => {
  const directory = mkdtempSync(join(tmpdir(), "niho-public-sites-production-test-"));
  try {
    const settings = readPublicSitesProductionReleaseSettings(env);
    const configPath = writePublicSitesProductionConfig(directory, settings);
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    assert.equal(config.name, "niho-web-public-sites");
    assert.equal(config.workers_dev, true);
    assert.equal(Object.hasOwn(config, "routes"), false);
    assert.equal(Object.hasOwn(config, "custom_domains"), false);
    assert.equal(config.d1_databases[0].database_id, env.STUDIO_DATABASE_ID);
    assert.equal(config.d1_databases[0].binding, "DB");
    assert.equal(config.d1_databases[0].database_name, "niho-web-studio");
    assert.equal(config.assets.binding, "ASSETS");
    assert.equal(config.r2_buckets[0].bucket_name, "niho-web-studio-cms");
    assert.deepEqual(config.vars, { PUBLIC_SITES_ORIGIN: env.PUBLIC_SITES_ORIGIN,
      PUBLIC_SITES_PREVIEW_ORIGIN: env.PUBLIC_SITES_PREVIEW_ORIGIN });
    assert.equal(config.main, resolve(new URL("../studio/", import.meta.url).pathname, "public-sites-worker.ts"));
    assert.equal(statSync(configPath).mode & 0o777, 0o600);
    assert.ok(readFileSync(join(directory, "migrations", "0023_managed_site_primary_host.sql"), "utf8"));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("production smoke asset discovery requires one fingerprinted embed script", () => {
  const directory = mkdtempSync(join(tmpdir(), "niho-public-sites-assets-test-"));
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "niho-embeds-012345abcdef.js"), "export{};");
    writeFileSync(join(directory, "presentation-123456abcdef.js"), "export{};");
    const asset = findProductionSmokeAsset(directory);
    assert.equal(asset.path, "/_niho/niho-embeds-012345abcdef.js");
    assert.equal(asset.bytes.toString(), "export{};");
    writeFileSync(join(directory, "niho-embeds-fedcba987654.js"), "export{};");
    assert.throws(() => findProductionSmokeAsset(directory), /一意/u);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("production deployment readback requires one active version at 100 percent", () => {
  assert.deepEqual(parseStableDeployment(JSON.stringify({ versions: [{ version_id: versionId, percentage: 100 }] })), {
    versionId, deployment: { versions: [{ version_id: versionId, percentage: 100 }] }
  });
  assert.throws(() => parseStableDeployment({ versions: [{ version_id: versionId, percentage: 90 },
    { version_id: "bbbbbbbb-cccc-dddd-eeee-ffffffffffff", percentage: 10 }] }), /100%/u);
  assert.throws(() => parseStableDeployment({ versions: [{ version_id: versionId, percentage: 0 }] }), /100%/u);
});

test("production version readback matches the deployed version to the exact main SHA", () => {
  const versions = [{ id: versionId, annotations: { "workers/message": releaseMessage } }];
  assert.equal(verifyReleaseVersionList(versions, versionId, releaseMessage), versionId);
  assert.throws(() => verifyReleaseVersionList(versions, versionId, "different SHA"), /main SHA/u);
});

test("production release reuses only the uploaded version with the exact tag and main SHA", () => {
  const releaseTag = "niho-web-111111111111";
  const versions = [{ id: versionId, annotations: { "workers/tag": releaseTag, "workers/message": releaseMessage } }];
  assert.equal(findUploadedReleaseVersionId(versions, releaseTag, releaseMessage), versionId);
  assert.equal(findUploadedReleaseVersionId(versions, "other-tag", releaseMessage), null);
});

test("production config fingerprint prevents reusing a code version with different bindings or origins", () => {
  const settings = readPublicSitesProductionReleaseSettings(env);
  const fingerprint = productionConfigurationFingerprint(settings);
  assert.match(fingerprint, /^[a-f0-9]{12}$/u);
  assert.equal(productionConfigurationFingerprint(settings), fingerprint);
  assert.notEqual(productionConfigurationFingerprint({ ...settings, databaseId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }), fingerprint);
  assert.notEqual(productionConfigurationFingerprint({ ...settings, publicOrigin: "https://other.example.test" }), fingerprint);
});

test("production workers.dev smoke verifies the immutable noindex asset bytes without auth", async () => {
  const settings = readPublicSitesProductionReleaseSettings(env);
  const bytes = Buffer.from("export const embed=true;");
  const asset = { path: "/_niho/niho-embeds-012345abcdef.js", bytes,
    sha256: createHash("sha256").update(bytes).digest("hex") };
  const response = () => new Response(bytes, { headers: { "Content-Type": "text/javascript; charset=utf-8",
    "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff",
    "Cache-Control": "public, max-age=31536000, immutable" } });
  const result = await smokePublicSitesProduction(settings, asset, async (url, options) => {
    assert.equal(url, `${settings.productionOrigin}${asset.path}`);
    assert.equal(options.redirect, "error");
    assert.deepEqual(options.headers, { "Cache-Control": "no-cache" });
    return response();
  });
  assert.deepEqual(result, { bytes: bytes.length, sha256: asset.sha256 });
  await assert.rejects(() => smokePublicSitesProduction(settings, asset, async () => new Response(bytes, {
    headers: { "Content-Type": "text/javascript", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=31536000, immutable" }
  })), /noindex header/u);
  await assert.rejects(() => smokePublicSitesProduction(settings, { ...asset, sha256: "0".repeat(64) }, async () => response()), /checksum/u);
});
