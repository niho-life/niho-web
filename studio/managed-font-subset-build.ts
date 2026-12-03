// 公開の後ろで、和文の書体をサイトで使う字だけのサブセットに作り直す（#491）。
// 公開中の manifest の各ページの字の記録（<HTML の sha256>.font-text-v1.json）を合わせ、サブセットに無い字があれば作り直す。
// 同時は1本（D1 の lease）。失敗しても公開は変わらず、分割版が字を補う。同じ字の組で失敗したら、字が変わるまで作り直さない。
import type { CmsStore } from "./managed-cms-store.js";
import { loadPublishedSiteManifest } from "./published-site-manifest.js";
import { managedFontSubsetKey, managedFontTextKey, type ManagedFontText } from "./managed-public-fonts.js";
import { readManagedSiteStyles, siteStylesForPublication } from "./managed-site-styles.js";
import { siteFontFaceCss } from "../src/site-fonts.js";
import type { SiteFontFace } from "../src/types.js";

/** 書体を指定した字だけの WOFF2 にする関数（managed-font-subset.ts の subsetFontToWoff2）。Worker の入口だけが登録する。 */
export type FontSubsetter = (source: Uint8Array, codepoints: Iterable<number>) => Promise<{ readonly woff2: Uint8Array; readonly codepoints: readonly number[] }>;
let subsetter: FontSubsetter | undefined;
/** WASM を同梱する Worker の入口（worker-entry.ts）が登録する。登録が無ければ作り直さない（テストの bundle など）。 */
export function registerFontSubsetter(value: FontSubsetter | undefined): void { subsetter = value; }

export type FontSubsetRebuild = "skipped" | "unchanged" | "busy" | "built" | "failed";

/** いつも入れる字: ASCII、和文の約物・かな、全角の英数・記号。記事ごとの作り直しを減らす（数百字で小さい）。 */
const BASELINE: readonly (readonly [number, number])[] = [[0x20, 0x7e], [0x3000, 0x30ff], [0xff01, 0xff5e]];
const LEASE_SECONDS = 600;
const MAX_SOURCE_BYTES = 40 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;
/** 作り直しの処理の版。処理を直したら上げ、前の版で失敗した組も、配備の後の公開でもう一度作る。 */
const REBUILD_VERSION = 2;

