import assert from "node:assert/strict";
import { test } from "node:test";
import { findLayer } from "./editor-layer-fixtures.mjs";
import { JSDOM } from "jsdom";
import {
  acceptTranslationResult, adoptTranslationCandidate, collectLocalizationUnits, createLocalizationOverlay, editLocalizedValue,
  localizedValuesForDocument, materializeLocalizedPage, reviewLocalizedValue, validateLocalizedDocumentSave
} from "@niho/web/localization";

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: "https://editor.example.test" });
for (const key of ["window", "document", "HTMLElement", "HTMLInputElement", "Element", "Event", "MouseEvent"]) globalThis[key] = dom.window[key];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PageEditor } = await import("@niho/web/editor");
const flush = async (turns = 3) => { for (let index = 0; index < turns; index++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0))); };
async function waitForUi(condition, message) {
  const deadline = Date.now() + 5000;
  while (!condition() && Date.now() < deadline) await flush(1);
  assert.ok(condition(), message);
}
// 訳文の保存は送信の前にハッシュ計算を待つので、画面更新を数回回すだけでは終わらないことがある。
const waitForSaved = () => waitForUi(() => [...document.querySelectorAll('[role="status"]')].some((node) => node.textContent.startsWith("保存済み")),
  "訳文の非同期検証と保存が完了する");
