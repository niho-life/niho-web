import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAnalyticsPagePath, parseSiteAnalyticsSnapshot, AnalyticsValidationError } from "@niho/web/analytics";

const scope = { projectId: "project_one", siteId: "site_one", period: "7d" };
const meta = (timezone) => ({ range: { start: "2026-10-14", end: "2026-10-20", timezone }, previousRange: { start: "2026-10-07", end: "2026-10-13", timezone }, lastUpdatedAt: "2026-10-21T08:00:00+09:00", dataThrough: "2026-10-19" });
const comparison = (current, previous) => ({ current, previous });
const fixture = () => ({ ...scope,
  ga4: { state: "delayed", lastUpdatedAt: meta("Asia/Tokyo").lastUpdatedAt, dataThrough: "2026-10-19", report: { range: meta("Asia/Tokyo").range, previousRange: meta("Asia/Tokyo").previousRange, sessions: comparison(0, null), activeUsers: comparison(2, 1), pageViews: comparison(3, 2), daily: [{ date: "2026-10-14", sessions: 0 }, { date: "2026-10-15", sessions: null }], sources: [{ name: "自然検索", sessions: comparison(0, null) }], topPages: [{ page: { path: "/about", title: "会社概要" }, pageViews: comparison(3, 2) }] } },
  searchConsole: { state: "available", lastUpdatedAt: meta("America/Los_Angeles").lastUpdatedAt, dataThrough: "2026-10-19", report: { range: meta("America/Los_Angeles").range, previousRange: meta("America/Los_Angeles").previousRange, clicks: comparison(0, null), impressions: comparison(50, 40), ctr: comparison(0, 0.1), averagePosition: comparison(0, 8.2), daily: [{ date: "2026-10-14", clicks: 0, impressions: null }], topPages: [{ page: { path: "/", title: "ホーム" }, clicks: comparison(0, 2), impressions: comparison(50, 40) }] } } });

test("parser accepts independent source reports and keeps zero distinct from null", () => {
  const input = fixture(), parsed = parseSiteAnalyticsSnapshot(input, scope);
  assert.equal(parsed.ga4.report.sessions.current, 0);
  assert.equal(parsed.ga4.report.sessions.previous, null);
  assert.equal(parsed.searchConsole.report.daily[0].impressions, null);
  assert.notEqual(parsed.ga4.report, input.ga4.report);
  assert.equal(parsed.ga4.report.range.timezone, "Asia/Tokyo");
  assert.equal(parsed.searchConsole.report.range.timezone, "America/Los_Angeles");
});
test("parser validates Search Console generative AI metrics and API history boundaries", () => {
  const input = fixture(), window = meta("America/Los_Angeles");
  input.searchConsoleGenerativeAi = {
    state: "available", lastUpdatedAt: window.lastUpdatedAt, dataThrough: window.range.end,
    report: { range: window.range, previousRange: window.previousRange, clicks: comparison(4, null), impressions: comparison(40, null), ctr: comparison(0.1, null), daily: [{ date: window.range.start, clicks: 4, impressions: 40 }], topPages: [{ page: { path: "/guide" }, clicks: comparison(4, null), impressions: comparison(40, null) }], dataAvailableFrom: "2026-05-18" }
  };
  const parsed = parseSiteAnalyticsSnapshot(input, scope);
  assert.deepEqual(parsed.searchConsoleGenerativeAi.report.clicks, { current: 4, previous: null });
  assert.equal(parsed.searchConsoleGenerativeAi.report.dataAvailableFrom, "2026-05-18");
  input.searchConsoleGenerativeAi.report.dataAvailableFrom = "2026-10-21";
  assert.throws(() => parseSiteAnalyticsSnapshot(input, scope), AnalyticsValidationError);

  const beforeHistory = {
    ...scope,
    ga4: { state: "not-connected" }, searchConsole: { state: "not-connected" },
    searchConsoleGenerativeAi: { state: "not-yet-available", metadata: {
      range: { start: "2026-05-11", end: "2026-05-17", timezone: "America/Los_Angeles" },
      previousRange: { start: "2026-05-04", end: "2026-05-10", timezone: "America/Los_Angeles" },
      lastUpdatedAt: "2026-12-10T08:00:00+09:00", dataThrough: "2026-05-17"
    } }
  };
  assert.equal(parseSiteAnalyticsSnapshot(beforeHistory, scope).searchConsoleGenerativeAi.state, "not-yet-available");
});
test("snapshot accepts only property-scoped Search Console AI report links", () => {
  const property = "https://www.example.test/";
  const aiUrl = "https://search.google.com/search-console/performance/search-analytics/ai?resource_id=" + encodeURIComponent(property);
  const insightsUrl = "https://search.google.com/search-console/performance/insights?resource_id=" + encodeURIComponent(property);
  const input = fixture();
  input.searchConsoleAiReportUrl = aiUrl;
  input.searchConsoleInsightsUrl = insightsUrl;
  const parsed = parseSiteAnalyticsSnapshot(input, scope);
  assert.equal(parsed.searchConsoleAiReportUrl, aiUrl);
  assert.equal(parsed.searchConsoleInsightsUrl, insightsUrl);
  const invalidUrls = [
    "https://evil.example/search-console/performance/search-analytics/ai?resource_id=" + encodeURIComponent(property),
    aiUrl.replace("/search-analytics/ai", "/search-analytics"),
    "https://search.google.com/search-console/performance/search-analytics/ai?resource_id=" + encodeURIComponent("https://www.example.test/blog/"),
    aiUrl + "&resource_id=" + encodeURIComponent(property)
  ];
  for (const url of invalidUrls) assert.throws(() => parseSiteAnalyticsSnapshot({ ...fixture(), searchConsoleAiReportUrl: url }, scope), AnalyticsValidationError);
});

