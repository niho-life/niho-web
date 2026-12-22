import { siteFontFaceCss } from "../src/site-fonts.js";
import type { SiteStyles } from "../src/site-styles.js";
import type { PageDocument, PageNode, StyleValue, TextStyle } from "../src/types.js";

// CSP の source expression にそのまま書ける path（区切り文字・空白・引用符を含まない）。
const CSP_PATH = /^\/[A-Za-z0-9._~!$&()*+=:@%/-]*$/u;

/** 許可済み origin の HTTPS URL を、CSP の font-src に書くディレクトリ（末尾 "/"）にする。許可外は null。query は CSP の照合に関係しないので保つ。 */
function allowedFontDirectory(value: string, allowedOrigins: readonly string[]): string | null {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || !allowedOrigins.includes(url.origin)) return null;
  const directory = url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1);
  return CSP_PATH.test(directory) ? `${url.origin}${directory}` : null;
}

/** ページ（枠を含む）が参照する書体の family（小文字）。公開は、この family ごとの書体の定義を route の入力として記録する。 */
export function usedFontFamilies(document: PageDocument, siteStyles: SiteStyles | undefined): Set<string> {
  const families = new Set<string>();
  const visitedTextStyles = new Set<string>();
  const collectFamily = (value: StyleValue | undefined) => {
    const family = typeof value === "object" ? (document.tokens[value.token] ?? siteStyles?.tokens?.[value.token])?.value : value;
    if (typeof family !== "string") return;
    for (const name of family.split(",")) families.add(name.trim().toLowerCase());
  };
  const collectStyle = (style: { base?: TextStyle["base"]; responsive?: TextStyle["responsive"] } | undefined) => {
    collectFamily(style?.base?.fontFamily);
    for (const { declarations } of style?.responsive ?? []) collectFamily(declarations.fontFamily);
  };
  const visit = (nodes: readonly PageNode[]) => {
    for (const node of nodes) {
      if (node.type === "text") continue;
      collectStyle(node.style);
      const name = node.style?.textStyle;
      if (name && !visitedTextStyles.has(name)) {
        visitedTextStyles.add(name);
        collectStyle(document.textStyles?.[name] ?? siteStyles?.textStyles?.[name]);
      }
      if (node.type === "element") visit(node.children);
    }
  };
  visit(document.body);
  return families;
}

export type ManagedFontStylesheet = {
  /** 外部の書体 CSS の sha256（配信 path と保存 key）。外部に出す定義が無ければ null。 */
  readonly digest: string | null;
  /** 外部の書体 CSS。描画を止めないよう、ページの末尾で読む。 */
  readonly css: string;
  /** font-display:block の定義（アイコンなど）。family ごとの @font-face。代替書体で字が見えないよう head に書く。 */
  readonly inline: ReadonlyMap<string, string>;
  /** 外部 CSS に定義を持つ、小文字の family 名。同じ family に block と swap の定義が混ざることもある。 */
  readonly external: ReadonlySet<string>;
  /** 小文字の family 名ごとの、font-src に許可するディレクトリ（末尾 "/"）。 */
  readonly families: ReadonlyMap<string, readonly string[]>;
  /** サイトで使う字だけのサブセットを作る（subsetFrom を持つ）、小文字の family 名。サブセットは同じ origin から外部 CSS で読む。 */
  readonly subsets: ReadonlySet<string>;
};

/** 公開 Worker が返す、版付きの書体 CSS の path（公開 prefix の下）。前に公開した HTML が指すので残す。 */
export const MANAGED_FONT_STYLESHEET_PATH = /^\/_niho\/fonts-([0-9a-f]{64})\.css$/u;
export const managedFontStylesheetPath = (digest: string) => `/_niho/fonts-${digest}.css`;
/** 公開中の書体 CSS の、版の無い path。公開 Worker は manifest の fontStylesheet が指す CSS を返す。 */
export const MANAGED_CURRENT_FONT_STYLESHEET_PATH = "/_niho/fonts.css";
export const managedFontStylesheetKey = (siteId: string, digest: string) => `managed-sites/${siteId}/artifacts/${digest}.css`;
/** 作ったサブセットの WOFF2。公開 prefix の下の `/_niho/fonts/<sha256>.woff2`（書体 CSS からの相対 URL `fonts/<sha256>.woff2`）。 */
export const MANAGED_FONT_SUBSET_PATH = /^\/_niho\/fonts\/([0-9a-f]{64})\.woff2$/u;
export const managedFontSubsetKey = (siteId: string, digest: string) => `managed-sites/${siteId}/artifacts/${digest}.woff2`;
export type ManagedFontSubsetFace = { readonly family: string; readonly digest: string; readonly css: string };

