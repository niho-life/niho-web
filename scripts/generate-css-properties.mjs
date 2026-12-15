import fs from "node:fs";
import properties from "mdn-data/css/properties.json" with { type: "json" };
import { lexer } from "css-tree";

// transition と transition-property は、状態スタイルから決める動きの規則（prefers-reduced-motion の中）の外に出てしまうので持たない。
// 遷移は transition-duration・transition-delay・transition-timing-function で指定する。
const excluded = new Set(["all", "animation", "content", "transition", "transition-property"]);
// mdn-data still marks the scroll-driven animation longhands experimental, but they are part of
// the structured motion contract. css-tree supplies their grammar and the runtime guards them with
// @supports before emitting authored declarations.
const included = new Set(["animation-range", "animation-timeline"]);
const camel = (name) => name.replace(/-([a-z])/gu, (_match, letter) => letter.toUpperCase());
const entries = Object.entries(properties)
  .filter(([name, data]) => !name.startsWith("-") && !excluded.has(name) && (data.status === "standard" || included.has(name)) && lexer.properties[name])
  .sort(([left], [right]) => left.localeCompare(right));
const cssNames = Object.fromEntries(entries.map(([name]) => [camel(name), name]));
const propertySet = new Set(Object.keys(cssNames));
const longhands = Object.fromEntries(entries.flatMap(([name, data]) => {
  if (!Array.isArray(data.initial) || data.initial.length < 2) return [];
  const children = data.initial.map(camel).filter((child) => propertySet.has(child));
  return children.length ? [[camel(name), children]] : [];
}));
const source = `/** Generated from mdn-data 2.27.1 and css-tree 3.2.1. Do not edit by hand. */\n` +
  `export const cssPropertyNames = ${JSON.stringify(cssNames, null, 2)} as const;\n` +
  `export type CssStyleProperty = keyof typeof cssPropertyNames;\n` +
  `export const cssShorthandLonghands: Readonly<Partial<Record<CssStyleProperty, readonly CssStyleProperty[]>>> = ${JSON.stringify(longhands, null, 2)};\n`;
fs.writeFileSync(new URL("../src/css-property-data.ts", import.meta.url), source);
