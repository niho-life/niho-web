import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createPageEditingApi, EDITING_OPERATIONS } from "@niho/web/editing-api";
import { createPageEditingApiClient, EditingApiClientError } from "@niho/web/editing-client";

const fixture = JSON.parse(readFileSync(new URL("../examples/page.json", import.meta.url), "utf8"));
const target = { siteId: fixture.siteId, pageId: fixture.pageId, locale: fixture.locale };
const blockDocument = structuredClone(fixture);
blockDocument.body.push({ type: "component", id: "booking-panel", block: "booking-panel", props: { title: "Book a visit" } });
const validationContext = { blocks: { "booking-panel": { props: { title: { type: "string", required: true } } } } };

function clientFixture({ token = "owner", initialDocument = blockDocument, publishing = false, versionedInspection = false, releaseSet = false, staleAfterSetPrepare = false, pendingSetOnce = false, pageManagement = false, initialBreakpointSettings } = {}) {
  let document = structuredClone(initialDocument), version = "v1";
  const secondTarget = { siteId: target.siteId, pageId: "about", locale: "ja" };
  let secondVersion = "about-v1";
  const releaseSetOperations = new Map();
  let breakpointSettings = initialBreakpointSettings === undefined ? null : structuredClone(initialBreakpointSettings), breakpointVersion = "b.1";
  const completed = new Map();
  let pageManagementVersion = "registry-v1";
  const pages = [{ siteId: target.siteId, pageId: target.pageId, locale: "ja", title: "Home", path: "/", kind: "page", visibility: "public", published: true }];
  const pageChangeOperations = new Map();
  const api = createPageEditingApi({
    async authenticate(request) { return request.headers.get("Authorization") === "Bearer owner" ? { kind: "machine", subject: "agent", delegatedBy: "owner" } : null; },
    async authorize(actor, capability, scope) { return actor.subject === "agent" && scope.siteId === target.siteId && (["pages.read", "pages.edit"].includes(capability) || (publishing || releaseSet || pageManagement) && capability === "pages.publish" || breakpointSettings !== null && ["site.settings.read", "site.settings.write"].includes(capability)); },
    async validationContext() { return validationContext; },
    async readPage(_actor, requested) { return requested.siteId === target.siteId && requested.pageId === target.pageId && requested.locale === target.locale
      ? { document, version, ...(versionedInspection ? { componentsVersion: "components-v1", presentationVersion: "presentation-v1" } : {}), ...(publishing ? { componentsVersion: "components-v1", presentationVersion: "presentation-v1" } : {}) } : null; },
    async savePage(_actor, requested, expectedVersion, next) {
      if (requested.siteId !== target.siteId || requested.pageId !== target.pageId || requested.locale !== target.locale || expectedVersion !== version) return { status: "conflict" };
      document = { ...next, revision: next.revision + 1 }; version = `v${Number(version.slice(1)) + 1}`;
      return { status: "saved", version, document };
    },
    ...(breakpointSettings === null ? {} : {
      async readBreakpointSettings(_actor, siteId) { return siteId === target.siteId ? { settings: breakpointSettings, version: breakpointVersion } : null; },
      async saveBreakpointSettings(_actor, siteId, expectedVersion, next) {
        if (siteId !== target.siteId || expectedVersion !== breakpointVersion) return { status: "conflict" };
        breakpointSettings = structuredClone(next); breakpointVersion = `b.${Number(breakpointVersion.slice(2)) + 1}`;
        return { status: "saved", version: breakpointVersion };
      }
    }),
    ...(publishing || releaseSet ? {
      async releaseSite() { return { id: target.siteId, name: "Example", domains: ["https://host.example"] }; },
      async preparePageRelease(_actor, request) {
        if (request.expectedVersion !== version) return { status: "conflict" };
        return { status: "prepared", plan: { ...request, confirmationToken: "release-token", domain: "https://host.example", changes: [] } };
      },
      async publishPage(_actor, requested, input) {
        const prior = completed.get(input.operationId);
        if (prior) return prior.expectedVersion === input.expectedVersion && prior.confirmationToken === input.confirmationToken ? prior.result : { status: "conflict" };
        if (requested.siteId !== target.siteId || requested.pageId !== target.pageId || requested.locale !== target.locale
          || input.expectedVersion !== version || input.confirmationToken !== "release-token") return { status: "conflict" };
        version = `v${Number(version.slice(1)) + 1}`;
        const result = { status: "released", operationId: input.operationId, version, document };
        completed.set(input.operationId, { expectedVersion: input.expectedVersion, confirmationToken: input.confirmationToken, result });
        return result;
      },
      ...(releaseSet ? {
        async preparePageReleaseSet(_actor, siteId, operationId, items) {
          const prior = releaseSetOperations.get(operationId);
          if (prior) return JSON.stringify(prior.plan.items) === JSON.stringify(items) ? { status: "prepared", plan: prior.plan } : { status: "duplicate" };
          if (siteId !== target.siteId || items.some((item) => item.target.pageId === target.pageId ? item.expectedVersion !== version
            : item.target.pageId === secondTarget.pageId ? item.expectedVersion !== secondVersion : true)) return { status: "conflict" };
          const plan = { siteId, operationId, confirmationToken: `set-token-${operationId}`, domain: "https://host.example", items: structuredClone(items) };
          releaseSetOperations.set(operationId, { plan, input: structuredClone(items), result: null, results: new Map(), pendingSetConsumed: false });
          if (staleAfterSetPrepare) secondVersion = "about-v2";
          return { status: "prepared", plan };
        },
        async publishPageReleaseSet(_actor, siteId, input) {
          const entry = releaseSetOperations.get(input.operationId);
          if (!entry || siteId !== target.siteId || entry.plan.confirmationToken !== input.confirmationToken
            || JSON.stringify(entry.input) !== JSON.stringify(input.items)) return { status: "duplicate" };
          if (entry.result) return entry.result;
          const results = input.items.map((item) => {
            const key = `${item.target.pageId}\u0000${item.target.locale}`;
            const prior = entry.results.get(key);
            if (prior && prior.status !== "pending") return prior;
            if (prior?.status === "pending") entry.results.delete(key);
            if (pendingSetOnce && !entry.pendingSetConsumed && item.target.pageId === secondTarget.pageId) {
              entry.pendingSetConsumed = true;
              const pending = { target: item.target, status: "pending" };
              entry.results.set(key, pending);
              return pending;
            }
            if (item.target.pageId === target.pageId) {
              if (item.expectedVersion !== version) {
                const conflict = { target: item.target, status: "conflict" };
                entry.results.set(key, conflict);
                return conflict;
              }
              version = "v2";
              const released = { target: item.target, status: "released", version };
              entry.results.set(key, released);
              return released;
            }
            if (item.target.pageId === secondTarget.pageId) {
              if (item.expectedVersion !== secondVersion) {
                const conflict = { target: item.target, status: "conflict" };
                entry.results.set(key, conflict);
                return conflict;
              }
              secondVersion = "about-v2";
              const released = { target: item.target, status: "released", version: secondVersion };
              entry.results.set(key, released);
              return released;
            }
            const conflict = { target: item.target, status: "conflict" };
            entry.results.set(key, conflict);
            return conflict;
          });
          const status = results.some(({ status }) => status === "pending") ? "publishing" : "completed";
          const result = { status, operationId: input.operationId, items: results };
          if (status === "completed") {
            entry.result = result;
            entry.status = { status: "completed", operationId: input.operationId, httpStatus: 200, result };
          } else entry.status = { status: "received", operationId: input.operationId };
          return result;
        },
        async readPageReleaseSetStatus(_actor, siteId, operationId) {
          return siteId === target.siteId ? releaseSetOperations.get(operationId)?.status ?? { status: "unknown", operationId } : null;
        }
      } : {})
    } : {})
    ,...(pageManagement ? {
      async releaseSite() { return { id: target.siteId, name: "Example", domains: ["https://host.example"] }; },
      async readPageCatalog() { return { version: pageManagementVersion, pages: structuredClone(pages) }; },
      async preparePageChange(_actor, _siteId, expectedVersion, operationId, change) {
        if (pageChangeOperations.has(operationId)) return { status: "duplicate" };
        if (expectedVersion !== pageManagementVersion) return { status: "conflict" };
        const plan = { expectedVersion, operationId, change, confirmationToken: "page-change-token", domain: "https://host.example",
          impact: { linkedFrom: [], navigation: ["sitemap"], notes: ["新しいページを作成します"] } };
        pageChangeOperations.set(operationId, { plan, applied: null });
        return { status: "prepared", plan };
      },
      async applyPageChange(_actor, _siteId, input) {
        const entry = pageChangeOperations.get(input.operationId);
        if (!entry || entry.plan.confirmationToken !== input.confirmationToken || JSON.stringify(entry.plan.change) !== JSON.stringify(input.change)) return { status: "duplicate" };
        if (entry.applied) return entry.applied;
        if (entry.plan.expectedVersion !== input.expectedVersion || input.expectedVersion !== pageManagementVersion) return { status: "conflict" };
        const page = { siteId: target.siteId, pageId: "new-page", locale: "ja", title: input.change.title, path: input.change.path, kind: "page", visibility: "public", published: false };
        pages.push(page); pageManagementVersion = "registry-v2";
        entry.applied = { status: "applied", operationId: input.operationId, page };
        return entry.applied;
      }
    } : {})
  });
  const client = createPageEditingApiClient({
    origin: "https://host.example", siteId: target.siteId, headers: token ? { Authorization: `Bearer ${token}` } : {},
    fetch: (input, init) => api(new Request(input, init))
  });
  return client;
}

