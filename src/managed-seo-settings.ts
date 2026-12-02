import { isSafePublicUrl } from "./validation-utils.js";

/** 住所（schema.org の PostalAddress）。事業所と組織で同じ検査を使う。 */
export type ManagedPostalAddress = { readonly postalCode: string; readonly addressRegion: string; readonly addressLocality: string; readonly streetAddress: string; readonly addressCountry: string };
export type ManagedOrganizationSeo = {
  readonly name: string;
  readonly url: string;
  readonly logo: string | null;
  readonly sameAs: readonly string[];
  /** 正式名（登記上の名前など）。未設定なら項目ごと省く。 */
  readonly legalName?: string;
  /** 本店などの所在地。未設定なら項目ごと省く。 */
  readonly address?: ManagedPostalAddress;
  readonly telephone?: string;
  readonly email?: string;
};

export const MANAGED_BUSINESS_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
export type ManagedBusinessDay = typeof MANAGED_BUSINESS_DAYS[number];
/** 営業時間の1行。opens・closes は "HH:MM"（closes は 24:00 まで）。 */
export type ManagedOpeningHours = { readonly days: readonly ManagedBusinessDay[]; readonly opens: string; readonly closes: string };
/** サイトに1件の事業所。構造化データの LocalBusiness と llms.txt の基本情報に使う。 */
export type ManagedLocalBusinessSeo = {
  readonly name: string;
  readonly url: string;
  readonly image: string | null;
  readonly telephone: string | null;
  readonly address: ManagedPostalAddress;
  readonly geo: { readonly latitude: number; readonly longitude: number } | null;
  readonly hasMap: string | null;
  readonly openingHours: readonly ManagedOpeningHours[];
  /** 構造化データの priceRange（短い料金の表記）。 */
  readonly priceRange: string | null;
  /** llms.txt の料金の概要（1文）。 */
  readonly priceSummary: string | null;
  /** 最寄り駅からの道順など（llms.txt）。 */
  readonly access: string | null;
  readonly maximumAttendeeCapacity: number | null;
};

