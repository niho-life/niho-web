/**
 * CMS 項目の英語の自動翻訳（#909）。
 *
 * - 項目の公開が成功した後、英語に直すところがあれば予約（queued）する。日本語の公開は翻訳を待たない。
 * - Studio Worker の Cron（1分ごと）が予約を claim して訳し、そろったら英語も公開する。
 * - 英語の画面の「今すぐ自動で訳す」も同じ関数（translateCmsItem）で、要求の中で訳す（公開はしない）。
 *
 * 訳の上書き規則は `applyAutomaticCmsTranslationResult` のまま: AUTO は新しい訳で置き換え、MANUAL は残して翻訳案にする。
 * 状態は D1 の managed_cms_translation_jobs に項目ごとに1行で持ち、更新は source_revision を条件にする
 * （ジョブの間に日本語が再公開されたら、古いジョブは予約を消さず、結果も公開しない）。
 */
import {
  applyAutomaticCmsTranslationResult, cmsLocalizationItemKey, parseCmsLocalizationItemKey, type CmsLocalizationField, type CmsLocalizationOverlay
} from "../src/cms-v2.js";
import { cmsCollection, cmsItemKey } from "../src/cms-v2-schema.js";
import { ProtectedReferenceError } from "../src/localization.js";
import {
  blobSize, dateNow, digest, itemBlobKey, localizationBlobKey, MAX_RETAINED_BYTES, opaque, type CmsActor, type CmsCapability, type CmsScope,
  type CmsStore, type Site
} from "./managed-cms-store.js";
import { cmsLocalizationTargetLocale, type CmsLocalizationView } from "./managed-cms-localization.js";
import {
  CmsTranslationError, cmsTranslationContext, hasTranslatableText, htmlTranslationWork, longTextTranslationWork, runCmsFieldTranslations, textTranslationWork,
  type CmsFieldTranslationWork, type CmsTranslationLocale, type CmsTranslationName, type CmsTranslator
} from "./managed-cms-translator.js";
import { cmsLocalizationViewFor, cmsPublishedLocales, cmsPublishedSource, planLocalizedItemRelease } from "./managed-cms.js";
import { publishCmsRelease, type ManagedD1 } from "./managed-sites.js";
import type { LocalizationJob } from "../src/localization-workspace-model.js";

/** 失敗の再試行の間隔（秒）。3回目の失敗で failed にする。 */
const RETRY_DELAYS = [60, 300] as const;
export const CMS_TRANSLATION_MAX_ATTEMPTS = 3;
/** 実行中の期限（秒）。期限を過ぎた translating は、ほかの起動がやり直せる。 */
const LEASE_SECONDS = 10 * 60;
/** 1回の起動で処理する項目の数。 */
const JOBS_PER_RUN = 3;
export const CMS_TRANSLATION_QUEUED_MESSAGE = "英語は自動で訳して、数分後に公開します。";

export type CmsTranslationJobState = "idle" | "queued" | "translating" | "failed";
export type CmsTranslationJobRow = {
  readonly site_id: string; readonly item_key: string; readonly auto_publish: number; readonly state: CmsTranslationJobState;
  readonly source_revision: string | null; readonly project_id: string | null; readonly actor_id: string | null; readonly actor_client_id: string | null;
  readonly actor_cli: number; readonly attempts: number; readonly run_after: number | null; readonly failure_reason: string | null;
};
const COLUMNS = "site_id, item_key, auto_publish, state, source_revision, project_id, actor_id, actor_client_id, actor_cli, attempts, run_after, failure_reason";
const now = () => Math.floor(Date.now() / 1000);
const changed = (result: { readonly meta?: { readonly changes?: number } }) => result.meta?.changes === 1;

export async function readCmsTranslationJob(db: ManagedD1, siteId: string, itemKey: string): Promise<CmsTranslationJobRow | null> {
  return db.prepare(`SELECT ${COLUMNS} FROM managed_cms_translation_jobs WHERE site_id = ?1 AND item_key = ?2`)
    .bind(siteId, itemKey).first<CmsTranslationJobRow>();
}

