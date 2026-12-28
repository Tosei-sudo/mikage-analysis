// ダッシュボードの第 3 弾（簡単に操作できる 10 項目）: 期間の切り替え・色の決まり・整える・お気に入りの好み・データから提案・テンプレート・
// 条件の組・これを除く・データから作るパネル。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, setSqlite } from "../../src/sql/engine";
import { condsFor, notWhere, type Selection } from "../../src/dash/link";
import { bookmarksOf, builtPanel, cellRulesOf, compact, layoutValue, newLayout, parseLayout, type CellRule, type Panel } from "../../src/dash/model";
import { guessTimeColumn, isPeriod, periodLabel, periodRange, periodWhere } from "../../src/dash/period";
import { markColor, mergeLooks, ruleLooks, ruleMatches } from "../../src/dash/rules";
import { arrange } from "../../src/dash/arrange";
import { RECENT_MAX, readPrefs } from "../../src/dash/prefs";
import { suggestPanels } from "../../src/dash/suggest";
import { Resolver, TEMPLATES, missing, type TableInfo } from "../../src/dash/templates";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

const P = (id: string, extra: Partial<Panel> = {}): Panel => ({
  id, kind: "chart", title: id, x: 0, y: 0, w: 4, h: 3, lang: "sql", text: "SELECT 1", chart: null, map: [], number: null, body: "", script: "", pick: null, data: "", link: "filter", build: null, ...extra,
});

// 2026-12-18 12:00（日本時間）
const NOW = Date.UTC(2026, 11, 18, 3);

describe("期間の切り替え", () => {
  it("読める値・言葉・範囲", () => {
    for (const v of ["all", "today", "7d", "30d", "thisMonth", "thisYear", "2026-12-01~2026-12-18", "2026-12-01~", "~2026-12-18"]) expect(isPeriod(v)).toBe(true);
    for (const v of ["", "8d", "~", "2026-12~", "x~y", "2026-12-01~2026-12-18~2026-12-19"]) expect(isPeriod(v)).toBe(false);
    expect(periodLabel("all")).toBe("すべて");
    expect(periodLabel("7d")).toBe("直近 7 日");
    expect(periodLabel("2026-12-01~2026-12-18")).toBe("2026-12-01〜2026-12-18");
    expect(periodLabel("~2026-12-18")).toBe("2026-12-18 まで");
    expect(periodRange("today", NOW)).toEqual(["2026-12-18", "2026-12-18"]);
    expect(periodRange("thisMonth", NOW)).toEqual(["2026-12-01", "2026-12-31"]);
    expect(periodRange("all", NOW)).toEqual(["", ""]);
  });

  it("日時の列を期間で絞る（SQLite で数える）", () => {
    const db = new Database();
    const days = ["2026-12-18 09:00:00", "2026-12-17T23:00:00", "2026-12-10", "2026-11-30 10:00", "2025-12-31", null];
    const values = days.map((d) => `(${d === null ? "NULL" : `'${d}'`})`).join(", ");
    const n = (v: string) => {
      const w = periodWhere("T", v, NOW);
      return Number(db.run(`WITH x(T) AS (VALUES ${values}) SELECT COUNT(*) FROM x${w ? ` WHERE ${w}` : ""}`, {}).rows[0][0]);
    };
    expect(periodWhere("T", "all", NOW)).toBe("");
    expect(periodWhere("", "7d", NOW)).toBe("");
    expect(periodWhere("T", "8d", NOW)).toBe("");
    expect(n("all")).toBe(6);
    expect(n("today")).toBe(1);
    expect(n("7d")).toBe(2);
    expect(n("thisMonth")).toBe(3);
    expect(n("thisYear")).toBe(4);
    expect(n("2026-11-30~2026-12-10")).toBe(2);
    expect(n("~2026-11-30")).toBe(2);
  });

  it("日時の列の見当: 作った・変えた日時より、撮像・判読の日時", () => {
    const columns = ["OBJECTID", "CREATED_DATE", "KIND", "IMAGE_TIME", "UPDATED_AT"];
    const rows = [[1, "2026-12-01 00:00:00", "船", "2026-11-30T10:00:00", "2026-12-02"], [2, "2026-12-02 00:00:00", "車", null, "2026-12-03"]];
    expect(guessTimeColumn(columns, rows)).toBe("IMAGE_TIME");
    expect(guessTimeColumn(["CREATED_DATE", "N"], [["2026-12-01", 1]])).toBe("CREATED_DATE");
    expect(guessTimeColumn(["NOTE"], [["2026-12-01 ほか"]])).toBe("");
    expect(guessTimeColumn(["T"], [[null], [""]])).toBe("");
  });
});

