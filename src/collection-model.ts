import { DocumentValidationError, fail, keys, parseAssetReference, record, string } from "./validation-utils.js";
import { parseEnglishPublication, type EnglishPublication } from "./english-publication.js";
import { validCmsItemPath } from "./cms-v2-routes.js";
import type { AssetReference } from "./types.js";

/* ---------- 型（React 不要） ---------- */

export type CollectionIcon = "document" | "people" | "person" | "tag";
export type CollectionOrdering = "publishedAt" | "manual";
/**
 * 任意の操作の可否。create〜schedule の 5 つは必須。redirects・reorder・bulk・retrySchedule は後から足した任意の key で、
 * ホストが返さなければ parser が false にする（古いホストもそのまま開ける）。
 */
export type CollectionCapabilities = {
  readonly create: boolean;
  readonly duplicate: boolean;
  readonly remove: boolean;
  readonly unpublish: boolean;
  readonly schedule: boolean;
  /** 公開・予約のときの前のアドレスからの転送（redirect）と、削除の移動先（redirectTo）を選べる。 */
  readonly redirects?: boolean;
  /** 手で並べるコレクション（ordering: "manual"）の並べ替え。 */
  readonly reorder?: boolean;
  /** まとめての公開・下書きに戻す・削除。 */
  readonly bulk?: boolean;
  /** 失敗した公開予約のやり直し。 */
  readonly retrySchedule?: boolean;
};
/** hidden = 項目の画面に出さない（移行用の欄など）。値はそのまま保ち、必須にはできない。 */
export type CollectionFieldPlacement = "main" | "side" | "hidden";
type FieldBase = {
  readonly key: string;
  readonly label: string;
  readonly hint?: string;
  readonly required?: boolean;
  readonly placement: CollectionFieldPlacement;
};
export type CollectionOption = { readonly id: string; readonly label: string };
export type CollectionTextField = FieldBase & { readonly type: "text"; readonly maxLength?: number; readonly placeholder?: string };
export type CollectionLongTextField = FieldBase & { readonly type: "longText"; readonly rows: number; readonly maxLength?: number };
export type CollectionRichTextField = FieldBase & { readonly type: "richText" };
export type CollectionUrlField = FieldBase & { readonly type: "url"; readonly placeholder?: string };
export type CollectionImageField = FieldBase & { readonly type: "image"; readonly shape?: "rect" | "round" };
export type CollectionSelectField = FieldBase & { readonly type: "select"; readonly multiple: boolean; readonly options: readonly CollectionOption[] };
/** 候補は listItems(collectionId) の題名。 */
export type CollectionReferenceField = FieldBase & { readonly type: "reference"; readonly multiple: boolean; readonly collectionId: string };
export type CollectionTagsField = FieldBase & { readonly type: "tags" };
export type CollectionDatetimeField = FieldBase & { readonly type: "datetime" };
export type CollectionSlugField = FieldBase & { readonly type: "slug" };
/** 画像と説明の並び（作品・活動など）。値は CollectionGalleryEntry[]。 */
export type CollectionGalleryField = FieldBase & { readonly type: "gallery"; readonly captionLabel: string; readonly maxItems?: number; readonly captionMaxLength?: number };
/** 数値。unit はページに出すときに後ろへ付け、decimals は小数の桁数の上限。grouping が false なら3桁ごとに区切らない（年など）。 */
export type CollectionNumberField = FieldBase & { readonly type: "number"; readonly unit?: string; readonly decimals?: number; readonly min?: number; readonly max?: number; readonly grouping?: false };
/** はい/いいえ。値の無い項目は「いいえ」。 */
export type CollectionBooleanField = FieldBase & { readonly type: "boolean" };
/** 公開する位置の細かさ。approximate は公開物を作るときに緯度・経度を丸め、hidden は位置の値（住所を含む）を公開物に出さない。 */
export type CollectionLocationPrecision = "exact" | "approximate" | "hidden";
export type CollectionLocationField = FieldBase & { readonly type: "location"; readonly precision: CollectionLocationPrecision };
/** 緯度・経度と表示用の住所。緯度と経度は両方あるか両方無い。住所だけの値は、地図に並ばない。 */
export type CollectionLocation = { readonly lat: number; readonly lng: number; readonly address?: string } | { readonly address: string };
export type CollectionField =
  | CollectionTextField | CollectionLongTextField | CollectionRichTextField | CollectionUrlField | CollectionImageField
  | CollectionSelectField | CollectionReferenceField | CollectionTagsField | CollectionDatetimeField | CollectionSlugField | CollectionGalleryField
  | CollectionNumberField | CollectionBooleanField | CollectionLocationField;
export type CollectionFieldType = CollectionField["type"];
/** CMS 項目画像の正本。既存ホストの移行期間中は URL も読み取れる。 */
export type CollectionImageValue = string | AssetReference;

export type CollectionDefinition = {
  readonly id: string;
  readonly label: string;
  readonly addLabel: string;
  readonly icon?: CollectionIcon;
  readonly ordering: CollectionOrdering;
  /** 公開時のアドレスの前（例 "/posts/"）。アドレス欄の表示に使う。 */
  readonly pathPrefix: string | null;
  /** 指定時はこのテキストフィールドの値を項目の公開パスとして使う。 */
  readonly pathField?: string | null;
  readonly titleField: string;
  readonly slugField: string | null;
  readonly imageField: string | null;
  readonly subtitleField: string | null;
  readonly capabilities: CollectionCapabilities;
  /** 並び順どおりに出す。 */
  readonly fields: readonly CollectionField[];
};

/** changed = 公開中で、まだ出していない変更がある。publishing = サイトの作り直し待ち（反映中）。 */
export type CollectionItemStatus = "draft" | "published" | "changed" | "publishing" | "scheduled";
export type CollectionItemSummary = {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly imageUrl: string | null;
  /** 公開中（または公開する予定）のサイト内のパス。一覧の題名の下に出す。 */
  readonly path: string | null;
  readonly status: CollectionItemStatus;
  readonly publishedAt: string | null;
  readonly updatedAt: string | null;
  readonly updatedBy: string | null;
  readonly scheduledAt: string | null;
  readonly publishFailed: boolean;
  readonly order: number | null;
};
/** gallery の 1 行。id は既存の行の id（新しく足した行は ""）。image は安定素材参照または移行前 URL。 */
export type CollectionGalleryEntry = { readonly id: string; readonly image: CollectionImageValue | null; readonly caption: string };
/** text・longText・url・slug・richText は string、image は安定素材参照/移行前 URL/null、datetime は string|null、gallery は CollectionGalleryEntry[]、number は number|null、boolean は boolean、location は CollectionLocation|null。 */
export type CollectionValue = string | number | boolean | null | AssetReference | CollectionLocation | readonly string[] | readonly CollectionGalleryEntry[];
export type CollectionValues = Readonly<Record<string, CollectionValue>>;

/** Resolve an item's URL path using the field names of the supplied definition and values. */
export function collectionPublicPath(definition: Pick<CollectionDefinition, "pathField" | "pathPrefix" | "slugField">,
  values: CollectionValues, localizedPathPrefix = ""): string | null {
  const { pathField, pathPrefix, slugField } = definition;
  const value = pathField ? values[pathField] : slugField ? values[slugField] : undefined;
  const prefix = pathField ? localizedPathPrefix : pathPrefix;
  if (prefix === null || typeof value !== "string" || !value || pathField && (!value.startsWith("/") || value === "/")) return null;
  return validCmsItemPath(prefix + value);
}
export type CollectionItem = CollectionItemSummary & {
  readonly version: string; readonly values: CollectionValues;
  /**
   * 「英語も自動で訳して公開する」（項目ごとの設定）。自動翻訳のあるホストだけが付け、付いていれば公開ボタンの「▾」に出す。
   * 公開の入力 `translate` で変える。
   */
  readonly autoTranslate?: boolean;
};
export type CollectionFieldError = { readonly field: string; readonly message: string };