/** 項目の「英語も自動で訳して公開する」を覚える（予約の状態は変えない）。 */
export async function saveCmsAutoTranslate(db: ManagedD1, siteId: string, itemKey: string, autoPublish: boolean): Promise<void> {
  await db.prepare(`INSERT INTO managed_cms_translation_jobs (site_id, item_key, auto_publish, updated_at) VALUES (?1, ?2, ?3, unixepoch())
    ON CONFLICT(site_id, item_key) DO UPDATE SET auto_publish = excluded.auto_publish, updated_at = excluded.updated_at`)
    .bind(siteId, itemKey, autoPublish ? 1 : 0).all();
}

/** 公開した日本語の revision を訳す予約。前の予約・失敗は置き換える。 */
export async function queueCmsTranslation(db: ManagedD1, input: {
  readonly siteId: string; readonly itemKey: string; readonly revision: string; readonly projectId: string; readonly actor: CmsActor;
}): Promise<void> {
  const { siteId, itemKey, revision, projectId, actor } = input;
  await db.prepare(`INSERT INTO managed_cms_translation_jobs (${COLUMNS}, updated_at)
    VALUES (?1, ?2, 1, 'queued', ?3, ?4, ?5, ?6, ?7, 0, ?8, NULL, ?8)
    ON CONFLICT(site_id, item_key) DO UPDATE SET auto_publish = 1, state = 'queued', source_revision = excluded.source_revision,
      project_id = excluded.project_id, actor_id = excluded.actor_id, actor_client_id = excluded.actor_client_id, actor_cli = excluded.actor_cli,
      attempts = 0, run_after = excluded.run_after, failure_reason = NULL, updated_at = excluded.updated_at`)
    .bind(siteId, itemKey, revision, projectId, actor.id, actor.clientId ?? null, actor.cli ? 1 : 0, now()).all();
}

/** 項目の予約・失敗を終わらせる（英語が公開と一緒に出た、自動で出さないことにした）。 */
export async function endCmsTranslationJob(db: ManagedD1, siteId: string, itemKey: string): Promise<void> {
  await db.prepare(`UPDATE managed_cms_translation_jobs SET state = 'idle', attempts = 0, run_after = NULL, failure_reason = NULL, updated_at = unixepoch()
    WHERE site_id = ?1 AND item_key = ?2 AND state != 'idle'`).bind(siteId, itemKey).all();
}

/** 予約・実行中・失敗の行を、`revision` のときだけ idle に戻す。 */
async function settleJob(db: ManagedD1, row: Pick<CmsTranslationJobRow, "site_id" | "item_key" | "source_revision">, from: CmsTranslationJobState) {
  await db.prepare(`UPDATE managed_cms_translation_jobs SET state = 'idle', attempts = 0, run_after = NULL, failure_reason = NULL, updated_at = unixepoch()
    WHERE site_id = ?1 AND item_key = ?2 AND state = ?3 AND source_revision IS ?4`).bind(row.site_id, row.item_key, from, row.source_revision).all();
}

/** 実行中の行を失敗にする。試行が残っていれば時間をおいて予約に戻す。 */
async function failJob(db: ManagedD1, row: CmsTranslationJobRow, attempts: number, reason: string) {
  const final = attempts >= CMS_TRANSLATION_MAX_ATTEMPTS;
  await db.prepare(`UPDATE managed_cms_translation_jobs SET state = ?5, run_after = ?6, failure_reason = ?7, updated_at = unixepoch()
    WHERE site_id = ?1 AND item_key = ?2 AND state = ?3 AND source_revision IS ?4`)
    .bind(row.site_id, row.item_key, "translating", row.source_revision, final ? "failed" : "queued",
      final ? null : now() + RETRY_DELAYS[Math.min(attempts, RETRY_DELAYS.length) - 1]!, reason.slice(0, 400)).all();
}

/** 英語の画面に出す、予約の状態。失敗は今の公開中の日本語に対するものだけ。 */
export function cmsTranslationJobView(row: CmsTranslationJobRow | null, itemKey: string, publishedRevision: string | null): LocalizationJob | null {
  if (!row) return null;
  if (row.state === "queued") return { jobId: itemKey, state: "queued", message: null };
  if (row.state === "translating") return { jobId: itemKey, state: "running", message: null };
  if (row.state === "failed" && row.source_revision !== null && row.source_revision === publishedRevision) {
    return { jobId: itemKey, state: "failed", message: row.failure_reason ?? "英語に訳せませんでした。" };
  }
  return null;
}

