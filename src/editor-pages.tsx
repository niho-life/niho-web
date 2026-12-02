"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { parseSiteStyles, type SiteStyles } from "./site-styles.js";
import { renameSiteStyle, type EditingSiteStyleKind, type EditingSiteStylesRename } from "./editing-site-styles.js";
import { Dialog } from "./editor-dialog.js";
import { pageChangeProblems, sameTarget, validatePageChangePlan, type EditorOperation } from "./editor-model.js";
import type { EditorAdapter, EditorBlockRegistry, EditorPage, EditorPageChange, EditorPageChangePlan, EditorPageChangeResult, EditorReleaseWarning, EditorSite, EditorTarget } from "./editor-types.js";
import { resolvedAsset, type LibraryAsset, type ResolvedAssetMap } from "./assets.js";
import { coverAlt, socialImageProblem } from "./editor-assets.js";
import { buildPageTree, findPathConflict, pageUrl, parseSiteSettings, resolvePageMetadata, validatePagePath, type PageMetadata, type PageTreeNode, type PageVisibility, type SiteSettings } from "./pages.js";
import type { AssetReference, ComponentLibrary, PageDocument, PageImage } from "./types.js";
import { DocumentValidationError } from "./validation-utils.js";

const iconPaths = {
  page: "M4.5 2.5h4.8l2.7 2.7v8.3H4.5z M9.2 2.5v2.8H12",
  home: "M2.5 7.4 8 2.8l5.5 4.6 M4 6.3v7.2h8V6.3 M6.6 13.5V10h2.8v3.5",
  folder: "M2.2 4.2h3.9l1.4 1.5h6.3v7.1H2.2z",
  template: "M2.5 2.5h11v11h-11z M2.5 6h11 M6.2 6v7.5",
  search: "M7.2 11.8a4.6 4.6 0 1 0 0-9.2 4.6 4.6 0 0 0 0 9.2z M10.6 10.6l3 3",
  plus: "M8 3.2v9.6 M3.2 8h9.6",
  more: "M3.6 8h.01 M8 8h.01 M12.4 8h.01",
  chevron: "M6.2 4.2 10 8l-3.8 3.8",
  close: "M4.2 4.2l7.6 7.6 M11.8 4.2l-7.6 7.6"
} as const;
export function Icon({ name, className }: { name: keyof typeof iconPaths; className?: string }) {
  return <svg className={className ? `e-icon ${className}` : "e-icon"} viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d={iconPaths[name]} /></svg>;
}

export type PageChangeStart = { action: "create" } | { action: "duplicate"; page: EditorPage } | { action: "update"; page: EditorPage } | { action: "visibility"; page: EditorPage; visibility: PageVisibility } | { action: "delete"; page: EditorPage };
export type PageTranslationStatus = "untranslated" | "available" | "source-newer";
export type FieldOptions = { reason?: string | undefined; multiline?: boolean; placeholder?: string; hint?: (value: string) => ReactNode };
/** editor.tsx の Field を描く関数。未確定・無効な入力の扱いを共通にする。 */
export type FieldRenderer = (name: string, value: string, operation: (value: string) => EditorOperation, key: string, options?: FieldOptions) => ReactNode;

const isConflict = (error: unknown) => !!error && typeof error === "object" && "status" in error && error.status === 409;
const targetOf = (page: EditorTarget): EditorTarget => ({ siteId: page.siteId, pageId: page.pageId, locale: page.locale });
const pageKey = (page: EditorTarget) => `${page.pageId}/${page.locale}`;
const kindLabels: Record<string, string> = { page: "ページ", template: "テンプレート", shared: "コンポーネント" };
/**
 * ページ一覧の行の状態。札（文字のバッジ）ではなく右端の点で示す: 緑＝公開中、灰＝まだ公開していない（プレビューのみ・未公開）、輪郭だけ＝非公開。
 * 文言はホストが渡した publication（label と description）を優先し、ツールチップと読み上げに使う。
 */
export function pageStatus(page: EditorPage): { state: "live" | "unpublished" | "private"; text: string } {
  const host = page.publication ? `${page.publication.label}：${page.publication.description}` : undefined;
  if (page.visibility === "private") return { state: "private", text: host ? `非公開 · ${host}` : "非公開" };
  if (page.published === false) return { state: "unpublished", text: host ?? "未公開" };
  return { state: "live", text: host ?? "公開中" };
}
const publicPath = (page: EditorPage | undefined) => page?.path !== undefined && validatePagePath(page.path) === null ? page.path : undefined;
function metadataFor(document: PageDocument, page: EditorPage | undefined, domain: string | undefined, settings: SiteSettings | undefined, assets?: ResolvedAssetMap): PageMetadata | undefined {
  try { return resolvePageMetadata({ document, site: settings, domain, path: publicPath(page), visibility: page?.visibility, assets }); } catch { return undefined; }
}

/** 公開情報・サイト設定の検証エラーを入力欄向けの文にする。対象外は undefined。 */
export function publicInfoMessage(error: unknown): string | undefined {
  if (!(error instanceof DocumentValidationError) || !/^\$\.(?:meta|site)(?:\.|$)/.test(error.path)) return undefined;
  const field = error.path.replace(/^\$\.(?:meta|site)\.?/, "");
  if (field === "title") return "サイトタイトルは改行なしの120文字以内で入力してください。";
  if (field === "description") return "説明文は改行なしの500文字以内で入力してください。";
  if (field === "ogImage.src" || field === "favicon") return "URL は https:// か / から始まる形式で入力してください。";
  if (field === "ogImage" || field.startsWith("ogImage.asset")) return "ソーシャルカバーの画像を選び直してください。";
  if (field === "ogImage.alt") return "画像の説明は改行なしの300文字以内で入力してください。";
  if (field === "locale") return "言語は ja や ja-JP の形式で入力してください。";
  if (field.startsWith("structuredData")) return "構造化データは16件までです。指定を確認してください。";
  return "公開情報の値を確認してください。";
}

function PageMenu({ page, open, setOpen, disabled, start, actions, pathEditable = true }: { page: EditorPage; open: boolean; setOpen: (open: boolean) => void; disabled: boolean; start: (start: PageChangeStart) => void; actions?: readonly EditorPageChange["action"][]; pathEditable?: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null), toggle = useRef(setOpen);
  toggle.current = setOpen;
  const shown = open && !disabled;
  useEffect(() => { if (open && disabled) toggle.current(false); }, [open, disabled]);
  useEffect(() => {
    if (!shown) return;
    list.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    const owner = trigger.current?.ownerDocument;
    const outside = (event: Event) => { const target = event.target as Node | null; if (target && !list.current?.contains(target) && !trigger.current?.contains(target)) toggle.current(false); };
    owner?.addEventListener("mousedown", outside);
    return () => owner?.removeEventListener("mousedown", outside);
  }, [shown]);
  const choose = (next: PageChangeStart) => { setOpen(false); trigger.current?.focus(); start(next); };
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]")), index = items.indexOf(event.target as HTMLElement);
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus(); }
    else if (event.key === "Tab") setOpen(false);
  }
  const makePrivate = page.visibility !== "private";
  return <>
    <button ref={trigger} type="button" className="e-icon-button e-page-more" aria-label={`${page.title} の操作`} aria-haspopup="menu" aria-expanded={shown} disabled={disabled} onClick={() => setOpen(!open)}><Icon name="more" className="e-icon-dots" /></button>
    {shown && <div ref={list} className="e-menu" role="menu" aria-label={`${page.title} の操作`} onKeyDown={keys}>
      {(!actions || actions.includes("update")) && <button type="button" role="menuitem" onClick={() => choose({ action: "update", page })}>{pathEditable && page.path !== "/" ? "名前とURLを変更" : "ページ名を変更"}</button>}
      {(!actions || actions.includes("duplicate")) && <button type="button" role="menuitem" onClick={() => choose({ action: "duplicate", page })}>複製</button>}
      {(!actions || actions.includes("visibility")) && <button type="button" role="menuitem" className={makePrivate ? "e-danger" : undefined} onClick={() => choose({ action: "visibility", page, visibility: makePrivate ? "private" : "public" })}>{makePrivate ? "非公開にする" : "公開する"}</button>}
      {/* 削除は、対応を宣言したホストの非公開のページだけ（ホームは不可）。公開中の URL を急に 404 にしない。 */}
      {actions?.includes("delete") && page.visibility === "private" && page.path !== "/" && <button type="button" role="menuitem" className="e-danger" onClick={() => choose({ action: "delete", page })}>削除</button>}
    </div>}
  </>;
}

