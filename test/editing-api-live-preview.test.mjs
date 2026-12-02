import assert from "node:assert/strict";
import { test } from "node:test";
import { createPageEditingApi, parseEditingApiDiscovery } from "@niho/web/editing-api";
import { createPageEditingApiClient } from "@niho/web/editing-client";

const origin = "https://studio.example";
const siteId = "demo-site";
const base = origin + "/api/edit/v1/sites/" + siteId;
const previewUrl = "https://preview.example/live/demo-site/?token=AAAAAAAAAAAAAAAAAAAAAA";
const issuedAt = "2026-12-02T12:00:00.000Z";
const initial = { enabled: false, url: null, version: 0, issuedAt: null, issuedBy: null };

function fixture({ supported = true, extraClientField = false, extraHostField = false } = {}) {
  let snapshot = initial;
  let writes = 0;
  const api = createPageEditingApi({
    async authenticate(request) {
      const subject = request.headers.get("Authorization");
      return subject ? { kind: "human", subject } : null;
    },
    async authorize(actor, capability, scope) {
      if (scope.siteId !== siteId || !["owner", "editor"].includes(actor.subject)) return false;
      if (capability === "pages.read" || capability === "site.settings.read") return true;
      return capability === "site.settings.write" && scope.livePreviewWrite && actor.subject === "owner";
    },
    async readPage() { return null; },
    async savePage() { return { status: "conflict" }; },
    ...(supported ? {
      livePreview: {
        async read() { return extraHostField ? { ...snapshot, futureField: true } : snapshot; },
        async issue(actor, _siteId, { expectedVersion }) {
          writes++;
          if (snapshot.version !== expectedVersion) return { status: "conflict" };
          snapshot = { enabled: true, version: expectedVersion + 1, url: previewUrl, issuedAt, issuedBy: actor.subject };
          return { status: "issued", ...snapshot };
        },
        async disable(_actor, _siteId, { expectedVersion }) {
          writes++;
          if (snapshot.version !== expectedVersion) return { status: "conflict" };
          const version = snapshot.enabled ? expectedVersion + 1 : expectedVersion;
          snapshot = { ...snapshot, enabled: false, url: null, version };
          return { status: "disabled", enabled: false, version };
        }
      }
    } : {})
  });
  const dispatch = (path, { actor = "owner", method = "GET", body, contentLength } = {}) => api(new Request(base + path, {
    method,
    headers: {
      ...(actor ? { Authorization: actor } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(contentLength ? { "Content-Length": contentLength } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  }));
  const client = createPageEditingApiClient({
    origin, siteId, preferLegacyDiscovery: true, headers: { Authorization: "owner" },
    async fetch(url, options) {
      const response = await api(new Request(url, options));
      if (!extraClientField || !new URL(url).pathname.includes("/operations/") || !response.ok) return response;
      return Response.json({ ...await response.json(), futureField: true });
    }
  });
  return { dispatch, client, writeCalls: () => writes };
}

test("site.live-preview discovers read for editors and all operations for owners", async () => {
  const filter = ({ id }) => id.startsWith("site.live-preview.");
  for (const [actor, expected] of [
    ["owner", [["read", "GET", "site.settings.read"], ["issue", "POST", "site.settings.write"], ["disable", "POST", "site.settings.write"]]],
    ["editor", [["read", "GET", "site.settings.read"]]]
  ]) {
    const { dispatch } = fixture();
    const response = await dispatch("/capabilities", { actor });
    const operations = parseEditingApiDiscovery(await response.json(), siteId).operations.filter(filter);
    assert.deepEqual(operations.map(({ id, method, capability }) => [id.split(".").at(-1), method, capability]), expected);
    for (const operation of operations.filter(({ method }) => method === "POST")) {
      assert.deepEqual(operation.inputSchema.required, ["expectedVersion"]);
      assert.equal(operation.inputSchema.properties.expectedVersion.type, "integer");
    }
  }
  const { dispatch } = fixture({ supported: false });
  assert.equal((await (await dispatch("/capabilities")).json()).operations.some(filter), false);
  assert.equal((await dispatch("/operations/site.live-preview.read")).status, 404);
});

test("site.live-preview rejects invalid inputs and enforces the authorization scope", async () => {
  const { dispatch, writeCalls } = fixture();
  const read = "/operations/site.live-preview.read";
  const issue = "/operations/site.live-preview.issue";
  const disable = "/operations/site.live-preview.disable";
  assert.equal((await dispatch(read, { actor: null })).status, 401);
  assert.equal((await dispatch(read, { actor: "nonmember" })).status, 403);
  assert.equal((await dispatch(read, { actor: "editor" })).status, 200);
  assert.equal((await dispatch(read, { contentLength: "1" })).status, 400);
  assert.equal((await dispatch(read + "?enabled=true")).status, 400);
  assert.equal((await dispatch(issue)).status, 405);
  for (const path of [issue, disable]) {
    assert.equal((await dispatch(path, { actor: "editor", method: "POST", body: { expectedVersion: 0 } })).status, 403);
    for (const body of [{}, { expectedVersion: -1 }, { expectedVersion: 0.5 }, { expectedVersion: "0" },
      { expectedVersion: Number.MAX_SAFE_INTEGER + 1 }, { expectedVersion: 0, siteId: "other-site" }]) {
      assert.equal((await dispatch(path, { method: "POST", body })).status, 400, JSON.stringify(body));
    }
  }
  assert.equal(writeCalls(), 0);
  const response = await dispatch(read);
  assert.deepEqual(await response.json(), initial);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("live preview client runs the CAS lifecycle and ignores unknown response fields", async () => {
  const { client } = fixture({ extraClientField: true });
  assert.deepEqual(await client.readSiteLivePreview(), initial);
  const issued = { status: "issued", enabled: true, version: 1, url: previewUrl, issuedAt, issuedBy: "owner" };
  assert.deepEqual(await client.issueSiteLivePreview({ expectedVersion: 0 }), issued);
  const { status: _status, ...snapshot } = issued;
  assert.deepEqual(await client.readSiteLivePreview(), snapshot);
  assert.deepEqual(await client.issueSiteLivePreview({ expectedVersion: 0 }), { status: "conflict" });
  assert.deepEqual(await client.disableSiteLivePreview({ expectedVersion: 0 }), { status: "conflict" });
  assert.deepEqual(await client.disableSiteLivePreview({ expectedVersion: 1 }), { status: "disabled", enabled: false, version: 2 });
  assert.deepEqual(await client.readSiteLivePreview(), { ...snapshot, enabled: false, url: null, version: 2 });
});

test("site.live-preview rejects an out-of-contract host result", async () => {
  const { dispatch } = fixture({ extraHostField: true });
  const response = await dispatch("/operations/site.live-preview.read");
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "host_contract_violation" });
});