/* ---------- 訳の本体（定期実行と手動で共用） ---------- */

export type CmsItemTranslationOutcome =
  | { readonly status: "done"; readonly published: boolean; readonly message: string }
  | { readonly status: "failed"; readonly message: string }
  /** 訳さなくてよい（日本語が再公開・非公開・削除された、権限が無い）。 */
  | { readonly status: "skipped"; readonly reason: "removed" | "forbidden" | "stale" };

const locale = (value: string): CmsTranslationLocale => value.split("-", 1)[0]!.toLowerCase() === "ja" ? "ja" : "en";

/** 訳が要る欄（訳が無いか、今の原文の訳でない）。今の原文の翻訳案があるもの（人が直した訳）は除く。 */
export function cmsFieldsNeedingTranslation(view: CmsLocalizationView): CmsLocalizationField[] {
  const entries = new Map(view.overlay.entries.map((entry) => [entry.unitId, entry]));
  return view.collection.fields.filter((field) => {
    const entry = entries.get(field.unitId);
    if (entry?.draftValue !== undefined && entry.draftSourceFingerprint === field.sourceFingerprint) return false;
    return entry?.candidate?.sourceFingerprint !== field.sourceFingerprint;
  });
}

function fieldWork(view: CmsLocalizationView, field: CmsLocalizationField): CmsFieldTranslationWork {
  const type = cmsCollection(view.schema, view.source.collectionId).fields.find(({ fieldId }) => fieldId === field.identity.fieldId)?.type;
  const source = typeof field.sourceValue === "string" ? field.sourceValue : "";
  const sourceLocale = locale(view.collection.identity.sourceLocale);
  // アドレスと URL は訳さず、原文をそのまま訳の値にする。
  if (type === "url" || type === "slug" || typeof field.sourceValue !== "string") return { segments: [], context: "", finish: () => ({ status: "done", value: source }) };
  if (type === "richText") return htmlTranslationWork(source, sourceLocale);
  // gallery の単位は画像の説明で、複数行の欄。
  if (type === "longText" || type === "gallery") return longTextTranslationWork(source, sourceLocale, field.maxLength);
  return textTranslationWork(source, sourceLocale, field.maxLength);
}

type FieldValue = { readonly field: CmsLocalizationField; readonly value: string };

const resultValue = ({ field, value }: FieldValue) =>
  ({ fieldId: field.identity.fieldId, captionKey: field.captionKey, sourceFingerprint: field.sourceFingerprint, value });

/** 数の一覧は、長くなりすぎないように3件まで。 */
function quoted(numbers: readonly string[]) {
  const unique = [...new Set(numbers)];
  return `${unique.slice(0, 3).map((number) => `「${number}」`).join("")}${unique.length > 3 ? "ほか" : ""}`;
}

/** 合わなかった数・番号を、画面の理由にする。URL・メールアドレスの食い違いは値を出さない。 */
function referenceProblem({ addedNumbers: added, missingNumbers: missing }: ProtectedReferenceError): string {
  return added.length && missing.length ? `訳の${quoted(added)}が原文になく、原文の${quoted(missing)}が訳にありません`
    : added.length ? `訳の${quoted(added)}が原文にありません`
    : missing.length ? `原文の${quoted(missing)}が訳にありません` : "URL・メールアドレスが原文と合いません";
}

/** 1つの欄の訳を、今の訳の上に入れてみる。入れられなければ理由。 */
function checkValue(view: CmsLocalizationView, entry: FieldValue): string | null {
  try {
    applyAutomaticCmsTranslationResult(view.overlay, view.collection, { schemaVersion: 1, resultId: "check", identity: view.collection.identity,
      baseVersion: view.overlay.version, values: [resultValue(entry)] });
    return null;
  } catch (error) {
    if (error instanceof ProtectedReferenceError) return referenceProblem(error);
    return /field limit/u.test(error instanceof Error ? error.message : "") ? "訳が文字数の上限を超えました" : "訳を入れられませんでした";
  }
}

