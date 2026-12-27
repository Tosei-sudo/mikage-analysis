// 「組み立て」の部品のうち 2026-12-28 に足した 10 個（src/sql/flow-parts.ts）: できた SQL の答え・直すところ・見立て・ファイル。
// どの SQL も、ArcGIS から条件つきで読んだ答えが、表をすべて読んだ答えと同じか（読む行の数も）。
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import sqlite3InitModule, { type SqlValue } from "@sqlite.org/sqlite-wasm";
import * as cache from "../../src/sql/cache";
import { type Column, Database, col, setSqlite } from "../../src/sql/engine";
import type { Table } from "../../src/sql/esri-read";
import {
  type Flow, type FlowNode, type Kind, type TablesOf, KINDS, SHELF, addLink, addNode, columnsAt, context, countSql, emptyFlow, flowJson, flowSql, guessPart, parseFlow, patchNode, problemsOf, setProbe,
  summaryOf, tidyJoin, valuesTo,
} from "../../src/sql/flow";
import { mainTime } from "../../src/sql/flow-parts";
import { probeWith } from "../../src/sql/flow-probe";
import { prepareReads, readTables, runOn } from "../../src/sql/plan";
import { referenced, wantsShape } from "../../src/sql/text";
import { FakeEsri, FakeLayer } from "./helpers/fake-esri";

const oid = (name = "OBJECTID"): Column => ({ ...col(name, "INTEGER"), oid: true });
const at = (name: string, role = ""): Column => ({ ...col(name), date: true, role });
const key = (name: string): Column => ({ ...col(name), role: "id" });
const COLS: Record<string, Column[]> = {
  OBS: [oid(), key("OBS_ID"), col("IMAGE_ID"), at("IMAGE_TIME", "imageTime"), at("CREATED_AT", "created"), col("OBJECT_NAME"), { ...col("KIND"), role: "kind" }, col("ACTIVITY"), col("LENGTH_M", "REAL"), col("SHAPE")],
  IMG: [oid(), key("IMG_ID"), col("SAT"), at("ACQ_TIME", "acquired"), col("SHAPE")],
  AREA: [oid(), key("AREA_ID"), col("NAME"), col("SHAPE")],
  EVENT: [oid(), key("EVENT_ID"), col("EVENT_NAME"), at("START_AT", "start"), at("END_AT", "end"), col("SHAPE")],
};
const TITLES: Record<string, string> = { OBS: "観測記録", IMG: "画像", AREA: "地域", EVENT: "イベント" };
const NAMES = Object.keys(COLS);
const tables: TablesOf = (name) => (COLS[name] ? { title: TITLES[name], columns: COLS[name] } : null);

const time = (d: number, h: number, m = 0) => `2026-12-${String(d).padStart(2, "0")} ${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`;
type Row = Record<string, string | number | null>;
type Shape = { x: number; y: number } | { rings: number[][][] } | null;
const box = (w: number, s: number, e: number, n: number): Shape => ({ rings: [[[w, s], [w, n], [e, n], [e, s], [w, s]]] });
let seed = 11;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const SHIPS: [string, string, number, number, number][] = [
  ["船舶-1", "船舶 > 貨物船 > コンテナ船", 294, 139.69, 35.32], ["船舶-2", "船舶 > 支援船", 120, 139.66, 35.292], ["船舶-3", "船舶 > 支援船 > 甲級", 96, 139.655, 35.29],
  ["船舶-4", "船舶 > 支援船団", 228, 139.685, 35.31], ["船舶-5", "船舶 > 貨物船", 143, 139.69, 35.3],
];
const SEEN: [number, number, number][] = [[0, 4, 10], [0, 9, 14], [0, 22, 10], [1, 4, 10], [1, 6, 10], [1, 7, 14], [1, 21, 10], [2, 6, 10], [2, 7, 14], [2, 13, 10], [3, 9, 14], [3, 13, 10], [4, 13, 10], [4, 21, 10], [4, 22, 10]];
const ACTS = ["停泊", "荷役", null, "停泊", "航行"];
/** 表の行（SHAPE は形）。far: ほかの所・ほかの月の記録と画像（読まずに済むはずの行）。 */
function data(far = 0): Record<string, [Row, Shape][]> {
  seed = 11;
  const near = () => (rnd() - 0.5) * 0.004;
  const obs: [Row, Shape][] = SEEN.map(([s, d, h], i) => [
    { OBS_ID: `O-${i + 1}`, IMAGE_ID: `I-${d}`, IMAGE_TIME: time(d, h, 30), CREATED_AT: time(d, h + 2), OBJECT_NAME: SHIPS[s][0], KIND: SHIPS[s][1], ACTIVITY: ACTS[(i * 2 + s) % 5], LENGTH_M: SHIPS[s][2] },
    { x: SHIPS[s][3] + near(), y: SHIPS[s][4] + near() }]);
  obs.push([{ OBS_ID: "O-99", IMAGE_ID: null, IMAGE_TIME: null, CREATED_AT: time(1, 0), OBJECT_NAME: null, KIND: null, ACTIVITY: "", LENGTH_M: null }, null]);
  for (let i = 0; i < far; i++) {
    const day = `2026-${String(1 + (i % 10)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")} 0${i % 10}:00:00`;
    obs.push([{ OBS_ID: `F-${i}`, IMAGE_ID: `G-${i % 40}`, IMAGE_TIME: day, CREATED_AT: day, OBJECT_NAME: `ほか-${i % 7}`, KIND: "航空機", ACTIVITY: "駐機", LENGTH_M: i % 60 }, { x: 130 + (i % 9), y: 31 + (i % 3) }]);
  }
  const img: [Row, Shape][] = [[4, 10, "A"], [6, 10, "B"], [7, 14, "A"], [9, 14, "B"], [11, 10, "A"], [13, 10, "B"], [16, 22, "B"], [21, 10, "A"], [22, 10, "B"], [24, 10, "A"]].map(([d, h, s]) => [
    { IMG_ID: `I-${d}`, SAT: `衛星${s}`, ACQ_TIME: time(d as number, h as number, 30) }, box(139.6, 35.2, 139.75, 35.35)]);
  for (let i = 0; i < far; i++) img.push([{ IMG_ID: `G-${i}`, SAT: "衛星C", ACQ_TIME: `2026-0${1 + (i % 9)}-15 03:00:00` }, box(130 + (i % 9), 31, 130.2 + (i % 9), 31.2)]);
  return {
    OBS: obs, IMG: img,
    AREA: [["横須賀港", [139.64, 35.28, 139.7, 35.33]], ["本港", [139.65, 35.285, 139.672, 35.3]], ["長浦港", [139.63, 35.3, 139.645, 35.315]], ["久里浜港", [139.705, 35.215, 139.735, 35.24]]]
      .map(([n, b], i) => [{ AREA_ID: `A-${i + 1}`, NAME: n as string }, box(...(b as [number, number, number, number]))]),
    EVENT: [["訓練", time(6, 0), time(8, 0), 139.66, 35.29], ["工事", time(20, 0), time(21, 23), 139.69, 35.3], ["式典", time(28, 9), time(28, 12), 139.72, 35.23], ["継続中", time(22, 0), null, 139.69, 35.32]]
      .map(([n, s, e, x, y], i) => [{ EVENT_ID: `E-${i + 1}`, EVENT_NAME: n, START_AT: s, END_AT: e } as Row, { x, y } as Shape]),
  };
}
const TYPES: Record<string, string> = { LENGTH_M: "esriFieldTypeDouble" };
const url = (name: string) => `https://example.com/arcgis/rest/services/${name}/FeatureServer/0`;
const LIST = NAMES.map((name): Table => ({ name, title: TITLES[name], kind: name, url: url(name), where: null, roles: {}, spatial: null, columns: [] }));
function server(far: number): FakeEsri {
  const esri = new FakeEsri(true);
  for (const [name, rows] of Object.entries(data(far))) {
    const fields = Object.fromEntries(COLS[name].filter((c) => !c.oid && c.name !== "SHAPE").map((c) => [c.name, c.date ? "esriFieldTypeDate" : TYPES[c.name] ?? "esriFieldTypeString"]));
    const layer = esri.addLayer(url(name), new FakeLayer(fields, 40, true, "OBJECTID", name === "OBS" || name === "EVENT" ? "esriGeometryPoint" : "esriGeometryPolygon"));
    // 日時は、日本時間の文字 → UTC のミリ秒
    for (const [row, shape] of rows) layer.add(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, fields[k] === "esriFieldTypeDate" && v ? Date.parse(`${String(v).replace(" ", "T")}+09:00`) : v])), shape as never);
  }
  return esri;
}

