#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { createPageEditingApiClient, EditingApiClientError, editingApiFailure, isEditingApiVersion, parseEditingPageDocumentEnvelope, supportsPageCmsBindings, supportsPageNodeNames } from "../dist/editing-client.js";
import { CMS_PAGE_BINDINGS_MAX_BYTES, parseCmsPageBindings } from "../dist/cms-page-bindings.js";
import { EDITING_OPERATIONS } from "../dist/editing-api.js";
import { editingLocalizationConflictBody, EDITING_LOCALIZATION_INPUT_BYTES } from "../dist/editing-localization.js";
import { parseAssetUploadResult } from "../dist/assets.js";
import { CMS_V2_OPERATIONS, parseCmsLocalizationItemKey } from "../dist/cms-v2.js";
import { editDocumentById } from "../dist/editor-model.js";
import { PAGE_OPERATION_LIMIT, changedPageNodeIds, editingOperationProblem, pageOperationUsesNodeNames, parsePageOperation } from "../dist/editing-page-operations.js";
import { diffDocuments } from "../dist/history.js";
import { parseBreakpointSettings } from "../dist/style-model.js";
import { parseManagedSiteSeoSettings } from "../dist/managed-seo-settings.js";
import { parseManagedSiteRedirects } from "../dist/managed-site-redirects.js";
import { MANAGED_EMBED_REF, parseManagedEmbedLook } from "../dist/managed-embed-block.js";
import { inspectPageDocument, PageInspectError, parsePageInspectQuery } from "../dist/page-inspect.js";
import { OPERATION_KEY_HEADER, SERVICE_CLIENT_ID } from "../dist/studio-cli-auth.js";
import { MANAGED_CMS_EXTRA_OPERATIONS } from "../dist/managed-cms-operations.js";
import { isSafePublicUrl } from "../dist/validation-utils.js";
import { capturePagePreview } from "./page-preview.mjs";
import { accessTokenSubject, editingAbilities, parseSession, profilePath, publicSiteOrigin, readProfile, requireEditingAbilities,
  directoryEntries, selectProfileSite, selectSiteByPublicOrigin, studioGet, writeProfile } from "./niho-edit-profile.mjs";
import { NIHO_EDIT_USAGE as USAGE } from "./niho-edit-usage.mjs";

const MAX_INPUT_BYTES = 4 * 1024 * 1024;
// サイトの公開（publish）は、サイト全体を確かめるので、この時間まで待つ。
const SITE_PUBLISH_TIMEOUT_MS = 60_000;
const MAX_PAGE_CHANGE_BYTES = 16 * 1024;
const MAX_ASSET_UPLOAD_BYTES = 50 * 1024 * 1024;
/** Studio 内サイトの画像ライブラリ（assets.upload）。サーバーの上限と同じ。 */
const MAX_STUDIO_ASSET_BYTES = 20 * 1024 * 1024;
const STUDIO_ASSET_TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", avif: "image/avif", gif: "image/gif" };
const CLI_USER_AGENT = "niho-edit/0.1.0";
const LIVE_PREVIEW_COMMANDS = Object.freeze({
  "site-live-preview-read": "read",
  "site-live-preview-issue": "issue",
  "site-live-preview-disable": "disable"
});
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u;
const LOCALE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u;
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CMS_COLLECTION_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,79}$/u;
const CMS_ITEM_ID = /^[A-Za-z0-9_][A-Za-z0-9._~-]{0,127}$/u;
const RESERVED_CMS_IDS = new Set(["__proto__", "constructor", "prototype"]);
function isCmsLocalizationItemKey(value) {
  try { parseCmsLocalizationItemKey(value); return true; }
  catch { return false; }
}
function validCmsCollectionId(value) { return typeof value === "string" && CMS_COLLECTION_ID.test(value) && !RESERVED_CMS_IDS.has(value); }
function validCmsItemId(value) { return typeof value === "string" && CMS_ITEM_ID.test(value) && value !== "." && value !== ".." && !RESERVED_CMS_IDS.has(value); }

class CliError extends Error {
  constructor(readonlyCode, status = null, details = undefined) { super(readonlyCode); this.code = readonlyCode; this.status = status; this.details = details; }
}
/** Studio のエラー本文を CliError にする。知らない code もそのまま保ち、読める理由（reason・message・field・failedUrl・path・problems・fields）を残す。 */
function studioFailure(payload, status, fallback = "request_failed") {
  const error = editingApiFailure(payload, status);
  return new CliError(error.code === "request_failed" ? fallback : error.code, status, error.details);
}
/** 出力するエラーの理由。知っている形のものだけを出す（index・nodeId などは呼び出し元が足す）。 */
function failureFields(details) {
  if (Array.isArray(details)) return details.length ? { fields: details } : {};
  if (!details || typeof details !== "object") return {};
  return {
    ...(typeof details.reason === "string" ? { reason: details.reason.slice(0, 1000) } : {}),
    ...(typeof details.message === "string" ? { message: details.message.slice(0, 1000) } : {}),
    ...(typeof details.field === "string" ? { field: details.field.slice(0, 80) } : {}),
    ...(typeof details.failedUrl === "string" ? { failedUrl: details.failedUrl.slice(0, 2048) } : {}),
    ...(typeof details.path === "string" ? { path: details.path.slice(0, 2048) } : {}),
    ...(Array.isArray(details.problems) && details.problems.length ? { problems: details.problems } : {})
  };
}