test("page and catalog reads allow private ETag revalidation", async () => {
  const requests = [];
  const client = createPageEditingApiClient({
    origin: "https://host.example", siteId: target.siteId,
    fetch: async (input, init) => {
      requests.push({ url: String(input), cache: init.cache });
      return String(input).endsWith("/pages.catalog")
        ? Response.json({ version: "registry-v1", pages: [{ siteId: target.siteId, pageId: target.pageId, locale: target.locale, title: "Home" }] })
        : Response.json({ document: fixture, version: "v1" });
    }
  });
  await client.read(target);
  await client.readPageCatalog();
  assert.deepEqual(requests.map(({ cache }) => cache), ["no-cache", "no-cache"]);
});

test("successful capability discovery is shared for the editing-client session", async () => {
  const requests = [];
  const client = createPageEditingApiClient({
    origin: "https://host.example", siteId: target.siteId,
    fetch: async (input) => {
      requests.push(String(input));
      return Response.json({ apiVersion: "v1", siteId: target.siteId, operations: EDITING_OPERATIONS });
    }
  });
  const [first, concurrent] = await Promise.all([client.discover(), client.discover()]);
  const cached = await client.discover();
  assert.deepEqual(concurrent, first);
  assert.deepEqual(cached, first);
  assert.equal(requests.length, 1);
});

