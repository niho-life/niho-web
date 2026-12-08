import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyAutomaticCmsTranslationResult, cmsLocalizationItemKey, collectCmsLocalizationUnits,
  createCmsLocalizationOverlay, cmsLocalizationStatus, editCmsLocalizedValue, materializeCmsLocalizedItem,
  parseCmsLocalizationItemKey, parseCmsLocalizationOverlay, parseCmsItemRevision, parseCmsSchema
} from "@niho/web/cms-v2";
import { buildSiteImportCmsLocalization } from "../dist/managed-site-import.js";
import { postsDefinition, tagsDefinition } from "./collection-fixtures.mjs";

const siteId = "fixture.site";
const idFor = (key) => `field-${key}`;
const definition = (source) => ({
  ...source,
  titleField: idFor(source.titleField), slugField: source.slugField === null ? null : idFor(source.slugField),
  imageField: source.imageField === null ? null : idFor(source.imageField), subtitleField: source.subtitleField === null ? null : idFor(source.subtitleField),
  fields: source.fields.filter(({ key }) => key !== "related").map((field) => ({ ...field, fieldId: idFor(field.key) }))
});
const schema = () => parseCmsSchema({ contractVersion: 2, siteId, schemaRevision: "schema-1", retiredFields: [], collections: [definition(postsDefinition()), definition(tagsDefinition())] });
const item = (body = "", title = "海辺の案内", revision = "rev-ja-1", model = schema()) => parseCmsItemRevision({ siteId: model.siteId,
  schemaRevision: model.schemaRevision, collectionId: "posts", itemId: "post-1", locale: "ja-JP", revision,
  values: { "field-title": title, "field-cover": null, "field-body": body, "field-slug": "coast", "field-category": [], "field-keywords": [],
    "field-kind": [], "field-days": [], "field-eventAt": null, "field-source": "https://example.test/post", "field-summary": title } }, model);

test("CMS 翻訳は fieldId identity、MANUAL 保護、明示 fallback で target revision を作る", async () => {
  const model = schema(), source = item(), collection = await collectCmsLocalizationUnits(model, source, "en-US");
  assert.equal(collection.fields.length, 4);
  assert.equal(collection.identity.siteId, "fixture.site");
  assert.notEqual(collection.scopeId, (await collectCmsLocalizationUnits(model, source, "en-GB")).scopeId);
  const otherSchema = parseCmsSchema({ ...model, siteId: "other.site" });
  const otherSite = await collectCmsLocalizationUnits(otherSchema, item("", "海辺の案内", "rev-ja-1", otherSchema), "en-US");
  assert.notEqual(collection.scopeId, otherSite.scopeId);
  assert.deepEqual(parseCmsLocalizationItemKey(cmsLocalizationItemKey("posts", "post-1")), { collectionId: "posts", itemId: "post-1" });
  assert.throws(() => parseCmsLocalizationOverlay({ schemaVersion: 1, identity: { ...collection.identity, targetLocale: "ja" }, version: 1, entries: [] }, collection));

  const title = collection.fields.find(({ identity }) => identity.fieldId === "field-title");
  const overlay0 = createCmsLocalizationOverlay(collection);
  const overlay1 = editCmsLocalizedValue(overlay0, collection, { fieldId: "field-title", expectedVersion: overlay0.version, value: "Coastal guide" });
  const result = { schemaVersion: 1, resultId: "translation-job-1", identity: collection.identity, baseVersion: overlay1.version,
    values: collection.fields.map((field) => ({ fieldId: field.identity.fieldId, sourceFingerprint: field.sourceFingerprint,
      value: field.identity.fieldId === "field-title" ? "The coast guide" : field.identity.fieldId === "field-slug" ? "coast-en"
        : field.identity.fieldId === "field-source" ? "https://example.test/post" : "Coastal guide" })) };
  const overlay2 = applyAutomaticCmsTranslationResult(overlay1, collection, result);
  const titleEntry = overlay2.entries.find(({ unitId }) => unitId === title.unitId);
  assert.equal(titleEntry.draftValue, "Coastal guide");
  assert.equal(titleEntry.editOrigin, "MANUAL");
  assert.equal(titleEntry.candidate.value, "The coast guide");
  const status = cmsLocalizationStatus(overlay2, collection);
  assert.equal(status.missing, 0);
  assert.ok(status.details.some(({ unitId }) => unitId === title.unitId));
  assert.throws(() => materializeCmsLocalizedItem(overlay2, collection, { revision: "rev-en-invalid", fallback: "unknown-policy" }), /expected source or omit/u);

  const updatedCollection = await collectCmsLocalizationUnits(model, item("", "更新した海辺案内", "rev-ja-2"), "en-US");
  const updatedStatus = cmsLocalizationStatus(overlay2, updatedCollection);
  assert.ok(updatedStatus.reviewNeeded > 0);
  assert.equal(materializeCmsLocalizedItem(overlay2, updatedCollection, { revision: "rev-en-stale", fallback: "omit" }).status, "omitted");

  const emptyOptionalField = { ...source, revision: "rev-ja-3", values: { ...source.values, "field-summary": "" } };
  const emptyFieldCollection = await collectCmsLocalizationUnits(model, emptyOptionalField, "en-US");
  const obsoleteStatus = cmsLocalizationStatus(overlay2, emptyFieldCollection);
  assert.equal(obsoleteStatus.obsolete, 1);
  assert.doesNotThrow(() => parseCmsLocalizationOverlay(overlay2, emptyFieldCollection));
  const withObsoleteEntry = materializeCmsLocalizedItem(overlay2, emptyFieldCollection, { revision: "rev-en-4", fallback: "source" });
  assert.equal(withObsoleteEntry.status, "ready");
  assert.equal(withObsoleteEntry.item.values["field-summary"], "");

  const omitted = materializeCmsLocalizedItem(overlay0, collection, { revision: "rev-en-1", fallback: "omit" });
  assert.equal(omitted.status, "omitted");
  const materialized = materializeCmsLocalizedItem(overlay2, collection, { revision: "rev-en-2", fallback: "omit" });
  assert.equal(materialized.status, "ready");
  assert.equal(materialized.item.locale, "en-US");
  assert.equal(materialized.item.values["field-title"], "Coastal guide");
  assert.equal(materialized.item.values["field-slug"], "coast-en");
  assert.equal(materialized.item.values["field-source"], "https://example.test/post");
  const fallback = materializeCmsLocalizedItem(overlay0, collection, { revision: "rev-en-3", fallback: "source" });
  assert.equal(fallback.status, "ready");
  assert.deepEqual(fallback.missingFieldIds, collection.fields.map(({ identity }) => identity.fieldId));
  assert.equal(fallback.item.values["field-title"], "海辺の案内");
});