export type CollectionForbidden = { readonly status: "forbidden" };
export type CollectionNotFound = { readonly status: "not_found" };
export type CollectionConflict = { readonly status: "conflict"; readonly item: CollectionItem };
export type CollectionInvalid = { readonly status: "invalid"; readonly errors: readonly CollectionFieldError[] };
export type CollectionSchemaResult = { readonly status: "ready"; readonly collections: readonly CollectionDefinition[] } | CollectionForbidden;
export type CollectionListResult = { readonly status: "ready"; readonly collectionId: string; readonly items: readonly CollectionItemSummary[] } | CollectionForbidden;
export type CollectionItemResult = { readonly status: "ready"; readonly item: CollectionItem } | CollectionNotFound | CollectionForbidden;
export type CollectionCreateResult = { readonly status: "created"; readonly item: CollectionItem } | CollectionNotFound | CollectionForbidden;
export type CollectionSaveResult = { readonly status: "saved"; readonly item: CollectionItem } | CollectionConflict | CollectionInvalid | CollectionNotFound | CollectionForbidden;
/** `notice` は公開に添える知らせ（例: 訳を出さなかった理由）。公開は済んでいる。 */
export type CollectionPublishResult = { readonly status: "published" | "publishing"; readonly item: CollectionItem; readonly notice?: string } | CollectionConflict | CollectionInvalid | CollectionNotFound | CollectionForbidden;
export type CollectionRemoveResult = { readonly status: "removed" } | CollectionConflict | CollectionInvalid | CollectionNotFound | CollectionForbidden;
/** reorder・bulk の応答。items は操作の後（conflict は今）の一覧で、画面はこれで一覧を置き換える。 */
export type CollectionListChangeResult =
  | { readonly status: "saved" | "publishing" | "conflict"; readonly items: readonly CollectionItemSummary[] }
  | CollectionInvalid | CollectionNotFound | CollectionForbidden;
export type CollectionBulkAction = "publish" | "unpublish" | "remove";
/** unsupported = このホストでは本文に画像を入れられない（画像は画像の欄から選ぶ）。 */
export type CollectionUploadRejectReason = "type" | "size" | "permission" | "invalid" | "unsupported";
export type CollectionUploadResult =
  | { readonly status: "uploaded"; readonly url: string; readonly reference?: AssetReference; readonly width?: number; readonly height?: number }
  | { readonly status: "uploaded"; readonly reference: AssetReference; readonly url?: string; readonly width?: number; readonly height?: number }
  | { readonly status: "rejected"; readonly reason: CollectionUploadRejectReason };
/** chooseAsset の応答。選んだ素材（参照と表示用 URL）か、選ばずに閉じた。 */
export type CollectionChooseResult =
  | { readonly status: "chosen"; readonly reference: AssetReference; readonly url?: string; readonly width?: number; readonly height?: number }
  | { readonly status: "cancelled" };
/** 画面に出してよい英語ページの名前と状態。key は画面内の安定 key で、ホストの raw page ID ではない。 */
export type CollectionEnglishPublication = { readonly key: string; readonly label: string; readonly publication: EnglishPublication };
export type CollectionEnglishPublicationsReadResult = { readonly status: "ready"; readonly englishPublications: readonly CollectionEnglishPublication[] };
export type CollectionEnglishPublicationsRetryResult =
  | { readonly status: "accepted"; readonly englishPublications: readonly CollectionEnglishPublication[] }
  | { readonly status: "conflict" };

/** 公開中の項目のページの URL（https）。公開していない言語は null。 */
export type CollectionPublicUrls = { readonly source: string | null; readonly target: string | null };

export type CollectionTarget = { readonly collectionId: string; readonly itemId: string };
export type CollectionVersionedTarget = CollectionTarget & { readonly version: string };
/** 公開・予約の入力。redirect は公開中のアドレスを変えたとき前のアドレスから移すか（capabilities.redirects のときだけ付ける）。 */
export type CollectionPublishInput = CollectionVersionedTarget & {
  readonly redirect?: boolean;
  /** 項目に autoTranslate があるときだけ付く。「英語も自動で訳して公開する」の選択（ホストは項目の設定として覚える）。 */
  readonly translate?: boolean;
};

/**
 * ホストが実装する adapter。すべての戻り値は unknown として受け取り、parser で検証する。
 * 認証・認可・保存・公開・画像の置き場・HTML の最終的な無害化はホストの責務。
 * 権限が無いときは { status: "forbidden" } を返せる（画面は情報を消して権限が無いと出す）。
 * 任意の操作は、メソッドが無いか definition.capabilities が false のとき画面に出さない。
 */
export interface CollectionAdapter {
  loadSchema(signal: AbortSignal): Promise<unknown>;
  listItems(input: { readonly collectionId: string }, signal: AbortSignal): Promise<unknown>;
  loadItem(input: CollectionTarget, signal: AbortSignal): Promise<unknown>;
  /** 下書きを保存する。values は definition.fields の全部の key を持つ。fields に無い値はホストが保持する。 */
  saveDraft(input: CollectionVersionedTarget & { readonly values: CollectionValues }, signal: AbortSignal): Promise<unknown>;
  /** redirect は capabilities.redirects で、公開中のアドレスを変えたときだけ付く。 */
  publish(input: CollectionPublishInput, signal: AbortSignal): Promise<unknown>;
  uploadImage(input: { readonly collectionId: string; readonly file: File }, signal: AbortSignal): Promise<unknown>;
  /** CMS の image/gallery 項目向け。新しいホストは stable reference を返し、古いホストは uploadImage へ戻る。 */
  uploadAsset?(input: { readonly collectionId: string; readonly file: File }, signal: AbortSignal): Promise<unknown>;
  /**
   * CMS の image/gallery 項目向け。ホストの素材の画面（ライブラリから選ぶ・上げる）を開き、選んだ素材を返す。
   * あれば「画像を選ぶ」はこれを開く（無ければファイルを選んで uploadAsset）。応答は CollectionChooseResult。
   */
  chooseAsset?(input: { readonly collectionId: string; readonly fieldKey: string }, signal: AbortSignal): Promise<unknown>;
  /** 下書きとして作る（capabilities.create）。 */
  createItem?(input: { readonly collectionId: string }, signal: AbortSignal): Promise<unknown>;
  /** 公開中の内容に戻す（状態が changed のとき）。 */
  discardDraft?(input: CollectionVersionedTarget, signal: AbortSignal): Promise<unknown>;
  unpublish?(input: CollectionVersionedTarget, signal: AbortSignal): Promise<unknown>;
  /** 非公開にする確認に足す一言（例: 英語のページも非公開になる）。無い・読めないときは足さない。 */
  unpublishNote?(input: CollectionTarget, signal: AbortSignal): Promise<string | null>;
  duplicate?(input: CollectionTarget, signal: AbortSignal): Promise<unknown>;
  /**
   * redirectTo は capabilities.redirects で公開中の項目を消すときだけ付く。無ければホストの既定（一覧へ移す）、
   * null は移さない、string は同じコレクションのほかの公開中の項目の path。
   */
  remove?(input: CollectionVersionedTarget & { readonly redirectTo?: string | null }, signal: AbortSignal): Promise<unknown>;
  schedule?(input: CollectionPublishInput & { readonly at: string }, signal: AbortSignal): Promise<unknown>;
  cancelSchedule?(input: CollectionVersionedTarget, signal: AbortSignal): Promise<unknown>;
  /** 失敗した公開予約をやり直す（capabilities.retrySchedule）。応答は saveDraft と同じ形。 */
  retrySchedule?(input: CollectionVersionedTarget, signal: AbortSignal): Promise<unknown>;
  /**
   * 公開中のページの URL（原文と訳文）。あれば項目の画面の状態の横にリンクを出す。応答は CollectionPublicUrls。
   * 下書きのアドレスではなく、いまサイトで開ける URL を返す。
   */
  loadPublicUrls?(input: CollectionTarget, signal: AbortSignal): Promise<unknown>;
  /** 項目本文・version と独立した、英語ページごとの公開状態。無いホストでは画面に出さない。 */
  loadEnglishPublications?(input: CollectionTarget, signal: AbortSignal): Promise<unknown>;
  /** 保存済みの公開 identity に対する安全な再試行。retryable な状態のときだけ画面から呼ぶ。 */
  retryEnglishPublications?(input: CollectionTarget, signal: AbortSignal): Promise<unknown>;
  /**
   * 並べ替え（capabilities.reorder・ordering: "manual"）。ids は画面が見ていた並び（order のある項目を order の順に）、
   * from・to はその中の位置（to は動かした後の位置）。応答は CollectionListChangeResult。
   */
  reorder?(input: { readonly collectionId: string; readonly ids: readonly string[]; readonly from: number; readonly to: number }, signal: AbortSignal): Promise<unknown>;
  /** まとめての操作（capabilities.bulk）。items は 1〜100 件で、version は直前に loadItem で読んだもの。応答は CollectionListChangeResult。 */
  bulk?(input: { readonly collectionId: string; readonly action: CollectionBulkAction; readonly items: readonly { readonly id: string; readonly version: string }[] }, signal: AbortSignal): Promise<unknown>;
  /** 一覧の小さい画像・項目の画像の表示用 URL。無ければ url のまま。 */
  imageUrl?(image: CollectionImageValue, width: number): string | null;
  /** プレビューを別タブで開く URL（保存済みの下書き）。null なら出さない。 */
  previewUrl?(collectionId: string, item: CollectionItem): string | null;
  /** プレビューが無い場合に表示する理由と、必要なら設定への入口。 */
  previewUnavailable?(collectionId: string, item: CollectionItem): { readonly message: string; readonly settingsHref?: string } | null;
  /** 本文（richText）の画像で、https 以外（同じサイトの "/" から始まる path）も残してよいか。既定は https だけ。 */
  isRichTextImageAllowed?(src: string): boolean;
}

