import type { SiteStyles } from "./site-styles.js";
import type { BuilderDefinition } from "./builder.js";
import type { ComponentType, ReactNode } from "react";
import type { AssetLibraryAdapter, ResolvedAssetMap } from "./assets.js";
import type { BlockDefinition, ExternalFramePolicy } from "./react.js";
import type { PageKind, PageVisibility, SiteSettings } from "./pages.js";
import type { ComponentLibrary, ComponentNode, PageDocument, PublicPropValue, SitePresentation, StyleProperty, StyleValue } from "./types.js";
import type { EditorRecoveryStore, EditorRevisionEntry, EditorRevisionPage } from "./history.js";
import type { BlockLocalizationSchema, LocalizationLocale, LocalizationValue } from "./localization.js";
import type { EditingPageApplied, EditingPageApplyConflict, EditingPageApplyInput, PageOperationVersions, EditingPageReleaseSetApplyResult, EditingPageReleaseSetItem, EditingPageReleaseSetPlan, EditingPageReleaseSetStatus } from "./editing-api.js";
import type {
  EditorLocaleReleaseApplyRequest, EditorLocaleReleaseApplyResult, EditorLocaleReleasePlan, EditorLocaleReleasePrepareRequest, EditorLocaleReleaseState
} from "./locale-release-contract.js";
import type { EnglishPublication, EnglishPublicationRetryResult } from "./english-publication.js";
import type { BlankEmbedRegistry } from "./embeds.js";
import type { CmsImageOrigin, CmsPageBindingsDocument } from "./cms-page-bindings.js";
import type { CmsSchema } from "./cms-v2-schema.js";
import type { EditingSiteStylesRename, EditingSiteStylesUsage } from "./editing-site-styles.js";
export type { EnglishPublication, EnglishPublicationRetryResult, EnglishPublicationState } from "./english-publication.js";
export type { PageKind, PageVisibility, SiteSettings } from "./pages.js";
/** 言語全体の公開の型は locale-release-contract.ts に移した。互換のためここからも export する。 */
export type {
  EditorLocaleReleaseApplyRequest, EditorLocaleReleaseApplyResult, EditorLocaleReleasePlan, EditorLocaleReleasePrepareRequest, EditorLocaleReleaseState, EditorLocaleReleaseSummary
} from "./locale-release-contract.js";
export type { DocumentChange, EditorLibraryRecoveryEntry, EditorRecoveryEntry, EditorRecoveryStore, EditorRevisionEntry, EditorRevisionKind, EditorRevisionOperationSummary, EditorRevisionOperationType, EditorRevisionPage, StoredLibraryRecoveryEntry, StoredRecoveryEntry } from "./history.js";

export type EditorTarget = { siteId: string; pageId: string; locale: string };
/** ホストが許可する構造化データの種類。JSON-LD の中身はホストが生成する。 */
export type EditorStructuredDataPreset = { id: string; label: string; description?: string };
export type EditorSite = {
  id: string; name: string; /** 許可済み HTTPS origin（末尾 / なし）。 */ domains: readonly string[];
  structuredData?: readonly EditorStructuredDataPreset[];
  /** ホストがサイト単位で許可した外部 frame の HTTPS origin と path prefix。trusted policy の sources と交差させる。 */
  externalFrameSources?: readonly string[];
};
/** title はページ一覧の名前。任意項目を省いたホストは従来どおり動作する。 */
/**
 * ホストが公開サイトでの扱いを補足する表示。「未公開」の一語では誤解を招く状態（移行中で公開サイトは別の表示のまま等）を、
 * ページ一覧・ページ設定・サイト全体のコンポーネントに文字で出す。label は短い語、description はその意味と編集の影響。
 */
export type EditorPagePublication = { label: string; description: string };
export type EditorPage = EditorTarget & { title: string; path?: string; kind?: PageKind; visibility?: PageVisibility; published?: boolean;
  translationStatus?: "untranslated" | "available" | "source-newer"; publication?: EditorPagePublication; alternatePage?: Pick<EditorTarget, "pageId" | "locale"> };
