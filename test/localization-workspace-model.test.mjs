import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkTextMarks, localizedInputProblem, parseLocaleReleaseApplyResult, parseLocaleReleasePending, parseLocaleReleasePrepareResult, parseLocaleReleaseStateResult,
  parseLocalizationCommandResult, parseLocalizationImageResult, parseLocalizationItem, parseLocalizationItemResult, parseLocalizationListResult,
  parseLocalizationOverviewResult, parseLocalizationPreviewResult, parseLocalizationUnit, parsePreviewFrameMessage, previewFrameSrc, richSegments,
  segmentsToRichText, segmentsToText, textSegments, visibleLength, createOperationId, createPreviewNonce, isLocalizationOperationId,
} from "../dist/localization-workspace-model.js";
import { parseEditorLocaleReleaseState } from "../dist/editor-locale-release.js";
import { previewFrameLayout } from "../dist/localization-workspace-preview.js";
import { createLocalizationMemory } from "../examples/localization-workspace-memory.mjs";

const signal = new AbortController().signal;
const M = (id) => `⟦${id}⟧`;
const clone = (value) => structuredClone(value);
async function samples() {
  const memory = createLocalizationMemory();
  const overview = await memory.adapter.loadOverview(signal);
  const list = await memory.adapter.listItems({ cursor: null }, signal);
  const item = await memory.adapter.loadItem({ itemKey: "aG9tZQ" }, signal);
  return { memory, overview, list, item };
}

test("the fictional memory adapter speaks the contract the parsers accept", async () => {
  const { overview, list, item, memory } = await samples();
  const parsed = parseLocalizationOverviewResult(overview);
  assert.equal(parsed.status, "ready");
  assert.deepEqual(parsed.overview.languages, { source: "日本語", target: "English" });
  assert.deepEqual(parsed.overview.groups.map((group) => [group.id, group.items]), [["pages", 2], ["shared", 1], ["posts", 2]]);
  const page = parseLocalizationListResult(list);
  assert.equal(page.items.length, 2);
  assert.deepEqual(page.items[1].includedParts, ["ページ本文", "案内カード"]);
  assert.equal(page.nextCursor, "p2");
  const loaded = parseLocalizationItemResult(item, "aG9tZQ");
  assert.deepEqual(loaded.item.units.map((unit) => [unit.unitId, unit.kind, unit.state]), [["title", "text", "draft"], ["lead", "text", "missing"], ["body", "rich-text", "missing"], ["cover", "image", "source"]]);
  const withRelated = clone(item);
  withRelated.item.relatedItems = [{ key: "bmV3cw", label: "一覧カード" }];
  assert.deepEqual(parseLocalizationItemResult(withRelated, "aG9tZQ").item.relatedItems, [{ key: "bmV3cw", label: "一覧カード" }]);
  const about = parseLocalizationItemResult(await memory.adapter.loadItem({ itemKey: "YWJvdXQ" }, signal), "YWJvdXQ");
  assert.deepEqual(about.item.relatedItems, [{ key: "aG9tZQ", label: "トップの案内文" }]);
  assert.equal(about.item.units[1].state, "review-needed");
  assert.equal(about.item.units[1].previousSource, "小さな町の工房です。");
  assert.throws(() => parseLocalizationItemResult(item, "YWJvdXQ"), /identity mismatch/);
  assert.deepEqual(parseLocalizationItemResult({ status: "not_found" }, "x1"), { status: "not_found" });
  assert.deepEqual(parseLocalizationOverviewResult({ status: "forbidden" }), { status: "forbidden" });
  assert.throws(() => parseLocalizationOverviewResult({ status: "forbidden", reason: "secret" }), /unknown field/);
});

