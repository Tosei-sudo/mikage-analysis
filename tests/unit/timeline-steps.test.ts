// 「タイムライン（ガントチャート）▸ 撮像依頼の段取り」のデータの問い: 依頼ごとに 依頼・撮像・判読 の 3 行と、進捗・前の作業（2026-12-27）。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule, { type SqlValue } from "@sqlite.org/sqlite-wasm";
import SCHEMA from "../../src/schema/mikage-schema.json";
import { Resolver, type TableInfo } from "../../src/dash/templates";
import { timelineOf, timelinePanel, timelinesFor } from "../../src/dash/timeline";
import type { Panel } from "../../src/dash/model";
import { addDays, jstDay } from "../../src/request/py";
import { Database, col, setSqlite } from "../../src/sql/engine";
import { build } from "../../src/ui/sql/chart-model";
import { chartFromNote } from "../../src/notes/note";
import type { MoreModel } from "../../src/ui/sql/chart-more";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

type Row = Record<string, SqlValue>;
const REQ = "TBL_IMAGING_REQUEST", HISTORY = "TBL_REQUEST_HISTORY", DONE = "TBL_IMAGE_DONE";
const fields = (kind: string) => (SCHEMA.tables as unknown as Record<string, { fields: { name: string; type?: string }[] }>)[kind].fields;
const table = (kind: string): TableInfo => ({ name: kind, kind, roles: {}, columns: [{ name: "OBJECTID" }, ...fields(kind).map((f) => ({ name: f.name }))] });
const today = jstDay(Date.now());
const at = (n: number, time = "00:00:00") => `${addDays(today, n)} ${time}`;

function run(tables: Record<string, Row[]>) {
  const made = timelineOf("steps", new Resolver(Object.keys(tables).map(table)))!;
  const db = new Database();
  for (const [kind, rows] of Object.entries(tables)) {
    const columns = [col("OBJECTID", "INTEGER"), ...fields(kind).map((f) => col(f.name, f.type === "TEXT" || f.type === "DATE" ? "TEXT" : "REAL"))];
    db.add(kind, columns, rows.map((r, i) => columns.map((c) => (c.name === "OBJECTID" ? i + 1 : r[c.name] ?? null))));
  }
  const a = db.run(made.data.text);
  return { made, answer: a, rows: a.rows.map((r) => Object.fromEntries(a.columns.map((c, i) => [c, r[i]]))) };
}

const req = (id: string, name: string, from: number, to: number | null, patch: Row = {}): Row => ({ REQ_ID: id, REQ_NAME: name, MANAGEMENT_NO: `M-${id}`, STATUS: "有効", START_AT: at(from), END_AT: to === null ? null : at(to), ...patch });
const out = (id: string, day: number, patch: Row = {}): Row => ({ REQ_ID: id, RESULT: "採用", TARGET_DAY: addDays(today, day), TARGET_DATE: at(day), CAPTURED: "未判定", OCCURRENCE: 1, ...patch });
const taken = (id: string, day: number, image: string, patch: Row = {}) => out(id, day, { CAPTURED: "撮像済み", IMAGE_ID: image, ...patch });

const tables = {
  [REQ]: [
    req("R1", "千葉港", -10, 10), req("R2", "館山", -8, 3), req("R3", "横須賀", -9, -2, { STATUS: "完了" }), req("R4", "古い依頼", -60, -20),
    req("R5", "館山", -1, null),
  ],
  [HISTORY]: [
    taken("R1", -6, "I1"), out("R1", -4, { CAPTURED: "未撮像" }), taken("R1", -2, "I2"), out("R1", 1),
    // 同じ日・同じ回を出し直した行は 1 回、別の回・分担は別に数える
    out("R1", 1, { SYSTEM: "B" }), out("R2", 1), out("R2", 1, { OCCURRENCE: 2 }), out("R2", 1, { PART_NO: 2 }),
    out("R3", -7, { CAPTURED: "未撮像" }), taken("R3", -5, "I3"), { ...out("R5", 0), RESULT: "見送り" }, taken("R4", -30, "I4"),
  ],
  [DONE]: [{ IMAGE_ID: "I1", DONE_USER: "a", DONE_AT: at(-5, "10:00:00") }, { IMAGE_ID: "I3", DONE_USER: "a", DONE_AT: at(-4, "09:00:00") }, { IMAGE_ID: "I3", DONE_USER: "b", DONE_AT: at(-3, "09:00:00") }],
} as Record<string, Row[]>;

