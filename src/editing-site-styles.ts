import { parseSiteStyles, type SiteFrameLocale, type SiteStyles, type SiteStylesSnapshot, type SiteStylesVersion } from "./site-styles.js";
import { parseSiteStylesWithFrame } from "./site-frame.js";
import { COMPONENT_LIMITS } from "./component-expand.js";
import { parseTokens } from "./style-values.js";
import type { ComponentLibrary, DesignToken, Keyframes, SiteFontFace, TextStyle } from "./types.js";
import { isStyleProperty, parseAnimationNames, renameTokenVariables } from "./style-values.js";
import { parseSiteScripts, type SiteScript } from "./site-scripts.js";
import { fail, identifier, keys, line, localeCode, record } from "./validation-utils.js";
import { EDITOR_RELEASE_WARNING_CODES, type EditorReleaseWarning } from "./editor-types.js";

export const SITE_STYLES_FEATURE = "site.styles" as const;
export const SITE_STYLES_OPERATION_IDS = Object.freeze(["site.styles.read", "site.styles.edit", "site.styles.publish"] as const);
export type EditingSiteStylesOperationId = typeof SITE_STYLES_OPERATION_IDS[number];

export type EditingSiteStyleKind = "token" | "textStyle" | "keyframes";
export type EditingSiteStylesRename = { readonly type: "rename"; readonly styleKind: EditingSiteStyleKind; readonly from: string; readonly to: string };
export type EditingSiteStylesEdit =
  | { readonly type: "set"; readonly styleKind: "token"; readonly name: string; readonly value: DesignToken }
  | { readonly type: "set"; readonly styleKind: "textStyle"; readonly name: string; readonly value: TextStyle }
  /** 構造化 keyframes を一括置換する。参照中の定義を外す場合は保存側が拒否する。 */
  | { readonly type: "keyframes"; readonly value: Keyframes }
  | { readonly type: "delete"; readonly styleKind: EditingSiteStyleKind; readonly name: string }
  | { readonly type: "rename"; readonly styleKind: EditingSiteStyleKind; readonly from: string; readonly to: string }
  /** その言語の共通の枠を置き換える。null は枠を外す。中身は保存時に全体で検証する。 */
  | { readonly type: "frame"; readonly locale: string; readonly value: SiteFrameLocale | null }
  /** サイトの Web フォントの定義を丸ごと置き換える。空配列はすべて外す。中身は保存時に全体で検証する。 */
  | { readonly type: "fonts"; readonly value: readonly SiteFontFace[] }
  /** owner が登録済み script metadata を順序付きで置き換える。本文は専用 endpoint で先に保存する。 */
  | { readonly type: "scripts"; readonly value: readonly SiteScript[] }
  | { readonly type: "componentLibrary"; readonly value: ComponentLibrary };

export type EditingSiteStylesUsage = {
  readonly kind: "page" | "locale" | "component" | "presentation" | "shared" | "template" | "siteStyle";
  readonly id: string;
  readonly locale?: string;
  readonly path?: string;
};

export type EditingSiteStylesEditRequest = { readonly expectedVersion: string; readonly edits: readonly EditingSiteStylesEdit[] };
export type EditingSiteStylesEditResult =
  | ({ readonly status: "saved" } & SiteStylesVersion)
  | { readonly status: "referenced"; readonly usages: readonly EditingSiteStylesUsage[] }
  | { readonly status: "conflict" };
export type EditingSiteStylesPublishRequest = { readonly expectedDraftVersion: string; readonly expectedPublishedVersion: string };
export type EditingSiteStylesPublishResult =
  | { readonly status: "published"; readonly version: string; readonly styles: SiteStyles;
      readonly urls: readonly string[]; readonly elapsedMs: number; readonly warnings: readonly EditorReleaseWarning[] }
  | { readonly status: "failed"; readonly failedUrl: string; readonly message: string }
  | { readonly status: "conflict" };

/**
 * 利用者が直せる、共通スタイルの編集の誤り。ホストの `edit` が投げ、editing API の境界で一度だけ HTTP にする
 * （422 `validation_failed`、保持容量の超過は 409 `quota_exceeded`）。`reason` に入力値を含めない。`path` は要求の中の位置。
 */
export class SiteStylesEditError extends Error {
  readonly status: 409 | 422;
  constructor(readonly code: "validation_failed" | "quota_exceeded", readonly reason: string, readonly path?: string) {
    super(reason);
    this.name = "SiteStylesEditError";
    this.status = code === "quota_exceeded" ? 409 : 422;
  }
}