async function sha256Hex(bytes: Uint8Array | string): Promise<string> {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : new Uint8Array(bytes);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** code point の昇順の列を、CSS の unicode-range にする（続く字は範囲にまとめる）。 */
export function unicodeRangeOf(codepoints: readonly number[]): string {
  const parts: string[] = [];
  const hex = (code: number) => code.toString(16).toUpperCase();
  for (let index = 0; index < codepoints.length;) {
    const start = codepoints[index]!;
    let end = start;
    while (index + 1 < codepoints.length && codepoints[index + 1] === end + 1) end = codepoints[++index]!;
    parts.push(start === end ? `U+${hex(start)}` : `U+${hex(start)}-${hex(end)}`);
    index++;
  }
  return parts.join(",");
}

type SubsetRow = { family: string; source_sha256: string; digest: string; chars: string; css: string };

type RebuildOptions = { readonly fetch?: typeof fetch; readonly now?: () => number };
const MAX_ROUNDS = 3;

async function publishedManifestKey(store: CmsStore, siteId: string): Promise<string | null> {
  const state = await store.db.prepare("SELECT manifest_key FROM managed_site_publication_state WHERE site_id = ?1 LIMIT 1")
    .bind(siteId).first<{ manifest_key: string | null }>();
  return state?.manifest_key ?? null;
}

/**
 * 公開中の Site の和文のサブセットを、必要なら作り直す。公開の commit の後に呼ぶ（応答は待たせない）。
 * サブセットを作る面（fonts の subsetFrom）が無くなった family の行は外す。
 * 作り直している間に次の公開が成立すると、その公開の処理は lease を取れずに抜けるので、lease を持つ側が終わった後に
 * 公開版を読み直し、変わっていればやり直す（最大3回）。
 */
export async function rebuildManagedFontSubsets(store: CmsStore, siteId: string, options: RebuildOptions = {}): Promise<FontSubsetRebuild> {
  if (!subsetter) return "skipped";
  let manifestKey = await publishedManifestKey(store, siteId), result: FontSubsetRebuild = "skipped";
  for (let round = 0; round < MAX_ROUNDS; round++) {
    result = await rebuildOnce(store, siteId, manifestKey, options);
    if (result === "busy" || result === "skipped") return result;
    const latest = await publishedManifestKey(store, siteId);
    if (latest === manifestKey) return result;
    manifestKey = latest;
  }
  return result;
}

async function rebuildOnce(store: CmsStore, siteId: string, manifestKey: string | null, options: RebuildOptions): Promise<FontSubsetRebuild> {
  const subset = subsetter;
  if (!subset) return "skipped";
  const now = Math.floor((options.now ?? Date.now)() / 1000);
  const manifest = await loadPublishedSiteManifest(store.bucket, siteId, manifestKey);
  if (!manifest) return "skipped";
  const snapshot = await readManagedSiteStyles(store, siteId);
  const styles = (await siteStylesForPublication(store, siteId, snapshot.published, manifest.siteStylesVersion ?? snapshot.published.version)).styles;
  const faces = new Map((styles.fonts ?? []).filter((face) => face.subsetFrom).map((face) => [face.family.toLowerCase(), face]));
  const rows = await store.db.prepare("SELECT family, source_sha256, digest, chars, css FROM managed_font_subsets WHERE site_id = ?1")
    .bind(siteId).all<SubsetRow>();
  if (!rows.success) throw new Error("font subset lookup failed");
  const current = new Map((rows.results ?? []).map((row) => [row.family.toLowerCase(), row]));
  const removed = [...current.keys()].filter((family) => !faces.has(family));

  // 公開中の各ページの字の記録を合わせる。記録の無いページ（記録を始める前に公開した HTML）は数えない（分割版が補う）。
  const used = new Map<string, Set<number>>();
  if (faces.size) {
    const keys = [...new Set(manifest.routes.map((route) => managedFontTextKey(route.artifactKey)))];
    for (let index = 0; index < keys.length; index += 16) {
      await Promise.all(keys.slice(index, index + 16).map(async (key) => {
        const object = await store.bucket.get(key);
        if (!object) return;
        const text = await object.json<ManagedFontText>().catch(() => null);
        for (const [family, chars] of Object.entries(text?.families ?? {})) {
          if (!faces.has(family) || typeof chars !== "string") continue;
          let set = used.get(family);
          if (!set) used.set(family, set = new Set());
          for (const char of chars) set.add(char.codePointAt(0)!);
        }
      }));
    }
  }
  const wanted = new Map<string, number[]>();
  for (const family of faces.keys()) {
    const set = new Set(used.get(family) ?? []);
    for (const [start, end] of BASELINE) for (let code = start; code <= end; code++) set.add(code);
    wanted.set(family, [...set].sort((a, b) => a - b));
  }
  // 作り直す family: 行が無い、元の書体・descriptor が変わった、前回求めた字（行の chars）に無い字がある。
  const stale = [...faces].filter(([family, face]) => {
    const row = current.get(family);
    if (!row || row.source_sha256 !== face.subsetFrom!.sha256 || !row.css.startsWith(descriptorCss(face))) return true;
    const requested = new Set([...row.chars].map((char) => char.codePointAt(0)!));
    return wanted.get(family)!.some((code) => !requested.has(code));
  });
  if (!stale.length && !removed.length) return "unchanged";

  // 失敗の記録は、取得できるかを左右する設定（URL・許可 origin）も含めて見分ける。直せば作り直す。
  const allowed = [...new Set(manifest.publicPolicy?.resourceOrigins ?? [])].sort();
  const failedKey = await sha256Hex(JSON.stringify([REBUILD_VERSION, allowed, stale.map(([family, face]) => [family, face.subsetFrom!.url, face.subsetFrom!.sha256,
    face.weight ?? null, face.style ?? null, face.display ?? null, wanted.get(family)])]));
  const [lease] = await store.db.batch([store.db.prepare(`INSERT INTO managed_font_subset_builds (site_id, lease_until, updated_at) VALUES (?1, ?2, ?3)
    ON CONFLICT(site_id) DO UPDATE SET lease_until = excluded.lease_until, updated_at = excluded.updated_at
    WHERE managed_font_subset_builds.lease_until <= ?3 AND managed_font_subset_builds.failed_key IS NOT ?4`)
    .bind(siteId, now + LEASE_SECONDS, now, failedKey)]);
  if (!lease?.meta?.changes) {
    const build = await store.db.prepare("SELECT lease_until, failed_key FROM managed_font_subset_builds WHERE site_id = ?1").bind(siteId)
      .first<{ lease_until: number; failed_key: string | null }>();
    return build?.failed_key === failedKey ? "failed" : "busy";
  }
  try {
    const statements = removed.map((family) => store.db.prepare("DELETE FROM managed_font_subsets WHERE site_id = ?1 AND lower(family) = ?2").bind(siteId, family));
    for (const [family, face] of stale) {
      const source = await fetchSource(face, new Set(allowed), options.fetch ?? fetch);
      const built = await subset(source, wanted.get(family)!);
      const digest = await sha256Hex(built.woff2);
      await store.bucket.put(managedFontSubsetKey(siteId, digest), built.woff2.slice().buffer, { onlyIf: new Headers({ "If-None-Match": "*" }) });
      const { subsetFrom: _subsetFrom, ...descriptors } = face;
      const css = siteFontFaceCss({ ...descriptors, unicodeRange: unicodeRangeOf(built.codepoints), sources: [{ url: `fonts/${digest}.woff2`, format: "woff2" }] });
      // chars は、作ったときに求めた字（元の書体に無い字も含む）。次の公開で同じ字なら作り直さない。
      statements.push(store.db.prepare(`INSERT INTO managed_font_subsets (site_id, family, source_sha256, digest, chars, css, built_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        ON CONFLICT(site_id, family) DO UPDATE SET source_sha256 = excluded.source_sha256, digest = excluded.digest, chars = excluded.chars, css = excluded.css, built_at = excluded.built_at`)
        .bind(siteId, face.family, face.subsetFrom!.sha256, digest, String.fromCodePoint(...wanted.get(family)!), css, now));
    }
    statements.push(store.db.prepare(`UPDATE managed_font_subset_builds SET lease_until = 0, failed_key = NULL, last_error = NULL, last_error_at = NULL, updated_at = ?2
      WHERE site_id = ?1`).bind(siteId, now));
    await store.db.batch(statements);
    return "built";
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500) || "unknown";
    await store.db.batch([store.db.prepare(`UPDATE managed_font_subset_builds SET lease_until = 0, failed_key = ?2, last_error = ?3, last_error_at = ?4, updated_at = ?4
      WHERE site_id = ?1`).bind(siteId, failedKey, message, now)]);
    console.error("NIHO font subset rebuild failed", siteId, message);
    return "failed";
  }
}