describe("色の決まり", () => {
  it("比べ方: 数どうしは数・ほかは文字・空の値は「と違う」だけ", () => {
    expect(ruleMatches(10, ">", "9")).toBe(true);
    expect(ruleMatches("10", ">", "9")).toBe(true);
    expect(ruleMatches("b", ">", "a")).toBe(true);
    expect(ruleMatches(5, "<=", "5")).toBe(true);
    expect(ruleMatches("貨物船", "contains", "貨物")).toBe(true);
    expect(ruleMatches("貨物船", "contains", "")).toBe(false);
    expect(ruleMatches(null, "=", "")).toBe(false);
    expect(ruleMatches(null, "!=", "x")).toBe(true);
    expect(ruleMatches(undefined, ">", "0")).toBe(false);
    expect(ruleMatches(3, "!=", "3.0")).toBe(false);
  });

  it("行・マスの色: 上の決まりが先・式の色が勝つ・印の色", () => {
    const rules: CellRule[] = [
      { column: "N", op: ">=", value: "10", color: "#ff0000", background: "", row: true },
      { column: "KIND", op: "=", value: "船", color: "", background: "#00ff00" },
      { column: "N", op: ">", value: "0", color: "#0000ff", background: "", row: true },
      { column: "ZZ", op: "=", value: "1", color: "#123456", background: "" },
    ];
    const looks = ruleLooks(rules, ["KIND", "N"], [["船", 12], ["車", 3], ["車", 0]])!;
    expect(looks[0]).toEqual({ color: "#ff0000", cells: { KIND: { background: "#00ff00" } } });
    expect(looks[1]).toEqual({ color: "#0000ff" });
    expect(looks[2]).toBeNull();
    expect(ruleLooks([], ["N"], [[1]])).toBeNull();
    expect(ruleLooks([{ column: "ZZ", op: "=", value: "1", color: "#123456", background: "" }], ["N"], [[1]])).toBeNull();
    expect(markColor(looks[0])).toBe("#ff0000");
    expect(markColor({ cells: { KIND: { background: "#00ff00" } } })).toBe("#00ff00");
    expect(markColor(null)).toBeUndefined();
    const merged = mergeLooks(looks, [{ color: "#999999", cells: { N: { color: "#111111" } } }, null, { background: "#eeeeee" }])!;
    expect(merged[0]).toEqual({ color: "#999999", cells: { KIND: { background: "#00ff00" }, N: { color: "#111111" } } });
    expect(merged[1]).toEqual({ color: "#0000ff" });
    expect(merged[2]).toEqual({ background: "#eeeeee" });
  });

  it("読み込み: 色のない決まり・知らない比べ方を落とす", () => {
    const got = cellRulesOf([
      { column: "N", op: ">", value: 10, color: "#ff0000" },
      { column: "N", op: "~", value: "1", color: "#ff0000" },
      { column: "N", op: "=", value: "1" },
      { column: "", op: "=", value: "1", color: "#ff0000" },
      { column: "KIND", op: "contains", value: "船", background: "#00ff00", row: true },
    ]);
    expect(got).toEqual([
      { column: "N", op: ">", value: "10", color: "#ff0000", background: "" },
      { column: "KIND", op: "contains", value: "船", color: "", background: "#00ff00", row: true },
    ]);
    const l = parseLayout({ ...newLayout(), panels: [{ ...P("t", { kind: "table" }), rules: got }, { ...P("n", { kind: "number" }), rules: got }] });
    expect(l.panels[0].rules).toEqual(got);
    expect(l.panels[1].rules).toBeUndefined();
  });
});