export type EditorLocalizationPageState = "source" | "missing" | "translating" | "review-needed" | "reviewed" | "failed";
export type EditorLocalizationLanguageStatus = { state: EditorLocalizationPageState; changed?: number; published?: boolean };
export type EditorLocalizedPage = Omit<EditorPage, "locale"> & {
  /** A logical page appears once. Document locale spellings always come from config.documentLocales. */
  locales: Partial<Record<LocalizationLocale, EditorLocalizationLanguageStatus>>;
};
export type EditorTranslationJob = { state: "idle" | "queued" | "running" | "failed"; message?: string };
export type EditorLocalizationSiteSnapshot = {
  config: unknown;
  pages: readonly EditorLocalizedPage[];
  version: string;
  job?: EditorTranslationJob;
};
export type EditorLocalizationPageSnapshot = {
  /** Current authoritative source; never inferred from the selected target document. */
  sourceDocument: unknown;
  sourceVersion: string;
  overlay: unknown;
  /** Opaque host CAS version for commands and overlay persistence. */
  version: string;
  components?: unknown;
  blockLocalization?: BlockLocalizationSchema;
  previousSourceValues?: Readonly<Record<string, LocalizationValue>>;
  job?: EditorTranslationJob;
};
export type EditorLocalizationCommand =
  | { action: "request-translation"; target: EditorTarget; expectedSourceVersion: string; expectedVersion: string; expectedOverlayVersion: number }
  | { action: "adopt-candidate"; target: EditorTarget; unitId: string; candidateVersion: number; expectedSourceVersion: string; expectedVersion: string; expectedOverlayVersion: number }
  | { action: "review-current"; target: EditorTarget; unitId: string; expectedSourceVersion: string; expectedVersion: string; expectedOverlayVersion: number }
  | { action: "set-value"; target: EditorTarget; unitId: string; value: LocalizationValue; sourceFingerprint: string; expectedEntryVersion: number;
    expectedSourceVersion: string; expectedVersion: string; expectedOverlayVersion: number };
export type EditorLocalizationCommandResult = { status: "applied"; version: string } | { status: "conflict" };
export interface EditorLocalizationAdapter {
  /** 原文の保存localeが接続時に固定されているサイトだけ返す。翻訳APIの状態を使わず判定できる契約。 */
  sourceDocumentLocale?(siteId: string): string | undefined;
  readSite(siteId: string, signal: AbortSignal): Promise<EditorLocalizationSiteSnapshot>;
  readPage(target: EditorTarget, signal: AbortSignal): Promise<EditorLocalizationPageSnapshot>;
  command(request: EditorLocalizationCommand, signal: AbortSignal): Promise<EditorLocalizationCommandResult>;
  /** false のホストではページ単位の自動翻訳依頼を表示せず、手修正・候補採用・確認だけを使う。省略時は従来どおり表示する。 */
  requestPageTranslation?: false;
  /** Optional host-owned site-wide async translation queue. The library never calls a provider. */
  requestSiteTranslation?(request: { siteId: string; targetLocale: LocalizationLocale; expectedVersion: string }, signal: AbortSignal): Promise<EditorLocalizationCommandResult>;
  /** Optional host-owned whole-locale publication. All four methods are required to enable translated publication. */
  readRelease?(request: { siteId: string; locale: LocalizationLocale }, signal: AbortSignal): Promise<EditorLocaleReleaseState>;
  prepareRelease?(request: EditorLocaleReleasePrepareRequest, signal: AbortSignal): Promise<EditorLocaleReleasePlan>;
  applyRelease?(request: EditorLocaleReleaseApplyRequest, signal: AbortSignal): Promise<EditorLocaleReleaseApplyResult>;
  /** Applies a prepared whole-locale rollback; never a per-page numeric revision. */
  rollbackRelease?(request: EditorLocaleReleaseApplyRequest, signal: AbortSignal): Promise<EditorLocaleReleaseApplyResult>;
}
/** フィールドは props.name / attrs.href / children / style 等。* はノード全体。 */
export type EditorLock = { nodeId: string; fields: readonly string[]; reason: string };
/** 文書単位の表示ポリシー。認可の代わりではなく、ホストは書込 API 側でも同じ正本ポリシーを検証する。 */
export type EditorReadOnly = { reason: string; editUrl?: string; editLabel?: string };
export type EditorSnapshot = PageOperationVersions & {
  document: unknown;
  /** Omitted when the host has no CMS page binding capability. */
  cmsBindings?: CmsPageBindingsDocument | null;
  /** ホストが発行する opaque な楽観ロック値。 */
  version: string;
  /** false の場合、初回など保存済み下書きがなく公開確認を開始できない。省略時は従来の動作。 */
  hasSavedDraft?: boolean;
  locks?: readonly EditorLock[];
  releases?: readonly { revision: number; label: string }[];
  /** 省略時は従来どおり編集可能。ブラウザ退避や履歴からは復元せず、毎回ホストの現在値を使う。 */
  readOnly?: EditorReadOnly;
  /** 本文と独立した、同じ snapshot/version に対応する native site presentation。旧ホストは省略可。 */
  presentation?: unknown;
  /** 原文の公開とは独立した、ホスト所有の英語版公開処理の現在値。省略時は表示しない。 */
  englishPublication?: EnglishPublication;
};
export type EditorDocumentRead =
  | { readonly status: "modified"; readonly snapshot: EditorSnapshot; readonly etag?: string }
  | { readonly status: "not-modified"; readonly etag: string };
