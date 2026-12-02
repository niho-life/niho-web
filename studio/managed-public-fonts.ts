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

function usedFontFamilies(document: PageDocument, siteStyles: SiteStyles | undefined): Set<string> {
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
};

/** 公開 Worker が返す、版付きの書体 CSS の path（公開 prefix の下）。 */
export const MANAGED_FONT_STYLESHEET_PATH = /^\/_niho\/fonts-([0-9a-f]{64})\.css$/u;
export const managedFontStylesheetPath = (digest: string) => `/_niho/fonts-${digest}.css`;
export const managedFontStylesheetKey = (siteId: string, digest: string) => `managed-sites/${siteId}/artifacts/${digest}.css`;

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
      for (const face of faces) {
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
      if (!families.size) return null;
      const css = rules.join("\n");
      return { digest: rules.length ? await sha256Hex(css) : null, css, inline, external,
        families: new Map([...families].map(([family, directories]) => [family, [...directories]])) };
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
    const directories = stylesheet.families.get(family);
    if (!directories) continue;
    for (const source of directories) sources.add(source);
    inlineCss += stylesheet.inline.get(family) ?? "";
    if (stylesheet.external.has(family)) external = true;
  }
  return { sources: [...sources], inlineCss, external };
}
