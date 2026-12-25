// ブラウザで SQLite（WebAssembly）を読み込む（はじめて使うとき）。
import WASM from "@sqlite.org/sqlite-wasm/sqlite3.wasm?url";
import { part, partFile } from "../core/parts";
import { setSqlite } from "./engine";

let loading: Promise<void> | null = null;

/** 1 回だけ読み込む（2 回目からは同じ Promise。読めなかったら、次に使うときにもう一度）。 */
export function loadSqlite(): Promise<void> {
  loading ??= (async () => {
    const [{ default: init }, wasmBinary] = await Promise.all([part(() => import("@sqlite.org/sqlite-wasm")), partFile(WASM).then((r) => r.arrayBuffer())]);
    const s = await (init as unknown as (m: object) => ReturnType<typeof init>)({ wasmBinary, print: () => {}, printErr: () => {} });
    setSqlite(s);
  })().catch((e) => { loading = null; throw e; });
  return loading;
}
