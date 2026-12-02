import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = join(root, "studio", "dist", "public");
const publicSitesDir = join(root, "studio", "dist", "public-sites");
const fingerprint = (value) => createHash("sha256").update(value).digest("hex").slice(0, 12);

test("Studio serves an index and entry assets whose paths change with their contents", () => {
  execFileSync(process.execPath, ["studio/build.mjs"], { cwd: root });
  assert.deepEqual(
    readFileSync(join(publicSitesDir, "studio-placeholder.svg")),
    readFileSync(join(root, "studio", "public-sites-assets", "studio-placeholder.svg")),
    "migrated pages can load the shared 1×1 placeholder at the public Site root"
  );
  assert.match(readFileSync(join(publicSitesDir, "_headers"), "utf8"), /^\/studio-placeholder\.svg\n  Cache-Control: public, max-age=604800$/mu,
    "the unversioned placeholder is cached for a week instead of being revalidated on every view");
  // 公開 runtime は版付きの名前と、前の版の名前に返す版の無い写しを持つ（#777）
  const runtimeDir = join(publicSitesDir, "_niho");
  for (const name of ["niho-embeds", "presentation", "forms"]) {
    const versioned = readdirSync(runtimeDir).filter((file) => new RegExp(`^${name}-[0-9a-f]{12}\\.js$`, "u").test(file));
    assert.equal(versioned.length, 1, name);
    const bytes = readFileSync(join(runtimeDir, versioned[0]));
    assert.equal(versioned[0], `${name}-${fingerprint(bytes)}.js`);
    assert.deepEqual(readFileSync(join(runtimeDir, `${name}.js`)), bytes, `${name}.js is the current runtime`);
  }
  const indexNames = readdirSync(publicDir).filter((name) => /^index-[0-9a-f]{12}\.html$/u.test(name));
  assert.equal(indexNames.length, 1);
  const indexName = indexNames[0];
  const html = readFileSync(join(publicDir, indexName), "utf8");
  assert.equal(readFileSync(join(publicDir, "index.html"), "utf8"), html);
  assert.equal(indexName, `index-${fingerprint(html)}.html`);
  for (const name of ["studio.css", "project-view.css", "collection.css", "localization.css", "app.js"]) {
    const stem = name.slice(0, name.lastIndexOf(".")), extension = name.split(".").at(-1);
    const match = html.match(new RegExp(`/assets/${stem}-([0-9a-f]{12})\\.${extension}`, "u"));
    assert.ok(match, `${name} must use a versioned URL`);
    const versionedName = `${stem}-${match[1]}.${extension}`;
    assert.equal(match[1], fingerprint(readFileSync(join(publicDir, "assets", versionedName))));
  }
  for (const name of ["collection.css", "localization.css"]) {
    const stem = name.slice(0, name.lastIndexOf("."));
    const lazyLink = html.match(new RegExp(`data-studio-css="${stem}" data-href="(/assets/${stem}-[0-9a-f]{12}\\.css)"`, "u"));
    assert.ok(lazyLink, `${name} keeps its versioned URL without an eager href`);
    assert.doesNotMatch(html, new RegExp(`rel="stylesheet" href="/assets/${stem}-[0-9a-f]{12}\\.css"`, "u"));
  }
  const chunks = readdirSync(join(publicDir, "assets", "chunks"));
  assert.ok(chunks.length > 0, "lazy Studio screens produce chunks");
  for (const chunk of chunks) assert.match(chunk, /^[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.js$/u, chunk);
  assert.match(readFileSync(join(root, "studio", "dist", "worker.js"), "utf8"), new RegExp(indexName, "u"));
  assert.match(readFileSync(join(publicDir, "assets", "studio.css"), "utf8"), /\.nw-language-options\{display:grid/u);

  // トークンの書体（Inter・Noto Sans JP）は自前で配る。@font-face の CSS も中身の hash を名前に持ち、Worker が長くキャッシュさせる
  const fontsLink = html.match(/\/assets\/fonts\/(fonts-([0-9a-f]{12})\.css)/u);
  assert.ok(fontsLink, "the font stylesheet uses a versioned URL");
  assert.ok(html.indexOf(fontsLink[0]) < html.indexOf("/assets/studio-"), "the faces are declared before the screens use them");
  const fontsDir = join(publicDir, "assets", "fonts");
  const fontsCss = readFileSync(join(fontsDir, fontsLink[1]), "utf8");
  assert.equal(fontsLink[2], fingerprint(fontsCss));
  const families = new Map();
  for (const face of fontsCss.match(/@font-face\{[^}]*\}/gu) ?? []) {
    const family = /font-family:"([^"]+)";/u.exec(face)?.[1];
    families.set(family, (families.get(family) ?? 0) + 1);
    assert.match(face, /font-weight:100 900;/u, "one variable font covers 400 and 600");
    const file = /src:url\(([a-z0-9-]+-\d+\.\d+\.\d+\/[a-z0-9-]+\.woff2)\) format\('woff2-variations'\)/u.exec(face)?.[1];
    assert.ok(file, face.slice(0, 160));
    assert.ok(statSync(join(fontsDir, file)).size > 0, file);
  }
  assert.deepEqual([...families.keys()].sort(), ["Inter", "Noto Sans JP"], "the families are the names in --nw-font");
  assert.ok(families.get("Noto Sans JP") >= 100, "Japanese is split by unicode-range, so a page reads only the characters it shows");
  for (const directory of readdirSync(fontsDir).filter((name) => !name.endsWith(".css"))) {
    assert.match(readFileSync(join(fontsDir, directory, "OFL.txt"), "utf8"), /SIL Open Font License/u, directory);
  }
  assert.doesNotMatch(readFileSync(join(publicDir, "assets", "studio.css"), "utf8"), /@font-face/u, "studio.css (no-store) does not carry the faces");
});