/**
 * `edit` is one storage transaction: rename rewrites every reference with the definition, while a
 * referenced delete returns all usages without writing. `publish` switches the style pointer and
 * static publication manifest in the same transaction. Hosts that publish the style draft with the
 * whole site (Studio 内サイトの「公開」) omit `publish`.
 */
export type EditingSiteStylesHostAdapter<Actor> = {
  read(actor: Actor, siteId: string): Promise<SiteStylesSnapshot | null>;
  edit(actor: Actor, siteId: string, input: EditingSiteStylesEditRequest): Promise<EditingSiteStylesEditResult>;
  publish?(actor: Actor, siteId: string, input: EditingSiteStylesPublishRequest): Promise<EditingSiteStylesPublishResult>;
};

const VERSION_LIMIT = 200;
const styleName = (value: unknown, path: string) => identifier(value, path);
export const editingSiteStylesVersion = (value: unknown, path: string): string => line(value, path, VERSION_LIMIT);

const STYLE_KEYS = ["tokens", "textStyles", "keyframes", "frame", "fonts", "scripts"] as const;
/** `strict` でないとき（クライアントが応答を読むとき）は、知らない最上位のキーを捨てる。中身の検査は同じ。 */
function checkedStyles(value: unknown, path: string, strict = true): SiteStyles {
  const source = record(value, path);
  if (strict) keys(source, STYLE_KEYS, path);
  const known = strict ? source : Object.fromEntries(STYLE_KEYS.filter((key) => Object.hasOwn(source, key)).map((key) => [key, source[key]]));
  return parseSiteStylesWithFrame(known as SiteStyles);
}

/** The host validates the registered blocks inside each definition. */
export function parseEditingComponentLibraryEnvelope(value: unknown, path = "$.componentLibrary", strict = true): ComponentLibrary {
  const source = record(value, path);
  if (strict) keys(source, ["schemaVersion", "siteId", "revision", "tokens", "components"], path);
  if (source.schemaVersion !== 1) fail(`${path}.schemaVersion`, "unsupported schema version");
  if (!Number.isSafeInteger(source.revision) || Number(source.revision) < 1) fail(`${path}.revision`, "expected positive revision");
  if (!Array.isArray(source.components) || source.components.length > COMPONENT_LIMITS.components) fail(`${path}.components`, "expected component array within limits");
  const components = source.components.map((entry, index) => structuredClone(record(entry, `${path}.components[${index}]`)) as unknown as ComponentLibrary["components"][number]);
  return { schemaVersion: 1, siteId: identifier(source.siteId, `${path}.siteId`), revision: Number(source.revision),
    tokens: parseTokens(source.tokens, `${path}.tokens`), components };
}

function checkedSiteStylesVersion(source: Record<string, unknown>, path: string, strict: boolean): SiteStylesVersion {
  return { version: editingSiteStylesVersion(source.version, `${path}.version`),
    styles: checkedStyles(source.styles, `${path}.styles`, strict),
    ...(source.componentLibrary === undefined ? {} : { componentLibrary: parseEditingComponentLibraryEnvelope(source.componentLibrary, `${path}.componentLibrary`, strict) }) };
}

function parseSiteStylesSnapshot(value: unknown, strict: boolean): SiteStylesSnapshot {
  const source = record(value, "$result");
  const draft = record(source.draft, "$result.draft"), published = record(source.published, "$result.published");
  if (strict) {
    keys(source, ["draft", "published"], "$result");
    keys(draft, ["version", "styles", "componentLibrary"], "$result.draft");
    keys(published, ["version", "styles", "componentLibrary"], "$result.published");
  }
  return { draft: checkedSiteStylesVersion(draft, "$result.draft", strict), published: checkedSiteStylesVersion(published, "$result.published", strict) };
}

/** Strict host-result validation used by the server adapter boundary. */
export function parseEditingSiteStylesSnapshot(value: unknown): SiteStylesSnapshot {
  return parseSiteStylesSnapshot(value, true);
}

/** Tolerant client-result parsing that drops fields added by a newer server. */
export function parseEditingSiteStylesSnapshotResponse(value: unknown): SiteStylesSnapshot {
  return parseSiteStylesSnapshot(value, false);
}

