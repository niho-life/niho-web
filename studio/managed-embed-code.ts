import { declarationCss, parseStyleValue } from "../src/style-values.js";
import { MANAGED_EMBED_MAX_HEIGHT, MANAGED_EMBED_MIN_HEIGHT, type ManagedEmbedLook } from "../src/managed-embed-block.js";
import type { StyleValue } from "../src/types.js";
import { MANAGED_EMBED_REF, NIHO_ORIGIN, managedEmbedLookFromUrl, nihoEmbedTarget, parseManagedEmbedLookQuery } from "./managed-embed-contract.js";

export type ManagedEmbedCode = {
  readonly source: { readonly kind: "ref"; readonly refId: string } | { readonly kind: "url"; readonly src: string };
  readonly width?: StyleValue;
  readonly height?: number;
  readonly autoHeight?: boolean;
  readonly borderRadius?: StyleValue;
  readonly background?: "white" | "transparent";
  /** undefinedはコードに指定なし、nullは明示的な解除。 */
  readonly accent?: string | null;
  /** undefinedはコードに指定なし、空objectは4項目を拠点で保存した見た目へ戻す。 */
  readonly look?: ManagedEmbedLook;
};

export class ManagedEmbedCodeError extends Error {}
function invalid(message: string): never { throw new ManagedEmbedCodeError(message); }

function attributes(source: string): Map<string, string> {
  const result = new Map<string, string>();
  let at = 0;
  while (at < source.length) {
    while (/\s/u.test(source[at] ?? "")) at++;
    if (at >= source.length) break;
    const name = /^[A-Za-z_:][A-Za-z0-9_.:-]*/u.exec(source.slice(at))?.[0];
    if (!name) invalid("iframe の属性を読み取れません。NIHO が発行したコードを貼り付けてください。");
    at += name!.length;
    while (/\s/u.test(source[at] ?? "")) at++;
    let value = "";
    if (source[at] === "=") {
      at++;
      while (/\s/u.test(source[at] ?? "")) at++;
      const quote = source[at];
      if (quote === '"' || quote === "'") {
        at++;
        const end = source.indexOf(quote, at);
        if (end < 0) invalid("iframe の属性の引用符が閉じていません。");
        value = source.slice(at, end); at = end + 1;
      } else {
        const match = /^[^\s>]+/u.exec(source.slice(at));
        if (!match) invalid("iframe の属性値を読み取れません。");
        value = match![0]; at += value.length;
      }
    }
    const key = name!.toLowerCase();
    if (result.has(key)) invalid(`${key} が重複しています。値を1つにしてください。`);
    result.set(key, value);
  }
  return result;
}

function styleValue(property: "width" | "borderRadius", value: string): StyleValue {
  try { return parseStyleValue(property, value.trim(), {}, `iframe.style.${property}`); }
  catch { return invalid(property === "width" ? "幅は px・% などの有効なCSS寸法で指定してください。" : "角丸は px などの有効なCSS寸法で指定してください。"); }
}

function sourceValue(value: string): ManagedEmbedCode["source"] {
  if (MANAGED_EMBED_REF.test(value)) return { kind: "ref", refId: value };
  if (value.length > 8192) invalid("埋め込みURLが長すぎます。");
  if (!nihoEmbedTarget(value)) invalid("NIHO のHTTPS埋め込みURLを指定してください。");
  return { kind: "url", src: value };
}

function embedHeight(value: string | undefined): number {
  const height = Number(value);
  if (!value || !/^\d+$/u.test(value) || height < MANAGED_EMBED_MIN_HEIGHT || height > MANAGED_EMBED_MAX_HEIGHT) {
    invalid(`高さは${MANAGED_EMBED_MIN_HEIGHT}〜${MANAGED_EMBED_MAX_HEIGHT}pxで指定してください。`);
  }
  return height;
}

