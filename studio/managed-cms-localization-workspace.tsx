"use client";

import { LocalizationItemWorkspace, type ItemPublishResult, type LocalizationWorkspaceAdapter } from "../src/localization-workspace.js";
import type { LocalizationCommandInput } from "../src/localization-workspace-model.js";
import { useMemo } from "react";
import { createStudioRichText } from "./rich-text-editor.js";
import { sanitizeStudioRichTextHtml } from "./rich-text-sanitize.js";
import { managedLivePreviewPageUrl } from "./managed-live-preview-links.js";
import { useManagedLivePreviewUrl } from "./managed-live-preview-ui.js";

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

function adapterFor(projectId: string, siteId: string, livePreviewUrl: string | null | undefined): LocalizationWorkspaceAdapter {
  const key = `${projectId}/${siteId}/${livePreviewUrl === undefined ? "loading" : livePreviewUrl ?? "disabled"}`, current = adapters.get(key);
  if (current) return current;
  const base = `/api/projects/${encodeURIComponent(projectId)}/sites/${encodeURIComponent(siteId)}/cms/v2`;
  async function call(operation: string, input: Record<string, unknown>, signal?: AbortSignal) {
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
    async requestTranslation() { return { status: "invalid", message: "Studio CMS の自動翻訳サービスは未接続です。訳文を入力してください。" }; },
    async readJob({ jobId }) { return { status: "ready", job: { jobId, state: "failed", message: "この項目に翻訳ジョブはありません。" } }; },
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

export function ManagedCmsTranslation({ projectId, siteId, itemKey, onBack, registerBack }: {
  readonly projectId: string; readonly siteId: string; readonly itemKey: string;
  readonly onBack: () => void; readonly registerBack: (back: (() => void) | null) => void;
}) {
  const livePreviewUrl = useManagedLivePreviewUrl(siteId);
  const workspaceAdapter = useMemo(() => adapterFor(projectId, siteId, livePreviewUrl), [projectId, siteId, livePreviewUrl]);
  // 英語の「公開する」は、この項目の英語だけを公開する。計画の確認は出さず、計画と適用を続けて行う（#678）。
  async function publish(): Promise<ItemPublishResult> {
    const base = `/api/projects/${encodeURIComponent(projectId)}/sites/${encodeURIComponent(siteId)}/cms/v2`;
    const call = async (operation: string, input: Record<string, unknown>) => {
      const operationId = typeof input.operationId === "string" ? input.operationId : undefined;
      const response = await fetch(`${base}/${operation}`, { method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", ...(operationId ? { "X-Studio-Operation-Key": operationId } : {}) },
        body: JSON.stringify({ siteId, ...input }) });
      return { status: response.status, value: await response.json().catch(() => null) };
    };
    const planned = await call("cms.localization.release.plan", { itemKey });
    if (planned.value?.status === "incomplete") return { error: true, text: "訳の無い欄があります。すべての欄に訳を入れると公開できます。" };
    if (planned.status === 403) return { error: true, text: "公開する権限がありません。" };
    if (planned.status === 404) return { error: true, text: "日本語をまだ公開していません。先に日本語を公開してください。" };
    const plan = planned.value?.plan;
    if (planned.status !== 200 || planned.value?.status !== "ready" || typeof plan?.operationId !== "string" || typeof plan?.confirmationToken !== "string") {
      const problem = planned.value?.problems?.[0]?.message;
      return { error: true, text: typeof problem === "string" ? `公開できませんでした。${problem}` : "公開できませんでした。もう一度試してください。" };
    }
    // 公開はこの要求の中で完了する（#528）。公開できない入力（422）と保存先の障害（503）は、サーバーが返す理由を出す。
    const applied = await call("cms.localization.release.apply", { operationId: plan.operationId, confirmationToken: plan.confirmationToken });
    if (applied.status !== 200 || applied.value?.status !== "published") {
      if (applied.status === 409) return { error: true, text: "ほかの公開と重なりました。もう一度「公開する」を押してください。" };
      const reason = applied.value?.reason ?? applied.value?.problems?.[0]?.message;
      return { error: true, text: typeof reason === "string" && reason ? `公開できませんでした。${reason}` : "公開できませんでした。もう一度試してください。" };
    }
    return { error: false, text: "英語を公開しました。" };
  }
  // 英語の本文も、日本語の本文と同じリッチテキストの編集欄で直す（#708）。
  const renderRichText = useMemo(() => createStudioRichText(), []);
  return <LocalizationItemWorkspace adapter={workspaceAdapter} itemKey={itemKey} onBack={onBack} registerBack={registerBack} keepCurrent publish={publish}
    renderRichText={renderRichText} htmlForDisplay={studioHtmlForDisplay} />;
}
