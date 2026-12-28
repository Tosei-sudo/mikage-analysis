// SQL の「組み立て」（src/sql/flow.ts）: 図 → SQL。できた SQL を SQLite で実行した答え・元の表まで届く条件・直すところ・図の変更・ファイル。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { type Column, Database, col, setSqlite } from "../../src/sql/engine";
import {
  type Flow, type Kind, type Rule, type TablesOf, KINDS, SHELF, addLink, addNode, columnsAt, context, countSql, emptyFlow, flowJson, flowSql, insertOn, linkProblem, namesOf, outOf, parseFlow,
  patchNode, problemsOf, q, removeNodes, ruleSql, summaryOf, tidyJoin,
} from "../../src/sql/flow";
import { esriText, planOf } from "../../src/sql/plan";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

const id = (name: string): Column => ({ ...col(name, "INTEGER"), oid: true });
const day = (name: string): Column => ({ ...col(name), date: true });
const OBS = [id("OBJECTID"), col("OBS_ID"), col("KIND"), col("PORT_ID"), day("IMAGE_TIME"), col("LENGTH_M", "REAL"), col("NOTE"), col("SHAPE")];
const PORT = [id("OBJECTID"), col("PORT_ID"), col("NAME"), col("NOTE"), col("SHAPE")];
const TABLES: Record<string, { title: string; columns: Column[] }> = { TBL_OBSERVATION: { title: "観測記録", columns: OBS }, TBL_PORT: { title: "港（面）", columns: PORT } };
const tables: TablesOf = (name) => TABLES[name] ?? null;
const box = (w: number, s: number, e: number, n: number) => `POLYGON ((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`;

function db(): Database {
  const d = new Database();
  d.add("TBL_OBSERVATION", OBS, [
    [1, "O-1", "船舶", "P-1", "2026-12-01 09:00:00", 100, "a", "POINT (139.65 35.45)"],
    [2, "O-2", "船舶（貨物）", "P-1", "2026-12-02 10:00:00", 200, "", "POINT (139.66 35.46)"],
    [3, "O-3", "航空機", "P-2", "2026-12-02 11:00:00", 60, null, "POINT (140.5 35.5)"],
    [4, "O-4", "船舶", "P-9", "2026-11-30 23:59:00", 150, "50%", "POINT (139.75 35.45)"],
  ]);
  d.add("TBL_PORT", PORT, [
    [1, "P-1", "横浜", "港の注記", box(139.6, 35.4, 139.7, 35.5)],
    [2, "P-2", "成田", null, box(140.3, 35.7, 140.4, 35.8)],
  ]);
  return d;
}
/** 部品を順に足し、前の部品につなぐ。 */
function chain(...parts: [Kind, Record<string, unknown>?][]): Flow {
  let f = emptyFlow();
  let before = "";
  for (const [kind, set] of parts) {
    const a = addNode(f, kind, { x: 0, y: 0 }, set);
    f = before ? addLink(a.flow, before, a.id, Object.keys(KINDS[kind].ports)[0]) : a.flow;
    before = a.id;
  }
  return f;
}
/** 2 つの表を、kind の左と右に。 */
function pair(kind: "join" | "near" | "union", set: Record<string, unknown> = {}): Flow {
  let f = addNode(emptyFlow(), "table", { x: 0, y: 0 }, { table: "TBL_OBSERVATION" }).flow;
  f = addNode(f, "table", { x: 0, y: 0 }, { table: "TBL_PORT" }).flow;
  f = addNode(f, kind, { x: 0, y: 0 }, set).flow;
  const ports = Object.keys(KINDS[kind].ports);
  return addLink(addLink(f, "table1", `${kind}1`, ports[0]), "table2", `${kind}1`, ports.at(-1)!);
}
const OBSERVATION: [Kind, Record<string, unknown>] = ["table", { table: "TBL_OBSERVATION" }];
const run = (f: Flow) => db().run(flowSql(f, tables), {});
const col1 = (f: Flow) => run(f).rows.map((r) => r[0]);
const ids = (f: Flow) => { const r = run(f); const i = r.columns.indexOf("OBS_ID"); return r.rows.map((x) => x[i]); };
const rule = (column: string, op: Rule["op"], value = "", value2?: string): Rule => ({ column, op, value, ...(value2 === undefined ? {} : { value2 }) });
const filter = (rules: Rule[], more: Record<string, unknown> = {}) => chain(OBSERVATION, ["filter", { rules, ...more }]);