export type EditorSaveResult = {
  status: "saved";
  version: string;
  /** サーバーが保存時に採番した、送信文書より大きい revision。 */
  revision: number;
} | { status: "conflict" };
export type EditorReleaseRequest = {
  target: EditorTarget;
  expectedVersion: string;
  action: "publish" | "rollback";
  revision?: number;
  /** 公開確認時にエディターが表示している部品ライブラリの version。ホストは確認 token に結び付ける。 */
  componentsVersion?: string;
  /** presentation がある snapshot では必須。ホストは共有文書等の依存版も CAS する。 */
  presentationVersion?: string;
};
/** 公開確認に添える影響範囲。kind は共通部品・ページ・サイト設定。 */
export type EditorReleaseAffected = { kind: "shared" | "page" | "site"; name: string; detail?: string };
export const EDITOR_RELEASE_WARNING_CODES = [
  "missing-description", "missing-alt", "japanese-in-english", "duplicate-title", "duplicate-description", "broken-internal-link"
] as const;
export type EditorReleaseWarningCode = typeof EDITOR_RELEASE_WARNING_CODES[number];
/** ホストが出す code は EDITOR_RELEASE_WARNING_CODES。クライアントは知らない code も文字列のまま受け取り、message を表示する。 */
export type EditorReleaseWarning = { code: EditorReleaseWarningCode | (string & {}); message: string };
export type EditorReleasePlan = EditorReleaseRequest & {
  confirmationToken: string;
  domain: string;
  changes: readonly { path: string; before: string; after: string }[];
  /** このページの公開URL。domain から始まる完全な URL。 */
  url?: string;
  affected?: readonly EditorReleaseAffected[];
  warnings?: readonly EditorReleaseWarning[];
};
export type EditorReleaseResult = { status: "released"; snapshot: EditorSnapshot; url?: string; urls?: readonly string[]; elapsedMs?: number; warnings?: readonly EditorReleaseWarning[] } | { status: "conflict" };
/** `invalid` は、ホストが公開を止めた理由（予約済みの URL との衝突など）をスタッフ向けの文で返す。 */
export type ComponentLibrarySnapshot = {
  /** 検証前のライブラリ。まだないサイトでは revision: 1、components: [] の空ライブラリ。 */
  library: unknown;
  /** ホストが発行する opaque な楽観ロック値。 */
  version: string;
};
export type ComponentUsageEntry = {
  target: EditorTarget;
  title: string;
  /** 文書の種類（EditorPage.kind と同じ）。省略時はページ一覧の同じ文書の kind、無ければ page として扱う。 */
  role?: PageKind;
  /** template / shared の場合、その文書と一緒に表示される公開ページ数。 */
  reach?: number;
  /** 部品 ID ごとのインスタンス数（入れ子の部品経由を含む）。 */
  components: Readonly<Record<string, number>>;
  /** 保存済み下書きとは独立した、現在の公開版での配置数。 */
  publishedComponents?: Readonly<Record<string, number>>;
};
/** 保存はページの下書きと同じく、expectedVersion の比較・revision の採番・競合の変換をホストが原子的に行う。 */
export interface EditorComponentAdapter {
  /** 部品ライブラリの保存先がノードの名前を保持できる場合だけ true。 */
  nodeNames?: true;
  readLibrary(siteId: string, signal: AbortSignal): Promise<ComponentLibrarySnapshot>;
  /** trigger は自動保存のときだけ "autosave"（saveDraft と同じ）。 */
  saveLibrary(request: { siteId: string; library: ComponentLibrary; expectedVersion: string; trigger?: "autosave" }, signal: AbortSignal): Promise<EditorSaveResult>;
  /** 保存済みの下書きと、分かる場合は現在の公開版の使用状況。 */
  listUsage(siteId: string, signal: AbortSignal): Promise<readonly ComponentUsageEntry[]>;
}
export type EditorPageChange =
  | { action: "create"; siteId: string; locale: string; title: string; path: string }
  | { action: "duplicate"; source: EditorTarget; title: string; path: string }
  | { action: "update"; target: EditorTarget; title: string; path: string }
  | { action: "visibility"; target: EditorTarget; visibility: PageVisibility }
  /** 非公開で一度も公開していないページだけを消す（ホームは不可）。pageChangeActions に "delete" を出すホストだけが受け取る。 */
  | { action: "delete"; target: EditorTarget };