function parsedSet(source: Record<string, unknown>, path: string): EditingSiteStylesEdit {
  const name = styleName(source.name, `${path}.name`);
  if (source.styleKind === "token") {
    // 他の token への参照は、すべての編集を適用した後に保存先で検証する。
    const tokens = parseTokens({ [name]: source.value }, "$.site.tokens", false);
    return { type: "set", styleKind: "token", name, value: tokens[name]! };
  }
  if (source.styleKind === "textStyle") {
    // References are validated after the complete edit list is applied to the current draft.
    return { type: "set", styleKind: "textStyle", name, value: record(source.value, `${path}.value`) as unknown as TextStyle };
  }
  throw new TypeError(`${path}.styleKind: invalid style kind`);
}

function parseEdit(value: unknown, index: number): EditingSiteStylesEdit {
  const path = `$input.edits[${index}]`, source = record(value, path);
  if (source.type === "frame") {
    keys(source, ["type", "locale", "value"], path);
    return { type: "frame", locale: localeCode(source.locale, `${path}.locale`),
      value: source.value === null ? null : record(source.value, `${path}.value`) as unknown as SiteFrameLocale };
  }
  if (source.type === "componentLibrary") {
    keys(source, ["type", "value"], path);
    // The managed host validates the library with the target Site before assigning its revision.
    return { type: "componentLibrary", value: parseEditingComponentLibraryEnvelope(source.value, `${path}.value`) };
  }
  if (source.type === "fonts") {
    keys(source, ["type", "value"], path);
    if (!Array.isArray(source.value)) throw new TypeError(`${path}.value: expected font faces`);
    return { type: "fonts", value: source.value as SiteFontFace[] };
  }
  if (source.type === "keyframes") {
    keys(source, ["type", "value"], path);
    // token 参照は edit list 全体を current draft へ適用した後に検証する。
    return { type: "keyframes", value: record(source.value, `${path}.value`) as Keyframes };
  }
  if (source.type === "scripts") {
    keys(source, ["type", "value"], path);
    return { type: "scripts", value: parseSiteScripts(source.value, `${path}.value`) };
  }
  if (source.type === "set") { keys(source, ["type", "styleKind", "name", "value"], path); return parsedSet(source, path); }
  if (source.styleKind !== "token" && source.styleKind !== "textStyle" && source.styleKind !== "keyframes") throw new TypeError(`${path}.styleKind: invalid style kind`);
  if (source.type === "delete") {
    keys(source, ["type", "styleKind", "name"], path);
    return { type: "delete", styleKind: source.styleKind, name: styleName(source.name, `${path}.name`) };
  }
  if (source.type === "rename") {
    keys(source, ["type", "styleKind", "from", "to"], path);
    const from = styleName(source.from, `${path}.from`), to = styleName(source.to, `${path}.to`);
    if (from === to) throw new TypeError(`${path}: rename must change the name`);
    return { type: "rename", styleKind: source.styleKind, from, to };
  }
  throw new TypeError(`${path}.type: invalid edit type`);
}

export function parseEditingSiteStylesEditRequest(value: unknown): EditingSiteStylesEditRequest {
  const source = record(value, "$input"); keys(source, ["expectedVersion", "edits"], "$input");
  if (!Array.isArray(source.edits) || source.edits.length < 1 || source.edits.length > 500) throw new TypeError("$input.edits: expected 1 to 500 edits");
  return { expectedVersion: editingSiteStylesVersion(source.expectedVersion, "$input.expectedVersion"), edits: source.edits.map(parseEdit) };
}

export function parseEditingSiteStylesPublishRequest(value: unknown): EditingSiteStylesPublishRequest {
  const source = record(value, "$input"); keys(source, ["expectedDraftVersion", "expectedPublishedVersion"], "$input");
  return { expectedDraftVersion: editingSiteStylesVersion(source.expectedDraftVersion, "$input.expectedDraftVersion"),
    expectedPublishedVersion: editingSiteStylesVersion(source.expectedPublishedVersion, "$input.expectedPublishedVersion") };
}

function usage(value: unknown, index: number, strict: boolean): EditingSiteStylesUsage {
  const path = `$result.usages[${index}]`, source = record(value, path);
  if (strict) keys(source, ["kind", "id", "locale", "path"], path);
  if (!["page", "locale", "component", "presentation", "shared", "template", "siteStyle"].includes(String(source.kind))) throw new TypeError(`${path}.kind: invalid usage kind`);
  return { kind: source.kind as EditingSiteStylesUsage["kind"], id: identifier(source.id, `${path}.id`),
    ...(source.locale === undefined ? {} : { locale: localeCode(source.locale, `${path}.locale`) }),
    ...(source.path === undefined ? {} : { path: line(source.path, `${path}.path`, 500) }) };
}

