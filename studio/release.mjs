import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { fileURLToPath } from "node:url";

const studio = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(studio, "..");
const workerName = "niho-web-studio";
const output = join(studio, "dist/public");
const rollbackFile = ".studio-rollback-version";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const identifier = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u;
const serviceClientId = /^[0-9a-f]{32}\.access$/u;
const gitSha = /^[0-9a-f]{40}$/u;
const entryScript = /<script type="module" src="(\/assets\/app-[a-f0-9]{12}\.js)"><\/script>/u;
const dashboardImport = /import\("\.\/(chunks\/project-dashboard-[A-Za-z0-9_-]{8}\.js)"\)/u;
const requiredSecrets = ["KAMAKURA_STUDIO_BRIDGE_SECRET", "LIVE_PREVIEW_SECRET"];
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
  "0034_project_archive.sql"
]);

class ReleaseError extends Error {}

function requireValue(env, key, accepts) {
  const value = env[key];
  if (!value || !accepts(value)) throw new ReleaseError(`${key} が未設定か、形式が正しくありません。`);
  return value;
}

function isHttpsOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value && !url.port;
  } catch { return false; }
}

export function readReleaseSettings(env) {
  const accountId = requireValue(env, "CLOUDFLARE_ACCOUNT_ID", (value) => /^[a-f0-9]{32}$/iu.test(value));
  const databaseId = requireValue(env, "STUDIO_DATABASE_ID", (value) => uuid.test(value));
  const studioOrigin = requireValue(env, "STUDIO_ORIGIN", isHttpsOrigin);
  const publicOrigin = requireValue(env, "PUBLIC_SITES_ORIGIN", (value) => value !== studioOrigin && isHttpsOrigin(value));
  const previewOrigin = env.PUBLIC_SITES_PREVIEW_ORIGIN
    ? requireValue(env, "PUBLIC_SITES_PREVIEW_ORIGIN", (value) => value !== studioOrigin && value !== publicOrigin && isHttpsOrigin(value))
    : null;
  const livePreviewOrigin = requireValue(env, "LIVE_PREVIEW_ORIGIN", (value) => value !== studioOrigin && value !== publicOrigin
    && value !== previewOrigin && isHttpsOrigin(value));
  const smokePublicOrigin = env.STUDIO_SMOKE_PUBLIC_ORIGIN
    ? requireValue(env, "STUDIO_SMOKE_PUBLIC_ORIGIN", (value) => value === publicOrigin || (previewOrigin !== null && value === previewOrigin))
    : publicOrigin;
  const smokeCanonicalOrigin = env.STUDIO_SMOKE_CANONICAL_ORIGIN
    ? requireValue(env, "STUDIO_SMOKE_CANONICAL_ORIGIN", (value) => value === publicOrigin || (previewOrigin !== null && value === previewOrigin))
    : publicOrigin;
  const rawCpuLimitMs = env.STUDIO_WORKER_CPU_LIMIT_MS;
  let cpuLimitMs = null;
  if (rawCpuLimitMs !== undefined) {
    requireValue(env, "STUDIO_WORKER_CPU_LIMIT_MS", (value) => /^\d+$/u.test(value) && Number(value) >= 30_000 && Number(value) <= 300_000);
    cpuLimitMs = Number(rawCpuLimitMs);
  }
  const accessIssuer = requireValue(env, "STUDIO_ACCESS_ISSUER", isHttpsOrigin);
  const accessAudience = requireValue(env, "STUDIO_ACCESS_AUDIENCE", (value) => /^[a-f0-9]{64}$/iu.test(value));
  const project = requireValue(env, "STUDIO_SMOKE_PROJECT_ID", (value) => identifier.test(value));
  const site = requireValue(env, "STUDIO_SMOKE_SITE_ID", (value) => identifier.test(value));
  const publicPath = requireValue(env, "STUDIO_SMOKE_PUBLIC_PATH", (value) => {
    if (!/^\/s\/[a-z0-9]+(?:-[a-z0-9]+)*\//u.test(value)) return false;
    return new URL(value, publicOrigin).pathname === value;
  });
  const clientId = requireValue(env, "STUDIO_SMOKE_ACCESS_CLIENT_ID", (value) => serviceClientId.test(value));
  const clientSecret = requireValue(env, "STUDIO_SMOKE_ACCESS_CLIENT_SECRET", (value) => /^[\x21-\x7e]{32,512}$/u.test(value));
  // フォームの Turnstile の site key（公開値）。Studio の build が Worker に埋め込み、無いとフォームを含むページを公開しない（#731）。
  const turnstileSiteKey = requireValue(env, "STUDIO_TURNSTILE_SITE_KEY", (value) => /^[0-9A-Za-z_-]{8,100}$/u.test(value));
  return { accountId, databaseId, studioOrigin, publicOrigin, previewOrigin, livePreviewOrigin, smokePublicOrigin, smokeCanonicalOrigin,
    cpuLimitMs, accessIssuer, accessAudience, project, site, publicPath, clientId, clientSecret, turnstileSiteKey };
}

export function workerReleaseVersion(revision) {
  if (typeof revision !== "string" || !gitSha.test(revision)) throw new ReleaseError("配備元の Git SHA を確認できません。");
  return { tag: `niho-web-${revision}`, message: `niho-web ${revision}` };
}

function currentGitRevision() {
  const head = spawnSync("git", ["rev-parse", "--verify", "HEAD^{commit}"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const revision = head.status === 0 ? head.stdout.trim() : "";
  if (!gitSha.test(revision)) throw new ReleaseError("配備元の Git SHA を確認できません。");
  const status = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (status.status !== 0 || status.stdout.trim()) throw new ReleaseError("配備前に作業ツリーを clean にしてください。配備SHAと実際の Worker 内容が一致しません。");
  return revision;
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

// A page revision is not publicly served until the site's manifest pointer is set.
export function registeredManagedSiteQuery(project, site) {
  if (!identifier.test(project) || !identifier.test(site)) throw new ReleaseError("smoke の対象プロジェクトとサイトの ID が正しくありません。");
  return `SELECT ms.slug, (SELECT count(*) FROM managed_pages AS mp WHERE mp.site_id = s.id AND mp.visibility = 'public' AND mp.published_revision IS NOT NULL) AS published_page_count, COALESCE((SELECT manifest_key IS NOT NULL FROM managed_site_publication_state AS state WHERE state.site_id = s.id), 0) AS has_publication_manifest FROM managed_sites AS ms JOIN sites AS s ON s.id = ms.site_id WHERE s.project_id = '${project}' AND s.id = '${site}' LIMIT 2`;
}

export function registeredManagedSite(stdout) {
  let output;
  try { output = JSON.parse(stripVTControlCharacters(stdout)); }
  catch { throw new ReleaseError("登録済みサイトの slug を読み取れません。"); }
  const rowArrays = [];
  let failed = false;
  const visit = (value) => {
    if (Array.isArray(value)) {
      if (value.length && value.every((row) => row && typeof row === "object" && !Array.isArray(row) && Object.hasOwn(row, "slug"))) {
        rowArrays.push(value);
      } else {
        value.forEach(visit);
      }
      return;
    }
    if (value && typeof value === "object") {
      if (value.success === false) failed = true;
      Object.values(value).forEach(visit);
    }
  };
  visit(output);
  const rows = rowArrays.length === 1 ? rowArrays[0] : [];
  const slug = rows.length === 1 ? rows[0].slug : undefined;
  const publishedPageCount = rows.length === 1 ? rows[0].published_page_count : undefined;
  const hasPublicationManifest = rows.length === 1 ? rows[0].has_publication_manifest : undefined;
  if (failed || typeof slug !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug)
    || !Number.isSafeInteger(publishedPageCount) || publishedPageCount < 0
    || hasPublicationManifest !== 0 && hasPublicationManifest !== 1) {
    throw new ReleaseError("登録済みサイトの slug と公開状態を一意に確認できません。");
  }
  return { slug, publishedPageCount, hasPublicationManifest: hasPublicationManifest === 1 };
}

function childEnv(source = process.env) {
  const env = { ...source };
  for (const key of Object.keys(env)) {
    if (key.startsWith("STUDIO_") || key === "PUBLIC_SITES_ORIGIN" || key === "PUBLIC_SITES_PREVIEW_ORIGIN"
      || key === "LIVE_PREVIEW_ORIGIN" || key === "LIVE_PREVIEW_SECRET") delete env[key];
  }
  return env;
}

/**
 * test・型検査・build に渡す環境変数。本番の設定（STUDIO_*・Cloudflare の資格情報）は渡さない。
 * ただし build には、Worker に埋め込む公開値の Turnstile の site key だけを渡す。
 */
export function releaseTaskEnv(task, settings, source = process.env) {
  const env = childEnv(source);
  delete env.CLOUDFLARE_ACCOUNT_ID;
  delete env.CLOUDFLARE_API_TOKEN;
  if (task === "studio:build") env.STUDIO_TURNSTILE_SITE_KEY = settings.turnstileSiteKey;
  return env;
}

function buildAndTest(settings) {
  for (const task of ["test", "studio:typecheck", "studio:build"]) {
    console.log(`npm run ${task}`);
    const result = spawnSync("npm", ["run", task], { cwd: root, env: releaseTaskEnv(task, settings), stdio: "inherit" });
    if (result.status !== 0) throw new ReleaseError(`npm run ${task} が失敗しました。`);
  }
  // 埋め込みに失敗すると、配備は通ってもフォームを含むページの公開が止まる。配備の前に止める。
  if (!readFileSync(join(studio, "dist", "worker.js"), "utf8").includes(JSON.stringify(settings.turnstileSiteKey))) {
    throw new ReleaseError("Studio Worker の build に Turnstile の site key が入っていません。STUDIO_TURNSTILE_SITE_KEY を確認してください。");
  }
}

function buildAssets() {
  const entry = entryScript.exec(readFileSync(join(output, "index.html"), "utf8"))?.[1];
  if (!entry) throw new ReleaseError("Studio ビルドに版付きの entry script がありません。");
  const script = readFileSync(join(output, entry));
  const chunk = dashboardImport.exec(script.toString("utf8"))?.[1];
  if (!chunk) throw new ReleaseError("Studio ビルドに Dashboard の遅延読込 chunk がありません。");
  const chunkPath = `/assets/${chunk}`;
  return { entry, script, chunkPath, chunk: readFileSync(join(output, chunkPath)) };
}

export function writeConfig(directory, settings) {
  const config = JSON.parse(readFileSync(join(studio, "wrangler.json"), "utf8"));
  delete config.$schema;
  config.name = workerName;
  if (settings.cpuLimitMs === null) delete config.limits;
  else config.limits = { ...config.limits, cpu_ms: settings.cpuLimitMs };
  config.observability = {
    ...config.observability,
    redact_query_string: true,
    logs: { ...config.observability?.logs, enabled: true, head_sampling_rate: 1, invocation_logs: true, persist: true }
  };
  config.main = resolve(studio, config.main);
  config.assets.directory = resolve(studio, config.assets.directory);
  config.routes = [settings.studioOrigin, settings.publicOrigin, settings.livePreviewOrigin]
    .map((origin) => ({ pattern: new URL(origin).hostname, custom_domain: true }));
  config.d1_databases[0].database_id = settings.databaseId;
  config.vars = { ACCESS_ISSUER: settings.accessIssuer, ACCESS_AUDIENCE: settings.accessAudience, STUDIO_ORIGIN: settings.studioOrigin, PUBLIC_SITES_ORIGIN: settings.publicOrigin,
    ...(settings.previewOrigin ? { PUBLIC_SITES_PREVIEW_ORIGIN: settings.previewOrigin } : {}),
    LIVE_PREVIEW_ORIGIN: settings.livePreviewOrigin };
  config.send_email = [{ name: "EMAIL", allowed_sender_addresses: ["no-reply@studio-mail.niho.life"] }];
  // 公開ページのフォームの送信の回数制限（#731）。共有の公開 origin を返す Studio Worker も、公開 Worker と同じ上限にする。
  config.ratelimits = [{ name: "FORM_RATE_LIMIT", namespace_id: "731", simple: { limit: 5, period: 60 } }];
  config.keep_vars = true;
  config.secrets = { required: requiredSecrets };
  const migrationsDirectory = config.d1_databases[0].migrations_dir;
  // Use the same snapshot for list and apply even if the working tree changes mid-release.
  cpSync(join(studio, migrationsDirectory), join(directory, migrationsDirectory), { recursive: true });
  const configPath = join(directory, "wrangler.json");
  writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  return configPath;
}

function runWrangler(config, settings, step, ...args) {
  const env = { ...childEnv(), CLOUDFLARE_ACCOUNT_ID: settings.accountId, CI: "true", WRANGLER_LOG: "log", WRANGLER_WRITE_LOGS: "false", WRANGLER_SEND_METRICS: "false" };
  console.log(step);
  // Wrangler output can contain account, binding, domain and deployment details.
  const result = spawnSync(process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"), ...args, "--config", config],
    { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 4 * 1024 * 1024 });
  if (result.status !== 0) throw new ReleaseError(`${step}で Wrangler が失敗しました。出力には内部設定を含むため Cloudflare の管理画面で確認してください。`);
  return result.stdout;
}

function savePreviousVersion(version) {
  const temporary = join(studio, `${rollbackFile}.${process.pid}`);
  try {
    writeFileSync(temporary, `${version}\n`, { mode: 0o600, flag: "wx" });
    renameSync(temporary, join(studio, rollbackFile));
  } finally { rmSync(temporary, { force: true }); }
}

function smokeRequest(settings, request = fetch) {
  async function getResponse(label, path, publicPage = false) {
    const origin = publicPage ? settings.smokePublicOrigin : settings.studioOrigin;
    const headers = { "Cache-Control": "no-cache" };
    if (!publicPage) Object.assign(headers, { "CF-Access-Client-Id": settings.clientId, "CF-Access-Client-Secret": settings.clientSecret });
    try {
      return await request(`${origin}${path}`, { signal: AbortSignal.timeout(12_000), headers, redirect: "error" });
    } catch (error) {
      if (error instanceof ReleaseError) throw error;
      throw new ReleaseError(`${label} へのリクエストが失敗しました。ネットワーク、Access の service token の期限とポリシー、リダイレクトを確認してください。`);
    }
  }
  async function get(label, path, mime, publicPage = false) {
    const response = await getResponse(label, path, publicPage);
    if (response.status !== 200) throw new ReleaseError(`${label} が HTTP ${response.status} を返しました。`);
    const type = response.headers.get("Content-Type")?.toLowerCase().split(";")[0];
    if (!mime.includes(type)) throw new ReleaseError(`${label} の Content-Type が正しくありません。`);
    return Buffer.from(await response.arrayBuffer());
  }
  return { get, getResponse };
}

async function smokeServiceAccess(settings, get, readRegisteredSite) {
  const capabilities = JSON.parse(await get("Studio 編集 API", `/api/edit/v1/sites/${settings.site}/capabilities`, ["application/json"]));
  if (capabilities?.siteId !== settings.site || !Array.isArray(capabilities.operations)
    || !capabilities.operations.some((operation) => operation?.id === "pages.read")) {
    throw new ReleaseError("Studio 編集 API で対象サイトの pages.read を確認できません。service token への委任を確認してください。");
  }
  const configuredSitePath = /^\/s\/[^/]+\//u.exec(settings.publicPath)?.[0] ?? "";
  const configuredSiteSlug = /^\/s\/([^/]+)\//u.exec(settings.publicPath)?.[1] ?? "";
  const registered = typeof readRegisteredSite === "function" ? await readRegisteredSite(settings.project, settings.site) : null;
  if (!configuredSiteSlug || registered?.slug !== configuredSiteSlug) {
    throw new ReleaseError("smoke の公開 path が対象サイトの登録済み slug と一致しません。");
  }
  const published = registered.hasPublicationManifest && registered.publishedPageCount > 0;
  if (!published && settings.publicPath !== configuredSitePath) {
    throw new ReleaseError("未公開サイトの smoke 公開 path にはサイト先頭の /s/<slug>/ を指定してください。");
  }
  return { published };
}

export async function smokeStudio(settings, assets, request = fetch, readRegisteredSite) {
  const { get, getResponse } = smokeRequest(settings, request);
  const { published } = await smokeServiceAccess(settings, get, readRegisteredSite);
  const scriptTypes = ["application/javascript", "text/javascript"];
  if (!(await get("Studio entry script", assets.entry, scriptTypes)).equals(assets.script)) throw new ReleaseError("Studio entry script が今回のビルドと一致しません。");
  if (!(await get("Dashboard の遅延読込 chunk", assets.chunkPath, scriptTypes)).equals(assets.chunk)) throw new ReleaseError("Dashboard の遅延読込 chunk が今回のビルドと一致しません。");
  if (published) {
    const page = await get("代表公開ページ", settings.publicPath, ["text/html"], true);
    if (!page.toString("utf8").includes(`<meta property="og:url" content="${settings.smokeCanonicalOrigin}${settings.publicPath}"`)) {
      throw new ReleaseError("代表公開ページの og:url が設定した canonical URL と一致しません。");
    }
  } else {
    const response = await getResponse("未公開サイトの公開 path", settings.publicPath, true);
    const headers = response.headers;
    await response.arrayBuffer();
    const policy = (headers.get("Content-Security-Policy") ?? "").split(";").map((directive) => directive.trim());
    if (response.status !== 404 || headers.get("Cache-Control") !== "no-store" || headers.get("X-Content-Type-Options") !== "nosniff"
      || !policy.includes("default-src 'none'") || !policy.includes("frame-ancestors 'none'")) {
      throw new ReleaseError("未公開サイトの公開 path が安全な404を返しません。");
    }
  }
}

async function release() {
  if (process.argv.length !== 2) throw new ReleaseError("studio:release には引数を渡さず、studio/README.md の環境変数を設定してください。");
  const settings = readReleaseSettings(process.env);
  const revision = currentGitRevision(), releaseVersion = workerReleaseVersion(revision);
  buildAndTest(settings);
  const assets = buildAssets();
  const directory = mkdtempSync(join(tmpdir(), "niho-studio-release-"));
  let deployStarted = false;
  try {
    const config = writeConfig(directory, settings);
    const wrangler = (...args) => runWrangler(config, settings, ...args);
    const readRegisteredSite = (project, site) => {
      const stdout = wrangler("対象サイトの登録済み slug と公開状態を確認", "d1", "execute", "DB", "--remote", "--json", "--command", registeredManagedSiteQuery(project, site));
      return registeredManagedSite(stdout);
    };
    const status = () => JSON.parse(wrangler("Worker の配備状況を確認", "deployments", "status", "--json"));
    const previous = status();
    const prior = previous.versions?.length === 1 && previous.versions[0];
    if (!uuid.test(previous.id) || !prior || prior.percentage !== 100 || !uuid.test(prior.version_id)) throw new ReleaseError("切り戻し先となる現在の単一 Worker version を確認できません。");
    const secrets = JSON.parse(wrangler("Worker secret の設定を確認", "secret", "list", "--format", "json"));
    for (const name of requiredSecrets) if (!secrets.some((secret) => secret.name === name)) throw new ReleaseError(`Worker secret ${name} を設定してください。`);

    console.log("Access の service token と対象サイトの権限を確認");
    await smokeServiceAccess(settings, smokeRequest(settings).get, readRegisteredSite);
    const list = () => pendingMigrations(wrangler("D1 の migration 状況を確認", "d1", "migrations", "list", "DB", "--remote"));
    const pending = list();
    if (pending.length) {
      console.log(`配備前に適用する migration は ${pending.length} 件です。`);
      wrangler("D1 の migration を適用", "d1", "migrations", "apply", "DB", "--remote", "--force");
      if (list().length) throw new ReleaseError("D1 に未適用の migration が残っています。");
    }

    if (status().id !== previous.id) throw new ReleaseError("配備前の確認後に Worker の配備が変更されました。対象を確認してください。");
    savePreviousVersion(prior.version_id);
    deployStarted = true;
    wrangler("Studio Worker を配備", "deploy", "--tag", releaseVersion.tag, "--message", releaseVersion.message);
    console.log("配備後の smoke を実行");
    for (let attempt = 1; ; attempt++) {
      try { await smokeStudio(settings, assets, fetch, readRegisteredSite); break; }
      catch (error) {
        if (attempt === 3) throw error;
        await wait(5_000);
      }
    }
    console.log(`配備タグ ${releaseVersion.tag} の Studio Worker 配備と smoke が完了しました。`);
  } catch (error) {
    console.error(error instanceof ReleaseError ? error.message : "Studio の配備処理で、想定外の応答またはエラーが発生しました。");
    if (deployStarted) {
      console.error("Cloudflare の配備履歴を確認し、この配備が有効なら保存した Worker version へ切り戻してください。D1 に適用した migration は残ります。");
      console.error(`npx wrangler rollback "$(cat studio/${rollbackFile})" --name ${workerName}`);
    }
    process.exitCode = 1;
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await release(); }
  catch (error) {
    console.error(error instanceof ReleaseError ? error.message : "Studio の配備準備でエラーが発生しました。");
    process.exitCode = 1;
  }
}
