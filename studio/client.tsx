import { Suspense, type FormEvent, type MouseEventHandler, useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ProjectSiteView } from "../src/project-dashboard.js";
import { parseProjectDirectoryResult, type ProjectDirectoryResult } from "../src/project-read-model.js";
import type { Project } from "../src/projects.js";
import { cmsId } from "../src/cms-v2-schema.js";
import { ApiError, api, record, role, SessionExpiredError, text, timestamp } from "./api-client.js";
import type { KamakuraEditorLoad } from "./kamakura-editor.js";
import { isKamakuraProject, parseProjectAliasPath, parseProjectEditorPath, projectRoutePath, projectSourceLocale, type ProjectCmsRoute, type ProjectSiteViewId, type ProjectTranslationsRoute } from "./project-routes.mjs";
import { ManagedSiteCmsWorkspace, SiteCmsWorkspace } from "./site-cms.js";
import { SiteTranslationsWorkspace } from "./site-translations.js";
import { EDITOR_PERFORMANCE_EVENT, readEditorPerformance, readEditorReadPerformance, type EditorPerformanceName } from "../src/editor-performance.js";
import { LazyScreenBoundary } from "./lazy-screen-boundary.js";
import { lazyScreen } from "./lazy-screen.js";
import { createBrowserRecoveryStore } from "../src/history.js";

type Role = "owner" | "editor";
type Screen =
  | { readonly kind: "directory" }
  | {
    readonly kind: "dashboard"; readonly projectId: string; readonly siteId: string; readonly view?: ProjectSiteViewId | null;
    readonly cms?: ProjectCmsRoute | null; readonly cmsLanguage?: "target"; readonly translations?: ProjectTranslationsRoute | null;
  }
  | { readonly kind: "editor"; readonly projectId: string; readonly siteId: string }
  | { readonly kind: "invite"; readonly projectId: string; readonly siteId: string; readonly token: string };
type SessionState =
  | { readonly status: "loading" }
  | { readonly status: "expired" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly directory: ProjectDirectoryResult; readonly identity: { readonly subject: string; readonly email: string }; readonly config: StudioConfig;
    readonly initialKamakuraLoad?: () => KamakuraEditorLoad | undefined };
type StudioConfig = { readonly managedProjectsEnabled: boolean; readonly canCreateProject: boolean; readonly publicSitesOrigin: string | null };
type InvitationPreview = {
  readonly projectName: string;
  readonly siteName: string;
  readonly role: Role;
  readonly expiresAt: string;
};
type InvitationState =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | { readonly status: "wrongAccount" }
  | { readonly status: "accepting" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly value: InvitationPreview };

const INVITATION_RESUME_KEY = "niho-studio:invitation-resume:v1";
const INVITATION_RESUME_LIFETIME_MS = 10 * 60 * 1000;

function validInvitationToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/u.test(value);
}

function invitationTokenFromResume(projectId: string, siteId: string): string {
  try {
    const raw = window.sessionStorage.getItem(INVITATION_RESUME_KEY);
    window.sessionStorage.removeItem(INVITATION_RESUME_KEY);
    if (!raw) return "";
    const value = record(JSON.parse(raw));
    return value.projectId === projectId && value.siteId === siteId && validInvitationToken(value.token)
      && typeof value.expiresAt === "number" && value.expiresAt > Date.now() && value.expiresAt <= Date.now() + INVITATION_RESUME_LIFETIME_MS
      ? value.token : "";
  } catch {
    try { window.sessionStorage.removeItem(INVITATION_RESUME_KEY); } catch { /* storage が使えない */ }
    return "";
  }
}

const KamakuraEditor = lazyScreen(() => import("./kamakura-editor.js").then(({ KamakuraEditor: Component }) => ({ default: Component })));
const ManagedEditor = lazyScreen(() => import("./managed-editor.js").then(({ ManagedEditor: Component }) => ({ default: Component })));
const ProjectDashboard = lazyScreen(() => import("../src/project-dashboard.js").then(({ ProjectDashboard: Component }) => ({ default: Component })));
const ProjectDirectory = lazyScreen(() => import("../src/project-directory.js").then(({ ProjectDirectory: Component }) => ({ default: Component })));
const StudioSiteAnalytics = lazyScreen(() => import("./analytics-panel.js").then(({ StudioSiteAnalytics: Component }) => ({ default: Component })));
const StudioProjectSettings = lazyScreen(() => import("./settings-panel.js").then(({ StudioProjectSettings: Component }) => ({ default: Component })));
const StudioMemberAdministration = lazyScreen(() => import("./settings-panel.js").then(({ StudioMemberAdministration: Component }) => ({ default: Component })));

