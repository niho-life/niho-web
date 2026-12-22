import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const workerBundleOptions = {
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "none",
  write: false
};

/** 公開物の生成と入力の読み取りが使うコードだけを、実際の Worker と同じ設定で bundle する。 */
export function publicationRendererBuildOptions(define) {
  return {
    ...workerBundleOptions,
    stdin: {
      contents: `export { prepareManagedPagePublicationBatch } from "./managed-page-publication.js";
export { prepareManagedCmsStaticRoutes } from "./managed-cms-static.js";
export { readPageSource } from "./managed-page-source.js";`,
      resolveDir: dirname(fileURLToPath(import.meta.url))
    },
    define
  };
}
