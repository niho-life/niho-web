import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { baseUrl, compareSites, comparePages, extractPage, imageSource, markdownReport, normalizeRobots, parseArgs, sitePath, textDifference } from "../scripts/compare-sites.mjs";

const parse = (html) => new JSDOM(html).window.document;
const page = ({ origin, prefix = "", path = "/", title = "Home", description = "家のような場所", canonical, hreflang = [], types = ["Organization"], body = "", images = 2, robots }) => `<!doctype html><html><head>
<title>${title}</title><meta name="description" content="${description}">${robots ? `<meta name="robots" content="${robots}">` : ""}
<link rel="canonical" href="${canonical ?? `${origin}${prefix}${path}`}">
${hreflang.map(([lang, href]) => `<link rel="alternate" hreflang="${lang}" href="${origin}${prefix}${href}">`).join("")}
<meta property="og:title" content="${title}"><meta property="og:url" content="${origin}${prefix}${path}">
<script type="application/ld+json">${JSON.stringify(types.map((type) => ({ "@context": "https://schema.org", "@type": type })))}</script>
</head><body><header><img src="/logo.png" width="24" height="24" alt=""></header><main><h1>${title}</h1><p>${body || "鎌倉駅から歩いて2分のシェアリビングです。"}</p>
${Array.from({ length: images }, (_, index) => `<img src="/photo-${index}.jpg" alt="">`).join("")}<script>ignored()</script></main></body></html>`;

test("the same page under two different bases has no differences", () => {
  const baselineBase = baseUrl("https://old.example.test", "--baseline"), candidateBase = baseUrl("https://new.example.test/s/demo/", "--candidate");
  const extract = (html, base, path) => extractPage(html, { pageUrl: new URL(path.slice(1), base).href, base, parse });
  const a = extract(page({ origin: "https://old.example.test", path: "/about", hreflang: [["en", "/en/about"]] }), baselineBase, "/about");
  const b = extract(page({ origin: "https://new.example.test", prefix: "/s/demo", path: "/about", hreflang: [["en", "/en/about"]] }), candidateBase, "/about");
  assert.equal(a.canonical, "/about");
  assert.deepEqual(a.hreflang, ["en /en/about"]);
  assert.equal(a.images, 2, "icons under 32px are not counted");
  assert.ok(!a.text.includes("ignored()"), "scripts are not part of the text");
  const compared = comparePages({ status: 200, page: a }, { status: 200, page: b });
  assert.deepEqual(compared.differences, []);
  assert.equal(compared.score, 0);
});

test("differences in SEO head, structured data, text and images are detected and scored", () => {
  const base = baseUrl("https://old.example.test", "--baseline");
  const extract = (html) => extractPage(html, { pageUrl: "https://old.example.test/news", base, parse });
  const a = extract(page({ origin: "https://old.example.test", path: "/news", hreflang: [["en", "/en/news"]], types: ["Organization", "BreadcrumbList"] }));
  const b = extract(page({ origin: "https://old.example.test", path: "/news", title: "News", canonical: "https://other.example.test/news",
    types: ["Organization"], body: "鎌倉駅から歩いて2分のシェアリビングです。新しいお知らせがあります。", images: 5, robots: "noindex, nofollow" }));
  const { differences, score, textDiff } = comparePages({ status: 200, page: a }, { status: 200, page: b, robots: "noindex" });
  const kinds = differences.map(({ kind }) => kind).sort();
  assert.deepEqual(kinds, ["canonical", "hreflang", "images", "jsonLd", "og:title", "robots", "text", "title"].sort());
  assert.ok(textDiff > 0 && textDiff < 1);
  assert.ok(score > 40);
  const ignored = comparePages({ status: 200, page: a }, { status: 200, page: b, robots: "noindex" }, ["robots", "text"]);
  assert.ok(ignored.score < score, "ignored kinds do not count");
  assert.equal(differences.find(({ kind }) => kind === "canonical").candidate, "https://other.example.test/news");
  assert.deepEqual(differences.find(({ kind }) => kind === "jsonLd"),
    { kind: "jsonLd", baseline: ["BreadcrumbList", "Organization"], candidate: ["Organization"] });
});

test("text difference is 0 for equal text and grows with the change", () => {
  assert.equal(textDifference("同じ本文", "同じ本文"), 0);
  assert.equal(textDifference("", "本文"), 1);
  assert.ok(textDifference("鎌倉のシェアリビング", "鎌倉のシェアオフィス") < textDifference("鎌倉のシェアリビング", "まったく違う"));
  assert.equal(sitePath("https://x.test/s/demo", "https://x.test/s/demo/", baseUrl("https://x.test/s/demo/", "c")), "/");
});

