import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { editDocumentById } from "@niho/web/editor-model";
import { EDITING_OPERATIONS, withPageCmsBindingsCapability, withPageNodeNameCapability } from "@niho/web/editing-api";

const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));
const command = fileURLToPath(new URL("../cli/niho-edit.mjs", import.meta.url));
const origin = "https://site.example", siteId = fixture.siteId, pageId = fixture.pageId, locale = fixture.locale;
const playwrightAvailable = (() => { try { import.meta.resolve("playwright"); return true; } catch { return false; } })();

function run(args, { status = 200, result, expectedMethod, expectedUrl, expectedBody, stdin, stdinIsTTY = false, assertInputBeforeTimeout = false,
  accessClientId = null, accessClientSecret = null, env = {}, token = "fixture-token", expectedAccessToken = token,
  location = null, studio = false, operationKey = null } = {}) {
  const timeoutGuard = assertInputBeforeTimeout ? `let stdinEnded = false;
    process.stdin.once("end", () => { stdinEnded = true; });
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => { if (!stdinEnded) throw new Error("timeout started before stdin completed"); return originalTimeout(ms); };
  ` : "";
  const stdinTty = stdinIsTTY ? 'Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });\n' : "";
  const source = `${timeoutGuard}${stdinTty}globalThis.fetch = async (url, init) => {
    if (String(url) !== ${JSON.stringify(expectedUrl)}) throw new Error("unexpected URL");
    if (init.method !== ${JSON.stringify(expectedMethod)}) throw new Error("unexpected method");
    if (init.redirect !== "manual" || init.credentials !== "omit") throw new Error("unsafe API fetch defaults");
    const headers = new Headers(init.headers);
    if (headers.get("User-Agent") !== "niho-edit/0.1.0") throw new Error("missing CLI user agent");
    if (headers.get("Authorization") !== ${JSON.stringify(studio ? null : "Bearer fixture-token")}) throw new Error("missing authorization");
    if (headers.get("cf-access-token") !== ${JSON.stringify(studio && !accessClientId ? expectedAccessToken : null)}) throw new Error("unexpected Access token");
    if (headers.get("X-Studio-CMS-Version") !== ${JSON.stringify(studio ? "2" : null)}) throw new Error("unexpected CMS version");
    if (headers.get("X-Studio-Operation-Key") !== ${JSON.stringify(operationKey)}) throw new Error("unexpected operation key");
    if (headers.get("CF-Access-Client-Id") !== ${JSON.stringify(accessClientId)} || headers.get("CF-Access-Client-Secret") !== ${JSON.stringify(accessClientSecret)}) throw new Error("unexpected Access credentials");
    const body = init.body ? JSON.parse(init.body) : null;
    if (JSON.stringify(body) !== ${JSON.stringify(JSON.stringify(expectedBody ?? null))}) throw new Error("unexpected body");
    return new Response(${JSON.stringify(JSON.stringify(result ?? {}))}, { status: ${status}, headers: { "Content-Type": "application/json", ...${JSON.stringify(location ? { Location: location } : {})} } });
  };`;
  const preload = `data:text/javascript,${encodeURIComponent(source)}`;
  return new Promise((resolve, reject) => {
    const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"].includes(key)));
    if (token === null) delete childEnv.NIHO_EDIT_TOKEN;
    else childEnv.NIHO_EDIT_TOKEN = token;
    Object.assign(childEnv, env);
    const child = spawn(process.execPath, ["--import", preload, command, "--origin", origin, "--site", siteId, ...args], {
      env: childEnv, stdio: ["pipe", "pipe", "pipe"]
    });
    child.stdin.end(stdin ?? "");
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
}

async function runSequence(args, requests, { env = {}, token = "fixture-token", stdin = "", studio = false } = {}) {
  const source = [
    "const expected = " + JSON.stringify(requests) + "; let index = 0;",
    "globalThis.fetch = async (url, init) => {",
    "  const request = expected[index++];",
    "  if (!request || String(url) !== request.url || init.method !== request.method) throw new Error('unexpected request');",
    "  if (init.redirect !== 'manual' || init.credentials !== 'omit') throw new Error('unsafe API fetch defaults');",
    "  const headers = new Headers(init.headers);",
    "  if (headers.get('User-Agent') !== 'niho-edit/0.1.0') throw new Error('missing CLI user agent');",
    "  if (headers.get('Authorization') !== " + JSON.stringify(studio ? null : "Bearer fixture-token") + ") throw new Error('unexpected authorization');",
    "  if (headers.get('cf-access-token') !== " + JSON.stringify(studio ? "fixture-token" : null) + ") throw new Error('unexpected Access token');",
    "  if (headers.get('X-Studio-CMS-Version') !== " + JSON.stringify(studio ? "2" : null) + ") throw new Error('unexpected Studio CMS version');",
    "  if (init.body && JSON.stringify(JSON.parse(init.body)) !== JSON.stringify(request.body ?? null)) throw new Error('unexpected request body');",
    "  return new Response(JSON.stringify(request.result ?? {}), { status: request.status ?? 200, headers: { 'Content-Type': 'application/json' } });",
    "};",
    "process.on('beforeExit', () => { if (index !== expected.length) throw new Error('not all expected requests were made'); });"
  ].join("\n");
  const tempDir = await mkdtemp(join(tmpdir(), "niho-edit-sequence-"));
  const preloadFile = join(tempDir, "preload.mjs");
  await writeFile(preloadFile, source);
  try {
    return await new Promise((resolve, reject) => {
    const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"].includes(key)));
    if (token === null) delete childEnv.NIHO_EDIT_TOKEN;
    else childEnv.NIHO_EDIT_TOKEN = token;
    Object.assign(childEnv, env);
    const child = spawn(process.execPath, ["--import", pathToFileURL(preloadFile).href, command, "--origin", origin, "--site", siteId, ...args], {
      env: childEnv, stdio: ["pipe", "pipe", "pipe"]
    });
    child.stdin.end(stdin);
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function runUpload(args, { uploadUrl, expectedBytes, asset, name = "sea.png", trustedUploadOrigin = origin, accessClientId = null, accessClientSecret = null }) {
  const source = `let calls = 0;
    globalThis.fetch = async (url, init) => {
      calls++;
      if (calls === 1) {
        if (String(url) !== ${JSON.stringify(`${origin}/api/edit/v1/sites/${siteId}/operations/assets.upload-intent`)} || init.method !== "POST") throw new Error("unexpected intent request");
        const headers = new Headers(init.headers);
        if (headers.get("User-Agent") !== "niho-edit/0.1.0") throw new Error("missing CLI user agent");
        if (headers.get("Authorization") !== "Bearer fixture-token") throw new Error("missing editing token");
        if (headers.get("CF-Access-Client-Id") !== ${JSON.stringify(accessClientId)} || headers.get("CF-Access-Client-Secret") !== ${JSON.stringify(accessClientSecret)}) throw new Error("missing API Access credentials");
        const body = JSON.parse(init.body);
        if (JSON.stringify(body) !== ${JSON.stringify(JSON.stringify({ name, mimeType: "image/png", bytes: expectedBytes.length, folderId: null, provider: "kamakura-upload" }))}) throw new Error("invalid upload metadata");
        return new Response(JSON.stringify({ uploadUrl: ${JSON.stringify(uploadUrl)}, uploadToken: "short-lived", assetId: ${JSON.stringify(asset.id)} }), { status: 201, headers: { "Content-Type": "application/json" } });
      }
      if (calls !== 2 || String(url) !== ${JSON.stringify(uploadUrl)} || init.method !== "PUT" || init.credentials !== "omit" || init.redirect !== "error") throw new Error("unexpected upload PUT");
      const headers = new Headers(init.headers);
      if (headers.get("User-Agent") !== "niho-edit/0.1.0") throw new Error("missing CLI user agent");
      if (headers.get("Authorization") !== "Bearer short-lived" || headers.get("Content-Type") !== "image/png") throw new Error("unsafe upload headers");
      const sameOriginAccess = new URL(${JSON.stringify(uploadUrl)}).origin === ${JSON.stringify(origin)};
      if (headers.get("CF-Access-Client-Id") !== (sameOriginAccess ? ${JSON.stringify(accessClientId)} : null)
        || headers.get("CF-Access-Client-Secret") !== (sameOriginAccess ? ${JSON.stringify(accessClientSecret)} : null)) throw new Error("Access credentials crossed origins");
      if (!Buffer.from(init.body).equals(Buffer.from(${JSON.stringify(Buffer.from(expectedBytes).toString("base64"))}, "base64"))) throw new Error("upload bytes differ");
      return new Response(JSON.stringify({ asset: ${JSON.stringify(asset)} }), { status: 201, headers: { "Content-Type": "application/json" } });
    };
    process.on("beforeExit", () => { if (calls !== ${new URL(uploadUrl).origin === origin || new URL(uploadUrl).origin === trustedUploadOrigin ? 2 : 1}) throw new Error("unexpected upload request count"); });`;
  const preload = `data:text/javascript,${encodeURIComponent(source)}`;
  return new Promise((resolve, reject) => {
    const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"].includes(key)));
    childEnv.NIHO_EDIT_TOKEN = "fixture-token";
    if (accessClientId !== null) childEnv.CF_ACCESS_CLIENT_ID = accessClientId;
    if (accessClientSecret !== null) childEnv.CF_ACCESS_CLIENT_SECRET = accessClientSecret;
    const child = spawn(process.execPath, ["--import", preload, command, "--origin", origin, "--site", siteId, ...args], {
      env: { ...childEnv, NIHO_EDIT_UPLOAD_ORIGIN: trustedUploadOrigin }, stdio: ["pipe", "pipe", "pipe"]
    });
    child.stdin.end("");
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
}

test("niho-edit reads a page over the host API without Studio or a browser", async () => {
  const path = `/api/edit/v1/sites/${siteId}/operations/pages.read/${pageId}?locale=${encodeURIComponent(locale)}`;
  const result = await run(["read", pageId, "--locale", locale], {
    expectedMethod: "GET", expectedUrl: `${origin}${path}`, result: { document: fixture, version: "v1" }
  });
  assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
  assert.deepEqual(JSON.parse(result.stdout), { document: fixture, version: "v1" });
  assert.deepEqual(EDITING_OPERATIONS.filter(({ id }) => !id.startsWith("localization.")).map(({ id }) => id), ["pages.inspect", "pages.read", "pages.history", "pages.history-read", "pages.save", "pages.apply", "pages.preview-intent", "pages.release-plan", "pages.release", "pages.restore", "pages.release-set-plan", "pages.release-set", "pages.release-set-status", "pages.catalog", "site.publication-changes", "site.publication-history", "site.publication-rollback", "site.publish", "site.publication-preview", "pages.change", "pages.change-prepare", "pages.change-apply",
    "cms.schema", "cms.list", "cms.read", "cms.create", "cms.save", "cms.publish-plan", "cms.publish", "cms.publish-now", "cms.operation-status", "site.breakpoints.read", "site.breakpoints.save",
    "site.live-preview.read", "site.live-preview.issue", "site.live-preview.disable",
    "site.styles.read", "site.styles.edit", "site.styles.publish",
    "assets.list", "assets.usages", "assets.resolve", "assets.update", "assets.upload-intent", "assets.delete", "assets.restore"]);
});

test("niho-edit --studio reuses the cloudflared token cache for localization requests", async () => {
  const accessToken = `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.fixture`;
  const binDir = await mkdtemp(join(tmpdir(), "niho-edit-cloudflared-"));
  const stub = join(binDir, "cloudflared");
  await writeFile(stub, [
    "#!/bin/sh",
    `[ "$1" = access ] && [ "$2" = token ] && [ "$3" = --app ] && [ "$4" = ${origin} ] || exit 90`,
    "[ -z \"${CLOUDFLARE_API_TOKEN:-}\" ] || exit 91",
    "[ -z \"${CLOUDFLARE_API_KEY:-}\" ] || exit 92",
    "[ -z \"${STUDIO_SMOKE_ACCESS_CLIENT_ID:-}\" ] || exit 93",
    "[ -z \"${STUDIO_SMOKE_ACCESS_CLIENT_SECRET:-}\" ] || exit 94",
    `printf '%s\\n' '${accessToken}'`
  ].join("\n"), { mode: 0o755 });
  try {
    const itemKey = Buffer.from("cms:posts:item_example").toString("base64url");
    const result = await run(["--studio", "localization-items-read", itemKey], {
      token: null, expectedAccessToken: accessToken, studio: true,
      expectedMethod: "POST", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.localization.items.read`,
      expectedBody: { siteId, itemKey }, result: { status: "not_found" },
      env: { PATH: `${binDir}:${process.env.PATH ?? ""}`, CLOUDFLARE_API_TOKEN: "not-forwarded", CLOUDFLARE_API_KEY: "not-forwarded",
        STUDIO_SMOKE_ACCESS_CLIENT_ID: "not-forwarded", STUDIO_SMOKE_ACCESS_CLIENT_SECRET: "not-forwarded" }
    });
    assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
    assert.deepEqual(JSON.parse(result.stdout).result, { status: "not_found" });
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(accessToken, "u"));
  } finally {
    await rm(binDir, { recursive: true, force: true });
  }
});

test("niho-edit --studio requires an interactive login when the cached token is expired", async () => {
  const expiredToken = `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify({ exp: 1 })).toString("base64url")}.fixture`;
  const binDir = await mkdtemp(join(tmpdir(), "niho-edit-cloudflared-expired-"));
  const stub = join(binDir, "cloudflared");
  await writeFile(stub, [
    "#!/bin/sh",
    `[ "$1" = access ] && [ "$2" = token ] && [ "$3" = --app ] && [ "$4" = ${origin} ] || exit 90`,
    `printf '%s\\n' '${expiredToken}'`
  ].join("\n"), { mode: 0o755 });
  try {
    const result = await run(["--studio", "site-seo-read"], {
      token: null, expectedAccessToken: null, studio: true,
      env: { PATH: `${binDir}:${process.env.PATH ?? ""}` }
    });
    assert.equal(result.exitCode, 1);
    assert.equal(JSON.parse(result.stdout).result.error, "cloudflared_login_required");
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(expiredToken, "u"));
  } finally {
    await rm(binDir, { recursive: true, force: true });
  }
});

test("niho-edit --studio suppresses the Access JWT during interactive login", async () => {
  const accessToken = `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.fixture`;
  const binDir = await mkdtemp(join(tmpdir(), "niho-edit-cloudflared-login-"));
  const stub = join(binDir, "cloudflared");
  const marker = join(binDir, "login-complete");
  await writeFile(stub, [
    "#!/bin/sh",
    `if [ "$1" = access ] && [ "$2" = token ] && [ "$3" = --app ] && [ "$4" = ${origin} ]; then`,
    `  [ -f "$NIHO_TEST_CF_LOGIN_MARKER" ] || exit 1`,
    `  printf '%s\\n' '${accessToken}'`,
    "  exit 0",
    "fi",
    `if [ "$1" = access ] && [ "$2" = login ]; then`,
    `  if [ "$3" != --quiet ]; then printf '%s\\n' '${accessToken}'; exit 91; fi`,
    `  [ "$4" = ${origin} ] || exit 92`,
    `  : > "$NIHO_TEST_CF_LOGIN_MARKER"`,
    "  exit 0",
    "fi",
    "exit 90"
  ].join("\n"), { mode: 0o755 });
  try {
    const settings = { siteName: "Example", description: "Description", defaultOgImage: null, verificationTags: [], organization: null,
      robotsPolicy: "index", ga4MeasurementId: null };
    const result = await run(["--studio", "site-seo-read"], {
      token: null, expectedAccessToken: accessToken, studio: true, stdinIsTTY: true,
      expectedMethod: "GET", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/site.seo.read`,
      result: { settings, version: "seo-v1" },
      env: { PATH: `${binDir}:${process.env.PATH ?? ""}`, NIHO_TEST_CF_LOGIN_MARKER: marker }
    });
    assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
    assert.deepEqual(JSON.parse(result.stdout), { settings, version: "seo-v1" });
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(accessToken, "u"));
  } finally {
    await rm(binDir, { recursive: true, force: true });
  }
});

test("niho-edit preview returns private URLs when the optional browser is unavailable", { skip: playwrightAvailable }, async () => {
  const previewUrl = "https://site.example/_private-preview/opaque-id";
  const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
  const discoverUrl = `${origin}/api/edit/v1/sites/${siteId}/capabilities`;
  const catalogUrl = `${origin}/api/edit/v1/sites/${siteId}/operations/pages.catalog`;
  const intentUrl = `${origin}/api/edit/v1/sites/${siteId}/operations/pages.preview-intent/${pageId}?locale=${encodeURIComponent(locale)}`;
  const previewOperation = EDITING_OPERATIONS.find(({ id }) => id === "pages.preview-intent");
  const catalogOperation = EDITING_OPERATIONS.find(({ id }) => id === "pages.catalog");
  const result = await runSequence(["preview", pageId, "--locale", locale, "--widths", "375,768,1280", "--compare", "published"], [
    { method: "GET", url: discoverUrl, result: { apiVersion: "v1", siteId, operations: [previewOperation, catalogOperation] } },
    { method: "GET", url: catalogUrl, result: { version: "catalog-v1", pages: [{ siteId, pageId, locale, title: "Home", path: "/home", kind: "page", visibility: "public", published: true }] } },
    { method: "POST", url: intentUrl, body: {}, result: { url: previewUrl, expiresAt } }
  ]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { url: previewUrl, expiresAt, publishedUrl: `${origin}/home` });
});

test("niho-edit outline uses pages.inspect when the host exposes it", async () => {
  const discoverUrl = origin + "/api/edit/v1/sites/" + siteId + "/capabilities";
  const inspectUrl = origin + "/api/edit/v1/sites/" + siteId + "/operations/pages.inspect/" + pageId + "?locale=" + encodeURIComponent(locale) + "&view=outline&limit=1000&depth=1";
  const operation = EDITING_OPERATIONS.find(({ id }) => id === "pages.inspect");
  const result = await runSequence(["outline", pageId, "--locale", locale, "--depth", "1"], [
    { method: "GET", url: discoverUrl, result: { apiVersion: "v1", siteId, operations: [operation] } },
    { method: "GET", url: inspectUrl, result: { view: "outline", version: "v1", definitions: {}, items: [{ id: "hero" }] } }
  ]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { view: "outline", version: "v1", definitions: {}, items: [{ id: "hero" }] });
});

test("niho-edit apply accepts text, token style, add and move operations", async () => {
  const operations = [
    { type: "text", parentId: "heading", childPath: [0], value: "A clearer heading" },
    { type: "style", nodeId: "heading", breakpoint: "base", property: "color", value: { token: "brand" } },
    { type: "add", parentId: "hero", index: 2, node: { type: "element", id: "new-block", tag: "p", children: [{ type: "text", text: "Added" }] } },
    { type: "move", nodeId: "link", parentId: "hero", index: 0 }
  ];
  const operationId = "123e4567-e89b-42d3-a456-426614174000", query = `?locale=${encodeURIComponent(locale)}`;
  const discoveryUrl = origin + "/api/edit/v1/sites/" + siteId + "/capabilities";
  const readUrl = origin + "/api/edit/v1/sites/" + siteId + "/operations/pages.read/" + pageId + query;
  const applyUrl = origin + "/api/edit/v1/sites/" + siteId + "/operations/pages.apply/" + pageId + query;
  const catalog = ["pages.read", "pages.apply"].map((id) => EDITING_OPERATIONS.find((operation) => operation.id === id));
  const result = await runSequence(["apply", pageId, "--locale", locale, "--ops", "-", "--operation-id", operationId, "--expected-version", "v1", "--dry-run"], [
    { method: "GET", url: discoveryUrl, result: { apiVersion: "v1", siteId, operations: catalog } },
    { method: "GET", url: readUrl, result: { document: fixture, version: "v1" } },
    { method: "POST", url: applyUrl, body: { baseVersion: "v1", operationId, operations, dryRun: true }, result: {
      status: "valid", diff: [
        { path: "h1#heading のテキスト", before: "旧見出し", after: "A clearer heading" },
        { path: "h1#heading の見た目（共通）: color", before: "#000", after: "@brand" },
        { path: "p#new-block を追加", before: "（なし）", after: "Added" },
        { path: "a#link の位置", before: "section#hero の 3 番目", after: "section#hero の 1 番目" }
      ], touched: ["heading", "new-block", "link"]
    } }
  ], { stdin: JSON.stringify(operations) });
  assert.equal(result.exitCode, 0, result.stderr);
  const output = JSON.parse(result.stdout).result;
  assert.equal(output.status, "valid");
  assert.equal(output.diff.length, 4);
  assert.deepEqual(output.touched, ["heading", "new-block", "link"]);
});

test("niho-edit --studio apply sends the narrow stable-ID static-list conversion operation", async () => {
  const operations = [{ type: "itemListConversion", nodeId: "hero", enabled: true }];
  const operationId = "123e4567-e89b-42d3-a456-426614174000", query = `?locale=${encodeURIComponent(locale)}`;
  const root = origin + "/api/edit/v1/sites/" + siteId;
  const catalog = ["pages.read", "pages.apply"].map((id) => EDITING_OPERATIONS.find((operation) => operation.id === id));
  const result = await runSequence(["--studio", "apply", pageId, "--locale", locale, "--ops", "-", "--operation-id", operationId, "--expected-version", "v1", "--dry-run"], [
    { method: "GET", url: root + "/capabilities", result: { apiVersion: "v1", siteId, operations: catalog } },
    { method: "GET", url: root + "/operations/pages.read/" + pageId + query, result: { document: fixture, version: "v1" } },
    { method: "POST", url: root + "/operations/pages.apply/" + pageId + query, body: { baseVersion: "v1", operationId, operations, dryRun: true },
      result: { status: "valid", diff: [{ path: "section#hero の静的リスト", before: "なし", after: "あり" }], touched: ["hero"] } }
  ], { studio: true, stdin: JSON.stringify(operations) });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).result.touched, ["hero"]);
});

test("niho-edit Studio outline reads and apply writes a CMS sidecar without page operations", async () => {
  const root = origin + "/api/edit/v1/sites/" + siteId, query = "?locale=" + encodeURIComponent(locale);
  const catalog = ["pages.read", "pages.inspect", "pages.apply"].map((id) => withPageCmsBindingsCapability(EDITING_OPERATIONS.find((operation) => operation.id === id)));
  const discovery = { method: "GET", url: root + "/capabilities", result: { apiVersion: "v1", siteId, operations: catalog } };
  const cmsBindings = { schemaVersion: 1, siteId, pageId, locale, lists: [{ templateNodeId: "hero", collectionId: "posts", limit: 6,
    fields: [{ nodeId: "heading", fieldId: "title", target: "text" }] }] };
  const inspected = { view: "outline", version: "v1", definitions: {}, items: [{ id: "hero" }], cmsBindings };
  const outline = await runSequence(["--studio", "outline", pageId, "--locale", locale, "--depth", "1"], [discovery,
    { method: "GET", url: root + "/operations/pages.inspect/" + pageId + query + "&view=outline&limit=1000&depth=1", result: inspected }
  ], { studio: true });
  assert.equal(outline.exitCode, 0, outline.stderr);
  assert.deepEqual(JSON.parse(outline.stdout), inspected);
  const operationId = "123e4567-e89b-42d3-a456-426614174000", revision = fixture.revision + 1;
  const applied = await runSequence(["--studio", "apply", pageId, "--locale", locale, "--cms-bindings", "-", "--expected-version", "v1", "--operation-id", operationId], [
    discovery,
    { method: "GET", url: root + "/operations/pages.read/" + pageId + query, result: { document: fixture, version: "v1", cmsBindings: null } },
    { method: "POST", url: root + "/operations/pages.apply/" + pageId + query, body: { baseVersion: "v1", operationId, operations: [], cmsBindings },
      result: { status: "applied", version: "v2", revision, document: { ...fixture, revision } } }
  ], { studio: true, stdin: JSON.stringify(cmsBindings) });
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).result.version, "v2");
});

test("niho-edit apply uses pages.apply and its dry-run diff matches the saved document", async () => {
  const operations = [{ type: "title", value: "Updated by CLI" }], operationId = "123e4567-e89b-42d3-a456-426614174000";
  const operationsJson = JSON.stringify(operations), query = `?locale=${encodeURIComponent(locale)}`;
  const discoveryUrl = origin + "/api/edit/v1/sites/" + siteId + "/capabilities";
  const readUrl = origin + "/api/edit/v1/sites/" + siteId + "/operations/pages.read/" + pageId + query;
  const applyUrl = origin + "/api/edit/v1/sites/" + siteId + "/operations/pages.apply/" + pageId + query;
  const catalog = ["pages.read", "pages.save", "pages.apply"].map((id) => EDITING_OPERATIONS.find((operation) => operation.id === id));
  const changed = { ...fixture, title: "Updated by CLI", revision: fixture.revision + 1 };
  const diff = [{ path: "ページタイトル", before: fixture.title, after: changed.title }];
  const prefix = ["apply", pageId, "--locale", locale, "--ops", "-", "--operation-id", operationId, "--expected-version", "v1"];
  const dryRun = await runSequence([...prefix, "--dry-run"], [
    { method: "GET", url: discoveryUrl, result: { apiVersion: "v1", siteId, operations: catalog } },
    { method: "GET", url: readUrl, result: { document: fixture, version: "v1" } },
    { method: "POST", url: applyUrl, body: { baseVersion: "v1", operationId, operations, dryRun: true }, result: { status: "valid", diff, touched: [] } }
  ], { stdin: operationsJson });
  assert.equal(dryRun.exitCode, 0, dryRun.stderr);
  const dryResult = JSON.parse(dryRun.stdout).result;
  assert.equal(dryResult.status, "valid");
  assert.equal(dryResult.validation, "host");
  assert.deepEqual(dryResult.diff, diff);

  const applied = await runSequence(prefix, [
    { method: "GET", url: discoveryUrl, result: { apiVersion: "v1", siteId, operations: catalog } },
    { method: "GET", url: readUrl, result: { document: fixture, version: "v1" } },
    { method: "POST", url: applyUrl, body: { baseVersion: "v1", operationId, operations }, result: { status: "applied", version: "v2", revision: changed.revision, document: changed } }
  ], { stdin: operationsJson });
  assert.equal(applied.exitCode, 0, applied.stderr);
  const appliedResult = JSON.parse(applied.stdout).result;
  assert.equal(appliedResult.status, "applied");
  assert.equal(appliedResult.operationId, operationId);
  assert.deepEqual(appliedResult.diff, dryResult.diff);
});

test("niho-edit apply requires an explicit base version when the operation ID is fixed", async () => {
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  const discoveryUrl = origin + "/api/edit/v1/sites/" + siteId + "/capabilities";
  const catalog = ["pages.read", "pages.apply"].map((id) => EDITING_OPERATIONS.find((operation) => operation.id === id));
  const result = await runSequence(["apply", pageId, "--locale", locale, "--ops", "-", "--operation-id", operationId], [
    { method: "GET", url: discoveryUrl, result: { apiVersion: "v1", siteId, operations: catalog } }
  ], { stdin: JSON.stringify([{ type: "title", value: "Stable retry" }]) });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(JSON.parse(result.stdout), { apiVersion: "v1", httpStatus: 400, operation: null,
    result: { error: "operation_id_requires_expected_version" } });
});

test("niho-edit apply uses pages.read and pages.save when pages.apply is unavailable", async () => {
  const operations = [{ type: "title", value: "Saved by fallback" }], operationsJson = JSON.stringify(operations);
  const query = `?locale=${encodeURIComponent(locale)}`;
  const discoveryUrl = origin + "/api/edit/v1/sites/" + siteId + "/capabilities";
  const readUrl = origin + "/api/edit/v1/sites/" + siteId + "/operations/pages.read/" + pageId + query;
  const saveUrl = origin + "/api/edit/v1/sites/" + siteId + "/operations/pages.save/" + pageId + query;
  const catalog = ["pages.read", "pages.save"].map((id) => EDITING_OPERATIONS.find((operation) => operation.id === id));
  const withComponentInstance = { ...fixture, body: [...fixture.body, { type: "instance", id: "shared-header", component: "shared-header" }] };
  const changed = { ...withComponentInstance, title: "Saved by fallback", revision: fixture.revision + 1 };
  const result = await runSequence(["apply", pageId, "--locale", locale, "--ops", "-"], [
    { method: "GET", url: discoveryUrl, result: { apiVersion: "v1", siteId, operations: catalog } },
    { method: "GET", url: readUrl, result: { document: withComponentInstance, version: "v1" } },
    { method: "PUT", url: saveUrl, body: { expectedVersion: "v1", document: { ...changed, revision: fixture.revision } },
      result: { status: "saved", version: "v2", document: changed } }
  ], { stdin: operationsJson });
  assert.equal(result.exitCode, 0, result.stderr);
  const output = JSON.parse(result.stdout).result;
  assert.equal(output.status, "saved");
  assert.equal(output.validation, "host-on-save");
  assert.match(output.warning, /trusted context/u);
  assert.deepEqual(output.diff, [{ path: "ページタイトル", before: withComponentInstance.title, after: changed.title }]);

  const dryRun = await runSequence(["apply", pageId, "--locale", locale, "--ops", "-", "--dry-run"], [
    { method: "GET", url: discoveryUrl, result: { apiVersion: "v1", siteId, operations: catalog } },
    { method: "GET", url: readUrl, result: { document: withComponentInstance, version: "v1" } }
  ], { stdin: operationsJson });
  assert.equal(dryRun.exitCode, 0, dryRun.stderr);
  const dryOutput = JSON.parse(dryRun.stdout).result;
  assert.equal(dryOutput.status, "valid");
  assert.equal(dryOutput.validation, "local-untrusted");
  assert.match(dryOutput.warning, /最終検証はホスト/u);
  assert.deepEqual(dryOutput.diff, output.diff);
  assert.deepEqual(dryOutput.touched, output.touched);
});

test("niho-edit apply reports the failed operation index, reason and target node", async () => {
  const operations = [{ type: "text", parentId: "heading", childPath: [0], value: "Changed" }], operationId = "123e4567-e89b-42d3-a456-426614174000";
  const query = `?locale=${encodeURIComponent(locale)}`;
  const discoveryUrl = origin + "/api/edit/v1/sites/" + siteId + "/capabilities";
  const readUrl = origin + "/api/edit/v1/sites/" + siteId + "/operations/pages.read/" + pageId + query;
  const applyUrl = origin + "/api/edit/v1/sites/" + siteId + "/operations/pages.apply/" + pageId + query;
  const catalog = ["pages.read", "pages.apply"].map((id) => EDITING_OPERATIONS.find((operation) => operation.id === id));
  const result = await runSequence(["apply", pageId, "--locale", locale, "--ops", "-", "--operation-id", operationId, "--expected-version", "v1"], [
    { method: "GET", url: discoveryUrl, result: { apiVersion: "v1", siteId, operations: catalog } },
    { method: "GET", url: readUrl, result: { document: fixture, version: "v1" } },
    { method: "POST", url: applyUrl, body: { baseVersion: "v1", operationId, operations }, status: 422,
      result: { error: "validation_failed", index: 0, reason: "text path not found" } }
  ], { stdin: JSON.stringify(operations) });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(JSON.parse(result.stdout), { apiVersion: "v1", httpStatus: 422, operation: null,
    result: { error: "validation_failed", index: 0, reason: "text path not found", nodeId: "heading", operationId, baseVersion: "v1" } });
});

test("niho-edit restore prints the reason the host refused to restore the revision to the draft", async () => {
  const reason = "この版の CMS の結び付けが今の CMS の定義と合わないため、下書きに戻せません。";
  const query = `?locale=${encodeURIComponent(locale)}`;
  const restoreUrl = origin + "/api/edit/v1/sites/" + siteId + "/operations/pages.restore/" + pageId + query;
  const result = await runSequence(["restore", pageId, "2", "--locale", locale, "--expected-version", "v1"], [
    { method: "POST", url: restoreUrl, body: { expectedVersion: "v1", revision: 2 }, status: 422, result: { error: "validation_failed", reason } }
  ]);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(JSON.parse(result.stdout), { apiVersion: "v1", httpStatus: 422, operation: "pages.restore", result: { error: "validation_failed", reason } });
});

// #701: ページの変更で直せる誤りは、誤りのある入力欄（field）と理由を出す。
test("niho-edit page-change prints the field and reason of a change the host refused", async () => {
  const change = { action: "create", siteId, locale, title: "New Page", path: "/new" }, reason = "「About」と同じ URL です。";
  const result = await run(["--studio", "page-change", "--expected-version", "v2", "--json", "-"], {
    studio: true, expectedMethod: "POST", expectedUrl: `${origin}/api/edit/v1/sites/${siteId}/operations/pages.change`,
    expectedBody: { expectedVersion: "v2", change }, stdin: JSON.stringify(change), status: 422, result: { error: "validation_failed", field: "path", reason }
  });
  assert.equal(result.exitCode, 1);
  const output = JSON.parse(result.stdout);
  assert.equal(output.httpStatus, 422);
  assert.deepEqual(output.result, { error: "validation_failed", reason, field: "path" });
});

test("niho-edit publish takes no scope or page, and removed publish and styles commands fail with a reason", async () => {
  for (const args of [["publish", "--changed"], ["publish", "--site"], ["publish", "--all"], ["publish", pageId, "--locale", locale, "--expected-version", "v1"],
    ["publish", pageId, "other-page", "--locale", locale]]) {
    const result = await runSequence(["--studio", ...args], [], { studio: true });
    assert.equal(result.exitCode, 1, args.join(" "));
    const output = JSON.parse(result.stdout);
    assert.equal(output.result.error, "publish_scope_removed", args.join(" "));
    assert.match(output.result.reason, /まとめて公開/u);
  }
  const styles = await runSequence(["--studio", "styles", "publish", "--json", "-"], [], { studio: true, stdin: "{}" });
  assert.equal(styles.exitCode, 1);
  assert.equal(JSON.parse(styles.stdout).result.error, "styles_publish_removed");
  assert.match(JSON.parse(styles.stdout).result.reason, /publish/u);
  const nonStudio = await runSequence(["publish"], []);
  assert.equal(nonStudio.exitCode, 1);
  assert.equal(JSON.parse(nonStudio.stdout).result.error, "invalid_arguments");
});

test("niho-edit falls back to pages.read and resolves public URLs through pages.catalog", async () => {
  const catalogUrl = origin + "/api/edit/v1/sites/" + siteId + "/operations/pages.catalog";
  const discoverUrl = origin + "/api/edit/v1/sites/" + siteId + "/capabilities";
  const readUrl = origin + "/api/edit/v1/sites/" + siteId + "/operations/pages.read/" + pageId + "?locale=" + encodeURIComponent(locale);
  const result = await runSequence(["find", "--url", "https://public.example/", "--locale", locale, "--node", "heading"], [
    { method: "GET", url: catalogUrl, result: { version: "catalog-v1", pages: [{ siteId, pageId, locale, title: "Home", path: "/" }] } },
    { method: "GET", url: discoverUrl, result: { apiVersion: "v1", siteId, operations: [EDITING_OPERATIONS.find(({ id }) => id === "pages.read")] } },
    { method: "GET", url: readUrl, result: { document: fixture, version: "v1" } }
  ]);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.view, "find");
  assert.equal(output.version, "v1");
  assert.equal(output.stylesVersion, undefined);
  assert.deepEqual(output.items.map(({ id }) => id), ["heading"]);
});

