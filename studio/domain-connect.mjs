import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { probePublicDomain } from "./domain-probe.mjs";
import { readPublicSitesProductionReleaseSettings, writePublicSitesProductionConfig } from "./public-sites-production-release.mjs";
import { ReleaseError, requireValue, runWrangler } from "./release-shared.mjs";

/**
 * Studio に登録済みの独自ドメインを、公開 Worker とフォームの Turnstile につなぐ管理者用コマンド（#967）。
 * `--apply` が無ければ、今の状態と予定を出すだけで何も変えない。
 *
 * Custom Domain は1件ずつ足す API を使う。`wrangler deploy` / `triggers deploy` は設定に無いドメインを外し、
 * 端末でない実行では既存の割当てと DNS record を確認なしで上書きするため使わない。
 */
const API = "https://api.cloudflare.com/client/v4";
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
/** Turnstile の無料枠で1つのウィジェットに登録できるホスト名の数。 */
const TURNSTILE_MAX_HOSTNAMES = 10;
/** 証明書の発行を待つ回数と間隔。 */
const READY_ATTEMPTS = 18;
const READY_INTERVAL_MILLISECONDS = 10_000;

export function parseDomainConnectArguments(args) {
  let values;
  try { ({ values } = parseArgs({ args, options: { hostname: { type: "string" }, apply: { type: "boolean", default: false } } })); }
  catch { throw new ReleaseError("使い方: npm run studio:domain:connect -- --hostname www.example.com [--apply]"); }
  const hostname = values.hostname?.toLowerCase() ?? "";
  if (hostname.length > 253 || !HOSTNAME.test(hostname)) throw new ReleaseError("--hostname にドメインを指定してください（例: www.example.com。https:// や / は付けません）。");
  return { hostname, apply: values.apply };
}

/** 失敗の内容はコードだけを出す。応答にはアカウントやウィジェットの秘密が含まれることがある。 */
export function cloudflareClient(token, request = fetch) {
  return async (step, path, init = {}) => {
    let payload;
    try {
      const response = await request(`${API}${path}`, { method: init.method ?? "GET", redirect: "error", signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}) });
      payload = await response.json();
    } catch { throw new ReleaseError(`${step}で Cloudflare に接続できませんでした。`); }
    if (payload?.success === true) return payload.result;
    const codes = Array.isArray(payload?.errors) ? payload.errors.map((error) => error?.code).filter(Number.isInteger) : [];
    if (codes.includes(100116)) throw new ReleaseError("このドメインは別の Worker が使っています。docs/site-domain-cutover-runbook.md の切替手順で移してください。");
    if (codes.includes(100117)) throw new ReleaseError("このドメインには既に DNS record があります。使っていないことを確かめて Cloudflare で削除してから、もう一度実行してください。");
    throw new ReleaseError(`${step}に失敗しました（Cloudflare のエラー: ${codes.join(", ") || "不明"}）。`);
  };
}

/** そのホスト名を含む、このアカウントで有効な zone のうち最も長いもの。 */
async function findZone(call, accountId, hostname) {
  const labels = hostname.split(".");
  for (let index = 0; index <= labels.length - 2; index++) {
    const name = labels.slice(index).join(".");
    const zones = await call("zone の確認", `/zones?${new URLSearchParams({ name, "account.id": accountId, status: "active" })}`);
    if (zones[0]) return zones[0];
  }
  throw new ReleaseError("このドメインは、公開 Worker と同じ Cloudflare アカウントで有効になっていません。先に Cloudflare へドメインを追加してください。");
}

const covers = (domain, hostname) => hostname === domain || hostname.endsWith(`.${domain}`);

/** 今の状態を読み、足すものを決める。書込みはしない。 */
export async function planDomainConnection(call, { accountId, workerName, siteKey, hostname, pathPrefixes }) {
  if (!pathPrefixes.length) throw new ReleaseError("このドメインは Studio のどのサイトにも登録されていません。先に「独自ドメイン」か site-public-save で保存してください。");
  // パスで公開するドメインを Custom Domain にすると、ドメイン全体が公開 Worker に向いて、ほかのページが消える。
  const root = pathPrefixes.includes("");
  let customDomain = { action: "skip" };
  if (root) {
    const zone = await findZone(call, accountId, hostname);
    const attached = (await call("Custom Domain の確認", `/accounts/${accountId}/workers/domains?${new URLSearchParams({ hostname })}`))
      .find((domain) => domain.hostname === hostname);
    if (attached && attached.service !== workerName) {
      throw new ReleaseError("このドメインは別の Worker が使っています。docs/site-domain-cutover-runbook.md の切替手順で移してください。");
    }
    customDomain = attached ? { action: "keep" } : { action: "add", zoneId: zone.id };
  }
  const widget = await call("Turnstile の確認", `/accounts/${accountId}/challenges/widgets/${siteKey}`);
  const registered = widget.domains.some((domain) => covers(domain, hostname));
  if (!registered && widget.domains.length >= TURNSTILE_MAX_HOSTNAMES) {
    throw new ReleaseError(`Turnstile のウィジェットに登録できるホスト名は ${TURNSTILE_MAX_HOSTNAMES} 件までです。使っていないホスト名を外してください。`);
  }
  return { customDomain, turnstile: registered ? { action: "keep" } : { action: "add", widget } };
}