test("overview attention is optional and strictly validates its label and items", async () => {
  const raw = await createLocalizationMemory().adapter.loadOverview(signal);
  const withAttention = (attention) => ({ ...clone(raw), overview: { ...clone(raw.overview), attention } });
  const ok = { label: "価格・条件・法務のページ", items: [{ key: "aG9tZQ", title: "トップ" }, { key: "YWJvdXQ", title: "私たちについて" }] };
  assert.equal("attention" in parseLocalizationOverviewResult(raw).overview, false, "an adapter that omits it shows no mark");
  assert.deepEqual(parseLocalizationOverviewResult(withAttention(ok)).overview.attention, ok);
  assert.deepEqual(parseLocalizationOverviewResult(withAttention({ ...ok, items: [] })).overview.attention.items, []);
  const memory = createLocalizationMemory({ attention: { label: "価格・条件・法務のページ", keys: ["aG9tZQ"] } });
  assert.deepEqual(parseLocalizationOverviewResult(await memory.adapter.loadOverview(signal)).overview.attention, { label: "価格・条件・法務のページ", items: [] }, "only items whose source changed are listed");
  assert.throws(() => parseLocalizationOverviewResult(withAttention({ ...ok, extra: true })), /unknown field/);
  assert.throws(() => parseLocalizationOverviewResult(withAttention({ label: "", items: [] })), /invalid text/);
  assert.throws(() => parseLocalizationOverviewResult(withAttention({ label: "価格\nページ", items: [] })), /invalid text/);
  assert.throws(() => parseLocalizationOverviewResult(withAttention({ ...ok, items: [{ key: "bad key", title: "トップ" }] })), /invalid item key/);
  assert.throws(() => parseLocalizationOverviewResult(withAttention({ ...ok, items: [{ key: "aG9tZQ", title: "" }] })), /invalid text/);
  assert.throws(() => parseLocalizationOverviewResult(withAttention({ ...ok, items: [{ key: "aG9tZQ", title: "トップ", extra: 1 }] })), /unknown field/);
  assert.throws(() => parseLocalizationOverviewResult(withAttention({ ...ok, items: [ok.items[0], ok.items[0]] })), /duplicate item/);
  assert.throws(() => parseLocalizationOverviewResult(withAttention({ ...ok, items: Array.from({ length: 21 }, (_, index) => ({ key: `k${index}`, title: "ページ" })) })), /bounded array/);
});

test("settings glossary is optional and strictly validates its version, entries and review state", async () => {
  const memory = createLocalizationMemory({ glossary: true });
  const raw = await memory.adapter.loadOverview(signal);
  const parsed = parseLocalizationOverviewResult(raw);
  assert.deepEqual(parsed.overview.settings.glossary, {
    version: "demo-glossary-v1",
    entries: [{ source: "NIHO", target: "NIHO" }, { source: "光町", target: "Hikari" }],
    reviewed: false,
  });
  const glossary = parsed.overview.settings.glossary;
  const changed = (next) => ({ ...clone(raw), overview: { ...clone(raw.overview), settings: { ...clone(raw.overview.settings), glossary: next } } });
  assert.throws(() => parseLocalizationOverviewResult(changed({ ...glossary, extra: true })), /unknown field/);
  assert.throws(() => parseLocalizationOverviewResult(changed({ ...glossary, version: "bad\nversion" })), /invalid text/);
  assert.throws(() => parseLocalizationOverviewResult(changed({ ...glossary, reviewed: "yes" })), /boolean/);
  assert.throws(() => parseLocalizationOverviewResult(changed({ ...glossary, entries: [{ source: "NIHO", target: "NIHO" }, { source: "NIHO", target: "Niho" }] })), /duplicate glossary source/);
  assert.throws(() => parseLocalizationOverviewResult(changed({ ...glossary, entries: [{ source: "鎌倉\n市", target: "Kamakura" }] })), /invalid text/);
  assert.throws(() => parseLocalizationOverviewResult(changed({ ...glossary, entries: [{ source: "x".repeat(501), target: "X" }] })), /invalid text/);
  assert.throws(() => parseLocalizationOverviewResult(changed({ ...glossary, entries: Array.from({ length: 501 }, (_, index) => ({ source: `s${index}`, target: `t${index}` })) })), /bounded array/);
});