describe("整える", () => {
  const panels = () => [P("a", { x: 0, y: 0, w: 3, h: 2 }), P("b", { x: 5, y: 0, w: 3, h: 4 }), P("c", { x: 0, y: 4, w: 5, h: 3 }), P("s", { kind: "selector", dock: "top" })];
  const at = (list: Panel[]) => Object.fromEntries(list.map((p) => [p.id, [p.x, p.y, p.w, p.h]]));
  it("段ごとに幅を等分・高さを高いほうへ・横の隙間を詰める", () => {
    // 高さの近い段は横に並べたまま（低いほうを伸ばして、下の端をそろえる）
    expect(at(arrange(panels(), "widths"))).toMatchObject({ a: [0, 0, 6, 4], b: [6, 0, 6, 4], c: [0, 4, 12, 3] });
    expect(at(arrange(panels(), "heights"))).toMatchObject({ a: [0, 0, 3, 4], b: [5, 0, 3, 4] });
    expect(at(arrange(panels(), "gaps"))).toMatchObject({ a: [0, 0, 3, 2], b: [3, 0, 3, 4], c: [0, 4, 5, 3] });
    // 上の欄のパネルはそのまま
    expect(arrange(panels(), "widths").find((p) => p.id === "s")).toMatchObject({ dock: "top" });
  });
  it("幅をそろえる: 背の高いパネルが混ざる段は、高さの近いパネルどうしを並べる（すき間も、切れた円グラフも残さない）", () => {
    // 数値 3 枚の右に背の高い地図、数値の下に円グラフ 2 枚
    const got = arrange([
      P("n1", { kind: "number", x: 0, y: 0, w: 2, h: 2 }), P("n2", { kind: "number", x: 2, y: 0, w: 2, h: 2 }), P("n3", { kind: "number", x: 4, y: 0, w: 2, h: 2 }),
      P("map", { kind: "map", x: 6, y: 0, w: 6, h: 12 }),
      P("p1", { kind: "chart", x: 0, y: 2, w: 3, h: 5 }), P("p2", { kind: "chart", x: 3, y: 2, w: 3, h: 5 }),
    ], "widths");
    expect(at(got)).toEqual({ n1: [0, 0, 4, 2], n2: [4, 0, 4, 2], n3: [8, 0, 4, 2], map: [0, 2, 12, 12], p1: [0, 14, 6, 5], p2: [6, 14, 6, 5] });
  });
  it("幅をそろえる: 上下に積んだ列の高さが隣とそろっていれば、並びを崩さない", () => {
    const got = arrange([
      P("map", { kind: "map", x: 0, y: 0, w: 8, h: 8 }), P("p1", { kind: "chart", x: 8, y: 0, w: 4, h: 4 }), P("p2", { kind: "chart", x: 8, y: 4, w: 4, h: 3.5 }),
    ], "widths");
    expect(at(got)).toEqual({ map: [0, 0, 6, 8], p1: [6, 0, 6, 4], p2: [6, 4, 6, 4] });
  });
  it("幅をそろえる: 1 段に読める幅で入らない数は、数の近い段に分ける", () => {
    const row = (n: number, over: Partial<Panel>) => Array.from({ length: n }, (_, i) => P(`p${i}`, { x: i * 2, y: 0, w: 2, h: 5, ...over }));
    // もとから細いグラフは、その幅まで
    expect(arrange(row(6, { kind: "chart" }), "widths").map((p) => [p.x, p.w])).toEqual([0, 2, 4, 6, 8, 10].map((x) => [x, 2]));
    // 段の違う 5 枚が 1 つの段に集まると 1 枚 2.4 列。3 枚と 2 枚に分ける
    const got = arrange([
      P("tall", { kind: "table", x: 9, y: 0, w: 3, h: 12 }),
      ...[0, 3, 6].map((x) => P(`a${x}`, { kind: "chart", x, y: 0, w: 3, h: 5 })), ...[0, 3].map((x) => P(`b${x}`, { kind: "chart", x, y: 5, w: 3, h: 5 })),
    ], "widths");
    expect(got.filter((p) => p.id !== "tall").map((p) => [p.id, p.y, p.w])).toEqual([["a0", 0, 4], ["a3", 0, 4], ["a6", 0, 4], ["b0", 5, 6], ["b3", 5, 6]]);
  });
  it("幅をそろえる: どんな並びからでも、重なり・すき間・細くしすぎたパネルを残さない", () => {
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const kinds = ["number", "chart", "map", "table", "selector", "gauge"] as const;
    for (let round = 0; round < 400; round++) {
      let before: Panel[] = [];
      for (let i = 0, n = 1 + rand(12); i < n; i++) {
        const w = 1 + rand(45) / 4, h = 1 + rand(37) / 4;
        before = compact([...before, P(`p${i}`, { kind: kinds[rand(kinds.length)], x: rand(12), y: rand(20), w, h })]);
      }
      const got = arrange(before, "widths");
      expect(got.map((p) => p.id).sort()).toEqual(before.map((p) => p.id).sort());
      const bottom = Math.max(...got.map((p) => p.y + p.h));
      expect(got.some((p, i) => got.some((q, j) => i < j && p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h))).toBe(false);
      expect(got.every((p) => p.x >= 0 && p.x + p.w <= 12)).toBe(true);
      expect(got.reduce((sum, p) => sum + p.w * p.h, 0)).toBe(12 * bottom); // すき間なし
      for (const p of got) {
        const was = before.find((q) => q.id === p.id)!;
        expect(p.w).toBeGreaterThanOrEqual(Math.min(was.w, { number: 1.5, selector: 1.5, gauge: 2 }[p.kind as string] ?? 3));
        expect(p.h).toBeGreaterThanOrEqual(was.h);
      }
    }
  });
});

