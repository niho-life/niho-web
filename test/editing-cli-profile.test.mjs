import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EDITING_OPERATIONS } from "@niho/web/editing-api";
import { accessTokenSubject, readProfile, selectSiteByPublicOrigin, writeProfile } from "../cli/niho-edit-profile.mjs";

const cli = fileURLToPath(new URL("../cli/niho-edit.mjs", import.meta.url));
const studioOrigin = "https://studio.example.test";
const publicOrigin = "https://public.example.test";
const subject = "access-subject-fixture";
const siteId = "siteFixture";
const abilities = ["pages.read", "pages.apply", "site.publish"].map((id) => EDITING_OPERATIONS.find((operation) => operation.id === id));

function accessToken(tokenSubject = subject, exp = Math.floor(Date.now() / 1000) + 3600) {
  return `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: tokenSubject, exp })).toString("base64url")}.fixture`;
}

function entry({ id = siteId, domain = publicOrigin, publishedUrl = `${publicOrigin}/home`, projectId = "projectFixture" } = {}) {
  return { project: { id: projectId, name: `Project ${projectId}`, site: { id, name: `Site ${id}`, domains: [domain] }, members: [] },
    summary: { projectId, siteId: id, publicationStatus: "published", publishedUrl, thumbnail: null, updatedAt: null, lastAccessedAt: null } };
}

const directory = (entries = [entry()]) => ({ status: "ready", entries });

async function fixtureCloudflared(directoryPath, token = accessToken()) {
  const bin = join(directoryPath, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "cloudflared"), [
    "#!/bin/sh",
    `[ "$1" = access ] && [ "$2" = token ] && [ "$3" = --app ] && [ "$4" = ${studioOrigin} ] || exit 90`,
    `printf '%s\\n' '${token}'`
  ].join("\n"), { mode: 0o755 });
  return bin;
}

function preloadSource({ sessionSubject = subject, entries = [entry()], operations = abilities, forbidFetch = false } = {}) {
  const responses = {
    [`${studioOrigin}/api/session`]: { status: "authenticated", subject: sessionSubject, email: "staff@example.test" },
    [`${studioOrigin}/api/projects`]: directory(entries),
    [`${studioOrigin}/api/edit/v1/sites/${siteId}/capabilities`]: { apiVersion: "v1", siteId, operations }
  };
  return `Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
let calls = 0;
globalThis.fetch = async (url, init) => {
  calls++;
  if (${JSON.stringify(forbidFetch)}) throw new Error("fetch forbidden");
  const body = ${JSON.stringify(responses)}[String(url)];
  if (!body) throw new Error("unexpected URL: " + url);
  const headers = new Headers(init.headers);
  if (init.method !== "GET" || init.credentials !== "omit" || init.redirect !== "manual") throw new Error("unsafe request");
  if (!headers.get("cf-access-token") || headers.get("Authorization")) throw new Error("wrong auth headers");
  return Response.json(body);
};
process.on("beforeExit", () => { if (${JSON.stringify(forbidFetch)} && calls !== 0) throw new Error("unexpected fetch"); });`;
}

