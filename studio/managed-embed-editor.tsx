import { uiColor } from "../src/ui-tokens.js";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { EditorBlockRegistry, EditorBlockSettingsProps, EditorTarget } from "../src/editor-types.js";
import type { PublicPropValue } from "../src/types.js";
import { api, ApiError, record } from "./api-client.js";
import { isManagedEmbedSample, MANAGED_EMBED_REF, managedEmbedContract, type ManagedEmbedSample } from "./managed-embed-contract.js";

type EmbedSamples = ReadonlyMap<string, ManagedEmbedSample>;
export const ManagedEmbedSamplesContext = createContext<{ readonly samples: EmbedSamples; readonly locale: string } | undefined>(undefined);
type OnEmbedConnection = (target: EditorTarget, refId: string, sample: ManagedEmbedSample) => void;

function EmbedConnection({ node, target, disabled, setProp, notify, base, onConnection }: EditorBlockSettingsProps & { base: string; onConnection: OnEmbedConnection }) {
  const [src, setSrc] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function connect() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = record(await api(`${base}/${encodeURIComponent(target.pageId)}/embed-connection`, {
        method: "POST", body: { src: src.trim(), locale: target.locale }, signal: controller.signal
      }));
      if (controller.signal.aborted) return;
      if (typeof response.refId !== "string" || !MANAGED_EMBED_REF.test(response.refId)) throw new Error();
      if (isManagedEmbedSample(response.sample)) onConnection(target, response.refId, response.sample);
      setProp("refId", response.refId);
      setSrc("");
      notify("接続設定を保存しました。ページを公開すると反映されます。");
    } catch (error) {
      if (controller.signal.aborted) return;
      setError(error instanceof ApiError && error.code === "embed_origin_not_allowed"
        ? "埋め込み先をプロジェクトの公開配信設定で許可してください。"
        : error instanceof ApiError && error.code === "invalid_embed_url"
          ? "NIHO で発行した埋め込み URL と、設定した公開先を確認してください。"
          : "接続設定を保存できませんでした。");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="e-block-settings">
    <label className="e-field"><span>NIHO の埋め込み URL</span>
      <input value={src} maxLength={8192} autoComplete="off" spellCheck={false} disabled={disabled || busy} onChange={(event) => setSrc(event.target.value)} />
    </label>
    <button type="button" className="e-primary" disabled={disabled || busy || !src.trim()} onClick={() => void connect()}>{node.props.refId ? "接続を更新" : "接続"}</button>
    {error && <p className="e-error" role="alert">{error}</p>}
    {node.props.refId && <p className="e-help">URL の形式を確認済みです。公開ページで動作を確認してください。</p>}
    <label className="e-field"><span>背景</span><select disabled={disabled} value={String(node.props.background)} onChange={(event) => setProp("background", event.target.value)}>
      <option value="white">白</option><option value="transparent">透明</option>
    </select></label>
    <label className="e-field"><span>読込前の高さ（px）</span><input type="number" min={240} max={1600} value={Number(node.props.initialHeight)} disabled={disabled}
      onChange={(event) => setProp("initialHeight", Math.min(1600, Math.max(240, Number(event.target.value) || 720)))} /></label>
  </div>;
}

const sampleCopy = {
  ja: {
    note: "表示見本（入力・送信はできません）", submit: "送信する",
    inquiry: { title: "お問い合わせフォーム", fields: ["お名前", "メールアドレス", "お問い合わせ内容"] },
    rental: { title: "貸切予約フォーム", fields: ["お名前", "メールアドレス", "ご希望の日付", "ご希望の時間帯", "ご利用人数", "ご利用目的・ご相談内容"] }
  },
  en: {
    note: "Layout sample. Input and submission are disabled.", submit: "Send",
    inquiry: { title: "Contact form", fields: ["Name", "Email address", "Message"] },
    rental: { title: "Private rental form", fields: ["Name", "Email address", "Preferred date", "Preferred time", "Number of guests", "Purpose or questions"] }
  }
};

function ManagedEmbedCanvas({ refId, background, initialHeight }: Record<string, PublicPropValue>) {
  const context = useContext(ManagedEmbedSamplesContext);
  const kind = typeof refId === "string" ? context?.samples.get(refId) : undefined;
  const height = Number(initialHeight);
  if (!kind || !context) return <div data-nw-slot="frame" style={{ minHeight: height }} role="status">
    {refId ? "NIHO フォーム（公開先で表示）" : "NIHO の埋め込み URL を設定してください。"}
  </div>;

  const { [kind]: sample, note, submit } = /^en(?:-|$)/iu.test(context.locale) ? sampleCopy.en : sampleCopy.ja;
  // 枠の幅・初期高さを保つ。狭い枠では見本だけを折り返し、短い枠では見本内をスクロールできる。
  return <div data-nw-slot="frame" data-managed-embed-sample={kind}
    style={{ minHeight: height, position: "relative", background: background === "transparent" ? "transparent" : uiColor.bg }}>
    <div role="group" aria-label={sample.title} style={{ position: "absolute", inset: 0, overflow: "auto", borderRadius: "inherit",
      color: uiColor.text, fontSize: 14, lineHeight: 1.5, boxSizing: "border-box", padding: "clamp(12px, 4%, 24px)" }}>
      <div style={{ maxWidth: 640, marginInline: "auto" }}>
        <div style={{ marginBlockEnd: 14 }}>
          <strong style={{ fontSize: 18 }}>{sample.title}</strong>
          <div style={{ fontSize: 12, color: uiColor.textSub }}>{note}</div>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
          {sample.fields.map((label, index) => {
            const message = index === sample.fields.length - 1;
            return <div key={label} style={{ flex: message ? "1 1 100%" : "1 1 180px", minWidth: 0 }}>
              <div style={{ marginBlockEnd: 4, overflowWrap: "anywhere" }}>{label}</div>
              <div aria-hidden="true" style={{ minHeight: message ? 82 : 34, border: `1px solid ${uiColor.border}`, borderRadius: 5, background: uiColor.bg }} />
            </div>;
          })}
        </div>
        <span style={{ display: "inline-block", marginBlockStart: 14, padding: "7px 18px", borderRadius: 6,
          background: uiColor.accent, color: uiColor.onAccent, fontWeight: 600 }}>{submit}</span>
      </div>
    </div>
  </div>;
}

export function managedEditorBlocks(base: string, onConnection: OnEmbedConnection): EditorBlockRegistry {
  return { ManagedEmbed: {
    ...managedEmbedContract,
    label: "NIHO フォーム",
    component: ManagedEmbedCanvas,
    defaultProps: { background: "white", initialHeight: 720 },
    settings: (props) => <EmbedConnection key={`${props.target.pageId}:${props.target.locale}:${props.node.id}`} {...props} base={base} onConnection={onConnection} />
  } };
}
