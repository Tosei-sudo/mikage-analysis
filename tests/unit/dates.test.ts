// 日付を日付として: 日時の差の関数（DAYS_BETWEEN ほか）と、日時の列どうしの引き算の見張り。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, between, col, setSqlite } from "../../src/sql/engine";
import { dateMinus, dateNames, fixDateMinus } from "../../src/sql/dates";
import { setZone } from "../../src/core/zone";
import { binCond, binOrder, binSql, niceWidth, widthOrder, widthSql } from "../../src/sql/bins";
import { binOf, buildKinds, buildSql, buildTitle, type BuildSpec } from "../../src/dash/model";
import { buildSql as builderSql, builderOf, examples, newBuilder, newFigure } from "../../src/sql/builder";
import { esriText, planOf } from "../../src/sql/plan";
import type { Table } from "../../src/sql/esri-read";
import { calcName, calcOf, calcValues, withCalc } from "../../src/dash/calc";
import { kindsOf } from "../../src/dash/data";
import { MAX_BARS, MAX_SEQ_BARS, barVertical, build, gText, type Model } from "../../src/ui/sql/chart-model";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

describe("日時の差の関数", () => {
  it("DAYS_BETWEEN・HOURS_BETWEEN・MINUTES_BETWEEN は 終わり − 始め（小数）。日時でなければ NULL", () => {
    const db = new Database();
    db.add("T", [col("A"), col("B"), col("N", "INTEGER")], [
      ["2026-12-13 10:30:00", "2026-12-15 13:30:00", 1],
      ["2026-12-15 08:00:00", "2026-12-15 05:00:00", 2],
      ["2026-12-15", "2026-12-16", 3],
      [null, "2026-12-16 00:00:00", 4],
      ["あいう", "2026-12-16 00:00:00", 5],
    ]);
    const r = db.run("SELECT DAYS_BETWEEN(A, B), HOURS_BETWEEN(A, B), minutes_between(A, B), B - A FROM T ORDER BY N");
    expect(r.rows[0]).toEqual([2.125, 51, 3060, 0]);
    expect(r.rows[1]).toEqual([-0.125, -3, -180, 0]);
    expect(r.rows[2]).toEqual([1, 24, 1440, 0]);
    expect(r.rows[3]).toEqual([null, null, null, null]);
    expect(r.rows[4].slice(0, 3)).toEqual([null, null, null]);
  });

  it("時刻の表示（日本時間・UTC）が変わっても差は同じ。時差つきの日時も読む", () => {
    for (const z of ["jst", "utc"]) {
      setZone(z);
      expect(between("2026-01-01 00:00:00", "2026-01-02 06:00:00", 86_400_000)).toBe(1.25);
    }
    setZone("jst");
    expect(between("2026-01-01T09:00:00+09:00", "2026-01-01 10:00:00", 3_600_000)).toBe(1);
    expect(between(20261213, "2026-01-01", 1)).toBeNull();
  });
});

describe("日時の列どうしの引き算の見張り", () => {
  const isDate = dateNames(["REG_TIME", "ACQ_TIME", "撮像日時"]);
  it("列どうしの引き算を見つけ、DAYS_BETWEEN(始め, 終わり) に直す", () => {
    const sql = "SELECT REG_TIME - ACQ_TIME AS d, AVG(t1.reg_time - t0.\"ACQ_TIME\") FROM X WHERE REG_TIME - ACQ_TIME > 1";
    const found = dateMinus(sql, isDate);
    expect(found.map((f) => f.text)).toEqual(["REG_TIME - ACQ_TIME", "t1.reg_time - t0.\"ACQ_TIME\"", "REG_TIME - ACQ_TIME"]);
    expect(fixDateMinus(sql, found)).toBe("SELECT DAYS_BETWEEN(ACQ_TIME, REG_TIME) AS d, AVG(DAYS_BETWEEN(t0.\"ACQ_TIME\", t1.reg_time)) FROM X WHERE DAYS_BETWEEN(ACQ_TIME, REG_TIME) > 1");
  });

  it("日本語の列名・括弧の中・CASE の中も", () => {
    const found = dateMinus("SELECT CASE WHEN 撮像日時-ACQ_TIME>0 THEN 1 END, (REG_TIME-撮像日時)", isDate);
    expect(found.map((f) => f.fix)).toEqual(["DAYS_BETWEEN(ACQ_TIME, 撮像日時)", "DAYS_BETWEEN(撮像日時, REG_TIME)"]);
  });

  it("日時でない列・数・文字列・コメント・掛け算と混ざった式は数えない", () => {
    for (const sql of [
      "SELECT N - ACQ_TIME FROM X",
      "SELECT REG_TIME - 1 FROM X",
      "SELECT 'REG_TIME - ACQ_TIME' FROM X -- REG_TIME - ACQ_TIME",
      "SELECT 2 * REG_TIME - ACQ_TIME FROM X",
      "SELECT REG_TIME - ACQ_TIME * 2 FROM X",
      "SELECT x - REG_TIME - ACQ_TIME FROM X",
      "SELECT DAYS_BETWEEN(ACQ_TIME, REG_TIME) FROM X",
      "SELECT julianday(REG_TIME) - julianday(ACQ_TIME) FROM X",
    ]) expect(dateMinus(sql, isDate), sql).toEqual([]);
  });
});

