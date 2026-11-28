#!/usr/bin/env node
// 今のサイト（基準）と移行先（比べる側）を URL ごとに比べる。#491 の切り替えの物差しと #569 の仕分けに使う。
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const usage = `Usage:
  node scripts/compare-sites.mjs --baseline <url> --candidate <url> [--mapping <file>] [--sitemap] [--path <path>...] [options]

URL の一覧（どれか1つ以上）:
  --mapping <file>        取り込みの対応表（mapping.pages の sourceUrl → path）
  --sitemap               基準の sitemap.xml から作る（比べる側も同じパス）
  --path <path>           比べるパス（繰り返し可。両方で同じパス）

Options:
  --limit <count>         比べる URL の上限（既定 200）
  --delay-ms <ms>         基準への要求の前に待つ時間（既定 1000）
  --timeout-ms <ms>       1 要求の時間切れ（既定 15000）
  --ignore <kind>         要約と順位から外す差の種類（繰り返し可。例: robots）
  --out <dir>             report.json・report.md・画像を書くディレクトリ（非公開の作業先にする）
  --screenshots           PC とスマホの幅で撮影し、画素の差の割合と LCP を出す（--out と Playwright が必要）
  --playwright <dir>      playwright パッケージのディレクトリ（この repo に入っていない場合）
  --help

基準への要求は 1 件ずつ、--delay-ms を空けて送る。HTTP エラーのページは status だけを比べる。`;

const VIEWPORTS = Object.freeze([
  { name: "pc", width: 1280, height: 800 },
  { name: "mobile", width: 390, height: 844 }
]);
const MAX_SCREENSHOT_HEIGHT = 8000;
/** 差の種類ごとの重み。順位は重みの合計（本文と画素は割合 × 重み）。 */
export const WEIGHTS = Object.freeze({
  status: 100, redirect: 20, canonical: 10, hreflang: 10, robots: 5, title: 5, description: 5,
  "og:title": 2, "og:description": 2, "og:image": 2, "og:url": 2, "og:type": 2, jsonLd: 5, text: 50, images: 10, pixels: 50
});

function positiveInteger(value, name, max = Number.MAX_SAFE_INTEGER, min = 1) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return parsed;
}

export function parseArgs(argv) {
  const options = { path: [], ignore: [], limit: 200, delayMs: 1000, timeoutMs: 15_000, sitemap: false, screenshots: false };
  const flags = new Map([["--sitemap", () => { options.sitemap = true; }], ["--screenshots", () => { options.screenshots = true; }]]);
  const values = new Map([
    ["--baseline", (value) => { options.baseline = value; }], ["--candidate", (value) => { options.candidate = value; }],
    ["--mapping", (value) => { options.mapping = value; }], ["--path", (value) => { options.path.push(value); }],
    ["--limit", (value) => { options.limit = positiveInteger(value, "--limit", 5000); }],
    ["--delay-ms", (value) => { options.delayMs = positiveInteger(value, "--delay-ms", 60_000, 0); }],
    ["--timeout-ms", (value) => { options.timeoutMs = positiveInteger(value, "--timeout-ms", 120_000); }],
    ["--ignore", (value) => { if (!Object.hasOwn(WEIGHTS, value)) throw new Error(`unknown --ignore kind: ${value}`); options.ignore.push(value); }],
    ["--out", (value) => { options.out = value; }], ["--playwright", (value) => { options.playwright = value; }]
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--help") return { help: true };
    if (flags.has(flag)) { flags.get(flag)(); continue; }
    const setter = values.get(flag);
    if (!setter) throw new Error(`unknown option: ${flag}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
    setter(value);
    index += 1;
  }
  if (!options.baseline || !options.candidate) throw new Error("--baseline and --candidate are required");
  if (!options.mapping && !options.sitemap && !options.path.length) throw new Error("--mapping, --sitemap or --path is required");
  if (options.screenshots && !options.out) throw new Error("--screenshots requires --out");
  for (const path of options.path) validPath(path, "--path");
  return options;
}

function validPath(path, name) {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || /[#\\\u0000-\u001f\u007f]/u.test(path) || path.split("/").includes("..")) {
    throw new Error(`invalid ${name}: ${path}`);
  }
  return path;
}

export function baseUrl(value, name) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${name} must be an absolute URL`); }
  const localHttp = url.protocol === "http:" && ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !localHttp) throw new Error(`${name} must use HTTPS`);
  if (url.username || url.password || url.search || url.hash) throw new Error(`${name} cannot include credentials, a query, or a fragment`);
  url.pathname = `${url.pathname.replace(/\/+$/u, "")}/`;
  return url;
}

