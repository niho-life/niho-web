import { uiColor } from "../src/ui-tokens.js";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { sameTarget } from "../src/editor-model.js";
import type { EditorBlockEdit, EditorBlockRegistry, EditorBlockSettingsProps, EditorTarget } from "../src/editor-types.js";
import type { PublicPropValue, StyleValue } from "../src/types.js";
import { api, ApiError, record } from "./api-client.js";
import { MANAGED_EMBED_REF, NIHO_ORIGIN, managedEmbedContract, managedEmbedPreviewUrl, nihoEmbedTarget, parseManagedEmbedSample,
  serializeManagedEmbedLook, type ManagedEmbedSample } from "./managed-embed-contract.js";
import { embedSizeCss, ManagedEmbedCodeError, parseManagedEmbedCode, serializeManagedEmbedCode, type ManagedEmbedCode } from "./managed-embed-code.js";

type EmbedSamples = ReadonlyMap<string, ManagedEmbedSample>;
export const ManagedEmbedSamplesContext = createContext<{ readonly samples: EmbedSamples; readonly target?: EditorTarget } | undefined>(undefined);
export const ManagedEmbedCanvasContext = createContext<{ readonly samples: EmbedSamples; readonly target: EditorTarget } | undefined>(undefined);
type OnEmbedConnection = (target: EditorTarget, refId: string, sample: ManagedEmbedSample) => void;

function codeProblem(error: unknown): string {
  return error instanceof ManagedEmbedCodeError ? error.message : "コードを読み取れません。NIHO が発行したコードを確認してください。";
}

function checkCode(code: string): { value?: ManagedEmbedCode; error?: string } {
  try { return { value: parseManagedEmbedCode(code) }; }
  catch (error) { return { error: codeProblem(error) }; }
}

function registeredPreviewSrc(base: string, target: EditorTarget, refId: string, background: "white" | "transparent",
  accent?: string | null, look?: ManagedEmbedCode["look"]) {
  const query = new URLSearchParams({ refId, locale: target.locale, background });
  if (accent !== undefined) query.set("accent", accent ?? "");
  if (look !== undefined) query.set("look", serializeManagedEmbedLook(look));
  return `${base}/${encodeURIComponent(target.pageId)}/embed-preview?${query}`;
}