test("page reads expose 304 revalidation without retaining a document body", async () => {
  const requests = [];
  const nextDocument = { ...structuredClone(fixture), title: "server version two" };
  const responses = [
    Response.json({ document: fixture, version: "v1" }, { headers: { ETag: '"page-v1"' } }),
    new Response(null, { status: 304, headers: { ETag: '"page-v1"' } }),
    new Response(null, { status: 304, headers: { ETag: '"page-v2"' } }),
    Response.json({ document: nextDocument, version: "v2" }, { headers: { ETag: '"page-v2"' } }),
    new Response(null, { status: 304, headers: { ETag: '"page-v2"' } })
  ];
  const client = createPageEditingApiClient({
    origin: "https://host.example", siteId: target.siteId,
    fetch: async (_input, init) => {
      requests.push(new Headers(init.headers).get("If-None-Match"));
      return responses.shift();
    }
  });

  const first = await client.readIfChanged(target);
  assert.equal(first.status, "modified");
  assert.equal(first.etag, '"page-v1"');
  const unchanged = await client.readIfChanged(target, first.etag);
  assert.deepEqual(unchanged, { status: "not-modified", etag: '"page-v1"' });
  const changed = await client.readIfChanged(target, first.etag);
  assert.equal(changed.status, "modified", "a 304 with a different ETag is retried without a validator");
  assert.equal(changed.snapshot.document.title, nextDocument.title);
  const confirmed = await client.readIfChanged(target, changed.etag);
  assert.deepEqual(confirmed, { status: "not-modified", etag: '"page-v2"' });
  assert.deepEqual(requests, [null, '"page-v1"', '"page-v1"', null, '"page-v2"']);
});

test("shared client reads partial page projections with dependency versions", async () => {
  const client = clientFixture({ versionedInspection: true });
  const result = await client.inspectPage(target, { view: "outline", depth: 1 });
  assert.equal(result.view, "outline");
  assert.equal(result.version, "v1");
  assert.equal(result.stylesVersion, undefined);
  assert.equal(result.componentsVersion, "components-v1");
  assert.equal(result.presentationVersion, "presentation-v1");
  assert.ok(result.items.length > 0);
});

test("shared page editing client discovers, reads custom blocks and saves with CAS", async () => {
  const client = clientFixture();
  const discovery = await client.discover();
  assert.deepEqual(discovery.operations.map(({ id }) => id), ["pages.inspect", "pages.read", "pages.save"]);
  const snapshot = await client.read(target);
  assert.equal(snapshot.document.body.at(-1).block, "booking-panel");
  const changed = structuredClone(snapshot.document); changed.title = "Saved by shared client";
  const saved = await client.save(target, snapshot.version, changed);
  assert.equal(saved.status, "saved");
  if (saved.status === "saved") {
    assert.equal(saved.version, "v2");
    assert.equal(saved.document.title, "Saved by shared client");
  }
  assert.deepEqual(await client.save(target, snapshot.version, changed), { status: "conflict" });
});

test("page restore returns the restored draft snapshot while ignoring unknown keys", async () => {
  const requests = [];
  const client = createPageEditingApiClient({
    origin: "https://host.example",
    siteId: target.siteId,
    fetch: async (input, init) => {
      requests.push({ path: new URL(input).pathname, body: JSON.parse(init.body) });
      return Response.json({ status: "restored", futureResponseField: "ignored",
        snapshot: { document: blockDocument, version: "v2", futureSnapshotField: "ignored" } });
    }
  });

  const result = await client.restorePageRevision(target, { expectedVersion: "v1", revision: 3 });

  assert.equal(result.status, "restored");
  assert.equal(result.snapshot.version, "v2");
  assert.deepEqual(Object.keys(result.snapshot).sort(), ["document", "version"]);
  assert.deepEqual(requests, [{ path: `/api/edit/v1/sites/${target.siteId}/operations/pages.restore/${target.pageId}`, body: { expectedVersion: "v1", revision: 3 } }]);
  assert.equal(typeof client.publishPageNow, "undefined", "page-level publishing is removed");
});

test("page restore returns the host's refusal reason, a missing revision and a conflict as results", async () => {
  const reason = "この版の CMS の結び付けが今の CMS の定義と合わないため、下書きに戻せません。";
  const responses = [Response.json({ error: "validation_failed", reason }, { status: 422 }), Response.json({ error: "not_found" }, { status: 404 }),
    Response.json({ error: "version_conflict" }, { status: 409 })];
  const client = createPageEditingApiClient({ origin: "https://host.example", siteId: target.siteId, fetch: async () => responses.shift() });
  assert.deepEqual(await client.restorePageRevision(target, { expectedVersion: "v1", revision: 1 }), { status: "invalid", message: reason });
  assert.deepEqual(await client.restorePageRevision(target, { expectedVersion: "v1", revision: 9 }), { status: "not_found" });
  assert.deepEqual(await client.restorePageRevision(target, { expectedVersion: "v1", revision: 1 }), { status: "conflict" });
  await assert.rejects(client.restorePageRevision(target, { expectedVersion: "v1", revision: 0 }), TypeError);
});