test("niho-edit sends Cloudflare Access service credentials and keeps host bearer auth", async () => {
  const accessClientId = `${"a".repeat(32)}.access`, accessClientSecret = "fixture-access-secret";
  const path = `/api/edit/v1/sites/${siteId}/operations/pages.read/${pageId}?locale=${encodeURIComponent(locale)}`;
  const result = await run(["read", pageId, "--locale", locale], {
    expectedMethod: "GET", expectedUrl: `${origin}${path}`, result: { document: fixture, version: "v1" },
    accessClientId, accessClientSecret, env: { CF_ACCESS_CLIENT_ID: accessClientId, CF_ACCESS_CLIENT_SECRET: accessClientSecret }
  });
  assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
  assert.deepEqual(JSON.parse(result.stdout), { document: fixture, version: "v1" });
  assert.doesNotMatch(result.stdout + result.stderr, /fixture-access-secret/u);
});

test("niho-edit rejects partial Access service credentials without making a request", async () => {
  const accessClientId = `${"b".repeat(32)}.access`;
  const path = `/api/edit/v1/sites/${siteId}/operations/pages.read/${pageId}?locale=${encodeURIComponent(locale)}`;
  const result = await run(["read", pageId, "--locale", locale], {
    expectedMethod: "GET", expectedUrl: `${origin}${path}`,
    env: { CF_ACCESS_CLIENT_ID: accessClientId }
  });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(JSON.parse(result.stdout), { apiVersion: "v1", httpStatus: null, operation: null, result: { error: "invalid_access_credentials" } });
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(accessClientId, "u"));
});

