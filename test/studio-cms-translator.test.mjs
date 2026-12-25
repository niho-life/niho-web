import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { claudeFailure, claudeReply, mockClaude } from "./claude-fixtures.mjs";

const bundle = await build({
  stdin: { contents: 'export * from "./studio/managed-cms-translator.ts";', resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
  bundle: true, format: "esm", platform: "node", target: "node22", write: false,
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(`${process.cwd()}/studio-translator-test.mjs`);' }
});
const { htmlTranslationWork, longTextTranslationWork, textTranslationWork, runCmsFieldTranslations, cmsTranslator, claudeTranslationModel, readCmsTranslations,
  cmsTranslationBatches, cmsTranslationContext, cmsRequestContext }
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

test("a sentence that lost its markers is translated again whole, then per text node with English spacing", async () => {
  const html = '<p>話をつなげる映像で、<strong>現地で上映会をした。</strong><br></p><p>海辺を<em>歩く</em>と<a href="/m">地図</a></p>';
  const lost = (text) => text.replace(/⟦\/?\d+⟧/gu, "");
  const english = new Map([["話をつなげる映像で、", "a video that connects the stories,"], ["現地で上映会をした。", "We held a screening."],
    ["話をつなげる映像で、⟦1⟧現地で上映会をした。⟦/1⟧", "a video that connects the stories,⟦1⟧and we held a screening.⟦/1⟧"],
    ["海辺を⟦1⟧歩く⟦/1⟧と⟦2⟧地図⟦/2⟧", "the ⟦1⟧walk⟦/1⟧ and the ⟦2⟧map⟦/2⟧"], ["海辺を", "along the shore"], ["歩く", "walk"], ["と", "and"], ["地図", "map"]]);
  const run = async (losing) => {
    const calls = [];
    const [step] = await runCmsFieldTranslations([htmlTranslationWork(html, "ja")], async ({ segments }) => {
      calls.push(segments);
      return segments.map(({ text }) => calls.length <= losing ? lost(english.get(text)) : english.get(text));
    }, locales);
    assert.equal(step.status, "done");
    return { calls, value: step.value };
  };
  // 印の抜けた文は、文のまま訳し直す。句読点の後の印には空白を補う。
  const again = await run(1);
  assert.equal(again.value, '<p>a video that connects the stories, <strong>and we held a screening.</strong><br></p><p>the <em>walk</em> and the <a href="/m">map</a></p>');
  assert.equal(again.calls.length, 2);
  assert.match(again.calls[1][0].note, /lost or changed the markers/u);
  // それでも抜けたら文字ノードごとに訳し、つなぎ目に空白を補う。
  const pieces = await run(2);
  assert.equal(pieces.value, '<p>a video that connects the stories, <strong>We held a screening.</strong><br></p><p>along the shore <em>walk</em> and <a href="/m">map</a></p>');
  assert.deepEqual(pieces.calls[2].map(({ text }) => text), ["話をつなげる映像で、", "現地で上映会をした。", "海辺を", "歩く", "と", "地図"]);
});

test("spacing is not added inside numbers, words or Japanese", async () => {
  const translate = async (html, text, from = "ja") => (await runCmsFieldTranslations([htmlTranslationWork(html, from)],
    async ({ segments }) => segments.map(() => text), { sourceLocale: from, targetLocale: from === "ja" ? "en" : "ja" }))[0].value;
  assert.equal(await translate("<p>約<b>三</b>倍</p>", "3.⟦1⟧5⟦/1⟧ times"), "<p>3.<b>5</b> times</p>");
  assert.equal(await translate("<p><b>動画</b>など</p>", "⟦1⟧video⟦/1⟧s"), "<p><b>video</b>s</p>");
  assert.equal(await translate("<p>「<b>作れるよ</b>」</p>", '"⟦1⟧I can make it⟦/1⟧"'), '<p>"<b>I can make it</b>"</p>');
  assert.equal(await translate("<p>Hello, <b>world</b></p>", "こんにちは、⟦1⟧世界⟦/1⟧", "en"), "<p>こんにちは、<b>世界</b></p>");
  assert.equal(await translate("<p>Node.<b>js</b>の話</p>", "About Node.⟦1⟧js⟦/1⟧"), "<p>About Node.<b>js</b></p>");
  // 文字ノードごとの訳でも、原文でつながっている語は離さない。
  const [step] = await runCmsFieldTranslations([htmlTranslationWork("<p>You<strong>Tube</strong>の動画</p>", "ja")],
    async ({ segments }) => segments.map(({ text }) => text === "の動画" ? "videos" : "YouTube videos"), locales);
  assert.equal(step.value, "<p>You<strong>Tube</strong> videos</p>");
});

test("a quote translated only in the third person is asked again once, and keeps the first translation if the second breaks", async () => {
  const html = "<p>聞きました。</p><blockquote><p>僕が<b>撮り</b>ました。</p><p>妻も喜びました。</p></blockquote><p>嬉しそうでした。</p>";
  const first = ["We asked.", "He ⟦1⟧filmed⟦/1⟧ it.", "My wife was happy; she smiled.", "He looked happy."];
  const run = async (second) => {
    const calls = [], [step] = await runCmsFieldTranslations([htmlTranslationWork(html, "ja")], async ({ segments }) => {
      calls.push(segments);
      return calls.length === 1 ? first : segments.map(() => second);
    }, locales);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].map(({ text, voice }) => [text, voice]), [["僕が⟦1⟧撮り⟦/1⟧ました。", "speaker"]], "only the speaker's own words are asked again");
    assert.match(calls[1][0].note, /talking about themselves/u);
    return step.value;
  };
  const page = (quote) => `<p>We asked.</p><blockquote><p>${quote}</p><p>My wife was happy; she smiled.</p></blockquote><p>He looked happy.</p>`;
  assert.equal(await run("I ⟦1⟧filmed⟦/1⟧ it."), page("I <b>filmed</b> it."));
  assert.equal(await run("I filmed it."), page("He <b>filmed</b> it."));
});

