// テンプレート「撮像計画」の問い: 今日・明日の撮像と結果、依頼の進み、年間撮像上限の消費・見込み・残り・ペース（MIKAGE から移した src/request/quota.ts と同じ数）。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule, { type SqlValue } from "@sqlite.org/sqlite-wasm";
import SCHEMA from "../../src/schema/mikage-schema.json";
import { DataStore } from "../../src/dash/data";
import { Resolver, type TableInfo } from "../../src/dash/templates";
import { PLAN_TEMPLATES } from "../../src/dash/templates-plan";
import { addDays, dayOfText, jstDay } from "../../src/request/py";
import { type HistoryRow, type Quota, type ShotRow, quotaLabel, shotState, usageOf, windowOf } from "../../src/request/quota";
import { Database, col, setSqlite } from "../../src/sql/engine";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

type Row = Record<string, SqlValue>;
const fields = (kind: string) => (SCHEMA.tables as unknown as Record<string, { fields: { name: string; type?: string }[] }>)[kind].fields;
const table = (kind: string): TableInfo => ({ name: kind, kind, roles: {}, columns: [{ name: "OBJECTID" }, { name: "SHAPE" }, ...fields(kind).map((f) => ({ name: f.name }))] });
const today = jstDay(Date.now());
const at = (n: number) => addDays(today, n);

/** テンプレートのデータを、表の行（ない表は設定ファイルにない）から読んで、パネルの問いに答えられる形に。 */
function open(id: string, tables: Record<string, Row[]>) {
  const made = PLAN_TEMPLATES.find((t) => t.id === id)!.make(new Resolver(Object.keys(tables).map(table)));
  const db = new Database();
  for (const [kind, rows] of Object.entries(tables)) {
    const columns = [col("OBJECTID", "INTEGER"), col("SHAPE"), ...fields(kind).map((f) => col(f.name, f.type === "TEXT" || f.type === "DATE" ? "TEXT" : "REAL"))];
    db.add(kind, columns, rows.map((r, i) => columns.map((c) => (c.name === "OBJECTID" ? i + 1 : r[c.name] ?? null))));
  }
  const store = new DataStore();
  for (const d of made.data) store.load(d.name, db.run(d.text));
  const rowsOf = (t: { columns: string[]; rows: unknown[][] }) => t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i]])));
  return { data: (name: string) => rowsOf(store.run(`SELECT * FROM "${name}"`, {})), panel: (p: string) => rowsOf(store.run(made.panels.find((x) => x.id === p)!.text, {})) };
}

const shot = (id: string, day: string, patch: Row = {}): Row => ({ SHOT_ID: id, TARGET_DAY: day, TARGET_DATE: `${day} 00:00:00`, SATELLITE: "SAR-Y 1", SENSOR: "SAR-Y", SENSOR_MODE: "スポットライト", PASS_TIME: `${day} 10:00:00`, SCENES: 1, ...patch });
const past = (shotId: string, patch: Row = {}): Row => ({ SHOT_ID: shotId, RESULT: "採用", ...patch });

describe("今日・明日の撮像予定", () => {
  const shots = [shot("z", at(-1)), shot("a", at(0)), shot("b", at(1), { SATELLITE: "OPT-X1", PASS_TIME: `${at(1)} 09:00:00` }), shot("c", at(0), { TARGET_DATE: null, PASS_TIME: `${at(0)} 05:00:00` }), shot("y", at(2))];
  it("今日と明日の分だけを通過時刻の順に（対象日の日付の列が空の行も）、衛星ごとの本数を今日・明日に分けて", () => {
    const o = open("shotPlan", { TBL_REQUEST_SHOT: shots });
    expect(o.panel("t7").map((r) => [r.日, r.SHOT_ID, r.結果])).toEqual([["今日", "c", "見込み"], ["今日", "a", "見込み"], ["明日", "b", "見込み"]]);
    expect(o.panel("t5")).toEqual([{ SATELLITE: "OPT-X1", 今日: 0, 明日: 1 }, { SATELLITE: "SAR-Y 1", 今日: 2, 明日: 0 }]);
  });
  it("依頼をまとめた撮像（出力履歴が 2 行）も 1 本。1 つでも撮像済みなら撮像済み", () => {
    const o = open("shotPlan", { TBL_REQUEST_SHOT: shots, TBL_REQUEST_HISTORY: [past("a", { CAPTURED: "未撮像" }), past("a", { CAPTURED: "撮像済み" }), past("b", { ADOPTION: "不採用" })] });
    expect(o.panel("t7").map((r) => [r.SHOT_ID, r.結果])).toEqual([["c", "履歴なし"], ["a", "撮像済み"], ["b", "不採用"]]);
  });
});