test("niho-edit reports Access redirects without following or exposing the destination", async () => {
  const accessClientId = `${"c".repeat(32)}.access`, accessClientSecret = "redirect-fixture-secret";
  const destination = "https://access-login.example/cdn-cgi/access/login?token=redirect-fixture-secret";
  const path = `/api/edit/v1/sites/${siteId}/operations/pages.read/${pageId}?locale=${encodeURIComponent(locale)}`;
  const result = await run(["read", pageId, "--locale", locale], {
    status: 302, location: destination, expectedMethod: "GET", expectedUrl: `${origin}${path}`,
    accessClientId, accessClientSecret, env: { CF_ACCESS_CLIENT_ID: accessClientId, CF_ACCESS_CLIENT_SECRET: accessClientSecret }
  });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(JSON.parse(result.stdout), { apiVersion: "v1", httpStatus: 302, operation: null, result: { error: "access_redirect" } });
  assert.doesNotMatch(result.stdout + result.stderr, /access-login|redirect-fixture-secret|Location/u);
});

test("Cloudflare Access service credentials do not replace the host editing token", async () => {
  const accessClientId = `${"d".repeat(32)}.access`, accessClientSecret = "fixture-access-secret";
  const path = `/api/edit/v1/sites/${siteId}/operations/pages.read/${pageId}?locale=${encodeURIComponent(locale)}`;
  const result = await run(["read", pageId, "--locale", locale], {
    expectedMethod: "GET", expectedUrl: `${origin}${path}`, token: null,
    env: { CF_ACCESS_CLIENT_ID: accessClientId, CF_ACCESS_CLIENT_SECRET: accessClientSecret }
  });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(JSON.parse(result.stdout), { apiVersion: "v1", httpStatus: null, operation: null, result: { error: "missing_token" } });
});

test("niho-edit lists and updates stable assets through the shared host API", async (t) => {
  const listed = await run(["assets-list", "--search", "sea", "--kind", "image", "--provider", "uploads", "--limit", "1", "--recent"], {
    expectedMethod: "GET", expectedUrl: `${origin}/api/edit/v1/sites/${siteId}/operations/assets.list?search=sea&kind=image&limit=1&provider=uploads&recent=true`, result: { assets: [], folders: [] }
  });
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout), { assets: [], folders: [] });

  const directory = await mkdtemp(join(tmpdir(), "niho-edit-assets-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const snapshotPath = join(directory, "asset.json");
  await writeFile(snapshotPath, JSON.stringify({ version: "etag-v1", changes: { alt: "海辺" } }));
  const updatePath = `/api/edit/v1/sites/${siteId}/operations/assets.update/uploads/sea`;
  const asset = { provider: "uploads", id: "sea", siteId, kind: "image", status: "ready", name: "sea.webp", mimeType: "image/webp", bytes: 12, alt: "海辺", version: "etag-v2", updatedAt: "2026-11-20T00:00:00Z" };
  const updated = await run(["assets-update", "uploads", "sea", "--json", snapshotPath], {
    expectedMethod: "PUT", expectedUrl: `${origin}${updatePath}`, expectedBody: { expectedVersion: "etag-v1", changes: { alt: "海辺" } }, result: { status: "saved", asset }
  });
  assert.equal(updated.exitCode, 0, updated.stderr);
  assert.deepEqual(JSON.parse(updated.stdout), { apiVersion: "v1", httpStatus: 200, operation: "assets.update", result: { status: "saved", asset } });
});

test("niho-edit uploads bytes with a same-origin one-time asset token", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "niho-edit-asset-upload-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "sea.png"), bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  await writeFile(file, bytes);
  const asset = { provider: "kamakura-upload", id: "123e4567-e89b-42d3-a456-426614174000", siteId, kind: "image", status: "ready", name: "custom.png", mimeType: "image/png", bytes: bytes.length, width: 1, height: 1, alt: "", version: "etag-v1", updatedAt: "2026-11-20T00:00:00Z" };
  const uploadUrl = `${origin}/internal/studio/asset-upload/${asset.id}`;
  const accessClientId = `${"e".repeat(32)}.access`, accessClientSecret = "fixture-access-secret";
  const result = await runUpload(["assets-upload", file, "--mime-type", "image/png", "--provider", asset.provider, "--name", "custom.png"], {
    uploadUrl, expectedBytes: bytes, asset, name: "custom.png", accessClientId, accessClientSecret
  });
  assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
  assert.deepEqual(JSON.parse(result.stdout), { apiVersion: "v1", httpStatus: 201, operation: "assets.upload", result: { status: "uploaded", asset } });
});

test("niho-edit uploads to a configured host upload origin", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "niho-edit-asset-upload-trusted-origin-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "sea.png"), bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  await writeFile(file, bytes);
  const asset = { provider: "kamakura-upload", id: "123e4567-e89b-42d3-a456-426614174000", siteId, kind: "image", status: "ready", name: "sea.png", mimeType: "image/png", bytes: bytes.length, width: 1, height: 1, alt: "", version: "etag-v1", updatedAt: "2026-11-20T00:00:00Z" };
  const trustedUploadOrigin = "https://next-site.example";
  const uploadUrl = `${trustedUploadOrigin}/internal/studio/asset-upload/${asset.id}`;
  const accessClientId = `${"f".repeat(32)}.access`, accessClientSecret = "fixture-access-secret";
  const result = await runUpload(["assets-upload", file, "--mime-type", "image/png", "--provider", asset.provider, "--upload-origin", trustedUploadOrigin], {
    uploadUrl, expectedBytes: bytes, asset, trustedUploadOrigin, accessClientId, accessClientSecret
  });
  assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
  assert.deepEqual(JSON.parse(result.stdout).result, { status: "uploaded", asset });
});

test("niho-edit refuses to send an upload token to an unconfigured different origin", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "niho-edit-asset-upload-origin-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "sea.png");
  await writeFile(file, Buffer.from([1, 2, 3]));
  const asset = { provider: "kamakura-upload", id: "123e4567-e89b-42d3-a456-426614174000", siteId, kind: "image", status: "ready", name: "sea.png", mimeType: "image/png", bytes: 3, alt: "", version: "etag-v1", updatedAt: "2026-11-20T00:00:00Z" };
  const result = await runUpload(["assets-upload", file, "--mime-type", "image/png", "--provider", asset.provider], { uploadUrl: "https://evil.example/upload", expectedBytes: Buffer.from([1, 2, 3]), asset });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(JSON.parse(result.stdout).result, { error: "invalid_upload_intent" });
});

test("niho-edit lists pages directly from the host API", async () => {
  const path = `/api/edit/v1/sites/${siteId}/operations/pages.catalog`;
  const catalog = { version: "registry-v1", pages: [{ siteId, pageId, locale: "ja", title: "Home", path: "/", kind: "page", visibility: "public", published: true }] };
  const result = await run(["pages-catalog"], { expectedMethod: "GET", expectedUrl: `${origin}${path}`, result: catalog });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), catalog);
});

