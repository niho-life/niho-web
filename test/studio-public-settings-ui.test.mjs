import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

// Studio 内サイトのプロジェクト設定「公開配信」（studio/managed-public-settings.tsx）を jsdom で動かす。
// 「検索に出さない」はサイトの SEO（サイト全体）とページ設定（ページごと）だけに置き、独自ドメインは公開前の確認中の
// 1行と「検索に出す」だけにすることを確かめる（#708）。値はすべて架空。
const ORIGIN = "https://studio.example.test";
const BASE = "/api/projects/project-demo/sites/site-demo/editor";

const bundleDirectory = mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../node_modules/.tmp-studio-public-settings-"));
after(() => rmSync(bundleDirectory, { recursive: true, force: true }));
const bundle = path.join(bundleDirectory, "public-settings.mjs");
await build({
  entryPoints: [fileURLToPath(new URL("../studio/managed-public-settings.tsx", import.meta.url))],
  bundle: true, external: ["react", "react/jsx-runtime", "react-dom", "react-dom/client"], format: "esm", platform: "node", target: "node22", outfile: bundle, logLevel: "silent",
  define: { "process.env.NODE_ENV": '"production"' }
});

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: `${ORIGIN}/projects/project-demo/sites/site-demo`, pretendToBeVisual: true });
for (const key of ["window", "document", "navigator", "location", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLSelectElement", "Element", "Node", "Event", "MouseEvent", "KeyboardEvent", "FocusEvent"]) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ManagedPublicSettings } = await import(pathToFileURL(bundle).href);

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const byText = (selector, text) => [...document.querySelectorAll(selector)].find((node) => node.textContent.replace(/\s+/gu, " ").trim() === text);

function fakeApi(t, domain, { origins = { frameOrigins: [], resourceOrigins: [] }, styles = () => json({ draft: { styles: {} } }),
  connection = () => json({ state: "connected", forms: "ready" }) } = {}) {
  const posts = [], policyPosts = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const target = String(url).replace(ORIGIN, ""), method = init.method ?? "GET";
    if (method === "POST" && target === `${BASE}/public-domain`) {
      const body = JSON.parse(init.body);
      posts.push(body);
      domain = { domain: body.domain, pathPrefix: body.pathPrefix, noindex: body.noindex, version: `domain-v${posts.length + 1}` };
      return json(domain);
    }
    if (method === "POST" && target === `${BASE}/public-settings`) {
      const body = JSON.parse(init.body);
      policyPosts.push(body);
      origins = body.settings;
      return json({ version: `policy-v${policyPosts.length + 1}`, settings: origins });
    }
    if (method !== "GET") return json({ error: "method_not_allowed" }, 405);
    if (target === "/api/edit/v1/sites/site-demo/operations/site.styles.read") return styles();
    if (target === `${BASE}/public-settings`) return json({ version: "policy-v1", settings: origins });
    if (target === `${BASE}/seo-settings`) return json({ version: "seo-v1", settings: { siteName: null, description: null, defaultOgImage: null, favicon: null,
      verificationTags: [], organization: null, robotsPolicy: "index", ga4MeasurementId: null } });
    if (target === `${BASE}/public-domain`) return json(domain);
    if (target === `${BASE}/public-domain-status`) return connection();
    if (target === `${BASE}/redirects`) return json({ version: "redirects-v1", redirects: [] });
    return json({ error: "not_found" }, 404);
  });
  return Object.assign(posts, { policyPosts });
}

async function render(t, domain, options) {
  const posts = fakeApi(t, domain, options);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(ManagedPublicSettings, { project: { id: "project-demo", name: "架空", site: { id: "site-demo", name: "架空のサイト", domains: [] } }, expire: () => {} })));
  const deadline = Date.now() + 5000;
  while (!container.querySelector('select') && Date.now() < deadline) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }
  assert.ok(container.querySelector('select'), `公開設定の読み込みに失敗しました: ${container.textContent}`);
  await flush();
  return { posts, container, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}

