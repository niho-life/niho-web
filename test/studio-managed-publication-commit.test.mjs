import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { DatabaseSync } = await import("node:sqlite").catch(() => ({}));
const testWithD1 = DatabaseSync ? test : test.skip;
const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL("../studio/managed-publication-commit.ts", import.meta.url))],
  bundle: true, format: "esm", platform: "node", target: "node22", write: false
});
const { preparePublicationSql, publicationCommitStatements, resolvePublicationBase } =
  await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));
const migrationDirectory = new URL("../studio/migrations/", import.meta.url);
const migrations = await Promise.all((await readdir(migrationDirectory)).filter((name) => name.endsWith(".sql")).sort()
  .map((name) => readFile(new URL(name, migrationDirectory), "utf8")));

const SITE = "site_a", PROJECT = "project_a", OWNER = "owner-subject";

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  for (const migration of migrations) sqlite.exec(migration);
  sqlite.exec(`INSERT INTO projects (id, name) VALUES ('${PROJECT}', 'Project');
    INSERT INTO sites (id, project_id, name, public_origin) VALUES ('${SITE}', '${PROJECT}', 'Site', NULL);
    INSERT INTO project_members (project_id, access_subject, role, display_name, email) VALUES ('${PROJECT}', '${OWNER}', 'owner', 'Owner', 'owner@example.test');
    INSERT INTO managed_sites (site_id, slug, created_by_subject) VALUES ('${SITE}', 'site-a', '${OWNER}');
    INSERT INTO managed_site_hosts (hostname, path_prefix, site_id, noindex, is_primary) VALUES ('sites.example', '/s/site-a', '${SITE}', 0, 1);
    INSERT INTO managed_site_hosts (hostname, path_prefix, site_id, noindex) VALUES ('preview.sites.example', '/s/site-a', '${SITE}', 1);
    INSERT INTO managed_pages (site_id, page_id, locale, title, path, visibility, current_version, current_revision)
      VALUES ('${SITE}', 'home', 'ja', 'Home', '/', 'public', 'page.v1', 1);`);
  const queries = [];
  const db = {
    prepare(query) {
      queries.push(query);
      const statement = sqlite.prepare(query);
      let params = [];
      return {
        query,
        bind(...values) { params = values; return this; },
        async first() { return statement.get(...params) ?? null; },
        async all() { return this.execute(); },
        execute() {
          if (/^\s*(?:UPDATE|INSERT|DELETE)\b/u.test(query)) return { success: true, meta: statement.run(...params) };
          return { success: true, results: statement.all(...params) };
        }
      };
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.execute());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    }
  };
  const read = () => ({
    pointer: { ...sqlite.prepare("SELECT version, manifest_key FROM managed_site_publication_state WHERE site_id = ?").get(SITE) },
    history: sqlite.prepare(`SELECT release_id, manifest_key, actor_name, changed_paths_json, changed_path_count
      FROM managed_site_publication_history WHERE site_id = ? ORDER BY release_id`).all(SITE).map((row) => ({ ...row })),
    audits: sqlite.prepare("SELECT id, project_id, actor_subject, action, page_id FROM managed_site_audit WHERE site_id = ? ORDER BY id")
      .all(SITE).map((row) => ({ ...row })),
    title: sqlite.prepare("SELECT title FROM managed_pages WHERE site_id = ? AND page_id = 'home'").get(SITE).title,
    redirectVersion: sqlite.prepare("SELECT redirect_version FROM managed_sites WHERE site_id = ?").get(SITE).redirect_version
  });
  return { sqlite, db, queries, read };
}