function argsFromCli() {
  try {
    const options = {
      studio: { type: "boolean" }, profile: { type: "boolean" }, origin: { type: "string" }, site: { type: "string" }, "site-url": { type: "string" }, locale: { type: "string" }, json: { type: "string" }, action: { type: "string" },
      "expected-version": { type: "string" }, "components-version": { type: "string" }, "presentation-version": { type: "string" }, "cms-bindings": { type: "string" },
      revision: { type: "string" }, "operation-id": { type: "string" }, redirect: { type: "string" }, translate: { type: "string" }, base: { type: "string" }, help: { type: "boolean", short: "h" },
      name: { type: "string" }, file: { type: "string" }, "mime-type": { type: "string" }, provider: { type: "string" }, search: { type: "string" }, kind: { type: "string" }, "upload-origin": { type: "string" },
      "folder-id": { type: "string" }, cursor: { type: "string" }, limit: { type: "string" }, recent: { type: "boolean" },
      ops: { type: "string" }, "dry-run": { type: "boolean" },
      "confirm-data-loss": { type: "boolean" },
      checkpoint: { type: "string" }, approve: { type: "string", multiple: true },
      widths: { type: "string" }, compare: { type: "string" }, out: { type: "string" },
      "node": { type: "string" }, "depth": { type: "string" }, "text": { type: "string" },
      "tag": { type: "string" }, "style": { type: "string" }, "uses-token": { type: "string" }, "block": { type: "string" },
      "url": { type: "string" }, "effective-style": { type: "boolean" }, "publish-site": { type: "boolean" },
      changed: { type: "boolean" }, all: { type: "boolean" }, "migration-all": { type: "boolean" }, html: { type: "string" }, selection: { type: "string" },
      title: { type: "string" }, slug: { type: "string" }, email: { type: "string" }, role: { type: "string" }, subject: { type: "string" },
      "invitation-id": { type: "string" }, confirm: { type: "boolean" }, "show-invitation-url": { type: "boolean" }
    };
    const args = process.argv.slice(2);
    const stringOptions = new Set(Object.entries(options).filter(([, option]) => option.type === "string").map(([name]) => name));
    let foundPublish = false;
    for (let index = 0; index < args.length; index++) {
      const token = args[index];
      if (foundPublish) {
        if (token === "--site") args[index] = "--publish-site";
        continue;
      }
      if (token === "--") break;
      if (token?.startsWith("--")) {
        const [name, inlineValue] = token.slice(2).split("=", 2);
        if (inlineValue === undefined && stringOptions.has(name ?? "")) index++;
        continue;
      }
      if (token === "publish") foundPublish = true;
    }
    return parseArgs({ allowPositionals: true, options, args });
  } catch { throw new CliError("invalid_arguments"); }
}
function origin(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && value === url.origin) return url.origin;
  } catch { /* The URL parser message is not part of the CLI contract. */ }
  throw new CliError("invalid_origin");
}
const ACCESS_TOKEN_REFRESH_MARGIN_MS = 60_000;
function isFreshCloudflareAccessToken(token) {
  if (typeof token !== "string" || token.length > 4096 || /[\u0000-\u001f\u007f]/u.test(token)) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]+$/u.test(part))) return false;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return Number.isSafeInteger(claims.exp) && claims.exp * 1000 > Date.now() + ACCESS_TOKEN_REFRESH_MARGIN_MS;
  } catch { return false; }
}
function cloudflaredEnvironment() {
  const env = { ...process.env };
  for (const name of ["NIHO_EDIT_TOKEN", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_KEY",
    "STUDIO_SMOKE_ACCESS_CLIENT_ID", "STUDIO_SMOKE_ACCESS_CLIENT_SECRET"]) delete env[name];
  return env;
}
function getCachedCloudflareAccessToken(appOrigin) {
  const result = spawnSync("cloudflared", ["access", "token", "--app", appOrigin], {
    encoding: "utf8", timeout: 5_000, windowsHide: true, env: cloudflaredEnvironment()
  });
  if (result.error?.code === "ENOENT") throw new CliError("cloudflared_not_found");
  if (result.error) return null;
  const token = result.status === 0 ? result.stdout?.trim() : "";
  return isFreshCloudflareAccessToken(token) ? token : null;
}
function studioAccessToken(appOrigin, explicitToken) {
  if (explicitToken !== undefined) return explicitToken;
  let token = getCachedCloudflareAccessToken(appOrigin);
  if (token) return token;
  if (!process.stdin.isTTY) throw new CliError("cloudflared_login_required");
  const login = spawnSync("cloudflared", ["access", "login", "--quiet", appOrigin], {
    stdio: ["inherit", process.stderr.fd, "inherit"], windowsHide: true, env: cloudflaredEnvironment()
  });
  if (login.error?.code === "ENOENT") throw new CliError("cloudflared_not_found");
  if (login.error || login.status !== 0) throw new CliError("cloudflared_login_failed");
  token = getCachedCloudflareAccessToken(appOrigin);
  if (!token) throw new CliError("cloudflared_token_unavailable");
  return token;
}
async function readJsonValue(stream, maximumBytes = MAX_INPUT_BYTES) {
  const chunks = []; let size = 0;
  try {
    for await (const chunk of stream) {
      size += chunk.byteLength;
      if (size > maximumBytes) throw new CliError("input_too_large");
      chunks.push(chunk);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
}
async function readJson(stream, maximumBytes = MAX_INPUT_BYTES) {
  const value = await readJsonValue(stream, maximumBytes);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CliError("invalid_json_input");
  return value;
}
async function inputSnapshot(path) {
  if (!path) throw new CliError("missing_json_input");
  if (path !== "-") {
    try { if ((await stat(path)).size > MAX_INPUT_BYTES) throw new CliError("input_too_large"); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
  }
  const source = await readJson(path === "-" ? process.stdin : createReadStream(path));
  const snapshotKeys = Object.keys(source);
  if (!snapshotKeys.includes("document") || !snapshotKeys.includes("version") || snapshotKeys.some((key) => !["document", "version", "componentsVersion", "presentationVersion"].includes(key))
    || !isEditingApiVersion(source.version) || source.componentsVersion !== undefined && !isEditingApiVersion(source.componentsVersion)
    || source.presentationVersion !== undefined && !isEditingApiVersion(source.presentationVersion)) throw new CliError("invalid_snapshot");
  let document;
  try { document = parseEditingPageDocumentEnvelope(source.document); } catch { throw new CliError("invalid_document"); }
  return { document, version: source.version,
    ...(source.componentsVersion === undefined ? {} : { componentsVersion: source.componentsVersion }),
    ...(source.presentationVersion === undefined ? {} : { presentationVersion: source.presentationVersion }) };
}
function operationNodeId(operation) {
  if (!operation || typeof operation !== "object" || Array.isArray(operation)) return undefined;
  const candidates = [operation.nodeId, Array.isArray(operation.nodeIds) ? operation.nodeIds[0] : undefined, operation.node?.id, operation.nodes?.[0]?.id, operation.parentId];
  return candidates.find((value) => typeof value === "string" && IDENTIFIER.test(value));
}
async function inputPageOperations(path) {
  if (!path) throw new CliError("missing_json_input");
  if (path !== "-") {
    try { if ((await stat(path)).size > MAX_INPUT_BYTES) throw new CliError("input_too_large"); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
  }
  const source = await readJsonValue(path === "-" ? process.stdin : createReadStream(path));
  if (!Array.isArray(source) || source.length < 1 || source.length > PAGE_OPERATION_LIMIT) throw new CliError("invalid_operations", 400);
  const operations = [];
  for (let index = 0; index < source.length; index++) {
    try { operations.push(parsePageOperation(source[index], `$operations[${index}]`)); }
    catch (error) {
      const problem = editingOperationProblem(error, index);
      throw new CliError("invalid_operation", 400, { index, reason: problem.reason.slice(0, 400), ...(operationNodeId(source[index]) ? { nodeId: operationNodeId(source[index]) } : {}) });
    }
  }
  return operations;
}
function operationFailureDetails(details, operations) {
  if (!details || typeof details !== "object") return {};
  if (Array.isArray(details)) return failureFields(details);
  const index = Number.isSafeInteger(details.index) && details.index >= 0 && details.index < operations.length ? details.index : undefined;
  return {
    ...failureFields(details),
    ...(index === undefined ? {} : { index }),
    ...(index === undefined || !operationNodeId(operations[index]) ? {} : { nodeId: operationNodeId(operations[index]) })
  };
}
function applyPageOperationsLocally(document, operations) {
  const before = document;
  let after = structuredClone(document);
  for (let index = 0; index < operations.length; index++) {
    try { after = editDocumentById(after, operations[index], {}, [], undefined, undefined, false); }
    catch (error) {
      const problem = editingOperationProblem(error, index);
      throw new CliError("validation_failed", 422, { index, reason: problem.reason.slice(0, 400), ...(operationNodeId(operations[index]) ? { nodeId: operationNodeId(operations[index]) } : {}) });
    }
  }
  try { after = parseEditingPageDocumentEnvelope(after); }
  catch (error) {
    const index = operations.length - 1, problem = editingOperationProblem(error, index);
    throw new CliError("validation_failed", 422, { index, reason: problem.reason.slice(0, 400), ...(operationNodeId(operations[index]) ? { nodeId: operationNodeId(operations[index]) } : {}) });
  }
  return { document: after, diff: diffDocuments(before, after), touched: changedPageNodeIds(before, after) };
}
const FALLBACK_VALIDATION_NOTICE = "事前検証はローカル文書だけで行いました。ホストのtrusted contextを含まないため、保存時の最終検証はホストが行います。";
async function runPageApply(client, pageId, extra, values) {
  assertCommandOptions(values, ["locale", "ops", "cms-bindings", "dry-run", "expected-version", "operation-id"]);
  if (!IDENTIFIER.test(pageId ?? "") || extra.length || !LOCALE.test(values.locale ?? "")
    || values["dry-run"] !== undefined && typeof values["dry-run"] !== "boolean"
    || values["expected-version"] !== undefined && !isEditingApiVersion(values["expected-version"])
    || values["operation-id"] !== undefined && !OPERATION_ID.test(values["operation-id"])
    || values.ops === "-" && values["cms-bindings"] === "-") throw new CliError("invalid_arguments");
  const bindingsPath = values["cms-bindings"];
  const operations = bindingsPath !== undefined && values.ops === undefined ? [] : await inputPageOperations(values.ops);
  const target = { siteId: values.site, pageId, locale: values.locale };
  let cmsBindings;
  if (bindingsPath !== undefined) {
    if (!bindingsPath) throw new CliError("invalid_arguments");
    try {
      const raw = await readJsonValue(bindingsPath === "-" ? process.stdin : createReadStream(bindingsPath), CMS_PAGE_BINDINGS_MAX_BYTES);
      cmsBindings = raw === null ? null : parseCmsPageBindings(raw, target);
    } catch { throw new CliError("invalid_cms_bindings", 400); }
  }
  const discovery = await apiCall(() => client.discover(AbortSignal.timeout(30_000)));
  const supportsApply = discovery.operations.some((operation) => operation.id === "pages.apply");
  if (cmsBindings !== undefined && !supportsPageCmsBindings(discovery)) throw new CliError("cms_bindings_not_supported", 403);
  if (operations.some(pageOperationUsesNodeNames) && !supportsPageNodeNames(discovery, supportsApply ? "pages.apply" : "pages.save")) {
    throw new CliError("name_not_supported", 403);
  }
  if (!supportsApply && values["operation-id"] !== undefined) throw new CliError("operation_id_requires_pages_apply");
  if (supportsApply && values["operation-id"] !== undefined && values["expected-version"] === undefined) throw new CliError("operation_id_requires_expected_version", 400);
  const snapshot = await apiCall(() => client.read(target, AbortSignal.timeout(30_000)));
  const baseVersion = values["expected-version"] ?? snapshot.version;
  if (!isEditingApiVersion(baseVersion)) throw new CliError("invalid_arguments");
  const dryRun = values["dry-run"] === true;
  if (supportsApply) {
    const operationId = values["operation-id"] ?? randomUUID();
    const input = { baseVersion, operationId, operations, ...(cmsBindings === undefined ? {} : { cmsBindings }), ...(dryRun ? { dryRun: true } : {}) };
    let result;
    try { result = await apiCall(() => client.applyOperations(target, input, AbortSignal.timeout(30_000))); }
    catch (error) {
      if (error instanceof CliError) throw new CliError(error.code, error.status, { ...operationFailureDetails(error.details, operations), operationId, baseVersion });
      throw error;
    }
    if (result.status === "conflict") {
      emit({ error: "version_conflict", baseVersion, operationId }, 409, 1, "pages.apply"); return;
    }
    if (result.status === "valid") {
      emit({ status: "valid", baseVersion, operationId, diff: result.diff, touched: result.touched, validation: "host" }, 200, 0, "pages.apply"); return;
    }
    const diff = diffDocuments(snapshot.document, result.document);
    emit({ status: "applied", baseVersion, operationId, version: result.version, revision: result.revision,
      diff, touched: changedPageNodeIds(snapshot.document, result.document), validation: "host" }, 200, 0, "pages.apply"); return;
  }
  if (values["expected-version"] !== undefined && baseVersion !== snapshot.version) {
    emit({ error: "version_conflict", baseVersion, currentVersion: snapshot.version }, 409, 1, "pages.save"); return;
  }
  const local = applyPageOperationsLocally(snapshot.document, operations);
  if (dryRun) {
    emit({ status: "valid", baseVersion, diff: local.diff, touched: local.touched, validation: "local-untrusted", warning: FALLBACK_VALIDATION_NOTICE }, 200, 0, "pages.read"); return;
  }
  const saved = await apiCall(() => client.save(target, baseVersion, local.document, AbortSignal.timeout(30_000)));
  if (saved.status === "conflict") { emit({ error: "version_conflict", baseVersion }, 409, 1, "pages.save"); return; }
  emit({ status: "saved", baseVersion, version: saved.version, diff: diffDocuments(snapshot.document, saved.document),
    touched: changedPageNodeIds(snapshot.document, saved.document), validation: "host-on-save", warning: FALLBACK_VALIDATION_NOTICE }, 200, 0, "pages.save");
}

async function inputPlan(path, target) {
  if (!path) throw new CliError("missing_json_input");
  if (path !== "-") {
    try { if ((await stat(path)).size > MAX_INPUT_BYTES) throw new CliError("input_too_large"); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
  }
  const plan = await readJson(path === "-" ? process.stdin : createReadStream(path));
  const allowed = ["target", "expectedVersion", "action", "revision", "componentsVersion", "presentationVersion", "confirmationToken", "domain", "changes", "url", "affected"];
  if (Object.keys(plan).some((key) => !allowed.includes(key)) || !plan.target || typeof plan.target !== "object" || Array.isArray(plan.target)
    || Object.keys(plan.target).sort().join(",") !== "locale,pageId,siteId"
    || plan.target.siteId !== target.siteId || plan.target.pageId !== target.pageId || plan.target.locale !== target.locale
    || !isEditingApiVersion(plan.expectedVersion) || (plan.action !== "publish" && plan.action !== "rollback")
    || !isEditingApiVersion(plan.confirmationToken) || typeof plan.domain !== "string" || !Array.isArray(plan.changes)) throw new CliError("invalid_release_plan");
  if (plan.action === "publish" && plan.revision !== undefined || plan.action === "rollback" && (!Number.isSafeInteger(plan.revision) || plan.revision < 1)) throw new CliError("invalid_release_plan");
  return plan;
}
function emit(result, status = null, code = 0, operation = null) {
  process.exitCode = code;
  process.stdout.write(`${JSON.stringify({ apiVersion: "v1", httpStatus: status, operation, result })}\n`);
}
function emitSnapshot(document, version, componentsVersion, presentationVersion) {
  process.stdout.write(`${JSON.stringify({ document, version, ...(componentsVersion === undefined ? {} : { componentsVersion }), ...(presentationVersion === undefined ? {} : { presentationVersion }) })}\n`);
}
async function inputBreakpointSnapshot(path) {
  if (!path) throw new CliError("missing_json_input");
  if (path !== "-") {
    try { if ((await stat(path)).size > MAX_INPUT_BYTES) throw new CliError("input_too_large"); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
  }
  const source = await readJson(path === "-" ? process.stdin : createReadStream(path));
  if (Object.keys(source).sort().join(",") !== "settings,version" || !isEditingApiVersion(source.version)) throw new CliError("invalid_settings_snapshot");
  let settings;
  try { settings = parseBreakpointSettings(source.settings); } catch { throw new CliError("invalid_settings_snapshot"); }
  return { settings, version: source.version };
}
async function inputSiteSeoSnapshot(path) {
  if (!path) throw new CliError("missing_json_input");
  if (path !== "-") {
    try { if ((await stat(path)).size > 64 * 1024) throw new CliError("input_too_large"); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
  }
  const source = await readJson(path === "-" ? process.stdin : createReadStream(path), 64 * 1024);
  if (Object.keys(source).sort().join(",") !== "settings,version" || !isEditingApiVersion(source.version)) throw new CliError("invalid_seo_settings_snapshot");
  const settings = parseManagedSiteSeoSettings(source.settings);
  if (!settings) throw new CliError("invalid_seo_settings_snapshot");
  return { settings, version: source.version };
}
async function inputSiteIdentitySnapshot(path) {
  if (!path) throw new CliError("missing_json_input");
  if (path !== "-") {
    try { if ((await stat(path)).size > 16 * 1024) throw new CliError("input_too_large"); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
  }
  const source = await readJson(path === "-" ? process.stdin : createReadStream(path), 16 * 1024);
  const validName = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 120 && !/[\u0000-\u001f\u007f]/u.test(value);
  if (Object.keys(source).sort().join(",") !== "projectName,siteName,version" || !validName(source.projectName)
    || !validName(source.siteName) || typeof source.version !== "string" || source.version.length === 0 || source.version.length > 200) {
    throw new CliError("invalid_site_identity_snapshot");
  }
  return { projectName: source.projectName, siteName: source.siteName, version: source.version };
}
function inputSiteIdentityResult(value, status) {
  const validName = (name) => typeof name === "string" && name.trim().length > 0 && name.length <= 120 && !/[\u0000-\u001f\u007f]/u.test(name);
  if (typeof value !== "object" || value === null || Array.isArray(value)
    || !validName(value.projectName) || !validName(value.siteName)
    || typeof value.version !== "string" || value.version.length === 0 || value.version.length > 200) {
    throw new CliError("invalid_response", status);
  }
  return { projectName: value.projectName, siteName: value.siteName, version: value.version };
}
async function inputSiteRedirectSnapshot(path) {
  if (!path) throw new CliError("missing_json_input");
  if (path !== "-") {
    try { if ((await stat(path)).size > 512 * 1024) throw new CliError("input_too_large"); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
  }
  const source = await readJson(path === "-" ? process.stdin : createReadStream(path), 512 * 1024);
  if (Object.keys(source).sort().join(",") !== "redirects,version" || !isEditingApiVersion(source.version)) throw new CliError("invalid_redirect_snapshot");
  const redirects = parseManagedSiteRedirects(source.redirects, undefined, { includeCmsPaths: true });
  if (!redirects) throw new CliError("invalid_redirect_snapshot");
  return { redirects, version: source.version };
}
async function inputPageManagementJson(path, maximumBytes) {
  if (!path) throw new CliError("missing_json_input");
  if (path !== "-") {
    try { if ((await stat(path)).size > maximumBytes) throw new CliError("input_too_large"); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
  }
  return readJson(path === "-" ? process.stdin : createReadStream(path), maximumBytes);
}

async function inputPublicationSelection(path) {
  if (!path) throw new CliError("missing_selection_input");
  const value = await inputPageManagementJson(path, 64 * 1024);
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join(",") !== "pages,shared"
    || !Array.isArray(value.pages) || value.pages.length > 500 || !Array.isArray(value.shared) || value.shared.length > 5
    || value.pages.length + value.shared.length < 1) throw new CliError("invalid_selection");
  const pages = value.pages.map((page) => {
    if (!page || typeof page !== "object" || Array.isArray(page) || Object.keys(page).sort().join(",") !== "locale,pageId"
      || typeof page.pageId !== "string" || !IDENTIFIER.test(page.pageId) || typeof page.locale !== "string" || !LOCALE.test(page.locale)) throw new CliError("invalid_selection");
    return { pageId: page.pageId, locale: page.locale };
  });
  const allowed = new Set(["public-policy", "public-domain", "site-styles", "redirects", "cms-schema"]);
  if (value.shared.some((id) => typeof id !== "string" || !allowed.has(id))
    || new Set(pages.map(({ pageId, locale }) => `${pageId}\u0000${locale}`)).size !== pages.length
    || new Set(value.shared).size !== value.shared.length) throw new CliError("invalid_selection");
  return { scope: "selection", pages, shared: value.shared };
}
async function inputPageReleaseSet(path, siteId) {
  const source = await inputPageManagementJson(path, MAX_INPUT_BYTES);
  if (Object.keys(source).sort().join(",") !== "items" || !Array.isArray(source.items) || source.items.length < 1 || source.items.length > 50) throw new CliError("invalid_page_release_set");
  const seen = new Set();
  for (const item of source.items) {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some((key) => !["target", "expectedVersion", "componentsVersion", "presentationVersion"].includes(key))
      || !item.target || typeof item.target !== "object" || Array.isArray(item.target)
      || Object.keys(item.target).sort().join(",") !== "locale,pageId,siteId" || item.target.siteId !== siteId
      || !IDENTIFIER.test(item.target.pageId ?? "") || !LOCALE.test(item.target.locale ?? "") || !isEditingApiVersion(item.expectedVersion)
      || item.componentsVersion !== undefined && !isEditingApiVersion(item.componentsVersion)
      || item.presentationVersion !== undefined && !isEditingApiVersion(item.presentationVersion)) throw new CliError("invalid_page_release_set");
    const key = `${item.target.pageId}\u0000${item.target.locale}`;
    if (seen.has(key)) throw new CliError("invalid_page_release_set");
    seen.add(key);
  }
  return source.items;
}
async function inputPageReleaseSetPlan(path, siteId) {
  const plan = await inputPageManagementJson(path, MAX_INPUT_BYTES);
  if (Object.keys(plan).sort().join(",") !== "confirmationToken,domain,items,operationId,siteId"
    || plan.siteId !== siteId || !OPERATION_ID.test(plan.operationId ?? "") || typeof plan.domain !== "string"
    || !isEditingApiVersion(plan.confirmationToken) || !Array.isArray(plan.items)) throw new CliError("invalid_page_release_set_plan");
  return plan;
}
async function inputCmsSnapshot(path) {
  if (!path) throw new CliError("missing_json_input");
  if (path !== "-") {
    try { if ((await stat(path)).size > MAX_INPUT_BYTES) throw new CliError("input_too_large"); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
  }
  const source = await readJson(path === "-" ? process.stdin : createReadStream(path));
  if (!["values,version", "id,values,version"].includes(Object.keys(source).sort().join(",")) || !isEditingApiVersion(source.version)
    || source.id !== undefined && !validCmsItemId(source.id)
    || !source.values || typeof source.values !== "object" || Array.isArray(source.values)) throw new CliError("invalid_cms_snapshot");
  return { ...(source.id === undefined ? {} : { id: source.id }), version: source.version, values: source.values };
}
async function inputCmsPublishPlan(path, siteId) {
  if (!path) throw new CliError("missing_json_input");
  if (path !== "-") {
    try { if ((await stat(path)).size > MAX_INPUT_BYTES) throw new CliError("input_too_large"); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
  }
  const plan = await readJson(path === "-" ? process.stdin : createReadStream(path));
  const expectedKeys = plan.redirect === undefined ? "confirmationToken,expectedVersion,item,operationId,target" : "confirmationToken,expectedVersion,item,operationId,redirect,target";
  if (Object.keys(plan).sort().join(",") !== expectedKeys
    || !plan.target || typeof plan.target !== "object" || Array.isArray(plan.target)
    || Object.keys(plan.target).sort().join(",") !== "collectionId,itemId,siteId" || plan.target.siteId !== siteId
    || !validCmsCollectionId(plan.target.collectionId) || !validCmsItemId(plan.target.itemId)
    || !isEditingApiVersion(plan.expectedVersion) || !isEditingApiVersion(plan.confirmationToken) || !OPERATION_ID.test(plan.operationId ?? "")
    || plan.redirect !== undefined && typeof plan.redirect !== "boolean"
    || !plan.item || typeof plan.item !== "object" || Array.isArray(plan.item)) throw new CliError("invalid_cms_publish_plan");
  return plan;
}
function validAssetProvider(value) { return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u.test(value); }
function validAssetId(value) { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/u.test(value) && value !== "." && value !== ".."; }
async function inputAssetUpdate(path) {
  if (!path) throw new CliError("missing_json_input");
  if (path !== "-") {
    try { if ((await stat(path)).size > 16 * 1024) throw new CliError("input_too_large"); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
  }
  const value = await readJson(path === "-" ? process.stdin : createReadStream(path), 16 * 1024);
  if (Object.keys(value).sort().join(",") !== "changes,version" || !isEditingApiVersion(value.version)
    || !value.changes || typeof value.changes !== "object" || Array.isArray(value.changes)) throw new CliError("invalid_asset_update");
  return { version: value.version, changes: value.changes };
}
async function inputAssetReferences(path) {
  if (!path) throw new CliError("missing_json_input");
  if (path !== "-") {
    try { if ((await stat(path)).size > 256 * 1024) throw new CliError("input_too_large"); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_json_input"); }
  }
  const value = await readJson(path === "-" ? process.stdin : createReadStream(path), 256 * 1024);
  if (Object.keys(value).sort().join(",") !== "references" || !Array.isArray(value.references) || value.references.length > 5000) throw new CliError("invalid_asset_references");
  return value.references;
}
function assertCommandOptions(values, allowed) {
  const shared = ["origin", "site", "help", "studio", "profile"];
  if (Object.keys(values).some((key) => !shared.includes(key) && !allowed.includes(key))) throw new CliError("invalid_arguments");
}
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
async function apiCall(run) {
  try { return await run(); }
  catch (error) {
    if (error instanceof EditingApiClientError) {
      if (error.code === "redirect_response") throw new CliError("access_redirect", error.status, error.details);
      throw new CliError(error.code, error.status, error.details);
    }
    if (error?.name === "AbortError" || error?.name === "TimeoutError") throw new CliError("transport_error");
    throw error;
  }
}

/** Calls one Studio v2 settings operation and returns the HTTP status with its bounded JSON payload. */
function createStudioOperation({ origin: baseOrigin, siteId, headers }) {
  return async function studioOperation(method, name, body, maximumBytes) {
    let response;
    try {
      response = await fetch(`${baseOrigin}/api/edit/v2/sites/${encodeURIComponent(siteId)}/operations/${name}`, {
        method, credentials: "omit", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(30_000),
        headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
    } catch { throw new CliError("transport_error"); }
    if (response.status >= 300 && response.status < 400) throw new CliError("redirect_response", response.status);
    return { status: response.status, ok: response.ok, payload: await readJson(response.body, maximumBytes) };
  };
}

function createStudioAdminRequest({ origin: baseOrigin, headers }) {
  return async function studioAdminRequest(path, method = "GET", body = undefined) {
    let response;
    try {
      response = await fetch(`${baseOrigin}${path}`, {
        method, credentials: "omit", cache: "no-store", redirect: "manual", referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(30_000),
        headers: { ...headers, Accept: "application/json", ...(body === undefined ? {} : {
          "Content-Type": "application/json", Origin: baseOrigin, "Sec-Fetch-Site": "same-origin"
        }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
    } catch { throw new CliError("transport_error"); }
    if (response.status >= 300 && response.status < 400) throw new CliError("redirect_response", response.status);
    const payload = await readJson(response.body, 2 * 1024 * 1024);
    if (!response.ok) throw studioFailure(payload, response.status);
    return { status: response.status, payload };
  };
}

function adminText(value, maximum) {
  if (typeof value !== "string" || value.length < 1 || value.length > maximum || /[\u0000-\u001f\u007f]/u.test(value)) throw new CliError("invalid_response");
  return value;
}

function adminTimestamp(value) {
  if (typeof value === "string") return adminText(value, 40);
  if (Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000) return new Date(value * 1000).toISOString();
  throw new CliError("invalid_response");
}

function validStudioEmail(value) {
  if (typeof value !== "string" || value.length < 3 || value.length > 254 || value.trim() !== value || !/^[\x21-\x7e]+$/u.test(value)) return false;
  const parts = value.toLowerCase().split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")
    || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/u.test(local) || !domain || domain.length > 253 || domain.startsWith(".") || domain.endsWith(".")) return false;
  return domain.split(".").every((label) => label.length > 0 && label.length <= 63 && !label.startsWith("-") && !label.endsWith("-") && /^[a-z0-9-]+$/u.test(label));
}

/** 応答の未知のキーは無視し、出力する項目だけを読む。 */
function parseStudioDirectory(value) {
  if (value?.status === "forbidden") return { status: "forbidden" };
  const names = (list) => {
    if (!Array.isArray(list) || list.some((member) => !member || typeof member !== "object")) throw new CliError("invalid_response");
    return list;
  };
  const rows = directoryEntries(value);
  return { status: "ready", entries: rows.map((row, index) => {
    const { project, summary } = value.entries[index];
    const members = summary.members?.status === "ready"
      ? { status: "ready", data: names(summary.members.data).map((member) => ({ displayName: adminText(member.displayName, 120), role: member.role ?? null })) }
      : summary.members ? { status: "unavailable" } : undefined;
    return {
      project: { id: row.projectId, name: row.projectName, site: { id: row.siteId, name: row.siteName, domains: row.domains },
        members: names(project.members).map((member) => ({ displayName: adminText(member.displayName, 120) })) },
      summary: { projectId: row.projectId, siteId: row.siteId, publicationStatus: adminText(summary.publicationStatus, 20),
        publishedUrl: summary.publishedUrl, updatedAt: summary.updatedAt ?? null, ...(members ? { members } : {}) }
    };
  }) };
}

function parseStudioMembership(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.status !== "ready"
    || !Array.isArray(value.members) || value.members.length > 500 || !Array.isArray(value.invitations) || value.invitations.length > 100) {
    throw new CliError("invalid_response");
  }
  const projectName = adminText(value.projectName, 120), siteName = adminText(value.siteName, 120);
  const members = value.members.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || !(entry.email === null || typeof entry.email === "string")
      || !["owner", "editor"].includes(entry.role) || typeof entry.isCurrent !== "boolean") throw new CliError("invalid_response");
    return {
      subject: adminText(entry.subject, 128), email: entry.email === null ? null : adminText(entry.email, 320),
      role: entry.role, displayName: adminText(entry.displayName, 120), createdAt: adminTimestamp(entry.createdAt), isCurrent: entry.isCurrent
    };
  });
  const invitations = value.invitations.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)
      || !["owner", "editor"].includes(entry.role) || !["pending", "expired", "accepted", "revoked"].includes(entry.status)) throw new CliError("invalid_response");
    return { id: adminText(entry.id, 64), email: adminText(entry.email, 320), role: entry.role,
      createdAt: adminTimestamp(entry.createdAt), expiresAt: adminTimestamp(entry.expiresAt), status: entry.status };
  });
  return { status: "ready", projectName, siteName, members, invitations };
}

function parseStudioProjectCreated(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.status !== "created") throw new CliError("invalid_response");
  const projectId = adminText(value.projectId, 80), siteId = adminText(value.siteId, 80);
  if (!IDENTIFIER.test(projectId) || !IDENTIFIER.test(siteId)) throw new CliError("invalid_response");
  return { status: "created", projectId, siteId, editorPath: `/projects/${projectId}/sites/${siteId}/editor` };
}

function parseStudioInvitation(value, projectId, siteId, includeUrl) {
  const invitation = value && typeof value === "object" && !Array.isArray(value) ? value.invitation : null;
  const deliveryStatus = value?.deliveryStatus;
  if (!value || value.status !== "created" || !invitation || typeof invitation !== "object" || Array.isArray(invitation)
    || !["sent", "not_configured", "failed"].includes(deliveryStatus) || !["owner", "editor"].includes(invitation.role)) throw new CliError("invalid_response");
  const id = adminText(invitation.id, 64);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id)) throw new CliError("invalid_response");
  const parsed = { status: "created", invitation: { id, email: adminText(invitation.email, 320), role: invitation.role,
    expiresAt: adminTimestamp(invitation.expiresAt) }, deliveryStatus, invitationUrlAvailable: false };
  if (!includeUrl) return parsed;
  let url;
  try { url = new URL(adminText(value.invitationUrl, 2048)); } catch { throw new CliError("invalid_response"); }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== `/projects/${encodeURIComponent(projectId)}/sites/${encodeURIComponent(siteId)}/invite`
    || url.searchParams.size !== 1 || !/^[A-Za-z0-9_-]{43}$/u.test(url.searchParams.get("token") ?? "") || url.hash) throw new CliError("invalid_response");
  return { ...parsed, invitationUrlAvailable: true, invitationUrl: url.href };
}

async function runStudioAdminCommand(command, pageId, extra, values, { baseOrigin, profileToken, activeProfile }) {
  if (!values.studio || values.profile && !activeProfile) throw new CliError("invalid_arguments");
  if (explicitServiceAuth()) throw new CliError("human_access_required", null, { reason: "プロジェクト管理は人のCloudflare Accessログインを使います。Service Authには対応していません。" });
  let token = profileToken ?? process.env.NIHO_EDIT_TOKEN;
  if (!activeProfile) token = studioAccessToken(baseOrigin, token);
  if (typeof token !== "string" || !token || token.length > 4096 || /[\u0000-\u001f\u007f]/u.test(token)) throw new CliError("missing_token");
  const headers = { "User-Agent": CLI_USER_AGENT, "X-Studio-CMS-Version": "2", "cf-access-token": token };
  const request = createStudioAdminRequest({ origin: baseOrigin, headers });
  const readProjects = async () => {
    const { payload } = await request("/api/projects");
    return directoryEntries(payload);
  };

  if (command === "projects") {
    assertCommandOptions(values, []);
    if (pageId !== undefined || extra.length || values.site !== undefined || activeProfile) throw new CliError("invalid_arguments");
    const { payload } = await request("/api/projects");
    process.stdout.write(`${JSON.stringify(parseStudioDirectory(payload))}\n`);
    return;
  }

  if (command === "project-create") {
    assertCommandOptions(values, ["title", "slug", "locale", "confirm"]);
    const title = values.title, slug = values.slug, locale = values.locale ?? "ja";
    const safeTitle = typeof title === "string" && title.trim().length > 0 && title.length <= 120 && !/[\u0000-\u001f\u007f]/u.test(title);
    if (pageId !== undefined || extra.length || values.site !== undefined || activeProfile || !safeTitle
      || typeof slug !== "string" || slug.length > 63 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug)
      || locale.length > 40 || !["ja", "en"].includes(locale) || !LOCALE.test(locale)) throw new CliError("invalid_arguments");
    if (!values.confirm) throw new CliError("confirmation_required", null, { reason: "プロジェクトを作成するには --confirm を指定してください。" });
    const { status, payload } = await request("/api/projects", "POST", { title, slug, locale });
    if (status !== 201) throw new CliError("invalid_response", status);
    emit(parseStudioProjectCreated(payload), status, 0, "project.create");
    return;
  }

  const allowed = ["email", "role", "subject", "invitation-id", "confirm", "show-invitation-url"];
  assertCommandOptions(values, allowed);
  if (!values.site || !IDENTIFIER.test(values.site) || !["list", "invite", "revoke", "role", "remove"].includes(pageId ?? "") || extra.length) {
    throw new CliError("invalid_arguments");
  }
  if (activeProfile && values.site !== activeProfile.siteId) throw new CliError("invalid_arguments");
  const action = pageId;
  if (action === "list") {
    if (values.email !== undefined || values.role !== undefined || values.subject !== undefined || values["invitation-id"] !== undefined
      || values.confirm || values["show-invitation-url"]) throw new CliError("invalid_arguments");
  } else if (!values.confirm) {
    throw new CliError("confirmation_required", null, { reason: "メンバーを変更するには --confirm を指定してください。" });
  }
  if (action !== "invite" && values["show-invitation-url"]) throw new CliError("invalid_arguments");
  if (["invite", "revoke"].includes(action) && values.subject !== undefined
    || ["role", "remove"].includes(action) && (values.email !== undefined || values["invitation-id"] !== undefined)) throw new CliError("invalid_arguments");

  const entries = await readProjects();
  const matches = entries.filter((entry) => entry.siteId === values.site);
  if (matches.length !== 1) throw new CliError(matches.length === 0 ? "site_not_found" : "ambiguous_site");
  const target = matches[0];
  const base = `/api/projects/${encodeURIComponent(target.projectId)}/sites/${encodeURIComponent(target.siteId)}`;
  if (action === "list") {
    const { payload } = await request(`${base}/membership`);
    process.stdout.write(`${JSON.stringify(parseStudioMembership(payload))}\n`);
    return;
  }

  if (action === "invite") {
    const email = values.email;
    const role = values.role ?? "editor";
    if (!validStudioEmail(email) || !["owner", "editor"].includes(role) || values.subject !== undefined || values["invitation-id"] !== undefined) throw new CliError("invalid_arguments");
    const { status, payload } = await request(`${base}/invitations`, "POST", { email, role, expiresInDays: 7 });
    if (status !== 201) throw new CliError("invalid_response", status);
    emit(parseStudioInvitation(payload, target.projectId, target.siteId, values["show-invitation-url"] === true), status, 0, "members.invite");
    return;
  }

  if (action === "revoke") {
    const invitationId = values["invitation-id"];
    if (typeof invitationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(invitationId)
      || values.email !== undefined || values.role !== undefined || values.subject !== undefined) throw new CliError("invalid_arguments");
    const { status, payload } = await request(`${base}/invitations/revoke`, "POST", { invitationId });
    emit(payload, status, 0, "members.invitation.revoke");
    return;
  }

  const subject = values.subject;
  if (typeof subject !== "string" || subject.length > 128 || subject.trim() !== subject || /\p{Cc}/u.test(subject)) throw new CliError("invalid_arguments");
  if (accessTokenSubject(token) === subject) throw new CliError("self_mutation_rejected", 409);
  if (action === "role") {
    if (!["owner", "editor"].includes(values.role) || values.email !== undefined || values["invitation-id"] !== undefined) throw new CliError("invalid_arguments");
    const { status, payload } = await request(`${base}/members/role`, "POST", { subject, role: values.role });
    emit(payload, status, 0, "members.role.change");
    return;
  }
  if (values.role !== undefined) throw new CliError("invalid_arguments");
  const { status, payload } = await request(`${base}/members/remove`, "POST", { subject });
  emit(payload, status, 0, "members.remove");
}

/** Reads and registers immutable site JavaScript through the existing delegated Studio grant. */
function createStudioSiteScript({ origin: baseOrigin, siteId, headers }) {
  return async function siteScript(method, value) {
    const read = method === "GET";
    const operation = read ? `site.scripts.read/${encodeURIComponent(value)}` : "site.scripts.upload";
    let response;
    try {
      response = await fetch(`${baseOrigin}/api/edit/v2/sites/${encodeURIComponent(siteId)}/operations/${operation}`, {
        method, credentials: "omit", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(30_000),
        headers: { ...headers, ...(read ? {} : { "Content-Type": "text/javascript; charset=utf-8" }) },
        ...(read ? {} : { body: value })
      });
    } catch { throw new CliError("transport_error"); }
    if (response.status >= 300 && response.status < 400) throw new CliError("redirect_response", response.status);
    if (!response.ok) {
      const payload = await readJson(response.body, 16 * 1024);
      const error = editingApiFailure(payload, response.status);
      throw new CliError(error.code, response.status, error.details);
    }
    if (!read) return readJson(response.body, 16 * 1024);
    const declared = Number(response.headers.get("Content-Length") ?? "0");
    if (Number.isFinite(declared) && declared > 256 * 1024) throw new CliError("invalid_response", response.status);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > 256 * 1024) throw new CliError("invalid_response", response.status);
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw new CliError("invalid_response", response.status); }
  };
}

/** The `site.public.read` wire shape with both versions, or null when the response is malformed. */
function parsePublicSettings(payload) {
  const { domain, origins, forms, map } = payload;
  if (!domain || (domain.hostname !== null && typeof domain.hostname !== "string") || typeof domain.noindex !== "boolean"
    || domain.pathPrefix !== undefined && typeof domain.pathPrefix !== "string"
    || !isEditingApiVersion(domain.version) || !origins || !isEditingApiVersion(origins.version)
    || !Array.isArray(origins.frameOrigins) || !origins.frameOrigins.every((value) => typeof value === "string")
    || !Array.isArray(origins.resourceOrigins) || !origins.resourceOrigins.every((value) => typeof value === "string")
    || origins.scriptOrigins !== undefined && (!Array.isArray(origins.scriptOrigins) || !origins.scriptOrigins.every((value) => typeof value === "string"))
    || origins.connectOrigins !== undefined && (!Array.isArray(origins.connectOrigins) || !origins.connectOrigins.every((value) => typeof value === "string"))) return null;
  // フォームの通知先（#731）は、対応する Studio だけが返す。版は origins と同じ。
  if (forms !== undefined && (!forms || !isEditingApiVersion(forms.version) || !Array.isArray(forms.notifyEmails)
    || !forms.notifyEmails.every((value) => typeof value === "string"))) return null;
  // 地図の画像の配信元（#969）も、対応する Studio だけが返す。null は既定。
  if (map !== undefined && (!map || !isEditingApiVersion(map.version)
    || ![map.tileUrl, map.attribution, map.attributionUrl].every((value) => value === null || typeof value === "string"))) return null;
  return {
    domain: { hostname: domain.hostname, pathPrefix: domain.pathPrefix ?? "", noindex: domain.noindex, version: domain.version },
    origins: { frameOrigins: origins.frameOrigins, resourceOrigins: origins.resourceOrigins,
      ...(origins.scriptOrigins === undefined ? {} : { scriptOrigins: origins.scriptOrigins }),
      ...(origins.connectOrigins === undefined ? {} : { connectOrigins: origins.connectOrigins }), version: origins.version },
    ...(forms ? { forms: { notifyEmails: forms.notifyEmails, version: forms.version } } : {}),
    ...(map ? { map: { tileUrl: map.tileUrl, attribution: map.attribution, attributionUrl: map.attributionUrl, version: map.version } } : {})
  };
}

async function runNormalization(action, values, client, scope) {
  const { runNormalizationCli } = await import("./normalize.mjs");
  const fail = (code, status) => { throw new CliError(code, status); };
  const result = await runNormalizationCli(action, values, {
    client, scope, inputJson: inputPageManagementJson, maximumBytes: MAX_INPUT_BYTES, stableJson, fail, apiCall
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

async function runLocalization(client, operation, values, positionals, studioAccessHeaders) {
  const { id, method } = operation;
  const itemTarget = ["localization.items.read", "localization.items.command", "localization.items.translate", "localization.preview"].includes(id);
  const hasCursor = id === "localization.items.list" || id === "localization.preview";
  const argumentCount = id === "localization.preview" ? 2 : Number(itemTarget || id === "localization.jobs.read");
  assertCommandOptions(values, method === "GET" ? (hasCursor ? ["cursor"] : []) : ["json"]);
  if (positionals.length !== argumentCount) throw new CliError("invalid_arguments");
  const [target, previewId] = positionals;
  let input = itemTarget ? { itemKey: target } : {};
  if (id === "localization.jobs.read") input.jobId = target;
  if (id === "localization.preview") input.previewId = previewId;
  if (hasCursor) input.cursor = values.cursor ?? null;
  if (method !== "GET") {
    if (!values.json) throw new CliError("missing_json_input");
    const data = await readJson(values.json === "-" ? process.stdin : createReadStream(values.json), EDITING_LOCALIZATION_INPUT_BYTES);
    if (itemTarget && Object.hasOwn(data, "itemKey")) throw new CliError("invalid_json_input");
    input = { ...data, ...input };
  }

  if (values.studio) {
    const studioOperation = {
      "localization.overview": "cms.localization.overview",
      "localization.items.list": "cms.localization.items.list",
      "localization.items.read": "cms.localization.items.read",
      "localization.items.command": "cms.localization.items.command",
      "localization.release.read": "cms.localization.release.current",
      // 英語の自動翻訳（#909）。訳して英語の下書きに入れる。公開後の翻訳が失敗していた項目は、訳して英語も公開する。
      "localization.items.translate": "cms.localization.items.translate",
      "localization.jobs.read": "cms.localization.jobs.read"
    }[id];
    if (!studioOperation || itemTarget && !isCmsLocalizationItemKey(input.itemKey)) throw new CliError("invalid_arguments");
    let studioInput = input;
    if (id === "localization.items.list") {
      if (input.cursor !== null) throw new CliError("invalid_arguments");
      studioInput = {};
    }
    if (id === "localization.release.read") studioInput = {};
    if (id === "localization.items.translate") {
      if (input.operationId !== undefined && typeof input.operationId !== "string") throw new CliError("invalid_json_input");
      studioInput = { itemKey: input.itemKey, operationId: input.operationId ?? randomUUID() };
    }
    if (id === "localization.jobs.read") studioInput = { jobId: input.jobId };
    const base = `${origin(values.origin)}/api/edit/v2/sites/${encodeURIComponent(values.site)}/operations`;
    const studioHeaders = { "User-Agent": CLI_USER_AGENT, "Content-Type": "application/json", "X-Studio-CMS-Version": "2", ...studioAccessHeaders };
    const studioPost = async (name, body) => {
      let response;
      try {
        response = await fetch(`${base}/${name}`, { method: "POST", credentials: "omit", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(name === "cms.localization.items.translate" ? 300_000 : 30_000),
          headers: { ...studioHeaders, ...(typeof body.operationId === "string" ? { "X-Studio-Operation-Key": body.operationId } : {}) },
          body: JSON.stringify({ siteId: values.site, ...body }) });
      } catch { throw new CliError("transport_error"); }
      if (response.status >= 300 && response.status < 400) throw new CliError("redirect_response", response.status);
      return { response, payload: await readJson(response.body, 2 * 1024 * 1024) };
    };
    const { response, payload } = await studioPost(studioOperation, studioInput);
    let result = payload;
    if (response.ok && payload.status === "ready" && (id === "localization.items.list" || id === "localization.items.read")) {
      const labels = await studioPost("cms.localization.overview", {});
      if (!labels.response.ok || labels.payload.status !== "ready" || !labels.payload.overview?.languages
        || typeof labels.payload.overview.languages.source !== "string" || typeof labels.payload.overview.languages.target !== "string") {
        emit(labels.payload, labels.response.status, 1, "cms.localization.overview");
        return;
      }
      const statusLabel = (state) => state === "source-changed" ? `${labels.payload.overview.languages.source}の方が新しい`
        : state === "reviewed" ? `${labels.payload.overview.languages.target}あり` : state === "excluded" ? "対象外" : "未翻訳";
      const withLabel = (item) => item && typeof item === "object" && typeof item.state === "string"
        ? { ...item, stateLabel: statusLabel(item.state) } : item;
      result = { ...payload,
        ...(Array.isArray(payload.items) ? { items: payload.items.map(withLabel) } : {}),
        ...(payload.item && typeof payload.item === "object" ? { item: withLabel(payload.item) } : {}) };
    }
    emit(result, response.status, response.ok ? 0 : 1, studioOperation);
    return;
  }

  let result;
  try { result = await apiCall(() => client.executeLocalization(id, input, AbortSignal.timeout(30_000))); }
  catch (error) {
    if (error instanceof TypeError) throw new CliError(method === "GET" ? "invalid_arguments" : "invalid_json_input");
    throw error;
  }
  if (result.status === "conflict") {
    emit(editingLocalizationConflictBody(result), 409, 1, id);
    return;
  }
  emit(result, 200, 0, id);
}

function normalizedPublicPath(value) {
  return value.length > 1 ? value.replace(/\/+$/u, "") : value;
}
async function pageIdFromPublicUrl(client, value, locale) {
  let publicUrl;
  try {
    publicUrl = new URL(value);
    if (publicUrl.protocol !== "https:" || publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash) throw new Error("invalid public URL");
  } catch { throw new CliError("invalid_public_url"); }
  const catalog = await apiCall(() => client.readPageCatalog(AbortSignal.timeout(30_000)));
  let route;
  try { route = normalizedPublicPath(decodeURIComponent(publicUrl.pathname)); }
  catch { throw new CliError("invalid_public_url"); }
  const candidates = catalog.pages.filter((page) => page.locale === locale && typeof page.path === "string"
    && normalizedPublicPath(page.path.startsWith("/") ? page.path : "/" + page.path) === route);
  if (candidates.length !== 1) throw new CliError("page_not_found", 404);
  return candidates[0].pageId;
}
async function runPageInspection(client, command, pageId, extra, values) {
  const allowed = ["locale", "node", "depth", "text", "name", "tag", "style", "uses-token", "block", "url", "limit", "cursor", "effective-style"];
  assertCommandOptions(values, allowed);
  if (!LOCALE.test(values.locale ?? "")) throw new CliError("invalid_arguments");
  let targetPageId = pageId;
  let query;
  if (command === "outline") {
    if (!IDENTIFIER.test(pageId ?? "") || extra.length || values.url !== undefined || values.text !== undefined || values.name !== undefined
      || values.tag !== undefined || values.style !== undefined || values["uses-token"] !== undefined || values.block !== undefined || values["effective-style"] !== undefined) {
      throw new CliError("invalid_arguments");
    }
    query = { view: "outline", ...(values.node === undefined ? {} : { node: values.node }),
      ...(values.depth === undefined ? {} : { depth: values.depth }), ...(values.limit === undefined ? {} : { limit: Number(values.limit) }),
      ...(values.cursor === undefined ? {} : { cursor: values.cursor }) };
  } else if (command === "find") {
    if (extra.length || values.depth !== undefined || values["effective-style"] !== undefined) throw new CliError("invalid_arguments");
    if (values.url !== undefined) {
      if (pageId !== undefined || values.node === undefined) throw new CliError("invalid_arguments");
      targetPageId = await pageIdFromPublicUrl(client, values.url, values.locale);
    } else if (!IDENTIFIER.test(pageId ?? "")) throw new CliError("invalid_arguments");
    query = { view: "find", ...(values.text === undefined ? {} : { text: values.text }), ...(values.name === undefined ? {} : { name: values.name }),
      ...(values.tag === undefined ? {} : { tag: values.tag }), ...(values.style === undefined ? {} : { style: values.style }),
      ...(values["uses-token"] === undefined ? {} : { usesToken: values["uses-token"] }), ...(values.block === undefined ? {} : { block: values.block }),
      ...(values.node === undefined ? {} : { node: values.node }), ...(values.limit === undefined ? {} : { limit: Number(values.limit) }),
      ...(values.cursor === undefined ? {} : { cursor: values.cursor }) };
  } else {
    if (!IDENTIFIER.test(pageId ?? "") || extra.length !== 1 || !IDENTIFIER.test(extra[0]) || values.node !== undefined || values.depth !== undefined
      || values.text !== undefined || values.name !== undefined || values.tag !== undefined || values.style !== undefined || values["uses-token"] !== undefined
      || values.block !== undefined || values.url !== undefined) throw new CliError("invalid_arguments");
    const effective = values["effective-style"] === true;
    if (values["effective-style"] !== undefined && typeof values["effective-style"] !== "boolean" || effective && (values.limit !== undefined || values.cursor !== undefined)) throw new CliError("invalid_arguments");
    query = effective ? { view: "effectiveStyle", node: extra[0] } : { view: "subtree", node: extra[0],
      ...(values.limit === undefined ? {} : { limit: Number(values.limit) }), ...(values.cursor === undefined ? {} : { cursor: values.cursor }) };
  }
  const parsed = parsePageInspectQuery(query);
  if (!parsed) throw new CliError("invalid_arguments");
  const target = { siteId: values.site, pageId: targetPageId, locale: values.locale };
  const discovery = await apiCall(() => client.discover(AbortSignal.timeout(30_000)));
  if (discovery.operations.some((operation) => operation.id === "pages.inspect")) {
    const result = await apiCall(() => client.inspectPage(target, parsed, AbortSignal.timeout(30_000)));
    process.stdout.write(JSON.stringify(result) + "\n"); return;
  }
  const snapshot = await apiCall(() => client.read(target, AbortSignal.timeout(30_000)));
  let projected;
  try { projected = inspectPageDocument(snapshot.document, parsed); }
  catch (error) {
    if (error instanceof PageInspectError) throw new CliError(error.code, error.code === "node_not_found" ? 404 : error.code === "result_too_large" ? 413 : 400);
    throw error;
  }
  process.stdout.write(JSON.stringify({ ...projected, version: snapshot.version,
    ...(snapshot.cmsBindings === undefined ? {} : { cmsBindings: snapshot.cmsBindings }),
    ...(snapshot.componentsVersion === undefined ? {} : { componentsVersion: snapshot.componentsVersion }),
    ...(snapshot.presentationVersion === undefined ? {} : { presentationVersion: snapshot.presentationVersion }) }) + "\n");
}

async function runPagePreview(client, pageId, extra, values, baseOrigin, authorizationHeaders) {
  assertCommandOptions(values, ["locale", "widths", "compare", "out"]);
  if (!IDENTIFIER.test(pageId ?? "") || extra.length || !LOCALE.test(values.locale ?? "")
    || !/^[1-9]\d{0,3}(?:,[1-9]\d{0,3}){0,7}$/u.test(values.widths ?? "")
    || values.compare !== undefined && values.compare !== "published" || values.out !== undefined && (!values.out.trim() || values.out.includes("\u0000"))) {
    throw new CliError("invalid_arguments");
  }
  const widths = values.widths.split(",").map(Number);
  if (widths.some((width) => width > 4096) || new Set(widths).size !== widths.length) throw new CliError("invalid_arguments");
  const target = { siteId: values.site, pageId, locale: values.locale };
  const discovery = await apiCall(() => client.discover(AbortSignal.timeout(30_000)));
  if (!discovery.operations.some(({ id }) => id === "pages.preview-intent")) throw new CliError("preview_not_supported", 404);

  let publishedUrl;
  if (values.compare === "published") {
    const catalog = await apiCall(() => client.readPageCatalog(AbortSignal.timeout(30_000)));
    const page = catalog.pages.find((entry) => entry.pageId === pageId && entry.locale === values.locale && entry.published === true && entry.visibility === "public" && entry.kind === "page");
    if (!page?.path || !page.path.startsWith("/") || !isSafePublicUrl(page.path) || /[?#]/u.test(page.path)) throw new CliError("published_page_not_found", 404);
    publishedUrl = new URL(page.path, baseOrigin).href;
  }
  const intent = await apiCall(() => client.createPagePreviewIntent(target, AbortSignal.timeout(30_000)));
  let screenshots;
  try { screenshots = await capturePagePreview({ ...intent, publishedUrl, widths, out: values.out, authorizationHeaders }); }
  catch { throw new CliError("preview_capture_failed"); }
  process.stdout.write(`${JSON.stringify({ ...intent, publishedUrl, screenshots })}\n`);
}

function profileError(error, fallback = "profile_unavailable") {
  if (error instanceof CliError) return error;
  return new CliError(typeof error?.code === "string" ? error.code : fallback,
    Number.isSafeInteger(error?.status) ? error.status : null, error?.details);
}

function explicitServiceAuth() {
  return process.env.CF_ACCESS_CLIENT_ID !== undefined || process.env.CF_ACCESS_CLIENT_SECRET !== undefined;
}

function assertNoExplicitProfileAuth() {
  if (process.env.NIHO_EDIT_TOKEN !== undefined || explicitServiceAuth()) {
    throw new CliError("profile_auth_override", null, { reason: "--profile は保存済みのCloudflare Accessログインだけを使います。tokenやService Authとの併用はできません。" });
  }
}

function cachedProfileToken(profile) {
  const token = getCachedCloudflareAccessToken(profile.origin);
  if (!token) throw new CliError("profile_login_required", null, { reason: "niho-edit auth login を対話端末で実行してください。" });
  const subject = accessTokenSubject(token);
  if (subject !== profile.subject) {
    throw new CliError("profile_account_mismatch", 403, { reason: "保存済みログインのアカウントがprofileと一致しません。niho-edit setupを再実行してください。" });
  }
  return token;
}

async function verifiedProfileTarget(profile, token, { publicOrigin } = {}) {
  let session, directory, site;
  try {
    session = parseSession(await studioGet(profile.origin, "/api/session", token));
    if (accessTokenSubject(token) !== session.subject || profile.subject !== session.subject) {
      throw new CliError("profile_account_mismatch", 403, { reason: "Studioが確認したアカウントがprofileと一致しません。niho-edit setupを再実行してください。" });
    }
    directory = await studioGet(profile.origin, "/api/projects", token);
    site = publicOrigin === undefined ? selectProfileSite(directory, profile.siteId) : selectSiteByPublicOrigin(directory, publicOrigin);
  } catch (error) { throw profileError(error, "profile_verification_failed"); }
  const headers = { "User-Agent": CLI_USER_AGENT, "X-Studio-CMS-Version": "2", "cf-access-token": token };
  const client = createPageEditingApiClient({ origin: profile.origin, siteId: site.siteId, credentials: "omit", headers, preferLegacyDiscovery: true });
  const discovery = await apiCall(() => client.discover(AbortSignal.timeout(30_000)));
  return { session, site, abilities: editingAbilities(discovery) };
}

function printProfileVerification({ origin: baseOrigin, session, site, abilities }) {
  process.stdout.write([
    `Studio: ${baseOrigin}`,
    `Site: ${site.siteName} (${site.siteId})`,
    `Account: ${session.email}`,
    `Abilities: pages.read=${abilities["pages.read"]} pages.edit=${abilities["pages.edit"]} site.publish=${abilities["site.publish"]}`
  ].join("\n") + "\n");
}

async function confirmProfileWrite() {
  const terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try { return /^(?:y|yes)$/iu.test((await terminal.question("このアカウントとサイトをprofileに保存しますか? [y/N] ")).trim()); }
  finally { terminal.close(); }
}

async function runSetup(values, positionals) {
  if (positionals.length !== 1 || values.profile || values.studio || values.site !== undefined || values.help
    || Object.keys(values).some((key) => !["origin", "site-url"].includes(key)) || values.origin === undefined || values["site-url"] === undefined) {
    throw new CliError("invalid_arguments");
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new CliError("interactive_terminal_required");
  assertNoExplicitProfileAuth();
  const baseOrigin = origin(values.origin);
  let siteOrigin;
  try { siteOrigin = publicSiteOrigin(values["site-url"]); } catch (error) { throw profileError(error, "invalid_site_url"); }
  const token = studioAccessToken(baseOrigin, undefined);
  const tokenSubject = accessTokenSubject(token);
  if (!tokenSubject) throw new CliError("invalid_access_identity", 401);
  const pendingProfile = { version: 1, origin: baseOrigin, siteId: "pending", subject: tokenSubject };
  let verified;
  try {
    verified = await verifiedProfileTarget(pendingProfile, token, { publicOrigin: siteOrigin });
    requireEditingAbilities(verified.abilities);
  } catch (error) { throw profileError(error, "setup_verification_failed"); }
  printProfileVerification({ origin: baseOrigin, ...verified });
  if (!await confirmProfileWrite()) throw new CliError("setup_cancelled");
  try { await writeProfile({ version: 1, origin: baseOrigin, siteId: verified.site.siteId, subject: verified.session.subject }); }
  catch (error) { throw profileError(error); }
  process.stdout.write(`Profile: ${profilePath()}\n`);
}

async function runAuth(values, positionals) {
  const [, action, ...extra] = positionals;
  if (values.origin !== undefined || values.site !== undefined || values.studio || values.help
    || Object.keys(values).some((key) => key !== "profile") || extra.length || !["status", "login"].includes(action)) {
    throw new CliError("invalid_arguments");
  }
  assertNoExplicitProfileAuth();
  if (action === "login" && (!process.stdin.isTTY || !process.stdout.isTTY)) throw new CliError("interactive_terminal_required");
  let profile;
  try { profile = await readProfile(); } catch (error) { throw profileError(error); }
  let token;
  if (action === "login") {
    token = studioAccessToken(profile.origin, undefined);
    if (accessTokenSubject(token) !== profile.subject) {
      throw new CliError("profile_account_mismatch", 403, { reason: "ログインしたアカウントがprofileと一致しません。niho-edit setupを再実行してください。" });
    }
  } else token = cachedProfileToken(profile);
  const verified = await verifiedProfileTarget(profile, token);
  if (action === "login") {
    try { requireEditingAbilities(verified.abilities); } catch (error) { throw profileError(error); }
  }
  process.stdout.write(`${JSON.stringify({ status: "authenticated", origin: profile.origin,
    account: { subject: verified.session.subject, email: verified.session.email },
    site: { id: verified.site.siteId, name: verified.site.siteName, domains: verified.site.domains }, abilities: verified.abilities })}\n`);
}

let mcpMode = false;

async function main() {
  const { values, positionals } = argsFromCli();
  if (values.help) { process.stdout.write(`${USAGE}\n`); return; }
  const [command, pageId, ...extra] = positionals;
  if (command === "setup") { await runSetup(values, positionals); return; }
  if (command === "auth") { await runAuth(values, positionals); return; }
  if (values.profile && ["projects", "project-create"].includes(command)) throw new CliError("invalid_arguments");

  let activeProfile = null, profileToken = null;
  if (values.profile) {
    if (values.origin !== undefined || values.site !== undefined) throw new CliError("profile_target_override");
    if (command === "mcp") throw new CliError("invalid_arguments");
    if (command === "publish" && !values.selection) {
      throw new CliError("profile_publication_selection_required", null, { reason: "公開するページと言語を選択してください。選択公開に対応したCLIとStudioが必要です。" });
    }
    assertNoExplicitProfileAuth();
    try { activeProfile = await readProfile(); } catch (error) { throw profileError(error); }
    profileToken = cachedProfileToken(activeProfile);
    values.origin = activeProfile.origin;
    values.site = activeProfile.siteId;
    values.studio = true;
  } else if (values["site-url"] !== undefined) throw new CliError("invalid_arguments");
  if (command === "mcp") {
    mcpMode = true;
    assertCommandOptions(values, []);
    if (values.studio || pageId !== undefined || extra.length) throw new CliError("invalid_arguments");
    const baseOrigin = origin(values.origin);
    if (!IDENTIFIER.test(values.site ?? "")) throw new CliError("invalid_site");
    const token = process.env.NIHO_EDIT_TOKEN;
    const accessClientId = process.env.CF_ACCESS_CLIENT_ID;
    const accessClientSecret = process.env.CF_ACCESS_CLIENT_SECRET;
    const hasAccessCredentials = accessClientId !== undefined || accessClientSecret !== undefined;
    if (hasAccessCredentials && (!SERVICE_CLIENT_ID.test(accessClientId ?? "") || !/^[\x21-\x7e]{1,512}$/u.test(accessClientSecret ?? ""))) {
      throw new CliError("invalid_access_credentials");
    }
    if (!hasAccessCredentials && (typeof token !== "string" || !token || token.length > 4096 || /[\u0000-\u001f\u007f]/u.test(token))) {
      throw new CliError("missing_token");
    }
    const { startMcpServer } = await import("./niho-edit-mcp.mjs");
    startMcpServer({ origin: baseOrigin, siteId: values.site });
    return;
  }
  // サイトの公開は publish の1つ（#528）。撤去した指定は、分かる誤りにする。
  if (command === "publish" && (values["publish-site"] || values.changed || values.all || pageId !== undefined)) {
    throw new CliError("publish_scope_removed", null, { reason: "publish は、未公開の変更（ページ・スタイル・設定・転送）をまとめて公開します。--changed・--site・--all・ページの指定は使えません。CMS の項目は cms-publish で公開します。" });
  }
  if (command === "styles" && pageId === "publish") {
    throw new CliError("styles_publish_removed", null, { reason: "共通スタイルは styles edit で下書きに保存し、publish でサイトと一緒に公開します。" });
  }
  // Studio の CMS の公開は cms-publish の1つ（#528）。英語は日本語と一緒に公開し、予約公開は無い。撤去した入口は、分かる誤りにする。
  if (values.studio && (command === "cms-publish-plan" || command === "cms-publish" && pageId === undefined)) {
    throw new CliError("cms_publish_plan_removed", null, { reason: "Studio の CMS 項目は cms-publish <collectionId> <itemId> で、確認の段階を挟まずに公開します。英語の訳がそろっていれば一緒に公開します。" });
  }
  if (values.studio && (command === "localization-item-release-prepare" || command === "localization-release-prepare" || command === "localization-release-apply")) {
    throw new CliError("localization_release_removed", null, { reason: "英語は、日本語の項目と一緒に cms-publish <collectionId> <itemId> で公開します。英語だけを公開する入口はありません。" });
  }
  if (values.studio && command === "cms-v2" && /^cms\.(?:schedule\.|localization\.release\.(?:plan|apply)$)/u.test(pageId ?? "")) {
    throw new CliError("cms_operation_removed", null, { reason: pageId.startsWith("cms.schedule.")
      ? "予約公開は無くなりました。項目は cms-publish <collectionId> <itemId> で公開します。"
      : "英語は、日本語の項目と一緒に cms-publish <collectionId> <itemId> で公開します。" });
  }
  if ((command !== "preview" && values.widths !== undefined) || (command !== "preview" && values.compare !== undefined)
    || (!["preview", "import-html"].includes(command) && values.out !== undefined)) throw new CliError("invalid_arguments");
  if (command !== "check" && values.html !== undefined) throw new CliError("invalid_arguments");
  if (["pull", "check", "push"].includes(command)) {
    assertCommandOptions(values, command === "check" ? ["all", "html"] : []);
    if (!values.studio || extra.length) throw new CliError("invalid_arguments");
  }
  if (command === "import-html") {
    assertCommandOptions(values, ["out", "locale"]);
    if (!values.studio || !pageId || extra.length || !values.out || !LOCALE.test(values.locale ?? "ja")) throw new CliError("invalid_arguments");
  }
  if (command !== "apply" && (values.ops !== undefined || values["cms-bindings"] !== undefined || values["dry-run"] !== undefined)) throw new CliError("invalid_arguments");
  if (command !== "normalize" && (values.checkpoint !== undefined || values.approve !== undefined)) throw new CliError("invalid_arguments");
  if (!["outline", "find", "get"].includes(command) && ["node", "depth", "text", "tag", "style", "uses-token", "block", "url", "effective-style"].some((key) => values[key] !== undefined)) throw new CliError("invalid_arguments");
  if (command === "normalize") {
    const offline = ["analyze", "plan"].includes(pageId);
    assertCommandOptions(values, pageId === "apply" ? ["json", "checkpoint", "approve"] : ["json"]);
    if (extra.length || !values.json || !["analyze", "plan", "apply", "resume", "undo", "verify"].includes(pageId)
      || !offline && values.json === "-" || pageId === "apply" && (!values.checkpoint || values.checkpoint === "-")) throw new CliError("invalid_arguments");
    if (offline) {
      await runNormalization(pageId, values);
      return;
    }
  }
  if (command === "lint") {
    assertCommandOptions(values, ["locale"]);
    if (extra.length || !pageId || (pageId === "all" ? values.locale !== undefined : !LOCALE.test(values.locale ?? ""))) throw new CliError("invalid_arguments");
  }
  if (command === "cms-diff") {
    assertCommandOptions(values, ["base", "json"]);
    if (pageId !== undefined || extra.length) throw new CliError("invalid_arguments");
    const [base, edited] = await Promise.all([inputCmsSnapshot(values.base), inputCmsSnapshot(values.json)]);
    if (base.version !== edited.version || base.id !== undefined && edited.id !== undefined && base.id !== edited.id) throw new CliError("snapshot_target_mismatch");
    const keys = [...new Set([...Object.keys(base.values), ...Object.keys(edited.values)])].sort();
    const changes = keys.filter((key) => stableJson(base.values[key]) !== stableJson(edited.values[key]) || Object.hasOwn(base.values, key) !== Object.hasOwn(edited.values, key))
      .map((field) => ({ field, beforePresent: Object.hasOwn(base.values, field), afterPresent: Object.hasOwn(edited.values, field),
        ...(Object.hasOwn(base.values, field) ? { before: base.values[field] } : {}), ...(Object.hasOwn(edited.values, field) ? { after: edited.values[field] } : {}) }));
    process.stdout.write(`${JSON.stringify({ id: edited.id ?? base.id ?? null, version: base.version, changes })}\n`); return;
  }
  const baseOrigin = origin(values.origin);
  if (["projects", "project-create", "members"].includes(command)) {
    await runStudioAdminCommand(command, pageId, extra, values, { baseOrigin, profileToken, activeProfile });
    return;
  }
  if (values.studio && !["discover", "read", "outline", "find", "get", "apply", "save", "release-plan", "release", "publish", "publish-preview", "history", "restore", "assets-resolve", "assets-list", "assets-upload", "assets-update", "pages-catalog", "page-change", "changes", "site-history", "rollback", "normalize", "lint", "styles", "site-identity-read", "site-identity-save", "site-seo-read", "site-seo-save", "site-redirects-read", "site-redirects-save", "site-public-read", "site-public-save", "site-domain-status", "site-forms-test", "page-embed-register", "pull", "check", "push", "import-html"].includes(command)
    && !Object.hasOwn(LIVE_PREVIEW_COMMANDS, command)
    && !command?.startsWith("cms-") && !command?.startsWith("localization-")) throw new CliError("invalid_arguments");
  if (!IDENTIFIER.test(values.site ?? "")) throw new CliError("invalid_site");
  const syncDeps = { origin: baseOrigin, siteId: values.site, apiCall, emit, CliError, parsePublicSettings,
    validators: { IDENTIFIER, LOCALE, cmsCollection: validCmsCollectionId, cmsItem: validCmsItemId } };
  if (command === "check") {
    const { runCheck } = await import("./niho-edit-sync.mjs");
    await runCheck(pageId, { all: values.all === true, html: values.html }, syncDeps);
    return;
  }
  let token = profileToken ?? process.env.NIHO_EDIT_TOKEN;

  const accessClientId = process.env.CF_ACCESS_CLIENT_ID;
  const accessClientSecret = process.env.CF_ACCESS_CLIENT_SECRET;
  const hasAccessCredentials = accessClientId !== undefined || accessClientSecret !== undefined;
  if (hasAccessCredentials && (!SERVICE_CLIENT_ID.test(accessClientId ?? "") || !/^[\x21-\x7e]{1,512}$/u.test(accessClientSecret ?? ""))) {
    throw new CliError("invalid_access_credentials");
  }
  const accessHeaders = hasAccessCredentials ? {
    "CF-Access-Client-Id": accessClientId,
    "CF-Access-Client-Secret": accessClientSecret
  } : {};
  if (values.studio && !hasAccessCredentials && !activeProfile) token = studioAccessToken(baseOrigin, token);
  if (!(values.studio && hasAccessCredentials) && (typeof token !== "string" || !token || token.length > 4096 || /[\u0000-\u001f\u007f]/u.test(token))) {
    throw new CliError("missing_token");
  }
  const authorizationHeaders = { Authorization: `Bearer ${token}`, ...accessHeaders };
  const headers = values.studio ? {
    "User-Agent": CLI_USER_AGENT, "X-Studio-CMS-Version": "2", ...(hasAccessCredentials ? accessHeaders : { "cf-access-token": token })
  } : { "User-Agent": CLI_USER_AGENT, Authorization: `Bearer ${token}`, ...accessHeaders };
  const studioAccessHeaders = hasAccessCredentials ? accessHeaders : { "cf-access-token": token };
  const client = createPageEditingApiClient({ origin: baseOrigin, siteId: values.site, credentials: "omit", headers, preferLegacyDiscovery: true });
  const studioOperation = createStudioOperation({ origin: baseOrigin, siteId: values.site, headers });
  const siteScript = createStudioSiteScript({ origin: baseOrigin, siteId: values.site, headers });

  if (command === "import-html") {
    const uploadAsset = async ({ bytes, mimeType, name }) => {
      let response;
      try {
        response = await fetch(`${baseOrigin}/api/edit/v2/sites/${encodeURIComponent(values.site)}/operations/assets.upload`, {
          method: "PUT", credentials: "omit", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(120_000),
          headers: { ...headers, "Content-Type": mimeType, "X-Asset-Name": encodeURIComponent(name) }, body: new Uint8Array(bytes)
        });
      } catch { throw new CliError("transport_error"); }
      if (response.status >= 300 && response.status < 400) throw new CliError("redirect_response", response.status);
      const payload = await readJson(response.body, 1024 * 1024);
      if (!response.ok) throw studioFailure(payload, response.status, "upload_rejected");
      let parsed;
      try { parsed = parseAssetUploadResult(payload, values.site); }
      catch { throw new CliError("invalid_upload_response", response.status); }
      if (parsed.status !== "uploaded" || parsed.asset.bytes !== bytes.byteLength || parsed.asset.mimeType !== mimeType) throw new CliError("invalid_upload_response", response.status);
      return parsed.asset;
    };
    const { runImportHtml, ImportFailure } = await import("./niho-edit-import-html.mjs");
    try { await runImportHtml(pageId, values.out, { locale: values.locale ?? "ja" }, { ...syncDeps, uploadAsset }); }
    catch (error) { if (error instanceof ImportFailure) throw new CliError(error.code, null, error.detail ? { reason: error.detail } : undefined); throw error; }
    return;
  }

  if (command === "pull" || command === "push") {
    const sync = await import("./niho-edit-sync.mjs");
    await (command === "pull" ? sync.runPull : sync.runPush)(pageId, { ...syncDeps, client, studioOperation, siteScript });
    return;
  }

  if (command === "changes") {
    assertCommandOptions(values, []);
    if (!values.studio || pageId !== undefined || extra.length) throw new CliError("invalid_arguments");
    const result = await apiCall(() => client.readPublicationChanges(AbortSignal.timeout(30_000)));
    process.stdout.write(`${JSON.stringify(result)}\n`); return;
  }

  if (Object.hasOwn(LIVE_PREVIEW_COMMANDS, command)) {
    const action = LIVE_PREVIEW_COMMANDS[command];
    assertCommandOptions(values, action === "read" ? [] : ["expected-version"]);
    if (!values.studio || pageId !== undefined || extra.length) throw new CliError("invalid_arguments");
    if (action === "read") {
      const result = await apiCall(() => client.readSiteLivePreview(AbortSignal.timeout(30_000)));
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return;
    }
    const raw = values["expected-version"] ?? "";
    const expectedVersion = Number(raw);
    if (!/^(?:0|[1-9][0-9]{0,15})$/u.test(raw) || !Number.isSafeInteger(expectedVersion)) throw new CliError("invalid_arguments");
    const result = await apiCall(() => action === "issue"
      ? client.issueSiteLivePreview({ expectedVersion }, AbortSignal.timeout(30_000))
      : client.disableSiteLivePreview({ expectedVersion }, AbortSignal.timeout(30_000)));
    const operation = `site.live-preview.${action}`;
    if (result.status === "conflict") emit({ error: "version_conflict" }, 409, 1, operation);
    else emit(result, 200, 0, operation);
    return;
  }

  if (command === "site-history") {
    assertCommandOptions(values, []);
    if (!values.studio || pageId !== undefined || extra.length) throw new CliError("invalid_arguments");
    const result = await apiCall(() => client.readSitePublicationHistory(AbortSignal.timeout(30_000)));
    process.stdout.write(`${JSON.stringify(result)}\n`); return;
  }

  if (command === "rollback") {
    assertCommandOptions(values, []);
    if (!values.studio || !pageId || extra.length) throw new CliError("invalid_arguments");
    const history = await apiCall(() => client.readSitePublicationHistory(AbortSignal.timeout(30_000)));
    if (!history.releases.some((release) => release.releaseId === pageId)) throw new CliError("publication_not_found", 404);
    if (!history.currentReleaseId) throw new CliError("no_current_publication", 409);
    const result = await apiCall(() => client.rollbackSitePublication(history.currentReleaseId, pageId, AbortSignal.timeout(30_000)));
    if (result.status === "conflict") { emit({ error: "version_conflict" }, 409, 1, "site.publication-rollback"); return; }
    emit(result, 200, 0, "site.publication-rollback"); return;
  }

  if (command === "publish-preview") {
    assertCommandOptions(values, ["selection", "expected-version"]);
    if (!values.studio || pageId !== undefined || extra.length) throw new CliError("invalid_arguments");
    const selection = values.selection ? await inputPublicationSelection(values.selection) : undefined;
    const pending = values["expected-version"] === undefined
      ? await apiCall(() => client.readPublicationChanges(AbortSignal.timeout(30_000))) : null;
    const expectedVersion = values["expected-version"] ?? pending?.version;
    if (!isEditingApiVersion(expectedVersion)) throw new CliError("invalid_arguments");
    try {
      const result = await apiCall(() => client.prepareSitePublicationPreview(expectedVersion, AbortSignal.timeout(SITE_PUBLISH_TIMEOUT_MS), selection));
      emit(result, 200, 0, "site.publication-preview");
    } catch (error) {
      emit({ error: error instanceof CliError ? error.code : "unexpected_error", ...(error instanceof CliError ? failureFields(error.details) : {}) },
        error instanceof CliError ? error.status : null, 1, "site.publication-preview");
    }
    return;
  }

  if (command === "publish") {
    // 引数なしはサイトの公開。--migration-all は取込（#492）の検証 host への段階反映だけに使う。
    const migrationAll = values["migration-all"] === true;
    assertCommandOptions(values, ["migration-all", "selection", "expected-version"]);
    if (!values.studio) throw new CliError("invalid_arguments");
    if (migrationAll && (values.selection !== undefined || values["expected-version"] !== undefined)) throw new CliError("invalid_arguments");
    const selection = values.selection ? await inputPublicationSelection(values.selection) : undefined;
    if (migrationAll) {
      const startedAt = performance.now();
      let serverElapsedMs = 0, hasServerElapsedMs = false;
      const recordServerElapsed = (result) => {
        if (typeof result?.serverElapsedMs === "number" && Number.isFinite(result.serverElapsedMs) && result.serverElapsedMs >= 0) {
          serverElapsedMs += result.serverElapsedMs;
          hasServerElapsedMs = true;
        }
      };
      const publishTimings = () => ({ elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
        ...(hasServerElapsedMs ? { serverElapsedMs: Math.round(serverElapsedMs) } : {}) });
      const emitPublishError = (error, completedBatches) => emit({
        error: error instanceof CliError ? error.code : "unexpected_error", ...(error instanceof CliError ? failureFields(error.details) : {}), completedBatches, ...publishTimings()
      }, error instanceof CliError ? error.status : null, 1, "site.publish");
      let catalog;
      try { catalog = await apiCall(() => client.readPageCatalog(AbortSignal.timeout(30_000))); }
      catch (error) { emitPublishError(error, 0); return; }
      const targets = catalog.pages.filter((page) => page.published === true && page.visibility === "public");
      const urls = new Set(), warnings = new Map();
      const publishMigrationScope = async (scope) => {
        let result;
        for (let attempt = 0; attempt < 3; attempt++) {
          const pending = await apiCall(() => client.readPublicationChanges(AbortSignal.timeout(30_000)));
          result = await apiCall(() => client.publishSiteNow(pending.version, AbortSignal.timeout(SITE_PUBLISH_TIMEOUT_MS), scope));
          recordServerElapsed(result);
          if (result.status !== "conflict") return result;
          if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
        }
        return result;
      };
      for (let index = 0; index < targets.length; index++) {
        const target = targets[index];
        let result;
        try { result = await publishMigrationScope({ scope: "migration-pages", pages: [{ pageId: target.pageId, locale: target.locale }] }); }
        catch (error) { emitPublishError(error, index); return; }
        if (result.status === "conflict") { emit({ error: "version_conflict", completedBatches: index, ...publishTimings() }, 409, 1, "site.publish"); return; }
        if (result.status === "failed") { emit({ ...result, completedBatches: index, ...publishTimings() }, 503, 1, "site.publish"); return; }
        result.urls.forEach((url) => urls.add(url));
        result.warnings.forEach((warning) => warnings.set(`${warning.code}\u0000${warning.message}`, warning));
        process.stderr.write(`検証用 host のページを反映しました（${index + 1}/${targets.length}）。\n`);
      }
      let finalized;
      try { finalized = await publishMigrationScope({ scope: "migration-finalize" }); }
      catch (error) { emitPublishError(error, targets.length); return; }
      if (finalized.status === "conflict") { emit({ error: "version_conflict", completedBatches: targets.length, ...publishTimings() }, 409, 1, "site.publish"); return; }
      if (finalized.status === "failed") { emit({ ...finalized, completedBatches: targets.length, ...publishTimings() }, 503, 1, "site.publish"); return; }
      finalized.urls.forEach((url) => urls.add(url));
      finalized.warnings.forEach((warning) => warnings.set(`${warning.code}\u0000${warning.message}`, warning));
      emit({ ...finalized, urls: [...urls], warnings: [...warnings.values()], ...publishTimings(),
        migrationBatches: targets.length + 1 }, 200, 0, "site.publish"); return;
    }
    const startedAt = performance.now();
    let result;
    try {
      const pending = values["expected-version"] === undefined
        ? await apiCall(() => client.readPublicationChanges(AbortSignal.timeout(30_000))) : null;
      const expectedVersion = values["expected-version"] ?? pending?.version;
      if (!isEditingApiVersion(expectedVersion)) throw new CliError("invalid_arguments");
      result = await apiCall(() => client.publishSiteNow(expectedVersion, AbortSignal.timeout(SITE_PUBLISH_TIMEOUT_MS), selection));
    } catch (error) {
      // 直せば公開できる入力の問題（CMS の定義の変更で移せない値など）は、理由も出す。知らない code もそのまま出す。
      emit({ error: error instanceof CliError ? error.code : "unexpected_error", ...(error instanceof CliError ? failureFields(error.details) : {}),
        elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)) },
      error instanceof CliError ? error.status : null, 1, "site.publish");
      return;
    }
    const serverElapsedMs = typeof result.serverElapsedMs === "number" && Number.isFinite(result.serverElapsedMs) && result.serverElapsedMs >= 0
      ? Math.round(result.serverElapsedMs) : undefined;
    const timings = { elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
      ...(serverElapsedMs === undefined ? {} : { serverElapsedMs }) };
    if (result.status === "conflict") { emit({ error: "version_conflict", ...timings }, 409, 1, "site.publish"); return; }
    emit({ ...result, ...timings },
      result.status === "failed" ? 503 : 200, result.status === "failed" ? 1 : 0, "site.publish"); return;
  }

  // 保存済みの独自ドメインの接続状態（#967）。GUI の「独自ドメイン」に出る状態と同じ。
  if (command === "site-domain-status") {
    assertCommandOptions(values, []);
    if (!values.studio || extra.length || pageId !== undefined) throw new CliError("invalid_arguments");
    const { status, ok, payload } = await studioOperation("GET", "site.domain.status", undefined, 4096);
    if (!ok) { emit(payload, status, 1, "site.domain.status"); return; }
    const { domain, pathPrefix, state, forms } = payload;
    if (domain !== null && typeof domain !== "string" || typeof pathPrefix !== "string"
      || !["none", "connected", "not_connected", "unknown"].includes(state) || ![null, "ready", "not_configured", "blocked"].includes(forms)) throw new CliError("invalid_response", status);
    emit({ domain, pathPrefix, state, forms }, status, 0, "site.domain.status");
    return;
  }

  // フォームの通知先へ確認のメールを送る（#731）。保存済みの通知先を使い、GUI の「テスト送信」と同じ操作。
  if (command === "site-forms-test") {
    assertCommandOptions(values, []);
    if (!values.studio || extra.length || pageId !== undefined) throw new CliError("invalid_arguments");
    const { status, ok, payload } = await studioOperation("POST", "site.forms.test", {}, 4096);
    if (!ok) { emit(payload, status, 1, "site.forms.test"); return; }
    if (payload?.status !== "sent" || !Number.isSafeInteger(payload.recipients)) throw new CliError("invalid_response", status);
    emit({ status: "sent", recipients: payload.recipients }, status, 0, "site.forms.test");
    return;
  }

  if (["site-public-read", "site-public-save", "page-embed-register"].includes(command)) {
    const embedding = command === "page-embed-register";
    const reading = command === "site-public-read";
    assertCommandOptions(values, reading ? [] : embedding ? ["locale", "json"] : ["json"]);
    if (!values.studio || extra.length || (embedding
      ? !IDENTIFIER.test(pageId ?? "") || !LOCALE.test(values.locale ?? "")
      : pageId !== undefined)) throw new CliError("invalid_arguments");
    const input = reading ? undefined : await inputPageManagementJson(values.json, MAX_PAGE_CHANGE_BYTES);
    if (embedding) {
      const keys = Object.keys(input);
      const known = keys.every((key) => ["src", "refId", "accent", "look"].includes(key));
      const hasSource = known && !Object.hasOwn(input, "refId") && typeof input.src === "string" && !!input.src && input.src.length <= 8192;
      const hasReference = known && !Object.hasOwn(input, "src") && typeof input.refId === "string" && MANAGED_EMBED_REF.test(input.refId);
      const look = input.look;
      const validLook = look === undefined || parseManagedEmbedLook(look) !== null;
      if (!(hasSource || hasReference) || Object.hasOwn(input, "accent") && input.accent !== null &&
        (typeof input.accent !== "string" || !/^[a-f0-9]{6}$/iu.test(input.accent)) || !validLook) throw new CliError("invalid_embed_input");
    }
    const operation = embedding ? "pages.embed-register" : reading ? "site.public.read" : "site.public.save";
    const path = embedding ? `${operation}/${encodeURIComponent(pageId)}` : operation;
    const { status, ok, payload } = await studioOperation(reading ? "GET" : embedding ? "POST" : "PUT", path,
      input && (embedding ? { ...input, locale: values.locale } : input), MAX_PAGE_CHANGE_BYTES);
    if (!ok) { emit(payload, status, 1, operation); return; }
    if (embedding) {
      if (status !== 201 || typeof payload.refId !== "string" || !MANAGED_EMBED_REF.test(payload.refId)) throw new CliError("invalid_response", status);
      emit({ refId: payload.refId }, status, 0, operation);
      return;
    }
    const result = parsePublicSettings(payload);
    if (!result) throw new CliError("invalid_response", status);
    if (reading) { process.stdout.write(`${JSON.stringify(result)}\n`); return; }
    emit(result, status, 0, operation);
    return;
  }

  if (command === "site-identity-read" || command === "site-identity-save") {
    const saving = command === "site-identity-save";
    assertCommandOptions(values, saving ? ["json"] : []);
    if (!values.studio || pageId !== undefined || extra.length || saving && !values.json) throw new CliError("invalid_arguments");
    const snapshot = saving ? await inputSiteIdentitySnapshot(values.json) : undefined;
    const operation = `site.identity.${saving ? "save" : "read"}`;
    const { status, ok, payload } = await studioOperation(saving ? "PUT" : "GET", operation,
      snapshot && { expectedVersion: snapshot.version, projectName: snapshot.projectName, siteName: snapshot.siteName }, 16 * 1024);
    if (!saving && ok) {
      const result = inputSiteIdentityResult(payload, status);
      process.stdout.write(`${JSON.stringify(result)}\n`); return;
    }
    if (saving && ok) emit(inputSiteIdentityResult(payload, status), status, 0, operation);
    else emit(payload, status, ok ? 0 : 1, operation);
    return;
  }

  if (command === "site-seo-read" || command === "site-seo-save") {
    const saving = command === "site-seo-save";
    assertCommandOptions(values, saving ? ["json"] : []);
    if (!values.studio || pageId !== undefined || extra.length || saving && !values.json) throw new CliError("invalid_arguments");
    const snapshot = saving ? await inputSiteSeoSnapshot(values.json) : undefined;
    const { status, ok, payload } = await studioOperation(saving ? "PUT" : "GET", `site.seo.${saving ? "save" : "read"}`,
      snapshot && { expectedVersion: snapshot.version, settings: snapshot.settings }, 64 * 1024);
    if (!saving && ok) {
      // 知っているキーだけを出す（そのまま site-seo-save に渡せる形）。新しいサーバーが足したキーは無視する。
      const settings = parseManagedSiteSeoSettings(payload.settings, { ignoreUnknownKeys: true });
      if (!settings || !isEditingApiVersion(payload.version)) throw new CliError("invalid_response", status);
      process.stdout.write(`${JSON.stringify({ settings, version: payload.version })}\n`); return;
    }
    emit(payload, status, ok ? 0 : 1, saving ? "site.seo.save" : "site.seo.read");
    return;
  }

  if (command === "site-redirects-read" || command === "site-redirects-save") {
    const saving = command === "site-redirects-save";
    assertCommandOptions(values, saving ? ["json"] : []);
    if (!values.studio || pageId !== undefined || extra.length || saving && !values.json) throw new CliError("invalid_arguments");
    const snapshot = saving ? await inputSiteRedirectSnapshot(values.json) : undefined;
    const { status, ok, payload } = await studioOperation(saving ? "PUT" : "GET", `site.redirects.${saving ? "save" : "read"}`,
      snapshot && { expectedVersion: snapshot.version, redirects: snapshot.redirects }, 512 * 1024);
    if (!saving && ok) {
      const redirects = parseManagedSiteRedirects(payload.redirects, undefined, { includeCmsPaths: true, ignoreUnknownKeys: true });
      if (!redirects || !isEditingApiVersion(payload.version)) throw new CliError("invalid_response", status);
      process.stdout.write(`${JSON.stringify({ redirects, version: payload.version })}\n`); return;
    }
    emit(payload, status, ok ? 0 : 1, saving ? "site.redirects.save" : "site.redirects.read");
    return;
  }

  if (command === "normalize") {
    await runNormalization(pageId, values, client, { origin: baseOrigin, siteId: values.site, studio: values.studio === true });
    return;
  }

  if (command === "lint") {
    const { runLintCli } = await import("./lint.mjs");
    const result = await runLintCli(pageId, values.locale, { client, siteId: values.site, apiCall });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result.findings.length) process.exitCode = 1;
    return;
  }

  if (command === "cms-schema-plan" || command === "cms-schema-apply" || command === "cms-schema-save") {
    // cms-schema-save は GUI の「定義を保存」と同じく、確認の段階を挟まずに計画と適用を1回で行う。
    const saving = command === "cms-schema-save", planning = command === "cms-schema-plan" || saving;
    assertCommandOptions(values, planning ? ["json"] : ["json", "confirm-data-loss"]);
    if (!values.studio || pageId !== undefined || extra.length || planning && values["confirm-data-loss"] || !planning && values["confirm-data-loss"] !== undefined && values["confirm-data-loss"] !== true) {
      throw new CliError("invalid_arguments");
    }
    const source = await inputPageManagementJson(values.json, MAX_INPUT_BYTES);
    const post = async (operation, input) => {
      let response;
      try {
        response = await fetch(`${baseOrigin}/api/edit/v2/sites/${encodeURIComponent(values.site)}/operations/${operation}`, {
          method: "POST", credentials: "omit", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(30_000),
          headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ siteId: values.site, ...input })
        });
      } catch { throw new CliError("transport_error"); }
      if (response.status >= 300 && response.status < 400) throw new CliError("redirect_response", response.status);
      const payload = await readJson(response.body, MAX_INPUT_BYTES);
      return { payload, status: response.status };
    };
    if (planning) {
      if (Object.keys(source).some((key) => !["nextSchema", "replacements"].includes(key))
        || !source.nextSchema || typeof source.nextSchema !== "object" || Array.isArray(source.nextSchema)
        || source.nextSchema.siteId !== values.site || source.nextSchema.contractVersion !== 2
        || source.replacements !== undefined && !Array.isArray(source.replacements)) throw new CliError("invalid_cms_schema_draft");
      const [schemaResponse, currentResponse] = await Promise.all([
        post("cms.schema.read", {}), post("cms.release.current", {})
      ]);
      if (schemaResponse.status >= 300 || currentResponse.status >= 300) {
        const failed = schemaResponse.status >= 300 ? schemaResponse : currentResponse;
        emit(failed.payload, failed.status, 1, failed === schemaResponse ? "cms.schema.read" : "cms.release.current"); return;
      }
      const currentSchema = schemaResponse.payload, current = currentResponse.payload;
      if (!currentSchema || currentSchema.siteId !== values.site || typeof currentSchema.schemaRevision !== "string"
        || !current || typeof current.locale !== "string" || typeof current.routeTableRevision !== "string") throw new CliError("invalid_cms_schema_state");
      const planned = await post("cms.schema.plan", {
        expectedSchemaRevision: currentSchema.schemaRevision,
        routeTableVersions: [{ locale: current.locale, revision: current.routeTableRevision }],
        nextSchema: source.nextSchema,
        replacements: source.replacements ?? []
      });
      if (!saving || planned.status >= 300) { emit(planned.payload, planned.status, planned.status >= 300 ? 1 : 0, "cms.schema.plan"); return; }
      const savedPlan = planned.payload?.plan;
      if (planned.payload?.status !== "ready" || savedPlan?.operation !== "cms.schema.apply" || savedPlan?.siteId !== values.site
        || !validCmsItemId(savedPlan?.operationId) || typeof savedPlan?.confirmationToken !== "string") throw new CliError("invalid_cms_schema_plan");
      // 適用の結果が分からないときは計画を出力する。再実行は新しい計画ではなく、この出力を cms-schema-apply に渡して同じ operationId で送り直す。
      let saved;
      try { saved = await post("cms.schema.apply", { operationId: savedPlan.operationId, confirmationToken: savedPlan.confirmationToken }); }
      catch (error) {
        if (error instanceof CliError && error.code === "transport_error") { emit({ error: "apply_unconfirmed", plan: savedPlan }, null, 1, "cms.schema.apply"); return; }
        throw error;
      }
      if (saved.status >= 500) { emit({ error: "apply_unconfirmed", httpStatus: saved.status, plan: savedPlan }, saved.status, 1, "cms.schema.apply"); return; }
      emit(saved.payload, saved.status, saved.status >= 300 ? 1 : 0, "cms.schema.apply"); return;
    }
    const plan = source.result?.plan ?? source.plan ?? source;
    const operationId = plan?.operationId, confirmationToken = plan?.confirmationToken;
    if (source.result?.status !== undefined && source.result.status !== "ready"
      || plan?.operation !== "cms.schema.apply" || plan?.siteId !== values.site
      || !validCmsItemId(operationId) || typeof confirmationToken !== "string" || !/^[A-Za-z0-9._~-]{1,512}$/u.test(confirmationToken)
      || !Array.isArray(plan.candidate?.changes)) throw new CliError("invalid_cms_schema_plan");
    const requiresConfirmation = plan.candidate.changes.some(({ kind }) => kind === "remove" || kind === "convert");
    if (requiresConfirmation && !values["confirm-data-loss"]) throw new CliError("data_loss_confirmation_required");
    const applied = await post("cms.schema.apply", { operationId, confirmationToken });
    emit(applied.payload, applied.status, applied.status >= 300 ? 1 : 0, "cms.schema.apply"); return;
  }

  if (command === "cms-discover" || command === "cms-v2") {
    const discovery = command === "cms-discover";
    assertCommandOptions(values, discovery ? [] : ["json", "operation-id"]);
    const operation = discovery ? null : pageId;
    const knownOperation = Object.hasOwn(CMS_V2_OPERATIONS, operation) || Object.hasOwn(MANAGED_CMS_EXTRA_OPERATIONS, operation);
    if (!values.studio || extra.length || (discovery ? pageId !== undefined : !knownOperation)) throw new CliError("invalid_arguments");
    const key = values["operation-id"];
    if (key !== undefined && !OPERATION_ID.test(key)) throw new CliError("invalid_arguments");
    const input = discovery ? undefined : await inputPageManagementJson(values.json,
      operation === "cms.items.save" ? 128 * 1024 : 64 * 1024);
    const url = `${baseOrigin}/api/edit/v2/sites/${encodeURIComponent(values.site)}/${operation ? `operations/${operation}` : "capabilities"}`;
    let result;
    try {
      result = await fetch(url, { method: operation ? "POST" : "GET", credentials: "omit", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(30_000),
        headers: { ...headers, ...(operation ? { "Content-Type": "application/json" } : {}), ...(key ? { [OPERATION_KEY_HEADER]: key } : {}) },
        ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
    } catch { throw new CliError("transport_error"); }
    if (result.status >= 300 && result.status < 400) throw new CliError("redirect_response", result.status);
    const payload = await readJson(result.body, 2 * 1024 * 1024);
    emit(payload, result.status, result.ok ? 0 : 1, operation ?? command);
    return;
  }
  if (command === "preview") { await runPagePreview(client, pageId, extra, values, baseOrigin, authorizationHeaders); return; }

  if (command?.startsWith("localization-")) {
    const operation = EDITING_OPERATIONS.find((entry) => entry.id.startsWith("localization.") && entry.id.replaceAll(".", "-") === command);
    if (!operation) throw new CliError("invalid_arguments");
    await runLocalization(client, operation, values, positionals.slice(1), studioAccessHeaders);
    return;
  }

  if (command === "styles") {
    // styles は下書きの読み書きだけ。公開は publish（サイトの公開）で行う。
    assertCommandOptions(values, pageId === "read" ? [] : ["json"]);
    if (!["read", "edit"].includes(pageId) || extra.length) throw new CliError("invalid_arguments");
    if (pageId === "read") {
      process.stdout.write(`${JSON.stringify(await apiCall(() => client.readSiteStyles(AbortSignal.timeout(30_000))))}\n`); return;
    }
    const input = await inputPageManagementJson(values.json, MAX_INPUT_BYTES);
    const result = await apiCall(() => client.editSiteStyles(input, AbortSignal.timeout(30_000)));
    if (result.status === "conflict") { emit({ error: "version_conflict" }, 409, 1, "site.styles.edit"); return; }
    emit(result, 200, result.status === "referenced" ? 1 : 0, "site.styles.edit"); return;
  }

  if (values.studio && command === "assets-list") {
    assertCommandOptions(values, ["provider", "cursor", "limit"]);
    const limit = values.limit === undefined ? undefined : Number(values.limit);
    if (pageId !== undefined || extra.length || limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      || values.provider !== undefined && !["studio-upload", "kamakura-source"].includes(values.provider)) throw new CliError("invalid_arguments");
    const response = await studioOperation("POST", "assets.list", { ...(values.provider === undefined ? {} : { provider: values.provider }),
      ...(values.cursor === undefined ? {} : { cursor: values.cursor }), ...(limit === undefined ? {} : { limit }) }, 1024 * 1024);
    if (!response.ok) throw studioFailure(response.payload, response.status);
    process.stdout.write(`${JSON.stringify(response.payload)}\n`); return;
  }

  if (values.studio && command === "assets-upload") {
    assertCommandOptions(values, ["file", "name"]);
    if (pageId !== undefined || extra.length || typeof values.file !== "string" || values.file === "-") throw new CliError("invalid_arguments");
    const mimeType = STUDIO_ASSET_TYPES[(/\.([A-Za-z0-9]+)$/u.exec(values.file)?.[1] ?? "").toLowerCase()];
    const fileStat = await stat(values.file).catch(() => null);
    if (!mimeType || !fileStat?.isFile() || fileStat.size < 1) throw new CliError("invalid_upload_file");
    if (fileStat.size > MAX_STUDIO_ASSET_BYTES) throw new CliError("input_too_large");
    const name = values.name ?? basename(values.file);
    if (!name.trim() || name.length > 200 || /[\u0000-\u001f\u007f]/u.test(name)) throw new CliError("invalid_arguments");
    const bytes = await readFile(values.file);
    let response;
    try {
      response = await fetch(`${baseOrigin}/api/edit/v2/sites/${encodeURIComponent(values.site)}/operations/assets.upload`, {
        method: "PUT", credentials: "omit", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(120_000),
        headers: { ...headers, "Content-Type": mimeType, "X-Asset-Name": encodeURIComponent(name) }, body: new Uint8Array(bytes) });
    } catch { throw new CliError("transport_error"); }
    if (response.status >= 300 && response.status < 400) throw new CliError("redirect_response", response.status);
    const payload = await readJson(response.body, 1024 * 1024);
    if (!response.ok && payload?.status !== "rejected") throw studioFailure(payload, response.status, "upload_rejected");
    emit(payload, response.status, response.ok ? 0 : 1, "assets.upload"); return;
  }

  if (values.studio && command === "assets-update") {
    // Studio 内サイトでは、アップロードした画像（studio-upload）の名前と既定の代替テキストだけを変えられる（GUI の素材の詳細と同じ）。
    assertCommandOptions(values, ["json"]);
    if (pageId !== "studio-upload" || extra.length !== 1 || !/^img_[a-z0-9]{24}$/u.test(extra[0] ?? "")) throw new CliError("invalid_arguments");
    const snapshot = await inputAssetUpdate(values.json);
    let response;
    try {
      response = await fetch(`${baseOrigin}/api/edit/v2/sites/${encodeURIComponent(values.site)}/operations/assets.update/studio-upload/${extra[0]}`, {
        method: "PUT", credentials: "omit", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(30_000),
        headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ expectedVersion: snapshot.version, changes: snapshot.changes }) });
    } catch { throw new CliError("transport_error"); }
    if (response.status >= 300 && response.status < 400) throw new CliError("redirect_response", response.status);
    const payload = await readJson(response.body, 1024 * 1024);
    if (!response.ok && response.status !== 409 && payload?.status !== "rejected") throw studioFailure(payload, response.status);
    emit(payload, response.status, response.ok ? 0 : 1, "assets.update"); return;
  }

  if (command === "assets-list") {
    assertCommandOptions(values, ["search", "kind", "provider", "limit", "cursor", "folder-id", "recent"]);
    if (pageId !== undefined || extra.length) throw new CliError("invalid_arguments");
    const limit = values.limit === undefined ? 60 : Number(values.limit), kind = values.kind ?? "all";
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200 || !["all", "image", "video", "pdf", "other"].includes(kind)
      || values.provider !== undefined && !validAssetProvider(values.provider) || values["folder-id"] !== undefined && !validAssetId(values["folder-id"]) || values.recent !== undefined && typeof values.recent !== "boolean") throw new CliError("invalid_arguments");
    const result = await apiCall(() => client.listAssets({ search: values.search ?? "", kind, folderId: values["folder-id"] ?? null, limit,
      ...(values.cursor === undefined ? {} : { cursor: values.cursor }), ...(values.provider === undefined ? {} : { provider: values.provider }),
      ...(values.recent === undefined ? {} : { recent: values.recent }) }, AbortSignal.timeout(30_000)));
    process.stdout.write(`${JSON.stringify(result)}\n`); return;
  }

  if (command === "assets-usages") {
    assertCommandOptions(values, []);
    if (!validAssetProvider(pageId) || extra.length !== 1 || !validAssetId(extra[0])) throw new CliError("invalid_arguments");
    const usages = await apiCall(() => client.listAssetUsages({ provider: pageId, id: extra[0] }, AbortSignal.timeout(30_000)));
    process.stdout.write(`${JSON.stringify(usages)}\n`); return;
  }

  if (command === "assets-resolve") {
    assertCommandOptions(values, ["json"]);
    if (pageId !== undefined || extra.length) throw new CliError("invalid_arguments");
    const references = await inputAssetReferences(values.json);
    const assets = await apiCall(() => client.resolveAssets(references, AbortSignal.timeout(30_000)));
    process.stdout.write(`${JSON.stringify(assets)}\n`); return;
  }

  if (command === "assets-update") {
    assertCommandOptions(values, ["json"]);
    if (!validAssetProvider(pageId) || extra.length !== 1 || !validAssetId(extra[0])) throw new CliError("invalid_arguments");
    const snapshot = await inputAssetUpdate(values.json);
    const result = await apiCall(() => client.updateAsset({ provider: pageId, id: extra[0] }, snapshot.version, snapshot.changes, AbortSignal.timeout(30_000)));
    const conflict = result.status === "conflict" || result.status === "rejected";
    emit(result, conflict ? 409 : 200, conflict ? 1 : 0, "assets.update"); return;
  }

  if (command === "assets-upload") {
    assertCommandOptions(values, ["mime-type", "provider", "name", "folder-id", "upload-origin"]);
    if (typeof pageId !== "string" || pageId === "-" || extra.length || typeof values["mime-type"] !== "string" || !/^[a-z]+\/[a-z0-9.+-]+$/u.test(values["mime-type"])
      || !validAssetProvider(values.provider) || values["folder-id"] !== undefined && !validAssetId(values["folder-id"])) throw new CliError("invalid_arguments");
    const fileStat = await stat(pageId).catch(() => null);
    if (!fileStat?.isFile() || fileStat.size < 1) throw new CliError("invalid_upload_file");
    if (fileStat.size > MAX_ASSET_UPLOAD_BYTES) throw new CliError("input_too_large");
    const bytes = await readFile(pageId);
    const mimeType = values["mime-type"], name = values.name ?? basename(pageId);
    if (!name.trim() || name.length > 200 || /[\u0000-\u001f\u007f]/u.test(name)) throw new CliError("invalid_arguments");
    const intent = await apiCall(() => client.createAssetUploadIntent({ name, mimeType, bytes: bytes.byteLength, folderId: values["folder-id"] ?? null, provider: values.provider }, AbortSignal.timeout(30_000)));
    const uploadUrl = new URL(intent.uploadUrl);
    const configuredUploadOrigin = values["upload-origin"] ?? process.env.NIHO_EDIT_UPLOAD_ORIGIN;
    const trustedUploadOrigin = configuredUploadOrigin === undefined ? baseOrigin : origin(configuredUploadOrigin);
    if (uploadUrl.origin !== baseOrigin && uploadUrl.origin !== trustedUploadOrigin || uploadUrl.protocol !== "https:" || uploadUrl.username || uploadUrl.password || uploadUrl.search || uploadUrl.hash) throw new CliError("invalid_upload_intent");
    let uploaded;
    try {
      const response = await fetch(intent.uploadUrl, { method: "PUT", credentials: "omit", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(120_000),
        headers: { "User-Agent": CLI_USER_AGENT, Authorization: `Bearer ${intent.uploadToken}`, "Content-Type": mimeType,
          ...(uploadUrl.origin === baseOrigin ? accessHeaders : {}) }, body: new Uint8Array(bytes) });
      if (!response.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) throw new CliError("upload_rejected", response.status);
      const body = await response.json();
      if (!response.ok) throw new CliError("upload_rejected", response.status);
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).sort().join(",") !== "asset") throw new CliError("invalid_upload_response", response.status);
      uploaded = parseAssetUploadResult({ status: "uploaded", asset: body.asset }, values.site);
      if (uploaded.status !== "uploaded" || uploaded.asset.id.toLowerCase() !== intent.assetId.toLowerCase() || uploaded.asset.bytes !== bytes.byteLength || uploaded.asset.mimeType !== mimeType || uploaded.asset.provider !== values.provider) throw new CliError("invalid_upload_response", response.status);
    } catch (error) {
      if (error instanceof CliError) throw error;
      throw new CliError("upload_failed");
    }
    emit(uploaded, 201, 0, "assets.upload"); return;
  }

  if (command === "assets-delete" || command === "assets-restore") {
    assertCommandOptions(values, ["expected-version"]);
    if (!validAssetProvider(pageId) || extra.length !== 1 || !validAssetId(extra[0]) || !isEditingApiVersion(values["expected-version"])) throw new CliError("invalid_arguments");
    const run = command === "assets-delete" ? () => client.deleteAsset({ provider: pageId, id: extra[0] }, values["expected-version"], AbortSignal.timeout(30_000))
      : () => client.restoreAsset({ provider: pageId, id: extra[0] }, values["expected-version"], AbortSignal.timeout(30_000));
    const result = await apiCall(run), failed = result.status === "conflict" || result.status === "in-use" || result.status === "rejected";
    emit(result, failed ? 409 : 200, failed ? 1 : 0, command === "assets-delete" ? "assets.delete" : "assets.restore"); return;
  }

  if (command === "cms-schema") {
    assertCommandOptions(values, []);
    if (pageId !== undefined || extra.length) throw new CliError("invalid_arguments");
    process.stdout.write(`${JSON.stringify(await apiCall(() => client.readCmsSchema(AbortSignal.timeout(30_000))))}\n`); return;
  }

  if (command === "cms-list") {
    assertCommandOptions(values, []);
    if (!validCmsCollectionId(pageId) || extra.length) throw new CliError("invalid_arguments");
    process.stdout.write(`${JSON.stringify(await apiCall(() => client.listCmsItems(pageId, AbortSignal.timeout(30_000))))}\n`); return;
  }

  if (command === "cms-read") {
    assertCommandOptions(values, []);
    if (!validCmsCollectionId(pageId) || extra.length !== 1 || !validCmsItemId(extra[0])) throw new CliError("invalid_arguments");
    const item = await apiCall(() => client.readCmsItem({ siteId: values.site, collectionId: pageId, itemId: extra[0] }, AbortSignal.timeout(30_000)));
    process.stdout.write(`${JSON.stringify({ id: item.id, version: item.version, values: item.values })}\n`); return;
  }

  if (command === "cms-create") {
    assertCommandOptions(values, ["operation-id"]);
    if (!validCmsCollectionId(pageId) || extra.length || !OPERATION_ID.test(values["operation-id"] ?? "")) throw new CliError("invalid_arguments");
    const item = await apiCall(() => client.createCmsItem(pageId, values["operation-id"], AbortSignal.timeout(30_000)));
    process.stdout.write(`${JSON.stringify({ id: item.id, version: item.version, values: item.values })}\n`); return;
  }

  if (command === "cms-save") {
    assertCommandOptions(values, ["json", "operation-id"]);
    if (!validCmsCollectionId(pageId) || extra.length !== 1 || !validCmsItemId(extra[0]) || !OPERATION_ID.test(values["operation-id"] ?? "")) throw new CliError("invalid_arguments");
    const snapshot = await inputCmsSnapshot(values.json);
    if (snapshot.id !== undefined && snapshot.id !== extra[0]) throw new CliError("snapshot_target_mismatch");
    const result = await apiCall(() => client.saveCmsItem({ siteId: values.site, collectionId: pageId, itemId: extra[0] }, snapshot.version, values["operation-id"], snapshot.values, AbortSignal.timeout(30_000)));
    if (result.status === "conflict") { process.stderr.write("version_conflict\n"); process.exitCode = 1; return; }
    process.stdout.write(`${JSON.stringify({ id: result.item.id, version: result.item.version, values: result.item.values })}\n`); return;
  }

  if (command === "cms-publish-plan") {
    assertCommandOptions(values, ["expected-version", "operation-id", "redirect"]);
    if (!validCmsCollectionId(pageId) || extra.length !== 1 || !validCmsItemId(extra[0])
      || !isEditingApiVersion(values["expected-version"]) || !OPERATION_ID.test(values["operation-id"] ?? "")
      || values.redirect !== undefined && values.redirect !== "true" && values.redirect !== "false") throw new CliError("invalid_arguments");
    const plan = await apiCall(() => client.prepareCmsPublish({ siteId: values.site, collectionId: pageId, itemId: extra[0] }, values["expected-version"], values["operation-id"], AbortSignal.timeout(30_000),
      values.redirect === undefined ? undefined : values.redirect === "true"));
    process.stdout.write(`${JSON.stringify(plan)}\n`); return;
  }

  if (command === "cms-publish" && pageId !== undefined) {
    assertCommandOptions(values, ["expected-version", "operation-id", "redirect", "translate"]);
    const flag = (value) => value === undefined || value === "true" || value === "false";
    if (!values.studio || !validCmsCollectionId(pageId) || extra.length !== 1 || !validCmsItemId(extra[0])
      || !isEditingApiVersion(values["expected-version"]) || !OPERATION_ID.test(values["operation-id"] ?? "")
      || !flag(values.redirect) || !flag(values.translate)) throw new CliError("invalid_arguments");
    const target = { siteId: values.site, collectionId: pageId, itemId: extra[0] };
    const result = await apiCall(() => client.publishCmsItemNow(target, values["expected-version"], values["operation-id"], AbortSignal.timeout(30_000),
      values.redirect === undefined ? undefined : values.redirect === "true", values.translate === undefined ? undefined : values.translate === "true"));
    if (result.status === "conflict") { emit({ error: "version_conflict" }, 409, 1, "cms.publish-now"); return; }
    emit(result, 200, 0, "cms.publish-now"); return;
  }

  if (command === "cms-publish") {
    assertCommandOptions(values, ["json"]);
    if (pageId !== undefined || extra.length) throw new CliError("invalid_arguments");
    const plan = await inputCmsPublishPlan(values.json, values.site);
    const result = await apiCall(() => client.publishCmsItem(plan, AbortSignal.timeout(30_000)));
    if (result.status === "conflict") { emit({ error: "version_conflict" }, 409, 1, "cms.publish"); return; }
    emit(result, 200, 0, "cms.publish"); return;
  }

  if (command === "cms-status") {
    assertCommandOptions(values, ["operation-id"]);
    if (pageId !== undefined || extra.length || !OPERATION_ID.test(values["operation-id"] ?? "")) throw new CliError("invalid_arguments");
    process.stdout.write(`${JSON.stringify(await apiCall(() => client.cmsOperationStatus(values["operation-id"], AbortSignal.timeout(30_000))))}\n`); return;
  }

  if (command === "page-release-set-plan") {
    assertCommandOptions(values, ["json", "operation-id"]);
    if (pageId !== undefined || extra.length || !OPERATION_ID.test(values["operation-id"] ?? "")) throw new CliError("invalid_arguments");
    const items = await inputPageReleaseSet(values.json, values.site);
    const plan = await apiCall(() => client.preparePageReleaseSet(items, AbortSignal.timeout(30_000), values["operation-id"]));
    process.stdout.write(`${JSON.stringify(plan)}\n`); return;
  }

  if (command === "page-release-set-apply") {
    assertCommandOptions(values, ["json"]);
    if (pageId !== undefined || extra.length) throw new CliError("invalid_arguments");
    const plan = await inputPageReleaseSetPlan(values.json, values.site);
    const result = await apiCall(() => client.publishPageReleaseSet(plan, AbortSignal.timeout(30_000)));
    if (result.status === "conflict") { emit({ error: "version_conflict" }, 409, 1, "pages.release-set"); return; }
    emit(result, 200, 0, "pages.release-set"); return;
  }

  if (command === "page-release-set-status") {
    assertCommandOptions(values, ["operation-id"]);
    if (pageId !== undefined || extra.length || !OPERATION_ID.test(values["operation-id"] ?? "")) throw new CliError("invalid_arguments");
    process.stdout.write(`${JSON.stringify(await apiCall(() => client.pageReleaseSetStatus(values["operation-id"], AbortSignal.timeout(30_000))))}\n`); return;
  }

  if (command === "discover") {
    if (pageId !== undefined || extra.length || values.locale !== undefined || values.json !== undefined || values.action !== undefined
      || values["expected-version"] !== undefined || values["components-version"] !== undefined || values["presentation-version"] !== undefined
      || values.revision !== undefined || values["operation-id"] !== undefined) throw new CliError("invalid_arguments");
    const body = await apiCall(() => client.discover(AbortSignal.timeout(30_000)));
    emit(body, 200, 0, "discover"); return;
  }

  if (command === "breakpoints-read") {
    if (pageId !== undefined || extra.length || values.locale !== undefined || values.json !== undefined || values.action !== undefined
      || values["expected-version"] !== undefined || values["components-version"] !== undefined || values["presentation-version"] !== undefined
      || values.revision !== undefined || values["operation-id"] !== undefined) throw new CliError("invalid_arguments");
    const snapshot = await apiCall(() => client.readBreakpointSettings(AbortSignal.timeout(30_000)));
    process.stdout.write(`${JSON.stringify(snapshot)}\n`); return;
  }

  if (command === "breakpoints-save") {
    if (pageId !== undefined || extra.length || values.locale !== undefined || values.action !== undefined || values["expected-version"] !== undefined
      || values["components-version"] !== undefined || values["presentation-version"] !== undefined || values.revision !== undefined || values["operation-id"] !== undefined) {
      throw new CliError("invalid_arguments");
    }
    const snapshot = await inputBreakpointSnapshot(values.json);
    const result = await apiCall(() => client.saveBreakpointSettings(snapshot.version, snapshot.settings, AbortSignal.timeout(30_000)));
    if (result.status === "conflict") { emit({ error: "version_conflict" }, 409, 1, "site.breakpoints.save"); return; }
    emit(result, 200, 0, "site.breakpoints.save"); return;
  }

  if (command === "pages-catalog") {
    if (pageId !== undefined || extra.length || values.locale !== undefined || values.json !== undefined || values.action !== undefined
      || values["expected-version"] !== undefined || values["components-version"] !== undefined || values["presentation-version"] !== undefined
      || values.revision !== undefined || values["operation-id"] !== undefined) throw new CliError("invalid_arguments");
    process.stdout.write(`${JSON.stringify(await apiCall(() => client.readPageCatalog(AbortSignal.timeout(30_000))))}\n`); return;
  }

  if (command === "page-change") {
    assertCommandOptions(values, ["expected-version", "json"]);
    if (pageId !== undefined || extra.length || !isEditingApiVersion(values["expected-version"])) throw new CliError("invalid_arguments");
    const change = await inputPageManagementJson(values.json, MAX_PAGE_CHANGE_BYTES);
    const result = await apiCall(() => client.changePageNow(change, values["expected-version"], AbortSignal.timeout(30_000)));
    if (result.status === "conflict") { emit({ error: "version_conflict" }, 409, 1, "pages.change"); return; }
    emit(result, 200, 0, "pages.change"); return;
  }

  if (command === "page-change-prepare") {
    if (pageId !== undefined || extra.length || values.locale !== undefined || values.action !== undefined || values["components-version"] !== undefined
      || values["presentation-version"] !== undefined || values.revision !== undefined || values["operation-id"] !== undefined
      || !isEditingApiVersion(values["expected-version"])) throw new CliError("invalid_arguments");
    const change = await inputPageManagementJson(values.json, MAX_PAGE_CHANGE_BYTES);
    const plan = await apiCall(() => client.preparePageChange(change, values["expected-version"], AbortSignal.timeout(30_000)));
    process.stdout.write(`${JSON.stringify(plan)}\n`); return;
  }

  if (command === "page-change-apply") {
    if (pageId !== undefined || extra.length || values.locale !== undefined || values.action !== undefined || values["expected-version"] !== undefined
      || values["components-version"] !== undefined || values["presentation-version"] !== undefined || values.revision !== undefined || values["operation-id"] !== undefined) {
      throw new CliError("invalid_arguments");
    }
    const plan = await inputPageManagementJson(values.json, MAX_INPUT_BYTES);
    const result = await apiCall(() => client.applyPageChange(plan, AbortSignal.timeout(30_000)));
    if (result.status === "conflict") { emit({ error: "version_conflict" }, 409, 1, "pages.change-apply"); return; }
    emit(result, 200, 0, "pages.change-apply"); return;
  }

  if (["outline", "find", "get"].includes(command)) {
    await runPageInspection(client, command, pageId, extra, values);
    return;
  }
  if (command === "apply") { await runPageApply(client, pageId, extra, values); return; }
  if (command === "history") {
    assertCommandOptions(values, ["locale", "cursor"]);
    if (extra.length || !IDENTIFIER.test(pageId ?? "") || !LOCALE.test(values.locale ?? "")) throw new CliError("invalid_arguments");
    const target = { siteId: values.site, pageId, locale: values.locale };
    const result = await apiCall(() => client.listPageHistory(target, values.cursor, AbortSignal.timeout(30_000)));
    emit(result, 200, 0, "pages.history"); return;
  }
  if (command === "restore") {
    // 選んだ版を下書きに戻すだけ。公開は publish（サイトの公開）で行う。
    assertCommandOptions(values, ["locale", "revision", "expected-version", "json"]);
    if (!IDENTIFIER.test(pageId ?? "") || !LOCALE.test(values.locale ?? "")) throw new CliError("invalid_arguments");
    const requested = extra.length === 1 ? extra[0] : values.revision;
    if (extra.length > 1 || extra.length === 1 && values.revision !== undefined) throw new CliError("invalid_arguments");
    const match = /^(?:rev-)?([1-9][0-9]*)$/u.exec(requested ?? "");
    const revision = match ? Number(match[1]) : NaN;
    if (!Number.isSafeInteger(revision)) throw new CliError("invalid_arguments");
    const target = { siteId: values.site, pageId, locale: values.locale };
    let expectedVersion = values["expected-version"];
    if (values.json !== undefined) {
      if (expectedVersion !== undefined) throw new CliError("invalid_arguments");
      const snapshot = await inputSnapshot(values.json);
      if (snapshot.document.siteId !== target.siteId || snapshot.document.pageId !== target.pageId || snapshot.document.locale !== target.locale)
        throw new CliError("snapshot_target_mismatch");
      expectedVersion = snapshot.version;
    }
    if (!isEditingApiVersion(expectedVersion)) throw new CliError("invalid_arguments");
    const result = await apiCall(() => client.restorePageRevision(target, { expectedVersion, revision }, AbortSignal.timeout(30_000)));
    if (result.status === "conflict") { emit({ error: "version_conflict" }, 409, 1, "pages.restore"); return; }
    if (result.status === "not_found") { emit({ error: "not_found" }, 404, 1, "pages.restore"); return; }
    if (result.status === "invalid") { emit({ error: "validation_failed", reason: result.message }, 422, 1, "pages.restore"); return; }
    emit(result, 200, 0, "pages.restore"); return;
  }
  if (!["read", "save", "release-plan", "release"].includes(command) || extra.length || !IDENTIFIER.test(pageId ?? "") || !LOCALE.test(values.locale ?? "")) throw new CliError("invalid_arguments");
  const target = { siteId: values.site, pageId, locale: values.locale };
  if (command === "read") {
    if (values.json !== undefined || values.action !== undefined || values["expected-version"] !== undefined || values["components-version"] !== undefined || values["presentation-version"] !== undefined
      || values.revision !== undefined || values["operation-id"] !== undefined) throw new CliError("invalid_arguments");
    const snapshot = await apiCall(() => client.read(target, AbortSignal.timeout(30_000)));
    emitSnapshot(snapshot.document, snapshot.version, snapshot.componentsVersion, snapshot.presentationVersion); return;
  }
  if (command === "save") {
    if (values.action !== undefined || values["expected-version"] !== undefined || values["components-version"] !== undefined || values["presentation-version"] !== undefined
      || values.revision !== undefined || values["operation-id"] !== undefined) throw new CliError("invalid_arguments");
    const snapshot = await inputSnapshot(values.json);
    if (snapshot.document.siteId !== values.site || snapshot.document.pageId !== pageId || snapshot.document.locale !== values.locale) throw new CliError("snapshot_target_mismatch");
    const result = await apiCall(() => client.save(target, snapshot.version, snapshot.document, AbortSignal.timeout(30_000)));
    if (result.status === "conflict") throw new CliError("version_conflict", 409);
    emitSnapshot(result.document, result.version, snapshot.componentsVersion, snapshot.presentationVersion); return;
  }
  if (command === "release-plan") {
    if (values["operation-id"] !== undefined || !["publish", "rollback"].includes(values.action ?? "")) throw new CliError("invalid_arguments");
    let expectedVersion = values["expected-version"], componentsVersion = values["components-version"], presentationVersion = values["presentation-version"];
    if (values.json !== undefined) {
      if (expectedVersion !== undefined || componentsVersion !== undefined || presentationVersion !== undefined) throw new CliError("invalid_arguments");
      const snapshot = await inputSnapshot(values.json);
      if (snapshot.document.siteId !== target.siteId || snapshot.document.pageId !== pageId || snapshot.document.locale !== values.locale) throw new CliError("snapshot_target_mismatch");
      expectedVersion = snapshot.version;
      componentsVersion = snapshot.componentsVersion;
      presentationVersion = snapshot.presentationVersion;
    }
    if (!isEditingApiVersion(expectedVersion) || componentsVersion !== undefined && !isEditingApiVersion(componentsVersion)
      || presentationVersion !== undefined && !isEditingApiVersion(presentationVersion)) throw new CliError("invalid_arguments");
    const revision = values.revision === undefined ? undefined : Number(values.revision);
    if (values.action === "publish" && revision !== undefined || values.action === "rollback" && (!Number.isSafeInteger(revision) || revision < 1)) throw new CliError("invalid_arguments");
    const plan = await apiCall(() => client.prepareRelease(target, {
      expectedVersion, action: values.action, ...(revision === undefined ? {} : { revision }),
      ...(componentsVersion === undefined ? {} : { componentsVersion }), ...(presentationVersion === undefined ? {} : { presentationVersion })
    }, AbortSignal.timeout(30_000)));
    process.stdout.write(`${JSON.stringify(plan)}\n`); return;
  }
  if (values.action !== undefined || values["expected-version"] !== undefined || values["components-version"] !== undefined
    || values["presentation-version"] !== undefined || values.revision !== undefined) throw new CliError("invalid_arguments");
  if (!OPERATION_ID.test(values["operation-id"] ?? "")) throw new CliError("invalid_operation_id");
  const plan = await inputPlan(values.json, target);
  const result = await apiCall(() => client.release(target, plan, values["operation-id"], AbortSignal.timeout(30_000)));
  if (result.status === "conflict") throw new CliError("version_conflict", 409);
  emit(result, 200, 0, "release");
}

main().catch((error) => {
  if (mcpMode || process.argv.slice(2).includes("mcp")) {
    process.stderr.write(`${JSON.stringify({ error: error instanceof CliError ? error.code : "unexpected_error" })}\n`);
    process.exitCode = 1;
    return;
  }
  const details = error instanceof CliError ? error.details : undefined;
  // 知らない code も丸めずに出し、読める理由（reason・message・field・failedUrl・path・problems・fields）を添える。HTTP status は httpStatus に出す。
  const result = { error: error instanceof CliError ? error.code : "unexpected_error", ...failureFields(details),
    ...(details && Number.isSafeInteger(details.index) && details.index >= 0 ? { index: details.index } : {}),
    ...(details && typeof details.nodeId === "string" && IDENTIFIER.test(details.nodeId) ? { nodeId: details.nodeId } : {}),
    ...(details && typeof details.operationId === "string" && OPERATION_ID.test(details.operationId) ? { operationId: details.operationId } : {}),
    ...(details && typeof details.baseVersion === "string" && isEditingApiVersion(details.baseVersion) ? { baseVersion: details.baseVersion } : {}) };
  emit(result, error instanceof CliError ? error.status : null, 1);
});
