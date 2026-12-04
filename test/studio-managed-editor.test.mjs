import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { EDITING_OPERATIONS } from "../dist/editing-api.js";
import { createProjectEditorAdapter } from "../dist/project-editor-adapter.js";
import { postsDefinition, tagsDefinition } from "./collection-fixtures.mjs";

const bundle = await build({
  stdin: { resolveDir: new URL("../", import.meta.url).pathname, contents: `
    export * from "./studio/managed-editor.tsx";
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server.edge";
    import { EmbedFormPreview, ManagedEmbedCanvasContext, ManagedEmbedSamplesContext, managedEditorBlocks } from "./studio/managed-embed-editor.tsx";
    export { parseManagedEmbedCode, serializeManagedEmbedCode } from "./studio/managed-embed-code.ts";

    export function renderEmbedCanvas(props, sample, target) {
      const registry = managedEditorBlocks("/editor", () => {});
      const samples = new Map(sample ? [[props.refId, sample]] : []);
      return renderToStaticMarkup(createElement(ManagedEmbedSamplesContext.Provider, {
        value: { samples }
      }, createElement(ManagedEmbedCanvasContext.Provider, {
        value: target ? { samples, target } : undefined
      }, createElement(registry.ManagedEmbed.component, props))));
    }

    export function renderEmbedFormPreview() {
      return renderToStaticMarkup(createElement(EmbedFormPreview, { src: "/editor/home/embed-preview", height: 720 }));
    }
  ` },
  bundle: true, format: "esm", platform: "node", target: "node22", write: false, logLevel: "silent"
});
const { createManagedEditorAdapter, parseManagedEmbedCode, serializeManagedEmbedCode, renderEmbedCanvas, renderEmbedFormPreview, notifyPublicationWrites, publicationChangeDetail, publicationHistorySummary,
  publicationLocaleLabel, publicationPageTitle } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);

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

test("NIHO embed canvas retains the selectable frame without drawing any form fields", () => {
  const props = { refId: "emb_" + "a".repeat(32), background: "transparent", initialHeight: 240 };
  const canvasFrame = /data-nw-slot="frame" style="min-height:240px;position:relative;overflow:hidden;background:[^;]+;outline:[^;]+;outline-offset:-1px"><div aria-hidden="true" style="width:300px;max-width:100%"><\/div>/u;
  const expected = renderEmbedCanvas(props);
  assert.match(expected, canvasFrame);
  assert.match(expected, />NIHO フォーム<\/div>/u);
  assert.doesNotMatch(expected, /<(?:form|input|select|textarea|button|iframe|script)\b|表示見本|送信|ご希望|launchToken/iu);

  for (const kind of ["dropin", "rental", "inquiry"]) {
    assert.equal(renderEmbedCanvas(props, { kind, accent: "123abc" }), expected);
  }
  assert.match(renderEmbedCanvas({ ...props, refId: undefined }), /NIHO の埋め込み URL を設定/u);
});

test("the active canvas shows only registered forms in a noninteractive preview iframe", () => {
  const refId = "emb_" + "1".repeat(32);
  const props = { refId, initialHeight: 720, background: "transparent" };
  const target = { siteId: "site", pageId: "contact", locale: "en" };
  const { window } = new JSDOM(renderEmbedCanvas(props, { kind: "inquiry" }, target));
  try {
    const iframe = window.document.querySelector("iframe");
    assert.equal(iframe.getAttribute("src"), `/editor/contact/embed-preview?refId=${refId}&locale=en&background=transparent`);
    assert.equal(iframe.getAttribute("sandbox"), "allow-scripts allow-same-origin");
    assert.equal(iframe.tabIndex, -1);
    assert.equal(iframe.style.pointerEvents, "none");
    assert.equal(iframe.style.height, "720px");
    assert.equal(window.document.querySelector("input,button,textarea"), null);
    assert.doesNotMatch(renderEmbedCanvas(props, undefined, target), /<iframe\b/u);
  } finally {
    window.close();
  }
});