describe("例: 撮像から登録までの時間（直近 30 日）", () => {
  const catalog = (roles: Record<string, string>, name = "TBL_IMAGE_CATALOG"): Table =>
    ({ name, title: "画像カタログ", kind: "TBL_IMAGE_CATALOG", url: "", where: null, roles, spatial: null, columns: [] });
  const of = (...tables: Table[]) => examples(tables).filter((x) => x.name.includes("撮像から登録まで"));
  const ROLES = { id: "IMG_ID", sensor: "SENSOR_NAME", acquired: "ACQ_TIME", registered: "REG_TIME" };

  it("列は設定ファイルの名前で。直近 30 日だけを、登録までの長い順に（未登録は最後）", () => {
    const [x] = of(catalog(ROLES));
    expect(x.name).toBe("画像カタログ: 撮像から登録までの時間（直近 30 日・長い順）");
    const db = new Database();
    const at = (days: number, hours = 0) => String(db.run(`SELECT datetime(NOW(), '-${days} days', '+${hours} hours')`).rows[0][0]);
    db.add("TBL_IMAGE_CATALOG", [col("IMG_ID"), col("SENSOR_NAME"), col("ACQ_TIME"), col("REG_TIME")], [
      ["早い", "S", at(3), at(3, 1.5)], ["未登録", "S", at(2), null], ["遅い", "S", at(29), at(29, 50)], ["古い", "S", at(32), at(32, 99)],
    ]);
    const r = db.run(x.sql);
    expect(r.columns).toEqual(["IMG_ID", "SENSOR_NAME", "ACQ_TIME", "REG_TIME", "登録までの時間"]);
    expect(r.rows.map((v) => [v[0], v[4]])).toEqual([["遅い", 50], ["早い", 1.5], ["未登録", null]]);
  });

  it("直近 30 日の条件はサーバーへ送る", () => {
    const plan = planOf(of(catalog(ROLES))[0].sql, {}, new Map([["tbl_image_catalog", ["TBL_IMAGE_CATALOG", null]]]))!;
    expect(plan.kept.size).toBe(0);
    const sent = [...plan.parts.values()].flat().map((p) => esriText(p, new Map([["acq_time", ["ACQ_TIME", "esriFieldTypeDate"]]]))[0]);
    expect(sent).toEqual([expect.stringMatching(/^ACQ_TIME >= TIMESTAMP '\d{4}-\d\d-\d\d 00:00:00'$/)]);
  });

  it("撮像日時と登録日時のそろったカタログだけ。画像 ID・センサーがなくても", () => {
    expect(of(catalog({ id: "IMG_ID", acquired: "ACQ_TIME" }))).toEqual([]);
    const [x] = of(catalog({ acquired: "A" }), catalog({ acquired: "撮像", registered: "登録" }, "TBL_IMAGE_CATALOG_2"));
    expect(x.sql).toContain('SELECT "撮像", "登録",');
    expect(x.sql).toContain('FROM "TBL_IMAGE_CATALOG_2"');
  });
});

describe("日時の部分の関数", () => {
  it("YEAR・QUARTER・MONTH・DAY・HOUR・WEEKDAY（月曜 1〜日曜 7）。日時でなければ NULL", () => {
    const db = new Database();
    db.add("T", [col("A")], [["2026-12-13 10:30:00"], ["2026-01-05 00:00:00"], ["2026-07-01"], [null], ["あいう"]]);
    const r = db.run("SELECT YEAR(A), QUARTER(A), MONTH(A), DAY(A), HOUR(A), WEEKDAY(A) FROM T");
    expect(r.rows).toEqual([
      [2026, 4, 12, 13, 10, 7],
      [2026, 1, 1, 5, 0, 1],
      [2026, 3, 7, 1, 0, 3],
      [null, null, null, null, null, null],
      [null, null, null, null, null, null],
    ]);
  });
});

