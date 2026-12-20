// 第 4 弾（高度 10）の続き: 言葉で作る（MIKAGE に SQL を書かせ、見せ方を選ぶ）、地名ごとの色分け地図（地名の列で地域の形と結ぶ）、
// 空間の集計（面の中・近くの記録。ST_NEAR・ST_DISTANCE_KM）。
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, setSqlite } from "../../src/sql/engine";
import { parseShape, shapesDistanceKm, stDistanceKm, stNear } from "../../src/sql/geo";
import { DataStore } from "../../src/dash/data";
import { autoLayer } from "../../src/map/spec";
import { answerWords, askWords, pickShown, shownIn, wordsPanel, WordsError } from "../../src/dash/words";
import { spatialAgg, spatialAtOf, spatialOf, spatialSql } from "../../src/dash/spatial";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

describe("言葉で作る", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("言葉に書いた見せ方", () => {
    expect(shownIn("地名ごとの記録の数を地図に")).toEqual({ kind: "map" });
    expect(shownIn("種別の割合")).toEqual({ kind: "chart", chart: "pie" });
    expect(shownIn("月ごとの推移")).toEqual({ kind: "chart", chart: "line" });
    expect(shownIn("依頼の一覧")).toEqual({ kind: "table" });
    expect(shownIn("今月の記録は何件")).toBeNull();
  });

  it("結果の形から選ぶ: 1 行 1 数 → 数値、地名と数 → 地図、日付 → 折れ線、文字と数 → 棒、ほかは表", () => {
    expect(pickShown("今月の記録は何件", ["COUNT(*)"], [[12]])).toMatchObject({ kind: "number", number: { value: "COUNT(*)" } });
    const place = pickShown("地名ごとの記録の数", ["PLACE_NAME", "n"], [["呉", 3], ["舞鶴", 5]]);
    expect(place.kind).toBe("map");
    expect(place.map[0]).toMatchObject({ draw: "area", place: { kind: "area", col: "PLACE_NAME" }, color: "n", colorMode: "value" });
    expect(pickShown("月ごと", ["m", "n"], [["2026-10-01", 3], ["2026-11-01", 5]]).chart).toMatchObject({ kind: "line", x: "m", ys: ["n"] });
    expect(pickShown("種別ごと", ["KIND", "n"], [["船舶", 3], ["航空機", 5]]).chart).toMatchObject({ kind: "bar", x: "KIND", ys: ["n"] });
    expect(pickShown("一覧", ["ID", "NAME"], [["a", "b"]]).kind).toBe("table");
    // 言葉が先: 円グラフ・表
    expect(pickShown("種別の割合", ["KIND", "n"], [["船舶", 3], ["航空機", 5]]).chart).toMatchObject({ kind: "pie", x: "KIND", ys: ["n"] });
    expect(pickShown("地名ごとの数を表で", ["PLACE_NAME", "n"], [["呉", 3], ["舞鶴", 5]]).kind).toBe("table");
    // 地図と書いても位置の列がなければ、理由を添えてグラフに
    const no = pickShown("種別ごとの数を地図に", ["KIND", "n"], [["船舶", 3], ["航空機", 5]]);
    expect(no.kind).toBe("chart");
    expect(no.problem).toMatch(/^地図は不可（位置の列なし。.*）。グラフで表示$/);
  });

  it("パネル: 題は MIKAGE の題、問いは MIKAGE が返した SQL、説明に言葉", () => {
    const { panel, problem } = wordsPanel("種別ごとの件数を棒グラフで", { sql: "SELECT KIND, COUNT(*) AS n FROM TBL_OBSERVATION WHERE (DELETED_AT IS NULL) GROUP BY KIND", written: "x", title: "種別ごとの件数" },
      ["KIND", "n"], [["船舶", 3], ["航空機", 5]]);
    expect(problem).toBe("");
    expect(panel).toMatchObject({ kind: "chart", title: "種別ごとの件数", lang: "sql", data: "", note: "言葉で作成: 種別ごとの件数を棒グラフで", w: 6, h: 5 });
    expect(panel.text).toContain("DELETED_AT IS NULL");
    expect(panel.chart).toMatchObject({ kind: "bar", x: "KIND", ys: ["n"] });
  });

  it("MIKAGE に送る（直すときは前の SQL とエラーも）・理由はそのまま・届かなければ", async () => {
    const sent: unknown[] = [];
    const answers = [
      { status: 200, body: { sql: "SELECT 1", written: "SELECT 1", title: "t" } },
      { status: 200, body: { error: { code: 400, message: "この問いには表からの回答不可（生成 AI: 天気なし）" } } },
      { status: 404, body: { error: { code: 404, message: "この MIKAGE は言葉でパネルを作らない（生成 AI の「ミカゲと話す」の設定なし）" } } },
    ];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      sent.push([url, JSON.parse(String(init.body))]);
      const a = answers.shift()!;
      return { status: a.status, ok: a.status === 200, text: async () => JSON.stringify(a.body) };
    }));
    expect(await askWords("q", { written: "SELECT NOPE", error: "no such column: NOPE" })).toEqual({ sql: "SELECT 1", written: "SELECT 1", title: "t" });
    expect(sent[0]).toEqual(["mikage/words", { question: "q", written: "SELECT NOPE", error: "no such column: NOPE" }]);
    await expect(askWords("天気")).rejects.toThrow("この問いには表からの回答不可（生成 AI: 天気なし）");
    await expect(askWords("q")).rejects.toThrow(/設定なし/);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(askWords("q")).rejects.toBeInstanceOf(WordsError);
  });
});

