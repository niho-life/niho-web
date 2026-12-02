// studio/font-subset-wasm.mjs の esbuild plugin が解決する module。Worker では WebAssembly.Module、Node のテストでは Uint8Array。
declare module "niho-font-subset:harfbuzz.wasm" {
  const module: WebAssembly.Module | Uint8Array<ArrayBuffer>;
  export default module;
}
declare module "niho-font-subset:woff2.wasm" {
  const module: WebAssembly.Module | Uint8Array<ArrayBuffer>;
  export default module;
}
declare module "niho-font-subset:woff2-glue" {
  /** wawoff2 の emscripten の glue。渡した object に compress などを足して返す。 */
  export function createWoff2Module(module: Record<string, unknown>): Record<string, unknown>;
}