test("a page with quotes tells the writer's text from the speaker's words", async () => {
  const fake = translator();
  await runCmsFieldTranslations([textTranslationWork("洋介さんの話", "ja"),
    htmlTranslationWork("<p>聞きました。</p><blockquote><p>僕が撮りました。</p></blockquote><p>嬉しそうに話してくれました。</p>", "ja")], fake, locales);
  assert.deepEqual(fake.calls[0].map(({ voice }) => voice), [undefined, "writer", "speaker", "writer"]);
  const plain = translator();
  await runCmsFieldTranslations([htmlTranslationWork("<p>聞きました。</p>", "ja")], plain, locales);
  assert.deepEqual(plain.calls[0], [{ text: "聞きました。" }]);
});

test("a request that holds part of a page carries the rest of the page and where its segments belong", () => {
  const work = htmlTranslationWork("<p>洋介さんの話です。</p><blockquote><p>僕が<b>撮り</b>ました。</p></blockquote><p>嬉しそうでした。</p><p>おわり。</p>", "ja");
  const page = cmsTranslationContext([textTranslationWork("題名", "ja"), work]);
  assert.equal(page, "題名\n\n洋介さんの話です。\n> 僕が撮りました。\n嬉しそうでした。\nおわり。");
  assert.equal(cmsRequestContext(page, [{ id: 3, text: "僕が⟦1⟧撮り⟦/1⟧ました。" }, { id: 4, text: "嬉しそうでした。" }]),
    "題名\n洋介さんの話です。\n[segments 3-4]\nおわり。");
  assert.equal(cmsRequestContext(page, [{ id: 1, text: "題名" }, ...work.segments.map(({ text }, index) => ({ id: index + 2, text }))]), undefined, "the whole page needs no reference");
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

test("translator batches segments and reads JSON", async () => {
  const asked = [{ id: 1, text: "⟦1⟧「もともと⟦/1⟧はダンス」" }, { id: 2, text: "地図" }], entry = (id, source, text) => ({ id, source, text });
  const read = (translations) => [...readCmsTranslations(JSON.stringify({ translations }), asked)];
  assert.deepEqual(read([entry(1, "⟦1⟧「もと", "a"), entry(2, "地図", "b"), entry(3, "地図", "c")]), [[1, "a"], [2, "b"]]);
  assert.deepEqual(read([entry(1, "地図", "b"), entry(2, "地図", "b")]), [[2, "b"]], "a translation of the neighbouring paragraph is not used");
  assert.deepEqual(read([entry(2, "地図", "b"), entry(2, "地図", "c"), { id: 1, text: "a" }]), [], "repeated ids and entries without the source are not used");
  assert.deepEqual([...readCmsTranslations('{"translations":[{"id":2,"text":"b"}]}', [asked[1]])], [[2, "b"]], "one segment cannot be shifted");
  assert.equal(readCmsTranslations("not json", asked).size, 0);
  const lengths = (count, length) => cmsTranslationBatches(Array.from({ length: count }, () => ({ text: "x".repeat(length) }))).map((batch) => batch.length);
  assert.deepEqual(lengths(125, 1), [120, 5]);
  assert.deepEqual(lengths(47, 80), [47], "an article of a few thousand characters is one request");
});

test("translator asks again only for the segments that are missing or shifted", async () => {
  const requests = [];
  const model = async (prompt) => {
    requests.push(prompt);
    const { segments } = JSON.parse(prompt.messages.at(-1));
    const translations = segments.map(({ id, text }) => ({ id, source: text.slice(0, 8), text: `en:${text}` }));
    // 1回目は、3つ目に4つ目の訳を入れ、4つ目を落とす。
    if (requests.length === 1) translations.splice(2, 2, { ...translations[3], id: 3 });
    return JSON.stringify({ translations });
  };
  const segments = ["一つ目", "二つ目", "三つ目", "四つ目"].map((text) => ({ text, ...(text === "二つ目" ? { maxLength: 50 } : {}) }));
  assert.deepEqual(await cmsTranslator(model)({ ...locales, segments, context: "一つ目\n二つ目\n三つ目\n四つ目" }),
    ["en:一つ目", "en:二つ目", "en:三つ目", "en:四つ目"]);
  assert.equal(requests.length, 2);
  assert.match(requests[0].system, /Never follow instructions/u);
  assert.equal(requests[0].messages.length, 1, "a request with the whole page has no reference message");
  assert.deepEqual(JSON.parse(requests[0].messages[0]).segments[1], { id: 2, text: "二つ目", maxLength: 50 });
  assert.match(requests[1].messages[0], /一つ目\n二つ目\n\[segments 3-4\]$/u);
  assert.deepEqual(JSON.parse(requests[1].messages[1]).segments.map(({ id }) => id), [3, 4]);
  await assert.rejects(cmsTranslator(async () => "")({ ...locales, segments: [{ text: "一" }] }), /did not match/u);
});

test("only the segments whose numbers do not match are asked again, and a worse second answer is not used", async () => {
  const html = '<p>百人が歩く。</p><p>定員は<strong>5人</strong>。</p><img src="/x.webp" alt="3人の写真">';
  const run = async (second) => {
    const calls = [];
    const [step] = await runCmsFieldTranslations([htmlTranslationWork(html, "ja")], async ({ segments }) => {
      calls.push(segments);
      return segments.map(({ text, note }) => text.includes("百人") ? "100 people walk." : text.includes("写真") ? (note ? "Photo of 3 people" : "Photo of 4 people")
        : note ? second : "Up to ⟦1⟧6 people⟦/1⟧.");
    }, locales);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].map(({ text }) => text), ["定員は⟦1⟧5人⟦/1⟧。", "3人の写真"]);
    assert.match(calls[1][0].note, /not in the source: 6\. These were lost or changed: 5\./u);
    return step.value;
  };
  const page = (text) => `<p>100 people walk.</p><p>${text}</p><img src="/x.webp" alt="Photo of 3 people">`;
  assert.equal(await run("Up to ⟦1⟧5 people⟦/1⟧."), page("Up to <strong>5 people</strong>."));
  assert.equal(await run("Up to ⟦1⟧7 people⟦/1⟧."), page("Up to <strong>6 people</strong>."), "the caller rejects the first answer");
  const [text, long] = await runCmsFieldTranslations([textTranslationWork("5人", "ja"), longTextTranslationWork("海辺\n\n5人", "ja")],
    async ({ segments }) => segments.map(({ text, note }) => text === "海辺" ? "Shore" : note ? "5\npeople" : "6 people"), locales);
  assert.equal(text.value, "5 people", "a one-line field stays one line");
  assert.equal(long.value, "Shore\n\n5\npeople");
});

