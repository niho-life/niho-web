import type { SiteFrame, SiteStyles, SiteStylesSnapshot, SiteStylesVersion } from "../src/site-styles.js";
import { parseSiteStylesWithFrame } from "../src/site-frame.js";
import { bumpChangedComponentVersions } from "../src/component-model.js";
import { componentUsage, parseComponentLibrary } from "../src/components.js";
import { managedBlockContracts } from "../src/managed-embed-block.js";
import { parsePageDocument } from "../src/document.js";
import { managedPageValidation } from "./managed-page-source.js";
import { editionPageKey, readPublishedEdition } from "./managed-edition.js";
import type { ComponentUsageEntry } from "../src/editor-types.js";
import type { ComponentLibrary } from "../src/types.js";
import { loadPublishedSiteManifest } from "./published-site-manifest.js";
import { SiteStylesEditError, renameSiteStyle, rewriteAnimationReferences, type EditingSiteStyleKind, type EditingSiteStylesEdit, type EditingSiteStylesEditRequest,
  type EditingSiteStylesHostAdapter, type EditingSiteStylesUsage } from "../src/editing-site-styles.js";
import { isStyleProperty, parseAnimationNames, referencesTokenVariable } from "../src/style-values.js";
import type { CmsStore } from "./managed-cms-store.js";
import type { ManagedActor, ManagedD1 } from "./managed-sites.js";
import { readPageSource, storePageSource, type PageSourceRow } from "./managed-page-source.js";
import { parseSiteScripts, siteScriptObjectKey } from "../src/site-scripts.js";
import { assertPersistableStyles } from "../src/persistable-styles.js";

const INITIAL_VERSION = "initial";
// 共通の枠（frame）の日英の header・footer も同じ版に入るので、スタイルだけの時より大きく取る。
const MAX_STYLE_BYTES = 1024 * 1024;
const MAX_RETAINED_STYLE_BYTES = 100 * 1024 * 1024;
const DIGEST = /^[0-9a-f]{64}$/u;
const VERSION = /^style\.[0-9a-f-]{36}$/u;
const EMPTY_STYLES: SiteStyles = Object.freeze({});

type StyleState = {
  readonly draft_version: string;
  readonly draft_key: string | null;
  readonly draft_digest: string | null;
  readonly published_version: string;
  readonly published_key: string | null;
  readonly published_digest: string | null;
  readonly retained_bytes: number;
};

type Access = { readonly projectId: string; readonly siteId: string; readonly actor: ManagedActor; readonly capabilities: readonly string[]; readonly ownerOnly?: boolean };

function styleKey(siteId: string, version: string): string {
  return `sites/${encodeURIComponent(siteId)}/site-styles/${version}.json`;
}

/**
 * 版は、部分（tokens・文字スタイル・書体・言語ごとの共通の枠・部品ライブラリ）ごとの blob への参照の一覧。
 * 部分は内容の digest をキーにした不変の blob で、保存1回で増えるのは変えた部分と小さな一覧だけ。
 */
const STYLE_PARTS_FORMAT = "site-styles-parts/1";
type StyleParts = { readonly format: typeof STYLE_PARTS_FORMAT; readonly parts: Readonly<Record<string, string>> };
/** 読んだ版。`parts` は部分の名前ごとの digest（旧形式の版は null）。 */
type StyleVersion = Omit<SiteStylesVersion, "version"> & { readonly parts: ReadonlyMap<string, string> | null };

function stylePartKey(siteId: string, digest: string): string {
  return `sites/${encodeURIComponent(siteId)}/site-styles/parts/${digest}.json`;
}

function isStyleParts(value: unknown): value is StyleParts {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { format, parts } = value as { format?: unknown; parts?: unknown };
  return format === STYLE_PARTS_FORMAT && !!parts && typeof parts === "object" && !Array.isArray(parts)
    && Object.values(parts).every((digest) => typeof digest === "string" && DIGEST.test(digest));
}

/** styles を部分に分ける。共通の枠は `frame:<言語>`、ほかは styles のキーが名前。 */
function splitStyleParts(styles: SiteStyles, componentLibrary: ComponentLibrary | undefined): Map<string, unknown> {
  const parts = new Map<string, unknown>();
  for (const [name, value] of Object.entries(styles)) {
    if (value === undefined) continue;
    if (name === "frame") for (const [locale, frame] of Object.entries(value as SiteFrame)) parts.set(`frame:${locale}`, frame);
    else parts.set(name, value);
  }
  if (componentLibrary) parts.set("componentLibrary", componentLibrary);
  return parts;
}

function joinStyleParts(parts: ReadonlyMap<string, unknown>): SiteStyles {
  const styles: Record<string, unknown> = {}, frame: Record<string, unknown> = {};
  for (const [name, value] of parts) {
    if (name.startsWith("frame:")) frame[name.slice("frame:".length)] = value;
    else if (name !== "componentLibrary") styles[name] = value;
  }
  return (Object.keys(frame).length ? { ...styles, frame } : styles) as SiteStyles;
}

const decodeText = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

