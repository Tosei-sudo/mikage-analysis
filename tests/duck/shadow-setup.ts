// 試作（DuckDB を試す）: 単体テストの SQL を、同じ表で DuckDB にも流して比べ、違いを JSONL に書く。
// DUCK_SHADOW=<出力の JSONL> DUCK_DATES=text|timestamp npx vitest run --config tests/duck/vitest.shadow.config.ts
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DuckDatabase, setDuck, type DateMode, type DuckLib } from "../../src/sql/duck";
import type { Result } from "../../src/sql/engine";

const require = createRequire(import.meta.url);
const duckdb = require("@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs");
const D = require.resolve("@duckdb/duckdb-wasm/dist/duckdb-eh.wasm").replace(/duckdb-eh\.wasm$/, "");
const out = process.env.DUCK_SHADOW!;
const dates = (process.env.DUCK_DATES ?? "text") as DateMode;

const g = globalThis as { __duckLib?: DuckLib; __duckShadow?: unknown };
if (!g.__duckLib) {
  const db = await duckdb.createDuckDB({ mvp: { mainModule: D + "duckdb-mvp.wasm", mainWorker: "" }, eh: { mainModule: D + "duckdb-eh.wasm", mainWorker: "" } },
    new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
  await db.instantiate(() => {});
  db.open({ query: { castBigIntToDouble: true, castDecimalToDouble: true } });
  g.__duckLib = db as DuckLib;
}
setDuck(g.__duckLib!);

const isErr = (r: Result | { error: string }): r is { error: string } => "error" in r;
const norm = (v: unknown) => (typeof v === "number" ? (Number.isInteger(v) ? v : Number(v.toPrecision(10))) : typeof v === "bigint" ? Number(v) : v instanceof Uint8Array ? "<blob>" : v);
const ordered = (sql: string) => /\bORDER\s+BY\b/i.test(sql.replace(/\([^()]*\)/g, ""));

function compare(sql: string, a: Result | { error: string }, b: Result | { error: string }): string {
  if (isErr(a) && isErr(b)) return "both-error";
  if (isErr(a)) return "duck-only-ok";
  if (isErr(b)) return "duck-error";
  const rows = (r: Result) => r.rows.map((x) => JSON.stringify(x.map(norm)));
  const ra = rows(a), rb = rows(b);
  const sameRows = ordered(sql) ? ra.join("\n") === rb.join("\n") : [...ra].sort().join("\n") === [...rb].sort().join("\n");
  const sameNames = a.columns.join("\u0001") === b.columns.join("\u0001");
  if (!sameRows) return sameNames ? "values" : "values+names";
  return sameNames ? "same" : "names";
}

g.__duckShadow = {
  open: () => new DuckDatabase(dates),
  record(e: { sql: string; values?: Record<string, unknown>; sqlite: Result | { error: string }; duck: Result | { error: string } }) {
    const verdict = compare(e.sql, e.sqlite, e.duck);
    const brief = (r: Result | { error: string }) => (isErr(r) ? { error: r.error } : { columns: r.columns, rows: r.rows.slice(0, 5).map((x) => x.map(norm)), n: r.rows.length });
    appendFileSync(out, JSON.stringify({ test: (globalThis as { expect?: { getState(): { currentTestName?: string; testPath?: string } } }).expect?.getState().currentTestName ?? "",
      file: (globalThis as { expect?: { getState(): { testPath?: string } } }).expect?.getState().testPath?.replace(/.*tests\//, "") ?? "",
      verdict, sql: e.sql, values: e.values, sqlite: brief(e.sqlite), duck: brief(e.duck) }) + "\n");
  },
};