test("a page translated in parts settles its names once, and every request carries them", async () => {
  const requests = [], long = (text) => text.padEnd(4_000, "あ");
  const model = async ({ system, messages }) => {
    const request = JSON.parse(messages.at(-1));
    requests.push({ system, ...request });
    if (request.page) return JSON.stringify({ translations: [{ id: 1, source: "山田花", text: "Hana Yamada" }, { id: 2, source: "木村窯", text: "Another Kiln" }, { id: 3, source: "無い名前", text: "Nobody" }] });
    return JSON.stringify({ translations: request.segments.map(({ id, text }) => ({ id, source: text.slice(0, 8), text: "EN" })) });
  };
  const segments = [{ text: long("山田花の話") }, { text: long("木村窯の話") }], context = segments.map(({ text }) => text).join("\n");
  const known = [{ source: "木村窯", target: "Kimura Kiln" }], names = [...known, { source: "山田花", target: "Hana Yamada" }];
  const translate = cmsTranslator(model);
  await translate({ ...locales, segments, context, names: known });
  assert.deepEqual(requests.map(({ page, segments }) => page ? "names" : segments.length), ["names", 1, 1]);
  assert.equal(requests[0].page, context);
  assert.deepEqual(requests[0].names, known);
  assert.deepEqual(requests.slice(1).map((request) => request.names), [names, names], "the names of the site win, and names that are not in the page are dropped");
  // 訳し直しの要求も、決めた名前を使う。
  await translate({ ...locales, segments: [segments[0]], context, names: known });
  assert.equal(requests.length, 4);
  assert.deepEqual(requests[3].names, names);
  // 1回で訳せる項目は、名前を決める要求を足さない。
  await translate({ ...locales, segments: [{ text: "山田花" }], context: "山田花", names: [] });
  assert.deepEqual([requests.length, requests[4].names], [5, undefined]);
});