function parseSiteStylesEditResult(value: unknown, expectedVersion: string, strict: boolean): Exclude<EditingSiteStylesEditResult, { status: "conflict" }> {
  const source = record(value, "$result");
  if (source.status === "referenced") {
    if (strict) keys(source, ["status", "usages"], "$result");
    if (!Array.isArray(source.usages) || source.usages.length < 1 || source.usages.length > 10_000) throw new TypeError("$result.usages: invalid usage list");
    return { status: "referenced", usages: source.usages.map((entry, index) => usage(entry, index, strict)) };
  }
  if (strict) keys(source, ["status", "version", "styles", "componentLibrary"], "$result");
  const saved = checkedSiteStylesVersion(source, "$result", strict);
  if (source.status !== "saved" || saved.version === expectedVersion) throw new TypeError("$result: invalid saved result");
  return { status: "saved", ...saved };
}

/** Strict host-result validation used by the server adapter boundary. */
export function parseEditingSiteStylesEditResult(value: unknown, expectedVersion: string): Exclude<EditingSiteStylesEditResult, { status: "conflict" }> {
  return parseSiteStylesEditResult(value, expectedVersion, true);
}

/** Tolerant client-result parsing that drops fields added by a newer server. */
export function parseEditingSiteStylesEditResponse(value: unknown, expectedVersion: string): Exclude<EditingSiteStylesEditResult, { status: "conflict" }> {
  return parseSiteStylesEditResult(value, expectedVersion, false);
}

function parseSiteStylesPublishResult(value: unknown, expectedVersion: string, strict: boolean): Exclude<EditingSiteStylesPublishResult, { status: "conflict" }> {
  const source = record(value, "$result");
  if (source.status === "failed") {
    if (strict) keys(source, ["status", "failedUrl", "message"], "$result");
    const failedUrl = line(source.failedUrl, "$result.failedUrl", 512), message = line(source.message, "$result.message", 1000);
    if (!failedUrl.startsWith("https://")) throw new TypeError("$result.failedUrl: expected HTTPS URL");
    return { status: "failed", failedUrl, message };
  }
  if (strict) keys(source, ["status", "version", "styles", "urls", "elapsedMs", "warnings"], "$result");
  const version = editingSiteStylesVersion(source.version, "$result.version");
  if (source.status !== "published" || version === expectedVersion) throw new TypeError("$result: invalid published result");
  if (!Array.isArray(source.urls) || source.urls.length > 1000 || source.urls.some((value) => {
    if (typeof value !== "string" || value.length > 2048) return true;
    try { const parsed = new URL(value); return parsed.protocol !== "https:" || !!parsed.username || !!parsed.password; } catch { return true; }
  }) || !Number.isSafeInteger(source.elapsedMs) || Number(source.elapsedMs) < 0 || Number(source.elapsedMs) > 600_000
    || !Array.isArray(source.warnings) || source.warnings.length > 100 || source.warnings.some((warning) => {
      if (!warning || typeof warning !== "object" || Array.isArray(warning)) return true;
      const item = warning as Record<string, unknown>;
      // 警告の code は、サーバー側では知っている code に限る。クライアントは知らない code も文字列のまま受け取る。
      return (strict ? !(EDITOR_RELEASE_WARNING_CODES as readonly unknown[]).includes(item.code) : typeof item.code !== "string" || !item.code || item.code.length > 80)
        || typeof item.message !== "string" || item.message.length > 1000;
    })) throw new TypeError("$result: invalid publication summary");
  const warnings = (source.warnings as Record<string, string>[]).map(({ code, message }) => ({ code: code!, message: message! }));
  return { status: "published", version, styles: checkedStyles(source.styles, "$result.styles", strict),
    urls: source.urls as string[], elapsedMs: Number(source.elapsedMs), warnings };
}

/** Strict host-result validation used by the server adapter boundary. */
export function parseEditingSiteStylesPublishResult(value: unknown, expectedVersion: string): Exclude<EditingSiteStylesPublishResult, { status: "conflict" }> {
  return parseSiteStylesPublishResult(value, expectedVersion, true);
}

/** Tolerant client-result parsing that drops fields added by a newer server. */
export function parseEditingSiteStylesPublishResponse(value: unknown, expectedVersion: string): Exclude<EditingSiteStylesPublishResult, { status: "conflict" }> {
  return parseSiteStylesPublishResult(value, expectedVersion, false);
}