export type EditorPageImpact = {
  /** 変更前・変更後の公開URL（完全なURL）。 */
  before?: string;
  after?: string;
  redirect?: { from: string; to: string };
  linkedFrom: readonly { pageId: string; locale: string; title: string; count: number }[];
  navigation: readonly string[];
  notes: readonly string[];
};
export type EditorPageChangePlan = { change: EditorPageChange; confirmationToken: string; domain: string; impact: EditorPageImpact; expectedVersion?: string; operationId?: string };
export type EditorPageChangeResult = { status: "applied"; page: EditorPage; operationId?: string } | { status: "conflict" };
export type EditorSiteSettingsSnapshot = { settings: unknown; version: string; publishedVersion?: string; publishedStyles?: SiteStyles };
export type EditorSiteSettingsSaveResult = { status: "saved"; version: string; styles?: SiteStyles } | { status: "conflict" }
  | { status: "referenced"; usages: readonly EditingSiteStylesUsage[] };
export type EditorSiteStylesPublishResult = { status: "published"; version: string; styles: SiteStyles;
  urls: readonly string[]; elapsedMs: number; warnings: readonly EditorReleaseWarning[] }
  | { status: "failed"; failedUrl: string; message: string } | { status: "conflict" };
export type EditorBreakpointName = "Mini" | "Mobile" | "Tablet" | "Small" | "PC";
export type EditorBreakpointSettings = {
  /** mobile-first の最も狭い有効段。PC だけが有効な場合は PC。 */
  base: { name: EditorBreakpointName; previewWidth: number };
  /** base より広い有効段。PC は必須で、name と minWidth は狭い順。PC が base の場合は空。 */
  breakpoints: readonly { name: EditorBreakpointName; minWidth: number; previewWidth: number }[];
};
export type EditorBreakpointSettingsSnapshot = { settings: EditorBreakpointSettings; version: string };
export type EditorBreakpointSettingsSaveResult = { status: "saved"; version: string } | { status: "conflict" };
export type EditorApplyOperationsRequest = Omit<EditingPageApplyInput, "dryRun"> & { readonly target: EditorTarget };
export type EditorApplyOperationsResult = EditingPageApplied | EditingPageApplyConflict;

