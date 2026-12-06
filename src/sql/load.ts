// ブラウザで SQLite（WebAssembly）を読み込む。wasm は HTML の中（gzip・base64）から戻す。
import init from "@sqlite.org/sqlite-wasm";
import WASM from "virtual:sqlite-wasm";
import { setSqlite } from "./engine";

let loading: Promise<void> | null = null;

/** gzip を base64 にした文字を、元のバイトに。 */
export async function gunzip64(text: string): Promise<ArrayBuffer> {
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

/** 1 回だけ読み込む（2 回目からは同じ Promise）。 */
export function loadSqlite(): Promise<void> {
  loading ??= (async () => {
    const wasmBinary = await gunzip64(WASM);
    const s = await (init as unknown as (m: object) => ReturnType<typeof init>)({ wasmBinary, print: () => {}, printErr: () => {} });
    setSqlite(s);
  })();
  return loading;
}