export function EmbedFormPreview({ src, height, canvas = false }: { src: string; height: number; canvas?: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  useEffect(() => {
    const previewWindow = frame.current?.ownerDocument.defaultView;
    if (!previewWindow) return;
    const timer = previewWindow.setTimeout(() => setStatus("unavailable"), 10000);
    const ready = (event: MessageEvent) => {
      if (event.origin !== NIHO_ORIGIN || event.source !== frame.current?.contentWindow ||
        event.data?.type !== "niho-studio-embed-preview-ready" || event.data.version !== 1) return;
      previewWindow.clearTimeout(timer);
      setStatus("ready");
    };
    previewWindow.addEventListener("message", ready);
    return () => { previewWindow.removeEventListener("message", ready); previewWindow.clearTimeout(timer); };
  }, []);
  return <>
    <iframe ref={frame} src={src} title="NIHO フォームのプレビュー" sandbox="allow-scripts allow-same-origin"
      aria-hidden={canvas || status !== "ready"} tabIndex={!canvas && status === "ready" ? 0 : -1} inert={canvas}
      style={{ display: "block", visibility: status === "ready" ? "visible" : "hidden", width: "100%", height, border: 0, background: "transparent",
        ...(canvas ? { position: "absolute", inset: 0, pointerEvents: "none" } : {}) }} />
    {status !== "ready" && <div className="studio-embed-preview-status" role="status"
      style={canvas ? { padding: 12, color: uiColor.text } : undefined}>
      {status === "loading" ? "プレビューを読み込んでいます…" : "フォームを表示できません。接続設定とNIHOのログイン状態を確認してください。"}
    </div>}
  </>;
}

function EmbedCodeDialog({ node, target, disabled, apply, slotStyle, notify, base, onConnection, sample, close }: EditorBlockSettingsProps & {
  base: string; onConnection: OnEmbedConnection; sample?: ManagedEmbedSample; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), pending = useRef<AbortController | null>(null);
  const frame = slotStyle("frame"), refId = typeof node.props.refId === "string" && MANAGED_EMBED_REF.test(node.props.refId) ? node.props.refId : undefined;
  const initialHeight = Number(node.props.initialHeight), initialBackground = node.props.background === "transparent" ? "transparent" : "white";
  const initialAutoHeight = node.props.autoHeight !== false;
  const [originalSrc, setOriginalSrc] = useState<string>();
  const [loadingSource, setLoadingSource] = useState(!!refId);
  const [code, setCode] = useState("");
  const [wrap, setWrap] = useState(false), [autoUpdate, setAutoUpdate] = useState(true);
  const [manualCode, setManualCode] = useState("");
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const checked = useMemo(() => checkCode(code), [code]);
  const previewCode = autoUpdate ? code : manualCode;
  const preview = useMemo(() => checkCode(previewCode).value, [previewCode]);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    element?.querySelector("textarea")?.focus();
    return () => { pending.current?.abort(); if (element?.open) element.close(); };
  }, []);
  useEffect(() => {
    if (!refId) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ refId, locale: target.locale });
    void api(`${base}/${encodeURIComponent(target.pageId)}/embed-connection?${query}`, { signal: controller.signal })
      .then((value) => {
        if (controller.signal.aborted) return;
        const { src } = record(value);
        if (typeof src !== "string" || !nihoEmbedTarget(src)) throw new Error("invalid_response");
        const initialCode = serializeManagedEmbedCode({ src, elementId: node.id, height: initialHeight, autoHeight: initialAutoHeight, background: initialBackground,
          locale: target.locale, ...(frame.width === undefined ? {} : { width: frame.width }),
          ...(frame.borderRadius === undefined ? {} : { borderRadius: frame.borderRadius }) });
        setOriginalSrc(src);
        setCode(initialCode);
        setManualCode(initialCode);
      })
      .catch(() => { if (!controller.signal.aborted) setError("埋め込みコードを読み込めませんでした。NIHOで発行したコードを貼り付けて接続し直せます。"); })
      .finally(() => {
        if (controller.signal.aborted) return;
        setLoadingSource(false);
        window.requestAnimationFrame(() => dialog.current?.querySelector("textarea")?.focus());
      });
    return () => controller.abort();
  }, [base, refId, target.pageId, target.locale, node.id, frame.width, frame.borderRadius, initialHeight, initialBackground, initialAutoHeight]);
  const cancel = () => { if (!busy) close(); };

  async function save() {
    const parsed = checked.value;
    if (!parsed || pending.current || disabled) return;
    const controller = new AbortController(); pending.current = controller; setBusy(true); setError("");
    try {
      let nextRef = refId, nextSample = sample;
      const requestedAccent = parsed.accent;
      const requestedLook = parsed.look;
      const sourceChanged = parsed.source.kind === "url" ? parsed.source.src !== originalSrc : parsed.source.refId !== refId;
      const accentChanged = requestedAccent !== undefined && (requestedAccent ?? undefined) !== sample?.accent;
      const lookChanged = requestedLook !== undefined && JSON.stringify(requestedLook) !== JSON.stringify(sample?.look ?? {});
      if (sourceChanged || accentChanged || lookChanged) {
        const body = {
          locale: target.locale,
          ...(parsed.source.kind === "url" ? { src: parsed.source.src } : { refId: parsed.source.refId }),
          ...(requestedAccent === undefined ? {} : { accent: requestedAccent }),
          ...(requestedLook === undefined ? {} : { look: requestedLook })
        };
        const response = record(await api(`${base}/${encodeURIComponent(target.pageId)}/embed-connection`, { method: "POST", body, signal: controller.signal }));
        if (controller.signal.aborted) return;
        if (typeof response.refId !== "string" || !MANAGED_EMBED_REF.test(response.refId)) throw new Error("invalid_response");
        nextRef = response.refId;
        nextSample = parseManagedEmbedSample(response.sample);
      }
      const edits: EditorBlockEdit[] = [];
      if (nextRef !== refId) edits.push({ type: "prop", name: "refId", value: nextRef });
      if (parsed.height !== undefined && parsed.height !== initialHeight) edits.push({ type: "prop", name: "initialHeight", value: parsed.height });
      const autoHeight = parsed.autoHeight ?? (parsed.height === undefined ? initialAutoHeight : parsed.height === initialHeight);
      if (autoHeight !== initialAutoHeight) edits.push({ type: "prop", name: "autoHeight", value: autoHeight });
      if (parsed.background !== undefined && parsed.background !== initialBackground) edits.push({ type: "prop", name: "background", value: parsed.background });
      const styles: { width?: StyleValue; borderRadius?: StyleValue } = {};
      if (parsed.width !== undefined && embedSizeCss("width", parsed.width) !== embedSizeCss("width", frame.width)) styles.width = parsed.width;
      if (parsed.borderRadius !== undefined && embedSizeCss("borderRadius", parsed.borderRadius) !== embedSizeCss("borderRadius", frame.borderRadius)) styles.borderRadius = parsed.borderRadius;
      if (Object.keys(styles).length) edits.push({ type: "slotStyle", slot: "frame", values: styles });
      if (edits.length) {
        const problem = apply(edits);
        if (problem) { setError(problem); return; }
        if (nextRef && nextSample) onConnection(target, nextRef, nextSample);
        notify("埋め込みコードを下書きに反映しました。");
      }
      close();
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(failure instanceof ApiError && failure.code === "embed_origin_not_allowed" ? "埋め込み先をプロジェクトの公開配信設定で許可してください。"
        : failure instanceof ApiError && failure.code === "invalid_embed_url" ? "NIHO で発行した埋め込みURLと、このページの公開先を確認してください。"
          : failure instanceof ApiError && failure.code === "forbidden" ? "このページの接続ではありません。現在の埋め込みコードから編集してください。" : "埋め込みコードを保存できませんでした。接続状態を確認してください。");
    } finally { pending.current = null; if (!controller.signal.aborted) setBusy(false); }
  }

  const previewBackground = preview?.background ?? initialBackground;
  let previewSrc: string | undefined;
  if (preview?.source.kind === "url" && preview.source.src !== originalSrc) {
    const source = nihoEmbedTarget(preview.source.src);
    if (source) previewSrc = managedEmbedPreviewUrl(source.url, target.locale, previewBackground, preview.accent, preview.look).href;
  } else if (preview) {
    const previewRef = preview.source.kind === "ref" ? preview.source.refId : refId;
    if (previewRef) previewSrc = registeredPreviewSrc(base, target, previewRef, previewBackground, preview.accent, preview.look);
  }
  const message = error || (code.trim() ? checked.error : "");
  return <dialog ref={dialog} className="studio-embed-code-dialog" aria-labelledby="studio-embed-code-title" onCancel={(event) => { event.preventDefault(); event.stopPropagation(); cancel(); }}
    onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); } }}>
    <div className="studio-embed-code-layout">
      <header><h2 id="studio-embed-code-title">埋め込みコードを編集</h2><button type="button" className="studio-embed-close" aria-label="閉じる" disabled={busy} onClick={cancel}>×</button></header>
      <div className="studio-embed-code-grid">
        <section className="studio-embed-code-source" aria-label="埋め込みコード">
          <div className="studio-embed-code-toolbar">
            <label htmlFor="studio-embed-code">コード</label>
            <label className="studio-embed-toggle">折り返し<input type="checkbox" role="switch" checked={wrap} onChange={(event) => setWrap(event.target.checked)} /></label>
          </div>
          <textarea id="studio-embed-code" value={code} wrap={wrap ? "soft" : "off"} spellCheck={false} autoComplete="off" disabled={busy || disabled || loadingSource}
            maxLength={30000} onChange={(event) => { setCode(event.target.value); setError(""); }} />
          {message ? <p className="e-error" role="alert">{message}</p> :
            <small>{loadingSource ? "埋め込みコードを読み込んでいます…" : originalSrc
              ? "width と height で枠のサイズを変更できます。height を変更すると高さが固定されます。読み込み用スクリプトは保存時に再生成されます。"
              : "NIHOで発行した埋め込みコードかURLを貼り付けてください。"}</small>}
        </section>
        <section className="studio-embed-code-preview" aria-label="プレビュー">
          <div className="studio-embed-code-toolbar"><strong>プレビュー</strong>
            <label className="studio-embed-toggle">自動更新<input type="checkbox" role="switch" checked={autoUpdate} onChange={(event) => {
              if (!event.target.checked) setManualCode(code);
              setAutoUpdate(event.target.checked);
            }} /></label>
            <button type="button" disabled={autoUpdate || !checked.value || code === manualCode} onClick={() => setManualCode(code)}>更新</button>
          </div>
          <div className="studio-embed-preview-stage">
            {preview && previewSrc ? <div className="studio-embed-preview-frame" style={{ width: embedSizeCss("width", preview.width ?? frame.width),
              borderRadius: embedSizeCss("borderRadius", preview.borderRadius ?? frame.borderRadius),
              background: previewBackground === "transparent" ? uiColor.textSub : uiColor.bg }}>
              <EmbedFormPreview key={previewSrc} src={previewSrc} height={preview.height ?? initialHeight} />
            </div> : <p className="studio-embed-preview-empty">{loadingSource ? "プレビューを読み込んでいます…" : "有効な埋め込みコードを入力するとプレビューが表示されます。"}</p>}
          </div>
          <small>フォームの入力や送信は公開ページで確認できます。</small>
        </section>
      </div>
      <footer><button type="button" disabled={busy} onClick={cancel}>キャンセル</button><button type="button" className="e-primary" disabled={busy || disabled || !checked.value} onClick={() => void save()}>{busy ? "接続を確認中…" : "保存"}</button></footer>
    </div>
  </dialog>;
}

