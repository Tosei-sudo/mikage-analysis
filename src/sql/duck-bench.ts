// 試作（DuckDB を試す）: ページの中で SQLite と DuckDB の速さを比べる（#duckdb-bench で開くと window.__duckBench）。
import init from "@sqlite.org/sqlite-wasm";
import WASM from "virtual:sqlite-wasm";
import { gunzip64 } from "./load";
import { Database, col, setSqlite, type Column } from "./engine";
import { DuckDatabase } from "./duck";
import { loadDuck } from "./duck-load";

/** SQLite を読み込む（かかった時間。load.ts の loadSqlite と同じ道）。 */
async function loadSqliteTimed() {
  const t0 = performance.now();
  const wasmBinary = await gunzip64(WASM);
  const t1 = performance.now();
  const s = await (init as unknown as (m: object) => ReturnType<typeof init>)({ wasmBinary, print: () => {}, printErr: () => {} });
  setSqlite(s);
  return { gunzip: t1 - t0, instantiate: performance.now() - t1 };
}

/** 観測記録らしい表（n 行）。日時は 'YYYY-MM-DD HH:MM:SS' の文字（今の SQLite と同じ）。 */
export function sample(n: number, seed = 1): { columns: Column[]; rows: unknown[][]; images: { columns: Column[]; rows: unknown[][] } } {
  let x = seed >>> 0;
  const rnd = () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const kinds = ["船", "車", "航空機", "建物", "コンテナ", "クレーン", "タンク", "その他"];
  const pad = (v: number) => String(v).padStart(2, "0");
  const t0 = Date.UTC(2025, 0, 1);
  const nImages = Math.max(10, Math.round(n / 40));
  const rows: unknown[][] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(t0 + Math.floor(rnd() * 700 * 86400) * 1000);
    const time = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
    const lon = 139.6 + rnd() * 0.3, lat = 35.3 + rnd() * 0.3;
    rows.push([i + 1, `IMG${String(Math.floor(rnd() * nImages)).padStart(6, "0")}`, kinds[Math.floor(rnd() ** 1.6 * kinds.length)], `個体${Math.floor(rnd() * 500)}`,
      time, Math.round(rnd() * 3000) / 10, rnd() < 0.05 ? null : Math.round(rnd() * 360), `POINT (${lon.toFixed(6)} ${lat.toFixed(6)})`, rnd() < 0.3 ? "備考あり" : null]);
  }
  const columns = [col("OBJECTID", "INTEGER", { oid: true }), col("IMAGE_ID"), col("KIND"), col("MEMBER"), col("IMAGE_TIME"), col("LENGTH_M", "REAL"),
    col("HEADING", "INTEGER"), col("SHAPE"), col("NOTE")];
  const sats = ["OPTX1", "OPTX2", "SARY1", "SARY2"];
  const images = {
    columns: [col("OBJECTID", "INTEGER", { oid: true }), col("IMG_ID"), col("SAT"), col("ACQ_TIME"), col("CLOUD", "REAL")],
    rows: Array.from({ length: nImages }, (_v, i) => {
      const d = new Date(t0 + Math.floor(rnd() * 700 * 86400) * 1000);
      return [i + 1, `IMG${String(i).padStart(6, "0")}`, sats[i % 4], `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:00:00`, Math.round(rnd() * 100)];
    }),
  };
  return { columns, rows, images };
}

