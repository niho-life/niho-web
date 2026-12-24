"use client";

import { LocalizationItemWorkspace, type ItemPublishResult, type LocalizationWorkspaceAdapter } from "../src/localization-workspace.js";
import type { LocalizationCommandInput } from "../src/localization-workspace-model.js";
import { parseCmsLocalizationItemKey } from "../src/cms-v2.js";
import { publishCmsItemWithTranslation } from "./managed-cms-adapter.js";
import { managedLivePreviewPageUrl } from "./managed-live-preview-links.js";
import { useManagedLivePreviewUrl } from "./managed-live-preview-ui.js";
import { useMemo } from "react";
import { createStudioRichText } from "./rich-text-editor.js";
import { sanitizeStudioRichTextHtml } from "./rich-text-sanitize.js";

/**
 * 英語の画面で日本語の本文を見せる前の無害化。Studio の本文の許可リストで表・線なども残し、埋め込み（iframe など）は
 * 管理画面の中で外のページを読み込まないように「［埋め込み: 相手のサイト］」の札にする（#708）。
 */
export function studioHtmlForDisplay(html: string): string {
  const safe = sanitizeStudioRichTextHtml(html, { isImageSrcAllowed: (src) => src.startsWith("/") && !src.startsWith("//") });
  if (!/<(?:iframe|div[^>]*data-type="embed_code")/iu.test(safe)) return safe;
  const doc = new DOMParser().parseFromString(`<!doctype html><html><body>${safe}</body></html>`, "text/html");
  for (const node of [...doc.body.querySelectorAll('div[data-type="embed_code"], iframe')]) {
    if (!node.isConnected) continue;
    const frame = node.tagName === "IFRAME" ? node : node.querySelector("iframe");
    let host = "";
    try { host = frame?.getAttribute("src") ? new URL(frame.getAttribute("src")!).hostname : ""; } catch { host = ""; }
    const label = doc.createElement("p");
    label.className = "lw-embed";
    label.textContent = host ? `［埋め込み: ${host}］` : "［埋め込み］";
    node.replaceWith(label);
  }
  return doc.body.innerHTML;
}

const adapters = new Map<string, LocalizationWorkspaceAdapter>();
/** Studio の CMS の英語の画面の、自動翻訳の文言（#909）。 */
const AUTO_TRANSLATION_TEXT = { action: "今すぐ自動で訳す", running: "英語に自動で訳しています…", done: "英語の訳を入れました。" } as const;

/** Studio の CMS v2 の操作を呼ぶ。403・404 と競合は値で返し、ほかの失敗は投げる。 */
async function adapterCall(projectId: string, siteId: string, operation: string, input: Record<string, unknown>, signal?: AbortSignal) {
  const base = `/api/projects/${encodeURIComponent(projectId)}/sites/${encodeURIComponent(siteId)}/cms/v2`;
  const operationId = typeof input.operationId === "string" ? input.operationId : undefined;
  const response = await fetch(`${base}/${operation}`, { method: "POST", cache: "no-store", ...(signal ? { signal } : {}),
    headers: { "Content-Type": "application/json", ...(operationId ? { "X-Studio-Operation-Key": operationId } : {}) },
    body: JSON.stringify({ siteId, ...input }) });
  const value = await response.json().catch(() => null);
  if (response.status === 403) return { status: "forbidden" };
  if (response.status === 404) return { status: "not_found" };
  if (response.status === 409 && value?.status === "conflict") return value;
  if (!response.ok || value === null) throw new Error("CMS localization request failed");
  return value;
}