// 2025-01-01（水）から 1 日おきに 10 時、REG_TIME は ACQ_TIME の (i % 5) 時間 + i % 3 日あと
function sampleRows(n = 120): [string, string, string, number][] {
  const out: [string, string, string, number][] = [];
  const text = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  for (let i = 0; i < n; i++) {
    const a = Date.UTC(2025, 0, 1, 10) + i * 2 * 86_400_000;
    out.push([`I${i}`, i % 2 ? "OPT" : "SAR", text(a), i % 7]);
    out[i].push(text(a + (i % 3) * 86_400_000 + (i % 5) * 3_600_000) as never);
  }
  return out;
}

describe("まとめ方（部分・幅）と、選んだ値の条件", () => {
  const db = () => {
    const d = new Database();
    d.add("画像", [col("ID"), col("S"), col("ACQ"), col("N", "REAL"), col("REG")], sampleRows());
    return d;
  };
  it("月（1〜12 月）・曜日・日・時でまとめ、元の順に並べる。選んだ値の条件で同じ件数", () => {
    const d = db();
    for (const bin of ["monthOfYear", "weekday", "dayOfMonth", "hourOfDay"] as const) {
      const r = d.run(`SELECT ${binSql('"ACQ"', bin)} AS g, COUNT(*) FROM "画像" GROUP BY 1 ORDER BY ${binOrder('"画像"."ACQ"', bin)}`);
      const labels = r.rows.map((x) => x[0] as string);
      if (bin === "monthOfYear") expect(labels).toEqual(["1 月", "2 月", "3 月", "4 月", "5 月", "6 月", "7 月", "8 月"]);
      if (bin === "weekday") expect(labels).toEqual(["月", "火", "水", "木", "金", "土", "日"]);
      if (bin === "hourOfDay") expect(labels).toEqual(["10 時"]);
      for (const [v, n] of r.rows) {
        const w = binCond("ACQ", v as string, bin)!;
        expect(d.run(`SELECT COUNT(*) FROM "画像" WHERE ${w}`).rows[0][0], `${bin} ${v}`).toBe(n);
      }
    }
  });

  it("数の幅ごと（小数・負の数も）。選んだ幅の条件で同じ件数", () => {
    const d = new Database();
    d.add("T", [col("V", "REAL")], [[-0.25], [0], [0.05], [0.1], [0.29], [0.3], [1.5], [2.04], [null]]);
    for (const w of [0.1, 0.5, 1, 2]) {
      const r = d.run(`SELECT ${widthSql('"V"', w)} AS g, COUNT(*) FROM "T" WHERE "V" IS NOT NULL GROUP BY 1 ORDER BY ${widthOrder('"T"."V"', w)}`);
      const total = r.rows.reduce((a, x) => a + Number(x[1]), 0);
      expect(total).toBe(8);
      for (const [v, n] of r.rows) expect(d.run(`SELECT COUNT(*) FROM "T" WHERE ${binCond("V", v as string, w)}`).rows[0][0], `${w} ${v}`).toBe(n);
    }
    expect(d.run(`SELECT ${widthSql('"V"', 0.1)} FROM "T" WHERE "V" = 0.29`).rows[0][0]).toBe("0.2〜0.3");
    expect(niceWidth(0, 8.3)).toBe(1);
    expect(niceWidth(0, 130)).toBe(20);
    expect(niceWidth(0.2, 0.61)).toBe(0.05);
    expect(niceWidth(3, 3)).toBe(1);
  });

  it("ダッシュボードの「項目と値を選ぶ」: 幅ごと・月（1〜12 月）の SQL と題・グラフの形", () => {
    const d = db();
    d.add("画像2", [col("ID"), col("S"), col("ACQ"), col("N", "REAL"), col("REG")], sampleRows());
    const width: BuildSpec = { group: "N", time: "", width: 2, measure: "count", of: "", split: "" };
    const sql = buildSql("chart", "画像", width);
    expect(d.run(sql).rows).toEqual([["0〜2", 35], ["2〜4", 34], ["4〜6", 34], ["6〜8", 17]]);
    expect(buildTitle("chart", "画像", width)).toBe("N（幅 2）ごとの件数");
    expect(buildKinds(width)).toEqual(["bar", "line", "area"]);
    const month: BuildSpec = { group: "ACQ", time: "monthOfYear", measure: "avg", of: "N", split: "S" };
    const r = d.run(buildSql("chart", "画像", month));
    expect(r.columns).toEqual(["ACQ", "S", "Nの平均"]);
    expect(r.rows.slice(0, 2).map((x) => x.slice(0, 2))).toEqual([["1 月", "OPT"], ["1 月", "SAR"]]);
    expect(buildTitle("chart", "画像", month)).toBe("ACQ（月（1〜12 月））ごとのNの平均");
    expect(buildKinds(month)[0]).toBe("bar");
    // 幅は日時のまとめ方があれば使わない
    expect(binOf({ ...month, width: 3 })).toBe("monthOfYear");
    expect(binOf({ ...width, width: 0 })).toBe("");
  });

  it("簡易集計: まとめ方つきの列は「列（まとめ方）」の名前で、元の順に並べる", () => {
    const d = db();
    const b = newBuilder({ table: "画像", group: ["t0.ACQ", "t0.S"], bins: { "t0.ACQ": "weekday" }, figures: [newFigure("count")] });
    const sql = builderSql(b);
    const r = d.run(sql);
    expect(r.columns).toEqual(["ACQ（曜日）", "S", "件数"]);
    expect([...new Set(r.rows.map((x) => x[0]))]).toEqual(["月", "火", "水", "木", "金", "土", "日"]);
    // 集計なし: 行ごとの値の順
    const plain = d.run(builderSql(newBuilder({ table: "画像", group: ["t0.ACQ"], bins: { "t0.ACQ": "monthOfYear" } })));
    expect(plain.rows[0][0]).toBe("1 月");
    expect(plain.rows.at(-1)![0]).toBe("8 月");
    // まとめ方の読み込み（知らない値は落とす）
    expect(builderOf({ table: "画像", group: ["t0.ACQ", "t0.S"], bins: { "t0.ACQ": "month", "t0.S": "なにか", "t0.N": "day" } }).bins).toEqual({ "t0.ACQ": "month" });
  });
});