describe("図 → SQL", () => {
  it("表だけ・部品 1 つ・WITH の列", () => {
    expect(flowSql(chain(OBSERVATION), tables)).toBe("SELECT *\nFROM TBL_OBSERVATION");
    expect(flowSql(filter([rule("KIND", "starts", "船舶")]), tables)).toBe("SELECT *\nFROM TBL_OBSERVATION\nWHERE KIND LIKE '船舶%'");
    expect(flowSql(chain(OBSERVATION, ["filter", { rules: [rule("KIND", "starts", "船舶")] }], ["group", { group: [{ column: "KIND", bin: "" }] }]), tables)).toBe(
      "WITH 絞り込み AS (\n  SELECT *\n  FROM TBL_OBSERVATION\n  WHERE KIND LIKE '船舶%'\n)\nSELECT KIND, COUNT(*) AS 件数\nFROM 絞り込み\nGROUP BY 1\nORDER BY 件数 DESC");
    expect(() => flowSql(emptyFlow(), tables)).toThrow("表をドラッグ");
  });

  it("条件: 比べ方ごと・範囲の終わりの日はその日いっぱい・数・いずれか・空・まだの条件は使わない", () => {
    expect(ids(filter([rule("KIND", "eq", "船舶")]))).toEqual(["O-1", "O-4"]);
    expect(ids(filter([rule("KIND", "ne", "船舶")]))).toEqual(["O-2", "O-3"]);
    expect(ids(filter([rule("KIND", "contains", "貨物")]))).toEqual(["O-2"]);
    expect(ids(filter([rule("KIND", "in", "航空機、船舶（貨物）")]))).toEqual(["O-2", "O-3"]);
    expect(ids(filter([rule("LENGTH_M", "ge", "150")]))).toEqual(["O-2", "O-4"]);
    expect(ids(filter([rule("LENGTH_M", "between", "60", "100")]))).toEqual(["O-1", "O-3"]);
    expect(ids(filter([rule("LENGTH_M", "in", "60、100")]))).toEqual(["O-1", "O-3"]);
    expect(ids(filter([rule("IMAGE_TIME", "between", "2026-12-01", "2026-12-02")]))).toEqual(["O-1", "O-2", "O-3"]);
    expect(ids(filter([rule("IMAGE_TIME", "le", "2026-11-30")]))).toEqual(["O-4"]);
    expect(ids(filter([rule("NOTE", "empty")]))).toEqual(["O-2", "O-3"]);
    expect(ids(filter([rule("NOTE", "filled")]))).toEqual(["O-1", "O-4"]);
    expect(ids(filter([rule("NOTE", "contains", "0%")]))).toEqual(["O-4"]);
    expect(ids(filter([rule("KIND", "eq", ""), rule("", "eq", "x")]))).toHaveLength(4);
    expect(ids(filter([rule("KIND", "eq", "航空機"), rule("LENGTH_M", "gt", "150")], { any: true }))).toEqual(["O-2", "O-3"]);
    expect(ids(filter([rule("KIND", "starts", "船舶")], { sql: "LENGTH_M < 150 OR OBS_ID = 'O-4' -- 注" }))).toEqual(["O-1", "O-4"]);
    expect(ruleSql(rule("KIND", "eq", "それ'は"), OBS)).toBe("KIND = 'それ''は'");
    expect(ruleSql(rule("KIND", "eq", ":種類"), OBS)).toBe("KIND = :種類");
    expect(ruleSql(rule("IMAGE_TIME", "recent", "30"), OBS)).toBe("IMAGE_TIME >= DATE(NOW(), '-30 days')");
  });

  it("列を選ぶ・計算する列・並べ替え・重複を除く", () => {
    const two = chain(OBSERVATION, ["columns", { columns: [{ name: "KIND", as: "種類" }, { name: "LENGTH_M" }] }], ["calc", { columns: [{ name: "半分", expr: "LENGTH_M / 2" }] }], ["sort", { keys: [{ column: "半分", desc: true }], limit: 2 }]);
    expect(run(two)).toMatchObject({ columns: ["種類", "LENGTH_M", "半分"], rows: [["船舶（貨物）", 200, 100], ["船舶", 150, 75]] });
    expect(ids(chain(OBSERVATION, ["distinct", { columns: ["PORT_ID"], order: "IMAGE_TIME", desc: true }], ["sort", { keys: [{ column: "OBS_ID", desc: false }], limit: 0 }]))).toEqual(["O-2", "O-3", "O-4"]);
    expect(run(chain(OBSERVATION, ["columns", { columns: [{ name: "PORT_ID" }] }], ["distinct"])).rows).toHaveLength(3);
  });

  it("集計: 時のまとめ方・いくつもの数", () => {
    const f = chain(OBSERVATION, ["group", { group: [{ column: "IMAGE_TIME", bin: "month" }], figures: [{ function: "count", column: "", name: "" }, { function: "max", column: "LENGTH_M", name: "最長" }] }]);
    expect(run(f)).toMatchObject({ columns: ["IMAGE_TIME（月ごと）", "件数", "最長"], rows: [["2026-11", 1, 150], ["2026-12", 3, 200]] });
    // まとめた列を、次の部品で使える
    const g = addNode(f, "filter", { x: 0, y: 0 }, { rules: [rule("件数", "gt", "1")] });
    expect(run(addLink(g.flow, "group1", g.id, "in")).rows).toEqual([["2026-12", 3, 200]]);
    expect(run(chain(OBSERVATION, ["group", {}])).rows).toEqual([[4]]);
  });

  it("結合: 左を残す・両方にある行だけ、右の列は左にないものだけ・重なる名前は部品の名前つき", () => {
    const keys = [{ left: "PORT_ID", right: "PORT_ID" }];
    const f = pair("join", { keys });
    const r = run(f);
    expect(r.columns).toEqual([...OBS.map((c) => c.name), "NAME"]);
    expect(r.rows.map((x) => x.at(-1))).toEqual(["横浜", "横浜", "成田", null]);
    expect(ids(patchNode(f, "join1", { type: "inner" }))).toEqual(["O-1", "O-2", "O-3"]);
    const g = patchNode(f, "join1", { columns: [{ name: "NAME", as: "港" }, { name: "NOTE" }] });
    expect(run(g).columns.slice(-2)).toEqual(["港", "港_NOTE"]);
    expect(columnsAt(context(g, tables), "join1").map((c) => c.name)).toEqual(run(g).columns);
  });

  it("縦につなぐ: 同じ名前の列どうし、ない列は空", () => {
    const r = run(pair("union"));
    expect(r.columns).toEqual([...OBS.map((c) => c.name), "NAME"]);
    expect(r.rows).toHaveLength(6);
    expect(r.rows[4]).toEqual([1, null, null, "P-1", null, null, "港の注記", box(139.6, 35.4, 139.7, 35.5), "横浜"]);
  });

  it("位置で結合: 重なる・近くすべて・最寄り、AOI で絞り込み", () => {
    const name = (f: Flow) => { const r = run(f); const at = r.columns.indexOf("NAME"); return r.rows.map((x) => x[at]); };
    expect(name(pair("near"))).toEqual(["横浜", "横浜", null, null]);
    const near = pair("near", { relation: "near", km: "40" });
    expect(run(near).columns.slice(-2)).toEqual(["NAME", "距離km"]);
    expect(name(near)).toEqual(["横浜", "横浜", "成田", "横浜"]);
    // どちらも 100 km 以内: 近くは両方、最寄りは 1 つ
    expect(name(pair("near", { relation: "near", km: "100" }))).toHaveLength(8);
    expect(name(pair("near", { relation: "nearest", km: "100" }))).toEqual(["横浜", "横浜", "成田", "横浜"]);
    expect(name(pair("near", { relation: "nearest", km: "1", type: "inner" }))).toEqual(["横浜", "横浜"]);
    expect(ids(chain(OBSERVATION, ["aoi", { items: [box(139.6, 35.4, 139.7, 35.5)] }]))).toEqual(["O-1", "O-2"]);
  });

  it("途中の部品までの SQL と、途中の件数", () => {
    const f = chain(OBSERVATION, ["filter", { rules: [rule("KIND", "starts", "船舶")] }], ["group", { group: [{ column: "PORT_ID", bin: "" }] }]);
    expect(col1({ ...f, out: "filter1" })).toHaveLength(3);
    expect(db().run(countSql(f, tables), {}).rows).toEqual([["filter1", 3], ["group1", 2]]);
    expect(countSql(chain(OBSERVATION), tables)).toBe("");
    // 直すところのある部品と、その先は数えない（ほかは数える）
    const bad = chain(OBSERVATION, ["filter", { rules: [rule("KIND", "starts", "船舶")] }], ["calc", { columns: [{ name: "", expr: "1" }] }], ["group", { group: [{ column: "PORT_ID", bin: "" }] }]);
    expect(problemsOf(bad, tables).has("calc1")).toBe(true);
    expect(db().run(countSql(bad, tables), {}).rows).toEqual([["filter1", 3]]);
    expect(countSql({ ...bad, links: bad.links.slice(1) }, tables)).toBe("");
  });

  it("条件と使う列は、元の表まで届く", () => {
    const f = chain(OBSERVATION, ["columns", { columns: [{ name: "KIND", as: "種類" }, { name: "LENGTH_M" }, { name: "PORT_ID" }] }], ["filter", { rules: [rule("種類", "eq", "船舶"), rule("LENGTH_M", "gt", "120")] }],
      ["group", { group: [{ column: "PORT_ID", bin: "" }] }]);
    const plan = planOf(flowSql(f, tables), {}, new Map([["tbl_observation", ["TBL_OBSERVATION", null]]]))!;
    const types = new Map<string, [string, string]>([["kind", ["KIND", "esriFieldTypeString"]], ["length_m", ["LENGTH_M", "esriFieldTypeDouble"]]]);
    expect([...plan.parts.values()].flat().map((p) => esriText(p, types)[0]).sort()).toEqual(["KIND = '船舶'", "LENGTH_M > 120"]);
  });
});

