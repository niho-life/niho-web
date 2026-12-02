import { managedOpeningHoursText, parseManagedOpeningHoursText, type ManagedLocalBusinessSeo } from "../src/managed-seo-settings.js";

// 公開設定の「事業所の情報」。サイトに1件の事業所を、構造化データの LocalBusiness と llms.txt の基本情報に使う。
// 値の検証は保存時に parseManagedSiteSeoSettings（API・CLI と同じ）で行い、ここでは入力の形だけを作る。

export type LocalBusinessDraft = Record<"name" | "url" | "image" | "telephone" | "postalCode" | "addressRegion" | "addressLocality" | "streetAddress"
  | "latitude" | "longitude" | "hasMap" | "hours" | "priceRange" | "priceSummary" | "access" | "capacity", string>;

export function localBusinessDraft(value: unknown): LocalBusinessDraft {
  const business = (value && typeof value === "object" ? value : undefined) as ManagedLocalBusinessSeo | undefined;
  const textOf = (entry: string | number | null | undefined) => entry === null || entry === undefined ? "" : String(entry);
  return { name: textOf(business?.name), url: textOf(business?.url), image: textOf(business?.image), telephone: textOf(business?.telephone),
    postalCode: textOf(business?.address.postalCode), addressRegion: textOf(business?.address.addressRegion), addressLocality: textOf(business?.address.addressLocality),
    streetAddress: textOf(business?.address.streetAddress), latitude: textOf(business?.geo?.latitude), longitude: textOf(business?.geo?.longitude),
    hasMap: textOf(business?.hasMap), hours: business ? managedOpeningHoursText(business.openingHours) : "", priceRange: textOf(business?.priceRange),
    priceSummary: textOf(business?.priceSummary), access: textOf(business?.access), capacity: textOf(business?.maximumAttendeeCapacity) };
}

/** 正式名が空なら事業所を外す（undefined）。形の誤りは理由の文字列。 */
export function localBusinessFromDraft(draft: LocalBusinessDraft): ManagedLocalBusinessSeo | undefined | string {
  const value = (key: keyof LocalBusinessDraft) => draft[key].trim();
  if (!value("name")) return undefined;
  const openingHours = parseManagedOpeningHoursText(draft.hours);
  if (!openingHours) return "営業時間は「毎日 07:00-24:00」「月火水木金 10:00-19:00」のように1行に1件で書いてください。";
  const latitude = value("latitude"), longitude = value("longitude");
  if (!latitude !== !longitude) return "地図の位置は緯度と経度の両方を入れてください。";
  const capacity = value("capacity");
  return { name: value("name"), url: value("url"), image: value("image") || null, telephone: value("telephone") || null,
    address: { postalCode: value("postalCode"), addressRegion: value("addressRegion"), addressLocality: value("addressLocality"), streetAddress: value("streetAddress"), addressCountry: "JP" },
    geo: latitude ? { latitude: Number(latitude), longitude: Number(longitude) } : null, hasMap: value("hasMap") || null, openingHours,
    priceRange: value("priceRange") || null, priceSummary: value("priceSummary") || null, access: value("access") || null,
    maximumAttendeeCapacity: capacity ? Number(capacity) : null };
}

const fields: readonly { key: keyof LocalBusinessDraft; label: string; placeholder?: string; multiline?: boolean; max: number }[] = [
  { key: "name", label: "正式名（空なら事業所の情報を出しません）", max: 200 },
  { key: "url", label: "ウェブサイトの URL", placeholder: "https://example.com/", max: 2048 },
  { key: "image", label: "代表画像の URL", placeholder: "https://example.com/photo.jpg", max: 2048 },
  { key: "telephone", label: "電話番号", placeholder: "03-0000-0000", max: 30 },
  { key: "postalCode", label: "郵便番号", placeholder: "000-0000", max: 200 },
  { key: "addressRegion", label: "都道府県", max: 200 },
  { key: "addressLocality", label: "市区町村", max: 200 },
  { key: "streetAddress", label: "番地・建物", max: 200 },
  { key: "latitude", label: "緯度", placeholder: "35.0000", max: 30 },
  { key: "longitude", label: "経度", placeholder: "139.0000", max: 30 },
  { key: "hasMap", label: "地図の URL", placeholder: "https://maps.example/…", max: 2048 },
  { key: "hours", label: "営業時間（1行に1件。例「毎日 07:00-24:00」）", multiline: true, max: 500 },
  { key: "priceRange", label: "料金の表記（短く。例「¥700〜」）", max: 100 },
  { key: "priceSummary", label: "料金の概要（1文。llms.txt に出ます）", max: 300 },
  { key: "access", label: "アクセス（例「駅から徒歩2分」）", max: 200 },
  { key: "capacity", label: "最大収容人数", placeholder: "40", max: 6 }
];

export function LocalBusinessFields({ draft, change, disabled }: { draft: LocalBusinessDraft; change: (draft: LocalBusinessDraft) => void; disabled: boolean }) {
  return <details><summary>事業所の情報（構造化データ・llms.txt）</summary>
    <p className="studio-help">サイトに1件の事業所として、各言語のトップに LocalBusiness を出し、ほかのページはそれを参照します。llms.txt の「基本情報」にも使います。</p>
    {fields.map(({ key, label, placeholder, multiline, max }) => <label key={key}>{label}
      {multiline
        ? <textarea disabled={disabled} rows={3} maxLength={max} spellCheck={false} value={draft[key]} onChange={(event) => change({ ...draft, [key]: event.target.value })} />
        : <input disabled={disabled} type="text" maxLength={max} autoComplete="off" spellCheck={false} value={draft[key]} {...(placeholder ? { placeholder } : {})}
          onChange={(event) => change({ ...draft, [key]: event.target.value })} />}
    </label>)}
  </details>;
}