function screenFromLocation(): Screen {
  const projectAlias = parseProjectAliasPath(window.location.pathname);
  if (projectAlias) {
    if (projectAlias.page === "editor") return { kind: "editor", projectId: projectAlias.projectId, siteId: projectAlias.siteId };
    return {
      kind: "dashboard", projectId: projectAlias.projectId, siteId: projectAlias.siteId, view: projectAlias.page === "dashboard" ? null : projectAlias.page,
      cms: projectAlias.cms ?? null, translations: projectAlias.translations ?? null
    };
  }
  const invite = /^\/projects\/([A-Za-z][A-Za-z0-9_-]{0,79})\/sites\/([A-Za-z][A-Za-z0-9_-]{0,79})\/invite\/?$/u.exec(window.location.pathname);
  if (invite) {
    const queryToken = new URLSearchParams(window.location.search).get("token") ?? new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    if (queryToken) {
      try { window.sessionStorage.removeItem(INVITATION_RESUME_KEY); } catch { /* storage が使えない */ }
    }
    const token = queryToken || invitationTokenFromResume(invite[1]!, invite[2]!);
    return { kind: "invite", projectId: invite[1]!, siteId: invite[2]!, token };
  }
  const editor = parseProjectEditorPath(window.location.pathname);
  if (editor) return { kind: "editor", ...editor };
  const dashboard = /^\/projects\/([A-Za-z][A-Za-z0-9_-]{0,79})\/sites\/([A-Za-z][A-Za-z0-9_-]{0,79})(\/cms)?\/?$/u.exec(window.location.pathname);
  if (!dashboard) return { kind: "directory" };
  const target = { kind: "dashboard" as const, projectId: dashboard[1]!, siteId: dashboard[2]! };
  if (!dashboard[3]) return { ...target, view: null };
  const query = new URLSearchParams(window.location.search);
  try {
    const cms = { collectionId: cmsId(query.get("collection"), "collection"), itemId: cmsId(query.get("item"), "item") };
    return { ...target, view: "cms", cms, ...(query.get("language") === "en" ? { cmsLanguage: "target" as const } : {}) };
  } catch { return { ...target, view: "cms" }; }
}

function parseInvitationPreview(value: unknown): InvitationPreview {
  const source = record(value);
  if (source.status !== "ready") throw new Error("invalid API response");
  const invitation = record(source.invitation);
  return { projectName: text(invitation.projectName, 120), siteName: text(invitation.siteName, 120), role: role(invitation.role), expiresAt: timestamp(invitation.expiresAt) };
}

function parseIdentity(value: unknown): { readonly subject: string; readonly email: string } {
  const source = record(value);
  if (source.status !== "authenticated") throw new Error("invalid API response");
  return { subject: text(source.subject, 128), email: text(source.email) };
}

function parseConfig(value: unknown): StudioConfig {
  const source = record(value);
  if (typeof source.managedProjectsEnabled !== "boolean" || source.publicSitesOrigin !== null && typeof source.publicSitesOrigin !== "string") throw new Error("invalid Studio config");
  return { managedProjectsEnabled: source.managedProjectsEnabled, canCreateProject: source.canCreateProject === true, publicSitesOrigin: source.publicSitesOrigin as string | null };
}