test("shared editing client reads the page catalog and prepares/applies a versioned page change", async () => {
  const client = clientFixture({ pageManagement: true });
  const discovery = await client.discover();
  assert.deepEqual(discovery.operations.map(({ id }) => id), ["pages.inspect", "pages.read", "pages.save", "pages.catalog", "pages.change-prepare", "pages.change-apply"]);
  const catalog = await client.readPageCatalog();
  assert.equal(catalog.version, "registry-v1");
  assert.equal(catalog.pages[0].pageId, target.pageId);
  const change = { action: "create", siteId: target.siteId, locale: "ja", title: "新しいページ", path: "/new-page" };
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  const plan = await client.preparePageChange(change, catalog.version, undefined, operationId);
  assert.equal(plan.expectedVersion, catalog.version);
  assert.equal(plan.operationId, operationId);
  assert.equal(plan.impact.notes[0], "新しいページを作成します");
  const applied = await client.applyPageChange(plan);
  assert.deepEqual(applied, { status: "applied", operationId, page: { siteId: target.siteId, pageId: "new-page", locale: "ja", title: change.title, path: change.path, kind: "page", visibility: "public", published: false } });
  assert.deepEqual(await client.applyPageChange(plan), applied);
  await assert.rejects(client.preparePageChange(change, catalog.version, undefined, operationId),
    (error) => error instanceof EditingApiClientError && error.code === "duplicate_operation" && error.status === 409);
});

test("shared editing client ignores unknown fields in one-step page and CMS publication responses", async () => {
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  const page = { siteId: target.siteId, pageId: "new-page", locale: "ja", title: "New Page", path: "/new-page", futurePageField: true };
  const client = createPageEditingApiClient({
    origin: "https://host.example", siteId: target.siteId,
    fetch: async (input) => new URL(input).pathname.endsWith("/pages.change")
      ? Response.json({ status: "applied", page, futureResponseField: true })
      : Response.json({ status: "published", operationId, item: { id: "entry-1", version: "v1", status: "published", futureItemField: true }, futureResponseField: true })
  });

  assert.deepEqual(await client.changePageNow({ action: "create", siteId: target.siteId, locale: "ja", title: "New Page", path: "/new-page" }, "catalog-v1"), {
    status: "applied", page: { siteId: target.siteId, pageId: "new-page", locale: "ja", title: "New Page", path: "/new-page" }
  });
  // 応答の項目は呼び出し元が定義で読む。言語と警告が無い古い応答は空として読む（#528）。
  assert.deepEqual(await client.publishCmsItemNow({ siteId: target.siteId, collectionId: "posts", itemId: "entry-1" }, "v1", operationId), {
    status: "published", operationId, item: { id: "entry-1", version: "v1", status: "published", futureItemField: true }, locales: [], warnings: []
  });
});

test("shared editing client returns the published languages and why English was not published", async () => {
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  const item = { id: "entry-1", version: "v1", status: "published" };
  const warning = { code: "translation-incomplete", message: "訳の無い欄があります。英語は公開せず、日本語だけを公開しました。", fieldIds: ["title"] };
  const client = createPageEditingApiClient({ origin: "https://host.example", siteId: target.siteId,
    fetch: async () => Response.json({ status: "published", operationId, item, locales: ["ja", "not a locale", 3],
      warnings: [warning, { code: 1, message: "ignored" }, { code: "future", message: "残す", futureField: true }] }) });
  assert.deepEqual(await client.publishCmsItemNow({ siteId: target.siteId, collectionId: "posts", itemId: "entry-1" }, "v1", operationId), {
    status: "published", operationId, item, locales: ["ja"], warnings: [warning, { code: "future", message: "残す" }]
  });
});

test("shared editing client returns the reason and URL when a CMS item cannot be published", async () => {
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  const reason = "公開する URL が、ほかのページか CMS 項目の URL と重なっています。", failedUrl = "https://host.example/articles/clash";
  const client = createPageEditingApiClient({ origin: "https://host.example", siteId: target.siteId,
    fetch: async () => Response.json({ error: "validation_failed", reason, failedUrl, problems: [{ code: "route", message: reason, url: failedUrl }] }, { status: 422 }) });
  await assert.rejects(client.publishCmsItemNow({ siteId: target.siteId, collectionId: "posts", itemId: "entry-1" }, "v1", operationId),
    (error) => error instanceof EditingApiClientError && error.code === "validation_failed" && error.status === 422
      // problems は知っているキー（message など）だけを残す。
      && JSON.stringify(error.details) === JSON.stringify({ reason, failedUrl, problems: [{ message: reason }] }));
});

test("shared editing client reads and saves site breakpoint settings through the discoverable API", async () => {
  const initial = { base: { name: "Mobile", previewWidth: 480 }, breakpoints: [{ name: "Tablet", minWidth: 691, previewWidth: 840 }, { name: "PC", minWidth: 1280, previewWidth: 1280 }] };
  const client = clientFixture({ initialBreakpointSettings: initial });
  const discovery = await client.discover();
  assert.deepEqual(discovery.operations.slice(-2).map(({ id }) => id), ["site.breakpoints.read", "site.breakpoints.save"]);
  const snapshot = await client.readBreakpointSettings();
  assert.deepEqual(snapshot, { settings: initial, version: "b.1" });
  const next = structuredClone(initial); next.breakpoints[0].previewWidth = 800;
  assert.deepEqual(await client.saveBreakpointSettings(snapshot.version, next), { status: "saved", version: "b.2" });
  assert.deepEqual(await client.saveBreakpointSettings(snapshot.version, initial), { status: "conflict" });
  await assert.rejects(client.saveBreakpointSettings("b.2", { ...next, unexpected: true }), TypeError);
});

