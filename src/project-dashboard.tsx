"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { parseProject, type Project } from "./projects.js";
import { parseProjectDashboardResult, type ProjectDashboardAdapter, type ProjectDashboardResult, type ProjectMemberRole, type ProjectMemberSummary, type ProjectOverview, type ReadSection } from "./project-read-model.js";
import { dateLabel, PublicationBadge, ReadNotice, Timestamp, useProjectRead } from "./project-view-shared.js";
import { projectViewCss } from "./project-view-style.js";

export { parseProjectDashboardResult } from "./project-read-model.js";
export type { ProjectAnalytics, ProjectDashboardAdapter, ProjectDashboardResult, ProjectMemberRole, ProjectMemberSummary, ProjectOverview, ProjectTarget, ReadSection } from "./project-read-model.js";
/** ホストが接続したサイト機能（CMS・素材・翻訳など）。中身はホストが描く。actions は開いている間だけ上の帯の右側に出す（旧画面への入口など） */
export type ProjectSiteView = { id: string; label: string; content: ReactNode; actions?: ReactNode };
export type ProjectDashboardProps = {
  project: Project;
  adapter: ProjectDashboardAdapter;
  onBackToProjects: () => void;
  onOpenEditor: (project: Project) => void;
  /** Studio ホストが editor chunk を画面遷移前に先読みするための optional hook。 */
  onPreloadEditor?: (project: Project) => void;
  /** 設定の実装はホストが持つ。analyticsは実際の接続設定を開く。 */
  onOpenSettings: (project: Project, section: "site" | "analytics") => void;
  /** editor bridge未接続時は、ホストの説明surfaceを開ける正直なラベルにする。 */
  editorAction?: "enabled" | "pending";
  /**
   * ホストに設定画面がない場合は、設定操作を無効として表示する。
   * `settingsContent` を渡したホストではプロジェクト設定は常に開け、この値は解析の接続設定の操作にだけ効く。
   */
  settingsAction?: "enabled" | "disabled";
  /** プロジェクト設定を開いたときに Dashboard の中に出す中身（公開設定・言語など）。指定がなければ onOpenSettings を呼ぶ。 */
  settingsContent?: ReactNode;
  /**
   * 「メンバー」に出すホストのメンバー管理（招待・権限の変更・参加解除）。STUDIO と同じく、メンバーの画面で招待する。
   * 引数は組込みの読み取り専用の一覧で、管理できない人（オーナーでない等）にはホストがそれを出す。指定がなければ一覧だけを出す。
   */
  membersContent?: (readOnlyList: ReactNode) => ReactNode;
  /** 上のタブの「ホーム」と「アナリティクス」の間に並べるサイト機能。選ぶと左のメニューを閉じ、全幅で中身を出す。 */
  siteViews?: readonly ProjectSiteView[];
  /** 開いているサイト機能の id。null・未指定は Dashboard 側（ダッシュボード・メンバー・プロジェクト設定・アナリティクス）。URL と合わせるためホストが持つ。 */
  activeSiteView?: string | null;
  onSiteViewChange?: (id: string | null) => void;
  /** 上の帯の右端にホストが置くもの（アカウントのメニューなど）。ホストが自分のヘッダーの代わりにこの帯を使うときに渡す。 */
  headerEnd?: ReactNode;
  /**
   * 「アナリティクス」タブに出す中身（`SiteAnalytics` と接続欄など）。渡すと組込みの要約パネルと「解析接続設定」の代わりに出し、
   * `onOpenSettings(project, "analytics")` は呼ばない（接続欄はこの中身に置く）。ホームの要約の「アクセス解析を見る」はこのタブを開く。
   */
  analyticsContent?: ReactNode;
};

type ReadyDashboard = Extract<ProjectDashboardResult, { status: "ready" }>;
type DashboardView = "overview" | "analytics" | "members" | "settings";
const VIEW_TITLES: Readonly<Record<DashboardView, string>> = { overview: "ダッシュボード", analytics: "アナリティクス", members: "メンバー", settings: "プロジェクト設定" };
const numberLabel = (value: number) => value.toLocaleString("ja-JP");
const DISCONNECTED_TEXT = "アクセス解析はまだ接続されていません。";
const ROLE_LABELS: Readonly<Record<ProjectMemberRole, string>> = { owner: "オーナー", editor: "編集者" };

