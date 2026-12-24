"use client";

import { Component, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { EditorPageRenderer, EditorSitePageRenderer } from "./editor-renderer.js";
import { NodeOwnerAttributesContext } from "./react.js";
import { parsePageDocument } from "./document.js";
import { CmsBindingsPanel, CmsCatalogContent, useCmsCatalog } from "./editor-cms-bindings.js";
import type { CmsCollection } from "./cms-v2-schema.js";
import type { CmsPageBindingsDocument, CmsPageListBinding } from "./cms-page-bindings.js";
import { contentPhotos } from "./editor-content-photos.js";
import { contentModeDesignMessage, isContentOperation } from "./editor-content-mode.js";
import { LayerContextMenu } from "./editor-layer-menu.js";
import { canvasCss, pageScopeKey } from "./css.js";
import { DocumentValidationError } from "./validation-utils.js";
import { acceptSavedRevision, BOX_GROUP_ID_PREFIX, BoxGroupLayoutChange, commitHistory, editDocument, effectiveLocks, fingerprint, lockReason, nodeAt, parseEditorReadOnly, sameTarget, travelHistory, validateReleasePlan, walkNodes, type BoxGroupOperation, type EditorOperation, type NodePath } from "./editor-model.js";
import { editorCss, historyCss, pagesCss } from "./editor-style.js";
import { styleEditorCss } from "./editor-style-css.js";
import { Field } from "./editor-fields.js";
import { StyleInspector, type InspectorTab } from "./editor-style-inspector.js";
import { differsFromWider, nodeDeclarationsAt, nodeStyleValueAt, styleWriteOperations, type StylePlanValues } from "./style-cascade.js";
import { SharedStyleLibrary, sharedTokenReason } from "./editor-shared-styles.js";
import { detachRemovedSiteStyles, parseSiteStyles, resolveComponentStyles, resolvePageStyles, resolvePageStylesForEditor, type SiteStyles } from "./site-styles.js";
import type { StyleState } from "./editor-style-motion.js";
import { createInsertionNode, resolveBuilderDefinition, type InsertionCategory } from "./builder.js";
import { breakpointSettingsFromLegacy, editingWidthLabel, editorTiers, hiddenAt, normalizeBreakpoints, tierForWidth, tierName } from "./style-model.js";
import { Dialog } from "./editor-dialog.js";
import { PageChangeDialog, PageSettings, PagePanel, ReleaseSearchSummary, SiteSettingsPanel, chooseSiteCover, coverReferences, pageChangeNotice, publicInfoMessage, useSiteSettings, type FieldOptions, type PageChangeStart, type PageTranslationStatus } from "./editor-pages.js";
import { PageReleaseSetDialog } from "./editor-release-set.js";
import { ConflictDialog, HistoryBar, HistoryDialogs, LibraryRecoveryBanner, RecoveryBanner, RecoveryCompareDialog, ReleaseAffected, SaveStatus, VersionPanel, autosaveDelay, classifySaveError, formatDateTime, isOffline, saveProblemNotice, saveStatus, targetKeyOf, useAutosave, useLibraryRecovery, useOnline, useRecovery, useVersionHistory, type LatestSnapshot, type RecoveryOffer, type SaveProblem } from "./editor-history.js";
import { isDirectlyEditable, readEditableChildren, readEditableText } from "./editor-rich-text.js";
import { isSafePublicLink } from "./validation-utils.js";
import type { ComponentUsageEntry, EditorBlockEdit, EditorBlockRegistry, EditorCanvasPreviewProps, EditorCmsListCanvas, EditorLocaleReleasePlan, EditorLocaleReleaseState, EditorLock, EditorPage, EditorPageChange, EditorReleasePlan, EditorReleaseRequest, EditorSite, EditorTarget, EnglishPublication, PageEditorProps } from "./editor-types.js";
import type { AssetReference, ComponentKind, ComponentLibrary, ComponentNode, ElementNode, IconName, InstanceNode, ItemListField, ItemListValue, PageDocument, PageNode, RichTextStylePart, SitePresentation, StyleDeclarations, StyleProperty, StyleValue } from "./types.js";
import { RichTextPartInspector, RichTextPartList, richTextEditable, richTextPartNode, richTextTargetIds } from "./rich-text-style-panel.js";
import { AssetLibraryPanel, BackgroundImageField, ImageSourceField, VideoSourceField, assetPlacement, socialImageProblem, useLocalAssetUsage, useResolvedAssets, type AssetAction, type AssetPicker } from "./editor-assets.js";
import { assetEditorCss, canvasAssetCss } from "./editor-assets-style.js";
import { uiColor } from "./ui-tokens.js";
import { assetKey, resolvedAsset, type LibraryAsset, type ResolvedAssetMap } from "./assets.js";
import { presentationAssetDocument } from "./presentation.js";
import { initializeSitePresentation, samePresentationRuntimeDocument } from "./presentation-runtime.js";
import { componentIssues, componentUsage, parseComponentLibrary, type ResolvedOrigin } from "./components.js";
import { bumpChangedComponentVersions, componentCreationLock, componentDocument, createComponentFromNode, duplicateComponent, removeComponent, renameComponent, setComponentKind, setComponentProp, withComponentDocument } from "./component-model.js";
import { ComponentBanner, ComponentDialogBody, ComponentPanel, ComponentSettings, CreateComponentSection, InstanceInspector, LibraryReloadDialogBody, MasterPropFields, SiteComponentBanner, SiteComponentSettings, componentDialogTitle, type ComponentDialogState, type InputRenderer } from "./component-panel.js";
import { BlockSlotInspector, BlockSlotList, applyToSlot, declaredSlot, previewRegistry, slotFromTarget, slotOperations } from "./block-slot-panel.js";
import { PseudoLayerInspector, PseudoWhenList, WhenInspector, type DecorationChoice } from "./pseudo-when-panel.js";
import { parseBlankEmbedRegistry } from "./embeds.js";
import { eligibleFormCompletionPages } from "./form-completion.js";
import {
  acceptSavedLibrary, commitLibrary, componentProblem, exposeComponentProp, fitsLibrary, libraryFingerprint, librarySessionFrom, mergeRecoveredLibrary, parseUsage, placementProblem, planLibraryReload,
  relabelComponentProp, releaseAffected, resolveCanvas, summarizeUsage, textStylePaths, travelLibrary, trimReloadedHistory, usageText, type LibraryReloadPlan, type LibrarySession, type RecoveredLibrary
} from "./component-session.js";
import { LanguageSelector, LocalizationPanel, editorLocalizationLocaleFor, localizationEditorCss, localizedOperationProblem, useEditorLocalization, type EditorLocalizationCommandOutcome, type EditorLocalizationManualBuffer } from "./editor-localization.js";
import { parseEditorLocaleReleaseApplyResult, parseEditorLocaleReleasePlan, parseEditorLocaleReleaseState } from "./editor-locale-release.js";
import { documentLocaleFor, validateLocalizedDocumentSave, type LocalizationLocale } from "./localization.js";
import { PAGE_OPERATION_LIMIT, pageNodesHaveNames, pageOperationChangesNodeNames, pageOperationUsesNodeNames } from "./editing-page-operations.js";
import { acceptAppliedOperations, canSendOperations, fallbackOperations, operationQueue as createOperationQueue, operationApplier, reviewOperationConflict, queuePageEdit, queuePageTravel } from "./editor-operation-queue.js";
import { editorSessionFrom, EditorSessionCache, readEditorSession, type EditorSession, type EditorSessionLoad } from "./editor-session.js";
import { canvasViewportHeight, elementTypeLabel, fitCanvasScale, layerContent, layerTypeLabel, pathForNodeId, projectLayers, visibleLayers, type LayerEntry } from "./layers.js";
import { LayerTreePanel } from "./editor-layers.js";
import { CanvasViewportToolbar, EditorWorkspace, InspectorTabs, PanelToggle, ViewportEdgeHandle, WorkspaceIcon, WorkspaceScaleSelect, viewportPresets, workspaceScales, type WorkspaceScale, type WorkspaceTab } from "./editor-workspace.js";
import { dispatchEditorShortcut, editorShortcuts, type ShortcutAction, type ShortcutCommand } from "./editor-shortcuts.js";
import { CommandPalette } from "./editor-command-palette.js";
import { CanvasSpacingHandles, canvasSpacingCss, type CanvasSpacingProperty } from "./editor-canvas-spacing.js";
import { indexedNodesById } from "./node-tree.js";
import {
  EDITOR_NODE_CLIPBOARD_MAX_LENGTH, EDITOR_NODE_CLIPBOARD_TYPE, createEditorNodeClipboard, normalizeNodeFragment, parseEditorNodeClipboard,
  readRememberedEditorNodeClipboard, rememberEditorNodeClipboard, type EditorNodeClipboard
} from "./editor-fragment.js";
import { workspaceCss } from "./editor-workspace-style.js";
import { iconCatalog } from "./icons.js";
import { parseEnglishPublication } from "./english-publication.js";
import { BreakpointSettingsDialog, breakpointPreview, useBreakpointSettings } from "./editor-breakpoints.js";
import { changeItemListRow, itemListRowProblem, projectedId, projectItemLists, type ItemListOrigin, type ItemListRowChange } from "./item-list.js";
import { ItemListPanel, ItemListRowPanel } from "./editor-item-list.js";
import { CanvasToggleTag, ToggleSettings, useCanvasToggles, type CanvasToggles } from "./editor-toggle.js";
import { convertItemListNode, isItemListConversionTarget } from "./item-list-conversion.js";
import { beginEditorPerformance, finishEditorPerformance, recordEditorReadPerformance, type EditorPerformanceMeasurement, type EditorPerformanceOutcome } from "./editor-performance.js";

const browserClipboardNodeType = `web ${EDITOR_NODE_CLIPBOARD_TYPE}`;

export type * from "./editor-types.js";
export { EditorSessionLoadError } from "./editor-session.js";
export type { EditorSession, EditorSessionLoad } from "./editor-session.js";
export type { LayerEntry, LayerKind, LayerLabels } from "./layers.js";
export type { LayerTreePanelProps } from "./editor-layers.js";
export { readEditorSession, projectLayers, pathForNodeId, visibleLayers, fitCanvasScale, canvasViewportHeight, LayerTreePanel };
const emptyBlocks: EditorBlockRegistry = {};
const paletteShortcut = editorShortcuts.find(({ action }) => action === "palette")!;
type Session = EditorSession;
const pageSaveChecks = new WeakMap<Session, { present: PageDocument; saved: string; dirty: boolean }>();
const needsPageSave = (session: Session) => {
  if (session.operationQueue.inFlight) return true;
  const present = session.history.present, cached = pageSaveChecks.get(session);
  if (cached?.present === present && cached.saved === session.saved) return cached.dirty;
  const dirty = session.cmsBindings !== undefined && JSON.stringify(session.cmsBindings) !== session.savedCmsBindings || fingerprint(present) !== session.saved;
  pageSaveChecks.set(session, { present, saved: session.saved, dirty });
  return dirty;
};
function editorSessionFreshness(session: Session): string {
  return JSON.stringify([session.version, session.saved, session.dependencyVersions, session.hasSavedDraft ?? null, session.locks, session.releases,
    session.readOnly ?? null, session.presentation?.version ?? null, session.englishPublication ?? null, session.cmsBindings ?? null]);
}
/** 部品を読み直す確認中の状態。library・page は確認を始めた時点の作業コピーの fingerprint（変わっていれば適用しない）。 */
type LibraryReload = { fresh: LibrarySession; plan: LibraryReloadPlan; library: string; page: string | undefined };
type Inspector = "element" | "page" | "site" | "localization";
/** 埋め込みの URL 欄に添える、使える URL の種類だけの短い補足。 */
const embedHint = (provider: string, blankReady: boolean): string | undefined => ({
  blank: blankReady ? undefined : "Blank 埋め込みが未接続です",
  map: "Google マップの「地図を埋め込む」の URL",
  youtube: "YouTube の動画 URL",
  vimeo: "Vimeo の動画 URL",
  facebook: "公開投稿の facebook.com URL",
  x: "公開ポストの x.com URL",
  instagram: "公開投稿・リールの instagram.com URL",
  lottie: "lottie.host の Asset link または /embed/ URL",
  url: "資格情報を含まない公開HTTPS URL"
} as Record<string, string | undefined>)[provider];
const englishPublicationLabels: Readonly<Record<EnglishPublication["state"], string>> = {
  "initial-release-required": "最初の英語版公開待ち",
  queued: "処理待ち",
  translating: "翻訳中",
  // 訳がそろわず英語版を出せない状態（確認の工程は 2026-11-12 に廃止）
  "review-required": "未翻訳",
  publishing: "公開中",
  published: "公開済み",
  withdrawn: "取り下げ",
  "retryable-failure": "失敗（再試行可能）",
  superseded: "新しい版に置換済み"
};

function EnglishPublicationBanner({ publication, busy, refresh, retry }: { readonly publication: EnglishPublication; readonly busy: "refresh" | "retry" | null; readonly refresh?: () => void; readonly retry?: () => void }) {
  if (publication.state === "published" || publication.state === "superseded") return null;
  const label = englishPublicationLabels[publication.state];
  const updated = publication.updatedAt ? new Date(publication.updatedAt).toLocaleString("ja-JP") : null;
  return <div className={`e-english-publication is-${publication.state}`} role="status" aria-live="polite">
    <span title={updated ? `更新 ${updated}` : undefined}><strong>英語版: {label}</strong></span>
    <span className="e-english-publication-actions">
      {refresh && <button type="button" className="e-small" disabled={busy !== null} aria-label="英語公開状態を更新" onClick={refresh}>{busy === "refresh" ? "更新中…" : "状態を更新"}</button>}
      {retry && <button type="button" className="e-small" disabled={busy !== null} onClick={retry}>{busy === "retry" ? "再試行中…" : "英語公開を再試行"}</button>}
    </span>
  </div>;
}
const textInspectorTabs: readonly WorkspaceTab<InspectorTab>[] = [
  { value: "text", label: "テキスト" }, { value: "box", label: "ボックス" }, { value: "transform", label: "変形" }, { value: "settings", label: "設定" }
];
const imageInspectorTabs: readonly WorkspaceTab<InspectorTab>[] = [
  { value: "image", label: "画像" }, { value: "box", label: "ボックス" }, { value: "transform", label: "変形" }, { value: "settings", label: "設定" }
];
const videoInspectorTabs: readonly WorkspaceTab<InspectorTab>[] = [
  { value: "image", label: "動画" }, { value: "box", label: "ボックス" }, { value: "transform", label: "変形" }, { value: "settings", label: "設定" }
];
const embedInspectorTabs: readonly WorkspaceTab<InspectorTab>[] = [
  { value: "settings", label: "埋め込み" }, { value: "box", label: "ボックス" }, { value: "transform", label: "変形" }
];
const iconInspectorTabs: readonly WorkspaceTab<InspectorTab>[] = [
  { value: "settings", label: "アイコン" }, { value: "text", label: "文字" }, { value: "box", label: "ボックス" }, { value: "transform", label: "変形" }
];
const formInspectorTabs: readonly WorkspaceTab<InspectorTab>[] = [
  { value: "settings", label: "フォーム" }, { value: "text", label: "文字" }, { value: "box", label: "ボックス" }, { value: "transform", label: "変形" }
];
const boxInspectorTabs: readonly WorkspaceTab<InspectorTab>[] = [
  { value: "box", label: "ボックス" }, { value: "transform", label: "変形" }, { value: "settings", label: "設定" }
];
const loopBoxInspectorTabs: readonly WorkspaceTab<InspectorTab>[] = [
  { value: "settings", label: "流れる帯" }, { value: "box", label: "ボックス" }, { value: "transform", label: "変形" }
];
const toggleInspectorTabs: readonly WorkspaceTab<InspectorTab>[] = [
  { value: "settings", label: "トグル" }, { value: "box", label: "ボックス" }, { value: "transform", label: "変形" }
];
/** 静的リストの行として繰り返す要素（リスト直下のひな形）か。 */
const isItemListRow = (document: PageDocument, path: NodePath): boolean => {
  const list = path.length > 1 ? nodeAt(document, path.slice(0, -1)) : undefined;
  return list?.type === "element" && !!list.itemList?.rows.length;
};
const itemListInspectorTabs: readonly WorkspaceTab<InspectorTab>[] = [
  ...boxInspectorTabs, { value: "data", label: "データ" }
];
const componentInspectorTabs: readonly WorkspaceTab<InspectorTab>[] = [
  { value: "settings", label: "設定" }, { value: "text", label: "テキスト" }, { value: "box", label: "ボックス" }, { value: "transform", label: "変形" }
];
const inspectorTabsFor = (node: PageNode | undefined): readonly WorkspaceTab<InspectorTab>[] => {
  if (node?.type === "component" || node?.type === "instance") return componentInspectorTabs;
  if (node?.type === "text") return textInspectorTabs;
  if (node?.type === "element" && node.icon) return iconInspectorTabs;
  if (node?.type === "element" && node.embed) return embedInspectorTabs;
  if (node?.type === "element" && node.interaction?.type === "loop-box") return loopBoxInspectorTabs;
  if (node?.type === "element" && node.itemList) return itemListInspectorTabs;
  if (node?.type === "element" && node.tag === "details") return toggleInspectorTabs;
  if (node?.type === "element" && node.tag === "video") return videoInspectorTabs;
  if (node?.type === "element" && (node.tag === "img" || node.tag === "picture")) return imageInspectorTabs;
  // SVG は画像の設定（差し替え・代替テキスト）を持たないので、空の「画像」タブを開かずボックスとして扱う。
  if (node?.type === "element" && node.tag === "svg") return boxInspectorTabs;
  if (node?.type === "element" && ["form", "label", "input", "textarea", "select", "option", "button", "fieldset", "legend"].includes(node.tag)) return formInspectorTabs;
  if (node?.type === "element" && (["p", "h1", "h2", "h3", "h4", "h5", "h6", "span", "a", "li", "strong", "em", "small", "blockquote", "figcaption", "time"].includes(node.tag) || node.children.length === 1 && node.children[0]?.type === "text")) return textInspectorTabs;
  return boxInspectorTabs;
};
const dropContainerTags = new Set(["div", "section", "article", "header", "footer", "main", "nav", "aside", "li", "figure", "blockquote", "form", "details"]);
/** 対象の後ろへ入れるか。見出しはトグルの先頭に固定なので、見出しの上に落としても直後へ入れる。 */
const dropsAfter = (node: PageNode, fraction: number) => fraction >= .5 || node.type === "element" && node.tag === "summary";
type Navigation = { type: "site"; id: string } | { type: "page"; target: EditorTarget }
  | { type: "inspector"; inspector: Inspector } | { type: "node"; path: NodePath; canvasId?: string }
  | { type: "localization-unit"; unitId: string; canvasId: string };
const message = (error: unknown) => error instanceof DocumentValidationError ? publicInfoMessage(error) ??
  (/nesting|parent|void element/.test(error.message) ? "この場所には要素を配置できません。別のセクションかボックスを選んでください。" : "文書のルールに合いません。URL・単位・親要素を確認してください。") :
  error instanceof Error ? error.message : "入力を適用できません。";
const releasePreparationNotice = (error: unknown): string => {
  const status = error && typeof error === "object" && "status" in error ? error.status : null;
  if (status === 409) return "公開する下書きの状態が変わりました。編集内容を保持しています。最新の文書を確認してから再試行してください。";
  if (status === 401) return "認証を確認してから、公開前の確認をやり直してください。編集内容は保持しています。";
  if (status === 403) return "公開する権限がありません。管理者に確認してください。編集内容は保持しています。";
  return "公開先と差分を確認できませんでした。接続を確認して再試行してください。編集内容は保持しています。";
};
const label = (node: PageNode, blocks: EditorBlockRegistry, names?: ReadonlyMap<string, string>) => node.type === "text" ? node.text.slice(0, 32) || "テキスト" : layerTypeLabel(node, { blocks: Object.fromEntries(Object.entries(blocks).map(([id, block]) => [id, block.label ?? "コンポーネント"])), ...(names ? { components: names } : {}) });
const destinationLabel = (node: Exclude<PageNode, { type: "text" }>, path: readonly number[], blocks: EditorBlockRegistry, names?: ReadonlyMap<string, string>) => {
  const depth = Math.max(0, path.length - 1), type = node.type === "element" ? elementTypeLabel[node.tag] : node.type === "component" ? "業務ブロック" : "コンポーネント", name = label(node, blocks, names);
  return `${"　".repeat(depth)}${depth ? "└ " : ""}${name}${name === type ? "" : `（${type}）`}`;
};
type ToolName = "add" | "pages" | "layers" | "styles" | "assets" | "upload" | "stock" | "connect" | "components" | "content";
function moveRailFocus(event: React.KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  const current = buttons.indexOf(event.target as HTMLButtonElement);
  if (current < 0 || !buttons.length) return;
  event.preventDefault();
  const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
    : (current + (["ArrowDown", "ArrowRight"].includes(event.key) ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next]?.focus();
}
/** 左レールのアイコン。STUDIO の左ナビゲーション（24px の線画・線幅 1.5）の各ツールと同じ形: 追加は 3 つの塗りの四角と＋、ページは折り目の付いた 1 枚、レイヤーは最上段を塗った 3 段、スタイルは A と小さな○、アップロードはフォルダー、ストックは画像と＋、接続は 2 本のつまみ、コンポーネントは 4 つのひし形。 */
const folderGlyph = <path d="M3.5 6.5A1.5 1.5 0 0 1 5 5h4.2l2 2H19a1.5 1.5 0 0 1 1.5 1.5V18a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18z" />;
function ToolGlyph({ tool }: { tool: ToolName }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const solid = { fill: "currentColor", stroke: "none" };
  const paths: Record<ToolName, ReactNode> = {
    add: <><rect x="3.5" y="3.5" width="7" height="7" rx="1.8" {...solid} /><rect x="13.5" y="3.5" width="7" height="7" rx="1.8" {...solid} /><rect x="3.5" y="13.5" width="7" height="7" rx="1.8" {...solid} /><path d="M17 13.8v6.4M13.8 17h6.4" strokeWidth={1.8} /></>,
    pages: <><path d="M6 3.5h7.5L18 8v12.5H6z" /><path d="M13.5 3.5V8H18" /></>,
    layers: <><path d="m12 3.2 8.5 4.8L12 12.8 3.5 8 12 3.2Z" {...solid} /><path d="m4 12.2 8 4.5 8-4.5M4 16.3l8 4.5 8-4.5" /></>,
    styles: <><path d="M3.5 18 9 5.5 14.5 18M5.6 13.4h6.8" /><circle cx="18.3" cy="15.2" r="2.7" /></>,
    assets: folderGlyph,
    upload: folderGlyph,
    stock: <><rect x="3.5" y="5" width="13" height="14" rx="1.6" /><circle cx="8" cy="9.5" r="1.4" /><path d="m3.5 16.5 4-3.6 3 2.6 2.5-2.6 3.5 3.6" /><path d="M19.5 3v5M17 5.5h5" /></>,
    connect: <><path d="M4 7.5h16M4 16.5h16" /><circle cx="9" cy="7.5" r="2.4" {...solid} /><circle cx="15" cy="16.5" r="2.4" {...solid} /></>,
    components: <><path d="m7 3.5 3.5 3.5L7 10.5 3.5 7 7 3.5Z" /><path d="m17 3.5 3.5 3.5-3.5 3.5L13.5 7 17 3.5Z" /><path d="m7 13.5 3.5 3.5L7 20.5 3.5 17 7 13.5Z" /><path d="m17 13.5 3.5 3.5-3.5 3.5-3.5-3.5 3.5-3.5Z" /></>,
    content: <><path d="M4 5h16M4 10h12M4 15h9M4 20h7" /><path d="m15 19 4.8-4.8 1 1L16 20h-1z" /></>
  };
  return <svg className="e-tool-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" {...common}>{paths[tool]}</svg>;
}
const noOrigins: ReadonlyMap<string, ResolvedOrigin> = new Map();

class PreviewBoundary extends Component<{ document: PageDocument; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(previous: { document: PageDocument }) { if (previous.document !== this.props.document && this.state.failed) this.setState({ failed: false }); }
  render() { return this.state.failed ? <p role="alert">ブロックのプレビューを表示できません。レイヤーから編集を続けられます。</p> : this.props.children; }
}
const StablePageRenderer = memo(EditorPageRenderer);
/** ホストの表示部品として受け付けるのは React コンポーネント（関数・class・memo / forwardRef / lazy）だけ。文字列・数値・配列・プレーンオブジェクトは無視して従来の描画を使う。 */
function hostPreviewComponent(value: unknown): PageEditorProps["previewComponent"] {
  if (typeof value === "function") return value as NonNullable<PageEditorProps["previewComponent"]>;
  if (typeof value === "object" && value !== null && !Array.isArray(value) && typeof (value as { $$typeof?: unknown }).$$typeof === "symbol") return value as NonNullable<PageEditorProps["previewComponent"]>;
  return undefined;
}
/**
 * キャンバスの直接編集は枠の外のクリック・Esc・⌘Enter のどれでも確定する。取り消しは確定後の ⌘Z（#678: Esc で入力が消えない）。
 * 完了のためだけのボタンは置かず、文字の道具に短い案内を出す。
 */
const textEditHint = "枠の外のクリック・Esc・⌘Enter（Ctrl+Enter）で確定します。取り消すときは確定後に ⌘Z（Ctrl+Z）。";
const textEditShortHint = "Esc で確定・⌘Z で取り消し";
const localeNames = new Map<string, string>();
/** 公開の対象に出す言語名（ja → 日本語）。読めない locale はそのまま出す。 */
function PageSwitcher({ site, title, path, locale, alternate, recent, disabled, navigate, openPages }: {
  site: string; title: string; path: string; locale: string; alternate?: EditorPage; recent: readonly EditorPage[]; disabled: boolean;
  navigate: (target: EditorTarget) => void; openPages: () => void;
}) {
  const languageLabel = (locale: string) => {
    const language = locale.toLowerCase().split("-")[0];
    return language === "ja" ? "日本語" : language === "en" ? "英語" : localeName(locale);
  };
  const close = (menu: HTMLDetailsElement, focus: boolean) => {
    menu.open = false;
    if (focus) menu.querySelector("summary")?.focus();
  };
  return <details className="e-page-switcher" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close(event.currentTarget, false);
  }} onKeyDown={(event) => {
    if (event.key !== "Escape" || !event.currentTarget.open) return;
    event.preventDefault(); event.stopPropagation(); close(event.currentTarget, true);
  }}>
    <summary aria-label={`${title} · ページを切り替える`} title={title}>
      <strong className="e-crumb"><span className="e-crumb-site">{site}</span><span className="e-crumb-sep" aria-hidden="true">/</span><span className="e-crumb-page">{title}</span></strong>
      <small><span className="e-crumb-path">{path}</span>{path && " · "}{languageLabel(locale)}</small>
    </summary>
    <div className="e-menu">
      {alternate && <button type="button" disabled={disabled} onClick={(event) => {
        const menu = event.currentTarget.closest("details");
        if (menu) close(menu, true);
        navigate(alternate);
      }}>{languageLabel(alternate.locale)}のページへ <small>{alternate.path}</small></button>}
      {!!recent.length && <div role="group" aria-label="最近開いたページ">
        <small>最近開いたページ</small>
        {recent.map((entry) => <button type="button" key={targetKeyOf(entry)} disabled={disabled} onClick={(event) => {
          const menu = event.currentTarget.closest("details");
          if (menu) close(menu, true);
          navigate(entry);
        }}><span>{entry.title}</span><small>{[entry.path, languageLabel(entry.locale)].filter(Boolean).join(" · ")}</small></button>)}
      </div>}
      <button type="button" onClick={(event) => {
        const menu = event.currentTarget.closest("details");
        if (menu) close(menu, true);
        openPages();
      }}>ページ一覧を開く</button>
    </div>
  </details>;
}
function localeName(locale: string): string {
  let name = localeNames.get(locale);
  if (name === undefined) {
    try { name = new Intl.DisplayNames(["ja"], { type: "language" }).of(locale) ?? locale; } catch { name = locale; }
    localeNames.set(locale, name);
  }
  return name;
}
type SelectionMode = "replace" | "toggle" | "range";
type DragItem = { kind: "palette"; type: string } | { kind: "row"; id: string; listId: string; rowId: string } | { kind: "cms"; collection: CmsCollection } | { kind: "node"; id: string; ids?: readonly string[]; copy?: boolean };
/** ページ内リンクの行き先になる ID。フォームの部品の ID は label と結ぶための内部の値なので出さない。 */
const layerAnchor = ({ node, row }: LayerEntry): string | undefined =>
  !row && node.type === "element" && typeof node.attrs?.id === "string" && !["input", "textarea", "select", "option", "label", "fieldset", "legend", "button"].includes(node.tag) ? node.attrs.id : undefined;
const copyDrag = (item: DragItem, altKey: boolean) => item.kind === "node" && (item.copy || altKey);
type DropPlace = { parentId: string | null; index: number; marker: { left: number; top: number; width: number; height: number; inside: boolean } };
const asElement = (target: EventTarget | null): HTMLElement | null => target && typeof target === "object" && "nodeType" in target && (target as Node).nodeType === 1 ? target as HTMLElement : null;
function pairedFormFieldNodeId(document: PageDocument, path: NodePath): string | undefined {
  const node = nodeAt(document, path);
  if (node.type !== "element") return undefined;
  const siblings = path.length === 1 ? document.body : (() => {
    const parent = nodeAt(document, path.slice(0, -1));
    return parent.type === "element" ? parent.children : [];
  })();
  const index = path.at(-1)!;
  const controlId = ["input", "textarea", "select"].includes(node.tag) ? node.attrs?.id : undefined;
  const labelTarget = node.tag === "label" ? node.attrs?.htmlFor : undefined;
  const pair = siblings.find((candidate, at) => at !== index && candidate.type === "element" &&
    (typeof controlId === "string" && candidate.tag === "label" && candidate.attrs?.htmlFor === controlId ||
     typeof labelTarget === "string" && ["input", "textarea", "select"].includes(candidate.tag) && candidate.attrs?.id === labelTarget));
  return pair?.type === "element" ? pair.id : undefined;
}
function resetCanvasPageState(body: HTMLElement, renderedEntries: readonly { node: PageNode }[], scope: string): void {
  body.scrollTop = 0;
  body.ownerDocument.documentElement.scrollTop = 0;
  const elements = new Map<string, HTMLElement>();
  for (const element of Array.from(body.querySelectorAll<HTMLElement>("[data-nw-node]"))) {
    if (element.dataset.nwOwner !== scope) continue;
    if (element.scrollTop) element.scrollTop = 0;
    if (element.scrollLeft) element.scrollLeft = 0;
    const nodeId = element.dataset.nwNode;
    if (nodeId) elements.set(nodeId, element);
  }
  for (const { node } of renderedEntries) {
    if (node.type !== "element") continue;
    const element = elements.get(node.id);
    if (!element) continue;
    if (node.tag === "details") (element as HTMLDetailsElement).open = node.attrs?.open === true;
    else if (node.tag === "input") {
      const input = element as HTMLInputElement;
      input.value = typeof node.attrs?.value === "string" ? node.attrs.value : "";
      input.checked = node.attrs?.checked === true;
    } else if (node.tag === "textarea") {
      (element as HTMLTextAreaElement).value = node.children.map((child) => child.type === "text" ? child.text : "").join("");
    } else if (node.tag === "select") {
      const select = element as HTMLSelectElement;
      select.selectedIndex = Array.from(select.options).findIndex((option) => !option.disabled);
    }
  }
}
function Canvas({ document, pageKey, blocks, width, height, breakpoint, selection, selectedNodeId, selectedNodeIds, revealNode, slot, select, hoverTarget, openListItem, canEditNode, rowText, editRowText, toggles, dragItem, drop, pending, editText, startTextEdit, onShortcut, openContextMenu, resize, spacing, reportError, editable, structureEditable, locks, preview, previewComponent: PreviewComponent, mode, baseVersion, historyRevision, assets, motionCss, replay, rendered, presentation, presentationRuntime, externalFramePolicy, blankEmbeds, xPostFrameUrl, origins, cmsOrigins, openInstance, viewportHeight, bottomInset, siteOrigin, onReady }: {
  document: PageDocument; blocks: EditorBlockRegistry; width: number; height: number; selection: NodePath | null; selectedNodeId?: string; selectedNodeIds?: readonly string[]; select: (path: NodePath | null, nodeId?: string, slot?: string | null, mode?: SelectionMode, grouped?: boolean) => void;
  pageKey: string;
  revealNode: { id: string } | null;
  /** 次のクリックで選ばれるノードの ID。grouped は select と同じ。 */
  hoverTarget: (nodeId: string, grouped: boolean) => string | undefined;
  canEditNode?: (nodeId: string) => boolean;
  openListItem: (nodeId: string) => boolean;
  /** 静的リストの行として描いた文字の値。行の文字でなければ undefined。 */
  rowText: (nodeId: string) => { value: string; lock?: string | undefined } | undefined;
  editRowText: (nodeId: string, value: string) => string | undefined;
  toggles: CanvasToggles;
  slot: string | null;

  breakpoint: number | "base";
  dragItem: { current: DragItem | null }; drop: (item: DragItem, place: DropPlace) => void;
  pending: (key: string, value: boolean) => void;
  startTextEdit: { current: ((id: string) => boolean | string) | null };
  onShortcut: (event: KeyboardEvent, inCanvas: boolean) => void;
  openContextMenu: (at: { x: number; y: number; returnTo: HTMLElement }) => void;
  editText: (path: NodePath, nodeId: string, children: PageNode[]) => string | undefined; resize: (path: NodePath, width: number, height: number) => string | undefined;
  spacing: { allowed: (path: NodePath, property: CanvasSpacingProperty) => boolean; commit: (path: NodePath, property: CanvasSpacingProperty, value: number) => string | undefined };
  reportError: (message: string) => void; editable: boolean; structureEditable: boolean; locks: readonly EditorLock[]; preview: boolean; assets: ResolvedAssetMap;
  /** 状態の強制表示と動きの停止。replay が変わると描画を作り直し、登場をもう一度見せる。 */
  motionCss: string; replay: string;
  presentationRuntime: boolean; externalFramePolicy?: PageEditorProps["externalFramePolicy"];
  blankEmbeds?: PageEditorProps["blankEmbeds"];
  xPostFrameUrl?: PageEditorProps["xPostFrameUrl"];
  previewComponent?: PageEditorProps["previewComponent"]; mode: "edit" | "preview" | "history";
  baseVersion: string; historyRevision?: EditorCanvasPreviewProps["historyRevision"];
  presentation?: SitePresentation;
  /** 描画する展開済みの文書と、展開したノードの出所。選択・ドラッグ等は document のノードで扱う。 */
  rendered: PageDocument; origins: ReadonlyMap<string, ResolvedOrigin>; openInstance: (instanceId: string, nodeId: string) => void;
  cmsOrigins: ReadonlyMap<string, string> | undefined;
  /** 倍率 100% のときの iframe の高さ。vh をこの高さで解決し、表示倍率でレイアウトが変わらないようにする。 */
  viewportHeight: number;
  bottomInset: number;
  /** サイトの公開 origin。root-relative な画像 URL をここで解決する。 */
  siteOrigin?: string | undefined;
  onReady?: (() => void) | undefined;
}) {
  const [body, setBody] = useState<HTMLElement | null>(null), frame = useRef<HTMLIFrameElement>(null);
  const previousPageKey = useRef(pageKey);
  const [editingId, setEditingId] = useState<string | null>(null), [nodeGenerations, setNodeGenerations] = useState<Readonly<Record<string, number>>>({}), [dropPlace, setDropPlace] = useState<DropPlace | null>(null);
  const [handleRect, setHandleRect] = useState<{ element: HTMLElement; left: number; top: number; width: number; height: number } | null>(null);
  const resizing = useRef<{ element: HTMLElement; path: NodePath; x: number; y: number; width: number; height: number; inlineWidth: string; inlineHeight: string } | null>(null);
  const [linkOpen, setLinkOpen] = useState(false), [linkHref, setLinkHref] = useState("/"), [linkError, setLinkError] = useState("");
  const originalHtml = useRef(""), stopping = useRef(false), savedRange = useRef<Range | null>(null);
  // キャンバスのノードは data-nw-owner に scope 名の短い別名を持つ。選択・編集の境界はこの値で判定する。
  const scope = pageScopeKey(rendered), entries = useMemo(() => walkNodes(document), [document]);
  const renderedEntries = useMemo(() => rendered === document ? entries : walkNodes(rendered), [rendered, document, entries]);
  useEffect(() => { if (body) body.ownerDocument.documentElement.lang = rendered.locale; }, [body, rendered.locale]);
  useEffect(() => {
    const frameDocument = body?.ownerDocument;
    const listen = (event: KeyboardEvent) => onShortcut(event, true);
    frameDocument?.addEventListener("keydown", listen, true);
    return () => frameDocument?.removeEventListener("keydown", listen, true);
  }, [body, onShortcut]);
  useLayoutEffect(() => {
    if (previousPageKey.current === pageKey) return;
    previousPageKey.current = pageKey;
    if (editingId) pending(`direct-${editingId}`, false);
    setEditingId(null); setDropPlace(null); setHandleRect(null); setLinkOpen(false); setLinkError("");
    resizing.current = null; originalHtml.current = ""; savedRange.current = null; lastRevealedNode.current = null;
    if (body) resetCanvasPageState(body, renderedEntries, scope);
  }, [body, editingId, pageKey, pending, renderedEntries]);
  const nodesById = useMemo(() => new Map(entries.flatMap((entry) => entry.node.type === "text" ? [] : [[entry.node.id, entry] as const])), [entries]);
  const renderedNodesById = useMemo(() => new Map(renderedEntries.flatMap((entry) => entry.node.type === "text" ? [] : [[entry.node.id, entry] as const])), [renderedEntries]);
  const lastRevealedNode = useRef<typeof revealNode>(null);
  // 閉じたトグルの中へスクロールできるように、選択の位置へ動かす前に開閉を合わせる。
  useLayoutEffect(() => {
    if (!body || mode !== "edit") return;
    for (const element of Array.from(body.querySelectorAll<HTMLDetailsElement>("details[data-nw-node]"))) {
      if (element.dataset.nwOwner !== scope) continue;
      const open = toggles.open.has(element.dataset.nwNode!);
      if (element.open !== open) element.open = open;
    }
  }, [body, mode, scope, rendered, toggles.open, nodeGenerations, replay]);
  useLayoutEffect(() => {
    if (!body || !revealNode || revealNode.id !== selectedNodeId || lastRevealedNode.current === revealNode || preview) return;
    const element = body.querySelector<HTMLElement>('[data-nw-owner="' + scope + '"][data-nw-node="' + revealNode.id + '"]');
    if (!element) return;
    element.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    lastRevealedNode.current = revealNode;
  }, [body, preview, rendered, revealNode, scope, selectedNodeId]);
  const selected = selectedNodeId ? renderedNodesById.get(selectedNodeId)?.node : selection ? nodeAt(document, selection) : undefined;
  const selectedId = selected?.type === "text" && selection && selection.length > 1 ? nodeAt(document, selection.slice(0, -1)) : selected;
  const primarySelectedNodeId = selectedNodeId ?? (selectedId && selectedId.type !== "text" ? selectedId.id : undefined);
  const selectionCss = (selectedNodeIds?.length ? selectedNodeIds : primarySelectedNodeId ? [primarySelectedNodeId] : []).map((id) => {
    const entry = renderedNodesById.get(id);
    if (!entry || entry.node.type === "text") return "";
    const primary = id === primarySelectedNodeId;
    const color = primary && entry.node.type === "instance" ? uiColor.component : uiColor.accent;
    const outline = primary && entry.node.type === "instance" ? "dashed" : primary ? "solid" : "dashed";
    return `[data-nw-owner="${scope}"][data-nw-node="${id}"]{outline:2px ${outline} ${color}!important;outline-offset:2px;}`;
  }).join("");
  const resizePath = selected?.type === "text" ? selection?.slice(0, -1) : selection;
  // 表示領域を選んでいる間は、幅と高さを変えられる領域だけ、その最初の要素にサイズ変更の枠を出す。
  const slotSize = slot && selectedId?.type === "component" ? declaredSlot(blocks[selectedId.block], slot)?.style ?? [] : undefined;
  const sizeField = (property: "width" | "height") => `${slot ? `slots.${slot}` : "style"}.${breakpoint === "base" ? `base.${property}` : "responsive"}`;
  const handleId = structureEditable && !preview && !editingId && (selectedNodeIds?.length ?? 0) <= 1 && selectedId && selectedId.type !== "text" && resizePath?.length ? selectedId.id : undefined;
  const canResize = !!handleId && resizePath && (!slotSize || slotSize.includes("width") && slotSize.includes("height")) &&
    !lockReason(document, resizePath, sizeField("width"), locks) &&
    !lockReason(document, resizePath, sizeField("height"), locks);
  const sizeTarget = (id: string) => { const element = body?.querySelector<HTMLElement>(`[data-nw-owner="${scope}"][data-nw-node="${id}"]`); return slot ? element?.querySelector<HTMLElement>(`[data-nw-slot="${slot}"]`) ?? undefined : element ?? undefined; };

  const editing = editingId ? nodesById.get(editingId) : undefined, editingRow = editingId ? rowText(editingId) : undefined;
  // 部品の内側に描いたノードは、文書に置いたインスタンス（ID を引き継いだ外枠）として扱う。
  const svgElement = (element: HTMLElement | null): HTMLElement | null =>
    element?.closest<HTMLElement>(`svg[data-nw-owner="${scope}"][data-nw-node]`) ?? element;
  const ownerElement = (element: HTMLElement | null): HTMLElement | null => {
    const origin = element?.dataset.nwNode ? origins.get(element.dataset.nwNode) : undefined;
    return element && origin && origin.instance !== element.dataset.nwNode ? element.closest<HTMLElement>(`[data-nw-owner="${scope}"][data-nw-node="${origin.instance}"]`) : element;
  };
  const clickedElement = (target: EventTarget | null): HTMLElement | null => {
    const element = asElement(target), host = element?.closest<HTMLElement>("[data-nw-host-view]");
    return host?.dataset.nwOwner === scope ? host : svgElement(element?.closest<HTMLElement>(`[data-nw-owner="${scope}"][data-nw-node]`) ?? null);
  };
  const hovered = useRef<{ id: string; grouped: boolean } | null>(null), hoverMark = useRef<HTMLElement | null>(null);
  function showHover() {
    const id = hovered.current && mode === "edit" && !preview && !editingId ? hoverTarget(hovered.current.id, hovered.current.grouped) : undefined;
    const element = id ? body?.querySelector<HTMLElement>(`[data-nw-owner="${scope}"][data-nw-node="${id}"]`) ?? null : null;
    if (hoverMark.current === element) return;
    hoverMark.current?.removeAttribute("data-nw-hover");
    element?.setAttribute("data-nw-hover", "");
    hoverMark.current = element;
  }
  function hover(next: { id: string; grouped: boolean } | null) {
    if (hovered.current?.id === next?.id && hovered.current?.grouped === next?.grouped) return;
    hovered.current = next; showHover();
  }
  // クリックで選択が変わると、ポインターが動かなくても次に選ばれる要素が変わる。
  useLayoutEffect(showHover);
  // 編集フレーム内の DOM 計測で React の commit を止めないよう、選択枠の位置は描画後に読む。
  useEffect(() => {
    if (!body || !handleId) { setHandleRect(null); return; }
    const element = sizeTarget(handleId);
    if (!element) { setHandleRect(null); return; }
    const update = () => { const rect = element.getBoundingClientRect(); setHandleRect({ element, left: rect.left + (body.ownerDocument.defaultView?.scrollX ?? 0), top: rect.top + (body.ownerDocument.defaultView?.scrollY ?? 0), width: rect.width, height: rect.height }); };
    const view = body.ownerDocument.defaultView;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(element);
    // Measure the initial selection after layout. ResizeObserver does not report ordinary
    // inline elements, so the first handle position cannot depend on its callback.
    let frame: number | undefined;
    let timer: number | undefined;
    if (view?.requestAnimationFrame) frame = view.requestAnimationFrame(update);
    else if (view?.setTimeout) timer = view.setTimeout(update, 0);
    else update();
    view?.addEventListener("scroll", update);
    return () => { observer?.disconnect(); if (frame !== undefined) view?.cancelAnimationFrame(frame); if (timer !== undefined) view?.clearTimeout(timer); view?.removeEventListener("scroll", update); };
  }, [body, handleId, width, document, rendered, slot]);
  function endResize(commit: boolean) {
    const current = resizing.current; if (!current) return;
    const width = Number.parseFloat(current.element.style.width) || current.width, height = Number.parseFloat(current.element.style.height) || current.height;
    current.element.style.width = current.inlineWidth; current.element.style.height = current.inlineHeight;
    resizing.current = null;
    if (commit && (Math.abs(width - current.width) > 1 || Math.abs(height - current.height) > 1)) { const problem = resize(current.path, width, height); if (problem) reportError(problem); }
  }
  useEffect(() => {
    if (!body || !structureEditable || !selectedId || selectedId.type === "text" || preview || editingId) return;
    const element = Array.from(body.querySelectorAll<HTMLElement>("[data-nw-node]")).find((item) => item.dataset.nwNode === selectedId.id);
    if (!element) return;
    element.draggable = true;
    return () => { element.removeAttribute("draggable"); };
    // 別の親へ移すと要素が作り直されるので、描画した文書が変わったら付け直す。
  }, [body, structureEditable, selectedId?.type === "text" ? "" : selectedId?.id, preview, editingId, rendered]);
  useEffect(() => {
    if (!body || !editingId) return;
    const element = Array.from(body.querySelectorAll<HTMLElement>("[data-nw-node]")).find((item) => item.dataset.nwNode === editingId && item.dataset.nwOwner === scope);
    if (!element) return;
    originalHtml.current = element.innerHTML;
    element.contentEditable = "true";
    element.setAttribute("spellcheck", "true");
    element.focus();
    const range = body.ownerDocument.createRange(); range.selectNodeContents(element); range.collapse(false);
    const selectedRange = body.ownerDocument.getSelection(); selectedRange?.removeAllRanges(); selectedRange?.addRange(range);
    return () => { element.removeAttribute("contenteditable"); element.removeAttribute("spellcheck"); };
  }, [body, editingId, scope]);
  useEffect(() => {
    if (!editingId) return;
    return () => pending(`direct-${editingId}`, false);
  }, [editingId, pending]);
  function editableElement(target: EventTarget | null): HTMLElement | null {
    const targetElement = asElement(target); if (!targetElement) return null;
    const candidate = targetElement.closest<HTMLElement>("div[role=group][aria-label='リッチテキスト'][data-nw-node]") ??
      targetElement.closest<HTMLElement>("p[data-nw-node],h1[data-nw-node],h2[data-nw-node],h3[data-nw-node],h4[data-nw-node],h5[data-nw-node],h6[data-nw-node]") ??
      targetElement.closest<HTMLElement>("span[data-nw-node]") ?? targetElement.closest<HTMLElement>("a[data-nw-node]") ?? targetElement.closest<HTMLElement>("summary[data-nw-node]");
    return candidate?.dataset.nwOwner === scope ? candidate : null;
  }
  function rowTextElement(target: EventTarget | null): HTMLElement | null {
    let element = asElement(target)?.closest<HTMLElement>(`[data-nw-owner="${scope}"][data-nw-node]`) ?? null;
    while (element && !rowText(element.dataset.nwNode!)) element = element.parentElement?.closest<HTMLElement>(`[data-nw-owner="${scope}"][data-nw-node]`) ?? null;
    return element;
  }
  function beginTextEdit(element: HTMLElement, choose: boolean): boolean | string {
    if (!editable || preview || editingId) return false;
    const id = element.dataset.nwNode ?? "", entry = nodesById.get(id), row = rowText(id);
    if (row) {
      if (row.lock) return `データ連動値は変更できません。${row.lock}`;
      if (choose) select(null, id);
      setEditingId(id); pending(`direct-${id}`, true);
      return true;
    }
    if (!entry || !isDirectlyEditable(entry.node)) return false;
    const lock = lockReason(document, entry.path, "children", locks);
    if (lock) return `データ連動値は変更できません。${lock}`;
    const descendants = walkNodes({ ...document, body: [entry.node] });
    const descendantIds = new Set(descendants.flatMap(({ node }) => node.type !== "text" ? [node.id] : []));
    const childLock = locks.find((item) => descendantIds.has(item.nodeId) && item.fields.some((field) => field === "*" || field === "children"));
    if (childLock) return `データ連動値は変更できません。${childLock.reason}`;
    // 部品のインスタンスを含む文字は直接編集すると要素へ置き換わるため、インスペクタで編集する。
    if (descendants.some(({ node }) => node.type === "instance")) return "コンポーネントを含む文字はインスペクタで編集してください。";
    if (choose) select(entry.path, id);
    if (canEditNode && !canEditNode(id)) return false;
    setEditingId(id); pending(`direct-${id}`, true);
    return true;
  }
  useEffect(() => {
    startTextEdit.current = (id) => {
      const element = Array.from(body?.querySelectorAll<HTMLElement>("[data-nw-node]") ?? []).find((item) => item.dataset.nwNode === id && item.dataset.nwOwner === scope);
      return element ? beginTextEdit(element, false) : "表示中のキャンバスにある文字だけを直接編集できます。";
    };
    return () => { startTextEdit.current = null; };
  });
  function stopEditing() {
    // contenteditable を外すと blur が起き、stopEditing が入れ子で呼ばれる。同じ編集を二度確定しないよう、入れ子の呼び出しは無視する。
    if (stopping.current) return;
    if (!body || !editingId || !editingRow && editing?.node.type !== "element") { if (editingId) pending(`direct-${editingId}`, false); setEditingId(null); return; }
    const element = Array.from(body.querySelectorAll<HTMLElement>("[data-nw-node]")).find((item) => item.dataset.nwNode === editingId && item.dataset.nwOwner === scope);
    if (!element) { pending(`direct-${editingId}`, false); setEditingId(null); return; }
    stopping.current = true;
    try {
      let restore: boolean;
      try {
        restore = editingRow ? element.innerHTML !== originalHtml.current && !!editRowText(editingId, readEditableText(element))
          : editing?.node.type === "element" && !!editText(editing.path, editing.node.id, readEditableChildren(element, editing.node, presentation?.links));
      } catch (error) { restore = true; reportError(error instanceof Error ? error.message : "文字の変更を適用できませんでした。"); }
      // 失敗では、作り直すまでの間も元の文字を見せる。
      if (restore) element.innerHTML = originalHtml.current;
      // ブラウザの編集や書き戻しで React の子節点が切り離されるため、確定・失敗のどちらでもその要素を作り直させる。
      setNodeGenerations((current) => ({ ...current, [editingId]: (current[editingId] ?? 0) + 1 }));
      element.removeAttribute("contenteditable"); pending(`direct-${editingId}`, false); setEditingId(null); setLinkOpen(false); setLinkError("");
    } finally { stopping.current = false; }
  }
  const editorNodeId = (id: string) => cmsOrigins?.get(id) ?? id;
  function placeAt(event: React.DragEvent<HTMLElement>): DropPlace {
    const target = ownerElement(asElement(event.target)?.closest<HTMLElement>(`[data-nw-owner="${scope}"][data-nw-node]`) ?? null);
    const entry = target ? nodesById.get(editorNodeId(target.dataset.nwNode ?? "")) : undefined;
    if (!entry || !target) return { parentId: null, index: document.body.length, marker: { left: 8, top: body?.scrollHeight ?? 0, width: Math.max(120, width - 16), height: 2, inside: false } };
    const rect = target.getBoundingClientRect(), scrollX = body?.ownerDocument.defaultView?.scrollX ?? 0, scrollY = body?.ownerDocument.defaultView?.scrollY ?? 0;
    const canContain = entry.node.type === "element" && !entry.node.embed && dropContainerTags.has(entry.node.tag);
    const fraction = rect.height ? (event.clientY - rect.top) / rect.height : 0;
    const inside = canContain && (dragItem.current?.kind !== "node" && event.altKey || fraction > .3 && fraction < .7);
    if (inside && entry.node.type === "element") return { parentId: entry.node.id, index: entry.node.children.length,
      marker: { left: rect.left + scrollX, top: rect.top + scrollY, width: rect.width, height: rect.height, inside: true } };
    const parent = entry.path.length > 1 ? nodeAt(document, entry.path.slice(0, -1)) : null;
    const after = dropsAfter(entry.node, fraction);
    return { parentId: parent?.type === "element" ? parent.id : null, index: entry.path.at(-1)! + (after ? 1 : 0),
      marker: { left: rect.left + scrollX, top: (after ? rect.bottom : rect.top) + scrollY, width: rect.width, height: 2, inside: false } };
  }
  function format(command: string, value?: string) { body?.ownerDocument.execCommand?.(command, false, value); }
  function pastePlainText(value: string) {
    if (!body) return;
    if (body.ownerDocument.execCommand?.("insertText", false, value)) return;
    const selection = body.ownerDocument.getSelection(); if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0); range.deleteContents(); const text = body.ownerDocument.createTextNode(value); range.insertNode(text); range.setStartAfter(text); range.collapse(true); selection.removeAllRanges(); selection.addRange(range);
  }
  function insertLineBreak() {
    if (!body) return;
    if (body.ownerDocument.execCommand?.("insertLineBreak", false)) return;
    const selection = body.ownerDocument.getSelection(); if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0); range.deleteContents(); const breakNode = body.ownerDocument.createElement("br"); range.insertNode(breakNode); range.setStartAfter(breakNode); range.collapse(true); selection.removeAllRanges(); selection.addRange(range);
  }
  function applyLink() {
    if (!isSafePublicLink(linkHref)) { setLinkError("http・https、サイト内URL、mailto、telを入力してください。"); return; }
    if (!savedRange.current || savedRange.current.collapsed) { setLinkError("リンクにする文字を選択してください。"); return; }
    const selection = body?.ownerDocument.getSelection();
    if (selection && savedRange.current) { selection.removeAllRanges(); selection.addRange(savedRange.current); }
    format("createLink", linkHref); setLinkOpen(false); setLinkError("");
    const element = body?.querySelector<HTMLElement>(`[data-nw-owner="${scope}"][data-nw-node="${editingId}"]`); element?.focus();
  }
  const canvasRendering = useMemo(() => ({ viewportHeight, siteOrigin, interactive: mode === "preview", nodeGenerations }), [viewportHeight, siteOrigin, mode, nodeGenerations]);
  const defaultPreview = presentation
    ? <EditorSitePageRenderer key={replay} document={rendered} presentation={presentation} blocks={blocks} {...(externalFramePolicy ? { externalFramePolicy } : {})} {...(blankEmbeds ? { blankEmbeds } : {})} assets={assets} missingAssets="placeholder" canvas={canvasRendering} />
    : <StablePageRenderer key={replay} document={rendered} blocks={blocks} {...(blankEmbeds ? { blankEmbeds } : {})} assets={assets} missingAssets="placeholder" canvas={canvasRendering} />;
  const runtimeDocument = useRef(rendered);
  if (!samePresentationRuntimeDocument(runtimeDocument.current, rendered)) runtimeDocument.current = rendered;
  useEffect(() => {
    if (!body) return;
    return initializeSitePresentation(body, { interactive: presentationRuntime, ...(mode === "preview" && xPostFrameUrl ? { xPostFrameUrl } : {}) });
  }, [body, mode, presentation, presentationRuntime, runtimeDocument.current, replay, xPostFrameUrl]);
  useEffect(() => { if (body) onReady?.(); }, [body, onReady, pageKey]);
  const presentationDocuments = useMemo(() => presentation ? [presentation.shared.header, presentation.shared.footer, ...(presentation.overlays ?? []).map((overlay) => overlay.document), ...(presentation.hostViews ?? []).map((view) => view.document)] : [], [presentation]);
  const presentationHasEmbed = useMemo(() => presentationDocuments.some((source) => walkNodes(source).some(({ node }) => node.type === "element" && !!node.embed?.source)), [presentationDocuments]);
  const canvasHasTrustedFrames = useMemo(() => {
    return renderedEntries.some(({ node }) => node.type === "element" && !!node.embed?.source ||
      mode !== "history" && node.type === "component" && blocks[node.block]?.previewUsesFrameScripts === true) ||
      presentationHasEmbed || !!presentation?.hostViews?.some((view) => (view.externalFrames?.length ?? 0) > 0);
  }, [renderedEntries, blocks, mode, presentationHasEmbed, presentation?.hostViews]);
  return <><iframe key={canvasHasTrustedFrames ? "trusted-frames" : "static"} ref={frame} title="ページのライブキャンバス" sandbox={canvasHasTrustedFrames ? "allow-same-origin allow-scripts" : "allow-same-origin"} style={{ width, height, border: 0 }}
    srcDoc={'<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0"></body></html>'}
    onLoad={() => setBody(frame.current?.contentDocument?.body ?? null)} />
    {body && createPortal(<div onContextMenuCapture={(event) => {
      if (!structureEditable || preview || editingId || !frame.current) return;
      const element = ownerElement(asElement(event.target)?.closest<HTMLElement>(`[data-nw-owner="${scope}"][data-nw-node]`) ?? null);
      const id = element?.dataset.nwNode;
      if (!id) return;
      event.preventDefault();
      const rect = frame.current.getBoundingClientRect(), scale = rect.width / frame.current.clientWidth || 1;
      select(null, id);
      openContextMenu({ x: rect.left + event.clientX * scale, y: rect.top + event.clientY * scale, returnTo: frame.current });
    }} onClickCapture={(event) => {
      if (preview) {
        const target = asElement(event.target);
        if (target?.closest("summary")) return;
        // 一覧の絞り込み・並べ替え・条件の解除は、公開ページと同じ runtime が動かす。選択肢の文字は label なので、その入力欄で見分ける。
        if (target?.closest("[data-nw-cms-filter],[data-nw-cms-filter-clear]") || target?.closest("label")?.control?.matches("[data-nw-cms-filter]")) return;
        if (target?.closest("[data-nw-video-toggle],[data-nw-video-with-button] video,[data-nw-facebook-load],[data-nw-social-load]")) return;
        if (target?.closest("[data-nw-carousel-previous],[data-nw-carousel-next],[data-nw-carousel-play-pause]") ||
          presentation && target?.closest("[data-nw-overlay-open],[data-nw-overlay-close]")) { event.preventDefault(); return; }
        const anchor = target?.closest<HTMLAnchorElement>("a[href]"), href = anchor?.getAttribute("href") ?? "";
        let targetId: string | undefined;
        try {
          const url = new URL(href, body.ownerDocument.baseURI);
          if ((href.startsWith("#") || url.pathname === "/") && /^#[A-Za-z][A-Za-z0-9_-]{0,127}$/.test(url.hash) && body.ownerDocument.getElementById(url.hash.slice(1))) targetId = url.hash.slice(1);
        } catch { /* The document validator rejects unsafe hrefs; keep navigation blocked. */ }
        if (targetId) {
          event.preventDefault();
          body.ownerDocument.defaultView?.setTimeout(() => body.ownerDocument.getElementById(targetId!)?.scrollIntoView({ block: "start" }), 0);
          return;
        }
        if (presentation && target?.closest("[data-nw-overlay] a[href]")) { event.preventDefault(); return; }
        event.preventDefault(); event.stopPropagation(); return;
      }
      if (asElement(event.target)?.closest(".nw-resize-handle,.nw-spacing-handle,.nw-toggle-tag")) return;
      if (editingId && asElement(event.target)?.closest("[contenteditable=true],.nw-text-toolbar")) {
        // 編集中のリンクや見出しのクリックで、ブラウザが画面を移動したりトグルを開閉したりしないようにする。
        if (asElement(event.target)?.closest("a[href],summary")) event.preventDefault();
        return;
      }
      event.preventDefault(); event.stopPropagation();
      const textSelection = body.ownerDocument.getSelection();
      if (textSelection?.toString()) {
        // 通常のドラッグ選択を保ち、Shift+クリックで伸びた文字選択は要素の複数選択に譲る。
        if (!event.shiftKey) return;
        textSelection.removeAllRanges();
      }
      const target = event.target as HTMLElement, element = clickedElement(target);
      const id = element?.dataset.nwNode, entry = id ? nodesById.get(id) : undefined;
      const mode: SelectionMode = event.shiftKey ? "toggle" : "replace";
      const toggle = asElement(event.target)?.closest("summary")?.parentElement?.dataset;
      if (toggle?.nwOwner === scope && toggle.nwNode) toggles.setOpen(toggle.nwNode, true);
      select(entry?.path ?? null, id, structureEditable && element && entry?.node.type === "component" ? slotFromTarget(target, element, blocks[entry.node.block]?.slots) : null, mode,
        structureEditable && !event.metaKey && !event.ctrlKey);

    }} onMouseMoveCapture={(event) => {
      const id = clickedElement(event.target)?.dataset.nwNode;
      hover(id ? { id, grouped: structureEditable && !event.metaKey && !event.ctrlKey } : null);
    }} onMouseOutCapture={(event) => { if (!event.relatedTarget) hover(null); }} onDoubleClickCapture={(event) => {
      if (!editable || preview || editingId) return;
      const row = rowTextElement(event.target);
      if (row) {
        event.preventDefault(); event.stopPropagation();
        const result = beginTextEdit(row, true); if (typeof result === "string") reportError(result);
        return;
      }
      const selectedElement = svgElement(asElement(event.target)?.closest<HTMLElement>(`[data-nw-owner="${scope}"][data-nw-node]`) ?? null);
      const id = selectedElement?.dataset.nwNode;
      if (structureEditable && id && openListItem(id)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // インスタンスの中は部品の編集を開き、最上位の部品の中で対応するノード（入れ子の部品ならそのインスタンス）を選ぶ。
      const origin = id ? origins.get(id) : undefined;
      if (origin) {
        if (!structureEditable) { select(null, selectedElement?.dataset.nwNode); return; }
        openInstance(origin.instance, origin.chain.length === 1 ? origin.node : origin.chain[1]!); return;
      }
      const element = editableElement(event.target);
      if (element) { const result = beginTextEdit(element, true); if (typeof result === "string") reportError(result); }
    }} onBlurCapture={(event) => { const target = asElement(event.target), next = asElement(event.relatedTarget); if (target?.dataset.nwNode === editingId && !linkOpen || linkOpen && target?.closest(".nw-text-toolbar") && !next?.closest(".nw-text-toolbar,[contenteditable=true]")) stopEditing(); }}
      onKeyDownCapture={(event) => { if (!editingId || event.nativeEvent.isComposing || event.keyCode === 229) return; if (event.key === "Escape" || (event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); stopEditing(); } else if (event.key === "Enter" && (editingRow || editing?.node.type === "element" && editing.node.tag !== "div")) { event.preventDefault(); insertLineBreak(); }
        // トグルの見出しの中では、ブラウザが Space を開閉のキーとして扱い、文字として入力しない。
        else if (event.key === " " && !event.metaKey && !event.ctrlKey && !event.altKey && asElement(event.target)?.closest("summary")) { event.preventDefault(); pastePlainText(" "); } }}
      onPasteCapture={(event) => { if (!editingId || !asElement(event.target)?.closest("[contenteditable=true]")) return; event.preventDefault(); pastePlainText(event.clipboardData.getData("text/plain")); }}
      onDragStartCapture={(event) => {
        if (!structureEditable || preview || editingId) return;
        const target = asElement(event.target)?.closest<HTMLElement>("[data-nw-node][draggable=true]");
        if (!target?.dataset.nwNode) return;
        const id = editorNodeId(target.dataset.nwNode), ids = selectedNodeIds?.includes(id) ? selectedNodeIds : [id];
        dragItem.current = { kind: "node", id, ids, copy: event.altKey };
        event.dataTransfer.effectAllowed = "copyMove";
        event.dataTransfer.setData("text/plain", id);
        hover(null);
      }}
      onDragEndCapture={() => { dragItem.current = null; setDropPlace(null); }}
      onDragOverCapture={(event) => { if (!structureEditable || preview || !dragItem.current || dragItem.current.kind === "row") return; event.preventDefault(); event.dataTransfer.dropEffect = dragItem.current.kind !== "node" || copyDrag(dragItem.current, event.altKey) ? "copy" : "move"; setDropPlace(placeAt(event)); }}
      onDragLeaveCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropPlace(null); }}
      onDropCapture={(event) => { event.preventDefault(); event.stopPropagation(); if (!structureEditable || preview || !dragItem.current || dragItem.current.kind === "row") return; const item = dragItem.current, place = placeAt(event); drop(item.kind === "node" && copyDrag(item, event.altKey) ? { ...item, copy: true } : item, place); dragItem.current = null; setDropPlace(null); }}
      onSubmitCapture={(event) => { event.preventDefault(); event.stopPropagation(); }}>
      <style>{`body{font-family:sans-serif;position:relative;}[data-nw-node]{cursor:pointer;}[contenteditable=true]{cursor:text!important;outline:2px solid ${uiColor.accent}!important;outline-offset:3px;}[data-nw-hover]{outline:1px solid ${uiColor.accent}!important;outline-offset:1px;} ${selectionCss}${selectedId?.type === "component" && slot ? `[data-nw-owner="${scope}"][data-nw-node="${selectedId.id}"] [data-nw-slot="${slot}"]{outline:2px dashed ${uiColor.accent}!important;outline-offset:2px;}` : ""}
        .nw-drop-marker{position:absolute;pointer-events:none;z-index:2147483000;background:${uiColor.accent};box-shadow:0 0 0 2px ${uiColor.bg}}.nw-drop-marker.inside{background:${uiColor.accentTint};outline:2px dashed ${uiColor.accent};box-shadow:none}
        .nw-toggle-tag{position:absolute;z-index:2147483001;transform:translate(-100%,-50%);display:inline-flex;align-items:center;gap:4px;height:26px;margin:0;padding:0 10px;border:0;border-radius:4px;background:${uiColor.accent};color:${uiColor.bg};font:600 13px/26px Inter,"Noto Sans JP",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;letter-spacing:0;white-space:nowrap;cursor:pointer}.nw-toggle-tag:hover{background:${uiColor.accentStrong}}.nw-toggle-tag:focus-visible{outline:2px solid ${uiColor.accent};outline-offset:2px}
        .nw-resize-handle{position:absolute;z-index:2147483001;width:15px;height:15px;border:2px solid ${uiColor.bg};border-radius:4px;background:${uiColor.accent};box-shadow:0 0 0 1px ${uiColor.accentStrong};cursor:nwse-resize;touch-action:none}
        .nw-text-toolbar{position:fixed;z-index:2147483001;right:12px;top:12px;display:flex;gap:4px;align-items:center;padding:6px;border:1px solid ${uiColor.borderStrong};background:${uiColor.bg};color:${uiColor.text};border-radius:8px;font:12px Inter,"Noto Sans JP",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.nw-text-toolbar button,.nw-text-toolbar input{font:inherit;color:inherit;border:1px solid ${uiColor.borderStrong};border-radius:6px;background:${uiColor.bg};padding:5px 7px}.nw-text-toolbar input{width:170px}.nw-text-toolbar .nw-text-hint{padding:0 4px;color:${uiColor.textSub};font-size:11px;white-space:nowrap}.nw-text-toolbar .problem{color:${uiColor.danger}}`}</style>
      <style>{canvasAssetCss + canvasSpacingCss}</style>
      {!preview && bottomInset > 0 && <style>{`html{scroll-padding-bottom:${bottomInset}px}body::after{content:"";display:block;height:${bottomInset}px;pointer-events:none}`}</style>}
      {!preview && <style>{"iframe[data-nw-node]{pointer-events:none}"}</style>}
      <NodeOwnerAttributesContext.Provider value={true}><PreviewBoundary document={rendered}>{PreviewComponent ? <PreviewComponent document={rendered} baseVersion={baseVersion} {...(historyRevision ? { historyRevision } : {})} width={width} breakpoint={breakpoint} mode={mode} readOnly={!editable || preview} blocks={blocks} assets={assets} {...(presentation ? { presentation } : {})} {...(externalFramePolicy ? { externalFramePolicy } : {})} {...(blankEmbeds ? { blankEmbeds } : {})} {...(xPostFrameUrl ? { xPostFrameUrl } : {})}>{defaultPreview}</PreviewComponent> : defaultPreview}</PreviewBoundary></NodeOwnerAttributesContext.Provider>
      <style>{motionCss}</style>
      {dropPlace && <div aria-hidden className={`nw-drop-marker${dropPlace.marker.inside ? " inside" : ""}`} style={{ left: dropPlace.marker.left, top: dropPlace.marker.top, width: dropPlace.marker.width, height: dropPlace.marker.height }} />}
      {canResize && handleRect && resizePath && <button type="button" className="nw-resize-handle" aria-label="ドラッグして要素のサイズを変更" title={`${Math.round(handleRect.width)} × ${Math.round(handleRect.height)} px`} style={{ left: handleRect.left + handleRect.width - 7, top: handleRect.top + handleRect.height - 7 }}
        onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); const { element } = handleRect; const bounds = element.getBoundingClientRect(), computed = body.ownerDocument.defaultView?.getComputedStyle(element); resizing.current = { element, path: resizePath, x: event.clientX, y: event.clientY, width: Number.parseFloat(computed?.width ?? "") || bounds.width, height: Number.parseFloat(computed?.height ?? "") || bounds.height, inlineWidth: element.style.width, inlineHeight: element.style.height }; event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={(event) => { const current = resizing.current; if (!current) return; event.preventDefault(); current.element.style.width = `${Math.min(10000, Math.max(1, Math.round(current.width + event.clientX - current.x)))}px`; current.element.style.height = `${Math.min(10000, Math.max(1, Math.round(current.height + event.clientY - current.y)))}px`; }}
        onPointerUp={(event) => { event.preventDefault(); event.stopPropagation(); endResize(true); }} onPointerCancel={() => endResize(false)} />}
      {handleId && handleRect && resizePath && <CanvasSpacingHandles key={`${handleId}-${slot ?? ""}-${breakpoint}`} element={handleRect.element} rect={handleRect} enabled={handleRect.element.isConnected}
        allowed={(property) => spacing.allowed(resizePath, property)} commit={(property, value) => { const problem = spacing.commit(resizePath, property, value); if (problem) reportError(problem); }} />}
      {!preview && !editingId && toggles.active && <CanvasToggleTag body={body} selector={`[data-nw-owner="${scope}"][data-nw-node="${toggles.active}"]`} revision={rendered}
        open={toggles.open.has(toggles.active)} setOpen={(open) => toggles.setOpen(toggles.active!, open)} />}
      {editingId && <div className="nw-text-toolbar" role="toolbar" aria-label="文字の装飾" title={textEditHint} contentEditable={false}>
        {editingRow ? <span>この行の文字を編集します</span> : structureEditable ? <><button type="button" aria-label="太字" onMouseDown={(event) => event.preventDefault()} onClick={() => format("bold")}>B</button>
        <button type="button" aria-label="斜体" onMouseDown={(event) => event.preventDefault()} onClick={() => format("italic")}>I</button>
        {!(editing?.node.type === "element" && editing.node.tag === "a") && <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => { savedRange.current = body.ownerDocument.getSelection()?.rangeCount ? body.ownerDocument.getSelection()!.getRangeAt(0).cloneRange() : null; setLinkOpen(true); }}>リンク</button>}
        {editing?.node.type === "element" && editing.node.tag === "div" && <><button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => format("formatBlock", "p")}>段落</button><button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => format("formatBlock", "h2")}>見出し</button><button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => format("insertUnorderedList")}>箇条書き</button><button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => format("insertOrderedList")}>番号</button></>}</> : <span>リンクと装飾を保持して文字だけ編集します</span>}
        {linkOpen && <><input aria-label="リンク先URL" value={linkHref} onChange={(event) => { setLinkHref(event.target.value); setLinkError(""); }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); applyLink(); } }} /><button type="button" onClick={applyLink}>適用</button>{linkError && <span className="problem" role="alert">{linkError}</span>}</>}
        <span className="nw-text-hint" aria-hidden="true">{textEditShortHint}</span>
        <span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}>{textEditHint}</span>
      </div>}
    </div>, body)}
  </>;
}

/** 認証済みホストに接続する共通エディター。ネットワーク URL や秘密を所有しない。 */
export function PageEditor({ adapter, initialTarget, siteSettingsInDashboard, toolbarStart, toolbarAction, publishControl, blocks = emptyBlocks, builder, previewComponent, insertableBlocks, assets, externalFramePolicy, blankEmbeds: blankEmbedInput, xPostFrameUrl, enableUrlEmbeds = false, breakpoints: hostBreakpoints, mobilePreviewWidth, autosave, recovery, measurePerformance }: PageEditorProps) {
  const adapterRef = useRef(adapter); adapterRef.current = adapter;
  const measuredInitialLoad = useRef(false);
  const pendingMeasurement = useRef<{ target: EditorTarget; initial: boolean; signal: AbortSignal; finish: () => void } | null>(null);
  const pendingRenderPerformance = useRef<EditorPerformanceMeasurement | null>(null);
  const blankEmbeds = useMemo(() => blankEmbedInput === undefined ? undefined : parseBlankEmbedRegistry(blankEmbedInput), [blankEmbedInput]);
  const blankEmbedReady = !!blankEmbeds?.entries.length;
  const initialTargetRef = useRef<EditorTarget | null>(initialTarget ?? null);
  const [sites, setSites] = useState<readonly EditorSite[]>([]), [siteId, setSiteId] = useState("");
  const siteIdRef = useRef(siteId); siteIdRef.current = siteId;
  const [pages, setPages] = useState<readonly EditorPage[]>([]), [session, setSession] = useState<Session | null>(null);
  const [formCompletionPages, setFormCompletionPages] = useState<{ target: string; status: "idle" | "loading" | "ready" | "error"; pages: readonly EditorPage[] }>({ target: "", status: "idle", pages: [] });
  const sessionRef = useRef(session); sessionRef.current = session;
  const [contentMode, setContentMode] = useState<{ target: string; undo: PageDocument | undefined; redo: PageDocument | undefined }>();
  const contentOnly = !!contentMode && contentMode.target === targetKeyOf(session?.target);
  const pageSessionCache = useRef(new EditorSessionCache(4));
  const [selectedId, setSelectedId] = useState<string | null>(null), [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]), [selectedLocalizationUnit, setSelectedLocalizationUnit] = useState<string | null>(null), [selectedCanvasNode, setSelectedCanvasNode] = useState<string | null>(null), [width, setWidth] = useState(1280), [widthField, setWidthField] = useState("1280");
  const selectedIdRef = useRef(selectedId); selectedIdRef.current = selectedId;
  const selectedNodeIdsRef = useRef(selectedNodeIds); selectedNodeIdsRef.current = selectedNodeIds;
  useEffect(() => { setWidthField(String(width)); }, [width]);
  // 選んだ業務ブロックの表示領域。of は安定 ID で、兄弟の挿入・移動でも同じブロックへ留まる。
  const [slotChoice, setSlotChoice] = useState<{ of: string; name: string | null; back?: string } | null>(null);
  // CMS の本文を入れる要素で選んだ本文の要素の種類。part が null なら要素全体（back は戻る前の種類）。
  const [richTextChoice, setRichTextChoice] = useState<{ of: string; part: RichTextStylePart | null; back?: RichTextStylePart } | null>(null);
  const [decorationChoice, setDecorationChoice] = useState<DecorationChoice | null>(null);

  const [fieldEpoch, setFieldEpoch] = useState(0), [assetResolveEpoch, setAssetResolveEpoch] = useState(0), [assetProviderEpoch, setAssetProviderEpoch] = useState(0);
  const [assetPanelMounted, setAssetPanelMounted] = useState(false);
  const [notice, setNotice] = useState("");
  // 入力中のライブプレビュー。基準の文書が変わった（確定・undo/redo・保存・移動）時点で無効になる。
  const [draft, setDraft] = useState<{ base: PageDocument; document: PageDocument } | null>(null);
  // 編集中の状態（ホバー等）はキャンバスへ強制表示する。動きは初期は止め、選択枠がずれないようにする。
  const [styleState, setStyleState] = useState<StyleState>("normal"), [motion, setMotion] = useState(false), [replay, setReplay] = useState(0);
  const [scaleMode, setScaleMode] = useState<WorkspaceScale>("fit"), [stageSize, setStageSize] = useState({ width: 0, height: 0, bottomInset: 0 }), stageRef = useRef<HTMLDivElement>(null);
  const builderDefinition = useMemo(() => {
    const resolved = resolveBuilderDefinition(builder);
    return enableUrlEmbeds ? resolved : { ...resolved, insertions: resolved.insertions.filter((entry) => entry.id !== "embed-url") };
  }, [builder, enableUrlEmbeds]);
  const fallbackBreakpointSettings = useMemo(() => breakpointSettingsFromLegacy(hostBreakpoints, mobilePreviewWidth), [hostBreakpoints, mobilePreviewWidth]);
  const breakpointSettings = useBreakpointSettings(adapter, siteId, fallbackBreakpointSettings), breakpointView = breakpointPreview(breakpointSettings.settings);
  const breakpoints = breakpointSettings.editable ? breakpointView.breakpoints : normalizeBreakpoints(hostBreakpoints);
  const basePreviewWidth = breakpointSettings.editable ? breakpointView.basePreviewWidth : mobilePreviewWidth;
  const baseBreakpointLabel = breakpointSettings.editable ? breakpointView.baseLabel : "モバイル", canvasPreview = hostPreviewComponent(previewComponent);
  const [busy, setBusy] = useState(""), [pendingFields, setPendingFields] = useState<Record<string, "page" | "site">>({});
  const [navigation, setNavigation] = useState<Navigation | null>(null), [plan, setPlan] = useState<EditorReleasePlan | null>(null), [confirmed, setConfirmed] = useState(false), [releaseSetPages, setReleaseSetPages] = useState<readonly EditorPage[] | null>(null);
  const [localeRelease, setLocaleRelease] = useState<EditorLocaleReleaseState | null>(null), [localeReleasePlan, setLocaleReleasePlan] = useState<EditorLocaleReleasePlan | null>(null);
  const [localeReleaseConfirmed, setLocaleReleaseConfirmed] = useState(false), [localeReleaseLoading, setLocaleReleaseLoading] = useState(false), [localeReleaseEpoch, setLocaleReleaseEpoch] = useState(0);
  const [localeRollbackId, setLocaleRollbackId] = useState("");
  const [addType, setAddType] = useState("p"), [addCategory, setAddCategory] = useState<InsertionCategory>("basic"), [parentId, setParentId] = useState(""), [rollbackRevision, setRollbackRevision] = useState("");
  const [panel, setPanel] = useState<"add" | "pages" | "layers" | "styles" | "assets" | "upload" | "stock" | "connect" | "components" | "history" | "content">("pages");
  const [contentSearch, setContentSearch] = useState("");
  const [recentTargets, setRecentTargets] = useState<Readonly<Record<string, readonly EditorTarget[]>>>({});
  const [contentKind, setContentKind] = useState<"text" | "photos">("text");
  const [layerSelectionVersion, setLayerSelectionVersion] = useState(0);
  const [canvasReveal, setCanvasReveal] = useState<{ target: string; id: string } | null>(null);
  const itemListReturn = useRef<{ target: string; listId: string; rowId: string | undefined; tab: InspectorTab } | null>(null);
  const itemListFocus = useRef<string | null>(null);
  const restoreItemListFocus = useCallback((listId: string, target: HTMLButtonElement) => {
    if (itemListFocus.current !== listId) return;
    itemListFocus.current = null;
    target.focus({ preventScroll: true });
  }, []);
  const [inspector, setInspector] = useState<Inspector>("page"), [elementTab, setElementTab] = useState<InspectorTab>("text"), [preview, setPreview] = useState(false);
  const [cmsPreview, setCmsPreview] = useState<PageDocument>();
  const [cmsListSource, setCmsListSource] = useState<{ target: EditorTarget; savedBindings: string | undefined; project: EditorCmsListCanvas | null }>();
  const [cmsListRetry, setCmsListRetry] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false), shortcutClose = useRef<HTMLButtonElement>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [groupChange, setGroupChange] = useState<{ operation: BoxGroupOperation; base: string; componentId: string | null } | null>(null);
  const workspace = useRef<HTMLDivElement>(null), startTextEdit = useRef<((id: string) => boolean | string) | null>(null);
  const shortcutListener = useRef<(event: KeyboardEvent, inCanvas: boolean) => void>(() => {});
  const onShortcut = useCallback((event: KeyboardEvent, inCanvas = false) => shortcutListener.current(event, inCanvas), []);
  useEffect(() => {
    const editor = workspace.current, owner = editor?.ownerDocument, view = owner?.defaultView;
    if (!editor || !owner || !view) return;
    const listen = (event: KeyboardEvent) => {
      const target = event.target;
      const noFocus = target === owner.body || target === owner.documentElement || target === owner || target === view;
      if (event.composedPath().includes(editor) || noFocus && owner.querySelectorAll(".nw-editor").length === 1) onShortcut(event);
    };
    view.addEventListener("keydown", listen, true);
    return () => view.removeEventListener("keydown", listen, true);
  }, [onShortcut]);
  // Dialog が元のフォーカスを記録した後に閉じるボタンへ移す。
  useEffect(() => { if (shortcutsOpen) shortcutClose.current?.focus(); }, [shortcutsOpen]);
  const [leftPanelOpen, setLeftPanelOpen] = useState(true), [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [breakpointSettingsOpen, setBreakpointSettingsOpen] = useState(false);
  const [localizationManual, setLocalizationManual] = useState<EditorLocalizationManualBuffer | null>(null);
  const [siteComponentReturn, setSiteComponentReturn] = useState<EditorTarget | null>(null);
  const [layerDrop, setLayerDrop] = useState<{ id: string; position: "before" | "inside" | "after" } | null>(null);
  const dragItem = useRef<DragItem | null>(null);
  const [picker, setPicker] = useState<AssetPicker | null>(null), [localizationAssetUnit, setLocalizationAssetUnit] = useState<string | null>(null), visiblePanel = picker || localizationAssetUnit ? "assets" : panel;
  const cmsAdapter = adapter.cmsBindings, hasAssetConnections = !!assets?.listProviders && !assets.combinedPanel;
  const detachedCmsLists = useRef(new WeakMap<EditorTarget, Map<string, { list: CmsPageListBinding; index: number }>>());
  const [connectionTab, setConnectionTab] = useState<"collections" | "assets">("collections");
  const assetPanelKind = visiblePanel === "upload" ? "upload" : visiblePanel === "stock" ? "stock" : visiblePanel === "connect" ? "cms" : undefined;
  const assetPanelLabel = visiblePanel === "upload" ? "アップロード" : visiblePanel === "stock" ? "ストック" : visiblePanel === "connect" ? cmsAdapter ? "CMS 素材" : "接続" : "アセット";
  const connectedAssetsVisible = visiblePanel === "connect" && hasAssetConnections && (!cmsAdapter || connectionTab === "assets");
  const assetPanelVisible = visiblePanel === "assets" || visiblePanel === "upload" || visiblePanel === "stock" || connectedAssetsVisible;
  useEffect(() => { if (assetPanelVisible) setAssetPanelMounted(true); }, [assetPanelVisible]);
  const tools: readonly (readonly [ToolName, string])[] = [
    ["add", "追加"], ["pages", "ページ"], ["layers", "レイヤー"], ["styles", "スタイル"],
    ...(assets ? hasAssetConnections ? [["upload", "アップロード"], ["stock", "ストック"]] as const : [["assets", "アセット"]] as const : []),
    ...(cmsAdapter || hasAssetConnections ? [["connect", "接続"]] as const : []),
    ["components", "コンポーネント"]
  ];
  useEffect(() => { setPicker(null); }, [selectedId, selectedCanvasNode]);
  // 共通部品は adapter.components があるホストだけ。usage は undefined が取得中、null が取得失敗。editing は編集中の部品。
  const components = adapter.components, [library, setLibrary] = useState<LibrarySession | null>(null), libraryRef = useRef(library); libraryRef.current = library;
  const libraryPresent = library?.history.present;
  const [libraryFailed, setLibraryFailed] = useState(false), [usage, setUsage] = useState<readonly ComponentUsageEntry[] | null | undefined>(undefined);
  // libraryEpoch はサイトの部品ライブラリを開くたびに増やし、端末の退避内容を確かめ直す（部品を読み直すでは増やさない）。
  const [libraryReload, setLibraryReload] = useState<LibraryReload | null>(null), [libraryEpoch, setLibraryEpoch] = useState(0);
  const [editing, setEditing] = useState<string | null>(null), [componentDialog, setComponentDialog] = useState<ComponentDialogState | null>(null), usageRequest = useRef<AbortController | null>(null);
  useEffect(() => { setContentSearch(""); setContentKind("text"); }, [session?.target.siteId, session?.target.pageId, session?.target.locale, editing]);
  const request = useRef<AbortController | null>(null), action = useRef<AbortController | null>(null), pageList = useRef<AbortController | null>(null), releaseRead = useRef<AbortController | null>(null);
  const initialLoadPerformance = useRef<EditorPerformanceMeasurement | null>(null), initialLoadPerformanceStarted = useRef(false);
  const pendingLoadPerformance = useRef<{ measurement: EditorPerformanceMeasurement | null; target: EditorTarget } | null>(null);
  const pendingEditRender = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (initialLoadPerformanceStarted.current) return;
    initialLoadPerformanceStarted.current = true;
    initialLoadPerformance.current = beginEditorPerformance("load");
  }, []);
  const finishInitialLoadPerformance = useCallback((outcome: EditorPerformanceOutcome = "success") => {
    const measurement = initialLoadPerformance.current;
    if (!measurement) return;
    initialLoadPerformance.current = null;
    finishEditorPerformance(measurement, outcome);
  }, []);
  const englishPublicationRequest = useRef<AbortController | null>(null);
  const [englishPublicationBusy, setEnglishPublicationBusy] = useState<"refresh" | "retry" | null>(null);
  useEffect(() => () => action.current?.abort(), [adapter]);
  useEffect(() => {
    englishPublicationRequest.current?.abort(); englishPublicationRequest.current = null; setEnglishPublicationBusy(null);
    return () => englishPublicationRequest.current?.abort();
  }, [adapter, session?.target.siteId, session?.target.pageId, session?.target.locale]);
  useEffect(() => {
    const target = session?.target, list = adapter.listFormCompletionPages;
    if (!target || !list) { setFormCompletionPages({ target: "", status: "idle", pages: [] }); return; }
    const key = targetKeyOf(target), controller = new AbortController();
    setFormCompletionPages({ target: key, status: "loading", pages: [] });
    list.call(adapter, { siteId: target.siteId, pageId: target.pageId, locale: target.locale }, controller.signal).then((result) => {
      const current = sessionRef.current;
      if (!controller.signal.aborted && current && sameTarget(current.target, target)) setFormCompletionPages({ target: key, status: "ready", pages: Array.isArray(result) ? result : [] });
    }).catch(() => {
      const current = sessionRef.current;
      if (!controller.signal.aborted && current && sameTarget(current.target, target)) setFormCompletionPages({ target: key, status: "error", pages: [] });
    });
    return () => controller.abort();
  }, [adapter, session?.target.siteId, session?.target.pageId, session?.target.locale]);
  const [pageChange, setPageChange] = useState<PageChangeStart | null>(null), siteSettings = useSiteSettings(adapter, siteId, blocks, libraryPresent);
  const [styleMigration, setStyleMigration] = useState<{ target: EditorTarget; source: string; document: PageDocument; styles: SiteStyles } | null>(null);
  const siteWorkBlocked = siteSettings.stylesDirty || siteSettings.busy;
  // 文書と同じ読込要求で得た設定は、設定パネル側の独立読込が失敗してもそのセッションの描画・検証に使える。
  const activeSiteStyles = siteSettings.status === "ready" && siteSettings.settings ? siteSettings.styles : session?.siteStyles ?? siteSettings.styles;
  const siteSettingsRef = useRef(siteSettings); siteSettingsRef.current = siteSettings;
  const [saveFailure, setSaveFailure] = useState<{ kind: SaveProblem; detail: string } | null>(null);
  const problem = saveFailure?.kind ?? null;
  const [savedAt, setSavedAt] = useState<Date | null>(null), [loadEpoch, setLoadEpoch] = useState(0);
  const [pageLoadFailure, setPageLoadFailure] = useState<{ target: EditorTarget; detail: string } | null>(null);
  const [conflictView, setConflictView] = useState(0), [recoveryCompare, setRecoveryCompare] = useState(false);
  const [recoveryFailure, setRecoveryFailure] = useState<{ offer: RecoveryOffer | RecoveredLibrary; detail: string } | null>(null);
  // 訳文の原文検証・再構成には保存済みのサイト共通スタイルを使う。設定を読むホストでは読込が終わるまで待ち、読めなければ文書と同じ読込で得た設定か文書単体で進める。
  const savedSiteStylesReady = !adapter.readSiteSettings || siteSettings.status === "ready" || siteSettings.status === "error";
  const savedSiteStyles = siteSettings.status === "ready" ? siteSettings.settings : session?.siteStyles;
  const localization = useEditorLocalization(adapter, siteId, session?.target, blocks, libraryPresent,
    savedSiteStylesReady, savedSiteStyles, loadEpoch, setNotice);
  const sessionLocalizationSite = localization.site?.config.siteId === session?.target.siteId ? localization.site : null;
  let selectedLocale: LocalizationLocale | undefined;
  try { if (sessionLocalizationSite && session) selectedLocale = editorLocalizationLocaleFor(sessionLocalizationSite.config, session.target.locale); } catch { /* read hook reports the invalid mapping */ }
  const targetMode = !!sessionLocalizationSite && !!selectedLocale && selectedLocale !== sessionLocalizationSite.config.sourceLocale;
  const nameTarget = session?.target, nameTargetKey = targetKeyOf(nameTarget);
  const [nameCapability, setNameCapability] = useState<{ target: string; adapter: PageEditorProps["adapter"]; epoch: number; supported: boolean }>();
  useEffect(() => {
    if (!nameTarget || !adapter.discoverPageNodeNames) return;
    const controller = new AbortController();
    const update = (supported: boolean) => {
      if (!controller.signal.aborted) setNameCapability({ target: nameTargetKey, adapter, epoch: loadEpoch, supported });
    };
    void adapter.discoverPageNodeNames(nameTarget, controller.signal).then((value) => update(value === true), () => update(false));
    return () => controller.abort();
  }, [adapter, nameTargetKey, loadEpoch]);
  const pageNodeNames = nameCapability?.target === nameTargetKey && nameCapability.adapter === adapter && nameCapability.epoch === loadEpoch && nameCapability.supported;
  const hostSourceReady = !!session && adapter.localization?.sourceDocumentLocale?.(session.target.siteId) === session.target.locale
    && (!sessionLocalizationSite || selectedLocale === sessionLocalizationSite.config.sourceLocale);
  const localePublication = !!adapter.localization?.readRelease && !!adapter.localization.prepareRelease && !!adapter.localization.applyRelease && !!adapter.localization.rollbackRelease;
  const localizationReady = !localization.supported || hostSourceReady || localization.siteState === "ready" && !!sessionLocalizationSite && !!selectedLocale &&
    (selectedLocale === sessionLocalizationSite.config.sourceLocale || localization.pageState === "ready" && !!localization.context && !!session && sameTarget(localization.context.target, session.target));
  const problemRef = useRef(problem); problemRef.current = problem;
  // 入力途中の欄を持ち主ごとに記録する。「サイト共通」の欄はページの未確定の入力に数えず、自身の入力でサイト共通の編集を止めない。
  const pendingFor = (owner: "page" | "site") => (key: string, value: boolean) => setPendingFields((previous) => {
    if ((previous[key] === owner) === value) return previous;
    const next = { ...previous }; if (value) next[key] = owner; else delete next[key]; return next;
  });
  const pending = useMemo(() => pendingFor("page"), []), sitePending = useMemo(() => pendingFor("site"), []);
  const pageInputPending = Object.values(pendingFields).includes("page");
  const manualInputPending = !!localizationManual?.pending && !!session && sameTarget(localizationManual.target, session.target);
  const hasInput = Object.keys(pendingFields).length > 0 || manualInputPending, dirty = !!session && needsPageSave(session);
  const interactionStateRef = useRef({ hasInput, hasDraft: !!draft, editing: !!editing });
  interactionStateRef.current = { hasInput, hasDraft: !!draft, editing: !!editing };
  const masterId = editing && libraryPresent?.components.some((component) => component.id === editing) ? editing : null;
  const canNameNode = !targetMode && (masterId ? components?.nodeNames === true : pageNodeNames);
  const libraryDirty = !!library && libraryFingerprint(library.history.present) !== library.saved, pendingChanges = dirty || libraryDirty, locale = session?.target.locale ?? "ja";
  const blocked = !!busy || !!plan || !!localeReleasePlan || !!pageChange || !!releaseSetPages;
  const versions = useVersionHistory({ adapter, blocks, components: libraryPresent, target: session?.target, version: session?.version, epoch: loadEpoch, report: setNotice,
    guard: () => hasInput ? "入力を適用するか取り消してから版を選んでください。" : busy ? "処理が完了してから版を選んでください。" : undefined });
  useEffect(() => { if (panel === "history" && !versions.open) setPanel("pages"); }, [panel, versions.open]);
  // 部品の保存中はライブラリの編集だけを止め、ページは保存中と同じく編集を続けられる。版の表示中はどちらも止める。
  const documentReadOnly = !masterId ? session?.readOnly : undefined;
  const historyMode = !!versions.viewing, libraryBlocked = (blocked && busy !== "保存中") || historyMode || targetMode || siteSettings.stylesDirty || siteSettings.busy || !localizationReady,
    pageOperationalBlocked = (blocked && busy !== "保存中" && busy !== "コンポーネントを保存中") || historyMode || !localizationReady,
    pageBlocked = pageOperationalBlocked || !!documentReadOnly;
  const editBlocked = masterId ? libraryBlocked : pageBlocked || siteSettings.stylesDirty || siteSettings.busy;
  // ページの作業コピーは文書ごとに退避する。ページ読込時のサイトスタイルと共通部品で検証する。
  const recoveryState = useRecovery({ store: recovery, session: session && !session.readOnly ? { target: session.target, version: session.version, present: session.history.present,
    ...(session.cmsBindings === undefined ? {} : { cmsBindings: session.cmsBindings }) } : undefined, dirty: dirty && !session?.readOnly, blocks, components: libraryPresent, siteStyles: session?.siteStyles, epoch: loadEpoch, report: setNotice });
  // 部品ライブラリはサイトごとに退避する（ストアが部品の退避に対応する場合だけ）。提案は保存済みの最新の部品に重ねた結果で示す。
  const libraryRecovery = useLibraryRecovery({ store: recovery, session: library ? { siteId: library.siteId, version: library.version, present: library.history.present, saved: library.savedLibrary } : undefined, dirty: libraryDirty, blocks, epoch: libraryEpoch, report: setNotice });
  const libraryMerge = useMemo(() => libraryRecovery.offer && library && libraryRecovery.offer.siteId === library.siteId ? mergeRecoveredLibrary(libraryRecovery.offer, library.savedLibrary, blocks) : null, [libraryRecovery.offer, library?.siteId, library?.savedLibrary, blocks]);
  // 自動保存は STUDIO と同じく常に有効（切り替えのスイッチは出さない）。手動保存だけのホストでは autosave を省く。
  const autosaveMs = autosaveDelay(autosave), autosaveActive = autosaveMs !== undefined;
  // オフラインで失敗した後、接続が戻ったら自動保存は1回だけ再試行する。
  const online = useOnline(() => { if (problemRef.current !== "offline") return; if (!autosaveActive) setSaveFailure({ kind: "failed", detail: "編集内容は保持しています。再試行して保存してください。" }); else if (!pendingChanges) setSaveFailure(null); else void save("auto"); });
  const otherModal = !!plan || !!localeReleasePlan || !!navigation || !!pageChange || !!releaseSetPages || breakpointSettingsOpen || conflictView > 0 || recoveryCompare || versions.dialog !== null || !!componentDialog || !!libraryReload || shortcutsOpen || !!groupChange;
  const modal = otherModal || commandPaletteOpen;
  // 自動保存は手動保存と同じく部品 → ページの順に保存する。部品とページのどちらが変わっても待ち直す。
  const autosaveSubject = useMemo(() => [session?.history.present, session?.cmsBindings, libraryPresent], [session?.history.present, session?.cmsBindings, libraryPresent]);
  // ページが無いサイトでも、部品の変更は部品ライブラリ単位の key で自動保存する（部品の端末への退避は、ストアが対応する場合だけのため）。
  const autosaveKey = (target: EditorTarget | undefined, lib: LibrarySession | null) => target ? targetKeyOf(target) : lib ? JSON.stringify(["library", lib.siteId]) : "";
  useAutosave(autosaveMs, autosaveActive && pendingChanges && !siteWorkBlocked && (!dirty || !session?.readOnly) && !hasInput && !busy && !modal && !historyMode && online && !problem && localizationReady, autosaveSubject, autosaveKey(session?.target, library),
    (key) => { if (autosaveKey(sessionRef.current?.target, libraryRef.current) === key) void save("auto"); });
  const replace = useCallback((next: Session | null, options: { measureEdit?: boolean } = {}) => {
    const current = sessionRef.current;
    if (options.measureEdit !== false && current && next && sameTarget(current.target, next.target) && current.history.present !== next.history.present && !pendingLoadPerformance.current) {
      pendingEditRender.current?.();
      pendingEditRender.current = measurePerformance?.("edit-render") ?? null;
    }
    sessionRef.current = next;
    setSession(next);
  }, [measurePerformance]);
  useLayoutEffect(() => {
    const pending = pendingEditRender.current;
    if (!pending) return;
    const view = workspace.current?.ownerDocument.defaultView;
    if (!view?.requestAnimationFrame) {
      pendingEditRender.current = null;
      pending();
      return;
    }
    const frame = view.requestAnimationFrame(() => {
      if (pendingEditRender.current !== pending) return;
      pendingEditRender.current = null;
      pending();
    });
    return () => view.cancelAnimationFrame(frame);
  }, [session?.history.present]);
  const replaceLibrary = useCallback((next: LibrarySession | null) => { libraryRef.current = next; setLibrary(next); }, []);
  useEffect(() => {
    releaseRead.current?.abort(); setLocaleRelease(null); setLocaleRollbackId("");
    if (!targetMode || !localePublication || !localization.site || !selectedLocale) { setLocaleReleaseLoading(false); return; }
    const controller = new AbortController(); releaseRead.current = controller; setLocaleReleaseLoading(true);
    adapter.localization!.readRelease!({ siteId: localization.site.config.siteId, locale: selectedLocale }, controller.signal).then((value) => {
      if (!controller.signal.aborted) setLocaleRelease(parseEditorLocaleReleaseState(value, localization.site!.config.siteId, selectedLocale!));
    }).catch(() => { if (!controller.signal.aborted) setNotice("この言語の公開状態を読み込めませんでした。管理者権限と接続を確認して再試行してください。"); })
      .finally(() => { if (!controller.signal.aborted) setLocaleReleaseLoading(false); });
    return () => controller.abort();
  }, [adapter, localePublication, targetMode, localization.site?.config.siteId, selectedLocale, localeReleaseEpoch]);
  const refreshUsage = useCallback((siteId: string) => {
    if (!components) return;
    usageRequest.current?.abort(); const controller = new AbortController(); usageRequest.current = controller;
    components.listUsage(siteId, controller.signal).then((entries) => { if (!controller.signal.aborted) setUsage(parseUsage(entries, siteId)); })
      .catch(() => { if (!controller.signal.aborted) setUsage(null); });
  }, [components]);
  /** ページより先に読み、失敗してもページの読込は続ける（部品を含むページは検証できず表示できない）。 */
  const openLibrary = useCallback(async (siteId: string, signal: AbortSignal) => {
    if (!components) return;
    try {
      const snapshot = await components.readLibrary(siteId, signal);
      if (signal.aborted || siteIdRef.current !== siteId) return;
      replaceLibrary(librarySessionFrom(snapshot, siteId, blocks)); setLibraryFailed(false); setLibraryEpoch((value) => value + 1); refreshUsage(siteId);
    } catch { if (!signal.aborted && siteIdRef.current === siteId) setLibraryFailed(true); }
  }, [components, blocks, replaceLibrary, refreshUsage]);
  const load = useCallback(async (target: EditorTarget, options?: { preserveView?: boolean; metric?: "load" | "page-switch" }): Promise<boolean> => {
    const metric = options?.metric ?? "load";
    const measurement = metric === "load" && initialLoadPerformance.current
      ? initialLoadPerformance.current
      : beginEditorPerformance(metric);
    if (measurement === initialLoadPerformance.current) initialLoadPerformance.current = null;
    const initial = !measuredInitialLoad.current;
    const finish = initial || metric === "page-switch" ? measurePerformance?.(initial ? "initial-load" : "page-switch") : undefined;
    let performanceOutcome: EditorPerformanceOutcome = "success";
    const editorTarget: EditorTarget = { siteId: target.siteId, pageId: target.pageId, locale: target.locale };
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setBusy("読込中"); setNotice(""); setPageLoadFailure(null); setRecoveryFailure(null);
    try {
      const currentComponents = libraryRef.current?.history.present;
      const currentSiteSettings = siteSettingsRef.current;
      const cachedSiteSettings = currentSiteSettings.status === "ready" && currentSiteSettings.settings && currentSiteSettings.version
        ? { settings: currentSiteSettings.settings, version: currentSiteSettings.version,
          ...(currentSiteSettings.publishedVersion === undefined ? {} : { publishedVersion: currentSiteSettings.publishedVersion }),
          ...(currentSiteSettings.publishedStyles === undefined ? {} : { publishedStyles: currentSiteSettings.publishedStyles }) } : undefined;
      const settingsVersion = currentSiteSettings.status === "ready" ? currentSiteSettings.version
        : currentSiteSettings.status === "error" ? null : undefined;
      const cached = pageSessionCache.current.getLatest(editorTarget, currentComponents, 5 * 60_000, settingsVersion);
      let loaded: EditorSessionLoad, revalidation: Promise<EditorSessionLoad> | undefined;
      if (cached) {
        recordEditorReadPerformance({ source: "cache", durationMs: 0, serverTiming: [] });
        loaded = { session: cached.session, ...(cached.siteSettings ? { siteSettings: cached.siteSettings } : {}), ...(cached.warning ? { warning: cached.warning } : {}) };
        revalidation = readEditorSession(adapter, editorTarget, controller.signal, blocks, currentComponents,
          { cache: pageSessionCache.current, cached, ...(cachedSiteSettings ? { siteSettings: cachedSiteSettings } : {}) });
      } else {
        loaded = await readEditorSession(adapter, editorTarget, controller.signal, blocks, currentComponents,
          { cache: pageSessionCache.current, ...(cachedSiteSettings ? { siteSettings: cachedSiteSettings } : {}) });
      }
      if (controller.signal.aborted) return false;
      if (loaded.siteSettings && loaded.siteSettings.version !== siteSettingsRef.current.version) siteSettingsRef.current.acceptSnapshot(loaded.siteSettings);
      if (finish) pendingMeasurement.current = { target: loaded.session.target, initial, signal: controller.signal, finish };
      pendingLoadPerformance.current = { measurement, target: editorTarget };
      pendingRenderPerformance.current = beginEditorPerformance("render");
      replace(loaded.session);
      setRecentTargets((current) => {
        const visited = current[editorTarget.siteId] ?? [];
        if (visited[0] && sameTarget(visited[0], editorTarget)) return current;
        return { ...current, [editorTarget.siteId]: [editorTarget, ...visited.filter((page) => !sameTarget(page, editorTarget))].slice(0, 6) };
      });
      if (!options?.preserveView) {
        setSelectedId(null); setSelectedNodeIds([]); setInspector("page"); setSelectedLocalizationUnit(null);
        setSelectedCanvasNode(null); setLocalizationManual(null); setPicker(null); setDraft(null);
      }
      setFieldEpoch((value) => value + 1); setAssetResolveEpoch((value) => value + 1); setAssetProviderEpoch((value) => value + 1); setPendingFields({}); setPlan(null); setRollbackRevision(""); setParentId("");
      setSaveFailure(null); setSavedAt(null); setConflictView(0); setRecoveryCompare(false); setLoadEpoch((value) => value + 1); setEditing(null);
      if (loaded.warning) setNotice(loaded.warning);
      if (revalidation) {
        const displayed = loaded.session;
        void revalidation.then((fresh) => {
          if (controller.signal.aborted || request.current !== controller) return;
          const current = sessionRef.current;
          if (!current || current !== displayed || !sameTarget(current.target, editorTarget)) return;
          const localInteraction = interactionStateRef.current;
          const settingsChanged = !!fresh.siteSettings && fresh.siteSettings.version !== siteSettingsRef.current.version;
          const sessionChanged = editorSessionFreshness(current) !== editorSessionFreshness(fresh.session);
          if (needsPageSave(current) || localInteraction.hasInput || localInteraction.hasDraft || localInteraction.editing) {
            if (settingsChanged || sessionChanged) setNotice("ページの保存内容が更新されています。手元の編集は保持しました。保存時に最新の版との競合を確認します。");
            return;
          }
          if (fresh.siteSettings && settingsChanged) siteSettingsRef.current.acceptSnapshot(fresh.siteSettings);
          if (settingsChanged || sessionChanged) {
            replace(fresh.session, { measureEdit: false });
            setSelectedId(null); setSelectedNodeIds([]); setSelectedCanvasNode(null); setDraft(null); setEditing(null);
            setFieldEpoch((value) => value + 1); setAssetResolveEpoch((value) => value + 1); setAssetProviderEpoch((value) => value + 1); setLoadEpoch((value) => value + 1);
            if (fresh.warning) setNotice(fresh.warning);
          }
        }).catch(() => {
          // 読み直しに失敗しても最後に検証できた保存済みセッションは表示し続ける。
        });
      }
      return true;
    } catch (error) {
      performanceOutcome = "failed";
      if (!controller.signal.aborted) setPageLoadFailure({ target: editorTarget, detail: error instanceof Error ? error.message : "" });
      return false;
    }
    finally { if (!controller.signal.aborted) { if (performanceOutcome === "failed") finishEditorPerformance(measurement, performanceOutcome); setBusy(""); } }
  }, [adapter, blocks, replace, measurePerformance]);
  useEffect(() => {
    const pending = pendingLoadPerformance.current;
    if (!pending || !session || !sameTarget(pending.target, session.target)) return;
    pendingLoadPerformance.current = null;
    finishEditorPerformance(pending.measurement);
    const renderMeasurement = pendingRenderPerformance.current;
    pendingRenderPerformance.current = null;
    finishEditorPerformance(renderMeasurement);
  }, [loadEpoch, session?.target.siteId, session?.target.pageId, session?.target.locale]);
  const lastStyleSave = useRef(siteSettings.styleSaveEpoch);
  useEffect(() => {
    if (lastStyleSave.current === siteSettings.styleSaveEpoch) return;
    lastStyleSave.current = siteSettings.styleSaveEpoch;
    const current = sessionRef.current;
    if (styleMigration && current && sameTarget(current.target, styleMigration.target) && fingerprint(current.history.present) === styleMigration.source) {
      try {
        const document = editDocument(current.history.present, { type: "restore", document: styleMigration.document }, blocks, current.locks, libraryRef.current?.history.present, siteSettings.settings);
        replace({ ...current, operationQueue: fallbackOperations(current.operationQueue), siteStyles: styleMigration.styles, history: commitHistory(current.history, document) });
        setStyleMigration(null); setNotice("サイト共通スタイルを保存しました。移行したページの下書きを保存してください。");
      } catch { setNotice("サイト共通スタイルを保存しましたが、ページの移行を適用できませんでした。ページの編集内容は保持しています。"); }
    } else if (current && !needsPageSave(current)) void load(current.target, { preserveView: true });
  }, [siteSettings.styleSaveEpoch, load, blocks, replace, styleMigration, siteSettings.settings]);
  useEffect(() => {
    if (styleMigration && !siteSettings.stylesDirty && JSON.stringify(siteSettings.styles) !== JSON.stringify(styleMigration.styles)) setStyleMigration(null);
  }, [styleMigration, siteSettings.styles, siteSettings.stylesDirty]);
  useEffect(() => {
    const controller = new AbortController();
    adapter.listSites(controller.signal).then((result) => { if (!controller.signal.aborted) { setSites(result); setSiteId(result.find((site) => site.id === initialTargetRef.current?.siteId)?.id ?? result[0]?.id ?? ""); if (!result.length) finishInitialLoadPerformance("failed"); } })
      .catch(() => { if (!controller.signal.aborted) { setNotice("サイト一覧を読み込めませんでした。"); finishInitialLoadPerformance("failed"); } });
    return () => controller.abort();
  }, [adapter, finishInitialLoadPerformance]);
  useEffect(() => {
    if (!siteId) return;
    const controller = new AbortController(); setPages([]); setBusy("読込中");
    replaceLibrary(null); setLibraryReload(null); setLibraryFailed(false); setUsage(undefined); setEditing(null); usageRequest.current?.abort();
    const libraryRead = components ? openLibrary(siteId, controller.signal) : Promise.resolve();
    const pagesRead = Promise.resolve().then(() => controller.signal.aborted ? [] : adapter.listPages(siteId, controller.signal));
    const listed = Promise.all([libraryRead, pagesRead]).then(([, result]) => result);
    listed.then((result) => {
      if (controller.signal.aborted) return;
      if (result.some((page) => page.siteId !== siteId)) throw new Error("site mismatch");
      setPages(result);
      const requested = initialTargetRef.current;
      initialTargetRef.current = null;
      const first = result.find((page) => page.kind !== "shared") ?? result[0];
      const target = requested?.siteId === siteId && result.some((page) => page.pageId === requested.pageId) ? requested : first;
      if (target) void load(target); else { replace(null); setBusy(""); finishInitialLoadPerformance("failed"); }
    }).catch(() => { if (!controller.signal.aborted) { setNotice("ページ一覧を読み込めませんでした。"); setBusy(""); finishInitialLoadPerformance("failed"); } });
    return () => { controller.abort(); request.current?.abort(); pageList.current?.abort(); };
  }, [adapter, siteId, load, replace, components, openLibrary, replaceLibrary, finishInitialLoadPerformance]);
  useEffect(() => () => { request.current?.abort(); action.current?.abort(); pageList.current?.abort(); releaseRead.current?.abort(); }, []);
  useEffect(() => {
    pageSessionCache.current.clear();
    return () => pageSessionCache.current.clear();
  }, [adapter, blocks]);
  useEffect(() => () => usageRequest.current?.abort(), []);
  useEffect(() => {
    function prevent(event: BeforeUnloadEvent) { event.preventDefault(); }
    if (pendingChanges || hasInput || siteSettings.dirty) window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [pendingChanges, hasInput, siteSettings.dirty]);
  /** 開いている文書は保持したまま、ページ一覧だけを取り直す。 */
  async function reloadPages(): Promise<boolean> {
    const current = siteId; if (!current) return false;
    pageList.current?.abort(); const controller = new AbortController(); pageList.current = controller;
    try {
      const result = await adapter.listPages(current, controller.signal);
      if (controller.signal.aborted) return false;
      if (result.some((page) => page.siteId !== current)) throw new Error("site mismatch");
      setPages(result);
      if (adapter.localization) localization.reloadSite();
      return true;
    } catch { if (!controller.signal.aborted) setNotice("ページ一覧を読み込めませんでした。"); return false; }
  }
  async function pageApplied(page: EditorPage, change: EditorPageChange) {
    setBusy("読込中"); setPageChange(null); const done = pageChangeNotice(change, adapter.pagePathEditable);
    // 消したページは開けないので、同じ言語のホーム（無ければほかのページ）を開く。
    const opened = change.action === "delete"
      ? pages.find((entry) => entry.siteId === page.siteId && entry.locale === page.locale && entry.path === "/" && entry.pageId !== page.pageId)
        ?? pages.find((entry) => entry.siteId === page.siteId && entry.pageId !== page.pageId && (entry.kind ?? "page") === "page")
      : page;
    const listed = await reloadPages(), loaded = opened ? await load({ siteId: opened.siteId, pageId: opened.pageId, locale: opened.locale }, { metric: "page-switch" }) : false;
    if (!opened) {
      replace(null); setBusy(""); setPageLoadFailure(null); setSaveFailure(null); setSavedAt(null);
    }
    if (!listed) setNotice(`${done}ページ一覧を読み込めませんでした。再読込してください。`);
    else if (loaded || !opened) setNotice(done);
    // ページの追加・複製・公開範囲の変更で使用状況が変わるため取り直す。
    if (libraryRef.current) refreshUsage(libraryRef.current.siteId);
  }

  /** raw text は親要素の内容として選び、状態には ID のあるノードだけを保持する。 */
  function setSelection(path: NodePath | null, source: PageDocument | undefined = currentDocument(), mode: SelectionMode = "replace", rangeIds?: readonly string[]): string | null {
    const selected = path && source ? nodeAt(source, path) : undefined;
    const parent = selected?.type === "text" && path && path.length > 1 ? nodeAt(source!, path.slice(0, -1)) : undefined;
    const id = selected && selected.type !== "text" ? selected.id : parent && parent.type !== "text" ? parent.id : null;
    if (!source || !id) { setSelectedId(null); setSelectedNodeIds([]); return null; }
    const current = new Set(selectedNodeIds);
    const next = mode === "replace" ? [id]
      : mode === "range" ? [...selectedNodeIds.filter((candidate) => !(rangeIds ?? []).includes(candidate)), ...(rangeIds ?? [id])]
        : current.has(id) ? selectedNodeIds.filter((candidate) => candidate !== id) : [...selectedNodeIds, id];
    const nodes = [...new Set(next)].flatMap((candidate) => indexedNodesById(source, candidate)).filter((entry): entry is { node: Exclude<PageNode, { type: "text" }>; path: NodePath } => entry.node.type !== "text").sort((left, right) => {
      const count = Math.min(left.path.length, right.path.length);
      for (let at = 0; at < count; at++) if (left.path[at] !== right.path[at]) return left.path[at]! - right.path[at]!;
      return left.path.length - right.path.length;
    });
    const byId = new Map(nodes.map(({ node: item, path: itemPath }) => [item.id, itemPath] as const));
    const candidates = new Set(next.filter((candidate) => byId.has(candidate)));
    const kept: string[] = [], selectedAncestors: typeof nodes = [];
    const isAncestor = (ancestor: NodePath, path: NodePath) => ancestor.length < path.length && ancestor.every((part, at) => part === path[at]);
    for (const entry of nodes) {
      if (!candidates.has(entry.node.id)) continue;
      while (selectedAncestors.length && !isAncestor(selectedAncestors.at(-1)!.path, entry.path)) selectedAncestors.pop();
      if (selectedAncestors.length) continue;
      kept.push(entry.node.id); selectedAncestors.push(entry);
    }
    const preferredPath = byId.get(id);
    const preferredAncestor = preferredPath && [...kept].reverse().find((candidate) => {
      const candidatePath = byId.get(candidate)!;
      return candidatePath.length <= preferredPath.length && candidatePath.every((part, at) => part === preferredPath[at]);
    });
    const primary = kept.includes(id) ? id : preferredAncestor ?? kept.at(-1) ?? null;
    setSelectedNodeIds(kept); setSelectedId(primary); return primary;
  }

  function navigate(next: Navigation) {
    setNavigation(null);
    if (next.type === "inspector") { setLocalizationManual(null); setPendingFields({}); setInspector(next.inspector); return; }
    if (next.type === "node") { setLocalizationManual(null); setSelection(next.path); setElementTab(defaultElementTab(next.path)); setSelectedLocalizationUnit(null); setSelectedCanvasNode(next.canvasId ?? null); setInspector("element"); setDraft(null); setStyleState("normal"); return; }
    if (next.type === "localization-unit") { setLocalizationManual(null); setSelection(null); setSelectedCanvasNode(next.canvasId); setSelectedLocalizationUnit(next.unitId); setInspector("localization"); setDraft(null); return; }
    if (next.type === "page") { void load(next.target, { metric: "page-switch" }); return; }
    setSelection(null); setInspector("page"); setSelectedLocalizationUnit(null); setSelectedCanvasNode(null); setLocalizationManual(null); setFieldEpoch((value) => value + 1); setPendingFields({});
    setPicker(null);
    if (editing) { setEditing(null); setParentId(""); }
    replace(null); replaceLibrary(null); setSiteId(next.id); setSaveFailure(null); setSavedAt(null); setPageLoadFailure(null);
  }
  // ページの移動では部品の変更を保持するため、部品の未保存はサイトの移動だけで確認する。
  function requestNavigation(next: Navigation) { if (siteSettings.stylesDirty && next.type === "page") { setNotice("サイト共通スタイルを保存するか取り消してからページを移動してください。"); return; } if (blocked || next.type === "site" && siteSettings.busy) return; if (dirty || hasInput || next.type === "site" && (siteSettings.dirty || libraryDirty)) setNavigation(next); else navigate(next); }
  function requestInspector(next: Inspector) { if (next === inspector) return; if (manualInputPending) { setNavigation({ type: "inspector", inspector: next }); return; } setInspector(next); }
  function defaultElementTab(path: NodePath, source: PageDocument | undefined = currentDocument()): InspectorTab {
    const selected = source ? nodeAt(source, path) : undefined;
    const cmsList = cmsAdapter && !contentOnly && !masterId && !targetMode && !historyMode && selected?.type === "element"
      && sessionRef.current?.cmsBindings?.lists.some(({ templateNodeId }) => templateNodeId === selected.id);
    if (cmsList || selected?.type === "element" && selected.itemList) {
      if (contentOnly) return "data";
      const activeTab = inspector === "element" && styleState === "normal" ? activeInspectorTabs.find(({ value }) => value === elementTab) : undefined;
      return itemListInspectorTabs.some(({ value, label }) => value === activeTab?.value && label === activeTab.label) ? elementTab : "box";
    }
    // 静的リストの行は、見た目が全行に共通で、行ごとに違うのは値だけ。値の欄から開く。
    if (source && !contentOnly && !targetMode && isItemListRow(source, path)) return "data";
    if (selected?.type === "component" || selected?.type === "instance") return "settings";
    if (selected?.type === "element" && selected.icon) return "settings";
    if (selected?.type === "element" && selected.embed) return "settings";
    if (selected?.type === "element" && selected.interaction?.type === "loop-box") return "settings";
    if (selected?.type === "element" && (selected.tag === "img" || selected.tag === "picture" || selected.tag === "video")) return "image";
    if (selected?.type === "element" && ["form", "label", "input", "textarea", "select", "button", "fieldset", "details"].includes(selected.tag)) return "settings";
    if (selected?.type === "text" || selected?.type === "element" && selected.children.length === 1 && selected.children[0]?.type === "text") return "text";
    return "box";
  }
  function defaultSlotTab(path: NodePath, slot: string, source: PageDocument | undefined = currentDocument()): InspectorTab {
    const selected = source ? nodeAt(source, path) : undefined;
    if (selected?.type !== "component") return defaultElementTab(path, source);
    const declared = declaredSlot(blocks[selected.block], slot);
    if (!declared) return defaultElementTab(path, source);
    if (blocks[selected.block]?.settingsSlot === slot) return "settings";
    const textProperties = ["color", "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textAlign", "fontStyle", "textDecorationLine"];
    return declared.text || declared.style?.some((property) => textProperties.includes(property)) ? "text" : declared.style?.length ? "box" : "settings";
  }
  function select(path: NodePath | null, slot: string | null = null, mode: SelectionMode = "replace", rangeIds?: readonly string[]) {
    if (contentOnly) { slot = null; mode = "replace"; }
    if (manualInputPending && path) { setNavigation({ type: "node", path }); return; }
    if (hasInput) { setNotice("入力を適用するか取り消してから選択を変えてください。"); return; }
    if (masterId ? libraryBlocked : pageOperationalBlocked) return;
    const source = currentDocument(), primary = setSelection(path, source, mode, rangeIds);
    if (path && mode === "replace" && !slot && !contentOnly && !targetMode && source) {
      const selected = nodeAt(source, path);
      if (selected?.type === "component") {
        const integrated = blocks[selected.block]?.settingsSlot;
        if (integrated && declaredSlot(blocks[selected.block], integrated)) slot = integrated;
      }
    }
    if (path && mode === "replace") setElementTab(slot && !targetMode ? defaultSlotTab(path, slot) : defaultElementTab(path));
    else if (mode !== "replace") setElementTab("box");
    setSlotChoice(mode === "replace" && primary && slot && !targetMode ? { of: primary, name: slot } : null);
    setDecorationChoice(null);
    setSelectedLocalizationUnit(null);
    setSelectedCanvasNode(null);
    setCanvasReveal(null);
    setInspector(primary ? "element" : "page");
    setDraft(null);
    setStyleState("normal");
    return primary;
  }
  /** 選択中の本文を入れる要素の、本文の要素の種類を選ぶ。null は「要素全体に戻る」。 */
  function chooseRichTextPart(part: RichTextStylePart | null) {
    if (hasInput) { setNotice("入力を適用するか取り消してから選択を変えてください。"); return; }
    if (targetMode || editBlocked || !selectedId) return;
    const back = !part && richTextChoice?.of === selectedId ? richTextChoice.part ?? undefined : undefined;
    setElementTab(part && ["p", "h2", "h3", "h4", "li", "a", "strong", "blockquote", "figcaption"].includes(part) ? "text" : part === "img" ? "image" : "box");
    setRichTextChoice({ of: selectedId, part, ...(back ? { back } : {}) }); setDraft(null); setStyleState("normal");
  }
  /** 選択中の業務ブロックの表示領域を選ぶ。null は「ブロック全体に戻る」。 */
  function chooseSlot(name: string | null) { if (hasInput) { setNotice("入力を適用するか取り消してから選択を変えてください。"); return; } if (!targetMode && !editBlocked && selection && selectedId) { setElementTab(name ? defaultSlotTab(selection, name) : defaultElementTab(selection)); setSlotChoice({ of: selectedId, name, ...(!name && slotName ? { back: slotName } : {}) }); setDraft(null); setStyleState("normal"); } }
  function chooseDecoration(choice: DecorationChoice | null) {
    if (hasInput) { setNotice("入力を適用するか取り消してから選択を変えてください。"); return; }
    if (!targetMode && !editBlocked) { setDecorationChoice(choice); setSlotChoice(null); setRichTextChoice(null); setElementTab("box"); setDraft(null); setStyleState("normal"); }
  }

  /**
   * 部品の文書へ操作を適用する。表示と同じく、サイト共通に同名の定義がある token はサイトの定義で検証する（ページでの描画と同じ優先順）。
   * 返す文書の tokens はライブラリの定義のままで、サイトの定義を混ぜない。サイト共通と同名の token は部品の編集では作成・変更・削除しない。
   */
  function editMaster(base: PageDocument, operations: readonly EditorOperation[], library: ComponentLibrary | undefined): PageDocument {
    if (operations.some((next) => next.type === "token" && Object.hasOwn(activeSiteStyles.tokens ?? {}, next.name))) throw new Error(sharedTokenReason(siteSettings.editable));
    const edited = operations.reduce((master, next) => editDocument(master, next, blocks, [], library), base);
    parsePageDocument(resolveComponentStyles(edited, activeSiteStyles), blocks, library ? { components: library } : {});
    return edited;
  }
  // テンプレートを消す操作と一緒に結び付けも外し、履歴から復元したときは両方を戻す。
  function cmsBindingsAfterEdit(current: Session, next: PageDocument, restore: boolean) {
    const bindings = current.cmsBindings;
    if (bindings === undefined || next === current.history.present) return bindings;
    const detached = detachedCmsLists.current.get(current.target) ?? new Map();
    if (!bindings?.lists.length && !(restore && detached.size)) return bindings;
    const lists = (bindings?.lists ?? []).filter((list, index) => {
      const id = list.templateNodeId;
      if (pathForNodeId(next, id) || !pathForNodeId(current.history.present, id)) return true;
      detached.set(id, { list, index });
      return false;
    });
    if (restore) {
      for (const [id, { list, index }] of detached) {
        if (lists.length >= 12 || pathForNodeId(current.history.present, id) || !pathForNodeId(next, id)) continue;
        lists.splice(index, 0, list);
        detached.delete(id);
      }
    }
    detachedCmsLists.current.set(current.target, detached);
    if (lists.length === (bindings?.lists.length ?? 0) && lists.every((list, index) => list === bindings?.lists[index])) return bindings;
    return lists.length || bindings?.detail ? { ...(bindings ?? { schemaVersion: 1 as const, ...current.target }), lists } : null;
  }
  /** 複数の操作は1回の履歴にまとめる。部品の編集中は部品の root を1つだけ持つ文書を編集し、ライブラリへ書き戻す。 */
  function apply(operation: EditorOperation | readonly EditorOperation[], cmsBindings?: CmsPageBindingsDocument): string | undefined {
    const operations: readonly EditorOperation[] = "type" in operation ? [operation] : operation;
    const current = sessionRef.current;
    const preservesLocalizedNames = !masterId && targetMode && pageNodeNames && !!current;
    if (!canNameNode && operations.some((next) => preservesLocalizedNames
      ? pageOperationChangesNodeNames(current.history.present, next)
      : pageOperationUsesNodeNames(next))) return "この保存先では要素の名前を変更できません。";
    if (masterId) {
      setDraft(null);
      // 部品はページのタイトル・公開情報・文字スタイルを持たない。
      if (operations.some((next) => next.type === "title" || next.type === "meta" || next.type === "textStyle" || next.type === "restore" || next.type === "nodeTextStyle" && next.name !== undefined)) return "コンポーネント本体の編集中は、テキストスタイルとページ設定を変更できません。ページに戻ってから操作してください。";
      return updateLibrary((library) => withComponentDocument(library, masterId, editMaster(componentDocument(library, masterId, locale), operations, library), blocks));
    }
    if (!current || editBlocked) return current?.readOnly?.reason ?? "処理が完了してから編集してください。";
    try {
      if (contentOnly && operations.some((next) => !isContentOperation(current.history.present, next))) return contentModeDesignMessage;
      const lib = libraryRef.current?.history.present;
      if (targetMode) {
        if (!localization.context || !sameTarget(localization.context.target, current.target)) return "訳文の状態を読み込んでから編集してください。";
        const problem = operations.map((next) => localizedOperationProblem(current.history.present, next, localization.context!.collection)).find(Boolean);
        if (problem) return problem;
      }
      const edit = (page: PageDocument, operation: EditorOperation) => editDocument(page, operation, blocks, current.locks, lib, activeSiteStyles);
      const next = adapter.applyOperations && !targetMode
        ? queuePageEdit(current.operationQueue, current.history.present, operations, edit, operationApplier(blocks, current.locks, lib, activeSiteStyles))
        : { document: operations.reduce(edit, current.history.present), queue: current.operationQueue };
      const history = commitHistory(current.history, next.document);
      const bindings = cmsBindings ?? cmsBindingsAfterEdit(current, history.present, false);
      replace({ ...current, history, operationQueue: history === current.history ? current.operationQueue : next.queue,
        ...(bindings === undefined ? {} : { cmsBindings: bindings }) }); setDraft(null); setNotice(""); return undefined;
    } catch (error) { setDraft(null); return message(error); }
  }
  function previewOperation(operation: EditorOperation | readonly EditorOperation[] | null) {
    // 部品の編集中は部品の文書で、ページはインスタンスを検証できるようライブラリを渡して試す。
    const current = sessionRef.current, base = master ?? current?.history.present;
    if (!operation || !base || editBlocked) { setDraft(null); return; }
    const operations: readonly EditorOperation[] = "type" in operation ? [operation] : operation;
    if (!master && targetMode && (!localization.context || operations.some((next) => localizedOperationProblem(current!.history.present, next, localization.context!.collection)))) { setDraft(null); return; }
    try {
      if (contentOnly && operations.some((next) => !isContentOperation(base, next))) { setDraft(null); return; }
      const lib = libraryRef.current?.history.present;
      setDraft({ base, document: master ? editMaster(base, operations, lib) : operations.reduce((document, next) => editDocument(document, next, blocks, current?.locks ?? [], lib, activeSiteStyles), base) });
    } catch { /* 成功した入力だけを表示する */ }

  }
  /** ライブラリを変更する。編集中のページを展開できなくなる変更は受け付けない。 */
  function updateLibrary(change: (library: ComponentLibrary) => ComponentLibrary): string | undefined {
    if (contentOnly) return contentModeDesignMessage;
    const current = libraryRef.current, page = sessionRef.current?.history.present;
    if (!current || libraryBlocked) return "処理が完了してから編集してください。";
    try {
      const next = change(current.history.present);
      if (page && !fitsLibrary(page, next, blocks, activeSiteStyles)) return "編集中のページでコンポーネントを表示できなくなるため、この変更はできません。";
      replaceLibrary({ ...current, history: commitLibrary(current.history, next) }); setNotice(""); return undefined;
    } catch (error) { return componentProblem(error) ?? message(error); }
  }
  function bulkStructural(type: "duplicate" | "remove"): string | boolean {
    if (!document || !selectedNodeIds.length) return false;
    if (selectedNodeIds.length > PAGE_OPERATION_LIMIT) return `一度に操作できる要素は${PAGE_OPERATION_LIMIT}件までです。選択数を減らしてください。`;
    const selected = new Set(selectedNodeIds), handled = new Set<string>(), operations: EditorOperation[] = [];
    const orderedIds = entries.flatMap(({ node: item }) => item.type !== "text" && selected.has(item.id) ? [item.id] : []);
    let simulated = document;
    try {
      for (const id of orderedIds) {
        if (handled.has(id)) continue;
        const path = pathForNodeId(simulated, id);
        if (!path) { handled.add(id); continue; }
        const pairId = pairedFormFieldNodeId(simulated, path);
        handled.add(id); if (pairId) handled.add(pairId);
        const operation: EditorOperation = { type, path };
        simulated = editDocument(simulated, operation, blocks, masterId ? [] : sessionRef.current?.locks ?? [], libraryRef.current?.history.present, activeSiteStyles);
        operations.push(operation);
      }
    } catch (error) { return message(error); }
    if (!operations.length) return false;
    const error = apply(operations);
    if (error) return error;
    if (type === "remove") { setSelection(null); setInspector("page"); }
    return true;
  }
  function applyGroupChange(operation: BoxGroupOperation): boolean | string {
    const source = currentDocument();
    if (!source) return "ページを読み込んでから操作してください。";
    const box = operation.type === "unwrap" ? nodeAt(source, operation.path) : undefined;
    const problem = apply(operation);
    if (problem) return problem;
    if (operation.type === "wrap") {
      selectId(operation.wrapperId);
    } else if (box?.type === "element") {
      const children = box.children.flatMap((child) => child.type === "text" ? [] : [child.id]);
      const next = currentDocument(), first = children[0];
      const path = first && next ? pathForNodeId(next, first) : undefined;
      if (path) select(path, null, children.length > 1 ? "range" : "replace", children);
      else select(operation.path.length > 1 ? operation.path.slice(0, -1) : null);
    }
    return true;
  }
  function chooseGroupChange(type: BoxGroupOperation["type"]): boolean | string {
    const source = currentDocument();
    if (!source || !selectedId || !selection) return "要素を選択してから操作してください。";
    if (masterId && selection.length === 1) return "コンポーネント本体の外枠は囲んだり外したりできません。";
    if (type === "unwrap" && selectedNodeIds.length !== 1) return "囲み解除するボックスを1つ選択してください。";
    let operation: BoxGroupOperation;
    if (type === "wrap") {
      const ids = new Set(walkNodes(source).flatMap(({ node }) => node.type === "text" ? [] : [node.id]));
      let suffix = 1;
      while (ids.has(`${BOX_GROUP_ID_PREFIX}${suffix}`)) suffix++;
      operation = { type, nodeIds: selectedNodeIds, wrapperId: `${BOX_GROUP_ID_PREFIX}${suffix}` };
    } else operation = { type, path: selection };
    try {
      const lib = libraryRef.current?.history.present;
      if (masterId) editMaster(source, [operation], lib);
      else editDocument(source, operation, blocks, sessionRef.current?.locks ?? [], lib, activeSiteStyles);
    } catch (error) {
      if (!(error instanceof BoxGroupLayoutChange)) return message(error);
      setNotice("");
      setGroupChange({ operation, base: fingerprint(source), componentId: masterId });
      return true;
    }
    return applyGroupChange(operation);
  }
  function confirmGroupChange(change: NonNullable<typeof groupChange>) {
    setGroupChange(null);
    const source = currentDocument();
    if (!source || preview || editBlocked || hasInput || targetMode || change.componentId !== masterId || change.base !== fingerprint(source)) {
      setNotice("編集中の内容が変わりました。対象を選び直してください。");
      return;
    }
    const result = applyGroupChange({ ...change.operation, allowLayoutChange: true });
    if (typeof result === "string") setNotice(result);
  }
  /** コピー元の文書の鍵。同じ文書への貼り付けだけ、断片の外を指す when を残す。 */
  function clipboardSource(source: PageDocument): string {
    return masterId ? `component:${masterId}` : `page:${source.pageId}:${source.locale}`;
  }
  function selectedClipboardFragment(): { clipboard: EditorNodeClipboard } | string | false {
    const selected = new Set(selectedNodeIds.length ? selectedNodeIds : selectedId ? [selectedId] : []);
    if (!selected.size) return false;
    const source = currentDocument();
    if (!source) return "ページを読み込んでからコピーしてください。";
    const entries = walkNodes(source).filter(({ node: item }) => item.type !== "text" && selected.has(item.id));
    if (entries.length !== selected.size) return "選択した要素を確認できません。ページを再読み込みしてください。";
    for (const { path } of entries) {
      const pair = pairedFormFieldNodeId(source, path);
      if (pair) selected.add(pair);
    }
    const all = walkNodes(source).filter((entry): entry is { node: Exclude<PageNode, { type: "text" }>; path: number[] } => entry.node.type !== "text");
    const roots = all.filter(({ node: item, path }) => selected.has(item.id) && !all.some(({ node: ancestor, path: ancestorPath }) =>
      selected.has(ancestor.id) && ancestorPath.length < path.length && ancestorPath.every((part, index) => part === path[index])));
    const lockedIds = new Set(effectiveLocks(source, masterId ? [] : sessionRef.current?.locks ?? [], blocks).map(({ nodeId: id }) => id));
    if (roots.some(({ node: root }) => walkNodes({ ...source, body: [root] }).some(({ node: child }) => child.type !== "text" && lockedIds.has(child.id)))) {
      return "データ連動値を含む要素はコピーできません。";
    }
    const nodes = roots.map(({ node: root }) => root);
    return { clipboard: createEditorNodeClipboard(source.siteId, nodes, clipboardSource(source)) };
  }
  async function writeSystemClipboard(clipboard: EditorNodeClipboard): Promise<boolean> {
    const systemClipboard = workspace.current?.ownerDocument.defaultView?.navigator.clipboard;
    if (!systemClipboard?.write || typeof ClipboardItem === "undefined") return false;
    try {
      const serialized = JSON.stringify(clipboard);
      if (serialized.length > EDITOR_NODE_CLIPBOARD_MAX_LENGTH) return false;
      const item = new ClipboardItem({ [browserClipboardNodeType]: new Blob([serialized], { type: EDITOR_NODE_CLIPBOARD_TYPE }) });
      await systemClipboard.write([item]);
      return true;
    } catch { return false; }
  }
  function storeClipboard(clipboard: EditorNodeClipboard, showFallbackNotice: boolean): void {
    rememberEditorNodeClipboard(clipboard);
    void writeSystemClipboard(clipboard).then((written) => {
      if (!written && showFallbackNotice) setNotice("コピーしました。この編集画面内のコピー内容から貼り付けできます。");
    });
  }
  function copySelection(): boolean | string {
    const result = selectedClipboardFragment();
    if (!result || typeof result === "string") return result;
    storeClipboard(result.clipboard, true);
    setNotice("");
    return true;
  }
  function cutSelection(): boolean | string {
    const result = selectedClipboardFragment();
    if (!result || typeof result === "string") return result;
    const removed = bulkStructural("remove");
    if (typeof removed === "string") return removed;
    if (removed) { storeClipboard(result.clipboard, false); setNotice("選択した要素をカットしました。"); }
    return removed;
  }
  async function readSystemClipboard(): Promise<EditorNodeClipboard | null> {
    const systemClipboard = workspace.current?.ownerDocument.defaultView?.navigator.clipboard;
    if (!systemClipboard?.read) return readRememberedEditorNodeClipboard();
    let items: ClipboardItems;
    try { items = await systemClipboard.read(); }
    catch { return readRememberedEditorNodeClipboard(); }
    for (const item of items) if (item.types.includes(browserClipboardNodeType)) {
      const blob = await item.getType(browserClipboardNodeType);
      let data: unknown;
      try {
        const serialized = await blob.text();
        if (serialized.length > EDITOR_NODE_CLIPBOARD_MAX_LENGTH) throw new Error("oversized clipboard");
        data = JSON.parse(serialized);
      }
      catch { throw new Error("NIHO Web のコピー形式を読み取れません。"); }
      return parseEditorNodeClipboard(data);
    }
    return readRememberedEditorNodeClipboard();
  }
  async function pasteSelection(inside: boolean): Promise<void> {
    try {
      const clipboard = await readSystemClipboard();
      if (!clipboard) { setNotice("貼り付けできる NIHO Web の要素がクリップボードにありません。"); return; }
      const pageBefore = sessionRef.current, libraryBefore = libraryRef.current;
      const source = currentDocument(), rendered = document;
      if (!source || !rendered) { setNotice("ページを読み込んでから貼り付けてください。"); return; }
      if (clipboard.siteId !== source.siteId || clipboard.siteId !== pageBefore?.target.siteId) {
        setNotice("別のサイトからコピーした要素は貼り付けできません。"); return;
      }
      const library = libraryBefore?.history.present;
      if (library && library.siteId !== source.siteId) { setNotice("コンポーネントの参照先サイトが一致しないため、貼り付けできません。"); return; }
      for (const name of clipboard.textStyleNames) if (!Object.hasOwn(rendered.textStyles ?? {}, name)) {
        setNotice(`文字スタイル「${name}」を貼り付け先で解決できないため、貼り付けできません。`); return;
      }
      const fragmentDocument = { ...source, body: [...clipboard.nodes] };
      const findMissingToken = (value: unknown, available: Readonly<Record<string, unknown>>): string | undefined => {
        if (Array.isArray(value)) { for (const entry of value) { const missing = findMissingToken(entry, available); if (missing) return missing; } return undefined; }
        if (!value || typeof value !== "object") return undefined;
        if ("token" in value && typeof value.token === "string" && !Object.hasOwn(available, value.token)) return value.token;
        for (const entry of Object.values(value)) { const missing = findMissingToken(entry, available); if (missing) return missing; }
        return undefined;
      };
      for (const { node: item } of walkNodes(fragmentDocument)) {
        const availableTokens = item.type === "instance" ? { ...rendered.tokens, ...library?.tokens } : rendered.tokens;
        const missingToken = findMissingToken(item.type === "text" ? undefined : item.style, availableTokens) ??
          (item.type === "component" ? findMissingToken(item.slots, rendered.tokens) : undefined);
        if (missingToken) { setNotice(`共通値「${missingToken}」を貼り付け先で解決できないため、貼り付けできません。`); return; }
        if (item.type === "component") {
          if (!Object.hasOwn(blocks, item.block)) { setNotice(`業務ブロック「${item.block}」を解決できないため、貼り付けできません。`); return; }
          if (insertableBlocks && !insertableBlocks.includes(item.block)) { setNotice(`業務ブロック「${item.block}」はこの場所に追加できないため、貼り付けできません。`); return; }
        }
        if (item.type === "instance") {
          if (!library?.components.some((component) => component.id === item.component)) { setNotice(`コンポーネント「${item.component}」を解決できないため、貼り付けできません。`); return; }
          const problem = placementProblem(library, item.component, insertableBlocks, masterId);
          if (problem) { setNotice(`コンポーネント「${item.component}」を貼り付けできません。${problem}。`); return; }
        }
        if (item.type === "element" && item.formCompletionPageId) {
          if (formCompletionPages.status !== "ready" || formCompletionPages.target !== formCompletionTargetKey || !formCompletionCandidates.some((candidate) => candidate.pageId === item.formCompletionPageId)) {
            setNotice(`送信完了先「${item.formCompletionPageId}」を貼り付け先のサイト・言語で解決できません。`); return;
          }
        }
      }
      if (clipboard.assets.length) {
        if (!assets) { setNotice("素材の参照を確認できないため、貼り付けできません。"); return; }
        let resolved: ResolvedAssetMap;
        try { resolved = await assets.resolveAssets({ siteId: source.siteId, references: clipboard.assets }, new AbortController().signal); }
        catch { setNotice("貼り付け先のサイトで素材を確認できません。ページを再読み込みしてから再度お試しください。"); return; }
        const missing = clipboard.assets.find((reference) => !Object.hasOwn(resolved, assetKey(reference)));
        if (missing) { setNotice(`素材「${missing.provider}:${missing.id}」を貼り付け先のサイトで解決できません。`); return; }
      }
      if (sessionRef.current !== pageBefore || libraryRef.current !== libraryBefore ||
          JSON.stringify([selectedIdRef.current, selectedNodeIdsRef.current]) !== JSON.stringify([selectedId, selectedNodeIds])) {
        setNotice("ページまたは選択が変わったため貼り付けを中止しました。もう一度実行してください。"); return;
      }
      const targets = selectedNodeIds.length ? selectedNodeIds : selectedId ? [selectedId] : [];
      const selectedEntries = walkNodes(source).filter(({ node: item }) => item.type !== "text" && targets.includes(item.id));
      if (!selectedEntries.length) { setNotice("貼り付け位置となる要素を選択してください。"); return; }
      let parentId: string | null, index: number;
      if (inside) {
        if (selectedEntries.length !== 1 || selectedEntries[0]!.node.type !== "element") { setNotice("内側へ貼り付けるには、子を持てる要素を1つ選択してください。"); return; }
        const target = selectedEntries[0]!.node;
        parentId = target.id; index = target.children.length;
      } else {
        const parentPaths = selectedEntries.map(({ path }) => path.slice(0, -1).join("."));
        if (parentPaths.some((path) => path !== parentPaths[0])) { setNotice("選択した要素と同じ階層に貼り付けるには、同じ親の中で選択してください。"); return; }
        const parentPath = selectedEntries[0]!.path.slice(0, -1);
        const parent = parentPath.length ? nodeAt(source, parentPath) : undefined;
        if (parent && parent.type !== "element") { setNotice("貼り付け位置の親要素を確認できません。"); return; }
        parentId = parent?.id ?? null;
        index = Math.max(...selectedEntries.map(({ path }) => path.at(-1)!)) + 1;
      }
      const nodes = normalizeNodeFragment(clipboard.nodes, source, { sameDocument: clipboard.source === clipboardSource(source) });
      const problem = apply({ type: "addMany", parentId, nodes, index });
      if (problem) { setNotice(`貼り付けできませんでした。${problem}`); return; }
      const ids = nodes.flatMap((item) => item.type === "text" ? [] : [item.id]);
      const primary = ids.at(-1);
      if (primary) { selectId(primary); if (ids.length > 1) setSelectedNodeIds(ids); }
      setNotice("");
    } catch (error) { setNotice(message(error)); }
  }
  function startPaste(inside: boolean): boolean {
    void pasteSelection(inside);
    return true;
  }
  function crossesContentHistory(direction: "undo" | "redo", history = sessionRef.current?.history): boolean {
    if (!contentOnly || !history) return false;
    const boundary = contentMode[direction];
    const next = direction === "undo" ? history.past.at(-1) : history.future[0];
    return !!boundary && !!next && fingerprint({ ...boundary, revision: next.revision }) === fingerprint(next);
  }
  function travel(direction: "undo" | "redo"): boolean {
    if (crossesContentHistory(direction)) return false;
    // 部品とページの履歴は別に持つため、もう一方と合わなくなる移動は止める。
    const mismatch = "コンポーネントとページの内容が合わなくなるため、この操作はできません。";
    if (masterId) {
      const current = libraryRef.current; if (!current) return false;
      const history = travelLibrary(current.history, direction), page = sessionRef.current?.history.present;
      if (Object.keys(activeSiteStyles.tokens ?? {}).some((name) => JSON.stringify(history.present.tokens[name]) !== JSON.stringify(current.history.present.tokens[name]))) { setNotice(sharedTokenReason(siteSettings.editable)); return false; }
      if (page && !fitsLibrary(page, history.present, blocks, activeSiteStyles)) { setNotice(mismatch); return false; }
      replaceLibrary({ ...current, history }); setNotice("");
      if (!history.present.components.some((component) => component.id === masterId)) resetMode();
      return true;
    }
    const current = sessionRef.current;
    if (!current) return false;
    try {
      const lib = libraryRef.current?.history.present, history = travelHistory(current.history, direction, blocks, current.locks, lib, activeSiteStyles);
      if (lib && !fitsLibrary(history.present, lib, blocks, activeSiteStyles)) { setNotice(mismatch); return false; }
      const operationQueue = adapter.applyOperations && !targetMode ? queuePageTravel(current.operationQueue, current.history.present, history.present, direction, operationApplier(blocks, current.locks, lib, activeSiteStyles)) : current.operationQueue;
      const cmsBindings = cmsBindingsAfterEdit(current, history.present, true);
      replace({ ...current, history, operationQueue, ...(cmsBindings === undefined ? {} : { cmsBindings }) });
      if (elementTab === "data" && current.cmsBindings?.lists.some(({ templateNodeId }) => templateNodeId === selectedId)
        && !cmsBindings?.lists.some(({ templateNodeId }) => templateNodeId === selectedId)) setElementTab("box");
      setNotice(""); return true;
    } catch (error) { setNotice(message(error)); return false; }
  }
  /**
   * 成功時だけ true。競合・失敗時は部品とページの変更を保持し、保存状態に問題を出して自動保存を止める。
   * 競合は「部品が競合しています」とし、「部品を読み直す」で最新の部品を読み直す。
   */
  async function saveComponents(current: LibrarySession, signal: AbortSignal, auto: boolean): Promise<boolean> {
    if (!components) return true;
    const conflicted = "コンポーネントの保存が競合しました（409）。ほかの保存でコンポーネントが更新されています。コンポーネントとページの変更は保持しています。「コンポーネントを読み直す」で最新の内容を読み込んでください。";
    const failure = auto ? "コンポーネントを自動保存できませんでした。コンポーネントとページの変更を保持しています。「再試行」で保存できます。" : "コンポーネントを保存できませんでした。コンポーネントとページの変更を保持しています。時間をおいて再試行してください。";
    const failed = (kind: SaveProblem, detail: string) => {
      if (libraryRef.current?.siteId === current.siteId) setSaveFailure({ kind, detail });
    };
    setBusy("コンポーネントを保存中");
    try {
      const library = parseComponentLibrary(bumpChangedComponentVersions(current.history.present, current.savedLibrary), blocks);
      if (components.nodeNames !== true && pageNodesHaveNames(library.components.map(({ root }) => root))) {
        failed("failed", "この保存先ではコンポーネント内の要素の名前を保存できません。");
        return false;
      }
      const result = await components.saveLibrary({ siteId: current.siteId, library: structuredClone(library), expectedVersion: current.version, ...(auto ? { trigger: "autosave" as const } : {}) }, signal);
      if (signal.aborted) return false;
      if (result.status === "conflict") { failed("library-conflict", conflicted); return false; }
      if (typeof result.version !== "string" || !result.version || result.version === current.version) throw new Error("version must advance");
      const latest = libraryRef.current;
      if (latest && latest.siteId === current.siteId && latest.version === current.version) replaceLibrary(acceptSavedLibrary(latest, current.history.present, library, result));
      return true;
    } catch (error) {
      if (signal.aborted) return false;
      const kind = classifySaveError(error);
      failed(kind === "conflict" ? "library-conflict" : kind, kind === "conflict" ? conflicted : kind === "failed" ? failure : saveProblemNotice(kind, auto, true));
      return false;
    }
  }
  /**
   * 手動保存と自動保存の共通処理。部品 → ページの順に保存し、部品を保存できなければページは保存しない
   * （ページは保存していない部品の変更に依存しうるため）。応答は送信時のサイト・ページ・locale と version が一致する場合だけ採用する。
   */
  async function save(mode: "manual" | "auto" = "manual"): Promise<boolean> {
    const changed = libraryRef.current, libraryChanged = !!changed && libraryFingerprint(changed.history.present) !== changed.saved;
    if (siteSettings.stylesDirty || siteSettings.busy || !sessionRef.current && !libraryChanged || action.current || blocked || hasInput || historyMode || !!sessionRef.current && !localizationReady || mode === "auto" && isOffline()) return false;
    const measurement = beginEditorPerformance("save");
    let performanceOutcome: EditorPerformanceOutcome = "success";
    const finish = measurePerformance?.("save");
    const controller = new AbortController(), auto = mode === "auto"; action.current = controller; if (!auto) setNotice("");
    let current = sessionRef.current, librarySaved = false, pageSaved = false, applyingOperations = false, acknowledgedPageVersion: string | undefined;
    const sameSession = () => { const latest = sessionRef.current; return !!latest && !!current && sameTarget(latest.target, current.target); };
    const failed = (kind: SaveProblem, detail = saveProblemNotice(kind, auto, false)) => {
      if (!sameSession()) return;
      setSaveFailure({ kind, detail });
      if (kind === "conflict" && (!auto || applyingOperations)) {
        if (applyingOperations) recoveryState.flush();
        setConflictView((value) => value + 1);
      }
    };
    try {
      if (changed && libraryChanged) { if (!await saveComponents(changed, controller.signal, auto)) { performanceOutcome = "failed"; return false; } librarySaved = true; current = sessionRef.current; }
      if (librarySaved && (!current || !needsPageSave(current))) {
        setSaveFailure(null); setSavedAt(new Date());
        return true;
      }
      if (!current) { performanceOutcome = "failed"; return false; }
      if (current.readOnly) { performanceOutcome = "failed"; if (!auto) setNotice(current.readOnly.reason); return false; }
      setBusy("保存中");
      const lib = libraryRef.current?.history.present, document = parsePageDocument(detachRemovedSiteStyles(current.history.present, current.siteStyles ?? {}, siteSettings.settings ?? {}), blocks, { ...(lib ? { components: lib } : {}), ...(siteSettings.settings ? { siteStyles: siteSettings.settings } : {}) });
      const localized = targetMode ? localization.context : null;
      if (targetMode && (!localized || !sameTarget(localized.target, current.target))) throw new Error("訳文の状態を読み込んでから保存してください。");
      if (localized) await validateLocalizedDocumentSave(localized.config, localized.sourceDocument, document, localized.options);
      const applyToPage = operationApplier(blocks, current.locks, lib, activeSiteStyles);
      const queued = current.operationQueue;
      if (adapter.applyOperations && !localized && current.cmsBindings === undefined && (queued.inFlight || typeof globalThis.crypto?.randomUUID === "function" && canSendOperations(queued, document, applyToPage))) {
        applyingOperations = true;
        const dependencyVersions = { ...current.dependencyVersions };
        if (current.presentation) dependencyVersions.presentationVersion ??= current.presentation.version;
        if (libraryRef.current) dependencyVersions.componentsVersion = libraryRef.current.version;
        const inFlight = queued.inFlight ?? {
          request: { ...dependencyVersions, target: current.target, baseVersion: current.version, operationId: globalThis.crypto.randomUUID(), operations: queued.pending },
          count: queued.pending.length, submitted: document,
        };
        if (!pageNodeNames && inFlight.request.operations.some(pageOperationUsesNodeNames)) {
          failed("failed", "この保存先では要素の名前を保存できません。"); return false;
        }
        if (!queued.inFlight) replace({ ...current, operationQueue: { ...queued, inFlight } });
        const result = await adapter.applyOperations(structuredClone(inFlight.request), controller.signal);
        if (controller.signal.aborted) return false;
        if (result.status === "conflict") { performanceOutcome = "failed"; failed("conflict"); return false; }
        if (result.status !== "applied" || typeof result.version !== "string" || !result.version || result.version === current.version
          || !Number.isSafeInteger(result.revision) || result.revision <= inFlight.submitted.revision) throw new Error("保存後の revision が正しくありません。");
        acknowledgedPageVersion = result.version;
        const canonical = parsePageDocument(result.document, blocks, { ...(lib ? { components: lib } : {}), ...(activeSiteStyles ? { siteStyles: activeSiteStyles } : {}) });
        if (!sameTarget(canonical, current.target) || canonical.revision !== result.revision) throw new Error("保存対象が一致しません。");
        const latest = sessionRef.current;
        if (latest && sameTarget(latest.target, current.target) && latest.version === current.version) {
          const acknowledged = acceptAppliedOperations(latest.operationQueue, { ...result, document: canonical }, latest.history, applyToPage);
          replace({ ...latest, history: acknowledged.history, operationQueue: acknowledged.queue, saved: fingerprint(canonical), version: result.version, hasSavedDraft: true }, { measureEdit: false });
          if (acknowledged.replayFailed) {
            performanceOutcome = "failed";
            failed("conflict");
            return false;
          }
        }
      } else {
        if (!pageNodeNames && pageNodesHaveNames(document.body)) {
          failed("failed", "この保存先では要素の名前を保存できません。"); return false;
        }
        if (adapter.applyOperations && !localized && !queued.fallback) replace({ ...current, operationQueue: fallbackOperations(queued) });
        const result = await adapter.saveDraft({ target: current.target, document: structuredClone(document), expectedVersion: current.version,
          ...(current.cmsBindings === undefined ? {} : { cmsBindings: current.cmsBindings }),
          ...(current.presentation ? { presentationVersion: current.presentation.version } : {}), ...(auto ? { trigger: "autosave" as const } : {}),
          ...(localized ? { localization: { expectedSourceVersion: localized.sourceVersion, expectedVersion: localized.version, expectedOverlayVersion: localized.overlay.version } } : {}) }, controller.signal);
        if (controller.signal.aborted) return false;
        if (result.status === "conflict") { performanceOutcome = "failed"; failed("conflict"); return false; }
        if (typeof result.version !== "string" || !result.version || result.version === current.version) throw new Error("version must advance");
        acknowledgedPageVersion = result.version;
        const latest = sessionRef.current;
        if (latest && sameTarget(latest.target, current.target) && latest.version === current.version) {
          const acknowledged = acceptSavedRevision(latest.history, document, result.revision);
          replace({ ...latest, ...acknowledged, version: result.version, hasSavedDraft: true,
            ...(current.cmsBindings === undefined ? {} : { savedCmsBindings: JSON.stringify(current.cmsBindings) }),
            operationQueue: adapter.applyOperations && !localized
              ? createOperationQueue({ ...document, revision: result.revision })
              : { ...latest.operationQueue, base: { ...document, revision: result.revision }, pending: [] } }, { measureEdit: false });
        }
      }
      if (sameSession()) { setSaveFailure(null); setSavedAt(new Date()); setConflictView(0); }
      if (localized) localization.reloadPage();
      const savedSession = sessionRef.current, currentSettings = siteSettingsRef.current;
      if (acknowledgedPageVersion && current && savedSession && sameTarget(savedSession.target, current.target)
        && savedSession.version === acknowledgedPageVersion && !needsPageSave(savedSession)) {
        pageSessionCache.current.rememberLatest(savedSession.target, { session: savedSession,
          ...(currentSettings.status === "ready" && currentSettings.settings && currentSettings.version
            ? { siteSettings: { settings: currentSettings.settings, version: currentSettings.version } } : {}) }, libraryRef.current?.history.present,
          currentSettings.status === "ready" ? currentSettings.version : currentSettings.status === "error" ? null : undefined);
      }
      pageSaved = true; return true;
    } catch (error) {
      performanceOutcome = "failed";
      if (!controller.signal.aborted) {
        const kind = classifySaveError(error);
        const detail = error instanceof DocumentValidationError
          ? `文書のルールに合いません（${error.path}: ${error.reason}）。編集内容を保持しています。`
          : saveProblemNotice(kind, auto, true);
        failed(kind, detail);
      }
      return false;
    }
    finally {
      if (!controller.signal.aborted) {
        finishEditorPerformance(measurement, performanceOutcome);
        if (pageSaved) finish?.();
        setBusy("");
        if (librarySaved || pageSaved) {
          if (libraryRef.current) refreshUsage(libraryRef.current.siteId);
          if (adapter.localization) localization.reloadSite();
        }
      }
      action.current = null;
    }
  }
  async function prepare(actionType: "publish" | "rollback", revision = Number(rollbackRevision)) {
    if (siteSettings.dirty || siteSettings.busy) { setNotice("サイト設定を保存してから公開内容を確認してください。"); return; }
    const current = sessionRef.current, site = sites.find((site) => site.id === current?.target.siteId);
    if (!current || current.readOnly || !site || action.current || blocked || siteSettings.dirty || siteSettings.busy || dirty || libraryDirty || masterId || hasInput || targetMode || !localizationReady || current.hasSavedDraft === false || (actionType === "rollback" && !current.releases.some((release) => release.revision === revision))) return;
    setAssetResolveEpoch((value) => value + 1);
    if (!adapter.prepareRelease) return;
    const controller = new AbortController(); action.current = controller; setBusy("公開差分を取得中"); setNotice("");
    // 確認 token を、表示している部品ライブラリの version にも結び付ける。
    const input: EditorReleaseRequest = { target: current.target, expectedVersion: current.version, action: actionType,
      ...(actionType === "rollback" ? { revision } : {}), ...(components && libraryRef.current ? { componentsVersion: libraryRef.current.version } : {}),
      ...(current.presentation ? { presentationVersion: current.presentation.version } : {}) };
    try {
      const result = await adapter.prepareRelease(input, controller.signal);
      if (controller.signal.aborted) return;
      const reviewed = structuredClone(result); validateReleasePlan(reviewed, input, site); setPlan(reviewed); setConfirmed(false);
    } catch (error) { if (!controller.signal.aborted) setNotice(releasePreparationNotice(error)); }
    finally { if (!controller.signal.aborted) setBusy(""); action.current = null; }
  }
  async function release() {
    const current = sessionRef.current;
    if (!adapter.release || !current || current.readOnly || current.hasSavedDraft === false || siteSettings.dirty || siteSettings.busy || !plan || !confirmed || action.current || busy || dirty || libraryDirty || hasInput || targetMode || !localizationReady) return;
    const controller = new AbortController(); action.current = controller; setBusy("公開を反映中");
    try {
      const result = await adapter.release(plan, controller.signal);
      if (controller.signal.aborted) return;
      if (result.status === "conflict") { setNotice("公開が競合しました（409）。編集内容を保持しています。最新状態を確認してからやり直してください。"); setPlan(null); return; }
      replace(editorSessionFrom(result.snapshot, current.target, blocks, libraryRef.current?.history.present, siteSettingsRef.current.settings, !siteSettingsRef.current.settings)); setSelection(null); setFieldEpoch((value) => value + 1); setPlan(null); setSaveFailure(null);
      setNotice(result.snapshot.englishPublication
        ? plan.action === "rollback" ? "日本語ページを指定した版に戻しました。英語版の状態は上の表示で確認してください。" : "日本語ページを公開しました。英語版の状態は上の表示で確認してください。"
        : plan.action === "rollback" ? "指定した版に戻しました。" : "公開しました。");
      setPicker(null);
    } catch { if (!controller.signal.aborted) { setNotice("反映結果を確認できませんでした。再試行前に公開状態をホスト側で確認してください。編集内容は保持しています。"); setPlan(null); } }
    finally { if (!controller.signal.aborted) setBusy(""); action.current = null; }
  }
  async function updateEnglishPublication(kind: "refresh" | "retry") {
    const current = sessionRef.current, capability = adapter.englishPublication;
    if (!current || !current.englishPublication || !capability || englishPublicationRequest.current) return;
    if (kind === "retry" && (!current.englishPublication.retryable || current.englishPublication.state === "initial-release-required")) return;
    const controller = new AbortController(), startedAdapter = adapter, startedTarget = current.target, startedVersion = current.version;
    englishPublicationRequest.current = controller; setEnglishPublicationBusy(kind);
    try {
      const result = kind === "refresh" ? await capability.refresh(startedTarget, controller.signal) : await capability.retry(startedTarget, controller.signal);
      if (controller.signal.aborted || adapterRef.current !== startedAdapter) return;
      const latest = sessionRef.current;
      if (!latest || !sameTarget(latest.target, startedTarget) || latest.version !== startedVersion) return;
      let value: EnglishPublication | undefined;
      if (kind === "retry") {
        const retryResult = result as Awaited<ReturnType<typeof capability.retry>>;
        if (retryResult.status === "conflict") {
          setNotice("英語公開の状態が更新されています（409）。状態を更新してから再試行してください。編集内容は保持しています。");
          return;
        }
        value = retryResult.englishPublication;
      } else value = result as EnglishPublication | undefined;
      const publication = value === undefined ? undefined : parseEnglishPublication(value);
      if (publication) replace({ ...latest, englishPublication: publication });
      else { const { englishPublication: _discarded, ...withoutPublication } = latest; replace(withoutPublication); }
      setNotice(kind === "retry" ? "英語公開の再試行を受け付けました。現在の処理状態を表示しています。" : "英語公開の状態を更新しました。");
    } catch {
      if (!controller.signal.aborted) setNotice(kind === "retry" ? "英語公開を再試行できませんでした。編集内容は保持しています。状態を更新してから、もう一度お試しください。" : "英語公開の状態を更新できませんでした。編集内容は保持しています。時間をおいて再試行してください。");
    } finally {
      if (englishPublicationRequest.current === controller) { englishPublicationRequest.current = null; setEnglishPublicationBusy(null); }
    }
  }
  async function prepareLocaleRelease(actionType: "publish" | "rollback") {
    const current = sessionRef.current, siteState = localization.site, selected = selectedLocale, rollback = localeRelease?.history.find((entry) => entry.releaseId === localeRollbackId);
    if (!current || current.readOnly || !siteState || !selected || !targetMode || !localePublication || !localeRelease || localeReleaseLoading || action.current || blocked || siteSettings.dirty || siteSettings.busy || dirty || libraryDirty || masterId || hasInput || historyMode || !localizationReady || actionType === "rollback" && !rollback) return;
    setAssetResolveEpoch((value) => value + 1);
    const controller = new AbortController(), startedAdapter = adapter, startedTarget = current.target; action.current = controller; setBusy(actionType === "rollback" ? "言語全体の復元内容を取得中" : "言語全体の公開内容を取得中"); setNotice("");
    const input = { siteId: siteState.config.siteId, locale: selected, action: actionType, expectedSiteVersion: siteState.version, expectedCurrentVersion: localeRelease.current?.version ?? null,
      ...(actionType === "rollback" ? { rollbackReleaseId: rollback!.releaseId } : {}) } as const;
    try {
      const result = await adapter.localization!.prepareRelease!(input, controller.signal);
      if (controller.signal.aborted || adapterRef.current !== startedAdapter || !sessionRef.current || !sameTarget(sessionRef.current.target, startedTarget)) return;
      const site = sites.find((entry) => entry.id === input.siteId);
      if (!site) throw new Error("release site is unavailable");
      const reviewed = parseEditorLocaleReleasePlan(structuredClone(result), input, site.domains);
      const expectedPages = siteState.pages.filter((page) => page.kind !== "shared" && page.visibility !== "private" && page.published !== false).map((page) => page.pageId).sort();
      const preparedPages = reviewed.pages.map((page) => page.pageId).sort();
      if (!preparedPages.length || (actionType === "publish" ? JSON.stringify(preparedPages) !== JSON.stringify(expectedPages) : preparedPages.some((id) => !expectedPages.includes(id))))
        throw new Error("release plan does not match the public page catalogue");
      setLocaleReleasePlan(reviewed); setLocaleReleaseConfirmed(false);
    } catch (error) {
      if (!controller.signal.aborted && adapterRef.current === startedAdapter && sessionRef.current && sameTarget(sessionRef.current.target, startedTarget)) {
        const refreshed = await load(startedTarget, { preserveView: true });
        if (!controller.signal.aborted && adapterRef.current === startedAdapter && sessionRef.current && sameTarget(sessionRef.current.target, startedTarget)) {
          localization.reloadAll(); setLocaleReleaseEpoch((value) => value + 1);
          setNotice(classifySaveError(error) === "conflict"
            ? "原文または公開状態が更新されています（409）。最新状態を読み直してから、公開内容を確認し直してください。"
            : refreshed ? "公開内容を確認できませんでした。最新状態を読み直しました。対象と権限を確認して再試行してください。"
              : "公開内容と最新の文書を読み込めませんでした。下書きは保持しています。接続と権限を確認して再試行してください。");
        }
      }
    }
    finally { if (!controller.signal.aborted && action.current === controller) setBusy(""); if (action.current === controller) action.current = null; }
  }
  async function applyLocaleRelease() {
    const current = sessionRef.current, localePlan = localeReleasePlan;
    if (!current || current.readOnly || !localePlan || !localePlan.complete || !localeReleaseConfirmed || !targetMode || !localePublication || action.current || busy || dirty || libraryDirty || masterId || hasInput || historyMode || !localizationReady) return;
    const controller = new AbortController(), startedAdapter = adapter, startedTarget = current.target; action.current = controller; setBusy(localePlan.action === "rollback" ? "言語全体を復元中" : "言語全体を公開中");
    const request = { confirmationToken: localePlan.confirmationToken, siteId: localePlan.siteId, locale: localePlan.locale, expectedCurrentVersion: localePlan.expectedCurrentVersion,
      optimisticVersion: localePlan.optimisticVersion, preparedReleaseId: localePlan.prepared.releaseId, preparedVersion: localePlan.prepared.version };
    try {
      const response = localePlan.action === "rollback" ? await adapter.localization!.rollbackRelease!(request, controller.signal) : await adapter.localization!.applyRelease!(request, controller.signal);
      if (controller.signal.aborted || adapterRef.current !== startedAdapter || !sessionRef.current || !sameTarget(sessionRef.current.target, startedTarget)) return;
      const result = parseEditorLocaleReleaseApplyResult(response, localePlan);
      setLocaleReleasePlan(null);
      if (result.status === "conflict") setNotice("言語全体の公開状態が競合しました（409）。下書きは変更していません。最新状態を確認してからやり直してください。");
      else if (result.status === "expired") setNotice("確認の有効期限が切れました。下書きは変更していません。もう一度、公開内容を確認してください。");
      else setNotice(localePlan.action === "rollback" ? "以前の言語全体版を新しい公開版として復元しました。" : "言語全体を公開しました。");
    } catch { if (!controller.signal.aborted) { setLocaleReleasePlan(null); setNotice("反映結果を確認できませんでした。再実行する前に現在の言語公開状態を確認してください。下書きは保持しています。"); } }
    finally {
      if (!controller.signal.aborted && action.current === controller) { setBusy(""); setLocaleReleaseEpoch((value) => value + 1); localization.reloadAll(); }
      if (action.current === controller) action.current = null;
    }
  }
  /** 版・退避内容を通常の編集として作業コピーへ適用する。履歴モード中も呼べる。 */
  async function restoreDocument(source: PageDocument): Promise<string | undefined> {
    if (contentOnly) return contentModeDesignMessage;
    const current = sessionRef.current;
    if (!current || blocked && busy !== "保存中") return "処理が完了してから復元してください。";
    if (current.readOnly) return current.readOnly.reason;
    if (hasInput) return "入力を適用するか取り消してから復元してください。";
    if (masterId) return "コンポーネントの編集を終えてから復元してください。";
    try {
      if (targetMode) {
        const localized = localization.context;
        if (!localized || !sameTarget(localized.target, current.target)) return "訳文の状態を読み込んでから復元してください。";
        await validateLocalizedDocumentSave(localized.config, localized.sourceDocument, source, localized.options);
      }
      const latest = sessionRef.current;
      if (!latest || !sameTarget(latest.target, current.target) || latest.version !== current.version || fingerprint(latest.history.present) !== fingerprint(current.history.present)) return "復元の確認中に編集内容が変わりました。もう一度確認してください。";
      // 部品のインスタンスは現在の正本ライブラリで検証し、展開できない内容は復元しない。
      replace({ ...latest, operationQueue: fallbackOperations(latest.operationQueue), history: commitHistory(latest.history, editDocument(latest.history.present, { type: "restore", document: source }, blocks, latest.locks, libraryRef.current?.history.present, activeSiteStyles)) });
      setSelection(null); setInspector("page"); return undefined;
    } catch (error) { return message(error); }
  }
  async function restoreRecovered() {
    const offer = recoveryState.offer; if (!offer) return;
    const problem = await restoreDocument(offer.document);
    setRecoveryCompare(false);
    if (problem) { setRecoveryFailure({ offer, detail: problem }); return; }
    const latest = sessionRef.current;
    if (offer.cmsBindings !== undefined && latest?.cmsBindings !== undefined && sameTarget(latest.target, offer.target)) replace({ ...latest, cmsBindings: offer.cmsBindings });
    recoveryState.accepted(); setRecoveryFailure(null);
  }
  /** 端末に残っていた部品の変更を、保存済みの最新の部品に重ねて作業コピーにする。編集中のページを展開できなくなる場合は復元しない。 */
  function restoreLibrary() {
    if (contentOnly) return;
    const offer = libraryRecovery.offer, current = libraryRef.current;
    if (!offer || !current || offer.siteId !== current.siteId || libraryBlocked || libraryDirty || hasInput || masterId) return;
    const merged = mergeRecoveredLibrary(offer, current.savedLibrary, blocks);
    if (!merged.library) { setRecoveryFailure({ offer, detail: "最新の内容と合わないため復元できません。" }); return; }
    const page = sessionRef.current?.history.present;
    if (page && !fitsLibrary(page, merged.library, blocks, activeSiteStyles)) { setRecoveryFailure({ offer, detail: "編集中のページと合わないため復元できません。" }); return; }
    replaceLibrary({ ...current, history: commitLibrary(current.history, merged.library) });
    libraryRecovery.accepted(); setRecoveryFailure(null);
  }
  async function restoreRevision() {
    const viewing = versions.viewing; if (!viewing) return;
    const problem = await restoreDocument(viewing.document);
    if (problem) { setNotice(problem); return; }
    versions.exit(); setNotice(`${formatDateTime(viewing.entry.createdAt)} の版に戻しました。公開すると公開中のページに反映されます。`);
  }
  /** 最新の保存内容へ切り替え、手元の編集と退避内容を破棄する。 */
  function loadLatest({ snapshot }: LatestSnapshot) {
    const current = sessionRef.current; if (!current) return;
    try {
      const next = editorSessionFrom(snapshot, current.target, blocks, libraryRef.current?.history.present, siteSettingsRef.current.settings, !siteSettingsRef.current.settings);
      recoveryState.drop(current.target); replace(next); setSelection(null); setInspector("page"); setFieldEpoch((value) => value + 1); setAssetResolveEpoch((value) => value + 1); setAssetProviderEpoch((value) => value + 1); setPendingFields({}); setRollbackRevision(""); setParentId(""); setEditing(null);
      setSaveFailure(null); setSavedAt(null); setConflictView(0); setNotice("最新の保存内容を読み込みました。");
    } catch { setNotice("最新の内容を読み込めませんでした。編集内容は保持しています。"); }
  }
  /** 最新の version と revision を基準にして、あなたの編集で保存し直す。 */
  function overwriteWith({ snapshot, document: latest }: LatestSnapshot) {
    const current = sessionRef.current, latestReadOnly = parseEditorReadOnly(snapshot.readOnly);
    if (!current || current.readOnly || latestReadOnly || !sameTarget(current.target, latest)) {
      if (latestReadOnly) setNotice(latestReadOnly.reason);
      return;
    }
    let fresh: Session;
    try { fresh = editorSessionFrom(snapshot, current.target, blocks, libraryRef.current?.history.present, siteSettingsRef.current.settings, !siteSettingsRef.current.settings); }
    catch { setNotice("最新の表示コンテキストを検証できませんでした。編集内容は保持しています。"); return; }
    const rebase = (document: PageDocument): PageDocument => ({ ...document, revision: latest.revision });
    const history = { past: current.history.past.map(rebase), present: rebase(current.history.present), future: current.history.future.map(rebase) };
    replace({ ...fresh, history, operationQueue: fallbackOperations(fresh.operationQueue), saved: fingerprint(latest) });
    setConflictView(0); setSaveFailure(null);
    if (fingerprint(history.present) === fingerprint(latest)) { setNotice("最新の保存内容と同じ内容です。"); return; }
    void save("manual");
  }
  function operationConflictReview({ snapshot }: LatestSnapshot) {
    const current = sessionRef.current, library = libraryRef.current;
    if (!current || !adapter.applyOperations || targetMode || !current.operationQueue.inFlight || current.readOnly) return undefined;
    try {
      const settings = siteSettingsRef.current.settings;
      const fresh = editorSessionFrom(snapshot, current.target, blocks, library?.history.present, settings, !settings);
      if (fresh.readOnly || (fresh.dependencyVersions.componentsVersion !== undefined && fresh.dependencyVersions.componentsVersion !== library?.version && fresh.dependencyVersions.componentsVersion !== current.dependencyVersions.componentsVersion)) return undefined;
      const reviewed = reviewOperationConflict(current.operationQueue, fresh.history.present, current.history.present, operationApplier(blocks, fresh.locks, library?.history.present, settings));
      return reviewed ? { fresh, reviewed } : undefined;
    } catch { return undefined; }
  }
  function retryOperationConflict(latest: LatestSnapshot) {
    if (action.current || hasInput) return;
    const next = operationConflictReview(latest);
    if (!next) { setNotice("最新の内容に編集を適用できません。手元の変更は保持しています。"); return; }
    const { fresh, reviewed } = next;
    replace({ ...fresh, history: reviewed.history, operationQueue: reviewed.queue });
    setConflictView(0); setSaveFailure(null);
    if (fingerprint(reviewed.history.present) === fresh.saved) { setNotice("最新の保存内容と同じ内容です。"); return; }
    void save("manual");
  }
  /**
   * 部品の保存が競合した後、保存されている最新の部品を読み直す。手元の部品の変更を破棄する場合・ページの部品を解除する場合・読み直せない場合は
   * 確認を出し、それ以外はそのまま切り替える。ページの作業コピーは保持する。
   */
  async function reloadLibrary() {
    const current = libraryRef.current;
    if (!components || !current || action.current || siteWorkBlocked || blocked || hasInput || historyMode || targetMode || !localizationReady) return;
    const controller = new AbortController(), siteId = current.siteId; action.current = controller; setBusy("コンポーネントを読込中"); setNotice("");
    try {
      const fresh = librarySessionFrom(await components.readLibrary(siteId, controller.signal), siteId, blocks);
      const local = libraryRef.current, page = sessionRef.current;
      if (controller.signal.aborted || !local || local.siteId !== siteId) return;
      const plan = planLibraryReload({ local: local.history.present, saved: local.savedLibrary, latest: fresh.history.present, page: page?.history.present, editable: !!page && !page.readOnly,
        locks: page?.locks ?? [], siteStyles: siteSettingsRef.current.styles, blocks });
      const state: LibraryReload = { fresh, plan, library: libraryFingerprint(local.history.present), page: page ? fingerprint(page.history.present) : undefined };
      if (!plan.discarded.length && !plan.discardedTokens.length && !plan.detached.length && !plan.problem) applyLibraryReload(state); else setLibraryReload(state);
    } catch { if (!controller.signal.aborted) setNotice("最新のコンポーネントを読み込めませんでした。編集内容は保持しています。時間をおいて再試行してください。"); }
    finally { if (!controller.signal.aborted) setBusy(""); if (action.current === controller) action.current = null; }
  }
  /** 確認した内容で最新の部品に切り替える。確認中に部品・ページの作業コピーが変わっていれば適用しない。 */
  function applyLibraryReload(state: LibraryReload) {
    setLibraryReload(null);
    const current = libraryRef.current, page = sessionRef.current;
    if (!current || current.siteId !== state.fresh.siteId || libraryFingerprint(current.history.present) !== state.library || (page ? fingerprint(page.history.present) : undefined) !== state.page) {
      setNotice("確認中に編集内容が変わりました。もう一度「コンポーネントを読み直す」を押してください。"); return;
    }
    if (state.plan.discarded.length || state.plan.discardedTokens.length) libraryRecovery.drop(current.siteId);
    replaceLibrary(state.fresh);
    // 解除は通常の編集として積む。最新では同じ部品として表示できない部品を参照する版へは、元に戻すで戻れないようにする。
    if (page) {
      const history = trimReloadedHistory(state.plan.page ? commitHistory(page.history, state.plan.page) : page.history, { local: current.history.present, saved: current.savedLibrary, latest: state.fresh.history.present });
      if (history !== page.history) replace({ ...page, history });
    }
    if (masterId && !state.fresh.history.present.components.some((component) => component.id === masterId)) resetMode();
    else { setSelection(null); setSlotChoice(null); setRichTextChoice(null); setInspector("page"); setDraft(null); setFieldEpoch((value) => value + 1); }
    if (problemRef.current === "library-conflict") setSaveFailure(null);
    refreshUsage(current.siteId);
    setNotice(["最新のコンポーネントを読み込みました。", state.plan.discarded.length && state.plan.discardedTokens.length ? "保存していなかったコンポーネントとスタイルの変更は破棄しました。" : state.plan.discarded.length ? "保存していなかったコンポーネントの変更は破棄しました。" : state.plan.discardedTokens.length ? "保存していなかったスタイルの変更は破棄しました。" : "",
      state.plan.detached.length ? `このページの「${state.plan.detached.join("」「")}」は、コンポーネントを解除して通常の要素にしました。` : ""].join(""));
  }
  async function saveAndNavigate(next: Navigation) {
    setNavigation(null);
    if (!await save("manual")) return;
    const current = sessionRef.current;
    if (current && needsPageSave(current)) { setNotice("保存中に変更がありました。もう一度保存してから移動してください。"); return; }
    navigate(next);
  }

  // 部品の編集中は、キャンバス・レイヤー・選択・インスペクタが部品の root を1つだけ持つ文書を扱う。
  // 表示はページでの描画と同じく、サイト共通に同名の定義がある token をライブラリの写しより優先する（rawDocument はライブラリの定義のまま）。
  const master = useMemo(() => libraryPresent && masterId ? componentDocument(libraryPresent, masterId, locale) : undefined, [libraryPresent, masterId, locale]);
  const rawDocument = master ?? session?.history.present;
  const siteStylesReady = !adapter.readSiteSettings || siteSettings.status === "ready" && !!siteSettings.settings || session?.siteStyles !== undefined || !!session?.selfContained;
  const document = useMemo(() => rawDocument && siteStylesReady ? (master ? resolveComponentStyles(rawDocument, activeSiteStyles)
    : resolvePageStylesForEditor(detachRemovedSiteStyles(rawDocument, session?.siteStyles ?? {}, activeSiteStyles), activeSiteStyles)) : undefined,
  [rawDocument, master, activeSiteStyles, siteStylesReady, session?.siteStyles]);
  const documentKey = document ? JSON.stringify([document.siteId, document.pageId, document.locale, masterId]) : "";
  const [cmsDetailKey, setCmsDetailKey] = useState("");
  const [layerMenu, setLayerMenu] = useState<{ x: number; y: number; returnTo: HTMLElement | null } | null>(null);
  const selection = document ? pathForNodeId(document, selectedId) : null;
  const entries = useMemo(() => document ? walkNodes(document) : [], [document]);
  const nodesById = useMemo(() => new Map(entries.flatMap((entry) => entry.node.type === "text" ? [] : [[entry.node.id, entry] as const])), [entries]);
  const validNodeIds = useMemo(() => new Set(entries.flatMap(({ node: item }) => item.type === "text" ? [] : [item.id])), [entries]);
  const labelsByHtmlFor = useMemo(() => {
    const labels = new Map<string, (typeof entries)[number]>();
    for (const entry of entries) {
      const { node: candidate } = entry;
      const htmlFor = candidate.type === "element" && candidate.tag === "label" && candidate.children[0]?.type === "text" ? candidate.attrs?.htmlFor : undefined;
      if (typeof htmlFor === "string" && !labels.has(htmlFor)) labels.set(htmlFor, entry);
    }
    return labels;
  }, [entries]);
  const contentRows = useMemo(() => entries.flatMap(({ node, path }) => {
    if (node.type !== "element" || node.embed || node.icon) return [];
    const value = node.children.flatMap((child) => child.type === "text" ? [child.text] : []).join(" ").replace(/\s+/gu, " ").trim();
    return value ? [{ id: node.id, path, tag: node.tag, value }] : [];
  }), [entries]);
  const contentQuery = contentSearch.trim().toLocaleLowerCase();
  const visibleContentRows = useMemo(() => contentRows.filter(({ value }) => value.toLocaleLowerCase().includes(contentQuery)), [contentRows, contentQuery]);
  // インスペクタの候補に出す定義の場所。ページでは rawDocument に無い名前がサイト共通、部品の編集ではサイト共通に同名の定義がある名前がサイト共通。
  const styleOrigins = useMemo(() => {
    if (!rawDocument || !document) return undefined;
    const shared = activeSiteStyles.tokens ?? {};
    const tokenOrigin = (name: string) => masterId ? (Object.hasOwn(shared, name) ? "サイト共通" : "コンポーネント本体") : Object.hasOwn(rawDocument.tokens, name) ? "このページ" : "サイト共通";
    const styleOrigin = (name: string) => masterId ? "コンポーネント本体" : Object.hasOwn(rawDocument.textStyles ?? {}, name) ? "このページ" : "サイト共通";
    const result = Object.fromEntries([...Object.keys(document.tokens).map((name) => [`token:${name}`, tokenOrigin(name)]), ...Object.keys(document.textStyles ?? {}).map((name) => [`textStyle:${name}`, styleOrigin(name)])]);
    // サイト共通の定義が無いページでは場所を分けない（候補は「共通カラー」のまま）。
    return masterId || Object.values(result).includes("サイト共通") ? result : undefined;
  }, [rawDocument, document, masterId, activeSiteStyles]);
  const names = useMemo(() => new Map(libraryPresent?.components.map((component) => [component.id, component.name] as const)), [libraryPresent]);
  const layerLabels = useMemo(() => ({ blocks: Object.fromEntries(Object.entries(blocks).map(([id, block]) => [id, block.label ?? "コンポーネント"])), components: names }), [blocks, names]);
  const pageDocument = session?.history.present, pageTitle = session ? pages.find((page) => sameTarget(page, session.target))?.title ?? session.history.present.title : undefined;
  const usageSummary = useMemo(() => libraryPresent && summarizeUsage(usage, session && pageDocument && pageTitle !== undefined ? { target: session.target, title: pageTitle, counts: componentUsage(pageDocument, libraryPresent) } : undefined, libraryPresent, pages),
    [usage, session?.target, pageDocument, pageTitle, libraryPresent, pages]);
  const masterComponent = masterId ? libraryPresent?.components.find((component) => component.id === masterId) : undefined;
  const node = document && selection ? nodeAt(document, selection) : undefined;
  const selectedTargets = document ? selectedNodeIds.flatMap((id) => {
    const path = pathForNodeId(document, id); if (!path) return [];
    const target = nodeAt(document, path); return target.type === "text" ? [] : [{ node: target, path }];
  }) : [];
  const multiSelection = selectedTargets.length > 1;
  const formCompletionTarget = session?.target, formCompletionTargetKey = formCompletionTarget ? targetKeyOf(formCompletionTarget) : "";
  const formCompletionCandidates = useMemo(() => formCompletionTarget && formCompletionPages.status === "ready" && formCompletionPages.target === formCompletionTargetKey
    ? eligibleFormCompletionPages(formCompletionPages.pages, formCompletionTarget) as readonly EditorPage[] : [], [formCompletionPages, formCompletionTargetKey]);
  const componentIssuesForDocument = useMemo(() => document && libraryPresent ? componentIssues(document, libraryPresent) : [], [document, libraryPresent]);
  const componentIssuesByNodeId = useMemo(() => new Map(componentIssuesForDocument.map((issue) => [issue.nodeId, issue] as const)), [componentIssuesForDocument]);
  const staleProps = node?.type === "instance" ? componentIssuesByNodeId.get(node.id)?.staleProps ?? [] : [];
  const locks = useMemo(() => document ? effectiveLocks(document, masterId ? [] : session?.locks ?? [], blocks) : [], [document, masterId, session?.locks, blocks]);
  const reason = (field: string) => document ? (multiSelection ? selectedTargets.map(({ path }) => lockReason(document, path, field, locks)).find(Boolean) : selection ? lockReason(document, selection, field, locks) : undefined) : undefined;
  const pathKey = `${fieldEpoch}-${multiSelection ? selectedTargets.map(({ node: item }) => item.id).join(",") : selection?.join(".") ?? "page"}`;
  const slotName = !targetMode && slotChoice?.name && slotChoice.of === selectedId && node?.type === "component" && declaredSlot(blocks[node.block], slotChoice.name) ? slotChoice.name : null;
  const slotBack = slotChoice && slotChoice.of === selectedId && !slotChoice.name ? slotChoice.back : undefined, canvasBlocks = previewRegistry(blocks);
  const richTextTargets = richTextTargetIds(session?.cmsBindings), richTextNode = !targetMode && richTextEditable(node, richTextTargets) ? node : undefined;
  const richTextPart = richTextNode && richTextChoice?.of === selectedId ? richTextChoice.part : null;
  const richTextBack = richTextNode && richTextChoice?.of === selectedId && !richTextChoice.part ? richTextChoice.back : undefined;
  const decoration = decorationChoice?.of === selectedId && node && node.type !== "text"
    && (decorationChoice.kind === "pseudo" ? !!node.style?.pseudo?.[decorationChoice.pseudo] : !!node.style?.when?.[decorationChoice.index]) ? decorationChoice : null;
  // 表示領域を選んでいる間は、選択中のブロックへの見た目の操作（キャンバスのサイズ変更・スタイルパネルの適用）をその領域へ写す。
  const applyStyle = (operation: EditorOperation | readonly EditorOperation[]) => {
    const operations: readonly EditorOperation[] = Array.isArray(operation) ? operation : [operation as EditorOperation];
    return slotName && document && selection && operations.every((entry) => "path" in entry && entry.path.join(".") === selection.join("."))
      ? applyToSlot(document, selection, slotName, blocks, operations, apply) : apply(operations.length === 1 ? operations[0]! : operations);
  };
  const tiers = useMemo(() => document ? editorTiers(document, breakpoints).map((entry) =>
    siteSettingsInDashboard && entry.key === "base"
      ? { ...entry, label: baseBreakpointLabel === "モバイル" ? "スマホ" : baseBreakpointLabel } : entry) : [],
    [document, breakpoints, baseBreakpointLabel, siteSettingsInDashboard]);
  const shownTier = tierForWidth(tiers, width), canvasDocument = document && draft && draft.base === rawDocument ? master ? resolveComponentStyles(draft.document, activeSiteStyles) : resolvePageStyles(draft.document, activeSiteStyles) : document;
  // 編集する段は表示している幅の段（STUDIO と同じ）。書く場所の規則は style-cascade.ts。
  const tier = shownTier.key, nextTier = tiers[tiers.findIndex((entry) => entry.key === tier) + 1];
  const styledTarget = (path: NodePath): ElementNode | ComponentNode | InstanceNode | undefined => {
    if (!document) return undefined;
    const target = nodeAt(document, path);
    if (target.type === "text") return undefined;
    // 表示領域を選んでいる間は、その領域の見た目を要素の style に見立てて計画する（applyStyle が slotStyle に写す）。
    return slotName && selection && target.type === "component" && path.join(".") === selection.join(".") ? { ...target, style: target.slots?.[slotName] ?? {} } : target;
  };
  const reportSpread = (spread: readonly unknown[]) => { if (spread.length && nextTier) setNotice(`${tierName(nextTier)} にこの欄の値が無いため、広い幅にも同じ値を使います。`); };
  const writeStyle = (path: NodePath, values: StylePlanValues): string | undefined => {
    const target = styledTarget(path);
    if (!document || !target) return "親要素の見た目を編集してください。";
    const { operations, spread } = styleWriteOperations(document, target, path, tiers, tier, values), error = applyStyle(operations);
    if (!error) reportSpread(spread);
    return error;
  };
  /** trusted block UIからのpath無し編集を、選択中の同じnodeだけへ1履歴で適用する。 */
  const applyBlockEdits = (nodeId: string, edits: readonly EditorBlockEdit[]): string | undefined => {
    const source = currentDocument();
    if (!source || !selection || !document || !sameTarget(source, document) || editBlocked) return "処理が完了してから編集してください。";
    const selected = nodeAt(source, selection);
    if (selected.type !== "component" || selected.id !== nodeId) return "編集対象が変わりました。埋め込み枠を選び直してください。";
    const operations: EditorOperation[] = [];
    for (const edit of edits) {
      if (edit.type === "prop") { operations.push({ type: "prop", path: selection, name: edit.name, value: edit.value }); continue; }
      const declared = declaredSlot(blocks[selected.block], edit.slot);
      if (!declared) return "表示領域が見つかりません。";
      const pseudo: ComponentNode = { ...selected, style: selected.slots?.[edit.slot] ?? {} };
      const planned = styleWriteOperations(document, pseudo, selection, tiers, tier, edit.values).operations;
      for (const operation of planned) {
        const converted = slotOperations(document, selection, edit.slot, blocks, operation);
        if (typeof converted === "string") return converted;
        operations.push(...converted);
      }
    }
    return operations.length ? apply(operations) : undefined;
  };
  const blockSlotStyle = (block: ComponentNode, slot: string): Readonly<Partial<Record<StyleProperty, StyleValue>>> => {
    const declarations = nodeDeclarationsAt({ ...block, style: block.slots?.[slot] ?? {} }, shownTier.start), result: Partial<Record<StyleProperty, StyleValue>> = {};
    for (const [property, value] of Object.entries(declarations) as [StyleProperty, StyleValue][]) {
      const resolved = typeof value === "object" && "token" in value ? document?.tokens[value.token]?.value : value;
      if (resolved !== undefined) result[property] = resolved;
    }
    return result;
  };
  // 背景画像も同じ規則で書く。素材以外の値を残す必要がある段は background 操作で表せないので、広い段にも効かせて知らせる。
  const writeBackground = (path: NodePath, asset: AssetReference | undefined): string | undefined => {
    const target = styledTarget(path);
    if (!document || !target) return "親要素の見た目を編集してください。";
    const plan = styleWriteOperations(document, target, path, tiers, tier, { backgroundImage: asset ? { asset } : undefined } as unknown as StylePlanValues), spread: unknown[] = [...plan.spread];
    const operations = plan.operations.flatMap((operation): EditorOperation[] => {
      if (operation.type !== "styles") return [operation];
      const value = (operation.values as { backgroundImage?: unknown }).backgroundImage;
      if (value !== undefined && !(typeof value === "object" && value !== null && "asset" in value)) { spread.push("backgroundImage"); return []; }
      return [{ type: "background", path: operation.path, breakpoint: operation.breakpoint, asset: value === undefined ? undefined : (value as { asset: AssetReference }).asset }];
    });
    const error = applyStyle(operations);
    if (!error) reportSpread(spread);
    return error;
  };
  const spacingAllowed = (path: NodePath, property: CanvasSpacingProperty) => {
    if (contentOnly || !document || editBlocked || targetMode || hasInput || modal || preview) return false;
    const target = nodeAt(document, path);
    const definition = target.type === "component" ? blocks[target.block] : undefined;
    const allowed = slotName ? declaredSlot(definition, slotName)?.style ?? [] : definition?.styleProperties;
    if (target.type === "text" || allowed && !allowed.includes(property)) return false;
    const prefix = slotName ? `slots.${slotName}` : "style";
    const group = property.startsWith("padding") ? ["padding", property] : property === "gap" ? ["gap", "rowGap", "columnGap"] : ["gap", property];
    // 書込みは base と responsive の両方に及ぶことがあるので、両方のロックを確かめる。
    return !group.some((field) => lockReason(document, path, `${prefix}.base.${field}`, locks)) &&
      !(tiers.length > 1 && ["responsive", ...group.map((field) => `responsive.${field}`)]
        .some((field) => lockReason(document, path, `${prefix}.${field}`, locks)));
  };
  // キャンバスは部品を展開した文書を描き、素材・状態の強制表示も展開後の文書から作る（部品の中の画像も表示する）。
  const shown = preview && cmsPreview ? cmsPreview : versions.viewing?.document ?? canvasDocument;
  // 訳文では正本 LibrarySession 自体を変えず、同じ canonical ID を持つ表示専用のlocalized libraryだけを展開に使う。
  const canvasLibrary = targetMode && !masterId ? localization.context?.localizedComponents : libraryPresent;
  const canvas = useMemo(() => shown && resolveCanvas(shown, canvasLibrary, blocks), [shown, canvasLibrary, blocks]);
  const canvasTarget = session?.target, bindings = session?.cmsBindings;
  const savedCmsBindings = session?.savedCmsBindings;
  const savedCmsCollections = useMemo(() => {
    const saved: CmsPageBindingsDocument | null = savedCmsBindings ? JSON.parse(savedCmsBindings) : null;
    return new Set(saved?.detail ? [] : saved?.lists.map(({ collectionId }) => collectionId));
  }, [savedCmsBindings]);
  const canvasCmsBindings = useMemo(() => {
    if (!bindings || bindings.detail) return undefined;
    // 一覧用データは保存済みのコレクションに限られる。追加した一覧はデータが届くまでテンプレートを表示する。
    const lists = bindings.lists.filter(({ collectionId }) => savedCmsCollections.has(collectionId));
    return lists.length ? { ...bindings, lists } : undefined;
  }, [bindings, savedCmsCollections]);
  const hasCmsLists = canvasCmsBindings !== undefined;
  useEffect(() => {
    setCmsListSource(undefined);
    if (!canvasTarget || !hasCmsLists || !cmsAdapter?.readListCanvas) return;
    const controller = new AbortController();
    void cmsAdapter.readListCanvas(canvasTarget, controller.signal).then((project) => {
      if (!controller.signal.aborted) setCmsListSource({ target: canvasTarget, savedBindings: savedCmsBindings, project });
    }, () => {
      if (!controller.signal.aborted) setCmsListSource({ target: canvasTarget, savedBindings: savedCmsBindings, project: null });
    });
    return () => controller.abort();
  }, [canvasTarget, cmsAdapter, hasCmsLists, savedCmsBindings, loadEpoch, cmsListRetry]);
  const projectCmsList = cmsListSource?.target === canvasTarget && cmsListSource?.savedBindings === savedCmsBindings ? cmsListSource?.project : undefined;
  const cmsCanvas = useMemo(() => {
    if (!canvas || !canvasCmsBindings || !projectCmsList || masterId || targetMode || historyMode || (preview && cmsPreview)) return undefined;
    try { return projectCmsList(canvas.document, canvasCmsBindings); }
    catch { return undefined; }
  }, [canvas, canvasCmsBindings, projectCmsList, masterId, targetMode, historyMode, preview, cmsPreview]);
  const projectedCanvas = cmsCanvas?.document ?? canvas?.document;
  const staticCanvas = useMemo(() => projectedCanvas ? projectItemLists(projectedCanvas) : undefined, [projectedCanvas]);
  const renderedCanvas = staticCanvas?.document, staticOrigins = staticCanvas?.origins ?? new Map(), canvasOrigins = canvas?.origins ?? noOrigins;
  const carouselEditCss = useMemo(() => {
    if (!staticCanvas || preview || historyMode || motion) return "";
    const { document: rendered, origins } = staticCanvas;
    const selected = selectedCanvasNode ? origins.get(selectedCanvasNode) : undefined;
    const hiddenSlides = walkNodes(rendered).flatMap(({ node }) => {
      if (node.type !== "element" || node.interaction?.type !== "carousel") return [];
      const slides = node.interaction.binding.slideIds, first = slides[0];
      const list = first && origins.get(first);
      if (!list) return [];
      const active = selected?.listId === list.listId ? slides.find((id) => origins.get(id)?.rowId === selected.rowId) ?? first : first;
      return slides.filter((id) => id !== active);
    });
    const selectors = hiddenSlides.map((id) => `[data-nw-node="${id}"]`);
    return selectors.length ? `${selectors.join(",")}{display:none!important}` : "";
  }, [staticCanvas, preview, historyMode, motion, selectedCanvasNode]);
  const finishCanvasMeasurement = useCallback(() => {
    const pending = pendingMeasurement.current;
    if (!pending || pending.signal.aborted || pending.target !== canvasTarget) return;
    pendingMeasurement.current = null;
    if (pending.initial) measuredInitialLoad.current = true;
    pending.finish();
  }, [canvasTarget]);
  // 履歴は対応する presentation が返らない旧 snapshot へ現在の共有枠を混ぜない。
  // 共通部品そのものの編集はサイト枠へ合成しない。合成された共有 header/footer は本文選択 scope の外側に保つ。
  const canvasPresentation = masterId ? undefined : historyMode ? versions.viewing?.presentation : session?.presentation;
  const assetDocument = useMemo(() => {
    const current = projectedCanvas ?? versions.viewing?.document ?? document;
    return current ? presentationAssetDocument(current, canvasPresentation) : undefined;
  }, [projectedCanvas, versions.viewing?.document, document, canvasPresentation]);
  const resolvedAssets = useResolvedAssets(adapter.assetResolver ?? assets, session?.target.siteId, assetDocument, assetResolveEpoch, coverReferences(document, siteSettings)), localUsage = useLocalAssetUsage(document);
  const savedMaster = useMemo(() => library && masterId && library.savedLibrary.components.some((component) => component.id === masterId) ? fingerprint(componentDocument(library.savedLibrary, masterId, locale)) : undefined,
    [library?.savedLibrary, masterId, locale]);
  useEffect(() => {
    if (!document) return;
    const remaining = selectedNodeIds.filter((id) => validNodeIds.has(id));
    if (selectedId && validNodeIds.has(selectedId) && selection) {
      if (remaining.length !== selectedNodeIds.length) setSelectedNodeIds(remaining);
      return;
    }
    if (remaining.length) { const primary = remaining.includes(selectedId ?? "") ? selectedId! : remaining.at(-1)!; setSelectedId(primary); setSelectedNodeIds(remaining); return; }
    if (selectedId || selectedNodeIds.length) { setSelectedId(null); setSelectedNodeIds([]); setSlotChoice(null); setRichTextChoice(null); setSelectedCanvasNode(null); setInspector("page"); }
  }, [document, validNodeIds, selectedId, selectedNodeIds, selection]);
  useEffect(() => {
    const stage = stageRef.current; if (!stage) return;
    const toolbar = stage.parentElement?.querySelector(".e-canvas-tools");
    const update = () => {
      const style = stage.ownerDocument.defaultView?.getComputedStyle(stage);
      const horizontalPadding = Number.parseFloat(style?.paddingLeft ?? "0") + Number.parseFloat(style?.paddingRight ?? "0");
      const width = Math.max(0, stage.clientWidth - horizontalPadding), height = stage.clientHeight;
      const bottomInset = toolbar ? Math.max(0, Math.ceil(stage.getBoundingClientRect().bottom - toolbar.getBoundingClientRect().top)) : 0;
      setStageSize((current) => current.width === width && current.height === height && current.bottomInset === bottomInset
        ? current : { width, height, bottomInset });
    };
    update(); const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update); observer?.observe(stage);
    if (toolbar) observer?.observe(toolbar);
    window.addEventListener("resize", update);
    return () => { observer?.disconnect(); window.removeEventListener("resize", update); };
  }, []);
  const fitScale = fitCanvasScale(width, stageSize.width);
  const canvasScale = scaleMode === "fit" ? fitScale : scaleMode;
  const canvasHeight = canvasViewportHeight(canvasScale, stageSize.height, stageSize.height > 0 ? 1 : 800);
  // vh の基準は倍率 100% のときの iframe の高さ。倍率は見た目の拡縮だけにし、キャンバスの中のレイアウトを変えない。
  const canvasReferenceHeight = stageSize.height || 800;
  function field(name: string, value: string, operation: (value: string) => EditorOperation, key: string, options: FieldOptions = {}) {
    const localizationReason = targetMode && key === "meta.favicon" ? "共通設定は原文側で編集してください。" : targetMode && document && localization.context ? localizedOperationProblem(document, operation(value), localization.context.collection) : undefined;
    return <Field key={`${pathKey}-${key}`} name={name} value={value} fieldKey={`${pathKey}-${key}`} pending={pending} disabled={editBlocked}
      apply={(value) => apply(operation(value))} {...options} reason={options.reason ?? localizationReason} />;
  }
  /** 文字だけ直してリンク先が古いまま残らないよう、「テキスト」と「設定」の両方に出す。 */
  function linkField(link: ElementNode, path: NodePath) {
    return field("リンク先 URL", String(link.attrs?.href ?? ""), (value) => ({ type: "attribute", path, name: "href", value }), "attrs.href", { reason: reason("attrs.href") });
  }
  const input: InputRenderer = (name, value, change, key, options = {}) => <Field key={`${pathKey}-${key}`} name={name} value={value} fieldKey={`${pathKey}-${key}`} pending={pending} disabled={editBlocked} apply={change} {...options} />;
  function currentDocument(): PageDocument | undefined {
    const lib = libraryRef.current?.history.present;
    return masterId && lib?.components.some((component) => component.id === masterId) ? componentDocument(lib, masterId, locale) : sessionRef.current?.history.present;
  }
  function openComponent(componentId: string, nodeId?: string) {
    if (contentOnly) return;
    if (hasInput) { setNotice("入力を適用するか取り消してから選択を変えてください。"); return; }
    const lib = libraryRef.current?.history.present;
    if (pageOperationalBlocked || !lib?.components.some((component) => component.id === componentId)) return;
    const next = componentDocument(lib, componentId, locale), path = nodeId ? pathForNodeId(next, nodeId) ?? undefined : undefined;
    // 部品の外枠の外（ページ直下）には置けないため、追加・移動先の既定を外枠にする。版履歴はページのものなので閉じる。
    if (versions.open) versions.close();
    setEditing(componentId); setParentId(next.body[0]?.type === "element" ? next.body[0].id : ""); setSelection(path ?? null, next); if (path) setElementTab(defaultElementTab(path, next)); setInspector(path ? "element" : "page"); setDraft(null); setPicker(null); setStyleState("normal"); setFieldEpoch((value) => value + 1);
  }
  function resetMode() { setEditing(null); setSelection(null); setInspector("page"); setDraft(null); setPicker(null); setStyleState("normal"); setParentId(""); setFieldEpoch((value) => value + 1); }
  function leaveComponent() { if (hasInput) setNotice("入力を適用するか取り消してから選択を変えてください。"); else resetMode(); }
  function openInstance(instanceId: string, nodeId: string) {
    const path = document ? pathForNodeId(document, instanceId) : null, instance = path && document ? nodeAt(document, path) : undefined;
    if (instance?.type === "instance") openComponent(instance.component, nodeId);
  }
  function createComponent(path: NodePath, name: string, kind: ComponentKind): string | undefined {
    const current = sessionRef.current, lib = libraryRef.current;
    if (!current || !lib || libraryBlocked) return "処理が完了してから編集してください。";
    try {
      if (components?.nodeNames !== true && pageNodesHaveNames([nodeAt(current.history.present, path)])) {
        return "コンポーネントの保存先は要素の名前に対応していません。名前を削除してから部品化してください。";
      }
      // 部品は文書の文字スタイルを参照できないため、選んだ範囲の文字スタイルは同じ見た目の個別指定にしてから登録する。
      const source = textStylePaths(current.history.present, path).reduce((document, at) => editDocument(document, { type: "nodeTextStyle", path: at, name: undefined, detach: true }, blocks, current.locks, lib.history.present, activeSiteStyles), current.history.present);
      // 選んだ要素は同じ ID のインスタンスになるため、選択はそのまま新しいインスタンスを指す。
      const created = createComponentFromNode(source, path, lib.history.present, { name, kind }, blocks, current.locks, activeSiteStyles);
      replaceLibrary({ ...lib, history: commitLibrary(lib.history, created.library) }); replace({ ...current, operationQueue: fallbackOperations(current.operationQueue), history: commitHistory(current.history, created.document) });
      setNotice(""); setFieldEpoch((value) => value + 1); return undefined;
    } catch (error) { return componentProblem(error) ?? message(error); }
  }
  function submitComponentDialog(dialog: ComponentDialogState, values: { name: string; kind: ComponentKind }): string | undefined {
    const problem = dialog.type === "create" ? createComponent(dialog.path, values.name, values.kind)
      : dialog.type === "rename" ? updateLibrary((library) => renameComponent(library, dialog.componentId, values.name, blocks))
      : dialog.type === "remove" ? updateLibrary((library) => removeComponent(library, dialog.componentId, blocks)) : apply({ type: "detach", path: dialog.path });
    if (problem) return problem;
    setComponentDialog(null); setFieldEpoch((value) => value + 1);
    if (dialog.type === "remove" && dialog.componentId === masterId) resetMode();
    return undefined;
  }
  const reportProblem = (problem: string | undefined) => { if (problem) setNotice(problem); };
  const componentDialogNotice = componentDialog?.type === "create" && session && textStylePaths(session.history.present, componentDialog.path).length ? "テキストスタイルを使っている文字は、コンポーネントの中では同じ見た目の個別指定になります。" : undefined;
  function selectId(id: string) {
    const next = currentDocument();
    const path = next ? pathForNodeId(next, id) : null;
    if (path) select(path);
  }
  function sharedUnitForCanvasNode(id: string) {
    const origin = canvasOrigins.get(id), context = localization.context;
    if (!origin || !context) return undefined;
    return context.collection.units.find((unit) => unit.scope === "shared-component" && unit.ownerId === origin.component && unit.field.startsWith(`node.${origin.node}.`));
  }
  /** 行として描いた要素に結び付いた、その行の値。 */
  function itemListCell(origin: ItemListOrigin | undefined, matches: (kind: ItemListField["kind"], node: ElementNode) => boolean) {
    if (!document || !origin) return undefined;
    const listPath = pathForNodeId(document, origin.listId);
    const nodePath = pathForNodeId(document, origin.templateNodeId);
    if (!listPath || !nodePath) return undefined;
    const list = nodeAt(document, listPath), target = nodeAt(document, nodePath);
    if (list.type !== "element" || !list.itemList || target.type !== "element") return undefined;
    const field = list.itemList.fields.find(({ binding, kind }) => binding === target.id && matches(kind, target));
    const rowIndex = list.itemList.rows.findIndex(({ id }) => id === origin.rowId);
    if (!field || rowIndex < 0) return undefined;
    return { list: list.itemList, listPath, nodePath, field, rowIndex, row: list.itemList.rows[rowIndex]! };
  }
  type ItemListCell = NonNullable<ReturnType<typeof itemListCell>>;
  const itemListImage = (origin: ItemListOrigin | undefined) => itemListCell(origin, (kind, node) => kind === "backgroundImage" || kind === "image" && node.tag === "img");
  const itemListText = (origin: ItemListOrigin | undefined) => itemListCell(origin, (kind) => kind === "text");
  function itemListCellOperation(cell: ItemListCell, value: ItemListValue): EditorOperation {
    const list = structuredClone(cell.list);
    list.rows[cell.rowIndex]!.values[cell.field.id] = value;
    return { type: "itemList", path: cell.listPath, value: list };
  }
  const itemListCellText = (cell: ItemListCell) => { const value = cell.row.values[cell.field.id]; return typeof value === "string" ? value : ""; };
  const itemListCellLock = (cell: ItemListCell) => document ? lockReason(document, cell.listPath, "itemList", locks) : undefined;
  function canvasRowText(id: string) {
    const cell = targetMode ? undefined : itemListText(staticOrigins.get(id));
    return cell && { value: itemListCellText(cell), lock: itemListCellLock(cell) };
  }
  function editCanvasRowText(id: string, value: string) {
    const cell = itemListText(staticOrigins.get(id));
    if (!cell) return "編集していた行が見つかりません。";
    if (value === itemListCellText(cell)) return undefined;
    const problem = apply(itemListCellOperation(cell, value || null)); if (problem) setNotice(problem); return problem;
  }
  function itemListCard(list: ElementNode, rowId: string | undefined, templateNodeId?: string) {
    if (!rowId || list.children[0]?.type !== "element") return undefined;
    const templateId = templateNodeId ?? list.children[0].id;
    for (const [id, origin] of staticOrigins) {
      if (origin.listId === list.id && origin.rowId === rowId && origin.templateNodeId === templateId) return id;
    }
  }
  function itemListCanvasNode(templateNodeId: string) {
    let first: string | undefined;
    for (const [id, origin] of staticOrigins) {
      if (origin.templateNodeId !== templateNodeId) continue;
      if (origin.rowId === selectedListOrigin?.rowId) return id;
      first ??= id;
    }
    return first;
  }
  function selectItemListRow(list: ElementNode, rowId: string, reveal = false) {
    const id = itemListCard(list, rowId);
    if (!id || (!reveal && id === selectedCanvasNode)) return;
    setSelectedCanvasNode(id);
    setCanvasReveal({ target: documentKey, id });
  }
  /** レイヤーの行の ID。静的リストの中の要素は、選んでいる行（なければ最初の行）に描いた要素で示す。 */
  const layerIdOf = (id: string) => itemListCanvasNode(id) ?? id;
  function selectLayer(id: string, mode: SelectionMode = "replace", rangeIds?: readonly string[]) {
    if (!document) return;
    const sourceOf = (layerId: string) => staticOrigins.get(layerId)?.templateNodeId ?? layerId;
    const source = sourceOf(id), path = pathForNodeId(document, source), range = rangeIds && [...new Set(rangeIds.map(sourceOf))];
    // 行は同じひな形を指すため、同じ要素の別の行を足す操作は、その行の選び直しにする。
    const single = mode === "replace" || range?.length === 1 || staticOrigins.has(id) && selectedNodeIds.length === 1 && selectedId === source && selectedCanvasNode !== id;
    if (!path) return;
    if (single && manualInputPending) { setNavigation({ type: "node", path, canvasId: id }); return; }
    const primary = select(path, null, single ? "replace" : mode, range);
    if (!primary) return;
    const shown = primary === source ? id : layerIdOf(primary);
    if (single && staticOrigins.has(id)) setSelectedCanvasNode(id);
    setCanvasReveal({ target: documentKey, id: shown });
  }
  function openItemListDesign(list: ElementNode, path: NodePath, rowId: string | undefined) {
    if (!select([...path, 0])) return false;
    setElementTab("box");
    const row = rowId ?? list.itemList?.rows[0]?.id;
    itemListReturn.current = { target: documentKey, listId: list.id, rowId: row, tab: elementTab };
    setSelectedCanvasNode(itemListCard(list, row) ?? null);
    return true;
  }
  function openCanvasListItem(id: string) {
    if (!selection || multiSelection || node?.type !== "element") return false;
    const row = staticOrigins.get(id);
    if (node.itemList) return (id === node.id || row?.listId === node.id) && openItemListDesign(node, selection, row?.rowId);
    if (!cmsSelectedList || !document) return false;
    const path = pathForNodeId(document, cmsCanvas?.origins.get(id) ?? id);
    if (!path || !selection.every((part, index) => path[index] === part)) return false;
    const index = path[selection.length] ?? node.children.findIndex((child) => child.type !== "text");
    return openCmsListItem(selection, node.id, index);
  }
  function openCmsListItem(path: NodePath, listId: string, index: number, event?: KeyboardEvent) {
    if (index < 0 || chooseByShortcut([...path, index], event) !== true) return false;
    itemListReturn.current = { target: documentKey, listId, rowId: undefined, tab: elementTab };
    return true;
  }
  function returnToItemList(list: ElementNode, path: NodePath, event?: KeyboardEvent) {
    if (!select(path)) return false;
    const source = itemListReturn.current;
    const rowId = selectedListOrigin?.listId === list.id ? selectedListOrigin.rowId
      : source?.target === documentKey && source.listId === list.id ? source.rowId : undefined;
    itemListReturn.current = null;
    const tab = source?.target === documentKey && source.listId === list.id ? source.tab : rowImage || rowText ? "data" : undefined;
    if (tab && !contentOnly) setElementTab(tab);
    if ((contentOnly || tab === "data") && !asElement(event?.target ?? null)?.closest(".e-layer-list")) itemListFocus.current = list.id;
    setSelectedCanvasNode(itemListCard(list, rowId) ?? null);
    return true;
  }
  function canvasGroupPath(source: PageDocument, path: NodePath, mode: SelectionMode): NodePath {
    if (path.length < 2) return path;
    const target = nodeAt(source, path);
    if (target.type !== "element" || target.itemList || target.tag === "form"
      || bindings?.lists.some(({ templateNodeId }) => templateNodeId === target.id)) return path;
    const parentPath = path.slice(0, -1);
    const parent = nodeAt(source, parentPath);
    if (parent.type !== "element" || !["div", "article", "figure", "li"].includes(parent.tag)
      || nodeStyleValueAt(parent, "display", shownTier.start) === "contents") return path;
    // 親か、その中の要素を選択中なら、クリックした要素を直接選ぶ。Shift の複数選択では、選択中の親とその子を同時に選ばない。
    const entered = selection && selection.length >= parentPath.length + (mode === "replace" ? 0 : 1)
      && parentPath.every((part, index) => selection[index] === part);
    return entered ? path : parentPath;
  }
  /** クリックで選ぶ要素。canvasId は、描画したノードをそのまま選ぶときの ID。予告の枠と実際の選択で同じ規則を使う。 */
  function canvasClickTarget(id: string, slot: string | null, mode: SelectionMode, grouped: boolean): { path: NodePath; slot: string | null; canvasId?: string } | null {
    if (!document) return null;
    const templateId = cmsCanvas?.origins.get(id), templatePath = templateId ? pathForNodeId(document, templateId) : null;
    if (templatePath) {
      let path = templatePath;
      for (let depth = templatePath.length; grouped && depth > 0; depth--) {
        const ancestor = templatePath.slice(0, depth), candidate = nodeAt(document, ancestor);
        if (candidate.type !== "element" || !bindings?.lists.some(({ templateNodeId }) => templateNodeId === candidate.id)) continue;
        const editingCard = selection && selection.length > depth && ancestor.every((part, index) => selection[index] === part);
        if (!editingCard && depth !== templatePath.length) path = ancestor;
        break;
      }
      const renderedPath = path !== templatePath && renderedCanvas ? pathForNodeId(renderedCanvas, id) : null;
      const card = renderedPath && renderedCanvas ? nodeAt(renderedCanvas, renderedPath.slice(0, renderedPath.length - templatePath.length + path.length)) : null;
      return { path, slot: null, canvasId: card && card.type !== "text" ? card.id : id };
    }
    const staticOrigin = staticOrigins.get(id), listPath = staticOrigin ? pathForNodeId(document, staticOrigin.listId) : null;
    const editingTemplate = listPath && selection && selection.length > listPath.length && listPath.every((index, depth) => selection[depth] === index);
    const rowImage = !targetMode && mode === "replace" ? itemListImage(staticOrigin) : undefined;
    const directCardSelection = editingTemplate || !grouped && !contentOnly && !targetMode;
    const staticPath = rowImage?.nodePath ?? (directCardSelection && staticOrigin ? pathForNodeId(document, staticOrigin.templateNodeId) : listPath);
    if (staticPath) {
      const list = listPath ? nodeAt(document, listPath) : undefined;
      return { path: staticPath, slot: null, canvasId: staticPath === listPath && list?.type === "element" ? itemListCard(list, staticOrigin?.rowId) ?? id : id };
    }
    const raw = sharedUnitForCanvasNode(id) ? null : pathForNodeId(document, id);
    if (!raw) return null;
    const path = grouped && !slot ? canvasGroupPath(document, raw, mode) : raw;
    return { path, slot, ...(path === raw ? { canvasId: id } : {}) };
  }
  /** 次のクリックで選ばれる、キャンバス上のノードの ID。 */
  function canvasHoverTarget(id: string, grouped: boolean): string | undefined {
    const target = canvasClickTarget(id, null, "replace", grouped);
    if (!target) return sharedUnitForCanvasNode(id) ? id : canvasOrigins.get(id)?.instance;
    if (target.canvasId) return target.canvasId;
    const node = nodeAt(document!, target.path);
    return node.type === "text" ? undefined : node.id;
  }
  function selectCanvas(_path: NodePath | null, id?: string, slot: string | null = null, mode: SelectionMode = "replace", grouped = false) {
    if (!id) { select(null); return; }
    const target = canvasClickTarget(id, slot, mode, grouped);
    if (target) {
      if (manualInputPending) setNavigation({ type: "node", path: target.path, ...(target.canvasId ? { canvasId: target.canvasId } : {}) });
      else if (select(target.path, target.slot, mode) !== undefined) {
        setLayerSelectionVersion((value) => value + 1);
        if (mode === "replace" && target.canvasId) setSelectedCanvasNode(target.canvasId);
      }
      return;
    }
    const unit = sharedUnitForCanvasNode(id);
    if (unit) {
      if (manualInputPending && localizationManual?.unitId !== unit.unitId) { setNavigation({ type: "localization-unit", unitId: unit.unitId, canvasId: id }); return; }
      if (hasInput && localizationManual?.unitId !== unit.unitId) { setNotice("入力を適用するか取り消してから選択を変えてください。"); return; }
      setSelection(null); setSelectedCanvasNode(id); setSelectedLocalizationUnit(unit.unitId); setInspector("localization"); setDraft(null); return;
    }
    const origin = canvasOrigins.get(id), instance = origin && document ? pathForNodeId(document, origin.instance) : null;
    if (instance && select(instance) !== undefined) {
      setLayerSelectionVersion((value) => value + 1);
      if (targetMode) setSelectedCanvasNode(id);
    }
  }
  const canEditCanvasNode = (id: string) => !canvasOrigins.has(id) && !staticOrigins.has(id) && validNodeIds.has(id);
  const editCanvasText = (_path: NodePath, id: string, children: PageNode[]) => {
    const raw = document ? pathForNodeId(document, id) : null;
    if (!raw) return "コンポーネントの訳文は翻訳パネルで編集してください。";
    const problem = apply({ type: "replaceChildren", path: raw, children }); if (problem) setNotice(problem); return problem;
  };
  function makeNode(type: string): PageNode | undefined {
    const current = currentDocument(); if (!current) return undefined;
    // 部品の中の ID は展開後に <インスタンスID>--<ID> になるため短く保つ。
    const prefix = masterId ? "n" : "node_", used = new Set(walkNodes(current).flatMap(({ node }) => node.type === "text" ? [] : [node.id])); let counter = 1; while (used.has(`${prefix}${counter}`)) counter++;
    const id = `${prefix}${counter}`;
    if (type.startsWith("instance:")) {
      const component = type.slice(9), lib = libraryRef.current?.history.present;
      if (!lib?.components.some((item) => item.id === component) || placementProblem(lib, component, insertableBlocks, masterId)) return undefined;
      return { type: "instance", id, component };
    }
    if (type.startsWith("block:")) {
      const block = type.slice(6), definition = blocks[block];
      if (!definition || insertableBlocks && !insertableBlocks.includes(block)) return undefined;
      const props = { ...definition.defaultProps };
      for (const [name, rule] of Object.entries(definition.props)) if (rule.required && props[name] === undefined) props[name] = rule.type === "boolean" ? false : rule.type === "number" ? Math.min(rule.max ?? Infinity, Math.max(rule.min ?? -Infinity, 0)) : rule.type === "enum" ? rule.values[0] ?? "" : rule.type === "url" ? "/" : "表示テキスト";
      return { type: "component", id, block, props };
    }
    const preset = builderDefinition.insertions.find((entry) => entry.id === type) ?? (type === "p" ? builderDefinition.insertions.find((entry) => entry.id === "text") : undefined);
    if (!preset) return undefined;
    const lib = libraryRef.current?.history.present;
    return createInsertionNode(preset, {
      document: current, blocks, ...(lib ? { components: lib } : {}), siteStyles: activeSiteStyles, ...(insertableBlocks ? { insertableBlocks } : {}), idPrefix: prefix,
      canInsertInstance: (component) => !!lib?.components.some((entry) => entry.id === component) && !placementProblem(lib, component, insertableBlocks, masterId)
    });
  }
  function add(type = addType, place?: Pick<DropPlace, "parentId" | "index">) {
    if (contentOnly || !document || hasInput || editBlocked) return;
    if (type === "embed-blank" && !blankEmbedReady) {
      setNotice("ホストで承認済みの Blank 埋め込みが接続されていないため追加できません。");
      return;
    }
    if (type === "embed-url" && !enableUrlEmbeds) {
      setNotice("外部URL埋め込みはこのサイトで有効になっていません。");
      return;
    }
    try {
      const newNode = makeNode(type); if (!newNode) return;
      const formPart = type.startsWith("form-") && !["form-1", "form-2"].includes(type);
      const selectedTarget = selection ? nodeAt(currentDocument()!, selection) : undefined;
      const selectedFormId = selectedTarget?.type === "element" && selectedTarget.tag === "form" ? selectedTarget.id : null;
      const destinationId = place ? place.parentId : parentId || (formPart ? selectedFormId : null);
      const destination = destinationId ? walkNodes(currentDocument()!).find(({ node }) => node.type === "element" && node.id === destinationId)?.node : undefined;
      const children = formPart && destination?.type === "element" && destination.tag === "form" && newNode.type === "element" && newNode.tag === "form" ? newNode.children : undefined;
      // 追加先を指定していないときは、選択中の要素のすぐ後ろへ足す。足せない場所なら従来どおりページの末尾へ足す。
      let after: Pick<DropPlace, "parentId" | "index"> | undefined;
      if (!place && !parentId && !(formPart && selectedFormId) && selection && selectedTarget && selectedTarget.type !== "text" && !canvasOrigins.has(selectedTarget.id)) {
        const parentNode = selection.length > 1 ? nodeAt(currentDocument()!, selection.slice(0, -1)) : undefined;
        if (!parentNode || parentNode.type === "element" && !canvasOrigins.has(parentNode.id)) after = { parentId: parentNode?.id ?? null, index: selection.at(-1)! + 1 };
      }
      const build = (position: Pick<DropPlace, "parentId" | "index"> | undefined): EditorOperation => {
        const parent = position ? position.parentId : destinationId, at = position ?? place;
        return children
          ? { type: "addMany", parentId: parent, nodes: children, ...(at ? { index: at.index } : {}) }
          : { type: "add", parentId: parent, node: newNode, ...(at ? { index: at.index } : {}) };
      };
      let error = apply(build(after));
      if (error && after) error = apply(build(undefined));
      const selected = children?.find((child) => child.type === "element" && ["input", "textarea", "select", "button", "fieldset"].includes(child.tag));
      if (error) setNotice(error);
      else {
        const target = selected?.type === "element" ? selected : newNode.type !== "text" ? newNode : undefined;
        if (target) {
          selectId(target.id);
          if (target.type === "element" && target.itemList) setElementTab("box");
          setCanvasReveal({ target: documentKey, id: target.id });
        }
      }
    } catch (error) { setNotice(message(error)); }
  }
  function planMoveBatch(ids: readonly string[], parentId: string | null, index: number, base = currentDocument()): EditorOperation[] | string {
    if (!base) return "ページを読み込んでから移動してください。";
    if (ids.length > PAGE_OPERATION_LIMIT) return `一度に操作できる要素は${PAGE_OPERATION_LIMIT}件までです。選択数を減らしてください。`;
    const selected = new Set(ids), initialChildren = parentId ? walkNodes(base).find(({ node: item }) => item.type === "element" && item.id === parentId)?.node : undefined;
    if (parentId && initialChildren?.type !== "element") return "移動先が見つかりません。";
    const targetChildren = parentId && initialChildren?.type === "element" ? initialChildren.children : base.body;
    const anchor = targetChildren.slice(Math.max(0, index)).find((item) => item.type !== "text" && !selected.has(item.id));
    const anchorId = anchor && anchor.type !== "text" ? anchor.id : null;
    let simulated = base;
    const operations: EditorOperation[] = [];
    try {
      for (const id of ids) {
        const path = pathForNodeId(simulated, id);
        if (!path) continue;
        const sourceParent = path.length > 1 ? nodeAt(simulated, path.slice(0, -1)) : null;
        const sourceParentId = sourceParent?.type === "element" ? sourceParent.id : null;
        const anchorPath = anchorId ? pathForNodeId(simulated, anchorId) : null;
        const destinationPath = anchorPath && (!parentId && anchorPath.length === 1 || parentId && anchorPath.length > 1 && nodeAt(simulated, anchorPath.slice(0, -1)).type === "element") ? anchorPath : null;
        let destinationIndex: number;
        if (destinationPath && anchorPath) destinationIndex = anchorPath.at(-1)!;
        else if (parentId) {
          const currentParent = walkNodes(simulated).find(({ node: item }) => item.type === "element" && item.id === parentId)?.node;
          if (currentParent?.type !== "element") return "移動先が見つかりません。";
          destinationIndex = currentParent.children.length;
        } else destinationIndex = simulated.body.length;
        if (sourceParentId === parentId && path.at(-1)! < destinationIndex) destinationIndex--;
        const operation: EditorOperation = { type: "move", path, parentId, index: destinationIndex };
        simulated = editDocument(simulated, operation, blocks, masterId ? [] : sessionRef.current?.locks ?? [], libraryRef.current?.history.present, activeSiteStyles);
        operations.push(operation);
      }
      return operations;
    } catch (error) { return message(error); }
  }
  function applyMoveBatch(ids: readonly string[], parentId: string | null, index: number): string | undefined {
    const operations = planMoveBatch(ids, parentId, index);
    if (typeof operations === "string") return operations;
    if (!operations.length) return undefined;
    if (operations.length > PAGE_OPERATION_LIMIT) return `一度に操作できる要素は${PAGE_OPERATION_LIMIT}件までです。選択数を減らしてください。`;
    return apply(operations);
  }
  function duplicateAt(ids: readonly string[], { parentId, index }: Pick<DropPlace, "parentId" | "index">): string | undefined {
    const base = currentDocument();
    if (!base) return "ページを読み込んでから複製してください。";
    if (ids.length > PAGE_OPERATION_LIMIT) return `一度に操作できる要素は${PAGE_OPERATION_LIMIT}件までです。選択数を減らしてください。`;
    const operations: EditorOperation[] = [], copies: string[] = [], handled = new Set<string>();
    const children = (source: PageDocument, id: string | null) => {
      if (!id) return source.body;
      const path = pathForNodeId(source, id), parent = path ? nodeAt(source, path) : undefined;
      return parent?.type === "element" ? parent.children : [];
    };
    const anchor = children(base, parentId).slice(index).find((item) => item.type !== "text");
    let simulated = base;
    try {
      for (const id of ids) {
        if (handled.has(id)) continue;
        const path = pathForNodeId(simulated, id);
        if (!path) continue;
        const sourceParent = path.length > 1 ? nodeAt(simulated, path.slice(0, -1)) : undefined;
        const sourceParentId = sourceParent?.type === "element" ? sourceParent.id : null;
        const problem = lockReason(simulated, path, "children", locks);
        if (problem) return `データ連動値は変更できません。${problem}`;
        const pair = pairedFormFieldNodeId(simulated, path);
        handled.add(id); if (pair) handled.add(pair);
        const oldIds = new Set(children(simulated, sourceParentId).flatMap((item) => item.type === "text" ? [] : [item.id]));
        const operation: EditorOperation = { type: "duplicate", path };
        simulated = editDocument(simulated, operation, blocks, masterId ? [] : session?.locks ?? [], libraryPresent, activeSiteStyles);
        copies.push(...children(simulated, sourceParentId).flatMap((item) => item.type !== "text" && !oldIds.has(item.id) ? [item.id] : []));
        operations.push(operation);
      }
      const destination = children(simulated, parentId);
      const destinationIndex = anchor ? destination.findIndex((item) => item.type !== "text" && item.id === anchor.id) : destination.length;
      const move = planMoveBatch(copies, parentId, destinationIndex, simulated);
      if (typeof move === "string") return move;
      if (operations.length + move.length > PAGE_OPERATION_LIMIT) return `一度に操作できる要素は${PAGE_OPERATION_LIMIT}件までです。選択数を減らしてください。`;
      const error = apply([...operations, ...move]);
      if (!error && copies[0]) { selectId(copies[0]); setSelectedNodeIds(copies); }
      return error;
    } catch (error) { return message(error); }
  }
  function dropAt(item: DragItem, drop: Pick<DropPlace, "parentId" | "index">) {
    if (contentOnly || !document || hasInput || editBlocked || targetMode || modal || preview || item.kind === "row") return;
    // 部品の編集中、外枠の外への配置は外枠の末尾へ置く。
    const root = master?.body[0], place = root?.type === "element" && drop.parentId === null ? { parentId: root.id, index: root.children.length } : drop;
    if (item.kind === "palette") { add(item.type, place); return; }
    if (item.kind === "cms") { insertCmsList(item.collection, place); return; }
    const ids = [...new Set(item.ids ?? [item.id])].filter((id) => pathForNodeId(document, id));
    if (!ids.length) return;
    const destinationPath = place.parentId && pathForNodeId(document, place.parentId);
    const destinationLock = item.copy && destinationPath ? lockReason(document, destinationPath, "children", locks) : undefined;
    const error = destinationLock ? `データ連動値は変更できません。${destinationLock}` : item.copy ? duplicateAt(ids, place) : applyMoveBatch(ids, place.parentId, place.index);
    if (error) setNotice(error);
    else if (!item.copy && ids.length === 1) selectId(ids[0]!);
  }
  function layerPlace(event: React.DragEvent<HTMLElement>, targetId: string): { position: "before" | "inside" | "after"; parentId: string | null; index: number } | null {
    if (!document) return null;
    const target = nodesById.get(targetId); if (!target) return null;
    const rect = event.currentTarget.getBoundingClientRect(), fraction = rect.height ? (event.clientY - rect.top) / rect.height : 0;
    const canContain = target.node.type === "element" && !target.node.embed && dropContainerTags.has(target.node.tag);
    if (canContain && (dragItem.current?.kind !== "node" && event.altKey || fraction > .3 && fraction < .7) && target.node.type === "element") return { position: "inside", parentId: target.node.id, index: target.node.children.length };
    const parent = target.path.length > 1 ? nodeAt(document, target.path.slice(0, -1)) : null;
    const after = dropsAfter(target.node, fraction);
    return { position: after ? "after" : "before", parentId: parent?.type === "element" ? parent.id : null, index: target.path.at(-1)! + (after ? 1 : 0) };
  }
  /** リストの行は同じリストの中だけで並べ替える。index は動かす行を抜いた後の位置。 */
  function rowDrop(event: React.DragEvent<HTMLElement>, targetId: string, item: Extract<DragItem, { kind: "row" }>): { position: "before" | "after"; index: number } | null {
    const target = staticOrigins.get(targetId), path = target && document ? pathForNodeId(document, target.templateNodeId) : null;
    if (!target || target.listId !== item.listId || !document || !path || !isItemListRow(document, path)) return null;
    const list = nodeAt(document, path.slice(0, -1)), rows = list.type === "element" ? list.itemList?.rows ?? [] : [];
    const from = rows.findIndex(({ id }) => id === item.rowId), at = rows.findIndex(({ id }) => id === target.rowId);
    if (from < 0 || at < 0) return null;
    const rect = event.currentTarget.getBoundingClientRect(), after = rect.height > 0 && (event.clientY - rect.top) / rect.height > .5;
    return { position: after ? "after" : "before", index: at + (after ? 1 : 0) - (from < at ? 1 : 0) - (from === at && after ? 1 : 0) };
  }
  function moveRow(item: Extract<DragItem, { kind: "row" }>, to: number) {
    const path = document && !contentOnly && !hasInput && !editBlocked && !targetMode ? pathForNodeId(document, item.listId) : null, list = path && document ? nodeAt(document, path) : undefined;
    if (!path || list?.type !== "element" || list.itemList?.rows[to]?.id === item.rowId) return;
    const result = changeRow({ list, path, rowId: item.rowId }, { type: "move", to });
    if (result !== true) setNotice(result);
  }
  function moveBy(delta: number): string | boolean {
    if (structureUnavailable) return structureUnavailable;
    if (!document || !selectedNodeIds.length) return false;
    const initial = selectedNodeIds.flatMap((id) => { const path = pathForNodeId(document, id); return path ? [{ id, path }] : []; });
    const parentIdOf = (source: PageDocument, path: NodePath) => path.length > 1 ? nodeAt(source, path.slice(0, -1)) : null;
    const parentIds = new Set(initial.map(({ path }) => { const parent = parentIdOf(document, path); return parent?.type === "element" ? parent.id : null; }));
    if (parentIds.size !== 1) return "複数の要素を同じ親の中で選んでから並べ替えてください。";
    const parentId = [...parentIds][0] ?? null, selected = new Set(selectedNodeIds);
    const ordered = [...initial].sort((left, right) => {
      const count = Math.min(left.path.length, right.path.length);
      for (let at = 0; at < count; at++) if (left.path[at] !== right.path[at]) return delta < 0 ? left.path[at]! - right.path[at]! : right.path[at]! - left.path[at]!;
      return 0;
    });
    let simulated = document;
    const operations: EditorOperation[] = [];
    try {
      for (const { id } of ordered) {
        const path = pathForNodeId(simulated, id); if (!path) continue;
        const siblings = path.length === 1 ? simulated.body : (nodeAt(simulated, path.slice(0, -1)) as Extract<PageNode, { type: "element" }>).children;
        const index = path.at(-1)! + delta, neighbor = siblings[index];
        if (!neighbor || neighbor.type !== "text" && selected.has(neighbor.id)) continue;
        const operation: EditorOperation = { type: "move", path, parentId, index };
        simulated = editDocument(simulated, operation, blocks, masterId ? [] : session?.locks ?? [], libraryPresent, activeSiteStyles);
        operations.push(operation);
      }
    } catch (error) { return message(error); }
    if (operations.length > PAGE_OPERATION_LIMIT) return `一度に操作できる要素は${PAGE_OPERATION_LIMIT}件までです。選択数を減らしてください。`;
    return operations.length ? apply(operations) ?? true : false;
  }
  function applyAsset(asset: LibraryAsset, action: AssetAction): string | undefined {
    if (action === "pick" && picker?.purpose === "siteOgImage") { const problem = chooseSiteCover(siteSettings, asset); if (!problem) setPicker(null); return problem; }
    const current = currentDocument();
    if (!current || editBlocked) return "処理が完了してから配置してください。";
    if (targetMode && action !== "pick" && action !== "replace") return "共通デザインは原文側で編集してください。";
    if (action === "replace" && cmsImage) return "CMSの画像は項目から変更してください。";
    if (action === "replace" && rowPhoto || action === "background" && rowBackground) return "選択した行の画像欄から変更してください。";
    if (hasInput) return "入力を確定するか取り消してから配置してください。";
    const target = action === "pick" ? (picker?.purpose === "siteOgImage" ? null : picker) : action === "insert" ? { purpose: "insert" as const, selection } : selection && (action === "replace" ? { purpose: "image" as const, path: selection } : { purpose: "background" as const, path: selection, breakpoint: tier });
    if (!target) return "配置先の要素を選択してください。";
    try {
      const placement = assetPlacement(current, asset, target), operation = placement.operation;
      const error = operation.type === "background" ? writeBackground(operation.path, operation.asset) : apply(operation);
      if (error) return error;
      setPicker(null); if (placement.notice) setNotice(placement.notice);
      if (placement.select) { setSelection(placement.select); setElementTab(defaultElementTab(placement.select)); setInspector("element"); setDraft(null); }
      return undefined;
    } catch (error) { return message(error); }
  }
  function applyLocalizationAsset(asset: LibraryAsset): string | undefined {
    const context = localization.context, unit = context?.collection.units.find((entry) => entry.unitId === localizationAssetUnit);
    if (!context || !unit || unit.kind !== "asset") return "翻訳する画像の欄を確認できません。";
    if (unit.field === "meta.ogImage.src") {
      const problem = socialImageProblem(asset);
      if (problem) return problem;
    }
    const entry = context.overlay.entries.find((item) => item.unitId === unit.unitId);
    void runLocalizationCommand({ action: "set-value", target: context.target, unitId: unit.unitId, value: { kind: "asset", asset: { provider: asset.provider, id: asset.id } },
      sourceFingerprint: unit.sourceFingerprint, expectedEntryVersion: entry?.version ?? 0, expectedSourceVersion: context.sourceVersion, expectedVersion: context.version, expectedOverlayVersion: context.overlay.version });
    setLocalizationAssetUnit(null); return undefined;
  }
  const selectedMovePaths = document ? selectedNodeIds.flatMap((id) => { const path = pathForNodeId(document, id); return path ? [path] : []; }) : [];
  const selectedMoveParents = document ? new Set(selectedMovePaths.map((path) => { const parent = path.length > 1 ? nodeAt(document, path.slice(0, -1)) : null; return parent?.type === "element" ? parent.id : null; })) : new Set<string | null>();
  const selectedMoveIndices = new Set(selectedMoveParents.size === 1 ? selectedMovePaths.map((path) => path.at(-1)!) : []);
  const selectedMoveParent = selectedMoveParents.size === 1 ? [...selectedMoveParents][0] : null;
  const selectedMoveParentPath = document && selectedMoveParent ? pathForNodeId(document, selectedMoveParent) : null;
  const selectedMoveSiblings = document && selectedMoveParentPath ? nodeAt(document, selectedMoveParentPath) : undefined;
  const selectedMoveCount = selectedMoveSiblings?.type === "element" ? selectedMoveSiblings.children.length : document?.body.length ?? 0;
  const canMoveUp = selectedMoveParents.size === 1 && [...selectedMoveIndices].some((index) => index > 0 && !selectedMoveIndices.has(index - 1));
  const canMoveDown = selectedMoveParents.size === 1 && [...selectedMoveIndices].some((index) => index < selectedMoveCount - 1 && !selectedMoveIndices.has(index + 1));
  const palette = builderDefinition.insertions;
  const categoryPalette = palette.filter((item) => (item.category ?? "basic") === addCategory);
  const paletteGroups = [...new Set(categoryPalette.map((item) => item.group))];
  const insertionCategories: readonly { id: InsertionCategory; label: string; ariaLabel: string }[] = [
    { id: "basic", label: "Basic", ariaLabel: "基本要素" }, { id: "parts", label: "Parts", ariaLabel: "パーツ" }, { id: "sections", label: "Sections", ariaLabel: "セクション" }
  ];
  const chooseInsertionCategoryByKey = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? insertionCategories.length - 1
      : (index + (event.key === "ArrowRight" ? 1 : -1) + insertionCategories.length) % insertionCategories.length;
    const next = insertionCategories[nextIndex];
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex]?.focus();
    if (next) setAddCategory(next.id);
  };
  const availableBlocks = Object.entries(blocks).filter(([key]) => !insertableBlocks || insertableBlocks.includes(key));
  const startDrag = (event: React.DragEvent<HTMLElement>, item: DragItem) => {
    if (contentOnly || !document || hasInput || editBlocked || targetMode) { event.preventDefault(); return; }
    dragItem.current = item.kind === "node" ? { ...item, copy: event.altKey } : item; event.dataTransfer.effectAllowed = item.kind === "node" ? "copyMove" : item.kind === "row" ? "move" : "copy";
    event.dataTransfer.setData("text/plain", item.kind === "palette" ? item.type : item.kind === "cms" ? item.collection.id : item.id);
  };
  async function runLocalizationCommand(command: import("./editor-types.js").EditorLocalizationCommand): Promise<EditorLocalizationCommandOutcome> {
    const current = sessionRef.current, context = localization.context;
    const activeManual = command.action === "set-value" && manualInputPending && localizationManual?.unitId === command.unitId && sameTarget(localizationManual.target, command.target);
    if (!adapter.localization || !current || current.readOnly || !context || !sameTarget(context.target, current.target) || dirty || libraryDirty || pageInputPending || manualInputPending && !activeManual || action.current) return "failed";
    const controller = new AbortController(); action.current = controller; setBusy("翻訳状態を更新中"); setNotice("");
    try {
      const result = await adapter.localization.command(command, controller.signal);
      if (controller.signal.aborted) return "failed";
      if (result.status === "conflict") { setNotice("翻訳状態が競合しました（409）。編集内容は保持されています。最新状態を読み込んで再試行してください。"); localization.reloadAll(); return "conflict"; }
      if (result.status !== "applied") throw new Error("invalid localization command result");
      if (!result.version || result.version === context.version) throw new Error("version must advance");
      localization.reloadPage(); localization.reloadSite();
      if (command.action === "adopt-candidate" || command.action === "set-value") {
        pageSessionCache.current.invalidateLatest(current.target);
        await load(current.target, { preserveView: true });
      }
      setNotice(command.action === "request-translation" ? "翻訳を依頼しました。" : command.action === "adopt-candidate" ? "翻訳案を採用しました。" : command.action === "set-value" ? "訳文を直しました。" : "翻訳状態を更新しました。");
      return "applied";
    } catch { if (!controller.signal.aborted) setNotice("翻訳状態を更新できませんでした。入力は保持されています。再試行してください。"); return "failed"; }
    finally { if (!controller.signal.aborted) setBusy(""); action.current = null; }
  }
  async function requestSiteTranslation() {
    const currentSite = localization.site;
    if (!adapter.localization?.requestSiteTranslation || !currentSite || dirty || libraryDirty || hasInput || action.current) return;
    const targetLocale = currentSite.config.enabledLocales.find((locale) => locale !== currentSite.config.sourceLocale); if (!targetLocale) return;
    const controller = new AbortController(); action.current = controller; setBusy("サイト翻訳を依頼中"); setNotice("");
    try {
      const result = await adapter.localization.requestSiteTranslation({ siteId: currentSite.config.siteId, targetLocale, expectedVersion: currentSite.version }, controller.signal);
      if (controller.signal.aborted) return;
      if (result.status === "conflict") { setNotice("サイトの翻訳状態が競合しました（409）。最新状態を読み込んで再試行してください。"); localization.reloadSite(); return; }
      if (result.status !== "applied") throw new Error("invalid localization command result");
      if (!result.version || result.version === currentSite.version) throw new Error("version must advance");
      localization.reloadSite(); localization.reloadPage(); setNotice("サイト全体の翻訳を依頼しました。");
    } catch { if (!controller.signal.aborted) setNotice("サイト全体の翻訳を依頼できませんでした。再試行してください。"); }
    finally { if (!controller.signal.aborted) setBusy(""); action.current = null; }
  }
  const selectLocale = (locale: LocalizationLocale) => {
    const current = sessionRef.current, currentSite = localization.site; if (!current || !currentSite) return;
    if (locale === selectedLocale) return;
    // 訳文のCASは保存済みの原文＋部品versionに結び付く。未保存の部品を表示用sourceとして持ち込まない。
    if (libraryDirty) { setNotice("コンポーネントの変更を保存してから言語を切り替えてください。"); return; }
    const sourcePage = pages.find((page) => page.siteId === current.target.siteId && page.pageId === current.target.pageId);
    const targetLocale = locale === currentSite.config.sourceLocale ? sourcePage?.locale ?? documentLocaleFor(currentSite.config, locale) : documentLocaleFor(currentSite.config, locale);
    requestNavigation({ type: "page", target: { siteId: current.target.siteId, pageId: current.target.pageId, locale: targetLocale } });
  };
  const panelLocale = selectedLocale ?? localization.site?.config.sourceLocale;
  const translationSourceLocale = localization.site?.config.sourceLocale;
  const translationTargetLocale = translationSourceLocale === "ja" ? "en" : "ja";
  const translationStatusByPage: ReadonlyMap<string, PageTranslationStatus> | undefined = localization.site && panelLocale === translationSourceLocale
    ? new Map(localization.site.pages.flatMap((entry) => {
      const state = entry.locales[translationTargetLocale]?.state;
      const status: PageTranslationStatus | undefined = state === "review-needed" ? "source-newer"
        : state === "reviewed" ? "available" : state === "missing" || state === "translating" || state === "failed" ? "untranslated" : undefined;
      return status ? [[entry.pageId, status] as const] : [];
    })) : undefined;
  const panelPages: readonly EditorPage[] = localization.site && panelLocale ? localization.site.pages.map(({ locales, ...page }) => {
    const sourcePage = pages.find((entry) => entry.siteId === page.siteId && entry.pageId === page.pageId);
    const kind = page.kind ?? sourcePage?.kind;
    return {
      ...sourcePage, ...page, ...(kind ? { kind } : {}),
      locale: panelLocale === localization.site!.config.sourceLocale ? sourcePage?.locale ?? documentLocaleFor(localization.site!.config, panelLocale) : documentLocaleFor(localization.site!.config, panelLocale),
      ...(locales[panelLocale]?.published === undefined ? {} : { published: locales[panelLocale]!.published })
    };
  }) : pages;
  const site = sites.find((site) => site.id === siteId), page = session ? panelPages.find((page) => sameTarget(page, session.target)) ?? pages.find((page) => sameTarget(page, session.target)) : undefined;
  const siteComponents = panelPages.filter((page) => page.kind === "shared"), regularPages = panelPages.filter((page) => page.kind !== "shared");
  const isSiteComponent = !masterId && page?.kind === "shared";
  const contentModeAvailable = !!session && !!document && !masterId && !isSiteComponent && !targetMode && !historyMode;
  function setContentOnly(enabled: boolean) {
    const current = sessionRef.current;
    if (!current || hasInput || enabled && (editBlocked || !contentModeAvailable)) return;
    setContentMode(enabled ? { target: targetKeyOf(current.target), undo: current.history.past.at(-1), redo: current.history.future[0] } : undefined);
    if (enabled) {
      setPanel("content"); setLeftPanelOpen(true); setRightPanelOpen(true);
      setLayerMenu(null); setGroupChange(null);
      setSlotChoice(null); setRichTextChoice(null);
      select(selection);
    }
  }
  const photos = useMemo(() => document && !masterId && !targetMode && !isSiteComponent ? contentPhotos(document, session?.cmsBindings) : [],
    [document, masterId, targetMode, isSiteComponent, session?.cmsBindings]);
  const visiblePhotos = useMemo(() => photos.filter(({ title, alt, list }) =>
    [title, alt, list?.rowText ?? ""].some((value) => value.toLocaleLowerCase().includes(contentQuery))), [photos, contentQuery]);
  const showPhotos = contentKind === "photos" && photos.length > 0;
  const contentSearchLabel = photos.length ? "文章・写真を検索" : "文章を検索";
  const siteComponentBack = regularPages.find((page) => page.siteId === siteComponentReturn?.siteId && page.pageId === siteComponentReturn?.pageId) ?? regularPages[0];
  const pageOperations = !!adapter.changePageNow || !!adapter.preparePageChange && !!adapter.applyPageChange, unsaved = dirty || hasInput;
  const pageOperationsDisabled = siteWorkBlocked || unsaved || blocked || !!navigation || !site || historyMode || targetMode || !!session?.readOnly;
  const startPageChange = (start: PageChangeStart) => { if (pageOperations && !pageOperationsDisabled && (!adapter.pageChangeActions || adapter.pageChangeActions.includes(start.action))) setPageChange(start); };
  const releaseSetAvailable = !!adapter.prepareRelease && !!adapter.prepareReleaseSet && !!adapter.releaseSet && !!adapter.releaseSetStatus;
  const releaseSetDisabled = siteWorkBlocked || unsaved || blocked || !!navigation || !site || historyMode || targetMode || !!masterId || libraryDirty || siteSettings.dirty || siteSettings.busy || !localizationReady || !!session?.readOnly;
  const startReleaseSet = (selected: readonly EditorPage[]) => {
    if (releaseSetAvailable && !releaseSetDisabled && selected.length >= 2) setReleaseSetPages(selected.map((page) => structuredClone(page)));
  };
  const releaseSetCompleted = (selected: readonly EditorPage[]) => {
    void (async () => {
      const current = sessionRef.current?.target, listed = await reloadPages();
      if (current && selected.some((candidate) => sameTarget(candidate, current))) await load(current, { preserveView: true });
      if (!listed) setNotice("公開結果は記録されましたが、ページ一覧を再読込できませんでした。");
    })();
  };
  const status = saveStatus({ busy, hasInput, problem, dirty: pendingChanges, online, autosave: autosaveActive, savedAt, loaded: !!session });
  const recoveryStale = !!recoveryState.offer && !!session && recoveryState.offer.baseVersion !== session.version;
  const pageRecovery = session && !session.readOnly ? recoveryState.offer : null;
  const recoveredLibrary = libraryRecovery.offer;
  const saveControls = <SaveStatus {...status} detail={saveFailure?.detail} retry={() => void save()} compare={() => setConflictView((value) => value + 1)} reload={() => void reloadLibrary()}
    retryDisabled={siteWorkBlocked || blocked || hasInput || historyMode || !localizationReady || !online} compareDisabled={targetMode || !!busy || hasInput || historyMode || !localizationReady}
    reloadDisabled={!library || siteWorkBlocked || blocked || hasInput || historyMode || targetMode || !localizationReady} />;
  const recoveryControls = !contentOnly && (pageRecovery || recoveredLibrary && libraryMerge) && <div className="e-recovery-feedback">
    {recoveredLibrary && libraryMerge && <LibraryRecoveryBanner offer={recoveredLibrary} merge={libraryMerge} disabled={libraryBlocked || libraryDirty || hasInput || !!masterId} restore={restoreLibrary} discard={libraryRecovery.discard}
      error={recoveryFailure?.offer === recoveredLibrary ? recoveryFailure.detail : undefined} />}
    {pageRecovery && <RecoveryBanner offer={pageRecovery} stale={recoveryStale} disabled={!localizationReady || historyMode || (blocked && busy !== "保存中") || !!masterId} compare={() => setRecoveryCompare(true)}
      restore={() => { if (recoveryStale) setRecoveryCompare(true); else void restoreRecovered(); }} discard={recoveryState.discard} error={recoveryFailure?.offer === pageRecovery ? recoveryFailure.detail : undefined} />}
  </div>;
  const failedPageTitle = pageLoadFailure && pages.find((candidate) => sameTarget(candidate, pageLoadFailure.target))?.title;
  const viewed = versions.viewing?.entry, viewedRelease = viewed && (viewed.kind === "publish" || viewed.kind === "rollback")
    && session?.releases.some((release) => release.revision === viewed.revision) ? viewed.revision : undefined;
  const activeHistory = masterId ? library?.history : session?.history;
  // 「公開」は確認なしで反映するので、押す前に対象のページと言語をボタンの近くに出す（#678）。
  const publishTargetPage = session && !targetMode && !masterId && !isSiteComponent ? pages.find((entry) => sameTarget(entry, session.target)) : undefined;
  const publishTarget = publishTargetPage && session ? `公開の対象: ${publishTargetPage.title || "無題のページ"}（${localeName(session.target.locale)}${publishTargetPage.path ? `・${publishTargetPage.path}` : ""}）` : undefined;
  // サイトの公開は保存済みの下書きを出すので、保存が終わるまで待つ。読み取り専用（権限・ロック）のときは、その理由で止める。
  const sitePublishHold = session?.readOnly?.reason ?? (pendingChanges || hasInput || siteSettings.dirty || siteSettings.busy || busy === "保存中"
    ? "保存が終わってから公開してください。" : undefined);
  const publishHold = siteSettings.dirty || siteSettings.busy ? "サイト設定を保存してから公開を確認してください。" : libraryDirty ? "コンポーネントの変更を保存してから公開を確認してください。" : masterId ? "ページに戻ってから公開を確認してください。" : session?.hasSavedDraft === false ? "文字や画像を編集し、下書きを保存してから公開・復元を確認してください。" : undefined;
  const rawSelected = document && selection ? nodeAt(document, selection) : undefined;
  const rawSelectedOwner = document && rawSelected?.type === "text" && selection && selection.length > 1 ? nodeAt(document, selection.slice(0, -1)) : rawSelected;
  const rawSelectedId = rawSelectedOwner && rawSelectedOwner.type !== "text" ? rawSelectedOwner.id : undefined;
  const cmsSelectedId = rawSelectedId && cmsCanvas
    ? [...cmsCanvas.origins].find(([, templateId]) => templateId === rawSelectedId)?.[0] : undefined;
  const selectingListLayout = node?.type === "element" && node.itemList && elementTab === "box";
  const canvasSelectedNodeId = (selectingListLayout ? rawSelectedId : selectedCanvasNode) ?? cmsSelectedId ?? rawSelectedId;
  const selectedListOrigin = selectedCanvasNode ? staticOrigins.get(selectedCanvasNode) : undefined;
  const rowImage = node?.type === "element" && node.id === selectedListOrigin?.templateNodeId ? itemListImage(selectedListOrigin) : undefined;
  const rowText = !targetMode && node?.type === "element" && node.id === selectedListOrigin?.templateNodeId ? itemListText(selectedListOrigin) : undefined;
  const canvasToggles = useCanvasToggles({ target: documentKey, rendered: historyMode ? undefined : renderedCanvas, selectedId: selectedCanvasNode ?? cmsSelectedId ?? rawSelectedId,
    repeated: (id) => staticOrigins.has(id) || !!cmsCanvas?.origins.has(id) });
  const rowImageValue = rowImage?.row.values[rowImage.field.id];
  const rowPhoto = rowImage?.field.kind === "image" ? rowImage : undefined;
  const individualPhoto = rowPhoto && rowImageValue && typeof rowImageValue === "object" && "alt" in rowImageValue ? rowImageValue : undefined;
  const rowBackground = !rowPhoto ? rowImage : undefined;
  const rowImageLock = rowImage && itemListCellLock(rowImage);
  const cmsImage = selectedCanvasNode ? cmsCanvas?.images?.get(selectedCanvasNode) : undefined;
  const cmsImageHref = cmsImage && session ? cmsAdapter?.itemHref?.(session.target, cmsImage) : undefined;
  const photoNode = node?.type === "element" && node.tag === "img" ? node : undefined;
  const rowPreview = photoNode && individualPhoto ? {
    ...photoNode,
    asset: "asset" in individualPhoto ? individualPhoto.asset : undefined,
    attrs: { ...(photoNode.attrs ?? {}), src: "src" in individualPhoto ? individualPhoto.src : undefined, alt: individualPhoto.alt },
  } as ElementNode : photoNode;
  const selectedBackground = node && node.type !== "text" ? nodeDeclarationsAt(node, shownTier.start) : undefined;
  const rowBackgroundValue = rowBackground && (rowImageValue === "none" || rowImageValue && typeof rowImageValue === "object" && "asset" in rowImageValue)
    ? rowImageValue : undefined;
  const backgroundDeclarations: StyleDeclarations | undefined = rowBackgroundValue === undefined ? selectedBackground
    : { ...selectedBackground, backgroundImage: rowBackgroundValue };
  let templateList: { node: ElementNode; path: NodePath } | undefined;
  if (document && selection && inspector === "element" && !multiSelection) {
    for (let depth = selection.length - 1; depth > 0; depth--) {
      const path = selection.slice(0, depth), ancestor = nodeAt(document, path);
      if (ancestor.type === "element" && ancestor.itemList) {
        templateList = { node: ancestor, path };
        break;
      }
    }
  }
  const selectedRow = (() => {
    const list = templateList, items = list?.node.itemList;
    if (!list || !items || contentOnly || selection?.length !== list.path.length + 1) return undefined;
    const rowId = selectedListOrigin?.listId === list.node.id ? selectedListOrigin.rowId : items.rows[0]?.id;
    const index = items.rows.findIndex(({ id }) => id === rowId);
    return rowId && index >= 0 ? { list: list.node, path: list.path, rowId, index } : undefined;
  })();
  function changeRow(row: { list: ElementNode; path: NodePath; rowId: string }, change: ItemListRowChange): string | true {
    const lock = document ? lockReason(document, row.path, "itemList", locks) : undefined;
    const problem = lock ? `データ連動値は変更できません。${lock}` : itemListRowProblem(row.list, row.rowId, change);
    if (problem) return problem;
    const next = changeItemListRow(row.list.itemList!, row.rowId, change, `row-${globalThis.crypto.randomUUID()}`);
    const error = apply({ type: "itemList", path: row.path, value: next.itemList });
    if (error) return error;
    if (!next.rowId) { select(row.path); return true; }
    const template = row.list.children[0], id = template?.type === "element" ? projectedId(row.list.id, next.rowId, template.id) : undefined;
    if (id) { if (selectedRow?.list.id === row.list.id) setSelectedCanvasNode(id); setCanvasReveal({ target: documentKey, id }); }
    return true;
  }
  const textTagsForSelection = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "a", "li", "strong", "em", "small", "blockquote", "figcaption", "time"]);
  const textCapable = (item: PageNode) => item.type === "component" || item.type === "instance" || item.type === "element" && (textTagsForSelection.has(item.tag) || item.children.some((child) => child.type === "text" && !!child.text.trim()));
  const cmsAvailable = !!cmsAdapter && bindings !== undefined && !!document && !contentOnly && !masterId && !targetMode && !isSiteComponent && !historyMode;
  const cmsSelectedList = cmsAvailable && inspector === "element" && !multiSelection && !slotName && !richTextPart && node?.type === "element"
    ? bindings?.lists.find(({ templateNodeId }) => templateNodeId === node.id) : undefined;
  const cmsDataList = elementTab === "data" ? cmsSelectedList : undefined;
  const cmsListStatus = cmsDataList && savedCmsCollections.has(cmsDataList.collectionId) && cmsAdapter?.readListCanvas
    ? projectCmsList === undefined ? "loading" : !cmsCanvas ? "error" : cmsSelectedId ? undefined : "empty"
    : undefined;
  const cmsDetailVisible = cmsAvailable && inspector === "page" && (!!bindings?.detail || !!page?.path && page.path !== "/");
  const cmsDetailOpen = cmsDetailVisible && cmsDetailKey === documentKey;
  const cmsCollectionsVisible = visiblePanel === "connect" && !!cmsAdapter && !connectedAssetsVisible;
  const cmsCatalog = useCmsCatalog(cmsAdapter, canvasTarget, cmsAvailable && !preview
    && (cmsCollectionsVisible && leftPanelOpen || rightPanelOpen && (!!cmsDataList || cmsDetailOpen)));
  function insertCmsList(collection: CmsCollection, place: Pick<DropPlace, "parentId" | "index"> = { parentId: null, index: document?.body.length ?? 0 }) {
    const current = sessionRef.current;
    if (!cmsAvailable || !current || current.cmsBindings === undefined || editBlocked || hasInput) return;
    const saved = current.cmsBindings ?? { schemaVersion: 1 as const, ...current.target, lists: [] };
    if (saved.lists.length >= 12) return;
    const root = "cms-template-" + globalThis.crypto.randomUUID(), title = root + "-title";
    const issue = apply({ type: "add", ...place, node: { type: "element", id: root, tag: "article", children: [
      { type: "element", id: title, tag: "h2", children: [{ type: "text", text: "項目タイトル" }] }
    ] } }, { ...saved, lists: [...saved.lists, { templateNodeId: root, collectionId: collection.id, limit: 6,
      fields: [{ nodeId: title, fieldId: collection.titleField, target: "text" }] }] });
    if (issue) { setNotice(issue); return; }
    selectId(root);
    setElementTab("box");
    setRightPanelOpen(true);
    setCanvasReveal({ target: documentKey, id: root });
  }
  const tabsForSelectedNode = inspectorTabsFor(node).map((tab) => tab.value === "settings" && node?.type === "component" && blocks[node.block]?.settingsLabel
    ? { ...tab, label: blocks[node.block]!.settingsLabel! } : tab);
  const activeInspectorTabs = contentOnly
    ? tabsForSelectedNode.filter(({ value }) => value === "text" || value === "data" || value === "image" && node?.type === "element" && node.tag !== "video")
    : multiSelection
    ? [...(selectedTargets.every(({ node: item }) => textCapable(item)) ? [{ value: "text" as const, label: "テキスト" }] : []), { value: "box" as const, label: "ボックス" }]
    : cmsSelectedList ? itemListInspectorTabs
    : selectedRow ? [...tabsForSelectedNode, { value: "data" as const, label: "データ" }]
    : richTextNode && richTextPart ? inspectorTabsFor(richTextPartNode(richTextNode, richTextPart)) : tabsForSelectedNode;
  const selectedHtmlId = node?.type === "element" && typeof node.attrs?.id === "string" ? node.attrs.id : undefined;
  const selectedInForm = !!selection && entries.some(({ node: item, path }) => item.type === "element" && item.tag === "form"
    && path.length < selection.length && path.every((index, depth) => selection[depth] === index));
  const associatedLabel = selectedHtmlId ? labelsByHtmlFor.get(selectedHtmlId) : undefined;
  const formItems = useMemo(() => document && node?.type === "element" && node.tag === "form" ? walkNodes({ ...document, body: [node] }).flatMap(({ node: item }) =>
    item.type === "element" && ["input", "textarea", "select", "fieldset"].includes(item.tag) && item.attrs?.type !== "submit"
      ? [{ id: item.id, label: String(item.attrs?.name ?? elementTypeLabel[item.tag]) }] : []) : [], [document, node]);
  const choiceText = node?.type === "element" && node.tag === "select" ? node.children.flatMap((child) => child.type === "element" && child.tag === "option" && child.children[0]?.type === "text" ? [child.children[0].text] : []).join("\n")
    : node?.type === "element" && node.tag === "fieldset" ? node.children.flatMap((child) => child.type === "element" && child.tag === "label" && child.children[0]?.type === "text" ? [child.children[0].text] : []).join("\n") : "";
  const loopInteraction = node?.type === "element" && node.interaction?.type === "loop-box" ? node.interaction : undefined;
  const loopDirectionLock = reason("style.base.flexDirection") ?? (tiers.length > 1 ? reason("style.responsive") : undefined);
  const loopDirection = (() => {
    if (node?.type !== "element" || node.interaction?.type !== "loop-box") return "row";
    let value = node.style?.base?.flexDirection;
    const maximum = tier === "base" ? 0 : tier;
    for (const entry of node.style?.responsive ?? []) if (entry.minWidth <= maximum && entry.declarations.flexDirection !== undefined) value = entry.declarations.flexDirection;
    return ["row", "row-reverse", "column", "column-reverse"].includes(String(value)) ? String(value) : "row";
  })();
  // 左上の文脈: サイト / 開いているもの（ページ・コンポーネント）と、そのパスか種類。常に現在地が分かるようにする。
  const contextSite = site?.name ?? "サイト", contextTitle = masterComponent?.name ?? page?.title ?? session?.history.present.title ?? "ページ編集";
  const contextDetail = masterComponent ? "コンポーネント本体" : isSiteComponent ? "サイト全体のコンポーネント" : page?.path ?? (page?.kind === "template" ? "テンプレート" : "");
  const related = page?.alternatePage;
  const alternatePage = related && session && pages.find((entry) => entry.kind !== "shared" && entry.siteId === session.target.siteId
    && entry.pageId === related.pageId && entry.locale === related.locale && entry.locale !== session.target.locale);
  const recentPages = session ? (recentTargets[session.target.siteId] ?? []).flatMap((target) => {
    const entry = !sameTarget(target, session.target) && !(alternatePage && sameTarget(target, alternatePage))
      && pages.find((candidate) => sameTarget(candidate, target) && candidate.kind !== "shared");
    return entry ? [entry] : [];
  }).slice(0, 5) : [];
  const pageSwitcher = session && !masterId && !isSiteComponent ? <PageSwitcher site={contextSite} title={contextTitle}
    path={contextDetail} locale={session.target.locale}
    {...(alternatePage ? { alternate: alternatePage } : {})} recent={recentPages} disabled={blocked}
    navigate={(target) => requestNavigation({ type: "page", target })}
    openPages={() => { if (versions.open) versions.close(); setPicker(null); setPanel("pages"); setLeftPanelOpen(true); }} /> : undefined;
  const localizationError = localization.supported && !localizationReady && (localization.siteState === "error" || localization.pageState === "error")
    ? "言語設定または翻訳状態を確認できません。編集内容を保持したまま停止しています。再試行してください。" : "";
  const blankAddUnavailable = addType === "embed-blank" && !blankEmbedReady;
  const dialogShortcutReason = "ダイアログを閉じてから操作してください。";
  const shortcutUnavailable = otherModal ? dialogShortcutReason
    : preview ? "プレビューを閉じてから操作してください。"
      : historyMode ? "版の表示を閉じてから操作してください。"
        : hasInput ? "入力を適用するか取り消してから操作してください。"
          : blocked ? "処理が完了してから操作してください。"
            : !localizationReady ? "言語設定と翻訳状態を読み込んでから操作してください。"
              : documentReadOnly?.reason ?? (!document ? "ページを読み込んでから操作してください。" : undefined);
  const paletteUnavailable = otherModal || commandPaletteOpen ? dialogShortcutReason
    : preview || historyMode || blocked || !localizationReady || !document
      ? shortcutUnavailable ?? "ページを読み込んでから操作してください。" : undefined;
  const styleWorkReason = siteWorkBlocked ? "サイト共通スタイルの編集を完了してから操作してください。" : undefined;
  const structureLock = document && locks.length ? selectedTargets.map(({ node, path }) => {
    const subtreeIds = new Set(walkNodes({ ...document, body: [node] }).flatMap(({ node: child }) => child.type === "text" ? [] : [child.id]));
    return lockReason(document, path, "children", locks) ?? locks.find(({ nodeId }) => subtreeIds.has(nodeId))?.reason;
  }).find(Boolean) : undefined;
  const structureUnavailable = shortcutUnavailable ?? styleWorkReason ?? (contentOnly ? contentModeDesignMessage : undefined) ?? (targetMode ? "共通デザインは原文側で編集してください。" : undefined)
    ?? (!selection ? "要素を選択してから操作してください。" : undefined) ?? (structureLock ? `データ連動値は変更できません。${structureLock}` : undefined);
  const undoUnavailable = shortcutUnavailable ?? styleWorkReason ?? (crossesContentHistory("undo") ? contentModeDesignMessage : undefined) ?? (!activeHistory?.past.length ? "元に戻せる操作がありません。" : undefined);
  const redoUnavailable = shortcutUnavailable ?? styleWorkReason ?? (crossesContentHistory("redo") ? contentModeDesignMessage : undefined) ?? (!activeHistory?.future.length ? "やり直せる操作がありません。" : undefined);
  function changeScale(value: WorkspaceScale): boolean {
    if (scaleMode === value) return false;
    setScaleMode(value);
    setNotice("");
    return true;
  }
  function stepScale(direction: "in" | "out"): boolean {
    const value = direction === "in" ? workspaceScales.find((step) => step > canvasScale) : [...workspaceScales].reverse().find((step) => step < canvasScale);
    return value === undefined ? false : changeScale(value);
  }
  function chooseByShortcut(path: NodePath | null, event?: KeyboardEvent): boolean | string {
    if (masterId && libraryBlocked) return styleWorkReason ?? "処理が完了してから選択を変えてください。";
    const id = select(path);
    let revealId = id;
    const projected = selectedCanvasNode ?? cmsSelectedId;
    if (id && projected && cmsCanvas?.origins.has(projected) && renderedCanvas) {
      const renderedPath = pathForNodeId(renderedCanvas, projected);
      const parent = renderedPath && renderedPath.length > 1 ? nodeAt(renderedCanvas, renderedPath.slice(0, -1)) : undefined;
      const current = renderedPath ? nodeAt(renderedCanvas, renderedPath) : undefined;
      const related = [parent, ...(current?.type === "element" ? current.children : [])].find((candidate) =>
        candidate && candidate.type !== "text" && cmsCanvas.origins.get(candidate.id) === id);
      if (related && related.type !== "text") { setSelectedCanvasNode(related.id); revealId = related.id; }
    } else if (id && templateList && selectedListOrigin) {
      const card = itemListCard(templateList.node, selectedListOrigin.rowId, id);
      if (card) { setSelectedCanvasNode(card); revealId = card; }
    }
    const list = itemListReturn.current;
    if (id && list?.target === documentKey && list.listId === id) {
      setElementTab(list.tab);
      itemListReturn.current = null;
    }
    if (revealId && asElement(event?.target ?? null)?.closest(".e-layer-list")) setCanvasReveal({ target: documentKey, id: revealId });
    if (id !== undefined) setNotice("");
    return id !== undefined;
  }
  const moveUpUnavailable = structureUnavailable ?? (!canMoveUp ? "同じ親の中で上に移動できる要素を選択してください。" : undefined);
  const moveDownUnavailable = structureUnavailable ?? (!canMoveDown ? "同じ親の中で下に移動できる要素を選択してください。" : undefined);
  const cardListPath = node?.type === "element" && node.tag === "li" && selection && selection.length > 1 ? selection.slice(0, -1) : undefined;
  const cardListNode = cardListPath && document ? nodeAt(document, cardListPath) : undefined;
  const listNode = cardListNode?.type === "element" && isItemListConversionTarget(cardListNode) ? cardListNode : node;
  const listPath = listNode === cardListNode && cardListPath ? cardListPath : selection;
  const itemListConversionUnavailable = (enabled: boolean): string | undefined => {
    const common = structureUnavailable ?? (multiSelection ? "カードまたは静的リストを1つだけ選択してください。" : undefined)
      ?? (listNode?.type !== "element" ? "カードまたは静的リストを選択してください。" : undefined);
    if (common || listNode?.type !== "element") return common;
    if (enabled && listPath && document && listPath.length > 1) {
      const parent = nodeAt(document, listPath.slice(0, -1));
      if (parent.type === "element" && parent.interaction?.type === "carousel" && parent.interaction.binding.slideIds.includes(listNode.id)) {
        return "カルーセルの一部だけは静的リストに変換できません。データ付きカルーセルは共通スライドと2〜64行のデータで設定してください。";
      }
    }
    try { convertItemListNode(listNode, enabled); return undefined; }
    catch (error) { return message(error); }
  };
  const runItemListConversion = (enabled: boolean): boolean | string => {
    if (!listPath) return "カードまたは静的リストを選択してください。";
    const result = apply({ type: "itemListConversion", path: listPath, enabled });
    if (result) return result;
    if (listPath !== selection) select(listPath);
    setElementTab(enabled ? "data" : "box");
    return true;
  };
  const selectedStructure = { hasTarget: !!selection, unavailable: structureUnavailable };
  // 静的リストの行を選んでいるときは、共通のひな形ではなくその行を複製・削除・移動する。
  const rowCommand = (change: ItemListRowChange): ShortcutCommand | undefined => selectedRow && !targetMode ? {
    hasTarget: true, unavailable: structureUnavailable ?? itemListRowProblem(selectedRow.list, selectedRow.rowId, change), run: () => changeRow(selectedRow, change)
  } : undefined;
  /** ひな形を1つに保つため、行そのものにはできない操作の理由。 */
  const rowBlocked = (reason: string) => ({ ...selectedStructure, unavailable: structureUnavailable ?? (selectedRow ? reason : undefined) });
  const commands: Record<ShortcutAction, ShortcutCommand> = {
    undo: { unavailable: undoUnavailable, hasTarget: !!activeHistory?.past.length, run: () => travel("undo") },
    redo: { unavailable: redoUnavailable, hasTarget: !!activeHistory?.future.length, run: () => travel("redo") },
    remove: rowCommand({ type: "remove" }) ?? { ...selectedStructure, run: () => bulkStructural("remove") },
    duplicate: rowCommand({ type: "duplicate" }) ?? { ...selectedStructure, run: () => bulkStructural("duplicate") },
    moveUp: rowCommand({ type: "move", to: (selectedRow?.index ?? 0) - 1 }) ?? { ...selectedStructure, unavailable: moveUpUnavailable, run: () => moveBy(-1) },
    moveDown: rowCommand({ type: "move", to: (selectedRow?.index ?? 0) + 1 }) ?? { ...selectedStructure, unavailable: moveDownUnavailable, run: () => moveBy(1) },
    wrap: { ...rowBlocked("リストの行は囲めません。行の中の要素を選んでください。"), run: () => chooseGroupChange("wrap") },
    unwrap: { ...selectedStructure, run: () => chooseGroupChange("unwrap") },
    itemListEnable: { unavailable: itemListConversionUnavailable(true), run: () => runItemListConversion(true) },
    itemListDisable: { unavailable: itemListConversionUnavailable(false), run: () => runItemListConversion(false) },
    copy: { run: () => copySelection() },
    cut: { ...rowBlocked("リストの行はカットできません。「上へ移動」「下へ移動」か「削除」を使ってください。"), run: () => cutSelection() },
    paste: { ...rowBlocked("リストの行の隣には貼り付けられません。「内側に貼り付け」を使ってください。"), run: () => startPaste(false) },
    pasteInside: { ...selectedStructure, run: () => startPaste(true) },
    parent: { run: (event) => {
      if (!selection) return false;
      // 行の文字を直接選んだときはリストの同じ行へ戻る。カードを開いて選んだときは 1 つ外側へ戻る。
      const openedCard = itemListReturn.current?.target === documentKey && itemListReturn.current.listId === templateList?.node.id;
      if (templateList && (rowImage || rowText && !openedCard || contentOnly || selection.length === templateList.path.length + 1)) return returnToItemList(templateList.node, templateList.path, event);
      return chooseByShortcut(selection.length > 1 ? selection.slice(0, -1) : null, event);
    } },
    child: { run: (event) => {
      const children = node?.type === "element" ? node.children : node ? [] : document?.body;
      if (selection && !multiSelection && !contentOnly && !targetMode && node?.type === "element" && node.itemList) {
        return openItemListDesign(node, selection, selectedListOrigin?.listId === node.id ? selectedListOrigin.rowId : undefined);
      }
      if (rowText && selectedCanvasNode) return styleWorkReason ?? startTextEdit.current?.(selectedCanvasNode) ?? false;
      const index = children?.findIndex((child) => child.type !== "text") ?? -1;
      if (selection && cmsSelectedList) return openCmsListItem(selection, cmsSelectedList.templateNodeId, index, event);
      if (node && isDirectlyEditable(node)) return styleWorkReason ?? startTextEdit.current?.(node.id) ?? false;
      return index >= 0 && chooseByShortcut([...(selection ?? []), index], event);
    } },
    zoomIn: { unavailable: shortcutUnavailable, run: () => stepScale("in") },
    zoomOut: { unavailable: shortcutUnavailable, run: () => stepScale("out") },
    zoomReset: { unavailable: shortcutUnavailable, run: () => changeScale(1) },
    palette: { unavailable: paletteUnavailable, run: () => { setCommandPaletteOpen(true); return true; } },
    help: { run: () => { setShortcutsOpen(true); return true; } },
  };
  shortcutListener.current = (event, inCanvas) => dispatchEditorShortcut(event, inCanvas, (action) => action === "palette" ? paletteUnavailable : commandPaletteOpen ? dialogShortcutReason : shortcutUnavailable, commands, setNotice);
  return <EditorWorkspace preview={preview} leftOpen={leftPanelOpen} rightOpen={rightPanelOpen} rootRef={workspace} setBody={(element) => { if (element) element.inert = modal; }} chrome={<><style dangerouslySetInnerHTML={{ __html: workspaceCss + editorCss + pagesCss + styleEditorCss + historyCss + localizationEditorCss }} />
    {assets && <style dangerouslySetInnerHTML={{ __html: assetEditorCss }} />}
    {notice && <div className="e-notice" role="alert">{notice}</div>}
    {session?.readOnly && <div className="e-readonly" role="status"><div><strong>{isSiteComponent ? "コンポーネント（読み取り専用）" : targetMode ? "この言語（読み取り専用）" : "原文（読み取り専用）"}</strong><span>{session.readOnly.reason}</span></div>{session.readOnly.editUrl && <a className="e-small" href={session.readOnly.editUrl} {...(/^https:\/\//iu.test(session.readOnly.editUrl) ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{session.readOnly.editLabel ?? (targetMode ? "原文の編集画面を開く" : "編集画面を開く")}</a>}</div>}
    {session?.englishPublication && <EnglishPublicationBanner publication={session.englishPublication} busy={englishPublicationBusy}
      {...(adapter.englishPublication ? { refresh: () => void updateEnglishPublication("refresh") } : {})}
      {...(adapter.englishPublication && session.englishPublication.retryable && session.englishPublication.state !== "initial-release-required" ? { retry: () => void updateEnglishPublication("retry") } : {})} />}
    {components && libraryFailed && <div className="e-notice" role="alert">再利用コンポーネントを読み込めませんでした。配置済みのページは表示できない場合があります。</div>}
    {localizationError && <div className="e-localization-gate" role="alert"><span>{localizationError}</span><button type="button" className="e-small" onClick={localization.reloadAll}>再試行</button></div>}</>} left={<aside className="e-rail e-left" aria-label="サイト・ページ・レイヤー" hidden={preview}>
      <nav className="e-tools" aria-label="編集ツール" onKeyDown={moveRailFocus}><PanelToggle side="left" open={leftPanelOpen} onClick={() => setLeftPanelOpen((value) => !value)} />{!contentOnly && tools.map(([key, name]) => { const common = targetMode && ["add", "styles"].includes(key); return <button key={key} type="button" aria-label={name} aria-pressed={visiblePanel === key && leftPanelOpen} title={common ? "共通デザインは原文側で編集" : name} disabled={common} onClick={() => { if (["assets", "upload", "stock", "connect"].includes(key)) setAssetPanelMounted(true); if (versions.open) versions.close(); setPicker(null); setPanel(key); setLeftPanelOpen(true); }}><ToolGlyph tool={key} /><small className="e-vh">{name}</small></button>; })}
        {!contentOnly && versions.supported && <button type="button" aria-label="履歴" aria-pressed={panel === "history" && leftPanelOpen && versions.open} title="履歴" disabled={!session || !!masterId || targetMode} onClick={() => { setPicker(null); setLeftPanelOpen(true); if (panel === "history" && versions.open) { versions.close(); setPanel("pages"); } else { setPanel("history"); if (!versions.open) versions.toggle(); } }}><WorkspaceIcon name="history" /><small className="e-vh">履歴</small></button>}
        <button type="button" aria-label="文章" aria-pressed={visiblePanel === "content" && leftPanelOpen} title="文章" disabled={!document || !localizationReady} onClick={() => { if (versions.open) versions.close(); setPicker(null); setPanel("content"); setLeftPanelOpen(true); }}><ToolGlyph tool="content" /><small className="e-vh">コンテンツ編集</small></button>
      </nav>
      <div className="e-left-column"><div className="e-project-context" title={`${contextSite} / ${contextTitle}${contextDetail ? ` · ${contextDetail}` : ""}`}>
        <details className="e-project-menu" onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false;
        }} onKeyDown={(event) => {
          if (event.key !== "Escape" || !event.currentTarget.open) return;
          event.preventDefault(); event.stopPropagation();
          event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus();
        }}>
          <summary aria-label="サイトメニュー" title="サイトメニュー"><WorkspaceIcon name="more" /></summary>
          <div className="e-menu">{toolbarStart}
            <button type="button" aria-label={paletteShortcut.label} aria-keyshortcuts="Meta+k Control+k" title={paletteUnavailable ?? paletteShortcut.keyLabel} disabled={!!paletteUnavailable}
              onClick={(event) => { const menu = event.currentTarget.closest("details"); if (menu) { menu.open = false; menu.querySelector("summary")?.focus(); } commands.palette.run(); }}>{paletteShortcut.label}</button>
          </div>
        </details>
        {pageSwitcher ?? <><strong className="e-crumb"><span className="e-crumb-site">{contextSite}</span><span className="e-crumb-sep" aria-hidden="true">/</span><span className="e-crumb-page">{contextTitle}</span></strong><span className="e-crumb-path">{contextDetail}</span></>}</div>
      <div className="e-panel">
        <section hidden={visiblePanel !== "add"} aria-label="要素を追加"><div className="e-panel-head"><h2>追加</h2><p>クリックで追加、ドラッグで配置</p></div>
          {targetMode && <p className="e-help">共通デザインは原文側で編集してください。</p>}
          <div className="e-add-tabs" role="tablist" aria-label="追加カテゴリ">{insertionCategories.map((category, index) => <button type="button" role="tab" id={`e-add-tab-${category.id}`} aria-label={category.ariaLabel} aria-selected={addCategory === category.id} aria-controls="e-add-panel" tabIndex={addCategory === category.id ? 0 : -1} key={category.id} onClick={() => setAddCategory(category.id)} onKeyDown={(event) => chooseInsertionCategoryByKey(event, index)}>{category.label}</button>)}</div>
          <div className="e-add-category" data-category={addCategory} role="tabpanel" id="e-add-panel" aria-labelledby={`e-add-tab-${addCategory}`}>{paletteGroups.map((group) => <div className="e-palette-group" key={group}><h3>{group}</h3><div className="e-palette">{categoryPalette.filter((item) => item.group === group && !(item.id === "embed-blank" && !blankEmbedReady)).map((item) => { const blankUnavailable = item.id === "embed-blank" && !blankEmbedReady; return <button type="button" className="e-preset-card" key={item.id} title={blankUnavailable ? "ホストで承認済みの Blank 埋め込みが接続されていません。" : item.description} draggable={!!document && !editBlocked && !hasInput && !targetMode && !blankUnavailable} onDragStart={(event) => startDrag(event, { kind: "palette", type: item.id })} onDragEnd={() => { dragItem.current = null; }} onClick={() => add(item.id)} disabled={!document || editBlocked || hasInput || targetMode || blankUnavailable}><span className="e-preset-preview" data-category={item.category ?? "basic"} data-preset={item.id} aria-hidden="true"><i /><i /><i /></span><span className="e-preset-label"><i aria-hidden="true">{item.glyph ?? "+"}</i>{item.label}</span>{blankUnavailable && <small>未接続</small>}</button>; })}</div></div>)}</div>
          <details><summary>追加する場所</summary><label className="e-field"><span>追加・移動先</span><select aria-label="追加・移動先" value={parentId} disabled={editBlocked || hasInput || targetMode} onChange={(event) => setParentId(event.target.value)}>{!masterId && <option value="">ページ直下</option>}{entries.filter(({ node }) => node.type === "element" && !["img", "source", "video", "br", "hr"].includes(node.tag) && !node.icon && !node.embed).map(({ node, path }) => node.type === "element" && <option key={node.id} value={node.id}>{destinationLabel(node, path, blocks, names)}</option>)}</select></label>
            <label className="e-field"><span>追加する要素</span><select aria-label="追加する要素" value={addType === "p" ? "text" : addType} onChange={(event) => setAddType(event.target.value)} disabled={editBlocked || targetMode}>
              {palette.filter((item) => !(item.id === "embed-blank" && !blankEmbedReady)).map((item) => { const blankUnavailable = item.id === "embed-blank" && !blankEmbedReady; return <option key={item.id} value={item.id} disabled={blankUnavailable}>{item.label}{blankUnavailable ? "（未接続）" : ""}</option>; })}{availableBlocks.map(([key, block]) => <option key={key} value={`block:${key}`}>{block.label ?? key}</option>)}</select></label>
            {blankAddUnavailable && <small className="e-help" role="status">ホストで承認済みの Blank 埋め込みが接続されていないため追加できません。</small>}
            <button onClick={() => add()} title={blankAddUnavailable ? "ホストで承認済みの Blank 埋め込みが接続されていません。" : undefined} disabled={!document || editBlocked || hasInput || targetMode || blankAddUnavailable}>要素を追加</button></details>
        </section>
        <section hidden={visiblePanel !== "pages"} aria-label="ページ一覧">
          <PagePanel pages={panelPages} current={session?.target} disabled={blocked} operations={pageOperations} pathEditable={adapter.pagePathEditable ?? true} {...(adapter.pageChangeActions ? { actions: adapter.pageChangeActions } : {})} operationsDisabled={pageOperationsDisabled} unsaved={unsaved}
            {...(translationStatusByPage ? { translationStatusByPage, translationSourceLabel: translationSourceLocale === "ja" ? "日本語" : "English", translationTargetLabel: translationTargetLocale === "en" ? "英語" : "日本語" } : {})}
            {...(releaseSetAvailable ? { releaseSet: startReleaseSet, releaseSetDisabled: releaseSetDisabled || unsaved } : {})}
            select={(target) => { if (!session || !sameTarget(session.target, target)) requestNavigation({ type: "page", target }); }} start={startPageChange}>
            {sites.length > 1 && <select className="e-site-select" aria-label="編集するサイト" value={siteId} disabled={blocked} onChange={(event) => requestNavigation({ type: "site", id: event.target.value })}>{sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select>}
            {localization.site && adapter.localization?.requestSiteTranslation && <button type="button" className="e-small" disabled={blocked || unsaved || libraryDirty || localization.site.job?.state === "queued" || localization.site.job?.state === "running"} onClick={() => void requestSiteTranslation()}>{localization.site.job?.state === "failed" ? "サイト全体の翻訳を再試行" : "サイト全体を翻訳"}</button>}
            {localization.site?.job && localization.site.job.state !== "idle" && <p className={`e-help${localization.site.job.state === "failed" ? " e-problem" : ""}`} role={localization.site.job.state === "failed" ? "alert" : "status"}>{localization.site.job.state === "queued" ? "サイト全体の翻訳を待機中です。" : localization.site.job.state === "running" ? "サイト全体を翻訳中です。" : `サイト全体の翻訳に失敗しました。${localization.site.job.message ? ` ${localization.site.job.message}` : ""}`}</p>}
            {localization.site?.job && ["queued", "running", "failed"].includes(localization.site.job.state) && <button type="button" className="e-small" disabled={blocked || unsaved} onClick={localization.reloadAll}>翻訳状況を更新</button>}
            {localization.supported && !localization.site && !localization.siteBusy && <button type="button" className="e-small" onClick={localization.reloadAll}>言語設定を再読込</button>}
          </PagePanel>
        </section>
        <section className="e-layer-panel" hidden={visiblePanel !== "layers"} aria-label="レイヤー一覧"><div className="e-panel-head"><h2>レイヤー</h2><p>ドラッグで並べ替え。右クリックで複製・削除など</p></div>
          {document && <LayerTreePanel key={documentKey} document={document} labels={layerLabels} rootLabel={masterId ? "コンポーネント本体" : isSiteComponent ? "コンポーネント" : "ページ全体"} selectedId={selectedId && layerIdOf(selectedId)} selectedIds={selectedNodeIds.map(layerIdOf)}
            selectionVersion={layerSelectionVersion} active={visiblePanel === "layers" && leftPanelOpen && !preview} hiddenAtWidth={width}
            canRename={(entry) => !!canNameNode && !editBlocked && !hasInput && !lockReason(document, entry.path, "name", locks)}
            rename={(id, value) => {
              const source = currentDocument(), path = source ? pathForNodeId(source, staticOrigins.get(id)?.templateNodeId ?? id) : null;
              return path ? apply({ type: "name", path, value }) : "名前を変更する要素が見つかりません。";
            }}
            disabled={masterId ? libraryBlocked : pageOperationalBlocked} draggable={!editBlocked && !hasInput && !targetMode}
            className={(entry) => `${layerDrop?.id === entry.id ? ` drop-${layerDrop.position}` : ""}${hiddenAt(entry.node, width) ? " is-hidden-here" : ""}`}
            trailing={(entry) => hiddenAt(entry.node, width) ? <small className="e-layer-hidden">この幅で非表示</small>
              : cmsAvailable && bindings?.lists.some(({ templateNodeId }) => templateNodeId === entry.id) ? <small className="e-layer-hidden">CMS リスト</small>
              : layerAnchor(entry) ? <small className="e-layer-anchor">#{layerAnchor(entry)}</small> : null}
            select={(id, mode, rangeIds) => { if (id) selectLayer(id, mode, rangeIds); else select(null); }}
            contextMenu={(event: ReactMouseEvent<HTMLElement>) => setLayerMenu({ x: event.clientX, y: event.clientY, returnTo: event.currentTarget })}
            dragStart={(event, id) => {
              const origin = staticOrigins.get(id), source = origin?.templateNodeId ?? id, path = document && pathForNodeId(document, source);
              if (origin && path && isItemListRow(document, path)) startDrag(event, { kind: "row", id, listId: origin.listId, rowId: origin.rowId });
              else startDrag(event, { kind: "node", id: source, ids: selectedNodeIds.includes(source) ? selectedNodeIds : [source] });
            }} dragEnd={() => { dragItem.current = null; setLayerDrop(null); }}
            dragOver={(event, id) => {
              const item = dragItem.current; if (!item) return;
              const place = item.kind === "row" ? rowDrop(event, id, item) : layerPlace(event, staticOrigins.get(id)?.templateNodeId ?? id);
              if (!place) { setLayerDrop(null); return; }
              event.preventDefault(); event.dataTransfer.dropEffect = item.kind === "row" || item.kind === "node" && !copyDrag(item, event.altKey) ? "move" : "copy"; setLayerDrop({ id, position: place.position });
            }}
            drop={(event, id) => {
              const item = dragItem.current; if (!item) return;
              if (item.kind === "row") {
                const place = rowDrop(event, id, item);
                if (place) { event.preventDefault(); moveRow(item, place.index); }
              } else {
                const place = layerPlace(event, staticOrigins.get(id)?.templateNodeId ?? id);
                if (place) { event.preventDefault(); dropAt(item.kind === "node" && copyDrag(item, event.altKey) ? { ...item, copy: true } : item, place); }
              }
              dragItem.current = null; setLayerDrop(null);
            }} />}
        </section>
        <section hidden={visiblePanel !== "content"} aria-label="コンテンツ編集"><div className="e-panel-head"><h2>コンテンツ編集</h2></div>
          {!contentOnly && contentModeAvailable && <button type="button" className="e-small" disabled={editBlocked || hasInput} onClick={() => setContentOnly(true)}>内容だけ編集</button>}
          <label className="e-field"><span>{contentSearchLabel}</span><input type="search" value={contentSearch} onChange={(event) => setContentSearch(event.target.value)} /></label>
          {!!photos.length && <div className="e-content-filters" role="group" aria-label="表示する内容">
            <button type="button" className="e-small" aria-pressed={!showPhotos} onClick={() => setContentKind("text")}>文章 <small>{visibleContentRows.length}</small></button>
            <button type="button" className="e-small" aria-pressed={showPhotos} onClick={() => setContentKind("photos")}>写真 <small>{visiblePhotos.length}</small></button>
          </div>}
          {showPhotos ? <>
            <ul className="e-content-list e-content-photos">{visiblePhotos.map(({ key, node: photo, path, title, alt, number, asset: reference, src: url, list }) => {
              const asset = reference ? resolvedAsset(resolvedAssets.map, reference) : undefined;
              const src = asset?.variants?.[0]?.src ?? asset?.src ?? url;
              const projected = list ? itemListCard(photo, list.rowId, list.templateNodeId) : undefined;
              return <li key={key}><button type="button" aria-current={(projected ? selectedCanvasNode === projected : selectedId === photo.id) || undefined} disabled={pageOperationalBlocked || hasInput}
                onClick={() => {
                  if (projected) {
                    selectCanvas(null, projected);
                    setCanvasReveal({ target: documentKey, id: projected });
                  } else {
                    const id = select(path);
                    if (id) setCanvasReveal({ target: documentKey, id });
                  }
                }}>
                <span className="e-content-photo-thumb">{src && <img src={src} alt="" loading="lazy" />}</span>
                <span className="e-content-photo-title"><small>写真 {number}{list ? ` · ${list.field}` : title && title !== alt ? ` · ${title}` : ""}</small><span>{alt || title || "画像"}</span></span>
              </button></li>;
            })}</ul>
            {!visiblePhotos.length && <p className="e-help">該当する写真が見つかりません。</p>}
          </> : <>
            {!photos.length && <p className="e-help">{visibleContentRows.length} / {contentRows.length} 件の文章</p>}
            <ul className="e-content-list">{visibleContentRows.map(({ id, path, tag, value }) => <li key={id}><button type="button" aria-current={selectedId === id || undefined} disabled={(masterId ? libraryBlocked : pageOperationalBlocked) || hasInput} onClick={() => select(path)}>
              <small>{elementTypeLabel[tag] ?? tag}</small><span>{value.length > 120 ? value.slice(0, 120) + "…" : value}</span></button></li>)}</ul>
            {!visibleContentRows.length && <p className="e-help">{contentRows.length ? "該当する文章が見つかりません。" : "編集できる文章はありません。"}</p>}
          </>}
        </section>
        <section hidden={visiblePanel !== "styles"} aria-label="共通スタイル"><div className="e-panel-head"><h2>スタイル</h2><p>共通カラーとテキストスタイル</p></div>{targetMode ? <p className="e-help">共通デザインは原文側で編集してください。</p> : document ? <SharedStyleLibrary siteDisabled={blocked || historyMode || libraryDirty || !localizationReady} editingComponent={!!masterId} adapter={adapter} pages={pages} blocks={blocks} components={libraryPresent} state={siteSettings} pageDirty={dirty || pageInputPending || manualInputPending} sitePending={sitePending} rawDocument={rawDocument!} migrate={(next, styles) => { const current = sessionRef.current; if (!current || editBlocked) return "ページを編集できません。"; try { const parsed = editDocument(current.history.present, { type: "restore", document: next }, blocks, current.locks, libraryPresent, styles); if (JSON.stringify(styles) === JSON.stringify(parseSiteStyles(siteSettings.settings ?? {}))) { replace({ ...current, operationQueue: fallbackOperations(current.operationQueue), history: commitHistory(current.history, parsed) }); setStyleMigration(null); setNotice("保存済みのサイト共通定義へ移行しました。ページの下書きを保存してください。"); return undefined; } const error = siteSettings.editStyles(styles); if (error) return error; setStyleMigration({ target: current.target, source: fingerprint(current.history.present), document: next, styles }); return undefined; } catch (error) { return message(error); } }} document={document} selection={selection} apply={applyStyle} select={select} disabled={editBlocked} breakpoints={breakpoints} breakpoint={tier} paintStyle={(property, value) => selection ? writeStyle(selection, { [property]: value }) : "要素を選択してください。"} preview={previewOperation} pending={pending} fieldKey={`${fieldEpoch}-library`} nodeLabel={(node) => label(node, blocks, names)} /> : <p className="e-help">ページを読み込むと、共通カラーとテキストスタイルを編集できます。</p>}</section>
        {visiblePanel === "connect" && cmsAdapter && <section aria-label="接続">
          <div className="e-panel-head"><h2>接続</h2></div>
          <InspectorTabs tabs={[{ value: "collections", label: "CMS" }, ...(hasAssetConnections ? [{ value: "assets" as const, label: "CMS 素材" }] : [])]}
            active={connectionTab} onChange={setConnectionTab} idPrefix="e-connect" label="接続の種類" />
          {cmsCollectionsVisible && <div className="e-inspector-content" role="tabpanel" id="e-connect-panel" aria-labelledby="e-connect-tab-collections">
            {cmsAvailable ? <CmsCatalogContent state={cmsCatalog}>{({ schema }) => schema.collections.length === 0
              ? <p className="e-help">追加できるCMSコレクションはありません。</p>
              : <><p className="e-help">{(bindings?.lists.length ?? 0) >= 12 ? "このページにはCMSリストを12件まで追加できます。" : "クリックで追加・ドラッグで配置"}</p>
                <div className="e-cms-collections">{schema.collections.map((collection) => <button key={collection.id} type="button"
                  disabled={editBlocked || hasInput || (bindings?.lists.length ?? 0) >= 12} onClick={() => insertCmsList(collection)}
                  draggable onDragStart={(event) => startDrag(event, { kind: "cms", collection })} onDragEnd={() => { dragItem.current = null; setLayerDrop(null); }}>{collection.label}</button>)}</div></>}
            </CmsCatalogContent> : <p className="e-help">原文のページを開くとCMSリストを追加できます。</p>}
          </div>}
        </section>}
        {(assetPanelVisible || assetPanelMounted) && <section hidden={!assetPanelVisible} aria-label={assetPanelLabel}
          {...(connectedAssetsVisible && cmsAdapter ? { id: "e-connect-panel", role: "tabpanel", "aria-labelledby": "e-connect-tab-assets" } : {})}>{assets && session ? <AssetLibraryPanel key={session.target.siteId} adapter={assets} siteId={session.target.siteId} providerEpoch={assetProviderEpoch} active={assetPanelVisible} mode={picker || localizationAssetUnit ? "pick" : "library"} panelLabel={assetPanelLabel} pickKind={picker?.purpose === "video" || picker?.purpose === "replace" && picker.kind === "video" ? "video" : "image"} {...(picker || localizationAssetUnit || !assetPanelKind ? {} : { providerKind: assetPanelKind })} pickTitle={localizationAssetUnit === "page.meta.ogImage.src" ? "ソーシャルカバーを選ぶ" : localizationAssetUnit ? "コンポーネント・訳文の画像を選ぶ" : picker?.purpose === "video" ? "動画を選ぶ" : picker?.purpose === "background" ? "背景画像を選ぶ" : picker?.purpose === "replace" ? `置き換える${picker.kind === "video" ? "動画" : "画像"}を選ぶ` : picker?.purpose === "ogImage" || picker?.purpose === "siteOgImage" ? "ソーシャルカバーを選ぶ" : picker?.purpose === "favicon" ? "ファビコンを選ぶ" : "画像を選ぶ"} localUsage={localUsage}
          actions={{ replace: !localizationAssetUnit && !cmsImage && !rowPhoto && node?.type === "element" && node.tag === "img", background: !contentOnly && !slotName && !localizationAssetUnit && !rowBackground && !targetMode && (node?.type === "component" || node?.type === "instance" || node?.type === "element" && !["img", "source", "video", "br", "hr"].includes(node.tag) && !node.icon && !node.embed), insert: !contentOnly && !localizationAssetUnit && !targetMode && !!document }}
          disabledReason={editBlocked ? "処理が完了してから配置してください。" : hasInput ? "入力を確定するか取り消してから配置してください。" : undefined} onApply={(asset, action) => localizationAssetUnit ? applyLocalizationAsset(asset) : applyAsset(asset, action)} onClose={() => { setPicker(null); setLocalizationAssetUnit(null); }} onReplaceUsages={(asset) => setPicker({ purpose: "replace", from: { provider: asset.provider, id: asset.id }, kind: asset.kind === "video" ? "video" : "image" })} />
          : assetPanelVisible ? <><div className="e-panel-head"><h2>アセット</h2><p>画像の選択と差し替え</p></div><p className="e-help">現在は画像を追加し、右側の「画像 URL」で指定できます。</p><button type="button" onClick={() => add("img")} disabled={!document || editBlocked || hasInput}>画像を追加</button></> : null}</section>}
        <section hidden={visiblePanel !== "components"} aria-label="コンポーネント"><div className="e-panel-head"><h2>コンポーネント</h2><p>サイト全体と再利用</p></div>
          <ComponentPanel library={targetMode ? undefined : libraryPresent} librarySupported={!targetMode && !!components} failed={libraryFailed} visible={visiblePanel === "components" && !preview} siteStyles={siteStylesReady ? activeSiteStyles : undefined} blocks={canvasBlocks} editing={masterId} usage={usageSummary} usageLoading={usage === undefined}
            siteComponents={siteComponents} current={masterId ? undefined : session?.target} navigationDisabled={blocked} editSiteComponent={(selected) => { if (page?.kind !== "shared" && session) setSiteComponentReturn(session.target); if (masterId && session && sameTarget(session.target, selected)) leaveComponent(); else if (!session || !sameTarget(session.target, selected)) requestNavigation({ type: "page", target: selected }); }}
            insertableBlocks={insertableBlocks} canPlace={!targetMode && !!document && !editBlocked && !hasInput} disabled={libraryBlocked || hasInput} place={(id) => add(`instance:${id}`)}
            drag={(event, id) => startDrag(event, { kind: "palette", type: `instance:${id}` })} dragEnd={() => { dragItem.current = null; }} edit={(id) => openComponent(id)}
            rename={(id) => setComponentDialog({ type: "rename", componentId: id })} duplicate={(id) => reportProblem(updateLibrary((library) => duplicateComponent(library, id, blocks).library))}
            remove={(id) => setComponentDialog({ type: "remove", componentId: id })} />
          {!targetMode && <><h3>業務ブロック</h3>{availableBlocks.length ? <div className="e-palette">{availableBlocks.map(([key, block]) => <button type="button" key={key} draggable={!!document && !editBlocked && !hasInput} onDragStart={(event) => startDrag(event, { kind: "palette", type: `block:${key}` })} onDragEnd={() => { dragItem.current = null; }} onClick={() => add(`block:${key}`)} disabled={!document || editBlocked || hasInput}><span aria-hidden="true">◇</span>{block.label ?? key}</button>)}</div> : <p className="e-help">業務ブロックはまだありません。</p>}</>}</section>
        {versions.supported && versions.open && <section className="e-history-panel" hidden={visiblePanel !== "history"} aria-label="履歴"><VersionPanel history={versions} status={status.text} snapshotBlock={!session || busy ? "" : session.readOnly ? session.readOnly.reason : dirty || hasInput ? "スナップショットは保存済みの状態にだけ作成できます。" : historyMode ? "版の表示を閉じてから作成できます。" : undefined} /></section>}
          {targetMode ? <details className="e-history" hidden={visiblePanel !== "pages"}><summary>以前の言語全体版へ戻す</summary>{localePublication ? <><label className="e-field"><span>戻す言語全体版</span><select aria-label="戻す言語全体版" value={localeRollbackId} disabled={blocked || localeReleaseLoading || !!session?.readOnly} onChange={(event) => setLocaleRollbackId(event.target.value)}><option value="">版を選択</option>{localeRelease?.history.map((release) => <option key={release.releaseId} value={release.releaseId}>{release.label}（{release.pages}ページ）</option>)}</select></label>
          <button disabled={!localeRollbackId || !!session?.readOnly || dirty || libraryDirty || !!masterId || blocked || hasInput || historyMode || !localizationReady} onClick={() => void prepareLocaleRelease("rollback")}>言語全体の復元内容を確認</button>{session?.readOnly?.reason && <small className="e-help">{session.readOnly.reason}</small>}</> : <small className="e-help">このサイトでは訳文の復元を利用できません。管理者に確認してください。</small>}</details>
          : publishControl ? null /* 版は「この版に戻す」で下書きに戻し、サイトの公開で出す。公開の取り消しはサイトの公開履歴から。 */
            : <details className="e-history" hidden={versions.supported ? visiblePanel !== "history" : visiblePanel !== "pages"}><summary>公開済みの版に戻す</summary><label className="e-field"><span>戻す版</span><select aria-label="戻す版" value={rollbackRevision} disabled={blocked || !!session?.readOnly} onChange={(event) => setRollbackRevision(event.target.value)}><option value="">版を選択</option>{session?.releases.map((release) => <option key={release.revision} value={release.revision}>{release.label}</option>)}</select></label><button disabled={siteSettings.dirty || siteSettings.busy || !rollbackRevision || !!session?.readOnly || session?.hasSavedDraft === false || dirty || libraryDirty || !!masterId || blocked || hasInput} onClick={() => void prepare("rollback")}>戻す内容を確認</button><small className="e-help">{session?.readOnly?.reason ?? "未保存の変更がある間は実行できません。"}</small>{publishHold && <small className="e-help">{publishHold}</small>}</details>}
      </div></div>
    </aside>} canvas={<section className="e-canvas" aria-label="ライブプレビュー">{!preview && !leftPanelOpen && pageSwitcher && <div className="e-page-switcher-floating">{pageSwitcher}</div>}{preview && <div className="e-preview-actions">
        {toolbarAction?.({ target: session?.target ?? null, pagePath: page?.path ?? null })}
        <button type="button" className="e-preview-exit" onClick={() => { setCmsPreview(undefined); setPreview(false); }}>編集に戻る</button>
      </div>}{masterComponent && <ComponentBanner name={masterComponent.name} back={leaveComponent} />}{isSiteComponent && page && <SiteComponentBanner name={page.title} {...(siteComponentBack ? { back: () => requestNavigation({ type: "page", target: siteComponentBack }) } : {})} />}
      <CanvasViewportToolbar width={width} widthField={widthField} leftOpen={leftPanelOpen} rightOpen={rightPanelOpen} disabled={historyMode} presets={viewportPresets(breakpoints, basePreviewWidth, baseBreakpointLabel)}
        onWidthInput={(value) => { setWidthField(value); const parsed = Number(value); if (value !== "" && Number.isInteger(parsed) && parsed >= 320 && parsed <= 1920) setWidth(parsed); }}
        onWidthCommit={() => { const parsed = Number(widthField); const normalized = widthField.trim() && Number.isFinite(parsed) ? Math.max(320, Math.min(1920, Math.round(parsed))) : width; setWidth(normalized); setWidthField(String(normalized)); }}
        toggleLeft={() => setLeftPanelOpen((value) => !value)} toggleRight={() => setRightPanelOpen((value) => !value)}>
        <WorkspaceScaleSelect scale={scaleMode} fitPercent={Math.round(fitScale * 100)} disabled={!!shortcutUnavailable} onScale={changeScale} />
        {document && !preview && !historyMode && <span className="e-editing-width">編集対象 <strong>{editingWidthLabel(shownTier)}</strong></span>}
        {contentOnly ? <button type="button" className="e-small" disabled={hasInput} onClick={() => setContentOnly(false)}>デザイン編集に戻る</button>
          : <button type="button" className="e-small e-breakpoint-open" aria-haspopup="dialog" onClick={() => setBreakpointSettingsOpen(true)}>ブレイクポイント設定</button>}
        {resolvedAssets.failed && <button type="button" className="e-small" onClick={resolvedAssets.retry}>アセットを再読み込み</button>}
        {document && <button type="button" className="e-small e-motion-toggle" aria-label="アニメーションを再生" aria-pressed={motion || preview} disabled={preview} title={preview ? "プレビュー中はアニメーションを再生します" : "登場や状態の変化をアニメーションで再生します"}
          onClick={() => { setMotion((value) => !value); if (!motion) setReplay((value) => value + 1); }}>アニメーションを再生</button>}
      </CanvasViewportToolbar>
      {(!rightPanelOpen || preview) && (status.tone === "problem" || !preview && recoveryControls) && <div className="e-canvas-feedback">
        {status.tone === "problem" && <div className="e-inspector-actions">{saveControls}</div>}
        {!preview && recoveryControls}
      </div>}
      {pageLoadFailure && <section className={`e-load-failure${session ? "" : " is-empty"}`} aria-label="ページの読み込み">
        <div role="alert"><strong>{failedPageTitle ? `「${failedPageTitle}」を開けませんでした。` : "ページを開けませんでした。"}</strong>
          {pageLoadFailure.detail && <p>{pageLoadFailure.detail}</p>}</div>
        <div className="e-load-failure-actions">
          <button type="button" className="e-small" aria-label="ページの読み込みを再試行" disabled={blocked || modal} onClick={() => requestNavigation({ type: "page", target: pageLoadFailure.target })}>再試行</button>
          {session && <button type="button" className="e-small" onClick={() => setPageLoadFailure(null)}>閉じる</button>}
        </div>
      </section>}
      <div className="e-stage" ref={stageRef}><HistoryBar history={versions} restore={restoreRevision} {...(session?.readOnly ? { restoreBlocked: session.readOnly.reason } : {})}  rollbackHint={session?.readOnly ? session.readOnly.reason : session?.hasSavedDraft === false ? publishHold : dirty || libraryDirty || hasInput ? "未保存の変更を保存してから公開版を戻せます。" : blocked ? "処理が完了してから操作できます。" : undefined}
        rollback={publishControl || session?.readOnly || session?.hasSavedDraft === false || viewedRelease === undefined ? undefined : () => { versions.exit(); setRollbackRevision(String(viewedRelease)); void prepare("rollback", viewedRelease); }} />
{document && session && shown && renderedCanvas && localizationReady ? <div className="e-canvas-spacer" data-scale={canvasScale.toFixed(3)} data-viewport-height={canvasHeight} style={{ width: width * canvasScale, height: canvasHeight * canvasScale }}><div className="e-canvas-scaled" style={{ width, transform: `scale(${canvasScale})`, transformOrigin: "0 0" }}><Canvas pageKey={documentKey} document={shown} revealNode={canvasReveal?.target === documentKey ? canvasReveal : null} rendered={renderedCanvas} {...(canvasPresentation ? { presentation: canvasPresentation } : {})} origins={canvasOrigins} cmsOrigins={cmsCanvas?.origins} openInstance={openInstance} blocks={canvasBlocks} {...(externalFramePolicy ? { externalFramePolicy } : {})} {...(blankEmbeds ? { blankEmbeds } : {})} {...(xPostFrameUrl ? { xPostFrameUrl } : {})} width={width} height={canvasHeight} breakpoint={tier} selection={targetMode ? null : historyMode ? null : selection} {...(!historyMode && canvasSelectedNodeId ? { selectedNodeId: canvasSelectedNodeId } : {})} {...(!historyMode && selectedNodeIds.length > 1 ? { selectedNodeIds } : {})} slot={historyMode ? null : slotName} select={selectCanvas} hoverTarget={canvasHoverTarget} openListItem={openCanvasListItem} canEditNode={canEditCanvasNode} rowText={canvasRowText} editRowText={editCanvasRowText} toggles={canvasToggles} dragItem={dragItem} drop={dropAt} pending={pending} editText={editCanvasText} startTextEdit={startTextEdit} onShortcut={onShortcut} resize={(path, width, height) => ![width, height].every((value) => Number.isFinite(value) && value >= 1 && value <= 10000) ? "幅と高さは1〜10000pxで指定してください。" : writeStyle(path, { width: Math.round(width), height: Math.round(height) })}
        openContextMenu={setLayerMenu} spacing={{ allowed: spacingAllowed, commit: (path, property, value) => writeStyle(path, { [property]: value }) }}
        reportError={setNotice} editable={!editBlocked && !hasInput} structureEditable={!contentOnly && !editBlocked && !hasInput && !targetMode && !modal} locks={locks} preview={preview || historyMode} baseVersion={masterId && library ? library.version : session.version} {...(historyMode && versions.viewing ? { historyRevision: versions.viewing.entry } : {})} mode={historyMode ? "history" : preview ? "preview" : "edit"} {...(canvasPreview ? { previewComponent: canvasPreview } : {})} assets={resolvedAssets.map} replay={`${replay}-${preview}`} viewportHeight={canvasReferenceHeight} bottomInset={Math.ceil(stageSize.bottomInset / canvasScale)} siteOrigin={site?.domains[0]} onReady={measurePerformance && !blocked && !siteWorkBlocked ? finishCanvasMeasurement : undefined}
        presentationRuntime={(preview || motion) && !historyMode} motionCss={canvasCss(renderedCanvas, { forceState: !preview && !historyMode && styleState !== "normal" && node && node.type !== "text" ? { nodeId: node.id, state: styleState } : undefined, motion: (preview || motion) && !historyMode ? "play" : "paused" }) + carouselEditCss} /></div>{(["left", "right"] as const).map((side) => <ViewportEdgeHandle key={side} side={side} width={width} scale={canvasScale} disabled={historyMode} onWidthChange={(value) => { setWidth(value); setWidthField(String(value)); }} />)}</div> : !pageLoadFailure && <p className="e-empty">{localization.supported && !localizationReady ? "" : "サイトとページを選ぶと、ここにプレビューを表示します。"}</p>}</div></section>} right={<aside className="e-rail e-right" aria-label="インスペクタ" hidden={!rightPanelOpen || preview}>
      <div className="e-inspector-actions" role="toolbar" aria-label="編集操作">
      {!contentOnly && localization.site && selectedLocale && <LanguageSelector config={localization.site.config} locale={selectedLocale} disabled={blocked} select={selectLocale} />}
      {rightPanelOpen && !preview && saveControls}
      <button className="e-action-button" aria-label="元に戻す" title={undoUnavailable ?? "元に戻す"} onClick={() => travel("undo")} disabled={!!undoUnavailable}><WorkspaceIcon name="undo" /><span className="e-vh">元に戻す</span></button>
      <button className="e-action-button" aria-label="やり直す" title={redoUnavailable ?? "やり直す"} onClick={() => travel("redo")} disabled={!!redoUnavailable}><WorkspaceIcon name="redo" /><span className="e-vh">やり直す</span></button>
      <button className="e-action-button" aria-label="プレビュー" title="プレビュー" aria-pressed={false} onClick={() => setPreview(true)} disabled={!document || blocked || historyMode}><WorkspaceIcon name="preview" /><span className="e-vh">プレビュー</span></button>
      {autosaveMs === undefined && <button className="e-action-button e-save-button" aria-label="下書き保存" title="下書き保存" onClick={() => void save()} disabled={siteWorkBlocked || !pendingChanges || blocked || hasInput || historyMode || !localizationReady || !!session?.readOnly && !libraryDirty}><WorkspaceIcon name="save" /><span className="e-vh">下書き保存</span></button>}
      {targetMode ? localePublication ? <button className="e-primary" title={session?.readOnly?.reason ?? "この言語の全ページと共通内容をまとめて確認します"} onClick={() => void prepareLocaleRelease("publish")}
        disabled={siteSettings.dirty || siteSettings.busy || !localeRelease || localeReleaseLoading || !session || !!session.readOnly || dirty || libraryDirty || !!masterId || blocked || hasInput || historyMode || !localizationReady}>言語全体の公開確認</button>
        : <button className="e-primary" title="このサイトでは訳文の公開を利用できません。管理者に確認してください。" disabled>公開</button>
        : publishControl ? publishControl({ ...(sitePublishHold ? { hold: sitePublishHold } : {}), target: session?.target ?? null })
        : <button className="e-primary e-publish-button" aria-label="公開" aria-describedby={publishTarget ? "e-publish-target" : undefined} title={session?.readOnly?.reason ?? publishHold ?? "公開前に対象と差分を確認"} onClick={() => void prepare("publish")} disabled={siteSettings.dirty || siteSettings.busy || !session || !!session.readOnly || session.hasSavedDraft === false || dirty || libraryDirty || !!masterId || blocked || hasInput || historyMode || !localizationReady}>公開</button>}
      {publishTarget && !publishControl && <small className="e-publish-target" id="e-publish-target" title={publishTarget}>{publishTarget}</small>}
      {publishHold && !targetMode && !publishControl && <small className="e-hold">{publishHold}</small>}{targetMode && !localePublication && <small className="e-hold">このサイトでは訳文の公開を利用できません。管理者に確認してください。</small>}</div>
      {rightPanelOpen && !preview && recoveryControls}
      <div className="e-inspector-scroll"><>
      <div className="e-inspector-context"><strong>{inspector === "element" ? multiSelection ? `${selectedNodeIds.length} 個を選択` : node ? label(node, blocks, names) : "要素を選択" : inspector === "site" ? site?.name ?? "サイト" : inspector === "localization" ? "翻訳" : masterComponent?.name ?? page?.title ?? (masterId || isSiteComponent ? "コンポーネント" : "ページ")}</strong>
        {!contentOnly && inspector === "element" && !multiSelection && node && node.type !== "text" && <label><span className="e-vh">状態</span><select className="e-condition-select" aria-label="状態" title={`${styleState === "normal" ? "通常" : styleState === "hover" ? "ホバー中" : styleState === "focus" ? "フォーカス中" : "押している間"}の見た目を編集`} value={styleState} onChange={(event) => { setStyleState(event.target.value as StyleState); if (event.target.value !== "normal") setElementTab("transform"); }}><option value="normal">通常</option><option value="hover">ホバー</option><option value="focus">フォーカス</option><option value="active">押している間</option></select></label>}
        {!contentOnly && (siteSettingsInDashboard ? (targetMode && inspector !== "localization" &&
          <button type="button" className="e-small" onClick={() => requestInspector("localization")}>翻訳</button>)
          : <label><span className="e-vh">編集する対象</span><select aria-label="編集する対象" value={inspector} onChange={(event) => requestInspector(event.target.value as Inspector)}>
            <option value="element" disabled={!node}>要素</option><option value="page">{masterId || isSiteComponent ? "コンポーネント" : "ページ"}</option><option value="site">サイト</option>{targetMode && <option value="localization">翻訳</option>}
          </select></label>)}
        <PanelToggle side="right" open onClick={() => setRightPanelOpen(false)} />
      </div>
      {inspector === "element" && activeInspectorTabs.length > 0 && <InspectorTabs tabs={activeInspectorTabs} active={elementTab} disabled={!node} onChange={(value) => { setElementTab(value); if (value !== "transform") setStyleState("normal"); }} />}
      {inspector === "element" && multiSelection && node && node.type !== "text" && document && selection && <section className="e-inspector-content" id="e-inspector-panel" role="tabpanel" aria-labelledby={`e-inspector-tab-${elementTab}`} aria-label={`${activeInspectorTabs.find(({ value }) => value === elementTab)?.label ?? "共通"}設定`}>
        <StyleInspector key={`${pathKey}-multi`} document={document} node={node} path={selection} targets={selectedTargets} commonOnly saved={masterId ? savedMaster : session?.saved} blocks={blocks} tiers={tiers} tier={tier} tab={elementTab} origins={styleOrigins}
          width={width} setWidth={setWidth} apply={(operation) => Array.isArray(operation) && operation.length > PAGE_OPERATION_LIMIT ? `一度に変更できる要素は${PAGE_OPERATION_LIMIT}件までです。選択数を減らしてください。` : apply(operation)}
          preview={(operation) => { if (Array.isArray(operation) && operation.length > PAGE_OPERATION_LIMIT) { setNotice(`一度に変更できる要素は${PAGE_OPERATION_LIMIT}件までです。選択数を減らしてください。`); return; } previewOperation(operation); }}
          pending={pending} fieldKey={pathKey} disabled={editBlocked || targetMode} reason={reason} notify={setNotice} styleState={styleState} setStyleState={setStyleState} stateControl="external" />
      </section>}
      {inspector === "site" && <section className="e-inspector-content">{targetMode ? <p className="e-help">サイト設定は原文で編集します。</p> : <SiteSettingsPanel site={site} state={siteSettings} cover={assets ? { assets: resolvedAssets.map, failed: resolvedAssets.failed, pick: () => setPicker({ purpose: "siteOgImage" }) } : undefined} />}</section>}
      {inspector === "localization" && localization.context && document && <section className="e-inspector-content"><LocalizationPanel context={localization.context} document={document} disabled={blocked || !!session?.readOnly || dirty || libraryDirty || pageInputPending || !localizationReady} selectedUnit={selectedLocalizationUnit} run={runLocalizationCommand} refresh={localization.reloadAll} requestTranslation={adapter.localization?.requestPageTranslation !== false} manualBuffer={localizationManual} setManualBuffer={setLocalizationManual} pickAsset={(unit) => { setPicker(null); setLocalizationAssetUnit(unit.unitId); }} /></section>}
      {contentOnly && (inspector !== "element" || !activeInspectorTabs.length) && <p className="e-help">編集する文章や写真を選んでください。</p>}
      {!contentOnly && inspector === "page" && !masterComponent && !isSiteComponent && <section className="e-inspector-content">{document && <PageSettings document={document} page={page} site={site} settings={siteSettings} field={field} apply={apply} report={setNotice} disabled={editBlocked} targetMode={targetMode}
        cover={assets ? { assets: resolvedAssets.map, failed: resolvedAssets.failed, pick: () => setPicker({ purpose: "ogImage" }) } : undefined}
        faviconPick={assets?.publicThumbnailUrls ? () => setPicker({ purpose: "favicon" }) : undefined}

        operations={pageOperations} pathEditable={adapter.pagePathEditable ?? true} {...(adapter.pageChangeActions ? { actions: adapter.pageChangeActions } : {})} operationsDisabled={pageOperationsDisabled} unsaved={unsaved} start={startPageChange} />}</section>}
      {inspector === "page" && isSiteComponent && page && <SiteComponentSettings name={page.title} readOnly={session?.readOnly?.reason} />}
      {inspector === "page" && masterComponent && <ComponentSettings component={masterComponent} usage={usageSummary?.get(masterComponent.id)} usageLoading={usage === undefined} field={input} disabled={libraryBlocked || hasInput}
        rename={(name) => updateLibrary((library) => renameComponent(library, masterComponent.id, name, blocks))} setKind={(kind) => reportProblem(updateLibrary((library) => setComponentKind(library, masterComponent.id, kind, blocks)))}
        unpublish={(name) => reportProblem(updateLibrary((library) => setComponentProp(library, masterComponent.id, name, undefined, blocks)))} back={leaveComponent} />}
      {cmsAvailable && cmsAdapter && session && document && bindings !== undefined && <CmsBindingsPanel key={documentKey}
        adapter={cmsAdapter} target={session.target} document={document} version={session.version} saved={bindings} state={cmsCatalog}
        scope={cmsDataList ? { type: "list", id: cmsDataList.templateNodeId } : cmsDetailVisible ? { type: "detail" } : undefined}
        {...(page?.path === undefined ? {} : { path: page.path })} disabled={editBlocked || hasInput}
        listStatus={cmsListStatus}
        retryList={() => setCmsListRetry((value) => value + 1)}
        detailOpen={cmsDetailOpen} toggleDetail={(open) => setCmsDetailKey(open ? documentKey : "")}
        apply={(cmsBindings) => {
          const current = sessionRef.current;
          if (current && current.cmsBindings !== undefined) replace({ ...current, cmsBindings });
          if (cmsDataList && !cmsBindings?.lists.some(({ templateNodeId }) => templateNodeId === cmsDataList.templateNodeId)) setElementTab("box");
        }}
        show={(projected) => { setCmsPreview(projected); setPreview(true); }} />}
      {inspector === "element" && !multiSelection && !cmsDataList && (!contentOnly || activeInspectorTabs.some(({ value }) => value === elementTab)) && <section className="e-inspector-content" id="e-inspector-panel" role="tabpanel" aria-labelledby={`e-inspector-tab-${elementTab}`} aria-label={`${activeInspectorTabs.find(({ value }) => value === elementTab)?.label ?? "要素"}設定`}>{slotName && node?.type === "component" && selection && document && !(elementTab === "settings" && blocks[node.block]?.settingsSlot === slotName) ? <BlockSlotInspector key={`${pathKey}-slot-${slotName}`} document={document} node={node} path={selection} slot={slotName} blocks={blocks}
        saved={masterId ? savedMaster : session?.saved} back={() => chooseSlot(null)} apply={apply} preview={previewOperation} reason={reason} notify={setNotice} input={input}
        style={{ tiers, tier, width, setWidth, pending, fieldKey: `${pathKey}-slot-${slotName}`, disabled: editBlocked, tab: elementTab }} />
        : richTextNode && richTextPart && selection && document ? <RichTextPartInspector key={`${pathKey}-rich-${richTextPart}`} document={document} node={richTextNode} path={selection} part={richTextPart} blocks={blocks}
          saved={masterId ? savedMaster : session?.saved} back={() => chooseRichTextPart(null)} apply={apply} preview={previewOperation} reason={reason} notify={setNotice}
          style={{ tiers, tier, width, setWidth, pending, fieldKey: `${pathKey}-rich-${richTextPart}`, disabled: editBlocked, tab: elementTab }} />
        : decoration?.kind === "pseudo" && node && node.type !== "text" && selection && document ? <PseudoLayerInspector key={`${pathKey}-pseudo-${decoration.pseudo}`} document={document} owner={node} path={selection} pseudo={decoration.pseudo} blocks={blocks}
          {...((masterId ? savedMaster : session?.saved) === undefined ? {} : { saved: masterId ? savedMaster : session?.saved })} back={() => chooseDecoration(null)} apply={(operations) => apply(operations)} preview={previewOperation} reason={reason} notify={setNotice}
          style={{ tiers, tier, width, setWidth, pending, fieldKey: `${pathKey}-pseudo-${decoration.pseudo}`, disabled: editBlocked, tab: elementTab, styleState, setStyleState }} />
        : decoration?.kind === "when" && node && node.type !== "text" && selection && document ? <WhenInspector key={`${pathKey}-when-${decoration.index}`} document={document} owner={node} path={selection} index={decoration.index} blocks={blocks}
          {...((masterId ? savedMaster : session?.saved) === undefined ? {} : { saved: masterId ? savedMaster : session?.saved })} back={() => chooseDecoration(null)} remove={() => { const error = apply({ type: "removeWhen", path: selection, index: decoration.index }); if (error) setNotice(error); else chooseDecoration(null); }}
          apply={(operations) => apply(operations)} preview={previewOperation} reason={reason} notify={setNotice}
          style={{ tiers, tier, width, setWidth, pending, fieldKey: `${pathKey}-when-${decoration.index}`, disabled: editBlocked, tab: elementTab }} /> : <>
      {!node && <p className="e-help">要素を選択してください。</p>}
      {node?.type === "element" && node.itemList && selection && elementTab === "data" && <ItemListPanel key={node.id} node={node} path={selection} disabled={editBlocked || targetMode} contentOnly={contentOnly} apply={apply}
        {...(selectedListOrigin?.listId === node.id ? { rowId: selectedListOrigin.rowId } : {})}
        selectRow={(rowId) => selectItemListRow(node, rowId)} restoreFocus={restoreItemListFocus}
        {...(assets ? { pickImage: (rowId: string, fieldId: string) => setPicker({ purpose: "itemList", path: selection, rowId, fieldId }) } : {})} />}
      {selectedRow && elementTab === "data" && <ItemListRowPanel key={`${selectedRow.list.id}-${selectedRow.rowId}`} list={selectedRow.list} path={selectedRow.path} rowId={selectedRow.rowId} disabled={editBlocked || targetMode} apply={apply}
        changeRow={(change) => { const result = changeRow(selectedRow, change); if (result !== true) setNotice(result); }}
        showAll={() => { if (returnToItemList(selectedRow.list, selectedRow.path)) setElementTab("data"); }}
        {...(assets ? { pickImage: (fieldId: string) => setPicker({ purpose: "itemList", path: selectedRow.path, rowId: selectedRow.rowId, fieldId }) } : {})} />}
      {canNameNode && elementTab === "settings" && node && node.type !== "text" && selection &&
        field("要素の名前", node.name ?? "", (value) => ({ type: "name", path: selection, value: value === "" ? undefined : value }), "name", { reason: reason("name") })}
      {elementTab === "text" && node?.type === "text" && selection && field("テキスト", node.text, (value) => ({ type: "text", path: selection, value }), "text", { multiline: true, reason: document ? lockReason(document, selection, "text", locks) : undefined })}
      {node?.type === "element" && selection && <>
        {elementTab === "settings" && node.tag === "form" && <>
          {field("フォーム名", String(node.attrs?.name ?? ""), (value) => ({ type: "attribute", path: selection, name: "name", value }), "attrs.name", { reason: reason("attrs.name") })}
          <h4>完了設定</h4>
          {!adapter.listFormCompletionPages ? <p className="e-help">完了ページは未接続です。</p> : formCompletionPages.target !== formCompletionTargetKey || formCompletionPages.status === "loading" ? <p className="e-help">完了ページを読み込んでいます。</p> : formCompletionPages.status === "error" ? <p className="e-help" role="alert">完了ページを読み込めませんでした。接続を確認してページを開き直してください。</p> : <label className="e-field"><span>完了ページ</span><select aria-label="完了ページ" value={node.formCompletionPageId ?? ""} disabled={editBlocked || !!reason("formCompletionPageId")} onChange={(event) => {
            const pageId = event.target.value || undefined;
            if (pageId && !formCompletionCandidates.some((candidate) => candidate.pageId === pageId)) { setNotice("選択した完了ページを確認できません。候補を再読込してください。"); return; }
            const error = apply({ type: "formCompletionPage", path: selection, pageId }); if (error) setNotice(error);
          }}><option value="">完了ページを指定しない</option>{node.formCompletionPageId && !formCompletionCandidates.some((candidate) => candidate.pageId === node.formCompletionPageId) && <option value={node.formCompletionPageId} disabled>未解決の完了ページ（{node.formCompletionPageId}）</option>}{formCompletionCandidates.map((candidate) => <option key={candidate.pageId} value={candidate.pageId}>{candidate.title}（{candidate.path}）</option>)}</select>{reason("formCompletionPageId") && <small>ロック: {reason("formCompletionPageId")}</small>}</label>}
          <h4>項目一覧</h4>{formItems.length ? <ul className="e-form-items">{formItems.map((item) => <li key={item.id}><button type="button" onClick={() => selectId(item.id)}>{item.label}<span aria-hidden="true">→</span></button></li>)}</ul> : <p className="e-help">入力項目はありません。</p>}
        </>}
        {elementTab === "settings" && ["input", "textarea", "select"].includes(node.tag) && node.attrs?.type !== "submit" && <>
          {field("項目名", String(node.attrs?.name ?? ""), (value) => ({ type: "attribute", path: selection, name: "name", value }), "attrs.name", { reason: reason("attrs.name") })}
          <label className="e-check"><input type="checkbox" checked={node.attrs?.required === true} disabled={editBlocked || !!reason("attrs.required")} onChange={(event) => { const error = apply({ type: "booleanAttribute", path: selection, name: "required", value: event.target.checked }); if (error) setNotice(error); }} />必須項目</label>
        </>}
        {elementTab === "settings" && node.tag === "input" && node.attrs?.type !== "submit" && <>
          <label className="e-field"><span>入力タイプ</span><select aria-label="入力タイプ" value={String(node.attrs?.type ?? "text")} disabled={editBlocked || !!reason("attrs.type")} onChange={(event) => { const error = apply({ type: "attribute", path: selection, name: "type", value: event.target.value }); if (error) setNotice(error); }}>
            <option value="text">テキスト</option><option value="email">メール</option><option value="tel">電話番号</option><option value="search">検索</option>{!selectedInForm && <><option value="number">数値</option><option value="date">日付</option></>}<option value="password">パスワード</option><option value="file">ファイル</option><option value="radio">ラジオ</option><option value="checkbox">チェックボックス</option>
          </select></label>
          {["text", "email", "tel", "search", "number", "password"].includes(String(node.attrs?.type ?? "text")) && field("プレースホルダー", String(node.attrs?.placeholder ?? ""), (value) => ({ type: "attribute", path: selection, name: "placeholder", value }), "attrs.placeholder", { reason: reason("attrs.placeholder") })}
          {node.attrs?.type === "file" && field("受付ファイル", String(node.attrs?.accept ?? ""), (value) => ({ type: "attribute", path: selection, name: "accept", value }), "attrs.accept", { reason: reason("attrs.accept"), placeholder: "image/*, .pdf" })}
          {node.attrs?.type === "checkbox" && associatedLabel?.node.type === "element" && associatedLabel.node.children[0]?.type === "text" && field("チェックボックスのラベル", associatedLabel.node.children[0].text, (value) => ({ type: "text", path: [...associatedLabel.path, 0], value }), "checkbox-label", { reason: document ? lockReason(document, [...associatedLabel.path, 0], "text", locks) : undefined })}
        </>}
        {elementTab === "settings" && node.tag === "textarea" && field("プレースホルダー", String(node.attrs?.placeholder ?? ""), (value) => ({ type: "attribute", path: selection, name: "placeholder", value }), "attrs.placeholder", { reason: reason("attrs.placeholder") })}
        {elementTab === "settings" && node.tag === "select" && field("選択肢（1行に1件）", choiceText, (value) => ({ type: "formChoices", path: selection, values: value.split("\n") }), "choices", { multiline: true, reason: reason("children") })}
        {elementTab === "settings" && node.tag === "fieldset" && <>
          {field("項目名", String(node.attrs?.name ?? ""), (value) => ({ type: "attribute", path: selection, name: "name", value }), "attrs.name", { reason: reason("attrs.name") })}
          {field("ラジオの選択肢（1行に1件）", choiceText, (value) => ({ type: "formChoices", path: selection, values: value.split("\n") }), "choices", { multiline: true, reason: reason("children") })}
        </>}
        {elementTab === "settings" && node.tag === "button" && node.attrs?.type === "submit" && node.children[0]?.type === "text" && field("送信ボタンの表示", node.children[0].text, (value) => ({ type: "text", path: [...selection, 0], value }), "submit-caption", { reason: document ? lockReason(document, [...selection, 0], "text", locks) : undefined })}
        {elementTab === "settings" && loopInteraction && <>
          <label className="e-field"><span>方向</span><select aria-label="流れる帯の方向" value={loopDirection} disabled={editBlocked || !!loopDirectionLock} onChange={(event) => {
            const error = writeStyle(selection, { flexDirection: event.target.value }); if (error) setNotice(error);
          }}><option value="row">横・順方向</option><option value="row-reverse">横・逆方向</option><option value="column">縦・順方向</option><option value="column-reverse">縦・逆方向</option></select></label>
          {loopDirectionLock && <small className="e-help">ロック: {loopDirectionLock}</small>}
          {field("速度（px/秒）", String(loopInteraction.speed), (value) => ({ type: "loopBox", path: selection, speed: Number(value), pauseOnHover: loopInteraction.pauseOnHover }), "loop-speed", { reason: reason("interaction") })}
          <label className="e-check"><input type="checkbox" checked={loopInteraction.pauseOnHover} disabled={editBlocked || !!reason("interaction")} onChange={(event) => { const error = apply({ type: "loopBox", path: selection, speed: loopInteraction.speed, pauseOnHover: event.target.checked }); if (error) setNotice(error); }} />ホバー中は一時停止</label>
        </>}
        {elementTab === "settings" && ["p", "h1", "h2", "h3", "h4", "h5", "h6"].includes(node.tag) && <label className="e-field"><span>文字の種類</span><select aria-label="文字の種類" value={node.tag} disabled={targetMode || editBlocked || !!reason("tag")} onChange={(event) => { const problem = apply({ type: "tag", path: selection, value: event.target.value as "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" }); if (problem) setNotice(problem); }}><option value="p">段落</option><option value="h1">見出し 1</option><option value="h2">見出し 2</option><option value="h3">見出し 3</option><option value="h4">見出し 4</option><option value="h5">見出し 5</option><option value="h6">見出し 6</option></select></label>}
        {elementTab === "settings" && node.tag === "details" && <ToggleSettings
          canvasOpen={canvasToggles.active === undefined ? undefined : canvasToggles.open.has(canvasToggles.active)}
          setCanvasOpen={(open) => { if (canvasToggles.active) canvasToggles.setOpen(canvasToggles.active, open); }}
          defaultOpen={node.attrs?.open === true} disabled={editBlocked || targetMode} lock={reason("attrs.open")}
          setDefaultOpen={(open) => { const error = apply({ type: "booleanAttribute", path: selection, name: "open", value: open }); if (error) setNotice(error); }}
          parts={node.children.flatMap((child, index) => {
            if (child.type === "text") return [];
            const projected = renderedCanvas && pathForNodeId(renderedCanvas, itemListCanvasNode(child.id)), shownChild = projected ? nodeAt(renderedCanvas, projected) : child;
            return [{ id: child.id, index, heading: child.type === "element" && child.tag === "summary", label: shownChild.type === "text" ? "" : layerContent(shownChild) || layerTypeLabel(child) }];
          })} choose={(index) => { chooseByShortcut([...selection, index]); }} />}
        {elementTab === "text" && rowText ? field(`${rowText.rowIndex + 1}行目の${rowText.field.label}`, itemListCellText(rowText), (value) => itemListCellOperation(rowText, value || null), `row-text-${rowText.row.id}-${rowText.field.id}`, { multiline: true, reason: itemListCellLock(rowText) })
          : elementTab === "text" && node.children.length === 1 && node.children[0]?.type === "text" && field("テキスト", node.children[0].text, (value) => ({ type: "text", path: [...selection, 0], value }), "child-text", { multiline: true, reason: document ? lockReason(document, [...selection, 0], "text", locks) : undefined })}
        {elementTab === "text" && node.tag === "a" && !contentOnly && linkField(node, selection)}
        {elementTab === "image" && photoNode && (cmsImage ? <section className="e-sec">
          <h3>CMSの画像</h3>
          <label className="e-field"><span>画像の説明</span><input readOnly value={cmsImage.alt} /></label>
          {cmsImageHref && <a className="e-small" href={cmsImageHref} target="_blank" rel="noopener noreferrer">CMSで差し替え ↗</a>}
        </section> : rowPhoto && rowPreview ? <section className="e-sec">
          <h3>{rowPhoto.rowIndex + 1}行目の{rowPhoto.field.label}</h3>
          {assets ? <ImageSourceField node={rowPreview} assets={resolvedAssets.map} failed={resolvedAssets.failed} lock={rowImageLock}
            disabled={editBlocked || targetMode} onPick={() => setPicker({ purpose: "itemList", path: rowPhoto.listPath, rowId: rowPhoto.row.id, fieldId: rowPhoto.field.id })}>
            {field("画像 URL", individualPhoto && "src" in individualPhoto ? individualPhoto.src : "",
              (src) => itemListCellOperation(rowPhoto, src ? { src, alt: individualPhoto?.alt ?? "" } : null), `row-image-${rowPhoto.row.id}`, { reason: rowImageLock })}
          </ImageSourceField> : field("画像 URL", individualPhoto && "src" in individualPhoto ? individualPhoto.src : "",
            (src) => itemListCellOperation(rowPhoto, src ? { src, alt: individualPhoto?.alt ?? "" } : null), `row-image-${rowPhoto.row.id}`, { reason: rowImageLock })}
          {individualPhoto && field("画像の説明", individualPhoto.alt, (alt) => itemListCellOperation(rowPhoto, { ...individualPhoto, alt }),
            `row-alt-${rowPhoto.row.id}`, { reason: rowImageLock })}
        </section> : assets ? <ImageSourceField node={photoNode} assets={resolvedAssets.map} failed={resolvedAssets.failed} lock={reason("attrs.src") ?? reason("asset")} disabled={editBlocked} onPick={() => setPicker({ purpose: "image", path: selection })}>
          {field("画像 URL", photoNode.asset ? "" : String(photoNode.attrs?.src ?? ""), (value) => ({ type: "image", path: selection, source: { src: value } }), "attrs.src", { reason: reason("attrs.src") })}</ImageSourceField>
          : field("画像 URL", String(photoNode.attrs?.src ?? ""), (value) => ({ type: "image", path: selection, source: { src: value } }), "attrs.src", { reason: reason("attrs.src") }))}
        {elementTab === "image" && node.tag === "img" && !rowPhoto && !cmsImage && !node.asset && field("レスポンシブ画像 URL", String(node.attrs?.srcSet ?? ""), (value) => ({ type: "image", path: selection, source: { src: String(node.attrs?.src ?? ""), ...(value ? { srcset: value } : {}) } }), "attrs.srcSet", { reason: reason("attrs.srcSet") })}
        {elementTab === "image" && node.tag === "video" && (assets ? <VideoSourceField node={node} assets={resolvedAssets.map} failed={resolvedAssets.failed} lock={reason("attrs.src") ?? reason("asset")} disabled={editBlocked} onPick={() => setPicker({ purpose: "video", path: selection })}>
          {field("動画 URL", node.asset ? "" : String(node.attrs?.src ?? ""), (value) => ({ type: "video", path: selection, source: { src: value } }), "attrs.src", { reason: reason("attrs.src") })}</VideoSourceField>
          : field("動画 URL", String(node.attrs?.src ?? ""), (value) => ({ type: "video", path: selection, source: { src: value } }), "attrs.src", { reason: reason("attrs.src") }))}
        {elementTab === "image" && node.tag === "video" && <>
          {field("動画の説明", String(node.attrs?.["aria-label"] ?? ""), (value) => ({ type: "attribute", path: selection, name: "aria-label", value }), "attrs.aria-label", { reason: reason("attrs.aria-label") })}
          {field("ポスター画像 URL", String(node.attrs?.poster ?? ""), (value) => ({ type: "attribute", path: selection, name: "poster", value }), "attrs.poster", { reason: reason("attrs.poster") })}
          <label className="e-field"><span>先読み</span><select aria-label="先読み" value={String(node.attrs?.preload ?? "metadata")} disabled={editBlocked || !!reason("attrs.preload")} onChange={(event) => { const error = apply({ type: "attribute", path: selection, name: "preload", value: event.target.value }); if (error) setNotice(error); }}><option value="none">しない</option><option value="metadata">情報だけ</option><option value="auto">自動</option></select></label>
          {([['controls', '再生コントロールを表示'], ['loop', '繰り返す'], ['muted', 'ミュート'], ['playsInline', 'ページ内で再生']] as const).map(([name, caption]) => <label className="e-check" key={name}><input type="checkbox" checked={name === "controls" ? node.attrs?.controls !== false : node.attrs?.[name] === true} disabled={editBlocked || !!reason(`attrs.${name}`)} onChange={(event) => { const error = apply({ type: "booleanAttribute", path: selection, name, value: event.target.checked }); if (error) setNotice(error); }} />{caption}</label>)}
        </>}
        {elementTab === "settings" && node.icon && <>
          <label className="e-field"><span>アイコン</span><select aria-label="アイコン" value={node.icon} disabled={editBlocked || !!reason("icon")} onChange={(event) => { const error = apply({ type: "icon", path: selection, name: event.target.value as IconName }); if (error) setNotice(error); }}>{iconCatalog.map((entry) => <option key={entry.name} value={entry.name}>{entry.glyph} {entry.label}</option>)}</select></label>
          {field("アクセシブルな名前", String(node.attrs?.["aria-label"] ?? ""), (value) => ({ type: "attribute", path: selection, name: "aria-label", value }), "attrs.aria-label", { reason: reason("attrs.aria-label") })}
        </>}
        {elementTab === "settings" && !node.icon && node.tag !== "video" && typeof node.attrs?.["aria-label"] === "string" &&
          field("アクセシブルな名前", node.attrs["aria-label"], (value) => ({ type: "attribute", path: selection, name: "aria-label", value }), "attrs.aria-label", { reason: reason("attrs.aria-label") })}
        {elementTab === "settings" && node.embed && <>
          {node.embed.provider === "blank" ? <label className="e-field"><span>承認済みの埋め込み</span><select aria-label="承認済みの埋め込み" value={node.embed.source ?? ""} disabled={editBlocked || !!reason("embed.source") || !blankEmbedReady} onChange={(event) => { const error = apply({ type: "embedSource", path: selection, source: event.target.value }); if (error) setNotice(error); }}><option value="">選択してください</option>{node.embed.source && !blankEmbeds?.entries.some((entry) => entry.key === node.embed!.source) && <option value={node.embed.source}>未承認の設定</option>}{blankEmbeds?.entries.map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}</select></label>
            : field(node.embed.provider === "url" ? "公開HTTPS URL" : node.embed.provider === "lottie" ? "LottieFiles Asset link" : node.embed.provider === "facebook" ? "Facebook の投稿 URL" : node.embed.provider === "x" ? "X のポスト URL" : node.embed.provider === "instagram" ? "Instagram の投稿・リール URL" : "埋め込み URL", String(node.embed.source ?? ""), (value) => ({ type: "embedSource", path: selection, source: value }), "embed.source", { reason: reason("embed.source"), placeholder: node.embed.provider === "url" ? "https://example.com/public/embed?item=..." : node.embed.provider === "map" ? "https://www.google.com/maps/embed?pb=..." : node.embed.provider === "youtube" ? "https://www.youtube.com/watch?v=..." : node.embed.provider === "vimeo" ? "https://vimeo.com/..." : node.embed.provider === "facebook" ? "https://www.facebook.com/example/posts/123456789" : node.embed.provider === "x" ? "https://x.com/example/status/1234567890123456789" : node.embed.provider === "instagram" ? "https://www.instagram.com/p/AbCdEf12345/" : "https://lottie.host/00000000-0000-4000-8000-000000000000/animation.json" })}
          {field("アクセシブルなタイトル", node.embed.title, (value) => ({ type: "embedTitle", path: selection, title: value }), "embed.title", { reason: reason("embed.title") })}
          {embedHint(node.embed.provider, blankEmbedReady) && <small className="e-help">{embedHint(node.embed.provider, blankEmbedReady)}</small>}
        </>}
        {elementTab === "settings" && node.tag === "a" && linkField(node, selection)}
        {elementTab === "image" && node.tag === "img" && !rowPhoto && !cmsImage && field("画像の説明", String(node.attrs?.alt ?? ""), (value) => ({ type: "attribute", path: selection, name: "alt", value }), "attrs.alt", { reason: reason("attrs.alt") })}</>}
      {elementTab === "settings" && node?.type === "component" && selection && <>{!blocks[node.block]!.settings && Object.entries(blocks[node.block]!.props).map(([name, rule]) => {
        const locked = reason(`props.${name}`), value = node.props[name];
        const localizedLock = targetMode && localization.context ? localizedOperationProblem(document!, { type: "prop", path: selection, name, value }, localization.context.collection) : undefined;
        if (rule.type === "boolean") return <label className="e-check" key={`${pathKey}-prop-${name}`}><input type="checkbox" checked={value === true} disabled={editBlocked || !!locked || !!localizedLock} onChange={(event) => { const error = apply({ type: "prop", path: selection, name, value: event.target.checked }); if (error) setNotice(error); }} />{name}{(locked || localizedLock) && <small className="e-help">{locked ? `ロック: ${locked}` : localizedLock}</small>}</label>;
        if (rule.type === "enum") return <label className="e-field" key={`${pathKey}-prop-${name}`}><span>{name}</span><select aria-label={name} value={String(value ?? "")} disabled={editBlocked || !!locked || !!localizedLock} onChange={(event) => { const error = apply({ type: "prop", path: selection, name, value: event.target.value || undefined }); if (error) setNotice(error); }}><option value="">{rule.required ? "選択してください" : "未指定"}</option>{rule.values.map((option) => <option key={option}>{option}</option>)}</select>{(locked || localizedLock) && <small className="e-help">{locked ? `ロック: ${locked}` : localizedLock}</small>}</label>;
        return field(name, String(value ?? ""), (input) => ({ type: "prop", path: selection, name, value: input === "" && !rule.required ? undefined : rule.type === "number" ? Number(input) : input }), `prop.${name}`, { reason: locked });
      })}{blocks[node.block]!.settings && session && (() => { const CustomSettings = blocks[node.block]!.settings!; return <CustomSettings node={node} target={session.target} {...(page?.path ? { pagePath: page.path } : {})} disabled={editBlocked} notify={setNotice}
        apply={(edits) => applyBlockEdits(node.id, edits)} slotStyle={(slot) => blockSlotStyle(node, slot)}
        setProp={(name, value) => { const error = applyBlockEdits(node.id, [{ type: "prop", name, value }]); if (error) setNotice(error); }} />; })()}<BlockSlotList slots={blocks[node.block]!.slots} integratedSlot={blocks[node.block]?.settingsSlot} choose={chooseSlot} disabled={editBlocked} focus={slotBack} /></>}
      {elementTab === "settings" && node?.type === "instance" && selection && libraryPresent && <InstanceInspector instance={node} definition={libraryPresent.components.find((component) => component.id === node.component)} usage={usageText(usageSummary?.get(node.component), usage === undefined)}
        staleProps={staleProps} field={input} disabled={editBlocked || hasInput || targetMode}
        edit={() => openComponent(node.component)} detach={() => setComponentDialog({ type: "detach", path: selection })} setValue={(name, value) => apply({ type: "instanceProp", path: selection, name, value })}
        clean={() => reportProblem(apply(staleProps.map((name): EditorOperation => ({ type: "instanceProp", path: selection, name, value: undefined }))))} />}
      {elementTab === "settings" && node?.type === "element" && selection && libraryPresent && (masterComponent ? <MasterPropFields component={masterComponent} node={node} field={input} disabled={libraryBlocked || hasInput}
        toggle={(name, exposed) => reportProblem(updateLibrary((library) => exposeComponentProp(library, masterComponent.id, node.id, name, exposed, blocks)))} relabel={(name, value) => updateLibrary((library) => relabelComponentProp(library, masterComponent.id, name, value, blocks))} />
        : !targetMode && <CreateComponentSection disabled={libraryBlocked || hasInput} reason={reason("*") ?? (document ? componentCreationLock(document, selection, session?.locks ?? [])?.reason : undefined)} open={() => setComponentDialog({ type: "create", path: selection })} />)}
      {node?.type === "text" && elementTab === "settings" && <p className="e-help">このテキスト要素に追加設定はありません。</p>}
      {richTextNode && elementTab === "box" && <RichTextPartList node={richTextNode} choose={chooseRichTextPart} disabled={editBlocked} focus={richTextBack} />}
      {node && node.type !== "text" && document && selection && elementTab === "box" && <PseudoWhenList document={document} node={node} choose={chooseDecoration}
        remove={(index) => { const error = apply({ type: "removeWhen", path: selection, index }); if (error) setNotice(error); }} disabled={editBlocked || targetMode} />}
      {!contentOnly && node && node.type !== "text" && selection && document && elementTab !== "data" && <StyleInspector key={pathKey} document={document} saved={masterId ? savedMaster : session?.saved} node={node} path={selection} blocks={blocks} tiers={tiers} tier={tier} tab={elementTab} origins={styleOrigins}
        width={width} setWidth={setWidth} apply={apply} preview={previewOperation} pending={pending} fieldKey={pathKey} disabled={editBlocked || targetMode} reason={reason} notify={setNotice} styleState={styleState} setStyleState={setStyleState} stateControl="external"
        {...(rowPhoto || cmsImage ? { sharedImage: true } : {})}
        backgroundSelected={!!(rowBackground || backgroundDeclarations?.backgroundImage && backgroundDeclarations.backgroundImage !== "none")}
        appearanceExtra={assets && (node.type !== "element" || !["img", "source", "video", "br", "hr"].includes(node.tag) && !node.icon && !node.embed) && <BackgroundImageField key={`${pathKey}-${tier}-background`} declarations={backgroundDeclarations} assets={resolvedAssets.map}
          overrides={nextTier ? [
            ...(rowBackgroundValue === undefined && JSON.stringify(selectedBackground?.backgroundImage) !== JSON.stringify(nodeDeclarationsAt(node, nextTier.start)?.backgroundImage) ? ["backgroundImage" as const] : []),
            ...(["backgroundSize", "backgroundPosition", "backgroundRepeat"] as const).filter((property) => differsFromWider(document, node, tiers, tier, property))
          ] : []}
          {...(rowBackground ? { label: `${rowBackground.rowIndex + 1}行目の背景画像`, detailsLabel: "背景枠の共通デザイン" } : {})}
          lock={(property) => property === "backgroundImage" && rowBackground ? rowImageLock : reason(`style.base.${property}`) ?? (tiers.length > 1 ? reason("style.responsive") : undefined)} disabled={editBlocked}
          onPick={() => setPicker(rowBackground ? { purpose: "itemList", path: rowBackground.listPath, rowId: rowBackground.row.id, fieldId: rowBackground.field.id }
            : { purpose: "background", path: selection, breakpoint: tier })}
          onClear={() => { const error = rowBackground ? apply(itemListCellOperation(rowBackground, "none")) : writeBackground(selection, undefined); if (error) setNotice(error); }} onStyle={(property, value) => { const error = writeStyle(selection, { [property]: value }); if (error) setNotice(error); }} />} />}
      </>}</section>}
    </></div></aside>} dialogs={<>
    {layerMenu && <LayerContextMenu at={layerMenu} commands={commands} close={() => setLayerMenu(null)} notify={setNotice}
      listAction={listNode?.type === "element" && isItemListConversionTarget(listNode) ? listNode.itemList ? "itemListDisable" : "itemListEnable" : undefined} />}
    {commandPaletteOpen && <CommandPalette commands={commands} close={() => setCommandPaletteOpen(false)} report={setNotice}
      pages={regularPages.filter((candidate) => masterId || !session || !sameTarget(session.target, candidate)).map(({ siteId, pageId, locale, title, path }) => ({
        id: JSON.stringify([siteId, pageId, locale]), label: title, detail: path,
        run: () => requestNavigation({ type: "page", target: { siteId, pageId, locale } })
      }))}
      layers={document ? projectLayers(document, layerLabels) : []}
      selectionUnavailable={hasInput ? "入力を適用するか取り消してから選択を変えてください。" : masterId ? libraryBlocked ? styleWorkReason : undefined : pageOperationalBlocked ? shortcutUnavailable : undefined}
      selectLayer={({ id }) => selectLayer(id)} />}
    {shortcutsOpen && <Dialog name="ショートカット一覧" dismiss={() => setShortcutsOpen(false)}><h2>ショートカット一覧</h2>
      <table><thead><tr><th scope="col">操作</th><th scope="col">キー</th></tr></thead><tbody>{editorShortcuts.map(({ action, label, keyLabel }) => <tr key={action}><th scope="row">{label}</th><td><kbd>{keyLabel}</kbd></td></tr>)}</tbody></table>
      <div className="e-actions"><button ref={shortcutClose} type="button" onClick={() => setShortcutsOpen(false)}>閉じる</button></div>
    </Dialog>}
    {groupChange && <Dialog name="レイアウト変更の確認" dismiss={() => setGroupChange(null)}>
      <h2>{groupChange.operation.type === "wrap" ? "ボックスで囲む" : "囲みを解除"}</h2>
      <p>構造が変わり、要素の並び方や余白が変わる場合があります。適用後にキャンバスで確認できます。</p>
      <div className="e-actions"><button autoFocus type="button" onClick={() => setGroupChange(null)}>キャンセル</button><button type="button" className="e-primary" onClick={() => confirmGroupChange(groupChange)}>適用する</button></div>
    </Dialog>}
    {navigation && <Dialog name="未保存の変更" dismiss={() => setNavigation(null)}><h2>未保存の変更があります</h2><p>移動すると、保存前の変更と入力途中の値を破棄します。</p><div className="e-actions"><button autoFocus onClick={() => setNavigation(null)}>編集を続ける</button><button className="e-danger" onClick={() => { if (session && ["site", "page", "reload"].includes(navigation.type)) recoveryState.drop(session.target); if (navigation.type === "site" && libraryDirty && library) libraryRecovery.drop(library.siteId); navigate(navigation); }}>変更を破棄して移動</button>
      {(dirty || navigation.type === "site" && libraryDirty) && !hasInput && !historyMode && (navigation.type === "site" || navigation.type === "page") && !(navigation.type === "site" && siteSettings.dirty) && <button className="e-primary" onClick={() => void saveAndNavigate(navigation)}>保存して移動</button>}</div></Dialog>}
    {plan && <Dialog name="公開前の対象と差分" dismiss={() => { if (!busy) setPlan(null); }}><h2>{plan.action === "rollback" ? `版 ${plan.revision} に戻す前の確認` : "公開前の確認"}</h2><p>反映先のドメイン</p><p className="e-domain">{plan.domain}</p><p>{session?.target.pageId} · {session?.target.locale}</p>
      <ReleaseSearchSummary document={pageDocument} page={page} domain={plan.domain} settings={siteSettings.settings} rollback={plan.action === "rollback"} url={plan.url} warnings={plan.warnings ?? []} /><ReleaseAffected affected={releaseAffected(plan.affected, pageDocument, libraryPresent)} /><table><thead><tr><th>変更箇所</th><th>現在の公開内容</th><th>反映する内容</th></tr></thead><tbody>{plan.changes.length ? plan.changes.map((change, index) => <tr key={index}><td>{change.path}</td><td>{change.before}</td><td>{change.after}</td></tr>) : <tr><td colSpan={3}>内容の差分はありません。</td></tr>}</tbody></table>
      <label className="e-check"><input type="checkbox" checked={confirmed} disabled={!!busy} onChange={(event) => setConfirmed(event.target.checked)} />このドメインと差分を確認し、反映する内容に同意しました</label>
      <div className="e-actions"><button autoFocus disabled={!!busy} onClick={() => setPlan(null)}>編集に戻る</button><button className="e-primary" disabled={!confirmed || !!busy} onClick={() => void release()}>{plan.action === "rollback" ? "この版に戻す" : "この内容を公開"}</button></div>
    </Dialog>}
    {localeReleasePlan && <Dialog name="言語全体の公開前確認" dismiss={() => { if (!busy) setLocaleReleasePlan(null); }}><h2>{localeReleasePlan.action === "rollback" ? "言語全体を復元する前の確認" : "言語全体を公開する前の確認"}</h2>
      <p>反映先のドメイン</p><p className="e-domain">{localeReleasePlan.domain}</p>
      <dl className="e-rows"><div><dt>言語</dt><dd>{localeReleasePlan.locale === "ja" ? "日本語" : "English"}</dd></div><div><dt>現在の公開版</dt><dd>{localeReleasePlan.previous ? `${localeReleasePlan.previous.label} / ${localeReleasePlan.previous.version}` : "未公開"}</dd></div><div><dt>準備した版</dt><dd>{localeReleasePlan.prepared.label} / {localeReleasePlan.prepared.version}</dd></div><div><dt>確認期限</dt><dd>{new Date(localeReleasePlan.expiresAt).toLocaleString("ja-JP")}</dd></div></dl>
      {localeReleasePlan.action === "rollback" && <p className="e-help">現在非公開のページは復元されません。</p>}
      {localeReleasePlan.incompleteReasons.length > 0 && <div role="alert" className="e-release-incomplete"><strong>この言語はまだ公開できません。</strong><ul>{localeReleasePlan.incompleteReasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul></div>}
      <h3>対象ページ（{localeReleasePlan.pages.length}件）</h3><table><thead><tr><th>ページ</th><th>URL</th><th>準備状況</th></tr></thead><tbody>{localeReleasePlan.pages.map((page) => <tr key={page.pageId}><td>{page.title}</td><td>{page.path}</td><td>{page.complete ? "完了" : page.reasons.join("\n") || "未完了"}</td></tr>)}</tbody></table>
      <h3>共通内容（{localeReleasePlan.sharedResources.length}件）</h3><table><thead><tr><th>共通内容</th><th>種類</th><th>準備状況</th></tr></thead><tbody>{localeReleasePlan.sharedResources.map((resource) => <tr key={resource.id}><td>{resource.label}</td><td>{({ component: "コンポーネント", navigation: "ナビ", style: "スタイル", resource: "関連データ" } as const)[resource.kind]}</td><td>{resource.complete ? "完了" : resource.reasons.join("\n") || "未完了"}</td></tr>)}</tbody></table>
      <label className="e-check"><input type="checkbox" checked={localeReleaseConfirmed} disabled={!!busy || !localeReleasePlan.complete} onChange={(event) => setLocaleReleaseConfirmed(event.target.checked)} />このドメイン、全ページ、共通内容と公開版の切り替えに同意しました</label>
      <div className="e-actions"><button autoFocus disabled={!!busy} onClick={() => setLocaleReleasePlan(null)}>編集に戻る</button><button className="e-primary" disabled={!localeReleasePlan.complete || !localeReleaseConfirmed || !!busy} onClick={() => void applyLocaleRelease()}>{localeReleasePlan.action === "rollback" ? "この言語全体版を復元" : "この言語全体を公開"}</button></div>
    </Dialog>}
    {componentDialog && libraryPresent && <Dialog name={componentDialogTitle(componentDialog)} dismiss={() => setComponentDialog(null)}>
      <ComponentDialogBody dialog={componentDialog} library={libraryPresent} cancel={() => setComponentDialog(null)} submit={(values) => submitComponentDialog(componentDialog, values)} notice={componentDialogNotice} /></Dialog>}
    {pageChange && site && pageOperations && <PageChangeDialog pathEditable={adapter.pagePathEditable ?? true} start={pageChange} site={site} pages={pages} locale={session?.target.locale ?? pages[0]?.locale ?? siteSettings.settings?.locale ?? "ja"}
      {...(adapter.changePageNow ? {
        direct: adapter.changePageNow,
        ...(session && pageChange.action !== "create" && sameTarget(session.target, pageChange.page) ? { directVersion: session.version } : {})
      } : { prepare: adapter.preparePageChange!, apply: adapter.applyPageChange! })}
      applied={(page, change) => void pageApplied(page, change)} conflicted={reloadPages} close={() => setPageChange(null)}
      reload={() => { const current = sessionRef.current?.target; setPageChange(null); void reloadPages().then(() => current && load(current)); }} />}
    {releaseSetPages && site && releaseSetAvailable && <PageReleaseSetDialog pages={releaseSetPages} site={site} adapter={adapter}
      {...(libraryRef.current?.version ? { componentsVersion: libraryRef.current.version } : {})}
      close={() => setReleaseSetPages(null)} completed={() => releaseSetCompleted(releaseSetPages)} />}
    {breakpointSettingsOpen && <BreakpointSettingsDialog state={breakpointSettings} adapter={adapter} pages={pages} blocks={blocks}
      {...(session ? { target: session.target } : {})} {...(pageDocument ? { document: pageDocument } : {})} {...(session?.presentation ? { presentation: session.presentation } : {})}
      siteStyles={activeSiteStyles} siteStylesReady={!adapter.readSiteSettings || siteSettings.status === "ready"}
      siteStylesFailed={!!adapter.readSiteSettings && siteSettings.status === "error"} {...(libraryPresent ? { components: libraryPresent } : {})}
      componentsReady={!components || !!libraryPresent} componentsFailed={libraryFailed}
      retryDependencies={() => {
        if (breakpointSettings.status === "error") breakpointSettings.reload();
        if (adapter.readSiteSettings && siteSettings.status === "error") siteSettings.reload();
        if (components && libraryFailed) void openLibrary(siteId, new AbortController().signal);
      }}
      {...(dirty || libraryDirty || hasInput || siteSettings.dirty || siteSettings.busy || !!busy ? { saveBlockedReason: "ページ、コンポーネント、共通スタイル、サイト設定の未保存変更や処理を完了してから保存してください。" } : {})}
      close={() => setBreakpointSettingsOpen(false)} />}
    {conflictView > 0 && session && pageDocument && <ConflictDialog key={conflictView} adapter={adapter} target={session.target} present={pageDocument} blocks={blocks} components={libraryPresent} siteStyles={siteSettings.settings} close={() => setConflictView(0)} discard={loadLatest} overwrite={overwriteWith}
      {...(adapter.applyOperations ? { reapply: (latest: LatestSnapshot) => operationConflictReview(latest)?.reviewed.history.present, retryOperations: retryOperationConflict } : {})} />}
    {libraryReload && <Dialog name="コンポーネントを読み直す" dismiss={() => setLibraryReload(null)}><LibraryReloadDialogBody plan={libraryReload.plan} close={() => setLibraryReload(null)} apply={() => applyLibraryReload(libraryReload)} /></Dialog>}
    {recoveryCompare && recoveryState.offer && pageDocument && <RecoveryCompareDialog base={pageDocument} baseLabel={dirty ? "現在の編集内容" : "保存済みの内容"} recovered={recoveryState.offer} stale={recoveryStale} close={() => setRecoveryCompare(false)} apply={restoreRecovered} />}
    <HistoryDialogs history={versions} present={pageDocument} />
  </>} />;
}
