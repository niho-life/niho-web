import assert from "node:assert/strict";
import { test } from "node:test";
import { applyDomainConnection, cloudflareClient, domainReport, parseDomainConnectArguments, planDomainConnection, registeredPathPrefixes } from "../studio/domain-connect.mjs";
import { probePublicDomain } from "../studio/domain-probe.mjs";

// 独自ドメインの接続の確認と、管理者用の接続コマンド（#967）。値はすべて架空。
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
const PAGE = () => json({ error: "method_not_allowed" }, 405), READY = () => json({ error: "invalid_request" }, 400);

test("公開 Worker の応答だけを接続済みとし、フォームの送信が届くかを分けて返す", async () => {
  const probe = (page, form = READY) => probePublicDomain({ hostname: "www.example.test", pathPrefix: "/guides" }, async (_url, init) => (init.method === "GET" ? page : form)());
  const fail = () => { throw new TypeError("network"); };
  assert.deepEqual(await probe(PAGE), { state: "connected", forms: "ready" });
  assert.deepEqual(await probe(PAGE, () => json({ error: "forms_not_configured" }, 503)), { state: "connected", forms: "not_configured" });
  assert.deepEqual(await probe(PAGE, () => new Response("Method Not Allowed", { status: 405 })), { state: "connected", forms: "blocked" });
  assert.deepEqual(await probe(PAGE, fail), { state: "connected", forms: null });
  for (const other of [() => new Response("<html>", { status: 200, headers: { "Content-Type": "text/html" } }), () => new Response(null, { status: 302 }),
    () => new Response("Method Not Allowed", { status: 405 }), () => json({ error: "method_not_allowed", padding: "x".repeat(2000) }, 405),
    () => new Response("error code: 1016", { status: 530 })]) assert.deepEqual(await probe(other), { state: "not_connected", forms: null });
  for (const temporary of [fail, () => new Response("", { status: 522 })]) assert.deepEqual(await probe(temporary), { state: "unknown", forms: null });

  const seen = [];
  await probePublicDomain({ hostname: "www.example.test", pathPrefix: "/guides" }, async (url, init) => { seen.push([url, init.method, init.redirect, init.headers.Origin, init.body]); return PAGE(); });
  const url = "https://www.example.test/guides/_niho/forms/submit";
  assert.deepEqual(seen, [[url, "GET", "manual", undefined, undefined], [url, "POST", "manual", "https://www.example.test", "{}"]]);
});

const target = { accountId: "account", workerName: "public-sites", siteKey: "site-key", hostname: "www.example.test", pathPrefixes: [""] };
const WIDGET = { name: "forms", mode: "managed", domains: ["sites.example"], bot_fight_mode: false, clearance_level: "no_clearance", offlabel: false, secret: "widget-secret" };

/** 必要な Cloudflare API だけを持つ偽物。書込みは writes に残し、読み戻しに反映する。 */
function cloudflare({ attached = [], widget = WIDGET, zones = ["example.test"], attachError } = {}) {
  const writes = [], state = { attached: [...attached], widget: structuredClone(widget) };
  const call = cloudflareClient("oauth-token", async (input, init) => {
    const url = new URL(input), path = url.pathname.replace("/client/v4", ""), ok = (result) => json({ success: true, errors: [], result });
    assert.equal(init.headers.Authorization, "Bearer oauth-token");
    if (init.method === "PUT") {
      const body = JSON.parse(init.body);
      writes.push([path, body]);
      if (path.endsWith("/workers/domains")) {
        if (attachError) return json({ success: false, errors: [{ code: attachError, message: "secret detail" }], result: null }, 409);
        state.attached.push({ hostname: body.hostname, service: body.service });
      } else state.widget = { ...state.widget, ...body };
      return ok({});
    }
    if (path === "/zones") return ok(zones.filter((name) => name === url.searchParams.get("name")).map((name) => ({ id: `zone-${name}`, name })));
    if (path === "/accounts/account/workers/domains") return ok(state.attached);
    if (path === "/accounts/account/challenges/widgets/site-key") return ok(state.widget);
    return json({ success: false, errors: [{ code: 7003 }] }, 404);
  });
  return { call, writes };
}