/** 版の中身を読む。新形式は部分の blob を digest と照らして組み立てる。 */
async function readStyleObject(store: CmsStore, siteId: string, text: string): Promise<StyleVersion> {
  const value = JSON.parse(text) as unknown;
  // 旧形式（styles 全体を1つの blob）。鎌倉の本番 Site の下書きと公開中の styles が新形式になったら、この分岐を削除する。
  if (!isStyleParts(value)) return { styles: parseSiteStylesWithFrame(value as SiteStyles), parts: null };
  const entries = Object.entries(value.parts);
  const loaded = await Promise.all(entries.map(async ([name, digest]) => {
    const object = await store.bucket.get(stylePartKey(siteId, digest));
    if (!object) throw new Error("managed site styles unavailable");
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength > MAX_STYLE_BYTES || await sha256(bytes) !== digest) throw new Error("managed site styles digest mismatch");
    return [name, JSON.parse(decodeText(bytes)) as unknown] as const;
  }));
  const data = new Map(loaded);
  const componentLibrary = data.has("componentLibrary") ? componentLibraryForSite(data.get("componentLibrary"), siteId) : undefined;
  return { styles: parseSiteStylesWithFrame(joinStyleParts(data)), ...(componentLibrary ? { componentLibrary } : {}), parts: new Map(entries) };
}

function componentLibraryForSite(input: unknown, siteId: string): ComponentLibrary {
  const library = parseComponentLibrary(input, managedBlockContracts);
  if (library.siteId !== siteId) throw new SiteStylesEditError("validation_failed", "このサイトの部品ライブラリを指定してください。", "$.componentLibrary.siteId");
  return library;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const input = new Uint8Array(bytes.byteLength);
  input.set(bytes);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function statePointer(siteId: string, version: string, key: string | null, digest: string | null): { version: string; key: string | null; digest: string | null } {
  if (version === INITIAL_VERSION) {
    if (key !== null || digest !== null) throw new Error("invalid initial site style pointer");
    return { version, key, digest };
  }
  if (!VERSION.test(version) || key !== styleKey(siteId, version) || !digest || !DIGEST.test(digest)) throw new Error("invalid site style pointer");
  return { version, key, digest };
}

function accessSql(access: Access, alias: string, start: number): { readonly sql: string; readonly values: readonly unknown[] } {
  const project = `?${start}`, subject = `?${start + 1}`, client = `?${start + 2}`;
  const grants = access.capabilities.map((capability) => `EXISTS (
    SELECT 1 FROM studio_cli_grants AS style_grant
     WHERE style_grant.site_id = ${alias}.site_id AND style_grant.project_id = style_site.project_id
       AND style_grant.delegated_by_subject = style_member.access_subject AND style_grant.client_id = ${client}
       AND style_grant.capability = '${capability}'
       AND (style_grant.expires_at IS NULL OR style_grant.expires_at > unixepoch())
  )`).join(" AND ");
  return {
    sql: `EXISTS (
      SELECT 1 FROM managed_sites AS style_managed
      JOIN sites AS style_site ON style_site.id = style_managed.site_id
      JOIN project_members AS style_member ON style_member.project_id = style_site.project_id
       WHERE style_managed.site_id = ${alias}.site_id AND style_site.project_id = ${project}
         AND style_member.access_subject = ${subject} AND style_member.role ${access.ownerOnly ? "= 'owner'" : "IN ('owner', 'editor')"}
         AND (${client} IS NULL OR (style_member.role = 'owner' AND ${grants}))
    )`,
    values: [access.projectId, access.actor.subject, access.actor.cliClientId ?? null]
  };
}

async function scopedState(db: ManagedD1, access: Access): Promise<(StyleState & { readonly manifest_key: string | null }) | null> {
  const scope = accessSql(access, "managed_site_styles", 2);
  return db.prepare(`SELECT draft_version, draft_key, draft_digest, published_version, published_key, published_digest, retained_bytes,
      (SELECT manifest_key FROM managed_site_publication_state WHERE site_id = managed_site_styles.site_id) AS manifest_key
    FROM managed_site_styles WHERE site_id = ?1 AND ${scope.sql} LIMIT 1`)
    .bind(access.siteId, ...scope.values).first<StyleState & { readonly manifest_key: string | null }>();
}

async function readVersion(store: CmsStore, siteId: string, version: string, key: string | null, digest: string | null): Promise<StyleVersion> {
  const pointer = statePointer(siteId, version, key, digest);
  if (pointer.key === null) return { styles: parseSiteStylesWithFrame(EMPTY_STYLES), parts: new Map() };
  const object = await store.bucket.get(pointer.key);
  if (!object) throw new Error("managed site styles unavailable");
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.byteLength > MAX_STYLE_BYTES || await sha256(bytes) !== pointer.digest) throw new Error("managed site styles digest mismatch");
  const read = await readStyleObject(store, siteId, decodeText(bytes));
  if (sharedDataBytes(read.styles, read.componentLibrary) > MAX_STYLE_BYTES) throw new Error("managed site styles exceed size limit");
  return read;
}

async function readPointer(store: CmsStore, siteId: string, version: string, key: string | null, digest: string | null): Promise<SiteStylesVersion> {
  const { parts: _parts, ...shared } = await readVersion(store, siteId, version, key, digest);
  return { version, ...shared };
}

async function snapshotFromState(store: CmsStore, siteId: string, state: StyleState): Promise<SiteStylesSnapshot> {
  const draftPointer = statePointer(siteId, state.draft_version, state.draft_key, state.draft_digest);
  const publishedPointer = statePointer(siteId, state.published_version, state.published_key, state.published_digest);
  const draft = await readPointer(store, siteId, draftPointer.version, draftPointer.key, draftPointer.digest);
  const published = draftPointer.version === publishedPointer.version && draftPointer.key === publishedPointer.key
    ? draft : await readPointer(store, siteId, publishedPointer.version, publishedPointer.key, publishedPointer.digest);
  return { draft, published };
}

