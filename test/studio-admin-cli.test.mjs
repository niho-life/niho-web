import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const cli = fileURLToPath(new URL("../cli/niho-edit.mjs", import.meta.url));
const studioOrigin = "https://studio.example.test";
const invitationUrl = `${studioOrigin}/projects/project-1/sites/site-1/invite?token=${"a".repeat(43)}`;
// addedLater は、応答に後からキーが増えても読めることの確認。
const directory = {
  status: "ready",
  addedLater: true,
  entries: [{
    addedLater: true,
    project: { id: "project-1", name: "テストプロジェクト", addedLater: true,
      site: { id: "site-1", name: "テストプロジェクト", domains: ["https://project.example.test"], addedLater: true },
      members: [{ userId: "member-1", displayName: "Owner", addedLater: true }] },
    summary: { projectId: "project-1", siteId: "site-1", publicationStatus: "published", publishedUrl: "https://project.example.test/", thumbnail: null, updatedAt: null, lastAccessedAt: null,
      addedLater: true, members: { status: "ready", addedLater: true, data: [{ displayName: "Owner", role: "owner", addedLater: true }] } }
  }]
};

function preloadSource() {
  return `globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    if (init.credentials !== "omit" || init.cache !== "no-store" || init.redirect !== "manual" || init.referrerPolicy !== "no-referrer") throw new Error("unsafe request options");
    if (headers.get("cf-access-token") !== process.env.STUDIO_ADMIN_EXPECT_TOKEN || headers.get("Authorization")) throw new Error("wrong auth headers");
    if (headers.get("X-Studio-CMS-Version") !== "2") throw new Error("missing Studio header");
    if (url.pathname === "/api/projects" && init.method === "GET") {
      if (process.env.STUDIO_ADMIN_REDIRECT === "1") return new Response(null, { status: 302, headers: { Location: "https://other.example.test/" } });
      return Response.json(${JSON.stringify(directory)});
    }
    if (url.pathname === "/api/projects" && init.method === "POST") {
      if (headers.get("Origin") !== ${JSON.stringify(studioOrigin)} || headers.get("Sec-Fetch-Site") !== "same-origin" || headers.get("Content-Type") !== "application/json") throw new Error("missing same-origin boundary");
      const body = JSON.parse(init.body);
      if (body.title !== "新しい施設" || body.slug !== "new-place" || body.locale !== "ja") throw new Error("wrong project request");
      return Response.json({ status: "created", projectId: "project-2", siteId: "site-2", editorPath: "/ignored", addedLater: true }, { status: 201 });
    }
    if (url.pathname === "/api/projects/project-1/sites/site-1/membership" && init.method === "GET") {
      if (process.env.STUDIO_ADMIN_FORBIDDEN === "1") return Response.json({ error: "forbidden" }, { status: 403 });
      return Response.json({ status: "ready", projectName: "テストプロジェクト", siteName: "テストプロジェクト", members: [
        { subject: "member-1", email: "owner@example.test", role: "owner", displayName: "Owner", createdAt: "2026-12-01T00:00:00.000Z", isCurrent: true }
      ], invitations: [], ignoredLater: true });
    }
    if (url.pathname === "/api/projects/project-1/sites/site-1/invitations" && init.method === "POST") {
      if (headers.get("Origin") !== ${JSON.stringify(studioOrigin)} || headers.get("Sec-Fetch-Site") !== "same-origin" || headers.get("Content-Type") !== "application/json") throw new Error("missing same-origin boundary");
      const body = JSON.parse(init.body);
      if (body.email !== "staff@example.test" || body.role !== "editor" || body.expiresInDays !== 7) throw new Error("wrong invitation request");
      return Response.json({ status: "created", invitation: { id: "123e4567-e89b-42d3-a456-426614174000", email: body.email, role: body.role, expiresAt: "2026-12-24T00:00:00.000Z" }, invitationUrl: ${JSON.stringify(invitationUrl)}, deliveryStatus: "sent", ignoredLater: true }, { status: 201 });
    }
    if (url.pathname === "/api/projects/project-1/sites/site-1/invitations/revoke" && init.method === "POST") {
      if (headers.get("Origin") !== ${JSON.stringify(studioOrigin)} || headers.get("Sec-Fetch-Site") !== "same-origin") throw new Error("missing same-origin boundary");
      if (JSON.parse(init.body).invitationId !== "123e4567-e89b-42d3-a456-426614174000") throw new Error("wrong revoke request");
      return Response.json({ status: "revoked", ignoredLater: true });
    }
    if (url.pathname === "/api/projects/project-1/sites/site-1/members/role" && init.method === "POST") {
      if (headers.get("Origin") !== ${JSON.stringify(studioOrigin)} || headers.get("Sec-Fetch-Site") !== "same-origin") throw new Error("missing same-origin boundary");
      const body = JSON.parse(init.body);
      if (body.subject !== "member-2" || body.role !== "owner") throw new Error("wrong role request");
      return Response.json({ status: "changed", ignoredLater: true });
    }
    if (url.pathname === "/api/projects/project-1/sites/site-1/members/remove" && init.method === "POST") {
      if (headers.get("Origin") !== ${JSON.stringify(studioOrigin)} || headers.get("Sec-Fetch-Site") !== "same-origin") throw new Error("missing same-origin boundary");
      if (JSON.parse(init.body).subject !== "member-2") throw new Error("wrong remove request");
      return Response.json({ status: "removed", ignoredLater: true });
    }
    throw new Error("unexpected URL or method: " + init.method + " " + url.pathname);
  };`;
}

