import type { CmsRedirect, CmsSchema } from "../src/cms-v2.js";
import { collectionPublicValue, type CollectionValues } from "../src/collection-model.js";

export const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/gu, (character) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);

export function starterCollection(id = "posts", label = "お知らせ", path = "/cms/posts/"): CmsSchema["collections"][number] {
  return {
    id, label, addLabel: "項目を追加", ordering: "publishedAt", pathPrefix: path,
    titleField: "title", slugField: "slug", imageField: null, subtitleField: null,
    capabilities: { create: true, duplicate: false, remove: true, unpublish: true, schedule: true, redirects: true },
    fields: [
      { fieldId: "title", key: "title", label: "タイトル", type: "text", placement: "main", required: true, maxLength: 120 },
      { fieldId: "slug", key: "slug", label: "スラッグ", type: "slug", placement: "side", required: true },
      { fieldId: "body", key: "body", label: "本文", type: "longText", rows: 8, placement: "main" }
    ]
  };
}

/** Preserve historical CMS redirects when an item's public path changes or is withdrawn. */
export function redirectsForCmsRelease(redirects: readonly CmsRedirect[], oldPath: string | null | undefined, newPath: string | null, withdraw: boolean): CmsRedirect[] {
  const moved = !withdraw && oldPath != null && newPath !== null && oldPath !== newPath;
  return redirects.flatMap((redirect) => {
    if (withdraw && oldPath != null && redirect.to === oldPath) return [];
    if (moved && redirect.from === newPath) return [];
    return [{ ...redirect, ...(moved && redirect.to === oldPath ? { to: newPath! } : {}) }];
  });
}

function cmsJsonValuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((value, index) => cmsJsonValuesEqual(value, right[index]));
  }
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  const leftKeys = Object.keys(left), rightKeys = Object.keys(right);
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key) => Object.hasOwn(right, key) && cmsJsonValuesEqual(
      (left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]
    ));
}

/** Compare an editable revision with its published snapshot representation. */
const canonicalJson = (value: unknown) => JSON.stringify(value, (_key, entry: unknown) => entry && typeof entry === "object" && !Array.isArray(entry)
  ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : entry);

/**
 * 公開中の版の定義と今の定義で、そのコレクションの公開の形が同じか。
 * 欄の名前・補足・置き場所（「項目の画面に出さない」を含む）・key・並びは公開に関わらないので、
 * それだけの変更なら公開中の値と下書きの値をそのまま比べられる（定義を直しただけで全項目を「変更あり」にしない。#910）。
 * 一覧の URL・アドレスの欄など、コレクションのほかの設定は全部そろっているときだけ比べる。
 */
export function cmsSameValueShape(published: CmsSchema, current: CmsSchema, collectionId: string): boolean {
  if (published.schemaRevision === current.schemaRevision) return true;
  const shape = (schema: CmsSchema) => {
    const collection = schema.collections.find(({ id }) => id === collectionId);
    return collection ? canonicalJson({ ...collection, fields: collection.fields
      .map(({ key: _key, label: _label, hint: _hint, placement: _placement, ...field }) => field)
      .sort((left, right) => left.fieldId < right.fieldId ? -1 : left.fieldId > right.fieldId ? 1 : 0) }) : null;
  };
  const before = shape(published);
  return before !== null && before === shape(current);
}

export function cmsDraftMatchesPublishedValues(schema: CmsSchema, collectionId: string,
  draftValues: CollectionValues, publishedValues: CollectionValues): boolean {
  const collection = schema.collections.find(({ id }) => id === collectionId);
  if (!collection) return false;

  const comparable: Record<string, unknown> = { ...draftValues };
  for (const field of collection.fields) {
    // 公開版は位置を丸めて持つので、下書きも同じ形にして比べる。
    if (field.type === "location" && draftValues[field.fieldId] !== undefined) {
      comparable[field.fieldId] = collectionPublicValue(field, draftValues[field.fieldId]!);
      continue;
    }
    if (field.type !== "richText") continue;
    const value = comparable[field.fieldId];
    if (typeof value === "string" && value !== "") comparable[field.fieldId] = escapeHtml(value);
  }
  return cmsJsonValuesEqual(comparable, publishedValues);
}
