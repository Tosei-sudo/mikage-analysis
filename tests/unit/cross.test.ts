// クロス集計表（dash/cross.ts）: 決め方の読み取り・集計の SQL（小計と合計は元の記録から）・見出しの木と並び・割合と差・選んだますの条件・見えている形の表。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule, { type SqlValue } from "@sqlite.org/sqlite-wasm";
import { DataStore } from "../../src/dash/data";
import { MAX_COLS, crossDims, crossGrid, crossLabel, crossOf, crossSheet, crossSql, crossTitle, crossView, crossWhere, newCross, shownValue, sortGrid, type CrossSpec } from "../../src/dash/cross";
import { builtPanel, compareOf, parseLayout, panelOf, type Panel } from "../../src/dash/model";
import { tuplesOf } from "../../src/dash/link";
import { setSqlite } from "../../src/sql/engine";

const store = new DataStore();
const COLUMNS = ["ID", "KIND", "AREA", "AT", "LEN"];
const ROWS: SqlValue[][] = [
  [1, "船舶 > 貨物船", "千葉港", "2026-11-02 09:00:00", 100], [2, "船舶 > 貨物船", "千葉港", "2026-11-20 09:00:00", 200], [3, "船舶 > 貨物船", "東京港", "2026-12-01 09:00:00", 300],
  [4, "船舶 > 支援船", "千葉港", "2026-12-02 09:00:00", 40], [5, "船舶", "東京港", "2026-12-03 09:00:00", null], [6, "航空機 > 旅客機", "羽田", "2026-12-04 09:00:00", 60],
  [7, "航空機 > 旅客機", "羽田", "2026-12-05 09:00:00", 70], [8, null, "", "2026-12-06 09:00:00", null], [9, "", null, null, 10],
];
const NO_ORDER = new Map<string, number>();
const spec = (o: Partial<CrossSpec>): CrossSpec => ({ ...newCross(), ...o });
const KIND2 = [{ column: "KIND", time: "" as const, depth: 1 }, { column: "KIND", time: "" as const }];
const AREA = [{ column: "AREA", time: "" as const }];
const run = (s: CrossSpec, conds: string[] = []) => store.run(crossSql("観測", s), {}, () => conds);
const grid = (s: CrossSpec, order = NO_ORDER) => {
  const g = crossGrid(s, run(s).rows);
  sortGrid(g, order);
  return g;
};

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  store.load("観測", { columns: COLUMNS, rows: ROWS, cut: false });
});

describe("決め方", () => {
  it("読めないものは落とし、上限と重なりを守る", () => {
    const s = crossOf({ rows: [{ column: "A" }, { column: "A" }, { column: "B", time: "month", width: 3 }, { column: "" }, { column: "C", depth: 2 }, { column: "D" }], cols: [{ column: "A" }, { column: "N", width: 5, depth: 1 }],
      values: [{ measure: "avg" }, { measure: "count" }, { measure: "count" }, { measure: "変", of: "x" }, { metric: "割合" }], show: "x", how: "x", sort: "name", heat: false });
    expect(s.rows).toEqual([{ column: "A", time: "" }, { column: "B", time: "month" }, { column: "C", time: "", depth: 2 }]);
    expect(s.cols).toEqual([{ column: "N", time: "", width: 5 }]);
    expect(s.values).toEqual([{ measure: "count", of: "" }, { measure: "count", of: "", metric: "割合" }]);
    expect([s.show, s.how, s.sort, s.heat, s.total]).toEqual(["value", "prev", "name", false, true]);
    expect(crossOf(null)).toEqual(newCross());
  });

  it("パネルの問いは決め方から作り直す（保存した text は見ない）。行も列もなければ問いなし", () => {
    const p = panelOf({ id: "p", kind: "cross", data: "観測", text: "DELETE", lang: "sparql", cross: { rows: AREA, values: [{ measure: "count" }] } }, 0)!;
    expect(p.text).toBe(crossSql("観測", p.cross!));
    expect(p.lang).toBe("sql");
    expect(panelOf({ id: "p", kind: "cross", data: "観測", cross: {} }, 0)!.text).toBe("");
    expect(builtPanel({ ...p, title: "" } as Panel).title).toBe("AREAごとの件数");
    expect(crossTitle(spec({ rows: KIND2, cols: AREA }))).toBe("KIND × AREA");
    const l = parseLayout({ format: "mikage-dashboard", version: 1, data: [{ name: "観測", lang: "sql", text: "SELECT 1" }], panels: [{ id: "p", kind: "cross", data: "観測", cross: { rows: AREA } }] });
    expect(l.panels[0].cross!.rows).toEqual(AREA);
  });

  it("前の期間と比べるのは「前の期間との差」のときだけ", () => {
    const p = panelOf({ id: "p", kind: "cross", data: "観測", compare: "year", cross: { rows: AREA, how: "month" } }, 0)!;
    expect(compareOf(p)).toBeUndefined();
    expect(compareOf({ ...p, cross: { ...p.cross!, show: "diff" } })).toBe("month");
  });
});