describe("お気に入り・最近・開いたときに出すもの", () => {
  it("このブラウザに残すのはダッシュボードの ID だけ（読めないものは落とす）", () => {
    expect(readPrefs(null)).toEqual({ fav: [], recent: [], home: "" });
    expect(readPrefs("{")).toEqual({ fav: [], recent: [], home: "" });
    const many = Array.from({ length: 20 }, (_, i) => `DB-${i}`);
    const got = readPrefs(JSON.stringify({ fav: ["DB-A", "DB-A", "../x", 3], recent: many, home: "DB-B", title: "秘密" }));
    expect(got).toEqual({ fav: ["DB-A"], recent: many.slice(0, RECENT_MAX), home: "DB-B" });
    expect(readPrefs(JSON.stringify({ home: "a b" })).home).toBe("");
  });
});

describe("データから提案", () => {
  const columns = ["OBJECTID", "IMAGE_TIME", "KIND", "ACTIVITY", "LENGTH", "NOTE", "SHAPE"];
  const kinds = ["船", "車", "航空機"];
  const rows = Array.from({ length: 30 }, (_, i) => [
    i + 1, `2026-12-${String((i % 18) + 1).padStart(2, "0")} 10:00:00`, kinds[i % 3], i % 2 ? "停泊" : "航行", 10 + i, `メモ ${i}`, "POINT (139 35)",
  ]);
  it("列の形から: 件数・日ごと・種類ごと・平均・地図・一覧・選ぶ欄・期間", () => {
    const got = suggestPanels("観測記録", columns, rows, "OBJECTID", "IMAGE_TIME");
    expect(got.map((s) => s.key)).toEqual([
      "count", "time:IMAGE_TIME", "kind:KIND", "kind:ACTIVITY", "avg:LENGTH", "map", "table", "sel:KIND", "period",
    ]);
    expect(got.find((s) => s.key === "time:IMAGE_TIME")).toMatchObject({ title: "日ごとの件数", chartKind: "line", build: { group: "IMAGE_TIME", time: "day" } });
    expect(got.find((s) => s.key === "kind:KIND")).toMatchObject({ chartKind: "bar", on: true });
    expect(got.find((s) => s.key === "kind:ACTIVITY")).toMatchObject({ chartKind: "pie", on: true });
    expect(got.filter((s) => s.on).map((s) => s.key)).toEqual(["count", "time:IMAGE_TIME", "kind:KIND", "kind:ACTIVITY", "map", "table", "period"]);
  });
  it("長い期間は月ごと・日時も位置もなければ出さない", () => {
    const long = [[1, "2025-01-01", "a"], [2, "2026-12-01", "b"]];
    expect(suggestPanels("x", ["ID", "T", "K"], long).find((s) => s.key === "time:T")).toMatchObject({ title: "月ごとの件数", chartKind: "bar", build: { time: "month" } });
    const plain = suggestPanels("x", ["N"], [[1], [2]]);
    expect(plain.map((s) => s.key)).toEqual(["count", "avg:N", "table"]);
  });
});

