import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { applyKamakuraSiteImport, finalizeKamakuraSiteImport, prepareKamakuraSiteImport } from "../scripts/import-kamakura-site.mjs";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { EDITING_OPERATIONS } from "@niho/web/editing-api";
import { parseLocalizationItemResult, parseLocalizationListResult, parseLocalizationOverviewResult } from "../dist/localization-workspace-model.js";
import { cmsLocalizationItemKey } from "@niho/web/cms-v2";
import { renderPageToHtml } from "../dist/server.js";
import { readReleaseSettings, registeredManagedSite, registeredManagedSiteQuery, smokeStudio } from "../studio/release.mjs";
import { createPageEditingApiClient, EditingApiClientError } from "../dist/editing-client.js";
import { siteImportDigest } from "../dist/managed-site-import.js";
import { parseCollectionChooseResult, parseCollectionPublicUrls, parseCollectionUploadResult, sortCollectionItems } from "../dist/collection-model.js";
import { runPull, runPush } from "../cli/niho-edit-sync.mjs";
import { runImportHtml } from "../cli/niho-edit-import-html.mjs";
import { editDocument } from "../dist/editor-model.js";
import { claudeFailure, claudeTranslations, mockClaude } from "./claude-fixtures.mjs";

const { DatabaseSync } = await import("node:sqlite").catch(() => ({}));
const testWithD1 = DatabaseSync ? test : test.skip;
const MANAGEMENT_ORIGIN = "https://studio.example";
const PUBLIC_ORIGIN = "https://sites.example";
const OWNER = "managed-owner";
const OTHER = "managed-other";
const PUBLIC_EMBED_SCRIPT = "/_niho/niho-embeds-012345abcdef.js";
const PUBLIC_PRESENTATION_SCRIPT = "/_niho/presentation-012345abcdef.js";
const PUBLIC_FORMS_SCRIPT = "/_niho/forms-012345abcdef.js";
// Cloudflare の試験用の Turnstile の site key（常に通る）。
const TEST_TURNSTILE_SITE_KEY = "1x00000000000000000000AA";
const SERVICE_CLIENT = `${"c".repeat(32)}.access`;
const SERVICE_SECRET = "e".repeat(64);

const migrationDirectory = new URL("../studio/migrations/", import.meta.url);
const migrations = await Promise.all((await readdir(migrationDirectory)).filter((name) => name.endsWith(".sql")).sort().map((name) => readFile(new URL(name, migrationDirectory), "utf8")));
const bundle = await build({
  stdin: {
    contents: 'export { default } from "./studio/worker.ts"; export { default as publicWorker, publishedSiteRequest } from "./studio/public-sites-worker.ts"; export { managedCmsApi } from "./studio/managed-cms.ts"; export { CmsStore } from "./studio/managed-cms-store.ts"; export { releaseImpacts } from "./studio/managed-cms-release.ts"; export { initializePublicNihoEmbeds } from "./studio/public-niho-embeds.ts"; export { managedPublicBlocks, planManagedPublicRender } from "./studio/managed-public-policy.ts"; export { renderManagedPage } from "./studio/managed-page-publication.ts"; export { emptyManagedPublicPolicy } from "./studio/managed-embed-contract.ts"; export { inspectManagedHtmlSeo } from "./src/managed-html-seo-checks.ts"; export { readImageDimensions } from "./studio/managed-assets.ts"; export { managedFontText } from "./studio/managed-public-fonts.ts"; export { registerFontSubsetter, rebuildManagedFontSubsets, unicodeRangeOf } from "./studio/managed-font-subset-build.ts"; export { readPublishedEdition } from "./studio/managed-edition.ts"; export { commitPublication } from "./studio/managed-publication-commit.ts"; export { managedRouteRenders } from "./studio/managed-page-publication.ts";',
    resolveDir: fileURLToPath(new URL("..", import.meta.url))
  },
  bundle: true, format: "esm", platform: "node", target: "node22", write: false,
  define: { __PUBLIC_NIHO_EMBEDS_PATH__: JSON.stringify(PUBLIC_EMBED_SCRIPT), __PUBLIC_PRESENTATION_PATH__: JSON.stringify(PUBLIC_PRESENTATION_SCRIPT),
    __PUBLIC_FORMS_PATH__: JSON.stringify(PUBLIC_FORMS_SCRIPT), __PUBLIC_FORMS_SITE_KEY__: JSON.stringify(TEST_TURNSTILE_SITE_KEY),
    // 描画のコードの版。テストは globalThis の値を変えて、描画を変えた配備の後の公開を再現する。
    __STUDIO_RENDERER_VERSION__: "globalThis.__NIHO_TEST_RENDERER_VERSION__" },
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(`${process.cwd()}/studio-worker-test.mjs`);' }
});
// data: の URL で読み込むと、エラーの stack の1行が bundle 全体の長さ（数MB）になり、css-tree の stack の処理が正規表現の上限を超える。
const bundleDirectory = await mkdtemp(join(tmpdir(), "niho-studio-worker-test-")), bundleFile = join(bundleDirectory, "worker.mjs");
await writeFile(bundleFile, bundle.outputFiles[0].contents);
const { default: worker, publicWorker, publishedSiteRequest, managedCmsApi, CmsStore, initializePublicNihoEmbeds, managedPublicBlocks, planManagedPublicRender, emptyManagedPublicPolicy,
  renderManagedPage, inspectManagedHtmlSeo, releaseImpacts, readImageDimensions, readPublishedEdition, managedFontText, commitPublication, registerFontSubsetter, rebuildManagedFontSubsets, unicodeRangeOf,
  managedRouteRenders } = await import(pathToFileURL(bundleFile).href);
await rm(bundleDirectory, { recursive: true });
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "managed-test", alg: "RS256", use: "sig" };

async function fixture(t, { cms = false, restore, restoredObjects = [] } = {}) {
  const issuer = `https://access-${crypto.randomUUID()}.example`, audience = "managed-test";
  const now = Math.floor(Date.now() / 1000), encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const jwt = (claims) => {
    const input = `${encode({ alg: "RS256", kid: jwk.kid, typ: "JWT" })}.${encode({ iss: issuer, aud: audience, exp: now + 600, iat: now, type: "app", ...claims })}`;
    return `${input}.${sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url")}`;
  };
  const ownerToken = jwt({ sub: OWNER, email: "owner@example.test" }), otherToken = jwt({ sub: OTHER, email: "other@example.test" });
  const serviceToken = jwt({ sub: "", common_name: SERVICE_CLIENT });
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(String(url), `${issuer}/cdn-cgi/access/certs`);
    return Response.json({ keys: [jwk] });
  });
  const sqlite = new DatabaseSync(restore ?? ":memory:");
  const objects = new Map(restoredObjects), objectChecksums = new Map(), faults = {}, queryLog = [];
  const CMS_OBJECTS = {
    async put(key, value, options) {
      assert.equal(options.onlyIf.get("If-None-Match"), "*");
      if (objects.has(key)) return null;
      if (faults.put === "before") { delete faults.put; throw new Error("fixture put failure"); }
      const stored = value instanceof ReadableStream ? Buffer.from(await new Response(value).arrayBuffer()) : value;
      if (options.sha256) {
        const expected = Buffer.from(options.sha256), actual = createHash("sha256").update(stored).digest();
        if (!actual.equals(expected)) throw new Error("put: BadDigest (10037)");
        objectChecksums.set(key, expected.buffer.slice(expected.byteOffset, expected.byteOffset + expected.byteLength));
      }
      objects.set(key, stored);
      if (faults.put === "after") { delete faults.put; throw new Error("fixture ambiguous put"); }
      return { size: stored.byteLength ?? Buffer.byteLength(String(stored)), checksums: { ...(objectChecksums.has(key) ? { sha256: objectChecksums.get(key) } : {}) } };
    },
    async head(key) {
      if (!objects.has(key)) return null;
      const stored = objects.get(key);
      return { size: stored.byteLength ?? Buffer.byteLength(String(stored)), checksums: { ...(objectChecksums.has(key) ? { sha256: objectChecksums.get(key) } : {}) } };
    },
    async get(key) {
      if (faults.release && key.includes("/releases/")) { delete faults.release; throw new Error("fixture release object unavailable"); }
      if (faults.artifact && key.includes("/artifacts/")) { delete faults.artifact; throw new Error("fixture artifact unavailable"); }
      return objects.has(key) ? {
        json: async () => JSON.parse(objects.get(key)),
        text: async () => String(objects.get(key)),
        arrayBuffer: async () => new Response(objects.get(key)).arrayBuffer()
      } : null;
    }
  };
  t.after(() => sqlite.close());
  if (!restore) for (const migration of migrations) sqlite.exec(migration);
  const wrap = (query) => {
    const statement = sqlite.prepare(query);
    let params = [];
    return {
      query,
      bind(...values) {
        assert.ok(values.length <= 100, "D1 allows at most 100 bound parameters per query");
        params = values;
        return this;
      },
      async first() {
        return statement.get(...params) ?? null;
      },
      execute() {
        if (/^\s*(?:UPDATE|INSERT|DELETE)\b/u.test(query)) return { success: true, meta: statement.run(...params) };
        return { success: true, results: statement.all(...params) };
      },
      async all() {
        queryLog.push({ query, params: [...params] });
        if (faults.externalization && query.includes("UPDATE managed_page_versions")) {
          delete faults.externalization;
          throw new Error("fixture failed to update the page source pointer");
        }
        return this.execute();
      }
    };
  };
  const env = {
    STUDIO_PROJECT_CREATORS: "owner@example.test",
    ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience, PUBLIC_SITES_ORIGIN: PUBLIC_ORIGIN, PUBLIC_SITES_PREVIEW_ORIGIN: "https://preview.sites.example",
    CMS_OBJECTS,
    DB: { prepare: wrap, async batch(statements) {
      if (faults.managedProjectBatch) { const error = faults.managedProjectBatch; delete faults.managedProjectBatch; throw error; }
      if (faults.revokeOwnerBeforePublishCommit && statements[0]?.query.includes("INSERT INTO managed_site_audit")) {
        const { projectId, subject } = faults.revokeOwnerBeforePublishCommit;
        delete faults.revokeOwnerBeforePublishCommit;
        sqlite.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name) VALUES (?, 'backup-owner', 'owner', 'Backup owner')").run(projectId);
        sqlite.prepare("DELETE FROM project_members WHERE project_id = ? AND access_subject = ?").run(projectId, subject);
      }
      if (faults.beforePublicationBatch && statements.some(({ query }) => query.includes("UPDATE managed_site_publication_state"))) {
        const hook = faults.beforePublicationBatch;
        delete faults.beforePublicationBatch;
        hook(statements);
      }
      if (faults.beforePublicDomainBatch && statements[0]?.query.includes("NOT EXISTS (SELECT 1 FROM managed_site_hosts")) {
        const hook = faults.beforePublicDomainBatch;
        delete faults.beforePublicDomainBatch;
        hook(statements);
      }
      if (faults.revokePublishGrant && statements[0]?.query.includes("INSERT INTO managed_site_audit")) {
        sqlite.prepare("DELETE FROM studio_cli_grants WHERE client_id = ? AND capability = 'pages.publish'").run(SERVICE_CLIENT);
        delete faults.revokePublishGrant;
      }
      sqlite.exec("BEGIN");
      try {
        const result = statements.map((statement, index) => {
          if (index === 1 && statements[0]?.query.includes("UPDATE managed_site_styles")) {
            if (faults.revokeCmsPublishGrantAfterStyleUpdate) {
              sqlite.prepare("DELETE FROM studio_cli_grants WHERE client_id = ? AND capability = 'cms.publish'").run(SERVICE_CLIENT);
              delete faults.revokeCmsPublishGrantAfterStyleUpdate;
            }
            if (faults.advanceCmsGenerationAfterStyleUpdate) {
              const { siteId, generation } = faults.advanceCmsGenerationAfterStyleUpdate;
              sqlite.prepare("UPDATE managed_cms_state SET generation = ? WHERE site_id = ?").run(`${generation}-raced`, siteId);
              delete faults.advanceCmsGenerationAfterStyleUpdate;
            }
          }
          if (index === 1 && faults.batch && statements.some(({ query }) => query.includes("INSERT INTO managed_cms_receipts"))) {
            delete faults.batch;
            throw new Error("fixture aborted transaction");
          }
          const executed = statement.execute();
          if (index === 1 && faults.managedPublicationHistoryTriggerChanges
            && statement.query.includes("UPDATE managed_site_publication_state")) {
            delete faults.managedPublicationHistoryTriggerChanges;
            return { ...executed, meta: { ...executed.meta, changes: 2 } };
          }
          if (index === 3 && faults.managedSiteTriggerChanges) {
            delete faults.managedSiteTriggerChanges;
            return { ...executed, meta: { ...executed.meta, changes: 2 } };
          }
          return executed;
        });
        sqlite.exec("COMMIT");
        return result;
      }
      catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    } },
    ASSETS: { async fetch(request) {
      if ([PUBLIC_EMBED_SCRIPT, PUBLIC_PRESENTATION_SCRIPT, PUBLIC_FORMS_SCRIPT].includes(new URL(request.url).pathname)) return new Response("export {};", { headers: { "Content-Type": "text/javascript" } });
      return new Response('<div id="root"></div>', { headers: { "Content-Type": "text/html" } });
    } },
    KAMAKURA_SITE: { async fetch() { throw new Error("existing host must not be called"); } }
  };
  const serve = (request, ctx) => {
    const { origin } = new URL(request.url);
    if (origin === MANAGEMENT_ORIGIN || origin === env.LIVE_PREVIEW_ORIGIN) return worker.fetch(request, env, ctx);
    return publicWorker.fetch(request, { ...env, FORM_EMAIL: env.EMAIL }, ctx);
  };
  const send = (origin, method, path, body, options = {}) => {
    const headers = new Headers(options.headers);
    if (options.auth !== false) headers.set(options.cli && !options.service ? "cf-access-token" : "Cf-Access-Jwt-Assertion", options.token ?? ownerToken);
    if (body !== undefined) {
      headers.set("Content-Type", "application/json");
      if (!options.cli) { headers.set("Origin", MANAGEMENT_ORIGIN); headers.set("Sec-Fetch-Site", "same-origin"); }
    }
    return serve(new Request(`${origin}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), options.ctx);
  };
  const fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    if (headers.has("CF-Access-Client-Id")) {
      assert.equal(headers.get("CF-Access-Client-Id"), SERVICE_CLIENT);
      assert.equal(headers.get("CF-Access-Client-Secret"), SERVICE_SECRET);
      headers.delete("CF-Access-Client-Id"); headers.delete("CF-Access-Client-Secret");
      headers.set("Cf-Access-Jwt-Assertion", serviceToken);
    }
    return serve(new Request(url, { ...init, headers }));
  };
  return { sqlite, env, ownerToken, otherToken, serviceToken, send, fetch, objects, faults, queryLog, jwt };
}

async function body(response, status) {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
}

testWithD1("project creation requires an explicit operator in both GUI and CLI", async (t) => {
  const h = await fixture(t);
  const config = (token) => h.send(MANAGEMENT_ORIGIN, "GET", "/api/config", undefined, { token }).then((r) => body(r, 200));
  // Access が CLI の cf-access-token を検証した後、Worker に JWT assertion を渡す。
  const create = (token, cli) => h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "New", slug: "new", locale: "ja" },
    { token, headers: cli ? { "cf-access-token": token, "X-Studio-CMS-Version": "2" } : {} });
  const initialObjects = h.objects.size;
  delete h.env.STUDIO_PROJECT_CREATORS;
  assert.equal((await config(h.ownerToken)).canCreateProject, false);
  await body(await create(h.ownerToken, false), 403);
  h.env.STUDIO_PROJECT_CREATORS = " Owner@Example.test, operator@example.test, ";
  await body(await create(h.serviceToken, false), 401);
  assert.deepEqual(await config(h.otherToken), { managedProjectsEnabled: true, publicSitesOrigin: PUBLIC_ORIGIN, canCreateProject: false });
  await body(await create(h.otherToken, false), 403);
  await body(await create(h.otherToken, true), 403);
  assert.equal(h.objects.size, initialObjects);
  assert.equal((await config(h.ownerToken)).canCreateProject, true);
  await body(await create(h.ownerToken, true), 201);
  delete h.env.PUBLIC_SITES_ORIGIN;
  assert.equal((await config(h.ownerToken)).canCreateProject, false);
  await body(await create(h.ownerToken, false), 503);
});

testWithD1("only operators may receive owner invitations, accept them or be promoted", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Access", slug: "access", locale: "ja" }), 201);
  const base = `/api/projects/${site.projectId}/sites/${site.siteId}`;
  const post = (path, value, token = h.ownerToken) => h.send(MANAGEMENT_ORIGIN, "POST", base + path, value, { token });
  const invite = (role) => post("/invitations", { email: "other@example.test", role, expiresInDays: 7 });
  assert.equal((await body(await invite("owner"), 422)).error, "owner_requires_operator");
  h.env.STUDIO_PROJECT_CREATORS += ",other@example.test";
  const invitation = await body(await invite("owner"), 201);
  const token = new URL(invitation.invitationUrl).searchParams.get("token");
  h.env.STUDIO_PROJECT_CREATORS = "owner@example.test";
  await body(await post("/invitations/preview", { token }, h.otherToken), 404);
  await body(await post("/invitations/accept", { token }, h.otherToken), 409);
  await body(await post("/invitations/revoke", { invitationId: invitation.invitation.id }), 200);
  const editor = await body(await invite("editor"), 201);
  await body(await post("/invitations/accept", { token: new URL(editor.invitationUrl).searchParams.get("token") }, h.otherToken), 200);
  const promote = () => post("/members/role", { subject: OTHER, role: "owner" });
  await body(await promote(), 409);
  h.env.STUDIO_PROJECT_CREATORS += ",other@example.test";
  await body(await promote(), 200);
  const pending = await body(await post("/invitations", { email: "third@example.test", role: "editor", expiresInDays: 7 }, h.otherToken), 201);
  const third = h.jwt({ sub: "third", email: "third@example.test" });
  const link = { token: new URL(pending.invitationUrl).searchParams.get("token") };
  await body(await post("/invitations/preview", link, third), 200);
  h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject)
    VALUES (?, ?, ?, 'pages.read', ?)`).run(SERVICE_CLIENT, site.projectId, site.siteId, OTHER);
  const read = () => h.send(MANAGEMENT_ORIGIN, "GET", `/api/edit/v1/sites/${site.siteId}/operations/pages.read/home?locale=ja`,
    undefined, { cli: true, service: true, token: h.serviceToken });
  await body(await read(), 200);
  await body(await post("/members/role", { subject: OTHER, role: "editor" }), 200);
  await body(await read(), 403);
  await body(await post("/invitations/preview", link, third), 404);
  await body(await post("/invitations/accept", link, third), 409);
  await body(await promote(), 200);
  h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject)
    VALUES (?, ?, ?, 'pages.read', ?)`).run(SERVICE_CLIENT, site.projectId, site.siteId, OTHER);
  await body(await read(), 200);
  await body(await post("/members/remove", { subject: OTHER }), 200);
  await body(await read(), 403);
  await body(await post("/invitations/accept", link, third), 409);
});

testWithD1("invited editors can publish only their sites and removal revokes both preview links and site access", async (t) => {
  const h = await fixture(t, { cms: true });
  h.env.LIVE_PREVIEW_ORIGIN = "https://draft.example.test";
  h.env.LIVE_PREVIEW_SECRET = "preview-test-secret-0123456789abcdef";
  const a = await cmsSite(h, "tenant-a"), b = await cmsSite(h, "tenant-b");
  const base = (site) => `/api/projects/${site.projectId}/sites/${site.siteId}`;
  const guest = { token: h.otherToken };
  const member = (site, action, data, options) => h.send(MANAGEMENT_ORIGIN, "POST", base(site) + action, data, options);
  const invite = async (site) => {
    const result = await body(await member(site, "/invitations", { role: "editor", email: "other@example.test", expiresInDays: 7 }), 201);
    const token = new URL(result.invitationUrl).searchParams.get("token");
    await body(await member(site, "/invitations/accept", { token }, guest), 200);
  };
  const directory = async () => (await body(await h.send(MANAGEMENT_ORIGIN, "GET", "/api/projects", undefined, guest), 200))
    .entries.map(({ project }) => project.id).sort();
  const read = (site) => h.send(MANAGEMENT_ORIGIN, "GET", base(site) + "/editor/catalog", undefined, guest);
  await invite(a);
  assert.deepEqual(await directory(), [a.projectId]);
  await body(await read(a), 200);
  await body(await read(b), 403);
  await body(await read({ ...a, siteId: b.siteId }), 404);
  await body(await a.post("cms.schema.read", {}, guest), 200);
  await body(await b.post("cms.schema.read", {}, guest), 403);
  const cli = { ...guest, cli: true };
  const operation = (site, method, name, payload, options = cli) =>
    h.send(MANAGEMENT_ORIGIN, method, `/api/edit/v1/sites/${site.siteId}/operations/${name}`, payload, options);
  const pending = await body(await operation(a, "GET", "site.publication-changes"), 200);
  const selection = { expectedVersion: pending.version };
  await body(await operation(b, "POST", "site.publish", selection), 403);
  await body(await assetUploader(h)(b.siteId, pngBytes(1, 1), guest), 403);
  await body(await assetUploader(h)(a.siteId, pngBytes(1, 1), guest), 200);
  const grant = h.sqlite.prepare("INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject) VALUES (?, ?, ?, 'pages.read', ?)");
  grant.run(SERVICE_CLIENT, a.projectId, a.siteId, OWNER);
  const service = { cli: true, service: true, token: h.serviceToken };
  await body(await operation(b, "GET", "pages.read/home?locale=ja", undefined, service), 403);
  const before = b.pointer();
  assert.equal((await publishSite(h.send, a.siteId, cli)).status, "released");
  assert.equal(b.pointer(), before);
  await invite(b);
  assert.deepEqual(await directory(), [a.projectId, b.projectId].sort());
  const updated = await body(await operation(a, "GET", "site.publication-changes"), 200);
  const preview = await body(await operation(a, "POST", "site.publication-preview", { expectedVersion: updated.version }), 200);
  const view = await openPublicationPreview(h, preview.url);
  assert.equal((await view.get("/")).status, 200);
  assert.equal((await h.fetch(preview.url.replace("/tenant-a/", "/tenant-b/"), { redirect: "manual" })).status, 404);
  const live = await body(await operation(a, "POST", "site.live-preview.issue", { expectedVersion: 0 }, {}), 200);
  await body(await member(a, "/members/remove", { subject: "unknown" }), 409);
  assert.equal((await h.fetch(live.url, { redirect: "manual" })).status, 302);
  await body(await member(a, "/members/remove", { subject: OTHER }), 200);
  assert.deepEqual(await directory(), [b.projectId]);
  await body(await read(a), 403);
  await body(await read(b), 200);
  await body(await operation(a, "GET", "site.publication-changes"), 403);
  await body(await a.post("cms.schema.read", {}, guest), 403);
  assert.equal((await view.get("/")).status, 404);
  assert.equal((await h.fetch(live.url, { redirect: "manual" })).status, 404);
  assert.equal((await h.fetch(`${PUBLIC_ORIGIN}/s/tenant-a/`)).status, 200);
  const fresh = await body(await operation(a, "POST", "site.publication-preview", { expectedVersion: updated.version }, {}), 200);
  assert.equal((await (await openPublicationPreview(h, fresh.url)).get("/")).status, 200);
});

/** サイトの公開（#528）。未公開の変更の一覧の版で、未公開の変更をまとめて公開する。 */
async function publishSite(send, siteId, options = {}) {
  const operations = `/api/edit/v1/sites/${encodeURIComponent(siteId)}/operations/`;
  const changes = await body(await send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes", undefined, options), 200);
  return body(await send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: changes.version }, options), 200);
}

test("managed public head resizes migrated OG images and falls back to the site favicon", async () => {
  const media = "https://kamakura-media.niho.life";
  const db = { prepare() { return { bind() { return this; }, async all() { return { success: true, results: [] }; } }; } };
  const policy = { ...emptyManagedPublicPolicy(), resourceOrigins: [media], seo: { ...emptyManagedPublicPolicy().seo, favicon: `${media}/studio/os-assets/site-icon` } };
  const render = (meta) => renderManagedPage({ db, policy, origin: PUBLIC_ORIGIN, prefix: "", path: "/", alternatePath: "/", publicPath: "/", siteName: "Head test", embeds: [],
    document: { schemaVersion: 1, siteId: "head-test", pageId: "home", locale: "en", revision: 1, title: "Head test", tokens: {}, body: [], meta } });
  const migrated = await render({ ogImage: { src: `${media}/studio/os-assets/d2da006e-46eb-41db-a5a2-cb7b4e9159f3`, alt: "" } });
  assert.ok(migrated.html.includes(`<meta property="og:image" content="${media}/cdn-cgi/image/width=1200,format=auto/studio/os-assets/d2da006e-46eb-41db-a5a2-cb7b4e9159f3">`));
  assert.ok(migrated.html.includes('<meta property="og:locale" content="en_US">'));
  assert.ok(migrated.html.includes(`<link rel="icon" href="${media}/studio/os-assets/site-icon">`));
  assert.ok(migrated.html.includes(`<link rel="apple-touch-icon" href="${media}/studio/os-assets/site-icon">`));
  assert.match(migrated.contentSecurityPolicy, /img-src https:\/\/kamakura-media\.niho\.life;/u);
  const animated = await render({ ogImage: { src: `${media}/studio/os-assets/loop.gif`, alt: "" }, favicon: `${media}/studio/os-assets/page-icon` });
  assert.ok(animated.html.includes(`<meta property="og:image" content="${media}/studio/os-assets/loop.gif">`));
  assert.ok(animated.html.includes(`<link rel="icon" href="${media}/studio/os-assets/page-icon">`));
  assert.ok(!animated.html.includes("site-icon"));
});

test("public runtimes answer a previous deploy's name with the current runtime without immutable caching", async () => {
  // 静的 asset binding の代わり。この配備の版付きの名前と、版の無い写しだけを持つ（#777）
  const files = new Map([[PUBLIC_EMBED_SCRIPT, "current embeds"], ["/_niho/niho-embeds.js", "current embeds"],
    [PUBLIC_PRESENTATION_SCRIPT, "current presentation"], ["/_niho/presentation.js", "current presentation"]]);
  const requested = [];
  const env = { ASSETS: { async fetch(request) {
    const path = new URL(request.url).pathname;
    requested.push(path);
    return files.has(path) ? new Response(files.get(path), { headers: { "Content-Type": "text/javascript" } }) : new Response(null, { status: 404 });
  } }, DB: { prepare: () => ({ bind: () => ({ all: async () => ({ success: true, results: [] }) }) }) } };
  const get = (path, init) => publishedSiteRequest(new Request(`https://site.example.test${path}`, init), env);

  const current = await get(PUBLIC_EMBED_SCRIPT);
  assert.equal(current.status, 200);
  assert.equal(await current.text(), "current embeds");
  assert.equal(current.headers.get("Cache-Control"), "public, max-age=31536000, immutable");

  for (const [path, body] of [["/_niho/niho-embeds-fedcba987654.js", "current embeds"], ["/_niho/presentation-fedcba987654.js", "current presentation"]]) {
    const previous = await get(path);
    assert.equal(previous.status, 200, path);
    assert.equal(await previous.text(), body);
    assert.equal(previous.headers.get("Cache-Control"), "no-cache");
    assert.equal(previous.headers.get("Content-Type"), "text/javascript");
    assert.equal(previous.headers.get("X-Robots-Tag"), "noindex, nofollow");
  }
  const head = await get("/_niho/niho-embeds-fedcba987654.js", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  // 種類の写しが無ければ 404。許可していない種類や形・query 付きは binding を読まずに断る
  assert.equal((await get("/_niho/forms-fedcba987654.js")).status, 404);
  requested.length = 0;
  for (const path of ["/_niho/niho-embeds.js", "/_niho/other-fedcba987654.js", "/_niho/niho-embeds-FEDCBA987654.js",
    "/_niho/niho-embeds-fedcba98765.js", "/_niho/../niho-embeds-fedcba987654.js", `${PUBLIC_EMBED_SCRIPT}?v=1`]) {
    const response = await get(path);
    assert.notEqual(response.status, 200, path);
  }
  assert.deepEqual(requested, []);
});

test("managed HTML SEO checks flag a missing alt attribute and accept intentional empty alt", () => {
  const inspect = (html) => inspectManagedHtmlSeo(html, { locale: "ja", pageUrl: "https://studio.example/page", knownPaths: ["/page"] });
  assert.deepEqual(inspect('<img src="/decorative.svg" alt="">'), []);
  assert.deepEqual(inspect('<img src="/informative.svg">').map(({ code }) => code), ["missing-alt"]);
});

test("the English page check ignores Japanese inside elements marked with another lang", () => {
  const inspect = (html) => inspectManagedHtmlSeo(`<html lang="en"><body>${html}</body></html>`,
    { locale: "en", pageUrl: "https://studio.example/en", knownPaths: ["/", "/en"] }).map(({ code }) => code);
  assert.deepEqual(inspect('<p>Hello</p><nav aria-label="Language"><a href="/" hreflang="ja" lang="ja">日本語</a></nav>'), [],
    "the language switch names the other language in that language");
  assert.deepEqual(inspect('<div lang="ja-JP"><div>入れ子</div>鎌倉</div><p>After</p>'), []);
  assert.deepEqual(inspect('<div lang="ja"><div>入れ子</div></div><p>鎌倉</p>'), ["japanese-in-english"], "text after the Japanese element still counts");
  assert.deepEqual(inspect('<div lang="ja"><span lang="en">英語として書いた</span></div>'), ["japanese-in-english"]);
  assert.deepEqual(inspect('<p>残り</p>'), ["japanese-in-english"]);
  assert.deepEqual(inspect('<p lang="">空の言語</p>'), ["japanese-in-english"]);
});

test("managed public HTML uses a local system font stack without web font requests", async () => {
  const document = { schemaVersion: 1, siteId: "font-test", pageId: "home", locale: "ja", revision: 1, title: "Font test", tokens: {}, body: [] };
  const db = { prepare() { return { bind() { return this; }, async all() { return { success: true, results: [] }; } }; } };
  const rendered = await renderManagedPage({ db, document, policy: emptyManagedPublicPolicy(), origin: PUBLIC_ORIGIN,
    prefix: "", path: "/", alternatePath: "/", publicPath: "/", siteName: "Font test", embeds: [] });
  assert.match(rendered.html, /<style>html\{font-family:system-ui,-apple-system,BlinkMacSystemFont/u);
  assert.match(rendered.contentSecurityPolicy, /font-src 'none'/u);
  assert.doesNotMatch(rendered.html, /@font-face|text-decoration:none/u);
  // GA4 の測定 ID が無いサイトには Google の接続先を足さない。
  assert.doesNotMatch(rendered.contentSecurityPolicy + rendered.html, /google|gtag/u);
});

test("managed public HTML links the site font stylesheet only on pages that use its families", async () => {
  const face = (family, url, extra = {}) => ({ family, sources: [{ url, format: "woff2" }], ...extra });
  const siteStyles = {
    tokens: { body: { type: "fontFamily", value: "KS Maru L, sans-serif" } },
    textStyles: { label: { base: { fontFamily: "Nunito" }, responsive: [{ minWidth: 960, declarations: { fontFamily: { token: "body" } } }] } },
    fonts: [
      face("KS Maru L", "https://media.example.test/fonts/v1/a1-maru-0.woff2", { unicodeRange: "U+3041-3096", display: "swap" }),
      face("Nunito", "https://media.example.test/fonts/v2/nunito.woff2?v=b2", { weight: 700 }),
      face("Nunito", "https://other.example.test/nunito.woff2", { weight: 500 }),
      face("Lato", "https://media.example.test/fonts/lato/c3-lato.woff2")
    ]
  };
  const page = (style) => ({ schemaVersion: 1, siteId: "font-test", pageId: "home", locale: "ja", revision: 1, title: "Font test", tokens: {}, body: [
    { type: "element", id: "label", tag: "p", ...(style ? { style } : {}), children: [{ type: "text", text: "ひらがな" }] }
  ] });
  const db = { prepare() { return { bind() { return this; }, async all() { return { success: true, results: [] }; } }; } };
  const policy = { ...emptyManagedPublicPolicy(), resourceOrigins: ["https://media.example.test"] };
  const render = (document, prefix = "") => renderManagedPage({ db, document, policy, siteStyles, origin: PUBLIC_ORIGIN,
    prefix, path: "/", alternatePath: "/", publicPath: `${prefix}/`, siteName: "Font test", embeds: [] });

  const rendered = await render(page({ textStyle: "label" }), "/s/fonts");
  const stylesheet = rendered.fontStylesheet;
  // CSS はサイト共通（ページの文字で絞らない）。許可外 origin の定義は入れない。
  assert.equal(stylesheet.css, [
    '@font-face{font-family:"KS Maru L";font-display:swap;unicode-range:U+3041-3096;src:url("https://media.example.test/fonts/v1/a1-maru-0.woff2") format("woff2");}',
    '@font-face{font-family:"Nunito";font-weight:700;src:url("https://media.example.test/fonts/v2/nunito.woff2?v=b2") format("woff2");}',
    '@font-face{font-family:"Lato";src:url("https://media.example.test/fonts/lato/c3-lato.woff2") format("woff2");}'
  ].join("\n"));
  assert.equal(stylesheet.digest, createHash("sha256").update(stylesheet.css).digest("hex"));
  assert.ok(rendered.html.includes('<link rel="stylesheet" href="/s/fonts/_niho/fonts.css"></body>'));
  assert.doesNotMatch(rendered.html, /@font-face/u);
  const csp = rendered.contentSecurityPolicy.split("; ");
  // CSS はサイト共通でも、font-src はページが参照する family（KS Maru L・Nunito）のディレクトリだけ。Lato の分は開けない。
  assert.equal(csp.find((rule) => rule.startsWith("font-src ")), "font-src https://media.example.test/fonts/v1/ https://media.example.test/fonts/v2/");
  assert.equal(csp.find((rule) => rule.startsWith("style-src ")), "style-src 'self' 'unsafe-inline'");

  // 書体の family を参照しないページは CSS を読まず、font-src も開けない。
  const plain = await render(page());
  assert.equal(plain.fontStylesheet, null);
  assert.doesNotMatch(plain.html, /rel="stylesheet"/u);
  assert.match(plain.contentSecurityPolicy, /style-src 'unsafe-inline'; .*font-src 'none'/u);
  // 許可済み origin が無ければ、書体の定義があっても CSS を作らない。
  const withoutPolicy = await renderManagedPage({ db, document: page({ textStyle: "label" }), policy: emptyManagedPublicPolicy(), siteStyles, origin: PUBLIC_ORIGIN,
    prefix: "", path: "/", alternatePath: "/", publicPath: "/", siteName: "Font test", embeds: [] });
  assert.equal(withoutPolicy.fontStylesheet, null);
  assert.match(withoutPolicy.contentSecurityPolicy, /font-src 'none'/u);
  // サブセットを作る family を使うページは、同じ origin の WOFF2 を読めるよう font-src に 'self' を足す。
  const subsetFrom = { url: "https://media.example.test/fonts/source/maru.ttf", sha256: "b".repeat(64) };
  const subsetStyles = { ...siteStyles, fonts: [...siteStyles.fonts, { family: "KS Maru L", sources: [], weight: "100 900", display: "swap", subsetFrom }] };
  const withSubset = await renderManagedPage({ db, document: page({ textStyle: "label" }), policy, siteStyles: subsetStyles, origin: PUBLIC_ORIGIN,
    prefix: "", path: "/", alternatePath: "/", publicPath: "/", siteName: "Font test", embeds: [] });
  assert.equal(withSubset.fontStylesheet.css, stylesheet.css, "the subset face is not part of the published stylesheet");
  assert.equal(withSubset.contentSecurityPolicy.split("; ").find((rule) => rule.startsWith("font-src ")),
    "font-src 'self' https://media.example.test/fonts/v1/ https://media.example.test/fonts/v2/");
  const onlySubset = await renderManagedPage({ db, document: page({ base: { fontFamily: "Noto Serif JP" } }), policy, origin: PUBLIC_ORIGIN,
    siteStyles: { fonts: [{ family: "Noto Serif JP", sources: [], subsetFrom }] }, prefix: "", path: "/", alternatePath: "/", publicPath: "/", siteName: "Font test", embeds: [] });
  // 分割版の無い family でも書体 CSS を読む（サブセットの面は公開 Worker が CSS の後ろに足す）。
  assert.ok(onlySubset.html.includes('<link rel="stylesheet" href="/_niho/fonts.css"></body>'));
  assert.match(onlySubset.contentSecurityPolicy, /font-src 'self'; /u);
  assert.match(onlySubset.contentSecurityPolicy, /style-src 'self' 'unsafe-inline'/u);
});

test("managed public HTML resets the body margin and applies the migrated reset to framed pages", async () => {
  const element = (id, tag, children = [], extra = {}) => ({ type: "element", id, tag, children, ...extra });
  const text = (value) => ({ type: "text", text: value });
  const document = { schemaVersion: 1, siteId: "reset-test", pageId: "home", locale: "ja", revision: 1, title: "Reset test", tokens: {}, body: [
    element("lead", "p", [text("本文")]),
    element("list", "ul", [element("item", "li", [text("項目")])]),
    element("figure", "figure", [element("photo", "img", [], { attrs: { src: "/wide.png", alt: "写真" } })]),
    element("more", "details", [element("more-summary", "summary", [text("もっとみる")]), element("more-item", "div", [text("隠れる")])],
      { style: { base: { display: "grid" } } })
  ] };
  const db = { prepare() { return { bind() { return this; }, async all() { return { success: true, results: [] }; } }; } };
  const render = (siteStyles) => renderManagedPage({ db, document, policy: emptyManagedPublicPolicy(), origin: PUBLIC_ORIGIN,
    prefix: "", path: "/", alternatePath: "/", publicPath: "/", siteName: "Reset test", embeds: [], ...(siteStyles ? { siteStyles } : {}) });
  const computed = (html) => {
    const dom = new JSDOM(html), { window } = dom, node = (id) => window.document.querySelector(`[data-nw-node="${id}"]`);
    const style = (target) => window.getComputedStyle(target);
    const result = { body: style(window.document.body).marginTop, paragraph: style(node("lead")).marginTop, figure: style(node("figure")).marginLeft,
      list: style(node("list")).listStyle || style(node("list")).listStyleType, link: style(node("lead")).textDecorationLine, image: style(node("photo")).maxWidth,
      details: style(node("more")).display, hidden: style(node("more-item")).display, summary: style(node("more-summary")).display };
    window.close();
    return result;
  };

  // 枠の無いページ: 編集画面と同じ body の余白 0 と、閉じた details の中身を隠す規則だけを足す。
  const plain = computed((await render()).html);
  assert.equal(plain.body, "0px");
  assert.equal(plain.details, "grid");
  assert.equal(plain.hidden, "none");
  assert.notEqual(plain.summary, "none");
  assert.notEqual(plain.paragraph, "0px");
  assert.notEqual(plain.image, "100%");

  // 枠のあるページ: 移行元の SitePresentation と同じ reset（neutral-v1）で描く。
  const framed = computed((await render({ frame: { ja: { header: [], footer: [] } } })).html);
  assert.deepEqual(framed, { ...framed, body: "0px", paragraph: "0px", figure: "0px", list: "none", image: "100%", details: "grid", hidden: "none" });
  assert.notEqual(framed.summary, "none");
});

/** 選択内容プレビューの URL を開き、token を cookie に移した後の閲覧を返す。`path` は接頭辞を除いた path。 */
async function openPublicationPreview(h, url) {
  const handoff = await h.fetch(url, { redirect: "manual" });
  assert.equal(handoff.status, 302);
  const cookie = handoff.headers.get("Set-Cookie").split(";", 1)[0], first = new URL(handoff.headers.get("Location"));
  const prefix = /^\/publication\/[^/]+\/[a-f0-9]{32}/u.exec(first.pathname)[0];
  return { prefix, first: first.pathname.slice(prefix.length),
    get: (path) => h.fetch(first.origin + prefix + path, { headers: { Cookie: cookie }, redirect: "manual" }) };
}
/** 描いた route の path を集める。 */
async function renderedRoutes(run) {
  const paths = [];
  managedRouteRenders.observe = ({ path }) => paths.push(path);
  try { return { result: await run(), paths }; } finally { managedRouteRenders.observe = undefined; }
}
const STALE_PREVIEW = /プレビューに含めた内容が変わったか、サイトが公開されたため、このリンクは使えません。/u;
async function assertStalePreview(response) {
  assert.equal(response.status, 409);
  assert.match(await response.text(), STALE_PREVIEW);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("X-Robots-Tag"), "noindex, nofollow");
}
async function pageChange(send, change) {
  const { version } = await body(await send("GET", change.action === "create" ? "/catalog" : `/${change.target.pageId}`), 200);
  return body(await send("POST", "/page-changes", { change, expectedVersion: version }), 200);
}

async function setFixturePublicPolicy(h, site, settings) {
  const path = `/api/projects/${site.projectId}/sites/${site.siteId}/editor/public-settings`;
  const { version } = await body(await h.send(MANAGEMENT_ORIGIN, "GET", path), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", path, { expectedVersion: version, settings }), 200);
}
async function setFixturePublicDomain(h, site, domain, noindex = true) {
  const path = `/api/projects/${site.projectId}/sites/${site.siteId}/editor/public-domain`;
  const { version } = await body(await h.send(MANAGEMENT_ORIGIN, "GET", path), 200);
  return body(await h.send(MANAGEMENT_ORIGIN, "POST", path, { expectedVersion: version, domain, noindex }), 200);
}

testWithD1("managed directory cards follow the published home cover through edits, publication and rollback", async (t) => {
  const h = await fixture(t);
  const slug = "cover-directory", media = "https://media.example.test";
  const homeCover = `${media}/home.jpg?width=1200&format=webp`, siteCover = `${media}/site.jpg`;
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Cover directory", slug, locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const list = async (options) => body(await h.send(MANAGEMENT_ORIGIN, "GET", "/api/projects", undefined, options), 200);
  const summary = async () => (await list()).entries.find(({ project }) => project.id === site.projectId).summary;
  const browser = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, api + path, input);
  const setHomeCover = async (src) => {
    const { document, version } = await body(await browser("GET", "/home"), 200);
    if (src) document.meta = { ...document.meta, ogImage: { src, alt: "Home cover" } };
    else delete document.meta.ogImage;
    await body(await browser("PUT", "/home/draft", { expectedVersion: version, document }), 200);
  };
  const publicCover = async (url) => {
    const response = await h.fetch(url, { headers: { "Cache-Control": "no-cache" } });
    assert.equal(response.status, 200);
    return new JSDOM(await response.text()).window.document.querySelector('meta[property="og:image"]')?.content;
  };

  await setFixturePublicPolicy(h, site, { frameOrigins: [], resourceOrigins: [media],
    seo: { ...emptyManagedPublicPolicy().seo, defaultOgImage: siteCover } });
  await setHomeCover(homeCover);
  assert.equal((await summary()).thumbnail, null);
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  const firstRelease = (await body(await browser("GET", "/publication-history"), 200)).currentReleaseId;

  const get = h.env.CMS_OBJECTS.get.bind(h.env.CMS_OBJECTS);
  const reads = [];
  let failNext = true;
  t.mock.method(h.env.CMS_OBJECTS, "get", async (key, options) => {
    if (!options?.range) return get(key);
    reads.push({ key, ...options.range });
    if (failNext) { failNext = false; throw new Error("fixture R2 read failed"); }
    const object = await get(key);
    return object && { arrayBuffer: async () => (await object.arrayBuffer()).slice(0, options.range.length) };
  });
  assert.deepEqual((await list({ token: h.otherToken })).entries, []);
  assert.equal(reads.length, 0, "unauthorized projects do not read public artifacts for the list");
  assert.equal((await summary()).thumbnail, null, "an unavailable artifact only suppresses its thumbnail");
  assert.equal((await summary()).thumbnail.url, homeCover);
  assert.equal(await publicCover(`${PUBLIC_ORIGIN}/s/${slug}/`), homeCover);
  assert.equal(reads.length, 2, "a transient failure can be retried");
  assert.match(reads[1].key, /\/artifacts\/.*\.html$/u);
  assert.deepEqual({ offset: reads[1].offset, length: reads[1].length }, { offset: 0, length: 256 * 1024 });

  await setHomeCover(null);
  assert.equal((await summary()).thumbnail.url, homeCover, "a draft does not change the public directory card");
  assert.equal(reads.length, 2, "an unchanged public manifest uses the cached result");
  const domain = await body(await browser("GET", "/public-domain"), 200);
  await body(await browser("POST", "/public-domain", { expectedVersion: domain.version, domain: "covers.example.test", pathPrefix: "/guide", noindex: true }), 200);
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  assert.equal((await summary()).thumbnail.url, siteCover);
  assert.equal(await publicCover("https://covers.example.test/guide/"), siteCover);
  assert.equal(reads.length, 3);

  const current = (await body(await browser("GET", "/publication-history"), 200)).currentReleaseId;
  assert.equal((await body(await browser("POST", "/rollback", { expectedVersion: current, releaseId: firstRelease }), 200)).status, "rolled_back");
  assert.equal((await summary()).thumbnail.url, homeCover);

  await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Landing", path: "/landing" });
  await pageChange(browser, { action: "visibility", target: { siteId: site.siteId, pageId: "home", locale: "ja" }, visibility: "private" });
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  assert.equal((await summary()).thumbnail, null, "another published page does not supply a missing top's image");

  const redirects = await body(await browser("GET", "/redirects"), 200);
  await body(await browser("PUT", "/redirects", { expectedVersion: redirects.version, redirects: [{ locale: "ja", fromPath: "/", toPath: "/landing" }] }), 200);
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  const redirected = await h.fetch("https://covers.example.test/guide/", { headers: { "Cache-Control": "no-cache" } });
  assert.equal(redirected.status, 301);
  assert.equal(redirected.headers.get("Location"), "https://covers.example.test/guide/landing");
  assert.equal((await summary()).thumbnail.url, await publicCover(redirected.headers.get("Location")));
});

testWithD1("the managed editor's font policy follows only its site's approved resource origins", async (t) => {
  const h = await fixture(t);
  const createSite = async (slug) => body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: slug, slug, locale: "ja" }), 201);
  const site = await createSite("editor-fonts"), other = await createSite("other-editor-fonts");
  const editorPath = (site) => `/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const fontPolicy = async (path) => {
    const response = await h.send(MANAGEMENT_ORIGIN, "GET", path);
    assert.equal(response.status, 200);
    return response.headers.get("Content-Security-Policy").split("; ").find((directive) => directive.startsWith("font-src "));
  };
  await setFixturePublicPolicy(h, site, { frameOrigins: ["https://frame.example.test"], resourceOrigins: ["https://fonts.example.test"] });
  assert.equal(await fontPolicy(editorPath(site)), "font-src 'self' https://fonts.example.test");
  assert.equal(await fontPolicy(editorPath(other)), "font-src 'self'");
  assert.equal(await fontPolicy(editorPath(site).replace(/\/editor$/u, "")), "font-src 'self'");
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "GET", editorPath(site), undefined, { token: h.otherToken })).status, 403);
  await setFixturePublicPolicy(h, site, { frameOrigins: [], resourceOrigins: [] });
  assert.equal(await fontPolicy(editorPath(site)), "font-src 'self'");
});

testWithD1("the managed editor allows only Google Maps embed paths for its map preview", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "editor-maps", slug: "editor-maps", locale: "ja" }), 201);
  const editorPath = `/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const editor = await h.send(MANAGEMENT_ORIGIN, "GET", editorPath);
  assert.equal(editor.status, 200);
  const csp = editor.headers.get("Content-Security-Policy");
  const framePolicy = csp.split("; ").find((directive) => directive.startsWith("frame-src "));
  assert.equal(framePolicy, "frame-src 'self' https://niho.life/embed/ https://www.google.com/maps https://www.google.com/maps/ https://maps.google.com/maps");
  assert.doesNotMatch(framePolicy, /https:\s*(?:;|$)|googleusercontent|google\.com(?!\/maps)/u);
  const dashboard = await h.send(MANAGEMENT_ORIGIN, "GET", `/projects/${site.projectId}/sites/${site.siteId}`);
  assert.equal(dashboard.status, 200);
  assert.doesNotMatch(dashboard.headers.get("Content-Security-Policy"), /google\.com/u);
});

testWithD1("a site styles save stores only the changed part, and a part saved before is not stored again (#528)", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Style parts", slug: "style-parts", locale: "ja" }), 201);
  const stylesPath = `/api/edit/v1/sites/${site.siteId}/operations/site.styles`;
  const read = async () => body(await h.send(MANAGEMENT_ORIGIN, "GET", `${stylesPath}.read`), 200);
  const edit = async (edits) => {
    const saved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${stylesPath}.edit`, { expectedVersion: (await read()).draft.version, edits }), 200);
    assert.equal(saved.status, "saved", JSON.stringify(saved));
    return saved;
  };
  const retained = () => h.sqlite.prepare("SELECT retained_bytes FROM managed_site_styles WHERE site_id = ?").get(site.siteId).retained_bytes;
  const parts = () => [...h.objects.keys()].filter((key) => key.startsWith(`sites/${site.siteId}/site-styles/parts/`)).length;
  const footer = (label) => ({ header: [], footer: [{ type: "element", id: "parts-footer", tag: "footer", children: [{ type: "text", text: `${label} ${"共通の枠".repeat(3000)}` }] }] });
  const frameBytes = Buffer.byteLength(JSON.stringify(footer("Footer")));
  await edit([{ type: "frame", locale: "ja", value: footer("Footer") }]);
  const afterFrame = retained();
  assert.ok(afterFrame > frameBytes && afterFrame < frameBytes + 1024, `the frame part and a small list: ${afterFrame}`);
  assert.equal(parts(), 1);
  const version = (await read()).draft.version;
  assert.equal(JSON.parse(h.objects.get(`sites/${site.siteId}/site-styles/${version}.json`)).format, "site-styles-parts/1");

  // 色を1つ変えても、共通の枠は保存し直さない。
  await edit([{ type: "set", styleKind: "token", name: "brand", value: { type: "color", value: "#0055aa" } }]);
  const afterToken = retained();
  assert.ok(afterToken - afterFrame < 1024, `only the tokens part and the list: ${afterToken - afterFrame}`);
  assert.equal(parts(), 2);
  await edit([{ type: "set", styleKind: "token", name: "brand", value: { type: "color", value: "#aa5500" } }]);
  assert.equal(parts(), 3);
  // 前に保存した内容に戻すと、部分は増えず、一覧の分だけ増える。
  const beforeRevert = retained();
  await edit([{ type: "set", styleKind: "token", name: "brand", value: { type: "color", value: "#0055aa" } }]);
  assert.equal(parts(), 3);
  assert.ok(retained() - beforeRevert < 512, "a part saved before is not stored or counted again");
  const current = await read();
  assert.deepEqual(current.draft.styles.tokens.brand, { type: "color", value: "#0055aa" });
  assert.deepEqual(current.draft.styles.frame.ja, footer("Footer"));

  // 旧形式（styles 全体を1つの blob）の版も読み、次の保存から部分に分ける。
  const legacyJson = JSON.stringify(current.draft.styles), legacyVersion = `style.${crypto.randomUUID()}`;
  const legacyKey = `sites/${encodeURIComponent(site.siteId)}/site-styles/${legacyVersion}.json`;
  h.objects.set(legacyKey, legacyJson);
  h.sqlite.prepare("UPDATE managed_site_styles SET draft_version = ?, draft_key = ?, draft_digest = ? WHERE site_id = ?")
    .run(legacyVersion, legacyKey, createHash("sha256").update(legacyJson).digest("hex"), site.siteId);
  assert.deepEqual((await read()).draft.styles, current.draft.styles);
  await edit([{ type: "frame", locale: "en", value: footer("English") }]);
  const next = await read();
  assert.deepEqual(next.draft.styles.frame.ja, footer("Footer"));
  assert.deepEqual(next.draft.styles.frame.en, footer("English"));
  assert.equal(JSON.parse(h.objects.get(`sites/${site.siteId}/site-styles/${next.draft.version}.json`)).format, "site-styles-parts/1");
  assert.equal(parts(), 4, "only the English frame is a new part");
});

// #701: 共通スタイルの編集で直せる誤りは 422 と理由、保持容量の超過は 409 quota_exceeded。どちらも保存しない。
testWithD1("site styles edits return the reason of a fixable mistake and quota_exceeded for the retained size", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Style errors", slug: "style-errors", locale: "ja" }), 201);
  const stylesPath = `/api/edit/v1/sites/${site.siteId}/operations/site.styles`;
  const read = async () => body(await h.send(MANAGEMENT_ORIGIN, "GET", `${stylesPath}.read`, undefined, { cli: true }), 200);
  const edit = async (edits, status) => body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${stylesPath}.edit`,
    { expectedVersion: (await read()).draft.version, edits }, { cli: true }), status);
  const color = (value) => ({ type: "color", value });
  await edit([{ type: "set", styleKind: "token", name: "brand", value: color("#0055aa") }], 200);
  const saved = (await read()).draft.version;
  assert.deepEqual(await edit([{ type: "set", styleKind: "token", name: "accent", value: color("#aa5500") }, { type: "delete", styleKind: "token", name: "missing" }], 422),
    { error: "validation_failed", reason: "消すトークンがありません。", path: "$.edits[1].name" });
  assert.deepEqual(await edit([{ type: "rename", styleKind: "textStyle", from: "missing", to: "body" }], 422),
    { error: "validation_failed", reason: "名前を変える文字スタイルがありません。", path: "$.edits[0].from" });
  // 共通の枠を含めて大きさの上限（1 MiB）を超える。
  const large = { header: [], footer: [{ type: "element", id: "large-footer", tag: "footer",
    children: Array.from({ length: 4 }, () => ({ type: "text", text: "共".repeat(100000) })) }] };
  const tooLarge = await edit([{ type: "frame", locale: "ja", value: large }], 422);
  assert.equal(tooLarge.error, "validation_failed"); assert.match(tooLarge.reason, /上限の 1 MiB/u);
  assert.equal((await read()).draft.version, saved, "a refused edit saves nothing");
  // 保持容量の超過は、CMS と同じ quota_exceeded。
  h.sqlite.prepare("UPDATE managed_site_styles SET retained_bytes = ? WHERE site_id = ?").run(100 * 1024 * 1024 - 16, site.siteId);
  const quota = await edit([{ type: "set", styleKind: "token", name: "brand", value: color("#aa5500") }], 409);
  assert.equal(quota.error, "quota_exceeded"); assert.match(quota.reason, /上限の 100 MiB/u);
  assert.equal((await read()).draft.version, saved);
  // 保存先の読込みの不整合は、本当の障害なので 503 のまま。
  h.sqlite.prepare("UPDATE managed_site_styles SET retained_bytes = 0, draft_digest = ? WHERE site_id = ?").run("0".repeat(64), site.siteId);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "PUT", `${stylesPath}.edit`, { expectedVersion: saved,
    edits: [{ type: "set", styleKind: "token", name: "brand", value: color("#aa5500") }] }, { cli: true })).status, 503);
});

testWithD1("owner site scripts are immutable, page-scoped, published and unavailable when unreferenced", async (t) => {
  const h = await fixture(t);
  h.env.LIVE_PREVIEW_ORIGIN = "https://draft.example.test";
  h.env.LIVE_PREVIEW_SECRET = "site-script-preview-secret-0123456789";
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Site scripts", slug: "site-scripts", locale: "ja" }), 201);
  const other = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Other scripts", slug: "other-scripts", locale: "ja" }), 201);
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const snapshot = await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor + "/home"), 200);
  snapshot.document.body[0].children.push(
    { type: "element", id: "hero", tag: "div", attrs: { "data-niho-hero": "" }, children: [] },
    { type: "element", id: "contents", tag: "a", attrs: { "data-niho-to-toc": "", href: "#hero" }, children: [] },
    { type: "element", id: "copy", tag: "button", attrs: { type: "button", "data-copy": "本文 <b> & 文字" },
      children: [{ type: "text", text: "コピー" }] }
  );
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", editor + "/home/draft", { expectedVersion: snapshot.version, document: snapshot.document }), 200);
  await pageChange((method, path, value) => h.send(MANAGEMENT_ORIGIN, method, editor + path, value),
    { action: "create", siteId: site.siteId, locale: "ja", title: "About", path: "/about" });
  h.sqlite.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name) VALUES (?, ?, 'editor', 'Editor')")
    .run(site.projectId, OTHER);
  const source = "\uFEFFdocument.querySelector('[data-nw-scope]')?.setAttribute('data-enhanced', 'true');\n";
  const sha256 = createHash("sha256").update(source).digest("hex");
  const upload = (target, text, token = h.ownerToken) => h.fetch(`${MANAGEMENT_ORIGIN}/api/projects/${target.projectId}/sites/${target.siteId}/editor/site-scripts`, {
    method: "POST", headers: { "Cf-Access-Jwt-Assertion": token, "Content-Type": "text/javascript; charset=utf-8",
      "Origin": MANAGEMENT_ORIGIN, "Sec-Fetch-Site": "same-origin" }, body: text
  });
  assert.equal((await upload(site, source, h.otherToken)).status, 403, "editors cannot upload executable source");
  assert.deepEqual(await body(await upload(site, source), 200), { sha256, bytes: Buffer.byteLength(source) });
  assert.deepEqual(await body(await upload(site, source), 200), { sha256, bytes: Buffer.byteLength(source) }, "same bytes reuse the immutable object");

  const otherSource = "export const other = true;\n";
  const otherUploaded = await body(await upload(other, otherSource), 200);
  const stylesPath = `/api/edit/v1/sites/${site.siteId}/operations/site.styles`;
  const read = async () => body(await h.send(MANAGEMENT_ORIGIN, "GET", `${stylesPath}.read`), 200);
  const edit = (scripts, token = h.ownerToken) => h.send(MANAGEMENT_ORIGIN, "PUT", `${stylesPath}.edit`, {
    expectedVersion: "initial", edits: [{ type: "scripts", value: scripts }]
  }, { token });
  assert.equal((await edit([{ name: "enhance", sha256, bytes: Buffer.byteLength(source) }], h.otherToken)).status, 403,
    "editors cannot attach scripts through the shared styles API");
  assert.equal((await edit([{ name: "enhance", sha256, bytes: Buffer.byteLength(source), pages: ["missing"] }])).status, 422);
  assert.equal((await edit([{ name: "enhance", sha256: otherUploaded.sha256, bytes: otherUploaded.bytes }])).status, 422,
    "a digest registered for another Site is not reusable");
  const saved = await body(await edit([{ name: "enhance", sha256, bytes: Buffer.byteLength(source), pages: ["home"] }]), 200);
  assert.equal(saved.status, "saved");
  assert.deepEqual((await read()).draft.styles.scripts, [{ name: "enhance", sha256, bytes: Buffer.byteLength(source), pages: ["home"] }]);

  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const pending = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
  const preview = await body(await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publication-preview", { expectedVersion: pending.version }), 200);
  const previewHandoff = await h.fetch(preview.url, { redirect: "manual" });
  assert.equal(previewHandoff.status, 302);
  const previewCookie = previewHandoff.headers.get("Set-Cookie").split(";", 1)[0];
  const previewPage = await h.fetch(previewHandoff.headers.get("Location"), { headers: { Cookie: previewCookie } });
  const previewHtml = await previewPage.text();
  assert.doesNotMatch(previewHtml, /<script\b/u);
  assert.match(previewPage.headers.get("Content-Security-Policy"), /script-src 'none'/u);
  const previewSource = await h.fetch(new URL(`_niho/scripts/${sha256}.js`, previewHandoff.headers.get("Location")), { headers: { Cookie: previewCookie } });
  assert.equal(previewSource.status, 404);

  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  const cache = new Map();
  h.env.PUBLIC_HTML_CACHE = {
    async match(key) { return cache.get(key.url)?.clone() ?? null; },
    async put(key, response) { cache.set(key.url, response.clone()); }
  };
  const shared = await h.fetch(`${PUBLIC_ORIGIN}/s/site-scripts/`);
  const sharedHtml = await shared.text();
  assert.ok(!sharedHtml.includes(sha256));
  const action = /<script>([\s\S]*?)<\/script><\/body>/u.exec(sharedHtml)[1];
  const hash = createHash("sha256").update(action).digest("base64");
  const policy = shared.headers.get("Content-Security-Policy");
  assert.ok(policy.includes(`'sha256-${hash}'`));
  assert.doesNotMatch(policy, /_niho\/scripts|unsafe-eval/u);
  const etag = shared.headers.get("ETag");
  const cached = await h.fetch(`${PUBLIC_ORIGIN}/s/site-scripts/`);
  assert.equal(await cached.text(), sharedHtml);
  assert.equal(cached.headers.get("Content-Security-Policy"), policy);
  const revalidated = await h.fetch(`${PUBLIC_ORIGIN}/s/site-scripts/`, { headers: { "If-None-Match": etag } });
  assert.equal(revalidated.status, 304);
  assert.equal(revalidated.headers.get("Content-Security-Policy"), policy);
  const dom = new JSDOM(sharedHtml, { runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const { window } = dom;
  let observe, copied, reset;
  window.setTimeout = (callback) => { reset = callback; return 1; };
  window.IntersectionObserver = class {
    constructor(callback) { observe = callback; }
    observe(target) { assert.ok(target.hasAttribute("data-niho-hero")); }
  };
  const clipboard = { async writeText(text) { copied = text; } };
  Object.defineProperty(window.navigator, "clipboard", { value: clipboard });
  const button = window.document.querySelector("button[data-copy]");
  const icon = button.appendChild(window.document.createElement("span"));
  const svg = window.document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("data-niho-thread-line", "");
  const path = svg.appendChild(window.document.createElementNS(svg.namespaceURI, "path"));
  window.document.body.append(svg);
  window.document.querySelector("[data-niho-hero]").setAttribute("data-niho-hero-seal", "");
  path.getTotalLength = () => 1000;
  path.getPointAtLength = (distance) => ({ y: distance });
  const reduced = { matches: true, addEventListener(event, listener) { this.onChange = listener; } };
  window.matchMedia = () => reduced;
  window.eval(action);
  assert.equal(path.style.strokeDashoffset, "0");
  reduced.matches = false;
  reduced.onChange();
  assert.ok(Number(path.style.strokeDashoffset) > 0);
  const link = window.document.querySelector("[data-niho-to-toc]");
  observe([{ isIntersecting: false }]);
  assert.equal(link.dataset.shown, "true");
  observe([{ isIntersecting: true }]);
  assert.equal(link.dataset.shown, "false");
  button.click();
  await new Promise(setImmediate);
  assert.equal(copied, "本文 <b> & 文字");
  assert.equal(button.textContent, "コピーしました");
  clipboard.writeText = async () => { throw new Error("denied"); };
  button.click();
  await new Promise(setImmediate);
  assert.equal(button.textContent, "コピーできませんでした");
  reset();
  assert.equal(button.lastChild, icon);
  assert.equal(button.textContent, "コピー");
  assert.equal((await h.fetch(`${PUBLIC_ORIGIN}/s/site-scripts/_niho/scripts/${sha256}.js`)).status, 404);
  const domain = await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor + "/public-domain"), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", editor + "/public-domain", { expectedVersion: domain.version, domain: "scripts.example.test", noindex: false }), 200);
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  const dedicated = "https://scripts.example.test";
  assert.equal((await h.fetch(`${PUBLIC_ORIGIN}/s/site-scripts/_niho/scripts/${sha256}.js`)).status, 404);
  assert.doesNotMatch((await h.fetch(`${PUBLIC_ORIGIN}/s/site-scripts/`, { headers: { "Cache-Control": "no-cache" } })).headers.get("Content-Security-Policy"), /_niho\/scripts/u);
  const firstRelease = (await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor + "/publication-history"), 200)).currentReleaseId;
  const manifestPointer = () => h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const firstManifest = JSON.parse(h.objects.get(manifestPointer()));
  const page = await h.fetch(`${dedicated}/`);
  const html = await page.text();
  const scriptPath = `/_niho/scripts/${sha256}.js`;
  assert.ok(!html.includes(action), "a dedicated site with its own script handles its own controls");
  assert.ok(html.includes(`<script type="module" src="${scriptPath}"></script></body>`));
  assert.match(page.headers.get("Content-Security-Policy"), /script-src [^;]*https:\/\/scripts\.example\.test\/_niho\/scripts\//u);
  const script = await h.fetch(`${dedicated}${scriptPath}`);
  assert.equal(script.status, 200); assert.deepEqual(Buffer.from(await script.arrayBuffer()), Buffer.from(source));
  assert.equal(script.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  const about = await h.fetch(`${dedicated}/about`, { headers: { "Cache-Control": "no-cache" } });
  const aboutHtml = await about.text();
  assert.ok(!aboutHtml.includes(sha256), "page-scoped JavaScript is absent from other pages");
  assert.ok(!aboutHtml.includes(action));
  assert.doesNotMatch(about.headers.get("Content-Security-Policy"), /\/_niho\/scripts\//u);
  assert.equal((await h.fetch(`${dedicated}/_niho/scripts/${"f".repeat(64)}.js`)).status, 404);

  const nextSource = "document.body.dataset.enhanced = 'v2';\n";
  const nextUploaded = await body(await upload(site, nextSource), 200);
  const nextSaved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${stylesPath}.edit`, {
    expectedVersion: saved.version, edits: [{ type: "scripts", value: [{ name: "enhance", ...nextUploaded, pages: ["home"] }] }]
  }), 200);
  assert.equal(nextSaved.status, "saved");
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  const secondPage = await h.fetch(`${dedicated}/`, { headers: { "Cache-Control": "no-cache" } }), secondHtml = await secondPage.text();
  assert.ok(secondHtml.includes(nextUploaded.sha256)); assert.ok(!secondHtml.includes(sha256));
  assert.notEqual(JSON.parse(h.objects.get(manifestPointer())).siteStylesVersion, firstManifest.siteStylesVersion);
  const currentRelease = (await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor + "/publication-history"), 200)).currentReleaseId;
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "POST", editor + "/rollback", {
    expectedVersion: currentRelease, releaseId: firstRelease
  }), 200)).status, "rolled_back");
  const restoredPage = await h.fetch(`${dedicated}/`, { headers: { "Cache-Control": "no-cache" } }), restoredHtml = await restoredPage.text();
  assert.ok(restoredHtml.includes(sha256)); assert.ok(!restoredHtml.includes(nextUploaded.sha256), "HTML and script metadata roll back together");
  assert.equal(JSON.parse(h.objects.get(manifestPointer())).siteStylesVersion, firstManifest.siteStylesVersion);
  assert.equal((await h.fetch(`${dedicated}/_niho/scripts/${nextUploaded.sha256}.js`, { headers: { "Cache-Control": "no-cache" } })).status, 404,
    "the Worker stops serving a script no route in the restored manifest references");

  const currentDomain = await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor + "/public-domain"), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", editor + "/public-domain", { expectedVersion: currentDomain.version, domain: null, noindex: false }), 200);
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  const backOnShared = await h.fetch(`${PUBLIC_ORIGIN}/s/site-scripts/`, { headers: { "Cache-Control": "no-cache" } });
  assert.ok(!(await backOnShared.text()).includes(sha256));
  assert.equal(JSON.parse(h.objects.get(manifestPointer())).routes.some((route) => route.scripts?.length), false);

  const settingsPath = editor + "/public-settings";
  const settings = await body(await h.send(MANAGEMENT_ORIGIN, "GET", settingsPath), 200);
  const longOrigins = Array.from({ length: 24 }, (_, index) => `https://s${index}.${"a".repeat(80)}.example`);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", settingsPath, { expectedVersion: settings.version,
    settings: { scriptOrigins: longOrigins, connectOrigins: longOrigins } }), 200);
  const beforeRefusal = (await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor + "/publication-history"), 200)).currentReleaseId;
  const refused = await publishSite(h.send, site.siteId);
  assert.equal(refused.status, "failed"); assert.match(refused.message, /2048/u);
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor + "/publication-history"), 200)).currentReleaseId, beforeRefusal,
    "an oversized CSP never switches the manifest pointer");
});

testWithD1("editor の Access token と service token は、v1 site.styles.edit の scripts と v2 site.scripts.upload を 403 で拒む", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Script grants", slug: "script-grants", locale: "ja" }), 201);
  h.sqlite.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name) VALUES (?, ?, 'editor', 'Editor')")
    .run(site.projectId, OTHER);
  const source = "document.body.dataset.ready = 'yes';\n";
  const sha256 = createHash("sha256").update(source).digest("hex"), bytes = Buffer.byteLength(source);
  const upload = (headers) => h.fetch(`${MANAGEMENT_ORIGIN}/api/edit/v2/sites/${site.siteId}/operations/site.scripts.upload`, {
    method: "POST", headers: { "Content-Type": "text/javascript; charset=utf-8", ...headers }, body: source });
  const stylesPath = `/api/edit/v1/sites/${site.siteId}/operations/site.styles`;
  const attach = (options) => h.send(MANAGEMENT_ORIGIN, "PUT", `${stylesPath}.edit`, {
    expectedVersion: "initial", edits: [{ type: "scripts", value: [{ name: "enhance", sha256, bytes }] }] }, options);
  const editor = { cli: true, token: h.otherToken }, machine = { cli: true, service: true, token: h.serviceToken };

  assert.equal((await upload({ "cf-access-token": h.otherToken })).status, 403, "editor の Access token は登録できない");
  assert.equal((await attach(editor)).status, 403, "editor の Access token は scripts を付けられない");
  assert.equal((await upload({ "Cf-Access-Jwt-Assertion": h.serviceToken })).status, 403, "grant の無い service token は登録できない");
  assert.equal((await attach(machine)).status, 403, "grant の無い service token は scripts を付けられない");
  const grant = h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject)
    VALUES (?, ?, ?, ?, ?)`);
  // editor は grant を委任できない（DB が owner の委任だけを受ける）。owner が読み取りだけを委任した service token も書けない。
  assert.throws(() => grant.run(SERVICE_CLIENT, site.projectId, site.siteId, "site.settings.write", OTHER), /project owner/u);
  grant.run(SERVICE_CLIENT, site.projectId, site.siteId, "site.settings.read", OWNER);
  assert.equal((await upload({ "Cf-Access-Jwt-Assertion": h.serviceToken })).status, 403, "読み取りの grant では登録できない");
  assert.equal((await attach(machine)).status, 403, "読み取りの grant では scripts を付けられない");
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${stylesPath}.read`), 200)).draft.styles.scripts, undefined);

  // 拒否が要求の形ではなく権限によることを、owner の Access token と owner が委任した grant で確かめる。
  assert.deepEqual(await body(await upload({ "cf-access-token": h.ownerToken }), 200), { sha256, bytes });
  grant.run(SERVICE_CLIENT, site.projectId, site.siteId, "site.settings.write", OWNER);
  assert.deepEqual(await body(await upload({ "Cf-Access-Jwt-Assertion": h.serviceToken }), 200), { sha256, bytes });
  assert.equal((await body(await attach({ cli: true }), 200)).status, "saved");
});

testWithD1("managed site styles persist per site, publish with the site, and block deletion while referenced", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Shared styles", slug: "shared-styles", locale: "ja" }), 201);
  const other = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Other styles", slug: "other-styles", locale: "ja" }), 201);
  const stylesPath = (siteId) => `/api/edit/v1/sites/${siteId}/operations/site.styles`;
  const readStyles = async (siteId) => body(await h.send(MANAGEMENT_ORIGIN, "GET", `${stylesPath(siteId)}.read`), 200);
  const initial = await readStyles(site.siteId), otherInitial = await readStyles(other.siteId);
  assert.deepEqual(initial, { draft: { version: "initial", styles: {} }, published: { version: "initial", styles: {} } });
  assert.deepEqual(otherInitial, initial);

  const token = { type: "color", value: "#0055aa" };
  const saved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${stylesPath(site.siteId)}.edit`, {
    expectedVersion: initial.draft.version, edits: [{ type: "set", styleKind: "token", name: "brand", value: token }]
  }), 200);
  assert.equal(saved.status, "saved");
  const afterSave = await readStyles(site.siteId);
  assert.deepEqual(afterSave.draft.styles.tokens.brand, token);
  assert.deepEqual(afterSave.published.styles, {});
  assert.deepEqual(await readStyles(other.siteId), otherInitial, "style snapshots stay isolated by site");

  const editorPath = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const page = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${editorPath}/home`), 200);
  // ページの色（同じ値）をサイト共通の色へ寄せる（#708 の色のサイト共通化）。CLI の pages.apply の tokenReplace で付け替える。
  page.document.tokens = { ...page.document.tokens, "old-blue": { type: "color", value: "#0055aa", label: "古い青" } };
  page.document.body[0].style = { ...(page.document.body[0].style ?? {}), base: { ...(page.document.body[0].style?.base ?? {}), color: { token: "old-blue" } } };
  const pageSaved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${editorPath}/home/draft`, { expectedVersion: page.version, document: page.document }), 200);
  const replaced = await body(await h.send(MANAGEMENT_ORIGIN, "POST", `/api/edit/v1/sites/${site.siteId}/operations/pages.apply/home?locale=ja`,
    { baseVersion: pageSaved.version, operationId: crypto.randomUUID(), operations: [{ type: "tokenReplace", from: "old-blue", to: "brand" }] }, { cli: true }), 200);
  assert.equal(replaced.status, "applied");
  const repointed = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${editorPath}/home`), 200);
  assert.equal(repointed.document.tokens["old-blue"], undefined); assert.equal(repointed.document.tokens.brand, undefined, "the site color stays in site styles");
  assert.deepEqual(repointed.document.body[0].style.base.color, { token: "brand" });
  const refused = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${stylesPath(site.siteId)}.edit`, {
    expectedVersion: saved.version, edits: [{ type: "delete", styleKind: "token", name: "brand" }]
  }), 200);
  assert.equal(refused.status, "referenced");
  assert.deepEqual(refused.usages.map(({ kind, path }) => ({ kind, path })), [{ kind: "page", path: "/" }]);
  assert.equal((await readStyles(site.siteId)).draft.version, saved.version, "a rejected deletion does not write a new snapshot");

  // styles だけの公開は無い（#528）。styles の draft は、サイトの公開でほかの変更と一緒に出す。
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", `${stylesPath(site.siteId)}.publish`, {
    expectedDraftVersion: saved.version, expectedPublishedVersion: initial.published.version })).status, 404);
  assert.equal((await readStyles(site.siteId)).published.version, initial.published.version, "saving styles does not publish them");
  const changes = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `/api/edit/v1/sites/${site.siteId}/operations/site.publication-changes`), 200);
  assert.ok(changes.changes.some(({ kind, id }) => kind === "shared" && id === "site-styles"));
  const published = await publishSite(h.send, site.siteId);
  assert.equal(published.status, "released");
  const afterPublish = await readStyles(site.siteId);
  assert.equal(afterPublish.published.version, saved.version);
  assert.deepEqual(afterPublish.published.styles.tokens.brand, token);
  assert.deepEqual(afterPublish.draft.styles.tokens.brand, token);
});

testWithD1("managed site token delete and rename count var(--name) references in pages and site text styles", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Token variables", slug: "token-variables", locale: "ja" }), 201);
  const stylesPath = `/api/edit/v1/sites/${site.siteId}/operations/site.styles`;
  const editorPath = `/api/projects/${site.projectId}/sites/${site.siteId}/editor/home`;
  const readStyles = async () => body(await h.send(MANAGEMENT_ORIGIN, "GET", `${stylesPath}.read`), 200);
  const edit = async (expectedVersion, edits) => body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${stylesPath}.edit`, { expectedVersion, edits }), 200);
  const saved = await edit((await readStyles()).draft.version, [
    { type: "set", styleKind: "token", name: "brand", value: { type: "color", value: "#0055aa" } },
    { type: "set", styleKind: "token", name: "gap", value: { type: "length", value: "0.1em" } },
    { type: "set", styleKind: "token", name: "unused", value: { type: "color", value: "#112233" } },
    { type: "set", styleKind: "textStyle", name: "lead", value: { base: { fontSize: 20, letterSpacing: "var(--gap)" } } }
  ]);
  assert.equal(saved.status, "saved");
  const page = await body(await h.send(MANAGEMENT_ORIGIN, "GET", editorPath), 200);
  page.document.body[0].style = { ...(page.document.body[0].style ?? {}), base: { ...(page.document.body[0].style?.base ?? {}), color: "var(--brand)" } };
  page.document.body.push({ type: "element", id: "literal-example", tag: "p", children: [{ type: "text", text: "var(--unused)" }] });
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${editorPath}/draft`, { expectedVersion: page.version, document: page.document }), 200);

  // ページの値の中の var(--brand) も参照なので、削除も改名もしない（しないとページが unknown token で開けなくなる）。
  for (const change of [{ type: "delete", styleKind: "token", name: "brand" }, { type: "rename", styleKind: "token", from: "brand", to: "primary" }]) {
    const refused = await edit(saved.version, [change]);
    assert.equal(refused.status, "referenced", change.type);
    assert.deepEqual(refused.usages.map(({ kind, path }) => ({ kind, path })), [{ kind: "page", path: "/" }], change.type);
  }
  const usedByStyle = await edit(saved.version, [{ type: "delete", styleKind: "token", name: "gap" }]);
  assert.equal(usedByStyle.status, "referenced");
  assert.deepEqual(usedByStyle.usages.map(({ kind, path }) => ({ kind, path })), [{ kind: "siteStyle", path: "textStyles.lead" }]);
  assert.equal((await readStyles()).draft.version, saved.version, "refused edits do not write a snapshot");
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "GET", editorPath), 200)).document.body[0].style.base.color, "var(--brand)");

  const renamed = await edit(saved.version, [{ type: "rename", styleKind: "token", from: "gap", to: "spacing" }]);
  assert.equal(renamed.status, "saved");
  assert.deepEqual(renamed.styles.textStyles.lead.base, { fontSize: 20, letterSpacing: "var(--spacing)" });
  const deleted = await edit(renamed.version, [{ type: "delete", styleKind: "token", name: "unused" }]);
  assert.equal(deleted.status, "saved", "literal page text is not a CSS token reference");
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "GET", editorPath), 200)).document.body.at(-1).children[0].text, "var(--unused)");
});

testWithD1("managed keyframe rename rewrites draft references, keeps page overrides, and reports every deletion usage", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Shared motion", slug: "shared-motion", locale: "ja" }), 201);
  const stylesPath = `/api/edit/v1/sites/${site.siteId}/operations/site.styles`;
  const editorPath = `/api/projects/${site.projectId}/sites/${site.siteId}/editor/home`;
  const readStyles = async () => body(await h.send(MANAGEMENT_ORIGIN, "GET", `${stylesPath}.read`, undefined, { cli: true }), 200);
  const edit = async (expectedVersion, edits) => body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${stylesPath}.edit`, { expectedVersion, edits }, { cli: true }), 200);
  const definition = (opacity = 0) => ({ frames: [{ at: [0], declarations: { opacity } }, { at: [100], declarations: { opacity: 1 } }] });

  let styles = await readStyles();
  const animatedComponent = { schemaVersion: 1, siteId: site.siteId, revision: 1, tokens: {}, components: [{
    id: "animated-part", name: "動く部品", kind: "part", version: 1,
    root: { type: "element", id: "animated-root", tag: "div", style: { base: { animationName: "pulse", animationDuration: "1s" } }, children: [] }
  }] };
  const added = await edit(styles.draft.version, [
    { type: "keyframes", value: { pulse: definition() } }, { type: "componentLibrary", value: animatedComponent }
  ]);
  let page = await body(await h.send(MANAGEMENT_ORIGIN, "GET", editorPath), 200);
  page.document.body[0].style = { ...(page.document.body[0].style ?? {}), base: {
    ...(page.document.body[0].style?.base ?? {}), animationName: "pulse", animationDuration: "1s"
  } };
  page.document.body.push({ type: "instance", id: "animated-instance", component: "animated-part" });
  const pageSaved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${editorPath}/draft`, { expectedVersion: page.version, document: page.document }), 200);

  const renamedDefinition = definition(0.2);
  const renamed = await edit(added.version, [
    { type: "rename", styleKind: "keyframes", from: "pulse", to: "bounce" },
    { type: "keyframes", value: { bounce: renamedDefinition } }
  ]);
  assert.equal(renamed.styles.keyframes.pulse, undefined); assert.deepEqual(renamed.styles.keyframes.bounce, renamedDefinition);
  assert.equal(renamed.componentLibrary.components[0].root.style.base.animationName, "bounce");
  page = await body(await h.send(MANAGEMENT_ORIGIN, "GET", editorPath), 200);
  assert.notEqual(page.version, pageSaved.version, "the page reference advances in the same site style transaction");
  assert.equal(page.document.body[0].style.base.animationName, "bounce");

  const frame = { header: [{ type: "element", id: "animated-header", tag: "header",
    style: { base: { animationName: "bounce", animationDuration: "1s" } }, children: [] }], footer: [] };
  const withFrame = await edit(renamed.version, [{ type: "frame", locale: "ja", value: frame }]);
  const refused = await edit(withFrame.version, [{ type: "delete", styleKind: "keyframes", name: "bounce" }]);
  assert.equal(refused.status, "referenced");
  assert.deepEqual(refused.usages.map(({ kind, path }) => ({ kind, path })), [
    { kind: "page", path: "/" }, { kind: "locale", path: "frame.ja" }, { kind: "component", path: "root" }
  ]);
  assert.equal((await readStyles()).draft.version, withFrame.version);

  const shared = definition(0.4);
  const withSecond = await edit(withFrame.version, [{ type: "keyframes", value: { bounce: definition(), shared } }]);
  page = await body(await h.send(MANAGEMENT_ORIGIN, "GET", editorPath), 200);
  page.document.keyframes = { shared: definition(0.8) };
  page.document.body[0].style.base.animationName = "shared";
  const overrideSaved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${editorPath}/draft`, { expectedVersion: page.version, document: page.document }), 200);
  const overrideRenamed = await edit(withSecond.version, [{ type: "rename", styleKind: "keyframes", from: "shared", to: "site-shared" }]);
  assert.ok(overrideRenamed.styles.keyframes["site-shared"]);
  page = await body(await h.send(MANAGEMENT_ORIGIN, "GET", editorPath), 200);
  assert.equal(page.version, overrideSaved.version, "a page-owned same-name definition is not rewritten");
  assert.equal(page.document.body[0].style.base.animationName, "shared");
  assert.deepEqual(page.document.keyframes.shared, definition(0.8));
});

testWithD1("managed component library is versioned with site styles and follows published manifest rollback", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Shared parts", slug: "shared-parts", locale: "ja" }), 201);
  const base = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const cli = (method, name, value, options = { cli: true }) => h.send(MANAGEMENT_ORIGIN, method, base + name, value, options);
  const read = async () => body(await cli("GET", "site.styles.read"), 200);
  const edit = async (expectedVersion, edits, status = 200) => body(await cli("PUT", "site.styles.edit", { expectedVersion, edits }), status);
  const edition = () => h.sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId);
  const readManifest = () => JSON.parse(h.objects.get(edition().manifest_key));
  const color = (value) => ({ type: "set", styleKind: "token", name: "brand", value: { type: "color", value } });
  const definition = (label) => ({ id: "reservation", name: "予約CTA", kind: "part", version: 99,
    root: { type: "element", id: "link", tag: "a", attrs: { href: "/booking" }, children: [{ type: "text", text: label }] },
    props: { label: { label: "ボタン文言", node: "link", field: "text" }, link: { label: "リンク先", node: "link", field: "href" } } });
  const formBlock = { type: "component", id: "form", block: "ManagedEmbed", props: { initialHeight: 480, background: "white" } };
  const formComponent = { id: "contact", name: "問い合わせフォーム", kind: "part", version: 1,
    root: { type: "element", id: "outer", tag: "section", children: [formBlock] } };
  const libraryEdit = (label, siteId = site.siteId) => ({ type: "componentLibrary",
    value: { schemaVersion: 1, siteId, revision: 99, tokens: {}, components: [definition(label), formComponent] } });

  const readInitial = await read();
  assert.equal(readInitial.draft.componentLibrary, undefined);
  assert.equal(readInitial.published.componentLibrary, undefined);
  const legacy = await edit(readInitial.draft.version, [color("#0055aa")]);
  await publishSite(h.send, site.siteId);
  const oldEdition = edition(), oldManifest = readManifest();
  assert.equal(oldManifest.siteStylesVersion, legacy.version);
  assert.equal((await edit(legacy.version, [libraryEdit("予約する", "other-site")], 422)).error, "validation_failed");
  assert.equal((await read()).draft.version, legacy.version);

  const first = await edit(legacy.version, [libraryEdit("予約する")]);
  const firstLibrary = first.componentLibrary;
  assert.equal(firstLibrary.revision, 2);
  assert.equal(firstLibrary.components[0].version, 1);
  assert.deepEqual(firstLibrary.components[1].root.children, [formBlock]);
  assert.equal((await read()).published.componentLibrary, undefined);
  assert.equal((await edit(legacy.version, [color("#224488")], 409)).error, "version_conflict");
  assert.equal((await edit(first.version, [libraryEdit("予約する")], 409)).error, "version_conflict", "client version fields cannot create a new revision alone");
  const readBrowser = await body(await cli("GET", "site.styles.read", undefined, {}), 200);
  assert.deepEqual(readBrowser.draft.componentLibrary, firstLibrary);

  const withColor = await body(await cli("PUT", "site.styles.edit", { expectedVersion: first.version, edits: [color("#336699")] }, {}), 200);
  assert.deepEqual(withColor.componentLibrary, firstLibrary);
  const index = (version) => JSON.parse(h.objects.get(`sites/${site.siteId}/site-styles/${version}.json`));
  const firstDigest = index(first.version).parts.componentLibrary;
  assert.match(firstDigest, /^[a-f0-9]{64}$/u);
  assert.equal(index(withColor.version).parts.componentLibrary, firstDigest);

  const publishOnly = async (pages, shared) => {
    const changes = await body(await cli("GET", "site.publication-changes"), 200);
    const result = await body(await cli("POST", "site.publish", { expectedVersion: changes.version, scope: "selection", pages, shared }), 200);
    assert.equal(result.status, "released", JSON.stringify(result));
  };
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor/home`;
  const home = await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor), 200);
  home.document.body[0].children[0].children[0].text = "あとで公開する本文";
  const pageSaved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", editor + "/draft", {
    expectedVersion: home.version, document: home.document
  }), 200);
  await publishOnly([], ["site-styles"]);
  const firstEdition = edition(), firstManifest = readManifest();
  assert.equal(firstManifest.siteStylesVersion, withColor.version);
  assert.equal(firstManifest.pages.find(({ pageId }) => pageId === "home").revision, oldManifest.pages.find(({ pageId }) => pageId === "home").revision);
  assert.deepEqual((await read()).published.componentLibrary, firstLibrary);

  const next = await edit(withColor.version, [libraryEdit("相談する")]);
  assert.equal(next.componentLibrary.revision, 3);
  assert.equal(next.componentLibrary.components[0].version, 2);
  await publishOnly([{ pageId: "home", locale: "ja" }], []);
  assert.equal(readManifest().pages.find(({ pageId }) => pageId === "home").revision, pageSaved.revision);
  assert.equal(readManifest().siteStylesVersion, withColor.version, "page-only publication keeps the live library");
  assert.deepEqual((await read()).published.componentLibrary, firstLibrary);
  await publishOnly([], ["site-styles"]);
  assert.equal(readManifest().siteStylesVersion, next.version);
  assert.deepEqual((await read()).published.componentLibrary, next.componentLibrary);
  assert.deepEqual(JSON.parse(h.objects.get(`sites/${site.siteId}/site-styles/parts/${firstDigest}.json`)), firstLibrary);

  const rollback = async (releaseId) => {
    const result = await body(await cli("POST", "site.publication-rollback", { expectedVersion: edition().version, releaseId }), 200);
    assert.equal(result.status, "rolled_back");
  };
  await rollback(firstEdition.version);
  const restored = await read();
  assert.equal(restored.published.version, withColor.version);
  assert.deepEqual(restored.published.componentLibrary, firstLibrary);
  assert.deepEqual(restored.draft.componentLibrary, next.componentLibrary);
  await rollback(oldEdition.version);
  assert.equal((await read()).published.componentLibrary, undefined, "a pre-library release remains readable");
});

testWithD1("native pages render shared reservation and heading components in Japanese and English", async (t) => {
  const h = await fixture(t), slug = "parts-pages";
  h.env.LIVE_PREVIEW_ORIGIN = "https://draft.example.test";
  h.env.LIVE_PREVIEW_SECRET = "live-preview-test-secret-0123456789abcdef";
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Parts pages", slug, locale: "ja" }), 201);
  const base = `/api/edit/v1/sites/${site.siteId}/operations/`, editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const cli = (method, name, values) => h.send(MANAGEMENT_ORIGIN, method, base + name, values, { cli: true });
  const browser = (method, path, values) => h.send(MANAGEMENT_ORIGIN, method, editor + path, values);
  const english = (await pageChange(browser, { action: "create", siteId: site.siteId, locale: "en", title: "English", path: "/en" })).page;
  const other = (await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Other", path: "/other" })).page;
  await publishSite(h.send, site.siteId);
  const edit = async (version, library) => body(await cli("PUT", "site.styles.edit", {
    expectedVersion: version, edits: [{ type: "componentLibrary", value: library }]
  }), 200);
  const initial = await body(await cli("GET", "site.styles.read"), 200);
  const library = { schemaVersion: 1, siteId: site.siteId, revision: 1, tokens: {}, components: [
    { id: "reserve", name: "予約CTA", kind: "part", version: 1, root: {
      type: "element", id: "root-a", tag: "a", attrs: { href: "/default" }, style: { base: { color: "#224466" } },
      children: [{ type: "text", text: "デフォルト予約" }]
    }, props: { label: { label: "文言", node: "root-a", field: "text" }, url: { label: "リンク先", node: "root-a", field: "href" } } },
    { id: "heading", name: "セクション見出し", kind: "section", version: 1, root: {
      type: "element", id: "root-h", tag: "h2", children: [{ type: "text", text: "既定見出し" }]
    }, props: { label: { label: "見出し", node: "root-h", field: "text" } } }
  ] };
  const version = await edit(initial.draft.version, library);
  const placement = (heading, label, url) => [
    { type: "instance", id: "section-heading", component: "heading", props: { label: heading } },
    { type: "instance", id: "reserve-cta", component: "reserve", props: { label, url } }
  ];
  const home = await body(await browser("GET", "/home"), 200);
  home.document.body.push(...placement("貸切スペース", "貸切を予約する", "/reserve-ja"));
  const ja = await body(await browser("PUT", "/home/draft", { expectedVersion: home.version, document: home.document }), 200);
  const enName = `pages.read/${english.pageId}?locale=en`;
  const en = await body(await cli("GET", enName), 200);
  en.document.body.push(...placement("Private space", "Book the private space", "/reserve-en"));
  const englishSaved = await body(await cli("PUT", `pages.save/${english.pageId}?locale=en`,
    { expectedVersion: en.version, document: en.document }), 200);
  assert.equal(englishSaved.document.body.at(-1).type, "instance");
  const usage = await body(await browser("GET", "/component-usage"), 200);
  assert.deepEqual(usage.usage.map(({ target }) => target.locale).sort(), ["en", "ja"]);
  assert.ok(usage.usage.every(({ components }) => components.reserve === 1 && components.heading === 1));
  const select = async (pages, shared, status = 200) => {
    const changes = await body(await cli("GET", "site.publication-changes"), 200);
    return body(await cli("POST", "site.publish", { expectedVersion: changes.version, scope: "selection", pages, shared }), status);
  };
  const targets = [{ pageId: "home", locale: "ja" }, { pageId: english.pageId, locale: "en" }];
  const blocked = await select(targets, [], 422);
  assert.match(blocked.reason, /共通部品.*サイト共通スタイル・共通の枠・部品ライブラリ/u);
  await select(targets, ["site-styles"]);
  const publicHtml = async (path) => {
    const response = await h.send(PUBLIC_ORIGIN, "GET", `/s/${slug}${path}`, undefined, { auth: false, headers: { "Cache-Control": "no-cache" } });
    assert.equal(response.status, 200);
    return response.text();
  };
  const componentView = (html) => {
    const document = new JSDOM(html).window.document, cta = document.querySelector('[data-nw-node="reserve-cta"]') ?? [...document.querySelectorAll("a")].find((link) => link.getAttribute("href")?.includes("reserve-"));
    return [document.querySelector("h2")?.textContent, cta?.textContent, cta?.getAttribute("href")];
  };
  const [firstJa, firstEn] = await Promise.all([publicHtml("/"), publicHtml("/en")]);
  assert.deepEqual(componentView(firstJa), ["貸切スペース", "貸切を予約する", `/s/${slug}/reserve-ja`]);
  assert.deepEqual(componentView(firstEn), ["Private space", "Book the private space", `/s/${slug}/reserve-en`]);
  assert.match(firstJa, /#224466/u);
  assert.match(firstEn, /#224466/u);

  const history = await body(await browser("POST", "/home/history-read", { id: `rev-${ja.revision}` }), 200);
  assert.equal(history.document.body.at(-1).type, "instance");
  const current = await body(await cli("GET", "pages.read/home?locale=ja"), 200);
  const applied = await body(await cli("POST", "pages.apply/home?locale=ja", { baseVersion: current.version,
    componentsVersion: version.version, operationId: crypto.randomUUID(), operations: [{ type: "remove", nodeId: "reserve-cta" }] }), 200);
  const englishCurrent = await body(await cli("GET", enName), 200);
  const englishApplied = await body(await cli("POST", `pages.apply/${english.pageId}?locale=en`, { baseVersion: englishCurrent.version,
    componentsVersion: version.version, operationId: crypto.randomUUID(), operations: [{ type: "remove", nodeId: "reserve-cta" }] }), 200);
  const afterRemove = await body(await browser("GET", "/component-usage"), 200);
  assert.equal(afterRemove.usage.length, 2);
  const jaUsage = afterRemove.usage.find(({ target }) => target.locale === "ja");
  assert.equal(jaUsage.components.reserve, undefined);
  assert.equal(jaUsage.publishedComponents.reserve, 1);
  const removedDefinition = { ...library, components: library.components.filter(({ id }) => id !== "reserve") };
  const usedDefinition = await body(await cli("PUT", "site.styles.edit", {
    expectedVersion: version.version, edits: [{ type: "componentLibrary", value: removedDefinition }]
  }), 422);
  assert.match(usedDefinition.reason, /使用中の部品/u);
  const restored = await body(await cli("POST", "pages.restore/home?locale=ja", { expectedVersion: applied.version, revision: ja.revision }), 200);
  assert.deepEqual(restored.snapshot.document.body.at(-1).props, { label: "貸切を予約する", url: "/reserve-ja" });
  await body(await cli("POST", `pages.restore/${english.pageId}?locale=en`, {
    expectedVersion: englishApplied.version, revision: englishSaved.document.revision
  }), 200);
  assert.deepEqual(componentView(await publicHtml("/")), componentView(firstJa));
  const otherDoc = await body(await browser("GET", `/${other.pageId}`), 200);
  otherDoc.document.body.push({ type: "element", id: "still-draft", tag: "p", children: [{ type: "text", text: "他のページの未公開文" }] });
  await body(await browser("PUT", `/${other.pageId}/draft`, { expectedVersion: otherDoc.version, document: otherDoc.document }), 200);
  library.components[0].root.style.base.color = "#aa5522";
  await edit(version.version, library);
  assert.match(await publicHtml("/"), /#224466/u);
  const issued = await body(await cli("POST", "site.live-preview.issue", { expectedVersion: 0 }), 200);
  const previewUrl = new URL(issued.url);
  const handoff = await h.send(previewUrl.origin, "GET", previewUrl.pathname + previewUrl.search, undefined,
    { auth: false, headers: { "CF-Connecting-IP": "192.0.2.8" } });
  assert.equal(handoff.status, 302);
  const response = await h.send(previewUrl.origin, "GET", new URL(handoff.headers.get("Location")).pathname, undefined,
    { auth: false, headers: { Cookie: handoff.headers.get("Set-Cookie").split(";", 1)[0], "CF-Connecting-IP": "192.0.2.8" } });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /#aa5522/u);
  const rendered = [];
  managedRouteRenders.observe = ({ path }) => rendered.push(path);
  t.after(() => { managedRouteRenders.observe = undefined; });
  await select([], ["site-styles"]);
  managedRouteRenders.observe = undefined;
  assert.deepEqual(rendered.sort(), ["/", "/en"]);
  assert.match(await publicHtml("/"), /#aa5522/u);
  assert.match(await publicHtml("/en"), /#aa5522/u);
  assert.doesNotMatch(await publicHtml("/other"), /他のページの未公開文/u);

  for (const { pageId, locale } of targets) {
    const current = await body(await cli("GET", `pages.read/${pageId}?locale=${locale}`), 200);
    current.document.body = current.document.body.filter(({ id }) => id !== "reserve-cta");
    await body(await cli("PUT", `pages.save/${pageId}?locale=${locale}`, { expectedVersion: current.version, document: current.document }), 200);
  }
  await select(targets, []);
  const currentStyles = await body(await cli("GET", "site.styles.read"), 200);
  await edit(currentStyles.draft.version, removedDefinition);
  const oldRevision = { id: `rev-${ja.revision}` };
  assert.deepEqual(await body(await browser("POST", "/home/history-read", oldRevision), 422), { error: "revision_unavailable" });
  assert.deepEqual(await body(await cli("POST", "pages.history-read/home?locale=ja", oldRevision), 404), { error: "not_found" });
  assert.match(await publicHtml("/"), /貸切スペース/u);
});

test("published pages prioritize the first image in main and keep the shared header images eager", () => {
  const image = (id) => ({ type: "element", id, tag: "img", attrs: { src: `https://images.example.test/${id}.jpg`, alt: id }, children: [] });
  const document = { schemaVersion: 1, siteId: "site", pageId: "home", locale: "ja", revision: 1, title: "画像", tokens: {}, body: [
    { type: "element", id: "header", tag: "header", children: [image("logo"), image("logo-text")] },
    { type: "element", id: "main", tag: "main", children: [{ type: "element", id: "hero-box", tag: "div", children: [image("hero")] }, image("second")] },
    { type: "element", id: "footer", tag: "footer", children: [image("footer-logo")] }
  ] };
  const policy = emptyManagedPublicPolicy();
  policy.resourceOrigins = ["https://images.example.test"];
  const plan = planManagedPublicRender(document, policy, "https://site.example.test", []);
  const rendered = new JSDOM(renderPageToHtml(plan.document, managedPublicBlocks, { imageHints: plan.imageHints })).window.document;
  const hints = (id) => { const node = rendered.querySelector(`[data-nw-node="${id}"]`); return [node.getAttribute("fetchpriority"), node.getAttribute("loading")]; };
  assert.deepEqual(["logo", "logo-text", "hero", "second", "footer-logo"].map(hints),
    [[null, null], [null, null], ["high", null], [null, "lazy"], [null, "lazy"]]);
});

test("published URL images take width and height from the site's asset records when the node has none", () => {
  const media = "https://media.example.test", image = (id, attrs = {}) => ({ type: "element", id, tag: "img", attrs: { src: `${media}/${id}.jpg`, alt: id, ...attrs }, children: [] });
  const document = { schemaVersion: 1, siteId: "site", pageId: "home", locale: "ja", revision: 1, title: "画像", tokens: {}, body: [
    image("body-photo"), image("sized", { width: 10, height: 20 }), image("unknown"), image("cms-photo"),
    { type: "element", id: "site-path", tag: "img", attrs: { src: "https://site.example.test/media/local.webp", alt: "local" }, children: [] }
  ] };
  const policy = emptyManagedPublicPolicy();
  policy.resourceOrigins = [media];
  const dimensions = new Map([[`${media}/body-photo.jpg`, { width: 2048, height: 1365 }], [`${media}/sized.jpg`, { width: 800, height: 600 }]]);
  const plan = planManagedPublicRender(document, policy, "https://site.example.test", [],
    [{ reference: { provider: "fixture", id: "cms" }, url: `${media}/cms-photo.jpg`, width: 640, height: 480, altText: "" },
      { reference: { provider: "fixture", id: "local" }, url: "/media/local.webp", width: 320, height: 240, altText: "" }], undefined, dimensions);
  const rendered = new JSDOM(renderPageToHtml(plan.document, managedPublicBlocks, { imageHints: plan.imageHints })).window.document;
  const size = (id) => { const node = rendered.querySelector(`[data-nw-node="${id}"]`); return [node.getAttribute("width"), node.getAttribute("height")]; };
  assert.deepEqual(["body-photo", "sized", "unknown", "cms-photo", "site-path"].map(size),
    [["2048", "1365"], ["10", "20"], [null, null], ["640", "480"], ["320", "240"]], "a site path and its full URL are the same image");
});

test("published image candidates stop at the image's own width when the asset records know it", () => {
  const media = "https://kamakura-media.niho.life", reference = { provider: "kamakura-source", id: "thumb" };
  const image = (id, extra) => ({ type: "element", id, tag: "img", attrs: { alt: id }, ...extra, children: [] });
  const document = { schemaVersion: 1, siteId: "kamakura", pageId: "home", locale: "ja", revision: 1, title: "画像", tokens: {}, body: [
    image("thumb", { asset: reference }), image("body", { attrs: { alt: "body", src: `${media}/studio/body.jpg` } }),
    image("tiny", { attrs: { alt: "tiny", src: `${media}/studio/tiny.png` } }), image("unknown", { attrs: { alt: "unknown", src: `${media}/studio/unknown.jpg` } })
  ] };
  const policy = emptyManagedPublicPolicy();
  policy.resourceOrigins = [media];
  const plan = planManagedPublicRender(document, policy, "https://site.example.test", [],
    [{ reference, url: `${media}/studio/thumb.webp`, width: 327, height: 327, altText: "" }], undefined,
    new Map([[`${media}/studio/body.jpg`, { width: 2048, height: 1365 }], [`${media}/studio/tiny.png`, { width: 96, height: 96 }]]));
  const widths = (id) => plan.imageHints[id].srcSet.split(", ").map((candidate) => Number(candidate.split(" ")[1].slice(0, -1)));
  assert.deepEqual(widths("thumb"), [320, 327]);
  assert.deepEqual(widths("body"), [320, 640, 960, 1280, 1920, 2048]);
  assert.deepEqual(widths("tiny"), [96]);
  assert.deepEqual(widths("unknown"), [320, 640, 960, 1280, 1920, 2560], "without a known width the candidates stay as before");
});

test("Studio uploads record the size of the primary AVIF image", () => {
  const u32 = (value) => [value >>> 24 & 255, value >>> 16 & 255, value >>> 8 & 255, value & 255], u16 = (value) => [value >>> 8 & 255, value & 255];
  const box = (type, body) => [...u32(8 + body.length), ...[...type].map((character) => character.charCodeAt(0)), ...body];
  const full = (type, body, version = 0, flags = 0) => box(type, [version, flags >>> 16 & 255, flags >>> 8 & 255, flags & 255, ...body]);
  const ispe = (width, height) => full("ispe", [...u32(width), ...u32(height)]);
  const avif = (primary) => new Uint8Array([
    ...box("ftyp", [..."avif"].map((character) => character.charCodeAt(0)).concat(u32(0))),
    ...full("meta", [
      ...full("pitm", u16(primary)),
      ...box("iprp", [
        ...box("ipco", [...ispe(1600, 900), ...ispe(4000, 3000)]),
        // item 1 → ispe 1（1600×900）、item 2（透明度などの補助）→ ispe 2（4000×3000）
        ...full("ipma", [...u32(2), ...u16(1), 1, 0x81, ...u16(2), 1, 0x02])
      ])
    ]),
    ...box("mdat", [...[..."ispe"].map((character) => character.charCodeAt(0)), 0, 0, 0, 0, ...u32(9999), ...u32(9999)])
  ]);
  assert.deepEqual(readImageDimensions(avif(1), "image/avif"), { width: 1600, height: 900 }, "the primary item's size, not the largest one");
  assert.deepEqual(readImageDimensions(avif(2), "image/avif"), { width: 4000, height: 3000 });
  assert.equal(readImageDimensions(avif(3), "image/avif"), null, "an unknown primary item has no size");
  assert.equal(readImageDimensions(avif(1).subarray(0, 40), "image/avif"), null);
});

test("Studio upload sizes are looked up by their public URL and by their site path", async () => {
  const db = { prepare() { return { bind() { return this; }, async all() {
    return { success: true, results: [{ asset_id: `img_${"b".repeat(24)}`, mime_type: "image/webp", width: 1200, height: 800 }] }; } }; } };
  const bucket = { async get() { return null; } };
  const url = `https://sites.example/_niho/assets/img_${"b".repeat(24)}.webp`;
  const { dimensions, studio } = await new CmsStore(db, bucket, undefined, "https://sites.example").publicationAssets("site");
  assert.deepEqual([...dimensions.keys()], [url, `/_niho/assets/img_${"b".repeat(24)}.webp`]);
  assert.deepEqual(dimensions.get(url), { width: 1200, height: 800 });
  assert.equal(studio.get(`img_${"b".repeat(24)}`).url, url, "the same read resolves the upload for its references");
  assert.equal((await new CmsStore(db, bucket).publicationAssets("site")).dimensions.size, 0);
});

test("published image sizes follow the node width and lazy images use auto sizes", () => {
  const media = "https://kamakura-media.niho.life";
  const image = (id, style, attrs = {}) => ({ type: "element", id, tag: "img", attrs: { src: `${media}/studio/${id}.jpg`, alt: id, ...attrs }, ...(style ? { style } : {}), children: [] });
  const document = { schemaVersion: 1, siteId: "kamakura", pageId: "home", locale: "ja", revision: 1, title: "画像", tokens: {}, body: [
    { type: "element", id: "main", tag: "main", children: [
      image("hero", { base: { width: "100%" }, responsive: [{ minWidth: 841, declarations: { width: 800 } }, { minWidth: 992, declarations: { width: "960px" } }] }),
      image("card", { base: { width: 327 } }),
      { type: "element", id: "art", tag: "picture", children: [
        { type: "element", id: "art-mobile", tag: "source", attrs: { media: "(max-width: 480px)", srcSet: `${media}/studio/art-mobile.webp` }, children: [] },
        image("art-image")
      ] }
    ] }
  ] };
  const policy = emptyManagedPublicPolicy();
  policy.resourceOrigins = [media];
  const plan = planManagedPublicRender(document, policy, "https://site.example.test", [], [], undefined,
    new Map([[`${media}/studio/art-mobile.webp`, { width: 1000, height: 600 }]]));
  assert.equal(plan.imageHints.hero.sizes, "(min-width:992px) 960px, (min-width:841px) 800px, 100vw", "the first image's sizes come from its px widths");
  assert.equal(plan.imageHints.card.sizes, "auto, 327px");
  assert.equal(plan.imageHints["art-image"].sizes, "auto, 100vw");
  assert.deepEqual(plan.imageHints["art-mobile"], {
    srcSet: [320, 640, 960, 1000].map((width) => `${media}/cdn-cgi/image/width=${width},format=auto/studio/art-mobile.webp ${width}w`).join(", "),
    sizes: "auto, 100vw" }, "a picture source gets transformed candidates and the image's sizes");
  const html = renderPageToHtml(plan.document, managedPublicBlocks, { imageHints: plan.imageHints });
  const source = new JSDOM(html).window.document.querySelector('[data-nw-node="art-mobile"]');
  assert.match(source.getAttribute("srcset"), /width=320,format=auto\/studio\/art-mobile\.webp 320w/u);
  assert.equal(source.getAttribute("sizes"), "auto, 100vw");
  assert.equal(source.getAttribute("media"), "(max-width: 480px)");
});

test("published background images use sized versions per screen band, preload the first one and lazy-load the rest", async () => {
  const media = "https://kamakura-media.niho.life";
  const ref = (id) => ({ provider: "kamakura-source", id });
  const box = (id, style, children = []) => ({ type: "element", id, tag: "div", style, children });
  const document = { schemaVersion: 1, siteId: "kamakura", pageId: "home", locale: "ja", revision: 1, title: "背景", tokens: {}, body: [
    { type: "element", id: "header", tag: "header", children: [box("header-bg", { base: { backgroundImage: { asset: ref("header") } } })] },
    { type: "element", id: "main", tag: "main", children: [
      box("hero", { base: { height: 400, backgroundImage: { asset: ref("hero") } }, responsive: [{ minWidth: 841, declarations: { backgroundImage: { asset: ref("wide") } } }] }),
      box("later", { base: { backgroundImage: { asset: ref("later") }, backgroundFilter: "brightness(90%)" } })
    ] }
  ] };
  const policy = emptyManagedPublicPolicy();
  policy.resourceOrigins = [media];
  const asset = (id, width) => ({ reference: ref(id), url: `${media}/studio/${id}.jpg`, width, height: Math.round(width / 2), altText: "" });
  const plan = planManagedPublicRender(document, policy, "https://site.example.test", [],
    [asset("header", 600), asset("hero", 2400), asset("wide", 3000), asset("later", 1000)]);
  const url = (id, width) => `${media}/cdn-cgi/image/width=${width},format=auto/studio/${id}.jpg`;

  // 最初の背景画像だけ先読み。広い段で別の画像に替わるので、840px までの段だけ。
  assert.equal(plan.preloads, [
    `<link rel="preload" as="image" imagesrcset="${url("hero", 640)} 1x, ${url("hero", 960)} 2x" media="(max-width:480px)" fetchpriority="high">`,
    `<link rel="preload" as="image" imagesrcset="${url("hero", 960)} 1x, ${url("hero", 1920)} 2x" media="(min-width:481px) and (max-width:840px)" fetchpriority="high">`
  ].join(""));
  assert.deepEqual([plan.imageHints.header?.lazyBackground, plan.imageHints["header-bg"]?.lazyBackground, plan.imageHints.hero?.lazyBackground, plan.imageHints.later?.lazyBackground],
    [undefined, undefined, undefined, true]);
  assert.match(plan.css, /html\[data-nw-js\] \[data-nw-lazy-bg\]/u);

  const html = renderPageToHtml(plan.document, managedPublicBlocks, { assets: plan.assets, imageHints: plan.imageHints });
  const css = [...new JSDOM(html).window.document.querySelectorAll("style")].map((tag) => tag.textContent).join("");
  const heroSets = css.match(/image-set\(url\("[^"]*\/hero\.jpg"\)[^)]*\)/gu) ?? [];
  assert.deepEqual(heroSets.map((value) => value.match(/width=(\d+)/u)[1]), ["640", "960"], "the hero picks a version for each band up to 840px only");
  assert.match(css, /@media \(min-width:1281px\)\{[^@]*background-image:image-set\(url\("[^"]*width=1920[^"]*\/wide\.jpg"\)/u, "the author's wide image chooses its own versions above 840px");
  assert.match(css, /::before\{[^}]*background-image:image-set\(url\("[^"]*later\.jpg"\)/u, "an isolated background chooses its version on ::before");
  assert.equal((css.match(/header\.jpg"\) 1x\)/gu) ?? []).length, 1, "a small image does not repeat the same version in every band");
  assert.equal(new JSDOM(html).window.document.querySelector('[data-nw-node="later"]').hasAttribute("data-nw-lazy-bg"), true);

  const head = await plan.head(null);
  assert.match(head.scripts, /^<script>\(\(\)=>\{const d=document;d\.documentElement\.setAttribute\("data-nw-js",""\)/u);
  assert.match(head.csp, /script-src 'sha256-[A-Za-z0-9+/=]+'/u);

  const dom = new JSDOM(`<!doctype html><html data-nw-js><head><style>${plan.css}[data-nw-node="x"]{background-image:url("https://example.test/a.png")}</style></head><body><div data-nw-node="x" data-nw-lazy-bg></div></body></html>`);
  const element = dom.window.document.querySelector("div");
  assert.equal(dom.window.getComputedStyle(element).backgroundImage, "none", "the background waits while the element is far away");
  element.removeAttribute("data-nw-lazy-bg");
  assert.match(dom.window.getComputedStyle(element).backgroundImage, /a\.png/u);
  dom.window.close();
});


test("published backgrounds treat main's own background as the first one and lazy-load component backgrounds", () => {
  const media = "https://kamakura-media.niho.life", ref = (id) => ({ provider: "kamakura-source", id });
  const document = { schemaVersion: 1, siteId: "kamakura", pageId: "home", locale: "ja", revision: 1, title: "背景", tokens: {}, body: [
    { type: "element", id: "main", tag: "main", style: { base: { backgroundImage: { asset: ref("main") } } }, children: [
      { type: "element", id: "inner", tag: "div", style: { base: { backgroundImage: { asset: ref("inner") } } }, children: [] },
      { type: "component", id: "card", block: "Card", props: {}, style: { base: { backgroundImage: { asset: ref("card") } } } }
    ] }
  ] };
  const policy = emptyManagedPublicPolicy();
  policy.resourceOrigins = [media];
  const asset = (id) => ({ reference: ref(id), url: `${media}/studio/${id}.jpg`, width: 1200, height: 800, altText: "" });
  const plan = planManagedPublicRender(document, policy, "https://site.example.test", [], [asset("main"), asset("inner"), asset("card")]);
  assert.match(plan.preloads, /\/studio\/main\.jpg 1x/u, "the background of main itself is the first one");
  assert.deepEqual([plan.imageHints.main?.lazyBackground, plan.imageHints.inner?.lazyBackground, plan.imageHints.card?.lazyBackground], [undefined, true, true]);
  const blocks = { ...managedPublicBlocks, Card: { props: {}, component: () => createElement("p", null, "card") } };
  const html = renderPageToHtml(plan.document, blocks, { assets: plan.assets, imageHints: plan.imageHints });
  assert.equal(new JSDOM(html).window.document.querySelector('[data-nw-node="card"]').hasAttribute("data-nw-lazy-bg"), true, "the component wrapper carries the marker");
});


test("published Kamakura images select a request-sized version and negotiated modern format", async () => {
  const mediaOrigin = "https://kamakura-media.niho.life", reference = { provider: "kamakura-source", id: "cover" };
  const mediaUrl = `${mediaOrigin}/uploads/cover.jpg`, assetUrl = `${mediaOrigin}/uploads/asset.webp`;
  const document = {
    schemaVersion: 1, siteId: "kamakura", pageId: "home", locale: "ja", revision: 1, title: "画像",
    meta: { ogImage: { src: `${mediaOrigin}/uploads/og.png`, alt: "OG" } }, tokens: {},
    body: [
      { type: "element", id: "explicit-lazy-image", tag: "img", attrs: { src: `${mediaOrigin}/uploads/lazy.jpg`, alt: "Lazy", loading: "lazy" }, children: [] },
      { type: "element", id: "asset-image", tag: "img", asset: reference, attrs: { alt: "Asset" }, children: [] },
      { type: "element", id: "url-image", tag: "img", attrs: { src: mediaUrl, alt: "URL" }, children: [] },
      { type: "element", id: "gif-image", tag: "img", attrs: { src: `${mediaOrigin}/uploads/animated.gif`, alt: "GIF" }, children: [] },
      { type: "element", id: "other-image", tag: "img", attrs: { src: "https://images.example.test/cover.jpg", alt: "Other" }, children: [] }
    ]
  };
  const policy = emptyManagedPublicPolicy();
  policy.resourceOrigins = [mediaOrigin, "https://images.example.test"];
  const plan = planManagedPublicRender(document, policy, "https://site.example.test", [], [
    { reference, url: assetUrl, width: 800, height: 600, altText: "" }
  ]);
  const html = renderPageToHtml(plan.document, managedPublicBlocks, { assets: plan.assets, imageHints: plan.imageHints });
  const rendered = new JSDOM(html).window.document;
  const explicitLazyImage = rendered.querySelector('[data-nw-node="explicit-lazy-image"]');
  const assetImage = rendered.querySelector('[data-nw-node="asset-image"]');
  const urlImage = rendered.querySelector('[data-nw-node="url-image"]');
  assert.equal(explicitLazyImage?.getAttribute("loading"), "lazy");
  assert.equal(explicitLazyImage?.hasAttribute("fetchpriority"), false, "an explicitly lazy image does not consume the high-priority slot");
  assert.equal(explicitLazyImage?.getAttribute("decoding"), "async");
  assert.equal(assetImage?.getAttribute("src"), `${mediaOrigin}/cdn-cgi/image/width=auto,format=auto/uploads/asset.webp`);
  // 素材の幅（800px）より広い候補は出さない。
  assert.equal(assetImage?.getAttribute("srcset"), [320, 640, 800].map((width) => `${mediaOrigin}/cdn-cgi/image/width=${width},format=auto/uploads/asset.webp ${width}w`).join(", "));
  assert.equal(assetImage?.getAttribute("sizes"), "100vw");
  assert.equal(assetImage?.getAttribute("fetchpriority"), "high");
  assert.equal(assetImage?.hasAttribute("loading"), false);
  assert.equal(urlImage?.getAttribute("src"), `${mediaOrigin}/cdn-cgi/image/width=auto,format=auto/uploads/cover.jpg`);
  assert.equal(urlImage?.getAttribute("srcset"), [320, 640, 960, 1280, 1920, 2560].map((width) => `${mediaOrigin}/cdn-cgi/image/width=${width},format=auto/uploads/cover.jpg ${width}w`).join(", "));
  assert.equal(urlImage?.getAttribute("sizes"), "auto, 100vw", "lazy images let the browser use the laid-out width");
  assert.equal(urlImage?.getAttribute("loading"), "lazy");
  assert.equal(urlImage?.getAttribute("decoding"), "async");
  assert.equal(rendered.querySelector('[data-nw-node="gif-image"]')?.getAttribute("src"), `${mediaOrigin}/uploads/animated.gif`);
  assert.equal(rendered.querySelector('[data-nw-node="gif-image"]')?.hasAttribute("srcset"), false);
  assert.equal(rendered.querySelector('[data-nw-node="gif-image"]')?.getAttribute("loading"), "lazy");
  assert.equal(rendered.querySelector('[data-nw-node="other-image"]')?.getAttribute("src"), "https://images.example.test/cover.jpg");
  assert.equal(rendered.querySelector('[data-nw-node="other-image"]')?.hasAttribute("srcset"), false);
  assert.equal(plan.document.meta.ogImage.src, `${mediaOrigin}/cdn-cgi/image/width=1200,format=auto/uploads/og.png`);
  assert.match((await plan.head(null)).csp, new RegExp(`img-src[^;]*${mediaOrigin.replaceAll(".", "\\.")}`, "u"));
});

testWithD1("Access service token reads only versioned Studio build files outside the editing API", async (t) => {
  const h = await fixture(t);
  const service = { service: true, token: h.serviceToken };
  const asset = await h.send(MANAGEMENT_ORIGIN, "GET", "/assets/app-0123456789ab.js", undefined, service);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get("Cache-Control"), "private, max-age=31536000, immutable");
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "HEAD", "/assets/chunks/project-dashboard-AAA11111.js", undefined, service)).status, 200);
  for (const path of ["/", "/projects/fixture/sites/fixture", "/assets/app.js", "/index.html"]) {
    assert.equal((await h.send(MANAGEMENT_ORIGIN, "GET", path, undefined, service)).status, 401, path);
  }
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "GET", "/api/session", undefined, service), 401)).error, "session_expired");
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", "/assets/app-0123456789ab.js", undefined, service)).status, 401);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "GET", "/assets/app-0123456789ab.js")).status, 200);
});

testWithD1("release smoke passes against the Studio Worker with only a pages.read service grant", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Release smoke", slug: "release-smoke", locale: "ja" }), 201);
  const readRegisteredSite = async (project, siteId) => registeredManagedSite(JSON.stringify([{ success: true,
    results: h.sqlite.prepare(registeredManagedSiteQuery(project, siteId)).all() }]));
  const { slug } = await readRegisteredSite(site.projectId, site.siteId);
  const settings = readReleaseSettings({
    CLOUDFLARE_ACCOUNT_ID: "a".repeat(32), STUDIO_DATABASE_ID: "dddddddd-eeee-4444-8888-ffffffffffff",
    STUDIO_ORIGIN: MANAGEMENT_ORIGIN, PUBLIC_SITES_ORIGIN: PUBLIC_ORIGIN, LIVE_PREVIEW_ORIGIN: "https://draft.example.test",
    STUDIO_ACCESS_ISSUER: "https://access.example.test", STUDIO_ACCESS_AUDIENCE: "b".repeat(64),
    STUDIO_SMOKE_PROJECT_ID: site.projectId, STUDIO_SMOKE_SITE_ID: site.siteId, STUDIO_SMOKE_PUBLIC_PATH: `/s/${slug}/`,
    STUDIO_SMOKE_ACCESS_CLIENT_ID: SERVICE_CLIENT, STUDIO_SMOKE_ACCESS_CLIENT_SECRET: "e".repeat(64),
    STUDIO_TURNSTILE_SITE_KEY: "0x4AAAAAAA-fixture_key"
  });
  const script = Buffer.from("export {};");
  h.env.ASSETS = { async fetch() { return new Response(script, { headers: { "Content-Type": "text/javascript" } }); } };
  const assets = { entry: "/assets/app-0123456789ab.js", script, chunkPath: "/assets/chunks/project-dashboard-AAA11111.js", chunk: script };
  // Access exchanges the service token credentials for its JWT before the request reaches the Worker.
  const request = (url, init) => {
    const headers = new Headers(init.headers);
    if (headers.get("CF-Access-Client-Id") === SERVICE_CLIENT) {
      headers.delete("CF-Access-Client-Id");
      headers.delete("CF-Access-Client-Secret");
      headers.set("Cf-Access-Jwt-Assertion", h.serviceToken);
    }
    return h.fetch(url, { headers });
  };
  await assert.rejects(() => smokeStudio(settings, assets, request, readRegisteredSite), /HTTP 403/u);
  h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject) VALUES (?, ?, ?, 'pages.read', ?)`)
    .run(SERVICE_CLIENT, site.projectId, site.siteId, OWNER);
  await smokeStudio(settings, assets, request, readRegisteredSite);
});

testWithD1("Studio capability discovery reads service grants and project membership a bounded number of times", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Discovery grants", slug: "discovery-grants", locale: "ja" }), 201);
  const grant = (capability) => h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject)
      VALUES (?, ?, ?, ?, ?)`).run(SERVICE_CLIENT, site.projectId, site.siteId, capability, OWNER);
  grant("pages.read");
  const path = `/api/edit/v1/sites/${site.siteId}/capabilities`;
  const readOnly = await body(await h.send(MANAGEMENT_ORIGIN, "GET", path, undefined,
    { cli: true, service: true, token: h.serviceToken }), 200);
  assert.ok(readOnly.operations.some(({ id }) => id === "pages.inspect"));
  assert.ok(!readOnly.operations.some(({ id }) => id === "site.publish"));
  assert.ok(!readOnly.operations.some(({ id }) => id === "pages.publish"), "page-level publishing is removed");
  for (const capability of ["pages.publish", "cms.read", "cms.edit", "cms.publish"]) {
    grant(capability);
  }
  let prepared = 0;
  const prepare = h.env.DB.prepare;
  h.env.DB.prepare = (sql) => { prepared += 1; return prepare(sql); };
  const discovered = await body(await h.send(MANAGEMENT_ORIGIN, "GET", path, undefined,
    { cli: true, service: true, token: h.serviceToken }), 200);
  const operationIds = new Set(discovered.operations.map(({ id }) => id));
  assert.ok(operationIds.has("site.publish"));
  assert.ok(!operationIds.has("pages.publish"));
  assert.ok(operationIds.has("cms.schema"));
  assert.ok(operationIds.has("cms.create"));
  assert.ok(operationIds.has("cms.save"));
  assert.ok(prepared <= 5, `capabilities discovery used ${prepared} D1 statements`);
});

testWithD1("Studio CLI shares public delivery settings, separate versions and owner grants with the GUI", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "CLI Settings", slug: "cli-settings", locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const endpoint = `/api/edit/v2/sites/${site.siteId}/operations/site.public`;
  const send = (method, path, input, options = { cli: true }) => h.send(MANAGEMENT_ORIGIN, method, path, input, options);
  const machine = { cli: true, service: true, token: h.serviceToken };
  h.sqlite.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name) VALUES (?, ?, 'editor', 'Editor')")
    .run(site.projectId, OTHER);
  assert.equal((await send("GET", endpoint + ".read", undefined, { auth: false })).status, 401);
  assert.equal((await send("GET", endpoint + ".read", undefined, { cli: true, token: h.otherToken })).status, 403);
  assert.equal((await send("GET", endpoint + ".read", undefined, machine)).status, 403);

  const grant = h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject)
    VALUES (?, ?, ?, ?, ?)`);
  grant.run(SERVICE_CLIENT, site.projectId, site.siteId, "site.settings.read", OWNER);
  const initial = await body(await send("GET", endpoint + ".read", undefined, machine), 200);
  const next = {
    domain: { ...initial.domain, hostname: "custom.example.test", pathPrefix: "/guides", noindex: false },
    origins: { ...initial.origins, frameOrigins: ["https://niho.life"], resourceOrigins: ["https://media.example.test"] }
  };
  assert.equal((await send("PUT", endpoint + ".save", next, machine)).status, 403);
  grant.run(SERVICE_CLIENT, site.projectId, site.siteId, "site.settings.write", OWNER);
  const saved = await body(await send("PUT", endpoint + ".save", next, machine), 200);
  assert.notEqual(saved.domain.version, initial.domain.version);
  assert.notEqual(saved.origins.version, initial.origins.version);
  const guiDomain = await body(await send("GET", api + "/public-domain", undefined, {}), 200);
  assert.deepEqual(guiDomain, { domain: saved.domain.hostname, pathPrefix: "/guides", noindex: false, version: saved.domain.version });
  const guiOrigins = await body(await send("GET", api + "/public-settings", undefined, {}), 200);
  assert.equal(guiOrigins.version, saved.origins.version);
  assert.deepEqual(guiOrigins.settings.frameOrigins, saved.origins.frameOrigins);
  assert.deepEqual(guiOrigins.settings.resourceOrigins, saved.origins.resourceOrigins);
  assert.deepEqual(await body(await send("PUT", endpoint + ".save", next, machine), 409), { error: "conflict", part: "domain" });
  assert.deepEqual(await body(await send("PUT", endpoint + ".save", saved, machine), 200), saved);

  h.sqlite.exec(`CREATE TEMP TRIGGER simulate_concurrent_policy_edit AFTER UPDATE OF public_domain_version ON managed_sites
    BEGIN UPDATE managed_sites SET public_policy_version = 'concurrent' WHERE site_id = NEW.site_id; END`);
  const changed = {
    domain: { ...saved.domain, hostname: "updated.example.test" },
    origins: { ...saved.origins, resourceOrigins: [] }
  };
  const partial = await body(await send("PUT", endpoint + ".save", changed, machine), 409);
  assert.deepEqual(partial, { error: "partial_save", saved: "domain", failed: "origins", cause: "conflict" });
  const after = await body(await send("GET", endpoint + ".read", undefined, machine), 200);
  assert.equal(after.domain.hostname, "updated.example.test");
  assert.deepEqual(after.origins, { ...saved.origins, version: "concurrent" });
});

testWithD1("Studio CLI and GUI share the map tile source, keep it on other saves and reset it to the default", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "CLI Map", slug: "cli-map", locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const endpoint = `/api/edit/v2/sites/${site.siteId}/operations/site.public`;
  const send = (method, path, input, options = { cli: true }) => h.send(MANAGEMENT_ORIGIN, method, path, input, options);
  const initial = await body(await send("GET", endpoint + ".read"), 200);
  assert.deepEqual(initial.map, { tileUrl: null, attribution: null, attributionUrl: null, version: initial.origins.version });
  const map = { tileUrl: "https://tiles.example.test/{z}/{x}/{y}.png", attribution: "架空の地図", attributionUrl: null };
  const saved = await body(await send("PUT", endpoint + ".save", { map: { ...map, version: initial.map.version } }), 200);
  assert.deepEqual(saved.map, { ...map, version: saved.origins.version });
  assert.notEqual(saved.map.version, initial.map.version);
  assert.deepEqual(await body(await send("PUT", endpoint + ".save", { map: { ...map, version: initial.map.version } }), 409), { error: "conflict", part: "map" });
  // 配信元の書式は保存時に拒否する。
  assert.equal((await send("PUT", endpoint + ".save", { map: { ...map, tileUrl: "http://tiles.example.test/{z}/{x}/{y}.png", version: saved.map.version } })).status, 422);
  // GUI が配信元を送らずに別の設定を保存しても、残る。
  const gui = await body(await send("GET", api + "/public-settings", undefined, {}), 200);
  const { map: kept, ...withoutMap } = gui.settings;
  assert.deepEqual(kept, { tileUrl: map.tileUrl, attribution: map.attribution });
  assert.equal((await send("POST", api + "/public-settings", { expectedVersion: gui.version,
    settings: { ...withoutMap, resourceOrigins: ["https://media.example.test"] } }, {})).status, 200);
  const after = await body(await send("GET", endpoint + ".read"), 200);
  assert.deepEqual({ ...after.map, version: undefined }, { ...map, version: undefined });
  const reset = await body(await send("PUT", endpoint + ".save", { map: { tileUrl: null, attribution: null, attributionUrl: null, version: after.map.version } }), 200);
  assert.deepEqual({ ...reset.map, version: undefined }, { tileUrl: null, attribution: null, attributionUrl: null, version: undefined });
  assert.equal((await body(await send("GET", api + "/public-settings", undefined, {}), 200)).settings.map, undefined);
});

testWithD1("Studio CLI embed registration uses the current page scope and edit grant", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "CLI Embed", slug: "cli-embed", locale: "ja" }), 201);
  await setFixturePublicPolicy(h, site, { frameOrigins: ["https://niho.life"], resourceOrigins: [] });
  h.sqlite.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name) VALUES (?, ?, 'editor', 'Editor')")
    .run(site.projectId, OTHER);
  const endpoint = `/api/edit/v2/sites/${site.siteId}/operations/pages.embed-register`;
  const send = (pageId, input, options) => h.send(MANAGEMENT_ORIGIN, "POST", `${endpoint}/${pageId}`, input, options);
  const launch = { v: 1, flow: "inquiry", spotId: "example", publicId: "example", launchTokenVersion: 1,
    parentOrigin: PUBLIC_ORIGIN, allowedPathPrefix: "/s/cli-embed/" };
  const token = `${Buffer.from(JSON.stringify(launch)).toString("base64url")}.${"a".repeat(43)}`;
  const input = { locale: "ja", src: `https://niho.life/embed/inquiry/example?launchToken=${token}` };
  const machine = { cli: true, service: true, token: h.serviceToken };
  assert.equal((await send("home", input, machine)).status, 403);
  const grant = h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject)
    VALUES (?, ?, ?, ?, ?)`);
  grant.run(SERVICE_CLIENT, site.projectId, site.siteId, "pages.read", OWNER);
  assert.equal((await send("home", input, machine)).status, 403);
  grant.run(SERVICE_CLIENT, site.projectId, site.siteId, "pages.edit", OWNER);
  assert.equal((await send("other-page", input, machine)).status, 403);
  assert.equal((await send("home", { ...input, locale: "en" }, machine)).status, 403);
  assert.equal((await send("home", { ...input, src: "https://example.test/" }, machine)).status, 422);
  const machineResult = await body(await send("home", input, machine), 201);
  const editorResult = await body(await send("home", input, { cli: true, token: h.otherToken }), 201);
  assert.match(machineResult.refId, /^emb_[0-9a-f]{32}$/u);
  assert.match(editorResult.refId, /^emb_[0-9a-f]{32}$/u);
  assert.notEqual(machineResult.refId, editorResult.refId);
  const common = (launchTokenVersion, overrides = {}) => {
    const payload = { v: 1, flow: "inquiry", spotId: "example", publicId: "managed-default:example",
      launchTokenVersion, parentOrigin: "https://managed-default.niho.embed", allowedPathPrefix: null, ...overrides };
    return { locale: "ja", src: `https://niho.life/embed/inquiry/example?embed=1&iframeOnly=1&bgColor=faf7f2&textColor=334455&fontSize=large&fontFamily=mincho&launchToken=${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${"b".repeat(43)}` };
  };
  const commonResult = await body(await send("home", common(2), machine), 201);
  assert.deepEqual(commonResult.sample, { kind: "inquiry", look: { bgColor: "faf7f2", textColor: "334455", fontSize: "large", fontFamily: "mincho" } });
  assert.equal((await send("home", common(1), machine)).status, 422, "共通v1は受け入れない");
  assert.equal((await send("home", common(2, { publicId: "managed-default:other" }), machine)).status, 422);
  assert.equal((await send("home", common(2, { allowedPathPrefix: "/s/cli-embed/" }), machine)).status, 422);
  const stored = h.sqlite.prepare("SELECT site_id, page_id, locale FROM managed_embed_connections WHERE ref_id = ?").get(machineResult.refId);
  assert.deepEqual({ ...stored }, { site_id: site.siteId, page_id: "home", locale: "ja" });
});

testWithD1("Studio form canvas sample resolves only approved references on the current page", async (t) => {
  const h = await fixture(t), slug = "form-sample";
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Form sample", slug, locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`, publicPath = `/s/${slug}/`;
  const send = (method, path, value, options) => h.send(MANAGEMENT_ORIGIN, method, api + path, value, options);
  await setFixturePublicPolicy(h, site, { frameOrigins: ["https://niho.life"], resourceOrigins: [] });
  const other = await pageChange(send, { action: "create", siteId: site.siteId, locale: "ja", title: "Other", path: "/other" });
  const register = async (flow, pageId = "home", path = publicPath) => {
    const launch = { v: 1, flow, spotId: "sample-spot", publicId: "sample-public-id", launchTokenVersion: 1,
      parentOrigin: PUBLIC_ORIGIN, allowedPathPrefix: path };
    const token = `${Buffer.from(JSON.stringify(launch)).toString("base64url")}.${"a".repeat(43)}`;
    const src = `https://niho.life/embed/${flow}/sample-spot?launchToken=${token}&iframeOnly=1`;
    return body(await send("POST", `/${pageId}/embed-connection`, { src, locale: "ja" }), 201);
  };
  const inquiry = await register("inquiry"), rental = await register("rental"), dropin = await register("dropin");
  const elsewhere = await register("rental", other.page.pageId, publicPath + "other");
  assert.deepEqual(inquiry, { refId: inquiry.refId, sample: { kind: "inquiry" } });
  assert.deepEqual(rental, { refId: rental.refId, sample: { kind: "rental" } });
  assert.deepEqual(dropin, { refId: dropin.refId, sample: { kind: "dropin" } });
  const storedSrc = h.sqlite.prepare("SELECT src FROM managed_embed_connections WHERE ref_id = ?").get(dropin.refId).src;
  assert.equal(new URL(storedSrc).searchParams.has("iframeOnly"), false, "登録時にStudioの既存ランタイム向けに正規化する");
  const accented = await body(await send("POST", "/home/embed-connection", { locale: "ja", refId: rental.refId, accent: "12ABef" }), 201);
  assert.deepEqual(accented, { refId: accented.refId, sample: { kind: "rental", accent: "12abef" } });
  assert.notEqual(accented.refId, rental.refId);
  assert.equal(h.sqlite.prepare("SELECT src FROM managed_embed_connections WHERE ref_id = ?").get(rental.refId).src.includes("accent="), false, "old ref stays immutable");
  assert.match(h.sqlite.prepare("SELECT src FROM managed_embed_connections WHERE ref_id = ?").get(accented.refId).src, /[?&]accent=12abef(?:&|$)/u);
  const looked = await body(await send("POST", "/home/embed-connection", { locale: "ja", refId: rental.refId,
    look: { bgColor: "faf7f2", textColor: "334455", fontSize: "large", fontFamily: "mincho" } }), 201);
  assert.deepEqual(looked.sample, { kind: "rental", look: { bgColor: "faf7f2", textColor: "334455", fontSize: "large", fontFamily: "mincho" } });
  assert.notEqual(looked.refId, rental.refId);
  assert.equal(new URL(h.sqlite.prepare("SELECT src FROM managed_embed_connections WHERE ref_id = ?").get(rental.refId).src).searchParams.has("bgColor"), false,
    "old ref stays immutable for look edits");
  const resetLook = await body(await send("POST", "/home/embed-connection", { locale: "ja", refId: looked.refId, look: {} }), 201);
  assert.deepEqual(resetLook.sample, { kind: "rental" });
  const resetUrl = new URL(h.sqlite.prepare("SELECT src FROM managed_embed_connections WHERE ref_id = ?").get(resetLook.refId).src);
  for (const key of ["bgColor", "textColor", "fontSize", "fontFamily"]) assert.equal(resetUrl.searchParams.has(key), false);
  assert.equal((await send("POST", `/${other.page.pageId}/embed-connection`, { locale: "ja", refId: rental.refId, accent: null })).status, 403, "another page cannot reuse the ref");

  const original = await body(await send("GET", "/home"), 200);
  assert.equal(original.embedSamples, undefined, "a registered connection is only included for references in this document");
  original.document.body.push(...[inquiry.refId, rental.refId, dropin.refId, accented.refId, elsewhere.refId].map((refId, index) =>
    ({ type: "component", id: `form-${index}`, block: "ManagedEmbed", props: { refId, background: "white", initialHeight: 720 } })));
  await body(await send("PUT", "/home/draft", { expectedVersion: original.version, document: original.document }), 200);
  const snapshot = await body(await send("GET", "/home"), 200);
  assert.deepEqual(snapshot.embedSamples, { [inquiry.refId]: { kind: "inquiry" }, [rental.refId]: { kind: "rental" }, [dropin.refId]: { kind: "dropin" }, [accented.refId]: { kind: "rental", accent: "12abef" } });
  assert.equal(Object.hasOwn(snapshot.document, "embedSamples"), false);
  assert.doesNotMatch(JSON.stringify(snapshot), /launchToken|sample-spot|sample-public-id/u);
  assert.equal((await send("GET", "/home", undefined, { auth: false })).status, 401);
  const previewRequest = (refId, query = "locale=ja&background=transparent", options) =>
    send("GET", `/home/embed-preview?refId=${refId}&${query}`, undefined, options);
  const readSource = (refId, locale = "ja", options) =>
    send("GET", `/home/embed-connection?refId=${refId}&locale=${locale}`, undefined, options);
  const connection = await readSource(inquiry.refId);
  assert.equal(connection.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await body(connection, 200), { src: h.sqlite.prepare("SELECT src FROM managed_embed_connections WHERE ref_id = ?").get(inquiry.refId).src });
  assert.equal((await readSource(elsewhere.refId)).status, 403);
  assert.equal((await readSource(inquiry.refId, "en")).status, 403);
  assert.equal((await readSource(inquiry.refId, "ja", { auth: false })).status, 401);
  for (const [flow, ref] of Object.entries({ inquiry, rental, dropin })) {
    const response = await previewRequest(ref.refId);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Location"),
      `https://niho.life/embed/${flow}/sample-spot?preview=1&studioPreview=1&embed=1&lang=ja&bg=transparent`);
  }
  const override = await previewRequest(accented.refId, "locale=ja&background=white&accent=9025EA");
  assert.match(override.headers.get("Location"), /lang=ja&accent=9025ea$/u);
  const lookPreview = await previewRequest(looked.refId,
    "locale=ja&background=white&look=bgColor%3D112233%26textColor%3Dabcdef%26fontSize%3Dstandard%26fontFamily%3Dgothic");
  const lookLocation = new URL(lookPreview.headers.get("Location"));
  assert.deepEqual(Object.fromEntries(["bgColor", "textColor", "fontSize", "fontFamily"].map((key) => [key, lookLocation.searchParams.get(key)])),
    { bgColor: "112233", textColor: "abcdef", fontSize: "standard", fontFamily: "gothic" });
  const reset = await previewRequest(accented.refId, "locale=ja&background=white&accent=");
  assert.match(reset.headers.get("Location"), /lang=ja$/u);
  assert.equal((await previewRequest(elsewhere.refId)).status, 403);
  assert.equal((await previewRequest(inquiry.refId, "locale=en&background=white")).status, 403);
  assert.equal((await previewRequest(inquiry.refId, "locale=ja&background=white&launchToken=invalid")).status, 400);
  assert.equal((await previewRequest(inquiry.refId, undefined, { auth: false })).status, 401);

  const stylesApi = `/api/edit/v1/sites/${site.siteId}/operations/site.styles.`;
  const styles = await body(await h.send(MANAGEMENT_ORIGIN, "GET", stylesApi + "read", undefined, { cli: true }), 200);
  const root = snapshot.document.body.find(({ id }) => id === "form-1");
  assert.ok(root);
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", stylesApi + "edit", { expectedVersion: styles.draft.version,
    edits: [{ type: "componentLibrary", value: { schemaVersion: 1, siteId: site.siteId, revision: 1, tokens: {}, components: [
      { id: "rental-form", name: "貸切フォーム", kind: "part", version: 1,
        root: { type: "element", id: "rental-wrapper", tag: "div", children: [root] } }
    ] } }]
  }, { cli: true }), 200);
  snapshot.document.body = snapshot.document.body.map((node) => node !== root ? node : { type: "instance", id: "shared-rental", component: "rental-form" });
  await body(await send("PUT", "/home/draft", { expectedVersion: snapshot.version, document: snapshot.document }), 200);
  assert.deepEqual((await body(await send("GET", "/home"), 200)).embedSamples, snapshot.embedSamples);

  // 公開先を変更した接続と、許可リストから除いた接続は見本の対象から外れる。
  h.sqlite.prepare("UPDATE managed_embed_connections SET public_path = ? WHERE site_id = ? AND ref_id = ?")
    .run(publicPath + "renamed", site.siteId, inquiry.refId);
  assert.deepEqual((await body(await send("GET", "/home"), 200)).embedSamples, { [rental.refId]: { kind: "rental" }, [dropin.refId]: { kind: "dropin" }, [accented.refId]: { kind: "rental", accent: "12abef" } });
  await setFixturePublicPolicy(h, site, { frameOrigins: [], resourceOrigins: [] });
  assert.equal((await body(await send("GET", "/home"), 200)).embedSamples, undefined);
  assert.equal((await previewRequest(dropin.refId)).status, 422);
  assert.equal((await readSource(dropin.refId)).status, 422);
});

testWithD1("new sites allow HTTPS embeds by default and serve NIHO connections only for their active page revision", async (t) => {
  const h = await fixture(t);
  const { projectId, siteId } = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Embeds", slug: "embeds", locale: "ja" }), 201);
  const api = `/api/projects/${projectId}/sites/${siteId}/editor`, settingsPath = api + "/public-settings", publicPath = "/s/embeds/";
  const publicFetch = (url, init = {}) => publishedSiteRequest(new Request(url, init), h.env);
  h.sqlite.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name) VALUES (?, ?, 'editor', 'Editor')").run(projectId, OTHER);
  const send = (method, path, value, options) => h.send(MANAGEMENT_ORIGIN, method, path, value, options);
  const publish = () => publishSite(h.send, siteId);
  const initial = await body(await send("GET", settingsPath), 200);
  assert.deepEqual(initial.settings.frameOrigins, ["*"], "new Studio sites allow HTTPS iframe origins by default");
  const savePolicy = (settings, expectedVersion = initial.version, options) => send("POST", settingsPath, { expectedVersion, settings }, options);
  const frameOrigins = ["*"];
  const resourceOrigins = ["https://images.example.test", "https://video.example.test", "https://fonts.example.test"];
  const measurementId = "G-TEST12345", settings = { frameOrigins, resourceOrigins, ga4MeasurementId: measurementId };
  assert.equal((await savePolicy(settings, initial.version, { token: h.otherToken })).status, 403);
  assert.equal((await savePolicy({ ...settings, frameOrigins: ["https://frame.test;"] })).status, 422);
  assert.equal((await savePolicy({ ...settings, frameOrigins: [PUBLIC_ORIGIN] })).status, 422);
  assert.equal((await savePolicy({ ...settings, resourceOrigins: ["*"] })).status, 422, "the iframe wildcard does not allow arbitrary image or font sources");
  assert.equal((await savePolicy({ ...settings, scriptOrigins: ["*"] })).status, 422, "the iframe wildcard does not allow arbitrary scripts");
  assert.equal((await savePolicy({ ...settings, resourceOrigins: ["https://*.example.test"] })).status, 422);
  assert.equal((await savePolicy({ ...settings, ga4MeasurementId: 'G-BAD"><script>' })).status, 422);
  const savedPolicy = await body(await savePolicy(settings), 200);
  assert.equal((await savePolicy(settings)).status, 409);
  const embedRoute = api + "/home/embed-connection";
  const token = (parentOrigin, allowedPathPrefix, launchTokenVersion = 1) => {
    const publicId = launchTokenVersion === 2 ? "managed-default:example" : "example";
    const payload = { v: 1, flow: "rental", spotId: "example", publicId, launchTokenVersion, parentOrigin, allowedPathPrefix };
    return `${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${"a".repeat(43)}`;
  };
  const source = (parentOrigin, allowedPathPrefix, version) => `https://niho.life/embed/rental/example?launchToken=${token(parentOrigin, allowedPathPrefix, version)}`;
  assert.equal((await send("POST", embedRoute, { src: source(MANAGEMENT_ORIGIN, publicPath), locale: "ja" })).status, 422);
  assert.equal((await send("POST", embedRoute, { src: source(PUBLIC_ORIGIN, "/s/elsewhere/"), locale: "ja" })).status, 422);
  const src = source("https://managed-default.niho.embed", null, 2) + "&iframeOnly=1&bgColor=faf7f2&textColor=334455&fontSize=large&fontFamily=mincho";
  assert.equal((await send("POST", embedRoute, { src, locale: "en" })).status, 403);
  const { refId } = await body(await send("POST", embedRoute, { src, locale: "ja" }), 201);
  const resolvePath = `${PUBLIC_ORIGIN}${publicPath}?_niho_embed=${refId}`;
  assert.equal((await publicFetch(resolvePath)).status, 404);
  const snapshot = await body(await send("GET", api + "/home"), 200);
  snapshot.document.meta = { favicon: "https://denied.example.test/favicon.ico", ogImage: { src: "https://denied.example.test/og.webp", alt: "OG" } };
  const embed = (id, provider, source) => ({ type: "element", id, tag: "div", embed: { provider, title: id, source }, children: [] });
  const element = (id, tag, attrs, children = []) => ({ type: "element", id, tag, attrs, children });
  const lottie = "https://lottie.host/embed/3c903090-d3ad-440d-88f0-495c9793a00d/sample.json";
  snapshot.document.body[0].children.push(
    embed("youtube", "youtube", "https://www.youtube.com/watch?v=abcdefghijk"),
    embed("calendar", "url", "https://calendar.example.test/public"),
    embed("social", "vimeo", "https://vimeo.com/123"),
    embed("lottie", "lottie", lottie),
    element("image", "img", { src: "https://images.example.test/cover.webp", srcSet: "https://denied.example.test/zoom.webp", alt: "Cover" }),
    element("local-image", "img", { src: "/images/local.webp", alt: "Local" }),
    element("alt-image", "img", { src: "https://denied.example.test/alt.webp", alt: "Still described" }),
    element("picture", "picture", {}, [
      element("picture-source", "source", { srcSet: "https://images.example.test/cover.avif", type: "image/avif" }),
      element("picture-image", "img", { src: "https://denied.example.test/fallback.webp", srcSet: "https://denied.example.test/fallback-hi.webp", alt: "Responsive" })
    ]),
    element("picture-with-blocked-images", "picture", {}, [
      element("picture-source-denied", "source", { srcSet: "https://denied.example.test/all.avif", type: "image/avif" }),
      element("picture-image-denied", "img", { src: "https://denied.example.test/all.webp", alt: "Fallback description" })
    ]),
    element("picture-with-blocked-source", "picture", {}, [
      element("picture-source-optional-denied", "source", { srcSet: "https://denied.example.test/optional.avif", type: "image/avif" }),
      element("picture-image-allowed", "img", { src: "https://images.example.test/allowed.webp", alt: "Allowed description" })
    ]),
    element("video", "video", { src: "https://video.example.test/clip.mp4", poster: "https://denied.example.test/poster.webp", "aria-label": "Video" }),
    element("video-denied", "video", { src: "https://denied.example.test/clip.mp4", poster: "https://denied.example.test/blocked-poster.webp", "aria-label": "Unavailable video" }),
    { ...element("toggle", "div", {}, [
      element("toggled-video-denied", "video", { src: "https://denied.example.test/clip.mp4", poster: "https://images.example.test/for-unavailable-video.webp", title: "Unavailable interactive video" }),
      element("toggle-button", "button", { type: "button" }, [{ type: "text", text: "Play unavailable video" }])
    ]), interaction: { type: "video-toggle" } },
    { type: "component", id: "form", block: "ManagedEmbed", props: { refId, background: "white", initialHeight: 720 } },
    { type: "component", id: "form-fixed", block: "ManagedEmbed", props: { refId, background: "white", initialHeight: 960, autoHeight: false },
      slots: { frame: { base: { width: "480px" } } } }
  );
  for (const fontOrigin of ["https://fonts.example.test", "https://denied.example.test"]) {
    const document = structuredClone(snapshot.document);
    document.body[0].style = { base: { fontFamily: `url(${fontOrigin}/font.woff2)` } };
    // 文書の検査に落ちた位置と理由を返す（#775）。
    const rejected = await body(await send("PUT", api + "/home/draft", { expectedVersion: snapshot.version, document }), 422);
    assert.equal(rejected.error, "validation_failed");
    assert.equal(rejected.path, "$.body[0].style.base.fontFamily");
    assert.equal(rejected.nodeId, document.body[0].id);
    assert.equal(typeof rejected.reason, "string");
  }
  const saved = await body(await send("PUT", api + "/home/draft", { expectedVersion: snapshot.version, document: snapshot.document }), 200);
  assert.equal((await publicFetch(resolvePath)).status, 404);
  await publish();
  const response = await publicFetch(PUBLIC_ORIGIN + publicPath + "?ignored=1");
  const html = await response.text(), csp = response.headers.get("Content-Security-Policy");
  assert.equal(response.status, 200);
  assert.match(html, /youtube-nocookie\.com\/embed\/abcdefghijk/u);
  assert.match(html, /calendar\.example\.test\/public/u);
  assert.match(html, /player\.vimeo\.com/u, "the default wildcard permits a Vimeo iframe");
  assert.doesNotMatch(html, /launchToken|unused\.example\.test|denied\.example\.test|fonts\.example\.test/u);
  assert.match(html, /<img[^>]+src="https:\/\/images\.example\.test\/cover\.webp"/u);
  assert.match(html, /srcSet="https:\/\/images\.example\.test\/cover\.avif"/iu);
  assert.match(html, /aria-label="Still described"/u);
  assert.match(html, /aria-label="Fallback description"/u);
  assert.match(html, /src="https:\/\/images\.example\.test\/allowed\.webp"/u);
  assert.match(html, /src="https:\/\/video\.example\.test\/clip\.mp4"/u);
  assert.match(html, /Unavailable video<\/span>/u);
  assert.match(html, /Unavailable interactive video<\/span>/u);
  assert.doesNotMatch(html, /Play unavailable video|for-unavailable-video\.webp/u);
  assert.equal([...html.matchAll(/<video\b/gu)].length, 1);
  assert.ok(html.includes(`data-managed-embed-ref="${refId}"`));
  assert.ok(html.includes(PUBLIC_EMBED_SCRIPT) && html.includes(PUBLIC_PRESENTATION_SCRIPT));
  assert.match(csp, /frame-src https:\/\/calendar\.example\.test https:\/\/lottie\.host https:\/\/niho\.life https:\/\/player\.vimeo\.com https:\/\/www\.youtube-nocookie\.com/u);
  assert.doesNotMatch(csp, /frame-src[^;]*\*/u, "the public CSP still lists only origins actually used on this page");
  // GA4 は Google タグの公式の CSP 指定に合わせる。
  assert.match(csp, /script-src 'sha256-[^' ]+' https:\/\/\*\.googletagmanager\.com https:\/\/sites\.example\/s\/embeds\/_niho\/[^;]+;/u);
  assert.match(csp, /img-src 'self' https:\/\/\*\.google-analytics\.com https:\/\/\*\.googletagmanager\.com https:\/\/images\.example\.test;/u);
  assert.match(csp, /connect-src 'self' https:\/\/\*\.analytics\.google\.com https:\/\/\*\.google-analytics\.com https:\/\/\*\.googletagmanager\.com https:\/\/analytics\.google\.com;/u);
  assert.match(csp, /media-src https:\/\/video\.example\.test;/u);
  assert.match(csp, /font-src 'none';/u);
  assert.doesNotMatch(csp, /unused\.example\.test|denied\.example\.test|fonts\.example\.test|https:(?:[ ;]|$)|https:\/\/\*\.google\.com/u);
  assert.match(csp, /form-action 'none'/u);
  const analyticsScript = /<script>([^<]+)<\/script>/u.exec(html)[1];
  assert.ok(csp.includes(`'sha256-${createHash("sha256").update(analyticsScript).digest("base64")}'`));
  assert.ok(html.includes(`www.googletagmanager.com/gtag/js?id=${measurementId}`));
  // gtag.js は HTML に script 要素として書かず、load の後に1回だけ足す。config は先に1回だけ積む。
  assert.doesNotMatch(html, /<script[^>]+src="https:\/\/www\.googletagmanager\.com/u);
  const tagDom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { runScripts: "outside-only" });
  const gtagScripts = () => [...tagDom.window.document.querySelectorAll("script[src]")].map((script) => script.src);
  tagDom.window.eval(analyticsScript);
  if (tagDom.window.document.readyState !== "complete") {
    assert.deepEqual(gtagScripts(), [], "gtag.js is not requested before the load event");
    await new Promise((resolve) => tagDom.window.addEventListener("load", resolve, { once: true }));
  }
  await new Promise((resolve) => tagDom.window.setTimeout(resolve, 10));
  assert.deepEqual(gtagScripts(), [`https://www.googletagmanager.com/gtag/js?id=${measurementId}`]);
  tagDom.window.dispatchEvent(new tagDom.window.Event("load"));
  await new Promise((resolve) => tagDom.window.setTimeout(resolve, 10));
  assert.equal(gtagScripts().length, 1, "a second load event does not add gtag.js again");
  const commands = [...tagDom.window.dataLayer].map((entry) => [...entry]);
  assert.deepEqual(commands.map(([command]) => command), ["consent", "set", "js", "config"]);
  assert.deepEqual(JSON.parse(JSON.stringify(commands[0])), ["consent", "default", {
    ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied"
  }]);
  assert.deepEqual(JSON.parse(JSON.stringify(commands[1])), ["set", {
    allow_google_signals: false, allow_ad_personalization_signals: false
  }]);
  assert.equal(commands[3][1], measurementId);
  tagDom.window.close();
  const resolved = await publicFetch(resolvePath);
  assert.equal(resolved.headers.get("Cache-Control"), "no-store");
  const publishedSrc = new URL(src);
  publishedSrc.searchParams.delete("iframeOnly");
  assert.deepEqual(await body(resolved, 200), { src: publishedSrc.href });
  for (const path of [
    resolvePath + "&unexpected=1",
    resolvePath + "&_niho_embed=" + refId,
    `${PUBLIC_ORIGIN}/s/another/?_niho_embed=${refId}`,
    `${PUBLIC_ORIGIN}${publicPath}?_niho_embed=emb_${"a".repeat(32)}`
  ]) assert.equal((await publicFetch(path)).status, 404);
  const js = await publicFetch(PUBLIC_ORIGIN + PUBLIC_EMBED_SCRIPT);
  assert.match(js.headers.get("Content-Type"), /text\/javascript/u);
  assert.match(js.headers.get("Cache-Control"), /immutable/u);
  assert.equal((await publicFetch(PUBLIC_ORIGIN + "/_niho/other.js")).status, 404);

  const dom = new JSDOM(html, { url: PUBLIC_ORIGIN + publicPath + "?ignored=1", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  dom.window.eval(analyticsScript);
  const config = dom.window.dataLayer.filter((event) => event[0] === "config");
  assert.equal(config.length, 1);
  assert.equal(config[0][2].page_location, PUBLIC_ORIGIN + publicPath);
  dom.window.fetch = (input) => {
    assert.equal(input, resolvePath);
    return publicFetch(input);
  };
  const checkoutNavigations = [];
  await initializePublicNihoEmbeds(dom.window.document, dom.window, (destination) => checkoutNavigations.push(destination));
  const frame = dom.window.document.querySelector("[data-managed-embed-ref] iframe");
  const frameUrl = new URL(frame.src);
  assert.equal(frameUrl.searchParams.get("parentHref"), PUBLIC_ORIGIN + publicPath);
  assert.equal(frameUrl.searchParams.has("iframeOnly"), false, "従来の親ランタイム内だけiframeOnlyを外す");
  assert.deepEqual(Object.fromEntries(["bgColor", "textColor", "fontSize", "fontFamily"].map((key) => [key, frameUrl.searchParams.get(key)])),
    { bgColor: "faf7f2", textColor: "334455", fontSize: "large", fontFamily: "mincho" });
  assert.equal(frame.getAttribute("sandbox"), "allow-scripts allow-same-origin allow-forms");
  assert.equal(frame.hasAttribute("allow"), false, "NIHO forms do not receive Payment Request or other feature permissions");
  const resize = (origin, source) => dom.window.dispatchEvent(new dom.window.MessageEvent("message", {
    origin, source, data: { type: "niho-embed-resize", height: 950 }
  }));
  resize("https://other.example.test", frame.contentWindow);
  resize("https://niho.life", dom.window);
  assert.equal(frame.style.height, "720px");
  resize("https://niho.life", frame.contentWindow);
  assert.equal(frame.style.height, "950px");
  const fixedFrame = dom.window.document.querySelector("[data-managed-embed-fixed-height] iframe");
  resize("https://niho.life", fixedFrame.contentWindow);
  assert.equal(fixedFrame.style.height, "960px");
  assert.equal(fixedFrame.parentElement.style.minHeight, "960px");
  assert.equal(dom.window.getComputedStyle(fixedFrame.parentElement).width, "480px");
  for (const flow of ["inquiry", "dropin"]) dom.window.dispatchEvent(new dom.window.MessageEvent("message", {
    origin: "https://niho.life", source: frame.contentWindow, data: { type: "niho-embed-submitted", flow }
  }));
  const leads = dom.window.dataLayer.filter((event) => event[0] === "event" && event[1] === "generate_lead");
  assert.equal(leads.length, 1);
  assert.equal(leads[0][2].flow, "rental");

  const checkout = (origin, source, url) => dom.window.dispatchEvent(new dom.window.MessageEvent("message", {
    origin, source, data: { type: "niho-checkout", url }
  }));
  const allowedCheckouts = [
    "https://niho.life/billing/checkout?session=test",
    "https://checkout.stripe.com/c/pay/test-session",
    "https://square.link/u/test-checkout"
  ];
  for (const destination of allowedCheckouts) checkout("https://niho.life", frame.contentWindow, destination);
  assert.deepEqual(checkoutNavigations, allowedCheckouts);
  for (const destination of [
    "https://niho.life/admin",
    "https://niho.life.evil.test/billing/checkout",
    "https://checkout.stripe.com.evil.test/c/pay/test-session",
    "https://untrusted.example.test/checkout",
    "http://checkout.stripe.com/c/pay/test-session",
    "https://user:pass@checkout.stripe.com/c/pay/test-session",
    "https://checkout.stripe.com:444/c/pay/test-session"
  ]) checkout("https://niho.life", frame.contentWindow, destination);
  checkout("https://evil.example.test", frame.contentWindow, allowedCheckouts[0]);
  checkout("https://niho.life", dom.window, allowedCheckouts[0]);
  assert.deepEqual(checkoutNavigations, allowedCheckouts, "untrusted destinations, origins, and frames cannot trigger navigation");

  const publishedPage = await body(await send("GET", api + "/home"), 200);
  const noindexDoc = { ...publishedPage.document, meta: { noindex: true } };
  await body(await send("PUT", api + "/home/draft", { expectedVersion: publishedPage.version, document: noindexDoc }), 200);
  await publish();
  const noindexHtml = await (await publicFetch(PUBLIC_ORIGIN + publicPath, { headers: { "Cache-Control": "no-cache" } })).text();
  assert.match(noindexHtml, /name="robots" content="noindex, nofollow"/u);
  assert.ok(noindexHtml.includes(`www.googletagmanager.com/gtag/js?id=${measurementId}`));
  await body(await savePolicy({ frameOrigins: [], resourceOrigins: [], ga4MeasurementId: null }, savedPolicy.version), 200);
  assert.equal((await publicFetch(resolvePath, { headers: { "Cache-Control": "no-cache" } })).status, 200,
    "saving the shared settings leaves them pending until the site is published");
  const changes = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `/api/edit/v1/sites/${siteId}/operations/site.publication-changes`), 200);
  assert.ok(changes.changes.some((change) => change.kind === "shared" && change.id === "public-policy"));
  await publish();
  assert.equal((await publicFetch(resolvePath, { headers: { "Cache-Control": "no-cache" } })).status, 404);
  const revoked = await publicFetch(PUBLIC_ORIGIN + publicPath, { headers: { "Cache-Control": "no-cache" } });
  assert.match(revoked.headers.get("Content-Security-Policy"), /script-src 'none'/u);
  assert.doesNotMatch(await revoked.text(), /iframe|data-managed-embed-ref|type="module"|googletagmanager|images\.example\.test|video\.example\.test/u);
});

testWithD1("an indexed custom domain keeps the shared origin copy out of search", async (t) => {
  const h = await fixture(t);
  const publicFetch = (url) => publishedSiteRequest(new Request(url, { headers: { "Cache-Control": "no-cache" } }), h.env);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Indexed domain", slug: "indexed-domain", locale: "ja" }), 201);
  const domainPath = `/api/projects/${site.projectId}/sites/${site.siteId}/editor/public-domain`;
  await publishSite(h.send, site.siteId);
  const shared = PUBLIC_ORIGIN + "/s/indexed-domain/";
  assert.equal((await publicFetch(shared)).headers.get("X-Robots-Tag"), null, "the shared origin is the primary host before a domain is set");
  const initial = await body(await h.send(MANAGEMENT_ORIGIN, "GET", domainPath), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, { expectedVersion: initial.version, domain: "indexed.example.test", noindex: false }), 200);
  const publication = await publishSite(h.send, site.siteId);
  assert.deepEqual(publication.publicationTarget, { siteName: "Indexed domain", publicBaseUrl: "https://indexed.example.test" });
  const primary = await publicFetch("https://indexed.example.test/");
  assert.equal(primary.status, 200);
  assert.equal(primary.headers.get("X-Robots-Tag"), null);
  assert.match(await primary.text(), /<link rel="canonical" href="https:\/\/indexed\.example\.test\/">/u);
  const copy = await publicFetch(shared);
  assert.equal(copy.status, 200);
  assert.equal(copy.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.match(await copy.text(), /<link rel="canonical" href="https:\/\/indexed\.example\.test\/">/u);
  assert.equal((await publicFetch(PUBLIC_ORIGIN + "/s/indexed-domain/robots.txt")).headers.get("X-Robots-Tag"), "noindex, nofollow");
});

testWithD1("a custom domain path prefix scopes publication URLs, assets, runtimes, and host ownership", async (t) => {
  const h = await fixture(t);
  const publicFetch = (url, init = {}) => publishedSiteRequest(new Request(url, { ...init, headers: { "Cache-Control": "no-cache", ...(init.headers ?? {}) } }), h.env);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Guides", slug: "guides-site", locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`, domainPath = api + "/public-domain";
  const initial = await body(await h.send(MANAGEMENT_ORIGIN, "GET", domainPath), 200);
  assert.equal(initial.pathPrefix, "");
  for (const pathPrefix of ["/", "guides", "/guides/", "/guides//faq", "/guides/../faq", "/guides?draft=1", "/guides#top", "/guides%2Ffaq", "/s/guides-site", "/cdn-cgi/access"]) {
    assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, { expectedVersion: initial.version, domain: "docs.example.test", pathPrefix, noindex: false })).status, 422, pathPrefix);
  }
  const savedDomain = await body(await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, {
    expectedVersion: initial.version, domain: "docs.example.test", pathPrefix: "/guides", noindex: false
  }), 200);
  assert.deepEqual({ domain: savedDomain.domain, pathPrefix: savedDomain.pathPrefix, noindex: savedDomain.noindex },
    { domain: "docs.example.test", pathPrefix: "/guides", noindex: false });

  const snapshot = await body(await h.send(MANAGEMENT_ORIGIN, "GET", api + "/home"), 200);
  snapshot.document.body[0].children.push(
    { type: "element", id: "guide-link", tag: "a", attrs: { href: "/about?q=one#part" }, children: [{ type: "text", text: "About" }] },
    { type: "element", id: "guide-home-link", tag: "a", attrs: { href: "/?q=one#part" }, children: [{ type: "text", text: "Home" }] },
    { type: "element", id: "public-absolute", tag: "a", attrs: { href: "https://docs.example.test/guides/existing" }, children: [{ type: "text", text: "Existing" }] },
    { type: "element", id: "logical-prefix-segment", tag: "a", attrs: { href: "/guides/chapter" }, children: [{ type: "text", text: "Chapter" }] },
    { type: "element", id: "guide-image", tag: "img", attrs: { src: "/media/guide.webp", alt: "Guide" }, children: [] },
    { type: "element", id: "guide-loop", tag: "div", interaction: { type: "loop-box", speed: 20, pauseOnHover: true },
      children: [{ type: "element", id: "guide-loop-text", tag: "p", children: [{ type: "text", text: "Guide loop" }] }] }
  );
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", api + "/home/draft", { expectedVersion: snapshot.version, document: snapshot.document }), 200);
  const redirects = await body(await h.send(MANAGEMENT_ORIGIN, "GET", api + "/redirects"), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", api + "/redirects", {
    expectedVersion: redirects.version, redirects: [{ locale: "ja", fromPath: "/old-guides", toPath: "/" }]
  }), 200);
  await publishSite(h.send, site.siteId);

  const missingSlash = await publicFetch("https://docs.example.test/guides?q=one#part", { redirect: "manual" });
  assert.equal(missingSlash.status, 301);
  assert.equal(missingSlash.headers.get("Location"), "https://docs.example.test/guides/?q=one#part");
  const response = await publicFetch("https://docs.example.test/guides/");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /<link rel="canonical" href="https:\/\/docs\.example\.test\/guides\/">/u);
  assert.match(html, /href="\/guides\/about\?q=one#part"/u);
  assert.match(html, /href="https:\/\/docs\.example\.test\/guides\/existing"/u, "a complete public URL remains absolute");
  assert.match(html, /href="\/guides\/guides\/chapter"/u, "a logical page may share a segment with the site's publication prefix");
  assert.match(html, /src="\/guides\/media\/guide\.webp"/u);
  assert.ok(html.includes(`<script type="module" src="/guides${PUBLIC_PRESENTATION_SCRIPT}"></script>`));
  assert.match(html, /https:\/\/docs\.example\.test\/guides\/#website/u);
  assert.equal((await publicFetch(`https://docs.example.test/guides${PUBLIC_PRESENTATION_SCRIPT}`)).status, 200);
  assert.equal((await publicFetch("https://docs.example.test/")).status, 404);
  assert.equal((await publicFetch("https://docs.example.test/guides/missing")).status, 404);
  const sitemap = await (await publicFetch("https://docs.example.test/guides/sitemap.xml")).text();
  assert.match(sitemap, /https:\/\/docs\.example\.test\/guides\//u);
  const shared = await publicFetch(PUBLIC_ORIGIN + "/s/guides-site/");
  assert.equal(shared.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.match(await shared.text(), /<link rel="canonical" href="https:\/\/docs\.example\.test\/guides\/">/u);
  const sharedSitemap = await publicFetch(PUBLIC_ORIGIN + "/s/guides-site/sitemap.xml");
  assert.equal(sharedSitemap.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.doesNotMatch(await sharedSitemap.text(), /docs\.example\.test/u, "ordinary alias discovery stays empty");

  const transfer = (path, init = {}) => publicFetch(PUBLIC_ORIGIN + `/s/guides-site${path}`, {
    ...init, headers: { "X-Niho-Public-Base": "https://docs.example.test/guides", ...(init.headers ?? {}) }
  });
  const transferredHome = await transfer("/");
  assert.equal(transferredHome.status, 200);
  assert.equal(transferredHome.headers.get("X-Niho-Public-Base"), "https://docs.example.test/guides");
  assert.match(transferredHome.headers.get("Vary"), /X-Niho-Public-Base/iu);
  assert.equal(transferredHome.headers.get("X-Robots-Tag"), null, "verified transfer uses the primary host policy, not alias noindex");
  assert.equal(transferredHome.headers.get("Content-Security-Policy"), response.headers.get("Content-Security-Policy"));
  assert.match(await transferredHome.text(), /<link rel="canonical" href="https:\/\/docs\.example\.test\/guides\/">/u);
  const transferredRuntime = await transfer(PUBLIC_PRESENTATION_SCRIPT);
  assert.equal(transferredRuntime.status, 200);
  assert.equal(transferredRuntime.headers.get("X-Niho-Public-Base"), "https://docs.example.test/guides");
  const transferredSitemap = await transfer("/sitemap.xml");
  assert.match(await transferredSitemap.text(), /https:\/\/docs\.example\.test\/guides\//u, "verified transfer serves the full canonical sitemap");
  const transferredRedirect = await transfer("/old-guides?from=proxy", { redirect: "manual" });
  assert.equal(transferredRedirect.status, 301);
  assert.equal(transferredRedirect.headers.get("Location"), "https://docs.example.test/guides/?from=proxy");
  const transferredMissing = await transfer("/missing");
  assert.equal(transferredMissing.status, 404);
  assert.equal(transferredMissing.headers.get("X-Niho-Public-Base"), "https://docs.example.test/guides");
  assert.equal((await transfer("/", { method: "HEAD" })).status, 200);
  assert.equal((await transfer("/", { method: "POST" })).status, 405);
  assert.equal((await publicFetch("https://preview.sites.example/s/guides-site/", { headers: { "X-Niho-Public-Base": "https://docs.example.test/guides" } })).status, 403);
  for (const base of ["https://docs.example.test/guides/", "https://docs.example.test/guides?x=1", "https://docs.example.test/guides%2Fchild",
    "https://docs.example.test/guides/child", `${PUBLIC_ORIGIN}/s/guides-site`]) {
    assert.equal((await publicFetch(PUBLIC_ORIGIN + "/s/guides-site/", { headers: { "X-Niho-Public-Base": base } })).status, 403, base);
  }

  const pageNoindex = await body(await h.send(MANAGEMENT_ORIGIN, "GET", api + "/home"), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", api + "/home/draft", {
    expectedVersion: pageNoindex.version, document: { ...pageNoindex.document, meta: { ...pageNoindex.document.meta, noindex: true } }
  }), 200);
  await publishSite(h.send, site.siteId);
  assert.equal((await transfer("/")).headers.get("X-Robots-Tag"), "noindex, nofollow", "page noindex survives canonical transfer");
  const pageIndex = await body(await h.send(MANAGEMENT_ORIGIN, "GET", api + "/home"), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", api + "/home/draft", {
    expectedVersion: pageIndex.version, document: { ...pageIndex.document, meta: { ...pageIndex.document.meta, noindex: false } }
  }), 200);
  const seo = await body(await h.send(MANAGEMENT_ORIGIN, "GET", api + "/seo-settings"), 200);
  const noindexSeo = await body(await h.send(MANAGEMENT_ORIGIN, "POST", api + "/seo-settings", {
    expectedVersion: seo.version, settings: { ...seo.settings, robotsPolicy: "noindex" }
  }), 200);
  await publishSite(h.send, site.siteId);
  assert.equal((await transfer("/")).headers.get("X-Robots-Tag"), "noindex, nofollow", "site noindex survives canonical transfer");
  assert.doesNotMatch(await (await transfer("/sitemap.xml")).text(), /docs\.example\.test/u);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", api + "/seo-settings", {
    expectedVersion: noindexSeo.version, settings: { ...noindexSeo.settings, robotsPolicy: "index" }
  }), 200);
  await publishSite(h.send, site.siteId);
  const hostSettings = await body(await h.send(MANAGEMENT_ORIGIN, "GET", domainPath), 200);
  const hostNoindex = await body(await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, {
    expectedVersion: hostSettings.version, domain: "docs.example.test", pathPrefix: "/guides", noindex: true
  }), 200);
  assert.equal((await transfer("/")).headers.get("X-Robots-Tag"), "noindex, nofollow", "launch-time primary host noindex survives canonical transfer");
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, {
    expectedVersion: hostNoindex.version, domain: "docs.example.test", pathPrefix: "/guides", noindex: false
  }), 200);

  const other = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Other guides", slug: "other-guides", locale: "ja" }), 201);
  const otherPath = `/api/projects/${other.projectId}/sites/${other.siteId}/editor/public-domain`;
  const otherInitial = await body(await h.send(MANAGEMENT_ORIGIN, "GET", otherPath), 200);
  for (const pathPrefix of ["", "/guides", "/guides/faq"]) {
    assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", otherPath, { expectedVersion: otherInitial.version, domain: "docs.example.test", pathPrefix, noindex: true })).status, 409, pathPrefix);
  }
  const sibling = await body(await h.send(MANAGEMENT_ORIGIN, "POST", otherPath, {
    expectedVersion: otherInitial.version, domain: "docs.example.test", pathPrefix: "/help", noindex: true
  }), 200);
  assert.equal(sibling.pathPrefix, "/help");

  const underscore = await body(await h.send(MANAGEMENT_ORIGIN, "POST", otherPath, {
    expectedVersion: sibling.version, domain: "docs.example.test", pathPrefix: "/guide_one", noindex: true
  }), 200);
  const third = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Literal underscore", slug: "literal-underscore", locale: "ja" }), 201);
  const thirdPath = `/api/projects/${third.projectId}/sites/${third.siteId}/editor/public-domain`;
  const thirdInitial = await body(await h.send(MANAGEMENT_ORIGIN, "GET", thirdPath), 200);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", thirdPath, {
    expectedVersion: thirdInitial.version, domain: "docs.example.test", pathPrefix: "/guide-one", noindex: true
  })).status, 200, "underscore is compared literally, not as a LIKE wildcard");
  assert.equal((await publicFetch(PUBLIC_ORIGIN + "/s/other-guides/", {
    headers: { "X-Niho-Public-Base": "https://docs.example.test/guides" }
  })).status, 403, "a foreign shared alias cannot claim the canonical base");

  h.env.PUBLIC_SLASHLESS_ROOT_URL = "https://docs.example.test/guides";
  await publishSite(h.send, site.siteId);
  const slashlessHtml = await (await transfer("/?q=one")).text();
  assert.match(slashlessHtml, /<link rel="canonical" href="https:\/\/docs\.example\.test\/guides">/u);
  assert.match(slashlessHtml, /href="\/guides\?q=one#part"/u);
  assert.match(slashlessHtml, /href="\/guides\/about\?q=one#part"/u);
  assert.match(slashlessHtml, /src="\/guides\/media\/guide\.webp"/u);
  assert.match(await (await transfer("/sitemap.xml")).text(), /<loc>https:\/\/docs\.example\.test\/guides<\/loc>/u);
  assert.match(await (await transfer("/llms.txt")).text(), /\(https:\/\/docs\.example\.test\/guides\)/u);

  delete h.env.PUBLIC_SLASHLESS_ROOT_URL;
  await publishSite(h.send, site.siteId);
  assert.match(await (await transfer("/")).text(), /<link rel="canonical" href="https:\/\/docs\.example\.test\/guides\/">/u);

  const beforeMismatch = await body(await h.send(MANAGEMENT_ORIGIN, "GET", domainPath), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, {
    expectedVersion: beforeMismatch.version, domain: "changed.example.test", pathPrefix: "/guides", noindex: false
  }), 200);
  assert.equal((await publicFetch(PUBLIC_ORIGIN + "/s/guides-site/", {
    headers: { "X-Niho-Public-Base": "https://changed.example.test/guides" }
  })).status, 503, "a registered base is unavailable until the manifest is published for that exact base");
});

testWithD1("older public domain editors preserve the same host prefix unless root is explicit", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Legacy editor", slug: "legacy-editor", locale: "ja" }), 201);
  const path = `/api/projects/${site.projectId}/sites/${site.siteId}/editor/public-domain`;
  let saved = await body(await h.send(MANAGEMENT_ORIGIN, "GET", path), 200);
  const save = async (domain, extra = {}) => {
    saved = await body(await h.send(MANAGEMENT_ORIGIN, "POST", path, { expectedVersion: saved.version, domain, noindex: false, ...extra }), 200);
    return saved.pathPrefix;
  };
  assert.equal(await save("docs.example.test", { pathPrefix: "/guides" }), "/guides");
  assert.equal(await save("docs.example.test"), "/guides", "an old GUI changing noindex retains its scope");
  for (const capability of ["site.settings.read", "site.settings.write"]) {
    h.sqlite.prepare("INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject) VALUES (?, ?, ?, ?, ?)")
      .run(SERVICE_CLIENT, site.projectId, site.siteId, capability, OWNER);
  }
  const cliSaved = await body(await h.fetch(`${MANAGEMENT_ORIGIN}/api/edit/v2/sites/${site.siteId}/operations/site.public.save`, {
    method: "PUT", headers: { "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": h.serviceToken, "User-Agent": "niho-edit/0.1.0" },
    body: JSON.stringify({ domain: { hostname: saved.domain.toUpperCase(), version: saved.version, noindex: true } })
  }), 200);
  assert.equal(cliSaved.domain.pathPrefix, "/guides", "older CLI snapshots compare normalized hostnames and preserve the prefix");
  saved = await body(await h.send(MANAGEMENT_ORIGIN, "GET", path), 200);
  assert.equal(await save("docs.example.test", { pathPrefix: "" }), "", "root is an explicit edit");
  await save("docs.example.test", { pathPrefix: "/guides" });
  assert.equal(await save("other.example.test"), "", "a different hostname defaults to root");
  assert.equal(await save(null), "");
});

testWithD1("public domain overlap admission is atomic when a competing prefix is registered after the precheck", async (t) => {
  const h = await fixture(t);
  const first = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "First", slug: "atomic-first", locale: "ja" }), 201);
  const second = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Second", slug: "atomic-second", locale: "ja" }), 201);
  const firstPath = `/api/projects/${first.projectId}/sites/${first.siteId}/editor/public-domain`;
  const firstInitial = await body(await h.send(MANAGEMENT_ORIGIN, "GET", firstPath), 200);
  const hostsBefore = h.sqlite.prepare("SELECT hostname, path_prefix, noindex, is_primary FROM managed_site_hosts WHERE site_id = ? ORDER BY hostname, path_prefix")
    .all(first.siteId).map((row) => ({ ...row }));
  h.faults.beforePublicDomainBatch = () => h.sqlite.prepare(
    "INSERT INTO managed_site_hosts (hostname, path_prefix, site_id, noindex, is_primary) VALUES (?, ?, ?, 1, 0)"
  ).run("atomic.example.test", "/guides", second.siteId);
  const raced = await body(await h.send(MANAGEMENT_ORIGIN, "POST", firstPath, {
    expectedVersion: firstInitial.version, domain: "atomic.example.test", pathPrefix: "", noindex: false
  }), 409);
  assert.deepEqual(raced, { error: "domain_taken" });
  const after = await body(await h.send(MANAGEMENT_ORIGIN, "GET", firstPath), 200);
  assert.deepEqual(after, firstInitial, "the losing batch does not change the domain version or primary host");
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_site_hosts WHERE hostname = ? AND site_id = ?")
    .get("atomic.example.test", first.siteId).count, 0, "the guarded INSERT is also skipped");
  assert.deepEqual(h.sqlite.prepare("SELECT hostname, path_prefix, noindex, is_primary FROM managed_site_hosts WHERE site_id = ? ORDER BY hostname, path_prefix")
    .all(first.siteId).map((row) => ({ ...row })), hostsBefore);
});

testWithD1("custom domain serves a noindex root page with its private NIHO embed and GA4 tag", async (t) => {
  const h = await fixture(t);
  const publicFetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Cache-Control", "no-cache");
    return publishedSiteRequest(new Request(url, { ...init, headers }), h.env);
  };
  const cachedHtml = new Map();
  h.env.PUBLIC_HTML_CACHE = {
    async match(key) { return cachedHtml.get(key.url)?.clone() ?? null; },
    async put(key, response) { cachedHtml.set(key.url, response.clone()); }
  };
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Custom domain", slug: "custom-domain", locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const domainPath = api + "/public-domain";
  const initial = await body(await h.send(MANAGEMENT_ORIGIN, "GET", domainPath), 200);
  assert.equal(initial.domain, null);
  assert.equal(initial.noindex, true);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, { expectedVersion: initial.version, domain: "https://preview.example.test", noindex: true })).status, 422);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, { expectedVersion: initial.version, domain: "studio.example", noindex: true })).status, 422);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, { expectedVersion: initial.version, domain: "preview.example.test", noindex: true }, { token: h.otherToken })).status, 403);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, { expectedVersion: initial.version, domain: "preview.example.test", noindex: true }), 200);
  const catalog = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/catalog`), 200);
  assert.deepEqual(new Set(catalog.sites[0].domains), new Set([PUBLIC_ORIGIN, "https://preview.example.test"]));
  const directory = await body(await h.send(MANAGEMENT_ORIGIN, "GET", "/api/projects"), 200);
  const listed = directory.entries.find((entry) => entry.project.id === site.projectId);
  assert.deepEqual(listed.project.site.domains, [PUBLIC_ORIGIN, "https://preview.example.test"]);
  const second = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Other domain", slug: "other-domain", locale: "ja" }), 201);
  const secondDomain = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `/api/projects/${second.projectId}/sites/${second.siteId}/editor/public-domain`), 200);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", `/api/projects/${second.projectId}/sites/${second.siteId}/editor/public-domain`, {
    expectedVersion: secondDomain.version, domain: "preview.example.test", noindex: true
  })).status, 409);

  const frameOrigins = ["https://niho.life"];
  await setFixturePublicPolicy(h, site, { frameOrigins, resourceOrigins: [], ga4MeasurementId: "G-TEST12345" });
  const snapshot = await body(await h.send(MANAGEMENT_ORIGIN, "GET", api + "/home"), 200);
  const payload = { v: 1, flow: "inquiry", spotId: "example", publicId: "example", launchTokenVersion: 1,
    parentOrigin: "https://preview.example.test", allowedPathPrefix: "/" };
  const token = `${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${"a".repeat(43)}`;
  const src = `https://niho.life/embed/inquiry/example?launchToken=${token}`;
  const { refId } = await body(await h.send(MANAGEMENT_ORIGIN, "POST", api + "/home/embed-connection", { locale: "ja", src }), 201);
  snapshot.document.meta = { noindex: true };
  snapshot.document.body[0].children.push(
    { type: "element", id: "hero", tag: "img", attrs: { src: "/media/hero.webp", alt: "Hero" }, children: [] },
    { type: "component", id: "form", block: "ManagedEmbed", props: { refId, background: "white", initialHeight: 720 } }
  );
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", api + "/home/draft", { expectedVersion: snapshot.version, document: snapshot.document }), 200);
  await publishSite(h.send, site.siteId);

  const response = await publicFetch("https://preview.example.test/");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /<title>Custom domain<\/title>/u);
  assert.match(html, /name="robots" content="noindex, nofollow"/u);
  assert.match(html, /src="\/media\/hero\.webp"/u);
  assert.match(html, /data-managed-embed-ref="[^"]+"/u);
  assert.match(html, /www\.googletagmanager\.com\/gtag\/js\?id=G-TEST12345/u);
  assert.match(response.headers.get("Content-Security-Policy"), /https:\/\/niho\.life/u);
  assert.match(response.headers.get("Cache-Control"), /no-cache/u);
  assert.ok(response.headers.get("ETag"));
  assert.equal(response.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.doesNotMatch(html, /\/s\/custom-domain/u);
  assert.equal(cachedHtml.size, 1);
  const revalidated = await publicFetch("https://preview.example.test/", { headers: { "If-None-Match": response.headers.get("ETag") } });
  assert.equal(revalidated.status, 304);
  assert.equal(revalidated.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(await (await publicFetch("https://preview.example.test/")).text(), html);
  assert.equal(cachedHtml.size, 1);
  const changed = await body(await h.send(MANAGEMENT_ORIGIN, "GET", api + "/home"), 200);
  changed.document.title = "Custom domain updated";
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", api + "/home/draft", { expectedVersion: changed.version, document: changed.document }), 200);
  assert.match(await (await publicFetch("https://preview.example.test/")).text(), /<title>Custom domain<\/title>/u, "a saved draft is not public");
  await publishSite(h.send, site.siteId);
  assert.match(await (await publicFetch("https://preview.example.test/")).text(), /<title>Custom domain updated<\/title>/u);
  assert.equal(cachedHtml.size, 2);
  const publicScript = await publicFetch("https://preview.example.test/_niho/niho-embeds-012345abcdef.js");
  assert.equal(publicScript.status, 200);
  assert.equal(publicScript.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.notEqual((await publicFetch("https://unknown.example.test/")).status, 200);
  const robots = await publicFetch("https://preview.example.test/robots.txt");
  assert.equal(robots.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.match(await robots.text(), /Allow: \/\n/u);
  const sitemap = await publicFetch("https://preview.example.test/sitemap.xml");
  const sitemapBody = await sitemap.text();
  assert.match(sitemapBody, /<urlset/u);
  assert.doesNotMatch(sitemapBody, /preview\.example\.test/u);

  h.sqlite.exec(await readFile(new URL("../studio/post-deploy/0026_drop_managed_site_domain_mirror.sql", import.meta.url), "utf8"));
  const postMigrationDomain = await body(await h.send(MANAGEMENT_ORIGIN, "GET", domainPath), 200);
  const postMigrationUpdate = await body(await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, {
    expectedVersion: postMigrationDomain.version, domain: "preview.example.test", noindex: true
  }), 200);
  assert.equal(postMigrationUpdate.domain, "preview.example.test");
  const clearedDomain = await body(await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, {
    expectedVersion: postMigrationUpdate.version, domain: null, noindex: false
  }), 200);
  assert.deepEqual({ domain: clearedDomain.domain, noindex: clearedDomain.noindex }, { domain: null, noindex: true });
});

testWithD1("a page form is published with its fields, sends one notification without storing the input, and refuses bad submissions", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Forms", slug: "forms-site", locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const t_ = (text) => ({ type: "text", text });
  const el = (id, tag, attrs, children = [], extra = {}) => ({ type: "element", id, tag, attrs, children, ...extra });
  const snapshot = await body(await h.send(MANAGEMENT_ORIGIN, "GET", api + "/home"), 200);
  snapshot.document.body[0].children.push(el("contact", "form", { name: "contact" }, [
    el("l-name", "label", { htmlFor: "name" }, [t_("お名前")]), el("name", "input", { id: "name", name: "name", type: "text", required: true }),
    el("l-mail", "label", { htmlFor: "mail" }, [t_("メールアドレス")]), el("mail", "input", { id: "mail", name: "email", type: "email", required: true }),
    el("l-kind", "label", { htmlFor: "kind" }, [t_("ご相談の種類")]), el("kind", "select", { id: "kind", name: "category", required: true }, [
      el("k1", "option", { value: "service" }, [t_("サービスの導入")]), el("k2", "option", { value: "press" }, [t_("取材")])]),
    el("l-msg", "label", { htmlFor: "msg" }, [t_("お問い合わせ内容")]), el("msg", "textarea", { id: "msg", name: "message", required: true }),
    el("send", "button", { type: "submit" }, [t_("送信する")])
  ], { name: "お問い合わせ" }));
  const saved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", api + "/home/draft", { expectedVersion: snapshot.version, document: snapshot.document }), 200);

  // 通知先が無いと、フォームのあるページは公開しない（サイトの公開が失敗する。#528 でページ単位の公開は無い）。
  assert.equal(saved.revision, 2);
  const refused = await publishSite(h.send, site.siteId);
  assert.equal(refused.status, "failed");
  assert.match(refused.message, /フォームの通知先/u);

  const settings = await body(await h.send(MANAGEMENT_ORIGIN, "GET", api + "/public-settings"), 200);
  assert.equal(settings.settings.forms, undefined);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", api + "/public-settings", { expectedVersion: settings.version,
    settings: { frameOrigins: [], resourceOrigins: [], forms: { notifyEmails: ["Owner <owner@example.test>"] } } })).status, 422);
  const withForms = await body(await h.send(MANAGEMENT_ORIGIN, "POST", api + "/public-settings", { expectedVersion: settings.version,
    settings: { frameOrigins: [], resourceOrigins: [], forms: { notifyEmails: ["Owner@Example.test"] } } }), 200);
  assert.deepEqual(withForms.settings.forms, { notifyEmails: ["owner@example.test"] });
  // origin だけの保存（今の GUI と同じ形）でも、通知先は消えない。
  const originsOnly = await body(await h.send(MANAGEMENT_ORIGIN, "POST", api + "/public-settings", { expectedVersion: withForms.version,
    settings: { frameOrigins: [], resourceOrigins: ["https://media.example.test"] } }), 200);
  assert.deepEqual(originsOnly.settings.forms, { notifyEmails: ["owner@example.test"] });
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", api + "/public-settings", { expectedVersion: originsOnly.version,
    settings: { frameOrigins: [], resourceOrigins: [] } }, { token: h.otherToken })).status, 403);

  // テスト送信は保存済みの通知先へ、返信先付きで送る。
  const studioMail = [];
  h.env.EMAIL = { async send(message) { studioMail.push(message); } };
  assert.deepEqual(await body(await h.send(MANAGEMENT_ORIGIN, "POST", api + "/forms-test", {}), 200), { status: "sent", recipients: 1 });
  assert.equal(studioMail.length, 1);
  assert.equal(studioMail[0].to, "owner@example.test"); assert.equal(studioMail[0].replyTo, "owner@example.test");
  assert.match(studioMail[0].subject, /フォームの通知の確認/u);

  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  const page = await h.fetch(`${PUBLIC_ORIGIN}/s/forms-site/`);
  const html = await page.text();
  assert.equal(page.status, 200);
  const config = JSON.parse(/<script type="application\/json" id="nw-forms-config">([^<]*)<\/script>/u.exec(html)[1]);
  assert.deepEqual(config, { siteKey: TEST_TURNSTILE_SITE_KEY, submitPath: "/s/forms-site/_niho/forms/submit", forms: ["contact"] });
  assert.ok(html.includes(`<script type="module" src="/s/forms-site${PUBLIC_FORMS_SCRIPT}"></script>`));
  const csp = page.headers.get("Content-Security-Policy");
  assert.match(csp, /script-src [^;]*https:\/\/challenges\.cloudflare\.com/u);
  assert.match(csp, /frame-src [^;]*https:\/\/challenges\.cloudflare\.com/u);
  assert.match(csp, /connect-src 'self'/u);
  assert.match(csp, /form-action 'none'/u);
  assert.equal((await h.fetch(`${PUBLIC_ORIGIN}/s/forms-site${PUBLIC_FORMS_SCRIPT}`)).status, 200);

  const publicMail = [];
  let mailFails = false, turnstile = { success: true, hostname: "sites.example", action: "form" };
  h.env.EMAIL = { async send(message) { if (mailFails) throw new Error("provider down"); publicMail.push(message); } };
  h.env.TURNSTILE_SECRET_KEY = "test-secret";
  const originalFetch = globalThis.fetch;
  const verified = [];
  globalThis.fetch = async (url, init) => {
    if (String(url) === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      verified.push(Object.fromEntries(new URLSearchParams(String(init.body))));
      return new Response(JSON.stringify(turnstile), { headers: { "Content-Type": "application/json" } });
    }
    return originalFetch(url, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const marker = "鎌倉で場を開きたい-7f3a";
  const valid = { name: "鎌倉 花子", email: "hanako@example.test", category: "press", message: `${marker}\n2行目` };
  const submit = (payload, headers = {}) => h.send(PUBLIC_ORIGIN, "POST", "/s/forms-site/_niho/forms/submit",
    { path: "/s/forms-site/", formId: "contact", fields: valid, turnstileToken: "token", ...payload }, { auth: false, cli: true, headers: { Origin: PUBLIC_ORIGIN, ...headers } });

  assert.deepEqual(await body(await submit({}), 200), { ok: true });
  assert.equal(verified.at(-1).secret, "test-secret"); assert.equal(verified.at(-1).response, "token");
  assert.equal(publicMail.length, 1);
  assert.equal(publicMail[0].to, "owner@example.test");
  assert.equal(publicMail[0].replyTo, "hanako@example.test");
  assert.equal(publicMail[0].subject, "【Forms】お問い合わせに送信がありました");
  assert.ok(publicMail[0].text.includes(marker) && publicMail[0].text.includes("■ ご相談の種類\n取材"));

  assert.deepEqual((await body(await submit({ fields: { ...valid, category: "other", extra: "x" } }), 400)).fields, { category: "invalid", extra: "unknown" });
  assert.equal((await body(await submit({ formId: "missing" }), 404)).error, "form_not_found");
  assert.equal((await body(await submit({}, { Origin: "https://evil.example" }), 403)).error, "forbidden");
  turnstile = { success: true, hostname: "other.example", action: "form" };
  assert.equal((await body(await submit({}), 403)).error, "turnstile_failed");
  turnstile = { success: true, hostname: "sites.example", action: "form" };
  mailFails = true;
  assert.equal((await body(await submit({}), 503)).error, "delivery_failed");
  mailFails = false;
  assert.equal((await h.send(PUBLIC_ORIGIN, "GET", "/s/forms-site/_niho/forms/submit", undefined, { auth: false })).status, 405);
  assert.equal(publicMail.length, 1, "refused submissions send nothing");

  // 送信内容は D1 にも R2 にも残らない。
  for (const { name } of h.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
    const rows = h.sqlite.prepare(`SELECT * FROM "${name}"`).all();
    assert.ok(!JSON.stringify(rows).includes(marker), `table ${name} keeps no submission`);
  }
  for (const [key, value] of h.objects) assert.ok(!String(value?.body ?? value).includes(marker), `object ${key} keeps no submission`);
});

testWithD1("the custom domain status recognizes the real public Worker and keeps owner scope (#967)", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Domain status", slug: "domain-status", locale: "ja" }), 201);
  const path = `/api/projects/${site.projectId}/sites/${site.siteId}/editor/public-domain-status`;
  const operation = `/api/edit/v2/sites/${site.siteId}/operations/site.domain.status`;
  const originalFetch = globalThis.fetch, asked = [];
  let connected = false;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith("https://www.example.test/")) return originalFetch(url, init);
    asked.push(`${init.method} ${url}`);
    return connected ? publishedSiteRequest(new Request(url, init), h.env) : new Response("<html>parked</html>", { headers: { "Content-Type": "text/html" } });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  assert.deepEqual(await body(await h.send(MANAGEMENT_ORIGIN, "GET", path), 200), { domain: null, pathPrefix: "", state: "none", forms: null });
  assert.deepEqual(asked, [], "独自ドメインが無ければ外へ問い合わせない");
  const domainPath = path.replace("public-domain-status", "public-domain");
  const { version } = await body(await h.send(MANAGEMENT_ORIGIN, "GET", domainPath), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", domainPath, { expectedVersion: version, domain: "www.example.test", pathPrefix: "/guides", noindex: true }), 200);
  const saved = { domain: "www.example.test", pathPrefix: "/guides" };
  assert.deepEqual(await body(await h.send(MANAGEMENT_ORIGIN, "GET", path), 200), { ...saved, state: "not_connected", forms: null });
  assert.deepEqual(asked.sort(), ["GET", "POST"].map((method) => `${method} https://www.example.test/guides/_niho/forms/submit`));

  // 公開前でも、公開 Worker に届けば接続済み。secret が無い間はフォームを使えない。
  connected = true;
  delete h.env.TURNSTILE_SECRET_KEY;
  assert.deepEqual(await body(await h.send(MANAGEMENT_ORIGIN, "GET", path), 200), { ...saved, state: "connected", forms: "not_configured" });
  h.env.TURNSTILE_SECRET_KEY = "test-secret";
  h.env.EMAIL = { async send() { assert.fail("接続の確認でメールを送らない"); } };
  h.env.FORM_EMAIL = h.env.EMAIL;
  assert.deepEqual(await body(await h.send(MANAGEMENT_ORIGIN, "GET", path), 200), { ...saved, state: "connected", forms: "ready" });

  asked.length = 0;
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "GET", path, undefined, { token: h.otherToken })).status, 403);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", path, {})).status, 405);
  const service = { cli: true, service: true, token: h.serviceToken };
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "GET", operation, undefined, service)).status, 403);
  assert.deepEqual(asked, [], "権限が無ければ外へ問い合わせない");
  h.sqlite.prepare("INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject) VALUES (?, ?, ?, 'site.settings.read', ?)")
    .run(SERVICE_CLIENT, site.projectId, site.siteId, OWNER);
  assert.deepEqual(await body(await h.send(MANAGEMENT_ORIGIN, "GET", operation, undefined, service), 200), { ...saved, state: "connected", forms: "ready" });
});

testWithD1("a company site without a business lists its organization in llms.txt and the Organization JSON-LD", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Company", slug: "company-fixture", locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const seo = await body(await h.send(MANAGEMENT_ORIGIN, "GET", api + "/seo-settings"), 200);
  const address = { postalCode: "000-0000", addressRegion: "架空県", addressLocality: "架空市", streetAddress: "架空町4-5-6", addressCountry: "JP" };
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", api + "/seo-settings", { expectedVersion: seo.version, settings: { ...seo.settings, siteName: "架空株式会社",
    organization: { name: "架空株式会社", url: "https://company.example.test/", logo: null, sameAs: [], legalName: "架空株式会社（正式名）", address, telephone: "+81 0-0000-0000" } } }), 200);
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  const html = await (await h.fetch(`${PUBLIC_ORIGIN}/s/company-fixture/`)).text();
  const graph = JSON.parse(/<script type="application\/ld\+json">([^<]*)<\/script>/u.exec(html)[1])["@graph"];
  const entity = graph.find((node) => node["@type"] === "Organization");
  assert.equal(entity.legalName, "架空株式会社（正式名）");
  assert.deepEqual(entity.address, { "@type": "PostalAddress", ...address });
  assert.equal(entity.telephone, "+81 0-0000-0000");
  const llms = await (await h.fetch(`${PUBLIC_ORIGIN}/s/company-fixture/llms.txt`)).text();
  assert.match(llms, /## 基本情報\n\n- 名称: 架空株式会社（正式名）\n- 所在地: 〒000-0000 架空県架空市架空町4-5-6\n- 電話: \\\+81 0-0000-0000\n- ウェブサイト: https:\/\/company\.example\.test\/\n/u);
});

testWithD1("managed SEO renders alternates and JSON-LD, publishes discovery files, redirects old paths and returns a 404 page", async (t) => {
  const h = await fixture(t);
  const publicFetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Cache-Control", "no-cache");
    return h.fetch(url, { ...init, headers });
  };
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "SEO Fixture", slug: "seo-fixture", locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const seoPath = api + "/seo-settings", cliSeoPath = `/api/edit/v2/sites/${site.siteId}/operations/site.seo.read`;
  const initialSeo = await body(await h.send(MANAGEMENT_ORIGIN, "GET", seoPath), 200);
  const cliRead = await body(await h.send(MANAGEMENT_ORIGIN, "GET", cliSeoPath, undefined, { cli: true }), 200);
  assert.deepEqual(cliRead.settings, initialSeo.settings);
  const redirectsPath = api + "/redirects", cliRedirectPath = `/api/edit/v2/sites/${site.siteId}/operations/site.redirects.read`;
  const initialRedirects = await body(await h.send(MANAGEMENT_ORIGIN, "GET", redirectsPath), 200);
  const cliRedirectRead = await body(await h.send(MANAGEMENT_ORIGIN, "GET", cliRedirectPath, undefined, { cli: true }), 200);
  assert.deepEqual(cliRedirectRead, initialRedirects);
  assert.deepEqual(initialRedirects.redirects, []);
  const invalidRedirects = [
    [{ locale: "ja", fromPath: "https://outside.example/path", toPath: "/new-path" }],
    [{ locale: "ja", fromPath: "/old-path", toPath: "/next-path" }, { locale: "en", fromPath: "/old-path", toPath: "/other-path" }],
    [{ locale: "ja", fromPath: "/cycle-a", toPath: "/cycle-b" }, { locale: "ja", fromPath: "/cycle-b", toPath: "/cycle-a" }]
  ];
  for (const redirects of invalidRedirects) {
    assert.equal((await h.send(MANAGEMENT_ORIGIN, "PUT", redirectsPath, { redirects, expectedVersion: initialRedirects.version })).status, 422);
  }
  const firstRedirects = [
    { locale: "ja", fromPath: "/legacy-page", toPath: "/about" },
    { locale: "ja", fromPath: "/profiles/Former-Name", toPath: "/profiles/Current-Name" }
  ];
  const savedRedirects = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", redirectsPath,
    { redirects: firstRedirects, expectedVersion: initialRedirects.version }), 200);
  assert.deepEqual(savedRedirects.redirects, firstRedirects);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "PUT", redirectsPath,
    { redirects: [], expectedVersion: initialRedirects.version })).status, 409, "redirect edits use version checking");
  const seoSettings = {
    siteName: "SEO Site Name", description: "サイト共通の説明", defaultOgImage: "/images/site-og.png", favicon: "/images/icon.png",
    verificationTags: [{ name: "google-site-verification", content: "verify-code-123" }],
    organization: { name: "SEO Organization", url: "https://organization.example", logo: "https://organization.example/logo.png", sameAs: ["https://social.example/organization"] },
    // 架空の事業所。サイトに1件だけ持ち、構造化データと llms.txt の基本情報に使う。
    localBusiness: { name: "架空のリビング", url: "https://organization.example/", image: null, telephone: "000-0000-0000",
      address: { postalCode: "000-0000", addressRegion: "架空県", addressLocality: "架空市", streetAddress: "架空町1-2-3 2F", addressCountry: "JP" },
      geo: { latitude: 35.3, longitude: 139.5 }, hasMap: "https://maps.example/place", openingHours: [{ days: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"], opens: "07:00", closes: "24:00" }],
      priceRange: "¥700〜", priceSummary: "1時間700円（1日上限3,300円）", access: "架空駅から徒歩2分", maximumAttendeeCapacity: 40 },
    robotsPolicy: "index", ga4MeasurementId: "G-SEO12345"
  };
  const invalidSeo = await h.send(MANAGEMENT_ORIGIN, "POST", seoPath, {
    expectedVersion: cliRead.version, settings: { ...seoSettings, defaultOgImage: "/images/og.png#fragment" }
  });
  assert.equal(invalidSeo.status, 422, "OG images cannot include URL fragments");
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", seoPath, { expectedVersion: cliRead.version,
    settings: { ...seoSettings, favicon: "javascript:alert(1)" } })).status, 422, "favicons must be safe public URLs");
  const savedSeo = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", cliSeoPath.replace("site.seo.read", "site.seo.save"),
    { expectedVersion: cliRead.version, settings: seoSettings }, { cli: true, headers: { "X-Studio-CMS-Version": "2" } }), 200);
  assert.deepEqual(savedSeo.settings, seoSettings);
  const publicSettingsPath = api + "/public-settings";
  const publicSettings = await body(await h.send(MANAGEMENT_ORIGIN, "GET", publicSettingsPath), 200);
  const oldEditorSave = await body(await h.send(MANAGEMENT_ORIGIN, "POST", publicSettingsPath,
    { expectedVersion: publicSettings.version, settings: { frameOrigins: [], resourceOrigins: [] } }), 200);
  assert.deepEqual(oldEditorSave.settings.seo, seoSettings, "public policy edits preserve the versioned SEO document");
  const release = () => publishSite(h.send, site.siteId);
  let home = await body(await h.send(MANAGEMENT_ORIGIN, "GET", api + "/home"), 200);
  home.document.meta = { description: "日本語の説明", structuredData: ["organization"] };
  let saved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", api + "/home/draft", { expectedVersion: home.version, document: home.document }), 200);
  await release("home", "ja", saved.version);

  const englishChange = { action: "create", siteId: site.siteId, locale: "en", title: "English home", path: "/en" };
  const englishCreated = await pageChange((method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, api + suffix, input), englishChange);
  let english = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/${englishCreated.page.pageId}`), 200);
  english.document.meta = { description: "English description" };
  saved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${api}/${englishCreated.page.pageId}/draft`, { expectedVersion: english.version, document: english.document }), 200);
  await release(englishCreated.page.pageId, "en", saved.version);
  home = await body(await h.send(MANAGEMENT_ORIGIN, "GET", api + "/home"), 200);
  await release("home", "ja", home.version);

  const aboutChange = { action: "create", siteId: site.siteId, locale: "ja", title: "About", path: "/about" };
  const aboutCreated = await pageChange((method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, api + suffix, input), aboutChange);
  const about = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/${aboutCreated.page.pageId}`), 200);
  about.document.title = "SEO Fixture";
  about.document.meta = { description: "日本語の説明", structuredData: ["localBusiness", "place"] };
  const longMissingPath = `/not-published/${"x".repeat(1100)}`;
  about.document.body[0].children.push({ type: "element", id: "missing-link", tag: "a", attrs: { href: longMissingPath },
    children: [{ type: "text", text: "未公開ページ" }] });
  const aboutSaved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${api}/${aboutCreated.page.pageId}/draft`,
    { expectedVersion: about.version, document: about.document }), 200);
  assert.equal(aboutSaved.status, "saved");
  const aboutPublished = await release();
  const warningCodes = aboutPublished.warnings.map(({ code }) => code);
  assert.ok(warningCodes.includes("duplicate-title"));
  assert.ok(warningCodes.includes("duplicate-description"));
  assert.ok(warningCodes.includes("broken-internal-link"));
  assert.ok(aboutPublished.warnings.find(({ code }) => code === "broken-internal-link").message.length <= 1000);

  const html = await (await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/`)).text();
  assert.match(html, /hreflang="en" href="https:\/\/sites\.example\/s\/seo-fixture\/en"/u);
  assert.match(html, /hreflang="ja" href="https:\/\/sites\.example\/s\/seo-fixture\/"/u);
  assert.match(html, /hreflang="x-default"/u);
  assert.match(html, /application\/ld\+json/u);
  assert.match(html, /"@type":"Organization"/u);
  assert.match(html, /"name":"SEO Organization"/u);
  assert.match(html, /<meta name="google-site-verification" content="verify-code-123">/u);
  assert.match(html, /<meta property="og:site_name" content="SEO Site Name">/u);
  assert.match(html, /<meta property="og:image" content="https:\/\/sites\.example\/s\/seo-fixture\/images\/site-og\.png">/u);
  assert.match(html, /<meta property="og:locale" content="ja_JP">/u);
  assert.match(html, /<link rel="icon" href="https:\/\/sites\.example\/s\/seo-fixture\/images\/icon\.png"><link rel="apple-touch-icon" href="https:\/\/sites\.example\/s\/seo-fixture\/images\/icon\.png">|<link rel="icon" href="https:\/\/sites\.example\/s\/seo-fixture\/images\/icon\.png">\n<link rel="apple-touch-icon" href="https:\/\/sites\.example\/s\/seo-fixture\/images\/icon\.png">/u);
  assert.match(html, /G-SEO12345/u);
  assert.match(html, /<meta name="description" content="日本語の説明">/u);
  const sitemap = await (await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/sitemap.xml`)).text();
  assert.match(sitemap, /<loc>https:\/\/sites\.example\/s\/seo-fixture\/en<\/loc>/u);
  assert.match(sitemap, /hreflang="en"/u);
  assert.match(await (await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/robots.txt`)).text(), /Sitemap: https:\/\/sites\.example\/s\/seo-fixture\/sitemap\.xml/u);
  const graph = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/u.exec(html)[1])["@graph"];
  const business = graph.find((entry) => entry["@type"] === "LocalBusiness");
  assert.equal(business["@id"], "https://sites.example/s/seo-fixture/#localbusiness", "the site path prefix keeps businesses on one host distinct");
  assert.deepEqual(business.address, { "@type": "PostalAddress", postalCode: "000-0000", addressRegion: "架空県", addressLocality: "架空市", streetAddress: "架空町1-2-3 2F", addressCountry: "JP" });
  assert.deepEqual(business.openingHoursSpecification, [{ "@type": "OpeningHoursSpecification", dayOfWeek: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"], opens: "07:00", closes: "24:00" }]);
  assert.equal(business.telephone, "000-0000-0000"); assert.equal(business.maximumAttendeeCapacity, 40);
  assert.deepEqual(business.parentOrganization, { "@id": graph.find((entry) => entry["@type"] === "Organization")["@id"] });
  assert.deepEqual(graph.find((entry) => entry["@type"] === "WebPage").about, { "@id": business["@id"] }, "the home page is about the site's business");
  const aboutGraph = JSON.parse((await (await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/about`)).text()).match(/<script type="application\/ld\+json">(.*?)<\/script>/u)[1])["@graph"];
  assert.equal(aboutGraph.some((entry) => entry["@type"] === "LocalBusiness"), false, "other pages refer to the business instead of repeating it");
  assert.deepEqual(aboutGraph.find((entry) => entry["@type"] === "WebPage").about, { "@id": business["@id"] });
  const venue = aboutGraph.find((entry) => entry["@type"] === "EventVenue");
  assert.deepEqual([venue.maximumAttendeeCapacity, venue.containedInPlace, venue.address.postalCode], [40, { "@id": business["@id"] }, "000-0000"]);
  const llms = await (await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/llms.txt`)).text();
  assert.match(llms, /English home/u);
  assert.match(llms, /^# SEO Site Name\n\n> サイト共通の説明\n\n## 基本情報\n\n- 名称: 架空のリビング\n- 所在地: 〒000-0000 架空県架空市架空町1-2-3 2F\n- アクセス: 架空駅から徒歩2分\n- 営業時間: 毎日 07:00〜24:00\n- 料金: 1時間700円（1日上限3,300円）\n- 定員: 最大40名\n/u);
  assert.match(llms, /- SNS: https:\/\/social\.example\/organization/u);
  assert.ok(llms.indexOf("## ページ") < llms.indexOf("## Pages (English)"), "Japanese pages come before English pages");
  assert.equal((await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/llms-full.txt`)).status, 404);
  const siteDefaultPage = await (await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/about`)).text();
  assert.match(siteDefaultPage, /"description":"サイト共通の説明"/u);
  const upper = await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/ABOUT`);
  assert.equal(upper.status, 301);
  assert.equal(upper.headers.get("Location"), `${PUBLIC_ORIGIN}/s/seo-fixture/about`);
  const slash = await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/about/`);
  assert.equal(slash.status, 301);
  assert.equal(slash.headers.get("Location"), `${PUBLIC_ORIGIN}/s/seo-fixture/about`);
  for (const [legacyPath, canonicalPath] of [["/index.html", "/"], ["/about.html?from=old", "/about?from=old"], ["/ABOUT.HTML", "/about"], ["/en/index.html", "/en"]]) {
    const legacyHtml = await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture${legacyPath}`);
    assert.equal(legacyHtml.status, 301, `${legacyPath} moves to the URL without .html`);
    assert.equal(legacyHtml.headers.get("Location"), `${PUBLIC_ORIGIN}/s/seo-fixture${canonicalPath}`, legacyPath);
  }
  assert.equal((await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/missing.html`)).status, 404, "an .html URL without a page stays 404");
  const redirectBeforeMove = await body(await h.send(MANAGEMENT_ORIGIN, "GET", redirectsPath), 200);
  assert.deepEqual(redirectBeforeMove.redirects, firstRedirects);
  const move = { action: "update", target: { siteId: site.siteId, pageId: aboutCreated.page.pageId, locale: "ja" }, title: "About", path: "/about-us" };
  const moved = await pageChange((method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, api + suffix, input), move);
  const redirectAfterMove = await body(await h.send(MANAGEMENT_ORIGIN, "GET", redirectsPath), 200);
  assert.notEqual(redirectAfterMove.version, redirectBeforeMove.version, "page path changes invalidate old redirect snapshots");
  assert.deepEqual(redirectAfterMove.redirects, [
    { locale: "ja", fromPath: "/about", toPath: "/about-us" },
    { locale: "ja", fromPath: "/legacy-page", toPath: "/about-us" },
    { locale: "ja", fromPath: "/profiles/Former-Name", toPath: "/profiles/Current-Name" }
  ]);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "PUT", redirectsPath,
    { redirects: savedRedirects.redirects, expectedVersion: savedRedirects.version })).status, 409,
  "an old CLI snapshot cannot erase a redirect generated by moving a page");
  assert.equal(moved.page.path, "/about-us");
  assert.equal((await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/about`)).status, 200, "a URL change is a draft until the site is published");
  assert.equal((await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/about-us`)).status, 404);
  await release();
  const old = await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/about`);
  assert.equal(old.status, 301);
  assert.equal(old.headers.get("Location"), `${PUBLIC_ORIGIN}/s/seo-fixture/about-us`);
  const legacy = await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/legacy-page`);
  assert.equal(legacy.status, 301);
  assert.equal(legacy.headers.get("Location"), `${PUBLIC_ORIGIN}/s/seo-fixture/about-us`);
  const movedHtml = await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/about.html`);
  assert.equal(movedHtml.status, 301);
  assert.equal(movedHtml.headers.get("Location"), `${PUBLIC_ORIGIN}/s/seo-fixture/about-us`, "an .html URL follows the redirect in one hop");
  const conflictPage = await pageChange((method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, api + suffix, input),
    { action: "create", siteId: site.siteId, locale: "ja", title: "Redirect source", path: "/route-conflict" });
  const conflictDraft = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/${conflictPage.page.pageId}`), 200);
  await release(conflictPage.page.pageId, "ja", conflictDraft.version);
  assert.equal((await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/route-conflict`)).status, 200);
  const redirectsAfterPage = await body(await h.send(MANAGEMENT_ORIGIN, "GET", redirectsPath), 200);
  const explicitConflict = [...redirectsAfterPage.redirects, { locale: "ja", fromPath: "/route-conflict", toPath: "/about-us" }]
    .sort((left, right) => left.fromPath.localeCompare(right.fromPath));
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", redirectsPath,
    { redirects: explicitConflict, expectedVersion: redirectsAfterPage.version }), 200);
  await release();
  const redirectedConflict = await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/route-conflict`, { redirect: "manual" });
  assert.equal(redirectedConflict.status, 301, "an explicit redirect takes precedence over a matching CMS or page route");
  assert.equal(redirectedConflict.headers.get("Location"), `${PUBLIC_ORIGIN}/s/seo-fixture/about-us`);
  const redirectSnapshot = await body(await h.send(MANAGEMENT_ORIGIN, "GET", redirectsPath), 200);
  const caseCycleRedirects = redirectSnapshot.redirects.map((redirect) => redirect.fromPath === "/route-conflict"
    ? { ...redirect, toPath: "/ROUTE-CONFLICT" } : redirect);
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", redirectsPath,
    { redirects: caseCycleRedirects, expectedVersion: redirectSnapshot.version }), 200);
  await release();
  const caseCycle = await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/route-conflict`, { redirect: "manual" });
  assert.equal(caseCycle.status, 200, "a case-only redirect back to the same route must not loop");
  const missing = await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/missing`);
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /ページが見つかりません/u);
  const currentSeo = await body(await h.send(MANAGEMENT_ORIGIN, "GET", seoPath), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", seoPath, {
    expectedVersion: currentSeo.version, settings: { ...currentSeo.settings, robotsPolicy: "noindex" }
  }), 200);
  // SEO の設定は下書き。保存しただけでは公開ページは変わらず、サイトの公開で出る。
  const robotsResponse = await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/robots.txt`);
  assert.match(await robotsResponse.text(), /Allow: \/\n/u);
  assert.equal(robotsResponse.headers.get("X-Robots-Tag"), null);
  const sitemapResponse = await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/sitemap.xml`);
  assert.equal(sitemapResponse.headers.get("X-Robots-Tag"), null);
  assert.match(await sitemapResponse.text(), /<loc>https:\/\/sites\.example\/s\/seo-fixture\/about-us<\/loc>/u);
  const aboutResponse = await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/about-us`);
  assert.equal(aboutResponse.headers.get("X-Robots-Tag"), null);
  assert.match(await aboutResponse.text(), /name="robots" content="index, follow"/u);
  assert.equal((await release()).status, "released");
  assert.match(await (await publicFetch(`${PUBLIC_ORIGIN}/s/seo-fixture/about-us`)).text(), /name="robots" content="noindex, nofollow"/u);
});


testWithD1("managed project creation logs a safe D1 failure category without exposing its message", async (t) => {
  const h = await fixture(t), logged = [];
  t.mock.method(console, "error", (...args) => { logged.push(args); });
  logged.length = 0;
  h.faults.managedProjectBatch = new Error("D1_ERROR: CHECK constraint failed: private_actor@example.test");
  const response = await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", {
    title: "Failure fixture", slug: "failure-fixture", locale: "ja"
  });
  await body(response, 503);
  assert.deepEqual(logged.find(([message]) => message === "NIHO Studio managed project D1 batch failed"),
    ["NIHO Studio managed project D1 batch failed", "d1-check-constraint"]);
  assert.equal(JSON.stringify(logged).includes("private_actor@example.test"), false);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_sites").get().count, 0);
});

testWithD1("managed project creation accepts D1 change counts that include trigger rows", async (t) => {
  const h = await fixture(t);
  h.faults.managedSiteTriggerChanges = true;
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", {
    title: "Trigger fixture", slug: "trigger-fixture", locale: "ja"
  }), 201);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_sites").get().count, 1);
});

testWithD1("Project archive hides the directory entry, blocks editing and public hosts, and restores prior access", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", {
    title: "Archive fixture", slug: "archive-fixture", locale: "ja"
  }), 201);
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const catalog = `/api/projects/${site.projectId}/sites/${site.siteId}/editor/catalog`;
  const discovery = `/api/edit/v1/sites/${site.siteId}/capabilities`;
  const pending = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: pending.version })).status, 200);

  h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject)
    VALUES (?, ?, ?, 'pages.read', ?)`).run(SERVICE_CLIENT, site.projectId, site.siteId, OWNER);
  h.sqlite.prepare(`INSERT INTO managed_site_hosts (hostname, path_prefix, site_id, enabled)
    VALUES ('disabled.example.test', '', ?, 0), ('custom.example.test', '', ?, 1)`).run(site.siteId, site.siteId);

  const cli = () => h.send(MANAGEMENT_ORIGIN, "GET", discovery, undefined, { cli: true, service: true, token: h.serviceToken });
  const publicPage = (url) => publishedSiteRequest(new Request(url), h.env);
  const listed = async () => {
    const directory = await body(await h.send(MANAGEMENT_ORIGIN, "GET", "/api/projects"), 200);
    return directory.entries.some(({ project }) => project.id === site.projectId);
  };
  const shared = `${PUBLIC_ORIGIN}/s/archive-fixture/`;
  const custom = "https://custom.example.test/";
  const disabled = "https://disabled.example.test/";
  const initial = await publicPage(shared);
  assert.equal(initial.status, 200);
  assert.equal((await worker.fetch(new Request(shared), h.env)).status, 404, "Studio does not serve the public origin");
  const etag = initial.headers.get("ETag");
  assert.equal((await publicPage(custom)).status, 200);
  assert.equal((await cli()).status, 200);
  assert.equal(await listed(), true);

  h.sqlite.prepare("UPDATE projects SET archived_at = unixepoch() WHERE id = ?").run(site.projectId);

  assert.equal(await listed(), false);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "GET", catalog)).status, 404);
  assert.equal((await cli()).status, 404);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: pending.version })).status, 404);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "GET", site.editorPath)).status, 404);
  assert.equal((await publicPage(shared)).status, 404);
  assert.equal((await publicPage(custom)).status, 404);

  h.sqlite.prepare("UPDATE projects SET archived_at = NULL WHERE id = ?").run(site.projectId);

  assert.equal(await listed(), true);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "GET", catalog)).status, 200);
  assert.equal((await cli()).status, 200);
  const restored = await publicPage(shared);
  assert.equal(restored.status, 200);
  assert.equal(restored.headers.get("ETag"), etag);
  assert.equal((await publicPage(custom)).status, 200);
  assert.equal((await publicPage(disabled)).status, 404);
});

testWithD1("Studio-native site stores page sources in R2 for GUI, CAS, history and public rendering", async (t) => {
  const h = await fixture(t);
  const created = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Fixture site", slug: "fixture-site", locale: "ja" }), 201);
  const { projectId, siteId } = created, api = `/api/projects/${projectId}/sites/${siteId}/editor`;
  const publicRequest = (method, path) => publishedSiteRequest(new Request(`${PUBLIC_ORIGIN}${path}`, { method,
    headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal(created.editorPath, `/projects/${projectId}/sites/${siteId}/editor`);
  assert.equal(h.sqlite.prepare("SELECT public_origin FROM sites WHERE id = ?").get(siteId).public_origin, null);
  assert.equal(h.sqlite.prepare("SELECT slug FROM managed_sites WHERE site_id = ?").get(siteId).slug, "fixture-site");
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Duplicate", slug: "fixture-site", locale: "ja" })).status, 409);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Invalid", slug: "Bad Slug", locale: "ja" })).status, 400);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_sites").get().count, 1);

  // 作成直後は保存済み下書きだけで、公開originには何も出ない。
  assert.equal((await publicRequest("GET", "/s/fixture-site/")).status, 404);
  assert.equal((await publicRequest("GET", "/assets/app.js")).status, 404);
  const catalog = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/catalog`), 200);
  assert.deepEqual(catalog.pageChangeActions, ["create", "update", "visibility", "delete"]);
  assert.equal(catalog.pages[0].pageId, "home");
  const first = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/home`), 200);
  assert.equal(first.document.revision, 1);

  const edited = structuredClone(first.document);
  // GUI のレイヤーで付けた名前は、下書きの保存で残る（#708）。
  edited.body[0].children.push({ type: "element", id: "link", name: "About への導線", tag: "a", attrs: { href: "/about" }, children: [{ type: "text", text: "About" }] });
  const saved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${api}/home/draft`, { expectedVersion: first.version, document: edited }), 200);
  assert.equal(saved.revision, 2);
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/home`), 200)).document.body[0].children.at(-1).name, "About への導線");
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_page_versions WHERE site_id = ? AND page_id = 'home'").get(siteId).count, 1);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "PUT", `${api}/home/draft`, { expectedVersion: first.version, document: edited })).status, 409);

  // サイトの公開で版2を出す。履歴行とpointerがbatchで揃い、公開HTMLはpath prefix・head・CSPを持つ。ページ単位の公開は無い。
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", `${api}/home/publish`, { expectedVersion: saved.version, action: "publish" })).status, 404);
  const operations = `/api/edit/v1/sites/${siteId}/operations/`;
  const pending2 = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: pending2.version }), 200)).status, "released");
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: pending2.version })).status, 409);
  const released2 = { snapshot: await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/home`), 200) };
  assert.notEqual(released2.snapshot.version, saved.version);
  const public2 = await publicRequest("GET", "/s/fixture-site/");
  assert.equal(public2.status, 200);
  const html2 = await public2.text();
  assert.match(html2, /href="\/s\/fixture-site\/about"/u);
  assert.equal(html2.includes("About への導線"), false, "layer names are not published");
  assert.match(html2, /<link rel="canonical" href="https:\/\/sites\.example\/s\/fixture-site\/">/u);
  assert.match(html2, /<title>Fixture site<\/title>/u);
  assert.match(public2.headers.get("Content-Security-Policy"), /script-src 'none'/u);
  const head = await publicRequest("HEAD", "/s/fixture-site/");
  assert.equal(head.status, 200); assert.equal(await head.text(), "");
  const canonicalRedirect = await publicRequest("GET", "/s/fixture-site?utm_source=test");
  assert.equal(canonicalRedirect.status, 301);
  assert.equal(canonicalRedirect.headers.get("Location"), `${PUBLIC_ORIGIN}/s/fixture-site/?utm_source=test`);
  assert.equal((await publicRequest("GET", "/s/fixture-site/?utm_source=test")).status, 200);

  // 公開済み版2から新しい版を作り、編集画面と公開URLに同じ内容を復元する。
  const current = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/home`), 200), thirdDocument = structuredClone(current.document);
  thirdDocument.title = "Third version";
  thirdDocument.meta = { noindex: true };
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${api}/home/draft`, { expectedVersion: current.version, document: thirdDocument }), 200);
  await publishSite(h.send, siteId);
  const released3 = { snapshot: await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/home`), 200) };
  const thirdHtml = await (await publicRequest("GET", "/s/fixture-site/")).text();
  assert.match(thirdHtml, /<title>Third version<\/title>/u);
  assert.match(thirdHtml, /name="robots" content="noindex, nofollow"/u);
  assert.doesNotMatch(thirdHtml, /rel="canonical"/u);
  // 版の復元は、選んだ版を下書きに戻すだけ。公開ページはサイトの公開まで変わらない（#528）。
  const restorePath = `${operations}pages.restore/home?locale=ja`;
  const restored = await body(await h.send(MANAGEMENT_ORIGIN, "POST", restorePath, { expectedVersion: released3.snapshot.version, revision: 2 }), 200);
  assert.equal(restored.status, "restored");
  assert.deepEqual(restored.snapshot.document, { ...released2.snapshot.document, revision: 4 });
  const editorRestored = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/home`), 200);
  assert.deepEqual(editorRestored.document, restored.snapshot.document);
  assert.match(await (await publicRequest("GET", "/s/fixture-site/")).text(), /<title>Third version<\/title>/u, "restoring does not publish");
  assert.equal(h.sqlite.prepare("SELECT published_revision FROM managed_pages WHERE site_id = ? AND page_id = 'home'").get(siteId).published_revision, 3);
  assert.deepEqual((await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200)).changes
    .map(({ kind, reason }) => [kind, reason]), [["page", "draft"]]);
  await publishSite(h.send, siteId);
  assert.match(await (await publicRequest("GET", "/s/fixture-site/")).text(), /<title>Fixture site<\/title>/u);
  assert.equal(h.sqlite.prepare("SELECT published_revision FROM managed_pages WHERE site_id = ? AND page_id = 'home'").get(siteId).published_revision, 4);
  const history = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/home/history`), 200);
  assert.deepEqual(history.entries.map(({ revision, kind }) => [revision, kind]), [[4, "rollback"], [3, "publish"], [2, "publish"]]);
  assert.equal(history.entries[0].id, "rev-4");
  assert.deepEqual((await body(await h.send(MANAGEMENT_ORIGIN, "POST", `${api}/home/history-read`, { id: "rev-2" }), 200)).document, released2.snapshot.document);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", `${api}/home/history-read`, { id: "rev-999" })).status, 404);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/home/history?cursor=invalid`)).status, 400);
  const published4 = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/home`), 200);
  assert.equal(published4.document.revision, 4);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_editor_plans").get().count, 0);
  h.sqlite.exec(await readFile(new URL("../studio/post-deploy/0025_drop_managed_editor_plans.sql", import.meta.url), "utf8"));
  assert.equal(h.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name = 'managed_editor_plans'").get(), undefined);
  const directRestore = await body(await h.send(MANAGEMENT_ORIGIN, "POST", restorePath, { expectedVersion: published4.version, revision: 2 }), 200);
  assert.deepEqual(directRestore.snapshot.document, { ...released2.snapshot.document, revision: 5 });
  assert.equal(h.sqlite.prepare("SELECT published_revision FROM managed_pages WHERE site_id = ? AND page_id = 'home'").get(siteId).published_revision, 4);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", restorePath, { expectedVersion: directRestore.snapshot.version, revision: 999 })).status, 404);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", restorePath, { expectedVersion: published4.version, revision: 2 })).status, 409);

  // 同じpage-change operationで別ページを作る。公開前はpublic GETに出ない。
  const createChange = { action: "create", siteId, locale: "ja", title: "About", path: "/about" };
  const applied = await pageChange((method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, api + suffix, input), createChange);
  assert.equal(applied.page.path, "/about");
  assert.equal((await publicRequest("GET", "/s/fixture-site/about")).status, 404);

  const aboutTarget = { siteId, pageId: applied.page.pageId, locale: "ja" };
  const about = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/${aboutTarget.pageId}`), 200);
  const move = { action: "update", target: aboutTarget, title: "About", path: "/about-us" };
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", `${api}/page-changes`, { change: move, expectedVersion: about.version }), 200);
  const visibility = { action: "visibility", target: aboutTarget, visibility: "private" };
  const update = (expectedVersion, token) => h.send(MANAGEMENT_ORIGIN, "POST", `${api}/page-changes`, { change: visibility, expectedVersion }, { token });
  assert.deepEqual(await body(await update(about.version), 409), { error: "version_conflict" });
  const moved = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/${aboutTarget.pageId}`), 200);
  assert.equal((await update(moved.version, h.otherToken)).status, 403);
  assert.equal((await body(await update(moved.version), 200)).page.visibility, "private");
  assert.deepEqual(await body(await update(moved.version), 409), { error: "version_conflict" });

  // 現在の membership がない利用者は同じサイトを操作できない。
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/catalog`, undefined, { token: h.otherToken })).status, 403);
});

testWithD1("Managed page sources over 600 KiB save, publish, replay operations, and restore from R2", async (t) => {
  const h = await fixture(t), slug = "large-page";
  const { projectId, siteId } = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Large page", slug, locale: "ja" }), 201);
  const editor = `/api/projects/${projectId}/sites/${siteId}/editor/home`;
  const gui = (method, suffix = "", input) => h.send(MANAGEMENT_ORIGIN, method, editor + suffix, input);
  const cli = (method, operation, input) => h.send(MANAGEMENT_ORIGIN, method, `/api/edit/v1/sites/${siteId}/operations/pages.${operation}/home?locale=ja`, input, { cli: true });
  const release = () => publishSite(h.send, siteId);
  const restore = async (expectedVersion, revision) => body(await cli("POST", "restore", { expectedVersion, revision }), 200);

  const original = await body(await gui("GET"), 200);
  const large = structuredClone(original.document), text = "海".repeat(40_000);
  large.body[0].children.push(...Array.from({ length: 8 }, () => ({ type: "text", text })));
  assert.ok(Buffer.byteLength(JSON.stringify(large)) > 600 * 1024);
  const oversized = structuredClone(original.document);
  oversized.body[0].children.push(...Array.from({ length: 9 }, () => ({ type: "text", text: "海".repeat(85_000) })));
  assert.ok(Buffer.byteLength(JSON.stringify(oversized)) > 2 * 1024 * 1024);
  assert.equal((await gui("PUT", "/draft", { expectedVersion: original.version, document: oversized })).status, 400);
  assert.equal((await cli("PUT", "save", { expectedVersion: original.version, document: oversized })).status, 400);

  const saved = await body(await gui("PUT", "/draft", { expectedVersion: original.version, document: large }), 200);
  const document = { ...large, revision: saved.revision };
  assert.deepEqual((await body(await gui("GET"), 200)).document, document);
  assert.deepEqual((await body(await cli("GET", "read"), 200)).document, document);
  assert.deepEqual((await body(await cli("POST", "history-read", { id: `rev-${saved.revision}` }), 200)).document, document);
  const version = h.sqlite.prepare(`SELECT document_json, document_key, document_digest, link_index_json
    FROM managed_page_versions WHERE site_id = ? AND page_id = 'home' AND revision = ?`);
  const row = version.get(siteId, saved.revision), source = h.objects.get(row.document_key);
  assert.equal(row.document_json, "{}");
  assert.equal(row.document_key, `sites/${siteId}/pages/home/ja/${saved.revision}/${saved.version}.json`);
  assert.equal(row.document_digest, createHash("sha256").update(source).digest("hex"));
  assert.equal(row.link_index_json, "[]");
  assert.deepEqual(JSON.parse(source), document);

  await release();
  const published = { snapshot: await body(await gui("GET"), 200) };
  const publicPage = () => publishedSiteRequest(new Request(`${PUBLIC_ORIGIN}/s/${slug}/`, { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.match(await (await publicPage()).text(), /海{40}/u);
  const operation = { baseVersion: published.snapshot.version, operationId: crypto.randomUUID(),
    operations: [{ type: "text", parentId: "heading", childPath: [0], value: "Edited by CLI" }] };
  const applied = await body(await cli("POST", "apply", operation), 200);
  const receipt = JSON.parse(h.sqlite.prepare("SELECT result_json FROM managed_page_operations WHERE site_id = ? AND operation_id = ?").get(siteId, operation.operationId).result_json);
  assert.equal(receipt.documentKey, version.get(siteId, applied.revision).document_key);
  assert.equal(receipt.document, undefined);

  const small = await body(await cli("PUT", "save", { expectedVersion: applied.version, document: { ...original.document, revision: applied.revision } }), 200);
  assert.equal(version.get(siteId, applied.revision), undefined);
  assert.deepEqual(await body(await cli("POST", "apply", operation), 200), applied);
  const rolledBack = await restore(small.version, saved.revision);
  await release();
  const restoredDocument = { ...document, revision: small.document.revision + 1 };
  assert.deepEqual(rolledBack.snapshot.document, restoredDocument);
  const restored = version.get(siteId, restoredDocument.revision);
  assert.equal(restored.document_json, "{}");
  assert.notEqual(restored.document_key, row.document_key);
  assert.deepEqual(JSON.parse(h.objects.get(restored.document_key)), restoredDocument);
  assert.match(await (await publicPage()).text(), /海{40}/u);
});

testWithD1("Legacy page sources preserve exact D1 bytes and links across a retried R2 transition", async (t) => {
  const h = await fixture(t), slug = "legacy-page";
  const { projectId, siteId } = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Legacy fixture", slug, locale: "ja" }), 201);
  const api = `/api/projects/${projectId}/sites/${siteId}/editor`;
  const gui = (method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, api + suffix, input);
  const legacy = { schemaVersion: 1, siteId, pageId: "legacy", locale: "ja", revision: 1, title: "旧ページ", tokens: {},
    body: [{ type: "element", id: "legacy-link", tag: "a", attrs: { href: "/#about" }, children: [{ type: "text", text: "ホーム" }] }] };
  const raw = JSON.stringify(legacy, null, 2) + "\n";
  h.sqlite.prepare(`INSERT INTO managed_pages (site_id, page_id, locale, title, path, current_version, current_revision, published_revision)
    VALUES (?, 'legacy', 'ja', '旧ページ', '/old', 'legacy-1', 1, 1)`).run(siteId);
  h.sqlite.prepare(`INSERT INTO managed_page_versions (site_id, page_id, locale, revision, document_json, kind, created_by_subject)
    VALUES (?, 'legacy', 'ja', 1, ?, 'initial', ?)`).run(siteId, raw, OWNER);
  const version = () => h.sqlite.prepare(`SELECT document_json, document_key, document_digest, link_index_json
    FROM managed_page_versions WHERE site_id = ? AND page_id = 'legacy'`).get(siteId);

  h.faults.put = "after";
  assert.deepEqual((await body(await gui("GET", "/legacy"), 200)).document, legacy);
  assert.equal(version().document_json, raw);
  assert.equal(version().document_key, null);
  const key = `sites/${siteId}/pages/legacy/ja/1/legacy.json`;
  h.objects.set(key, JSON.stringify(legacy));
  assert.deepEqual((await body(await gui("GET", "/legacy"), 200)).document, legacy);
  assert.equal(version().document_json, raw);
  assert.equal(version().document_key, null);
  h.objects.set(key, raw);
  h.faults.externalization = true;
  assert.deepEqual((await body(await gui("GET", "/legacy"), 200)).document, legacy);
  assert.equal(version().document_json, raw);
  assert.equal(version().document_key, null);

  const responses = await Promise.all([gui("GET", "/legacy"), gui("GET", "/legacy")]);
  for (const response of responses) assert.deepEqual((await body(response, 200)).document, legacy);
  const moved = version();
  assert.equal(moved.document_json, "{}");
  assert.equal(h.objects.get(moved.document_key), raw);
  assert.equal(moved.document_digest, createHash("sha256").update(raw).digest("hex"));
  assert.deepEqual(JSON.parse(moved.link_index_json), [["legacy-link", "/"]]);
  assert.throws(() => h.sqlite.prepare(`UPDATE managed_page_versions SET document_json = '[]'
    WHERE site_id = ? AND page_id = 'legacy'`).run(siteId), /immutable/u);
  assert.equal((await publishedSiteRequest(new Request(`${PUBLIC_ORIGIN}/s/${slug}/old`, { headers: { "Cache-Control": "no-cache" } }), h.env)).status, 404,
    "a legacy D1 publication without a generated manifest artifact is not served dynamically");
});

testWithD1("Publishing reads public settings a later Studio saved, and stops with a reason when they cannot be read", async (t) => {
  const h = await fixture(t), slug = "policy-reader";
  const { projectId, siteId } = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Policy reader", slug, locale: "ja" }), 201);
  const editor = `/api/projects/${projectId}/sites/${siteId}/editor/home`;
  const publish = () => publishSite(h.send, siteId);
  const storePolicy = (policy) => h.sqlite.prepare("UPDATE managed_sites SET public_policy_json = ?, public_policy_version = ? WHERE site_id = ?")
    .run(JSON.stringify(policy), `p.${crypto.randomUUID()}`, siteId);
  assert.ok(editor);
  // 後の版の Studio が、この版の知らない項目を足して保存した設定。知っている項目（GA4）はそのまま公開に効く。
  storePolicy({ frameOrigins: [], resourceOrigins: [], ga4MeasurementId: "G-LATER123", laterPolicyField: { any: 1 } });
  assert.equal((await publish()).status, "released");
  const html = await (await publishedSiteRequest(new Request(`${PUBLIC_ORIGIN}/s/${slug}/`, { headers: { "Cache-Control": "no-cache" } }), h.env)).text();
  assert.match(html, /G-LATER123/u, "GA4 stays on the page");
  const settings = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `/api/projects/${projectId}/sites/${siteId}/editor/seo-settings`), 200);
  assert.equal(settings.settings.ga4MeasurementId, "G-LATER123", "the settings screen still opens");
  // 知っている項目が壊れた設定では、GA4・SEO・CSP を落として公開せず、理由を返して止める。
  storePolicy({ frameOrigins: "not a list", resourceOrigins: [], ga4MeasurementId: "G-LATER123" });
  const pointer = () => h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(siteId).manifest_key;
  // サイトの公開は保存済みの設定を出すので、読めない設定では止まる。
  const live = pointer();
  const refused = await publish();
  assert.equal(refused.status, "failed");
  assert.match(refused.message, /サイトの公開設定.*読めませんでした/u);
  assert.equal(pointer(), live, "the published site stays as it was");
});

testWithD1("Missing or modified R2 page sources keep the immutable static publication available", async (t) => {
  const h = await fixture(t), slug = "damaged-source";
  const { projectId, siteId } = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Verified page", slug, locale: "ja" }), 201);
  const editor = `/api/projects/${projectId}/sites/${siteId}/editor/home`;
  const gui = (method, suffix = "", input) => h.send(MANAGEMENT_ORIGIN, method, editor + suffix, input);
  assert.equal((await publishSite(h.send, siteId)).status, "released");
  const { document_key: key } = h.sqlite.prepare("SELECT document_key FROM managed_page_versions WHERE site_id = ? AND page_id = 'home'").get(siteId);
  const pointer = () => h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(siteId).manifest_key;
  const liveManifest = pointer(), url = `${PUBLIC_ORIGIN}/s/${slug}/`;
  // 描画のコードが変わった後の公開は、公開中のページの文書を読み直す。読めない文書では公開せず、公開中の版を保つ。
  t.after(() => { delete globalThis.__NIHO_TEST_RENDERER_VERSION__; });
  globalThis.__NIHO_TEST_RENDERER_VERSION__ = "damaged-source";
  const operations = `/api/edit/v1/sites/${siteId}/operations/`;
  const submit = async () => {
    const { version } = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
    return body(await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: version }), 200);
  };

  h.objects.set(key, h.objects.get(key) + "\n");
  assert.equal((await gui("GET")).status, 503);
  const legacy = await h.fetch(url, { headers: { "Cache-Control": "no-cache" } });
  assert.equal(legacy.status, 200);
  assert.match(await legacy.text(), /<title>Verified page<\/title>/u);
  assert.equal((await submit()).status, "failed");
  assert.equal(pointer(), liveManifest);

  h.objects.delete(key);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "GET", `/api/edit/v1/sites/${siteId}/operations/pages.read/home?locale=ja`, undefined, { cli: true })).status, 503);
  assert.equal((await h.fetch(url, { headers: { "Cache-Control": "no-cache" } })).status, 200);
  assert.equal((await submit()).status, "failed");
  assert.equal(pointer(), liveManifest);
  const artifact = await publishedSiteRequest(new Request(url, { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal(artifact.status, 200);
  assert.match(await artifact.text(), /<title>Verified page<\/title>/u);
});

testWithD1("Studio Editing API publishes the site in one call and restores a revision only to the draft", async (t) => {
  const h = await fixture(t, { cms: true });
  const created = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Direct publish", slug: "direct-publish", locale: "ja" }), 201);
  const { siteId } = created, base = `/api/edit/v1/sites/${siteId}`;
  const discovered = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${base}/capabilities`), 200);
  for (const id of ["site.publish", "pages.restore", "pages.history", "pages.change"]) assert.ok(discovered.operations.some((operation) => operation.id === id), id);
  assert.ok(discovered.operations.every(({ id }) => !["pages.publish", "pages.release-plan", "pages.release", "cms.publish-plan", "cms.publish"].includes(id)));
  const sitePublish = discovered.operations.find(({ id }) => id === "site.publish");
  assert.deepEqual(sitePublish.inputSchema.oneOf[0].required, ["siteId", "expectedVersion"], "the site publication has no scope");
  const first = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${base}/operations/pages.read/home?locale=ja`), 200);
  const edited = { ...structuredClone(first.document), title: "One-step publish" };
  const saved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${base}/operations/pages.save/home?locale=ja`, { expectedVersion: first.version, document: edited }), 200);
  const publish = (input) => h.send(MANAGEMENT_ORIGIN, "POST", `${base}/operations/site.publish`, input);
  const changes = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${base}/operations/site.publication-changes`), 200);
  for (const scope of ["changed", "site", "all", "pages"]) assert.equal((await publish({ expectedVersion: changes.version, scope })).status, 400, scope);
  assert.equal((await publish({})).status, 400);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_page_publications WHERE site_id = ?").get(siteId).count, 0);
  const published = await body(await publish({ expectedVersion: changes.version }), 200);
  assert.equal(published.status, "released");
  assert.ok(published.urls.includes("https://sites.example/s/direct-publish/"));
  assert.ok(Array.isArray(published.warnings));
  assert.deepEqual(await body(await publish({ expectedVersion: changes.version }), 409), { error: "version_conflict" });
  const afterPublish = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${base}/operations/pages.read/home?locale=ja`), 200);
  assert.equal(afterPublish.document.title, "One-step publish");
  assert.equal(h.sqlite.prepare("SELECT published_revision FROM managed_pages WHERE site_id = ? AND page_id = 'home'").get(siteId).published_revision, saved.document.revision);
  const publishedState = h.sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(siteId);
  assert.notEqual(publishedState.version, "initial");
  assert.ok(publishedState.manifest_key && h.objects.has(publishedState.manifest_key));
  const publicPage = await h.send(PUBLIC_ORIGIN, "GET", "/s/direct-publish/", undefined, { auth: false });
  assert.equal(publicPage.status, 200);
  assert.match(await publicPage.text(), /<title>One-step publish<\/title>/u);
  const history = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${base}/operations/pages.history/home?locale=ja`), 200);
  assert.deepEqual(history.entries.map(({ kind }) => kind), ["publish"]);
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "POST", `${base}/operations/pages.history-read/home?locale=ja`, { id: `rev-${saved.document.revision}` }), 200)).document.title, "One-step publish");
  // 版の復元は下書きに戻すだけ。公開版は切り替えない。
  const restorePath = `${base}/operations/pages.restore/home?locale=ja`;
  const restore = (input) => h.send(MANAGEMENT_ORIGIN, "POST", restorePath, input);
  const unwanted = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${base}/operations/pages.save/home?locale=ja`,
    { expectedVersion: afterPublish.version, document: { ...afterPublish.document, title: "Unwanted draft" } }), 200);
  assert.deepEqual(await body(await restore({ expectedVersion: afterPublish.version, revision: saved.document.revision }), 409), { error: "version_conflict" });
  assert.equal((await restore({ expectedVersion: unwanted.version, action: "restore", revision: saved.document.revision })).status, 400);
  assert.equal((await restore({ expectedVersion: unwanted.version, revision: -1 })).status, 400);
  assert.equal((await restore({ expectedVersion: unwanted.version, revision: first.document.revision })).status, 404, "an unpublished, superseded draft is not kept");
  const restored = await body(await restore({ expectedVersion: unwanted.version, revision: saved.document.revision }), 200);
  assert.equal(restored.status, "restored");
  assert.equal(restored.snapshot.document.title, "One-step publish");
  assert.equal(restored.snapshot.document.revision, unwanted.document.revision + 1);
  assert.deepEqual(h.sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(siteId), publishedState,
    "restoring a revision does not publish");
  assert.match(await (await h.send(PUBLIC_ORIGIN, "GET", "/s/direct-publish/", undefined, { auth: false, headers: { "Cache-Control": "no-cache" } })).text(),
    /<title>One-step publish<\/title>/u);
  const pending = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${base}/operations/site.publication-changes`), 200);
  assert.deepEqual(pending.changes.map(({ kind, reason }) => [kind, reason]), [["page", "draft"]]);
  assert.equal((await body(await publish({ expectedVersion: pending.version }), 200)).status, "released");
  const restoredState = h.sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(siteId);
  assert.notEqual(restoredState.version, publishedState.version);
  const restoredSitemap = await publishedSiteRequest(new Request("https://sites.example/s/direct-publish/sitemap.xml"), h.env);
  assert.equal(restoredSitemap.status, 200, "publishing a restored draft keeps the manifest revision aligned with the publication row");
  assert.match(await restoredSitemap.text(), /https:\/\/sites\.example\/s\/direct-publish\//u);
  const artifact = h.sqlite.prepare("SELECT artifact_key FROM managed_page_publications WHERE site_id = ? AND page_id = 'home' AND locale = 'ja' ORDER BY rowid DESC LIMIT 1").get(siteId);
  const publishedHtml = String(h.objects.get(artifact.artifact_key));
  assert.match(publishedHtml, /<title>One-step publish<\/title>/u);
  assert.match(publishedHtml, /<link rel="canonical" href="https:\/\/sites\.example\/s\/direct-publish\/">/u);
  assert.match(publishedHtml, /property="og:url" content="https:\/\/sites\.example\/s\/direct-publish\/"/u);
  assert.doesNotMatch(publishedHtml, /studio\.invalid/u);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", `${base}/operations/pages.publish/home?locale=ja`, { expectedVersion: pending.version, action: "publish" })).status, 404);
});

testWithD1("site publication publishes every saved draft and shared setting and switches the manifest once", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Shared release", slug: "shared-release", locale: "ja" }), 201);
  const imageOrigin = "https://kamakura-media.niho.life";
  await setFixturePublicPolicy(h, site, { frameOrigins: [], resourceOrigins: [imageOrigin] });
  const editor = "/api/projects/" + site.projectId + "/sites/" + site.siteId + "/editor";
  const operations = "/api/edit/v1/sites/" + site.siteId + "/operations/";
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  const create = (index) => pageChange((method, path, input) => h.send(MANAGEMENT_ORIGIN, method, editor + path, input),
    { action: "create", siteId: site.siteId, locale: "ja", title: "Page " + index, path: "/page-" + index });
  const pages = ["home"];
  for (let index = 1; index < 3; index++) pages.push((await create(index)).page.pageId);
  const pointer = () => h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const readManifest = () => JSON.parse(h.objects.get(pointer()));
  h.sqlite.exec("CREATE TEMP TABLE publish_switches (key TEXT); CREATE TEMP TRIGGER count_publish_switches AFTER UPDATE OF manifest_key ON main.managed_site_publication_state BEGIN INSERT INTO publish_switches VALUES (NEW.manifest_key); END");
  const switches = () => h.sqlite.prepare("SELECT count(*) AS count FROM publish_switches").get().count;
  const changes = () => admin("GET", "site.publication-changes").then((response) => body(response, 200));
  const publish = async () => body(await admin("POST", "site.publish", { expectedVersion: (await changes()).version }), 200);
  const homeDraft = await body(await admin("GET", "pages.read/home?locale=ja"), 200);
  const homeWithImages = structuredClone(homeDraft.document);
  homeWithImages.body.push(
    { type: "element", id: "hero-image", tag: "img", attrs: { src: `${imageOrigin}/uploads/hero.webp`, alt: "Fixture hero" }, children: [] },
    { type: "element", id: "below-fold-image", tag: "img", attrs: { src: `${imageOrigin}/uploads/below-fold.webp`, alt: "Fixture detail" }, children: [] }
  );
  await body(await admin("PUT", "pages.save/home?locale=ja", { expectedVersion: homeDraft.version, document: homeWithImages }), 200);
  const seoEndpoint = editor + "/seo-settings";
  const initialSeo = await body(await h.send(MANAGEMENT_ORIGIN, "GET", seoEndpoint), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", seoEndpoint, { expectedVersion: initialSeo.version,
    settings: { ...initialSeo.settings, robotsPolicy: "noindex" } }), 200);
  const first = await publish();
  assert.equal(first.urls.length, 3);
  assert.equal(switches(), 1);

  for (const [index, pageId] of pages.entries()) {
    const path = pageId + "?locale=ja";
    const saved = await body(await admin("GET", "pages.read/" + path), 200);
    const document = { ...saved.document, title: "New draft " + index };
    await body(await admin("PUT", "pages.save/" + path, { expectedVersion: saved.version, document }), 200);
  }
  const initialRoutes = readManifest().routes;
  const productionDomain = "production.example.test";
  await setFixturePublicDomain(h, site, productionDomain, false);
  const seo = await body(await h.send(MANAGEMENT_ORIGIN, "GET", seoEndpoint), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", seoEndpoint, { expectedVersion: seo.version,
    settings: { ...seo.settings, robotsPolicy: "index", description: "Shared published description" } }), 200);
  const pendingBefore = await changes();
  assert.equal(pendingBefore.changes.filter(({ kind }) => kind === "page").length, 3);
  assert.deepEqual(pendingBefore.changes.filter(({ kind }) => kind === "shared").map(({ id }) => id).sort(), ["public-domain", "public-policy"]);
  // 保存しただけでは、公開ページは変わらない。
  assert.equal(readManifest().robotsPolicy, "noindex");
  assert.equal(readManifest().publicBaseUrl, `${PUBLIC_ORIGIN}/s/shared-release`);
  const shared = await publish();
  assert.equal(shared.status, "released");
  assert.equal(shared.urls.length, 3);
  assert.equal(switches(), 2);
  assert.deepEqual((await changes()).changes, [], "the site publication publishes every pending change");
  const sharedManifest = readManifest();
  assert.equal(sharedManifest.robotsPolicy, "index");
  assert.equal(sharedManifest.publicBaseUrl, `https://${productionDomain}`, "the HTML follows the domain saved before the publication");
  assert.notDeepEqual(sharedManifest.routes.map(({ lastModified }) => lastModified), initialRoutes.map(({ lastModified }) => lastModified));
  for (const route of sharedManifest.routes) {
    assert.match(h.objects.get(route.artifactKey), /Shared published description/u);
    assert.match(h.objects.get(route.artifactKey), /New draft/u);
  }
  const homeRoute = sharedManifest.routes.find(({ path }) => path === "/");
  assert.ok(homeRoute);
  const publishedHome = new JSDOM(String(h.objects.get(homeRoute.artifactKey))).window.document;
  assert.equal(publishedHome.documentElement.lang, "ja");
  assert.match(publishedHome.head.innerHTML, /<style>html\{font-family:system-ui,-apple-system,BlinkMacSystemFont/u);
  assert.equal(publishedHome.querySelector('meta[name="description"]')?.content, "Shared published description");
  assert.equal(publishedHome.querySelector('meta[property="og:title"]')?.content, "New draft 0");
  assert.equal(publishedHome.querySelector('link[rel="canonical"]')?.href, `https://${productionDomain}/`);
  const productionSitemap = await h.fetch(`https://${productionDomain}/sitemap.xml`);
  assert.match(await productionSitemap.text(), /<loc>https:\/\/production\.example\.test\/page-2<\/loc>/u);
  const previewHome = await publishedSiteRequest(new Request("https://preview.sites.example/s/shared-release/"), h.env);
  assert.equal(previewHome.status, 200);
  assert.equal(previewHome.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(publishedHome.querySelectorAll('link[rel="alternate"][hreflang]').length, 0);
  assert.ok(publishedHome.querySelector('script[type="application/ld+json"]'));
  const hero = publishedHome.querySelector('[data-nw-node="hero-image"]');
  assert.equal(hero?.getAttribute("src"), `${imageOrigin}/cdn-cgi/image/width=auto,format=auto/uploads/hero.webp`);
  assert.match(hero?.getAttribute("srcset") ?? "", /width=320,format=auto\/uploads\/hero\.webp 320w/u);
  assert.equal(hero?.getAttribute("sizes"), "100vw");
  assert.equal(hero?.getAttribute("fetchpriority"), "high");
  assert.equal(hero?.hasAttribute("loading"), false);
  const belowFold = publishedHome.querySelector('[data-nw-node="below-fold-image"]');
  assert.equal(belowFold?.getAttribute("loading"), "lazy");
  assert.equal(belowFold?.getAttribute("decoding"), "async");
  assert.match(homeRoute.contentSecurityPolicy, /font-src 'none'/u);

  // 変更が無いサイトの公開は、全 route を確かめて何も描かず、変わった URL も無い。
  const renderedPaths = [];
  managedRouteRenders.observe = ({ path }) => renderedPaths.push(path);
  t.after(() => { managedRouteRenders.observe = undefined; });
  const unchanged = await publish();
  managedRouteRenders.observe = undefined;
  assert.equal(unchanged.status, "released");
  assert.deepEqual(unchanged.urls, []);
  assert.deepEqual(renderedPaths, []);
  assert.equal(switches(), 3);
  assert.deepEqual(readManifest().routes.map(({ path, artifactKey }) => [path, artifactKey]), sharedManifest.routes.map(({ path, artifactKey }) => [path, artifactKey]));

  const page2 = await body(await admin("GET", "pages.read/" + pages[2] + "?locale=ja"), 200);
  await body(await admin("PUT", "pages.save/" + pages[2] + "?locale=ja", { expectedVersion: page2.version, document: { ...page2.document, title: "Broken draft" } }), 200);
  const source = h.sqlite.prepare("SELECT version.document_key FROM managed_pages AS page JOIN managed_page_versions AS version ON version.site_id = page.site_id AND version.page_id = page.page_id AND version.locale = page.locale AND version.revision = page.current_revision WHERE page.site_id = ? AND page.page_id = ?").get(site.siteId, pages[2]);
  h.objects.delete(source.document_key);
  const beforeFailure = pointer();
  const failed = await publish();
  assert.equal(failed.status, "failed");
  assert.match(failed.failedUrl, /\/page-2$/u);
  assert.equal(switches(), 3);
  assert.equal(pointer(), beforeFailure);
});

testWithD1("selection publication releases only selected page drafts and its required redirect, while preview leaves pointers unchanged", async (t) => {
  const h = await fixture(t);
  h.env.LIVE_PREVIEW_ORIGIN = "https://draft.example.test";
  h.env.LIVE_PREVIEW_SECRET = "selection-preview-secret-0123456789abcdef";
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Selection", slug: "selection", locale: "ja" }), 201);
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  const change = (input) => pageChange((method, path, value) => h.send(MANAGEMENT_ORIGIN, method, editor + path, value), input);
  const first = (await change({ action: "create", siteId: site.siteId, locale: "ja", title: "First", path: "/first" })).page;
  const second = (await change({ action: "create", siteId: site.siteId, locale: "en", title: "Second", path: "/en" })).page;
  const hidden = (await change({ action: "create", siteId: site.siteId, locale: "ja", title: "Hidden", path: "/hidden" })).page;
  await setFixturePublicPolicy(h, site, { frameOrigins: [], resourceOrigins: ["https://media.example.test"],
    seo: { ...emptyManagedPublicPolicy().seo, favicon: "/images/icon.png", defaultOgImage: "/images/share.png" } });
  await setFixturePublicDomain(h, site, "site.example", false);
  const initialStyles = await body(await admin("GET", "site.styles.read"), 200);
  await body(await admin("PUT", "site.styles.edit", { expectedVersion: initialStyles.draft.version, edits: [{ type: "fonts", value: [
    { family: "Preview Sans", sources: [{ url: "https://media.example.test/fonts/preview.woff2", format: "woff2" }], display: "swap" }
  ] }] }), 200);
  await publishSite(h.send, site.siteId);
  const subsetDigest = "c".repeat(64);
  const subsetCss = `@font-face{font-family:"Preview Sans";font-display:swap;unicode-range:U+9078;src:url("fonts/${subsetDigest}.woff2") format("woff2");}`;
  h.sqlite.prepare("INSERT INTO managed_font_subsets (site_id, family, source_sha256, digest, chars, css) VALUES (?, ?, ?, ?, ?, ?)")
    .run(site.siteId, "Preview Sans", "e".repeat(64), subsetDigest, "選", subsetCss);
  h.objects.set(`managed-sites/${site.siteId}/artifacts/${subsetDigest}.woff2`, new Uint8Array([0x77, 0x4f, 0x46, 0x32]));
  const pointer = () => h.sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId);
  const manifest = () => JSON.parse(h.objects.get(pointer().manifest_key));
  const original = new Map(manifest().routes.map((route) => [route.pageId, route]));
  for (const [page, title] of [[first, "Selected draft"], [second, "Unselected secret draft"]]) {
    const draft = await body(await admin("GET", `pages.read/${page.pageId}?locale=${page.locale}`), 200);
    const bodyNodes = page.pageId === first.pageId ? [
      { type: "element", id: "prod-link", tag: "a", attrs: { href: "https://site.example/en" }, children: [{ type: "text", text: "production" }] },
      { type: "element", id: "shared-link", tag: "a", attrs: { href: `${PUBLIC_ORIGIN}/s/selection/en` }, children: [{ type: "text", text: "shared" }] },
      { type: "element", id: "external-link", tag: "a", attrs: { href: "https://outside.example/path" }, children: [{ type: "text", text: "external" }] },
      { type: "element", id: "mail-link", tag: "a", attrs: { href: "mailto:hello@example.test" }, children: [{ type: "text", text: "mail" }] },
      { type: "element", id: "tel-link", tag: "a", attrs: { href: "tel:+81123456789" }, children: [{ type: "text", text: "tel" }] },
      { type: "element", id: "hash-link", tag: "a", attrs: { href: "#section" }, children: [{ type: "text", text: "hash" }] },
      { type: "element", id: "preview-image", tag: "img", attrs: { src: "/images/photo.webp", srcSet: "/images/photo@2x.webp", alt: "preview" },
        style: { base: { fontFamily: "Preview Sans" } }, children: [] }
    ] : draft.document.body;
    await body(await admin("PUT", `pages.save/${page.pageId}?locale=${page.locale}`, {
      expectedVersion: draft.version, document: { ...draft.document, title, body: bodyNodes }
    }), 200);
  }
  await change({ action: "update", target: { siteId: site.siteId, pageId: first.pageId, locale: "ja" }, title: "First renamed", path: "/first-new" });
  await change({ action: "update", target: { siteId: site.siteId, pageId: second.pageId, locale: "en" }, title: "Second secret rename", path: "/english-secret" });
  await change({ action: "visibility", target: { siteId: site.siteId, pageId: hidden.pageId, locale: "ja" }, visibility: "private" });
  let pending = await body(await admin("GET", "site.publication-changes"), 200);
  const selection = { scope: "selection", pages: [{ pageId: first.pageId, locale: "ja" }], shared: [] };
  assert.equal((await admin("POST", "site.publish", { expectedVersion: pending.version, scope: "selection", pages: [], shared: [] })).status, 400);
  assert.equal((await admin("POST", "site.publish", { expectedVersion: pending.version, scope: "selection", pages: [{ pageId: "missing", locale: "ja" }], shared: [] })).status, 422);

  const beforePreview = pointer();
  const preview = await body(await admin("POST", "site.publication-preview", { expectedVersion: pending.version, ...selection }), 200);
  assert.match(preview.url, /^https:\/\/draft\.example\.test\/publication\/selection\/[a-f0-9]{32}\/first-new\?token=/u);
  assert.ok(preview.affectedUrls.some((url) => url === "https://site.example/first-new"));
  assert.ok(!preview.affectedUrls.some((url) => url.endsWith("/en")), "the preview prefix does not mark an unchanged page as affected");
  assert.ok(!preview.affectedUrls.some((url) => url.endsWith("/hidden")), "an unselected visibility draft is not affected");
  assert.ok(preview.affectedUrls.every((url) => url.startsWith("https://site.example/")), "affected URLs use the publication destination");
  assert.deepEqual(pointer(), beforePreview, "preview does not switch the public pointer");
  const tampered = preview.url.slice(0, -1) + (preview.url.endsWith("A") ? "B" : "A");
  assert.equal((await h.fetch(tampered, { redirect: "manual" })).status, 404);
  assert.equal((await h.fetch(preview.url.replace("/publication/selection/", "/publication/missing-site/"), { redirect: "manual" })).status, 404);
  const firstPreview = await h.fetch(preview.url, { redirect: "manual" });
  assert.equal(firstPreview.status, 302);
  assert.doesNotMatch(firstPreview.headers.get("Location"), /token=/u);
  const cookie = firstPreview.headers.get("Set-Cookie").split(";", 1)[0];
  const previousCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
  let previewCacheCalls = 0;
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { default: {
    async match() { previewCacheCalls++; return undefined; },
    async put() { previewCacheCalls++; }
  } } });
  const restoreCaches = () => { if (previousCaches) Object.defineProperty(globalThis, "caches", previousCaches); else delete globalThis.caches; };
  t.after(restoreCaches);
  const previewPage = await h.fetch(firstPreview.headers.get("Location"), { headers: { Cookie: cookie } });
  assert.equal(previewPage.status, 200);
  const queryPage = await h.fetch(firstPreview.headers.get("Location") + "?from=navigation", { headers: { Cookie: cookie } });
  assert.equal(queryPage.status, 200, "authenticated navigation preserves harmless query parameters");
  assert.equal((await h.fetch(firstPreview.headers.get("Location") + "?from=navigation")).status, 404);
  assert.equal(previewCacheCalls, 0, "private preview HTML bypasses the global Cache API too");
  restoreCaches();
  const previewHtml = await previewPage.text();
  assert.match(previewHtml, /<title>Selected draft<\/title>/u);
  const previewDocument = new JSDOM(previewHtml).window.document;
  assert.equal(previewDocument.querySelector('link[rel="icon"]')?.getAttribute("href"), "https://site.example/images/icon.png");
  assert.equal(previewDocument.querySelector('meta[property="og:image"]')?.getAttribute("content"), "https://site.example/images/share.png");
  const prefix = new URL(firstPreview.headers.get("Location")).pathname.replace(/\/first-new$/u, "");
  assert.equal(previewDocument.querySelector('[data-nw-node="prod-link"]')?.getAttribute("href"), `${prefix}/en`);
  assert.equal(previewDocument.querySelector('[data-nw-node="shared-link"]')?.getAttribute("href"), `${prefix}/en`);
  const linkedPage = await h.fetch(`https://draft.example.test${prefix}/en`, { headers: { Cookie: cookie } });
  assert.equal(linkedPage.status, 200);
  assert.doesNotMatch(await linkedPage.text(), /Unselected secret draft/u, "navigation keeps the unselected published page snapshot");
  assert.equal(previewDocument.querySelector('[data-nw-node="external-link"]')?.getAttribute("href"), "https://outside.example/path");
  assert.equal(previewDocument.querySelector('[data-nw-node="mail-link"]')?.getAttribute("href"), "mailto:hello@example.test");
  assert.equal(previewDocument.querySelector('[data-nw-node="tel-link"]')?.getAttribute("href"), "tel:+81123456789");
  assert.equal(previewDocument.querySelector('[data-nw-node="hash-link"]')?.getAttribute("href"), "#section");
  assert.equal(previewDocument.querySelector('[data-nw-node="preview-image"]')?.getAttribute("src"), "https://site.example/images/photo.webp");
  assert.equal(previewDocument.querySelector('[data-nw-node="preview-image"]')?.getAttribute("srcset"), "https://site.example/images/photo@2x.webp");
  const fontHref = previewDocument.querySelector('link[href*="/_niho/fonts.css"]')?.getAttribute("href");
  assert.equal(fontHref, `${prefix}/_niho/fonts.css`, "the candidate manifest font stylesheet remains linked");
  const fontCssResponse = await h.fetch(new URL(fontHref, "https://draft.example.test"), { headers: { Cookie: cookie } });
  assert.equal(fontCssResponse.status, 200);
  const fontCss = await fontCssResponse.text();
  assert.match(fontCss, /Preview Sans/u);
  assert.match(fontCss, new RegExp(`fonts/${subsetDigest}\\.woff2`, "u"));
  const subsetResponse = await h.fetch(new URL(`fonts/${subsetDigest}.woff2`, new URL(fontHref, "https://draft.example.test")), { headers: { Cookie: cookie } });
  assert.equal(subsetResponse.status, 200);
  assert.deepEqual([...new Uint8Array(await subsetResponse.arrayBuffer())], [0x77, 0x4f, 0x46, 0x32]);
  const previewId = /\/publication\/selection\/([a-f0-9]{32})\//u.exec(preview.url)[1];
  const previewRecord = JSON.parse(h.objects.get(`managed-sites/${site.siteId}/publication-previews/${previewId}.json`));
  assert.equal(previewRecord.format, "publication-preview/2");
  assert.ok(!("manifestKey" in previewRecord), "a preview keeps no prepared manifest");
  const fontArtifactKey = `managed-sites/${site.siteId}/artifacts/${previewRecord.fontStylesheet}.css`;
  const storedFontCss = h.objects.get(fontArtifactKey);
  const rootRelativeFontCss = '@font-face{font-family:"Preview Sans";font-display:swap;src:url("/fonts/root-relative.woff2") format("woff2");}';
  h.objects.set(fontArtifactKey, rootRelativeFontCss);
  const rewrittenFontCss = await (await h.fetch(new URL(fontHref, "https://draft.example.test"), { headers: { Cookie: cookie } })).text();
  assert.match(rewrittenFontCss, /url\("https:\/\/site\.example\/fonts\/root-relative\.woff2"\)/u,
    "root-relative font sources resolve against the publication destination");
  assert.equal(h.objects.get(fontArtifactKey), rootRelativeFontCss, "preview CSS rewriting never changes the stored artifact");
  h.objects.set(fontArtifactKey, storedFontCss);
  assert.deepEqual(pointer(), beforePreview);
  const otherDraft = await body(await admin("GET", `pages.read/${second.pageId}?locale=en`), 200);
  await body(await admin("PUT", `pages.save/${second.pageId}?locale=en`, { expectedVersion: otherDraft.version,
    document: { ...otherDraft.document, title: "Unselected secret draft revised" } }), 200);
  const afterOtherDraft = await h.fetch(firstPreview.headers.get("Location"), { headers: { Cookie: cookie } });
  assert.equal(afterOtherDraft.status, 200, "another page's draft does not invalidate the preview");
  assert.equal(await afterOtherDraft.text(), previewHtml, "the preview still shows the same HTML");
  assert.equal((await admin("POST", "site.publish", { expectedVersion: pending.version, ...selection })).status, 409,
    "publishing still rejects the edition from before the draft update");
  assert.deepEqual(pointer(), beforePreview, "a stale publication never switches the public pointer");
  pending = await body(await admin("GET", "site.publication-changes"), 200);
  const expiring = await body(await admin("POST", "site.publication-preview", { expectedVersion: pending.version, ...selection }), 200);
  const expiringId = /\/publication\/selection\/([a-f0-9]{32})\//u.exec(expiring.url)[1];
  const expiringKey = `managed-sites/${site.siteId}/publication-previews/${expiringId}.json`;
  h.objects.set(expiringKey, JSON.stringify({ ...JSON.parse(h.objects.get(expiringKey)), expiresAt: Math.floor(Date.now() / 1000) - 1 }));
  assert.equal((await h.fetch(expiring.url, { redirect: "manual" })).status, 404, "expired preview records are rejected");

  const released = await body(await admin("POST", "site.publish", { expectedVersion: pending.version, ...selection }), 200);
  assert.equal(released.status, "released");
  const next = manifest();
  const firstRoute = next.routes.find((route) => route.pageId === first.pageId);
  const secondRoute = next.routes.find((route) => route.pageId === second.pageId);
  assert.equal(firstRoute.path, "/first-new");
  assert.match(h.objects.get(firstRoute.artifactKey), /<title>Selected draft<\/title>/u);
  assert.equal(secondRoute.path, "/en");
  assert.equal(secondRoute.artifactKey, original.get(second.pageId).artifactKey);
  assert.doesNotMatch(h.objects.get(secondRoute.artifactKey), /Unselected secret|Second secret/u);
  assert.ok(next.routes.some((route) => route.pageId === hidden.pageId && route.path === "/hidden"), "an unselected private draft stays published");
  assert.equal(next.pages.find((page) => page.pageId === first.pageId)?.title, "First renamed", "catalog title stays separate from the SEO document title");
  assert.equal(next.pages.find((page) => page.pageId === second.pageId)?.title, "Second", "an unselected catalog rename does not leak");
  assert.ok(next.redirects.some(({ fromPath, toPath }) => fromPath === "/first" && toPath === "/first-new"));
  assert.ok(!next.redirects.some(({ fromPath, toPath }) => fromPath === "/en" && toPath === "/english-secret"));
  const remaining = await body(await admin("GET", "site.publication-changes"), 200);
  assert.ok(remaining.changes.some((entry) => entry.kind === "page" && entry.target.pageId === second.pageId));
  assert.ok(remaining.changes.some((entry) => entry.kind === "shared" && entry.id === "redirects"));
  const englishPreview = await body(await admin("POST", "site.publication-preview", { expectedVersion: remaining.version,
    scope: "selection", pages: [{ pageId: second.pageId, locale: "en" }], shared: [] }), 200);
  assert.ok(englishPreview.affectedUrls.includes("https://site.example/"), "the Japanese hreflang is affected by moving its English counterpart");
  await body(await admin("POST", "site.publish", { expectedVersion: remaining.version, scope: "selection",
    pages: [{ pageId: second.pageId, locale: "en" }], shared: [] }), 200);
  const afterSecond = manifest();
  assert.equal(afterSecond.pages.find((page) => page.pageId === first.pageId)?.title, "First renamed", "publishing another page retains the published short title");
  assert.equal(afterSecond.pages.find((page) => page.pageId === second.pageId)?.title, "Second secret rename");
  await assertStalePreview(await h.fetch(firstPreview.headers.get("Location"), { headers: { Cookie: cookie } }));
  await assertStalePreview(await h.fetch(`https://draft.example.test${prefix}/en`, { headers: { Cookie: cookie } }));
  h.sqlite.prepare("UPDATE projects SET archived_at = unixepoch() WHERE id = ?").run(site.projectId);
  assert.equal((await h.fetch(firstPreview.headers.get("Location"), { headers: { Cookie: cookie } })).status, 404,
    "an archived project cannot serve a publication preview");
});

testWithD1("a publication preview renders only the opened route, stores no publication, and stops when its own content changes", async (t) => {
  const h = await fixture(t);
  h.env.LIVE_PREVIEW_ORIGIN = "https://draft.example.test";
  h.env.LIVE_PREVIEW_SECRET = "on-demand-preview-secret-0123456789abcdef";
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "On demand", slug: "on-demand", locale: "ja" }), 201);
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`, operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  const change = (input) => pageChange((method, path, value) => h.send(MANAGEMENT_ORIGIN, method, editor + path, value), input);
  const page = {};
  for (const name of ["about", "news", "contact"]) page[name] = (await change({ action: "create", siteId: site.siteId, locale: "ja", title: name, path: `/${name}` })).page;
  const save = async (pageId, title) => {
    const draft = await body(await admin("GET", `pages.read/${pageId}?locale=ja`), 200);
    await body(await admin("PUT", `pages.save/${pageId}?locale=ja`, { expectedVersion: draft.version, document: { ...draft.document, title } }), 200);
  };
  await publishSite(h.send, site.siteId);
  await save(page.about.pageId, "About draft");
  await save(page.news.pageId, "News draft");
  const pages = [{ pageId: page.about.pageId, locale: "ja" }];
  const changesVersion = async () => (await body(await admin("GET", "site.publication-changes"), 200)).version;
  const create = async (input) => body(await admin("POST", "site.publication-preview", { expectedVersion: await changesVersion(), ...input }), 200);
  const stored = () => [...h.objects.keys()].filter((key) => /\/(?:artifacts|manifests)\//u.test(key)).sort();
  const database = () => ["managed_site_publication_state", "managed_site_publication_history", "managed_page_publications", "managed_pages", "managed_page_versions",
    "managed_site_styles", "managed_site_audit"].map((table) => h.sqlite.prepare(`SELECT * FROM ${table}`).all());
  const objectsBefore = stored(), databaseBefore = database();

  const created = await renderedRoutes(() => create({ scope: "selection", pages, shared: [] }));
  assert.deepEqual(created.paths, ["/about"], "creating a preview renders only the route it opens first");
  assert.deepEqual(created.result.affectedUrls, [`${PUBLIC_ORIGIN}/s/on-demand/about`]);
  assert.deepEqual(created.result.warnings, []);
  const preview = await openPublicationPreview(h, created.result.url);
  assert.equal(preview.first, "/about");
  const about = await renderedRoutes(() => preview.get("/about"));
  assert.equal(about.result.status, 200);
  assert.deepEqual(about.paths, ["/about"]);
  const aboutHtml = await about.result.text();
  assert.match(aboutHtml, /<title>About draft<\/title>/u);
  const news = await renderedRoutes(() => preview.get("/news"));
  assert.deepEqual(news.paths, ["/news"], "a viewed route renders alone");
  assert.match(await news.result.text(), /<title>news<\/title>/u, "an unselected page shows its published version");
  const missing = await renderedRoutes(() => preview.get("/missing"));
  assert.equal(missing.result.status, 404);
  assert.deepEqual(missing.paths, []);
  const unknownAsset = await renderedRoutes(() => preview.get("/_niho/unknown.js"));
  assert.equal(unknownAsset.result.status, 404);
  assert.deepEqual(stored(), objectsBefore, "a preview adds no artifacts or manifests");
  assert.deepEqual(database(), databaseBefore, "a preview changes no draft or publication row");

  // 含めていないページと、選んでいない共通変更の下書きは、プレビューを変えない。
  await save(page.news.pageId, "News draft revised");
  await change({ action: "update", target: { siteId: site.siteId, pageId: page.contact.pageId, locale: "ja" }, title: "Contact moved", path: "/zz-contact" });
  const styles = await body(await admin("GET", "site.styles.read"), 200);
  await body(await admin("PUT", "site.styles.edit", { expectedVersion: styles.draft.version, edits: [
    { type: "set", styleKind: "token", name: "later", value: { type: "color", value: "#123456" } }] }), 200);
  await setFixturePublicPolicy(h, site, { frameOrigins: [], resourceOrigins: ["https://later.example.test"] });
  const unaffected = await preview.get("/about");
  assert.equal(unaffected.status, 200);
  assert.equal(await unaffected.text(), aboutHtml);
  assert.equal((await preview.get("/contact")).status, 200, "an unselected move keeps the published URL");

  // 選んだ共通変更は、その版が変わると作り直す。
  const styled = await openPublicationPreview(h, (await create({ scope: "selection", pages: [], shared: ["site-styles"] })).url);
  const all = await openPublicationPreview(h, (await create({})).url);
  assert.equal((await styled.get("/")).status, 200);
  assert.match(await (await all.get("/news")).text(), /<title>News draft revised<\/title>/u);
  const nextStyles = await body(await admin("GET", "site.styles.read"), 200);
  await body(await admin("PUT", "site.styles.edit", { expectedVersion: nextStyles.draft.version, edits: [
    { type: "set", styleKind: "token", name: "later", value: { type: "color", value: "#654321" } }] }), 200);
  await assertStalePreview(await styled.get("/"));
  await assertStalePreview(await all.get("/news"));
  assert.equal((await preview.get("/about")).status, 200);

  await save(page.about.pageId, "About draft revised");
  const stale = await renderedRoutes(() => preview.get("/about"));
  await assertStalePreview(stale.result);
  assert.deepEqual(stale.paths, []);

  // 生成の失敗は、理由だけを非公開で返す。
  const broken = await openPublicationPreview(h, (await create({ scope: "selection", pages, shared: [] })).url);
  const source = h.sqlite.prepare(`SELECT version.document_key FROM managed_pages AS page JOIN managed_page_versions AS version ON version.site_id = page.site_id
    AND version.page_id = page.page_id AND version.locale = page.locale AND version.revision = page.current_revision WHERE page.site_id = ? AND page.page_id = ?`)
    .get(site.siteId, page.about.pageId).document_key;
  const sourceObject = h.objects.get(source);
  h.objects.delete(source);
  const failed = await broken.get("/about");
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get("Cache-Control"), "private, no-store");
  assert.match(await failed.text(), /\/about の生成に失敗しました。保存済みのページ文書が見つかりません。/u);
  assert.equal((await broken.get("/news")).status, 200, "another page's missing document does not stop this one");
  h.objects.set(source, sourceObject);
  assert.equal((await broken.get("/about")).status, 200);
  await body(await admin("POST", "site.publish", { expectedVersion: await changesVersion(), scope: "selection", pages, shared: [] }), 200);
  await assertStalePreview(await broken.get("/about"));
  await assertStalePreview(await broken.get("/news"));

  // 旧形式の記録は読まない。
  const last = await create({}), lastView = await openPublicationPreview(h, last.url);
  const recordKey = `managed-sites/${site.siteId}/publication-previews/${lastView.prefix.split("/").at(-1)}.json`, record = JSON.parse(h.objects.get(recordKey));
  assert.equal(record.selection, undefined, "a preview of every change records no selection");
  for (const invalid of [{ ...record, format: "publication-preview/1" }, { ...record, fingerprint: "changed" }, { ...record, extra: true },
    { ...record, selection: { scope: "selection", pages: [{ pageId: "../x", locale: "ja" }], shared: [] } }]) {
    h.objects.set(recordKey, JSON.stringify(invalid));
    assert.equal((await lastView.get("/")).status, 404);
  }
});

testWithD1("a publication preview opens CMS generic, detail, redirected, and migrated-definition routes on demand", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "preview-cms");
  h.env.LIVE_PREVIEW_ORIGIN = "https://draft.example.test";
  h.env.LIVE_PREVIEW_SECRET = "cms-preview-secret-0123456789abcdef0123";
  const initial = await site.read("cms.schema.read");
  const items = [];
  for (const [title, slug] of [["記事 A", "first"], ["記事 B", "second"]]) items.push(await saveDraft(site, await createDraft(site, initial.schemaRevision), title, slug));
  await site.read("cms.release.apply", await releasePlan(site, initial.schemaRevision, null, items));
  await publishSite(h.send, site.siteId);
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const { page: detail } = await pageChange((method, path, input) => h.send(MANAGEMENT_ORIGIN, method, editor + path, input),
    { action: "create", siteId: site.siteId, locale: "ja", title: "記事", path: "/articles" });
  const draft = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${editor}/${detail.pageId}`), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${editor}/${detail.pageId}/draft`, { expectedVersion: draft.version,
    document: { ...draft.document, body: [{ type: "element", id: "post-title", tag: "h1", children: [{ type: "text", text: "題名" }] }] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: detail.pageId, locale: "ja", lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] } } }), 200);
  const home = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${editor}/home`), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${editor}/home/draft`, { expectedVersion: home.version, document: { ...home.document, title: "Home draft" } }), 200);
  const create = async (selection) => {
    const { version } = await body(await site.cli("GET", "site.publication-changes"), 200);
    return body(await site.cli("POST", "site.publication-preview", { expectedVersion: version, scope: "selection", ...selection }), 200);
  };
  const heading = async (response) => {
    assert.equal(response.status, 200);
    return new JSDOM(await response.text()).window.document.title;
  };
  const base = `${PUBLIC_ORIGIN}/s/preview-cms`;

  // 詳細テンプレートを選ばなければ、汎用の詳細を出す。
  const homeOnly = await create({ pages: [{ pageId: "home", locale: "ja" }], shared: [] });
  const generic = await openPublicationPreview(h, homeOnly.url);
  assert.deepEqual(homeOnly.affectedUrls, ["/", "/cms", "/cms/posts", "/cms/posts/first", "/cms/posts/second"].map((path) => base + path),
    "routes whose breadcrumb reads the home page are affected");
  const genericItem = await renderedRoutes(() => generic.get("/cms/posts/first"));
  assert.match(await heading(genericItem.result), /記事 A/u);
  assert.deepEqual(genericItem.paths, ["/cms/posts/first"]);
  assert.equal((await generic.get("/cms/posts")).status, 200);
  assert.equal((await generic.get("/articles/first")).status, 404);

  const template = await renderedRoutes(() => create({ pages: [{ pageId: detail.pageId, locale: "ja" }], shared: [] }));
  assert.deepEqual(template.paths, ["/articles/first"]);
  assert.deepEqual(template.result.affectedUrls, ["/articles/first", "/articles/second", "/cms/posts/first", "/cms/posts/second"].map((path) => base + path));
  const detailed = await openPublicationPreview(h, template.result.url);
  const second = await renderedRoutes(() => detailed.get("/articles/second"));
  assert.match(await second.result.text(), /<h1[^>]*>記事 B<\/h1>/u);
  assert.deepEqual(second.paths, ["/articles/second"]);
  const moved = await renderedRoutes(() => detailed.get("/cms/posts/first"));
  assert.equal(moved.result.status, 301);
  assert.equal(moved.result.headers.get("Location"), `https://draft.example.test${detailed.prefix}/articles/first`);
  assert.deepEqual(moved.paths, []);

  // CMS の定義の変更は、新しい release を保存せずに移して表示する。
  const nextSchema = structuredClone(await site.read("cms.schema.read"));
  nextSchema.collections[0].label = "お知らせ一覧";
  const { routeTableRevision } = await site.read("cms.release.current");
  const plan = (await site.read("cms.schema.plan", { expectedSchemaRevision: nextSchema.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], nextSchema, replacements: [] })).plan;
  await site.read("cms.schema.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken });
  const releases = () => [h.sqlite.prepare("SELECT count(*) AS count FROM managed_cms_releases").get().count, [...h.objects.keys()].filter((key) => key.includes("/releases/")).length,
    h.sqlite.prepare("SELECT state_json FROM managed_cms_state WHERE site_id = ?").get(site.siteId).state_json];
  const before = releases();
  const schemaPreview = await openPublicationPreview(h, (await create({ pages: [], shared: ["cms-schema"] })).url);
  assert.match(await heading(await schemaPreview.get("/cms/posts")), /お知らせ一覧/u);
  assert.match(await heading(await schemaPreview.get("/cms/posts/first")), /記事 A/u);
  assert.deepEqual(releases(), before);
  assert.equal((await detailed.get("/articles/second")).status, 200, "an unselected definition change keeps the preview");

  // 項目の公開も、公開中の版を変えるのでプレビューを作り直す。
  await publishSite(h.send, site.siteId);
  await assertStalePreview(await detailed.get("/articles/second"));
  await assertStalePreview(await schemaPreview.get("/cms/posts"));
});

testWithD1("selection publication carries legacy catalog names forward without substituting document SEO titles", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Legacy names", slug: "legacy-names", locale: "ja" }), 201);
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const browser = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, editor + path, input);
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, `/api/edit/v1/sites/${site.siteId}/operations/${path}`, input);
  const page = (await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Short name", path: "/about" })).page;
  const draft = await body(await admin("GET", `pages.read/${page.pageId}?locale=ja`), 200);
  await body(await admin("PUT", `pages.save/${page.pageId}?locale=ja`, { expectedVersion: draft.version,
    document: { ...draft.document, title: "Long document SEO title" } }), 200);
  await publishSite(h.send, site.siteId);
  const key = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const legacy = JSON.parse(h.objects.get(key));
  legacy.pages = legacy.pages.map(({ title: _title, ...value }) => value);
  h.objects.set(key, JSON.stringify(legacy));
  const home = await body(await admin("GET", "pages.read/home?locale=ja"), 200);
  await body(await admin("PUT", "pages.save/home?locale=ja", { expectedVersion: home.version, document: { ...home.document, title: "Updated home" } }), 200);
  const pending = await body(await admin("GET", "site.publication-changes"), 200);
  await body(await admin("POST", "site.publish", { expectedVersion: pending.version, scope: "selection", pages: [{ pageId: "home", locale: "ja" }], shared: [] }), 200);
  const nextKey = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const next = JSON.parse(h.objects.get(nextKey));
  assert.equal(next.pages.find(({ pageId }) => pageId === page.pageId).title, "Short name");
  const route = next.routes.find(({ pageId }) => pageId === page.pageId);
  assert.match(h.objects.get(route.artifactKey), /<title>Long document SEO title<\/title>/u);
  assert.match(h.objects.get(route.artifactKey), /"name":"Short name","item":/u);
  await pageChange(browser, { action: "update", target: { siteId: site.siteId, pageId: page.pageId, locale: "ja" }, title: "Renamed catalog", path: "/about" });
  const renamed = await body(await admin("GET", "site.publication-changes"), 200);
  assert.ok(renamed.changes.some((change) => change.kind === "page" && change.target.pageId === page.pageId), "a catalog-only rename is selectable");
  await body(await admin("POST", "site.publish", { expectedVersion: renamed.version, scope: "selection", pages: [{ pageId: page.pageId, locale: "ja" }], shared: [] }), 200);
  const renamedKey = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  assert.equal(JSON.parse(h.objects.get(renamedKey)).pages.find(({ pageId }) => pageId === page.pageId).title, "Renamed catalog");
  const settled = await body(await admin("GET", "site.publication-changes"), 200);
  assert.ok(!settled.changes.some((change) => change.kind === "page" && change.target.pageId === page.pageId));
});

testWithD1("a first selection publication uses initial shared defaults and keeps unselected shared drafts pending", async (t) => {
  const h = await fixture(t);
  h.env.LIVE_PREVIEW_ORIGIN = "https://draft.example.test";
  h.env.LIVE_PREVIEW_SECRET = "shared-only-preview-secret-0123456789";
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "First selection", slug: "first-selection", locale: "ja" }), 201);
  await setFixturePublicPolicy(h, site, { frameOrigins: [], resourceOrigins: ["https://media.example.test"] });
  await setFixturePublicDomain(h, site, "first-selection.example.test", false);
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  const pending = await body(await admin("GET", "site.publication-changes"), 200);
  await body(await admin("POST", "site.publish", { expectedVersion: pending.version, scope: "selection",
    pages: [{ pageId: "home", locale: "ja" }], shared: [] }), 200);
  const pointer = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId);
  const manifest = JSON.parse(h.objects.get(pointer.manifest_key));
  assert.deepEqual(manifest.pages.map(({ pageId, locale }) => [pageId, locale]), [["home", "ja"]]);
  assert.deepEqual(manifest.publicPolicy.frameOrigins, []);
  assert.equal(manifest.siteStylesVersion, "initial");
  const remaining = await body(await admin("GET", "site.publication-changes"), 200);
  assert.ok(remaining.changes.some((change) => change.kind === "shared" && change.id === "public-policy"));
  assert.ok(remaining.changes.some((change) => change.kind === "shared" && change.id === "public-domain"));
  await body(await admin("POST", "site.publish", { expectedVersion: remaining.version, scope: "selection", pages: [], shared: ["public-policy"] }), 200);
  const policyManifestKey = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const policyManifest = JSON.parse(h.objects.get(policyManifestKey));
  assert.deepEqual(policyManifest.publicPolicy.resourceOrigins, ["https://media.example.test"]);
  assert.equal(policyManifest.publicBaseUrl, `${PUBLIC_ORIGIN}/s/first-selection`, "the unselected domain remains on the published snapshot");
  const domainPending = await body(await admin("GET", "site.publication-changes"), 200);
  assert.ok(domainPending.changes.some((change) => change.kind === "shared" && change.id === "public-domain"));
  assert.ok(!domainPending.changes.some((change) => change.kind === "shared" && change.id === "public-policy"));
  const sharedPreview = await body(await admin("POST", "site.publication-preview", { expectedVersion: domainPending.version,
    scope: "selection", pages: [], shared: ["public-domain"] }), 200);
  assert.match(sharedPreview.url, /^https:\/\/draft\.example\.test\/publication\/first-selection\/[a-f0-9]{32}\/\?token=/u,
    "a shared-only preview opens the existing home route");
});

testWithD1("a selected page that needs unpublished tokens or fonts asks for the shared styles selection", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Style dependency", slug: "style-dependency", locale: "ja" }), 201);
  await setFixturePublicPolicy(h, site, { frameOrigins: [], resourceOrigins: ["https://media.example.test"] });
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  await publishSite(h.send, site.siteId);
  const styles = await body(await admin("GET", "site.styles.read"), 200);
  await body(await admin("PUT", "site.styles.edit", { expectedVersion: styles.draft.version, edits: [
    { type: "set", styleKind: "token", name: "draft-brand", value: { type: "color", value: "#0055aa" } },
    { type: "fonts", value: [
      { family: "Draft Font", sources: [{ url: "https://media.example.test/fonts/draft.woff2", format: "woff2" }] }
    ] }
  ] }), 200);
  const home = await body(await admin("GET", "pages.read/home?locale=ja"), 200);
  await body(await admin("PUT", "pages.save/home?locale=ja", { expectedVersion: home.version, document: { ...home.document, body: [
    { type: "element", id: "styled", tag: "p", style: { base: { color: { token: "draft-brand" }, fontFamily: "Draft Font" } },
      children: [{ type: "text", text: "下書きの共通スタイル" }] }
  ] } }), 200);
  const pending = await body(await admin("GET", "site.publication-changes"), 200);
  const pageOnly = await body(await admin("POST", "site.publish", { expectedVersion: pending.version, scope: "selection",
    pages: [{ pageId: "home", locale: "ja" }], shared: [] }), 422);
  assert.equal(pageOnly.error, "validation_failed");
  assert.match(pageOnly.reason, /共通スタイル.*token「draft-brand」.*書体「draft font」.*選んでください/u);
  const selected = await body(await admin("POST", "site.publish", { expectedVersion: pending.version, scope: "selection",
    pages: [{ pageId: "home", locale: "ja" }], shared: ["site-styles"] }), 200);
  assert.equal(selected.status, "released");
});

testWithD1("publishing only shared styles never includes an unselected page body draft", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Styles only", slug: "styles-only", locale: "ja" }), 201);
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  const about = (await pageChange((method, path, value) => h.send(MANAGEMENT_ORIGIN, method, editor + path, value),
    { action: "create", siteId: site.siteId, locale: "ja", title: "About", path: "/about" })).page;
  await publishSite(h.send, site.siteId);
  const draft = await body(await admin("GET", `pages.read/${about.pageId}?locale=ja`), 200);
  await body(await admin("PUT", `pages.save/${about.pageId}?locale=ja`, { expectedVersion: draft.version,
    document: { ...draft.document, title: "Unselected secret body" } }), 200);
  const styles = await body(await admin("GET", "site.styles.read"), 200);
  await body(await admin("PUT", "site.styles.edit", { expectedVersion: styles.draft.version, edits: [
    { type: "set", styleKind: "token", name: "brand", value: { type: "color", value: "#0055aa" } }
  ] }), 200);
  const pending = await body(await admin("GET", "site.publication-changes"), 200);
  const released = await body(await admin("POST", "site.publish", { expectedVersion: pending.version, scope: "selection", pages: [], shared: ["site-styles"] }), 200);
  assert.equal(released.status, "released");
  const manifestKey = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const manifest = JSON.parse(h.objects.get(manifestKey));
  const route = manifest.routes.find((candidate) => candidate.pageId === about.pageId);
  assert.doesNotMatch(h.objects.get(route.artifactKey), /Unselected secret body/u);
  assert.equal(manifest.pages.find((page) => page.pageId === about.pageId).title, "About");
});

testWithD1("restores and page route changes are drafts until the site publication, which adds the moved page's redirect", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Edition changes", slug: "edition-changes", locale: "ja" }), 201);
  const editor = "/api/projects/" + site.projectId + "/sites/" + site.siteId + "/editor";
  const operations = "/api/edit/v1/sites/" + site.siteId + "/operations/";
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  const change = (input) => pageChange((method, path, value) => h.send(MANAGEMENT_ORIGIN, method, editor + path, value), input);
  const english = (await change({ action: "create", siteId: site.siteId, locale: "en", title: "English", path: "/en" })).page;
  const publishChanged = () => publishSite(h.send, site.siteId);
  await publishChanged();
  const pointer = () => h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const readRoute = (path) => JSON.parse(h.objects.get(pointer())).routes.find((route) => route.path === path);
  const lookup = (path) => h.fetch(`${PUBLIC_ORIGIN}/s/edition-changes${path}`, { headers: { "Cache-Control": "no-cache" }, redirect: "manual" });
  const changes = async () => body(await admin("GET", "site.publication-changes"), 200);
  assert.match(h.objects.get(readRoute("/").artifactKey), /hreflang="en".*\/en"/u);
  const englishPage = await body(await admin("GET", "pages.read/" + english.pageId + "?locale=en"), 200);
  const noindexDocument = { ...englishPage.document, meta: { ...englishPage.document.meta, noindex: true } };
  await body(await admin("PUT", "pages.save/" + english.pageId + "?locale=en", {
    expectedVersion: englishPage.version, document: noindexDocument
  }), 200);
  await publishChanged();
  assert.doesNotMatch(h.objects.get(readRoute("/").artifactKey), /hreflang="en"/u,
    "a noindex change regenerates the translated page from its published revision");
  const noindexPublished = await body(await admin("GET", "pages.read/" + english.pageId + "?locale=en"), 200);
  const indexAgain = { ...noindexPublished.document, meta: { ...noindexPublished.document.meta, noindex: false } };
  await body(await admin("PUT", "pages.save/" + english.pageId + "?locale=en", {
    expectedVersion: noindexPublished.version, document: indexAgain
  }), 200);
  await publishChanged();
  assert.match(h.objects.get(readRoute("/").artifactKey), /hreflang="en".*\/en"/u);
  const originalDate = readRoute("/en").lastModified;
  const englishPath = english.pageId + "?locale=en";

  // 版の復元は下書きだけを変える。公開すると、そのページだけを描き、ほかの route は前回の公開物を使う。
  const home = await body(await admin("GET", "pages.read/home?locale=ja"), 200);
  await body(await admin("PUT", "pages.save/home?locale=ja", { expectedVersion: home.version, document: { ...home.document, title: "Home draft" } }), 200);
  await publishChanged();
  const edited = await body(await admin("GET", "pages.read/home?locale=ja"), 200);
  const previous = pointer();
  const restored = await body(await admin("POST", "pages.restore/home?locale=ja", { expectedVersion: edited.version, revision: home.document.revision }), 200);
  assert.equal(restored.snapshot.document.title, home.document.title);
  assert.equal(pointer(), previous, "restoring a revision does not publish");
  assert.match(h.objects.get(readRoute("/").artifactKey), /<title>Home draft<\/title>/u);
  const renderedPaths = [];
  managedRouteRenders.observe = ({ path }) => renderedPaths.push(path);
  t.after(() => { managedRouteRenders.observe = undefined; });
  await publishChanged();
  managedRouteRenders.observe = undefined;
  assert.deepEqual(renderedPaths, ["/"], "only the restored page is rendered; the English route is reused");
  assert.doesNotMatch(h.objects.get(readRoute("/").artifactKey), /<title>Home draft<\/title>/u);
  assert.equal(readRoute("/en").lastModified, originalDate);

  // ページの URL の変更は下書き。公開中のページの URL を変えると、転送一覧（下書き）に転送が足される。
  const draft = await body(await admin("GET", "pages.read/" + englishPath), 200);
  await body(await admin("PUT", "pages.save/" + englishPath, { expectedVersion: draft.version, document: { ...draft.document, title: "Moved English" } }), 200);
  const englishTarget = { siteId: site.siteId, pageId: english.pageId, locale: "en" };
  const beforeMove = pointer();
  await change({ action: "update", target: englishTarget, title: "English", path: "/english" });
  assert.equal(pointer(), beforeMove, "changing a page URL does not publish");
  assert.equal((await lookup("/en")).status, 200);
  assert.equal((await lookup("/english")).status, 404);
  assert.deepEqual((await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor + "/redirects"), 200)).redirects,
    [{ locale: "en", fromPath: "/en", toPath: "/english" }]);
  const pending = await changes();
  assert.deepEqual(pending.changes.map((entry) => entry.kind === "page" ? [entry.kind, entry.path, entry.reason] : [entry.kind, entry.id]),
    [["page", "/english", "path"], ["shared", "redirects"]]);
  await publishChanged();
  assert.match(await (await lookup("/english")).text(), /<title>Moved English<\/title>/u);
  const moved = await lookup("/en");
  assert.equal(moved.status, 301);
  assert.match(moved.headers.get("Location"), /\/s\/edition-changes\/english$/u);
  assert.doesNotMatch(h.objects.get(readRoute("/").artifactKey), /hreflang="en"/u, "renaming the English route regenerates the Japanese alternate");
  assert.deepEqual((await changes()).changes, []);

  // 下書きのうちに戻しても、公開中の URL からの転送だけが残る。
  await change({ action: "update", target: englishTarget, title: "English", path: "/en" });
  assert.deepEqual((await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor + "/redirects"), 200)).redirects,
    [{ locale: "en", fromPath: "/english", toPath: "/en" }]);
  await publishChanged();
  assert.equal((await lookup("/en")).status, 200);
  assert.equal((await lookup("/english")).status, 301);
  assert.match(h.objects.get(readRoute("/").artifactKey), /hreflang="en".*\/en"/u);
  await change({ action: "visibility", target: englishTarget, visibility: "private" });
  assert.equal((await lookup("/en")).status, 200, "the visibility change waits for the site publication");
  await publishChanged();
  assert.equal(readRoute("/en"), undefined);
  assert.doesNotMatch(h.objects.get(readRoute("/").artifactKey), /hreflang="en"/u);
  await change({ action: "visibility", target: englishTarget, visibility: "public" });
  await publishChanged();
  assert.match(h.objects.get(readRoute("/en").artifactKey), /<title>Moved English<\/title>/u);
});

testWithD1("every kind of draft stays off the public site until the one site publication releases them together", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Draft kinds", slug: "draft-kinds", locale: "ja" }), 201);
  const editor = "/api/projects/" + site.projectId + "/sites/" + site.siteId + "/editor";
  const operations = "/api/edit/v1/sites/" + site.siteId + "/operations/";
  const gui = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, editor + path, input);
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  const change = (input) => pageChange(gui, input);
  const lookup = (path) => h.fetch(`${PUBLIC_ORIGIN}/s/draft-kinds${path}`, { headers: { "Cache-Control": "no-cache" }, redirect: "manual" });
  const pointer = () => h.sqlite.prepare("SELECT version FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).version;
  const about = (await change({ action: "create", siteId: site.siteId, locale: "ja", title: "About", path: "/about" })).page;
  const hidden = (await change({ action: "create", siteId: site.siteId, locale: "ja", title: "Hidden", path: "/hidden" })).page;
  await publishSite(h.send, site.siteId);
  for (const path of ["/", "/about", "/hidden"]) assert.equal((await lookup(path)).status, 200, path);
  const live = pointer();

  // 本文・ページの URL・公開範囲・共通スタイル・SEO・転送を、それぞれ下書きに保存する。
  const home = await body(await admin("GET", "pages.read/home?locale=ja"), 200);
  await body(await admin("PUT", "pages.save/home?locale=ja", { expectedVersion: home.version, document: { ...home.document, title: "Home draft" } }), 200);
  await change({ action: "update", target: { siteId: site.siteId, pageId: about.pageId, locale: "ja" }, title: "About", path: "/company" });
  await change({ action: "visibility", target: { siteId: site.siteId, pageId: hidden.pageId, locale: "ja" }, visibility: "private" });
  const styles = await body(await admin("GET", "site.styles.read"), 200);
  await body(await admin("PUT", "site.styles.edit", { expectedVersion: styles.draft.version,
    edits: [{ type: "frame", locale: "ja", value: { header: [], footer: [frameElement("draft-footer", "footer", frameText("Draft footer"))] } }] }), 200);
  const seo = await body(await gui("GET", "/seo-settings"), 200);
  await body(await gui("POST", "/seo-settings", { expectedVersion: seo.version, settings: { ...seo.settings, description: "Draft description" } }), 200);
  const redirects = await body(await gui("GET", "/redirects"), 200);
  await body(await gui("PUT", "/redirects", { expectedVersion: redirects.version,
    redirects: [...redirects.redirects, { locale: "ja", fromPath: "/legacy", toPath: "/" }] }), 200);

  assert.equal(pointer(), live, "saving drafts never switches the published edition");
  const homeBefore = await (await lookup("/")).text();
  assert.match(homeBefore, /<title>Draft kinds<\/title>/u);
  assert.doesNotMatch(homeBefore, /Draft footer|Draft description/u);
  assert.equal((await lookup("/about")).status, 200);
  assert.equal((await lookup("/company")).status, 404);
  assert.equal((await lookup("/hidden")).status, 200);
  assert.equal((await lookup("/legacy")).status, 404);
  const pending = await body(await admin("GET", "site.publication-changes"), 200);
  assert.deepEqual(pending.changes.map((entry) => entry.kind === "page" ? [entry.title, entry.reason] : [entry.id]).sort(),
    [["About", "path"], ["Draft kinds", "draft"], ["Hidden", "visibility"], ["public-policy"], ["redirects"], ["site-styles"]]);

  const released = await body(await admin("POST", "site.publish", { expectedVersion: pending.version }), 200);
  assert.equal(released.status, "released");
  assert.notEqual(pointer(), live);
  const homeAfter = await (await lookup("/")).text();
  assert.match(homeAfter, /<title>Home draft<\/title>/u);
  assert.match(homeAfter, /Draft footer/u);
  assert.match(homeAfter, /<meta name="description" content="Draft description">/u);
  assert.equal((await lookup("/company")).status, 200);
  const moved = await lookup("/about");
  assert.equal(moved.status, 301, "a published page URL change leaves a redirect from the old URL");
  assert.match(moved.headers.get("Location"), /\/s\/draft-kinds\/company$/u);
  assert.equal((await lookup("/hidden")).status, 404);
  assert.equal((await lookup("/legacy")).status, 301);
  assert.deepEqual((await body(await admin("GET", "site.publication-changes"), 200)).changes, []);
  assert.equal((await body(await admin("GET", "site.styles.read"), 200)).published.version, (await body(await admin("GET", "site.styles.read"), 200)).draft.version);
});

testWithD1("Studio Editing API page changes use the catalog and page versions independently", async (t) => {
  const h = await fixture(t);
  const { siteId } = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Page management", slug: "page-management", locale: "ja" }), 201);
  const base = `/api/edit/v1/sites/${siteId}/operations`;
  const request = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, `${base}/${path}`, input, { cli: true });
  const initial = await body(await request("GET", "pages.catalog"), 200);
  const create = {
    expectedVersion: initial.version,
    change: { action: "create", siteId, locale: "ja", title: "About", path: "/about" }
  };
  const { page } = await body(await request("POST", "pages.change", create), 200);
  const anotherChange = { ...create.change, path: "/contact" };
  assert.deepEqual(await body(await request("POST", "pages.change", { ...create, change: anotherChange }), 409), { error: "version_conflict" });
  const current = await body(await request("GET", "pages.catalog"), 200);
  assert.notEqual(current.version, initial.version);
  assert.deepEqual(current.pages.map(({ path }) => path), ["/", "/about"]);
  const snapshot = await body(await request("GET", `pages.read/${page.pageId}?locale=ja`), 200);
  const change = { action: "update", target: { siteId, locale: "ja", pageId: page.pageId }, title: "About us", path: "/about-us" };
  assert.deepEqual(await body(await request("POST", "pages.change", { change, expectedVersion: current.version }), 409), { error: "version_conflict" });
  const { page: updated } = await body(await request("POST", "pages.change", { change, expectedVersion: snapshot.version }), 200);
  assert.deepEqual(updated, { ...page, title: "About us", path: "/about-us" });

  // #701: 直せる誤りは、CLI でも 422 validation_failed と field・reason で返り、何も変えない。
  const latest = await body(await request("GET", "pages.catalog"), 200);
  for (const [path, reason] of [["about-2", "URL パスは / から始めてください。"], ["/about-us", "「About us」と同じ URL です。"],
    ["/cms/news", "/cms は CMS の公開 URL に使います。"]]) {
    assert.deepEqual(await body(await request("POST", "pages.change", { expectedVersion: latest.version, change: { ...create.change, title: "Another", path } }), 422),
      { error: "validation_failed", field: "path", reason }, path);
  }
  assert.equal((await body(await request("GET", "pages.catalog"), 200)).version, latest.version);
  // 共通の client（niho-edit）も code・field・reason を保つ。
  const client = createPageEditingApiClient({ origin: MANAGEMENT_ORIGIN, siteId, credentials: "omit",
    headers: { "cf-access-token": h.ownerToken, "User-Agent": "niho-edit/0.1.0" }, fetch: h.fetch, preferLegacyDiscovery: true });
  await assert.rejects(client.changePageNow({ ...create.change, title: "Another", path: "about-2" }, latest.version), (error) => {
    assert.ok(error instanceof EditingApiClientError);
    assert.equal(error.code, "validation_failed"); assert.equal(error.status, 422);
    assert.deepEqual(error.details, { reason: "URL パスは / から始めてください。", field: "path" });
    return true;
  });
});

// #701: 公開中のページの URL を変えて、足す転送が転送一覧の検査に落ちるときも、理由付きで返す（503 にしない）。
testWithD1("a page URL change whose redirect the redirect list refuses returns the reason instead of a host failure", async (t) => {
  const h = await fixture(t);
  const { projectId, siteId } = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Full redirects", slug: "full-redirects", locale: "ja" }), 201);
  const gui = (method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, `/api/projects/${projectId}/sites/${siteId}/editor${suffix}`, input);
  const cli = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, `/api/edit/v1/sites/${siteId}/operations/${path}`, input, { cli: true });
  const { page } = await pageChange(gui, { action: "create", siteId, locale: "ja", title: "About", path: "/about" });
  await publishSite(h.send, siteId);
  const insert = h.sqlite.prepare("INSERT INTO managed_site_redirects (site_id, locale, from_path, to_path) VALUES (?, 'ja', ?, '/')");
  for (let index = 0; index < 500; index += 1) insert.run(siteId, `/old-${index}`);
  const { version } = await body(await cli("GET", `pages.read/${page.pageId}?locale=ja`), 200);
  const change = { action: "update", target: { siteId, pageId: page.pageId, locale: "ja" }, title: "About", path: "/company" };
  assert.deepEqual(await body(await cli("POST", "pages.change", { expectedVersion: version, change }), 422),
    { error: "validation_failed", field: "path", reason: "転送一覧が上限の 500 件を超えます。不要な転送を消してから URL を変えてください。" });
  // GUI の管理用 route は今の応答のまま。
  assert.deepEqual(await body(await gui("POST", "/page-changes", { expectedVersion: version, change }), 422), { error: "invalid_redirects" });
  assert.equal((await body(await cli("GET", "pages.catalog"), 200)).pages.find(({ pageId }) => pageId === page.pageId).path, "/about");
});

testWithD1("Static publication serves immutable HTML and applies noindex to the verification host", async (t) => {
  const h = await fixture(t, { cms: true });
  const created = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Static fixture", slug: "static-fixture", locale: "ja" }), 201);
  const api = `/api/projects/${created.projectId}/sites/${created.siteId}/editor`;
  const draft = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/home`), 200);
  const linkedDocument = structuredClone(draft.document);
  linkedDocument.body[0].children.push({ type: "element", id: "about-link", tag: "a", attrs: { href: "/about" }, children: [{ type: "text", text: "About" }] });
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${api}/home/draft`, { expectedVersion: draft.version, document: linkedDocument }), 200);
  const firstPublication = await publishSite(h.send, created.siteId);
  const publicationTarget = { siteName: "Static fixture", publicBaseUrl: `${PUBLIC_ORIGIN}/s/static-fixture` };
  assert.deepEqual(firstPublication.publicationTarget, publicationTarget);

  const state = h.sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(created.siteId);
  assert.match(state.version, /^[0-9a-f]{64}$/u);
  assert.equal(state.manifest_key, `managed-sites/${created.siteId}/manifests/${state.version}.json`);
  const publication = h.sqlite.prepare(`SELECT path, artifact_key, artifact_digest, manifest_key, content_type, content_security_policy
    FROM managed_page_publications WHERE site_id = ? AND page_id = 'home'`).get(created.siteId);
  assert.equal(publication.path, "/");
  assert.equal(publication.manifest_key, state.manifest_key);
  assert.equal(publication.artifact_key, `managed-sites/${created.siteId}/artifacts/${publication.artifact_digest}.html`);
  assert.equal(publication.content_type, "text/html; charset=utf-8");
  assert.ok(h.objects.has(publication.artifact_key));
  const manifest = JSON.parse(h.objects.get(state.manifest_key));
  assert.deepEqual(manifest.discoveryFiles.map(({ path }) => path).sort(), ["/llms.txt", "/robots.txt", "/sitemap.xml"]);
  assert.equal(Object.hasOwn(manifest.routes[0], "text"), false);
  assert.equal(Object.hasOwn(manifest.routes[0], "textArtifactKey"), false);
  for (const file of manifest.discoveryFiles) assert.ok(h.objects.has(file.artifactKey));
  assert.match(h.objects.get(publication.artifact_key), /href="\/s\/static-fixture\/about"/u);

  const previewUrl = "https://preview.sites.example/s/static-fixture/";
  const preview = await publishedSiteRequest(new Request(previewUrl), h.env);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(preview.headers.get("ETag"), `"${publication.artifact_digest}"`);
  assert.equal(preview.headers.get("Content-Security-Policy"), publication.content_security_policy);
  assert.match(await preview.text(), /<title>Static fixture<\/title>/u);
  const originalDb = h.env.DB, queries = [], objectReads = [];
  const originalGet = h.env.CMS_OBJECTS.get.bind(h.env.CMS_OBJECTS);
  h.env.CMS_OBJECTS.get = async (key) => { objectReads.push(key); return originalGet(key); };
  h.env.DB = { prepare(query) { queries.push(query); return originalDb.prepare(query); }, batch: (...args) => originalDb.batch(...args) };
  const firstCachedDelivery = await publishedSiteRequest(new Request(previewUrl), h.env);
  assert.equal(firstCachedDelivery.status, 200);
  assert.equal(queries.length, 2);
  assert.ok(queries.every((query) => !/managed_page_publications|managed_page_versions|managed_pages/iu.test(query)));
  assert.equal(objectReads.filter((key) => key === state.manifest_key).length, 1);
  queries.length = 0;
  const secondCachedDelivery = await publishedSiteRequest(new Request(previewUrl), h.env);
  assert.equal(secondCachedDelivery.status, 200);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /project\.archived_at IS NULL/u);
  assert.equal(objectReads.filter((key) => key === state.manifest_key).length, 1);
  h.env.DB = originalDb;
  h.env.CMS_OBJECTS.get = originalGet;
  const previewRobots = await publishedSiteRequest(new Request("https://preview.sites.example/s/static-fixture/robots.txt"), h.env);
  assert.equal(previewRobots.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const previewRobotsBody = await previewRobots.text();
  assert.match(previewRobotsBody, /Allow: \/\n/u);
  assert.doesNotMatch(previewRobotsBody, /Disallow:/u);
  const previewSitemap = await publishedSiteRequest(new Request("https://preview.sites.example/s/static-fixture/sitemap.xml"), h.env);
  const previewSitemapBody = await previewSitemap.text();
  assert.match(previewSitemapBody, /<urlset/u);
  assert.doesNotMatch(previewSitemapBody, /preview\.sites\.example/u);
  const publicSitemap = await publishedSiteRequest(new Request("https://sites.example/s/static-fixture/sitemap.xml"), h.env);
  assert.equal(publicSitemap.status, 200);
  assert.match(await publicSitemap.text(), /https:\/\/sites\.example\/s\/static-fixture\//u);
  assert.match(await (await publishedSiteRequest(new Request("https://sites.example/s/static-fixture/llms.txt"), h.env)).text(), /# Static fixture/u);
  assert.equal((await publishedSiteRequest(new Request("https://sites.example/s/static-fixture/llms-full.txt"), h.env)).status, 404);
  h.sqlite.prepare("INSERT INTO managed_site_hosts (hostname, path_prefix, site_id, noindex) VALUES (?, '', ?, 1)")
    .run("private.sites.example", created.siteId);
  for (const path of ["/sitemap.xml", "/llms.txt"]) {
    const hiddenDiscovery = await publishedSiteRequest(new Request(`https://private.sites.example${path}`), h.env);
    assert.equal(hiddenDiscovery.status, 200);
    assert.equal(hiddenDiscovery.headers.get("X-Robots-Tag"), "noindex, nofollow");
    const body = await hiddenDiscovery.text();
    const etag = hiddenDiscovery.headers.get("ETag");
    assert.ok(etag);
    assert.doesNotMatch(body, /sites\.example|Static fixture|About/u, "a noindex host must not disclose URL or page text");
    assert.equal(etag, `"${createHash("sha256").update(body).digest("hex")}"`);
    assert.equal((await publishedSiteRequest(new Request(`https://private.sites.example${path}`, {
      headers: { "If-None-Match": etag }
    }), h.env)).status, 304);
  }
  const privateRobots = await publishedSiteRequest(new Request("https://private.sites.example/robots.txt"), h.env);
  assert.equal(privateRobots.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const privateRobotsBody = await privateRobots.text();
  const privateRobotsEtag = privateRobots.headers.get("ETag");
  assert.ok(privateRobotsEtag);
  assert.equal(privateRobotsEtag, `"${createHash("sha256").update(privateRobotsBody).digest("hex")}"`);
  assert.match(privateRobotsBody, /Allow: \/\n/u);
  assert.doesNotMatch(privateRobotsBody, /Disallow:/u);
  assert.equal((await publishedSiteRequest(new Request("https://private.sites.example/robots.txt", {
    headers: { "If-None-Match": privateRobotsEtag }
  }), h.env)).status, 304);
  // `/` prefix uses the same root route as an empty prefix and never redirects to `//`.
  h.sqlite.prepare("UPDATE managed_site_hosts SET path_prefix = '/' WHERE hostname = ? AND site_id = ? AND noindex = 1")
    .run("preview.sites.example", created.siteId);
  const rootPreview = await publishedSiteRequest(new Request("https://preview.sites.example/", { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal(rootPreview.status, 200);
  assert.match(await rootPreview.text(), /<title>Static fixture<\/title>/u);
  h.sqlite.prepare("UPDATE managed_site_hosts SET path_prefix = ? WHERE hostname = ? AND site_id = ? AND noindex = 1")
    .run(`/s/static-fixture`, "preview.sites.example", created.siteId);

  const notModified = await publishedSiteRequest(new Request(previewUrl, { headers: { "Cache-Control": "no-cache", "If-None-Match": `"${publication.artifact_digest}"` } }), h.env);
  assert.equal(notModified.status, 304);
  assert.equal(notModified.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const head = await publishedSiteRequest(new Request(previewUrl, { method: "HEAD", headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  const publicResponse = await publishedSiteRequest(new Request("https://sites.example/s/static-fixture/", { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal(publicResponse.status, 200);
  assert.equal(publicResponse.headers.get("X-Robots-Tag"), null);

  const create = { action: "create", siteId: created.siteId, locale: "ja", title: "About", path: "/about" };
  const createdPage = await pageChange((method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, api + suffix, input), create);
  const aboutTarget = { siteId: created.siteId, pageId: createdPage.page.pageId, locale: "ja" };
  await publishSite(h.send, created.siteId);
  const aboutReleaseId = h.sqlite.prepare("SELECT version FROM managed_site_publication_state WHERE site_id = ?").get(created.siteId).version;
  const aboutResponse = await publishedSiteRequest(new Request("https://preview.sites.example/s/static-fixture/about"), h.env);
  assert.equal(aboutResponse.status, 200);
  assert.equal(aboutResponse.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.match(await aboutResponse.text(), /<title>About<\/title>/u);

  const move = { action: "update", target: aboutTarget, title: "About", path: "/about-us" };
  await pageChange((method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, api + suffix, input), move);
  assert.equal((await publishedSiteRequest(new Request("https://preview.sites.example/s/static-fixture/about", { headers: { "Cache-Control": "no-cache" } }), h.env)).status, 200,
    "moving a page is a draft until the site is published");
  await publishSite(h.send, created.siteId);
  const oldAbout = await publishedSiteRequest(new Request("https://preview.sites.example/s/static-fixture/about", { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal(oldAbout.status, 301, "publishing a moved page updates the static route and redirect together");
  assert.equal(oldAbout.headers.get("Location"), "https://preview.sites.example/s/static-fixture/about-us");
  assert.equal((await publishedSiteRequest(new Request("https://preview.sites.example/s/static-fixture/about-us", { headers: { "Cache-Control": "no-cache" } }), h.env)).status, 200);

  const makePrivate = { action: "visibility", target: aboutTarget, visibility: "private" };
  await pageChange((method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, api + suffix, input), makePrivate);
  await publishSite(h.send, created.siteId);
  assert.equal((await publishedSiteRequest(new Request("https://preview.sites.example/s/static-fixture/about-us", { headers: { "Cache-Control": "no-cache" } }), h.env)).status, 404);
  const latestState = h.sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(created.siteId);
  const latest = JSON.parse(h.objects.get(latestState.manifest_key));
  assert.deepEqual(latest.routes.map(({ pageId, locale }) => ({ pageId, locale })), [{ pageId: "home", locale: "ja" }]);
  const updatedSitemap = await publishedSiteRequest(new Request("https://sites.example/s/static-fixture/sitemap.xml", { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal(updatedSitemap.status, 200);
  assert.doesNotMatch(await updatedSitemap.text(), /\/about/u);

  const history = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/publication-history`), 200);
  assert.equal(history.currentReleaseId, latestState.version);
  assert.ok(history.releases.some(({ releaseId }) => releaseId === aboutReleaseId));
  const rollback = await body(await h.send(MANAGEMENT_ORIGIN, "POST", `${api}/rollback`, {
    expectedVersion: latestState.version, releaseId: aboutReleaseId
  }), 200);
  assert.deepEqual(rollback, { status: "rolled_back", releaseId: aboutReleaseId, publicationTarget });
  const rolledBackState = h.sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(created.siteId);
  const aboutManifestKey = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_history WHERE site_id = ? AND release_id = ?")
    .get(created.siteId, aboutReleaseId).manifest_key;
  assert.notEqual(rolledBackState.version, latestState.version);
  assert.notEqual(rolledBackState.version, aboutReleaseId);
  assert.equal(rolledBackState.manifest_key, aboutManifestKey);
  const restoredHistory = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/publication-history`), 200);
  assert.equal(restoredHistory.currentReleaseId, rolledBackState.version);
  assert.ok(restoredHistory.releases.some(({ releaseId, current }) => releaseId === rolledBackState.version && current));
  assert.equal((await publishedSiteRequest(new Request("https://preview.sites.example/s/static-fixture/about", { headers: { "Cache-Control": "no-cache" } }), h.env)).status, 200);
  assert.equal((await publishedSiteRequest(new Request("https://preview.sites.example/s/static-fixture/about-us", { headers: { "Cache-Control": "no-cache" } }), h.env)).status, 404);
  const restoredSitemap = await publishedSiteRequest(new Request("https://sites.example/s/static-fixture/sitemap.xml", { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.match(await restoredSitemap.text(), /\/about/u);

  const addContact = { action: "create", siteId: created.siteId, locale: "ja", title: "Contact", path: "/contact" };
  await pageChange((method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, api + suffix, input), addContact);
  // 復元した公開版と下書きの違い（About を非公開にした変更）は、未公開の変更に残り、次のサイトの公開で出る。
  const afterRollback = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `/api/edit/v1/sites/${created.siteId}/operations/site.publication-changes`), 200);
  assert.deepEqual(afterRollback.changes.filter(({ kind }) => kind === "page").map(({ title, reason }) => [title, reason]).sort(),
    [["About", "visibility"], ["Contact", "new"]]);
  await publishSite(h.send, created.siteId);
  const refreshedState = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(created.siteId);
  const refreshedManifest = JSON.parse(h.objects.get(refreshedState.manifest_key));
  assert.deepEqual(refreshedManifest.routes.map(({ path }) => path).sort(), ["/", "/contact"]);
  const refreshedSitemap = await publishedSiteRequest(new Request("https://sites.example/s/static-fixture/sitemap.xml", { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal(refreshedSitemap.status, 200);
  const refreshedSitemapBody = await refreshedSitemap.text();
  assert.match(refreshedSitemapBody, /\/contact/u);
  assert.doesNotMatch(refreshedSitemapBody, /\/about/u);

  const unknown = await publishedSiteRequest(new Request("https://preview.sites.example/s/static-fixture/missing"), h.env);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const rootRedirect = await publishedSiteRequest(new Request("https://preview.sites.example/s/static-fixture"), h.env);
  assert.equal(rootRedirect.status, 301);
  assert.equal(rootRedirect.headers.get("Location"), "https://preview.sites.example/s/static-fixture/");

  const redirects = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/redirects`), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${api}/redirects`, {
    expectedVersion: redirects.version, redirects: [{ locale: "ja", fromPath: "/old-home", toPath: "/" }]
  }), 200);
  assert.equal((await publishedSiteRequest(new Request("https://sites.example/s/static-fixture/old-home", { headers: { "Cache-Control": "no-cache" } }), h.env)).status, 404,
    "a saved redirect is a draft until the site is published");
  await publishSite(h.send, created.siteId);
  const storedRedirect = await publishedSiteRequest(new Request("https://sites.example/s/static-fixture/old-home?ref=legacy"), h.env);
  assert.equal(storedRedirect.status, 301);
  assert.equal(storedRedirect.headers.get("Location"), "https://sites.example/s/static-fixture/?ref=legacy");
  assert.equal(rootRedirect.headers.get("X-Robots-Tag"), "noindex, nofollow");
  h.faults.artifact = true;
  const unavailablePage = await publishedSiteRequest(new Request(previewUrl), h.env);
  assert.equal(unavailablePage.status, 503);
  assert.equal(unavailablePage.headers.get("X-Robots-Tag"), "noindex, nofollow");
});

testWithD1("saving redirects is a draft, and the site publication publishes them on the published base URL and records the switch once", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Redirect base", slug: "redirect-base", locale: "ja" }), 201);
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const pointer = () => h.sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId);
  const readManifest = () => JSON.parse(h.objects.get(pointer().manifest_key));
  const changes = async () => body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
  const saveRedirects = async (redirects) => {
    const current = await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor + "/redirects"), 200);
    return body(await h.send(MANAGEMENT_ORIGIN, "PUT", editor + "/redirects", { expectedVersion: current.version, redirects }), 200);
  };
  await publishSite(h.send, site.siteId);
  assert.equal(readManifest().publicBaseUrl, `${PUBLIC_ORIGIN}/s/redirect-base`);
  assert.deepEqual((await changes()).changes, []);

  const before = pointer();
  const saved = await saveRedirects([{ locale: "ja", fromPath: "/old-home", toPath: "/" }]);
  assert.deepEqual(pointer(), before, "saving redirects does not switch the published manifest");
  assert.deepEqual(readManifest().redirects ?? [], []);
  assert.deepEqual((await changes()).changes, [{ kind: "shared", id: "redirects", label: "転送", appliesToAllPages: true }]);
  await publishSite(h.send, site.siteId);
  const after = pointer();
  assert.notEqual(after.version, before.version);
  assert.equal(readManifest().publicBaseUrl, `${PUBLIC_ORIGIN}/s/redirect-base`);
  assert.deepEqual(readManifest().redirects, [{ locale: "ja", fromPath: "/old-home", toPath: "/" }]);
  assert.equal(readManifest().redirectVersion, saved.version, "the manifest records the published redirect list");
  assert.deepEqual((await changes()).changes, []);
  const history = h.sqlite.prepare("SELECT changed_paths_json, actor_name FROM managed_site_publication_history WHERE site_id = ? AND release_id = ?")
    .all(site.siteId, after.version);
  assert.equal(history.length, 1);
  assert.ok(JSON.parse(history[0].changed_paths_json).includes("/old-home"));
  assert.ok(history[0].actor_name);

  // 独自ドメインの接続はすぐ効き、HTML の基点は次のサイトの公開で変わる。転送の公開もその基点に出す。
  const domain = "redirect-base.example.test";
  await setFixturePublicDomain(h, site, domain, false);
  assert.equal(readManifest().publicBaseUrl, `${PUBLIC_ORIGIN}/s/redirect-base`);
  assert.equal((await h.fetch(`https://${domain}/`)).status, 200, "the domain serves the published site right away");
  await publishSite(h.send, site.siteId);
  assert.equal(readManifest().publicBaseUrl, `https://${domain}`);
  await saveRedirects([]);
  assert.deepEqual(readManifest().redirects, [{ locale: "ja", fromPath: "/old-home", toPath: "/" }]);
  await publishSite(h.send, site.siteId);
  assert.equal(readManifest().publicBaseUrl, `https://${domain}`);
  assert.deepEqual(readManifest().redirects ?? [], []);
});

testWithD1("static publication keeps the previous pointer when membership expires after rendering starts", async (t) => {
  const h = await fixture(t, { cms: true });
  const created = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "CAS fixture", slug: "cas-fixture", locale: "ja" }), 201);
  const api = `/api/projects/${created.projectId}/sites/${created.siteId}/editor`;
  assert.ok(api);
  const operations = `/api/edit/v1/sites/${created.siteId}/operations/`;
  const { version } = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
  h.faults.revokeOwnerBeforePublishCommit = { projectId: created.projectId, subject: OWNER };
  const publish = () => h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: version });
  assert.deepEqual(await body(await publish(), 409), { error: "version_conflict" });
  const state = h.sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(created.siteId);
  assert.equal(state.version, "initial");
  assert.equal(state.manifest_key, null);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_page_publications WHERE site_id = ?").get(created.siteId).count, 0);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_site_audit WHERE action = 'page.published' AND site_id = ?").get(created.siteId).count, 0);
  h.sqlite.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name, email) VALUES (?, ?, 'owner', 'Fixture owner', 'owner@example.test')")
    .run(created.projectId, OWNER);
  await body(await publish(), 200);
});

testWithD1("Studio publish fences expired CLI delegation inside the mutation", async (t) => {
  const h = await fixture(t);
  const { projectId, siteId } = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Grant fixture", slug: "grant-fixture", locale: "ja" }), 201);
  const { version } = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `/api/edit/v1/sites/${siteId}/operations/site.publication-changes`), 200);
  h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject, expires_at)
    VALUES (?, ?, ?, 'pages.publish', ?, unixepoch() + 600)`).run(SERVICE_CLIENT, projectId, siteId, OWNER);
  h.faults.revokePublishGrant = true;
  const request = () => h.send(MANAGEMENT_ORIGIN, "POST", `/api/edit/v1/sites/${siteId}/operations/site.publish`,
    { expectedVersion: version }, { cli: true, service: true, token: h.serviceToken });
  assert.deepEqual(await body(await request(), 409), { error: "version_conflict" });
  assert.equal((await request()).status, 403);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_page_publications WHERE site_id = ?").get(siteId).count, 0);
});

testWithD1("Kamakura machine editing enforces current site grants for discovery, read, save and publish", async (t) => {
  const h = await fixture(t);
  const projectId = "project-kamakura", siteId = "kamakura";
  const endpoint = `/api/edit/v1/sites/${siteId}`;
  const service = { cli: true, service: true, token: h.serviceToken };
  const send = (method, path, input, options = service) => h.send(MANAGEMENT_ORIGIN, method, endpoint + path, input, options);
  const read = "/operations/pages.read/home?locale=ja";
  const save = "/operations/pages.save/home?locale=ja";
  const plan = "/operations/pages.release-plan/home?locale=ja";
  const release = "/operations/pages.release/home?locale=ja";
  const secret = Buffer.alloc(32, 41);
  h.env.KAMAKURA_STUDIO_BRIDGE_SECRET = secret.toString("base64url");
  const calls = [];
  h.env.KAMAKURA_SITE.fetch = async (request) => {
    const url = new URL(request.url);
    const [header, payload, signature] = request.headers.get("Authorization").slice("Bearer ".length).split(".");
    assert.equal(signature, createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url"));
    const claims = JSON.parse(Buffer.from(payload, "base64url"));
    assert.equal(claims.iss, "niho-web-studio-edit");
    assert.equal(claims.sub, `studio-cli:${SERVICE_CLIENT}`);
    assert.equal(claims.exp - claims.iat, 60);
    assert.equal(request.headers.has("Cf-Access-Jwt-Assertion"), false);
    assert.equal(request.headers.has("CF-Access-Client-Secret"), false);
    const input = request.method === "GET" ? null : await request.json();
    calls.push({ path: url.pathname + url.search, method: request.method, scope: claims.scope, input });
    if (url.pathname.endsWith("/capabilities")) {
      const ids = new Set(["pages.read", "pages.save", "pages.release-plan", "pages.release", "assets.list"]);
      return Response.json({ apiVersion: "v1", siteId, operations: EDITING_OPERATIONS.filter(({ id }) => ids.has(id)) });
    }
    if (url.pathname.endsWith("pages.release/home")) {
      return input.expectedVersion === "draft-v2"
        ? Response.json({ status: "released", operationId: input.operationId, version: "published-v2" })
        : Response.json({ error: "version_conflict" }, { status: 409 });
    }
    return Response.json({ forwarded: true });
  };

  await body(await send("GET", read, undefined, { auth: false }), 401);
  await body(await send("GET", "/capabilities"), 403);
  await body(await send("GET", read), 403);
  assert.equal(calls.length, 0);

  const addMember = h.sqlite.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name, email) VALUES (?, ?, 'owner', ?, ?)");
  addMember.run(projectId, OWNER, "Fixture owner", "owner@example.test");
  addMember.run(projectId, OTHER, "Other owner", "other@example.test");
  const addGrant = h.sqlite.prepare(`INSERT INTO studio_cli_grants
    (client_id, project_id, site_id, capability, delegated_by_subject, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, unixepoch() - 600, unixepoch() + ?)`);
  addGrant.run(SERVICE_CLIENT, projectId, siteId, "pages.read", OWNER, 600);
  addGrant.run(SERVICE_CLIENT, projectId, siteId, "pages.edit", OWNER, -1);
  const discovery = await body(await send("GET", "/capabilities"), 200);
  assert.deepEqual(discovery.operations.map(({ id }) => id), ["pages.read"]);
  assert.deepEqual(calls[0].scope, ["pages.read"]);
  assert.deepEqual(await body(await send("GET", read), 200), { forwarded: true });
  await body(await send("POST", read), 405);
  await body(await send("GET", "/operations/assets.list"), 404);
  await body(await send("GET", "/operations/pages.read/home?locale=ja&upstream=other"), 404);
  await body(await send("PUT", save, { expectedVersion: "draft-v1" }), 403);
  await body(await send("POST", plan, { expectedVersion: "draft-v1" }), 403);
  assert.equal(calls.length, 2);

  h.sqlite.prepare("DELETE FROM studio_cli_grants WHERE capability = 'pages.edit'").run();
  addGrant.run(SERVICE_CLIENT, projectId, siteId, "pages.edit", OWNER, 600);
  addGrant.run(SERVICE_CLIENT, projectId, siteId, "pages.publish", OWNER, 600);
  const saveInput = { expectedVersion: "draft-v1", document: { fixture: true } };
  const planInput = { expectedVersion: "draft-v2", action: "publish" };
  const releaseInput = { ...planInput, confirmationToken: "fixture-confirmation", operationId: crypto.randomUUID() };
  await body(await send("PUT", save, saveInput), 200);
  await body(await send("POST", plan, planInput), 200);
  assert.deepEqual(await body(await send("POST", release, releaseInput), 200), {
    status: "released", operationId: releaseInput.operationId, version: "published-v2"
  });
  assert.deepEqual(calls.slice(2), [
    { path: endpoint + save, method: "PUT", scope: ["pages.edit"], input: saveInput },
    { path: endpoint + plan, method: "POST", scope: ["pages.publish"], input: planInput },
    { path: endpoint + release, method: "POST", scope: ["pages.publish"], input: releaseInput },
  ]);
  const stale = { ...releaseInput, expectedVersion: "draft-v1" };
  assert.deepEqual(await body(await send("POST", release, stale), 409), { error: "version_conflict" });

  h.sqlite.prepare("UPDATE project_members SET role = 'editor' WHERE project_id = ? AND access_subject = ?").run(projectId, OWNER);
  await body(await send("GET", read), 403);
  await body(await send("POST", release, releaseInput), 403);
  assert.equal(calls.length, 6);
});

const CMS_OP_KEY = "X-Studio-Operation-Key";
const headers = (key = crypto.randomUUID()) => ({ [CMS_OP_KEY]: key });
async function cmsSite(h, slug) {
  return cmsAt(h, slug, await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "CMS Fixture", slug, locale: "ja" }), 201));
}
function cmsAt(h, slug, { projectId, siteId }) {
  const endpoint = `/api/projects/${projectId}/sites/${siteId}/cms/v2`;
  const post = (operation, values = {}, options = {}) => h.send(MANAGEMENT_ORIGIN, "POST", `${endpoint}/${operation}`, { siteId, ...values }, options);
  const read = (operation, values = {}, options = {}) => post(operation, values, options).then((result) => body(result, 200));
  const pub = (path) => h.send(PUBLIC_ORIGIN, "GET", `/s/${slug}/cms${path}`, undefined,
    { auth: false, headers: { "Cache-Control": "no-cache" } });
  const cli = (method, operation, values, options = {}) => h.send(MANAGEMENT_ORIGIN, method, `/api/edit/v1/sites/${siteId}/operations/${operation}`,
    values, { cli: true, ...options, headers: { "X-Studio-CMS-Version": "2", ...options.headers } });
  const pointer = () => h.sqlite.prepare("SELECT version FROM managed_site_publication_state WHERE site_id = ?").get(siteId).version;
  return { projectId, siteId, endpoint, post, read, pub, cli, pointer };
}

testWithD1("共有ライブプレビューはオーナーだけが発行・停止でき、現在のCMS下書きだけを非公開応答で表示する", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "live-preview-site");
  const origin = "https://draft.example.test", secret = "live-preview-test-secret-0123456789abcdef";
  h.env.LIVE_PREVIEW_ORIGIN = origin;
  h.env.LIVE_PREVIEW_SECRET = secret;
  h.sqlite.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name, email) VALUES (?, ?, 'editor', '編集者', 'editor@example.test')")
    .run(site.projectId, OTHER);
  const endpoint = `/api/edit/v1/sites/${site.siteId}`;
  const discovery = await body(await h.send(MANAGEMENT_ORIGIN, "GET", endpoint + "/capabilities"), 200);
  assert.ok(discovery.operations.some(({ id }) => id === "site.live-preview.read"));
  assert.ok(discovery.operations.some(({ id }) => id === "site.live-preview.issue"));
  const editorDiscovery = await body(await h.send(MANAGEMENT_ORIGIN, "GET", endpoint + "/capabilities", undefined, { token: h.otherToken }), 200);
  assert.ok(editorDiscovery.operations.some(({ id }) => id === "site.live-preview.read"));
  assert.ok(!editorDiscovery.operations.some(({ id }) => id === "site.live-preview.issue"));
  assert.ok(!editorDiscovery.operations.some(({ id }) => id === "site.live-preview.disable"));

  const schema = await site.read("cms.schema.read");
  const created = await createDraft(site, schema.schemaRevision);
  const draft = await saveDraft(site, created, "ライブプレビュー限定の記事", "live-only");
  assert.equal((await site.pub("/cms/posts/live-only")).status, 404, "この項目はまだ未公開");

  const scriptSource = "document.body.dataset.preview = 'ready';\n";
  const scriptSha = createHash("sha256").update(scriptSource).digest("hex");
  const uploaded = await body(await h.fetch(`${MANAGEMENT_ORIGIN}/api/projects/${site.projectId}/sites/${site.siteId}/editor/site-scripts`, {
    method: "POST", headers: { "Cf-Access-Jwt-Assertion": h.ownerToken, "Content-Type": "text/javascript; charset=utf-8",
      "Origin": MANAGEMENT_ORIGIN, "Sec-Fetch-Site": "same-origin" }, body: scriptSource
  }), 200);
  const stylesPath = endpoint + "/operations/site.styles";
  const styles = await body(await h.send(MANAGEMENT_ORIGIN, "GET", stylesPath + ".read"), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", stylesPath + ".edit", { expectedVersion: styles.draft.version,
    edits: [{ type: "scripts", value: [{ name: "preview", ...uploaded }] }] }), 200);

  const issuePath = endpoint + "/operations/site.live-preview.issue";
  const issued = await body(await h.send(MANAGEMENT_ORIGIN, "POST", issuePath, { expectedVersion: 0 }), 200);
  assert.equal(issued.status, "issued");
  assert.equal(issued.version, 1);
  const initialUrl = new URL(issued.url);
  assert.equal(initialUrl.origin, origin);
  assert.equal(initialUrl.pathname, "/live/live-preview-site/");
  assert.match(initialUrl.search, /^\?token=[A-Za-z0-9_-]{22}$/u);

  const readPath = endpoint + "/operations/site.live-preview.read";
  const editorRead = await body(await h.send(MANAGEMENT_ORIGIN, "GET", readPath, undefined, { token: h.otherToken }), 200);
  assert.equal(editorRead.url, issued.url, "編集者は共有 URL を読み取れる");
  const initialArticle = initialUrl.pathname + "cms/posts/live-only" + initialUrl.search;
  const handoff = await h.send(origin, "GET", initialArticle, undefined, { auth: false, headers: { "CF-Connecting-IP": "192.0.2.8" } });
  assert.equal(handoff.status, 302);
  assert.equal(new URL(handoff.headers.get("Location")).search, "", "リダイレクト先は clean URL");
  const cookie = handoff.headers.get("Set-Cookie").split(";", 1)[0];
  assert.match(handoff.headers.get("Set-Cookie"), /HttpOnly; Secure; SameSite=Strict/u);
  const cleanArticle = new URL(handoff.headers.get("Location")).pathname;
  const live = await h.send(origin, "GET", cleanArticle, undefined, { auth: false, headers: { Cookie: cookie, "CF-Connecting-IP": "192.0.2.8" } });
  assert.equal(live.status, 200);
  assert.equal(live.headers.get("Cache-Control"), "private, no-store");
  assert.equal(live.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(live.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.match(live.headers.get("Content-Security-Policy"), /script-src 'none'/u);
  const html = await live.text();
  assert.match(html, /ライブプレビュー限定の記事/u);
  assert.doesNotMatch(html, /<script\b/u);
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/u);
  assert.doesNotMatch(html, /rel="canonical"|hreflang=|application\/ld\+json|googletagmanager/u);
  h.queryLog.length = 0;
  const liveScript = await h.send(origin, "GET", `/live/live-preview-site/_niho/scripts/${scriptSha}.js`, undefined,
    { auth: false, headers: { Cookie: cookie, "CF-Connecting-IP": "192.0.2.8" } });
  assert.equal(liveScript.status, 404);
  assert.ok(!h.queryLog.some(({ query }) => query.includes("version.document_json") || query.includes("WITH host_paths")),
    "スクリプトの要求では、ページの source も CMS の route table も読まない");
  const head = await h.send(origin, "HEAD", cleanArticle, undefined, { auth: false, headers: { Cookie: cookie } });
  assert.equal(head.status, 200);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal(head.headers.get("Cache-Control"), "private, no-store");

  const reissued = await body(await h.send(MANAGEMENT_ORIGIN, "POST", issuePath, { expectedVersion: 1 }), 200);
  assert.equal(reissued.version, 2);
  assert.notEqual(reissued.url, issued.url);
  const invalidated = await h.send(origin, "GET", cleanArticle, undefined, { auth: false, headers: { Cookie: cookie, "CF-Connecting-IP": "192.0.2.8" } });
  const bad = new URL(reissued.url);
  bad.searchParams.set("token", "BBBBBBBBBBBBBBBBBBBBBB");
  const unknown = await h.send(origin, "GET", bad.pathname + "cms/posts/live-only" + bad.search, undefined,
    { auth: false, headers: { "CF-Connecting-IP": "192.0.2.8" } });
  assert.equal(invalidated.status, 404);
  const unknownBody = await unknown.text();
  assert.equal(await invalidated.text(), unknownBody, "無効なリンクと存在しないリンクは同じ404を返す");

  const reissuedArticle = new URL(reissued.url);
  const reissuedHandoff = await h.send(origin, "GET", reissuedArticle.pathname + "cms/posts/live-only" + reissuedArticle.search, undefined, { auth: false });
  assert.equal(reissuedHandoff.status, 302);
  const reissuedCookie = reissuedHandoff.headers.get("Set-Cookie").split(";", 1)[0];
  const reissuedCleanPath = new URL(reissuedHandoff.headers.get("Location")).pathname;
  assert.equal((await h.send(origin, "GET", reissuedCleanPath, undefined, { auth: false, headers: { Cookie: reissuedCookie } })).status, 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", endpoint + "/operations/site.live-preview.disable", { expectedVersion: 2 }), 200);
  const stopped = await h.send(origin, "GET", reissuedCleanPath, undefined, { auth: false, headers: { Cookie: reissuedCookie } });
  assert.equal(stopped.status, 404);
  assert.equal(await stopped.text(), unknownBody);
  assert.equal(draft.values.title, "ライブプレビュー限定の記事");

  h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject)
    VALUES (?, ?, ?, 'site.settings.write', ?)`).run(SERVICE_CLIENT, site.projectId, site.siteId, OWNER);
  const machine = { service: true, token: h.serviceToken };
  const machineIssued = await body(await site.cli("POST", "site.live-preview.issue", { expectedVersion: 3 }, machine), 200);
  assert.equal(machineIssued.version, 4);
  assert.equal(machineIssued.issuedBy, OWNER, "委任先 owner を監査主体にする");
  const machineDisabled = await body(await site.cli("POST", "site.live-preview.disable", { expectedVersion: 4 }, machine), 200);
  assert.equal(machineDisabled.version, 5);
});

testWithD1("custom-domain /live pages stay on the published route", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Live route", slug: "live-route", locale: "ja" }), 201);
  await setFixturePublicDomain(h, site, "live-route.example.test", false);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const created = await pageChange((method, path, input) => h.send(MANAGEMENT_ORIGIN, method, api + path, input),
    { action: "create", siteId: site.siteId, locale: "ja", title: "既存の live ページ", path: "/live/about" });
  await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/${created.page.pageId}`), 200);
  await publishSite(h.send, site.siteId);

  const response = await h.fetch("https://live-route.example.test/live/about", { headers: { "Cache-Control": "no-cache" } });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /<title>既存の live ページ<\/title>/u);
});

function cmsOperationsWithAssets(h, site, resolver) {
  const store = new CmsStore(h.env.DB, h.env.CMS_OBJECTS, resolver);
  const scope = { siteId: site.siteId, projectId: site.projectId, actor: { id: OWNER, cli: false } };
  const post = (operation, input = {}, options = {}) => managedCmsApi(new Request(`${MANAGEMENT_ORIGIN}${site.endpoint}/${operation}`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: MANAGEMENT_ORIGIN, "Sec-Fetch-Site": "same-origin", ...options.headers },
    body: JSON.stringify({ siteId: site.siteId, ...input })
  }), store, scope, operation, 2);
  /** 項目の公開（GUI の「公開する」と cms-publish）。日本語と、訳がそろっていれば英語を1回で出す（#528）。 */
  const publishItem = (item, operationId = crypto.randomUUID()) => {
    const route = `cms.publish-now/${item.collectionId}/${item.itemId}`;
    return managedCmsApi(new Request(`${MANAGEMENT_ORIGIN}/api/edit/v1/sites/${site.siteId}/operations/${route}`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: MANAGEMENT_ORIGIN, "Sec-Fetch-Site": "same-origin", "X-Studio-CMS-Version": "2" },
      body: JSON.stringify({ expectedVersion: item.revision, operationId })
    }), store, scope, route, 1);
  };
  return { store, post, publishItem, read: (operation, input, options) => post(operation, input, options).then((response) => body(response, 200)) };
}
const versioned = (draft) => ({
  collectionId: draft.collectionId, itemId: draft.itemId, locale: draft.locale,
  expectedRevision: draft.revision, contractVersion: 2, expectedSchemaRevision: draft.schemaRevision
});
const pin = ({ collectionId, itemId, revision }) => ({ collectionId, itemId, revision });
const values = (title, slug = "notice") => ({ title, slug, body: "<script>Fixture only</script>" });
async function createDraft(site, schemaRevision, options = {}) {
  return (await site.read("cms.items.create", { collectionId: "posts", contractVersion: 2, expectedSchemaRevision: schemaRevision },
    { headers: headers(), ...options })).item;
}
async function saveDraft(site, draft, title, slug) {
  return (await site.read("cms.items.save", { ...versioned(draft), values: values(title, slug) }, { headers: headers() })).item;
}
/** CMS の項目ごとの公開（CLI の cms-publish）。公開した項目の URL が変われば、前の URL からの転送を作る。 */
async function publishCmsItem(site, item) {
  return body(await site.cli("POST", `cms.publish-now/${item.collectionId}/${item.itemId}`,
    { expectedVersion: item.revision, operationId: crypto.randomUUID(), redirect: true }), 200);
}
async function releasePlan(site, schemaRevision, previous, items, at) {
  const current = await site.read("cms.release.current");
  const { plan } = await site.read("cms.release.plan", { schemaRevision, locale: "ja", routeTableRevision: current.routeTableRevision,
    expectedReleaseId: previous,
    items: items.map(pin), redirects: [], ...(at ? { at } : {}) });
  return { operationId: plan.operationId, confirmationToken: plan.confirmationToken };
}

testWithD1("Studio CMS stores and publishes 500 items while tombstones count toward capacity, and has no schedule", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "cms-capacity");
  const { schemaRevision } = await site.read("cms.schema.read");
  const drafts = [];
  for (let number = 1; number <= 500; number++) {
    const draft = await createDraft(site, schemaRevision);
    drafts.push(await saveDraft(site, draft, `Item ${number}`, `item-${number}`));
  }
  const createInput = { collectionId: "posts", contractVersion: 2, expectedSchemaRevision: schemaRevision };
  const createBeyondCapacity = () => site.post("cms.items.create", createInput, { headers: headers() });
  assert.deepEqual(await body(await createBeyondCapacity(), 409), { error: "quota_exceeded" });
  await site.read("cms.items.remove", versioned(drafts[0]), { headers: headers() });
  assert.deepEqual(await body(await createBeyondCapacity(), 409), { error: "quota_exceeded" });
  await site.read("cms.items.restore", versioned(drafts[0]), { headers: headers() });

  const { routeTableRevision } = await site.read("cms.release.current");
  const input = { schemaRevision, locale: "ja", routeTableRevision, expectedReleaseId: null, items: drafts.map(pin), redirects: [] };
  const extra = { collectionId: "posts", itemId: "extra-item", revision: "extra-revision" };
  assert.deepEqual(await body(await site.post("cms.release.plan", { ...input, items: [...input.items, extra] }), 400),
    { error: "invalid_request" });
  const redirects = Array.from({ length: 25_001 }, (_, index) => ({ from: `/cms/old-item-${index}`, to: "/cms/posts/item-1" }));
  assert.deepEqual(await body(await site.post("cms.release.plan", { ...input, redirects }), 400), { error: "invalid_request" });

  const publish = await releasePlan(site, schemaRevision, null, drafts);
  const { result: { releaseId } } = await site.read("cms.release.apply", publish);
  // The publish request delivers its own release at full capacity, like a page publication; Cron is not needed (#678).
  const delivered = await site.read("cms.release.status", { operationId: publish.operationId });
  assert.equal(delivered.delivery.state, "delivered", JSON.stringify(delivered));
  assert.deepEqual((await site.read("cms.release.current")).snapshot.items.map(pin), drafts.map(pin));
  assert.match(await (await site.pub("/posts/item-500")).text(), /Item 500/u);

  // 予約公開は無い（#528）。日時を付けた計画と予約の操作は、理由付きで断る。
  const future = new Date(Date.now() + 120_000).toISOString();
  const current = await site.read("cms.release.current");
  const scheduled = await body(await site.post("cms.release.plan", { ...input, routeTableRevision: current.routeTableRevision,
    expectedReleaseId: releaseId, at: future }), 410);
  assert.equal(scheduled.error, "operation_removed");
  assert.match(scheduled.reason, /予約公開は無くなりました/u);
  for (const operation of ["cms.schedule.create", "cms.schedule.status", "cms.schedule.cancel"]) {
    assert.equal((await body(await site.post(operation, { scheduleId: "schedule_old" }, { headers: headers() }), 410)).error, "operation_removed");
  }
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_cms_releases WHERE site_id = ?").get(site.siteId).count, 1);
  assert.equal((await site.read("cms.release.current")).snapshot.releaseId, releaseId);
});

testWithD1("Studio CMS accepts large redirect plans and caps redirects at 25,000", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "cms-redirect-capacity");
  const { schemaRevision } = await site.read("cms.schema.read");
  const draft = await createDraft(site, schemaRevision);
  const item = await saveDraft(site, draft, "Redirect fixture", "redirect-fixture");
  const initialPlan = await releasePlan(site, schemaRevision, null, [item]);
  await site.read("cms.release.apply", initialPlan);

  const current = await site.read("cms.release.current");
  const redirects = Array.from({ length: 2_500 }, (_, index) => ({ from: `/cms/old-${index}`, to: "/cms/posts/redirect-fixture" }));
  const input = { schemaRevision, locale: "ja", routeTableRevision: current.routeTableRevision,
    expectedReleaseId: current.snapshot.releaseId, items: [pin(item)], redirects };
  assert.ok(new TextEncoder().encode(JSON.stringify({ siteId: site.siteId, ...input })).byteLength > 64 * 1024);
  const { plan } = await site.read("cms.release.plan", input);
  assert.equal(plan.candidate.snapshot.redirects.length, redirects.length);
  await site.read("cms.release.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken });
  assert.equal((await site.read("cms.release.status", { operationId: plan.operationId })).delivery.state, "delivered");
  assert.equal((await site.read("cms.release.current")).snapshot.redirects.length, redirects.length);

  const tooMany = Array.from({ length: 25_001 }, (_, index) => ({ from: `/cms/overflow-${index}`, to: "/cms/posts/redirect-fixture" }));
  assert.deepEqual(await body(await site.post("cms.release.plan", { ...input, redirects: tooMany }, { headers: headers() }), 400),
    { error: "invalid_request" });
});

testWithD1("Studio CMS accepts migration-sized draft saves and enforces operation-specific byte limits", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "cms-save-size");
  const { schemaRevision } = await site.read("cms.schema.read");
  const draft = await createDraft(site, schemaRevision);
  const scope = { siteId: site.siteId };
  const postJson = (operation, json) => h.fetch(`${MANAGEMENT_ORIGIN}${site.endpoint}/${operation}`, {
    method: "POST", body: json, headers: {
      "Content-Type": "application/json", Origin: MANAGEMENT_ORIGIN, "Sec-Fetch-Site": "same-origin",
      "Cf-Access-Jwt-Assertion": h.ownerToken, ...headers()
    }
  });
  const saveInput = (item, itemValues) => ({ ...scope, ...versioned(item), values: itemValues });
  const migrationValues = { ...values("Larger article"), body: "" };
  const bodyBytes = 65_532 - Buffer.byteLength(JSON.stringify(migrationValues));
  migrationValues.body = "あ".repeat(Math.floor(bodyBytes / 3)) + "a".repeat(bodyBytes % 3);
  assert.equal(Buffer.byteLength(JSON.stringify(migrationValues)), 65_532);
  const migrationInput = saveInput(draft, migrationValues);
  assert.ok(Buffer.byteLength(JSON.stringify(migrationInput)) > 64 * 1024);
  const cliPath = `/api/edit/v2/sites/${site.siteId}/operations/cms.items.save`;
  const { item: saved } = await body(await h.send(MANAGEMENT_ORIGIN, "POST", cliPath, migrationInput, { cli: true, headers: headers() }), 200);
  assert.deepEqual(saved.values, migrationValues);

  const smallSave = JSON.stringify(saveInput(saved, values("Within limit")));
  const paddedSave = smallSave.padEnd(128 * 1024, " ");
  assert.deepEqual(await body(await postJson("cms.items.save", `${paddedSave} `), 400), { error: "invalid_request" });
  const { item: boundary } = await body(await postJson("cms.items.save", paddedSave), 200);
  assert.equal(boundary.values.title, "Within limit");

  const schemaRead = JSON.stringify(scope).padEnd(64 * 1024, " ");
  assert.deepEqual(await body(await postJson("cms.schema.read", `${schemaRead} `), 400), { error: "invalid_request" });
  assert.equal((await body(await postJson("cms.schema.read", schemaRead), 200)).schemaRevision, schemaRevision);
});

testWithD1("Studio CMS resolves migration URL assets only from the site's private manifest", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "cms-migration-assets");
  const schema = await site.read("cms.schema.read"), collection = schema.collections[0];
  const field = { fieldId: "migration.cover", key: "cover", label: "表紙", type: "image", placement: "main" };
  const migratedSchema = { ...schema, collections: [{ ...collection, fields: [...collection.fields, field] }] };
  const reference = { provider: "kamakura-source", id: `src_${"a".repeat(64)}` };
  const manifestKey = `sites/${site.siteId}/migration/legacy-assets.json`;
  h.objects.set(manifestKey, JSON.stringify({ formatVersion: 1, siteId: site.siteId, assets: [
    { reference, url: "https://images.example.test/cms/cover.webp", width: null, height: null, altText: "" }
  ] }));
  const store = new CmsStore(h.env.DB, h.env.CMS_OBJECTS);
  const item = { siteId: site.siteId, schemaRevision: schema.schemaRevision, collectionId: collection.id,
    itemId: "migration-item", locale: "ja", revision: "migration-revision", values: { "migration.cover": reference } };
  assert.deepEqual(await store.publicAssets(migratedSchema, [item]), [
    { reference, url: "https://images.example.test/cms/cover.webp", width: null, height: null, altText: "" }
  ]);

  const otherSite = { ...migratedSchema, siteId: `${site.siteId}-other` };
  const otherItem = { ...item, siteId: otherSite.siteId };
  assert.deepEqual(await store.publicAssets(otherSite, [otherItem]), []);
});

testWithD1("Studio CMS lists the draft cover from its configured field and resolves assets in the current site", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "cms-list-covers"), other = await cmsSite(h, "cms-list-covers-other");
  const upload = assetUploader(h);
  const own = (await body(await upload(site.siteId, pngBytes(320, 240)), 200)).asset;
  const foreign = (await body(await upload(other.siteId, pngBytes(640, 480)), 200)).asset;
  const migrated = { provider: "kamakura-source", id: `src_${"a".repeat(64)}` };
  const migratedUrl = "https://images.example.test/imported-cover.webp";
  const manifestKey = `sites/${site.siteId}/migration/legacy-assets.json`;
  h.objects.set(manifestKey, JSON.stringify({ formatVersion: 1, siteId: site.siteId, assets: [
    { reference: migrated, url: migratedUrl, width: null, height: null, altText: "" }
  ] }));

  const nextSchema = await site.read("cms.schema.read"), collection = nextSchema.collections[0];
  collection.imageField = "image.cover";
  collection.fields.push(
    { fieldId: "image.share", key: "share", label: "共有画像", type: "image", placement: "side" },
    { fieldId: "image.cover", key: "cover", label: "カバー画像", type: "image", placement: "main" }
  );
  const { routeTableRevision } = await site.read("cms.release.current");
  const { plan } = await site.read("cms.schema.plan", { expectedSchemaRevision: nextSchema.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], replacements: [], nextSchema });
  const { result: { schemaRevision } } = await site.read("cms.schema.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken });

  const endpoint = `/api/edit/v1/sites/${site.siteId}/operations`;
  const browserGet = (operation) => h.send(MANAGEMENT_ORIGIN, "GET", `${endpoint}/${operation}`).then((response) => body(response, 200));
  const save = async (name, cover) => {
    const draft = await createDraft(site, schemaRevision);
    const { item } = await site.read("cms.items.save", { ...versioned(draft), values: {
      ...values(name, name), "image.share": migratedUrl, "image.cover": cover
    } }, { headers: headers() });
    return item;
  };
  const importedDraft = await save("imported", migrated);
  const sameCoverDraft = await save("same-cover", migrated);
  const uploadedDraft = await save("uploaded", { provider: own.provider, id: own.id });
  const directDraft = await save("direct", "https://images.example.test/direct-cover.webp");
  const foreignDraft = await save("foreign", { provider: foreign.provider, id: foreign.id });
  const emptyDraft = await save("empty", null);

  const get = h.env.CMS_OBJECTS.get.bind(h.env.CMS_OBJECTS);
  let manifestReads = 0;
  t.mock.method(h.env.CMS_OBJECTS, "get", (...args) => {
    if (args[0] === manifestKey) manifestReads++;
    return get(...args);
  });
  const list = async () => new Map((await browserGet("cms.list/posts")).items.map(({ id, imageUrl }) => [id, imageUrl]));
  assert.deepEqual(await list(), new Map([
    [importedDraft.itemId, migratedUrl], [sameCoverDraft.itemId, migratedUrl], [uploadedDraft.itemId, own.thumbnailUrl],
    [directDraft.itemId, "https://images.example.test/direct-cover.webp"], [foreignDraft.itemId, null], [emptyDraft.itemId, null]
  ]));
  assert.equal(manifestReads, 1);

  const route = `cms.read/posts/${importedDraft.itemId}`;
  assert.equal((await browserGet(route)).item.imageUrl, migratedUrl);
  const { item: saved } = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${endpoint}/cms.save/posts/${importedDraft.itemId}`, {
    expectedVersion: importedDraft.revision, operationId: crypto.randomUUID(),
    values: { ...values("imported", "imported"), share: migratedUrl, cover: null }
  }, { headers: { "X-Studio-CMS-Version": "2" } }), 200);
  assert.equal(saved.imageUrl, null);
  assert.equal((await list()).get(importedDraft.itemId), null);
});

testWithD1("CMS localization uses the schema pinned to the published source while a newer schema is unpublished", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "cms-localization-published-schema");
  const schema = await site.read("cms.schema.read");
  const draft = await createDraft(site, schema.schemaRevision);
  const source = await saveDraft(site, draft, "Published title", "published-title");
  await site.read("cms.release.apply", await releasePlan(site, schema.schemaRevision, null, [source]));

  const current = await site.read("cms.release.current");
  const collection = schema.collections[0];
  const schemaPlan = await site.read("cms.schema.plan", { expectedSchemaRevision: schema.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: current.routeTableRevision }], replacements: [],
    nextSchema: { ...schema, collections: [{ ...collection, label: `${collection.label}（更新）` }] } });
  await site.read("cms.schema.apply", { operationId: schemaPlan.plan.operationId, confirmationToken: schemaPlan.plan.confirmationToken });

  const overview = parseLocalizationOverviewResult(await site.read("cms.localization.overview"));
  const itemKey = cmsLocalizationItemKey(source.collectionId, source.itemId);
  const list = parseLocalizationListResult(await site.read("cms.localization.items.list"));
  const item = parseLocalizationItemResult(await site.read("cms.localization.items.read", { itemKey }), itemKey);
  assert.equal(overview.status, "ready");
  assert.equal(list.status, "ready");
  assert.equal(item.status, "ready");
  assert.equal(item.item.units[0].source, "Published title");
  assert.equal(item.item.sourceDraftPending, true, "the newer schema's migrated draft is not the published source");
});

/** 試験用の Claude API。日本語の字の並びを辞書の英語（無ければ "EN"）に置き換える。mode が fail なら、クレジット切れの失敗を返す。 */
function fakeClaude(t) {
  const words = new Map([["朝の散歩", "Morning walk"], ["夕方の散歩", "Evening walk"], ["海辺を歩く。", "Walk along the shore."], ["港の昼", "Harbor at noon"]]);
  const claude = { mode: "ok", calls: 0 };
  mockClaude(t, (request) => {
    claude.calls++;
    if (claude.mode === "fail") return claudeFailure(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API.");
    return claudeTranslations(request, (text) => text.replace(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー。、]+/gu, (run) => words.get(run) ?? "EN"));
  });
  return claude;
}

testWithD1("Studio CMS translates English after publication with Claude and publishes it from the cron (#909)", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "cms-auto-translate");
  const schema = await site.read("cms.schema.read"), posts = schema.collections[0];
  const field = (key) => posts.fields.find((entry) => entry.key === key).fieldId;
  const pending = [];
  const cron = () => worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, h.env, { waitUntil(promise) { pending.push(promise); } })
    .then(() => Promise.all(pending.splice(0)));
  const job = (itemId) => h.sqlite.prepare("SELECT state, attempts, auto_publish, source_revision, failure_reason FROM managed_cms_translation_jobs WHERE site_id = ? AND item_key = ?")
    .get(site.siteId, cmsLocalizationItemKey("posts", itemId));
  const due = () => h.sqlite.prepare("UPDATE managed_cms_translation_jobs SET run_after = 0 WHERE site_id = ?").run(site.siteId);
  const write = async (draft, title, slug, text) => (await site.read("cms.items.save", { ...versioned(draft), values: {
    ...draft.values, [field("title")]: title, [field("slug")]: slug, [field("body")]: text } }, { headers: headers() })).item;
  const publish = async (item, extra = {}) => body(await site.cli("POST", `cms.publish-now/${item.collectionId}/${item.itemId}`,
    { expectedVersion: item.revision, operationId: crypto.randomUUID(), ...extra }), 200);
  const english = async () => (await site.read("cms.localization.release.current")).snapshot?.items ?? [];
  const englishOf = async (itemId) => (await english()).find((entry) => entry.itemId === itemId);
  const legacyItem = async (itemId) => (await body(await site.cli("GET", `cms.read/posts/${itemId}`), 200)).item;

  // 翻訳器が無い Studio は今までどおり。予約も設定も作らず、項目に autoTranslate を付けない。
  const plain = await write(await createDraft(site, schema.schemaRevision), "港の昼", "harbor-noon", "海辺を歩く。");
  assert.equal((await legacyItem(plain.itemId)).autoTranslate, undefined);
  const plainPublished = await publish(plain);
  assert.equal(plainPublished.warnings[0].code, "translation-missing");
  assert.equal(job(plain.itemId), undefined);
  assert.equal((await site.read("cms.localization.items.translate", { itemKey: cmsLocalizationItemKey("posts", plain.itemId), operationId: "op-1" })).status, "invalid");
  await cron();

  const claude = fakeClaude(t);
  h.env.ANTHROPIC_API_KEY = "test-key";
  assert.ok(parseLocalizationOverviewResult(await site.read("cms.localization.overview")).overview.permissions.includes("translate"));
  // 翻訳器が落ちていても日本語は公開し、予約だけを残す。
  claude.mode = "fail";
  const draft = await write(await createDraft(site, schema.schemaRevision), "朝の散歩", "morning-walk", "海辺を歩く。");
  assert.equal((await legacyItem(draft.itemId)).autoTranslate, true, "the item carries the default auto-translate setting");
  const first = await publish(draft);
  assert.deepEqual(first.locales, ["ja"]);
  assert.deepEqual(first.warnings.map(({ code }) => code), ["translation-queued"]);
  assert.equal(first.item.autoTranslate, true);
  assert.equal((await site.pub("/posts/morning-walk")).status, 200, "Japanese is public before the translation runs");
  assert.equal(job(draft.itemId).state, "queued");
  const itemKey = cmsLocalizationItemKey("posts", draft.itemId);
  assert.equal((await site.read("cms.localization.items.read", { itemKey })).item.job.state, "queued");
  // 失敗は 60 秒後・300 秒後に再試行し、3回で failed。前の英語（ここでは無し）は変えない。
  for (let attempt = 1; attempt <= 3; attempt++) {
    await cron();
    const row = job(draft.itemId);
    assert.equal(row.attempts, attempt);
    assert.equal(row.state, attempt < 3 ? "queued" : "failed");
    due();
  }
  assert.match(job(draft.itemId).failure_reason, /クレジットが足りません/u);
  assert.equal(await englishOf(draft.itemId), undefined);
  const failedRead = (await site.read("cms.localization.items.read", { itemKey })).item;
  assert.equal(failedRead.job.state, "failed");
  assert.match(failedRead.job.message, /クレジットが足りません/u);
  // 「今すぐ自動で訳す」は、失敗した公開後の翻訳のやり直しとして、訳して公開する。
  claude.mode = "ok";
  const retried = await site.read("cms.localization.items.translate", { itemKey, operationId: "retry-1" });
  assert.equal(retried.status, "queued");
  assert.equal(retried.job.state, "done");
  assert.equal(job(draft.itemId).state, "idle");
  const retriedEnglish = await englishOf(draft.itemId);
  assert.equal(retriedEnglish.values[field("title")], "Morning walk");
  assert.equal(retriedEnglish.values[field("body")], "Walk along the shore.");
  assert.equal(retriedEnglish.path, "/en/cms/posts/morning-walk");

  // 日本語を直して公開すると、英語は前のまま残り、毎分の処理が訳して公開する。手で入れた訳は上書きしない。
  let item = (await site.read("cms.localization.items.read", { itemKey })).item;
  const bodyUnit = item.units.find(({ label }) => label === "本文"), manualId = crypto.randomUUID();
  await site.read("cms.localization.items.command", { itemKey, operationId: manualId, action: "set-value", unitId: bodyUnit.unitId,
    expectedVersion: bodyUnit.version, expectedSourceVersion: draft.revision, value: "A hand-written walk by the sea." }, { headers: headers(manualId) });
  const current = (await site.read("cms.items.read", { collectionId: "posts", itemId: draft.itemId })).item;
  const changed = await write(current, "夕方の散歩", "morning-walk", "海辺を歩く。");
  const second = await publish(changed);
  assert.deepEqual(second.warnings.map(({ code }) => code), ["translation-queued"]);
  assert.equal((await englishOf(draft.itemId)).values[field("title")], "Morning walk", "the previous English stays public until the translation runs");
  // 予約の後に日本語をもう一度公開しても、古い日本語の訳は公開しない（予約は最新の公開に付け替わる）。
  const queuedRevision = job(draft.itemId).source_revision;
  assert.equal(queuedRevision, changed.revision);
  await cron();
  assert.equal(job(draft.itemId).state, "idle");
  const translated = await englishOf(draft.itemId);
  assert.equal(translated.values[field("title")], "Evening walk");
  assert.equal(translated.values[field("body")], "A hand-written walk by the sea.", "a manual translation of the current source is kept");

  // 予約の日本語より新しい公開があれば、その予約では公開しない。
  const third = await write((await site.read("cms.items.read", { collectionId: "posts", itemId: draft.itemId })).item, "朝の散歩", "morning-walk", "海辺を歩く。");
  await publish(third);
  h.sqlite.prepare("UPDATE managed_cms_translation_jobs SET source_revision = 'stale-revision' WHERE site_id = ?").run(site.siteId);
  await cron();
  assert.equal(job(draft.itemId).state, "idle");
  assert.equal((await englishOf(draft.itemId)).values[field("title")], "Evening walk", "a stale job does not publish");

  // 手で直した欄の日本語が変わったら、手の訳は残して翻訳案を作る。選ぶまで英語は前の版のまま（失敗にはしない）。
  const fourth = await write((await site.read("cms.items.read", { collectionId: "posts", itemId: draft.itemId })).item, "朝の散歩", "morning-walk", "港の昼");
  await publish(fourth);
  await cron();
  assert.equal(job(draft.itemId).state, "idle");
  assert.equal((await englishOf(draft.itemId)).values[field("body")], "A hand-written walk by the sea.");
  assert.equal((await englishOf(draft.itemId)).values[field("title")], "Evening walk");
  const reviewing = (await site.read("cms.localization.items.read", { itemKey })).item.units;
  const staleBody = reviewing.find(({ label }) => label === "本文");
  assert.equal(staleBody.value, "A hand-written walk by the sea.");
  assert.equal(staleBody.candidate.value, "Harbor at noon");
  assert.equal(reviewing.find(({ label }) => label === bodyUnit.label && label !== "本文"), undefined);

  // 英語が同じ公開で出たら、前の失敗は残さない。
  h.sqlite.prepare("UPDATE managed_cms_translation_jobs SET state = 'failed', failure_reason = 'fixture' WHERE site_id = ? AND item_key = ?")
    .run(site.siteId, itemKey);
  const adoptId = crypto.randomUUID();
  await site.read("cms.localization.items.command", { itemKey, operationId: adoptId, action: "adopt-candidate", unitId: staleBody.unitId,
    expectedVersion: staleBody.version, expectedSourceVersion: fourth.revision, candidateId: staleBody.candidate.candidateId }, { headers: headers(adoptId) });
  const together = await publish(fourth);
  assert.deepEqual(together.locales, ["en"]);
  assert.equal(job(draft.itemId).state, "idle");
  assert.equal((await englishOf(draft.itemId)).values[field("body")], "Harbor at noon");

  // 項目の設定をオフにすると予約しない。設定は項目に残る。
  const off = await write(await createDraft(site, schema.schemaRevision), "港の昼", "harbor-noon-2", "海辺を歩く。");
  const offPublished = await publish(off, { translate: false });
  assert.equal(offPublished.warnings[0].code, "translation-missing");
  assert.equal(offPublished.item.autoTranslate, false);
  assert.equal(job(off.itemId).auto_publish, 0);
  assert.equal(job(off.itemId).state, "idle");
  assert.equal((await legacyItem(off.itemId)).autoTranslate, false);
  const calls = claude.calls;
  await cron();
  assert.equal(claude.calls, calls);
  assert.equal(await englishOf(off.itemId), undefined);
});

testWithD1("Studio CMS translates gallery captions onto their own images and shows them on the English page (#909)", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "cms-gallery-captions");
  const before = await site.read("cms.schema.read"), route = await site.read("cms.release.current"), collection = before.collections[0];
  const gallery = { fieldId: "gallery", key: "gallery", label: "ギャラリー", type: "gallery", captionLabel: "説明", placement: "main" };
  const migration = await site.read("cms.schema.plan", { expectedSchemaRevision: before.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: route.routeTableRevision }], replacements: [],
    nextSchema: { ...before, collections: [{ ...collection, fields: [...collection.fields, gallery] }] } });
  await site.read("cms.schema.apply", { operationId: migration.plan.operationId, confirmationToken: migration.plan.confirmationToken });
  const schema = await site.read("cms.schema.read");
  const field = (key) => schema.collections[0].fields.find((entry) => entry.key === key).fieldId;
  const upload = async (width) => ({ provider: "studio-upload", id: (await body(await assetUploader(h)(site.siteId, pngBytes(width, 48)), 200)).asset.id });
  const morning = await upload(64), evening = await upload(96);
  const row = (image, caption) => ({ id: "", image, caption });
  const write = async (draft, rows) => (await site.read("cms.items.save", { ...versioned(draft), values: { ...draft.values,
    [field("title")]: "港の昼", [field("slug")]: "harbor", [field("body")]: "海辺を歩く。", gallery: rows } }, { headers: headers() })).item;
  const publish = async (item) => body(await site.cli("POST", `cms.publish-now/${item.collectionId}/${item.itemId}`,
    { expectedVersion: item.revision, operationId: crypto.randomUUID() }), 200);
  const pending = [];
  const cron = () => worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, h.env, { waitUntil(promise) { pending.push(promise); } })
    .then(() => Promise.all(pending.splice(0)));
  const figures = async () => {
    const page = await h.send(PUBLIC_ORIGIN, "GET", "/s/cms-gallery-captions/en/cms/posts/harbor", undefined,
      { auth: false, headers: { "Cache-Control": "no-cache" } });
    assert.equal(page.status, 200);
    return [...new JSDOM(await page.text()).window.document.querySelectorAll("figure figcaption")].map((caption) => caption.textContent);
  };
  fakeClaude(t);
  h.env.ANTHROPIC_API_KEY = "test-key";

  const draft = await write(await createDraft(site, schema.schemaRevision), [row(morning, "朝の散歩"), row(evening, "夕方の散歩")]);
  assert.deepEqual((await publish(draft)).warnings.map(({ code }) => code), ["translation-queued"]);
  await cron();
  assert.deepEqual(await figures(), ["Morning walk", "Evening walk"]);

  const itemKey = cmsLocalizationItemKey("posts", draft.itemId);
  // GUI と CLI が読むときの検査も通ること。
  const { units } = parseLocalizationItemResult(await site.read("cms.localization.items.read", { itemKey }), itemKey).item;
  const caption = units.find(({ label }) => label === "ギャラリー（2 件目の説明）");
  assert.equal(caption.source, "夕方の散歩");
  assert.equal(caption.value, "Evening walk");
  assert.equal(caption.singleLine, false);
  const operationId = crypto.randomUUID();
  await site.read("cms.localization.items.command", { itemKey, operationId, action: "set-value", unitId: caption.unitId,
    expectedVersion: caption.version, expectedSourceVersion: draft.revision, value: "A walk at dusk" }, { headers: headers(operationId) });

  // 並べ替えて公開しても、手で直した訳は同じ画像に付いたまま。
  const current = (await site.read("cms.items.read", { collectionId: "posts", itemId: draft.itemId })).item;
  await publish(await write(current, [row(evening, "夕方の散歩"), row(morning, "朝の散歩")]));
  await cron();
  assert.deepEqual(await figures(), ["A walk at dusk", "Morning walk"]);
});

testWithD1("Studio CMS auto translation names the numbers that did not match, in the reason and in the retry note (#978)", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "cms-translation-numbers");
  const schema = await site.read("cms.schema.read"), posts = schema.collections[0];
  const field = (key) => posts.fields.find((entry) => entry.key === key).fieldId;
  const sent = [];
  let english = "105th anniversary in their forties, 106, 107, 108.";
  mockClaude(t, (request) => {
    sent.push(...JSON.parse(request.messages.at(-1).content).segments);
    return claudeTranslations(request, (text) => text.includes("百五十") ? english : "Harbor at noon");
  });
  h.env.ANTHROPIC_API_KEY = "test-key";
  const draft = await createDraft(site, schema.schemaRevision);
  const item = (await site.read("cms.items.save", { ...versioned(draft), values: { ...draft.values,
    [field("title")]: "港の昼", [field("slug")]: "numbers", [field("body")]: "百五十年記念の30代。" } }, { headers: headers() })).item;
  await body(await site.cli("POST", `cms.publish-now/${item.collectionId}/${item.itemId}`,
    { expectedVersion: item.revision, operationId: crypto.randomUUID() }), 200);
  const pending = [];
  const cron = () => worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, h.env, { waitUntil(promise) { pending.push(promise); } })
    .then(() => Promise.all(pending.splice(0)));
  const itemKey = cmsLocalizationItemKey("posts", item.itemId);
  for (let attempt = 1; attempt <= 3; attempt++) {
    await cron();
    h.sqlite.prepare("UPDATE managed_cms_translation_jobs SET run_after = 0 WHERE site_id = ?").run(site.siteId);
  }
  const { job } = parseLocalizationItemResult(await site.read("cms.localization.items.read", { itemKey }), itemKey).item;
  assert.equal(job.state, "failed");
  assert.equal(job.message, "英語に訳せない欄がありました。「本文」: 訳の「105」「106」「107」ほかが原文になく、原文の「30」が訳にありません。");
  // 訳し直しの区切りには、合わなかった数を指示として足す。
  const retry = sent.find((segment) => segment.note);
  assert.equal(retry.text, "百五十年記念の30代。");
  assert.match(retry.note, /Write every number of the source with digits/u);
  assert.match(retry.note, /not in the source: 105, 106, 107, 108\./u);
  assert.match(retry.note, /lost or changed: 30\./u);
  assert.equal(sent.filter(({ text, note }) => note && text === "港の昼").length, 0, "only the text that did not match is asked again");
  // 漢数字の値と「30代」の thirties は受け付けて、公開する。
  english = "150th anniversary in their thirties.";
  assert.equal((await site.read("cms.localization.items.translate", { itemKey, operationId: "retry-numbers" })).job.state, "done");
  assert.equal((await site.read("cms.localization.release.current")).snapshot.items[0].values[field("body")], english);
});

testWithD1("Studio CMS auto translation gives Claude the English names that the site already publishes", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "cms-translation-names");
  const schema = await site.read("cms.schema.read"), posts = schema.collections[0];
  const field = (key) => posts.fields.find((entry) => entry.key === key).fieldId;
  const requests = [];
  mockClaude(t, (request) => {
    requests.push(JSON.parse(request.messages.at(-1).content));
    return claudeTranslations(request, (text) => text === "山田花" ? "Hana Yamada" : text === "山田花の工房。" ? "The studio of Hana Yamada." : "Text");
  });
  h.env.ANTHROPIC_API_KEY = "test-key";
  const pending = [];
  const publish = async (title, slug, text) => {
    const draft = await createDraft(site, schema.schemaRevision);
    const item = (await site.read("cms.items.save", { ...versioned(draft), values: { ...draft.values,
      [field("title")]: title, [field("slug")]: slug, [field("body")]: text } }, { headers: headers() })).item;
    await body(await site.cli("POST", `cms.publish-now/${item.collectionId}/${item.itemId}`, { expectedVersion: item.revision, operationId: crypto.randomUUID() }), 200);
    await worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, h.env, { waitUntil(promise) { pending.push(promise); } });
    await Promise.all(pending.splice(0));
    return requests.splice(0);
  };
  assert.equal((await publish("山田花", "hana", "山田花の工房。"))[0].names, undefined, "an item is not its own reference");
  const [request] = await publish("散歩", "walk", "山田花さんと歩く。");
  assert.deepEqual(request.names, [{ source: "山田花", target: "Hana Yamada" }, { source: "山田花の工房。", target: "The studio of Hana Yamada." }]);
  assert.equal((await publish("港", "harbor", "港を歩く。"))[0].names, undefined, "names that are not in the item are not sent");
});

testWithD1("Studio CMS localization exposes the shared workspace contract and preserves reviewed manual values after source changes", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "cms-localization");
  const original = await site.read("cms.schema.read"), route = await site.read("cms.release.current");
  const originalPosts = original.collections[0];
  const cover = { fieldId: "cover", key: "cover", label: "表紙", type: "image", placement: "main" };
  const related = { fieldId: "related", key: "related", label: "関連", type: "reference", multiple: true, collectionId: originalPosts.id, placement: "side" };
  const coverReference = { provider: "fixture", id: "cover-for-localization" };
  const coverAsset = { reference: coverReference, url: "https://media.example.test/cover.webp", width: 800, height: 600, altText: "" };
  const { plan: schemaPlan } = await site.read("cms.schema.plan", { expectedSchemaRevision: original.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: route.routeTableRevision }], replacements: [],
    nextSchema: { ...original, collections: [{ ...originalPosts, fields: [...originalPosts.fields, cover, related] }] } });
  await site.read("cms.schema.apply", { operationId: schemaPlan.operationId, confirmationToken: schemaPlan.confirmationToken });
  const schema = await site.read("cms.schema.read"), postSchema = schema.collections[0];
  let publicAssets = [coverAsset];
  const withAssets = cmsOperationsWithAssets(h, site, async ({ siteId, references }) => {
    assert.equal(siteId, site.siteId);
    assert.deepEqual(references, [coverReference]);
    return publicAssets;
  });
  const field = (key) => postSchema.fields.find((entry) => entry.key === key).fieldId;
  const relatedDraft = await createDraft(site, schema.schemaRevision);
  const relatedSource = await site.read("cms.items.save", { ...versioned(relatedDraft), values: {
    ...relatedDraft.values, [field("title")]: "Untranslated related item", [field("slug")]: "untranslated-related", [field("body")]: "Not translated"
  } }, { headers: headers() }).then(({ item }) => item);
  const draft0 = await createDraft(site, schema.schemaRevision);
  const source = await site.read("cms.items.save", { ...versioned(draft0), values: {
    ...draft0.values, [field("title")]: "Coastal morning walk", [field("slug")]: "morning-walk", [field("body")]: "", cover: coverReference,
    [field("related")]: [relatedSource.itemId]
  } }, { headers: headers() }).then(({ item }) => item);
  const preservedDraft = await createDraft(site, schema.schemaRevision);
  const preservedSource = await site.read("cms.items.save", { ...versioned(preservedDraft), values: {
    ...preservedDraft.values, [field("title")]: "Harbor at noon", [field("slug")]: "harbor-noon", [field("body")]: "A quiet harbor at noon.", cover: coverReference
  } }, { headers: headers() }).then(({ item }) => item);
  const sourceCurrent = await site.read("cms.release.current");
  const sourcePlan = await withAssets.read("cms.release.plan", { schemaRevision: schema.schemaRevision, locale: "ja",
    routeTableRevision: sourceCurrent.routeTableRevision, expectedReleaseId: null, items: [pin(source), pin(preservedSource), pin(relatedSource)], redirects: [] });
  await withAssets.read("cms.release.apply", { operationId: sourcePlan.plan.operationId, confirmationToken: sourcePlan.plan.confirmationToken });
  const itemKey = cmsLocalizationItemKey("posts", source.itemId);
  const preservedItemKey = cmsLocalizationItemKey("posts", preservedSource.itemId);

  const overview = parseLocalizationOverviewResult(await site.read("cms.localization.overview"));
  assert.equal(overview.status, "ready");
  assert.equal(overview.overview.sourceLocale, "ja");
  assert.equal(overview.overview.targetLocale, "en");
  assert.ok(overview.overview.permissions.includes("edit"));
  const list = parseLocalizationListResult(await site.read("cms.localization.items.list"));
  assert.equal(list.status, "ready");
  assert.equal(list.items.length, 3);
  assert.ok(list.items.some(({ key }) => key === itemKey));

  const readItem = async () => parseLocalizationItemResult(await site.read("cms.localization.items.read", { itemKey }), itemKey);
  const readPreservedItem = async () => parseLocalizationItemResult(await site.read("cms.localization.items.read", { itemKey: preservedItemKey }), preservedItemKey);
  let preservedItem = (await readPreservedItem()).item;
  for (const initialUnit of preservedItem.units) {
    preservedItem = (await readPreservedItem()).item;
    const unit = preservedItem.units.find(({ unitId }) => unitId === initialUnit.unitId);
    const operationId = crypto.randomUUID();
    const value = unit.label === "タイトル" ? "Harbor at noon" : unit.singleLine ? "harbor-noon-en" : "A quiet harbor at noon.";
    await site.read("cms.localization.items.command", { itemKey: preservedItemKey, operationId, action: "set-value", unitId: unit.unitId,
      expectedVersion: unit.version, expectedSourceVersion: preservedSource.revision, value }, { headers: headers(operationId) });
    preservedItem = (await readPreservedItem()).item;
    const currentUnit = preservedItem.units.find(({ unitId }) => unitId === unit.unitId), reviewId = crypto.randomUUID();
    await site.read("cms.localization.items.command", { itemKey: preservedItemKey, operationId: reviewId, action: "review-current", unitId: unit.unitId,
      expectedVersion: currentUnit.version, expectedSourceVersion: preservedSource.revision }, { headers: headers(reviewId) });
    preservedItem = (await readPreservedItem()).item;
  }
  let item = (await readItem()).item;
  const title = item.units.find(({ label }) => label === "タイトル");
  assert.equal(title.source, "Coastal morning walk");
  const operationId = crypto.randomUUID();
  const saved = await site.read("cms.localization.items.command", { itemKey, operationId, action: "set-value", unitId: title.unitId,
    expectedVersion: title.version, expectedSourceVersion: source.revision, value: "Walk by the shore" }, { headers: headers(operationId) });
  assert.equal(saved.status, "applied");
  assert.equal(saved.unit.value, "Walk by the shore");
  assert.equal(saved.unit.state, "draft");

  item = (await readItem()).item;
  const currentTitle = item.units.find(({ unitId }) => unitId === title.unitId), reviewId = crypto.randomUUID();
  const reviewed = await site.read("cms.localization.items.command", { itemKey, operationId: reviewId, action: "review-current", unitId: title.unitId,
    expectedVersion: currentTitle.version, expectedSourceVersion: source.revision }, { headers: headers(reviewId) });
  assert.equal(reviewed.unit.state, "reviewed");

  // 英語は、項目の公開で日本語と一緒に出す（#528）。訳がそろっていない項目は、日本語だけ（ここでは変わらない）で、理由を警告で返す。
  const englishRelease = () => site.read("cms.localization.release.current");
  const sourceReleaseId = (await site.read("cms.release.current")).snapshot.releaseId;
  const preservedPublish = await body(await withAssets.publishItem(preservedSource), 200);
  assert.deepEqual(preservedPublish.locales, ["en"], "the unchanged Japanese item is not released again; only English switches");
  assert.deepEqual(preservedPublish.warnings, []);
  const incomplete = await body(await withAssets.publishItem(source), 200);
  assert.deepEqual(incomplete.locales, [], "nothing switches when Japanese is unchanged and English is incomplete");
  assert.equal(incomplete.warnings[0].code, "translation-incomplete");
  assert.match(incomplete.warnings[0].message, /英語は公開せず、日本語だけを公開しました/u);
  assert.ok(incomplete.warnings[0].fieldIds.length > 0);
  const missing = await body(await withAssets.publishItem(relatedSource), 200);
  assert.equal(missing.warnings[0].code, "translation-missing");
  assert.deepEqual((await englishRelease()).snapshot.items.map(({ itemId }) => itemId), [preservedSource.itemId]);

  // Studio の CMS に訳を確認する操作は無い（#678）。今の原文に対して入れた訳は、そのまま公開できる。
  // 版は欄ごと。同じ読込みの版のまま、続けて別の欄を保存しても競合にならない（#678）
  item = (await readItem()).item;
  const readOnce = item;
  for (const unit of readOnce.units.filter(({ unitId }) => unitId !== title.unitId)) {
    const operationId = crypto.randomUUID();
    const value = unit.singleLine ? "morning-walk-en" : "A walk beside the sea.";
    const applied = await site.read("cms.localization.items.command", { itemKey, operationId, action: "set-value", unitId: unit.unitId,
      expectedVersion: unit.version, expectedSourceVersion: source.revision, value }, { headers: headers(operationId) });
    assert.equal(applied.status, "applied", "saving another field of the same item is not a conflict");
  }
  item = (await readItem()).item;
  const sameFieldId = crypto.randomUUID(), firstOther = readOnce.units.find(({ unitId }) => unitId !== title.unitId);
  assert.equal((await site.post("cms.localization.items.command", { itemKey, operationId: sameFieldId, action: "set-value", unitId: firstOther.unitId,
    expectedVersion: firstOther.version, expectedSourceVersion: source.revision, value: "Overwrite" }, { headers: headers(sameFieldId) })).status, 409,
    "an old version of the same field is still a conflict");
  assert.ok(item.units.some(({ state }) => state === "draft"), "manual values stay draft on the wire");
  assert.equal(item.state, "reviewed", "an item whose every field has a current translation is ready without review");
  // 素材が公開できなければ、英語は出さず、理由を返す（日本語は変わらないので何も切り替えない）。
  publicAssets = [];
  const withoutAsset = await body(await withAssets.publishItem(source), 200);
  assert.deepEqual(withoutAsset.locales, []);
  assert.equal(withoutAsset.warnings[0].code, "translation-unavailable");
  assert.match(withoutAsset.warnings[0].message, /素材/u);
  publicAssets = [coverAsset];
  const englishItems = new Set((await englishRelease()).snapshot.items.map(({ itemId }) => itemId));
  // 1要求の中で、英語の公開中の項目を1回だけ読み、新しい訳の版だけを書く。
  const reads = t.mock.method(h.env.CMS_OBJECTS, "get"), writes = t.mock.method(h.env.CMS_OBJECTS, "put");
  const localizedOperationId = crypto.randomUUID();
  const localizedApply = await body(await withAssets.publishItem(source, localizedOperationId), 200);
  const readKeys = reads.mock.calls.map(({ arguments: [key] }) => key), writtenKeys = writes.mock.calls.map(({ arguments: [key] }) => key);
  reads.mock.restore(); writes.mock.restore();
  assert.deepEqual(localizedApply.locales, ["en"]);
  assert.deepEqual(localizedApply.warnings, []);
  const englishItemReads = readKeys.filter((key) => key.includes(`/items/en/`));
  assert.equal(englishItemReads.length, englishItems.size, "each published English item is read once");
  assert.equal(new Set(englishItemReads).size, englishItemReads.length);
  assert.equal(readKeys.filter((key) => key.includes("/releases/")).length, new Set(readKeys.filter((key) => key.includes("/releases/"))).size,
    "each release snapshot is read once in the request");
  assert.equal(readKeys.filter((key) => key.includes("/manifests/")).length, 1, "the published manifest is read once");
  assert.deepEqual(writtenKeys.filter((key) => key.includes("/items/")).map((key) => key.split("/").slice(3, 6).join("/")), [`en/posts/${source.itemId}`],
    "only the new English revision is written");
  const englishSnapshot = (await englishRelease()).snapshot;
  assert.deepEqual(englishSnapshot.items.find(({ itemId }) => itemId === source.itemId).values[field("related")], [],
    "the English release removes an optional reference to an untranslated item");
  assert.equal(englishSnapshot.items.find(({ itemId }) => itemId === source.itemId).path, "/en/cms/posts/morning-walk-en");
  assert.deepEqual(englishSnapshot.assetManifest, [coverAsset]);
  const localizedManifestKey = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const localizedManifest = JSON.parse(h.objects.get(localizedManifestKey));
  const cmsRouteHtml = (path) => {
    const route = localizedManifest.routes.find(({ path: routePath }) => routePath === path);
    assert.ok(route, `published CMS route ${path} is present`);
    return h.objects.get(route.artifactKey);
  };
  assert.match(cmsRouteHtml("/cms"), /hreflang="en"/u, "adding English CMS updates the Japanese root alternate");
  assert.match(cmsRouteHtml("/cms/posts"), /hreflang="en"/u, "adding English CMS updates the Japanese list alternate");
  assert.match(cmsRouteHtml("/en/cms"), /hreflang="ja"/u, "the English root points back to Japanese");
  assert.match(cmsRouteHtml("/en/cms/posts"), /hreflang="ja"/u, "the English list points back to Japanese");
  const localizationReceipt = h.sqlite.prepare("SELECT transaction_id FROM managed_cms_receipts WHERE site_id = ? AND operation_id = ?")
    .get(site.siteId, localizedOperationId);
  assert.ok(localizationReceipt, "the receipt is written with the publication");
  assert.ok(h.sqlite.prepare("SELECT 1 FROM managed_cms_releases WHERE site_id = ? AND release_id = ?").get(site.siteId, englishSnapshot.releaseId));
  assert.equal(h.sqlite.prepare("SELECT operation FROM managed_cms_audit WHERE id = ?").get(localizationReceipt.transaction_id).operation,
    "cms.publish-now", "the English release is published by the item publication");
  const preservedEnglishPin = englishSnapshot.items.find(({ itemId }) => itemId === preservedSource.itemId);
  assert.ok(preservedEnglishPin);
  assert.equal(preservedEnglishPin.sourceRevision, preservedSource.revision);
  assert.equal(englishSnapshot.items[0].locale, "en");
  assert.equal((await site.read("cms.release.current")).snapshot.releaseId, sourceReleaseId,
    "publishing English for an unchanged Japanese item does not move the source-locale release pointer");
  const englishResponse = await h.send(PUBLIC_ORIGIN, "GET", "/s/cms-localization/en/cms/posts/morning-walk-en", undefined,
    { auth: false, headers: { "Cache-Control": "no-cache" } });
  assert.equal(englishResponse.status, 200);
  const localizedHtml = await englishResponse.text();
  assert.match(localizedHtml, /Walk by the shore/u);
  assert.match(localizedHtml, /cover\.webp/u);
  assert.equal((await site.pub("/posts/morning-walk")).status, 200);

  const nextSource = await site.read("cms.items.save", { ...versioned(source), values: { ...source.values, [field("title")]: "A new coastal morning walk" } }, { headers: headers() }).then(({ item: next }) => next);
  item = (await readItem()).item;
  const changedTitle = item.units.find(({ unitId }) => unitId === title.unitId);
  assert.equal(changedTitle.source, "Coastal morning walk", "translation reads keep using the last published Japanese revision");
  assert.equal(changedTitle.value, "Walk by the shore");
  assert.equal(changedTitle.state, "reviewed", "an unpublished Japanese draft does not make the English translation stale");
  assert.equal(item.state, "reviewed");
  assert.equal(item.sourceDraftPending, true, "the unpublished source draft is still disclosed");
  // 日本語が変わった欄の訳は古いので、日本語だけを公開する。公開中の英語はそのまま残る。
  const japaneseOnly = await body(await withAssets.publishItem(nextSource), 200);
  assert.deepEqual(japaneseOnly.locales, ["ja"]);
  assert.equal(japaneseOnly.warnings[0].code, "translation-incomplete");
  assert.ok(japaneseOnly.warnings[0].fieldIds.includes(field("title")));
  assert.match(await (await site.pub("/posts/morning-walk")).text(), /A new coastal morning walk/u);
  assert.equal((await englishRelease()).snapshot.releaseId, englishSnapshot.releaseId);
  item = (await readItem()).item;
  const publishedChangedTitle = item.units.find(({ unitId }) => unitId === title.unitId);
  assert.equal(publishedChangedTitle.source, "A new coastal morning walk");
  assert.equal(publishedChangedTitle.state, "review-needed");
  assert.equal(item.state, "source-changed", "publishing the changed Japanese revision marks the old English translation stale");
  const staleId = crypto.randomUUID();
  assert.equal((await site.post("cms.localization.items.command", { itemKey, operationId: staleId, action: "set-value", unitId: title.unitId,
    expectedVersion: currentTitle.version, expectedSourceVersion: source.revision, value: "Stale write" }, { headers: headers(staleId) })).status, 409);
  item = (await readItem()).item;
  const staleTitle = item.units.find(({ unitId }) => unitId === title.unitId), refreshId = crypto.randomUUID();
  await site.read("cms.localization.items.command", { itemKey, operationId: refreshId, action: "set-value", unitId: title.unitId,
    expectedVersion: staleTitle.version, expectedSourceVersion: nextSource.revision, value: "Walk beside the new shore" }, { headers: headers(refreshId) });
  item = (await readItem()).item;
  assert.equal(item.units.find(({ unitId }) => unitId === title.unitId).state, "draft", "re-entering the stale field is enough; there is no review step");
  // 公開 manifest がまだ無く、保存済みの公開設定が壊れているときは、直せる入力の問題として 422 と理由を返して止める（#528）。
  const state = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId);
  const policy = h.sqlite.prepare("SELECT public_policy_json FROM managed_sites WHERE site_id = ?").get(site.siteId);
  h.sqlite.prepare("UPDATE managed_site_publication_state SET manifest_key = NULL WHERE site_id = ?").run(site.siteId);
  h.sqlite.prepare("UPDATE managed_sites SET public_policy_json = ? WHERE site_id = ?")
    .run(JSON.stringify({ frameOrigins: "not a list", resourceOrigins: [], ga4MeasurementId: null }), site.siteId);
  const refused = await withAssets.publishItem(nextSource);
  assert.equal(refused.status, 422);
  const refusedBody = await refused.json();
  assert.equal(refusedBody.error, "validation_failed");
  assert.match(refusedBody.problems[0].message, /サイトの公開設定.*読めませんでした/u);
  assert.equal(refusedBody.reason, refusedBody.problems[0].message);
  h.sqlite.prepare("UPDATE managed_site_publication_state SET manifest_key = ? WHERE site_id = ?").run(state.manifest_key, site.siteId);
  h.sqlite.prepare("UPDATE managed_sites SET public_policy_json = ? WHERE site_id = ?").run(policy.public_policy_json, site.siteId);
  const itemApply = await body(await withAssets.publishItem(nextSource), 200);
  assert.deepEqual(itemApply.locales, ["en"]);
  const afterItem = (await englishRelease()).snapshot;
  assert.deepEqual(afterItem.items.find(({ itemId }) => itemId === source.itemId).values[field("related")], [],
    "the English item release removes an optional reference to an untranslated item");
  assert.deepEqual(afterItem.items.find(({ itemId }) => itemId === preservedSource.itemId), preservedEnglishPin,
    "publishing one English item keeps the other published item revision pinned");
  assert.equal((await h.send(PUBLIC_ORIGIN, "GET", "/s/cms-localization/en/cms/posts/harbor-noon-en", undefined,
    { auth: false, headers: { "Cache-Control": "no-cache" } })).status, 200);
  assert.match(await (await h.send(PUBLIC_ORIGIN, "GET", "/s/cms-localization/en/cms/posts/morning-walk-en", undefined,
    { auth: false, headers: { "Cache-Control": "no-cache" } })).text(), /Walk beside the new shore/u);
  assert.equal((await readItem()).item.state, "reviewed", "publishing the English item resolves the source-newer state");
  assert.equal(nextSource.revision === source.revision, false);
  // 英語の確認トークンと、英語だけを出す操作は無い。
  for (const operation of ["cms.localization.release.plan", "cms.localization.release.apply"]) {
    const removed = await body(await withAssets.post(operation, {}), 410);
    assert.equal(removed.error, "operation_removed");
  }
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_cms_audit WHERE operation = 'cms.localization.items.command'").get().count, 10);
});

testWithD1("CMS lists honor published order in the draft and keep draft values out of selected page publication", async (t) => {
  const h = await fixture(t, { cms: true }), slug = "cms-list-editions", site = await cmsSite(h, slug);
  h.env.LIVE_PREVIEW_ORIGIN = "https://draft.example.test";
  h.env.LIVE_PREVIEW_SECRET = "live-preview-test-secret-0123456789abcdef";
  const { schemaRevision } = await site.read("cms.schema.read");
  const makeItem = async (title, itemSlug) => saveDraft(site, await createDraft(site, schemaRevision), title, itemSlug);
  const items = [await makeItem("公開 A", "first"), await makeItem("公開 B", "second")];
  items.sort((a, b) => b.itemId.localeCompare(a.itemId));
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, items));
  const changed = await saveDraft(site, items[0], "編集中のタイトル", items[0].values.slug);
  const unpublished = await makeItem("未公開の記事", "draft-only");
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor/home`;
  const home = await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor), 200);
  const { siteId, pageId, locale } = home.document;
  const list = { templateNodeId: "entry", collectionId: "posts", limit: 6, fields: [
    { nodeId: "entry-link", fieldId: "title", target: "text" },
    { nodeId: "entry-link", fieldId: "slug", target: "detail-link", path: "/cms/posts" }
  ] };
  const document = { ...home.document, body: [{ type: "element", id: "entry", tag: "article", children: [
    { type: "element", id: "entry-link", tag: "a", attrs: { href: "/cms/posts" }, children: [{ type: "text", text: "ひな形" }] }
  ] }] };
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", editor + "/draft", { expectedVersion: home.version, document,
    cmsBindings: { schemaVersion: 1, siteId, pageId, locale, lists: [list] } }), 200);
  const read = h.env.CMS_OBJECTS.get.bind(h.env.CMS_OBJECTS), releaseContentReads = [];
  h.env.CMS_OBJECTS.get = async (key) => {
    if (key.includes("/cms/content/")) releaseContentReads.push(key);
    return read(key);
  };
  const canvas = await body(await h.send(MANAGEMENT_ORIGIN, "GET", editor + "/cms-list-data"), 200);
  h.env.CMS_OBJECTS.get = read;
  assert.deepEqual(releaseContentReads, [], "the editor reads the published order without loading published item bodies");
  const expectedDraft = [changed, items[1], unpublished];
  assert.deepEqual(canvas.items.map(({ revision }) => revision), expectedDraft.map(({ revision }) => revision));

  const preview = async (url) => {
    const handoff = await h.fetch(url, { redirect: "manual" });
    assert.equal(handoff.status, 302);
    const cookie = handoff.headers.get("Set-Cookie").split(";", 1)[0];
    return h.fetch(handoff.headers.get("Location"), { headers: { Cookie: cookie } });
  };
  const cards = async (response) => {
    assert.equal(response.status, 200);
    return [...new JSDOM(await response.text()).window.document.querySelectorAll("article a")]
      .map((a) => [a.textContent, a.getAttribute("href").split("/").at(-1)]);
  };
  const fromItems = (entries) => entries.map(({ values }) => [values.title, values.slug]);
  const live = await body(await site.cli("POST", "site.live-preview.issue", { expectedVersion: 0 }), 200);
  assert.deepEqual(await cards(await preview(live.url)), fromItems(expectedDraft));
  const changes = await body(await site.cli("GET", "site.publication-changes"), 200);
  const selection = { expectedVersion: changes.version, scope: "selection", pages: [{ pageId, locale }], shared: [] };
  const staged = await body(await site.cli("POST", "site.publication-preview", selection), 200);
  assert.deepEqual(await cards(await preview(staged.url)), fromItems(items));
  assert.equal((await body(await site.cli("POST", "site.publish", selection), 200)).status, "released");
  assert.deepEqual(await cards(await h.fetch(`${PUBLIC_ORIGIN}/s/${slug}/`)), fromItems(items));
});

testWithD1("Studio page bindings publish a six-item list and static detail from an immutable CMS release", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "bound-articles");
  const customDomain = "preview.bound-articles.example.test";
  await setFixturePublicDomain(h, site, customDomain, true);
  const api = "/api/projects/" + site.projectId + "/sites/" + site.siteId + "/editor";
  const editing = "/api/edit/v1/sites/" + site.siteId;
  const browser = (method, path, input, options) => h.send(MANAGEMENT_ORIGIN, method, api + path, input, options);
  const cli = (method, path, input, options) => h.send(MANAGEMENT_ORIGIN, method, editing + path, input, { cli: true, ...options });
  const lookup = (path) => h.send(PUBLIC_ORIGIN, "GET", "/s/bound-articles" + path, undefined,
    { auth: false, headers: { "Cache-Control": "no-cache" } });
  const initial = await site.read("cms.schema.read");
  const { routeTableRevision } = await site.read("cms.release.current");
  const definition = structuredClone(initial);
  definition.collections[0].fields.push({ fieldId: "article_date", key: "article_date", type: "datetime", label: "Article date", placement: "side" },
    { fieldId: "article_day", key: "article_day", type: "datetime", label: "Article day", placement: "side" },
    { fieldId: "related", key: "related", type: "reference", multiple: true, collectionId: "posts", label: "Related articles", placement: "side" });
  const schemaPlan = (await site.read("cms.schema.plan", { expectedSchemaRevision: initial.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], nextSchema: definition, replacements: [] })).plan;
  const { result: { schemaRevision } } = await site.read("cms.schema.apply", { operationId: schemaPlan.operationId, confirmationToken: schemaPlan.confirmationToken });
  const items = [];
  for (let number = 1; number <= 7; number++) {
    const item = await createDraft(site, schemaRevision);
    items.push((await site.read("cms.items.save", { ...versioned(item), values: { ...values(number === 7 ? "Article <Seven>" : "Article " + number, number === 6 ? "Legacy-Case" : "article-" + number),
      ...(number === 5 ? { body: "" } : {}), article_date: "2026-10-0" + number + "T12:00:00Z", article_day: "2026-10-0" + number + (number === 5 ? "T20:00:00Z" : "T12:00:00Z") } }, { headers: headers() })).item);
  }
  items[6] = (await site.read("cms.items.save", { ...versioned(items[6]), values: { ...items[6].values, related: [items[1].itemId, items[0].itemId] } }, { headers: headers() })).item;
  const plan = await releasePlan(site, schemaRevision, null, items);
  await site.read("cms.release.apply", plan);
  const cmsRelease = (await site.read("cms.release.current")).snapshot;
  const initialGenericCmsDetail = await h.fetch(`${PUBLIC_ORIGIN}/s/bound-articles/cms/posts/article-7`);
  assert.equal(initialGenericCmsDetail.status, 200, "CMS generic routes are generated before the public pointer changes");
  assert.match(await initialGenericCmsDetail.text(), /Article &lt;Seven&gt;/u);

  const home = await body(await browser("GET", "/home"), 200);
  await publishSite(h.send, site.siteId);
  const firstStaticPublication = { snapshot: await body(await browser("GET", "/home"), 200) };
  assert.equal(firstStaticPublication.snapshot.document.revision, home.document.revision);
  const createChange = { action: "create", siteId: site.siteId, locale: "ja", title: "Article", path: "/articles" };
  const { page: detailPage } = await pageChange(browser, createChange);
  const listDocument = structuredClone(home.document);
  const element = (id, tag, children, attrs) => ({ type: "element", id, tag, children, ...(attrs ? { attrs } : {}) });
  const text = (value) => [{ type: "text", text: value }];
  const shared = await body(await cli("GET", "/operations/site.styles.read"), 200);
  const library = { schemaVersion: 1, siteId: site.siteId, revision: 1, tokens: {}, components: [{
    id: "article-footer", name: "共通の末尾", version: 1, kind: "part", root: element("label", "p", text("Shared footer"))
  }] };
  await body(await cli("PUT", "/operations/site.styles.edit", {
    expectedVersion: shared.draft.version, edits: [{ type: "componentLibrary", value: library }]
  }), 200);
  const sharedFooter = { type: "instance", id: "shared-footer", component: "article-footer" };
  listDocument.body = [element("article-preview", "article", [element("article-link", "a", text("Placeholder"), { href: "/articles" })]), sharedFooter];
  const base = { schemaVersion: 1, siteId: site.siteId, pageId: "home", locale: "ja" };
  const cmsBindings = { ...base, lists: [{ templateNodeId: "article-preview", collectionId: "posts", limit: 6,
    order: { fieldId: "article_date", direction: "desc" }, fields: [
      { nodeId: "article-link", fieldId: "title", target: "text" },
      { nodeId: "article-link", fieldId: "title", target: "attribute", attribute: "aria-label" },
      { nodeId: "article-link", fieldId: "slug", target: "detail-link", path: "/articles" }
    ] }] };
  const listSaved = await body(await browser("PUT", "/home/draft", {
    expectedVersion: firstStaticPublication.snapshot.version, document: listDocument, cmsBindings
  }), 200);
  const listCanvasPath = "/home/cms-list-data";
  const listCanvas = await body(await browser("GET", listCanvasPath), 200);
  assert.equal(listCanvas.schema.siteId, site.siteId);
  assert.deepEqual(listCanvas.items.map(({ itemId }) => itemId), items.map(({ itemId }) => itemId));
  assert.equal((await browser("GET", listCanvasPath, undefined, { token: h.otherToken })).status, 403);
  assert.equal((await browser("POST", listCanvasPath, {})).status, 405);
  const listPreviewDocument = { ...listDocument, body: [element("article-preview", "article", [element("article-link", "a", text("Placeholder"), { href: "/articles" }),
    element("article-preview-related-list", "ul", [element("article-preview-related", "li", [element("article-preview-related-link", "a", text("Related"), { href: "/articles" })])])]), sharedFooter] };
  const listPreviewBindings = structuredClone(cmsBindings);
  listPreviewBindings.lists[0].references = [{ templateNodeId: "article-preview-related", fieldId: "related", fields: [
    { nodeId: "article-preview-related-link", fieldId: "title", target: "text" },
    { nodeId: "article-preview-related-link", fieldId: "slug", target: "detail-link", path: "/articles" }
  ] }];
  const listPreview = { expectedVersion: listSaved.version, collectionId: "posts", itemId: items[6].itemId, revision: items[6].revision,
    document: { ...listPreviewDocument, revision: listSaved.revision }, cmsBindings: listPreviewBindings };
  const { previewId: listPreviewId } = await body(await browser("POST", "/home/cms-preview-plan", listPreview), 200);
  const listPreviewShown = await body(await browser("POST", "/home/cms-preview", { ...listPreview, previewId: listPreviewId }), 200);
  assert.deepEqual(listPreviewShown.document.body.at(-1), sharedFooter);
  const listPreviewReferences = listPreviewShown.document.body[0].children[1].children;
  assert.deepEqual(listPreviewReferences.map(({ children }) => children[0].children[0].text), ["Article 2", "Article 1"]);
  assert.deepEqual(listPreviewReferences.map(({ children }) => children[0].attrs.href), ["/articles/article-2", "/articles/article-1"]);
  const detail = await body(await browser("GET", "/" + detailPage.pageId), 200);
  const imageReference = { provider: "kamakura-source", id: `src_${"a".repeat(64)}` };
  const imageManifestKey = `sites/${site.siteId}/migration/legacy-assets.json`;
  const imageUrl = "https://media.example.test/imported.jpg";
  h.objects.set(imageManifestKey, JSON.stringify({ formatVersion: 1, siteId: site.siteId,
    assets: [{ reference: imageReference, url: imageUrl, width: 400, height: 300, altText: "Imported image" }] }));
  const detailDocument = { ...detail.document, body: [element("article-title", "h1", text("Title")), element("article-date", "p", text("Date")),
    element("article-extra", "div", [element("article-text", "p", text("Body"))]),
    element("article-related", "ul", [element("article-related-item", "li", [element("article-related-link", "a", text("Related"), { href: "/articles" })])]),
    { ...element("article-image", "img", [], { alt: "Imported image" }), asset: imageReference }] };
  const detailBindings = { ...base, pageId: detailPage.pageId, lists: [], detail: { collectionId: "posts", slugFieldId: "slug", fields: [
    { nodeId: "article-title", fieldId: "title", target: "text" }, { nodeId: "article-text", fieldId: "body", target: "text", hideWhenEmpty: "article-extra" },
    { nodeId: "article-date", fieldId: "article_day", target: "text", format: { pattern: "YYYY/MM/DD", timeZone: "Asia/Tokyo" } }
  ], references: [{ templateNodeId: "article-related-item", fieldId: "related", fields: [
    { nodeId: "article-related-link", fieldId: "title", target: "text" }, { nodeId: "article-related-link", fieldId: "slug", target: "detail-link", path: "/articles" }
  ] }]
  } };
  const detailPath = "/" + detailPage.pageId;
  const wrongType = structuredClone(detailBindings);
  wrongType.detail.fields[0].target = "image";
  assert.equal((await browser("PUT", detailPath + "/draft", { expectedVersion: detail.version, document: detailDocument, cmsBindings: wrongType })).status, 422);
  const detailSaved = await body(await browser("PUT", detailPath + "/draft", { expectedVersion: detail.version, document: detailDocument, cmsBindings: detailBindings }), 200);

  const collisionChange = { action: "create", siteId: site.siteId, locale: "ja", title: "Static collision", path: "/articles/article-7" };
  const { page: collisionPage } = await pageChange(browser, collisionChange);
  const pointerBeforeRefusal = site.pointer();
  const refusal = await publishSite(h.send, site.siteId);
  assert.equal(refusal.status, "failed");
  assert.match(refusal.failedUrl, /\/articles\/article-7$/u);
  assert.match(refusal.message, /URL が、ほかのページか CMS 項目の URL と重なっています/u, "detail paths must not override fixed pages, and staff see why");
  assert.equal(site.pointer(), pointerBeforeRefusal);
  const moveCollision = { action: "update", target: { siteId: site.siteId, pageId: collisionPage.pageId, locale: "ja" }, title: "Static collision", path: "/articles/article-7-static" };
  await pageChange(browser, moveCollision);

  const collideAgain = { ...moveCollision, path: "/articles/article-7" };
  await pageChange(browser, collideAgain);
  assert.equal((await publishSite(h.send, site.siteId)).status, "failed", "a newly reserved detail path blocks publication");
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_page_publications WHERE site_id = ? AND page_id = ?")
    .get(site.siteId, detailPage.pageId).count, 0);
  await pageChange(browser, moveCollision);

  const preview = { expectedVersion: detailSaved.version, collectionId: "posts", itemId: items[6].itemId, revision: items[6].revision,
    document: { ...detailDocument, revision: detailSaved.revision }, cmsBindings: detailBindings };
  const { previewId } = await body(await browser("POST", detailPath + "/cms-preview-plan", preview), 200);
  assert.equal((await browser("POST", "/home/cms-preview", { ...preview, previewId, expectedVersion: listSaved.version,
    document: { ...listDocument, revision: listSaved.revision }, cmsBindings })).status, 404);
  h.sqlite.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name) VALUES (?, ?, 'editor', 'Editor')").run(site.projectId, OTHER);
  assert.equal((await browser("POST", detailPath + "/cms-preview", { ...preview, previewId }, { token: h.otherToken })).status, 404);
  const shown = await body(await browser("POST", detailPath + "/cms-preview", { ...preview, previewId }), 200);
  assert.equal(shown.document.body[0].children[0].text, "Article <Seven>");
  const shownReferences = shown.document.body[3].children;
  assert.deepEqual(shownReferences.map(({ children }) => children[0].children[0].text), ["Article 2", "Article 1"]);
  assert.deepEqual(shownReferences.map(({ children }) => children[0].attrs.href), ["/articles/article-2", "/articles/article-1"]);
  assert.equal((await browser("POST", detailPath + "/cms-preview", { ...preview, previewId })).status, 404);
  const referencedPreview = await body(await browser("POST", detailPath + "/cms-preview-plan", preview), 200);
  items[0] = (await site.read("cms.items.save", { ...versioned(items[0]), values: { ...items[0].values, title: "Updated referenced title" } }, { headers: headers() })).item;
  assert.equal((await browser("POST", detailPath + "/cms-preview", { ...preview, previewId: referencedPreview.previewId })).status, 404,
    "a referenced item revision change invalidates the preview token");
  const stalePreview = await body(await browser("POST", detailPath + "/cms-preview-plan", preview), 200);
  await site.read("cms.items.save", { ...versioned(items[6]), values: { ...items[6].values, title: "New draft title" } }, { headers: headers() });
  assert.equal((await browser("POST", detailPath + "/cms-preview", { ...preview, previewId: stalePreview.previewId })).status, 404);
  const draftCanvas = await body(await browser("GET", listCanvasPath), 200);
  assert.equal(draftCanvas.items.find(({ itemId }) => itemId === items[6].itemId).values.title, "New draft title");
  assert.equal((await browser("GET", detailPath + "/cms-list-data")).status, 404);

  const discovery = await body(await cli("GET", "/capabilities"), 200);
  assert.ok(discovery.operations.find(({ id }) => id === "pages.apply").capabilities.includes("pages.cms-bindings"));
  const inspected = await body(await cli("GET", "/operations/pages.inspect/home?locale=ja&view=outline"), 200);
  assert.deepEqual(inspected.cmsBindings, cmsBindings);
  const applyPath = "/operations/pages.apply/home?locale=ja";
  const write = { baseVersion: listSaved.version, operationId: crypto.randomUUID(), operations: [], cmsBindings };
  assert.equal((await body(await cli("POST", applyPath, { ...write, dryRun: true }), 200)).status, "valid");
  const applied = await body(await cli("POST", applyPath, write), 200);
  assert.deepEqual(await body(await cli("POST", applyPath, write), 200), applied);
  assert.equal((await cli("POST", applyPath, { ...write, cmsBindings: null })).status, 409);
  // ノードの名前（レイヤー名）を CLI でも付けられ、読み直しに残り、公開の HTML には出ない（#708）。
  assert.ok(discovery.operations.find(({ id }) => id === "pages.apply").capabilities.includes("pages.name"));
  const layerName = "レイヤー名-記事の一覧";
  const named = await body(await cli("POST", applyPath, { baseVersion: applied.version, operationId: crypto.randomUUID(), operations: [{ type: "name", nodeId: "article-preview", value: layerName }] }), 200);
  const findNode = (nodes, id) => { for (const node of nodes) { if (node.id === id) return node; const found = node.children ? findNode(node.children, id) : undefined; if (found) return found; } return undefined; };
  const reread = await body(await cli("GET", "/operations/pages.read/home?locale=ja"), 200);
  assert.equal(findNode(reread.document.body, "article-preview").name, layerName);

  const getObject = h.env.CMS_OBJECTS.get.bind(h.env.CMS_OBJECTS);
  let imageManifestReads = 0;
  h.env.CMS_OBJECTS.get = async (key) => {
    if (key === imageManifestKey) imageManifestReads++;
    return getObject(key);
  };
  assert.ok(named.version);
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  assert.equal(imageManifestReads, 1, "all detail URLs share one read of the migrated image manifest");
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_page_publications WHERE cms_release_id = ? AND cms_schema_revision = ?").get(cmsRelease.releaseId, schemaRevision).count, 2);
  const staticPointer = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const staticManifest = await (await h.env.CMS_OBJECTS.get(staticPointer)).json();
  const originalReleaseId = (await body(await browser("GET", "/publication-history"), 200)).currentReleaseId;
  assert.equal(staticManifest.routes.some(({ pageId, locale, path }) => pageId === "home" && locale === "ja" && path === "/"), true,
    "publishing a CMS-bound page writes its list output into the static manifest");
  const boundPage = await publishedSiteRequest(new Request(`${PUBLIC_ORIGIN}/s/bound-articles/`, {
    headers: { "Cache-Control": "no-cache" }
  }), h.env);
  assert.equal(boundPage.status, 200, "the static worker serves the CMS-bound page from its manifest");
  assert.equal((await boundPage.text()).includes(layerName), false, "layer names stay in the editor and are not published");
  const list = await lookup("/");
  assert.equal(list.status, 200);
  const html = await list.text();
  assert.match(html, /Shared footer/u);
  assert.deepEqual([...html.matchAll(/href="\/articles\/article-(\d)"/gu)].map((match) => match[1]), ["7", "5", "4", "3", "2"]);
  assert.match(html, /href="\/articles\/Legacy-Case"/u);
  assert.match(html, /aria-label="Article &lt;Seven&gt;"/u);
  const detailHtml = await (await lookup("/articles/article-7")).text();
  assert.equal(new JSDOM(detailHtml).window.document.querySelector('img[alt="Imported image"]').getAttribute("src"), imageUrl);
  assert.match(detailHtml, /Article &lt;Seven&gt;/u);
  assert.match(detailHtml, /&lt;script&gt;Fixture only&lt;\/script&gt;/u);
  assert.match(detailHtml, />2026\/10\/07</u, "the date is formatted");
  const emptyBodyHtml = await (await lookup("/articles/article-5")).text();
  assert.match(emptyBodyHtml, /2026\/10\/06/u, "the date crosses midnight in Asia/Tokyo");
  assert.doesNotMatch(emptyBodyHtml, /article-extra|Fixture only|>Body</u, "the ancestor of an empty value is omitted");
  assert.match(detailHtml, /article-extra/u, "a filled value keeps the ancestor");
  assert.equal((await lookup("/articles/unknown")).status, 404);
  assert.match(await (await lookup("/articles/Legacy-Case")).text(), /Article 6/u);
  assert.equal((await lookup("/articles/legacy-case")).status, 404);
  assert.equal((await lookup("/ARTICLES/Legacy-Case")).status, 404);
  assert.equal((await lookup("/articles")).status, 404);

  const changedFirst = await site.read("cms.items.save", { ...versioned(items[0]), values: { ...items[0].values,
    title: "Updated Article 1", slug: "article-1-moved", article_date: "2026-10-08T12:00:00Z" } }, { headers: headers() });
  const nextCmsPlan = await releasePlan(site, schemaRevision, cmsRelease.releaseId, [changedFirst.item, ...items.slice(1)]);
  await site.read("cms.release.apply", nextCmsPlan);
  const nextCmsRelease = (await site.read("cms.release.current")).snapshot;
  assert.notEqual(nextCmsRelease.releaseId, cmsRelease.releaseId);
  const nextStaticPointer = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const nextStaticManifest = await (await h.env.CMS_OBJECTS.get(nextStaticPointer)).json();
  const oldListRoute = staticManifest.routes.find(({ pageId, path }) => pageId === "home" && path === "/");
  const newListRoute = nextStaticManifest.routes.find(({ pageId, path }) => pageId === "home" && path === "/");
  const oldChangedDetail = staticManifest.routes.find(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/article-1");
  const newChangedDetail = nextStaticManifest.routes.find(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/article-1-moved");
  const oldUnchangedDetail = staticManifest.routes.find(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/article-2");
  const newUnchangedDetail = nextStaticManifest.routes.find(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/article-2");
  const genericRoutes = (manifest) => manifest.routes.filter(({ pageId }) => pageId.startsWith("cms_"))
    .map(({ path, noindex }) => ({ path, noindex: noindex === true }));
  const genericRedirects = (manifest) => Object.fromEntries((manifest.redirects ?? []).filter(({ fromPath }) => fromPath.startsWith("/cms/"))
    .map(({ fromPath, toPath }) => [fromPath, toPath]));
  assert.notEqual(newListRoute.digest, oldListRoute.digest, "the dependent collection list is regenerated");
  assert.notEqual(newChangedDetail.digest, oldChangedDetail.digest, "the changed item detail is regenerated");
  assert.equal(newUnchangedDetail.digest, oldUnchangedDetail.digest, "unchanged sibling HTML remains byte-identical");
  assert.notEqual(newUnchangedDetail.cmsReleaseId, oldUnchangedDetail.cmsReleaseId,
    "the sibling detail route is replaced with the changed collection release");
  assert.deepEqual(genericRoutes(staticManifest), [],
    "publishing the list page under / rebuilds the generic CMS routes beside the published detail template");
  assert.equal(Object.keys(genericRedirects(staticManifest)).length, 7);
  assert.equal(nextStaticManifest.routes.some(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/article-1"), false,
    "the old static detail path is removed when an item slug changes");
  // 詳細テンプレートのある collection は、CMS の汎用一覧と詳細を出さず、項目をテンプレートの URL へ転送する。
  assert.deepEqual(genericRoutes(nextStaticManifest), [], "the CMS root is left out when every list has a detail template");
  assert.deepEqual(nextStaticManifest.cmsReleases, { ja: nextCmsRelease.releaseId },
    "the manifest records the CMS release without a generic route to pin it");
  assert.equal((await lookup("/cms")).status, 404);
  const nextGenericRedirects = genericRedirects(nextStaticManifest);
  assert.equal(nextGenericRedirects["/cms/posts/article-1-moved"], "/articles/article-1-moved");
  assert.equal(nextGenericRedirects["/cms/posts/article-2"], "/articles/article-2");
  assert.equal(nextGenericRedirects["/cms/posts/Legacy-Case"], "/articles/Legacy-Case");
  const genericDetail = await lookup("/cms/posts/article-2");
  assert.equal(genericDetail.status, 301);
  assert.match(genericDetail.headers.get("Location"), /\/s\/bound-articles\/articles\/article-2$/u);
  assert.equal((await lookup("/cms/posts")).status, 404, "the generic list is not published beside the template's pages");
  let updatedListHtml = await (await lookup("/")).text();
  let updatedDetailHtml = await (await lookup("/articles/article-1-moved")).text();
  assert.match(updatedListHtml, /Updated Article 1/u);
  assert.match(updatedDetailHtml, /Updated Article 1/u);

  const movedItem = nextCmsRelease.items.find(({ itemId }) => itemId === changedFirst.item.itemId);
  const movedAgain = await site.read("cms.items.save", { ...versioned(movedItem), values: { ...movedItem.values, slug: "article-1-moved-again" } }, { headers: headers() });
  const movedAgainPlan = await releasePlan(site, schemaRevision, nextCmsRelease.releaseId,
    nextCmsRelease.items.map((item) => item.itemId === movedAgain.item.itemId ? movedAgain.item : item));
  await site.read("cms.release.apply", movedAgainPlan);
  const finalCmsRelease = (await site.read("cms.release.current")).snapshot;
  const movedAgainPointer = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const movedAgainManifest = await (await h.env.CMS_OBJECTS.get(movedAgainPointer)).json();
  assert.equal(movedAgainManifest.routes.some(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/article-1-moved"), false,
    "the previous detail path is removed after consecutive CMS slug changes");
  assert.equal(movedAgainManifest.routes.some(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/article-1-moved-again"), true);
  assert.deepEqual(genericRoutes(movedAgainManifest), []);
  assert.equal(genericRedirects(movedAgainManifest)["/cms/posts/article-1-moved-again"], "/articles/article-1-moved-again");
  updatedListHtml = await (await lookup("/")).text();
  updatedDetailHtml = await (await lookup("/articles/article-1-moved-again")).text();
  assert.match(updatedDetailHtml, /Updated Article 1/u);

  const customList = await h.fetch(`https://${customDomain}/`, { headers: { "Cache-Control": "no-cache" } });
  assert.equal(customList.status, 200, "a registered custom host serves the static CMS-bound page");
  assert.equal(customList.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.match(await customList.text(), /Updated Article 1/u);
  const customCmsDetail = await h.fetch(`https://${customDomain}/cms/posts/article-7`, { headers: { "Cache-Control": "no-cache" }, redirect: "manual" });
  assert.equal(customCmsDetail.status, 301, "a registered custom host moves the generic CMS URL to the template's detail page");
  assert.equal(customCmsDetail.headers.get("Location"), `https://${customDomain}/articles/article-7`);
  await setFixturePublicDomain(h, site, customDomain, false);
  const cmsSitemap = await h.fetch(`https://${customDomain}/sitemap.xml`, { headers: { "Cache-Control": "no-cache" } });
  assert.equal(cmsSitemap.status, 200);
  const cmsSitemapText = await cmsSitemap.text();
  assert.ok(cmsSitemapText.includes(`https://${customDomain}/articles/article-7`));
  assert.doesNotMatch(cmsSitemapText, /\/cms[/<]/u, "discovery lists one URL per item and leaves out the generic CMS URLs");

  const currentSchema = await site.read("cms.schema.read");
  const migrate = async (nextSchema) => site.post("cms.schema.plan", { expectedSchemaRevision: schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: (await site.read("cms.release.current")).routeTableRevision }], nextSchema, replacements: [] });
  const broken = structuredClone(currentSchema);
  broken.collections[0].fields = broken.collections[0].fields.map((field) => field.fieldId === "article_date"
    ? { ...field, type: "url" } : field);
  const rejected = await body(await migrate(broken), 422);
  assert.ok(rejected.problems.some((problem) => problem.code === "binding" && problem.pageId === "home" && problem.fieldId === "article_date"));
  const currentHome = await body(await browser("GET", "/home"), 200);
  const unbound = await body(await browser("PUT", "/home/draft", { expectedVersion: currentHome.version, document: currentHome.document, cmsBindings: null }), 200);
  const compatible = structuredClone(currentSchema);
  compatible.collections[0].fields = compatible.collections[0].fields.filter(({ fieldId }) => fieldId !== "article_date");
  const updatedSchemaPlan = (await body(await migrate(compatible), 200)).plan;
  await site.read("cms.schema.apply", { operationId: updatedSchemaPlan.operationId, confirmationToken: updatedSchemaPlan.confirmationToken });
  assert.equal(await (await lookup("/")).text(), updatedListHtml);
  assert.equal(await (await lookup("/articles/article-1-moved-again")).text(), updatedDetailHtml);
  // 版の復元は下書きに戻すだけ。今の CMS の定義と合わない結び付けの版は、下書きに戻さず理由を返す。
  const refusedRestore = await body(await cli("POST", "/operations/pages.restore/home?locale=ja", { expectedVersion: unbound.version, revision: named.revision }), 422);
  assert.deepEqual(refusedRestore, { error: "validation_failed", reason: "この版の CMS の結び付けが今の CMS の定義と合わないため、下書きに戻せません。" });
  assert.equal((await body(await browser("GET", "/home"), 200)).version, unbound.version, "a refused restore writes nothing");
  assert.equal(await (await lookup("/")).text(), updatedListHtml);
  assert.equal(h.sqlite.prepare("SELECT p.cms_release_id FROM managed_pages AS m JOIN managed_page_publications AS p ON p.id = m.published_publication_id WHERE m.site_id = ? AND m.page_id = 'home'")
    .get(site.siteId).cms_release_id, finalCmsRelease.releaseId);

  const history = async () => body(await browser("GET", "/publication-history"), 200);
  const releaseBeforeRollback = (await history()).currentReleaseId;
  await body(await browser("POST", "/rollback", { expectedVersion: releaseBeforeRollback, releaseId: originalReleaseId }), 200);
  const current = (await history()).releases.find(({ current }) => current);
  assert.ok(current.changedPaths.includes("/articles/article-1"));
  assert.ok(current.changedPaths.includes("/articles/article-7"));
  assert.doesNotMatch(await (await lookup("/articles/article-1")).text(), /Updated Article 1/u);

  const service = { service: true, token: h.serviceToken };
  const cliHistory = () => cli("GET", "/operations/site.publication-history", undefined, service);
  assert.equal((await cliHistory()).status, 403);
  h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject)
    VALUES (?, ?, ?, 'pages.publish', ?)`).run(SERVICE_CLIENT, site.projectId, site.siteId, OWNER);
  const cliDiscovery = await body(await cli("GET", "/capabilities", undefined, service), 200);
  assert.equal(cliDiscovery.operations.find(({ id }) => id === "site.publication-history")?.capability, "pages.history.read");
  assert.equal(cliDiscovery.operations.some(({ id }) => id === "pages.history"), false);
  const cliCurrent = (await body(await cliHistory(), 200)).currentReleaseId;
  assert.equal(cliCurrent, current.releaseId);
  await body(await cli("POST", "/operations/site.publication-rollback", {
    expectedVersion: cliCurrent, releaseId: releaseBeforeRollback
  }, service), 200);
  assert.match(await (await lookup("/articles/article-1-moved-again")).text(), /Updated Article 1/u);
});

testWithD1("Studio CMS release snapshots include live unpublished page reservations", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "reserved-cms-path");
  const schema = await site.read("cms.schema.read"), initial = await site.read("cms.release.current");
  const draft0 = await createDraft(site, schema.schemaRevision), draft = await saveDraft(site, draft0, "Reserved path", "notice");
  assert.equal(h.sqlite.prepare("UPDATE managed_pages SET path = '/about' WHERE site_id = ? AND page_id = 'home'").run(site.siteId).changes, 1);
  const current = await site.read("cms.release.current");
  assert.notEqual(current.routeTableRevision, initial.routeTableRevision, "live fixed-page changes advance the route-table revision");
  const { plan } = await site.read("cms.release.plan", { schemaRevision: schema.schemaRevision, locale: "ja",
    routeTableRevision: current.routeTableRevision, expectedReleaseId: null, items: [pin(draft)], redirects: [] });
  await site.read("cms.release.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken });
  const released = await site.read("cms.release.current");
  assert.equal(released.routeTableRevision, released.snapshot.routeTable.revision);
  assert.ok(released.snapshot.routeTable.reservations.some(({ kind, path }) => kind === "reserved" && path === "/about"));
});

testWithD1("Studio publishes explicit CMS item URLs and replaces their old redirects atomically", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "explicit-cms-paths");
  const initial = await site.read("cms.schema.read"), { routeTableRevision } = await site.read("cms.release.current");
  const nextSchema = structuredClone(initial);
  nextSchema.collections[0].pathField = "public_path";
  nextSchema.collections[0].fields.push({ fieldId: "public_path", key: "public_path", label: "Public path", type: "text", placement: "side" });
  const { plan: schemaPlan } = await site.read("cms.schema.plan", { expectedSchemaRevision: initial.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], nextSchema, replacements: [] });
  const { result: { schemaRevision } } = await site.read("cms.schema.apply", { operationId: schemaPlan.operationId, confirmationToken: schemaPlan.confirmationToken });
  const save = async (draft, title, slug, publicPath) => (await site.read("cms.items.save",
    { ...versioned(draft), values: { ...values(title, slug), public_path: publicPath } }, { headers: headers() })).item;
  let first = await save(await createDraft(site, schemaRevision), "First", "first", "/archive/First");
  const second = await save(await createDraft(site, schemaRevision), "Second", "second", "/profiles/second");
  const literal = (path) => publishedSiteRequest(new Request(`${PUBLIC_ORIGIN}/s/explicit-cms-paths${path}`, {
    headers: { "Cache-Control": "no-cache" }
  }), h.env);
  const state = () => h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const release = async (items, previous) => {
    await site.read("cms.release.apply", await releasePlan(site, schemaRevision, previous, items));
    return (await site.read("cms.release.current")).snapshot.releaseId;
  };

  const reserve = h.sqlite.prepare("INSERT INTO managed_site_redirects (site_id, locale, from_path, to_path) VALUES (?, 'en', '/profiles/second', '/')");
  reserve.run(site.siteId);
  const rejected = await body(await site.post("cms.release.plan", {
    schemaRevision, locale: "ja", routeTableRevision: (await site.read("cms.release.current")).routeTableRevision,
    expectedReleaseId: null, items: [pin(first), pin(second)], redirects: []
  }), 422);
  assert.ok(rejected.problems.some(({ path, code }) => path === "/profiles/second" && code === "route"));
  assert.equal(state(), null);
  h.sqlite.prepare("DELETE FROM managed_site_redirects WHERE site_id = ?").run(site.siteId);

  const initialRelease = await release([first, second], null);
  const firstManifest = state();
  assert.match(await (await literal("/archive/First")).text(), /<h1>First<\/h1>/u);
  assert.match(await (await literal("/profiles/second")).text(), /<h1>Second<\/h1>/u);
  assert.equal((await literal("/cms/posts/first")).status, 404);

  first = await save(first, "First moved", "first", "/profiles/first");
  const moved = await release([first, second], initialRelease);
  assert.notEqual(state(), firstManifest);
  const redirect = await literal("/archive/First");
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.get("Location"), `${PUBLIC_ORIGIN}/s/explicit-cms-paths/profiles/first`);
  assert.match(await (await literal("/profiles/first")).text(), /<h1>First moved<\/h1>/u);

  await release([second], moved);
  assert.equal((await literal("/archive/First")).status, 404);
  assert.equal((await literal("/profiles/first")).status, 404);
  assert.equal((await literal("/profiles/second")).status, 200);
});

testWithD1("Studio CMS rejects paths reserved by another published locale", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "cms-cross-locale-routes");
  const schema = await site.read("cms.schema.read"), current = await site.read("cms.release.current");
  const nextSchema = structuredClone(schema);
  nextSchema.collections[0].pathField = "public_path";
  nextSchema.collections[0].fields.push({ fieldId: "public_path", key: "public_path", label: "Public path", type: "text", placement: "side" });
  const schemaPlan = await site.read("cms.schema.plan", { expectedSchemaRevision: schema.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: current.routeTableRevision }], nextSchema, replacements: [] });
  const { result: { schemaRevision } } = await site.read("cms.schema.apply", {
    operationId: schemaPlan.plan.operationId, confirmationToken: schemaPlan.plan.confirmationToken
  });
  const save = async (draft, title, path) => (await site.read("cms.items.save", {
    ...versioned(draft), values: { ...values(title), public_path: path }
  }, { headers: headers() })).item;
  const source = await save(await createDraft(site, schemaRevision), "Source", "/archive/collision");
  const collidingJapaneseItem = await save(await createDraft(site, schemaRevision), "Japanese", "/en/archive/collision");
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, [source, collidingJapaneseItem]));

  const store = new CmsStore(h.env.DB, h.env.CMS_OBJECTS);
  const scope = { projectId: site.projectId, siteId: site.siteId, actor: { id: OWNER, cli: false } };
  const publishedSite = await store.site(scope, "cms.publish");
  assert.ok(publishedSite);
  const routes = await store.routeTable(publishedSite, "cms.publish", "en");
  assert.ok(routes.reservations.some(({ kind, path }) => kind === "reserved" && path === "/en/archive/collision"));

  const problems = releaseImpacts({ sourceLocale: "ja", locale: "en", redirects: [],
    schema: { collections: [{ id: "posts", pathPrefix: "/en/cms/posts/", pathField: "public_path" }] },
    items: [{ collectionId: "posts", itemId: source.itemId, path: "/en/archive/collision" }] }, routes);
  assert.ok(problems.some(({ path, code }) => path === "/en/archive/collision" && code === "route"));
});

testWithD1("Studio CMS renders only assets approved for the published revision", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "cms-assets");
  const schema = await site.read("cms.schema.read"), current = await site.read("cms.release.current");
  const collection = schema.collections[0];
  const image = { fieldId: "cover", key: "cover", label: "表紙", type: "image", placement: "main" };
  const gallery = { fieldId: "gallery", key: "gallery", label: "ギャラリー", type: "gallery", captionLabel: "説明", placement: "main" };
  const migration = await site.read("cms.schema.plan", { expectedSchemaRevision: schema.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: current.routeTableRevision }], replacements: [],
    nextSchema: { ...schema, collections: [{ ...collection, fields: [...collection.fields, image, gallery] }] } });
  const { result: { schemaRevision } } = await site.read("cms.schema.apply", {
    operationId: migration.plan.operationId, confirmationToken: migration.plan.confirmationToken
  });
  const cover = { provider: "fixture", id: "public-cover" }, slide = { provider: "fixture", id: "public-slide" };
  const privateCover = { provider: "fixture", id: "private-draft" };
  const coverAsset = { reference: cover, url: "/media/cover.webp", width: 800, height: 600, altText: 'Cover & "sea"' };
  const slideAsset = { reference: slide, url: "https://media.example.test/slide.webp", width: null, height: null, altText: "" };
  const extra = { ...slideAsset, reference: privateCover, url: "https://media.example.test/draft-only.webp" };
  const initial = await createDraft(site, schemaRevision);
  const save = async (draft, title, reference) => (await site.read("cms.items.save", {
    ...versioned(draft), values: { ...values(title), cover: reference, gallery: [{ id: "one", image: slide, caption: "<Caption>" }] }
  }, { headers: headers() })).item;
  const selected = await save(initial, "Selected content", cover);
  const draft = await save(selected, "Draft content", privateCover);
  const { previewId } = await site.read("cms.preview.prepare", pin(draft));
  const preview = await site.read("cms.preview.read", { previewId });
  assert.equal(preview.preview.title, "Draft content");
  assert.doesNotMatch(JSON.stringify(preview), /private-draft|draft-only\.webp|public-slide/u);
  assert.equal((await site.pub("/posts/notice")).status, 404);

  let available = [coverAsset, slideAsset], revokeOnRequest = Infinity;
  const requests = [];
  const { post } = cmsOperationsWithAssets(h, site, async ({ siteId, references }) => {
    assert.equal(siteId, site.siteId);
    requests.push(references);
    if (requests.length === revokeOnRequest) available = [slideAsset];
    return [...available.filter((asset) => references.some(({ id }) => id === asset.reference.id)),
      // A resolver returning a superset must not add unrelated assets to the snapshot.
      ...(!references.some(({ id }) => id === privateCover.id) ? [extra] : [])];
  });
  const planInput = { schemaRevision, locale: "ja", routeTableRevision: (await site.read("cms.release.current")).routeTableRevision,
    expectedReleaseId: null, items: [pin(selected)], redirects: [] };
  assert.equal((await site.post("cms.release.plan", planInput)).status, 422, "no resolver is configured for the default Worker");
  const { plan } = await body(await post("cms.release.plan", planInput), 200);
  assert.deepEqual(plan.candidate.snapshot.assetManifest, [coverAsset, slideAsset]);
  const applyInput = { operationId: plan.operationId, confirmationToken: plan.confirmationToken };
  available = [slideAsset];
  assert.equal((await post("cms.release.apply", applyInput)).status, 409, "removing an approved asset invalidates the confirmed plan");
  available = [coverAsset, slideAsset];
  const { result: { releaseId } } = await body(await post("cms.release.apply", applyInput), 200);
  // 素材は確定の直前に1回だけ確かめ、同じ要求の中で公開する（#528）。
  assert.deepEqual(requests, [[cover, slide], [cover, slide], [cover, slide]]);
  const released = await site.read("cms.release.current");
  assert.equal(released.snapshot.releaseId, releaseId);
  assert.deepEqual(released.snapshot.assetManifest, [coverAsset, slideAsset]);
  const response = await site.pub("/posts/notice");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Security-Policy"), /img-src 'self' https:/u);
  const html = await response.text();
  assert.match(html, /<img src="\/media\/cover\.webp" alt="Cover &amp; &quot;sea&quot;" width="800" height="600">/u);
  assert.match(html, /<figure><img src="https:\/\/media\.example\.test\/slide\.webp" alt=""><figcaption>&lt;Caption&gt;<\/figcaption><\/figure>/u);
  assert.doesNotMatch(html, /Draft content|draft-only\.webp|private-draft|public-cover|public-slide/u);
  const rejected = await body(await post("cms.release.plan", { ...planInput,
    expectedReleaseId: releaseId, routeTableRevision: released.routeTableRevision, items: [pin(draft)] }), 422);
  assert.ok(rejected.problems.some(({ fieldId }) => fieldId === "cover"));
  assert.equal(await (await site.pub("/posts/notice")).text(), html);

  const retry = (await body(await post("cms.release.plan", { ...planInput, expectedReleaseId: releaseId, routeTableRevision: released.routeTableRevision }), 200)).plan;
  revokeOnRequest = requests.length + 1; // The asset becomes unavailable between plan and apply.
  assert.equal((await post("cms.release.apply", { operationId: retry.operationId, confirmationToken: retry.confirmationToken })).status, 409);
  assert.equal((await site.read("cms.release.current")).snapshot.releaseId, releaseId);

  // 旧形式（値を内包した snapshot）の release も読み、公開素材を同じ規則で確かめる。release は要求ごとの store が読む。
  const key = `sites/${site.siteId}/releases/${releaseId}.json`;
  h.objects.set(key, JSON.stringify({ ...released.snapshot, assetManifest: [slideAsset] }));
  await assert.rejects(new CmsStore(h.env.DB, h.env.CMS_OBJECTS).snapshot(site.siteId, releaseId), /unresolved public asset/u);
});

testWithD1("Kamakura CMS releases resolve stable image references when planned and applied", async (t) => {
  const h = await fixture(t, { cms: true });
  h.env.KAMAKURA_STUDIO_BRIDGE_SECRET = Buffer.alloc(32, 7).toString("base64url");
  const bridgeRequests = [];
  h.env.KAMAKURA_SITE = { async fetch(request) {
    const path = new URL(request.url).pathname;
    const input = await request.json();
    bridgeRequests.push({ path, method: request.method, siteId: input.siteId, subject: request.headers.get("X-NIHO-Studio-Subject"), references: input.references });
    return Response.json(Object.fromEntries(input.references.map((reference) => [`${reference.provider}:${reference.id}`, {
      src: "https://media.example.test/cms-cover.webp", width: 640, height: 480
    }])));
  } };

  const projectId = "project-kamakura", siteId = "kamakura";
  h.sqlite.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name, email) VALUES (?, ?, 'owner', 'Owner', 'owner@example.test')").run(projectId, OWNER);
  h.sqlite.prepare("INSERT INTO managed_sites (site_id, slug, created_by_subject) VALUES (?, ?, ?)").run(siteId, "cms-resolver", OWNER);
  h.sqlite.prepare("INSERT INTO managed_pages (site_id, page_id, locale, title, path, current_version, current_revision) VALUES (?, 'home', 'ja', 'Home', '/', 'v1', 1)").run(siteId);

  const endpoint = `/api/projects/${projectId}/sites/${siteId}/cms/v2`;
  const read = async (operation, input = {}, options = {}) => body(await h.send(MANAGEMENT_ORIGIN, "POST", `${endpoint}/${operation}`,
    { siteId, ...input }, options), 200);
  const site = { projectId, siteId, read };
  const schema = await read("cms.schema.read"), current = await read("cms.release.current"), collection = schema.collections[0];
  const image = { fieldId: "cover", key: "cover", label: "表紙", type: "image", placement: "main" };
  const migration = await read("cms.schema.plan", { expectedSchemaRevision: schema.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: current.routeTableRevision }], replacements: [],
    nextSchema: { ...schema, collections: [{ ...collection, fields: [...collection.fields, image] }] } });
  const { result: { schemaRevision } } = await read("cms.schema.apply", {
    operationId: migration.plan.operationId, confirmationToken: migration.plan.confirmationToken
  });
  const reference = { provider: "kamakura-upload", id: "123e4567-e89b-42d3-a456-426614174000" };
  const draft = await createDraft(site, schemaRevision);
  const saved = await read("cms.items.save", { ...versioned(draft), values: { ...values("Published", "notice"), cover: reference } }, { headers: headers() });
  const currentForPlan = await read("cms.release.current");
  const planResponse = await h.send(MANAGEMENT_ORIGIN, "POST", `${endpoint}/cms.release.plan`, {
    siteId, schemaRevision, locale: "ja", routeTableRevision: currentForPlan.routeTableRevision,
    expectedReleaseId: null, items: [pin(saved.item)], redirects: []
  });
  const planValue = await planResponse.json();
  assert.equal(planResponse.status, 200, JSON.stringify({ planValue, bridgeRequests }));
  const plan = planValue.plan;
  assert.deepEqual(bridgeRequests.map(({ subject }) => subject), [OWNER]);
  assert.deepEqual(plan.candidate.snapshot.assetManifest, [{ reference, url: "https://media.example.test/cms-cover.webp", width: 640, height: 480, altText: "" }]);
  // 適用は要求の中で公開まで終える。素材は適用する人の権限で確かめ直す（定期処理の代理の実行者は無い）。
  await read("cms.release.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken });
  const published = await read("cms.release.current");
  assert.equal(published.snapshot.releaseId, plan.candidate.snapshot.releaseId);
  assert.deepEqual(bridgeRequests.map(({ subject }) => subject), [OWNER, OWNER]);
  assert.ok(bridgeRequests.every(({ references }) => references.length === 1 && references[0].id === reference.id));
  assert.ok(bridgeRequests.every(({ path, method, siteId: resolvedSiteId }) => path === "/internal/studio/web-content/assets/resolve" && method === "POST" && resolvedSiteId === siteId));
});

testWithD1("Studio CMS uses immutable revisions, site/actor boundaries, confirmation and releases published in the request", async (t) => {
  const h = await fixture(t, { cms: true });
  const first = await cmsSite(h, "first-cms"), other = await cmsSite(h, "other-cms");
  const discovery = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${first.endpoint}/discover`), 200);
  assert.equal(discovery.contractVersion, 2);
  assert.ok(discovery.operations.includes("cms.schema.apply"));
  h.sqlite.prepare("INSERT INTO project_members (project_id, access_subject, role, display_name) VALUES (?, ?, 'editor', 'Editor')").run(first.projectId, OTHER);
  const schema = await first.read("cms.schema.read");
  const current = await first.read("cms.release.current");
  const newCollection = { ...schema.collections[0], id: "news", label: "Fixture news", pathPrefix: "/cms/news/" };
  const planned = await first.read("cms.schema.plan", { expectedSchemaRevision: schema.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: current.routeTableRevision }],
    nextSchema: { ...schema, collections: [...schema.collections, newCollection] }, replacements: [] });
  const applySchema = { operationId: planned.plan.operationId, confirmationToken: planned.plan.confirmationToken };
  assert.equal((await first.post("cms.schema.apply", applySchema, { token: h.otherToken })).status, 403);
  const { result: { schemaRevision } } = await first.read("cms.schema.apply", applySchema);
  assert.equal((await first.read("cms.schema.read")).collections[1].id, "news");

  const createInput = { collectionId: "posts", contractVersion: 2, expectedSchemaRevision: schemaRevision };
  const operationKey = headers();
  const fail = t.mock.method(console, "error", () => {});
  h.faults.put = "before";
  assert.equal((await first.post("cms.items.create", createInput, { headers: operationKey })).status, 503);
  h.faults.put = "after";
  assert.equal((await first.post("cms.items.create", createInput, { headers: operationKey })).status, 503);
  assert.equal((await first.read("cms.items.list", { collectionId: "posts", deleted: false })).items.length, 0);
  h.faults.batch = true;
  assert.equal((await first.post("cms.items.create", createInput, { headers: operationKey })).status, 503);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_cms_receipts WHERE operation = 'cms.items.create'").get().count, 0);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_cms_revisions").get().count, 0);
  assert.equal(fail.mock.callCount(), 3);
  const [created, retriedCreate] = await Promise.all([
    first.post("cms.items.create", createInput, { headers: operationKey }).then((res) => body(res, 200)),
    first.post("cms.items.create", createInput, { headers: operationKey }).then((res) => body(res, 200))
  ]);
  const draft0 = created.item;
  assert.deepEqual(retriedCreate, created);
  assert.equal([...h.objects.keys()].filter((key) => key.startsWith(`sites/${first.siteId}/items/`)).length, 1,
    "an exact retry reuses its immutable object after a failed D1 commit");
  assert.equal((await first.post("cms.items.create", { ...createInput, collectionId: "news" }, { headers: operationKey })).status, 409);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_cms_audit WHERE operation = 'cms.items.create'").get().count, 1);
  const firstDraft = await saveDraft(first, draft0, "Published first");
  assert.equal((await first.pub("/posts/notice")).status, 404);
  const seen = await body(await first.cli("GET", `cms.read/posts/${firstDraft.itemId}`), 200);
  assert.equal(seen.item.version, firstDraft.revision);
  assert.equal(seen.item.values.title, "Published first");
  assert.equal((await first.cli("POST", "cms.create/posts", { operationId: crypto.randomUUID() }, { headers: { "X-Studio-CMS-Version": "1" } })).status, 409);
  assert.equal((await other.post("cms.items.read", { collectionId: "posts", itemId: firstDraft.itemId })).status, 404);
  assert.equal((await other.post("cms.items.save", { ...versioned(firstDraft), values: values("Other") }, { headers: headers() })).status, 404);
  const preview = await first.read("cms.preview.prepare", { ...pin(firstDraft) });
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_cms_tokens WHERE token_hash = ?").get(preview.previewId).count, 0);
  assert.equal((await other.post("cms.preview.read", { previewId: preview.previewId })).status, 404);
  assert.equal((await first.post("cms.preview.read", { previewId: preview.previewId }, { token: h.otherToken })).status, 404);
  const previewResponse = await first.post("cms.preview.read", { previewId: preview.previewId });
  assert.equal(previewResponse.headers.get("Cache-Control"), "no-store");
  assert.equal(previewResponse.headers.get("X-Robots-Tag"), "noindex");
  assert.equal((await body(previewResponse, 200)).preview.title, "Published first");
  assert.equal((await first.post("cms.preview.read", { previewId: preview.previewId })).status, 404);

  const expired = await first.read("cms.preview.prepare", pin(firstDraft));
  h.sqlite.prepare("UPDATE managed_cms_tokens SET expires_at = 0 WHERE purpose = 'preview'").run();
  assert.equal((await first.post("cms.preview.read", { previewId: expired.previewId })).status, 404);

  const publish = await releasePlan(first, schemaRevision, null, [firstDraft]);
  h.faults.batch = true;
  assert.equal((await first.post("cms.release.apply", publish)).status, 503);
  assert.equal((await first.pub("/posts/notice")).status, 404);
  // 失敗した確定は、秒が変わってからやり直しても、同じ release を書けて公開できる。
  const realNow = Date.now.bind(Date);
  t.mock.method(Date, "now", () => realNow() + 5000);
  const receipt = await first.read("cms.release.apply", publish, { token: h.ownerToken });
  assert.deepEqual(await first.read("cms.release.apply", publish), receipt);
  const deliveredStatus = await first.read("cms.release.status", { operationId: publish.operationId });
  assert.deepEqual(deliveredStatus.result, receipt.result);
  assert.equal(deliveredStatus.delivery.state, "delivered");
  assert.equal(deliveredStatus.delivery.failure, null);
  const releaseId = receipt.result.releaseId;
  assert.equal((await other.post("cms.release.snapshot", { releaseId })).status, 404);
  assert.equal((await first.read("cms.release.snapshot", { releaseId })).snapshot.items[0].revision, firstDraft.revision);
  const html = await (await first.pub("/posts/notice")).text();
  assert.match(html, /Published first/u);
  assert.match(html, /&lt;script&gt;Fixture only&lt;\/script&gt;/u);
  assert.doesNotMatch(html, /<script>/u);
  assert.match(await (await first.pub("/posts")).text(), /href="\/s\/first-cms\/cms\/posts\/notice"/u);

  const previewBeforeEdit = await first.read("cms.preview.prepare", pin(firstDraft));
  const secondDraft = await saveDraft(first, firstDraft, "Published second");
  assert.equal((await first.post("cms.preview.read", { previewId: previewBeforeEdit.previewId })).status, 404);
  assert.match(await (await first.pub("/posts/notice")).text(), /Published first/u);
  const secondPlan = await releasePlan(first, schemaRevision, releaseId, [secondDraft]);
  // 保存先の障害は 503。公開中の内容・CMS の state・記録を変えず、同じ操作の再送で公開まで終わる（#528）。
  const cmsState = () => ({ ...h.sqlite.prepare("SELECT generation, state_json FROM managed_cms_state WHERE site_id = ?").get(first.siteId) });
  const stateBeforeFailure = cmsState(), pointerBeforeFailure = first.pointer();
  h.faults.put = "before";
  const unavailable = await body(await first.post("cms.release.apply", secondPlan), 503);
  assert.equal(unavailable.error, "host_failure");
  assert.match(await (await first.pub("/posts/notice")).text(), /Published first/u);
  assert.deepEqual(cmsState(), stateBeforeFailure);
  assert.equal(first.pointer(), pointerBeforeFailure);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_cms_receipts WHERE operation_id = ?").get(secondPlan.operationId).count, 0);
  const releaseReceipt = await first.read("cms.release.apply", secondPlan);
  assert.equal(releaseReceipt.status, "published");
  assert.match(await (await first.pub("/posts/notice")).text(), /Published second/u);
  assert.deepEqual(await first.read("cms.release.apply", secondPlan), releaseReceipt);
  assert.equal((await first.read("cms.release.status", { operationId: secondPlan.operationId })).delivery.state, "delivered");
  assert.match((await first.read("cms.release.snapshot", { releaseId })).snapshot.items[0].values.title, /Published first/u);

  for (let i = 0; i < 10; i++) await createDraft(first, schemaRevision);
  const page = await first.read("cms.items.list", { collectionId: "posts", deleted: false });
  assert.equal(page.items.length, 10);
  assert.ok(page.nextCursor);
  assert.equal((await other.post("cms.items.list", { collectionId: "posts", deleted: false, cursor: page.nextCursor })).status, 404);
  assert.equal((await first.post("cms.items.list", { collectionId: "posts", deleted: false, cursor: page.nextCursor }, { token: h.otherToken })).status, 404);
  assert.equal((await first.read("cms.items.list", { collectionId: "posts", deleted: false, cursor: page.nextCursor })).items.length, 1);
});

// Studio 内サイトの CMS を鎌倉と同じコレクション画面で使う adapter（#678）。実際の Worker で、保存・公開・取り下げ・削除を通す。
const adapterBundle = await build({
  stdin: { contents: 'export { createManagedCmsAdapter, publishCmsItemWithTranslation } from "./studio/managed-cms-adapter.ts"; export { managedLivePreviewPageUrl } from "./studio/managed-live-preview-links.ts";', resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
  bundle: true, format: "esm", platform: "node", target: "node22", write: false
});
const { createManagedCmsAdapter, publishCmsItemWithTranslation, managedLivePreviewPageUrl } = await import(`data:text/javascript;base64,${Buffer.from(adapterBundle.outputFiles[0].contents).toString("base64")}`);
function managedAdapter(h, site, livePreviewUrl = null) {
  const requests = [];
  const fetcher = (input, init = {}) => {
    const url = new URL(String(input), MANAGEMENT_ORIGIN), headers = new Headers(init.headers);
    headers.set("Cf-Access-Jwt-Assertion", h.ownerToken);
    if (init.body !== undefined) { headers.set("Origin", MANAGEMENT_ORIGIN); headers.set("Sec-Fetch-Site", "same-origin"); }
    requests.push({ method: init.method ?? "GET", path: url.pathname, key: headers.get("X-Studio-Operation-Key") });
    return worker.fetch(new Request(url, { method: init.method ?? "GET", headers, ...(init.body === undefined ? {} : { body: init.body }) }), h.env);
  };
  const assets = { resolveAssets: async () => ({}), uploadAsset: async () => ({ status: "rejected", reason: "invalid" }) };
  return { adapter: createManagedCmsAdapter({ projectId: site.projectId, siteId: site.siteId, publicOrigin: PUBLIC_ORIGIN, livePreviewUrl, assets, origin: MANAGEMENT_ORIGIN, fetch: fetcher }), requests,
    // 英語の画面の「公開する」。
    publishFromEnglish: (target) => publishCmsItemWithTranslation({ projectId: site.projectId, siteId: site.siteId, origin: MANAGEMENT_ORIGIN, fetch: fetcher }, target) };
}

test("共有プレビューのページ URL は cookie scope 内に保ち、パス逸脱を拒否する", () => {
  const base = "https://draft.example.test/live/demo-site/?token=AAAAAAAAAAAAAAAAAAAAAA";
  assert.equal(managedLivePreviewPageUrl(base, "/cms/posts/article"), "https://draft.example.test/live/demo-site/cms/posts/article?token=AAAAAAAAAAAAAAAAAAAAAA");
  assert.equal(managedLivePreviewPageUrl(base, "/"), base);
  for (const path of [null, "//attacker.example/path", "/../other", "/%2e%2e/other", "/foo%2fbar", "/foo?redirect=1", "/foo#hash"]) {
    assert.equal(managedLivePreviewPageUrl(base, path), null, String(path));
  }
});

testWithD1("Studio-native CMS runs in the shared collection screen: save, publish, withdraw and delete to the trash (#678)", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "shared-screen-cms");
  const livePreviewUrl = "https://draft.example.test/live/shared-screen-cms/?token=AAAAAAAAAAAAAAAAAAAAAA";
  const { adapter, requests } = managedAdapter(h, site, livePreviewUrl);
  const signal = new AbortController().signal;
  const schema = await adapter.loadSchema(signal);
  assert.equal(schema.status, "ready");
  assert.deepEqual(schema.collections.map(({ id }) => id), ["posts"]);

  const created = await adapter.createItem({ collectionId: "posts" }, signal);
  assert.equal(created.status, "created");
  // 作った項目には 8 文字のアドレスが付き、書き始めからプレビューを開ける（STUDIO と同じ、#910）
  assert.match(created.item.values.slug, /^[a-km-np-z2-9]{8}$/u);
  assert.equal(adapter.previewUnavailable("posts", created.item), null);
  assert.equal(adapter.previewUrl("posts", created.item), `https://draft.example.test/live/shared-screen-cms/cms/posts/${created.item.values.slug}?token=AAAAAAAAAAAAAAAAAAAAAA`);
  // 中央はタイトルと本文だけ、ほかの欄は右の列（定義の placement によらず型で決める）
  assert.deepEqual(schema.collections[0].fields.map(({ key, placement }) => [key, placement]),
    schema.collections[0].fields.map(({ key, type }) => [key, key === schema.collections[0].titleField || type === "richText" || type === "gallery" ? "main" : "side"]));
  const itemId = created.item.id;
  const saved = await adapter.saveDraft({ collectionId: "posts", itemId, version: created.item.version,
    values: { ...created.item.values, title: "共通の画面の記事", slug: "shared-screen", body: "本文です。" } }, signal);
  assert.equal(saved.status, "saved");
  assert.equal(saved.item.values.title, "共通の画面の記事");
  assert.equal(adapter.previewUrl("posts", saved.item), "https://draft.example.test/live/shared-screen-cms/cms/posts/shared-screen?token=AAAAAAAAAAAAAAAAAAAAAA",
    "共有プレビューは未公開の項目の現在のパスを開く");
  assert.equal(adapter.previewUnavailable("posts", saved.item), null);
  const { adapter: disabledPreview } = managedAdapter(h, site, null);
  await disabledPreview.loadSchema(signal);
  assert.equal(disabledPreview.previewUrl("posts", saved.item), null, "共有リンクが無効なとき公開 URL へ誘導しない");
  assert.match(disabledPreview.previewUnavailable("posts", saved.item).message, /ライブプレビューを有効/u);
  const stale = await adapter.saveDraft({ collectionId: "posts", itemId, version: created.item.version, values: saved.item.values }, signal);
  assert.equal(stale.status, "conflict", "古い版の保存は競合として最新を返す");
  assert.equal(stale.item.version, saved.item.version);
  assert.deepEqual(parseCollectionPublicUrls(await adapter.loadPublicUrls({ collectionId: "posts", itemId }, signal)), { source: null, target: null }, "公開していない項目に URL は無い");

  const readsBefore = requests.filter(({ path }) => path.includes("cms.read/")).length;
  const published = await adapter.publish({ collectionId: "posts", itemId, version: saved.item.version }, signal);
  assert.equal(published.status, "published", "公開はその場で完了する");
  assert.equal(published.item.status, "published");
  assert.equal(requests.filter(({ path }) => path.includes("cms.read/")).length, readsBefore, "公開の応答の項目を使い、読み直さない");
  assert.equal(published.notice, undefined, "英語の訳がまだ無い項目では、何も添えない（英語は公開の必須ではない）");
  assert.match(await (await site.pub("/posts/shared-screen")).text(), /共通の画面の記事/u);
  const listed = await adapter.listItems({ collectionId: "posts" }, signal);
  assert.equal(listed.items.find(({ id }) => id === itemId)?.status, "published");

  // 公開中の URL は、アドレスの変更を公開するまで、いまサイトで開ける URL のまま。
  const publicUrl = async () => parseCollectionPublicUrls(await adapter.loadPublicUrls({ collectionId: "posts", itemId }, signal)).source;
  const publicStatus = async (url) => (await publishedSiteRequest(new Request(url, { headers: { "Cache-Control": "no-cache" } }), h.env)).status;
  const liveUrl = `${PUBLIC_ORIGIN}/s/shared-screen-cms/cms/posts/shared-screen`;
  assert.equal(await publicUrl(), liveUrl);
  assert.equal(await publicStatus(liveUrl), 200);
  const renamed = await adapter.saveDraft({ collectionId: "posts", itemId, version: published.item.version, values: { ...published.item.values, slug: "renamed" } }, signal);
  assert.equal(renamed.status, "saved");
  assert.equal(await publicUrl(), liveUrl, "まだ公開していないアドレスは出さない");
  const republished = await adapter.publish({ collectionId: "posts", itemId, version: renamed.item.version }, signal);
  assert.equal(await publicUrl(), `${PUBLIC_ORIGIN}/s/shared-screen-cms/cms/posts/renamed`);
  assert.equal(await publicStatus(await publicUrl()), 200);
  const restored = await adapter.saveDraft({ collectionId: "posts", itemId, version: republished.item.version, values: published.item.values }, signal);
  const live = await adapter.publish({ collectionId: "posts", itemId, version: restored.item.version }, signal);
  assert.equal(await publicUrl(), liveUrl);

  const withdrawn = await adapter.unpublish({ collectionId: "posts", itemId, version: live.item.version }, signal);
  assert.equal(withdrawn.status, "saved");
  assert.equal(withdrawn.item.status, "draft");
  assert.equal((await site.pub("/posts/shared-screen")).status, 404, "取り下げるとサイトから外れる");
  assert.equal(await publicUrl(), null, "取り下げた項目に URL は無い");

  const again = await adapter.publish({ collectionId: "posts", itemId, version: withdrawn.item.version }, signal);
  assert.equal(again.status, "published");
  const removed = await adapter.remove({ collectionId: "posts", itemId, version: again.item.version }, signal);
  assert.deepEqual(removed, { status: "removed" }, "公開中の項目も、取り下げてからごみ箱へ移す");
  assert.equal((await site.pub("/posts/shared-screen")).status, 404);
  const trash = await site.read("cms.items.list", { collectionId: "posts", deleted: true });
  assert.deepEqual(trash.items.map(({ id }) => id), [itemId], "削除した項目はごみ箱から戻せる");
  assert.equal((await adapter.loadItem({ collectionId: "posts", itemId }, signal)).status, "not_found");
  assert.equal((await site.post("cms.items.public-urls", { collectionId: "posts", itemId })).status, 404, "ごみ箱の項目には答えない");
  assert.ok(requests.filter(({ path }) => path.endsWith("/cms.release.apply")).every(({ key }) => key === null), "公開計画の適用に別の操作キーを送らない");
  assert.deepEqual(await adapter.uploadImage({ collectionId: "posts", file: new Blob(["x"], { type: "image/png" }) }, signal), { status: "rejected", reason: "unsupported" });

  // 予約公開は無い（#528）。予約の取り消しの入口も無い。
  assert.equal(adapter.cancelSchedule, undefined);
});

testWithD1("Studio-native CMS image fields choose from the asset library and keep the reference when the URL cannot be resolved (#678)", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "shared-screen-assets");
  const fetcher = (input, init = {}) => {
    const url = new URL(String(input), MANAGEMENT_ORIGIN), headers = new Headers(init.headers);
    headers.set("Cf-Access-Jwt-Assertion", h.ownerToken);
    if (init.body !== undefined) { headers.set("Origin", MANAGEMENT_ORIGIN); headers.set("Sec-Fetch-Site", "same-origin"); }
    return worker.fetch(new Request(url, { method: init.method ?? "GET", headers, ...(init.body === undefined ? {} : { body: init.body }) }), h.env);
  };
  const asset = { provider: "studio-upload", id: "asset-1", siteId: site.siteId, kind: "image", status: "ready", name: "photo.jpg", mimeType: "image/jpeg",
    bytes: 10, alt: "", version: "1", updatedAt: "2026-12-01T00:00:00.000Z" };
  let resolveFails = true;
  const assets = {
    resolveAssets: async () => { if (resolveFails) throw new Error("temporary"); return { "studio-upload:asset-1": { src: "/assets/photo.jpg" } }; },
    uploadAsset: async () => ({ status: "uploaded", asset: { ...asset, width: 1200, height: 800 } }),
  };
  let picks = 0, answer = asset;
  const options = { projectId: site.projectId, siteId: site.siteId, publicOrigin: PUBLIC_ORIGIN, assets, origin: MANAGEMENT_ORIGIN, fetch: fetcher };
  const signal = new AbortController().signal;
  const plain = createManagedCmsAdapter(options);
  assert.equal(plain.chooseAsset, undefined, "素材の画面が無いホストでは、ファイルを選んで上げる");
  const uploaded = parseCollectionUploadResult(await plain.uploadAsset({ collectionId: "posts", file: new Blob(["x"], { type: "image/jpeg" }) }, signal));
  assert.deepEqual(uploaded, { status: "uploaded", reference: { provider: "studio-upload", id: "asset-1" }, width: 1200, height: 800 },
    "URL が引けなくても、上げた素材の参照は返す（null の URL で全体を失敗にしない）");

  const adapter = createManagedCmsAdapter({ ...options, chooseAsset: async () => { picks += 1; return answer; } });
  resolveFails = false;
  const chosen = parseCollectionChooseResult(await adapter.chooseAsset({ collectionId: "posts", fieldKey: "cover" }, signal));
  assert.deepEqual(chosen, { status: "chosen", reference: { provider: "studio-upload", id: "asset-1" }, url: "/assets/photo.jpg" });
  assert.equal(adapter.imageUrl({ provider: "studio-upload", id: "asset-1" }, 480), "/assets/photo.jpg", "選んだ素材はすぐ表示できる");
  answer = null;
  assert.deepEqual(await adapter.chooseAsset({ collectionId: "posts", fieldKey: "cover" }, signal), { status: "cancelled" });
  assert.equal(picks, 2);
});

testWithD1("the English screen's 公開する and cms-publish release Japanese and English in one commit, and Japanese alone without English (#528)", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "english-with-japanese");
  const { schemaRevision } = await site.read("cms.schema.read");
  const draft = await saveDraft(site, await createDraft(site, schemaRevision), "海辺の朝", "morning");
  const itemKey = cmsLocalizationItemKey("posts", draft.itemId);
  // 日本語をまだ公開していない項目にも、英語の訳を入れられる。
  for (const unit of parseLocalizationItemResult(await site.read("cms.localization.items.read", { itemKey }), itemKey).item.units) {
    const operationId = crypto.randomUUID();
    const value = unit.label === "タイトル" ? "Morning by the sea" : unit.singleLine ? "morning-en" : "A quiet morning.";
    await site.read("cms.localization.items.command", { itemKey, operationId, action: "set-value", unitId: unit.unitId,
      expectedVersion: unit.version, expectedSourceVersion: draft.revision, value }, { headers: headers(operationId) });
  }
  const publications = () => h.sqlite.prepare("SELECT count(*) AS count FROM managed_site_publication_history WHERE site_id = ?").get(site.siteId).count;
  const before = publications();
  const { publishFromEnglish, requests } = managedAdapter(h, site);
  assert.deepEqual(await publishFromEnglish({ collectionId: "posts", itemId: draft.itemId }), { error: false, text: "日本語と英語を公開しました。" });
  assert.equal(publications(), before + 1, "Japanese and English switch in one commit");
  assert.ok(requests.some(({ path }) => path.endsWith(`/cms.publish-now/posts/${draft.itemId}`)), "the English screen calls the item publication");
  assert.equal(requests.filter(({ path }) => /localization\.release/u.test(path)).length, 0, "there is no English-only release call");
  const english = (await site.read("cms.localization.release.current")).snapshot;
  assert.deepEqual(english.items.map(({ itemId, sourceRevision }) => [itemId, sourceRevision]), [[draft.itemId, draft.revision]]);
  const publicPage = (path) => publishedSiteRequest(new Request(`${PUBLIC_ORIGIN}/s/english-with-japanese${path}`, { headers: { "Cache-Control": "no-cache" } }), h.env);
  const japaneseHtml = await (await publicPage("/cms/posts/morning")).text(), englishHtml = await (await publicPage("/en/cms/posts/morning-en")).text();
  assert.match(japaneseHtml, /海辺の朝/u);
  assert.match(englishHtml, /Morning by the sea/u);
  assert.match(japaneseHtml, /hreflang="en" href="[^"]*\/en\/cms\/posts\/morning-en"/u);
  assert.match(englishHtml, /hreflang="ja" href="[^"]*\/cms\/posts\/morning"/u);
  const sitemap = await (await publicPage("/sitemap.xml")).text();
  assert.match(sitemap, /\/cms\/posts\/morning</u);
  assert.match(sitemap, /\/en\/cms\/posts\/morning-en</u);
  const root = `${PUBLIC_ORIGIN}/s/english-with-japanese`;
  assert.deepEqual(await site.read("cms.items.public-urls", { collectionId: "posts", itemId: draft.itemId }),
    { status: "ready", source: `${root}/cms/posts/morning`, target: `${root}/en/cms/posts/morning-en` });

  // 英語の無い項目は、日本語だけを公開し、理由を警告で返す（cms-publish）。
  const other = await saveDraft(site, await createDraft(site, schemaRevision), "夕方の港", "evening");
  const japaneseOnly = await publishCmsItem(site, other);
  assert.deepEqual(japaneseOnly.locales, ["ja"]);
  assert.deepEqual(japaneseOnly.warnings.map(({ code }) => code), ["translation-missing"]);
  assert.equal((await publicPage("/cms/posts/evening")).status, 200);
  assert.deepEqual(await site.read("cms.items.public-urls", { collectionId: "posts", itemId: other.itemId }),
    { status: "ready", source: `${root}/cms/posts/evening`, target: null }, "英語を公開していなければ、英語の URL は無い");
  assert.deepEqual((await site.read("cms.localization.release.current")).snapshot.items.map(({ itemId }) => itemId), [draft.itemId]);
  // 英語の画面から押しても、英語が無ければ理由を出す（日本語は公開済みのまま）。
  const refused = await publishFromEnglish({ collectionId: "posts", itemId: other.itemId });
  assert.equal(refused.error, true);
  assert.match(refused.text, /英語の訳がまだありません/u);
});

testWithD1("withdrawing a Japanese item withdraws its English page in the same commit, and a definition change re-releases both languages (#528)", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "withdraw-english");
  const { schemaRevision } = await site.read("cms.schema.read");
  const translate = async (draft, english, slug) => {
    const itemKey = cmsLocalizationItemKey("posts", draft.itemId);
    for (const unit of parseLocalizationItemResult(await site.read("cms.localization.items.read", { itemKey }), itemKey).item.units) {
      const operationId = crypto.randomUUID();
      await site.read("cms.localization.items.command", { itemKey, operationId, action: "set-value", unitId: unit.unitId, expectedVersion: unit.version,
        expectedSourceVersion: draft.revision, value: unit.label === "タイトル" ? english : unit.singleLine ? slug : "English body." }, { headers: headers(operationId) });
    }
  };
  const morning = await saveDraft(site, await createDraft(site, schemaRevision), "朝の海", "morning");
  const evening = await saveDraft(site, await createDraft(site, schemaRevision), "夕方の港", "evening");
  await translate(morning, "Morning sea", "morning-en");
  await translate(evening, "Evening harbor", "evening-en");
  for (const item of [morning, evening]) assert.deepEqual((await publishCmsItem(site, item)).locales, ["ja", "en"]);
  const page = (path) => publishedSiteRequest(new Request(`${PUBLIC_ORIGIN}/s/withdraw-english${path}`, { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal((await page("/en/cms/posts/morning-en")).status, 200);

  // 定義の変更は、サイトの公開で日英の公開中の項目を新しい定義の release にする。訳は新しい日本語の版に結び付く。
  const nextSchema = await applyCmsSchema(site, (definition) => {
    definition.collections[0].fields.push({ fieldId: "subtitle", key: "subtitle", label: "副題", type: "text", placement: "main" });
  });
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const pending = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
  assert.ok(pending.changes.some(({ id }) => id === "cms-schema"));
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: pending.version }), 200)).status, "released");
  const japanese = (await site.read("cms.release.current")).snapshot, english = (await site.read("cms.localization.release.current")).snapshot;
  assert.equal(japanese.schema.schemaRevision, nextSchema);
  assert.equal(english.schema.schemaRevision, nextSchema);
  assert.deepEqual(english.items.map(({ itemId, sourceRevision }) => [itemId, sourceRevision]),
    japanese.items.map(({ itemId, revision }) => [itemId, revision]), "the English items follow the re-released Japanese revisions");
  assert.match(await (await page("/en/cms/posts/morning-en")).text(), /Morning sea/u);
  const morningKey = cmsLocalizationItemKey("posts", morning.itemId);
  assert.equal(parseLocalizationItemResult(await site.read("cms.localization.items.read", { itemKey: morningKey }), morningKey).item.state, "reviewed",
    "moving the published values to the new definition does not make the translation stale");

  // 日本語を取り下げると、英語の公開中の版からも同じ確定で外れる（GUI の確認には一言足す）。
  const { adapter } = managedAdapter(h, site), signal = new AbortController().signal;
  assert.equal(await adapter.unpublishNote({ collectionId: "posts", itemId: morning.itemId }, signal), "英語のページも非公開になります。");
  const publications = () => h.sqlite.prepare("SELECT count(*) AS count FROM managed_site_publication_history WHERE site_id = ?").get(site.siteId).count;
  const before = publications();
  const loaded = await adapter.loadItem({ collectionId: "posts", itemId: morning.itemId }, signal);
  const withdrawn = await adapter.unpublish({ collectionId: "posts", itemId: morning.itemId, version: loaded.item.version }, signal);
  assert.equal(withdrawn.status, "saved");
  assert.equal(publications(), before + 1, "Japanese and English are withdrawn by one commit");
  assert.equal((await page("/cms/posts/morning")).status, 404);
  assert.equal((await page("/en/cms/posts/morning-en")).status, 404);
  assert.deepEqual((await site.read("cms.localization.release.current")).snapshot.items.map(({ itemId }) => itemId), [evening.itemId]);
  const sitemap = await (await page("/sitemap.xml")).text();
  assert.doesNotMatch(sitemap, /morning/u);
  assert.match(sitemap, /\/en\/cms\/posts\/evening-en</u);
  const eveningHtml = await (await page("/cms/posts/evening")).text();
  assert.match(eveningHtml, /hreflang="en" href="[^"]*\/en\/cms\/posts\/evening-en"/u);
  assert.doesNotMatch(eveningHtml, /morning/u);
  assert.equal(await adapter.unpublishNote({ collectionId: "posts", itemId: morning.itemId }, signal), null, "no English page is left to mention");
  // CLI の取り下げ（cms-v2 の公開計画）も同じ。切り替えた言語を返す。
  const current = await site.read("cms.release.current");
  const plan = await releasePlan(site, nextSchema, current.snapshot.releaseId, []);
  const applied = await site.read("cms.release.apply", plan);
  assert.deepEqual(applied.result.locales, ["ja", "en"]);
  assert.equal((await page("/en/cms/posts/evening-en")).status, 404);
});

testWithD1("a Japanese detail template removes the English generic CMS details on the next publication and keeps new ones out (#776)", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "template-without-english");
  const { schemaRevision } = await site.read("cms.schema.read");
  const translate = async (draft, english, slug) => {
    const itemKey = cmsLocalizationItemKey("posts", draft.itemId);
    for (const unit of parseLocalizationItemResult(await site.read("cms.localization.items.read", { itemKey }), itemKey).item.units) {
      const operationId = crypto.randomUUID();
      await site.read("cms.localization.items.command", { itemKey, operationId, action: "set-value", unitId: unit.unitId, expectedVersion: unit.version,
        expectedSourceVersion: draft.revision, value: unit.label === "タイトル" ? english : unit.singleLine ? slug : "English body." }, { headers: headers(operationId) });
    }
  };
  const page = (path) => publishedSiteRequest(new Request(`${PUBLIC_ORIGIN}/s/template-without-english${path}`, { headers: { "Cache-Control": "no-cache" } }), h.env);
  const morning = await saveDraft(site, await createDraft(site, schemaRevision), "朝の海", "morning");
  await translate(morning, "Morning sea", "morning-en");
  assert.deepEqual((await publishCmsItem(site, morning)).locales, ["ja", "en"]);
  assert.equal((await page("/en/cms/posts/morning-en")).status, 200, "without any template the English generic detail is published");

  // 日本語にだけ詳細テンプレートを置いて公開する（英語のテンプレートは無い）。
  const api = "/api/projects/" + site.projectId + "/sites/" + site.siteId + "/editor";
  const browser = (method, path, input, options) => h.send(MANAGEMENT_ORIGIN, method, api + path, input, options);
  const { page: detailPage } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Article", path: "/articles" });
  const detail = await body(await browser("GET", "/" + detailPage.pageId), 200);
  const cmsBindings = { schemaVersion: 1, siteId: site.siteId, pageId: detailPage.pageId, locale: "ja", lists: [],
    detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "article-title", fieldId: "title", target: "text" }] } };
  const document = { ...detail.document, body: [{ type: "element", id: "article-title", tag: "h1", children: [{ type: "text", text: "Title" }] }] };
  assert.equal((await body(await browser("PUT", "/" + detailPage.pageId + "/draft", { expectedVersion: detail.version, document, cmsBindings }), 200)).status, "saved");
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  assert.equal((await page("/articles/morning")).status, 200);
  assert.equal((await page("/cms/posts/morning")).status, 301);
  for (const path of ["/en/cms/posts/morning-en", "/en/cms/posts", "/en/cms"]) assert.equal((await page(path)).status, 404, path);

  // 次の項目の公開でも、英語の汎用の詳細は作らない。
  const evening = await saveDraft(site, await createDraft(site, schemaRevision), "夕方の港", "evening");
  await translate(evening, "Evening harbor", "evening-en");
  assert.deepEqual((await publishCmsItem(site, evening)).locales, ["ja", "en"]);
  assert.equal((await page("/articles/evening")).status, 200);
  assert.equal((await page("/en/cms/posts/evening-en")).status, 404);
  const sitemap = await (await page("/sitemap.xml")).text();
  assert.match(sitemap, /\/articles\/evening</u);
  assert.doesNotMatch(sitemap, /\/en\/cms/u);
});

testWithD1("an English list leaves out items whose English detail template is private, and shows them once it is public (#780)", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "list-without-english-detail");
  const target = { projectId: site.projectId, siteId: site.siteId, verificationOrigin: h.env.PUBLIC_SITES_PREVIEW_ORIGIN };
  const schema = await site.read("cms.schema.read");
  const collection = schema.collections[0];
  const field = (key) => collection.fields.find((entry) => entry.key === key).fieldId;
  const origin = "https://migration-english-list.example.test", siteId = "fixture-english-list";
  const document = (pageId, locale, title, nodes = []) => ({ document: { schemaVersion: 1, siteId, pageId, locale, revision: 1, title, tokens: {}, body: nodes } });
  const component = (block) => [{ type: "component", id: "cms", block, props: {} }];
  const template = (pageId, locale) => ({ ...document(pageId, locale, "記事", component("KamakuraCmsDetail")),
    sourceBlocks: { KamakuraCmsDetail: { props: {} } }, replacements: [{ nodeId: "cms", kind: "cms-detail",
      body: [{ type: "element", id: "story-title", tag: "h1", children: [] }],
      binding: { collectionId: collection.id, slugFieldId: collection.slugField, fields: [{ nodeId: "story-title", fieldId: field("title"), target: "text" }] } }] });
  // 英語のトップに、英語の記事の詳細へリンクする一覧を置く。
  const englishHome = { ...document("home-source", "en", "Home", component("KamakuraCmsList")), sourceBlocks: { KamakuraCmsList: { props: {} } },
    replacements: [{ nodeId: "cms", kind: "cms-list", body: [{ type: "element", id: "card", tag: "article", children: [
      { type: "element", id: "card-link", tag: "a", attrs: { href: "/en/stories" }, children: [{ type: "text", text: "Story" }] }] }],
      binding: { templateNodeId: "card", collectionId: collection.id, limit: 6, noindexWhenEmpty: true, fields: [
        { nodeId: "card-link", fieldId: field("title"), target: "text" }, { nodeId: "card-link", fieldId: collection.slugField, target: "detail-link", path: "/en/stories" }] } }] };
  const page = (path, locale, sourcePageId, version, visibility = "public") => ({ sourceUrl: origin + path, sourcePageId, path, locale, visibility,
    published: version, draft: version });
  const title = { [field("title")]: { value: "Story in English", reviewed: true } };
  const itemValues = { title: "記事", slug: "story", body: "本文" };
  // 記事の詳細テンプレートは、日本語は公開、英語は非公開。
  const source = { formatVersion: 1, origin, siteId, locale: "ja", assets: [], assetVariants: [],
    pages: [page("/", "ja", "home-source", document("home-source", "ja", "Home")), page("/en", "en", "home-source", englishHome),
      page("/stories", "ja", "stories-source", template("stories-source", "ja")),
      page("/en/stories", "en", "stories-en-source", template("stories-en-source", "en"), "private")],
    cms: { schema: { ...schema, siteId }, items: [{ collectionId: collection.id, itemId: "story", published: itemValues, draft: itemValues,
      translations: { targetLocale: "en", published: title, draft: title } }] },
    redirects: [], scheduled: [] };
  const bytes = Buffer.from(JSON.stringify(source));
  const prepared = await prepareKamakuraSiteImport(bytes, createHash("sha256").update(bytes).digest("hex"), target);
  await applyKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  await finalizeKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  const lookup = (path) => publishedSiteRequest(new Request(`${target.verificationOrigin}/s/list-without-english-detail${path}`,
    { headers: { "Cache-Control": "no-cache" } }), h.env);

  const renders = observeRenders(t);
  const hidden = await publishSite(h.send, site.siteId);
  assert.equal(hidden.status, "released");
  assert.deepEqual(hidden.warnings.filter(({ code }) => code === "broken-internal-link"), []);
  const hiddenHome = await (await lookup("/en")).text();
  assert.doesNotMatch(hiddenHome, /Story in English|\/en\/stories\/story/u, "the English item without an English detail page is not listed");
  assert.match(hiddenHome, /name="robots" content="noindex, nofollow"/u, "the list counts as empty after leaving the item out");
  assert.equal((await lookup("/en/stories/story")).status, 404);
  assert.equal((await lookup("/stories/story")).status, 200);
  // 取込の後の最初の公開の記録がそろうまで、もう1回公開する。以後は入力の変わった route だけを描く。
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  renders.take();

  // 英語のテンプレートを公開すると、一覧のページも描き直して英語の記事を出す。
  const api = "/api/projects/" + site.projectId + "/sites/" + site.siteId + "/editor";
  const browser = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, api + path, input);
  const englishHomeId = prepared.mapping.pages.find(({ path }) => path === "/en").pageId;
  const draftList = await body(await browser("GET", `/${englishHomeId}/cms-list-data`), 200);
  assert.deepEqual(draftList.items.map(({ locale, values }) => [locale, values[field("title")]]), [["en", "Story in English"]]);
  const englishTemplate = prepared.mapping.pages.find(({ path }) => path === "/en/stories").pageId;
  await pageChange(browser, { action: "visibility", target: { siteId: site.siteId, pageId: englishTemplate, locale: "en" }, visibility: "public" });
  const shown = await publishSite(h.send, site.siteId);
  assert.equal(shown.status, "released");
  const drawn = renders.take();
  assert.ok(drawn.includes("/en"), "the English home is drawn again when its item gains a detail page");
  assert.equal(drawn.includes("/"), false, "a page without the list is not drawn again");
  assert.deepEqual(shown.warnings.filter(({ code }) => code === "broken-internal-link"), []);
  const shownHome = await (await lookup("/en")).text();
  assert.match(shownHome, /href="[^"]*\/en\/stories\/story"[^>]*>Story in English</u);
  assert.match(shownHome, /name="robots" content="index, follow"/u);
  assert.equal((await lookup("/en/stories/story")).status, 200);
});

testWithD1("Studio CMS public routes preserve uppercase slug segments", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "uppercase-cms-route");
  const { schemaRevision } = await site.read("cms.schema.read");
  const draft = await createDraft(site, schemaRevision);
  const saved = await saveDraft(site, draft, "Legacy route", "Legacy-Case");
  const plan = await releasePlan(site, schemaRevision, null, [saved]);
  await site.read("cms.release.apply", plan);
  assert.equal((await site.read("cms.release.status", { operationId: plan.operationId })).delivery.state, "delivered");

  const current = await site.read("cms.release.current");
  assert.equal(current.snapshot.items[0].path, "/cms/posts/Legacy-Case");
  const response = await site.pub("/posts/Legacy-Case");
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Legacy route/u);
  assert.equal((await site.pub("/posts/legacy-case")).status, 404);
});

testWithD1("Studio CMS CLI actor, release in the request, deletion and database/R2 restore", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "restore-cms");
  const schema = await site.read("cms.schema.read");
  const addGrant = h.sqlite.prepare(`INSERT INTO studio_cli_grants
    (client_id, project_id, site_id, capability, delegated_by_subject, expires_at) VALUES (?, ?, ?, ?, ?, unixepoch() + 600)`);
  for (const capability of ["cms.read", "cms.edit", "cms.publish"]) addGrant.run(SERVICE_CLIENT, site.projectId, site.siteId, capability, OWNER);
  const service = { service: true, token: h.serviceToken };
  const create = { operationId: crypto.randomUUID() };
  const legacyDraft = (await body(await site.cli("POST", "cms.create/posts", create, service), 200)).item;
  assert.deepEqual((await body(await site.cli("POST", "cms.create/posts", create, service), 200)).item, legacyDraft);
  const legacySave = await body(await site.cli("PUT", `cms.save/posts/${legacyDraft.id}`, {
    operationId: crypto.randomUUID(), expectedVersion: legacyDraft.version, values: values("Initial public")
  }, service), 200);
  const operationId = crypto.randomUUID(), expectedVersion = legacySave.item.version;
  const path = `cms.publish-now/posts/${legacyDraft.id}`;
  const input = { operationId, expectedVersion };
  assert.deepEqual(await body(await site.cli("POST", path, { ...input, expectedVersion: legacyDraft.version }, service), 409), { error: "version_conflict" });
  const attempts = await Promise.all([site.cli("POST", path, input, service), site.cli("POST", path, input, service)]);
  const applied = await body(attempts[0], 200);
  assert.deepEqual(await body(attempts[1], 200), applied);
  assert.deepEqual(await body(await site.cli("POST", path, { ...input, redirect: true }, service), 409), { error: "duplicate_operation" });
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_cms_receipts WHERE site_id = ? AND operation_id = ?").get(site.siteId, operationId).count, 1);
  // 公開はこの要求の中で終わり、応答は公開済みの項目（#528）。
  assert.equal(applied.status, "published");
  assert.equal(applied.item.status, "published");
  assert.equal(typeof applied.item.publishedAt, "string");
  assert.match(await (await site.pub("/posts/notice")).text(), /Initial public/u);
  const status = await body(await site.cli("GET", `cms.operation-status/${operationId}`, undefined, service), 200);
  assert.deepEqual(status, { status: "completed", operationId, httpStatus: 200, result: applied });
  h.sqlite.prepare("DELETE FROM studio_cli_grants WHERE client_id = ? AND capability = 'cms.read'").run(SERVICE_CLIENT);
  assert.equal((await site.cli("GET", `cms.read/posts/${legacyDraft.id}`, undefined, service)).status, 403);
  const editRoot = `/api/edit/v2/sites/${site.siteId}`;
  const readInput = { siteId: site.siteId, collectionId: "posts", itemId: legacyDraft.id };
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", `${editRoot}/operations/cms.items.read`, readInput, { cli: true, ...service })).status, 403);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", `${editRoot}/operations/cms.items.read`, readInput, { cli: true })).status, 200);

  const initial = (await site.read("cms.items.read", { collectionId: "posts", itemId: legacyDraft.id })).item;
  const pinned = await saveDraft(site, initial, "Planned version");
  const { snapshot: current } = await site.read("cms.release.current");
  assert.equal(current.items[0].revision, initial.revision);
  // 計画の適用は要求の中で公開まで終える。計画の後に保存した下書きは混ぜない。
  const releasePlanned = await releasePlan(site, schema.schemaRevision, current.releaseId, [pinned]);
  const latest = await saveDraft(site, pinned, "Draft after planning");
  const { result: schedule } = await site.read("cms.release.apply", releasePlanned);
  const publiclyServed = await (await site.pub("/posts/notice")).text();
  assert.match(publiclyServed, /Planned version/u);
  assert.doesNotMatch(publiclyServed, /Draft after planning/u);

  const backupDir = await mkdtemp(join(tmpdir(), "niho-cms-restore-"));
  t.after(() => rm(backupDir, { recursive: true, force: true }));
  const backupFile = join(backupDir, "registry.db"), r2Export = join(backupDir, "objects.json");
  h.sqlite.prepare("VACUUM INTO ?").run(backupFile);
  await writeFile(r2Export, JSON.stringify([...h.objects]));

  assert.equal((await site.post("cms.items.remove", versioned(latest), { headers: headers() })).status, 409);
  const withdraw = await releasePlan(site, schema.schemaRevision, schedule.releaseId, []);
  await site.read("cms.release.apply", withdraw);
  assert.equal((await site.pub("/posts/notice")).status, 404);
  await site.read("cms.items.remove", versioned(latest), { headers: headers() });
  assert.equal((await site.post("cms.items.read", { collectionId: "posts", itemId: latest.itemId })).status, 404);
  assert.equal((await site.read("cms.items.list", { collectionId: "posts", deleted: true })).items[0].id, latest.itemId);
  await site.read("cms.items.restore", versioned(latest), { headers: headers() });
  assert.equal((await site.read("cms.items.read", { collectionId: "posts", itemId: latest.itemId })).item.revision, latest.revision);
  assert.equal((await site.pub("/posts/notice")).status, 404);

  const restored = await fixture(t, { cms: true, restore: backupFile, restoredObjects: JSON.parse(await readFile(r2Export, "utf8")) });
  assert.equal(await (await restored.send(PUBLIC_ORIGIN, "GET", "/s/restore-cms/cms/posts/notice", undefined, { auth: false })).text(), publiclyServed);
  const restoredSnapshot = await body(await restored.send(MANAGEMENT_ORIGIN, "POST", `${site.endpoint}/cms.release.snapshot`,
    { siteId: site.siteId, releaseId: schedule.releaseId }), 200);
  assert.equal(restoredSnapshot.snapshot.items[0].revision, pinned.revision);
  const restoredDraft = await body(await restored.send(MANAGEMENT_ORIGIN, "POST", `${site.endpoint}/cms.items.read`,
    { siteId: site.siteId, collectionId: "posts", itemId: latest.itemId }), 200);
  assert.equal(restoredDraft.item.revision, latest.revision);
  assert.equal((await restored.send(MANAGEMENT_ORIGIN, "POST", `${site.endpoint}/cms.release.snapshot`,
    { siteId: site.siteId, releaseId: schedule.releaseId }, { token: restored.otherToken })).status, 403);
  const restoredReceipt = await body(await restored.send(MANAGEMENT_ORIGIN, "POST", `${site.endpoint}/cms.release.apply`,
    { siteId: site.siteId, ...releasePlanned }), 200);
  assert.equal(restoredReceipt.result.releaseId, schedule.releaseId);
});

testWithD1("retired external CMS delivery endpoint is unavailable", async (t) => {
  const h = await fixture(t, { cms: true });
  const response = await h.send(MANAGEMENT_ORIGIN, "GET", "/api/cms-delivery/v1/sites/retired/ja/snapshot");
  assert.equal(response.status, 404);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_cms_delivery_credentials").get().count, 0);

  // 配信の3表を消した後も、CMS の公開は続けられる。
  h.sqlite.exec(await readFile(new URL("../studio/post-deploy/0031_drop_managed_cms_delivery.sql", import.meta.url), "utf8"));
  assert.deepEqual(h.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'managed_cms_delivery_%'").all(), []);
  const site = await cmsSite(h, "retired-delivery");
  const { schemaRevision } = await site.read("cms.schema.read");
  const draft = await saveDraft(site, await createDraft(site, schemaRevision), "After delivery tables");
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, [draft]));
  assert.match(await (await site.pub("/posts/notice")).text(), /After delivery tables/u);
});

testWithD1("Kamakura import publishes rich text bodies and their translations as formatted HTML", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "migration-rich-text");
  const target = { projectId: site.projectId, siteId: site.siteId, verificationOrigin: h.env.PUBLIC_SITES_PREVIEW_ORIGIN };
  const schema = await site.read("cms.schema.read");
  const origin = "https://migration-rich.example.test", siteId = "fixture-rich";
  const richBody = '<h2 id="index_intro">見出し</h2><p>本文の<a href="https://example.test/">リンク</a></p><script>unsafe()</script>';
  const translatedBody = '<h2 id="index_intro">Heading</h2><p>Body with a <a href="https://example.test/">link</a></p>';
  const reviewed = { title: { value: "Translated title", reviewed: true }, slug: { value: "translated", reviewed: true },
    body: { value: translatedBody, reviewed: true } };
  const itemValues = { title: "記事", slug: "story", body: richBody };
  const document = (pageId, locale, title, nodes = []) => ({ document: { schemaVersion: 1, siteId, pageId, locale, revision: 1, title, tokens: {}, body: nodes } });
  const template = (pageId, locale) => ({ ...document(pageId, locale, "記事", [{ type: "component", id: "detail", block: "KamakuraCmsDetail", props: {} }]),
    sourceBlocks: { KamakuraCmsDetail: { props: {} } }, replacements: [{ nodeId: "detail", kind: "cms-detail",
      body: [{ type: "element", id: "story-body", tag: "div", children: [] }],
      binding: { collectionId: "posts", slugFieldId: schema.collections[0].slugField,
        fields: [{ nodeId: "story-body", fieldId: "body", target: "rich-text" }] } }] });
  const page = (path, locale, sourcePageId, version) => ({ sourceUrl: origin + path, sourcePageId, path, locale, visibility: "public",
    published: version, draft: version });
  const source = { formatVersion: 1, origin, siteId, locale: "ja", assets: [], assetVariants: [],
    pages: [page("/", "ja", "home-source", document("home-source", "ja", "Home")),
      page("/stories", "ja", "stories-source", template("stories-source", "ja")),
      page("/en/stories", "en", "stories-en-source", template("stories-en-source", "en"))],
    cms: { schema: { ...schema, siteId, collections: schema.collections.map((collection) => ({ ...collection,
      fields: collection.fields.map((field) => field.fieldId === "body" ? { fieldId: "body", key: "body", label: "本文", type: "richText", placement: "main" } : field) })) },
      items: [{ collectionId: "posts", itemId: "story", published: itemValues, draft: itemValues,
        translations: { targetLocale: "en", published: reviewed, draft: reviewed } }] },
    redirects: [], scheduled: [] };
  const bytes = Buffer.from(JSON.stringify(source));
  const prepared = await prepareKamakuraSiteImport(bytes, createHash("sha256").update(bytes).digest("hex"), target);
  await applyKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  await finalizeKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  assert.equal((await site.read("cms.localization.release.current")).snapshot.items.length, 1);
  const [storyKey] = (await site.read("cms.localization.items.list")).items.map(({ key }) => key);
  const storyUnits = (await site.read("cms.localization.items.read", { itemKey: storyKey })).item.units;
  assert.deepEqual(storyUnits.filter(({ format }) => format === "html").map(({ label }) => label), ["本文"],
    "the rich text body is an HTML unit that the GUI edits in the rich text editor (#708)");
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const pending = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
  assert.equal(pending.changes.some(({ reason }) => reason === "path"), false, "a site with no publication record does not report a URL change");
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish",
    { expectedVersion: pending.version }), 200)).status, "released");
  const publicHtml = async (path) => {
    const response = await publishedSiteRequest(new Request(`${target.verificationOrigin}/s/migration-rich-text${path}`,
      { headers: { "Cache-Control": "no-cache" } }), h.env);
    assert.equal(response.status, 200, path);
    return response.text();
  };
  for (const [path, heading] of [["/stories/story", "見出し"], ["/en/stories/translated", "Heading"]]) {
    const html = await publicHtml(path);
    assert.match(html, new RegExp(`<h2 [^>]*id="index_intro"[^>]*>${heading}</h2>`, "u"), path);
    // The element that receives the CMS body gets the body defaults (paragraph spacing, full width), not the rest of the page.
    const container = html.match(/:is\(\[data-nw-node="([A-Za-z][A-Za-z0-9_-]*)"\]\)>:where\(p\)\{margin:10px 0;min-height:1em\}/u);
    assert.ok(container, path);
    assert.match(html, new RegExp(`data-nw-node="${container[1]}"[^>]*><h2 `, "u"), path);
    assert.match(html, /<a [^>]*href="https:\/\/example\.test\/"/u, path);
    assert.doesNotMatch(html, /&lt;h2|unsafe\(\)/u, path);
  }
  assert.doesNotMatch(await publicHtml("/"), /:where\(p\)\{margin:10px 0;min-height:1em\}/u, "pages without a CMS body get no body defaults");
  const generic = await publishedSiteRequest(new Request(`${target.verificationOrigin}/s/migration-rich-text/cms/posts/story`,
    { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal(generic.status, 301, "the imported template owns the item's public URL");
  assert.match(generic.headers.get("Location"), /\/s\/migration-rich-text\/stories\/story$/u);
});

testWithD1("Kamakura import publishes English CMS details when only some fields are translated, with hreflang both ways", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "migration-partial-translation");
  const target = { projectId: site.projectId, siteId: site.siteId, verificationOrigin: h.env.PUBLIC_SITES_PREVIEW_ORIGIN };
  const schema = await site.read("cms.schema.read");
  const origin = "https://migration-partial.example.test", siteId = "fixture-partial";
  const collection = schema.collections[0];
  const field = (key) => collection.fields.find((entry) => entry.key === key).fieldId;
  // 訳はタイトルだけ。スラッグと本文には訳が無い（今のサイトは英語ページでも原文の値を出す）。
  const translations = { targetLocale: "en", published: { [field("title")]: { value: "Story in English", reviewed: true } },
    draft: { [field("title")]: { value: "Story in English", reviewed: true } } };
  // 訳の無い項目（other）への参照は、英語の release では外れる。
  const itemValues = { title: "記事", slug: "story", body: "本文", related: ["other"], audience: ["featured"] }, otherValues = { title: "別の記事", slug: "other", body: "本文", related: [] };
  const emptyValues = { title: "訳の無い記事", slug: "untranslated", body: "本文", related: [] };
  const related = { fieldId: "related", key: "related", label: "関連", type: "reference", multiple: true, collectionId: collection.id, placement: "side" };
  const audience = { fieldId: "audience", key: "audience", label: "Audience", type: "select", multiple: true, placement: "side",
    options: [{ id: "featured", label: "Featured" }, { id: "regular", label: "Regular" }] };
  const document = (pageId, locale, title, nodes = []) => ({ document: { schemaVersion: 1, siteId, pageId, locale, revision: 1, title, tokens: {}, body: nodes } });
  const template = (pageId, locale) => ({ ...document(pageId, locale, "記事", [{ type: "component", id: "detail", block: "KamakuraCmsDetail", props: {} }]),
    sourceBlocks: { KamakuraCmsDetail: { props: {} } }, replacements: [{ nodeId: "detail", kind: "cms-detail",
      body: [{ type: "element", id: "story-title", tag: "h1", children: [] }],
      binding: { collectionId: collection.id, slugFieldId: collection.slugField, fields: [{ nodeId: "story-title", fieldId: field("title"), target: "text" }] } }] });
  const page = (path, locale, sourcePageId, version) => ({ sourceUrl: origin + path, sourcePageId, path, locale, visibility: "public", published: version, draft: version });
  const source = { formatVersion: 1, origin, siteId, locale: "ja", assets: [], assetVariants: [],
    pages: [page("/", "ja", "home-source", document("home-source", "ja", "Home")),
      page("/about", "ja", "about-source", document("about-source", "ja", "会社案内")),
      page("/en/about", "en", "about-source", document("about-source", "en", "About us")),
      page("/stories", "ja", "stories-source", template("stories-source", "ja")),
      page("/en/stories", "en", "stories-en-source", template("stories-en-source", "en"))],
    cms: { schema: { ...schema, siteId, collections: schema.collections.map((entry) => entry.id === collection.id ? { ...entry, fields: [...entry.fields, related, audience] } : entry) },
      items: [{ collectionId: collection.id, itemId: "story", published: itemValues, draft: itemValues, translations },
        { collectionId: collection.id, itemId: "other", published: otherValues, draft: otherValues },
        // 訳が1つも無い版（{}）は、原文の値で埋めず、英語の release にも入れない。
        { collectionId: collection.id, itemId: "untranslated", published: emptyValues, draft: emptyValues,
          translations: { targetLocale: "en", published: {}, draft: {} } }] },
    redirects: [], scheduled: [] };
  const bytes = Buffer.from(JSON.stringify(source));
  const prepared = await prepareKamakuraSiteImport(bytes, createHash("sha256").update(bytes).digest("hex"), target);
  await applyKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  await finalizeKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  const english = (await site.read("cms.localization.release.current")).snapshot;
  assert.equal(english.items.length, 1, "only the partially translated item is in the English release; an empty translation is not filled");
  assert.deepEqual(english.items[0].values.related, [], "a reference to an untranslated item is left out of the English release");
  const japanese = (await site.read("cms.release.current")).snapshot;
  assert.equal(japanese.items.find(({ itemId }) => itemId === english.items[0].itemId).values.related.length, 1, "the Japanese release keeps it");
  assert.match(english.items[0].path, /\/story$/u, "the untranslated slug keeps the source value");
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const pending = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: pending.version }), 200)).status, "released");
  const publicHtml = async (path) => {
    const response = await publishedSiteRequest(new Request(`${target.verificationOrigin}/s/migration-partial-translation${path}`, { headers: { "Cache-Control": "no-cache" } }), h.env);
    assert.equal(response.status, 200, path);
    return response.text();
  };
  const japaneseDetail = await publicHtml("/stories/story"), englishDetail = await publicHtml("/en/stories/story");
  assert.match(englishDetail, /Story in English/u);
  assert.match(japaneseDetail, /<link rel="alternate" hreflang="en" href="[^"]*\/en\/stories\/story"/u);
  assert.match(englishDetail, /<link rel="alternate" hreflang="ja" href="[^"]*\/stories\/story"/u);
  const after = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
  assert.deepEqual(after.changes.filter(({ kind, reason }) => kind === "page" && reason === "visibility"), [], "the English template is published");
  const storyUrls = () => site.read("cms.items.public-urls", { collectionId: collection.id, itemId: english.items[0].itemId });
  const storyRoot = `${PUBLIC_ORIGIN}/s/migration-partial-translation`;
  assert.deepEqual(await storyUrls(), { status: "ready", source: `${storyRoot}/stories/story`, target: `${storyRoot}/en/stories/story` });

  const englishTemplateId = prepared.mapping.pages.find(({ path }) => path === "/en/stories").pageId;
  const englishTemplate = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${operations}pages.read/${englishTemplateId}?locale=en`), 200);
  assert.equal(englishTemplate.cmsBindings.detail.collectionId, collection.id);
  const templateSave = await body(await h.send(MANAGEMENT_ORIGIN, "POST", `${operations}pages.apply/${englishTemplateId}?locale=en`, {
    operationId: crypto.randomUUID(), baseVersion: englishTemplate.version, operations: [],
    cmsBindings: { ...englishTemplate.cmsBindings, detail: { ...englishTemplate.cmsBindings.detail, filter: { fieldId: "audience", excludes: "featured" } } }
  }), 200);
  assert.equal(templateSave.status, "applied");
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  const publishedTemplate = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${operations}pages.read/${englishTemplateId}?locale=en`), 200);
  assert.deepEqual(publishedTemplate.cmsBindings.detail.filter, { fieldId: "audience", excludes: "featured" });
  const excludedDetail = await publishedSiteRequest(new Request(`${target.verificationOrigin}/s/migration-partial-translation/en/stories/story`, {
    headers: { "Cache-Control": "no-cache" }
  }), h.env);
  assert.equal(excludedDetail.status, 404);
  // 絞り込みから外れた項目は、汎用の詳細を持つコレクションでは汎用のページで公開される。
  assert.deepEqual(await storyUrls(), { status: "ready", source: `${storyRoot}/stories/story`, target: `${storyRoot}/en/cms/posts/story` });
  assert.match(await publicHtml("/en/cms/posts/story"), /Story in English/u);
  assert.match(await publicHtml("/stories/story"), /記事/u);

  // GUI でも、英語のページの結び付けを読み、本文だけの編集と結び付けの変更を保存し、訳した値でプレビューできる。
  const templateEditor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor/${englishTemplateId}`;
  const browser = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, path, input);
  const options = await body(await browser("GET", templateEditor + "/cms-bindings"), 200);
  assert.ok(options.schema.collections.some(({ id }) => id === collection.id));
  const storyOption = options.items.find(({ itemId }) => itemId === english.items[0].itemId);
  assert.equal(storyOption.label, "記事", "the picker names items by the source title");
  const opened = await body(await browser("GET", templateEditor), 200);
  const retitled = await body(await browser("PUT", templateEditor + "/draft", { expectedVersion: opened.version,
    document: { ...opened.document, title: "Story" } }), 200);
  assert.equal(retitled.status, "saved", "an edit that leaves the bindings alone is saved");
  const reopened = await body(await browser("GET", templateEditor), 200);
  assert.deepEqual(reopened.cmsBindings, publishedTemplate.cmsBindings);
  const { filter: _filter, ...detail } = reopened.cmsBindings.detail, cmsBindings = { ...reopened.cmsBindings, detail };
  assert.equal((await body(await browser("PUT", templateEditor + "/draft", { expectedVersion: reopened.version, document: reopened.document, cmsBindings }), 200)).status, "saved");
  const rebound = await body(await browser("GET", templateEditor), 200);
  assert.equal(rebound.cmsBindings.detail.filter, undefined);
  const preview = { expectedVersion: rebound.version, document: rebound.document, cmsBindings,
    collectionId: collection.id, itemId: storyOption.itemId, revision: storyOption.revision };
  const { previewId } = await body(await browser("POST", templateEditor + "/cms-preview-plan", preview), 200);
  const previewed = await body(await browser("POST", templateEditor + "/cms-preview", { ...preview, previewId }), 200);
  assert.match(JSON.stringify(previewed.document.body), /Story in English/u, "the preview shows the translated value");
  // 結び付けを外して保存しても、原文のページと同じく付け直せる。
  const unbound = await body(await browser("PUT", templateEditor + "/draft", { expectedVersion: rebound.version, document: rebound.document, cmsBindings: null }), 200);
  assert.equal((await body(await browser("GET", templateEditor), 200)).cmsBindings, null, "the editor still offers bindings");
  const restored = await body(await browser("PUT", templateEditor + "/draft", { expectedVersion: unbound.version,
    document: { ...rebound.document, revision: unbound.revision }, cmsBindings }), 200);
  assert.equal(restored.status, "saved");
  assert.deepEqual((await body(await browser("GET", templateEditor), 200)).cmsBindings, cmsBindings);

  const jaPage = prepared.mapping.pages.find(({ path, locale }) => path === "/about" && locale === "ja");
  const enPage = prepared.mapping.pages.find(({ path, locale }) => path === "/en/about" && locale === "en");
  const pageCatalog = async () => body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "pages.catalog"), 200);
  const jaStatus = (await pageCatalog()).pages.find(({ pageId }) => pageId === jaPage.pageId).translationStatus;
  assert.equal(jaStatus, "available", "the imported English version starts against the published Japanese revision");
  const japanesePage = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${operations}pages.read/${jaPage.pageId}?locale=ja`), 200);
  const japaneseSave = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${operations}pages.save/${jaPage.pageId}?locale=ja`, {
    expectedVersion: japanesePage.version, document: { ...japanesePage.document, title: "記事テンプレートを更新" }
  }), 200);
  assert.equal(japaneseSave.status, "saved");
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  assert.equal((await pageCatalog()).pages.find(({ pageId }) => pageId === jaPage.pageId).translationStatus, "source-newer",
    "publishing only the Japanese page marks its English pair as behind");
  const englishPage = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${operations}pages.read/${enPage.pageId}?locale=en`), 200);
  const englishSave = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${operations}pages.save/${enPage.pageId}?locale=en`, {
    expectedVersion: englishPage.version, document: { ...englishPage.document, title: "English story template" }
  }), 200);
  assert.equal(englishSave.status, "saved");
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  assert.equal((await pageCatalog()).pages.find(({ pageId }) => pageId === jaPage.pageId).translationStatus, "available",
    "publishing the English page records the Japanese revision it was edited against");

  // 結び付けの無かった英語のページにも一覧を足せて、公開すると訳した値が出る。
  const aboutEditor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor/${enPage.pageId}`;
  const about = await body(await browser("GET", aboutEditor), 200);
  assert.equal(about.cmsBindings, null);
  const card = { type: "element", id: "story-card", tag: "article", children: [{ type: "element", id: "story-card-title", tag: "h2", children: [{ type: "text", text: "Title" }] }] };
  assert.equal((await body(await browser("PUT", aboutEditor + "/draft", { expectedVersion: about.version, document: { ...about.document, body: [card] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: enPage.pageId, locale: "en", lists: [{ templateNodeId: "story-card", collectionId: collection.id, limit: 6,
      fields: [{ nodeId: "story-card-title", fieldId: field("title"), target: "text" }] }] } }), 200)).status, "saved");
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  assert.match(await publicHtml("/en/about"), /<h2[^>]*>Story in English</u);
});

testWithD1("Kamakura import finalize rejects an item path that collides with a translated item path", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "migration-collision");
  const target = { projectId: site.projectId, siteId: site.siteId, verificationOrigin: h.env.PUBLIC_SITES_PREVIEW_ORIGIN };
  const schema = await site.read("cms.schema.read");
  const origin = "https://migration-collision.example.test", siteId = "fixture-collision";
  const item = (itemId, path, translations) => ({ collectionId: "posts", itemId,
    published: { ...values(itemId, itemId), public_path: path }, draft: { ...values(itemId, itemId), public_path: path },
    ...(translations ? { translations } : {}) });
  // 翻訳先の release に入るのは全項目が確認済みの翻訳だけ。公開パスの項目は翻訳しない。
  const reviewed = { title: { value: "Translated", reviewed: true }, slug: { value: "translated", reviewed: true },
    body: { value: "Translated", reviewed: true } };
  const home = { document: { schemaVersion: 1, siteId, pageId: "home-source", locale: "ja", revision: 1, title: "Home", tokens: {}, body: [] } };
  const source = { formatVersion: 1, origin, siteId, locale: "ja", assets: [], assetVariants: [],
    pages: [{ sourceUrl: origin + "/", sourcePageId: "home-source", path: "/", locale: "ja", visibility: "public", published: home, draft: home }],
    cms: { schema: { ...schema, siteId, collections: schema.collections.map((collection) => collection.id !== "posts" ? collection
      : { ...collection, pathField: "public_path", fields: [...collection.fields,
        { fieldId: "public_path", key: "public_path", label: "URL", type: "text", placement: "main" }] }) },
      items: [item("first", "/foo", { targetLocale: "en", published: reviewed, draft: reviewed }), item("second", "/en/foo")] },
    redirects: [], scheduled: [] };
  const bytes = Buffer.from(JSON.stringify(source));
  const prepared = await prepareKamakuraSiteImport(bytes, createHash("sha256").update(bytes).digest("hex"), target);
  await applyKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  await assert.rejects(() => finalizeKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch), /import_finalize: HTTP 400/u);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM managed_cms_releases").get().n, 0);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM managed_pages WHERE site_id = ? AND published_revision IS NOT NULL").get(site.siteId).n, 0);
});

testWithD1("Kamakura import seeds a noindex verification site and preserves immutable public and draft revisions on retry", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "migration-fixture");
  const target = { projectId: site.projectId, siteId: site.siteId, verificationOrigin: h.env.PUBLIC_SITES_PREVIEW_ORIGIN };
  const schema = await site.read("cms.schema.read");
  const origin = "https://migration-source.example.test", siteId = "fixture-source";
  const media = Buffer.from("synthetic asset bytes"), contentSha256 = createHash("sha256").update(media).digest("hex");
  const originalUrl = "https://media.example.test/original.webp", aliasUrl = "https://media.example.test/alias.webp";
  const assetRef = { provider: "fixture-media", id: "original" }, derivedRef = { provider: "fixture-media", id: "alias" };
  const refId = "emb_" + "a".repeat(32), englishRefId = "emb_" + "c".repeat(32);
  const launch = { v: 1, flow: "inquiry", spotId: "example", publicId: "example", launchTokenVersion: 1,
    parentOrigin: target.verificationOrigin, allowedPathPrefix: "/s/migration-fixture/" };
  const token = Buffer.from(JSON.stringify(launch)).toString("base64url") + "." + "b".repeat(43);
  const englishToken = Buffer.from(JSON.stringify({ ...launch, publicId: "english-example" })).toString("base64url") + "." + "c".repeat(43);
  const embedConnections = [
    { sourceUrl: origin + "/", refId, src: `https://niho.life/embed/inquiry/example?launchToken=${token}` },
    { sourceUrl: origin + "/english", refId: englishRefId, src: `https://niho.life/embed/inquiry/example?launchToken=${englishToken}` }
  ];
  await setFixturePublicPolicy(h, site, { frameOrigins: ["https://niho.life"], resourceOrigins: [],
    seo: { siteName: null, description: null, defaultOgImage: null, verificationTags: [], organization: null,
      robotsPolicy: "noindex", ga4MeasurementId: null } });
  const document = (pageId, locale, revision, title, body = []) => ({
    document: { schemaVersion: 1, siteId, pageId, locale, revision, title, tokens: {}, body }
  });
  const postsCollection = schema.collections.find(({ id }) => id === "posts");
  const cmsField = (key) => postsCollection.fields.find((field) => field.key === key).fieldId;
  const cmsPageVersion = (pageId, revision, title, limit) => ({
    ...document(pageId, "ja", revision, title, [
      { type: "component", id: "cms-list", block: "KamakuraCmsList", props: {} },
      { type: "component", id: "cms-detail", block: "KamakuraCmsDetail", props: {} }
    ]),
    sourceBlocks: { KamakuraCmsList: { props: {} }, KamakuraCmsDetail: { props: {} } },
    replacements: [
      { nodeId: "cms-list", kind: "cms-list", body: [{ type: "element", id: `card-${revision}`, tag: "article", children: [
        { type: "element", id: `heading-${revision}`, tag: "h2", children: [{ type: "text", text: "一覧" }] }
      ] }], binding: { templateNodeId: `card-${revision}`, collectionId: "posts", limit,
        fields: [{ nodeId: `heading-${revision}`, fieldId: cmsField("title"), target: "text" }] } },
      { nodeId: "cms-detail", kind: "cms-detail", body: [{ type: "element", id: `detail-${revision}`, tag: "h1", children: [{ type: "text", text: "詳細" }] }],
        binding: { collectionId: "posts", slugFieldId: cmsField("slug"),
          fields: [{ nodeId: `detail-${revision}`, fieldId: cmsField("title"), target: "text" }] } }
    ]
  });
  const source = {
    formatVersion: 1, origin, siteId, locale: "ja",
    assets: [
      { source: assetRef, url: originalUrl, aliases: [aliasUrl], width: 10, height: 20, altText: "Fixture", byteLength: media.length, contentSha256 },
      { source: { provider: "fixture-media", id: "same-bytes" }, url: "https://media.example.test/second.webp",
        width: null, height: null, altText: "", byteLength: media.length, contentSha256 }
    ],
    assetVariants: [{ source: derivedRef, original: assetRef }],
    pages: [
      { sourceUrl: origin + "/", sourcePageId: "home-source", path: "/", locale: "ja", visibility: "public",
        published: document("home-source", "ja", 8, "Published fixture"), draft: {
          ...document("home-source", "ja", 12, "Current fixture", [
            { type: "element", id: "link", tag: "a", attrs: { href: origin + "/english?ref=fixture#link" }, children: [{ type: "text", text: "Open" }] },
            { type: "element", id: "photo", tag: "img", attrs: { src: aliasUrl, alt: "Fixture" }, children: [] },
            { type: "component", id: "form", block: "KamakuraContactForm", props: {} }
          ]), sourceBlocks: { KamakuraContactForm: { props: {} } }, replacements: [{ nodeId: "form", kind: "managed-embed", refId }]
        } },
      { sourceUrl: origin + "/english", sourcePageId: "english-source", path: "/en", locale: "en", visibility: "private",
        published: null, draft: { ...document("english-source", "en", 3, "Translation fixture", [
          { type: "component", id: "english-form", block: "KamakuraContactForm", props: {} }
        ]), sourceBlocks: { KamakuraContactForm: { props: {} } },
        replacements: [{ nodeId: "english-form", kind: "managed-embed", refId: englishRefId }] } },
      { sourceUrl: origin + "/deferred", sourcePageId: "deferred-source", path: "/deferred", locale: "ja", visibility: "public",
        published: cmsPageVersion("deferred-source", 2, "Prior CMS fixture", 3),
        draft: cmsPageVersion("deferred-source", 5, "Current CMS fixture", 6) }
    ],
    cms: { schema: { ...schema, siteId, collections: schema.collections.map((collection) => collection.id === "posts" ? ({ ...collection, fields: [...collection.fields,
      { fieldId: "cover", key: "cover", label: "Cover", type: "image", placement: "main" },
      { fieldId: "related", key: "related", label: "Related", type: "reference", multiple: true, collectionId: "posts", placement: "main" }
    ] }) : collection) }, items: [{ collectionId: "posts", itemId: "fixture-post", published: { ...values("Published post"), cover: derivedRef, related: ["fixture-related"] },
      draft: { ...values("Draft post"), cover: aliasUrl, related: ["fixture-related"] }, translations: { targetLocale: "en",
        published: { title: { value: "Published translation", reviewed: true } }, draft: { title: { value: "Current translation", reviewed: false } }
      } },
    { collectionId: "posts", itemId: "fixture-related", published: { ...values("Published related post", "published-related") },
      draft: { ...values("Draft related post", "draft-related") } }] },
    redirects: [{ locale: "ja", fromPath: "/old", toPath: "/en" }],
    scheduled: [{ kind: "page", sourceUrl: origin + "/english", at: "2035-01-01T00:00:00.000Z" }]
  };
  const repeatedStyle = { base: { fontFamily: "Fixture Sans", fontSize: "16px", lineHeight: 1.5, letterSpacing: 0 } };
  source.pages[0].draft.document.body.push(...Array.from({ length: 2 }, (_, index) => ({
    type: "element", id: `normalizable-${index}`, tag: "p", style: structuredClone(repeatedStyle), children: [{ type: "text", text: "繰り返しの文字スタイル" }]
  })));
  const missingReference = structuredClone(source);
  missingReference.cms.items[0].draft.related = ["missing-source-item"];
  const missingReferenceBytes = Buffer.from(JSON.stringify(missingReference));
  const missingReferenceDigest = createHash("sha256").update(missingReferenceBytes).digest("hex");
  await assert.rejects(() => prepareKamakuraSiteImport(missingReferenceBytes, missingReferenceDigest, target, embedConnections), /missing CMS item mapping/u);
  const bytes = Buffer.from(JSON.stringify(source)), digest = createHash("sha256").update(bytes).digest("hex");
  await assert.rejects(() => prepareKamakuraSiteImport(Buffer.concat([bytes, Buffer.from("\n")]), digest, target), /source_checksum_mismatch/);
  const prepared = await prepareKamakuraSiteImport(bytes, digest, target, embedConnections);
  const normalizedSize = prepared.mapping.pages[0].documentBytes.draft;
  assert.ok(normalizedSize.losslessOperations > 0);
  assert.ok(normalizedSize.after < normalizedSize.before);
  assert.ok(prepared.pages[0].draft.textStyles && Object.keys(prepared.pages[0].draft.textStyles).length > 0);
  const oversized = structuredClone(source);
  oversized.pages[0].draft.document.body.push(...Array.from({ length: 30 }, (_, index) => ({
    type: "element", id: `oversized-${index}`, tag: "p", children: [{ type: "text", text: "A".repeat(9_000) }]
  })));
  const oversizedBytes = Buffer.from(JSON.stringify(oversized)), oversizedDigest = createHash("sha256").update(oversizedBytes).digest("hex");
  // 大きなページも止めずに取り込む（上限は処理上限の 2 MiB だけ）。正規化後の大きさは対応表に残る。
  const oversizedPrepared = await prepareKamakuraSiteImport(oversizedBytes, oversizedDigest, target, embedConnections);
  assert.ok(oversizedPrepared.mapping.pages[0].documentBytes.draft.after > 200 * 1024);
  const loadAsset = async () => media;
  const serviceAuth = { clientId: SERVICE_CLIENT, clientSecret: SERVICE_SECRET };
  await assert.rejects(() => applyKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch, async () => Buffer.alloc(media.length)),
    /source_asset_checksum_mismatch/);
  const endpoint = `/api/edit/v2/sites/${site.siteId}/operations/site.migration-import`;
  const migrationAuth = { cli: true, service: true, token: h.serviceToken };
  const begin = (target, options = { cli: true }) => h.send(MANAGEMENT_ORIGIN, "POST", endpoint,
    { target, sourceDigest: digest, action: "begin", payload: prepared.plan }, options);
  assert.equal((await begin(target, { cli: true, token: h.otherToken })).status, 403);
  assert.equal((await begin({ ...target, projectId: "other-project" })).status, 403);
  assert.equal((await begin({ ...target, verificationOrigin: PUBLIC_ORIGIN })).status, 403);
  h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject, expires_at)
    VALUES (?, ?, ?, 'pages.read', ?, unixepoch() + 365 * 86400)`)
    .run(SERVICE_CLIENT, site.projectId, site.siteId, OWNER);
  assert.equal((await begin(target, { cli: true, service: true, token: h.serviceToken })).status, 403,
    "pages.read alone must not authorize a migration import");
  h.sqlite.prepare("UPDATE managed_site_hosts SET noindex = 0 WHERE site_id = ? AND hostname = ?")
    .run(site.siteId, new URL(target.verificationOrigin).hostname);
  assert.equal((await begin(target)).status, 403);
  h.sqlite.prepare("UPDATE managed_site_hosts SET noindex = 1 WHERE site_id = ? AND hostname = ?")
    .run(site.siteId, new URL(target.verificationOrigin).hostname);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM managed_site_imports").get().n, 0);

  h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject, expires_at)
    VALUES (?, ?, ?, 'site.migration-import', ?, unixepoch() + 365 * 86400)`)
    .run(SERVICE_CLIENT, site.projectId, site.siteId, OWNER);
  const machineSettings = await h.send(MANAGEMENT_ORIGIN, "PUT",
    `/api/edit/v2/sites/${site.siteId}/operations/site.public.save`, { domain: {}, origins: {} },
    { cli: true, service: true, token: h.serviceToken });
  assert.equal(machineSettings.status, 403, "migration grant must not authorize general settings writes");
  await body(await begin(target, { cli: true, service: true, token: h.serviceToken }), 200);
  assert.equal(h.sqlite.prepare("SELECT actor_client_id FROM managed_site_imports WHERE site_id = ?").get(site.siteId).actor_client_id, SERVICE_CLIENT);
  const planDigest = h.sqlite.prepare("SELECT plan_digest FROM managed_site_imports WHERE site_id = ?").get(site.siteId).plan_digest;
  const planKey = `sites/${site.siteId}/migration/plans/${planDigest}.index-v1.json`;
  const legacyPlanKey = `sites/${site.siteId}/migration/plans/${planDigest}.json`;
  const storedPlan = h.objects.get(planKey);
  const storedScope = JSON.parse(storedPlan);
  assert.equal(storedScope.formatVersion, 1);
  assert.equal(storedScope.assets, undefined, "per-request scope must not persist the full alias-heavy asset plan");
  assert.equal(storedScope.frame, undefined, "large frame styles are read only during finalize");
  assert.equal(storedScope.assetDigests.length, 1, "identical original bytes are represented once");
  assert.ok(Buffer.byteLength(storedPlan) < Buffer.byteLength(JSON.stringify(prepared.plan)));
  const legacyPlan = JSON.stringify(prepared.plan);
  h.objects.set(legacyPlanKey, legacyPlan);
  h.objects.delete(planKey);
  await body(await begin(target, { cli: true, service: true, token: h.serviceToken }), 200);
  const resumedScope = h.objects.get(planKey);
  assert.ok(resumedScope, "resuming an old import writes the execution index under a new immutable key");
  assert.equal(h.objects.get(legacyPlanKey), legacyPlan, "resuming does not overwrite the legacy full plan");
  const changedPlan = structuredClone(prepared.plan);
  changedPlan.redirects[0].toPath = "/changed";
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", endpoint,
    { target, sourceDigest: digest, action: "begin", payload: changedPlan }, migrationAuth), 409);
  assert.equal(h.objects.get(planKey), resumedScope, "a conflicting begin cannot replace the validated execution index");
  const failedMedia = await h.fetch(`${MANAGEMENT_ORIGIN}${endpoint}/${contentSha256}`, {
    method: "PUT", body: Buffer.alloc(media.length), headers: { "CF-Access-Client-Id": SERVICE_CLIENT, "CF-Access-Client-Secret": SERVICE_SECRET,
      "content-type": "application/octet-stream", "content-length": String(media.length),
      "x-import-project": site.projectId, "x-import-verification-origin": target.verificationOrigin, "x-import-source-digest": digest }
  });
  await body(failedMedia, 400);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM managed_site_import_asset_blobs").get().n, 0);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", endpoint,
    { target, sourceDigest: digest, action: "page", payload: prepared.pages[0] }, { cli: true }), 409);

  let applied = false, checkedAssetLength = false;
  const interrupted = async (url, init) => {
    if (init.method === "PUT" && String(url).includes(`${endpoint}/${contentSha256}`)) {
      assert.equal(init.headers["content-length"], String(media.length));
      checkedAssetLength = true;
    }
    const response = await h.fetch(url, init);
    if (!applied && init.method === "POST" && JSON.parse(init.body).action === "page") {
      applied = true;
      assert.equal(response.status, 200);
      throw new Error("synthetic connection loss after commit");
    }
    return response;
  };
  await assert.rejects(() => applyKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, serviceAuth, interrupted, loadAsset), /connection loss/);
  assert.equal(checkedAssetLength, true, "asset uploads declare their exact Content-Length for the R2 stream");
  const refreshedEnglishToken = Buffer.from(JSON.stringify({ ...launch, publicId: "english-refreshed" })).toString("base64url") + "." + "d".repeat(43);
  const refreshedConnections = embedConnections.map((connection) => connection.sourceUrl === origin + "/english"
    ? { ...connection, src: `https://niho.life/embed/inquiry/example?launchToken=${refreshedEnglishToken}` } : connection);
  const refreshed = await prepareKamakuraSiteImport(bytes, digest, target, refreshedConnections);
  assert.equal(refreshed.plan.pages[0].digest, prepared.plan.pages[0].digest, "the already imported page keeps its digest");
  assert.notEqual(refreshed.plan.pages[1].digest, prepared.plan.pages[1].digest, "the pending page changes with its refreshed embed URL");
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", endpoint,
    { target, sourceDigest: digest, action: "begin", payload: refreshed.plan }, migrationAuth)).status, 200,
  "a changed plan resumes while changed page digests have no receipt");
  const refreshedPlanDigest = await siteImportDigest(refreshed.plan);
  assert.equal(h.sqlite.prepare("SELECT plan_digest FROM managed_site_imports WHERE site_id = ?").get(site.siteId).plan_digest, refreshedPlanDigest);
  const result = await applyKamakuraSiteImport(refreshed, MANAGEMENT_ORIGIN, serviceAuth, h.fetch, loadAsset);
  assert.equal(result.mapping.pages[2].deferred, undefined);
  assert.doesNotMatch(JSON.stringify(result), /launchToken/u);
  const importedCmsPage = result.mapping.pages[2];
  const importedCmsVersions = h.sqlite.prepare(`SELECT revision, bindings_json, document_key FROM managed_page_versions
    WHERE site_id = ? AND page_id = ? ORDER BY revision`).all(site.siteId, importedCmsPage.pageId);
  assert.deepEqual(importedCmsVersions.map(({ revision }) => revision), [1, 2]);
  const publishedCmsBindings = JSON.parse(importedCmsVersions[0].bindings_json);
  const draftCmsBindings = JSON.parse(importedCmsVersions[1].bindings_json);
  assert.equal(publishedCmsBindings.siteId, site.siteId);
  assert.equal(publishedCmsBindings.pageId, importedCmsPage.pageId);
  assert.equal(publishedCmsBindings.lists[0].limit, 3);
  assert.equal(draftCmsBindings.lists[0].limit, 6);
  assert.ok(importedCmsVersions.every(({ document_key }) => !JSON.stringify(h.objects.get(document_key)).includes("KamakuraCms")));
  const snapshot = [...h.objects], counts = (table) => h.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  assert.deepEqual(await applyKamakuraSiteImport(refreshed, MANAGEMENT_ORIGIN, serviceAuth, h.fetch, loadAsset), result);
  assert.deepEqual([...h.objects], snapshot);
  assert.equal(counts("managed_site_import_resources"), 5);
  assert.equal(counts("managed_site_import_asset_blobs"), 1);
  assert.deepEqual(Buffer.from(h.objects.get(`sites/${site.siteId}/migration/assets/${contentSha256}`)), media);
  assert.equal(counts("managed_embed_connections"), 2);
  const storedConnections = h.sqlite.prepare("SELECT src FROM managed_embed_connections WHERE site_id = ? ORDER BY public_path").all(site.siteId);
  assert.ok(storedConnections.some(({ src }) => src.includes(refreshedEnglishToken)));
  assert.equal(counts("managed_page_versions"), 5);
  assert.equal(counts("managed_cms_revisions"), 4);
  assert.equal(counts("managed_page_publications"), 0);
  assert.equal(counts("managed_cms_releases"), 0);
  assert.equal((await h.send(PUBLIC_ORIGIN, "GET", "/s/migration-fixture/", undefined, { auth: false })).status, 404);
  const proof = await publishedSiteRequest(new Request(`${target.verificationOrigin}/s/migration-fixture/`), h.env);
  assert.equal(proof.status, 404);
  assert.equal(proof.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const pageSource = h.sqlite.prepare("SELECT document_key FROM managed_page_versions WHERE site_id = ? AND page_id = 'home' ORDER BY revision")
    .all(site.siteId).map(({ document_key }) => JSON.parse(h.objects.get(document_key)));
  assert.deepEqual(pageSource.map(({ title }) => title), ["Published fixture", "Current fixture"]);
  assert.equal(pageSource[1].body[0].attrs.href, "/en?ref=fixture#link");
  const importedCmsRead = await body(await h.send(MANAGEMENT_ORIGIN, "GET",
    `/api/edit/v1/sites/${site.siteId}/operations/pages.read/${importedCmsPage.pageId}?locale=ja`), 200);
  assert.deepEqual(importedCmsRead.cmsBindings, draftCmsBindings);
  const item = await site.read("cms.items.read", { collectionId: "posts", itemId: result.mapping.cmsItems[0].itemId });
  assert.equal(item.item.values.title, "Draft post");
  const importedItem = result.mapping.cmsItems[0];
  const importedRelated = result.mapping.cmsItems.find(({ sourceItemId }) => sourceItemId === "fixture-related");
  assert.ok(importedRelated);
  assert.deepEqual(item.item.values.related, [importedRelated.itemId]);
  const publishedKey = `sites/${site.siteId}/items/ja/posts/${importedItem.itemId}/${importedItem.publishedRevision}.json`;
  const publishedItem = JSON.parse(h.objects.get(publishedKey));
  assert.equal(publishedItem.values.title, "Published post");
  assert.deepEqual(publishedItem.values.related, [importedRelated.itemId]);
  const { reference } = result.mapping.assets[0];
  assert.deepEqual(item.item.values.cover, reference);
  assert.deepEqual(pageSource[1].body[1].asset, reference);
  assert.deepEqual(pageSource[1].body[2].props.refId, refId);
  const qualified = `${reference.provider}:${reference.id}`;
  const resolved = await body(await h.send(MANAGEMENT_ORIGIN, "POST", `/api/edit/v1/sites/${site.siteId}/operations/assets.resolve`,
    { references: [reference] }, { cli: true }), 200);
  assert.deepEqual(resolved.assets[qualified], { src: originalUrl, width: 10, height: 20 });
  const itemKey = cmsLocalizationItemKey("posts", item.item.itemId);
  const localization = await site.read("cms.localization.items.read", { itemKey });
  assert.equal(parseLocalizationItemResult(localization, itemKey).item.units.find(({ label }) => label === "タイトル").value, "Current translation");
  const importPlan = JSON.parse(h.objects.get(`sites/${site.siteId}/migration/plans/${result.planDigest}.index-v1.json`));
  assert.deepEqual(importPlan.scheduled, source.scheduled);
  const redirects = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `/api/projects/${site.projectId}/sites/${site.siteId}/editor/redirects`), 200);
  assert.deepEqual(redirects.redirects, source.redirects);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", endpoint, {
    target, sourceDigest: digest, action: "page", payload: { ...refreshed.pages[0], visibility: "private" }
  }, { cli: true }), 409);
  const changedReceivedPage = structuredClone(refreshed.plan);
  changedReceivedPage.pages[0].digest = "f".repeat(64);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", endpoint,
    { target, sourceDigest: digest, action: "begin", payload: changedReceivedPage }, migrationAuth)).status, 409,
  "an existing page receipt prevents changing that page digest");

  // finalize は取り込んだ公開版を次の全ページ公開の対象にするだけで、公開 manifest は切り替えない。
  const finalized = await finalizeKamakuraSiteImport(refreshed, MANAGEMENT_ORIGIN, serviceAuth, h.fetch);
  assert.equal(finalized.publishedPages, 2);
  assert.deepEqual(await finalizeKamakuraSiteImport(refreshed, MANAGEMENT_ORIGIN, serviceAuth, h.fetch), finalized);
  assert.equal(counts("managed_cms_releases"), 2);
  assert.equal(counts("managed_page_publications"), 0);
  const publicHtml = async (path) => {
    const response = await publishedSiteRequest(new Request(`${target.verificationOrigin}/s/migration-fixture${path}`,
      { headers: { "Cache-Control": "no-cache" } }), h.env);
    return { status: response.status, text: await response.text() };
  };
  assert.equal((await publicHtml("/")).status, 404);
  // 全ページ生成の前に CMS 公開で manifest ができても、確定した固定ページは次の全ページ生成の対象に残る。
  const confirmed = (await site.read("cms.release.current")).snapshot;
  await site.read("cms.release.apply", await releasePlan(site, confirmed.schema.schemaRevision, confirmed.releaseId, confirmed.items));
  assert.equal((await publicHtml("/")).status, 404);
  assert.equal(counts("managed_page_publications"), 0);
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const publishMigration = async (scope, pages, auth) => {
    const pending = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes", undefined, auth), 200);
    return body(await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish",
      { expectedVersion: pending.version, scope, ...(pages ? { pages } : {}) }, auth), 200);
  };
  const publishMigrationPage = async (page) => {
    h.queryLog.length = 0;
    await publishMigration("migration-pages", [{ pageId: page.pageId, locale: page.locale }]);
    const sourceReads = h.queryLog.filter(({ query }) => /SELECT[\s\S]*document_json[\s\S]*managed_page_versions/u.test(query));
    assert.equal(sourceReads.length, 1, "one page publication loads one complete page-version source");
    assert.match(sourceReads[0].query, /json_each\(\?2\)/u);
    const sourceTargets = JSON.parse(sourceReads[0].params[1]);
    assert.deepEqual(sourceTargets.map(({ pageId }) => pageId), [page.pageId], "the complete source read is constrained to the selected page");
    const sourcePlan = h.sqlite.prepare(`EXPLAIN QUERY PLAN ${sourceReads[0].query}`).all(...sourceReads[0].params);
    assert.ok(sourcePlan.some(({ detail }) => /SEARCH version USING (?:PRIMARY KEY|INDEX [^ ]+) \(site_id=\? AND page_id=\? AND locale=\? AND revision=\?\)/u.test(detail)),
      "page-version sources are looked up by the complete composite key for each selected target");
    const publicationSnapshots = h.queryLog.filter(({ query }) => query.includes("ORDER BY mp.path, mp.locale LIMIT 500"));
    assert.ok(publicationSnapshots.length >= 2, "the change read and publish request both inspect publication metadata");
    assert.ok(publicationSnapshots.every(({ query }) => !/current_version\.document_json|published_version\.document_json|current_version\.bindings_json AS|published_version\.bindings_json AS/u.test(query)),
      "publication metadata snapshots do not select page bodies or full CMS bindings");
  };
  const publishedPages = result.mapping.pages.filter(({ path }) => path === "/" || path === "/deferred");
  const homePage = publishedPages.find(({ path }) => path === "/");
  const deferredPage = publishedPages.find(({ path }) => path === "/deferred");
  assert.ok(homePage && deferredPage);
  const previewHostname = new URL(target.verificationOrigin).hostname;
  const primaryHost = h.sqlite.prepare("SELECT hostname, path_prefix, noindex FROM managed_site_hosts WHERE site_id = ? AND is_primary = 1").get(site.siteId);
  assert.ok(primaryHost, "the imported site has a primary host");
  const temporaryDomain = `migration-offsite-${site.siteId.toLowerCase().replace(/[^a-z0-9-]/gu, "")}.example.test`;
  h.sqlite.prepare("UPDATE managed_site_hosts SET hostname = ?, path_prefix = '', noindex = 0 WHERE site_id = ? AND is_primary = 1")
    .run(temporaryDomain, site.siteId);
  const wrongBase = await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", {
    expectedVersion: (await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200)).version,
    scope: "migration-pages", pages: [{ pageId: homePage.pageId, locale: homePage.locale }]
  });
  assert.equal(wrongBase.status, 409, "migration batches cannot publish to a configured production domain");
  h.sqlite.prepare("UPDATE managed_site_hosts SET hostname = ?, path_prefix = ?, noindex = ? WHERE site_id = ? AND hostname = ?")
    .run(primaryHost.hostname, primaryHost.path_prefix, primaryHost.noindex, site.siteId, temporaryDomain);
  h.sqlite.prepare("UPDATE managed_site_hosts SET noindex = 0 WHERE site_id = ? AND hostname = ?").run(site.siteId, previewHostname);
  const exposedHostAttempt = await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", {
    expectedVersion: (await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200)).version,
    scope: "migration-pages", pages: [{ pageId: homePage.pageId, locale: homePage.locale }]
  });
  assert.equal(exposedHostAttempt.status, 409, "migration batches require their noindex verification host");
  h.sqlite.prepare("UPDATE managed_site_hosts SET noindex = 1 WHERE site_id = ? AND hostname = ?").run(site.siteId, previewHostname);
  await publishMigrationPage(homePage);
  const partialHome = await publishedSiteRequest(new Request(`${target.verificationOrigin}/s/migration-fixture/`,
    { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal(partialHome.status, 200);
  assert.equal(partialHome.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const manifestKey = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const partialManifest = await (await h.env.CMS_OBJECTS.get(manifestKey)).json();
  assert.equal(partialManifest.publicBaseUrl, `${target.verificationOrigin}/s/migration-fixture`);
  const partialDeferred = await publishedSiteRequest(new Request(`${target.verificationOrigin}/s/migration-fixture/deferred/notice`,
    { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal(partialDeferred.status, 404, "not-yet-migrated pages are absent from the noindex preview manifest");
  const incomplete = await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", {
    expectedVersion: (await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200)).version,
    scope: "migration-finalize"
  });
  assert.equal(incomplete.status, 409, "CMS routes cannot finalize before every published page route is present");
  await publishMigrationPage(deferredPage);
  const deferredRevision = h.sqlite.prepare("SELECT published_revision FROM managed_pages WHERE site_id = ? AND page_id = ? AND locale = ?")
    .get(site.siteId, deferredPage.pageId, deferredPage.locale).published_revision;
  h.sqlite.prepare("UPDATE managed_pages SET published_revision = ? WHERE site_id = ? AND page_id = ? AND locale = ?")
    .run(deferredRevision + 1, site.siteId, deferredPage.pageId, deferredPage.locale);
  const staleRoute = await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", {
    expectedVersion: (await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200)).version,
    scope: "migration-finalize"
  });
  assert.equal(staleRoute.status, 409, "migration finalize requires each route to match the published revision");
  h.sqlite.prepare("UPDATE managed_pages SET published_revision = ? WHERE site_id = ? AND page_id = ? AND locale = ?")
    .run(deferredRevision, site.siteId, deferredPage.pageId, deferredPage.locale);
  const addServiceGrant = h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject, expires_at)
    VALUES (?, ?, ?, ?, ?, unixepoch() + 600)`);
  addServiceGrant.run(SERVICE_CLIENT, site.projectId, site.siteId, "pages.publish", OWNER);
  const serviceEditor = { cli: true, service: true, token: h.serviceToken };
  h.faults.managedPublicationHistoryTriggerChanges = true;
  assert.equal((await publishMigration("migration-finalize", undefined, serviceEditor)).status, "released",
    "D1 trigger rows do not turn a committed manifest pointer into a conflict");
  const finalizedPublication = await publishMigration("migration-finalize", undefined, serviceEditor);
  assert.equal(finalizedPublication.status, "released");
  assert.deepEqual(finalizedPublication.publicationTarget, { siteName: "CMS Fixture", publicBaseUrl: `${target.verificationOrigin}/s/migration-fixture` });
  assert.equal(counts("managed_page_publications"), 2);
  const publishAll = async () => {
    const pending = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
    return body(await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: pending.version }), 200);
  };
  const noindexManifestKey = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const noindexManifest = await (await h.env.CMS_OBJECTS.get(noindexManifestKey)).json();
  assert.equal(noindexManifest.robotsPolicy, "noindex");
  const robotsFile = noindexManifest.discoveryFiles.find(({ path }) => path === "/robots.txt");
  assert.ok(robotsFile);
  assert.equal(await (await h.env.CMS_OBJECTS.get(robotsFile.artifactKey)).text(), "User-agent: *\nAllow: /\n");
  const noindexRobots = await publishedSiteRequest(new Request(`${target.verificationOrigin}/s/migration-fixture/robots.txt`), h.env);
  assert.equal(noindexRobots.status, 200);
  assert.equal(noindexRobots.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.match(await noindexRobots.text(), /Allow: \/\n/u);
  const noindexSitemap = await publishedSiteRequest(new Request(`${target.verificationOrigin}/s/migration-fixture/sitemap.xml`), h.env);
  assert.equal(noindexSitemap.status, 200);
  assert.equal(noindexSitemap.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.match(await noindexSitemap.text(), /<urlset[^>]*><\/urlset>/u);
  const noindexLlms = await publishedSiteRequest(new Request(`${target.verificationOrigin}/s/migration-fixture/llms.txt`), h.env);
  assert.equal(noindexLlms.status, 200);
  assert.equal(noindexLlms.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(await noindexLlms.text(), "");
  const home = await publicHtml("/");
  assert.equal(home.status, 200);
  assert.match(home.text, /Published fixture/u);
  assert.doesNotMatch(home.text, /Current fixture/u);
  // 詳細テンプレートのページは、公開版の CMS 項目の URL で生成される。
  const detail = await publicHtml("/deferred/notice");
  assert.equal(detail.status, 200);
  assert.match(detail.text, /Published post/u);
  assert.doesNotMatch(detail.text, /Draft post/u);
  assert.equal((await publicHtml("/deferred/published-related")).status, 200);
  assert.equal((await publicHtml("/deferred/draft-related")).status, 404);
  assert.equal((await publicHtml("/en")).status, 404, "a page without a published version stays unpublished");
  assert.equal(counts("managed_page_publications"), 2);
  const homeDraft = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "pages.read/home?locale=ja"), 200);
  assert.equal(homeDraft.document.title, "Current fixture");
  // 取り込んだ下書きは、次のサイトの公開で出る。公開記録のあるページは、描き直しても記録し直さない。
  const recordedHome = counts("managed_page_publications");
  assert.equal((await publishAll()).status, "released");
  assert.match((await publicHtml("/")).text, /Current fixture/u);
  assert.ok(counts("managed_page_publications") > recordedHome, "the published drafts are recorded");
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_page_publications WHERE site_id = ? AND page_id = 'home' AND source_revision = ?")
    .get(site.siteId, homeDraft.document.revision).count, 1);

  // 確定した release は日英とも読め、以後の CMS 公開は取り込んだ CMS ページも作り直す。
  const translated = await site.read("cms.localization.release.current");
  assert.ok(translated.releaseId.startsWith("release_import_"));
  assert.equal(translated.snapshot.locale, "en");
  const current = await site.read("cms.release.current");
  const drafts = await Promise.all(result.mapping.cmsItems.map(async ({ itemId }) =>
    (await site.read("cms.items.read", { collectionId: "posts", itemId })).item));
  await site.read("cms.release.apply", await releasePlan(site, drafts[0].schemaRevision, current.snapshot.releaseId, drafts));
  assert.match((await publicHtml("/deferred/notice")).text, /Draft post/u);
  assert.equal((await publicHtml("/deferred/draft-related")).status, 200);
});

testWithD1("Studio CMS list filtered by a multiple reference shows only matching items and picks up newly published ones", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "tag-filter");
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, `/api/edit/v1/sites/${site.siteId}/operations/` + path, input);
  const browser = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, editor + path, input);
  const lookup = (path) => h.fetch(`${PUBLIC_ORIGIN}/s/tag-filter${path}`, { headers: { "Cache-Control": "no-cache" } });
  const publishChanged = async () => body(await admin("POST", "site.publish", { expectedVersion: (await body(await admin("GET", "site.publication-changes"), 200)).version }), 200);
  const initial = await site.read("cms.schema.read");
  const { routeTableRevision } = await site.read("cms.release.current");
  const nextSchema = structuredClone(initial);
  nextSchema.collections[0].fields.push({ fieldId: "topics", key: "topics", type: "reference", multiple: true, collectionId: "posts", label: "Topics", placement: "side" });
  const schemaPlan = (await site.read("cms.schema.plan", { expectedSchemaRevision: initial.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], nextSchema, replacements: [] })).plan;
  const { result: { schemaRevision } } = await site.read("cms.schema.apply", { operationId: schemaPlan.operationId, confirmationToken: schemaPlan.confirmationToken });
  const create = async (title, slug, topics = []) => {
    const draft = await createDraft(site, schemaRevision);
    return (await site.read("cms.items.save", { ...versioned(draft), values: { ...values(title, slug), topics } }, { headers: headers() })).item;
  };
  const tagA = await create("Tag A", "tag-a"), tagB = await create("Tag B", "tag-b");
  const one = await create("Only A", "only-a", [tagA.itemId]), two = await create("Only B", "only-b", [tagB.itemId]), both = await create("A and B", "a-and-b", [tagB.itemId, tagA.itemId]);
  const all = [tagA, tagB, one, two, both];
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, all));
  const element = (id, tag, children, attrs) => ({ type: "element", id, tag, ...(attrs ? { attrs } : {}), children });
  const home = await body(await browser("GET", "/home"), 200);
  const cmsBindings = { schemaVersion: 1, siteId: site.siteId, pageId: "home", locale: "ja", lists: [{ templateNodeId: "post-item", collectionId: "posts", limit: 25,
    filter: { fieldId: "topics", includes: tagA.itemId }, fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] }] };
  const document = { ...home.document, body: [element("post-item", "article", [element("post-title", "h2", [{ type: "text", text: "Placeholder" }])])] };
  const invalid = structuredClone(cmsBindings);
  invalid.lists[0].filter = { fieldId: "title", includes: tagA.itemId };
  assert.equal((await browser("PUT", "/home/draft", { expectedVersion: home.version, cmsBindings: invalid, document })).status, 422);
  await body(await browser("PUT", "/home/draft", { expectedVersion: home.version, cmsBindings, document }), 200);
  assert.equal((await publishChanged()).status, "released");
  const titles = async () => [...(await (await lookup("/")).text()).matchAll(/<h2[^>]*>([^<]*)<\/h2>/gu)].map((match) => match[1]).sort();
  assert.deepEqual(await titles(), ["A and B", "Only A"]);

  const added = await create("Later A", "later-a", [tagA.itemId]);
  const current = (await site.read("cms.release.current")).snapshot.releaseId;
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, current, [...all, added]));
  if (!(await titles()).includes("Later A")) await publishChanged();
  assert.deepEqual(await titles(), ["A and B", "Later A", "Only A"]);
});

/** CMS 項目を載せた一覧ページ（home）と固定ページ（notes）を公開した状態を作る。 */
async function cmsChangedFixture(t, slug) {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, slug);
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const browser = (method, path, input, options) => h.send(MANAGEMENT_ORIGIN, method, editor + path, input, options);
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  const lookup = (path, init = {}) => h.fetch(`${PUBLIC_ORIGIN}/s/${slug}${path}`, { ...init, headers: { "Cache-Control": "no-cache" } });
  const changes = () => admin("GET", "site.publication-changes").then((response) => body(response, 200));
  const publishChanged = async (expectedVersion) => admin("POST", "site.publish", { expectedVersion: expectedVersion ?? (await changes()).version });
  const history = () => browser("GET", "/publication-history").then((response) => body(response, 200));
  const { schemaRevision } = await site.read("cms.schema.read");
  const first = await saveDraft(site, await createDraft(site, schemaRevision), "First post", "first");
  const second = await saveDraft(site, await createDraft(site, schemaRevision), "Second post", "second");
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, [first, second]));
  const element = (id, tag, children, attrs) => ({ type: "element", id, tag, ...(attrs ? { attrs } : {}), children });
  const text = (value) => [{ type: "text", text: value }];
  const home = await body(await browser("GET", "/home"), 200);
  const cmsBindings = { schemaVersion: 1, siteId: site.siteId, pageId: "home", locale: "ja", lists: [{ templateNodeId: "post-item", collectionId: "posts", limit: 6,
    search: { inputNodeId: "post-search", statusNodeId: "post-search-status", emptyNodeId: "post-search-empty", fieldIds: ["title"] },
    fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] }] };
  await body(await browser("PUT", "/home/draft", { expectedVersion: home.version, cmsBindings,
    document: { ...home.document, body: [
      element("post-search", "input", [], { type: "search", name: "post-search", "aria-label": "検索" }),
      element("post-search-status", "p", text("件数")), element("post-search-empty", "p", text("該当する項目はありません。")),
      element("post-item", "article", [element("post-title", "h2", text("Placeholder"))])
    ] } }), 200);
  const { page: notes } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Notes", path: "/notes" });
  const heading = async (text) => {
    const page = await body(await admin("GET", `pages.read/${notes.pageId}?locale=ja`), 200);
    await body(await admin("PUT", `pages.save/${notes.pageId}?locale=ja`, { expectedVersion: page.version,
      document: { ...page.document, body: [element("notes-heading", "h1", [{ type: "text", text }])] } }), 200);
  };
  await heading("Notes published");
  const initial = await body(await publishChanged(), 200);
  assert.equal(initial.status, "released", JSON.stringify(initial));
  const releases = () => h.sqlite.prepare("SELECT count(*) AS count FROM managed_cms_releases WHERE site_id = ?").get(site.siteId).count;
  const pointer = () => h.sqlite.prepare("SELECT version FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).version;
  return { h, site, schemaRevision, first, second, notes, admin, browser, lookup, changes, publishChanged, history, heading, releases, pointer };
}

testWithD1("CMS detail routes rebuild when site scripts are added, changed and removed", async (t) => {
  const f = await cmsChangedFixture(t, "cms-script-input");
  const { h, site } = f;
  const domain = await body(await f.browser("GET", "/public-domain"), 200);
  await body(await f.browser("POST", "/public-domain", { expectedVersion: domain.version, domain: "cms-scripts.example.test", noindex: false }), 200);
  const { page } = await pageChange(f.browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Article", path: "/articles" });
  const draft = await body(await f.browser("GET", "/" + page.pageId), 200);
  await body(await f.browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: draft.version,
    document: { ...draft.document, body: [{ type: "element", id: "post-title", tag: "h1", children: [{ type: "text", text: "Title" }] }] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: page.pageId, locale: "ja", lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] } } }), 200);
  assert.equal((await body(await f.publishChanged(), 200)).status, "released");
  const upload = async (source) => body(await h.fetch(`${MANAGEMENT_ORIGIN}/api/projects/${site.projectId}/sites/${site.siteId}/editor/site-scripts`, {
    method: "POST", headers: { "Cf-Access-Jwt-Assertion": h.ownerToken, "Content-Type": "text/javascript",
      Origin: MANAGEMENT_ORIGIN, "Sec-Fetch-Site": "same-origin" }, body: source
  }), 200);
  const edit = async (scripts) => {
    const styles = await body(await f.admin("GET", "site.styles.read"), 200);
    assert.equal((await body(await f.admin("PUT", "site.styles.edit", {
      expectedVersion: styles.draft.version, edits: [{ type: "scripts", value: scripts }]
    }), 200)).status, "saved");
    assert.equal((await body(await f.publishChanged(), 200)).status, "released");
    return (await h.fetch("https://cms-scripts.example.test/articles/first", { headers: { "Cache-Control": "no-cache" } })).text();
  };
  const first = await upload("export const version = 1;"), second = await upload("export const version = 2;");
  assert.ok((await edit([{ name: "enhance", ...first }])).includes(first.sha256));
  const updated = await edit([{ name: "enhance", ...second }]);
  assert.ok(updated.includes(second.sha256)); assert.ok(!updated.includes(first.sha256));
  const removed = await edit([]);
  assert.ok(!removed.includes(first.sha256) && !removed.includes(second.sha256));
});

testWithD1("CMS 項目の公開は未公開のページ名とドメインを公開済みにしない", async (t) => {
  const f = await cmsChangedFixture(t, "cms-catalog-selection");
  const { h, site } = f;
  const manifest = () => JSON.parse(h.objects.get(h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?")
    .get(site.siteId).manifest_key));
  const notes = await body(await f.browser("GET", "/" + f.notes.pageId), 200);
  await body(await f.browser("PUT", "/" + f.notes.pageId + "/draft", { expectedVersion: notes.version,
    document: { ...notes.document, title: "Long notes SEO title" } }), 200);
  await body(await f.publishChanged(), 200);
  const legacy = manifest();
  legacy.pages = legacy.pages.map(({ title: _title, ...page }) => page);
  const manifestKey = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  h.objects.set(manifestKey, JSON.stringify(legacy));
  const legacyItem = (await site.read("cms.items.save", { ...versioned(f.first), values: values("Legacy transition", "first") }, { headers: headers() })).item;
  assert.equal((await publishCmsItem(site, legacyItem)).status, "published");
  assert.equal(manifest().pages.find(({ pageId }) => pageId === f.notes.pageId).title, "Notes", "legacy CMS rendering keeps the catalog title separate from the SEO title");
  const publishedDomainVersion = manifest().publicDomainVersion;
  await pageChange(f.browser, { action: "update", target: { siteId: site.siteId, pageId: f.notes.pageId, locale: "ja" },
    title: "Secret draft name", path: "/notes" });
  await setFixturePublicDomain(h, site, "pending-cms-domain.example.test", false);
  const item = (await site.read("cms.items.save", { ...versioned(legacyItem), values: values("Updated post", "first") }, { headers: headers() })).item;
  assert.equal((await publishCmsItem(site, item)).status, "published");
  assert.equal(manifest().pages.find(({ pageId }) => pageId === f.notes.pageId).title, "Notes");
  assert.equal(manifest().publicDomainVersion, publishedDomainVersion);
  assert.ok((await f.changes()).changes.some((change) => change.kind === "shared" && change.id === "public-domain"));
});

testWithD1("the site publication leaves CMS drafts out, and CMS items publish one by one", async (t) => {
  const f = await cmsChangedFixture(t, "cms-changed");
  const { h, site, schemaRevision, lookup } = f;
  const initialList = await (await lookup("/")).text();
  assert.match(initialList, /First post[\s\S]*Second post|Second post[\s\S]*First post/u);
  assert.match(initialList, /data-nw-cms-search-text="First post"/u);
  assert.ok(initialList.includes(`/s/cms-changed${PUBLIC_PRESENTATION_SCRIPT}`), "the searchable list uses the existing hashed presentation runtime");
  assert.deepEqual((await f.changes()).changes, []);

  const { page: detailPage } = await pageChange(f.browser, {
    action: "create", siteId: site.siteId, locale: "ja", title: "Article", path: "/articles"
  });
  const detailDraft = await body(await f.browser("GET", "/" + detailPage.pageId), 200);
  const detailBindings = { schemaVersion: 1, siteId: site.siteId, pageId: detailPage.pageId, locale: "ja", lists: [], detail: {
    collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }]
  } };
  const detailDocument = { ...detailDraft.document, body: [{ type: "element", id: "post-title", tag: "h1",
    children: [{ type: "text", text: "Placeholder" }] }] };
  await body(await f.browser("PUT", "/" + detailPage.pageId + "/draft", {
    expectedVersion: detailDraft.version, document: detailDocument, cmsBindings: detailBindings
  }), 200);
  await body(await f.publishChanged(), 200);

  const first = (await site.read("cms.items.save", { ...versioned(f.first), values: values("First post v2", "first") }, { headers: headers() })).item;
  const second = (await site.read("cms.items.save", { ...versioned(f.second), values: values("Second post moved", "second-moved") }, { headers: headers() })).item;
  const third = await saveDraft(site, await createDraft(site, schemaRevision), "Third post", "third");
  await f.heading("Notes draft");
  const pending = await f.changes();
  // 未公開の変更の一覧は、サイトの公開が出すものだけ。CMS の項目は項目ごとに公開する。
  assert.deepEqual(pending.changes.map(({ kind, title }) => [kind, title]), [["page", "Notes"]]);
  const before = (await site.read("cms.release.current")).snapshot.releaseId;
  const sitePublished = await body(await f.publishChanged(pending.version), 200);
  assert.equal(sitePublished.status, "released", JSON.stringify(sitePublished));
  assert.match(await (await lookup("/notes")).text(), /Notes draft/u);
  assert.equal((await site.read("cms.release.current")).snapshot.releaseId, before, "the site publication leaves CMS drafts out");
  const draftList = await (await lookup("/")).text();
  assert.doesNotMatch(draftList, /Third post|First post v2/u);
  assert.doesNotMatch(draftList, /data-nw-cms-search-text="(?:Third post|First post v2)"/u, "draft values stay out of the search text too");
  assert.equal((await lookup("/articles/third")).status, 404);

  const releasesBefore = (await f.history()).releases.length, ledgerBefore = f.releases();
  for (const item of [first, second, third]) assert.equal((await publishCmsItem(site, item)).status, "published");
  assert.equal((await f.history()).releases.length, releasesBefore + 3, "each CMS item publication switches the site once");
  assert.equal(f.releases(), ledgerBefore + 3);
  const current = (await site.read("cms.release.current")).snapshot;
  assert.notEqual(current.releaseId, before);
  assert.deepEqual(current.items.map(pin).sort((left, right) => left.itemId < right.itemId ? -1 : 1),
    [pin(first), pin(second), pin(third)].sort((left, right) => left.itemId < right.itemId ? -1 : 1));

  for (const slug of ["first", "third"]) {
    const generic = await lookup("/cms/posts/" + slug, { redirect: "manual" });
    assert.equal(generic.status, 301, "the detail template owns the public URL of " + slug);
    assert.match(generic.headers.get("Location"), new RegExp(`/s/cms-changed/articles/${slug}$`, "u"));
  }
  assert.match(await (await lookup("/articles/first")).text(), /First post v2/u);
  assert.equal((await lookup("/articles/third")).status, 200);
  const manifest = () => JSON.parse(h.objects.get(h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?")
    .get(site.siteId).manifest_key));
  assert.equal(manifest().routes.some(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/second"), false,
    "publishing a CMS item removes a detail route when its CMS slug changes");
  assert.equal(manifest().routes.some(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/second-moved"), true);
  const list = await (await lookup("/")).text();
  for (const title of ["First post v2", "Second post moved", "Third post"]) assert.match(list, new RegExp(title, "u"));
  for (const title of ["First post v2", "Second post moved", "Third post"]) assert.match(list, new RegExp(`data-nw-cms-search-text="${title}"`, "u"));
  assert.match(await (await lookup("/notes")).text(), /Notes draft/u);
  const moved = await lookup("/cms/posts/second", { redirect: "manual" });
  assert.equal(moved.status, 301);
  assert.match(moved.headers.get("Location"), /\/s\/cms-changed\/articles\/second-moved$/u, "the old CMS URL skips the generic route");
  const publicationOutput = () => {
    const currentManifest = manifest();
    return {
      routes: currentManifest.routes.map(({ path, locale, digest, noindex, caseSensitive, sourcePath, lastModified }) =>
        ({ path, locale, digest, noindex, caseSensitive, sourcePath, lastModified }))
        .sort((left, right) => left.path.localeCompare(right.path) || left.locale.localeCompare(right.locale)),
      seo: currentManifest.discoveryFiles.map(({ path, artifactKey }) => [path, String(h.objects.get(artifactKey))])
        .sort((left, right) => left[0].localeCompare(right[0]))
    };
  };
  const reusedOutput = publicationOutput();
  const allChanges = await f.changes();
  assert.deepEqual(allChanges.changes, []);
  const fullRebuild = await body(await f.admin("POST", "site.publish", { expectedVersion: allChanges.version }), 200);
  assert.equal(fullRebuild.status, "released", JSON.stringify(fullRebuild));
  assert.deepEqual(fullRebuild.urls, [], "a site publication without changes renders nothing");
  assert.deepEqual(publicationOutput(), reusedOutput,
    "the same published inputs produce identical routes and SEO files whether routes are reused or rendered");
  const latest = (await site.read("cms.release.current")).snapshot;
  const movedAgain = (await site.read("cms.items.save", { ...versioned(latest.items.find(({ itemId }) => itemId === f.second.itemId)),
    values: { ...latest.items.find(({ itemId }) => itemId === f.second.itemId).values, slug: "second-moved-again" } }, { headers: headers() })).item;
  await publishCmsItem(site, movedAgain);
  assert.equal(manifest().routes.some(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/second-moved"), false,
    "publishing a CMS item removes the intermediate path after consecutive CMS slug changes");
  assert.equal(manifest().routes.some(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/second-moved-again"), true);
  const movedAgainSnapshot = (await site.read("cms.release.current")).snapshot;
  const movedFinal = (await site.read("cms.items.save", { ...versioned(movedAgainSnapshot.items.find(({ itemId }) => itemId === f.second.itemId)),
    values: { ...movedAgainSnapshot.items.find(({ itemId }) => itemId === f.second.itemId).values, slug: "second-moved-final" } }, { headers: headers() })).item;
  await publishCmsItem(site, movedFinal);
  assert.equal(manifest().routes.some(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/second-moved-again"), false);
  assert.equal(manifest().routes.some(({ pageId, path }) => pageId === detailPage.pageId && path === "/articles/second-moved-final"), true);
  const finalCms = (await site.read("cms.release.current")).snapshot;
  assert.deepEqual((await f.changes()).changes, []);
  assert.equal((await f.publishChanged(pending.version)).status, 409, "the same expected version cannot be replayed");
  assert.equal((await f.history()).releases.length, releasesBefore + 6);
  assert.equal(manifest().pages.find(({ pageId }) => pageId === "home").cmsReleaseId, finalCms.releaseId,
    "the published edition records the new CMS release for the list page");
  // D1 の公開記録は、一覧の公開物が変わった公開でだけ書く（最後の公開はスラッグだけを変え、一覧の題名は同じ）。
  assert.notEqual(h.sqlite.prepare("SELECT cms_release_id FROM managed_page_publications WHERE site_id = ? AND page_id = 'home' ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(site.siteId).cms_release_id, finalCms.releaseId, "an unchanged list page gets no new publication record");
});

testWithD1("saving site redirects keeps CMS redirects and leaves redirected pages out of discovery", async (t) => {
  const f = await cmsChangedFixture(t, "cms-redirect-keep");
  const { h, site } = f;
  const secondMoved = (await site.read("cms.items.save", { ...versioned(f.second), values: values("Second post moved", "second-moved") }, { headers: headers() })).item;
  assert.equal((await publishCmsItem(site, secondMoved)).status, "published");
  const manifest = () => JSON.parse(h.objects.get(h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?")
    .get(site.siteId).manifest_key));
  assert.ok(manifest().redirects.some(({ fromPath }) => fromPath === "/cms/posts/second"), "the CMS publication redirects the old item URL");

  const current = await body(await f.browser("GET", "/redirects"), 200);
  await body(await f.browser("PUT", "/redirects", { expectedVersion: current.version,
    redirects: [...current.redirects, { locale: "ja", fromPath: "/notes", toPath: "/" }] }), 200);
  assert.deepEqual(manifest().redirects.map(({ fromPath }) => fromPath).sort(), ["/cms/posts/second"], "saving the redirects is a draft");
  assert.equal((await body(await f.publishChanged(), 200)).status, "released");
  assert.deepEqual(manifest().redirects.map(({ fromPath }) => fromPath).sort(), ["/cms/posts/second", "/notes"],
    "publishing the site redirects keeps the redirects a CMS publication made");
  const moved = await f.lookup("/cms/posts/second", { redirect: "manual" });
  assert.equal(moved.status, 301);
  assert.match(moved.headers.get("Location"), /\/cms\/posts\/second-moved$/u);
  assert.equal((await f.lookup("/notes", { redirect: "manual" })).status, 301);
  const sitemap = await (await f.lookup("/sitemap.xml")).text();
  assert.doesNotMatch(sitemap, /\/notes</u, "a page answered by a redirect is left out of the sitemap");

  // 全量の公開でも同じ転送と sitemap になる。
  assert.equal((await body(await f.admin("POST", "site.publish", { expectedVersion: (await f.changes()).version }), 200)).status, "released");
  assert.deepEqual(manifest().redirects.map(({ fromPath }) => fromPath).sort(), ["/cms/posts/second", "/notes"]);
  assert.doesNotMatch(await (await f.lookup("/sitemap.xml")).text(), /\/notes</u);

  // 一覧に CMS の転送と同じ転送元を足しても、公開と同じく CMS の転送が応答し、一覧から消しても CMS の転送は残る。
  const cmsTarget = () => manifest().redirects.find(({ fromPath }) => fromPath === "/cms/posts/second")?.toPath;
  const withManual = await body(await f.browser("GET", "/redirects"), 200);
  await body(await f.browser("PUT", "/redirects", { expectedVersion: withManual.version,
    redirects: [...withManual.redirects, { locale: "ja", fromPath: "/cms/posts/second", toPath: "/" }] }), 200);
  assert.equal((await body(await f.admin("POST", "site.publish", { expectedVersion: (await f.changes()).version }), 200)).status, "released");
  assert.equal(cmsTarget(), "/cms/posts/second-moved");
  const removeManual = await body(await f.browser("GET", "/redirects"), 200);
  await body(await f.browser("PUT", "/redirects", { expectedVersion: removeManual.version,
    redirects: removeManual.redirects.filter(({ fromPath }) => fromPath !== "/cms/posts/second") }), 200);
  assert.equal((await body(await f.admin("POST", "site.publish", { expectedVersion: (await f.changes()).version }), 200)).status, "released");
  assert.equal(cmsTarget(), "/cms/posts/second-moved", "removing a manual redirect keeps the CMS redirect with the same source");
});

testWithD1("publishing one CMS item updates the published CMS release without any generic CMS route", async (t) => {
  const f = await cmsChangedFixture(t, "cms-release-pin");
  const { h, site } = f;
  // 詳細テンプレートを公開して、記事の汎用 route を無くす（本番の companies と同じく、release を指す公開 route が無い）。
  const { page: detailPage } = await pageChange(f.browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Article", path: "/articles" });
  const detailDraft = await body(await f.browser("GET", "/" + detailPage.pageId), 200);
  await body(await f.browser("PUT", "/" + detailPage.pageId + "/draft", { expectedVersion: detailDraft.version,
    document: { ...detailDraft.document, body: [{ type: "element", id: "post-title", tag: "h1", children: [{ type: "text", text: "Placeholder" }] }] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: detailPage.pageId, locale: "ja", lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] } } }), 200);
  assert.equal((await body(await f.publishChanged(), 200)).status, "released");
  // テンプレートだけの公開では汎用 route は残る。全量の公開で汎用 route を詳細テンプレートへの転送に変える。
  assert.equal((await body(await f.admin("POST", "site.publish", { expectedVersion: (await f.changes()).version }), 200)).status, "released");
  const manifest = () => JSON.parse(h.objects.get(h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?")
    .get(site.siteId).manifest_key));
  assert.deepEqual(manifest().routes.filter(({ pageId }) => pageId.startsWith("cms_")), []);
  assert.deepEqual((await f.changes()).changes, []);

  const edited = (await site.read("cms.items.save", { ...versioned(f.first), values: values("First post edited", "first") }, { headers: headers() })).item;
  assert.deepEqual((await f.changes()).changes, [], "a CMS draft is published by item, not listed for the site publication");
  const operationId = crypto.randomUUID();
  await body(await site.cli("POST", `cms.publish-now/posts/${edited.itemId}`, { expectedVersion: edited.revision, operationId }), 200);
  assert.equal((await body(await site.cli("GET", `cms.operation-status/${operationId}`), 200)).result.status, "published");
  const current = (await site.read("cms.release.current")).snapshot.releaseId;
  assert.equal(manifest().cmsReleases.ja, current);
  assert.deepEqual((await f.changes()).changes, []);
  const published = async (label) => {
    for (const path of ["/", "/articles/first"]) assert.match(await (await f.lookup(path)).text(), /First post edited/u, `${label}: ${path}`);
    assert.equal(manifest().cmsReleases.ja, current, label);
    assert.deepEqual((await f.changes()).changes, [], label);
  };
  await published("item publication");

  // 共通設定の公開と全量の公開で全ページを作り直しても、公開中の release を使う。
  const seo = await body(await f.browser("GET", "/seo-settings"), 200);
  await body(await f.browser("POST", "/seo-settings", { expectedVersion: seo.version, settings: { ...seo.settings, description: "Release pin" } }), 200);
  assert.equal((await body(await f.admin("POST", "site.publish", { expectedVersion: (await f.changes()).version }), 200)).status, "released");
  await published("publish --site");
  assert.equal((await body(await f.admin("POST", "site.publish", { expectedVersion: (await f.changes()).version }), 200)).status, "released");
  await published("publish --all");

  // CMS に結び付いたページの下書きを公開しても、公開中の release で描く。
  const home = await body(await f.browser("GET", "/home"), 200);
  await body(await f.browser("PUT", "/home/draft", { expectedVersion: home.version, document: { ...home.document, title: "Home edited" },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: "home", locale: "ja", lists: [{ templateNodeId: "post-item", collectionId: "posts", limit: 6,
      fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] }] } }), 200);
  assert.equal((await body(await f.publishChanged(), 200)).status, "released");
  await published("a bound page draft");
});

testWithD1("publish --changed rebuilds a translated page only when its noindex setting changes", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Indexability", slug: "indexability", locale: "ja" }), 201);
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const browser = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, editor + path, input);
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  const { page: english } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "en", title: "English", path: "/en" });
  const changes = async () => body(await admin("GET", "site.publication-changes"), 200);
  const publishChanged = async () => {
    const pending = await changes();
    return body(await admin("POST", "site.publish", { expectedVersion: pending.version }), 200);
  };
  await publishChanged();
  const manifest = () => {
    const key = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
    return JSON.parse(h.objects.get(key));
  };
  const route = (path) => manifest().routes.find((candidate) => candidate.path === path);
  const html = (path) => h.objects.get(route(path).artifactKey);
  assert.match(html("/"), /hreflang="en"/u);

  let draft = await body(await browser("GET", `/${english.pageId}?locale=en`), 200);
  await body(await browser("PUT", `/${english.pageId}/draft?locale=en`, { expectedVersion: draft.version,
    document: { ...draft.document, title: "English body update" } }), 200);
  const japaneseArtifact = route("/").artifactKey;
  await publishChanged();
  assert.equal(route("/").artifactKey, japaneseArtifact, "a body edit does not rebuild the translated route");

  draft = await body(await browser("GET", `/${english.pageId}?locale=en`), 200);
  await body(await browser("PUT", `/${english.pageId}/draft?locale=en`, { expectedVersion: draft.version,
    document: { ...draft.document, meta: { ...draft.document.meta, noindex: true } } }), 200);
  await publishChanged();
  assert.notEqual(route("/").artifactKey, japaneseArtifact, "the Japanese alternate is rebuilt after English becomes noindex");
  assert.doesNotMatch(html("/"), /hreflang="en"/u);
  assert.match(html("/en"), /name="robots" content="noindex, nofollow"/u);

  draft = await body(await browser("GET", `/${english.pageId}?locale=en`), 200);
  await body(await browser("PUT", `/${english.pageId}/draft?locale=en`, { expectedVersion: draft.version,
    document: { ...draft.document, meta: { ...draft.document.meta, noindex: false } } }), 200);
  await publishChanged();
  assert.match(html("/"), /hreflang="en"/u, "the Japanese alternate is restored when English becomes indexable again");
});

/** 描いた route の path を数える。`renderer` を渡すと、描画のコードの版を変えた後の公開を再現する。 */
function observeRenders(t) {
  const paths = [];
  managedRouteRenders.observe = ({ path }) => paths.push(path);
  t.after(() => { managedRouteRenders.observe = undefined; delete globalThis.__NIHO_TEST_RENDERER_VERSION__; });
  return { take: () => paths.splice(0).sort() };
}

/** 公開中の route（公開物と、配信・sitemap に出る項目）と SEO の出力。 */
function publishedOutput(h, siteId) {
  const manifest = JSON.parse(h.objects.get(h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(siteId).manifest_key));
  return {
    routes: manifest.routes.map(({ path, locale, pageId, digest, contentSecurityPolicy, title, description, noindex, lastModified, embeds, collection }) =>
      ({ path, locale, pageId, digest, contentSecurityPolicy, title, description, noindex, lastModified, embeds, collection })),
    redirects: manifest.redirects ?? [],
    fontStylesheet: manifest.fontStylesheet,
    seo: manifest.discoveryFiles.map(({ path, artifactKey }) => [path, String(h.objects.get(artifactKey))])
  };
}

testWithD1("every publication matches a publication that renders every route, after page, CMS, translation, setting and redirect changes", async (t) => {
  const f = await cmsChangedFixture(t, "reuse-equivalence");
  const { h, site, schemaRevision, browser, admin } = f;
  const renders = observeRenders(t);
  const published = async (response) => {
    const result = await body(await response, 200);
    assert.equal(result.status, "released", JSON.stringify(result));
    return result;
  };
  const publishAll = async () => published(admin("POST", "site.publish", { expectedVersion: (await f.changes()).version }));
  // 詳細テンプレート・その子のページ（パンくずに親の題名が出る）を足して公開する。
  const { page: detailPage } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Article", path: "/articles" });
  const detailDraft = await body(await browser("GET", "/" + detailPage.pageId), 200);
  await body(await browser("PUT", "/" + detailPage.pageId + "/draft", { expectedVersion: detailDraft.version,
    document: { ...detailDraft.document, body: [{ type: "element", id: "post-title", tag: "h1", children: [{ type: "text", text: "Placeholder" }] }] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: detailPage.pageId, locale: "ja", lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] } } }), 200);
  await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Child", path: "/notes/child" });
  await published(f.publishChanged());
  await publishAll();
  let renderer = 0;
  const check = async (label, { reused = true } = {}) => {
    const routes = publishedOutput(h, site.siteId).routes.length;
    const rendered = renders.take();
    if (reused) assert.ok(rendered.length < routes, `${label}: some routes are reused (${rendered.length} of ${routes} rendered)`);
    const output = publishedOutput(h, site.siteId);
    globalThis.__NIHO_TEST_RENDERER_VERSION__ = `full-${++renderer}`;
    await publishAll();
    assert.equal(renders.take().length, output.routes.length, `${label}: a new renderer renders every route`);
    assert.deepEqual(publishedOutput(h, site.siteId), output, `${label}: the reused publication equals a full one`);
  };
  renders.take();

  await f.heading("Notes body edited");
  await published(f.publishChanged());
  await check("page body");

  await pageChange(browser, { action: "update", target: { siteId: site.siteId, pageId: f.notes.pageId, locale: "ja" }, title: "Notes renamed", path: "/notes" });
  await publishAll();
  await check("page title");

  const current = () => site.read("cms.release.current").then(({ snapshot }) => snapshot);
  const firstItem = (await current()).items.find(({ itemId }) => itemId === f.first.itemId);
  await publishCmsItem(site, (await site.read("cms.items.save", { ...versioned(firstItem), values: values("First post edited", "first") }, { headers: headers() })).item);
  await check("CMS item value");

  await publishCmsItem(site, await saveDraft(site, await createDraft(site, schemaRevision), "Third post", "third"));
  await check("CMS item added");

  const live = await current();
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, live.releaseId,
    live.items.filter(({ itemId }) => itemId !== f.second.itemId)));
  assert.equal(publishedOutput(h, site.siteId).routes.some(({ path }) => path === "/articles/second"), false);
  // CMS の公開は、公開中の転送を引き継ぐので、消した項目の汎用 URL から詳細テンプレートへの転送が残る。
  // サイトの公開は転送一覧（下書き）と CMS の release から転送を作り直すので、その転送は消える（#528 段階4b で CMS の公開を揃える）。
  assert.ok(publishedOutput(h, site.siteId).redirects.some(({ fromPath }) => fromPath === "/cms/posts/second"));
  await publishAll();
  assert.equal(publishedOutput(h, site.siteId).redirects.some(({ fromPath }) => fromPath === "/cms/posts/second"), false);
  await check("CMS item removed");

  const { page: englishNotes } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "en", title: "Notes", path: "/en/notes" });
  await published(f.publishChanged());
  assert.match(String(h.objects.get(JSON.parse(h.objects.get(h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?")
    .get(site.siteId).manifest_key)).routes.find(({ path }) => path === "/notes").artifactKey)), /hreflang="en"/u);
  await check("translated page");

  const english = await body(await admin("GET", `pages.read/${englishNotes.pageId}?locale=en`), 200);
  await body(await admin("PUT", `pages.save/${englishNotes.pageId}?locale=en`, { expectedVersion: english.version,
    document: { ...english.document, meta: { ...english.document.meta, noindex: true } } }), 200);
  await published(f.publishChanged());
  await check("noindex");

  const styles = await body(await admin("GET", "site.styles.read"), 200);
  await body(await admin("PUT", "site.styles.edit", { expectedVersion: styles.draft.version,
    edits: [{ type: "set", styleKind: "token", name: "brand", value: { type: "color", value: "#0055aa" } }] }), 200);
  await published(f.publishChanged());
  await check("styles", { reused: false });

  const seo = await body(await browser("GET", "/seo-settings"), 200);
  await body(await browser("POST", "/seo-settings", { expectedVersion: seo.version, settings: { ...seo.settings, description: "Reuse policy" } }), 200);
  await published(f.publishChanged());
  await check("policy", { reused: false });

  const redirects = await body(await browser("GET", "/redirects"), 200);
  await body(await browser("PUT", "/redirects", { expectedVersion: redirects.version,
    redirects: [...redirects.redirects, { locale: "ja", fromPath: "/old-notes", toPath: "/notes" }] }), 200);
  await published(f.publishChanged());
  await check("redirect");
});

testWithD1("a page edit renders that page and the routes that read it, and a CMS item edit renders the routes that read the item", async (t) => {
  const f = await cmsChangedFixture(t, "reuse-renders");
  const { h, site, browser, admin } = f;
  const renders = observeRenders(t);
  await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Child", path: "/notes/child" });
  await body(await f.publishChanged(), 200);
  renders.take();

  await f.heading("Notes body edited");
  await body(await f.publishChanged(), 200);
  assert.deepEqual(renders.take(), ["/notes"], "a body edit renders only that page");

  const notes = await body(await admin("GET", `pages.read/${f.notes.pageId}?locale=ja`), 200);
  await body(await admin("PUT", `pages.save/${f.notes.pageId}?locale=ja`, { expectedVersion: notes.version,
    document: { ...notes.document, meta: { ...notes.document.meta, noindex: true } } }), 200);
  await body(await f.publishChanged(), 200);
  assert.deepEqual(renders.take(), ["/notes", "/notes/child"], "a noindex change also renders the child whose breadcrumb shows the page");

  // CMS の汎用 route: 項目の詳細と、その項目を読む一覧（CMS の一覧と、一覧を載せたホーム）だけ。
  const item = (await site.read("cms.release.current")).snapshot.items.find(({ itemId }) => itemId === f.first.itemId);
  await publishCmsItem(site, (await site.read("cms.items.save", { ...versioned(item), values: values("First post edited", "first") }, { headers: headers() })).item);
  assert.deepEqual(renders.take(), ["/", "/cms/posts", "/cms/posts/first"]);

  // 詳細テンプレートの項目: CMS の公開（予約・即時の公開と同じ入口）でも、その項目の詳細と一覧のページだけ。
  const { page: detailPage } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Article", path: "/articles" });
  const detailDraft = await body(await browser("GET", "/" + detailPage.pageId), 200);
  await body(await browser("PUT", "/" + detailPage.pageId + "/draft", { expectedVersion: detailDraft.version,
    document: { ...detailDraft.document, body: [{ type: "element", id: "post-title", tag: "h1", children: [{ type: "text", text: "Placeholder" }] }] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: detailPage.pageId, locale: "ja", lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] } } }), 200);
  await body(await f.publishChanged(), 200);
  renders.take();
  const edited = (await site.read("cms.items.save", { ...versioned((await site.read("cms.release.current")).snapshot.items
    .find(({ itemId }) => itemId === f.second.itemId)), values: values("Second post edited", "second") }, { headers: headers() })).item;
  const operationId = crypto.randomUUID();
  await body(await site.cli("POST", `cms.publish-now/posts/${edited.itemId}`, { expectedVersion: edited.revision, operationId }), 200);
  assert.equal((await body(await site.cli("GET", `cms.operation-status/${operationId}`), 200)).result.status, "published");
  assert.deepEqual(renders.take(), ["/", "/articles/second"]);
  assert.match(await (await f.lookup("/articles/second")).text(), /Second post edited/u);
});

testWithD1("a CMS publication does not conflict with a draft saved on a bound page, and records only pages whose routes changed", async (t) => {
  const f = await cmsChangedFixture(t, "cms-draft-race");
  const { h, site } = f;
  const homeRecords = () => h.sqlite.prepare("SELECT count(*) AS count FROM managed_page_publications WHERE site_id = ? AND page_id = 'home'").get(site.siteId).count;
  // 公開の準備から commit までの間に、ページの下書きが保存されたことにする（下書きの保存はページの current_version を変える）。
  const saveDraftBeforeCommit = (pageId) => { h.faults.beforePublicationBatch = () => {
    h.sqlite.prepare("UPDATE managed_pages SET current_version = ? WHERE site_id = ? AND page_id = ?").run(`p.${crypto.randomUUID()}`, site.siteId, pageId);
  }; };
  const item = async (itemId) => (await site.read("cms.release.current")).snapshot.items.find((entry) => entry.itemId === itemId);
  const publishNow = async (edited) => {
    const operationId = crypto.randomUUID();
    await body(await site.cli("POST", `cms.publish-now/posts/${edited.itemId}`, { expectedVersion: edited.revision, operationId }), 200);
    return (await body(await site.cli("GET", `cms.operation-status/${operationId}`), 200)).result.status;
  };

  // ホームの一覧を題名の順にする（項目を保存すると release の中の順が変わるため）。
  const home = await body(await f.browser("GET", "/home"), 200);
  await body(await f.browser("PUT", "/home/draft", { expectedVersion: home.version, document: home.document,
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: "home", locale: "ja", lists: [{ templateNodeId: "post-item", collectionId: "posts", limit: 6,
      order: { fieldId: "title", direction: "asc" }, fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] }] } }), 200);
  assert.equal((await body(await f.publishChanged(), 200)).status, "released");

  // CMS の公開（即時・予約の公開の入口）: 一覧を載せたホームの下書きの保存と競合しない。
  let records = homeRecords();
  const first = (await site.read("cms.items.save", { ...versioned(await item(f.first.itemId)), values: values("First post edited", "first") }, { headers: headers() })).item;
  saveDraftBeforeCommit("home");
  assert.equal(await publishNow(first), "published");
  assert.equal(h.faults.beforePublicationBatch, undefined, "the draft was saved between the preparation and the commit");
  assert.match(await (await f.lookup("/")).text(), /First post edited/u);
  assert.equal(homeRecords(), records + 1, "the home page's artifact changed, so it gets a publication record");

  // 一覧に出さない値だけを変えた公開: ホームは描き直しても公開物が同じなので、公開記録を書かない。
  records = homeRecords();
  const before = await item(f.second.itemId);
  const second = (await site.read("cms.items.save", { ...versioned(before), values: { ...before.values, body: "<p>Only the body changes</p>" } }, { headers: headers() })).item;
  assert.equal(await publishNow(second), "published");
  assert.equal(homeRecords(), records, "an unchanged artifact writes no publication record");

  // サイトの公開で公開中の版のまま描くページも、そのページの下書きの保存と競合しない。
  const pointerBefore = f.pointer();
  saveDraftBeforeCommit("home");
  assert.equal((await body(await f.publishChanged(), 200)).status, "released");
  assert.equal(h.faults.beforePublicationBatch, undefined);
  assert.notEqual(f.pointer(), pointerBefore);
  assert.match(await (await f.lookup("/")).text(), /First post edited/u);

  // 下書きから公開するページは、今どおり読んだときの版を条件にする。
  await f.heading("Notes edited");
  saveDraftBeforeCommit(f.notes.pageId);
  assert.equal((await f.publishChanged()).status, 409, "a page published from its draft still conflicts with a newer draft");
  assert.doesNotMatch(await (await f.lookup("/notes")).text(), /Notes edited/u);
});

testWithD1("a publication renders nothing when no input changed, and every route after the renderer changes", async (t) => {
  const f = await cmsChangedFixture(t, "reuse-renderer");
  const { h, site, admin } = f;
  const renders = observeRenders(t);
  const publishAll = async () => {
    const result = await body(await admin("POST", "site.publish", { expectedVersion: (await f.changes()).version }), 200);
    assert.equal(result.status, "released", JSON.stringify(result));
  };
  await publishAll();
  renders.take();
  const before = publishedOutput(h, site.siteId);
  await publishAll();
  assert.deepEqual(renders.take(), [], "nothing is rendered when no input changed");
  assert.deepEqual(publishedOutput(h, site.siteId), before);
  globalThis.__NIHO_TEST_RENDERER_VERSION__ = "next-renderer";
  await publishAll();
  assert.deepEqual(renders.take(), before.routes.map(({ path }) => path).sort(), "a new renderer renders every route");
  assert.deepEqual(publishedOutput(h, site.siteId), before, "the same renderer output keeps every artifact and lastmod");
});

testWithD1("font definitions, background images and the local business render only the routes that read them, and match a full publication", async (t) => {
  const f = await cmsChangedFixture(t, "reuse-site-inputs");
  const { h, site, browser, admin } = f;
  h.env.PUBLIC_IMAGE_RESIZING = "cloudflare";
  const renders = observeRenders(t);
  const published = async (response) => {
    const result = await body(await response, 200);
    assert.equal(result.status, "released", JSON.stringify(result));
    return result;
  };
  const publishAll = async () => published(admin("POST", "site.publish", { expectedVersion: (await f.changes()).version }));
  let renderer = 0;
  /** 再利用ありの公開が `expected` の route だけを描き、すべての route を描く公開と同じ出力になること。 */
  const check = async (label, expected) => {
    assert.deepEqual(renders.take(), expected, `${label}: only the routes that read the input are rendered`);
    const output = publishedOutput(h, site.siteId);
    globalThis.__NIHO_TEST_RENDERER_VERSION__ = `full-${++renderer}`;
    await publishAll();
    assert.equal(renders.take().length, output.routes.length, `${label}: a new renderer renders every route`);
    assert.deepEqual(publishedOutput(h, site.siteId), output, `${label}: the reused publication equals a full one`);
  };
  const html = async (path) => (await f.lookup(path)).text();
  const element = (id, tag, children, style) => ({ type: "element", id, tag, children, ...(style ? { style } : {}) });
  const background = (id, asset) => element(id, "div", [], { base: { height: 300, backgroundImage: { asset: { provider: "studio-upload", id: asset.id } } } });
  const saveDraft = async (pageId, bodyNodes, meta) => {
    const draft = await body(await browser("GET", "/" + pageId), 200);
    await body(await browser("PUT", "/" + pageId + "/draft", { expectedVersion: draft.version,
      document: { ...draft.document, ...(meta ? { meta: { ...draft.document.meta, ...meta } } : {}), body: bodyNodes } }), 200);
  };
  const createPage = async (title, path, bodyNodes, meta) => {
    const { page } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title, path });
    await saveDraft(page.pageId, bodyNodes, meta);
    return page;
  };
  await setFixturePublicPolicy(h, site, { frameOrigins: [], resourceOrigins: ["https://img.example.test"] });
  const upload = assetUploader(h);
  const [hero, wide, later] = await Promise.all([[640, 480], [800, 600], [400, 300]]
    .map(async ([width, height]) => (await body(await upload(site.siteId, pngBytes(width, height)), 200)).asset));
  // 書体を使うページ、背景画像のページ2つ、会場（事業所を読む）のページ。ホーム（"/"）も事業所を読む。
  await createPage("Serif", "/serif", [element("serif-heading", "h1", [{ type: "text", text: "明朝の見出し" }], { base: { fontFamily: "Test Serif" } })]);
  const backdrop = await createPage("Backdrop", "/backdrop", [element("backdrop-main", "main", [background("backdrop-hero", hero), background("backdrop-later", later)])]);
  await createPage("Gallery", "/gallery", [element("gallery-main", "main", [background("gallery-panel", wide)])]);
  await createPage("About", "/about", [element("about-heading", "h1", [{ type: "text", text: "会場" }])], { description: "会場の案内", structuredData: ["place"] });
  await published(f.publishChanged());
  await publishAll();
  renders.take();

  // 書体の定義: その family を使うページだけを描く。CMS の汎用 route と、書体を使わないページは描かない。
  const editFonts = async (fonts) => {
    const styles = await body(await admin("GET", "site.styles.read"), 200);
    assert.equal((await body(await admin("PUT", "site.styles.edit", { expectedVersion: styles.draft.version, edits: [{ type: "fonts", value: fonts }] }), 200)).status, "saved");
    await published(f.publishChanged());
  };
  const serif = { family: "Test Serif", sources: [{ url: "https://img.example.test/fonts/v1/test-serif.woff2", format: "woff2" }], weight: 400 };
  await editFonts([{ ...serif, display: "swap" }]);
  assert.match(await html("/serif"), /<link rel="stylesheet" href="\/s\/reuse-site-inputs\/_niho\/fonts\.css"><\/body>/u);
  await check("font definition added", ["/serif"]);
  await editFonts([{ ...serif, display: "block" }]);
  const serifHtml = await html("/serif");
  assert.match(serifHtml.slice(0, serifHtml.indexOf("</head>")), /@font-face\{font-family:"Test Serif";font-weight:400;font-display:block;/u);
  assert.doesNotMatch(serifHtml, /_niho\/fonts\.css/u, "a block face is written into the page instead of the external stylesheet");
  await check("font definition changed", ["/serif"]);

  // 背景画像: 背景を差し替えたページだけを描く。素材の記録（寸法）が変われば、その素材を背景に使うページだけを描く。
  await saveDraft(backdrop.pageId, [element("backdrop-main", "main", [background("backdrop-hero", wide), background("backdrop-later", later)])]);
  await published(f.publishChanged());
  assert.match(await html("/backdrop"), new RegExp(`<link rel="preload" as="image" imagesrcset="[^"]*${wide.id}`, "u"), "the first background is preloaded");
  await check("background image swapped", ["/backdrop"]);
  h.sqlite.prepare("UPDATE managed_site_assets SET width = 1600, height = 1200 WHERE site_id = ? AND asset_id = ?").run(site.siteId, wide.id);
  await publishAll();
  assert.match(await html("/gallery"), /width=1600,format=auto/u, "the wider record adds a wider version");
  await check("background image record", ["/backdrop", "/gallery"]);
  const renamed = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `/api/edit/v2/sites/${site.siteId}/operations/assets.update/studio-upload/${later.id}`,
    { expectedVersion: later.version, changes: { name: "後の背景", alt: "後の背景" } }), 200);
  assert.equal(renamed.status, "saved");
  await publishAll();
  assert.deepEqual(renders.take(), [], "renaming an image changes no published page");

  // 事業所の情報: トップと、事業所・会場を扱うページだけを描く。
  const business = { name: "架空のリビング", url: "https://organization.example/", image: null, telephone: "000-0000-0000",
    address: { postalCode: "000-0000", addressRegion: "架空県", addressLocality: "架空市", streetAddress: "架空町1-2-3", addressCountry: "JP" },
    geo: null, hasMap: null, openingHours: [], priceRange: null, priceSummary: null, access: null, maximumAttendeeCapacity: 40 };
  const saveBusiness = async (localBusiness) => {
    const seo = await body(await browser("GET", "/seo-settings"), 200);
    await body(await browser("POST", "/seo-settings", { expectedVersion: seo.version, settings: { ...seo.settings, localBusiness } }), 200);
    await published(f.publishChanged());
  };
  await saveBusiness(business);
  assert.match(await html("/"), /"@type":"LocalBusiness"/u);
  assert.match(await html("/about"), /"@type":"EventVenue"/u);
  await check("local business added", ["/", "/about"]);
  await saveBusiness({ ...business, telephone: "000-1111-2222" });
  assert.match(await html("/"), /000-1111-2222/u);
  await check("local business changed", ["/", "/about"]);
});

testWithD1("after a site restore, the next site publication releases the drafts and keeps the restored CMS release", async (t) => {
  const f = await cmsChangedFixture(t, "restore-then-publish");
  const { h, site, schemaRevision, lookup } = f;
  const styles = () => f.admin("GET", "site.styles.read").then((response) => body(response, 200));
  const editFooter = async (label) => body(await f.admin("PUT", "site.styles.edit", {
    expectedVersion: (await styles()).draft.version,
    edits: [{ type: "frame", locale: "ja", value: { header: [], footer: [frameElement("restore-footer", "footer", frameText(label))] } }]
  }), 200);
  const publishSite = async () => {
    const result = await body(await f.admin("POST", "site.publish", { expectedVersion: (await f.changes()).version }), 200);
    assert.equal(result.status, "released", JSON.stringify(result));
  };
  // 復元で戻すページの版。D1 の公開記録は復元の後も新しい版を指したまま残る。
  const { page: story } = await pageChange(f.browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Story", path: "/story" });
  const storyHeading = async (text) => {
    const page = await body(await f.admin("GET", `pages.read/${story.pageId}?locale=ja`), 200);
    await body(await f.admin("PUT", `pages.save/${story.pageId}?locale=ja`, { expectedVersion: page.version,
      document: { ...page.document, body: [frameElement("story-heading", "h1", frameText(text))] } }), 200);
  };
  await storyHeading("Story restored");
  await publishSite();
  await editFooter("Restored shared footer");
  await publishSite();
  const restoredVersion = f.pointer();
  await editFooter("Newer shared footer");
  await storyHeading("Story newer");
  const moved =(await site.read("cms.items.save", { ...versioned(f.second), values: values("Second moved", "second-moved") }, { headers: headers() })).item;
  const added = await saveDraft(site, await createDraft(site, schemaRevision), "Added article", "added");
  const { page: detail } = await pageChange(f.browser,
    { action: "create", siteId: site.siteId, locale: "ja", title: "Added detail template", path: "/article" });
  const detailDraft = await body(await f.browser("GET", `/${detail.pageId}`), 200);
  await body(await f.browser("PUT", `/${detail.pageId}/draft`, { expectedVersion: detailDraft.version,
    document: { ...detailDraft.document, body: [frameElement("article-title", "h1", frameText("Title"))] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: detail.pageId, locale: "ja", lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "article-title", fieldId: "title", target: "text" }] } }
  }), 200);
  await publishSite();
  assert.equal((await publishCmsItem(site, moved)).status, "published");
  assert.equal((await publishCmsItem(site, added)).status, "published");
  assert.equal((await lookup("/cms/posts/second", { redirect: "manual" })).status, 301);
  const addedGeneric = await lookup("/cms/posts/added", { redirect: "manual" });
  assert.equal(addedGeneric.status, 301, "the new detail template owns the item's public URL");
  assert.match(addedGeneric.headers.get("Location"), /\/article\/added$/u);
  assert.equal((await lookup("/article/added")).status, 200);
  assert.match(await (await lookup("/story")).text(), /Story newer/u);
  const draftStyles = await editFooter("Unpublished shared footer");
  await storyHeading("Story draft only");
  const cmsState = () => h.sqlite.prepare("SELECT state_json FROM managed_cms_state WHERE site_id = ?").get(site.siteId).state_json;
  const beforeRestore = cmsState();
  const restore = await body(await f.admin("POST", "site.publication-rollback", {
    expectedVersion: f.pointer(), releaseId: restoredVersion
  }), 200);
  assert.equal(restore.status, "rolled_back");
  const storyPublishedRevision = h.sqlite.prepare("SELECT published_revision FROM managed_pages WHERE site_id = ? AND page_id = ?")
    .get(site.siteId, story.pageId).published_revision;
  const restoredStory = (await readPublishedEdition({ db: h.env.DB, bucket: h.env.CMS_OBJECTS }, site.siteId)).pages.get(`${story.pageId}\u0000ja`);
  assert.ok(restoredStory && restoredStory.revision < storyPublishedRevision, "the restored edition pins an older revision than D1's publication record");
  // CMS の一覧の公開状態は、公開中の版の CMS release で決まる。D1 の CMS state は復元前の release を指したまま。
  const restoredRelease = JSON.parse(h.objects.get(h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?")
    .get(site.siteId).manifest_key)).cmsReleases.ja;
  assert.notEqual(restoredRelease, JSON.parse(beforeRestore).current.id);
  // 一覧の公開日時は、公開中の版の release の項目ごとの時刻（その項目を最後に公開した時刻）。復元で時刻も戻る（#704）。
  const restoredItems = new Map((await new CmsStore(h.env.DB, h.env.CMS_OBJECTS).snapshot(site.siteId, restoredRelease)).items
    .map((item) => [item.itemId, item.contentModifiedAt]));
  const newerItems = new Map((await new CmsStore(h.env.DB, h.env.CMS_OBJECTS).snapshot(site.siteId, JSON.parse(beforeRestore).current.id)).items
    .map((item) => [item.itemId, item.contentModifiedAt]));
  assert.ok(restoredItems.get(f.second.itemId) && newerItems.get(f.second.itemId), "both releases carry the item's times");
  assert.equal(newerItems.has(added.itemId), true, "the newer release published the added item");
  const verifyCmsList = async () => {
    const listed = new Map((await site.read("cms.items.list", { collectionId: "posts", deleted: false })).items.map((item) => [item.id, item]));
    assert.deepEqual([f.first, f.second, added].map(({ itemId }) => [listed.get(itemId)?.status, listed.get(itemId)?.publishedAt ?? null]),
      [["published", restoredItems.get(f.first.itemId)], ["changed", restoredItems.get(f.second.itemId)], ["draft", null]],
      "the list shows the restored release's items and their times, matching the public pages");
  };

  const verifyRestored = async () => {
    const storyHtml = await (await lookup("/story")).text();
    assert.match(storyHtml, /Story restored/u);
    assert.doesNotMatch(storyHtml, /Story newer|Story draft only/u);
    await verifyCmsList();
    for (const path of ["/", "/cms/posts"]) {
      const html = await (await lookup(path)).text();
      assert.match(html, /Second post/u);
      assert.doesNotMatch(html, /Second moved|Added article/u);
    }
    const notes = await (await lookup("/notes")).text();
    assert.match(notes, /Restored shared footer/u);
    assert.doesNotMatch(notes, /Newer shared footer|Unpublished shared footer/u);
    assert.equal((await lookup("/cms/posts/second", { redirect: "manual" })).status, 200);
    for (const path of ["/cms/posts/second-moved", "/cms/posts/added", "/article/added", "/article/first"]) {
      assert.equal((await lookup(path)).status, 404);
    }
    const sitemap = await (await lookup("/sitemap.xml")).text();
    assert.match(sitemap, /\/cms\/posts\/second</u);
    assert.doesNotMatch(sitemap, /\/(?:cms\/posts\/(?:second-moved|added)|article\/[^<]+)</u);
  };
  await verifyRestored();
  // 復元した版と下書きの違いは、未公開の変更に残る。次のサイトの公開でまとめて出し、CMS は復元した版の release のまま描く。
  const pending = (await f.changes()).changes;
  assert.ok(pending.some(({ kind, title }) => kind === "page" && title === "Story"));
  assert.ok(pending.some(({ kind, id }) => kind === "shared" && id === "site-styles"));
  await f.heading("Notes republished after restore");
  const historyLength = (await f.history()).releases.length;
  await publishSite();
  assert.equal((await f.history()).releases.length, historyLength + 1);
  assert.match(await (await lookup("/notes")).text(), /Notes republished after restore/u);
  assert.match(await (await lookup("/notes")).text(), /Unpublished shared footer/u);
  assert.match(await (await lookup("/story")).text(), /Story draft only/u);
  assert.equal((await styles()).published.version, draftStyles.version);
  assert.equal(JSON.parse(h.objects.get(h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?")
    .get(site.siteId).manifest_key)).cmsReleases.ja, restoredRelease, "the site publication keeps the restored edition's CMS release");
  const list = await (await lookup("/")).text();
  assert.match(list, /Second post/u);
  assert.doesNotMatch(list, /Second moved|Added article/u);
  await verifyCmsList();
  assert.equal(cmsState(), beforeRestore);

  // CMS の項目の公開は、公開中の版（復元した版）の release を基にする。
  await publishCmsItem(site, added);
  assert.match(await (await lookup("/")).text(), /Added article/u);
  assert.equal((await lookup("/article/added")).status, 200, "the republished detail template owns the added item's URL");
  assert.match(await (await lookup("/notes")).text(), /Unpublished shared footer/u);
  await publishCmsItem(site, moved);
  assert.equal((await lookup("/cms/posts/second", { redirect: "manual" })).status, 301);
  assert.equal((await lookup("/article/second-moved")).status, 200);
});

testWithD1("the published manifest lists every public page, and an old manifest without the list reads as the same edition", async (t) => {
  const h = await fixture(t, { cms: true });
  const slug = "edition-pages";
  const site = await cmsSite(h, slug);
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const browser = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, editor + path, input);
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, `/api/edit/v1/sites/${site.siteId}/operations/${path}`, input);
  const changes = () => admin("GET", "site.publication-changes").then((response) => body(response, 200));
  const publish = async () => {
    const result = await body(await admin("POST", "site.publish", { expectedVersion: (await changes()).version }), 200);
    assert.equal(result.status, "released", JSON.stringify(result));
  };
  const pointer = () => h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
  const manifest = () => JSON.parse(h.objects.get(pointer()));
  const store = { db: h.env.DB, bucket: h.env.CMS_OBJECTS };
  const { schemaRevision } = await site.read("cms.schema.read");
  // 項目0件の release。詳細テンプレートは項目の route を持たないが、公開中のページとして一覧に入る。
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, []));
  const emptyRelease = (await site.read("cms.release.current")).snapshot.releaseId;
  const { page: template } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Articles", path: "/articles" });
  const templateDraft = await body(await browser("GET", `/${template.pageId}`), 200);
  await body(await browser("PUT", `/${template.pageId}/draft`, { expectedVersion: templateDraft.version,
    document: { ...templateDraft.document, body: [frameElement("article-title", "h1", frameText("Title"))] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: template.pageId, locale: "ja", lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "article-title", fieldId: "title", target: "text" }] } }
  }), 200);
  await publish("changed");
  const published = manifest();
  const templatePage = published.pages.find(({ pageId }) => pageId === template.pageId);
  assert.deepEqual(templatePage, { pageId: template.pageId, locale: "ja", revision: templatePage.revision, path: "/articles", title: "Articles", cmsReleaseId: emptyRelease });
  assert.equal(published.routes.some(({ pageId }) => pageId === template.pageId), false, "the empty detail template has no route");
  assert.ok(published.pages.some(({ pageId }) => pageId === "home"));
  assert.deepEqual(published.cmsReleases, { ja: emptyRelease });
  assert.equal(published.siteStylesVersion, "initial");
  for (const field of ["publicPolicy", "publicPolicyVersion", "publicDomainVersion", "publicBaseUrl"]) assert.ok(Object.hasOwn(published, field), field);
  assert.deepEqual((await changes()).changes, [], "the published empty template is not a pending change");

  // 公開 Worker は一覧を読まないので、一覧が崩れた manifest も配信する。Studio は公開中の版として読まずに止まる。
  const servingKey = pointer();
  const brokenText = JSON.stringify({ ...published, pages: published.pages.map((page) => ({ ...page, revision: 0, laterPageField: true })) });
  const brokenKey = `managed-sites/${site.siteId}/manifests/${createHash("sha256").update(brokenText).digest("hex")}.json`;
  h.objects.set(brokenKey, brokenText);
  h.sqlite.prepare("UPDATE managed_site_publication_state SET manifest_key = ? WHERE site_id = ?").run(brokenKey, site.siteId);
  const served = await h.fetch(`${PUBLIC_ORIGIN}/s/${slug}/`, { headers: { "Cache-Control": "no-cache" } });
  assert.equal(served.status, 200, "a broken page list does not stop public delivery");
  await assert.rejects(readPublishedEdition(store, site.siteId), /current publication manifest invalid/u);
  h.sqlite.prepare("UPDATE managed_site_publication_state SET manifest_key = ? WHERE site_id = ?").run(servingKey, site.siteId);

  // 旧形式（ページの一覧と CMS release を持たない manifest）に置き換えても、公開中の版は同じに組み立てられる。
  const edition = await readPublishedEdition(store, site.siteId);
  const pending = await changes();
  const useLegacyManifest = () => {
    const { pages: _pages, cmsReleases: _cmsReleases, ...legacy } = manifest();
    // 写しは key が変わり、公開記録を manifest_key では引けず、作成時刻（秒）までの記録で引く。公開は manifest の createdAt を
    // 記録より先に決めるため、秒の境目をまたぐと今の公開の記録が落ちる。写しは今の時刻にして、ここまでの記録を引けるようにする。
    legacy.createdAt = new Date().toISOString();
    const text = JSON.stringify(legacy);
    const key = `managed-sites/${site.siteId}/manifests/${createHash("sha256").update(text).digest("hex")}.json`;
    h.objects.set(key, text);
    h.sqlite.prepare("UPDATE managed_site_publication_state SET manifest_key = ? WHERE site_id = ?").run(key, site.siteId);
  };
  useLegacyManifest();
  const legacy = await readPublishedEdition(store, site.siteId);
  assert.equal(legacy.manifest.pages, undefined);
  const pageIdentities = (pages) => [...pages.entries()].map(([key, { title: _title, ...page }]) => [key, page]).sort();
  assert.deepEqual(pageIdentities(legacy.pages), pageIdentities(edition.pages), "legacy page identities agree without the optional catalog titles");
  assert.deepEqual([...legacy.cmsReleases], [...edition.cmsReleases]);
  assert.equal(legacy.siteStylesVersion, edition.siteStylesVersion);
  assert.deepEqual((await changes()).changes, pending.changes);
  await publish("all");
  assert.deepEqual(manifest().pages, published.pages, "a full publication from an old manifest writes the same page list");
  assert.deepEqual(manifest().cmsReleases, published.cmsReleases);
  useLegacyManifest();
  const redirects = await body(await browser("GET", "/redirects"), 200);
  await body(await browser("PUT", "/redirects", { expectedVersion: redirects.version, redirects: [{ locale: "ja", fromPath: "/old-articles", toPath: "/articles" }] }), 200);
  assert.equal(manifest().pages, undefined, "saving redirects does not write a manifest");
  await publish();
  assert.deepEqual(manifest().pages, published.pages, "publishing the saved redirects writes the page list into an old manifest");
  assert.deepEqual(manifest().cmsReleases, published.cmsReleases);

  // 公開中の空の詳細テンプレートは、項目を公開すると CMS の公開で作り直される。
  const item = await saveDraft(site, await createDraft(site, schemaRevision), "First article", "first");
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, emptyRelease, [item]));
  const release = (await site.read("cms.release.current")).snapshot.releaseId;
  assert.notEqual(release, emptyRelease);
  const lookup = (path) => h.fetch(`${PUBLIC_ORIGIN}/s/${slug}${path}`, { headers: { "Cache-Control": "no-cache" } });
  assert.match(await (await lookup("/articles/first")).text(), /First article/u);
  assert.equal(manifest().pages.find(({ pageId }) => pageId === template.pageId).cmsReleaseId, release);

  // 一覧を持たない旧形式の manifest へ戻すと、空の詳細テンプレートは、D1 の最新の公開記録ではなく、その manifest の時点の記録で読む。
  const { pages: _publishedPages, ...oldFormat } = published;
  h.objects.set(servingKey, JSON.stringify(oldFormat));
  h.sqlite.prepare("UPDATE managed_site_publication_state SET manifest_key = ? WHERE site_id = ?").run(servingKey, site.siteId);
  const rolledBack = await readPublishedEdition(store, site.siteId);
  const { title: _catalogTitle, ...legacyTemplatePage } = templatePage;
  assert.deepEqual(rolledBack.pages.get(`${template.pageId}\u0000ja`), legacyTemplatePage,
    "the template keeps the release recorded with the old manifest after a later CMS release");
});

testWithD1("an old manifest reads the publication records of its point in the publication history, whatever the commit times", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "edition-history-point");
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const browser = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, editor + path, input);
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, `/api/edit/v1/sites/${site.siteId}/operations/${path}`, input);
  const store = { db: h.env.DB, bucket: h.env.CMS_OBJECTS };
  const state = () => h.sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId);
  const { schemaRevision } = await site.read("cms.schema.read");
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, []));
  // 項目0件の詳細テンプレートは route を持たず、旧形式の manifest では公開記録だけが公開中の版を示す。
  const { page: template } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Articles", path: "/articles" });
  const publishTemplate = async (heading) => {
    const draft = await body(await browser("GET", `/${template.pageId}`), 200);
    const saved = await body(await browser("PUT", `/${template.pageId}/draft`, { expectedVersion: draft.version,
      document: { ...draft.document, body: [frameElement("article-title", "h1", frameText(heading))] },
      cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: template.pageId, locale: "ja", lists: [],
        detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "article-title", fieldId: "title", target: "text" }] } } }), 200);
    assert.equal(saved.status, "saved");
    const published = await body(await admin("POST", "site.publish", { expectedVersion: (await body(await admin("GET", "site.publication-changes"), 200)).version }), 200);
    assert.equal(published.status, "released", JSON.stringify(published));
    const { version, manifest_key } = state();
    const manifest = JSON.parse(h.objects.get(manifest_key));
    return { version, manifest, revision: manifest.pages.find(({ pageId }) => pageId === template.pageId).revision };
  };
  const first = await publishTemplate("First");
  const second = await publishTemplate("Second");
  assert.notEqual(first.revision, second.revision);
  // 秒の境界を再現する（テストの DB だけ、記録の時刻を書き換える）。最初の公開の記録は manifest の createdAt の次の秒に commit し、
  // 次の公開の記録は最初の manifest の createdAt と同じ秒に commit したことにする。
  h.sqlite.exec("DROP TRIGGER managed_page_publications_are_immutable");
  const second0 = Math.floor(Date.parse(first.manifest.createdAt) / 1000);
  const records = h.sqlite.prepare("SELECT id FROM managed_page_publications WHERE site_id = ? AND page_id = ? ORDER BY rowid").all(site.siteId, template.pageId);
  h.sqlite.prepare("UPDATE managed_page_publications SET created_at = ? WHERE id = ?").run(second0 + 1, records[0].id);
  h.sqlite.prepare("UPDATE managed_page_publications SET created_at = ? WHERE id = ?").run(second0, records[1].id);
  // 旧形式（ページの一覧と CMS release を持たない manifest）に書き換え、その公開の版で読む。
  const legacyRevision = async ({ version, manifest }) => {
    const { pages: _pages, cmsReleases: _cmsReleases, ...legacy } = manifest;
    const text = JSON.stringify(legacy);
    const manifestKey = `managed-sites/${site.siteId}/manifests/${createHash("sha256").update(text).digest("hex")}.json`;
    h.objects.set(manifestKey, text);
    return (await readPublishedEdition(store, site.siteId, { version, manifestKey })).pages.get(`${template.pageId}\u0000ja`)?.revision;
  };
  assert.equal(await legacyRevision(first), first.revision, "the first manifest reads its own record, committed in the next second");
  assert.equal(await legacyRevision(second), second.revision);
});

testWithD1("the site publication needs only pages.publish and does not wait on CMS grants or the CMS generation", async (t) => {
  const f = await cmsChangedFixture(t, "cms-only-cli-publish");
  const { h, site } = f;
  await site.read("cms.items.save", { ...versioned(f.first), values: values("First post v2", "first") }, { headers: headers() });
  await f.heading("Notes by service");
  const grant = h.sqlite.prepare(`INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject, expires_at)
    VALUES (?, ?, ?, ?, ?, unixepoch() + 600)`);
  grant.run(SERVICE_CLIENT, site.projectId, site.siteId, "pages.read", OWNER);
  grant.run(SERVICE_CLIENT, site.projectId, site.siteId, "pages.publish", OWNER);
  const serviceEditor = { cli: true, service: true, token: h.serviceToken };
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const pending = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes", undefined, serviceEditor), 200);
  assert.deepEqual(pending.changes.map(({ kind, title }) => [kind, title]), [["page", "Notes"]], "a CMS draft is not part of the site publication");
  const releaseBefore = (await site.read("cms.release.current")).snapshot.releaseId;
  const cmsGeneration = h.sqlite.prepare("SELECT generation FROM managed_cms_state WHERE site_id = ?").get(site.siteId).generation;
  h.faults.beforePublicationBatch = () => h.sqlite.prepare("UPDATE managed_cms_state SET generation = ? WHERE site_id = ?").run(`${cmsGeneration}-raced`, site.siteId);
  const released = await body(await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: pending.version }, serviceEditor), 200);
  assert.equal(released.status, "released", "a CMS save during the publication does not stop it");
  assert.match(await (await f.lookup("/notes")).text(), /Notes by service/u);
  assert.equal((await site.read("cms.release.current")).snapshot.releaseId, releaseBefore);
  assert.doesNotMatch(await (await f.lookup("/")).text(), /First post v2/u);
  assert.deepEqual((await f.changes()).changes, []);
});

testWithD1("CMS workspace statuses follow the published values, and CMS drafts stay out of the site publication changes", async (t) => {
  const f = await cmsChangedFixture(t, "cms-same-values");
  const { site } = f;
  const published = (await site.read("cms.release.current")).snapshot.items.find((item) => item.itemId === f.first.itemId);
  const readSummary = () => site.read("cms.items.read", { collectionId: "posts", itemId: f.first.itemId }).then(({ summary }) => summary);
  const edited = (await site.read("cms.items.save", { ...versioned(f.first), values: values("First post v2", "first") }, { headers: headers() })).item;
  assert.equal((await readSummary()).status, "changed");
  assert.deepEqual((await f.changes()).changes, [], "CMS drafts are published by item, not by the site publication");
  const restored = (await site.read("cms.items.save", { ...versioned(edited), values: values("First post", "first") }, { headers: headers() })).item;
  assert.notEqual(restored.revision, published.revision, "the draft is a new revision");
  const summary = await readSummary();
  assert.equal(summary.status, "published");
  assert.equal(summary.revision, restored.revision, "editing and saving still use the actual draft revision");
  const { items } = await site.read("cms.items.list", { collectionId: "posts", deleted: false });
  assert.equal(items.find(({ id }) => id === f.first.itemId).status, "published");
  assert.deepEqual((await f.changes()).changes, []);
});

/** CMS の定義を保存する（GUI の「保存」・`cms-schema-save` と同じ計画と適用）。 */
async function applyCmsSchema(site, change, replacements = []) {
  const initial = await site.read("cms.schema.read");
  const { routeTableRevision } = await site.read("cms.release.current");
  const definition = structuredClone(initial);
  change(definition);
  const plan = (await site.read("cms.schema.plan", { expectedSchemaRevision: initial.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], nextSchema: definition, replacements })).plan;
  return (await site.read("cms.schema.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken })).result.schemaRevision;
}

testWithD1("a CMS definition change is published by the site publication with the published values, and items publish again afterwards (#528)", async (t) => {
  const f = await cmsChangedFixture(t, "cms-schema-change");
  const { h, site, lookup } = f;
  const before = (await site.read("cms.release.current")).snapshot;
  // 公開していない下書きの直しは、定義の変更の公開に混ぜない。
  const draft = await saveDraft(site, f.first, "First draft only", "first");
  const schemaRevision = await applyCmsSchema(site, (definition) => {
    definition.collections[0].fields[0].label = "題名";
    definition.collections[0].fields.push({ fieldId: "subtitle", key: "subtitle", label: "副題", type: "text", placement: "main" });
  });
  const { items } = await site.read("cms.items.list", { collectionId: "posts", deleted: false });
  assert.deepEqual(items.map(({ status }) => status), ["changed", "changed"]);
  const pending = await f.changes();
  assert.deepEqual(pending.changes, [{ kind: "shared", id: "cms-schema", label: "CMS の定義", appliesToAllPages: true }]);
  const pointer = f.pointer();
  // 定義を公開する前の項目の公開は、何を先にするかを1つの理由で伝え、何も切り替えない。
  const moved = (await site.read("cms.items.read", { collectionId: "posts", itemId: f.first.itemId })).item;
  const early = await body(await site.cli("POST", `cms.publish-now/posts/${moved.itemId}`, { expectedVersion: moved.revision, operationId: crypto.randomUUID() }), 422);
  assert.equal(early.error, "validation_failed");
  assert.deepEqual(early.fields.map(({ field }) => field), ["_base"]);
  assert.match(early.fields[0].message, /先に、.*「CMS の定義」を公開してください/u);
  assert.equal(f.pointer(), pointer);
  const released = await body(await f.admin("POST", "site.publish", { expectedVersion: pending.version, scope: "selection", pages: [], shared: ["cms-schema"] }), 200);
  assert.equal(released.status, "released", JSON.stringify(released));
  assert.notEqual(f.pointer(), pointer);
  const after = (await site.read("cms.release.current")).snapshot;
  assert.equal(after.schema.schemaRevision, schemaRevision, "the published items are released in the new definition");
  assert.deepEqual(after.items.map(({ itemId }) => itemId), before.items.map(({ itemId }) => itemId));
  assert.deepEqual(after.items.map(({ values }) => values.title), before.items.map(({ values }) => values.title), "published values, not drafts");
  assert.ok(after.items.every(({ values }) => values.subtitle === ""));
  assert.ok(after.items.every(({ revision }, index) => revision !== before.items[index].revision && revision !== draft.revision));
  const registered = h.sqlite.prepare("SELECT schema_revision FROM managed_cms_revisions WHERE site_id = ? AND revision = ?");
  assert.ok(after.items.every(({ revision }) => registered.get(site.siteId, revision)?.schema_revision === schemaRevision));
  assert.equal(h.sqlite.prepare("SELECT operation FROM managed_cms_audit WHERE site_id = ? ORDER BY rowid DESC LIMIT 1").get(site.siteId).operation, "cms.schema.published");
  assert.doesNotMatch(await (await lookup("/")).text(), /First draft only/u);
  assert.match(await (await lookup("/")).text(), /First post/u);
  assert.deepEqual((await f.changes()).changes, [], "nothing is left unpublished");
  const { items: listed } = await site.read("cms.items.list", { collectionId: "posts", deleted: false });
  assert.deepEqual(listed.find(({ id }) => id === f.second.itemId).status, "published", "an unedited item is published in the new definition");
  // その後は、項目ごとの公開が新しい定義の release で通る。
  const latest = (await site.read("cms.items.read", { collectionId: "posts", itemId: f.first.itemId })).item;
  assert.equal((await publishCmsItem(site, latest)).status, "published");
  assert.match(await (await lookup("/")).text(), /First draft only/u);
});

testWithD1("a CMS definition change whose published values cannot move stops the site publication with the item and field (#528)", async (t) => {
  const f = await cmsChangedFixture(t, "cms-schema-blocked");
  const { h, site } = f;
  // 下書きには値を入れて定義を保存できるが、公開中の値には必須の欄が無い。
  const state = JSON.parse(h.sqlite.prepare("SELECT state_json FROM managed_cms_state WHERE site_id = ?").get(site.siteId).state_json);
  const replacements = Object.values(state.items).map(({ collectionId, itemId }) => ({ collectionId, itemId, locale: "ja", values: { summary: "要約の下書き" } }));
  await applyCmsSchema(site, (definition) => {
    definition.collections[0].fields.push({ fieldId: "summary", key: "summary", label: "要約", type: "text", required: true, placement: "main" });
  }, replacements);
  const pending = await f.changes();
  assert.ok(pending.changes.some(({ id }) => id === "cms-schema"));
  const pointer = f.pointer(), releases = f.releases();
  const cmsState = () => h.sqlite.prepare("SELECT generation, state_json FROM managed_cms_state WHERE site_id = ?").get(site.siteId);
  const stateBefore = cmsState();
  const refused = await body(await f.publishChanged(pending.version), 422);
  assert.equal(refused.error, "validation_failed");
  assert.match(refused.reason, /CMS の定義の変更を、公開中の項目に移せません。「[^」]+」の「(First post|Second post)」の「要約」/u);
  assert.ok(refused.problems.length >= 2);
  assert.ok(refused.problems.every(({ fieldId, locale }) => fieldId === "summary" && locale === "ja"));
  assert.equal(f.pointer(), pointer, "nothing switches");
  assert.equal(f.releases(), releases);
  assert.deepEqual(cmsState(), stateBefore);
});

testWithD1("an invalid CMS draft does not block the site publication, and its own publication switches nothing", async (t) => {
  const f = await cmsChangedFixture(t, "cms-blocked");
  const { h, site, schemaRevision, lookup } = f;
  // A second item with the slug of a published item makes the release plan invalid.
  const clash = await saveDraft(site, await createDraft(site, schemaRevision), "Clash", "first");
  await f.heading("Notes published again");
  const stateBefore = h.sqlite.prepare("SELECT generation, state_json FROM managed_cms_state WHERE site_id = ?").get(site.siteId);
  const ledgerBefore = f.releases();
  const homeBefore = await (await lookup("/")).text();
  const released = await body(await f.publishChanged(), 200);
  assert.equal(released.status, "released");
  assert.match(await (await lookup("/notes")).text(), /Notes published again/u);
  assert.equal(await (await lookup("/")).text(), homeBefore);
  const pointerBefore = f.pointer(), releasesBefore = (await f.history()).releases.length;
  const refused = await site.cli("POST", `cms.publish-now/posts/${clash.itemId}`, { expectedVersion: clash.revision, operationId: crypto.randomUUID(), redirect: true });
  assert.equal(refused.status, 422);
  assert.equal(f.pointer(), pointerBefore);
  assert.deepEqual(h.sqlite.prepare("SELECT generation, state_json FROM managed_cms_state WHERE site_id = ?").get(site.siteId), stateBefore);
  assert.equal(f.releases(), ledgerBefore);
  assert.equal((await f.history()).releases.length, releasesBefore);
});

testWithD1("GUI and CLI CMS publications finish in the request, replay by operation ID, and change nothing on a race or invalid input", async (t) => {
  const f = await cmsChangedFixture(t, "cms-in-request");
  const { h, site, lookup } = f;
  const cmsState = () => ({ ...h.sqlite.prepare("SELECT generation, state_json FROM managed_cms_state WHERE site_id = ?").get(site.siteId) });
  const receipts = (operationId) => h.sqlite.prepare("SELECT count(*) AS count FROM managed_cms_receipts WHERE site_id = ? AND operation_id = ?")
    .get(site.siteId, operationId).count;
  const sitemap = async () => (await lookup("/sitemap.xml")).text();
  const current = () => site.read("cms.release.current").then(({ snapshot }) => snapshot);

  // GUI の「公開する」（cms.release.apply）は、その応答の中で公開済みになる。
  const firstV2 = (await site.read("cms.items.save", { ...versioned(f.first), values: values("First post v2", "first-v2") }, { headers: headers() })).item;
  const guiPlan = await releasePlan(site, f.schemaRevision, (await current()).releaseId, [firstV2, f.second]);
  const ledgerBefore = f.releases();
  const published = await site.read("cms.release.apply", guiPlan);
  assert.equal(published.status, "published");
  assert.equal(published.operationId, guiPlan.operationId);
  assert.equal((await current()).releaseId, published.result.releaseId);
  assert.equal(f.releases(), ledgerBefore + 1);
  assert.match(await (await lookup("/")).text(), /First post v2/u);
  assert.match(await (await lookup("/cms/posts/first-v2")).text(), /First post v2/u);
  assert.match(await sitemap(), /\/cms\/posts\/first-v2</u);
  assert.deepEqual((await site.read("cms.release.status", { operationId: guiPlan.operationId })).delivery,
    { state: "delivered", failure: null, deliveredAt: published.result.publishedAt });
  // 同じ operation ID の再送は、受領記録から同じ結果を返し、公開し直さない。
  const pointerAfterGui = f.pointer();
  assert.deepEqual(await site.read("cms.release.apply", guiPlan), published);
  assert.equal(f.pointer(), pointerAfterGui);
  assert.equal(f.releases(), ledgerBefore + 1);
  assert.equal(receipts(guiPlan.operationId), 1);

  // CLI の cms.publish-now も、その応答の中で公開済みになる。
  const secondV2 = (await site.read("cms.items.save", { ...versioned(f.second), values: values("Second post v2", "second-v2") }, { headers: headers() })).item;
  const operationId = crypto.randomUUID(), cliPath = `cms.publish-now/posts/${secondV2.itemId}`;
  const cliPublished = await body(await site.cli("POST", cliPath, { expectedVersion: secondV2.revision, operationId }), 200);
  assert.equal(cliPublished.status, "published");
  assert.equal(cliPublished.item.status, "published");
  assert.deepEqual(cliPublished.publicationTarget, { siteName: "CMS Fixture", publicBaseUrl: `${PUBLIC_ORIGIN}/s/cms-in-request` });
  assert.match(await (await lookup("/cms/posts/second-v2")).text(), /Second post v2/u);
  assert.match(await sitemap(), /\/cms\/posts\/second-v2</u);
  const pointerAfterCli = f.pointer();
  assert.deepEqual(await body(await site.cli("POST", cliPath, { expectedVersion: secondV2.revision, operationId }), 200), cliPublished);
  assert.equal(f.pointer(), pointerAfterCli);
  assert.equal(receipts(operationId), 1);
  assert.deepEqual(await body(await site.cli("GET", `cms.operation-status/${operationId}`), 200),
    { status: "completed", operationId, httpStatus: 200, result: cliPublished });

  // 公開版の pointer が途中で動いたら 409。CMS の state・release の記録・受領記録は変わらず、同じ操作で公開し直せる。
  const firstV3 = (await site.read("cms.items.save", { ...versioned(firstV2), values: values("First post v3", "first-v2") }, { headers: headers() })).item;
  const racedPlan = await releasePlan(site, f.schemaRevision, (await current()).releaseId, [firstV3, secondV2]);
  const stateBeforeRace = cmsState(), ledgerBeforeRace = f.releases();
  h.faults.beforePublicationBatch = () => h.sqlite.prepare("UPDATE managed_site_publication_state SET version = ? WHERE site_id = ?")
    .run("p.raced-publication", site.siteId);
  assert.deepEqual(await body(await site.post("cms.release.apply", racedPlan), 409), { status: "conflict" });
  assert.equal(f.pointer(), "p.raced-publication", "the other publication stays live");
  assert.deepEqual(cmsState(), stateBeforeRace);
  assert.equal(f.releases(), ledgerBeforeRace);
  assert.equal(receipts(racedPlan.operationId), 0);
  assert.match(await (await lookup("/")).text(), /First post v2/u);
  assert.equal((await site.read("cms.release.apply", racedPlan)).status, "published");
  assert.match(await (await lookup("/")).text(), /First post v3/u);

  // 公開できない入力（詳細ページの URL が公開中のページと重なる）は 422 と理由・URL。何も変えない。
  const clashPage = (await pageChange(f.browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Clash", path: "/articles/clash" })).page;
  assert.ok(clashPage.pageId);
  await body(await f.publishChanged(), 200);
  const detailPage = (await pageChange(f.browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Article", path: "/articles" })).page;
  const detailDraft = await body(await f.browser("GET", "/" + detailPage.pageId), 200);
  const detailSaved = await body(await f.browser("PUT", "/" + detailPage.pageId + "/draft", { expectedVersion: detailDraft.version,
    document: { ...detailDraft.document, body: [{ type: "element", id: "post-title", tag: "h1", children: [{ type: "text", text: "Placeholder" }] }] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: detailPage.pageId, locale: "ja", lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] } } }), 200);
  assert.equal(detailSaved.status, "saved");
  await body(await f.publishChanged(), 200);
  const clash = (await site.read("cms.items.save", { ...versioned(firstV3), values: values("Clash post", "clash") }, { headers: headers() })).item;
  const clashPlan = await releasePlan(site, f.schemaRevision, (await current()).releaseId, [clash, secondV2]);
  const stateBeforeInvalid = cmsState(), pointerBeforeInvalid = f.pointer(), ledgerBeforeInvalid = f.releases();
  // 公開できない入力では、release と URL 表を保存しない（容量に数えない object を残さない）。
  const releaseObjects = () => [...f.h.objects.keys()].filter((key) => key.startsWith(`sites/${site.siteId}/releases/`)
    || key.startsWith(`sites/${site.siteId}/routes/`)).length;
  const objectsBeforeInvalid = releaseObjects();
  const invalid = await body(await site.post("cms.release.apply", clashPlan), 422);
  assert.equal(invalid.error, "validation_failed");
  assert.equal(invalid.problems[0].code, "route");
  assert.match(invalid.problems[0].message, /URL が、ほかのページか CMS 項目の URL と重なっています/u);
  assert.equal(invalid.reason, invalid.problems[0].message);
  assert.match(invalid.failedUrl, /^https:\/\/.*\/s\/cms-in-request\//u);
  assert.equal(invalid.problems[0].url, invalid.failedUrl);
  assert.deepEqual(cmsState(), stateBeforeInvalid);
  assert.equal(f.pointer(), pointerBeforeInvalid);
  assert.equal(f.releases(), ledgerBeforeInvalid);
  assert.equal(receipts(clashPlan.operationId), 0);
  assert.equal(releaseObjects(), objectsBeforeInvalid, "a refused publication stores no release or route table");
  const cliInvalid = await body(await site.cli("POST", `cms.publish-now/posts/${clash.itemId}`,
    { expectedVersion: clash.revision, operationId: crypto.randomUUID() }), 422);
  assert.equal(cliInvalid.error, "validation_failed");
  assert.equal(cliInvalid.reason, invalid.reason);
  assert.deepEqual(cmsState(), stateBeforeInvalid);
  assert.equal(releaseObjects(), objectsBeforeInvalid);
});

test("the publication commit calls the after-publish hook once, only when the pointer switches", async () => {
  const calls = [], publication = { siteId: "site-a", manifestKey: "managed-sites/site-a/manifests/next.json", manifestVersion: "p.next" };
  const commit = { statements: [{}, {}], audit: null, before: 0, pointer: 0, after: 2, publication };
  const store = (changes) => ({ afterPublish: (value) => calls.push(value),
    db: { batch: async () => [{ success: true, meta: { changes } }, { success: true, meta: { changes: 0 } }] } });
  assert.equal((await commitPublication(store(0), commit)).committed, false);
  assert.deepEqual(calls, [], "a compare-and-swap that does not switch the pointer does not call the hook");
  assert.equal((await commitPublication(store(2), commit)).committed, true, "rows written by triggers still count as the switch");
  assert.deepEqual(calls, [publication]);
  await assert.rejects(commitPublication({ ...store(1), db: { batch: async () => [{ success: false }] } }, commit), /batch failed/u);
  assert.equal(calls.length, 1);
});

testWithD1("a CMS publication calls the after-publish hook once with the new edition, and not on a replay or a race", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "after-publish");
  const calls = [];
  const store = new CmsStore(h.env.DB, h.env.CMS_OBJECTS, undefined, PUBLIC_ORIGIN, false, (value) => calls.push(value));
  const apply = (input) => managedCmsApi(new Request(`${MANAGEMENT_ORIGIN}${site.endpoint}/cms.release.apply`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: MANAGEMENT_ORIGIN, "Sec-Fetch-Site": "same-origin" },
    body: JSON.stringify({ siteId: site.siteId, ...input })
  }), store, { siteId: site.siteId, projectId: site.projectId, actor: { id: OWNER, cli: false } }, "cms.release.apply", 2);
  const { schemaRevision } = await site.read("cms.schema.read");
  const draft = await saveDraft(site, await createDraft(site, schemaRevision), "Hooked", "hooked");
  const plan = await releasePlan(site, schemaRevision, null, [draft]);
  const published = await body(await apply(plan), 200);
  assert.equal(published.status, "published");
  const pointer = h.sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId);
  assert.deepEqual(calls, [{ siteId: site.siteId, manifestKey: pointer.manifest_key, manifestVersion: pointer.version }]);
  assert.deepEqual(await body(await apply(plan), 200), published);
  assert.equal(calls.length, 1, "a replay does not publish again");

  const next = await saveDraft(site, draft, "Hooked again", "hooked");
  const racedPlan = await releasePlan(site, schemaRevision, published.result.releaseId, [next]);
  h.faults.beforePublicationBatch = () => h.sqlite.prepare("UPDATE managed_site_publication_state SET version = ? WHERE site_id = ?")
    .run("p.raced-hook", site.siteId);
  await body(await apply(racedPlan), 409);
  assert.equal(calls.length, 1, "a publication that loses the race does not call the hook");
});

testWithD1("Studio CLI file sync pulls, pushes and publishes through the Studio worker", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "File sync", slug: "file-sync", locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const grant = h.sqlite.prepare("INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject) VALUES (?, ?, ?, ?, ?)");
  for (const capability of ["pages.read", "pages.edit", "pages.publish", "site.settings.read", "site.settings.write", "cms.read", "cms.edit", "cms.publish"]) {
    grant.run(SERVICE_CLIENT, site.projectId, site.siteId, capability, OWNER);
  }
  // 公開済みの CMS 項目を1つ用意し、ファイルから直して一括公開できることを確かめる。
  const cms = cmsAt(h, "file-sync", site);
  const { schemaRevision } = await cms.read("cms.schema.read");
  const post = await saveDraft(cms, await createDraft(cms, schemaRevision), "同期前の記事", "sync-post");
  await cms.read("cms.release.apply", await releasePlan(cms, schemaRevision, null, [post]));
  const publicFetch = (path, init = {}) => h.fetch(`${PUBLIC_ORIGIN}/s/file-sync${path}`, { ...init, headers: { "Cache-Control": "no-cache" } });
  const withHeading = async (text) => {
    const home = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/home`), 200);
    home.document.body = [{ type: "element", id: "heading", tag: "h1", children: [{ type: "text", text }] }];
    return body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${api}/home/draft`, { expectedVersion: home.version, document: home.document }), 200);
  };
  await withHeading("初期の見出し");

  class CliError extends Error {
    constructor(code, status = null, details = undefined) { super(code); this.code = code; this.status = status; this.details = details; }
  }
  const headers = { "Cf-Access-Jwt-Assertion": h.serviceToken, "X-Studio-CMS-Version": "2", "User-Agent": "niho-edit/0.1.0" };
  const client = createPageEditingApiClient({ origin: MANAGEMENT_ORIGIN, siteId: site.siteId, credentials: "omit", headers,
    fetch: (url, init) => h.fetch(url, init), preferLegacyDiscovery: true });
  const outputs = [];
  const deps = {
    origin: MANAGEMENT_ORIGIN, siteId: site.siteId, client, CliError,
    emit: (result, _status, code) => { outputs.push({ result, code }); },
    apiCall: async (run) => {
      try { return await run(); }
      catch (error) { if (error instanceof EditingApiClientError) throw new CliError(error.code, error.status, error.details); throw error; }
    },
    studioOperation: async (method, name, input) => {
      const response = await h.fetch(`${MANAGEMENT_ORIGIN}/api/edit/v2/sites/${site.siteId}/operations/${name}`, { method,
        headers: { ...headers, ...(input === undefined ? {} : { "Content-Type": "application/json" }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
      return { status: response.status, ok: response.ok, payload: await response.json() };
    },
    parsePublicSettings(payload) {
      const { domain, origins } = payload;
      return domain && origins ? { domain: { hostname: domain.hostname, noindex: domain.noindex, version: domain.version },
        origins: { frameOrigins: origins.frameOrigins, resourceOrigins: origins.resourceOrigins, version: origins.version } } : null;
    },
    validators: { IDENTIFIER: /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u, LOCALE: /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u,
      cmsCollection: (value) => /^[A-Za-z0-9_][A-Za-z0-9_-]{0,79}$/u.test(value), cmsItem: (value) => /^[A-Za-z0-9_][A-Za-z0-9._~-]{0,127}$/u.test(value) }
  };
  const last = () => outputs.at(-1);
  const directory = await mkdtemp(join(tmpdir(), "niho-edit-live-sync-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dir = join(directory, "site");
  const readFileJson = async (path) => JSON.parse(await readFile(join(dir, path), "utf8"));
  const writeFileJson = (path, value) => writeFile(join(dir, path), `${JSON.stringify(value, null, 2)}\n`);

  // 1. pull
  await runPull(dir, deps);
  assert.equal(last().code, 0, JSON.stringify(last().result));
  const files = (await readdir(dir, { recursive: true })).map((path) => path.split("\\").join("/"));
  for (const path of ["pages/ja/home.json", "site/seo.json", "site/redirects.json", "site/public.json", "site/styles.json", ".niho/state.json"]) {
    assert.ok(files.includes(path), `${path} is written`);
  }

  // 2. edit and push
  const home = await readFileJson("pages/ja/home.json");
  home.body[0].children[0].text = "変更後の見出し";
  await writeFileJson("pages/ja/home.json", home);
  const seo = await readFileJson("site/seo.json");
  seo.description = "ファイル同期で変えた説明";
  await writeFileJson("site/seo.json", seo);
  const redirects = await readFileJson("site/redirects.json");
  redirects.push({ locale: "ja", fromPath: "/legacy", toPath: "/" });
  await writeFileJson("site/redirects.json", redirects);
  const cmsPath = `cms/posts/${post.itemId}.json`;
  assert.ok(files.includes(cmsPath), "the published CMS item is pulled");
  const cmsValues = await readFileJson(cmsPath);
  assert.equal(cmsValues.title, "同期前の記事");
  await writeFileJson(cmsPath, { ...cmsValues, title: "ファイルで直した記事" });
  await runPush(dir, deps);
  assert.equal(last().code, 0, JSON.stringify(last().result));
  assert.deepEqual([...last().result.saved].sort(), [cmsPath, "pages/ja/home.json", "site/redirects.json", "site/seo.json"]);

  // 3. publish: the site publication publishes the page, SEO and redirect drafts; the CMS item is published by item.
  const pending = await client.readPublicationChanges();
  assert.equal(pending.changes.some(({ kind }) => kind === "cms"), false, "CMS items are not part of the site publication");
  const released = await client.publishSiteNow(pending.version);
  assert.equal(released.status, "released", JSON.stringify(released));
  const html = await (await publicFetch("/")).text();
  assert.match(html, /変更後の見出し/u);
  assert.match(html, /ファイル同期で変えた説明/u);
  assert.doesNotMatch(await (await publicFetch("/cms/posts/sync-post")).text(), /ファイルで直した記事/u);
  const savedPost = (await cms.read("cms.items.read", { collectionId: "posts", itemId: post.itemId })).item;
  assert.equal((await client.publishCmsItemNow({ siteId: site.siteId, collectionId: "posts", itemId: post.itemId }, savedPost.revision,
    crypto.randomUUID(), AbortSignal.timeout(30_000), true)).status, "published");
  assert.match(await (await publicFetch("/cms/posts/sync-post")).text(), /ファイルで直した記事/u);
  assert.deepEqual((await client.readPublicationChanges()).changes, []);
  const legacy = await publicFetch("/legacy", { redirect: "manual" });
  assert.equal(legacy.status, 301);
  assert.match(legacy.headers.get("Location"), /\/s\/file-sync\/?$/u);

  // 4. pulling again changes nothing
  await runPull(dir, deps);
  assert.equal(last().code, 0, JSON.stringify(last().result));
  assert.equal(last().result.counts.written, 0);
  assert.deepEqual(last().result.conflicts, []);

  // 5. a GUI save moves the version, so a local edit of the same page is a conflict and is left alone
  await withHeading("GUI で変えた見出し");
  const local = await readFileJson("pages/ja/home.json");
  local.body[0].children[0].text = "ローカルで変えた見出し";
  await writeFileJson("pages/ja/home.json", local);
  const before = await readFile(join(dir, "pages/ja/home.json"), "utf8");
  await runPush(dir, deps);
  assert.equal(last().code, 1, JSON.stringify(last().result));
  assert.deepEqual(last().result.conflicts.map(({ path }) => path), ["pages/ja/home.json"]);
  assert.deepEqual(last().result.saved, []);
  assert.equal(await readFile(join(dir, "pages/ja/home.json"), "utf8"), before);

  // 6. a shared frame lives in site/styles.json: push it, then publish --changed wraps the public pages
  const styles = await readFileJson("site/styles.json");
  assert.equal(styles.frame, undefined);
  await writeFileJson("site/styles.json", { ...styles, frame: { ja: { header: [frameElement("sync-menu-open", "button", frameText("メニュー"), { id: "sync-menu-open", type: "button" })], footer: [{ type: "element", id: "sync-footer", tag: "footer",
    children: [{ type: "text", text: "ファイルで足した共通フッター" }] }],
    overlays: [{ id: "sync-menu", label: "同期メニュー", triggerIds: ["sync-menu-open"], closeIds: ["sync-menu-close"],
      body: [frameElement("sync-menu-link", "a", frameText("会社"), { href: "/about" }),
        frameElement("sync-menu-close", "button", frameText("閉じる"), { id: "sync-menu-close", type: "button" })] }] } } });
  await runPush(dir, deps);
  assert.ok(last().result.saved.includes("site/styles.json"), JSON.stringify(last().result));
  const pendingFrame = await client.readPublicationChanges();
  assert.deepEqual(pendingFrame.changes.filter(({ kind }) => kind === "shared").map(({ id }) => id), ["site-styles"]);
  assert.equal((await client.publishSiteNow(pendingFrame.version)).status, "released");
  const menuHtml = await (await publicFetch("/")).text();
  assert.match(menuHtml, /nwframe-root[\s\S]*ファイルで足した共通フッター/u);
  assert.match(menuHtml, /data-nw-overlay="sync-menu"/u);
  assert.match(menuHtml, /data-nw-overlay-open="sync-menu"/u);
  assert.match(menuHtml, /data-nw-overlay-close="sync-menu"/u);
  assert.match(menuHtml, /presentation-[a-f0-9]{12}\.js/u);
  // フッターの文を直して push すると、同じ枠の置き換えになる
  const pulled = await readFileJson("site/styles.json");
  pulled.frame.ja.footer[0].children[0].text = "直した共通フッター";
  await writeFileJson("site/styles.json", pulled);
  await runPush(dir, deps);
  assert.ok(last().result.saved.includes("site/styles.json"));
  assert.equal((await client.publishSiteNow((await client.readPublicationChanges()).version)).status, "released");
  const updatedHtml = await (await publicFetch("/")).text();
  assert.match(updatedHtml, /直した共通フッター/u);
  assert.match(updatedHtml, /data-nw-overlay="sync-menu"/u, "editing the styles file keeps the overlay");
});

testWithD1("Studio list page and bound detail share a path through detail.basePath, and moving it moves the item URLs", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "base-path");
  const api = "/api/projects/" + site.projectId + "/sites/" + site.siteId + "/editor";
  const browser = (method, path, input, options) => h.send(MANAGEMENT_ORIGIN, method, api + path, input, options);
  const lookup = (path) => h.send(PUBLIC_ORIGIN, "GET", "/s/base-path" + path, undefined,
    { auth: false, headers: { "Cache-Control": "no-cache" } });
  const schema = await site.read("cms.schema.read");
  const items = [];
  for (let number = 1; number <= 3; number++) {
    const item = await createDraft(site, schema.schemaRevision);
    items.push((await site.read("cms.items.save", { ...versioned(item), values: values("Article " + number, "article-" + number) }, { headers: headers() })).item);
  }
  await site.read("cms.release.apply", await releasePlan(site, schema.schemaRevision, null, items));

  const element = (id, tag, children, attrs) => ({ type: "element", id, tag, children, ...(attrs ? { attrs } : {}) });
  const text = (value) => [{ type: "text", text: value }];
  const publish = () => publishSite(h.send, site.siteId);

  // 詳細ページは内部のパスに置く。basePath が不正なら保存できない。
  const { page: detailPage } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Detail", path: "/article-detail" });
  const detail = await body(await browser("GET", "/" + detailPage.pageId), 200);
  const detailDocument = { ...detail.document, body: [element("article-title", "h1", text("Title"))] };
  const detailBindings = (basePath) => ({ schemaVersion: 1, siteId: site.siteId, pageId: detailPage.pageId, locale: "ja", lists: [],
    detail: { collectionId: "posts", slugFieldId: "slug", ...(basePath === undefined ? {} : { basePath }),
      fields: [{ nodeId: "article-title", fieldId: "title", target: "text" }] } });
  for (const invalid of ["/", "/cms/x", "/articles/"]) {
    assert.equal((await browser("PUT", "/" + detailPage.pageId + "/draft", { expectedVersion: detail.version, document: detailDocument,
      cmsBindings: detailBindings(invalid) })).status, 422, invalid);
  }
  const detailSaved = await body(await browser("PUT", "/" + detailPage.pageId + "/draft", { expectedVersion: detail.version,
    document: detailDocument, cmsBindings: detailBindings("/articles") }), 200);
  assert.equal(detailSaved.status, "saved");
  assert.equal((await publish()).status, "released");
  const detailPublished = { snapshot: await body(await browser("GET", "/" + detailPage.pageId), 200) };

  // 同じパスの一覧ページ。
  const { page: listPage } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "List", path: "/articles" });
  const list = await body(await browser("GET", "/" + listPage.pageId), 200);
  const listDocument = { ...list.document, body: [element("article-preview", "article", [element("article-link", "a", text("Placeholder"), { href: "/articles" })])] };
  const listBindings = { schemaVersion: 1, siteId: site.siteId, pageId: listPage.pageId, locale: "ja", lists: [{ templateNodeId: "article-preview",
    collectionId: "posts", limit: 6, fields: [{ nodeId: "article-link", fieldId: "title", target: "text" },
      { nodeId: "article-link", fieldId: "slug", target: "detail-link", path: "/articles" }] }] };
  const listSaved = await body(await browser("PUT", "/" + listPage.pageId + "/draft", { expectedVersion: list.version, document: listDocument, cmsBindings: listBindings }), 200);
  assert.equal(listSaved.status, "saved");
  assert.equal((await publish()).status, "released");

  const listHtml = await lookup("/articles");
  assert.equal(listHtml.status, 200);
  assert.match(await listHtml.text(), /href="(?:\/s\/base-path)?\/articles\/article-1"/u);
  const detailHtml = await lookup("/articles/article-1");
  assert.equal(detailHtml.status, 200);
  assert.match(await detailHtml.text(), /Article 1/u);
  assert.equal((await lookup("/article-detail")).status, 404, "the internal detail page path is not public");

  // basePath を変えると項目の URL が移り、旧 URL は 404 になる。redirect の表は変わらない。
  const redirectsBefore = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/redirects`), 200);
  const moved = await body(await browser("PUT", "/" + detailPage.pageId + "/draft", { expectedVersion: detailPublished.snapshot.version,
    document: { ...detailDocument, revision: detailPublished.snapshot.document.revision }, cmsBindings: detailBindings("/articles2") }), 200);
  const collision = { action: "create", siteId: site.siteId, locale: "ja", title: "Static", path: "/articles2/article-2" };
  const { page: staticPage } = await pageChange(browser, collision);
  assert.equal(moved.status, "saved");
  assert.equal((await publish()).status, "failed", "a fixed page on a detail URL blocks publication");
  await pageChange(browser, { action: "update", target: { siteId: site.siteId, pageId: staticPage.pageId, locale: "ja" }, title: "Static", path: "/static-article" });
  assert.equal((await publish()).status, "released");
  assert.equal((await lookup("/articles2/article-1")).status, 200);
  assert.equal((await lookup("/articles/article-1")).status, 404);
  assert.equal((await lookup("/articles")).status, 200, "the list page keeps its URL");
  assert.deepEqual(await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/redirects`), 200), redirectsBefore);
});

testWithD1("live preview serves items at their detail template URL, including unpublished drafts", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "live-detail");
  const origin = "https://draft.example.test";
  h.env.LIVE_PREVIEW_ORIGIN = origin;
  h.env.LIVE_PREVIEW_SECRET = "live-preview-test-secret-0123456789abcdef";
  const api = "/api/projects/" + site.projectId + "/sites/" + site.siteId + "/editor";
  const browser = (method, path, input, options) => h.send(MANAGEMENT_ORIGIN, method, api + path, input, options);
  // 記事と別のコレクションの詳細テンプレートも置く（鎌倉は記事・サークル・会社などのテンプレートを持つ）。
  const initial = await site.read("cms.schema.read");
  const { routeTableRevision } = await site.read("cms.release.current");
  const definition = structuredClone(initial);
  definition.collections.push({ ...structuredClone(definition.collections[0]), id: "circles", label: "Circles", pathPrefix: "/cms/circles/" });
  const schemaPlan = (await site.read("cms.schema.plan", { expectedSchemaRevision: initial.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], nextSchema: definition, replacements: [] })).plan;
  const { result: { schemaRevision } } = await site.read("cms.schema.apply", { operationId: schemaPlan.operationId, confirmationToken: schemaPlan.confirmationToken });
  const save = async (collectionId, title, slug) => {
    const draft = (await site.read("cms.items.create", { collectionId, contractVersion: 2, expectedSchemaRevision: schemaRevision }, { headers: headers() })).item;
    return (await site.read("cms.items.save", { ...versioned(draft), values: { title, slug } }, { headers: headers() })).item;
  };
  const published = [await save("posts", "Published article", "published-one"), await save("circles", "A circle", "circle-one")];
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, published));
  const element = (id, tag, children) => ({ type: "element", id, tag, children });
  const template = async (page, collectionId, basePath) => {
    const current = await body(await browser("GET", "/" + page.pageId), 200);
    await body(await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: current.version,
      document: { ...current.document, body: [element("item-title", "h1", [{ type: "text", text: "Title" }])] },
      cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: page.pageId, locale: "ja", lists: [],
        detail: { collectionId, slugFieldId: "slug", basePath, fields: [{ nodeId: "item-title", fieldId: "title", target: "text" }] } } }), 200);
    return page.pageId;
  };
  // ページ ID の順で別コレクションが先になるよう、作成後に割り当てる。
  const pages = [];
  for (const path of ["/detail-a", "/detail-b"]) {
    const { page } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: path, path });
    pages.push(page);
  }
  pages.sort((left, right) => left.pageId < right.pageId ? -1 : 1);
  await template(pages[0], "circles", "/circles-0");
  await template(pages[1], "posts", "/posts");
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  const draft = await save("posts", "Draft article", "draft_one");
  // 編集画面のアドレスは、汎用の /cms/ ではなく詳細ページのもの（前置きと項目のアドレス）。
  const legacy = await body(await site.cli("GET", "cms.schema"), 200);
  assert.equal(legacy.collections.find(({ id }) => id === "posts").pathPrefix, "/posts/");
  // 設定の画面は、詳細テンプレートの基準パスを項目のページの URL として見せる。
  const { templatePaths } = await site.read("cms.release.current");
  assert.deepEqual(templatePaths.posts, ["/posts"]);
  assert.ok(templatePaths.circles.every((path) => /^\/circles-\d+$/u.test(path)));
  assert.equal((await body(await site.cli("GET", `cms.read/posts/${draft.itemId}`), 200)).item.path, "/posts/draft_one");

  const endpoint = `/api/edit/v1/sites/${site.siteId}`;
  const issued = await body(await h.send(MANAGEMENT_ORIGIN, "POST", endpoint + "/operations/site.live-preview.issue", { expectedVersion: 0 }), 200);
  const start = new URL(issued.url);
  const handoff = await h.send(origin, "GET", start.pathname + start.search, undefined, { auth: false });
  const cookie = handoff.headers.get("Set-Cookie").split(";", 1)[0];
  const live = (path) => h.send(origin, "GET", start.pathname + path, undefined, { auth: false, headers: { Cookie: cookie } });
  for (const [path, title] of [["posts/published-one", "Published article"], ["posts/draft_one", "Draft article"], ["circles-0/circle-one", "A circle"]]) {
    const response = await live(path);
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), new RegExp(title, "u"));
  }
  // 汎用の詳細のアドレスは、公開と同じく詳細ページへ転送する。
  const moved = await live("cms/posts/draft_one");
  assert.equal(moved.status, 302);
  assert.equal(moved.headers.get("Location"), start.pathname + "posts/draft_one");

  // 項目の公開は、これまでどおり汎用の詳細のパスを URL 表に予約する（詳細ページへは転送で届く）。
  const publishedDraft = await publishCmsItem(site, draft);
  assert.equal(publishedDraft.item.path, "/posts/draft_one");
  const { snapshot } = await site.read("cms.release.current");
  assert.equal(snapshot.items.find(({ itemId }) => itemId === draft.itemId).path, "/cms/posts/draft_one");
  // 公開中の URL は、汎用の詳細のパスではなく、転送先の詳細テンプレートのページを指す。
  const { source: publicUrl } = await site.read("cms.items.public-urls", { collectionId: "posts", itemId: draft.itemId });
  assert.equal(publicUrl, `${PUBLIC_ORIGIN}/s/live-detail/posts/draft_one`);
  assert.equal((await publishedSiteRequest(new Request(publicUrl), h.env)).status, 200);
});

testWithD1("the public URL of an item without a generic path comes from the detail template that shows it", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "template-urls");
  const api = "/api/projects/" + site.projectId + "/sites/" + site.siteId + "/editor";
  const browser = (method, path, input, options) => h.send(MANAGEMENT_ORIGIN, method, api + path, input, options);
  // 汎用のパスを持たないコレクションを、絞り込みで2つの詳細テンプレートに分ける。
  const schemaRevision = await applyCmsSchema(site, (definition) => {
    const members = structuredClone(definition.collections[0]);
    definition.collections.push({ ...members, id: "members", label: "Members", pathPrefix: null, fields: [...members.fields,
      { fieldId: "kind", key: "kind", label: "Kind", type: "select", multiple: true, placement: "side", options: [{ id: "creator", label: "Creator" }, { id: "company", label: "Company" }] }] });
  });
  const save = async (draft, title, slug, kind) => (await site.read("cms.items.save", { ...versioned(draft), values: { title, slug, kind: [kind] } }, { headers: headers() })).item;
  const create = async (title, slug, kind) => save((await site.read("cms.items.create", { collectionId: "members", contractVersion: 2, expectedSchemaRevision: schemaRevision },
    { headers: headers() })).item, title, slug, kind);
  const company = await create("A company", "company-one", "company"), creator = await create("A creator", "creator-one", "creator");
  const draft = await create("A draft", "draft-one", "creator");
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, [company, creator]));
  const urls = (item) => site.read("cms.items.public-urls", { collectionId: "members", itemId: item.itemId }).then(({ source }) => source);
  assert.equal(await urls(creator), null, "without a template the released item has no page");
  for (const [path, filter] of [["/companies", { fieldId: "kind", excludes: "creator" }], ["/creators", { fieldId: "kind", includes: "creator" }]]) {
    const { page } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: path, path });
    const current = await body(await browser("GET", "/" + page.pageId), 200);
    await body(await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: current.version,
      document: { ...current.document, body: [{ type: "element", id: "item-title", tag: "h1", children: [{ type: "text", text: "Title" }] }] },
      cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: page.pageId, locale: "ja", lists: [],
        detail: { collectionId: "members", slugFieldId: "slug", filter, fields: [{ nodeId: "item-title", fieldId: "title", target: "text" }] } } }), 200);
  }
  assert.equal(await urls(creator), null, "a template that is not published yet does not count");
  assert.equal((await publishSite(h.send, site.siteId)).status, "released");
  const root = `${PUBLIC_ORIGIN}/s/template-urls`;
  assert.equal(await urls(company), `${root}/companies/company-one`);
  assert.equal(await urls(creator), `${root}/creators/creator-one`);
  assert.equal(await urls(draft), null);
  for (const item of [company, creator]) assert.equal((await publishedSiteRequest(new Request(await urls(item)), h.env)).status, 200);
  // 絞り込みの欄とアドレスを変えても、公開するまでは今のページ。公開すると、もう一方のテンプレートのページになる。
  const moved = await save(creator, "A creator", "moved-one", "company");
  assert.equal(await urls(creator), `${root}/creators/creator-one`);
  await publishCmsItem(site, moved);
  assert.equal(await urls(creator), `${root}/companies/moved-one`);
  assert.equal((await publishedSiteRequest(new Request(await urls(creator)), h.env)).status, 200);
});

testWithD1("Studio detail pages list items that reference the current item and exclude it from a same-collection list", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "current-lists");
  const api = "/api/projects/" + site.projectId + "/sites/" + site.siteId + "/editor";
  const browser = (method, path, input, options) => h.send(MANAGEMENT_ORIGIN, method, api + path, input, options);
  const lookup = (path) => h.send(PUBLIC_ORIGIN, "GET", "/s/current-lists" + path, undefined, { auth: false, headers: { "Cache-Control": "no-cache" } });
  const initial = await site.read("cms.schema.read");
  const { routeTableRevision } = await site.read("cms.release.current");
  const definition = structuredClone(initial);
  const circles = structuredClone(definition.collections[0]);
  Object.assign(circles, { id: "circles", label: "Circles", pathPrefix: "/cms/circles/" });
  definition.collections[0].fields.push({ fieldId: "related", key: "related", type: "reference", label: "Circles", multiple: true, collectionId: "circles", placement: "side" });
  definition.collections.push(circles);
  const schemaPlan = (await site.read("cms.schema.plan", { expectedSchemaRevision: initial.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], nextSchema: definition, replacements: [] })).plan;
  const { result: { schemaRevision } } = await site.read("cms.schema.apply", { operationId: schemaPlan.operationId, confirmationToken: schemaPlan.confirmationToken });
  const schema = { schemaRevision };
  const field = (_collectionId, key) => key;
  const save = async (collectionId, title, slug, extra = {}) => {
    const draft = (await site.read("cms.items.create", { collectionId, contractVersion: 2, expectedSchemaRevision: schema.schemaRevision }, { headers: headers() })).item;
    return (await site.read("cms.items.save", { ...versioned(draft), values: { title, slug, ...extra } }, { headers: headers() })).item;
  };
  const circleA = await save("circles", "Circle A", "circle-a"), circleB = await save("circles", "Circle B", "circle-b");
  const post = (title, slug, ids) => save("posts", title, slug, { related: ids.map((id) => id) });
  const items = [circleA, circleB, await post("Post for A", "post-a", [circleA.itemId]), await post("Post for both", "post-ab", [circleA.itemId, circleB.itemId]),
    await post("Post for B", "post-b", [circleB.itemId])];
  await site.read("cms.release.apply", await releasePlan(site, schema.schemaRevision, null, items));

  const element = (id, tag, children, attrs) => ({ type: "element", id, tag, children, ...(attrs ? { attrs } : {}) });
  const text = (value) => [{ type: "text", text: value }];
  const { page } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Circle", path: "/circle-detail" });
  const current = await body(await browser("GET", "/" + page.pageId), 200);
  const document = { ...current.document, body: [element("circle-title", "h1", text("Title")),
    element("post-card", "article", [element("post-title", "p", text("Post"))]), element("circle-card", "article", [element("circle-name", "p", text("Name"))])] };
  const bindings = (patch = {}) => ({ schemaVersion: 1, siteId: site.siteId, pageId: page.pageId, locale: "ja", lists: [
    { templateNodeId: "post-card", collectionId: "posts", limit: 6, filter: { fieldId: field("posts", "related"), includes: { current: true } },
      fields: [{ nodeId: "post-title", fieldId: field("posts", "title"), target: "text" }] },
    { templateNodeId: "circle-card", collectionId: "circles", limit: 6, excludeCurrent: true,
      fields: [{ nodeId: "circle-name", fieldId: field("circles", "title"), target: "text" }] }],
    detail: { collectionId: "circles", slugFieldId: field("circles", "slug"), basePath: "/circles",
      fields: [{ nodeId: "circle-title", fieldId: field("circles", "title"), target: "text" }] }, ...patch });
  const withoutDetail = bindings(); delete withoutDetail.detail;
  assert.equal((await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: current.version, document, cmsBindings: withoutDetail })).status, 422, "no detail binding");
  const wrongList = bindings(); wrongList.lists[1].collectionId = "posts"; wrongList.lists[1].fields[0].fieldId = field("posts", "title");
  assert.equal((await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: current.version, document, cmsBindings: wrongList })).status, 422, "excludeCurrent across collections");
  const wrongField = bindings(); wrongField.lists[0].filter.fieldId = field("posts", "title");
  assert.equal((await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: current.version, document, cmsBindings: wrongField })).status, 422, "filter on a non-reference field");
  const saved = await body(await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: current.version, document, cmsBindings: bindings() }), 200);
  assert.equal(saved.status, "saved");
  await publishSite(h.send, site.siteId);

  const htmlA = await (await lookup("/circles/circle-a")).text();
  assert.match(htmlA, /Post for A/u);
  assert.match(htmlA, /Post for both/u);
  assert.doesNotMatch(htmlA, /Post for B/u);
  assert.match(htmlA, /Circle B/u);
  assert.doesNotMatch(htmlA, /<p[^>]*>Circle A<\/p>/u, "the current item is excluded from the same-collection list");
  const htmlB = await (await lookup("/circles/circle-b")).text();
  assert.match(htmlB, /Post for B/u);
  assert.match(htmlB, /Post for both/u);
  assert.doesNotMatch(htmlB, /Post for A/u);
});

testWithD1("Kamakura import accepts a list page at the path of a detail basePath", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "migration-base-path");
  const target = { projectId: site.projectId, siteId: site.siteId, verificationOrigin: h.env.PUBLIC_SITES_PREVIEW_ORIGIN };
  const schema = await site.read("cms.schema.read");
  const origin = "https://migration-base-path.example.test", siteId = "fixture-base-path";
  const posts = schema.collections.find(({ id }) => id === "posts");
  const cmsField = (key) => posts.fields.find((field) => field.key === key).fieldId;
  const document = (pageId, revision, title, body = []) => ({ document: { schemaVersion: 1, siteId, pageId, locale: "ja", revision, title, tokens: {}, body } });
  const bound = (pageId, kind, binding, block) => ({
    ...document(pageId, 2, pageId, [{ type: "component", id: "cms", block, props: {} }]),
    sourceBlocks: { [block]: { props: {} } },
    replacements: [{ nodeId: "cms", kind, body: [{ type: "element", id: "card", tag: "article", children: [
      { type: "element", id: "heading", tag: "h2", children: [{ type: "text", text: "題名" }] }] }], binding }]
  });
  const field = [{ nodeId: "heading", fieldId: cmsField("title"), target: "text" }];
  const list = bound("list-source", "cms-list", { templateNodeId: "card", collectionId: "posts", limit: 6, fields: field }, "KamakuraCmsList");
  const detail = bound("detail-source", "cms-detail", { collectionId: "posts", slugFieldId: cmsField("slug"), basePath: "/posts", fields: field }, "KamakuraCmsDetail");
  const source = { formatVersion: 1, origin, siteId, locale: "ja", assets: [], assetVariants: [],
    pages: [
      { sourceUrl: origin + "/", sourcePageId: "home-source", path: "/", locale: "ja", visibility: "public",
        published: document("home-source", 1, "Home"), draft: document("home-source", 1, "Home") },
      { sourceUrl: origin + "/posts", sourcePageId: "list-source", path: "/posts", locale: "ja", visibility: "public", published: list, draft: list },
      { sourceUrl: origin + "/post-template", sourcePageId: "detail-source", path: "/migration-detail-posts", locale: "ja", visibility: "public",
        published: detail, draft: detail }
    ],
    cms: { schema: { ...schema, siteId }, items: [] }, redirects: [], scheduled: [] };
  const bytes = Buffer.from(JSON.stringify(source));
  const prepared = await prepareKamakuraSiteImport(bytes, createHash("sha256").update(bytes).digest("hex"), target);
  await applyKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  const rows = h.sqlite.prepare("SELECT page.path, version.bindings_json FROM managed_pages AS page JOIN managed_page_versions AS version ON version.site_id = page.site_id AND version.page_id = page.page_id AND version.locale = page.locale AND version.revision = page.current_revision WHERE page.site_id = ? ORDER BY page.path").all(site.siteId);
  assert.deepEqual(rows.map(({ path }) => path), ["/", "/migration-detail-posts", "/posts"]);
  assert.equal(JSON.parse(rows[1].bindings_json).detail.basePath, "/posts");
});

testWithD1("Kamakura import maps reference filters and preserves repeated reference bindings", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "migration-includes");
  const target = { projectId: site.projectId, siteId: site.siteId, verificationOrigin: h.env.PUBLIC_SITES_PREVIEW_ORIGIN };
  const schema = structuredClone(await site.read("cms.schema.read"));
  schema.collections.find(({ id }) => id === "posts").fields.push({ fieldId: "topics", key: "topics", type: "reference", multiple: true,
    collectionId: "posts", label: "Topics", placement: "side" });
  const origin = "https://migration-includes.example.test", siteId = "fixture-includes";
  const document = (pageId, body = []) => ({ document: { schemaVersion: 1, siteId, pageId, locale: "ja", revision: 1, title: pageId, tokens: {}, body } });
  const list = (includes, heading = "題名") => ({ ...document("list-source", [{ type: "component", id: "cms", block: "KamakuraCmsList", props: {} }]),
    sourceBlocks: { KamakuraCmsList: { props: {} } },
    replacements: [{ nodeId: "cms", kind: "cms-list", body: [{ type: "element", id: "card", tag: "article", children: [
      { type: "element", id: "heading", tag: "h2", children: [{ type: "text", text: heading }] },
      { type: "element", id: "related-list", tag: "ul", children: [{ type: "element", id: "related-card", tag: "li",
        children: [{ type: "element", id: "related-title", tag: "span", children: [{ type: "text", text: "Related" }] }] }] }] }],
      binding: { templateNodeId: "card", collectionId: "posts", limit: 6, filter: { fieldId: "topics", includes },
        fields: [{ nodeId: "heading", fieldId: "title", target: "text" }], references: [{ templateNodeId: "related-card", fieldId: "topics",
          fields: [{ nodeId: "related-title", fieldId: "title", target: "text" }] }] } }] });
  const item = (itemId, title, topics = []) => ({ collectionId: "posts", itemId, published: { ...values(title, itemId), topics }, draft: { ...values(title, itemId), topics } });
  const source = (includes) => ({ formatVersion: 1, origin, siteId, locale: "ja", assets: [], assetVariants: [],
    pages: [
      { sourceUrl: origin + "/", sourcePageId: "home-source", path: "/", locale: "ja", visibility: "public", published: document("home-source"), draft: document("home-source") },
      { sourceUrl: origin + "/topic-a", sourcePageId: "list-source", path: "/topic-a", locale: "ja", visibility: "public", published: list(includes), draft: list(includes, "題名（下書き）") }
    ],
    cms: { schema: { ...schema, siteId }, items: [item("tag-a", "Tag A"), item("post-1", "Post 1", ["tag-a"]),
      { ...item("post-2", "Post 2"), draft: { ...values("Post 2", "post-2"), topics: ["tag-a"] } }] }, redirects: [], scheduled: [] });
  const prepare = (includes) => {
    const bytes = Buffer.from(JSON.stringify(source(includes)));
    return prepareKamakuraSiteImport(bytes, createHash("sha256").update(bytes).digest("hex"), target);
  };
  const prepared = await prepare("tag-a");
  const tagA = prepared.mapping.cmsItems.find(({ sourceItemId }) => sourceItemId === "tag-a").itemId;
  assert.notEqual(tagA, "tag-a");
  const listPage = prepared.pages.find(({ path }) => path === "/topic-a");
  for (const bindings of [listPage.draftCmsBindings, listPage.publishedCmsBindings]) assert.equal(bindings.lists[0].filter.includes, tagA);
  assert.deepEqual(listPage.draftCmsBindings.lists[0].references, [{ templateNodeId: "related-card", fieldId: "topics",
    fields: [{ nodeId: "related-title", fieldId: "title", target: "text" }] }], "the import keeps referenced field bindings on the target page");
  assert.deepEqual(prepared.cmsItems.find(({ itemId }) => itemId === "post-1").published.topics, [tagA], "the filter and the reference values use the same target ID");
  assert.equal(prepared.cmsItems.find(({ itemId }) => itemId === "post-1").draft, null, "a draft with the published values is not sent separately");
  assert.deepEqual(prepared.cmsItems.find(({ itemId }) => itemId === "post-2").draft.topics, [tagA]);
  await assert.rejects(() => prepare("missing-tag"), /missing CMS item mapping/u);
  // 表示中の項目の絞り込みは ID ではないので、対応表で書き換えない。詳細の無い文書は検証で断られる。
  await assert.rejects(() => prepare({ current: true }), /DocumentValidationError/u);
  const withDetail = (includes) => {
    const page = list(includes);
    page.document.body.push({ type: "component", id: "cms-detail", block: "KamakuraCmsDetail", props: {} });
    page.sourceBlocks.KamakuraCmsDetail = { props: {} };
    page.replacements.push({ nodeId: "cms-detail", kind: "cms-detail", body: [{ type: "element", id: "detail-heading", tag: "h1", children: [{ type: "text", text: "詳細" }] }],
      binding: { collectionId: "posts", slugFieldId: "slug", basePath: "/topic-a", fields: [{ nodeId: "detail-heading", fieldId: "title", target: "text" }] } });
    return page;
  };
  const currentSource = source("tag-a");
  currentSource.pages[1] = { ...currentSource.pages[1], published: withDetail({ current: true }), draft: withDetail({ current: true }) };
  const currentBytes = Buffer.from(JSON.stringify(currentSource));
  const currentPrepared = await prepareKamakuraSiteImport(currentBytes, createHash("sha256").update(currentBytes).digest("hex"), target);
  assert.deepEqual(currentPrepared.pages.find(({ path }) => path === "/topic-a").publishedCmsBindings.lists[0].filter, { fieldId: "topics", includes: { current: true } });
});

testWithD1("Kamakura import keeps a draft identical to the published version as the published version, so only real drafts are pending", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "migration-same-drafts");
  const target = { projectId: site.projectId, siteId: site.siteId, verificationOrigin: h.env.PUBLIC_SITES_PREVIEW_ORIGIN };
  const schema = await site.read("cms.schema.read");
  const origin = "https://migration-same.example.test", siteId = "fixture-same";
  const document = (pageId, text) => ({ document: { schemaVersion: 1, siteId, pageId, locale: "ja", revision: 1, title: pageId, tokens: {},
    body: [{ type: "element", id: "heading", tag: "h1", children: [{ type: "text", text }] }] } });
  const page = (path, sourcePageId, published, draft) => ({ sourceUrl: origin + path, sourcePageId, path, locale: "ja", visibility: "public",
    published: document(sourcePageId, published), draft: document(sourcePageId, draft) });
  const values = (title, slug) => ({ title, slug, body: "本文" });
  const source = { formatVersion: 1, origin, siteId, locale: "ja", assets: [], assetVariants: [],
    pages: [page("/", "home-source", "Home", "Home"), page("/same", "same-source", "同じ", "同じ"), page("/changed", "changed-source", "公開版", "下書き")],
    cms: { schema: { ...schema, siteId }, items: [{ collectionId: "posts", itemId: "same", published: values("同じ", "same"), draft: values("同じ", "same") },
      { collectionId: "posts", itemId: "changed", published: values("公開版", "changed"), draft: values("下書き", "changed") }] },
    redirects: [], scheduled: [] };
  const bytes = Buffer.from(JSON.stringify(source));
  const prepared = await prepareKamakuraSiteImport(bytes, createHash("sha256").update(bytes).digest("hex"), target);
  assert.deepEqual(prepared.pages.map(({ path, draft }) => [path, draft === null]), [["/", true], ["/same", true], ["/changed", false]]);
  assert.deepEqual(prepared.cmsItems.map(({ itemId, draft }) => [itemId, draft === null]), [["same", true], ["changed", false]]);
  const applied = await applyKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  for (const { path, draftRevision, publishedRevision } of applied.mapping.pages) {
    assert.equal(draftRevision === publishedRevision, path !== "/changed", path);
  }
  const retried = await applyKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  assert.deepEqual(retried.mapping, applied.mapping, "retrying the same import returns the same receipts");
  await finalizeKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const pending = async () => body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
  const real = (changes) => changes.changes.filter(({ kind }) => kind === "page" || kind === "cms")
    .map((change) => change.kind === "page" ? [change.kind, change.path, change.reason] : [change.kind, change.title, change.reason]).sort();
  const beforePublish = await pending();
  assert.deepEqual(real(beforePublish), [["page", "/changed", "draft"]], "right after the import only the real page draft is pending for the site");
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: beforePublish.version }), 200)).status, "released");
  assert.deepEqual(real(await pending()), [], "the site publication publishes the real page draft");
  const { items: listed } = await site.read("cms.items.list", { collectionId: "posts", deleted: false });
  assert.deepEqual(listed.map(({ title, status }) => [title, status]).sort(), [["下書き", "changed"], ["同じ", "published"]],
    "only the real CMS draft is pending in the CMS list");
  const current = (await site.read("cms.release.current")).snapshot;
  const sameItem = applied.mapping.cmsItems.find(({ sourceItemId }) => sourceItemId === "same");
  assert.equal(sameItem.draftRevision, sameItem.publishedRevision);
  assert.equal(current.items.find(({ itemId }) => itemId === sameItem.itemId).revision, sameItem.draftRevision, "the CMS draft is the published revision");
});

const frameElement = (id, tag, children, attrs) => ({ type: "element", id, tag, children, ...(attrs ? { attrs } : {}) });
const frameText = (text) => [{ type: "text", text }];
const jaFrame = () => ({
  header: [frameElement("site-header", "header", [
    frameElement("site-logo", "img", [], { src: "https://img.example.test/logo.png", alt: "ロゴ" }),
    frameElement("site-menu", "a", frameText("ページ一覧"), { href: "/menu" }),
    frameElement("site-menu-trigger", "button", frameText("メニューを開く"), { id: "site-menu-trigger", type: "button" })
  ])],
  footer: [frameElement("site-footer", "footer", frameText("共通フッター"))],
  overlays: [{
    id: "site-menu", label: "サイトメニュー", triggerIds: ["site-menu-trigger"], closeIds: ["site-menu-close"],
    body: [frameElement("site-menu-panel", "nav", [
      frameElement("site-menu-about", "a", frameText("会社について"), { href: "/about" }),
      frameElement("site-menu-close", "button", frameText("閉じる"), { id: "site-menu-close", type: "button" }),
      frameElement("content", "span", frameText("本文 content")), frameElement("backdrop", "span", frameText("本文 backdrop"))
    ])]
  }]
});
const nodeIds = (html) => [...new JSDOM(html).window.document.querySelectorAll("[data-nw-node]")].map((node) => node.getAttribute("data-nw-node"));

test("published font text follows inherited, text-style and per-width fonts of the site's font families", () => {
  const face = (family) => ({ family, sources: [{ url: `https://img.example.test/fonts/${family.replaceAll(" ", "-")}.woff2`, format: "woff2" }], display: "swap" });
  const siteStyles = { tokens: { body: { type: "fontFamily", value: "Nunito, KS Maru L" } }, textStyles: { heading: { base: { fontFamily: "KS Maru B" } } },
    fonts: [face("KS Maru L"), face("KS Maru B"), face("Nunito")] };
  const element = (id, children, style, tag = "div") => ({ type: "element", id, tag, ...(style ? { style } : {}), children });
  const text = (value) => ({ type: "text", text: value });
  const document = { schemaVersion: 1, siteId: "s", pageId: "p", locale: "ja", revision: 1, title: "t", tokens: {}, body: [
    element("root", [
      element("lead", [text("海と山\n𠮷")]),
      element("title", [text("見出し"), element("inner", [text("中")])], { textStyle: "heading" }, "h1"),
      element("system", [text("端末")], { base: { fontFamily: "serif" } }),
      element("wide", [text("幅")], { base: { fontFamily: "serif" }, responsive: [{ minWidth: 768, declarations: { fontFamily: "KS Maru B" } }] }),
      { type: "component", id: "card", block: "card", props: { label: "部品", count: 2 } },
      { type: "element", id: "search", tag: "input", attrs: { type: "search", placeholder: "検索", name: "q" }, children: [] }
    ], { base: { fontFamily: { token: "body" } } })
  ] };
  const result = managedFontText(document, siteStyles);
  assert.equal(result.v, 1);
  assert.deepEqual(Object.keys(result.families), ["ks maru b", "ks maru l", "nunito"]);
  const set = (value) => [...new Set(value)].sort((a, b) => a.codePointAt(0) - b.codePointAt(0)).join("");
  // 改行などの制御文字は数えず、2つの符号単位の字は1字にする。
  assert.equal(result.families["ks maru l"], set("海と山𠮷部品検索"));
  assert.equal(result.families["nunito"], result.families["ks maru l"]);
  assert.equal(result.families["ks maru b"], set("見出し中幅"));
  assert.equal(managedFontText(document, { ...siteStyles, fonts: [] }), null);
});

testWithD1("a shared frame wraps fixed, bound detail and English-less pages once the site styles are published", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "frame-site");
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const browser = (method, path, input, options) => h.send(MANAGEMENT_ORIGIN, method, api + path, input, options);
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  const lookup = (path) => h.send(PUBLIC_ORIGIN, "GET", "/s/frame-site" + path, undefined, { auth: false, headers: { "Cache-Control": "no-cache" } });
  const changes = () => admin("GET", "site.publication-changes").then((response) => body(response, 200));
  const publishChanged = async () => body(await admin("POST", "site.publish", { expectedVersion: (await changes()).version }), 200);
  await setFixturePublicPolicy(h, site, { frameOrigins: [], resourceOrigins: ["https://img.example.test"] });
  const schema = await site.read("cms.schema.read");
  const items = [];
  for (let number = 1; number <= 2; number++) {
    items.push((await site.read("cms.items.save", { ...versioned(await createDraft(site, schema.schemaRevision)), values: values("Article " + number, "article-" + number) }, { headers: headers() })).item);
  }
  await site.read("cms.release.apply", await releasePlan(site, schema.schemaRevision, null, items));
  const { page: detailPage } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Detail", path: "/article-detail" });
  const detail = await body(await browser("GET", "/" + detailPage.pageId), 200);
  await body(await browser("PUT", "/" + detailPage.pageId + "/draft", { expectedVersion: detail.version,
    document: { ...detail.document, body: [frameElement("article-title", "h1", frameText("Title"))] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: detailPage.pageId, locale: "ja", lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", basePath: "/articles", fields: [{ nodeId: "article-title", fieldId: "title", target: "text" }] } } }), 200);
  const { page: english } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "en", title: "English", path: "/en" });
  const englishDraft = await body(await browser("GET", `/${english.pageId}?locale=en`), 200);
  await body(await browser("PUT", `/${english.pageId}/draft?locale=en`, { expectedVersion: englishDraft.version,
    document: { ...englishDraft.document, body: [frameElement("english-heading", "h1", frameText("English page"))] } }), 200);
  const { page: storeDisplay } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Store display", path: "/store-display" });
  const storeDisplayDraft = await body(await browser("GET", "/" + storeDisplay.pageId), 200);
  await body(await browser("PUT", "/" + storeDisplay.pageId + "/draft", { expectedVersion: storeDisplayDraft.version,
    document: { ...storeDisplayDraft.document, meta: { ...storeDisplayDraft.document.meta, withoutSiteFrame: true }, body: [frameElement("store-display-heading", "h1", frameText("Store display"))] } }), 200);
  const home = await body(await browser("GET", "/home"), 200);
  await body(await browser("PUT", "/home/draft", { expectedVersion: home.version,
    document: { ...home.document, body: [frameElement("site-header", "h1", frameText("ページの見出し")),
      frameElement("page-menu-trigger", "span", frameText("本文のメニュー表示"), { id: "site-menu-trigger" }),
      frameElement("page-menu-close", "span", frameText("本文のメニュー終了"), { id: "site-menu-close" }),
      frameElement("page-menu-dialog", "span", frameText("本文のdialog"), { id: "site-menu" })] } }), 200);
  assert.equal((await publishChanged()).status, "released");
  const paths = ["/", "/articles/article-1", "/en", "/store-display"];
  const before = {};
  for (const path of paths) {
    const response = await lookup(path);
    assert.equal(response.status, 200, path);
    before[path] = await response.text();
    if (path !== "/store-display") assert.doesNotMatch(before[path], /nwframe/u, "a site without a frame renders as before");
    else assert.match(before[path], /Store display/u);
  }

  // ja の枠だけを保存する。公開するまでは公開 HTML が変わらず、未公開の変更に共通設定として出る。
  const stylesPath = operations + "site.styles";
  const initial = await body(await h.send(MANAGEMENT_ORIGIN, "GET", stylesPath + ".read"), 200);
  const frame = jaFrame();
  frame.tokens = { "icon-family": { type: "fontFamily", value: "Font Awesome 6 Brands" } };
  frame.textStyles = { "social-icon": { base: { fontFamily: { token: "icon-family" } } } };
  const navLink = frame.header[0].children[1];
  navLink.children.push({ ...frameElement("site-arrow", "i", frameText("keyboard_arrow_right"), { "aria-hidden": "true" }),
    style: { base: { fontFamily: "Material Icons" } } });
  frame.footer[0].children.push({ ...frameElement("site-social", "a", frameText("\uf16d"), { href: "/social", "aria-label": "Instagram" }),
    style: { textStyle: "social-icon", base: { textDecorationLine: "underline" } } });
  const font = (family, file, weight = 400) => ({ family, sources: [{ url: `https://img.example.test/fonts/v1/${file}`, format: "woff2" }], weight, display: "block" });
  // block の定義は head に、swap の定義はページの末尾で読む外部 CSS に出す。Material Icons は block と swap が混ざり、
  // ページが外部 CSS を要るのはこの family だけ（FA Brands は block、FA Free は使わない）。
  const fonts = [font("Material Icons", "aa11-material-icons.woff2"), font("Font Awesome 6 Brands", "bb22-fa-brands.woff2"),
    { ...font("Font Awesome 6 Free", "cc33-fa-solid.woff2", 900), display: "swap" },
    { ...font("Material Icons", "dd44-material-icons-500.woff2", 500), display: "swap" },
    { family: "Material Icons", sources: [{ url: "https://fonts.example.test/material.woff2", format: "woff2" }], weight: 700 }];
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "PUT", stylesPath + ".edit", { expectedVersion: initial.draft.version,
    edits: [{ type: "fonts", value: [{ family: "Bad", sources: [{ url: "https://img.example.test/a.css", format: "css" }] }] }] })).status, 422);
  const saved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", stylesPath + ".edit",
    { expectedVersion: initial.draft.version, edits: [{ type: "frame", locale: "ja", value: frame }, { type: "fonts", value: fonts }] }), 200);
  assert.equal(saved.status, "saved", JSON.stringify(saved));
  assert.deepEqual(saved.styles.fonts, fonts);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "PUT", stylesPath + ".edit",
    { expectedVersion: saved.version, edits: [{ type: "frame", locale: "ja", value: { header: [frameElement("bad", "script", [])], footer: [] } }] })).status >= 400, true);
  const missingTrigger = jaFrame(); missingTrigger.overlays[0].triggerIds = ["missing-trigger"];
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "PUT", stylesPath + ".edit",
    { expectedVersion: saved.version, edits: [{ type: "frame", locale: "ja", value: missingTrigger }] })).status, 422);
  const pending = await changes();
  assert.deepEqual(pending.changes.filter(({ kind }) => kind === "shared").map(({ id, label }) => ({ id, label })),
    [{ id: "site-styles", label: "サイト共通スタイルと共通の枠" }]);
  assert.equal(await (await lookup("/")).text(), before["/"]);
  assert.equal((await publishChanged()).status, "released");
  assert.deepEqual((await changes()).changes, []);

  for (const path of ["/", "/articles/article-1"]) {
    const response = await lookup(path), html = await response.text();
    assert.equal(response.status, 200, path);
    const document = new JSDOM(html).window.document;
    const root = document.querySelector('[data-nw-node="nwframe-root"]');
    assert.ok(root, path);
    const scope = root.parentElement.getAttribute("data-nw-scope");
    const css = [...document.querySelectorAll("style")].map((tag) => tag.textContent).join("\n");
    assert.ok(css.includes(`[data-nw-scope="${scope}"] :where(a){color:inherit;text-decoration:none}`));
    const social = document.querySelector('[data-nw-node="nwframe-f-site-social"]').className;
    assert.ok(css.includes(` .${social}.${social}{text-decoration-line:underline;}`), "the frame link keeps its own underline in the class selector");
    // block の書体（アイコン）だけを head に書き、ほかはサイト共通の版付き CSS を本文の後で読む（最初の描画を止めない）。
    const head = html.slice(0, html.indexOf("</head>"));
    assert.match(head, /@font-face\{font-family:"Material Icons";font-weight:400;font-display:block;src:url\("https:\/\/img\.example\.test\/fonts\/v1\/aa11-material-icons\.woff2"\) format\("woff2"\);\}/u);
    assert.match(head, /@font-face\{font-family:"Font Awesome 6 Brands";font-weight:400;font-display:block;/u);
    assert.equal((html.match(/@font-face/gu) ?? []).length, 2, "only the block faces are written into the page");
    assert.doesNotMatch(head, /rel="stylesheet"/u);
    const fontLink = document.body.lastElementChild;
    assert.equal(fontLink?.getAttribute("rel"), "stylesheet", "the font stylesheet is the last element of the body");
    const stylesheet = fontLink.getAttribute("href");
    // 版の無い CSS を指す。書体の定義やサブセットが変わっても HTML を作り直さずに済む。
    assert.equal(stylesheet, "/s/frame-site/_niho/fonts.css", path);
    const csp = response.headers.get("content-security-policy").split("; ");
    assert.equal(csp.find((rule) => rule.startsWith("font-src ")), "font-src https://img.example.test/fonts/v1/");
    assert.equal(csp.find((rule) => rule.startsWith("style-src ")), "style-src 'self' 'unsafe-inline'");
    // 版の無い CSS は、manifest が指す公開中の CSS を短い cache と ETag で返す。
    const fontResponse = await lookup("/_niho/fonts.css");
    assert.equal(fontResponse.status, 200);
    assert.equal(fontResponse.headers.get("content-type"), "text/css; charset=utf-8");
    assert.equal(fontResponse.headers.get("cache-control"), "public, max-age=600, stale-while-revalidate=86400");
    const etag = fontResponse.headers.get("etag");
    const fontCss = await fontResponse.text();
    const revalidated = await h.send(PUBLIC_ORIGIN, "GET", "/s/frame-site/_niho/fonts.css", undefined, { auth: false, headers: { "If-None-Match": etag } });
    assert.equal(revalidated.status, 304);
    assert.match(fontCss, /@font-face\{font-family:"Material Icons";font-weight:500;font-display:swap;src:url\("https:\/\/img\.example\.test\/fonts\/v1\/dd44-material-icons-500\.woff2"\) format\("woff2"\);\}/u);
    assert.match(fontCss, /@font-face\{font-family:"Font Awesome 6 Free";font-weight:900/u);
    assert.doesNotMatch(fontCss, /font-display:block|Font Awesome 6 Brands/u, "block faces are not repeated in the external stylesheet");
    assert.doesNotMatch(fontCss, /fonts\.example\.test/u);
    assert.equal((await lookup(`/_niho/fonts-${"0".repeat(64)}.css`)).status, 404);
    const manifestKey = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
    const manifest = JSON.parse(String(h.objects.get(manifestKey)));
    // manifest が公開中の書体 CSS を指す。前に公開した HTML が指す版付きの CSS も、同じ中身を長く cache させて返す。
    assert.equal(etag, `"${manifest.fontStylesheet}"`);
    const versioned = await lookup(`/_niho/fonts-${manifest.fontStylesheet}.css`);
    assert.equal(versioned.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(await versioned.text(), fontCss);
    if (path === "/") {
      // 公開の後ろで作ったサブセットの面を、書体 CSS の後ろに足す（後の面が優先され、無い字だけを分割版から読む）。
      const subsetDigest = "c".repeat(64), subsetCss = `@font-face{font-family:"KS Maru L";font-weight:100 900;font-display:swap;unicode-range:U+3042;src:url("fonts/${subsetDigest}.woff2") format("woff2");}`;
      const putSubset = (css) => h.sqlite.prepare(`INSERT INTO managed_font_subsets (site_id, family, source_sha256, digest, chars, css) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(site_id, family) DO UPDATE SET css = excluded.css`).run(site.siteId, "KS Maru L", "e".repeat(64), subsetDigest, "あ", css);
      putSubset(subsetCss);
      h.objects.set(`managed-sites/${site.siteId}/artifacts/${subsetDigest}.woff2`, new Uint8Array([0x77, 0x4f, 0x46, 0x32]));
      const withSubset = await lookup("/_niho/fonts.css");
      assert.notEqual(withSubset.headers.get("etag"), etag, "a new subset changes the ETag");
      assert.equal(await withSubset.text(), `${fontCss}\n${subsetCss}`);
      const woff2 = await lookup(`/_niho/fonts/${subsetDigest}.woff2`);
      assert.equal(woff2.status, 200);
      assert.equal(woff2.headers.get("content-type"), "font/woff2");
      assert.equal(woff2.headers.get("cache-control"), "public, max-age=31536000, immutable");
      assert.deepEqual([...new Uint8Array(await woff2.arrayBuffer())], [0x77, 0x4f, 0x46, 0x32]);
      assert.equal((await lookup(`/_niho/fonts/${"d".repeat(64)}.woff2`)).status, 404);
      // WOFF2 が同じでも、面の descriptor が変われば ETag を変える。
      const before = withSubset.headers.get("etag");
      putSubset(subsetCss.replace("font-display:swap", "font-display:block"));
      assert.notEqual((await lookup("/_niho/fonts.css")).headers.get("etag"), before);
      // 形の違う行は使わず、分割版だけを返す。
      putSubset("</style>");
      assert.equal(await (await lookup("/_niho/fonts.css")).text(), fontCss);
      h.sqlite.prepare("DELETE FROM managed_font_subsets WHERE site_id = ?").run(site.siteId);
    }
    // 和文のサブセットの材料として、family ごとに描く字を HTML の公開物の横に残す（枠の字を含む。配信はしない）。
    const route = manifest.routes.find((entry) => entry.path === path);
    const fontText = JSON.parse(String(h.objects.get(route.artifactKey.replace(/\.html$/u, ".font-text-v1.json"))));
    assert.equal(fontText.v, 1);
    assert.deepEqual(Object.keys(fontText.families).sort(), ["font awesome 6 brands", "material icons"], path);
    assert.equal(fontText.families["material icons"], [...new Set("keyboard_arrow_right")].sort().join(""));
    assert.equal(fontText.families["font awesome 6 brands"], "\uf16d");
    assert.equal((await lookup(route.artifactKey.replace(/^.*\/artifacts\//u, "/").replace(/\.html$/u, ".font-text-v1.json"))).status, 404);
    assert.deepEqual([...root.children].map((child) => child.getAttribute("data-nw-node")), ["nwframe-h-site-header", "nwframe-main", "nwframe-f-site-footer", "nwframe-o-0"]);
    assert.equal(root.hasAttribute("data-nw-frame"), true);
    assert.equal(root.querySelector("main")?.getAttribute("data-nw-node"), "nwframe-main");
    assert.match(document.querySelector('[data-nw-node="nwframe-f-site-footer"]').textContent, /共通フッター/u);
    assert.match(root.querySelector("main").textContent, path === "/" ? /ページの見出し/u : /Article 1/u);
    assert.equal(document.querySelector('[data-nw-node="nwframe-h-site-menu"]').getAttribute("href"), "/s/frame-site/menu");
    const dialog = document.querySelector("[data-nw-overlay]"), trigger = document.querySelector('[data-nw-overlay-open]');
    const close = document.querySelector('[data-nw-node="nwframe-o-0-site-menu-close"]');
    const pageTrigger = document.querySelector('[data-nw-node="page-menu-trigger"]'), pageClose = document.querySelector('[data-nw-node="page-menu-close"]');
    const pageDialog = document.querySelector('[data-nw-node="page-menu-dialog"]');
    assert.equal(dialog.hidden, true);
    assert.equal(dialog.getAttribute("role"), "dialog");
    if (path === "/") {
      assert.notEqual(dialog.id, pageDialog.id, "a dialog ID cannot collide with a page ID");
      assert.equal(pageDialog.id, "site-menu", "a page element keeps its original ID");
      assert.notEqual(trigger.id, pageTrigger.id, "a frame binding ID is remapped away from the page ID");
      assert.equal(pageTrigger.hasAttribute("data-nw-overlay-open"), false, "a page control with a duplicate ID is not bound");
      assert.equal(pageClose.hasAttribute("data-nw-overlay-close"), false, "a page close control with a duplicate ID is not bound");
    } else {
      assert.equal(dialog.id, "site-menu");
      assert.equal(trigger.id, "site-menu-trigger");
    }
    assert.equal(trigger.getAttribute("aria-controls"), dialog.id);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(trigger.getAttribute("data-nw-overlay-open"), dialog.id);
    assert.equal(close.getAttribute("data-nw-overlay-close"), dialog.id);
    const contentWrapper = dialog.querySelector("[data-nw-overlay-content]");
    const authoredContent = dialog.querySelector('[data-nw-node="nwframe-o-0-content"]');
    const backdropWrapper = dialog.querySelector("[data-nw-overlay-backdrop]");
    const authoredBackdrop = dialog.querySelector('[data-nw-node="nwframe-o-0-backdrop"]');
    assert.notEqual(contentWrapper.getAttribute("data-nw-node"), authoredContent.getAttribute("data-nw-node"));
    assert.notEqual(backdropWrapper.getAttribute("data-nw-node"), authoredBackdrop.getAttribute("data-nw-node"));
    assert.equal(authoredContent.hasAttribute("data-nw-overlay-content"), false);
    assert.equal(authoredBackdrop.hasAttribute("data-nw-overlay-backdrop"), false);
    assert.match(dialog.textContent, /会社について/u);
    assert.match(document.head.innerHTML, /presentation-[a-f0-9]{12}\.js/u, "the trusted presentation runtime is loaded");
    assert.ok([...document.querySelectorAll("style")].some((style) => style.textContent.includes("[data-nw-frame] [data-nw-overlay]")), "overlay styles are scoped to the frame");
    if (path === "/") {
      const runtime = await import("../dist/presentation-runtime.js"), dom = new JSDOM(html, { pretendToBeVisual: true });
      const cleanup = runtime.initializeSitePresentation(dom.window.document), activeDialog = dom.window.document.querySelector("[data-nw-overlay]");
      const activeTrigger = dom.window.document.querySelector("[data-nw-overlay-open]");
      const activeClose = dom.window.document.querySelector('[data-nw-node="nwframe-o-0-site-menu-close"]');
      const focusable = [...activeDialog.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]')]
        .filter((node) => node.tabIndex >= 0);
      activeTrigger.click();
      assert.equal(activeDialog.hidden, false);
      assert.equal(activeTrigger.getAttribute("aria-expanded"), "true");
      assert.equal(dom.window.document.activeElement, focusable[0]);
      focusable.at(-1).focus();
      const tab = new dom.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
      dom.window.document.dispatchEvent(tab);
      assert.equal(dom.window.document.activeElement, focusable[0], "Tab from the final control wraps to the first");
      const escape = new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      dom.window.document.dispatchEvent(escape);
      assert.equal(activeDialog.hidden, true);
      assert.equal(activeTrigger.getAttribute("aria-expanded"), "false");
      assert.equal(dom.window.document.activeElement, activeTrigger, "closing restores focus to the trigger");
      activeTrigger.click(); activeClose.click();
      assert.equal(activeDialog.hidden, true, "the configured close button closes the dialog");
      cleanup(); dom.window.close();
    }
    const ids = nodeIds(html);
    assert.equal(new Set(ids).size, ids.length, `${path} has no duplicate node IDs`);
    if (path === "/") assert.ok(ids.includes("site-header"), "the page's own node keeps its ID next to the frame's prefixed one");
    assert.match(response.headers.get("Content-Security-Policy"), /img\.example\.test/u);
  }
  assert.doesNotMatch(await (await lookup("/store-display")).text(), /nwframe/u, "page-level opt-out stays unwrapped after the shared frame is published");
  assert.equal(await (await lookup("/en")).text(), before["/en"], "a locale without a frame is not wrapped");

  // 英語の枠を足すと英語のページも包まれる。GUI のスタイル編集は枠を消さない。
  const afterJa = await body(await h.send(MANAGEMENT_ORIGIN, "GET", stylesPath + ".read"), 200);
  assert.deepEqual(afterJa.published.styles.frame.ja.header.length, 1);
  const tokenSaved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", stylesPath + ".edit", { expectedVersion: afterJa.draft.version,
    edits: [{ type: "set", styleKind: "token", name: "brand", value: { type: "color", value: "#0055aa" } }] }), 200);
  assert.deepEqual((await body(await h.send(MANAGEMENT_ORIGIN, "GET", stylesPath + ".read"), 200)).draft.styles.frame, afterJa.draft.styles.frame);
  // 大きさ: 日英それぞれ 150 KB 超の枠（合計で従来の 256 KB を超える）を保存できる。
  const big = (label) => ({ header: Array.from({ length: 1200 }, (_, index) => frameElement(`${label}-${index}`, "p", frameText("あ".repeat(40)))), footer: [] });
  const sized = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", stylesPath + ".edit", { expectedVersion: tokenSaved.version,
    edits: [{ type: "frame", locale: "ja", value: big("ja") }, { type: "frame", locale: "en", value: big("en") }] }), 200);
  assert.equal(sized.status, "saved", JSON.stringify(sized).slice(0, 300));
  assert.ok(Buffer.byteLength(JSON.stringify(sized.styles)) > 256 * 1024);
  const english2 = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", stylesPath + ".edit", { expectedVersion: sized.version,
    edits: [{ type: "frame", locale: "ja", value: jaFrame() }, { type: "frame", locale: "en", value: { header: [frameElement("en-header", "header", frameText("English header"))], footer: [] } }] }), 200);
  assert.equal(english2.status, "saved");
  assert.equal((await publishChanged()).status, "released");
  assert.match(await (await lookup("/en")).text(), /nwframe-root[\s\S]*English header[\s\S]*English page/u);

  // 公開の後ろで、サイトで使う字だけのサブセットを作り直す。WASM の代わりに、求めた字のうち 0x3000 未満を返す subset 関数を登録する。
  const source = new TextEncoder().encode("source font bytes"), sourceUrl = "https://img.example.test/fonts/source/material.ttf";
  const subsetFace = { family: "Material Icons", sources: [], weight: 400, display: "block", subsetFrom: { url: sourceUrl, sha256: createHash("sha256").update(source).digest("hex") } };
  const saveFonts = async (value, ...edits) => {
    const read = await body(await h.send(MANAGEMENT_ORIGIN, "GET", stylesPath + ".read"), 200);
    assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "PUT", stylesPath + ".edit", { expectedVersion: read.draft.version, edits: [{ type: "fonts", value }, ...edits] }), 200)).status, "saved");
  };
  const editFonts = async (value, ...edits) => {
    await saveFonts(value, ...edits);
    assert.equal((await publishChanged()).status, "released");
  };
  // 枠に、サブセットを作る family で描く字（海）を置く。
  const kanjiFrame = jaFrame();
  kanjiFrame.header[0].children.push({ ...frameElement("site-kanji", "span", frameText("海")), style: { base: { fontFamily: "Material Icons" } } });
  await saveFonts([...fonts, subsetFace], { type: "frame", locale: "ja", value: kanjiFrame });
  const store = new CmsStore(h.env.DB, h.env.CMS_OBJECTS), requested = [], fetched = [];
  registerFontSubsetter(async (bytes, codepoints) => {
    assert.deepEqual([...bytes], [...source]);
    const wanted = [...codepoints];
    requested.push(wanted);
    return { woff2: new Uint8Array([0x77, 0x4f, 0x46, 0x32, requested.length]), codepoints: wanted.filter((code) => code < 0x3000) };
  });
  t.after(() => registerFontSubsetter(undefined));
  const sourceFetch = async (url, init) => { fetched.push(String(url)); assert.equal(init.redirect, "manual"); return new Response(source); };
  // 公開の commit の後に（afterPublish）、応答を待たせず waitUntil で作り直す。
  const scheduled = [], certsFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => String(url) === sourceUrl ? sourceFetch(url, init) : certsFetch(url, init);
  try {
    const released = await body(await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: (await changes()).version },
      { ctx: { waitUntil: (promise) => scheduled.push(promise) } }), 200);
    assert.equal(released.status, "released");
    assert.equal(scheduled.length, 1, "one rebuild is scheduled after the publish response");
    await Promise.all(scheduled);
  } finally { globalThis.fetch = certsFetch; }
  assert.deepEqual(fetched, [sourceUrl]);
  assert.ok(requested[0].includes("海".codePointAt(0)), "characters the published pages draw in the family");
  assert.ok(!requested[0].includes("共".codePointAt(0)), "characters drawn in other fonts are left out");
  assert.ok(requested[0].includes(0x3042) && requested[0].includes(0xff01), "kana and full-width forms are always included");
  const row = h.sqlite.prepare("SELECT family, digest, css FROM managed_font_subsets WHERE site_id = ?").get(site.siteId);
  assert.equal(row.css, `@font-face{font-family:"Material Icons";font-weight:400;font-display:block;unicode-range:U+20-7E;src:url("fonts/${row.digest}.woff2") format("woff2");}`);
  assert.equal(h.sqlite.prepare("SELECT chars FROM managed_font_subsets WHERE site_id = ?").get(site.siteId).chars, String.fromCodePoint(...requested[0]));
  assert.ok((await (await lookup("/_niho/fonts.css")).text()).endsWith(`\n${row.css}`));
  assert.deepEqual([...new Uint8Array(await (await lookup(`/_niho/fonts/${row.digest}.woff2`)).arrayBuffer())], [0x77, 0x4f, 0x46, 0x32, 1]);
  assert.match((await lookup("/")).headers.get("content-security-policy"), /font-src 'self' /u);
  // 同じ字なら作り直さない。
  assert.equal(await rebuildManagedFontSubsets(store, site.siteId, { fetch: sourceFetch }), "unchanged");
  assert.equal(fetched.length, 1);
  // 元の書体の sha256 が設定と違えば失敗にし、前のサブセットのまま。同じ組では作り直さない。
  await editFonts([...fonts, { ...subsetFace, subsetFrom: { url: sourceUrl, sha256: "f".repeat(64) } }]);
  assert.equal(await rebuildManagedFontSubsets(store, site.siteId, { fetch: sourceFetch }), "failed");
  assert.match(h.sqlite.prepare("SELECT last_error FROM managed_font_subset_builds WHERE site_id = ?").get(site.siteId).last_error, /sha256/u);
  assert.equal(await rebuildManagedFontSubsets(store, site.siteId, { fetch: sourceFetch }), "failed");
  assert.equal(fetched.length, 2, "the same failing set is not fetched again");
  assert.equal(h.sqlite.prepare("SELECT digest FROM managed_font_subsets WHERE site_id = ?").get(site.siteId).digest, row.digest);
  // URL を直せば（字が同じでも）もう一度取りに行く。
  await editFonts([...fonts, { ...subsetFace, subsetFrom: { url: `${sourceUrl}?v=2`, sha256: "f".repeat(64) } }]);
  assert.equal(await rebuildManagedFontSubsets(store, site.siteId, { fetch: sourceFetch }), "failed");
  assert.equal(fetched.length, 3, "a corrected URL is fetched again");
  // 転送する URL は失敗にする（Workers の fetch は redirect: "error" を使えないので manual で受ける）。
  await editFonts([...fonts, { ...subsetFace, subsetFrom: { url: `${sourceUrl}?v=moved`, sha256: "d".repeat(64) } }]);
  assert.equal(await rebuildManagedFontSubsets(store, site.siteId, { fetch: async () => new Response(null, { status: 302, headers: { Location: "https://elsewhere.example/x.ttf" } }) }), "failed");
  assert.match(h.sqlite.prepare("SELECT last_error FROM managed_font_subset_builds WHERE site_id = ?").get(site.siteId).last_error, /転送/u);
  // 上限を超える元の書体は、全部を読む前に止める。
  await editFonts([...fonts, { ...subsetFace, subsetFrom: { url: `${sourceUrl}?v=3`, sha256: "e".repeat(64) } }]);
  let pulled = 0;
  const hugeFetch = async () => new Response(new ReadableStream({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(8 * 1024 * 1024)); } }));
  assert.equal(await rebuildManagedFontSubsets(store, site.siteId, { fetch: hugeFetch }), "failed");
  assert.ok(pulled <= 7, `stopped after ${pulled} chunks`);
  assert.match(h.sqlite.prepare("SELECT last_error FROM managed_font_subset_builds WHERE site_id = ?").get(site.siteId).last_error, /大きさ/u);
  // 作り直し中（lease）なら待たずに抜ける。
  await editFonts([...fonts, { ...subsetFace, weight: 500 }]);
  h.sqlite.prepare("UPDATE managed_font_subset_builds SET lease_until = 9999999999 WHERE site_id = ?").run(site.siteId);
  assert.equal(await rebuildManagedFontSubsets(store, site.siteId, { fetch: sourceFetch }), "busy");
  h.sqlite.prepare("UPDATE managed_font_subset_builds SET lease_until = 0 WHERE site_id = ?").run(site.siteId);
  assert.equal(await rebuildManagedFontSubsets(store, site.siteId, { fetch: sourceFetch }), "built", "a changed descriptor rebuilds the face");
  assert.match(h.sqlite.prepare("SELECT css FROM managed_font_subsets WHERE site_id = ?").get(site.siteId).css, /font-weight:500;/u);
  // 作り直している間に次の公開（字が増える）が成立したら、終わった後に最新の公開版でやり直す。
  await editFonts([...fonts, { ...subsetFace, weight: 600 }]);
  const mountainFrame = jaFrame();
  mountainFrame.header[0].children.push({ ...frameElement("site-kanji", "span", frameText("海山")), style: { base: { fontFamily: "Material Icons" } } });
  let raced = false;
  const builtBefore = requested.length;
  const racingFetch = async (url, init) => {
    if (!raced) { raced = true; await editFonts([...fonts, { ...subsetFace, weight: 600 }], { type: "frame", locale: "ja", value: mountainFrame }); }
    return sourceFetch(url, init);
  };
  assert.equal(await rebuildManagedFontSubsets(store, site.siteId, { fetch: racingFetch }), "built");
  assert.equal(requested.length, builtBefore + 2, "the newer publication is rebuilt after the lease is released");
  assert.ok(requested.at(-1).includes("山".codePointAt(0)));
  // サブセットを作る面を外せば、行も外す（分割版だけに戻る）。
  await editFonts(fonts);
  assert.equal(await rebuildManagedFontSubsets(store, site.siteId, { fetch: sourceFetch }), "built");
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_font_subsets WHERE site_id = ?").get(site.siteId).count, 0);
  registerFontSubsetter(undefined);
  assert.equal(await rebuildManagedFontSubsets(store, site.siteId), "skipped", "without a registered subsetter nothing is built");
  assert.equal(unicodeRangeOf([0x41, 0x42, 0x43, 0x45, 0x3042]), "U+41-43,U+45,U+3042");
});

testWithD1("published links follow the page language and hrefLang links switch to the same page in another language", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Locale links", slug: "locale-links", locale: "ja" }), 201);
  const editor = "/api/projects/" + site.projectId + "/sites/" + site.siteId + "/editor";
  const operations = "/api/edit/v1/sites/" + site.siteId + "/operations/";
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  const change = (input) => pageChange((method, path, value) => h.send(MANAGEMENT_ORIGIN, method, editor + path, value), input);
  const page = async (locale, title, path, children) => {
    const created = (await change({ action: "create", siteId: site.siteId, locale, title, path })).page;
    const draft = await body(await admin("GET", `pages.read/${created.pageId}?locale=${locale}`), 200);
    await body(await admin("PUT", `pages.save/${created.pageId}?locale=${locale}`, { expectedVersion: draft.version,
      document: { ...draft.document, body: [frameElement(`${created.pageId}-body`, "p", children)] } }), 200);
    return created;
  };
  await page("ja", "About", "/about", frameText("会社"));
  await page("ja", "Only Japanese", "/only-ja", frameText("日本語だけ"));
  await page("en", "English", "/en", frameText("English home"));
  const englishAbout = await page("en", "About", "/en/about", [
    frameElement("about-self", "a", frameText("Top of this page"), { href: "/about?from=en#top" }),
    frameElement("about-external", "a", frameText("External"), { href: "https://example.test/about" })
  ]);
  const frame = (switchLocale, label) => ({ header: [frameElement("nav", "nav", [
    frameElement("nav-home", "a", frameText("Home"), { href: "/" }),
    frameElement("nav-about", "a", frameText("About"), { href: "/about" }),
    frameElement("nav-contact", "a", frameText("Contact"), { href: "/#contact" }),
    frameElement("nav-only-ja", "a", frameText("Only ja"), { href: "/only-ja" })
  ])], footer: [frameElement("switch-nav", "nav", [frameElement("switch", "a", frameText(label), { href: "/", hrefLang: switchLocale, lang: switchLocale })],
    { "aria-label": switchLocale === "en" ? "言語" : "Language" })] });
  const styles = await body(await admin("GET", "site.styles.read"), 200);
  assert.equal((await body(await admin("PUT", "site.styles.edit", { expectedVersion: styles.draft.version,
    edits: [{ type: "frame", locale: "ja", value: frame("en", "English") }, { type: "frame", locale: "en", value: frame("ja", "日本語") }] }), 200)).status, "saved");
  const pending = await body(await admin("GET", "site.publication-changes"), 200);
  assert.equal((await body(await admin("POST", "site.publish", { expectedVersion: pending.version }), 200)).status, "released");

  const read = async (path) => {
    const response = await h.send(PUBLIC_ORIGIN, "GET", "/s/locale-links" + path, undefined, { auth: false, headers: { "Cache-Control": "no-cache" } });
    assert.equal(response.status, 200, path);
    const document = new JSDOM(await response.text()).window.document;
    const href = (id) => document.querySelector(`[data-nw-node$="${id}"]`)?.getAttribute("href") ?? null;
    return { href, switchLink: document.querySelector("a[hreflang]"), switchNav: document.querySelector('[data-nw-node$="switch-nav"]') };
  };
  const english = await read("/en");
  assert.deepEqual(["nav-home", "nav-about", "nav-contact", "nav-only-ja"].map(english.href),
    ["/s/locale-links/en", "/s/locale-links/en/about", "/s/locale-links/en#contact", "/s/locale-links/only-ja"],
    "links to pages with an English counterpart stay in English; the rest keep the Japanese page");
  assert.equal(english.switchLink.getAttribute("href"), "/s/locale-links/");
  assert.equal(english.switchLink.getAttribute("lang"), "ja");
  assert.equal(english.switchLink.textContent, "日本語");
  const about = await read("/en/about");
  assert.equal(about.href("about-self"), "/s/locale-links/en/about?from=en#top");
  assert.equal(about.href("about-external"), "https://example.test/about");
  assert.equal(about.switchLink.getAttribute("href"), "/s/locale-links/about");
  const japanese = await read("/about");
  assert.deepEqual(["nav-home", "nav-about", "nav-contact"].map(japanese.href), ["/s/locale-links/", "/s/locale-links/about", "/s/locale-links/#contact"]);
  assert.equal(japanese.switchLink.getAttribute("href"), "/s/locale-links/en/about");
  assert.equal(japanese.switchLink.textContent, "English");
  const onlyJapanese = await read("/only-ja");
  assert.equal(onlyJapanese.switchLink, null, "a page without a published counterpart has no language switch");
  assert.equal(onlyJapanese.switchNav, null, "the wrapper that only held the switch is not left empty");
  assert.equal(japanese.switchNav.getAttribute("aria-label"), "言語");

  // noindex は検索の指定。公開中の訳へは、リンクも言語切替も向ける。
  const draft = await body(await admin("GET", `pages.read/${englishAbout.pageId}?locale=en`), 200);
  await body(await admin("PUT", `pages.save/${englishAbout.pageId}?locale=en`, { expectedVersion: draft.version,
    document: { ...draft.document, meta: { ...draft.document.meta, noindex: true } } }), 200);
  const noindex = await body(await admin("GET", "site.publication-changes"), 200);
  assert.equal((await body(await admin("POST", "site.publish", { expectedVersion: noindex.version }), 200)).status, "released");
  assert.equal((await read("/about")).switchLink.getAttribute("href"), "/s/locale-links/en/about");
  assert.equal((await read("/en")).href("nav-about"), "/s/locale-links/en/about");
});

async function importWithFrame(t, { cms, draftFrame = false }) {
  const h = await fixture(t, { cms: true });
  if (cms) h.env.KAMAKURA_STUDIO_BRIDGE_SECRET = Buffer.alloc(32, 11).toString("base64url");
  const site = await cmsSite(h, cms ? "frame-import-cms" : "frame-import");
  const target = { projectId: site.projectId, siteId: site.siteId, verificationOrigin: h.env.PUBLIC_SITES_PREVIEW_ORIGIN };
  const schema = await site.read("cms.schema.read");
  const origin = "https://frame-import.example.test", siteId = "frame-source";
  const document = (pageId, locale, title, meta) => ({ document: { schemaVersion: 1, siteId, pageId, locale, revision: 1, title, tokens: {}, ...(meta ? { meta } : {}),
    body: [frameElement("page-heading", "h1", frameText(title))] } });
  const frame = { ja: { header: [frameElement("brand", "header", [frameElement("brand-link", "a", frameText("会社"), { href: origin + "/about" }),
    frameElement("mobile-menu-open", "button", frameText("メニュー"), { id: "mobile-menu-open", type: "button" })])],
    footer: [frameElement("copyright", "footer", frameText("共通フッター"))],
    overlays: [{ id: "mobile-menu", label: "サイトメニュー", triggerIds: ["mobile-menu-open"], closeIds: ["mobile-menu-close"], body: [
      frameElement("mobile-menu-about", "a", frameText("会社"), { href: origin + "/about" }),
      frameElement("mobile-menu-close", "button", frameText("閉じる"), { id: "mobile-menu-close", type: "button" })] }] } };
  const publishedFrame = draftFrame === "published-empty" ? {} : frame;
  const draftFrameValue = draftFrame === "empty" ? {} : structuredClone(frame);
  if (draftFrame === true) draftFrameValue.ja.footer[0].children[0].text = "下書き共通フッター";
  const source = { formatVersion: 1, origin, siteId, locale: "ja", assets: [], assetVariants: [],
    pages: [
      { sourceUrl: origin + "/", sourcePageId: "home-source", path: "/", locale: "ja", visibility: "public", published: document("home-source", "ja", "ホーム"), draft: document("home-source", "ja", "ホーム") },
      { sourceUrl: origin + "/about", sourcePageId: "about-source", path: "/about", locale: "ja", visibility: "public", published: document("about-source", "ja", "会社", { withoutSiteFrame: true }), draft: document("about-source", "ja", "会社", { withoutSiteFrame: true }) }
    ],
    cms: cms ? { schema: { ...schema, siteId }, items: [] } : null, redirects: [], scheduled: [], frame: publishedFrame,
    ...(draftFrame ? { draftFrame: draftFrameValue } : {}) };
  const bytes = Buffer.from(JSON.stringify(source));
  const prepared = await prepareKamakuraSiteImport(bytes, createHash("sha256").update(bytes).digest("hex"), target);
  if (draftFrame === "published-empty") assert.deepEqual(prepared.plan.frame, {});
  else {
    assert.equal(prepared.plan.frame.ja.header[0].children[0].attrs.href, "/about", "source links in the frame are mapped like the pages'");
    assert.equal(prepared.plan.frame.ja.overlays[0].body[0].attrs.href, "/about", "overlay links are mapped like header and footer links");
  }
  await applyKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  const operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const stylesBefore = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.styles.read"), 200);
  assert.equal(stylesBefore.draft.version, "initial", "the frame is written when the import is finalized");
  await finalizeKamakuraSiteImport(prepared, MANAGEMENT_ORIGIN, h.ownerToken, h.fetch);
  const styles = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.styles.read"), 200);
  assert.equal(styles.draft.version === styles.published.version, !draftFrame);
  assert.notEqual(styles.draft.version, "initial");
  assert.deepEqual(styles.published.styles.frame ?? {}, prepared.plan.frame);
  assert.deepEqual(styles.draft.styles.frame ?? {}, prepared.plan.draftFrame ?? prepared.plan.frame);
  if (draftFrame === "empty" || draftFrame === "published-empty") return;
  const pending = await body(await h.send(MANAGEMENT_ORIGIN, "GET", operations + "site.publication-changes"), 200);
  assert.equal((await body(await h.send(MANAGEMENT_ORIGIN, "POST", operations + "site.publish", { expectedVersion: pending.version }), 200)).status, "released");
  for (const [path, heading] of [["/", "ホーム"], ["/about", "会社"]]) {
    const response = await publishedSiteRequest(new Request(`${target.verificationOrigin}/s/${cms ? "frame-import-cms" : "frame-import"}${path}`, { headers: { "Cache-Control": "no-cache" } }), h.env);
    assert.equal(response.status, 200, path);
    const html = await response.text(), parsed = new JSDOM(html).window.document, root = parsed.querySelector('[data-nw-node="nwframe-root"]');
    if (path === "/about") {
      assert.equal(root, null, "the imported page-level opt-out survives conversion and publication");
      assert.match(parsed.body.textContent, /会社/u);
    } else {
      assert.ok(root, path);
      assert.match(root.textContent, new RegExp(`会社[\\s\\S]*${heading}[\\s\\S]*共通フッター`, "u"));
      assert.equal(root.querySelector('[data-nw-overlay="mobile-menu"]')?.hidden, true);
    }
  }
}

testWithD1("Kamakura import preserves distinct shared-frame draft and published versions at finalize", (t) => importWithFrame(t, { cms: false, draftFrame: true }));
testWithD1("Kamakura import preserves an explicitly empty shared-frame draft", (t) => importWithFrame(t, { cms: false, draftFrame: "empty" }));
testWithD1("Kamakura import preserves a draft frame when the published frame is empty", (t) => importWithFrame(t, { cms: false, draftFrame: "published-empty" }));
testWithD1("Kamakura import keeps one shared frame in both versions for legacy packages", (t) => importWithFrame(t, { cms: false }));
testWithD1("Kamakura import with a CMS release also writes the shared frame at finalize", (t) => importWithFrame(t, { cms: true }));

testWithD1("a shared frame resolves its own embed, keeps component IDs apart and does not nest main", async (t) => {
  const h = await fixture(t);
  const { projectId, siteId } = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Frame embed", slug: "frame-embed", locale: "ja" }), 201);
  const api = `/api/projects/${projectId}/sites/${siteId}/editor`, publicPath = "/s/frame-embed/";
  const send = (method, path, value, options) => h.send(MANAGEMENT_ORIGIN, method, path, value, options);
  await setFixturePublicPolicy(h, { projectId, siteId }, { frameOrigins: ["https://niho.life"], resourceOrigins: [] });
  const connect = async () => {
    const payload = { v: 1, flow: "rental", spotId: "example", publicId: "example", launchTokenVersion: 1, parentOrigin: PUBLIC_ORIGIN, allowedPathPrefix: publicPath };
    const src = `https://niho.life/embed/rental/example?launchToken=${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${"a".repeat(43)}`;
    return (await body(await send("POST", api + "/home/embed-connection", { src, locale: "ja" }), 201)).refId;
  };
  const pageRef = await connect(), frameRef = await connect();
  const embed = (id, refId) => ({ type: "component", id, block: "ManagedEmbed", props: { refId, background: "white", initialHeight: 400 } });
  const home = await body(await send("GET", api + "/home"), 200);
  await body(await send("PUT", api + "/home/draft", { expectedVersion: home.version, document: { ...home.document,
    body: [frameElement("page-main", "main", [embed("embed", pageRef)])] } }), 200);
  const operations = `/api/edit/v1/sites/${siteId}/operations/site.styles`;
  const initial = await body(await send("GET", operations + ".read"), 200);
  const saved = await body(await send("PUT", operations + ".edit", { expectedVersion: initial.draft.version,
    edits: [{ type: "frame", locale: "ja", value: { header: [], footer: [embed("embed", frameRef)] } }] }), 200);
  assert.equal(saved.status, "saved", JSON.stringify(saved));
  const pending = await body(await send("GET", `/api/edit/v1/sites/${siteId}/operations/site.publication-changes`), 200);
  assert.equal((await body(await send("POST", `/api/edit/v1/sites/${siteId}/operations/site.publish`, { expectedVersion: pending.version }), 200)).status, "released");
  const response = await publishedSiteRequest(new Request(`${PUBLIC_ORIGIN}${publicPath}`, { headers: { "Cache-Control": "no-cache" } }), h.env);
  const html = await response.text(), document = new JSDOM(html).window.document;
  assert.deepEqual([...document.querySelectorAll("[data-managed-embed-ref]")].map((node) => node.getAttribute("data-managed-embed-ref")).sort(), [frameRef, pageRef].sort());
  assert.equal(document.querySelector("[data-nw-overlay]"), null);
  assert.doesNotMatch(document.head.innerHTML, /presentation-[a-f0-9]{12}\.js/u, "a frame without overlays does not load the presentation runtime");
  assert.equal([...document.querySelectorAll("style")].some((style) => style.textContent.includes("[data-nw-frame] [data-nw-overlay]")), false);
  assert.match(response.headers.get("Content-Security-Policy"), /https:\/\/niho\.life/u);
  const ids = nodeIds(html);
  assert.ok(ids.includes("embed") && ids.includes("nwframe-f-embed"));
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(document.querySelectorAll("main").length, 1, "a page that has its own main is wrapped in a div");
  assert.equal(document.querySelector('[data-nw-node="nwframe-main"]').tagName, "DIV");
});

testWithD1("CMS detail head, canonical and Article and ProfilePage JSON-LD follow each item through detail.seo", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "seo-detail");
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const browser = (method, path, input, options) => h.send(MANAGEMENT_ORIGIN, method, api + path, input, options);
  const lookup = (path) => h.send(PUBLIC_ORIGIN, "GET", "/s/seo-detail" + path, undefined, { auth: false, headers: { "Cache-Control": "no-cache" } });
  const client = createPageEditingApiClient({ origin: MANAGEMENT_ORIGIN, siteId: site.siteId, credentials: "omit",
    headers: { "cf-access-token": h.ownerToken, "User-Agent": "niho-edit/0.1.0", "X-Studio-CMS-Version": "2" }, fetch: h.fetch, preferLegacyDiscovery: true });
  const createPage = async (title, path, locale = "ja") => (await pageChange(browser, { action: "create", siteId: site.siteId, locale, title, path })).page;
  const publish = async () => {
    const { version } = await client.readPublicationChanges();
    assert.equal((await client.publishSiteNow(version)).status, "released");
  };
  const schema = await site.read("cms.schema.read"), { routeTableRevision } = await site.read("cms.release.current");
  const definition = structuredClone(schema);
  definition.collections[0].fields.push({ fieldId: "cover", key: "cover", type: "image", label: "表紙", placement: "main" },
    { fieldId: "published", key: "published", type: "datetime", label: "公開日", placement: "side" },
    { fieldId: "updated", key: "updated", type: "datetime", label: "更新日", placement: "side" },
    { fieldId: "writer", key: "writer", type: "reference", multiple: false, collectionId: "posts", label: "書き手", placement: "side" },
    { fieldId: "kinds", key: "kinds", type: "select", multiple: true, options: [{ id: "org", label: "組織" }], label: "種別", placement: "side" });
  const { plan } = await site.read("cms.schema.plan", { expectedSchemaRevision: schema.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], replacements: [], nextSchema: definition });
  const { result: { schemaRevision } } = await site.read("cms.schema.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken });
  const { asset } = await body(await assetUploader(h)(site.siteId, pngBytes(64, 48)), 200);
  const cover = { provider: asset.provider, id: asset.id };
  const items = [];
  for (const [title, slug, body] of [["Alpha", "alpha", "SEO題名 Alpha"], ["Beta", "beta", ""]]) {
    items.push((await site.read("cms.items.save", { ...versioned(await createDraft(site, schemaRevision)), values: { title, slug, body,
      ...(slug === "alpha" ? { cover, published: "2026-10-01T09:00:00+09:00", kinds: ["org"] } : { updated: "2026-10-03T09:00:00+09:00" }) } }, { headers: headers() })).item);
  }
  items[1] = (await site.read("cms.items.save", { ...versioned(items[1]), values: { ...items[1].values, writer: [items[0].itemId] } }, { headers: headers() })).item;
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, items));
  const list = await createPage("記事の一覧", "/articles");
  const englishAbout = await createPage("English about", "/en/about", "en");
  await createPage("English detail", "/en/about/detail", "en");
  const englishDraft = await body(await browser("GET", "/" + englishAbout.pageId), 200);
  await body(await browser("PUT", "/" + englishAbout.pageId + "/draft", { expectedVersion: englishDraft.version,
    document: { ...englishDraft.document, meta: { ogImage: { src: "/images/about.png", alt: "About" }, structuredData: ["profilePerson"] } } }), 200);
  const page = await createPage("テンプレートの題名", "/templates/article");
  const schemaPage = await createPage("アクセス・よくある質問", "/schema-types");
  const schemaDraft = await body(await browser("GET", "/" + schemaPage.pageId), 200);
  const schemaDocument = { ...schemaDraft.document, title: "アクセス・よくある質問",
    meta: { description: "所在地と利用方法の案内です。", structuredData: ["localBusiness", "faqPage", "place"] },
    body: [frameElement("faq-valid", "details", [frameElement("faq-question", "summary", [...frameText("駐車場は"),
      frameElement("faq-question-emphasis", "strong", frameText("あります")), ...frameText("か？")]),
      frameElement("faq-answer", "p", [...frameText("近隣の"), frameElement("faq-answer-emphasis", "strong", frameText("駐車場")), ...frameText("をご利用ください。")]),
      frameElement("faq-answer-next", "p", [...frameText("予約は"), frameElement("faq-answer-emphasis-next", "em", frameText("不要")), ...frameText("です。")])]),
    frameElement("faq-empty", "details", [frameElement("faq-empty-question", "summary", frameText("予約できますか？"))])] };
  await body(await browser("PUT", "/" + schemaPage.pageId + "/draft", { expectedVersion: schemaDraft.version, document: schemaDocument }), 200);
  const seo = await body(await browser("GET", "/seo-settings"), 200);
  const settings = { ...seo.settings, defaultOgImage: "/images/default.png",
    organization: { name: "Example organization", url: "https://organization.example", logo: "https://organization.example/logo.png", sameAs: ["https://social.example/organization"] } };
  await body(await browser("POST", "/seo-settings", { expectedVersion: seo.version, settings }), 200);
  const detail = await body(await browser("GET", "/" + page.pageId), 200);
  const bindings = (seo) => ({ schemaVersion: 1, siteId: site.siteId, pageId: page.pageId, locale: "ja", lists: [],
    detail: { collectionId: "posts", slugFieldId: "slug", basePath: "/articles", ...(seo ? { seo } : {}), fields: [{ nodeId: "article-title", fieldId: "title", target: "text" }] } });
  const document = { ...detail.document, meta: { description: "テンプレートの説明", structuredData: ["article", "profileOrganization"] }, body: [frameElement("article-title", "h1", frameText("Title"))] };
  const bad = await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: detail.version, document,
    cmsBindings: bindings({ title: ["title"], image: ["title"] }) });
  assert.equal(bad.status, 422, "an image binding to a text field is rejected");
  assert.equal((await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: detail.version, document,
    cmsBindings: bindings({ title: ["title"], datePublished: ["title"] }) })).status, 422, "a date binding to a text field is rejected");
  assert.equal((await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: detail.version, document,
    cmsBindings: bindings({ title: ["title"], author: { fieldId: "title" } }) })).status, 422, "the author needs a reference field");
  await body(await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: detail.version, document,
    cmsBindings: bindings({ title: ["body", "title"], titleSuffix: " | 活動", description: ["body"], image: ["cover"],
      datePublished: ["published"], dateModified: ["updated"], author: { fieldId: "writer", organization: { fieldId: "kinds", includes: "org" } } }) }), 200);
  await publish("changed");
  const head = async (path) => {
    const response = await lookup(path);
    assert.equal(response.status, 200, path);
    const dom = new JSDOM(await response.text()).window.document;
    const graph = JSON.parse(dom.querySelector('script[type="application/ld+json"]').textContent)["@graph"];
    return { title: dom.title, description: dom.querySelector('meta[name="description"]')?.getAttribute("content"),
      ogTitle: dom.querySelector('meta[property="og:title"]')?.getAttribute("content"),
      canonical: dom.querySelector('link[rel="canonical"]')?.getAttribute("href"), article: graph.find((entry) => entry["@type"] === "Article"),
      page: graph.find((entry) => entry["@type"] === "WebPage"), profile: graph.find((entry) => entry["@type"] === "ProfilePage"),
      localBusiness: graph.find((entry) => entry["@type"] === "LocalBusiness"), faqPage: graph.find((entry) => entry["@type"] === "FAQPage"),
      place: graph.find((entry) => entry["@type"] === "Place"), breadcrumbs: graph.find((entry) => entry["@type"] === "BreadcrumbList")?.itemListElement,
      organization: graph.find((entry) => entry["@type"] === "Organization"),
      ogImage: dom.querySelector('meta[property="og:image"]')?.getAttribute("content") };
  };
  const alpha = await head("/articles/alpha"), beta = await head("/articles/beta");
  assert.equal(alpha.title, "SEO題名 Alpha");
  assert.equal(alpha.ogTitle, "SEO題名 Alpha");
  assert.equal(alpha.description, "SEO題名 Alpha");
  assert.match(alpha.canonical, /\/s\/seo-detail\/articles\/alpha$/u);
  assert.equal(beta.title, "Beta | 活動", "an empty first field falls back to the title with the suffix");
  assert.equal(beta.description, undefined, "an item without a description or body text never shows the template's own description");
  assert.match(beta.canonical, /\/s\/seo-detail\/articles\/beta$/u);
  assert.equal(alpha.page.name, "SEO題名 Alpha");
  assert.equal(alpha.article.headline, "SEO題名 Alpha");
  assert.equal(beta.article.headline, "Beta | 活動");
  assert.equal(alpha.article.url, alpha.canonical);
  assert.equal(beta.article.url, beta.canonical);
  const organizationRef = { "@id": PUBLIC_ORIGIN + "/s/seo-detail/#organization" };
  // 公開日は編集者の日付の欄、無ければ初めて公開した時刻。更新日は内容が変わって公開した時刻と更新日の欄の遅いほう（#704）。
  const releasedItems = new Map((await site.read("cms.release.current")).snapshot.items.map((item) => [item.itemId, item]));
  const alphaTimes = releasedItems.get(items[0].itemId), betaTimes = releasedItems.get(items[1].itemId);
  assert.ok(alphaTimes.firstPublishedAt && alphaTimes.contentModifiedAt && betaTimes.firstPublishedAt);
  assert.equal(alpha.article.datePublished, "2026-10-01T09:00:00+09:00");
  assert.equal(alpha.article.dateModified, alphaTimes.contentModifiedAt);
  assert.deepEqual(alpha.article.author, organizationRef, "an item without a writer is written by the site organization");
  assert.deepEqual(alpha.article.publisher, organizationRef);
  assert.equal(beta.article.datePublished, betaTimes.firstPublishedAt, "without a published date field, the first-publish time");
  assert.equal(beta.article.dateModified, betaTimes.contentModifiedAt, "the content time is later than the update field");
  assert.deepEqual(beta.article.author, { "@type": "Organization", name: "Alpha" }, "the writer's kind decides Person or Organization");
  const siteUrl = PUBLIC_ORIGIN + "/s/seo-detail";
  const crumbs = (...items) => items.map(([name, path], index) => ({ "@type": "ListItem", position: index + 1, name, item: siteUrl + path }));
  const home = ["CMS Fixture", "/"], listCrumb = ["記事の一覧", "/articles"], itemCrumb = ["SEO題名 Alpha", "/articles/alpha"];
  assert.equal((await head("/")).breadcrumbs, undefined);
  assert.equal((await lookup("/en")).status, 404, "the English home is intentionally unpublished");
  const english = await head("/en/about");
  assert.equal(english.breadcrumbs, undefined, "an unpublished English home is omitted rather than linked");
  assert.deepEqual((await head("/en/about/detail")).breadcrumbs, crumbs(["English about", "/en/about"], ["English detail", "/en/about/detail"]));
  assert.equal(english.ogImage, siteUrl + "/images/about.png");
  assert.equal(english.profile, undefined);
  const listed = await head("/articles");
  assert.deepEqual(listed.breadcrumbs, crumbs(home, listCrumb));
  const structured = await head("/schema-types");
  assert.deepEqual(structured.localBusiness, { "@type": "LocalBusiness", "@id": `${structured.canonical}#localBusiness`,
    name: structured.title, url: structured.canonical, description: "所在地と利用方法の案内です。" });
  assert.deepEqual(structured.place, { "@type": "Place", "@id": `${structured.canonical}#place`,
    name: structured.title, url: structured.canonical, description: "所在地と利用方法の案内です。" });
  assert.deepEqual(structured.faqPage, { "@type": "FAQPage", "@id": `${structured.canonical}#faqPage`,
    name: structured.title, url: structured.canonical, description: "所在地と利用方法の案内です。", mainEntity: [
      { "@type": "Question", name: "駐車場はありますか？", acceptedAnswer: { "@type": "Answer", text: "近隣の駐車場をご利用ください。 予約は不要です。" } }
    ] }, "FAQPage uses explicit details/summary pairs and skips a question without an answer");
  assert.equal(listed.profile, undefined);
  assert.deepEqual(listed.organization, { "@type": "Organization", ...organizationRef, ...settings.organization });
  assert.equal(listed.ogImage, siteUrl + "/images/default.png");
  assert.equal(alpha.ogImage, asset.thumbnailUrl);
  assert.equal(beta.ogImage, listed.ogImage);
  assert.deepEqual(alpha.profile.mainEntity, { "@type": "Organization", "@id": alpha.canonical + "#entity",
    name: alpha.title, description: alpha.description, image: alpha.ogImage, url: alpha.canonical });
  assert.deepEqual(alpha.breadcrumbs, crumbs(home, listCrumb, itemCrumb));
  const genericAlpha = await lookup("/cms/posts/alpha");
  assert.equal(genericAlpha.status, 301, "the detail template owns the item's public URL");
  assert.match(genericAlpha.headers.get("Location"), /\/articles\/alpha$/u);

  await publish("all");
  const republished = await head("/articles/alpha");
  assert.deepEqual(republished.breadcrumbs, alpha.breadcrumbs);
  assert.deepEqual(republished.article, alpha.article, "republishing keeps the Article dates and writer");
  // niho-edit --studio read/save use this client and retain the CMS bindings on a metadata-only edit.
  const snapshot = await client.read(page);
  const saved = await client.save(page, snapshot.version, { ...snapshot.document,
    meta: { ...snapshot.document.meta, structuredData: ["article", "profilePerson", "localBusiness", "place"] } });
  assert.equal(saved.status, "saved");
  assert.deepEqual((await client.read(page)).document.meta.structuredData, ["article", "profilePerson", "localBusiness", "place"]);
  await publish([{ pageId: page.pageId, locale: page.locale }]);
  const person = await head("/articles/alpha");
  assert.deepEqual(person.breadcrumbs, alpha.breadcrumbs);
  assert.deepEqual(person.profile.mainEntity, { ...alpha.profile.mainEntity, "@type": "Person" });

  const current = (await site.read("cms.release.current")).snapshot;
  const updated = (await site.read("cms.items.save", { ...versioned(items[0]),
    values: { ...items[0].values, body: "新しい紹介" } }, { headers: headers() })).item;
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, current.releaseId, [updated]));
  const refreshed = await head("/articles/alpha"), refreshedItem = ["新しい紹介", "/articles/alpha"];
  assert.deepEqual(refreshed.breadcrumbs, crumbs(home, listCrumb, refreshedItem));
  assert.equal(refreshed.profile.mainEntity.description, "新しい紹介");

  const listing = await client.read(list);
  await client.save(list, listing.version, { ...listing.document, meta: { ...listing.document.meta, noindex: true } });
  await publish("changed");
  assert.deepEqual((await head("/articles/alpha")).breadcrumbs, crumbs(home, refreshedItem));
  assert.equal((await head("/articles")).canonical, undefined);
  const indexSeo = await body(await browser("GET", "/seo-settings"), 200);
  await body(await browser("POST", "/seo-settings", { expectedVersion: indexSeo.version, settings: { ...indexSeo.settings, robotsPolicy: "noindex" } }), 200);
  await publish("changed");
  const verification = await head("/articles/alpha");
  assert.equal(verification.canonical, undefined);
  assert.deepEqual(verification.breadcrumbs, crumbs(home, listCrumb, refreshedItem));
});

function pngBytes(width, height) {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(bytes);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes.set([8, 6, 0, 0, 0], 24);
  return bytes;
}

testWithD1("Publishing one CMS item changes only that item's sitemap lastmod, not every detail page's", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "lastmod-detail");
  const { schemaRevision } = await site.read("cms.schema.read");
  const alpha = await saveDraft(site, await createDraft(site, schemaRevision), "Alpha", "alpha");
  const beta = await saveDraft(site, await createDraft(site, schemaRevision), "Beta", "beta");
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, [alpha, beta]));
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const browser = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, api + path, input);
  const { page } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "記事", path: "/articles" });
  const detail = await body(await browser("GET", "/" + page.pageId), 200);
  await body(await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: detail.version,
    document: { ...detail.document, body: [frameElement("title", "h1", frameText("題名"))] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: page.pageId, locale: "ja", lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "title", fieldId: "title", target: "text" }] } } }), 200);
  const client = createPageEditingApiClient({ origin: MANAGEMENT_ORIGIN, siteId: site.siteId, credentials: "omit",
    headers: { "cf-access-token": h.ownerToken, "User-Agent": "niho-edit/0.1.0", "X-Studio-CMS-Version": "2" }, fetch: h.fetch, preferLegacyDiscovery: true });
  const { version } = await client.readPublicationChanges();
  assert.equal((await client.publishSiteNow(version)).status, "released");
  const lastmods = async () => {
    const sitemap = await (await publishedSiteRequest(new Request(`${PUBLIC_ORIGIN}/s/lastmod-detail/sitemap.xml`, { headers: { "Cache-Control": "no-cache" } }), h.env)).text();
    return Object.fromEntries([...sitemap.matchAll(/<loc>[^<]*\/articles\/([a-z]+)<\/loc><lastmod>([^<]+)<\/lastmod>/gu)].map((match) => [match[1], match[2]]));
  };
  const before = await lastmods();
  assert.deepEqual(Object.keys(before).sort(), ["alpha", "beta"]);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  // Alpha だけを直し、サイト名も変える。サイトの公開と Alpha の公開で全ページの HTML と release が変わるが、Beta の項目の版は同じ。
  const alphaEdited = await saveDraft(site, alpha, "Alpha edited", "alpha");
  const seo = await body(await browser("GET", "/seo-settings"), 200);
  await body(await browser("POST", "/seo-settings", { expectedVersion: seo.version, settings: { ...seo.settings, siteName: "Renamed site" } }), 200);
  const changes = await client.readPublicationChanges();
  assert.deepEqual([...new Set(changes.changes.map(({ kind }) => kind))].sort(), ["shared"]);
  assert.equal((await client.publishSiteNow(changes.version)).status, "released");
  assert.equal((await publishCmsItem(site, alphaEdited)).status, "published");
  const after = await lastmods();
  assert.ok(Date.parse(after.alpha) > Date.parse(before.alpha), "the edited item's page gets a new lastmod");
  assert.equal(after.beta, before.beta, "an unchanged item's page keeps its lastmod");
});

/** CMS の state の保持容量と、内容の blob の数。 */
const cmsRetainedBytes = (h, siteId) => JSON.parse(h.sqlite.prepare("SELECT state_json FROM managed_cms_state WHERE site_id = ?").get(siteId).state_json).retainedBytes;
const cmsContentKeys = (h, siteId) => [...h.objects.keys()].filter((key) => key.startsWith(`sites/${siteId}/cms/content/`));

testWithD1("a CMS publication stores only the changed item's content and a small reference list, and the same values store no new content (#528)", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "release-refs");
  const { schemaRevision } = await site.read("cms.schema.read");
  const longBody = (label) => `<p>${label} ${"本文".repeat(1500)}</p>`;
  const save = async (draft, title, slug, text) =>
    (await site.read("cms.items.save", { ...versioned(draft), values: { title, slug, body: text } }, { headers: headers() })).item;
  const items = [];
  for (let number = 1; number <= 8; number++) items.push(await save(await createDraft(site, schemaRevision), `Item ${number}`, `item-${number}`, longBody(`Item ${number}`)));
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, items));
  const current = async () => (await site.read("cms.release.current")).snapshot;
  const first = await current();
  const stored = JSON.parse(h.objects.get(`sites/${site.siteId}/releases/${first.releaseId}.json`));
  assert.equal(stored.storage, 2);
  assert.equal(stored.items.length, 8);
  assert.doesNotMatch(JSON.stringify(stored), /本文/u, "the release holds references to the content, not the values");
  assert.equal(cmsContentKeys(h, site.siteId).length, 8 + 4, "each item's content, the definition, URL table, redirects and assets once");

  // 1件だけ直して公開すると、増えるのはその項目の内容と、小さな参照の一覧だけ。
  const edited = await save(items[0], "Item 1", "item-1", longBody("Item 1 edited"));
  const beforePublish = cmsRetainedBytes(h, site.siteId), keysBefore = cmsContentKeys(h, site.siteId).length;
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, first.releaseId, [edited, ...items.slice(1)]));
  const second = await current();
  const grown = cmsRetainedBytes(h, site.siteId) - beforePublish;
  const itemBytes = Buffer.byteLength(JSON.stringify(second.items.find(({ itemId }) => itemId === edited.itemId).values));
  assert.equal(cmsContentKeys(h, site.siteId).length, keysBefore + 1, "only the edited item's content is new");
  assert.ok(grown > itemBytes && grown < itemBytes + 4096, `grown ${grown} bytes for an item of ${itemBytes} bytes`);
  assert.ok(grown < Buffer.byteLength(JSON.stringify(second)) / 4, "the release with every value is not stored again");

  // 同じ値を保存し直して公開しても、内容は増えない（revision だけが変わる）。
  const resaved = await save(edited, "Item 1", "item-1", longBody("Item 1 edited"));
  assert.notEqual(resaved.revision, edited.revision);
  const beforeResave = cmsRetainedBytes(h, site.siteId), keysBeforeResave = cmsContentKeys(h, site.siteId).length;
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, second.releaseId, [resaved, ...items.slice(1)]));
  assert.equal(cmsContentKeys(h, site.siteId).length, keysBeforeResave);
  assert.ok(cmsRetainedBytes(h, site.siteId) - beforeResave < 4096, "only the small reference list is retained");
  const third = await current();
  assert.equal(third.items.find(({ itemId }) => itemId === edited.itemId).revision, resaved.revision);
  assert.deepEqual(third.items.map(({ values }) => values), second.items.map(({ values }) => values));
});

testWithD1("an item's times change only when its values do: Article dates, sitemap lastmod and the CMS list date (#704)", async (t) => {
  const f = await cmsChangedFixture(t, "item-times");
  const { h, site, schemaRevision, browser, lookup } = f;
  const released = async (response) => assert.equal((await body(await response, 200)).status, "released");
  const { page: detailPage } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Article", path: "/articles" });
  const detailDraft = await body(await browser("GET", "/" + detailPage.pageId), 200);
  await body(await browser("PUT", "/" + detailPage.pageId + "/draft", { expectedVersion: detailDraft.version,
    document: { ...detailDraft.document, meta: { structuredData: ["article"] }, body: [frameElement("post-title", "h1", frameText("Placeholder"))] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: detailPage.pageId, locale: "ja", lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] } } }), 200);
  await released(f.publishChanged());
  const items = async () => new Map((await site.read("cms.release.current")).snapshot.items.map((item) => [item.itemId, item]));
  const times = async () => new Map([...await items()].map(([itemId, { firstPublishedAt, contentModifiedAt }]) => [itemId, [firstPublishedAt, contentModifiedAt]]));
  const listed = async () => (await site.read("cms.items.list", { collectionId: "posts", deleted: false })).items;
  const listDates = async () => new Map((await listed()).map(({ id, publishedAt }) => [id, publishedAt]));
  const lastmods = async () => {
    const sitemap = await (await lookup("/sitemap.xml")).text();
    const home = sitemap.match(/<loc>[^<]*\/s\/item-times\/?<\/loc><lastmod>([^<]+)<\/lastmod>/u)?.[1];
    return { ...Object.fromEntries([...sitemap.matchAll(/<loc>[^<]*\/articles\/([a-z]+)<\/loc><lastmod>([^<]+)<\/lastmod>/gu)].map((match) => [match[1], match[2]])), home };
  };
  const article = async (slug) => {
    const dom = new JSDOM(await (await lookup(`/articles/${slug}`)).text()).window.document;
    const { datePublished, dateModified } = JSON.parse(dom.querySelector('script[type="application/ld+json"]').textContent)["@graph"]
      .find((entry) => entry["@type"] === "Article");
    return { datePublished, dateModified };
  };
  const { first, second } = f;
  const before = await times();
  assert.ok(before.get(first.itemId).every(Boolean) && before.get(second.itemId).every(Boolean), "a new release gives each item both times");
  assert.deepEqual(await article("first"), { datePublished: before.get(first.itemId)[0], dateModified: before.get(first.itemId)[1] });
  const listBefore = await listDates(), lastmodBefore = await lastmods(), secondArticle = await article("second");
  assert.equal(listBefore.get(first.itemId), before.get(first.itemId)[1], "the list date is the time the item was last published");
  assert.equal(lastmodBefore.first, new Date(before.get(first.itemId)[1]).toISOString());

  await new Promise((resolve) => setTimeout(resolve, 1100));
  // First の本文だけを直して公開する。Second の時刻・一覧の日付・lastmod・Article は前のまま。
  const firstEdited = (await site.read("cms.items.save", { ...versioned((await items()).get(first.itemId)), values: values("First post edited", "first") },
    { headers: headers() })).item;
  assert.equal((await publishCmsItem(site, firstEdited)).status, "published");
  const after = await times();
  assert.equal(after.get(first.itemId)[0], before.get(first.itemId)[0], "the first-publish time stays");
  assert.ok(Date.parse(after.get(first.itemId)[1]) > Date.parse(before.get(first.itemId)[1]), "the edited item gets a new content time");
  assert.deepEqual(after.get(second.itemId), before.get(second.itemId));
  const listAfter = await listDates(), lastmodAfter = await lastmods();
  assert.equal(listAfter.get(first.itemId), after.get(first.itemId)[1]);
  assert.equal(listAfter.get(second.itemId), listBefore.get(second.itemId), "publishing one item does not change another item's list date");
  assert.ok(Date.parse(lastmodAfter.first) > Date.parse(lastmodBefore.first));
  assert.equal(lastmodAfter.second, lastmodBefore.second);
  assert.equal(lastmodAfter.home, new Date(after.get(first.itemId)[1]).toISOString(), "a list page's lastmod is the latest time among its items");
  assert.deepEqual(await article("first"), { datePublished: before.get(first.itemId)[0], dateModified: after.get(first.itemId)[1] });
  assert.deepEqual(await article("second"), secondArticle);
  // 「公開日時の新しい順」は、項目ごとの時刻で並ぶ。
  assert.deepEqual(sortCollectionItems(await listed(), "publishedAt").map(({ id }) => id), [first.itemId, second.itemId]);

  // 値を変えずに保存し直して公開しても、時刻は変わらない。
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const secondItem = (await items()).get(second.itemId);
  const resaved = (await site.read("cms.items.save", { ...versioned(secondItem), values: secondItem.values }, { headers: headers() })).item;
  const live = await site.read("cms.release.current");
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, live.snapshot.releaseId,
    [...live.snapshot.items.filter(({ itemId }) => itemId !== second.itemId), resaved]));
  assert.equal((await items()).get(second.itemId).revision, resaved.revision);
  assert.deepEqual(await times(), after);
  assert.deepEqual(await listDates(), listAfter);
  assert.deepEqual(await lastmods(), lastmodAfter);
});

testWithD1("a release stored in the old form (values inside) publishes the same output, and the next publication stores references (#528)", async (t) => {
  const f = await cmsChangedFixture(t, "legacy-release");
  const { h, site, admin } = f;
  const released = async (response) => assert.equal((await body(await response, 200)).status, "released");
  const publishAll = async () => released(admin("POST", "site.publish", { expectedVersion: (await f.changes()).version }));
  t.after(() => { delete globalThis.__NIHO_TEST_RENDERER_VERSION__; });
  let renderer = 0;
  const fullOutput = async () => {
    globalThis.__NIHO_TEST_RENDERER_VERSION__ = `legacy-${++renderer}`;
    await publishAll();
    return publishedOutput(h, site.siteId);
  };
  const before = await fullOutput();
  const { releaseId } = (await site.read("cms.release.current")).snapshot;
  const releaseKey = `sites/${site.siteId}/releases/${releaseId}.json`;
  const snapshot = await new CmsStore(h.env.DB, h.env.CMS_OBJECTS).snapshot(site.siteId, releaseId);
  // 同じ release を旧形式（値を内包した snapshot）で読んでも、公開の出力は同じ。
  h.objects.set(releaseKey, JSON.stringify(snapshot));
  assert.deepEqual(await fullOutput(), before);

  // 旧形式の release に時刻は無く、内容の blob も無い。そこから1件を直して公開する。
  h.objects.set(releaseKey, JSON.stringify({ ...snapshot, items: snapshot.items.map(({ firstPublishedAt: _first, contentModifiedAt: _modified, ...entry }) => entry) }));
  for (const key of cmsContentKeys(h, site.siteId)) h.objects.delete(key);
  h.sqlite.prepare("UPDATE managed_cms_releases SET released_at = ? WHERE site_id = ? AND release_id = ?").run(1_700_000_000, site.siteId, releaseId);
  const listBefore = new Map((await site.read("cms.items.list", { collectionId: "posts", deleted: false })).items.map(({ id, publishedAt }) => [id, publishedAt]));
  const firstItem = snapshot.items.find(({ itemId }) => itemId === f.first.itemId);
  const firstEdited = (await site.read("cms.items.save", { ...versioned(firstItem), values: values("First post edited", "first") }, { headers: headers() })).item;
  const beforePublish = cmsRetainedBytes(h, site.siteId);
  assert.equal((await publishCmsItem(site, firstEdited)).status, "published");
  const next = (await site.read("cms.release.current")).snapshot;
  assert.notEqual(next.releaseId, releaseId);
  assert.equal(JSON.parse(h.objects.get(`sites/${site.siteId}/releases/${next.releaseId}.json`)).storage, 2);
  assert.equal(cmsContentKeys(h, site.siteId).length, next.items.length + 4, "the first publication after an old release stores every content once");
  assert.ok(cmsRetainedBytes(h, site.siteId) - beforePublish > 0);
  const nextItems = new Map(next.items.map((item) => [item.itemId, item]));
  const oldRelease = "2023-11-14T22:13:20.000Z";
  assert.equal(nextItems.get(f.first.itemId).firstPublishedAt, oldRelease, "an item from an old release keeps the old release's time as published");
  assert.ok(Date.parse(nextItems.get(f.first.itemId).contentModifiedAt) > Date.parse(oldRelease), "a changed item gets its content time");
  assert.deepEqual([nextItems.get(f.second.itemId).firstPublishedAt, nextItems.get(f.second.itemId).contentModifiedAt], [oldRelease, oldRelease]);
  assert.match(await (await f.lookup("/")).text(), /First post edited/u);
  const listAfter = new Map((await site.read("cms.items.list", { collectionId: "posts", deleted: false })).items.map(({ id, publishedAt }) => [id, publishedAt]));
  assert.equal(listBefore.get(f.second.itemId), oldRelease, "before the first new publication the list shows the old release's time");
  assert.equal(listAfter.get(f.first.itemId), nextItems.get(f.first.itemId).contentModifiedAt);
  assert.equal(listAfter.get(f.second.itemId), oldRelease);
  // 旧形式から作った release でも、入力が同じ route を描かない公開は、すべてを描く公開と同じ。
  const reused = publishedOutput(h, site.siteId);
  assert.deepEqual(await fullOutput(), reused);
});

/**
 * 旧形式（値を内包し、時刻の無い）release を公開中にした Site。`dates` なら、詳細テンプレートが Article の公開日・更新日に欄を割り当てる。
 * 旧形式の release を公開した時刻は 2023-11-14T22:13:20Z。
 */
async function legacyTimesFixture(t, slug, dates) {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, slug);
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`, operations = `/api/edit/v1/sites/${site.siteId}/operations/`;
  const browser = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, editor + path, input);
  const admin = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, operations + path, input);
  const lookup = (path) => h.fetch(`${PUBLIC_ORIGIN}/s/${slug}${path}`, { headers: { "Cache-Control": "no-cache" } });
  const publishChanged = async () => {
    const { version } = await body(await admin("GET", "site.publication-changes"), 200);
    assert.equal((await body(await admin("POST", "site.publish", { expectedVersion: version }), 200)).status, "released");
  };
  let { schemaRevision, ...schema } = await site.read("cms.schema.read");
  if (dates) {
    const { routeTableRevision } = await site.read("cms.release.current"), next = structuredClone({ schemaRevision, ...schema });
    next.collections[0].fields.push({ fieldId: "published", key: "published", type: "datetime", label: "公開日", placement: "side" },
      { fieldId: "updated", key: "updated", type: "datetime", label: "更新日", placement: "side" });
    const { plan } = await site.read("cms.schema.plan", { expectedSchemaRevision: schemaRevision,
      routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], replacements: [], nextSchema: next });
    ({ result: { schemaRevision } } = await site.read("cms.schema.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken }));
  }
  const save = async (draft, title, itemSlug, extra = {}) =>
    (await site.read("cms.items.save", { ...versioned(draft), values: { title, slug: itemSlug, body: `${title} の本文`, ...extra } }, { headers: headers() })).item;
  const first = await save(await createDraft(site, schemaRevision), "First", "first",
    dates ? { published: "2025-04-01T09:00:00+09:00", updated: "2025-05-01T09:00:00+09:00" } : {});
  const second = await save(await createDraft(site, schemaRevision), "Second", "second", dates ? { published: "2025-06-01T09:00:00+09:00" } : {});
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, [first, second]));
  const { page } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "Article", path: "/articles" });
  const draft = await body(await browser("GET", "/" + page.pageId), 200);
  await body(await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: draft.version,
    document: { ...draft.document, meta: { structuredData: ["article"] }, body: [frameElement("post-title", "h1", frameText("Placeholder"))] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: page.pageId, locale: "ja", lists: [], detail: { collectionId: "posts", slugFieldId: "slug",
      ...(dates ? { seo: { datePublished: ["published"], dateModified: ["updated"] } } : {}),
      fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] } } }), 200);
  await publishChanged();
  // 公開中の release を、時刻の無い旧形式にする。
  const live = (await site.read("cms.release.current")).snapshot;
  h.objects.set(`sites/${site.siteId}/releases/${live.releaseId}.json`, JSON.stringify({ ...live,
    items: live.items.map(({ firstPublishedAt: _first, contentModifiedAt: _modified, ...entry }) => entry) }));
  h.sqlite.prepare("UPDATE managed_cms_releases SET released_at = ? WHERE site_id = ? AND release_id = ?").run(1_700_000_000, site.siteId, live.releaseId);
  const items = async () => new Map((await site.read("cms.release.current")).snapshot.items.map((item) => [item.itemId, item]));
  const times = async () => new Map([...await items()].map(([itemId, { firstPublishedAt, contentModifiedAt }]) => [itemId, [firstPublishedAt, contentModifiedAt]]));
  const listDates = async () => new Map((await site.read("cms.items.list", { collectionId: "posts", deleted: false })).items.map(({ id, publishedAt }) => [id, publishedAt]));
  const article = async (itemSlug) => {
    const dom = new JSDOM(await (await lookup(`/articles/${itemSlug}`)).text()).window.document;
    const { datePublished, dateModified } = JSON.parse(dom.querySelector('script[type="application/ld+json"]').textContent)["@graph"]
      .find((entry) => entry["@type"] === "Article");
    return { datePublished, dateModified };
  };
  const edit = async (itemId, title) => {
    const item = (await items()).get(itemId);
    const saved = (await site.read("cms.items.save", { ...versioned(item), values: { ...item.values, title } }, { headers: headers() })).item;
    assert.equal((await publishCmsItem(site, saved)).status, "published");
  };
  return { first, second, times, listDates, article, edit };
}

for (const dates of [false, true]) {
  testWithD1(`the first publication after an old release keeps every other item's dates ${dates ? "from the template's date fields" : "at the old release's time"} (#704)`, async (t) => {
    const f = await legacyTimesFixture(t, dates ? "legacy-dates-fields" : "legacy-dates-release", dates);
    const started = Date.now(), oldRelease = "2023-11-14T22:13:20.000Z";
    // 初期の時刻：割り当てた欄の値（更新日が無ければ公開日）、無ければ旧形式の release を公開した時刻。
    const firstInitial = dates ? ["2025-04-01T00:00:00.000Z", "2025-05-01T00:00:00.000Z"] : [oldRelease, oldRelease];
    const secondInitial = dates ? ["2025-06-01T00:00:00.000Z", "2025-06-01T00:00:00.000Z"] : [oldRelease, oldRelease];
    await f.edit(f.first.itemId, "First edited");
    const afterFirst = await f.times();
    assert.equal(afterFirst.get(f.first.itemId)[0], firstInitial[0], "the edited item keeps its initial first-publish time");
    assert.ok(Date.parse(afterFirst.get(f.first.itemId)[1]) >= started - 1000, "only the edited item gets a new content time");
    assert.deepEqual(afterFirst.get(f.second.itemId), secondInitial);
    for (const slug of ["first", "second"]) {
      const { datePublished } = await f.article(slug);
      assert.ok(Date.parse(datePublished) < started - 60_000, `${slug}: datePublished is not the publication time (${datePublished})`);
    }
    assert.deepEqual(await f.article("second"), dates ? { datePublished: "2025-06-01T09:00:00+09:00", dateModified: secondInitial[1] }
      : { datePublished: oldRelease, dateModified: oldRelease });
    assert.equal((await f.article("first")).dateModified, afterFirst.get(f.first.itemId)[1]);
    const listAfterFirst = await f.listDates();
    assert.equal(listAfterFirst.get(f.second.itemId), secondInitial[1]);
    assert.equal(listAfterFirst.get(f.first.itemId), afterFirst.get(f.first.itemId)[1]);

    // 続けて別の1件を公開しても、ほかの項目の時刻と一覧の公開日時は動かない。
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await f.edit(f.second.itemId, "Second edited");
    const afterSecond = await f.times();
    assert.deepEqual(afterSecond.get(f.first.itemId), afterFirst.get(f.first.itemId));
    assert.equal(afterSecond.get(f.second.itemId)[0], secondInitial[0]);
    assert.ok(Date.parse(afterSecond.get(f.second.itemId)[1]) > Date.parse(afterFirst.get(f.first.itemId)[1]));
    const listAfterSecond = await f.listDates();
    assert.equal(listAfterSecond.get(f.first.itemId), listAfterFirst.get(f.first.itemId));
    assert.equal(listAfterSecond.get(f.second.itemId), afterSecond.get(f.second.itemId)[1]);
  });
}

testWithD1("Images placed in a CMS body from this Site's library are published on the Site's own domain; another Site's images are not", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "body-images"), other = await cmsSite(h, "body-images-other");
  // 本番と同じく、Site は自分の domain で配信し、素材は共通の origin（/_niho/assets/）から配信する。
  h.sqlite.prepare("UPDATE managed_site_hosts SET is_primary = 0 WHERE site_id = ?").run(site.siteId);
  h.sqlite.prepare("INSERT INTO managed_site_hosts (hostname, path_prefix, site_id, noindex, is_primary) VALUES (?, '', ?, 0, 1)").run("body-images.example", site.siteId);
  const upload = assetUploader(h);
  const own = (await body(await upload(site.siteId, pngBytes(320, 240)), 200)).asset;
  const ownWide = (await body(await upload(site.siteId, pngBytes(640, 480)), 200)).asset;
  const foreign = (await body(await upload(other.siteId, pngBytes(200, 100)), 200)).asset;
  const schema = await site.read("cms.schema.read"), { routeTableRevision } = await site.read("cms.release.current");
  const definition = structuredClone(schema);
  definition.collections[0].fields.push({ fieldId: "story", key: "story", type: "richText", label: "本文", placement: "main" });
  const { plan } = await site.read("cms.schema.plan", { expectedSchemaRevision: schema.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], replacements: [], nextSchema: definition });
  const { result: { schemaRevision } } = await site.read("cms.schema.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken });
  const story = `<p>写真です。</p><p><img src="${own.thumbnailUrl}" alt="自分の写真"></p><p><img src="${foreign.thumbnailUrl}" alt="別の Site の写真"></p>`;
  const item = (await site.read("cms.items.save", { ...versioned(await createDraft(site, schemaRevision)),
    values: { title: "Photo", slug: "photo", story } }, { headers: headers() })).item;
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, [item]));
  const lookup = async (path) => {
    const response = await publishedSiteRequest(new Request(`https://body-images.example${path}`, { headers: { "Cache-Control": "no-cache" } }), h.env);
    assert.equal(response.status, 200, path);
    return { html: await response.text(), csp: response.headers.get("Content-Security-Policy") ?? "" };
  };
  const expectImages = ({ html, csp }, path) => {
    assert.match(html, new RegExp(`<img [^>]*src="${own.thumbnailUrl.replaceAll(".", "\\.")}"`, "u"), `${path}: this Site's upload stays without resourceOrigins`);
    assert.doesNotMatch(html, new RegExp(foreign.id, "u"), `${path}: another Site's upload is not published`);
    assert.match(csp, new RegExp(`img-src [^;]*${PUBLIC_ORIGIN.replaceAll(".", "\\.")}`, "u"), path);
  };
  expectImages(await lookup("/cms/posts/photo"), "/cms/posts/photo");

  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const browser = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, api + path, input);
  const { page } = await pageChange(browser, { action: "create", siteId: site.siteId, locale: "ja", title: "記事", path: "/articles" });
  const detail = await body(await browser("GET", "/" + page.pageId), 200);
  await body(await browser("PUT", "/" + page.pageId + "/draft", { expectedVersion: detail.version,
    document: { ...detail.document, body: [frameElement("story-body", "div", []),
      frameElement("cover", "img", [], { src: own.thumbnailUrl, srcSet: ownWide.thumbnailUrl, alt: "表紙" })] },
    cmsBindings: { schemaVersion: 1, siteId: site.siteId, pageId: page.pageId, locale: "ja", lists: [],
      detail: { collectionId: "posts", slugFieldId: "slug", fields: [{ nodeId: "story-body", fieldId: "story", target: "rich-text" }] } } }), 200);
  const client = createPageEditingApiClient({ origin: MANAGEMENT_ORIGIN, siteId: site.siteId, credentials: "omit",
    headers: { "cf-access-token": h.ownerToken, "User-Agent": "niho-edit/0.1.0", "X-Studio-CMS-Version": "2" }, fetch: h.fetch, preferLegacyDiscovery: true });
  const { version } = await client.readPublicationChanges();
  assert.equal((await client.publishSiteNow(version)).status, "released");
  const published = await lookup("/articles/photo");
  expectImages(published, "/articles/photo");
  assert.match(published.html, /<span [^>]*aria-label="別の Site の写真"/u, "a page keeps the alt text where it cannot show the image");
  assert.match(published.html, new RegExp(`<img [^>]*srcSet="${ownWide.thumbnailUrl.replaceAll(".", "\\.")}"`, "u"), "a responsive URL from this Site's library stays too");
  assert.match(published.html, /<img [^>]*width="320"[^>]*height="240"|<img [^>]*height="240"[^>]*width="320"/u, "the library's size is used before the image loads");
});

function assetUploader(h) {
  return (siteId, bytes, { type = "image/png", name = "sea.png", length = String(bytes.length), token = h.ownerToken, service = false } = {}) => {
    const headers = { "Cf-Access-Jwt-Assertion": token, "Content-Type": type, "X-Asset-Name": encodeURIComponent(name),
      ...(service ? {} : { Origin: MANAGEMENT_ORIGIN, "Sec-Fetch-Site": "same-origin" }), ...(length === null ? {} : { "Content-Length": length }) };
    return h.fetch(`${MANAGEMENT_ORIGIN}/api/edit/v2/sites/${siteId}/operations/assets.upload`, { method: "PUT", headers, body: bytes });
  };
}

testWithD1("Studio image quota counts existing uploads per site and admits only one concurrent new image at the limit", async (t) => {
  const h = await fixture(t);
  const create = (slug) => h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: slug, slug, locale: "ja" }).then((r) => body(r, 201));
  const { siteId } = await create("image-quota");
  const other = await create("another-quota");
  const upload = assetUploader(h);
  const images = [pngBytes(1, 1), pngBytes(2, 2)];
  assert.equal(images[0].length, images[1].length);
  const limit = 1024 ** 3;
  const insert = h.sqlite.prepare(`INSERT INTO managed_site_assets (site_id, asset_id, content_sha256, mime_type, byte_length, name, created_by_subject)
    VALUES (?, ?, ?, 'image/png', ?, 'landscape.png', ?)`);
  // 登録済み画像のサイズだけで上限間際の状態を作る。
  let remaining = limit - images[0].length;
  for (let i = 0; remaining > 0; i++) {
    const size = Math.min(remaining, 20 * 1024 ** 2);
    insert.run(siteId, "img_" + String(i).padStart(24, "0"), String(i).padStart(64, "0"), size, OWNER);
    remaining -= size;
  }
  const results = await Promise.all(images.map((image) => upload(siteId, image)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const winner = results.findIndex((r) => r.ok);
  const saved = await results[winner].json();
  assert.deepEqual(await results[1 - winner].json(), { status: "rejected", reason: "quota" });
  assert.equal(h.sqlite.prepare("SELECT SUM(byte_length) AS total FROM managed_site_assets WHERE site_id = ?").get(siteId).total, limit);
  assert.equal((await body(await upload(siteId, images[winner]), 200)).asset.id, saved.asset.id);
  const before = h.objects.size;
  assert.equal((await body(await upload(siteId, pngBytes(3, 3)), 409)).reason, "quota");
  assert.equal(h.objects.size, before);
  h.faults.put = "before";
  const failed = await upload(other.siteId, images[0]);
  assert.equal(failed.ok, false);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_site_assets WHERE site_id = ?").get(other.siteId).count, 0);
  await body(await upload(other.siteId, images[0]), 200);
});

testWithD1("Studio image library uploads, publishes pages and CMS images, and delivers the bytes", async (t) => {
  const h = await fixture(t, { cms: true });
  h.env.PUBLIC_IMAGE_RESIZING = "cloudflare";
  const site = await cmsSite(h, "image-library"), { siteId } = site, base = `/api/edit/v1/sites/${siteId}`;
  const upload = assetUploader(h);
  const bytes = pngBytes(640, 480);
  const uploaded = await body(await upload(siteId, bytes), 200);
  assert.equal(uploaded.status, "uploaded");
  const { asset } = uploaded;
  assert.equal(asset.provider, "studio-upload");
  assert.match(asset.id, /^img_[a-z0-9]{24}$/u);
  assert.equal(asset.mimeType, "image/png");
  assert.equal(asset.bytes, bytes.length);
  assert.deepEqual([asset.width, asset.height], [640, 480]);
  const url = `${PUBLIC_ORIGIN}/_niho/assets/${asset.id}.png`;
  assert.equal(asset.thumbnailUrl, url);
  assert.equal(h.objects.has(`sites/${siteId}/assets/${createHash("sha256").update(bytes).digest("hex")}`), true);
  assert.equal((await body(await upload(siteId, bytes, { name: "again.png" }), 200)).asset.id, asset.id, "the same bytes return the same asset");
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_site_assets WHERE site_id = ?").get(siteId).count, 1);

  const list = await body(await h.send(MANAGEMENT_ORIGIN, "POST", `/api/edit/v2/sites/${siteId}/operations/assets.list`, { provider: "studio-upload" }), 200);
  assert.deepEqual(list.assets.map(({ id }) => id), [asset.id]);
  assert.equal(list.upload.maxBytes, 20 * 1024 * 1024);
  assert.ok(list.upload.accept.includes("image/avif") && !list.upload.accept.includes("image/svg+xml"));
  // 名前と既定の代替テキストを変える（GUI の素材の詳細と niho-edit --studio assets-update の経路）。版を照合する（#708 の 9）。
  assert.equal(list.providers.find(({ id }) => id === "studio-upload").capabilities.editMetadata, true);
  assert.equal(list.providers.find(({ id }) => id !== "studio-upload").capabilities.editMetadata, false, "取り込んだ画像は読み取り専用");
  const updatePath = `/api/edit/v2/sites/${siteId}/operations/assets.update/studio-upload/${asset.id}`;
  const renamed = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", updatePath, { expectedVersion: asset.version, changes: { name: "海の写真", alt: "鎌倉の海" } }), 200);
  assert.equal(renamed.status, "saved"); assert.equal(renamed.asset.name, "海の写真"); assert.equal(renamed.asset.alt, "鎌倉の海");
  assert.notEqual(renamed.asset.version, asset.version);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "PUT", updatePath, { expectedVersion: asset.version, changes: { name: "古い版から" } })).status, 409, "古い版からは保存しない");
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "PUT", updatePath, { expectedVersion: renamed.asset.version, changes: { folderId: null } })).status, 400, "フォルダは無い");
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "PUT", updatePath, { expectedVersion: renamed.asset.version, changes: { name: "  " } })).status, 400);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "PUT", `/api/edit/v2/sites/${siteId}/operations/assets.update/kamakura-source/legacy-1`,
    { expectedVersion: "legacy", changes: { name: "x" } })).status, 404, "取り込んだ画像は変えられない");
  const relisted = await body(await h.send(MANAGEMENT_ORIGIN, "POST", `/api/edit/v2/sites/${siteId}/operations/assets.list`, { provider: "studio-upload" }), 200);
  assert.deepEqual([relisted.assets[0].name, relisted.assets[0].alt, relisted.assets[0].version], ["海の写真", "鎌倉の海", renamed.asset.version]);
  const reference = { provider: "studio-upload", id: asset.id };
  const resolved = await body(await h.send(MANAGEMENT_ORIGIN, "POST", `${base}/operations/assets.resolve`, { references: [reference] }), 200);
  assert.deepEqual(resolved.assets[`studio-upload:${asset.id}`], { src: url, width: 640, height: 480 });

  // Delivery: immutable bytes with nosniff; unknown ids, wrong extensions and other hosts are not served.
  const delivered = await h.send(PUBLIC_ORIGIN, "GET", `/_niho/assets/${asset.id}.png`, undefined, { auth: false });
  assert.equal(delivered.status, 200);
  assert.equal(delivered.headers.get("Content-Type"), "image/png");
  assert.equal(delivered.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal(delivered.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(Buffer.from(await delivered.arrayBuffer()), bytes);
  assert.equal((await h.send(PUBLIC_ORIGIN, "GET", `/_niho/assets/${asset.id}.jpg`, undefined, { auth: false })).status, 404);
  assert.equal((await h.send(PUBLIC_ORIGIN, "GET", `/_niho/assets/img_${"z".repeat(24)}.png`, undefined, { auth: false })).status, 404);
  assert.notEqual((await h.send("https://preview.sites.example", "GET", `/_niho/assets/${asset.id}.png`, undefined, { auth: false })).status, 200);

  // Page: the uploaded asset is an img asset; the published HTML uses the absolute URL and width candidates.
  const first = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${base}/operations/pages.read/home?locale=ja`), 200);
  const edited = structuredClone(first.document);
  edited.body.push({ type: "element", id: "library-image", tag: "img", asset: reference, attrs: { alt: "Library image" }, children: [] });
  const saved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${base}/operations/pages.save/home?locale=ja`, { expectedVersion: first.version, document: edited }), 200);
  assert.equal(saved.status, "saved");
  await publishSite(h.send, siteId);
  const page = await h.send(PUBLIC_ORIGIN, "GET", "/s/image-library/", undefined, { auth: false, headers: { "Cache-Control": "no-cache" } });
  assert.equal(page.status, 200);
  const pageHtml = await page.text();
  const image = new JSDOM(pageHtml).window.document.querySelector('[data-nw-node="library-image"]');
  assert.equal(image.getAttribute("src"), url);
  assert.equal(image.getAttribute("srcset"), [320, 640]
    .map((width) => `${PUBLIC_ORIGIN}/cdn-cgi/image/width=${width},format=auto/_niho/assets/${asset.id}.png ${width}w`).join(", "), "the upload is 640px wide");
  assert.match(page.headers.get("Content-Security-Policy"), /img-src[^;]*'self'/u);

  // CMS: the uploaded asset is an image field value and a gallery entry.
  const schema = await site.read("cms.schema.read"), current = await site.read("cms.release.current"), collection = schema.collections[0];
  const cover = { fieldId: "cover", key: "cover", label: "表紙", type: "image", placement: "main" };
  const gallery = { fieldId: "gallery", key: "gallery", label: "ギャラリー", type: "gallery", captionLabel: "説明", placement: "main" };
  const migration = await site.read("cms.schema.plan", { expectedSchemaRevision: schema.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: current.routeTableRevision }], replacements: [],
    nextSchema: { ...schema, collections: [{ ...collection, fields: [...collection.fields, cover, gallery] }] } });
  const { result: { schemaRevision } } = await site.read("cms.schema.apply", { operationId: migration.plan.operationId, confirmationToken: migration.plan.confirmationToken });
  const draft = await createDraft(site, schemaRevision);
  const item = (await site.read("cms.items.save", { ...versioned(draft),
    values: { ...values("Library post"), cover: reference, gallery: [{ id: "one", image: reference, caption: "Sea" }] } }, { headers: headers() })).item;
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, null, [item]));
  const cmsResponse = await site.pub("/posts/notice");
  assert.equal(cmsResponse.status, 200);
  const cmsHtml = await cmsResponse.text();
  assert.match(cmsHtml, new RegExp(`<img src="${url.replaceAll(".", "\\.")}" alt="" width="640" height="480">`, "u"));
  assert.equal((cmsHtml.match(new RegExp(url.replaceAll(".", "\\."), "gu")) ?? []).length, 2);
  assert.match(cmsResponse.headers.get("Content-Security-Policy"), /img-src 'self'/u, "the shared origin serves the image, so 'self' covers it");
});

testWithD1("Studio image library lists imported images right after the uploads on the first page", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "image-library-imported"), { siteId } = site;
  const imported = Array.from({ length: 3 }, (_, index) => ({ reference: { provider: "kamakura-source", id: `src_${String(index).padStart(64, "0")}` },
    url: `https://media.example.test/imported-${index}.jpg`, width: 400, height: 300, altText: `取り込み ${index}` }));
  h.objects.set(`sites/${siteId}/migration/legacy-assets.json`, JSON.stringify({ formatVersion: 1, siteId, assets: imported }));
  const list = async (input) => body(await h.send(MANAGEMENT_ORIGIN, "POST", `/api/edit/v2/sites/${siteId}/operations/assets.list`, input), 200);
  const empty = await list({});
  assert.deepEqual(empty.assets.map(({ provider }) => provider), ["kamakura-source", "kamakura-source", "kamakura-source"],
    "with no uploads the first page already shows the imported images");
  assert.equal(empty.nextCursor, undefined);
  assert.deepEqual(empty.providers.map(({ id, capabilities }) => [id, capabilities.upload, capabilities.editMetadata, capabilities.delete]),
    [["studio-upload", true, true, false], ["kamakura-source", false, false, false]]);
  const uploaded = (await body(await assetUploader(h)(siteId, pngBytes(64, 48)), 200)).asset;
  const firstPage = await list({ limit: 2 });
  assert.deepEqual(firstPage.assets.map(({ id }) => id), [uploaded.id, imported[0].reference.id]);
  const secondPage = await list({ limit: 2, cursor: firstPage.nextCursor });
  assert.deepEqual(secondPage.assets.map(({ id }) => id), [imported[1].reference.id, imported[2].reference.id]);
  assert.equal(secondPage.nextCursor, undefined);
});

testWithD1("Studio image srcset is off unless resizing is enabled and keeps animated GIFs whole", () => {
  const origin = "https://sites.example", id = `img_${"a".repeat(24)}`, reference = { provider: "studio-upload", id };
  const render = (extension, resizeOrigin) => {
    const document = { schemaVersion: 1, siteId: "s", pageId: "home", locale: "ja", revision: 1, title: "T", tokens: {},
      body: [{ type: "element", id: "img", tag: "img", asset: reference, attrs: { alt: "A" }, children: [] }] };
    return planManagedPublicRender(document, emptyManagedPublicPolicy(), origin, [],
      [{ reference, url: `${origin}/_niho/assets/${id}.${extension}`, width: 4000, height: 3000, altText: "" }], resizeOrigin).imageHints.img;
  };
  assert.equal(render("png", undefined).srcSet, undefined);
  assert.match(render("webp", origin).srcSet, new RegExp(`^${origin}/cdn-cgi/image/width=320,format=auto/_niho/assets/${id}\\.webp 320w, `, "u"));
  assert.equal(render("gif", origin).srcSet, undefined);
  assert.equal(render("png", "https://other.example").srcSet, undefined);
});

testWithD1("Studio image library rejects bad uploads, other scopes and missing rights without writing anything", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await cmsSite(h, "image-rejects"), { siteId } = site;
  const upload = assetUploader(h);
  const count = () => h.sqlite.prepare("SELECT count(*) AS count FROM managed_site_assets").get().count;
  const objectsBefore = h.objects.size;
  const rejected = async (response, status, reason) => assert.deepEqual(await body(response, status), { status: "rejected", reason });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0]);
  await rejected(await upload(siteId, jpeg, { type: "image/png" }), 400, "type");
  await rejected(await upload(siteId, pngBytes(1, 1), { type: "image/gif" }), 400, "type");
  await rejected(await upload(siteId, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { type: "image/svg+xml" }), 400, "type");
  await rejected(await upload(siteId, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { type: "image/png" }), 400, "type");
  await rejected(await upload(siteId, pngBytes(1, 1), { length: null }), 400, "invalid");
  await rejected(await upload(siteId, pngBytes(1, 1), { name: "bad\u0001name.png" }), 400, "invalid");
  await rejected(await upload(siteId, pngBytes(1, 1), { length: String(20 * 1024 * 1024 + 1) }), 413, "size");
  await rejected(await upload(siteId, Buffer.concat([pngBytes(1, 1), Buffer.alloc(10)]), { length: "34" }), 413, "size");
  assert.equal(count(), 0);
  assert.equal(h.objects.size, objectsBefore);

  // Another project's owner cannot read, upload or resolve this site's assets.
  h.env.STUDIO_PROJECT_CREATORS = "owner@example.test,other@example.test";
  const other = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Other", slug: "image-other", locale: "ja" }, { token: h.otherToken }), 201);
  assert.equal((await upload(siteId, pngBytes(1, 1), { token: h.otherToken })).status, 403);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", `/api/edit/v2/sites/${siteId}/operations/assets.list`, {}, { token: h.otherToken })).status, 403);
  assert.equal(count(), 0);

  // A service grant with only pages.read can list but not upload.
  h.sqlite.prepare("INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject) VALUES (?, ?, ?, 'pages.read', ?)")
    .run(SERVICE_CLIENT, site.projectId, siteId, OWNER);
  const service = { token: h.serviceToken, service: true };
  assert.equal((await upload(siteId, pngBytes(1, 1), service)).status, 403);
  assert.equal((await h.send(MANAGEMENT_ORIGIN, "POST", `/api/edit/v2/sites/${siteId}/operations/assets.list`, {}, { cli: true, service: true, token: h.serviceToken })).status, 200);
  assert.equal(count(), 0);
  h.sqlite.prepare("INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject) VALUES (?, ?, ?, 'pages.edit', ?)")
    .run(SERVICE_CLIENT, site.projectId, siteId, OWNER);
  assert.equal((await body(await upload(siteId, pngBytes(2, 2), service), 200)).status, "uploaded");

  // An asset id from another site never resolves, in the editor or in a published page.
  const foreign = (await body(await upload(other.siteId, pngBytes(3, 3), { token: h.otherToken }), 200)).asset;
  const reference = { provider: "studio-upload", id: foreign.id };
  const resolved = await body(await h.send(MANAGEMENT_ORIGIN, "POST", `/api/edit/v1/sites/${siteId}/operations/assets.resolve`, { references: [reference] }), 200);
  assert.deepEqual(resolved.assets, {});
  const base = `/api/edit/v1/sites/${siteId}`;
  const first = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${base}/operations/pages.read/home?locale=ja`), 200);
  const edited = structuredClone(first.document);
  edited.body.push({ type: "element", id: "foreign-image", tag: "img", asset: reference, attrs: { alt: "Foreign" }, children: [] });
  const saved = await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${base}/operations/pages.save/home?locale=ja`, { expectedVersion: first.version, document: edited }), 200);
  assert.equal(saved.status, "saved");
  await publishSite(h.send, siteId);
  const page = await h.send(PUBLIC_ORIGIN, "GET", "/s/image-rejects/", undefined, { auth: false, headers: { "Cache-Control": "no-cache" } });
  assert.equal(page.status, 200);
  assert.doesNotMatch(await page.text(), new RegExp(`${foreign.id}|/_niho/assets/`, "u"));
});

testWithD1("site favicon and shared image use only assets from that Site", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Favicon", slug: "favicon-site", locale: "ja" }), 201);
  const editor = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  // 画像で選んだファビコンは、本文の Studio 素材と同じ形の公開 URL（共有の公開 origin）で保存する。
  const { asset } = await body(await assetUploader(h)(site.siteId, pngBytes(64, 64), { name: "icon.png" }), 200);
  const iconUrl = asset.thumbnailUrl, iconLink = new RegExp(`<link rel="icon" href="${iconUrl.replaceAll(".", "\\.")}">`, "u");
  assert.equal(iconUrl, `${PUBLIC_ORIGIN}/_niho/assets/${asset.id}.png`);
  const seoEndpoint = editor + "/seo-settings", seo = await body(await h.send(MANAGEMENT_ORIGIN, "GET", seoEndpoint), 200);
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", seoEndpoint, { expectedVersion: seo.version, settings: { ...seo.settings, favicon: iconUrl, defaultOgImage: iconUrl } }), 200);
  const publish = () => publishSite(h.send, site.siteId);
  const published = () => {
    const pointer = h.sqlite.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(site.siteId).manifest_key;
    const manifest = JSON.parse(h.objects.get(pointer));
    return { manifest, route: manifest.routes.find(({ path }) => path === "/"), cmsRoute: manifest.routes.find(({ path }) => path.startsWith("/cms/posts/")) };
  };
  assert.equal((await publish()).status, "released");
  const shared = await publishedSiteRequest(new Request(`${PUBLIC_ORIGIN}/s/favicon-site/`, { headers: { "Cache-Control": "no-cache" } }), h.env);
  assert.equal(shared.status, 200);
  const sharedHtml = await shared.text(), sharedImage = `<meta property="og:image" content="${iconUrl}">`;
  assert.match(sharedHtml, iconLink, "shared public origin");
  assert.ok(sharedHtml.includes(sharedImage));
  // CMS の汎用 route（項目の詳細）も、同じファビコンを出す。
  const cms = cmsAt(h, "favicon-site", site), { schemaRevision } = await cms.read("cms.schema.read");
  const item = await saveDraft(cms, await createDraft(cms, schemaRevision), "Favicon item", "favicon-item");
  await cms.read("cms.release.apply", await releasePlan(cms, schemaRevision, null, [item]));
  // 独自ドメインでも、同じ URL の素材として公開を許し、CSP の画像に共有の公開 origin を入れる。
  await setFixturePublicDomain(h, site, "favicon.example.test", false);
  assert.equal((await publish()).status, "released");
  const { manifest, route, cmsRoute } = published();
  assert.equal(manifest.publicBaseUrl, "https://favicon.example.test");
  const sharedImages = new RegExp(`img-src[^;]*${PUBLIC_ORIGIN.replaceAll(".", "\\.")}`, "u");
  assert.match(h.objects.get(route.artifactKey), iconLink, "custom domain");
  assert.ok(h.objects.get(route.artifactKey).includes(sharedImage));
  assert.match(route.contentSecurityPolicy, sharedImages);
  assert.ok(cmsRoute, "the CMS item route is published");
  assert.match(h.objects.get(cmsRoute.artifactKey), iconLink, "CMS route on a custom domain");
  assert.ok(h.objects.get(cmsRoute.artifactKey).includes(sharedImage));
  assert.match(cmsRoute.contentSecurityPolicy, sharedImages);
  // 許可していない origin の URL は、素材の配信パスの形でも、画面からも CLI からも保存しない（origin は共有の公開 origin と完全一致）。
  const latest = await body(await h.send(MANAGEMENT_ORIGIN, "GET", seoEndpoint), 200);
  const cliSave = `/api/edit/v2/sites/${site.siteId}/operations/site.seo.save`;
  const saveSeo = (favicon, expectedVersion, cli = false) => cli
    ? h.send(MANAGEMENT_ORIGIN, "PUT", cliSave, { expectedVersion, settings: { ...latest.settings, favicon } }, { cli: true })
    : h.send(MANAGEMENT_ORIGIN, "POST", seoEndpoint, { expectedVersion, settings: { ...latest.settings, favicon } });
  for (const favicon of ["https://evil.example/icon.png", `https://evil.example/_niho/assets/${asset.id}.png`]) {
    assert.equal((await saveSeo(favicon, latest.version)).status, 422, favicon);
    assert.equal((await saveSeo(favicon, latest.version, true)).status, 422, `cli: ${favicon}`);
  }
  // CLI（site-seo-save）も、同じ素材の URL を受ける。
  const viaCli = await body(await saveSeo(iconUrl, latest.version, true), 200);
  assert.equal(viaCli.settings.favicon, iconUrl);
  // 別の Site の素材の URL は形と origin が正しくても、この Site の素材として引けないので、公開の <link rel="icon"> と CSP に出さない。
  const other = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Other", slug: "favicon-other", locale: "ja" }), 201);
  const { asset: foreign } = await body(await assetUploader(h)(other.siteId, pngBytes(32, 32), { name: "other.png" }), 200);
  const foreignUrl = `${PUBLIC_ORIGIN}/_niho/assets/${foreign.id}.png`;
  await body(await h.send(MANAGEMENT_ORIGIN, "POST", seoEndpoint, { expectedVersion: viaCli.version,
    settings: { ...latest.settings, favicon: foreignUrl, defaultOgImage: foreignUrl } }), 200);
  assert.equal((await publish()).status, "released");
  const foreignRoutes = published();
  for (const { artifactKey } of [foreignRoutes.route, foreignRoutes.cmsRoute]) {
    const html = h.objects.get(artifactKey);
    assert.doesNotMatch(html, /<link rel="(?:icon|apple-touch-icon)"/u);
    assert.doesNotMatch(html, new RegExp(foreign.id, "u"));
  }

  const migratedUrl = "https://MEDIA.example.test:443/imported-share.jpg";
  h.objects.set(`sites/${site.siteId}/migration/legacy-assets.json`, JSON.stringify({
    formatVersion: 1, siteId: site.siteId, assets: [{ reference: { provider: "kamakura-source", id: `src_${"a".repeat(64)}` },
      url: migratedUrl, width: 1200, height: 630, altText: "共有画像" }]
  }));
  const migratedSeo = await body(await h.send(MANAGEMENT_ORIGIN, "GET", seoEndpoint), 200);
  const saveMigrated = (defaultOgImage) => h.send(MANAGEMENT_ORIGIN, "PUT", cliSave, { expectedVersion: migratedSeo.version,
    settings: { ...seo.settings, defaultOgImage } }, { cli: true });
  assert.equal((await saveMigrated("https://media.example.test/other.jpg")).status, 422);
  await body(await saveMigrated(migratedUrl), 200);
  assert.equal((await publish()).status, "released");
  const migrated = published();
  for (const { artifactKey, contentSecurityPolicy } of [migrated.route, migrated.cmsRoute]) {
    assert.ok(h.objects.get(artifactKey).includes(`<meta property="og:image" content="${migratedUrl}">`));
    assert.match(contentSecurityPolicy, /img-src[^;]*https:\/\/media\.example\.test/u);
  }
});

testWithD1("deleting a page removes only a never-published private page and its rows, and frees the path (#708)", async (t) => {
  const h = await fixture(t);
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Delete pages", slug: "delete-pages", locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`, send = (method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, api + suffix, input);
  const tryDelete = async (pageTarget) => {
    const { version } = await body(await send("GET", `/${pageTarget.pageId}`), 200);
    return send("POST", "/page-changes", { change: { action: "delete", target: pageTarget }, expectedVersion: version });
  };
  const create = async (title, path) => {
    const { page } = await pageChange(send, { action: "create", siteId: site.siteId, locale: "ja", title, path });
    return { siteId: site.siteId, pageId: page.pageId, locale: "ja" };
  };
  const count = (table, pageId) => h.sqlite.prepare(`SELECT count(*) AS count FROM ${table} WHERE site_id = ? AND page_id = ?`).get(site.siteId, pageId).count;
  // 試験ページ（一度も公開していない）: 公開状態のままでは消さない。非公開にすると消せる。
  const trial = await create("試験ページ", "/trial");
  const publicRefused = await tryDelete(trial);
  assert.equal(publicRefused.status, 400); assert.match((await publicRefused.json()).message, /先に非公開/u);
  await pageChange(send, { action: "visibility", target: trial, visibility: "private" });
  const { version: privateVersion } = await body(await send("GET", `/${trial.pageId}`), 200);
  for (const change of [
    { action: "delete", target: trial, extra: true },
    { action: "delete", target: { ...trial, extra: true } }
  ]) {
    const rejected = await send("POST", "/page-changes", { change, expectedVersion: privateVersion });
    assert.equal(rejected.status, 400, "unknown delete keys are rejected before mutation");
    assert.equal(count("managed_pages", trial.pageId), 1);
  }
  const rejectedEnvelope = await send("POST", "/page-changes", {
    change: { action: "delete", target: trial }, expectedVersion: privateVersion, extra: true
  });
  assert.equal(rejectedEnvelope.status, 400, "the delete request envelope has exact keys");
  assert.equal(count("managed_pages", trial.pageId), 1);
  const deleted = await body(await tryDelete(trial), 200);
  assert.equal(deleted.status, "applied"); assert.equal(deleted.page.pageId, trial.pageId);
  for (const table of ["managed_pages", "managed_page_versions", "managed_embed_connections"]) assert.equal(count(table, trial.pageId), 0, table);
  // 一度公開したページは、非公開にしても消さない（公開の記録は不変）。ホームも消さない。
  const published = await create("公開したページ", "/published");
  // ページ単位の公開は無い（#528）。サイトの公開で一度公開してから、非公開の下書きにしてもう一度サイトを公開する。
  await publishSite(h.send, site.siteId);
  await pageChange(send, { action: "visibility", target: published, visibility: "private" });
  await publishSite(h.send, site.siteId);
  const publishedRefused = await tryDelete(published);
  assert.equal(publishedRefused.status, 400); assert.match((await publishedRefused.json()).message, /一度公開したページは削除できません。非公開のままにしておくと、一覧では畳まれます。/u);
  assert.equal(count("managed_pages", published.pageId), 1); assert.ok(count("managed_page_publications", published.pageId) > 0);
  assert.equal((await tryDelete({ siteId: site.siteId, pageId: "home", locale: "ja" })).status, 400);
  const catalog = await body(await send("GET", "/catalog"), 200);
  assert.deepEqual(catalog.pages.map(({ path }) => path), ["/", "/published"]);
  // 消したページのパスで作り直せる。
  assert.equal((await pageChange(send, { action: "create", siteId: site.siteId, locale: "ja", title: "作り直し", path: "/trial" })).page.path, "/trial");
});

// #775: GUI の下書き保存と niho-edit の pages.save は、文書の検査に落ちた位置・理由・node を 422 で返す。
testWithD1("Managed draft saves return the path, reason and node of a document the save check rejects", async (t) => {
  const h = await fixture(t);
  const { projectId, siteId } = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Rejected page", slug: "rejected-page", locale: "ja" }), 201);
  const editor = `/api/projects/${projectId}/sites/${siteId}/editor/home`;
  const gui = (method, suffix = "", input) => h.send(MANAGEMENT_ORIGIN, method, editor + suffix, input);
  const cli = (method, operation, input) => h.send(MANAGEMENT_ORIGIN, method, `/api/edit/v1/sites/${siteId}/operations/pages.${operation}/home?locale=ja`, input, { cli: true });
  const original = await body(await gui("GET"), 200);
  const rejected = [
    [{ type: "element", id: "arrow", tag: "span", icon: "arrow-right", attrs: { "aria-hidden": "true" }, children: [] }, "", "icon requires role img and aria-label", "arrow"],
    [{ type: "element", id: "box", tag: "div", style: { base: { position: "absolute", left: "1px 2px" } }, children: [] }, ".style.base.left", "invalid value for left", "box"],
    [{ type: "element", id: "form", tag: "form", children: [{ type: "element", id: "choice", tag: "fieldset", attrs: { name: "plan" }, children: [
      { type: "element", id: "legend", tag: "legend", children: [{ type: "text", text: "プラン" }] },
      { type: "element", id: "row", tag: "div", children: [
        { type: "element", id: "radio", tag: "input", attrs: { type: "radio", name: "plan", value: "a", id: "plan-a" }, children: [] },
        { type: "element", id: "radio-label", tag: "label", attrs: { htmlFor: "plan-a" }, children: [{ type: "text", text: "A" }] }] }] }] },
    ".children[0].children", "fieldset requires one named radio group", "choice"]
  ];
  for (const [node, suffix, reason, nodeId] of rejected) {
    const document = structuredClone(original.document); document.body.push(node);
    const expected = { error: "validation_failed", path: `$.body[${document.body.length - 1}]${suffix}`, reason, nodeId };
    assert.deepEqual(await body(await gui("PUT", "/draft", { expectedVersion: original.version, document }), 422), expected);
    assert.deepEqual(await body(await cli("PUT", "save", { expectedVersion: original.version, document }), 422), expected);
  }
  assert.equal((await body(await gui("GET"), 200)).version, original.version, "nothing is saved");
});

testWithD1("a private page published only by the import saves and keeps its published version (#788)", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Imported menu", slug: "imported-menu", locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`, send = (method, suffix, input) => h.send(MANAGEMENT_ORIGIN, method, api + suffix, input);
  const { page } = await pageChange(send, { action: "create", siteId: site.siteId, locale: "ja", title: "共通のメニュー", path: "/shared-menu" });
  const target = { siteId: site.siteId, pageId: page.pageId, locale: "ja" };
  await pageChange(send, { action: "visibility", target, visibility: "private" });
  const row = () => h.sqlite.prepare("SELECT current_revision, published_revision FROM managed_pages WHERE site_id = ? AND page_id = ? AND locale = 'ja'")
    .get(site.siteId, page.pageId);
  const versionExists = (revision) => !!h.sqlite.prepare("SELECT 1 FROM managed_page_versions WHERE site_id = ? AND page_id = ? AND locale = 'ja' AND revision = ?")
    .get(site.siteId, page.pageId, revision);
  // 取込と同じ状態: 公開記録を作らずに、今の版を公開の版にする（非公開なので、サイトの公開でも公開記録はできない）。
  h.sqlite.prepare("UPDATE managed_pages SET published_revision = current_revision WHERE site_id = ? AND page_id = ? AND locale = 'ja'").run(site.siteId, page.pageId);
  const imported = row().current_revision;
  assert.equal(h.sqlite.prepare("SELECT count(*) AS count FROM managed_page_publications WHERE site_id = ? AND page_id = ?").get(site.siteId, page.pageId).count, 0);
  const operations = `/api/edit/v1/sites/${site.siteId}/operations`;
  const save = async (title) => {
    const read = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${operations}/pages.read/${page.pageId}?locale=ja`), 200);
    return body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${operations}/pages.save/${page.pageId}?locale=ja`,
      { expectedVersion: read.version, document: { ...read.document, title } }), 200);
  };
  // 公開の版を消そうとして保存ごと止まらず（503 にならず）、公開の版は残る。
  assert.equal((await save("共通のメニュー（直した）")).status, "saved");
  assert.deepEqual({ ...row() }, { current_revision: imported + 1, published_revision: imported });
  assert.ok(versionExists(imported), "the version published by the import is kept");
  // 公開していない下書きの版は、次の保存で今までどおり消える。
  assert.equal((await save("共通のメニュー（もう一度）")).status, "saved");
  assert.ok(versionExists(imported) && !versionExists(imported + 1) && versionExists(imported + 2));
});

testWithD1("imported HTML can be edited in Studio, published and pulled again", async (t) => {
  const h = await fixture(t, { cms: true });
  const site = await body(await h.send(MANAGEMENT_ORIGIN, "POST", "/api/projects", { title: "Import test", slug: "import-test", locale: "ja" }), 201);
  const api = `/api/projects/${site.projectId}/sites/${site.siteId}/editor`;
  const grant = h.sqlite.prepare("INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject) VALUES (?, ?, ?, ?, ?)");
  for (const capability of ["pages.read", "pages.edit", "pages.publish", "site.settings.read", "site.settings.write", "cms.read", "cms.edit", "cms.publish"])
    grant.run(SERVICE_CLIENT, site.projectId, site.siteId, capability, OWNER);
  const headers = { "Cf-Access-Jwt-Assertion": h.serviceToken, "X-Studio-CMS-Version": "2", "User-Agent": "niho-edit/0.1.0" };
  const client = createPageEditingApiClient({ origin: MANAGEMENT_ORIGIN, siteId: site.siteId, credentials: "omit", headers,
    fetch: (url, init) => h.fetch(url, init), preferLegacyDiscovery: true });
  class CliError extends Error {
    constructor(code, status = null, details = undefined) { super(code); this.code = code; this.status = status; this.details = details; }
  }
  const outputs = [], deps = {
    origin: MANAGEMENT_ORIGIN, siteId: site.siteId, client, CliError,
    emit: (result, _status, code) => outputs.push({ result, code }),
    apiCall: async (run) => {
      try { return await run(); }
      catch (error) { if (error instanceof EditingApiClientError) throw new CliError(error.code, error.status, error.details); throw error; }
    },
    studioOperation: async (method, name, input) => {
      const response = await h.fetch(`${MANAGEMENT_ORIGIN}/api/edit/v2/sites/${site.siteId}/operations/${name}`, { method,
        headers: { ...headers, ...(input === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
      return { status: response.status, ok: response.ok, payload: await response.json() };
    },
    parsePublicSettings(payload) {
      const { domain, origins } = payload;
      return domain && origins ? { domain: { hostname: domain.hostname, noindex: domain.noindex, version: domain.version },
        origins: { frameOrigins: origins.frameOrigins, resourceOrigins: origins.resourceOrigins, version: origins.version } } : null;
    },
    validators: { IDENTIFIER: /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u, LOCALE: /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u }
  };
  const root = await mkdtemp(join(tmpdir(), "niho-import-roundtrip-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "site"), input = join(root, "input");
  await mkdir(input);
  await writeFile(join(input, "about.html"), '<!doctype html><html><head><title>案内</title><style>:root{--brand:#123456;--border:1px solid var(--brand)}h1{color:var(--brand)}</style></head><body><h1 id="heading">案内</h1></body></html>');
  await runPull(dir, deps);
  assert.equal(outputs.at(-1).code, 0, JSON.stringify(outputs.at(-1).result));
  await runImportHtml(input, dir, { locale: "ja" }, { ...deps, uploadAsset() { throw new Error("unexpected upload"); } });
  await runPush(dir, deps);
  assert.equal(outputs.at(-1).code, 0, JSON.stringify(outputs.at(-1).result));
  const catalog = JSON.parse(await readFile(join(dir, ".niho/context.json"), "utf8"));
  const page = catalog.pages.find(({ path }) => path === "/about");
  assert.ok(page);
  const draft = await body(await h.send(MANAGEMENT_ORIGIN, "GET", `${api}/${page.pageId}?locale=ja`), 200);
  const { draft: shared } = await client.readSiteStyles();
  const edit = (document, operation) => editDocument(document, operation, {}, [], undefined, shared.styles);
  let edited = edit(draft.document, { type: "text", path: [0, 0, 0], value: "GUI で編集" });
  edited = edit(edited, { type: "style", path: [0, 0], breakpoint: "base", property: "color", value: "#123456" });
  edited = edit(edited, { type: "style", path: [0, 0], breakpoint: "base", property: "marginTop", value: "24px" });
  await body(await h.send(MANAGEMENT_ORIGIN, "PUT", `${api}/${page.pageId}/draft`, { expectedVersion: draft.version, document: edited }), 200);
  const pending = await client.readPublicationChanges();
  assert.equal((await client.publishSiteNow(pending.version)).status, "released");
  const published = await (await h.fetch(`${PUBLIC_ORIGIN}/s/import-test/about`)).text();
  assert.match(published, /GUI で編集/u);
  assert.match(published, /#123456/u);
  assert.match(published, /margin-top:24px/u);
  await runPull(dir, deps);
  assert.equal(outputs.at(-1).code, 0, JSON.stringify(outputs.at(-1).result));
  const pulled = JSON.parse(await readFile(join(dir, "pages", "ja", `${page.pageId}.json`), "utf8"));
  assert.equal(pulled.body[0].children[0].children[0].text, "GUI で編集");
  assert.equal(pulled.body[0].children[0].style.base.color, "#123456");
  assert.equal(pulled.body[0].children[0].style.base.marginTop, "24px");
});

testWithD1("CMS の数値・はい/いいえ・位置は CLI でも定義でき、公開物にはおおよその位置と非公開の位置の正確な値を出さない (#969)", async (t) => {
  const h = await fixture(t, { cms: true }), site = await cmsSite(h, "cms-measures");
  const origin = "https://draft.example.test";
  h.env.LIVE_PREVIEW_ORIGIN = origin;
  h.env.LIVE_PREVIEW_SECRET = "live-preview-test-secret-0123456789abcdef";
  const cli = async (operation, input, options = {}) => body(await h.send(MANAGEMENT_ORIGIN, "POST",
    `/api/edit/v2/sites/${site.siteId}/operations/${operation}`, { siteId: site.siteId, ...input }, { cli: true, ...options }), 200);
  // 定義の変更は `niho-edit --studio cms-schema-save` と同じ操作で行う。
  const initial = await cli("cms.schema.read", {});
  const { routeTableRevision } = await cli("cms.release.current", {});
  const nextSchema = structuredClone(initial);
  nextSchema.collections[0].fields.push(
    { fieldId: "price", key: "price", label: "料金", type: "number", unit: "円", placement: "side" },
    { fieldId: "open", key: "open", label: "予約できる", type: "boolean", placement: "side" },
    { fieldId: "place", key: "place", label: "場所", type: "location", precision: "approximate", placement: "side" },
    { fieldId: "secret", key: "secret", label: "非公開の場所", type: "location", precision: "hidden", placement: "side" });
  const { plan } = await cli("cms.schema.plan", { expectedSchemaRevision: initial.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], nextSchema, replacements: [] });
  const { result: { schemaRevision } } = await cli("cms.schema.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken });

  const exact = { lat: 35.319123, lng: 139.546987, address: "架空市見本町1-2" };
  const secret = { lat: 34.987654, lng: 138.123456, address: "架空市非公開町3" };
  const exactNumbers = /35\.319123|139\.546987|34\.987654|138\.123456|架空市非公開町/u;
  const created = await createDraft(site, schemaRevision);
  const { item: draft } = await cli("cms.items.save", { ...versioned(created),
    values: { ...values("見本の場所", "measures"), price: 85000, open: true, place: exact, secret } }, { headers: headers() });
  assert.deepEqual([draft.values.place, draft.values.secret], [exact, secret], "drafts keep the exact values");
  await publishCmsItem(site, draft);

  const released = await site.read("cms.release.current");
  assert.deepEqual(released.snapshot.items[0].values.place, { lat: 35.32, lng: 139.55, address: exact.address });
  assert.equal(released.snapshot.items[0].values.secret, null);
  const { items } = await site.read("cms.items.list", { collectionId: "posts", deleted: false });
  assert.equal(items[0].status, "published", "a rounded location is not an unpublished change");

  const page = await (await site.pub("/posts/measures")).text();
  assert.match(page, /料金: 85,000円/u);
  assert.match(page, /<p>予約できる<\/p>/u);
  assert.match(page, /架空市見本町1-2/u);
  assert.doesNotMatch(page, exactNumbers);
  // 下書きの版（項目ごとの blob）のほかに、正確な値を持つ保存物は無い。
  const publicObjects = [...h.objects].filter(([key]) => !/\/(items|localizations)\//u.test(key));
  assert.ok(publicObjects.length > 0);
  for (const [key, value] of publicObjects) assert.doesNotMatch(Buffer.from(value).toString("utf8"), exactNumbers, key);

  const endpoint = `/api/edit/v1/sites/${site.siteId}/operations/site.live-preview`;
  const issued = await body(await h.send(MANAGEMENT_ORIGIN, "POST", endpoint + ".issue", { expectedVersion: 0 }), 200);
  const url = new URL(issued.url);
  const handoff = await h.send(origin, "GET", url.pathname + "cms/posts/measures" + url.search, undefined, { auth: false });
  const cookie = handoff.headers.get("Set-Cookie").split(";", 1)[0];
  const live = await h.send(origin, "GET", new URL(handoff.headers.get("Location")).pathname, undefined, { auth: false, headers: { Cookie: cookie } });
  assert.equal(live.status, 200);
  const preview = await live.text();
  assert.match(preview, /架空市見本町1-2/u);
  assert.doesNotMatch(preview, exactNumbers, "the shared live preview is as public as the site");
});

testWithD1("一覧の読み手の絞り込みは CLI で保存でき、公開ページに条件の入力欄と値だけを出す (#969)", async (t) => {
  const f = await cmsChangedFixture(t, "cms-refine");
  const { h, site, lookup } = f;
  const initial = await site.read("cms.schema.read");
  const { routeTableRevision } = await site.read("cms.release.current");
  const nextSchema = structuredClone(initial);
  nextSchema.collections[0].fields.push(
    { fieldId: "price", key: "price", label: "料金", type: "number", unit: "円", placement: "side" },
    { fieldId: "open", key: "open", label: "予約できる", type: "boolean", placement: "side" });
  const { plan } = await site.read("cms.schema.plan", { expectedSchemaRevision: initial.schemaRevision,
    routeTableVersions: [{ locale: "ja", revision: routeTableRevision }], nextSchema, replacements: [] });
  const { result: { schemaRevision } } = await site.read("cms.schema.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken });
  const saved = [];
  for (const [index, entry] of (await site.read("cms.items.list", { collectionId: "posts", deleted: false })).items.entries()) {
    const { item } = await site.read("cms.items.read", { collectionId: "posts", itemId: entry.id });
    saved.push((await site.read("cms.items.save", { ...versioned(item), values: { ...item.values, price: 500 + index * 1000, open: index === 0 } }, { headers: headers() })).item);
  }
  await site.read("cms.release.apply", await releasePlan(site, schemaRevision, (await site.read("cms.release.current")).snapshot.releaseId, saved));
  const cli = (method, path, input) => h.send(MANAGEMENT_ORIGIN, method, `/api/edit/v1/sites/${site.siteId}${path}`, input, { cli: true });
  const snapshot = await body(await f.browser("GET", "/home"), 200);
  const element = (id, tag, children, attrs) => ({ type: "element", id, tag, ...(attrs ? { attrs } : {}), children });
  const text = (value) => [{ type: "text", text: value }];
  const document = { ...snapshot.document, body: [
    element("choice", "label", [element("choice-input", "input", [], { id: "choice-input", type: "checkbox" }), { type: "text", text: "予約できる" }], { htmlFor: "choice-input" }),
    element("min-price", "input", [], { type: "number", name: "min", "aria-label": "下限" }),
    element("status", "p", text("件数")), element("empty", "p", text("ありません。")),
    element("post-item", "article", [element("post-title", "h2", text("Placeholder"))])
  ] };
  const cmsBindings = { schemaVersion: 1, siteId: site.siteId, pageId: "home", locale: "ja", lists: [{ templateNodeId: "post-item", collectionId: "posts", limit: 100,
    refine: { statusNodeId: "status", emptyNodeId: "empty", filters: [{ fieldId: "open", inputNodeId: "choice-input" }, { fieldId: "price", minNodeId: "min-price" }] },
    fields: [{ nodeId: "post-title", fieldId: "title", target: "text" }] }] };
  await body(await f.browser("PUT", "/home/draft", { expectedVersion: snapshot.version, document, cmsBindings }), 200);
  // CLI の apply は同じ結び付けを受け付け、条件の型が合わなければ拒否する。
  const inspected = await body(await cli("GET", "/operations/pages.inspect/home?locale=ja&view=outline"), 200);
  assert.deepEqual(inspected.cmsBindings, cmsBindings);
  const write = { baseVersion: inspected.version, operationId: crypto.randomUUID(), operations: [] };
  const wrong = structuredClone(cmsBindings);
  wrong.lists[0].refine.filters[0].fieldId = "price";
  assert.deepEqual(await body(await cli("POST", "/operations/pages.apply/home?locale=ja", { ...write, cmsBindings: wrong }), 400), { error: "invalid_request" });
  await body(await cli("POST", "/operations/pages.apply/home?locale=ja", { ...write, cmsBindings }), 200);
  assert.equal((await body(await f.publishChanged(), 200)).status, "released");

  const html = await (await lookup("/")).text();
  assert.match(html, /data-nw-cms-filter-item="post-item"/u);
  assert.match(html, /data-nw-cms-filter-values="\{&quot;v&quot;:\[1,500\],&quot;s&quot;:\[\]\}"/u);
  assert.match(html, /<input[^>]*type="number"[^>]*disabled/u);
  assert.ok(html.includes(`/s/cms-refine${PUBLIC_PRESENTATION_SCRIPT}`), "the filterable list uses the hashed presentation runtime");
});
