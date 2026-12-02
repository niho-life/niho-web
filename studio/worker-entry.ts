// Studio Worker の入口。和文のサブセットを作る WASM（harfbuzz・woff2）は、ここでだけ読み込んで登録する。
// テストは worker.ts を直接 bundle するので、WASM を含めずに済む（登録が無ければサブセットは作らない）。
import worker from "./worker.js";
import { registerFontSubsetter } from "./managed-font-subset-build.js";
import { subsetFontToWoff2 } from "./managed-font-subset.js";

registerFontSubsetter(subsetFontToWoff2);
export default worker;
