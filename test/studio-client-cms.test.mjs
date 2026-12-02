import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { EDITING_OPERATIONS } from "@niho/web/editing-api";
import { at, dashboard } from "./project-view-fixtures.mjs";

// Studio の client（studio/client.tsx）を jsdom で動かし、Dashboard の「CMS」が Worker の切替（site-admin の cmsView）で
// 枠とコレクション画面に分かれることと、コレクション画面の URL の合わせ方を確かめる。値はすべて架空。
const ORIGIN = "https://studio.example.test";
const CMS = "/api/projects/project-kamakura/sites/kamakura/cms";
const EDITING_API = "/api/projects/project-kamakura/sites/kamakura/editor/editing-api/v1";
const COMMON_CMS = `${ORIGIN}${EDITING_API}/sites/kamakura/operations`;
const project = { id: "project-kamakura", name: "架空の鎌倉プロジェクト", site: { id: "kamakura", name: "架空のサイト", domains: ["https://site.example.test"] }, members: [{ userId: "member_one", displayName: "参加者（架空）" }] };
const directory = { status: "ready", entries: [{ project, summary: { projectId: project.id, siteId: project.site.id, publicationStatus: "published", publishedUrl: project.site.domains[0], thumbnail: null, updatedAt: at, lastAccessedAt: null, members: { status: "ready", data: [{ displayName: "一覧オーナー", role: "owner" }, { displayName: "一覧編集者", role: "editor" }] } } }] };
const schema = {
  status: "ready",
  collections: [{
    id: "posts", label: "記事", addLabel: "新しく書く", icon: "document", ordering: "publishedAt", pathPrefix: "/posts/",
    titleField: "title", slugField: "slug", imageField: null, subtitleField: null,
    capabilities: { create: true, duplicate: true, remove: true, unpublish: true, schedule: true },
    fields: [
      { key: "title", label: "タイトル", type: "text", required: true, placement: "main" },
      { key: "body", label: "本文", type: "richText", placement: "main" },
      { key: "slug", label: "アドレス", type: "slug", required: true, placement: "side" }
    ]
  }]
};
const summary = { id: "morning-walk", title: "海辺の朝さんぽ", subtitle: null, imageUrl: null, path: "/posts/morning-walk", status: "published", publishedAt: at, updatedAt: at, updatedBy: "書き手（架空）", scheduledAt: null, publishFailed: false, order: null };
const item = { ...summary, version: "v1", values: { title: "海辺の朝さんぽ", body: "<h2 id=\"index_Ab3dE5fG\">はじめに</h2><p>朝の<strong>海辺</strong>。</p>", slug: "morning-walk" } };

/** studio/client.tsx を 1 つの ESM に束ねる（React は外のものを使い、テストの act と同じ実体にする）。 */
const bundleDirectory = mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../node_modules/.tmp-studio-client-"));
after(() => rmSync(bundleDirectory, { recursive: true, force: true }));
const bundle = path.join(bundleDirectory, "client.mjs");
await build({
  entryPoints: [fileURLToPath(new URL("../studio/client.tsx", import.meta.url))],
  bundle: true, external: ["react", "react/jsx-runtime", "react-dom", "react-dom/client"], format: "esm", platform: "node", target: "node22", outfile: bundle, logLevel: "silent",
  define: { "process.env.NODE_ENV": '"production"' }
});

let dom;
const GLOBALS = ["window", "document", "navigator", "location", "history", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLAnchorElement", "Element", "Node", "Text", "Event", "MouseEvent", "KeyboardEvent", "FocusEvent", "InputEvent", "PopStateEvent", "DOMParser", "File", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "DocumentFragment", "Range", "getSelection"];
/** 画面ごとに新しい jsdom（前の画面の listener を持ち込まない）。 */
function installDom(pathname) {
  dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: `${ORIGIN}${pathname}`, pretendToBeVisual: true });
  for (const key of GLOBALS) {
    const value = typeof dom.window[key] === "function" && /^[a-z]/u.test(key) ? dom.window[key].bind(dom.window) : dom.window[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  // jsdom は配置を持たない。ProseMirror が位置を測る所だけ空の値を返す
  dom.window.Range.prototype.getClientRects = () => [];
  dom.window.Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 });
  dom.window.document.elementFromPoint = () => null;
  dom.window.scrollTo = () => undefined;
  globalThis.ClipboardEvent ??= class ClipboardEvent extends dom.window.Event { constructor(type, init = {}) { super(type, init); this.clipboardData = init.clipboardData ?? null; } };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
}
installDom("/");
const { act } = await import("react");
const flush = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

/** 偽の Studio API と CMS の BFF。呼ばれた path を返す。 */
function fakeApi(t) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const target = String(url), method = init.method ?? "GET";
    calls.push(`${method} ${target}`);
    if (target === "/api/projects/project-kamakura/sites/kamakura/invitations" && method === "POST") return json({
      status: "created", invitationUrl: `${ORIGIN}/invite/example`, deliveryStatus: "sent"
    });
    if (method !== "GET") return json({ error: "method_not_allowed" }, 405);
    if (target === "/api/session") return json({ status: "authenticated", subject: "subject-one", email: "editor@example.test" });
    if (target === "/api/projects") return json(directory);
    if (target === "/api/projects/project-kamakura/sites/kamakura/dashboard") return json(dashboard(project));
    if (target === "/api/projects/project-kamakura/sites/kamakura/site-admin") return json({ connected: true });
    if (target === `${ORIGIN}${EDITING_API}/sites/kamakura/capabilities`) return json({ apiVersion: "v1", siteId: "kamakura", operations: [EDITING_OPERATIONS[0]] });
    if (target === "/api/projects/project-kamakura/sites/kamakura/membership") return json({
      status: "ready", projectName: project.name, siteName: project.site.name,
      members: [{ subject: "subject-one", email: "owner@example.test", role: "owner", displayName: "オーナー（架空）", createdAt: at, isCurrent: true }],
      invitations: [{ id: "invite-one", email: "editor@example.test", role: "editor", createdAt: at, expiresAt: at, status: "pending" }]
    });
    if (target === `${COMMON_CMS}/cms.schema`) return json({ collections: schema.collections });
    if (target === `${COMMON_CMS}/cms.list/posts`) return json({ collectionId: "posts", items: [summary] });
    if (target === `${COMMON_CMS}/cms.read/posts/morning-walk`) return json({ item });
    if (target === `${CMS}/collections/posts/items/morning-walk/english-publication`) return json({ status: "ready", englishPublications: { "cms:posts:morning-walk": { state: "retryable-failure", retryable: true, updatedAt: at } } });
    return json({ error: "not_found" }, 404);
  });
  return calls;
}

