import { build } from "esbuild";
import { fontSubsetWasmPlugin } from "./font-subset-wasm.mjs";
import { publicationRendererBuildOptions, workerBundleOptions } from "./publication-renderer-build.mjs";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const studioDirectory = dirname(fileURLToPath(import.meta.url));
const outputDirectory = join(studioDirectory, "dist");
const publicOutput = join(outputDirectory, "public");
const publicSitesOutput = join(outputDirectory, "public-sites");

await rm(outputDirectory, { recursive: true, force: true });
/** webFonts() が書き出す @font-face の CSS の名前（assets/fonts/ の中）。index.html の /assets/fonts.css をこれに置き換える */
let fontsStylesheet = null;
await mkdir(join(publicOutput, "assets"), { recursive: true });
// 旧ページの画像なし表示が参照する、透明な1×1 SVGを公開Siteのrootへ配る。
await mkdir(publicSitesOutput, { recursive: true });
await copyFile(join(studioDirectory, "public-sites-assets", "studio-placeholder.svg"),
  join(publicSitesOutput, "studio-placeholder.svg"));
// 静的ファイルの応答 header（Workers の静的アセットの _headers）。
await copyFile(join(studioDirectory, "public-sites-assets", "_headers"), join(publicSitesOutput, "_headers"));