export type EditorCmsPreviewItem = { readonly collectionId: string; readonly itemId: string; readonly revision: string; readonly label: string };
export type EditorCmsListCanvas = (document: PageDocument, bindings: CmsPageBindingsDocument) => {
  document: PageDocument;
  origins: ReadonlyMap<string, string>;
  images?: ReadonlyMap<string, CmsImageOrigin>;
  /** 一覧の絞り込み後の項目数。0件表示の判定に使う。 */
  itemCount?: number;
} | undefined;

export interface EditorCmsBindingsAdapter {
  itemHref?(target: EditorTarget, item: Pick<CmsImageOrigin, "collectionId" | "itemId" | "fieldId">): string | undefined;
  /** 読み取った CMS 項目を、表示専用の文書へ展開する。返す関数は編集や保存を行わない。 */
  readListCanvas?(target: EditorTarget, signal: AbortSignal): Promise<EditorCmsListCanvas>;
  read(target: EditorTarget, signal: AbortSignal): Promise<{ schema: CmsSchema; items: readonly EditorCmsPreviewItem[] }>;
  preview(request: { target: EditorTarget; expectedVersion: string; document: PageDocument; cmsBindings: CmsPageBindingsDocument; item: EditorCmsPreviewItem }, signal: AbortSignal): Promise<PageDocument>;
}