export async function readManagedSiteStyles(store: CmsStore, siteId: string): Promise<SiteStylesSnapshot> {
  const state = await store.db.prepare(`SELECT draft_version, draft_key, draft_digest, published_version, published_key, published_digest, retained_bytes
    FROM managed_site_styles WHERE site_id = ?1 LIMIT 1`).bind(siteId).first<StyleState>();
  if (!state) throw new Error("managed site styles unavailable");
  return snapshotFromState(store, siteId, state);
}

export async function readManagedPublishedSiteStyles(store: CmsStore, siteId: string): Promise<SiteStyles> {
  return (await readManagedSiteStyles(store, siteId)).published.styles;
}

export async function siteStylesForPublication(store: CmsStore, siteId: string,
  published: SiteStylesSnapshot["published"], version = published.version): Promise<SiteStylesSnapshot["published"]> {
  if (version === published.version) return published;
  if (version === INITIAL_VERSION) return { version, styles: parseSiteStylesWithFrame(EMPTY_STYLES) };
  if (!VERSION.test(version)) throw new Error("invalid published site style version");
  // Past manifests pin the immutable R2 key by version. D1 keeps digests for the live pointers only.
  const object = await store.bucket.get(styleKey(siteId, version));
  if (!object) throw new Error("historical site styles unavailable");
  const bytes = await object.arrayBuffer();
  if (bytes.byteLength > MAX_STYLE_BYTES) throw new Error("managed site styles exceed size limit");
  const { parts: _parts, ...shared } = await readStyleObject(store, siteId, decodeText(new Uint8Array(bytes)));
  if (sharedDataBytes(shared.styles, shared.componentLibrary) > MAX_STYLE_BYTES) throw new Error("managed site styles exceed size limit");
  return { version, ...shared };
}

function containsReference(value: unknown, styleKind: EditingSiteStyleKind, name: string, cssValue = false): boolean {
  if (typeof value === "string") return styleKind === "token" && cssValue && referencesTokenVariable(value, name);
  if (Array.isArray(value)) return value.some((entry) => containsReference(entry, styleKind, name, cssValue));
  if (!value || typeof value !== "object") return false;
  const source = value as Record<string, unknown>;
  if (styleKind === "token" && Object.keys(source).length === 1 && source.token === name) return true;
  if (styleKind === "textStyle" && source.textStyle === name) return true;
  if (styleKind === "keyframes" && typeof source.animationName === "string" && parseAnimationNames(source.animationName, "$.animationName").includes(name)) return true;
  const token = typeof source.type === "string" && ["color", "length", "fontFamily", "number", "value"].includes(source.type) && Object.hasOwn(source, "value");
  return Object.entries(source).some(([key, entry]) => containsReference(entry, styleKind, name, isStyleProperty(key) || key === "backgroundImage" || token && key === "value"));
}

async function pageUsages(store: CmsStore, access: Access, styleKind: EditingSiteStyleKind, name: string, styles: SiteStyles, components?: ComponentLibrary) {
  const scope = accessSql(access, "page", 2);
  const rows = await store.db.prepare(`SELECT DISTINCT page.site_id, page.page_id, page.locale, page.path,
      version.revision, version.document_json, version.document_key, version.document_digest
    FROM managed_pages AS page
    JOIN managed_page_versions AS version ON version.site_id = page.site_id AND version.page_id = page.page_id AND version.locale = page.locale
      AND (version.revision = page.current_revision OR version.revision = page.published_revision)
    WHERE page.site_id = ?1 AND ${scope.sql} ORDER BY page.page_id, page.locale, version.revision LIMIT 10001`)
    .bind(access.siteId, ...scope.values).all<PageSourceRow & { readonly path: string }>();
  if (!rows.success || !rows.results || rows.results.length > 10000) throw new Error("managed site style usage lookup failed");
  const usages = new Map<string, { readonly kind: "page"; readonly id: string; readonly locale: string; readonly path: string }>();
  for (const row of rows.results) {
    const document = await readPageSource(store, row, styles, components);
    if (styleKind === "keyframes" && Object.hasOwn(document.keyframes ?? {}, name)) continue;
    if (containsReference(styleKind === "keyframes" ? document.body : document, styleKind, name)) {
      const key = `${row.page_id}\u0000${row.locale}`;
      usages.set(key, { kind: "page", id: row.page_id, locale: row.locale, path: row.path });
    }
  }
  return [...usages.values()];
}

type CurrentPageSource = PageSourceRow & { readonly title: string; readonly path: string; readonly current_version: string;
  readonly bindings_json: string | null; readonly source_revision: number | null };
type KeyframePageRewrite = CurrentPageSource & { readonly nextVersion: string; readonly nextRevision: number;
  readonly document: Awaited<ReturnType<typeof readPageSource>>; readonly source: NonNullable<Awaited<ReturnType<typeof storePageSource>>> };