const button = (text) => [...document.querySelectorAll("button")].find((node) => node.textContent === text) ?? (() => { const id = / · ([^ ]+)$/.exec(text)?.[1]; return id ? document.querySelector(`[data-node-id="${id}"] button.e-layer`) : undefined; })();
async function click(text) {
  const press = async (target) => { await act(async () => target.click()); await flush(); };
  const target = text.includes(" · ") ? await findLayer(() => button(text), press) : button(text);
  assert.ok(target, text);
  await press(target);
}
async function showInspector(value) {
  const target = document.querySelector('select[aria-label="編集する対象"]'); assert.ok(target, "inspector selector");
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value").set.call(target, value);
    target.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  });
  await flush();
}
const showLocalization = () => showInspector("localization");
const selectInspectorTab = async (value) => {
  const target = [...document.querySelectorAll('[role="tab"]')].find((node) => node.textContent === value); assert.ok(target, value);
  await act(async () => target.click()); await flush();
};
const tool = (text) => [...document.querySelectorAll(".e-tools button")].find((node) => node.querySelector("small")?.textContent === text);
async function clickTool(text) { const target = tool(text); assert.ok(target, text); await act(async () => target.click()); await flush(); }
const input = (text) => [...document.querySelectorAll("label")].find((node) => node.querySelector("span")?.textContent === text)?.querySelector("input,textarea,select");
async function change(target, value) {
  assert.ok(target);
  await act(async () => {
    const prototype = target.tagName === "TEXTAREA" ? dom.window.HTMLTextAreaElement.prototype : target.tagName === "SELECT" ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(target, value);
    target.dispatchEvent(new dom.window.Event(target.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  if (target.tagName !== "SELECT") await act(async () => target.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true })));
  await flush();
}
async function typeWithoutBlur(target, value) {
  assert.ok(target);
  await act(async () => { Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(target, value); target.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  await flush();
}
const config = (siteId, sourceLocale) => ({ schemaVersion: 1, siteId, sourceLocale, defaultLocale: sourceLocale, enabledLocales: sourceLocale === "ja" ? ["ja", "en"] : ["en", "ja"],
  documentLocales: { ja: "ja-JP", en: "en-US" }, glossaryVersion: "demo-g1", contextVersion: "demo-c1" });
const sourcePage = (siteId, pageId, locale, title) => ({ schemaVersion: 1, siteId, pageId, locale, revision: 1, title, meta: { ogImage: { src: `/${siteId}-og-source.webp`, alt: "OG" } }, tokens: { ink: { type: "color", value: "#17382d" } }, body: [
  { type: "element", id: "hero", tag: "section", style: { base: { color: { token: "ink" }, padding: 24 } }, children: [
    { type: "element", id: "heading", tag: "h1", children: [{ type: "text", text: locale.startsWith("ja") ? "海辺で暮らす" : "Live by the sea" }] },
    { type: "element", id: "lead", tag: "p", children: [{ type: "text", text: locale.startsWith("ja") ? "詳しくは" : "Read " }, { type: "element", id: "details", tag: "a", attrs: { href: "/details" }, children: [{ type: "text", text: locale.startsWith("ja") ? "こちら" : "details" }] }] },
    { type: "element", id: "photo", tag: "img", asset: { provider: "uploads", id: "main" }, attrs: { alt: locale.startsWith("ja") ? "海の写真" : "Sea" }, children: [] },
    { type: "element", id: "urlPhoto", tag: "img", attrs: { src: `/${siteId}-source.webp`, srcSet: `/${siteId}-source-2x.webp`, alt: locale.startsWith("ja") ? "URLの海" : "URL sea", width: 640, height: 360 }, children: [] }
  ] }
] });
function assignNodeName(document, id, name) {
  const pending = [...document.body];
  while (pending.length) {
    const node = pending.pop();
    if (node.type === "text") continue;
    if (node.id === id) { node.name = name; return; }
    if (node.type === "element") pending.push(...node.children);
  }
  throw new Error(`Missing node ${id}`);
}
const translateRich = (value) => ({ ...value, children: value.children.map(function map(node) { return node.type === "text" ? { ...node, text: node.text ? `訳:${node.text}` : node.text } : { ...node, children: node.children.map(map) }; }) });
async function localizedSite(siteId, sourceLocale, labels) {
  const cfg = config(siteId, sourceLocale), sourceDocument = sourcePage(siteId, "home", cfg.documentLocales[sourceLocale], labels.source);
  const collection = await collectLocalizationUnits(cfg, sourceDocument, sourceLocale === "ja" ? "en" : "ja");
  let overlay = createLocalizationOverlay(collection);
  for (const unit of collection.units.filter((entry) => entry.scope === "page")) {
    const value = unit.field === "meta.ogImage.src" ? { kind: "image-url", src: `/${siteId}-og-localized.webp` }
      : unit.field === "node.urlPhoto.asset" ? { kind: "image-url", src: `/${siteId}-localized.webp` }
      : unit.kind === "asset" ? { kind: "asset", asset: { provider: "uploads", id: `${siteId}-localized` } }
      : unit.kind === "rich-text" ? translateRich(unit.sourceValue) : unit.unitId === "page.title" ? labels.manual : `訳:${unit.sourceValue}`;
    overlay = editLocalizedValue(overlay, collection, { unitId: unit.unitId, value, expectedVersion: overlay.version });
  }
  overlay = acceptTranslationResult(overlay, collection, { schemaVersion: 1, resultId: `${siteId}Candidate`, siteId, pageId: "home", sourceLocale,
    targetLocale: sourceLocale === "ja" ? "en" : "ja", baseVersion: overlay.version, values: [{ unitId: "page.title", sourceFingerprint: collection.units.find((unit) => unit.unitId === "page.title").sourceFingerprint, value: labels.candidate }] });
  const targetDocument = (await materializeLocalizedPage(cfg, sourceDocument, collection, overlay)).document;
  return { cfg, sourceDocument, targetDocument, collection, overlay, labels, documentVersion: 1, localizationVersion: 1, siteVersion: 1, job: { state: "failed", message: "合成した失敗" } };
}
async function setup({ conflictOnce = false, conflictSourceChange = false, rejectCommandOnce = false, delayedRead = false, delayedSites = false, delayedSite = false, delayedSiteAfterFirst = false, rejectSiteOnce = false, rejectPageOnce = false, unsupportedLocale = false, extraPublicPage = false, recovery, localeRelease, versionHistory = false, readOnlySource = false, readOnlyTarget = false, previewComponent, initialTarget, pageTranslationUnavailable = false, hostSourceLocale = false, declaredSourceLocale = false, legacyTargetReview, namedNodes = false, siteStyles = false, pageTranslationState = "review-needed" } = {}) {
  const kamakura = await localizedSite("kamakura", "ja", { source: "鎌倉ホーム", manual: "Manual Kamakura", candidate: "Candidate Kamakura" });
  if (namedNodes) for (const state of [kamakura]) for (const page of [state.sourceDocument, state.targetDocument]) assignNodeName(page, "details", "翻訳対象リンク");
  if (hostSourceLocale) kamakura.sourceDocument.locale = "ja";
  if (legacyTargetReview !== undefined) kamakura.sourceDocument.meta = { ...kamakura.sourceDocument.meta, targetReviewBeforePublish: legacyTargetReview };
  const experience = await localizedSite("experience", "en", { source: "Experience home", manual: "体験（手修正）", candidate: "体験（翻訳案）" });
  const sites = { kamakura, experience }, calls = { saves: [], commands: [], siteReads: 0, pageReads: 0 }; let conflict = conflictOnce, rejectCommand = rejectCommandOnce, delayedResolve, delayedSitesResolve, delayedSiteResolve, failSite = rejectSiteOnce, failPage = rejectPageOnce;
  const stateFor = (target) => sites[target.siteId], isSource = (state, target) => target.locale === state.sourceDocument.locale;
  const readPage = async (target, signal) => {
    calls.pageReads++;
    if (failPage) { failPage = false; throw new Error("synthetic page failure"); }
    const state = stateFor(target);
    if (delayedRead) await new Promise((resolve) => { delayedResolve = resolve; signal.addEventListener("abort", resolve, { once: true }); });
    return { sourceDocument: { ...structuredClone(state.sourceDocument), locale: state.cfg.documentLocales[state.cfg.sourceLocale] }, sourceVersion: `source-${state.sourceDocument.revision}`, overlay: structuredClone(state.overlay), version: `loc-${state.localizationVersion}`, job: structuredClone(state.job) };
  };
  const adapter = {
    listSites: async (signal) => { if (delayedSites) await new Promise((resolve) => { delayedSitesResolve = resolve; signal.addEventListener("abort", resolve, { once: true }); });
      return [{ id: "kamakura", name: "鎌倉", domains: ["https://kamakura.example"] }, { id: "experience", name: "Experience", domains: ["https://experience.example"] }]; },
    listPages: async (siteId) => [{ siteId, pageId: "home", locale: unsupportedLocale && siteId === "kamakura" ? "fr-FR" : sites[siteId].sourceDocument.locale, title: sites[siteId].labels.source }],
    readDocument: async (target) => { const state = stateFor(target), source = isSource(state, target), value = structuredClone(source ? state.sourceDocument : state.targetDocument); if (unsupportedLocale && target.locale === "fr-FR") value.locale = target.locale; return { document: value, version: `doc-${state.documentVersion}`,
      ...((readOnlySource && source || readOnlyTarget && !source) ? { readOnly: { reason: source ? "業務公開テキストの原文は既存の業務編集画面が正本です。" : "この派生原稿はホスト側で固定されています。", editUrl: "/staff/business/public-text", editLabel: "業務原稿を編集" } } : {}) }; },
    ...(siteStyles ? { readSiteSettings: async () => ({ settings: { tokens: { ink: { type: "color", value: "#17382d" } } }, version: "styles-draft-1" }) } : {}),
    saveDraft: async (request) => {
      calls.saves.push(structuredClone(request)); const state = stateFor(request.target);
      if (isSource(state, request.target)) state.sourceDocument = { ...structuredClone(request.document), revision: state.sourceDocument.revision + 1 };
      else {
        assert.ok(request.localization); const validated = await validateLocalizedDocumentSave(state.cfg, state.sourceDocument, request.document);
        const values = localizedValuesForDocument(request.document, state.collection);
        for (const unit of state.collection.units.filter((entry) => entry.scope === "page")) {
          const entry = state.overlay.entries.find((item) => item.unitId === unit.unitId);
          if (JSON.stringify(entry?.draftValue) !== JSON.stringify(values[unit.unitId])) state.overlay = editLocalizedValue(state.overlay, state.collection, { unitId: unit.unitId, value: values[unit.unitId], expectedVersion: state.overlay.version });
        }
        state.targetDocument = { ...validated.document, revision: state.targetDocument.revision + 1 }; state.localizationVersion++;
      }
      state.documentVersion++; return { status: "saved", version: `doc-${state.documentVersion}`, revision: (isSource(state, request.target) ? state.sourceDocument : state.targetDocument).revision };
    },
    prepareRelease: async (request) => ({ ...request, confirmationToken: "demo", domain: "https://example.test", changes: [] }),
    release: async () => ({ status: "conflict" }),
    ...(namedNodes ? { discoverPageNodeNames: async () => true } : {}),
    ...(versionHistory ? { listRevisions: async () => ({ entries: [] }) } : {}),
    localization: {
      ...(declaredSourceLocale ? { sourceDocumentLocale: (siteId) => siteId === "kamakura" ? "ja" : undefined } : {}),
      ...(pageTranslationUnavailable ? { requestPageTranslation: false } : {}),
      readSite: async (siteId, signal) => { calls.siteReads++; if (failSite) { failSite = false; throw new Error("synthetic site failure"); }
        if (delayedSite || delayedSiteAfterFirst && calls.siteReads > 1) await new Promise((resolve) => { delayedSiteResolve = resolve; signal.addEventListener("abort", resolve, { once: true }); });
        const state = sites[siteId]; return { config: structuredClone(state.cfg), version: `site-${state.siteVersion}`, job: structuredClone(state.job), pages: [
        { siteId, pageId: "home", title: state.labels.source, path: "/", locales: { ja: { state: state.cfg.sourceLocale === "ja" ? "source" : siteId === "kamakura" ? pageTranslationState : "review-needed" }, en: { state: state.cfg.sourceLocale === "en" ? "source" : siteId === "kamakura" ? pageTranslationState : "review-needed" } } },
        ...(extraPublicPage && siteId === "kamakura" ? [{ siteId, pageId: "newSourceOnly", title: "New source page", path: "/new", locales: { ja: { state: "source", published: true }, en: { state: "missing", published: false } } }] : [])
      ] }; },
      readPage,
      command: async (request) => {
        calls.commands.push(structuredClone(request)); const state = stateFor(request.target);
        if (rejectCommand) { rejectCommand = false; throw new Error("synthetic command failure"); }
        if (conflict) {
          conflict = false;
          if (conflictSourceChange) {
            const currentUnit = state.collection.units.find((unit) => unit.unitId === request.unitId);
            state.overlay = editLocalizedValue(state.overlay, state.collection, { unitId: currentUnit.unitId, value: "Remote accepted", expectedVersion: state.overlay.version });
            state.overlay = reviewLocalizedValue(state.overlay, state.collection, { unitId: currentUnit.unitId, expectedVersion: state.overlay.version });
            state.sourceDocument = { ...state.sourceDocument, revision: state.sourceDocument.revision + 1, title: "Remote source title" };
            state.collection = await collectLocalizationUnits(state.cfg, state.sourceDocument, state.cfg.sourceLocale === "ja" ? "en" : "ja");
            state.targetDocument = (await materializeLocalizedPage(state.cfg, state.sourceDocument, state.collection, state.overlay)).document;
            state.localizationVersion++; state.documentVersion++;
          }
          return { status: "conflict" };
        }
        if (request.expectedVersion !== `loc-${state.localizationVersion}` || request.expectedOverlayVersion !== state.overlay.version) return { status: "conflict" };
        if (request.action === "set-value") {
          const unit = state.collection.units.find((item) => item.unitId === request.unitId), entry = state.overlay.entries.find((item) => item.unitId === request.unitId);
          if (!unit || request.sourceFingerprint !== unit.sourceFingerprint || request.expectedEntryVersion !== (entry?.version ?? 0)) return { status: "conflict" };
          state.overlay = editLocalizedValue(state.overlay, state.collection, { unitId: request.unitId, value: request.value, expectedVersion: state.overlay.version });
          state.targetDocument = (await materializeLocalizedPage(state.cfg, state.sourceDocument, state.collection, state.overlay)).document; state.documentVersion++;
        } else if (request.action === "adopt-candidate") state.overlay = adoptTranslationCandidate(state.overlay, state.collection, { unitId: request.unitId, expectedVersion: state.overlay.version, candidateVersion: request.candidateVersion });
        else if (request.action === "review-current") state.overlay = reviewLocalizedValue(state.overlay, state.collection, { unitId: request.unitId, expectedVersion: state.overlay.version });
        else state.job = { state: "queued" };
        state.localizationVersion++;
        if (request.action === "adopt-candidate") state.targetDocument = (await materializeLocalizedPage(state.cfg, state.sourceDocument, state.collection, state.overlay)).document;
        return { status: "applied", version: `loc-${state.localizationVersion}` };
      },
      requestSiteTranslation: async ({ siteId }) => { const state = sites[siteId]; state.siteVersion++; state.job = { state: "queued" }; return { status: "applied", version: `site-${state.siteVersion}` }; }
    }
  };
  if (localeRelease) Object.assign(adapter.localization, localeRelease);
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  await act(async () => root.render(createElement(PageEditor, { adapter, ...(recovery ? { recovery } : {}), ...(previewComponent ? { previewComponent } : {}), ...(initialTarget ? { initialTarget } : {}) }))); await flush(6);
  return { sites, calls, adapter, resolveDelayed: () => delayedResolve?.(), resolveDelayedSites: () => delayedSitesResolve?.(), resolveDelayedSite: () => delayedSiteResolve?.(),
    rerenderAdapter: async (next) => { await act(async () => root.render(createElement(PageEditor, { adapter: next, ...(recovery ? { recovery } : {}), ...(previewComponent ? { previewComponent } : {}) }))); await flush(4); },
    cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}

test("initialTarget opens the translated language on the canvas", async () => {
  const app = await setup({ initialTarget: { siteId: "kamakura", pageId: "home", locale: "en-US" } });
  try {
    await waitForUi(() => document.querySelector('.e-language-selector [aria-pressed="true"]')?.textContent?.includes("English"), "English is selected from the initial target");
    assert.equal(document.querySelector('.e-language-selector [aria-pressed="true"]')?.textContent, "English");
  } finally { await app.cleanup(); }
});

test("translated page localization reads once with a stable saved style revision", async () => {
  const app = await setup({ siteStyles: true, initialTarget: { siteId: "kamakura", pageId: "home", locale: "en-US" } });
  try {
    await waitForUi(() => document.querySelector('.e-language-selector [aria-pressed="true"]')?.textContent?.includes("English") && app.calls.pageReads > 0,
      "translated page and saved styles finish loading");
    await flush(5);
    assert.equal(app.calls.pageReads, 1, "a stable saved style revision must not restart the localization load effect");
  } finally { await app.cleanup(); }
});

test("host source locale opens, saves, and survives switching back from the explicit translation locale", async () => {
  const app = await setup({ hostSourceLocale: true });
  try {
    await waitForUi(() => document.querySelector('.e-language-selector [aria-pressed="true"]')?.textContent === "日本語", "host source language is selected");
    assert.equal(input("ページタイトル").disabled, false);
    assert.equal(button("公開").disabled, false);
    await change(input("ページタイトル"), "保存できる鎌倉ページ");
    await click("下書き保存");
    assert.equal(app.calls.saves.at(-1).target.locale, "ja");
    assert.equal(app.sites.kamakura.sourceDocument.locale, "ja");
    await click("English");
    await waitForUi(() => document.querySelector('.e-language-selector [aria-pressed="true"]')?.textContent === "English", "translation opens");
    await click("日本語");
    await waitForUi(() => document.querySelector('.e-language-selector [aria-pressed="true"]')?.textContent === "日本語", "host source reopens");
    assert.equal(input("ページタイトル").value, "保存できる鎌倉ページ");
    assert.equal(button("公開").disabled, false);
    assert.equal(document.body.textContent.includes("文書の言語がサイトの明示設定にありません"), false);
  } finally { await app.cleanup(); }
});

test("page translation capability can be explicitly unavailable without pretending the request succeeded", async () => {
  const app = await setup({ pageTranslationUnavailable: true, initialTarget: { siteId: "kamakura", pageId: "home", locale: "en-US" } });
  try {
    await waitForUi(() => document.querySelector('.e-language-selector [aria-pressed="true"]')?.textContent?.includes("English"), "English is selected");
    await showLocalization();
    assert.match(document.querySelector(".e-localization-panel").textContent, /自動翻訳は翻訳画面から依頼します/u);
    assert.equal(button("翻訳を再試行"), undefined);
    assert.equal(app.calls.commands.length, 0);
  } finally { await app.cleanup(); }
});

test("localized rich-text edits preserve inherited node names", async () => {
  const app = await setup({ namedNodes: true, initialTarget: { siteId: "kamakura", pageId: "home", locale: "en-US" } });
  try {
    await waitForUi(() => document.querySelector('.e-language-selector [aria-pressed="true"]')?.textContent === "English", "English translation is selected");
    const frame = document.querySelector('iframe[title="ページのライブキャンバス"]'), lead = frame?.contentDocument.querySelector('[data-nw-node="lead"]');
    assert.ok(frame && lead);
    await act(async () => lead.dispatchEvent(new frame.contentWindow.MouseEvent("dblclick", { bubbles: true, cancelable: true })));
    await flush(); assert.equal(lead.contentEditable, "true");
    lead.firstChild.textContent = "Translated ";
    await act(async () => lead.dispatchEvent(new frame.contentWindow.KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true })));
    await flush();
    const translatedLead = app.sites.kamakura.targetDocument.body[0].children.find((node) => node.id === "lead");
    assert.equal(translatedLead.children.find((node) => node.id === "details").name, "翻訳対象リンク");
    assert.equal(button("下書き保存").disabled, false);
    await click("下書き保存");
    await waitForSaved();
    const savedLead = app.calls.saves.at(-1).document.body[0].children.find((node) => node.id === "lead");
    assert.equal(savedLead.children.find((node) => node.id === "details").name, "翻訳対象リンク");
    assert.equal(savedLead.children[0].text, "Translated ");
  } finally { await app.cleanup(); }
});

async function setupSharedComponents() {
  const cfg = config("shared", "ja"), components = { schemaVersion: 1, siteId: "shared", revision: 1, tokens: {}, components: [{
    id: "header", name: "共通ヘッダー", kind: "header", version: 1,
    root: { type: "element", id: "headerRoot", tag: "header", children: [
      { type: "element", id: "sharedText", tag: "p", children: [{ type: "text", text: "共有原文" }] },
      { type: "element", id: "sharedRich", tag: "p", children: [{ type: "text", text: "海の" }, { type: "element", id: "sharedMark", tag: "strong", children: [{ type: "text", text: "近く" }] }, { type: "element", id: "sharedLink", tag: "a", attrs: { href: "/about" }, children: [{ type: "text", text: "詳しく" }] }] },
      { type: "element", id: "sharedImage", tag: "img", asset: { provider: "uploads", id: "shared-source" }, attrs: { alt: "" }, children: [] }
    ] }
  }] };
  const source = (pageId, title) => ({ schemaVersion: 1, siteId: "shared", pageId, locale: "ja-JP", revision: 1, title, meta: { ogImage: { asset: { provider: "uploads", id: "og-source" }, alt: "" } }, tokens: {}, body: [
    { type: "instance", id: `${pageId}HeaderA`, component: "header" }, { type: "element", id: `${pageId}Main`, tag: "main", children: [] }, { type: "instance", id: `${pageId}HeaderB`, component: "header" }
  ] });
  const pages = new Map();
  for (const [pageId, title] of [["home", "ホーム"], ["about", "About"]]) {
    const sourceDocument = source(pageId, title), collection = await collectLocalizationUnits(cfg, sourceDocument, "en", { components }); let overlay = createLocalizationOverlay(collection);
    overlay = editLocalizedValue(overlay, collection, { unitId: "component.header.node.sharedText.text", value: "Shared draft", expectedVersion: overlay.version });
    const unit = collection.units.find((item) => item.unitId === "component.header.node.sharedText.text");
    overlay = acceptTranslationResult(overlay, collection, { schemaVersion: 1, resultId: `candidate_${pageId}`, siteId: "shared", pageId, sourceLocale: "ja", targetLocale: "en", baseVersion: overlay.version,
      values: [{ unitId: unit.unitId, sourceFingerprint: unit.sourceFingerprint, value: "Shared candidate" }] });
    pages.set(pageId, { source: sourceDocument, collection, overlay, target: (await materializeLocalizedPage(cfg, sourceDocument, collection, overlay, { components })).document, documentVersion: 1, localizationVersion: 1 });
  }
  const pageFor = (target) => pages.get(target.pageId), calls = [], librarySaves = []; let libraryVersion = 1, siteReads = 0;
  const pickedAsset = { provider: "uploads", id: "shared-target", siteId: "shared", kind: "image", status: "ready", name: "言語別の共有画像", mimeType: "image/png", bytes: 100, width: 100, height: 50, alt: "", version: "1", updatedAt: "2026-10-21T00:00:00.000Z" };
  const assets = {
    listAssets: async () => ({ assets: [pickedAsset], folders: [] }), uploadAsset: async () => ({ status: "rejected", reason: "permission" }), updateAsset: async () => ({ status: "rejected", reason: "permission" }),
    listAssetUsages: async () => [], deleteAsset: async () => ({ status: "rejected", reason: "permission" }),
    resolveAssets: async ({ references }) => Object.fromEntries(references.map((reference) => [`${reference.provider}:${reference.id}`, { src: `/${reference.id}.png`, width: 100, height: 50 }]))
  };
  const adapter = {
    listSites: async () => [{ id: "shared", name: "Shared", domains: ["https://shared.example"] }],
    listPages: async () => [...pages.entries()].map(([pageId, page]) => ({ siteId: "shared", pageId, locale: "ja-JP", title: page.source.title })),
    readDocument: async (target) => { const page = pageFor(target); return { document: structuredClone(target.locale === "ja-JP" ? page.source : page.target), version: `doc-${page.documentVersion}` }; },
    saveDraft: async () => ({ status: "conflict" }), prepareRelease: async (request) => ({ ...request, confirmationToken: "x", domain: "https://shared.example", changes: [] }), release: async () => ({ status: "conflict" }),
    components: {
      readLibrary: async () => ({ library: structuredClone(components), version: `lib-${libraryVersion}` }),
      saveLibrary: async (request) => {
        librarySaves.push(structuredClone(request));
        const revision = request.library.revision + 1;
        Object.assign(components, structuredClone({ ...request.library, revision })); libraryVersion++;
        return { status: "saved", version: `lib-${libraryVersion}`, revision };
      },
      listUsage: async () => []
    },
    localization: {
      readSite: async () => { siteReads++; return { config: structuredClone(cfg), version: `site-${libraryVersion}`, pages: [...pages.entries()].map(([pageId, page]) => ({ siteId: "shared", pageId, title: page.source.title, locales: { ja: { state: "source" }, en: { state: "review-needed" } } })) }; },
      readPage: async (target) => { const page = pageFor(target); return { sourceDocument: structuredClone(page.source), sourceVersion: `source-1-lib-${libraryVersion}`, overlay: structuredClone(page.overlay), version: `loc-${page.localizationVersion}` }; },
      command: async (request) => {
        calls.push(structuredClone(request)); const page = pageFor(request.target), unit = page.collection.units.find((item) => item.unitId === request.unitId);
        if (request.expectedSourceVersion !== `source-1-lib-${libraryVersion}` || request.expectedVersion !== `loc-${page.localizationVersion}` || request.expectedOverlayVersion !== page.overlay.version) return { status: "conflict" };
        if (request.action === "set-value") {
          const entry = page.overlay.entries.find((item) => item.unitId === unit.unitId);
          if (request.sourceFingerprint !== unit.sourceFingerprint || request.expectedEntryVersion !== (entry?.version ?? 0)) return { status: "conflict" };
          page.overlay = editLocalizedValue(page.overlay, page.collection, { unitId: unit.unitId, value: request.value, expectedVersion: page.overlay.version });
        } else if (request.action === "adopt-candidate") page.overlay = adoptTranslationCandidate(page.overlay, page.collection, { unitId: unit.unitId, expectedVersion: page.overlay.version, candidateVersion: request.candidateVersion });
        else if (request.action === "review-current") page.overlay = reviewLocalizedValue(page.overlay, page.collection, { unitId: unit.unitId, expectedVersion: page.overlay.version });
        if (unit.scope === "shared-component") {
          const current = page.overlay.entries.find((item) => item.unitId === unit.unitId);
          for (const other of pages.values()) if (other !== page) {
            other.overlay = editLocalizedValue(other.overlay, other.collection, { unitId: unit.unitId, value: current.draftValue, expectedVersion: other.overlay.version });
            if (request.action === "review-current") other.overlay = reviewLocalizedValue(other.overlay, other.collection, { unitId: unit.unitId, expectedVersion: other.overlay.version });
            other.localizationVersion++;
          }
        }
        page.target = (await materializeLocalizedPage(cfg, page.source, page.collection, page.overlay, { components })).document; page.localizationVersion++; page.documentVersion++;
        return { status: "applied", version: `loc-${page.localizationVersion}` };
      }
    }
  };
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  await act(async () => root.render(createElement(PageEditor, { adapter, assets }))); await flush(6);
  return { pages, components, calls, librarySaves, get siteReads() { return siteReads; }, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}

test("the retired per-page target review setting is not shown, and a stored false value is kept on save", async () => {
  const app = await setup({ legacyTargetReview: false });
  try {
    await showInspector("page");
    assert.equal(document.body.textContent.includes("サブ言語は確認してから公開"), false, "the review toggle was retired on 2026-11-12");
    assert.equal([...document.querySelectorAll("label.e-check")].some((node) => node.textContent.includes("確認")), false);
    await change(input("ページタイトル"), "鎌倉ホーム（更新）");
    await click("下書き保存");
    assert.equal(app.calls.saves[0].document.title, "鎌倉ホーム（更新）");
    assert.equal(app.calls.saves[0].document.meta.targetReviewBeforePublish, false, "the old value, including false, is kept as is");
  } finally { await app.cleanup(); }

  const target = await setup({ initialTarget: { siteId: "kamakura", pageId: "home", locale: "en-US" } });
  try {
    await showInspector("page");
    assert.equal(document.body.textContent.includes("サブ言語は確認してから公開"), false);
    assert.equal([...document.querySelectorAll("label.e-check")].some((node) => node.textContent.includes("ヘッダー・フッターを表示しない")), false,
      "the source-only frame setting is hidden in translated page mode");
  } finally { await target.cleanup(); }
});

test("same logical page switches locale through the dirty guard, saves real target content and keeps source unchanged", async () => {
  const app = await setup();
  try {
    assert.ok(button("日本語")); assert.ok(button("English"));
    await clickTool("ページ");
    assert.equal([...document.querySelectorAll(".e-page-name")].filter((node) => node.textContent === "鎌倉ホーム").length, 1);
    assert.equal(document.querySelector(".e-page-translation-state").textContent, "日本語の方が新しい", "日本語が更新された英語ページの状態を一覧に出す");
    assert.ok(!document.body.textContent.includes("EN 翻訳済み"));
    await click("ページ"); await typeWithoutBlur(input("ページタイトル"), "入力途中の原文");
    await click("English"); assert.ok(document.querySelector('[role="dialog"]')); await click("編集を続ける");
    assert.equal(input("ページタイトル").value, "入力途中の原文");
    await act(async () => input("ページタイトル").dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }))); await flush();
    await click("English"); await click("保存して移動"); await flush(5);
    assert.equal(input("ページタイトル").value, "Manual Kamakura");
    assert.equal(tool("スタイル").disabled, true); assert.ok(button("元に戻す").disabled);
    await click("h1 · heading"); await change(input("テキスト"), "Edited target heading");
    await waitForUi(() => !button("下書き保存").disabled, "訳文の変更が保存可能になる");
    await click("下書き保存");
    await waitForSaved();
    assert.equal(app.sites.kamakura.sourceDocument.body[0].children[0].children[0].text, "海辺で暮らす");
    assert.equal(app.sites.kamakura.targetDocument.body[0].children[0].children[0].text, "Edited target heading");
    assert.ok(app.calls.saves.at(-1).localization.expectedSourceVersion.startsWith("source-"));
    await clickTool("レイヤー"); await click("a · details"); await selectInspectorTab("設定"); assert.equal(input("リンク先 URL").disabled, true); assert.ok(document.body.textContent.includes("共通デザインは原文側で編集"));
    await change([...document.querySelectorAll('select[aria-label="編集するサイト"]')][0], "experience"); await flush(6);
    assert.ok(button("English")); assert.ok(button("日本語")); assert.equal(input("ページタイトル").value, "Experience home");
  } finally { await app.cleanup(); }
});