export function routeUrl(base, path) {
  const result = new URL(path.replace(/^\/+/u, ""), base);
  if (result.origin !== base.origin || !result.pathname.startsWith(base.pathname)) throw new Error(`route escaped base URL: ${path}`);
  return result;
}

/** サイトの基準 URL の下にある URL は "/…" に、そうでなければ絶対 URL のままにする（両サイトの値を同じ物差しで比べる）。 */
export function sitePath(value, pageUrl, base) {
  if (!value) return null;
  let url;
  try { url = new URL(value, pageUrl); } catch { return value; }
  url.hash = "";
  if (url.origin === base.origin && (url.pathname + "/").startsWith(base.pathname)) {
    const rest = url.pathname.slice(base.pathname.length).replace(/\/+$/u, "");
    return `/${rest}${url.search}`;
  }
  return url.href;
}

const normalizeText = (value) => value.normalize("NFKC").replace(/\s+/gu, " ").trim();

/** robots の指定を語の集合にそろえる（all = index, follow、none = noindex, nofollow）。 */
export function normalizeRobots(...values) {
  const words = new Set();
  for (const value of values) for (const raw of (value ?? "").toLowerCase().split(",")) {
    const word = raw.trim();
    if (!word) continue;
    if (word === "all") { words.add("index"); words.add("follow"); } else if (word === "none") { words.add("noindex"); words.add("nofollow"); } else words.add(word);
  }
  return words.size ? [...words].sort().join(", ") : null;
}

/** 画像 URL から Cloudflare の変換（/cdn-cgi/image/<指定>/）を外し、同じ元画像かどうかで比べる。 */
export function imageSource(value) {
  if (!value) return value;
  return value.replace(/\/cdn-cgi\/image\/[^/]+\//u, "/");
}

/** HTML から比べる値を取り出す。parse は HTML 文字列から Document を作る関数（jsdom など）。 */
export function extractPage(html, { pageUrl, base, parse }) {
  const document = parse(html);
  const meta = (selector) => normalizeText(document.querySelector(selector)?.getAttribute("content") ?? "") || null;
  const hreflang = [...document.querySelectorAll('link[rel~="alternate"][hreflang]')]
    .map((link) => `${link.getAttribute("hreflang")} ${sitePath(link.getAttribute("href"), pageUrl, base)}`).sort();
  const jsonLdTypes = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    let value;
    try { value = JSON.parse(script.textContent ?? ""); } catch { jsonLdTypes.push("(invalid)"); continue; }
    const visit = (node) => {
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (!node || typeof node !== "object") return;
      if (node["@type"]) jsonLdTypes.push(...[node["@type"]].flat().map(String));
      if (Array.isArray(node["@graph"])) node["@graph"].forEach(visit);
    };
    visit(value);
  }
  const body = document.body?.cloneNode(true);
  for (const node of body ? [...body.querySelectorAll("script, style, noscript, template, svg")] : []) node.remove();
  // 主要な画像: data: 以外で、幅・高さの指定が 32px 未満（アイコン）でないもの。
  const images = body ? [...body.querySelectorAll("img")].filter((image) => {
    const source = image.getAttribute("src") ?? image.getAttribute("srcset") ?? "";
    const small = ["width", "height"].some((name) => { const size = Number(image.getAttribute(name)); return Number.isFinite(size) && size > 0 && size < 32; });
    return source && !source.startsWith("data:") && !small;
  }).length : 0;
  return {
    title: normalizeText(document.querySelector("title")?.textContent ?? "") || null,
    description: meta('meta[name="description"]'),
    robots: meta('meta[name="robots"]'),
    canonical: sitePath(document.querySelector('link[rel~="canonical"]')?.getAttribute("href"), pageUrl, base),
    hreflang,
    og: Object.fromEntries(["title", "description", "image", "url", "type"].map((name) => {
      const value = meta(`meta[property="og:${name}"]`);
      return [name, name === "url" ? sitePath(value, pageUrl, base) : name === "image" ? imageSource(sitePath(value, pageUrl, base)) : value];
    })),
    jsonLdTypes: [...new Set(jsonLdTypes)].sort(),
    text: normalizeText(body?.textContent ?? ""),
    images
  };
}