test("niho-edit migration-all retries a conflicted page with a fresh publication version", async () => {
  const capabilities = `${origin}/api/edit/v1/sites/${siteId}/capabilities`;
  const catalog = `${origin}/api/edit/v1/sites/${siteId}/operations/pages.catalog`;
  const changes = `${origin}/api/edit/v1/sites/${siteId}/operations/site.publication-changes`;
  const publish = `${origin}/api/edit/v1/sites/${siteId}/operations/site.publish`;
  const operations = EDITING_OPERATIONS.filter(({ id }) => ["pages.catalog", "site.publication-changes", "site.publish"].includes(id));
  const pageScope = { scope: "migration-pages", pages: [{ pageId, locale: "ja" }] };
  const releasedPage = { status: "released", urls: [`${origin}/`], elapsedMs: 11, warnings: [] };
  const releasedFinalize = { status: "released", urls: [`${origin}/`], elapsedMs: 23, warnings: [] };
  const result = await runSequence(["--studio", "publish", "--migration-all"], [
    { method: "GET", url: catalog, result: { version: "catalog-v1", pages: [
      { siteId, pageId, locale: "ja", title: "Home", path: "/", kind: "page", visibility: "public", published: true }
    ] } },
    { method: "GET", url: capabilities, result: { apiVersion: "v1", siteId, operations } },
    { method: "GET", url: changes, result: { version: "publication-v1", changes: [] } },
    { method: "POST", url: publish, body: { expectedVersion: "publication-v1", ...pageScope }, status: 409, result: { error: "version_conflict" } },
    { method: "GET", url: changes, result: { version: "publication-v2", changes: [] } },
    { method: "POST", url: publish, body: { expectedVersion: "publication-v2", ...pageScope }, result: releasedPage },
    { method: "GET", url: changes, result: { version: "publication-v3", changes: [] } },
    { method: "POST", url: publish, body: { expectedVersion: "publication-v3", scope: "migration-finalize" }, result: releasedFinalize }
  ], { studio: true });
  assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
  const output = JSON.parse(result.stdout);
  assert.equal(output.operation, "site.publish");
  assert.equal(output.result.status, "released");
  assert.deepEqual(output.result.urls, [`${origin}/`]);
  assert.deepEqual(output.result.warnings, []);
  assert.equal(output.result.migrationBatches, 2);
  assert.equal(typeof output.result.elapsedMs, "number");
  assert.equal(output.result.serverElapsedMs, 34);
  assert.match(result.stderr, /1\/1/u);
});

test("niho-edit migration-all records elapsed time and completed batches after a publish error", async () => {
  const capabilities = `${origin}/api/edit/v1/sites/${siteId}/capabilities`;
  const catalog = `${origin}/api/edit/v1/sites/${siteId}/operations/pages.catalog`;
  const changes = `${origin}/api/edit/v1/sites/${siteId}/operations/site.publication-changes`;
  const publish = `${origin}/api/edit/v1/sites/${siteId}/operations/site.publish`;
  const operations = EDITING_OPERATIONS.filter(({ id }) => ["pages.catalog", "site.publication-changes", "site.publish"].includes(id));
  const secondPageId = `${pageId}-2`;
  const result = await runSequence(["--studio", "publish", "--migration-all"], [
    { method: "GET", url: catalog, result: { version: "catalog-v1", pages: [
      { siteId, pageId, locale: "ja", title: "Home", path: "/", kind: "page", visibility: "public", published: true },
      { siteId, pageId: secondPageId, locale: "ja", title: "About", path: "/about", kind: "page", visibility: "public", published: true }
    ] } },
    { method: "GET", url: capabilities, result: { apiVersion: "v1", siteId, operations } },
    { method: "GET", url: changes, result: { version: "publication-v1", changes: [] } },
    { method: "POST", url: publish, body: { expectedVersion: "publication-v1", scope: "migration-pages", pages: [{ pageId, locale: "ja" }] },
      result: { status: "released", urls: [`${origin}/`], elapsedMs: 11, warnings: [] } },
    { method: "GET", url: changes, result: { version: "publication-v2", changes: [] } },
    { method: "POST", url: publish, body: { expectedVersion: "publication-v2", scope: "migration-pages", pages: [{ pageId: secondPageId, locale: "ja" }] },
      status: 503, result: { error: "unavailable" } }
  ], { studio: true });
  assert.equal(result.exitCode, 1);
  const output = JSON.parse(result.stdout);
  assert.equal(output.httpStatus, 503);
  assert.equal(output.result.error, "unavailable", "知らない code も丸めずに出す");
  assert.equal(output.result.completedBatches, 1);
  assert.equal(typeof output.result.elapsedMs, "number");
  assert.equal(output.result.serverElapsedMs, 11);
});

test("niho-edit publish publishes the site without arguments and reports client and server elapsed time separately", async () => {
  const capabilities = `${origin}/api/edit/v1/sites/${siteId}/capabilities`;
  const changes = `${origin}/api/edit/v1/sites/${siteId}/operations/site.publication-changes`;
  const publish = `${origin}/api/edit/v1/sites/${siteId}/operations/site.publish`;
  const operations = EDITING_OPERATIONS.filter(({ id }) => ["site.publication-changes", "site.publish"].includes(id));
  const result = await runSequence(["--studio", "publish"], [
    { method: "GET", url: capabilities, result: { apiVersion: "v1", siteId, operations } },
    { method: "GET", url: changes, result: { version: "publication-v1", changes: [] } },
    { method: "POST", url: publish, body: { expectedVersion: "publication-v1" }, result: {
      status: "released", urls: [`${origin}/`], elapsedMs: 37, warnings: []
    } }
  ], { studio: true });
  assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
  const output = JSON.parse(result.stdout);
  assert.equal(output.result.status, "released");
  assert.equal(typeof output.result.elapsedMs, "number");
  assert.equal(output.result.serverElapsedMs, 37);
});

test("niho-edit publish reports client elapsed time when the host request fails", async () => {
  const capabilities = `${origin}/api/edit/v1/sites/${siteId}/capabilities`;
  const changes = `${origin}/api/edit/v1/sites/${siteId}/operations/site.publication-changes`;
  const publish = `${origin}/api/edit/v1/sites/${siteId}/operations/site.publish`;
  const operations = EDITING_OPERATIONS.filter(({ id }) => ["site.publication-changes", "site.publish"].includes(id));
  const result = await runSequence(["--studio", "publish"], [
    { method: "GET", url: capabilities, result: { apiVersion: "v1", siteId, operations } },
    { method: "GET", url: changes, result: { version: "publication-v1", changes: [] } },
    { method: "POST", url: publish, body: { expectedVersion: "publication-v1" },
      status: 503, result: { error: "unavailable" } }
  ], { studio: true });
  assert.equal(result.exitCode, 1);
  const output = JSON.parse(result.stdout);
  assert.equal(output.httpStatus, 503);
  assert.equal(output.result.error, "unavailable", "知らない code も丸めずに出す");
  assert.equal(typeof output.result.elapsedMs, "number");
  assert.equal(output.result.serverElapsedMs, undefined);
});

test("niho-edit publish and publish-preview send the validated selection with an explicit version", async () => {
  const base = `${origin}/api/edit/v1/sites/${siteId}`;
  const selection = { pages: [{ pageId, locale }], shared: ["site-styles"] };
  const scope = { scope: "selection", ...selection };
  const publishOperations = EDITING_OPERATIONS.filter(({ id }) => id === "site.publish");
  const published = await runSequence(["--studio", "publish", "--selection", "-", "--expected-version", "changes-v1"], [
    { method: "GET", url: base + "/capabilities", result: { apiVersion: "v1", siteId, operations: publishOperations } },
    { method: "POST", url: base + "/operations/site.publish", body: { expectedVersion: "changes-v1", ...scope },
      result: { status: "released", urls: [], elapsedMs: 1, warnings: [] } }
  ], { studio: true, stdin: JSON.stringify(selection) });
  assert.equal(published.exitCode, 0, published.stderr);

  const previewOperations = EDITING_OPERATIONS.filter(({ id }) => id === "site.publication-preview");
  const preview = await runSequence(["--studio", "publish-preview", "--selection", "-", "--expected-version", "changes-v1"], [
    { method: "GET", url: base + "/capabilities", result: { apiVersion: "v1", siteId, operations: previewOperations } },
    { method: "POST", url: base + "/operations/site.publication-preview", body: { expectedVersion: "changes-v1", ...scope },
      result: { url: "https://draft.example.test/publication/demo/id/?token=fixture", expiresAt: "2030-01-01T00:00:00.000Z", affectedUrls: [], warnings: [] } }
  ], { studio: true, stdin: JSON.stringify(selection) });
  assert.equal(preview.exitCode, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).operation, "site.publication-preview");
});

test("niho-edit Studio live preview commands read, issue, and disable a site link", async () => {
  const base = `${origin}/api/edit/v1/sites/${siteId}`;
  const operations = EDITING_OPERATIONS.filter(({ id }) => id.startsWith("site.live-preview."));
  const discovery = { method: "GET", url: base + "/capabilities", result: { apiVersion: "v1", siteId, operations } };
  const url = "https://preview.example/live/demo-site/?token=AAAAAAAAAAAAAAAAAAAAAA";
  const snapshot = { enabled: true, url, version: 3, issuedAt: "2026-12-02T12:00:00.000Z", issuedBy: "owner" };
  const read = await runSequence(["--studio", "site-live-preview-read"], [
    discovery, { method: "GET", url: base + "/operations/site.live-preview.read", result: snapshot }
  ], { studio: true });
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), snapshot);

  for (const [action, expectedVersion, result] of [
    ["issue", 2, { status: "issued", ...snapshot }],
    ["disable", 3, { status: "disabled", enabled: false, version: 4 }]
  ]) {
    const operation = "site.live-preview." + action;
    const runResult = await runSequence(["--studio", "site-live-preview-" + action, "--expected-version", String(expectedVersion)], [
      discovery, { method: "POST", url: base + "/operations/" + operation, body: { expectedVersion }, result }
    ], { studio: true });
    assert.equal(runResult.exitCode, 0, runResult.stderr);
    assert.deepEqual(JSON.parse(runResult.stdout), { apiVersion: "v1", httpStatus: 200, operation, result });
  }

  const conflict = await runSequence(["--studio", "site-live-preview-issue", "--expected-version", "0"], [
    discovery, { method: "POST", url: base + "/operations/site.live-preview.issue", body: { expectedVersion: 0 },
      status: 409, result: { error: "version_conflict" } }
  ], { studio: true });
  assert.equal(conflict.exitCode, 1);
  assert.equal(JSON.parse(conflict.stdout).result.error, "version_conflict");
});

test("niho-edit Studio live preview commands reject invalid versions locally", async () => {
  for (const args of [
    ["site-live-preview-read"], ["--studio", "site-live-preview-disable"],
    ["--studio", "site-live-preview-issue", "--expected-version", "1.5"],
    ["--studio", "site-live-preview-issue", "--expected-version", "9007199254740992"]
  ]) {
    const result = await runSequence(args, [], { studio: args.includes("--studio") });
    assert.equal(result.exitCode, 1);
    assert.equal(JSON.parse(result.stdout).result.error, "invalid_arguments");
    assert.equal(result.stderr, "");
  }
});

test("niho-edit lint returns zero for a clean page", async () => {
  const operations = EDITING_OPERATIONS.filter(({ id }) => id === "site.styles.read");
  const snapshot = { draft: { version: "styles-1", styles: {} }, published: { version: "published-1", styles: {} } };
  const breakpoints = { version: "breakpoints-1", settings: { base: { name: "PC", previewWidth: 1360 }, breakpoints: [] } };
  const document = { schemaVersion: 1, siteId, pageId: "lint-home", locale, revision: 1, title: "Home", tokens: {},
    body: [{ type: "element", id: "copy", tag: "p", children: [{ type: "text", text: "Hello" }] }] };
  const result = await runSequence(["lint", "lint-home", "--locale", locale], [
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/capabilities?features=site.styles`, result: { apiVersion: "v1", siteId, operations } },
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/operations/site.styles.read`, result: snapshot },
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/operations/site.breakpoints.read`, result: breakpoints },
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/operations/pages.read/lint-home?locale=${encodeURIComponent(locale)}`,
      result: { document, version: "page-1" } }
  ]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { status: "clean", pagesChecked: 1, findings: [] });
});