describe("テンプレート", () => {
  const tables: TableInfo[] = [
    { name: "TBL_OBSERVATION", kind: "TBL_OBSERVATION", roles: {}, columns: [] },
    { name: "TBL_IMAGE_CATALOG", kind: "TBL_IMAGE_CATALOG", roles: { id: "IMG_ID", acquired: "ACQ_TIME", sensor: "SENSOR_NAME" }, columns: [] },
  ];
  it("設定ファイルの表がなければ作れない・名前を変えた属性はその名前で", () => {
    const r = new Resolver(tables);
    const by = Object.fromEntries(TEMPLATES.map((t) => [t.id, t]));
    expect(missing(by.observations, r)).toBe("");
    expect(missing(by.done, r)).toBe("設定ファイルに TBL_IMAGE_DONE なし");
    expect(missing(by.areas, r)).toBe("設定ファイルに TBL_NAMED_AREA なし");
    const images = by.images.make(r);
    expect(images.period).toBe("7d");
    expect(images.data[0]).toMatchObject({ key: "IMG_ID", time: "ACQ_TIME" });
    expect(images.panels.some((p) => p.text.includes("SENSOR_NAME"))).toBe(true);
  });
  it("作ったものは保存の形を通る（パネル・データ・つなぐ列・期間）", () => {
    const all = [...tables,
      { name: "TBL_IMAGE_DONE", kind: "TBL_IMAGE_DONE", roles: {}, columns: [] },
      { name: "TBL_NAMED_AREA", kind: "TBL_NAMED_AREA", roles: {}, columns: [] },
      { name: "TBL_SATELLITE", kind: "TBL_SATELLITE", roles: {}, columns: [] },
      // MIKAGE の表示のテンプレート（A22）
      ...["TBL_REQUEST_HISTORY", "TBL_FEATURE_USE", "TBL_TRAINING_RESULT", "TBL_ALERT_LOG"].map((k) => ({ name: k, kind: k, roles: {}, columns: [] }))];
    const r = new Resolver(all);
    for (const t of TEMPLATES) {
      const m = t.make(r);
      expect(missing(t, r), t.id).toBe("");
      const problems: string[] = [];
      const l = parseLayout(layoutValue({ ...newLayout(), data: m.data, links: m.links, panels: m.panels, period: m.period }), problems);
      expect(problems, t.id).toEqual([]);
      expect(l.panels.length, t.id).toBe(m.panels.length);
      expect(l.data.map((d) => d.name), t.id).toEqual(m.data.map((d) => d.name));
      expect(l.links.length, t.id).toBe(m.links.length);
      expect(l.period ?? "", t.id).toBe(m.period);
      // データから作るパネルは SQL が入っている
      for (const p of l.panels) if (p.data && p.kind !== "selector" && p.kind !== "text") expect(p.text, `${t.id} ${p.id}`).not.toBe("");
    }
  });
});