function dateLabel(value: string): string {
  return new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function roleLabel(value: Role): string { return value === "owner" ? "オーナー" : "編集者"; }

function managedProject(project: Project, config: StudioConfig): boolean {
  return config.managedProjectsEnabled && config.publicSitesOrigin !== null && projectSourceLocale(project.id, project.site.id) === undefined && project.site.domains.includes(config.publicSitesOrigin);
}
function editorEnabled(project: Project, config: StudioConfig): boolean {
  return isKamakuraProject(project.id, project.site.id) || managedProject(project, config);
}

// Studio の一覧 API が、公開版を読んで Site ごとの画像配信元を検査する。ここでは URL の形式を確かめる。
function isStudioThumbnailUrlAllowed(value: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  return url.protocol === "https:" && !url.username && !url.password && !url.hash;
}

function loadScreenStylesheet(name: "collection" | "localization"): void {
  const link = document.querySelector<HTMLLinkElement>(`link[data-studio-css="${name}"]`);
  const href = link?.dataset.href;
  if (link && href && !link.hasAttribute("href")) link.href = href;
}

function Notice({ title, children, retry }: { readonly title: string; readonly children: string; readonly retry?: () => void }) {
  return <main className="studio-state"><h1>{title}</h1><p>{children}</p>{retry && <button type="button" onClick={retry}>再試行</button>}</main>;
}

function StudioLogo({ onClick }: { readonly onClick: MouseEventHandler<HTMLAnchorElement> }) {
  return <a className="studio-logo" href="/projects" onClick={onClick}>
    <img src="/assets/studio-logo.svg" alt="" aria-hidden="true" width="28" height="28" />
    <b>Studio</b>
  </a>;
}

function StudioLoading() {
  return <main className="studio-loading"><div className="studio-loading-indicator" role="status">
    <span className="studio-spinner" aria-hidden="true" />
    <span className="studio-visually-hidden">Studioを準備しています</span>
  </div></main>;
}

function CreateProjectDialog({ close, created, expire }: { readonly close: () => void; readonly created: (projectId: string, siteId: string) => void; readonly expire: () => void }) {
  const [title, setTitle] = useState(""), [slug, setSlug] = useState(""), [locale, setLocale] = useState("ja");
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setMessage("");
    try {
      const result = record(await api("/api/projects", { method: "POST", body: { title, slug, locale } }));
      created(text(result.projectId, 80), text(result.siteId, 80));
    } catch (error) {
      if (error instanceof SessionExpiredError) expire();
      else if (error instanceof ApiError && error.code === "project_creation_forbidden") setMessage("新規プロジェクトの作成は運営担当者に依頼してください。");
      else if (error instanceof ApiError && error.code === "slug_taken") setMessage("この公開スラッグは使われています。別のスラッグを入力してください。");
      else if (error instanceof ApiError && error.code === "public_origin_must_be_separate") setMessage("公開サイト用ドメインの設定を確認してください。");
      else setMessage("プロジェクトを作成できませんでした。タイトル、スラッグ、言語を確認してください。");
    } finally { setBusy(false); }
  };
  return <div className="studio-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) close(); }}>
    <section className="studio-dialog studio-create-project" role="dialog" aria-modal="true" aria-labelledby="create-project-title">
      <h2 id="create-project-title">新規プロジェクト</h2>
      <form onSubmit={(event) => { void submit(event); }}>
        <label><span>タイトル</span><input required maxLength={120} autoFocus value={title} onChange={(event) => setTitle(event.target.value)} placeholder="新しいサイト" /></label>
        <label><span>公開スラッグ</span><div className="studio-slug-input"><span>/s/</span><input required maxLength={63} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value={slug} onChange={(event) => setSlug(event.target.value.toLowerCase())} placeholder="my-site" /></div></label>
        <label><span>言語</span><select value={locale} onChange={(event) => setLocale(event.target.value)}><option value="ja">日本語</option><option value="en">English</option></select></label>
        {message && <p role="alert" className="studio-create-error">{message}</p>}
        <div className="studio-create-actions"><button type="button" className="studio-secondary" disabled={busy} onClick={close}>キャンセル</button><button type="submit" disabled={busy}>{busy ? "作成中…" : "作成"}</button></div>
      </form>
    </section>
  </div>;
}

type SiteAdmin = { readonly connected: true };
function parseSiteAdmin(value: unknown): SiteAdmin {
  if (record(value).connected !== true) throw new Error("invalid site admin");
  return { connected: true };
}

/** 素材の一覧はまだ単独の画面が無いので、今の置き場所（エディタの素材・CMS の画像欄）へ案内する */
function AssetsHub({ onOpenEditor, onOpenCms }: { readonly onOpenEditor: () => void; readonly onOpenCms: () => void }) {
  return <section className="studio-site-hub">
    <h2>素材</h2>
    <p>画像は、ページのエディタの左にある「素材」と、CMS の各項目の画像欄から選んだり追加したりします。</p>
    <div className="studio-site-hub-actions"><button type="button" onClick={onOpenEditor}>ページのエディタを開く</button><button type="button" onClick={onOpenCms}>CMS を開く</button></div>
    <p className="studio-site-hub-note">素材の一覧・検索をこの画面で扱えるようにする準備をしています。</p>
  </section>;
}

function AccountMenu({ identity, onLogout }: { readonly identity: { readonly subject: string; readonly email: string }; readonly onLogout: () => void }) {
  // ログインの仕組みの名前と内部の ID は出さない（問い合わせ用の ID はメールアドレスの title に残す。#708）。
  return <details className="studio-account"><summary><span className="studio-account-avatar" aria-hidden="true">{Array.from(identity.email)[0]?.toUpperCase() ?? "?"}</span><span className="studio-account-email" title={identity.subject}>{identity.email}</span></summary><div>
    <p>ログアウトすると、同じアカウントで開いているほかの管理画面からもログアウトします。保存した下書きと公開した内容はそのまま残ります（この端末にだけある保存前の入力は消えます）。</p>
    <button type="button" onClick={onLogout}>ログアウト</button>
  </div></details>;
}

