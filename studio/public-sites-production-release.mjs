import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildAndTest, classifyPublicReleaseMigrations, runWrangler } from "./public-sites-release.mjs";
import { pendingMigrations } from "./release.mjs";

const studio = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(studio, "..");

class ProductionReleaseError extends Error {}

function requireValue(env, key, accepts) {
  const value = env[key];
  if (!value || !accepts(value)) throw new ProductionReleaseError(`${key} が未設定か、形式が正しくありません。`);
  return value;
}

function isHttpsOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value && !url.port;
  } catch { return false; }
}

function readProductionWorkerConfig() {
  const config = JSON.parse(readFileSync(join(studio, "public-sites.wrangler.json"), "utf8"));
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(config.name ?? "") || config.workers_dev !== true ||
    Object.hasOwn(config, "routes") || Object.hasOwn(config, "route") || Object.hasOwn(config, "custom_domain") ||
    Object.hasOwn(config, "custom_domains")) {
    throw new ProductionReleaseError("本番 Worker の基準設定に workers.dev 以外の配信先が含まれています。");
  }
  if (!config.main || !config.assets?.directory || !Array.isArray(config.d1_databases) || config.d1_databases.length !== 1 ||
    !config.d1_databases[0]?.migrations_dir || !Array.isArray(config.r2_buckets) || config.r2_buckets.length !== 1) {
    throw new ProductionReleaseError("本番 Worker の基準設定に必要な binding がありません。");
  }
  const [database] = config.d1_databases;
  const [bucket] = config.r2_buckets;
  if (config.assets.binding !== "ASSETS" || database.binding !== "DB" || database.database_name !== "niho-web-studio" ||
    database.migrations_dir !== "migrations" || bucket.binding !== "CMS_OBJECTS" || bucket.bucket_name !== "niho-web-studio-cms" ||
    Object.hasOwn(config, "triggers") || Object.hasOwn(config, "env")) {
    throw new ProductionReleaseError("本番 Worker の binding または trigger 設定が想定外です。");
  }
  return config;
}

export function readPublicSitesProductionReleaseSettings(env) {
  const accountId = requireValue(env, "CLOUDFLARE_ACCOUNT_ID", (value) => /^[a-f0-9]{32}$/iu.test(value));
  const databaseId = requireValue(env, "STUDIO_DATABASE_ID", (value) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(value));
  const studioOrigin = requireValue(env, "STUDIO_ORIGIN", isHttpsOrigin);
  const publicOrigin = requireValue(env, "PUBLIC_SITES_ORIGIN", (value) => value !== studioOrigin && isHttpsOrigin(value));
  const previewOrigin = requireValue(env, "PUBLIC_SITES_PREVIEW_ORIGIN", (value) => value !== studioOrigin && value !== publicOrigin && isHttpsOrigin(value));
  const previewLabels = new URL(previewOrigin).hostname.split(".");
  if (previewLabels.length !== 4 || previewLabels[2] !== "workers" || previewLabels[3] !== "dev" ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(previewLabels[1])) {
    throw new ProductionReleaseError("PUBLIC_SITES_PREVIEW_ORIGIN は workers.dev の検証用 origin を指定してください。");
  }
  const workerConfig = readProductionWorkerConfig();
  const productionOrigin = `https://${workerConfig.name}.${previewLabels.slice(1).join(".")}`;
  if (productionOrigin === previewOrigin || productionOrigin === publicOrigin || productionOrigin === studioOrigin) {
    throw new ProductionReleaseError("本番 Worker の workers.dev origin が他の origin と重複しています。");
  }
  return { accountId, databaseId, studioOrigin, publicOrigin, previewOrigin, productionOrigin,
    workerName: workerConfig.name, workerConfig };
}

export function writePublicSitesProductionConfig(directory, settings) {
  const config = structuredClone(settings.workerConfig ?? readProductionWorkerConfig());
  delete config.$schema;
  config.main = resolve(studio, config.main);
  config.assets.directory = resolve(studio, config.assets.directory);
  config.workers_dev = true;
  config.d1_databases[0].database_id = settings.databaseId;
  config.vars = { PUBLIC_SITES_ORIGIN: settings.publicOrigin, PUBLIC_SITES_PREVIEW_ORIGIN: settings.previewOrigin };
  const migrationsDirectory = config.d1_databases[0].migrations_dir;
  cpSync(join(studio, migrationsDirectory), join(directory, migrationsDirectory), { recursive: true });
  const configPath = join(directory, "wrangler.json");
  writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  return configPath;
}