/* ---------- 小さな検証 ---------- */

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const KEY_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const ITEM_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9._~-]*$/;
export const COLLECTION_SLUG_PATTERN = /^[A-Za-z0-9_-]+$/;
/** gallery の行の id（不透明。新しく足した行は ""）。 */
export const COLLECTION_GALLERY_ENTRY_ID_PATTERN = /^[A-Za-z0-9._~:-]{1,128}$/;
/** gallery の行の数の上限（定義の maxItems もこれ以下）。 */
export const COLLECTION_GALLERY_LIMIT = 500;
/** reorder・bulk の items の数の上限。 */
export const COLLECTION_BULK_LIMIT = 100;

function key(value: unknown, path: string): string {
  const result = string(value, path, 80);
  if (!KEY_RE.test(result) || RESERVED_KEYS.has(result)) fail(path, "invalid key");
  return result;
}
function itemId(value: unknown, path: string): string {
  const result = string(value, path, 128);
  if (!ITEM_ID_RE.test(result) || RESERVED_KEYS.has(result)) fail(path, "invalid item id");
  return result;
}
function label(value: unknown, path: string, max = 120): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) fail(path, "invalid label");
  return value;
}
/** 1 行の文字列（空でもよい）。 */
function lineText(value: unknown, path: string, max: number): string {
  if (typeof value !== "string" || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) fail(path, "invalid text");
  return value;
}
function nullableLine(value: unknown, path: string, max: number): string | null {
  return value === null ? null : lineText(value, path, max);
}
function collectionImageValue(value: unknown, path: string): CollectionImageValue {
  if (typeof value === "string") return lineText(value, path, 2048);
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return parseAssetReference(value, path);
  return fail(path, "invalid text");
}
function isAssetReference(value: unknown): value is AssetReference {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  try { parseAssetReference(value, "image"); return true; } catch { return false; }
}
function bool(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") fail(path, "expected a boolean");
  return value;
}
/** 数値の値・最小・最大の上限（これより大きい絶対値は扱わない）。 */
const NUMBER_LIMIT = 1e15;
function finiteNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > NUMBER_LIMIT) fail(path, "expected a finite number");
  return value;
}
function coordinate(value: unknown, path: string, max: number): number {
  const result = finiteNumber(value, path);
  if (Math.abs(result) > max) fail(path, "coordinate is out of range");
  return result;
}
function locationValue(value: unknown, path: string): CollectionLocation | null {
  const source = record(value, path);
  keys(source, ["lat", "lng", "address"], path);
  const address = source.address === undefined ? "" : lineText(source.address, `${path}.address`, 500);
  if ((source.lat === undefined) !== (source.lng === undefined)) fail(path, "location needs both lat and lng");
  if (source.lat === undefined) return address ? { address } : null;
  return { lat: coordinate(source.lat, `${path}.lat`, 90), lng: coordinate(source.lng, `${path}.lng`, 180), ...(address ? { address } : {}) };
}
function optional<T>(source: Record<string, unknown>, name: string, parse: (value: unknown) => T): T | undefined {
  return source[name] === undefined ? undefined : parse(source[name]);
}
function positiveInt(value: unknown, path: string, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max) fail(path, "expected a positive integer");
  return value;
}
function array(value: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) fail(path, "expected an array");
  return value;
}