function EmbedConnection(props: EditorBlockSettingsProps & { base: string; onConnection: OnEmbedConnection }) {
  const context = useContext(ManagedEmbedSamplesContext), [open, setOpen] = useState(false);
  const refId = typeof props.node.props.refId === "string" ? props.node.props.refId : undefined;
  const sample = refId && context && (!context.target || sameTarget(context.target, props.target)) ? context.samples.get(refId) : undefined;
  return <div className="e-block-settings">
    <div className="studio-embed-entry">
      <span>埋め込みコード</span>
      <button type="button" className="studio-embed-open" aria-haspopup="dialog" disabled={props.disabled} onClick={() => setOpen(true)}>
        <code aria-hidden="true">&lt;iframe&gt;</code><span>エディタを開く</span>
      </button>
    </div>
    {open && <EmbedCodeDialog {...props} base={props.base} onConnection={props.onConnection} {...(sample ? { sample } : {})} close={() => setOpen(false)} />}
  </div>;
}

function ManagedEmbedCanvas({ refId, initialHeight, background, base }: Record<string, PublicPropValue> & { base: string }) {
  const canvas = useContext(ManagedEmbedCanvasContext);
  const previewBackground = background === "transparent" ? "transparent" : "white";
  const height = Number(initialHeight);
  const src = typeof refId === "string" && canvas?.samples.has(refId)
    ? registeredPreviewSrc(base, canvas.target, refId, previewBackground) : undefined;
  return <div data-nw-slot="frame" style={{
    minHeight: height, position: "relative", overflow: "hidden",
    background: src ? previewBackground : uiColor.surface2,
    outline: `1px solid ${uiColor.borderStrong}`, outlineOffset: -1
  }}>
    {/* 幅の指定がない場合も、横並びの中で選択できる枠を確保する。 */}
    <div aria-hidden="true" style={{ width: 300, maxWidth: "100%" }} />
    {src ? <EmbedFormPreview key={src} src={src} height={height} canvas /> : <div style={{ padding: 12, color: uiColor.text }}>
      {refId ? "NIHO フォーム" : "NIHO の埋め込み URL を設定してください。"}
    </div>}
  </div>;
}

export function managedEditorBlocks(base: string, onConnection: OnEmbedConnection): EditorBlockRegistry {
  return { ManagedEmbed: {
    ...managedEmbedContract, label: "NIHO フォーム", component: (props) => <ManagedEmbedCanvas {...props} base={base} />,
    defaultProps: { background: "white", initialHeight: 720 }, previewUsesFrameScripts: true,
    settingsLabel: "埋め込み", settingsSlot: "frame",
    settings: (props) => <EmbedConnection key={`${props.target.pageId}:${props.target.locale}:${props.node.id}`} {...props} base={base} onConnection={onConnection} />
  } };
}
