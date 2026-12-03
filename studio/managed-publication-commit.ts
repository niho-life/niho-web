import type { PublicationPointer, PublishedEdition } from "./managed-edition.js";
import type { ManagedD1 } from "./managed-sites.js";

type D1Statement = ReturnType<ManagedD1["prepare"]>;

/** 公開 URL の基点。manifest には `url`（origin と接頭辞）を書く。 */
export type PublicationBase = {
  /** `https://host`。 */
  readonly origin: string;
  /** path の接頭辞。独自ドメインは設定値（root は ""）、共有 origin は "/s/<slug>"。 */
  readonly prefix: string;
  /** `origin + prefix`。 */
  readonly url: string;
};

export type PublicationBaseMode =
  /** 今の公開版の基点を保つ。公開版が基点を持たなければ、今の host 設定から作る。 */
  | { readonly kind: "live"; readonly published: Pick<PublishedEdition, "publicBaseUrl"> }
  /** 今の host 設定から作り直す。共通設定・ドメインの公開と、転送の保存。 */
  | { readonly kind: "hosts" }
  /** 取込の検証 host（noindex）。独自ドメインが主 host のときは null。取込を消すとき（#492）に消す。 */
  | { readonly kind: "migration"; readonly projectId: string };

function baseFromUrl(value: string): PublicationBase | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const prefix = url.pathname.replace(/\/$/u, "");
    return { origin: url.origin, prefix, url: url.origin + prefix };
  } catch { return null; }
}

/**
 * 公開 URL の基点を決める。host 設定は `managed_site_hosts` が正で、主 host（`is_primary`）を使う。
 * 主 host が無い Site は、noindex でない共有 host、無ければ `publicOrigin` の `/s/<slug>`。
 */
export async function resolvePublicationBase(db: ManagedD1, siteId: string,
  options: { readonly mode: PublicationBaseMode; readonly publicOrigin?: string | null }): Promise<PublicationBase | null> {
  const { mode } = options;
  if (mode.kind === "live" && mode.published.publicBaseUrl) return baseFromUrl(mode.published.publicBaseUrl);
  if (mode.kind === "migration") {
    const run = await db.prepare(`SELECT imports.verification_origin, managed.slug,
        EXISTS (SELECT 1 FROM managed_site_hosts WHERE site_id = imports.site_id AND is_primary = 1
          AND path_prefix <> ('/s/' || managed.slug)) AS custom_domain
      FROM managed_site_imports AS imports
      JOIN sites ON sites.id = imports.site_id JOIN managed_sites AS managed ON managed.site_id = imports.site_id
      WHERE imports.site_id = ?1 AND sites.project_id = ?2 LIMIT 1`).bind(siteId, mode.projectId)
      .first<{ verification_origin: string; slug: string; custom_domain: number }>();
    // 取込の公開は、設定済みの本番ドメインを書き換えない。
    if (!run || run.custom_domain) return null;
    let hostname: string;
    try {
      const url = new URL(run.verification_origin);
      if (url.protocol !== "https:" || url.origin !== run.verification_origin) return null;
      hostname = url.hostname;
    } catch { return null; }
    const host = await db.prepare(`SELECT noindex FROM managed_site_hosts WHERE site_id = ?1 AND hostname = ?2
      AND path_prefix = ?3 AND enabled = 1 LIMIT 1`).bind(siteId, hostname, "/s/" + run.slug).first<{ noindex: number }>();
    return host?.noindex === 1 ? baseFromUrl(`${run.verification_origin}/s/${run.slug}`) : null;
  }
  const row = await db.prepare(`SELECT managed.slug, primary_host.hostname AS primary_hostname, primary_host.path_prefix AS primary_prefix,
      (SELECT hostname FROM managed_site_hosts WHERE site_id = managed.site_id AND path_prefix = '/s/' || managed.slug
        AND noindex = 0 AND enabled = 1 LIMIT 1) AS shared_hostname
    FROM managed_sites AS managed
    LEFT JOIN managed_site_hosts AS primary_host ON primary_host.site_id = managed.site_id AND primary_host.is_primary = 1
    WHERE managed.site_id = ?1 LIMIT 1`).bind(siteId)
    .first<{ slug: string; primary_hostname: string | null; primary_prefix: string | null; shared_hostname: string | null }>();
  if (!row) return null;
  if (row.primary_hostname !== null) return baseFromUrl(`https://${row.primary_hostname}${row.primary_prefix ?? ""}`);
  if (row.shared_hostname !== null) return baseFromUrl(`https://${row.shared_hostname}/s/${row.slug}`);
  return options.publicOrigin ? baseFromUrl(`${options.publicOrigin}/s/${row.slug}`) : null;
}