test("shared page editing client keeps authorization failures stable and rejects cross-site targets", async () => {
  const client = clientFixture({ token: "invalid" });
  await assert.rejects(client.discover(), (error) => error instanceof EditingApiClientError && error.code === "authentication_required" && error.status === 401);
  await assert.rejects(client.read({ ...target, siteId: "another-site" }), TypeError);
});

test("shared page editing client validates the document envelope but leaves custom block validation to the host", async () => {
  const client = clientFixture();
  const candidate = structuredClone(blockDocument); candidate.body.at(-1).props.title = "Edited block";
  const saved = await client.save(target, "v1", candidate);
  assert.equal(saved.status, "saved");
  await assert.rejects(client.save(target, "v1", { ...candidate, arbitrary: true }), (error) => error instanceof EditingApiClientError && error.code === "invalid_response");
});

test("the editor snapshot client uses its block contracts and rejects an incomplete or mismatched version pair", async () => {
  const shared = (pageId, body) => ({ schemaVersion: 1, siteId: target.siteId, pageId, locale: target.locale, revision: 1, title: pageId, tokens: {}, body });
  const presentation = { schemaVersion: 1, siteId: target.siteId, locale: target.locale, version: "p.1", reset: "neutral-v1", tokens: {}, fonts: [],
    shared: { header: shared("header", [blockDocument.body.at(-1)]), footer: shared("footer", []) } };
  const base = { document: blockDocument, version: "v1", presentationVersion: "p.1" };
  const full = { ...base, presentation, editorState: { readOnly: { reason: "Read only" }, englishPublication: { state: "published", retryable: false } } };
  let reply = full;
  const client = createPageEditingApiClient({
    origin: "https://host.example", siteId: target.siteId, editorSnapshot: validationContext,
    fetch: async (_input, init) => {
      assert.equal(init.headers.get("Accept"), "application/json; profile=niho-editor-snapshot-v1");
      return Response.json(reply);
    }
  });
  assert.deepEqual(await client.read(target), full);
  reply = { ...base, presentation };
  assert.deepEqual(await client.read(target), reply, "移行中ホストの表示コンテキストだけを受け取る");
  reply = base;
  assert.deepEqual(await client.read(target), base, "older hosts return the unextended snapshot");
  for (const invalid of [
    { ...full, presentationVersion: "stale" },
    { ...full, presentation: undefined },
    { ...base, presentation, presentationVersion: undefined },
    { ...full, editorState: { englishPublication: { state: "unknown", retryable: true } } }
  ]) {
    reply = invalid;
    await assert.rejects(client.read(target), (error) => error instanceof EditingApiClientError && error.code === "invalid_response");
  }
});

test("shared page editing client prepares a release and safely retries with the same operation ID", async () => {
  const client = clientFixture({ publishing: true });
  const snapshot = await client.read(target);
  assert.equal(snapshot.componentsVersion, "components-v1");
  assert.equal(snapshot.presentationVersion, "presentation-v1");
  const plan = await client.prepareRelease(target, { expectedVersion: snapshot.version, action: "publish", componentsVersion: snapshot.componentsVersion, presentationVersion: snapshot.presentationVersion });
  assert.equal(plan.confirmationToken, "release-token");
  assert.equal(plan.target.pageId, target.pageId);
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  const released = await client.release(target, plan, operationId);
  assert.deepEqual(released, { status: "released", operationId, version: "v2", document: blockDocument });
  assert.deepEqual(await client.release(target, plan, operationId), released);
  await assert.rejects(client.prepareRelease(target, { expectedVersion: "v1", action: "publish" }),
    (error) => error instanceof EditingApiClientError && error.code === "version_conflict" && error.status === 409);
  await assert.rejects(client.release({ ...target, siteId: "another-site" }, plan, operationId), TypeError);
});

test("shared editing client prepares and applies an idempotent multi-page release set with status lookup", async () => {
  const client = clientFixture({ releaseSet: true });
  const discovery = await client.discover();
  assert.ok(discovery.operations.some(({ id }) => id === "pages.release-set-plan"));
  assert.ok(discovery.operations.some(({ id }) => id === "pages.release-set"));
  assert.ok(discovery.operations.some(({ id }) => id === "pages.release-set-status"));
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  const items = [
    { target, expectedVersion: "v1", componentsVersion: "components-v1", presentationVersion: "presentation-v1" },
    { target: { ...target, pageId: "about" }, expectedVersion: "about-v1" }
  ];
  const plan = await client.preparePageReleaseSet(items, undefined, operationId);
  assert.equal(plan.operationId, operationId);
  assert.deepEqual(plan.items, items);
  assert.deepEqual(await client.publishPageReleaseSet(plan), {
    status: "completed", operationId, items: [
      { target, status: "released", version: "v2" }, { target: { ...target, pageId: "about" }, status: "released", version: "about-v2" }
    ]
  });
  assert.deepEqual(await client.publishPageReleaseSet(plan), {
    status: "completed", operationId, items: [
      { target, status: "released", version: "v2" }, { target: { ...target, pageId: "about" }, status: "released", version: "about-v2" }
    ]
  });
  assert.deepEqual(await client.pageReleaseSetStatus(operationId), {
    status: "completed", operationId, httpStatus: 200,
    result: { status: "completed", operationId, items: [
      { target, status: "released", version: "v2" }, { target: { ...target, pageId: "about" }, status: "released", version: "about-v2" }
    ] }
  });
  await assert.rejects(client.preparePageReleaseSet([items[0], items[0]], undefined, operationId), TypeError);
});

