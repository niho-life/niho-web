"use client";

import { useEffect, useState, type ReactNode } from "react";
import { parseSiteAnalyticsSnapshot } from "./analytics-parse.js";
import { siteAnalyticsCss } from "./analytics-style.js";
import { uiColor } from "./ui-tokens.js";
import type { AnalyticsPeriod, Ga4Report, Metric, ReportWindow, SearchConsoleGenerativeAiReport, SearchConsoleReport, SiteAnalyticsAdapter, SiteAnalyticsSnapshot, SourceMetadata, SourceResult } from "./analytics-types.js";

export type * from "./analytics-types.js";
export { AnalyticsValidationError, parseAnalyticsPagePath, parseSiteAnalyticsSnapshot } from "./analytics-parse.js";
export { siteAnalyticsCss } from "./analytics-style.js";

export type SiteAnalyticsProps = Readonly<{ projectId: string; siteId: string; adapter: SiteAnalyticsAdapter; initialPeriod?: AnalyticsPeriod }>;
const periods: readonly AnalyticsPeriod[] = ["7d", "28d", "3m", "12m"];
const periodLabel: Record<AnalyticsPeriod, string> = { "7d": "7日", "28d": "28日", "3m": "3か月", "12m": "12か月" };
const format = (value: number | null, kind: "count" | "rate" | "position" = "count") => value === null ? "—" : kind === "rate" ? `${(value * 100).toLocaleString("ja-JP", { maximumFractionDigits: 1 })}%` : value.toLocaleString("ja-JP", { maximumFractionDigits: kind === "position" ? 1 : 0 });
function MetricCard({ label, value, kind = "count" }: { label: string; value: Metric; kind?: "count" | "rate" | "position" }) {
  return <div className="an-metric"><dt>{label}</dt><dd>{format(value.current, kind)}</dd><small>直前の同期間: {format(value.previous, kind)}</small></div>;
}
function Meta({ value }: { value: SourceMetadata }) {
  return <p className="an-meta">当期 {value.range.start}〜{value.range.end} · 直前の同期間 {value.previousRange.start}〜{value.previousRange.end}<br />時間帯 {value.range.timezone} · 取得済み {value.dataThrough} · 最終更新 {value.lastUpdatedAt}</p>;
}
function Daily({ rows, label, color = "green" }: { rows: readonly { date: string; value: number | null }[]; label: string; color?: "green" | "blue" }) {
  const maximum = Math.max(1, ...rows.map((row) => row.value ?? 0));
  const firstDay = rows.length ? Date.parse(rows[0]!.date) : 0;
  const span = rows.length ? Math.max(86400000, Date.parse(rows[rows.length - 1]!.date) - firstDay) : 86400000;
  const points = rows.flatMap((row, index) => {
    const gap = index > 0 && Date.parse(row.date) - Date.parse(rows[index - 1]!.date) !== 86400000 ? [null] : [];
    return [...gap, row.value === null ? null : `${10 + (Date.parse(row.date) - firstDay) * 300 / span},${90 - row.value / maximum * 78}`];
  });
  const segments: string[] = []; let current: string[] = [];
  for (const point of [...points, null]) { if (point) current.push(point); else if (current.length) { segments.push(current.join(" ")); current = []; } }
  return <div className="an-panel"><h3>{label}の日別推移</h3>{rows.length ? <><svg className="an-chart" viewBox="0 0 320 100" role="img" aria-label={`${label}の日別折れ線。詳細な数値は下の一覧に表示`}><path d="M10 90H310" stroke={uiColor.border} fill="none" />{segments.map((segment, index) => <polyline key={index} points={segment} fill="none" stroke={color === "blue" ? uiColor.text : uiColor.accent} strokeWidth="2.5" vectorEffect="non-scaling-stroke" />)}</svg><ol className="an-daily" aria-label={`${label}の日別数値`}>{rows.map((row) => <li key={row.date}><time dateTime={row.date}>{row.date.slice(5)}</time><strong>{format(row.value)}</strong></li>)}</ol></> : <p className="an-empty">日別データはありません。</p>}</div>;
}
function Pages({ title, rows }: { title: string; rows: readonly { page: { path: string; title?: string }; values: string }[] }) {
  return <div className="an-panel"><h3>{title}</h3>{rows.length ? <ol className="an-list">{rows.map(({ page, values }) => <li key={page.path}><span>{page.title ?? page.path}{page.title && <small>{page.path}</small>}</span><strong>{values}</strong></li>)}</ol> : <p className="an-empty">対象ページはありません。</p>}</div>;
}
function Ga4Content({ report }: { report: Ga4Report }) {
  return <><dl className="an-metrics"><MetricCard label="セッション" value={report.sessions} /><MetricCard label="アクティブユーザー" value={report.activeUsers} /><MetricCard label="ページ表示" value={report.pageViews} /></dl>
    <div className="an-grid"><Daily rows={report.daily.map((row) => ({ date: row.date, value: row.sessions }))} label="セッション" /><div className="an-panel"><h3>流入元別セッション</h3>{report.sources.length ? <ol className="an-list">{report.sources.map((source) => <li key={source.name}><span>{source.name}</span><strong>{format(source.sessions.current)}<small>直前 {format(source.sessions.previous)}</small></strong></li>)}</ol> : <p className="an-empty">流入元データはありません。</p>}</div></div>
    <Pages title="GA4 上位ページ · ページ表示" rows={report.topPages.map((row) => ({ page: row.page, values: `${format(row.pageViews.current)}（直前 ${format(row.pageViews.previous)}）` }))} /></>;
}
function GscContent({ report }: { report: SearchConsoleReport }) {
  return <><dl className="an-metrics"><MetricCard label="クリック" value={report.clicks} /><MetricCard label="表示回数" value={report.impressions} /><MetricCard label="CTR" value={report.ctr} kind="rate" /><MetricCard label="平均掲載順位" value={report.averagePosition} kind="position" /></dl>
    <div className="an-grid"><Daily rows={report.daily.map((row) => ({ date: row.date, value: row.clicks }))} label="クリック" color="blue" /><Daily rows={report.daily.map((row) => ({ date: row.date, value: row.impressions }))} label="表示回数" color="blue" /></div>
    <Pages title="Search Console 上位ページ · クリック / 表示回数" rows={report.topPages.map((row) => ({ page: row.page, values: `${format(row.clicks.current)} / ${format(row.impressions.current)}（直前 ${format(row.clicks.previous)} / ${format(row.impressions.previous)}）` }))} /></>;
}
function SearchConsoleGenerativeAiContent({ report }: { report: SearchConsoleGenerativeAiReport }) {
  return <>
    <dl className="an-metrics"><MetricCard label="クリック" value={report.clicks} /><MetricCard label="表示回数" value={report.impressions} /><MetricCard label="CTR" value={report.ctr} kind="rate" /></dl>
    <div className="an-grid"><Daily rows={report.daily.map((row) => ({ date: row.date, value: row.clicks }))} label="クリック" color="blue" /><Daily rows={report.daily.map((row) => ({ date: row.date, value: row.impressions }))} label="表示回数" color="blue" /></div>
    <Pages title="生成AI検索 上位ページ · クリック / 表示回数" rows={report.topPages.map((row) => ({ page: row.page, values: format(row.clicks.current) + " / " + format(row.impressions.current) + "（直前 " + format(row.clicks.previous) + " / " + format(row.impressions.previous) + "）" }))} />
  </>;
}
function SearchConsoleAiLinks({ aiReportUrl, insightsUrl }: { aiReportUrl: string | undefined; insightsUrl: string | undefined }) {
  if (!aiReportUrl && !insightsUrl) return null;
  return <section className="an-ai-report" aria-label="生成AI検索実績">
    <h3>生成AI検索実績</h3>
    <p>Search Consoleの専用レポートでは、国・端末などの詳細な内訳も確認できます。</p>
    <div className="an-ai-report-links">
      {aiReportUrl && <a href={aiReportUrl} target="_blank" rel="noopener noreferrer">生成AI検索レポートを開く<span aria-hidden="true"> ↗</span><span className="an-sr-only">（新しいタブで開く）</span></a>}
      {insightsUrl && <a href={insightsUrl} target="_blank" rel="noopener noreferrer">Insights のAIクエリグループ・表示シェアを確認<span aria-hidden="true"> ↗</span><span className="an-sr-only">（新しいタブで開く）</span></a>}
    </div>
    <p className="an-ai-report-note">InsightsのAIクエリグループと表示シェアは、対象プロパティへの段階提供です。Google側で表示されない場合があります。検索語はNIHO Webへ返しません。</p>
  </section>;
}
const stateLabel = { available: "利用可能", delayed: "更新に遅れがあります", empty: "データなし", "not-yet-available": "API提供開始日前", "not-connected": "未接続", "permission-expired": "権限の再接続が必要", failed: "取得失敗" } as const;
function SourcePanel<T extends ReportWindow>({ name, result, children, emptyText, footer }: { name: string; result: SourceResult<T>; children: (report: T) => ReactNode; emptyText?: string; footer?: ReactNode }) {
  return <section className="an-source" aria-label={name}><div className="an-source-head"><h2>{name}</h2><span className={`an-badge${result.state !== "available" ? " an-warning" : ""}`}>{stateLabel[result.state]}</span></div>
    {"metadata" in result ? <Meta value={result.metadata} /> : "report" in result && <Meta value={{ range: result.report.range, previousRange: result.report.previousRange, lastUpdatedAt: result.lastUpdatedAt, dataThrough: result.dataThrough }} />}
    {"report" in result ? children(result.report) : <p className="an-empty" role={result.state === "failed" ? "alert" : "status"}>{result.state === "empty" ? emptyText ?? "この期間の集計はありません。" : result.state === "not-yet-available" ? "この期間はSearch Console APIの生成AI実績の提供開始日より前です。" : result.state === "not-connected" ? "このデータソースは接続されていません。" : result.state === "permission-expired" ? "接続の権限が期限切れです。ホスト側で再接続してください。" : "このデータソースを取得できませんでした。再試行してください。"}</p>}{footer}
  </section>;
}
type LoadState = { key: string; adapter: SiteAnalyticsAdapter; status: "loading" | "error" | "ready"; snapshot?: SiteAnalyticsSnapshot };
/** プロジェクトとサイトを固定した読取専用画面。ホストが両IDの認可を行う。 */
export function SiteAnalytics({ projectId, siteId, adapter, initialPeriod = "28d" }: SiteAnalyticsProps) {
  const [period, setPeriod] = useState<AnalyticsPeriod>(initialPeriod), [retry, setRetry] = useState(0);
  const key = `${projectId}\u0000${siteId}\u0000${period}\u0000${retry}`;
  const [load, setLoad] = useState<LoadState>({ key, adapter, status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    setLoad({ key, adapter, status: "loading" });
    Promise.resolve().then(() => adapter.loadAnalytics({ projectId, siteId, period }, controller.signal)).then((input) => {
      if (!controller.signal.aborted) setLoad({ key, adapter, status: "ready", snapshot: parseSiteAnalyticsSnapshot(input, { projectId, siteId, period }) });
    }).catch(() => { if (!controller.signal.aborted) setLoad({ key, adapter, status: "error" }); });
    return () => controller.abort();
  }, [adapter, key, period, projectId, siteId]);
  // 画面に戻ったとき（別のタブで接続や集計が変わった後など）は、表示を残したまま読み直す。読めなければ今の表示を残す。
  useEffect(() => {
    let controller: AbortController | undefined;
    const visible = () => {
      if (document.visibilityState !== "visible") return;
      controller?.abort();
      const current = controller = new AbortController();
      Promise.resolve().then(() => adapter.loadAnalytics({ projectId, siteId, period }, current.signal)).then((input) => {
        if (!current.signal.aborted) setLoad({ key, adapter, status: "ready", snapshot: parseSiteAnalyticsSnapshot(input, { projectId, siteId, period }) });
      }).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", visible);
    return () => { document.removeEventListener("visibilitychange", visible); controller?.abort(); };
  }, [adapter, key, period, projectId, siteId]);
  const current = load.key === key && load.adapter === adapter ? load : { key, adapter, status: "loading" as const };
  return <div className="nw-analytics"><style dangerouslySetInnerHTML={{ __html: siteAnalyticsCss }} />
    <header className="an-header"><div><h1>サイト分析</h1><p className="an-muted">GA4 と Search Console の集計</p></div></header>
    <fieldset className="an-periods"><legend>表示期間</legend><div>{periods.map((option) => <button type="button" key={option} aria-pressed={period === option} onClick={() => setPeriod(option)}>{periodLabel[option]}</button>)}</div></fieldset>
    {current.status === "loading" ? <p role="status">分析データを読み込んでいます。</p> : current.status === "error" ? <div role="alert" className="an-error"><p>分析データを読み込めませんでした。</p><button type="button" onClick={() => setRetry((value) => value + 1)}>再試行</button></div> : current.snapshot && <><SourcePanel name="GA4" result={current.snapshot.ga4}>{(report) => <Ga4Content report={report} />}</SourcePanel><SourcePanel name="Search Console" result={current.snapshot.searchConsole}>{(report) => <GscContent report={report} />}</SourcePanel>{current.snapshot.searchConsoleGenerativeAi && <SourcePanel name="Search Console 生成AI" result={current.snapshot.searchConsoleGenerativeAi} emptyText="APIからこの期間の行が返りませんでした。実績がない場合と、このプロパティで専用レポートが未提供の場合があります。下のSearch Consoleレポートも確認してください。" footer={<p className="an-ai-report-note">Search Console APIの生成AIデータは2026-05-18以降が対象です。それ以前の日と、提供開始日前の比較期間は「—」で表示します。</p>}>{(report) => <SearchConsoleGenerativeAiContent report={report} />}</SourcePanel>}<SearchConsoleAiLinks aiReportUrl={current.snapshot.searchConsoleAiReportUrl} insightsUrl={current.snapshot.searchConsoleInsightsUrl} /></>}
  </div>;
}