test("the real NIHO form preview overrides the editor iframe's opaque background", () => {
  const { window } = new JSDOM(`<style>.nw-editor iframe{background:white}</style><main class="nw-editor">${renderEmbedFormPreview()}</main>`);
  try {
    const frame = window.document.querySelector("iframe");
    assert.equal(window.getComputedStyle(frame).backgroundColor, "rgba(0, 0, 0, 0)");
  } finally {
    window.close();
  }
});

test("managed embed code parses only understood iframe values without executing HTML", () => {
  const refId = "emb_" + "a".repeat(32);
  const code = `<iframe loading="lazy" data-niho-embed-src="${refId}" data-niho-accent="#12ABef" style="border:0;overflow:hidden;width:100%;height:640px;border-radius:12px;background:transparent"></iframe><script src="https://niho.life/embed.js"></script>`;
  assert.deepEqual(parseManagedEmbedCode(code), { source: { kind: "ref", refId }, width: "100%", height: 640, borderRadius: "12px", background: "transparent", accent: "12abef" });
  assert.deepEqual(parseManagedEmbedCode("https://niho.life/embed/dropin/example?launchToken=public.token"), { source: { kind: "url", src: "https://niho.life/embed/dropin/example?launchToken=public.token" } });
  const exported = `<iframe data-niho-embed-src="https://niho.life/embed/dropin/example?embed=1&amp;launchToken=public.token"
    style="width:100%;height:720px;border:0;border-radius:16px;overflow:hidden;background:transparent"></iframe>
    <script>(() => { if (document.body) { window.sample = "ignored"; } })();</script>`;
  assert.deepEqual(parseManagedEmbedCode(exported), {
    source: { kind: "url", src: "https://niho.life/embed/dropin/example?embed=1&launchToken=public.token" },
    width: "100%", height: 720, borderRadius: "16px", background: "transparent"
  });
  const simpleIframe = `<iframe src="https://niho.life/embed/dropin/example?embed=1&amp;iframeOnly=1"
    style="width:100%;height:4000px;border:0;border-radius:16px;overflow:auto;background:transparent"></iframe>`;
  assert.deepEqual(parseManagedEmbedCode(simpleIframe), {
    source: { kind: "url", src: "https://niho.life/embed/dropin/example?embed=1&iframeOnly=1" },
    width: "100%", height: 4000, autoHeight: false, borderRadius: "16px", background: "transparent"
  });
  const sameSource = `<iframe src="https://niho.life/embed/inquiry/x?bgColor=FAF7F2&amp;textColor=334455"
    data-niho-embed-src="https://niho.life/embed/inquiry/x?bgColor=FAF7F2&#38;textColor=334455"
    data-niho-look="bgColor=faf7f2&amp;fontFamily=gothic" style="height:800px;overflow:auto"></iframe><script>throw new Error("ignored")</script>`;
  assert.deepEqual(parseManagedEmbedCode(sameSource), {
    source: { kind: "url", src: "https://niho.life/embed/inquiry/x?bgColor=FAF7F2&textColor=334455" },
    height: 800, look: { bgColor: "faf7f2", fontFamily: "gothic" }
  });
  assert.throws(() => parseManagedEmbedCode(sameSource.replace("fontFamily=gothic", "fontFamily=serif")), /フォームの見た目/u);
  assert.throws(() => parseManagedEmbedCode("https://niho.life/embed/inquiry/x?bgColor=red"), /URLのフォームの見た目/u);
  assert.throws(() => parseManagedEmbedCode(simpleIframe.replace("4000px", "4001px")), /高さは240〜4000px/u);
  assert.throws(() => parseManagedEmbedCode(`<iframe src="https://niho.life/embed/inquiry/x" style="transform:rotate(1deg)"></iframe>`), /未対応の描画スタイル/u);
  assert.throws(() => parseManagedEmbedCode(`<iframe src="https://niho.life/embed/inquiry/x"></iframe><img src="https://tracker.invalid/pixel">`), /読込script以外/u);
  assert.throws(() => parseManagedEmbedCode(`<iframe src="https://niho.life/embed/inquiry/x"><script>alert(1)</script></iframe>`), /中には内容/u);
});