test("the page list shows the three translation states when Japanese is selected", async () => {
  for (const [pageTranslationState, label] of [["missing", "未翻訳"], ["reviewed", "英語あり"]]) {
    const app = await setup({ pageTranslationState });
    try {
      await clickTool("ページ");
      assert.equal(document.querySelector(".e-page-translation-state")?.textContent, label);
    } finally { await app.cleanup(); }
  }
});

test("source draft save refreshes site localization status once without waiting for translation", async () => {
  const app = await setup();
  try {
    const initialReads = app.calls.siteReads;
    await change(input("ページタイトル"), "新しい原文"); await click("下書き保存"); await flush(7);
    assert.equal(app.calls.saves.length, 1); assert.equal(app.calls.siteReads, initialReads + 1);
  } finally { await app.cleanup(); }
});

test("URL画像の手修正は親bufferでcancel・離脱guard・409再試行を保ち、target canvasだけを更新する", async () => {
  const app = await setup({ conflictOnce: true });
  try {
    await click("English"); await flush(5); await showLocalization();
    const section = document.querySelector('[data-unit-id="page.node.urlPhoto.asset"]'); assert.ok(section);
    const url = [...section.querySelectorAll("label")].find((label) => label.querySelector("span")?.textContent === "言語別の画像 URL")?.querySelector("input");
    const save = [...section.querySelectorAll("button")].find((node) => node.textContent === "URLを保存"), cancel = [...section.querySelectorAll("button")].find((node) => node.textContent === "入力を取り消す");
    const frameImage = () => document.querySelector("iframe").contentDocument.querySelector('[data-nw-node="urlPhoto"]');
    // キャンバスは root-relative な URL をサイトの公開 origin で解決して表示する。入力欄と文書は root-relative のまま。
    const origin = "https://kamakura.example", docSrc = (src) => src.startsWith(origin) ? src.slice(origin.length) : src;
    const accepted = frameImage().getAttribute("src"), acceptedAlt = frameImage().getAttribute("alt");
    await change(url, "/manual-cancel.webp"); assert.equal(frameImage().getAttribute("src"), accepted);
    const unload = new dom.window.Event("beforeunload", { cancelable: true }); window.dispatchEvent(unload); assert.equal(unload.defaultPrevented, true);
    await click("日本語"); assert.ok(document.querySelector('[role="dialog"]')); await click("編集を続ける"); assert.equal(url.value, "/manual-cancel.webp");
    await act(async () => cancel.click()); await flush(); assert.equal(url.value, docSrc(accepted));
    await change(url, "/manual-target.webp"); await act(async () => save.click()); await flush(7);
    assert.ok(document.body.textContent.includes("409")); assert.equal(url.value, "/manual-target.webp"); assert.equal(frameImage().getAttribute("src"), accepted);
    await act(async () => save.click()); await flush(8);
    assert.equal(frameImage().getAttribute("src"), origin + "/manual-target.webp"); assert.equal(frameImage().getAttribute("alt"), acceptedAlt);
    assert.equal(app.sites.kamakura.sourceDocument.body[0].children.find((node) => node.id === "urlPhoto").attrs.src, "/kamakura-source.webp");
    assert.deepEqual(app.calls.commands.filter((entry) => entry.action === "set-value").at(-1).value, { kind: "image-url", src: "/manual-target.webp" });
    const responsive = () => document.querySelector('[data-unit-id="page.node.urlPhoto.asset"]').querySelectorAll("input")[1];
    const saveUrl = () => [...document.querySelector('[data-unit-id="page.node.urlPhoto.asset"]').querySelectorAll("button")].find((node) => node.textContent === "URLを保存");
    await change(responsive(), "/manual-2x.webp"); await act(async () => saveUrl().click()); await flush(8);
    assert.equal(frameImage().getAttribute("srcset"), origin + "/manual-2x.webp");
    await change(responsive(), ""); await act(async () => saveUrl().click()); await flush(8);
    assert.equal(frameImage().hasAttribute("srcset"), false);
    assert.deepEqual(app.calls.commands.filter((entry) => entry.action === "set-value").at(-1).value, { kind: "image-url", src: "/manual-target.webp" });
    assert.equal(document.querySelector('[data-unit-id="page.meta.ogImage.src"]').querySelectorAll("input").length, 1);
    const current = document.querySelector('[data-unit-id="page.node.urlPhoto.asset"]');
    assert.equal([...current.querySelectorAll("button")].some((node) => node.textContent.includes("確認済み")), false, "the retired review action is not offered");
    assert.match(current.querySelector(".e-section-head").textContent, /英語あり/, "a replaced image for the current source counts as translated");
    assert.doesNotMatch(current.textContent, /確認済み|未確認/);
    await click("日本語"); await flush(7); assert.equal(frameImage().getAttribute("src"), origin + "/kamakura-source.webp");
  } finally { await app.cleanup(); }
});

