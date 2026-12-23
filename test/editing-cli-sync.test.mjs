import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EDITING_OPERATIONS } from "@niho/web/editing-api";
import { renderPageToHtml } from "@niho/web/server";
import { canonicalJson } from "../cli/niho-edit-sync.mjs";
import { parseSiteStyles } from "../dist/site-styles.js";
import { schema, seed } from "./collection-fixtures.mjs";

const cliPath = fileURLToPath(new URL("../cli/niho-edit.mjs", import.meta.url));
const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));
const origin = "https://studio.example", siteId = fixture.siteId, locale = fixture.locale;
const HOME = `pages/${locale}/home.json`, ABOUT = `pages/${locale}/about.json`, EN_HOME = "pages/en/home.json";
const POST_2 = "cms/posts/p2.json";

/* A stateful stand-in for Studio. It runs inside the CLI process (preloaded) and keeps its state in a file, so
 * the state survives from one CLI run to the next and the test can change it between runs like another editor. */
function installFakeStudio(statePath, logPath, site) {
  // drift: 新しい版の Studio のように、成功の応答の最上位に知らないキーを足す（#701）。
  let drift = false;
  const json = (body, status = 200) => new Response(JSON.stringify(drift && status < 300 && body && typeof body === "object" && !Array.isArray(body)
    ? { ...body, servedBy: "next" } : body), { status, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    drift = state.drift === true;
    const match = new RegExp(`^/api/edit/(?:v1|v2)/sites/${site}/(capabilities|operations/(.+))$`, "u").exec(u.pathname);
    if (!match) throw new Error(`unexpected URL ${u.pathname}`);
    const operation = match[2] ?? "capabilities", method = init.method;
    const rawScript = operation.startsWith("site.scripts.") ? String(init.body ?? "") : undefined;
    const rawAsset = operation === "assets.upload" ? new Uint8Array(init.body) : undefined;
    const body = rawAsset ? { bytes: rawAsset.byteLength } : init.body && rawScript === undefined ? JSON.parse(init.body) : rawScript;
    appendFileSync(logPath, `${JSON.stringify({ method, operation, query: u.search, body })}\n`);
    const done = (response) => { writeFileSync(statePath, JSON.stringify(state)); return response; };
    const next = (prefix) => `${prefix}${++state.counter}`;
    const [name, first, second] = operation.split("/");
    if (operation === "capabilities") {
      const operations = drift ? [...state.operations.map((entry) => ({ ...entry, errors: [...entry.errors, "brand_new_error"], hint: "added later" })),
        { id: "site.future-operation", capability: "pages.read", method: "GET", path: "/sites/{siteId}/operations/site.future-operation", inputSchema: {}, resultSchema: {}, errors: [] }]
        : state.operations;
      return done(json({ apiVersion: "v1", siteId: site, operations }));
    }
    if (name === "assets.upload") return done(json({ status: "uploaded", asset: { provider: "studio-upload", id: "asset-1", siteId: site,
      kind: "image", status: "ready", name: decodeURIComponent(init.headers["X-Asset-Name"]), mimeType: init.headers["Content-Type"],
      bytes: rawAsset.byteLength, alt: "", version: "v1", updatedAt: "2026-11-20T00:00:00Z" } }));
    if (name === "pages.catalog") {
      return done(json({ version: state.catalogVersion, pages: Object.values(state.pages).map((page) => ({ siteId: site, pageId: page.document.pageId, locale: page.document.locale,
        title: page.document.title, path: page.path, kind: "page", visibility: "public", published: page.published ?? true })) }));
    }
    if (name === "pages.change-prepare") {
      if (body.expectedVersion !== state.catalogVersion) return done(json({ error: "version_conflict" }, 409));
      const plan = { expectedVersion: body.expectedVersion, operationId: body.operationId, change: body.change,
        confirmationToken: `page-plan-${body.operationId}`, domain: u.origin,
        impact: { after: `${u.origin}${body.change.path}`, linkedFrom: [], navigation: [], notes: [] } };
      state.page_plans[body.operationId] = plan;
      return done(json({ status: "prepared", plan }));
    }
    if (name === "pages.change-apply") {
      const previous = state.page_operations[body.operationId];
      if (previous) return done(json({ status: "applied", operationId: body.operationId, page: previous }));
      if (body.expectedVersion !== state.catalogVersion) return done(json({ error: "version_conflict" }, 409));
      const change = body.change, pageId = state.faults.opaquePageIds ? "page-opaque" : change.path === "/" ? "home" : change.path.replace(/^\//u, "").replace(/[^A-Za-z0-9_-]/gu, "-");
      const document = { ...structuredClone(Object.values(state.pages)[0].document), siteId: site, pageId, locale: change.locale, title: change.title, revision: 1 };
      state.pages[`${change.locale}/${pageId}`] = { version: next("page-v"), path: change.path, document };
      const page = { siteId: site, pageId, locale: change.locale, title: change.title, path: change.path, kind: "page", visibility: "public", published: false };
      state.page_operations[body.operationId] = page;
      state.catalogVersion = next("catalog-v");
      if (state.faults.dropNextPageCreate) {
        state.faults.dropNextPageCreate = false;
        done(null);
        throw new TypeError("fetch failed");
      }
      return done(json({ status: "applied", operationId: body.operationId, page }));
    }
    if (name === "pages.read" || name === "pages.save") {
      const key = `${u.searchParams.get("locale")}/${first}`, page = state.pages[key];
      if (!page) return done(json({ error: "not_found" }, 404));
      if (name === "pages.read") return done(json({ document: page.document, version: page.version }));
      if (body.expectedVersion !== page.version) return done(json({ error: "version_conflict" }, 409));
      if (state.faults.rejectPageSave) return done(json({ error: "validation_failed", ...state.faults.rejectPageSave }, 422));
      page.document = { ...body.document, revision: body.document.revision + 1 };
      page.version = next("page-v");
      return done(json({ status: "saved", version: page.version, document: page.document }));
    }
    if (name === "cms.schema") return done(json({ collections: state.collections }));
    if (name === "cms.list") {
      return done(json({ collectionId: first, items: Object.values(state.items[first] ?? {}).map(({ version, values, ...summary }) => drift ? { ...summary, thumbnailUrl: "/thumb.webp" } : summary) }));
    }
    if (name === "cms.read") return done(json({ item: state.items[first][second] }));
    if (name === "cms.save") {
      const item = state.items[first][second];
      if (state.operations_seen[body.operationId]) return done(json({ status: "saved", item }));
      if (body.expectedVersion !== item.version) return done(json({ error: "version_conflict", current: item }, 409));
      item.values = body.values;
      item.version = next("item-v");
      state.operations_seen[body.operationId] = true;
      if (state.faults.dropNextCmsSave) {
        state.faults.dropNextCmsSave = false;
        done(null);
        throw new TypeError("fetch failed");
      }
      return done(json({ status: "saved", item }));
    }
    if (name === "site.seo.read") return done(json({ settings: drift ? { ...state.seo, newSetting: true } : state.seo, version: state.policyVersion }));
    if (name === "site.seo.save") {
      if (state.faults.rejectSeo) return done(json({ error: "seo_rejected", reason: "説明文が長すぎます。", path: "description", traceId: "x" }, 422));
      if (body.expectedVersion !== state.policyVersion) return done(json({ error: "conflict" }, 409));
      state.seo = body.settings;
      state.policyVersion = next("policy-v");
      return done(json({ settings: state.seo, version: state.policyVersion }));
    }
    if (name === "site.redirects.read") return done(json({ redirects: drift ? state.redirects.map((entry) => ({ ...entry, note: "added later" })) : state.redirects, version: state.redirectVersion }));
    if (name === "site.redirects.save") {
      if (body.expectedVersion !== state.redirectVersion) return done(json({ error: "conflict" }, 409));
      state.redirects = body.redirects;
      state.redirectVersion = next("redirect-v");
      return done(json({ redirects: state.redirects, version: state.redirectVersion }));
    }
    const publicSettings = () => ({ domain: { ...state.domain, version: state.domainVersion }, origins: { ...state.origins, version: state.policyVersion },
      ...(state.forms ? { forms: { ...state.forms, version: state.policyVersion } } : {}),
      ...(state.map ? { map: { ...state.map, version: state.policyVersion } } : {}) });
    if (name === "site.public.read") return done(json(publicSettings()));
    if (name === "site.public.save") {
      if (body.domain && body.domain.version !== state.domainVersion) return done(json({ error: "conflict", part: "domain" }, 409));
      if (body.origins && body.origins.version !== state.policyVersion) return done(json({ error: "conflict", part: "origins" }, 409));
      if (body.forms && body.forms.version !== state.policyVersion) return done(json({ error: "conflict", part: "forms" }, 409));
      if (body.forms) { state.forms = { notifyEmails: body.forms.notifyEmails }; if (!body.origins) state.policyVersion = next("policy-v"); }
      if (body.map) { const { version: _version, ...map } = body.map; state.map = map; if (!body.origins && !body.forms) state.policyVersion = next("policy-v"); }
      if (body.domain) { state.domain = { hostname: body.domain.hostname,
        pathPrefix: body.domain.pathPrefix ?? (body.domain.hostname === state.domain.hostname ? state.domain.pathPrefix ?? "" : ""),
        noindex: body.domain.noindex }; state.domainVersion = next("domain-v"); }
      if (body.origins) {
        state.origins = { ...state.origins, ...body.origins };
        delete state.origins.version;
        state.policyVersion = next("policy-v");
      }
      return done(json(publicSettings()));
    }
    if (name === "site.styles.read") {
      return done(json({ draft: state.styles, published: { version: "published-1", styles: {} } }));
    }
    if (name === "site.styles.edit") {
      if (body.expectedVersion !== state.styles.version) return done(json({ error: "version_conflict" }, 409));
      const styles = structuredClone(state.styles.styles);
      styles.tokens = { ...(styles.tokens ?? {}) };
      let scripts = state.styles.styles.scripts;
      let componentLibrary = state.styles.componentLibrary;
      for (const edit of body.edits) {
        if (edit.type === "delete" && state.usedTokens.includes(edit.name)) return done(json({ status: "referenced", usages: [{ kind: "page", id: "home", locale: "ja-JP" }] }));
        if (edit.type === "delete") delete styles.tokens[edit.name];
        else if (edit.type === "componentLibrary") componentLibrary = { ...edit.value, revision: (componentLibrary?.revision ?? 0) + 1 };
        else if (edit.type === "keyframes") styles.keyframes = edit.value;
        else if (edit.type === "rename" && edit.styleKind === "keyframes") {
          styles.keyframes ??= {};
          styles.keyframes[edit.to] = styles.keyframes[edit.from];
          delete styles.keyframes[edit.from];
        } else if (edit.type === "scripts") scripts = edit.value;
        else styles.tokens[edit.name] = edit.value;
      }
      if (state.faults.opaquePageIds && (scripts ?? []).some((script) => (script.pages ?? []).some((id) => !Object.keys(state.pages).some((key) => key.endsWith(`/${id}`)))))
        return done(json({ error: "validation_failed" }, 422));
      state.styles = { version: next("styles-v"), styles: { ...styles, ...(scripts?.length ? { scripts } : {}) }, ...(componentLibrary ? { componentLibrary } : {}) };
      return done(json({ status: "saved", ...state.styles }));
    }
    if (name === "site.scripts.read") {
      if (state.faults.forbidScriptRead) return done(json({ error: "forbidden" }, 403));
      const source = state.scripts?.[first];
      return done(source === undefined ? json({ error: "not_found" }, 404)
        : new Response(source, { headers: { "Content-Type": "text/javascript; charset=utf-8" } }));
    }
    if (name === "site.scripts.upload") {
      const bytes = new TextEncoder().encode(body);
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (value) => value.toString(16).padStart(2, "0")).join("");
      (state.scripts ??= {})[digest] = body;
      return done(json({ sha256: digest, bytes: bytes.byteLength }));
    }
    if (name === "site.breakpoints.read") return done(json(state.breakpoints ?? { settings: { base: { name: "PC", previewWidth: 1360 }, breakpoints: [] }, version: "breakpoints-1" }));
    if (name === "site.breakpoints.save") {
      if (body.expectedVersion !== (state.breakpoints?.version ?? "breakpoints-1")) return done(json({ error: "version_conflict" }, 409));
      state.breakpoints = { settings: body.settings, version: next("breakpoints-v") };
      return done(json({ status: "saved", version: state.breakpoints.version }));
    }
    throw new Error(`unexpected operation ${operation}`);
  };
}

function initialServer() {
  const page = (pageId, pageLocale, title, path) => ({ version: `${pageId}-${pageLocale}-v0`, path,
    document: { ...structuredClone(fixture), pageId, locale: pageLocale, title } });
  const content = seed();
  return {
    counter: 0, faults: {}, operations_seen: {}, page_operations: {}, page_plans: {}, catalogVersion: "catalog-1", usedTokens: ["brand"],
    operations: EDITING_OPERATIONS.filter(({ id }) => id.startsWith("site.styles.") || ["pages.change-prepare", "pages.change-apply"].includes(id)),
    pages: { [`${locale}/home`]: page("home", locale, fixture.title, "/"), [`${locale}/about`]: page("about", locale, "About", "/about"), "en/home": page("home", "en", "Home", "/en") },
    collections: schema().collections,
    items: Object.fromEntries(Object.entries(content).map(([id, items]) => [id, Object.fromEntries(items)])),
    seo: { siteName: "Example", description: "Description", defaultOgImage: "/og.png", verificationTags: [], organization: null, robotsPolicy: "index", ga4MeasurementId: null },
    redirects: [{ locale: "ja", fromPath: "/old", toPath: "/about" }], redirectVersion: "redirect-v0",
    domain: { hostname: null, noindex: false }, domainVersion: "domain-v0",
    origins: { frameOrigins: [], resourceOrigins: [] }, policyVersion: "policy-v0",
    styles: { version: "styles-v0", styles: { tokens: { brand: { type: "color", value: "#195640" } } } }
  };
}

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), "niho-edit-sync-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const statePath = join(root, "server.json"), logPath = join(root, "requests.jsonl"), preload = join(root, "preload.mjs");
  writeFileSync(statePath, JSON.stringify(initialServer()));
  writeFileSync(logPath, "");
  writeFileSync(preload, `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";\n(${installFakeStudio.toString()})(${JSON.stringify(statePath)}, ${JSON.stringify(logPath)}, ${JSON.stringify(siteId)});\n`);
  const site = join(root, "site");
  const workspaceApi = {
    root, site,
    path: (relative) => join(site, ...relative.split("/")),
    async run(args, { studio = true, token = "fixture-token" } = {}) {
      return new Promise((resolve, reject) => {
        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"].includes(key)));
        env.NIHO_EDIT_TOKEN = token;
        const child = spawn(process.execPath, ["--import", pathToFileURL(preload).href, cliPath, ...(studio ? ["--studio"] : []), "--origin", origin, "--site", siteId, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "", stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
        child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
        child.once("error", reject);
        child.once("close", (exitCode) => {
          let result = null;
          try { result = JSON.parse(stdout).result; } catch { /* some failures print nothing parseable */ }
          resolve({ exitCode, stdout, stderr, result });
        });
      });
    },
    server: () => JSON.parse(readFileSync(statePath, "utf8")),
    changeServer(change) { const state = JSON.parse(readFileSync(statePath, "utf8")); change(state); writeFileSync(statePath, JSON.stringify(state)); },
    requests: () => readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    clearRequests: () => writeFileSync(logPath, ""),
    readJson: async (relative) => JSON.parse(await readFile(workspaceApi.path(relative), "utf8")),
    writeJson: (relative, value, indent = 2) => writeFile(workspaceApi.path(relative), `${JSON.stringify(value, null, indent)}\n`),
    state: () => workspaceApi.readJson(".niho/state.json")
  };
  return workspaceApi;
}
async function pulled(t) {
  const ws = await workspace(t);
  const pull = await ws.run(["pull", ws.site]);
  assert.equal(pull.exitCode, 0, pull.stdout + pull.stderr);
  ws.clearRequests();
  return ws;
}

test("pull writes every resource and the state, and refuses a directory it does not own", async (t) => {
  const ws = await workspace(t);
  const pull = await ws.run(["pull", ws.site]);
  assert.equal(pull.exitCode, 0, pull.stdout + pull.stderr);
  const cmsFiles = Object.values(ws.server().items).reduce((sum, items) => sum + Object.keys(items).length, 0);
  assert.equal(pull.result.counts.written, 3 + cmsFiles + 4);
  assert.deepEqual(pull.result.conflicts, []);

  const homeText = await readFile(ws.path(HOME), "utf8");
  assert.equal(homeText, canonicalJson(fixture));
  assert.ok(homeText.startsWith('{\n  "body": ['), "keys are sorted and indented by 2 spaces");
  assert.deepEqual(await ws.readJson("site/seo.json"), ws.server().seo);
  assert.deepEqual(await ws.readJson("site/redirects.json"), ws.server().redirects);
  assert.deepEqual(await ws.readJson("site/public.json"), { domain: { hostname: null, pathPrefix: "", noindex: false }, origins: { frameOrigins: [], resourceOrigins: [] } });
  assert.deepEqual(await ws.readJson("site/styles.json"), ws.server().styles.styles);
  assert.deepEqual(await ws.readJson(POST_2), ws.server().items.posts.p2.values);
  assert.equal(JSON.stringify(await ws.readJson("site/seo.json")).includes("version"), false, "versions stay out of the edited files");

  const state = await ws.state();
  assert.equal(state.formatVersion, 1);
  assert.equal(state.origin, origin);
  assert.equal(state.siteId, siteId);
  assert.deepEqual(state.files[HOME], { kind: "page", pageId: "home", locale, version: "home-ja-JP-v0", hash: state.files[HOME].hash });
  assert.equal(state.files["site/seo.json"].version, "policy-v0");
  assert.equal(state.files["site/public.json"].versions.origins, "policy-v0");
  assert.equal(state.files[POST_2].version, ws.server().items.posts.p2.version);
  const context = await ws.readJson(".niho/context.json");
  assert.ok(context.publicPaths.includes("/about"));

  // Pulling again changes nothing.
  const again = await ws.run(["pull", ws.site]);
  assert.equal(again.exitCode, 0);
  assert.equal(again.result.counts.written, 0);

  const occupied = join(ws.root, "occupied");
  await mkdir(occupied);
  await writeFile(join(occupied, "notes.txt"), "mine");
  const refused = await ws.run(["pull", occupied]);
  assert.equal(refused.exitCode, 1);
  assert.equal(refused.result.error, "sync_dir_not_empty");

  const otherState = { ...state, siteId: "other" };
  await ws.writeJson(".niho/state.json", otherState);
  const other = await ws.run(["pull", ws.site]);
  assert.equal(other.result.error, "sync_dir_other_site");
  await ws.writeJson(".niho/state.json", { ...state, files: { "../../outside.json": state.files[HOME] } });
  assert.equal((await ws.run(["pull", ws.site])).result.error, "sync_state_invalid");
});

test("the three commands require --studio", async (t) => {
  const ws = await workspace(t);
  for (const command of ["pull", "check", "push"]) {
    const result = await ws.run([command, ws.site], { studio: false });
    assert.equal(result.exitCode, 1);
    assert.equal(result.result.error, "invalid_arguments");
  }
  assert.deepEqual(ws.requests(), []);
});

test("push saves only the changed page, writes the server result back, and ignores formatting-only edits", async (t) => {
  const ws = await pulled(t);
  const home = await ws.readJson(HOME);
  home.title = "新しいタイトル";
  await ws.writeJson(HOME, home);
  await ws.writeJson(ABOUT, await ws.readJson(ABOUT), 4);   // same content, other indent

  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 0, push.stdout + push.stderr);
  assert.deepEqual(push.result.saved, [HOME]);
  assert.deepEqual(push.result.conflicts, []);
  const saves = ws.requests().filter(({ operation }) => operation.startsWith("pages.save"));
  assert.equal(saves.length, 1);
  assert.equal(saves[0].method, "PUT");
  assert.equal(saves[0].body.expectedVersion, "home-ja-JP-v0");
  assert.equal(saves[0].body.document.title, "新しいタイトル");

  const saved = ws.server().pages[`${locale}/home`];
  assert.equal(saved.document.revision, fixture.revision + 1);
  assert.equal(await readFile(ws.path(HOME), "utf8"), canonicalJson(saved.document), "the file now holds the saved document");
  const state = await ws.state();
  assert.equal(state.files[HOME].version, saved.version);
  assert.equal(state.files[ABOUT].version, "about-ja-JP-v0");

  ws.clearRequests();
  const second = await ws.run(["push", ws.site]);
  assert.equal(second.exitCode, 0);
  assert.deepEqual(second.result.saved, []);
  assert.deepEqual(ws.requests(), []);
});