/** GA4 の指標名のまま示す（activeUsers を「訪問者」と読み替えない）。 */
function AnalyticsMetrics({ activeUsers, pageViews }: { activeUsers: number | null; pageViews: number | null }) {
  if (activeUsers === null && pageViews === null) return <p className="pv-muted">この期間に表示できる解析値はありません。</p>;
  return <dl className="pv-stats">
    {activeUsers !== null && <div><dt>アクティブユーザー</dt><dd>{numberLabel(activeUsers)}</dd></div>}
    {pageViews !== null && <div><dt>ページ表示</dt><dd>{numberLabel(pageViews)}</dd></div>}
  </dl>;
}

function Overview({ overview }: { overview: ProjectOverview }) {
  return <>{overview.publicationStatus !== "unknown" && <PublicationBadge status={overview.publicationStatus} />}
    {overview.publishedUrl ? <p><a className="pv-domain" href={overview.publishedUrl} target="_blank" rel="noopener noreferrer">{overview.publishedUrl}</a></p> : overview.publicationStatus === "unpublished" ? <p>サイトはまだ公開されていません。</p> : null}
    {(overview.publishedPageCount !== null || overview.assetBytes !== null) && <dl className="pv-stats">
      {overview.publishedPageCount !== null && <div><dt>公開ページ数</dt><dd>{numberLabel(overview.publishedPageCount)}</dd></div>}
      {overview.assetBytes !== null && <div><dt>アセット使用量</dt><dd>{numberLabel(overview.assetBytes)} B</dd></div>}
    </dl>}
    {overview.lastPublishedAt !== null && <p className="pv-muted">最終公開 <Timestamp value={overview.lastPublishedAt} /></p>}
    {overview.publishedUrl && <div className="pv-actions"><a className="pv-link" href={overview.publishedUrl} target="_blank" rel="noopener noreferrer">公開サイト確認 <span aria-label="新しいタブ">↗</span></a></div>}
  </>;
}
function Analytics({ result, connect, retry, settingsAction }: { result: ReadyDashboard["analytics"]; connect: () => void; retry: () => void; settingsAction: "enabled" | "disabled" }) {
  const settingsButton = <button type="button" onClick={connect} disabled={settingsAction === "disabled"}>{settingsAction === "disabled" ? "解析接続（準備中）" : "解析接続設定"}</button>;
  if (result.status === "disconnected") return <><p>{DISCONNECTED_TEXT}</p><div className="pv-actions">{settingsButton}</div></>;
  if (result.status === "unavailable") return <><p role="alert">アクセス解析を取得できませんでした。</p><div className="pv-actions"><button type="button" onClick={retry}>再試行</button>{settingsButton}</div></>;
  return <><p className="pv-period">対象期間 <time dateTime={result.data.period.start}>{dateLabel(result.data.period.start)}</time> 〜 <time dateTime={result.data.period.end}>{dateLabel(result.data.period.end)}</time></p>
    <AnalyticsMetrics activeUsers={result.data.activeUsers} pageViews={result.data.pageViews} />
    <div className="pv-actions">{settingsButton}</div></>;
}
function AnalyticsSummary({ result, open }: { result: ReadyDashboard["analytics"]; open: () => void }) {
  return <section className="pv-panel pv-analytics-summary"><h3>アクセス解析</h3>
    {result.status === "ready" ? <><AnalyticsMetrics activeUsers={result.data.activeUsers} pageViews={result.data.pageViews} />
      <p className="pv-period">対象期間 <time dateTime={result.data.period.start}>{dateLabel(result.data.period.start)}</time> 〜 <time dateTime={result.data.period.end}>{dateLabel(result.data.period.end)}</time></p>
      </>
      : result.status === "disconnected" ? <p>{DISCONNECTED_TEXT}</p>
      : <p role="alert">アクセス解析を取得できませんでした。</p>}
    {result.status === "ready" && <div className="pv-actions"><button className="pv-text-link" type="button" onClick={open}>アクセス解析を見る</button></div>}
  </section>;
}