describe("直すところ", () => {
  const why = (f: Flow, id: string) => problemsOf(f, tables).get(id);
  it("つなぐ所・列・名前・位置の足りないもの", () => {
    expect(problemsOf(chain(OBSERVATION, ["filter"], ["group"]), tables).size).toBe(0);
    const alone = (kind: Kind, set = {}) => addNode(emptyFlow(), kind, { x: 0, y: 0 }, set).flow;
    expect(why(alone("filter"), "filter1")).toBe("入力の線をつなぐ");
    expect(why(alone("join"), "join1")).toBe("左の口に線をつなぐ");
    expect(why(alone("table", { table: "TBL_NONE" }), "table1")).toBe("表 TBL_NONE が設定ファイルにない");
    expect(why(pair("join"), "join1")).toBe("つなぐ列を選択");
    expect(why(chain(OBSERVATION, ["union"]), "union1")).toBe("2 つ以上の線をつなぐ");
    expect(why(filter([rule("NAME", "eq", "x")]), "filter1")).toBe("列 NAME が入力にない");
    expect(why(chain(OBSERVATION, ["columns", { columns: [] }]), "columns1")).toBe("残す列を選択");
    expect(why(chain(OBSERVATION, ["columns", { columns: [{ name: "KIND" }, { name: "NOTE", as: "kind" }] }]), "columns1")).toContain("列の名前 kind が重なる");
    expect(why(chain(OBSERVATION, ["calc", { columns: [{ name: "KIND", expr: "1" }] }]), "calc1")).toContain("列の名前 KIND が重なる");
    expect(why(chain(OBSERVATION, ["calc", { columns: [{ name: "", expr: "1" }] }]), "calc1")).toBe("計算する列の名前を入力");
    expect(why(chain(OBSERVATION, ["columns", { columns: [{ name: "KIND" }] }], ["aoi", { items: ["x"] }]), "aoi1")).toBe("入力に位置（SHAPE）の列がない");
    expect(why(pair("near", { relation: "near", km: "" }), "near1")).toContain("0 より大きい数");
    expect(why(chain(OBSERVATION, ["group", { figures: [{ function: "avg", column: "", name: "" }] }]), "group1")).toBe("「平均」の列を選択");
    expect(() => flowSql(pair("join"), tables)).toThrow("結合: つなぐ列を選択");
  });
  it("結果につながらない部品の直すところは、実行を止めない", () => {
    const f = addNode(chain(OBSERVATION, ["filter"]), "table", { x: 0, y: 0 }, { table: "TBL_NONE" }).flow;
    expect(outOf(f)).toBe("filter1");
    expect(flowSql(f, tables)).toBe("SELECT *\nFROM TBL_OBSERVATION");
  });
});