/** 予定のうち `add` だけを実行する。Turnstile を先に足し、ドメインがつながった時点でフォームを使えるようにする。 */
export async function applyDomainConnection(call, { accountId, workerName, siteKey, hostname }, plan) {
  if (plan.turnstile.action === "add") {
    // PUT は設定全体の置き換えなので、今の値を送り返す。応答の secret は使わない。
    const { name, mode, domains, bot_fight_mode, clearance_level, ephemeral_id, offlabel } = plan.turnstile.widget;
    await call("Turnstile へのホスト名の追加", `/accounts/${accountId}/challenges/widgets/${siteKey}`, { method: "PUT",
      body: { name, mode, domains: [...domains, hostname], bot_fight_mode, clearance_level, ephemeral_id, offlabel } });
  }
  if (plan.customDomain.action === "add") {
    await call("Custom Domain の追加", `/accounts/${accountId}/workers/domains`, { method: "PUT",
      body: { hostname, service: workerName, environment: "production", zone_id: plan.customDomain.zoneId } });
  }
}

export function registeredPathPrefixes(stdout) {
  let rows;
  try { rows = JSON.parse(stdout)[0].results; } catch { rows = null; }
  if (!Array.isArray(rows) || !rows.every((row) => typeof row?.path_prefix === "string")) throw new ReleaseError("Studio のドメインの登録を読み取れませんでした。");
  return rows.map((row) => row.path_prefix);
}

export function domainReport(hostname, pathPrefix, { state, forms }, turnstileRegistered) {
  const target = `https://${hostname}${pathPrefix}`;
  if (state !== "connected") return `${target}: ${state === "unknown" ? "確認できませんでした" : "まだつながっていません"}`;
  return `${target}: 接続済み。フォームの送信: ${{ ready: turnstileRegistered ? "できます" : "Turnstile にホスト名を追加するとできます", not_configured: "公開 Worker のメールか Turnstile の secret が未設定です",
    blocked: "届きません（前段のサーバーが POST を通していません）" }[forms] ?? "確認できませんでした"}`;
}

async function connectDomain(args) {
  const { hostname, apply } = parseDomainConnectArguments(args);
  delete process.env.CLOUDFLARE_API_TOKEN;
  const settings = readPublicSitesProductionReleaseSettings(process.env);
  const siteKey = requireValue(process.env, "STUDIO_TURNSTILE_SITE_KEY", (value) => /^[0-9A-Za-z_-]{8,100}$/u.test(value));
  if ([settings.studioOrigin, settings.publicOrigin, settings.previewOrigin].some((origin) => new URL(origin).hostname === hostname)) {
    throw new ReleaseError("Studio と共有の公開 origin は、このコマンドの対象外です。");
  }
  const directory = mkdtempSync(join(tmpdir(), "niho-domain-connect-"));
  try {
    const config = writePublicSitesProductionConfig(directory, settings);
    // HOSTNAME の検査で英数字・`-`・`.` だけに限っている。
    const pathPrefixes = registeredPathPrefixes(runWrangler(config, settings, "Studio のドメインの登録を読取確認", "d1", "execute", "DB", "--remote", "--json",
      "--command", `SELECT path_prefix FROM managed_site_hosts WHERE hostname = '${hostname}' ORDER BY path_prefix`));
    const { token } = JSON.parse(runWrangler(config, settings, "Wrangler のログインを確認", "auth", "token", "--json"));
    const call = cloudflareClient(token);
    const target = { accountId: settings.accountId, workerName: settings.workerName, siteKey, hostname, pathPrefixes };
    const plan = await planDomainConnection(call, target);
    console.log(`Custom Domain: ${{ keep: "設定済み", add: "公開 Worker に追加します",
      skip: "追加しません（パスで公開するドメインです。今のサーバーから公開 Worker へ、GET と POST を転送してください）" }[plan.customDomain.action]}`);
    console.log(`Turnstile: ${{ keep: "登録済み", add: "ホスト名を追加します" }[plan.turnstile.action]}`);
    const pending = plan.customDomain.action === "add" || plan.turnstile.action === "add";
    if (pending && !apply) console.log("まだ何も変えていません。実行するには --apply を付けてください。");
    if (pending && apply) {
      await applyDomainConnection(call, target, plan);
      const after = await planDomainConnection(call, target);
      if (after.customDomain.action === "add" || after.turnstile.action === "add") throw new ReleaseError("追加した設定を Cloudflare から読み戻せませんでした。");
      console.log("Cloudflare の設定を追加し、読み戻して確かめました。");
    }
    const waiting = apply && plan.customDomain.action === "add";
    for (const pathPrefix of pathPrefixes) {
      let result = await probePublicDomain({ hostname, pathPrefix });
      if (waiting && result.state !== "connected") console.log("証明書の発行を待っています（最大3分）。");
      for (let attempt = 1; waiting && result.state !== "connected" && attempt < READY_ATTEMPTS; attempt++) {
        await wait(READY_INTERVAL_MILLISECONDS);
        result = await probePublicDomain({ hostname, pathPrefix });
      }
      console.log(domainReport(hostname, pathPrefix, result, apply || plan.turnstile.action === "keep"));
      if (waiting && result.state !== "connected") console.log("設定は済んでいます。しばらくしてから niho-edit --studio site-domain-status で確かめてください。");
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  connectDomain(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof ReleaseError ? error.message : "ドメインの接続に失敗しました。");
    process.exitCode = 1;
  });
}
