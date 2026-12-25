import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acceptTranslationResult, adoptTranslationCandidate, collectLocalizationUnits, createLocalizationOverlay, editLocalizedValue,
  localizationStatus, parseLocalizationOverlay, parseSiteLocalizationConfig, reviewLocalizedValue
} from "@niho/web/localization";

const config = () => ({ schemaVersion: 1, siteId: "demo", sourceLocale: "ja", defaultLocale: "ja", enabledLocales: ["ja", "en"],
  documentLocales: { ja: "ja-JP", en: "en" }, glossaryVersion: "g1", contextVersion: "c1" });
const page = () => ({ schemaVersion: 1, siteId: "demo", pageId: "home", locale: "ja-JP", revision: 1, title: "ホーム", tokens: {}, body: [
  { type: "element", id: "lead", tag: "p", children: [
    { type: "text", text: "詳しくは" },
    { type: "element", id: "link", tag: "a", attrs: { href: "/about" }, children: [{ type: "text", text: "こちら" }] }
  ] },
  { type: "element", id: "photo", tag: "img", asset: { provider: "uploads", id: "main" }, attrs: { alt: "写真" }, children: [] }
] });
const unit = (collection, id) => collection.units.find((item) => item.unitId === id);
const result = (overlay, collection, values, extra = {}) => ({ schemaVersion: 1, resultId: "jobOne", siteId: collection.siteId, pageId: collection.pageId,
  sourceLocale: collection.sourceLocale, targetLocale: collection.targetLocale, baseVersion: overlay.version,
  values: values.map(([unitId, value, fingerprint]) => ({ unitId, sourceFingerprint: fingerprint ?? unit(collection, unitId)?.sourceFingerprint ?? "sha256:" + "0".repeat(64), value })), ...extra });

test("generated candidates never overwrite manual drafts and keeping the draft can review a changed source", async () => {
  const collection = await collectLocalizationUnits(config(), page(), "en");
  let overlay = createLocalizationOverlay(collection);
  overlay = editLocalizedValue(overlay, collection, { unitId: "page.title", value: "My hand edit", expectedVersion: overlay.version });
  const before = structuredClone(overlay);
  overlay = acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.title", "Generated title"]]));
  const entry = overlay.entries.find((item) => item.unitId === "page.title");
  assert.equal(entry.draftValue, "My hand edit");
  assert.equal(entry.editOrigin, "MANUAL");
  assert.equal(entry.candidate.value, "Generated title");
  assert.equal(before.entries[0].candidate, undefined);
  overlay = reviewLocalizedValue(overlay, collection, { unitId: "page.title", expectedVersion: overlay.version });
  const changedPage = page(); changedPage.title = "新しいホーム";
  const changed = await collectLocalizationUnits(config(), changedPage, "en");
  assert.equal(localizationStatus(overlay, changed).details.find((item) => item.unitId === "page.title").state, "review-needed");
  overlay = reviewLocalizedValue(overlay, changed, { unitId: "page.title", expectedVersion: overlay.version });
  assert.equal(overlay.entries.find((item) => item.unitId === "page.title").draftValue, "My hand edit");
  assert.equal(localizationStatus(overlay, changed).details.find((item) => item.unitId === "page.title").state, "reviewed");
  overlay = acceptTranslationResult(overlay, changed, result(overlay, changed, [["page.title", "A newer candidate"]]));
  const candidateVersion = overlay.entries.find((item) => item.unitId === "page.title").candidate.version;
  overlay = adoptTranslationCandidate(overlay, changed, { unitId: "page.title", expectedVersion: overlay.version, candidateVersion });
  assert.equal(overlay.entries.find((item) => item.unitId === "page.title").reviewedSourceFingerprint, undefined);
  assert.equal(localizationStatus(overlay, changed).details.find((item) => item.unitId === "page.title").state, "draft");
});