/** Rename one local definition and its references inside the draft style library. */
export function renameSiteStyle(styles: SiteStyles, styleKind: EditingSiteStyleKind, fromValue: string, toValue: string): SiteStyles {
  const renamed = renameStyleDefinitions(styles, styleKind, fromValue, toValue);
  const from = styleName(fromValue, "$rename.from"), to = styleName(toValue, "$rename.to");
  const frame = styleKind === "keyframes" && styles.frame ? rewriteAnimationReferences(styles.frame, from, to) as SiteStyles["frame"] : styles.frame;
  return { ...renamed, ...(frame ? { frame } : {}), ...(styles.fonts ? { fonts: styles.fonts } : {}), ...(styles.scripts ? { scripts: styles.scripts } : {}) };
}
export function rewriteAnimationReferences(value: unknown, from: string, to: string): unknown {
  if (Array.isArray(value)) return value.map((entry) => rewriteAnimationReferences(entry, from, to));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    if (key !== "animationName" || typeof entry !== "string") return [key, rewriteAnimationReferences(entry, from, to)];
    const names = parseAnimationNames(entry, "$rename.animationName").map((name) => name === from ? to : name);
    return [key, names.join(",")];
  }));
}
function renameStyleDefinitions(styles: SiteStyles, styleKind: EditingSiteStyleKind, fromValue: string, toValue: string): SiteStyles {
  const current = parseSiteStyles(styles), from = styleName(fromValue, "$rename.from"), to = styleName(toValue, "$rename.to");
  if (from === to) throw new TypeError("rename must change the name");
  const definitions = styleKind === "token" ? current.tokens ?? {} : styleKind === "textStyle" ? current.textStyles ?? {} : current.keyframes ?? {};
  if (!Object.hasOwn(definitions, from)) throw new TypeError("rename source does not exist");
  if (Object.hasOwn(definitions, to)) throw new TypeError("rename target already exists");
  const renamed = Object.fromEntries(Object.entries(definitions).filter(([name]) => name !== from));
  renamed[to] = definitions[from]!;
  if (styleKind === "token") {
    // { token } と、値の中の var(--name) の両方を書き換える。
    const rewrite = (value: unknown, cssValue = false): unknown => {
      if (typeof value === "string") return cssValue ? renameTokenVariables(value, from, to) : value;
      if (Array.isArray(value)) return value.map((entry) => rewrite(entry, cssValue));
      if (!value || typeof value !== "object") return value;
      if (Object.keys(value).length === 1 && (value as { token?: unknown }).token === from) return { token: to };
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, rewrite(entry, isStyleProperty(key) || key === "backgroundImage")]));
    };
    const tokens = Object.fromEntries(Object.entries(renamed as Record<string, DesignToken>).map(([name, token]) =>
      [name, typeof token.value === "string" ? { ...token, value: renameTokenVariables(token.value, from, to) } : token]));
    return parseSiteStyles({ ...current, tokens: tokens as NonNullable<SiteStyles["tokens"]>, ...(current.textStyles ? { textStyles: rewrite(current.textStyles) as NonNullable<SiteStyles["textStyles"]> } : {}),
      ...(current.keyframes ? { keyframes: rewrite(current.keyframes) as NonNullable<SiteStyles["keyframes"]> } : {}) });
  }
  if (styleKind === "textStyle") return parseSiteStyles({ ...current, textStyles: renamed as NonNullable<SiteStyles["textStyles"]> });
  return parseSiteStyles({ ...current, keyframes: renamed as NonNullable<SiteStyles["keyframes"]> });
}