const release = (digit) => ({ version: digit.repeat(64), manifestKey: `managed-sites/${SITE}/manifests/${digit.repeat(64)}.json` });
const pageAt = (version) => (bind) => `EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ${bind(SITE)} AND page_id = 'home' AND current_version = ${bind(version)})`;
const commitInput = (overrides = {}) => ({
  siteId: SITE, projectId: PROJECT, actor: { subject: OWNER, cli: true },
  expected: { version: "initial", manifestKey: null }, next: release("a"), changedPaths: ["/about", "/", "/about"],
  audits: [{ id: "audit-home", pageId: "home", action: "page.published" }],
  gates: [pageAt("page.v1")],
  before: [(bind, admitted) => `UPDATE managed_pages SET title = title || '+' WHERE site_id = ${bind(SITE)} AND page_id = 'home' AND ${admitted}`],
  committed: [(bind) => `EXISTS (SELECT 1 FROM managed_pages WHERE site_id = ${bind(SITE)} AND page_id = 'home' AND title = 'Home+')`],
  after: [(bind, switched) => `UPDATE managed_sites SET redirect_version = redirect_version || '+' WHERE site_id = ${bind(SITE)} AND ${switched}`],
  ...overrides
});

test("publication SQL binds each distinct value once", () => {
  let prepared;
  const db = { prepare(sql) { return { bind(...values) { prepared = { sql, values }; return this; } }; } };
  preparePublicationSql(db, (bind) => `SELECT ${bind("a")}, ${bind(2)}, ${bind("a")}, ${bind(undefined)}, ${bind(null)}`);
  assert.deepEqual(prepared, { sql: "SELECT ?1, ?2, ?1, ?3, ?3", values: ["a", 2, null] });
});

testWithD1("a publication commit switches the pointer and writes history and audit once", async (t) => {
  const { db, read } = fixture(t);
  const commit = publicationCommitStatements(db, commitInput());
  assert.deepEqual({ audit: commit.audit, before: commit.before, pointer: commit.pointer, after: commit.after, count: commit.statements.length },
    { audit: 0, before: 1, pointer: 2, after: 4, count: 5 }, "audit, entry statements, pointer, history, then statements after the switch");
  const results = await db.batch(commit.statements);
  assert.ok(results.every(({ success }) => success));
  const state = read();
  assert.deepEqual(state.pointer, { version: release("a").version, manifest_key: release("a").manifestKey });
  assert.deepEqual(state.history, [{ release_id: release("a").version, manifest_key: release("a").manifestKey, actor_name: "Owner（CLI）",
    changed_paths_json: JSON.stringify(["/", "/about"]), changed_path_count: 2 }]);
  assert.deepEqual(state.audits, [{ id: "audit-home", project_id: PROJECT, actor_subject: OWNER, action: "page.published", page_id: "home" }]);
  assert.equal(state.title, "Home+");
  assert.equal(state.redirectVersion, "initial+");

  // 同じ版から作った別の公開は、pointer がもう切り替わっているので、どの文も効かない。
  const lost = publicationCommitStatements(db, commitInput({ next: release("b"), audits: [{ id: "audit-lost", pageId: "home", action: "page.published" }],
    gates: [], committed: [] }));
  assert.ok((await db.batch(lost.statements)).every(({ success }) => success));
  assert.deepEqual(read(), state);
  // 同じ文を流し直しても、監査と pointer より前の文は効かない。
  await db.batch(commit.statements.slice(0, commit.pointer + 2));
  assert.deepEqual(read(), state);
});

testWithD1("no statement takes effect when the pointer CAS or a gate does not hold", async (t) => {
  const { db, read } = fixture(t);
  const initial = read();
  const cases = [
    ["another version", { expected: { version: "other", manifestKey: null } }],
    ["another manifest key", { expected: { version: "initial", manifestKey: release("b").manifestKey } }],
    ["a changed page", { gates: [pageAt("page.v0")] }],
    ["another version without audit", { audits: [], expected: { version: "other", manifestKey: null } }],
    ["a changed page without audit", { audits: [], gates: [pageAt("page.v0")] }]
  ];
  for (const [label, overrides] of cases) {
    const commit = publicationCommitStatements(db, commitInput(overrides));
    const results = await db.batch(commit.statements);
    assert.ok(results.every(({ success }) => success), label);
    assert.deepEqual(read(), initial, label);
  }
  // 監査の無い公開でも、条件が合えば同じ並びで切り替わる。
  const commit = publicationCommitStatements(db, commitInput({ audits: [] }));
  assert.equal(commit.audit, null);
  await db.batch(commit.statements);
  const state = read();
  assert.equal(state.pointer.version, release("a").version);
  assert.equal(state.history.length, 1);
  assert.deepEqual(state.audits, []);
  assert.equal(state.title, "Home+");
});

