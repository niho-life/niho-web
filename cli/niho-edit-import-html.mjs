import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";

const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 500;
const MAX_ASSET_BYTES = 20 * 1024 * 1024;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u;
const LOCALE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u;
const SCRIPT_NAME = /^[a-z][a-z0-9-]{0,40}$/u;
const IMAGE_TYPES = Object.freeze({ ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".avif": "image/avif", ".gif": "image/gif" });
const FLOW_TAGS = new Set("div section article header footer main nav aside h1 h2 h3 h4 h5 h6 p span a img picture source video ul ol li dl dt dd strong em b i small blockquote figure figcaption br hr time details summary form label input textarea select option button fieldset legend table caption colgroup col thead tbody tfoot tr th td svg g path circle ellipse line polyline polygon rect".split(" "));
const VOID_TAGS = new Set("img source br hr input col path circle ellipse line polyline polygon rect".split(" "));
const PHRASING_PARENTS = new Set("p span h1 h2 h3 h4 h5 h6 a strong em b i small time summary label button option legend".split(" "));
const DYNAMIC_STATES = Object.freeze({ hover: "hover", focus: "focus", "focus-visible": "focus", "focus-within": "focusWithin", active: "active", checked: "checked", disabled: "disabled" });
const STRUCTURAL_PSEUDOS = new Set(["not", "is", "where", "first-child", "last-child", "nth-child", "only-child", "empty"]);
const UNSUPPORTED_PSEUDO_ELEMENTS = new Set(["marker", "placeholder", "backdrop", "first-letter", "first-line"]);
const CSS_PROPERTY_ALIASES = Object.freeze({ "-webkit-appearance": "appearance", "-webkit-backdrop-filter": "backdrop-filter", "-webkit-text-size-adjust": "text-size-adjust" });
const ATTR_NAMES = new Set("id title lang dir role hidden tabIndex aria-label aria-labelledby aria-describedby aria-hidden aria-current aria-pressed href target rel hrefLang src srcSet alt width height loading decoding type media poster controls loop muted preload playsInline start reversed value dateTime open name autocomplete htmlFor placeholder required checked disabled accept rows scope colSpan rowSpan headers viewBox preserveAspectRatio focusable d cx cy r rx ry x x1 y1 x2 y2 points fill stroke strokeWidth strokeLinecap strokeLinejoin strokeMiterlimit strokeDasharray strokeDashoffset strokeOpacity fillRule fillOpacity opacity".split(" "));
const BOOLEAN_ATTRS = new Set("hidden controls loop muted playsInline reversed open required checked disabled".split(" "));
const NUMBER_ATTRS = new Set("width height start tabIndex rows colSpan rowSpan".split(" "));
const ATTR_MAP = Object.freeze({ tabindex: "tabIndex", crossorigin: "crossOrigin", referrerpolicy: "referrerPolicy", hreflang: "hrefLang", srcset: "srcSet", datetime: "dateTime", for: "htmlFor", playsinline: "playsInline", colspan: "colSpan", rowspan: "rowSpan", viewbox: "viewBox", preserveaspectratio: "preserveAspectRatio", strokewidth: "strokeWidth", "stroke-width": "strokeWidth", strokelinecap: "strokeLinecap", "stroke-linecap": "strokeLinecap", strokelinejoin: "strokeLinejoin", "stroke-linejoin": "strokeLinejoin", strokemiterlimit: "strokeMiterlimit", "stroke-miterlimit": "strokeMiterlimit", strokedasharray: "strokeDasharray", "stroke-dasharray": "strokeDasharray", strokedashoffset: "strokeDashoffset", "stroke-dashoffset": "strokeDashoffset", strokeopacity: "strokeOpacity", "stroke-opacity": "strokeOpacity", fillrule: "fillRule", "fill-rule": "fillRule", fillopacity: "fillOpacity", "fill-opacity": "fillOpacity" });

