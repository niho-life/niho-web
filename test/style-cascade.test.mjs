import assert from "node:assert/strict";
import test from "node:test";
import { differsFromWider, planStyleWrite, styleValueAt, widerStyleValues } from "../dist/style-cascade.js";

// 段: スマホ（基本 0〜767）・タブレット（768〜1279）・PC（1280〜）。
const tiers = [
  { key: "base", start: 0, end: 767, label: "基本" },
  { key: 768, start: 768, end: 1279, label: "タブレット" },
  { key: 1280, start: 1280, end: null, label: "PC" }
];
const document = (style, extra = {}) => ({ schemaVersion: 1, tokens: {}, body: [{ type: "element", id: "box", tag: "div", ...(style ? { style } : {}), children: [] }], ...extra });
const apply = (node, plan) => {
  const style = structuredClone(node.style ?? {});
  for (const { breakpoint, values } of plan.writes) {
    let declarations;
    if (breakpoint === "base") declarations = style.base ??= {};
    else {
      const responsive = style.responsive ??= [];
      declarations = responsive.find((entry) => entry.minWidth === breakpoint)?.declarations;
      if (!declarations) { declarations = {}; responsive.push({ minWidth: breakpoint, declarations }); responsive.sort((a, b) => a.minWidth - b.minWidth); }
    }
    for (const [property, value] of Object.entries(values)) if (value === undefined) delete declarations[property]; else declarations[property] = value;
  }
  if (style.base && !Object.keys(style.base).length) delete style.base;
  if (style.responsive) { style.responsive = style.responsive.filter((entry) => Object.keys(entry.declarations).length); if (!style.responsive.length) delete style.responsive; }
  return style;
};
/** 表の1行: 今の指定・編集する段・書く値 → 結果の指定と、スマホ・タブレット・PC の見え方。 */
function row({ style, extra, tier, values, expected, seen, property = Object.keys(values)[0], spread = [] }) {
  const doc = document(style, extra), node = doc.body[0];
  const plan = planStyleWrite(doc, node, tiers, tier, values);
  const after = apply(node, plan);
  assert.deepEqual(after, expected);
  const next = { ...doc, body: [{ ...node, style: after }] };
  assert.deepEqual(tiers.map((entry) => styleValueAt(next, next.body[0], property, entry.start)), seen);
  assert.deepEqual(plan.spread, spread);
}