/** 比べる問い（[名前, SQLite の SQL, DuckDB の SQL（同じなら null）]）。 */
export const QUERIES: [string, string, string | null][] = [
  ["件数", `SELECT COUNT(*) AS n FROM TBL_OBSERVATION`, null],
  ["種別ごとの件数", `SELECT KIND, COUNT(*) AS n FROM TBL_OBSERVATION GROUP BY KIND ORDER BY n DESC`, null],
  ["月ごと・種別ごと", `SELECT substr(IMAGE_TIME, 1, 7) AS m, KIND, COUNT(*) AS n FROM TBL_OBSERVATION GROUP BY 1, 2 ORDER BY 1, 2`, null],
  ["月ごと（日付の関数）", `SELECT strftime('%Y-%m', IMAGE_TIME) AS m, COUNT(*) AS n FROM TBL_OBSERVATION GROUP BY 1 ORDER BY 1`,
    `SELECT strftime(CAST(IMAGE_TIME AS TIMESTAMP), '%Y-%m') AS m, COUNT(*) AS n FROM TBL_OBSERVATION GROUP BY 1 ORDER BY 1`],
  ["個体ごとの中央値・標準偏差", `SELECT MEMBER, MEDIAN(LENGTH_M) AS md, STDDEV(LENGTH_M) AS sd FROM TBL_OBSERVATION GROUP BY 1 ORDER BY 1`, null],
  ["画像と結合・衛星ごと", `SELECT i.SAT, o.KIND, COUNT(*) AS n, AVG(o.LENGTH_M) AS len FROM TBL_OBSERVATION o JOIN TBL_IMAGE_CATALOG i ON o.IMAGE_ID = i.IMG_ID GROUP BY 1, 2 ORDER BY 1, 2`, null],
  ["前の記録からの日数（窓関数）", `SELECT MEMBER, AVG(d) AS avg_days FROM (SELECT MEMBER, julianday(IMAGE_TIME) - julianday(LAG(IMAGE_TIME) OVER (PARTITION BY MEMBER ORDER BY IMAGE_TIME)) AS d FROM TBL_OBSERVATION) GROUP BY 1 ORDER BY 1`,
    `SELECT MEMBER, AVG(d) AS avg_days FROM (SELECT MEMBER, epoch(CAST(IMAGE_TIME AS TIMESTAMP) - CAST(LAG(IMAGE_TIME) OVER (PARTITION BY MEMBER ORDER BY IMAGE_TIME) AS TIMESTAMP)) / 86400.0 AS d FROM TBL_OBSERVATION) GROUP BY 1 ORDER BY 1`],
  ["異なる画像の数", `SELECT KIND, COUNT(DISTINCT IMAGE_ID) AS n FROM TBL_OBSERVATION GROUP BY 1 ORDER BY 1`, null],
  ["文字で絞る（LIKE）", `SELECT COUNT(*) AS n FROM TBL_OBSERVATION WHERE MEMBER LIKE '%12%' AND NOTE IS NOT NULL`, null],
  ["並べ替えて上位 100", `SELECT * FROM TBL_OBSERVATION ORDER BY LENGTH_M DESC, OBJECTID LIMIT 100`, null],
  ["すべての行（SELECT *）", `SELECT * FROM TBL_OBSERVATION`, null],
];

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];

async function run(n = 100_000, repeat = 3) {
  const sqliteLoad = await loadSqliteTimed();
  const duckLoad = await loadDuck();
  const data = sample(n);
  const out: Record<string, unknown> = { n, sqliteLoad, duckLoad, ua: navigator.userAgent };
  const loadTimes = { sqlite: [] as number[], duck: [] as number[] };
  let sq: Database | null = null, dk: DuckDatabase | null = null;
  for (let r = 0; r < repeat; r++) {
    sq?.close(); dk?.close();
    let t = performance.now();
    sq = new Database();
    sq.add("TBL_OBSERVATION", data.columns, data.rows);
    sq.add("TBL_IMAGE_CATALOG", data.images.columns, data.images.rows);
    loadTimes.sqlite.push(performance.now() - t);
    t = performance.now();
    dk = new DuckDatabase();
    dk.add("TBL_OBSERVATION", data.columns, data.rows);
    dk.add("TBL_IMAGE_CATALOG", data.images.columns, data.images.rows);
    loadTimes.duck.push(performance.now() - t);
  }
  out.tableLoad = { sqlite: median(loadTimes.sqlite), duck: median(loadTimes.duck) };
  const queries: unknown[] = [];
  for (const [name, a, b] of QUERIES) {
    const ts: number[] = [], td: number[] = [];
    let ra = 0, rb = 0, ea = "", eb = "";
    for (let r = 0; r < repeat; r++) {
      let t = performance.now();
      try { ra = sq!.run(a).rows.length; } catch (e) { ea = (e as Error).message; }
      ts.push(performance.now() - t);
      t = performance.now();
      try { rb = dk!.run(b ?? a).rows.length; } catch (e) { eb = (e as Error).message; }
      td.push(performance.now() - t);
    }
    queries.push({ name, sqlite: median(ts), duck: median(td), rows: [ra, rb], errors: [ea, eb], rewritten: Boolean(b) });
  }
  out.queries = queries;
  sq?.close(); dk?.close();
  return out;
}

(window as unknown as { __duckBench: unknown }).__duckBench = { run, loadDuck, sample };