let small: Database;
const reads: Record<string, Awaited<ReturnType<typeof readTables>>> = {};
const far = 300;
const esri = server(far);
/** 表をすべて読む。shape: 位置の列も（位置を使わない SQL は、読まない）。 */
const all = async (e: FakeEsri, shape = true) => (await Promise.all(LIST.map(async (t) => {
  const client = e.client();
  return readTables(client, await prepareReads(client, [[{ ...t }, null]], `SELECT * FROM ${t.name}`, { shape }), { limit: 100_000 });
}))).flat();
beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  setProbe(probeWith(() => ({ tables, names: NAMES })));
  small = new Database();
  for (const r of await all(server(0))) small.add(r.table.name, r.columns, r.rows);
  for (const shape of [true, false]) reads[String(shape)] = await all(esri, shape);
});
beforeEach(() => cache.clear());
afterAll(() => { small.close(); setProbe(null); });

// ---- 図を作る ------------------------------------------------------------------------------------------

type Step = [Kind, Record<string, unknown>?];
/** 表に部品を順につなぐ。right: 口が 2 つ（か、いくつでも）の部品に、もう 1 本つなぐ表（と、その部品）。 */
function chain(table: string, steps: Step[], right: string | [string, ...Step[]] = ""): Flow {
  let f = addNode(emptyFlow(), "table", { x: 0, y: 0 }, { table }).flow;
  let before = "table1";
  const [other, ...more] = typeof right === "string" ? [right] : right;
  let second = "";
  if (other) {
    f = addNode(f, "table", { x: 0, y: 100 }, { table: other }).flow;
    second = "table2";
    for (const [kind, set] of more as Step[]) { const a = addNode(f, kind, { x: 0, y: 0 }, set); f = guessPart(addLink(a.flow, second, a.id, "in"), tables, a.id); second = a.id; }
  }
  for (const [kind, set] of steps) {
    const a = addNode(f, kind, { x: 0, y: 0 }, set);
    const ports = Object.keys(KINDS[kind].ports);
    f = addLink(a.flow, before, a.id, ports[0]);
    if (second && (ports.length > 1 || KINDS[kind].ports[ports[0]] === "many")) { f = addLink(f, second, a.id, ports.at(-1)!); second = ""; }
    f = guessPart(f, tables, a.id);
    before = a.id;
  }
  return f;
}
const lastId = (f: Flow) => f.nodes.at(-1)!.id;
/** 図の答え（列の名前は、図が見込んだとおり）。 */
function run(f: Flow, db = small) {
  const r = db.run(flowSql(f, tables), {});
  expect(columnsAt(context(f, tables), lastId(f)).map((c) => c.name)).toEqual(r.columns);
  return r;
}
/** 名前の列だけを並べた答え。 */
function pick(f: Flow, name: string): SqlValue[];
function pick(f: Flow, ...names: string[]): SqlValue[][];
function pick(f: Flow, ...names: string[]): unknown[] {
  const r = run(f);
  const i = names.map((n) => { expect(r.columns).toContain(n); return r.columns.indexOf(n); });
  return r.rows.map((x) => (i.length > 1 ? i.map((k) => x[k]) : x[i[0]]));
}
const order = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();
const why = (f: Flow) => problemsOf(f, tables).get(lastId(f));
const KEY = [{ left: "IMG_ID", right: "IMAGE_ID" }];
const count = { function: "count", column: "", name: "" };

