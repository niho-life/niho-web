import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: [new URL("../studio/managed-asset-library.ts", import.meta.url).pathname],
  bundle: true, format: "esm", platform: "node", target: "node22", write: false, logLevel: "silent"
});
const { createManagedAssetLibrary } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

test("the Studio asset library renames uploaded images through assets.update and keeps imported images read-only", async () => {
  const id = `img_${"b".repeat(24)}`, expectedVersion = `${"1".repeat(64)}.0`, signal = new AbortController().signal;
  const asset = { provider: "studio-upload", id, siteId: "site-a", kind: "image", status: "ready", name: "海の写真", alt: "鎌倉の海", mimeType: "image/png", bytes: 10,
    thumbnailUrl: "https://public.example/_niho/assets/x.png", version: `${"1".repeat(64)}.1`, updatedAt: "2026-12-02T00:00:00.000Z" };
  const calls = [], original = globalThis.fetch;
  let status = 200;
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), init.method, JSON.parse(init.body)]);
    const body = status === 200 ? { status: "saved", asset } : status === 409 ? { status: "conflict" } : { status: "rejected", reason: "invalid" };
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  try {
    const library = createManagedAssetLibrary("site-a"), reference = { provider: "studio-upload", id };
    const saved = await library.updateAsset({ siteId: "site-a", reference, expectedVersion, changes: { name: "海の写真", alt: "鎌倉の海" } }, signal);
    assert.equal(saved.status, "saved"); assert.equal(saved.asset.name, "海の写真");
    assert.deepEqual(calls[0], [`/api/edit/v2/sites/site-a/operations/assets.update/studio-upload/${id}`, "PUT", { expectedVersion, changes: { name: "海の写真", alt: "鎌倉の海" } }]);
    status = 409;
    assert.deepEqual(await library.updateAsset({ siteId: "site-a", reference, expectedVersion, changes: { name: "古い版" } }, signal), { status: "conflict" });
    status = 400;
    assert.deepEqual(await library.updateAsset({ siteId: "site-a", reference, expectedVersion, changes: { folderId: null } }, signal), { status: "rejected", reason: "invalid" });
    const before = calls.length;
    assert.deepEqual(await library.updateAsset({ siteId: "site-a", reference: { provider: "kamakura-source", id: "legacy-1" }, expectedVersion: "legacy", changes: { name: "x" } }, signal),
      { status: "rejected", reason: "permission" });
    assert.equal(calls.length, before, "imported images are not sent");
    await assert.rejects(library.updateAsset({ siteId: "site-b", reference, expectedVersion, changes: { name: "x" } }, signal), "another site's asset is refused");
  } finally { globalThis.fetch = original; }
});