test("「検索に出さない」はサイトの SEO にだけ置き、独自ドメインは公開前の確認中の1行と「検索に出す」にする（#708）", async (t) => {
  const app = await render(t, { domain: "www.example.test", pathPrefix: "", noindex: true, version: "domain-v1" });
  const confirmed = [];
  t.mock.method(window, "confirm", (message) => { confirmed.push(message); return true; });
  try {
    assert.equal([...document.querySelectorAll('input[type="checkbox"]')].some((node) => node.closest("label")?.textContent.includes("検索エンジンに表示しない")), false,
      "独自ドメインに「検索エンジンに表示しない」のチェックを置かない");
    const select = [...document.querySelectorAll("label")].find((label) => label.textContent.startsWith("検索エンジン（サイト全体）"))?.querySelector("select");
    assert.deepEqual([...select.options].map((option) => option.textContent), ["検索に出す", "検索に出さない"], "サイト全体の検索の設定は1か所");
    const state = document.querySelector(".studio-domain-state");
    assert.match(state.textContent, /www\.example\.test は公開前の確認中で、検索エンジンには出していません。/u);
    await act(async () => byText(".studio-domain-state button", "検索に出す").click());
    await flush();
    assert.equal(confirmed.length, 1);
    assert.deepEqual(app.posts.at(-1), { expectedVersion: "domain-v1", domain: "www.example.test", pathPrefix: "", noindex: false });
    assert.equal(document.querySelector(".studio-domain-state"), null, "検索に出したら、確認中の1行は消える");
  } finally { await app.cleanup(); }
});

test("新しい独自ドメインは公開前の確認中（検索に出さない）から始める（#708）", async (t) => {
  const app = await render(t, { domain: "www.example.test", pathPrefix: "", noindex: false, version: "domain-v1" });
  try {
    assert.equal(document.querySelector(".studio-domain-state"), null, "検索に出しているドメインには何も出さない");
    const input = () => document.querySelector('input[placeholder="www.example.com"]');
    const submit = async (value) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input(), value);
        input().dispatchEvent(new window.Event("input", { bubbles: true }));
      });
      await act(async () => input().closest("form").requestSubmit());
      await flush();
    };
    await submit("WWW.Example.TEST");
    assert.deepEqual(app.posts.at(-1), { expectedVersion: "domain-v1", domain: "WWW.Example.TEST", pathPrefix: "", noindex: false },
      "大文字で打ち直しただけの同じドメインは、検索に出したまま（サーバーは小文字にして保存する）");
    const pathInput = document.querySelector('input[placeholder="/guides"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(pathInput, "/guides");
      pathInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await submit("new.example.test");
    assert.deepEqual(app.posts.at(-1), { expectedVersion: "domain-v2", domain: "new.example.test", pathPrefix: "/guides", noindex: true });
    assert.match(document.querySelector(".studio-domain-state").textContent, /new\.example\.test は公開前の確認中/u);
  } finally { await app.cleanup(); }
});

test("独自ドメインの接続状態を1行で出し、つながっていないときだけ確認し直せる（#967）", async (t) => {
  const saved = { domain: "www.example.test", pathPrefix: "/guides", noindex: false, version: "domain-v1" };
  const line = () => document.querySelector(".studio-domain-connection");
  const forms = { frameOrigins: [], resourceOrigins: [], forms: { notifyEmails: ["info@example.test"] } };
  let answer = { state: "not_connected", forms: null };
  const waiting = await render(t, saved, { connection: () => json(answer) });
  try {
    assert.match(line().textContent, /^www\.example\.test\/guides：まだつながっていません。管理者に接続を依頼してください。/u);
    answer = { state: "connected", forms: "ready" };
    await act(async () => byText(".studio-domain-connection button", "もう一度確認").click());
    await flush();
    assert.equal(line().textContent, "www.example.test/guides：接続済みです。", "接続済みなら確認し直すボタンは出さない");
  } finally { await waiting.cleanup(); }

  for (const [connection, origins, expected] of [
    [() => json({ state: "connected", forms: "blocked" }), forms, /接続済みですが、このドメインではフォームを送信できません。/u],
    [() => json({ state: "connected", forms: "blocked" }), undefined, /：接続済みです。$/u],
    [() => json({ state: "unknown", forms: null }), undefined, /接続を確認できませんでした。もう一度確認$/u],
    [() => json({ error: "not_found" }, 404), undefined, /接続を確認できませんでした。もう一度確認$/u]
  ]) {
    t.mock.restoreAll();
    const app = await render(t, saved, { connection, ...(origins ? { origins } : {}) });
    try { assert.match(line().textContent, expected); } finally { await app.cleanup(); }
  }
  t.mock.restoreAll();
  const none = await render(t, DOMAIN);
  try { assert.equal(line(), null, "独自ドメインが無ければ何も出さない"); } finally { await none.cleanup(); }
});

const DOMAIN = { domain: null, pathPrefix: "", noindex: true, version: "domain-v1" };
const SCRIPT = { name: "enhance", sha256: "a".repeat(64), bytes: 1234, pages: ["home"] };