test("stale source, draft and candidate versions cannot win races", async () => {
  const collection = await collectLocalizationUnits(config(), page(), "en");
  let overlay = createLocalizationOverlay(collection);
  const pending = result(overlay, collection, [["page.title", "Home"]]);
  overlay = editLocalizedValue(overlay, collection, { unitId: "page.title", value: "Manual", expectedVersion: overlay.version });
  assert.throws(() => acceptTranslationResult(overlay, collection, pending), /stale optimistic version/);
  assert.throws(() => editLocalizedValue(overlay, collection, { unitId: "page.title", value: "Old", expectedVersion: 1 }), /stale optimistic version/);
  const staleSource = result(overlay, collection, [["page.title", "Home", "sha256:" + "0".repeat(64)]]);
  assert.throws(() => acceptTranslationResult(overlay, collection, staleSource), /source fingerprint is stale/);
  overlay = acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.title", "Home"]]));
  const candidateVersion = overlay.entries[0].candidate.version;
  assert.throws(() => adoptTranslationCandidate(overlay, collection, { unitId: "page.title", expectedVersion: overlay.version, candidateVersion: candidateVersion - 1 }), /stale candidate version/);
});

test("foreign scope, duplicate and unknown candidate units are rejected", async () => {
  const collection = await collectLocalizationUnits(config(), page(), "en"), overlay = createLocalizationOverlay(collection);
  for (const patch of [{ siteId: "other" }, { pageId: "other" }, { sourceLocale: "en" }, { targetLocale: "ja" }]) {
    assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.title", "Home"]], patch)), /foreign scope/);
  }
  assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.title", "A"], ["page.title", "B"]])), /duplicate unit ID/);
  assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.unknown", "A"]])), /unknown localization unit/);
  const foreignOverlay = { ...overlay, siteId: "other" };
  assert.throws(() => editLocalizedValue(foreignOverlay, collection, { unitId: "page.title", value: "A", expectedVersion: 1 }), /scope does not match/);
});

test("rich results preserve protected identities and cannot inject attributes, URLs, HTML or missing marks", async () => {
  const collection = await collectLocalizationUnits(config(), page(), "en"), overlay = createLocalizationOverlay(collection);
  const richId = "page.node.lead.richText";
  const valid = { kind: "rich-text", children: [{ type: "element", id: "link", tag: "a", children: [{ type: "text", text: "Read more" }] }] };
  assert.doesNotThrow(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [[richId, valid]])));
  for (const invalid of [
    { kind: "rich-text", children: [{ type: "text", text: "Link removed" }] },
    { kind: "rich-text", children: [{ type: "element", id: "link", tag: "strong", children: [{ type: "text", text: "Changed mark" }] }] },
    { kind: "rich-text", children: [{ type: "element", id: "link", tag: "a", children: [{ type: "text", text: "   " }] }] },
    { kind: "rich-text", children: [{ type: "element", id: "link", tag: "a", attrs: { href: "javascript:alert(1)" }, children: [] }] },
    { kind: "rich-text", children: [{ type: "element", id: "link", tag: "a", children: [{ type: "text", text: "x", html: "<b>x</b>" }] }] }
  ]) assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [[richId, invalid]])), /protected rich text|unknown field|cannot be blank/);
  assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.node.photo.asset", "/evil.webp"]])), /manual-only/);
  assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.node.link.attr.href", "javascript:alert(1)"]])), /unknown localization unit/);
});

test("generated plain and rich candidates preserve URLs, email addresses and numeric values while allowing numeric formatting", async () => {
  const source = page();
  source.title = "12,000円: https://niho.life/stays support@niho.life";
  source.body[0].children[0].text = "料金12,000円 https://niho.life/stays support@niho.life ";
  const collection = await collectLocalizationUnits(config(), source, "en"), overlay = createLocalizationOverlay(collection);
  const plainId = "page.title", richId = "page.node.lead.richText";
  assert.doesNotThrow(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [[plainId,
    "Price 12 000 JPY: https://niho.life/stays support@niho.life"]])));
  for (const changed of [
    "Price 12,001 JPY: https://niho.life/stays support@niho.life",
    "Price 12,000 JPY: https://niho.life/other support@niho.life",
    "Price 12,000 JPY: https://niho.life/stays other@niho.life"
  ]) assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [[plainId, changed]])), /protected URL, email, or numeric reference/);

  const safeRich = { kind: "rich-text", children: [
    { type: "element", id: "link", tag: "a", children: [{ type: "text", text: "Read more" }] },
    { type: "text", text: " for 12 000 JPY at https://niho.life/stays or support@niho.life" }
  ] };
  assert.doesNotThrow(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [[richId, safeRich]])));
  const changedRich = structuredClone(safeRich);
  changedRich.children[1].text = "for 13,000 JPY at https://niho.life/stays or support@niho.life";
  assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [[richId, changedRich]])), /protected URL, email, or numeric reference/);

  assert.doesNotThrow(() => editLocalizedValue(overlay, collection, {
    unitId: plainId, value: "Authorized manual change without references", expectedVersion: overlay.version
  }));
});

