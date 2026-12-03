import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ISSUER = "https://invitation-test.example";
const AUDIENCE = "invitation-test";
const STUDIO_ORIGIN = "https://studio.example.test";
const OWNER = "invitation-owner";
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "invitation-test", alg: "RS256", use: "sig" };
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../studio/worker.ts", import.meta.url))],
  bundle: true, format: "esm", platform: "node", target: "node22", write: false
});
const worker = (await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`)).default;

function accessToken(email) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${encode({ alg: "RS256", kid: jwk.kid, typ: "JWT" })}.${encode({ iss: ISSUER, aud: AUDIENCE, sub: OWNER, email, type: "app", exp: now + 600, iat: now })}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), pair.privateKey).toString("base64url")}`;
}

function fixture(t, send) {
  const statements = [];
  const sent = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    assert.equal(String(input), `${ISSUER}/cdn-cgi/access/certs`);
    return Response.json({ keys: [jwk] });
  });
  const env = {
    ACCESS_ISSUER: ISSUER,
    ACCESS_AUDIENCE: AUDIENCE,
    STUDIO_ORIGIN,
    ASSETS: { async fetch() { return new Response("unused"); } },
    DB: {
      prepare(sql) {
        return {
          sql,
          bind(...values) { this.values = values; return this; },
          async first() {
            assert.match(sql, /SELECT 1 AS archived FROM projects/u);
            return null;
          }
        };
      },
      async batch(batchStatements) {
        statements.push(...batchStatements);
        return [
          { success: true, results: [{ project_name: "鎌倉サイト", site_name: "NIHO Studio" }] },
          { success: true, meta: { changes: 1 } },
          { success: true, meta: { changes: 1 } }
        ];
      }
    }
  };
  if (send) env.EMAIL = { async send(message) { sent.push(message); return send(message); } };
  return { env, sent, statements };
}

async function invite(t, env, email = "new.member@example.test", expiresInDays = 7) {
  const response = await worker.fetch(new Request(`${STUDIO_ORIGIN}/api/projects/kamakura-project/sites/kamakura-site/invitations`, {
    method: "POST",
    headers: {
      "Cf-Access-Jwt-Assertion": accessToken("owner@example.test"),
      "Content-Type": "application/json",
      Origin: STUDIO_ORIGIN,
      "Sec-Fetch-Site": "same-origin"
    },
    body: JSON.stringify({ email, role: "editor", expiresInDays })
  }), env);
  return { response, body: await response.json() };
}

test("owner invitations send a one-time acceptance link from the configured Studio origin", async (t) => {
  const { env, sent, statements } = fixture(t, async () => undefined);
  const { response, body } = await invite(t, env);

  assert.equal(response.status, 201);
  assert.equal(body.status, "created");
  assert.equal(body.deliveryStatus, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "new.member@example.test");
  assert.equal(sent[0].from, "no-reply@studio-mail.niho.life");
  assert.equal(sent[0].subject, "【NIHO Web Studio】鎌倉サイト への招待");

  const link = new URL(body.invitationUrl);
  assert.equal(link.origin, STUDIO_ORIGIN);
  assert.equal(link.pathname, "/projects/kamakura-project/sites/kamakura-site/invite");
  assert.match(link.searchParams.get("token") ?? "", /^[A-Za-z0-9_-]{43}$/u);
  assert.ok(sent[0].text.includes(body.invitationUrl));
  assert.ok(sent[0].html.includes(`href="${body.invitationUrl}"`));
  assert.ok(sent[0].text.includes("この招待は作成から7日間有効です。"));

  const insert = statements[1];
  assert.equal(insert.values[4], "new.member@example.test");
  assert.equal(insert.values[8] - insert.values[7], 7 * 86_400);
  assert.equal(insert.values[6], createHash("sha256").update(link.searchParams.get("token")).digest("hex"));
  assert.equal(insert.values.includes(link.searchParams.get("token")), false);
});

test("owner invitations reject any expiry other than seven days", async (t) => {
  const { env, sent, statements } = fixture(t, async () => undefined);

  for (const expiresInDays of [1, 3, 8]) {
    const { response } = await invite(t, env, `member-${expiresInDays}@example.test`, expiresInDays);
    assert.equal(response.status, 400);
  }

  assert.equal(sent.length, 0);
  assert.equal(statements.length, 0);
});

test("email delivery errors keep the invitation available as a manual URL fallback", async (t) => {
  const { env, sent, statements } = fixture(t, async () => { throw new Error("private provider detail"); });
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args));
  const { response, body } = await invite(t, env);

  assert.equal(response.status, 201);
  assert.equal(body.status, "created");
  assert.equal(body.deliveryStatus, "failed");
  assert.equal(sent.length, 1);
  assert.equal(statements.length, 3);
  assert.equal(warnings.length, 0);
  assert.ok(new URL(body.invitationUrl).searchParams.get("token"));
});

test("missing Email Service binding creates a manual invitation without sending", async (t) => {
  const { env, sent, statements } = fixture(t, null);
  const { response, body } = await invite(t, env);

  assert.equal(response.status, 201);
  assert.equal(body.deliveryStatus, "not_configured");
  assert.equal(sent.length, 0);
  assert.equal(statements.length, 3);
  assert.ok(new URL(body.invitationUrl).searchParams.get("token"));
});