test("CMS 翻訳単位は記号を含むfieldIdを符号化し、不正なslugをreadyにしない", async () => {
  const base = schema(), posts = base.collections.find(({ id }) => id === "posts");
  const optionalText = posts.fields.find(({ fieldId }) => fieldId === "field-summary");
  const model = parseCmsSchema({ ...base, collections: base.collections.map((collection) => collection.id === "posts"
    ? { ...collection, fields: [...collection.fields, { ...optionalText, fieldId: "title~1", key: "host-note", label: "補足" }] }
    : collection) });
  const source = item("", "海辺の案内", "rev-ja-symbol", model);
  const sourceWithSymbol = parseCmsItemRevision({ ...source, values: { ...source.values, "title~1": "原文" } }, model);
  const collection = await collectCmsLocalizationUnits(model, sourceWithSymbol, "en-US");
  const symbolField = collection.fields.find(({ identity }) => identity.fieldId === "title~1");
  assert.ok(symbolField);
  assert.match(symbolField.unitId, /^cms\.field\.[A-Za-z0-9_-]+$/u);
  assert.ok(!symbolField.unitId.includes("~"));
  assert.doesNotThrow(() => editCmsLocalizedValue(createCmsLocalizationOverlay(collection), collection,
    { fieldId: "title~1", expectedVersion: 1, value: "Translated" }));

  const standard = await collectCmsLocalizationUnits(schema(), item(), "en-US");
  const badSlug = editCmsLocalizedValue(createCmsLocalizationOverlay(standard), standard,
    { fieldId: "field-slug", expectedVersion: 1, value: "Bad Slug!" });
  const plan = materializeCmsLocalizedItem(badSlug, standard, { revision: "rev-en-bad-slug", fallback: "source" });
  assert.equal(plan.status, "invalid");
  assert.ok(plan.problems.some(({ fieldId }) => fieldId === "field-slug"));
});

