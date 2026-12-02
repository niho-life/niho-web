import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

// Studio 内サイトの CMS の英語の画面で、日本語の本文を見せる前の無害化（studioHtmlForDisplay）。
// Studio の本文の許可リストで表・線を残し、埋め込みは管理画面で外のページを読み込まない札にする（#708）。値はすべて架空。
const bundleDirectory = mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../node_modules/.tmp-studio-cms-translation-"));
after(() => rmSync(bundleDirectory, { recursive: true, force: true }));
const bundle = path.join(bundleDirectory, "translation.mjs");
await build({
  entryPoints: [fileURLToPath(new URL("../studio/managed-cms-localization-workspace.tsx", import.meta.url))],
  bundle: true, external: ["react", "react/jsx-runtime", "react-dom", "react-dom/client", "@tiptap/*", "prosemirror-*"], format: "esm", platform: "node", target: "node22",
  outfile: bundle, logLevel: "silent", define: { "process.env.NODE_ENV": '"production"' }
});
const dom = new JSDOM("<!doctype html><html><body></body></html>");
globalThis.DOMParser = dom.window.DOMParser;
const { studioHtmlForDisplay } = await import(pathToFileURL(bundle).href);

test("英語の画面の日本語の本文は、表と線を残し、埋め込みは札にして、スクリプトを消す（#708）", () => {
  const html = '<h2>見出し</h2><table><tbody><tr><td>料金</td></tr></tbody></table><hr>'
    + '<div data-type="embed_code"><iframe src="https://www.youtube-nocookie.com/embed/demo"></iframe></div>'
    + '<iframe src="https://maps.example.test/embed"></iframe><script>alert(1)</script><img src="/images/a.jpg" alt="">';
  const shown = studioHtmlForDisplay(html);
  assert.match(shown, /<h2>見出し<\/h2>/u);
  assert.match(shown, /<table>.*<td>料金<\/td>/u, "tables stay");
  assert.match(shown, /<hr>/u);
  assert.doesNotMatch(shown, /<iframe|<script/u, "no frame or script is loaded in the admin screen");
  assert.match(shown, /［埋め込み: www\.youtube-nocookie\.com］/u);
  assert.match(shown, /［埋め込み: maps\.example\.test］/u);
  assert.match(shown, /<img src="\/images\/a\.jpg"/u, "same-site images stay");
  assert.equal(studioHtmlForDisplay("<p>ふつうの本文</p>"), "<p>ふつうの本文</p>");
});