test("generated numbers preserve Japanese full-width values and numeric IDs", async () => {
  const source = page();
  source.title = "料金１２，０００円、注文１２３－４５";
  const collection = await collectLocalizationUnits(config(), source, "en"), overlay = createLocalizationOverlay(collection);
  assert.doesNotThrow(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.title", "Price 12,000 JPY, order 123-45"]])));
  assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.title", "Price 12,001 JPY, order 123-45"]])), /protected URL, email, or numeric reference/);
  assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.title", "Price 12,000 JPY, order 123-46"]])), /protected URL, email, or numeric reference/);
});

test("generated English may write Japanese months, large units, hours and small counts naturally, but not change them", async () => {
  const cases = [
    ["12月3日（水）の持ち寄り会", "Potluck on Wednesday, Dec 3", "Potluck on Wednesday, Dec 4"],
    ["2026年1月から月額5万円", "From January 2026, ¥50,000 per month", "From January 2026, ¥60,000 per month"],
    ["毎週土曜の19時〜21時、2階で開催", "Saturdays 7–9 p.m. on the second floor", "Saturdays 7–10 p.m. on the second floor"],
    ["3ヶ月以上で、1人1,500円", "Three months or more: ¥1,500 per person", "Six months or more: ¥1,500 per person"],
    ["雨の場合は5月に延期", "Postponed to May if it rains", "Postponed to June if it rains"],
    ["賃料68,000円、敷金0円", "Rent 68,000 yen, no deposit", "Rent 68,000 yen, 1 month deposit"],
    ["料金は1万2千円", "The price is 12,000 yen", "The price is 100,002,000 yen"],
    ["予算は1億5000万円", "The budget is 150 million yen", "The budget is 100,000,000 yen"],
    ["5千万円の改修", "A 50,000,000 yen renovation", "A 5,000,000 yen renovation"],
    ["開場は19時です", "Doors open at 7 p.m.", "Doors open at 7 a.m."],
    ["23時から翌1時まで", "From 11 p.m. to 1 a.m.", "From 11 a.m. to 1 a.m."],
    ["19時まで、朝は7時から", "Open from 7 a.m. until 7 p.m.", "Open from 7 a.m. until 7 a.m."],
    ["百五十年記念", "150th anniversary", "105th anniversary"],
    ["十何年経って", "More than 10 years later", "More than 15 years later"],
    ["30代に入ってすぐ", "In his early thirties", "In his early forties"],
    ["20代から90代まで", "From their twenties to their nineties", "From their twenties to their eighties"],
    ["50代・60代・70代・80代", "Fifties, sixties, seventies and eighties", "Fifties, sixties, seventies and nineties"],
    ["40代の3人", "Three people in their forties", "Three people in their 14th year"],
    ["30代の参加者30人", "30 participants in their thirties", "Participants in their thirties"],
    ["三千人が参加", "3,000 people joined", "300 people joined"],
    ["参加費は千円", "The fee is 1,000 yen", "The fee is 100 yen"],
    ["二〇二五年の春", "Spring 2025", "Spring 2024"],
    ["一億五千万円の予算", "A budget of 150 million yen", "A budget of 100 million yen"],
    ["一万二千人の町", "A town of 12,000 people", "A town of 20,000 people"],
    ["① 焙煎 ② 1ハゼ ③ 2ハゼ", "① Roasting ② First crack ③ Second crack", "① Roasting ② First crack ④ Second crack"],
    ["② 100gの豆", "② 100 g of beans", "② 200 g of beans"],
    ["同じ4拍子の曲", "The same 4/4 time", "The same 3/4 time"],
    ["4/4拍子の曲", "A tune in 4/4", "A tune in 3/4"],
    ["予約番号は4/4", "Booking number 4/4", "Booking number 4/8"],
    ["3分の2以上の賛成", "At least 2/3 of the votes", "At least 1/3 of the votes"],
    ["3分の2以上の賛成", "At least two-thirds, or a third more than half", "At least three-quarters"],
    ["500億円の寄付", "50 Billion Yen in Donations", "5 Billion Yen in Donations"],
    ["4分の1を寄付。1/4寄付です", "He gave 1/4. That is 1/4 of it", "He gave 1/4. That is 1/3 of it"],
    ["令和7年4月3日", "April 3, 2025", "April 3, 2024"],
    ["昭和47年に開業", "Opened in Showa 47", "Opened in 1974"],
    ["令和6年度から3カ年", "3 years from fiscal 2024 (Reiwa 6)", "3 years from fiscal 2024 (Reiwa 7)"],
    ["次回は5/9(金)", "Next: Friday, May 9", "Next: Friday, May 10"],
    ["次回は5/9(金)", "Next: Friday, 5/9", "Next: Friday, June 9"],
    ["朝6時半から", "From 6:30 in the morning", "From 7:30 in the morning"],
    ["6時半に起き、6時半から歩く", "Up at 6:30, walking from half past 6", "Up at 6:30, walking from 7:30"],
    ["開場は18時半", "Doors open at 6:30 p.m.", "Doors open at 6:30 a.m."],
    ["コロナ禍の2年", "2 years of COVID-19", "19 years of COVID-19"],
    ["気温-5度", "The temperature is -5 degrees", "The temperature is 5 degrees"],
    ["参加者の8割", "80% of participants", "90% of participants"],
    ["2025年（令和7年）4月", "April 2025", "April 2024"],
    ["令和元年（2019年）に開業", "Opened in 2019 (Reiwa 1)", "Opened in 2018"],
    ["昭和30年代の建物", "A building from the 1950s", "A building from the 1960s"],
    ["78年頃に聴いた。1978年の冬", "Heard it around 1978. The winter of 1978", "Heard it around 1978. The winter of 1979"],
    ["80年代の音楽", "Music of the 1980s", "Music of the 1990s"],
    ["80年代の音楽", "Music of the eighties", "Music of the nineties"],
    ["10年後の町", "The town in 10 years", "The town in 2010"],
    ["1/25,000の地図", "A 1:25,000 map", "A 1:50,000 map"],
    ["お米3-4合", "3 to 4 go of rice", "3 to 5 go of rice"],
    ["3-4日かかる", "It takes three or four days", "It takes four or five days"],
    ["定員は10〜12人", "For 10-12 people", "For 10-13 people"],
    ["3〜4月に開催", "Planned for March or April", "Planned for April or May"],
    ["2〜3万円", "20,000 to 30,000 yen", "10,000 to 30,000 yen"],
    ["一時間半の講座", "A 1.5-hour class", "A 2.5-hour class"],
    ["2時間半の講座", "A class of two and a half hours", "A class of three and a half hours"],
    ["1時間半の講座", "A 90-minute class", "A 60-minute class"],
    ["彼の18番だったダンス", "The dance that was his signature move", "The dance that was his 8th move"],
    ["18番ホール", "The 18th hole", "The signature hole"],
    ["観光客の9割", "Ninety percent of visitors", "Eighty percent of visitors"],
    ["収入の1/4を寄付", "Gave away a quarter of the income", "Gave away a third of the income"],
    ["確率は1/2", "The chance is one half", "The chance is one third"],
    ["3分の2以上の賛成", "A two-thirds majority", "A two-fifths majority"],
    ["単3電池2本", "2 AA (tan-3) batteries", "2 AA (tan-4) batteries"],
    // 2語以上の数の語は、まとまりで1つの値。一部の語だけでは一致にしない。
    ["定員20人", "Twenty people", "Twenty-one people"],
    ["定員1人", "One person", "Twenty-one people"],
    ["定員100人", "A hundred people", "Two hundred people"],
    ["定員20人、スタッフ21人", "Twenty people and twenty-one staff", "Twenty-one people"],
    ["大人20人と子ども20人", "Twenty adults and twenty children", "Twenty adults and some children"],
    ["定員120人", "One hundred and twenty people", "One hundred and thirty people"],
    ["2万人が来場", "Twenty thousand visitors", "Twenty visitors"],
    ["1200人が来場", "Twelve hundred visitors", "Two thousand visitors"],
    ["12万3400人の町", "A town of one hundred and twenty-three thousand four hundred people", "A town of one hundred and twenty-three thousand people"],
    ["1万人が来場、うち5人が海外から", "Ten thousand visitors, five of them from abroad", "Ten thousand visitors, six of them from abroad"],
    ["1日100人まで、月に1万円", "Up to a hundred a day, ten thousand yen a month", "Up to two hundred a day, ten thousand yen a month"],
    ["20秒の動画", "A twenty-second video", "A thirty-second video"]
  ];
  for (const [japanese, accepted, changed] of cases) {
    const source = page();
    source.title = japanese;
    const collection = await collectLocalizationUnits(config(), source, "en"), overlay = createLocalizationOverlay(collection);
    const next = acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.title", accepted]]));
    // 保存した訳は、読み直しても受け付ける。
    assert.doesNotThrow(() => parseLocalizationOverlay(next, collection), japanese);
    assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.title", changed]])),
      /protected URL, email, or numeric reference/, changed);
  }
});