describe("図の変更", () => {
  it("棚の部品はすべて置ける。名前は重ならない", () => {
    let f = chain(OBSERVATION, OBSERVATION);
    for (const kind of [...SHELF, ...SHELF]) f = addNode(f, kind, { x: 1.4, y: 2.6 }).flow;
    expect(f.nodes.at(-1)!.pos).toEqual({ x: 1, y: 3 });
    const names = [...namesOf(f, tables).values()];
    expect(new Set(names).size).toBe(names.length);
    expect(names.slice(0, 3)).toEqual(["観測記録", "観測記録2", "絞り込み"]);
    const c = context(f, tables);
    for (const n of f.nodes) expect(summaryOf(c, n)).not.toBe("");
    expect(q("観測 記録")).toBe('"観測 記録"');
    expect(q("order")).toBe('"order"');
  });
  it("線: 輪・自分・ない口は引けない。1 本の口は置き替え、縦につなぐは何本でも", () => {
    const f = chain(OBSERVATION, ["filter"], ["sort"]);
    expect(linkProblem(f, "sort1", "filter1", "in")).toBe("線が輪になる");
    expect(linkProblem(f, "sort1", "sort1", "in")).toBe("同じ部品にはつなげない");
    expect(linkProblem(f, "filter1", "table1", "in")).toBe("その口はない");
    expect(linkProblem(f, "table1", "sort1", "in")).toBe("");
    expect(addLink(f, "table1", "sort1", "in").links).toEqual([{ from: "table1", to: "filter1", port: "in" }, { from: "table1", to: "sort1", port: "in" }]);
    expect(pair("union").links).toHaveLength(2);
  });
  it("線の間に入れる・消すとつなぎ直す", () => {
    const f = chain(OBSERVATION, ["filter"]);
    const g = insertOn(addNode(f, "calc", { x: 0, y: 0 }).flow, f.links[0], "calc1");
    expect(g.links).toEqual([{ from: "table1", to: "calc1", port: "in" }, { from: "calc1", to: "filter1", port: "in" }]);
    expect(removeNodes({ ...g, out: "calc1" }, new Set(["calc1"]))).toMatchObject({ links: f.links, out: null });
    // 結合を消すと、左だけつなぐ
    const j = pair("join");
    const k = addNode(j, "sort", { x: 0, y: 0 });
    expect(removeNodes(addLink(k.flow, "join1", "sort1", "in"), new Set(["join1"])).links).toEqual([{ from: "table1", to: "sort1", port: "in" }]);
  });
});