test("read-only original policy stays on its snapshot while the Japanese derivative remains editable", async () => {
  const app = await setup({ readOnlySource: true });
  try {
    assert.ok(document.body.textContent.includes("原文（読み取り専用）")); assert.equal(input("ページタイトル").disabled, true);
    await clickTool("ページ"); await change(document.querySelector('select[aria-label="編集するサイト"]'), "experience"); await flush(7);
    assert.ok(document.body.textContent.includes("原文（読み取り専用）")); assert.equal(button("English").disabled, true);
    await click("日本語"); await flush(7);
    assert.equal(document.body.textContent.includes("原文（読み取り専用）"), false); assert.equal(input("ページタイトル").disabled, false);
    await change(input("ページタイトル"), "編集できる日本語派生原稿"); assert.equal(button("下書き保存").disabled, false);
    assert.equal(app.sites.experience.sourceDocument.title, "Experience home");
  } finally { await app.cleanup(); }
});

test("a target is read-only only when its own snapshot carries the policy", async () => {
  const app = await setup({ readOnlyTarget: true });
  try {
    assert.equal(document.body.textContent.includes("読み取り専用"), false); assert.equal(input("ページタイトル").disabled, false);
    await click("English"); await flush(7);
    assert.ok(document.body.textContent.includes("この言語（読み取り専用）")); assert.equal(input("ページタイトル").disabled, true); assert.equal(button("下書き保存").disabled, true);
    await showLocalization(); assert.equal(document.querySelector('[data-unit-id="page.title"] input, [data-unit-id="page.title"] textarea').disabled, true);
    await click("日本語"); await flush(7);
    assert.equal(document.body.textContent.includes("読み取り専用"), false); assert.equal(input("ページタイトル").disabled, false);
  } finally { await app.cleanup(); }
});

test("candidate stays separate until adoption, command conflicts retry, failures are visible, and late target reads are ignored", async () => {
  const app = await setup({ conflictOnce: true });
  try {
    await click("English"); await flush(5); await showLocalization();
    assert.ok(document.body.textContent.includes("Manual Kamakura")); assert.ok(document.body.textContent.includes("Candidate Kamakura"));
    assert.ok(document.body.textContent.includes("翻訳に失敗しました"));
    await click("翻訳案を採用"); assert.ok(document.body.textContent.includes("409")); assert.equal(app.sites.kamakura.targetDocument.title, "Manual Kamakura");
    await click("翻訳案を採用"); await flush(5); assert.equal(app.sites.kamakura.targetDocument.title, "Candidate Kamakura");
    await showLocalization();
    assert.match(document.querySelector('[data-unit-id="page.title"] .e-section-head').textContent, /英語あり/, "an adopted translation counts as available");
    assert.equal(button("現在の訳を確認済みにする"), undefined, "the retired review action is not offered");
    assert.doesNotMatch(document.querySelector(".e-localization-panel").textContent, /確認済み|未確認/);
    await showInspector("page"); await change(input("ページタイトル"), "Manual after adoption"); await click("下書き保存");
    await waitForUi(() => app.sites.kamakura.overlay.entries.find((entry) => entry.unitId === "page.title")?.editOrigin === "MANUAL", "保存した訳は手修正として残る");
    assert.equal(app.sites.kamakura.overlay.entries.find((entry) => entry.unitId === "page.title").draftValue, "Manual after adoption");
  } finally { await app.cleanup(); }
  const late = await setup({ delayedRead: true });
  try {
    await click("English"); await click("日本語"); late.resolveDelayed(); await flush(5);
    assert.equal(button("翻訳"), undefined); assert.equal(input("ページタイトル").value, "鎌倉ホーム");
  } finally { await late.cleanup(); }
});