/** keyframes rename が参照する現在のページ下書きだけを、共通版と同じ D1 transaction で進める準備をする。 */
async function prepareKeyframePageRewrites(store: CmsStore, access: Access, current: StyleVersion,
  styles: SiteStyles, componentLibrary: ComponentLibrary | undefined, renames: readonly { readonly from: string; readonly to: string }[]) {
  if (!renames.length) return { rows: [] as CurrentPageSource[], rewrites: [] as KeyframePageRewrite[],
    usages: [] as { kind: "page"; id: string; locale: string; path: string }[] };
  const scope = accessSql(access, "page", 2);
  const result = await store.db.prepare(`SELECT page.site_id, page.page_id, page.locale, page.title, page.path, page.current_version,
      version.revision, version.document_json, version.document_key, version.document_digest, version.bindings_json, version.source_revision
    FROM managed_pages AS page
    JOIN managed_page_versions AS version ON version.site_id = page.site_id AND version.page_id = page.page_id AND version.locale = page.locale
      AND version.revision = page.current_revision
    WHERE page.site_id = ?1 AND ${scope.sql} ORDER BY page.page_id, page.locale LIMIT 1001`)
    .bind(access.siteId, ...scope.values).all<CurrentPageSource>();
  if (!result.success || !result.results || result.results.length > 1000) throw new Error("managed keyframe rename page lookup failed");
  const rewrites: KeyframePageRewrite[] = [], usages: { kind: "page"; id: string; locale: string; path: string }[] = [];
  for (const row of result.results) {
    let document = await readPageSource(store, row, current.styles, current.componentLibrary), changed = false;
    for (const { from, to } of renames) {
      // ページ定義が同名なら参照先はサイト定義ではない。改名してはいけない。
      if (Object.hasOwn(document.keyframes ?? {}, from)) continue;
      if (!containsReference(document.body, "keyframes", from)) continue;
      // 改名先にページ override があると参照先の意味が変わるため、利用箇所として返す。
      if (Object.hasOwn(document.keyframes ?? {}, to)) {
        usages.push({ kind: "page", id: row.page_id, locale: row.locale, path: row.path });
        continue;
      }
      document = { ...document, body: rewriteAnimationReferences(document.body, from, to) as typeof document.body };
      changed = true;
    }
    if (!changed) continue;
    const nextRevision = row.revision + 1, nextVersion = `p.${crypto.randomUUID()}`;
    let parsed;
    try {
      parsed = parsePageDocument({ ...document, revision: nextRevision }, managedBlockContracts, managedPageValidation(styles, componentLibrary));
    } catch (error) {
      throw new SiteStylesEditError("validation_failed", error instanceof Error ? error.message : "ページの animation 参照を更新できません。", "$.edits");
    }
    const source = await storePageSource(store.bucket, parsed, nextVersion, styles, componentLibrary);
    if (!source) throw new SiteStylesEditError("validation_failed", `「${row.title}」（${row.locale}）の保存サイズが上限を超えます。`, "$.edits");
    rewrites.push({ ...row, nextVersion, nextRevision, document: parsed, source });
  }
  return { rows: [...result.results], rewrites, usages };
}

type ComponentPageSource = PageSourceRow & { readonly title: string; readonly current_version: string; readonly bindings_json: string | null;
  readonly draft: 0 | 1; readonly published: 0 | 1 };

async function componentPageSources(store: CmsStore, siteId: string, edition: Awaited<ReturnType<typeof readPublishedEdition>>) {
  const publishedPages = [...edition.pages.values()].map(({ pageId, locale, revision }) => [pageId, locale, revision]);
  const pages = await store.db.prepare(`WITH published AS (
      SELECT json_extract(value, '$[0]') AS page_id, json_extract(value, '$[1]') AS locale,
        json_extract(value, '$[2]') AS revision FROM json_each(?2)
    )
    SELECT page.site_id, page.page_id, page.locale, page.title, page.current_version,
      source.revision, source.document_json, source.document_key, source.document_digest, source.bindings_json,
      source.revision = page.current_revision AS draft, COALESCE(source.revision = published.revision, 0) AS published
    FROM managed_pages AS page LEFT JOIN published ON published.page_id = page.page_id AND published.locale = page.locale
    JOIN managed_page_versions AS source
      ON source.site_id = page.site_id AND source.page_id = page.page_id AND source.locale = page.locale
      AND (source.revision = page.current_revision OR source.revision = published.revision)
    WHERE page.site_id = ?1 ORDER BY page.page_id, page.locale, source.revision LIMIT 1001`)
    .bind(siteId, JSON.stringify(publishedPages)).all<ComponentPageSource>();
  if (!pages.success || !pages.results || pages.results.length > 1000) throw new Error("managed component usage lookup failed");
  return pages.results;
}

/** 保存済みの下書きと公開中の頁を同じ行にまとめる。サイト全体を切り戻した場合も配信中の版を使う。 */
export async function managedComponentUsage(store: CmsStore, siteId: string): Promise<ComponentUsageEntry[]> {
  const snapshot = await readManagedSiteStyles(store, siteId);
  if (!snapshot.draft.componentLibrary && !snapshot.published.componentLibrary) return [];
  const edition = await readPublishedEdition(store, siteId);
  const published = await siteStylesForPublication(store, siteId, snapshot.published, edition.siteStylesVersion);
  const rows = await componentPageSources(store, siteId, edition), usage = new Map<string, ComponentUsageEntry>();
  for (let start = 0; start < rows.length; start += 12) {
    for (const entry of await Promise.all(rows.slice(start, start + 12).map(async (row): Promise<ComponentUsageEntry | undefined> => {
      const counts = async ({ styles, componentLibrary }: SiteStylesVersion) => componentLibrary?.components.length
        ? componentUsage(await readPageSource(store, row, styles, componentLibrary), componentLibrary) : {};
      const components = row.draft ? await counts(snapshot.draft) : {};
      const publishedComponents = row.published ? snapshot.draft.version === published.version && row.draft ? components : await counts(published) : {};
      if (!Object.keys(components).length && !Object.keys(publishedComponents).length) return undefined;
      const bindings = row.bindings_json ? JSON.parse(row.bindings_json) as { detail?: unknown } : undefined;
      return { target: { siteId, pageId: row.page_id, locale: row.locale }, title: row.title,
        role: bindings?.detail ? "template" : "page", components, publishedComponents };
    }))) {
      if (!entry) continue;
      const key = editionPageKey(entry.target.pageId, entry.target.locale), previous = usage.get(key);
      usage.set(key, previous ? { ...entry, components: { ...previous.components, ...entry.components },
        publishedComponents: { ...previous.publishedComponents, ...entry.publishedComponents } } : entry);
    }
  }
  return [...usage.values()];
}