test("connected embeds export a working script and round-trip the real NIHO source and fixed height", () => {
  const src = "https://niho.life/embed/dropin/example?embed=1&launchToken=example.token&accent=12abef&fontSize=large";
  for (const autoHeight of [true, false]) {
    const code = serializeManagedEmbedCode({ src, elementId: "trial", width: 480, height: 960, borderRadius: 16, background: "transparent", autoHeight, locale: "ja" });
    assert.match(code, /data-niho-embed-src="https:\/\/niho\.life\/embed\/dropin\/example\?embed=1&amp;launchToken=/u);
    assert.deepEqual(parseManagedEmbedCode(code), { source: { kind: "url", src }, width: "480px", height: 960, borderRadius: "16px",
      background: "transparent", ...(autoHeight ? {} : { autoHeight: false }) });
    const { window } = new JSDOM(code, { url: "https://public.example/trial?ignored=yes", runScripts: "dangerously" });
    try {
      const iframe = window.document.querySelector("iframe");
      const url = new URL(iframe.src);
      assert.equal(url.searchParams.get("parentHref"), "https://public.example/trial");
      assert.equal(url.searchParams.get("bg"), "transparent");
      assert.equal(url.searchParams.get("accent"), "12abef");
      assert.equal(url.searchParams.get("fontSize"), "large");
      assert.equal(iframe.style.width, "480px");
      window.dispatchEvent(new window.MessageEvent("message", { origin: "https://niho.life", source: iframe.contentWindow,
        data: { type: "niho-embed-resize", height: 1111 } }));
      assert.equal(iframe.style.height, autoHeight ? "1111px" : "960px");
    } finally { window.close(); }
  }
});

test("managed editor uses only recognized sample kinds from a page response and keeps them out of the document", async (t) => {
  const siteId = "site-one", pageId = "home", locale = "ja";
  const project = { id: "project-one", name: "Project One", site: { id: siteId, name: "Site One", domains: ["https://sites.example"] }, members: [] };
  const target = { siteId, pageId, locale };
  const document = { schemaVersion: 1, ...target, revision: 1, title: "Home", tokens: {}, body: [] };
  const refId = "emb_" + "1".repeat(32);
  t.mock.method(globalThis, "fetch", async (input) => {
    const path = new URL(String(input), "https://studio.invalid").pathname;
    if (path.endsWith("/capabilities")) return Response.json({ apiVersion: "v1", siteId, operations: EDITING_OPERATIONS.filter(({ id }) => id === "site.styles.read") });
    if (path.endsWith("/operations/site.styles.read")) return Response.json({ draft: { version: "initial", styles: {} }, published: { version: "initial", styles: {} } });
    assert.equal(path, "/api/projects/project-one/sites/site-one/editor/home");
    return Response.json({ document, version: "home-v1", releases: [], embedSamples: {
      [refId]: "inquiry", token: "rental", ["emb_" + "2".repeat(32)]: { sample: "rental", src: "ignored" }
    } });
  });
  const seen = [];
  const adapter = createManagedEditorAdapter({ sites: [project.site], pages: [] }, project, undefined, (page) => seen.push(page));
  const snapshot = await adapter.readDocument(target, new AbortController().signal);
  assert.deepEqual(snapshot.document, document);
  assert.equal(Object.hasOwn(snapshot, "embedSamples"), false);
  assert.deepEqual(seen, [{ target, samples: new Map([[refId, { kind: "inquiry" }]]) }]);
});

test("the editor re-reads the unpublished changes after a save, a style save or a page change, even when it fails (#678)", async () => {
  let notified = 0;
  const calls = [];
  const adapter = {
    label: "kept",
    listSites: async () => [], listPages: async () => [], readDocument: async () => { throw new Error("not used"); },
    async saveDraft(request) { calls.push(["saveDraft", this.label, request]); return { status: "saved", version: "v2", revision: 2 }; },
    async saveSiteSettings(request) { calls.push(["saveSiteSettings", this.label, request]); return { status: "conflict" }; },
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
  assert.deepEqual(await wrapped.saveSiteSettings({ expectedVersion: "v2" }, signal), { status: "conflict" });
  assert.equal(notified, 2);
  await assert.rejects(wrapped.changePageNow({}, signal), /rejected/u);
  assert.equal(notified, 3, "a failed write may still have changed the list");
  await wrapped.components.saveLibrary({ expectedVersion: "l1" }, signal);
  assert.equal(notified, 4);
  assert.deepEqual(calls.map(([name, owner]) => [name, owner]), [["saveDraft", "kept"], ["saveSiteSettings", "kept"], ["saveLibrary", "library"]]);
});

test("the Studio editor has no page-level or style-only publication: both go through the site publication (#528)", () => {
  const project = { id: "project-one", name: "Project One", site: { id: "site-one", name: "Site One", domains: ["https://sites.example"] }, members: [] };
  const managed = createManagedEditorAdapter({ sites: [project.site], pages: [] }, project);
  assert.equal(managed.publishPageNow, undefined);
  assert.equal(managed.publishSiteStyles, undefined);
  assert.equal(managed.prepareRelease, undefined);
  assert.equal(typeof managed.saveSiteSettings, "function", "styles are still saved as a draft");
});

test("the canvas gets draft font faces and the shared frame from the existing site styles read", async (t) => {
  const siteId = "site-one";
  const project = { id: "project-one", name: "Project One", site: { id: siteId, name: "Site One", domains: ["https://sites.example"] }, members: [] };
  const target = { siteId, pageId: "home", locale: "ja" };
  const document = { schemaVersion: 1, ...target, revision: 1, title: "Home", tokens: {}, body: [] };
  const operations = EDITING_OPERATIONS.filter(({ id }) => id === "site.styles.read");
  const draftFace = { family: "Material Icons", weight: 400, display: "block", sources: [
    { url: "https://media.example.test/arrow.woff2", format: "woff2" }, { url: "/local.woff2", format: "woff2" }
  ] };
  const subsetFace = { family: "Body", sources: [], subsetFrom: { url: "https://media.example.test/body.ttf", sha256: "a".repeat(64) } };
  const publishedFace = { family: "Published Icons", sources: [{ url: "https://media.example.test/old.woff2", format: "woff2" }] };
  const draftFrame = { ja: { header: [], footer: [] } };
  const snapshot = { draft: { version: "draft-1", styles: { fonts: [draftFace, subsetFace], frame: draftFrame } },
    published: { version: "published-1", styles: { fonts: [publishedFace], frame: { en: { header: [], footer: [] } } } } };
  let styleReads = 0;
  t.mock.method(globalThis, "fetch", async (input) => {
    const path = new URL(String(input), "https://studio.invalid").pathname;
    if (path.endsWith("/capabilities")) return Response.json({ apiVersion: "v1", siteId, operations });
    if (path.endsWith("/operations/site.styles.read")) { styleReads++; return Response.json(snapshot); }
    assert.equal(path, "/api/projects/project-one/sites/site-one/editor/home");
    return Response.json({ document, version: "home-v1", releases: [] });
  });

  const styles = [];
  const adapter = createManagedEditorAdapter({ sites: [project.site], pages: [] }, project, (canvasStyles) => styles.push(canvasStyles));
  const signal = new AbortController().signal;
  const [, settings] = await Promise.all([adapter.readDocument(target, signal), adapter.readSiteSettings(siteId, signal)]);
  assert.equal(styleReads, 1);
  assert.equal(settings.settings.fonts, undefined);
  assert.deepEqual(styles, [{
    fontCss: '@font-face{font-family:"Material Icons";font-weight:400;font-display:block;src:url("https://media.example.test/arrow.woff2") format("woff2");}',
    frame: draftFrame
  }]);
});

test("the native editor reads placements and saves shared parts through the site styles contract", async (t) => {
  const siteId = "site-one";
  const project = { id: "project-one", name: "Project One", site: { id: siteId, name: "Site One", domains: ["https://sites.example"] }, members: [] };
  const target = { siteId, pageId: "home", locale: "ja" };
  const library = { schemaVersion: 1, siteId, revision: 1, tokens: {}, components: [{
    id: "shared-heading", name: "共通見出し", version: 1, kind: "section",
    root: { type: "element", id: "heading", tag: "h2", children: [{ type: "text", text: "見出し" }] }
  }] };
  const placement = { type: "instance", id: "home-heading", component: "shared-heading" };
  const usage = [{ target, title: "Home", role: "page", components: { "shared-heading": 1 }, publishedComponents: { "shared-heading": 1 } }];
  const operations = EDITING_OPERATIONS.filter(({ id }) => id.startsWith("site.styles."));
  let draft = { version: "shared-0", styles: {} };
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const path = new URL(String(input), "https://studio.invalid").pathname;
    if (path.endsWith("/capabilities")) return Response.json({ apiVersion: "v1", siteId, operations });
    if (path.endsWith("/operations/site.styles.read")) return Response.json({ draft, published: { version: "shared-0", styles: {} } });
    if (path.endsWith("/operations/site.styles.edit")) {
      assert.deepEqual(JSON.parse(options.body), { expectedVersion: draft.version, edits: [{ type: "componentLibrary", value: library }] });
      draft = { ...draft, version: "shared-1", componentLibrary: { ...library, revision: 2 } };
      return Response.json({ status: "saved", ...draft });
    }
    if (path.endsWith("/editor/component-usage")) return Response.json({ usage });
    assert.equal(path, "/api/projects/project-one/sites/site-one/editor/home");
    return Response.json({ document: { schemaVersion: 1, ...target, revision: 1, title: "Home", tokens: {}, body: [placement] },
      version: "home-v1", releases: [] });
  });
  const adapter = createManagedEditorAdapter({ sites: [project.site], pages: [] }, project);
  const signal = new AbortController().signal;
  const initial = await adapter.components.readLibrary(siteId, signal);
  assert.equal(initial.version, "shared-0");
  assert.deepEqual(initial.library.components, []);
  assert.deepEqual(await adapter.components.saveLibrary({ siteId, expectedVersion: initial.version, library }, signal),
    { status: "saved", version: "shared-1", revision: 2 });
  assert.deepEqual((await adapter.readDocument(target, signal)).document.body, [placement]);
  assert.deepEqual(await adapter.components.listUsage(siteId, signal), usage);
});

