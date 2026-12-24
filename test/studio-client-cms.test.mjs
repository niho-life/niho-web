import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { EDITING_OPERATIONS } from "@niho/web/editing-api";
import { cmsLegacyCollections } from "@niho/web/cms-v2";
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
function fakeApi(t, options = {}) {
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
    if (target === "/api/projects/project-kamakura/sites/kamakura/membership" && options.membershipStatus && options.membershipStatus !== 200) return json({ error: "service_unavailable" }, options.membershipStatus);
    if (target === "/api/projects/project-kamakura/sites/kamakura/membership") return json({
      status: "ready", projectName: project.name, siteName: project.site.name,
      members: [{ subject: "subject-one", email: "owner@example.test", role: "owner", displayName: "オーナー（架空）", createdAt: at, isCurrent: true },
        { subject: "subject-two", email: "staff@example.test", role: "editor", displayName: "スタッフ（架空）", createdAt: at, isCurrent: false }],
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
async function openStudio(t, pathname, options) {
  installDom(pathname);
  const calls = fakeApi(t, typeof options === "object" && options !== null ? options : {});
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
  await openStudio(t, "/projects");
  const header = document.querySelector(".studio-shell-header");
  assert.ok(header?.querySelector(".studio-logo"));
  assert.ok(header?.querySelector('.studio-directory-search input[type="search"]'));
  assert.ok(header?.querySelector(".studio-account"));
  const nav = document.querySelector(".studio-directory-nav a");
  assert.equal(nav?.getAttribute("href"), "/projects");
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
  assert.equal(document.querySelector('[data-field="title"] textarea')?.value, "海辺の朝さんぽ");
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
  assert.equal(document.querySelector('[data-field="title"] textarea')?.value, "海辺の朝さんぽ");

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

test("Studio のオーナー向けメンバー管理は「メンバー」の画面にあり、右上の「メンバーを招待」でフォームを開く", async (t) => {
  const calls = await openStudio(t, "/projects/kamakura-site/admin", "workspace");
  // STUDIO と同じく、招待・権限の変更はメンバーの画面で行い、プロジェクト設定には置かない。
  await click(byText(".pv-dashboard-nav button", "プロジェクト設定"));
  assert.equal(document.querySelector(".studio-members"), null, "プロジェクト設定にメンバー管理を重ねない");
  await click(byText(".pv-dashboard-nav button", "メンバー"));
  assert.ok(document.querySelector(".pv-members-content .studio-members"));
  assert.equal(document.querySelector(".studio-invite-form"), null, "招待フォームを常時表示しない");
  assert.equal(document.querySelectorAll(".studio-admin-table").length, 2);
  assert.equal(document.querySelectorAll(".studio-admin-list").length, 0);
  assert.equal(document.querySelector(".studio-role")?.textContent, "オーナー");
  assert.equal(document.querySelector(".studio-status")?.textContent, "承諾待ち");
  // 自分と最後のオーナーの行には、権限の変更と削除を出さない（押しても断られるか、自分が管理できなくなる。#708）
  const memberRows = [...document.querySelectorAll(".studio-admin-table")[0].querySelectorAll("tbody tr")];
  assert.deepEqual(memberRows.map((row) => [...row.querySelectorAll("button")].map((button) => button.textContent)), [[], ["オーナーに変更", "削除"]]);
  assert.doesNotMatch(document.querySelector(".studio-members").textContent, /Cloudflare Access|One-time PIN|bootstrap/u, "ログインの仕組みの名前を出さない");

  const invite = byText(".studio-section-actions button", "メンバーを招待");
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

test("メンバー管理 API の一時失敗でも既取得の読み取り専用一覧を残して再試行できる", async (t) => {
  await openStudio(t, "/projects/kamakura-site/admin", { membershipStatus: 503 });
  await click(byText(".pv-dashboard-nav button", "メンバー"));
  assert.ok(document.querySelector(".pv-members-content .pv-members"), "読み取り専用一覧を残す");
  assert.match(document.querySelector(".pv-members-content")?.textContent ?? "", /参加者（架空）/u);
  assert.ok(document.querySelector(".pv-members-content [role=alert]")?.textContent.includes("メンバー情報を取得できませんでした。"));
  assert.ok(byText(".pv-members-content button", "再試行"));
});

test("Studio-native の CMS は共通のコレクション画面で開き、定義とごみ箱は「⚙ 設定」の小さな画面にまとめる（#678）", async (t) => {
  const project = { id: "project-native", name: "架空の Studio サイト",
    site: { id: "site-native", name: "架空のサイト", domains: ["https://public.example.test"] }, members: [] };
  const root = `/projects/${project.id}/sites/${project.site.id}`, apiRoot = `/api${root}`, endpoint = `${apiRoot}/cms/v2`;
  const common = `${ORIGIN}/api/edit/v1/sites/${project.site.id}/operations`;
  const schema = { contractVersion: 2, siteId: project.site.id, schemaRevision: "initial", retiredFields: [],
    collections: [{ id: "posts", label: "お知らせ", addLabel: "項目を追加", ordering: "publishedAt", pathPrefix: null, titleField: "title",
      slugField: null, imageField: null, subtitleField: null, capabilities: { create: true, duplicate: false, remove: true, unpublish: true, schedule: false, redirects: true },
      fields: [
        { key: "title", fieldId: "title", label: "タイトル", type: "text", placement: "main" },
        { key: "tags", fieldId: "tags", label: "タグ", type: "tags", placement: "side" },
      ] }] };
  const item = { itemId: "item_fixture", revision: "rev_fixture", values: { title: "架空の下書き", tags: ["初期"] } };
  const removedItem = { id: "item_removed", title: "ごみ箱の記事", revision: "rev_removed", removedAt: at, status: "draft" };
  const summary = { id: item.itemId, title: item.values.title, subtitle: null, imageUrl: null, path: null, status: "draft", publishedAt: null,
    updatedAt: at, updatedBy: null, scheduledAt: null, publishFailed: false, order: null };
  let liveSchema = schema;
  let plannedSchema = null;
  let schemaPlanCount = 0;
  let schemaApplyCount = 0;
  let replacementProblemStage = 0;
  let failSchemaApplyOnce = false;
  let restored = false;
  // 詳細テンプレートのページの基準パス（cms.release.current）。保存の後で読み直すときは、テンプレートの無い collection にする。
  let templatePaths = { posts: ["/posts", "/notices"] };
  const observed = [];
  installDom(root);
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (url === "/api/session") return json({ status: "authenticated", subject: "example-owner", email: "owner@example.test" });
    if (url === "/api/config") return json({ managedProjectsEnabled: true, publicSitesOrigin: project.site.domains[0] });
    if (url === "/api/projects") return json({ status: "ready", entries: [{ project, summary: {
      ...directory.entries[0].summary, projectId: project.id, siteId: project.site.id, publishedUrl: project.site.domains[0]
    } }] });
    if (url === `${apiRoot}/dashboard`) return json(dashboard(project));
    // 一覧と項目の画面は、共通の編集 API の cms.*（鎌倉と同じ形）で読む
    if (url === `${common}/cms.schema`) return json({ collections: cmsLegacyCollections(liveSchema) });
    if (url === `${common}/cms.list/posts`) return json({ collectionId: "posts", items: [summary] });
    if (url === `${common}/cms.read/posts/${item.itemId}`) return json({ item: { ...summary, version: item.revision, values: item.values } });
    if (url === `${endpoint}/discover`) return json({ siteId: project.site.id, contractVersion: 2, schemaRevision: "initial", operations: ["cms.schema.apply"] });
    if (!String(url).startsWith(endpoint)) return json({ error: "not_found" }, 404);
    const path = String(url).slice(endpoint.length + 1), input = JSON.parse(init.body);
    assert.equal(input.siteId, project.site.id);
    observed.push({ path, key: new Headers(init.headers).get("X-Studio-Operation-Key"), input });
    if (path === "cms.schema.read") return json(liveSchema);
    if (path === "cms.release.current") return json({ snapshot: null, locale: "ja", routeTableRevision: "routes_initial", collectionRoot: "/s/native/cms", templatePaths });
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
    if (path === "cms.items.list") return json({ items: input.deleted && !restored ? [removedItem] : [], nextCursor: null });
    if (path === "cms.items.restore") { restored = true; return json({ item: { ...item, itemId: removedItem.id } }); }
    return json({ error: "not_found" }, 404);
  });
  for (const name of ["collection", "localization"]) {
    const link = document.createElement("link");
    Object.assign(link, { rel: "stylesheet" }); link.dataset.studioCss = name; link.dataset.href = `/assets/${name}.css`;
    document.head.append(link);
  }
  await act(async () => { await import(`${pathToFileURL(bundle).href}?instance=${++instance}`); });
  await flush();
  await click(byText("button", "CMS"));
  for (let attempt = 0; attempt < 30 && !document.querySelector(".cw-row"); attempt++) await flush();
  assert.equal(window.location.pathname, `${root}/cms`);
  // 項目の「英語」の訳文は翻訳の部品を使うので、CMS の画面でも localization.css を読む（#678 の UX 監査 1）
  assert.equal(document.querySelector('link[data-studio-css="localization"]').getAttribute("href"), "/assets/localization.css");
  // 一覧は鎌倉と同じコレクション画面（表・絞り込み・検索・「…」）。定義とごみ箱は毎回の作業の上に置かない
  assert.ok(document.querySelector(".studio-site-cms .nw-collection .cw-list"), "共通のコレクション画面");
  assert.match(document.querySelector(".cw-row").textContent, /架空の下書き/u);
  assert.equal(byText("summary", "コレクションの設定"), undefined);
  assert.equal(byText("button", "ごみ箱"), undefined);
  assert.equal(byText("button", "一覧を更新"), undefined);

  await click([...document.querySelectorAll("button")].find((node) => node.getAttribute("aria-haspopup") === "dialog" && node.textContent.includes("設定")));
  for (let attempt = 0; attempt < 20 && !document.querySelector(".studio-native-cms-schema"); attempt++) await flush();
  assert.ok(document.querySelector('[role="dialog"] .studio-native-cms-schema'), "定義は「⚙ 設定」の小さな画面にある");
  const schemaPanel = () => document.querySelector(".studio-native-cms-schema");
  for (const hidden of ["計画を作成・更新", "計画を適用", "利用できる操作", "名前（APIキー）", "表示位置", "選択肢ID", "画像の形", "項目追加ボタン"]) {
    assert.doesNotMatch(schemaPanel().textContent, new RegExp(hidden.replace(/[()（）]/gu, "."), "u"), `${hidden} は出さない`);
  }
  assert.equal(byText("button", "保存").disabled, true, "変更が無い間は保存できない");
  // テンプレートのある collection は、項目のページの URL をテンプレートのものとして見せ、汎用の「一覧の URL」は出さない。
  const urlLabel = () => [...schemaPanel().querySelectorAll("label")].find((label) => label.textContent.startsWith("一覧の URL"));
  assert.equal(document.querySelector(".studio-native-cms-page-url")?.textContent,
    "項目のページの URL/posts/〜/notices/〜URL はデザインエディタのテンプレートのページで変えます。");
  assert.equal(urlLabel(), undefined);
  templatePaths = {};
  await click(byText("button", "フィールドを追加"));
  await click(byText("button", "保存"));
  // テンプレートの無い collection は、その URL が公開の URL なので「そのほかの設定」で変えられる。
  assert.equal(document.querySelector(".studio-native-cms-page-url"), null);
  assert.ok(urlLabel()?.closest("details.studio-native-cms-more"), "一覧の URL は「そのほかの設定」の中");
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

  // ごみ箱は「⚙ 設定」の中。戻すと下書きに戻る
  await click(byText('[role="tab"]', "ごみ箱"));
  for (let attempt = 0; attempt < 10 && !byText('[aria-label="ごみ箱"] span', "ごみ箱の記事"); attempt++) await flush();
  assert.ok(byText('[aria-label="ごみ箱"] span', "ごみ箱の記事"));
  await click(byText("button", "下書きに戻す"));
  const restore = observed.find(({ path }) => path === "cms.items.restore");
  assert.equal(restore.input.itemId, "item_removed");
  assert.ok(restore.key, "戻す操作は再送しても1回になるよう操作キーを付ける");
  assert.match(document.querySelector('[role="dialog"]').textContent, /「ごみ箱の記事」を下書きに戻しました。/u);

  // 保存していない定義の変更があるときは、背景・Esc・× で閉じる前に確かめる
  await click(byText('[role="tab"]', "コレクション"));
  await click(byText("button", "フィールドを追加"));
  const asked = [], originalConfirm = window.confirm;
  window.confirm = (message) => { asked.push(message); return false; };
  try {
    await act(async () => { document.querySelector('[role="dialog"]').dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    assert.ok(document.querySelector('[role="dialog"]'), "やめると閉じない（変更は残る）");
    assert.match(asked[0] ?? "", /保存していないコレクションの変更があります/u);
    window.confirm = (message) => { asked.push(message); return true; };
    await click(document.querySelector('[role="dialog"] button[aria-label="閉じる"]'));
    assert.equal(asked.length, 2);
  } finally { window.confirm = originalConfirm; }
  assert.equal(document.querySelector('[role="dialog"]'), null);
});

test("CMS の「⚙ 設定」は、見ているコレクションの定義とごみ箱で開き、保存した後もその一覧に戻る（#969）", async (t) => {
  const project = { id: "project-native", name: "架空の Studio サイト",
    site: { id: "site-native", name: "架空のサイト", domains: ["https://public.example.test"] }, members: [] };
  const root = `/projects/${project.id}/sites/${project.site.id}`, apiRoot = `/api${root}`, endpoint = `${apiRoot}/cms/v2`;
  const common = `${ORIGIN}/api/edit/v1/sites/${project.site.id}/operations`;
  const collection = (id, label) => ({ id, label, addLabel: "項目を追加", ordering: "publishedAt", pathPrefix: null, titleField: "title",
    slugField: null, imageField: null, subtitleField: null, capabilities: { create: true, duplicate: false, remove: true, unpublish: true, schedule: false, redirects: true },
    fields: [{ key: "title", fieldId: "title", label: "タイトル", type: "text", placement: "main" }] });
  let schema = { contractVersion: 2, siteId: project.site.id, schemaRevision: "initial", retiredFields: [], collections: [collection("posts", "お知らせ"), collection("shops", "お店")] };
  const trashLists = [];
  installDom(root);
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (url === "/api/session") return json({ status: "authenticated", subject: "example-owner", email: "owner@example.test" });
    if (url === "/api/config") return json({ managedProjectsEnabled: true, publicSitesOrigin: project.site.domains[0] });
    if (url === "/api/projects") return json({ status: "ready", entries: [{ project, summary: {
      ...directory.entries[0].summary, projectId: project.id, siteId: project.site.id, publishedUrl: project.site.domains[0] } }] });
    if (url === `${apiRoot}/dashboard`) return json(dashboard(project));
    if (url === `${common}/cms.schema`) return json({ collections: cmsLegacyCollections(schema) });
    for (const { id } of schema.collections) if (url === `${common}/cms.list/${id}`) return json({ collectionId: id, items: [] });
    if (url === `${endpoint}/discover`) return json({ siteId: project.site.id, contractVersion: 2, schemaRevision: "initial", operations: ["cms.schema.apply"] });
    if (!String(url).startsWith(endpoint)) return json({ error: "not_found" }, 404);
    const path = String(url).slice(endpoint.length + 1), input = JSON.parse(init.body);
    if (path === "cms.schema.read") return json(schema);
    if (path === "cms.release.current") return json({ snapshot: null, locale: "ja", routeTableRevision: "routes_initial", collectionRoot: "/s/native/cms", templatePaths: {} });
    if (path === "cms.schema.plan") {
      schema = { ...input.nextSchema, schemaRevision: "next", retiredFields: [] };
      return json({ status: "ready", plan: { operation: "cms.schema.apply", operationId: "schema_operation", siteId: project.site.id, confirmationToken: "token",
        candidate: { schema, changes: [], items: [], removedItems: [] } } });
    }
    if (path === "cms.schema.apply") return json({ status: "recorded", operationId: input.operationId, result: { schemaRevision: "next" } });
    if (path === "cms.items.list") { trashLists.push(input.collectionId); return json({ items: [], nextCursor: null }); }
    return json({ error: "not_found" }, 404);
  });
  await act(async () => { await import(`${pathToFileURL(bundle).href}?instance=${++instance}`); });
  await flush();
  await click(byText("button", "CMS"));
  const nav = (label) => [...document.querySelectorAll(".cw-nav button")].find((button) => button.querySelector(".cw-nav-label")?.textContent === label);
  for (let attempt = 0; attempt < 30 && !nav("お店"); attempt++) await flush();
  await click(nav("お店"));
  const settingsButton = () => [...document.querySelectorAll("button")].find((node) => node.getAttribute("aria-haspopup") === "dialog" && node.textContent.includes("設定"));
  await click(settingsButton());
  for (let attempt = 0; attempt < 20 && !document.querySelector(".studio-native-cms-schema"); attempt++) await flush();
  const shown = () => [...document.querySelectorAll(".studio-native-cms-schema select")].find((select) => [...select.options].some(({ value }) => value === "shops")).value;
  assert.equal(shown(), "shops", "先頭ではなく、見ていたコレクション");
  assert.deepEqual([...new Set(trashLists)], ["shops"], "ごみ箱も同じコレクション");
  await click(byText("button", "フィールドを追加"));
  await click(byText("button", "保存"));
  for (let attempt = 0; attempt < 20 && !/保存しました/u.test(document.querySelector('[role="dialog"]')?.textContent ?? ""); attempt++) await flush();
  assert.equal(shown(), "shops");
  await click(document.querySelector('[role="dialog"] button[aria-label="閉じる"]'));
  for (let attempt = 0; attempt < 20 && !nav("お店"); attempt++) await flush();
  assert.equal(nav("お店").getAttribute("aria-current"), "page", "作り直した後も同じ一覧を開く");
});

test("Studio-native の CMS 公開は、公開済みの応答で完了をすぐ出し、失敗は画面の表示にする（#528）", async (t) => {
  const project = { id: "project-native", name: "架空の Studio サイト",
    site: { id: "site-native", name: "架空のサイト", domains: ["https://public.example.test"] }, members: [] };
  const root = `/projects/${project.id}/sites/${project.site.id}`, apiRoot = `/api${root}`, endpoint = `${apiRoot}/cms/v2`;
  const common = `${ORIGIN}/api/edit/v1/sites/${project.site.id}/operations`;
  const schema = { contractVersion: 2, siteId: project.site.id, schemaRevision: "initial", retiredFields: [],
    collections: [{ id: "posts", label: "お知らせ", addLabel: "項目を追加", pathPrefix: null, titleField: "title",
      slugField: null, imageField: null, subtitleField: null, capabilities: { create: true, duplicate: false, remove: true, unpublish: true, schedule: false, redirects: true }, ordering: "publishedAt",
      fields: [{ key: "title", fieldId: "title", label: "タイトル", type: "text", placement: "main" }] }] };
  const itemId = "item_morning", revision = "rev_morning";
  const routeProblem = "公開する URL が、ほかのページか CMS 項目の URL と重なっています。項目のスラッグかページのパスを変えてから公開してください。";
  let published = false;
  const summary = () => ({ id: itemId, title: "海辺の朝", subtitle: null, imageUrl: null, path: null, status: published ? "published" : "draft",
    publishedAt: published ? at : null, updatedAt: at, updatedBy: null, scheduledAt: null, publishFailed: false, order: null });
  // 公開の応答を順に返す：入力の問題（422）・版の競合（409）・保存先の障害（503）・公開済み（200）。
  const publishResponses = [
    () => json({ error: "validation_failed", reason: routeProblem, failedUrl: "https://public.example.test/s/native/articles/clash",
      problems: [{ code: "route", message: routeProblem, url: "https://public.example.test/s/native/articles/clash" }] }, 422),
    () => json({ status: "conflict" }, 409),
    () => json({ error: "host_failure" }, 503),
    (body) => { published = true; return json({ status: "published", operationId: body.operationId,
      item: { ...summary(), version: revision, values: { title: "海辺の朝" } }, locales: ["ja"],
      warnings: [{ code: "translation-incomplete", message: "訳の無い欄か、日本語が変わった欄があります。英語は公開せず、日本語だけを公開しました。", fieldIds: ["title"] }] }); }
  ];
  const publishBodies = [], observed = [], commonCalls = [];
  installDom(root);
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (url === "/api/session") return json({ status: "authenticated", subject: "example-owner", email: "owner@example.test" });
    if (url === "/api/config") return json({ managedProjectsEnabled: true, publicSitesOrigin: project.site.domains[0] });
    if (url === "/api/projects") return json({ status: "ready", entries: [{ project, summary: {
      ...directory.entries[0].summary, projectId: project.id, siteId: project.site.id, publishedUrl: project.site.domains[0]
    } }] });
    if (url === `${apiRoot}/dashboard`) return json(dashboard(project));
    if (String(url).startsWith(common)) commonCalls.push(`${init.method ?? "GET"} ${String(url).slice(common.length + 1)}`);
    if (url === `${common}/cms.schema`) return json({ collections: cmsLegacyCollections(schema) });
    if (url === `${common}/cms.list/posts`) return json({ collectionId: "posts", items: [summary()] });
    if (url === `${common}/cms.read/posts/${itemId}`) return json({ item: { ...summary(), version: revision, values: { title: "海辺の朝" } } });
    if (url === `${common}/cms.publish-now/posts/${itemId}`) {
      const body = JSON.parse(init.body);
      publishBodies.push(body);
      return publishResponses.shift()(body);
    }
    if (url === `${endpoint}/discover`) return json({ siteId: project.site.id, contractVersion: 2, schemaRevision: "initial", operations: [] });
    if (!String(url).startsWith(endpoint)) return json({ error: "not_found" }, 404);
    observed.push(String(url).slice(endpoint.length + 1));
    return json({ error: "not_found" }, 404);
  });
  await act(async () => { await import(`${pathToFileURL(bundle).href}?instance=${++instance}`); });
  await flush();
  await click(byText("button", "CMS"));
  for (let attempt = 0; attempt < 30 && !document.querySelector(".cw-row-open"); attempt++) await flush();
  await click(document.querySelector(`.cw-row-open[data-item-id="${itemId}"]`));
  for (let attempt = 0; attempt < 20 && !byText("button", "公開する"); attempt++) await flush();
  const banner = () => document.querySelector(".cw-editor .cw-banner")?.textContent ?? document.querySelector(".cw-banner")?.textContent ?? "";
  const publish = async () => { await click(byText("button", "公開する")); for (let attempt = 0; attempt < 10; attempt++) await flush(); };
  // 状態は上の帯に 1 回だけ出す（右の列には重ねない、#910）
  const statusText = () => document.querySelector(".cw-editor-status")?.textContent ?? "";

  // 入力の問題（422）：公開できず、項目は下書きのまま。公開できない理由（reason）を画面に出す。
  await publish();
  assert.match(banner(), /公開できません。印のついた項目を直してください。/u);
  assert.ok(document.body.textContent.includes(routeProblem), "公開できない理由をその場に出す");
  assert.match(statusText(), /下書き/u);
  assert.ok(byText("button", "公開する"), "入力の問題の後も、直して公開し直せる");

  // 版の競合（409）：競合の帯を出し、最新を読み込むまで公開できない。
  await publish();
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /ほかの人が先に保存しました。/u);
  assert.equal(byText("button", "公開する").disabled, true, "競合の間は公開できない");
  await click(byText("button", "最新を読み込む"));
  assert.match(banner(), /最新の内容を読み込みました。/u);
  assert.equal(byText("button", "公開する").disabled, false);

  // 保存先の障害（503）：失敗の表示になり、公開中にしない。
  await publish();
  assert.match(banner(), /公開できませんでした。もう一度試してください。/u);
  assert.equal(byText("button", "公開中"), undefined, "失敗の後は公開中にしない");
  assert.match(statusText(), /下書き/u);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const itemReads = () => commonCalls.filter((call) => call.includes("cms.read/")).length, readsBeforePublish = itemReads();
  await publish();
  // 503 の後の再送は同じ操作 ID。422・409 のあと（結果が確定した後）は新しい操作 ID。
  const ids = publishBodies.map(({ operationId }) => operationId);
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, 3, "422・409 の後は別の操作 ID");
  assert.equal(ids[3], ids[2], "保存先の障害の後は、同じ操作 ID で公開し直す");
  assert.ok(publishBodies.every((body) => body.expectedVersion === revision));
  // 公開済みの応答なら、完了をすぐ出して「公開中」にする。英語を更新しなかったことは、強い色にせず控えめな一文だけ添える（#528）。
  assert.equal(document.querySelector(".cw-editor .cw-banner p").textContent, "公開しました。英語は更新していません。");
  assert.equal(document.querySelector(".cw-editor .cw-banner").getAttribute("data-tone"), "info");
  assert.equal(itemReads(), readsBeforePublish, "公開の応答の項目を使い、項目を読み直さない");
  assert.doesNotMatch(banner(), /少しかかります/u);
  assert.ok(byText("button", "公開中"), "公開中になる");
  assert.equal(byText("button", "公開中").disabled, true);
  assert.doesNotMatch(statusText(), /反映中/u);
  const statusReads = () => [...commonCalls, ...observed].filter((call) => /cms\.operation-status|cms\.release\.status/u.test(call));
  assert.deepEqual(statusReads(), [], "公開済みなら、状態を読み直さない");
  await act(async () => { t.mock.timers.tick(60_000); });
  for (let attempt = 0; attempt < 5; attempt++) await flush();
  t.mock.timers.reset();
  assert.deepEqual(statusReads(), [], "時間を進めても、状態を読み直さない");
  assert.match(banner(), /公開しました。/u);
});
