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

function fakeApi(t, domain) {
  const posts = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const target = String(url).replace(ORIGIN, ""), method = init.method ?? "GET";
    if (method === "POST" && target === `${BASE}/public-domain`) {
      const body = JSON.parse(init.body);
      posts.push(body);
      domain = { domain: body.domain, pathPrefix: body.pathPrefix, noindex: body.noindex, version: `domain-v${posts.length + 1}` };
      return json(domain);
    }
    if (method !== "GET") return json({ error: "method_not_allowed" }, 405);
    if (target === "/api/edit/v1/sites/site-demo/operations/site.styles.read") return json({ draft: { styles: {} } });
    if (target === `${BASE}/public-settings`) return json({ version: "policy-v1", settings: { frameOrigins: [], resourceOrigins: [] } });
    if (target === `${BASE}/seo-settings`) return json({ version: "seo-v1", settings: { siteName: null, description: null, defaultOgImage: null, favicon: null,
      verificationTags: [], organization: null, robotsPolicy: "index", ga4MeasurementId: null } });
    if (target === `${BASE}/public-domain`) return json(domain);
    if (target === `${BASE}/redirects`) return json({ version: "redirects-v1", redirects: [] });
    return json({ error: "not_found" }, 404);
  });
  return posts;
}

async function render(t, domain) {
  const posts = fakeApi(t, domain);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(ManagedPublicSettings, { project: { id: "project-demo", name: "架空", site: { id: "site-demo", name: "架空のサイト", domains: [] } }, expire: () => {} })));
  const deadline = Date.now() + 5000;
  while (!container.querySelector('select') && Date.now() < deadline) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }
  assert.ok(container.querySelector('select'), `公開設定の読み込みに失敗しました: ${container.textContent}`);
  return { posts, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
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