test("niho-edit lint all reports findings and exits nonzero", async () => {
  const operations = EDITING_OPERATIONS.filter(({ id }) => id === "site.styles.read");
  const styles = { tokens: { brand: { type: "color", value: "#abc" } } };
  const snapshot = { draft: { version: "styles-1", styles }, published: { version: "published-1", styles: {} } };
  const breakpoints = { version: "breakpoints-1", settings: { base: { name: "PC", previewWidth: 1360 }, breakpoints: [] } };
  const document = { schemaVersion: 1, siteId, pageId: "lint-home", locale, revision: 1, title: "Home",
    tokens: { unused: { type: "color", value: "#ffffff" } },
    body: [{ type: "element", id: "copy", tag: "p", style: { base: { color: "#aabbcc" } }, children: [] }] };
  const result = await runSequence(["lint", "all"], [
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/capabilities?features=site.styles`, result: { apiVersion: "v1", siteId, operations } },
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/operations/site.styles.read`, result: snapshot },
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/operations/site.breakpoints.read`, result: breakpoints },
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/operations/pages.catalog`, result: { version: "catalog-1",
      pages: [{ siteId, pageId: "lint-home", locale, title: "Home" }] } },
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/operations/pages.read/lint-home?locale=${encodeURIComponent(locale)}`,
      result: { document, version: "page-1" } }
  ]);
  assert.equal(result.exitCode, 1, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, "issues");
  assert.equal(output.pagesChecked, 1);
  assert.ok(output.findings.some(({ code }) => code === "literal-matches-token"));
  assert.ok(output.findings.some(({ code }) => code === "unused-token"));
});

test("niho-edit applies a reviewed page-management plan directly to the host API", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "niho-edit-page-change-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  const change = { action: "create", siteId, locale: "ja", title: "New page", path: "/new-page" };
  const plan = { expectedVersion: "registry-v1", operationId, change, confirmationToken: "page-change-token", domain: origin,
    impact: { linkedFrom: Array.from({ length: 250 }, (_, index) => ({ pageId: `link-${index}`, locale: "ja", title: `参照元ページ ${index} ${"説明文".repeat(12)}`, count: 1 })), navigation: [], notes: ["新しいページを作成します"] } };
  const planPath = join(directory, "plan.json");
  const serializedPlan = JSON.stringify(plan);
  assert.ok(Buffer.byteLength(serializedPlan) > 16 * 1024, "valid plans with many linked pages can exceed the change input limit");
  await writeFile(planPath, serializedPlan);
  const apiPath = `/api/edit/v1/sites/${siteId}/operations/pages.change-apply`;
  const page = { siteId, pageId: "new-page", locale: "ja", title: change.title, path: change.path, kind: "page", visibility: "public", published: false };
  const result = await run(["page-change-apply", "--json", planPath], {
    expectedMethod: "POST", expectedUrl: `${origin}${apiPath}`,
    expectedBody: { expectedVersion: plan.expectedVersion, operationId, confirmationToken: plan.confirmationToken, change },
    result: { status: "applied", operationId, page }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { apiVersion: "v1", httpStatus: 200, operation: "pages.change-apply", result: { status: "applied", page, operationId } });
});

test("niho-edit reads and CAS-saves site breakpoints over the host API", async (t) => {
  const settings = { base: { name: "Mobile", previewWidth: 480 }, breakpoints: [{ name: "Tablet", minWidth: 691, previewWidth: 840 }, { name: "PC", minWidth: 1280, previewWidth: 1280 }] };
  const readPath = `/api/edit/v1/sites/${siteId}/operations/site.breakpoints.read`;
  const read = await run(["breakpoints-read"], { expectedMethod: "GET", expectedUrl: `${origin}${readPath}`, result: { settings, version: "b.1" } });
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), { settings, version: "b.1" });

  const directory = await mkdtemp(join(tmpdir(), "niho-edit-breakpoints-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const snapshotPath = join(directory, "settings.json");
  await writeFile(snapshotPath, JSON.stringify({ settings, version: "b.1" }));
  const savePath = `/api/edit/v1/sites/${siteId}/operations/site.breakpoints.save`;
  const next = structuredClone(settings); next.breakpoints[0].previewWidth = 800;
  await writeFile(snapshotPath, JSON.stringify({ settings: next, version: "b.1" }));
  const saved = await run(["breakpoints-save", "--json", snapshotPath], {
    expectedMethod: "PUT", expectedUrl: `${origin}${savePath}`, expectedBody: { expectedVersion: "b.1", settings: next },
    result: { status: "saved", version: "b.2" }
  });
  assert.equal(saved.exitCode, 0, saved.stderr);
  assert.deepEqual(JSON.parse(saved.stdout), { apiVersion: "v1", httpStatus: 200, operation: "site.breakpoints.save", result: { status: "saved", version: "b.2" } });

  const conflict = await run(["breakpoints-save", "--json", snapshotPath], {
    status: 409, expectedMethod: "PUT", expectedUrl: `${origin}${savePath}`, expectedBody: { expectedVersion: "b.1", settings: next },
    result: { error: "version_conflict" }
  });
  assert.equal(conflict.exitCode, 1);
  assert.deepEqual(JSON.parse(conflict.stdout), { apiVersion: "v1", httpStatus: 409, operation: "site.breakpoints.save", result: { error: "version_conflict" } });
});

test("niho-edit reads and CAS-saves versioned site SEO settings through Studio", async (t) => {
  const settings = { siteName: "Example", description: "Description", defaultOgImage: "/og.png", verificationTags: [], organization: null,
    robotsPolicy: "index", ga4MeasurementId: null };
  const readPath = `/api/edit/v2/sites/${siteId}/operations/site.seo.read`;
  const read = await run(["--studio", "site-seo-read"], { studio: true, expectedMethod: "GET", expectedUrl: `${origin}${readPath}`, result: { settings, version: "seo-v1" } });
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), { settings, version: "seo-v1" });

  const directory = await mkdtemp(join(tmpdir(), "niho-edit-seo-"));
  try {
    const snapshotPath = join(directory, "site-seo.json");
    const updated = { ...settings, description: "Updated description" };
    await writeFile(snapshotPath, JSON.stringify({ settings: updated, version: "seo-v1" }));
    const savePath = `/api/edit/v2/sites/${siteId}/operations/site.seo.save`;
    const saved = await run(["--studio", "site-seo-save", "--json", snapshotPath], {
      studio: true, expectedMethod: "PUT", expectedUrl: `${origin}${savePath}`,
      expectedBody: { expectedVersion: "seo-v1", settings: updated }, result: { settings: updated, version: "seo-v2" }
    });
    assert.equal(saved.exitCode, 0, saved.stderr);
    assert.deepEqual(JSON.parse(saved.stdout), { apiVersion: "v1", httpStatus: 200, operation: "site.seo.save", result: { settings: updated, version: "seo-v2" } });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("niho-edit reads and CAS-saves page and CMS item redirects through Studio", async (t) => {
  const redirects = [
    { locale: "ja", fromPath: "/old-page", toPath: "/new-page" },
    { locale: "ja", fromPath: "/profiles/Former-Name", toPath: "/profiles/Current-Name" }
  ];
  const readPath = `/api/edit/v2/sites/${siteId}/operations/site.redirects.read`;
  const read = await run(["--studio", "site-redirects-read"], { studio: true, expectedMethod: "GET", expectedUrl: `${origin}${readPath}`,
    result: { redirects, version: "redirects-v1" } });
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), { redirects, version: "redirects-v1" });

  const directory = await mkdtemp(join(tmpdir(), "niho-edit-redirects-"));
  try {
    const snapshotPath = join(directory, "redirects.json");
    const updated = [...redirects, { locale: "en", fromPath: "/old-en", toPath: "/new-en" }];
    await writeFile(snapshotPath, JSON.stringify({ redirects: updated, version: "redirects-v1" }));
    const savePath = `/api/edit/v2/sites/${siteId}/operations/site.redirects.save`;
    const saved = await run(["--studio", "site-redirects-save", "--json", snapshotPath], {
      studio: true, expectedMethod: "PUT", expectedUrl: `${origin}${savePath}`,
      expectedBody: { expectedVersion: "redirects-v1", redirects: updated }, result: { redirects: updated, version: "redirects-v2" }
    });
    assert.equal(saved.exitCode, 0, saved.stderr);
    assert.deepEqual(JSON.parse(saved.stdout), { apiVersion: "v1", httpStatus: 200, operation: "site.redirects.save",
      result: { redirects: updated, version: "redirects-v2" } });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("niho-edit reads and version-saves public delivery settings through Studio", async () => {
  const route = `${origin}/api/edit/v2/sites/${siteId}/operations/site.public`;
  const snapshot = {
    domain: { hostname: null, pathPrefix: "", noindex: true, version: "domain-v1" },
    origins: { frameOrigins: [], resourceOrigins: [], version: "origins-v1" }
  };
  const next = { ...snapshot, domain: { ...snapshot.domain, hostname: "www.example.test", pathPrefix: "/guides" } };
  const read = await run(["--studio", "site-public-read"], { studio: true, expectedMethod: "GET", expectedUrl: route + ".read",
    result: { ...snapshot, futureResponseField: true } });
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), snapshot);
  const args = ["--studio", "site-public-save", "--json", "-"];
  const saved = await run(args, {
    studio: true, expectedMethod: "PUT", expectedUrl: route + ".save", stdin: JSON.stringify(next), expectedBody: next,
    result: { ...next, domain: { ...next.domain, version: "domain-v2", futureDomainField: true } }
  });
  assert.equal(saved.exitCode, 0, saved.stderr);
  assert.deepEqual(JSON.parse(saved.stdout).result, { ...next, domain: { ...next.domain, version: "domain-v2" } });
  const problem = { error: "partial_save", saved: "domain", failed: "origins", cause: "conflict" };
  const conflict = await run(args, {
    studio: true, expectedMethod: "PUT", expectedUrl: route + ".save", stdin: JSON.stringify(next), expectedBody: next,
    status: 409, result: problem
  });
  assert.equal(conflict.exitCode, 1);
  assert.deepEqual(JSON.parse(conflict.stdout), { apiVersion: "v1", httpStatus: 409, operation: "site.public.save", result: problem });
});

test("niho-edit reads form notify emails with the public settings and sends a test notification", async () => {
  const route = `${origin}/api/edit/v2/sites/${siteId}/operations/site.public`;
  const snapshot = {
    domain: { hostname: null, pathPrefix: "", noindex: true, version: "domain-v1" },
    origins: { frameOrigins: [], resourceOrigins: [], version: "policy-v1" },
    forms: { notifyEmails: ["owner@example.test"], version: "policy-v1" }
  };
  const read = await run(["--studio", "site-public-read"], { studio: true, expectedMethod: "GET", expectedUrl: route + ".read",
    result: { ...snapshot, forms: { ...snapshot.forms, futureFormsField: true } } });
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), snapshot);
  const malformed = await run(["--studio", "site-public-read"], { studio: true, expectedMethod: "GET", expectedUrl: route + ".read",
    result: { ...snapshot, forms: { notifyEmails: "owner@example.test", version: "policy-v1" } } });
  assert.equal(malformed.exitCode, 1);
  const sent = await run(["--studio", "site-forms-test"], { studio: true, expectedMethod: "POST", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/site.forms.test`,
    expectedBody: {}, result: { status: "sent", recipients: 1 } });
  assert.equal(sent.exitCode, 0, sent.stderr);
  assert.deepEqual(JSON.parse(sent.stdout).result, { status: "sent", recipients: 1 });
  const missing = await run(["--studio", "site-forms-test"], { studio: true, expectedMethod: "POST", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/site.forms.test`,
    expectedBody: {}, status: 409, result: { error: "forms_not_configured" } });
  assert.equal(missing.exitCode, 1);
});

test("niho-edit reads the connection state of the saved custom domain", async () => {
  const expected = { studio: true, expectedMethod: "GET", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/site.domain.status` };
  const state = { domain: "www.example.test", pathPrefix: "", state: "connected", forms: "blocked" };
  const read = await run(["--studio", "site-domain-status"], { ...expected, result: { ...state, futureField: true } });
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout).result, state);
  const none = await run(["--studio", "site-domain-status"], { ...expected, result: { domain: null, pathPrefix: "", state: "none", forms: null } });
  assert.equal(none.exitCode, 0, none.stderr);
  assert.equal((await run(["--studio", "site-domain-status"], { ...expected, result: { ...state, state: "maybe" } })).exitCode, 1);
  assert.equal((await run(["--studio", "site-domain-status"], { ...expected, status: 403, result: { error: "forbidden" } })).exitCode, 1);
});