async function validateComponentPages(store: CmsStore, siteId: string, state: StyleState, current: StyleVersion, styles: SiteStyles, componentLibrary: ComponentLibrary,
  rewrites: readonly KeyframePageRewrite[], renames: readonly { readonly from: string; readonly to: string }[]) {
  if (!current.componentLibrary?.components.length && state.published_key === null) return null;
  const edition = await readPublishedEdition(store, siteId);
  const release = await readPointer(store, siteId, state.published_version, state.published_key, state.published_digest);
  const published = await siteStylesForPublication(store, siteId, release, edition.siteStylesVersion);
  const rows = await componentPageSources(store, siteId, edition);
  for (let start = 0; start < rows.length; start += 12) {
    await Promise.all(rows.slice(start, start + 12).map(async (row) => {
      const previous = row.draft ? current : published;
      if (!previous.componentLibrary?.components.length) return;
      let document = row.draft
        ? rewrites.find((rewrite) => rewrite.page_id === row.page_id && rewrite.locale === row.locale)?.document
        : undefined;
      if (!document) {
        document = await readPageSource(store, row, previous.styles, previous.componentLibrary);
        // 公開中の旧版も、新しい部品定義と組み合わせる検査ではサイト参照を改名する。
        for (const { from, to } of renames) if (!Object.hasOwn(document.keyframes ?? {}, from))
          document = { ...document, body: rewriteAnimationReferences(document.body, from, to) as typeof document.body };
      }
      if (!Object.keys(componentUsage(document, previous.componentLibrary)).length) return;
      try { parsePageDocument(document, managedBlockContracts, managedPageValidation(styles, componentLibrary)); }
      catch { throw new SiteStylesEditError("validation_failed", `「${row.title}」（${row.locale}）でこの部品を表示できなくなります。使用中の部品と個別設定を確認してください。`, "$.componentLibrary"); }
    }));
  }
  // 共通版が保存されるまでに、検査した頁へ新しい配置が保存された場合は確定しない。
  return { publicationVersion: edition.version, pages: JSON.stringify(rows.filter(({ draft }) => draft)
    .map(({ page_id, locale, current_version }) => [page_id, locale, current_version])) };
}

const styleLabel = (kind: EditingSiteStyleKind) => kind === "token" ? "トークン" : kind === "textStyle" ? "文字スタイル" : "キーフレーム";
function definesStyle(styles: SiteStyles, kind: EditingSiteStyleKind, name: string): boolean {
  const definitions = kind === "token" ? styles.tokens : kind === "textStyle" ? styles.textStyles : styles.keyframes;
  return !!definitions && Object.hasOwn(definitions, name);
}

