import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEditingSiteStylesEditRequest, siteStylesEdits } from "../dist/editing-site-styles.js";
import { parseSiteStylesWithFrame } from "../dist/site-frame.js";
import { parseSiteScripts, siteScriptObjectKey, siteScriptsForPage } from "../dist/site-scripts.js";
import { parseSiteStyles } from "../dist/site-styles.js";

const A = "a".repeat(64), B = "b".repeat(64);
const scripts = [
  { name: "global", sha256: A, bytes: 12 },
  { name: "home-motion", sha256: B, bytes: 34, pages: ["home"] }
];

test("SiteStyles keeps bounded script metadata outside PageDocument and the canvas style parser", () => {
  assert.deepEqual(parseSiteScripts(scripts), scripts);
  assert.deepEqual(parseSiteStylesWithFrame({ tokens: {}, scripts }).scripts, scripts);
  assert.equal(parseSiteStyles({ tokens: {}, scripts }).scripts, undefined, "canvas inputs never receive executable script metadata");
  assert.deepEqual(siteScriptsForPage(scripts, "home").map(({ name }) => name), ["global", "home-motion"]);
  assert.deepEqual(siteScriptsForPage(scripts, "about").map(({ name }) => name), ["global"]);
  assert.equal(siteScriptObjectKey("site-a", A), `sites/site-a/scripts/${A}.js`);
});

test("site script metadata rejects unsafe names, hashes, duplicates and quotas", () => {
  assert.throws(() => parseSiteScripts([{ ...scripts[0], name: "../bad" }]));
  assert.throws(() => parseSiteScripts([{ ...scripts[0], sha256: "A".repeat(64) }]));
  assert.throws(() => parseSiteScripts([scripts[0], { ...scripts[0], sha256: B }]));
  assert.throws(() => parseSiteScripts([{ ...scripts[0], bytes: 256 * 1024 + 1 }]));
  assert.throws(() => parseSiteScripts(Array.from({ length: 16 }, (_, index) => ({
    name: `s${index}`, sha256: index.toString(16).padStart(64, "0"), bytes: 70 * 1024
  }))));
  assert.throws(() => parseSiteScripts([{ ...scripts[0], pages: ["../home"] }]));
});

test("styles edit carries scripts as one ordered owner-gated edit", () => {
  assert.deepEqual(parseEditingSiteStylesEditRequest({ expectedVersion: "v1", edits: [{ type: "scripts", value: scripts }] }),
    { expectedVersion: "v1", edits: [{ type: "scripts", value: scripts }] });
  assert.deepEqual(siteStylesEdits({ scripts: [scripts[0]] }, { scripts }), [{ type: "scripts", value: scripts }]);
  assert.deepEqual(siteStylesEdits({ scripts }, { scripts: undefined }), [{ type: "scripts", value: [] }]);
});
