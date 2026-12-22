import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

// Studio 内サイトの編集画面の右上の「公開」（studio/managed-editor.tsx の ManagedPublicationPanel）を jsdom で動かす（#528）。
// 押すと未公開の変更の一覧と「公開する」を出し、確定でサイトの公開（site.publish）を1回呼ぶ。値はすべて架空。
const ORIGIN = "https://studio.example.test";
const OPERATIONS = "/api/edit/v1/sites/site-demo/operations";
const CATALOG = "/api/projects/project-demo/sites/site-demo/editor/catalog";

const bundleDirectory = mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../node_modules/.tmp-studio-publication-panel-"));
after(() => rmSync(bundleDirectory, { recursive: true, force: true }));
const bundle = path.join(bundleDirectory, "managed-editor.mjs");
await build({
  entryPoints: [fileURLToPath(new URL("../studio/managed-editor.tsx", import.meta.url))],
  bundle: true, external: ["react", "react/jsx-runtime", "react-dom", "react-dom/client"], format: "esm", platform: "node", target: "node22", outfile: bundle, logLevel: "silent",
  define: { "process.env.NODE_ENV": '"production"' }
});

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: `${ORIGIN}/projects/project-demo/sites/site-demo/editor`, pretendToBeVisual: true });
for (const key of ["window", "document", "navigator", "location", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLSelectElement", "HTMLDetailsElement",
  "Element", "Node", "Event", "MouseEvent", "KeyboardEvent", "FocusEvent", "PointerEvent"]) {
  Object.defineProperty(globalThis, key, { value: dom.window[key] ?? dom.window.MouseEvent, configurable: true, writable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ManagedPublicationPanel } = await import(pathToFileURL(bundle).href);

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const changes = { version: "changes-v1", changes: [
  { kind: "page", target: { siteId: "site-demo", pageId: "about", locale: "ja" }, title: "会社案内", path: "/company", reason: "path" },
  { kind: "shared", id: "redirects", label: "転送", appliesToAllPages: true }
] };

function fakeApi(t, server) {
  const posts = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const target = String(url).replace(ORIGIN, ""), method = init.method ?? "GET";
    if (method === "GET" && target === `${OPERATIONS}/site.publication-changes`) return json(server.published ? { version: "changes-v9", changes: [] } : server.changes);
    if (method === "GET" && target === `${OPERATIONS}/site.publication-history`) return json({ currentReleaseId: null, releases: [] });
    if (method === "GET" && target === CATALOG) return json({ pages: [{ path: "/company", title: "会社案内" }] });
    if (method === "POST" && target === `${OPERATIONS}/site.publish`) {
      const body = JSON.parse(init.body);
      posts.push(body);
      if (body.expectedVersion !== server.changes.version) return json({ error: "version_conflict" }, 409);
      if (server.publishWait) await server.publishWait;
      server.published = true;
      return json({ status: "released", urls: ["https://sites.example.test/s/demo/company"], elapsedMs: 12, warnings: [] });
    }
    if (method === "POST" && target === `${OPERATIONS}/site.publication-preview`) {
      posts.push({ preview: JSON.parse(init.body) });
      if (server.previewWait) await server.previewWait;
      return json({ url: "https://draft.example.test/publication/demo/id/company?token=fixture", expiresAt: "2030-01-01T00:00:00.000Z",
        affectedUrls: ["https://sites.example.test/s/demo/company"], warnings: [{ code: "missing-description", message: "説明文がありません。" }] });
    }
    return json({ error: "not_found" }, 404);
  });
  return posts;
}