/** タイムゾーン付きの ISO 8601（例 2026-10-20T09:00:00Z / 2026-10-20T18:00:00+09:00）。 */
export function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 40) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-](\d{2}):(\d{2}))$/u.exec(value);
  if (!match) return false;
  const [, y, mo, d, h, mi, s = "0", , oh, om] = match;
  const year = Number(y), month = Number(mo), day = Number(d);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  if (month < 1 || month > 12 || day < 1 || day > days) return false;
  if (Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return false;
  if (oh !== undefined && (Number(oh) > 23 || Number(om) > 59)) return false;
  return Number.isFinite(Date.parse(value));
}
function timestamp(value: unknown, path: string): string | null {
  if (value === null) return null;
  if (!isIsoTimestamp(value)) fail(path, "expected an ISO timestamp with timezone");
  return value;
}
/** http / https の絶対 URL（資格情報なし）。url の項目の値の確かめに使う。 */
export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || /[\s\u0000-\u001f\u007f<>"'\\]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}
/** 画像の表示に使ってよい URL（http・https の絶対 URL、または "/" から始まる同じサイトの path）。 */
export function isDisplayableImageUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 2048 || /[\s\u0000-\u001f\u007f<>"'\\]/u.test(value)) return false;
  if (value.startsWith("/")) return !value.startsWith("//");
  return isHttpUrl(value);
}

/* ---------- 定義（loadSchema） ---------- */

const fieldKeys: Record<CollectionFieldType, readonly string[]> = {
  text: ["maxLength", "placeholder"],
  longText: ["rows", "maxLength"],
  richText: [],
  url: ["placeholder"],
  image: ["shape"],
  select: ["multiple", "options"],
  reference: ["multiple", "collectionId"],
  tags: [],
  datetime: [],
  slug: [],
  gallery: ["captionLabel", "maxItems", "captionMaxLength"],
  number: ["unit", "decimals", "min", "max", "grouping"],
  boolean: [],
  location: ["precision"],
};
const baseKeys = ["key", "label", "hint", "required", "placement", "type"];

/**
 * 応答を読む指定。`ignoreUnknownKeys` はクライアントが応答を読むとき（新しいサーバーが足したキーを無視する）。
 * ホストの結果を確かめるサーバーは指定しない（キーの完全一致のまま）。値（values）の形はどちらも同じに確かめる。
 */
export type CollectionParseOptions = { readonly ignoreUnknownKeys?: boolean };
function knownKeys(value: Record<string, unknown>, allowed: readonly string[], path: string, options: CollectionParseOptions | undefined): void {
  if (options?.ignoreUnknownKeys !== true) keys(value, allowed, path);
}

function parseField(input: unknown, path: string, parseOptions?: CollectionParseOptions): CollectionField {
  const source = record(input, path);
  const type = source.type;
  if (typeof type !== "string" || !Object.hasOwn(fieldKeys, type)) fail(`${path}.type`, "unknown field type");
  const fieldType = type as CollectionFieldType;
  knownKeys(source, [...baseKeys, ...fieldKeys[fieldType]], path, parseOptions);
  const placement = source.placement;
  if (placement !== "main" && placement !== "side" && placement !== "hidden") fail(`${path}.placement`, "invalid placement");
  if (placement === "hidden" && source.required === true) fail(`${path}.required`, "hidden field cannot be required");
  const base = {
    key: key(source.key, `${path}.key`),
    label: label(source.label, `${path}.label`),
    placement,
    ...(source.hint === undefined ? {} : { hint: label(source.hint, `${path}.hint`, 600) }),
    ...(source.required === undefined ? {} : { required: bool(source.required, `${path}.required`) }),
  } as const;
  const maxLength = optional(source, "maxLength", (value) => positiveInt(value, `${path}.maxLength`, 1_000_000));
  const placeholder = optional(source, "placeholder", (value) => label(value, `${path}.placeholder`, 200));
  switch (fieldType) {
    case "text": return { ...base, type: "text", ...(maxLength === undefined ? {} : { maxLength }), ...(placeholder === undefined ? {} : { placeholder }) };
    case "longText": return { ...base, type: "longText", rows: positiveInt(source.rows, `${path}.rows`, 40), ...(maxLength === undefined ? {} : { maxLength }) };
    case "url": return { ...base, type: "url", ...(placeholder === undefined ? {} : { placeholder }) };
    case "image": {
      const shape = source.shape;
      if (shape !== undefined && shape !== "rect" && shape !== "round") fail(`${path}.shape`, "invalid image shape");
      return { ...base, type: "image", ...(shape === undefined ? {} : { shape }) };
    }
    case "select": {
      const options = array(source.options, `${path}.options`, 200).map((inputOption, index) => {
        const option = record(inputOption, `${path}.options[${index}]`);
        knownKeys(option, ["id", "label"], `${path}.options[${index}]`, parseOptions);
        return { id: key(option.id, `${path}.options[${index}].id`), label: label(option.label, `${path}.options[${index}].label`) };
      });
      if (!options.length) fail(`${path}.options`, "select needs options");
      if (new Set(options.map((option) => option.id)).size !== options.length) fail(`${path}.options`, "duplicate option");
      return { ...base, type: "select", multiple: bool(source.multiple, `${path}.multiple`), options };
    }
    case "reference": return { ...base, type: "reference", multiple: bool(source.multiple, `${path}.multiple`), collectionId: key(source.collectionId, `${path}.collectionId`) };
    case "richText": return { ...base, type: "richText" };
    case "tags": return { ...base, type: "tags" };
    case "datetime": return { ...base, type: "datetime" };
    case "slug": return { ...base, type: "slug" };
    case "number": {
      const unit = optional(source, "unit", (value) => label(value, `${path}.unit`, 20));
      const decimals = optional(source, "decimals", (value) => {
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 10) fail(`${path}.decimals`, "expected 0 to 10");
        return value;
      });
      const min = optional(source, "min", (value) => finiteNumber(value, `${path}.min`));
      const max = optional(source, "max", (value) => finiteNumber(value, `${path}.max`));
      if (min !== undefined && max !== undefined && min > max) fail(`${path}.max`, "max must not be below min");
      if (source.grouping !== undefined && typeof source.grouping !== "boolean") fail(`${path}.grouping`, "expected a boolean");
      return { ...base, type: "number", ...(unit === undefined ? {} : { unit }), ...(decimals === undefined ? {} : { decimals }),
        ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }), ...(source.grouping === false ? { grouping: false as const } : {}) };
    }
    case "boolean": {
      if (base.required === true) fail(`${path}.required`, "boolean field cannot be required");
      return { ...base, type: "boolean" };
    }
    case "location": {
      const precision = source.precision;
      if (precision !== "exact" && precision !== "approximate" && precision !== "hidden") fail(`${path}.precision`, "invalid location precision");
      return { ...base, type: "location", precision };
    }
    case "gallery": {
      const maxItems = optional(source, "maxItems", (value) => positiveInt(value, `${path}.maxItems`, COLLECTION_GALLERY_LIMIT));
      const captionMaxLength = optional(source, "captionMaxLength", (value) => positiveInt(value, `${path}.captionMaxLength`, 100_000));
      return {
        ...base, type: "gallery", captionLabel: label(source.captionLabel, `${path}.captionLabel`, 80),
        ...(maxItems === undefined ? {} : { maxItems }), ...(captionMaxLength === undefined ? {} : { captionMaxLength }),
      };
    }
  }
}

function fieldRef(value: unknown, fields: readonly CollectionField[], types: readonly CollectionFieldType[] | null, path: string, nullable: boolean): string | null {
  if (value === null && nullable) return null;
  const name = key(value, path), field = fields.find((candidate) => candidate.key === name);
  if (!field) fail(path, "unknown field");
  if (types && !types.includes(field.type)) fail(path, "field type does not fit");
  return name;
}