test("kanji numerals are only allowed in the English, never required, and each one is used once", async () => {
  const translate = async (japanese, english) => {
    const source = page();
    source.title = japanese;
    const collection = await collectLocalizationUnits(config(), source, "en"), overlay = createLocalizationOverlay(collection);
    return acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.title", english]]));
  };
  // 数を表さない語に漢数字があっても、訳に数字が出なくてよい。
  for (const [japanese, english] of [
    ["一緒に一番の三拍子", "Together, the very best of all"],
    ["三浦半島の加藤千華さん", "Chika Kato of the Miura Peninsula"],
    ["四拍子の曲", "A tune in 4/4 time"],
    ["百五十年記念の十何年目", "A landmark anniversary, over a decade in"]
  ]) await assert.doesNotReject(translate(japanese, english), japanese);
  for (const [japanese, english] of [
    ["百五十年記念", "150th anniversary, 150 guests"],
    ["百五十年記念", "150th anniversary for 20 guests"],
    ["今日は晴れ", "Sunny for 10 days"],
    ["30代の方", "Guests in their 30s, 30 of them"]
  ]) await assert.rejects(translate(japanese, english), /protected URL, email, or numeric reference/, english);
});

test("a rejected generated translation reports which numbers did not match", async () => {
  const mismatch = async (japanese, english) => {
    const source = page();
    source.title = japanese;
    const collection = await collectLocalizationUnits(config(), source, "en"), overlay = createLocalizationOverlay(collection);
    try {
      acceptTranslationResult(overlay, collection, result(overlay, collection, [["page.title", english]]));
    } catch (error) {
      return { added: error.addedNumbers, missing: error.missingNumbers };
    }
    assert.fail("accepted");
  };
  assert.deepEqual(await mismatch("百五十年記念の30代", "105th anniversary in their forties"), { added: ["105"], missing: ["30"] });
  assert.deepEqual(await mismatch("料金は5万円", "The fee is 60,000 yen"), { added: ["60000"], missing: ["50000"] });
  assert.deepEqual(await mismatch("注文123-45", "Order 123-46"), { added: ["123-46"], missing: ["123-45"] });
  // URL・メールの食い違いは、値を出さない。
  assert.deepEqual(await mismatch("予約は https://niho.life/a へ", "Book at https://niho.life/b"), { added: [], missing: [] });
});