/** 認証・認可・通信・公開処理は、認証済みホストの責務。 */
export interface EditorAdapter {
  /** Read-only preview resolution for hosts without an asset management UI. */
  assetResolver?: Pick<AssetLibraryAdapter, "resolveAssets">;
  listSites(signal: AbortSignal): Promise<readonly EditorSite[]>;
  listPages(siteId: string, signal: AbortSignal): Promise<readonly EditorPage[]>;
  /** form の送信成功後に選べるページ候補。省略時は完了先設定を接続しない。 */
  listFormCompletionPages?(target: EditorTarget, signal: AbortSignal): Promise<readonly EditorPage[]>;
  readDocument(target: EditorTarget, signal: AbortSignal): Promise<EditorSnapshot>;
  /** 文書本文を再取得せず、キャッシュ済みの未編集セッションをETagで再検証する。 */
  readDocumentIfChanged?(target: EditorTarget, etag: string | undefined, signal: AbortSignal): Promise<EditorDocumentRead>;
  cmsBindings?: EditorCmsBindingsAdapter;
  /** 保存に使う API の discover が pages.name を公開する場合だけ true を返す。 */
  discoverPageNodeNames?(target: EditorTarget, signal: AbortSignal): Promise<boolean>;
  /** trigger は自動保存のときだけ "autosave"。ホストは履歴の種類の区別に使える。 */
  saveDraft(request: { target: EditorTarget; document: PageDocument; expectedVersion: string; presentationVersion?: string; trigger?: "autosave";
    cmsBindings?: CmsPageBindingsDocument | null;
    /** Present for translated drafts; the host must CAS these values and persist only validated localized overlays. */
    localization?: { expectedSourceVersion: string; expectedVersion: string; expectedOverlayVersion: number };
  }, signal: AbortSignal): Promise<EditorSaveResult>;
  /** 原文ページに対する、操作 ID 付きの原子的な差分保存。 */
  applyOperations?(request: EditorApplyOperationsRequest, signal: AbortSignal): Promise<EditorApplyOperationsResult>;
  prepareRelease?(request: EditorReleaseRequest, signal: AbortSignal): Promise<EditorReleasePlan>;
  release?(request: EditorReleasePlan, signal: AbortSignal): Promise<EditorReleaseResult>;
  /** Same-site, multi-page publish. Hosts without all three methods keep the single-page UI. */
  prepareReleaseSet?(items: readonly EditingPageReleaseSetItem[], signal: AbortSignal): Promise<EditingPageReleaseSetPlan>;
  releaseSet?(plan: EditingPageReleaseSetPlan, signal: AbortSignal): Promise<EditingPageReleaseSetApplyResult>;
  releaseSetStatus?(operationId: string, signal: AbortSignal): Promise<EditingPageReleaseSetStatus>;
  /** 省略したホストでは英語公開状態の明示更新・安全な再試行を表示しない。本文や version は更新しない。 */
  englishPublication?: {
    refresh(target: EditorTarget, signal: AbortSignal): Promise<EnglishPublication | undefined>;
    retry(target: EditorTarget, signal: AbortSignal): Promise<EnglishPublicationRetryResult>;
  };
  /** 省略したホストでは部品機能を使わない。 */
  components?: EditorComponentAdapter;
  /** 省略したホストは従来どおり単言語で動作する。認証・永続化・翻訳providerはホストの責務。 */
  localization?: EditorLocalizationAdapter;
  /** false のホストでは update はページ名だけ。URL は表示のみ。 */
  pagePathEditable?: boolean;
  /** 省略時は全操作。部分接続するホストは対応する操作だけを宣言する。 */
  pageChangeActions?: readonly EditorPageChange["action"][];
  /** ページ操作の影響と確認 token。両方を実装した場合だけページ操作を表示する。 */
  changePageNow?(change: EditorPageChange, signal: AbortSignal, expectedVersion?: string): Promise<EditorPageChangeResult>;
  preparePageChange?(change: EditorPageChange, signal: AbortSignal): Promise<EditorPageChangePlan>;
  applyPageChange?(plan: EditorPageChangePlan, signal: AbortSignal): Promise<EditorPageChangeResult>;
  /** サイト共通の設定。version は楽観ロック用の opaque な値。 */
  readSiteSettings?(siteId: string, signal: AbortSignal): Promise<EditorSiteSettingsSnapshot>;
  /** false の場合、共通スタイルは編集できるがホスト所有のサイト公開メタデータは読み取り専用。 */
  siteSettingsMetadataEditable?: boolean;
  saveSiteSettings?(request: { siteId: string; settings: SiteSettings; expectedVersion: string;
    /** スタイル変更時の保存済み基準。共通の edit 操作へ差分化する。 */
    previousStyles?: SiteStyles;
    /** 定義の名前変更は、参照を書き換える同一 edit 操作の一部として送る。 */
    styleRenames?: readonly EditingSiteStylesRename[];
  }, signal: AbortSignal): Promise<EditorSiteSettingsSaveResult>;
  /** 保存済みのサイト共通スタイルを、全ページ共通の公開 pointer へ切り替える。 */
  publishSiteStyles?(request: { siteId: string; expectedDraftVersion: string; expectedPublishedVersion: string }, signal: AbortSignal): Promise<EditorSiteStylesPublishResult>;
  /** サイト単位の表示幅の段。PC は必須、ほかの段は任意で、base は最も狭い有効段。省略したホストでは PageEditorProps の値を読み取り専用で表示する。 */
  breakpointSettings?: {
    read(siteId: string, signal: AbortSignal): Promise<EditorBreakpointSettingsSnapshot>;
    save(request: { siteId: string; settings: EditorBreakpointSettings; expectedVersion: string }, signal: AbortSignal): Promise<EditorBreakpointSettingsSaveResult>;
  };
  /** 版履歴。新しい順で、続きは next を cursor に渡す。実装した場合だけ「履歴」を表示する。 */
  listRevisions?(request: { target: EditorTarget; cursor?: string }, signal: AbortSignal): Promise<EditorRevisionPage>;
  /** 共通スタイルを参照する版は、その版に対応する不変のスタイル snapshot も返す。 */
  readRevision?(request: { target: EditorTarget; id: string }, signal: AbortSignal): Promise<{ document: unknown; siteStyles?: SiteStyles; presentation?: unknown }>;
  /** 保存済みの状態に名前を付ける。ホストは expectedVersion を検証する。 */
  createSnapshot?(request: { target: EditorTarget; expectedVersion: string; label: string }, signal: AbortSignal): Promise<EditorSnapshotResult>;
}
export type EditorSnapshotResult = { status: "saved"; entry: EditorRevisionEntry } | { status: "conflict" };
export type EditorBlockEdit =
  | { readonly type: "prop"; readonly name: string; readonly value: PublicPropValue | undefined }
  /** 現在表示している幅の段へ書く。エディターが通常のstyle計画を使い、広い段と無関係な指定を保持する。 */
  | { readonly type: "slotStyle"; readonly slot: string; readonly values: Partial<Record<StyleProperty, StyleValue | undefined>> };