function applyEdits(current: StyleVersion, input: EditingSiteStylesEditRequest, siteId: string):
  { readonly styles: SiteStyles; readonly componentLibrary: ComponentLibrary | undefined; readonly changed: boolean } {
  let styles = parseSiteStylesWithFrame(current.styles), componentLibrary = current.componentLibrary;
  for (const [index, edit] of input.edits.entries()) {
    if (edit.type === "componentLibrary") {
      componentLibrary = componentLibraryForSite(edit.value, siteId);
      continue;
    }
    if (edit.type === "frame") {
      const { frame: previous, ...rest } = styles, frame = { ...previous };
      if (edit.value === null) delete frame[edit.locale]; else frame[edit.locale] = edit.value;
      styles = Object.keys(frame).length ? { ...rest, frame } : rest;
      continue;
    }
    if (edit.type === "fonts") {
      const { fonts: _previous, ...rest } = styles;
      styles = edit.value.length ? { ...rest, fonts: [...edit.value] } : rest;
      continue;
    }
    if (edit.type === "keyframes") {
      const { keyframes: _previous, ...rest } = styles;
      styles = Object.keys(edit.value).length ? { ...rest, keyframes: edit.value } : rest;
      continue;
    }
    if (edit.type === "scripts") {
      const { scripts: _previous, ...rest } = styles;
      styles = edit.value.length ? { ...rest, scripts: [...edit.value] } : rest;
      continue;
    }
    if (edit.type === "set") {
      if (edit.styleKind === "token") {
        const before = styles.tokens?.[edit.name];
        if (before !== undefined && JSON.stringify(before) === JSON.stringify(edit.value)) continue;
        styles = { ...styles, tokens: { ...styles.tokens, [edit.name]: edit.value } };
      } else {
        const before = styles.textStyles?.[edit.name];
        if (before !== undefined && JSON.stringify(before) === JSON.stringify(edit.value)) continue;
        styles = { ...styles, textStyles: { ...styles.textStyles, [edit.name]: edit.value } };
      }
      continue;
    }
    if (edit.type === "rename") {
      if (!definesStyle(styles, edit.styleKind, edit.from))
        throw new SiteStylesEditError("validation_failed", `名前を変える${styleLabel(edit.styleKind)}がありません。`, `$.edits[${index}].from`);
      if (definesStyle(styles, edit.styleKind, edit.to))
        throw new SiteStylesEditError("validation_failed", `同じ名前の${styleLabel(edit.styleKind)}がすでにあります。`, `$.edits[${index}].to`);
      styles = renameSiteStyle(styles, edit.styleKind, edit.from, edit.to);
      if (edit.styleKind === "keyframes" && componentLibrary) componentLibrary = rewriteAnimationReferences(componentLibrary, edit.from, edit.to) as ComponentLibrary;
      continue;
    }
    if (!definesStyle(styles, edit.styleKind, edit.name))
      throw new SiteStylesEditError("validation_failed", `消す${styleLabel(edit.styleKind)}がありません。`, `$.edits[${index}].name`);
    if (edit.styleKind === "token") {
      const tokens = { ...styles.tokens };
      delete tokens[edit.name];
      styles = { ...styles, tokens };
    } else if (edit.styleKind === "textStyle") {
      const textStyles = { ...styles.textStyles };
      delete textStyles[edit.name];
      styles = { ...styles, textStyles };
    } else {
      const keyframes = { ...styles.keyframes };
      delete keyframes[edit.name];
      styles = { ...styles, keyframes };
    }
  }
  const previous = current.componentLibrary;
  if (componentLibrary && componentLibrary !== previous) {
    const normalized = bumpChangedComponentVersions({ ...componentLibrary, revision: previous?.revision ?? 1,
      components: componentLibrary.components.map((component) => ({ ...component, version: 1 })) }, previous);
    componentLibrary = JSON.stringify(normalized) === JSON.stringify(previous) ? previous
      : { ...normalized, revision: (previous?.revision ?? 1) + 1 };
  }
  return { styles, componentLibrary, changed: JSON.stringify(styles) !== JSON.stringify(current.styles) || componentLibrary !== previous };
}

async function validateSiteScripts(store: CmsStore, siteId: string, styles: SiteStyles): Promise<void> {
  const scripts = parseSiteScripts(styles.scripts ?? []);
  if (!scripts.length) return;
  const pages = new Set(scripts.flatMap((script) => script.pages ?? []));
  if (pages.size) {
    const result = await store.db.prepare(`SELECT DISTINCT page_id FROM managed_pages WHERE site_id = ?1 ORDER BY page_id LIMIT 501`)
      .bind(siteId).all<{ readonly page_id: string }>();
    if (!result.success || !result.results || result.results.length > 500) throw new Error("managed site script page lookup failed");
    const actual = new Set(result.results.map(({ page_id }) => page_id));
    for (const page of pages) if (!actual.has(page))
      throw new SiteStylesEditError("validation_failed", "対象ページがこのサイトにありません。", "$.scripts.pages");
  }
  await Promise.all(scripts.map(async (script) => {
    const object = await store.bucket.get(siteScriptObjectKey(siteId, script.sha256));
    if (!object) throw new SiteStylesEditError("validation_failed", "登録した JavaScript が見つかりません。先にファイルを登録してください。", "$.scripts.sha256");
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength !== script.bytes || bytes.byteLength > 256 * 1024 || await sha256(bytes) !== script.sha256)
      throw new SiteStylesEditError("validation_failed", "登録した JavaScript のサイズまたは SHA-256 が一致しません。", "$.scripts.sha256");
  }));
}

function sharedDataBytes(styles: SiteStyles, componentLibrary: ComponentLibrary | undefined): number {
  const encoder = new TextEncoder();
  return encoder.encode(JSON.stringify(styles)).byteLength + (componentLibrary ? encoder.encode(JSON.stringify(componentLibrary)).byteLength : 0);
}

/**
 * styles の新しい版を保存する。部分ごとに digest の blob にし、`known`（前の版の部分）に無く、新しく書いた部分と版の一覧の大きさを `bytes` で返す。
 * `parts` は、この版の部分の digest。続けて保存する版の `known` に渡せる。
 */
