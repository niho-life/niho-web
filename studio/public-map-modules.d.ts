/** esbuild の text loader で、公開ページの地図の CSS を文字列として読む。 */
declare module "leaflet/dist/leaflet.css" {
  const css: string;
  export default css;
}
