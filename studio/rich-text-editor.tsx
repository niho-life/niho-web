/**
 * Studio の本文（richText）の編集部品。CollectionWorkspace の renderRichText に渡す。
 * 鎌倉の管理画面と同じ TipTap の拡張（./rich-text-schema.ts）で、STUDIO から移した本文の書式を保つ。
 *
 * - 値は HTML の文字列。読み込んだだけでは onChange を呼ばない（値を書き換えない）。
 * - 直すと、変わった段だけを書き出し、前後の変わっていない段は元の HTML のまま返す。元に戻すと読み込んだ値を返す。
 * - 無害化は共有の sanitize（props.sanitize）ではなく、STUDIO の書式を残す Studio の許可リスト（./rich-text-sanitize.ts）。
 *   画像の "/" から始まる path を残すかは、props.sanitize（＝ adapter.isRichTextImageAllowed）に合わせる。
 * - inline の <style> を使わない（Studio の CSP）。見た目は studioRichTextCss（build で assets/studio.css に足す）。
 * - 書式の道具を常には出さない（STUDIO と同じ、#910）。文字を選ぶと書式の帯（見出し・太字・リンクなど）が浮かび、
 *   空の段の左の「＋」か「/」で段の種類（見出し・箇条書き・引用・区切り線・目次・画像・埋め込み）を選ぶ。
 *   段の選択は本文の入力から離れずに矢印・Enter・Esc で選べる。書式の帯へは Alt+F10 で移れる。
 */