test("niho-edit registers a Studio page embed with a JSON input file", async () => {
  const src = "https://niho.life/embed/inquiry/example";
  const refId = `emb_${"a".repeat(32)}`;
  const args = ["page-embed-register", pageId, "--locale", locale, "--json", "-"];
  const stdin = JSON.stringify({ src });
  const result = await run(["--studio", ...args], {
    studio: true, expectedMethod: "POST", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/pages.embed-register/${pageId}`,
    expectedBody: { src, locale }, stdin, status: 201, result: { refId, futureResponseField: true }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).result, { refId });
  const nonStudio = await run(args, { stdin });
  assert.equal(nonStudio.exitCode, 1);
  assert.match(nonStudio.stdout, /invalid_arguments/u);
});

test("niho-edit changes the accent of a registered Studio page embed", async () => {
  const refId = `emb_${"a".repeat(32)}`, nextRefId = `emb_${"b".repeat(32)}`;
  const args = ["--studio", "page-embed-register", pageId, "--locale", locale, "--json", "-"];
  const expectedUrl = `${origin}/api/edit/v2/sites/${siteId}/operations/pages.embed-register/${pageId}`;
  for (const accent of ["476c41", null]) {
    const input = { refId, accent };
    const response = await run(args, { studio: true, expectedMethod: "POST", expectedUrl,
      expectedBody: { ...input, locale }, stdin: JSON.stringify(input), status: 201, result: { refId: nextRefId } });
    assert.equal(response.exitCode, 0, response.stderr);
    assert.deepEqual(JSON.parse(response.stdout).result, { refId: nextRefId });
  }
  const invalid = await run(args, { studio: true, stdin: JSON.stringify({ refId, accent: "#476c41" }) });
  assert.equal(invalid.exitCode, 1);
  assert.match(invalid.stdout, /invalid_embed_input/u);
});

test("niho-edit changes only the safe look fields of a registered Studio page embed", async () => {
  const refId = `emb_${"a".repeat(32)}`, nextRefId = `emb_${"b".repeat(32)}`;
  const args = ["--studio", "page-embed-register", pageId, "--locale", locale, "--json", "-"];
  const expectedUrl = `${origin}/api/edit/v2/sites/${siteId}/operations/pages.embed-register/${pageId}`;
  for (const look of [{ bgColor: "faf7f2", textColor: "334455", fontSize: "large", fontFamily: "mincho" }, {}]) {
    const input = { refId, look };
    const response = await run(args, { studio: true, expectedMethod: "POST", expectedUrl,
      expectedBody: { ...input, locale }, stdin: JSON.stringify(input), status: 201, result: { refId: nextRefId } });
    assert.equal(response.exitCode, 0, response.stderr);
  }
  for (const look of [{ bgColor: "#faf7f2" }, { fontFamily: "serif" }, { customCss: "display:none" }]) {
    const response = await run(args, { studio: true, stdin: JSON.stringify({ refId, look }) });
    assert.equal(response.exitCode, 1);
    assert.match(response.stdout, /invalid_embed_input/u);
  }
});

test("niho-edit reads and edits site styles through the shared operations", async (t) => {
  const operations = EDITING_OPERATIONS.filter(({ id }) => id.startsWith("site.styles."));
  const discovery = { apiVersion: "v1", siteId, operations };
  const styles = { tokens: { brand: { type: "color", value: "#195640" } } };
  const snapshot = { draft: { version: "draft-1", styles }, published: { version: "published-1", styles: {} } };
  const capabilities = `${origin}/api/edit/v1/sites/${siteId}/capabilities?features=site.styles`;
  const readPath = `${origin}/api/edit/v1/sites/${siteId}/operations/site.styles.read`;
  const read = await runSequence(["styles", "read"], [
    { method: "GET", url: capabilities, result: discovery },
    { method: "GET", url: readPath, result: snapshot }
  ]);
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), snapshot);

  const directory = await mkdtemp(join(tmpdir(), "niho-edit-styles-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const inputPath = join(directory, "styles.json"), next = { type: "set", styleKind: "token", name: "brand", value: { type: "color", value: "#000000" } };
  await writeFile(inputPath, JSON.stringify({ expectedVersion: "draft-1", edits: [next] }));
  const save = await runSequence(["styles", "edit", "--json", inputPath], [
    { method: "GET", url: capabilities, result: discovery },
    { method: "PUT", url: `${origin}/api/edit/v1/sites/${siteId}/operations/site.styles.edit`, body: { expectedVersion: "draft-1", edits: [next] }, result: { status: "saved", version: "draft-2", styles: { tokens: { brand: next.value } } } }
  ]);
  assert.equal(save.exitCode, 0, save.stderr);
  assert.deepEqual(JSON.parse(save.stdout), { apiVersion: "v1", httpStatus: 200, operation: "site.styles.edit", result: { status: "saved", version: "draft-2", styles: { tokens: { brand: next.value } } } });

  // styles だけの公開は無い。styles の draft は publish（サイトの公開）で出す。
  const publish = await runSequence(["styles", "publish", "--json", inputPath], []);
  assert.equal(publish.exitCode, 1);
  assert.equal(JSON.parse(publish.stdout).result.error, "styles_publish_removed");
});

test("niho-edit preserves host-specific component blocks on read and save", async (t) => {
  const custom = structuredClone(fixture);
  custom.body.push({ type: "component", id: "booking-panel", block: "booking-panel", props: { title: "Book a visit" } });
  const readPath = `/api/edit/v1/sites/${siteId}/operations/pages.read/${pageId}?locale=${encodeURIComponent(locale)}`;
  const read = await run(["read", pageId, "--locale", locale], {
    expectedMethod: "GET", expectedUrl: `${origin}${readPath}`, result: { document: custom, version: "v1" }
  });
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout).document, custom);

  const directory = await mkdtemp(join(tmpdir(), "niho-edit-custom-block-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const snapshotPath = join(directory, "snapshot.json");
  await writeFile(snapshotPath, JSON.stringify({ document: custom, version: "v1" }));
  const savePath = `/api/edit/v1/sites/${siteId}/operations/pages.save/${pageId}?locale=${encodeURIComponent(locale)}`;
  const savedDocument = { ...custom, revision: custom.revision + 1 };
  const saved = await run(["save", pageId, "--locale", locale, "--json", snapshotPath], {
    expectedMethod: "PUT", expectedUrl: `${origin}${savePath}`, expectedBody: { expectedVersion: "v1", document: custom },
    result: { status: "saved", version: "v2", document: savedDocument }
  });
  assert.equal(saved.exitCode, 0, saved.stderr);
  assert.deepEqual(JSON.parse(saved.stdout), { document: savedDocument, version: "v2" });
});

test("niho-edit saves the edited document with the snapshot version and reports conflicts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "niho-edit-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const changed = structuredClone(fixture); changed.title = "Edited by CLI";
  changed.body[0].style.base.backgroundColor = "#e8f0e8";
  changed.body[0].children.push({ type: "element", id: "contact-form", tag: "form", attrs: { name: "contact" }, children: [
    { type: "element", id: "contact-name-label", tag: "label", attrs: { htmlFor: "contact-name" }, children: [{ type: "text", text: "Name" }] },
    { type: "element", id: "contact-name", tag: "input", attrs: { type: "text", name: "name", id: "contact-name", required: true }, children: [] }
  ] });
  const snapshotPath = join(directory, "snapshot.json");
  await writeFile(snapshotPath, JSON.stringify({ document: changed, version: "v1" }));
  const path = `/api/edit/v1/sites/${siteId}/operations/pages.save/${pageId}?locale=${encodeURIComponent(locale)}`;
  const args = ["save", pageId, "--locale", locale, "--json", snapshotPath];
  const body = { expectedVersion: "v1", document: changed };
  const savedDocument = { ...changed, revision: changed.revision + 1 };
  const saved = await run(args, { expectedMethod: "PUT", expectedUrl: `${origin}${path}`, expectedBody: body, result: { status: "saved", version: "v2", document: savedDocument } });
  assert.equal(saved.exitCode, 0, saved.stderr);
  assert.deepEqual(JSON.parse(saved.stdout), { document: savedDocument, version: "v2" });

  const conflict = await run(args, { status: 409, expectedMethod: "PUT", expectedUrl: `${origin}${path}`, expectedBody: body, result: { error: "version_conflict" } });
  assert.equal(conflict.exitCode, 1);
  assert.deepEqual(JSON.parse(conflict.stdout).result, { error: "version_conflict" });
  assert.equal(JSON.parse(conflict.stdout).httpStatus, 409);
});

test("niho-edit starts the save timeout after reading a stdin snapshot", async () => {
  const document = structuredClone(fixture);
  const path = `/api/edit/v1/sites/${siteId}/operations/pages.save/${pageId}?locale=${encodeURIComponent(locale)}`;
  const savedDocument = { ...document, revision: document.revision + 1 };
  const result = await run(["save", pageId, "--locale", locale, "--json", "-"], {
    expectedMethod: "PUT", expectedUrl: `${origin}${path}`, expectedBody: { expectedVersion: "v1", document },
    result: { status: "saved", version: "v2", document: savedDocument }, stdin: JSON.stringify({ document, version: "v1" }),
    assertInputBeforeTimeout: true
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { document: savedDocument, version: "v2" });
});

test("niho-edit reviews a release plan and retries publication with the same operation ID", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "niho-edit-release-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const target = { siteId, pageId, locale };
  const snapshotPath = join(directory, "snapshot.json");
  await writeFile(snapshotPath, JSON.stringify({ document: fixture, version: "v2", componentsVersion: "components-v1", presentationVersion: "presentation-v1" }));
  const plan = { target, expectedVersion: "v2", action: "publish", componentsVersion: "components-v1", presentationVersion: "presentation-v1", confirmationToken: "one-use-token", domain: "https://site.example", changes: [] };
  const preparePath = `/api/edit/v1/sites/${siteId}/operations/pages.release-plan/${pageId}?locale=${encodeURIComponent(locale)}`;
  const prepared = await run(["release-plan", pageId, "--locale", locale, "--action", "publish", "--json", snapshotPath], {
    expectedMethod: "POST", expectedUrl: `${origin}${preparePath}`, expectedBody: { expectedVersion: "v2", action: "publish", componentsVersion: "components-v1", presentationVersion: "presentation-v1" }, result: { plan }
  });
  assert.equal(prepared.exitCode, 0, prepared.stderr);
  assert.deepEqual(JSON.parse(prepared.stdout), plan);

  const planPath = join(directory, "release-plan.json");
  await writeFile(planPath, JSON.stringify(plan));
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  const applyPath = `/api/edit/v1/sites/${siteId}/operations/pages.release/${pageId}?locale=${encodeURIComponent(locale)}`;
  const result = { status: "released", operationId, version: "v3", document: fixture };
  const args = ["release", pageId, "--locale", locale, "--json", planPath, "--operation-id", operationId];
  const applied = await run(args, { expectedMethod: "POST", expectedUrl: `${origin}${applyPath}`, expectedBody: { expectedVersion: "v2", confirmationToken: plan.confirmationToken, operationId }, result });
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.deepEqual(JSON.parse(applied.stdout).result, result);
  const retried = await run(args, { expectedMethod: "POST", expectedUrl: `${origin}${applyPath}`, expectedBody: { expectedVersion: "v2", confirmationToken: plan.confirmationToken, operationId }, result });
  assert.equal(retried.exitCode, 0, retried.stderr);
  assert.deepEqual(JSON.parse(retried.stdout).result, result);
});

test("niho-edit --studio sends read, CAS save and two-phase page release with Access service credentials", async () => {
  const accessClientId = `${"c".repeat(32)}.access`, accessClientSecret = "fixture-secret";
  const access = { studio: true, token: null, accessClientId, accessClientSecret,
    env: { CF_ACCESS_CLIENT_ID: accessClientId, CF_ACCESS_CLIENT_SECRET: accessClientSecret } };
  const base = ["--studio"], args = [pageId, "--locale", locale];
  const endpoint = (operation) => `${origin}/api/edit/v1/sites/${siteId}/operations/${operation}/${pageId}?locale=${encodeURIComponent(locale)}`;
  const read = await run([...base, "read", ...args], { ...access, expectedMethod: "GET", expectedUrl: endpoint("pages.read"),
    result: { document: fixture, version: "v1" } });
  assert.equal(read.exitCode, 0, read.stdout);
  const snapshot = JSON.parse(read.stdout);
  snapshot.document.meta = { ...snapshot.document.meta, structuredData: ["profileOrganization", "profilePerson"] };
  const document = { ...snapshot.document, revision: fixture.revision + 1, title: "Updated through Studio" };
  const saved = await run([...base, "save", ...args, "--json", "-"], {
    ...access, expectedMethod: "PUT", expectedUrl: endpoint("pages.save"), stdin: JSON.stringify(snapshot),
    expectedBody: { expectedVersion: "v1", document: snapshot.document },
    result: { status: "saved", version: "v2", document }
  });
  assert.equal(saved.exitCode, 0, saved.stdout);
  assert.deepEqual(JSON.parse(saved.stdout).document.meta.structuredData, ["profileOrganization", "profilePerson"]);
  const plan = { target: { siteId, pageId, locale }, expectedVersion: "v2", action: "publish",
    confirmationToken: "fixture-confirmation", domain: origin, changes: [] };
  const prepared = await run([...base, "release-plan", ...args, "--action", "publish", "--json", "-"], {
    ...access, expectedMethod: "POST", expectedUrl: endpoint("pages.release-plan"), stdin: saved.stdout,
    expectedBody: { expectedVersion: "v2", action: "publish" }, result: { plan }
  });
  assert.equal(prepared.exitCode, 0, prepared.stdout);
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  const result = { status: "released", operationId, version: "v3", document };
  const applied = await run([...base, "release", ...args, "--json", "-", "--operation-id", operationId], {
    ...access, expectedMethod: "POST", expectedUrl: endpoint("pages.release"), stdin: prepared.stdout,
    expectedBody: { expectedVersion: "v2", confirmationToken: plan.confirmationToken, operationId }, result
  });
  assert.equal(applied.exitCode, 0, applied.stdout);
  assert.deepEqual(JSON.parse(applied.stdout).result, result);
});

test("niho-edit --studio publishes the site, lists history, and restores a revision to the draft", async () => {
  const accessClientId = `${"c".repeat(32)}.access`, accessClientSecret = "fixture-secret";
  const access = { studio: true, token: null, accessClientId, accessClientSecret,
    env: { CF_ACCESS_CLIENT_ID: accessClientId, CF_ACCESS_CLIENT_SECRET: accessClientSecret } };
  const base = ["--studio"], pageArgs = [pageId, "--locale", locale];
  const endpoint = (operation, query = `/${pageId}?locale=${encodeURIComponent(locale)}`) => `${origin}/api/edit/v1/sites/${siteId}/operations/${operation}${query}`;
  const snapshot = { document: fixture, version: "v2" };
  const operations = EDITING_OPERATIONS.filter(({ id }) => ["site.publication-changes", "site.publish"].includes(id));
  const publicationTarget = { siteName: "同名サイト", publicBaseUrl: "https://site.example" };
  const publishResult = { status: "released", publicationTarget, urls: ["https://site.example/"], elapsedMs: 12, warnings: [{ code: "missing-description", message: "説明がありません。" }] };
  const published = await runSequence([...base, "publish"], [
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/capabilities`, result: { apiVersion: "v1", siteId, operations } },
    { method: "GET", url: endpoint("site.publication-changes", ""), result: { version: "changes-v1", changes: [] } },
    { method: "POST", url: endpoint("site.publish", ""), body: { expectedVersion: "changes-v1" }, result: publishResult }
  ], { studio: true });
  assert.equal(published.exitCode, 0, published.stderr);
  const publishOutput = JSON.parse(published.stdout);
  assert.equal(publishOutput.operation, "site.publish");
  assert.deepEqual(publishOutput.result.urls, publishResult.urls);
  assert.deepEqual(publishOutput.result.warnings, publishResult.warnings);
  assert.deepEqual(publishOutput.result.publicationTarget, publicationTarget);

  const rollbackOperations = EDITING_OPERATIONS.filter(({ id }) => ["site.publication-history", "site.publication-rollback"].includes(id));
  const rollbackResult = { status: "rolled_back", releaseId: "release-1",
    publicationTarget: { ...publicationTarget, publicBaseUrl: "https://sites.example/s/verification-site" } };
  const siteRollback = await runSequence([...base, "rollback", "release-1"], [
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/capabilities`, result: { apiVersion: "v1", siteId, operations: rollbackOperations } },
    { method: "GET", url: endpoint("site.publication-history", ""), result: { currentReleaseId: "release-2", releases: [
      { releaseId: "release-1", createdAt: "2026-12-01T00:00:00.000Z", actorName: null, changedPaths: null, changedPathCount: null, current: false }
    ] } },
    { method: "POST", url: endpoint("site.publication-rollback", ""), body: { expectedVersion: "release-2", releaseId: "release-1" }, result: rollbackResult }
  ], { studio: true });
  assert.equal(siteRollback.exitCode, 0, siteRollback.stdout);
  assert.deepEqual(JSON.parse(siteRollback.stdout).result, rollbackResult);

  const history = { entries: [{ id: "rev-2", revision: 2, label: "版 2", kind: "publish", createdAt: "2026-11-27T00:00:00.000Z" }] };
  const listed = await run([...base, "history", ...pageArgs], {
    ...access, expectedMethod: "GET", expectedUrl: endpoint("pages.history"), result: history
  });
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout).result, history);

  const restored = await run([...base, "restore", pageId, "rev-2", "--locale", locale, "--json", "-"], {
    ...access, expectedMethod: "POST", expectedUrl: endpoint("pages.restore"), expectedBody: { expectedVersion: "v2", revision: 2 }, stdin: JSON.stringify(snapshot),
    result: { status: "restored", snapshot }
  });
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.deepEqual(JSON.parse(restored.stdout), { apiVersion: "v1", httpStatus: 200, operation: "pages.restore", result: { status: "restored", snapshot } });

  const stale = await run([...base, "restore", pageId, "2", "--locale", locale, "--expected-version", "v1"], {
    ...access, expectedMethod: "POST", expectedUrl: endpoint("pages.restore"), expectedBody: { expectedVersion: "v1", revision: 2 }, status: 409,
    result: { error: "version_conflict" }
  });
  assert.equal(stale.exitCode, 1);
  assert.deepEqual(JSON.parse(stale.stdout).result, { error: "version_conflict" });
});

test("Studio page management and CMS publish send the selected version only once", async () => {
  const base = ["--studio"], version = "v2", operationId = "123e4567-e89b-42d3-a456-426614174000";
  const change = { action: "create", siteId, locale, title: "New Page", path: "/new" };
  const changed = { status: "applied", page: { siteId, pageId: "new-page", locale, title: change.title, path: change.path } };
  const pageResult = await run([...base, "page-change", "--expected-version", version, "--json", "-"], {
    studio: true, expectedMethod: "POST", expectedUrl: `${origin}/api/edit/v1/sites/${siteId}/operations/pages.change`,
    expectedBody: { expectedVersion: version, change }, stdin: JSON.stringify(change), result: changed
  });
  assert.equal(pageResult.exitCode, 0, pageResult.stdout);
  assert.deepEqual(JSON.parse(pageResult.stdout).result, changed);

  // 公開は要求の中で完了し、公開済みの項目・切り替えた言語・英語を出さなかった理由を出す（#528）。
  const published = { status: "published", operationId, item: { id: "entry-1", version, status: "published", publishedAt: "2026-12-01T03:00:00.000Z" },
    publicationTarget: { siteName: "同名サイト", publicBaseUrl: "https://sites.example/s/verification-site" },
    locales: ["ja"], warnings: [{ code: "translation-incomplete", message: "訳の無い欄があります。英語は公開せず、日本語だけを公開しました。", fieldIds: ["title"] }] };
  const cmsResult = await run([...base, "cms-publish", "posts", "entry-1", "--expected-version", version, "--operation-id", operationId], {
    studio: true, expectedMethod: "POST", expectedUrl: `${origin}/api/edit/v1/sites/${siteId}/operations/cms.publish-now/posts/entry-1`,
    expectedBody: { expectedVersion: version, operationId }, result: published
  });
  assert.equal(cmsResult.exitCode, 0, cmsResult.stdout);
  assert.deepEqual(JSON.parse(cmsResult.stdout).result, published);
  // Studio には公開計画の段階が無い。英語だけを出す入口と予約も無い。
  for (const args of [["cms-publish-plan", "posts", "entry-1", "--expected-version", version, "--operation-id", operationId], ["cms-publish", "--json", "-"]]) {
    const removed = await runSequence([...base, ...args], [], { studio: true, stdin: "{}" });
    assert.equal(removed.exitCode, 1, args.join(" "));
    assert.equal(JSON.parse(removed.stdout).result.error, "cms_publish_plan_removed");
    assert.match(JSON.parse(removed.stdout).result.reason, /cms-publish <collectionId> <itemId>/u);
  }
});

test("niho-edit prepares, applies and checks an idempotent multi-page release set", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "niho-edit-release-set-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  const items = [
    { target: { siteId, pageId, locale }, expectedVersion: "v2", componentsVersion: "components-v1", presentationVersion: "presentation-v1" },
    { target: { siteId, pageId: "about", locale }, expectedVersion: "about-v3" }
  ];
  const itemsPath = join(directory, "items.json");
  await writeFile(itemsPath, JSON.stringify({ items }));
  const preparePath = `/api/edit/v1/sites/${siteId}/operations/pages.release-set-plan`;
  const plan = { siteId, operationId, confirmationToken: "set-token-once", domain: origin, items };
  const prepared = await run(["page-release-set-plan", "--json", itemsPath, "--operation-id", operationId], {
    expectedMethod: "POST", expectedUrl: `${origin}${preparePath}`, expectedBody: { siteId, operationId, items }, result: { plan }
  });
  assert.equal(prepared.exitCode, 0, prepared.stderr);
  assert.deepEqual(JSON.parse(prepared.stdout), plan);

  const planPath = join(directory, "plan.json");
  await writeFile(planPath, JSON.stringify(plan));
  const applyResult = { status: "completed", operationId, items: [
    { target: items[0].target, status: "released", version: "v3" }, { target: items[1].target, status: "released", version: "about-v4" }
  ] };
  const applyPath = `/api/edit/v1/sites/${siteId}/operations/pages.release-set`;
  const applied = await run(["page-release-set-apply", "--json", planPath], {
    expectedMethod: "POST", expectedUrl: `${origin}${applyPath}`,
    expectedBody: { siteId, operationId, confirmationToken: plan.confirmationToken, items }, result: applyResult
  });
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.deepEqual(JSON.parse(applied.stdout), { apiVersion: "v1", httpStatus: 200, operation: "pages.release-set", result: applyResult });

  const status = { status: "completed", operationId, httpStatus: 200, result: applyResult };
  const statusPath = `/api/edit/v1/sites/${siteId}/operations/pages.release-set-status/${operationId}`;
  const checked = await run(["page-release-set-status", "--operation-id", operationId], {
    expectedMethod: "GET", expectedUrl: `${origin}${statusPath}`, result: status
  });
  assert.equal(checked.exitCode, 0, checked.stderr);
  assert.deepEqual(JSON.parse(checked.stdout), status);
});

test("niho-edit prepares a queued singleton through the generic release-set API", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "niho-edit-single-release-set-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const operationId = "423e4567-e89b-42d3-a456-426614174000";
  const items = [{ target: { siteId, pageId, locale }, expectedVersion: "v2" }];
  const itemsPath = join(directory, "items.json");
  await writeFile(itemsPath, JSON.stringify({ items }));
  const preparePath = `/api/edit/v1/sites/${siteId}/operations/pages.release-set-plan`;
  const plan = { siteId, operationId, confirmationToken: "single-set-token", domain: origin, items };
  const prepared = await run(["page-release-set-plan", "--json", itemsPath, "--operation-id", operationId], {
    expectedMethod: "POST", expectedUrl: `${origin}${preparePath}`, expectedBody: { siteId, operationId, items }, result: { plan }
  });
  assert.equal(prepared.exitCode, 0, prepared.stderr);
  assert.deepEqual(JSON.parse(prepared.stdout), plan);
});

test("niho-edit reads translation items and job state directly from the site", async () => {
  const operations = `${origin}/api/edit/v1/sites/${siteId}/operations`;
  const jobs = await run(["localization-jobs-read", "job-1"], {
    expectedMethod: "GET", expectedUrl: `${operations}/localization.jobs.read?jobId=job-1`,
    result: { status: "ready", job: { jobId: "job-1", state: "running", message: null } },
  });
  assert.equal(jobs.exitCode, 0, jobs.stdout);
  assert.equal(JSON.parse(jobs.stdout).result.job.state, "running");

  const list = await run(["localization-items-list", "--cursor", "cursor-2"], {
    expectedMethod: "GET", expectedUrl: `${operations}/localization.items.list?cursor=cursor-2`,
    result: { status: "ready", items: [], nextCursor: null },
  });
  assert.equal(list.exitCode, 0, list.stdout);
  assert.deepEqual(JSON.parse(list.stdout), { apiVersion: "v1", httpStatus: 200, operation: "localization.items.list",
    result: { status: "ready", items: [], nextCursor: null } });

  const studioList = await runSequence(["localization-items-list", "--studio"], [
    { method: "POST", url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.localization.items.list`, body: { siteId },
      result: { status: "ready", items: [{ key: "cms:posts:item", state: "source-changed" }], nextCursor: null } },
    { method: "POST", url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.localization.overview`, body: { siteId },
      result: { status: "ready", overview: { sourceLocale: "ja", targetLocale: "en", languages: { source: "日本語", target: "English" } } } },
  ], { studio: true });
  assert.equal(studioList.exitCode, 0, studioList.stderr);
  assert.equal(JSON.parse(studioList.stdout).result.items[0].stateLabel, "日本語の方が新しい");

  const release = await run(["localization-release-read"], {
    expectedMethod: "GET", expectedUrl: `${operations}/localization.release.read`,
    result: { status: "ready", current: null, history: [], pending: null },
  });
  assert.equal(release.exitCode, 0, release.stdout);
  assert.equal(JSON.parse(release.stdout).operation, "localization.release.read");
});

test("niho-edit preserves localization CAS conflict values and reads release tokens from JSON input", async () => {
  const operations = `${origin}/api/edit/v1/sites/${siteId}/operations`;
  const settings = { version: "settings-v2", autoDraft: true, translator: { connected: true },
    queue: { waiting: 1, failed: 0, nextRetryAt: null } };
  const change = { expectedVersion: "settings-v1", operationId: "fixture-operation-1", autoDraft: false };
  const conflict = { error: "version_conflict", current: settings };
  const save = await run(["localization-settings-save", "--json", "-"], {
    status: 409, result: conflict, stdin: JSON.stringify(change), expectedMethod: "PUT", assertInputBeforeTimeout: true,
    expectedUrl: `${operations}/localization.settings.save`, expectedBody: { siteId, ...change },
  });
  assert.equal(save.exitCode, 1, save.stdout);
  assert.deepEqual(JSON.parse(save.stdout), { apiVersion: "v1", httpStatus: 409, operation: "localization.settings.save", result: conflict });

  const translate = { expectedVersion: "overview-v1", operationId: "fixture-operation-2", unitIds: ["title"] };
  const queued = await run(["localization-items-translate", "aG9tZQ", "--json", "-"], {
    stdin: JSON.stringify(translate), expectedMethod: "POST",
    expectedUrl: `${operations}/localization.items.translate`, expectedBody: { siteId, itemKey: "aG9tZQ", ...translate },
    result: { status: "queued", job: { jobId: "job-1", state: "queued", message: null } },
  });
  assert.equal(queued.exitCode, 0, queued.stdout);
  assert.equal(JSON.parse(queued.stdout).result.job.jobId, "job-1");

  const apply = { operation: "publish", expectedVersion: "overview-v1", confirmationToken: null, resumeToken: "release-resume-token" };
  const applying = { status: "applying", progress: { done: 1, total: 2 }, resumeToken: "next-resume-token", waiting: "uploading" };
  const release = await run(["localization-release-apply", "--json", "-"], {
    result: applying, stdin: JSON.stringify(apply), expectedMethod: "POST",
    expectedUrl: `${operations}/localization.release.apply`, expectedBody: { siteId, ...apply },
  });
  assert.equal(release.exitCode, 0, release.stdout);
  assert.deepEqual(JSON.parse(release.stdout).result, applying);
  const invalid = await run(["localization-release-apply", "--json", "-"], {
    stdin: JSON.stringify({ ...apply, confirmationToken: "unexpected-second-token" }),
  });
  assert.equal(invalid.exitCode, 1);
  assert.equal(JSON.parse(invalid.stdout).result.error, "invalid_json_input");
});

test("niho-edit selects managed CMS v2 with Access authentication and an explicit retry key", async () => {
  const discovery = { contractVersion: 2, siteId, schemaRevision: "initial", operations: ["cms.items.save"] };
  const capabilities = await run(["--studio", "cms-discover"], {
    studio: true, expectedMethod: "GET", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/capabilities`, result: discovery
  });
  assert.equal(capabilities.exitCode, 0);
  assert.deepEqual(JSON.parse(capabilities.stdout).result, discovery);
  const payload = { siteId, collectionId: "posts", itemId: "item_example", locale: "ja", contractVersion: 2,
    expectedSchemaRevision: "initial", expectedRevision: "rev_example", values: { title: "Fixture", body: "x".repeat(70 * 1024) } };
  const operationKey = crypto.randomUUID(), accessClientId = `${"e".repeat(32)}.access`, accessClientSecret = "fixture-service";
  const updated = await run(["--studio", "cms-v2", "cms.items.save", "--json", "-", "--operation-id", operationKey], {
    studio: true, operationKey, token: null, accessClientId, accessClientSecret,
    env: { CF_ACCESS_CLIENT_ID: accessClientId, CF_ACCESS_CLIENT_SECRET: accessClientSecret },
    expectedMethod: "POST", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.items.save`,
    expectedBody: payload, stdin: JSON.stringify(payload), result: { status: "saved" }
  });
  assert.equal(updated.exitCode, 0);
  assert.deepEqual(JSON.parse(updated.stdout).result, { status: "saved" });
  // 予約公開と英語だけの公開は無い（#528）。CLI は送らず、理由付きの誤りにする。
  for (const operation of ["cms.schedule.create", "cms.schedule.cancel", "cms.schedule.status", "cms.localization.release.plan", "cms.localization.release.apply"]) {
    const removed = await runSequence(["--studio", "cms-v2", operation, "--json", "-"], [], { studio: true, stdin: JSON.stringify({ siteId }) });
    assert.equal(removed.exitCode, 1, operation);
    assert.equal(JSON.parse(removed.stdout).result.error, "cms_operation_removed");
    assert.match(JSON.parse(removed.stdout).result.reason, /cms-publish/u);
  }

  const itemKey = Buffer.from("cms:posts:item_example").toString("base64url");
  const localization = await run(["--studio", "localization-items-read", itemKey], {
    studio: true, token: "fixture-token", expectedMethod: "POST", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.localization.items.read`,
    expectedBody: { siteId, itemKey }, result: { status: "not_found" }
  });
  assert.equal(localization.exitCode, 0, localization.stderr);
  assert.deepEqual(JSON.parse(localization.stdout).result, { status: "not_found" });

  // 英語は cms-publish で日本語と一緒に公開する。Studio の英語の公開の準備・適用は理由付きの誤り。
  for (const args of [["localization-release-prepare", "--json", "-"], ["localization-item-release-prepare", itemKey, "--json", "-"], ["localization-release-apply", "--json", "-"]]) {
    const removed = await runSequence(["--studio", ...args], [], { studio: true, stdin: "{}" });
    assert.equal(removed.exitCode, 1, args.join(" "));
    assert.equal(JSON.parse(removed.stdout).result.error, "localization_release_removed");
    assert.match(JSON.parse(removed.stdout).result.reason, /日本語の項目と一緒に cms-publish/u);
  }
});