describe("撮像依頼の状況", () => {
  const req = (id: string, days: number, patch: Row = {}): Row => ({ REQ_ID: id, REQ_NAME: `依頼 ${id}`, REQUEST_GROUP: "第1班", CATEGORY: "定点", STATUS: "有効", END_AT: `${at(days)} 23:59:00`, ...patch });
  const tables = {
    TBL_IMAGING_REQUEST: [req("1", 9), req("2", 1), req("3", 5, { REQUEST_GROUP: null }), req("4", 4, { STATUS: "停止" }), req("5", -3), req("6", 2, { STATUS: null })],
    TBL_REQUEST_HISTORY: [
      { REQ_ID: "1", RESULT: "採用", ADOPTION: "不採用" }, { REQ_ID: "1", RESULT: "採用", ADOPTION: "採用", CAPTURED: "撮像済み" },
      { REQ_ID: "2", RESULT: "採用", ADOPTION: "採用" }, { REQ_ID: "3", RESULT: "採用" }, { REQ_ID: "4", RESULT: "見送り" },
    ] as Row[],
  };
  it("依頼 1 件が 1 行で、出力・採用・撮像のどこまで進んだか", () => {
    expect(open("requestFlow", tables).data("撮像依頼").map((r) => [r.REQ_ID, r.撮像依頼, r.出力, r.採用, r.撮像])).toEqual([
      ["1", 1, 1, 1, 1], ["2", 1, 1, 1, 0], ["3", 1, 1, 0, 0], ["4", 1, 0, 0, 0], ["5", 1, 0, 0, 0], ["6", 1, 0, 0, 0],
    ]);
  });
  it("期限が近い依頼: 有効（状態が空も）で期限の前のものを、期限の早い順に", () => {
    const o = open("requestFlow", tables);
    expect(o.panel("t2").map((r) => [r.REQ_ID, r.進み])).toEqual([["2", "採用"], ["6", "出力なし"], ["3", "出力"], ["1", "撮像"]]);
    expect(o.panel("t2").every((r) => typeof r.残り日数 === "number" && r.残り日数 >= 0)).toBe(true);
    expect(o.panel("t6").filter((r) => r.STATUS === "有効")).toEqual([{ REQUEST_GROUP: "第1班", STATUS: "有効", 件数: 3 }, { REQUEST_GROUP: "（なし）", STATUS: "有効", 件数: 1 }]);
  });
  it("出力履歴の表がなければ、進みを出さない", () => {
    expect(open("requestFlow", { TBL_IMAGING_REQUEST: tables.TBL_IMAGING_REQUEST }).panel("t2")[0]).not.toHaveProperty("進み");
  });
});