describe("ある・ないで残す", () => {
  it("同じ値: 右にある行だけ・ない行だけ。左の行は増えない", () => {
    expect(pick(chain("IMG", [["exists", { not: true, keys: KEY }]], "OBS"), "IMG_ID")).toEqual(["I-11", "I-16", "I-24"]);
    expect(pick(chain("IMG", [["exists", { keys: KEY }]], "OBS"), "IMG_ID")).toEqual(["I-4", "I-6", "I-7", "I-9", "I-13", "I-21", "I-22"]);
    // 空の値は、相手がない
    expect(pick(chain("OBS", [["exists", { not: true, keys: [{ left: "IMAGE_ID", right: "IMG_ID" }] }]], "IMG"), "OBS_ID")).toEqual(["O-99"]);
  });
  it("重なる・km 以内", () => {
    expect(pick(chain("AREA", [["exists", { how: "intersects" }]], "OBS"), "NAME")).toEqual(["横須賀港", "本港"]);
    expect(pick(chain("AREA", [["exists", { how: "near", km: "8", not: true }]], "OBS"), "NAME")).toEqual([]);
    expect(pick(chain("AREA", [["exists", { how: "near", km: "3", not: true }]], "OBS"), "NAME")).toEqual(["久里浜港"]);
  });
  it("直すところ", () => {
    expect(why(chain("IMG", [["exists"]], "OBS"))).toBe("つなぐ列を選択");
    expect(why(chain("IMG", [["exists"]]))).toBe("右の口に線をつなぐ");
    expect(why(chain("IMG", [["exists", { how: "near", km: "" }]], "OBS"))).toContain("0 より大きい数");
    expect(why(chain("IMG", [["columns", { columns: [{ name: "IMG_ID" }] }], ["exists", { how: "intersects" }]]))).toBe("右の口に線をつなぐ");
    expect(why(chain("IMG", [["exists", { how: "intersects" }]], ["OBS", ["columns", { columns: [{ name: "OBS_ID" }] }]]))).toBe("右に位置（SHAPE）の列がない");
  });
});

describe("時刻で結合", () => {
  it("期間に入る: 前後の幅・終わりのない期間は今まで・位置も", () => {
    // つなぐと、始め・終わり・撮像日時を見立てる
    const f = chain("EVENT", [["time"]], "OBS");
    expect(f.nodes.at(-1)).toMatchObject({ how: "within", left: "START_AT", end: "END_AT", right: "IMAGE_TIME", n: "" });
    expect(pick(f, "EVENT_NAME", "OBS_ID")).toEqual([["訓練", "O-5"], ["訓練", "O-6"], ["訓練", "O-8"], ["訓練", "O-9"], ["工事", "O-7"], ["工事", "O-14"], ["式典", null], ["継続中", "O-3"], ["継続中", "O-15"]]);
    const g = patchNode(f, lastId(f), { n: "1", place: "near", km: "2", type: "inner" });
    expect(order(pick(g, "EVENT_NAME", "OBS_ID", "いつ"))).toEqual(order([
      ["訓練", "O-5", "期間中"], ["訓練", "O-6", "期間中"], ["訓練", "O-8", "期間中"], ["訓練", "O-9", "期間中"], ["工事", "O-14", "期間中"], ["工事", "O-15", "後"], ["継続中", "O-3", "期間中"]]));
  });
  it("前後すべて・いちばん近い 1 つ・前だけ後だけ・同じ値も", () => {
    const near = chain("IMG", [["time", { how: "around", n: "30", unit: "hours", type: "inner", keys: [] }]], "OBS");
    expect(near.nodes.at(-1)).toMatchObject({ how: "around", left: "ACQ_TIME", right: "IMAGE_TIME" });
    expect(pick(near, "IMG_ID", "OBS_ID", "差の時間").filter(([i]) => i === "I-6")).toEqual([["I-6", "O-5", 0], ["I-6", "O-6", 28], ["I-6", "O-8", 0], ["I-6", "O-9", 28]]);
    const one = chain("IMG", [["time", { how: "nearest", n: "3" }]], "OBS");
    expect(pick(one, "IMG_ID", "OBS_ID", "差の日数")).toEqual([
      ["I-4", "O-1", 0], ["I-6", "O-5", 0], ["I-7", "O-6", 0], ["I-9", "O-2", 0], ["I-11", "O-2", -1.8], ["I-13", "O-10", 0], ["I-16", null, null], ["I-21", "O-7", 0], ["I-22", "O-3", 0], ["I-24", "O-3", -2]]);
    const side = (v: string) => pick(patchNode(one, lastId(one), { side: v, n: "4" }), "IMG_ID", "差の日数").filter(([i]) => i === "I-11" || i === "I-16");
    expect(side("before")).toEqual([["I-11", -1.8], ["I-16", -3.5]]);
    expect(side("after")).toEqual([["I-11", 2], ["I-16", null]]);
    // 同じ対象物の、いちばん近い記録だけ
    const same = chain("OBS", [["time", { how: "nearest", n: "20", side: "after", type: "inner", keys: [{ left: "OBJECT_NAME", right: "OBJECT_NAME" }] }]], "OBS");
    expect(run(same).columns).toContain("観測記録2_IMAGE_TIME");
  });
  it("直すところ", () => {
    expect(why(chain("AREA", [["time"]], "OBS"))).toBe("左の時刻の列を選択");
    expect(why(chain("EVENT", [["time", { how: "within", left: "START_AT" }]], "OBS"))).toBe("左の期間の列（始めと終わり）を選択");
    expect(why(chain("IMG", [["time", { n: "" }]], "OBS"))).toBe("前後の幅は 0 より大きい数で入力");
    expect(why(chain("IMG", [["time"]], "AREA"))).toBe("右の時刻の列を選択");
    expect(why(chain("IMG", [["time"]], ["OBS", ["columns", { columns: [{ name: "IMAGE_TIME" }] }]]))).toContain("ID の列がない");
  });
});

