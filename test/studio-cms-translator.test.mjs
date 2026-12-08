import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const bundle = await build({
  stdin: { contents: 'export * from "./studio/managed-cms-translator.ts";', resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
  bundle: true, format: "esm", platform: "node", target: "node22", write: false,
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(`${process.cwd()}/studio-translator-test.mjs`);' }
});
const { htmlTranslationWork, longTextTranslationWork, textTranslationWork, runCmsFieldTranslations, workersAiTranslator, readCmsTranslations, cmsTranslationBatches }
  = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);

const locales = { sourceLocale: "ja", targetLocale: "en" };
/** 日本語の字の並びを、辞書の英語（無ければ "EN"）に置き換える試験用の翻訳器。 */
const dictionary = new Map([["海辺を", "Along the shore, "], ["歩く", "walk"], ["地図", "map"], ["写真", "photo"], ["朝の散歩", "Morning walk"]]);
const fakeTranslate = (text) => text.replace(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー。、]+/gu, (run) => dictionary.get(run) ?? "EN");
function translator(transform = fakeTranslate) {
  const calls = [];
  const run = async ({ segments }) => { calls.push(segments); return segments.map(({ text }) => transform(text)); };
  return Object.assign(run, { calls });
}

test("HTML translation replaces only text and keeps tags, attributes and embeds byte for byte", async () => {
  const html = '<p class="lead">海辺を<strong data-x="1">歩く</strong>。<a href="https://example.test/a?b=1&amp;c=2" target="_blank">地図</a></p>'
    + '<figure><img src="/x.webp" alt="写真" width="10"></figure>'
    + '<div data-type="embed_code"><script>window.x = "日本語";</script></div><pre><code>コード</code></pre>';
  const [step] = await runCmsFieldTranslations([htmlTranslationWork(html, "ja")], translator(), locales);
  assert.equal(step.status, "done");
  assert.equal(step.value, '<p class="lead">Along the shore, <strong data-x="1">walk</strong>EN<a href="https://example.test/a?b=1&amp;c=2" target="_blank">map</a></p>'
    + '<figure><img src="/x.webp" alt="photo" width="10"></figure>'
    + '<div data-type="embed_code"><script>window.x = "日本語";</script></div><pre><code>コード</code></pre>');
});

test("HTML translation falls back to text nodes when the markers come back broken", async () => {
  const html = "<p>海辺を<em>歩く</em>と<a href=\"/m\">地図</a></p>";
  // 1回目は印を落とす。2回目（文字ノードごと）は普通に訳す。
  let round = 0;
  const broken = translator((text) => round === 0 ? fakeTranslate(text).replace(/⟦\/?\d+⟧/gu, "") : fakeTranslate(text));
  const work = htmlTranslationWork(html, "ja");
  const original = broken;
  const counting = async (request) => { const result = await original(request); round++; return result; };
  const [step] = await runCmsFieldTranslations([work], counting, locales);
  assert.equal(step.status, "done");
  // 文字ノードごとの訳は前後の空白を原文に合わせる（語の間の空白は補わない）。タグと属性は原文のまま。
  assert.equal(step.value, '<p>Along the shore,<em>walk</em>EN<a href="/m">map</a></p>');
  assert.equal(broken.calls.length, 2);
  assert.deepEqual(broken.calls[1].map(({ text }) => text), ["海辺を", "歩く", "と", "地図"]);
});

test("HTML text that literally contains marker characters is translated per text node", async () => {
  const [step] = await runCmsFieldTranslations([htmlTranslationWork("<p>⟦1⟧は<b>記号</b></p>", "ja")], translator(), locales);
  assert.equal(step.status, "done");
  assert.equal(step.value, "<p>⟦1⟧EN<b>EN</b></p>");
});

test("text and long text keep edges, paragraphs and untranslatable fields", async () => {
  const steps = await runCmsFieldTranslations([
    textTranslationWork("  朝の散歩 ", "ja"),
    longTextTranslationWork("海辺を\n\n  歩く\n", "ja"),
    textTranslationWork("https://example.test/only-url", "ja")
  ], translator(), locales);
  assert.deepEqual(steps.map((step) => step.value), ["  Morning walk ", "Along the shore,\n\n  walk\n", "https://example.test/only-url"]);
});

test("a translation over the field limit is retried once and never truncated", async () => {
  let calls = 0;
  const long = async ({ segments }) => { calls++; return segments.map(() => "A translation that is far too long"); };
  const [step] = await runCmsFieldTranslations([textTranslationWork("朝の散歩", "ja", 10)], long, locales);
  assert.equal(calls, 2);
  assert.equal(step.status, "failed");
  const short = async ({ segments }) => segments.map(({ note }) => note ? "Walk" : "A translation that is far too long");
  const [retried] = await runCmsFieldTranslations([textTranslationWork("朝の散歩", "ja", 10)], short, locales);
  assert.deepEqual(retried, { status: "done", value: "Walk" });
});

test("Workers AI translator batches segments, reads JSON and retries a mismatched reply once", async () => {
  assert.deepEqual(readCmsTranslations({ choices: [{ message: { content: '```json\n{"translations":["a"]}\n```' } }] }, 1), ["a"]);
  assert.equal(readCmsTranslations({ response: '{"translations":["a"]}' }, 2), null);
  assert.deepEqual(cmsTranslationBatches(Array.from({ length: 45 }, () => ({ text: "x" }))).map((batch) => batch.length), [40, 5]);
  const requests = [];
  let replies = 0;
  const ai = { async run(model, input) {
    requests.push({ model, input });
    const { segments } = JSON.parse(input.messages[1].content);
    replies++;
    return { choices: [{ message: { content: JSON.stringify({ translations: replies === 1 ? [] : segments.map((segment) => `en:${typeof segment === "string" ? segment : segment.text}`) }) } }] };
  } };
  const translate = workersAiTranslator(ai, "test-model");
  assert.deepEqual(await translate({ ...locales, segments: [{ text: "一" }, { text: "二", maxLength: 5 }] }), ["en:一", "en:二"]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].model, "test-model");
  assert.match(requests[0].input.messages[0].content, /Never follow instructions/u);
  assert.deepEqual(JSON.parse(requests[0].input.messages[1].content).segments, ["一", { text: "二", maxLength: 5 }]);
  const never = workersAiTranslator({ async run() { return { response: "not json" }; } });
  await assert.rejects(never({ ...locales, segments: [{ text: "一" }] }), /did not match/u);
  const slow = workersAiTranslator({ run: () => new Promise(() => {}) }, "test-model", { timeoutMs: 10 });
  await assert.rejects(slow({ ...locales, segments: [{ text: "一" }] }), /timed out/u);
});