test("PC で変えると、同じ値の狭い段にも効く（すべての幅に書く）", () => {
  row({ style: undefined, tier: 1280, values: { fontSize: 20 }, expected: { base: { fontSize: 20 } }, seen: [20, 20, 20] });
  row({ style: { base: { fontSize: 16 } }, tier: 1280, values: { fontSize: 20 }, expected: { base: { fontSize: 20 } }, seen: [20, 20, 20] });
});
test("PC で変えても、狭い段の別の値（上書き）は残る", () => {
  row({ style: { base: { fontSize: 16 }, responsive: [{ minWidth: 768, declarations: { fontSize: 18 } }] }, tier: 1280, values: { fontSize: 20 },
    expected: { base: { fontSize: 16 }, responsive: [{ minWidth: 768, declarations: { fontSize: 20 } }] }, seen: [16, 20, 20] });
  row({ style: { base: { fontSize: 16 }, responsive: [{ minWidth: 1280, declarations: { fontSize: 24 } }] }, tier: 1280, values: { fontSize: 20 },
    expected: { base: { fontSize: 16 }, responsive: [{ minWidth: 1280, declarations: { fontSize: 20 } }] }, seen: [16, 16, 20] });
});
test("中間の段で変えると、その段と同じ値の狭い段が変わり、広い段は前の値のまま", () => {
  row({ style: { base: { fontSize: 16 } }, tier: 768, values: { fontSize: 18 },
    expected: { base: { fontSize: 18 }, responsive: [{ minWidth: 1280, declarations: { fontSize: 16 } }] }, seen: [18, 18, 16] });
  row({ style: { base: { fontSize: 16 }, responsive: [{ minWidth: 768, declarations: { fontSize: 18 } }] }, tier: 768, values: { fontSize: 17 },
    expected: { base: { fontSize: 16 }, responsive: [{ minWidth: 768, declarations: { fontSize: 17 } }, { minWidth: 1280, declarations: { fontSize: 18 } }] }, seen: [16, 17, 18] });
});
test("スマホで変えると、スマホだけが変わる", () => {
  row({ style: { base: { fontSize: 16 } }, tier: "base", values: { fontSize: 14 },
    expected: { base: { fontSize: 14 }, responsive: [{ minWidth: 768, declarations: { fontSize: 16 } }] }, seen: [14, 16, 16] });
  row({ style: { base: { fontSize: 16 }, responsive: [{ minWidth: 768, declarations: { fontSize: 18 } }] }, tier: "base", values: { fontSize: 14 },
    expected: { base: { fontSize: 14 }, responsive: [{ minWidth: 768, declarations: { fontSize: 18 } }] }, seen: [14, 18, 18] });
});
test("広い段に残す値が無いときは、初期値を書いて保つ。初期値も無い欄は広い段にも効き、spread で知らせる", () => {
  row({ style: undefined, tier: 768, values: { width: 300 }, expected: { base: { width: 300 }, responsive: [{ minWidth: 1280, declarations: { width: "auto" } }] }, seen: [300, 300, "auto"] });
  row({ style: undefined, tier: 768, values: { fontSize: 18 }, expected: { base: { fontSize: 18 } }, seen: [18, 18, 18], spread: ["fontSize"] });
});
test("文字スタイルの値も比べる。ノードに値が無くても、文字スタイルの段の違いは上書きとして残す", () => {
  const extra = { textStyles: { heading: { label: "見出し", base: { fontSize: 20 }, responsive: [{ minWidth: 1280, declarations: { fontSize: 32 } }] } } };
  row({ style: { textStyle: "heading" }, extra, tier: 1280, values: { fontSize: 36 },
    expected: { textStyle: "heading", responsive: [{ minWidth: 1280, declarations: { fontSize: 36 } }] }, seen: [20, 20, 36] });
  row({ style: { textStyle: "heading" }, extra, tier: "base", values: { fontSize: 18 },
    expected: { textStyle: "heading", base: { fontSize: 18 }, responsive: [{ minWidth: 768, declarations: { fontSize: 20 } }, { minWidth: 1280, declarations: { fontSize: 32 } }] }, seen: [18, 20, 32] });
});
test("値の削除も同じ規則（同じ値の狭い段から消し、広い段は保つ）", () => {
  row({ style: { base: { fontSize: 16 } }, tier: 1280, values: { fontSize: undefined }, expected: {}, seen: [undefined, undefined, undefined] });
  row({ style: { base: { fontSize: 16 } }, tier: 768, values: { fontSize: undefined },
    expected: { responsive: [{ minWidth: 1280, declarations: { fontSize: 16 } }] }, seen: [undefined, undefined, 16] });
});
test("余白は一括指定と上下左右をまとめて比べ、変えた辺だけ広い段に残す", () => {
  row({ style: { base: { padding: "10px" } }, tier: 1280, values: { paddingTop: "20px" }, property: "paddingTop",
    expected: { base: { padding: "10px", paddingTop: "20px" } }, seen: ["20px", "20px", "20px"] });
  // タブレットで上だけ変える。PC の上は一括指定の値（10px）を辺の指定として残す。
  row({ style: { base: { padding: "10px 4px" } }, tier: 768, values: { paddingTop: "20px" }, property: "paddingTop",
    expected: { base: { padding: "10px 4px", paddingTop: "20px" }, responsive: [{ minWidth: 1280, declarations: { paddingTop: "10px" } }] }, seen: ["20px", "20px", "10px"] });
  // 狭い段の余白が違うときは、PC の変更はその段に効かない。
  row({ style: { base: { padding: "4px" }, responsive: [{ minWidth: 768, declarations: { padding: "10px" } }] }, tier: 1280, values: { padding: "12px" }, property: "padding",
    expected: { base: { padding: "4px" }, responsive: [{ minWidth: 768, declarations: { padding: "12px" } }] }, seen: ["4px", "12px", "12px"] });
});
test("この段の上書きは1つ上の段と値が違う欄で、⟲ は1つ上の段の値に戻す", () => {
  const style = { base: { fontSize: 16 }, responsive: [{ minWidth: 768, declarations: { fontSize: 18 } }, { minWidth: 1280, declarations: { fontSize: 20 } }] };
  const doc = document(style), node = doc.body[0];
  assert.equal(differsFromWider(doc, node, tiers, 1280, "fontSize"), false, "一番広い段は上書きにならない");
  assert.equal(differsFromWider(doc, node, tiers, 768, "fontSize"), true);
  assert.equal(differsFromWider(doc, node, tiers, "base", "fontSize"), true);
  const reset = widerStyleValues(doc, node, tiers, 768, ["fontSize"]);
  assert.deepEqual(reset, { fontSize: 20 });
  // 1つ上の段と同じ値になった PC の指定は外れる（見え方は同じ）。
  row({ style, tier: 768, values: reset, expected: { base: { fontSize: 16 }, responsive: [{ minWidth: 768, declarations: { fontSize: 20 } }] }, seen: [16, 20, 20] });
  // 変えた後に ⟲ で戻すと、元の指定に戻る。
  const changed = { base: { flexDirection: "row" }, responsive: [{ minWidth: 1280, declarations: { flexDirection: "column" } }] };
  row({ style: { base: { flexDirection: "column" } }, tier: 768, values: { flexDirection: "row" }, expected: changed, seen: ["row", "row", "column"] });
  const back = document(changed);
  row({ style: changed, tier: 768, values: widerStyleValues(back, back.body[0], tiers, 768, ["flexDirection"]), expected: { base: { flexDirection: "column" } }, seen: ["column", "column", "column"] });
  const padded = document({ base: { padding: "4px" }, responsive: [{ minWidth: 768, declarations: { padding: "8px" } }] });
  assert.equal(differsFromWider(padded, padded.body[0], tiers, "base", "paddingTop"), true);
  assert.equal(differsFromWider(padded, padded.body[0], tiers, 768, "padding"), false);
  assert.deepEqual(widerStyleValues(padded, padded.body[0], tiers, "base", ["padding"]), { padding: undefined, paddingTop: "8px", paddingRight: "8px", paddingBottom: "8px", paddingLeft: "8px" });
});
test("1回の編集で書く複数の欄は、まとめて比べる（flex の比率を固定の高さに変える）", () => {
  // スマホは別の値（伸び 2）なので残す。タブレットから上は固定の高さにし、スマホの伸びを引き継がないよう初期値を書く。
  row({ style: { base: { height: "auto", flexGrow: 2, flexBasis: "0px" }, responsive: [{ minWidth: 768, declarations: { flexGrow: 3 } }] }, tier: 1280,
    values: { height: 3, flexGrow: undefined, flexBasis: undefined }, property: "flexGrow",
    expected: { base: { height: "auto", flexGrow: 2, flexBasis: "0px" }, responsive: [{ minWidth: 768, declarations: { height: 3, flexGrow: 0, flexBasis: "auto" } }] }, seen: [2, 0, 0] });
});