test("push reports a conflicting file without writing it and keeps saving the others", async (t) => {
  const ws = await pulled(t);
  const home = await ws.readJson(HOME), about = await ws.readJson(ABOUT);
  home.title = "自分の変更 home";
  about.title = "自分の変更 about";
  await ws.writeJson(HOME, home);
  await ws.writeJson(ABOUT, about);
  ws.changeServer((server) => {
    const page = server.pages[`${locale}/about`];
    page.document.title = "他の人の変更";
    page.version = "about-other-v1";
  });
  const localAbout = await readFile(ws.path(ABOUT), "utf8");

  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 1);
  assert.deepEqual(push.result.saved, [HOME]);
  assert.deepEqual(push.result.conflicts.map(({ path, reason }) => ({ path, reason })), [{ path: ABOUT, reason: "version_conflict" }]);
  assert.match(push.result.hint, /pull し直/u);
  assert.equal(await readFile(ws.path(ABOUT), "utf8"), localAbout, "the conflicting file is left as it was");
  assert.equal(ws.server().pages[`${locale}/about`].document.title, "他の人の変更", "the other editor's change is not overwritten");
  assert.equal(ws.server().pages[`${locale}/home`].document.title, "自分の変更 home");
  assert.equal((await ws.state()).files[ABOUT].version, "about-ja-JP-v0");
});