/** 名前の表記の材料（names）に添える、当たった項目のほかの欄の文字数の上限。 */
const MAX_NAME_TEXTS = 6_000;

/**
 * 訳す項目に出てくる名前の、サイトで公開中の英語。両方の言語で公開中の、ほかの項目の1行の欄（名前・主催者名など）から取る。
 * 記事に名字しか出ない主催者や、紹介文の中だけに出る代表者もいるので、当たった項目のほかの欄（1行・複数行）も添える。
 * 複数行の欄の無いコレクション（タグなどの分類）は、「文化」のような普通の言葉なので使わない。
 */
export async function cmsKnownNames(store: CmsStore, site: Site, view: CmsLocalizationView, context: string): Promise<CmsTranslationName[]> {
  const { source, target } = await cmsPublishedLocales(store, site), sourceLocale = locale(view.collection.identity.sourceLocale);
  if (!source || !target) return [];
  const targets = new Map(target.items.map((item) => [cmsItemKey(item), item]));
  const names = new Map<string, string>(), texts: CmsTranslationName[] = [];
  let size = 0;
  for (const item of source.items) {
    const translated = targets.get(cmsItemKey(item)), { fields } = cmsCollection(source.schema, item.collectionId);
    if (translated?.sourceRevision !== item.revision || cmsItemKey(item) === cmsItemKey(view.source) || !fields.some(({ type }) => type === "longText")) continue;
    const pairs = (type: "text" | "longText") => fields.flatMap((field): CmsTranslationName[] => {
      const from = item.values[field.fieldId], to = translated.values[field.fieldId];
      return field.type === type && typeof from === "string" && typeof to === "string" && to.trim() && from !== to && hasTranslatableText(from, sourceLocale)
        ? [{ source: from.trim(), target: to.trim() }] : [];
    });
    const lines = pairs("text"), found = lines.filter(({ source: name }) => name.length > 1 && context.includes(name));
    if (!found.length) continue;
    for (const { source: name, target: written } of found) if (!names.has(name)) names.set(name, written);
    for (const text of [...lines.filter((line) => !found.includes(line)), ...pairs("longText")]) {
      const length = text.source.length + text.target.length;
      if (size + length <= MAX_NAME_TEXTS) { texts.push(text); size += length; }
    }
  }
  return [...[...names].map(([name, written]) => ({ source: name, target: written })), ...texts];
}

/** 欄を訳す。数字などが原文と合わない訳は入れない（訳し直しは翻訳器の側で、合わない区切りだけを行う）。 */
async function translateFields(store: CmsStore, site: Site, view: CmsLocalizationView, fields: readonly CmsLocalizationField[], translator: CmsTranslator) {
  // 訳す欄が一部でも（題名は済んでいる、本文だけ訳し直すなど）、誰の・何の話かが分かるように、項目の全部の欄の原文を添える。
  const context = cmsTranslationContext(view.collection.fields.map((field) => fieldWork(view, field)));
  const steps = await runCmsFieldTranslations(fields.map((field) => fieldWork(view, field)), translator, { sourceLocale: locale(view.collection.identity.sourceLocale),
    targetLocale: locale(view.collection.identity.targetLocale), context, names: await cmsKnownNames(store, site, view, context) });
  const values: FieldValue[] = [], failures: { field: CmsLocalizationField; reason: string }[] = [];
  steps.forEach((step, index) => {
    const field = fields[index]!;
    if (step.status !== "done") { failures.push({ field, reason: step.status === "failed" ? step.reason : "訳を組み立てられませんでした" }); return; }
    const reason = checkValue(view, { field, value: step.value });
    if (reason === null) values.push({ field, value: step.value });
    else failures.push({ field, reason });
  });
  return { values, failures };
}

/** 画面と `cms.localization.jobs.read` の message は400字まで。 */
function failureMessage(failures: readonly { field: CmsLocalizationField; reason: string }[]) {
  return `英語に訳せない欄がありました。${failures.slice(0, 5).map(({ field, reason }) => `「${field.label}」: ${reason}`).join("、")}。`.slice(0, 400);
}