test("parsers reject unknown keys, mismatched states and oversized values", async () => {
  const { overview, list, item } = await samples();
  const withKey = (value, at, key) => { const copy = clone(value); at(copy)[key] = 1; return copy; };
  assert.throws(() => parseLocalizationOverviewResult(withKey(overview, (v) => v.overview, "debug")), /unknown field/);
  assert.throws(() => parseLocalizationOverviewResult(withKey(overview, (v) => v.overview.settings.translator, "apiKey")), /unknown field/);
  assert.throws(() => parseLocalizationListResult(withKey(list, (v) => v.items[0], "storageKey")), /unknown field/);
  assert.throws(() => parseLocalizationItemResult(withKey(item, (v) => v.item.units[0], "context"), "aG9tZQ"), /unknown field/);
  const same = clone(overview); same.overview.targetLocale = "ja";
  assert.throws(() => parseLocalizationOverviewResult(same), /differ/);
  const duplicatePermission = clone(overview); duplicatePermission.overview.permissions = ["edit", "edit"];
  assert.throws(() => parseLocalizationOverviewResult(duplicatePermission), /duplicate permission/);
  const unknownPermission = clone(overview); unknownPermission.overview.permissions = ["admin"];
  assert.throws(() => parseLocalizationOverviewResult(unknownPermission), /unknown permission/);
  for (const frameUrl of ["http://frame.example.test/", "https://frame.example.test/#x", "https://user:pw@frame.example.test/", "javascript:alert(1)"]) {
    const bad = clone(overview); bad.overview.preview = { frameUrl };
    assert.throws(() => parseLocalizationOverviewResult(bad), /frame URL/, frameUrl);
  }
  const local = clone(overview); local.overview.preview = { frameUrl: "http://127.0.0.1:4180/frame.html" };
  assert.equal(parseLocalizationOverviewResult(local).overview.preview.frameUrl, "http://127.0.0.1:4180/frame.html");

  const tooMany = { status: "ready", items: Array.from({ length: 501 }, () => list.items[0]), nextCursor: null };
  assert.throws(() => parseLocalizationListResult(tooMany), /bounded array/);
  assert.throws(() => parseLocalizationListResult({ ...clone(list), nextCursor: "a/b" }), /cursor/);
  const excluded = clone(list.items[0]); excluded.state = "excluded";
  assert.throws(() => parseLocalizationListResult({ status: "ready", items: [excluded], nextCursor: null }), /reason/);
  const overReviewed = clone(list.items[0]); overReviewed.reviewedUnits = overReviewed.totalUnits + 1;
  assert.throws(() => parseLocalizationListResult({ status: "ready", items: [overReviewed], nextCursor: null }), /reviewed exceeds/);
  const badKey = clone(list.items[0]); badKey.key = "../etc";
  assert.throws(() => parseLocalizationListResult({ status: "ready", items: [badKey], nextCursor: null }), /item key/);
  const duplicateParts = clone(list.items[1]); duplicateParts.includedParts = ["本文", "本文"];
  assert.throws(() => parseLocalizationListResult({ status: "ready", items: [duplicateParts], nextCursor: null }), /duplicate part/);
  const internalPart = clone(list.items[1]); internalPart.includedParts = ["内部\n名"];
  assert.throws(() => parseLocalizationListResult({ status: "ready", items: [internalPart], nextCursor: null }), /invalid text/);
  const related = clone(item); related.item.relatedItems = [{ key: "bmV3cw", label: "一覧カード" }];
  const duplicateRelated = clone(related); duplicateRelated.item.relatedItems.push({ key: "bmV3cw", label: "別の名前" });
  assert.throws(() => parseLocalizationItemResult(duplicateRelated, "aG9tZQ"), /duplicate or self-referencing/);
  const selfRelated = clone(related); selfRelated.item.relatedItems[0].key = "aG9tZQ";
  assert.throws(() => parseLocalizationItemResult(selfRelated, "aG9tZQ"), /duplicate or self-referencing/);
  const malformedRelated = clone(related); malformedRelated.item.relatedItems[0].label = "内部\n名";
  assert.throws(() => parseLocalizationItemResult(malformedRelated, "aG9tZQ"), /invalid text/);

  const unit = clone(item.item.units[0]);
  assert.equal(parseLocalizationUnit(unit).editOrigin, "AUTO");
  assert.equal(parseLocalizationUnit({ ...unit, editOrigin: "MANUAL" }).editOrigin, "MANUAL");
  assert.throws(() => parseLocalizationUnit({ ...unit, editOrigin: "BOT" }), /edit origin/);
  // 本文の HTML の欄（#708）: format は "html" だけで、印（札）とは一緒に使わない
  const plainUnit = clone(item.item.units.find((entry) => entry.kind === "text" && entry.marks.length === 0));
  assert.equal(parseLocalizationUnit({ ...plainUnit, format: "html" }).format, "html");
  assert.equal("format" in parseLocalizationUnit(plainUnit), false);
  assert.throws(() => parseLocalizationUnit({ ...plainUnit, format: "markdown" }), /expected html/);
  const markedUnit = item.item.units.find((entry) => entry.kind === "text" && entry.marks.length > 0);
  if (markedUnit) assert.throws(() => parseLocalizationUnit({ ...clone(markedUnit), format: "html" }), /cannot have marks/);
  assert.throws(() => parseLocalizationUnit({ ...item.item.units[3], editOrigin: "AUTO" }), /unknown field/);
  assert.throws(() => parseLocalizationUnit({ ...unit, value: "x".repeat(100_001) }), /invalid text/);
  assert.throws(() => parseLocalizationUnit({ ...unit, value: null }), /does not fit the state/);
  assert.throws(() => parseLocalizationUnit({ ...unit, state: "reviewed", previousSource: "前" }), /previous source/);
  assert.throws(() => parseLocalizationUnit({ ...unit, label: "" }), /invalid text/);
  assert.throws(() => parseLocalizationUnit({ ...unit, unitId: "1bad" }), /unit ID/);
  const lead = clone(item.item.units[1]);
  assert.throws(() => parseLocalizationUnit({ ...lead, marks: [lead.marks[0]] }), /one to one/);
  assert.throws(() => parseLocalizationUnit({ ...lead, source: `${lead.source}${M("m0")}` }), /one to one/);
  assert.throws(() => parseLocalizationUnit({ ...lead, marks: Array.from({ length: 201 }, (_, i) => ({ id: `m${i}`, label: "印" })) }), /bounded array/);
  assert.throws(() => parseLocalizationUnit({ ...lead, candidate: { candidateId: "c1", value: `${M("zz")}` } }), /unknown mark/);
  assert.equal(parseLocalizationUnit({ ...lead, state: "draft", value: `${M("m0")} only` }).value, `${M("m0")} only`, "stored values with too few marks still load");
  const body = clone(item.item.units[2]);
  assert.throws(() => parseLocalizationUnit({ ...body, state: "draft", value: { kind: "rich-text", children: [{ type: "element", id: "zz", tag: "a", children: [] }] } }), /unknown rich text element/);
  assert.throws(() => parseLocalizationUnit({ ...body, source: { kind: "rich-text", children: [{ type: "element", id: "l1", tag: "script", children: [] }] } }), /unsupported rich text node/);
  const cover = clone(item.item.units[3]);
  assert.throws(() => parseLocalizationUnit({ ...cover, source: { ...cover.source, url: "javascript:alert(1)" } }), /https URL/);
  assert.throws(() => parseLocalizationUnit({ ...cover, required: true }), /cannot use the source/);
  assert.throws(() => parseLocalizationItem({ ...clone(item.item), units: [unit, unit] }), /duplicate unit/);
  assert.throws(() => parseLocalizationItem({ ...clone(item.item), units: Array.from({ length: 2001 }, () => unit) }), /bounded array/);

  assert.throws(() => parseLocalizationPreviewResult({ status: "ready", material: { big: "x".repeat(2 * 1024 * 1024) }, nextCursor: null }), /too large/);
  assert.throws(() => parseLocalizationPreviewResult({ status: "ready", material: { n: Infinity }, nextCursor: null }), /non-finite/);
  assert.throws(() => parseLocalizationPreviewResult({ status: "ready", material: JSON.parse('{"__proto__":{"x":1}}'), nextCursor: null }), /reserved key/);
  assert.throws(() => parseLocalizationImageResult({ status: "uploaded", image: { asset: { kind: "image-url", src: "https://media.example.test/a.png" }, url: "http://media.example.test/a.png" } }), /https URL/);
});