describe("まわりを集計", () => {
  const figures = [count, { function: "countDistinct", column: "OBJECT_NAME", name: "対象物の数" }, { function: "max", column: "IMAGE_TIME", name: "最新" }];
  it("相手のない行も 0 件で残る。左の行は増えない", () => {
    const f = chain("AREA", [["around", { figures }]], "OBS");
    expect(pick(f, "NAME", "件数", "対象物の数", "最新")).toEqual([["横須賀港", 15, 5, time(22, 10, 30)], ["本港", 7, 2, time(21, 10, 30)], ["長浦港", 0, 0, null], ["久里浜港", 0, 0, null]]);
    expect(pick(chain("IMG", [["around", { how: "key", keys: KEY }]], "OBS"), "件数")).toEqual([2, 2, 2, 2, 0, 3, 0, 2, 2, 0]);
    expect(pick(chain("AREA", [["around", { how: "near", km: "3" }]], "OBS"), "件数")).toEqual([15, 15, 7, 0]);
  });
  it("左の行を 1 つに決める列がなくても（縦につないだ・ID を外した）、行ごとに数える", () => {
    const two = chain("IMG", [["columns", { columns: [{ name: "SAT" }, { name: "SHAPE" }] }]]);
    const g = addNode(two, "around", { x: 0, y: 0 }, {});
    const h = addLink(addLink(addNode(g.flow, "table", { x: 0, y: 0 }, { table: "OBS" }).flow, "columns1", "around1", "left"), "table2", "around1", "right");
    const r = small.run(flowSql(h, tables, "around1"));
    expect(r.columns).toEqual(["SAT", "SHAPE", "件数"]);
    expect(r.rows.map((x) => x[2])).toEqual(Array(10).fill(15));
    // ID の列の名前を変えても、その列でまとめる
    const named = chain("AREA", [["columns", { columns: [{ name: "OBJECTID", as: "番号" }, { name: "SHAPE" }] }], ["filter"]]);
    const k = addLink(addLink(addNode(addNode(named, "around", { x: 0, y: 0 }, {}).flow, "table", { x: 0, y: 0 }, { table: "OBS" }).flow, "filter1", "around1", "left"), "table2", "around1", "right");
    expect(flowSql(k, tables, "around1")).toContain("GROUP BY a.番号");
    // 1 対多の結合のあとは、OBJECTID が重なる
    const many = chain("IMG", [["join", { keys: KEY }]], "OBS");
    const m = addLink(addLink(addNode(many, "around", { x: 0, y: 0 }, { how: "intersects" }).flow, "join1", "around1", "left"), "table2", "around1", "right");
    expect(small.run(flowSql(m, tables, "around1")).rows).toHaveLength(18);
  });
  it("直すところ", () => {
    expect(why(chain("AREA", [["around", { figures: [] }]], "OBS"))).toBe("付ける列を追加");
    expect(why(chain("AREA", [["around", { figures: [{ function: "max", column: "", name: "" }] }]], "OBS"))).toBe("「最大」の列を選択");
  });
});

describe("分類で絞り込み", () => {
  it("選んだ分類とその下。名前の頭が同じだけの分類は入らない", () => {
    const f = (paths: string[]) => pick(chain("OBS", [["class", { paths }], ["distinct", { columns: ["OBJECT_NAME"], order: "OBS_ID", desc: false }]]), "OBJECT_NAME").sort();
    expect(f(["船舶 > 支援船"])).toEqual(["船舶-2", "船舶-3"]);
    expect(f(["船舶 > 支援船", "船舶 > 支援船 > 甲級", "船舶 > 貨物船 > コンテナ船"])).toEqual(["船舶-1", "船舶-2", "船舶-3"]);
    expect(run(chain("OBS", [["class"]])).rows).toHaveLength(16);
    expect(flowSql(chain("OBS", [["class", { paths: ["a%"] }]]), tables)).toContain("LIKE 'a\\% >%' ESCAPE '\\'");
    expect(why(chain("IMG", [["class", { paths: ["船舶"] }]]))).toBe("分類の列を選択");
  });
});

describe("前後・累計・順位", () => {
  const add = (what: string, column = "", n = "", name = "") => ({ what, column, n, name });
  it("まとまりごとの前の行・差・番号・累計・移動平均・割合", () => {
    const f = chain("OBS", [["filter", { rules: [{ column: "OBJECT_NAME", op: "in", value: "船舶-1、船舶-2" }] }],
      ["window", { by: ["OBJECT_NAME"], adds: [add("prev"), add("diff"), add("number"), add("running", "LENGTH_M"), add("moving", "LENGTH_M", "2"), add("share", "LENGTH_M"), add("size"), add("next", "OBS_ID", "2", "先")] }]]);
    expect(f.nodes.at(-1)).toMatchObject({ order: "IMAGE_TIME" });
    expect(pick(f, "OBS_ID", "前のIMAGE_TIME", "前からの日数", "何番目", "LENGTH_Mの累計", "LENGTH_Mの移動平均", "LENGTH_Mの割合", "まとまりの行数", "先")).toEqual([
      ["O-1", null, null, 1, 294, 294, 33.3, 3, "O-3"], ["O-2", time(4, 10, 30), 5.2, 2, 588, 294, 33.3, 3, null], ["O-3", time(9, 14, 30), 12.8, 3, 882, 294, 33.3, 3, null],
      ["O-4", null, null, 1, 120, 120, 25, 4, "O-6"], ["O-5", time(4, 10, 30), 2, 2, 240, 120, 25, 4, "O-7"], ["O-6", time(6, 10, 30), 1.2, 3, 360, 120, 25, 4, null], ["O-7", time(7, 14, 30), 13.8, 4, 480, 120, 25, 4, null]]);
  });
  it("大きい順の順位（同じ値は同じ順位）・数の差", () => {
    const f = chain("OBS", [["group", { group: [{ column: "OBJECT_NAME", bin: "" }], figures: [count] }], ["window", { order: "件数", desc: true, adds: [add("rank"), add("diff", "件数")] }]]);
    expect(pick(f, "件数", "順位", "件数の差")).toEqual([[4, 1, null], [3, 2, -1], [3, 2, 0], [3, 2, 0], [2, 5, -1], [1, 6, -1]]);
  });
  it("直すところ・何も足さないとき", () => {
    expect(why(chain("AREA", [["window"]]))).toBe("並びの列を選択");
    expect(why(chain("OBS", [["window", { adds: [add("running")] }]]))).toBe("「累計」の列を選択");
    expect(why(chain("OBS", [["window", { adds: [add("number", "", "", "KIND")] }]]))).toContain("列の名前 KIND が重なる");
    expect(run(chain("AREA", [["window", { adds: [] }]])).rows).toHaveLength(4);
    expect(run(chain("AREA", [["window", { by: ["NAME"], adds: [add("size")] }]])).rows).toHaveLength(4);
  });
});

