// 試作（DuckDB を試す）: ブラウザで DuckDB（WebAssembly、メインのスレッドで動く blocking 版）を読み込む。wasm は HTML の中（gzip・base64）から戻す。
import { BROWSER_RUNTIME, VoidLogger, createDuckDB } from "duckdb-browser-blocking";
import WASM from "virtual:duckdb-wasm";
import { gunzip64 } from "./load";
import { setDuck, type DuckLib } from "./duck";

export interface DuckTimes {
  gunzip: number;
  instantiate: number;
  open: number;
  version: string;
}

let loading: Promise<DuckTimes> | null = null;

/** 1 回だけ読み込む（かかった時間を返す）。 */
export function loadDuck(): Promise<DuckTimes> {
  loading ??= (async () => {
    const t0 = performance.now();
    const bytes = await gunzip64(WASM);
    const t1 = performance.now();
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/wasm" }));
    const db = await createDuckDB({ mvp: { mainModule: url, mainWorker: "" }, eh: { mainModule: url, mainWorker: "" } }, new VoidLogger(), BROWSER_RUNTIME);
    await db.instantiate(() => {});
    const t2 = performance.now();
    db.open({ query: { castBigIntToDouble: true, castDecimalToDouble: true } });
    setDuck(db as unknown as DuckLib);
    URL.revokeObjectURL(url);
    return { gunzip: t1 - t0, instantiate: t2 - t1, open: performance.now() - t2, version: db.getVersion() };
  })();
  return loading;
}