/** 文字の 2 文字組の Dice 係数から、本文の差の割合（0 = 同じ、1 = まったく違う）を出す。 */
export function textDifference(left, right) {
  if (left === right) return 0;
  if (!left || !right) return 1;
  const grams = (value) => {
    const counts = new Map();
    for (let index = 0; index < value.length - 1; index += 1) { const gram = value.slice(index, index + 2); counts.set(gram, (counts.get(gram) ?? 0) + 1); }
    return counts;
  };
  const a = grams(left), b = grams(right);
  let shared = 0, total = 0;
  for (const count of a.values()) total += count;
  for (const [gram, count] of b) { total += count; shared += Math.min(count, a.get(gram) ?? 0); }
  return total ? Math.round((1 - (2 * shared) / total) * 1000) / 1000 : 0;
}

/** 取り出した値どうしを比べ、差の種類と順位の点数を返す。 */
export function comparePages(baseline, candidate, ignore = []) {
  const differences = [];
  const add = (kind, left, right) => { if (JSON.stringify(left) !== JSON.stringify(right)) differences.push({ kind, baseline: left, candidate: right }); };
  add("status", baseline.status, candidate.status);
  add("redirect", baseline.redirect ?? null, candidate.redirect ?? null);
  let textDiff = null, imageDiff = null, jsonLdAdded = [];
  if (baseline.page && candidate.page) {
    const [a, b] = [baseline.page, candidate.page];
    add("canonical", a.canonical, b.canonical);
    add("hreflang", a.hreflang, b.hreflang);
    // 検索エンジン向けの指定は、応答 header（X-Robots-Tag）と meta の両方を見る。
    const robots = (side) => normalizeRobots(side.robots, side.page.robots);
    add("robots", robots(baseline), robots(candidate));
    add("title", a.title, b.title);
    add("description", a.description, b.description);
    for (const name of ["title", "description", "image", "url", "type"]) add(`og:${name}`, a.og[name], b.og[name]);
    if (a.jsonLdTypes.some((type) => !b.jsonLdTypes.includes(type))) add("jsonLd", a.jsonLdTypes, b.jsonLdTypes);
    jsonLdAdded = b.jsonLdTypes.filter((type) => !a.jsonLdTypes.includes(type));
    textDiff = textDifference(a.text, b.text);
    if (textDiff > 0) differences.push({ kind: "text", ratio: textDiff, baseline: a.text.length, candidate: b.text.length });
    imageDiff = a.images === b.images ? 0 : Math.min(1, Math.abs(a.images - b.images) / Math.max(a.images, 1));
    if (imageDiff > 0) differences.push({ kind: "images", baseline: a.images, candidate: b.images });
  }
  const counted = differences.filter(({ kind }) => !ignore.includes(kind));
  const score = counted.reduce((total, difference) => total + WEIGHTS[difference.kind]
    * (difference.kind === "text" ? difference.ratio : difference.kind === "images" ? imageDiff : 1), 0);
  return { differences, textDiff, jsonLdAdded, score: Math.round(score * 10) / 10 };
}

const sleep = (ms) => ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