function adapterFor(projectId: string, siteId: string, livePreviewUrl: string | null | undefined): LocalizationWorkspaceAdapter {
  const key = `${projectId}/${siteId}/${livePreviewUrl === undefined ? "loading" : livePreviewUrl ?? "disabled"}`, current = adapters.get(key);
  if (current) return current;
  const call = (operation: string, input: Record<string, unknown>, signal?: AbortSignal) => adapterCall(projectId, siteId, operation, input, signal);
  const adapter: LocalizationWorkspaceAdapter = {
    loadOverview: (signal) => call("cms.localization.overview", {}, signal),
    listItems: (_input, signal) => call("cms.localization.items.list", {}, signal),
    loadItem: ({ itemKey }, signal) => call("cms.localization.items.read", { itemKey }, signal),
    async command(input: LocalizationCommandInput, signal) {
      const result = await call("cms.localization.items.command", input as unknown as Record<string, unknown>, signal);
      if (result?.status !== "applied" && result?.status !== "conflict") return result;
      const current = await call("cms.localization.items.read", { itemKey: input.itemKey }, signal);
      if (current?.status !== "ready" || !current.item) throw new Error("CMS localization item refresh failed");
      return { ...result, item: current.item };
    },
    // 「今すぐ自動で訳す」（#909）。要求の中で訳し、結果（done・failed）を返す。翻訳器の無い Studio では画面にボタンを出さない。
    requestTranslation: ({ itemKey, operationId }, signal) => call("cms.localization.items.translate", { itemKey, operationId }, signal),
    // 公開後の自動翻訳の予約の状態（jobId は項目の key）。
    readJob: ({ jobId }, signal) => call("cms.localization.jobs.read", { jobId }, signal),
    async advanceCatalog() { return { status: "current" }; },
    async loadPreview() { return { status: "not_found" }; },
    async readRelease() { return { status: "ready", current: null, history: [], pending: null }; },
    async prepareRelease() { return { status: "blocked", blockers: [{ code: "translation_incomplete", message: "CMS locale 公開は CMS の公開操作から行ってください。" }] }; },
    async applyRelease() { return { status: "expired" }; },
    async saveSettings() { return { status: "invalid", message: "Studio CMS 翻訳設定は変更できません。" }; },
    previewUrl(_itemKey, path) { return livePreviewUrl ? managedLivePreviewPageUrl(livePreviewUrl, path) : null; },
    previewUnavailable(_itemKey, path) {
      if (!path) return { message: "アドレスが決まっていないため、プレビューを開けません。" };
      if (livePreviewUrl === undefined) return null;
      return livePreviewUrl ? null : { message: "公開前の見た目を確かめるには、ライブプレビューを有効にしてください。",
        settingsHref: `/projects/${encodeURIComponent(projectId)}/sites/${encodeURIComponent(siteId)}` };
    }
  };
  adapters.set(key, adapter);
  return adapter;
}

export function ManagedCmsTranslation({ projectId, siteId, itemKey, onBack, registerBack, onPublished }: {
  readonly projectId: string; readonly siteId: string; readonly itemKey: string;
  readonly onBack: () => void; readonly registerBack: (back: (() => void) | null) => void; readonly onPublished: () => void;
}) {
  const livePreviewUrl = useManagedLivePreviewUrl(siteId);
  const workspaceAdapter = useMemo(() => adapterFor(projectId, siteId, livePreviewUrl), [projectId, siteId, livePreviewUrl]);
  // 英語の「公開する」は、日本語の画面と同じ項目の公開を呼ぶ。日本語の下書きと英語を1回で公開する（#528）。
  const publish = async (): Promise<ItemPublishResult> => {
    const result = await publishCmsItemWithTranslation({ projectId, siteId }, parseCmsLocalizationItemKey(itemKey));
    onPublished();
    return result;
  };
  // 英語の本文も、日本語の本文と同じリッチテキストの編集欄で直す（#708）。
  const renderRichText = useMemo(() => createStudioRichText(), []);
  return <LocalizationItemWorkspace adapter={workspaceAdapter} itemKey={itemKey} onBack={onBack} registerBack={registerBack} keepCurrent publish={publish}
    renderRichText={renderRichText} htmlForDisplay={studioHtmlForDisplay} translationText={AUTO_TRANSLATION_TEXT} pollInterval={5000} />;
}