test("shared editing client uses a one-item release set for a queued single page", async () => {
  const client = clientFixture({ releaseSet: true, pendingSetOnce: true });
  const operationId = "723e4567-e89b-42d3-a456-426614174000";
  const singleTarget = { siteId: target.siteId, pageId: "about", locale: "ja" };
  const items = [{ target: singleTarget, expectedVersion: "about-v1" }];
  const plan = await client.preparePageReleaseSet(items, undefined, operationId);
  assert.deepEqual(plan.items, items);
  assert.deepEqual(await client.publishPageReleaseSet(plan), {
    status: "publishing", operationId, items: [{ target: singleTarget, status: "pending" }]
  });
  assert.deepEqual(await client.pageReleaseSetStatus(operationId), { status: "received", operationId });
  assert.deepEqual(await client.publishPageReleaseSet(plan), {
    status: "completed", operationId, items: [{ target: singleTarget, status: "released", version: "about-v2" }]
  });
  assert.deepEqual(await client.pageReleaseSetStatus(operationId), {
    status: "completed", operationId, httpStatus: 200,
    result: { status: "completed", operationId, items: [{ target: singleTarget, status: "released", version: "about-v2" }] }
  });
});

test("multi-page release set resumes a pending target without republishing completed pages", async () => {
  const client = clientFixture({ releaseSet: true, pendingSetOnce: true });
  const operationId = "623e4567-e89b-42d3-a456-426614174000";
  const items = [
    { target, expectedVersion: "v1" },
    { target: { ...target, pageId: "about" }, expectedVersion: "about-v1" }
  ];
  const plan = await client.preparePageReleaseSet(items, undefined, operationId);
  assert.deepEqual(await client.publishPageReleaseSet(plan), { status: "publishing", operationId, items: [
    { target, status: "released", version: "v2" }, { target: { ...target, pageId: "about" }, status: "pending" }
  ] });
  assert.deepEqual(await client.pageReleaseSetStatus(operationId), { status: "received", operationId });
  assert.deepEqual(await client.publishPageReleaseSet(plan), { status: "completed", operationId, items: [
    { target, status: "released", version: "v2" }, { target: { ...target, pageId: "about" }, status: "released", version: "about-v2" }
  ] });
  assert.equal((await client.read(target)).version, "v2", "the completed page must not be published again while resuming the pending target");
});

test("multi-page release set reports partial success when one target turns stale", async () => {
  const client = clientFixture({ releaseSet: true, staleAfterSetPrepare: true });
  const operationId = "423e4567-e89b-42d3-a456-426614174000";
  const items = [
    { target, expectedVersion: "v1" },
    { target: { ...target, pageId: "about" }, expectedVersion: "about-v1" }
  ];
  const plan = await client.preparePageReleaseSet(items, undefined, operationId);
  const result = await client.publishPageReleaseSet(plan);
  assert.deepEqual(result, { status: "completed", operationId, items: [
    { target, status: "released", version: "v2" }, { target: { ...target, pageId: "about" }, status: "conflict" }
  ] });
  assert.equal((await client.read(target)).version, "v2", "the successful target must publish even if another target is stale");
  assert.deepEqual(await client.publishPageReleaseSet(plan), result, "retrying the same operation must not publish a completed target twice");
  assert.equal((await client.read(target)).version, "v2");
});

function publicationChangesClient(change, { server = false } = {}) {
  const payload = { version: "changes.v1", changes: [change] };
  if (!server) {
    return createPageEditingApiClient({ origin: "https://host.example", siteId: target.siteId,
      fetch: async (input) => Response.json(String(input).endsWith("/capabilities") || String(input).includes("capabilities")
        ? { apiVersion: "v1", siteId: target.siteId, operations: EDITING_OPERATIONS } : payload) });
  }
  const api = createPageEditingApi({
    async authenticate() { return { kind: "machine", subject: "agent", delegatedBy: "owner" }; },
    async authorize(_actor, capability, scope) { return capability === "pages.read" && scope.siteId === target.siteId; },
    async readPublicationChanges() { return payload; }
  });
  return createPageEditingApiClient({ origin: "https://host.example", siteId: target.siteId, fetch: (input, init) => api(new Request(input, init)) });
}
const pageChange = { kind: "page", target, title: "お知らせ", path: "/notice", reason: "path" };
const sharedChange = { kind: "shared", id: "redirects", label: "転送", appliesToAllPages: true };

