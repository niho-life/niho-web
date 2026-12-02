/**
 * Studio 内サイトの CMS の画像の欄で開く、素材の小さな画面（#678）。STUDIO と同じく、上げた画像の一覧から選ぶか、新しく上げて選ぶ。
 * 共通のコレクション画面は adapter.chooseAsset でこの画面を開き、選んだ素材の参照を値にする。
 */
import { useEffect, useId, useRef, useState } from "react";
import { INSERTABLE_IMAGE_TYPES, assetKey, formatBytes, type AssetLibraryAdapter, type LibraryAsset } from "../src/assets.js";

const REJECTIONS = { type: "この形式の画像は上げられません。", size: "画像が大きすぎます。", permission: "画像を上げる権限がありません。",
  quota: "容量の上限に達しています。", scan: "画像を確かめられませんでした。", invalid: "画像を受け付けられませんでした。" } as const;

export function ManagedAssetPicker({ assets, siteId, onPick, onClose }: {
  readonly assets: AssetLibraryAdapter; readonly siteId: string;
  readonly onPick: (asset: LibraryAsset) => void; readonly onClose: () => void;
}) {
  const baseId = useId();
  const [items, setItems] = useState<readonly LibraryAsset[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [accept, setAccept] = useState<readonly string[]>(INSERTABLE_IMAGE_TYPES);
  const [maxBytes, setMaxBytes] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null), dialog = useRef<HTMLDivElement>(null);
  const load = (next: string | undefined, signal: AbortSignal) => assets.listAssets({ siteId, search: "", kind: "image", folderId: null, limit: 60, ...(next ? { cursor: next } : {}) }, signal)
    .then((result) => {
      if (signal.aborted) return;
      setItems((previous) => next ? [...previous, ...result.assets] : result.assets);
      setCursor(result.nextCursor);
      if (result.upload) { setAccept(result.upload.accept); setMaxBytes(result.upload.maxBytes); }
      setState("ready");
    }, () => { if (!signal.aborted) setState("error"); });
  useEffect(() => {
    const controller = new AbortController();
    void load(undefined, controller.signal);
    dialog.current?.focus();
    return () => controller.abort();
    // 開いたときに 1 回だけ読む
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assets, siteId]);
  const upload = async (file: File) => {
    // 送る前に形式と大きさを確かめる（大きな写真を全部送ってから断られないように）。
    if (!accept.includes(file.type)) { setMessage(REJECTIONS.type); return; }
    if (maxBytes !== null && file.size > maxBytes) { setMessage(REJECTIONS.size); return; }
    setBusy(true); setMessage("");
    try {
      const result = await assets.uploadAsset({ siteId, folderId: null, file, name: file.name || "image", mimeType: file.type, bytes: file.size, provider: "studio-upload" }, new AbortController().signal);
      if (result.status === "uploaded") onPick(result.asset);
      else setMessage(REJECTIONS[result.reason]);
    } catch { setMessage("画像を上げられませんでした。時間をおいてもう一度試してください。"); }
    finally { setBusy(false); }
  };
  const images = items.filter((asset) => asset.kind === "image" && asset.status === "ready");
  return <div className="studio-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}>
    <div ref={dialog} className="studio-dialog studio-native-cms-settings studio-asset-picker" role="dialog" aria-modal="true" aria-labelledby={`${baseId}-title`} tabIndex={-1}
      onKeyDown={(event) => { if (event.key === "Escape" && !busy) { event.preventDefault(); onClose(); } }}>
      <header className="studio-native-cms-settings-head">
        <h2 id={`${baseId}-title`}>画像を選ぶ</h2>
        <button type="button" aria-label="閉じる" onClick={onClose} disabled={busy}>×</button>
      </header>
      <div>
        <button type="button" className="studio-native-cms-primary" disabled={busy} onClick={() => input.current?.click()}>{busy ? "上げています…" : "新しく上げる"}</button>
        <input ref={input} type="file" hidden accept={accept.join(",")} onChange={(event) => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = "";
          if (file) void upload(file);
        }} />
      </div>
      {message && <p role="alert">{message}</p>}
      {state === "loading" && <p role="status">読み込んでいます…</p>}
      {state === "error" && <p role="alert">画像の一覧を読み込めませんでした。</p>}
      {state === "ready" && !images.length && <p>上げた画像はまだありません。「新しく上げる」から選んでください。</p>}
      {images.length > 0 && <ul className="studio-asset-picker-grid" aria-label="上げた画像">
        {images.map((asset) => <li key={assetKey(asset)}>
          <button type="button" disabled={busy} onClick={() => onPick(asset)} title={asset.name}>
            <span className="studio-asset-picker-thumb">{asset.thumbnailUrl ? <img src={asset.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : null}</span>
            <span className="studio-asset-picker-name">{asset.name}</span>
            {asset.bytes > 0 && <small>{formatBytes(asset.bytes)}</small>}
          </button>
        </li>)}
      </ul>}
      {cursor && <div><button type="button" disabled={busy} onClick={() => void load(cursor, new AbortController().signal)}>さらに表示</button></div>}
    </div>
  </div>;
}