describe("テンプレート「個体の最後の確認」", () => {
  const TEXT = "TEXT" as const;
  const db = () => {
    const d = new Database();
    const cols = ["OBJECTID", "OBS_ID", "IMAGE_ID", "IMAGE_NAME", "IMAGE_TIME", "OBJECT_ID", "OBJECT_NAME", "KIND", "ACTIVITY", "PRESENT", "MEMBER_ID", "SATELLITE", "DELETED_AT", "SHAPE"];
    const row = (oid: number, time: string, obj: string, present: number, extra: Record<string, unknown> = {}) => {
      const v: Record<string, unknown> = { OBJECTID: oid, OBS_ID: `o${oid}`, IMAGE_ID: `IMG${oid}`, IMAGE_NAME: `IMG${oid}.tif`, IMAGE_TIME: time, OBJECT_ID: obj, OBJECT_NAME: `名前${obj}`, KIND: "船舶 > 貨物船", ACTIVITY: "停泊", PRESENT: present, MEMBER_ID: null, SATELLITE: "X", DELETED_AT: null, SHAPE: `POINT (139 ${35 + oid / 100})`, ...extra };
      return cols.map((c) => v[c] ?? null);
    };
    d.add("TBL_OBSERVATION", cols.map((name) => ({ name, type: ["OBJECTID", "PRESENT"].includes(name) ? "INTEGER" : TEXT })), [
      row(1, "2026-12-01 10:00:00", "A", 1),
      row(2, "2026-12-05 10:00:00", "A", 1),
      row(3, "2026-12-08 10:00:00", "A", 0), // いなかった記録は確認ではない
      row(4, "2026-12-10 10:00:00", "A", 1, { DELETED_AT: "2026-12-11 00:00:00" }), // 消した記録
      row(5, "2026-11-01 10:00:00", "B", 1, { MEMBER_ID: "M1" }),
      row(6, "2026-11-20 10:00:00", "C", 1, { MEMBER_ID: "M1" }), // 同じ個体（個体リスト）を別のモノで
      row(7, "2026-09-01 10:00:00", "D", 1),
    ]);
    d.add("TBL_TAXONOMY_MEMBER", [{ name: "MEMBER_ID", type: TEXT }, { name: "MEMBER_NAME", type: TEXT }], [["M1", "かが"]]);
    return d;
  };
  const tables: TableInfo[] = [
    { name: "TBL_OBSERVATION", kind: "TBL_OBSERVATION", roles: {}, columns: [] },
    { name: "TBL_TAXONOMY_MEMBER", kind: "TBL_TAXONOMY_MEMBER", roles: {}, columns: [] },
  ];
  const t = TEMPLATES.find((x) => x.id === "lastSeen")!;
  it("個体ごとに、いた記録のうち最後のもの（消した記録・いなかった記録は数えない）。個体リストの個体は個体名で", () => {
    const m = t.make(new Resolver(tables));
    const a = db().run(m.data[0].text, {});
    const at = (c: string) => a.columns.indexOf(c);
    const got = a.rows.map((r) => [r[at("個体ID")], r[at("名前")], r[at("最後の確認")], r[at("画像ID")]]).sort((x, y) => String(x[0]).localeCompare(String(y[0])));
    expect(got).toEqual([
      ["A", "名前A", "2026-12-05 10:00:00", "IMG2"],
      ["D", "名前D", "2026-09-01 10:00:00", "IMG7"],
      ["M1", "かが", "2026-11-20 10:00:00", "IMG6"],
    ]);
    expect(a.columns).toEqual(expect.arrayContaining(["OBJECTID", "SHAPE", "経過日数", "確認の古さ", "画像名", "衛星"]));
    const days = Number(a.rows.find((r) => r[at("個体ID")] === "D")![at("経過日数")]);
    expect(days).toBeGreaterThan(90);
    expect(a.rows.find((r) => r[at("個体ID")] === "D")![at("確認の古さ")]).toBe("90 日より前");
    // 円グラフの色は確認の古さの 4 つの区切りすべてに（地図の点・一覧の行と同じ色）
    const pie = m.panels.find((p) => p.id === "t4")!.chart!;
    expect(Object.keys(pie.colors ?? {})).toEqual(["7 日以内", "30 日以内", "90 日以内", "90 日より前"]);
    expect(pie.colors!["90 日より前"]).toBe("#dc2626");
    for (const label of Object.keys(pie.colors!)) expect(m.data[0].text).toContain(`'${label}'`);
    // 期間は最後の確認の日時で。画像の表がなければ画像のデータ・地図は作らない
    expect(m.data).toEqual([expect.objectContaining({ key: "個体ID", time: "最後の確認" })]);
    expect(m.panels.map((p) => p.id)).not.toContain("t8");
  });
  it("個体リストの表がなければモノごと。画像の表があれば、その時の画像とつなぐ", () => {
    const m = t.make(new Resolver([tables[0], { name: "TBL_IMAGE_CATALOG", kind: "TBL_IMAGE_CATALOG", roles: { id: "IMG_ID" }, columns: [] }]));
    expect(m.data[0].text).not.toContain("TBL_TAXONOMY_MEMBER");
    const a = db().run(m.data[0].text, {});
    expect(a.rows.length).toBe(4);
    expect(m.links).toEqual([{ from: "最後の確認", fromColumn: "画像ID", to: "その時の画像", toColumn: "IMG_ID" }]);
    expect(m.panels.find((p) => p.id === "t8")).toMatchObject({ data: "その時の画像", link: "filter" });
  });
});