/** 1 URL を取りに行く。リダイレクトは 5 回まで追い、最初の status と行き先を残す。ネットワークの失敗は error にする。 */
export async function fetchPage(url, { timeoutMs, base }) {
  let current = url, status = null, redirect = null, robots = null;
  try {
    for (let hop = 0; hop <= 5; hop += 1) {
      const response = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { "Cache-Control": "no-cache" } });
      if (status === null) status = response.status;
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        void response.body?.cancel().catch(() => {});
        const next = new URL(location, current);
        if (redirect === null) redirect = sitePath(next.href, current, base);
        current = next;
        continue;
      }
      robots = response.headers.get("x-robots-tag");
      const type = response.headers.get("content-type") ?? "";
      if (!response.ok || !type.includes("text/html")) { void response.body?.cancel().catch(() => {}); return { status, redirect, finalStatus: response.status, robots }; }
      return { status, redirect, finalStatus: response.status, robots, finalUrl: current.href, html: await response.text() };
    }
    return { status, redirect, error: "too many redirects" };
  } catch (error) {
    return { status, redirect, error: error instanceof Error ? error.name === "TimeoutError" ? "timeout" : error.message : "request failed" };
  }
}

/** 一覧を作る: 対応表 → sitemap → --path の順に、基準のパスで重ねずに並べる。 */
export async function collectRoutes({ mapping, sitemap, path = [], limit = 200, baselineBase, timeoutMs = 15_000, readText = (file) => readFile(file, "utf8") }) {
  const routes = [], seen = new Set();
  const push = (baseline, candidate, source) => {
    if (routes.length >= limit || seen.has(baseline)) return;
    seen.add(baseline); routes.push({ baseline: validPath(baseline, "baseline path"), candidate: validPath(candidate, "candidate path"), source });
  };
  if (mapping) {
    const value = JSON.parse(await readText(mapping));
    const pages = value?.mapping?.pages ?? value?.pages;
    if (!Array.isArray(pages)) throw new Error("mapping file has no pages");
    for (const page of pages) {
      if (typeof page?.sourceUrl !== "string" || typeof page?.path !== "string") continue;
      const source = new URL(page.sourceUrl);
      push(`${source.pathname}${source.search}`, page.path, "mapping");
    }
  }
  if (sitemap) {
    const queue = [routeUrl(baselineBase, "/sitemap.xml")], visited = new Set();
    while (queue.length && visited.size < 20) {
      const url = queue.shift();
      if (visited.has(url.href)) continue;
      visited.add(url.href);
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) throw new Error(`sitemap HTTP ${response.status}: ${url.pathname}`);
      const xml = await response.text(), index = /<sitemapindex[\s>]/u.test(xml);
      for (const [, loc] of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gu)) {
        const target = new URL(loc.replaceAll("&amp;", "&"));
        if (target.origin !== baselineBase.origin) continue;
        if (index) queue.push(target);
        else { const route = sitePath(target.href, target, baselineBase); if (route?.startsWith("/")) push(route, route, "sitemap"); }
      }
    }
  }
  for (const route of path) push(route, route, "path");
  return routes;
}

async function loadPlaywright(directory) {
  if (directory) return import(pathToFileURL(join(resolve(directory), "index.mjs")).href);
  try { return await import("playwright"); } catch { return null; }
}

/** 2 枚の PNG の画素の差の割合を、ブラウザの canvas で数える。差の画像（PNG）も返す。
 * fold は最初の画面（表示の高さ）だけの割合。全体の割合は、上で少しずれると下が全部違うと数えるため、両方を出す。 */
export async function pixelDifference(page, leftPng, rightPng, foldHeight = 800) {
  return page.evaluate(async ([left, right, fold]) => {
    const bitmap = async (base64) => createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const [a, b] = await Promise.all([bitmap(left), bitmap(right)]);
    const width = Math.max(a.width, b.width), height = Math.max(a.height, b.height);
    const pixels = (image) => { const canvas = new OffscreenCanvas(width, height), context = canvas.getContext("2d"); context.drawImage(image, 0, 0); return context.getImageData(0, 0, width, height).data; };
    const [pa, pb] = [pixels(a), pixels(b)];
    const out = new OffscreenCanvas(width, height), context = out.getContext("2d"), diff = context.createImageData(width, height);
    let different = 0, foldDifferent = 0;
    const foldPixels = width * Math.min(height, fold);
    for (let index = 0; index < pa.length; index += 4) {
      const delta = Math.abs(pa[index] - pb[index]) + Math.abs(pa[index + 1] - pb[index + 1]) + Math.abs(pa[index + 2] - pb[index + 2]) + Math.abs(pa[index + 3] - pb[index + 3]);
      const changed = delta > 48;
      if (changed) { different += 1; if (index / 4 < foldPixels) foldDifferent += 1; }
      diff.data[index] = changed ? 255 : pa[index] * .25 + 191; diff.data[index + 1] = changed ? 0 : pa[index + 1] * .25 + 191;
      diff.data[index + 2] = changed ? 0 : pa[index + 2] * .25 + 191; diff.data[index + 3] = 255;
    }
    context.putImageData(diff, 0, 0);
    const blob = await out.convertToBlob({ type: "image/png" }), bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = ""; for (let index = 0; index < bytes.length; index += 32_768) binary += String.fromCharCode(...bytes.subarray(index, index + 32_768));
    const round = (value) => Math.round(value * 1000) / 1000;
    return { ratio: round(different / (width * height)), foldRatio: round(foldDifferent / foldPixels), png: btoa(binary), width, height };
  }, [leftPng.toString("base64"), rightPng.toString("base64"), foldHeight]);
}