test("GA4 accepts UTC while Search Console keeps its Pacific date boundary", () => {
  const input = fixture();
  input.ga4.report.range.timezone = "UTC";
  input.ga4.report.previousRange.timezone = "UTC";
  assert.equal(parseSiteAnalyticsSnapshot(input, scope).ga4.report.range.timezone, "UTC");
  input.searchConsole.report.range.timezone = "UTC";
  assert.throws(() => parseSiteAnalyticsSnapshot(input, scope), AnalyticsValidationError);
});
test("scope and period mismatch are rejected before rendering", () => {
  for (const patch of [{ projectId: "project_other" }, { siteId: "site_other" }, { period: "28d" }]) {
    assert.throws(() => parseSiteAnalyticsSnapshot({ ...fixture(), ...patch }, scope), AnalyticsValidationError);
  }
});
test("report and empty metadata ranges must match the selected period", () => {
  const reportInput = fixture();
  reportInput.ga4.report.range.start = "2026-10-13";
  reportInput.ga4.report.previousRange.start = "2026-10-05";
  reportInput.ga4.report.previousRange.end = "2026-10-12";
  assert.throws(() => parseSiteAnalyticsSnapshot(reportInput, scope), AnalyticsValidationError);
  const emptyInput = fixture();
  emptyInput.ga4 = { state: "empty", metadata: { ...meta("Asia/Tokyo"), range: { start: "2026-10-01", end: "2026-10-20", timezone: "Asia/Tokyo" }, previousRange: { start: "2026-09-11", end: "2026-09-30", timezone: "Asia/Tokyo" } } };
  assert.throws(() => parseSiteAnalyticsSnapshot(emptyInput, scope), AnalyticsValidationError);
});
test("source states are independent and empty keeps its own metadata", () => {
  const input = fixture(); input.ga4 = { state: "failed" }; input.searchConsole = { state: "empty", metadata: meta("America/Los_Angeles") };
  const parsed = parseSiteAnalyticsSnapshot(input, scope);
  assert.equal(parsed.ga4.state, "failed"); assert.equal(parsed.searchConsole.state, "empty");
  for (const state of ["not-connected", "permission-expired", "failed"]) { input.ga4 = { state }; assert.equal(parseSiteAnalyticsSnapshot(input, scope).ga4.state, state); }
});
test("unsafe paths and malformed source boundaries fail closed", () => {
  for (const path of ["https://evil.test/", "//evil.test/", "/x?query=1", "/x#frag", "/x\nfoo", "/../x", "/%2e%2e/x", "/x\\y"]) {
    assert.throws(() => parseAnalyticsPagePath(path), AnalyticsValidationError, path);
  }
  assert.equal(parseAnalyticsPagePath("/"), "/"); assert.equal(parseAnalyticsPagePath("/safe/path"), "/safe/path");
  const input = fixture(); input.ga4.report.topPages[0].page.path = "//evil.test";
  assert.throws(() => parseSiteAnalyticsSnapshot(input, scope), AnalyticsValidationError);
  const timezoneInput = fixture(); timezoneInput.searchConsole.report.range.timezone = "Asia/Tokyo";
  assert.throws(() => parseSiteAnalyticsSnapshot(timezoneInput, scope), AnalyticsValidationError);
  const datesInput = fixture(); datesInput.ga4.report.daily[0].date = "2026-10-21";
  assert.throws(() => parseSiteAnalyticsSnapshot(datesInput, scope), AnalyticsValidationError);
});