describe("区分を付ける", () => {
  const bands = [{ column: "LENGTH_M", op: "ge", value: "200", to: "大型" }, { column: "LENGTH_M", op: "ge", value: "100", to: "中型" }, { column: "", op: "eq", value: "", to: "" }];
  it("上から順に、合ったものの名前。どれにも合わなければ「どれでもない」か空", () => {
    const f = (other: string) => pick(chain("OBS", [["band", { name: "大きさ", bands, other }], ["group", { group: [{ column: "大きさ", bin: "" }], figures: [count] }], ["sort", { keys: [{ column: "大きさ", desc: false }] }]]), "大きさ", "件数");
    expect(f("ほか")).toEqual([["ほか", 4], ["中型", 7], ["大型", 5]]);
    expect(f("")).toEqual([[null, 4], ["中型", 7], ["大型", 5]]);
  });
  it("直すところ", () => {
    expect(why(chain("OBS", [["band"]]))).toBe("区分の条件を入力");
    expect(why(chain("OBS", [["band", { bands: [{ ...bands[0], to: "" }] }]]))).toBe("区分の名前を入力");
    expect(why(chain("OBS", [["band", { bands, name: "kind" }]]))).toContain("列の名前 kind が重なる");
    expect(why(chain("IMG", [["band", { bands }]]))).toBe("列 LENGTH_M が入力にない");
  });
});

describe("クロス集計", () => {
  const rows = [{ column: "OBJECT_NAME", bin: "" }];
  it("縦 × 横の件数・合計。空の値も列に。計は、並べていない値も含む", () => {
    const f = chain("OBS", [["filter", { rules: [{ column: "OBJECT_NAME", op: "filled", value: "" }] }], ["pivot", { rows, column: "ACTIVITY", values: ["停泊", "荷役", ""] }]]);
    expect(run(f)).toMatchObject({ columns: ["OBJECT_NAME", "停泊", "荷役", "（空）", "計"] });
    expect(run(f).rows.reduce((n, r) => n + Number(r[4]), 0)).toBe(15);
    for (const [name, a, b, c, all] of run(f).rows) expect(Number(a) + Number(b) + Number(c), String(name)).toBeLessThanOrEqual(Number(all));
    const sum = chain("OBS", [["pivot", { rows: [{ column: "IMAGE_TIME", bin: "month" }], column: "KIND", values: ["船舶 > 支援船"], figure: { function: "sum", column: "LENGTH_M", name: "" }, total: false }]]);
    expect(run(sum)).toMatchObject({ columns: ["IMAGE_TIME（月ごと）", "船舶 > 支援船"], rows: [[null, null], ["2026-12", 480]] });
  });
  it("横が日時・数・縦と同じ名前", () => {
    const f = chain("OBS", [["pivot", { rows, column: "IMAGE_TIME", bin: "weekday", values: ["金", "日"], total: false }]]);
    expect(pick(f, "OBJECT_NAME", "金").filter(([n]) => n === "船舶-1")).toEqual([["船舶-1", 1]]);
    expect(run(chain("OBS", [["pivot", { rows, column: "LENGTH_M", values: ["96", "120", ""] }]])).rows.map((r) => r.slice(1))).toEqual([[0, 0, 1, 1], [0, 0, 0, 3], [0, 4, 0, 4], [3, 0, 0, 3], [0, 0, 0, 2], [0, 0, 0, 3]]);
    const [day] = SEEN.map(([, d, h]) => time(d, h, 30));
    expect(run(chain("OBS", [["pivot", { rows: [{ column: "KIND", bin: "" }], column: "IMAGE_TIME", values: [day, ""], total: false }]])).rows.map((r) => r.slice(1))).toEqual([[0, 1], [1, 0], [0, 0], [0, 0], [0, 0], [1, 0]]);
    expect(run(chain("OBS", [["pivot", { rows, column: "KIND", values: ["計", "OBJECT_NAME"] }]])).columns).toEqual(["OBJECT_NAME", "計", "OBJECT_NAME2", "計2"]);
  });
  it("計算した列の値（数でも、数の形の文字でも）", () => {
    for (const [expr, value, n] of [["SUBSTR(IMAGE_TIME, 9, 2)", "21", 2], ["LENGTH_M * 2", "240", 4], ["KIND || ' '", "船舶 > 支援船 ", 4]] as const) {
      const f = chain("OBS", [["calc", { columns: [{ name: "x", expr }] }], ["pivot", { rows: [{ column: "OBJECT_NAME", bin: "" }], column: "x", total: false }]]);
      const found = small.run(valuesTo(f, tables, "pivot1", 99)).rows.flat().map(String);
      expect(found).toContain(value);
      expect(run(patchNode(f, "pivot1", { values: [value] })).rows.reduce((a, r) => a + Number(r[1]), 0), expr).toBe(n);
    }
  });
  it("横に並べる値を聞く SQL と、直すところ", () => {
    const f = chain("OBS", [["pivot", { rows, column: "ACTIVITY" }]]);
    expect(why(f)).toContain("「値を読み込む」");
    expect(small.run(valuesTo(f, tables, "pivot1", 9)).rows.flat()).toEqual([null, "", "停泊", "航行", "荷役"]);
    // 前の部品まで通した値だけ・曜日は月曜から
    const g = chain("OBS", [["class", { paths: ["船舶 > 支援船"] }], ["pivot", { rows, column: "IMAGE_TIME", bin: "weekday" }]]);
    expect(small.run(valuesTo(g, tables, "pivot1", 9)).rows.flat()).toEqual(["月", "金", "日"]);
    expect(small.run(valuesTo(g, tables, "pivot1", 1)).rows.flat()).toEqual(["月"]);
    expect(() => valuesTo(chain("OBS", [["pivot", { rows }]]), tables, "pivot1", 9)).toThrow("横の列を選択");
    expect(why(chain("OBS", [["pivot", { column: "ACTIVITY", values: ["a"] }]]))).toBe("縦の列を選択");
    expect(why(chain("OBS", [["pivot", { rows }]]))).toBe("横の列を選択");
  });
});

