import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const html = readFileSync(new URL("../studio/public/index.html", import.meta.url), "utf8");
const script = /<script>([\s\S]*?)<\/script>/u.exec(html)[1];
const entry = { tagName: "SCRIPT", getAttribute: () => "/assets/app-0123456789ab.js" };

function memoryStorage() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, String(value)); } };
}

/** index.html の inline script を1回の画面表示として動かし、`target` の読込失敗を起こす。 */
function failLoad({ storage, now, target = entry }) {
  const timers = [];
  let listener, shown, reloads = 0;
  const element = (tag) => ({ tag, children: [], setAttribute() {}, addEventListener() {}, append(...children) { this.children.push(...children); } });
  vm.runInNewContext(script, {
    addEventListener: (type, handler, capture) => { assert.deepEqual([type, capture], ["error", true]); listener = handler; },
    sessionStorage: storage,
    Date: { now: () => now },
    location: { reload: () => { reloads++; } },
    setTimeout: (run, delay) => timers.push({ run, delay }),
    document: { readyState: "complete", createElement: element, getElementById: () => ({ replaceChildren: (node) => { shown = node; } }) }
  });
  listener({ target });
  for (const timer of timers) timer.run();
  return { delays: timers.map(({ delay }) => delay), reloads, title: shown?.children[0].textContent, tags: shown?.children.map(({ tag }) => tag) };
}

test("a failed Studio entry script reloads twice, then asks to reload by hand", () => {
  const storage = memoryStorage();
  assert.deepEqual(failLoad({ storage, now: 1_000_000 }), { delays: [2000], reloads: 1, title: "読み込み直しています…", tags: ["h1"] });
  assert.deepEqual(failLoad({ storage, now: 1_003_000 }).delays, [8000]);
  const last = failLoad({ storage, now: 1_012_000 });
  assert.deepEqual([last.delays, last.reloads, last.title, last.tags], [[], 0, "画面を読み込めませんでした", ["h1", "p", "button"]]);
  assert.deepEqual(failLoad({ storage, now: 1_100_000 }).delays, [2000], "a later failure is retried again");
});

test("other scripts do not reload Studio, and it does not loop without storage", () => {
  const beacon = { tagName: "SCRIPT", getAttribute: () => "https://example.com/beacon.min.js" };
  assert.deepEqual(failLoad({ storage: memoryStorage(), now: 1, target: beacon }), { delays: [], reloads: 0, title: undefined, tags: undefined });
  const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  const result = failLoad({ storage: blocked, now: 1 });
  assert.deepEqual([result.delays, result.title], [[], "画面を読み込めませんでした"]);
});

const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL("../studio/lazy-screen.ts", import.meta.url))], bundle: true, format: "esm", platform: "node", target: "node22", write: false
});
const { claimScreenReload, loadScreen } = await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));

test("a screen whose file cannot load reloads the page once a minute at most", async () => {
  const storage = memoryStorage();
  let reloads = 0;
  const load = (now) => loadScreen(() => Promise.reject(new Error("missing chunk")),
    () => claimScreenReload(() => storage, now), () => { reloads++; });
  const waiting = load(1_000_000);
  assert.equal(await Promise.race([waiting, new Promise((resolve) => setTimeout(resolve, 10, "waiting"))]), "waiting", "the screen keeps loading until the page reloads");
  await assert.rejects(load(1_030_000), /missing chunk/u);
  assert.equal(reloads, 1);
  load(1_061_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reloads, 2);
  assert.equal(claimScreenReload(() => { throw new Error("blocked"); }), false);
});