function parseDefinition(input: unknown, path: string, options?: CollectionParseOptions): CollectionDefinition {
  const source = record(input, path);
  knownKeys(source, ["id", "label", "addLabel", "icon", "ordering", "pathPrefix", "pathField", "titleField", "slugField", "imageField", "subtitleField", "capabilities", "fields"], path, options);
  const fields = array(source.fields, `${path}.fields`, 100).map((field, index) => parseField(field, `${path}.fields[${index}]`, options));
  if (!fields.length) fail(`${path}.fields`, "a collection needs fields");
  if (new Set(fields.map((field) => field.key)).size !== fields.length) fail(`${path}.fields`, "duplicate field key");
  const icon = source.icon;
  if (icon !== undefined && !["document", "people", "person", "tag"].includes(icon as string)) fail(`${path}.icon`, "invalid icon");
  const ordering = source.ordering;
  if (ordering !== "publishedAt" && ordering !== "manual") fail(`${path}.ordering`, "invalid ordering");
  const pathPrefix = source.pathPrefix === null ? null : lineText(source.pathPrefix, `${path}.pathPrefix`, 200);
  if (pathPrefix !== null && (!pathPrefix.startsWith("/") || pathPrefix.startsWith("//") || /[\s?#]/u.test(pathPrefix))) fail(`${path}.pathPrefix`, "invalid path prefix");
  const capabilitySource = record(source.capabilities, `${path}.capabilities`);
  const capabilityNames = ["create", "duplicate", "remove", "unpublish", "schedule"] as const;
  const optionalCapabilities = ["redirects", "reorder", "bulk", "retrySchedule"] as const;
  knownKeys(capabilitySource, [...capabilityNames, ...optionalCapabilities], `${path}.capabilities`, options);
  const capabilities = Object.fromEntries([
    ...capabilityNames.map((name) => [name, bool(capabilitySource[name], `${path}.capabilities.${name}`)]),
    ...optionalCapabilities.map((name) => [name, capabilitySource[name] === undefined ? false : bool(capabilitySource[name], `${path}.capabilities.${name}`)]),
  ]) as unknown as CollectionCapabilities;
  return {
    id: key(source.id, `${path}.id`),
    label: label(source.label, `${path}.label`, 80),
    addLabel: label(source.addLabel, `${path}.addLabel`, 40),
    ...(icon === undefined ? {} : { icon: icon as CollectionIcon }),
    ordering,
    pathPrefix,
    ...(source.pathField == null ? {} : { pathField: fieldRef(source.pathField, fields, ["text"], `${path}.pathField`, false)! }),
    titleField: fieldRef(source.titleField, fields, ["text"], `${path}.titleField`, false)!,
    slugField: fieldRef(source.slugField, fields, ["slug"], `${path}.slugField`, true),
    imageField: fieldRef(source.imageField, fields, ["image"], `${path}.imageField`, true),
    subtitleField: fieldRef(source.subtitleField, fields, null, `${path}.subtitleField`, true),
    capabilities,
    fields,
  };
}

export function parseCollectionSchemaResult(input: unknown, options?: CollectionParseOptions): CollectionSchemaResult {
  const value = record(input, "schema");
  if (value.status === "forbidden") { knownKeys(value, ["status"], "schema", options); return { status: "forbidden" }; }
  knownKeys(value, ["status", "collections"], "schema", options);
  if (value.status !== "ready") fail("schema.status", "invalid status");
  const collections = array(value.collections, "schema.collections", 50).map((definition, index) => parseDefinition(definition, `schema.collections[${index}]`, options));
  const ids = new Set(collections.map((definition) => definition.id));
  if (ids.size !== collections.length) fail("schema.collections", "duplicate collection");
  collections.forEach((definition, index) => definition.fields.forEach((field, fieldIndex) => {
    if (field.type === "reference" && !ids.has(field.collectionId)) fail(`schema.collections[${index}].fields[${fieldIndex}].collectionId`, "unknown collection");
  }));
  return { status: "ready", collections };
}

/* ---------- 項目（listItems・loadItem ほか） ---------- */

const statuses: readonly CollectionItemStatus[] = ["draft", "published", "changed", "publishing", "scheduled"];
const summaryKeys = ["id", "title", "subtitle", "imageUrl", "path", "status", "publishedAt", "updatedAt", "updatedBy", "scheduledAt", "publishFailed", "order"];

function parseSummaryFields(source: Record<string, unknown>, path: string): CollectionItemSummary {
  const status = source.status;
  if (!statuses.includes(status as CollectionItemStatus)) fail(`${path}.status`, "invalid status");
  const scheduledAt = timestamp(source.scheduledAt, `${path}.scheduledAt`);
  if (status === "scheduled" && scheduledAt === null) fail(`${path}.scheduledAt`, "scheduled item needs scheduledAt");
  const itemPath = nullableLine(source.path, `${path}.path`, 2048);
  if (itemPath !== null && (!itemPath.startsWith("/") || itemPath.startsWith("//"))) fail(`${path}.path`, "path must start with /");
  const order = source.order;
  if (order !== null && (typeof order !== "number" || !Number.isFinite(order))) fail(`${path}.order`, "expected a finite number or null");
  return {
    id: itemId(source.id, `${path}.id`),
    title: lineText(source.title, `${path}.title`, 1000),
    subtitle: nullableLine(source.subtitle, `${path}.subtitle`, 1000),
    imageUrl: nullableLine(source.imageUrl, `${path}.imageUrl`, 2048),
    path: itemPath,
    status: status as CollectionItemStatus,
    publishedAt: timestamp(source.publishedAt, `${path}.publishedAt`),
    updatedAt: timestamp(source.updatedAt, `${path}.updatedAt`),
    updatedBy: nullableLine(source.updatedBy, `${path}.updatedBy`, 200),
    scheduledAt,
    publishFailed: bool(source.publishFailed, `${path}.publishFailed`),
    order: order as number | null,
  };
}
export function parseCollectionItemSummary(input: unknown, path = "item", options?: CollectionParseOptions): CollectionItemSummary {
  const source = record(input, path);
  knownKeys(source, summaryKeys, path, options);
  return parseSummaryFields(source, path);
}

/** 項目の値を definition の形にそろえる。無い key は空の値にし、fields に無い key は捨てる。型が違えば例外。 */
export function parseCollectionValues(input: unknown, definition: CollectionDefinition, path = "values"): CollectionValues {
  const source = record(input, path);
  const result: Record<string, CollectionValue> = {};
  for (const field of definition.fields) {
    const raw = Object.hasOwn(source, field.key) ? source[field.key] : undefined, at = `${path}.${field.key}`;
    switch (field.type) {
      case "text": case "url": case "slug": result[field.key] = raw === undefined || raw === null ? "" : lineText(raw, at, 20_000); break;
      case "longText": result[field.key] = raw === undefined || raw === null ? "" : string(raw, at, 200_000); break;
      case "richText": result[field.key] = raw === undefined || raw === null ? "" : string(raw, at, 2_000_000); break;
      case "image": result[field.key] = raw === undefined || raw === null || raw === "" ? null : collectionImageValue(raw, at); break;
      case "datetime": result[field.key] = raw === undefined || raw === null || raw === "" ? null : timestamp(raw, at); break;
      case "select": case "reference": case "tags": {
        const list = raw === undefined || raw === null ? [] : array(raw, at, 500).map((entry, index) =>
          field.type === "tags" ? label(entry, `${at}[${index}]`, 200) : field.type === "select" ? key(entry, `${at}[${index}]`) : itemId(entry, `${at}[${index}]`));
        if (new Set(list).size !== list.length) fail(at, "duplicate value");
        if (field.type !== "tags" && !field.multiple && list.length > 1) fail(at, "single choice has many values");
        result[field.key] = list;
        break;
      }
      case "gallery":
        result[field.key] = raw === undefined || raw === null ? [] : parseGalleryEntries(raw, at);
        break;
      case "number": result[field.key] = raw === undefined || raw === null || raw === "" ? null : finiteNumber(raw, at); break;
      case "boolean": result[field.key] = raw === undefined || raw === null ? false : bool(raw, at); break;
      case "location": result[field.key] = raw === undefined || raw === null || raw === "" ? null : locationValue(raw, at); break;
    }
  }
  return result;
}

/** gallery の値。各行は id・image・caption の 3 つだけ。id は "" か不透明な id で、重複は不可（"" は何行でも）。 */
export function parseGalleryEntries(input: unknown, path: string): CollectionGalleryEntry[] {
  const entries = array(input, path, COLLECTION_GALLERY_LIMIT).map((inputEntry, index) => {
    const at = `${path}[${index}]`, entry = record(inputEntry, at);
    keys(entry, ["id", "image", "caption"], at);
    if (!Object.hasOwn(entry, "id") || !Object.hasOwn(entry, "image") || !Object.hasOwn(entry, "caption")) fail(at, "gallery entry needs id, image and caption");
    const id = entry.id;
    if (typeof id !== "string" || (id !== "" && (!COLLECTION_GALLERY_ENTRY_ID_PATTERN.test(id) || /^\.+$/u.test(id) || RESERVED_KEYS.has(id)))) fail(`${at}.id`, "invalid gallery entry id");
    const image = entry.image === null || entry.image === "" ? null : collectionImageValue(entry.image, `${at}.image`);
    return { id, image, caption: string(entry.caption, `${at}.caption`, 200_000) };
  });
  const ids = entries.map((entry) => entry.id).filter(Boolean);
  if (new Set(ids).size !== ids.length) fail(path, "duplicate gallery entry");
  return entries;
}

export function parseCollectionItem(input: unknown, definition: CollectionDefinition, path = "item", options?: CollectionParseOptions): CollectionItem {
  const source = record(input, path);
  knownKeys(source, [...summaryKeys, "version", "values", "autoTranslate"], path, options);
  if (source.autoTranslate !== undefined && typeof source.autoTranslate !== "boolean") fail(`${path}.autoTranslate`, "expected a boolean");
  return { ...parseSummaryFields(source, path), version: label(source.version, `${path}.version`, 200), values: parseCollectionValues(source.values, definition, `${path}.values`),
    ...(typeof source.autoTranslate === "boolean" ? { autoTranslate: source.autoTranslate } : {}) };
}

function expectId(item: CollectionItem, expected: string | undefined, path: string): CollectionItem {
  if (expected !== undefined && item.id !== expected) fail(path, "item identity mismatch");
  return item;
}
function common(value: Record<string, unknown>, path: string, options?: CollectionParseOptions): CollectionForbidden | CollectionNotFound | null {
  if (value.status === "forbidden" || value.status === "not_found") { knownKeys(value, ["status"], path, options); return { status: value.status }; }
  return null;
}
function withItem(value: Record<string, unknown>, definition: CollectionDefinition, itemIdExpected: string | undefined, path: string, options?: CollectionParseOptions): CollectionItem {
  knownKeys(value, ["status", "item"], path, options);
  return expectId(parseCollectionItem(value.item, definition, `${path}.item`, options), itemIdExpected, `${path}.item`);
}
function parseErrors(value: Record<string, unknown>, path: string, options?: CollectionParseOptions): CollectionInvalid {
  knownKeys(value, ["status", "errors"], path, options);
  const errors = array(value.errors, `${path}.errors`, 100).map((inputError, index) => {
    const error = record(inputError, `${path}.errors[${index}]`);
    knownKeys(error, ["field", "message"], `${path}.errors[${index}]`, options);
    return { field: lineText(error.field, `${path}.errors[${index}].field`, 80), message: label(error.message, `${path}.errors[${index}].message`, 400) };
  });
  return { status: "invalid", errors };
}

export function parseCollectionListResult(input: unknown, collectionId: string, options?: CollectionParseOptions): CollectionListResult {
  const value = record(input, "list");
  if (value.status === "forbidden") { knownKeys(value, ["status"], "list", options); return { status: "forbidden" }; }
  knownKeys(value, ["status", "collectionId", "items"], "list", options);
  if (value.status !== "ready") fail("list.status", "invalid status");
  if (key(value.collectionId, "list.collectionId") !== collectionId) fail("list.collectionId", "collection identity mismatch");
  const items = array(value.items, "list.items", 10_000).map((item, index) => parseCollectionItemSummary(item, `list.items[${index}]`, options));
  if (new Set(items.map((item) => item.id)).size !== items.length) fail("list.items", "duplicate item");
  return { status: "ready", collectionId, items };
}

export function parseCollectionItemResult(input: unknown, definition: CollectionDefinition, expectedItemId?: string, options?: CollectionParseOptions): CollectionItemResult {
  const value = record(input, "load");
  const shared = common(value, "load", options);
  if (shared) return shared;
  if (value.status !== "ready") fail("load.status", "invalid status");
  return { status: "ready", item: withItem(value, definition, expectedItemId, "load", options) };
}

/** createItem・duplicate の応答。 */
export function parseCollectionCreateResult(input: unknown, definition: CollectionDefinition, options?: CollectionParseOptions): CollectionCreateResult {
  const value = record(input, "create");
  const shared = common(value, "create", options);
  if (shared) return shared;
  if (value.status !== "created") fail("create.status", "invalid status");
  return { status: "created", item: withItem(value, definition, undefined, "create", options) };
}

/** saveDraft・discardDraft・unpublish・schedule・cancelSchedule の応答。 */
export function parseCollectionSaveResult(input: unknown, definition: CollectionDefinition, expectedItemId?: string, options?: CollectionParseOptions): CollectionSaveResult {
  const value = record(input, "save");
  const shared = common(value, "save", options);
  if (shared) return shared;
  if (value.status === "invalid") return parseErrors(value, "save", options);
  if (value.status !== "saved" && value.status !== "conflict") fail("save.status", "invalid status");
  return { status: value.status, item: withItem(value, definition, expectedItemId, "save", options) };
}

export function parseCollectionPublishResult(input: unknown, definition: CollectionDefinition, expectedItemId?: string, options?: CollectionParseOptions): CollectionPublishResult {
  const value = record(input, "publish");
  const shared = common(value, "publish", options);
  if (shared) return shared;
  if (value.status === "invalid") return parseErrors(value, "publish", options);
  if (value.status !== "published" && value.status !== "publishing" && value.status !== "conflict") fail("publish.status", "invalid status");
  if (value.status === "conflict" || value.notice === undefined) return { status: value.status, item: withItem(value, definition, expectedItemId, "publish", options) };
  const { notice, ...rest } = value;
  if (typeof notice !== "string" || !notice || notice.length > 1000) fail("publish.notice", "invalid notice");
  return { status: value.status, item: withItem(rest, definition, expectedItemId, "publish", options), notice };
}

export function parseCollectionRemoveResult(input: unknown, definition: CollectionDefinition, expectedItemId?: string): CollectionRemoveResult {
  const value = record(input, "remove");
  const shared = common(value, "remove");
  if (shared) return shared;
  if (value.status === "invalid") return parseErrors(value, "remove");
  if (value.status === "removed") { keys(value, ["status"], "remove"); return { status: "removed" }; }
  if (value.status !== "conflict") fail("remove.status", "invalid status");
  return { status: "conflict", item: withItem(value, definition, expectedItemId, "remove") };
}

function parseListChange(input: unknown, path: string): CollectionListChangeResult {
  const value = record(input, path);
  const shared = common(value, path);
  if (shared) return shared;
  if (value.status === "invalid") return parseErrors(value, path);
  if (value.status !== "saved" && value.status !== "publishing" && value.status !== "conflict") fail(`${path}.status`, "invalid status");
  keys(value, ["status", "items"], path);
  const items = array(value.items, `${path}.items`, 10_000).map((item, index) => parseCollectionItemSummary(item, `${path}.items[${index}]`));
  if (new Set(items.map((item) => item.id)).size !== items.length) fail(`${path}.items`, "duplicate item");
  return { status: value.status, items };
}
/** reorder の応答（saved・publishing・conflict は items つき）。 */
export function parseCollectionReorderResult(input: unknown): CollectionListChangeResult { return parseListChange(input, "reorder"); }
/** bulk の応答（saved・publishing・conflict は items つき・invalid は errors）。 */
export function parseCollectionBulkResult(input: unknown): CollectionListChangeResult { return parseListChange(input, "bulk"); }

export function parseCollectionUploadResult(input: unknown): CollectionUploadResult {
  const value = record(input, "upload");
  if (value.status === "rejected") {
    keys(value, ["status", "reason"], "upload");
    if (!["type", "size", "permission", "invalid", "unsupported"].includes(value.reason as string)) fail("upload.reason", "invalid reason");
    return { status: "rejected", reason: value.reason as CollectionUploadRejectReason };
  }
  keys(value, ["status", "url", "reference", "width", "height"], "upload");
  if (value.status !== "uploaded") fail("upload.status", "invalid status");
  const url = value.url === undefined ? undefined : value.url;
  if (url !== undefined && (!isDisplayableImageUrl(url) || url.startsWith("http:"))) fail("upload.url", "expected an https URL or a site path");
  const reference = value.reference === undefined ? undefined : parseAssetReference(value.reference, "upload.reference");
  if (url === undefined && reference === undefined) fail("upload", "expected an image URL or asset reference");
  const width = optional(value, "width", (size) => positiveInt(size, "upload.width", 100_000));
  const height = optional(value, "height", (size) => positiveInt(size, "upload.height", 100_000));
  return { status: "uploaded", ...(url === undefined ? {} : { url }), ...(reference === undefined ? {} : { reference }), ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }) } as CollectionUploadResult;
}

export function parseCollectionChooseResult(input: unknown): CollectionChooseResult {
  const value = record(input, "choose");
  if (value.status === "cancelled") { keys(value, ["status"], "choose"); return { status: "cancelled" }; }
  if (value.status !== "chosen") fail("choose.status", "invalid status");
  const parsed = parseCollectionUploadResult({ ...value, status: "uploaded" });
  if (parsed.status !== "uploaded" || parsed.reference === undefined) fail("choose.reference", "expected an asset reference");
  const { status: _status, ...rest } = parsed;
  return { status: "chosen", ...rest } as CollectionChooseResult;
}

function parseCollectionEnglishPublications(input: unknown, expectedStatus: "ready" | "accepted", path: string): { readonly status: "ready" | "accepted"; readonly englishPublications: readonly CollectionEnglishPublication[] } {
  const value = record(input, path);
  keys(value, ["status", "englishPublications"], path);
  if (value.status !== expectedStatus) fail(`${path}.status`, "invalid status");
  const seen = new Set<string>();
  const englishPublications = array(value.englishPublications, `${path}.englishPublications`, 10).map((entry, index) => {
    const at = `${path}.englishPublications[${index}]`, source = record(entry, at);
    keys(source, ["key", "label", "publication"], at);
    const routeKey = key(source.key, `${at}.key`);
    if (seen.has(routeKey)) fail(`${at}.key`, "duplicate key");
    seen.add(routeKey);
    let publication: EnglishPublication;
    try { publication = parseEnglishPublication(source.publication); }
    catch { fail(`${at}.publication`, "invalid English publication"); }
    return { key: routeKey, label: label(source.label, `${at}.label`), publication };
  });
  // 空は「出す状態が無い」（自動翻訳の予約も失敗も無い項目、#909）。
  return { status: expectedStatus, englishPublications };
}

function publicPageUrl(value: unknown, path: string): string | null {
  if (value === null) return null;
  const text = string(value, path, 2048);
  let url: URL;
  try { url = new URL(text); } catch { return fail(path, "expected an https URL"); }
  if (url.protocol !== "https:" || url.username || url.password || /[\s\u0000-\u001f\u007f]/u.test(text)) fail(path, "expected an https URL");
  return text;
}
/** loadPublicUrls の応答。知らない key は無視する。 */
export function parseCollectionPublicUrls(input: unknown): CollectionPublicUrls {
  const value = record(input, "publicUrls");
  return { source: publicPageUrl(value.source, "publicUrls.source"), target: publicPageUrl(value.target, "publicUrls.target") };
}

export function parseCollectionEnglishPublicationsReadResult(input: unknown): CollectionEnglishPublicationsReadResult {
  return parseCollectionEnglishPublications(input, "ready", "englishPublications") as CollectionEnglishPublicationsReadResult;
}

export function parseCollectionEnglishPublicationsRetryResult(input: unknown): CollectionEnglishPublicationsRetryResult {
  const value = record(input, "englishPublicationRetry");
  if (value.status === "conflict") {
    keys(value, ["status"], "englishPublicationRetry");
    return { status: "conflict" };
  }
  return parseCollectionEnglishPublications(value, "accepted", "englishPublicationRetry") as Extract<CollectionEnglishPublicationsRetryResult, { status: "accepted" }>;
}

/* ---------- 値の検証（公開・予約の前） ---------- */

/** 位置の値が緯度・経度を持つか。 */
export function hasCoordinates(value: CollectionValue | undefined): value is Extract<CollectionLocation, { lat: number }> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && "lat" in value;
}
function isEmpty(field: CollectionField, value: CollectionValue | undefined): boolean {
  if (value === null || value === undefined) return true;
  // 住所だけの位置は、必須の位置として数えない（地図に並べられないため）。
  if (field.type === "location") return !hasCoordinates(value);
  if (typeof value !== "string") return Array.isArray(value) && value.length === 0;
  if (field.type !== "richText") return !value.trim();
  // 本文はタグと空白（&nbsp; を含む）だけなら空。画像・区切り線は中身として数える。
  return !/<(?:img|hr)\b/iu.test(value) && !value.replace(/<[^>]*>/gu, "").replace(/&nbsp;|\u00a0/gu, "").trim();
}

