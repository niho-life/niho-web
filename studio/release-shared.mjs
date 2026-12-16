import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
export class ReleaseError extends Error {}

// List each migration checked against the old Worker's reads and writes before enabling it here.
const beforeDeployMigrations = new Set([
  "0015_cms_delivery.sql",
  "0016_static_page_publication.sql",
  "0017_managed_public_embeds.sql",
  "0018_managed_public_domains.sql",
  "0019_managed_site_redirects.sql",
  "0020_managed_published_paths.sql",
  "0021_managed_page_sources.sql",
  "0022_managed_site_redirect_versions.sql",
  "0023_managed_site_primary_host.sql",
  "0024_managed_one_step_publish.sql",
  "0025_managed_site_imports.sql",
  "0026_managed_site_styles.sql",
  "0027_managed_site_publication_history_details.sql",
  "0028_managed_site_assets.sql",
  "0029_site_migration_import_grant.sql",
  "0030_translation_provenance.sql",
  // 新しい表の追加だけ（書体のサブセット、#747）。旧 Worker はこの表を読み書きしない。公開 Worker の release はこの表を必須にする。
  "0031_managed_font_subsets.sql",
  // 列の追加だけ（既定値あり）。旧 Worker は列を名指しで読み書きするので、配備前に適用してよい。
  "0032_managed_site_asset_metadata.sql",
  // 共有プレビュー専用の表と index の追加。旧 Worker は参照せず、既存表も変更しない。
  "0033_managed_live_preview.sql",
  "0034_project_archive.sql",
  // 新しい表と index の追加だけ（CMS の自動翻訳、#909）。旧 Worker はこの表を読み書きしない。
  "0035_cms_translation_jobs.sql",
  // 既定値付きの列追加だけ（Project / Site 名の同時更新、#949）。旧 Worker の INSERT は列名を指定する。
  "0036_project_site_identity_version.sql"
]);

export function requireValue(env, key, accepts) {
  const value = env[key];
  if (!value || !accepts(value)) throw new ReleaseError(`${key} が未設定か、形式が正しくありません。`);
  return value;
}

export function isHttpsOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value && !url.port;
  } catch { return false; }
}

export function pendingMigrations(stdout) {
  const lines = stripVTControlCharacters(stdout).split(/\r?\n/u).map((line) => line.trim());
  const tableStart = lines.indexOf("Migrations to be applied:");
  if (tableStart === -1 && lines.includes("✅ No migrations to apply!")) return [];
  const rows = lines.slice(tableStart + 1).filter((line) => line.startsWith("│"));
  if (tableStart === -1 || rows.shift()?.replaceAll("│", "").trim() !== "Name" || !rows.length) {
    throw new ReleaseError("Wrangler の migration 一覧を読み取れません。Wrangler CLI の出力形式を確認してください。");
  }
  return rows.map((row) => {
    const name = /^│\s+([0-9]+_[a-z0-9_-]+\.sql)\s+│$/u.exec(row)?.[1];
    if (!name || !beforeDeployMigrations.has(name)) throw new ReleaseError("配備前に適用できる migration の一覧と保留中の migration が一致しません。studio/README.md の手順を確認してください。");
    return name;
  });
}

function childEnv(source = process.env) {
  const env = { ...source, GIT_CONFIG_COUNT: "0" };
  for (const key of Object.keys(env)) {
    if (key.startsWith("STUDIO_") || key.startsWith("PUBLIC_SITES_") || key === "CLOUDFLARE_ACCOUNT_ID"
      || key === "LIVE_PREVIEW_ORIGIN" || key === "LIVE_PREVIEW_SECRET" || key === "PUBLIC_IMAGE_RESIZING") delete env[key];
  }
  return env;
}

export function buildTaskEnv(source = process.env) {
  const env = childEnv(source);
  delete env.CLOUDFLARE_API_TOKEN;
  return env;
}

export function runReleaseBuild(envForTask = () => buildTaskEnv()) {
  for (const task of ["test", "studio:typecheck", "studio:build"]) {
    console.log(`npm run ${task}`);
    const result = spawnSync("npm", ["run", task], { cwd: root, env: envForTask(task), stdio: "inherit" });
    if (result.status !== 0) throw new ReleaseError(`npm run ${task} が失敗しました。`);
  }
}

export function runWrangler(config, settings, step, ...args) {
  const env = { ...childEnv(), CLOUDFLARE_ACCOUNT_ID: settings.accountId, CI: "true", WRANGLER_LOG: "log", WRANGLER_WRITE_LOGS: "false", WRANGLER_SEND_METRICS: "false" };
  console.log(step);
  // Wrangler output can contain account, binding, domain and deployment details.
  const result = spawnSync(process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"), ...args, "--config", config],
    { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 4 * 1024 * 1024 });
  if (result.status !== 0) throw new ReleaseError(`${step}で Wrangler が失敗しました。出力には内部設定を含むため Cloudflare の管理画面で確認してください。`);
  return result.stdout;
}