test("pull keeps local edits, reports a conflict when both sides changed, and takes unrelated server changes", async (t) => {
  const ws = await pulled(t);
  const about = await ws.readJson(ABOUT), enHome = await ws.readJson(EN_HOME);
  about.title = "ローカルの About";
  enHome.title = "Local home";
  await ws.writeJson(ABOUT, about);
  await ws.writeJson(EN_HOME, enHome);
  ws.changeServer((server) => {
    server.pages[`${locale}/about`].document.title = "サーバーの About";
    server.pages[`${locale}/about`].version = "about-server-v1";
    server.pages[`${locale}/home`].document.title = "サーバーの Home";
    server.pages[`${locale}/home`].version = "home-server-v1";
  });
  const localAbout = await readFile(ws.path(ABOUT), "utf8");

  const pull = await ws.run(["pull", ws.site]);
  assert.equal(pull.exitCode, 1);
  assert.deepEqual(pull.result.conflicts, [{ path: ABOUT, reason: "server_changed" }]);
  assert.deepEqual(pull.result.kept, [EN_HOME]);
  assert.deepEqual(pull.result.written, [HOME]);
  assert.match(pull.result.hint, /消してから pull し直/u);
  assert.equal(await readFile(ws.path(ABOUT), "utf8"), localAbout);
  assert.equal((await ws.readJson(HOME)).title, "サーバーの Home");
  assert.equal((await ws.readJson(EN_HOME)).title, "Local home");
  assert.equal((await ws.state()).files[ABOUT].version, "about-ja-JP-v0", "the base of the conflicting file does not move");

  // Dropping the local change and pulling again takes the server's file.
  await rm(ws.path(ABOUT));
  const retry = await ws.run(["pull", ws.site]);
  assert.equal(retry.exitCode, 0, retry.stdout);
  assert.equal((await ws.readJson(ABOUT)).title, "サーバーの About");
});

