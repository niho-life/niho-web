"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  collectionDateFromInput, collectionDateInputValue, galleryEntries, isDisplayableImageUrl, isRichTextLinkAllowed,
  type CollectionField, type CollectionGalleryEntry, type CollectionImageValue, type CollectionItemSummary, type CollectionLocation, type CollectionUploadRejectReason, type CollectionValue,
} from "./collection-model.js";
import { Icon, MenuButton, zoneLabel } from "./collection-ui.js";

/** ホストがリッチテキストの編集部品を差し替えるときに受け取るもの。 */
export type CollectionRichTextEditorProps = {
  /** 編集する要素の id（ラベルの htmlFor・公開前の focus に使う）。 */
  readonly id: string;
  readonly labelId: string;
  readonly describedBy: string | undefined;
  readonly invalid: boolean;
  readonly value: string;
  /** 変更のたびに呼ぶ。HTML は sanitize を通してから渡す。 */
  readonly onChange: (html: string) => void;
  readonly sanitize: (html: string) => string;
  /** 本文に入れる画像を上げる。だめなら error に理由の文。 */
  readonly uploadImage: (file: File) => Promise<{ readonly url: string; readonly width?: number; readonly height?: number } | { readonly error: string }>;
};

export const rejectMessages: Record<CollectionUploadRejectReason | "failed", string> = {
  type: "この種類のファイルは使えません。画像（JPEG・PNG・WebP など）を選んでください。",
  size: "画像が大きすぎます。小さくしてから選び直してください。",
  permission: "画像を上げる権限がありません。",
  invalid: "画像を読み込めませんでした。別の画像を選んでください。",
  unsupported: "本文には画像を入れられません。画像は画像の欄から選んでください。",
  failed: "画像を上げられませんでした。もう一度試してください。",
};

export type ReferenceCandidates =
  | { readonly status: "loading" | "error" | "forbidden" }
  | { readonly status: "ready"; readonly items: readonly CollectionItemSummary[] };

export type FieldContext = {
  readonly baseId: string;
  readonly timeZone: string;
  readonly pathPrefix: string | null;
  readonly isTitle: boolean;
  /** 公開中のアドレスの slug（変えると警告か、転送の選択を出す）。 */
  readonly publishedSlug: string | null;
  /** ホストが転送できる（capabilities.redirects）とき、公開中のアドレスを変えたら出す「前のアドレスから移す」の選択。 */
  readonly redirect: { readonly from: string; readonly checked: boolean; readonly onChange: (checked: boolean) => void } | null;
  /** 開いている項目（参照の候補から自分を外す）。 */
  readonly self: { readonly collectionId: string; readonly itemId: string };
  readonly imageSrc: (image: CollectionImageValue, width: number) => string | null;
  readonly upload: (file: File) => Promise<{ url: string; width?: number; height?: number } | { error: string }>;
  readonly uploadAsset: (file: File) => Promise<{ url?: string; reference?: { readonly provider: string; readonly id: string }; width?: number; height?: number } | { error: string }>;
  /** ホストの素材の画面を開いて選ぶ（adapter.chooseAsset）。無ければ null で、ファイルを選んで上げる。 */
  readonly chooseAsset: ((fieldKey: string) => Promise<{ reference: { readonly provider: string; readonly id: string }; url?: string; width?: number; height?: number } | { cancelled: true } | { error: string }>) | null;
  readonly references: (collectionId: string) => ReferenceCandidates;
  readonly retryReferences: (collectionId: string) => void;
  readonly renderRichText: ((props: CollectionRichTextEditorProps) => ReactNode) | undefined;
  readonly sanitize: (html: string) => string;
};

