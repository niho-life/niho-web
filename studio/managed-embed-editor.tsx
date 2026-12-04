import { uiColor } from "../src/ui-tokens.js";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { sameTarget } from "../src/editor-model.js";
import type { EditorBlockEdit, EditorBlockRegistry, EditorBlockSettingsProps, EditorTarget } from "../src/editor-types.js";
import type { PublicPropValue, StyleValue } from "../src/types.js";
import { api, ApiError, record } from "./api-client.js";
import { MANAGED_EMBED_REF, NIHO_ORIGIN, managedEmbedContract, managedEmbedPreviewUrl, nihoEmbedTarget, parseManagedEmbedSample, type ManagedEmbedSample, type ManagedEmbedSampleKind } from "./managed-embed-contract.js";
import { embedSizeCss, ManagedEmbedCodeError, parseManagedEmbedCode, serializeManagedEmbedCode, type ManagedEmbedCode } from "./managed-embed-code.js";

type EmbedSamples = ReadonlyMap<string, ManagedEmbedSample>;
export const ManagedEmbedSamplesContext = createContext<{ readonly samples: EmbedSamples; readonly locale: string; readonly target?: EditorTarget } | undefined>(undefined);
type OnEmbedConnection = (target: EditorTarget, refId: string, sample: ManagedEmbedSample) => void;

const sampleCopy = {
  ja: {
    note: "表示見本（入力・送信はできません）", submit: "送信する",
    inquiry: { title: "お問い合わせフォーム", fields: ["お名前", "メールアドレス", "お問い合わせ内容"] },
    rental: { title: "貸切予約フォーム", fields: ["お名前", "メールアドレス", "ご希望の日付", "ご希望の時間帯", "ご利用人数", "ご利用目的・ご相談内容"] },
    dropin: { title: "お試し利用フォーム", fields: ["お名前", "メールアドレス", "ご希望の日付", "ご希望の時間", "ご利用人数", "ご相談内容"] }
  },
  en: {
    note: "Layout sample. Input and submission are disabled.", submit: "Send",
    inquiry: { title: "Contact form", fields: ["Name", "Email address", "Message"] },
    rental: { title: "Private rental form", fields: ["Name", "Email address", "Preferred date", "Preferred time", "Number of guests", "Purpose or questions"] },
    dropin: { title: "Trial visit form", fields: ["Name", "Email address", "Preferred date", "Preferred time", "Number of guests", "Questions"] }
  }
};

function Sample({ kind, locale, background, height, accent }: { kind: ManagedEmbedSampleKind; locale: string; background: "white" | "transparent"; height: number; accent?: string }) {
  const { [kind]: sample, note, submit } = /^en(?:-|$)/iu.test(locale) ? sampleCopy.en : sampleCopy.ja;
  return <div data-managed-embed-sample={kind} style={{ minHeight: height, position: "relative", background: background === "transparent" ? "transparent" : uiColor.bg }}>
    <div role="group" aria-label={sample.title} style={{ position: "absolute", inset: 0, overflow: "auto", borderRadius: "inherit",
      color: uiColor.text, fontSize: 14, lineHeight: 1.5, boxSizing: "border-box", padding: "clamp(12px, 4%, 24px)" }}>
      <div style={{ maxWidth: 640, marginInline: "auto" }}>
        <div style={{ marginBlockEnd: 14 }}><strong style={{ fontSize: 18 }}>{sample.title}</strong><div style={{ fontSize: 12, color: uiColor.textSub }}>{note}</div></div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>{sample.fields.map((label, index) => {
          const message = index === sample.fields.length - 1;
          return <div key={label} style={{ flex: message ? "1 1 100%" : "1 1 180px", minWidth: 0 }}><div style={{ marginBlockEnd: 4, overflowWrap: "anywhere" }}>{label}</div>
            <div aria-hidden="true" style={{ minHeight: message ? 82 : 34, border: `1px solid ${uiColor.border}`, borderRadius: 5, background: uiColor.bg }} /></div>;
        })}</div>
        <span style={{ display: "inline-block", marginBlockStart: 14, padding: "7px 18px", borderRadius: 6,
          background: accent ? `#${accent}` : uiColor.accent, color: uiColor.onAccent, fontWeight: 600 }}>{submit}</span>
      </div>
    </div>
  </div>;
}

function codeProblem(error: unknown): string {
  return error instanceof ManagedEmbedCodeError ? error.message : "コードを読み取れません。NIHO が発行したコードを確認してください。";
}

function checkCode(code: string): { value?: ManagedEmbedCode; error?: string } {
  try { return { value: parseManagedEmbedCode(code) }; }
  catch (error) { return { error: codeProblem(error) }; }
}