/** 左レールのページ一覧。検索、パスごとのフォルダ、公開状態の点、行ごとの操作を表示する。 */
export function PagePanel({ pages, current, disabled, operations, actions, pathEditable = true, operationsDisabled, unsaved, select, start, releaseSet, releaseSetDisabled = false,
  translationStatusByPage, translationSourceLabel = "原文", translationTargetLabel = "訳文", children }: {
  pages: readonly EditorPage[]; current: EditorTarget | undefined; disabled: boolean;
  /** 見出しの下に置くホスト側の部品（サイトの選択など）。 */
  children?: ReactNode;
  /** ホストがページ操作を実装しているか。 */
  operations: boolean; actions?: readonly EditorPageChange["action"][]; pathEditable?: boolean; operationsDisabled: boolean; unsaved: boolean;
  /** 複数ページ公開を実装したホストだけ指定する。 */
  releaseSet?: (pages: readonly EditorPage[]) => void;
  releaseSetDisabled?: boolean;
  translationStatusByPage?: ReadonlyMap<string, PageTranslationStatus>;
  translationSourceLabel?: string;
  translationTargetLabel?: string;
  select: (page: EditorPage) => void; start: (start: PageChangeStart) => void;
}) {
  const [searching, setSearching] = useState(false), [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<readonly string[]>([]), [menu, setMenu] = useState("");
  const [releaseSelection, setReleaseSelection] = useState<readonly string[]>([]);
  // shared は互換 adapter 上のサイト全体コンポーネント。URL を持つページの検索・フォルダ・件数には混ぜない。
  const visiblePages = pages.filter((page) => page.kind !== "shared");
  // テンプレート（CMS の詳細ページの型）は、パスの階層ではなく「テンプレート」の見出しの下にまとめる。検索はどちらにも同じ条件で効く。
  const needle = searching ? query.trim().toLowerCase() : "";
  const templates = visiblePages.filter((page) => page.kind === "template" && (!needle || [page.title, page.path ?? "", page.pageId].some((value) => String(value).toLowerCase().includes(needle))));
  // 非公開のページ（試験・準備中）は、一覧の下に「非公開のページ（件数）」として畳む。検索中は畳まずに探せるようにする。
  const foldedPrivate = needle ? [] : visiblePages.filter((page) => page.kind !== "template" && page.visibility === "private");
  const tree = buildPageTree(visiblePages.filter((page) => page.kind !== "template" && !foldedPrivate.includes(page)), searching ? query : undefined), multiLocale = new Set(visiblePages.map((page) => page.locale)).size > 1;
  const normal = visiblePages.filter((page) => (page.kind ?? "page") === "page");
  const published = normal.filter((page) => page.visibility !== "private" && page.published !== false).length;
  const releaseCandidates = visiblePages.filter((page) => page.kind !== "shared");
  const selectedReleasePages = releaseCandidates.filter((page) => releaseSelection.includes(pageKey(page)));
  useEffect(() => setReleaseSelection((previous) => previous.filter((key) => releaseCandidates.some((page) => pageKey(page) === key))), [pages]);
  const closeSearch = () => { setSearching(false); setQuery(""); };
  const startSelectedReleaseSet = () => {
    if (releaseSet && selectedReleasePages.length >= 2 && !releaseSetDisabled) {
      const selected = selectedReleasePages;
      setReleaseSelection([]);
      releaseSet(selected);
    }
  };
  function row(node: PageTreeNode): ReactNode {
    if (node.type === "folder") {
      const open = !collapsed.includes(node.path);
      return <li key={`folder:${node.path}`}>
        <button type="button" className="e-page e-folder" aria-expanded={open} title={node.path} style={{ paddingLeft: 4 + node.depth * 14 }}
          onClick={() => setCollapsed((previous) => open ? [...previous, node.path] : previous.filter((path) => path !== node.path))}>
          <Icon name="chevron" className="e-chevron" /><Icon name="folder" /><span className="e-page-name">{node.name}</span>
        </button>
        {open && <ul>{node.children.map(row)}</ul>}
      </li>;
    }
    const page: EditorPage = node.page, kind = page.kind ?? "page", key = pageKey(page), status = pageStatus(page);
    const translationState = translationStatusByPage?.get(page.pageId) ?? page.translationStatus;
    const sourceLabel = translationState && page.locale.split("-", 1)[0]!.toLowerCase() === "ja" ? "日本語" : translationSourceLabel;
    const targetLabel = translationState && page.locale.split("-", 1)[0]!.toLowerCase() === "ja" ? "英語" : translationTargetLabel;
    const translationText = translationState === "source-newer" ? `${sourceLabel}の方が新しい`
      : translationState === "available" ? `${targetLabel}あり` : translationState === "untranslated" ? "未翻訳" : undefined;
    const secondary = [page.path, multiLocale ? page.locale : undefined].filter(Boolean).join(" · ");
    return <li key={key}><div className="e-page-row">
      {releaseSet && kind !== "shared" && <label className="e-page-release-select" title="公開変更セットの対象にする"><input type="checkbox" aria-label={`「${page.title}」を一括公開の対象にする`} checked={releaseSelection.includes(key)} disabled={disabled || releaseSetDisabled || !releaseSelection.includes(key) && releaseSelection.length >= 50}
        onChange={(event) => setReleaseSelection((previous) => event.target.checked ? [...previous, key] : previous.filter((entry) => entry !== key))} /></label>}
      <button type="button" className="e-page" aria-current={current && sameTarget(page, current) ? "page" : undefined} style={{ paddingLeft: 8 + node.depth * 14 }}
        disabled={disabled} title={[page.title, secondary, translationText, status.text].filter(Boolean).join(" · ")} onClick={() => select(page)}>
        <Icon name={kind === "template" ? "template" : page.path === "/" ? "home" : "page"} />
        {/* STUDIO と同じく、ページ名とパスを 1 行に並べる。状態は札ではなく右端の点で示し（緑＝公開中・灰＝未公開・輪郭＝非公開）、文言はツールチップと読み上げに回す。 */}
        <span className="e-page-label"><span className="e-page-name">{page.title}</span>{secondary && <span className="e-page-path">{secondary}</span>}
          {translationText && translationState && <span className={`e-page-translation-state is-${translationState}`}>{translationText}</span>}</span>
        <span className={`e-page-state is-${status.state}`} role="img" aria-label={status.text} title={status.text} />
      </button>
      {operations && (!actions || actions.some((action) => action !== "create")) && (kind === "page" ? <PageMenu page={page} open={menu === key} setOpen={(open) => setMenu(open ? key : "")} disabled={disabled || operationsDisabled} start={start} pathEditable={pathEditable} {...(actions ? { actions } : {})} /> : <span className="e-page-more-spacer" aria-hidden="true" />)}
    </div></li>;
  }
  return <div className="e-pages">
    <div className="e-panel-head e-pages-head"><div><h2>ページ</h2><p>編集するページを選択</p></div>
      <div className="e-pages-actions"><button type="button" className="e-icon-button" aria-label="検索" aria-pressed={searching} onClick={() => searching ? closeSearch() : setSearching(true)}><Icon name="search" /></button>
        {operations && (!actions || actions.includes("create")) && <button type="button" className="e-icon-button" aria-label="ページを追加" title={unsaved ? "保存してから追加できます" : "ページを追加"} disabled={disabled || operationsDisabled} onClick={() => start({ action: "create" })}><Icon name="plus" /></button>}</div>
    </div>
    {children}
    {releaseSet && <div className="e-page-release-set">
      <p>{selectedReleasePages.length ? `${selectedReleasePages.length} ページを選択中（最大50ページ）。差分のないページは公開対象から除外します。` : "公開するページを複数選択すると、差分をまとめて確認できます（最大50ページ）。"}</p>
      {unsaved && <p role="status">現在の編集内容を保存してから、変更セットを作成してください。</p>}
      <div><button type="button" className="e-small" disabled={disabled || releaseSetDisabled || selectedReleasePages.length < 2} onClick={startSelectedReleaseSet}>選択したページの変更を確認</button>
        {selectedReleasePages.length > 0 && <button type="button" className="e-small" disabled={disabled || releaseSetDisabled} onClick={() => setReleaseSelection([])}>選択解除</button>}</div>
    </div>}
    {searching && <input className="e-page-search" type="search" aria-label="ページを検索" placeholder="ページ名・パスで検索" value={query} autoFocus
      onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); closeSearch(); } }} />}
    {tree.length > 0 && <ul className="e-page-tree">{tree.map(row)}</ul>}
    {templates.length > 0 && <section className="e-page-section" aria-label="テンプレート"><h3>テンプレート</h3><ul className="e-page-tree e-page-templates">{templates.map((page) => row({ type: "page", page, depth: 0 }))}</ul></section>}
    {foldedPrivate.length > 0 && <details className="e-page-section e-page-private" open={foldedPrivate.some((page) => !!current && sameTarget(page, current)) || undefined}>
      <summary>非公開のページ（{foldedPrivate.length}）</summary><ul className="e-page-tree">{foldedPrivate.map((page) => row({ type: "page", page, depth: 0 }))}</ul></details>}
    {!tree.length && !templates.length && !foldedPrivate.length && <p className="e-help">{searching && query.trim() ? "一致するページはありません" : "ページがありません"}</p>}
    <p className="e-page-count">公開中 {published} / {normal.length} ページ</p>
  </div>;
}