const idFor = (context: FieldContext, field: CollectionField, part: string) => `${context.baseId}-${field.key}-${part}`;
/** 項目の入力の id（公開前の focus に使う）。 */
export const fieldControlId = (baseId: string, key: string) => `${baseId}-${key}-control`;
const asString = (value: CollectionValue | undefined) => typeof value === "string" ? value : "";
const asList = (value: CollectionValue | undefined): readonly string[] => Array.isArray(value) ? (value as readonly unknown[]).filter((entry): entry is string => typeof entry === "string") : [];
const asImage = (value: CollectionValue | undefined): CollectionImageValue | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  return Array.isArray(value) ? null : value as CollectionImageValue;
};
const asLocation = (value: CollectionValue | undefined): CollectionLocation | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) && ("address" in value || "lat" in value) ? value as CollectionLocation : null;
/** 日本語入力の全角の数字・記号・区切りを半角にそろえる。 */
const halfWidth = (text: string) => text.normalize("NFKC").replace(/[\u2212\u2010-\u2015\u30fc]/gu, "-").replaceAll("、", ",");
/** 欄に出す数値の文字。`String` は 1e-6 未満を指数表記にし、欄の読み取りが受け付けないので、小数の表記にする（大きい側は 1e15 までで指数表記にならない）。 */
export function numberInputText(value: number): string {
  const text = String(value), small = /^(-?)(\d)(?:\.(\d+))?e-(\d+)$/u.exec(text);
  if (!small) return text;
  const [, sign, first, rest = "", exponent] = small;
  return `${sign}0.${"0".repeat(Number(exponent) - 1)}${first}${rest}`;
}
/** 数値の入力を読む。空は null、数字として読めなければ undefined。桁区切りの「,」は読み飛ばす。 */
export function parseNumberInput(text: string): number | null | undefined {
  const plain = halfWidth(text).replace(/[\s,]/gu, "");
  if (!plain) return null;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(plain)) return undefined;
  const value = Number(plain);
  return Number.isFinite(value) && Math.abs(value) <= 1e15 ? value : undefined;
}
/** 「緯度, 経度」の入力（地図アプリから貼った形）を読む。空は null、読めなければ undefined。 */
export function parseCoordinatesInput(text: string): { readonly lat: number; readonly lng: number } | null | undefined {
  const plain = halfWidth(text).trim().replace(/^\(|\)$/gu, "").trim();
  if (!plain) return null;
  const match = /^([+-]?\d+(?:\.\d+)?)\s*(?:,|\s)\s*([+-]?\d+(?:\.\d+)?)$/u.exec(plain);
  if (!match) return undefined;
  const lat = Number(match[1]), lng = Number(match[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : undefined;
}

export function FieldView({ field, value, error, context, onChange }: {
  field: CollectionField; value: CollectionValue | undefined; error: string | undefined; context: FieldContext; onChange: (value: CollectionValue) => void;
}) {
  const controlId = fieldControlId(context.baseId, field.key), labelId = idFor(context, field, "label");
  const hintId = idFor(context, field, "hint"), errorId = idFor(context, field, "error"), extraId = idFor(context, field, "extra");
  // 日時は欄の横に「日本時間」と短く添える（説明の段を欄ごとに繰り返さない）
  const extra = field.type === "slug" ? "半角の英数字・ハイフン・アンダースコア。" : null;
  const describedBy = [field.hint ? hintId : null, extra || field.type === "datetime" ? extraId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  const common = { id: controlId, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined, "aria-required": field.required ? true : undefined } as const;
  const labelText = <>{field.label}{field.required && <span className="cw-required">（必須）</span>}</>;
  // 1 つだけ選ぶ選択肢はプルダウン（ラベルを欄に結ぶ）。複数選ぶもの・画像・位置はまとまりに名前を付ける
  const grouped = field.type === "image" || field.type === "select" && field.multiple || field.type === "gallery" || field.type === "location";
  // はい/いいえは、項目名をチェックの横に出す。
  const label = field.type === "boolean" ? null : grouped ? <span className="cw-label" id={labelId}>{labelText}</span>
    : <label className={`cw-label${context.isTitle ? " cw-sr" : ""}`} id={labelId} htmlFor={controlId}>{labelText}</label>;
  let control: ReactNode;
  switch (field.type) {
    case "text": {
      const text = asString(value), length = [...text].length;
      control = <>
        {context.isTitle
          ? <TitleInput common={common} value={text} placeholder={field.placeholder ?? field.label} onChange={onChange} />
          : <input {...common} type="text" className="cw-input" value={text} placeholder={field.placeholder} autoComplete="off" onChange={(event) => onChange(event.target.value)} />}
        {field.maxLength !== undefined && <span className={`cw-counter${length > field.maxLength ? " cw-over" : ""}`} aria-hidden="true">{length} / {field.maxLength}</span>}
      </>;
      break;
    }
    case "longText": {
      const text = asString(value), length = [...text].length;
      control = <>
        <textarea {...common} className="cw-input cw-textarea" rows={field.rows} value={text} onChange={(event) => onChange(event.target.value)} />
        {field.maxLength !== undefined && <span className={`cw-counter${length > field.maxLength ? " cw-over" : ""}`} aria-hidden="true">{length} / {field.maxLength}</span>}
      </>;
      break;
    }
    case "url":
      control = <input {...common} type="url" className="cw-input" inputMode="url" autoCapitalize="off" spellCheck={false} value={asString(value)} placeholder={field.placeholder ?? "https://"} onChange={(event) => onChange(event.target.value)} />;
      break;
    case "slug": {
      const slug = asString(value);
      control = <>
        <div className="cw-slug">{context.pathPrefix !== null && <span aria-hidden="true">{context.pathPrefix}</span>}
          <input {...common} type="text" className="cw-input" autoCapitalize="off" autoComplete="off" spellCheck={false} value={slug} onChange={(event) => onChange(event.target.value)} />
        </div>
        {context.publishedSlug !== null && slug !== context.publishedSlug && (context.redirect
          ? <div className="cw-redirect">
            <label className="cw-check"><input type="checkbox" checked={context.redirect.checked} onChange={(event) => context.redirect?.onChange(event.target.checked)} />
              <span>前のアドレス（<span className="cw-address">{context.redirect.from}</span>）を開いた人を新しいアドレスへ移す</span></label>
            {!context.redirect.checked && <p className="cw-hint cw-warn">移さないと、前のアドレスを開いた人や検索結果からは見つからなくなります。</p>}
          </div>
          : <p className="cw-hint cw-warn">公開中のアドレスを変えると、前のアドレスを開いた人や検索結果からは見つからなくなります。</p>)}
      </>;
      break;
    }
    case "datetime": {
      const iso = typeof value === "string" ? value : null;
      control = <div className="cw-inline">
        <input {...common} type="datetime-local" className="cw-input" value={collectionDateInputValue(iso, context.timeZone)} onChange={(event) => onChange(event.target.value ? collectionDateFromInput(event.target.value, context.timeZone) : null)} />
        <span className="cw-zone" id={extraId}>{zoneLabel(context.timeZone)}</span>
        {iso !== null && <button type="button" className="cw-icon-button" onClick={() => onChange(null)} aria-label={`${field.label}を消す`} title="日時を消す"><Icon name="close" /></button>}
      </div>;
      break;
    }
    case "number":
      control = <NumberControl field={field} value={typeof value === "number" ? value : null} common={common} onChange={onChange} />;
      break;
    case "boolean":
      control = <label className="cw-check" id={labelId}><input {...common} type="checkbox" checked={value === true} onChange={(event) => onChange(event.target.checked)} /><span>{field.label}</span></label>;
      break;
    case "location":
      control = <LocationControl value={asLocation(value)} controlId={controlId} describedBy={describedBy} invalid={!!error} onChange={onChange} />;
      break;
    case "richText":
      control = (context.renderRichText ?? ((props: CollectionRichTextEditorProps) => <DefaultRichText {...props} />))({
        id: controlId, labelId, describedBy, invalid: !!error, value: asString(value), onChange: (html) => onChange(html), sanitize: context.sanitize, uploadImage: context.upload,
      });
      break;
    case "image":
      control = <ImageControl field={field} value={asImage(value)} context={context} controlId={controlId} labelId={labelId} describedBy={describedBy} onChange={onChange} />;
      break;
    case "select":
      control = <SelectControl field={field} value={asList(value)} controlId={controlId} describedBy={describedBy} invalid={!!error} onChange={onChange} />;
      break;
    case "reference":
      control = <ReferenceControl field={field} value={asList(value)} context={context} controlId={controlId} describedBy={describedBy} invalid={!!error} onChange={onChange} />;
      break;
    case "tags":
      control = <TagsControl field={field} value={asList(value)} controlId={controlId} describedBy={describedBy} invalid={!!error} onChange={onChange} />;
      break;
    case "gallery":
      control = <GalleryControl field={field} value={galleryEntries(value)} context={context} controlId={controlId} describedBy={describedBy} onChange={onChange} />;
      break;
  }
  const body = <>
    {label}
    {field.hint && <p className="cw-hint" id={hintId}>{field.hint}</p>}
    {control}
    {extra && <p className="cw-hint" id={extraId}>{extra}</p>}
    {error && <p className="cw-error" id={errorId}><Icon name="alert" />{error}</p>}
  </>;
  return grouped
    ? <div className={`cw-field cw-field-${field.type}`} data-field={field.key} role="group" aria-labelledby={labelId}>{body}</div>
    : <div className={`cw-field cw-field-${field.type}${context.isTitle ? " cw-field-title" : ""}`} data-field={field.key}>{body}</div>;
}

/* ---------- 数値・位置（打っている途中の文字は欄で持ち、読めたときだけ値にする） ---------- */

function NumberControl({ field, value, common, onChange }: {
  field: Extract<CollectionField, { type: "number" }>; value: number | null;
  common: { readonly id: string; readonly "aria-describedby": string | undefined; readonly "aria-invalid": true | undefined; readonly "aria-required": true | undefined };
  onChange: (value: CollectionValue) => void;
}) {
  const [text, setText] = useState(value === null ? "" : numberInputText(value));
  const emitted = useRef(value);
  // 欄の外で値が変わった（読み直し・公開版に戻す）ときだけ、打った文字を作り直す。
  useEffect(() => {
    if (value === emitted.current) return;
    emitted.current = value;
    setText(value === null ? "" : numberInputText(value));
  }, [value]);
  const invalid = parseNumberInput(text) === undefined;
  return <>
    <div className="cw-inline">
      <input {...common} type="text" inputMode="decimal" className="cw-input" autoComplete="off" value={text} aria-invalid={invalid || common["aria-invalid"] ? true : undefined}
        onChange={(event) => {
          setText(event.target.value);
          const next = parseNumberInput(event.target.value);
          if (next === undefined) return;
          emitted.current = next;
          onChange(next);
        }} />
      {field.unit && <span className="cw-zone">{field.unit}</span>}
    </div>
    {invalid && <p className="cw-error" role="alert"><Icon name="alert" />数字で入力してください。直すまでは、前の値のままです。</p>}
  </>;
}

const coordinatesText = (value: CollectionLocation | null) => value && "lat" in value ? `${numberInputText(value.lat)}, ${numberInputText(value.lng)}` : "";
const sameLocation = (left: CollectionLocation | null, right: CollectionLocation | null) => coordinatesText(left) === coordinatesText(right) && (left?.address ?? "") === (right?.address ?? "");

function LocationControl({ value, controlId, describedBy, invalid, onChange }: {
  value: CollectionLocation | null; controlId: string; describedBy: string | undefined; invalid: boolean; onChange: (value: CollectionValue) => void;
}) {
  const [text, setText] = useState(coordinatesText(value));
  const [address, setAddress] = useState(value?.address ?? "");
  const emitted = useRef(value);
  useEffect(() => {
    // 自動保存の応答は同じ中身の別のオブジェクトを返すので、中身で比べる（打っている途中の文字を作り直さない）。
    if (sameLocation(value, emitted.current)) return;
    emitted.current = value;
    setText(coordinatesText(value));
    setAddress(value?.address ?? "");
  }, [value]);
  const parsed = parseCoordinatesInput(text);
  const emit = (coordinates: ReturnType<typeof parseCoordinatesInput>, nextAddress: string) => {
    // 緯度・経度を打っている途中は、前の座標を保つ。
    const kept = coordinates === undefined ? (emitted.current && "lat" in emitted.current ? { lat: emitted.current.lat, lng: emitted.current.lng } : null) : coordinates;
    const next: CollectionLocation | null = kept ? { ...kept, ...(nextAddress ? { address: nextAddress } : {}) } : nextAddress ? { address: nextAddress } : null;
    emitted.current = next;
    onChange(next);
  };
  return <div className="cw-location">
    <label className="cw-sublabel" htmlFor={controlId}>緯度・経度</label>
    <input id={controlId} type="text" className="cw-input" autoComplete="off" spellCheck={false} placeholder="35.319, 139.546" value={text}
      aria-describedby={describedBy} aria-invalid={parsed === undefined || invalid ? true : undefined}
      onChange={(event) => {
        setText(event.target.value);
        const next = parseCoordinatesInput(event.target.value);
        if (next !== undefined) emit(next, address);
      }} />
    {parsed === undefined && <p className="cw-error" role="alert"><Icon name="alert" />「緯度, 経度」の形で入力してください（地図アプリで場所を右クリックするとコピーできます）。</p>}
    <label className="cw-sublabel" htmlFor={`${controlId}-address`}>表示する住所（任意）</label>
    <input id={`${controlId}-address`} type="text" className="cw-input" autoComplete="off" value={address} maxLength={500}
      onChange={(event) => { setAddress(event.target.value); emit(parsed, event.target.value); }} />
  </div>;
}

/* ---------- 題名（折り返して伸びる 1 行の欄） ---------- */

function TitleInput({ common, value, placeholder, onChange }: {
  common: { readonly id: string; readonly "aria-describedby": string | undefined; readonly "aria-invalid": true | undefined; readonly "aria-required": true | undefined };
  value: string; placeholder: string; onChange: (value: CollectionValue) => void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  // CSS の field-sizing: content が効くブラウザは CSS だけで伸びる。効かないブラウザは中身の高さに合わせる
  const sizesItself = () => typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");
  const fit = () => { const node = area.current; if (!node || sizesItself()) return; node.style.height = "auto"; node.style.height = `${node.scrollHeight}px`; };
  useEffect(fit, [value]);
  useEffect(() => {
    // 幅や文字の大きさが変わる（右の列を閉じる・画面の幅を変える）と折り返しが変わるので、高さを合わせ直す
    const node = area.current;
    if (!node || sizesItself()) return;
    let width = node.clientWidth;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { if (node.clientWidth !== width) { width = node.clientWidth; fit(); } });
    observer?.observe(node);
    window.addEventListener("resize", fit);
    return () => { observer?.disconnect(); window.removeEventListener("resize", fit); };
  }, []);
  return <textarea {...common} ref={area} rows={1} className="cw-input cw-title-input" value={value} placeholder={placeholder} autoComplete="off"
    onChange={(event) => onChange(event.target.value.replace(/[\r\n]+/gu, " "))}
    onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault(); }} />;
}

/* ---------- 画像 ---------- */

function ImageControl({ field, value, context, controlId, labelId, describedBy, onChange }: {
  field: Extract<CollectionField, { type: "image" }>; value: CollectionImageValue | null; context: FieldContext; controlId: string; labelId: string; describedBy: string | undefined; onChange: (value: CollectionValue) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [failed, setFailed] = useState<string | null>(null);
  const src = value !== null ? context.imageSrc(value, 480) : null;
  const pick = async (input: HTMLInputElement) => {
    const chosen = input.files?.[0];
    input.value = "";
    if (!chosen) return;
    setState({ busy: true, error: null });
    const result = await context.uploadAsset(chosen);
    if ("error" in result) { setState({ busy: false, error: result.error }); return; }
    const image = result.reference ?? result.url;
    if (image) { setState({ busy: false, error: null }); onChange(image); }
    else setState({ busy: false, error: rejectMessages.failed });
  };
  // ホストに素材の画面があれば、そこで選ぶ（ライブラリから選ぶ・新しく上げる）。無ければファイルを選ぶ。
  const open = async () => {
    if (!context.chooseAsset) { file.current?.click(); return; }
    setState({ busy: false, error: null });
    const result = await context.chooseAsset(field.key);
    if ("error" in result) setState({ busy: false, error: result.error });
    else if ("reference" in result) onChange(result.reference);
  };
  // STUDIO と同じく、ボタンを並べず、画像を押すと「置き換える・外す」を出す
  return <div className="cw-image" data-shape={field.shape ?? "rect"} aria-busy={state.busy}>
    {value !== null
      ? <MenuButton label={`${field.label}を変える`} id={controlId} describedBy={describedBy} disabled={state.busy}
        trigger={{ className: "cw-image-trigger", content: <span className="cw-image-preview">{src && src !== failed
          ? <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(src)} />
          : <span className="cw-image-empty"><Icon name="image" /><span>表示できません</span></span>}</span> }}
        items={[{ label: "画像を置き換える", onSelect: () => void open() }, { label: "画像を外す", onSelect: () => onChange(null) }]} />
      : <button id={controlId} type="button" className="cw-image-add" aria-describedby={describedBy} disabled={state.busy} onClick={() => void open()}>
        <Icon name="plus" /><span>{state.busy ? "上げています…" : "画像を選ぶ"}</span></button>}
    <input ref={file} type="file" accept="image/*" hidden tabIndex={-1} aria-labelledby={labelId} onChange={(event) => void pick(event.currentTarget)} />
    {state.busy && <p className="cw-hint" role="status">画像を上げています…</p>}
    {state.error && <p className="cw-error" role="alert"><Icon name="alert" />{state.error}</p>}
  </div>;
}

/* ---------- 画像と説明の並び（gallery） ---------- */

/** 行ごとの React の key。足す・外す・動かすときに一緒に動かし、外から長さが変わったら作り直す。 */
function useRowKeys(length: number) {
  const counter = useRef(0), keys = useRef<string[]>([]);
  const fresh = () => `row-${++counter.current}`;
  if (keys.current.length !== length) keys.current = Array.from({ length }, fresh);
  return {
    /** いまの並び（古い描画の closure からも最新を読む）。 */
    get list(): readonly string[] { return keys.current; },
    add: () => { const key = fresh(); keys.current = [...keys.current, key]; return key; },
    remove: (index: number) => { keys.current = keys.current.filter((_, position) => position !== index); },
    move: (from: number, to: number) => { const next = [...keys.current]; const [key] = next.splice(from, 1); if (key !== undefined) next.splice(to, 0, key); keys.current = next; },
  };
}

function GalleryControl({ field, value, context, controlId, describedBy, onChange }: {
  field: Extract<CollectionField, { type: "gallery" }>; value: readonly CollectionGalleryEntry[]; context: FieldContext; controlId: string; describedBy: string | undefined; onChange: (value: CollectionValue) => void;
}) {
  const rows = useRowKeys(value.length);
  const latest = useRef(value);
  latest.current = value;
  const root = useRef<HTMLDivElement>(null), files = useRef(new Map<string, HTMLInputElement>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [rowErrors, setRowErrors] = useState<Readonly<Record<string, string>>>({});
  const [focusTarget, setFocusTarget] = useState<{ readonly key: string; readonly part: string } | null>(null);
  useEffect(() => {
    if (!focusTarget) return;
    root.current?.querySelector<HTMLElement>(`[data-row="${focusTarget.key}"] [data-part="${focusTarget.part}"]`)?.focus();
    setFocusTarget(null);
  }, [focusTarget]);
  const full = field.maxItems !== undefined && value.length >= field.maxItems;
  const update = (key: string, patch: Partial<CollectionGalleryEntry>) => {
    const index = rows.list.indexOf(key);
    if (index < 0) return;
    onChange(latest.current.map((entry, position) => position === index ? { ...entry, ...patch } : entry));
  };
  const move = (index: number, to: number, part: string) => {
    const key = rows.list[index];
    if (key === undefined || to < 0 || to >= value.length) return;
    const next = [...latest.current];
    const [entry] = next.splice(index, 1);
    if (entry) next.splice(to, 0, entry);
    rows.move(index, to);
    onChange(next);
    // 端まで動かしたら、押せなくなったボタンではなく反対のボタンへ
    setFocusTarget({ key, part: to === 0 && part === "up" ? "down" : to === value.length - 1 && part === "down" ? "up" : part });
  };
  const removeRow = (index: number) => {
    const next = rows.list[index + 1] ?? rows.list[index - 1];
    rows.remove(index);
    onChange(latest.current.filter((_, position) => position !== index));
    if (next) setFocusTarget({ key: next, part: "remove" });
    else root.current?.querySelector<HTMLButtonElement>("[data-part=add]")?.focus();
  };
  const add = () => {
    const key = rows.add();
    onChange([...latest.current, { id: "", image: null, caption: "" }]);
    setFocusTarget({ key, part: "image" });
  };
  const pick = async (key: string, input: HTMLInputElement) => {
    const chosen = input.files?.[0];
    input.value = "";
    if (!chosen) return;
    setBusy((previous) => new Set(previous).add(key));
    setRowErrors((previous) => { const next = { ...previous }; delete next[key]; return next; });
    const result = await context.uploadAsset(chosen);
    setBusy((previous) => { const next = new Set(previous); next.delete(key); return next; });
    if ("error" in result) setRowErrors((previous) => ({ ...previous, [key]: result.error }));
    else {
      const image = result.reference ?? result.url;
      if (image) update(key, { image });
      else setRowErrors((previous) => ({ ...previous, [key]: rejectMessages.failed }));
    }
  };
  const open = async (key: string) => {
    if (!context.chooseAsset) { files.current.get(key)?.click(); return; }
    setRowErrors((previous) => { const next = { ...previous }; delete next[key]; return next; });
    const result = await context.chooseAsset(field.key);
    if ("error" in result) setRowErrors((previous) => ({ ...previous, [key]: result.error }));
    else if ("reference" in result) update(key, { image: result.reference });
  };
  return <div className="cw-gallery" ref={root}>
    {value.length > 0 && <ol className="cw-gallery-rows">{value.map((entry, index) => {
      const key = rows.list[index] ?? `row-missing-${index}`, number = `${index + 1} 件目`, captionId = `${controlId}-${key}-caption`;
      const src = entry.image !== null ? context.imageSrc(entry.image, 320) : null, length = [...entry.caption].length, rowBusy = busy.has(key);
      return <li key={key} className="cw-gallery-row" data-row={key} role="group" aria-label={`${field.label}の${number}`} aria-busy={rowBusy}>
        <div className="cw-gallery-media">
          <span className="cw-image-preview">{src ? <img src={src} alt={`${number}の画像`} referrerPolicy="no-referrer" /> : <span className="cw-image-empty"><Icon name="image" /><span>{entry.image ? "表示できません" : "画像なし"}</span></span>}</span>
          <button type="button" className="cw-button" data-part="image" id={index === 0 ? controlId : undefined} disabled={rowBusy} aria-label={`${number}の${rowBusy ? "画像を上げています" : entry.image ? "画像を変える" : "画像を選ぶ"}`} onClick={() => void open(key)}>
            {rowBusy ? "上げています…" : entry.image ? "画像を変える" : "画像を選ぶ"}</button>
          <input ref={(node) => { if (node) files.current.set(key, node); else files.current.delete(key); }} type="file" accept="image/*" hidden tabIndex={-1} aria-label={`${number}の画像`} onChange={(event) => void pick(key, event.currentTarget)} />
        </div>
        <div className="cw-gallery-text">
          <label className="cw-label" htmlFor={captionId}>{field.captionLabel}<span className="cw-sr">（{number}）</span></label>
          <textarea id={captionId} className="cw-input cw-textarea" rows={3} value={entry.caption} onChange={(event) => update(key, { caption: event.target.value })} />
          {field.captionMaxLength !== undefined && <span className={`cw-counter${length > field.captionMaxLength ? " cw-over" : ""}`} aria-hidden="true">{length} / {field.captionMaxLength}</span>}
          {rowErrors[key] && <p className="cw-error" role="alert"><Icon name="alert" />{rowErrors[key]}</p>}
        </div>
        <div className="cw-gallery-actions">
          <button type="button" className="cw-button" data-part="up" disabled={index === 0} aria-label={`${number}を上へ`} onClick={() => move(index, index - 1, "up")}>上へ</button>
          <button type="button" className="cw-button" data-part="down" disabled={index === value.length - 1} aria-label={`${number}を下へ`} onClick={() => move(index, index + 1, "down")}>下へ</button>
          <button type="button" className="cw-button" data-part="remove" disabled={rowBusy} aria-label={`${number}を外す`} onClick={() => removeRow(index)}>外す</button>
        </div>
      </li>;
    })}</ol>}
    <div className="cw-gallery-foot">
      {!full && <button type="button" className="cw-button" data-part="add" id={value.length === 0 ? controlId : undefined} aria-label={`${field.label}を追加`} aria-describedby={describedBy} onClick={add}><Icon name="plus" />追加</button>}
      {field.maxItems !== undefined && <span className="cw-hint">{value.length} / {field.maxItems} 件{full ? "（これ以上は追加できません）" : ""}</span>}
    </div>
  </div>;
}

/* ---------- 選択（1 つ・複数） ---------- */

function SelectControl({ field, value, controlId, describedBy, invalid, onChange }: {
  field: Extract<CollectionField, { type: "select" }>; value: readonly string[]; controlId: string; describedBy: string | undefined; invalid: boolean; onChange: (value: CollectionValue) => void;
}) {
  const unknown = value.filter((id) => !field.options.some((option) => option.id === id)).map((id) => ({ id, label: "（見つからない選択肢）" }));
  if (!field.multiple) {
    const current = value[0] ?? "";
    return <select id={controlId} className="cw-input cw-select-input" value={current} aria-describedby={describedBy} aria-invalid={invalid || undefined} aria-required={field.required || undefined}
      onChange={(event) => onChange(event.target.value ? [event.target.value] : [])}>
      {(!field.required || current === "") && <option value="">{field.required ? "選んでください" : "なし"}</option>}
      {[...field.options, ...unknown].map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
    </select>;
  }
  const options = [...field.options, ...unknown];
  return <div className="cw-options">
    {options.map((option, index) => {
      const checked = value.includes(option.id);
      return <label key={option.id} className="cw-option">
        <input id={index === 0 ? controlId : undefined} type="checkbox" value={option.id} checked={checked} aria-describedby={index === 0 ? describedBy : undefined}
          onChange={(event) => onChange(event.target.checked ? [...value, option.id] : value.filter((id) => id !== option.id))} />
        <span>{option.label}</span>
      </label>;
    })}
  </div>;
}

/* ---------- 参照（ほかのコレクションの項目） ---------- */

function ReferenceControl({ field, value, context, controlId, describedBy, invalid, onChange }: {
  field: Extract<CollectionField, { type: "reference" }>; value: readonly string[]; context: FieldContext; controlId: string; describedBy: string | undefined; invalid: boolean; onChange: (value: CollectionValue) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const candidates = context.references(field.collectionId);
  const items = candidates.status === "ready" ? candidates.items.filter((item) => !(field.collectionId === context.self.collectionId && item.id === context.self.itemId)) : [];
  const titleOf = (id: string) => {
    const found = candidates.status === "ready" ? candidates.items.find((item) => item.id === id) : undefined;
    return found ? found.title || "無題" : candidates.status === "loading" ? "読み込み中…" : "（見つからない項目）";
  };
  const needle = query.trim().toLocaleLowerCase("ja-JP");
  const matches = items.filter((item) => !value.includes(item.id) && (!needle || item.title.toLocaleLowerCase("ja-JP").includes(needle))).slice(0, 8);
  const listId = `${controlId}-options`;
  const shown = open || !!needle;
  const pick = (id: string) => {
    onChange(field.multiple ? [...value, id] : [id]);
    setQuery("");
    if (!field.multiple) setOpen(false);
  };
  return <div className="cw-reference" ref={container} onBlur={(event) => { if (!container.current?.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
    {value.length > 0 && <ul className="cw-chips" aria-label="選んだもの">{value.map((id) => <li key={id} className="cw-chip"><span>{titleOf(id)}</span>
      <button type="button" className="cw-chip-remove" aria-label={`「${titleOf(id)}」を外す`} onClick={() => onChange(value.filter((other) => other !== id))}><Icon name="close" /></button></li>)}</ul>}
    <div className="cw-search cw-reference-search"><Icon name="search" />
      <input id={controlId} type="search" role="combobox" aria-expanded={shown} aria-controls={shown ? listId : undefined} aria-autocomplete="list" aria-describedby={describedBy} aria-invalid={invalid || undefined} value={query} autoComplete="off"
        placeholder={field.multiple || value.length === 0 ? "題名で探して選ぶ" : "題名で探して選び直す"}
        onFocus={() => setOpen(true)} onChange={(event) => { setQuery(event.target.value); setOpen(true); }}
        onKeyDown={(event) => {
          if (event.key === "Escape") { setOpen(false); setQuery(""); }
          if (event.key === "Enter" && !event.nativeEvent.isComposing && matches[0]) { event.preventDefault(); pick(matches[0].id); }
        }} />
    </div>
    {shown && <div className="cw-reference-list" id={listId}>
      {candidates.status === "loading" ? <p className="cw-hint" role="status">候補を読み込んでいます…</p>
        : candidates.status === "forbidden" ? <p className="cw-hint" role="alert">候補を見る権限がありません。</p>
        : candidates.status === "error" ? <p className="cw-hint" role="alert">候補を読み込めませんでした。<button type="button" className="cw-link-button" onClick={() => context.retryReferences(field.collectionId)}>もう一度読み込む</button></p>
        : matches.length === 0 ? <p className="cw-hint">{needle ? `「${query.trim()}」に当てはまるものはありません。` : "選べるものはありません。"}</p>
        : <ul className="cw-reference-options" aria-label={`${field.label}の候補`}>{matches.map((item) => <li key={item.id}><button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => pick(item.id)}>{item.title || "無題"}</button></li>)}</ul>}
    </div>}
  </div>;
}

/* ---------- タグ ---------- */

function TagsControl({ field, value, controlId, describedBy, invalid, onChange }: {
  field: Extract<CollectionField, { type: "tags" }>; value: readonly string[]; controlId: string; describedBy: string | undefined; invalid: boolean; onChange: (value: CollectionValue) => void;
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const tag = draft.trim().replace(/\s+/gu, " ").slice(0, 200);
    setDraft("");
    if (tag && !value.includes(tag)) onChange([...value, tag]);
  };
  return <div className="cw-tags">
    {value.length > 0 && <ul className="cw-chips" aria-label={`${field.label}（${value.length} 件）`}>{value.map((tag) => <li key={tag} className="cw-chip"><span>{tag}</span>
      <button type="button" className="cw-chip-remove" aria-label={`「${tag}」を外す`} onClick={() => onChange(value.filter((other) => other !== tag))}><Icon name="close" /></button></li>)}</ul>}
    <div className="cw-inline">
      <input id={controlId} type="text" className="cw-input" value={draft} placeholder="入力して Enter で足す" autoComplete="off" aria-describedby={describedBy} aria-invalid={invalid || undefined}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); add(); } }} />
      <button type="button" className="cw-button" onClick={add} disabled={!draft.trim()}>足す</button>
    </div>
  </div>;
}

/* ---------- 既定のリッチテキスト（contenteditable） ---------- */

type Tool = { readonly id: string; readonly label: string; readonly short: string; readonly command: string; readonly arg?: string };
const tools: readonly Tool[] = [
  { id: "p", label: "段落", short: "段落", command: "formatBlock", arg: "<p>" },
  { id: "h2", label: "見出し", short: "見出し", command: "formatBlock", arg: "<h2>" },
  { id: "h3", label: "小見出し", short: "小見出し", command: "formatBlock", arg: "<h3>" },
  { id: "bold", label: "太字", short: "B", command: "bold" },
  { id: "italic", label: "斜体", short: "I", command: "italic" },
  { id: "ul", label: "箇条書き", short: "・", command: "insertUnorderedList" },
  { id: "ol", label: "番号付き", short: "1.", command: "insertOrderedList" },
  { id: "quote", label: "引用", short: "引用", command: "formatBlock", arg: "<blockquote>" },
];
const canExec = () => typeof document !== "undefined" && typeof (document as Document & { execCommand?: unknown }).execCommand === "function";

/** contenteditable と道具の並び。execCommand が無い環境（jsdom など）では書式の道具は何もしない。 */
export function DefaultRichText({ id, labelId, describedBy, invalid, value, onChange, sanitize, uploadImage }: CollectionRichTextEditorProps) {
  const editor = useRef<HTMLDivElement>(null), emitted = useRef<string | null>(null), saved = useRef<Range | null>(null), file = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState<{ open: boolean; url: string; error: string }>({ open: false, url: "", error: "" });
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  useEffect(() => {
    const element = editor.current;
    if (!element || value === emitted.current) return;
    element.innerHTML = sanitize(value);
    emitted.current = value;
  }, [value, sanitize]);
  const emit = () => {
    const element = editor.current;
    if (!element) return;
    const html = sanitize(element.innerHTML);
    emitted.current = html;
    onChange(html);
  };
  const remember = () => {
    const selection = window.getSelection?.();
    if (selection && selection.rangeCount > 0 && editor.current?.contains(selection.anchorNode)) saved.current = selection.getRangeAt(0).cloneRange();
  };
  const restore = () => {
    const selection = window.getSelection?.();
    if (!selection || !saved.current) return;
    selection.removeAllRanges();
    selection.addRange(saved.current);
  };
  const exec = (command: string, arg?: string): boolean => {
    if (!canExec() || !editor.current) return false;
    editor.current.focus();
    restore();
    let done = false;
    try { done = document.execCommand(command, false, arg); } catch { done = false; }
    emit();
    return done;
  };
  const applyLink = () => {
    const url = link.url.trim();
    if (!isRichTextLinkAllowed(url)) { setLink({ ...link, error: "http:// か https:// か mailto: から始まるアドレスを入力してください。" }); return; }
    setLink({ open: false, url: "", error: "" });
    exec("createLink", url);
  };
  const insertImage = async (input: HTMLInputElement) => {
    const chosen = input.files?.[0];
    input.value = "";
    if (!chosen) return;
    setStatus({ text: "画像を上げています…", error: false });
    const result = await uploadImage(chosen);
    if (!("url" in result)) { setStatus({ text: result.error, error: true }); return; }
    if (!sanitize(`<img src="${result.url.replace(/"/gu, "")}" alt="">`)) { setStatus({ text: "この画像は本文に入れられません。", error: true }); return; }
    setStatus(null);
    if (exec("insertImage", result.url)) return;
    // execCommand が無いとき・失敗したときは、本文の最後に段落として足す
    const element = editor.current;
    if (!element) return;
    const paragraph = document.createElement("p"), image = document.createElement("img");
    image.setAttribute("src", result.url);
    image.setAttribute("alt", "");
    if ("width" in result && result.width) image.setAttribute("width", String(result.width));
    if ("height" in result && result.height) image.setAttribute("height", String(result.height));
    paragraph.append(image);
    element.append(paragraph);
    emit();
  };
  return <div className={`cw-rich${invalid ? " cw-invalid" : ""}`}>
    <div className="cw-rich-tools" role="toolbar" aria-label="本文の書式" aria-controls={id}>
      {tools.map((tool) => <button key={tool.id} type="button" className="cw-tool" aria-label={tool.label} title={tool.label} onMouseDown={(event) => event.preventDefault()} onClick={() => exec(tool.command, tool.arg)}><span aria-hidden="true" data-tool={tool.id}>{tool.short}</span></button>)}
      <button type="button" className="cw-tool" aria-label="リンク" title="リンク" aria-expanded={link.open} onMouseDown={(event) => event.preventDefault()} onClick={() => { remember(); setLink({ open: !link.open, url: "", error: "" }); }}><span aria-hidden="true">リンク</span></button>
      <button type="button" className="cw-tool" aria-label="画像を入れる" title="画像を入れる" onMouseDown={(event) => event.preventDefault()} onClick={() => { remember(); file.current?.click(); }}><Icon name="image" /></button>
      <input ref={file} type="file" accept="image/*" hidden tabIndex={-1} aria-label="本文に入れる画像" onChange={(event) => void insertImage(event.currentTarget)} />
    </div>
    {link.open && <div className="cw-rich-link">
      <label className="cw-sr" htmlFor={`${id}-link`}>リンク先</label>
      <input id={`${id}-link`} type="url" className="cw-input" value={link.url} placeholder="https://" autoComplete="off" aria-invalid={link.error ? true : undefined} aria-describedby={link.error ? `${id}-link-error` : undefined}
        onChange={(event) => setLink({ ...link, url: event.target.value, error: "" })}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); applyLink(); } if (event.key === "Escape") { event.preventDefault(); setLink({ open: false, url: "", error: "" }); editor.current?.focus(); } }} />
      <button type="button" className="cw-button cw-primary" onClick={applyLink}>リンクにする</button>
      <button type="button" className="cw-button" onClick={() => { setLink({ open: false, url: "", error: "" }); exec("unlink"); }}>リンクを外す</button>
      {link.error && <p className="cw-error" id={`${id}-link-error`}><Icon name="alert" />{link.error}</p>}
    </div>}
    <div ref={editor} id={id} className="cw-rich-area" contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-labelledby={labelId} aria-describedby={describedBy} aria-invalid={invalid || undefined} tabIndex={0}
      onInput={emit}
      onFocus={() => { if (canExec()) { try { document.execCommand("defaultParagraphSeparator", false, "p"); } catch { /* 古いブラウザは無視 */ } } }}
      onPaste={(event) => {
        if (!canExec()) return;
        event.preventDefault();
        const html = event.clipboardData.getData("text/html"), text = event.clipboardData.getData("text/plain");
        if (html) exec("insertHTML", sanitize(html));
        else exec("insertText", text);
      }} />
    {status && <p className={status.error ? "cw-error" : "cw-hint"} role={status.error ? "alert" : "status"}>{status.error && <Icon name="alert" />}{status.text}</p>}
  </div>;
}

/** 画像の表示用の URL を決める（ホストの imageUrl を通し、表示してよい URL だけ）。 */
export function displayImage(image: CollectionImageValue | null, width: number, transform: ((image: CollectionImageValue, width: number) => string | null) | undefined): string | null {
  if (image === null || typeof image === "string" && !isDisplayableImageUrl(image)) return null;
  let next: string | null = typeof image === "string" ? image : null;
  try { next = transform ? transform(image, width) : next; } catch { return null; }
  return next !== null && isDisplayableImageUrl(next) ? next : null;
}