function EmbedFormPreview({ src, height }: { src: string; height: number }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  useEffect(() => {
    const timer = window.setTimeout(() => setStatus("unavailable"), 10000);
    const ready = (event: MessageEvent) => {
      if (event.origin !== NIHO_ORIGIN || event.source !== frame.current?.contentWindow ||
        event.data?.type !== "niho-studio-embed-preview-ready" || event.data.version !== 1) return;
      window.clearTimeout(timer);
      setStatus("ready");
    };
    window.addEventListener("message", ready);
    return () => { window.removeEventListener("message", ready); window.clearTimeout(timer); };
  }, []);
  return <>
    <iframe ref={frame} src={src} title="NIHO フォームのプレビュー" sandbox="allow-scripts allow-same-origin"
      aria-hidden={status !== "ready"} tabIndex={status === "ready" ? 0 : -1}
      style={{ display: "block", visibility: status === "ready" ? "visible" : "hidden", width: "100%", height, border: 0 }} />
    {status !== "ready" && <div className="studio-embed-preview-status" role="status">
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
  const initialCode = useMemo(() => serializeManagedEmbedCode({ ...(refId ? { refId } : {}), ...(frame.width !== undefined ? { width: frame.width } : {}), height: initialHeight,
    ...(frame.borderRadius !== undefined ? { borderRadius: frame.borderRadius } : {}), background: initialBackground, ...(sample?.accent ? { accent: sample.accent } : {}) }),
    [refId, frame.width, frame.borderRadius, initialHeight, initialBackground, sample?.accent]);
  const [code, setCode] = useState(initialCode);
  const [wrap, setWrap] = useState(false), [autoUpdate, setAutoUpdate] = useState(true);
  const [manualCode, setManualCode] = useState(initialCode);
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
  const cancel = () => { if (!busy) close(); };

  async function save() {
    const parsed = checked.value;
    if (!parsed || pending.current || disabled) return;
    const controller = new AbortController(); pending.current = controller; setBusy(true); setError("");
    try {
      let nextRef = refId, nextSample = sample;
      const requestedAccent = parsed.accent;
      const sourceChanged = parsed.source.kind === "url" || parsed.source.refId !== refId;
      const accentChanged = (requestedAccent ?? undefined) !== sample?.accent;
      if (sourceChanged || accentChanged) {
        const body = parsed.source.kind === "url"
          ? { locale: target.locale, src: parsed.source.src, ...(requestedAccent === undefined ? {} : { accent: requestedAccent }) }
          : { locale: target.locale, refId: parsed.source.refId, accent: requestedAccent ?? null };
        const response = record(await api(`${base}/${encodeURIComponent(target.pageId)}/embed-connection`, { method: "POST", body, signal: controller.signal }));
        if (controller.signal.aborted) return;
        if (typeof response.refId !== "string" || !MANAGED_EMBED_REF.test(response.refId)) throw new Error("invalid_response");
        nextRef = response.refId;
        nextSample = parseManagedEmbedSample(response.sample);
      }
      const edits: EditorBlockEdit[] = [];
      if (nextRef !== refId) edits.push({ type: "prop", name: "refId", value: nextRef });
      if (parsed.height !== undefined && parsed.height !== initialHeight) edits.push({ type: "prop", name: "initialHeight", value: parsed.height });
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
  if (preview?.source.kind === "url") {
    const source = nihoEmbedTarget(preview.source.src);
    if (source) previewSrc = managedEmbedPreviewUrl(source.url, target.locale, previewBackground, preview.accent).href;
  } else if (preview?.source.kind === "ref") {
    const query = new URLSearchParams({ refId: preview.source.refId, locale: target.locale, background: previewBackground });
    if (preview.accent !== undefined) query.set("accent", preview.accent ?? "");
    previewSrc = `${base}/${encodeURIComponent(target.pageId)}/embed-preview?${query}`;
  }
  const message = error || (refId || code !== initialCode ? checked.error : "");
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
          <textarea id="studio-embed-code" value={code} wrap={wrap ? "soft" : "off"} spellCheck={false} autoComplete="off" disabled={busy || disabled}
            maxLength={30000} onChange={(event) => { setCode(event.target.value); setError(""); }} />
          {message ? <p className="e-error" role="alert">{message}</p> :
            <small>{refId ? "高さは読み込み後にフォームの内容に合わせて変わります。" : "NIHOで発行した埋め込みコードかURLを貼り付けてください。"}</small>}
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
            </div> : <p className="studio-embed-preview-empty">{refId ? "コードを修正するとプレビューが表示されます。" : "埋め込みコードを入力するとプレビューが表示されます。"}</p>}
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

function ManagedEmbedCanvas({ refId, background, initialHeight }: Record<string, PublicPropValue>) {
  const context = useContext(ManagedEmbedSamplesContext);
  const sample = typeof refId === "string" ? context?.samples.get(refId) : undefined;
  const height = Number(initialHeight);
  return <div data-nw-slot="frame" style={{
    minHeight: height, overflow: "hidden", background: uiColor.surface2,
    outline: `1px solid ${uiColor.borderStrong}`, outlineOffset: -1
  }}>
    {/* 見本の中身は絶対配置。iframe の既定幅を通常フローに置き、幅が未指定でも横並びの中で枠を確保する。 */}
    <div aria-hidden="true" style={{ width: 300, maxWidth: "100%" }} />
    {sample && context
      ? <Sample kind={sample.kind} locale={context.locale} background={background === "transparent" ? "transparent" : "white"}
        height={height} {...(sample.accent ? { accent: sample.accent } : {})} />
      : <div role="status" style={{ padding: 12, color: uiColor.text }}>
        {refId ? "NIHO フォーム（公開先で表示）" : "NIHO の埋め込み URL を設定してください。"}
      </div>}
  </div>;
}

export function managedEditorBlocks(base: string, onConnection: OnEmbedConnection): EditorBlockRegistry {
  return { ManagedEmbed: {
    ...managedEmbedContract, label: "NIHO フォーム", component: ManagedEmbedCanvas, defaultProps: { background: "white", initialHeight: 720 },
    settingsLabel: "埋め込み", settingsSlot: "frame",
    settings: (props) => <EmbedConnection key={`${props.target.pageId}:${props.target.locale}:${props.node.id}`} {...props} base={base} onConnection={onConnection} />
  } };
}
