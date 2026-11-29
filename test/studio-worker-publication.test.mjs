import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

async function accessFixture() {
  const issuer = `https://publication-route-${crypto.randomUUID()}.example`, audience = "publication-route-test", subject = "publication-route-subject", kid = "publication-route-key";
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const encode = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const input = `${encode({ alg: "RS256", kid, typ: "JWT" })}.${encode({ iss: issuer, aud: audience, sub: subject, email: "editor@example.test", type: "app", exp: now + 300, iat: now })}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(input));
  return { issuer, audience, subject, jwt: `${input}.${Buffer.from(signature).toString("base64url")}`,
    jwk: { ...await crypto.subtle.exportKey("jwk", pair.publicKey), kid, alg: "RS256", use: "sig" } };
}

test("Studio Worker routes publication history and rollback operations to the v1 editing API", async (t) => {
  const auth = await accessFixture();
  const bundled = await build({ entryPoints: [new URL("../studio/worker.ts", import.meta.url).pathname], bundle: true, format: "esm", platform: "node", target: "node22", write: false });
  const worker = (await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString("base64")}`)).default;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === `${auth.issuer}/cdn-cgi/access/certs`) return Response.json({ keys: [auth.jwk] });
    throw new Error("unexpected fetch");
  });

  const releaseId = "a".repeat(64);
  const env = {
    ACCESS_ISSUER: auth.issuer,
    ACCESS_AUDIENCE: auth.audience,
    CMS_OBJECTS: {},
    DB: { prepare(query) {
      return { bind(...values) { this.values = values; return this; },
        async first() {
          if (query.includes("SELECT s.project_id FROM sites AS s JOIN managed_sites AS ms")) return { project_id: "project-fixture" };
          if (query.includes("FROM project_members AS member")) return { slug: "publication-fixture", public_domain: null, site_name: "Publication fixture" };
          return null;
        },
        async all() { return { success: true, results: [{ current_release_id: releaseId, release_id: releaseId,
          created_at: 1_795_000_000, actor_name: "Fixture editor", changed_paths_json: "[]", changed_path_count: 0, current: 1 }] }; }
      };
    } }
  };
  const call = (operation) => worker.fetch(new Request(`https://studio.example/api/edit/v1/sites/publication-fixture/operations/${operation}`, {
    headers: { "Cf-Access-Jwt-Assertion": auth.jwt }
  }), env);

  const history = await call("site.publication-history");
  assert.equal(history.status, 200);
  assert.deepEqual(await history.json(), { currentReleaseId: releaseId, releases: [{ releaseId, createdAt: new Date(1_795_000_000_000).toISOString(),
    actorName: "Fixture editor", changedPaths: [], changedPathCount: 0, current: true }] });

  const rollbackWithWrongMethod = await call("site.publication-rollback");
  assert.equal(rollbackWithWrongMethod.status, 405, "the allowlisted rollback operation reaches its method check");
});