/** 作ったサブセットの面（D1 の managed_font_subsets の行）を確かめる。形が違う行は使わない（分割版が字を補う）。 */
export function validManagedFontSubsetFace(face: { readonly family?: unknown; readonly digest?: unknown; readonly css?: unknown }): face is ManagedFontSubsetFace {
  const { family, digest, css } = face;
  return typeof family === "string" && !!family && family.length <= 80 && typeof digest === "string" && /^[0-9a-f]{64}$/u.test(digest)
    && typeof css === "string" && css.length <= 200_000 && css.startsWith("@font-face{") && css.endsWith(`src:url("fonts/${digest}.woff2") format("woff2");}`)
    && !/[<\u0000-\u001f]/u.test(css);
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const stylesheets = new WeakMap<readonly unknown[], Map<string, Promise<ManagedFontStylesheet | null>>>();
/**
 * Site の fonts のうち、公開設定で許可した origin の HTTPS URL を持つ定義を、サイト共通の1つの CSS にする。
 * ページの HTML には書かず、版付きの外部 CSS としてページ間で cache させる。定義が無ければ null。
 */
export function managedFontStylesheet(siteStyles: SiteStyles | undefined, allowedOrigins: readonly string[]): Promise<ManagedFontStylesheet | null> {
  const faces = siteStyles?.fonts;
  if (!faces?.length) return Promise.resolve(null);
  const key = allowedOrigins.join(" ");
  let byOrigins = stylesheets.get(faces);
  if (!byOrigins) stylesheets.set(faces, byOrigins = new Map());
  let result = byOrigins.get(key);
  if (!result) {
    result = (async () => {
      const rules: string[] = [], inline = new Map<string, string>(), external = new Set<string>(), families = new Map<string, Set<string>>();
      const subsets = new Set<string>();
      for (const face of faces) {
        // サブセットの面は公開の後ろで作り、公開 Worker が CSS の後ろに足す。
        if (face.subsetFrom) { subsets.add(face.family.toLowerCase()); continue; }
        const directories = new Set<string>();
        const sources = face.sources.filter((source) => {
          const directory = allowedFontDirectory(source.url, allowedOrigins);
          if (directory) directories.add(directory);
          return !!directory;
        });
        if (!sources.length) continue;
        const family = face.family.toLowerCase(), rule = siteFontFaceCss({ ...face, sources });
        if (face.display === "block") inline.set(family, (inline.get(family) ?? "") + rule);
        else { rules.push(rule); external.add(family); }
        families.set(family, new Set([...(families.get(family) ?? []), ...directories]));
      }
      if (!families.size && !subsets.size) return null;
      const css = rules.join("\n");
      return { digest: rules.length ? await sha256Hex(css) : null, css, inline, external,
        families: new Map([...families].map(([family, directories]) => [family, [...directories]])), subsets };
    })();
    byOrigins.set(key, result);
  }
  return result;
}

/**
 * ページ（枠を含む）が参照する書体の、font-src に許可するディレクトリ、head に書く block の定義、外部 CSS を読むか。
 * CSS はサイト共通でも、CSP はページが使う family の分だけを開ける。
 */
export function managedFontsForPage(document: PageDocument, siteStyles: SiteStyles | undefined, stylesheet: ManagedFontStylesheet): { sources: string[]; inlineCss: string; external: boolean } {
  const sources = new Set<string>();
  let inlineCss = "", external = false;
  for (const family of usedFontFamilies(document, siteStyles)) {
    // サブセットは同じ origin の外部 CSS が足す。作る前や失敗したときは、同じ family の分割版が字を補う。
    if (stylesheet.subsets.has(family)) { sources.add("'self'"); external = true; }
    const directories = stylesheet.families.get(family);
    if (!directories) continue;
    for (const source of directories) sources.add(source);
    inlineCss += stylesheet.inline.get(family) ?? "";
    if (stylesheet.external.has(family)) external = true;
  }
  return { sources: [...sources], inlineCss, external };
}

/** 公開物の横に置く、family ごとに描く字の記録の版。集め方を変えたら上げる。 */
export const MANAGED_FONT_TEXT_VERSION = 1;
export type ManagedFontText = { readonly v: typeof MANAGED_FONT_TEXT_VERSION; readonly families: Readonly<Record<string, string>> };
/** 集め方の版をキーに含め、版を上げたら HTML が同じでも新しい記録を書く。 */
export const managedFontTextKey = (htmlArtifactKey: string) => htmlArtifactKey.replace(/\.html$/u, `.font-text-v${MANAGED_FONT_TEXT_VERSION}.json`);
/** 子ではなく属性で画面に出る字（入力欄の placeholder・value、option の label、読めない画像の alt）。 */
const DISPLAYED_ATTRIBUTES = ["placeholder", "value", "label", "alt"] as const;

/**
 * ページ（枠を含む、解決後の文書）で、サイトの fonts に定義した family ごとに描く字を集める（和文のサブセットを作る材料）。
 * family は親から継承し、ノードと文字スタイルの base に書体があれば継承を切る。幅ごとの書体はすべて数え、
 * family の並び（`Nunito, KS Maru L`）に含まれる family にも数える（多めに入れる側）。部品の props の文字列と、
 * 画面に出る属性（placeholder・value・label・alt）の字も入れる。
 * 返り値は、小文字の family 名 → 字（code point 順、重複なし）。字が無い family は入れない。
 */
export function managedFontText(document: PageDocument, siteStyles: SiteStyles | undefined): ManagedFontText | null {
  const defined = new Set((siteStyles?.fonts ?? []).map(({ family }) => family.toLowerCase()));
  if (!defined.size) return null;
  // 字の重複は最後にまとめて除く。1字ずつ足すと、長い本文のある route で時間がかかる。
  const texts = new Map<string, string[]>();
  const names = (values: readonly (StyleValue | undefined)[]) => values.flatMap((value) => {
    const family = typeof value === "object" ? (document.tokens[value.token] ?? siteStyles?.tokens?.[value.token])?.value : value;
    return typeof family === "string" ? family.split(",").map((name) => name.trim().toLowerCase()).filter((name) => defined.has(name)) : [];
  });
  const responsive = (style: { responsive?: TextStyle["responsive"] } | undefined) => (style?.responsive ?? []).map(({ declarations }) => declarations.fontFamily);
  const add = (families: ReadonlySet<string>, text: string) => {
    for (const family of families) {
      const parts = texts.get(family);
      if (parts) parts.push(text); else texts.set(family, [text]);
    }
  };
  const strings = (value: unknown): string[] => typeof value === "string" ? [value]
    : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
  const visit = (nodes: readonly PageNode[], inherited: ReadonlySet<string>) => {
    for (const node of nodes) {
      if (node.type === "text") { add(inherited, node.text); continue; }
      const style = node.style, textStyle = style?.textStyle ? document.textStyles?.[style.textStyle] ?? siteStyles?.textStyles?.[style.textStyle] : undefined;
      // CSS は文字スタイル → ノードの順に出るので、ノードの base はどの幅でも文字スタイルに勝つ。
      const base = style?.base?.fontFamily !== undefined ? [style.base.fontFamily]
        : textStyle?.base?.fontFamily !== undefined ? [textStyle.base.fontFamily, ...responsive(textStyle)] : undefined;
      const own = new Set([...(base ? names(base) : [...inherited, ...names(responsive(textStyle))]), ...names(responsive(style))]);
      if (node.type === "element") {
        for (const name of DISPLAYED_ATTRIBUTES) { const value = node.attrs?.[name]; if (typeof value === "string") add(own, value); }
        visit(node.children, own);
      }
      else add(own, strings(node.props).join(""));
    }
  };
  visit(document.body, new Set());
  if (!texts.size) return null;
  const families: Record<string, string> = {};
  for (const [family, parts] of [...texts].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const codes = new Set<number>();
    for (const part of parts) for (let index = 0; index < part.length; index++) {
      const code = part.codePointAt(index)!;
      if (code > 0xffff) index++;
      if (code >= 0x20) codes.add(code);
    }
    families[family] = [...codes].sort((a, b) => a - b).map((code) => String.fromCodePoint(code)).join("");
  }
  return { v: MANAGED_FONT_TEXT_VERSION, families };
}