async function runCli(home, bin, args, preload, stdin = "") {
  const preloadFile = join(home, `preload-${Math.random().toString(16).slice(2)}.mjs`);
  await writeFile(preloadFile, preload);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !["NIHO_EDIT_TOKEN", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"].includes(name)));
  Object.assign(env, { HOME: home, PATH: `${bin}:${process.env.PATH ?? ""}` });
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", pathToFileURL(preloadFile).href, cli, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.end(stdin);
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
}

test("profile selector uses normalized exact public origins and rejects ambiguous matches", () => {
  assert.equal(selectSiteByPublicOrigin(directory(), `${publicOrigin}/news?preview=1#top`).siteId, siteId);
  assert.equal(selectSiteByPublicOrigin(directory([entry({ domain: "https://other.example.test", publishedUrl: `${publicOrigin}/published/home` })]), publicOrigin).siteId, siteId);
  assert.throws(() => selectSiteByPublicOrigin(directory(), "https://public.example.test.evil.test"), /site_not_found/u);
  assert.throws(() => selectSiteByPublicOrigin(directory([entry(), entry({ id: "siteOther", projectId: "projectOther" })]), publicOrigin), /ambiguous_site/u);
});

test("profile persistence is owner-only and stores no token or email", async () => {
  const root = await mkdtemp(join(tmpdir(), "niho-profile-file-")), path = join(root, "nested", "edit-profile.json");
  try {
    await writeProfile({ version: 1, origin: studioOrigin, siteId, subject }, path);
    assert.deepEqual(await readProfile(path), { version: 1, origin: studioOrigin, siteId, subject });
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal((await stat(join(root, "nested"))).mode & 0o777, 0o700);
    const source = await readFile(path, "utf8");
    assert.doesNotMatch(source, /token|staff@example/u);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("setup verifies identity, exact membership and all abilities before persisting the profile", async () => {
  const home = await mkdtemp(join(tmpdir(), "niho-profile-setup-"));
  try {
    const bin = await fixtureCloudflared(home), result = await runCli(home, bin,
      ["setup", "--origin", studioOrigin, "--site-url", `${publicOrigin}/about`], preloadSource(), "yes\n");
    assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
    assert.match(result.stdout, new RegExp(`Site: Site ${siteId} \\(${siteId}\\)`, "u"));
    assert.match(result.stdout, /pages\.read=true pages\.edit=true site\.publish=true/u);
    const path = join(home, ".config", "niho-web", "edit-profile.json");
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { version: 1, origin: studioOrigin, siteId, subject });
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(accessToken().replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("setup does not create a profile for the wrong identity, ambiguous site, or insufficient token scope", async () => {
  const cases = [
    { name: "wrong identity", preload: preloadSource({ sessionSubject: "different-subject" }), error: "profile_account_mismatch" },
    { name: "ambiguous site", preload: preloadSource({ entries: [entry(), entry({ id: "siteOther", projectId: "projectOther" })] }), error: "ambiguous_site" },
    { name: "missing publish", preload: preloadSource({ operations: abilities.filter(({ id }) => id !== "site.publish") }), error: "insufficient_permissions" }
  ];
  for (const item of cases) {
    const home = await mkdtemp(join(tmpdir(), "niho-profile-reject-"));
    try {
      const bin = await fixtureCloudflared(home), result = await runCli(home, bin,
        ["setup", "--origin", studioOrigin, "--site-url", publicOrigin], item.preload, "yes\n");
      assert.equal(result.exitCode, 1, `${item.name}: ${result.stderr}\n${result.stdout}`);
      assert.equal(JSON.parse(result.stdout).result.error, item.error, item.name);
      await assert.rejects(readFile(join(home, ".config", "niho-web", "edit-profile.json")), { code: "ENOENT" });
    } finally { await rm(home, { recursive: true, force: true }); }
  }
});

test("profile commands reject auth overrides and a cached token from another account before fetch", async () => {
  const home = await mkdtemp(join(tmpdir(), "niho-profile-account-"));
  try {
    const profile = join(home, ".config", "niho-web", "edit-profile.json");
    await writeProfile({ version: 1, origin: studioOrigin, siteId, subject }, profile);
    const bin = await fixtureCloudflared(home, accessToken("different-subject"));
    const mismatch = await runCli(home, bin, ["--profile", "read", "home", "--locale", "ja"], preloadSource({ forbidFetch: true }));
    assert.equal(mismatch.exitCode, 1);
    assert.equal(JSON.parse(mismatch.stdout).result.error, "profile_account_mismatch");

    const preload = preloadSource({ forbidFetch: true });
    const preloadFile = join(home, "override-preload.mjs"); await writeFile(preloadFile, preload);
    const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ""}`, NIHO_EDIT_TOKEN: accessToken() };
    const override = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", pathToFileURL(preloadFile).href, cli, "--profile", "auth", "status"], { env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = ""; child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
      child.once("error", reject); child.once("close", (exitCode) => resolve({ exitCode, stdout }));
    });
    assert.equal(override.exitCode, 1);
    assert.equal(JSON.parse(override.stdout).result.error, "profile_auth_override");
    assert.equal(accessTokenSubject(accessToken()), subject);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("auth status uses only read calls and reports cached identity, target and abilities", async () => {
  const home = await mkdtemp(join(tmpdir(), "niho-profile-status-"));
  try {
    await writeProfile({ version: 1, origin: studioOrigin, siteId, subject }, join(home, ".config", "niho-web", "edit-profile.json"));
    const bin = await fixtureCloudflared(home), result = await runCli(home, bin, ["auth", "status"], preloadSource());
    assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
    const output = JSON.parse(result.stdout);
    assert.deepEqual(output.abilities, { "pages.read": true, "pages.edit": true, "site.publish": true });
    assert.equal(output.account.subject, subject);
    assert.equal(output.site.id, siteId);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(accessToken().replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("a setup profile cannot publish the whole site's changes", async () => {
  const home = await mkdtemp(join(tmpdir(), "niho-profile-publish-"));
  try {
    const bin = await fixtureCloudflared(home);
    const result = await runCli(home, bin, ["--profile", "publish"], preloadSource({ forbidFetch: true }));
    assert.equal(result.exitCode, 1);
    assert.equal(JSON.parse(result.stdout).result.error, "profile_publication_selection_required");
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("a normal --profile Studio command fixes the saved target and uses only the cached Access token", async () => {
  const home = await mkdtemp(join(tmpdir(), "niho-profile-command-"));
  try {
    await writeProfile({ version: 1, origin: studioOrigin, siteId, subject }, join(home, ".config", "niho-web", "edit-profile.json"));
    const token = accessToken(), bin = await fixtureCloudflared(home, token);
    const page = { schemaVersion: 1, siteId, pageId: "home", locale: "ja", revision: 1, title: "Home", tokens: {}, body: [] };
    const preload = `globalThis.fetch = async (url, init) => {
      if (String(url) !== ${JSON.stringify(`${studioOrigin}/api/edit/v1/sites/${siteId}/operations/pages.read/home?locale=ja`)}) throw new Error("unexpected target");
      const headers = new Headers(init.headers);
      if (headers.get("cf-access-token") !== ${JSON.stringify(token)} || headers.get("Authorization")) throw new Error("wrong auth");
      if (headers.get("X-Studio-CMS-Version") !== "2") throw new Error("missing Studio mode");
      return Response.json({ document: ${JSON.stringify(page)}, version: "v1" });
    };`;
    const result = await runCli(home, bin, ["--profile", "read", "home", "--locale", "ja"], preload);
    assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
    assert.deepEqual(JSON.parse(result.stdout), { document: page, version: "v1" });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("profile auth login requires a TTY and refreshes an expired cached token before verification", async () => {
  const home = await mkdtemp(join(tmpdir(), "niho-profile-login-"));
  try {
    await writeProfile({ version: 1, origin: studioOrigin, siteId, subject }, join(home, ".config", "niho-web", "edit-profile.json"));
    const bin = join(home, "bin"), marker = join(home, "logged-in"), fresh = accessToken(), expired = accessToken(subject, 1);
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "cloudflared"), [
      "#!/bin/sh",
      `if [ "$1" = access ] && [ "$2" = token ] && [ "$3" = --app ] && [ "$4" = ${studioOrigin} ]; then`,
      `  if [ -f "$NIHO_TEST_LOGIN_MARKER" ]; then printf '%s\\n' '${fresh}'; else printf '%s\\n' '${expired}'; fi`,
      "  exit 0",
      "fi",
      `if [ "$1" = access ] && [ "$2" = login ] && [ "$3" = --quiet ] && [ "$4" = ${studioOrigin} ]; then : > "$NIHO_TEST_LOGIN_MARKER"; exit 0; fi`,
      "exit 90"
    ].join("\n"), { mode: 0o755 });
    const preload = preloadSource();
    const preloadFile = join(home, "login-preload.mjs"); await writeFile(preloadFile, preload);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !["NIHO_EDIT_TOKEN", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"].includes(name)));
    Object.assign(env, { HOME: home, PATH: `${bin}:${process.env.PATH ?? ""}`, NIHO_TEST_LOGIN_MARKER: marker });
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", pathToFileURL(preloadFile).href, cli, "--profile", "auth", "login"], { env, stdio: ["pipe", "pipe", "pipe"] });
      child.stdin.end("");
      let stdout = "", stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
      child.once("error", reject); child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
    });
    assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
    assert.equal(JSON.parse(result.stdout).status, "authenticated");
    assert.equal((await stat(marker)).isFile(), true);
  } finally { await rm(home, { recursive: true, force: true }); }
});