describe("抜けた日を埋める", () => {
  it("記録のない日・週・月も 0 件。期間を決めても決めなくても", () => {
    const f = (set: Record<string, unknown>) => run(chain("OBS", [["fill", set]])).rows;
    expect(f({ from: "2026-12-04", to: "2026-12-10" })).toEqual([["2026-12-04", 2], ["2026-12-05", 0], ["2026-12-06", 2], ["2026-12-07", 2], ["2026-12-08", 0], ["2026-12-09", 2], ["2026-12-10", 0]]);
    expect(f({})).toHaveLength(19);
    expect(f({ bin: "week" })).toEqual([["2026-11-30", 4], ["2026-12-07", 7], ["2026-12-14", 0], ["2026-12-21", 4]]);
    expect(f({ bin: "week", from: "2026-12-10", to: "2026-12-20" })).toEqual([["2026-12-07", 7], ["2026-12-14", 0]]);
    expect(f({ bin: "month", from: "2026-10-15", to: "2027-01-01" })).toEqual([["2026-10", 0], ["2026-11", 0], ["2026-12", 15], ["2027-01", 0]]);
    // 1 件もない
    expect(run(chain("OBS", [["filter", { rules: [{ column: "KIND", op: "eq", value: "なし" }] }], ["fill"]])).rows).toEqual([]);
  });
  it("組ごと（空の組も）・件数のほかは空のまま", () => {
    const f = chain("OBS", [["fill", { from: "2026-12-06", to: "2026-12-08", by: "ACTIVITY", figures: [count, { function: "max", column: "LENGTH_M", name: "最長" }] }]]);
    const { columns, rows } = run(f);
    expect(columns).toEqual(["IMAGE_TIME（日ごと）", "ACTIVITY", "件数", "最長"]);
    expect(rows.reduce((n, r) => n + Number(r[2]), 0)).toBe(4);
    expect(rows).toHaveLength(3 * new Set(rows.map((r) => r[1])).size);
    expect(rows.filter((r) => r[2] === 0).every((r) => r[3] === null)).toBe(true);
  });
  it("部品の名前が中の名前と同じでも", () => {
    const f = chain("OBS", [["filter", { label: "数えた行" }], ["sort", { label: "暦" }], ["fill", { from: "2026-12-04", to: "2026-12-05" }]]);
    expect(run(f).rows).toEqual([["2026-12-04", 2], ["2026-12-05", 0]]);
  });
  it("直すところ", () => {
    expect(why(chain("AREA", [["fill"]]))).toBe("日時の列を選択");
    expect(why(chain("OBS", [["fill", { from: "12/4" }]]))).toContain("2026-12-01 の形");
    expect(why(chain("OBS", [["fill", { from: "2026-12-04", to: "2026-12-01" }]]))).toBe("期間の始めが終わりより後");
    expect(why(chain("OBS", [["fill", { figures: [] }]]))).toBe("集計を追加");
  });
});

describe("昼夜・雲量を付ける", () => {
  it("太陽高度・昼夜。位置や日時のない行は空", () => {
    const f = chain("IMG", [["sky"]]);
    expect(pick(f, "IMG_ID", "昼夜").filter(([i]) => i === "I-4" || i === "I-16")).toEqual([["I-4", "昼"], ["I-16", "夜"]]);
    expect(pick(chain("OBS", [["sky"]]), "太陽高度", "昼夜").at(-1)).toEqual([null, null]);
    expect(flowSql(chain("IMG", [["sky", { sun: false, day: false, cloud: true }]]), tables)).toContain("CLOUD_COVER(SHAPE, ACQ_TIME) AS 雲量");
    expect(run(chain("IMG", [["sky"], ["sky", { day: false }]])).columns.at(-1)).toBe("太陽高度2");
    expect(why(chain("AREA", [["sky"]]))).toBe("日時の列を選択");
    expect(why(chain("IMG", [["columns", { columns: [{ name: "ACQ_TIME" }] }], ["sky"]]))).toBe("入力に位置（SHAPE）の列がない");
  });
});

describe("SQL を書く", () => {
  const code = (sql: string, right: Parameters<typeof chain>[2] = "") => chain("OBS", [["code", { sql }]], right);
  it("入力1・入力2 を、つながる部品の名前に。結果の列は次の部品で使える", () => {
    const f = code("SELECT OBJECT_NAME, GROUP_CONCAT(DISTINCT ACTIVITY) AS 活動, COUNT(*) AS n -- 入力1 のまま\nFROM 入力1 WHERE OBJECT_NAME <> '入力1'\nGROUP BY 1;");
    expect(flowSql(f, tables)).toContain("FROM OBS WHERE OBJECT_NAME <> '入力1'");
    expect(run(f)).toMatchObject({ columns: ["OBJECT_NAME", "活動", "n"] });
    const g = chain("OBS", [["filter", { rules: [{ column: "OBJECT_NAME", op: "filled", value: "" }] }], ["code", { sql: "SELECT OBJECT_NAME, IMAGE_TIME, COUNT(*) AS n\nFROM 入力1 GROUP BY 1" }], ["filter", { rules: [{ column: "n", op: "gt", value: "3" }] }]]);
    expect(pick(g, "OBJECT_NAME", "n")).toEqual([["船舶-2", 4]]);
    expect(columnsAt(context(g, tables), "code1")[1]).toMatchObject({ date: true });
    expect(run(code("WITH p AS (SELECT * FROM 入力1) SELECT p.OBS_ID, \"入力2\".SAT FROM p JOIN 入力2 ON 入力2.IMG_ID = p.IMAGE_ID", "IMG")).rows).toHaveLength(15);
    expect(pick(code("SELECT COUNT(*) AS n FROM 入力１"), "n")).toEqual([16]); // 全角の数字
    // 線でつないでいない表も書ける・文字の中の改行は字下げしない
    expect(pick(code("SELECT COUNT(*) AS n FROM AREA"), "n")).toEqual([4]);
    expect(pick(chain("OBS", [["code", { sql: "SELECT 'a\nb' AS s FROM 入力1 LIMIT 1" }], ["sort"]]), "s")).toEqual(["a\nb"]);
    // :名前 の値は、実行のときに聞く
    expect(columnsAt(context(code("SELECT :値 AS v FROM 入力1"), tables), "code1").map((c) => c.name)).toEqual(["v"]);
  });
  it("直すところ: 空・SELECT でない・2 つの文・括弧・ない入力・SQLite の誤り・同じ名前の列", () => {
    expect(why(code(" "))).toBe("SELECT を書く");
    expect(why(code("DELETE FROM 入力1"))).toBe("SELECT か WITH で始める");
    expect(why(code("SELECT 1; SELECT 2"))).toContain("書ける文は 1 つ");
    expect(why(code("SELECT 1) UNION SELECT (2"))).toBe("括弧の数が合わない");
    expect(why(code("SELECT 'a"))).toBe("引用符が閉じていない");
    expect(why(code("SELECT * FROM 入力2"))).toBe("入力2 につながる線がない（線は 1 本）");
    expect(why(code("SELECT 色 FROM 入力1"))).toContain("色");
    expect(why(code("SELECT KIND, KIND FROM 入力1"))).toContain("同じ名前の列が 2 つ");
    expect(why(chain("OBS", [["code", { sql: "SELECT KIND FROM 入力1" }], ["filter", { rules: [{ column: "OBS_ID", op: "eq", value: "1" }] }]]))).toBe("列 OBS_ID が入力にない");
  });
});