test("publication changes list what the site publication releases, and reject CMS items and malformed entries on both sides", async () => {
  for (const server of [false, true]) {
    for (const change of [pageChange, sharedChange]) {
      assert.deepEqual(await publicationChangesClient(change, { server }).readPublicationChanges(), { version: "changes.v1", changes: [change] });
    }
    for (const broken of [{ ...pageChange, path: 1 }, { ...pageChange, title: 1 },
      { ...pageChange, target: { ...target, siteId: "another-site" } }, { ...sharedChange, appliesToAllPages: false }]) {
      await assert.rejects(publicationChangesClient(broken, { server }).readPublicationChanges(),
        (error) => error instanceof EditingApiClientError && ["invalid_response", "host_contract_violation"].includes(error.code));
    }
  }
  // CMS の項目は項目ごとに公開するので、サイトの公開の一覧には出ない。ホストの結果は完全一致で確かめる。
  const cmsChange = { kind: "cms", target: { siteId: target.siteId, collectionId: "posts", itemId: "item_1", locale: "ja" },
    title: "お知らせ", path: "/cms/posts/notice", reason: "draft" };
  for (const strict of [cmsChange, { ...pageChange, reason: "removed" }, { ...pageChange, extra: true }]) {
    const error = await publicationChangesClient(strict, { server: true }).readPublicationChanges().catch((caught) => caught);
    assert.ok(error instanceof EditingApiClientError && error.code === "host_contract_violation", "the host contract is exact");
  }
  // クライアントは、新しいサーバーが足した種類（kind）を読み飛ばし、理由（reason）とキーの追加はそのまま受け取る。
  assert.deepEqual(await publicationChangesClient(cmsChange).readPublicationChanges(), { version: "changes.v1", changes: [] });
  assert.deepEqual(await publicationChangesClient({ ...pageChange, reason: "removed", extra: true }).readPublicationChanges(),
    { version: "changes.v1", changes: [{ ...pageChange, reason: "removed" }] });
});

test("shared editing client sends a page deletion with only its target", async () => {
  const sent = [], page = { siteId: target.siteId, pageId: "trial", locale: "ja", title: "試験", path: "/trial", visibility: "private", published: false };
  const client = createPageEditingApiClient({ origin: "https://host.example", siteId: target.siteId,
    fetch: async (_input, init) => { sent.push(JSON.parse(init.body)); return Response.json({ status: "applied", page }); } });
  const change = { action: "delete", target: { siteId: target.siteId, pageId: "trial", locale: "ja" } };
  assert.equal((await client.changePageNow(change, "page-v1")).page.pageId, "trial");
  assert.deepEqual(sent[0].change, change);
  await assert.rejects(client.changePageNow({ ...change, title: "x" }, "page-v1"), TypeError);
});

/* ---------- 版のずれ（#701）：応答の知らないキー・code を無視・保持する ---------- */

/** 新しいサーバーの discovery。知らない操作・知らないキー・errors の知らない code・capabilities の知らない値を足す。 */
function driftedDiscovery(ids) {
  const known = EDITING_OPERATIONS.filter(({ id }) => ids.includes(id)).map((operation) => ({
    ...operation, errors: [...operation.errors, "brand_new_error"], capabilities: ["future.capability"], hint: "added later" }));
  return { apiVersion: "v1", siteId: target.siteId, deployedAt: "2026-12-03", operations: [...known,
    { id: "site.future-operation", capability: "pages.read", method: "GET", path: "/sites/{siteId}/operations/site.future-operation",
      inputSchema: { type: "object" }, resultSchema: { type: "object" }, errors: ["not_found"] }] };
}
function driftClient(routes) {
  const calls = [];
  const client = createPageEditingApiClient({ origin: "https://host.example", siteId: target.siteId,
    fetch: async (input, init) => {
      const url = new URL(String(input)), key = `${init.method} ${url.pathname.replace(`/api/edit/v1/sites/${target.siteId}`, "")}`;
      calls.push(key);
      const reply = routes[key];
      if (!reply) throw new Error(`unexpected ${key}`);
      return Response.json(reply.body, { status: reply.status ?? 200 });
    } });
  return { client, calls };
}

test("the shared client reads a newer server's discovery, keys, change kinds and warning codes without invalid_response", async () => {
  const page = { kind: "page", target, title: "Home", path: "/", reason: "draft" };
  const { client } = driftClient({
    "GET /capabilities": { body: driftedDiscovery(["site.publication-changes", "site.publish", "pages.catalog"]) },
    "GET /operations/site.publication-changes": { body: { version: "changes.v1", generatedAt: "now", changes: [
      { ...page, badge: "new" }, { kind: "styles", label: "共通スタイル" }] } },
    "POST /operations/site.publish": { body: { status: "released", urls: ["https://host.example/"], elapsedMs: 12, cacheHint: "warm",
      warnings: [{ code: "future-warning", message: "新しい種類の注意", severity: "info" }, { code: "missing-alt", message: "代替テキストがありません" }] } },
    "GET /operations/pages.catalog": { body: { version: "catalog.v1", total: 1, pages: [
      { siteId: target.siteId, pageId: target.pageId, locale: target.locale, title: "Home", path: "/", kind: "page", visibility: "public", published: true, alternatePage: { pageId: "home-en", locale: "en", futureField: true }, translationStatus: "available" }] } },
  });
  const discovery = await client.discover();
  assert.deepEqual(discovery.operations.map(({ id }) => id), ["pages.catalog", "site.publication-changes", "site.publish"], "知らない操作は無視する");
  assert.deepEqual(discovery.operations.find(({ id }) => id === "site.publish"), EDITING_OPERATIONS.find(({ id }) => id === "site.publish"),
    "知っている操作は自分の catalog の定義で読む");
  assert.deepEqual(await client.readPublicationChanges(), { version: "changes.v1", changes: [page] });
  const published = await client.publishSiteNow("changes.v1");
  assert.deepEqual(published.warnings, [{ code: "future-warning", message: "新しい種類の注意" }, { code: "missing-alt", message: "代替テキストがありません" }]);
  assert.equal(Object.hasOwn(published, "cacheHint"), false);
  const catalog = await client.readPageCatalog();
  assert.deepEqual(catalog.pages[0], { siteId: target.siteId, pageId: target.pageId, locale: target.locale, title: "Home", path: "/", kind: "page", visibility: "public", published: true,
    alternatePage: { pageId: "home-en", locale: "en" } });
});