await Promise.all([
  (async () => {
    // CMS のコレクション画面（CollectionWorkspace・TipTap）と翻訳の画面（LocalizationWorkspace）は import() で分け、開いたときだけ読む（assets/chunks/）。
    const result = await build({
    entryPoints: { app: join(studioDirectory, "client.tsx") },
    outdir: join(publicOutput, "assets"),
    entryNames: "[name]",
    chunkNames: "chunks/[name]-[hash]",
    splitting: true,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    legalComments: "none",
    metafile: true
    });
    // 最初に読む分（app.js と、そこから静的に import する chunk）に本文の編集部品・CMS と翻訳の画面を入れない
    const eager = new Set(), queue = [relative(process.cwd(), join(publicOutput, "assets", "app.js")).replaceAll("\\", "/")];
    while (queue.length) {
      const output = queue.shift();
      if (eager.has(output)) continue;
      eager.add(output);
      for (const entry of result.metafile.outputs[output]?.imports ?? []) if (entry.kind === "import-statement" && !entry.external) queue.push(entry.path);
    }
    const eagerInputs = [...eager].flatMap((output) => Object.keys(result.metafile.outputs[output]?.inputs ?? {}));
    const eagerLazy = eagerInputs.filter((input) => /(?:@tiptap|prosemirror|studio\/rich-text-editor\.tsx|src\/collection-workspace\.tsx)/u.test(input));
    if (eagerLazy.length) throw new Error(`CMS workspace code entered the initial Studio client bundle: ${eagerLazy.slice(0, 5).join(", ")}`);
    const eagerScreens = eagerInputs.filter((input) => /(?:src\/(?:project-dashboard|project-directory|analytics|site-apps|site-language-settings)\.tsx|studio\/(?:kamakura-editor|managed-editor|analytics-panel|settings-panel)\.tsx|src\/editor(?!-performance)(?:-[a-z-]+)?\.tsx?|src\/project-editor-adapter\.ts)$/u.test(input));
    if (eagerScreens.length) throw new Error(`A deferred Studio screen entered the initial client bundle: ${eagerScreens.slice(0, 5).join(", ")}`);
    const initialJsBytes = [...eager].reduce((total, output) => total + (result.metafile.outputs[output]?.bytes ?? 0), 0);
    if (initialJsBytes > 535_000) throw new Error(`Studio initial JavaScript exceeds the half-size performance budget (535 KB): ${initialJsBytes} bytes`);
    // Shared wire validators are safe in the initial bundle; only the translation UI and its host screen must stay lazy.
    const eagerTranslations = eagerInputs.filter((input) => /(?:src\/localization-workspace(?!(?:-model))(-[a-z]+)?\.tsx?|studio\/kamakura-localization(?:-workspace|-contract)?\.tsx?)$/u.test(input));
    if (eagerTranslations.length) throw new Error(`Translation workspace UI code entered the initial Studio client bundle: ${eagerTranslations.slice(0, 5).join(", ")}`);
  })(),
  copyFile(join(studioDirectory, "public", "index.html"), join(publicOutput, "index.html")),
  (async () => {
    const [html, uiTokensCss, googleLogo, studioLogo] = await Promise.all([
      readFile(join(studioDirectory, "public", "sign-in.html"), "utf8"),
      tokensCss(),
      readFile(join(studioDirectory, "public", "google-logo.png")),
      readFile(join(studioDirectory, "public", "studio-logo.svg"))
    ]);
    let page = html;
    for (const [source, value] of [
      ["/* __STUDIO_UI_TOKENS__ */", uiTokensCss.trim()],
      ['src="./google-logo.png"', `src="data:image/png;base64,${googleLogo.toString("base64")}"`],
      ['src="./studio-logo.svg"', `src="data:image/svg+xml;base64,${studioLogo.toString("base64")}"`]
    ]) {
      if (!page.includes(source)) throw new Error(`Studio sign-in HTML is missing ${source}`);
      page = page.replace(source, value);
    }
    await writeFile(join(publicOutput, "sign-in.html"), page);
  })(),
  ...["favicon.svg", "studio-logo.svg"].map((name) =>
    copyFile(join(studioDirectory, "public", name), join(publicOutput, "assets", name))),
  // 配色・角丸・文字のトークン（src/ui-tokens.ts）は全ページが最初に読む studio.css の先頭に置く（#159）。
  // 本文の編集部品の CSS（CSP で inline の <style> を使えない）は studio.css の後ろに足す
  (async () => {
    // サイト分析（SiteAnalytics）と接続欄（SiteApps）の CSS もここに入れる（アナリティクスのタブ）
    const [studioCss, { studioRichTextCss }, { siteLanguageSettingsCss }, { siteAnalyticsCss }, { siteAppsCss }, uiTokensCss] = await Promise.all([
      readFile(join(studioDirectory, "public", "studio.css"), "utf8"),
      cssModule("rich-text-style.ts", studioDirectory),
      cssModule("site-language-settings-style.ts", join(studioDirectory, "..", "src")),
      cssModule("analytics-style.ts", join(studioDirectory, "..", "src")),
      cssModule("site-apps-style.ts", join(studioDirectory, "..", "src")),
      tokensCss()
    ]);
    await writeFile(join(publicOutput, "assets", "studio.css"), `${uiTokensCss.trim()}\n${studioCss.trim()}\n${studioRichTextCss.trim()}\n${withoutTokens(siteLanguageSettingsCss, uiTokensCss, "siteLanguageSettingsCss").trim()}\n${withoutTokens(siteAnalyticsCss, uiTokensCss, "siteAnalyticsCss").trim()}\n${withoutTokens(siteAppsCss, uiTokensCss, "siteAppsCss").trim()}\n`);
  })(),
  // トークンの書体（Inter・Noto Sans JP）の @font-face は、中身で名前の変わる assets/fonts/fonts-<hash>.css に分ける（no-store の studio.css を太らせず、長くキャッシュさせる）
  (async () => {
    const css = await webFonts();
    fontsStylesheet = `fonts-${fingerprint(css)}.css`;
    await writeFile(join(publicOutput, "assets", "fonts", fontsStylesheet), css);
  })(),
  // 部品の CSS は先頭にトークンを持つ（ほかのホストは <style> だけで描ける）。Studio は studio.css で読むので外す
  (async () => {
    const [{ projectViewCss }, uiTokensCss] = await Promise.all([cssModule("project-view-style.ts", join(studioDirectory, "..", "src")), tokensCss()]);
    await writeFile(join(publicOutput, "assets", "project-view.css"), withoutTokens(projectViewCss, uiTokensCss, "projectViewCss"));
  })(),
  // CMS のコレクション画面の CSS（部品の inline の <style> は CSP で当たらない）
  (async () => {
    const [{ collectionCss }, uiTokensCss] = await Promise.all([cssModule("collection-style.ts", join(studioDirectory, "..", "src")), tokensCss()]);
    await writeFile(join(publicOutput, "assets", "collection.css"), withoutTokens(collectionCss, uiTokensCss, "collectionCss"));
  })(),
  // 翻訳の画面だけの CSS（localizationWorkspaceCss は collectionCss の後ろに足したもの。collectionCss は上の collection.css）
  (async () => {
    const [{ collectionCss }, { localizationWorkspaceCss }] = await Promise.all([
      cssModule("collection-style.ts", join(studioDirectory, "..", "src")),
      cssModule("localization-workspace-style.ts", join(studioDirectory, "..", "src"))
    ]);
    if (!localizationWorkspaceCss.startsWith(collectionCss)) throw new Error("localizationWorkspaceCss no longer starts with collectionCss");
    await writeFile(join(publicOutput, "assets", "localization.css"), localizationWorkspaceCss.slice(collectionCss.length));
  })()
]);

