import {
  cmsLocalizationItemKey, cmsLocalizationStatus, type CmsLocalizationCollection, type CmsLocalizationField,
  type CmsLocalizationOverlay, type CmsItemRevision, type CmsSchema
} from "../src/cms-v2.js";
import { cmsCollection } from "../src/cms-v2-schema.js";
import { collectionPublicPath } from "../src/collection-model.js";
import { richMarks, type LocalizationItem, type LocalizationItemSummary, type LocalizationOverview, type LocalizationWorkspaceUnit } from "../src/localization-workspace-model.js";

export type CmsLocalizationView = {
  readonly schema: CmsSchema;
  readonly source: CmsItemRevision;
  /** The current source-locale draft differs from the published source revision. */
  readonly sourceDraftPending: boolean;
  readonly collection: CmsLocalizationCollection;
  readonly overlay: CmsLocalizationOverlay;
  /** Published target version and the published source revision it was based on. */
  readonly targetPublished: boolean;
  readonly targetSourceRevision: string | null;
  readonly updatedAt?: string | null;
};

export function cmsLocalizedSchema(schema: CmsSchema, targetLocale: string): CmsSchema {
  const root = `/${targetLocale}/cms`;
  return { ...schema, collections: schema.collections.map((collection) => {
    if (collection.pathPrefix === null) return collection;
    let relative = collection.pathPrefix.replace(/^\/cms(?=\/)/u, "");
    if (relative === "/") relative = `/${collection.id.toLowerCase()}/`;
    if (!relative.startsWith("/")) relative = `/${relative}`;
    return { ...collection, pathPrefix: `${root}${relative}` };
  }) };
}

export function cmsLocalizationTargetLocale(sourceLocale: string): "ja" | "en" {
  const family = sourceLocale.split("-", 1)[0]!.toLowerCase();
  if (family === "ja") return "en";
  if (family === "en") return "ja";
  throw new Error("Studio CMS localization currently supports ja and en locales.");
}

function title(view: CmsLocalizationView): string {
  const collection = cmsCollection(view.schema, view.source.collectionId);
  const value = collection.titleField === null ? view.source.itemId : view.source.values[collection.titleField];
  return typeof value === "string" && value ? value.slice(0, 1000) : view.source.itemId;
}

type CmsLocalizationProgress = ReturnType<typeof cmsLocalizationStatus>;

/**
 * Studio の CMS には訳を「確認する」操作が無い（#678）。人が今の原文に対して入れた訳（draft）はそのまま公開でき、
 * 公開できないのは、訳の無い欄・原文が変わった後の訳（review-needed）・訳せない欄がある項目だけ。
 */
export function cmsLocalizationReady(status: CmsLocalizationProgress): boolean {
  return status.units > 0 && status.missing === 0 && status.reviewNeeded === 0 && status.issues === 0;
}

/** 公開を止めている欄（訳が無い・原文が変わった後の訳）。 */
export function cmsLocalizationBlockingFieldIds(status: CmsLocalizationProgress, collection: CmsLocalizationCollection): string[] {
  const stateByUnit = new Map(status.details.map(({ unitId, state }) => [unitId, state]));
  return [...new Set([
    ...collection.fields.filter(({ unitId }) => { const state = stateByUnit.get(unitId); return state === "missing" || state === "review-needed"; })
      .map(({ identity }) => identity.fieldId),
    ...collection.issues.map(({ fieldId }) => fieldId)
  ])];
}

export function cmsLocalizationSummary(view: CmsLocalizationView): LocalizationItemSummary {
  const status = cmsLocalizationStatus(view.overlay, view.collection);
  const definition = cmsCollection(view.schema, view.source.collectionId);
  const translated = status.units - status.missing;
  const state = view.collection.issues.length > 0 ? "excluded" : view.targetPublished
    ? view.targetSourceRevision === view.source.revision ? "reviewed" : "source-changed"
    : cmsLocalizationReady(status) ? "reviewed" : status.reviewNeeded > 0 ? "source-changed" : translated > 0 ? "draft" : "untranslated";
  return {
    key: cmsLocalizationItemKey(view.source.collectionId, view.source.itemId), groupId: view.source.collectionId, title: title(view),
    path: collectionPublicPath(definition, view.source.values),
    state, excludedReason: view.collection.issues.length ? "リッチテキストの安全な翻訳adapterが未接続です。" : null,
    totalUnits: status.units, reviewedUnits: translated, imagesUnreviewed: 0,
    sourceDraftPending: view.sourceDraftPending, updatedAt: view.updatedAt ?? null, updatedBy: null
  };
}

export function cmsLocalizationStatusLabel(view: CmsLocalizationView): ReturnType<typeof cmsLocalizationStatus> {
  return cmsLocalizationStatus(view.overlay, view.collection);
}