export type ManagedSiteSeoSettings = {
  readonly siteName: string | null;
  readonly description: string | null;
  readonly defaultOgImage: string | null;
  /** 全ページの favicon・apple-touch-icon。ページの meta.favicon が優先する。未設定なら項目ごと省く。 */
  readonly favicon?: string;
  readonly verificationTags: readonly { readonly name: string; readonly content: string }[];
  readonly organization: ManagedOrganizationSeo | null;
  /** サイトに1件の事業所。未設定なら項目ごと省く（従来の設定のまま読める）。 */
  readonly localBusiness?: ManagedLocalBusinessSeo;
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

const HOURS = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/u;
const LOCAL_BUSINESS_KEYS = ["name", "url", "image", "telephone", "address", "geo", "hasMap", "openingHours", "priceRange", "priceSummary", "access", "maximumAttendeeCapacity"] as const;
const ADDRESS_KEYS = ["postalCode", "addressRegion", "addressLocality", "streetAddress", "addressCountry"] as const;
const ORGANIZATION_KEYS = ["name", "url", "logo", "sameAs"] as const;
const ORGANIZATION_OPTIONAL_KEYS = ["legalName", "address", "telephone", "email"] as const;
const TELEPHONE = /^\+?\d[\d -]{5,28}\d$/u;
const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/u;
function parseAddress(address: unknown): ManagedPostalAddress | null {
  if (!isRecord(address) || !exactKeys(address, ADDRESS_KEYS)) return null;
  const { postalCode, addressRegion, addressLocality, streetAddress, addressCountry } = address;
  if (![postalCode, addressRegion, addressLocality, streetAddress].every((part) => optionalLine(part, 200) && part !== null)
    || typeof addressCountry !== "string" || !/^[A-Z]{2}$/u.test(addressCountry)) return null;
  return { postalCode: postalCode as string, addressRegion: addressRegion as string, addressLocality: addressLocality as string, streetAddress: streetAddress as string, addressCountry };
}
function parseOrganization(organization: unknown): ManagedOrganizationSeo | null {
  if (!isRecord(organization) || !exactKeys(organization, [...ORGANIZATION_KEYS, ...ORGANIZATION_OPTIONAL_KEYS.filter((key) => Object.hasOwn(organization, key))])
    || !optionalLine(organization.name, 200) || organization.name === null || !absoluteHttps(organization.url)
    || !(organization.logo === null || absoluteHttps(organization.logo))
    || !Array.isArray(organization.sameAs) || organization.sameAs.length > 20 || !organization.sameAs.every(absoluteHttps)
    || new Set(organization.sameAs).size !== organization.sameAs.length) return null;
  const { legalName, telephone, email } = organization;
  if (legalName !== undefined && (!optionalLine(legalName, 200) || legalName === null)
    || telephone !== undefined && (typeof telephone !== "string" || !TELEPHONE.test(telephone))
    || email !== undefined && (typeof email !== "string" || email.length > 254 || !EMAIL.test(email))) return null;
  const address = organization.address === undefined ? undefined : parseAddress(organization.address);
  if (address === null) return null;
  return { name: organization.name, url: organization.url as string, logo: organization.logo as string | null, sameAs: [...organization.sameAs as string[]],
    ...(legalName !== undefined ? { legalName: legalName as string } : {}), ...(address ? { address } : {}),
    ...(telephone !== undefined ? { telephone: telephone as string } : {}), ...(email !== undefined ? { email: email as string } : {}) };
}
/** 組織の構造化データ（Organization）。正式名・住所・電話・メールは設定があるときだけ出す。 */
export function managedOrganizationJsonLd(organization: ManagedOrganizationSeo, origin: string): Record<string, unknown> {
  return { "@type": "Organization", "@id": `${origin}/#organization`, name: organization.name, url: organization.url,
    ...(organization.legalName ? { legalName: organization.legalName } : {}),
    ...(organization.logo ? { logo: organization.logo } : {}),
    ...(organization.address ? { address: { "@type": "PostalAddress", ...organization.address } } : {}),
    ...(organization.telephone ? { telephone: organization.telephone } : {}),
    ...(organization.email ? { email: organization.email } : {}),
    ...(organization.sameAs.length ? { sameAs: organization.sameAs } : {}) };
}
function parseLocalBusiness(value: unknown): ManagedLocalBusinessSeo | null {
  if (!isRecord(value) || !exactKeys(value, LOCAL_BUSINESS_KEYS)) return null;
  const { name, url, image, telephone, address, geo, hasMap, openingHours, priceRange, priceSummary, access, maximumAttendeeCapacity } = value;
  if (!optionalLine(name, 200) || name === null || !absoluteHttps(url) || !(image === null || absoluteHttps(image)) || !(hasMap === null || absoluteHttps(hasMap))
    || !(telephone === null || typeof telephone === "string" && TELEPHONE.test(telephone))
    || !optionalLine(priceRange, 100) || !optionalLine(priceSummary, 300) || !optionalLine(access, 200)
    || !(maximumAttendeeCapacity === null || Number.isSafeInteger(maximumAttendeeCapacity) && (maximumAttendeeCapacity as number) >= 1 && (maximumAttendeeCapacity as number) <= 100_000)) return null;
  const parsedAddress = parseAddress(address);
  if (!parsedAddress) return null;
  let parsedGeo: ManagedLocalBusinessSeo["geo"] = null;
  if (geo !== null) {
    if (!isRecord(geo) || !exactKeys(geo, ["latitude", "longitude"]) || typeof geo.latitude !== "number" || typeof geo.longitude !== "number"
      || !(Math.abs(geo.latitude) <= 90) || !(Math.abs(geo.longitude) <= 180)) return null;
    parsedGeo = { latitude: geo.latitude, longitude: geo.longitude };
  }
  if (!Array.isArray(openingHours) || openingHours.length > 7) return null;
  const hours: ManagedOpeningHours[] = [];
  for (const entry of openingHours) {
    if (!isRecord(entry) || !exactKeys(entry, ["days", "opens", "closes"]) || !Array.isArray(entry.days) || !entry.days.length
      || !entry.days.every((day) => (MANAGED_BUSINESS_DAYS as readonly unknown[]).includes(day)) || new Set(entry.days).size !== entry.days.length
      || typeof entry.opens !== "string" || !HOURS.test(entry.opens) || entry.opens === "24:00" || typeof entry.closes !== "string" || !HOURS.test(entry.closes)) return null;
    hours.push({ days: MANAGED_BUSINESS_DAYS.filter((day) => (entry.days as unknown[]).includes(day)), opens: entry.opens, closes: entry.closes });
  }
  return { name, url: url as string, image: image as string | null, telephone: telephone as string | null,
    address: parsedAddress,
    geo: parsedGeo, hasMap: hasMap as string | null, openingHours: hours, priceRange: priceRange as string | null, priceSummary: priceSummary as string | null,
    access: access as string | null, maximumAttendeeCapacity: maximumAttendeeCapacity as number | null };
}

/** 後の版が足した項目を読み飛ばすときに使う。知っている項目だけを残す。 */
function knownKeys(value: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]));
}