export type EditorBlockSettingsProps = {
  node: ComponentNode;
  target: EditorTarget;
  pagePath?: string;
  disabled: boolean;
  /** 選択中のブロックだけへ、複数のprop/slot styleを1回のUndoとして適用する。pathはホストUIへ渡さない。 */
  apply(edits: readonly EditorBlockEdit[]): string | undefined;
  /** 現在の画面幅で効くslot style。token参照は検証済みの実値へ解決する。 */
  slotStyle(slot: string): Readonly<Partial<Record<StyleProperty, StyleValue>>>;
  setProp(name: string, value: PublicPropValue | undefined): void;
  notify(message: string): void;
};
export type EditorBlockRegistry = Readonly<Record<string, BlockDefinition & {
  label?: string;
  defaultProps?: Record<string, PublicPropValue>;
  /** データ連動値。すべての同種ブロックへ適用し、理由を表示する。 */
  lockedProps?: Readonly<Record<string, string>>;
  /** 変更を許す見た目。"textStyle" は文字スタイルの適用、"states" は状態スタイル、"appear" は登場、"hidden" は幅別の非表示。省略時はすべて。props はスタイル操作から変えない。 */
  styleProperties?: readonly (StyleProperty | "textStyle" | "states" | "appear" | "hidden")[];
  /**
   * エディターのキャンバスと部品の縮小表示だけで使う描画。省略時は component。公開の描画（PageRenderer・SSR）は常に component を使う。
   * データの取得・課金・予約・保存などの副作用を起こさず、表示領域（data-nw-slot）の付け方は component と同じにし、現実的な見本を複数件（一覧なら 3 件ほど）表示する。
   */
  preview?: ComponentType<Record<string, PublicPropValue>>;
  /** trusted host の表示部品が子 iframe を使う場合、編集キャンバスの sandbox でスクリプト実行を許可する。 */
  previewUsesFrameScripts?: true;
  /** trusted host 固有の設定 UI。文書へは setProp で block contract の公開 props だけを書き込む。 */
  settings?: ComponentType<EditorBlockSettingsProps>;
  /** componentの既定「設定」タブをホスト固有の名前にする。 */
  settingsLabel?: string;
  /** ブロック本体を選んだときの既定の領域。この領域を直接選んだ場合も settings が開く。汎用の表示領域リストからは除外する。 */
  settingsSlot?: string;
}>>;
/** 従来のホスト指定用。サイト単位の保存には EditorBreakpointSettings を使う。 */
export type EditorBreakpoint = { minWidth: number; label: string; previewWidth?: number };
/**
 * 同じiframeへ表示する、ホスト所有の同期Reactプレビュー。文書を直接変更しない。
 * blocks・assets・presentation・externalFramePolicy は従来の描画（children）が使った入力で、ホストが同じ文書を自分の表示部品で
 * 描き直すときに `SitePageRenderer` / `PageRenderer` へそのまま渡せる。
 */