test("CMS rich text は安全な host adapter が無ければ未対応として返し、target 生成は原文属性を保持する", async () => {
  const model = schema(), source = item('<a href="/about" title="Read">海辺</a>');
  const withoutAdapter = await collectCmsLocalizationUnits(model, source, "en-US");
  assert.deepEqual(withoutAdapter.issues, [{ fieldId: "field-body", code: "RICH_TEXT_ADAPTER_REQUIRED" }]);
  const unsupportedStatus = cmsLocalizationStatus(createCmsLocalizationOverlay(withoutAdapter), withoutAdapter);
  assert.equal(unsupportedStatus.complete, false);
  assert.equal(unsupportedStatus.missing, 5);
  assert.equal(unsupportedStatus.issues, 1);
  const bodyUnitId = `cms.field.${Buffer.from("field-body").toString("base64url")}`;
  assert.ok(unsupportedStatus.details.some(({ unitId, state }) => unitId === bodyUnitId && state === "missing"));
  const omitted = materializeCmsLocalizedItem(createCmsLocalizationOverlay(withoutAdapter), withoutAdapter,
    { revision: "rev-en-0", fallback: "omit" });
  assert.equal(omitted.status, "omitted");
  assert.ok(omitted.missingFieldIds.includes("field-body"));
  const adapter = {
    parse: (html) => ({ value: { kind: "rich-text", children: [{ type: "element", id: "body-anchor", tag: "a", children: [{ type: "text", text: "海辺" }] }] }, sourceHtml: html }),
    serialize: (value, _field, sourceHtml) => {
      assert.equal(sourceHtml, '<a href="/about" title="Read">海辺</a>');
      return `<a href="/about" title="Read">${value.children[0].children[0].text}</a>`;
    }
  };
  const collection = await collectCmsLocalizationUnits(model, source, "en-US", { richText: adapter });
  const rich = collection.fields.find(({ identity }) => identity.fieldId === "field-body");
  assert.ok(rich);
  const overlay = editCmsLocalizedValue(createCmsLocalizationOverlay(collection), collection, { fieldId: "field-body", expectedVersion: 1,
    value: { kind: "rich-text", children: [{ type: "element", id: "body-anchor", tag: "a", children: [{ type: "text", text: "Seaside" }] }] } });
  assert.throws(() => materializeCmsLocalizedItem(overlay, collection,
    { revision: "rev-en-1", fallback: "source" }), /serializer is required/u);
  const materialized = materializeCmsLocalizedItem(overlay, collection, { revision: "rev-en-2", fallback: "source", richText: adapter });
  assert.equal(materialized.status, "ready");
  assert.equal(materialized.item.values["field-body"], '<a href="/about" title="Read">Seaside</a>');
  const changedHref = await collectCmsLocalizationUnits(model, item('<a href="/new-location" title="Read">海辺</a>'), "en-US", { richText: adapter });
  const previousRich = collection.fields.find(({ identity }) => identity.fieldId === "field-body");
  const currentRich = changedHref.fields.find(({ identity }) => identity.fieldId === "field-body");
  assert.notEqual(previousRich.sourceFingerprint, currentRich.sourceFingerprint);
});