describe("言葉から答えまで（言葉で作る・ミカゲと話す）", () => {
  afterEach(() => vi.unstubAllGlobals());
  const words = (bodies: unknown[]) => {
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return { status: 200, ok: true, text: async () => JSON.stringify(bodies.shift()) };
    }));
    return sent;
  };

  it("実行できた SQL はそのまま・誤りは SQL とエラーを伝えて 1 回だけ書き直させる", async () => {
    const sent = words([{ sql: "SELECT NOPE", written: "SELECT NOPE", title: "t" }, { sql: "SELECT 1", written: "SELECT 1", title: "t" }]);
    const stages: string[] = [];
    const run = vi.fn(async (q: string) => {
      if (q.includes("NOPE")) throw new Error("no such column: NOPE");
      return { columns: ["n"], rows: [[1]] };
    });
    const got = await answerWords("q", run, { stage: (s) => stages.push(s) });
    expect(got).toMatchObject({ answer: { sql: "SELECT 1" }, result: { rows: [[1]] }, retried: true });
    expect(sent).toEqual([{ question: "q" }, { question: "q", written: "SELECT NOPE", error: "no such column: NOPE" }]);
    expect(stages.some((s) => s.includes("書き直し"))).toBe(true);
    // 2 回目も誤りならそのエラー
    words([{ sql: "SELECT NOPE" }, { sql: "SELECT NOPE" }]);
    await expect(answerWords("q", run)).rejects.toThrow("no such column: NOPE");
    // 書き直させないエラー（読み込みが多いなど）はそのまま
    words([{ sql: "SELECT NOPE" }]);
    await expect(answerWords("q", run, { again: () => false })).rejects.toThrow("no such column: NOPE");
    expect(run).toHaveBeenCalledTimes(5);
  });
});

describe("地名ごとの色分け地図", () => {
  it("地名の列（PLACE_NAME）でも地域の形と結ぶ・数で色分け", () => {
    expect(autoLayer("x", ["PLACE_NAME", "件数"], [["呉", 2], ["舞鶴", 5]])).toMatchObject({ draw: "area", place: { kind: "area", col: "PLACE_NAME" }, color: "件数", colorMode: "value" });
    expect(autoLayer("x", ["地名", "件数"], [["呉", 2]])).toMatchObject({ place: { kind: "area", col: "地名" } });
  });
});

