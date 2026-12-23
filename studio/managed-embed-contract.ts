import { MANAGED_EMBED_LOOK_KEYS, parseManagedEmbedLook, type ManagedEmbedLook } from "../src/managed-embed-block.js";
import { isSafeHttpsOrigin } from "../src/validation-utils.js";
import { isFrameOriginAllowed } from "../src/embeds.js";
import { isStudioAssetDeliveryUrl } from "./managed-assets.js";
import { emptyManagedSiteSeoSettings, parseManagedSiteSeoSettings, type ManagedSiteSeoSettings } from "../src/managed-seo-settings.js";
import { isManagedFormEmail, MANAGED_FORM_MAX_NOTIFY_EMAILS } from "./managed-forms.js";
import { parseManagedMapSettings, type ManagedMapSettings } from "./managed-map-settings.js";
export { MANAGED_EMBED_REF, managedBlockContracts, managedEmbedContract } from "../src/managed-embed-block.js";

/** フォームの通知先（#731）。owner だけが変えられ、サイトの公開で反映する。空なら項目ごと持たない。 */
export type ManagedFormSettings = { notifyEmails: string[] };
export type ManagedPublicPolicy = { frameOrigins: string[]; resourceOrigins: string[]; scriptOrigins: string[]; connectOrigins: string[]; seo: ManagedSiteSeoSettings; forms?: ManagedFormSettings; map?: ManagedMapSettings };
export function emptyManagedPublicPolicy(): ManagedPublicPolicy {
  return { frameOrigins: [], resourceOrigins: [], scriptOrigins: [], connectOrigins: [], seo: emptyManagedSiteSeoSettings() };
}
/** Studio で新しく作るサイトは、地図・動画など HTTPS の iframe を最初から使えるようにする。 */
export function defaultManagedPublicPolicy(): ManagedPublicPolicy {
  return { ...emptyManagedPublicPolicy(), frameOrigins: ["*"] };
}
export { isFrameOriginAllowed };
export function isCspHttpsOrigin(value: unknown): value is string {
  return isSafeHttpsOrigin(value) && /^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/u.test(value);
}

/**
 * 公開設定（埋め込み先・素材の origin・SEO）を読む。書込みの入力は項目の完全一致で確かめる。保存済みの設定と公開 manifest の写しは
 * `ignoreUnknownKeys` で読み、後の版が足した項目を無視する。切り戻した版も、新しい版が書いた設定を読める。
 */
export function parseManagedPublicPolicy(input: unknown, parentOrigin: string,
  options: { readonly ignoreUnknownKeys?: boolean; readonly studioAssetOrigin?: string | undefined; readonly migratedSeoImages?: ReadonlySet<string> } = {}): ManagedPublicPolicy | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const policyKeys = ["frameOrigins", "resourceOrigins", "scriptOrigins", "connectOrigins", "ga4MeasurementId", "seo", "forms", "map"];
  const value = options.ignoreUnknownKeys ? Object.fromEntries(policyKeys
    .filter((key) => Object.hasOwn(input, key)).map((key) => [key, (input as Record<string, unknown>)[key]])) : input;
  if (Object.keys(value).some((key) => !policyKeys.includes(key))) return null;
  const { frameOrigins, resourceOrigins, ga4MeasurementId } = value as Record<string, unknown>;
  const scriptOrigins = (value as Record<string, unknown>).scriptOrigins ?? [];
  const connectOrigins = (value as Record<string, unknown>).connectOrigins ?? [];
  const validOrigins = (list: unknown, allowAnyHttps = false): list is string[] =>
    Array.isArray(list) && list.length <= 24 && list.every((origin) =>
      (allowAnyHttps && origin === "*") || (isCspHttpsOrigin(origin) && origin.length <= 253 && origin !== parentOrigin && !new URL(origin).port)) &&
    new Set(list).size === list.length;
  if (!validOrigins(frameOrigins, true) || !validOrigins(resourceOrigins) || !validOrigins(scriptOrigins) || !validOrigins(connectOrigins)) return null;
  if (frameOrigins.includes("*") && frameOrigins.length !== 1) return null;
  if (ga4MeasurementId !== undefined && ga4MeasurementId !== null && (typeof ga4MeasurementId !== "string" || !/^G-[A-Z0-9]{4,20}$/u.test(ga4MeasurementId))) return null;
  const rawSeo = (value as Record<string, unknown>).seo;
  let seo = rawSeo === undefined ? null : parseManagedSiteSeoSettings(rawSeo, options);
  if (rawSeo === undefined) seo = { ...emptyManagedSiteSeoSettings(), ga4MeasurementId: typeof ga4MeasurementId === "string" ? ga4MeasurementId : null };
  if (!seo) return null;
  if (ga4MeasurementId !== undefined && ga4MeasurementId !== seo.ga4MeasurementId) return null;
  // 保存済みの設定は形式を読み、描画ではその Site の素材・配信元と照合する。書込みは指定した URL の所属も確かめる。
  if (!options.ignoreUnknownKeys) for (const image of [seo.defaultOgImage, seo.favicon]) {
    if (image && /^https:\/\//iu.test(image) && new URL(image).origin !== parentOrigin && !resourceOrigins.includes(new URL(image).origin)
      && !(options.studioAssetOrigin && isStudioAssetDeliveryUrl(image, options.studioAssetOrigin))
      && !options.migratedSeoImages?.has(new URL(image).href)) return null;
  }
  const forms = parseManagedFormSettings((value as Record<string, unknown>).forms);
  if (forms === null) return null;
  const map = parseManagedMapSettings((value as Record<string, unknown>).map);
  if (map === null) return null;
  return { frameOrigins: [...frameOrigins].sort(), resourceOrigins: [...resourceOrigins].sort(),
    scriptOrigins: [...scriptOrigins].sort(), connectOrigins: [...connectOrigins].sort(), seo, ...(forms.notifyEmails.length ? { forms } : {}),
    ...(map ? { map } : {}) };
}