export function findProductionSmokeAsset(directory = join(studio, "dist", "public-sites", "_niho")) {
  const names = readdirSync(directory).filter((name) => /^(?:niho-embeds|presentation|forms)-[a-f0-9]{12}\.js$/u.test(name));
  const embeds = names.filter((name) => name.startsWith("niho-embeds-"));
  if (embeds.length !== 1) throw new ProductionReleaseError("build 後の公開 Worker smoke 用 asset を一意に決められません。");
  const bytes = readFileSync(join(directory, embeds[0]));
  return { path: `/_niho/${embeds[0]}`, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

export function parseStableDeployment(value) {
  let deployment;
  try { deployment = typeof value === "string" ? JSON.parse(value) : value; }
  catch { throw new ProductionReleaseError("本番 Worker の配備状態を読み取れません。"); }
  const versions = Array.isArray(deployment?.versions) ? deployment.versions.filter((version) => version?.percentage > 0) : [];
  if (versions.length !== 1 || versions[0].percentage !== 100 || !/^[a-f0-9-]{36}$/iu.test(versions[0].version_id ?? "")) {
    throw new ProductionReleaseError("本番 Worker が単一 version の 100% 配信状態ではありません。");
  }
  return { versionId: versions[0].version_id, deployment };
}

export function verifyReleaseVersionList(value, expectedVersionId, releaseMessage) {
  let versions;
  try { versions = typeof value === "string" ? JSON.parse(value) : value; }
  catch { throw new ProductionReleaseError("本番 Worker の version readback を読み取れません。"); }
  if (!Array.isArray(versions)) throw new ProductionReleaseError("本番 Worker の version readback 形式が正しくありません。");
  const version = versions.find((candidate) => candidate?.id === expectedVersionId);
  if (!version || version.annotations?.["workers/message"] !== releaseMessage) {
    throw new ProductionReleaseError("本番 Worker の稼働 version が今回の main SHA と一致しません。");
  }
  return version.id;
}

export function findUploadedReleaseVersionId(value, releaseTag, releaseMessage) {
  let versions;
  try { versions = typeof value === "string" ? JSON.parse(value) : value; }
  catch { throw new ProductionReleaseError("本番 Worker の upload version readback を読み取れません。"); }
  if (!Array.isArray(versions)) throw new ProductionReleaseError("本番 Worker の upload version readback 形式が正しくありません。");
  const matches = versions.filter((version) => version?.annotations?.["workers/tag"] === releaseTag &&
    version?.annotations?.["workers/message"] === releaseMessage && /^[a-f0-9-]{36}$/iu.test(version.id ?? ""));
  if (matches.length > 1) throw new ProductionReleaseError("同じ main SHA の upload version が複数あります。配備を止めました。");
  return matches[0]?.id ?? null;
}

export function productionConfigurationFingerprint(settings) {
  const configuration = JSON.stringify({ accountId: settings.accountId, workerName: settings.workerName,
    databaseId: settings.databaseId, publicOrigin: settings.publicOrigin, previewOrigin: settings.previewOrigin });
  return createHash("sha256").update(configuration).digest("hex").slice(0, 12);
}

export async function smokePublicSitesProduction(settings, asset, request = fetch) {
  let response;
  try {
    response = await request(`${settings.productionOrigin}${asset.path}`, {
      headers: { "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(12_000),
      redirect: "error"
    });
  } catch {
    throw new ProductionReleaseError("本番公開 Worker の workers.dev smoke が失敗しました。");
  }
  const type = response.headers.get("Content-Type")?.toLowerCase().split(";")[0];
  const robots = response.headers.get("X-Robots-Tag")?.toLowerCase().split(",").map((value) => value.trim()) ?? [];
  const cache = response.headers.get("Cache-Control")?.toLowerCase() ?? "";
  const nosniff = response.headers.get("X-Content-Type-Options")?.toLowerCase() === "nosniff";
  if (response.status !== 200 || !["text/javascript", "application/javascript"].includes(type ?? "") ||
    !robots.includes("noindex") || !robots.includes("nofollow") || !cache.includes("max-age=31536000") ||
    !cache.includes("immutable") || !nosniff) {
    throw new ProductionReleaseError("本番公開 Worker の JS asset が期待する HTTP・cache・noindex header を返しません。");
  }
  const actual = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(actual).digest("hex");
  if (actual.length !== asset.bytes.length || sha256 !== asset.sha256) {
    throw new ProductionReleaseError("本番公開 Worker の JS asset checksum が build 成果物と一致しません。");
  }
  return { bytes: actual.length, sha256 };
}

function readReleaseSha() {
  const env = { ...process.env, GIT_CONFIG_COUNT: "0" };
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, env, encoding: "utf8" });
  const status = spawnSync("git", ["status", "--porcelain"], { cwd: root, env, encoding: "utf8" });
  const sha = head.status === 0 ? head.stdout.trim() : "";
  if (!/^[a-f0-9]{40}$/iu.test(sha) || status.status !== 0 || status.stdout.trim()) {
    throw new ProductionReleaseError("本番 Worker の配備元は clean な Git SHA を確認できる状態にしてください。");
  }
  return sha;
}

function readDeployment(wrangler, settings, step) {
  return parseStableDeployment(wrangler(step, "deployments", "status", "--name", settings.workerName, "--json"));
}

async function releaseProduction() {
  if (process.argv.length !== 2) throw new ProductionReleaseError("studio:public:production:release には引数を渡さず、studio/README.md の設定を使ってください。");
  delete process.env.CLOUDFLARE_API_TOKEN;
  const settings = readPublicSitesProductionReleaseSettings(process.env);
  const releaseSha = readReleaseSha();
  const configFingerprint = productionConfigurationFingerprint(settings);
  const releaseMessage = `niho-web production release ${releaseSha} config ${configFingerprint}`;
  const releaseTag = `niho-web-${releaseSha.slice(0, 12)}-${configFingerprint}`;
  buildAndTest();
  const asset = findProductionSmokeAsset();
  const directory = mkdtempSync(join(tmpdir(), "niho-public-sites-production-release-"));
  let deployStarted = false;
  try {
    const config = writePublicSitesProductionConfig(directory, settings);
    const wrangler = (...args) => runWrangler(config, settings, ...args);
    const pending = pendingMigrations(wrangler("公開 Worker が使う D1 migration を読取確認", "d1", "migrations", "list", "DB", "--remote"));
    const migrations = classifyPublicReleaseMigrations(pending);
    if (migrations.unknown.length) throw new ProductionReleaseError("配備前に未確認の D1 migration が残っています。");
    if (migrations.required.length) throw new ProductionReleaseError("公開 Worker に必要な D1 migration が未適用です。先に Studio release を完了してください。");
    const before = readDeployment(wrangler, settings, "配備前の本番 Worker traffic を読取確認");
    let versionId = findUploadedReleaseVersionId(wrangler("既存の main SHA upload version を確認", "versions", "list", "--name", settings.workerName, "--json"), releaseTag, releaseMessage);
    if (before.versionId !== versionId) {
      if (!versionId) {
        wrangler("本番公開 Worker の code version を upload", "versions", "upload", "--name", settings.workerName,
          "--tag", releaseTag, "--message", releaseMessage, "--keep-vars", "--strict");
        versionId = findUploadedReleaseVersionId(wrangler("upload version の main SHA を読取確認", "versions", "list", "--name", settings.workerName, "--json"),
          releaseTag, releaseMessage);
      }
      if (!versionId) throw new ProductionReleaseError("upload 後に main SHA の Worker version を確認できません。");
      deployStarted = true;
      wrangler("本番公開 Worker の version traffic だけを 100% に切替え", "versions", "deploy", `${versionId}@100%`,
        "--name", settings.workerName, "--message", releaseMessage, "--yes");
    }
    let smoke;
    for (let attempt = 1; ; attempt++) {
      try { smoke = await smokePublicSitesProduction(settings, asset); break; }
      catch (error) {
        if (attempt === 3) throw error;
        await wait(5_000);
      }
    }
    const active = readDeployment(wrangler, settings, "配備後の本番 Worker traffic を読取確認");
    verifyReleaseVersionList(wrangler("本番 Worker version と main SHA を読取確認", "versions", "list", "--name", settings.workerName, "--json"),
      active.versionId, releaseMessage);
    console.log(`本番 Worker release 完了: ${releaseSha} / traffic 100% / smoke ${smoke.bytes} bytes / SHA-256 ${smoke.sha256}`);
    console.log("custom domain・route・DNS の binding は変更していません。");
  } catch (error) {
    console.error(error instanceof ProductionReleaseError ? error.message : "公開 Worker の配備で想定外の応答またはエラーが発生しました。");
    if (deployStarted) console.error("本番 workers.dev Worker の version が更新された可能性があります。Cloudflare の配備履歴を読み取り確認してください。既存 host binding は変更していません。");
    process.exitCode = 1;
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await releaseProduction(); }
  catch (error) {
    console.error(error instanceof ProductionReleaseError ? error.message : "本番公開 Worker の配備準備でエラーが発生しました。");
    process.exitCode = 1;
  }
}