describe("結合の線の引き直し", () => {
  it("新しい入力にない、つなぐ列・付ける列は外す", () => {
    const keys = [{ left: "PORT_ID", right: "PORT_ID" }];
    const f = pair("join", { keys, columns: [{ name: "NAME" }] });
    expect(tidyJoin(f, tables, "join1")).toEqual(f);
    const g = addLink(f, "table1", "join1", "right");
    expect(problemsOf(g, tables).get("join1")).toBe("付ける列 NAME が右にない");
    expect(tidyJoin(g, tables, "join1").nodes.at(-1)).toMatchObject({ keys, columns: null });
    const h = patchNode(g, "join1", { keys: [{ left: "PORT_ID", right: "NAME" }], columns: [{ name: "NAME" }, { name: "KIND" }] });
    expect(tidyJoin(h, tables, "join1").nodes.at(-1)).toMatchObject({ keys: [], columns: [{ name: "KIND" }] });
    // 付ける列を「なし」にしたものは、そのまま
    expect(tidyJoin(patchNode(g, "join1", { columns: [] }), tables, "join1").nodes.at(-1)).toMatchObject({ columns: [] });
  });
});

describe("ファイル", () => {
  it("保存して開くと同じ図", () => {
    let f = pair("join", { keys: [{ left: "PORT_ID", right: "PORT_ID" }], columns: [{ name: "NAME", as: "港" }], label: "港を付ける" });
    for (const [kind, set] of [["filter", { any: true, rules: [rule("KIND", "between", "a", "b")], sql: "1 = 1" }], ["group", { group: [{ column: "IMAGE_TIME", bin: "month" }] }], ["columns", { columns: null }], ["aoi", { items: ["NA-1"], km: "3" }],
      ["calc", {}], ["sort", { keys: [{ column: "港", desc: true }], limit: 5 }], ["distinct", { columns: ["港"], order: "港", desc: false }], ["near", { relation: "nearest", type: "inner" }], ["union", {}]] as [Kind, Record<string, unknown>][]) f = addNode(f, kind, { x: 10, y: 20 }, set).flow;
    f = { ...f, out: "join1" };
    const problems: string[] = [];
    expect(parseFlow(flowJson(f, "2026-12-27T00:00:00Z"), problems)).toEqual(f);
    expect(problems).toEqual([]);
  });
  it("ほかのファイル・新しい版は断り、読めない部品と線は落として知らせる", () => {
    expect(() => parseFlow("{")).toThrow("JSON として読み込み不可");
    expect(() => parseFlow('{"format": "mikage-analysis-note", "version": 1}')).toThrow("組み立てた図以外のファイル");
    expect(() => parseFlow('{"format": "mikage-sql-flow", "version": 99}')).toThrow("新しい版の図");
    const problems: string[] = [];
    const f = parseFlow(JSON.stringify({
      format: "mikage-sql-flow", version: 1, out: "z",
      nodes: [{ id: "a", kind: "table", table: "TBL_PORT", pos: { x: 1, y: "2" } }, { id: "a", kind: "filter" }, { id: "b", kind: "toString" }, { id: "c", kind: "filter", rules: [{ column: "NAME", op: "変", value: 3 }], any: "yes" }, 5],
      links: [{ from: "a", to: "c", port: "in" }, { from: "c", to: "a", port: "in" }, { from: "c", to: "c", port: "in" }],
    }), problems);
    expect(problems).toEqual(["読めない部品 3 個を除外", "つなげない線 2 本を除外"]);
    expect(f).toEqual({ nodes: [{ id: "a", kind: "table", table: "TBL_PORT", pos: { x: 1, y: 0 } }, { id: "c", kind: "filter", any: false, sql: "", pos: { x: 0, y: 0 }, rules: [{ column: "NAME", op: "eq", value: "" }] }], links: [{ from: "a", to: "c", port: "in" }], out: null });
  });
});
