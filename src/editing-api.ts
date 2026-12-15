import type { ComponentLibrary, PageDocument, SitePresentation } from "./types.js";
import { parsePageDocument } from "./document.js";
import { assertPersistableStyles } from "./persistable-styles.js";
import { parseCmsPageBindings, type CmsPageBindingsDocument } from "./cms-page-bindings.js";
import type { CmsSchema } from "./cms-v2-schema.js";
import { normalizePageChange, validatePageChangePlan, validateReleasePlan } from "./editor-model.js";
import type { EditorBreakpointSettings, EditorBreakpointSettingsSaveResult, EditorBreakpointSettingsSnapshot, EditorPage, EditorPageChange, EditorPageChangeResult, EditorPageChangePlan, EditorReleasePlan, EditorReleaseRequest, EditorSite } from "./editor-types.js";
import { EDITOR_RELEASE_WARNING_CODES, type EditorReleaseWarning } from "./editor-types.js";
import { DocumentValidationError, assetId, identifier, isSafeHttpsOrigin, localeCode, pageDocumentProblem, record } from "./validation-utils.js";
import type { SiteStyles } from "./site-styles.js";
import { parseBreakpointSettings } from "./style-model.js";
import {
  parseAssetDeleteResult, parseAssetListResult, parseAssetReference, parseAssetRestoreResult, parseAssetUpdateResult,
  parseAssetUploadIntent, parseAssetUsages, parseResolvedAssets, ASSET_LIMITS,
  type AssetListQuery, type AssetReference, type AssetUpdateRequest, type AssetUpdateResult, type ResolvedAssetMap
} from "./assets.js";
import {
  parseCollectionCreateResult, parseCollectionItem, parseCollectionItemResult, parseCollectionListResult, parseCollectionPublishResult,
  parseCollectionSaveResult, parseCollectionSchemaResult, parseCollectionValues,
  type CollectionDefinition, type CollectionFieldError, type CollectionItem, type CollectionValues
} from "./collection-model.js";
import { LOCALIZATION_EDITING_OPERATIONS, type EditingLocalizationCapability } from "./editing-localization-schemas.js";
import {
  editingLocalizationCapability, editingLocalizationConflictBody, editingLocalizationOperation, editingLocalizationScope,
  EDITING_LOCALIZATION_INPUT_BYTES, EDITING_LOCALIZATION_RESULT_BYTES,
  parseEditingLocalizationInput, parseEditingLocalizationResult,
  type EditingLocalizationHostAdapter, type EditingLocalizationInput, type EditingLocalizationOperation, type EditingLocalizationOperationId,
} from "./editing-localization.js";
import { jsonBytes } from "./localization-workspace-model.js";
import { EDITING_EDITOR_SNAPSHOT_ACCEPT, parseEditingPageEditorState, parseEditingPagePresentation, type EditingPageEditorState } from "./editing-page-snapshot.js";
import { ENGLISH_PUBLICATION_STATES } from "./english-publication.js";
import { inspectPageDocument, PAGE_INSPECT_LIMITS, PageInspectError, parsePageInspectQuery, type PageInspectQuery } from "./page-inspect.js";
import { parseRevisionPage } from "./history.js";
import { parseSiteStyles } from "./site-styles.js";
import {
  SITE_STYLES_FEATURE, SITE_STYLES_OPERATION_IDS, SiteStylesEditError,
  parseEditingSiteStylesEditRequest, parseEditingSiteStylesEditResult, parseEditingSiteStylesPublishRequest,
  parseEditingSiteStylesPublishResult, parseEditingSiteStylesSnapshot, type EditingSiteStylesHostAdapter,
} from "./editing-site-styles.js";
export {
  SITE_STYLES_FEATURE, SITE_STYLES_OPERATION_IDS, SiteStylesEditError,
  type EditingSiteStylesEdit, type EditingSiteStylesEditRequest, type EditingSiteStylesEditResult,
  type EditingSiteStylesHostAdapter, type EditingSiteStylesOperationId, type EditingSiteStylesPublishRequest,
  type EditingSiteStylesPublishResult, type EditingSiteStylesUsage,
} from "./editing-site-styles.js";
import { parseSitePresentation } from "./presentation.js";
import { PAGE_PREVIEW_INTENT_HEADERS, parsePagePreviewIntent, type EditingPagePreviewIntent } from "./editing-page-preview.js";
import {
  parseEditingLivePreviewDisabled, parseEditingLivePreviewIssued, parseEditingLivePreviewSnapshot,
  parseEditingLivePreviewWriteInput, type EditingLivePreviewHostAdapter
} from "./editing-live-preview.js";
export type {
  EditingLivePreviewConflict, EditingLivePreviewDisabled, EditingLivePreviewHostAdapter,
  EditingLivePreviewIssued, EditingLivePreviewSnapshot, EditingLivePreviewWriteInput
} from "./editing-live-preview.js";

import {
  PAGE_OPERATION_ID, PAGE_OPERATION_LIMIT, PAGE_OPERATION_VERSIONS, editingOperationProblem, legacyPageApplyInputSchema, pageApplyInputSchema, pageNodesHaveNames, pageOperationUsesNodeNames,
  pageApplyResultSchema, pageCmsBindingsApplyInputSchema, pageCmsBindingsSchema, pageOperationHash, parsePageOperation, preparePageOperations, type EditingPageApplyInput, type EditingPageOperationStore,
  pageOperationWire, type PageOperationJournal, type PageOperationVersions,
} from "./editing-page-operations.js";
import type { EditorOperationBlocks } from "./editor-model.js";
import type { EditorLock } from "./editor-types.js";

export type { EditingPageApplied, EditingPageApplyInput, EditingPageApplyResult, EditingPageOperationStore, PageOperationJournal,
  EditingPageApplyConflict, PageOperationTransaction, PageOperationUnmetPrecondition, PageOperationVersions } from "./editing-page-operations.js";
export { pageOperationWire } from "./editing-page-operations.js";
export { PAGE_PREVIEW_INTENT_HEADERS, type EditingPagePreviewIntent } from "./editing-page-preview.js";

export type {
  EditingLocalizationHostAdapter, EditingLocalizationInput, EditingLocalizationOperationId, EditingLocalizationReleaseApplyInput,
  EditingLocalizationReleasePrepareInput, EditingLocalizationResult,
} from "./editing-localization.js";
export type { EditingLocalizationCapability } from "./editing-localization-schemas.js";
export { EDITING_EDITOR_SNAPSHOT_ACCEPT, type EditingPageEditorState } from "./editing-page-snapshot.js";

/** Stable errors returned by the host-neutral page editing wire contract. */
export const EDITING_API_ERRORS = Object.freeze([
  "authentication_required", "duplicate_operation", "forbidden", "host_contract_violation", "host_failure", "invalid_cursor", "invalid_request", "method_not_allowed", "node_not_found", "not_found", "result_too_large",
  "quota_exceeded", "site_publication_in_progress", "validation_failed", "version_conflict"
] as const);
export type EditingApiErrorCode = typeof EDITING_API_ERRORS[number];

export type EditingActor = {
  readonly kind: "human" | "machine";
  readonly subject: string;
  readonly delegatedBy?: string;
  /** hostの認証処理が検証した連絡先。必要な場合だけ監査用に渡す。 */
  readonly email?: string;
  /** Authentication supplies this value for operation audits. */
  readonly clientKind?: "gui" | "cli" | "api";
};
export type EditingPageTarget = {
  readonly siteId: string;
  readonly pageId: string;
  readonly locale: string;
};
/** サイトの公開が出す、未公開の変更。CMS の項目は項目ごとに公開するので含めない。 */
export type EditingPublicationChange =
  | { readonly kind: "page"; readonly target: EditingPageTarget; readonly title: string; readonly path: string;
      /** ホストが返すのは4つ。クライアントは、新しいサーバーが足した理由も文字列のまま受け取る。 */
      readonly reason: "new" | "draft" | "path" | "visibility" | (string & {}) }
  | { readonly kind: "shared"; readonly id: string; readonly label: string; readonly appliesToAllPages: true };
export type EditingPublicationChanges = { readonly version: string; readonly changes: readonly EditingPublicationChange[] };
export type EditingSitePublicationHistory = {
  readonly currentReleaseId: string | null;
  readonly releases: readonly {
    readonly releaseId: string;
    readonly createdAt: string;
    readonly actorName: string | null;
    readonly changedPaths: readonly string[] | null;
    readonly changedPathCount: number | null;
    readonly current: boolean;
  }[];
};
/** 公開操作が使った Site と URL の基点。共有 host では Site の接頭辞も含める。 */
export type EditingPublicationTarget = { readonly siteName: string; readonly publicBaseUrl: string };

export function readEditingPublicationTarget(value: unknown): EditingPublicationTarget | undefined {
  if (!value || typeof value !== "object" || !("siteName" in value) || !("publicBaseUrl" in value)) return;
  const { siteName, publicBaseUrl } = value;
  if (typeof siteName !== "string" || !siteName.trim() || siteName.length > 120 || /[\u0000-\u001f\u007f]/u.test(siteName)
    || typeof publicBaseUrl !== "string" || publicBaseUrl.length > 512) return;
  try {
    const url = new URL(publicBaseUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.href.replace(/\/$/u, "") !== publicBaseUrl) return;
    return { siteName, publicBaseUrl };
  } catch { return; }
}

export type EditingSitePublicationRollbackResult = { readonly status: "rolled_back"; readonly releaseId: string; readonly publicationTarget?: EditingPublicationTarget } | { readonly status: "conflict" } | { readonly status: "not_found" };
/** 取込（#492）だけが使う、検証 host への段階反映。通常の選択公開は selection を使う。 */
export type EditingSiteMigrationScope =
  /** 初回取り込みの検証 host に限って、公開済みの原本ページを小分けに反映する。 */
  | { readonly scope: "migration-pages"; readonly pages: readonly Pick<EditingPageTarget, "pageId" | "locale">[] }
  /** 全ページの反映後、CMS の静的 route と redirect を追加して検証 manifest を完成させる。 */
  | { readonly scope: "migration-finalize" };
export const EDITING_PUBLICATION_SHARED_IDS = Object.freeze(["public-policy", "public-domain", "site-styles", "redirects", "cms-schema"] as const);
export type EditingPublicationSharedId = typeof EDITING_PUBLICATION_SHARED_IDS[number];
export type EditingSitePublicationSelection = {
  readonly scope: "selection";
  readonly pages: readonly Pick<EditingPageTarget, "pageId" | "locale">[];
  readonly shared: readonly EditingPublicationSharedId[];
};
/** サイトの公開。scope の無い入力は、未公開の変更（ページ・スタイル・設定・転送）をまとめて公開する。CMS の項目は含めない。 */
export type EditingSitePublishInput = { readonly expectedVersion: string; readonly scope?: never }
  | ({ readonly expectedVersion: string } & EditingSitePublicationSelection)
  | ({ readonly expectedVersion: string } & EditingSiteMigrationScope);
export type EditingSitePublicationPreviewResult = {
  readonly url: string;
  readonly expiresAt: string;
  readonly affectedUrls: readonly string[];
  readonly warnings: readonly EditorReleaseWarning[];
};

/** サイトの公開を止めた入力の問題（CMS の定義の変更で移せない値など）。言語・項目・欄があれば付ける。 */
export type EditingSitePublishProblem = { readonly message: string; readonly locale?: string; readonly collectionId?: string; readonly itemId?: string; readonly fieldId?: string };
export type EditingSitePublishResult =
  | { readonly status: "released"; readonly urls: readonly string[]; readonly elapsedMs: number; readonly warnings: readonly EditorReleaseWarning[]; readonly publicationTarget?: EditingPublicationTarget }
  | { readonly status: "failed"; readonly failedUrl: string; readonly message: string }
  /** 直せば公開できる入力の問題。HTTP 422 `validation_failed` と `reason`・`problems` で返し、何も切り替えない。 */
  | { readonly status: "invalid"; readonly reason: string; readonly problems: readonly EditingSitePublishProblem[] }
  | { readonly status: "conflict" };
export type EditingAuthorizationScope = { readonly siteId: string; readonly pageId?: string; readonly locale?: string; readonly collectionId?: string; readonly itemId?: string; readonly assetProvider?: string; readonly assetId?: string;
  readonly localizationItemKey?: string; readonly localizationUnitId?: string; readonly localizationJobId?: string; readonly localizationPreviewId?: string;
  readonly sitePublicationHistory?: true; readonly livePreviewWrite?: true; readonly siteScriptsWrite?: true };
export type EditingPageSnapshot = PageOperationVersions & {
  readonly document: PageDocument;
  readonly cmsBindings?: CmsPageBindingsDocument | null;
  readonly version: string;
  /** Must belong to the same host snapshot as document and version. */
  readonly presentation?: SitePresentation;
  /** Presence declares that the snapshot includes the editor state supported by the host. */
  readonly editorState?: EditingPageEditorState;
};
export type EditingPageSaveResult = { readonly status: "saved"; readonly version: string; readonly document: PageDocument } | { readonly status: "conflict" | "invalid" };
export type EditingPageReleasePrepareResult = { readonly status: "prepared"; readonly plan: EditorReleasePlan } | { readonly status: "conflict" } | { readonly status: "publication_in_progress" };
export type EditingPagePublishResult = { readonly status: "released"; readonly operationId: string; readonly version: string; readonly document: PageDocument } | { readonly status: "conflict" } | { readonly status: "publication_in_progress" };
/** 選んだ版を新しい下書きの版にした結果。公開はしない。 */
export type EditingPageRestoreResult = { readonly status: "restored"; readonly snapshot: EditingPageSnapshot } | { readonly status: "conflict" }
  | { readonly status: "not_found" }
  /** The host refused to restore; `message` (1–400 characters) tells staff what to fix. Returned as 422 `validation_failed` with `reason`. */
  | { readonly status: "invalid"; readonly message: string };
export type EditingPageCatalog = { readonly version: string; readonly pages: readonly EditorPage[] };
export type EditingPageChange = Exclude<EditorPageChange, { action: "duplicate" }>;
export type EditingPageManagementPlan = EditorPageChangePlan & { readonly expectedVersion: string; readonly operationId: string };
export type EditingPageManagementPrepareResult = { readonly status: "prepared"; readonly plan: EditingPageManagementPlan }
  | { readonly status: "conflict" } | { readonly status: "invalid" } | { readonly status: "not_found" } | { readonly status: "duplicate" };
export type EditingPageManagementApplyInput = { readonly expectedVersion: string; readonly operationId: string; readonly confirmationToken: string; readonly change: EditingPageChange };
export type EditingPageManagementApplyResult = { readonly status: "applied"; readonly operationId: string; readonly page: EditorPage }
  | { readonly status: "conflict" } | { readonly status: "invalid" } | { readonly status: "not_found" } | { readonly status: "duplicate" };
export type EditingCmsTarget = { readonly siteId: string; readonly collectionId: string; readonly itemId: string };
export type EditingCmsPublishPlan = { readonly target: EditingCmsTarget; readonly expectedVersion: string; readonly operationId: string; readonly confirmationToken: string; readonly item: CollectionItem; readonly redirect?: boolean };
export type EditingCmsPublishPrepareResult = { readonly status: "prepared"; readonly plan: EditingCmsPublishPlan }
  | { readonly status: "conflict" } | { readonly status: "invalid"; readonly errors: readonly CollectionFieldError[] } | { readonly status: "not_found" } | { readonly status: "duplicate" };
export type EditingCmsPublishApplyResult = { readonly status: "published" | "publishing"; readonly operationId: string; readonly item: CollectionItem }
  | { readonly status: "conflict" } | { readonly status: "invalid"; readonly errors: readonly CollectionFieldError[] } | { readonly status: "not_found" } | { readonly status: "duplicate" };
export type EditingCmsOperationStatus = { readonly status: "unknown"; readonly operationId: string }
  | { readonly status: "received"; readonly operationId: string }
  | { readonly status: "completed"; readonly operationId: string; readonly httpStatus: number; readonly result: unknown };
export type EditingPageReleaseSetItem = {
  readonly target: EditingPageTarget;
  readonly expectedVersion: string;
  readonly componentsVersion?: string;
  readonly presentationVersion?: string;
};
export type EditingPageReleaseSetPlan = {
  readonly siteId: string;
  readonly operationId: string;
  readonly confirmationToken: string;
  readonly domain: string;
  readonly items: readonly EditingPageReleaseSetItem[];
};
export type EditingPageReleaseSetPrepareResult = { readonly status: "prepared"; readonly plan: EditingPageReleaseSetPlan }
  | { readonly status: "conflict" } | { readonly status: "invalid" } | { readonly status: "not_found" } | { readonly status: "duplicate" }
  | { readonly status: "publication_in_progress" };
export type EditingPageReleaseSetItemResult = { readonly target: EditingPageTarget; readonly status: "released"; readonly version: string }
  | { readonly target: EditingPageTarget; readonly status: "conflict" | "pending" };
export type EditingPageReleaseSetApplyResult = { readonly status: "completed" | "publishing"; readonly operationId: string; readonly items: readonly EditingPageReleaseSetItemResult[] }
  | { readonly status: "conflict" } | { readonly status: "invalid" } | { readonly status: "not_found" } | { readonly status: "duplicate" }
  | { readonly status: "publication_in_progress" };
export type EditingPageReleaseSetStatus = EditingCmsOperationStatus;
export type PageEditingValidationContext = { readonly blocks?: EditorOperationBlocks; readonly components?: ComponentLibrary; readonly siteStyles?: SiteStyles; readonly locks?: readonly EditorLock[]; readonly cmsSchema?: CmsSchema; readonly cmsPagePath?: string };

export type JsonSchema = boolean | {
  readonly $ref?: string;
  readonly $defs?: Readonly<Record<string, JsonSchema>>;
  readonly type?: string;
  readonly const?: string | number | boolean | null;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly items?: JsonSchema;
  readonly enum?: readonly string[];
  readonly required?: readonly string[];
  readonly additionalProperties?: JsonSchema;
  readonly propertyNames?: JsonSchema;
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly pattern?: string;
  readonly uniqueItems?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly maxItems?: number;
  readonly minItems?: number;
  readonly oneOf?: readonly JsonSchema[];
};
type EditingOperationDefinitionShape = {
  readonly id: string;
  readonly capability: "pages.read" | "pages.history.read" | "pages.edit" | "pages.publish" | "site.settings.read" | "site.settings.write" | "cms.read" | "cms.edit" | "cms.publish"
    | "assets.read" | "assets.edit" | "assets.upload" | "assets.delete" | EditingLocalizationCapability;
  readonly capabilityByInput?: { readonly field: "action" | "operation"; readonly values: Readonly<Record<string, EditingLocalizationCapability>> };
  readonly method: "GET" | "PUT" | "POST";
  readonly path: string;
  readonly inputSchema: JsonSchema;
  readonly resultSchema: JsonSchema;
  readonly errors: readonly EditingApiErrorCode[];
};
export type PageEditingApiOptions = {
  readonly basePath?: string;
  /** @internal Server-side limit for pages.save and pages.apply requests. */
  readonly maxPageBodyBytes?: number;
  /** @internal The adapter verifies immutable sources and stores only documents validated on save. */
  readonly trustedPageStorage?: boolean;
};
const documentSchema: JsonSchema = Object.freeze({
  type: "object", required: Object.freeze(["schemaVersion", "siteId", "pageId", "locale", "revision", "title", "tokens", "body"]),
  additionalProperties: false,
  properties: Object.freeze({
    schemaVersion: Object.freeze({ const: 1 }), siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }),
    locale: Object.freeze({ type: "string" }), revision: Object.freeze({ type: "number", minimum: 1 }), title: Object.freeze({ type: "string" }),
    meta: Object.freeze({ type: "object" }), tokens: Object.freeze({ type: "object" }), textStyles: Object.freeze({ type: "object" }), keyframes: Object.freeze({ type: "object" }),
    body: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) })
  })
});
const versionSchema: JsonSchema = Object.freeze({ type: "string", minLength: 1 });
const revisionOperationSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["type"]), additionalProperties: false, properties: Object.freeze({
  type: Object.freeze({ type: "string", enum: Object.freeze(["text", "attribute", "booleanAttribute", "formChoices", "formCompletionPage", "icon", "tag", "prop", "style", "resize", "styles", "styleRange", "token", "tokenReplace", "textStyle", "keyframes", "nodeTextStyle", "state", "appear", "motionPreset", "hidden", "title", "add", "addMany", "replaceChildren", "image", "video", "embedSource", "embedTitle", "loopBox", "background", "replaceAsset", "duplicate", "remove", "move", "instanceProp", "detach", "slotStyle", "richTextStyle", "restore", "meta"]) }),
  targetId: Object.freeze({ type: "string", minLength: 1, maxLength: 80 }), targetType: Object.freeze({ type: "string", enum: Object.freeze(["element", "component", "instance", "page"]) }),
  targetTag: Object.freeze({ type: "string", pattern: "^[a-z][a-z0-9-]{0,31}$" }), field: Object.freeze({ type: "string", pattern: "^[A-Za-z][A-Za-z0-9_.-]{0,79}$" })
}) });
const revisionEntrySchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["id", "revision", "kind", "createdAt"]), additionalProperties: false, properties: Object.freeze({
  id: Object.freeze({ type: "string", minLength: 1, maxLength: 200 }), revision: Object.freeze({ type: "integer", minimum: 1 }),
  kind: Object.freeze({ type: "string", enum: Object.freeze(["draft", "autosave", "snapshot", "publish", "rollback"]) }), createdAt: Object.freeze({ type: "string", minLength: 1, maxLength: 40 }),
  actor: Object.freeze({ type: "string", maxLength: 120 }), actorKind: Object.freeze({ type: "string", enum: Object.freeze(["human", "machine"]) }),
  delegatedBy: Object.freeze({ type: "string", maxLength: 120 }), label: Object.freeze({ type: "string", maxLength: 120 }),
  operations: Object.freeze({ type: "array", maxItems: 20, items: revisionOperationSchema }), omittedOperations: Object.freeze({ type: "integer", minimum: 0, maximum: 500 }),
  snapshotAvailable: Object.freeze({ type: "boolean" })
}) });
const revisionPageSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["entries"]), additionalProperties: false, properties: Object.freeze({
  entries: Object.freeze({ type: "array", maxItems: 100, items: revisionEntrySchema }), next: Object.freeze({ type: "string", maxLength: 500 })
}) });
const historyReadResultSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["document"]), additionalProperties: false, properties: Object.freeze({
  document: documentSchema, siteStyles: Object.freeze({ type: "object", additionalProperties: true }), presentation: Object.freeze({ type: "object", additionalProperties: true })
}) });
const presentationSchema: JsonSchema = Object.freeze({
  type: "object", required: Object.freeze(["schemaVersion", "siteId", "locale", "version", "reset", "tokens", "fonts", "shared"]), additionalProperties: false,
  properties: Object.freeze({
    schemaVersion: Object.freeze({ const: 1 }), siteId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }),
    version: versionSchema, reset: Object.freeze({ const: "neutral-v1" }), tokens: Object.freeze({ type: "object" }), layout: Object.freeze({ type: "object" }),
    fonts: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }),
    shared: Object.freeze({ type: "object", required: Object.freeze(["header", "footer"]), additionalProperties: false, properties: Object.freeze({ header: documentSchema, footer: documentSchema }) }),
    overlays: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }), hostViews: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }),
    links: Object.freeze({ type: "object" })
  })
});
const editorStateSchema: JsonSchema = Object.freeze({
  type: "object", additionalProperties: false, properties: Object.freeze({
    readOnly: Object.freeze({ type: "object", required: Object.freeze(["reason"]), additionalProperties: false,
      properties: Object.freeze({ reason: Object.freeze({ type: "string" }), editUrl: Object.freeze({ type: "string" }), editLabel: Object.freeze({ type: "string" }) }) }),
    englishPublication: Object.freeze({ type: "object", required: Object.freeze(["state", "retryable"]), additionalProperties: false,
      properties: Object.freeze({ state: Object.freeze({ enum: ENGLISH_PUBLICATION_STATES }), retryable: Object.freeze({ type: "boolean" }), updatedAt: Object.freeze({ type: "string" }) }) }),
    releases: Object.freeze({ type: "array", items: Object.freeze({ type: "object", required: Object.freeze(["revision", "label"]), additionalProperties: false,
      properties: Object.freeze({ revision: Object.freeze({ type: "integer", minimum: 1 }), label: Object.freeze({ type: "string" }) }) }) })
  })
});
const inspectInputSchema: JsonSchema = Object.freeze({ oneOf: Object.freeze([
  Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale", "view"]), additionalProperties: false, properties: Object.freeze({
    siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }),
    view: Object.freeze({ const: "outline" }), node: Object.freeze({ type: "string", maxLength: 80 }), depth: Object.freeze({ type: "integer", minimum: 0, maximum: 10 }),
    limit: Object.freeze({ type: "integer", minimum: 1, maximum: PAGE_INSPECT_LIMITS.maxItems }), cursor: Object.freeze({ type: "string", maxLength: PAGE_INSPECT_LIMITS.maxCursorLength })
  }) }),
  Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale", "view"]), additionalProperties: false, properties: Object.freeze({
    siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }),
    view: Object.freeze({ const: "find" }), text: Object.freeze({ type: "string", minLength: 1, maxLength: 200 }), name: Object.freeze({ type: "string", minLength: 1, maxLength: 120 }),
    tag: Object.freeze({ type: "string", enum: Object.freeze(["div", "section", "article", "header", "footer", "main", "nav", "aside", "h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "a", "img", "picture", "source", "video", "ul", "ol", "li", "dl", "dt", "dd", "strong", "em", "b", "i", "small", "blockquote", "figure", "figcaption", "br", "hr", "time", "details", "summary", "form", "label", "input", "textarea", "select", "option", "button", "fieldset", "legend", "table", "caption", "colgroup", "col", "thead", "tbody", "tfoot", "tr", "th", "td", "svg", "g", "path", "circle", "ellipse", "line", "polyline", "polygon", "rect"]) }),
    style: Object.freeze({ type: "string", pattern: "^[A-Za-z][A-Za-z0-9]*=.{1,200}$", maxLength: 240 }), usesToken: Object.freeze({ type: "string", maxLength: 80 }),
    block: Object.freeze({ type: "string", maxLength: 80 }), node: Object.freeze({ type: "string", maxLength: 80 }),
    limit: Object.freeze({ type: "integer", minimum: 1, maximum: PAGE_INSPECT_LIMITS.maxItems }), cursor: Object.freeze({ type: "string", maxLength: PAGE_INSPECT_LIMITS.maxCursorLength })
  }) }),
  ...(["subtree", "effectiveStyle"] as const).map((view) => Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale", "view", "node"]), additionalProperties: false,
    properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }),
      view: Object.freeze({ const: view }), node: Object.freeze({ type: "string", minLength: 1, maxLength: 80 }),
      ...(view === "subtree" ? { limit: Object.freeze({ type: "integer", minimum: 1, maximum: PAGE_INSPECT_LIMITS.maxItems }), cursor: Object.freeze({ type: "string", maxLength: PAGE_INSPECT_LIMITS.maxCursorLength }) } : {}) }) }))
]) });
const inspectNodeSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["id"]), additionalProperties: true, properties: Object.freeze({
  id: Object.freeze({ type: "string" }), type: Object.freeze({ type: "string" }), name: Object.freeze({ type: "string" }), tag: Object.freeze({ type: "string" }),
  text: Object.freeze({ type: "string", maxLength: PAGE_INSPECT_LIMITS.excerptLength }), ancestors: Object.freeze({ type: "array", items: Object.freeze({ type: "string" }) }),
  overrides: Object.freeze({ type: "integer", minimum: 0 }), tokens: Object.freeze({ type: "array", items: Object.freeze({ type: "string" }) })
}) });
const inspectPathNodeSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["path", "node"]), additionalProperties: false, properties: Object.freeze({
  path: Object.freeze({ type: "array", items: Object.freeze({ type: "integer", minimum: 0 }) }),
  node: Object.freeze({ type: "object", additionalProperties: true })
}) });
const inspectResultSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["view"]), additionalProperties: false, properties: Object.freeze({
  view: Object.freeze({ type: "string", enum: Object.freeze(["outline", "find", "subtree", "effectiveStyle"]) }), version: versionSchema,
  componentsVersion: versionSchema, presentationVersion: versionSchema, complete: Object.freeze({ type: "boolean" }), format: Object.freeze({ type: "string", const: "path-nodes" }),
  nodeId: Object.freeze({ type: "string" }), subtree: Object.freeze({ type: "object" }), style: Object.freeze({ type: "object" }),
  definitions: Object.freeze({ type: "object", additionalProperties: true }), items: Object.freeze({ type: "array", maxItems: PAGE_INSPECT_LIMITS.maxItems, items: Object.freeze({ oneOf: Object.freeze([inspectNodeSchema, inspectPathNodeSchema]) }) }),
  nextCursor: Object.freeze({ type: "string", maxLength: PAGE_INSPECT_LIMITS.maxCursorLength })
}) });
const breakpointNameSchema: JsonSchema = Object.freeze({ type: "string", enum: Object.freeze(["Mini", "Mobile", "Tablet", "Small", "PC"]) });
const breakpointSettingsSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["base", "breakpoints"]), additionalProperties: false,
  properties: Object.freeze({
    base: Object.freeze({ type: "object", required: Object.freeze(["name", "previewWidth"]), additionalProperties: false,
      properties: Object.freeze({ name: breakpointNameSchema, previewWidth: Object.freeze({ type: "integer", minimum: 320, maximum: 1920 }) }) }),
    breakpoints: Object.freeze({ type: "array", maxItems: 4, items: Object.freeze({ type: "object", required: Object.freeze(["name", "minWidth", "previewWidth"]), additionalProperties: false,
      properties: Object.freeze({ name: breakpointNameSchema, minWidth: Object.freeze({ type: "integer", minimum: 320, maximum: 1920 }), previewWidth: Object.freeze({ type: "integer", minimum: 320, maximum: 1920 }) }) }) })
  })
});
const pageTargetSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale"]), additionalProperties: false,
  properties: Object.freeze({ siteId: Object.freeze({ type: "string", minLength: 1, maxLength: 80 }), pageId: Object.freeze({ type: "string", minLength: 1, maxLength: 80 }), locale: Object.freeze({ type: "string", minLength: 2, maxLength: 40 }) }) });