function withinDecimals(value: number, decimals: number): boolean {
  const scaled = value * 10 ** decimals;
  return Math.abs(scaled - Math.round(scaled)) <= Number.EPSILON * Math.max(1, Math.abs(scaled)) * 4;
}

/** 数値を、定義の桁数・区切り・単位で表す（例「85,000円」）。 */
export function formatCollectionNumber(field: CollectionNumberField, value: number, locale = "ja"): string {
  const text = new Intl.NumberFormat(locale, { maximumFractionDigits: field.decimals ?? 10, useGrouping: field.grouping !== false }).format(value);
  return field.unit ? text + field.unit : text;
}

/** ページに文字として出す型。text などと違い、値は文字列ではない。 */
export function isCollectionDisplayValueField(field: Pick<CollectionField, "type">): boolean {
  return field.type === "number" || field.type === "boolean" || field.type === "location";
}

/**
 * 数値・はい/いいえ・位置の値を、ページに出す文字にする。数値は単位つき、はい/いいえは「はい」のとき項目名、位置は住所。
 * 出す文字が無ければ空文字列。
 */
export function collectionDisplayText(field: CollectionField, value: CollectionValue | undefined, locale = "ja"): string {
  if (field.type === "number") return typeof value === "number" ? formatCollectionNumber(field, value, locale) : "";
  if (field.type === "boolean") return value === true ? field.label : "";
  if (field.type === "location") return typeof value === "object" && value !== null && !Array.isArray(value) && "address" in value ? value.address ?? "" : "";
  return typeof value === "string" ? value : "";
}