/** Build the shared edit request used by the GUI facade and CLI. */
export function siteStylesEdits(before: SiteStyles, after: SiteStyles, renames: readonly EditingSiteStylesRename[] = []): EditingSiteStylesEdit[] {
  const old = parseSiteStylesWithFrame(before), next = parseSiteStylesWithFrame(after), edits: EditingSiteStylesEdit[] = [];
  // CLI の site/styles.json は rename の操作履歴を持たない。同じ定義が一意に別名へ移った場合だけ
  // rename として復元し、ページ・共通枠・部品の参照も host の同一 transaction で更新できるようにする。
  const explicitKeyframeSources = new Set(renames.filter((entry) => entry.styleKind === "keyframes").map((entry) => entry.from));
  const explicitKeyframeTargets = new Set(renames.filter((entry) => entry.styleKind === "keyframes").map((entry) => entry.to));
  const removedKeyframes = Object.keys(old.keyframes ?? {}).filter((name) => !Object.hasOwn(next.keyframes ?? {}, name) && !explicitKeyframeSources.has(name));
  const addedKeyframes = Object.keys(next.keyframes ?? {}).filter((name) => !Object.hasOwn(old.keyframes ?? {}, name) && !explicitKeyframeTargets.has(name));
  const inferredKeyframeRenames: EditingSiteStylesRename[] = removedKeyframes.flatMap((from) => {
    const matches = addedKeyframes.filter((to) => JSON.stringify(old.keyframes![from]) === JSON.stringify(next.keyframes![to]));
    return matches.length === 1 && removedKeyframes.filter((candidate) => JSON.stringify(old.keyframes![candidate]) === JSON.stringify(next.keyframes![matches[0]!])).length === 1
      ? [{ type: "rename" as const, styleKind: "keyframes" as const, from, to: matches[0]! }] : [];
  });
  const allRenames = [...renames, ...inferredKeyframeRenames];
  for (const rename of allRenames) {
    const source = rename.styleKind === "token" ? old.tokens : rename.styleKind === "textStyle" ? old.textStyles : old.keyframes;
    const target = rename.styleKind === "token" ? next.tokens : rename.styleKind === "textStyle" ? next.textStyles : next.keyframes;
    if (!source || !Object.hasOwn(source, rename.from) || !target || !Object.hasOwn(target, rename.to)) throw new TypeError("rename does not match the saved and edited styles");
    edits.push(rename);
  }
  let renamedOld = old;
  for (const rename of allRenames.filter((entry) => entry.styleKind === "keyframes")) renamedOld = renameSiteStyle(renamedOld, "keyframes", rename.from, rename.to);
  if (JSON.stringify(renamedOld.keyframes ?? {}) !== JSON.stringify(next.keyframes ?? {})) edits.push({ type: "keyframes", value: next.keyframes ?? {} });
  for (const styleKind of ["token", "textStyle"] as const) {
    const previous = styleKind === "token" ? old.tokens ?? {} : old.textStyles ?? {};
    const current = styleKind === "token" ? next.tokens ?? {} : next.textStyles ?? {};
    const kindRenames = allRenames.filter((rename) => rename.styleKind === styleKind);
    const renamedSources = new Set(kindRenames.map(({ from }) => from));
    const renamedTargets = new Set(kindRenames.map(({ to }) => to));
    for (const { from, to } of kindRenames) {
      const source = previous[from];
      const destination = current[to];
      if (destination !== undefined && JSON.stringify(destination) !== JSON.stringify(source)) {
        edits.push(styleKind === "token" ? { type: "set", styleKind, name: to, value: destination as DesignToken }
          : { type: "set", styleKind, name: to, value: destination as TextStyle });
      }
    }
    for (const name of new Set([...Object.keys(previous), ...Object.keys(current)])) {
      if (renamedTargets.has(name)) continue;
      const value = current[name];
      if (renamedSources.has(name)) {
        if (value !== undefined) edits.push(styleKind === "token" ? { type: "set", styleKind, name, value: value as DesignToken }
          : { type: "set", styleKind, name, value: value as TextStyle });
        continue;
      }
      if (value === undefined) edits.push({ type: "delete", styleKind, name });
      else if (JSON.stringify(value) !== JSON.stringify(previous[name])) {
        edits.push(styleKind === "token" ? { type: "set", styleKind, name, value: value as DesignToken }
          : { type: "set", styleKind, name, value: value as TextStyle });
      }
    }
  }
  const oldFrame = renamedOld.frame ?? {}, nextFrame = next.frame ?? {};
  for (const locale of new Set([...Object.keys(oldFrame), ...Object.keys(nextFrame)])) {
    if (JSON.stringify(oldFrame[locale]) !== JSON.stringify(nextFrame[locale])) edits.push({ type: "frame", locale, value: nextFrame[locale] ?? null });
  }
  if (JSON.stringify(old.fonts ?? []) !== JSON.stringify(next.fonts ?? [])) edits.push({ type: "fonts", value: next.fonts ?? [] });
  if (JSON.stringify(old.scripts ?? []) !== JSON.stringify(next.scripts ?? [])) edits.push({ type: "scripts", value: next.scripts ?? [] });
  return edits;
}