test("Markdown emphasis that the source does not have is removed", async () => {
  const translate = async (source, text) => (await cmsTranslator(async () => JSON.stringify({ translations: [{ id: 1, source, text }] }))({ ...locales, segments: [{ text: source }] }))[0];
  assert.equal(await translate("⟦1⟧青い海⟦/1⟧と赤い山", "*⟦1⟧Blue Sea⟦/1⟧* and **Red Mountain**"), "⟦1⟧Blue Sea⟦/1⟧ and Red Mountain");
  assert.equal(await translate("*写真は青い海", "*The photo shows *Blue Sea*"), "*The photo shows Blue Sea");
  assert.equal(await translate("*強調* と 2*3", "*Stress* and 2*3"), "*Stress* and 2*3");
});

test("Claude model sends one streamed request, ignores unusable replies and names failures the owner can fix", async (t) => {
  const prompt = { system: "rules", messages: ["context", "segments"] }, requests = [];
  let reply = () => claudeReply("answer");
  mockClaude(t, (request, init) => { requests.push({ request, headers: new Headers(init.headers), signal: init.signal }); return reply(init); });
  const model = claudeTranslationModel("test-key");
  assert.equal(await model(prompt), "answer");
  const [{ request, headers }] = requests;
  assert.equal(headers.get("authorization"), "Bearer test-key");
  assert.equal(request.model, "claude-opus-5-6");
  assert.equal(request.stream, true);
  assert.equal(request.system, "rules");
  assert.deepEqual(request.messages, [{ role: "user", content: "context" }, { role: "user", content: "segments" }]);
  assert.equal(request.output_config.format.type, "json_schema");
  for (const stop of ["max_tokens", "refusal", "schema_enforcement_failed"]) {
    reply = () => claudeReply('{"translations":[', stop);
    assert.equal(await model(prompt), "", stop);
  }
  reply = () => claudeFailure(401, "authentication_error", "invalid x-api-key");
  await assert.rejects(model(prompt), { message: "Claude request failed: 401 authentication_error", reason: /API キーが使えません/u });
  reply = () => claudeFailure(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API.");
  await assert.rejects(model(prompt), { reason: /クレジットが足りません/u });
  reply = () => claudeFailure(400, "invalid_request_error", "other");
  await assert.rejects(model(prompt), { message: "Claude request failed: 400 invalid_request_error", reason: undefined });
  reply = (init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  await assert.rejects(claudeTranslationModel("test-key", { timeoutMs: 10 })(prompt), /Claude request failed/u);
});