/** おおよその位置の丸め（小数点以下2桁。緯度で約1.1km）。 */
const APPROXIMATE_DIGITS = 100;
/**
 * 公開物に出す値。位置は定義の公開の細かさに従う（approximate は丸め、hidden は出さない）。ほかの値はそのまま。
 * 公開する値はこの関数を通し、正確な位置を公開物に含めない。
 */
export function collectionPublicValue(field: CollectionField, value: CollectionValue): CollectionValue {
  if (field.type !== "location" || field.precision === "exact" || value === null) return value;
  if (field.precision === "hidden") return null;
  if (!hasCoordinates(value)) return value;
  const rounded = (coordinate: number) => Math.round(coordinate * APPROXIMATE_DIGITS) / APPROXIMATE_DIGITS;
  return { ...value, lat: rounded(value.lat), lng: rounded(value.lng) };
}

/** 必須・長さ・slug・url・日時・数値の範囲・選択肢を確かめる。戻り値は definition の並び順。 */
export function validateCollectionValues(definition: CollectionDefinition, values: CollectionValues): CollectionFieldError[] {
  const errors: CollectionFieldError[] = [];
  for (const field of definition.fields) {
    const value = values[field.key];
    const push = (message: string) => errors.push({ field: field.key, message });
    if (field.required && isEmpty(field, value)) { push(field.type === "image" ? "画像を選んでください。" : field.type === "select" || field.type === "reference" ? "選んでください。" : field.type === "gallery" ? "1 件以上追加してください。" : field.type === "location" ? "緯度と経度を入力してください。" : "入力してください。"); continue; }
    if (isEmpty(field, value)) continue;
    switch (field.type) {
      case "text": case "longText":
        if (field.maxLength !== undefined && typeof value === "string" && [...value].length > field.maxLength) push(`${field.maxLength} 文字以内にしてください（いま ${[...value].length} 文字）。`);
        break;
      case "slug":
        if (typeof value !== "string" || !COLLECTION_SLUG_PATTERN.test(value)) push("半角の英数字・ハイフン・アンダースコアだけで入力してください。");
        break;
      case "url":
        if (!isHttpUrl(value)) push("http:// か https:// から始まるアドレスを入力してください。");
        break;
      case "datetime":
        if (!isIsoTimestamp(value)) push("日時を正しく入力してください。");
        break;
      case "number": {
        if (typeof value !== "number") break;
        if (field.min !== undefined && value < field.min) push(`${formatCollectionNumber(field, field.min)} 以上にしてください。`);
        else if (field.max !== undefined && value > field.max) push(`${formatCollectionNumber(field, field.max)} 以下にしてください。`);
        else if (field.decimals !== undefined && !withinDecimals(value, field.decimals)) {
          push(field.decimals === 0 ? "整数で入力してください。" : `小数点以下は ${field.decimals} 桁までにしてください。`);
        }
        break;
      }
      case "image":
        if (!isAssetReference(value) && !isDisplayableImageUrl(value)) push("画像を選び直してください。");
        break;
      case "select":
        if (Array.isArray(value) && value.some((id) => !field.options.some((option) => option.id === id))) push("選べない値が入っています。選び直してください。");
        break;
      case "gallery": {
        const entries = galleryEntries(value);
        if (field.maxItems !== undefined && entries.length > field.maxItems) { push(`${field.maxItems} 件までにしてください（いま ${entries.length} 件）。`); break; }
        const badImage = entries.findIndex((entry) => entry.image !== null && !isAssetReference(entry.image) && !isDisplayableImageUrl(entry.image));
        if (badImage >= 0) { push(`${badImage + 1} 件目の画像を選び直してください。`); break; }
        const max = field.captionMaxLength;
        const long = max === undefined ? -1 : entries.findIndex((entry) => [...entry.caption].length > max);
        if (long >= 0) push(`${long + 1} 件目の${field.captionLabel}を ${max} 文字以内にしてください（いま ${[...entries[long]!.caption].length} 文字）。`);
        break;
      }
      default:
        break;
    }
  }
  return errors;
}

/** 値のうち gallery の行だけ（ほかの形なら空）。 */
export function galleryEntries(value: CollectionValue | undefined): readonly CollectionGalleryEntry[] {
  return Array.isArray(value) ? (value as readonly unknown[]).filter((entry): entry is CollectionGalleryEntry => typeof entry === "object" && entry !== null) : [];
}

/* ---------- 一覧の並び・絞り込み・日時の入力 ---------- */

export type CollectionFilter = "all" | "published" | "draft";
/** 「公開中」には published・changed・publishing を、「下書き」には draft・scheduled を数える。 */
export function collectionItemFilter(status: CollectionItemStatus): Exclude<CollectionFilter, "all"> {
  return status === "draft" || status === "scheduled" ? "draft" : "published";
}
const time = (value: string | null) => value === null ? -Infinity : Date.parse(value);
/**
 * ordering が publishedAt なら公開日時の新しい順（公開日時の無い下書きは先頭・その中は更新の新しい順）。
 * manual なら order の小さい順（order の無いものは先頭）。同じなら更新の新しい順・題名順。
 */