test("予定を立てるだけでは何も変えず、実行すると足りないものだけを足して読み戻せる", async () => {
  const { call, writes } = cloudflare();
  const plan = await planDomainConnection(call, target);
  assert.deepEqual([plan.customDomain, plan.turnstile.action], [{ action: "add", zoneId: "zone-example.test" }, "add"]);
  assert.deepEqual(writes, []);
  await applyDomainConnection(call, target, plan);
  assert.deepEqual(writes, [
    ["/accounts/account/challenges/widgets/site-key", { name: "forms", mode: "managed", domains: ["sites.example", "www.example.test"], bot_fight_mode: false, clearance_level: "no_clearance", offlabel: false }],
    ["/accounts/account/workers/domains", { hostname: "www.example.test", service: "public-sites", environment: "production", zone_id: "zone-example.test" }]
  ], "既存のホスト名を残し、上書きの指定も secret も送らない");
  const after = await planDomainConnection(call, target);
  assert.deepEqual([after.customDomain.action, after.turnstile.action], ["keep", "keep"]);
  await applyDomainConnection(call, target, after);
  assert.equal(writes.length, 2, "つながっているドメインには書き込まない");
});

test("パスで公開するドメインは、ドメイン全体を公開 Worker に向けない", async () => {
  const { call, writes } = cloudflare({ attached: [{ hostname: "www.example.test", service: "main-app" }], zones: [] });
  const plan = await planDomainConnection(call, { ...target, pathPrefixes: ["/guides"] });
  assert.deepEqual([plan.customDomain.action, plan.turnstile.action], ["skip", "add"]);
  await applyDomainConnection(call, target, plan);
  assert.deepEqual(writes.map(([path]) => path), ["/accounts/account/challenges/widgets/site-key"]);
});

test("未登録・別の Worker・アカウント外・上限超過・既存の DNS では止める", async () => {
  const refuse = async (options, message, override = {}) => {
    const { call, writes } = cloudflare(options);
    await assert.rejects(planDomainConnection(call, { ...target, ...override }), message);
    assert.deepEqual(writes, []);
  };
  await refuse({}, /どのサイトにも登録されていません/u, { pathPrefixes: [] });
  await refuse({ attached: [{ hostname: "www.example.test", service: "main-app" }] }, /別の Worker が使っています/u);
  await refuse({ zones: [] }, /同じ Cloudflare アカウントで有効になっていません/u);
  await refuse({ widget: { ...WIDGET, domains: Array.from({ length: 10 }, (_, index) => `site-${index}.example`) } }, /10 件まで/u);
  assert.equal((await planDomainConnection(cloudflare({ widget: { ...WIDGET, domains: ["example.test"] } }).call, target)).turnstile.action, "keep", "親のドメインの登録で足りる");
  for (const [attachError, message] of [[100116, /別の Worker/u], [100117, /既に DNS record があります/u], [9999, /^Custom Domain の追加に失敗しました（Cloudflare のエラー: 9999）。$/u]]) {
    const { call } = cloudflare({ attachError });
    await assert.rejects(applyDomainConnection(call, target, await planDomainConnection(call, target)), (error) => message.test(error.message) && !error.message.includes("secret detail"));
  }
});

test("引数・登録の読取り・結果の文を確かめる", () => {
  assert.deepEqual(parseDomainConnectArguments(["--hostname", "WWW.Example.test"]), { hostname: "www.example.test", apply: false });
  assert.deepEqual(parseDomainConnectArguments(["--hostname", "www.example.test", "--apply"]), { hostname: "www.example.test", apply: true });
  for (const args of [[], ["--hostname", "https://www.example.test"], ["--hostname", "x' OR '1'='1"], ["--hostname", "localhost"], ["--force"]]) assert.throws(() => parseDomainConnectArguments(args));
  assert.deepEqual(registeredPathPrefixes(JSON.stringify([{ results: [{ path_prefix: "" }], success: true }])), [""]);
  for (const stdout of ["", "{}", JSON.stringify([{ results: [{}] }])]) assert.throws(() => registeredPathPrefixes(stdout), /読み取れませんでした/u);
  const ready = { state: "connected", forms: "ready" };
  assert.match(domainReport("www.example.test", "/guides", ready, true), /^https:\/\/www\.example\.test\/guides: 接続済み。フォームの送信: できます$/u);
  assert.match(domainReport("www.example.test", "", ready, false), /Turnstile にホスト名を追加するとできます/u);
  assert.match(domainReport("www.example.test", "", { state: "not_connected", forms: null }, true), /まだつながっていません$/u);
});