function InvitationAcceptance({ screen, expire, accepted, onSwitchAccount, logoutError }: {
  readonly screen: Extract<Screen, { kind: "invite" }>;
  readonly expire: () => void;
  readonly accepted: () => void;
  readonly onSwitchAccount: () => void;
  readonly logoutError: boolean;
}) {
  const [state, setState] = useState<InvitationState>({ status: "loading" });
  const base = `/api/projects/${encodeURIComponent(screen.projectId)}/sites/${encodeURIComponent(screen.siteId)}/invitations`;
  useEffect(() => {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(screen.token)) { setState({ status: "unavailable" }); return; }
    const controller = new AbortController();
    void api(`${base}/preview`, { method: "POST", body: { token: screen.token }, signal: controller.signal })
      .then(parseInvitationPreview)
      .then((value) => setState({ status: "ready", value }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof SessionExpiredError) expire();
        else if (error instanceof ApiError && error.code === "invitation_email_mismatch") setState({ status: "wrongAccount" });
        else if (error instanceof ApiError && (error.status === 404 || error.status === 409)) setState({ status: "unavailable" });
        else setState({ status: "error" });
      });
    return () => controller.abort();
  }, [base, expire, screen.token]);

  const accept = async () => {
    setState({ status: "accepting" });
    try {
      await api(`${base}/accept`, { method: "POST", body: { token: screen.token } });
      accepted();
    } catch (error) {
      if (error instanceof SessionExpiredError) expire();
      else if (error instanceof ApiError && error.code === "invitation_email_mismatch") setState({ status: "wrongAccount" });
      else if (error instanceof ApiError && (error.status === 404 || error.status === 409)) setState({ status: "unavailable" });
      else setState({ status: "error" });
    }
  };

  if (state.status === "loading") return <Notice title="招待を確認しています">ログイン中のメールアドレスと招待を照合しています。</Notice>;
  if (state.status === "accepting") return <Notice title="参加処理を進めています">招待を一度だけ使用し、メンバー登録しています。</Notice>;
  if (state.status === "wrongAccount") return <main className="studio-state studio-invite-accept">
    <h1>別のアカウントでログインしてください</h1>
    <p>この招待は、現在ログイン中のアカウント宛てではありません。</p>
    <p>アカウントを切り替えると、招待 URL を引き継いで再度確認します。</p>
    {logoutError && <p role="alert">招待を引き継げませんでした。このタブの保存領域が利用できることを確認して、もう一度お試しください。</p>}
    <button type="button" onClick={onSwitchAccount}>アカウントを切り替える</button>
  </main>;
  if (state.status === "unavailable") return <Notice title="この招待は利用できません">宛先が異なるか、期限切れ・承諾済み・取消済みの招待です。オーナーへ新しい招待を依頼してください。</Notice>;
  if (state.status === "error") return <Notice title="招待を確認できませんでした">時間をおいて、受け取った URL から再度お試しください。</Notice>;
  return <main className="studio-state studio-invite-accept"><h1>{state.value.projectName} に参加</h1><p>{state.value.siteName} の <strong>{roleLabel(state.value.role)}</strong> として招待されています。</p><dl><div><dt>有効期限</dt><dd>{dateLabel(state.value.expiresAt)}</dd></div></dl><p>参加するには、下のボタンで招待を明示的に承諾してください。招待は一度だけ使用できます。</p><button type="button" onClick={() => { void accept(); }}>招待を承諾する</button></main>;
}

