# DuckDB-wasm の試作（マージしない）

2026-12-19。SQLite の代わりに DuckDB-wasm（@duckdb/duckdb-wasm 1.33.1-dev57.0、DuckDB v1.5.4、メインのスレッドで動く blocking 版）を試した。

- `src/sql/duck.ts`: engine.ts の Database と同じ口（add・run）を DuckDB で。読み取りの守りは `SELECT * FROM query('…')`（SELECT 1 つだけ受け付ける）と設定（enable_external_access=false・拡張を読まない・lock_configuration）
- `src/sql/duck-load.ts`・`duck-bench.ts`: HTML の中の wasm から読み込む・ページの中で速さを比べる（`dist/index.html#duckdb-bench` を開き `__duckBench.run(100000)`）
- 影: `DUCK_SHADOW=/tmp/x.jsonl DUCK_DATES=text|timestamp npx vitest run --config tests/duck/vitest.shadow.config.ts` で、単体テストの SQL を同じ表で DuckDB にも流して比べる（結果は shadow-differences.json）
- `tests/duck/dialect.test.ts`: SQLite でよく書く 46 の書き方を両方で（結果は dialect.json）
- 速さの結果: bench-100000.json（4 vCPU の Xeon 2.3 GHz、headless Chromium）