async function runCli(t, args, { serviceAuth = false, redirect = false, forbidden = false, token = "fixture-access-token" } = {}) {
  const directoryPath = await mkdtemp(join(tmpdir(), "niho-studio-admin-"));
  t.after(() => rm(directoryPath, { recursive: true, force: true }));
  const preloadPath = join(directoryPath, "preload.mjs");
  await writeFile(preloadPath, preloadSource());
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["NIHO_EDIT_TOKEN", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"].includes(key)));
  env.NIHO_EDIT_TOKEN = token;
  env.STUDIO_ADMIN_EXPECT_TOKEN = token;
  if (redirect) env.STUDIO_ADMIN_REDIRECT = "1";
  if (forbidden) env.STUDIO_ADMIN_FORBIDDEN = "1";
  if (serviceAuth) {
    env.CF_ACCESS_CLIENT_ID = "fixture.access.client";
    env.CF_ACCESS_CLIENT_SECRET = "fixture-secret";
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", pathToFileURL(preloadPath).href, cli, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
}

const baseArgs = ["--studio", "--origin", studioOrigin];

test("Studio CLI lists projects through the authenticated directory API", async (t) => {
  const result = await runCli(t, [...baseArgs, "projects"]);
  assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
  assert.deepEqual(JSON.parse(result.stdout), { status: "ready", entries: [{
    project: { id: "project-1", name: "テストプロジェクト", site: { id: "site-1", name: "テストプロジェクト", domains: ["https://project.example.test"] }, members: [{ displayName: "Owner" }] },
    summary: { projectId: "project-1", siteId: "site-1", publicationStatus: "published", publishedUrl: "https://project.example.test/", updatedAt: null,
      members: { status: "ready", data: [{ displayName: "Owner", role: "owner" }] } }
  }] });
});

test("Studio CLI creates a project only after explicit confirmation", async (t) => {
  const args = [...baseArgs, "project-create", "--title", "新しい施設", "--slug", "new-place", "--locale", "ja", "--confirm"];
  const result = await runCli(t, args);
  assert.equal(result.exitCode, 0, `${result.stderr}\n${result.stdout}`);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output, { apiVersion: "v1", httpStatus: 201, operation: "project.create", result: { status: "created", projectId: "project-2", siteId: "site-2", editorPath: "/projects/project-2/sites/site-2/editor" } });
});

test("Studio CLI requires confirmation before project creation and rejects Service Auth", async (t) => {
  const args = [...baseArgs, "project-create", "--title", "新しい施設", "--slug", "new-place"];
  const unconfirmed = await runCli(t, args);
  assert.equal(unconfirmed.exitCode, 1);
  assert.equal(JSON.parse(unconfirmed.stdout).result.error, "confirmation_required");
  const service = await runCli(t, [...baseArgs, "projects"], { serviceAuth: true });
  assert.equal(service.exitCode, 1);
  assert.equal(JSON.parse(service.stdout).result.error, "human_access_required");
});

test("Studio CLI rejects invalid inputs, preserves owner API denials, and refuses redirects", async (t) => {
  const invalid = await runCli(t, [...baseArgs, "project-create", "--title", "New place", "--slug", "Bad-Slug", "--confirm"]);
  assert.equal(invalid.exitCode, 1);
  assert.equal(JSON.parse(invalid.stdout).result.error, "invalid_arguments");

  const denied = await runCli(t, [...baseArgs, "--site", "site-1", "members", "list"], { forbidden: true });
  assert.equal(denied.exitCode, 1);
  assert.equal(JSON.parse(denied.stdout).httpStatus, 403);
  assert.equal(JSON.parse(denied.stdout).result.error, "forbidden");

  const redirected = await runCli(t, [...baseArgs, "projects"], { redirect: true });
  assert.equal(redirected.exitCode, 1);
  assert.equal(JSON.parse(redirected.stdout).result.error, "redirect_response");
});

test("Studio CLI lists members and keeps invitation bearer URLs hidden by default", async (t) => {
  const listing = await runCli(t, [...baseArgs, "--site", "site-1", "members", "list"]);
  assert.equal(listing.exitCode, 0, `${listing.stderr}\n${listing.stdout}`);
  assert.deepEqual(JSON.parse(listing.stdout), { status: "ready", projectName: "テストプロジェクト", siteName: "テストプロジェクト",
    members: [{ subject: "member-1", email: "owner@example.test", role: "owner", displayName: "Owner", createdAt: "2026-12-01T00:00:00.000Z", isCurrent: true }], invitations: [] });

  const inviteArgs = [...baseArgs, "--site", "site-1", "members", "invite", "--email", "staff@example.test", "--confirm"];
  const hidden = await runCli(t, inviteArgs);
  assert.equal(hidden.exitCode, 0, `${hidden.stderr}\n${hidden.stdout}`);
  assert.doesNotMatch(hidden.stdout, /a{20}/u);
  assert.equal(JSON.parse(hidden.stdout).result.invitationUrlAvailable, false);
  const shown = await runCli(t, [...inviteArgs, "--show-invitation-url"]);
  assert.equal(shown.exitCode, 0, `${shown.stderr}\n${shown.stdout}`);
  assert.equal(JSON.parse(shown.stdout).result.invitationUrl, invitationUrl);
});

test("Studio CLI supports revoking invitations and changing or removing other members", async (t) => {
  const site = ["--site", "site-1"];
  const revoke = await runCli(t, [...baseArgs, ...site, "members", "revoke", "--invitation-id", "123e4567-e89b-42d3-a456-426614174000", "--confirm"]);
  assert.equal(revoke.exitCode, 0, `${revoke.stderr}\n${revoke.stdout}`);
  assert.equal(JSON.parse(revoke.stdout).result.status, "revoked");

  const role = await runCli(t, [...baseArgs, ...site, "members", "role", "--subject", "member-2", "--role", "owner", "--confirm"]);
  assert.equal(role.exitCode, 0, `${role.stderr}\n${role.stdout}`);
  assert.equal(JSON.parse(role.stdout).result.status, "changed");

  const remove = await runCli(t, [...baseArgs, ...site, "members", "remove", "--subject", "member-2", "--confirm"]);
  assert.equal(remove.exitCode, 0, `${remove.stderr}\n${remove.stdout}`);
  assert.equal(JSON.parse(remove.stdout).result.status, "removed");

  const subjectToken = `e30.${Buffer.from(JSON.stringify({ sub: "member-2" })).toString("base64url")}.c2ln`;
  const self = await runCli(t, [...baseArgs, ...site, "members", "remove", "--subject", "member-2", "--confirm"], { token: subjectToken });
  assert.equal(self.exitCode, 1);
  assert.equal(JSON.parse(self.stdout).httpStatus, 409);
  assert.equal(JSON.parse(self.stdout).result.error, "self_mutation_rejected");
});