export function pageChangeNotice(change: EditorPageChange, pathEditable = true): string {
  return change.action === "create" ? "ページを作成しました。" : change.action === "duplicate" ? "ページを複製しました。" : change.action === "update" ? pathEditable && change.path !== "/" ? "ページ名とURLを変更しました。" : "ページ名を変更しました。"
    : change.action === "delete" ? "ページを削除しました。" : change.visibility === "private" ? "ページを非公開にしました。" : "ページを公開状態にしました。";
}
const dialogTitle = (start: PageChangeStart, pathEditable = true) => start.action === "delete" ? "ページを削除" : start.action === "visibility" ? start.visibility === "private" ? "ページを非公開にする" : "ページを公開する"
  : start.action === "create" ? "ページを追加" : start.action === "duplicate" ? "ページを複製" : pathEditable ? "ページ名とURLを変更" : "ページ名を変更";
function initialValues(start: PageChangeStart, pages: readonly EditorPage[], site: EditorSite, locale: string): { title: string; path: string } {
  const free = (base: string, pageLocale: string) => {
    for (let index = 1; index < 100; index++) { const candidate = index === 1 ? base : `${base}-${index}`; if (!findPathConflict(pages, { siteId: site.id, locale: pageLocale, path: candidate })) return candidate; }
    return base;
  };
  if (start.action === "create") return { title: "", path: free("/new-page", locale) };
  if (start.action === "duplicate") return { title: `${start.page.title} のコピー`, path: free(`${start.page.path === undefined ? "/new-page" : start.page.path === "/" ? "/home" : start.page.path}-copy`, start.page.locale) };
  return { title: start.page.title, path: start.page.path ?? "" };
}