describe("計算する列（ダッシュボードのデータ）", () => {
  const columns = ["ID", "S", "ACQ", "N", "REG"];
  const rows = sampleRows(6) as unknown as (string | number)[][];
  it("2 つの日時の差（日・時間・分）と、ごとに分けた前の記録からの間隔（並びの最初は空）", () => {
    expect(calcValues(columns, rows, { name: "d", kind: "diff", from: "ACQ", to: "REG", by: "", unit: "day" })).toEqual([0, 1 + 1 / 24, 2 + 2 / 24, 3 / 24, 1 + 4 / 24, 2].map((v) => Number(v.toPrecision(12))));
    expect(calcValues(columns, rows, { name: "h", kind: "diff", from: "acq", to: "reg", by: "", unit: "hour" })![1]).toBe(25);
    expect(calcValues(columns, rows, { name: "g", kind: "gap", from: "ACQ", to: "", by: "", unit: "day" })).toEqual([null, 2, 2, 2, 2, 2]);
    expect(calcValues(columns, rows, { name: "g", kind: "gap", from: "ACQ", to: "", by: "S", unit: "day" })).toEqual([null, null, 4, 4, 4, 4]);
    expect(calcValues(columns, rows, { name: "g", kind: "gap", from: "ACQ", to: "", by: "なし", unit: "day" })).toBeNull();
  });
  it("足す: 同じ名前・元の列なしは足さずに知らせる。読み込みは名前と元の列があるものだけ", () => {
    const problems: string[] = [];
    const t = withCalc({ columns, rows }, [
      { name: "登録までの日数", kind: "diff", from: "ACQ", to: "REG", by: "", unit: "day" },
      { name: "n", kind: "diff", from: "ACQ", to: "REG", by: "", unit: "day" },
      { name: "間隔", kind: "gap", from: "なし", to: "", by: "", unit: "day" },
    ], problems);
    expect(t.columns).toEqual([...columns, "登録までの日数"]);
    expect(t.rows[0].length).toBe(6);
    expect(problems).toEqual(["計算する列「n」: 同じ名前の列あり", "計算する列「間隔」: 元の列（なし）なし"]);
    expect(calcOf([{ name: "a", kind: "diff", from: "X", to: "Y", unit: "hour" }, { name: "A", kind: "gap", from: "X" }, { name: "b", kind: "diff", from: "X" }, { name: "c", kind: "?", from: "X" }]))
      .toEqual([{ name: "a", kind: "diff", from: "X", to: "Y", by: "", unit: "hour" }]);
    expect(calcName({ kind: "diff", from: "ACQ", to: "REG", by: "", unit: "day" })).toBe("ACQからREGまでの日数");
    expect(calcName({ kind: "gap", from: "ACQ", to: "", by: "S", unit: "hour" })).toBe("Sごとの間隔（時間）");
  });
  it("列の種類: 数・日時・文字", () => {
    expect(kindsOf(["a", "b", "c", "d"], [[1, "2026-01-01 00:00:00", "x", null], [2.5, "2026-01-02", "2026-01-01", null]])).toEqual(["number", "date", "text", "text"]);
  });
});