/** `forms` は無くてもよい。通知先は 0〜5 件、重複なし、表示名や改行を含まないメールアドレスだけ。 */
export function parseManagedFormSettings(value: unknown): ManagedFormSettings | null {
  if (value === undefined) return { notifyEmails: [] };
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).join(",") !== "notifyEmails") return null;
  const { notifyEmails } = value as { notifyEmails: unknown };
  if (!Array.isArray(notifyEmails) || notifyEmails.length > MANAGED_FORM_MAX_NOTIFY_EMAILS || !notifyEmails.every(isManagedFormEmail)) return null;
  const emails = notifyEmails.map((email) => email.toLowerCase());
  return new Set(emails).size === emails.length ? { notifyEmails: emails } : null;
}

/**
 * 公開に使う設定（保存済みの設定か、公開 manifest の写し）を読む。書込みのときに確かめた設定なので、後の版が足した項目は無視する。
 * 読めなければ、GA4・SEO・CSP を落としたまま公開しないよう、公開を止める。
 */
export function readManagedPublicPolicy(value: unknown, parentOrigin: string): ManagedPublicPolicy {
  const policy = parseManagedPublicPolicy(value, parentOrigin, { ignoreUnknownKeys: true });
  if (!policy) throw new Error("managed public policy unreadable");
  return policy;
}

export const NIHO_ORIGIN = "https://niho.life";
// NIHO App の managed-embed-host-policy にある任意 HTTPS 版の発行形式。
const MANAGED_DEFAULT_PARENT_ORIGIN = "https://managed-default.niho.embed";
const MANAGED_PUBLIC_LAUNCH_VERSION = 2;
const NIHO_ROUTE = /^\/embed\/(dropin|rental|inquiry)\/([A-Za-z0-9_-]{1,160})$/u;
const EMBED_QUERY_KEYS = new Set(["launchToken", "embed", "bg", "accent", "iframeOnly", ...MANAGED_EMBED_LOOK_KEYS]);

export function managedEmbedLookFromUrl(url: URL): ManagedEmbedLook | null {
  const result: Record<string, string> = {};
  for (const key of MANAGED_EMBED_LOOK_KEYS) {
    const values = url.searchParams.getAll(key);
    if (values.length > 1) return null;
    if (values[0] !== undefined) result[key] = values[0];
  }
  return parseManagedEmbedLook(result);
}

export function applyManagedEmbedLook(url: URL, look: ManagedEmbedLook): void {
  for (const key of MANAGED_EMBED_LOOK_KEYS) url.searchParams.delete(key);
  for (const [key, value] of Object.entries(look)) url.searchParams.set(key, value);
}

export function serializeManagedEmbedLook(look: ManagedEmbedLook): string {
  const query = new URLSearchParams();
  for (const key of MANAGED_EMBED_LOOK_KEYS) {
    const value = look[key];
    if (value !== undefined) query.set(key, value);
  }
  return query.toString();
}

export function parseManagedEmbedLookQuery(value: string): ManagedEmbedLook | null {
  const query = new URLSearchParams(value), result: Record<string, string> = {};
  for (const key of query.keys()) {
    if (!MANAGED_EMBED_LOOK_KEYS.includes(key as typeof MANAGED_EMBED_LOOK_KEYS[number]) || query.getAll(key).length !== 1) return null;
    result[key] = query.get(key)!;
  }
  return parseManagedEmbedLook(result);
}

export type ManagedEmbedSampleKind = "dropin" | "inquiry" | "rental";
export type ManagedEmbedSample = { readonly kind: ManagedEmbedSampleKind; readonly accent?: string; readonly look?: ManagedEmbedLook };

export function isManagedEmbedSampleKind(value: unknown): value is ManagedEmbedSampleKind {
  return value === "dropin" || value === "inquiry" || value === "rental";
}