describe("集計", () => {
  const s = spec({ rows: KIND2, cols: AREA, values: [{ measure: "count", of: "" }, { measure: "avg", of: "LEN" }, { measure: "distinct", of: "AREA" }] });

  it("小計・合計は元の記録から（平均の平均にしない）", () => {
    const g = grid(s);
    const ship = g.rowRoot.kids[0];
    expect([ship.label, g.value(ship, g.colRoot, 0), g.value(ship, g.colRoot, 1), g.value(ship, g.colRoot, 2)]).toEqual(["船舶", 5, 160, 2]);
    expect(g.value(g.rowRoot, g.colRoot, 0)).toBe(9);
    expect(g.value(g.rowRoot, g.colRoot, 1)).toBeCloseTo(780 / 7);
    // 分類の下の段は続きだけ。下の分類のない記録も落とさない。空の文字と NULL は同じ「（空）」に、いつも最後
    expect(ship.kids.map((n) => n.label)).toEqual(["貨物船", "（下の分類なし）", "支援船"]);
    expect(g.rowRoot.kids.map((n) => [n.label, g.value(n, g.colRoot, 0)])).toEqual([["船舶", 5], ["航空機", 2], ["（空）", 2]]);
    expect(g.colRoot.kids.map((n) => n.label)).toEqual(["千葉港", "羽田", "東京港", "（空）"]);
  });

  it("名前の順は分類体系の順（ないものは後ろ）", () => {
    const g = grid(spec({ ...s, sort: "name" }), new Map([["航空機", 1], ["船舶", 2], ["船舶 > 支援船", 1], ["船舶 > 貨物船", 2]]));
    expect(g.rowRoot.kids.map((n) => n.label)).toEqual(["航空機", "船舶", "（空）"]);
    expect(g.rowRoot.kids[1].kids.map((n) => n.label)).toEqual(["（下の分類なし）", "支援船", "貨物船"]);
  });

  it("日時は時の順、曜日・数の幅は中身の順", () => {
    const at = (time: "month" | "weekday") => grid(spec({ cols: [{ column: "AT", time }] })).colRoot.kids.map((n) => n.label);
    expect(at("month")).toEqual(["2026-11", "2026-12", "（空）"]);
    expect(at("weekday")).toEqual(["月", "火", "水", "木", "金", "土", "日", "（空）"]);
    expect(grid(spec({ rows: [{ column: "LEN", time: "", width: 100 }] })).rowRoot.kids.map((n) => n.label)).toEqual(["0〜100", "100〜200", "200〜300", "300〜400", "（空）"]);
  });

  it("列の見出しで並べ替え・割合", () => {
    const g = grid(s);
    const chiba = g.colRoot.kids[0];
    sortGrid(g, NO_ORDER, { col: chiba.key, v: 0, desc: false });
    expect(g.rowRoot.kids[0].kids.map((n) => [n.label, g.value(n, chiba, 0)])).toEqual([["支援船", 1], ["貨物船", 2], ["（下の分類なし）", null]]);
    const cargo = g.rowRoot.kids.find((n) => n.label === "船舶")!.kids[1];
    expect(shownValue(g, cargo, chiba, 0, "row")).toBeCloseTo(2 / 3);
    expect(shownValue(g, cargo, chiba, 0, "col")).toBeCloseTo(2 / 3);
    expect(shownValue(g, cargo, chiba, 0, "all")).toBeCloseTo(2 / 9);
    // 平均は割合にしない
    expect(shownValue(g, cargo, chiba, 1, "row")).toBe(150);
  });

  it("前の期間との差: 月の見出しをずらして重ね、なくなった・増えたますも", () => {
    const m = spec({ rows: AREA, cols: [{ column: "AT", time: "month" }], show: "diff" });
    const now = run(m, ["substr(AT, 1, 7) = '2026-12'"]);
    const old = run(m, ["substr(AT, 1, 7) = '2026-11'"]);
    const g = crossGrid(m, now.rows, { rows: old.rows, shift: { days: 0, months: 1 } });
    sortGrid(g, NO_ORDER);
    expect(g.colRoot.kids.map((n) => n.label)).toEqual(["2026-12"]);
    expect(g.rowRoot.kids.map((n) => [n.label, shownValue(g, n, g.colRoot, 0)])).toEqual([["羽田", 2], ["東京港", 2], ["千葉港", -1], ["（空）", 1]]);
  });

  it("記録がなければ 0 行（合計の行も出さない）", () => {
    expect(run(s, ["0"]).rows).toEqual([]);
  });
});