test("JavaScript の読込先・通信先は GUI に出さず、埋め込みの保存では保存済みの値を送り返す", async (t) => {
  const app = await render(t, DOMAIN, { origins: { frameOrigins: [], resourceOrigins: ["https://media.example.test"],
    scriptOrigins: ["https://scripts.example.test"], connectOrigins: ["https://api.example.test"] } });
  try {
    const labels = [...app.container.querySelectorAll("label")].map((label) => label.textContent);
    assert.equal(labels.some((label) => label.includes("JavaScript")), false, "JavaScript の欄は CLI だけで編集する");
    assert.equal(app.container.querySelector('[aria-label="登録済みの JavaScript"]'), null, "スクリプトが無いサイトには節を出さない");
    assert.doesNotMatch(app.container.textContent, /JavaScript/u, "「登録されていません。」の節も出さない");
    const frames = app.container.querySelector('textarea[placeholder="https://www.youtube-nocookie.com"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(frames, "https://www.youtube-nocookie.com");
      frames.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await act(async () => app.container.querySelector('[aria-label="埋め込みと画像のサイトを保存"]').click());
    await flush();
    assert.deepEqual(app.posts.policyPosts.map(({ settings }) => settings), [{ frameOrigins: ["https://www.youtube-nocookie.com"],
      resourceOrigins: ["https://media.example.test"], scriptOrigins: ["https://scripts.example.test"], connectOrigins: ["https://api.example.test"] }]);
    await act(async () => app.container.querySelector('[aria-label="フォームの通知先を保存"]').click());
    await flush();
    assert.deepEqual(app.posts.policyPosts.at(-1).settings.scriptOrigins, ["https://scripts.example.test"], "通知先の保存でも消さない");
    assert.deepEqual(app.posts.policyPosts.at(-1).settings.connectOrigins, ["https://api.example.test"]);
  } finally { await app.cleanup(); }
});

test("登録済みの JavaScript は、あるときだけ一覧と許可している外部 origin を読み取りで出す", async (t) => {
  const app = await render(t, DOMAIN, { origins: { frameOrigins: [], resourceOrigins: [], scriptOrigins: ["https://scripts.example.test"], connectOrigins: [] },
    styles: () => json({ draft: { styles: { scripts: [SCRIPT] } } }) });
  try {
    const section = app.container.querySelector('[aria-label="登録済みの JavaScript"]');
    assert.ok(section);
    assert.match(section.textContent, /enhance — 1,234 bytes — home/u);
    assert.match(section.textContent, /読み込みを許可しているサイト: https:\/\/scripts\.example\.test/u);
    assert.doesNotMatch(section.textContent, /通信を許可しているサイト/u, "許可が無い欄は出さない");
    assert.equal(section.querySelector("input, textarea, button"), null, "読み取りだけ");
  } finally { await app.cleanup(); }
});

test("スタイルを読めなくても、ドメイン・SEO・フォームなどの設定は読み込める", async (t) => {
  const app = await render(t, DOMAIN, { styles: () => json({ error: "unavailable" }, 503) });
  try {
    assert.doesNotMatch(app.container.textContent, /読み込めませんでした/u);
    assert.ok(app.container.querySelector('[aria-label="独自ドメインを保存"]'));
    assert.ok(app.container.querySelector('[aria-label="フォームの通知先を保存"]'));
    assert.ok(app.container.querySelector('[aria-label="SEO の設定を保存"]'));
    assert.equal(app.container.querySelector('[aria-label="登録済みの JavaScript"]'), null);
  } finally { await app.cleanup(); }
});

test("地図の配信元は公開設定で替え、空欄は既定に戻す値として送る（#969）", async (t) => {
  const app = await render(t, { domain: null, pathPrefix: "", noindex: true, version: "domain-v1" });
  try {
    const input = (placeholder) => document.querySelector(`input[placeholder="${placeholder}"]`);
    const type = async (element, value) => act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(element, value);
      element.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    const submit = async () => {
      await act(async () => document.querySelector('button[aria-label="地図の配信元を保存"]').closest("form").requestSubmit());
      await flush();
    };
    await type(input("https://tiles.example.com/{z}/{x}/{y}.png"), " https://tiles.example.test/{z}/{x}/{y}.png ");
    await type(input("地図データ © 配信元"), "架空の地図");
    await submit();
    assert.deepEqual(app.posts.policyPosts.at(-1).settings, { frameOrigins: [], resourceOrigins: [], scriptOrigins: [], connectOrigins: [],
      map: { tileUrl: "https://tiles.example.test/{z}/{x}/{y}.png", attribution: "架空の地図", attributionUrl: null } });
    await type(input("https://tiles.example.com/{z}/{x}/{y}.png"), "");
    await type(input("地図データ © 配信元"), "");
    await submit();
    assert.deepEqual(app.posts.policyPosts.at(-1).settings.map, { tileUrl: null, attribution: null, attributionUrl: null });
  } finally { await app.cleanup(); }
});
