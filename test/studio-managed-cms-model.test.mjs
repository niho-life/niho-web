import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const directory = mkdtempSync(path.join(os.tmpdir(), "studio-managed-cms-model-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const bundle = path.join(directory, "model.mjs");
await build({
  entryPoints: [fileURLToPath(new URL("../studio/managed-cms-model.ts", import.meta.url))],
  bundle: true, format: "esm", platform: "node", target: "node22", outfile: bundle, logLevel: "silent"
});
const { cmsDraftMatchesPublishedValues, cmsSameValueShape, redirectsForCmsRelease } = await import(pathToFileURL(bundle).href);

test("schema revision change compares raw rich text with its escaped published value", () => {
  const schema = { collections: [{ id: "posts", fields: [
    { fieldId: "body", type: "richText" }, { fieldId: "title", type: "text" }
  ] }] };
  const draft = { body: "<p>こんにちは & welcome</p>", title: "記事" };
  const published = { body: "&lt;p&gt;こんにちは &amp; welcome&lt;/p&gt;", title: "記事" };

  assert.equal(cmsDraftMatchesPublishedValues(schema, "posts", draft, published), true);
  assert.equal(cmsDraftMatchesPublishedValues(schema, "posts", { ...draft, title: "変更" }, published), false);
  assert.equal(cmsDraftMatchesPublishedValues(schema, "missing", draft, published), false);
});

test("a schema change that only renames, hides or reorders fields keeps the published comparison", () => {
  const field = (fieldId, extra = {}) => ({ fieldId, key: fieldId, label: fieldId, type: "text", placement: "side", ...extra });
  const published = { schemaRevision: "schema-1", collections: [{ id: "posts", fields: [field("title", { placement: "main", required: true }), field("legacy"), field("seo")] }] };
  const hidden = { schemaRevision: "schema-2", collections: [{ id: "posts", fields: [
    field("seo", { placement: "hidden", label: "検索結果のタイトル", hint: "空ならタイトル" }), field("title", { placement: "main", required: true, key: "headline" }), field("legacy", { placement: "hidden" })
  ] }] };
  assert.equal(cmsSameValueShape(published, published, "posts"), true);
  assert.equal(cmsSameValueShape(published, hidden, "posts"), true, "placement, label, hint, key and order do not change values");
  const typed = structuredClone(hidden);
  typed.collections[0].fields[0] = { ...typed.collections[0].fields[0], type: "longText", rows: 3 };
  assert.equal(cmsSameValueShape(published, typed, "posts"), false, "a type change needs the values compared under one schema");
  const required = structuredClone(hidden);
  required.collections[0].fields[2] = { ...required.collections[0].fields[2], required: true };
  assert.equal(cmsSameValueShape(published, required, "posts"), false);
  const added = structuredClone(hidden);
  added.collections[0].fields.push(field("added"));
  assert.equal(cmsSameValueShape(published, added, "posts"), false);
  const withPath = (schema, pathPrefix) => ({ ...schema, collections: [{ ...schema.collections[0], pathPrefix, slugField: "legacy" }] });
  assert.equal(cmsSameValueShape(withPath(published, "/cms/posts/"), withPath(hidden, "/cms/posts/"), "posts"), true);
  assert.equal(cmsSameValueShape(withPath(published, "/cms/posts/"), withPath(hidden, "/cms/news/"), "posts"), false, "a new list URL is an unpublished change");
  assert.equal(cmsSameValueShape(published, hidden, "missing"), false);
});

test("schema field order changes do not alter published value comparison", () => {
  const schema = { collections: [{ id: "posts", fields: [
    { fieldId: "body", type: "richText" }, { fieldId: "title", type: "text" }, { fieldId: "meta", type: "json" }
  ] }] };
  const draft = { body: "<p>本文</p>", title: "記事", meta: { tags: ["海", "朝"], image: { alt: "浜" } } };
  const published = { meta: { image: { alt: "浜" }, tags: ["海", "朝"] }, title: "記事", body: "&lt;p&gt;本文&lt;/p&gt;" };

  assert.equal(cmsDraftMatchesPublishedValues(schema, "posts", draft, published), true);
  assert.equal(cmsDraftMatchesPublishedValues(schema, "posts", { ...draft, meta: { ...draft.meta, tags: ["朝", "海"] } }, published), false);
});

test("publishing a new item path retargets historical redirects and withdrawal removes them", () => {
  const redirects = [
    { from: "/cms/posts/old", to: "/cms/posts/current" },
    { from: "/cms/posts/next", to: "/cms/posts/current" },
    { from: "/legacy", to: "/about", owner: "host" }
  ];
  assert.deepEqual(redirectsForCmsRelease(redirects, "/cms/posts/current", "/cms/posts/next", false), [
    { from: "/cms/posts/old", to: "/cms/posts/next" },
    { from: "/legacy", to: "/about", owner: "host" }
  ]);
  assert.deepEqual(redirectsForCmsRelease(redirects, "/cms/posts/current", "/cms/posts/next", true), [
    { from: "/legacy", to: "/about", owner: "host" }
  ]);
});

test("a historical path reused by the item is removed as a redirect source", () => {
  const redirects = [
    { from: "/cms/posts/a", to: "/cms/posts/b", owner: "cms" },
    { from: "/cms/posts/old", to: "/cms/posts/b", owner: "cms" }
  ];
  assert.deepEqual(redirectsForCmsRelease(redirects, "/cms/posts/b", "/cms/posts/a", false), [
    { from: "/cms/posts/old", to: "/cms/posts/a", owner: "cms" }
  ]);
});
