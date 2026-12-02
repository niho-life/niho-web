import { isSafePublicUrl } from "./validation-utils.js";

export type ManagedOrganizationSeo = {
  readonly name: string;
  readonly url: string;
  readonly logo: string | null;
  readonly sameAs: readonly string[];
};

export type ManagedSiteSeoSettings = {
  readonly siteName: string | null;
  readonly description: string | null;
  readonly defaultOgImage: string | null;
  /** 全ページの favicon・apple-touch-icon。ページの meta.favicon が優先する。未設定なら項目ごと省く。 */
  readonly favicon?: string;
  readonly verificationTags: readonly { readonly name: string; readonly content: string }[];
  readonly organization: ManagedOrganizationSeo | null;
  readonly robotsPolicy: "index" | "noindex";
  readonly ga4MeasurementId: string | null;
};

export function emptyManagedSiteSeoSettings(): ManagedSiteSeoSettings {
  return { siteName: null, description: null, defaultOgImage: null, verificationTags: [], organization: null, robotsPolicy: "index", ga4MeasurementId: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort(), keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function optionalLine(value: unknown, max: number): value is string | null {
  return value === null || typeof value === "string" && value.length > 0 && value.length <= max && value === value.trim()
    && !/[\u0000-\u001f\u007f]/u.test(value);
}

function absoluteHttps(value: unknown): value is string {
  if (!isSafePublicUrl(value) || !/^https:\/\//iu.test(value)) return false;
  try { return new URL(value).protocol === "https:"; } catch { return false; }
}

function safeSiteImage(value: unknown): value is string | null {
  if (value === null) return true;
  if (!isSafePublicUrl(value) || value.startsWith("#")) return false;
  try { return !new URL(value, "https://seo-settings.invalid").hash; } catch { return false; }
}

const SEO_KEYS = ["siteName", "description", "defaultOgImage", "verificationTags", "organization", "robotsPolicy", "ga4MeasurementId"] as const;

/** 後の版が足した項目を読み飛ばすときに使う。知っている項目だけを残す。 */
function knownKeys(value: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]));
}

/**
 * SEO 設定を読む。書込みの入力は項目の完全一致で確かめる。保存済みの設定や公開 manifest の写しは `ignoreUnknownKeys` で読み、
 * 後の版が足した項目を無視する（知っている項目の検査は同じ）。
 */
export function parseManagedSiteSeoSettings(input: unknown, options: { readonly ignoreUnknownKeys?: boolean } = {}): ManagedSiteSeoSettings | null {
  const lenient = options.ignoreUnknownKeys === true && isRecord(input);
  const value = lenient ? knownKeys(input, [...SEO_KEYS, "favicon"]) : input;
  if (lenient && isRecord(value)) {
    if (Array.isArray(value.verificationTags)) value.verificationTags = value.verificationTags.map((tag) => isRecord(tag) ? knownKeys(tag, ["name", "content"]) : tag);
    if (isRecord(value.organization)) value.organization = knownKeys(value.organization, ["name", "url", "logo", "sameAs"]);
  }
  if (!isRecord(value) || !exactKeys(value, Object.hasOwn(value, "favicon") ? [...SEO_KEYS, "favicon"] : SEO_KEYS)) return null;
  const { siteName, description, defaultOgImage, verificationTags, organization, robotsPolicy, ga4MeasurementId } = value;
  const favicon = value.favicon ?? null;
  if (!optionalLine(siteName, 200) || !optionalLine(description, 500)
    || !safeSiteImage(defaultOgImage) || !safeSiteImage(favicon)
    || robotsPolicy !== "index" && robotsPolicy !== "noindex"
    || ga4MeasurementId !== null && (typeof ga4MeasurementId !== "string" || !/^G-[A-Z0-9]{4,20}$/u.test(ga4MeasurementId))) return null;

  if (!Array.isArray(verificationTags) || verificationTags.length > 12) return null;
  const seenNames = new Set<string>();
  const tags = [] as { name: string; content: string }[];
  for (const tag of verificationTags) {
    if (!isRecord(tag) || !exactKeys(tag, ["name", "content"]) || typeof tag.name !== "string" || !/^[a-zA-Z][a-zA-Z0-9_.:-]{0,63}$/u.test(tag.name)
      || typeof tag.content !== "string" || !tag.content || tag.content.length > 256 || /[\u0000-\u001f\u007f]/u.test(tag.content)
      || seenNames.has(tag.name.toLowerCase())) return null;
    seenNames.add(tag.name.toLowerCase());
    tags.push({ name: tag.name, content: tag.content });
  }

  let parsedOrganization: ManagedOrganizationSeo | null = null;
  if (organization !== null) {
    if (!isRecord(organization) || !exactKeys(organization, ["name", "url", "logo", "sameAs"])
      || !optionalLine(organization.name, 200) || organization.name === null || !absoluteHttps(organization.url)
      || !(organization.logo === null || absoluteHttps(organization.logo))
      || !Array.isArray(organization.sameAs) || organization.sameAs.length > 20 || !organization.sameAs.every(absoluteHttps)
      || new Set(organization.sameAs).size !== organization.sameAs.length) return null;
    parsedOrganization = { name: organization.name, url: organization.url, logo: organization.logo, sameAs: [...organization.sameAs] };
  }

  return { siteName, description, defaultOgImage, ...(favicon === null ? {} : { favicon }), verificationTags: tags, organization: parsedOrganization, robotsPolicy, ga4MeasurementId };
}

export function managedVerificationTags(settings: ManagedSiteSeoSettings): string {
  return settings.verificationTags.map(({ name, content }) => `<meta name="${escapeHtml(name)}" content="${escapeHtml(content)}">`).join("");
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}
