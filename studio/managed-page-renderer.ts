import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EditorPageRenderer } from "../src/editor-renderer.js";
import { resolvePageStyles, type SiteStyles } from "../src/site-styles.js";
import type { BlockRegistry, PageRendererProps } from "../src/react.js";
import type { PageDocument } from "../src/types.js";

type ManagedPageFrameRendererInput = {
  readonly document: PageDocument;
  readonly blocks: BlockRegistry;
  readonly siteStyles: SiteStyles;
} & Pick<PageRendererProps, "assets" | "blankEmbeds" | "imageHints">;

/** Renders an already validated page and frame without sending generated nodes through the public parser again. */
export function renderManagedPageFrameToHtml(input: ManagedPageFrameRendererInput): string {
  return renderToStaticMarkup(createElement(EditorPageRenderer, {
    document: resolvePageStyles(input.document, input.siteStyles),
    blocks: input.blocks,
    siteStyles: input.siteStyles,
    ...(input.assets === undefined ? {} : { assets: input.assets }),
    ...(input.blankEmbeds === undefined ? {} : { blankEmbeds: input.blankEmbeds }),
    ...(input.imageHints === undefined ? {} : { imageHints: input.imageHints })
  }));
}