/** 訳を最新の訳（overlay）に入れて保存する。競合は読み直して入れ直す。 */
async function saveTranslations(store: CmsStore, scope: CmsScope, capability: CmsCapability, first: { site: Site; view: CmsLocalizationView },
  values: readonly FieldValue[], expectedRevision: string | undefined): Promise<"saved" | CmsItemTranslationOutcome> {
  let { site, view } = first;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) {
      const latest = await store.site(scope, capability);
      if (!latest) return { status: "skipped", reason: "forbidden" };
      const next = await cmsLocalizationViewFor(store, latest, view.source.collectionId, view.source.itemId);
      if (!next) return { status: "skipped", reason: "removed" };
      site = latest;
      view = next;
    }
    if (expectedRevision !== undefined && view.source.revision !== expectedRevision) return { status: "skipped", reason: "stale" };
    // 訳した後に原文が変わった欄は入れない（次の公開でまた訳す）。
    const fingerprints = new Map(view.collection.fields.map((field) => [field.unitId, field.sourceFingerprint]));
    const current = values.filter(({ field }) => fingerprints.get(field.unitId) === field.sourceFingerprint);
    if (!current.length) return "saved";
    const overlay: CmsLocalizationOverlay = applyAutomaticCmsTranslationResult(view.overlay, view.collection, { schemaVersion: 1, resultId: opaque("auto"),
      identity: view.collection.identity, baseVersion: view.overlay.version,
      values: current.map(resultValue) });
    const itemKey = cmsLocalizationItemKey(view.source.collectionId, view.source.itemId), revision = opaque("loc");
    const retainedBytes = site.state.retainedBytes + blobSize(overlay);
    if (retainedBytes > MAX_RETAINED_BYTES) return { status: "failed", message: "保存できる量の上限に達したため、英語の訳を保存できませんでした。" };
    await store.put(localizationBlobKey(site.siteId, view.collection.identity.targetLocale, itemKey, revision), overlay);
    const localizations = { ...(site.state.localizations ?? {}), [itemKey]: { revision, version: overlay.version } };
    const committed = await store.commit(site, capability, { operation: "cms.localization.items.translate", operationId: opaque("op"),
      inputDigest: await digest({ itemKey, revision }), result: { status: "translated" }, state: { ...site.state, localizations, retainedBytes } });
    if (committed) return "saved";
  }
  return { status: "failed", message: "ほかの編集と重なったため、英語の訳を保存できませんでした。" };
}

/** 公開中の日本語に対する英語を公開する。そろわなければ公開しない（失敗ではない）。 */
async function publishTranslation(store: CmsStore, scope: CmsScope, collectionId: string, itemId: string, expectedRevision: string | undefined)
  : Promise<{ readonly published: boolean; readonly message: string | null } | CmsItemTranslationOutcome> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const site = await store.site(scope, "cms.publish");
    if (!site) return { status: "skipped", reason: "forbidden" };
    const published = await cmsPublishedSource(store, site, collectionId, itemId);
    if (!published) return expectedRevision === undefined ? { published: false, message: null } : { status: "skipped", reason: "stale" };
    if (expectedRevision !== undefined && published.source.revision !== expectedRevision) return { status: "skipped", reason: "stale" };
    const targetLocale = cmsLocalizationTargetLocale(site.state.locale);
    const localized = await planLocalizedItemRelease(store, site, published.source, targetLocale);
    if (localized.status === "skipped") return { published: false, message: localized.warning.code === "translation-unavailable" ? localized.warning.message : null };
    await Promise.all(localized.revisions.map((entry) => store.put(itemBlobKey(site.siteId, entry.locale, entry), entry)));
    let result;
    try {
      result = await publishCmsRelease(store, site, [localized.snapshot], { operation: "cms.localization.auto-publish", at: dateNow(),
        storedBytes: localized.revisions.reduce((sum, item) => sum + blobSize(item), 0), revisions: localized.revisions },
      { expectedEdition: published.edition.version, edition: published.edition });
    } catch (cause) {
      console.error("NIHO Studio CMS translation publication failed", cause instanceof Error ? cause.name : "UnknownError");
      return { status: "failed", message: "英語を公開できませんでした。時間をおいて、もう一度試してください。" };
    }
    if (result.status === "published") return { published: true, message: null };
    if (result.status === "invalid") return { status: "failed", message: `英語を公開できませんでした。${result.problem.message}` };
    if (result.status === "quota_exceeded") return { status: "failed", message: "保存できる量の上限に達したため、英語を公開できませんでした。" };
  }
  return { status: "failed", message: "ほかの公開と重なったため、英語を公開できませんでした。" };
}