/** 読み取り専用のメンバー一覧。ホストが members を返さなければ Project 正本の参加者を役割なしで出す。招待・解除・権限変更はホストの membersContent（無ければプロジェクト設定）の役割。 */
function Members({ project, members, retry, openSettings }: { project: Project; members: ReadyDashboard["members"]; retry: () => void; openSettings: (() => void) | null }) {
  const section: ReadSection<readonly ProjectMemberSummary[]> = members ?? { status: "ready", data: project.members.map((member) => ({ displayName: member.displayName, role: null })) };
  if (section.status === "unavailable") return <section className="pv-panel"><h3>メンバー</h3><p role="alert">メンバーを取得できませんでした。</p><div className="pv-actions"><button type="button" onClick={retry}>再試行</button></div></section>;
  return <section className="pv-panel pv-members"><div className="pv-panel-heading"><h3>メンバー（{section.data.length}名）</h3>{openSettings && <button type="button" onClick={openSettings}>プロジェクト設定を開く</button>}</div>
    {section.data.length === 0 ? <p className="pv-muted">メンバーはいません。</p>
      : <table className="pv-member-table"><thead><tr><th scope="col">名前</th><th scope="col">権限</th></tr></thead><tbody>{section.data.map((member, index) => <tr key={index}><th scope="row">{member.displayName}</th><td>{member.role && <span className="pv-role">{ROLE_LABELS[member.role]}</span>}</td></tr>)}</tbody></table>}
    {openSettings && <p className="pv-muted">メンバーの招待・権限の変更・参加解除はプロジェクト設定で行います。</p>}
  </section>;
}

