import assert from "node:assert/strict";
import { test } from "node:test";
import { collectIconText } from "../scripts/subset-icon-fonts.mjs";

test("icon text is collected from node styles, text styles, tokens and the shared frame", () => {
  const site = { tokens: { icons: { type: "fontFamily", value: "Material Icons" } }, textStyles: { brand: { base: { fontFamily: "Font Awesome 6 Brands" } } } };
  const element = (id, text, style) => ({ type: "element", id, tag: "span", ...(style ? { style } : {}), children: text === undefined ? [] : [{ type: "text", text }] });
  const page = { tokens: {}, body: [
    { type: "element", id: "wrap", tag: "div", style: { base: { fontFamily: "Nunito" } }, children: [
      element("arrow", " keyboard_arrow_right ", { base: { fontFamily: { token: "icons" } } }),
      element("plain", "本文"),
      element("tag", "", { base: { fontFamily: "Font Awesome 6 Free, sans-serif" } }),
      element("wide", "expand_more", { responsive: [{ minWidth: 768, declarations: { fontFamily: "Material Icons" } }] })
    ] }
  ] };
  const frame = { tokens: {}, textStyles: {}, body: [element("social", "", { textStyle: "brand" }), element("empty", undefined, { base: { fontFamily: "Material Icons" } })] };
  const used = collectIconText([page, frame], ["Material Icons", "Font Awesome 6 Brands", "Font Awesome 6 Free"], site);
  assert.deepEqual([...used.get("Material Icons")].sort(), ["expand_more", "keyboard_arrow_right"]);
  assert.deepEqual([...used.get("Font Awesome 6 Brands")], [""]);
  assert.deepEqual([...used.get("Font Awesome 6 Free")], [""]);
});

test("icon text follows inherited fonts and every width's font", () => {
  const element = (id, children, style) => ({ type: "element", id, tag: "span", ...(style ? { style } : {}), children });
  const text = (value) => ({ type: "text", text: value });
  const site = { textStyles: { body: { base: { fontFamily: "Nunito" } } } };
  const page = { tokens: {}, body: [
    element("icons", [
      element("child", [text("menu")]),
      element("reset", [text("本文")], { base: { fontFamily: "Nunito" } }),
      element("styled", [text("段落")], { textStyle: "body" }),
      element("wide", [text("search")], { responsive: [{ minWidth: 768, declarations: { fontFamily: "Nunito" } }] })
    ], { base: { fontFamily: "Material Icons" } }),
    element("both", [text("")], { base: { fontFamily: "Font Awesome 6 Brands" },
      responsive: [{ minWidth: 768, declarations: { fontFamily: "Font Awesome 6 Free" } }] })
  ] };
  const used = collectIconText([page], ["Material Icons", "Font Awesome 6 Brands", "Font Awesome 6 Free"], site);
  assert.deepEqual([...used.get("Material Icons")].sort(), ["menu", "search"]);
  assert.deepEqual([...used.get("Font Awesome 6 Brands")], [""]);
  assert.deepEqual([...used.get("Font Awesome 6 Free")], [""]);
});