class ImportFailure extends Error {
  constructor(code, detail) { super(detail ?? code); this.code = code; this.detail = detail; }
}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const canonical = (value) => `${JSON.stringify(sortValue(value), null, 2)}\n`;
function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (isRecord(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortValue(value[key])]));
  return value;
}
function reportItem(code, message, extra = {}) { return { code, message, ...extra }; }
function safeName(value, fallback) {
  const cleaned = value.normalize("NFKD").replace(/[^A-Za-z0-9_-]+/gu, "-").replace(/^-+|-+$/gu, "");
  if (!cleaned) return `${fallback}-${sha256(value).slice(0, 8)}`;
  const candidate = /^[A-Za-z]/u.test(cleaned) ? cleaned : `page-${cleaned}`;
  return IDENTIFIER.test(candidate) ? candidate : `${fallback}-${sha256(value).slice(0, 8)}`;
}
function cssTokenName(value, used) {
  let name = value.replace(/^--/u, "").replace(/[^A-Za-z0-9-]+/gu, "-").replace(/^-+|-+$/gu, "");
  if (/^[A-Z]/u.test(name)) name = name[0].toLowerCase() + name.slice(1);
  if (!/^[a-z]/u.test(name)) name = `value-${name.toLowerCase()}`;
  name = name.slice(0, 60) || "value";
  let unique = name, index = 2;
  while (used.has(unique)) unique = `${name.slice(0, 56)}-${index++}`;
  used.add(unique);
  return unique;
}
function inside(root, path) {
  const full = resolve(root, path);
  if (full !== root && !full.startsWith(`${root}${sep}`)) throw new ImportFailure("import_path_outside", path);
  return full;
}
async function assertPlainPath(root, path) {
  const full = inside(root, path);
  let current = root;
  for (const part of relative(root, full).split(sep)) {
    current = join(current, part);
    const info = await lstat(current).catch((error) => {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
      throw error;
    });
    if (info?.isSymbolicLink()) throw new ImportFailure("import_unsafe_file", path);
  }
  return full;
}
async function plainFile(root, path, required = true, maxBytes = MAX_SOURCE_BYTES) {
  const full = await assertPlainPath(root, path);
  let info;
  try { info = await lstat(full); }
  catch (error) {
    if (!required && error?.code === "ENOENT") return null;
    throw new ImportFailure("import_missing_file", path);
  }
  if (info.isSymbolicLink() || !info.isFile()) throw new ImportFailure("import_unsafe_file", path);
  if (info.size > maxBytes) throw new ImportFailure("import_file_too_large", path);
  return { full, info };
}
async function readUtf8(root, path) {
  const entry = await plainFile(root, path);
  const bytes = await readFile(entry.full);
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new ImportFailure("import_invalid_utf8", path); }
}
async function writeAtomic(root, path, value) {
  const full = await assertPlainPath(root, path);
  await mkdir(dirname(full), { recursive: true });
  const temporary = `${full}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, value); await rename(temporary, full); }
  catch (error) { await rm(temporary, { force: true }).catch(() => {}); throw error; }
}
function attributes(node) { return Object.fromEntries((node.attrs ?? []).map((entry) => [entry.name, entry.value])); }
function attr(node, name) { return (node.attrs ?? []).find((entry) => entry.name === name)?.value; }
function elements(node, result = []) {
  for (const child of node.childNodes ?? []) {
    if (child.tagName) result.push(child);
    elements(child, result);
  }
  return result;
}
function findElement(node, name) { return elements(node).find((entry) => entry.tagName === name); }
function textContent(node) { return (node.childNodes ?? []).map((child) => child.nodeName === "#text" ? child.value : textContent(child)).join(""); }

function parseDataUri(value) {
  const match = /^data:(image\/(?:jpeg|png|webp|avif|gif))(;base64)?,([\s\S]+)$/iu.exec(value);
  if (!match) throw new ImportFailure("import_invalid_data_uri", "画像の data URI は対応形式の base64 にしてください");
  let bytes;
  try {
    if (match[2]) {
      if (!/^[A-Za-z0-9+/=\s]+$/u.test(match[3])) throw new Error();
      bytes = Buffer.from(match[3].replace(/\s+/gu, ""), "base64");
    } else {
      const encoded = match[3].match(/%[0-9a-f]{2}|[^%]+|%/giu) ?? [];
      bytes = Buffer.concat(encoded.map((part) => /^%[0-9a-f]{2}$/iu.test(part)
        ? Buffer.from([Number.parseInt(part.slice(1), 16)]) : Buffer.from(part)));
    }
  } catch { throw new ImportFailure("import_invalid_data_uri", "画像の data URI を読めません"); }
  if (!bytes.length || bytes.byteLength > MAX_ASSET_BYTES) throw new ImportFailure("import_invalid_data_uri", "画像の data URI が空か上限を超えています");
  return { mimeType: match[1].toLowerCase(), bytes };
}
function localReference(value, from = "") {
  if (!value || value.startsWith("#")) return null;
  try {
    const url = new URL(value, `https://import.invalid/${from}`);
    if (url.origin !== "https://import.invalid" || url.search || url.hash || url.pathname.startsWith("//")) return null;
    return decodeURIComponent(url.pathname.replace(/^\//u, ""));
  } catch { return null; }
}
async function assetSource(root, source, hint, from = "") {
  if (source.startsWith("data:")) {
    const parsed = parseDataUri(source);
    return { key: `data:${sha256(parsed.bytes)}`, name: `${hint}-${sha256(parsed.bytes).slice(0, 10)}.${parsed.mimeType.split("/")[1].replace("jpeg", "jpg")}`, ...parsed };
  }
  const path = localReference(source, from);
  if (!path) return null;
  const entry = await plainFile(root, path, true, MAX_ASSET_BYTES);
  if (entry.info.size < 1 || entry.info.size > MAX_ASSET_BYTES) throw new ImportFailure("import_asset_too_large", path);
  const mimeType = IMAGE_TYPES[extname(path).toLowerCase()];
  if (!mimeType) throw new ImportFailure("import_unsupported_asset", path);
  return { key: `file:${path}`, name: basename(path), mimeType, bytes: await readFile(entry.full), path };
}

function parseMedia(text, report) {
  const normalized = text.trim().toLowerCase();
  if (!normalized || normalized === "all" || normalized === "screen") return { min: 0, max: Infinity };
  if (normalized === "print") return { min: 0, max: Infinity, print: true };
  if (/\bprint\b/u.test(normalized)) { report.dropped.push(reportItem("unsupported_media", "複合した print 条件は表現できないため落としました", { media: text })); return null; }
  const min = /min-width\s*:\s*(\d+)px/u.exec(normalized), max = /max-width\s*:\s*(\d+)px/u.exec(normalized);
  const reduced = /prefers-reduced-motion\s*:\s*reduce/u.test(normalized), hover = /hover\s*:\s*hover/u.test(normalized);
  const residue = normalized.replace(/\bscreen\b|\ball\b|\band\b|\(|\)|\s+/gu, "").replace(/(?:min|max)-width:\d+px|prefers-reduced-motion:reduce|hover:hover/gu, "");
  if (residue) { report.dropped.push(reportItem("unsupported_media", "未対応の media 条件を落としました", { media: text })); return null; }
  return { min: min ? Number(min[1]) : 0, max: max ? Number(max[1]) : Infinity, reduced, hover };
}
function specificity(selector, cssTree) {
  const ast = cssTree.toPlainObject(cssTree.parse(selector, { context: "selector" }));
  const weight = (node) => {
    if (!node) return 0;
    if (node.type === "IdSelector") return 1_000_000;
    if (node.type === "ClassSelector" || node.type === "AttributeSelector") return 1_000;
    if (node.type === "TypeSelector") return node.name === "*" ? 0 : 1;
    if (node.type === "PseudoElementSelector") return 1;
    if (node.type === "PseudoClassSelector") {
      if (node.name.toLowerCase() === "where") return 0;
      if (["is", "not"].includes(node.name.toLowerCase())) return Math.max(0, ...((node.children ?? []).flatMap((child) => child.children ?? []).map(weight)));
      return 1_000;
    }
    return (node.children ?? []).reduce((sum, child) => sum + weight(child), 0);
  };
  return weight(ast);
}
function comparePrecedence(left, right) {
  return Number(left.important) - Number(right.important) || left.specificity - right.specificity || left.order - right.order;
}
function declarationsFromBlock(block, cssTree, report, source) {
  const result = [];
  if (!block?.children) return result;
  block.children.forEach((node) => {
    if (node.type !== "Declaration") return;
    let value;
    try { value = cssTree.generate(node.value).trim(); }
    catch { report.dropped.push(reportItem("invalid_declaration", "CSS 宣言を読めないため落としました", { source })); return; }
    result.push({ property: node.property.startsWith("--") ? node.property : node.property.toLowerCase(), value, important: !!node.important });
  });
  return result;
}
function splitSelectors(prelude, cssTree) {
  if (!prelude?.children) return [];
  const result = [];
  prelude.children.forEach((selector) => { result.push(cssTree.generate(selector).trim()); });
  return result;
}
function keyframesFromRule(rule, cssTree, propertyMap, tokens, report, source, variableNames) {
  const frames = [];
  rule.block?.children?.forEach((entry) => {
    if (entry.type !== "Rule") return;
    const positions = cssTree.generate(entry.prelude).split(",").flatMap((part) => {
      const value = part.trim().toLowerCase();
      if (value === "from") return [0];
      if (value === "to") return [100];
      const match = /^(\d+(?:\.\d+)?)%$/u.exec(value);
      return match && Number(match[1]) >= 0 && Number(match[1]) <= 100 ? [Number(match[1])] : [];
    });
    const declarations = convertDeclarations(declarationsFromBlock(entry.block, cssTree, report, source), propertyMap, tokens, report, source, { keyframe: true, variableNames, cssTree });
    if (positions.length && Object.keys(declarations).length) frames.push({ at: [...new Set(positions)].sort((a, b) => a - b), declarations });
  });
  return frames.length ? { frames } : null;
}
function walkCss(ast, cssTree, propertyMap, tokens, report, source, rules, keyframes, variableNames, media = { min: 0, max: Infinity }) {
  ast.children?.forEach((node) => {
    if (node.type === "Rule") {
      for (const selector of splitSelectors(node.prelude, cssTree)) rules.push({ selector, declarations: declarationsFromBlock(node.block, cssTree, report, source), media, order: rules.length, source });
      return;
    }
    if (node.type !== "Atrule") return;
    const name = node.name.toLowerCase(), prelude = node.prelude ? cssTree.generate(node.prelude) : "";
    if (name === "media") {
      const condition = parseMedia(prelude, report);
      if (condition && node.block) {
        const combined = { min: Math.max(media.min, condition.min), max: Math.min(media.max, condition.max),
          reduced: media.reduced || condition.reduced, hover: media.hover || condition.hover, print: media.print || condition.print };
        if (combined.min <= combined.max) walkCss(node.block, cssTree, propertyMap, tokens, report, source, rules, keyframes, variableNames, combined);
      }
    } else if (name === "supports") {
      report.warnings.push(reportItem("supports_assumed_true", "@supports の条件を真として取り込みました", { source, condition: prelude }));
      if (node.block) walkCss(node.block, cssTree, propertyMap, tokens, report, source, rules, keyframes, variableNames, media);
    } else if (name.endsWith("keyframes")) {
      const key = prelude.trim();
      if (!IDENTIFIER.test(key)) report.dropped.push(reportItem("invalid_keyframes_name", "keyframes 名が保存契約に合わないため落としました", { source, name: key }));
      else {
        const value = keyframesFromRule(node, cssTree, propertyMap, tokens, report, source, variableNames);
        if (value) keyframes[key] = value;
      }
    } else if (name === "font-face") {
      report.warnings.push(reportItem("font_face_requires_registration", "@font-face は site styles の fonts サブセット手順で登録してください", { source }));
    } else {
      report.dropped.push(reportItem("unsupported_at_rule", `@${name} を落としました`, { source }));
    }
  });
}
function inferTokenType(name, value, cssTree) {
  if (!cssTree.lexer.matchProperty("color", value).error) return "color";
  if (/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|rem|em|%|vh|vw|dvh|svh|lvh|ch|ex|cm|mm|in|pt|pc)$/iu.test(value) || /^(?:calc|min|max|clamp)\(/iu.test(value)) return "length";
  if (/^-?(?:\d+(?:\.\d+)?|\.\d+)$/u.test(value)) return "number";
  if (/font|family/iu.test(name) || /^['"][^'"]+['"](?:\s*,|$)/u.test(value)) return "fontFamily";
  return "value";
}
function replaceVariables(value, variableNames) {
  return value.replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*\)/gu, (whole, name) => variableNames.has(name) ? `var(--${variableNames.get(name)})` : whole);
}
function backgroundLonghands(value, cssTree) {
  try {
    const ast = cssTree.parse(value, { context: "value" }), match = cssTree.lexer.matchProperty("background", ast);
    if (match.error) return null;
    const groups = new Map(), boxes = [];
    ast.children.forEach((node) => {
      const trace = new Set((match.getTrace(node) ?? []).map((entry) => entry.name));
      const text = cssTree.generate(node);
      if (node.type === "Operator" && text === ",") { groups.set("multiple", true); return; }
      if (trace.has("bg-position")) groups.set("background-position", [...(groups.get("background-position") ?? []), text]);
      else if (trace.has("bg-size")) groups.set("background-size", [...(groups.get("background-size") ?? []), text]);
      else if (trace.has("repeat-style")) groups.set("background-repeat", [...(groups.get("background-repeat") ?? []), text]);
      else if (trace.has("attachment")) groups.set("background-attachment", [text]);
      else if (trace.has("visual-box")) boxes.push(text);
      else if (trace.has("background-color")) groups.set("background-color", [text]);
    });
    if (groups.has("multiple")) return null;
    if (boxes.length) {
      groups.set("background-origin", [boxes[0]]);
      groups.set("background-clip", [boxes[1] ?? boxes[0]]);
    }
    return [...groups].map(([property, parts]) => ({ property, value: parts.join(" "), important: false }));
  } catch { return null; }
}
function animationLonghands(value, keyframeNames, cssTree) {
  try {
    const ast = cssTree.parse(value, { context: "value" }), groups = [[]];
    ast.children.forEach((node) => {
      const part = cssTree.generate(node);
      if (node.type === "Operator" && part === ",") groups.push([]);
      else groups.at(-1).push(part);
    });
    const rows = groups.map((parts) => {
      const name = parts.find((part) => keyframeNames.has(part)) ?? (parts.includes("none") ? "none" : null);
      if (!name) return null;
      const times = parts.filter((part) => /^-?(?:\d+(?:\.\d+)?|\.\d+)m?s$/u.test(part));
      const easing = parts.find((part) => /^(?:linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|steps\(.+\)|cubic-bezier\(.+\))$/u.test(part))
        ?? (times.length ? parts.find((part) => /^var\(--[A-Za-z0-9_-]+\)$/u.test(part)) : undefined);
      const iteration = parts.find((part) => part === "infinite" || /^(?:\d+(?:\.\d+)?|\.\d+)$/u.test(part));
      const direction = parts.find((part) => /^(?:normal|reverse|alternate|alternate-reverse)$/u.test(part));
      const fill = parts.find((part) => /^(?:forwards|backwards|both)$/u.test(part));
      const known = new Set([name, ...times, easing, iteration, direction, fill, "running", "none"]);
      if (parts.some((part) => !known.has(part))) return null;
      return { animationName: name, animationDuration: times[0] ?? "0s", animationTimingFunction: easing ?? "ease",
        animationDelay: times[1] ?? "0s", animationIterationCount: iteration ?? "1",
        animationDirection: direction ?? "normal", animationFillMode: fill ?? "none" };
    });
    if (rows.some((row) => !row)) return null;
    return Object.fromEntries(Object.keys(rows[0]).map((property) => [property, rows.map((row) => row[property]).join(", ")]));
  } catch { return null; }
}
function transitionLonghands(value, cssTree) {
  const supportedProperties = new Set(["all", "background", "background-color", "border-color", "color", "opacity", "rotate", "scale", "text-decoration-color", "transform", "translate", "visibility"]);
  const timePattern = /^(?:\d+(?:\.\d+)?|\.\d+)(?:ms|s)$/u;
  const easings = new Set(["ease", "ease-in", "ease-out", "ease-in-out", "linear", "step-start", "step-end"]);
  const validEasing = (part) => {
    if (easings.has(part) || /^var\(--[a-z][A-Za-z0-9-]*\)$/u.test(part)) return true;
    const cubic = /^cubic-bezier\(\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*,\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*,\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*,\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*\)$/u.exec(part);
    if (cubic) return Number(cubic[1]) >= 0 && Number(cubic[1]) <= 1 && Number(cubic[3]) >= 0 && Number(cubic[3]) <= 1
      && Math.abs(Number(cubic[2])) <= 100 && Math.abs(Number(cubic[4])) <= 100;
    const steps = /^steps\(\s*(\d+)\s*(?:,\s*(jump-start|jump-end|jump-none|jump-both|start|end)\s*)?\)$/u.exec(part);
    return !!steps && Number(steps[1]) > 0 && Number(steps[1]) <= 1000 && !(steps[2] === "jump-none" && Number(steps[1]) < 2);
  };
  const timeMs = (part) => Number.parseFloat(part) * (part.endsWith("ms") ? 1 : 1000);
  try {
    const ast = cssTree.parse(value, { context: "value" }), groups = [[]];
    ast.children.forEach((node) => {
      const part = cssTree.generate(node);
      if (node.type === "Operator" && part === ",") groups.push([]);
      else groups.at(-1).push(part);
    });
    if (groups.length === 1 && groups[0].length === 1 && groups[0][0] === "none")
      return { "transition-duration": "0s", "transition-delay": "0s", "transition-timing-function": "ease" };
    const rows = groups.map((parts) => {
      const times = parts.filter((part) => timePattern.test(part));
      const easing = parts.find(validEasing) ?? "ease";
      const properties = parts.filter((part) => !timePattern.test(part) && !validEasing(part));
      if (times.length > 2 || properties.length > 1 || properties.some((part) => !supportedProperties.has(part))) return null;
      if (!properties.length) return null;
      return { duration: times[0] ?? "0s", delay: times[1] ?? "0s", easing,
        property: properties[0] === "background" ? "background-color" : properties[0] };
    });
    if (rows.some((row) => !row)) return null;
    const longestDuration = [...rows].sort((left, right) => timeMs(right.duration) - timeMs(left.duration))[0];
    const longestDelay = [...rows].sort((left, right) => timeMs(right.delay) - timeMs(left.delay))[0];
    const variedTiming = rows.some((row) => timeMs(row.duration) !== timeMs(rows[0].duration) || timeMs(row.delay) !== timeMs(rows[0].delay) || row.easing !== rows[0].easing);
    return { "transition-duration": longestDuration.duration, "transition-delay": longestDelay.delay, "transition-timing-function": longestDuration.easing,
      properties: [...new Set(rows.map((row) => row.property))], variedTiming };
  } catch { return null; }
}
function fontLonghands(value, cssTree) {
  const defaults = { "font-style": "normal", "font-variant": "normal", "font-weight": "normal",
    "font-size": "medium", "line-height": "normal", "font-family": "serif" };
  if (["inherit", "initial", "unset", "revert", "revert-layer"].includes(value))
    return Object.fromEntries(Object.keys(defaults).map((key) => [key, key === "font-size" && value === "inherit" ? "1em" : value]));
  try {
    const nodes = cssTree.parse(value, { context: "value" }).children.toArray();
    const parts = nodes.map((node) => cssTree.generate(node));
    const size = nodes.findIndex((node, index) => ["Dimension", "Percentage"].includes(node.type)
      || node.type === "Function" && ["calc", "clamp", "min", "max"].includes(node.name.toLowerCase())
      || /^(?:xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|larger|smaller|0)$/u.test(parts[index]));
    if (size < 0) return null;
    const result = { ...defaults, "font-size": parts[size] };
    for (const part of parts.slice(0, size)) {
      if (part === "normal") continue;
      if (["italic", "oblique"].includes(part)) result["font-style"] = part;
      else if (part === "small-caps") result["font-variant"] = part;
      else if (/^(?:bold|bolder|lighter|[1-9]00)$/u.test(part)) result["font-weight"] = part;
      else return null;
    }
    let family = size + 1;
    if (parts[family] === "/") {
      if (!parts[family + 1]) return null;
      result["line-height"] = parts[family + 1]; family += 2;
    }
    if (family >= nodes.length) return null;
    result["font-family"] = cssTree.generate({ type: "Value", children: new cssTree.List().fromArray(nodes.slice(family)) });
    return result;
  } catch { return null; }
}
function convertDeclarations(input, propertyMap, tokens, report, source, options = {}) {
  const output = {}, keyframeNames = new Set(options.keyframes ?? []);
  for (const declaration of input) {
    const authoredCssName = declaration.property, cssName = Object.hasOwn(CSS_PROPERTY_ALIASES, authoredCssName) ? CSS_PROPERTY_ALIASES[authoredCssName] : authoredCssName;
    const value = replaceVariables(declaration.value, options.variableNames ?? new Map());
    if (cssName.startsWith("--")) continue;
    if (cssName !== authoredCssName) report.rewrites.push(reportItem("vendor_css_property", `${authoredCssName} を標準の ${cssName} に読み替えました`, { source }));
    if (cssName === "content" && options.pseudo) { output.__content = value; continue; }
    if (cssName === "font") {
      const expanded = options.cssTree && fontLonghands(value, options.cssTree);
      if (expanded) {
        output.__fontReset = true;
        Object.assign(output, convertDeclarations(Object.entries(expanded).map(([property, value]) => ({ property, value })),
          propertyMap, tokens, report, source, options));
      } else report.dropped.push(reportItem("unsupported_font_shorthand", "font shorthand を分解できないため落としました", { source, value }));
      continue;
    }
    if (cssName === "animation") {
      const expanded = options.cssTree && animationLonghands(value, keyframeNames, options.cssTree);
      if (expanded) { output.__animationReset = true; Object.assign(output, expanded); }
      else report.dropped.push(reportItem("unsupported_animation_shorthand", "animation shorthand を安全に分解できないため落としました", { source, value }));
      continue;
    }
    if (cssName === "transition") {
      const expanded = options.cssTree && transitionLonghands(value, options.cssTree);
      if (expanded) {
        const { properties, variedTiming, ...longhands } = expanded;
        if (variedTiming) report.warnings.push(reportItem("transition_timing_compacted", "プロパティごとに違う transition の時間・イージングを、最も長い指定にまとめました", { source, value }));
        Object.assign(output, convertDeclarations(Object.entries(longhands).map(([property, value]) => ({ property, value })),
          propertyMap, tokens, report, source, options));
        if (properties && options.transitionBase !== false) output.__transitionImport = { properties, source, pseudo: options.pseudo || null,
          values: Object.fromEntries(Object.keys(longhands).map((property) => [propertyMap.get(property), output[propertyMap.get(property)]])) };
        else report.rewrites.push(reportItem(properties ? "conditional_transition" : "transition_none", properties
          ? "条件内の transition を、その条件で使う時間・遅延・イージングに読み替えました"
          : "transition:none を状態の時間 0 に読み替えました", { source }));
      } else report.dropped.push(reportItem("unsupported_transition_shorthand", "時間やイージングが混在する transition shorthand は表現できないため落としました", { source, value }));
      continue;
    }
    if (cssName === "clip") {
      if (/^auto$/iu.test(value)) {
        output.clipPath = "none";
        report.rewrites.push(reportItem("clip_reset", "clip:auto を clip-path:none に読み替えました", { source }));
      } else if (/^rect\(\s*0(?:px)?(?:\s*,\s*|\s+)0(?:px)?(?:\s*,\s*|\s+)0(?:px)?(?:\s*,\s*|\s+)0(?:px)?\s*\)$/iu.test(value)) {
        output.clipPath = "inset(50%)";
        report.rewrites.push(reportItem("visually_hidden_clip", "空の clip 矩形を clip-path に読み替えました", { source }));
      } else report.dropped.push(reportItem("unsupported_property", "clip の矩形を安全に読み替えられないため落としました", { source }));
      continue;
    }
    const property = options.selection && cssName === "background" ? "backgroundColor" : propertyMap.get(cssName);
    if (!property) { report.dropped.push(reportItem("unsupported_property", `未対応の CSS property ${cssName} を落としました`, { source })); continue; }
    if (value.startsWith("__niho_asset__:")) {
      const asset = options.assetReferences?.get(value.slice("__niho_asset__:".length));
      if (asset && (cssName === "background" || cssName === "background-image")) {
        if (declaration.backgroundParts) {
          output.__backgroundReset = true;
          Object.assign(output, convertDeclarations(declaration.backgroundParts, propertyMap, tokens, report, source, options));
        }
        output.backgroundImage = { asset };
      }
      else report.dropped.push(reportItem("missing_background_asset", "背景素材の参照を作れないため落としました", { source }));
      continue;
    }
    if (/url\s*\(/iu.test(value)) {
      if (cssName !== "background" && cssName !== "background-image") report.dropped.push(reportItem("unsupported_url_value", `${cssName} の url() を落としました`, { source }));
      else output.__backgroundUrl = value;
      continue;
    }
    const exactToken = /^var\(\s*--([a-z][A-Za-z0-9-]*)\s*\)$/u.exec(value);
    let converted = exactToken && Object.hasOwn(tokens, exactToken[1]) ? { token: exactToken[1] } : value;
    if (property === "backgroundImage" && /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/iu.test(value)) converted = [value];
    if (options.validateValue && property !== "backgroundImage") {
      try { options.validateValue(property, converted, tokens); }
      catch {
        report.dropped.push(reportItem("unsupported_value", `${cssName} の値を保存できないため落としました`, { source, value })); continue;
      }
    }
    output[property] = converted;
  }
  return output;
}

function parseSelector(selector, report, source, cssTree) {
  const pseudoElement = /::([A-Za-z-]+)/gu.exec(selector)?.[1]?.toLowerCase();
  if (pseudoElement && UNSUPPORTED_PSEUDO_ELEMENTS.has(pseudoElement)) {
    report.dropped.push(reportItem("unsupported_pseudo_element", `::${pseudoElement} の規則を落としました`, { source, selector })); return null;
  }
  if (pseudoElement && !["before", "after", "selection"].includes(pseudoElement)) {
    report.dropped.push(reportItem("unsupported_pseudo_element", `::${pseudoElement} の規則を落としました`, { source, selector })); return null;
  }
  const selection = pseudoElement === "selection";
  const pseudos = [...selector.matchAll(/(?<!:):([A-Za-z-]+)(?:\(|\b)/gu)].map((match) => match[1].toLowerCase());
  const unsupported = pseudos.find((name) => name !== "root" && !STRUCTURAL_PSEUDOS.has(name) && !Object.hasOwn(DYNAMIC_STATES, name));
  if (unsupported) { report.dropped.push(reportItem("unsupported_selector", `:${unsupported} の規則を落としました`, { source, selector })); return null; }
  if (/\.(?:js(?:\b|-)|is-|has-)[A-Za-z0-9_-]*/u.test(selector)) {
    report.warnings.push(reportItem("script_class_selector", "JavaScript が付ける class と見られるセレクタは data-* の when か appear に置き換えてください", { source, selector }));
    return null;
  }
  if (/:(?:not|is|where)\([^)]*:(?:hover|focus(?:-visible|-within)?|active|checked|disabled)\b/iu.test(selector)) {
    report.dropped.push(reportItem("complex_dynamic_selector", "関数内の動的状態を持つ規則を落としました", { source, selector })); return null;
  }
  const states = pseudos.filter((name) => Object.hasOwn(DYNAMIC_STATES, name));
  let query = selector.replace(/::(?:before|after|selection)\b/gu, "").replace(/:root\b/gu, "html").trim();
  if (selection && !query) query = "body";
  let open = false;
  query = query.replace(/\[open\]/gu, () => { open = true; return ":niho-open"; });
  if (open) states.push("open");
  if (selection && states.length) { report.dropped.push(reportItem("unsupported_selection_state", "動的状態と ::selection を組み合わせた規則は落としました", { source, selector })); return null; }
  if (states.length === 1 && !open) query = query.replace(new RegExp(`:${states[0]}(?![A-Za-z-])`, "gu"), ":niho-dynamic");
  if (states.length > 1) { report.dropped.push(reportItem("complex_dynamic_selector", "複数の動的状態を持つ規則を落としました", { source, selector })); return null; }
  return { selector, query, pseudo: selection ? null : pseudoElement, selection,
    state: states[0] ? (states[0] === "open" ? "open" : DYNAMIC_STATES[states[0]]) : null, dynamicPseudo: states[0] ?? null, specificity: specificity(selector, cssTree) };
}
function parse5Adapter() {
  const tagChildren = (node) => node?.childNodes ?? [];
  return {
    isTag: (node) => !!node?.tagName,
    getChildren: tagChildren,
    getParent: (node) => node?.parentNode ?? null,
    getSiblings: (node) => node?.parentNode?.childNodes ?? [node],
    getName: (node) => node.tagName,
    getAttributeValue: (node, name) => attr(node, name),
    hasAttrib: (node, name) => (node.attrs ?? []).some((entry) => entry.name === name),
    removeSubsets(nodes) { return nodes.filter((node, index) => !nodes.some((other, otherIndex) => otherIndex !== index && containsNode(other, node))); },
    equals: (left, right) => left === right
  };
}
function containsNode(parent, child) {
  for (let node = child?.parentNode; node; node = node.parentNode) if (node === parent) return true;
  return false;
}
function selectorMatches(parsed, document, allElements, selectAll, adapter, report, source) {
  const baseOptions = { adapter, relativeSelector: false, cacheResults: false };
  try {
    if (!parsed.state) return selectAll(parsed.query, document, baseOptions).map((node) => ({ node, condition: null }));
    const matches = [], pseudoName = parsed.dynamicPseudo === "open" ? "niho-open" : "niho-dynamic";
    const before = parsed.query.slice(0, parsed.query.indexOf(`:${pseudoName}`));
    const candidateSelector = !before || /[\s>+~]$/u.test(before) ? `${before}*` : before;
    const candidates = selectAll(candidateSelector, document, baseOptions);
    for (const candidate of candidates) {
      const pseudos = { [pseudoName]: (node) => node === candidate };
      for (const node of selectAll(parsed.query, document, { ...baseOptions, pseudos })) matches.push({ node, condition: candidate });
    }
    return matches.filter((entry, index) => matches.findIndex((other) => other.node === entry.node && other.condition === entry.condition) === index);
  } catch (error) {
    report.dropped.push(reportItem("unsupported_selector", "セレクタを解決できないため規則を落としました", { source, selector: parsed.selector, detail: String(error instanceof Error ? error.message : error).slice(0, 200) }));
    return [];
  }
}
function shorthandContains(shorthand, longhand, shorthandMap, seen = new Set()) {
  if (seen.has(shorthand)) return false;
  seen.add(shorthand);
  return (shorthandMap[shorthand] ?? []).some((child) => child === longhand || shorthandContains(child, longhand, shorthandMap, seen));
}
function winningDeclarations(candidates, width, shorthandMap, tag) {
  const applicable = candidates.filter((entry) => width >= entry.media.min && width <= entry.media.max && !entry.media.reduced).sort(comparePrecedence);
  const result = {};
  for (const entry of applicable) {
    for (const [property, value] of Object.entries(entry.declarations)) {
      if (property === "__animationReset") {
        for (const existing of Object.keys(result)) if (existing.startsWith("animation")) delete result[existing];
        continue;
      }
      if (property === "__fontReset") {
        for (const existing of Object.keys(result)) if (existing.startsWith("font") || existing === "lineHeight") delete result[existing];
        continue;
      }
      if (property === "__backgroundReset") {
        for (const existing of Object.keys(result)) if (existing.startsWith("background")) delete result[existing];
        continue;
      }
      if (property.startsWith("__")) { result[property] = value; continue; }
      // ノードの box-sizing は描画器が常に border-box にします。
      if (property === "boxSizing" && value === "border-box") { delete result[property]; continue; }
      for (const existing of Object.keys(result)) if (shorthandContains(property, existing, shorthandMap)) delete result[existing];
      result[property] = value;
    }
  }
  return result;
}
function same(left, right) { return JSON.stringify(left) === JSON.stringify(right); }
function declarationDiff(previous, next, shorthandMap) {
  const declarations = {};
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    if (same(previous[key], next[key])) continue;
    if (next[key] === undefined) {
      const shorthand = Object.keys(next).find((property) => shorthandContains(property, key, shorthandMap));
      if (shorthand) { declarations[shorthand] = next[shorthand]; continue; }
      declarations[key] = key === "display" ? "revert" : "unset";
    } else declarations[key] = next[key];
  }
  // 一括指定を再出力するときは、その後も有効な個別指定も残す。
  for (const shorthand of Object.keys(declarations)) for (const [property, value] of Object.entries(next))
    if (shorthandContains(shorthand, property, shorthandMap)) declarations[property] = value;
  return declarations;
}
function responsiveStyle(candidates, breakpoints, shorthandMap, tag) {
  const style = {}, values = breakpoints.map((width) => winningDeclarations(candidates, width, shorthandMap, tag));
  if (Object.keys(values[0]).length) style.base = values[0];
  const responsive = [];
  for (let index = 1; index < breakpoints.length; index++) {
    const declarations = declarationDiff(values[index - 1], values[index], shorthandMap);
    if (Object.keys(declarations).length) responsive.push({ minWidth: breakpoints[index], declarations });
  }
  if (responsive.length) style.responsive = responsive;
  return style;
}
function importedBreakpointSettings(widths, report) {
  const usable = widths.filter((width) => width > 320 && width <= 1920);
  if (usable.length !== widths.filter(Boolean).length || usable.length > 4) {
    report.warnings.push(reportItem("site_breakpoints_limited", "サイトの表示幅設定で表せない段があります。ノードの幅条件を確認してください"));
  }
  if (!usable.length) return null;
  const selected = usable.length > 4 ? [...usable.slice(0, 3), usable.at(-1)] : usable;
  const names = selected.length === 4 ? ["Mobile", "Tablet", "Small", "PC"]
    : selected.length === 3 ? ["Tablet", "Small", "PC"] : selected.length === 2 ? ["Tablet", "PC"] : ["PC"];
  return { base: { name: selected.length === 4 ? "Mini" : "Mobile", previewWidth: Math.min(375, selected[0] - 1) },
    breakpoints: selected.map((minWidth, index) => ({ name: names[index], minWidth, previewWidth: minWidth })) };
}
function conditionalDeclarations(base, candidates, shorthandMap, tag) {
  const normal = winningDeclarations(base, 1280, shorthandMap, tag);
  const active = winningDeclarations([...base, ...candidates], 1280, shorthandMap, tag);
  return declarationDiff(normal, active, shorthandMap);
}
const transitionTargetsByStyleProperty = Object.freeze({ color: "color", backgroundColor: "background-color", borderColor: "border-color", opacity: "opacity",
  translate: "translate", rotate: "rotate", scale: "scale", transform: "transform", skew: "transform", visibility: "visibility", textDecorationLine: "text-decoration-color" });
function transitionTarget(property) {
  if (property === "backgroundImage" || property.startsWith("animation") || property.startsWith("transition")) return null;
  if (property === "backgroundFilter") return "filter";
  if (property === "clipShape") return "clip-path";
  if (property === "fontSmoothing") return "-webkit-font-smoothing";
  return transitionTargetsByStyleProperty[property] ?? property.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
}
function finalizeTransitionImports(style, nodeId, report) {
  const emitted = new Set();
  const finalize = (values, states, when = []) => {
    if (!values) return;
    const imported = values.__transitionImport;
    delete values.__transitionImport;
    if (!imported || typeof imported !== "object") return;
    const requested = new Set(imported.properties), changed = new Set([...Object.values(states ?? {}).flatMap((declarations) => Object.keys(declarations)),
      ...when.flatMap((declarations) => Object.keys(declarations))].map(transitionTarget).filter(Boolean));
    if (requested.has("all") || [...changed].every((property) => requested.has(property))) {
      const key = `${nodeId}\u0000${imported.pseudo ?? ""}\u0000${imported.source}`;
      if (!emitted.has(key)) {
        emitted.add(key);
        report.rewrites.push(reportItem("transition_shorthand", "対応する状態の遷移を Studio の時間設定に読み替えました", { source: imported.source, nodeId }));
      }
      return;
    }
    for (const [property, value] of Object.entries(imported.values ?? {})) if (same(values[property], value)) delete values[property];
    report.dropped.push(reportItem("unsupported_transition_targets", "状態で変わる CSS と transition の対象が一致しないため落としました", { source: imported.source, nodeId }));
  };
  const nodeWhen = (style.when ?? []).filter((entry) => "node" in entry && !entry.pseudo).map((entry) => entry.declarations);
  finalize(style.base, style.states, nodeWhen);
  for (const entry of style.responsive ?? []) finalize(entry.declarations, style.states, nodeWhen);
  for (const [pseudo, layer] of Object.entries(style.pseudo ?? {})) {
    const pseudoWhen = (style.when ?? []).filter((entry) => "node" in entry && entry.pseudo === pseudo).map((entry) => entry.declarations);
    finalize(layer.base, layer.states, pseudoWhen);
    for (const entry of layer.responsive ?? []) finalize(entry.declarations, layer.states, pseudoWhen);
  }
}
function cssStringContent(value) {
  const match = /^(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)')$/u.exec(value.trim());
  return match ? (match[1] ?? match[2]).replace(/\\([\\'" ])/gu, "$1") : value === "none" || value === "normal" ? "" : value.slice(0, 300);
}
function applyCascade(document, rules, domToPage, rootDomNodes, modules, tokens, keyframes, report) {
  const { selectAll, propertyMap, shorthandMap } = modules, adapter = parse5Adapter(), allElements = elements(document), buckets = new Map(), widths = new Set([0]);
  for (const rule of rules) {
    if (Number.isFinite(rule.media.min) && rule.media.min > 0) widths.add(rule.media.min);
    if (Number.isFinite(rule.media.max) && rule.media.max < 3840) widths.add(rule.media.max + 1);
    let parsed;
    try { parsed = parseSelector(rule.selector, report, rule.source, modules.cssTree); }
    catch { report.dropped.push(reportItem("unsupported_selector", "セレクタを読めないため落としました", { source: rule.source, selector: rule.selector })); continue; }
    if (!parsed) continue;
    if (parsed.selection && rule.media.print) {
      report.dropped.push(reportItem("unsupported_media", "print と ::selection を組み合わせた規則は落としました", { source: rule.source, selector: rule.selector })); continue;
    }
    if (rule.media.print && parsed.state) {
      report.dropped.push(reportItem("unsupported_media_state", "print と動的状態を組み合わせた規則は落としました", { source: rule.source, selector: rule.selector })); continue;
    }
    if (rule.media.hover && parsed.state !== "hover") {
      report.dropped.push(reportItem("hover_media_requires_state", "hover media だけの規則は状態に結び付けられないため落としました", { source: rule.source, selector: rule.selector }));
      continue;
    }
    if (rule.media.reduced) {
      report.warnings.push(reportItem("reduced_motion_handled", "prefers-reduced-motion の animation は既存 renderer が停止します", { source: rule.source, selector: rule.selector }));
      continue;
    }
    const converted = rule.declarations.map((declaration) => {
      const values = convertDeclarations([declaration], propertyMap, tokens, report, rule.source,
        { pseudo: parsed.pseudo, selection: parsed.selection, transitionBase: !parsed.state, keyframes: Object.keys(keyframes), variableNames: modules.variableNames, assetReferences: modules.assetReferences,
          validateValue: modules.validateValue, cssTree: modules.cssTree });
      if (parsed.selection) for (const property of Object.keys(values)) if (!["color", "backgroundColor"].includes(property)) {
        report.dropped.push(reportItem("unsupported_selection_property", "::selection では color と background-color だけを保存できます", { source: rule.source, property: declaration.property }));
        delete values[property];
      }
      return { declaration, values };
    });
    const matches = rule.direct ? [{ node: rule.direct, condition: null }]
      : selectorMatches(parsed, document, allElements, selectAll, adapter, report, rule.source);
    for (const match of matches) {
      const page = domToPage.get(match.node);
      if (!page) continue;
      const conditionPage = match.condition && domToPage.get(match.condition);
      if (parsed.state && conditionPage && conditionPage.id.startsWith("__")) {
        report.dropped.push(reportItem("unsupported_root_state", "html の動的状態を落としました", { source: rule.source, selector: rule.selector })); continue;
      }
      const kind = parsed.selection ? "selection:" : rule.media.print ? `print:${parsed.pseudo ?? ""}`
        : parsed.pseudo && parsed.state && match.condition === match.node ? `pseudoState:${parsed.pseudo}:${parsed.state}`
        : parsed.pseudo && parsed.state && conditionPage ? `whenPseudo:${conditionPage.id}:${parsed.state}:${parsed.pseudo}`
        : parsed.pseudo ? `pseudo:${parsed.pseudo}` : parsed.state && match.condition === match.node ? `state:${parsed.state}`
        : parsed.state && conditionPage ? `when:${conditionPage.id}:${parsed.state}` : "base";
      const key = `${page.id}\u0000${kind}`, list = buckets.get(key) ?? [];
      for (const [index, entry] of converted.entries()) list.push({ declarations: entry.values, important: entry.declaration.important,
        specificity: rule.direct ? 1_000_000_000 : parsed.specificity, order: rule.order * 1000 + index, media: rule.media, tag: page.tag });
      buckets.set(key, list);
    }
  }
  const allWidths = [...widths].filter((width) => width === 0 || width >= 320 && width <= 3840).sort((a, b) => a - b);
  if (allWidths.length > 13 || widths.size !== allWidths.length) report.warnings.push(reportItem("responsive_limit", "保存できない幅条件があります。表示を確認してください"));
  const breakpoints = allWidths.slice(0, 13);
  for (const [dom, page] of domToPage) {
    const rootCandidates = rootDomNodes.includes(dom) ? (buckets.get(`__html\u0000base`) ?? []).map((entry) => ({ ...entry, specificity: -1_000_000_000_000 })) : [];
    const base = [...(buckets.get(`${page.id}\u0000base`) ?? []), ...rootCandidates];
    const style = responsiveStyle(base, breakpoints, shorthandMap, page.tag);
    if (dom.tagName === "div" && page.tag === "dl")
      style.base = { margin: "0", ...(style.base ?? {}) };
    if (page.id === "importRoot") style.base = { minHeight: "100dvh", ...(style.base ?? {}) };
    for (const state of Object.values(DYNAMIC_STATES).concat("open")) {
      const candidates = buckets.get(`${page.id}\u0000state:${state}`) ?? [];
      if (!candidates.length) continue;
      if (candidates.some((entry) => entry.media.min || Number.isFinite(entry.media.max))) report.warnings.push(reportItem("responsive_state_flattened", "幅条件付きの状態スタイルは base の状態へまとめました", { nodeId: page.id, state }));
      const declarations = conditionalDeclarations(base, candidates, shorthandMap, page.tag);
      if (Object.keys(declarations).length) (style.states ??= {})[state] = declarations;
    }
    const supportsPseudo = !VOID_TAGS.has(page.tag);
    for (const pseudo of supportsPseudo ? ["before", "after"] : []) {
      const candidates = buckets.get(`${page.id}\u0000pseudo:${pseudo}`) ?? [];
      if (!candidates.length) continue;
      const responsive = responsiveStyle(candidates, breakpoints, shorthandMap, page.tag);
      const widths = breakpoints.map((width) => winningDeclarations(candidates, width, shorthandMap, page.tag));
      const hasContent = (value) => value !== undefined && value !== "none" && value !== "normal";
      const rawContent = widths.map((values) => values.__content).find(hasContent);
      if (rawContent === undefined) continue;
      if (widths.some((values) => hasContent(values.__content) && values.__content !== rawContent))
        report.warnings.push(reportItem("responsive_pseudo_content", "幅によって異なる擬似要素の内容は最初の値にまとめました", { nodeId: page.id, pseudo }));
      const content = cssStringContent(rawContent);
      if (responsive.base) delete responsive.base.__content;
      for (const entry of responsive.responsive ?? []) delete entry.declarations.__content;
      if (!hasContent(widths[0].__content)) (responsive.base ??= {}).display = "none";
      for (let index = 1; index < widths.length; index++) {
        const displayAt = (values) => hasContent(values.__content) ? values.display ?? "inline" : "none";
        const minWidth = breakpoints[index], entries = responsive.responsive ?? [];
        let entry = entries.find((item) => item.minWidth === minWidth);
        if (displayAt(widths[index - 1]) === displayAt(widths[index]) && !entry?.declarations.display) continue;
        responsive.responsive ??= entries;
        if (!entry) { entry = { minWidth, declarations: {} }; entries.push(entry); }
        entry.declarations.display = displayAt(widths[index]);
      }
      if (responsive.responsive) {
        responsive.responsive = responsive.responsive.filter((entry) => Object.keys(entry.declarations).length).sort((a, b) => a.minWidth - b.minWidth);
        if (!responsive.responsive.length) delete responsive.responsive;
      }
      (style.pseudo ??= {})[pseudo] = { content, ...responsive };
    }
    for (const pseudo of supportsPseudo ? ["before", "after"] : []) for (const state of new Set(Object.values(DYNAMIC_STATES).concat("open"))) {
      const candidates = buckets.get(`${page.id}\u0000pseudoState:${pseudo}:${state}`) ?? [];
      if (!candidates.length) continue;
      if (!style.pseudo?.[pseudo]) continue;
      const pseudoBase = buckets.get(`${page.id}\u0000pseudo:${pseudo}`) ?? [];
      const declarations = conditionalDeclarations(pseudoBase, candidates, shorthandMap, page.tag);
      delete declarations.__content;
      if (Object.keys(declarations).length) {
        const layer = (style.pseudo ??= {})[pseudo] ??= { content: "" };
        (layer.states ??= {})[state] = declarations;
      }
    }
    for (const [key, candidates] of buckets) {
      const pseudoPrefix = `${page.id}\u0000whenPseudo:`;
      if (key.startsWith(pseudoPrefix)) {
        if (!supportsPseudo) continue;
        const [node, state, pseudo] = key.slice(pseudoPrefix.length).split(":");
        if (!style.pseudo?.[pseudo]) continue;
        const pseudoBase = buckets.get(`${page.id}\u0000pseudo:${pseudo}`) ?? [];
        const declarations = conditionalDeclarations(pseudoBase, candidates, shorthandMap, page.tag);
        const content = declarations.__content;
        delete declarations.__content;
        if (Object.keys(declarations).length && (style.when?.length ?? 0) < 16) {
          ((style.pseudo ??= {})[pseudo] ??= { content: cssStringContent(content ?? "") });
          (style.when ??= []).push({ node, state, pseudo, declarations });
        }
        else if (Object.keys(declarations).length) report.dropped.push(reportItem("when_limit", "when の上限を超えた規則を落としました", { nodeId: page.id }));
        continue;
      }
      const prefix = `${page.id}\u0000when:`;
      if (!key.startsWith(prefix)) continue;
      const [node, state] = key.slice(prefix.length).split(":");
      if (candidates.some((entry) => entry.media.min || Number.isFinite(entry.media.max))) report.warnings.push(reportItem("responsive_when_flattened", "幅条件付きの when は base へまとめました", { nodeId: page.id }));
      const declarations = conditionalDeclarations(base, candidates, shorthandMap, page.tag);
      if (Object.keys(declarations).length && (style.when?.length ?? 0) < 16) (style.when ??= []).push({ node, state, declarations });
      else if (Object.keys(declarations).length) report.dropped.push(reportItem("when_limit", "when の上限を超えた規則を落としました", { nodeId: page.id }));
    }
    for (const kind of ["print", "selection"]) for (const pseudo of kind === "print" ? ["", "before", "after"] : [""]) {
      const candidates = buckets.get(`${page.id}\u0000${kind}:${pseudo}`) ?? [];
      if (!candidates.length) continue;
      if (candidates.some((entry) => entry.media.min || Number.isFinite(entry.media.max))) {
        report.dropped.push(reportItem("unsupported_media", "表示幅を含む印刷条件は表現できないため落としました", { nodeId: page.id })); continue;
      }
      const declarations = winningDeclarations(candidates, 1280, shorthandMap, page.tag);
      if (Object.hasOwn(declarations, "__content")) {
        delete declarations.__content;
        report.dropped.push(reportItem("unsupported_print_pseudo_content", "印刷時の擬似要素 content は取り込めません", { nodeId: page.id, pseudo }));
      }
      if (!Object.keys(declarations).length) continue;
      if (pseudo) (style.pseudo ??= {})[pseudo] ??= { content: "" };
      if ((style.when?.length ?? 0) < 16) (style.when ??= []).push({ media: kind, ...(pseudo ? { pseudo } : {}), declarations });
      else report.dropped.push(reportItem("when_limit", "when の上限を超えた規則を落としました", { nodeId: page.id }));
    }
    finalizeTransitionImports(style, page.id, report);
    if (Object.keys(style).length) page.style = style;
  }
  return breakpoints;
}

function convertAttrs(dom, tag, report) {
  const output = {};
  for (const { name: raw, value } of dom.attrs ?? []) {
    if (raw === "class" || raw === "style") continue;
    const name = ATTR_MAP[raw] ?? raw;
    if (dom.tagName !== tag && !["id", "title", "lang", "dir", "role", "hidden", "tabIndex"].includes(name)
      && !/^(?:data-|aria-)/u.test(name)) {
      report.dropped.push(reportItem("rewritten_attribute", "読み替えた要素に使えない属性を落としました", { tag: dom.tagName, attribute: raw }));
      continue;
    }
    // 空の path はスクリプトが後から描画する場合がある。保存契約では空の d を省く。
    if (tag === "path" && name === "d" && !value.trim()) {
      report.rewrites.push(reportItem("empty_svg_path", "空の SVG path の d 属性を省きました", { tag }));
      continue;
    }
    if (name.startsWith("data-")) {
      if (/^data-(?!nw(?:-|$))[a-z][a-z0-9-]{0,40}$/u.test(name)) output[name] = value;
      else report.dropped.push(reportItem("invalid_data_attribute", "保存できない data 属性を落としました", { attribute: name }));
      continue;
    }
    if (!ATTR_NAMES.has(name)) { report.dropped.push(reportItem("unsupported_attribute", "保存契約に無い属性を落としました", { tag, attribute: raw })); continue; }
    if (BOOLEAN_ATTRS.has(name)) output[name] = true;
    else if (NUMBER_ATTRS.has(name) && /^-?\d+$/u.test(value)) output[name] = Number(value);
    else output[name] = value;
  }
  if (tag === "button" && output.type === undefined) output.type = "button";
  return output;
}
function rewritePageLinks(domToPage, htmlFiles) {
  const paths = new Map(htmlFiles.map(({ name }) => {
    const stem = basename(name, extname(name));
    return [name, stem.toLowerCase() === "index" ? "/" : `/${safeName(stem, "imported-page")}`];
  }));
  for (const [dom, page] of domToPage) {
    const href = page.attrs?.href;
    if (typeof href !== "string" || /^(?:#|[a-z][a-z0-9+.-]*:|\/\/)/iu.test(href)) continue;
    let url, path;
    try { url = new URL(href, "https://import.invalid/"); path = decodeURIComponent(url.pathname.slice(1)); }
    catch { throw new ImportFailure("import_invalid_link", href); }
    const target = paths.get(path) ?? (path === "" && paths.has("index.html") ? "/" : null);
    if (target) page.attrs.href = `${target}${url.search}${url.hash}`;
    else if (/\.html?$/iu.test(path)) throw new ImportFailure("import_missing_file", path);
    else if (!href.startsWith("/")) throw new ImportFailure("import_invalid_link", href);
  }
}
function mapIframeDescriptor(dom, normalizeEmbedSource) {
  if (dom.tagName !== "iframe") return null;
  const source = attr(dom, "src");
  if (!source) return null;
  try {
    const rawTitle = attr(dom, "title")?.replace(/[\u0000-\u001f\u007f]/gu, " ").trim();
    return { provider: "map", title: rawTitle && rawTitle.length <= 160 ? rawTitle : "地図", source: normalizeEmbedSource("map", source) };
  } catch { return null; }
}
function buildNodes(body, report, normalizeEmbedSource) {
  const domToPage = new Map(), used = new Set(), inlineRules = [], assetUses = [];
  let sequence = 0;
  const idFor = (dom, tag) => {
    const htmlId = attr(dom, "id"), base = htmlId && IDENTIFIER.test(htmlId) ? htmlId : `${tag}-${++sequence}`;
    let id = base, index = 2;
    while (used.has(id)) id = `${base.slice(0, 72)}-${index++}`;
    used.add(id); return id;
  };
  const visit = (dom, parentTag, groupedDefinition = false) => {
    if (dom.nodeName === "#text") return { type: "text", text: dom.value };
    if (!dom.tagName || ["style", "script", "link", "meta", "title", "base", "noscript", "template"].includes(dom.tagName)) return null;
    const mapEmbed = PHRASING_PARENTS.has(parentTag) ? null : mapIframeDescriptor(dom, normalizeEmbedSource);
    let tag = mapEmbed ? "div" : dom.tagName;
    const groupedList = tag === "dl" && (dom.childNodes ?? []).some((child) => child.tagName === "div")
      && (dom.childNodes ?? []).every((child) => !child.tagName || child.tagName === "div");
    if (groupedList || groupedDefinition) {
      tag = groupedList ? "div" : "dl";
      report.rewrites.push(reportItem("grouped_definition_list", "定義リストのグループを保存可能な構造に読み替えました", { tag: dom.tagName, replacement: tag }));
    }
    if (mapEmbed) report.rewrites.push(reportItem("google_maps_iframe", "Google Maps iframe を管理対象の地図に変換しました", { tag: "iframe", replacement: "embed:map" }));
    if (!FLOW_TAGS.has(tag)) {
      const replacement = PHRASING_PARENTS.has(parentTag) ? "span" : "div";
      report.rewrites.push(reportItem("tag_rewritten", `<${tag}> を <${replacement}> に読み替えました`, { tag, replacement }));
      tag = replacement;
    }
    const attrDom = mapEmbed ? { ...dom, attrs: (dom.attrs ?? []).filter(({ name }) => !["src", "width", "height", "loading", "referrerpolicy", "sandbox", "allow", "allowfullscreen"].includes(name)) } : dom;
    const id = idFor(dom, tag), attrs = convertAttrs(attrDom, tag, report), page = { type: "element", id, tag, children: [] };
    if (Object.keys(attrs).length) page.attrs = attrs;
    if (mapEmbed) page.embed = mapEmbed;
    const style = attr(dom, "style");
    if (style?.trim()) inlineRules.push({ dom, source: "inline style", css: style });
    if (tag === "img" || tag === "source" || tag === "video") {
      let name = tag === "source" && attr(dom, "srcset") ? "srcset" : "src", source = attr(dom, name);
      const srcset = attr(dom, "srcset");
      if (srcset && (tag === "source" || !source)) {
        const first = srcset.trim().split(/\s+/u)[0];
        source = first?.startsWith("data:") ? first : first?.split(",")[0];
        name = "srcset";
        if (/\s|,(?![^,]*$)/u.test(srcset.trim())) report.warnings.push(reportItem("srcset_reduced", "srcset は先頭の画像を使います。候補の確認が必要です", { tag }));
      }
      if (source && (source.startsWith("data:") || localReference(source))) {
        assetUses.push({ dom, page, original: source, tag, attr: ATTR_MAP[name] ?? name });
        if (tag === "img" && page.attrs?.srcSet) {
          delete page.attrs.srcSet;
          report.warnings.push(reportItem("srcset_reduced", "ローカル画像は src を使います。srcset の候補を確認してください", { tag }));
        }
      }
    }
    domToPage.set(dom, page);
    if (!mapEmbed && !VOID_TAGS.has(tag)) page.children = (dom.childNodes ?? []).map((child) => visit(child, tag, groupedList && child.tagName === "div")).filter(Boolean);
    return page;
  };
  const root = { type: "element", id: "importRoot", tag: "div", children: (body?.childNodes ?? []).map((child) => visit(child)).filter(Boolean) };
  domToPage.set(body, root);
  return { root, domToPage, inlineRules, assetUses };
}

const GOOGLE_FONTS_ORIGIN = "https://fonts.gstatic.com";
const GOOGLE_FONTS_CSS_LIMIT = 512 * 1024;
const GOOGLE_FONTS_MAX_LINKS = 8;
function parsedUrl(value) { try { return new URL(value); } catch { return null; } }
function isGoogleFontsHost(value) { return parsedUrl(value)?.hostname === "fonts.googleapis.com"; }
function googleFontsCss2Url(value) {
  if (typeof value !== "string" || value.length > 4096) return null;
  const url = parsedUrl(value);
  if (!url || url.protocol !== "https:" || url.hostname !== "fonts.googleapis.com" || url.port || url.username || url.password
    || url.pathname !== "/css2" || url.hash || !url.searchParams.has("family")) return null;
  return url;
}
function googleFontFamiliesFromUrls(urls) {
  return new Set(urls.flatMap((value) => {
    const url = googleFontsCss2Url(value);
    return url ? url.searchParams.getAll("family").map((family) => family.split(":", 1)[0].replace(/\s+/gu, " ").trim().toLowerCase()) : [];
  }));
}
function splitCssList(value) {
  const result = [];
  let start = 0, depth = 0, quote = "", escaped = false;
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (escaped) { escaped = false; continue; }
    if (character === "\\") { escaped = true; continue; }
    if (quote) { if (character === quote) quote = ""; continue; }
    if (character === "'" || character === '"') { quote = character; continue; }
    if (character === "(") depth++;
    else if (character === ")") { if (--depth < 0) return []; }
    else if (character === "," && depth === 0) { result.push(value.slice(start, index).trim()); start = index + 1; }
  }
  if (quote || depth !== 0 || escaped) return [];
  result.push(value.slice(start).trim());
  return result.filter(Boolean);
}
function unquoteCssFamily(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && (trimmed[0] === "'" || trimmed[0] === '"') && trimmed.at(-1) === trimmed[0])
    return trimmed.slice(1, -1).replace(/\\([\\'"(),])/gu, "$1");
  return trimmed;
}
function resolveTokenValue(value, tokens, depth = 0) {
  if (depth > 8 || !isRecord(value) || typeof value.token !== "string") return value;
  const token = tokens[value.token];
  return token ? resolveTokenValue(token.value, tokens, depth + 1) : value;
}
function cssWide(value) { return ["inherit", "initial", "revert", "revert-layer", "unset"].includes(value.toLowerCase()); }
function fontFamilies(value, inherited, tokens) {
  if (value === undefined) return inherited;
  const resolved = resolveTokenValue(value, tokens), text = typeof resolved === "string" ? resolved : typeof resolved === "number" ? String(resolved) : "";
  if (["inherit", "unset", "revert"].includes(text.trim().toLowerCase())) return inherited;
  if (cssWide(text.trim())) return [];
  return splitCssList(text).map(unquoteCssFamily).filter(Boolean);
}
function fontWeight(value, inherited, tokens) {
  if (value === undefined) return inherited;
  const resolved = resolveTokenValue(value, tokens), text = String(resolved ?? "").trim().toLowerCase();
  if (["inherit", "unset", "revert"].includes(text)) return inherited;
  if (cssWide(text)) return 400;
  if (text === "normal") return 400;
  if (text === "bold") return 700;
  if (text === "bolder" || text === "lighter") return null;
  const number = Number(text);
  return Number.isFinite(number) && number >= 1 && number <= 1000 ? number : null;
}
function fontStyle(value, inherited, tokens) {
  if (value === undefined) return inherited;
  const resolved = resolveTokenValue(value, tokens), text = String(resolved ?? "").trim().toLowerCase();
  if (["inherit", "unset", "revert"].includes(text)) return inherited;
  if (cssWide(text)) return "normal";
  if (text === "normal") return "normal";
  if (text === "italic" || text.startsWith("oblique")) return "italic";
  return null;
}
function collectPageFontUses(root, tokens) {
  const uses = new Map();
  const add = ({ families, weight, style }) => {
    for (const family of families) {
      const name = family.replace(/\s+/gu, " ").toLowerCase();
      if (!name) continue;
      const entries = uses.get(name) ?? [];
      if (!entries.some((entry) => entry.weight === weight && entry.style === style)) entries.push({ weight, style });
      uses.set(name, entries);
    }
  };
  const declarations = (value, inherited) => {
    const next = { families: fontFamilies(value?.fontFamily, inherited.families, tokens),
      weight: fontWeight(value?.fontWeight, inherited.weight, tokens), style: fontStyle(value?.fontStyle, inherited.style, tokens) };
    add(next);
    return next;
  };
  const widths = new Set([0]);
  const collectWidths = (node) => {
    if (!isRecord(node) || node.type === "text") return;
    for (const entry of node.style?.responsive ?? []) if (Number.isFinite(entry?.minWidth)) widths.add(entry.minWidth);
    for (const pseudo of Object.values(node.style?.pseudo ?? {})) for (const entry of pseudo?.responsive ?? [])
      if (Number.isFinite(entry?.minWidth)) widths.add(entry.minWidth);
    for (const child of node.children ?? []) collectWidths(child);
  };
  const atWidth = (style, inherited, width) => {
    let current = declarations(style?.base, inherited);
    for (const entry of [...(style?.responsive ?? [])].sort((left, right) => left.minWidth - right.minWidth))
      if (entry.minWidth <= width) current = declarations(entry.declarations, current);
    return current;
  };
  const visit = (node, inherited, width) => {
    if (!isRecord(node) || node.type === "text") return;
    const style = node.style ?? {}, base = atWidth(style, inherited, width);
    for (const entry of Object.values(style.states ?? {})) declarations(entry, base);
    for (const entry of style.when ?? []) if (!entry.pseudo) declarations(entry.declarations, base);
    for (const [name, pseudo] of Object.entries(style.pseudo ?? {})) {
      const pseudoBase = atWidth(pseudo, base, width);
      for (const entry of Object.values(pseudo.states ?? {})) declarations(entry, pseudoBase);
      for (const entry of style.when ?? []) if (entry.pseudo === name) declarations(entry.declarations, pseudoBase);
    }
    for (const child of node.children ?? []) visit(child, base, width);
  };
  collectWidths(root);
  for (const width of [...widths].sort((left, right) => left - right)) visit(root, { families: [], weight: 400, style: "normal" }, width);
  return uses;
}
function normalizeFontFaceWeight(value) {
  if (value === undefined) return 400;
  const text = value.trim().toLowerCase();
  if (text === "normal") return 400;
  if (text === "bold") return 700;
  const match = /^(\d{1,4})(?:\s+(\d{1,4}))?$/u.exec(text);
  if (!match) return null;
  const start = Number(match[1]), end = Number(match[2] ?? match[1]);
  if (start < 1 || end > 1000 || start > end) return null;
  return match[2] ? `${start} ${end}` : start;
}
function fontFaceWeightRange(value) {
  if (typeof value === "number") return [value, value];
  const parts = String(value ?? "400").split(/\s+/u).map(Number);
  return parts.length > 0 && parts.length <= 2 && parts.every(Number.isFinite) ? [parts[0], parts[1] ?? parts[0]] : null;
}
function googleFontUrl(value) {
  const url = parsedUrl(value);
  return url && url.protocol === "https:" && url.hostname === "fonts.gstatic.com" && !url.port && !url.username && !url.password
    && !url.hash && url.pathname.toLowerCase().endsWith(".woff2") ? url.href : null;
}
function googleFontFaces(css, cssTree) {
  const ast = cssTree.parse(css, { positions: true }), faces = [];
  cssTree.walk(ast, { visit: "Atrule", enter(node) {
    if (node.name.toLowerCase() !== "font-face" || !node.block) return;
    const descriptors = {};
    node.block.children?.forEach((entry) => { if (entry.type === "Declaration") descriptors[entry.property.toLowerCase()] = cssTree.generate(entry.value).trim(); });
    const family = unquoteCssFamily(descriptors["font-family"] ?? "");
    const weight = normalizeFontFaceWeight(descriptors["font-weight"]);
    const style = descriptors["font-style"] ?? "normal", display = descriptors["font-display"];
    const ranges = [];
    try { cssTree.walk(cssTree.parse(descriptors.src ?? "", { context: "value" }), { visit: "Url", enter(url) { const safe = googleFontUrl(url.value); if (safe) ranges.push(safe); } }); } catch { /* 壊れた src は登録しない */ }
    const source = ranges[0];
    if (!/^[A-Za-z][A-Za-z0-9 -]{0,79}$/u.test(family) || weight === null || !["normal", "italic"].includes(style)
      || display !== undefined && !["auto", "block", "swap", "fallback", "optional"].includes(display) || !source) return;
    faces.push({ family, sources: [{ url: source, format: "woff2" }], style, ...(weight === undefined ? {} : { weight }),
      ...(display === undefined ? {} : { display }), ...(descriptors["unicode-range"] === undefined ? {} : { unicodeRange: descriptors["unicode-range"] }) });
  } });
  return faces;
}
async function readGoogleFontCss(url, deps) {
  const fetcher = deps.fetch ?? globalThis.fetch;
  if (typeof fetcher !== "function") throw new Error("fetch unavailable");
  const response = await fetcher(url, { method: "GET", credentials: "omit", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(15_000),
    headers: { Accept: "text/css", "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36" } });
  if (!response || response.status !== 200 || !response.ok) throw new Error("font stylesheet response rejected");
  const contentType = response.headers?.get?.("content-type");
  if (contentType && !/^text\/css(?:\s*;|$)/iu.test(contentType)) throw new Error("font stylesheet content type rejected");
  const length = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(length) && length > GOOGLE_FONTS_CSS_LIMIT) throw new Error("font stylesheet too large");
  const chunks = [];
  if (response.body?.getReader) {
    const reader = response.body.getReader(); let size = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > GOOGLE_FONTS_CSS_LIMIT) { await reader.cancel(); throw new Error("font stylesheet too large"); }
      chunks.push(value);
    }
  } else if (response.arrayBuffer) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > GOOGLE_FONTS_CSS_LIMIT) throw new Error("font stylesheet too large");
    chunks.push(bytes);
  } else throw new Error("font stylesheet body missing");
  const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0), bytes = new Uint8Array(size);
  let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}
async function collectGoogleFontFaces(urls, pageRoot, tokens, cssTree, deps, report) {
  if (!urls.length) return [];
  const linkedFamilies = googleFontFamiliesFromUrls(urls), pageUses = collectPageFontUses(pageRoot, tokens);
  const uses = new Map([...pageUses].filter(([family]) => linkedFamilies.has(family)));
  if (!uses.size) return [];
  const unique = [...new Set(urls)];
  if (unique.length > GOOGLE_FONTS_MAX_LINKS) report.warnings.push(reportItem("google_font_link_limit", "Google Fonts の CSS2 リンクが多いため、先頭8件だけ確認しました"));
  const result = [], seen = new Set();
  for (const href of unique.slice(0, GOOGLE_FONTS_MAX_LINKS)) {
    const url = googleFontsCss2Url(href);
    if (!url) { report.warnings.push(reportItem("google_font_requires_registration", "安全な Google Fonts CSS2 URL として確認できませんでした", { href })); continue; }
    try {
      const faces = googleFontFaces(await readGoogleFontCss(url.href, deps), cssTree);
      for (const face of faces) {
        const name = face.family.replace(/\s+/gu, " ").toLowerCase(), requested = uses.get(name);
        if (!requested) continue;
        const [minWeight, maxWeight] = fontFaceWeightRange(face.weight);
        if (!requested.some((entry) => (entry.weight === null || entry.weight >= minWeight && entry.weight <= maxWeight)
          && (entry.style === null || entry.style === face.style))) continue;
        const key = JSON.stringify(face);
        if (!seen.has(key)) { seen.add(key); result.push(face); }
      }
      if (!faces.length) report.warnings.push(reportItem("google_font_requires_registration", "CSS2 の書体面を読み取れませんでした", { href }));
    } catch { report.warnings.push(reportItem("google_font_requires_registration", "Google Fonts を自動登録できませんでした", { href })); }
  }
  for (const [family, requested] of uses) for (const use of requested) {
    const found = result.some((face) => face.family.replace(/\s+/gu, " ").toLowerCase() === family
      && (use.weight === null || (() => { const [min, max] = fontFaceWeightRange(face.weight); return use.weight >= min && use.weight <= max; })())
      && (use.style === null || face.style === use.style));
    if (!found) report.warnings.push(reportItem("google_font_requires_registration", "ページで使う書体面が CSS2 に見つかりませんでした", { family, weight: use.weight, style: use.style }));
  }
  return result;
}

async function collectSources(inputRoot, document, cssTree, propertyMap, report, existingTokens = {}) {
  const rules = [], keyframes = {}, rawCss = [], fontStylesheets = [], variableNames = new Map(), tokens = {}, tokenNames = new Set(Object.keys(existingTokens));
  for (const link of elements(document).filter((node) => node.tagName === "style" || node.tagName === "link" && /(?:^|\s)stylesheet(?:\s|$)/iu.test(attr(node, "rel") ?? ""))) {
    if (link.tagName === "style") { rawCss.push({ source: "<style>", css: textContent(link) }); continue; }
    const href = attr(link, "href") ?? "", path = localReference(href);
    if (!path) {
      if (isGoogleFontsHost(href)) {
        if (googleFontsCss2Url(href)) fontStylesheets.push(href);
        else report.warnings.push(reportItem("google_font_requires_registration", "Google Fonts の CSS2 リンクだけを自動登録できます", { href }));
        continue;
      }
      report.warnings.push(reportItem("remote_stylesheet", "外部 stylesheet は取り込まず報告だけにしました", { href })); continue;
    }
    rawCss.push({ source: path, css: await readUtf8(inputRoot, path) });
  }
  const asts = [];
  for (const entry of rawCss) {
    let ast;
    try { ast = cssTree.parse(entry.css, { positions: true }); }
    catch (error) { throw new ImportFailure("import_invalid_css", `${entry.source}: ${String(error instanceof Error ? error.message : error).slice(0, 300)}`); }
    asts.push({ ...entry, ast });
  }
  for (const { ast } of asts) ast.children?.forEach((node) => {
    if (node.type !== "Rule") return;
    const selectors = splitSelectors(node.prelude, cssTree);
    if (!selectors.some((selector) => /(^|,)\s*:root(?:\b|\s|\{|$)/u.test(selector))) return;
    for (const declaration of declarationsFromBlock(node.block, cssTree, report, ":root")) if (declaration.property.startsWith("--")) {
      const preferred = cssTokenName(declaration.property, new Set());
      const type = inferTokenType(preferred, declaration.value, cssTree), existing = existingTokens[preferred];
      const reusable = existing?.type === type && existing.value === declaration.value;
      const name = variableNames.get(declaration.property) ?? (reusable ? preferred : cssTokenName(declaration.property, tokenNames));
      variableNames.set(declaration.property, name);
      tokens[name] = reusable ? existing : { type, value: declaration.value };
    }
  });
  for (const token of Object.values(tokens)) if (typeof token.value === "string") token.value = replaceVariables(token.value, variableNames);
  for (const entry of asts) walkCss(entry.ast, cssTree, propertyMap, tokens, report, entry.source, rules, keyframes, variableNames);
  return { rules, keyframes, tokens, variableNames, fontStylesheets };
}
async function collectScripts(inputRoot, document, pageId, report) {
  const chunks = [];
  for (const script of elements(document).filter((node) => node.tagName === "script")) {
    const type = (attr(script, "type") ?? "").trim().toLowerCase();
    if (type && !["text/javascript", "application/javascript", "module"].includes(type)) { report.dropped.push(reportItem("unsupported_script_type", "実行 JavaScript でない script を落としました", { type })); continue; }
    const src = attr(script, "src");
    if (src) {
      const path = localReference(src);
      if (!path) { report.warnings.push(reportItem("remote_script", "外部 script は登録せず報告だけにしました", { src })); continue; }
      chunks.push(await readUtf8(inputRoot, path));
    } else chunks.push(textContent(script));
    if (type !== "module") report.warnings.push(reportItem("script_module_semantics", "登録 script は module として読み込まれます。元の script の実行順と変数の範囲を確認してください"));
  }
  const source = chunks.filter((value) => value.trim()).join("\n;\n");
  if (!source) return null;
  const classSelectors = [...source.matchAll(/(?:querySelector(?:All)?|matches|closest)\(\s*['"]([^'"]*\.[^'"]+)['"]|classList\.(?:add|remove|toggle|contains)\(\s*['"]([^'"]+)['"]/gu)]
    .map((match) => match[1] ?? `.${match[2]}`);
  for (const selector of [...new Set(classSelectors)]) report.warnings.push(reportItem("script_class_dependency", "JavaScript の class 依存を data-* へ置き換えてください", { selector }));
  let name = `${pageId.toLowerCase().replace(/[^a-z0-9-]+/gu, "-")}-import`.replace(/^-+/u, "");
  if (!SCRIPT_NAME.test(name)) {
    const prefix = name.replace(/^[^a-z]+/u, "").slice(0, 27).replace(/-+$/u, "") || "page";
    name = `${prefix}-${sha256(pageId).slice(0, 8)}`;
  }
  return { name, source: `${source.trim()}\n`, sha256: sha256(`${source.trim()}\n`), bytes: Buffer.byteLength(`${source.trim()}\n`) };
}
function pageMetadata(document, pageId, report) {
  const head = findElement(document, "head"), title = (head ? elements(head).find((node) => node.tagName === "title") : null);
  const meta = {};
  for (const node of head ? elements(head).filter((entry) => entry.tagName === "meta") : []) {
    const attrs = attributes(node), name = (attrs.name ?? "").toLowerCase(), content = attrs.content ?? "";
    if (name === "description" && content.trim()) meta.description = content.slice(0, 500);
    if (name === "robots" && /(?:^|,)\s*noindex\b/iu.test(content)) meta.noindex = true;
  }
  for (const node of head ? elements(head).filter((entry) => entry.tagName === "link") : []) {
    const rel = (attr(node, "rel") ?? "").toLowerCase(), href = attr(node, "href") ?? "";
    if (/icon/u.test(rel)) report.warnings.push(reportItem("favicon_requires_review", "favicon は取込後に確認して登録してください", { href }));
  }
  const value = textContent(title ?? {}).trim() || pageId;
  return { title: value.slice(0, 300), ...(Object.keys(meta).length ? { meta } : {}) };
}
async function inspectWorkspace(outRoot, deps) {
  const statePath = await assertPlainPath(outRoot, ".niho/state.json"), stateInfo = await lstat(statePath).catch(() => null);
  if (!stateInfo?.isFile() || stateInfo.isSymbolicLink()) throw new ImportFailure("sync_state_missing");
  let state, styles, context;
  try { state = JSON.parse(await readFile(statePath, "utf8")); }
  catch { throw new ImportFailure("sync_state_invalid"); }
  if (!isRecord(state) || state.formatVersion !== 1 || state.siteId !== deps.siteId || state.origin !== deps.origin || !isRecord(state.files)) throw new ImportFailure("sync_state_invalid");
  try { styles = JSON.parse(await readFile(await assertPlainPath(outRoot, "site/styles.json"), "utf8")); }
  catch { throw new ImportFailure("import_styles_missing"); }
  try { context = JSON.parse(await readFile(await assertPlainPath(outRoot, ".niho/context.json"), "utf8")); }
  catch { context = { formatVersion: 1, siteId: deps.siteId, pages: [], publicPaths: [] }; }
  if (!isRecord(styles) || !isRecord(context)) throw new ImportFailure("import_workspace_invalid");
  return { state, styles, context };
}
async function initialHome(outRoot, workspace) {
  const pages = workspace.context.pages ?? [];
  if (pages.length !== 1 || pages[0].pageId !== "home" || pages[0].path !== "/" || pages[0].published !== false) return false;
  const path = `pages/${pages[0].locale}/home.json`, entry = workspace.state.files[path];
  if (!entry || entry.kind !== "page") return false;
  try {
    const document = JSON.parse(await readFile(await assertPlainPath(outRoot, path), "utf8"));
    if (sha256(canonical(document)) !== entry.hash || document.revision !== 1 || document.meta || document.textStyles || document.keyframes
      || Object.keys(document.tokens ?? {}).length) return false;
    const [main] = document.body ?? [], [heading] = main?.children ?? [], [text] = heading?.children ?? [];
    const plain = (node, keys) => node && Object.keys(node).every((key) => keys.includes(key));
    return document.body.length === 1 && plain(main, ["type", "id", "tag", "children"]) && main.type === "element" && main.id === "main" && main.tag === "main"
      && main.children.length === 1 && plain(heading, ["type", "id", "tag", "children"]) && heading.type === "element" && heading.id === "heading" && heading.tag === "h1"
      && heading.children.length === 1 && plain(text, ["type", "text"]) && text.type === "text" && text.text === document.title;
  } catch { return false; }
}
function mergeDefinitions(styles, additions, script) {
  const next = structuredClone(styles);
  for (const [field, values] of [["tokens", additions.tokens], ["keyframes", additions.keyframes]]) {
    next[field] ??= {};
    for (const [name, value] of Object.entries(values)) {
      if (Object.hasOwn(next[field], name) && !same(next[field][name], value)) throw new ImportFailure("import_definition_conflict", `${field}.${name}`);
      next[field][name] = value;
    }
    if (!Object.keys(next[field]).length) delete next[field];
  }
  if (additions.fonts?.length) next.fonts = [...(next.fonts ?? []), ...additions.fonts];
  if (script) {
    next.scripts ??= [];
    const named = next.scripts.find((entry) => entry?.name === script.name);
    if (named && named.sha256 !== script.sha256) throw new ImportFailure("import_script_conflict", script.name);
    const found = named ?? next.scripts.find((entry) => entry?.sha256 === script.sha256);
    if (found) {
      script.name = found.name;
      script.reused = true;
      if (found.pages && !found.pages.includes(additions.pageId)) found.pages.push(additions.pageId);
    } else next.scripts.push({ name: script.name, sha256: script.sha256, bytes: script.bytes, pages: [additions.pageId] });
  }
  return next;
}

function fontFaceIdentity(face) {
  const [min, max] = fontFaceWeightRange(face.weight);
  return `${face.family.replace(/\s+/gu, " ").toLowerCase()}\u0000${face.style ?? "normal"}\u0000${min}-${max}\u0000${(face.unicodeRange ?? "").toLowerCase()}`;
}
function sameFontSource(left, right) {
  return Array.isArray(left?.sources) && left.sources.length === right.sources.length
    && right.sources.every((source, index) => left.sources[index]?.url === source.url && left.sources[index]?.format === source.format);
}
async function prepareGoogleFontImport(outRoot, styles, candidates, report) {
  if (!candidates.length) return { fonts: [], publicJson: null, publicChanged: false };
  let publicJson;
  try { publicJson = JSON.parse(await readFile(await assertPlainPath(outRoot, "site/public.json"), "utf8")); }
  catch { report.warnings.push(reportItem("google_font_requires_registration", "site/public.json を読み取れず、書体の配信元を登録できませんでした")); return { fonts: [], publicJson: null, publicChanged: false }; }
  if (!isRecord(publicJson) || !isRecord(publicJson.origins) || !Array.isArray(publicJson.origins.resourceOrigins)
    || !publicJson.origins.resourceOrigins.every((value) => typeof value === "string")) {
    report.warnings.push(reportItem("google_font_requires_registration", "site/public.json の配信元設定が読めず、書体を登録できませんでした"));
    return { fonts: [], publicJson: null, publicChanged: false };
  }
  const { parseSiteFontFace, SITE_FONT_LIMITS } = await import("../dist/site-fonts.js");
  const existing = styles.fonts ?? [], additions = [], retained = [], identities = new Map(existing.map((face) => [fontFaceIdentity(face), face]));
  let skipped = 0;
  for (const [index, candidate] of candidates.entries()) {
    let face;
    try { face = parseSiteFontFace(candidate, `import-html.googleFonts[${index}]`); }
    catch { skipped++; continue; }
    const key = fontFaceIdentity(face), old = identities.get(key);
    if (old) {
      if (sameFontSource(old, face)) retained.push(old);
      else skipped++;
      continue;
    }
    if (existing.length + additions.length >= SITE_FONT_LIMITS.faces) { skipped++; continue; }
    identities.set(key, face); additions.push(face); retained.push(face);
  }
  if (skipped) report.warnings.push(reportItem("google_font_face_limit_or_conflict", "上限または既存の書体面と重なる指定を一部登録しませんでした", { skipped }));
  const usesGoogleFonts = retained.some((face) => face.sources?.some((source) => source.url.startsWith(`${GOOGLE_FONTS_ORIGIN}/`)));
  if (!usesGoogleFonts) return { fonts: [], publicJson: null, publicChanged: false };
  if (additions.length) report.rewrites.push(reportItem("google_fonts_registered", "ページで使う Google Fonts の書体面を自動登録しました", { faces: additions.length }));
  const hasOrigin = publicJson.origins.resourceOrigins.includes(GOOGLE_FONTS_ORIGIN);
  if (!hasOrigin) publicJson.origins.resourceOrigins = [...publicJson.origins.resourceOrigins, GOOGLE_FONTS_ORIGIN];
  return { fonts: additions, publicJson, publicChanged: !hasOrigin };
}

async function runImportSingle(inputDirectory, outDirectory, options, deps) {
  if (!inputDirectory || !outDirectory || !LOCALE.test(options.locale ?? "")) throw new ImportFailure("invalid_arguments");
  const inputRoot = resolve(inputDirectory), outRoot = resolve(outDirectory);
  const inputInfo = await stat(inputRoot).catch(() => null), outInfo = await stat(outRoot).catch(() => null);
  if (!inputInfo?.isDirectory() || (await lstat(inputRoot)).isSymbolicLink()) throw new ImportFailure("import_input_missing");
  if (!outInfo?.isDirectory() || (await lstat(outRoot)).isSymbolicLink()) throw new ImportFailure("sync_state_missing");
  const entries = await readdir(inputRoot, { withFileTypes: true });
  if (entries.length > MAX_FILES || entries.some((entry) => entry.isSymbolicLink())) throw new ImportFailure("import_unsafe_input");
  const htmlFiles = entries.filter((entry) => entry.isFile() && /\.html?$/iu.test(entry.name));
  const selected = options.htmlName ? htmlFiles.find((entry) => entry.name === options.htmlName) : htmlFiles.length === 1 ? htmlFiles[0] : null;
  if (!selected) throw new ImportFailure("import_html_count", "入力ディレクトリ直下に HTML を置いてください");
  const htmlName = selected.name, stem = basename(htmlName, extname(htmlName)), locale = options.locale;
  const workspace = await inspectWorkspace(outRoot, deps);
  const freshHome = options.initialHome ?? await initialHome(outRoot, workspace);
  const isIndex = stem.toLowerCase() === "index";
  const home = isIndex && freshHome && (workspace.context.pages ?? []).some((page) => page.pageId === "home" && page.locale === locale);
  const pageId = home ? "home" : safeName(stem, "imported-page");
  const path = isIndex ? "/" : `/${pageId}`;
  const pagePath = `pages/${locale}/${pageId}.json`, reportPath = "import-report.json";
  if (!home && (workspace.state.files[pagePath] || await lstat(await assertPlainPath(outRoot, pagePath)).then(() => true, () => false))) throw new ImportFailure("import_page_exists", pagePath);
  if (!home && (workspace.context.pages ?? []).some((page) => page?.locale === locale && (page.pageId === pageId || page.path === path))) throw new ImportFailure("import_page_exists", `${locale}:${pageId}:${path}`);

  const [{ parse }, cssTree, cssSelect, cssData, styleContracts, embedContracts] = await Promise.all([import("parse5"), import("css-tree"),
    import("css-select"),
    import("../dist/css-property-data.js"), import("../dist/persistable-styles.js"), import("../dist/embeds.js")]);
  const propertyMap = new Map(Object.entries(cssData.cssPropertyNames).map(([model, css]) => [css, model]));
  propertyMap.set("background-image", "backgroundImage");
  propertyMap.set("-webkit-font-smoothing", "fontSmoothing");
  const report = { formatVersion: 1, source: htmlName, page: { pageId, locale, path }, warnings: [], rewrites: [], dropped: [], assets: [] };
  const errors = [];
  const html = await readUtf8(inputRoot, htmlName), document = parse(html, { sourceCodeLocationInfo: true, onParseError: (error) => errors.push(error) });
  if (errors.some((error) => !["missing-doctype", "non-void-html-element-start-tag-with-trailing-solidus"].includes(error.code))) throw new ImportFailure("import_invalid_html", errors[0].code);
  const body = findElement(document, "body");
  if (!body) throw new ImportFailure("import_invalid_html", "body がありません");
  const built = buildNodes(body, report, embedContracts.normalizeEmbedSource);
  rewritePageLinks(built.domToPage, htmlFiles);
  const sources = await collectSources(inputRoot, document, cssTree, propertyMap, report, workspace.styles.tokens ?? {});
  for (const inline of built.inlineRules) {
    let block;
    try { block = cssTree.parse(inline.css, { context: "declarationList" }); }
    catch { throw new ImportFailure("import_invalid_css", "inline style を読めません"); }
    sources.rules.push({ selector: `#${built.domToPage.get(inline.dom).id}`, declarations: declarationsFromBlock({ children: block.children }, cssTree, report, inline.source), media: { min: 0, max: Infinity }, order: sources.rules.length, source: inline.source, direct: inline.dom });
  }
  const scripts = await collectScripts(inputRoot, document, pageId, report);
  if (scripts && scripts.bytes > 256 * 1024) throw new ImportFailure("import_script_too_large", scripts.name);
  const metadata = pageMetadata(document, pageId, report);

  // HTML/CSS/JS をすべて読めた後にだけ素材を送る。入力失敗では Studio にも pull 済みディレクトリにも変更を残さない。
  const assets = new Map();
  for (const use of built.assetUses) {
    const source = await assetSource(inputRoot, use.original, `${pageId}-${use.tag}`);
    if (source && !assets.has(source.key)) assets.set(source.key, source);
    use.assetKey = source?.key;
  }
  const backgroundUses = [];
  for (const rule of sources.rules) for (const declaration of rule.declarations) {
    if (!["background", "background-image"].includes(declaration.property) || !/url\s*\(/iu.test(declaration.value)) continue;
    const urls = [];
    try {
      cssTree.walk(cssTree.parse(declaration.value, { context: "value" }), { visit: "Url", enter(node) { urls.push(node.value); } });
    } catch { /* 下の報告にまとめる */ }
    const value = urls[0];
    if (!value) { report.dropped.push(reportItem("invalid_background_url", "背景画像の url() を読めないため落としました", { source: rule.source })); declaration.value = "none"; continue; }
    if (/^data:image\/svg\+xml[;,]/iu.test(value)) {
      report.warnings.push(reportItem("svg_data_uri_requires_rasterization", "SVG の data URI は画像に変換して素材として登録してください", { source: rule.source }));
      declaration.value = "none"; continue;
    }
    const source = await assetSource(inputRoot, value, `${pageId}-background`, ["<style>", "inline style"].includes(rule.source) ? "" : rule.source);
    if (!source) { report.dropped.push(reportItem("remote_background_url", "ローカル素材でない背景 url() を落としました", { source: rule.source })); declaration.value = "none"; continue; }
    if (!assets.has(source.key)) assets.set(source.key, source);
    backgroundUses.push({ declaration, key: source.key, original: declaration.value });
  }
  for (const source of assets.values()) {
    const asset = await deps.uploadAsset(source);
    source.asset = { provider: asset.provider, id: asset.id };
    report.assets.push({ source: source.path ?? "data-uri", asset: source.asset });
  }
  for (const use of built.assetUses) {
    const source = assets.get(use.assetKey);
    if (!source) continue;
    use.page.asset = source.asset;
    use.page.attrs ??= {};
    delete use.page.attrs[use.attr];
  }
  for (const use of backgroundUses) {
    if (use.declaration.property === "background") {
      const parts = backgroundLonghands(use.original, cssTree);
      if (parts) use.declaration.backgroundParts = parts;
      else report.warnings.push(reportItem("background_shorthand_reduced", "背景 shorthand は画像参照だけを取り込みました。ほかの指定を確認してください", { value: use.original }));
    }
    use.declaration.property = "background-image";
    use.declaration.value = `__niho_asset__:${use.key}`;
  }
  const assetReferences = new Map([...assets].map(([key, source]) => [key, source.asset]));

  const htmlElement = findElement(document, "html");
  if (htmlElement) built.domToPage.set(htmlElement, { ...built.root, id: "__html" });
  for (const dom of [htmlElement, body]) {
    const css = attr(dom ?? {}, "style");
    if (!css?.trim()) continue;
    let block;
    try { block = cssTree.parse(css, { context: "declarationList" }); }
    catch { throw new ImportFailure("import_invalid_css", "inline style を読めません"); }
    sources.rules.push({ selector: dom.tagName, declarations: declarationsFromBlock({ children: block.children }, cssTree, report, "inline style"),
      media: { min: 0, max: Infinity }, order: sources.rules.length, source: "inline style", direct: dom });
  }
  const breakpoints = applyCascade(document, sources.rules, built.domToPage, [body], {
    selectAll: cssSelect.selectAll, propertyMap, shorthandMap: cssData.cssShorthandLonghands, variableNames: sources.variableNames, assetReferences, cssTree,
    validateValue: styleContracts.assertPersistableStyleValue
  }, sources.tokens, sources.keyframes, report);
  built.domToPage.delete(htmlElement);
  report.breakpoints = breakpoints.filter(Boolean);

  const page = { schemaVersion: 1, siteId: deps.siteId, pageId, locale, revision: 1, ...metadata,
    meta: { ...metadata.meta, withoutSiteFrame: true }, tokens: {}, body: [built.root] };
  const fontCandidates = await collectGoogleFontFaces(sources.fontStylesheets, built.root, { ...workspace.styles.tokens, ...sources.tokens }, cssTree, deps, report);
  const fontImport = await prepareGoogleFontImport(outRoot, workspace.styles, fontCandidates, report);
  const styles = mergeDefinitions(workspace.styles, { tokens: sources.tokens, keyframes: sources.keyframes, pageId, fonts: fontImport.fonts }, scripts);
  const scriptPath = scripts && !scripts.reused ? `site/scripts/${scripts.name}.js` : null;
  if (scriptPath && await lstat(await assertPlainPath(outRoot, scriptPath)).then(() => true, () => false)) throw new ImportFailure("import_script_exists", scriptPath);

  // 既存の保存契約で検証してから、最後にファイルを置く。
  const [{ parsePageDocument }, { parseSiteStylesWithFrame }, { assertPersistableStyles }] = await Promise.all([
    import("../dist/document.js"), import("../dist/site-frame.js"), import("../dist/persistable-styles.js")]);
  let checkedPage, checkedStyles;
  try {
    checkedStyles = parseSiteStylesWithFrame(styles);
    checkedPage = parsePageDocument(page, {}, { siteStyles: checkedStyles });
    assertPersistableStyles({ document: checkedPage, siteStyles: checkedStyles });
  } catch (error) { if (process.env.NIHO_IMPORT_DEBUG_PATH) await writeFile(process.env.NIHO_IMPORT_DEBUG_PATH, JSON.stringify(page, null, 2)); throw new ImportFailure("import_output_invalid", String(error instanceof Error ? error.message : error).slice(0, 500)); }
  const context = structuredClone(workspace.context);
  if ((freshHome || !(context.pages ?? []).length) && !context.pendingBreakpointSettings && context.breakpointSettings?.version) {
    const settings = importedBreakpointSettings(breakpoints, report);
    if (settings) {
      const { parseBreakpointSettings } = await import("../dist/style-model.js");
      context.pendingBreakpointSettings = parseBreakpointSettings(settings);
    }
  } else if (report.breakpoints.length) {
    report.warnings.push(reportItem("site_breakpoints_unchanged", "既存サイトの表示幅設定は変更しません。必要なら breakpoints-save で調整してください"));
  }
  context.pages = home ? context.pages : [...(Array.isArray(context.pages) ? context.pages : []), { pageId, locale, path }];
  context.pendingImportedPages = [...(context.pendingImportedPages ?? []), { pageId, locale }];
  context.publicPaths = [...new Set([...(Array.isArray(context.publicPaths) ? context.publicPaths : []), path])].sort();
  report.output = { page: pagePath, styles: "site/styles.json", ...(fontImport.publicChanged ? { public: "site/public.json" } : {}), ...(scriptPath ? { script: scriptPath } : {}) };
  if (fontImport.publicChanged) await writeAtomic(outRoot, "site/public.json", canonical(fontImport.publicJson));
  await writeAtomic(outRoot, pagePath, canonical(checkedPage));
  await writeAtomic(outRoot, "site/styles.json", canonical(styles));
  if (scriptPath) await writeAtomic(outRoot, scriptPath, scripts.source);
  await writeAtomic(outRoot, ".niho/context.json", canonical(context));
  await writeAtomic(outRoot, reportPath, canonical(report));
  deps.emit({ status: "imported", page: pagePath, path, report: reportPath, warnings: report.warnings.length, dropped: report.dropped.length, assets: report.assets.length,
    files: [pagePath, "site/styles.json", ...(fontImport.publicChanged ? ["site/public.json"] : []), ...(scriptPath ? [scriptPath] : []), reportPath] }, null, 0, "sync.import-html");
}

/** 複数ページは一時ディレクトリで変換を完了してから pull 済みの場所へ置く。 */
export async function runImportHtml(inputDirectory, outDirectory, options, deps) {
  if (!inputDirectory || !outDirectory) throw new ImportFailure("invalid_arguments");
  const inputRoot = resolve(inputDirectory), outRoot = resolve(outDirectory);
  const entries = await readdir(inputRoot, { withFileTypes: true }).catch(() => { throw new ImportFailure("import_input_missing"); });
  const html = entries.filter((entry) => entry.isFile() && /\.html?$/iu.test(entry.name)).map((entry) => entry.name).sort();
  if (html.length < 2) return runImportSingle(inputDirectory, outDirectory, options, deps);
  if (entries.length > MAX_FILES || entries.some((entry) => entry.isSymbolicLink())) throw new ImportFailure("import_unsafe_input");
  const workspace = await inspectWorkspace(outRoot, deps);
  const freshHome = await initialHome(outRoot, workspace);
  const stage = await mkdtemp(join(tmpdir(), "niho-import-html-"));
  try {
    for (const path of [".niho/state.json", ".niho/context.json", "site/styles.json", "site/public.json"]) {
      const source = await assertPlainPath(outRoot, path);
      const value = await readFile(source, "utf8").catch((error) => {
        if ([".niho/context.json", "site/public.json"].includes(path) && error?.code === "ENOENT") return null;
        throw error;
      });
      if (value !== null) await writeAtomic(stage, path, value);
    }
    if (freshHome) {
      const path = `pages/${workspace.context.pages[0].locale}/home.json`;
      await writeAtomic(stage, path, await readFile(await assertPlainPath(outRoot, path)));
    }
    const reports = [], outputs = [], uploads = new Map();
    const stagedDeps = { ...deps, emit() {}, async uploadAsset(source) {
      const key = sha256(source.bytes);
      if (!uploads.has(key)) uploads.set(key, await deps.uploadAsset(source));
      return uploads.get(key);
    } };
    for (const htmlName of html) {
      await runImportSingle(inputRoot, stage, { ...options, htmlName, initialHome: freshHome }, stagedDeps);
      const report = JSON.parse(await readFile(join(stage, "import-report.json"), "utf8"));
      reports.push(report);
      outputs.push(report.output.page, ...(report.output.script ? [report.output.script] : []));
    }
    for (const path of outputs) {
      const full = await assertPlainPath(outRoot, path);
      if (await lstat(full).then(() => true, () => false) && !(freshHome && path === `pages/${options.locale}/home.json`))
        throw new ImportFailure("import_page_exists", path);
    }
    const context = JSON.parse(await readFile(join(stage, ".niho/context.json"), "utf8"));
    if ((freshHome || !(workspace.context.pages ?? []).length) && workspace.context.breakpointSettings?.version) {
      const widths = [0, ...new Set(reports.flatMap((report) => report.breakpoints))].sort((a, b) => a - b);
      const settings = importedBreakpointSettings(widths, { warnings: reports[0].warnings });
      if (settings) {
        const { parseBreakpointSettings } = await import("../dist/style-model.js");
        context.pendingBreakpointSettings = parseBreakpointSettings(settings);
      }
    }
    const publicChanged = reports.some((entry) => entry.output.public === "site/public.json");
    const report = { formatVersion: 1, pages: reports, output: { files: outputs, styles: "site/styles.json", ...(publicChanged ? { public: "site/public.json" } : {}) } };
    for (const path of [...outputs, "site/styles.json", ...(publicChanged ? ["site/public.json"] : [])])
      await writeAtomic(outRoot, path, await readFile(join(stage, ...path.split("/"))));
    await writeAtomic(outRoot, ".niho/context.json", canonical(context));
    await writeAtomic(outRoot, "import-report.json", canonical(report));
    deps.emit({ status: "imported", pages: reports.map((entry) => entry.page), report: "import-report.json",
      warnings: reports.reduce((count, entry) => count + entry.warnings.length, 0),
      dropped: reports.reduce((count, entry) => count + entry.dropped.length, 0), files: [...outputs, "site/styles.json", ...(publicChanged ? ["site/public.json"] : []), "import-report.json"] }, null, 0, "sync.import-html");
  } finally { await rm(stage, { recursive: true, force: true }); }
}

export { ImportFailure };
