import type { SiteStyles } from "../src/site-styles.js";
import type { PageDocument, PageNode, StyleValue, TextStyle } from "../src/types.js";
import { KAMAKURA_MEDIA_ORIGIN } from "./kamakura-cms-contract.js";

// 移行元のアイコンを既存の版付き素材で描く。ページが外部フォントの URL を指定することはできない。
const ICON_FONT_FACES = [
  { family: "Material Icons", weight: 400, file: "8265f64786397d6b-material-icons-latin-400-normal.woff2" },
  { family: "Font Awesome 6 Brands", weight: 400, file: "d7236a19bf23cbb2-fa-brands-400.woff2" },
  { family: "Font Awesome 6 Free", weight: 900, file: "aa75998623a391e6-fa-solid-900.woff2" }
] as const;

export function managedPublicIconFonts(document: PageDocument, siteStyles?: SiteStyles): { css: string; sources: string[] } {
  const families = new Set<string>();
  const visitedTextStyles = new Set<string>();
  const collectFamily = (value: StyleValue | undefined) => {
    const family = typeof value === "object" ? (document.tokens[value.token] ?? siteStyles?.tokens?.[value.token])?.value : value;
    if (typeof family === "string") for (const name of family.split(",")) families.add(name.trim().toLowerCase());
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

  const sources: string[] = [], rules: string[] = [];
  for (const { family, weight, file } of ICON_FONT_FACES) {
    if (!families.has(family.toLowerCase())) continue;
    const url = `${KAMAKURA_MEDIA_ORIGIN}/niho-web/fonts/v1/${file}`;
    sources.push(url);
    rules.push(`@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:block;src:url("${url}") format("woff2");}`);
  }
  return { css: rules.join(""), sources };
}