function knownLocalBusinessKeys(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const business = knownKeys(value, LOCAL_BUSINESS_KEYS);
  if (isRecord(business.address)) business.address = knownKeys(business.address, ADDRESS_KEYS);
  if (isRecord(business.geo)) business.geo = knownKeys(business.geo, ["latitude", "longitude"]);
  if (Array.isArray(business.openingHours)) business.openingHours = business.openingHours.map((entry) => isRecord(entry) ? knownKeys(entry, ["days", "opens", "closes"]) : entry);
  return business;
}

/**
 * SEO 設定を読む。書込みの入力は項目の完全一致で確かめる。保存済みの設定や公開 manifest の写しは `ignoreUnknownKeys` で読み、
 * 後の版が足した項目を無視する（知っている項目の検査は同じ）。
 */
export function parseManagedSiteSeoSettings(input: unknown, options: { readonly ignoreUnknownKeys?: boolean } = {}): ManagedSiteSeoSettings | null {
  const lenient = options.ignoreUnknownKeys === true && isRecord(input);
  const value = lenient ? knownKeys(input, [...SEO_KEYS, "favicon", "localBusiness"]) : input;
  if (lenient && isRecord(value)) {
    if (Array.isArray(value.verificationTags)) value.verificationTags = value.verificationTags.map((tag) => isRecord(tag) ? knownKeys(tag, ["name", "content"]) : tag);
    if (isRecord(value.organization)) {
      const organization = knownKeys(value.organization, [...ORGANIZATION_KEYS, ...ORGANIZATION_OPTIONAL_KEYS]);
      if (isRecord(organization.address)) organization.address = knownKeys(organization.address, ADDRESS_KEYS);
      value.organization = organization;
    }
    if (Object.hasOwn(value, "localBusiness")) value.localBusiness = knownLocalBusinessKeys(value.localBusiness);
  }
  if (!isRecord(value) || !exactKeys(value, [...SEO_KEYS, ...(["favicon", "localBusiness"] as const).filter((key) => Object.hasOwn(value, key))])) return null;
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
    parsedOrganization = parseOrganization(organization);
    if (!parsedOrganization) return null;
  }

  const localBusiness = value.localBusiness === undefined ? undefined : parseLocalBusiness(value.localBusiness);
  if (localBusiness === null) return null;
  return { siteName, description, defaultOgImage, ...(favicon === null ? {} : { favicon }), verificationTags: tags, organization: parsedOrganization,
    ...(localBusiness ? { localBusiness } : {}), robotsPolicy, ga4MeasurementId };
}

export function managedVerificationTags(settings: ManagedSiteSeoSettings): string {
  return settings.verificationTags.map(({ name, content }) => `<meta name="${escapeHtml(name)}" content="${escapeHtml(content)}">`).join("");
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}

const DAY_CHARACTERS: Readonly<Record<ManagedBusinessDay, string>> = { Monday: "月", Tuesday: "火", Wednesday: "水", Thursday: "木", Friday: "金", Saturday: "土", Sunday: "日" };
/** 営業時間を、編集画面の1行1件の文（例「毎日 07:00-24:00」「月火水木金 10:00-19:00」）にする。 */
export function managedOpeningHoursText(hours: readonly ManagedOpeningHours[]): string {
  return hours.map(({ days, opens, closes }) => `${days.length === 7 ? "毎日" : days.map((day) => DAY_CHARACTERS[day]).join("")} ${opens}-${closes}`).join("\n");
}
/** managedOpeningHoursText の逆。形が違う行があれば null。 */
export function parseManagedOpeningHoursText(source: string): ManagedOpeningHours[] | null {
  const hours: ManagedOpeningHours[] = [];
  for (const line of source.split("\n").map((entry) => entry.trim()).filter(Boolean)) {
    const match = /^(毎日|[月火水木金土日]+)\s+(\d{2}:\d{2})\s*[-〜~]\s*(\d{2}:\d{2})$/u.exec(line);
    if (!match) return null;
    const days = match[1] === "毎日" ? [...MANAGED_BUSINESS_DAYS] : MANAGED_BUSINESS_DAYS.filter((day) => match[1]!.includes(DAY_CHARACTERS[day]));
    if (match[1] !== "毎日" && days.length !== [...match[1]!].length) return null;
    hours.push({ days, opens: match[2]!, closes: match[3]! });
  }
  return hours;
}