function htmlAmpersands(value: string): string {
  return value.replace(/&amp;|&#38;|&#x26;/giu, "&");
}

function parseSource(value: string): { source: ManagedEmbedCode["source"]; background?: "transparent" } {
  const source = sourceValue(value);
  const target = source.kind === "url" ? nihoEmbedTarget(source.src) : null;
  if (!target) return { source };
  if (!managedEmbedLookFromUrl(target.url)) invalid("URLのフォームの見た目を確認してください。色は # なしの6桁で、各項目を1回ずつ指定します。");
  // style に背景の指定がなければ URL から補う。公開時はブロック側の背景を使う。
  return target.url.searchParams.get("bg") === "transparent" ? { source, background: "transparent" } : { source };
}

/** HTMLを実行・DOM化せず、理解できるiframeの値だけを取り出す。 */
export function parseManagedEmbedCode(input: string): ManagedEmbedCode {
  const text = input.trim();
  if (/^https:\/\/[^\s<>]+$/u.test(text)) return parseSource(text);
  const open = /^<iframe\b([^>]*)>/iu.exec(text);
  if (!open) invalid("NIHO の埋め込みURL、または iframe コードを貼り付けてください。");
  const close = /<\/iframe\s*>/iu.exec(text.slice(open[0].length));
  if (!close) invalid("iframe の終了タグがありません。");
  if (text.slice(open[0].length, open[0].length + close.index).trim()) invalid("iframe の中には内容を入れられません。");
  const tail = text.slice(open[0].length + close.index + close[0].length);
  if (tail.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/giu, "").trim()) {
    invalid("iframe の後にはNIHOの読込script以外を置けません。");
  }
  const attrs = attributes(open[1] ?? "");
  const dataSource = attrs.get("data-niho-embed-src"), src = attrs.get("src");
  if (dataSource && src && htmlAmpersands(dataSource) !== htmlAmpersands(src)) invalid("data-niho-embed-src と src の接続先が異なります。1つにしてください。");
  const rawSource = dataSource || src;
  if (!rawSource) invalid("iframe に NIHO の接続先がありません。");
  const result: { -readonly [Key in keyof ManagedEmbedCode]: ManagedEmbedCode[Key] } = parseSource(htmlAmpersands(rawSource));
  const rawStyle = attrs.get("style");
  if (rawStyle !== undefined) for (const part of rawStyle.split(";")) {
    if (!part.trim()) continue;
    const colon = part.indexOf(":");
    if (colon < 1) invalid("style の書式を確認してください。");
    const name = part.slice(0, colon).trim().toLowerCase(), value = part.slice(colon + 1).trim();
    if (name === "width") result.width = styleValue("width", value);
    else if (name === "height") {
      const match = /^(\d+)px$/u.exec(value);
      result.height = embedHeight(match?.[1]);
    } else if (name === "border-radius") result.borderRadius = styleValue("borderRadius", value);
    else if (name === "background" || name === "background-color") {
      const normalized = value.toLowerCase();
      if (normalized !== "white" && normalized !== "transparent") invalid("背景は white または transparent を指定してください。");
      result.background = normalized as "white" | "transparent";
    } else if (name === "border") {
      if (!/^(?:0(?:px)?|none)$/iu.test(value)) invalid("枠線の描画は対応していません。border:0 を使ってください。");
    } else if (name === "overflow") {
      if (!/^(?:hidden|auto)$/iu.test(value)) invalid("overflow は hidden または auto を指定してください。");
    } else invalid(`未対応の描画スタイル「${name}」があります。幅・高さ・角丸・背景だけを指定してください。`);
  }
  const width = attrs.get("width");
  if (result.width === undefined && width) result.width = styleValue("width", /^\d+$/u.test(width) ? `${width}px` : width);
  const height = attrs.get("height");
  if (result.height === undefined && height) result.height = embedHeight(height);
  if (attrs.has("data-niho-auto-height")) {
    const auto = attrs.get("data-niho-auto-height");
    if (auto !== "true" && auto !== "false") invalid("data-niho-auto-height は true または false を指定してください。");
    result.autoHeight = auto === "true";
  } else if (result.source.kind === "url" && new URL(result.source.src).searchParams.get("iframeOnly") === "1") {
    result.autoHeight = false;
  }
  if (attrs.has("data-niho-accent")) {
    const accent = attrs.get("data-niho-accent")!;
    if (accent === "") result.accent = null;
    else if (!/^#[A-Fa-f0-9]{6}$/u.test(accent)) invalid("アクセント色は #RRGGBB、または空で指定してください。");
    else result.accent = accent.slice(1).toLowerCase();
  }
  if (attrs.has("data-niho-look")) {
    const look = parseManagedEmbedLookQuery(htmlAmpersands(attrs.get("data-niho-look")!));
    if (!look) invalid("フォームの見た目は bgColor・textColor・fontSize・fontFamily だけを指定してください。");
    result.look = look;
  }
  return result;
}

export function embedSizeCss(property: "width" | "borderRadius", value: StyleValue | undefined): string {
  const fallback = property === "width" ? "100%" : "0";
  if (value === undefined || typeof value === "object") return fallback;
  return declarationCss(property, value).slice(property === "width" ? 6 : 14, -1);
}

export function serializeManagedEmbedCode(input: {
  readonly src: string; readonly elementId: string; readonly width?: StyleValue; readonly height: number; readonly borderRadius?: StyleValue;
  readonly background: "white" | "transparent"; readonly autoHeight: boolean; readonly locale: string;
}): string {
  const english = input.locale.split("-")[0] === "en";
  const frameId = "niho-embed-" + input.elementId.replace(/[^A-Za-z0-9_-]/gu, "-");
  return [
    "<iframe",
    `  id="${frameId}"`,
    `  data-niho-embed-src="${input.src.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}"`,
    `  title="${english ? "NIHO form" : "NIHO フォーム"}"`,
    '  loading="lazy"',
    '  referrerpolicy="no-referrer"',
    ...(input.autoHeight ? [] : ['  data-niho-auto-height="false"']),
    '  style="',
    `    width: ${embedSizeCss("width", input.width)};`,
    `    height: ${input.height}px;`,
    "    border: 0;",
    `    border-radius: ${embedSizeCss("borderRadius", input.borderRadius)};`,
    `    background: ${input.background};`,
    '  "',
    "></iframe>",
    `<script>
(() => {
  const iframe = document.getElementById(${JSON.stringify(frameId)});
  if (!(iframe instanceof HTMLIFrameElement)) return;
  const nihoOrigin = ${JSON.stringify(NIHO_ORIGIN)};
  let url;
  try { url = new URL(iframe.dataset.nihoEmbedSrc); } catch { return; }
  if (url.origin !== nihoOrigin) return;
  const studioSandbox = window.self !== window.top && window.location.hostname.endsWith(".studioiframesandbox.com");
  if (studioSandbox) {
    const ancestors = window.location.ancestorOrigins;
    const origin = ancestors?.[ancestors.length - 1] || (document.referrer && new URL(document.referrer).origin);
    if (!origin || origin === "null") return;
    url.searchParams.set("parentHref", origin + "/");
    url.searchParams.set("hostOrigin", window.location.origin);
  } else {
    url.searchParams.set("parentHref", window.location.origin + window.location.pathname);
  }
  if (iframe.style.backgroundColor === "transparent") url.searchParams.set("bg", "transparent");
  else url.searchParams.delete("bg");
  ${english ? 'url.searchParams.set("lang", "en");\n  ' : ""}window.addEventListener("message", (event) => {
    if (event.origin !== nihoOrigin || event.source !== iframe.contentWindow) return;
    const { type, height, url: destination } = event.data || {};
    if (type === "niho-embed-resize" && iframe.dataset.nihoAutoHeight !== "false" && Number.isFinite(height) && height > 0) {
      iframe.style.height = Math.max(240, Math.min(6000, Math.ceil(height))) + "px";
    }
    if (type !== "niho-checkout" || typeof destination !== "string") return;
    let checkout;
    try { checkout = new URL(destination); } catch { return; }
    if (checkout.protocol !== "https:" || checkout.username || checkout.password || checkout.port) return;
    const nihoReturn = checkout.origin === nihoOrigin && ["/billing/", "/living/"].some((path) => checkout.pathname.startsWith(path));
    const payment = checkout.hostname === "checkout.stripe.com" || ["square.link", "squareup.com", "square.site"].some((host) =>
      checkout.hostname === host || checkout.hostname.endsWith("." + host));
    if (nihoReturn || payment) { try { window.top.location.href = checkout.href; } catch {} }
  });
  iframe.src = url.href;
})();
</script>`
  ].join("\n");
}