/**
 * 1つの項目を英語に訳す。原文は英語の画面と同じ（公開中の日本語があればそれ、無ければ下書き）。
 * `expectedRevision` は予約した日本語の revision（定期実行）。公開中の revision が違えば何もしない。
 * `publish` なら、訳がそろったときに公開中の日本語に対する英語を公開する。
 */
export async function translateCmsItem(store: CmsStore, scope: CmsScope, input: {
  readonly itemKey: string; readonly translator: CmsTranslator; readonly capability: CmsCapability; readonly publish: boolean; readonly expectedRevision?: string;
}): Promise<CmsItemTranslationOutcome> {
  const { collectionId, itemId } = parseCmsLocalizationItemKey(input.itemKey);
  const site = await store.site(scope, input.capability);
  if (!site) return { status: "skipped", reason: "forbidden" };
  if (input.expectedRevision !== undefined) {
    const published = await cmsPublishedSource(store, site, collectionId, itemId);
    if (published?.source.revision !== input.expectedRevision) return { status: "skipped", reason: "stale" };
  }
  const view = await cmsLocalizationViewFor(store, site, collectionId, itemId);
  if (!view) return { status: "skipped", reason: "removed" };
  if (input.expectedRevision !== undefined && view.source.revision !== input.expectedRevision) return { status: "skipped", reason: "stale" };
  const fields = cmsFieldsNeedingTranslation(view);
  let failures: { field: CmsLocalizationField; reason: string }[] = [];
  if (fields.length) {
    let translated: Awaited<ReturnType<typeof translateFields>>;
    try { translated = await translateFields(store, site, view, fields, input.translator); }
    catch (cause) {
      const known = cause instanceof CmsTranslationError ? cause : null;
      console.error("NIHO Studio CMS translation failed", known?.message ?? (cause instanceof Error ? cause.name : "UnknownError"));
      return { status: "failed", message: known?.reason ?? "翻訳サービスで英語に訳せませんでした。時間をおいて、もう一度試してください。" };
    }
    failures = translated.failures;
    if (translated.values.length) {
      const saved = await saveTranslations(store, scope, input.capability, { site, view }, translated.values, input.expectedRevision);
      if (saved !== "saved") return saved;
    }
  }
  if (failures.length) return { status: "failed", message: failureMessage(failures) };
  if (!input.publish) return { status: "done", published: false, message: "英語の訳を入れました。" };
  const published = await publishTranslation(store, scope, collectionId, itemId, input.expectedRevision);
  if ("status" in published) return published;
  return { status: "done", published: published.published,
    message: published.published ? "英語に訳して公開しました。" : published.message ?? "英語の訳を入れました。" };
}

/** 予約から実行の範囲（依頼した actor）を作る。 */
function jobScope(row: CmsTranslationJobRow): CmsScope | null {
  if (!row.project_id || !row.actor_id) return null;
  return { projectId: row.project_id, siteId: row.site_id,
    actor: { id: row.actor_id, cli: row.actor_cli === 1, ...(row.actor_client_id ? { clientId: row.actor_client_id } : {}) } };
}

/**
 * 定期実行（Cron）。予約（queued）と期限切れの実行中（translating）を claim して、順に訳す。claim は UPDATE の条件で二重実行を防ぐ。
 * 成功・不要は idle、失敗は 60 秒→300 秒で再試行し、3回で failed。
 */