function workspaceUnit(field: CmsLocalizationField, view: CmsLocalizationView): LocalizationWorkspaceUnit {
  const entry = view.overlay.entries.find(({ unitId }) => unitId === field.unitId);
  const detail = cmsLocalizationStatus(view.overlay, view.collection).details.find(({ unitId }) => unitId === field.unitId);
  const state = detail?.state ?? "missing";
  const candidateValue = entry?.candidate?.value;
  const candidate = entry?.candidate && (field.kind === "text" ? typeof candidateValue === "string"
    : typeof candidateValue === "object" && candidateValue !== null && "kind" in candidateValue && candidateValue.kind === "rich-text")
    ? { candidateId: `cms_candidate_${entry.candidate.version}`, value: candidateValue as string | Extract<typeof field.sourceValue, { kind: "rich-text" }> }
    : null;
  // CMS の項目は欄が少ないので、欄の名前とは別の見出し（section）を付けない（同じ名前が二重に出ないように。#678）
  const base = { unitId: field.unitId, label: field.label, section: null, required: true,
    // 版は欄ごと（その欄を最後に書いた overlay の版。まだ無ければ 0）。項目全体の版で比べると、続けて別の欄を訳したときに
    // 「ほかの人が先に直した」と誤って競合になる（#678）。
    version: String(entry?.version ?? 0), sourceVersion: view.source.revision, state,
    updatedAt: null, updatedBy: null, editOrigin: entry?.editOrigin ?? null };
  if (field.kind === "rich-text") {
    const source = field.sourceValue as Extract<typeof field.sourceValue, { kind: "rich-text" }>;
    const value = entry?.draftValue && typeof entry.draftValue === "object" && entry.draftValue.kind === "rich-text"
      ? entry.draftValue : null;
    const richCandidate = candidate && typeof candidate.value !== "string" ? candidate as { candidateId: string; value: typeof source } : null;
    return { ...base, kind: "rich-text", source, value, previousSource: null, candidate: richCandidate };
  }
  const source = field.sourceValue as string;
  const value = typeof entry?.draftValue === "string" ? entry.draftValue : null;
  const textCandidate = candidate && typeof candidate.value === "string" ? candidate as { candidateId: string; value: string } : null;
  const definition = cmsCollection(view.schema, view.source.collectionId).fields.find(({ fieldId }) => fieldId === field.identity.fieldId)!;
  // 本文（リッチテキスト）は HTML の文字列のまま訳す単位にしている（html-source）。画面がリッチテキストの欄で直せるように印を付ける（#708）。
  return { ...base, kind: "text", source, value, previousSource: null, candidate: textCandidate,
    marks: [], maxLength: field.maxLength ?? null, singleLine: definition.type === "text" || definition.type === "slug" || definition.type === "url",
    ...(definition.type === "richText" ? { format: "html" as const } : {}) };
}

export function cmsLocalizationItem(view: CmsLocalizationView): LocalizationItem {
  const summary = cmsLocalizationSummary(view);
  const units = view.collection.fields.map((field) => {
    const unit = workspaceUnit(field, view);
    return unit.kind === "rich-text" ? { ...unit, marks: richMarks(unit.source) } : unit;
  });
  return { ...summary, units, previews: [], job: null };
}

export function cmsLocalizationOverview(input: {
  readonly schema: CmsSchema;
  readonly sourceLocale: string;
  readonly views: readonly CmsLocalizationView[];
  readonly canEdit: boolean;
  /** 自動翻訳（#909）の翻訳器があるか。編集できる人にだけ「今すぐ自動で訳す」を出す。 */
  readonly translator?: boolean;
}): LocalizationOverview {
  const sourceLocale = input.sourceLocale.split("-", 1)[0] as "ja" | "en", targetLocale = cmsLocalizationTargetLocale(input.sourceLocale);
  const summaries = input.views.map(cmsLocalizationSummary);
  return {
    version: input.schema.schemaRevision, sourceLocale, targetLocale,
    languages: sourceLocale === "ja" ? { source: "日本語", target: "英語" } : { source: "英語", target: "日本語" },
    permissions: input.canEdit ? ["edit", "review", ...(input.translator ? ["translate" as const] : [])] : [],
    groups: input.schema.collections.map((collection) => {
      const rows = summaries.filter((summary) => summary.groupId === collection.id);
      return { id: collection.id, label: collection.label, items: rows.length,
        needsWork: rows.filter((summary) => summary.state !== "reviewed").length,
        reviewed: rows.filter((summary) => summary.state === "reviewed").length,
        excluded: rows.filter((summary) => summary.excludedReason !== null).length };
    }),
    release: { current: null, pending: null }, blockers: [], catalog: { state: "current" }, preview: null,
    settings: { version: input.schema.schemaRevision, autoDraft: false, translator: { connected: input.canEdit && input.translator === true }, queue: { waiting: 0, failed: 0, nextRetryAt: null } }
  };
}
