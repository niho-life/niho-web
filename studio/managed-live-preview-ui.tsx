import { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../src/projects.js";
import { createPageEditingApiClient, EditingApiClientError } from "../src/editing-client.js";
import type { EditingApiClient, EditingLivePreviewSnapshot } from "../src/editing-client.js";
import { managedLivePreviewPageUrl } from "./managed-live-preview-links.js";

function client(siteId: string): EditingApiClient {
  return createPageEditingApiClient({ origin: window.location.origin, siteId, basePath: "/api/edit/v1", credentials: "same-origin", preferLegacyDiscovery: true });
}

/** 認証済みのStudioから共有リンクを読み取る。URLは画面内だけに保持し、ログや永続領域へ書かない。 */
export function useManagedLivePreviewUrl(siteId: string): string | null | undefined {
  const api = useMemo(() => client(siteId), [siteId]);
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    void api.readSiteLivePreview(controller.signal)
      .then((snapshot) => { if (!controller.signal.aborted) setUrl(snapshot.enabled ? snapshot.url : null); })
      .catch(() => { if (!controller.signal.aborted) setUrl(null); });
    return () => controller.abort();
  }, [api]);
  return url;
}

export function ManagedLivePreviewToolbarLink({ siteId, path, cmsList = false }: { readonly siteId: string; readonly path?: string | null; readonly cmsList?: boolean }) {
  const url = useManagedLivePreviewUrl(siteId);
  const target = url ? managedLivePreviewPageUrl(url, path ?? "/") : null;
  if (target) {
    const title = cmsList ? "CMS一覧をライブプレビューで開く" : "開いているページをライブプレビューで開く";
    return <a href={target} target="_blank" rel="noreferrer" className={cmsList ? "e-cms-preview-link" : undefined} aria-label={title} title={title}>{cmsList ? "一覧プレビュー ↗" : "↗"}</a>;
  }
  const label = url === undefined ? "確認中…" : url === null ? "プレビューリンク未発行" : "ページURLを確認できません";
  const title = url === undefined ? "共有プレビューの状態を確認しています。"
    : url === null ? "プロジェクト設定で共有プレビューを発行してください。" : "このページの共有プレビュー URL を作成できません。";
  return <span className="e-live-preview-status" role="status" title={title}>{label}</span>;
}

type State = { readonly status: "loading" } | { readonly status: "unsupported" } | { readonly status: "error" }
  | { readonly status: "ready"; readonly snapshot: EditingLivePreviewSnapshot; readonly canManage: boolean };

function errorMessage(error: unknown): string {
  if (error instanceof EditingApiClientError) {
    if (error.code === "authentication_required") return "セッションが切れました。ページを読み込み直してください。";
    if (error.status === 404) return "共有プレビューを利用できません。";
  }
  return "共有プレビューの状態を取得できませんでした。時間をおいて再度お試しください。";
}

export function ManagedLivePreviewSettings({ project, expire }: { readonly project: Project; readonly expire: () => void }) {
  const api = useMemo(() => client(project.site.id), [project.site.id]);
  const [state, setState] = useState<State>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const load = useCallback(async (signal?: AbortSignal) => {
    setState({ status: "loading" });
    try {
      const discovery = await api.discover(signal);
      const snapshot = await api.readSiteLivePreview(signal);
      const canManage = discovery.operations.some((operation) => operation.id === "site.live-preview.issue")
        && discovery.operations.some((operation) => operation.id === "site.live-preview.disable");
      setState({ status: "ready", snapshot, canManage });
    } catch (error) {
      if (signal?.aborted) return;
      if (error instanceof EditingApiClientError && error.code === "authentication_required") { expire(); return; }
      setState(error instanceof EditingApiClientError && error.status === 404 ? { status: "unsupported" } : { status: "error" });
      setMessage(errorMessage(error));
    }
  }, [api, expire]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const mutate = async (action: "issue" | "disable") => {
    if (state.status !== "ready" || !state.canManage || busy) return;
    if (action === "issue" && state.snapshot.enabled && !window.confirm("新しいリンクを発行すると、現在のリンクはすぐに使えなくなります。続けますか？")) return;
    if (action === "disable" && !window.confirm("共有リンクを無効にしますか？リンクを知っている人は、以後下書きを見られなくなります。")) return;
    setBusy(true);
    setMessage("");
    try {
      const result = action === "issue"
        ? await api.issueSiteLivePreview({ expectedVersion: state.snapshot.version })
        : await api.disableSiteLivePreview({ expectedVersion: state.snapshot.version });
      if (result.status === "conflict") setMessage("設定が同時に変更されました。最新の状態を読み直しました。");
      else setMessage(action === "issue" ? "共有リンクを発行しました。安全な方法で共有してください。" : "共有リンクを無効にしました。");
      await load();
    } catch (error) {
      if (error instanceof EditingApiClientError && error.code === "authentication_required") expire();
      else if (error instanceof EditingApiClientError && error.status === 403) setMessage("共有リンクを変更できるのはオーナーだけです。");
      else setMessage("共有プレビューを変更できませんでした。最新の状態を確認して再度お試しください。");
      await load();
    } finally { setBusy(false); }
  };

  return <section className="studio-live-preview" aria-label="下書きの共有プレビュー">
    <div className="studio-section-heading"><div><h2>下書きの共有プレビュー</h2><p>{project.site.name}</p></div></div>
    <p className="studio-help">有効なリンクを知っている人は、公開前の最新の下書きを閲覧できます。ページを検索結果に出さず、フォームの送信や埋め込みの再生はできません。共有を終えたらリンクを無効にしてください。</p>
    {message && <p className="studio-message" role="status">{message}</p>}
    {state.status === "loading" && <p className="studio-help" aria-live="polite">共有リンクの状態を確認しています。</p>}
    {state.status === "error" && <div><p role="alert">{message || "共有プレビューの状態を取得できませんでした。"}</p><button type="button" className="studio-secondary" onClick={() => void load()}>再試行</button></div>}
    {state.status === "unsupported" && <p role="status">このサイトでは共有プレビューを利用できません。</p>}
    {state.status === "ready" && <>
      <p className="studio-live-preview-state" role="status">{state.snapshot.enabled ? "共有リンクは有効です。" : "共有リンクは発行されていません。"}</p>
      {state.snapshot.enabled && state.snapshot.url && <div className="studio-copy">
        <label><span>共有リンク</span><input readOnly value={state.snapshot.url} onFocus={(event) => event.currentTarget.select()} /></label>
        <button type="button" className="studio-secondary" onClick={() => { void navigator.clipboard.writeText(state.snapshot.url!).then(() => setMessage("共有リンクをコピーしました。安全な方法で共有してください。")).catch(() => setMessage("URL 欄を選択してコピーしてください。")); }}>コピー</button>
        <a href={state.snapshot.url} target="_blank" rel="noreferrer">開く</a>
      </div>}
      {state.snapshot.enabled && state.snapshot.issuedAt && <p className="studio-help">発行日時: {new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" }).format(new Date(state.snapshot.issuedAt))}</p>}
      {state.canManage ? <div className="studio-live-preview-actions">
        <button type="button" disabled={busy} onClick={() => void mutate("issue")}>{busy ? "処理中…" : state.snapshot.enabled ? "新しいリンクを発行" : "共有リンクを発行"}</button>
        {state.snapshot.enabled && <button type="button" className="studio-danger" disabled={busy} onClick={() => void mutate("disable")}>リンクを無効にする</button>}
      </div> : <p className="studio-help">リンクの発行と無効化はオーナーが行います。</p>}
    </>}
  </section>;
}