test("push creates a new page and still skips new CMS items and local deletions", async (t) => {
  const ws = await pulled(t);
  await ws.writeJson(`pages/${locale}/fresh.json`, { ...fixture, pageId: "fresh" });
  await ws.writeJson("cms/posts/brand-new.json", { title: "新しい" });
  await rm(ws.path(ABOUT));
  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 0, push.stdout);
  assert.deepEqual(push.result.saved, [`pages/${locale}/fresh.json`]);
  assert.deepEqual(push.result.skipped.map(({ path, reason }) => ({ path, reason })), [
    { path: "cms/posts/brand-new.json", reason: "new-file" },
    { path: ABOUT, reason: "deleted-locally" }
  ]);
  assert.match(push.result.skipped.find(({ path }) => path.endsWith("brand-new.json")).hint, /cms-create/u);
  assert.ok(ws.requests().some(({ operation }) => operation === "pages.change-apply"));
});

test("a CMS push retried after a lost response reuses the operation ID", async (t) => {
  const ws = await pulled(t);
  const values = await ws.readJson(POST_2);
  values.summary = "更新した説明";
  await ws.writeJson(POST_2, values);
  ws.changeServer((server) => { server.faults.dropNextCmsSave = true; });

  const first = await ws.run(["push", ws.site]);
  assert.equal(first.exitCode, 1);
  assert.deepEqual(first.result.invalid.map(({ path, reason }) => ({ path, reason })), [{ path: POST_2, reason: "transport_error" }]);
  const pending = (await ws.state()).files[POST_2].pendingOperationId;
  assert.match(pending, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);

  const second = await ws.run(["push", ws.site]);
  assert.equal(second.exitCode, 0, second.stdout);
  assert.deepEqual(second.result.saved, [POST_2]);
  const saves = ws.requests().filter(({ operation }) => operation.startsWith("cms.save"));
  assert.equal(saves.length, 2);
  assert.equal(saves[0].body.operationId, pending);
  assert.equal(saves[1].body.operationId, pending);
  assert.equal(saves[1].body.expectedVersion, saves[0].body.expectedVersion);
  const entry = (await ws.state()).files[POST_2];
  assert.equal(entry.pendingOperationId, undefined);
  assert.equal(entry.version, ws.server().items.posts.p2.version);
  assert.equal(ws.server().items.posts.p2.values.summary, "更新した説明");
});

test("push saves seo first and gives the shared version to the origins that follow", async (t) => {
  const ws = await pulled(t);
  const seo = await ws.readJson("site/seo.json"), settings = await ws.readJson("site/public.json");
  seo.description = "新しい説明";
  settings.origins.frameOrigins = ["https://frame.example"];
  await ws.writeJson("site/seo.json", seo);
  await ws.writeJson("site/public.json", settings);

  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 0, push.stdout);
  assert.deepEqual(push.result.saved, ["site/seo.json", "site/public.json"]);
  const saves = ws.requests().filter(({ operation }) => operation.startsWith("site.") && operation.endsWith(".save"));
  assert.deepEqual(saves.map(({ operation }) => operation), ["site.seo.save", "site.public.save"]);
  assert.equal(saves[0].body.expectedVersion, "policy-v0");
  assert.deepEqual(Object.keys(saves[1].body), ["origins"], "only the part that changed is sent");
  assert.equal(saves[1].body.origins.version, "policy-v1", "the origins use the version the SEO save returned");
  assert.deepEqual(saves[1].body.origins.frameOrigins, ["https://frame.example"]);
  const server = ws.server();
  assert.equal(server.seo.description, "新しい説明");
  assert.deepEqual(server.origins.frameOrigins, ["https://frame.example"]);
  const state = await ws.state();
  assert.equal(state.files["site/seo.json"].version, server.policyVersion);
  assert.equal(state.files["site/public.json"].versions.origins, server.policyVersion);

  // The domain part alone is sent with its own version.
  settings.domain = { hostname: "www.example.test", noindex: true };
  await ws.writeJson("site/public.json", settings);
  ws.clearRequests();
  const domain = await ws.run(["push", ws.site]);
  assert.equal(domain.exitCode, 0, domain.stdout);
  const body = ws.requests().find(({ operation }) => operation === "site.public.save").body;
  assert.deepEqual(Object.keys(body), ["domain"]);
  assert.equal(body.domain.version, "domain-v0");

  // A conflicting SEO change is reported and the base does not move.
  seo.description = "また変える";
  await ws.writeJson("site/seo.json", seo);
  ws.changeServer((changed) => { changed.policyVersion = "policy-other"; });
  const conflict = await ws.run(["push", ws.site]);
  assert.equal(conflict.exitCode, 1);
  assert.deepEqual(conflict.result.conflicts.map(({ path }) => path), ["site/seo.json"]);
});

test("script and connect origins round-trip through public settings", async (t) => {
  const ws = await workspace(t);
  ws.changeServer((server) => { server.origins.scriptOrigins = []; server.origins.connectOrigins = []; });
  const pull = await ws.run(["pull", ws.site]);
  assert.equal(pull.exitCode, 0, pull.stdout);
  const settings = await ws.readJson("site/public.json");
  settings.origins.scriptOrigins = ["https://scripts.example.test"];
  settings.origins.connectOrigins = ["https://api.example.test"];
  await ws.writeJson("site/public.json", settings);
  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 0, push.stdout);
  assert.deepEqual(ws.server().origins, settings.origins);
  assert.equal((await ws.run(["check", ws.site])).result?.error, undefined);
});

test("form notify emails from a Studio that returns them pull, check and push like the other public parts", async (t) => {
  const ws = await workspace(t);
  ws.changeServer((server) => { server.forms = { notifyEmails: [] }; });
  const pull = await ws.run(["pull", ws.site]);
  assert.equal(pull.exitCode, 0, pull.stdout);
  const settings = await ws.readJson("site/public.json");
  assert.deepEqual(settings.forms, { notifyEmails: [] });
  const state = await ws.state();
  assert.deepEqual(Object.keys(state.files["site/public.json"].versions).sort(), ["domain", "forms", "origins"]);
  const check = await ws.run(["check", ws.site, "--all"]);
  assert.notEqual(check.result?.error, "sync_state_invalid", check.stdout);
  settings.forms.notifyEmails = ["owner@example.test"];
  await ws.writeJson("site/public.json", settings);
  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 0, push.stdout);
  const body = ws.requests().find(({ operation }) => operation === "site.public.save").body;
  assert.deepEqual(Object.keys(body), ["forms"]);
  assert.deepEqual(body.forms, { notifyEmails: ["owner@example.test"], version: "policy-v0" });
  assert.deepEqual(ws.server().forms, { notifyEmails: ["owner@example.test"] });
  assert.equal((await ws.run(["check", ws.site])).result?.error, undefined, "the state written after the push stays readable");
});