let instance = 0;
async function openStudio(t, pathname) {
  installDom(pathname);
  const calls = fakeApi(t);
  await act(async () => { await import(`${pathToFileURL(bundle).href}?instance=${++instance}`); });
  await flush();
  return calls;
}
const byText = (selector, text) => [...document.querySelectorAll(selector)].find((node) => node.textContent.replace(/\s+/gu, " ").trim() === text);
const click = async (node) => { assert.ok(node, "target not found"); await act(async () => node.click()); await flush(); };
const input = async (node, value) => { await act(async () => { Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(node, value); node.dispatchEvent(new Event("input", { bubbles: true })); }); await flush(); };
const inputTextarea = async (node, value) => { await act(async () => { Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set.call(node, value); node.dispatchEvent(new Event("input", { bubbles: true })); }); await flush(); };
const selectValue = async (node, value) => { await act(async () => { Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value").set.call(node, value); node.dispatchEvent(new Event("change", { bubbles: true })); }); await flush(); };

test("Project一覧はStudio shellの中央検索・選択済み左nav・アカウントと、disabled導線なしで表示する", async (t) => {
  await openStudio(t, "/");
  const header = document.querySelector(".studio-shell-header");
  assert.ok(header?.querySelector(".studio-logo"));
  assert.ok(header?.querySelector('.studio-directory-search input[type="search"]'));
  assert.ok(header?.querySelector(".studio-account"));
  const nav = document.querySelector(".studio-directory-nav a");
  assert.equal(nav?.getAttribute("href"), "/");
  assert.equal(nav?.getAttribute("aria-current"), "page");
  assert.equal(nav?.textContent.includes("プロジェクト一覧"), true);
  assert.ok(document.querySelector(".studio-directory-main>.nw-project-view"));
  assert.equal(document.querySelector('.nw-project-view input[type="search"]'), null, "検索欄を重複させない");
  assert.equal(byText("button", "新規プロジェクト"), undefined);
  assert.equal([...document.querySelectorAll("th")].some((node) => node.textContent === "メンバー"), true);
  assert.match(document.querySelector(".pv-avatars")?.getAttribute("aria-label") ?? "", /一覧オーナー（オーナー）、一覧編集者（編集者）/u);
  assert.equal(document.body.textContent.includes("参加者（架空）"), false, "Project.membersを全員扱いしない");
  assert.ok(document.querySelector(".pv-preview-initial"));
  const css = readFileSync(new URL("../studio/public/studio.css", import.meta.url), "utf8");
  assert.match(css, /\.studio-shell-header\{height:64px;display:grid/u);
  assert.match(css, /@media\(max-width:600px\).*\.studio-content-directory\{grid-template-columns:48px minmax\(0,1fr\)/u);
});

test("Studio の CMS は、コレクション画面で項目を開き、本文を TipTap で出し、URL を合わせる", async (t) => {
  const calls = await openStudio(t, "/projects/kamakura-site/admin/cms/posts/morning-walk");
  assert.equal(document.querySelector(".studio-site-frame"), null);
  assert.ok(document.querySelector(".studio-site-cms .nw-collection"), "CollectionWorkspace");
  // プロジェクトの中は Dashboard の帯が 1 段のヘッダー（Studio のヘッダーを重ねない）。アカウントは帯の右端
  assert.equal(document.querySelector(".studio-shell-header"), null);
  assert.ok(document.querySelector(".studio-content-project > .nw-project-dashboard .pv-project-end .studio-account"));
  assert.equal(document.querySelector(".studio-legacy-link"), null);
  // URL の項目を最初に開き、本文は TipTap の部品（ProseMirror）で出す
  assert.ok(calls.includes(`GET ${COMMON_CMS}/cms.read/posts/morning-walk`), JSON.stringify(calls));
  assert.ok(calls.includes(`GET ${CMS}/collections/posts/items/morning-walk/english-publication`));
  assert.equal(document.querySelector('[data-field="title"] input')?.value, "海辺の朝さんぽ");
  // 英語版の状態は English のタブの横の小さな印。ページごとの内訳はツールチップ（#678）
  const englishMark = document.querySelector(".cw-language-tabs .cw-english-mark");
  assert.match(englishMark?.textContent ?? "", /失敗（再試行可能）/u);
  assert.equal(englishMark?.textContent.includes("cms:posts"), false);
  assert.equal(document.body.textContent.includes("状態を更新"), false);
  const prose = document.querySelector('[data-field="body"] .studio-rich-mount .ProseMirror');
  assert.ok(prose, "TipTap");
  assert.match(prose.textContent, /はじめに/u);

  // 一覧へ戻ると URL が一覧になり、項目を開くと項目の URL になる。各項目の読取時に共通 API が定義も検証する。
  const schemaReads = () => calls.filter((call) => call === `GET ${COMMON_CMS}/cms.schema`).length;
  assert.equal(schemaReads(), 2);
  await click(byText("button.cw-back", "一覧へ"));
  assert.equal(window.location.pathname, "/projects/kamakura-site/admin/cms/posts");
  assert.ok(document.querySelector(".cw-row-open[data-item-id=\"morning-walk\"]"));
  await click(document.querySelector(".cw-row-open[data-item-id=\"morning-walk\"]"));
  assert.equal(window.location.pathname, "/projects/kamakura-site/admin/cms/posts/morning-walk");
  assert.equal(schemaReads(), 3);

  // 戻る: URL の一覧で開き直す。進む: 項目で開き直す
  await act(async () => { window.history.back(); await new Promise((resolve) => setTimeout(resolve, 20)); });
  await flush();
  assert.equal(window.location.pathname, "/projects/kamakura-site/admin/cms/posts");
  assert.ok(document.querySelector(".cw-list"), "一覧");
  assert.equal(document.querySelector(".cw-editor-bar"), null);
  await act(async () => { window.history.forward(); await new Promise((resolve) => setTimeout(resolve, 20)); });
  await flush();
  assert.equal(window.location.pathname, "/projects/kamakura-site/admin/cms/posts/morning-walk");
  assert.equal(document.querySelector('[data-field="title"] input')?.value, "海辺の朝さんぽ");

  // 上のタブで開いている CMS をもう一度押しても移らない。ホームへ移ると Dashboard の URL
  assert.equal(document.querySelector(".pv-dashboard-nav"), null, "CMSを開いている間はホームの左のメニューを出さない");
  await click(byText(".pv-project-tabs button", "CMS"));
  assert.equal(window.location.pathname, "/projects/kamakura-site/admin/cms/posts/morning-walk");
  await click(byText(".pv-project-tabs button", "ホーム"));
  assert.equal(window.location.pathname, "/projects/kamakura-site/admin");
  assert.equal(document.querySelector(".nw-collection"), null);
  // 書き込みは呼んでいない（読んだだけで値を書き換えない）
  assert.equal(calls.some((call) => !call.startsWith("GET ")), false);
});

test("Studio のオーナー向けメンバー管理は表を使い、上部の招待ボタンでフォームを開く", async (t) => {
  const calls = await openStudio(t, "/projects/kamakura-site/admin", "workspace");
  await click(byText(".pv-dashboard-nav button", "プロジェクト設定"));
  assert.ok(document.querySelector(".studio-members"));
  assert.equal(document.querySelector(".studio-invite-form"), null, "招待フォームを常時表示しない");
  assert.equal(document.querySelectorAll(".studio-admin-table").length, 2);
  assert.equal(document.querySelectorAll(".studio-admin-list").length, 0);
  assert.equal(document.querySelector(".studio-role")?.textContent, "オーナー");
  assert.equal(document.querySelector(".studio-status")?.textContent, "承諾待ち");

  const invite = byText(".studio-section-actions button", "招待");
  assert.equal(invite.getAttribute("aria-expanded"), "false");
  await click(invite);
  assert.ok(document.querySelector("#studio-invite-fields .studio-invite-form"));
  assert.equal(byText(".studio-section-actions button", "閉じる").getAttribute("aria-expanded"), "true");
  await input(document.querySelector('.studio-invite-form input[type="email"]'), "new@example.test");
  await click(byText(".studio-invite-form button", "招待メールを送信"));
  assert.ok(calls.includes("POST /api/projects/project-kamakura/sites/kamakura/invitations"));
  assert.equal(document.querySelector(".studio-copy input")?.value, `${ORIGIN}/invite/example`);
  assert.equal(document.querySelector(".studio-message")?.textContent, "招待メールを送信しました。メールが届かない場合は、下の URL を安全に共有できます。");
});

test("Studio-native の CMS を Dashboard から開き、下書き作成の再送とプレビューを同じサイトで行う", async (t) => {
  const project = { id: "project-native", name: "架空の Studio サイト",
    site: { id: "site-native", name: "架空のサイト", domains: ["https://public.example.test"] }, members: [] };
  const root = `/projects/${project.id}/sites/${project.site.id}`, apiRoot = `/api${root}`, endpoint = `${apiRoot}/cms/v2`;
  const schema = { contractVersion: 2, siteId: project.site.id, schemaRevision: "initial", retiredFields: [],
    collections: [{ id: "posts", label: "お知らせ", addLabel: "項目を追加", pathPrefix: "/cms/posts/", titleField: "title",
      slugField: "slug", imageField: null, subtitleField: null, capabilities: { create: true, remove: true, schedule: true },
      fields: [
        { key: "title", fieldId: "title", label: "タイトル", type: "text", placement: "main" },
        { key: "tags", fieldId: "tags", label: "タグ", type: "tags", placement: "side" },
      ] }] };
  const item = { siteId: project.site.id, schemaRevision: "initial", locale: "ja", itemId: "item_fixture", collectionId: "posts",
    revision: "rev_fixture", values: { title: "架空の下書き", tags: ["初期"] } };
  const otherItem = { ...item, itemId: "item_other", revision: "rev_other", values: { title: "別の記事", tags: ["別"] } };
  let liveOtherItem = otherItem;
  let liveSchema = schema;
  let plannedSchema = null;
  let schemaPlanCount = 0;
  let schemaApplyCount = 0;
  let replacementProblemStage = 0;
  let failSchemaApplyOnce = false;
  const observed = [];
  let attempts = 0;
  let finishSave;
  let discardEdits = false;
  installDom(root);
  t.mock.method(window, "confirm", (message) => {
    observed.push({ path: "confirm", input: message });
    return discardEdits;
  });
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (url === "/api/session") return json({ status: "authenticated", subject: "example-owner", email: "owner@example.test" });
    if (url === "/api/config") return json({ managedProjectsEnabled: true, publicSitesOrigin: project.site.domains[0] });
    if (url === "/api/projects") return json({ status: "ready", entries: [{ project, summary: {
      ...directory.entries[0].summary, projectId: project.id, siteId: project.site.id, publishedUrl: project.site.domains[0]
    } }] });
    if (url === `${apiRoot}/dashboard`) return json(dashboard(project));
    if (url === `${endpoint}/discover`) return json({ siteId: project.site.id, contractVersion: 2, schemaRevision: "initial", operations: ["cms.schema.apply"] });
    if (!String(url).startsWith(endpoint)) return json({ error: "not_found" }, 404);
    const path = String(url).slice(endpoint.length + 1), input = JSON.parse(init.body);
    assert.equal(input.siteId, project.site.id);
    observed.push({ path, key: new Headers(init.headers).get("X-Studio-Operation-Key"), input });
    if (path === "cms.schema.read") return json(liveSchema);
    if (path === "cms.release.current") return json({ snapshot: null, locale: "ja", routeTableRevision: "routes_initial", collectionRoot: "/s/native/cms" });
    if (path === "cms.schema.plan") {
      schemaPlanCount += 1;
      if (replacementProblemStage === 1 || replacementProblemStage === 2) {
        const fieldIds = replacementProblemStage === 1 ? ["title", "tags"] : ["tags"];
        replacementProblemStage += 1;
        return json({ problems: fieldIds.map((fieldId) => ({ code: "conversion", message: `${fieldId} の変換値が必要`,
          collectionId: "posts", itemId: item.itemId, locale: "ja", fieldId })) }, 422);
      }
      const retiredFields = new Map((liveSchema.retiredFields ?? []).map((entry) => [`${entry.collectionId}/${entry.fieldId}`, entry]));
      for (const collection of liveSchema.collections) {
        const candidate = input.nextSchema.collections.find(({ id }) => id === collection.id);
        for (const field of collection.fields) if (!candidate?.fields.some(({ fieldId }) => fieldId === field.fieldId)) {
          retiredFields.set(`${collection.id}/${field.fieldId}`, { collectionId: collection.id, fieldId: field.fieldId });
        }
      }
      plannedSchema = { ...input.nextSchema, retiredFields: [...retiredFields.values()] };
      const oldFields = liveSchema.collections[0].fields.map(({ fieldId }) => fieldId);
      const newFields = input.nextSchema.collections[0].fields.map(({ fieldId }) => fieldId);
      const removed = oldFields.find((fieldId) => !newFields.includes(fieldId));
      const added = newFields.find((fieldId) => !oldFields.includes(fieldId));
      return json({ status: "ready", plan: { operation: "cms.schema.apply", operationId: "schema_operation", siteId: project.site.id,
        confirmationToken: `schema_token_${schemaPlanCount}`, candidate: { schema: plannedSchema,
          changes: removed ? [{ collectionId: "posts", fieldId: removed, kind: "remove" }] : added ? [{ collectionId: "posts", fieldId: added, kind: "add" }] : [], items: [], removedItems: [] } } });
    }
    if (path === "cms.schema.apply") {
      if (failSchemaApplyOnce) { failSchemaApplyOnce = false; return json({ error: "service_unavailable" }, 503); }
      schemaApplyCount += 1; liveSchema = { ...plannedSchema, schemaRevision: `schema_next_${schemaApplyCount}` };
      return json({ status: "recorded", operationId: input.operationId, result: { schemaRevision: liveSchema.schemaRevision } });
    }
    if (path === "cms.items.list") return json({ items: attempts < 2 ? [] : [
      { id: item.itemId, title: item.values.title, revision: item.revision, removedAt: null, scheduleId: null, status: "draft", scheduledAt: null },
      { id: liveOtherItem.itemId, title: liveOtherItem.values.title, revision: liveOtherItem.revision, removedAt: null, scheduleId: null, status: "draft", scheduledAt: null },
    ], nextCursor: null });
    if (path === "cms.items.read") return json({ item: input.itemId === otherItem.itemId ? liveOtherItem : item,
      summary: { id: input.itemId, title: input.itemId === otherItem.itemId ? liveOtherItem.values.title : item.values.title,
        revision: input.itemId === otherItem.itemId ? liveOtherItem.revision : item.revision,
        removedAt: null, scheduleId: null, status: "draft", scheduledAt: null } });
    if (path === "cms.items.create") return ++attempts === 1 ? json({ error: "service_unavailable" }, 503) : json({ item });
    if (path === "cms.items.save") return new Promise((resolve) => { finishSave = () => resolve(json({ item: {
      ...(input.itemId === otherItem.itemId ? liveOtherItem : item), revision: "rev_saved", values: input.values
    } })); });
    if (path === "cms.preview.prepare") return json({ previewId: "fixture-preview", expiresAt: at });
    if (path === "cms.preview.read") return json({ preview: { title: input.previewId === "fixture-preview" ? "編集済みの下書き" : item.values.title, fields: [] }, expiresAt: at });
    return json({ error: "not_found" }, 404);
  });
  for (const name of ["collection", "localization"]) {
    const link = document.createElement("link");
    Object.assign(link, { rel: "stylesheet" }); link.dataset.studioCss = name; link.dataset.href = `/assets/${name}.css`;
    document.head.append(link);
  }
  await act(async () => { await import(`${pathToFileURL(bundle).href}?instance=${++instance}`); });
  await flush();
  assert.ok(byText("button", "CMS"), document.body.textContent);
  await click(byText("button", "CMS"));
  for (let attempt = 0; attempt < 20 && !byText("button", "項目を追加"); attempt++) await flush();
  // 項目の「英語」の訳文は翻訳の部品を使うので、CMS の画面でも localization.css を読む（#678 の UX 監査 1）
  assert.equal(document.querySelector('link[data-studio-css="localization"]').getAttribute("href"), "/assets/localization.css");
  assert.equal(window.location.pathname, `${root}/cms`);
  assert.ok(document.querySelector('[aria-label="CMS"]'));
  await click(byText("summary", "コレクションの設定"));
  const schemaPanel = () => document.querySelector(".studio-native-cms-schema");
  for (const hidden of ["計画を作成・更新", "計画を適用", "利用できる操作", "名前（APIキー）", "表示位置", "選択肢ID", "画像の形", "項目追加ボタン"]) {
    assert.doesNotMatch(schemaPanel().textContent, new RegExp(hidden.replace(/[()（）]/gu, "."), "u"), `${hidden} は出さない`);
  }
  assert.equal(byText("button", "保存").disabled, true, "変更が無い間は保存できない");
  await click(byText("button", "フィールドを追加"));
  await click(byText("button", "保存"));
  assert.equal(schemaPlanCount, 1);
  assert.equal(schemaApplyCount, 1, "確認の段階を挟まずに1回で保存する");
  assert.equal(plannedSchema.collections[0].fields.length, 3);
  const schemaApply = observed.find(({ path }) => path === "cms.schema.apply");
  assert.equal(schemaApply?.input.confirmationToken, "schema_token_1");
  assert.equal(schemaApply?.key, null, "計画の operationId と別の操作キーを送らない（送るとサーバーが 400 で拒む）");
  assert.match(document.querySelector('[aria-label="CMS"]').textContent, /保存しました/u);
  const addedField = [...document.querySelectorAll('[aria-label="フィールド定義"] fieldset')].find((fieldset) => fieldset.querySelector("legend")?.textContent === "新しい項目");
  await click([...addedField.querySelectorAll("button")].find((button) => button.textContent === "削除"));
  assert.equal(document.querySelector(".studio-native-cms-impact")?.textContent, "保存すると、「新しい項目」の値はすべての項目から消えます。", "消える値はボタンの近くに出す");
  assert.equal(byText("button", "保存").disabled, false, "削除でも確認の段階は足さない");
  await click(byText("button", "保存"));
  assert.equal(schemaApplyCount, 2);
  await click(byText("button", "フィールドを追加"));

  replacementProblemStage = 1;
  await click(byText("button", "保存"));
  assert.equal(schemaApplyCount, 2, "変換できない値があるときは保存しない");
  const replacementInputs = () => [...document.querySelectorAll('[aria-label="保存できない理由"] textarea')];
  assert.equal(replacementInputs().length, 2);
  await inputTextarea(replacementInputs()[0], "見出しの置換値");
  await click(byText("button", "保存"));
  assert.equal(replacementInputs().length, 1, "最初の問題を解決すると二つ目だけ表示する");
  await inputTextarea(replacementInputs()[0], '["タグの置換値"]');
  await click(byText("button", "保存"));
  const finalSchemaPlan = observed.filter(({ path }) => path === "cms.schema.plan").at(-1);
  assert.deepEqual(finalSchemaPlan.input.replacements, [{ collectionId: "posts", itemId: item.itemId, locale: "ja",
    values: { title: "見出しの置換値", tags: ["タグの置換値"] } }]);
  assert.equal(plannedSchema.collections[0].fields.at(-1).fieldId, "field_4", "廃止済み field_3 を再採番しない");
  assert.deepEqual(plannedSchema.retiredFields, [{ collectionId: "posts", fieldId: "field_3" }]);
  assert.equal(schemaApplyCount, 3);
  const ordering = [...document.querySelectorAll(".studio-native-cms-schema label")]
    .find((label) => label.textContent.includes("一覧の並び順"))?.querySelector("select");
  await selectValue(ordering, "manual");
  failSchemaApplyOnce = true;
  await click(byText("button", "保存"));
  assert.equal(schemaApplyCount, 3, "適用の結果が分からないときは反映済みにしない");
  const plansBeforeRetry = schemaPlanCount;
  await click(byText("button", "保存"));
  assert.equal(schemaPlanCount, plansBeforeRetry, "送り直しでは新しい計画を作らない");
  const retriedApplies = observed.filter(({ path }) => path === "cms.schema.apply").slice(-2);
  assert.equal(retriedApplies[0].input.operationId, retriedApplies[1].input.operationId, "同じ operationId で送り直す");
  assert.equal(plannedSchema.collections[0].ordering, "manual");
  assert.equal(schemaApplyCount, 4, "一覧の並び順だけの変更も保存できる");
  assert.ok(observed.filter(({ path }) => path === "cms.schema.apply").every(({ key }) => key === null));

  // 編集中の定義は、画面に戻ったときの読み直しで基準版を進めない（ほかの人の変更を消さず、保存で競合として扱う）。
  const baseRevision = liveSchema.schemaRevision;
  await click(byText("button", "フィールドを追加"));
  liveSchema = { ...liveSchema, schemaRevision: "schema_external" };
  await act(async () => { window.dispatchEvent(new window.Event("focus")); });
  for (let attempt = 0; attempt < 10; attempt++) await flush();
  await click(byText("button", "保存"));
  assert.equal(observed.filter(({ path }) => path === "cms.schema.plan").at(-1).input.expectedSchemaRevision, baseRevision);

  await click(byText("button", "項目を追加"));
  assert.match(document.querySelector('[aria-label="CMS"]').textContent, /操作が完了しませんでした/u);
  await click(byText("button", "項目を追加"));
  const creates = observed.filter(({ path }) => path === "cms.items.create");
  assert.equal(creates.length, 2);
  assert.ok(creates[0].key);
  assert.equal(creates[0].key, creates[1].key);
  const tagInput = () => document.querySelector('.studio-native-cms-item input[placeholder="入力して Enter で足す"]');
  const tagChips = () => [...document.querySelectorAll(".studio-native-cms-item .cw-chips li > span")].map((node) => node.textContent);
  assert.deepEqual(tagChips(), ["初期"], "タグは JSON ではなく札で出す");
  assert.equal(document.querySelector(".studio-native-cms-item textarea"), null, "値を JSON の textarea で編集させない");
  await input(tagInput(), "追記");
  await click(byText("button", "足す"));
  assert.deepEqual(tagChips(), ["初期", "追記"]);
  const title = document.querySelector(".studio-native-cms-item input");
  await input(title, "編集済みの下書き");
  await click(byText("button", "下書きを保存"));
  assert.equal(title.closest("fieldset").disabled, true, "保存応答を待つ間の編集を止める");
  finishSave();
  await flush();
  assert.equal(document.querySelector(".studio-native-cms-item input").closest("fieldset").disabled, false);
  assert.equal(document.querySelector(".studio-native-cms-feedback")?.textContent, "下書きを保存しました。", "結果は保存・公開のボタンの近くに出す");
  await click(byText("button", "下書きをプレビュー"));
  assert.equal(document.querySelector('[aria-label="下書きプレビュー"] h2')?.textContent, "編集済みの下書き");
  assert.equal(observed.find(({ path }) => path === "cms.preview.read")?.input.previewId, "fixture-preview");
  assert.doesNotMatch(window.location.href, /fixture-preview/u);
  // 予約公開は owner の決定で無くした（#678）。
  assert.equal(document.querySelector('button[aria-label="日時を指定して公開"]'), null);
  assert.equal(byText("button", "公開を予約"), undefined);

  const otherRow = byText('ul[aria-label="項目一覧"] button', "別の記事 下書き");
  assert.ok(otherRow);
  await input(tagInput(), "未保存");
  await click(byText("button", "足す"));
  assert.equal(byText("button", "公開する").disabled, true, "保存していない変更の間は公開を止める");
  assert.equal(byText("button", "下書きを保存").disabled, false);
  assert.match(document.querySelector(".studio-native-cms-state").textContent, /保存していない変更あり/u);
  await click(otherRow);
  assert.equal(observed.filter(({ path }) => path === "confirm").length, 1);
  assert.equal(observed.filter(({ path, input }) => path === "cms.items.read" && input.itemId === otherItem.itemId).length, 0);
  assert.deepEqual(tagChips(), ["初期", "追記", "未保存"]);

  await input(document.querySelector(".studio-native-cms-item input"), "保存していない変更");
  await click(otherRow);
  assert.equal(observed.filter(({ path }) => path === "confirm").length, 2);
  assert.equal(observed.filter(({ path, input }) => path === "cms.items.read" && input.itemId === otherItem.itemId).length, 0);
  assert.equal(document.querySelector(".studio-native-cms-item input").value, "保存していない変更");

  discardEdits = true;
  await click(otherRow);
  assert.equal(observed.filter(({ path, input }) => path === "cms.items.read" && input.itemId === otherItem.itemId).length, 1);
  assert.equal(document.querySelector(".studio-native-cms-item input").value, "別の記事");
  assert.deepEqual(tagChips(), ["別"], "別項目の読込時には値を同期する");

  liveOtherItem = { ...liveOtherItem, revision: "rev_external", values: { title: "別の編集者が保存した内容", tags: ["外部更新"] } };
  assert.equal(byText("button", "一覧を更新"), undefined, "状態は自動で読み直すので、更新ボタンを置かない（#678）");
  await act(async () => { window.dispatchEvent(new window.Event("focus")); });
  for (let attempt = 0; attempt < 10; attempt++) await flush();
  assert.equal(document.querySelector(".studio-native-cms-item input").value, "別の編集者が保存した内容");
  assert.deepEqual(tagChips(), ["外部更新"], "新しい revision の読込時には値も同期する");
  await input(document.querySelector(".studio-native-cms-item input"), "更新後に保存する内容");
  await click(byText("button", "下書きを保存"));
  const latestSave = observed.filter(({ path }) => path === "cms.items.save").at(-1);
  assert.equal(latestSave.input.expectedRevision, "rev_external");
  finishSave();
  await flush();
});

test("Studio-native の CMS 項目は本文・参照・タグ・日時を読める形で出し、公開の反映待ちと完了をボタンの近くに出す", async (t) => {
  const project = { id: "project-native", name: "架空の Studio サイト",
    site: { id: "site-native", name: "架空のサイト", domains: ["https://public.example.test"] }, members: [] };
  const root = `/projects/${project.id}/sites/${project.site.id}`, apiRoot = `/api${root}`, endpoint = `${apiRoot}/cms/v2`;
  const schema = { contractVersion: 2, siteId: project.site.id, schemaRevision: "initial", retiredFields: [],
    collections: [{ id: "posts", label: "お知らせ", addLabel: "項目を追加", pathPrefix: "/cms/posts/", titleField: "title",
      slugField: null, imageField: null, subtitleField: null, capabilities: { create: true }, ordering: "publishedAt",
      fields: [
        { key: "title", fieldId: "title", label: "タイトル", type: "text", placement: "main" },
        { key: "body", fieldId: "body", label: "本文", type: "richText", placement: "main" },
        { key: "related", fieldId: "related", label: "関連する記事", type: "reference", multiple: true, collectionId: "posts", placement: "side" },
        { key: "category", fieldId: "category", label: "カテゴリ", type: "reference", multiple: false, collectionId: "posts", placement: "side" },
        { key: "tags", fieldId: "tags", label: "タグ", type: "tags", placement: "side" },
        { key: "date", fieldId: "date", label: "日付", type: "datetime", placement: "side" },
      ] }] };
  let item = { siteId: project.site.id, schemaRevision: "initial", locale: "ja", itemId: "item_morning", collectionId: "posts", revision: "rev_morning",
    values: { title: "海辺の朝", body: "<p>朝の<strong>海辺</strong>。</p>", related: ["item_other"], category: [], tags: ["朝"], date: "2026-12-01T03:00:00.000Z" } };
  const rows = [
    { id: item.itemId, title: "海辺の朝", revision: item.revision, removedAt: null, scheduleId: null, status: "draft", scheduledAt: null },
    { id: "item_other", title: "別の記事", revision: "rev_other", removedAt: null, scheduleId: null, status: "published", scheduledAt: null },
  ];
  let delivery = "pending", published = false;
  const observed = [];
  installDom(root);
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (url === "/api/session") return json({ status: "authenticated", subject: "example-owner", email: "owner@example.test" });
    if (url === "/api/config") return json({ managedProjectsEnabled: true, publicSitesOrigin: project.site.domains[0] });
    if (url === "/api/projects") return json({ status: "ready", entries: [{ project, summary: {
      ...directory.entries[0].summary, projectId: project.id, siteId: project.site.id, publishedUrl: project.site.domains[0]
    } }] });
    if (url === `${apiRoot}/dashboard`) return json(dashboard(project));
    if (url === `${endpoint}/discover`) return json({ siteId: project.site.id, contractVersion: 2, schemaRevision: "initial", operations: [] });
    if (!String(url).startsWith(endpoint)) return json({ error: "not_found" }, 404);
    const path = String(url).slice(endpoint.length + 1), input = JSON.parse(init.body);
    observed.push({ path, input });
    if (path === "cms.schema.read") return json(schema);
    if (path === "cms.release.current") return json({ snapshot: published ? { releaseId: "release_next", schema, locale: "ja",
      items: [{ collectionId: "posts", itemId: item.itemId, revision: item.revision, values: item.values, path: null }], redirects: [] } : null,
      locale: "ja", routeTableRevision: "routes_initial", collectionRoot: "/s/native/cms" });
    if (path === "cms.items.list") return json({ items: rows.map((row) => row.id === item.itemId && published ? { ...row, status: "published" } : row), nextCursor: null });
    if (path === "cms.items.save") {
      item = { ...item, revision: "rev_saved", values: input.values };
      rows[0] = { ...rows[0], title: input.values.title, revision: "rev_saved" };
      return json({ item });
    }
    if (path === "cms.items.read") return json({ item, summary: { ...rows[0], status: published ? "published" : delivery === "pending" && observed.some(({ path }) => path === "cms.release.apply") ? "publishing" : "draft" } });
    if (path === "cms.release.plan") return json({ status: "ready", plan: { operationId: "release_operation", confirmationToken: "release_token" } });
    if (path === "cms.release.apply") return json({ status: "recorded", operationId: input.operationId, result: { releaseId: "release_next", locale: "ja" } });
    if (path === "cms.release.status") {
      if (delivery === "delivered") published = true;
      return json({ status: "recorded", delivery: { state: delivery, failure: null, deliveredAt: null } });
    }
    return json({ error: "not_found" }, 404);
  });
  await act(async () => { await import(`${pathToFileURL(bundle).href}?instance=${++instance}`); });
  await flush();
  await click(byText("button", "CMS"));
  for (let attempt = 0; attempt < 20 && !byText('ul[aria-label="項目一覧"] button', "海辺の朝 下書き"); attempt++) await flush();
  await click(byText('ul[aria-label="項目一覧"] button', "海辺の朝 下書き"));
  for (let attempt = 0; attempt < 20 && !document.querySelector(".studio-native-cms-item [contenteditable=true]"); attempt++) await flush();

  const editor = document.querySelector(".studio-native-cms-item");
  assert.equal(editor.querySelector("textarea"), null, "本文を生の HTML で出さない");
  assert.equal(editor.querySelector("[contenteditable=true]")?.textContent, "朝の海辺。", "本文はリッチテキストで出す");
  assert.doesNotMatch(editor.textContent, /item_other|☐|<p>|2026-12-01T03/u, "ID・空の印・HTML・ISO 文字列を出さない");
  const chips = (label) => [...editor.querySelectorAll(`[data-field="${label}"] .cw-chips li > span`)].map((node) => node.textContent);
  assert.deepEqual(chips("related"), ["別の記事"], "参照は項目名で出す");
  assert.deepEqual(chips("tags"), ["朝"]);
  assert.equal(editor.querySelector('[data-field="category"] input[type="search"]')?.placeholder, "題名で探して選ぶ", "空の参照は探して選ぶ欄にする");
  const date = editor.querySelector('[data-field="date"] input');
  assert.equal(date.type, "datetime-local");
  assert.match(date.value, /^2026-12-0[12]T\d\d:00$/u, "日時は日付と時刻の入力で出す");
  assert.equal(byText("button", "下書きを保存").disabled, true, "開いただけでは変更にしない");

  const listsBeforeSave = observed.filter(({ path }) => path === "cms.items.list").length;
  await input(document.querySelector('.studio-native-cms-item [data-field="title"] input'), "海辺の朝（改）");
  await click(byText("button", "下書きを保存"));
  for (let attempt = 0; attempt < 5; attempt++) await flush();
  assert.equal(document.querySelector(".studio-native-cms-feedback")?.textContent, "下書きを保存しました。");
  assert.ok(observed.filter(({ path }) => path === "cms.items.list").length >= listsBeforeSave + 2, "保存の後は一覧と参照の候補を読み直す");
  assert.deepEqual([...document.querySelectorAll('.studio-native-cms-item [data-field="related"] .cw-chips li > span')].map((node) => node.textContent), ["別の記事"]);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  await click(byText("button", "公開する"));
  for (let attempt = 0; attempt < 10; attempt++) await flush();
  assert.equal(observed.filter(({ path }) => path === "cms.release.apply").length, 1);
  assert.equal(byText("button", "公開を取り下げる"), undefined, "反映待ちの間はまだ公開中ではない");
  assert.equal(document.querySelector(".studio-native-cms-feedback")?.textContent, "公開を反映しています。完了するとここに表示します。");
  assert.match(document.querySelector(".studio-native-cms-state").textContent, /反映中/u);
  assert.equal(byText("button", "公開する").disabled, true, "反映待ちの間は同じ項目を公開し直さない");

  delivery = "delivered";
  await act(async () => { t.mock.timers.tick(5_000); });
  for (let attempt = 0; attempt < 10; attempt++) await flush();
  t.mock.timers.reset();
  assert.equal(document.querySelector(".studio-native-cms-feedback")?.textContent, "「海辺の朝（改）」の公開が完了しました。");
  assert.match(document.querySelector(".studio-native-cms-state").textContent, /公開中/u);
  assert.equal(byText("button", "公開する").disabled, false);
  assert.ok(byText("button", "公開を取り下げる"), "完了の後は公開中の版も読み直し、取り下げの操作を出す");
});

test("Studio-native の CMS 公開は、公開済みの応答で完了をすぐ出し、失敗の理由をその場に出す", async (t) => {
  const project = { id: "project-native", name: "架空の Studio サイト",
    site: { id: "site-native", name: "架空のサイト", domains: ["https://public.example.test"] }, members: [] };
  const root = `/projects/${project.id}/sites/${project.site.id}`, apiRoot = `/api${root}`, endpoint = `${apiRoot}/cms/v2`;
  const schema = { contractVersion: 2, siteId: project.site.id, schemaRevision: "initial", retiredFields: [],
    collections: [{ id: "posts", label: "お知らせ", addLabel: "項目を追加", pathPrefix: "/cms/posts/", titleField: "title",
      slugField: null, imageField: null, subtitleField: null, capabilities: { create: true }, ordering: "publishedAt",
      fields: [{ key: "title", fieldId: "title", label: "タイトル", type: "text", placement: "main" }] }] };
  const item = { siteId: project.site.id, schemaRevision: "initial", locale: "ja", itemId: "item_morning", collectionId: "posts", revision: "rev_morning",
    values: { title: "海辺の朝" } };
  const row = { id: item.itemId, title: "海辺の朝", revision: item.revision, removedAt: null, scheduleId: null, status: "draft", scheduledAt: null };
  const routeProblem = "公開する URL が、ほかのページか CMS 項目の URL と重なっています。項目のスラッグかページのパスを変えてから公開してください。";
  // 公開の応答を順に返す：入力の問題（422）・版の競合（409）・保存先の障害（503）・公開済み（200）。
  const applyResponses = [
    () => json({ error: "validation_failed", reason: routeProblem, failedUrl: "https://public.example.test/s/native/articles/clash",
      problems: [{ code: "route", message: routeProblem, url: "https://public.example.test/s/native/articles/clash" }] }, 422),
    () => json({ status: "conflict" }, 409),
    () => json({ error: "host_failure" }, 503),
    (input) => { published = true; return json({ status: "published", operationId: input.operationId,
      result: { releaseId: "release_next", locale: "ja", publishedAt: "2026-12-01T03:00:00.000Z" } }); }
  ];
  let published = false, plans = 0;
  const observed = [];
  installDom(root);
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (url === "/api/session") return json({ status: "authenticated", subject: "example-owner", email: "owner@example.test" });
    if (url === "/api/config") return json({ managedProjectsEnabled: true, publicSitesOrigin: project.site.domains[0] });
    if (url === "/api/projects") return json({ status: "ready", entries: [{ project, summary: {
      ...directory.entries[0].summary, projectId: project.id, siteId: project.site.id, publishedUrl: project.site.domains[0]
    } }] });
    if (url === `${apiRoot}/dashboard`) return json(dashboard(project));
    if (url === `${endpoint}/discover`) return json({ siteId: project.site.id, contractVersion: 2, schemaRevision: "initial", operations: [] });
    if (!String(url).startsWith(endpoint)) return json({ error: "not_found" }, 404);
    const path = String(url).slice(endpoint.length + 1), input = JSON.parse(init.body);
    observed.push({ path, input });
    if (path === "cms.schema.read") return json(schema);
    if (path === "cms.release.current") return json({ snapshot: published ? { releaseId: "release_next", schema, locale: "ja",
      items: [{ collectionId: "posts", itemId: item.itemId, revision: item.revision, values: item.values, path: null }], redirects: [] } : null,
      locale: "ja", routeTableRevision: "routes_initial", collectionRoot: "/s/native/cms" });
    if (path === "cms.items.list") return json({ items: [{ ...row, status: published ? "published" : "draft" }], nextCursor: null });
    if (path === "cms.items.read") return json({ item, summary: { ...row, status: published ? "published" : "draft" } });
    if (path === "cms.release.plan") return json({ status: "ready", plan: { operationId: `release_operation_${++plans}`, confirmationToken: `release_token_${plans}` } });
    if (path === "cms.release.apply") return applyResponses.shift()(input);
    return json({ error: "not_found" }, 404);
  });
  await act(async () => { await import(`${pathToFileURL(bundle).href}?instance=${++instance}`); });
  await flush();
  await click(byText("button", "CMS"));
  for (let attempt = 0; attempt < 20 && !byText('ul[aria-label="項目一覧"] button', "海辺の朝 下書き"); attempt++) await flush();
  await click(byText('ul[aria-label="項目一覧"] button', "海辺の朝 下書き"));
  for (let attempt = 0; attempt < 20 && !byText("button", "公開する"); attempt++) await flush();
  const feedback = () => document.querySelector(".studio-native-cms-item .studio-native-cms-feedback")?.textContent;
  const publish = async () => { await click(byText("button", "公開する")); for (let attempt = 0; attempt < 10; attempt++) await flush(); };

  await publish();
  assert.equal(feedback(), routeProblem, "公開できない理由は、公開ボタンの近くに出す");
  await publish();
  assert.equal(feedback(), "編集中に内容が更新されました。画面を読み込み直して、操作をやり直してください。");
  await publish();
  assert.equal(feedback(), "操作が完了しませんでした。内容を確認して再度お試しください。");
  assert.match(document.querySelector(".studio-native-cms-state").textContent, /下書き/u, "失敗の後は公開中にしない");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  await publish();
  const applies = observed.filter(({ path }) => path === "cms.release.apply").map(({ input }) => input.operationId);
  assert.deepEqual(applies, ["release_operation_1", "release_operation_2", "release_operation_3", "release_operation_3"],
    "保存先の障害の後は、同じ操作 ID で公開し直す");
  assert.equal(feedback(), "公開が完了しました。", "公開済みの応答なら、完了をすぐ出す");
  assert.match(document.querySelector(".studio-native-cms-state").textContent, /公開中/u);
  assert.doesNotMatch(document.querySelector(".studio-native-cms-state").textContent, /反映中/u);
  assert.equal(byText("button", "公開する").disabled, false);
  assert.ok(byText("button", "公開を取り下げる"));
  await act(async () => { t.mock.timers.tick(60_000); });
  for (let attempt = 0; attempt < 5; attempt++) await flush();
  t.mock.timers.reset();
  assert.equal(observed.filter(({ path }) => path === "cms.release.status").length, 0, "公開済みなら、状態を読み直さない");
  assert.equal(feedback(), "公開が完了しました。");
});