const pageChangeSchema: JsonSchema = Object.freeze({ oneOf: Object.freeze([
  Object.freeze({ type: "object", required: Object.freeze(["action", "siteId", "locale", "title", "path"]), additionalProperties: false,
    properties: Object.freeze({ action: Object.freeze({ const: "create" }), siteId: Object.freeze({ type: "string", minLength: 1, maxLength: 80 }), locale: Object.freeze({ type: "string", minLength: 2, maxLength: 40 }), title: Object.freeze({ type: "string", minLength: 1, maxLength: 200 }), path: Object.freeze({ type: "string", minLength: 1, maxLength: 300 }) }) }),
  Object.freeze({ type: "object", required: Object.freeze(["action", "target", "title", "path"]), additionalProperties: false,
    properties: Object.freeze({ action: Object.freeze({ const: "update" }), target: pageTargetSchema, title: Object.freeze({ type: "string", minLength: 1, maxLength: 200 }), path: Object.freeze({ type: "string", minLength: 1, maxLength: 300 }) }) }),
  Object.freeze({ type: "object", required: Object.freeze(["action", "target", "visibility"]), additionalProperties: false,
    properties: Object.freeze({ action: Object.freeze({ const: "visibility" }), target: pageTargetSchema, visibility: Object.freeze({ type: "string", enum: Object.freeze(["public", "private"]) }) }) }),
  Object.freeze({ type: "object", required: Object.freeze(["action", "target"]), additionalProperties: false,
    properties: Object.freeze({ action: Object.freeze({ const: "delete" }), target: pageTargetSchema }) })
]) });
const pageCatalogItemSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale", "title"]), additionalProperties: false,
  properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }), title: Object.freeze({ type: "string" }),
    path: Object.freeze({ type: "string" }), kind: Object.freeze({ type: "string", enum: Object.freeze(["page", "template", "shared"]) }),
    visibility: Object.freeze({ type: "string", enum: Object.freeze(["public", "private"]) }), published: Object.freeze({ type: "boolean" }),
    translationStatus: Object.freeze({ type: "string", enum: Object.freeze(["untranslated", "available", "source-newer"]) }) }) });
const pageChangeImpactSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["linkedFrom", "navigation", "notes"]), additionalProperties: false,
  properties: Object.freeze({ before: Object.freeze({ type: "string" }), after: Object.freeze({ type: "string" }),
    redirect: Object.freeze({ type: "object", required: Object.freeze(["from", "to"]), additionalProperties: false,
      properties: Object.freeze({ from: Object.freeze({ type: "string" }), to: Object.freeze({ type: "string" }), status: Object.freeze({ type: "integer", minimum: 300, maximum: 399 }) }) }),
    linkedFrom: Object.freeze({ type: "array", maxItems: 500, items: Object.freeze({ type: "object", required: Object.freeze(["pageId", "locale", "title", "count"]), additionalProperties: false,
      properties: Object.freeze({ pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }), title: Object.freeze({ type: "string" }), count: Object.freeze({ type: "integer", minimum: 0 }) }) }) }),
    navigation: Object.freeze({ type: "array", maxItems: 100, items: Object.freeze({ type: "string" }) }), notes: Object.freeze({ type: "array", maxItems: 100, items: Object.freeze({ type: "string" }) }) }) });
const pageManagementPlanSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["expectedVersion", "operationId", "change", "confirmationToken", "domain", "impact"]), additionalProperties: false,
  properties: Object.freeze({ expectedVersion: versionSchema, operationId: Object.freeze({ type: "string", minLength: 36, maxLength: 36 }), change: pageChangeSchema,
    confirmationToken: versionSchema, domain: Object.freeze({ type: "string" }), impact: pageChangeImpactSchema }) });
const pageChangePlanPageSchema: JsonSchema = pageCatalogItemSchema;
const cmsCollectionSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["id", "label", "addLabel", "ordering", "pathPrefix", "titleField", "slugField", "imageField", "subtitleField", "capabilities", "fields"]), additionalProperties: false,
  properties: Object.freeze({ id: Object.freeze({ type: "string" }), label: Object.freeze({ type: "string" }), addLabel: Object.freeze({ type: "string" }), icon: Object.freeze({ type: "string", enum: Object.freeze(["document", "people", "person", "tag"]) }),
    ordering: Object.freeze({ type: "string", enum: Object.freeze(["publishedAt", "manual"]) }), pathPrefix: Object.freeze({ oneOf: Object.freeze([{ type: "string" }, { const: null }]) }),
    pathField: Object.freeze({ oneOf: Object.freeze([{ type: "string" }, { const: null }]) }),
    titleField: Object.freeze({ type: "string" }), slugField: Object.freeze({ oneOf: Object.freeze([{ type: "string" }, { const: null }]) }),
    imageField: Object.freeze({ oneOf: Object.freeze([{ type: "string" }, { const: null }]) }), subtitleField: Object.freeze({ oneOf: Object.freeze([{ type: "string" }, { const: null }]) }),
    capabilities: Object.freeze({ type: "object", additionalProperties: true }), fields: Object.freeze({ type: "array", maxItems: 100, items: Object.freeze({ type: "object", additionalProperties: true }) }) }) });
const cmsItemSummarySchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["id", "title", "subtitle", "imageUrl", "path", "status", "publishedAt", "updatedAt", "updatedBy", "scheduledAt", "publishFailed", "order"]), additionalProperties: false,
  properties: Object.freeze({ id: Object.freeze({ type: "string" }), title: Object.freeze({ type: "string" }), subtitle: Object.freeze({ oneOf: Object.freeze([{ type: "string" }, { const: null }]) }),
    imageUrl: Object.freeze({ oneOf: Object.freeze([{ type: "string" }, { const: null }]) }), path: Object.freeze({ oneOf: Object.freeze([{ type: "string" }, { const: null }]) }),
    status: Object.freeze({ type: "string", enum: Object.freeze(["draft", "published", "changed", "publishing", "scheduled"]) }),
    publishedAt: Object.freeze({ oneOf: Object.freeze([{ type: "string" }, { const: null }]) }), updatedAt: Object.freeze({ oneOf: Object.freeze([{ type: "string" }, { const: null }]) }),
    updatedBy: Object.freeze({ oneOf: Object.freeze([{ type: "string" }, { const: null }]) }), scheduledAt: Object.freeze({ oneOf: Object.freeze([{ type: "string" }, { const: null }]) }),
    publishFailed: Object.freeze({ type: "boolean" }), order: Object.freeze({ oneOf: Object.freeze([{ type: "number" }, { const: null }]) }) }) });
const cmsItemSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["id", "title", "subtitle", "imageUrl", "path", "status", "publishedAt", "updatedAt", "updatedBy", "scheduledAt", "publishFailed", "order", "version", "values"]), additionalProperties: false,
  properties: Object.freeze({ ...cmsItemSummarySchema.properties, version: versionSchema, values: Object.freeze({ type: "object", additionalProperties: true }),
    // 自動翻訳のあるホストだけが付ける、項目の「英語も自動で訳して公開する」（#909）。
    autoTranslate: Object.freeze({ type: "boolean" }) }) });
const cmsItemIdSchema: JsonSchema = Object.freeze({ type: "string", minLength: 1, maxLength: 128 });
const cmsCollectionIdSchema: JsonSchema = Object.freeze({ type: "string", minLength: 1, maxLength: 80 });
const operationIdSchema: JsonSchema = Object.freeze({ type: "string", minLength: 36, maxLength: 36 });
const livePreviewVersionSchema = Object.freeze({ type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const livePreviewWriteSchema = Object.freeze({
  type: "object", required: Object.freeze(["expectedVersion"]), additionalProperties: false,
  properties: Object.freeze({ expectedVersion: livePreviewVersionSchema })
});
const livePreviewUrlSchema = Object.freeze({ type: "string", maxLength: 2048, format: "uri" });
const livePreviewIssuedAtSchema = Object.freeze({ type: "string", maxLength: 40, format: "date-time" });
const livePreviewIssuedBySchema = Object.freeze({ type: "string", minLength: 1, maxLength: 256 });
const withNull = (schema: JsonSchema) => Object.freeze({ oneOf: Object.freeze([schema, Object.freeze({ type: "null" })]) });
const livePreviewErrors = Object.freeze([
  "authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"
] as const);
const livePreviewWriteErrors = Object.freeze([...livePreviewErrors, "version_conflict"] as const);
const siteStylesSchema: JsonSchema = Object.freeze({ type: "object", additionalProperties: false, properties: Object.freeze({
  tokens: Object.freeze({ type: "object", additionalProperties: Object.freeze({ type: "object", additionalProperties: true }) }),
  textStyles: Object.freeze({ type: "object", additionalProperties: Object.freeze({ type: "object", additionalProperties: true }) }),
  keyframes: Object.freeze({ type: "object", additionalProperties: Object.freeze({ type: "object", additionalProperties: true }) }),
  frame: Object.freeze({ type: "object", additionalProperties: Object.freeze({ type: "object", additionalProperties: true }) }),
  fonts: Object.freeze({ type: "array", items: Object.freeze({ type: "object", additionalProperties: true }) })
}) });
const componentLibrarySchema: JsonSchema = Object.freeze({ type: "object",
  required: Object.freeze(["schemaVersion", "siteId", "revision", "tokens", "components"]), additionalProperties: false,
  properties: Object.freeze({ schemaVersion: Object.freeze({ const: 1 }), siteId: Object.freeze({ type: "string" }),
    revision: Object.freeze({ type: "integer", minimum: 1 }), tokens: Object.freeze({ type: "object", additionalProperties: true }),
    components: Object.freeze({ type: "array", items: Object.freeze({ type: "object", additionalProperties: true }) }) }) });
const siteStylesVersionProperties = Object.freeze({ version: versionSchema, styles: siteStylesSchema, componentLibrary: componentLibrarySchema });
const siteStylesVersionSchema = Object.freeze({ type: "object", required: Object.freeze(["version", "styles"]),
  additionalProperties: false, properties: siteStylesVersionProperties });
const siteStylesSnapshotSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["draft", "published"]), additionalProperties: false,
  properties: Object.freeze({ draft: siteStylesVersionSchema, published: siteStylesVersionSchema }) });
const siteStylesEditSchema: JsonSchema = Object.freeze({ oneOf: Object.freeze([
  Object.freeze({ type: "object", required: Object.freeze(["type", "styleKind", "name", "value"]), additionalProperties: false,
    properties: Object.freeze({ type: Object.freeze({ const: "set" }), styleKind: Object.freeze({ type: "string", enum: Object.freeze(["token", "textStyle"]) }), name: Object.freeze({ type: "string" }), value: Object.freeze({ type: "object", additionalProperties: true }) }) }),
  Object.freeze({ type: "object", required: Object.freeze(["type", "styleKind", "name"]), additionalProperties: false,
    properties: Object.freeze({ type: Object.freeze({ const: "delete" }), styleKind: Object.freeze({ type: "string", enum: Object.freeze(["token", "textStyle"]) }), name: Object.freeze({ type: "string" }) }) }),
  Object.freeze({ type: "object", required: Object.freeze(["type", "styleKind", "from", "to"]), additionalProperties: false,
    properties: Object.freeze({ type: Object.freeze({ const: "rename" }), styleKind: Object.freeze({ type: "string", enum: Object.freeze(["token", "textStyle"]) }), from: Object.freeze({ type: "string" }), to: Object.freeze({ type: "string" }) }) }),
  Object.freeze({ type: "object", required: Object.freeze(["type", "locale", "value"]), additionalProperties: false,
    properties: Object.freeze({ type: Object.freeze({ const: "frame" }), locale: Object.freeze({ type: "string" }),
      value: Object.freeze({ oneOf: Object.freeze([{ type: "object", additionalProperties: true }, { type: "null" }]) }) }) }),
  Object.freeze({ type: "object", required: Object.freeze(["type", "value"]), additionalProperties: false,
    properties: Object.freeze({ type: Object.freeze({ const: "fonts" }),
      value: Object.freeze({ type: "array", items: Object.freeze({ type: "object", additionalProperties: true }) }) }) }),
  Object.freeze({ type: "object", required: Object.freeze(["type", "value"]), additionalProperties: false,
    properties: Object.freeze({ type: Object.freeze({ const: "componentLibrary" }), value: componentLibrarySchema }) })
]) });
const siteStylesUsageSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["kind", "id"]), additionalProperties: false,
  properties: Object.freeze({ kind: Object.freeze({ type: "string", enum: Object.freeze(["page", "locale", "component", "presentation", "shared", "template", "siteStyle"]) }),
    id: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }), path: Object.freeze({ type: "string" }) }) });
const cmsPublishPlanSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["target", "expectedVersion", "operationId", "confirmationToken", "item"]), additionalProperties: false,
  properties: Object.freeze({ target: Object.freeze({ type: "object", required: Object.freeze(["siteId", "collectionId", "itemId"]), additionalProperties: false,
    properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), collectionId: cmsCollectionIdSchema, itemId: cmsItemIdSchema }) }), expectedVersion: versionSchema,
    operationId: operationIdSchema, confirmationToken: versionSchema, item: cmsItemSchema, redirect: Object.freeze({ type: "boolean" }) }) });
const releaseRequestProperties = Object.freeze({
  siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }), expectedVersion: versionSchema,
  action: Object.freeze({ type: "string", enum: Object.freeze(["publish", "rollback"]) }), revision: Object.freeze({ type: "number", minimum: 1 }),
  componentsVersion: versionSchema, presentationVersion: versionSchema
});
const releasePlanSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["target", "expectedVersion", "action", "confirmationToken", "domain", "changes"]), additionalProperties: false,
  properties: Object.freeze({
    target: Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }) }) }),
    expectedVersion: versionSchema, action: Object.freeze({ type: "string", enum: Object.freeze(["publish", "rollback"]) }), revision: Object.freeze({ type: "number", minimum: 1 }),
    componentsVersion: versionSchema, presentationVersion: versionSchema, confirmationToken: versionSchema, domain: Object.freeze({ type: "string" }),
    changes: Object.freeze({ type: "array", items: Object.freeze({ type: "object", required: Object.freeze(["path", "before", "after"]), additionalProperties: false,
      properties: Object.freeze({ path: Object.freeze({ type: "string" }), before: Object.freeze({ type: "string" }), after: Object.freeze({ type: "string" }) }) }) }),
    url: Object.freeze({ type: "string" }), affected: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) })
  })
});

const pageReleaseSetItemSchema: JsonSchema = Object.freeze({
  type: "object", required: Object.freeze(["target", "expectedVersion"]), additionalProperties: false,
  properties: Object.freeze({ target: pageTargetSchema, expectedVersion: versionSchema, componentsVersion: versionSchema, presentationVersion: versionSchema })
});
const pageReleaseSetItemsSchema: JsonSchema = Object.freeze({ type: "array", minItems: 1, maxItems: 50, items: pageReleaseSetItemSchema });
const pageReleaseSetPlanSchema: JsonSchema = Object.freeze({
  type: "object", required: Object.freeze(["siteId", "operationId", "confirmationToken", "domain", "items"]), additionalProperties: false,
  properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), operationId: operationIdSchema, confirmationToken: versionSchema,
    domain: Object.freeze({ type: "string" }), items: pageReleaseSetItemsSchema })
});
const pageReleaseSetItemResultSchema: JsonSchema = Object.freeze({ oneOf: Object.freeze([
  Object.freeze({ type: "object", required: Object.freeze(["target", "status", "version"]), additionalProperties: false,
    properties: Object.freeze({ target: pageTargetSchema, status: Object.freeze({ const: "released" }), version: versionSchema }) }),
  ...(["conflict", "pending"] as const).map((status) => Object.freeze({ type: "object", required: Object.freeze(["target", "status"]), additionalProperties: false,
    properties: Object.freeze({ target: pageTargetSchema, status: Object.freeze({ const: status }) }) }))
]) });
const pageReleaseSetResultSchema: JsonSchema = Object.freeze({
  type: "object", required: Object.freeze(["status", "operationId", "items"]), additionalProperties: false,
  properties: Object.freeze({ status: Object.freeze({ type: "string", enum: Object.freeze(["completed", "publishing"]) }), operationId: operationIdSchema,
    items: Object.freeze({ type: "array", minItems: 1, maxItems: 50, items: pageReleaseSetItemResultSchema }) })
});
const pageReleaseSetStatusSchema: JsonSchema = Object.freeze({
  type: "object", required: Object.freeze(["status", "operationId"]), additionalProperties: false,
  properties: Object.freeze({ status: Object.freeze({ type: "string", enum: Object.freeze(["unknown", "received", "completed"]) }), operationId: operationIdSchema,
    httpStatus: Object.freeze({ type: "integer", minimum: 100, maximum: 599 }), result: Object.freeze({ type: "object", additionalProperties: true }) })
});
const publicationChangeSchema: JsonSchema = Object.freeze({ oneOf: Object.freeze([
  Object.freeze({ type: "object", required: Object.freeze(["kind", "target", "title", "path", "reason"]), additionalProperties: false,
    properties: Object.freeze({ kind: Object.freeze({ const: "page" }), target: pageTargetSchema, title: Object.freeze({ type: "string", maxLength: 500 }),
      path: Object.freeze({ type: "string", maxLength: 512 }), reason: Object.freeze({ type: "string", enum: Object.freeze(["new", "draft", "path", "visibility"]) }) }) }),
  Object.freeze({ type: "object", required: Object.freeze(["kind", "id", "label", "appliesToAllPages"]), additionalProperties: false,
    properties: Object.freeze({ kind: Object.freeze({ const: "shared" }), id: Object.freeze({ type: "string", maxLength: 80 }),
      label: Object.freeze({ type: "string", maxLength: 200 }), appliesToAllPages: Object.freeze({ const: true }) }) })
]) });
const publicationChangesSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["version", "changes"]), additionalProperties: false,
  properties: Object.freeze({ version: versionSchema, changes: Object.freeze({ type: "array", maxItems: 1003, items: publicationChangeSchema }) }) });
const publicationHistoryEntrySchema: JsonSchema = Object.freeze({
  type: "object", additionalProperties: true,
  required: Object.freeze(["releaseId", "createdAt", "actorName", "changedPaths", "changedPathCount", "current"]),
  properties: Object.freeze({
    releaseId: versionSchema,
    createdAt: Object.freeze({ type: "string", maxLength: 40 }),
    actorName: Object.freeze({ oneOf: Object.freeze([Object.freeze({ type: "string", maxLength: 130 }), Object.freeze({ type: "null" })]) }),
    changedPaths: Object.freeze({ oneOf: Object.freeze([
      Object.freeze({ type: "array", maxItems: 100, items: Object.freeze({ type: "string", maxLength: 512 }) }), Object.freeze({ type: "null" })
    ]) }),
    changedPathCount: Object.freeze({ oneOf: Object.freeze([Object.freeze({ type: "integer", minimum: 0 }), Object.freeze({ type: "null" })]) }),
    current: Object.freeze({ type: "boolean" })
  })
});
const publicationHistorySchema: JsonSchema = Object.freeze({
  type: "object", required: Object.freeze(["currentReleaseId", "releases"]), additionalProperties: true,
  properties: Object.freeze({
    currentReleaseId: Object.freeze({ oneOf: Object.freeze([versionSchema, Object.freeze({ type: "null" })]) }),
    releases: Object.freeze({ type: "array", maxItems: 50, items: publicationHistoryEntrySchema })
  })
});
const publicationRollbackResultSchema: JsonSchema = Object.freeze({ type: "object", additionalProperties: true,
  required: Object.freeze(["status", "releaseId"]), properties: Object.freeze({ status: Object.freeze({ const: "rolled_back" }), releaseId: versionSchema }) });