test("the map tile source from a Studio that returns it pulls, checks and pushes like the other public parts", async (t) => {
  const ws = await workspace(t);
  ws.changeServer((server) => { server.map = { tileUrl: null, attribution: null, attributionUrl: null }; });
  const pull = await ws.run(["pull", ws.site]);
  assert.equal(pull.exitCode, 0, pull.stdout);
  const settings = await ws.readJson("site/public.json");
  assert.deepEqual(settings.map, { tileUrl: null, attribution: null, attributionUrl: null });
  settings.map = { tileUrl: "https://tiles.example.test/{z}/{x}/{y}.png", attribution: "架空の地図", attributionUrl: null };
  await ws.writeJson("site/public.json", settings);
  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 0, push.stdout);
  const body = ws.requests().find(({ operation }) => operation === "site.public.save").body;
  assert.deepEqual(Object.keys(body), ["map"]);
  assert.deepEqual(body.map, { ...settings.map, version: "policy-v0" });
  assert.deepEqual(ws.server().map, settings.map);
  assert.equal((await ws.run(["check", ws.site])).result?.error, undefined, "the state written after the push stays readable");
});

test("push turns style changes into edits and reports a version conflict or a referenced delete", async (t) => {
  const ws = await pulled(t);
  const styles = await ws.readJson("site/styles.json");
  styles.tokens.brand = { type: "color", value: "#000000" };
  styles.tokens.accent = { type: "color", value: "#ff0000" };
  await ws.writeJson("site/styles.json", styles);

  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 0, push.stdout);
  assert.deepEqual(push.result.saved, ["site/styles.json"]);
  const edit = ws.requests().find(({ operation }) => operation === "site.styles.edit");
  assert.equal(edit.body.expectedVersion, "styles-v0");
  assert.deepEqual([...edit.body.edits].sort((a, b) => a.name.localeCompare(b.name)), [
    { type: "set", styleKind: "token", name: "accent", value: { type: "color", value: "#ff0000" } },
    { type: "set", styleKind: "token", name: "brand", value: { type: "color", value: "#000000" } }
  ]);
  assert.equal((await ws.state()).files["site/styles.json"].version, ws.server().styles.version);

  const used = await ws.readJson("site/styles.json");
  delete used.tokens.brand;
  await ws.writeJson("site/styles.json", used);
  const referenced = await ws.run(["push", ws.site]);
  assert.equal(referenced.exitCode, 1);
  assert.equal(referenced.result.invalid[0].reason, "referenced");
  assert.deepEqual(referenced.result.invalid[0].usages, [{ kind: "page", id: "home", locale: "ja-JP" }]);

  ws.changeServer((server) => { server.styles = { version: "styles-other", styles: { tokens: { brand: { type: "color", value: "#123456" } } } }; });
  ws.clearRequests();
  const conflict = await ws.run(["push", ws.site]);
  assert.equal(conflict.exitCode, 1);
  assert.deepEqual(conflict.result.conflicts.map(({ path }) => path), ["site/styles.json"]);
  assert.equal(ws.requests().some(({ operation }) => operation === "site.styles.edit"), false);
});

test("push creates a new page with catalog CAS, records the operation before applying, then saves its document", async (t) => {
  const ws = await pulled(t), path = "pages/ja-JP/contact.json";
  const document = { ...structuredClone(fixture), pageId: "contact", title: "Contact" };
  await mkdir(join(ws.site, "pages", "ja-JP"), { recursive: true });
  await ws.writeJson(path, document);
  const context = await ws.readJson(".niho/context.json");
  context.pages.push({ pageId: "contact", locale: "ja-JP", path: "/contact" });
  context.publicPaths.push("/contact");
  await ws.writeJson(".niho/context.json", context);

  const pushed = await ws.run(["push", ws.site]);
  assert.equal(pushed.exitCode, 0, pushed.stdout + pushed.stderr);
  assert.deepEqual(pushed.result.saved, [path]);
  assert.deepEqual(ws.requests().map(({ operation }) => operation.split("/")[0]),
    ["pages.catalog", "pages.change-prepare", "pages.change-apply", "pages.read", "pages.save"]);
  const prepare = ws.requests().find(({ operation }) => operation === "pages.change-prepare"), apply = ws.requests().find(({ operation }) => operation === "pages.change-apply");
  assert.equal(prepare.body.expectedVersion, "catalog-1");
  assert.match(prepare.body.operationId, /^[0-9a-f-]{36}$/u);
  assert.equal(apply.body.operationId, prepare.body.operationId);
  assert.equal(ws.server().pages["ja-JP/contact"].document.body[0].id, fixture.body[0].id);
  const state = await ws.state();
  assert.equal(state.pendingPageCreates, undefined);
  assert.equal(state.files[path].version, ws.server().pages["ja-JP/contact"].version);
});

test("import-html replaces only the untouched unpublished home and pushes its styles first", async (t) => {
  const ws = await workspace(t);
  ws.changeServer((server) => {
    const home = server.pages[`${locale}/home`];
    home.document = { schemaVersion: 1, siteId, pageId: "home", locale, revision: 1, title: "Home", tokens: {},
      body: [{ type: "element", id: "main", tag: "main", children: [{ type: "element", id: "heading", tag: "h1", children: [{ type: "text", text: "Home" }] }] }] };
    home.published = false;
    delete server.pages[`${locale}/about`]; delete server.pages["en/home"];
  });
  const pull = await ws.run(["pull", ws.site]); assert.equal(pull.exitCode, 0, pull.stdout + pull.stderr);
  const input = join(ws.root, "html"); await mkdir(input);
  await writeFile(join(input, "index.html"), '<!doctype html><html><head><title>Welcome</title><style>:root{--brand:#123456}h1{color:var(--brand)}</style></head><body><h1>Welcome</h1><img src="photo.png" alt="Photo"><script type="module">document.body.dataset.ready="yes"</script></body></html>');
  await writeFile(join(input, "photo.png"), Buffer.from([1, 2, 3]));
  const imported = await ws.run(["import-html", input, "--out", ws.site, "--locale", locale]);
  assert.equal(imported.exitCode, 0, imported.stdout + imported.stderr);
  assert.equal((await ws.readJson(HOME)).title, "Welcome");
  assert.equal(ws.requests().filter(({ operation }) => operation === "assets.upload").length, 1);
  ws.clearRequests();
  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 0, push.stdout + push.stderr);
  const requests = ws.requests();
  assert.ok(requests.findIndex(({ operation }) => operation === "site.styles.edit") < requests.findIndex(({ operation }) => operation.startsWith("pages.save")));
  assert.equal((await ws.readJson(".niho/context.json")).pendingImportedPages, undefined);
  const repeated = await ws.run(["import-html", input, "--out", ws.site, "--locale", locale]);
  assert.equal(repeated.exitCode, 1, repeated.stdout + repeated.stderr);
});