/** 値を `?N` にして SQL に埋める。同じ値には同じ番号を使う。 */
export type PublicationBind = (value: unknown) => string;
/** SQL の条件。 */
export type PublicationSql = (bind: PublicationBind) => string;
/** 公開の切替に含める文。`admitted` は、この公開が受け付けられたときだけ真になる条件。 */
export type PublicationStatement = (bind: PublicationBind, admitted: string) => string;

/** `bind` で値を集めながら SQL を組み、1つの文にする。 */
export function preparePublicationSql(db: ManagedD1, build: (bind: PublicationBind) => string): D1Statement {
  const values: unknown[] = [], numbers = new Map<unknown, number>();
  const bind: PublicationBind = (value) => {
    const key = value === undefined ? null : value;
    let number = numbers.get(key);
    if (number === undefined) {
      values.push(key);
      number = values.length;
      numbers.set(key, number);
    }
    return `?${number}`;
  };
  const sql = build(bind);
  return db.prepare(sql).bind(...values);
}

export type PublicationAudit = { readonly id: string; readonly pageId: string; readonly action: string };

export type PublicationCommitInput = {
  readonly siteId: string;
  readonly projectId: string;
  readonly actor: { readonly subject: string; readonly cli: boolean };
  /** 切り替える前の pointer。 */
  readonly expected: PublicationPointer;
  /** 切り替えた後の pointer。`version` は公開ごとに一意。 */
  readonly next: { readonly version: string; readonly manifestKey: string };
  /** 公開履歴に書く、変わった path。 */
  readonly changedPaths: readonly string[];
  /**
   * 切り替える前の状態についての条件。監査があれば監査の行を書く文が、無ければ `before` の各文と pointer が確かめる。
   * 監査が無いときは、`before` の文が変える値をここに書かない（`committed` に書く）。
   */
  readonly gates?: readonly PublicationSql[];
  /** ページの監査。あれば最初の文になり、書けたことが `before` と pointer の条件になる。 */
  readonly audits?: readonly PublicationAudit[];
  /** pointer より前に置く文（ページの公開記録・ページ行・転送の置換など）。 */
  readonly before?: readonly PublicationStatement[];
  /** pointer の条件に足す、`before` の文が効いた後の状態。 */
  readonly committed?: readonly PublicationSql[];
  /** pointer より後に置く文。文は、この公開の pointer が切り替わったときだけ効く。D1 の文をそのまま渡すときは、自分で同じ条件を持つ。 */
  readonly after?: readonly (PublicationStatement | D1Statement)[];
};

export type PublicationCommit = {
  readonly statements: readonly D1Statement[];
  /** 切り替えた後の公開版。成立した後のフックに渡す。 */
  readonly publication: PublishedPublication;
  /** `statements` の中の位置。 */
  readonly audit: number | null;
  readonly before: number;
  readonly pointer: number;
  readonly after: number;
};

/** 公開履歴に残す、変わった path の数の上限。 */
export const MAX_PUBLICATION_HISTORY_PATHS = 100;