const sitePublishResultSchema: JsonSchema = Object.freeze({ oneOf: Object.freeze([
  Object.freeze({ type: "object", required: Object.freeze(["status", "urls", "elapsedMs", "warnings"]), additionalProperties: false,
    properties: Object.freeze({ status: Object.freeze({ const: "released" }), urls: Object.freeze({ type: "array", maxItems: 1000, items: Object.freeze({ type: "string", format: "uri", maxLength: 2048 }) }),
      elapsedMs: Object.freeze({ type: "integer", minimum: 0, maximum: 600_000 }), warnings: Object.freeze({ type: "array", maxItems: 100, items: Object.freeze({ type: "object", required: Object.freeze(["code", "message"]), additionalProperties: false,
        properties: Object.freeze({ code: Object.freeze({ type: "string", enum: EDITOR_RELEASE_WARNING_CODES }), message: Object.freeze({ type: "string", maxLength: 1000 }) }) }) }) }) }),
  Object.freeze({ type: "object", required: Object.freeze(["status", "failedUrl", "message"]), additionalProperties: false,
    properties: Object.freeze({ status: Object.freeze({ const: "failed" }), failedUrl: Object.freeze({ type: "string", maxLength: 512 }), message: Object.freeze({ type: "string", maxLength: 1000 }) }) })
]) });
const publicationSelectionProperties = Object.freeze({
  siteId: Object.freeze({ type: "string" }), expectedVersion: versionSchema, scope: Object.freeze({ const: "selection" }),
  pages: Object.freeze({ type: "array", maxItems: 500, items: Object.freeze({ type: "object", required: Object.freeze(["pageId", "locale"]), additionalProperties: false,
    properties: Object.freeze({ pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }) }) }) }),
  shared: Object.freeze({ type: "array", maxItems: EDITING_PUBLICATION_SHARED_IDS.length,
    items: Object.freeze({ type: "string", enum: EDITING_PUBLICATION_SHARED_IDS }) })
});
const publicationPreviewResultSchema: JsonSchema = Object.freeze({ type: "object", required: Object.freeze(["url", "expiresAt", "affectedUrls", "warnings"]), additionalProperties: false,
  properties: Object.freeze({ url: Object.freeze({ type: "string", format: "uri", maxLength: 2048 }), expiresAt: Object.freeze({ type: "string", maxLength: 40 }),
    affectedUrls: Object.freeze({ type: "array", maxItems: 1000, items: Object.freeze({ type: "string", format: "uri", maxLength: 2048 }) }),
    warnings: Object.freeze({ type: "array", maxItems: 100, items: Object.freeze({ type: "object", required: Object.freeze(["code", "message"]), additionalProperties: false,
      properties: Object.freeze({ code: Object.freeze({ type: "string", enum: EDITOR_RELEASE_WARNING_CODES }), message: Object.freeze({ type: "string", maxLength: 1000 }) }) }) }) }) });