test("command results must point at the requested unit and item", async () => {
  const { memory } = await samples();
  const input = { itemKey: "aG9tZQ", operationId: createOperationId(), unitId: "title", expectedVersion: "v1", expectedSourceVersion: "s1", action: "set-value", value: "Workshop" };
  const applied = await memory.adapter.command(input, signal);
  assert.equal(parseLocalizationCommandResult(applied, { itemKey: "aG9tZQ", unitId: "title" }).status, "applied");
  assert.throws(() => parseLocalizationCommandResult(applied, { itemKey: "aG9tZQ", unitId: "lead" }), /unit identity/);
  assert.throws(() => parseLocalizationCommandResult(applied, { itemKey: "YWJvdXQ", unitId: "title" }), /item identity/);
  assert.deepEqual(await memory.adapter.command(input, signal), applied, "the same operationId returns the same result without writing twice");
  assert.equal(memory.state.items[0].units[0].version, 2);
  const conflict = parseLocalizationCommandResult(await memory.adapter.command({ ...input, operationId: createOperationId() }, signal), { itemKey: "aG9tZQ", unitId: "title" });
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.unit.version, "v2");
  assert.deepEqual(parseLocalizationCommandResult({ status: "invalid", message: "札が合いません。" }, input), { status: "invalid", message: "札が合いません。" });
  assert.ok(isLocalizationOperationId(createOperationId()));
});