test("manual rich text cannot replace visible copy with only protected empty marks", async () => {
  const collection = await collectLocalizationUnits(config(), page(), "en"), overlay = createLocalizationOverlay(collection);
  const value = { kind: "rich-text", children: [{ type: "element", id: "link", tag: "a", children: [{ type: "text", text: "  " }] }] };
  assert.throws(() => editLocalizedValue(overlay, collection, {
    unitId: "page.node.lead.richText", value, expectedVersion: overlay.version
  }), /localized text cannot be blank/);
});

test("translated rich text rejects excessive depth and anchors nested through marks", async () => {
  const collection = await collectLocalizationUnits(config(), page(), "en"), overlay = createLocalizationOverlay(collection);
  const richId = "page.node.lead.richText";
  let deep = { type: "text", text: "Deep" };
  for (let index = 0; index < 60; index++) deep = { type: "element", id: `mark${index}`, tag: "span", children: [deep] };
  assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [[richId,
    { kind: "rich-text", children: [deep] }]])), /depth limit/);

  const nestedAnchor = { kind: "rich-text", children: [{ type: "element", id: "link", tag: "a", children: [
    { type: "element", id: "mark", tag: "strong", children: [
      { type: "element", id: "nested", tag: "a", children: [{ type: "text", text: "Nested" }] }
    ] }
  ] }] };
  assert.throws(() => acceptTranslationResult(overlay, collection, result(overlay, collection, [[richId, nestedAnchor]])), /cannot nest anchors/);
});