export type EditorCanvasPreviewProps = {
  /** 表示中の検証済み・展開済みの文書。編集中の訳と未保存の変更を含み、言語は document.locale。 */
  document: PageDocument;
  /** 未保存編集の基準版。共有部品の編集中は部品ライブラリの版、それ以外はページ下書きの版。 */
  baseVersion: string;
  /** 履歴表示で選択した版。ホストが同じ版の関連表示資源を選ぶために使う。 */
  historyRevision?: EditorRevisionEntry;
  /** キャンバスの表示幅（px）と、その幅が属する段。 */
  width: number;
  breakpoint: number | "base";
  mode: "edit" | "preview" | "history";
  readOnly: boolean;
  /** 従来の描画に使った登録ブロック。キャンバス用の preview を持つブロックは component を preview に置き換えてある。 */
  blocks: EditorBlockRegistry;
  /** 従来の描画に使った、ホストが解決した素材。 */
  assets: ResolvedAssetMap;
  /** 従来の描画に使った native presentation。共有枠・メニューの編集中はその内容を含む。presentation を持たないサイトでは渡さない。 */
  presentation?: SitePresentation;
  /** PageEditor に渡した外部枠の policy。 */
  externalFramePolicy?: ExternalFramePolicy;
  /** PageEditor に渡した Blank iframe registry。 */
  blankEmbeds?: BlankEmbedRegistry;
  /** PageEditor に渡した、別originの固定X投稿frame endpoint。 */
  xPostFrameUrl?: string;
  /** 従来の文書描画。編集文書を置き換えない場合はそのまま返せる。 */
  children: ReactNode;
};
export type EditorPerformanceOperation = "initial-load" | "page-switch" | "edit-render" | "save";

export type PageEditorProps = {
  adapter: EditorAdapter;
  /** 開発者向け計測。操作の開始時に呼ばれ、成功時に返された完了関数を呼ぶ。 */
  measurePerformance?: ((operation: EditorPerformanceOperation) => () => void) | undefined;
  /** 一覧から開く最初のページと言語。対象が一覧に無ければ通常の先頭ページを開く。 */
  initialTarget?: EditorTarget;
  /** サイト共通の設定をホストのダッシュボードで開く場合に指定する。 */
  siteSettingsInDashboard?: boolean;
  /** ホストが用意するサイト管理などの操作をサイトメニューに表示する。 */
  toolbarStart?: ReactNode;
  /** ホストが現在のページの補助操作をプレビュー画面に表示する。 */
  toolbarAction?: (context: { readonly target: EditorTarget | null; readonly pagePath: string | null }) => ReactNode;
  /**
   * サイト単位で公開するホストの「公開」。渡すと、右上のページ単位の公開と版の公開先への復元を出さず、これを置く。
   * `hold` は、未保存の編集など、今は公開できない理由。
   */
  publishControl?: (state: { readonly hold?: string; readonly target: EditorTarget | null }) => ReactNode;
  blocks?: EditorBlockRegistry;
  /** 信頼する外部サービスにだけorigin保持を許す、ホスト所有の実行時policy。 */
  externalFramePolicy?: ExternalFramePolicy;
  /** trusted host が承認した Blank iframe の固定 registry。未指定時は Blank を選択できない。 */
  blankEmbeds?: BlankEmbedRegistry;
  /** trusted host code が所有する、親documentとは別originの固定HTTPS X投稿frame endpoint。 */
  xPostFrameUrl?: string;
  /** 汎用の公開HTTPS URL埋め込みを新規追加パレットに表示する。既存nodeの表示・編集には影響しない。 */
  enableUrlEmbeds?: boolean;
  /** 標準の挿入・モーションカタログを同じ ID で置換、または新しい項目で拡張する。 */
  builder?: BuilderDefinition;
  /** Canvasと同じiframe内で描画する。予約・送信などの副作用を起こさず、未指定時は従来どおり。 */
  previewComponent?: ComponentType<EditorCanvasPreviewProps>;
  /** 新規配置できる登録ブロック。省略時は全件、空配列なら既存ブロックの編集だけを許可。 */
  insertableBlocks?: readonly string[];
  /** サイト別の素材ライブラリ。参照は安定させる。省略時は素材の UI を表示しない。 */
  assets?: AssetLibraryAdapter;
  /** 編集する幅の段。省略・不正時は タブレット 768px / PC 1280px。previewWidth はその段の表示用の幅。 */
  breakpoints?: readonly EditorBreakpoint[];
  /** 最も狭い段の表示用の幅。省略時は375px。 */
  mobilePreviewWidth?: number;
  /** 省略時は手動保存だけ。true は 2,000ms、delayMs は 100〜60,000ms。 */
  autosave?: boolean | { delayMs?: number };
  /** 端末内の緊急復元。省略時は端末へ何も保存しない。 */
  recovery?: EditorRecoveryStore;
};