/** 公開履歴の行（pointer の更新で trigger が書く）に、公開した人と変わった path を足す。 */
function publicationHistoryDetails(db: ManagedD1, siteId: string, projectId: string, actor: PublicationCommitInput["actor"],
  releaseId: string, changedPaths: readonly string[]): D1Statement {
  const paths = [...new Set(changedPaths)].sort();
  return db.prepare(`UPDATE managed_site_publication_history SET
      actor_name = (SELECT member.display_name || CASE WHEN ?7 = 1 THEN '（CLI）' ELSE '' END FROM sites AS site
        JOIN project_members AS member ON member.project_id = site.project_id
        WHERE site.id = ?1 AND site.project_id = ?2 AND member.access_subject = ?3 LIMIT 1),
      changed_paths_json = ?5, changed_path_count = ?6
    WHERE site_id = ?1 AND release_id = ?4
      AND EXISTS (SELECT 1 FROM managed_site_publication_state WHERE site_id = ?1 AND version = ?4)`)
    .bind(siteId, projectId, actor.subject, releaseId, JSON.stringify(paths.slice(0, MAX_PUBLICATION_HISTORY_PATHS)), paths.length, actor.cli ? 1 : 0);
}

/**
 * 公開版を切り替える文の並び。公開の入口はすべてこれで pointer を書き換える。
 * 並びは [監査, ...before, pointer, 公開履歴, ...after]。最初の文（監査、無ければ before と pointer の各文）が
 * pointer の CAS と `gates` を確かめ、以後の文はそれが効いたときだけ効く。
 */
export function publicationCommitStatements(db: ManagedD1, input: PublicationCommitInput): PublicationCommit {
  const { siteId, projectId, actor, expected, next } = input;
  const audits = input.audits?.length ? input.audits : null;
  const auditPayload = audits ? JSON.stringify(audits.map(({ id, pageId, action }) => ({ id, pageId, action }))) : null;
  const conditions = (bind: PublicationBind, sql: readonly PublicationSql[] = []) => sql.map((condition) => `(${condition(bind)})`);
  const all = (parts: readonly string[]) => parts.length ? parts.join(" AND ") : "1 = 1";
  const expectedPointer = (bind: PublicationBind) => `EXISTS (SELECT 1 FROM managed_site_publication_state
    WHERE site_id = ${bind(siteId)} AND version = ${bind(expected.version)} AND manifest_key IS ${bind(expected.manifestKey)})`;
  const audited = (bind: PublicationBind) => `${bind(audits!.length)} = (SELECT count(*) FROM managed_site_audit
    WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(${bind(auditPayload)})))`;
  // before の文は、この公開の監査が書けていて、pointer がまだ切り替える前の版のときだけ効く。
  // 監査が無い公開は、before の各文が切り替える前の状態を確かめる。
  const admitted = (bind: PublicationBind) => all([expectedPointer(bind), ...audits ? [audited(bind)] : conditions(bind, input.gates)]);
  const switched = (bind: PublicationBind) => `EXISTS (SELECT 1 FROM managed_site_publication_state
    WHERE site_id = ${bind(siteId)} AND version = ${bind(next.version)})`;

  const statements: D1Statement[] = [];
  if (audits) statements.push(preparePublicationSql(db, (bind) => `INSERT INTO managed_site_audit (id, project_id, site_id, actor_subject, action, page_id)
    SELECT json_extract(entry.value, '$.id'), ${bind(projectId)}, ${bind(siteId)}, ${bind(actor.subject)},
      json_extract(entry.value, '$.action'), json_extract(entry.value, '$.pageId')
    FROM json_each(${bind(auditPayload)}) AS entry
    WHERE ${all([expectedPointer(bind), ...conditions(bind, input.gates)])}`));
  const before = statements.length;
  for (const statement of input.before ?? []) statements.push(preparePublicationSql(db, (bind) => statement(bind, admitted(bind))));
  const pointer = statements.length;
  statements.push(preparePublicationSql(db, (bind) => `UPDATE managed_site_publication_state
    SET version = ${bind(next.version)}, manifest_key = ${bind(next.manifestKey)}, updated_at = unixepoch()
    WHERE site_id = ${bind(siteId)} AND version = ${bind(expected.version)} AND manifest_key IS ${bind(expected.manifestKey)}
      AND ${all([audits ? audited(bind) : all(conditions(bind, input.gates)), ...conditions(bind, input.committed)])}`));
  statements.push(publicationHistoryDetails(db, siteId, projectId, actor, next.version, input.changedPaths));
  const after = statements.length;
  for (const statement of input.after ?? []) {
    statements.push(typeof statement === "function" ? preparePublicationSql(db, (bind) => statement(bind, switched(bind))) : statement);
  }
  return { statements, audit: audits ? 0 : null, before, pointer, after,
    publication: { siteId, manifestKey: next.manifestKey, manifestVersion: next.version } };
}