// ---- ArcGIS から条件つきで読む -------------------------------------------------------------------------

/** 図と、読む行の数の上限（表ごと。なければ見ない）。 */
const PLANS: [name: string, flow: () => Flow, most: Record<string, number>][] = [
  ["ない（同じ値）", () => chain("IMG", [["filter", { rules: [{ column: "SAT", op: "in", value: "衛星A、衛星B" }] }], ["exists", { not: true, keys: KEY }]], "OBS"), { IMG: 10, OBS: 16 }],
  ["ある（同じ値）", () => chain("IMG", [["exists", { keys: KEY }]], ["OBS", ["class", { paths: ["船舶"] }]]), { OBS: 15, IMG: 10 }],
  ["ある（重なる）", () => chain("AREA", [["exists", { how: "intersects" }]], "OBS"), { AREA: 4, OBS: 20 }],
  ["期間に入る", () => chain("EVENT", [["filter", { rules: [{ column: "EVENT_NAME", op: "in", value: "訓練、工事" }] }], ["time", { n: "1" }]], "OBS"), { EVENT: 2, OBS: 20 }],
  ["期間に入る・近く", () => chain("EVENT", [["time", { n: "2", place: "near", km: "2" }]], "OBS"), { EVENT: 4, OBS: 20 }],
  ["前後 n 時間", () => chain("IMG", [["filter", { rules: [{ column: "SAT", op: "eq", value: "衛星A" }] }], ["time", { how: "around", n: "6", unit: "hours" }]], "OBS"), { IMG: 5, OBS: 20 }],
  ["いちばん近い時刻", () => chain("IMG", [["filter", { rules: [{ column: "SAT", op: "eq", value: "衛星A" }] }], ["time", { how: "nearest", n: "3", place: "intersects" }]], "OBS"), { IMG: 5, OBS: 20 }],
  ["いちばん近い・同じ値", () => chain("OBS", [["class", { paths: ["船舶 > 支援船"] }], ["time", { how: "nearest", n: "30", side: "before", keys: [{ left: "IMAGE_ID", right: "IMG_ID" }] }]], "IMG"), { IMG: 10 }],
  ["まわり（重なる）", () => chain("AREA", [["around", { figures: [count, { function: "max", column: "IMAGE_TIME", name: "最新" }] }]], "OBS"), { AREA: 4, OBS: 20 }],
  ["まわり（同じ値）・右を絞る", () => chain("IMG", [["filter", { rules: [{ column: "SAT", op: "eq", value: "衛星B" }] }], ["around", { how: "key", keys: KEY }]], ["OBS", ["class", { paths: ["船舶"] }]]), { IMG: 5, OBS: 15 }],
  ["分類 → 前後", () => chain("OBS", [["class", { paths: ["船舶 > 貨物船"] }], ["window", { by: ["OBJECT_NAME"], adds: [{ what: "diff", column: "", n: "", name: "" }] }]]), { OBS: 6 }],
  ["前後 → まとまりの列で絞る", () => chain("OBS", [["window", { by: ["OBJECT_NAME"], adds: [{ what: "running", column: "LENGTH_M", n: "", name: "" }, { what: "share", column: "LENGTH_M", n: "", name: "" }] }], ["filter", { rules: [{ column: "OBJECT_NAME", op: "eq", value: "船舶-1" }] }]]), { OBS: 3 }],
  ["前後 → ほかの列で絞る（先には絞れない）", () => chain("OBS", [["window", { by: ["OBJECT_NAME"], adds: [{ what: "moving", column: "LENGTH_M", n: "3", name: "" }] }], ["filter", { rules: [{ column: "LENGTH_M", op: "gt", value: "200" }] }]]), {}],
  ["区分 → 絞る", () => chain("OBS", [["band", { name: "大きさ", bands: [{ column: "LENGTH_M", op: "ge", value: "200", to: "大" }], other: "小" }], ["filter", { rules: [{ column: "大きさ", op: "eq", value: "大" }, { column: "KIND", op: "starts", value: "船舶" }] }]]), { OBS: 15 }],
  ["クロス集計", () => chain("OBS", [["filter", { rules: [{ column: "IMAGE_TIME", op: "ge", value: "2026-12-01" }] }], ["pivot", { rows: [{ column: "OBJECT_NAME", bin: "" }], column: "ACTIVITY", values: ["停泊", ""] }]]), { OBS: 15 }],
  ["クロス集計 → 縦で絞る", () => chain("OBS", [["pivot", { rows: [{ column: "OBJECT_NAME", bin: "" }], column: "ACTIVITY", values: ["停泊"] }], ["filter", { rules: [{ column: "OBJECT_NAME", op: "eq", value: "船舶-2" }, { column: "停泊", op: "ge", value: "1" }] }]]), { OBS: 4 }],
  ["抜けた日（期間あり）", () => chain("OBS", [["fill", { from: "2026-12-01", to: "2026-12-31", by: "KIND" }]]), { OBS: 15 }],
  ["抜けた日（期間なし）→ 絞る", () => chain("OBS", [["class", { paths: ["船舶"] }], ["fill", { bin: "week" }], ["filter", { rules: [{ column: "件数", op: "eq", value: "0" }] }]]), { OBS: 15 }],
  ["昼夜 → 絞る", () => chain("IMG", [["sky"], ["filter", { rules: [{ column: "昼夜", op: "eq", value: "夜" }, { column: "SAT", op: "eq", value: "衛星B" }] }]]), { IMG: 5 }],
  ["SQL を書く", () => chain("OBS", [["code", { sql: "SELECT o.OBJECT_NAME, i.SAT, COUNT(*) AS n\nFROM 入力1 AS o JOIN 入力2 AS i ON i.IMG_ID = o.IMAGE_ID\nGROUP BY 1, 2" }], ["sort", { keys: [{ column: "n", desc: true }, { column: "OBJECT_NAME", desc: false }], limit: 3 }]], "IMG"), {}],
  ["SQL を書く（WITH）が最後", () => chain("OBS", [["class", { paths: ["船舶 > 支援船"] }], ["code", { sql: "WITH p AS (SELECT * FROM 入力1 WHERE LENGTH_M > 100) SELECT OBS_ID FROM p" }]]), { OBS: 4 }],
];
const asks = async (sql: string) => {
  esri.asked = [];
  const client = esri.client();
  const names = referenced(sql, NAMES);
  const reading = await prepareReads(client, LIST.filter((t) => names.includes(t.name)).map((t) => [{ ...t }, null]), sql, { shape: wantsShape(sql) });
  const got = await readTables(client, reading, { limit: 100_000 });
  return { rows: runOn(got, sql).rows, read: Object.fromEntries(got.map((r) => [r.table.name, r.rows.length])) };
};
const whole = (sql: string) => runOn(reads[String(wantsShape(sql))], sql).rows;
const sorted = (rows: unknown[][]) => rows.map((r) => JSON.stringify(r)).sort();