test("new pages are created before page-scoped scripts and use the server's page ID", async (t) => {
  const ws = await pulled(t), path = "pages/ja-JP/contact.json", scriptPath = "site/scripts/contact-import.js";
  ws.changeServer((server) => { server.faults.opaquePageIds = true; });
  await ws.writeJson(path, { ...structuredClone(fixture), pageId: "contact", title: "Contact" });
  const context = await ws.readJson(".niho/context.json");
  context.pages.push({ pageId: "contact", locale: "ja-JP", path: "/contact" });
  await ws.writeJson(".niho/context.json", context);
  const source = "document.body.dataset.ready = 'yes';\n", sha256 = createHash("sha256").update(source).digest("hex");
  await mkdir(join(ws.site, "site", "scripts"), { recursive: true });
  await writeFile(ws.path(scriptPath), source);
  const styles = await ws.readJson("site/styles.json");
  await ws.writeJson("site/styles.json", { ...styles, scripts: [{ name: "contact-import", sha256, bytes: Buffer.byteLength(source), pages: ["contact"] }] });
  ws.clearRequests();
  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 0, push.stdout + push.stderr);
  const requests = ws.requests(), create = requests.findIndex(({ operation }) => operation === "pages.change-apply");
  const saveStyles = requests.findIndex(({ operation }) => operation === "site.styles.edit");
  const savePage = requests.findIndex(({ operation }) => operation.startsWith("pages.save"));
  assert.ok(create >= 0 && create < saveStyles && saveStyles < savePage);
  assert.deepEqual(ws.server().styles.styles.scripts[0].pages, ["page-opaque"]);
  assert.equal((await ws.readJson("pages/ja-JP/page-opaque.json")).pageId, "page-opaque");
  assert.ok((await ws.readJson(".niho/context.json")).pages.some(({ pageId }) => pageId === "page-opaque"));
  await assert.rejects(readFile(ws.path(path)));
});

test("pending imported breakpoints are saved with a version check before page changes", async (t) => {
  const ws = await pulled(t), context = await ws.readJson(".niho/context.json");
  context.pendingBreakpointSettings = { base: { name: "Mobile", previewWidth: 375 }, breakpoints: [{ name: "PC", minWidth: 900, previewWidth: 1280 }] };
  await ws.writeJson(".niho/context.json", context);
  const home = await ws.readJson(HOME); home.title = "Changed"; await ws.writeJson(HOME, home);
  ws.clearRequests();
  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 0, push.stdout + push.stderr);
  const requests = ws.requests();
  assert.ok(requests.findIndex(({ operation }) => operation === "site.breakpoints.save") < requests.findIndex(({ operation }) => operation.startsWith("pages.save")));
  assert.deepEqual(ws.server().breakpoints.settings, context.pendingBreakpointSettings);
  assert.equal((await ws.readJson(".niho/context.json")).pendingBreakpointSettings, undefined);

  const next = await ws.readJson(".niho/context.json");
  next.pendingBreakpointSettings = context.pendingBreakpointSettings;
  next.breakpointSettings.version = "stale";
  await ws.writeJson(".niho/context.json", next);
  home.title = "Changed again"; await ws.writeJson(HOME, home);
  // A different requested setting makes the stale version observable.
  next.pendingBreakpointSettings = { base: { name: "PC", previewWidth: 1280 }, breakpoints: [] };
  await ws.writeJson(".niho/context.json", next);
  ws.clearRequests();
  const conflict = await ws.run(["push", ws.site]);
  assert.equal(conflict.exitCode, 1);
  assert.equal(conflict.result.conflicts[0].reason, "breakpoint_version_conflict");
  assert.equal(ws.requests().some(({ operation }) => operation.startsWith("pages.save")), false);
});

test("push retries a page create with the recorded operation ID after losing the apply response", async (t) => {
  const ws = await pulled(t), path = "pages/ja-JP/retry.json";
  await mkdir(join(ws.site, "pages", "ja-JP"), { recursive: true });
  await ws.writeJson(path, { ...structuredClone(fixture), pageId: "retry", title: "Retry" });
  const context = await ws.readJson(".niho/context.json");
  context.pages.push({ pageId: "retry", locale: "ja-JP", path: "/retry" });
  await ws.writeJson(".niho/context.json", context);
  ws.changeServer((server) => { server.faults.dropNextPageCreate = true; });

  const lost = await ws.run(["push", ws.site]);
  assert.equal(lost.exitCode, 1, lost.stdout + lost.stderr);
  assert.equal(lost.result.invalid[0].reason, "transport_error");
  const pending = (await ws.state()).pendingPageCreates[path];
  assert.match(pending.operationId, /^[0-9a-f-]{36}$/u);
  assert.equal(pending.plan.operationId, pending.operationId);
  assert.ok(ws.server().pages["ja-JP/retry"], "the server applied the request before the response was lost");

  ws.clearRequests();
  const retried = await ws.run(["push", ws.site]);
  assert.equal(retried.exitCode, 0, retried.stdout + retried.stderr);
  const apply = ws.requests().find(({ operation }) => operation === "pages.change-apply");
  assert.equal(apply.body.operationId, pending.operationId);
  assert.equal((await ws.state()).pendingPageCreates, undefined);
  assert.deepEqual(retried.result.saved, [path]);
});

test("pull and push retain structured keyframes and infer a keyframe rename", async (t) => {
  const ws = await pulled(t);
  const path = "site/styles.json", styles = await ws.readJson(path);
  const pulse = { frames: [
    { at: [0], declarations: { opacity: "0" } },
    { at: [100], declarations: { opacity: "1" } }
  ] };
  styles.keyframes = { pulse };
  await ws.writeJson(path, styles);

  const created = await ws.run(["push", ws.site]);
  assert.equal(created.exitCode, 0, created.stdout + created.stderr);
  assert.deepEqual(created.result.saved, [path]);
  assert.deepEqual(ws.requests().find(({ operation }) => operation === "site.styles.edit").body.edits,
    [{ type: "keyframes", value: { pulse } }]);
  assert.deepEqual(ws.server().styles.styles.keyframes, { pulse });
  assert.deepEqual((await ws.readJson(path)).keyframes, { pulse });

  ws.clearRequests();
  const renamed = await ws.readJson(path);
  renamed.keyframes = { heartbeat: renamed.keyframes.pulse };
  await ws.writeJson(path, renamed);
  const pushedRename = await ws.run(["push", ws.site]);
  assert.equal(pushedRename.exitCode, 0, pushedRename.stdout + pushedRename.stderr);
  assert.deepEqual(ws.requests().find(({ operation }) => operation === "site.styles.edit").body.edits,
    [{ type: "rename", styleKind: "keyframes", from: "pulse", to: "heartbeat" }]);
  assert.deepEqual(ws.server().styles.styles.keyframes, { heartbeat: pulse });

  ws.clearRequests();
  const pulledAgain = await ws.run(["pull", ws.site]);
  assert.equal(pulledAgain.exitCode, 0, pulledAgain.stdout + pulledAgain.stderr);
  assert.deepEqual((await ws.readJson(path)).keyframes, { heartbeat: pulse });
});

test("pull and push round-trip the component library with existing site styles", async (t) => {
  const ws = await pulled(t);
  const path = "site/styles.json", old = await ws.readJson(path);
  const library = { schemaVersion: 1, siteId, revision: 1, tokens: {}, components: [{
    id: "section-heading", name: "セクション見出し", version: 1, kind: "section",
    root: { type: "element", id: "heading", tag: "h2", children: [{ type: "text", text: "見出し" }] },
    props: { label: { label: "見出し", node: "heading", field: "text" } }
  }] };
  await ws.writeJson(path, { ...old, componentLibrary: library });
  const home = await ws.readJson(HOME);
  home.body.push({ type: "instance", id: "section-title", component: "section-heading", props: { label: "日本語ラベル" } });
  await ws.writeJson(HOME, home);
  const output = join(ws.root, "html"), check = await ws.run(["check", ws.site, "--html", output]);
  assert.equal(check.exitCode, 0, check.stdout + check.stderr);
  assert.match(await readFile(join(output, locale, "home.html"), "utf8"), /<h2[^>]*>日本語ラベル<\/h2>/u);
  const first = await ws.run(["push", ws.site]);
  assert.equal(first.exitCode, 0, first.stdout);
  assert.deepEqual(first.result.saved, [path, HOME]);
  const writes = ws.requests().filter(({ method }) => method === "PUT");
  assert.deepEqual(writes.map(({ operation }) => operation.split("/")[0]), ["site.styles.edit", "pages.save"]);
  assert.deepEqual(ws.requests().find(({ operation }) => operation === "site.styles.edit").body.edits, [{ type: "componentLibrary", value: library }]);
  assert.deepEqual((await ws.readJson(path)).componentLibrary, library);
  assert.deepEqual(ws.server().styles.componentLibrary, library);

  ws.clearRequests();
  // A styles file without the optional field must keep the server's library.
  await ws.writeJson(path, { ...old, tokens: { brand: { type: "color", value: "#112233" } } });
  const second = await ws.run(["push", ws.site]);
  assert.equal(second.exitCode, 0, second.stdout);
  assert.deepEqual(ws.requests().find(({ operation }) => operation === "site.styles.edit").body.edits,
    [{ type: "set", styleKind: "token", name: "brand", value: { type: "color", value: "#112233" } }]);
  assert.deepEqual((await ws.readJson(path)).componentLibrary, library);
  await ws.run(["pull", ws.site]);
  assert.deepEqual((await ws.readJson(path)).componentLibrary, library);
});