/** 成立した公開。 */
export type PublishedPublication = { readonly siteId: string; readonly manifestKey: string; readonly manifestVersion: string };
/**
 * 公開が成立した後に1回だけ呼ぶフック（書体のサブセットの作り直しなど）。公開の要求は、この処理を待たない。
 * Worker は `ctx.waitUntil` で包んで渡す。例外はフック側で扱う。
 */
export type AfterPublish = (publication: PublishedPublication) => void;

/**
 * 公開版を切り替える batch を実行する。公開の入口はすべてこれを通す。
 * 成立は、pointer が切り替わったこと（`statements` の他の文は、それと同じ条件で効く）。成立したときだけ `afterPublish` を1回呼ぶ。
 * 入口ごとの文の結果は `results` で確かめる。
 */
export async function commitPublication(store: { readonly db: ManagedD1; readonly afterPublish?: AfterPublish | undefined },
  commit: PublicationCommit): Promise<{ readonly committed: boolean; readonly results: Awaited<ReturnType<ManagedD1["batch"]>> }> {
  const results = await store.db.batch(commit.statements);
  if (results.length !== commit.statements.length || results.some((result) => !result.success)) throw new Error("managed publication batch failed");
  // D1 の変更数には trigger の行も入る。pointer の行が変わったかだけを見る。
  const committed = (results[commit.pointer]?.meta?.changes ?? 0) >= 1;
  if (committed) store.afterPublish?.(commit.publication);
  return { committed, results };
}

/** 公開の入口に共通の条件。 */
export const publicationGates = {
  /** Site がアーカイブされていない Project に属する。 */
  project: (siteId: string, projectId: string): PublicationSql => (bind) =>
    `EXISTS (SELECT 1 FROM sites AS site JOIN projects AS project ON project.id = site.project_id
      WHERE site.id = ${bind(siteId)} AND project.id = ${bind(projectId)} AND project.archived_at IS NULL)`,
  /** ページ目録・共通設定・ドメインの版。`undefined` の版は確かめない。 */
  siteVersions: (siteId: string, versions: { readonly catalog?: string; readonly policy?: string; readonly domain?: string;
    readonly redirect?: string }): PublicationSql => (bind) => `EXISTS (SELECT 1 FROM managed_sites WHERE site_id = ${bind(siteId)}${
    versions.catalog === undefined ? "" : ` AND page_catalog_version = ${bind(versions.catalog)}`}${
    versions.policy === undefined ? "" : ` AND public_policy_version = ${bind(versions.policy)}`}${
    versions.domain === undefined ? "" : ` AND public_domain_version = ${bind(versions.domain)}`}${
    versions.redirect === undefined ? "" : ` AND redirect_version = ${bind(versions.redirect)}`})`,
  /** CMS の state がこの generation のままである。 */
  cmsGeneration: (siteId: string, generation: string): PublicationSql => (bind) =>
    `EXISTS (SELECT 1 FROM managed_cms_state WHERE site_id = ${bind(siteId)} AND generation = ${bind(generation)})`
};