describe("年間撮像上限", () => {
  const month = Number(today.slice(5, 7));
  const quotas: Row[] = [
    { SENSOR: "SAR-Y", SENSOR_MODE: "スポットライト", ANNUAL_LIMIT: 30, YEAR_START_MONTH: (month % 12) + 1 }, // 年の終わりの月
    { SENSOR: "sar y", ANNUAL_LIMIT: 200, YEAR_START_MONTH: month, INITIAL_USED: 40, COUNT_FROM: `${today.slice(0, 7)}-01 00:00:00` }, // 年の始まりの月・全モード・当初
    { SENSOR: "OPT-X1", YEAR_START_MONTH: 1, INITIAL_USED: 9, COUNT_FROM: "2001-01-01 00:00:00" }, // 上限なし。数え始める日は昔の年
    { SENSOR: "SAR-Y", SENSOR_MODE: "ストリップマップ", ANNUAL_LIMIT: 5, YEAR_START_MONTH: 13 }, // 読めない月は 1 月から
    { SENSOR: "SAR-Y 1", ANNUAL_LIMIT: 90, YEAR_START_MONTH: (month % 12) + 1, INITIAL_USED: 7, COUNT_FROM: `${at(-100)} 00:00:00` }, // 衛星の名前で。年の途中から数える
  ];
  // 13 か月より前から 3 日先まで、結果と枚数を変えながら
  const shots: Row[] = [];
  const history: Row[] = [];
  for (let i = -430, k = 0; i <= 3; i += 3, k++) {
    const [satellite, sensor, mode] = [["SAR-Y 1", "SAR-Y", "スポットライト"], ["SAR-Y 1", "SAR-Y", "ストリップマップ"], ["OPT-X1", null, null]][k % 3];
    shots.push(shot(`s${k}`, at(i), { SATELLITE: satellite, SENSOR: sensor, SENSOR_MODE: mode, SCENES: k % 5, UNCOUNTED_SCENES: k % 7 === 0 ? 2 : null, CAPTURED: k % 11 === 0 ? "撮像済み" : k % 11 === 1 ? "未撮像" : null }));
    const rows: Row[] = [[], [past(`s${k}`, { CAPTURED: "撮像済み" })], [past(`s${k}`)], [past(`s${k}`, { CAPTURED: "未撮像" }), past(`s${k}`, { ADOPTION: "不採用" })],
      [past(`s${k}`, { RESULT: "見送り" })], [past(`s${k}`, { CAPTURED: "未撮像" }), past(`s${k}`, { CAPTURED: "撮像済み" })], [past(`s${k}`, { ADOPTION: "不採用" })]][k % 7 as 0];
    history.push(...rows);
  }
  const own: Quota[] = quotas.map((q, i) => ({
    sensor: String(q.SENSOR), mode: String(q.SENSOR_MODE ?? ""), limit: (q.ANNUAL_LIMIT as number) ?? null, startMonth: q.YEAR_START_MONTH === 13 ? 1 : (q.YEAR_START_MONTH as number),
    initialUsed: (q.INITIAL_USED as number) ?? 0, countFrom: q.COUNT_FROM ? dayOfText(String(q.COUNT_FROM)) : null, note: "", objectId: i + 1,
  }));
  const text = (v: SqlValue) => (v === null || v === undefined ? "" : String(v));
  const shotRows: ShotRow[] = shots.map((s) => ({
    shotId: text(s.SHOT_ID), day: text(s.TARGET_DAY), satellite: text(s.SATELLITE), passTime: null, scenes: s.SCENES as number, requestId: "", sensor: text(s.SENSOR), mode: text(s.SENSOR_MODE),
    captured: text(s.CAPTURED), uncounted: (s.UNCOUNTED_SCENES as number) ?? null, team: "",
  }));
  const byShot = new Map<string, HistoryRow[]>();
  // 撮像の範囲に結果のある撮像の履歴は読まない（src/request/read.ts と同じ）
  const unsettled = new Set(shotRows.filter((s) => !s.captured).map((s) => s.shotId));
  for (const h of history.filter((x) => unsettled.has(text(x.SHOT_ID)))) byShot.set(text(h.SHOT_ID), [...(byShot.get(text(h.SHOT_ID)) ?? []), { day: "", requestId: "", result: text(h.RESULT), captured: text(h.CAPTURED), adoption: text(h.ADOPTION), boostDone: 0, shotId: text(h.SHOT_ID) }]);

  it.each([["出力履歴あり", true], ["出力履歴の表なし", false]])("消費・見込み・残り・ペースが、MIKAGE と同じ数え方の答えと同じ（%s）", (_n, looked) => {
    const o = open("quotaYear", { TBL_IMAGING_QUOTA: quotas, TBL_REQUEST_SHOT: shots, ...(looked ? { TBL_REQUEST_HISTORY: history } : {}) });
    const want = own.map((q) => {
      const u = usageOf(q, windowOf(today, q.startMonth), shotRows, looked ? { rows: byShot } : { looked: false });
      const pace = u.pace(today);
      return { u, row: { 上限: quotaLabel(q), 消費: u.consumed, 見込み: u.pending, 残り: u.remaining, 年の枚数: q.limit, "ペース（%）": pace === null ? null : Math.round(pace * 100), 年: `${u.window.first}〜${addDays(u.window.end, -1)}` } };
    });
    const got = new Map(o.panel("t5").map((r) => [r.上限, r]));
    for (const { u, row } of want) {
      const state = u.quota.limit === null ? "上限なし" : u.remaining! < 0 ? "上限超過" : u.low() ? "残りわずか" : u.ahead(today) ? "ペースより早い" : "順調";
      expect(got.get(row.上限), row.上限).toMatchObject({ ...row, 状態: state });
    }
    expect(got.size).toBe(5);
    expect(want.reduce((n, x) => n + x.u.pending, 0)).toBeGreaterThan(0);
    // 撮像ごとの結果も
    const states = new Map(shotRows.map((x) => [x.day, shotState(x, looked ? byShot.get(x.shotId) ?? [] : [], looked)]));
    const counted = o.data("数える撮像");
    expect(new Set(counted.map((x) => x.結果))).toEqual(new Set(states.values()));
    for (const x of counted) expect(x.結果, String(x.対象日)).toBe(states.get(String(x.対象日)));
    // 月ごと: 上限ごとに 12 か月。当初の消費を除いた撮像済みの枚数と合う
    const months = o.panel("t4");
    expect(months.length).toBe(60);
    for (const { u, row } of want) expect(months.filter((m) => m.上限 === row.上限).reduce((n, m) => n + (m.消費 as number), 0), row.上限).toBe(u.used);
  });

  it.each([[1.05, "順調"], [1.2, "ペースより早い"]])("状態: 年の過ぎた割合の %s 倍を使っていれば「%s」", (times, state) => {
    const startMonth = ((month + 5) % 12) + 1; // 年のなかばを過ぎたところ
    const quota = (used: number): Quota => ({ sensor: "SAR-Y", mode: "", limit: 10_000, startMonth, initialUsed: used, countFrom: year.first, note: "", objectId: 1 });
    const year = windowOf(today, startMonth);
    const used = Math.round(10_000 * usageOf(quota(0), year, []).elapsed(today) * times);
    const row: Row = { SENSOR: "SAR-Y", ANNUAL_LIMIT: 10_000, YEAR_START_MONTH: startMonth, INITIAL_USED: used, COUNT_FROM: `${year.first} 00:00:00` };
    expect(open("quotaYear", { TBL_IMAGING_QUOTA: [row], TBL_REQUEST_SHOT: [] }).panel("t5")).toMatchObject([{ "ペース（%）": Math.round(times * 100), 状態: state }]);
    expect(usageOf(quota(used), year, []).ahead(today)).toBe(state !== "順調");
  });
});