describe("選んだます → 条件", () => {
  const s = spec({ rows: KIND2, cols: [{ column: "AT", time: "month" }] });
  const pick = (path: SqlValue[]) => {
    const a = run(s);
    const i = a.rows.findIndex((r) => JSON.stringify([...r.slice(0, 3), ...r.slice(4)]) === JSON.stringify(path));
    expect(i, JSON.stringify(path)).toBeGreaterThanOrEqual(0);
    const tuples = tuplesOf(a.columns, a.rows, [i], crossDims(s));
    return { n: a.rows[i][3], where: crossWhere(s, tuples), label: crossLabel(s, tuples) };
  };
  const hits = (where: string) => store.run(`SELECT COUNT(*) FROM "観測" WHERE ${where}`, {}).rows[0][0];

  it.each([
    [["船舶", "船舶 > 貨物船", "2026-11", 2, 1], "貨物船・2026-11"], [["船舶", null, null, 1, 0], "船舶"], [["船舶", null, "2026-12", 1, 1], "船舶・2026-12"],
    [["船舶", "船舶", "2026-12", 2, 1], "船舶・2026-12"], [[null, null, null, 1, 0], "（空）"], [[null, null, null, 2, 1], "（空）・（空）・（空）"],
  ] as [SqlValue[], string][])("%j の件数は、その条件の記録の数と同じ", (path, label) => {
    const got = pick(path);
    expect(hits(got.where)).toBe(got.n);
    expect(got.label).toBe(label);
  });

  it("いくつも選ぶと OR、全体の合計は絞らない", () => {
    const t = [["船舶", null, null, 1, 0], ["航空機", null, null, 1, 0]] as SqlValue[][];
    expect(hits(crossWhere(s, t))).toBe(7);
    expect(crossLabel(s, t)).toBe("船舶 ほか 1");
    expect(crossWhere(s, [[null, null, null, 0, 0]])).toBe("1");
  });
});

describe("出す行・列", () => {
  it("小計・合計・折りたたみと、2 段の列の見出し", () => {
    const s = spec({ rows: KIND2, cols: [{ column: "AT", time: "month" }, ...AREA] });
    const g = grid(s);
    const v = crossView(g, new Set([g.rowRoot.kids[0].key]));
    expect(v.lines.map((l) => [l.kind, l.node.label])).toEqual([["group", "船舶"], ["group", "航空機"], ["leaf", "旅客機"], ["leaf", "（空）"], ["total", "合計"]]);
    expect(v.heads[0].map((h) => [h.text, h.span])).toEqual([["2026-11", 1], ["2026-12", 5], ["（空）", 1], ["", 1]]);
    expect(v.heads[1].map((h) => h.text)).toEqual(["千葉港", "羽田", "東京港", "千葉港", "（空）", "小計", "（空）", "合計"]);
    const bare = crossView(grid(spec({ ...s, subtotal: false, total: false })));
    expect(bare.lines.filter((l) => l.kind === "group").every((l) => !l.values)).toBe(true);
    expect(bare.cols.every((c) => c.kind === "leaf")).toBe(true);
  });

  it("列が多すぎれば省く（日時は新しいほうを残す）。値だけの表は値の名前が見出し", () => {
    const many = (time: "day" | "") => {
      const s = spec({ cols: [{ column: "D", time }] });
      const rows = Array.from({ length: 130 }, (_x, i): SqlValue[] => [new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), 1, 0, 1]);
      const g = crossGrid(s, [[null, 130, 0, 0], ...rows]);
      sortGrid(g, NO_ORDER);
      return crossView(g);
    };
    expect([many("day").leafCols, many("day").cutCols, many("day").newest, many("day").cols[0].node.label]).toEqual([130, 130 - MAX_COLS, true, "2026-01-31"]);
    expect([many("").newest, many("").cols[0].node.label]).toEqual([false, "2026-01-01"]);
    expect(crossView(grid(spec({ rows: AREA }))).heads.map((r) => r.map((h) => h.text))).toEqual([["件数"]]);
  });

  it("見えている形の表（CSV）", () => {
    const s = spec({ rows: KIND2, cols: AREA });
    const g = grid(s);
    const sheet = crossSheet(g, crossView(g));
    expect(sheet.columns).toEqual(["KIND（1 段目）", "KIND", "千葉港", "羽田", "東京港", "（空）", "合計"]);
    expect(sheet.rows.slice(0, 2)).toEqual([["船舶", "小計", 3, null, 2, null, 5], ["船舶", "貨物船", 2, null, 1, null, 3]]);
    expect(sheet.rows.at(-1)).toEqual(["合計", null, 3, 2, 2, 2, 9]);
    expect(crossSheet(g, crossView(g), "row").rows[1].slice(2)).toEqual([66.7, null, 33.3, null, 100]);
    expect(crossSheet(g, crossView(g), "row").columns.at(-1)).toBe("合計（行の %）");
  });
});
