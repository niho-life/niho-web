import { resolvePageLink } from "../src/presentation-links.js";
import type { PageDocument, PageNode } from "../src/types.js";

/** 言語の接頭辞を除いた path。`/en/about` と `/about` は同じページの日英として対応する。 */
export function localizedPathIdentity(locale: string, path: string): string {
  const localePrefix = `/${locale.split("-")[0]!.toLowerCase()}`;
  return path === localePrefix ? "/" : path.startsWith(`${localePrefix}/`) ? path.slice(localePrefix.length) : path;
}

export type LocalizedRoute = { readonly locale: string; readonly path: string };

/** 公開後に公開中となるページの対応。公開は、引いた path・言語を route の入力として記録する。 */
export type LocalizedRoutes = {
  /** その言語・path のページと同じページの、言語（小文字）ごとの公開ページ。言語ごとに最初のページ。 */
  readonly counterparts: (locale: string, path: string) => ReadonlyMap<string, string> | undefined;
  /** 言語 `locale`（小文字）のページから `path` へのリンクの行き先。別の言語の公開ページなら、`locale` の対応するページ。 */
  readonly linkTarget: (locale: string, path: string) => string | undefined;
};

/** 公開ページの一覧から対応を作る。非公開を含めない。noindex は含める。 */
export function localizedRoutes(routes: readonly LocalizedRoute[]): LocalizedRoutes {
  const byIdentity = new Map<string, Map<string, string>>(), byPath = new Map<string, LocalizedRoute[]>();
  for (const route of routes) {
    const identity = localizedPathIdentity(route.locale, route.path), routeLocale = route.locale.toLowerCase();
    const locales = byIdentity.get(identity) ?? new Map<string, string>();
    if (!locales.has(routeLocale)) locales.set(routeLocale, route.path);
    byIdentity.set(identity, locales);
    byPath.set(route.path, [...byPath.get(route.path) ?? [], route]);
  }
  return {
    counterparts: (locale, path) => byIdentity.get(localizedPathIdentity(locale, path)),
    linkTarget: (locale, path) => {
      let target: string | undefined;
      for (const route of byPath.get(path) ?? []) {
        if (route.locale.toLowerCase() === locale) continue;
        const candidate = byIdentity.get(localizedPathIdentity(route.locale, route.path))?.get(locale);
        if (candidate && candidate !== route.path) target = candidate;
      }
      return target;
    }
  };
}

/**
 * 公開時に、同じ Site のリンクを表示中のページの言語へ合わせる。文書の原本は変えない。
 * - 別の言語の公開ページへのリンクは、表示中の言語に対応するページ（言語の接頭辞を除いた path が同じ）があれば、そちらへ向ける。
 *   query と hash は保つ。対応するページが無ければ、元のリンクのまま。
 * - `hrefLang` を持つリンクは言語切替。表示中のページに対応する、その言語の公開ページへ向ける。無ければリンクを出さず、
 *   中身が言語切替だけだった包み（`nav` 等）も出さない。
 */
export function localizeSiteLinks(document: PageDocument, input: { readonly path: string; readonly origin: string;
  readonly routes: LocalizedRoutes }): PageDocument {
  const locale = document.locale.toLowerCase();
  const counterparts = input.routes.counterparts(document.locale, input.path);
  const links = { origin: input.origin, sourcePath: input.path, target: (path: string) => input.routes.linkTarget(locale, path) };
  const visit = (nodes: readonly PageNode[]): PageNode[] => nodes.flatMap((node): PageNode[] => {
    if (node.type !== "element") return [node];
    const children = visit(node.children);
    // 子が消えるのは言語切替を出さないときだけ。空になった包みは残さない。
    if (node.children.length && !children.length) return [];
    const href = node.tag === "a" ? node.attrs?.href : undefined, hrefLang = node.tag === "a" ? node.attrs?.hrefLang : undefined;
    if (typeof hrefLang === "string") {
      const target = counterparts?.get(hrefLang.toLowerCase());
      return target ? [{ ...node, attrs: { ...node.attrs, href: target }, children }] : [];
    }
    const resolved = typeof href === "string" ? resolvePageLink(href, links) : href;
    return [{ ...node, ...(resolved !== href ? { attrs: { ...node.attrs, href: resolved! } } : {}), children }];
  });
  return { ...document, body: visit(document.body) };
}
