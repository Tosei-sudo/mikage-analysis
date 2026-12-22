declare module "virtual:sqlite-wasm" {
  /** sqlite3.wasm を gzip して base64 にしたもの。 */
  const text: string;
  export default text;
}
declare module "virtual:oxigraph-wasm" {
  /** Oxigraph の web_bg.wasm を gzip して base64 にしたもの。 */
  const text: string;
  export default text;
}
declare module "virtual:lerc-wasm" {
  /** LERC（標高のタイル）の lerc-wasm.wasm を gzip して base64 にしたもの。 */
  const text: string;
  export default text;
}
/** 版（package.json の version と、ビルドしたときのコミット）。vite.config.ts の define。 */
declare const __MIKAGE_ANALYSIS_VERSION__: string;