describe("空間の集計（面の中・近く）", () => {
  const sq = (x: number, y: number, d: number) => `POLYGON ((${x} ${y}, ${x + d} ${y}, ${x + d} ${y + d}, ${x} ${y + d}, ${x} ${y}))`;

  it("距離（km）と km 以内", () => {
    // 緯度 35 度で経度 0.01 度 ≒ 0.912 km
    expect(shapesDistanceKm(parseShape("POINT (139 35)")!, parseShape("POINT (139.01 35)")!)).toBeCloseTo(0.912, 2);
    expect(stDistanceKm("POINT (1 1)", sq(0, 0, 2))).toBe(0);
    expect(stDistanceKm("POINT (139.02 35.005)", sq(139, 35, 0.01))).toBeCloseTo(0.912, 2);
    expect(stNear("POINT (139.02 35.005)", sq(139, 35, 0.01), 1)).toBe(1);
    expect(stNear("POINT (139.02 35.005)", sq(139, 35, 0.01), 0.5)).toBe(0);
    expect(stNear("POINT (140 36)", sq(139, 35, 0.01), 5)).toBe(0);
    expect(stNear("x", sq(0, 0, 1), 1)).toBeNull();
    const db = new Database();
    expect(db.run(`SELECT ST_NEAR('POINT (139.02 35.005)', '${sq(139, 35, 0.01)}', 1), round(ST_DISTANCE_KM('POINT (139 35)', 'POINT (139.01 35)'), 2)`, {}).rows[0]).toEqual([1, 0.91]);
    db.close();
  });

  it("読む・記録の位置を探す", () => {
    expect(spatialOf({ records: "観測", at: { kind: "lonlat", lon: "LON", lat: "LAT" }, how: "near", km: 9999 })).toEqual({ records: "観測", at: { kind: "lonlat", lon: "LON", lat: "LAT" }, how: "near", km: 500, shape: "SHAPE" });
    expect(spatialOf({ records: "観測", at: { kind: "wkt" } })).toBeNull();
    expect(spatialAtOf(["ID", "SHAPE"], [[1, "POINT (1 2)"]])).toEqual({ kind: "wkt", col: "SHAPE" });
    expect(spatialAtOf(["ID", "LON", "LAT"], [[1, 139, 35]])).toEqual({ kind: "lonlat", lon: "LON", lat: "LAT" });
    expect(spatialAtOf(["ID"], [[1]])).toBeNull();
  });

  it("面ごとに中の記録の数・近くの記録の値の合計（記録のない面も 0）", () => {
    const s = new DataStore();
    s.load("観測", { columns: ["ID", "SHAPE", "N"], rows: [[1, "POINT (1 1)", 2], [2, "POINT (12 12)", 5], [3, "POINT (1.5 0.5)", 1], [4, null, 9], [5, "POINT (2.005 1)", 4]], cut: false });
    s.load("地域", { columns: ["名前", "SHAPE"], rows: [["東", sq(0, 0, 2)], ["西", sq(10, 10, 5)], ["北", sq(50, 50, 1)]], cut: false });
    const inside = spatialOf({ records: "観測", at: { kind: "wkt", col: "SHAPE" }, how: "inside" })!;
    const r = s.run(spatialSql("地域", "名前", inside, "件数", spatialAgg("count", ""), false), {});
    expect(r.columns).toEqual(["名前", "件数"]);
    expect(r.rows).toEqual([["東", 2], ["西", 1], ["北", 0]]);
    // 近く（1 km 以内: 東の縁から 0.005 度 ≒ 0.56 km の 5 も）・値の合計・地図用に形も
    const near = { ...inside, how: "near" as const, km: 1 };
    const m = s.run(spatialSql("地域", "名前", near, "Nの合計", spatialAgg("sum", "N"), true), {});
    expect(m.columns).toEqual(["名前", "SHAPE", "Nの合計"]);
    expect(m.rows.map((x) => [x[0], x[2]])).toEqual([["東", 7], ["西", 5], ["北", 0]]);
    // 経度・緯度の記録
    s.load("点", { columns: ["LON", "LAT"], rows: [[1, 1], [11, 11], [null, 1]], cut: false });
    const ll = spatialOf({ records: "点", at: { kind: "lonlat", lon: "LON", lat: "LAT" } })!;
    expect(s.run(spatialSql("地域", "名前", ll, "件数", spatialAgg("count", ""), false), {}).rows).toEqual([["東", 1], ["西", 1], ["北", 0]]);
  });
});