test("marks: text tokens become chips and must match the source one to one", () => {
  const value = `Open ${M("m0")}. Mail ${M("m1")}.`;
  const segments = textSegments(value);
  assert.deepEqual(segments.map((segment) => segment.type === "text" ? segment.text : `[${segment.id}]`), ["Open ", "[m0]", ". Mail ", "[m1]", "."]);
  assert.equal(segmentsToText(segments), value);
  const marks = [{ id: "m0", label: "営業時間" }, { id: "m1", label: "メールアドレス" }];
  assert.equal(checkTextMarks(value, marks), null);
  assert.deepEqual(checkTextMarks(`Open ${M("m0")}.`, marks), { kind: "missing", ids: ["m1"] });
  assert.deepEqual(checkTextMarks(`${M("m0")}${M("m0")}${M("m1")}`, marks), { kind: "extra", ids: ["m0"] });
  assert.deepEqual(checkTextMarks(`${M("m0")}${M("m1")}${M("x")}`, marks), { kind: "unknown", ids: ["x"] });
  assert.equal(visibleLength(`ab${M("m0")}ｃ`), 3);
  const unit = { kind: "text", marks, required: true, singleLine: true, maxLength: 10, source: `営業時間は${M("m0")}です。お問い合わせは${M("m1")}へ。` };
  assert.match(localizedInputProblem(unit, textSegments(`Open ${M("m0")}`)).message, /札が足りません：メールアドレス/);
  assert.match(localizedInputProblem(unit, textSegments(`${M("m0")}${M("m1")} 12345678901`)).message, /10 文字以内/);
  assert.match(localizedInputProblem(unit, textSegments(`${M("m0")}${M("m1")}`)).message, /訳文を入れてください/);
  assert.equal(localizedInputProblem(unit, textSegments(`A ${M("m1")} ${M("m0")}`)).value, `A ${M("m1")} ${M("m0")}`, "marks may move");
});