test("robots words and resized image URLs are compared by meaning", () => {
  assert.equal(normalizeRobots("all"), normalizeRobots("index, follow"));
  assert.equal(normalizeRobots("noindex", "NOFOLLOW"), normalizeRobots("none"));
  assert.equal(normalizeRobots(null, ""), null);
  assert.equal(imageSource("https://media.test/cdn-cgi/image/width=1200,format=auto/studio/a.jpg"), imageSource("https://media.test/cdn-cgi/image/width=auto,format=auto/studio/a.jpg"));
  assert.equal(imageSource("https://media.test/studio/a.jpg"), "https://media.test/studio/a.jpg");
});

test("arguments need two bases, a route source and an output for screenshots", () => {
  assert.throws(() => parseArgs(["--baseline", "https://a.test"]), /--baseline and --candidate/u);
  assert.throws(() => parseArgs(["--baseline", "https://a.test", "--candidate", "https://b.test"]), /--mapping, --sitemap or --path/u);
  assert.throws(() => parseArgs(["--baseline", "https://a.test", "--candidate", "https://b.test", "--path", "/", "--screenshots"]), /--out/u);
  assert.throws(() => parseArgs(["--baseline", "https://a.test", "--candidate", "https://b.test", "--path", "/", "--ignore", "nope"]), /unknown --ignore/u);
  assert.throws(() => baseUrl("http://example.test", "--baseline"), /HTTPS/u);
  assert.deepEqual(parseArgs(["--baseline", "https://a.test", "--candidate", "http://localhost:1/s/x/", "--sitemap", "--ignore", "robots", "--delay-ms", "0"]).ignore, ["robots"]);
});

async function serve(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://localhost:${server.address().port}` };
}

test("compareSites reads the baseline sitemap, follows redirects and ranks the most different pages first", async (t) => {
  let baselineRequests = 0;
  const baseline = await serve((request, response) => {
    baselineRequests += 1;
    const origin = `http://localhost:${baseline.server.address().port}`;
    if (request.url === "/sitemap.xml") {
      response.writeHead(200, { "Content-Type": "application/xml" });
      response.end(`<urlset>${["/", "/about", "/old", "/gone", "/feed"].map((path) => `<url><loc>${origin}${path}</loc></url>`).join("")}</urlset>`);
      return;
    }
    if (request.url === "/old") { response.writeHead(301, { Location: "/about" }); response.end(); return; }
    if (request.url === "/feed") { response.writeHead(200, { "Content-Type": "application/rss+xml" }); response.end("<rss/>"); return; }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(page({ origin, path: request.url, title: request.url === "/about" ? "About" : "Home" }));
  });
  const candidate = await serve((request, response) => {
    const origin = `http://localhost:${candidate.server.address().port}`, path = request.url.replace(/^\/s\/demo/u, "") || "/";
    if (path === "/gone") { response.writeHead(404, { "Content-Type": "text/html" }); response.end("<p>missing</p>"); return; }
    if (path === "/old") { response.writeHead(301, { Location: "/s/demo/about" }); response.end(); return; }
    if (path === "/feed") { response.writeHead(200, { "Content-Type": "application/rss+xml" }); response.end("<rss/>"); return; }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex, nofollow" });
    response.end(page({ origin, prefix: "/s/demo", path, title: path === "/about" ? "About us" : "Home", types: ["Organization", "WebPage"] }));
  });
  t.after(() => { baseline.server.close(); candidate.server.close(); });
  const report = await compareSites({ baseline: `${baseline.origin}/`, candidate: `${candidate.origin}/s/demo/`, sitemap: true, delayMs: 0, parse });
  assert.equal(report.routeCount, 5);
  assert.equal(report.results[0].candidatePath, "/gone", "a missing page ranks first");
  assert.deepEqual(report.results[0].status, [200, 404]);
  const byPath = Object.fromEntries(report.results.map((result) => [result.candidatePath, result]));
  assert.deepEqual(byPath["/old"].differences.filter(({ kind }) => kind === "redirect" || kind === "status"), [], "both redirect to the same relative target");
  assert.deepEqual(byPath["/about"].differences.map(({ kind }) => kind).sort(), ["og:title", "robots", "text", "title"].sort());
  assert.deepEqual(byPath["/about"].jsonLdAdded, ["WebPage"]);
  assert.deepEqual(byPath["/feed"].differences, [], "non-HTML responses compare by status only");
  assert.equal(report.summary.kinds.robots, 3, "/, /about and /old (after its redirect) carry noindex");
  const ignored = await compareSites({ baseline: `${baseline.origin}/`, candidate: `${candidate.origin}/s/demo/`, path: ["/"], delayMs: 0, ignore: ["robots"], parse });
  assert.equal(ignored.results[0].score, 0);
  assert.equal(ignored.summary.differingRoutes, 0);
  assert.match(markdownReport(report), /\| `\/gone` \| 200 → 404 \|/u);
  assert.ok(baselineRequests >= 7);
});