async function capture(context, url, viewport, timeoutMs) {
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const response = await page.goto(url, { waitUntil: "load", timeout: timeoutMs });
    // 遅延読み込みの画像を出すため、下まで送ってから上に戻す。
    await page.evaluate(async () => {
      for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 8000); y += window.innerHeight) { window.scrollTo(0, y); await new Promise((resolve) => setTimeout(resolve, 100)); }
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(500);
    const lcpMs = await page.evaluate(() => new Promise((resolve) => {
      let last = null;
      new PerformanceObserver((list) => { for (const entry of list.getEntries()) last = entry.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
      setTimeout(() => resolve(last === null ? null : Math.round(last)), 200);
    }));
    const height = Math.min(await page.evaluate(() => document.documentElement.scrollHeight), MAX_SCREENSHOT_HEIGHT);
    const png = await page.screenshot({ fullPage: true, clip: { x: 0, y: 0, width: viewport.width, height } });
    return { status: response?.status() ?? null, lcpMs, png };
  } finally { await page.close(); }
}

const slug = (path) => (path.replace(/^\/+|\/+$/gu, "").replace(/[^A-Za-z0-9._-]+/gu, "_") || "index").slice(0, 120);

export async function compareSites(options) {
  const { delayMs = 1000, timeoutMs = 15_000, ignore = [], out, screenshots = false, parse } = options;
  const baselineBase = baseUrl(options.baseline, "--baseline"), candidateBase = baseUrl(options.candidate, "--candidate");
  const routes = await collectRoutes({ ...options, baselineBase, timeoutMs });
  const playwright = screenshots ? await loadPlaywright(options.playwright) : null;
  if (screenshots && !playwright) throw new Error("--screenshots needs Playwright: install it or pass --playwright <dir>");
  const browser = playwright ? await playwright.chromium.launch() : null;
  const context = browser ? await browser.newContext({ deviceScaleFactor: 1 }) : null;
  const scratch = context ? await context.newPage() : null;
  const results = [];
  try {
    for (const route of routes) {
      const baselineUrl = routeUrl(baselineBase, route.baseline), candidateUrl = routeUrl(candidateBase, route.candidate);
      await sleep(delayMs);
      const left = await fetchPage(baselineUrl, { timeoutMs, base: baselineBase });
      const right = await fetchPage(candidateUrl, { timeoutMs, base: candidateBase });
      // status はリダイレクトを追った後の値。リダイレクトの有無と行き先は redirect で比べる。
      const side = (fetched, url, base) => ({ status: fetched.error ? `error: ${fetched.error}` : fetched.finalStatus ?? fetched.status, redirect: fetched.redirect,
        robots: fetched.robots, ...(fetched.html ? { page: extractPage(fetched.html, { pageUrl: fetched.finalUrl ?? url.href, base, parse }) } : {}) });
      const baseline = side(left, baselineUrl, baselineBase), candidate = side(right, candidateUrl, candidateBase);
      const compared = comparePages(baseline, candidate, ignore);
      const result = { baselinePath: route.baseline, candidatePath: route.candidate, source: route.source, status: [baseline.status, candidate.status],
        textDiff: compared.textDiff, differences: compared.differences, score: compared.score,
        ...(compared.jsonLdAdded.length ? { jsonLdAdded: compared.jsonLdAdded } : {}) };
      if (context && left.html && right.html) {
        result.screens = {};
        const directory = join(out, "screens", slug(route.candidate));
        await mkdir(directory, { recursive: true });
        for (const viewport of VIEWPORTS) {
          try {
            await sleep(delayMs);
            const a = await capture(context, baselineUrl.href, viewport, timeoutMs), b = await capture(context, candidateUrl.href, viewport, timeoutMs);
            const diff = await pixelDifference(scratch, a.png, b.png, viewport.height);
            await Promise.all([writeFile(join(directory, `${viewport.name}-baseline.png`), a.png), writeFile(join(directory, `${viewport.name}-candidate.png`), b.png),
              writeFile(join(directory, `${viewport.name}-diff.png`), Buffer.from(diff.png, "base64"))]);
            result.screens[viewport.name] = { pixelDiff: diff.ratio, firstViewDiff: diff.foldRatio, lcpMs: [a.lcpMs, b.lcpMs] };
          } catch (error) { result.screens[viewport.name] = { error: error instanceof Error ? error.message.split("\n")[0] : "capture failed" }; }
        }
        const pixel = Math.max(0, ...Object.values(result.screens).map((screen) => screen.pixelDiff ?? 0));
        if (pixel > 0) result.differences.push({ kind: "pixels", ratio: pixel });
        if (!ignore.includes("pixels")) result.score = Math.round((result.score + pixel * WEIGHTS.pixels) * 10) / 10;
      }
      results.push(result);
    }
  } finally { await browser?.close(); }
  results.sort((left, right) => right.score - left.score || left.candidatePath.localeCompare(right.candidatePath));
  const kinds = {};
  for (const result of results) for (const { kind } of result.differences) if (!ignore.includes(kind)) kinds[kind] = (kinds[kind] ?? 0) + 1;
  return { schemaVersion: 1, comparedAt: new Date().toISOString(), routeCount: results.length, ignored: ignore, screenshots: !!context,
    summary: { differingRoutes: results.filter(({ score }) => score > 0).length, kinds: Object.fromEntries(Object.entries(kinds).sort(([, a], [, b]) => b - a)) },
    results };
}

const percent = (value) => value === null || value === undefined ? "-" : `${Math.round(value * 1000) / 10}%`;

export function markdownReport(report, top = 30) {
  const lines = [`# サイト比較（${report.routeCount} URL）`, "", `差のある URL: ${report.summary.differingRoutes} 件${report.ignored.length ? `（除外: ${report.ignored.join("・")}）` : ""}`, "",
    "| 差の種類 | URL 数 |", "| --- | --- |", ...Object.entries(report.summary.kinds).map(([kind, count]) => `| ${kind} | ${count} |`), "",
    `## 差の大きい順（上位 ${Math.min(top, report.results.length)}）`, "",
    "| 点 | パス（比べる側） | status | 本文の差 | 画素の差 PC / スマホ（最初の画面） | 差の種類 |", "| --- | --- | --- | --- | --- | --- |"];
  for (const result of report.results.slice(0, top)) {
    const kinds = result.differences.map(({ kind }) => kind).join(", ") || "-";
    const screen = (name) => `${percent(result.screens[name]?.pixelDiff)}（${percent(result.screens[name]?.firstViewDiff)}）`;
    const screens = result.screens ? `${screen("pc")} / ${screen("mobile")}` : "-";
    lines.push(`| ${result.score} | \`${result.candidatePath}\` | ${result.status.join(" → ")} | ${percent(result.textDiff)} | ${screens} | ${kinds} |`);
  }
  return `${lines.join("\n")}\n`;
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) { process.stdout.write(`${usage}\n`); return; }
    const { JSDOM } = await import("jsdom");
    const report = await compareSites({ ...options, parse: (html) => new JSDOM(html).window.document });
    const markdown = markdownReport(report);
    if (options.out) {
      await mkdir(options.out, { recursive: true });
      await writeFile(join(options.out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
      await writeFile(join(options.out, "report.md"), markdown);
    }
    process.stdout.write(markdown);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "comparison failed"}\n${usage}\n`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