test("CMS 翻訳は gallery の説明を画像ごとの単位にし、並べ替え・追加・削除で訳が別の画像に付かない (#909)", async () => {
  const base = schema();
  const model = parseCmsSchema({ ...base, collections: base.collections.map((collection) => collection.id === "posts" ? { ...collection,
    fields: [...collection.fields, { fieldId: "field-photos", key: "photos", label: "写真", type: "gallery", captionLabel: "説明", captionMaxLength: 40, placement: "main" }] } : collection) });
  const source = item("", "海辺の案内", "rev-ja-1", model);
  const [sea, hill, pier] = ["sea", "hill", "pier"].map((id) => ({ provider: "fixture", id }));
  const row = (image, caption) => ({ id: "", image, caption });
  const photos = (rows, revision = "rev-ja-2") => parseCmsItemRevision({ ...source, revision, values: { ...source.values, "field-photos": rows } }, model);
  const units = (rows, revision) => collectCmsLocalizationUnits(model, photos(rows, revision), "en-US");
  const captions = (collection) => collection.fields.filter(({ captionKey }) => captionKey !== undefined);
  const english = (collection, overlay) => materializeCmsLocalizedItem(overlay, collection, { revision: "rev-en", fallback: "source" })
    .item.values["field-photos"].map(({ caption }) => caption);

  // 説明の無いギャラリー（と画像の無い行）は、訳す単位を増やさない。
  const silent = await units([row(sea, ""), row(null, "画像の無い行")]);
  assert.deepEqual(silent.fields.map(({ unitId }) => unitId), (await collectCmsLocalizationUnits(model, source, "en-US")).fields.map(({ unitId }) => unitId));

  const first = await units([row(sea, "朝の海"), row(hill, "丘の道"), row(null, "画像の無い行"), row(pier, "")]);
  assert.deepEqual(captions(first).map(({ label, sourceValue, maxLength }) => [label, sourceValue, maxLength]),
    [["写真（1 件目の説明）", "朝の海", 40], ["写真（2 件目の説明）", "丘の道", 40]]);
  const translation = new Map([["朝の海", "Morning sea"], ["丘の道", "Hill road"]]);
  const overlay = applyAutomaticCmsTranslationResult(createCmsLocalizationOverlay(first), first, { schemaVersion: 1, resultId: "job-1",
    identity: first.identity, baseVersion: 1, values: first.fields.map((field) => ({ fieldId: field.identity.fieldId, captionKey: field.captionKey,
      sourceFingerprint: field.sourceFingerprint, value: translation.get(field.sourceValue) ?? field.sourceValue })) });
  assert.deepEqual(english(first, overlay), ["Morning sea", "Hill road", "画像の無い行", ""]);
  assert.equal(materializeCmsLocalizedItem(overlay, first, { revision: "rev-en", fallback: "omit" }).status, "ready");
  assert.throws(() => editCmsLocalizedValue(overlay, first, { fieldId: "field-photos", expectedVersion: overlay.version, value: "Which one" }),
    /unknown or non-localizable/u, "a gallery caption needs its captionKey");

  const moved = await units([row(pier, ""), row(hill, "丘の道"), row(sea, "朝の海")], "rev-ja-3");
  assert.equal(cmsLocalizationStatus(overlay, moved).missing, 0);
  assert.deepEqual(english(moved, overlay), ["", "Hill road", "Morning sea"]);

  const removed = await units([row(hill, "丘の道")], "rev-ja-4");
  assert.equal(cmsLocalizationStatus(overlay, removed).missing, 0);
  assert.deepEqual(english(removed, overlay), ["Hill road"]);

  // 足した画像の説明だけが未訳になる。
  const added = await units([row(pier, "桟橋"), row(sea, "朝の海"), row(hill, "丘の道")], "rev-ja-5");
  assert.equal(cmsLocalizationStatus(overlay, added).missing, 1);
  assert.deepEqual(materializeCmsLocalizedItem(overlay, added, { revision: "rev-en", fallback: "omit" }).missingFieldIds, ["field-photos"]);
  assert.deepEqual(english(added, overlay), ["桟橋", "Morning sea", "Hill road"]);

  // 説明を直すと、手の訳は残して確かめ直す。
  const hillUnit = captions(first)[1];
  const manual = editCmsLocalizedValue(overlay, first, { fieldId: "field-photos", captionKey: hillUnit.captionKey,
    expectedVersion: overlay.version, value: "The road over the hill" });
  const rewritten = await units([row(sea, "朝の海"), row(hill, "丘の上の道")], "rev-ja-6");
  assert.equal(cmsLocalizationStatus(manual, rewritten).reviewNeeded, 1);
  assert.equal(manual.entries.find(({ unitId }) => unitId === hillUnit.unitId).draftValue, "The road over the hill");

  // 同じ画像を2回置いた行は、別の単位。
  const twice = await units([row(sea, "朝の海"), row(sea, "夕方の海")], "rev-ja-7");
  assert.equal(new Set(captions(twice).map(({ unitId }) => unitId)).size, 2);
  assert.equal(captions(twice)[0].unitId, captions(first)[0].unitId);

  // 取り込みは説明の訳を持たないので、ほかの訳の無い欄と同じく原文を確認済みの訳にする。
  const draft = photos([row(sea, "朝の海")]);
  const { draft: imported } = await buildSiteImportCmsLocalization(model, null, draft,
    { targetLocale: "en", published: null, draft: { "field-title": { value: "Coastal guide", reviewed: true } } });
  const importedUnits = await collectCmsLocalizationUnits(model, draft, "en");
  assert.equal(cmsLocalizationStatus(imported, importedUnits).reviewed, importedUnits.fields.length);
  await assert.rejects(buildSiteImportCmsLocalization(model, null, draft,
    { targetLocale: "en", published: null, draft: { "field-photos": { value: "Sea", reviewed: true } } }));
});