test("pull and push synchronize JavaScript before the versioned styles save and reject symlinks", async (t) => {
  const ws = await workspace(t);
  const original = "\uFEFFdocument.body.dataset.ready = 'yes';\n";
  const originalSha = createHash("sha256").update(original).digest("hex");
  ws.changeServer((server) => {
    server.scripts = { [originalSha]: original };
    server.styles.styles.scripts = [{ name: "enhance", sha256: originalSha, bytes: Buffer.byteLength(original), pages: ["home"] }];
  });
  const pull = await ws.run(["pull", ws.site]);
  assert.equal(pull.exitCode, 0, pull.stdout + pull.stderr);
  const scriptPath = "site/scripts/enhance.js";
  assert.equal(await readFile(ws.path(scriptPath), "utf8"), original);
  assert.equal((await ws.state()).files[scriptPath].sha256, originalSha);

  const changed = "document.body.dataset.ready = 'changed';\n";
  const changedSha = createHash("sha256").update(changed).digest("hex");
  await writeFile(ws.path(scriptPath), changed);
  ws.clearRequests();
  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 0, push.stdout + push.stderr);
  assert.deepEqual(push.result.saved, ["site/styles.json", scriptPath]);
  const requests = ws.requests(), upload = requests.findIndex(({ operation }) => operation === "site.scripts.upload");
  const styles = requests.findIndex(({ operation }) => operation === "site.styles.edit");
  assert.ok(upload >= 0 && upload < styles, "the immutable source is registered before styles points at it");
  assert.equal(requests[upload].body, changed);
  assert.equal(ws.server().styles.styles.scripts[0].sha256, changedSha);
  assert.equal((await ws.readJson("site/styles.json")).scripts[0].sha256, changedSha);
  assert.equal((await ws.state()).files[scriptPath].sha256, changedSha);

  const outside = join(ws.root, "outside.js");
  await writeFile(outside, "throw new Error('outside');\n");
  await rm(ws.path(scriptPath));
  await symlink(outside, ws.path(scriptPath));
  const refused = await ws.run(["push", ws.site]);
  assert.equal(refused.exitCode, 1);
  assert.equal(refused.result.error, "sync_path_symlink");
});

test("pull skips JavaScript the account cannot read, warns, and keeps the rest of the pull", async (t) => {
  const ws = await workspace(t);
  const source = "document.body.dataset.ready = 'yes';\n";
  const sha256 = createHash("sha256").update(source).digest("hex");
  ws.changeServer((server) => {
    server.scripts = { [sha256]: source };
    server.styles.styles.scripts = [{ name: "enhance", sha256, bytes: Buffer.byteLength(source) }];
    server.faults.forbidScriptRead = true;
  });
  const scriptPath = "site/scripts/enhance.js";
  const forbidden = await ws.run(["pull", ws.site]);
  assert.equal(forbidden.exitCode, 0, forbidden.stdout + forbidden.stderr);
  assert.deepEqual(forbidden.result.warnings.map(({ path, code }) => ({ path, code })), [{ path: scriptPath, code: "script_forbidden" }]);
  assert.ok(forbidden.result.written.includes("site/seo.json"), "ほかのファイルは取得する");
  await assert.rejects(readFile(ws.path(scriptPath), "utf8"));
  assert.equal((await ws.state()).files[scriptPath], undefined);

  // owner として取得した .js は、読めない pull で消さない。
  ws.changeServer((server) => { server.faults.forbidScriptRead = false; });
  assert.equal((await ws.run(["pull", ws.site])).exitCode, 0);
  assert.equal(await readFile(ws.path(scriptPath), "utf8"), source);
  ws.changeServer((server) => { server.faults.forbidScriptRead = true; server.seo.description = "サーバーで変えた説明"; server.policyVersion = "policy-changed"; });
  const again = await ws.run(["pull", ws.site]);
  assert.equal(again.exitCode, 0, again.stdout + again.stderr);
  assert.deepEqual(again.result.removed, []);
  assert.ok(again.result.written.includes("site/seo.json"));
  assert.equal(await readFile(ws.path(scriptPath), "utf8"), source);
  assert.equal((await ws.state()).files[scriptPath].sha256, sha256);
});

test("check validates locally, warns about large pages, and renders reference HTML", async (t) => {
  const ws = await pulled(t);
  const about = await ws.readJson(ABOUT);
  delete about.body;
  await ws.writeJson(ABOUT, about);
  const home = await ws.readJson(HOME);
  home.body[0].children.push(
    { type: "element", id: "dead", tag: "a", attrs: { href: "/no-such-page" }, children: [{ type: "text", text: "リンク" }] },
    { type: "component", id: "booking", block: "booking-panel", props: { title: "予約" } },
    { type: "element", id: "padding", tag: "p", children: [{ type: "text", text: "あ".repeat(70_000) }] }
  );
  await ws.writeJson(HOME, home);
  const seo = await ws.readJson("site/seo.json");
  seo.robotsPolicy = "everything";
  await ws.writeJson("site/seo.json", seo);

  const output = join(ws.root, "html");
  const check = await ws.run(["check", ws.site, "--html", output]);
  assert.equal(check.exitCode, 1, check.stdout + check.stderr);
  assert.deepEqual(ws.requests(), [], "check never talks to the server");
  const files = Object.fromEntries(check.result.files.map((entry) => [entry.file, entry]));
  assert.deepEqual(files[ABOUT].errors.map(({ code }) => code), ["invalid_document"]);
  assert.deepEqual(files["site/seo.json"].errors.map(({ code }) => code), ["invalid_seo"]);
  assert.ok(files[HOME].warnings.some(({ code }) => code === "page_too_large"));
  assert.ok(files[HOME].warnings.some(({ code }) => code === "broken-internal-link"), "the HTML SEO check runs on the rendered page");
  assert.equal(files[HOME].errors.length, 0);
  const rendered = await readFile(join(output, locale, "home.html"), "utf8");
  assert.match(rendered, /data-nw-block="booking-panel"/u);
  assert.match(rendered, /<h1/u);
  // 公開ページと同じ描画の関数で描く。以前の PageRenderer（公開用の parser で読み直す）と同じ本文になる。
  const placeholders = { "booking-panel": { props: { title: { type: "string" } }, component: () => null } };
  const siteStyles = parseSiteStyles(await ws.readJson("site/styles.json"));
  assert.ok(rendered.includes(`<body>${renderPageToHtml(home, placeholders, { siteStyles })}</body>`));
  assert.equal(check.result.html.length, 1);
  await assert.rejects(readFile(join(output, locale, "about.html")), "a page with errors is not rendered");

  // Only changed files are checked unless --all is given.
  await ws.writeJson(ABOUT, { ...fixture, pageId: "about" });
  await ws.writeJson("site/seo.json", ws.server().seo);
  await ws.writeJson(HOME, fixture);
  const clean = await ws.run(["check", ws.site]);
  assert.equal(clean.exitCode, 0, clean.stdout);
  assert.equal(clean.result.checked, 1);
  const all = await ws.run(["check", ws.site, "--all"]);
  assert.equal(all.result.checked, Object.keys((await ws.state()).files).length);
});

