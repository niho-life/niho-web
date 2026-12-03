import type { PageDocument, PageNode } from "../src/core.js";

export type ManagedPreviewUrlRewrite = {
  /** 現在の独自ドメインと共有配信 URL。長い path prefix から照合する。 */
  readonly siteBases: readonly string[];
  /** プレビューの route prefix。 */
  readonly previewPrefix: string;
  /** 画像・動画は公開時と同じ配信先から読む。 */
  readonly resourceBase: string;
};

type ParsedBase = { readonly origin: string; readonly prefix: string };

function bases(input: ManagedPreviewUrlRewrite): ParsedBase[] {
  return input.siteBases.flatMap((value): ParsedBase[] => {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return [];
      return [{ origin: url.origin, prefix: url.pathname.replace(/\/+$/u, "") }];
    } catch { return []; }
  }).sort((first, second) => second.prefix.length - first.prefix.length);
}

function sitePath(value: string, input: ManagedPreviewUrlRewrite): { readonly path: string; readonly suffix: string } | null {
  if (/^(?:mailto:|tel:|#)/iu.test(value) || value.startsWith("//")) return null;
  const known = bases(input);
  if (value.startsWith("/")) {
    let parsed: URL;
    try { parsed = new URL(value, "https://preview.invalid"); } catch { return null; }
    const matched = known.find(({ prefix }) => prefix && (parsed.pathname === prefix || parsed.pathname.startsWith(prefix + "/")));
    const path = matched ? parsed.pathname.slice(matched.prefix.length) || "/" : parsed.pathname;
    return { path, suffix: parsed.search + parsed.hash };
  }
  let parsed: URL;
  try { parsed = new URL(value); } catch { return null; }
  const matched = known.find(({ origin, prefix }) => parsed.origin === origin
    && (!prefix || parsed.pathname === prefix || parsed.pathname.startsWith(prefix + "/")));
  if (!matched) return null;
  return { path: parsed.pathname.slice(matched.prefix.length) || "/", suffix: parsed.search + parsed.hash };
}

/** 同じ Site の移動だけを候補プレビューへ向け、外部・mailto・tel・hash は保つ。 */
export function managedPreviewHref(value: string, input: ManagedPreviewUrlRewrite): string {
  const resolved = sitePath(value, input);
  return resolved ? input.previewPrefix.replace(/\/+$/u, "") + resolved.path + resolved.suffix : value;
}

/** 画像・動画は候補 HTML へ埋めず、本番と同じ公開先から読む。 */
export function managedPreviewResource(value: string, input: ManagedPreviewUrlRewrite): string {
  const resolved = sitePath(value, input);
  return resolved ? input.resourceBase.replace(/\/+$/u, "") + resolved.path + resolved.suffix : value;
}

function previewNodes(nodes: readonly PageNode[], input: ManagedPreviewUrlRewrite): PageNode[] {
  return nodes.map((node): PageNode => {
    if (node.type !== "element") return node;
    const attrs = node.attrs && { ...node.attrs };
    if (attrs) {
      if (typeof attrs.href === "string") attrs.href = managedPreviewHref(attrs.href, input);
      for (const name of ["src", "srcSet", "poster"] as const) {
        if (typeof attrs[name] === "string") attrs[name] = managedPreviewResource(attrs[name], input);
      }
    }
    return { ...node, ...(attrs ? { attrs } : {}), children: previewNodes(node.children, input) };
  });
}

/** HTML の後処理ではなく、検証済み PageDocument の URL 属性だけをプレビュー用に写す。 */
export function managedPreviewDocument(document: PageDocument, input: ManagedPreviewUrlRewrite): PageDocument {
  const meta = document.meta && structuredClone(document.meta);
  const copy = { ...document, ...(meta ? { meta } : {}), body: previewNodes(document.body, input) };
  if (copy.meta?.favicon) copy.meta.favicon = managedPreviewResource(copy.meta.favicon, input);
  if (copy.meta?.ogImage && "src" in copy.meta.ogImage) copy.meta.ogImage.src = managedPreviewResource(copy.meta.ogImage.src, input);
  return copy;
}