testWithD1("the publication base follows the primary host, the live manifest, or the import verification host", async (t) => {
  const { sqlite, db, queries } = fixture(t);
  const resolve = (mode, publicOrigin) => resolvePublicationBase(db, SITE, { mode, ...(publicOrigin ? { publicOrigin } : {}) });
  const shared = { origin: "https://sites.example", prefix: "/s/site-a", url: "https://sites.example/s/site-a" };
  // 共有 origin。
  assert.deepEqual(await resolve({ kind: "hosts" }), shared);
  assert.deepEqual(await resolve({ kind: "live", published: { publicBaseUrl: null } }), shared, "a live edition without a base uses the hosts");

  // 独自ドメインを主 host にすると、host 設定から作り直す公開だけが新しい基点を使う。
  sqlite.exec(`UPDATE managed_site_hosts SET is_primary = 0 WHERE site_id = '${SITE}';
    INSERT INTO managed_site_hosts (hostname, path_prefix, site_id, noindex, is_primary) VALUES ('www.example.test', '', '${SITE}', 0, 1);`);
  const domain = { origin: "https://www.example.test", prefix: "", url: "https://www.example.test" };
  assert.deepEqual(await resolve({ kind: "hosts" }), domain);
  queries.length = 0;
  assert.deepEqual(await resolve({ kind: "live", published: { publicBaseUrl: shared.url } }), shared, "the live edition keeps its base");
  assert.equal(queries.length, 0, "the live base comes from the manifest without reading D1");
  assert.deepEqual(await resolve({ kind: "live", published: { publicBaseUrl: "https://www.example.test" } }), domain);

  // 取込の検証 host は noindex のときだけ。独自ドメインが主 host なら使わない。
  sqlite.prepare(`INSERT INTO managed_site_imports (site_id, source_digest, plan_digest, actor_subject, verification_origin, home_version, setup_id)
    VALUES (?, ?, ?, ?, 'https://preview.sites.example', 'page.v1', 'setup')`).run(SITE, "1".repeat(64), "2".repeat(64), OWNER);
  const migration = { kind: "migration", projectId: PROJECT };
  assert.equal(await resolve(migration), null, "a configured production domain is never the migration base");
  sqlite.exec(`DELETE FROM managed_site_hosts WHERE site_id = '${SITE}' AND path_prefix = '';
    UPDATE managed_site_hosts SET is_primary = 1 WHERE site_id = '${SITE}' AND hostname = 'sites.example';`);
  assert.deepEqual(await resolve(migration),
    { origin: "https://preview.sites.example", prefix: "/s/site-a", url: "https://preview.sites.example/s/site-a" });
  assert.equal(await resolve({ kind: "migration", projectId: "project_other" }), null);
  sqlite.exec(`UPDATE managed_site_hosts SET noindex = 0 WHERE site_id = '${SITE}' AND hostname = 'preview.sites.example'`);
  assert.equal(await resolve(migration), null, "the verification host must be noindex");

  // 主 host が無い Site は、noindex でない共有 host、無ければ公開 origin。
  sqlite.exec(`UPDATE managed_site_hosts SET is_primary = 0, noindex = 1 WHERE site_id = '${SITE}'`);
  sqlite.exec(`UPDATE managed_site_hosts SET noindex = 0 WHERE site_id = '${SITE}' AND hostname = 'preview.sites.example'`);
  assert.deepEqual(await resolve({ kind: "hosts" }),
    { origin: "https://preview.sites.example", prefix: "/s/site-a", url: "https://preview.sites.example/s/site-a" });
  sqlite.exec(`UPDATE managed_site_hosts SET enabled = 0 WHERE site_id = '${SITE}'`);
  assert.deepEqual(await resolve({ kind: "hosts" }, "https://fallback.example"),
    { origin: "https://fallback.example", prefix: "/s/site-a", url: "https://fallback.example/s/site-a" });
  assert.equal(await resolve({ kind: "hosts" }), null);
});