test("check rejects a wrong identity and a page that references a missing component", async (t) => {
  const ws = await pulled(t);
  const about = await ws.readJson(ABOUT);
  about.pageId = "home";
  await ws.writeJson(ABOUT, about);
  const home = await ws.readJson(HOME);
  home.body.push({ type: "instance", id: "shared", component: "missing-component" });
  await ws.writeJson(HOME, home);
  const output = join(ws.root, "html");
  const check = await ws.run(["check", ws.site, "--html", output]);
  const files = Object.fromEntries(check.result.files.map((entry) => [entry.file, entry]));
  assert.deepEqual(files[ABOUT].errors.map(({ code }) => code), ["identity_mismatch"]);
  assert.deepEqual(files[HOME].errors.map(({ code }) => code), ["invalid_document"]);
  assert.equal(check.exitCode, 1);

  // Push does not send a file that fails the same check.
  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 1);
  assert.deepEqual(push.result.invalid.map(({ path, reason }) => ({ path, reason })),
    [ABOUT, HOME].map((path) => ({ path, reason: "check_failed" })));
  assert.equal(ws.requests().some(({ operation }) => operation.startsWith("pages.save")), false);
});

test("pull reads a newer Studio's added keys and operations, and push reports an unknown error code with its reason", async (t) => {
  const ws = await workspace(t);
  ws.changeServer((state) => { state.drift = true; });
  const pull = await ws.run(["pull", ws.site]);
  assert.equal(pull.exitCode, 0, pull.stdout + pull.stderr);
  assert.deepEqual(await ws.readJson("site/seo.json"), ws.server().seo, "知らない設定のキーは書かない");
  assert.deepEqual(await ws.readJson("site/redirects.json"), ws.server().redirects);
  assert.deepEqual(await ws.readJson(POST_2), ws.server().items.posts.p2.values);

  ws.changeServer((state) => { state.faults.rejectSeo = true; });
  await ws.writeJson("site/seo.json", { ...ws.server().seo, description: "Changed" });
  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 1);
  assert.deepEqual(push.result.invalid, [{ path: "site/seo.json", reason: "seo_rejected", status: 422, detail: "説明文が長すぎます。", at: "description" }]);
});

// #775: 保存の検査（parsePageDocument）で拒否される文書を、check が先に path と reason 付きで報告する。
const saveRejectedNodes = {
  icon: { type: "element", id: "arrow", tag: "span", icon: "arrow-right", attrs: { "aria-hidden": "true" }, children: [] },
  grammar: { type: "element", id: "box", tag: "div", style: { base: { position: "absolute", left: "1px 2px" } }, children: [] },
  fieldset: { type: "element", id: "form", tag: "form", children: [{ type: "element", id: "choice", tag: "fieldset", attrs: { name: "plan" }, children: [
    { type: "element", id: "legend", tag: "legend", children: [{ type: "text", text: "プラン" }] },
    { type: "element", id: "row", tag: "div", children: [
      { type: "element", id: "radio", tag: "input", attrs: { type: "radio", name: "plan", value: "a", id: "plan-a" }, children: [] },
      { type: "element", id: "radio-label", tag: "label", attrs: { htmlFor: "plan-a" }, children: [{ type: "text", text: "A" }] }] }] }] }
};
test("check and push report the save check's path and reason for a page the save would reject", async (t) => {
  const ws = await pulled(t);
  const home = await ws.readJson(HOME), about = await ws.readJson(ABOUT), english = await ws.readJson(EN_HOME);
  home.body[0].children.push(saveRejectedNodes.icon);
  about.body.push(saveRejectedNodes.grammar);
  english.body.push(saveRejectedNodes.fieldset);
  await ws.writeJson(HOME, home);
  await ws.writeJson(ABOUT, about);
  await ws.writeJson(EN_HOME, english);
  const expected = {
    [HOME]: { path: `$.body[0].children[${home.body[0].children.length - 1}]`, reason: "icon requires role img and aria-label", nodeId: "arrow" },
    [ABOUT]: { path: `$.body[${about.body.length - 1}].style.base.left`, reason: "invalid value for left", nodeId: "box" },
    [EN_HOME]: { path: `$.body[${english.body.length - 1}].children[0].children`, reason: "fieldset requires one named radio group", nodeId: "choice" }
  };
  const errorOf = ({ path, reason, nodeId }) => ({ code: "invalid_document", message: `${path}: ${reason}`, path, reason, nodeId });

  const check = await ws.run(["check", ws.site]);
  assert.equal(check.exitCode, 1, check.stdout + check.stderr);
  assert.equal(check.result.errors, 3);
  const files = Object.fromEntries(check.result.files.map((entry) => [entry.file, entry.errors]));
  for (const [file, problem] of Object.entries(expected)) assert.deepEqual(files[file], [errorOf(problem)], file);

  // push は同じ検査で送らず、同じ path と reason を invalid に出す。
  const push = await ws.run(["push", ws.site]);
  assert.equal(push.exitCode, 1);
  assert.deepEqual(Object.fromEntries(push.result.invalid.map(({ path, reason, errors }) => [path, { reason, errors }])),
    Object.fromEntries(Object.entries(expected).map(([file, problem]) => [file, { reason: "check_failed", errors: [errorOf(problem)] }])));
  assert.equal(ws.requests().some(({ operation }) => operation.startsWith("pages.save")), false);

  // 手元の検査を通っても保存が拒否したら、保存が返した path と reason をそのファイルの invalid に出す。
  await ws.writeJson(HOME, { ...fixture, title: "Changed" });
  await ws.writeJson(ABOUT, { ...fixture, pageId: "about", title: "About" });
  await ws.writeJson(EN_HOME, { ...fixture, locale: "en", title: "Home" });
  ws.changeServer((state) => { state.faults.rejectPageSave = { path: "$.body[0].children[0]", reason: "unregistered block", nodeId: "heading" }; });
  const rejected = await ws.run(["push", ws.site]);
  assert.equal(rejected.exitCode, 1, rejected.stdout + rejected.stderr);
  assert.deepEqual(rejected.result.invalid, [{ path: HOME, reason: "validation_failed", status: 422,
    errors: [errorOf({ path: "$.body[0].children[0]", reason: "unregistered block", nodeId: "heading" })] }]);
});

test("a synced legacy public snapshot omitting pathPrefix preserves the remote scope and settles the explicit value", async (t) => {
  const ws = await workspace(t);
  ws.changeServer((server) => { server.domain = { hostname: "docs.example.test", pathPrefix: "/guides", noindex: true }; });
  assert.equal((await ws.run(["pull", ws.site])).exitCode, 0);
  const settings = await ws.readJson("site/public.json");
  assert.equal(settings.domain.pathPrefix, "/guides");
  delete settings.domain.pathPrefix;
  settings.domain.noindex = false;
  await ws.writeJson("site/public.json", settings);
  const result = await ws.run(["push", ws.site]);
  assert.equal(result.exitCode, 0, result.stdout);
  assert.equal(ws.server().domain.pathPrefix, "/guides");
  assert.equal((await ws.readJson("site/public.json")).domain.pathPrefix, "/guides");
  assert.equal((await ws.run(["check", ws.site])).result?.error, undefined);
});