test("source component editing saves through the canonical library session and target rendering uses its localized view", async () => {
  const app = await setupSharedComponents();
  try {
    const initialSiteReads = app.siteReads;
    await clickTool("コンポーネント"); await click("コンポーネントを編集"); await click("p · sharedText");
    await change(input("テキスト"), "共有原文を更新"); await click("下書き保存");
    assert.equal(app.librarySaves.length, 1);
    assert.equal(app.siteReads, initialSiteReads + 1, "shared source saves refresh site localization once");
    assert.equal(app.components.components[0].root.children[0].children[0].text, "共有原文を更新");

    await click("ページに戻る"); await click("English"); await flush(7);
    const frame = document.querySelector('iframe[title="ページのライブキャンバス"]'); assert.ok(frame);
    await act(async () => frame.dispatchEvent(new dom.window.Event("load"))); await flush();
    assert.equal((frame.contentDocument.body.textContent.match(/Shared draft/g) ?? []).length, 2);
    assert.equal(app.components.components[0].root.children[0].children[0].text, "共有原文を更新", "localized rendering must not mutate the authoritative library");
  } finally { await app.cleanup(); }
});

test("shared component units are shown once, manually edited, adopted and rendered in every instance without flattening", async () => {
  const app = await setupSharedComponents();
  const rail = document.querySelector(".e-right"), originalScroll = Object.getOwnPropertyDescriptor(rail, "scrollTop"), scrolled = [];
  let scrollTop = 0;
  Object.defineProperty(rail, "scrollTop", { configurable: true, get: () => scrollTop, set: (value) => { scrollTop = value; scrolled.push(value); } });
  const section = () => document.querySelector('[data-unit-id="component.header.node.sharedText.text"]');
  const sectionButton = (label) => [...section().querySelectorAll("button")].find((item) => item.textContent === label);
  try {
    await click("English"); await flush(7);
    const expanded = document.querySelector("iframe")?.contentDocument?.querySelector('[data-nw-node="homeHeaderA--sharedText"]'); assert.ok(expanded);
    await act(async () => expanded.click()); await flush();
    assert.equal(document.querySelectorAll('[data-unit-id="component.header.node.sharedText.text"]').length, 1);
    assert.ok(section().classList.contains("is-selected"));
    assert.match(section().textContent, /コンポーネント「共通ヘッダー」/);
    assert.match(section().querySelector("h3").textContent, /共有原文/);
    assert.doesNotMatch(section().querySelector("h3").textContent, /sharedText/);
    assert.ok(scrolled.length > 0);
    assert.equal(window.scrollY, 0);
    const canvasText = () => document.querySelector("iframe")?.contentDocument?.body.textContent ?? "";
    assert.equal((canvasText().match(/Shared draft/g) ?? []).length, 2);

    const manual = section().querySelector("textarea"); await change(manual, "Shared manual");
    await act(async () => sectionButton("手修正を保存").click()); await flush(8);
    assert.equal(app.calls.at(-1).action, "set-value"); assert.equal(app.calls.at(-1).expectedEntryVersion > 0, true);
    assert.equal(app.components.components[0].root.children[0].children[0].text, "共有原文");
    assert.equal((canvasText().match(/Shared manual/g) ?? []).length, 2);

    await showLocalization();
    await act(async () => sectionButton("翻訳案を採用").click()); await flush(8);
    assert.equal((canvasText().match(/Shared candidate/g) ?? []).length, 2);
    await showLocalization();
    assert.equal(sectionButton("現在の訳を確認済みにする"), undefined, "the retired review action is not offered");
    assert.match(section().querySelector(".e-section-head").textContent, /英語あり/);
    assert.doesNotMatch(section().textContent, /確認済み|未確認/);

    const rich = document.querySelector('[data-unit-id="component.header.node.sharedRich.richText"]'), richEditor = rich.querySelector(".e-localization-rich");
    await act(async () => { richEditor.querySelector('[data-nw-node="sharedMark"]').textContent = "near"; richEditor.querySelector('[data-nw-node="sharedLink"]').textContent = "details"; richEditor.dispatchEvent(new dom.window.Event("input", { bubbles: true })); }); await flush();
    await act(async () => [...rich.querySelectorAll("button")].find((item) => item.textContent === "手修正を保存").click()); await flush(7);
    assert.equal(app.calls.at(-1).value.kind, "rich-text");
    assert.deepEqual(app.calls.at(-1).value.children.filter((node) => node.type === "element").map((node) => node.id), ["sharedMark", "sharedLink"]);
    assert.equal(app.components.components[0].root.children[1].children[2].attrs.href, "/about");

    await showLocalization();
    const assetUnit = document.querySelector('[data-unit-id="component.header.node.sharedImage.asset"]'); assert.ok(assetUnit);
    await act(async () => [...assetUnit.querySelectorAll("button")].find((item) => item.textContent === "アセットを選ぶ").click()); await flush(5);
    const assetCard = document.querySelector(".e-asset-card"); assert.ok(assetCard); await act(async () => assetCard.click()); await flush(8);
    assert.deepEqual(app.calls.at(-1).value, { kind: "asset", asset: { provider: "uploads", id: "shared-target" } });

    // 訳文のソーシャルカバーもアセットから選べる。
    await showLocalization();
    const ogUnit = document.querySelector('[data-unit-id="page.meta.ogImage.src"]'); assert.ok(ogUnit);
    await act(async () => [...ogUnit.querySelectorAll("button")].find((item) => item.textContent === "アセットを選ぶ").click()); await flush(5);
    const ogCard = document.querySelector(".e-asset-card"); assert.ok(ogCard); await act(async () => ogCard.click()); await flush(8);
    assert.equal(app.calls.at(-1).unitId, "page.meta.ogImage.src");
    assert.deepEqual(app.calls.at(-1).value, { kind: "asset", asset: { provider: "uploads", id: "shared-target" } });

    await showLocalization();
    const alt = document.querySelector('[data-unit-id="component.header.node.sharedImage.attr.alt"]');
    assert.ok(alt); assert.equal(alt.querySelector("textarea").value, "");
    await act(async () => [...alt.querySelectorAll("button")].find((item) => item.textContent === "手修正を保存").click()); await flush(7);
    assert.equal(app.calls.at(-1).value, "");

    await clickTool("ページ");
    const about = [...document.querySelectorAll(".e-page")].find((item) => item.textContent.includes("About")); assert.ok(about);
    await act(async () => about.click()); await flush(8);
    assert.equal((canvasText().match(/Shared candidate/g) ?? []).length, 2);
    assert.equal(app.pages.get("about").target.body.filter((node) => node.type === "instance").length, 2);
  } finally {
    if (originalScroll === undefined) delete rail.scrollTop; else Object.defineProperty(rail, "scrollTop", originalScroll);
    await app.cleanup();
  }
});

test("manual text input guards locale, site and inspector navigation, participates in beforeunload, and only explicit discard drops its scope", async () => {
  const app = await setup();
  const titleSection = () => document.querySelector('[data-unit-id="page.title"]');
  const manual = () => titleSection()?.querySelector("input,textarea");
  try {
    await click("English"); await flush(5); await showLocalization();
    await change(manual(), "Keep this localized title");
    assert.equal(document.querySelector(".e-status").textContent, "入力を確認中");
    const unload = new dom.window.Event("beforeunload", { cancelable: true }); window.dispatchEvent(unload); assert.equal(unload.defaultPrevented, true);
    assert.equal([...titleSection().querySelectorAll("button")].find((item) => item.textContent === "翻訳案を採用").disabled, true);
    assert.equal(button("翻訳を再試行").disabled, true);

    await click("日本語"); assert.ok(document.querySelector('[role="dialog"]')); await click("編集を続ける");
    assert.equal(manual().value, "Keep this localized title");
    await showInspector("page"); assert.ok(document.querySelector('[role="dialog"]')); await click("編集を続ける");
    assert.equal(manual().value, "Keep this localized title");
    await change(document.querySelector('select[aria-label="編集するサイト"]'), "experience"); assert.ok(document.querySelector('[role="dialog"]')); await click("編集を続ける");
    assert.equal(manual().value, "Keep this localized title");

    await click("日本語"); await click("変更を破棄して移動"); await flush(6);
    assert.equal(input("ページタイトル").value, "鎌倉ホーム");
    await click("English"); await flush(5); await showLocalization();
    assert.equal(manual().value, "Manual Kamakura");
  } finally { await app.cleanup(); }
});

test("rich manual input guards node, page and inspector changes; discard is scoped and broken structure is cancelled without loss", async () => {
  const app = await setupSharedComponents();
  const richSection = () => document.querySelector('[data-unit-id="component.header.node.sharedRich.richText"]');
  const richEditor = () => richSection()?.querySelector('.e-localization-rich');
  const sectionButton = (label) => [...richSection().querySelectorAll("button")].find((item) => item.textContent === label);
  try {
    await click("English"); await flush(6); await showLocalization();
    assert.equal(richEditor().getAttribute("role"), "textbox"); assert.equal(richEditor().getAttribute("aria-multiline"), "true");
    await act(async () => { richEditor().querySelector('[data-nw-node="sharedMark"]').textContent = "編集中"; richEditor().dispatchEvent(new dom.window.Event("input", { bubbles: true })); }); await flush();
    await showInspector("page"); assert.ok(document.querySelector('[role="dialog"]')); await click("編集を続ける");
    assert.equal(richEditor().querySelector('[data-nw-node="sharedMark"]').textContent, "編集中");

    const otherSharedNode = document.querySelector("iframe")?.contentDocument?.querySelector('[data-nw-node="homeHeaderA--sharedText"]');
    await act(async () => otherSharedNode.click()); await flush(); assert.ok(document.querySelector('[role="dialog"]')); await click("編集を続ける");
    assert.equal(richEditor().querySelector('[data-nw-node="sharedMark"]').textContent, "編集中");

    await clickTool("ページ");
    const about = [...document.querySelectorAll(".e-page")].find((item) => item.textContent.includes("About"));
    await act(async () => about.click()); await flush(); assert.ok(document.querySelector('[role="dialog"]')); await click("編集を続ける");
    assert.equal(richEditor().querySelector('[data-nw-node="sharedMark"]').textContent, "編集中");
    await act(async () => about.click()); await flush(); await click("変更を破棄して移動"); await flush(7);
    await clickTool("ページ"); const home = [...document.querySelectorAll(".e-page")].find((item) => item.textContent.includes("ホーム")); await act(async () => home.click()); await flush(7); await showLocalization();
    assert.equal(richEditor().querySelector('[data-nw-node="sharedMark"]').textContent, "近く");

    const mark = richEditor().querySelector('[data-nw-node="sharedMark"]'); mark.removeAttribute("data-nw-node");
    await act(async () => richEditor().dispatchEvent(new dom.window.Event("input", { bubbles: true }))); await flush();
    await act(async () => sectionButton("手修正を保存").click()); await flush();
    assert.match(richSection().textContent, /リンクや装飾/); assert.equal(app.calls.filter((call) => call.action === "set-value" && call.unitId.includes("sharedRich")).length, 0);
    assert.equal(richEditor().querySelector('[data-nw-node="sharedMark"]'), null);
    await act(async () => sectionButton("入力を取り消す").click()); await flush();
    assert.equal(richEditor().querySelector('[data-nw-node="sharedMark"]').textContent, "近く");
  } finally { await app.cleanup(); }
});