/** 新形式は未知キーを無視する。旧版の文字列も、切り戻し中の画面で引き続き読める。 */
export function parseManagedEmbedSample(value: unknown): ManagedEmbedSample | undefined {
  if (isManagedEmbedSampleKind(value)) return { kind: value };
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  if (!isManagedEmbedSampleKind(source.kind)) return undefined;
  if (source.accent !== undefined && (typeof source.accent !== "string" || !/^[a-f0-9]{6}$/u.test(source.accent))) return undefined;
  const rawLook = source.look;
  const recognized = rawLook && typeof rawLook === "object" && !Array.isArray(rawLook)
    ? Object.fromEntries(Object.entries(rawLook).filter(([key]) => MANAGED_EMBED_LOOK_KEYS.some((known) => known === key)))
    : rawLook;
  const look = rawLook === undefined ? undefined : parseManagedEmbedLook(recognized);
  return { kind: source.kind, ...(typeof source.accent === "string" ? { accent: source.accent } : {}), ...(look ? { look } : {}) };
}

/** 確認済みの接続 URL から、編集用の見本に使う種類だけを取り出す。 */
export function managedEmbedSample(url: URL): ManagedEmbedSample | undefined {
  const flow = NIHO_ROUTE.exec(url.pathname)?.[1];
  if (!isManagedEmbedSampleKind(flow)) return undefined;
  const accent = url.searchParams.get("accent")?.toLowerCase();
  const look = managedEmbedLookFromUrl(url);
  return { kind: flow, ...(accent ? { accent } : {}), ...(look && Object.keys(look).length ? { look } : {}) };
}

export function nihoEmbedTarget(source: string): { url: URL; flow: string; spotId: string } | null {
  let url: URL;
  try { url = new URL(source); } catch { return null; }
  const route = NIHO_ROUTE.exec(url.pathname);
  if (!route || url.origin !== NIHO_ORIGIN || url.username || url.password || url.hash) return null;
  return { url, flow: route[1]!, spotId: route[2]! };
}

/** コード編集用。公開用の token・親ページ・決済に関わる query は引き継がない。 */
export function managedEmbedPreviewUrl(source: URL, locale: string, background: "white" | "transparent", accent: string | null | undefined,
  look?: ManagedEmbedLook): URL {
  const url = new URL(source.pathname, NIHO_ORIGIN);
  url.searchParams.set("preview", "1");
  url.searchParams.set("studioPreview", "1");
  url.searchParams.set("embed", "1");
  url.searchParams.set("lang", locale);
  if (background === "transparent") url.searchParams.set("bg", "transparent");
  const color = accent === undefined ? source.searchParams.get("accent") : accent;
  if (color && /^[a-f0-9]{6}$/iu.test(color)) url.searchParams.set("accent", color.toLowerCase());
  applyManagedEmbedLook(url, look ?? managedEmbedLookFromUrl(source) ?? {});
  return url;
}

/** NIHO が署名を検証する。Studio は設定の形式と公開先の一致だけを検証する。 */
export function registeredNihoEmbed(value: unknown, parentOrigin: string, publicPath: string): URL | null {
  if (typeof value !== "string" || value.length > 8192 || /[\s\u0000-\u001f\u007f\\<>]/u.test(value)) return null;
  const target = nihoEmbedTarget(value);
  if (!target || target.url.origin === parentOrigin) return null;
  const { url, flow, spotId } = target, query = url.searchParams;
  for (const key of query.keys()) if (!EMBED_QUERY_KEYS.has(key) || query.getAll(key).length !== 1) return null;
  if (query.has("embed") && query.get("embed") !== "1" ||
    query.has("iframeOnly") && query.get("iframeOnly") !== "1" ||
    query.has("bg") && query.get("bg") !== "transparent" ||
    query.has("accent") && !/^[a-f0-9]{6}$/iu.test(query.get("accent")!)) return null;
  const look = managedEmbedLookFromUrl(url);
  if (!look) return null;
  const token = /^([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]{43}$/u.exec(query.get("launchToken") ?? "");
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token[1]!.replaceAll("-", "+").replaceAll("_", "/"))) as Record<string, unknown> | null;
    if (!payload || payload.v !== 1 || payload.flow !== flow || payload.spotId !== spotId ||
      typeof payload.publicId !== "string" || !payload.publicId ||
      !Number.isSafeInteger(payload.launchTokenVersion) || Number(payload.launchTokenVersion) < 1) return null;
    const prefix = payload.allowedPathPrefix;
    const commonV2 = isCspHttpsOrigin(parentOrigin) && payload.parentOrigin === MANAGED_DEFAULT_PARENT_ORIGIN &&
      payload.launchTokenVersion === MANAGED_PUBLIC_LAUNCH_VERSION &&
      payload.publicId === `managed-default:${spotId}` && prefix === null;
    const scoped = payload.parentOrigin === parentOrigin && (prefix === null || typeof prefix === "string" &&
      /^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/?)?$/u.test(prefix) &&
      (prefix === "/" || publicPath === prefix.replace(/\/$/u, "") || publicPath.startsWith(prefix.replace(/\/$/u, "") + "/")));
    if (!commonV2 && !scoped) return null;
    // Studio の既存ランタイムが実際の公開ページを parentHref に渡し、高さ調整と画面遷移を行う。
    query.delete("iframeOnly");
    applyManagedEmbedLook(url, look);
    return url;
  } catch { return null; }
}