describe("撮像依頼の段取り", () => {
  it("期間が終わっていないか終わって 14 日までの依頼を期限の早い順に、依頼・撮像・判読の順", () => {
    const { rows } = run(tables);
    expect(rows.map((r) => r.作業)).toEqual([
      "横須賀 ▸ 依頼", "横須賀 ▸ 撮像", "横須賀 ▸ 判読", "館山（M-R2） ▸ 依頼", "館山（M-R2） ▸ 撮像", "千葉港 ▸ 依頼", "千葉港 ▸ 撮像", "千葉港 ▸ 判読", "館山（M-R5） ▸ 依頼",
    ]);
  });
  it("撮像: 対象日のはじめ〜おわりの日、進捗は撮像済み ÷ 出力した回数。完了の依頼は 100%", () => {
    const { rows } = run(tables);
    const of = (name: string) => rows.find((r) => r.作業 === name)!;
    expect(of("千葉港 ▸ 撮像")).toMatchObject({ REQ_ID: "R1", 始まり: at(-6), 終わり: at(2), 進捗: 0.5, 前の作業: "千葉港 ▸ 依頼" });
    expect(of("館山（M-R2） ▸ 撮像")).toMatchObject({ 始まり: at(1), 終わり: at(2), 進捗: 0 });
    expect(of("横須賀 ▸ 撮像").進捗).toBe(1);
    expect(of("千葉港 ▸ 依頼")).toMatchObject({ 始まり: at(-10), 終わり: at(10), 進捗: null, 前の作業: null });
  });
  it("判読: 残りがあれば今まで、すべて済めば最後の判読済みまで。進捗は判読済み ÷ 届いた画像", () => {
    const { rows } = run(tables);
    const of = (name: string) => rows.find((r) => r.作業 === name)!;
    expect(of("横須賀 ▸ 判読")).toMatchObject({ 始まり: at(-5), 終わり: at(-3, "09:00:00"), 進捗: 1, 前の作業: "横須賀 ▸ 撮像" });
    expect(of("千葉港 ▸ 判読")).toMatchObject({ 始まり: at(-6), 進捗: 0.5 });
    expect(String(of("千葉港 ▸ 判読").終わり) > at(-1)).toBe(true);
  });
  it("グラフ: 行はデータの順、依頼 → 撮像 → 判読 を矢印で結ぶ", () => {
    const { made, answer } = run(tables);
    const spec = chartFromNote(made.chart, answer.columns)!;
    const m = build(answer.columns, answer.rows, answer.rows.map((_r, i) => i), spec) as MoreModel & { kind: "timeline" };
    expect(m.groups).toEqual(["依頼", "撮像", "判読"]);
    expect(m.links.map((l) => [l.from, l.to])).toEqual([[0, 1], [1, 2], [3, 4], [5, 6], [6, 7]]);
    expect(m.note).toBe("");
    expect(m.full).toBe(1);
  });
  it("判読済みの表がなければ依頼と撮像だけ、出力履歴がなければ足せない", () => {
    const { [DONE]: _done, ...less } = tables;
    const { rows, made } = run(less);
    expect(new Set(rows.map((r) => r.工程))).toEqual(new Set(["依頼", "撮像"]));
    expect(made.note).toContain("判読の行なし");
    expect(timelineOf("steps", new Resolver([table(REQ)]))).toBeNull();
    expect(timelinesFor((t) => t === REQ).map((x) => x.id)).toEqual(["request"]);
    expect(timelinesFor((t) => t === REQ || t === HISTORY).map((x) => x.id)).toEqual(["request", "steps"]);
  });
  it("パネル: データの記録をそのまま、幅いっぱい", () => {
    const { made } = run(tables);
    const blank = { id: "p", kind: "chart", link: "filter" } as Panel;
    expect(timelinePanel(blank, made, "撮像依頼の段取り", [])).toMatchObject({ title: "撮像依頼の段取り", w: 12, h: 9, text: "", link: "highlight", build: { records: true } });
    expect(made.data).toMatchObject({ key: "REQ_ID", time: "-" });
  });
});