test("manual save keeps its buffer through 409 and rejection, reloads current comparison, retries with fresh versions, and clears only after success", async () => {
  let app = await setup({ conflictOnce: true, conflictSourceChange: true });
  const titleSection = () => document.querySelector('[data-unit-id="page.title"]');
  const manual = () => titleSection()?.querySelector("input,textarea");
  const manualButton = (label) => [...titleSection().querySelectorAll("button")].find((item) => item.textContent === label);
  try {
    await click("English"); await flush(5); await showLocalization(); await change(manual(), "My conflict-safe value");
    const beforeUnload = new dom.window.Event("beforeunload", { cancelable: true }); window.dispatchEvent(beforeUnload); assert.equal(beforeUnload.defaultPrevented, true);
    await act(async () => manualButton("手修正を保存").click()); await flush(10);
    assert.equal(manual().value, "My conflict-safe value"); assert.equal(document.querySelector(".e-status").textContent, "入力を確認中");
    assert.match(titleSection().textContent, /Remote source title/); assert.match(titleSection().textContent, /Remote accepted/);
    assert.match(titleSection().querySelector(".e-section-head").textContent, /日本語の方が新しい/, "a translation of the previous source is identified as stale");
    assert.doesNotMatch(titleSection().querySelector(".e-section-head").textContent, /翻訳済み|確認済み|更新あり/);
    assert.equal(manualButton("翻訳案を採用")?.disabled ?? true, true); assert.equal(manualButton("現在の訳を確認済みにする"), undefined);
    const first = app.calls.commands.at(-1);
    await act(async () => manualButton("手修正を保存").click()); await flush(12);
    const retry = app.calls.commands.at(-1); assert.notEqual(retry.expectedVersion, first.expectedVersion); assert.ok(retry.expectedEntryVersion > first.expectedEntryVersion);
    assert.equal(app.sites.kamakura.targetDocument.title, "My conflict-safe value"); assert.notEqual(document.querySelector(".e-status").textContent, "入力を確認中");
    const afterUnload = new dom.window.Event("beforeunload", { cancelable: true }); window.dispatchEvent(afterUnload); assert.equal(afterUnload.defaultPrevented, false);

    await change(manual(), "Cancel me"); await act(async () => manualButton("入力を取り消す").click()); await flush();
    assert.equal(manual().value, "My conflict-safe value"); assert.notEqual(document.querySelector(".e-status").textContent, "入力を確認中");
  } finally { await app.cleanup(); }

  app = await setup({ rejectCommandOnce: true });
  try {
    await click("English"); await flush(5); await showLocalization(); await change(manual(), "Keep after network rejection");
    await act(async () => manualButton("手修正を保存").click()); await flush(5);
    assert.equal(manual().value, "Keep after network rejection"); assert.equal(document.querySelector(".e-status").textContent, "入力を確認中");
    assert.match(document.body.textContent, /入力は保持されています/);
    await act(async () => manualButton("手修正を保存").click()); await flush(10);
    assert.equal(app.sites.kamakura.targetDocument.title, "Keep after network rejection"); assert.notEqual(document.querySelector(".e-status").textContent, "入力を確認中");
  } finally { await app.cleanup(); }
});

test("localization config and target context fail closed while loading, on errors, on retry, and for an unmapped document locale", async () => {
  let initial = await setup({ delayedSites: true });
  try {
    assert.doesNotMatch(document.body.textContent, /言語設定と翻訳状態を読み込み中/);
    assert.doesNotMatch(document.body.textContent, /言語設定または翻訳状態を確認できません/);
    assert.equal(button("再試行"), undefined);
    assert.equal(button("公開").disabled, true);
    initial.resolveDelayedSites(); await flush(6);
    assert.doesNotMatch(document.body.textContent, /言語設定または翻訳状態を確認できません/);
  } finally { await initial.cleanup(); }

  let app = await setup({ delayedSite: true });
  try {
    assert.doesNotMatch(document.body.textContent, /言語設定と翻訳状態を読み込み中/);
    assert.equal(input("ページタイトル").disabled, true);
    assert.equal(button("公開").disabled, true);
    app.resolveDelayedSite(); await flush(6);
    assert.equal(input("ページタイトル").disabled, false);
  } finally { await app.cleanup(); }

  app = await setup({ rejectSiteOnce: true });
  try {
    assert.match(document.body.textContent, /言語設定または翻訳状態を確認できません/);
    assert.equal(input("ページタイトル").disabled, true);
    await click("再試行"); await flush(6);
    assert.equal(input("ページタイトル").disabled, false);
  } finally { await app.cleanup(); }

  app = await setup({ rejectPageOnce: true });
  try {
    await click("English"); await flush(5);
    assert.match(document.body.textContent, /言語設定または翻訳状態を確認できません/);
    assert.equal(input("ページタイトル").disabled, true);
    await click("再試行"); await flush(6);
    assert.equal(input("ページタイトル").disabled, false);
  } finally { await app.cleanup(); }

  app = await setup({ unsupportedLocale: true });
  try {
    assert.match(document.body.textContent, /言語設定または翻訳状態を確認できません/);
    assert.equal(input("ページタイトル").disabled, true);
    assert.equal(button("公開").disabled, true);
  } finally { await app.cleanup(); }
});

test("the host's fixed source locale permits source edits and publication before translation settings arrive", async () => {
  for (const translation of [{ delayedSite: true }, { rejectSiteOnce: true }]) {
    const app = await setup({ hostSourceLocale: true, declaredSourceLocale: true, ...translation });
    try {
      assert.doesNotMatch(document.body.textContent, /完了するまで編集・保存・公開はできません/);
      assert.equal(input("ページタイトル").disabled, false);
      assert.equal(button("公開").disabled, false);
      await change(input("ページタイトル"), "翻訳設定を待たずに保存");
      await click("下書き保存");
      await flush(5);
      const saved = app.calls.saves.at(-1);
      assert.equal(saved.target.locale, "ja");
      assert.equal(saved.document.title, "翻訳設定を待たずに保存");
      assert.equal(saved.localization, undefined);
      assert.equal(button("公開").disabled, false);
      assert.equal(app.calls.pageReads, 0);
    } finally { await app.cleanup(); }
  }
});

test("a target save stays fail closed while site and page localization state reloads", async () => {
  const app = await setup({ delayedSiteAfterFirst: true });
  try {
    await click("English"); await flush(5);
    await click("h1 · heading"); await change(input("テキスト"), "Saved before refresh"); await click("下書き保存");
    await waitForUi(() => app.calls.siteReads > 1, "保存の後に言語設定を読み直す");
    await flush();
    assert.doesNotMatch(document.body.textContent, /言語設定と翻訳状態を読み込み中/);
    assert.equal(input("テキスト").disabled, true);
    assert.equal(button("下書き保存").disabled, true);
    assert.equal(button("公開").disabled, true);
    app.resolveDelayedSite();
    await waitForUi(() => input("テキスト")?.disabled === false, "読み直しの後は編集できる");
    assert.equal(app.calls.saves.at(-1).localization.expectedOverlayVersion > 0, true);
  } finally { await app.cleanup(); }
});

test("optional locale release host shows the whole-language plan and applies only after explicit confirmation", async () => {
  const calls = { reads: 0, prepares: [], applies: [] };
  const summary = (releaseId, version, label) => ({ releaseId, version, label, publishedAt: "2026-10-20T00:00:00.000Z", pages: 1, sharedResources: 3 });
  const current = summary("en-1", "release-v1", "English v1"), prepared = summary("en-2", "release-v2", "English v2");
  const app = await setup({ localeRelease: {
    readRelease: async ({ siteId, locale }) => { calls.reads++; return { siteId, locale, current, history: [summary("en-0", "release-v0", "English v0")] }; },
    prepareRelease: async (request) => { calls.prepares.push(structuredClone(request)); return { ...request, confirmationToken: "one-use-demo", domain: "https://kamakura.example", expiresAt: "2030-01-01T00:00:00.000Z", optimisticVersion: "prepare-cas-2", previous: current, prepared,
      pages: [{ pageId: "home", title: "Home", path: "/en/", complete: true, reasons: [] }],
      sharedResources: [{ id: "header", label: "Header", kind: "component", complete: true, reasons: [] }, { id: "nav", label: "Navigation", kind: "navigation", complete: true, reasons: [] }, { id: "css", label: "Site CSS", kind: "style", complete: true, reasons: [] }], incompleteReasons: [], complete: true }; },
    applyRelease: async (request) => { calls.applies.push(structuredClone(request)); return { status: "applied", siteId: request.siteId, locale: request.locale, current: prepared }; },
    rollbackRelease: async () => ({ status: "conflict" })
  } });
  try {
    await click("English"); await flush(7);
    assert.equal(button("言語全体の公開確認").disabled, false);
    await click("言語全体の公開確認");
    assert.ok(document.querySelector('[role="dialog"][aria-label="言語全体の公開前確認"]'));
    assert.match(document.body.textContent, /kamakura\.example/); assert.match(document.body.textContent, /English v1/); assert.match(document.body.textContent, /English v2/);
    assert.doesNotMatch(document.body.textContent, /prepare-cas-2/); assert.match(document.body.textContent, /Home/); assert.match(document.body.textContent, /Site CSS/);
    const dialogText = document.querySelector('[role="dialog"]').textContent; assert.doesNotMatch(dialogText, /楽観version|ホストが除外/);
    assert.equal(document.querySelectorAll('[role="dialog"] small.e-help').length, 0, "opaque page/resource IDs are not primary dialog copy");
    assert.equal(button("この言語全体を公開").disabled, true);
    const confirm = document.querySelector('[role="dialog"] input[type="checkbox"]'); await act(async () => confirm.click()); await flush();
    assert.equal(button("この言語全体を公開").disabled, false); await click("この言語全体を公開"); await flush(8);
    assert.equal(calls.prepares.length, 1); assert.equal(calls.applies.length, 1); assert.deepEqual(calls.applies[0], { confirmationToken: "one-use-demo", siteId: "kamakura", locale: "en", expectedCurrentVersion: "release-v1", optimisticVersion: "prepare-cas-2", preparedReleaseId: "en-2", preparedVersion: "release-v2" });
    assert.match(document.body.textContent, /言語全体を公開しました/); assert.ok(calls.reads >= 2, "current whole-language state is refreshed after apply"); assert.ok(app.calls.siteReads >= 2, "same-page localization status is refreshed after apply");
  } finally { await app.cleanup(); }
});

