import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EditorPageRenderer } from "./editor-renderer.js";
import { resolvePageStyles, type SiteStyles } from "./site-styles.js";
import type { BlockRegistry, PageRendererProps } from "./react.js";
import type { PageDocument } from "./types.js";

export type ManagedPageBodyOptions = {
  readonly blocks: BlockRegistry;
  readonly siteStyles?: SiteStyles | undefined;
} & Pick<PageRendererProps, "assets" | "blankEmbeds" | "imageHints">;

/**
 * Studio 内サイトの公開ページと `niho-edit check --html` の本文（scoped style と本文）。編集画面のキャンバスと同じ描画器で描く。
 * 枠は呼び出し元が合成済み（枠の有無で描画器を変えない）。文書は呼び出し元が描画の前に一度だけ検証し、ここでは読み直さない。
 */
export function renderManagedPageBody(document: PageDocument, options: ManagedPageBodyOptions): string {
  return renderToStaticMarkup(createElement(EditorPageRenderer, {
    document: resolvePageStyles(document, options.siteStyles),
    blocks: options.blocks,
    ...(options.assets === undefined ? {} : { assets: options.assets }),
    ...(options.blankEmbeds === undefined ? {} : { blankEmbeds: options.blankEmbeds }),
    ...(options.imageHints === undefined ? {} : { imageHints: options.imageHints })
  }));
}