export function ProjectDashboard(props: ProjectDashboardProps) {
  const [source, setSource] = useState({ adapter: props.adapter, project: props.project, generation: 0 });
  if (source.adapter !== props.adapter || source.project !== props.project) {
    setSource({ adapter: props.adapter, project: props.project, generation: source.generation + 1 }); return null;
  }
  return <DashboardSession key={source.generation} {...props} />;
}
function DashboardSession({ project: inputProject, adapter, onBackToProjects, onOpenEditor, onPreloadEditor, onOpenSettings, editorAction = "enabled", settingsAction = "enabled", settingsContent, membersContent, siteViews = [], activeSiteView = null, onSiteViewChange, headerEnd, analyticsContent }: ProjectDashboardProps) {
  const project = useMemo(() => { try { return parseProject(inputProject); } catch { return null; } }, [inputProject]);
  const reader = useCallback(async (signal: AbortSignal) => {
    if (!project) throw new Error("invalid selected project");
    const response = await adapter.loadDashboard({ projectId: project.id, siteId: project.site.id }, signal);
    return parseProjectDashboardResult(response, project);
  }, [adapter, project]);
  const { state, reload } = useProjectRead(reader);
  const [view, setView] = useState<DashboardView>("overview");
  const result = state.status === "complete" && state.value.status === "ready" ? state.value : null;
  const publishedUrl = result?.overview.status === "ready" ? result.overview.data.publishedUrl : null;
  const publicAddressLabel = result?.overview.status === "ready"
    ? result.overview.data.publicationStatus === "unpublished" ? "未公開"
      : result.overview.data.publicationStatus === "unknown" ? "公開状況を確認できません"
        : "公開URLを取得できません"
    : "公開情報を取得できません";
  const siteView = siteViews.find((item) => item.id === activeSiteView) ?? null;
  /** Dashboard 側の画面へ移る（開いているサイト機能は閉じる） */
  const show = (next: DashboardView) => { if (siteView) onSiteViewChange?.(null); setView(next); };
  // 設定の中身を持つホストはいつでも開ける。持たないホストは onOpenSettings へ渡し、設定画面の無いホストでは無効にする
  const settingsDisabled = settingsContent === undefined && settingsAction === "disabled";
  const openSettings = (target: Project) => settingsContent === undefined ? onOpenSettings(target, "site") : show("settings");
  const current = (target: DashboardView) => !siteView && view === target ? "page" : undefined;
  // 上のタブで画面全体を切り替える。左のメニューはホームだけが持ち、サイト機能とアナリティクスは全幅で出す
  const section = siteView ? "site" : view === "analytics" ? "analytics" : "home";
  return <section className="nw-project-view nw-project-dashboard" aria-label="プロジェクトダッシュボード"><style dangerouslySetInnerHTML={{ __html: projectViewCss }} />
    <header className="pv-project-bar">
      <div className="pv-project-start">
        <button type="button" className="pv-project-back" onClick={onBackToProjects} aria-label="プロジェクト一覧へ戻る">‹</button>
        <div className="pv-project-identity" data-publication={result?.overview.status === "ready" ? result.overview.data.publicationStatus : "unknown"}>
          <h1>{result && project ? project.name : "プロジェクトダッシュボード"}</h1>
          {result && project && <span><i aria-hidden="true" />{publishedUrl
            ? <a href={publishedUrl} title={publishedUrl} target="_blank" rel="noopener noreferrer">{publishedUrl}</a>
            : publicAddressLabel}</span>}
        </div>
      </div>
      {result && project && <nav className="pv-project-tabs" aria-label="プロジェクトのメニュー">
        <button type="button" aria-current={section === "home" ? "true" : undefined} onClick={() => show("overview")}>ホーム</button>
        {siteViews.map((item) => <button key={item.id} type="button" aria-current={siteView?.id === item.id ? "page" : undefined} onClick={() => onSiteViewChange?.(item.id)}>{item.label}</button>)}
        <button type="button" aria-current={current("analytics")} onClick={() => show("analytics")}>アナリティクス</button>
      </nav>}
      <div className="pv-project-end">
        {siteView?.actions}
        {result && project && <button type="button" className="pv-editor-link" onPointerEnter={() => { if (editorAction === "enabled") onPreloadEditor?.(project); }} onFocus={() => { if (editorAction === "enabled") onPreloadEditor?.(project); }} onClick={() => onOpenEditor(project)}>{editorAction === "pending" ? "デザインエディタ接続待ち" : "デザインエディタ"}</button>}
        {headerEnd}
      </div>
    </header>
    {state.status !== "complete" ? <ReadNotice status={state.status} noun="ダッシュボード" retry={reload} />
      : state.value.status === "forbidden" ? <ReadNotice status="forbidden" noun="ダッシュボード" retry={reload} />
      : result && project && <div className="pv-dashboard-layout" data-section={section}>
        {section === "home" && <nav className="pv-dashboard-nav" aria-label="ホームのメニュー">
          <button type="button" aria-current={current("overview")} onClick={() => show("overview")}>ダッシュボード</button>
          <button type="button" aria-current={current("members")} onClick={() => show("members")}>メンバー</button>
          <button type="button" aria-current={current("settings")} onClick={() => openSettings(project)} disabled={settingsDisabled}>{settingsDisabled ? "プロジェクト設定（準備中）" : "プロジェクト設定"}</button>
        </nav>}
        {siteView ? <main className="pv-site-view" aria-label={siteView.label}>{siteView.content}</main>
          : <main className="pv-dashboard-content">
            <h2 className="pv-page-title">{VIEW_TITLES[view]}</h2>
            {view === "settings" ? <div className="pv-settings">{settingsContent}</div>
              : view === "analytics" ? analyticsContent !== undefined ? <div className="pv-analytics-content">{analyticsContent}</div>
                : <section className="pv-panel"><h3>アクセス解析</h3><Analytics result={result.analytics} connect={() => onOpenSettings(project, "analytics")} retry={reload} settingsAction={settingsAction} /></section>
              : view === "members" ? membersContent
                ? <div className="pv-members-content">{membersContent(<Members project={project} members={result.members} retry={reload} openSettings={null} />)}</div>
                : <Members project={project} members={result.members} retry={reload} openSettings={settingsDisabled ? null : () => openSettings(project)} />
              : <div className="pv-sections"><section className="pv-panel"><h3>公開情報</h3>{result.overview.status === "ready" ? <Overview overview={result.overview.data} /> : <><p role="alert">公開情報を取得できませんでした。</p><button type="button" onClick={reload}>再試行</button></>}</section>
                <section className="pv-panel"><h3>直近の変更</h3>{result.overview.status === "unavailable" ? <p role="alert">変更履歴を取得できませんでした。</p> : result.overview.data.recentChanges.length === 0 ? <p className="pv-muted">直近の変更はありません。</p> : <table className="pv-changes"><thead><tr><th scope="col">内容</th><th scope="col">更新日時</th></tr></thead><tbody>{result.overview.data.recentChanges.map((change) => <tr key={change.id}><th scope="row">{change.label}</th><td><Timestamp value={change.changedAt} /></td></tr>)}</tbody></table>}</section>
                <AnalyticsSummary result={result.analytics} open={() => show("analytics")} />
              </div>}
          </main>}
      </div>}
  </section>;
}