import { Editor } from "@tiptap/core";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import { useEffect, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import type { CollectionRichTextEditorProps } from "../src/collection-fields.js";
import { createBaseline, createRichTextExtensions, randomId, serializeRichText, type RichTextBaseline } from "./rich-text-schema.js";
import { isStudioRichTextSafe, sanitizeStudioRichTextHtml, studioRichTextHref, studioRichTextImageSrc, type StudioRichTextSanitizeOptions } from "./rich-text-sanitize.js";

export type StudioRichTextOptions = {
  /** 編集画面で本文の画像を出すときの URL（ホストの adapter.imageUrl など。width は 1200）。無ければ src のまま。 */
  readonly imageUrl?: (url: string, width: number) => string;
};

/** CollectionWorkspace の renderRichText に渡す関数を作る。 */
export function createStudioRichText(options: StudioRichTextOptions = {}): (props: CollectionRichTextEditorProps) => ReactNode {
  return (props) => <StudioRichTextEditor {...props} options={options} />;
}

type Status = { readonly text: string; readonly error: boolean };
type Session = { readonly editor: Editor; readonly baseline: RichTextBaseline; readonly sanitize: (html: string) => string };
/** 段の選択（「＋」から開いたか、「/」を打って開いたか）。 */
type BlockMenu = { readonly mode: "plus" | "slash"; readonly index: number };
type BlockKind = "h2" | "h3" | "ul" | "ol" | "quote" | "hr" | "toc" | "image" | "embed";
const BLOCKS: readonly { readonly kind: BlockKind; readonly label: string }[] = [
  { kind: "h2", label: "見出し" }, { kind: "h3", label: "小見出し" }, { kind: "ul", label: "箇条書き" }, { kind: "ol", label: "番号付き" },
  { kind: "quote", label: "引用" }, { kind: "hr", label: "区切り線" }, { kind: "toc", label: "目次" }, { kind: "image", label: "画像" }, { kind: "embed", label: "埋め込み" },
];
/** 段の選択を出せる所（本文の一番上の階層の、空の段落）。slash なら「/」だけの段落。 */
const blockSpot = (state: EditorState, mode: BlockMenu["mode"] | null) => {
  const { selection } = state, { $from } = selection;
  return selection.empty && $from.depth === 1 && $from.parent.type.name === "paragraph" && $from.parent.textContent === (mode === "slash" ? "/" : "")
    && $from.parent.childCount === (mode === "slash" ? 1 : 0);
};
const PLACEHOLDER = "本文を入力します。「/」か左の「＋」で見出し・画像などを入れられます。";
const NOT_IMAGE = "画像ではないファイルは入れられません。画像（JPEG・PNG・WebP など）を選んでください。";

export function StudioRichTextEditor(props: CollectionRichTextEditorProps & { readonly options?: StudioRichTextOptions }) {
  const { id, invalid, value } = props;
  const latest = useRef(props);
  latest.current = props;
  const mount = useRef<HTMLDivElement>(null), file = useRef<HTMLInputElement>(null), linkInput = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null), bubble = useRef<HTMLDivElement>(null), embedInput = useRef<HTMLTextAreaElement>(null);
  const session = useRef<Session | null>(null), emitted = useRef<string | null>(null);
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const [panel, setPanel] = useState<null | { kind: "link"; url: string; error: string } | { kind: "embed"; code: string; error: string; top: number }>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [blockMenu, setBlockMenuState] = useState<BlockMenu | null>(null);
  const menuState = useRef<BlockMenu | null>(null);
  const setBlockMenu = (next: BlockMenu | null) => { menuState.current = next; setBlockMenuState(next); };
  /** 書式の帯の中に focus があるか（Alt+F10 で移ったとき、本文が focus を失っても帯を出し続ける）。 */
  const [bubbleFocused, setBubbleFocused] = useState(false);
  /** エディタを作る effect の中から、最新の描画の操作を呼ぶ。 */
  const actions = useRef<{ choose: (index: number) => void; focusBubble: () => boolean }>({ choose: () => {}, focusBubble: () => false });
  const menuId = `${id}-blocks`;

  const sanitizeOptions: StudioRichTextSanitizeOptions = {
    // "/" から始まる画像は、ワークスペースの sanitize（adapter.isRichTextImageAllowed）が残すものだけ
    isImageSrcAllowed: (src) => latest.current.sanitize(`<img src="${src}" alt="">`).includes("<img"),
  };
  const emit = () => {
    const current = session.current;
    if (!current) return;
    const html = serializeRichText(current.editor.state.doc, current.baseline, current.editor.schema, current.sanitize);
    if (html === emitted.current) return;
    emitted.current = html;
    latest.current.onChange(html);
  };

  const insertFiles = (files: readonly File[], at: number | null) => {
    const editor = session.current?.editor;
    if (!editor) return;
    const images = files.filter((chosen) => /^image\//u.test(chosen.type));
    if (images.length < files.length) setStatus({ text: NOT_IMAGE, error: true });
    if (!images.length) return;
    setStatus({ text: "画像を上げています…", error: false });
    const $pos = editor.state.doc.resolve(Math.min(at ?? editor.state.selection.to, editor.state.doc.content.size));
    let position = $pos.depth ? $pos.after(1) : $pos.pos;
    const tokens = images.map((chosen) => {
      const token = randomId(12);
      editor.chain().insertContentAt(position, { type: "figure", attrs: { src: null, alt: "", width: "", height: "", style: "", uploading: token } }).run();
      position = Math.min(position + (editor.state.doc.nodeAt(position)?.nodeSize ?? 0), editor.state.doc.content.size);
      return { chosen, token };
    });
    const find = (token: string) => {
      let found: number | null = null;
      editor.state.doc.descendants((node, pos) => { if (node.type.name === "figure" && node.attrs.uploading === token) found = pos; return found === null; });
      return found as number | null;
    };
    void Promise.all(tokens.map(async ({ chosen, token }) => {
      let result: Awaited<ReturnType<CollectionRichTextEditorProps["uploadImage"]>>;
      try { result = await latest.current.uploadImage(chosen); } catch { result = { error: "画像を上げられませんでした。もう一度試してください。" }; }
      if (editor.isDestroyed) return null;
      const pos = find(token);
      if (pos === null) return null; // 上げている間に消された
      const node = editor.state.doc.nodeAt(pos)!;
      const url = "url" in result ? studioRichTextImageSrc(result.url, sanitizeOptions) : null;
      if (!("url" in result) || url === null) {
        editor.view.dispatch(editor.state.tr.delete(pos, pos + node.nodeSize));
        return "url" in result ? "この画像は本文に入れられません。" : result.error;
      }
      const size = (value: number | undefined) => value && Number.isFinite(value) ? String(Math.round(value)) : "";
      editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: url, width: size(result.width), height: size(result.height), uploading: null }));
      return null;
    })).then((errors) => {
      const error = errors.find((message): message is string => !!message);
      setStatus(error ? { text: error, error: true } : null);
    });
  };

  // 値が外から変わったとき（項目を開いた・ほかの人の版を読み直した）だけ、本文を作り直す。
  // 親が描き直す前に古い value のまま描かれても作り直さないよう、value が変わったときだけ見る
  useEffect(() => {
    const element = mount.current;
    if (!element || (session.current && value === emitted.current)) return;
    session.current?.editor.destroy();
    setPanel(null);
    const hostSanitize = (html: string) => sanitizeStudioRichTextHtml(html, sanitizeOptions);
    // 出すのは本文に残せる画像だけ。ホストの imageUrl で変えた後も https か同じサイトの path であること
    const display = (src: string) => {
      const allowed = studioRichTextImageSrc(src, sanitizeOptions);
      if (allowed === null) return null;
      const transform = latest.current.options?.imageUrl;
      try { const shown = transform ? transform(allowed, 1200) : allowed; return studioRichTextImageSrc(shown, { isImageSrcAllowed: () => true }); } catch { return null; }
    };
    const editor = new Editor({
      element,
      content: value,
      injectCSS: false,
      extensions: createRichTextExtensions({ displayImage: display, sanitize: hostSanitize, placeholder: PLACEHOLDER }),
      editorProps: {
        attributes: () => {
          const current = latest.current;
          const menu = menuState.current;
          return {
            id: current.id, class: "studio-rich-body", role: "textbox", "aria-multiline": "true", "aria-labelledby": current.labelId,
            ...(current.describedBy ? { "aria-describedby": current.describedBy } : {}),
            ...(current.invalid ? { "aria-invalid": "true" } : {}),
            ...(menu ? { "aria-controls": `${current.id}-blocks`, "aria-activedescendant": `${current.id}-blocks-${menu.index}` } : {}),
          };
        },
        handleKeyDown: (view, event) => {
          const menu = menuState.current;
          if (menu && !event.isComposing) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setBlockMenu({ ...menu, index: (menu.index + (event.key === "ArrowDown" ? 1 : BLOCKS.length - 1)) % BLOCKS.length });
              return true;
            }
            if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); actions.current.choose(menu.index); return true; }
            if (event.key === "Escape") { event.preventDefault(); setBlockMenu(null); return true; }
          }
          if (event.key === "F10" && event.altKey) return actions.current.focusBubble();
          // 空の段で「/」を打つと段の選択を出す（「/」は入れたままにし、選んだら消す）
          if (event.key === "/" && !event.isComposing && !event.metaKey && !event.ctrlKey && blockSpot(view.state, "plus")) setBlockMenu({ mode: "slash", index: 0 });
          return false;
        },
        transformPastedHTML: (html) => hostSanitize(html),
        handleDrop: (view, event, _slice, moved) => {
          const files = Array.from(event.dataTransfer?.files ?? []);
          if (moved || !files.length) return false;
          event.preventDefault();
          insertFiles(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null);
          return true;
        },
        handlePaste: (_view, event) => {
          const files = Array.from(event.clipboardData?.files ?? []);
          if (!files.length) return false;
          insertFiles(files, null);
          return true;
        },
      },
      onUpdate: ({ transaction }) => { if (transaction.docChanged) emit(); },
      onTransaction: ({ editor: current, transaction }) => {
        // 段の選択は、その空の段から離れた・ほかの文字を打ったら閉じる
        const menu = menuState.current;
        if (menu && (transaction.docChanged || transaction.selectionSet) && !blockSpot(current.state, menu.mode)) setBlockMenu(null);
        refresh();
      },
      onBlur: () => { if (menuState.current) setBlockMenu(null); },
    });
    const baseline = createBaseline(value, editor.state.doc, editor.schema, hostSanitize, (html) => isStudioRichTextSafe(html, sanitizeOptions));
    session.current = { editor, baseline, sanitize: hostSanitize };
    emitted.current = value;
    refresh();
  }, [value]);
  useEffect(() => () => { session.current?.editor.destroy(); session.current = null; }, []);
  // ラベル・説明・エラーの属性を付け直す
  useEffect(() => {
    const editor = session.current?.editor;
    if (editor && !editor.isDestroyed) editor.view.updateState(editor.view.state);
  }, [id, props.labelId, props.describedBy, invalid]);
  useEffect(() => { if (panel?.kind === "link") linkInput.current?.focus(); else if (panel?.kind === "embed") embedInput.current?.focus(); }, [panel?.kind]);
  // 選んだ文字が無くなったら、リンクの入力も閉じる
  const selectedText = !!session.current && !session.current.editor.isDestroyed && !session.current.editor.state.selection.empty;
  useEffect(() => { if (!selectedText) setPanel((current) => current?.kind === "link" ? null : current); }, [selectedText]);
  // 段の選択の開閉を、本文の aria-activedescendant に映す
  useEffect(() => {
    const editor = session.current?.editor;
    if (editor && !editor.isDestroyed) editor.view.updateState(editor.view.state);
  }, [blockMenu]);

  const editor = session.current?.editor ?? null;
  const live = !!editor && !editor.isDestroyed;
  const chain = () => editor!.chain().focus();
  const active = (name: string, attributes?: Record<string, unknown>) => live && editor!.isActive(name, attributes);
  const hasToc = () => { let found = false; editor?.state.doc.descendants((node) => { if (node.type.name === "toc") found = true; return !found; }); return found; };

  /** 本文の中の位置を、この部品の左上からの座標にする（測れないときは左上）。 */
  const place = (pos: number) => {
    const box = wrap.current?.getBoundingClientRect();
    if (!live || !box) return { top: 0, bottom: 0, left: 0, width: 0 };
    try { const at = editor!.view.coordsAtPos(pos); return { top: at.top - box.top, bottom: at.bottom - box.top, left: at.left - box.left, width: box.width }; } catch { return { top: 0, bottom: 0, left: 0, width: box.width }; }
  };
  const textSelected = live && !editor!.state.selection.empty && editor!.state.selection instanceof TextSelection;
  const showBubble = textSelected && (editor!.isFocused || bubbleFocused || panel?.kind === "link");
  const spot = live && editor!.isFocused && !panel && blockSpot(editor!.state, blockMenu?.mode ?? "plus") ? place(editor!.state.selection.from) : null;
  const bubbleAt = showBubble ? place(editor!.state.selection.from) : null;

  const formats: readonly { id: string; label: string; short: string; pressed: boolean; run: () => void }[] = [
    { id: "h2", label: "見出し", short: "見出し", pressed: active("heading", { level: 2 }), run: () => chain().toggleHeading({ level: 2 }).run() },
    { id: "h3", label: "小見出し", short: "小見出し", pressed: active("heading", { level: 3 }), run: () => chain().toggleHeading({ level: 3 }).run() },
    { id: "bold", label: "太字", short: "B", pressed: active("bold"), run: () => chain().toggleBold().run() },
    { id: "italic", label: "斜体", short: "I", pressed: active("italic"), run: () => chain().toggleItalic().run() },
    { id: "quote", label: "引用", short: "引用", pressed: active("blockquote"), run: () => chain().toggleBlockquote().run() },
  ];

  const openLink = () => {
    if (!editor) return;
    if (panel?.kind === "link") { setPanel(null); return; }
    if (editor.state.selection.empty && !editor.isActive("link")) { setStatus({ text: "リンクにする文字を先に選んでください。", error: false }); return; }
    setStatus(null);
    setPanel({ kind: "link", url: String(editor.getAttributes("link").href ?? ""), error: "" });
  };
  const applyLink = () => {
    if (!editor || panel?.kind !== "link") return;
    const href = studioRichTextHref(panel.url);
    if (href === null) { setPanel({ ...panel, error: "https:// か mailto: か / か # から始まるアドレスを入力してください。" }); return; }
    const external = /^https?:/iu.test(href);
    chain().extendMarkRange("link").setLink({ href, target: external ? "_blank" : null, rel: external ? "noopener" : null }).run();
    setPanel(null);
  };
  const removeLink = () => { if (editor) chain().extendMarkRange("link").unsetLink().run(); setPanel(null); };
  const closePanel = () => { setPanel(null); editor?.commands.focus(); };
  const applyEmbed = () => {
    if (!editor || panel?.kind !== "embed") return;
    const code = panel.code.trim();
    const html = sanitizeStudioRichTextHtml(`<div data-type="embed_code">${code}</div>`, sanitizeOptions);
    const box = document.createElement("template");
    box.innerHTML = html;
    const embed = box.content.firstElementChild;
    if (!code || !embed || (!embed.childElementCount && !embed.textContent?.trim())) { setPanel({ ...panel, error: "入れられるものがありませんでした。iframe や blockquote から始まる埋め込みのコードを貼ってください。" }); return; }
    // 空の段から開いたときは、その段と入れ替える（空の段を残さない）
    const node = { type: "rawBlock", attrs: { html } }, { $from } = editor.state.selection;
    (blockSpot(editor.state, "plus") ? chain().insertContentAt({ from: $from.before(), to: $from.after() }, node) : chain().insertContent(node)).run();
    setPanel(null);
    setStatus(/<script\b/iu.test(code) ? { text: "埋め込みを入れました。コードの中の <script> は入れていません。", error: false } : null);
  };
  /** 段の選択から選んだ種類にする。「/」で開いたときは、打った「/」を消してから。目次は空の段と入れ替える。 */
  const choose = (index: number) => {
    const block = BLOCKS[index], menu = menuState.current;
    if (!editor || !block) return;
    const { $from } = editor.state.selection, top = place($from.pos).top;
    const slash = menu?.mode === "slash" && blockSpot(editor.state, "slash");
    const whole = { from: $from.before(), to: $from.after() };
    const cleared = () => slash ? chain().deleteRange({ from: $from.pos - 1, to: $from.pos }) : chain();
    setBlockMenu(null);
    if (block.kind === "h2" || block.kind === "h3") cleared().setHeading({ level: block.kind === "h2" ? 2 : 3 }).run();
    else if (block.kind === "ul") cleared().toggleBulletList().run();
    else if (block.kind === "ol") cleared().toggleOrderedList().run();
    else if (block.kind === "quote") cleared().toggleBlockquote().run();
    else if (block.kind === "hr") cleared().setHorizontalRule().run();
    else if (block.kind === "toc") {
      if (hasToc()) { cleared().run(); setStatus({ text: "目次は 1 つだけです。すでに入っています。", error: false }); }
      else chain().insertContentAt(whole, { type: "toc" }).run();
    } else if (block.kind === "image") { cleared().run(); file.current?.click(); }
    else { cleared().run(); setPanel({ kind: "embed", code: "", error: "", top }); }
  };
  actions.current = {
    choose,
    focusBubble: () => {
      const first = bubble.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
      if (!first) return false;
      first.focus();
      return true;
    },
  };
  /** 書式の帯の中の矢印・Esc（帯は 1 つの道具の並びとして動かす）。 */
  const onBubbleKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (panel?.kind === "link") return;
    const buttons = Array.from(bubble.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") { event.preventDefault(); editor?.commands.focus(); }
    else if (event.key === "ArrowRight" || event.key === "ArrowLeft") { event.preventDefault(); buttons[(index + (event.key === "ArrowRight" ? 1 : buttons.length - 1)) % buttons.length]?.focus(); }
  };

  return <div ref={wrap} className={`cw-rich studio-rich${invalid ? " cw-invalid" : ""}`}>
    {showBubble && <div ref={bubble} className="studio-rich-bubble" role="toolbar" aria-label="本文の書式" aria-controls={id}
      style={bubbleAt ? { top: bubbleAt.top, left: Math.max(0, Math.min(bubbleAt.left, bubbleAt.width - 320)) } : undefined}
      onFocus={() => setBubbleFocused(true)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setBubbleFocused(false); }} onKeyDown={onBubbleKey}>
      {panel?.kind === "link" ? <div className="studio-rich-link">
        <label className="cw-sr" htmlFor={`${id}-link`}>リンク先</label>
        <input ref={linkInput} id={`${id}-link`} type="text" inputMode="url" className="cw-input" value={panel.url} placeholder="https://" autoComplete="off" aria-invalid={panel.error ? true : undefined} aria-describedby={panel.error ? `${id}-link-error` : undefined}
          onChange={(event) => setPanel({ ...panel, url: event.target.value, error: "" })}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); applyLink(); }
            if (event.key === "Escape") { event.preventDefault(); closePanel(); }
          }} />
        <button type="button" className="cw-button cw-primary" onClick={applyLink}>リンクにする</button>
        {active("link") && <button type="button" className="cw-button" onClick={removeLink}>リンクを外す</button>}
        {panel.error && <p className="cw-error" id={`${id}-link-error`}>{panel.error}</p>}
      </div> : <>
        {formats.map((tool) => <button key={tool.id} type="button" className="cw-tool" aria-label={tool.label} title={tool.label} aria-pressed={tool.pressed}
          onMouseDown={(event) => event.preventDefault()} onClick={tool.run}><span aria-hidden="true" data-tool={tool.id}>{tool.short}</span></button>)}
        <button type="button" className="cw-tool" aria-label="リンク" title="リンク" aria-pressed={active("link")} aria-expanded={false} onMouseDown={(event) => event.preventDefault()} onClick={openLink}><span aria-hidden="true">リンク</span></button>
      </>}
    </div>}
    {spot && !blockMenu && <button type="button" className="studio-rich-inserter" aria-label="段を足す" title="段を足す（「/」でも開けます）" tabIndex={-1}
      style={{ top: spot.top }} onMouseDown={(event) => event.preventDefault()} onClick={() => setBlockMenu({ mode: "plus", index: 0 })}>＋</button>}
    {spot && blockMenu && <div id={menuId} className="studio-rich-blocks" role="listbox" aria-label="段の種類" style={{ top: spot.bottom + 4 }}>
      {BLOCKS.map((block, index) => <button key={block.kind} id={`${menuId}-${index}`} type="button" role="option" aria-selected={index === blockMenu.index} tabIndex={-1}
        onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setBlockMenu({ ...blockMenu, index })} onClick={() => choose(index)}>{block.label}</button>)}
    </div>}
    {panel?.kind === "embed" && <div className="cw-rich-link studio-rich-embed-form" style={{ top: panel.top }}>
      <label htmlFor={`${id}-embed`}>埋め込みのコード（Instagram・YouTube・Google マップなどの「埋め込み」で出るもの）</label>
      <textarea ref={embedInput} id={`${id}-embed`} className="cw-input" rows={4} value={panel.code} spellCheck={false} aria-invalid={panel.error ? true : undefined} aria-describedby={panel.error ? `${id}-embed-error` : undefined}
        onChange={(event) => setPanel({ ...panel, code: event.target.value, error: "" })}
        onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); closePanel(); } }} />
      <button type="button" className="cw-button cw-primary" onClick={applyEmbed}>入れる</button>
      <button type="button" className="cw-button" onClick={closePanel}>やめる</button>
      {panel.error && <p className="cw-error" id={`${id}-embed-error`}>{panel.error}</p>}
    </div>}
    <input ref={file} type="file" accept="image/*" multiple hidden tabIndex={-1} aria-label="本文に入れる画像" onChange={(event) => { const chosen = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; insertFiles(chosen, null); }} />
    <div ref={mount} className="studio-rich-mount" />
    {status && <p className={status.error ? "cw-error" : "cw-hint"} role={status.error ? "alert" : "status"}>{status.text}</p>}
  </div>;
}