test("locale release conflicts and unknown outcomes keep drafts, close stale plans and refresh current status", async () => {
  let mode = "conflict", reads = 0, applyCalls = 0;
  const summary = { releaseId: "en-1", version: "release-v1", label: "English v1", publishedAt: "2026-10-20T00:00:00.000Z", pages: 1, sharedResources: 1 };
  const releaseHost = {
    readRelease: async ({ siteId, locale }) => { reads++; return { siteId, locale, current: summary, history: [] }; },
    prepareRelease: async (request) => ({ ...request, confirmationToken: `token-${applyCalls}`, domain: "https://kamakura.example", expiresAt: "2030-01-01T00:00:00.000Z", optimisticVersion: "prepare-v1", previous: summary, prepared: { ...summary, releaseId: "en-2", version: "release-v2", label: "English v2" },
      pages: [{ pageId: "home", title: "Home", path: "/en/", complete: true, reasons: [] }], sharedResources: [{ id: "nav", label: "Navigation", kind: "navigation", complete: true, reasons: [] }], incompleteReasons: [], complete: true }),
    applyRelease: async () => { applyCalls++; if (mode === "unknown") throw new Error("lost response"); return { status: "conflict" }; }, rollbackRelease: async () => ({ status: "expired" })
  };
  const app = await setup({ localeRelease: releaseHost });
  async function prepareAndConfirm() { await click("言語全体の公開確認"); const confirm = document.querySelector('[role="dialog"] input[type="checkbox"]'); await act(async () => confirm.click()); await flush(); await click("この言語全体を公開"); await flush(8); }
  try {
    await click("English"); await flush(6); const draftBefore = structuredClone(app.sites.kamakura.targetDocument);
    await prepareAndConfirm(); assert.match(document.body.textContent, /競合しました/); assert.equal(document.querySelector('[role="dialog"]'), null); assert.deepEqual(app.sites.kamakura.targetDocument, draftBefore);
    mode = "unknown"; await prepareAndConfirm(); assert.match(document.body.textContent, /反映結果を確認できませんでした/); assert.equal(document.querySelector('[role="dialog"]'), null); assert.deepEqual(app.sites.kamakura.targetDocument, draftBefore);
    assert.ok(reads >= 3); assert.equal(applyCalls, 2);
  } finally { await app.cleanup(); }
});

test("old localization hosts keep target publication disabled and source publication page-scoped", async () => {
  const app = await setup();
  try {
    assert.equal(button("公開").disabled, false, "source legacy publish remains available");
    await click("English"); await flush(5);
    assert.equal(button("公開").disabled, true); assert.match(document.body.textContent, /このサイトでは訳文の公開を利用できません/);
    assert.equal(button("言語全体の公開確認"), undefined);
  } finally { await app.cleanup(); }
});

test("late locale-release reads are ignored and incomplete page/shared reasons block apply", async () => {
  let resolveOld;
  const summary = { releaseId: "ja-1", version: "release-ja-1", label: "日本語 v1", publishedAt: "2026-10-20T00:00:00.000Z", pages: 1, sharedResources: 1 };
  const app = await setup({ localeRelease: {
    readRelease: async ({ siteId, locale }) => siteId === "kamakura" ? new Promise((resolve) => { resolveOld = () => resolve({ siteId, locale, current: null, history: [] }); }) : { siteId, locale, current: summary, history: [] },
    prepareRelease: async (request) => ({ ...request, confirmationToken: "incomplete-token", domain: "https://experience.example", expiresAt: "2030-01-01T00:00:00.000Z", optimisticVersion: "prepare-ja-2", previous: summary,
      prepared: { ...summary, releaseId: "ja-2", version: "release-ja-2", label: "日本語 v2" }, pages: [{ pageId: "home", title: "ホーム", path: "/ja/", complete: false, reasons: ["見出しが未翻訳です"] }],
      sharedResources: [{ id: "nav", label: "Navigation", kind: "navigation", complete: false, reasons: ["メニューが未翻訳です"] }], incompleteReasons: ["未翻訳の内容が2件あります"], complete: false }),
    applyRelease: async () => { throw new Error("must not apply"); }, rollbackRelease: async () => ({ status: "conflict" })
  } });
  try {
    await click("English"); await flush(4);
    await change(document.querySelector('select[aria-label="編集するサイト"]'), "experience"); await flush(7);
    resolveOld(); await flush(4);
    await click("日本語"); await flush(7);
    assert.equal(button("言語全体の公開確認").disabled, false);
    await click("言語全体の公開確認");
    assert.match(document.body.textContent, /experience\.example/); assert.match(document.body.textContent, /見出しが未翻訳/); assert.match(document.body.textContent, /メニューが未翻訳/); assert.match(document.body.textContent, /未翻訳の内容が2件/);
    assert.equal(button("この言語全体を公開").disabled, true); assert.equal(document.querySelector('[role="dialog"] input[type="checkbox"]').disabled, true);
  } finally { await app.cleanup(); }
});

test("late whole-locale prepare and apply replies cannot install state after adapter replacement", async () => {
  const summary = { releaseId: "en-1", version: "release-v1", label: "English v1", publishedAt: "2026-10-20T00:00:00.000Z", pages: 1, sharedResources: 1 };
  const prepared = { ...summary, releaseId: "en-2", version: "release-v2", label: "English v2" };
  const plan = (request) => ({ ...request, confirmationToken: "late-token", domain: "https://kamakura.example", expiresAt: "2030-01-01T00:00:00.000Z", optimisticVersion: "late-live", previous: summary, prepared,
    pages: [{ pageId: "home", title: "Home", path: "/en/", complete: true, reasons: [] }], sharedResources: [{ id: "nav", label: "Navigation", kind: "navigation", complete: true, reasons: [] }], incompleteReasons: [], complete: true });
  let resolvePrepare;
  let app = await setup({ localeRelease: { readRelease: async ({ siteId, locale }) => ({ siteId, locale, current: summary, history: [] }), prepareRelease: async (request) => new Promise((resolve) => { resolvePrepare = () => resolve(plan(request)); }),
    applyRelease: async (request) => ({ status: "applied", siteId: request.siteId, locale: request.locale, current: prepared }), rollbackRelease: async () => ({ status: "conflict" }) } });
  try {
    await click("English"); await flush(5); await click("言語全体の公開確認");
    await app.rerenderAdapter({ ...app.adapter, localization: { ...app.adapter.localization } }); resolvePrepare(); await flush(6);
    assert.equal(document.querySelector('[role="dialog"][aria-label="言語全体の公開前確認"]'), null);
  } finally { await app.cleanup(); }

  let resolveApply;
  app = await setup({ localeRelease: { readRelease: async ({ siteId, locale }) => ({ siteId, locale, current: summary, history: [] }), prepareRelease: async (request) => plan(request),
    applyRelease: async (request) => new Promise((resolve) => { resolveApply = () => resolve({ status: "applied", siteId: request.siteId, locale: request.locale, current: prepared }); }), rollbackRelease: async () => ({ status: "conflict" }) } });
  try {
    await click("English"); await flush(5); await click("言語全体の公開確認"); const confirm = document.querySelector('[role="dialog"] input[type="checkbox"]');
    await act(async () => confirm.click()); await flush(); await click("この言語全体を公開");
    await app.rerenderAdapter({ ...app.adapter, localization: { ...app.adapter.localization } }); resolveApply(); await flush(6);
    assert.doesNotMatch(document.body.textContent, /言語全体を公開しました/);
  } finally { await app.cleanup(); }
});

test("translated rollback preserves an older catalogue while newly published source-only pages exist", async () => {
  const calls = { prepares: [], rollbacks: [] }, summary = (releaseId, version, label) => ({ releaseId, version, label, publishedAt: "2026-10-20T00:00:00.000Z", pages: 1, sharedResources: 1 });
  const current = summary("en-2", "release-v2", "English v2"), prior = summary("en-1", "release-v1", "English v1"), prepared = summary("en-rollback-3", "release-v3", "English rollback v3");
  const app = await setup({ extraPublicPage: true, localeRelease: {
    readRelease: async ({ siteId, locale }) => ({ siteId, locale, current, history: [prior] }),
    prepareRelease: async (request) => { calls.prepares.push(structuredClone(request)); return { ...request, confirmationToken: "rollback-token", domain: "https://kamakura.example", expiresAt: "2030-01-01T00:00:00.000Z", optimisticVersion: "rollback-cas", previous: current, prepared,
      pages: [{ pageId: "home", title: "Home", path: "/en/", complete: true, reasons: [] }], sharedResources: [{ id: "nav", label: "Navigation", kind: "navigation", complete: true, reasons: [] }], incompleteReasons: [], complete: true }; },
    applyRelease: async () => ({ status: "conflict" }), rollbackRelease: async (request) => { calls.rollbacks.push(structuredClone(request)); return { status: "applied", siteId: request.siteId, locale: request.locale, current: prepared }; }
  } });
  try {
    await click("English"); await flush(6);
    assert.match(document.body.textContent, /公開中 1 \/ 2 ページ/);
    await change(input("戻す言語全体版"), "en-1"); await click("言語全体の復元内容を確認");
    assert.match(document.body.textContent, /English v2/); assert.match(document.body.textContent, /English rollback v3/);
    assert.doesNotMatch(document.querySelector('[role="dialog"]').textContent, /New source page/);
    const confirm = document.querySelector('[role="dialog"] input[type="checkbox"]'); await act(async () => confirm.click()); await flush(); await click("この言語全体版を復元"); await flush(7);
    assert.equal(calls.prepares[0].action, "rollback"); assert.equal(calls.prepares[0].rollbackReleaseId, "en-1"); assert.equal(calls.rollbacks[0].preparedReleaseId, "en-rollback-3"); assert.match(document.body.textContent, /言語全体版を新しい公開版として復元/);
  } finally { await app.cleanup(); }
});