describe("並びのある項目の棒（日付の軸）", () => {
  const bars = (labels: string[]) => {
    const rows = labels.map((l, i) => [l, i + 1]);
    return build(["x", "n"], rows, rows.map((_r, i) => i), { kind: "bar", x: 0, ys: [1], color: -1 });
  };
  const labelsOf = (m: Model | null) => (m && m.kind === "bar" ? m.bars.map((b) => b.label) : []);
  it("日・週・時・月・四半期・年: 抜けも 0 の棒で、時の順に。既定は縦棒", () => {
    const day = bars(["2026-03-02", "2026-02-27", "2026-03-01"]);
    expect(labelsOf(day)).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
    expect(day!.kind === "bar" && day!.bars[1].values).toEqual([0]);
    expect(day!.kind === "bar" && day!.ordered).toBe(true);
    expect(barVertical(day!, undefined)).toBe(true);
    expect(barVertical(day!, { orient: "h" })).toBe(false);
    expect(labelsOf(bars(["2026-12-28", "2027-01-11"]))).toEqual(["2026-12-28", "2027-01-04", "2027-01-11"]);
    expect(labelsOf(bars(["2026-03-01 22:00", "2026-03-02 01:00"]))).toEqual(["2026-03-01 22:00", "2026-03-01 23:00", "2026-03-02 00:00", "2026-03-02 01:00"]);
    expect(labelsOf(bars(["2026-03-01 23:58", "2026-03-02 00:01"]))).toHaveLength(4);
    expect(labelsOf(bars(["2025-11", "2026-02"]))).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(labelsOf(bars(["2025-Q4", "2026-Q2"]))).toEqual(["2025-Q4", "2026-Q1", "2026-Q2"]);
    expect(labelsOf(bars(["2024", "2026"]))).toEqual(["2024", "2025", "2026"]);
  });
  it("月（1〜12 月）・曜日・時は決まった範囲を全部、幅は最小から最大まで", () => {
    expect(labelsOf(bars(["7 月", "3 月"]))).toEqual(Array.from({ length: 12 }, (_v, i) => `${i + 1} 月`));
    expect(labelsOf(bars(["水", "月"]))).toEqual([..."月火水木金土日"]);
    expect(labelsOf(bars(["9 時"]))).toHaveLength(24);
    expect(labelsOf(bars(["0.2〜0.3", "-0.1〜0", "0.5〜0.6"]))).toEqual(["-0.1〜0", "0〜0.1", "0.1〜0.2", "0.2〜0.3", "0.3〜0.4", "0.4〜0.5", "0.5〜0.6"]);
  });
  it("並びでない・名前の順などを決めたとき・多すぎるときは埋めない", () => {
    const text = bars(["東京", "2026-01-01"]);
    expect(labelsOf(text)).toEqual(["東京", "2026-01-01"]);
    expect(text!.kind === "bar" && text!.ordered).toBeFalsy();
    expect(barVertical(text!, undefined)).toBe(false);
    const rows = [["2026-01-03", 1], ["2026-01-01", 2]];
    expect(labelsOf(build(["x", "n"], rows, [0, 1], { kind: "bar", x: 0, ys: [1], color: -1, opts: { sort: "value" } }))).toEqual(["2026-01-01", "2026-01-03"]);
    const far = bars(["2020-01-01", "2026-01-01"]);
    expect(labelsOf(far)).toEqual(["2020-01-01", "2026-01-01"]);
    expect(MAX_SEQ_BARS).toBeGreaterThan(MAX_BARS);
  });
  it("幅の文字は SQLite の printf('%g') と同じ", () => {
    const db = new Database();
    const values = [0, 0.1 * 3, 1e-5, 0.0001, 123456, 1234567, -2.5e-7, 99999.95, 1 / 3, -42];
    for (const v of values) expect(gText(v), String(v)).toBe(db.run(`SELECT printf('%g', ${v})`).rows[0][0]);
  });
});