test("unknown fields, non-plain input, prototype pollution and invalid field values fail closed", async () => {
  const collection = await collectLocalizationUnits(config(), page(), "en"), overlay = createLocalizationOverlay(collection);
  assert.throws(() => parseSiteLocalizationConfig({ ...config(), extra: true }), /unknown field/);
  assert.throws(() => parseSiteLocalizationConfig(Object.assign(Object.create({ inherited: true }), config())), /expected a JSON object/);
  assert.throws(() => parseLocalizationOverlay({ ...overlay, extra: true }), /unknown field/);
  const polluted = JSON.parse(JSON.stringify(overlay));
  polluted.entries = [JSON.parse('{"unitId":"page.title","kind":"text","version":1,"draftValue":"Home","editOrigin":"MANUAL","__proto__":{"polluted":true}}')];
  assert.throws(() => parseLocalizationOverlay(polluted), /unknown field/);
  assert.equal({}.polluted, undefined);
  assert.throws(() => editLocalizedValue(overlay, collection, { unitId: "page.title", value: " ", expectedVersion: overlay.version }), /cannot be blank/);
  assert.throws(() => editLocalizedValue(overlay, collection, { unitId: "page.title", value: "Home", expectedVersion: overlay.version, extra: true }), /unknown field/);
  assert.throws(() => editLocalizedValue(overlay, collection, { unitId: "page.title", value: "x".repeat(301), expectedVersion: overlay.version }), /field limit/);
  assert.throws(() => editLocalizedValue(overlay, collection, { unitId: "page.node.photo.asset", value: { kind: "asset", asset: { provider: "uploads", id: "../escape" } }, expectedVersion: overlay.version }), /invalid asset ID/);
});

test("all operations return detached copies and leave source, overlay, result and translated values immutable", async () => {
  const source = page(), collection = await collectLocalizationUnits(config(), source, "en");
  let overlay = createLocalizationOverlay(collection);
  const rich = { kind: "rich-text", children: [{ type: "element", id: "link", tag: "a", children: [{ type: "text", text: "Read" }] }] };
  const incoming = result(overlay, collection, [["page.node.lead.richText", rich]]), snapshot = structuredClone(incoming);
  const accepted = acceptTranslationResult(overlay, collection, incoming);
  assert.deepEqual(incoming, snapshot);
  rich.children[0].children[0].text = "mutated";
  assert.equal(accepted.entries[0].candidate.value.children[0].children[0].text, "Read");
  assert.deepEqual(overlay.entries, []);
  const adopted = adoptTranslationCandidate(accepted, collection, { unitId: "page.node.lead.richText", expectedVersion: accepted.version, candidateVersion: accepted.entries[0].candidate.version });
  adopted.entries[0].draftValue.children[0].children[0].text = "local mutation";
  assert.equal(accepted.entries[0].candidate.value.children[0].children[0].text, "Read");
  assert.equal(source.body[0].children[0].text, "詳しくは");
});