test("niho-edit plans Studio CMS schema with current revisions and requires impact confirmation to apply", async () => {
  const nextSchema = { contractVersion: 2, siteId, schemaRevision: "initial", retiredFields: [], collections: [{
    id: "posts", label: "Posts", addLabel: "Add", ordering: "publishedAt", pathPrefix: null,
    titleField: "title", slugField: null, imageField: null, subtitleField: null,
    capabilities: { create: true, duplicate: false, remove: true, unpublish: true, schedule: true },
    fields: [{ fieldId: "title", key: "title", label: "Title", type: "text", placement: "main" }]
  }] };
  const draft = JSON.stringify({ nextSchema, replacements: [] });
  const currentSchema = { ...nextSchema, schemaRevision: "revision_current" };
  const plan = { operation: "cms.schema.apply", operationId: "op_schema_1", siteId,
    confirmationToken: "token_schema_1", candidate: { changes: [{ collectionId: "posts", fieldId: "title", kind: "remove" }] } };
  const planned = await runSequence(["--studio", "cms-schema-plan", "--json", "-"], [
    { url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.schema.read`, method: "POST", body: { siteId }, result: currentSchema },
    { url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.release.current`, method: "POST", body: { siteId }, result: { locale: "ja", routeTableRevision: "routes_current" } },
    { url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.schema.plan`, method: "POST",
      body: { siteId, expectedSchemaRevision: "revision_current", routeTableVersions: [{ locale: "ja", revision: "routes_current" }], nextSchema, replacements: [] },
      result: { status: "ready", plan } }
  ], { stdin: draft, studio: true });
  assert.equal(planned.exitCode, 0);
  assert.equal(JSON.parse(planned.stdout).result.plan.operationId, "op_schema_1");

  const planFileContents = JSON.stringify({ apiVersion: "v1", httpStatus: 200, operation: "cms.schema.plan", result: { status: "ready", plan } });
  const blocked = await run(["--studio", "cms-schema-apply", "--json", "-"], {
    studio: true, expectedMethod: "POST", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.schema.apply`,
    expectedBody: { siteId, operationId: "op_schema_1", confirmationToken: "token_schema_1" }, stdin: planFileContents
  });
  assert.equal(blocked.exitCode, 1);
  assert.equal(JSON.parse(blocked.stdout).result.error, "data_loss_confirmation_required");

  const applied = await run(["--studio", "cms-schema-apply", "--json", "-", "--confirm-data-loss"], {
    studio: true, expectedMethod: "POST", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.schema.apply`,
    expectedBody: { siteId, operationId: "op_schema_1", confirmationToken: "token_schema_1" }, stdin: planFileContents,
    result: { status: "recorded", operationId: "op_schema_1", result: { schemaRevision: "revision_next" } }
  });
  assert.equal(applied.exitCode, 0);
  assert.equal(JSON.parse(applied.stdout).result.result.schemaRevision, "revision_next");

  // cms-schema-save は GUI の「定義を保存」と同じく、計画と適用を1回で行い、データ消失の確認フラグを求めない（#528）。
  const saved = await runSequence(["--studio", "cms-schema-save", "--json", "-"], [
    { url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.schema.read`, method: "POST", body: { siteId }, result: currentSchema },
    { url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.release.current`, method: "POST", body: { siteId }, result: { locale: "ja", routeTableRevision: "routes_current" } },
    { url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.schema.plan`, method: "POST",
      body: { siteId, expectedSchemaRevision: "revision_current", routeTableVersions: [{ locale: "ja", revision: "routes_current" }], nextSchema, replacements: [] },
      result: { status: "ready", plan } },
    { url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.schema.apply`, method: "POST",
      body: { siteId, operationId: "op_schema_1", confirmationToken: "token_schema_1" },
      result: { status: "recorded", operationId: "op_schema_1", result: { schemaRevision: "revision_saved" } } }
  ], { stdin: draft, studio: true });
  assert.equal(saved.exitCode, 0, saved.stderr || saved.stdout);
  assert.equal(JSON.parse(saved.stdout).operation, "cms.schema.apply");
  assert.equal(JSON.parse(saved.stdout).result.result.schemaRevision, "revision_saved");

  // 適用の結果が分からないときは計画を出力し、再実行はその計画を同じ operationId で送り直す（新しい計画で全項目を作り直さない）。
  const unconfirmed = await runSequence(["--studio", "cms-schema-save", "--json", "-"], [
    { url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.schema.read`, method: "POST", body: { siteId }, result: currentSchema },
    { url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.release.current`, method: "POST", body: { siteId }, result: { locale: "ja", routeTableRevision: "routes_current" } },
    { url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.schema.plan`, method: "POST",
      body: { siteId, expectedSchemaRevision: "revision_current", routeTableVersions: [{ locale: "ja", revision: "routes_current" }], nextSchema, replacements: [] },
      result: { status: "ready", plan } },
    { url: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.schema.apply`, method: "POST",
      body: { siteId, operationId: "op_schema_1", confirmationToken: "token_schema_1" }, status: 503, result: { error: "service_unavailable" } }
  ], { stdin: draft, studio: true });
  assert.equal(unconfirmed.exitCode, 1);
  const unconfirmedOutput = JSON.parse(unconfirmed.stdout);
  assert.equal(unconfirmedOutput.result.error, "apply_unconfirmed");
  assert.equal(unconfirmedOutput.result.plan.operationId, "op_schema_1");
  const retried = await run(["--studio", "cms-schema-apply", "--json", "-", "--confirm-data-loss"], {
    studio: true, expectedMethod: "POST", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/cms.schema.apply`,
    expectedBody: { siteId, operationId: "op_schema_1", confirmationToken: "token_schema_1" }, stdin: unconfirmed.stdout,
    result: { status: "recorded", operationId: "op_schema_1", result: { schemaRevision: "revision_saved" } }
  });
  assert.equal(retried.exitCode, 0, retried.stderr || retried.stdout);
});

test("niho-edit only sends node names to a write operation advertising pages.name", async () => {
  const name = "ヒーロー", operations = [{ type: "name", nodeId: "hero", value: name }];
  const prefix = `${origin}/api/edit/v1/sites/${siteId}`, query = `?locale=${encodeURIComponent(locale)}`;
  const [read, save, apply] = ["pages.read", "pages.save", "pages.apply"].map((id) => EDITING_OPERATIONS.find((operation) => operation.id === id));
  const args = ["apply", pageId, "--locale", locale, "--ops", "-"], stdin = JSON.stringify(operations);
  const discover = (operations) => ({ method: "GET", url: `${prefix}/capabilities`, result: { apiVersion: "v1", siteId, operations } });
  for (const operation of [apply, save]) {
    const result = await runSequence(args, [discover([read, operation])], { stdin });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(JSON.parse(result.stdout).result.error, "name_not_supported");
  }
  const named = editDocumentById(fixture, operations[0]);
  const getPage = { method: "GET", url: `${prefix}/operations/pages.read/${pageId}${query}`, result: { document: fixture, version: "v1" } };
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  const applied = await runSequence([...args, "--operation-id", operationId, "--expected-version", "v1"], [
    discover([read, withPageNodeNameCapability(apply)]), getPage,
    { method: "POST", url: `${prefix}/operations/pages.apply/${pageId}${query}`, body: { baseVersion: "v1", operationId, operations },
      result: { status: "applied", version: "v2", revision: fixture.revision + 1, document: { ...named, revision: fixture.revision + 1 } } }
  ], { stdin });
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).result.diff[0].after, name);
  const document = editDocumentById(fixture, operations[0], {}, [], undefined, undefined, false);
  const saved = await runSequence(args, [
    discover([read, withPageNodeNameCapability(save)]), getPage,
    { method: "PUT", url: `${prefix}/operations/pages.save/${pageId}${query}`, body: { expectedVersion: "v1", document },
      result: { status: "saved", version: "v2", document: { ...document, revision: fixture.revision + 1 } } }
  ], { stdin });
  assert.equal(saved.exitCode, 0, saved.stderr);
  assert.equal(JSON.parse(saved.stdout).result.diff[0].after, name);
});