// Cloudflare の asset cache は配備後も同じ URL の旧 app.js を返し得る。HTML とその参照先を内容で版付けし、
// 旧 entry と新 chunk の組み合わせで Studio が白画面になるのを防ぐ。
let indexHtml = await readFile(join(publicOutput, "index.html"), "utf8");
if (!fontsStylesheet || !indexHtml.includes("/assets/fonts.css")) throw new Error("Studio HTML is missing /assets/fonts.css");
indexHtml = indexHtml.replace("/assets/fonts.css", `/assets/fonts/${fontsStylesheet}`);
for (const name of ["studio.css", "project-view.css", "collection.css", "localization.css", "app.js"]) {
  const source = join(publicOutput, "assets", name);
  const versioned = name.replace(/\.(css|js)$/u, `-${fingerprint(await readFile(source))}.$1`);
  const deferred = name === "collection.css" || name === "localization.css";
  const attribute = name.endsWith(".js") ? null : deferred ? "data-href" : "href";
  const reference = attribute ? `${attribute}="/assets/${name}"` : `/assets/${name}`;
  if (!indexHtml.includes(reference)) throw new Error(`Studio HTML is missing ${reference}`);
  await copyFile(source, join(publicOutput, "assets", versioned));
  indexHtml = indexHtml.replace(reference, attribute ? `${attribute}="/assets/${versioned}"` : `/assets/${versioned}`);
}
// 本体の読込失敗を読み直す inline script は、Worker の CSP で中身の hash だけを許す。
const loadRetryScript = /<script>([\s\S]*?)<\/script>/u.exec(indexHtml)?.[1];
if (!loadRetryScript) throw new Error("Studio HTML is missing the load retry script");
const loadRetryScriptSource = `'sha256-${createHash("sha256").update(loadRetryScript).digest("base64")}'`;
const indexName = `index-${fingerprint(indexHtml)}.html`;
await Promise.all([
  writeFile(join(publicOutput, "index.html"), indexHtml),
  writeFile(join(publicOutput, indexName), indexHtml)
]);
// 地図は、枠が画面に近づいたときに presentation が読む。Leaflet の CSS は文字列で入れ、ライセンス表示を残す。
const leafletLicense = await readFile(join(studioDirectory, "..", "node_modules", "leaflet", "LICENSE"), "utf8");
const [publicNihoEmbedsPath, publicPresentationPath, publicFormsPath, publicMapPath] = await Promise.all([
  publicScript("niho-embeds"), publicScript("presentation"), publicScript("forms"),
  publicScript("map", { loader: { ".css": "text" }, banner: { js: `/*! Includes Leaflet (https://leafletjs.com)\n${leafletLicense.trim()}\n*/` } })
]);
const publicRenderDefines = {
  __PUBLIC_NIHO_EMBEDS_PATH__: JSON.stringify(publicNihoEmbedsPath),
  __PUBLIC_PRESENTATION_PATH__: JSON.stringify(publicPresentationPath),
  __PUBLIC_FORMS_PATH__: JSON.stringify(publicFormsPath),
  __PUBLIC_MAP_PATH__: JSON.stringify(publicMapPath),
  // フォームの Turnstile の site key（公開値。#731）。無ければフォームを含むページを公開しない。
  __PUBLIC_FORMS_SITE_KEY__: JSON.stringify(process.env.STUDIO_TURNSTILE_SITE_KEY ?? "")
};
// 固定ページ・CMS の公開生成コードと、その依存コード、公開 runtime の版から描画の版を決める。
// Studio の画面や管理 API の変更で、公開物をすべて作り直すことを防ぐ。
const { outputFiles: [renderer] } = await build(publicationRendererBuildOptions(publicRenderDefines));
const rendererVersion = fingerprint(renderer.contents);
const { outputFiles: [worker] } = await build({
  ...workerBundleOptions,
  // 入口は worker-entry.ts（和文のサブセットを作る WASM を登録する）。WASM は dist/font-subset/ に置き、wrangler が module にする。
  entryPoints: [join(studioDirectory, "worker-entry.ts")],
  outfile: join(outputDirectory, "worker.js"),
  plugins: [fontSubsetWasmPlugin({ mode: "worker", outdir: outputDirectory })],
  define: {
    ...publicRenderDefines,
    __STUDIO_INDEX_PATH__: JSON.stringify(`/${indexName}`),
    __STUDIO_LOAD_RETRY_SCRIPT_SOURCE__: JSON.stringify(loadRetryScriptSource),
    __STUDIO_RENDERER_VERSION__: JSON.stringify(rendererVersion)
  }
});
if (!worker.text.includes(rendererVersion)) throw new Error("The Studio worker bundle lost the renderer version");
await writeFile(join(outputDirectory, "worker.js"), worker.text);

