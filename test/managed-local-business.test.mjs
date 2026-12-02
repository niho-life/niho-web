import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyManagedSiteSeoSettings, managedOpeningHoursText, parseManagedOpeningHoursText, parseManagedSiteSeoSettings } from "../dist/managed-seo-settings.js";

// サイトに1件の事業所（架空の値）。API・CLI・GUI が同じ検査を通る。
const business = { name: "架空のシェアリビング", url: "https://example.test/", image: null, telephone: "+81 0-0000-0000",
  address: { postalCode: "000-0000", addressRegion: "架空県", addressLocality: "架空市", streetAddress: "架空町1-2-3 2F", addressCountry: "JP" },
  geo: { latitude: 35.3, longitude: 139.5 }, hasMap: null, openingHours: [{ days: ["Sunday", "Monday"], opens: "07:00", closes: "24:00" }],
  priceRange: "¥700〜", priceSummary: "1時間700円", access: "駅から徒歩2分", maximumAttendeeCapacity: 40 };
const settings = (localBusiness) => ({ ...emptyManagedSiteSeoSettings(), ...(localBusiness === undefined ? {} : { localBusiness }) });

test("the site business is optional and strictly checked", () => {
  assert.equal("localBusiness" in parseManagedSiteSeoSettings(settings()), false, "existing settings stay as they are");
  const parsed = parseManagedSiteSeoSettings(settings(business)).localBusiness;
  assert.deepEqual(parsed.openingHours, [{ days: ["Monday", "Sunday"], opens: "07:00", closes: "24:00" }], "days are kept in week order");
  for (const [why, bad] of [
    ["unknown key", { ...business, email: "x@example.test" }], ["missing key", (({ access: _access, ...rest }) => rest)(business)],
    ["http url", { ...business, url: "http://example.test/" }], ["unsafe map", { ...business, hasMap: "javascript:alert(1)" }],
    ["telephone text", { ...business, telephone: "call us" }], ["latitude range", { ...business, geo: { latitude: 91, longitude: 0 } }],
    ["country", { ...business, address: { ...business.address, addressCountry: "Japan" } }], ["empty street", { ...business, address: { ...business.address, streetAddress: "" } }],
    ["day", { ...business, openingHours: [{ days: ["Funday"], opens: "07:00", closes: "24:00" }] }], ["opens at 24:00", { ...business, openingHours: [{ days: ["Monday"], opens: "24:00", closes: "24:00" }] }],
    ["time", { ...business, openingHours: [{ days: ["Monday"], opens: "7:00", closes: "24:00" }] }], ["too many rows", { ...business, openingHours: Array.from({ length: 8 }, () => business.openingHours[0]) }],
    ["capacity", { ...business, maximumAttendeeCapacity: 0 }], ["price summary length", { ...business, priceSummary: "x".repeat(301) }]
  ]) assert.equal(parseManagedSiteSeoSettings(settings(bad)), null, why);
});

test("saved settings and manifest copies read the business with keys a later version adds ignored", () => {
  const later = { ...business, email: "x@example.test", address: { ...business.address, floor: "2F" }, geo: { ...business.geo, elevation: 10 },
    openingHours: [{ ...business.openingHours[0], note: "祝日も" }] };
  assert.equal(parseManagedSiteSeoSettings(settings(later)), null, "a save request is still checked key for key");
  assert.deepEqual(parseManagedSiteSeoSettings(settings(later), { ignoreUnknownKeys: true }).localBusiness, parseManagedSiteSeoSettings(settings(business)).localBusiness);
  assert.equal(parseManagedSiteSeoSettings(settings({ ...later, url: "http://example.test/" }), { ignoreUnknownKeys: true }), null, "known keys keep the same check");
});

test("opening hours round-trip through the one-line-per-row text the settings screen uses", () => {
  const every = { days: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"], opens: "07:00", closes: "24:00" };
  const weekdays = { days: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"], opens: "10:00", closes: "19:00" };
  assert.equal(managedOpeningHoursText([every, weekdays]), "毎日 07:00-24:00\n月火水木金 10:00-19:00");
  assert.deepEqual(parseManagedOpeningHoursText("毎日 07:00-24:00\n\n 月火水木金 10:00〜19:00 "), [every, weekdays]);
  assert.deepEqual(parseManagedOpeningHoursText(""), []);
  for (const bad of ["毎日 7時-24時", "月月 10:00-19:00", "平日 10:00-19:00"]) assert.equal(parseManagedOpeningHoursText(bad), null, bad);
});