test("studio assets-list posts the library query and assets-upload sends one raw PUT", async () => {
  const route = `${origin}/api/edit/v2/sites/${siteId}/operations`;
  const listed = await run(["--studio", "assets-list", "--provider", "studio-upload", "--limit", "5"], {
    studio: true, expectedMethod: "POST", expectedUrl: `${route}/assets.list`, expectedBody: { provider: "studio-upload", limit: 5 }, result: { assets: [] } });
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout), { assets: [] });
  assert.equal((await run(["--studio", "assets-list", "--provider", "other"], { studio: true, expectedMethod: "POST", expectedUrl: `${route}/assets.list` })).exitCode, 1);

  const directory = await mkdtemp(join(tmpdir(), "niho-edit-assets-"));
  try {
    const file = join(directory, "sea one.png");
    await writeFile(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    const source = `globalThis.fetch = async (url, init) => {
      const headers = new Headers(init.headers);
      if (String(url) !== ${JSON.stringify(`${route}/assets.upload`)} || init.method !== "PUT") throw new Error("unexpected request");
      if (headers.get("Content-Type") !== "image/png" || headers.get("X-Asset-Name") !== "sea%20one.png" || headers.get("cf-access-token") !== "fixture-token") throw new Error("unexpected headers");
      if (Buffer.from(init.body).toString("hex") !== "89504e47010203") throw new Error("unexpected body");
      return new Response(JSON.stringify({ status: "uploaded", asset: { id: "img_x" } }), { status: 200, headers: { "Content-Type": "application/json" } });
    };`;
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(source)}`, command, "--origin", origin, "--site", siteId,
        "--studio", "assets-upload", "--file", file], { env: { ...process.env, NIHO_EDIT_TOKEN: "fixture-token" }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
      child.once("error", reject);
      child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).result, { status: "uploaded", asset: { id: "img_x" } });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("niho-edit --studio assets-update renames an uploaded image through the Studio asset operation", async () => {
  const accessToken = `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.fixture`;
  const binDir = await mkdtemp(join(tmpdir(), "niho-edit-cloudflared-asset-"));
  await writeFile(join(binDir, "cloudflared"), ["#!/bin/sh", `[ "$1" = access ] && [ "$2" = token ] && [ "$3" = --app ] && [ "$4" = ${origin} ] || exit 90`, `printf '%s\\n' '${accessToken}'`].join("\n"), { mode: 0o755 });
  const id = `img_${"a".repeat(24)}`, version = `${"0".repeat(64)}.0`, changes = { name: "海の写真", alt: "鎌倉の海" };
  const asset = { provider: "studio-upload", id, siteId, kind: "image", status: "ready", name: changes.name, alt: changes.alt, mimeType: "image/png", bytes: 10,
    thumbnailUrl: "https://public.example/_niho/assets/x.png", version: `${"0".repeat(64)}.1`, updatedAt: "2026-12-02T00:00:00.000Z" };
  try {
    const env = { PATH: `${binDir}:${process.env.PATH ?? ""}` };
    const result = await run(["--studio", "assets-update", "studio-upload", id, "--json", "-"], {
      token: null, expectedAccessToken: accessToken, studio: true, env, stdin: JSON.stringify({ version, changes }),
      expectedMethod: "PUT", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/assets.update/studio-upload/${id}`,
      expectedBody: { expectedVersion: version, changes }, result: { status: "saved", asset } });
    assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
    assert.equal(JSON.parse(result.stdout).result.asset.name, "海の写真");
    // 取り込んだ画像（読み取り専用）や不正な ID は送らずに止める。
    const refused = await run(["--studio", "assets-update", "kamakura-source", "legacy-1", "--json", "-"], { token: null, studio: true, env, stdin: JSON.stringify({ version, changes }) });
    assert.notEqual(refused.exitCode, 0); assert.match(refused.stdout, /invalid_arguments/u);
  } finally { await rm(binDir, { recursive: true, force: true }); }
});

/* ---------- 版のずれ（#701）：新しいサーバーの応答でも changes・cms-list・publish が動く ---------- */

function driftedCliDiscovery(ids) {
  const known = EDITING_OPERATIONS.filter(({ id }) => ids.includes(id)).map((operation) => ({
    ...operation, errors: [...operation.errors, "brand_new_error"], capabilities: ["future.capability"], hint: "added later" }));
  return { apiVersion: "v1", siteId, deployedAt: "2026-12-03", operations: [...known,
    { id: "site.future-operation", capability: "pages.read", method: "GET", path: "/sites/{siteId}/operations/site.future-operation",
      inputSchema: { type: "object" }, resultSchema: { type: "object" }, errors: ["not_found"] }] };
}
const driftCapabilities = `${origin}/api/edit/v1/sites/${siteId}/capabilities`;
const driftChanges = `${origin}/api/edit/v1/sites/${siteId}/operations/site.publication-changes`;
const driftPublish = `${origin}/api/edit/v1/sites/${siteId}/operations/site.publish`;

test("niho-edit changes and publish work with a newer server's discovery, keys, change kinds and warning codes", async () => {
  const discovery = driftedCliDiscovery(["site.publication-changes", "site.publish"]);
  const page = { kind: "page", target: { siteId, pageId, locale: "ja" }, title: "Home", path: "/", reason: "draft" };
  const changesBody = { version: "publication-v1", generatedAt: "now", changes: [{ ...page, badge: "new" }, { kind: "styles", label: "共通スタイル" }] };
  const listed = await runSequence(["--studio", "changes"], [
    { method: "GET", url: driftCapabilities, result: discovery },
    { method: "GET", url: driftChanges, result: changesBody }
  ], { studio: true });
  assert.equal(listed.exitCode, 0, `${listed.stderr}\n${listed.stdout}`);
  assert.deepEqual(JSON.parse(listed.stdout), { version: "publication-v1", changes: [page] });

  const published = await runSequence(["--studio", "publish"], [
    { method: "GET", url: driftCapabilities, result: discovery },
    { method: "GET", url: driftChanges, result: changesBody },
    { method: "POST", url: driftPublish, body: { expectedVersion: "publication-v1" }, result: { status: "released", urls: [`${origin}/`], elapsedMs: 9, cacheHint: "warm",
      warnings: [{ code: "future-warning", message: "新しい種類の注意", severity: "info" }] } }
  ], { studio: true });
  assert.equal(published.exitCode, 0, `${published.stderr}\n${published.stdout}`);
  const output = JSON.parse(published.stdout);
  assert.equal(output.result.status, "released");
  assert.deepEqual(output.result.warnings, [{ code: "future-warning", message: "新しい種類の注意" }]);
  assert.equal(Object.hasOwn(output.result, "cacheHint"), false);
});

test("niho-edit cms-list ignores keys a newer server adds to the list and its items", async () => {
  const summary = { id: "entry-1", title: "お知らせ", subtitle: null, imageUrl: null, path: "/news/entry-1", status: "published",
    publishedAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", updatedBy: null, scheduledAt: null, publishFailed: false, order: null };
  const result = await runSequence(["--studio", "cms-list", "posts"], [
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/operations/cms.list/posts`,
      result: { collectionId: "posts", cursor: null, items: [{ ...summary, thumbnailUrl: "/thumb.webp", locales: ["ja", "en"] }] } }
  ], { studio: true });
  assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
  assert.deepEqual(JSON.parse(result.stdout), [summary]);
});

test("niho-edit prints an unknown error code with its reasons and HTTP status", async () => {
  const discovery = driftedCliDiscovery(["site.publication-changes", "site.publish"]);
  const failed = await runSequence(["--studio", "publish"], [
    { method: "GET", url: driftCapabilities, result: discovery },
    { method: "GET", url: driftChanges, result: { version: "publication-v1", changes: [] } },
    { method: "POST", url: driftPublish, body: { expectedVersion: "publication-v1" }, status: 422,
      result: { error: "document_rejected", reason: "保存の検査に落ちた文書があります。", path: "/about", traceId: "x",
        problems: [{ message: "見出しが空です", locale: "ja", severity: "error" }] } }
  ], { studio: true });
  assert.equal(failed.exitCode, 1);
  const output = JSON.parse(failed.stdout);
  assert.equal(output.httpStatus, 422);
  assert.equal(output.result.error, "document_rejected");
  assert.equal(output.result.reason, "保存の検査に落ちた文書があります。");
  assert.equal(output.result.path, "/about");
  assert.deepEqual(output.result.problems, [{ message: "見出しが空です", locale: "ja" }]);
  assert.equal(Object.hasOwn(output.result, "traceId"), false);

  const listFailed = await runSequence(["--studio", "cms-list", "posts"], [
    { method: "GET", url: `${origin}/api/edit/v1/sites/${siteId}/operations/cms.list/posts`, status: 503,
      result: { error: "storage_paused", message: "保存先を切り替えています。", retryAfter: 30 } }
  ], { studio: true });
  assert.equal(listFailed.exitCode, 1);
  const listOutput = JSON.parse(listFailed.stdout);
  assert.equal(listOutput.httpStatus, 503);
  assert.deepEqual(listOutput.result, { error: "storage_paused", message: "保存先を切り替えています。" });

  const missing = await runSequence(["--studio", "changes"], [
    { method: "GET", url: driftCapabilities, result: driftedCliDiscovery(["site.publish"]) }
  ], { studio: true });
  assert.equal(missing.exitCode, 1);
  const missingOutput = JSON.parse(missing.stdout);
  assert.equal(missingOutput.httpStatus, 404);
  assert.equal(missingOutput.result.error, "not_found");
  assert.match(missingOutput.result.reason, /site\.publication-changes/u, "要る操作が無いことは分かる誤りにする");
});

test("niho-edit site-seo-read and site-redirects-read print only known keys, so the output can be saved back", async () => {
  const settings = { siteName: "Example", description: "Description", defaultOgImage: null, verificationTags: [], organization: null,
    robotsPolicy: "index", ga4MeasurementId: null };
  const seo = await run(["--studio", "site-seo-read"], { studio: true, expectedMethod: "GET", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/site.seo.read`,
    result: { settings: { ...settings, newSetting: true }, version: "seo-v1", updatedAt: "now" } });
  assert.equal(seo.exitCode, 0, seo.stderr);
  assert.deepEqual(JSON.parse(seo.stdout), { settings, version: "seo-v1" });
  const redirects = [{ locale: "ja", fromPath: "/old-page", toPath: "/new-page" }];
  const read = await run(["--studio", "site-redirects-read"], { studio: true, expectedMethod: "GET", expectedUrl: `${origin}/api/edit/v2/sites/${siteId}/operations/site.redirects.read`,
    result: { redirects: redirects.map((entry) => ({ ...entry, note: "added later" })), version: "redirects-v1", count: 1 } });
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), { redirects, version: "redirects-v1" });
});
