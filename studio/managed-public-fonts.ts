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

/**
 * Site の fonts のうち、ページ（枠を含む）が使う family の定義だけを @font-face にする。
 * URL は公開設定で許可した origin の HTTPS に限り、font-src にはそのディレクトリだけを許可する。
 */
export function managedPublicFonts(document: PageDocument, siteStyles: SiteStyles | undefined, allowedOrigins: readonly string[]): { css: string; sources: string[] } {
  const faces = siteStyles?.fonts ?? [];
  if (!faces.length) return { css: "", sources: [] };
  const families = usedFontFamilies(document, siteStyles);
  const rules: string[] = [], directories = new Set<string>();
  for (const face of faces) {
    if (!families.has(face.family.toLowerCase())) continue;
    const sources = face.sources.flatMap((source) => {
      const directory = allowedFontDirectory(source.url, allowedOrigins);
      if (!directory) return [];
      directories.add(directory);
      return [source];
    });
    if (sources.length) rules.push(siteFontFaceCss({ ...face, sources }));
  }
  return { css: rules.join(""), sources: [...directories] };
}