test("the shared client accepts safe publication preview URLs and rejects credentials or non-HTTPS URLs", async () => {
  const response = { url: "https://draft.example/publication/site/id/about?token=fixture", expiresAt: "2030-01-01T00:00:00.000Z",
    affectedUrls: ["https://site.example/about"], warnings: [{ code: "future-warning", message: "確認してください。", severity: "info" }], future: true };
  const clientFor = (body) => driftClient({
    "GET /capabilities": { body: driftedDiscovery(["site.publication-preview"]) },
    "POST /operations/site.publication-preview": { body }
  }).client;
  assert.deepEqual(await clientFor(response).prepareSitePublicationPreview("changes.v1"), {
    url: response.url, expiresAt: response.expiresAt, affectedUrls: response.affectedUrls,
    warnings: [{ code: "future-warning", message: "確認してください。" }]
  });
  for (const [label, invalid] of [
    ["preview HTTP", { ...response, url: "http://draft.example/about" }],
    ["preview credentials", { ...response, url: "https://user:pass@draft.example/about" }],
    ["affected HTTP", { ...response, affectedUrls: ["http://site.example/about"] }],
    ["affected credentials", { ...response, affectedUrls: ["https://user@site.example/about"] }],
    ["warning shape", { ...response, warnings: [{ code: 1, message: "bad" }] }]
  ]) {
    await assert.rejects(clientFor(invalid).prepareSitePublicationPreview("changes.v1"),
      (error) => error instanceof EditingApiClientError && error.code === "invalid_response", label);
  }
});

test("the shared client keeps an unknown error code and its readable reasons instead of request_failed", async () => {
  const { client } = driftClient({
    "GET /capabilities": { body: driftedDiscovery(["site.publication-changes", "site.publish"]) },
    "GET /operations/site.publication-changes": { body: { version: "changes.v1", changes: [] } },
    "POST /operations/site.publish": { status: 422, body: { error: "document_rejected", reason: "保存の検査に落ちた文書があります。", path: "/about",
      problems: [{ message: "見出しが空です", locale: "ja", fieldId: "title", severity: "error" }], traceId: "x" } },
  });
  const error = await client.publishSiteNow("changes.v1").catch((caught) => caught);
  assert.ok(error instanceof EditingApiClientError);
  assert.equal(error.code, "document_rejected");
  assert.equal(error.status, 422);
  assert.deepEqual(error.details, { reason: "保存の検査に落ちた文書があります。", path: "/about", problems: [{ message: "見出しが空です", locale: "ja", fieldId: "title" }] });
  const shapeless = await driftClient({ "GET /capabilities": { status: 503, body: { message: "busy" } } }).client.discover().catch((caught) => caught);
  assert.equal(shapeless.code, "request_failed", "code の無い本文だけ request_failed にする");
  assert.deepEqual(shapeless.details, { message: "busy" });
});

test("the shared client reports a missing operation clearly and keeps unknown keys out of CMS lists and release plans", async () => {
  const missing = await driftClient({ "GET /capabilities": { body: driftedDiscovery(["site.publish"]) } }).client.readPublicationChanges().catch((error) => error);
  assert.equal(missing.code, "not_found");
  assert.equal(missing.status, 404);
  assert.match(missing.details.reason, /site\.publication-changes/u);

  const summary = { id: "entry-1", title: "お知らせ", subtitle: null, imageUrl: null, path: "/news/entry-1", status: "published",
    publishedAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", updatedBy: null, scheduledAt: null, publishFailed: false, order: null };
  const { client } = driftClient({
    "GET /operations/cms.list/posts": { body: { collectionId: "posts", cursor: null, items: [{ ...summary, thumbnailUrl: "/thumb.webp" }] } },
    [`POST /operations/pages.release-plan/${target.pageId}`]: { body: { requestId: "r", plan: { target, expectedVersion: "v1", action: "publish",
      confirmationToken: "token", domain: "https://host.example", changes: [{ path: "title", before: "a", after: "b", kind: "text" }], warnings: [], preview: "x" } } },
  });
  assert.deepEqual(await client.listCmsItems("posts"), [summary]);
  const plan = await client.prepareRelease(target, { expectedVersion: "v1", action: "publish" });
  assert.deepEqual(plan, { target, expectedVersion: "v1", action: "publish", confirmationToken: "token", domain: "https://host.example",
    changes: [{ path: "title", before: "a", after: "b" }] }, "計画は知っているキーだけで作り直す（release にそのまま渡せる）");
  await assert.rejects(client.release(target, { ...plan, preview: "x" }, "123e4567-e89b-42d3-a456-426614174000"), TypeError, "要求の計画は厳格なまま");
});