/** 面の descriptor の部分（`@font-face{font-family:…;font-display:…;`）。weight・style・display が変わったら作り直す。 */
function descriptorCss(face: SiteFontFace): string {
  const { subsetFrom: _subsetFrom, unicodeRange: _unicodeRange, ...descriptors } = face;
  const css = siteFontFaceCss({ ...descriptors, sources: [] });
  return css.slice(0, css.indexOf("src:"));
}

async function fetchSource(face: SiteFontFace, allowed: ReadonlySet<string>, fetcher: typeof fetch): Promise<Uint8Array> {
  const { url, sha256 } = face.subsetFrom!;
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !allowed.has(parsed.origin)) throw new Error(`元の書体の origin が公開設定で許可されていません: ${parsed.origin}`);
  // Workers の fetch は redirect: "error" を使えない（compatibility flag が要る）。manual で受け、転送は失敗にする。
  const response = await fetcher(parsed.href, { redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (response.type === "opaqueredirect" || response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new Error(`元の書体の URL が転送されました: ${response.status}`);
  }
  if (!response.ok) throw new Error(`元の書体を読めません: ${response.status}`);
  // 上限を超える応答は、全部を読む前に止める（Worker のメモリを使い切らない）。
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_SOURCE_BYTES || !response.body) { await response.body?.cancel(); throw new Error("元の書体の大きさが範囲外です"); }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_SOURCE_BYTES) { await reader.cancel(); throw new Error("元の書体の大きさが範囲外です"); }
    chunks.push(value);
  }
  if (!length) throw new Error("元の書体の大きさが範囲外です");
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  if (await sha256Hex(bytes) !== sha256) throw new Error("元の書体の sha256 が設定と違います");
  return bytes;
}