export async function putManagedSiteStyles(store: CmsStore, siteId: string, styles: SiteStyles, known: ReadonlySet<string> = new Set(),
  componentLibrary?: ComponentLibrary): Promise<{
  readonly version: string; readonly key: string; readonly digest: string; readonly bytes: number; readonly parts: ReadonlySet<string> }> {
  const parsed = parseSiteStylesWithFrame(styles), encoder = new TextEncoder();
  try { assertPersistableStyles({ siteStyles: parsed, ...(componentLibrary ? { componentLibrary } : {}) }); }
  catch (error) { throw new SiteStylesEditError("validation_failed", error instanceof Error ? error.message : "CSS の値が正しくありません。"); }
  if (sharedDataBytes(parsed, componentLibrary) > MAX_STYLE_BYTES)
    throw new SiteStylesEditError("validation_failed", `共通スタイル・共通の枠・部品ライブラリが上限の ${MAX_STYLE_BYTES / 1024 / 1024} MiB を超えます。`);
  const parts: Record<string, string> = {}, bodies = new Map<string, Uint8Array>();
  for (const [name, value] of splitStyleParts(parsed, componentLibrary)) {
    const body = encoder.encode(JSON.stringify(value)), digest = await sha256(body);
    parts[name] = digest;
    bodies.set(digest, body);
  }
  let written = 0;
  // 同じ digest の部分は同じ内容なので書き直さない。新しく書いた部分だけを保持容量に足す。
  await Promise.all([...bodies].filter(([digest]) => !known.has(digest)).map(async ([digest, body]) => {
    if (await store.bucket.put(stylePartKey(siteId, digest), decodeText(body), { onlyIf: new Headers({ "If-None-Match": "*" }) }) !== null) written += body.byteLength;
  }));
  const json = JSON.stringify({ format: STYLE_PARTS_FORMAT, parts } satisfies StyleParts), bytes = encoder.encode(json);
  const version = `style.${crypto.randomUUID()}`, key = styleKey(siteId, version), digest = await sha256(bytes);
  if (await store.bucket.put(key, json, { onlyIf: new Headers({ "If-None-Match": "*" }) }) === null) {
    const existing = await store.bucket.get(key);
    const stored = existing && new Uint8Array(await existing.arrayBuffer());
    if (!stored || stored.length !== bytes.length || stored.some((byte, index) => byte !== bytes[index])) throw new Error("managed site styles immutable object collision");
  }
  return { version, key, digest, bytes: bytes.byteLength + written, parts: new Set(Object.values(parts)) };
}