describe("ArcGIS から読む行", () => {
  it.each(PLANS)("%s: 答えは表をすべて読んだときと同じで、読む行は少ない", async (_name, make, most) => {
    const f = make();
    const out = lastId(f);
    const sql = flowSql(f, tables, out);
    expect(problemsOf(f, tables).size).toBe(0);
    const got = await asks(sql);
    const want = whole(sql);
    expect(sorted(got.rows), sql).toEqual(sorted(want));
    expect(want.length).toBeGreaterThan(0);
    for (const [t, n] of Object.entries(most)) expect(got.read[t], `${t}\n${sql}`).toBeLessThanOrEqual(n);
    // 途中の件数・横に並べる値も
    for (const n of f.nodes) {
      if (n.kind !== "pivot") continue;
      const values = valuesTo(f, tables, n.id, 20);
      expect((await asks(values)).rows).toEqual(whole(values));
    }
    const steps = countSql(f, tables, out);
    expect(sorted((await asks(steps)).rows)).toEqual(sorted(whole(steps)));
  });
});

// ---- 棚・見立て・ファイル ------------------------------------------------------------------------------

describe("棚・見立て・ファイル", () => {
  it("どの部品も棚にあり、カードの 1 行がある", () => {
    expect([...SHELF].sort()).toEqual(Object.keys(KINDS).filter((k) => k !== "table").sort());
    const f = SHELF.reduce((g, kind) => addNode(g, kind, { x: 0, y: 0 }).flow, emptyFlow());
    for (const n of f.nodes) expect(summaryOf(context(f, tables), n), n.kind).not.toBe("");
  });
  it("行の日時の列: 撮像日時・開始が先、登録・更新は後", () => {
    expect(mainTime([at("CREATED_AT", "created"), at("X_TIME"), at("IMAGE_TIME", "imageTime")])).toBe("IMAGE_TIME");
    expect(mainTime([at("CREATED_AT"), at("X_TIME")])).toBe("X_TIME");
    expect(mainTime([at("UPDATED_AT", "updated")])).toBe("UPDATED_AT");
    expect(mainTime([col("A")])).toBe("");
  });
  it("右の線を引き直すと、新しい表にない列は外れる", () => {
    const f = chain("EVENT", [["time", { keys: [{ left: "EVENT_ID", right: "OBS_ID" }], columns: [{ name: "OBS_ID" }] }]], "OBS");
    const g = tidyJoin(addLink(addNode(f, "table", { x: 0, y: 0 }, { table: "IMG" }).flow, "table3", "time1", "right"), tables, "time1");
    expect(g.nodes.find((n) => n.id === "time1")).toMatchObject({ left: "START_AT", end: "END_AT", right: "", keys: [], columns: null });
    expect(guessPart(g, tables, "time1").nodes.find((n) => n.id === "time1")).toMatchObject({ how: "within", right: "ACQ_TIME" });
  });
  it("保存して開くと同じ図。足した部品のある図だけ版 2", () => {
    let f = PLANS.reduce((g, [, make]) => { for (const n of make().nodes) { const { id: _id, pos, kind, ...set } = n as FlowNode & Record<string, unknown>; g = addNode(g, kind as Kind, pos, set).flow; } return g; }, emptyFlow());
    f = { ...f, out: "code1" };
    const text = flowJson(f, "2026-12-28T00:00:00Z");
    const problems: string[] = [];
    expect(parseFlow(text, problems)).toEqual(f);
    expect(problems).toEqual([]);
    expect(JSON.parse(text).version).toBe(2);
    expect(JSON.parse(flowJson(chain("OBS", [["filter"]]), "")).version).toBe(1);
    // 形の違う設定は、はじめの設定に
    const bad = parseFlow(JSON.stringify({ format: "mikage-sql-flow", version: 2, nodes: SHELF.map((kind) => ({ id: kind, kind, pos: {} })), links: [] }));
    expect(bad.nodes).toHaveLength(SHELF.length);
    for (const n of bad.nodes) expect(summaryOf(context(bad, tables), n), n.kind).not.toBe("");
  });
});