test("translated release rollback stays on the pages panel when version history is connected", async () => {
  const current = { releaseId: "en-2", version: "release-v2", label: "English v2", publishedAt: "2026-10-20T00:00:00.000Z", pages: 1, sharedResources: 1 };
  const prior = { ...current, releaseId: "en-1", version: "release-v1", label: "English v1" };
  const app = await setup({ versionHistory: true, localeRelease: {
    readRelease: async ({ siteId, locale }) => ({ siteId, locale, current, history: [prior] }),
    prepareRelease: async (request) => ({ ...request, confirmationToken: "rollback-token", domain: "https://kamakura.example", expiresAt: "2030-01-01T00:00:00.000Z", optimisticVersion: "rollback-cas", previous: current, prepared: prior,
      pages: [], sharedResources: [], incompleteReasons: [], complete: true }),
    applyRelease: async () => ({ status: "conflict" }), rollbackRelease: async () => ({ status: "conflict" })
  } });
  try {
    await click("English");
    await waitForUi(() => input("戻す言語全体版")?.options.length === 2, "translated release history loads");
    assert.equal(tool("履歴").disabled, true, "revision history is unavailable while editing a translation");
    await clickTool("ページ");
    const rollbackPanel = () => [...document.querySelectorAll(".e-left .e-history")].find((panel) => panel.querySelector("summary")?.textContent === "以前の言語全体版へ戻す");
    assert.equal(rollbackPanel().hidden, false, "the language rollback remains available in the pages panel");
    assert.equal(input("戻す言語全体版").options[1].value, "en-1");
    await clickTool("レイヤー");
    assert.equal(rollbackPanel().hidden, true, "the rollback follows the page panel when another panel opens");
  } finally { await app.cleanup(); }
});

test("a prepare conflict refreshes source and release versions before a manual retry", async () => {
  const versions = [], summary = { releaseId: "en-1", version: "release-v1", label: "English v1", publishedAt: "2026-10-20T00:00:00.000Z", pages: 1, sharedResources: 1 };
  let app;
  app = await setup({ localeRelease: {
    readRelease: async ({ siteId, locale }) => ({ siteId, locale, current: summary, history: [] }),
    prepareRelease: async (request) => {
      versions.push(request.expectedSiteVersion);
      if (request.expectedSiteVersion !== "site-2") { app.sites.kamakura.siteVersion = 2; throw Object.assign(new Error("changed source"), { status: 409 }); }
      return { ...request, confirmationToken: "fresh-token", domain: "https://kamakura.example", expiresAt: "2030-01-01T00:00:00.000Z", optimisticVersion: "fresh-cas", previous: summary,
        prepared: { ...summary, releaseId: "en-2", version: "release-v2", label: "English v2" },
        pages: [{ pageId: "home", title: "Home", path: "/en/", complete: true, reasons: [] }], sharedResources: [{ id: "nav", label: "Navigation", kind: "navigation", complete: true, reasons: [] }], incompleteReasons: [], complete: true };
    },
    applyRelease: async () => ({ status: "conflict" }), rollbackRelease: async () => ({ status: "conflict" })
  } });
  try {
    await click("English"); await flush(7);
    const original = structuredClone(app.sites.kamakura.targetDocument), reads = app.calls.siteReads;
    await click("言語全体の公開確認"); await flush(8);
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.match(document.body.textContent, /409/);
    assert.ok(app.calls.siteReads > reads);
    assert.deepEqual(app.sites.kamakura.targetDocument, original);
    await click("言語全体の公開確認"); await flush(5);
    assert.ok(document.querySelector('[role="dialog"]'));
    assert.deepEqual(versions, ["site-1", "site-2"]);
  } finally { await app.cleanup(); }
});

test("target content undo/redo works and emergency recovery accepts content but rejects structure tampering", async () => {
  let recovered;
  const store = {
    read: async (target) => target.locale === "en-US" ? recovered : null,
    write: async () => {}, remove: async () => {}
  };
  let app = await setup({ recovery: store });
  try {
    const recoveryDocument = structuredClone(app.sites.kamakura.targetDocument); recoveryDocument.title = "Recovered target title";
    recovered = { target: { siteId: "kamakura", pageId: "home", locale: "en-US" }, baseVersion: "doc-1", baseRevision: recoveryDocument.revision, document: recoveryDocument, updatedAt: new Date().toISOString() };
    await click("English"); await flush(6);
    assert.ok(document.querySelector(".e-recovery")); await click("復元する"); await flush(5);
    assert.equal(input("ページタイトル").value, "Recovered target title");
    assert.equal(button("元に戻す").disabled, false); await click("元に戻す"); assert.equal(input("ページタイトル").value, "Manual Kamakura");
    assert.equal(button("やり直す").disabled, false); await click("やり直す"); assert.equal(input("ページタイトル").value, "Recovered target title");
  } finally { await app.cleanup(); }

  app = await setup({ recovery: store });
  try {
    const recoveryDocument = structuredClone(app.sites.kamakura.targetDocument); recoveryDocument.body[0].style.base.padding = 999;
    recovered = { target: { siteId: "kamakura", pageId: "home", locale: "en-US" }, baseVersion: "doc-1", baseRevision: recoveryDocument.revision, document: recoveryDocument, updatedAt: new Date().toISOString() };
    await click("English"); await flush(6); await click("復元する"); await flush(5);
    assert.match(document.body.textContent, /共通構造|non-localizable|文書のルール|変更できません/);
    assert.notEqual(app.sites.kamakura.targetDocument.body[0].style.base.padding, 999);
  } finally { await app.cleanup(); }
});

test("shortcuts deny target structure changes and still undo and redo translated text", async () => {
  const app = await setup();
  try {
    await click("English"); await flush(6);
    await clickTool("レイヤー"); await click("h1 · heading");
    const layer = document.querySelector('[data-node-id="heading"] .e-layer');
    const frame = document.querySelector("iframe");
    await act(async () => frame.dispatchEvent(new dom.window.Event("load"))); await flush();
    const key = async (target, key, options = {}) => {
      const event = new target.ownerDocument.defaultView.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
      await act(async () => target.dispatchEvent(event)); await flush();
      return event.defaultPrevented;
    };
    for (const target of [document.body, frame.contentDocument.body, layer]) {
      assert.equal(await key(target, "Delete"), false);
      assert.equal(await key(target, "d", { metaKey: true }), false);
      assert.match(document.querySelector(".e-notice").textContent, /共通デザインは原文側で編集/);
    }
    assert.ok(frame.contentDocument.querySelector('[data-nw-node="heading"]'));
    assert.equal(frame.contentDocument.querySelector('[data-nw-node="heading_copy1"]'), null);
    assert.equal(await key(frame.contentDocument.body, "ArrowDown"), false);
    assert.equal(frame.contentDocument.querySelector(".nw-spacing-handle"), null);
    assert.ok(await key(frame.contentDocument.body, "k", { metaKey: true }));
    const palette = document.querySelector('[role="dialog"][aria-label="コマンドパレット"]');
    const paletteActions = [...palette.querySelectorAll('section[aria-label="操作"] button')];
    for (const name of ["複製", "削除", "選択要素を下へ"]) assert.equal(paletteActions.find((button) => button.textContent.startsWith(name)).disabled, true);
    assert.ok(await key(palette.querySelector("input"), "Escape"));
    const before = input("テキスト").value;
    await change(input("テキスト"), "Shortcut edit");
    assert.ok(await key(frame.contentDocument.body, "z", { ctrlKey: true }));
    assert.equal(input("テキスト").value, before);
    assert.ok(await key(document.body, "Z", { ctrlKey: true, shiftKey: true }));
    assert.equal(input("テキスト").value, "Shortcut edit");
  } finally { await app.cleanup(); }
});


test("host preview follows the displayed locale and unsaved target without replacing the source", async () => {
  const Preview = ({ document: shown, children }) => createElement("section", { "data-host-locale": shown.locale, "data-host-title": shown.title }, children);
  const app = await setup({ previewComponent: Preview });
  const frame = () => document.querySelector('iframe[title="ページのライブキャンバス"]');
  const load = async () => { await act(async () => frame().dispatchEvent(new dom.window.Event("load"))); await flush(); };
  const host = () => frame().contentDocument.querySelector("[data-host-locale]");
  try {
    await load(); assert.equal(host().dataset.hostLocale, "ja-JP");
    await click("English"); await flush(5); await load();
    assert.equal(host().dataset.hostLocale, "en-US");
    assert.equal(frame().contentDocument.documentElement.lang, "en-US");
    const sourceTitle = app.sites.kamakura.sourceDocument.title;
    await change(input("ページタイトル"), "Unsaved translated title");
    assert.equal(host().dataset.hostTitle, "Unsaved translated title");
    assert.equal(app.sites.kamakura.sourceDocument.title, sourceTitle);
    assert.equal(app.calls.saves.length, 0);
    await click("日本語"); assert.ok(document.querySelector('[role="dialog"]'));
    assert.equal(host().dataset.hostLocale, "en-US");
    await click("編集を続ける"); assert.equal(host().dataset.hostTitle, "Unsaved translated title");
  } finally { await app.cleanup(); }
});