/** styles の draft は、サイトの公開でほかの変更と一緒に公開する。ここには公開の操作を置かない。 */
export function managedSiteStylesAdapter(store: CmsStore, projectId: string): EditingSiteStylesHostAdapter<ManagedActor> {
  const accessFor = (actor: ManagedActor, siteId: string, capabilities: readonly string[]): Access => ({ projectId, siteId, actor, capabilities });
  return {
    async read(actor, siteId) {
      const state = await scopedState(store.db, accessFor(actor, siteId, ["site.settings.read"]));
      if (!state) return null;
      const snapshot = await snapshotFromState(store, siteId, state);
      // 部品の公開中の版は、切り戻し後も配信中の manifest の共通版から読む。
      if (!snapshot.published.componentLibrary || !state.manifest_key) return snapshot;
      const manifest = await loadPublishedSiteManifest(store.bucket, siteId, state.manifest_key);
      if (!manifest) throw new Error("managed publication manifest unavailable");
      return { draft: snapshot.draft, published: await siteStylesForPublication(store, siteId, snapshot.published, manifest.siteStylesVersion ?? INITIAL_VERSION) };
    },
    async edit(actor, siteId, input) {
      const scriptsEdit = input.edits.some((edit) => edit.type === "scripts");
      const access = { ...accessFor(actor, siteId, ["site.settings.write"]), ...(scriptsEdit ? { ownerOnly: true } : {}) };
      const state = await scopedState(store.db, access);
      if (!state) throw new Error("managed site styles unavailable");
      if (state.draft_version !== input.expectedVersion) return { status: "conflict" };
      const current = await readVersion(store, siteId, state.draft_version, state.draft_key, state.draft_digest);
      let replacedKeyframes: Extract<EditingSiteStylesEdit, { readonly type: "keyframes" }> | undefined;
      for (const edit of input.edits) if (edit.type === "keyframes") replacedKeyframes = edit;
      const renamedKeyframeSources = new Set(input.edits.flatMap((edit) => edit.type === "rename" && edit.styleKind === "keyframes" ? [edit.from] : []));
      const removedKeyframes = new Set<string>(replacedKeyframes
        ? Object.keys(current.styles.keyframes ?? {}).filter((name) => !Object.hasOwn(replacedKeyframes.value, name) && !renamedKeyframeSources.has(name))
        : []);
      for (const edit of input.edits) if (edit.type === "delete" && edit.styleKind === "keyframes") removedKeyframes.add(edit.name);
      const removedKeyframePageUsages = new Map<string, EditingSiteStylesUsage[]>();
      for (const name of removedKeyframes) {
        const usages = await pageUsages(store, access, "keyframes", name, current.styles, current.componentLibrary);
        removedKeyframePageUsages.set(name, usages);
      }
      for (const edit of input.edits) if (edit.type === "delete" || edit.type === "rename") {
        if (edit.styleKind === "keyframes") continue;
        const usages = await pageUsages(store, access, edit.styleKind, edit.type === "delete" ? edit.name : edit.from, current.styles, current.componentLibrary);
        if (usages.length) return { status: "referenced", usages };
      }
      const applied = applyEdits(current, input, siteId);
      if (!applied.changed) return { status: "conflict" };
      for (const edit of input.edits) if (edit.type === "delete" && edit.styleKind === "token") {
        const styleUsages = [
          ...Object.entries(applied.styles.tokens ?? {}).filter(([, token]) => containsReference(token, "token", edit.name))
            .map(([tokenName]) => ({ kind: "siteStyle" as const, id: siteId, path: `tokens.${tokenName}` })),
          ...Object.entries(applied.styles.textStyles ?? {}).filter(([, style]) => containsReference(style, "token", edit.name))
            .map(([styleName]) => ({ kind: "siteStyle" as const, id: siteId, path: `textStyles.${styleName}` })),
          ...Object.entries(applied.styles.keyframes ?? {}).filter(([, definition]) => containsReference(definition, "token", edit.name))
            .map(([keyframeName]) => ({ kind: "siteStyle" as const, id: siteId, path: `keyframes.${keyframeName}` }))
        ];
        if (styleUsages.length) return { status: "referenced", usages: styleUsages };
      }
      for (const name of removedKeyframes) {
        const usages = [
          ...(removedKeyframePageUsages.get(name) ?? []),
          ...Object.entries(applied.styles.frame ?? {}).filter(([, frame]) => containsReference(frame, "keyframes", name))
            .map(([locale]) => ({ kind: "locale" as const, id: siteId, locale, path: `frame.${locale}` })),
          ...(applied.componentLibrary?.components ?? []).filter((component) => containsReference(component.root, "keyframes", name))
            .map((component) => ({ kind: "component" as const, id: component.id, path: "root" }))
        ];
        if (usages.length) return { status: "referenced", usages };
      }
      const styles = parseSiteStylesWithFrame(applied.styles);
      if (scriptsEdit) await validateSiteScripts(store, siteId, styles);
      const { componentLibrary } = applied;
      const keyframeRenames = input.edits.flatMap((edit) => edit.type === "rename" && edit.styleKind === "keyframes"
        ? [{ from: edit.from, to: edit.to }] : []);
      const pageRewrites = await prepareKeyframePageRewrites(store, access, current, styles, componentLibrary, keyframeRenames);
      if (pageRewrites.usages.length) return { status: "referenced", usages: pageRewrites.usages };
      const expected = componentLibrary && componentLibrary !== current.componentLibrary
        ? await validateComponentPages(store, siteId, state, current, styles, componentLibrary, pageRewrites.rewrites, keyframeRenames) : null;
      const object = await putManagedSiteStyles(store, siteId, styles, new Set(current.parts?.values() ?? []), componentLibrary);
      if (state.retained_bytes + object.bytes > MAX_RETAINED_STYLE_BYTES)
        throw new SiteStylesEditError("quota_exceeded", `共通スタイルの保存の容量が上限の ${MAX_RETAINED_STYLE_BYTES / 1024 / 1024} MiB を超えます。`);
      const expectedPages = new Map<string, [string, string, string]>();
      if (expected?.pages) for (const entry of JSON.parse(expected.pages) as [string, string, string][]) expectedPages.set(`${entry[0]}\u0000${entry[1]}`, entry);
      for (const row of pageRewrites.rows) expectedPages.set(`${row.page_id}\u0000${row.locale}`, [row.page_id, row.locale, row.current_version]);
      const expectedPagesJson = expectedPages.size ? JSON.stringify([...expectedPages.values()]) : null;
      const scope = accessSql(access, "managed_site_styles", 10);
      const statements = [store.db.prepare(`UPDATE managed_site_styles
        SET draft_version = ?1, draft_key = ?2, draft_digest = ?3, retained_bytes = retained_bytes + ?4,
            updated_at = unixepoch(), updated_by_subject = ?5
        WHERE site_id = ?6 AND draft_version = ?7 AND retained_bytes + ?4 <= ${MAX_RETAINED_STYLE_BYTES} AND ${scope.sql}
          AND (?9 IS NULL OR (SELECT version FROM managed_site_publication_state WHERE site_id = ?6) = ?9)
          AND (?8 IS NULL OR (SELECT count(*) FROM managed_pages WHERE site_id = ?6) =
            (SELECT count(*) FROM json_each(?8) AS expected JOIN managed_pages AS page ON page.site_id = ?6
              AND page.page_id = json_extract(expected.value, '$[0]') AND page.locale = json_extract(expected.value, '$[1]')
              AND page.current_version = json_extract(expected.value, '$[2]')))`)
        .bind(object.version, object.key, object.digest, object.bytes, actor.subject, siteId, input.expectedVersion, expectedPagesJson,
          expected?.publicationVersion ?? null, ...scope.values)];
      for (const rewrite of pageRewrites.rewrites) statements.push(
        store.db.prepare(`UPDATE managed_pages SET current_version = ?1, current_revision = ?2, updated_at = unixepoch()
          WHERE site_id = ?3 AND page_id = ?4 AND locale = ?5 AND current_version = ?6
            AND EXISTS (SELECT 1 FROM managed_site_styles WHERE site_id = ?3 AND draft_version = ?7)`)
          .bind(rewrite.nextVersion, rewrite.nextRevision, siteId, rewrite.page_id, rewrite.locale, rewrite.current_version, object.version),
        store.db.prepare(`INSERT INTO managed_page_versions (site_id, page_id, locale, revision, document_json, kind, created_by_subject,
            bindings_json, document_key, document_digest, link_index_json, source_revision)
          SELECT site_id, page_id, locale, ?1, '{}', 'save', ?2, ?3, ?4, ?5, ?6, ?7 FROM managed_pages
          WHERE site_id = ?8 AND page_id = ?9 AND locale = ?10 AND current_version = ?11
            AND EXISTS (SELECT 1 FROM managed_site_styles WHERE site_id = ?8 AND draft_version = ?12)`)
          .bind(rewrite.nextRevision, actor.subject, rewrite.bindings_json, rewrite.source.key, rewrite.source.digest, rewrite.source.linkIndex,
            rewrite.source_revision, siteId, rewrite.page_id, rewrite.locale, rewrite.nextVersion, object.version)
      );
      const results = await store.db.batch(statements);
      if (results.some((result) => !result.success)) throw new Error("managed site style update failed");
      if (results.some((result) => result.meta?.changes !== 1)) return { status: "conflict" };
      return { status: "saved", version: object.version, styles, ...(componentLibrary ? { componentLibrary } : {}) };
    }
  };
}