/** ページ操作の二段階確認。影響を確認し、明示の同意後だけ反映する。 */
export function PageChangeDialog({ start, site, pages, locale, prepare, apply, direct, directVersion, applied, conflicted, reload, close, pathEditable = true }: {
  pathEditable?: boolean;
  start: PageChangeStart; site: EditorSite; pages: readonly EditorPage[];
  /** 新しいページの locale。 */
  locale: string;
  prepare?: (change: EditorPageChange, signal: AbortSignal) => Promise<EditorPageChangePlan>;
  apply?: (plan: EditorPageChangePlan, signal: AbortSignal) => Promise<EditorPageChangeResult>;
  direct?: NonNullable<EditorAdapter["changePageNow"]>;
  directVersion?: string;
  applied: (page: EditorPage, change: EditorPageChange) => void; conflicted: () => Promise<boolean>; reload: () => void; close: () => void;
}) {
  const canEditPath = pathEditable && !(start.action === "update" && start.page.path === "/");
  const [initial] = useState(() => initialValues(start, pages, site, locale));
  const version = useRef(directVersion);
  const [title, setTitle] = useState(initial.title), [path, setPath] = useState(initial.path), [touched, setTouched] = useState<readonly string[]>([]);
  const [plan, setPlan] = useState<EditorPageChangePlan | null>(null), [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(""), [message, setMessage] = useState(""), [unknown, setUnknown] = useState(false);
  const controller = useRef<AbortController | null>(null), id = useId();
  useEffect(() => () => controller.current?.abort(), []);
  const change: EditorPageChange = start.action === "create" ? { action: "create", siteId: site.id, locale, title, path }
    : start.action === "duplicate" ? { action: "duplicate", source: targetOf(start.page), title, path }
    : start.action === "update" ? { action: "update", target: targetOf(start.page), title, path }
    : start.action === "delete" ? { action: "delete", target: targetOf(start.page) }
    : { action: "visibility", target: targetOf(start.page), visibility: start.visibility };
  const problems = pageChangeProblems(change, pages, site), makePrivate = start.action === "visibility" && start.visibility === "private" || start.action === "delete";
  const problemFor = (field: "title" | "path", value: string) => touched.includes(field) || value !== "" ? problems.find((problem) => problem.field === field)?.message : undefined;
  // 変えていないときの「変更してください」は、開いた直後から文で出さず、押せないボタンの title で伝える。
  const titleProblem = problemFor("title", title), pathProblem = problemFor("path", path), changeProblem = problems.find((problem) => problem.field === "change")?.message;
  // 本文に出さないのは「まだ変えていない」ときだけ。ページが見つからない・すでに非公開などの理由は本文に出す。
  const unchanged = start.action === "update" && title === start.page.title && path === start.page.path;
  const begin = () => { controller.current?.abort(); const next = new AbortController(); controller.current = next; return next; };
  async function review() {
    if (problems.length || busy || unknown) return;
    const current = begin(), requested = structuredClone(change); setBusy(direct ? "反映中…" : "影響を確認中…"); setMessage("");
    if (direct) {
      try {
        const result = await direct(requested, current.signal, version.current);
        if (current.signal.aborted) return;
        if (result.status === "conflict") {
          version.current = undefined;
          await conflict();
        } else applied(result.page, requested);
      } catch {
        if (!current.signal.aborted) {
          setUnknown(true);
          setMessage("反映されたか確認できません。ページ一覧を再読込して状態を確認してください。");
        }
      } finally { if (!current.signal.aborted) setBusy(""); }
      return;
    }
    try {
      const result = await prepare!(requested, current.signal);
      if (current.signal.aborted) return;
      setPlan(validatePageChangePlan(structuredClone(result), requested, site)); setConfirmed(false);
    } catch (error) {
      if (current.signal.aborted) return;
      if (isConflict(error)) await conflict();
      else setMessage("影響を確認できませんでした。権限と入力を確認して再試行してください。");
    }
    finally { if (!current.signal.aborted) setBusy(""); }
  }
  async function conflict() {
    setPlan(null); setConfirmed(false);
    const refreshed = await conflicted();
    setMessage(refreshed
      ? "ほかの変更と競合しました（409）。ページ一覧を再読込しました。入力内容を確認してやり直してください。"
      : "ほかの変更と競合しました（409）。入力内容は保持しています。ページ一覧を再読込してください。");
    if (direct && !refreshed) setUnknown(true);
  }
  async function confirm() {
    if (!plan || !confirmed || busy || unknown) return;
    const current = begin(); setBusy("反映中…"); setMessage("");
    try {
      const result = await apply!(plan, current.signal);
      if (current.signal.aborted) return;
      if (result.status === "conflict") { await conflict(); return; }
      const page = result.status === "applied" ? result.page : undefined;
      if (!page || page.siteId !== site.id || typeof page.pageId !== "string" || typeof page.locale !== "string" || typeof page.title !== "string") throw new Error("invalid result");
      applied(page, plan.change);
    } catch (error) {
      if (current.signal.aborted) return;
      if (isConflict(error)) await conflict();
      else { setUnknown(true); setMessage("反映されたか確認できません。ページ一覧を再読込して状態を確認してください。"); }
    } finally { if (!current.signal.aborted) setBusy(""); }
  }
  const touch = (field: string) => setTouched((previous) => previous.includes(field) ? previous : [...previous, field]);
  const status = <>{busy && <p className="e-help" role="status">{busy}</p>}{message && <p className="e-help e-problem" role="alert">{message}</p>}</>;
  let body: ReactNode;
  if (!plan) {
    body = <>
      <h2>{dialogTitle(start, canEditPath)}</h2>
      {start.action !== "create" && <p className="e-help">{start.page.title}{start.page.path ? ` · ${start.page.path}` : ""}</p>}
      {start.action === "update" && !canEditPath && <p className="e-help">{start.page.path === "/" && pathEditable ? "ホームのURLは固定です。ページ名だけ変更できます。" : "URL変更はまだ利用できません。ページ名だけを変更できます。"}</p>}
      {start.action === "delete" ? <p>「{start.page.title}」を削除します。このページへのリンクは 404 になります。削除したページは元に戻せません。</p>
      : start.action === "visibility" ? <p>{makePrivate ? "公開中のURLは表示されなくなり、検索エンジンと sitemap からも外れます。" + (direct ? "" : "次の画面でリンク元とナビゲーションへの影響を確認できます。") : "公開サイトにこのページを表示できる状態にします。表示する内容は、公開済みの版です。"}</p> : <>
        <label className="e-field" htmlFor={`${id}-title`}><span>ページ名</span>
          <input id={`${id}-title`} value={title} autoFocus disabled={!!busy} aria-invalid={!!titleProblem}
            aria-describedby={titleProblem ? `${id}-title-problem` : start.action === "update" ? `${id}-title-help` : undefined}
            onChange={(event) => setTitle(event.target.value)} onBlur={() => touch("title")} />
          {titleProblem && <small id={`${id}-title-problem`} className="e-help e-problem" role="alert">{titleProblem}</small>}
          {/* 一覧の名前と、検索結果・タブのタイトル（ページの設定の「ページタイトル」）は別の値。変えても検索結果のタイトルは変わらない。 */}
          {start.action === "update" && !titleProblem && <small id={`${id}-title-help`} className="e-help">一覧とパンくずに出る短い名前です。検索結果やブラウザのタブに出るタイトルは「ページの設定」で変えます。</small>}
        </label>
        <label className="e-field" htmlFor={`${id}-path`}><span>URL パス</span>
          <span className="e-url-input">{site.domains[0] && <span className="e-url-prefix" aria-hidden="true">{site.domains[0]}</span>}
            <input id={`${id}-path`} readOnly={start.action === "update" && !canEditPath} value={path} disabled={!!busy} spellCheck={false} autoCapitalize="off" placeholder="/about/team" aria-invalid={!!pathProblem}
              aria-describedby={(start.action === "update" && !canEditPath) || pathProblem ? `${id}-path-help` : undefined}
              onChange={(event) => setPath(event.target.value)} onBlur={() => touch("path")} /></span>
          {pathProblem && <small className="e-help e-problem" role="alert">{pathProblem}</small>}
          {/* 書き方の説明は、誤ったときだけ出す（#708）。 */}
          {start.action === "update" && !canEditPath ? <small id={`${id}-path-help`} className="e-help">{start.page.path === "/" && pathEditable ? "ホームのURLは変更できません。" : "このホストではURLは表示のみです。"}</small>
            : pathProblem ? <small id={`${id}-path-help`} className="e-help">半角英小文字・数字と - _ を / で区切ります。例: /about/team</small> : null}
        </label>
      </>}
      {direct && start.action === "update" && canEditPath && path !== start.page.path && <p className="e-help">変更後の URL は、次にページを公開したときに使われます。</p>}
      {changeProblem && !unchanged && <p className="e-help" role="alert">{changeProblem}</p>}
      {status}
      <div className="e-actions"><button type="button" disabled={!!busy} onClick={close}>キャンセル</button>{unknown && direct ? <button type="button" className="e-primary" disabled={!!busy} onClick={() => {
        setBusy("読込中…");
        void conflicted().then((refreshed) => { if (refreshed) { version.current = undefined; setUnknown(false); setMessage(""); } }).finally(() => setBusy(""));
      }}>ページ一覧を再読込</button> : <button type="button" className={direct && makePrivate ? "e-danger-primary" : "e-primary"} title={changeProblem} disabled={problems.length > 0 || !!busy} onClick={() => void review()}>{direct ? start.action === "delete" ? "削除する" : makePrivate ? "非公開にする" : start.action === "create" ? "ページを作成" : "変更を反映" : "影響を確認"}</button>}</div>
    </>;
  } else {
    const { impact } = plan, list = (items: readonly string[], empty: string) => items.length ? <ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p className="e-help">{empty}</p>;
    const beforeEmpty = start.action === "create" || start.action === "duplicate" ? "（新しいページ）" : start.action === "visibility" && !makePrivate ? "（非公開）" : "（なし）";
    body = <>
      <h2>変更の影響を確認</h2>
      <p>反映先のドメイン</p><p className="e-domain">{plan.domain}</p>
      <div className="e-impact">
        <h3>URL</h3>
        <dl className="e-rows"><div><dt>変更前</dt><dd>{impact.before ?? beforeEmpty}</dd></div><div><dt>変更後</dt><dd>{impact.after ?? (makePrivate ? "公開サイトに表示されなくなります" : "（なし）")}</dd></div></dl>
        {impact.redirect && <><h3>リダイレクト</h3><p className="e-url-change">{impact.redirect.from} → {impact.redirect.to}</p></>}
        <h3>このページへのリンク</h3>
        {impact.linkedFrom.length ? <ul>{impact.linkedFrom.map((link, index) => <li key={index}>{link.title} · {link.count} 件</li>)}</ul> : <p className="e-help">{impact.redirect ? "リンク元の個別件数は未集計です。影響するナビゲーションと注意事項を確認してください。" : "リンク元はありません"}</p>}
        <h3>影響するナビゲーション</h3>{list(impact.navigation, "ありません")}
        {impact.notes.length > 0 && <><h3>注意事項</h3>{list(impact.notes, "")}</>}
      </div>
      <label className="e-check"><input type="checkbox" checked={confirmed} disabled={!!busy || unknown} onChange={(event) => setConfirmed(event.target.checked)} />影響を確認し、この変更を反映することに同意しました</label>
      {status}
      <div className="e-actions">{unknown ? <><button type="button" autoFocus className="e-primary" onClick={reload}>ページ一覧を再読込</button><button type="button" onClick={close}>閉じる</button></>
        : <><button type="button" autoFocus disabled={!!busy} onClick={() => { setPlan(null); setConfirmed(false); setMessage(""); }}>戻る</button>
          <button type="button" className={makePrivate ? "e-danger-primary" : "e-primary"} disabled={!confirmed || !!busy} onClick={() => void confirm()}>{makePrivate ? "非公開にする" : "変更を反映"}</button></>}</div>
    </>;
  }
  return <Dialog name={dialogTitle(start, canEditPath)} dismiss={() => { if (!busy) close(); }}>{body}</Dialog>;
}

/** imageAsset があれば imageSrc より優先する（素材とURLはどちらか一方）。 */
type SiteForm = { title: string; description: string; imageSrc: string; imageAsset: AssetReference | null; imageAlt: string; favicon: string; locale: string; noindex: boolean };
const emptyForm: SiteForm = { title: "", description: "", imageSrc: "", imageAsset: null, imageAlt: "", favicon: "", locale: "", noindex: false };
const formFrom = (settings: SiteSettings): SiteForm => {
  const image = settings.ogImage;
  return { title: settings.title, description: settings.description ?? "", imageSrc: image && "src" in image ? image.src : "", imageAsset: image && "asset" in image ? { ...image.asset } : null,
    imageAlt: image?.alt ?? "", favicon: settings.favicon ?? "", locale: settings.locale, noindex: !!settings.noindex };
};
const formImage = (form: SiteForm): PageImage | undefined => form.imageAsset ? { asset: form.imageAsset, alt: form.imageAlt } : form.imageSrc ? { src: form.imageSrc, alt: form.imageAlt } : undefined;
const settingsFrom = (form: SiteForm) => {
  const image = formImage(form);
  return { title: form.title, ...(form.description.trim() ? { description: form.description } : {}), ...(image ? { ogImage: image } : {}),
    ...(form.favicon ? { favicon: form.favicon } : {}), locale: form.locale, ...(form.noindex ? { noindex: true } : {}) };
};
export type SiteSettingsState = {
  /** readSiteSettings / saveSiteSettings をホストが実装しているか。 */
  supported: boolean; editable: boolean; metadataEditable: boolean;
  status: "idle" | "loading" | "error" | "ready";
  /** 保存済みの設定。 */
  settings: SiteSettings | undefined;
  /** site.styles の draft snapshot を識別する opaque version。 */
  version: string | undefined;
  publishedVersion: string | undefined; publishedStyles: SiteStyles | undefined;
  publicationResult: { readonly urls: readonly string[]; readonly elapsedMs: number; readonly warnings: readonly EditorReleaseWarning[] } | null;
  styleSaveEpoch: number; styles: SiteStyles; stylesDirty: boolean; latest: SiteSettings | undefined;
  editStyles: (styles: SiteStyles) => string | undefined;
  renameStyle: (kind: EditingSiteStyleKind, from: string, to: string) => string | undefined;
  form: SiteForm; dirty: boolean; problem: string | undefined; canSave: boolean; busy: boolean;
  message: { text: string; alert: boolean } | null; conflict: boolean;
  /** ホストが共通スタイルだけを公開できる。false のホストは、保存した下書きをサイトの公開で出す。 */
  stylesPublishable: boolean; canPublishStyles: boolean; publishStyles: () => Promise<void>;
  edit: (patch: Partial<SiteForm>) => void; reset: () => void; reload: () => void;
  acceptSnapshot: (snapshot: { settings: SiteSettings; version: string; publishedVersion?: string; publishedStyles?: SiteStyles }) => void; save: () => Promise<void>;
};
/** サイト設定は文書と別に、opaque な version の楽観ロックで保存する。 */
export function useSiteSettings(adapter: EditorAdapter, siteId: string, blocks: EditorBlockRegistry, components?: ComponentLibrary): SiteSettingsState {
  void blocks; void components;
  const [loaded, setLoaded] = useState<{ siteId: string; settings: SiteSettings; version: string; publishedVersion?: string; publishedStyles?: SiteStyles } | null>(null);
  const [status, setStatus] = useState<SiteSettingsState["status"]>("idle"), [form, setForm] = useState(emptyForm), [epoch, setEpoch] = useState(0);
  const [styleSaveEpoch, setStyleSaveEpoch] = useState(0);
  const [publicationResult, setPublicationResult] = useState<SiteSettingsState["publicationResult"]>(null);
  const [styles, setStyles] = useState<SiteStyles>({}), [latest, setLatest] = useState<SiteSettings>();
  const [styleRenames, setStyleRenames] = useState<EditingSiteStylesRename[]>([]);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<SiteSettingsState["message"]>(null), [conflict, setConflict] = useState(false);
  const saving = useRef<AbortController | null>(null);
  useEffect(() => {
    saving.current?.abort(); saving.current = null; setLoaded(null); setForm(emptyForm); setStyles({}); setStyleRenames([]); setLatest(undefined); setMessage(null); setConflict(false); setBusy(false);
    if (!siteId || !adapter.readSiteSettings) { setStatus("idle"); return; }
    const controller = new AbortController(); setStatus("loading");
    adapter.readSiteSettings(siteId, controller.signal).then((snapshot) => {
      if (controller.signal.aborted) return;
      if (!snapshot || typeof snapshot.version !== "string" || !snapshot.version) throw new Error("version is required");
      const settings = parseSiteSettings(snapshot.settings);
      setLoaded({ siteId, settings, version: snapshot.version,
        ...(snapshot.publishedVersion === undefined ? {} : { publishedVersion: snapshot.publishedVersion }),
        ...(snapshot.publishedStyles === undefined ? {} : { publishedStyles: parseSiteStyles(snapshot.publishedStyles) }) });
      setForm(formFrom(settings)); setStyles(parseSiteStyles(settings)); setStatus("ready");
    }).catch(() => { if (!controller.signal.aborted) setStatus("error"); });
    return () => controller.abort();
  }, [adapter, siteId, epoch]);
  useEffect(() => () => saving.current?.abort(), []);
  const stylesDirty = status === "ready" && !!loaded && JSON.stringify(styles) !== JSON.stringify(parseSiteStyles(loaded.settings));
  const dirty = status === "ready" && !!loaded && (stylesDirty || JSON.stringify(form) !== JSON.stringify(formFrom(loaded.settings)));
  let parsed: SiteSettings | undefined, problem: string | undefined;
  if (dirty) try { parsed = parseSiteSettings({ ...settingsFrom(form), ...styles }); } catch (error) { problem = publicInfoMessage(error) ?? "サイト設定の値を確認してください。"; }
  const editable = typeof adapter.saveSiteSettings === "function";
  const metadataEditable = adapter.siteSettingsMetadataEditable !== false;
  async function save() {
    if (!loaded || !parsed || !adapter.saveSiteSettings || saving.current) return;
    const controller = new AbortController(), settings = parsed; saving.current = controller; setBusy(true); setMessage(null); setConflict(false);
    const failed = (error?: unknown) => {
      if (isConflict(error)) { setConflict(true); setMessage({ text: "サイト設定が競合しました（409）。入力を保持しています。", alert: true }); }
      else setMessage({ text: "サイト設定を保存できませんでした。入力を保持しています。", alert: true });
    };
    try {
      if (stylesDirty) {
        const current = await adapter.readSiteSettings!(loaded.siteId, controller.signal);
        if (controller.signal.aborted) return;
        const currentSettings = parseSiteSettings(current.settings);
        if (current.version !== loaded.version || JSON.stringify(currentSettings) !== JSON.stringify(loaded.settings)) { setLatest(currentSettings); failed({ status: 409 }); return; }
      }
      const result = await adapter.saveSiteSettings({ siteId: loaded.siteId, settings: structuredClone(settings), expectedVersion: loaded.version,
        ...(stylesDirty ? { previousStyles: parseSiteStyles(loaded.settings) } : {}), ...(styleRenames.length ? { styleRenames: structuredClone(styleRenames) } : {}) }, controller.signal);
      if (controller.signal.aborted) return;
      if (result.status === "conflict") { try { const conflictSnapshot = await adapter.readSiteSettings!(loaded.siteId, controller.signal); if (!controller.signal.aborted) setLatest(parseSiteSettings(conflictSnapshot.settings)); } catch { /* 比較の取得に失敗しても入力を保持する。 */ } failed({ status: 409 }); return; }
      if (result.status === "referenced") {
        const places = result.usages.map((usage) => `${usage.id}${usage.locale ? ` (${usage.locale})` : ""}${usage.path ? `: ${usage.path}` : ""}`);
        setMessage({ text: `使用中の共通値は削除できません: ${places.join("、")}`, alert: true }); return;
      }
      if (result.status !== "saved" || typeof result.version !== "string" || !result.version || result.version === loaded.version) throw new Error("version must advance");
      const savedStyles = result.styles ? parseSiteStyles(result.styles) : parseSiteStyles(settings);
      const savedSettings = parseSiteSettings({ ...settings, ...savedStyles });
      setLoaded({ ...loaded, settings: savedSettings, version: result.version }); setForm(formFrom(savedSettings)); setStyles(savedStyles); setStyleRenames([]);
      if (stylesDirty) setStyleSaveEpoch((value) => value + 1); setLatest(undefined); setMessage({ text: "サイト設定を保存しました。", alert: false });
    } catch (error) { if (!controller.signal.aborted) failed(error); }
    finally { if (saving.current === controller) { saving.current = null; setBusy(false); } }
  }
  async function publishStyles() {
    if (!loaded || !adapter.publishSiteStyles || !loaded.publishedVersion || !loaded.publishedStyles || dirty || saving.current) return;
    const controller = new AbortController(); saving.current = controller; setBusy(true); setMessage(null); setConflict(false); setPublicationResult(null);
    try {
      const result = await adapter.publishSiteStyles({ siteId: loaded.siteId, expectedDraftVersion: loaded.version,
        expectedPublishedVersion: loaded.publishedVersion }, controller.signal);
      if (controller.signal.aborted) return;
      if (result.status === "conflict") { setConflict(true); setMessage({ text: "共通スタイルの公開状態が競合しました。最新状態を読み込んでください。", alert: true }); return; }
      if (result.status === "failed") { setMessage({ text: `${result.failedUrl} の生成に失敗しました。${result.message}`, alert: true }); return; }
      if (result.status !== "published" || !result.version || result.version === loaded.publishedVersion) throw new Error("published version must advance");
      const publishedStyles = parseSiteStyles(result.styles);
      setLoaded({ ...loaded, publishedVersion: result.version, publishedStyles });
      setPublicationResult({ urls: result.urls, elapsedMs: result.elapsedMs, warnings: result.warnings });
      setMessage({ text: `サイト共通スタイルを公開しました（${result.urls.length} URL、${result.elapsedMs} ms、SEO警告 ${result.warnings.length}件）。`, alert: false });
    } catch { if (!controller.signal.aborted) setMessage({ text: "サイト共通スタイルを公開できませんでした。保存状態を確認してください。", alert: true }); }
    finally { if (saving.current === controller) { saving.current = null; setBusy(false); } }
  }
  function renameStyle(kind: EditingSiteStyleKind, from: string, to: string): string | undefined {
    if (!loaded || !editable || status !== "ready" || busy) return "サイト設定を読み込んでから編集してください。";
    try {
      const original = parseSiteStyles(loaded.settings), definitions = kind === "token" ? original.tokens ?? {} : original.textStyles ?? {};
      if (Object.hasOwn(definitions, to)) throw new TypeError("rename target existed in the saved styles");
      const next = renameSiteStyle(styles, kind, from, to);
      const pending = [...styleRenames], priorIndex = pending.findIndex((item) => item.styleKind === kind && item.to === from);
      if (priorIndex >= 0) {
        const prior = pending[priorIndex]!; pending.splice(priorIndex, 1);
        if (Object.hasOwn(definitions, prior.from)) pending.push({ type: "rename", styleKind: kind, from: prior.from, to });
      } else if (Object.hasOwn(definitions, from)) pending.push({ type: "rename", styleKind: kind, from, to });
      setStyleRenames(pending); setStyles(next); setMessage(null); return undefined;
    } catch { return "新しい識別名が既存の共通スタイルと重ならないか確認してください。"; }
  }
  const publishedVersion = loaded?.siteId === siteId ? loaded.publishedVersion : undefined;
  const publishedStyles = loaded?.siteId === siteId ? loaded.publishedStyles : undefined;
  const canPublishStyles = typeof adapter.publishSiteStyles === "function" && !!loaded && !!publishedVersion && !!publishedStyles
    && !dirty && !busy && JSON.stringify(styles) !== JSON.stringify(publishedStyles);
  return {
    supported: typeof adapter.readSiteSettings === "function", editable, metadataEditable, status, settings: loaded?.siteId === siteId ? loaded.settings : undefined,
    version: loaded?.siteId === siteId ? loaded.version : undefined, publishedVersion, publishedStyles, form, dirty, problem, styles, stylesDirty, latest, styleSaveEpoch,
    publicationResult,
    editStyles: (next) => { if (!editable || status !== "ready" || busy) return "サイト設定を読み込んでから編集してください。"; try { setStyles(parseSiteStyles(next)); setMessage(null); return undefined; } catch { return "共通スタイルの参照・種類・値を確認してください。"; } },
    renameStyle, stylesPublishable: typeof adapter.publishSiteStyles === "function", canPublishStyles,
    canSave: editable && dirty && !!parsed && !busy, busy, message, conflict,
    edit: (patch) => { setForm((previous) => ({ ...previous, ...patch })); setMessage(null); },
    reset: () => { if (loaded) { setForm(formFrom(loaded.settings)); setStyles(parseSiteStyles(loaded.settings)); } setStyleRenames([]); setMessage(null); setConflict(false); },
    reload: () => setEpoch((value) => value + 1),
    acceptSnapshot: (snapshot) => {
      if (dirty || typeof snapshot.version !== "string" || !snapshot.version) return;
      const settings = parseSiteSettings(snapshot.settings);
      const sameSite = loaded?.siteId === siteId;
      setLoaded({ siteId, settings, version: snapshot.version,
        ...(snapshot.publishedVersion === undefined ? sameSite && loaded.publishedVersion !== undefined ? { publishedVersion: loaded.publishedVersion } : {} : { publishedVersion: snapshot.publishedVersion }),
        ...(snapshot.publishedStyles === undefined ? sameSite && loaded.publishedStyles !== undefined ? { publishedStyles: loaded.publishedStyles } : {} : { publishedStyles: parseSiteStyles(snapshot.publishedStyles) }) });
      setForm(formFrom(settings)); setStyles(parseSiteStyles(settings)); setStyleRenames([]);
      setStatus("ready"); setLatest(undefined); setMessage(null); setConflict(false);
    },
    save, publishStyles
  };
}

/** 素材 adapter があるホストで、ソーシャルカバーを素材から選ぶための値。 */
export type CoverPicker = { assets: ResolvedAssetMap; failed: boolean; pick: () => void };
/** プレビューに使う URL。素材は解決できた場合だけ、URL は https か公開ドメイン付きの / パス。 */
function coverSource(image: PageImage | undefined, assets: ResolvedAssetMap | undefined, domain: string | undefined): string | undefined {
  if (!image) return undefined;
  if ("asset" in image) return assets ? resolvedAsset(assets, image.asset)?.src : undefined;
  return image.src.startsWith("https://") ? image.src : image.src.startsWith("/") && domain ? `${domain}${image.src}` : undefined;
}
/** 文書・サイト設定（保存済みと入力中）のソーシャルカバーの素材参照。プレビュー用に解決する。 */
export function coverReferences(document: PageDocument | undefined, state: SiteSettingsState): AssetReference[] {
  return [document?.meta?.ogImage, state.settings?.ogImage, formImage(state.form)].flatMap((image) => image && "asset" in image ? [image.asset] : []);
}
/** サイト設定のソーシャルカバーに素材を入れる。保存はサイト設定の保存で行う。 */
export function chooseSiteCover(state: SiteSettingsState, asset: LibraryAsset): string | undefined {
  if (!state.editable || state.status !== "ready" || state.busy) return "サイト設定を編集できる状態になってから選んでください。";
  const problem = socialImageProblem(asset);
  if (problem) return problem;
  state.edit({ imageAsset: { provider: asset.provider, id: asset.id }, imageSrc: "", imageAlt: coverAlt(asset, state.form.imageAlt) });
  return undefined;
}
/**
 * ソーシャルカバー。素材を選べる画面では STUDIO と同じく、画像のタイルを押して素材から選び、右上の × で外す。
 * URL の入力と画像の説明の欄は、素材を使えないホストだけに出す（素材から選んだ画像の説明は素材の説明を使う）。
 */
function SocialCoverField({ image, src, cover, disabled, locked, empty, clear, url, alt }: {
  image: PageImage | undefined; src: string | undefined; cover: CoverPicker | undefined; disabled: boolean; locked?: string | undefined; empty: string;
  /** 無ければ × を出さない（訳文では原文の画像を外せない）。 */
  clear: (() => void) | undefined; url: ReactNode; alt: ReactNode;
}) {
  if (!cover) return <>{url}{alt}{src && <img className="e-cover" src={src} alt="" />}</>;
  const action = image ? "画像を変更" : "画像を選ぶ", off = disabled || !!locked;
  return <div className="e-cover-field">
    <button type="button" className="e-cover e-cover-frame" aria-label={action} title={locked ?? action} data-action={action} disabled={off} onClick={cover.pick}>
      {src ? <img src={src} alt="" /> : <span>{image ? "画像を表示できません" : empty}</span>}
    </button>
    {image && clear && <button type="button" className="e-cover-remove" aria-label="画像を外す" title="画像を外す" disabled={off} onClick={clear}><Icon name="close" /></button>}
    {image && "asset" in image && !src && cover.failed && <small className="e-help e-problem">画像の情報を取得できませんでした。</small>}
  </div>;
}

function TextInput({ label, value, change, disabled, multiline = false, placeholder }: { label: string; value: string; change: (value: string) => void; disabled: boolean; multiline?: boolean; placeholder?: string }) {
  const id = useId(), props = { id, value, disabled, placeholder, onChange: (event: { target: { value: string } }) => change(event.target.value) };
  return <label className="e-field" htmlFor={id}><span>{label}</span>{multiline ? <textarea {...props} rows={3} /> : <input {...props} />}</label>;
}
/** 右レール「サイト」タブの内容。サイト設定は文書と別に保存する。 */
export function SiteSettingsPanel({ site, state, cover }: { site: EditorSite | undefined; state: SiteSettingsState; cover?: CoverPicker | undefined }) {
  const { form, status } = state, locked = !state.editable || state.busy, metadataLocked = locked || !state.metadataEditable, image = formImage(form);
  return <div className="e-site-settings">
    <section className="e-section"><h3>公開ドメイン</h3>{site && <p className="e-help">{site.name}</p>}
      {site?.domains.length ? <ul className="e-domains">{site.domains.map((domain) => <li key={domain}>{domain}</li>)}</ul> : <p className="e-help">公開ドメインはありません。</p>}
    </section>
    <section className="e-section"><h3>サイト共通の設定</h3>
      {!state.supported ? <p className="e-help">このサイトではサイト設定を編集できません。</p>
        : status === "error" ? <><p className="e-help e-problem" role="alert">サイト設定を読み込めませんでした。</p><button type="button" className="e-small" onClick={state.reload}>再試行</button></>
        : status !== "ready" ? <p className="e-help" role="status">サイト設定を読み込み中…</p>
        : <>
          {!state.metadataEditable && <p className="e-help">サイト名・説明・画像は、サイトの設定（Studio ではプロジェクト設定）で変えます。ここではスタイルだけ保存できます。</p>}
          <TextInput label="サイトタイトル" value={form.title} disabled={metadataLocked} change={(title) => state.edit({ title })} />
          <TextInput label="説明文" value={form.description} disabled={metadataLocked} multiline change={(description) => state.edit({ description: description.replace(/[\r\n]+/g, " ") })} />
          <h4>ソーシャルカバー</h4>
          <SocialCoverField image={image} src={coverSource(image, cover?.assets, site?.domains[0])} cover={cover} disabled={metadataLocked} empty="画像は未設定です" clear={() => state.edit({ imageSrc: "", imageAsset: null, imageAlt: "" })}
            url={<TextInput label="画像 URL" value={form.imageSrc} disabled={metadataLocked} placeholder="https://… または /images/cover.jpg" change={(imageSrc) => state.edit(imageSrc ? { imageSrc, imageAsset: null } : { imageSrc })} />}
            alt={<TextInput label="画像の説明" value={form.imageAlt} disabled={metadataLocked || !image} change={(imageAlt) => state.edit({ imageAlt })} />} />
          <TextInput label="ファビコン URL" value={form.favicon} disabled={metadataLocked} change={(favicon) => state.edit({ favicon })} />
          <TextInput label="言語" value={form.locale} disabled={metadataLocked} placeholder="ja / ja-JP" change={(locale) => state.edit({ locale })} />
          <label className="e-check"><input type="checkbox" checked={form.noindex} disabled={metadataLocked} onChange={(event) => state.edit({ noindex: event.target.checked })} />サイト全体を検索に出さない</label>
          {state.problem && <p className="e-help e-problem" role="alert">{state.problem}</p>}
          {state.message && <p className={state.message.alert ? "e-help e-problem" : "e-help"} role={state.message.alert ? "alert" : "status"}>{state.message.text}</p>}
          {state.publicationResult && <details><summary>公開した URL と SEO 警告</summary>
            <ul>{state.publicationResult.urls.map((url) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{url}</a></li>)}</ul>
            {state.publicationResult.warnings.length > 0 && <ul>{state.publicationResult.warnings.map((warning, index) => <li key={`${warning.code}:${index}`}>{warning.message}</li>)}</ul>}
          </details>}
          {state.latest && <details><summary>競合した保存内容と入力を比較</summary><p>最新の保存内容</p><pre>{JSON.stringify(state.latest, null, 2)}</pre><p>あなたの入力</p><pre>{JSON.stringify({ ...settingsFrom(form), ...state.styles }, null, 2)}</pre></details>}
          {state.conflict && <button type="button" className="e-small" disabled={state.busy} onClick={state.reload}>最新の設定を読み込む（入力を破棄）</button>}
          {state.editable ? <div className="e-actions"><button type="button" className="e-primary" disabled={!state.canSave} onClick={() => void state.save()}>サイト設定を保存</button>
            <button type="button" disabled={!state.dirty || state.busy} onClick={state.reset}>変更を取り消す</button></div>
            : <small className="e-help">このサイトではサイト設定を表示だけできます。</small>}
        </>}
    </section>
  </div>;
}

/** 右レール「ページ」タブの内容。ページ操作は確認付き、公開情報は文書の編集として undo/redo の対象にする。 */
export function PageSettings({ document, page, site, settings, field, apply, report, disabled, targetMode = false, cover, faviconPick, operations, actions, pathEditable = true, operationsDisabled, unsaved, start }: {
  document: PageDocument; page: EditorPage | undefined; site: EditorSite | undefined; settings: SiteSettingsState;
  field: FieldRenderer; apply: (operation: EditorOperation) => string | undefined; report: (message: string) => void; disabled: boolean;
  targetMode?: boolean; cover?: CoverPicker | undefined;
  /** 素材のライブラリを持つホストでは、ファビコンを画像で選ぶ（選んだ素材の公開 URL を入れる）。無ければ URL の欄。 */
  faviconPick?: (() => void) | undefined;
  operations: boolean; actions?: readonly EditorPageChange["action"][]; pathEditable?: boolean; operationsDisabled: boolean; unsaved: boolean; start: (start: PageChangeStart) => void;
}) {
  const meta = document.meta ?? {}, kind = page?.kind ?? "page", domain = site?.domains[0], waitSave = unsaved ? "保存してから変更できます" : undefined;
  const canChange = operations && (!actions || actions.includes("update")) && !!page && kind === "page", canVisibility = operations && (!actions || actions.includes("visibility")) && !!page && kind === "page", changeDisabled = disabled || operationsDisabled;
  const run = (operation: EditorOperation) => { const problem = apply(operation); if (problem) report(problem); };
  const offered = (site?.structuredData ?? []).filter((preset, index, all) => all.findIndex((other) => other.id === preset.id) === index);
  const selected = meta.structuredData ?? [], unsupported = selected.filter((value) => !offered.some((preset) => preset.id === value));
  const advancedSet = [meta.favicon ? "ファビコン" : "", meta.withoutSiteFrame ? "ヘッダー・フッターなし" : "", selected.length ? "構造化データ" : ""].filter(Boolean);
  const structured = (value: string, on: boolean) => run({ type: "meta", field: "structuredData", value: on ? [...selected.filter((other) => other !== value), value] : selected.filter((other) => other !== value) });
  const image = meta.ogImage;
  // 素材の画像のまま URL 欄を空で確定しても画像は外さない。外すのは「画像を外す」。
  const coverUrl = (value: string): EditorOperation => ({ type: "meta", field: "ogImage", value: value ? { src: value, alt: image?.alt ?? "" } : image && "asset" in image ? image : undefined });
  return <div className="e-page-settings">
      <section className="e-section">
        <div className="e-section-head"><h3>ページ設定</h3>{canChange && <button type="button" className="e-small" aria-label={pathEditable && page.path !== "/" ? "ページ名とURLを変更" : "ページ名を変更"} title={waitSave} disabled={changeDisabled} onClick={() => start({ action: "update", page })}>変更</button>}</div>
        <dl className="e-rows">
          <div><dt>ページ名</dt><dd>{page?.title ?? "—"}</dd></div>
          <div><dt>パス</dt><dd>{page?.path ?? "未設定"}</dd></div>
          {kind !== "page" && <div><dt>種類</dt><dd>{kindLabels[kind] ?? kind}</dd></div>}
          {!canVisibility && <div><dt>公開状態</dt><dd>{page?.visibility === "private" ? "非公開" : page?.publication ? <>{page.publication.label}<small>{page.publication.description}</small></> : page?.published === false ? "未公開" : "公開"}</dd></div>}
        </dl>
        {canVisibility && <button type="button" role="switch" className="e-switch" aria-checked={page.visibility === "private"} title={waitSave} disabled={changeDisabled}
          onClick={() => start({ action: "visibility", page, visibility: page.visibility === "private" ? "public" : "private" })}>
          <span className="e-switch-track" aria-hidden="true"><span className="e-switch-thumb" /></span>ページを非公開にする</button>}
      </section>
      <section className="e-section"><h3>公開情報</h3>
        {field("ページタイトル", document.title, (value) => ({ type: "title", value }), "title")}
        {field("説明文", meta.description ?? "", (value) => ({ type: "meta", field: "description", value: value.trim() ? value.replace(/[\r\n]+/g, " ") : undefined }), "meta.description",
          { multiline: true, hint: (value) => `${value.length} / 500` })}
        <h4>ソーシャルカバー</h4>
        <SocialCoverField image={image} src={coverSource(image, cover?.assets, domain)} cover={cover} disabled={disabled} empty={settings.settings?.ogImage ? "サイト共通の画像を使います" : "画像は未設定です"}
          locked={targetMode && !image ? "ソーシャルカバーは原文で設定します" : undefined} clear={targetMode ? undefined : () => run({ type: "meta", field: "ogImage", value: undefined })}
          url={field("画像 URL", image && "src" in image ? image.src : "", coverUrl, "meta.ogImage.src", { placeholder: "https://… または /images/cover.jpg" })}
          alt={image && field("画像の説明", image.alt, (value) => ({ type: "meta", field: "ogImage", value: { ...image, alt: value } }), "meta.ogImage.alt")} />
        {/* ファビコン・noindex・構造化データ・共通のヘッダーとフッターは原文で設定する。 */}
        {!targetMode && <>
          <label className="e-check"><input type="checkbox" checked={!!meta.noindex} disabled={disabled} onChange={(event) => run({ type: "meta", field: "noindex", value: event.target.checked })} />このページを検索に出さない</label>
          {/* 普段は使わない設定は STUDIO の「カスタムコード ⌄」と同じく畳む。設定中のものは見出しに出す。 */}
          {/* 中の欄に確定できない入力が残っている間は閉じない（エラーと「入力を取り消す」を見えるまま残す）。 */}
          <details className="e-advanced" onToggle={(event) => {
            const details = event.currentTarget;
            if (!details.open && details.querySelector('[aria-invalid="true"], .e-problem')) details.open = true;
          }}>
            <summary>詳細{advancedSet.length > 0 && <small>{advancedSet.join("・")}</small>}</summary>
          {faviconPick ? <div className="e-favicon-field" role="group" aria-label="ファビコン"><span>ファビコン</span>
            {meta.favicon ? <img className="e-favicon" src={meta.favicon} alt="" /> : <small className="e-help">{settings.settings?.favicon ? "サイト共通のファビコンを使います" : "未設定"}</small>}
            <button type="button" className="e-small" disabled={disabled} onClick={faviconPick}>{meta.favicon ? "画像を変更" : "画像を選ぶ"}</button>
            {meta.favicon && <button type="button" className="e-small" disabled={disabled} onClick={() => run({ type: "meta", field: "favicon", value: undefined })}>外す</button>}</div>
            : field("ファビコン URL", meta.favicon ?? "", (value) => ({ type: "meta", field: "favicon", value: value || undefined }), "meta.favicon")}
          <label className="e-check"><input type="checkbox" checked={!!meta.withoutSiteFrame} disabled={disabled} onChange={(event) => run({ type: "meta", field: "withoutSiteFrame", value: event.target.checked })} />サイト共通のヘッダー・フッターを表示しない</label>
          {(offered.length > 0 || unsupported.length > 0) && <><h4>構造化データ</h4>
            {offered.map((preset) => <label className="e-check" key={preset.id} title={preset.description}><input type="checkbox" checked={selected.includes(preset.id)} disabled={disabled} onChange={(event) => structured(preset.id, event.target.checked)} />{preset.label}</label>)}
            {unsupported.map((value) => <div className="e-unsupported" key={value}><span>未対応: {value}</span><button type="button" className="e-small" aria-label={`${value} を外す`} disabled={disabled} onClick={() => structured(value, false)}>外す</button></div>)}</>}
          </details>
        </>}
      </section>
  </div>;
}

/** 公開確認に添える公開URLと、検索結果に出る情報。rollback は戻す版の内容が手元に無いため URL だけを出す。url は検証済み plan の値を優先する。 */
export function ReleaseSearchSummary({ document, page, domain, settings, rollback, url, warnings = [] }: { document: PageDocument | undefined; page: EditorPage | undefined; domain: string; settings: SiteSettings | undefined; rollback: boolean; url?: string | undefined; warnings?: readonly EditorReleaseWarning[] }) {
  if (!document) return null;
  const path = publicPath(page), metadata = rollback ? undefined : metadataFor(document, page, domain, settings), shown = url ?? (path ? pageUrl(domain, path) : undefined);
  return <>
    {shown && <><p>公開URL</p><p className="e-release-url">{shown}</p></>}
    {metadata && <div className="e-release-seo"><p>検索結果に出る情報</p><dl className="e-rows">
      <div><dt>タイトル</dt><dd>{metadata.title}</dd></div>
      <div><dt>説明文</dt><dd>{metadata.description ?? "（なし）"}</dd></div>
      <div><dt>検索エンジン</dt><dd>{metadata.robots === "index, follow" ? "表示する" : "表示しない（noindex）"}</dd></div>
    </dl></div>}
    {warnings.length > 0 && <div className="e-release-seo" role="note"><p>公開後に確認する項目</p><ul>{warnings.map(({ code, message }, index) => <li key={`${code}-${index}`}>{message}</li>)}</ul></div>}
  </>;
}