test("the CMS bindings panel reads a site with more than 25 CMS items (#678)", async (t) => {
  const project = { id: "project-one", name: "Project One", site: { id: "site-one", name: "Site One", domains: ["https://sites.example"] }, members: [] };
  const fieldId = (key) => key === null ? null : `field-${key}`;
  const definition = (source) => ({ ...source, titleField: fieldId(source.titleField), slugField: fieldId(source.slugField),
    imageField: fieldId(source.imageField), subtitleField: fieldId(source.subtitleField),
    fields: source.fields.filter(({ key }) => key !== "related").map((field) => ({ ...field, fieldId: fieldId(field.key) })) });
  const schema = { contractVersion: 2, siteId: project.site.id, schemaRevision: "schema-1", retiredFields: [],
    collections: [definition(postsDefinition()), definition(tagsDefinition())] };
  const items = (count) => Array.from({ length: count }, (_, index) => ({ collectionId: "posts", itemId: `item-${index}`, revision: `r${index}`, label: `記事 ${index}` }));
  let returned = items(90);
  t.mock.method(globalThis, "fetch", async (input) => {
    assert.equal(String(input), "/api/projects/project-one/sites/site-one/editor/post-template/cms-bindings");
    return Response.json({ schema, items: returned });
  });
  const managed = createManagedEditorAdapter({ sites: [project.site], pages: [] }, project);
  const target = { siteId: project.site.id, pageId: "post-template", locale: "ja" };
  const signal = new AbortController().signal;

  const read = await managed.cmsBindings.read(target, signal);
  assert.equal(read.items.length, 90);
  assert.deepEqual(read.items[89], { collectionId: "posts", itemId: "item-89", revision: "r89", label: "記事 89" });

  returned = items(501);
  await assert.rejects(managed.cmsBindings.read(target, signal), /CMS の項目が正しくありません/u);
});