describe("条件の組", () => {
  it("読み込み: 名前のないもの・同じ名前・読めない値を落とす", () => {
    const got = bookmarksOf([
      { name: " 船だけ ", values: { 種類: "船", "bad name": "x", n: 3 }, sels: [{ panel: "c1", dims: ["KIND"], tuples: [["船"]], not: true, label: "除く: 船" }, { panel: "" }], period: "7d" },
      { name: "船だけ", values: {}, sels: [] },
      { name: "", values: {}, sels: [] },
      "x",
    ]);
    expect(got).toEqual([{ name: "船だけ", values: { 種類: "船" }, sels: [{ panel: "c1", dims: ["KIND"], tuples: [["船"]], not: true, label: "除く: 船" }], period: "7d" }]);
    const l = parseLayout({ ...newLayout(), period: "30d", bookmarks: got });
    expect(l.period).toBe("30d");
    expect(layoutValue(l).bookmarks).toEqual(got);
  });
});

describe("これを除く・期間はつないだ先へ届けない", () => {
  const sel = (panel: string, data: string, where: string, not = false): Selection => ({ panel, data, dims: [], tuples: [], where, label: "", ...(not ? { not } : {}) });
  it("除く条件は NULL でも外れない", () => {
    const db = new Database();
    const w = notWhere(`"K" IN ('船')`);
    const n = Number(db.run(`WITH x(K) AS (VALUES ('船'), ('車'), (NULL)) SELECT COUNT(*) FROM x WHERE ${w}`, {}).rows[0][0]);
    expect(n).toBe(2);
  });
  it("つないだ相手の選択は相手の期間の中で", () => {
    const links = [{ from: "画像", fromColumn: "ID", to: "観測", toColumn: "IMAGE_ID" }];
    const base = (name: string) => (name === "観測" ? ["substr(\"T\", 1, 10) >= '2026-12-01'"] : []);
    const got = condsFor("画像", [sel("c1", "観測", `"K" = '船'`)], links, null, (n) => n, new Set(["画像"]), base);
    expect(got).toEqual([`"ID" IN (SELECT "IMAGE_ID" FROM 観測 WHERE (substr("T", 1, 10) >= '2026-12-01') AND ("K" = '船'))`]);
    // 相手の選択がなければ、期間だけでは絞らない
    expect(condsFor("画像", [], links, null, (n) => n, new Set(["画像"]), base)).toEqual([]);
  });
});

describe("データから作るパネル", () => {
  it("SQL・グラフ・数の値・題を入れる", () => {
    const b = { group: "KIND", time: "" as const, measure: "count" as const, of: "", split: "" };
    const chart = builtPanel(P("c", { title: "", data: "観測", build: b }));
    expect(chart.text).toContain("GROUP BY");
    expect(chart.chart).not.toBeNull();
    expect(chart.title).not.toBe("");
    const num = builtPanel(P("n", { kind: "number", title: "数", data: "観測", build: { ...b, group: "" } }));
    expect(num.number?.value).toBeTruthy();
    expect(num.title).toBe("数");
    const plain = P("p", { text: "SELECT 2" });
    expect(builtPanel(plain)).toBe(plain);
  });
});