export async function runCmsTranslationJobs(input: { readonly db: ManagedD1; readonly translator: CmsTranslator; readonly store: () => CmsStore; readonly limit?: number }) {
  const { db } = input, at = now();
  const due = await db.prepare(`SELECT ${COLUMNS} FROM managed_cms_translation_jobs
    WHERE state IN ('queued', 'translating') AND run_after <= ?1 ORDER BY run_after LIMIT ?2`).bind(at, input.limit ?? JOBS_PER_RUN).all<CmsTranslationJobRow>();
  if (!due.success) throw new Error("CMS translation job lookup failed");
  for (const row of due.results ?? []) {
    // 期限の切れた実行中で、試行が残っていなければ失敗にする。
    if (row.state === "translating" && row.attempts >= CMS_TRANSLATION_MAX_ATTEMPTS) {
      await failJob(db, row, row.attempts, "英語に訳す処理が時間内に終わりませんでした。もう一度試してください。");
      continue;
    }
    // 前の項目に時間がかかっても、期限は claim した時から数える。
    const claimedAt = now();
    const claim = await db.prepare(`UPDATE managed_cms_translation_jobs SET state = 'translating', attempts = attempts + 1, run_after = ?6, updated_at = ?7
      WHERE site_id = ?1 AND item_key = ?2 AND state = ?3 AND run_after IS ?4 AND source_revision IS ?5 AND attempts = ?8`)
      .bind(row.site_id, row.item_key, row.state, row.run_after, row.source_revision, claimedAt + LEASE_SECONDS, claimedAt, row.attempts).all();
    if (!changed(claim)) continue;
    const claimed = { ...row, state: "translating" as const }, attempts = row.attempts + 1, scope = jobScope(row);
    let outcome: CmsItemTranslationOutcome;
    try {
      outcome = scope && row.source_revision ? await translateCmsItem(input.store(), scope, { itemKey: row.item_key, translator: input.translator,
        capability: "cms.publish", publish: true, expectedRevision: row.source_revision }) : { status: "skipped", reason: "forbidden" };
    } catch (cause) {
      console.error("NIHO Studio CMS translation job failed", cause instanceof Error ? cause.name : "UnknownError");
      outcome = { status: "failed", message: "英語に訳せませんでした。時間をおいて、もう一度試してください。" };
    }
    if (outcome.status === "failed") await failJob(db, claimed, attempts, outcome.message);
    else await settleJob(db, claimed, "translating");
  }
}

/**
 * 英語の画面の「今すぐ自動で訳す」（`cms.localization.items.translate`）。要求の中で訳し、公開はしない。
 * ただし、その項目の公開後の翻訳が（今の公開中の日本語に対して）失敗していれば、再試行とみなして訳して公開する。
 */
export async function translateCmsItemNow(store: CmsStore, site: Site, itemKey: string, translator: CmsTranslator): Promise<LocalizationJob | "not_found" | "forbidden"> {
  const { collectionId, itemId } = parseCmsLocalizationItemKey(itemKey);
  const [row, published] = await Promise.all([readCmsTranslationJob(store.db, site.siteId, itemKey), cmsPublishedSource(store, site, collectionId, itemId)]);
  const retry = row?.state === "failed" && published !== null && row.source_revision === published.source.revision
    && await store.site(site, "cms.publish") !== null;
  const scope: CmsScope = { projectId: site.projectId, siteId: site.siteId, actor: site.actor };
  const outcome = await translateCmsItem(store, scope, { itemKey, translator, capability: "cms.edit", publish: retry });
  if (outcome.status === "skipped") return outcome.reason === "forbidden" ? "forbidden" : "not_found";
  // 訳せたら失敗の印を消す（人が直した訳の確認が要って公開しないのは、失敗ではない）。非公開の項目は下書きの訳ができれば足りる。
  if (row?.state === "failed" && outcome.status === "done" && (retry || published === null)) await settleJob(store.db, row, "failed");
  else if (retry && row && outcome.status === "failed") {
    await store.db.prepare(`UPDATE managed_cms_translation_jobs SET failure_reason = ?4, updated_at = unixepoch()
      WHERE site_id = ?1 AND item_key = ?2 AND state = 'failed' AND source_revision IS ?3`)
      .bind(row.site_id, row.item_key, row.source_revision, outcome.message.slice(0, 400)).all();
  }
  return { jobId: itemKey, state: outcome.status === "done" ? "done" : "failed", message: outcome.message };
}