test("the unpublished changes and the publication history read as page names, languages and kinds of change, not paths (#678)", () => {
  assert.equal(publicationLocaleLabel("ja"), "日本語");
  assert.equal(publicationLocaleLabel("en"), "英語");
  assert.equal(publicationLocaleLabel("fr"), "フランス語");
  assert.equal(publicationChangeDetail({ kind: "page", title: "ホーム", locale: "ja", reason: "draft" }), "日本語・内容を変更");
  assert.equal(publicationChangeDetail({ kind: "page", title: "Home", locale: "en", reason: "new" }), "英語・新しいページ");
  assert.equal(publicationChangeDetail({ kind: "page", title: "会社", locale: "ja", reason: "path" }), "日本語・URL を変更");
  assert.equal(publicationChangeDetail({ kind: "page", title: "会社", locale: "ja", reason: "visibility" }), "日本語・公開・非公開を変更");
  assert.equal(publicationChangeDetail({ kind: "shared", label: "サイト共通設定", appliesToAllPages: true }), "全ページに反映");

  const pages = [{ path: "/", title: "ホーム" }, { path: "/en", title: "Home" }, { path: "/companies", title: "企業" }, { path: "/posts", title: "記事" }];
  assert.equal(publicationHistorySummary({ changedPaths: ["/", "/companies"], changedPathCount: 2 }, pages), "ホーム、企業");
  assert.equal(publicationHistorySummary({ changedPaths: ["/posts/a", "/posts/b", "/cms/posts"], changedPathCount: 28 }, pages), "CMS の項目など 28件");
  assert.equal(publicationHistorySummary({ changedPaths: ["/", "/en", "/companies", "/posts", "/posts/a"], changedPathCount: 5 }, pages),
    "ホーム、Home、企業 ほか1ページ・ほかに CMS の項目など 1件");
  assert.equal(publicationHistorySummary({ changedPaths: null, changedPathCount: null }, pages), "変更の記録がありません");
  // 独自ドメインの無いサイトは、公開 URL に共有配信の /s/<slug> が付く。外してページ名を引く。
  assert.equal(publicationPageTitle("/s/kamakura/companies", pages), "企業");
  assert.equal(publicationPageTitle("/s/kamakura", pages), "ホーム");
  assert.equal(publicationPageTitle("/s/kamakura/posts/a", pages), undefined);
  assert.equal(publicationHistorySummary({ changedPaths: ["/s/kamakura/", "/s/kamakura/posts/a"], changedPathCount: 2 }, pages), "ホーム・ほかに CMS の項目など 1件");
  assert.equal(publicationHistorySummary({ changedPaths: [], changedPathCount: 0 }, pages), "変更なし");
});

test("a draft save rejected by the save check reports its path and reason to the editor (#775)", async (t) => {
  const project = { id: "project-one", name: "Project One", site: { id: "site-one", name: "Site One", domains: ["https://sites.example"] }, members: [] };
  const rejection = { error: "validation_failed", path: "$.body[1].style.base.left", reason: "unsupported style value", nodeId: "box" };
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.equal(String(input), "/api/projects/project-one/sites/site-one/editor/home/draft");
    assert.equal(init.method, "PUT");
    return Response.json(rejection, { status: 422 });
  });
  const managed = createManagedEditorAdapter({ sites: [project.site], pages: [] }, project);
  const target = { siteId: "site-one", pageId: "home", locale: "ja" };
  await assert.rejects(managed.saveDraft({ target, expectedVersion: "v1", document: { siteId: "site-one", pageId: "home", locale: "ja" } }, new AbortController().signal),
    (error) => error.name === "DocumentValidationError" && error.path === rejection.path && error.reason === rejection.reason);
});