async function publicScript(name, options = {}) {
  const result = await build({
    entryPoints: [join(studioDirectory, `public-${name}.ts`)],
    bundle: true, format: "esm", platform: "browser", target: "es2022", minify: true, legalComments: "none", write: false, ...options
  });
  const bytes = result.outputFiles[0].contents;
  const directories = [join(publicOutput, "_niho"), join(publicSitesOutput, "_niho")];
  const file = `${name}-${fingerprint(bytes)}.js`;
  // 版の無い写しは、公開 Worker が前の版の名前に今の版を返すときに読む（#777）。HTML からは参照しない。
  await Promise.all(directories.map(async (directory) => {
    await mkdir(directory, { recursive: true });
    await Promise.all([writeFile(join(directory, file), bytes), writeFile(join(directory, `${name}.js`), bytes)]);
  }));
  return `/_niho/${file}`;
}

function fingerprint(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

/**
 * Studio の画面の書体（トークン --nw-font の Inter と Noto Sans JP）を自前で配る。STUDIO 社と同じ書体で描き、CSP は font-src 'self' のまま。
 * Fontsource の可変フォント（wght 100〜900）の woff2 を assets/fonts/<名前>-<版>/ に写し、その @font-face の CSS（assets/fonts/ から見た相対の url）を返す。
 * unicode-range ごとに分かれているので、ブラウザは画面に出る文字の分だけ読む。版や中身ごとに場所が変わるので、Worker は長くキャッシュさせる（worker.ts の VERSIONED_FONT_PATH）。
 */
async function webFonts() {
  // 関数の中に置く（build は上の top-level await で走るので、下の const はまだ初期化されていない）
  const fonts = [
    { packageName: "@fontsource-variable/inter", family: "Inter" },
    { packageName: "@fontsource-variable/noto-sans-jp", family: "Noto Sans JP" }
  ];
  const faces = [];
  for (const { packageName, family } of fonts) {
    const packageDirectory = join(studioDirectory, "..", "node_modules", ...packageName.split("/"));
    const { version } = JSON.parse(await readFile(join(packageDirectory, "package.json"), "utf8"));
    if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error(`${packageName} has an unexpected version: ${version}`);
    const directory = `${packageName.split("/")[1]}-${version}`;
    const output = join(publicOutput, "assets", "fonts", directory);
    await mkdir(output, { recursive: true });
    const rules = (await readFile(join(packageDirectory, "wght.css"), "utf8")).match(/@font-face\s*\{[^}]*\}/gu) ?? [];
    if (rules.length === 0) throw new Error(`${packageName}/wght.css has no @font-face`);
    for (const rule of rules) {
      const file = /src:\s*url\(\.\/files\/([a-z0-9-]+\.woff2)\)/u.exec(rule)?.[1];
      if (!file || !/font-family:\s*'[^']+ Variable';/u.test(rule) || !/font-weight:\s*100 900;/u.test(rule)) throw new Error(`${packageName}/wght.css has an unexpected @font-face`);
      await copyFile(join(packageDirectory, "files", file), join(output, file));
      faces.push(rule
        .replace(/font-family:\s*'[^']+';/u, `font-family:"${family}";`)
        .replace(`url(./files/${file})`, `url(${directory}/${file})`)
        .replace(/\s*([{};:,])\s*/gu, "$1"));
    }
    // SIL Open Font License 1.1。フォントと一緒に配る
    await copyFile(join(packageDirectory, "LICENSE"), join(output, "OFL.txt"));
  }
  return faces.join("\n");
}

/** src/ui-tokens.ts のトークンの CSS。 */
async function tokensCss() {
  const { uiTokensCss } = await cssModule("ui-tokens.ts", join(studioDirectory, "..", "src"));
  return uiTokensCss;
}

/** 部品の CSS から先頭のトークンを外す。先頭に無ければ build を止める（studio.css だけが定義を持つ前提が崩れるため）。 */
function withoutTokens(css, uiTokensCss, name) {
  if (!css.startsWith(uiTokensCss)) throw new Error(`${name} no longer starts with uiTokensCss`);
  return css.slice(uiTokensCss.length);
}

/** CSS の文字列を export する TS を読み込む。 */
async function cssModule(file, directory) {
  const result = await build({
    entryPoints: [join(directory, file)],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false
  });
  const source = result.outputFiles[0]?.text;
  if (!source) throw new Error(`${file} build produced no output`);
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
}

const workerBundle = await readFile(join(outputDirectory, "worker.js"), "utf8");
for (const forbidden of ["https://api.niho.life", "https://api-stg.niho.life"]) {
  if (workerBundle.includes(forbidden)) throw new Error(`Frozen editor upstream entered the Studio Worker bundle: ${forbidden}`);
}