async function render(t, hold, initialChanges = changes) {
  const server = { changes: initialChanges, published: false };
  const posts = fakeApi(t, server);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const props = { siteId: "site-demo", catalogPath: CATALOG, writes: new EventTarget(), currentTarget: { pageId: "about", locale: "ja" }, ...(hold ? { hold } : {}) };
  await act(async () => root.render(createElement(ManagedPublicationPanel, props)));
  for (let attempt = 0; attempt < 10 && !container.querySelector(".studio-publication-mark"); attempt++) await flush();
  const open = async () => {
    const details = container.querySelector("details.studio-publication-panel");
    details.open = true;
    await act(async () => details.dispatchEvent(new window.Event("toggle")));
    await flush();
  };
  return { container, posts, open, server,
    changeTarget: async (currentTarget) => { await act(async () => root.render(createElement(ManagedPublicationPanel, { ...props, currentTarget }))); await flush(); },
    cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}

test("the top-right 公開 selects the current page by default and can publish all listed changes", async (t) => {
  const app = await render(t);
  try {
    const summary = app.container.querySelector("summary");
    assert.equal(summary.textContent, "公開2", "the button shows a mark with the number of unpublished changes");
    assert.equal(summary.getAttribute("aria-label"), "公開（未公開の変更 2件）");
    await app.open();
    const list = app.container.querySelector('[aria-label="未公開の変更"]');
    assert.deepEqual([...list.querySelectorAll("li")].map((item) => item.textContent), ["会社案内/company・日本語・URL を変更", "転送全ページに反映"]);
    assert.doesNotMatch(app.container.textContent, /CMS の項目は/u, "no standing note about CMS items");
    let confirm = [...app.container.querySelectorAll("button")].find((button) => button.textContent === "選択した1件を公開");
    assert.ok(confirm);
    assert.equal(confirm.disabled, false);
    const all = [...app.container.querySelectorAll('input[type="checkbox"]')].find((input) => input.parentElement.textContent.includes("すべて選択"));
    await act(async () => { all.click(); });
    confirm = [...app.container.querySelectorAll("button")].find((button) => button.textContent === "選択した2件を公開");
    assert.deepEqual(app.posts, [], "opening the list does not publish");
    await act(async () => confirm.click());
    for (let attempt = 0; attempt < 10 && !app.posts.length; attempt++) await flush();
    await flush();
    assert.deepEqual(app.posts, [{ expectedVersion: "changes-v1", scope: "selection", pages: [{ pageId: "about", locale: "ja" }], shared: ["redirects"] }]);
    assert.match(app.container.querySelector('[role="status"]').textContent, /2件の変更を公開しました。/u);
    assert.equal(app.container.querySelector(".studio-publication-mark"), null, "the mark goes away when nothing is left unpublished");
  } finally { await app.cleanup(); }
});

test("the top-right 公開 waits until the editor has saved its changes (#528)", async (t) => {
  const app = await render(t, "保存が終わってから公開してください。");
  try {
    await app.open();
    const confirm = [...app.container.querySelectorAll("button")].find((button) => button.textContent.includes("件を公開"));
    assert.equal(confirm.disabled, true);
    assert.match(app.container.textContent, /保存が終わってから公開してください。/u);
    await act(async () => confirm.click());
    await flush();
    assert.deepEqual(app.posts, []);
  } finally { await app.cleanup(); }
});

test("公開の応答を待つ間は処理中と経過時間を示し、成功後に結果を表示する", async (t) => {
  const app = await render(t);
  let complete;
  app.server.publishWait = new Promise((resolve) => { complete = resolve; });
  try {
    await app.open();
    const confirm = [...app.container.querySelectorAll("button")].find((button) => button.textContent === "選択した1件を公開");
    await act(async () => confirm.click());
    assert.match(app.container.querySelector('[role="status"]').textContent, /公開ページを準備しています/u);
    assert.ok(app.container.querySelector("progress:not([value])"), "the server has not reported a completion percentage");
    assert.match(app.container.textContent, /経過時間 \d+ 秒/u);
    assert.equal(confirm.disabled, true);
    await act(async () => { complete(); await Promise.resolve(); });
    await flush();
    assert.equal(app.container.querySelector("progress"), null);
    assert.match(app.container.querySelector('[role="status"]').textContent, /1件の変更を公開しました。/u);
    assert.match(app.container.textContent, /公開したページ（1件・[\d.]+秒）/u);
  } finally { complete(); await app.cleanup(); }
});

test("the top-right 公開 shows the read-only reason the editor holds it with (#528)", async (t) => {
  const reason = "このページは別の人が編集中のため、読み取り専用です。";
  const app = await render(t, reason);
  try {
    await app.open();
    const confirm = [...app.container.querySelectorAll("button")].find((button) => button.textContent.includes("件を公開"));
    assert.equal(confirm.disabled, true);
    assert.equal(app.container.querySelector(".studio-publication-hold").textContent, reason);
  } finally { await app.cleanup(); }
});

test("selection preview uses the same selection, zero selection disables actions, and changing it removes the old link", async (t) => {
  const app = await render(t);
  try {
    await app.open();
    const preview = [...app.container.querySelectorAll("button")].find((button) => button.textContent === "選択内容をプレビュー");
    await act(async () => preview.click());
    for (let attempt = 0; attempt < 10 && !app.posts.length; attempt++) await flush();
    await flush();
    assert.deepEqual(app.posts, [{ preview: { expectedVersion: "changes-v1", scope: "selection", pages: [{ pageId: "about", locale: "ja" }], shared: [] } }]);
    const link = app.container.querySelector(".studio-publication-preview-link a");
    assert.equal(link.target, "_blank");
    assert.match(link.href, /^https:\/\/draft\.example\.test\//u);
    const impact = app.container.querySelector(".studio-publication-preview-link details");
    assert.match(impact.querySelector("summary").textContent, /反映するURL（1件）/u);
    assert.match(impact.textContent, /会社案内/u);
    assert.match(impact.textContent, /説明文がありません/u);
    const about = app.container.querySelector('.studio-publication-changes input[type="checkbox"]');
    await act(async () => about.click());
    assert.equal(app.container.querySelector(".studio-publication-preview-link"), null);
    assert.doesNotMatch(app.container.textContent, /プレビューを作成しました/u);
    assert.equal(preview.disabled, true);
    assert.equal([...app.container.querySelectorAll("button")].find((button) => button.textContent === "選択した0件を公開").disabled, true);
  } finally { await app.cleanup(); }
});

test("the publication list opens below the 公開 button and fits a 390px screen (#528)", () => {
  const css = readFileSync(new URL("../studio/public/studio.css", import.meta.url), "utf8");
  const rule = css.match(/\.studio-publication-panel\.is-publish \.studio-publication-popover\{([^}]*)\}/u)?.[1] ?? "";
  // ボタンは上端から 30〜60px。一覧はその下端より下から出す（重ならない）。
  const top = Number(/(?:^|;)top:(\d+)px/u.exec(rule)?.[1]);
  assert.ok(top >= 60, `top ${top}px is below the button`);
  assert.match(rule, /position:fixed/u);
  // 390px でも左右に収まり、縦は画面の下で切れない。
  assert.match(rule, /width:min\(320px,calc\(100vw - 32px\)\)/u);
  assert.match(rule, /right:8px/u);
  assert.ok(Math.min(320, 390 - 32) + 8 <= 390);
  assert.match(rule, new RegExp(`max-height:min\\(70dvh,calc\\(100dvh - ${top + 8}px\\)\\)`, "u"));
});

test("the top-right 公開 publishes only the list it showed, and re-reads the list when another change arrived (#528)", async (t) => {
  const app = await render(t);
  try {
    await app.open();
    // 一覧を見せた後に、ほかの編集者が保存して一覧が変わった。
    app.server.changes = { version: "changes-v2", changes: [...changes.changes,
      { kind: "page", target: { siteId: "site-demo", pageId: "home", locale: "ja" }, title: "ホーム", path: "/", reason: "draft" }] };
    const confirm = [...app.container.querySelectorAll("button")].find((button) => button.textContent === "選択した1件を公開");
    await act(async () => confirm.click());
    for (let attempt = 0; attempt < 10 && !app.container.querySelector('[role="status"]'); attempt++) await flush();
    await flush();
    assert.deepEqual(app.posts, [{ expectedVersion: "changes-v1", scope: "selection", pages: [{ pageId: "about", locale: "ja" }], shared: [] }]);
    assert.match(app.container.querySelector('[role="status"]').textContent, /一覧が更新されました/u);
    assert.ok([...app.container.querySelectorAll("button")].some((button) => button.textContent === "選択した1件を公開"), "existing selections remain and newly arrived changes are not selected");
  } finally { await app.cleanup(); }
});


test("保存済みの変更が初めて届いたら開いているページを選び、ページ移動では選択を切り替える", async (t) => {
  const app = await render(t, undefined, { version: "empty", changes: [] });
  try {
    app.server.changes = { version: "changes-v2", changes: [...changes.changes,
      { kind: "page", target: { siteId: "site-demo", pageId: "home", locale: "ja" }, title: "ホーム", path: "/", reason: "draft" }] };
    await app.open();
    const pageChoices = () => [...app.container.querySelectorAll('[aria-label="未公開の変更"] input')];
    assert.deepEqual(pageChoices().map((input) => input.checked), [true, false, false]);
    await app.changeTarget({ pageId: "home", locale: "ja" });
    assert.deepEqual(pageChoices().map((input) => input.checked), [false, false, true]);
  } finally { await app.cleanup(); }
});

test("プレビューの準備中は選択を固定し、公開中と表示しない", async (t) => {
  const app = await render(t);
  let complete;
  app.server.previewWait = new Promise((resolve) => { complete = resolve; });
  try {
    await app.open();
    const preview = [...app.container.querySelectorAll("button")].find((button) => button.textContent === "選択内容をプレビュー");
    await act(async () => preview.click());
    assert.match(app.container.textContent, /準備中…/u);
    assert.doesNotMatch(app.container.textContent, /公開中…/u);
    assert.match(app.container.querySelector('[role="status"]').textContent, /プレビューを準備しています/u);
    assert.ok(app.container.querySelector("progress:not([value])"));
    assert.match(app.container.textContent, /経過時間 \d+ 秒/u);
    assert.ok([...app.container.querySelectorAll('input[type="checkbox"]')].every((input) => input.disabled));
    await act(async () => { complete(); await Promise.resolve(); });
    await flush();
    assert.equal(app.container.querySelector("progress"), null);
    assert.ok(app.container.querySelector('.studio-publication-preview-link a'));
    const impact = app.container.querySelector('.studio-publication-preview-link details');
    impact.open = true;
    await act(async () => impact.dispatchEvent(new window.Event("toggle", { bubbles: true })));
    await flush();
    assert.ok(app.container.querySelector('.studio-publication-preview-link a'), "opening the impact list keeps the preview visible");
  } finally { complete(); await app.cleanup(); }
});