test("marks: rich text elements become paired chips; text may move around them but the structure may not change", () => {
  const source = { kind: "rich-text", children: [{ type: "text", text: "詳しくは" }, { type: "element", id: "l1", tag: "a", children: [{ type: "text", text: "こちら" }, { type: "element", id: "b1", tag: "strong", children: [{ type: "text", text: "！" }] }] }, { type: "element", id: "br1", tag: "br", children: [] }] };
  const segments = richSegments(source);
  assert.deepEqual(segments.map((segment) => segment.type === "text" ? segment.text : `${segment.edge}:${segment.id}`), ["詳しくは", "open:l1", "こちら", "open:b1", "！", "close:b1", "close:l1", "single:br1"]);
  assert.deepEqual(segmentsToRichText(segments, source).value, source);
  const moved = [{ type: "mark", id: "l1", edge: "open" }, { type: "text", text: "Click " }, { type: "mark", id: "b1", edge: "open" }, { type: "text", text: "here" }, { type: "mark", id: "b1", edge: "close" }, { type: "mark", id: "l1", edge: "close" }, { type: "text", text: " for details" }, { type: "mark", id: "br1", edge: "single" }];
  assert.deepEqual(segmentsToRichText(moved, source).value.children.map((node) => node.type === "text" ? node.text : node.id), ["l1", " for details", "br1"]);
  assert.deepEqual(segmentsToRichText(moved.filter((segment) => !(segment.type === "mark" && segment.id === "b1")), source).problem, { kind: "missing", ids: ["b1"] });
  const outside = [{ type: "mark", id: "b1", edge: "open" }, { type: "mark", id: "b1", edge: "close" }, { type: "mark", id: "l1", edge: "open" }, { type: "mark", id: "l1", edge: "close" }, { type: "mark", id: "br1", edge: "single" }];
  assert.equal(segmentsToRichText(outside, source).problem.kind, "order", "a nested element cannot leave its parent");
  const reversed = [{ type: "mark", id: "l1", edge: "close" }, { type: "mark", id: "b1", edge: "open" }, { type: "mark", id: "b1", edge: "close" }, { type: "mark", id: "l1", edge: "open" }, { type: "mark", id: "br1", edge: "single" }];
  assert.equal(segmentsToRichText(reversed, source).problem.kind, "order");
  const unit = { kind: "rich-text", required: true, source };
  assert.match(localizedInputProblem(unit, moved.filter((segment) => !(segment.type === "mark" && segment.id === "l1"))).message, /札が足りません：リンク/);
});