export function sortCollectionItems<T extends CollectionItemSummary>(items: readonly T[], ordering: CollectionOrdering): T[] {
  const tie = (a: T, b: T) => time(b.updatedAt) - time(a.updatedAt) || a.title.localeCompare(b.title, "ja") || a.id.localeCompare(b.id);
  return [...items].sort((a, b) => {
    if (ordering === "manual") {
      if (a.order === null || b.order === null) return a.order === b.order ? tie(a, b) : a.order === null ? -1 : 1;
      return a.order - b.order || tie(a, b);
    }
    if (a.publishedAt === null || b.publishedAt === null) return a.publishedAt === b.publishedAt ? tie(a, b) : a.publishedAt === null ? -1 : 1;
    return time(b.publishedAt) - time(a.publishedAt) || tie(a, b);
  });
}

/**
 * 並べ替えの対象の並び。order のある項目を order の小さい順に並べる。同じ order は一覧の応答の順（ホストの並び）を保つ。
 * reorder の ids にはこの並びの id を送る。order が null の項目（下書きだけ）は並びの外。
 */
export function collectionReorderSequence<T extends CollectionItemSummary>(items: readonly T[]): T[] {
  return items.map((item, index) => ({ item, index })).filter((entry) => entry.item.order !== null)
    .sort((a, b) => a.item.order! - b.item.order! || a.index - b.index).map((entry) => entry.item);
}
/** ids の from の位置の項目を to の位置へ動かした並び（to は動かした後の位置）。 */
export function moveCollectionIds(ids: readonly string[], from: number, to: number): string[] {
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(to, 0, moved);
  return next;
}

function zonedParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(date);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? NaN);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute"), second: get("second") };
}
const pad = (value: number, size = 2) => String(value).padStart(size, "0");
/** ISO の日時を、timeZone の壁時計の datetime-local の値（YYYY-MM-DDTHH:mm）にする。 */
export function collectionDateInputValue(iso: string | null, timeZone: string): string {
  if (iso === null || !Number.isFinite(Date.parse(iso))) return "";
  const p = zonedParts(new Date(iso), timeZone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}
/** datetime-local の値（timeZone の壁時計）を ISO（UTC・Z）にする。読めなければ null。 */
export function collectionDateFromInput(value: string, timeZone: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/u.exec(value);
  if (!match) return null;
  const [, y, mo, d, h, mi, s = "0"] = match;
  const wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  if (!Number.isFinite(wall)) return null;
  let guess = wall;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess), timeZone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    if (!Number.isFinite(shown)) return null;
    if (shown === wall) break;
    guess += wall - shown;
  }
  const result = new Date(guess).toISOString();
  return isIsoTimestamp(result) ? result : null;
}

/* ---------- 本文（richText）の HTML の無害化 ---------- */

const KEEP = new Set(["p", "h2", "h3", "h4", "strong", "em", "ul", "ol", "li", "blockquote", "br", "hr", "a", "figure", "figcaption", "img"]);
const RENAME: Readonly<Record<string, string>> = { b: "strong", i: "em", h1: "h2", h5: "h4", h6: "h4" };
/** 中身ごと消す要素。 */
const DROP = new Set([
  "script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "noscript", "noembed", "noframes", "template",
  "svg", "math", "link", "meta", "base", "title", "head", "form", "input", "button", "select", "option", "optgroup", "textarea",
  "canvas", "audio", "video", "source", "track", "param", "picture", "map", "area", "dialog", "portal", "slot", "datalist", "output",
]);
const BLOCK = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "figure", "hr", "div", "section", "article", "table", "pre", "header", "footer", "aside", "nav", "main"]);

export type RichTextSanitizeOptions = {
  /** https 以外の画像を残すかどうか。"/" から始まる同じサイトの path にだけ使う。既定は https だけ。 */
  readonly isImageSrcAllowed?: (src: string) => boolean;
};

function linkHref(value: string | null): string | null {
  if (value === null) return null;
  const href = value.trim();
  if (!href || href.length > 2048 || /[\s\u0000-\u001f\u007f<>"'\\]/u.test(href)) return null;
  try {
    const url = new URL(href);
    if (url.protocol === "mailto:") return href;
    if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname && !url.username && !url.password) return href;
  } catch { /* 相対 URL・壊れた URL は外す */ }
  return null;
}
function imageSrc(value: string | null, options: RichTextSanitizeOptions): string | null {
  if (value === null) return null;
  const src = value.trim();
  if (!src || src.length > 2048 || /[\s\u0000-\u001f\u007f<>"'\\]/u.test(src)) return null;
  if (src.startsWith("/") && !src.startsWith("//")) return options.isImageSrcAllowed?.(src) === true ? src : null;
  try {
    const url = new URL(src);
    return url.protocol === "https:" && url.hostname && !url.username && !url.password ? src : null;
  } catch { return null; }
}
/** 本文のリンクに使ってよいか（http・https・mailto）。 */
export function isRichTextLinkAllowed(value: string): boolean { return linkHref(value) !== null; }
const sizeAttr = (value: string | null) => value !== null && /^\d{1,5}$/u.test(value.trim()) ? value.trim() : null;

/**
 * 本文の HTML から、残してよい要素・属性だけを残す。ブラウザ（または jsdom）の DOMParser を使う。
 * 残す要素: p, h2, h3, h4, strong, em, ul, ol, li, blockquote, br, hr, a, figure, figcaption, img（b→strong・i→em・h1→h2・h5/h6→h4・中に段落を持たない div→p）。
 * 残す属性: a の href（http・https・mailto）、img の src（https）・alt・width・height。それ以外は落とす。
 * script・style・iframe などは中身ごと消し、知らない要素は外して中身を残す。ホストも保存・公開の前に無害化すること。
 */
export function sanitizeRichTextHtml(html: string, options: RichTextSanitizeOptions = {}): string {
  const Parser = (globalThis as { DOMParser?: typeof DOMParser }).DOMParser;
  if (!Parser) throw new Error("sanitizeRichTextHtml needs DOMParser");
  if (typeof html !== "string" || !html) return "";
  const doc = new Parser().parseFromString(`<!doctype html><html><head></head><body>${html}</body></html>`, "text/html");
  const out = doc.createElement("div");
  const clean = (node: Node, parent: Node): void => {
    if (node.nodeType === 3) { parent.appendChild(doc.createTextNode(node.textContent ?? "")); return; }
    if (node.nodeType !== 1) return;
    const element = node as Element, raw = element.localName.toLowerCase();
    if (element.namespaceURI !== "http://www.w3.org/1999/xhtml" || DROP.has(raw)) return;
    let tag = RENAME[raw] ?? raw;
    if (raw === "div" && !Array.from(element.children).some((child) => BLOCK.has(child.localName.toLowerCase()))) tag = "p";
    const unwrap = () => { for (const child of Array.from(element.childNodes)) clean(child, parent); };
    if (!KEEP.has(tag)) { unwrap(); return; }
    if (tag === "img") {
      const src = imageSrc(element.getAttribute("src"), options);
      if (src === null) return;
      const img = doc.createElement("img");
      img.setAttribute("src", src);
      img.setAttribute("alt", (element.getAttribute("alt") ?? "").slice(0, 500));
      for (const name of ["width", "height"]) { const size = sizeAttr(element.getAttribute(name)); if (size !== null) img.setAttribute(name, size); }
      parent.appendChild(img);
      return;
    }
    if (tag === "a") {
      const href = linkHref(element.getAttribute("href"));
      if (href === null) { unwrap(); return; }
      const link = doc.createElement("a");
      link.setAttribute("href", href);
      for (const child of Array.from(element.childNodes)) clean(child, link);
      parent.appendChild(link);
      return;
    }
    const next = doc.createElement(tag);
    if (tag !== "br" && tag !== "hr") for (const child of Array.from(element.childNodes)) clean(child, next);
    parent.appendChild(next);
  };
  for (const child of Array.from(doc.body.childNodes)) clean(child, out);
  return out.innerHTML;
}

export { DocumentValidationError as CollectionValidationError };