/** Canonical resource operations for hosts to expose to GUI and machine clients. */
export const EDITING_OPERATIONS = Object.freeze([
  Object.freeze({
    id: "pages.inspect", capability: "pages.read", method: "GET", path: "/sites/{siteId}/operations/pages.inspect/{pageId}?locale={locale}&view={view}&node={node}&depth={depth}&text={text}&name={name}&tag={tag}&style={style}&usesToken={usesToken}&block={block}&limit={limit}&cursor={cursor}",
    inputSchema: inspectInputSchema, resultSchema: inspectResultSchema,
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_cursor", "invalid_request", "method_not_allowed", "node_not_found", "not_found", "result_too_large"] as const)
  }),
  Object.freeze({
    id: "pages.read", capability: "pages.read", method: "GET", path: "/sites/{siteId}/operations/pages.read/{pageId}?locale={locale}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["document", "version"]), additionalProperties: false,
      properties: Object.freeze({ document: documentSchema, version: versionSchema, componentsVersion: versionSchema, presentationVersion: versionSchema,
        presentation: presentationSchema, editorState: editorStateSchema }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const)
  }),
  Object.freeze({
    id: "pages.history", capability: "pages.history.read", method: "GET", path: "/sites/{siteId}/operations/pages.history/{pageId}?locale={locale}&cursor={cursor}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }), cursor: Object.freeze({ type: "string", minLength: 1, maxLength: 500 }) }) }),
    resultSchema: revisionPageSchema,
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const)
  }),
  Object.freeze({
    id: "pages.history-read", capability: "pages.history.read", method: "POST", path: "/sites/{siteId}/operations/pages.history-read/{pageId}?locale={locale}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale", "id"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }), id: Object.freeze({ type: "string", minLength: 1, maxLength: 200 }) }) }),
    resultSchema: historyReadResultSchema,
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const)
  }),
  Object.freeze({
    id: "pages.save", capability: "pages.edit", method: "PUT", path: "/sites/{siteId}/operations/pages.save/{pageId}?locale={locale}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale", "expectedVersion", "document"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }), expectedVersion: versionSchema, document: documentSchema }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["status", "version", "document"]), additionalProperties: false,
      properties: Object.freeze({ status: Object.freeze({ const: "saved" }), version: versionSchema, document: documentSchema }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "validation_failed", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "pages.apply", capability: "pages.edit", method: "POST", path: "/sites/{siteId}/operations/pages.apply/{pageId}?locale={locale}",
    inputSchema: legacyPageApplyInputSchema, resultSchema: pageApplyResultSchema(documentSchema),
    errors: Object.freeze(["authentication_required", "duplicate_operation", "forbidden", "host_contract_violation", "host_failure",
      "invalid_request", "method_not_allowed", "not_found", "validation_failed", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "pages.preview-intent", capability: "pages.read", method: "POST", path: "/sites/{siteId}/operations/pages.preview-intent/{pageId}?locale={locale}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["url", "expiresAt"]), additionalProperties: false,
      properties: Object.freeze({ url: Object.freeze({ type: "string", maxLength: 2048 }), expiresAt: Object.freeze({ type: "string", minLength: 24, maxLength: 24 }) }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const)
  }),
  Object.freeze({
    id: "pages.release-plan", capability: "pages.publish", method: "POST", path: "/sites/{siteId}/operations/pages.release-plan/{pageId}?locale={locale}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale", "expectedVersion", "action"]), additionalProperties: false, properties: releaseRequestProperties }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["plan"]), additionalProperties: false, properties: Object.freeze({ plan: releasePlanSchema }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "pages.release", capability: "pages.publish", method: "POST", path: "/sites/{siteId}/operations/pages.release/{pageId}?locale={locale}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale", "expectedVersion", "confirmationToken", "operationId"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }), expectedVersion: versionSchema,
        confirmationToken: versionSchema, operationId: Object.freeze({ type: "string", minLength: 36, maxLength: 36 }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["status", "operationId", "version", "document"]), additionalProperties: false,
      properties: Object.freeze({ status: Object.freeze({ const: "released" }), operationId: Object.freeze({ type: "string", minLength: 36, maxLength: 36 }), version: versionSchema, document: documentSchema }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "pages.restore", capability: "pages.edit", method: "POST", path: "/sites/{siteId}/operations/pages.restore/{pageId}?locale={locale}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "pageId", "locale", "expectedVersion", "revision"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }),
        expectedVersion: versionSchema, revision: Object.freeze({ type: "integer", minimum: 1 }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["status", "snapshot"]), additionalProperties: false,
      properties: Object.freeze({ status: Object.freeze({ const: "restored" }),
        snapshot: Object.freeze({ type: "object", required: Object.freeze(["document", "version"]), additionalProperties: false,
          properties: Object.freeze({ document: documentSchema, version: versionSchema, componentsVersion: versionSchema, presentationVersion: versionSchema,
            presentation: presentationSchema, editorState: editorStateSchema, cmsBindings: Object.freeze({ oneOf: Object.freeze([{ type: "object" }, { const: null }]) }) }) }) }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "validation_failed", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "pages.release-set-plan", capability: "pages.publish", method: "POST", path: "/sites/{siteId}/operations/pages.release-set-plan",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "operationId", "items"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), operationId: operationIdSchema, items: pageReleaseSetItemsSchema }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["plan"]), additionalProperties: false, properties: Object.freeze({ plan: pageReleaseSetPlanSchema }) }),
    errors: Object.freeze(["authentication_required", "duplicate_operation", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "pages.release-set", capability: "pages.publish", method: "POST", path: "/sites/{siteId}/operations/pages.release-set",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "operationId", "confirmationToken", "items"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), operationId: operationIdSchema, confirmationToken: versionSchema, items: pageReleaseSetItemsSchema }) }),
    resultSchema: pageReleaseSetResultSchema,
    errors: Object.freeze(["authentication_required", "duplicate_operation", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "pages.release-set-status", capability: "pages.read", method: "GET", path: "/sites/{siteId}/operations/pages.release-set-status/{operationId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "operationId"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), operationId: operationIdSchema }) }),
    resultSchema: pageReleaseSetStatusSchema,
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const)
  }),
  Object.freeze({
    id: "pages.catalog", capability: "pages.read", method: "GET", path: "/sites/{siteId}/operations/pages.catalog",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["version", "pages"]), additionalProperties: false,
      properties: Object.freeze({ version: versionSchema, pages: Object.freeze({ type: "array", maxItems: 500, items: pageCatalogItemSchema }) }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const)
  }),
  Object.freeze({
    id: "site.publication-changes", capability: "pages.read", method: "GET", path: "/sites/{siteId}/operations/site.publication-changes",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }) }) }),
    resultSchema: publicationChangesSchema,
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const)
  }),
  Object.freeze({
    id: "site.publication-history", capability: "pages.history.read", method: "GET", path: "/sites/{siteId}/operations/site.publication-history",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }) }) }),
    resultSchema: publicationHistorySchema,
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const)
  }),
  Object.freeze({
    id: "site.publication-rollback", capability: "pages.publish", method: "POST", path: "/sites/{siteId}/operations/site.publication-rollback",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "expectedVersion", "releaseId"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), expectedVersion: versionSchema, releaseId: versionSchema }) }),
    resultSchema: publicationRollbackResultSchema,
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "site.publish", capability: "pages.publish", method: "POST", path: "/sites/{siteId}/operations/site.publish",
    inputSchema: Object.freeze({ oneOf: Object.freeze([
      // サイトの公開。未公開の変更（ページ・スタイル・設定・転送）をまとめて公開する。
      Object.freeze({ type: "object", required: Object.freeze(["siteId", "expectedVersion"]), additionalProperties: false,
        properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), expectedVersion: versionSchema }) }),
      Object.freeze({ type: "object", required: Object.freeze(["siteId", "expectedVersion", "scope", "pages", "shared"]), additionalProperties: false,
        properties: publicationSelectionProperties }),
      // 以下の2つは取込（#492）の検証 host への段階反映だけに使う。
      Object.freeze({ type: "object", required: Object.freeze(["siteId", "expectedVersion", "scope", "pages"]), additionalProperties: false,
        properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), expectedVersion: versionSchema, scope: Object.freeze({ const: "migration-pages" }),
          pages: Object.freeze({ type: "array", minItems: 1, maxItems: 20, items: Object.freeze({ type: "object",
            required: Object.freeze(["pageId", "locale"]), additionalProperties: false,
            properties: Object.freeze({ pageId: Object.freeze({ type: "string" }), locale: Object.freeze({ type: "string" }) }) }) }) }) }),
      Object.freeze({ type: "object", required: Object.freeze(["siteId", "expectedVersion", "scope"]), additionalProperties: false,
        properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), expectedVersion: versionSchema, scope: Object.freeze({ const: "migration-finalize" }) }) })
    ]) }),
    resultSchema: sitePublishResultSchema,
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "validation_failed", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "site.publication-preview", capability: "pages.publish", method: "POST", path: "/sites/{siteId}/operations/site.publication-preview",
    inputSchema: Object.freeze({ oneOf: Object.freeze([
      Object.freeze({ type: "object", required: Object.freeze(["siteId", "expectedVersion"]), additionalProperties: false,
        properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), expectedVersion: versionSchema }) }),
      Object.freeze({ type: "object", required: Object.freeze(["siteId", "expectedVersion", "scope", "pages", "shared"]), additionalProperties: false,
        properties: publicationSelectionProperties })
    ]) }), resultSchema: publicationPreviewResultSchema,
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "validation_failed", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "pages.change", capability: "pages.publish", method: "POST", path: "/sites/{siteId}/operations/pages.change",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["expectedVersion", "change"]), additionalProperties: false,
      properties: Object.freeze({ expectedVersion: versionSchema, change: pageChangeSchema }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["status", "page"]), additionalProperties: false,
      properties: Object.freeze({ status: Object.freeze({ const: "applied" }), page: pageCatalogItemSchema }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "validation_failed", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "pages.change-prepare", capability: "pages.publish", method: "POST", path: "/sites/{siteId}/operations/pages.change-prepare",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["expectedVersion", "operationId", "change"]), additionalProperties: false,
      properties: Object.freeze({ expectedVersion: versionSchema, operationId: Object.freeze({ type: "string", minLength: 36, maxLength: 36 }), change: pageChangeSchema }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["plan"]), additionalProperties: false, properties: Object.freeze({ plan: pageManagementPlanSchema }) }),
    errors: Object.freeze(["authentication_required", "duplicate_operation", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "pages.change-apply", capability: "pages.publish", method: "POST", path: "/sites/{siteId}/operations/pages.change-apply",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["expectedVersion", "operationId", "confirmationToken", "change"]), additionalProperties: false,
      properties: Object.freeze({ expectedVersion: versionSchema, operationId: Object.freeze({ type: "string", minLength: 36, maxLength: 36 }), confirmationToken: versionSchema, change: pageChangeSchema }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["status", "operationId", "page"]), additionalProperties: false,
      properties: Object.freeze({ status: Object.freeze({ const: "applied" }), operationId: Object.freeze({ type: "string", minLength: 36, maxLength: 36 }), page: pageChangePlanPageSchema }) }),
    errors: Object.freeze(["authentication_required", "duplicate_operation", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "version_conflict"] as const)
  }),
  Object.freeze({ id: "cms.schema", capability: "cms.read", method: "GET", path: "/sites/{siteId}/operations/cms.schema",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["collections"]), additionalProperties: false, properties: Object.freeze({ collections: Object.freeze({ type: "array", maxItems: 50, items: cmsCollectionSchema }) }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  Object.freeze({ id: "cms.list", capability: "cms.read", method: "GET", path: "/sites/{siteId}/operations/cms.list/{collectionId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "collectionId"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), collectionId: cmsCollectionIdSchema }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["collectionId", "items"]), additionalProperties: false, properties: Object.freeze({ collectionId: cmsCollectionIdSchema, items: Object.freeze({ type: "array", maxItems: 10000, items: cmsItemSummarySchema }) }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  Object.freeze({ id: "cms.read", capability: "cms.read", method: "GET", path: "/sites/{siteId}/operations/cms.read/{collectionId}/{itemId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "collectionId", "itemId"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), collectionId: cmsCollectionIdSchema, itemId: cmsItemIdSchema }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["item"]), additionalProperties: false, properties: Object.freeze({ item: cmsItemSchema }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  Object.freeze({ id: "cms.create", capability: "cms.edit", method: "POST", path: "/sites/{siteId}/operations/cms.create/{collectionId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["operationId"]), additionalProperties: false, properties: Object.freeze({ operationId: operationIdSchema }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["item"]), additionalProperties: false, properties: Object.freeze({ item: cmsItemSchema }) }),
    errors: Object.freeze(["authentication_required", "duplicate_operation", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  Object.freeze({ id: "cms.save", capability: "cms.edit", method: "PUT", path: "/sites/{siteId}/operations/cms.save/{collectionId}/{itemId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["expectedVersion", "operationId", "values"]), additionalProperties: false, properties: Object.freeze({ expectedVersion: versionSchema, operationId: operationIdSchema, values: Object.freeze({ type: "object", additionalProperties: true }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["status", "item"]), additionalProperties: false, properties: Object.freeze({ status: Object.freeze({ const: "saved" }), item: cmsItemSchema }) }),
    errors: Object.freeze(["authentication_required", "duplicate_operation", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "validation_failed", "version_conflict"] as const) }),
  Object.freeze({ id: "cms.publish-plan", capability: "cms.publish", method: "POST", path: "/sites/{siteId}/operations/cms.publish-plan/{collectionId}/{itemId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["expectedVersion", "operationId"]), additionalProperties: false, properties: Object.freeze({ expectedVersion: versionSchema, operationId: operationIdSchema, redirect: Object.freeze({ type: "boolean" }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["plan"]), additionalProperties: false, properties: Object.freeze({ plan: cmsPublishPlanSchema }) }),
    errors: Object.freeze(["authentication_required", "duplicate_operation", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "version_conflict"] as const) }),
  Object.freeze({ id: "cms.publish", capability: "cms.publish", method: "POST", path: "/sites/{siteId}/operations/cms.publish/{collectionId}/{itemId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["expectedVersion", "operationId", "confirmationToken"]), additionalProperties: false,
      properties: Object.freeze({ expectedVersion: versionSchema, operationId: operationIdSchema, confirmationToken: versionSchema, redirect: Object.freeze({ type: "boolean" }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["status", "operationId", "item"]), additionalProperties: false,
      properties: Object.freeze({ status: Object.freeze({ type: "string", enum: Object.freeze(["published", "publishing"]) }), operationId: operationIdSchema, item: cmsItemSchema }) }),
    errors: Object.freeze(["authentication_required", "duplicate_operation", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "version_conflict"] as const) }),
  Object.freeze({ id: "cms.publish-now", capability: "cms.publish", method: "POST", path: "/sites/{siteId}/operations/cms.publish-now/{collectionId}/{itemId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["expectedVersion", "operationId"]), additionalProperties: false,
      properties: Object.freeze({ expectedVersion: versionSchema, operationId: operationIdSchema, redirect: Object.freeze({ type: "boolean" }),
        // 項目の「英語も自動で訳して公開する」。指定すると項目の設定として覚える（無ければ覚えた値、既定はオン）。自動翻訳の無いホストは無視する。
        translate: Object.freeze({ type: "boolean" }) }) }),
    // 日本語と、訳（英語）がそろっていればその訳を1つの確定で公開する。warnings の translation-queued は、英語を公開の後で自動で訳して公開すること。locales は切り替えた言語、warnings は訳を出さなかった理由。
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["status", "operationId", "item"]), additionalProperties: false,
      properties: Object.freeze({ status: Object.freeze({ const: "published" }), operationId: operationIdSchema, item: cmsItemSchema,
        locales: Object.freeze({ type: "array", maxItems: 10, items: Object.freeze({ type: "string" }) }),
        warnings: Object.freeze({ type: "array", maxItems: 10, items: Object.freeze({ type: "object", required: Object.freeze(["code", "message"]), additionalProperties: false,
          properties: Object.freeze({ code: Object.freeze({ type: "string" }), message: Object.freeze({ type: "string" }),
            fieldIds: Object.freeze({ type: "array", maxItems: 100, items: Object.freeze({ type: "string" }) }) }) }) }) }) }),
    errors: Object.freeze(["authentication_required", "duplicate_operation", "forbidden", "host_failure", "invalid_request", "method_not_allowed", "not_found", "validation_failed", "version_conflict"] as const) }),
  Object.freeze({ id: "cms.operation-status", capability: "cms.read", method: "GET", path: "/sites/{siteId}/operations/cms.operation-status/{operationId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "operationId"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), operationId: operationIdSchema }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["status", "operationId"]), additionalProperties: false,
      properties: Object.freeze({ status: Object.freeze({ type: "string", enum: Object.freeze(["unknown", "received", "completed"]) }), operationId: operationIdSchema,
        httpStatus: Object.freeze({ type: "integer", minimum: 100, maximum: 599 }), result: Object.freeze({ type: "object", additionalProperties: true }) }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  Object.freeze({
    id: "site.breakpoints.read", capability: "site.settings.read", method: "GET", path: "/sites/{siteId}/operations/site.breakpoints.read",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["settings", "version"]), additionalProperties: false,
      properties: Object.freeze({ settings: breakpointSettingsSchema, version: versionSchema }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const)
  }),
  Object.freeze({
    id: "site.breakpoints.save", capability: "site.settings.write", method: "PUT", path: "/sites/{siteId}/operations/site.breakpoints.save",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "expectedVersion", "settings"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), expectedVersion: versionSchema, settings: breakpointSettingsSchema }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["status", "version"]), additionalProperties: false,
      properties: Object.freeze({ status: Object.freeze({ const: "saved" }), version: versionSchema }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "version_conflict"] as const)
  }),
  Object.freeze({
    id: "site.live-preview.read", capability: "site.settings.read", method: "GET", path: "/sites/{siteId}/operations/site.live-preview.read",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["enabled", "url", "version", "issuedAt", "issuedBy"]), additionalProperties: false,
      properties: Object.freeze({
        enabled: Object.freeze({ type: "boolean" }), url: withNull(livePreviewUrlSchema), version: livePreviewVersionSchema,
        issuedAt: withNull(livePreviewIssuedAtSchema), issuedBy: withNull(livePreviewIssuedBySchema)
      }) }),
    errors: livePreviewErrors
  }),
  Object.freeze({
    id: "site.live-preview.issue", capability: "site.settings.write", method: "POST", path: "/sites/{siteId}/operations/site.live-preview.issue",
    inputSchema: livePreviewWriteSchema,
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["status", "enabled", "version", "url", "issuedAt", "issuedBy"]), additionalProperties: false,
      properties: Object.freeze({
        status: Object.freeze({ const: "issued" }), enabled: Object.freeze({ const: true }), version: livePreviewVersionSchema,
        url: livePreviewUrlSchema, issuedAt: livePreviewIssuedAtSchema, issuedBy: livePreviewIssuedBySchema
      }) }),
    errors: livePreviewWriteErrors
  }),
  Object.freeze({
    id: "site.live-preview.disable", capability: "site.settings.write", method: "POST", path: "/sites/{siteId}/operations/site.live-preview.disable",
    inputSchema: livePreviewWriteSchema,
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["status", "enabled", "version"]), additionalProperties: false,
      properties: Object.freeze({
        status: Object.freeze({ const: "disabled" }), enabled: Object.freeze({ const: false }), version: livePreviewVersionSchema
      }) }),
    errors: livePreviewWriteErrors
  }),
  Object.freeze({ id: "site.styles.read", capability: "site.settings.read", method: "GET", path: "/sites/{siteId}/operations/site.styles.read",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }) }) }),
    resultSchema: siteStylesSnapshotSchema,
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  Object.freeze({ id: "site.styles.edit", capability: "site.settings.write", method: "PUT", path: "/sites/{siteId}/operations/site.styles.edit",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["expectedVersion", "edits"]), additionalProperties: false,
      properties: Object.freeze({ expectedVersion: versionSchema, edits: Object.freeze({ type: "array", minItems: 1, maxItems: 500, items: siteStylesEditSchema }) }) }),
    resultSchema: Object.freeze({ oneOf: Object.freeze([
      Object.freeze({ type: "object", required: Object.freeze(["status", "version", "styles"]), additionalProperties: false,
        properties: Object.freeze({ status: Object.freeze({ const: "saved" }), ...siteStylesVersionProperties }) }),
      Object.freeze({ type: "object", required: Object.freeze(["status", "usages"]), additionalProperties: false,
        properties: Object.freeze({ status: Object.freeze({ const: "referenced" }), usages: Object.freeze({ type: "array", minItems: 1, maxItems: 10000, items: siteStylesUsageSchema }) }) })
    ]) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "quota_exceeded", "validation_failed", "version_conflict"] as const) }),
  Object.freeze({ id: "site.styles.publish", capability: "site.settings.write", method: "POST", path: "/sites/{siteId}/operations/site.styles.publish",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["expectedDraftVersion", "expectedPublishedVersion"]), additionalProperties: false,
      properties: Object.freeze({ expectedDraftVersion: versionSchema, expectedPublishedVersion: versionSchema }) }),
    resultSchema: Object.freeze({ oneOf: Object.freeze([
      Object.freeze({ type: "object", required: Object.freeze(["status", "version", "styles", "urls", "elapsedMs", "warnings"]), additionalProperties: false,
        properties: Object.freeze({ status: Object.freeze({ const: "published" }), version: versionSchema, styles: siteStylesSchema,
          urls: Object.freeze({ type: "array", maxItems: 1000, items: Object.freeze({ type: "string", format: "uri", maxLength: 2048 }) }),
          elapsedMs: Object.freeze({ type: "integer", minimum: 0, maximum: 600_000 }),
          warnings: Object.freeze({ type: "array", maxItems: 100, items: Object.freeze({ type: "object", required: Object.freeze(["code", "message"]), additionalProperties: false,
            properties: Object.freeze({ code: Object.freeze({ type: "string", enum: EDITOR_RELEASE_WARNING_CODES }), message: Object.freeze({ type: "string", maxLength: 1000 }) }) }) }) }) }),
      Object.freeze({ type: "object", required: Object.freeze(["status", "failedUrl", "message"]), additionalProperties: false,
        properties: Object.freeze({ status: Object.freeze({ const: "failed" }), failedUrl: Object.freeze({ type: "string", format: "uri", maxLength: 512 }), message: Object.freeze({ type: "string", maxLength: 1000 }) }) })
    ]) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found", "version_conflict"] as const) }),
  Object.freeze({ id: "assets.list", capability: "assets.read", method: "GET", path: "/sites/{siteId}/operations/assets.list?search={search}&kind={kind}&limit={limit}&folderId={folderId}&cursor={cursor}&provider={provider}&recent={recent}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "search", "kind", "folderId", "limit"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), search: Object.freeze({ type: "string", maxLength: 200 }), kind: Object.freeze({ type: "string", enum: Object.freeze(["all", "image", "video", "pdf", "other"]) }),
        folderId: Object.freeze({ oneOf: Object.freeze([Object.freeze({ type: "string", maxLength: 128 }), Object.freeze({ const: null })]) }), limit: Object.freeze({ type: "integer", minimum: 1, maximum: ASSET_LIMITS.listAssets }),
        cursor: Object.freeze({ type: "string", maxLength: ASSET_LIMITS.cursorLength }), provider: Object.freeze({ type: "string", maxLength: 80 }), recent: Object.freeze({ type: "boolean" }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["assets", "folders"]), additionalProperties: false,
      properties: Object.freeze({ assets: Object.freeze({ type: "array", maxItems: ASSET_LIMITS.listAssets, items: Object.freeze({ type: "object" }) }), folders: Object.freeze({ type: "array", maxItems: ASSET_LIMITS.folders, items: Object.freeze({ type: "object" }) }),
        quota: Object.freeze({ type: "object" }), upload: Object.freeze({ type: "object" }), nextCursor: Object.freeze({ type: "string" }) }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  Object.freeze({ id: "assets.usages", capability: "assets.read", method: "GET", path: "/sites/{siteId}/operations/assets.usages/{provider}/{assetId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "provider", "assetId"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), provider: Object.freeze({ type: "string" }), assetId: Object.freeze({ type: "string" }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["usages"]), additionalProperties: false, properties: Object.freeze({ usages: Object.freeze({ type: "array", maxItems: ASSET_LIMITS.usages, items: Object.freeze({ type: "object" }) }) }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  Object.freeze({ id: "assets.resolve", capability: "assets.read", method: "POST", path: "/sites/{siteId}/operations/assets.resolve",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "references"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), references: Object.freeze({ type: "array", maxItems: ASSET_LIMITS.resolvedAssets, items: Object.freeze({ type: "object" }) }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["assets"]), additionalProperties: false, properties: Object.freeze({ assets: Object.freeze({ type: "object", additionalProperties: true }) }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  Object.freeze({ id: "assets.update", capability: "assets.edit", method: "PUT", path: "/sites/{siteId}/operations/assets.update/{provider}/{assetId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "provider", "assetId", "expectedVersion", "changes"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), provider: Object.freeze({ type: "string" }), assetId: Object.freeze({ type: "string" }), expectedVersion: versionSchema, changes: Object.freeze({ type: "object", additionalProperties: false,
      properties: Object.freeze({ name: Object.freeze({ type: "string", maxLength: 200 }), alt: Object.freeze({ type: "string", maxLength: 1000 }), folderId: Object.freeze({ oneOf: Object.freeze([Object.freeze({ type: "string", maxLength: 128 }), Object.freeze({ const: null })]) }) }) }) }) }),
    resultSchema: Object.freeze({ oneOf: Object.freeze([Object.freeze({ type: "object", required: Object.freeze(["status", "asset"]), additionalProperties: false, properties: Object.freeze({ status: Object.freeze({ const: "saved" }), asset: Object.freeze({ type: "object" }) }) }),
      Object.freeze({ type: "object", required: Object.freeze(["status"]), additionalProperties: false, properties: Object.freeze({ status: Object.freeze({ const: "conflict" }) }) }), Object.freeze({ type: "object", required: Object.freeze(["status", "reason"]), additionalProperties: false, properties: Object.freeze({ status: Object.freeze({ const: "rejected" }), reason: Object.freeze({ type: "string", enum: Object.freeze(["permission", "invalid"]) }) }) })]) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  Object.freeze({ id: "assets.upload-intent", capability: "assets.upload", method: "POST", path: "/sites/{siteId}/operations/assets.upload-intent",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "name", "mimeType", "bytes", "folderId", "provider"]), additionalProperties: false,
      properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), name: Object.freeze({ type: "string", maxLength: 200 }), mimeType: Object.freeze({ type: "string", maxLength: 100 }), bytes: Object.freeze({ type: "integer", minimum: 1 }),
        folderId: Object.freeze({ oneOf: Object.freeze([Object.freeze({ type: "string", maxLength: 128 }), Object.freeze({ const: null })]) }), provider: Object.freeze({ type: "string", maxLength: 80 }) }) }),
    resultSchema: Object.freeze({ type: "object", required: Object.freeze(["uploadUrl", "uploadToken", "assetId"]), additionalProperties: false,
      properties: Object.freeze({ uploadUrl: Object.freeze({ type: "string" }), uploadToken: Object.freeze({ type: "string" }), assetId: Object.freeze({ type: "string" }) }) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  Object.freeze({ id: "assets.delete", capability: "assets.delete", method: "POST", path: "/sites/{siteId}/operations/assets.delete/{provider}/{assetId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "provider", "assetId", "expectedVersion"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), provider: Object.freeze({ type: "string" }), assetId: Object.freeze({ type: "string" }), expectedVersion: versionSchema }) }),
    resultSchema: Object.freeze({ oneOf: Object.freeze([Object.freeze({ type: "object", required: Object.freeze(["status"]), properties: Object.freeze({ status: Object.freeze({ enum: Object.freeze(["deleted", "conflict"]) }) }) }),
      Object.freeze({ type: "object", required: Object.freeze(["status", "usages"]), properties: Object.freeze({ status: Object.freeze({ const: "in-use" }), usages: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }) }) }),
      Object.freeze({ type: "object", required: Object.freeze(["status", "reason"]), properties: Object.freeze({ status: Object.freeze({ const: "rejected" }), reason: Object.freeze({ const: "permission" }) }) })]) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  Object.freeze({ id: "assets.restore", capability: "assets.delete", method: "POST", path: "/sites/{siteId}/operations/assets.restore/{provider}/{assetId}",
    inputSchema: Object.freeze({ type: "object", required: Object.freeze(["siteId", "provider", "assetId", "expectedVersion"]), additionalProperties: false, properties: Object.freeze({ siteId: Object.freeze({ type: "string" }), provider: Object.freeze({ type: "string" }), assetId: Object.freeze({ type: "string" }), expectedVersion: versionSchema }) }),
    resultSchema: Object.freeze({ oneOf: Object.freeze([Object.freeze({ type: "object", required: Object.freeze(["status"]), properties: Object.freeze({ status: Object.freeze({ enum: Object.freeze(["restored", "conflict"]) }) }) }),
      Object.freeze({ type: "object", required: Object.freeze(["status", "reason"]), properties: Object.freeze({ status: Object.freeze({ const: "rejected" }), reason: Object.freeze({ enum: Object.freeze(["permission", "invalid"]) }) }) })]) }),
    errors: Object.freeze(["authentication_required", "forbidden", "host_contract_violation", "host_failure", "invalid_request", "method_not_allowed", "not_found"] as const) }),
  ...LOCALIZATION_EDITING_OPERATIONS,
] as const satisfies readonly EditingOperationDefinitionShape[]);
/** Operation metadata and IDs have a single source: the catalog above. */
export type EditingOperationDefinition = (typeof EDITING_OPERATIONS)[number];
type CapabilityValues<T> = T extends { readonly capabilityByInput: { readonly values: infer Values } } ? Values[keyof Values] : never;
export const PAGE_NODE_NAME_CAPABILITY = "pages.name";
export const PAGE_CMS_BINDINGS_CAPABILITY = "pages.cms-bindings";
type PageWriteOperation = Extract<EditingOperationDefinition, { id: "pages.apply" | "pages.save" }>;
type PageBindingOperation = Extract<EditingOperationDefinition, { id: "pages.apply" | "pages.inspect" | "pages.read" }>;
export type EditingDiscoveredOperation = EditingOperationDefinition | (PageWriteOperation & {
  readonly capabilities: readonly [typeof PAGE_NODE_NAME_CAPABILITY];
}) | (Omit<PageBindingOperation, "inputSchema" | "resultSchema"> & {
  readonly inputSchema: JsonSchema; readonly resultSchema: JsonSchema;
  readonly capabilities: readonly [typeof PAGE_CMS_BINDINGS_CAPABILITY] | readonly [typeof PAGE_CMS_BINDINGS_CAPABILITY, typeof PAGE_NODE_NAME_CAPABILITY];
});
export function withPageCmsBindingsCapability(operation: PageBindingOperation, nodeNames = false): EditingDiscoveredOperation {
  const capabilities = nodeNames && operation.id === "pages.apply" ? [PAGE_CMS_BINDINGS_CAPABILITY, PAGE_NODE_NAME_CAPABILITY] as const : [PAGE_CMS_BINDINGS_CAPABILITY] as const;
  if (operation.id === "pages.apply") return { ...operation, capabilities, inputSchema: pageCmsBindingsApplyInputSchema(nodeNames) };
  const schema = operation.resultSchema;
  if (typeof schema === "boolean") throw new Error("page binding result schema must be an object");
  return { ...operation, capabilities, resultSchema: { ...schema, properties: { ...schema.properties, cmsBindings: pageCmsBindingsSchema } } };
}
/** Keep the original catalog as the wire contract for hosts that have not added name support. */
export function withPageNodeNameCapability(operation: PageWriteOperation): EditingDiscoveredOperation {
  const capabilities = [PAGE_NODE_NAME_CAPABILITY] as const;
  return operation.id === "pages.apply"
    ? { ...operation, capabilities, inputSchema: pageApplyInputSchema }
    : { ...operation, capabilities };
}
function discoveryRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function stableDiscoveryJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableDiscoveryJson).join(",")}]`;
  if (discoveryRecord(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableDiscoveryJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}
/** `lenient` は応答を読むクライアント。schema・errors・capability の違いは問わず、method・path が同じなら自分の catalog の定義を使う。 */
function canonicalDiscoveredOperation(value: unknown, lenient = false): EditingDiscoveredOperation | null {
  if (!discoveryRecord(value)) return null;
  const expected = EDITING_OPERATIONS.find((operation) => operation.id === value.id);
  if (!expected) return null;
  const capabilities = Array.isArray(value.capabilities) ? value.capabilities : [];
  const definition: EditingDiscoveredOperation = capabilities.includes(PAGE_CMS_BINDINGS_CAPABILITY) && (expected.id === "pages.apply" || expected.id === "pages.read" || expected.id === "pages.inspect")
    ? withPageCmsBindingsCapability(expected as PageBindingOperation, capabilities.includes(PAGE_NODE_NAME_CAPABILITY))
    : capabilities.includes(PAGE_NODE_NAME_CAPABILITY) && (expected.id === "pages.apply" || expected.id === "pages.save")
    ? withPageNodeNameCapability(expected as PageWriteOperation) : expected;
  if (lenient) return value.method === expected.method && value.path === expected.path ? definition : null;
  return exactKeys(value, Object.keys(definition)) && stableDiscoveryJson(value) === stableDiscoveryJson(definition) ? definition : null;
}
/**
 * Validate capability metadata against the shared catalog and return catalog-owned descriptors.
 * `ignoreUnknownKeys` はクライアントが応答を読むとき。知らないキー・知らない id の操作・知らない capability の値を無視し、
 * 知っている操作は method・path だけを照らす（schema・errors・capability が変わっても使える）。経路の違う操作は使えないものとして外す。
 * 要る操作が無いことは、その操作を呼ぶときに分かる誤りにする（ここでは失敗しない）。
 */
export function parseEditingApiDiscovery(
  value: unknown,
  siteId: string,
  options: { readonly ignoreUnknownKeys?: boolean } = {}
): { readonly apiVersion: "v1"; readonly siteId: string; readonly operations: readonly EditingDiscoveredOperation[] } {
  const lenient = options.ignoreUnknownKeys === true;
  if (!discoveryRecord(value) || !lenient && !exactKeys(value, ["apiVersion", "siteId", "operations"]) || value.apiVersion !== "v1"
    || value.siteId !== siteId || !Array.isArray(value.operations) || !lenient && value.operations.length === 0
    || value.operations.length > (lenient ? 1000 : EDITING_OPERATIONS.length)) {
    throw new TypeError("invalid editing API discovery");
  }
  const ids = new Set<string>();
  const operations: EditingDiscoveredOperation[] = [];
  for (const entry of value.operations) {
    if (lenient && !discoveryRecord(entry)) throw new TypeError("invalid editing API discovery");
    const operation = canonicalDiscoveredOperation(entry, lenient);
    if (lenient && !operation) continue;
    if (!operation || ids.has(operation.id)) throw new TypeError("invalid editing API discovery");
    ids.add(operation.id);
    operations.push(operation);
  }
  return { apiVersion: "v1", siteId, operations };
}
export type EditingCapability = EditingOperationDefinition["capability"] | CapabilityValues<EditingOperationDefinition>;
function operationCapabilities(operation: EditingOperationDefinition): readonly EditingCapability[] {
  if ("capabilityByInput" in operation) return [...new Set(Object.values(operation.capabilityByInput.values))];
  return [operation.capability];
}
export const EDITING_CAPABILITIES: readonly EditingCapability[] = Object.freeze([...new Set(EDITING_OPERATIONS.flatMap(operationCapabilities))]);

export type PageEditingHostAdapter = {
  /** Host owns login/session/API-key verification. Return null for an unauthenticated request. */
  authenticate(request: Request): Promise<EditingActor | null>;
  /** Resolve permissions from the authenticated principal for each request. */
  authorize(actor: EditingActor, capability: EditingCapability, target: EditingAuthorizationScope): Promise<boolean>;
  /** Enable only after this host can persist node names. Discovery still requires authorization for pages.edit. */
  pageNodeNames?: boolean;
  /** Site-scoped draft/published snapshots with atomic edit and publish operations. */
  siteStyles?: EditingSiteStylesHostAdapter<EditingActor>;
  /** Site-scoped draft-sharing links. Mutations require livePreviewWrite authorization and atomic CAS. */
  livePreview?: EditingLivePreviewHostAdapter;
  /** The host returns the optional CMS sidecar and atomically stores it using pageOperations. */
  pageCmsBindings?: true;
  /** Trusted host schemas needed for custom blocks, component instances and site-wide style tokens. */
  validationContext?(actor: EditingActor, target: EditingPageTarget): Promise<PageEditingValidationContext>;
  readPage(actor: EditingActor, target: EditingPageTarget): Promise<EditingPageSnapshot | null>;
  /**
   * ホストは不透明な許可をサーバーに保持し、認証主体、対象、文書版、components/presentation/翻訳の版、期限、利用回数に結び付ける。
   * URLには認証情報を置かず、プレビュー本体の取得時も許可を検証する。HTMLには PAGE_PREVIEW_INTENT_HEADERS を付ける。
   */
  createPagePreviewIntent?(actor: EditingActor, target: EditingPageTarget): Promise<EditingPagePreviewIntent | null>;
  savePage(actor: EditingActor, target: EditingPageTarget, expectedVersion: string, document: PageDocument): Promise<EditingPageSaveResult>;
  /** Optional version history. The API independently requires pages.history.read for both methods. */
  listPageHistory?(actor: EditingActor, target: EditingPageTarget, cursor?: string): Promise<unknown | null>;
  /** Revision id is opaque and is sent in the POST body, never in the URL. */
  readPageHistoryRevision?(actor: EditingActor, target: EditingPageTarget, id: string): Promise<unknown | null>;
  /** Optional atomic operation journal and document writer. Its versioned read includes the trusted validation context. */
  pageOperations?: EditingPageOperationStore;
  /** Return the host's trusted site metadata, including the allowed publication origins. */
  releaseSite?(actor: EditingActor, siteId: string): Promise<EditorSite | null>;
  /** Return a host-bound preview plan; host must verify current version and domain allowlist. */
  preparePageRelease?(actor: EditingActor, request: EditorReleaseRequest): Promise<EditingPageReleasePrepareResult>;
  /** Atomically publish after validating the one-use token; same actor + operationId + input must return the stored result. */
  publishPage?(actor: EditingActor, target: EditingPageTarget, input: { readonly expectedVersion: string; readonly confirmationToken: string; readonly operationId: string }): Promise<EditingPagePublishResult>;
  /** Copy a history revision into a new draft revision. Never publishes. */
  restorePageRevision?(actor: EditingActor, target: EditingPageTarget, input: { readonly expectedVersion: string; readonly revision: number }): Promise<EditingPageRestoreResult>;
  /** One list is shared by editor UI and CLI; version fences the subsequent publish request. */
  readPublicationChanges?(actor: EditingActor, siteId: string): Promise<EditingPublicationChanges | null>;
  /** Site-wide immutable publication history and one-step rollback. */
  readSitePublicationHistory?(actor: EditingActor, siteId: string): Promise<EditingSitePublicationHistory | null>;
  rollbackSitePublication?(actor: EditingActor, siteId: string, input: { readonly expectedVersion: string; readonly releaseId: string }): Promise<EditingSitePublicationRollbackResult>;
  /** Publish every pending page/site change (CMS items excluded) and switch the site manifest once. */
  publishSiteNow?(actor: EditingActor, siteId: string, input: EditingSitePublishInput): Promise<EditingSitePublishResult>;
  prepareSitePublicationPreview?(actor: EditingActor, siteId: string, input: EditingSitePublishInput): Promise<EditingSitePublicationPreviewResult | EditingSitePublishResult>;
  /**
   * Optional multi-page publish set. Bind every target and version into the one-use token, report each target's
   * released/conflict/pending state, and make retries idempotent per actor + operationId + input so completed targets are not published twice.
   * A top-level conflict must be returned before any target is published; per-target version conflicts belong in the item results.
   */
  preparePageReleaseSet?(actor: EditingActor, siteId: string, operationId: string, items: readonly EditingPageReleaseSetItem[]): Promise<EditingPageReleaseSetPrepareResult>;
  publishPageReleaseSet?(actor: EditingActor, siteId: string, input: { readonly operationId: string; readonly confirmationToken: string; readonly items: readonly EditingPageReleaseSetItem[] }): Promise<EditingPageReleaseSetApplyResult>;
  readPageReleaseSetStatus?(actor: EditingActor, siteId: string, operationId: string): Promise<EditingPageReleaseSetStatus | null>;
  /** Optional site settings share the same discovery, authentication, authorization and wire contract. */
  readBreakpointSettings?(actor: EditingActor, siteId: string): Promise<EditorBreakpointSettingsSnapshot | null>;
  saveBreakpointSettings?(actor: EditingActor, siteId: string, expectedVersion: string, settings: EditorBreakpointSettings): Promise<EditorBreakpointSettingsSaveResult>;
  /** Optional native page catalog and two phase page management operations. */
  readPageCatalog?(actor: EditingActor, siteId: string): Promise<EditingPageCatalog | null>;
  /**
   * `invalid` に `reason`（1〜400文字、入力欄は `field`）があれば、利用者が直せる誤りとして 422 `validation_failed` で返す。
   * 理由の無い `invalid` は 400 `invalid_request`。
   */
  changePageNow?(actor: EditingActor, siteId: string, expectedVersion: string, change: EditingPageChange): Promise<EditorPageChangeResult
    | { status: "invalid"; field?: string; reason?: string }>;
  preparePageChange?(actor: EditingActor, siteId: string, expectedVersion: string, operationId: string, change: EditingPageChange): Promise<EditingPageManagementPrepareResult>;
  applyPageChange?(actor: EditingActor, siteId: string, input: EditingPageManagementApplyInput): Promise<EditingPageManagementApplyResult>;
  /** Optional CMS operations use the same site authentication, authorization, audit and wire contract as pages. */
  readCmsSchema?(actor: EditingActor, siteId: string): Promise<unknown | null>;
  listCmsItems?(actor: EditingActor, siteId: string, collectionId: string): Promise<unknown | null>;
  readCmsItem?(actor: EditingActor, target: EditingCmsTarget): Promise<unknown | null>;
  createCmsItem?(actor: EditingActor, siteId: string, collectionId: string, operationId: string): Promise<unknown>;
  saveCmsItem?(actor: EditingActor, target: EditingCmsTarget, expectedVersion: string, operationId: string, values: CollectionValues): Promise<unknown>;
  prepareCmsPublish?(actor: EditingActor, target: EditingCmsTarget, expectedVersion: string, operationId: string, options?: { readonly redirect?: boolean }): Promise<EditingCmsPublishPrepareResult>;
  publishCmsItem?(actor: EditingActor, target: EditingCmsTarget, input: { readonly expectedVersion: string; readonly operationId: string; readonly confirmationToken: string; readonly redirect?: boolean }): Promise<EditingCmsPublishApplyResult>;
  readCmsOperationStatus?(actor: EditingActor, siteId: string, operationId: string): Promise<EditingCmsOperationStatus | null>;
  /** Optional site-owned translation workspace operations. */
  localization?: EditingLocalizationHostAdapter;
  /** Optional asset operations use host-owned storage and the same actor authorization/audit path. */
  listAssets?(actor: EditingActor, query: AssetListQuery): Promise<unknown | null>;
  listAssetUsages?(actor: EditingActor, siteId: string, reference: AssetReference): Promise<unknown>;
  resolveAssets?(actor: EditingActor, siteId: string, references: readonly AssetReference[]): Promise<unknown>;
  createAssetUploadIntent?(actor: EditingActor, siteId: string, input: { readonly folderId: string | null; readonly name: string; readonly mimeType: string; readonly bytes: number; readonly provider?: string }): Promise<unknown>;
  updateAsset?(actor: EditingActor, request: AssetUpdateRequest): Promise<unknown>;
  deleteAsset?(actor: EditingActor, request: { readonly siteId: string; readonly reference: AssetReference; readonly expectedVersion: string }): Promise<unknown>;
  restoreAsset?(actor: EditingActor, request: { readonly siteId: string; readonly reference: AssetReference; readonly expectedVersion: string }): Promise<unknown>;
};

function response(value: unknown, status = 200, headers?: Readonly<Record<string, string>>): Response {
  return new Response(JSON.stringify(value), { status, headers: {
    "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff", ...headers
  } });
}
function versionEtag(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `"niho-${btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "")}"`;
}
function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header || header.length > 4096) return false;
  return header.trim() === "*" || header.split(",").some((candidate) => {
    const tag = candidate.trim();
    return tag === etag || tag === `W/${etag}`;
  });
}
function versionedResponse(value: unknown, etag: string, vary = "Authorization, Cookie"): Response {
  return response(value, 200, { "Cache-Control": "private, no-cache", ETag: etag, Vary: vary });
}
function notModified(etag: string, vary = "Authorization, Cookie"): Response {
  return new Response(null, { status: 304, headers: {
    "Cache-Control": "private, no-cache", ETag: etag, Vary: vary, "X-Content-Type-Options": "nosniff"
  } });
}
function fail(error: EditingApiErrorCode, status: number): Response { return response({ error }, status); }
function validVersion(value: unknown): value is string { return typeof value === "string" && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f\u007f]/u.test(value); }
function validActor(value: unknown): value is EditingActor {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const actor = value as Record<string, unknown>;
  return (actor.kind === "human" || actor.kind === "machine") && validVersion(actor.subject)
    && (actor.delegatedBy === undefined || validVersion(actor.delegatedBy))
    && (actor.clientKind === undefined || ["gui", "cli", "api"].includes(actor.clientKind as string))
    && (actor.email === undefined || typeof actor.email === "string" && actor.email.length <= 254
      && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(actor.email));
}
function pageTarget(siteId: unknown, pageId: unknown, locale: unknown): EditingPageTarget | null {
  try { return { siteId: identifier(siteId, "$target.siteId"), pageId: identifier(pageId, "$target.pageId"), locale: localeCode(locale, "$target.locale") }; }
  catch { return null; }
}
async function readBody(request: Request, maxBytes = 4 * 1024 * 1024): Promise<Record<string, unknown> | null> {
  if (request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") return null;
  const length = request.headers.get("Content-Length");
  if (length !== null && (!/^\d+$/u.test(length) || Number(length) > maxBytes)) return null;
  if (!request.body) return null;
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > maxBytes) { await reader.cancel(); return null; }
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}
function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort(), wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}
const OPERATION_ID = PAGE_OPERATION_ID;
function validOperationId(value: unknown): value is string { return typeof value === "string" && OPERATION_ID.test(value); }
function supportsOperation(adapter: PageEditingHostAdapter, operation: EditingOperationDefinition): boolean {
  const localization = editingLocalizationOperation(operation.id);
  if (localization) return typeof adapter.localization?.[localization.id] === "function";
  if (operation.id === "pages.history") return typeof adapter.listPageHistory === "function";
  if (operation.id === "pages.history-read") return typeof adapter.readPageHistoryRevision === "function";
  if (operation.id === "pages.restore") return typeof adapter.restorePageRevision === "function";
  if (operation.id === "site.publication-changes") return typeof adapter.readPublicationChanges === "function";
  if (operation.id === "site.publication-history") return typeof adapter.readSitePublicationHistory === "function";
  if (operation.id === "site.publication-rollback") return typeof adapter.rollbackSitePublication === "function";
  if (operation.id === "site.publish") return typeof adapter.publishSiteNow === "function";
  if (operation.id === "site.publication-preview") return typeof adapter.prepareSitePublicationPreview === "function";
  if (operation.id === "pages.apply") return typeof adapter.pageOperations?.transact === "function";
  if (operation.id === "pages.preview-intent") return typeof adapter.createPagePreviewIntent === "function";
  if (operation.id === "pages.release-plan" || operation.id === "pages.release") return typeof adapter.releaseSite === "function" && typeof adapter.preparePageRelease === "function" && typeof adapter.publishPage === "function";
  if (operation.id === "pages.release-set-plan" || operation.id === "pages.release-set") return typeof adapter.releaseSite === "function" && typeof adapter.preparePageReleaseSet === "function" && typeof adapter.publishPageReleaseSet === "function";
  if (operation.id === "pages.release-set-status") return typeof adapter.readPageReleaseSetStatus === "function";
  if (operation.id === "pages.catalog") return typeof adapter.readPageCatalog === "function";
  if (operation.id === "pages.change") return typeof adapter.changePageNow === "function";
  if (operation.id === "pages.change-prepare") return typeof adapter.releaseSite === "function" && typeof adapter.preparePageChange === "function";
  if (operation.id === "pages.change-apply") return typeof adapter.releaseSite === "function" && typeof adapter.applyPageChange === "function";
  if (operation.id === "site.breakpoints.read") return typeof adapter.readBreakpointSettings === "function";
  if (operation.id === "site.breakpoints.save") return typeof adapter.saveBreakpointSettings === "function";
  if (operation.id === "site.live-preview.read") return typeof adapter.livePreview?.read === "function";
  if (operation.id === "site.live-preview.issue") return typeof adapter.livePreview?.issue === "function";
  if (operation.id === "site.live-preview.disable") return typeof adapter.livePreview?.disable === "function";
  if (operation.id === "site.styles.read") return typeof adapter.siteStyles?.read === "function";
  if (operation.id === "site.styles.edit") return typeof adapter.siteStyles?.edit === "function";
  if (operation.id === "site.styles.publish") return typeof adapter.siteStyles?.publish === "function";
  if (operation.id === "cms.schema") return typeof adapter.readCmsSchema === "function";
  if (operation.id === "cms.list") return typeof adapter.listCmsItems === "function";
  if (operation.id === "cms.read") return typeof adapter.readCmsItem === "function" && typeof adapter.readCmsSchema === "function";
  if (operation.id === "cms.create") return typeof adapter.createCmsItem === "function" && typeof adapter.readCmsSchema === "function";
  if (operation.id === "cms.save") return typeof adapter.saveCmsItem === "function" && typeof adapter.readCmsSchema === "function";
  // Studio's managed CMS dispatcher serves this direct operation.
  if (operation.id === "cms.publish-now") return false;
  if (operation.id === "cms.publish-plan") return typeof adapter.prepareCmsPublish === "function" && typeof adapter.readCmsSchema === "function";
  if (operation.id === "cms.publish") return typeof adapter.publishCmsItem === "function" && typeof adapter.readCmsSchema === "function";
  if (operation.id === "cms.operation-status") return typeof adapter.readCmsOperationStatus === "function";
  if (operation.id === "assets.list") return typeof adapter.listAssets === "function";
  if (operation.id === "assets.usages") return typeof adapter.listAssetUsages === "function";
  if (operation.id === "assets.resolve") return typeof adapter.resolveAssets === "function";
  if (operation.id === "assets.update") return typeof adapter.updateAsset === "function";
  if (operation.id === "assets.upload-intent") return typeof adapter.createAssetUploadIntent === "function";
  if (operation.id === "assets.delete") return typeof adapter.deleteAsset === "function";
  if (operation.id === "assets.restore") return typeof adapter.restoreAsset === "function";
  return true;
}

function publicationSelectionInput(body: Record<string, unknown>): EditingSitePublicationSelection | null {
  if (!exactKeys(body, ["expectedVersion", "scope", "pages", "shared"]) || body.scope !== "selection"
    || !Array.isArray(body.pages) || body.pages.length > 500 || !Array.isArray(body.shared)
    || body.shared.length > EDITING_PUBLICATION_SHARED_IDS.length || body.pages.length + body.shared.length < 1) return null;
  try {
    const pages = body.pages.map((page) => {
      if (!page || typeof page !== "object" || Array.isArray(page) || !exactKeys(page, ["pageId", "locale"])) throw new Error("invalid page target");
      return { pageId: identifier(page.pageId, "$pageId"), locale: localeCode(page.locale, "$locale") };
    });
    const shared = body.shared.map((id) => {
      if (typeof id !== "string" || !(EDITING_PUBLICATION_SHARED_IDS as readonly string[]).includes(id)) throw new Error("invalid shared target");
      return id as EditingPublicationSharedId;
    });
    if (new Set(pages.map(({ pageId, locale }) => pageId + "\u0000" + locale)).size !== pages.length
      || new Set(shared).size !== shared.length) return null;
    return { scope: "selection", pages, shared };
  } catch { return null; }
}
const CMS_COLLECTION_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,79}$/u;
const CMS_ITEM_ID = /^[A-Za-z0-9_][A-Za-z0-9._~-]{0,127}$/u;
function cmsCollectionId(value: unknown): string | null {
  return typeof value === "string" && CMS_COLLECTION_ID.test(value) && !["__proto__", "constructor", "prototype"].includes(value) ? value : null;
}
function cmsItemId(value: unknown): string | null {
  return typeof value === "string" && CMS_ITEM_ID.test(value) && value !== "." && value !== ".." && !["__proto__", "constructor", "prototype"].includes(value) ? value : null;
}
function cmsTarget(siteId: string, collectionId: unknown, itemId: unknown): EditingCmsTarget | null {
  const collection = cmsCollectionId(collectionId), item = cmsItemId(itemId);
  return collection && item ? { siteId, collectionId: collection, itemId: item } : null;
}
function pageReleaseSetItems(value: unknown, siteId: string): EditingPageReleaseSetItem[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 50) return null;
  const items: EditingPageReleaseSetItem[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const item = raw as Record<string, unknown>;
    const allowed = ["target", "expectedVersion", "componentsVersion", "presentationVersion"];
    if (!Object.keys(item).every((key) => allowed.includes(key)) || !item.target || typeof item.target !== "object" || Array.isArray(item.target)) return null;
    const targetValue = item.target as Record<string, unknown>;
    if (!exactKeys(targetValue, ["siteId", "pageId", "locale"])) return null;
    const target = pageTarget(targetValue.siteId, targetValue.pageId, targetValue.locale);
    if (!target || target.siteId !== siteId || !validVersion(item.expectedVersion)
      || item.componentsVersion !== undefined && !validVersion(item.componentsVersion)
      || item.presentationVersion !== undefined && !validVersion(item.presentationVersion)) return null;
    const key = `${target.pageId}\u0000${target.locale}`;
    if (seen.has(key)) return null;
    seen.add(key);
    items.push({ target, expectedVersion: item.expectedVersion,
      ...(item.componentsVersion === undefined ? {} : { componentsVersion: item.componentsVersion }),
      ...(item.presentationVersion === undefined ? {} : { presentationVersion: item.presentationVersion }) });
  }
  return items;
}
function samePageReleaseSetItems(left: readonly EditingPageReleaseSetItem[], right: readonly EditingPageReleaseSetItem[]): boolean {
  return left.length === right.length && left.every((item, index) => {
    const other = right[index];
    return !!other && item.target.siteId === other.target.siteId && item.target.pageId === other.target.pageId && item.target.locale === other.target.locale
      && item.expectedVersion === other.expectedVersion && item.componentsVersion === other.componentsVersion && item.presentationVersion === other.presentationVersion;
  });
}
function pageReleaseSetApplyResult(value: unknown, siteId: string, operationId: string, expectedItems?: readonly EditingPageReleaseSetItem[]): EditingPageReleaseSetApplyResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result = value as Record<string, unknown>;
  if (!exactKeys(result, ["status", "operationId", "items"]) || result.operationId !== operationId
    || result.status !== "completed" && result.status !== "publishing" || !Array.isArray(result.items)
    || result.items.length < 1 || result.items.length > 50 || expectedItems && result.items.length !== expectedItems.length) return null;
  const seen = new Set<string>(), items: EditingPageReleaseSetItemResult[] = [];
  let hasPending = false;
  for (const [index, raw] of result.items.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const item = raw as Record<string, unknown>;
    if (!item.target || typeof item.target !== "object" || Array.isArray(item.target)) return null;
    const targetValue = item.target as Record<string, unknown>;
    if (!exactKeys(targetValue, ["siteId", "pageId", "locale"])) return null;
    const target = pageTarget(targetValue.siteId, targetValue.pageId, targetValue.locale);
    const expected = expectedItems?.[index];
    if (!target || target.siteId !== siteId || expected && (target.pageId !== expected.target.pageId || target.locale !== expected.target.locale)) return null;
    const key = `${target.pageId}\u0000${target.locale}`;
    if (seen.has(key)) return null;
    seen.add(key);
    if (item.status === "released") {
      if (!exactKeys(item, ["target", "status", "version"]) || !validVersion(item.version)) return null;
      items.push({ target, status: "released", version: item.version });
    } else if (item.status === "conflict" || item.status === "pending") {
      if (!exactKeys(item, ["target", "status"])) return null;
      if (item.status === "pending") hasPending = true;
      items.push({ target, status: item.status });
    } else return null;
  }
  if ((result.status === "publishing") !== hasPending) return null;
  return { status: result.status, operationId, items };
}
function editingAssetReference(providerValue: unknown, assetIdValue: unknown): AssetReference | null {
  try { return parseAssetReference({ provider: providerValue, id: assetIdValue }); } catch { return null; }
}
function assetListQuery(url: URL, siteId: string): AssetListQuery | null {
  const allowed = new Set(["search", "kind", "folderId", "limit", "cursor", "provider", "recent"]);
  let invalid = false;
  url.searchParams.forEach((value, key) => { if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1 || /[\u0000-\u001f\u007f]/u.test(value)) invalid = true; });
  if (invalid) return null;
  const search = url.searchParams.get("search") ?? "", kind = url.searchParams.get("kind") ?? "all", folderValue = url.searchParams.get("folderId");
  const limitValue = url.searchParams.get("limit") ?? "60", cursor = url.searchParams.get("cursor") ?? undefined;
  const providerValue = url.searchParams.get("provider") ?? undefined, recentValue = url.searchParams.get("recent") ?? undefined;
  const limit = Number(limitValue);
  if (search.length > 200 || !["all", "image", "video", "pdf", "other"].includes(kind) || !/^\d{1,3}$/u.test(limitValue) || !Number.isSafeInteger(limit) || limit < 1 || limit > ASSET_LIMITS.listAssets
    || folderValue !== null && !/^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/u.test(folderValue) || cursor !== undefined && cursor.length > ASSET_LIMITS.cursorLength
    || providerValue !== undefined && !/^[A-Za-z][A-Za-z0-9_-]{0,79}$/u.test(providerValue) || recentValue !== undefined && recentValue !== "true" && recentValue !== "false") return null;
  let folderId: string | null = null;
  if (folderValue !== null) { try { folderId = assetId(folderValue, "$folderId"); } catch { return null; } }
  return { siteId, search, kind: kind as AssetListQuery["kind"], folderId, limit,
    ...(cursor === undefined ? {} : { cursor }), ...(providerValue === undefined ? {} : { provider: providerValue }),
    ...(recentValue === undefined ? {} : { recent: recentValue === "true" }) };
}
function validAssetName(value: unknown): value is string {
  return typeof value === "string" && value.length <= ASSET_LIMITS.nameLength && value.trim().length > 0 && !/[\u0000-\u001f\u007f]/u.test(value);
}
function validMimeType(value: unknown): value is string {
  return typeof value === "string" && value.length <= ASSET_LIMITS.mimeTypeLength && /^[a-z]+\/[a-z0-9.+-]+$/u.test(value);
}
async function cmsDefinition(adapter: PageEditingHostAdapter, actor: EditingActor, siteId: string, collectionId: string): Promise<CollectionDefinition | "forbidden" | null> {
  const raw = await adapter.readCmsSchema!(actor, siteId);
  if (!raw) return null;
  const schema = parseCollectionSchemaResult(raw);
  return schema.status === "ready" ? schema.collections.find((item) => item.id === collectionId) ?? null : "forbidden";
}
function managementChange(value: unknown, siteId: string): EditingPageChange | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  if (source.action === "create" && !exactKeys(source, ["action", "siteId", "locale", "title", "path"])) return null;
  if (source.action === "update" && (!exactKeys(source, ["action", "target", "title", "path"])
    || !source.target || typeof source.target !== "object" || Array.isArray(source.target)
    || !exactKeys(source.target as Record<string, unknown>, ["siteId", "pageId", "locale"]))) return null;
  if (source.action === "delete" && (!exactKeys(source, ["action", "target"])
    || !source.target || typeof source.target !== "object" || Array.isArray(source.target)
    || !exactKeys(source.target as Record<string, unknown>, ["siteId", "pageId", "locale"]))) return null;
  if (source.action === "visibility" && (!exactKeys(source, ["action", "target", "visibility"])
    || !source.target || typeof source.target !== "object" || Array.isArray(source.target)
    || !exactKeys(source.target as Record<string, unknown>, ["siteId", "pageId", "locale"]))) return null;
  if (!["create", "update", "visibility", "delete"].includes(String(source.action))) return null;
  const change = normalizePageChange(value);
  if (!change || change.action === "duplicate") return null;
  const targetSiteId = change.action === "create" ? change.siteId : change.target.siteId;
  return targetSiteId === siteId ? change : null;
}
function catalogPage(value: unknown, siteId: string): EditorPage | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  if (Object.keys(source).some((key) => !["siteId", "pageId", "locale", "title", "path", "kind", "visibility", "published", "translationStatus", "alternatePage"].includes(key))
    || source.siteId !== siteId || typeof source.title !== "string" || !source.title.trim() || source.title.length > 300
    || source.path !== undefined && (typeof source.path !== "string" || source.path.length > 300)
    || source.kind !== undefined && !["page", "template", "shared"].includes(String(source.kind))
    || source.visibility !== undefined && !["public", "private"].includes(String(source.visibility))
    || source.published !== undefined && typeof source.published !== "boolean"
    || source.translationStatus !== undefined && !["untranslated", "available", "source-newer"].includes(String(source.translationStatus))) return null;
  try {
    const alternate = source.alternatePage;
    if (alternate !== undefined && (!alternate || typeof alternate !== "object" || Array.isArray(alternate)
      || !exactKeys(alternate as Record<string, unknown>, ["pageId", "locale"]))) return null;
    const alternatePage = alternate as { pageId: unknown; locale: unknown } | undefined;
    const locale = localeCode(source.locale, "$page.locale");
    return { siteId, pageId: identifier(source.pageId, "$page.pageId"), locale, title: source.title,
      ...(alternatePage ? { alternatePage: { pageId: identifier(alternatePage.pageId, "$page.alternatePage.pageId"),
        locale: localeCode(alternatePage.locale, "$page.alternatePage.locale") } } : {}),
      ...(source.path === undefined ? {} : { path: source.path as string }), ...(source.kind === undefined ? {} : { kind: source.kind as NonNullable<EditorPage["kind"]> }),
      ...(source.visibility === undefined ? {} : { visibility: source.visibility as NonNullable<EditorPage["visibility"]> }), ...(source.published === undefined ? {} : { published: source.published }),
      ...(source.translationStatus === undefined ? {} : { translationStatus: source.translationStatus as NonNullable<EditorPage["translationStatus"]> }) };
  } catch { return null; }
}
function releaseRequest(value: Record<string, unknown>, target: EditingPageTarget): EditorReleaseRequest | null {
  const allowed = ["expectedVersion", "action", "revision", "componentsVersion", "presentationVersion"];
  if (Object.keys(value).some((key) => !allowed.includes(key)) || !validVersion(value.expectedVersion)
    || value.action !== "publish" && value.action !== "rollback"
    || value.action === "publish" && value.revision !== undefined
    || value.action === "rollback" && (!Number.isSafeInteger(value.revision) || Number(value.revision) < 1)
    || value.componentsVersion !== undefined && !validVersion(value.componentsVersion)
    || value.presentationVersion !== undefined && !validVersion(value.presentationVersion)) return null;
  return {
    target, expectedVersion: value.expectedVersion, action: value.action,
    ...(value.revision === undefined ? {} : { revision: Number(value.revision) }),
    ...(value.componentsVersion === undefined ? {} : { componentsVersion: value.componentsVersion }),
    ...(value.presentationVersion === undefined ? {} : { presentationVersion: value.presentationVersion })
  };
}
const PLAN_KEYS = ["target", "expectedVersion", "action", "revision", "componentsVersion", "presentationVersion", "confirmationToken", "domain", "changes", "url", "affected"] as const;
function validReleasePlan(value: unknown, request: EditorReleaseRequest, site: EditorSite): value is EditorReleasePlan {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const plan = value as Record<string, unknown>;
  if (Object.keys(plan).some((key) => !PLAN_KEYS.includes(key as typeof PLAN_KEYS[number]))
    || !plan.target || typeof plan.target !== "object" || Array.isArray(plan.target) || !exactKeys(plan.target as Record<string, unknown>, ["siteId", "pageId", "locale"])
    || typeof plan.confirmationToken !== "string" || !validVersion(plan.confirmationToken)
    || !Array.isArray(plan.changes) || plan.changes.length > 100
    || plan.changes.some((change) => {
      if (!change || typeof change !== "object" || Array.isArray(change)) return true;
      const row = change as Record<string, unknown>;
      return !exactKeys(row, ["path", "before", "after"]) || typeof row.path !== "string" || row.path.length > 300
        || typeof row.before !== "string" || row.before.length > 1200 || typeof row.after !== "string" || row.after.length > 1200;
    })) return false;
  try {
    validateReleasePlan(value as EditorReleasePlan, request, site);
    return true;
  } catch { return false; }
}
async function documentContext(adapter: PageEditingHostAdapter, actor: EditingActor, target: EditingPageTarget): Promise<PageEditingValidationContext> {
  return adapter.validationContext ? adapter.validationContext(actor, target) : {};
}
function validatedDocument(value: unknown, context: PageEditingValidationContext): PageDocument {
  const document = parsePageDocument(value, context.blocks ?? {}, {
    ...(context.components ? { components: context.components } : {}),
    ...(context.siteStyles ? { siteStyles: context.siteStyles } : {})
  });
  assertPersistableStyles({ document, ...(context.siteStyles ? { siteStyles: context.siteStyles } : {}), ...(context.components ? { componentLibrary: context.components } : {}) });
  return document;
}
function trustedPageDocument(value: unknown, target: EditingPageTarget): PageDocument | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const document = value as PageDocument;
  return document.siteId === target.siteId && document.pageId === target.pageId && document.locale === target.locale ? document : null;
}

/** Framework-neutral HTTP handler for the host page resource API. Authentication and persistence stay in the host. */
function editingApiBasePath(value: string | undefined): string {
  const basePath = value ?? "/api/edit/v1";
  if (!/^\/[a-z0-9/_-]+$/u.test(basePath) || basePath.endsWith("/") || basePath.includes("//")) throw new Error("invalid editing API base path");
  return basePath;
}

/** 共通スタイルの編集の失敗を、ここで一度だけ HTTP にする。利用者が直せる誤り以外は保存先の障害（503）。 */
function siteStylesEditFailure(error: unknown): Response {
  if (error instanceof SiteStylesEditError) {
    return response({ error: error.code, reason: error.reason.slice(0, 400), ...(error.path ? { path: error.path.slice(0, 1000) } : {}) }, error.status);
  }
  if (error instanceof DocumentValidationError) return response({ error: "validation_failed", path: error.path.slice(0, 1000), reason: error.reason.slice(0, 400) }, 422);
  return fail("host_failure", 503);
}

async function handlePageApply(store: EditingPageOperationStore, pageNodeNames: boolean, pageCmsBindings: boolean, request: Request, actor: EditingActor, target: EditingPageTarget, maxBodyBytes?: number): Promise<Response> {
  if (!actor.clientKind) return fail("host_contract_violation", 502);
  let body: Record<string, unknown> | null;
  try { body = await readBody(request, maxBodyBytes); } catch { return fail("invalid_request", 400); }
  const versionFields = PAGE_OPERATION_VERSIONS;
  if (!body || Object.keys(body).some((key) => !["baseVersion", "operationId", "operations", "dryRun", ...(pageCmsBindings ? ["cmsBindings"] : []), ...versionFields].includes(key))
    || !validVersion(body.baseVersion) || !validOperationId(body.operationId)
    || body.dryRun !== undefined && typeof body.dryRun !== "boolean"
    || !Array.isArray(body.operations) || !body.operations.length && body.cmsBindings === undefined || body.operations.length > PAGE_OPERATION_LIMIT
    || versionFields.some((key) => body[key] !== undefined && !validVersion(body[key]))) return fail("invalid_request", 400);
  const operations: EditingPageApplyInput["operations"][number][] = [];
  for (const [index, raw] of body.operations.entries()) {
    try { operations.push(parsePageOperation(raw, `$.operations[${index}]`)); }
    catch (error) {
      const { reason } = editingOperationProblem(error, index);
      return response({ error: "validation_failed", index, reason }, 422);
    }
  }
  if (!pageNodeNames && operations.some(pageOperationUsesNodeNames)) return fail("forbidden", 403);
  let cmsBindings: CmsPageBindingsDocument | null | undefined;
  try { cmsBindings = body.cmsBindings == null ? body.cmsBindings : parseCmsPageBindings(body.cmsBindings, target); }
  catch { return fail("invalid_request", 400); }
  const dependencies = Object.fromEntries(versionFields.flatMap((key) => body[key] === undefined ? [] : [[key, body[key]]])) as PageOperationVersions;
  const input = { ...dependencies, baseVersion: body.baseVersion, operationId: body.operationId.toLowerCase(), operations,
    ...(cmsBindings === undefined ? {} : { cmsBindings }) };
  const dryRun = body.dryRun === true;
  let result: Awaited<ReturnType<EditingPageOperationStore["transact"]>>;
  try {
    const inputHash = await pageOperationHash(target, input);
    const journal: PageOperationJournal = { actor, target, input: { ...input, operations: operations.map(pageOperationWire) }, inputHash };
    result = await store.transact(actor, target, {
      operationId: input.operationId, inputHash, dryRun,
      prepare: (snapshot, context) => preparePageOperations(snapshot, context, input, journal, dryRun),
    });
  } catch { return fail("host_failure", 503); }
  if (!result || typeof result !== "object") return fail("host_contract_violation", 502);
  switch (result.status) {
    case "not_found": return fail("not_found", 404);
    case "host_contract_violation": return fail("host_contract_violation", 502);
    case "conflict": {
      if (result.unmetPreconditions === undefined) return fail("version_conflict", 409);
      const allowed = ["rebase_supported", "preconditions", "node_exists", "parent_id", "old_value", "child_path"];
      if (!Array.isArray(result.unmetPreconditions) || !result.unmetPreconditions.length || result.unmetPreconditions.length > operations.length * 2) return fail("host_contract_violation", 502);
      const seen = new Set<string>();
      for (const item of result.unmetPreconditions) {
        if (!item || typeof item !== "object" || Array.isArray(item) || !exactKeys(item as Record<string, unknown>, ["index", "condition"])
          || !Number.isSafeInteger(item.index) || item.index < 0 || item.index >= operations.length || !allowed.includes(item.condition)) return fail("host_contract_violation", 502);
        const key = `${item.index}:${item.condition}`;
        if (seen.has(key)) return fail("host_contract_violation", 502);
        seen.add(key);
      }
      return response({ error: "version_conflict", unmetPreconditions: result.unmetPreconditions }, 409);
    }
    case "duplicate_operation": return fail("duplicate_operation", 409);
    case "validation_failed":
      if (!Number.isSafeInteger(result.index) || result.index < 0 || result.index >= Math.max(1, operations.length) || typeof result.reason !== "string") return fail("host_contract_violation", 502);
      return response({ error: "validation_failed", index: result.index, reason: result.reason }, 422);
    case "valid":
      if (dryRun) return response({ status: "valid", diff: result.diff, touched: result.touched });
      break;
    case "applied":
      if (!dryRun && validVersion(result.version) && result.version !== input.baseVersion && Number.isSafeInteger(result.revision) && result.revision > 0
        && result.document?.revision === result.revision && result.document.siteId === target.siteId && result.document.pageId === target.pageId && result.document.locale === target.locale) {
        return response({ status: "applied", version: result.version, revision: result.revision, document: result.document });
      }
      break;
  }
  return fail("host_contract_violation", 502);
}

async function handleEditingLocalization<Id extends EditingLocalizationOperationId>(
  adapter: PageEditingHostAdapter, request: Request, url: URL, siteId: string,
  operation: EditingLocalizationOperation & { readonly id: Id },
): Promise<Response> {
  if (request.method !== operation.method) return fail("method_not_allowed", 405);
  let actor: EditingActor | null;
  try { actor = await adapter.authenticate(request); }
  catch { return fail("host_failure", 503); }
  if (!actor) return fail("authentication_required", 401);
  if (!validActor(actor)) return fail("host_contract_violation", 502);

  let input: EditingLocalizationInput<Id>;
  try {
    if (operation.method === "GET") {
      if (request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length")) || url.search.length > 4096) return fail("invalid_request", 400);
      const query: Record<string, string> = Object.create(null);
      let duplicate = false;
      url.searchParams.forEach((value, name) => {
        if (Object.hasOwn(query, name)) duplicate = true;
        query[name] = value;
      });
      if (duplicate) return fail("invalid_request", 400);
      input = parseEditingLocalizationInput(operation.id, query);
    } else {
      if (url.search) return fail("invalid_request", 400);
      const body = await readBody(request, EDITING_LOCALIZATION_INPUT_BYTES);
      if (!body || body.siteId !== siteId) return fail("invalid_request", 400);
      const { siteId: _siteId, ...data } = body;
      input = parseEditingLocalizationInput(operation.id, data);
    }
  } catch { return fail("invalid_request", 400); }

  const capability = editingLocalizationCapability(operation, input);
  try {
    if (await adapter.authorize(actor, capability, editingLocalizationScope(siteId, input)) !== true) return fail("forbidden", 403);
  } catch { return fail("host_failure", 503); }

  let raw: unknown;
  try { raw = await adapter.localization![operation.id]!(actor, siteId, input); }
  catch { return fail("host_failure", 503); }
  try {
    const source = record(raw, "$result");
    if (source.status === "duplicate" && "operationId" in input && operation.errors.includes("duplicate_operation")
      && exactKeys(source, ["status"])) return fail("duplicate_operation", 409);
    if (source.status === "publication_in_progress" && (operation.id === "localization.release.prepare" || operation.id === "localization.release.apply")
      && exactKeys(source, ["status"])) return fail("site_publication_in_progress", 409);
    if (source.status === "invalid_token" && (operation.id === "localization.release.apply"
      || operation.id === "localization.release.prepare" && "resumeToken" in input && input.resumeToken !== null)
      && exactKeys(source, ["status"])) return response({ status: "expired" }, 200);
    const result = parseEditingLocalizationResult(operation.id, source, input);
    if (result.status === "forbidden") return fail("forbidden", 403);
    if (result.status === "not_found") return fail("not_found", 404);
    if (result.status === "invalid") return fail("validation_failed", 422);
    if (result.status === "expired") return response(result, 200);
    const conflict = result.status === "conflict";
    const payload = conflict ? editingLocalizationConflictBody(result as typeof result & { status: "conflict" }) : result;
    if (jsonBytes(payload) > EDITING_LOCALIZATION_RESULT_BYTES) return fail("host_contract_violation", 502);
    return response(payload, conflict ? 409 : 200);
  } catch { return fail("host_contract_violation", 502); }
}

type LivePreviewAction = "read" | "issue" | "disable";

async function handleEditingLivePreview(adapter: PageEditingHostAdapter, request: Request, siteId: string, action: LivePreviewAction): Promise<Response> {
  const reading = action === "read";
  if (request.method !== (reading ? "GET" : "POST")) return fail("method_not_allowed", 405);
  let actor: EditingActor | null;
  try { actor = await adapter.authenticate(request); }
  catch { return fail("host_failure", 503); }
  if (!actor) return fail("authentication_required", 401);
  if (!validActor(actor)) return fail("host_contract_violation", 502);
  const capability = reading ? "site.settings.read" : "site.settings.write";
  const scope: EditingAuthorizationScope = reading ? { siteId } : { siteId, livePreviewWrite: true };
  try {
    if (await adapter.authorize(actor, capability, scope) !== true) return fail("forbidden", 403);
  } catch { return fail("host_failure", 503); }
  const host = adapter.livePreview!;
  if (reading) {
    if (request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
    let result: unknown;
    try { result = await host.read(actor, siteId); }
    catch { return fail("host_failure", 503); }
    if (result === null) return fail("not_found", 404);
    try { return response(parseEditingLivePreviewSnapshot(result, true)); }
    catch { return fail("host_contract_violation", 502); }
  }
  let input;
  try { input = parseEditingLivePreviewWriteInput(await readBody(request, 8 * 1024)); }
  catch { return fail("invalid_request", 400); }
  let result: unknown;
  try { result = await host[action](actor, siteId, input); }
  catch { return fail("host_failure", 503); }
  try {
    const source = record(result, "$result");
    if (exactKeys(source, ["status"])) {
      if (source.status === "forbidden") return fail("forbidden", 403);
      if (source.status === "conflict") return fail("version_conflict", 409);
    }
    return response(action === "issue"
      ? parseEditingLivePreviewIssued(source, input.expectedVersion, true)
      : parseEditingLivePreviewDisabled(source, input.expectedVersion, true));
  } catch { return fail("host_contract_violation", 502); }
}

export function createPageEditingApi(adapter: PageEditingHostAdapter, options: PageEditingApiOptions = {}): (request: Request) => Promise<Response> {
  const basePath = editingApiBasePath(options.basePath);
  return async (request) => {
    const url = new URL(request.url);
    if (url.hash || url.pathname !== url.pathname.normalize("NFC")) return fail("invalid_request", 400);
    const discoveryMatch = new RegExp(`^${basePath}/sites/([^/]+)/capabilities$`, "u").exec(url.pathname);
    if (discoveryMatch) {
      if (request.method !== "GET") return fail("method_not_allowed", 405);
      const siteStylesFeature = url.search === `?features=${SITE_STYLES_FEATURE}`;
      if (url.search && !siteStylesFeature || request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
      let siteId: string;
      try { siteId = identifier(decodeURIComponent(discoveryMatch[1]!), "$siteId"); }
      catch { return fail("invalid_request", 400); }
      // Hosts opt into the site-wide draft/published style operations as one capability.
      if (siteStylesFeature && !adapter.siteStyles) return fail("invalid_request", 400);
      let actor: EditingActor | null;
      try { actor = await adapter.authenticate(request); }
      catch { return fail("host_failure", 503); }
      if (!actor) return fail("authentication_required", 401);
      if (!validActor(actor)) return fail("host_contract_violation", 502);
      const operations: EditingDiscoveredOperation[] = [];
      for (const operation of EDITING_OPERATIONS) {
        const styleOperation = SITE_STYLES_OPERATION_IDS.includes(operation.id as typeof SITE_STYLES_OPERATION_IDS[number]);
        if (styleOperation && !siteStylesFeature) continue;
        if (!supportsOperation(adapter, operation)) continue;
        try {
          const siteWideStyleWrite = operation.id === "site.styles.publish";
          const scope: EditingAuthorizationScope = operation.id === "site.publication-history" ? { siteId, sitePublicationHistory: true }
            : operation.id === "site.live-preview.issue" || operation.id === "site.live-preview.disable" ? { siteId, livePreviewWrite: true }
              : { siteId };
          const allowed = siteWideStyleWrite
            ? await adapter.authorize(actor, "site.settings.write", { siteId }) === true && await adapter.authorize(actor, "pages.publish", { siteId }) === true
            : (await Promise.all(operationCapabilities(operation).map((capability) => adapter.authorize(actor, capability, scope)))).some(Boolean);
          if (!allowed) continue;
          let discoveredOperation: EditingDiscoveredOperation = operation;
          if (adapter.pageCmsBindings === true && (operation.id === "pages.apply" || operation.id === "pages.inspect" || operation.id === "pages.read")) {
            discoveredOperation = withPageCmsBindingsCapability(operation as PageBindingOperation, adapter.pageNodeNames === true);
          } else if (adapter.pageNodeNames === true && (operation.id === "pages.apply" || operation.id === "pages.save")) {
            discoveredOperation = withPageNodeNameCapability(operation as PageWriteOperation);
          }
          operations.push(discoveredOperation);
        }
        catch { return fail("host_failure", 503); }
      }
      if (operations.length === 0) return fail("forbidden", 403);
      return response({ apiVersion: "v1", siteId, operations });
    }
    const sitePublicationMatch = new RegExp(`^${basePath}/sites/([^/]+)/operations/(site\\.publication-changes|site\\.publication-history|site\\.publication-rollback|site\\.publication-preview|site\\.publish)$`, "u").exec(url.pathname);
    if (sitePublicationMatch) {
      let siteId: string;
      try { siteId = identifier(decodeURIComponent(sitePublicationMatch[1]!), "$siteId"); }
      catch { return fail("invalid_request", 400); }
      if (url.search) return fail("invalid_request", 400);
      const operation = EDITING_OPERATIONS.find((item) => item.id === sitePublicationMatch[2]);
      if (!operation || !supportsOperation(adapter, operation)) return fail("not_found", 404);
      if (request.method !== operation.method) return fail("method_not_allowed", 405);
      if ((operation.id === "site.publication-changes" || operation.id === "site.publication-history")
        ? request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))
        : false) return fail("invalid_request", 400);
      let actor: EditingActor | null;
      try { actor = await adapter.authenticate(request); }
      catch { return fail("host_failure", 503); }
      if (!actor) return fail("authentication_required", 401);
      if (!validActor(actor)) return fail("host_contract_violation", 502);
      const scope: EditingAuthorizationScope = operation.id === "site.publication-history" ? { siteId, sitePublicationHistory: true } : { siteId };
      try { if (await adapter.authorize(actor, operation.capability, scope) !== true) return fail("forbidden", 403); }
      catch { return fail("host_failure", 503); }

      if (operation.id === "site.publication-history") {
        let result: EditingSitePublicationHistory | null;
        try { result = await adapter.readSitePublicationHistory!(actor, siteId); }
        catch { return fail("host_failure", 503); }
        if (result === null) return fail("not_found", 404);
        if (!result || result.currentReleaseId !== null && !validVersion(result.currentReleaseId)
          || !Array.isArray(result.releases) || result.releases.length > 50) return fail("host_contract_violation", 502);
        const releases = [];
        for (const release of result.releases) {
          if (!release || typeof release !== "object" || !validVersion(release.releaseId)
            || typeof release.createdAt !== "string" || release.createdAt.length > 40 || !Number.isFinite(Date.parse(release.createdAt))
            || release.actorName !== null && (typeof release.actorName !== "string" || release.actorName.length > 130)
            || release.changedPaths !== null && (!Array.isArray(release.changedPaths) || release.changedPaths.length > 100
              || release.changedPaths.some((path: unknown) => typeof path !== "string" || path.length > 512))
            || release.changedPathCount !== null && (!Number.isSafeInteger(release.changedPathCount) || release.changedPathCount < 0 || release.changedPathCount > 100_000)
            || typeof release.current !== "boolean") return fail("host_contract_violation", 502);
          releases.push({ releaseId: release.releaseId, createdAt: release.createdAt, actorName: release.actorName,
            changedPaths: release.changedPaths, changedPathCount: release.changedPathCount, current: release.current });
        }
        return response({ currentReleaseId: result.currentReleaseId, releases });
      }

      if (operation.id === "site.publication-changes") {
        let result: EditingPublicationChanges | null;
        try { result = await adapter.readPublicationChanges!(actor, siteId); }
        catch { return fail("host_failure", 503); }
        if (result === null) return fail("not_found", 404);
        if (!result || !exactKeys(result as unknown as Record<string, unknown>, ["version", "changes"])
          || !validVersion(result.version) || !Array.isArray(result.changes) || result.changes.length > 1003) return fail("host_contract_violation", 502);
        for (const change of result.changes) {
          if (!change || typeof change !== "object") return fail("host_contract_violation", 502);
          if (change.kind === "page") {
            const target = change.target && pageTarget(change.target.siteId, change.target.pageId, change.target.locale);
            if (!exactKeys(change as unknown as Record<string, unknown>, ["kind", "target", "title", "path", "reason"])
              || !target || target.siteId !== siteId || typeof change.title !== "string" || change.title.length > 500
              || typeof change.path !== "string" || change.path.length > 512
              || !["new", "draft", "path", "visibility"].includes(change.reason)) return fail("host_contract_violation", 502);
          } else if (change.kind === "shared") {
            if (!exactKeys(change as unknown as Record<string, unknown>, ["kind", "id", "label", "appliesToAllPages"])
              || typeof change.id !== "string" || change.id.length > 80 || typeof change.label !== "string" || change.label.length > 200
              || change.appliesToAllPages !== true) return fail("host_contract_violation", 502);
          } else return fail("host_contract_violation", 502);
        }
        return response(result);
      }

      if (operation.id === "site.publication-rollback") {
        let body: Record<string, unknown> | null;
        try { body = await readBody(request, 8 * 1024); } catch { return fail("invalid_request", 400); }
        if (!body || !exactKeys(body, ["expectedVersion", "releaseId"])
          || !validVersion(body.expectedVersion) || !validVersion(body.releaseId)) return fail("invalid_request", 400);
        let result: EditingSitePublicationRollbackResult;
        try { result = await adapter.rollbackSitePublication!(actor, siteId, { expectedVersion: body.expectedVersion, releaseId: body.releaseId }); }
        catch { return fail("host_failure", 503); }
        if (result?.status === "conflict") return fail("version_conflict", 409);
        if (result?.status === "not_found") return fail("not_found", 404);
        if (!result || result.status !== "rolled_back" || !validVersion(result.releaseId)) return fail("host_contract_violation", 502);
        return response({ status: "rolled_back", releaseId: result.releaseId, publicationTarget: readEditingPublicationTarget(result.publicationTarget) });
      }

      let body: Record<string, unknown> | null;
      try { body = await readBody(request, 128 * 1024); } catch { return fail("invalid_request", 400); }
      if (!body || !validVersion(body.expectedVersion)) return fail("invalid_request", 400);
      let input: EditingSitePublishInput;
      if (body.scope === "selection") {
        const selection = publicationSelectionInput(body);
        if (!selection) return fail("invalid_request", 400);
        input = { expectedVersion: body.expectedVersion, ...selection };
      } else if (body.scope === "migration-pages") {
        if (!exactKeys(body, ["expectedVersion", "scope", "pages"]) || !Array.isArray(body.pages)
          || body.pages.length < 1 || body.pages.length > 20) return fail("invalid_request", 400);
        try {
          const pages = body.pages.map((page) => {
            if (!page || typeof page !== "object" || Array.isArray(page) || !exactKeys(page, ["pageId", "locale"])) throw new Error("invalid page target");
            return { pageId: identifier(page.pageId, "$pageId"), locale: localeCode(page.locale, "$locale") };
          });
          if (new Set(pages.map(({ pageId, locale }) => pageId + "\u0000" + locale)).size !== pages.length) return fail("invalid_request", 400);
          input = { expectedVersion: body.expectedVersion, scope: "migration-pages", pages };
        } catch { return fail("invalid_request", 400); }
      } else if (body.scope === "migration-finalize") {
        if (!exactKeys(body, ["expectedVersion", "scope"])) return fail("invalid_request", 400);
        input = { expectedVersion: body.expectedVersion, scope: "migration-finalize" };
      } else {
        // scope を省略した呼出しは、全変更を公開する。
        if (!exactKeys(body, ["expectedVersion"])) return fail("invalid_request", 400);
        input = { expectedVersion: body.expectedVersion };
      }
      if (operation.id === "site.publication-preview") {
        if (input.scope === "migration-pages" || input.scope === "migration-finalize") return fail("invalid_request", 400);
        let preview: EditingSitePublicationPreviewResult | EditingSitePublishResult;
        try { preview = await adapter.prepareSitePublicationPreview!(actor, siteId, input); }
        catch { return fail("host_failure", 503); }
        if (preview && typeof preview === "object" && "url" in preview) {
          const safeUrl = (value: unknown) => {
            if (typeof value !== "string" || value.length > 2048) return false;
            try { const parsed = new URL(value); return parsed.protocol === "https:" && !parsed.username && !parsed.password; } catch { return false; }
          };
          if (!exactKeys(preview as unknown as Record<string, unknown>, ["url", "expiresAt", "affectedUrls", "warnings"])
            || !safeUrl(preview.url) || typeof preview.expiresAt !== "string" || !Number.isFinite(Date.parse(preview.expiresAt))
            || !Array.isArray(preview.affectedUrls) || preview.affectedUrls.length > 1000 || preview.affectedUrls.some((url) => !safeUrl(url))
            || !Array.isArray(preview.warnings) || preview.warnings.length > 100 || preview.warnings.some((warning) =>
              !warning || !(EDITOR_RELEASE_WARNING_CODES as readonly string[]).includes(warning.code)
              || typeof warning.message !== "string" || warning.message.length > 1000)) return fail("host_contract_violation", 502);
          return response(preview);
        }
        const failed = preview as EditingSitePublishResult;
        if (failed?.status === "conflict") return fail("version_conflict", 409);
        if (failed?.status === "invalid") return response({ error: "validation_failed", reason: failed.reason, problems: failed.problems }, 422);
        if (failed?.status === "failed") return response(failed, 503);
        return fail("host_contract_violation", 502);
      }
      let result: EditingSitePublishResult;
      try { result = await adapter.publishSiteNow!(actor, siteId, input); }
      catch { return fail("host_failure", 503); }
      if (!result || typeof result !== "object" || !["released", "failed", "invalid", "conflict"].includes(result.status)) return fail("host_contract_violation", 502);
      if (result.status === "conflict") return fail("version_conflict", 409);
      if (result.status === "invalid") {
        const problemKeys = ["message", "locale", "collectionId", "itemId", "fieldId"];
        return typeof result.reason === "string" && result.reason.length <= 1000 && Array.isArray(result.problems) && result.problems.length <= 100
          && result.problems.every((problem) => problem && typeof problem === "object" && Object.keys(problem).every((key) => problemKeys.includes(key))
            && Object.values(problem).every((value) => typeof value === "string" && value.length <= 1000))
          ? response({ error: "validation_failed", reason: result.reason, problems: result.problems }, 422) : fail("host_contract_violation", 502);
      }
      if (result.status === "failed") {
        return typeof result.failedUrl === "string" && result.failedUrl.length <= 512
          && typeof result.message === "string" && result.message.length <= 1000 ? response(result) : fail("host_contract_violation", 502);
      }
      if (!Array.isArray(result.urls) || result.urls.length > 1000 || result.urls.some((value) => {
        if (typeof value !== "string" || value.length > 2048) return true;
        try { const parsed = new URL(value); return parsed.protocol !== "https:" || !!parsed.username || !!parsed.password; } catch { return true; }
      }) || !Number.isSafeInteger(result.elapsedMs) || result.elapsedMs < 0 || result.elapsedMs > 600_000
        || !Array.isArray(result.warnings) || result.warnings.length > 100 || result.warnings.some((warning) =>
          !warning || !(EDITOR_RELEASE_WARNING_CODES as readonly string[]).includes(warning.code) || typeof warning.message !== "string" || warning.message.length > 1000)) {
        return fail("host_contract_violation", 502);
      }
      return response({ ...result, publicationTarget: readEditingPublicationTarget(result.publicationTarget) });
    }
    const livePreviewMatch = new RegExp(`^${basePath}/sites/([^/]+)/operations/site\\.live-preview\\.(read|issue|disable)$`, "u").exec(url.pathname);
    if (livePreviewMatch) {
      let siteId: string;
      try { siteId = identifier(decodeURIComponent(livePreviewMatch[1]!), "$siteId"); }
      catch { return fail("invalid_request", 400); }
      if (url.search) return fail("invalid_request", 400);
      const action = livePreviewMatch[2] as LivePreviewAction;
      if (typeof adapter.livePreview?.[action] !== "function") return fail("not_found", 404);
      return handleEditingLivePreview(adapter, request, siteId, action);
    }
    const siteStylesMatch = new RegExp(`^${basePath}/sites/([^/]+)/operations/(site\\.styles\\.(?:read|edit|publish))$`, "u").exec(url.pathname);
    if (siteStylesMatch) {
      let siteId: string;
      try { siteId = identifier(decodeURIComponent(siteStylesMatch[1]!), "$siteId"); }
      catch { return fail("invalid_request", 400); }
      if (url.search) return fail("invalid_request", 400);
      const operation = EDITING_OPERATIONS.find((item) => item.id === siteStylesMatch[2]);
      if (!operation || !supportsOperation(adapter, operation)) return fail("not_found", 404);
      if (request.method !== operation.method) return fail("method_not_allowed", 405);
      let actor: EditingActor | null;
      try { actor = await adapter.authenticate(request); }
      catch { return fail("host_failure", 503); }
      if (!actor) return fail("authentication_required", 401);
      if (!validActor(actor)) return fail("host_contract_violation", 502);
      try {
        if (operation.id === "site.styles.read") {
          if (await adapter.authorize(actor, "site.settings.read", { siteId }) !== true) return fail("forbidden", 403);
        } else {
          if (await adapter.authorize(actor, "site.settings.write", { siteId }) !== true) return fail("forbidden", 403);
          if (operation.id === "site.styles.publish" && await adapter.authorize(actor, "pages.publish", { siteId }) !== true) return fail("forbidden", 403);
        }
      } catch { return fail("host_failure", 503); }
      if (operation.id === "site.styles.read") {
        if (request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
        let raw: unknown;
        try { raw = await adapter.siteStyles!.read(actor, siteId); }
        catch { return fail("host_failure", 503); }
        if (raw === null) return fail("not_found", 404);
        try { return response(parseEditingSiteStylesSnapshot(raw)); }
        catch { return fail("host_contract_violation", 502); }
      }
      let body: Record<string, unknown> | null;
      try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
      if (!body) return fail("invalid_request", 400);
      if (operation.id === "site.styles.edit") {
        let input;
        try { input = parseEditingSiteStylesEditRequest(body); } catch { return fail("invalid_request", 400); }
        if (input.edits.some((edit) => edit.type === "scripts")) {
          try {
            if (await adapter.authorize(actor, "site.settings.write", { siteId, siteScriptsWrite: true }) !== true) return fail("forbidden", 403);
          } catch { return fail("host_failure", 503); }
        }
        let result;
        try { result = await adapter.siteStyles!.edit(actor, siteId, input); }
        catch (error) { return siteStylesEditFailure(error); }
        if (result.status === "conflict") return fail("version_conflict", 409);
        try { return response(parseEditingSiteStylesEditResult(result, input.expectedVersion)); }
        catch { return fail("host_contract_violation", 502); }
      }
      let input;
      try { input = parseEditingSiteStylesPublishRequest(body); } catch { return fail("invalid_request", 400); }
      let result;
      try { result = await adapter.siteStyles!.publish!(actor, siteId, input); } catch { return fail("host_failure", 503); }
      if (result.status === "conflict") return fail("version_conflict", 409);
      try { return response(parseEditingSiteStylesPublishResult(result, input.expectedPublishedVersion)); }
      catch { return fail("host_contract_violation", 502); }
    }
    const localizationMatch = new RegExp(`^${basePath}/sites/([^/]+)/operations/(localization\\.[a-z.]+)$`, "u").exec(url.pathname);
    if (localizationMatch) {
      let siteId: string;
      try { siteId = identifier(decodeURIComponent(localizationMatch[1]!), "$siteId"); }
      catch { return fail("invalid_request", 400); }
      const operation = editingLocalizationOperation(localizationMatch[2]!);
      if (!operation || typeof adapter.localization?.[operation.id] !== "function") return fail("not_found", 404);
      return handleEditingLocalization(adapter, request, url, siteId, operation);
    }
    const releaseSetMatch = new RegExp(`^${basePath}/sites/([^/]+)/operations/(pages\\.release-set-plan|pages\\.release-set|pages\\.release-set-status)(?:/([^/]+))?$`, "u").exec(url.pathname);
    if (releaseSetMatch) {
      let siteId: string;
      try { siteId = identifier(decodeURIComponent(releaseSetMatch[1]!), "$siteId"); }
      catch { return fail("invalid_request", 400); }
      let operationId: string | undefined;
      try { operationId = releaseSetMatch[3] === undefined ? undefined : decodeURIComponent(releaseSetMatch[3]); }
      catch { return fail("invalid_request", 400); }
      const operation = EDITING_OPERATIONS.find((item) => item.id === releaseSetMatch[2]);
      if (!operation || !supportsOperation(adapter, operation)) return fail("not_found", 404);
      if (request.method !== operation.method) return fail("method_not_allowed", 405);
      if (url.search) return fail("invalid_request", 400);
      if (operation.id === "pages.release-set-status" && (!operationId || !validOperationId(operationId))
        || operation.id !== "pages.release-set-status" && operationId !== undefined) return fail("invalid_request", 400);
      let actor: EditingActor | null;
      try { actor = await adapter.authenticate(request); }
      catch { return fail("host_failure", 503); }
      if (!actor) return fail("authentication_required", 401);
      if (!validActor(actor)) return fail("host_contract_violation", 502);
      if (operation.id === "pages.release-set-status") {
        if (request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
        let allowed: boolean;
        try { allowed = await adapter.authorize(actor, "pages.read", { siteId }) === true; }
        catch { return fail("host_failure", 503); }
        if (!allowed) return fail("forbidden", 403);
        let status: EditingPageReleaseSetStatus | null;
        try { status = await adapter.readPageReleaseSetStatus!(actor, siteId, operationId!); }
        catch { return fail("host_failure", 503); }
        if (!status) return response({ status: "unknown", operationId });
        if (status.operationId !== operationId || !["unknown", "received", "completed"].includes(status.status)) return fail("host_contract_violation", 502);
        if (status.status === "completed") {
          if (!Number.isInteger(status.httpStatus) || status.httpStatus < 100 || status.httpStatus > 599
            || !status.result || typeof status.result !== "object" || Array.isArray(status.result)) return fail("host_contract_violation", 502);
          if (status.httpStatus === 200 && !pageReleaseSetApplyResult(status.result, siteId, operationId!)) return fail("host_contract_violation", 502);
          return response({ status: status.status, operationId, httpStatus: status.httpStatus, result: status.result });
        }
        if (!exactKeys(status, ["status", "operationId"])) return fail("host_contract_violation", 502);
        return response({ status: status.status, operationId });
      }
      let body: Record<string, unknown> | null;
      try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
      if (!body || body.siteId !== siteId || !validOperationId(body.operationId)) return fail("invalid_request", 400);
      const items = pageReleaseSetItems(body.items, siteId);
      if (!items) return fail("invalid_request", 400);
      if (operation.id === "pages.release-set-plan") {
        if (!exactKeys(body, ["siteId", "operationId", "items"])) return fail("invalid_request", 400);
      } else if (!exactKeys(body, ["siteId", "operationId", "confirmationToken", "items"]) || !validVersion(body.confirmationToken)) {
        return fail("invalid_request", 400);
      }
      for (const item of items) {
        let allowed: boolean;
        try { allowed = await adapter.authorize(actor, "pages.publish", item.target) === true; }
        catch { return fail("host_failure", 503); }
        if (!allowed) return fail("forbidden", 403);
      }
      if (operation.id === "pages.release-set-plan") {
        let prepared: EditingPageReleaseSetPrepareResult;
        try { prepared = await adapter.preparePageReleaseSet!(actor, siteId, body.operationId, items); }
        catch { return fail("host_failure", 503); }
        if (!prepared || !["prepared", "conflict", "invalid", "not_found", "duplicate", "publication_in_progress"].includes(prepared.status)) return fail("host_contract_violation", 502);
        if (prepared.status === "conflict") return fail("version_conflict", 409);
        if (prepared.status === "invalid") return fail("invalid_request", 400);
        if (prepared.status === "not_found") return fail("not_found", 404);
        if (prepared.status === "duplicate") return fail("duplicate_operation", 409);
        if (prepared.status === "publication_in_progress") return fail("site_publication_in_progress", 409);
        const plan = prepared.plan as unknown;
        if (!plan || typeof plan !== "object" || Array.isArray(plan)) return fail("host_contract_violation", 502);
        const source = plan as Record<string, unknown>;
        const planItems = pageReleaseSetItems(source.items, siteId);
        let site: EditorSite | null;
        try { site = await adapter.releaseSite!(actor, siteId); }
        catch { return fail("host_failure", 503); }
        if (!exactKeys(source, ["siteId", "operationId", "confirmationToken", "domain", "items"]) || source.siteId !== siteId
          || source.operationId !== body.operationId || !validVersion(source.confirmationToken) || !isSafeHttpsOrigin(source.domain)
          || !planItems || !samePageReleaseSetItems(items, planItems) || !site || site.id !== siteId || !Array.isArray(site.domains) || !site.domains.includes(source.domain)) {
          return fail("host_contract_violation", 502);
        }
        return response({ plan: { siteId, operationId: source.operationId, confirmationToken: source.confirmationToken, domain: source.domain, items: planItems } });
      }
      let applied: EditingPageReleaseSetApplyResult;
      try { applied = await adapter.publishPageReleaseSet!(actor, siteId, { operationId: body.operationId,
        confirmationToken: body.confirmationToken as string, items }); }
      catch { return fail("host_failure", 503); }
      if (!applied || !["completed", "publishing", "conflict", "invalid", "not_found", "duplicate", "publication_in_progress"].includes(applied.status)) return fail("host_contract_violation", 502);
      if (applied.status === "conflict") return fail("version_conflict", 409);
      if (applied.status === "invalid") return fail("invalid_request", 400);
      if (applied.status === "not_found") return fail("not_found", 404);
      if (applied.status === "duplicate") return fail("duplicate_operation", 409);
      if (applied.status === "publication_in_progress") return fail("site_publication_in_progress", 409);
      const result = pageReleaseSetApplyResult(applied, siteId, body.operationId, items);
      if (!result) return fail("host_contract_violation", 502);
      return response(result);
    }
    const siteSettingsMatch = new RegExp(`^${basePath}/sites/([^/]+)/operations/(site\\.breakpoints\\.(?:read|save))$`, "u").exec(url.pathname);
    if (siteSettingsMatch) {
      let siteId: string;
      try { siteId = identifier(decodeURIComponent(siteSettingsMatch[1]!), "$siteId"); }
      catch { return fail("invalid_request", 400); }
      const operation = EDITING_OPERATIONS.find((item) => item.id === siteSettingsMatch[2]);
      if (!operation || !supportsOperation(adapter, operation)) return fail("not_found", 404);
      if (request.method !== operation.method) return fail("method_not_allowed", 405);
      if (url.search) return fail("invalid_request", 400);
      let actor: EditingActor | null;
      try { actor = await adapter.authenticate(request); }
      catch { return fail("host_failure", 503); }
      if (!actor) return fail("authentication_required", 401);
      if (!validActor(actor)) return fail("host_contract_violation", 502);
      let allowed: boolean;
      try { allowed = await adapter.authorize(actor, operation.capability, { siteId }) === true; }
      catch { return fail("host_failure", 503); }
      if (!allowed) return fail("forbidden", 403);
      if (operation.id === "site.breakpoints.read") {
        if (request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
        let snapshot: EditorBreakpointSettingsSnapshot | null;
        try { snapshot = await adapter.readBreakpointSettings!(actor, siteId); }
        catch { return fail("host_failure", 503); }
        if (!snapshot) return fail("not_found", 404);
        if (!validVersion(snapshot.version)) return fail("host_contract_violation", 502);
        let settings: EditorBreakpointSettings;
        try { settings = parseBreakpointSettings(snapshot.settings); }
        catch { return fail("host_contract_violation", 502); }
        return response({ settings, version: snapshot.version });
      }
      let body: Record<string, unknown> | null;
      try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
      if (!body || !exactKeys(body, ["expectedVersion", "settings"]) || !validVersion(body.expectedVersion)) return fail("invalid_request", 400);
      let settings: EditorBreakpointSettings;
      try { settings = parseBreakpointSettings(body.settings); }
      catch { return fail("invalid_request", 400); }
      let result: EditorBreakpointSettingsSaveResult;
      try { result = await adapter.saveBreakpointSettings!(actor, siteId, body.expectedVersion, settings); }
      catch { return fail("host_failure", 503); }
      if (!result || typeof result !== "object" || !["saved", "conflict"].includes(result.status)) return fail("host_contract_violation", 502);
      if (result.status === "conflict") return fail("version_conflict", 409);
      if (!validVersion(result.version)) return fail("host_contract_violation", 502);
      return response({ status: "saved", version: result.version });
    }
    const cmsMatch = new RegExp(`^${basePath}/sites/([^/]+)/operations/(cms\\.(?:schema|list|read|create|save|publish-plan|publish|operation-status))(?:/([^/]+))?(?:/([^/]+))?$`, "u").exec(url.pathname);
    if (cmsMatch) {
      let siteId: string;
      try { siteId = identifier(decodeURIComponent(cmsMatch[1]!), "$siteId"); }
      catch { return fail("invalid_request", 400); }
      if (url.search) return fail("invalid_request", 400);
      const operation = EDITING_OPERATIONS.find((item) => item.id === cmsMatch[2]);
      if (!operation || !supportsOperation(adapter, operation)) return fail("not_found", 404);
      if (request.method !== operation.method) return fail("method_not_allowed", 405);
      const isOperationStatus = operation.id === "cms.operation-status";
      let rawCollectionId: string | undefined, rawItemId: string | undefined;
      try {
        rawCollectionId = isOperationStatus || cmsMatch[3] === undefined ? undefined : decodeURIComponent(cmsMatch[3]);
        rawItemId = isOperationStatus || cmsMatch[4] === undefined ? undefined : decodeURIComponent(cmsMatch[4]);
      } catch { return fail("invalid_request", 400); }
      const collectionId = rawCollectionId === undefined ? undefined : cmsCollectionId(rawCollectionId);
      const itemId = rawItemId === undefined ? undefined : cmsItemId(rawItemId);
      if (rawCollectionId !== undefined && !collectionId || rawItemId !== undefined && !itemId) return fail("invalid_request", 400);
      let actor: EditingActor | null;
      try { actor = await adapter.authenticate(request); }
      catch { return fail("host_failure", 503); }
      if (!actor) return fail("authentication_required", 401);
      if (!validActor(actor)) return fail("host_contract_violation", 502);
      const scope: EditingAuthorizationScope = { siteId, ...(collectionId ? { collectionId } : {}), ...(itemId ? { itemId } : {}) };
      let allowed: boolean;
      try { allowed = await adapter.authorize(actor, operation.capability, scope) === true; }
      catch { return fail("host_failure", 503); }
      if (!allowed) return fail("forbidden", 403);

      if (operation.id === "cms.schema") {
        if (cmsMatch[3] !== undefined || cmsMatch[4] !== undefined || request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
        let schema: ReturnType<typeof parseCollectionSchemaResult>;
        try { schema = parseCollectionSchemaResult(await adapter.readCmsSchema!(actor, siteId)); }
        catch { return fail("host_contract_violation", 502); }
        if (schema.status === "forbidden") return fail("forbidden", 403);
        return response({ collections: schema.collections });
      }
      if (operation.id === "cms.operation-status") {
        if (collectionId !== undefined || itemId !== undefined || cmsMatch[4] !== undefined || !cmsMatch[3]) return fail("invalid_request", 400);
        let operationId: string;
        try { operationId = decodeURIComponent(cmsMatch[3]); }
        catch { return fail("invalid_request", 400); }
        if (!validOperationId(operationId) || request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
        let status: EditingCmsOperationStatus | null;
        try { status = await adapter.readCmsOperationStatus!(actor, siteId, operationId); }
        catch { return fail("host_failure", 503); }
        if (!status) return response({ status: "unknown", operationId });
        if (status.operationId !== operationId || !["unknown", "received", "completed"].includes(status.status)) return fail("host_contract_violation", 502);
        if (status.status === "completed") {
          if (!Number.isInteger(status.httpStatus) || status.httpStatus < 100 || status.httpStatus > 599
            || !status.result || typeof status.result !== "object" || Array.isArray(status.result)) return fail("host_contract_violation", 502);
          return response({ status: status.status, operationId, httpStatus: status.httpStatus, result: status.result });
        }
        if (status.status === "unknown" && !exactKeys(status, ["status", "operationId"])
          || status.status === "received" && !exactKeys(status, ["status", "operationId"])) return fail("host_contract_violation", 502);
        return response({ status: status.status, operationId });
      }
      if (!collectionId) return fail("invalid_request", 400);
      if (operation.id === "cms.list") {
        if (itemId !== undefined || request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
        let raw: unknown;
        try { raw = await adapter.listCmsItems!(actor, siteId, collectionId); }
        catch { return fail("host_failure", 503); }
        if (!raw) return fail("not_found", 404);
        let result: ReturnType<typeof parseCollectionListResult>;
        try { result = parseCollectionListResult(raw, collectionId); }
        catch { return fail("host_contract_violation", 502); }
        if (result.status === "forbidden") return fail("forbidden", 403);
        return response({ collectionId: result.collectionId, items: result.items });
      }
      let definition: CollectionDefinition | "forbidden" | null;
      try { definition = await cmsDefinition(adapter, actor, siteId, collectionId); }
      catch { return fail("host_contract_violation", 502); }
      if (definition === "forbidden") return fail("forbidden", 403);
      if (!definition) return fail("not_found", 404);
      if (operation.id === "cms.read") {
        if (!itemId || request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
        let raw: unknown;
        try { raw = await adapter.readCmsItem!(actor, { siteId, collectionId, itemId }); }
        catch { return fail("host_failure", 503); }
        if (!raw) return fail("not_found", 404);
        let result: ReturnType<typeof parseCollectionItemResult>;
        try { result = parseCollectionItemResult(raw, definition, itemId); }
        catch { return fail("host_contract_violation", 502); }
        if (result.status === "forbidden") return fail("forbidden", 403);
        if (result.status === "not_found") return fail("not_found", 404);
        return response({ item: result.item });
      }
      if (operation.id === "cms.create") {
        if (itemId !== undefined) return fail("invalid_request", 400);
        if (!definition.capabilities.create) return fail("forbidden", 403);
        let body: Record<string, unknown> | null;
        try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
        if (!body || !exactKeys(body, ["operationId"]) || !validOperationId(body.operationId)) return fail("invalid_request", 400);
        let raw: unknown;
        try { raw = await adapter.createCmsItem!(actor, siteId, collectionId, body.operationId); }
        catch { return fail("host_failure", 503); }
        if (raw && typeof raw === "object" && !Array.isArray(raw) && (raw as Record<string, unknown>).status === "duplicate") return fail("duplicate_operation", 409);
        let result: ReturnType<typeof parseCollectionCreateResult>;
        try { result = parseCollectionCreateResult(raw, definition); }
        catch { return fail("host_contract_violation", 502); }
        if (result.status === "forbidden") return fail("forbidden", 403);
        if (result.status === "not_found") return fail("not_found", 404);
        return response({ item: result.item });
      }
      if (operation.id === "cms.save") {
        if (!itemId) return fail("invalid_request", 400);
        let body: Record<string, unknown> | null;
        try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
        if (!body || !exactKeys(body, ["expectedVersion", "operationId", "values"]) || !validVersion(body.expectedVersion) || !validOperationId(body.operationId)) return fail("invalid_request", 400);
        let values: CollectionValues;
        try { values = parseCollectionValues(body.values, definition); }
        catch { return fail("invalid_request", 400); }
        let raw: unknown;
        try { raw = await adapter.saveCmsItem!(actor, { siteId, collectionId, itemId }, body.expectedVersion, body.operationId, values); }
        catch { return fail("host_failure", 503); }
        if (raw && typeof raw === "object" && !Array.isArray(raw) && (raw as Record<string, unknown>).status === "duplicate") return fail("duplicate_operation", 409);
        let result: ReturnType<typeof parseCollectionSaveResult>;
        try { result = parseCollectionSaveResult(raw, definition, itemId); }
        catch { return fail("host_contract_violation", 502); }
        if (result.status === "forbidden") return fail("forbidden", 403);
        if (result.status === "not_found") return fail("not_found", 404);
        if (result.status === "invalid") return response({ error: "validation_failed", fields: result.errors }, 422);
        if (result.status === "conflict") return response({ error: "version_conflict", current: result.item }, 409);
        return response({ status: "saved", item: result.item });
      }
      if (!itemId) return fail("invalid_request", 400);
      const target = cmsTarget(siteId, collectionId, itemId);
      if (!target) return fail("invalid_request", 400);
      if (operation.id === "cms.publish-plan") {
        let body: Record<string, unknown> | null;
        try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
        if (!body || !exactKeys(body, body.redirect === undefined ? ["expectedVersion", "operationId"] : ["expectedVersion", "operationId", "redirect"])
          || !validVersion(body.expectedVersion) || !validOperationId(body.operationId) || body.redirect !== undefined && typeof body.redirect !== "boolean") return fail("invalid_request", 400);
        let prepared: EditingCmsPublishPrepareResult;
        try { prepared = await adapter.prepareCmsPublish!(actor, target, body.expectedVersion, body.operationId, body.redirect === undefined ? {} : { redirect: body.redirect }); }
        catch { return fail("host_failure", 503); }
        if (!prepared || typeof prepared !== "object" || !["prepared", "conflict", "invalid", "not_found", "duplicate"].includes(prepared.status)) return fail("host_contract_violation", 502);
        if (prepared.status === "conflict") return fail("version_conflict", 409);
        if (prepared.status === "invalid") {
          try {
            const invalid = parseCollectionPublishResult({ status: "invalid", errors: prepared.errors }, definition, itemId);
            return invalid.status === "invalid" ? response({ error: "validation_failed", fields: invalid.errors }, 422) : fail("host_contract_violation", 502);
          } catch { return fail("host_contract_violation", 502); }
        }
        if (prepared.status === "not_found") return fail("not_found", 404);
        if (prepared.status === "duplicate") return fail("duplicate_operation", 409);
        const plan = prepared.plan as unknown;
        if (!plan || typeof plan !== "object" || Array.isArray(plan)) return fail("host_contract_violation", 502);
        const value = plan as Record<string, unknown>;
        if (!exactKeys(value, value.redirect === undefined ? ["target", "expectedVersion", "operationId", "confirmationToken", "item"] : ["target", "expectedVersion", "operationId", "confirmationToken", "item", "redirect"])
          || value.redirect !== body.redirect || value.expectedVersion !== body.expectedVersion
          || value.operationId !== body.operationId || !validVersion(value.confirmationToken) || !value.target || typeof value.target !== "object" || Array.isArray(value.target)) return fail("host_contract_violation", 502);
        const planTarget = value.target as Record<string, unknown>;
        if (!exactKeys(planTarget, ["siteId", "collectionId", "itemId"]) || planTarget.siteId !== siteId || planTarget.collectionId !== collectionId || planTarget.itemId !== itemId) return fail("host_contract_violation", 502);
        let item: CollectionItem;
        try { item = parseCollectionItem(value.item, definition, itemId); }
        catch { return fail("host_contract_violation", 502); }
        if (item.version !== body.expectedVersion) return fail("host_contract_violation", 502);
        return response({ plan: { target, expectedVersion: body.expectedVersion, operationId: body.operationId, confirmationToken: value.confirmationToken, item,
          ...(value.redirect === undefined ? {} : { redirect: value.redirect as boolean }) } });
      }
      if (operation.id === "cms.publish") {
        let body: Record<string, unknown> | null;
        try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
        if (!body || !exactKeys(body, body.redirect === undefined ? ["expectedVersion", "operationId", "confirmationToken"] : ["expectedVersion", "operationId", "confirmationToken", "redirect"])
          || !validVersion(body.expectedVersion) || !validOperationId(body.operationId) || !validVersion(body.confirmationToken)
          || body.redirect !== undefined && typeof body.redirect !== "boolean") return fail("invalid_request", 400);
        let applied: EditingCmsPublishApplyResult;
        try { applied = await adapter.publishCmsItem!(actor, target, { expectedVersion: body.expectedVersion, operationId: body.operationId, confirmationToken: body.confirmationToken,
          ...(body.redirect === undefined ? {} : { redirect: body.redirect as boolean }) }); }
        catch { return fail("host_failure", 503); }
        if (!applied || typeof applied !== "object" || !["published", "publishing", "conflict", "invalid", "not_found", "duplicate"].includes(applied.status)) return fail("host_contract_violation", 502);
        if (applied.status === "conflict") return fail("version_conflict", 409);
        if (applied.status === "invalid") {
          try {
            const invalid = parseCollectionPublishResult({ status: "invalid", errors: applied.errors }, definition, itemId);
            return invalid.status === "invalid" ? response({ error: "validation_failed", fields: invalid.errors }, 422) : fail("host_contract_violation", 502);
          } catch { return fail("host_contract_violation", 502); }
        }
        if (applied.status === "not_found") return fail("not_found", 404);
        if (applied.status === "duplicate") return fail("duplicate_operation", 409);
        if (applied.operationId !== body.operationId) return fail("host_contract_violation", 502);
        let item: CollectionItem;
        try {
          const result = parseCollectionPublishResult({ status: applied.status, item: applied.item }, definition, itemId);
          if (result.status !== "published" && result.status !== "publishing") return fail("host_contract_violation", 502);
          item = result.item;
        }
        catch { return fail("host_contract_violation", 502); }
        return response({ status: applied.status, operationId: applied.operationId, item });
      }
      return fail("not_found", 404);
    }
    const assetMatch = new RegExp(`^${basePath}/sites/([^/]+)/operations/(assets\\.(?:list|usages|resolve|update|upload-intent|delete|restore))(?:/([^/]+)/([^/]+))?$`, "u").exec(url.pathname);
    if (assetMatch) {
      let siteId: string;
      try { siteId = identifier(decodeURIComponent(assetMatch[1]!), "$siteId"); }
      catch { return fail("invalid_request", 400); }
      const operation = EDITING_OPERATIONS.find((item) => item.id === assetMatch[2]);
      if (!operation || !supportsOperation(adapter, operation)) return fail("not_found", 404);
      if (request.method !== operation.method) return fail("method_not_allowed", 405);
      let reference: AssetReference | undefined;
      if (assetMatch[3] !== undefined || assetMatch[4] !== undefined) {
        let providerValue: string, assetValue: string;
        try { providerValue = decodeURIComponent(assetMatch[3] ?? ""); assetValue = decodeURIComponent(assetMatch[4] ?? ""); }
        catch { return fail("invalid_request", 400); }
        reference = editingAssetReference(providerValue, assetValue) ?? undefined;
        if (!reference || assetMatch[3] === undefined || assetMatch[4] === undefined) return fail("invalid_request", 400);
      }
      if (operation.id === "assets.list") {
        if (reference || request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
      } else if (operation.id === "assets.usages" || operation.id === "assets.update" || operation.id === "assets.delete" || operation.id === "assets.restore") {
        if (!reference) return fail("invalid_request", 400);
      } else if (reference) return fail("invalid_request", 400);
      const scope: EditingAuthorizationScope = { siteId, ...(reference ? { assetProvider: reference.provider, assetId: reference.id } : {}) };
      let actor: EditingActor | null;
      try { actor = await adapter.authenticate(request); }
      catch { return fail("host_failure", 503); }
      if (!actor) return fail("authentication_required", 401);
      if (!validActor(actor)) return fail("host_contract_violation", 502);
      let allowed: boolean;
      try { allowed = await adapter.authorize(actor, operation.capability, scope) === true; }
      catch { return fail("host_failure", 503); }
      if (!allowed) return fail("forbidden", 403);

      if (operation.id === "assets.list") {
        const query = assetListQuery(url, siteId);
        if (!query) return fail("invalid_request", 400);
        let raw: unknown;
        try { raw = await adapter.listAssets!(actor, query); }
        catch { return fail("host_failure", 503); }
        if (raw === null) return fail("not_found", 404);
        let result: ReturnType<typeof parseAssetListResult>;
        try { result = parseAssetListResult(raw, siteId); }
        catch { return fail("host_contract_violation", 502); }
        if (result.assets.some((asset) => query.provider !== undefined && asset.provider !== query.provider)) return fail("host_contract_violation", 502);
        return response(result);
      }
      if (operation.id === "assets.usages") {
        if (url.search || request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
        let raw: unknown;
        try { raw = await adapter.listAssetUsages!(actor, siteId, reference!); }
        catch { return fail("host_failure", 503); }
        try { return response({ usages: parseAssetUsages(raw) }); }
        catch { return fail("host_contract_violation", 502); }
      }
      if (operation.id === "assets.resolve") {
        if (url.search) return fail("invalid_request", 400);
        let body: Record<string, unknown> | null;
        try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
        if (!body || !exactKeys(body, ["references"]) || !Array.isArray(body.references) || body.references.length > ASSET_LIMITS.resolvedAssets) return fail("invalid_request", 400);
        let references: AssetReference[];
        try { references = body.references.map((value) => parseAssetReference(value)); }
        catch { return fail("invalid_request", 400); }
        let raw: unknown;
        try { raw = await adapter.resolveAssets!(actor, siteId, references); }
        catch { return fail("host_failure", 503); }
        let result: ResolvedAssetMap;
        try { result = parseResolvedAssets(raw); }
        catch { return fail("host_contract_violation", 502); }
        const requested = new Set(references.map((item) => `${item.provider}:${item.id}`));
        if (Object.keys(result).some((key) => !requested.has(key))) return fail("host_contract_violation", 502);
        return response({ assets: result });
      }
      if (operation.id === "assets.upload-intent") {
        if (url.search) return fail("invalid_request", 400);
        let body: Record<string, unknown> | null;
        try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
        if (!body || !exactKeys(body, ["name", "mimeType", "bytes", "folderId", "provider"]) || !validAssetName(body.name) || !validMimeType(body.mimeType)
          || !Number.isSafeInteger(body.bytes) || Number(body.bytes) < 1 || body.folderId !== null && typeof body.folderId !== "string"
          || body.folderId !== null && (() => { try { assetId(body.folderId, "$folderId"); return false; } catch { return true; } })()
          || typeof body.provider !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,79}$/u.test(body.provider)) return fail("invalid_request", 400);
        let raw: unknown;
        try { raw = await adapter.createAssetUploadIntent!(actor, siteId, { name: body.name, mimeType: body.mimeType, bytes: Number(body.bytes), folderId: body.folderId as string | null, provider: body.provider }); }
        catch { return fail("host_failure", 503); }
        try { return response(parseAssetUploadIntent(raw), 201); }
        catch { return fail("host_contract_violation", 502); }
      }
      if (operation.id === "assets.update") {
        if (url.search) return fail("invalid_request", 400);
        let body: Record<string, unknown> | null;
        try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
        if (!body || !exactKeys(body, ["expectedVersion", "changes"]) || !validVersion(body.expectedVersion) || !body.changes || typeof body.changes !== "object" || Array.isArray(body.changes)) return fail("invalid_request", 400);
        const changes = body.changes as Record<string, unknown>;
        const changeKeys = Object.keys(changes);
        if (!changeKeys.length || changeKeys.some((key) => !["name", "alt", "folderId"].includes(key))
          || Object.hasOwn(changes, "name") && !validAssetName(changes.name)
          || Object.hasOwn(changes, "alt") && (typeof changes.alt !== "string" || changes.alt.length > ASSET_LIMITS.altLength || /[\u0000-\u001f\u007f]/u.test(changes.alt))
          || Object.hasOwn(changes, "folderId") && changes.folderId !== null && (typeof changes.folderId !== "string" || (() => { try { assetId(changes.folderId, "$folderId"); return false; } catch { return true; } })())) return fail("invalid_request", 400);
        let raw: unknown;
        try { raw = await adapter.updateAsset!(actor, { siteId, reference: reference!, expectedVersion: body.expectedVersion, changes: changes as AssetUpdateRequest["changes"] }); }
        catch { return fail("host_failure", 503); }
        let result: AssetUpdateResult;
        try { result = parseAssetUpdateResult(raw, siteId); }
        catch { return fail("host_contract_violation", 502); }
        if (result.status === "saved" && (result.asset.provider !== reference!.provider || result.asset.id !== reference!.id)) return fail("host_contract_violation", 502);
        return response(result);
      }
      if (operation.id === "assets.delete" || operation.id === "assets.restore") {
        if (url.search) return fail("invalid_request", 400);
        let body: Record<string, unknown> | null;
        try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
        if (!body || !exactKeys(body, ["expectedVersion"]) || !validVersion(body.expectedVersion)) return fail("invalid_request", 400);
        let raw: unknown;
        try {
          const requestValue = { siteId, reference: reference!, expectedVersion: body.expectedVersion };
          raw = operation.id === "assets.delete" ? await adapter.deleteAsset!(actor, requestValue) : await adapter.restoreAsset!(actor, requestValue);
        } catch { return fail("host_failure", 503); }
        try { return response(operation.id === "assets.delete" ? parseAssetDeleteResult(raw) : parseAssetRestoreResult(raw)); }
        catch { return fail("host_contract_violation", 502); }
      }
      return fail("not_found", 404);
    }
    const pageManagementMatch = new RegExp(`^${basePath}/sites/([^/]+)/operations/(pages\\.(?:catalog|change|change-prepare|change-apply))$`, "u").exec(url.pathname);
    if (pageManagementMatch) {
      let siteId: string;
      try { siteId = identifier(decodeURIComponent(pageManagementMatch[1]!), "$siteId"); }
      catch { return fail("invalid_request", 400); }
      if (url.search) return fail("invalid_request", 400);
      const operation = EDITING_OPERATIONS.find((item) => item.id === pageManagementMatch[2]);
      if (!operation || !supportsOperation(adapter, operation)) return fail("not_found", 404);
      if (request.method !== operation.method) return fail("method_not_allowed", 405);
      let actor: EditingActor | null;
      try { actor = await adapter.authenticate(request); }
      catch { return fail("host_failure", 503); }
      if (!actor) return fail("authentication_required", 401);
      if (!validActor(actor)) return fail("host_contract_violation", 502);
      let allowed: boolean;
      try { allowed = await adapter.authorize(actor, operation.capability, { siteId }) === true; }
      catch { return fail("host_failure", 503); }
      if (!allowed) return fail("forbidden", 403);

      if (operation.id === "pages.catalog") {
        if (request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
        let catalog: EditingPageCatalog | null;
        try { catalog = await adapter.readPageCatalog!(actor, siteId); }
        catch { return fail("host_failure", 503); }
        if (!catalog) return fail("not_found", 404);
        if (!validVersion(catalog.version) || !Array.isArray(catalog.pages) || catalog.pages.length > 500) return fail("host_contract_violation", 502);
        const pages = catalog.pages.map((page) => catalogPage(page, siteId));
        if (pages.some((page) => page === null) || new Set(pages.map((page) => page && `${page.pageId}\u0000${page.locale}`)).size !== pages.length) return fail("host_contract_violation", 502);
        const etag = versionEtag(catalog.version);
        if (matchesIfNoneMatch(request.headers.get("If-None-Match"), etag)) return notModified(etag);
        return versionedResponse({ version: catalog.version, pages }, etag);
      }

      let body: Record<string, unknown> | null;
      try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
      if (!body || !validVersion(body.expectedVersion)) return fail("invalid_request", 400);
      const change = managementChange(body.change, siteId);
      if (!change) return fail("invalid_request", 400);
      if (operation.id === "pages.change") {
        if (!exactKeys(body, ["expectedVersion", "change"])) return fail("invalid_request", 400);
        let result;
        try { result = await adapter.changePageNow!(actor, siteId, body.expectedVersion, change); }
        catch { return fail("host_failure", 503); }
        if (result?.status === "conflict") return fail("version_conflict", 409);
        if (result?.status === "invalid") {
          // 理由のある誤りは、pages.apply・pages.save の validation_failed にそろえて返す。
          const { field, reason } = result;
          if (reason === undefined) return fail("invalid_request", 400);
          if (typeof reason !== "string" || !reason || reason.length > 400
            || field !== undefined && (typeof field !== "string" || !/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/u.test(field))) return fail("host_contract_violation", 502);
          return response({ error: "validation_failed", ...(field === undefined ? {} : { field }), reason }, 422);
        }
        const page = result?.status === "applied" ? catalogPage(result.page, siteId) : null;
        if (!page || page.locale !== (change.action === "create" ? change.locale : change.target.locale)
          || change.action !== "create" && page.pageId !== change.target.pageId
          || change.action === "visibility" && page.visibility !== change.visibility
          || (change.action === "create" || change.action === "update") && (page.title !== change.title || page.path !== change.path)) return fail("host_contract_violation", 502);
        return response({ status: "applied", page });
      }
      if (!validOperationId(body.operationId)) return fail("invalid_request", 400);
      if (operation.id === "pages.change-prepare") {
        if (!exactKeys(body, ["expectedVersion", "operationId", "change"])) return fail("invalid_request", 400);
        let prepared: EditingPageManagementPrepareResult;
        try { prepared = await adapter.preparePageChange!(actor, siteId, body.expectedVersion, body.operationId, change); }
        catch { return fail("host_failure", 503); }
        if (!prepared || typeof prepared !== "object" || !["prepared", "conflict", "invalid", "not_found", "duplicate"].includes(prepared.status)) return fail("host_contract_violation", 502);
        if (prepared.status === "conflict") return fail("version_conflict", 409);
        if (prepared.status === "invalid") return fail("invalid_request", 400);
        if (prepared.status === "not_found") return fail("not_found", 404);
        if (prepared.status === "duplicate") return fail("duplicate_operation", 409);
        const rawPlan = prepared.plan as unknown;
        if (!rawPlan || typeof rawPlan !== "object" || Array.isArray(rawPlan)) return fail("host_contract_violation", 502);
        const source = rawPlan as Record<string, unknown>;
        if (!exactKeys(source, ["expectedVersion", "operationId", "change", "confirmationToken", "domain", "impact"])
          || source.expectedVersion !== body.expectedVersion || source.operationId !== body.operationId || typeof source.confirmationToken !== "string" || !validVersion(source.confirmationToken)) {
          return fail("host_contract_violation", 502);
        }
        let site: EditorSite | null;
        try { site = await adapter.releaseSite!(actor, siteId); }
        catch { return fail("host_failure", 503); }
        if (!site || site.id !== siteId || !Array.isArray(site.domains) || site.domains.length === 0) return fail("host_contract_violation", 502);
        let checkedPlan: EditorPageChangePlan;
        try { checkedPlan = validatePageChangePlan(source, change, site); }
        catch { return fail("host_contract_violation", 502); }
        return response({ plan: { ...checkedPlan, expectedVersion: body.expectedVersion, operationId: body.operationId } });
      }

      if (!exactKeys(body, ["expectedVersion", "operationId", "confirmationToken", "change"]) || !validVersion(body.confirmationToken)) return fail("invalid_request", 400);
      let applied: EditingPageManagementApplyResult;
      try { applied = await adapter.applyPageChange!(actor, siteId, {
        expectedVersion: body.expectedVersion, operationId: body.operationId, confirmationToken: body.confirmationToken, change,
      }); }
      catch { return fail("host_failure", 503); }
      if (!applied || typeof applied !== "object" || !["applied", "conflict", "invalid", "not_found", "duplicate"].includes(applied.status)) return fail("host_contract_violation", 502);
      if (applied.status === "conflict") return fail("version_conflict", 409);
      if (applied.status === "invalid") return fail("invalid_request", 400);
      if (applied.status === "not_found") return fail("not_found", 404);
      if (applied.status === "duplicate") return fail("duplicate_operation", 409);
      const page = catalogPage(applied.page, siteId);
      if (applied.operationId !== body.operationId || !page || page.kind !== "page" || !page.path) return fail("host_contract_violation", 502);
      const matches = change.action === "create" ? page.title === change.title && page.path === change.path && page.visibility === "public" && page.published === false
        : change.action === "update" ? page.pageId === change.target.pageId && page.title === change.title && page.path === change.path
          : change.action === "delete" ? page.pageId === change.target.pageId
          : page.pageId === change.target.pageId && page.visibility === change.visibility;
      if (!matches) return fail("host_contract_violation", 502);
      return response({ status: "applied", operationId: applied.operationId, page });
    }
    const match = new RegExp(`^${basePath}/sites/([^/]+)/operations/(pages\\.(?:read|history|history-read|inspect|save|apply|preview-intent|restore|release-plan|release))/([^/]+)$`, "u").exec(url.pathname);
    if (!match) return fail("not_found", 404);
    let siteId: string, pageId: string, locale: string;
    try {
      siteId = decodeURIComponent(match[1]!); pageId = decodeURIComponent(match[3]!);
      if (!url.searchParams.has("locale") || url.searchParams.getAll("locale").length !== 1) return fail("invalid_request", 400);
      locale = url.searchParams.get("locale") ?? "";
    } catch { return fail("invalid_request", 400); }
    const target = pageTarget(siteId, pageId, locale);
    if (!target) return fail("invalid_request", 400);
    const operation = EDITING_OPERATIONS.find((item) => item.id === match[2]);
    if (!operation || ["pages.apply", "pages.history", "pages.history-read", "pages.preview-intent", "pages.restore"].includes(operation.id) && !supportsOperation(adapter, operation)) return fail("not_found", 404);
    let inspectQuery: PageInspectQuery | null = null;
    let historyCursor: string | undefined;
    if (operation.id === "pages.inspect") {
      const input: Record<string, unknown> = {};
      let repeated = false;
      url.searchParams.forEach((value, key) => {
        if (key === "locale") return;
        if (Object.hasOwn(input, key)) repeated = true;
        input[key] = value;
      });
      inspectQuery = repeated ? null : parsePageInspectQuery(input);
      if (!inspectQuery) return fail("invalid_request", 400);
    } else if (operation.id === "pages.history") {
      let repeated = false;
      url.searchParams.forEach((value, key) => {
        if (key === "locale") return;
        if (key !== "cursor" || historyCursor !== undefined || !value || value.length > 500 || /[\u0000-\u001f\u007f]/u.test(value)) repeated = true;
        else historyCursor = value;
      });
      if (repeated) return fail("invalid_request", 400);
    } else if (url.searchParams.size !== 1) return fail("invalid_request", 400);
    if (request.method !== operation.method) return fail("method_not_allowed", 405);
    let actor: EditingActor | null;
    try { actor = await adapter.authenticate(request); }
    catch { return fail("host_failure", 503); }
    if (!actor) return fail("authentication_required", 401);
    if (!validActor(actor)) return fail("host_contract_violation", 502);
    let allowed: boolean;
    try { allowed = await adapter.authorize(actor, operation.capability, target) === true; }
    catch { return fail("host_failure", 503); }
    if (!allowed) return fail("forbidden", 403);
    if (operation.id === "pages.history") {
      if (request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
      let raw: unknown;
      try { raw = await adapter.listPageHistory!(actor, target, historyCursor); }
      catch { return fail("host_failure", 503); }
      if (raw === null) return fail("not_found", 404);
      let page;
      try { page = parseRevisionPage(raw); }
      catch { return fail("host_contract_violation", 502); }
      const serialized = JSON.stringify(page);
      if (new TextEncoder().encode(serialized).byteLength > 512 * 1024) return fail("host_contract_violation", 502);
      return response(page);
    }
    if (operation.id === "pages.history-read") {
      let body: Record<string, unknown> | null;
      try { body = await readBody(request, 8 * 1024); }
      catch { return fail("invalid_request", 400); }
      if (!body || !exactKeys(body, ["id"]) || typeof body.id !== "string" || !body.id.length || body.id.length > 200 || /[\u0000-\u001f\u007f]/u.test(body.id)) return fail("invalid_request", 400);
      let raw: unknown;
      try { raw = await adapter.readPageHistoryRevision!(actor, target, body.id); }
      catch { return fail("host_failure", 503); }
      if (raw === null) return fail("not_found", 404);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail("host_contract_violation", 502);
      const history = raw as Record<string, unknown>;
      if (![Object.prototype, null].includes(Object.getPrototypeOf(history)) || !Object.hasOwn(history, "document")
        || Object.keys(history).some((key) => !["document", "siteStyles", "presentation"].includes(key))) return fail("host_contract_violation", 502);
      let siteStyles: SiteStyles | undefined;
      let presentation: unknown;
      try {
        if (history.siteStyles !== undefined) siteStyles = parseSiteStyles(history.siteStyles as SiteStyles);
      } catch { return fail("host_contract_violation", 502); }
      let context: PageEditingValidationContext;
      try { context = options.trustedPageStorage && history.presentation === undefined ? {} : await documentContext(adapter, actor, target); }
      catch { return fail("host_failure", 503); }
      let document: PageDocument;
      try {
        const validationContext = siteStyles === undefined ? context : { ...context, siteStyles };
        const trusted = options.trustedPageStorage ? trustedPageDocument(history.document, target) : null;
        if (options.trustedPageStorage && !trusted) return fail("host_contract_violation", 502);
        document = trusted ?? validatedDocument(history.document, validationContext);
      }
      catch { return fail("host_contract_violation", 502); }
      if (document.siteId !== target.siteId || document.pageId !== target.pageId || document.locale !== target.locale) return fail("host_contract_violation", 502);
      try {
        if (history.presentation !== undefined) presentation = parseSitePresentation(history.presentation, document, context.blocks);
      } catch { return fail("host_contract_violation", 502); }
      const result = { document, ...(siteStyles === undefined ? {} : { siteStyles }), ...(presentation === undefined ? {} : { presentation }) };
      if (new TextEncoder().encode(JSON.stringify(result)).byteLength > 4 * 1024 * 1024) return fail("host_contract_violation", 502);
      return response(result);
    }
    if (operation.id === "pages.apply") return handlePageApply(adapter.pageOperations!, adapter.pageNodeNames === true, adapter.pageCmsBindings === true, request, actor, target, options.maxPageBodyBytes);
    if (operation.id === "pages.preview-intent") {
      let body: Record<string, unknown> | null;
      try { body = await readBody(request, 128); } catch { return fail("invalid_request", 400); }
      if (!body || Object.keys(body).length !== 0) return fail("invalid_request", 400);
      let raw: EditingPagePreviewIntent | null;
      try { raw = await adapter.createPagePreviewIntent!(actor, target); }
      catch { return fail("host_failure", 503); }
      if (raw === null) return fail("not_found", 404);
      const intent = parsePagePreviewIntent(raw, url.origin);
      if (!intent) return fail("host_contract_violation", 502);
      return response(intent, 200, PAGE_PREVIEW_INTENT_HEADERS);
    }
    if (operation.id === "pages.restore") {
      let body: Record<string, unknown> | null;
      try { body = await readBody(request, 8 * 1024); } catch { return fail("invalid_request", 400); }
      if (!body || !exactKeys(body, ["expectedVersion", "revision"]) || !validVersion(body.expectedVersion)
        || !Number.isSafeInteger(body.revision) || Number(body.revision) < 1) return fail("invalid_request", 400);
      let result: EditingPageRestoreResult;
      try { result = await adapter.restorePageRevision!(actor, target, { expectedVersion: body.expectedVersion, revision: Number(body.revision) }); }
      catch { return fail("host_failure", 503); }
      if (!result || typeof result !== "object" || !["restored", "conflict", "not_found", "invalid"].includes(result.status)) return fail("host_contract_violation", 502);
      if (result.status === "conflict") return fail("version_conflict", 409);
      if (result.status === "not_found") return fail("not_found", 404);
      if (result.status === "invalid") return typeof result.message === "string" && result.message.length > 0 && result.message.length <= 400
        ? response({ error: "validation_failed", reason: result.message }, 422) : fail("host_contract_violation", 502);
      const source = result.snapshot as unknown;
      if (!source || typeof source !== "object" || Array.isArray(source) || ![Object.prototype, null].includes(Object.getPrototypeOf(source))) return fail("host_contract_violation", 502);
      const snapshot = source as EditingPageSnapshot;
      if (!validVersion(snapshot.version) || Object.values(Object.fromEntries(PAGE_OPERATION_VERSIONS.map((key) => [key, snapshot[key]]))).some((value) => value !== undefined && !validVersion(value))) return fail("host_contract_violation", 502);
      let context: PageEditingValidationContext;
      try { context = options.trustedPageStorage && snapshot.presentation === undefined ? {} : await documentContext(adapter, actor, target); }
      catch { return fail("host_failure", 503); }
      let document: PageDocument;
      try {
        const trusted = options.trustedPageStorage ? trustedPageDocument(snapshot.document, target) : null;
        if (options.trustedPageStorage && !trusted) return fail("host_contract_violation", 502);
        document = trusted ?? validatedDocument(snapshot.document, context);
      }
      catch { return fail("host_contract_violation", 502); }
      if (document.siteId !== target.siteId || document.pageId !== target.pageId || document.locale !== target.locale) return fail("host_contract_violation", 502);
      let cmsBindings: CmsPageBindingsDocument | null | undefined;
      if (adapter.pageCmsBindings) {
        try { cmsBindings = snapshot.cmsBindings == null ? snapshot.cmsBindings : parseCmsPageBindings(snapshot.cmsBindings, target); }
        catch { return fail("host_contract_violation", 502); }
      }
      let editorState: EditingPageEditorState | undefined, presentation: SitePresentation | undefined;
      try {
        if (snapshot.editorState !== undefined) editorState = parseEditingPageEditorState(snapshot.editorState);
        presentation = parseEditingPagePresentation(snapshot.presentation, snapshot.presentationVersion, document, context.blocks);
      } catch { return fail("host_contract_violation", 502); }
      const dependencies = Object.fromEntries(PAGE_OPERATION_VERSIONS.flatMap((key) => snapshot[key] === undefined ? [] : [[key, snapshot[key]]]));
      return response({ status: "restored", snapshot: { document, version: snapshot.version, ...dependencies,
        ...(editorState ? { editorState } : {}), ...(presentation ? { presentation } : {}), ...(cmsBindings === undefined ? {} : { cmsBindings }) } });
    }
    if (operation.id === "pages.read" || operation.id === "pages.inspect") {
      if (request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return fail("invalid_request", 400);
      let snapshot: EditingPageSnapshot | null;
      try { snapshot = await adapter.readPage(actor, target); }
      catch { return fail("host_failure", 503); }
      if (!snapshot) return fail("not_found", 404);
      if (!validVersion(snapshot.version)) return fail("host_contract_violation", 502);
      const dependencyFields = PAGE_OPERATION_VERSIONS;
      const dependencies = Object.fromEntries(dependencyFields.flatMap((key) => snapshot[key] === undefined ? [] : [[key, snapshot[key]]]));
      if (Object.values(dependencies).some((value) => !validVersion(value))) return fail("host_contract_violation", 502);
      const editorSnapshotRequest = operation.id === "pages.read" && request.headers.get("Accept") === EDITING_EDITOR_SNAPSHOT_ACCEPT;
      const readEtag = operation.id === "pages.read"
        ? versionEtag(JSON.stringify([target.siteId, target.pageId, target.locale, snapshot.version, dependencyFields.map((key) => snapshot[key] ?? null), editorSnapshotRequest]))
        : null;
      const readVary = "Authorization, Cookie, Accept";
      if (readEtag && matchesIfNoneMatch(request.headers.get("If-None-Match"), readEtag)) return notModified(readEtag, readVary);
      let context: PageEditingValidationContext;
      try {
        context = options.trustedPageStorage && operation.id === "pages.read" && !editorSnapshotRequest
          ? {} : await documentContext(adapter, actor, target);
      }
      catch { return fail("host_failure", 503); }
      let document: PageDocument;
      try {
        const trusted = options.trustedPageStorage ? trustedPageDocument(snapshot.document, target) : null;
        if (options.trustedPageStorage && !trusted) return fail("host_contract_violation", 502);
        document = trusted ?? validatedDocument(snapshot.document, context);
      }
      catch { return fail("host_contract_violation", 502); }
      if (document.siteId !== target.siteId || document.pageId !== target.pageId || document.locale !== target.locale) return fail("host_contract_violation", 502);
      let cmsBindings: CmsPageBindingsDocument | null | undefined;
      if (adapter.pageCmsBindings) {
        try { cmsBindings = snapshot.cmsBindings == null ? snapshot.cmsBindings : parseCmsPageBindings(snapshot.cmsBindings, target); }
        catch { return fail("host_contract_violation", 502); }
      }
      if (operation.id === "pages.inspect") {
        let inspected: Record<string, unknown>;
        try {
          inspected = inspectPageDocument(document, inspectQuery!, {
            ...(context.components ? { components: context.components } : {}),
            ...(context.siteStyles ? { siteStyles: context.siteStyles } : {})
          });
        } catch (error) {
          if (error instanceof PageInspectError) {
            const status = error.code === "invalid_cursor" || error.code === "invalid_request" ? 400
              : error.code === "node_not_found" ? 404 : 413;
            return fail(error.code, status);
          }
          return fail("host_contract_violation", 502);
        }
        const result = { ...inspected, version: snapshot.version, ...dependencies, ...(cmsBindings === undefined ? {} : { cmsBindings }) };
        if (new TextEncoder().encode(JSON.stringify(result)).byteLength > PAGE_INSPECT_LIMITS.maxResultBytes + 1024) return fail("result_too_large", 413);
        return response(result);
      }
      let editorSnapshot: Pick<EditingPageSnapshot, "editorState" | "presentation"> = {};
      if (editorSnapshotRequest && (snapshot.editorState !== undefined || snapshot.presentation !== undefined)) {
        try {
          const editorState = snapshot.editorState === undefined ? undefined : parseEditingPageEditorState(snapshot.editorState);
          const presentation = parseEditingPagePresentation(snapshot.presentation, snapshot.presentationVersion, document, context.blocks);
          editorSnapshot = { ...(editorState ? { editorState } : {}), ...(presentation ? { presentation } : {}) };
        } catch { return fail("host_contract_violation", 502); }
      }
      const result = { document, version: snapshot.version, ...dependencies, ...editorSnapshot, ...(cmsBindings === undefined ? {} : { cmsBindings }) };
      return readEtag ? versionedResponse(result, readEtag, readVary) : response(result);
    }
    if (operation.id === "pages.release-plan") {
      let body: Record<string, unknown> | null;
      try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
      const release = body && releaseRequest(body, target);
      if (!release) return fail("invalid_request", 400);
      let planResult: EditingPageReleasePrepareResult;
      let site: EditorSite | null;
      try {
        site = await adapter.releaseSite!(actor, target.siteId);
        if (!site || site.id !== target.siteId || !Array.isArray(site.domains) || site.domains.length === 0) return fail("host_contract_violation", 502);
        planResult = await adapter.preparePageRelease!(actor, release);
      } catch { return fail("host_failure", 503); }
      if (!planResult || typeof planResult !== "object" || !["prepared", "conflict", "publication_in_progress"].includes(planResult.status)) return fail("host_contract_violation", 502);
      if (planResult.status === "conflict") return fail("version_conflict", 409);
      if (planResult.status === "publication_in_progress") return fail("site_publication_in_progress", 409);
      if (!validReleasePlan(planResult.plan, release, site)) return fail("host_contract_violation", 502);
      return response({ plan: planResult.plan });
    }
    if (operation.id === "pages.release") {
      let body: Record<string, unknown> | null;
      try { body = await readBody(request); } catch { return fail("invalid_request", 400); }
      if (!body || !exactKeys(body, ["expectedVersion", "confirmationToken", "operationId"])
        || !validVersion(body.expectedVersion) || !validVersion(body.confirmationToken) || !validOperationId(body.operationId)) return fail("invalid_request", 400);
      let result: EditingPagePublishResult;
      try { result = await adapter.publishPage!(actor, target, { expectedVersion: body.expectedVersion, confirmationToken: body.confirmationToken, operationId: body.operationId }); }
      catch { return fail("host_failure", 503); }
      if (!result || typeof result !== "object" || !["released", "conflict", "publication_in_progress"].includes(result.status)) return fail("host_contract_violation", 502);
      if (result.status === "conflict") return fail("version_conflict", 409);
      if (result.status === "publication_in_progress") return fail("site_publication_in_progress", 409);
      if (result.status !== "released" || result.operationId !== body.operationId || !validVersion(result.version)) return fail("host_contract_violation", 502);
      let document: PageDocument;
      try {
        const trusted = options.trustedPageStorage ? trustedPageDocument(result.document, target) : null;
        if (options.trustedPageStorage && !trusted) return fail("host_contract_violation", 502);
        document = trusted ?? validatedDocument(result.document, await documentContext(adapter, actor, target));
      }
      catch { return fail("host_contract_violation", 502); }
      if (document.siteId !== target.siteId || document.pageId !== target.pageId || document.locale !== target.locale) return fail("host_contract_violation", 502);
      return response({ status: "released", operationId: result.operationId, version: result.version, document });
    }
    let body: Record<string, unknown> | null;
    try { body = await readBody(request, options.maxPageBodyBytes); } catch { return fail("invalid_request", 400); }
    if (!body || !exactKeys(body, ["expectedVersion", "document"]) || !validVersion(body.expectedVersion)) return fail("invalid_request", 400);
    let context: PageEditingValidationContext;
    try { context = await documentContext(adapter, actor, target); }
    catch { return fail("host_failure", 503); }
    let document: PageDocument;
    try { document = validatedDocument(body.document, context); }
    catch (error) {
      // 文書の検査に落ちた位置（path）と理由を返す。pages.apply の validation_failed（index と reason）にそろえる。
      const problem = pageDocumentProblem(error, body.document);
      return problem ? response({ error: "validation_failed", ...problem }, 422) : fail("invalid_request", 400);
    }
    if (document.siteId !== target.siteId || document.pageId !== target.pageId || document.locale !== target.locale) return fail("invalid_request", 400);
    if (adapter.pageNodeNames !== true && pageNodesHaveNames(document.body)) return fail("forbidden", 403);
    let result: EditingPageSaveResult;
    try { result = await adapter.savePage(actor, target, body.expectedVersion, document); }
    catch { return fail("host_failure", 503); }
    if (result.status === "conflict") return fail("version_conflict", 409);
    if (result.status === "invalid") return fail("invalid_request", 400);
    if (result.status !== "saved" || !validVersion(result.version)) return fail("host_contract_violation", 502);
    let savedDocument: PageDocument;
    try {
      const trusted = options.trustedPageStorage ? trustedPageDocument(result.document, target) : null;
      if (options.trustedPageStorage && !trusted) return fail("host_contract_violation", 502);
      savedDocument = trusted ?? validatedDocument(result.document, context);
    }
    catch { return fail("host_contract_violation", 502); }
    if (savedDocument.siteId !== target.siteId || savedDocument.pageId !== target.pageId || savedDocument.locale !== target.locale) return fail("host_contract_violation", 502);
    return response({ status: "saved", version: result.version, document: savedDocument });
  };
}