test("preview frame messages are accepted only with the right type, protocol and nonce", () => {
  const nonce = createPreviewNonce();
  assert.match(nonce, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(previewFrameSrc("https://frame.example.test/render", nonce), `https://frame.example.test/render#niho-preview=${nonce}`);
  assert.throws(() => previewFrameSrc("https://frame.example.test/render#x", nonce));
  const ok = { type: "niho-localization-preview", protocol: 1, nonce, event: "ready" };
  assert.deepEqual(parsePreviewFrameMessage(ok, nonce), { event: "ready" });
  assert.equal(parsePreviewFrameMessage({ ...ok, nonce: "x".repeat(32) }, nonce), null);
  assert.equal(parsePreviewFrameMessage({ ...ok, protocol: 2 }, nonce), null);
  assert.equal(parsePreviewFrameMessage({ ...ok, event: "render" }, nonce), null);
  assert.equal(parsePreviewFrameMessage({ ...ok, extra: 1 }, nonce), null);
  assert.deepEqual(parsePreviewFrameMessage({ ...ok, event: "error", message: "描けませんでした" }, nonce), { event: "error", message: "描けませんでした" });
});

test("release: progress, resume, blockers and history kinds are strict; editor parsers stay available from the old module", () => {
  const summary = { releaseId: "en-1", version: "r1", label: "10/1 の公開", publishedAt: "2026-10-01T01:00:00.000Z", pages: 3, sharedResources: 1 };
  const state = parseLocaleReleaseStateResult({ status: "ready", current: summary, history: [{ ...summary, releaseId: "en-0", version: "r0", operation: "rollback", by: null, restorable: true }], pending: null });
  assert.equal(state.history[0].operation, "rollback");
  assert.throws(() => parseLocaleReleaseStateResult({ status: "ready", current: summary, history: [{ ...summary, operation: "publish", by: null, restorable: true }], pending: null }), /duplicate release/);
  assert.throws(() => parseLocaleReleaseStateResult({ status: "ready", current: summary, history: [{ ...summary, releaseId: "en-0", version: "r0", operation: "delete", by: null, restorable: true }], pending: null }), /operation/);
  const pending = { operation: "publish", stage: "apply", progress: { done: 1, total: 2 }, resumeToken: "apply-1", releaseId: null, startedAt: "2026-10-26T00:00:00Z", startedBy: null };
  assert.equal(parseLocaleReleasePending(pending).stage, "apply");
  assert.throws(() => parseLocaleReleasePending({ ...pending, progress: { done: 3, total: 2 } }), /progress/);
  assert.throws(() => parseLocaleReleasePending({ ...pending, operation: "rollback" }), /rollback needs/);
  assert.throws(() => parseLocaleReleasePending({ ...pending, resumeToken: "has space" }), /token/);
  const request = { operation: "publish", releaseId: null, expectedVersion: "o1", expectedCurrentVersion: "r1", resumeToken: null };
  const plan = { confirmationToken: "confirm-1", expiresAt: "2026-10-26T00:02:00.000Z", address: "https://example.test/en/", pages: 4, previous: summary, prepared: { ...summary, releaseId: "en-2", version: "r2" } };
  assert.equal(parseLocaleReleasePrepareResult({ status: "ready", plan }, request).plan.pages, 4);
  // 出る・外れるページは任意（返さないサイトは null）。同じページが両方にあるもの・サイトの外のアドレスは止める
  assert.equal(parseLocaleReleasePrepareResult({ status: "ready", plan }, request).plan.changes, null);
  const changes = { added: [{ path: "/posts/a", title: "記事 A" }], removed: [{ path: "/about", title: "私たちについて" }] };
  assert.deepEqual(parseLocaleReleasePrepareResult({ status: "ready", plan: { ...plan, changes } }, request).plan.changes, changes);
  assert.throws(() => parseLocaleReleasePrepareResult({ status: "ready", plan: { ...plan, changes: { added: changes.added, removed: changes.added } } }, request), /both added and removed/);
  assert.throws(() => parseLocaleReleasePrepareResult({ status: "ready", plan: { ...plan, changes: { added: [{ path: "https://evil.test/", title: "x" }], removed: [] } } }, request), /site path/);
  assert.throws(() => parseLocaleReleasePrepareResult({ status: "ready", plan: { ...plan, changes: { added: [], removed: [], extra: 1 } } }, request));
  const initialRequest = { ...request, expectedCurrentVersion: null };
  const firstRelease = { groups: [{ label: "固定ページ", pages: 2, automaticPages: 1 }, { label: "記事", pages: 2, automaticPages: 2 }], excluded: { count: 1, examples: [{ path: "/private", title: "会員ページ", reason: "会員向け" }] } };
  const initialPlan = { ...plan, previous: null, firstRelease };
  assert.deepEqual(parseLocaleReleasePrepareResult({ status: "ready", plan: initialPlan }, initialRequest).plan.firstRelease, firstRelease);
  assert.throws(() => parseLocaleReleasePrepareResult({ status: "ready", plan: initialPlan }, request), /previous release mismatch|only first publication/);
  assert.throws(() => parseLocaleReleasePrepareResult({ status: "ready", plan: { ...plan, firstRelease } }, request), /only first publication/);
  assert.throws(() => parseLocaleReleasePrepareResult({ status: "ready", plan: { ...initialPlan, firstRelease: { ...firstRelease, groups: [{ label: "固定ページ", pages: 2, automaticPages: 1 }] } } }, initialRequest), /groups do not match pages/);
  assert.throws(() => parseLocaleReleasePrepareResult({ status: "ready", plan: { ...initialPlan, firstRelease: { ...firstRelease, groups: [{ label: "固定ページ", pages: 2, automaticPages: 3 }] } } }, initialRequest), /invalid group count/);
  assert.throws(() => parseLocaleReleasePrepareResult({ status: "ready", plan: { ...initialPlan, firstRelease: { ...firstRelease, excluded: { count: 1, examples: [{ path: "https://evil.test/", title: "x", reason: "y" }] } } } }, initialRequest), /locale release path/);
  assert.throws(() => parseLocaleReleasePrepareResult({ status: "ready", plan: { ...plan, previous: null } }, request), /previous release mismatch/);
  assert.throws(() => parseLocaleReleasePrepareResult({ status: "ready", plan: { ...plan, address: "https://example.test/en/?token=x" } }, request), /address/);
  assert.throws(() => parseLocaleReleasePrepareResult({ status: "blocked", blockers: [] }, request), /at least one/);
  assert.deepEqual(parseLocaleReleasePrepareResult({ status: "blocked", blockers: [{ id: "b1", message: "訳していない項目があります。", itemKey: "aG9tZQ" }] }, request).blockers[0].itemKey, "aG9tZQ");
  assert.throws(() => parseLocaleReleasePrepareResult({ status: "ready", plan: { ...plan, prepared: summary } }, { ...request, operation: "rollback", releaseId: "en-9" }), /equals the current|rollback target/);
  assert.throws(() => parseLocaleReleaseApplyResult({ status: "applied", current: summary }, { prepared: { releaseId: "en-2", version: "r2" } }), /mismatch/);
  const applying = { status: "applying", progress: { done: 1, total: 2 }, resumeToken: "apply-2" };
  assert.deepEqual(parseLocaleReleaseApplyResult(applying, { prepared: null }), applying);
  for (const waiting of ["uploading", "deployment"]) {
    const result = { ...applying, waiting };
    assert.deepEqual(parseLocaleReleaseApplyResult(result, { prepared: null }), result);
  }
  assert.throws(() => parseLocaleReleaseApplyResult({ ...applying, waiting: "other" }, { prepared: null }), /invalid wait state/);
  assert.deepEqual(parseEditorLocaleReleaseState({ siteId: "demo", locale: "en", current: null, history: [] }, "demo", "en"), { siteId: "demo", locale: "en", current: null, history: [] });
});


test("preview frame layout: PC draws at 1280px and scales down to the box; phone widths shrink only when the box is narrower", async () => {
  const pc = previewFrameLayout("pc", 344, 800);
  assert.equal(pc.frameWidth, 1280);
  assert.ok(Math.abs(pc.scale - 344 / 1280) < 1e-9);
  assert.equal(pc.boxHeight, 560);
  assert.equal(pc.frameHeight, Math.round(560 / pc.scale));
  assert.deepEqual(previewFrameLayout("320", 400, 800), { frameWidth: 320, frameHeight: 560, scale: 1, boxHeight: 560 });
  assert.ok(previewFrameLayout("360", 344, 800).scale < 1);
  assert.equal(previewFrameLayout("pc", 0, 400).scale, 1, "no shrinking before the box is measured");
  assert.equal(previewFrameLayout("pc", 0, 400).boxHeight, 420, "minimum height");
});
