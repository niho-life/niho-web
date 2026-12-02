import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createProjectEditorAdapter } from "../dist/project-editor-adapter.js";

const bundle = await build({
  entryPoints: [new URL("../studio/managed-editor.tsx", import.meta.url).pathname],
  bundle: true, format: "esm", platform: "node", target: "node22", write: false, logLevel: "silent"
});
const { createManagedEditorAdapter, notifyPublicationWrites } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);

test("managed editor accepts the project's custom domain alongside its shared origin", async (t) => {
  const project = {
    id: "project-one", name: "Project One",
    site: { id: "site-one", name: "Site One", domains: ["https://sites.example", "https://www.example.test"] },
    members: [{ userId: "member-one", displayName: "Editor" }]
  };
  let catalogDomains = ["https://www.example.test", "https://sites.example"];
  t.mock.method(globalThis, "fetch", async (input) => {
    assert.equal(String(input), "/api/projects/project-one/sites/site-one/editor/catalog");
    return Response.json({
      sites: [{ id: project.site.id, name: project.site.name, domains: catalogDomains, futureCapability: "ignored" }],
      version: "catalog-v1",
      pages: [{ siteId: project.site.id, pageId: "home", locale: "ja", title: "Home", path: "/", kind: "page", visibility: "public", published: true, version: "home-v1" }]
    });
  });
  const managed = createManagedEditorAdapter({ sites: [project.site], pages: [] }, project);
  const adapter = createProjectEditorAdapter(managed, project);
  const signal = new AbortController().signal;

  assert.equal((await adapter.listPages(project.site.id, signal)).length, 1);
  const [listed] = await adapter.listSites(signal);
  assert.deepEqual(listed.domains, project.site.domains);
  assert.deepEqual(listed.structuredData.map(({ id }) => id), ["profileOrganization", "profilePerson", "localBusiness", "faqPage", "place"]);

  catalogDomains = ["https://sites.example"];
  await adapter.listPages(project.site.id, signal);
  await assert.rejects(adapter.listSites(signal), /プロジェクトのサイト情報を確認できません/u);
});

test("the editor re-reads the unpublished changes after a save, a page publication or a page change, even when it fails (#678)", async () => {
  let notified = 0;
  const calls = [];
  const adapter = {
    label: "kept",
    listSites: async () => [], listPages: async () => [], readDocument: async () => { throw new Error("not used"); },
    async saveDraft(request) { calls.push(["saveDraft", this.label, request]); return { status: "saved", version: "v2", revision: 2 }; },
    async publishPageNow(request) { calls.push(["publishPageNow", this.label, request]); return { status: "conflict" }; },
    async changePageNow() { throw new Error("rejected"); },
    components: { label: "library", async saveLibrary(request) { calls.push(["saveLibrary", this.label, request]); return { status: "saved", version: "l2" }; } }
  };
  const wrapped = notifyPublicationWrites(adapter, () => { notified += 1; });
  const signal = new AbortController().signal;
  assert.equal(wrapped.label, "kept");
  assert.equal(wrapped.listPages, adapter.listPages, "reads are not wrapped");
  assert.equal(wrapped.releaseSet, undefined, "missing capabilities stay missing");

  assert.deepEqual(await wrapped.saveDraft({ expectedVersion: "v1" }, signal), { status: "saved", version: "v2", revision: 2 });
  assert.equal(notified, 1);
  assert.deepEqual(await wrapped.publishPageNow({ expectedVersion: "v2" }, signal), { status: "conflict" });
  assert.equal(notified, 2);
  await assert.rejects(wrapped.changePageNow({}, signal), /rejected/u);
  assert.equal(notified, 3, "a failed write may still have changed the list");
  await wrapped.components.saveLibrary({ expectedVersion: "l1" }, signal);
  assert.equal(notified, 4);
  assert.deepEqual(calls.map(([name, owner]) => [name, owner]), [["saveDraft", "kept"], ["publishPageNow", "kept"], ["saveLibrary", "library"]]);
});