function App() {
  const [session, setSession] = useState<SessionState>({ status: "loading" });
  const [screen, setScreen] = useState<Screen>(screenFromLocation);
  const [pendingProject, setPendingProject] = useState<Project | null>(null);
  const [creatingProject, setCreatingProject] = useState(false);
  const [directoryQuery, setDirectoryQuery] = useState("");
  const [siteAdmin, setSiteAdmin] = useState<{ readonly key: string; readonly value: SiteAdmin | null } | null>(null);
  const [logoutError, setLogoutError] = useState(false);
  /** 戻る・進むで CMS・翻訳の URL が変わったら、その画面を URL で開き直す（画面の中の移動では作り直さない） */
  const [viewEpoch, setViewEpoch] = useState(0);
  const expire = useCallback(() => setSession({ status: "expired" }), []);
  const recoveryActorId = session.status === "ready" ? session.identity.subject : null;
  const recovery = useMemo(() => recoveryActorId ? createBrowserRecoveryStore({ scope: recoveryActorId }) : null, [recoveryActorId]);
  const logout = useCallback((invite?: Extract<Screen, { kind: "invite" }>) => {
    setLogoutError(false);
    const returnPath = invite
      ? `/projects/${encodeURIComponent(invite.projectId)}/sites/${encodeURIComponent(invite.siteId)}/invite`
      : "/";
    if (invite) {
      try {
        if (!validInvitationToken(invite.token)) throw new Error("invalid invitation token");
        window.sessionStorage.setItem(INVITATION_RESUME_KEY, JSON.stringify({ projectId: invite.projectId, siteId: invite.siteId,
          token: invite.token, expiresAt: Date.now() + INVITATION_RESUME_LIFETIME_MS }));
      } catch {
        setLogoutError(true);
        return;
      }
    }
    recovery?.clear();
    const logoutUrl = new URL("/cdn-cgi/access/logout", window.location.origin);
    logoutUrl.searchParams.set("returnTo", new URL(returnPath, window.location.origin).href);
    window.location.assign(logoutUrl.href);
  }, [recovery]);

  const loadSession = useCallback(() => {
    const controller = new AbortController();
    const initialPathname = window.location.pathname;
    const initialScreen = screenFromLocation();
    const kamakura = initialScreen.kind === "editor" && isKamakuraProject(initialScreen.projectId, initialScreen.siteId);
    setSession({ status: "loading" });
    const kamakuraModule = kamakura ? import("./kamakura-editor.js") : undefined;
    const catalog = kamakuraModule?.then(({ loadKamakuraEditorCatalog }) => loadKamakuraEditorCatalog(controller.signal));
    // Keep the original outcome for the editor's route-specific error UI.
    void catalog?.catch(() => {});
    void Promise.all([
      api("/api/session", { signal: controller.signal }),
      api("/api/projects", { signal: controller.signal }),
      api("/api/config", { signal: controller.signal }).catch(() => ({ managedProjectsEnabled: false, publicSitesOrigin: null }))
    ])
      .then(async ([identity, directory, config]) => {
        if (controller.signal.aborted) return;
        const parsedIdentity = parseIdentity(identity), parsedConfig = parseConfig(config);
        const parsed = parseProjectDirectoryResult(directory, isStudioThumbnailUrlAllowed);
        const editorModule = await kamakuraModule?.catch(() => undefined);
        if (controller.signal.aborted) return;
        let editorLoad = editorModule && catalog && kamakura && parsed.status === "ready" && window.location.pathname === initialPathname
          && parsed.entries.some(({ project }) => project.id === initialScreen.projectId && project.site.id === initialScreen.siteId)
          ? editorModule.loadKamakuraEditor(controller, window.location.origin, catalog) : undefined;
        if (catalog && !editorLoad) controller.abort();
        setSession({ status: "ready", identity: parsedIdentity, directory: parsed, config: parsedConfig,
          ...(editorLoad ? { initialKamakuraLoad: () => {
            const pending = editorLoad;
            editorLoad = undefined;
            return pending;
          } } : {}) });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        controller.abort();
        setSession({ status: error instanceof SessionExpiredError ? "expired" : "error" });
      });
    return () => controller.abort();
  }, []);

  const updateProjectIdentity = useCallback((projectId: string, siteId: string, projectName: string, siteName: string) => {
    setSession((current) => {
      if (current.status !== "ready" || current.directory.status !== "ready") return current;
      return { ...current, directory: { status: "ready", entries: current.directory.entries.map((entry) =>
        entry.project.id === projectId && entry.project.site.id === siteId
          ? { ...entry, project: { ...entry.project, name: projectName, site: { ...entry.project.site, name: siteName } } }
          : entry) } };
    });
  }, []);

  useEffect(loadSession, [loadSession]);
  useEffect(() => {
    if (screen.kind === "invite" && (window.location.search || window.location.hash)) {
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, [screen]);
  useEffect(() => {
    const onPopState = () => { setPendingProject(null); setScreen(screenFromLocation()); setViewEpoch((epoch) => epoch + 1); };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useLayoutEffect(() => {
    if (screen.kind !== "dashboard") return;
    // CMS の項目の「英語」の訳文は翻訳の部品（localization.css）を使う。Studio 内サイトには「翻訳」のタブが無いので、CMS でも読む（#678）。
    if (screen.view === "cms") { loadScreenStylesheet("collection"); loadScreenStylesheet("localization"); }
    if (screen.view === "translations") {
      loadScreenStylesheet("collection");
      loadScreenStylesheet("localization");
    }
  }, [screen]);

  const navigate = useCallback((next: Exclude<Screen, { kind: "invite" }>) => {
    const path = next.kind === "directory"
      ? "/projects"
      : next.kind === "editor"
        ? projectRoutePath(window.location.pathname, next.projectId, next.siteId, "editor")
        : projectRoutePath(window.location.pathname, next.projectId, next.siteId, next.view ?? "dashboard",
          next.kind !== "dashboard" ? null : next.view === "cms" ? next.cms ?? null : next.view === "translations" ? next.translations ?? null : null);
    window.history.pushState(null, "", path);
    setPendingProject(null);
    setScreen(next);
    window.scrollTo({ top: 0, behavior: "auto" });
  }, []);

  /** コレクション画面の中の移動（一覧・項目）を URL に合わせる。画面は作り直さない。項目を開いたときだけ上へ戻す */
  const navigateCms = useCallback((projectId: string, siteId: string, cms: ProjectCmsRoute) => {
    const path = projectRoutePath(window.location.pathname, projectId, siteId, "cms", cms);
    if (path !== window.location.pathname) window.history.pushState(null, "", path);
    setScreen({ kind: "dashboard", projectId, siteId, view: "cms", cms });
    if (cms.itemId !== null) window.scrollTo({ top: 0, behavior: "auto" });
  }, []);

  /** 翻訳の画面の中の移動（一覧・1 件）を URL に合わせる。設定は一覧と同じ URL。画面は作り直さない。1 件を開いたときだけ上へ戻す */
  const navigateTranslations = useCallback((projectId: string, siteId: string, translations: ProjectTranslationsRoute) => {
    const path = projectRoutePath(window.location.pathname, projectId, siteId, "translations", translations);
    if (path !== window.location.pathname) window.history.pushState(null, "", path);
    setScreen({ kind: "dashboard", projectId, siteId, view: "translations", translations });
    if (translations.itemKey !== null) window.scrollTo({ top: 0, behavior: "auto" });
  }, []);

  const directoryAdapter = useMemo(() => ({
    loadDirectory: async (signal: AbortSignal) => {
      try {
        const value = await api("/api/projects", { signal });
        const directory = parseProjectDirectoryResult(value, isStudioThumbnailUrlAllowed);
        if (!signal.aborted) setSession((current) => current.status === "ready" ? { ...current, directory } : current);
        return value;
      }
      catch (error) { if (error instanceof SessionExpiredError) expire(); throw error; }
    },
    isThumbnailUrlAllowed: isStudioThumbnailUrlAllowed
  }), [expire]);

  const dashboardAdapter = useMemo(() => ({
    loadDashboard: async ({ projectId, siteId }: { readonly projectId: string; readonly siteId: string }, signal: AbortSignal) => {
      try { return await api(`/api/projects/${encodeURIComponent(projectId)}/sites/${encodeURIComponent(siteId)}/dashboard`, { signal }); }
      catch (error) { if (error instanceof SessionExpiredError) expire(); throw error; }
    }
  }), [expire]);

  // Studio の CMS・翻訳に接続したサイトだけ、サイト機能を表示する。
  const dashboardKey = screen.kind === "dashboard" ? `${screen.projectId}\u0000${screen.siteId}` : null;
  useEffect(() => {
    if (screen.kind !== "dashboard" || !dashboardKey) return;
    const controller = new AbortController();
    void api(`/api/projects/${encodeURIComponent(screen.projectId)}/sites/${encodeURIComponent(screen.siteId)}/site-admin`, { signal: controller.signal })
      .then((value) => setSiteAdmin({ key: dashboardKey, value: parseSiteAdmin(value) }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof SessionExpiredError) { expire(); return; }
        setSiteAdmin({ key: dashboardKey, value: null });
      });
    return () => controller.abort();
    // 同じサイトの中で画面を切り替えても取り直さない
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dashboardKey, expire]);

  const openEditor = useCallback((project: Project) => {
    if (isKamakuraProject(project.id, project.site.id)) {
      window.location.assign(projectRoutePath(window.location.pathname, project.id, project.site.id, "editor"));
      return;
    }
    if (session.status === "ready" && managedProject(project, session.config)) {
      window.location.assign(`/projects/${encodeURIComponent(project.id)}/sites/${encodeURIComponent(project.site.id)}/editor`);
      return;
    }
    setPendingProject(project);
  }, [session]);

  const preloadEditor = useCallback((project: Project) => {
    if (session.status !== "ready") return;
    if (managedProject(project, session.config)) { void import("./managed-editor.js").catch(() => undefined); return; }
    if (isKamakuraProject(project.id, project.site.id)) {
      void import("./kamakura-editor.js").catch(() => undefined);
    }
  }, [session]);

  if (session.status === "loading") return <StudioLoading />;
  if (session.status === "expired") return <Notice title="セッションの確認が必要です" retry={() => window.location.reload()}>Cloudflare Access から再度ログインしてください。</Notice>;
  if (session.status === "error") return <Notice title="Studio を読み込めませんでした" retry={loadSession}>時間をおいて再度お試しください。</Notice>;

  const onStudioLogoClick: MouseEventHandler<HTMLAnchorElement> = (event) => {
    if (screen.kind === "editor") return;
    event.preventDefault();
    navigate({ kind: "directory" });
  };
  const account = <AccountMenu identity={session.identity} onLogout={() => logout()} />;
  if (screen.kind === "invite") return <div className="studio-app">
    <header className="studio-shell-header"><StudioLogo onClick={onStudioLogoClick} /><span />{account}</header>
    <InvitationAcceptance screen={screen} expire={expire} logoutError={logoutError} onSwitchAccount={() => logout(screen)} accepted={() => {
      navigate({ kind: "dashboard", projectId: screen.projectId, siteId: screen.siteId });
      loadSession();
    }} />
  </div>;
  if (session.directory.status === "forbidden") return <Notice title="アクセス権がありません" retry={loadSession}>Studio 管理者にプロジェクト参加資格を確認してください。</Notice>;

  const admin = screen.kind === "dashboard" && siteAdmin?.key === dashboardKey ? siteAdmin.value : null;
  /** Dashboard の左のメニュー「サイト機能」に足すもの（ページは右上のデザインエディタ、プロジェクト設定はメンバーと招待） */
  const siteViews = (project: Project): ProjectSiteView[] => {
    if (managedProject(project, session.config)) return [
      { id: "cms", label: "CMS", content: <ManagedSiteCmsWorkspace key={`${project.id}:${project.site.id}`}
        projectId={project.id} siteId={project.site.id} origin={session.config.publicSitesOrigin}
        {...(screen.kind === "dashboard" && screen.cms ? { route: screen.cms } : {})}
        {...(screen.kind === "dashboard" && screen.cmsLanguage ? { initialLanguage: screen.cmsLanguage } : {})} /> }
    ];
    if (!admin) return [];
    const open = (view: ProjectSiteViewId) => navigate({ kind: "dashboard", projectId: project.id, siteId: project.site.id, view });
    return [
      { id: "cms", label: "CMS", content: <SiteCmsWorkspace key={viewEpoch} siteOrigin={project.site.domains[0] ?? null}
          route={screen.kind === "dashboard" ? screen.cms ?? null : null} onNavigate={(cms) => navigateCms(project.id, project.site.id, cms)} /> },
      { id: "assets", label: "素材", content: <AssetsHub onOpenEditor={() => openEditor(project)} onOpenCms={() => open("cms")} /> },
      { id: "translations", label: "翻訳", content: <SiteTranslationsWorkspace key={viewEpoch} siteOrigin={project.site.domains[0] ?? null}
          route={screen.kind === "dashboard" ? screen.translations ?? null : null}
          onNavigate={(state) => navigateTranslations(project.id, project.site.id, { itemKey: state.view === "item" ? state.itemKey : null })} /> }
    ];
  };
  const selected = screen.kind === "dashboard" || screen.kind === "editor"
    ? session.directory.entries.find(({ project }) => project.id === screen.projectId && project.site.id === screen.siteId)?.project
    : undefined;
  const selectedSourceLocale = selected ? projectSourceLocale(selected.id, selected.site.id) : undefined;
  const managedEditor = screen.kind === "editor" && selected ? managedProject(selected, session.config) : false;
  const kamakuraEditor = screen.kind === "editor" && selected ? isKamakuraProject(selected.id, selected.site.id) : false;

  // プロジェクトの中では Dashboard の帯が 1 段のヘッダーになる（Studio のヘッダーを重ねない）。アカウントはその帯の右端に置く
  const projectShell = screen.kind === "dashboard" && selected !== undefined;
  const editorPerformanceEnabled = screen.kind === "editor" && new URLSearchParams(window.location.search).get("editorPerf") === "1";
  return <div className={`studio-app${kamakuraEditor || managedEditor ? " studio-editor-shell" : ""}`}>
    {!projectShell && <header className="studio-shell-header"><StudioLogo onClick={onStudioLogoClick} />{screen.kind === "directory" ? <label className="studio-directory-search"><span>プロジェクトを検索</span><input type="search" value={directoryQuery} onChange={(event) => setDirectoryQuery(event.target.value)} placeholder="プロジェクトを検索" /></label> : <span /> }{account}</header>}
    <div className={`studio-content${screen.kind === "directory" ? " studio-content-directory" : ""}${screen.kind === "editor" ? " studio-content-editor" : ""}${kamakuraEditor || managedEditor ? " studio-editor-content" : ""}${projectShell ? " studio-content-project" : ""}`}>
      {screen.kind === "directory" && <nav className="studio-directory-nav" aria-label="メインメニュー"><a href="/projects" aria-current="page" onClick={(event) => event.preventDefault()}><span aria-hidden="true">▦</span><b>プロジェクト一覧</b></a></nav>}
      {(screen.kind === "dashboard" || screen.kind === "editor") && !selected
        ? <Notice title="プロジェクトを表示できません">プロジェクトが存在しないか、現在のアカウントには参加資格がありません。</Notice>
        : selected && screen.kind === "editor"
          ? <LazyScreenBoundary><Suspense fallback={<StudioLoading />}>
              {managedEditor
                ? <ManagedEditor project={selected} actorId={session.identity.subject} />
                : kamakuraEditor
                ? <KamakuraEditor project={selected}
                    {...(session.initialKamakuraLoad ? { initialLoad: session.initialKamakuraLoad } : {})} />
                : <Notice title="エディターを表示できません">このサイトまたは環境のエディターは接続されていません。</Notice>}
            </Suspense></LazyScreenBoundary>
        : selected && screen.kind === "dashboard"
          ? <LazyScreenBoundary><Suspense fallback={<StudioLoading />}><ProjectDashboard
              project={selected}
              adapter={dashboardAdapter}
              onBackToProjects={() => navigate({ kind: "directory" })}
              headerEnd={account}
              onOpenEditor={openEditor}
              onPreloadEditor={preloadEditor}
              onOpenSettings={() => undefined}
              editorAction={editorEnabled(selected, session.config) ? "enabled" : "pending"}
              // プロジェクト設定は settingsContent、解析の表示と接続はアナリティクスのタブ（analyticsContent）で開く
              analyticsContent={<Suspense fallback={<StudioLoading />}><StudioSiteAnalytics key={`${selected.id}:${selected.site.id}`} project={selected}
                publicSitesOrigin={session.config.publicSitesOrigin} expire={expire} /></Suspense>}
              settingsContent={<Suspense fallback={<StudioLoading />}><StudioProjectSettings project={selected} managed={managedProject(selected, session.config)}
                {...(selectedSourceLocale ? { sourceLocale: selectedSourceLocale } : {})} expire={expire}
                onIdentitySaved={(projectName, siteName) => updateProjectIdentity(selected.id, selected.site.id, projectName, siteName)} /></Suspense>}
              // メンバーの招待・権限の変更は「メンバー」の画面で行う（STUDIO と同じ。プロジェクト設定には置かない）
              membersContent={(list) => <Suspense fallback={<StudioLoading />}><StudioMemberAdministration key={`${selected.id}:${selected.site.id}`} project={selected} expire={expire} fallback={list} /></Suspense>}
              siteViews={siteViews(selected)}
              activeSiteView={screen.view ?? null}
              onSiteViewChange={(view) => {
                // 開いている機能をもう一度押しても移らない（CMS の中の項目を開いたまま URL だけ一覧に戻さない）
                if (view === (screen.view ?? null)) return;
                navigate({ kind: "dashboard", projectId: selected.id, siteId: selected.site.id, view: view as ProjectSiteViewId | null });
              }}
            /></Suspense></LazyScreenBoundary>
          : <div className="studio-directory-main"><LazyScreenBoundary><Suspense fallback={<StudioLoading />}><ProjectDirectory
              adapter={directoryAdapter}
              onCreateProject={() => setCreatingProject(true)}
              onOpenDashboard={(project) => navigate({ kind: "dashboard", projectId: project.id, siteId: project.site.id })}
              onOpenEditor={openEditor}
              onPreloadEditor={preloadEditor}
              createAction={session.config.canCreateProject ? "enabled" : "disabled"}
              editorAction={(project) => editorEnabled(project, session.config) ? "enabled" : "hidden"}
              memberDetails="summary"
              searchValue={directoryQuery}
              onSearchValueChange={setDirectoryQuery}
              searchControl="external"
            /></Suspense></LazyScreenBoundary></div>}
    </div>
    {editorPerformanceEnabled && <EditorPerformancePanel />}
    {pendingProject && <div className="studio-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setPendingProject(null); }}>
      <section className="studio-dialog" role="dialog" aria-modal="true" aria-labelledby="editor-pending-title">
        <p className="studio-dialog-site">{pendingProject.site.name}</p><h2 id="editor-pending-title">エディター接続待ち</h2>
        <p>このサイトの編集 API はまだ Studio に接続されていません。現在、このサイトでは編集・保存・公開を利用できません。</p>
        <button type="button" autoFocus onClick={() => setPendingProject(null)}>閉じる</button>
      </section>
    </div>}
    {creatingProject && <CreateProjectDialog close={() => setCreatingProject(false)} expire={expire} created={(projectId, siteId) => {
      setCreatingProject(false);
      loadSession();
      window.location.assign(`/projects/${encodeURIComponent(projectId)}/sites/${encodeURIComponent(siteId)}/editor`);
    }} />}
  </div>;
}

function EditorPerformancePanel() {
  const [samples, setSamples] = useState(() => readEditorPerformance());
  const [readSample, setReadSample] = useState(() => readEditorReadPerformance());
  useEffect(() => {
    const refresh = () => { setSamples(readEditorPerformance()); setReadSample(readEditorReadPerformance()); };
    window.addEventListener(EDITOR_PERFORMANCE_EVENT, refresh);
    refresh();
    return () => window.removeEventListener(EDITOR_PERFORMANCE_EVENT, refresh);
  }, []);
  const labels: Readonly<Record<EditorPerformanceName, string>> = {
    load: "読込", "page-switch": "ページ切替", "session-build": "セッション構築", render: "描画", save: "保存"
  };
  return <aside className="studio-editor-performance" aria-label="編集画面の性能計測">
    <details>
      <summary>編集性能（開発者向け）</summary>
      <dl>{(Object.keys(labels) as EditorPerformanceName[]).map((name) => {
        const sample = samples.get(name);
        return <div key={name}><dt>{labels[name]}</dt><dd>{sample ? <>{sample.durationMs.toFixed(1)} ms · {sample.outcome === "success" ? "完了" : "失敗"}</> : "未計測"}</dd></div>;
      })}{readSample && <div><dt>pages.read</dt><dd>{readSample.source} · {readSample.durationMs.toFixed(1)} ms
        {readSample.cachedSession ? " · 保存済みセッションを表示" : ""}
        {readSample.serverTiming.length ? ` · ${readSample.serverTiming.map((item) => `${item.name}${item.durationMs === undefined ? "" : ` ${item.durationMs.toFixed(1)} ms`}`).join(" / ")}` : ""}
      </dd></div>}</dl>
    </details>
  </aside>;
}

const container = document.getElementById("root");
if (!container) throw new Error("Studio root element is missing");
createRoot(container).render(<App />);
