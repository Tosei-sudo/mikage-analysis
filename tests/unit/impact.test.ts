// 影響範囲の確認（dash/impact.ts）: 表・列・共通の指標を変えると、どのダッシュボードのどこが、どうなるか。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import SCHEMA from "../../src/schema/mikage-schema.json";
import { setSqlite } from "../../src/sql/engine";
import { type Board, type Change, type Hit, type ImpactTable, ImpactCheck, commentOf, impactOf, rowsOf, totals } from "../../src/dash/impact";
import { CARD_TABLES, INPUT_TABLES, KIND_TABLES, TREE_TABLES, VIEW_TABLES, partsUsing, sourcesOfView, viewNamed, viewsUsing } from "../../src/dash/impact-parts";
import { INPUT_PARTS } from "../../src/dash/inputs";
import { MASTER_CARDS } from "../../src/dash/master-cards";
import { type Layout, type Panel, layoutValue, newLayout, parseLayout } from "../../src/dash/model";
import { Resolver, chart, count, panel } from "../../src/dash/templates";
import { ALL_TEMPLATES } from "../../src/dash/templates-book";
import { VIEW_PARTS } from "../../src/dash/views";

type Fields = { title: string; geometry: string | null; fields: { name: string; role?: string | null }[] };
const DEF = SCHEMA.tables as unknown as Record<string, Fields>;
const tables: ImpactTable[] = [
  ...Object.entries(DEF).map(([kind, d]) => ({
    name: kind, kind, title: d.title, roles: Object.fromEntries(d.fields.filter((f) => f.role).map((f) => [f.role!, f.name])),
    columns: ["OBJECTID", ...d.fields.map((f) => f.name), ...(d.geometry ? ["SHAPE"] : [])].map((name) => ({ name, type: "TEXT" as const })),
  })),
  { name: "VW_PLAN_SHOT", kind: "", title: "撮像の範囲（ビュー）", roles: {}, columns: [{ name: "SHOT_ID", type: "TEXT" }], from: ["TBL_REQUEST_SHOT", "TBL_REQUEST_HISTORY"] },
];
const HISTORY = "TBL_REQUEST_HISTORY";

const board = (title: string, patch: Partial<Layout>, more: Partial<Board> = {}): Board => ({ id: title, title, owner: "tanaka", mine: false, layout: parseLayout(layoutValue({ ...newLayout(), ...patch })), ...more });
const data = (name: string, text: string, more = {}) => ({ name, lang: "sql" as const, text, key: "", ...more });
const p = (id: string, kind: Panel["kind"], title: string, patch: Partial<Panel> = {}) => panel(id, kind, title, [0, 0], patch);
const column = (column: string, how: "gone" | "meaning" = "gone", table = HISTORY): Change => ({ kind: "column", table, column, how });

function hitsOf(b: Board, change: Change): Hit[] {
  const c = new ImpactCheck(tables, change);
  try {
    return c.one(b)?.hits ?? [];
  } finally {
    c.close();
  }
}
const brief = (hits: Hit[]) => hits.map((h) => `${h.effect} ${h.at}: ${h.panels.join()}`);

beforeAll(async () => setSqlite(await sqlite3InitModule()));

describe("列を消す・名前を変える", () => {
  it("データの SQL に列があれば、そのデータを使うパネルがすべて止まる", () => {
    const b = board("依頼", {
      data: [data("依頼", `SELECT RUN_ID, CAPTURED AS 結果 FROM ${HISTORY}`)],
      panels: [p("a", "number", "件数", { data: "依頼", build: count() }), p("b", "table", "一覧", { data: "依頼", text: "SELECT * FROM 依頼" })],
    });
    expect(brief(hitsOf(b, column("CAPTURED")))).toEqual(["data データ「依頼」の SQL: a,b"]);
    expect(hitsOf(b, column("CAPTURED"))[0].why).toBe("該当する列なし: CAPTURED");
    expect(hitsOf(b, column("REQ_NAME"))).toEqual([]);
  });

  it("SELECT * のデータは、その列を使うパネルだけ止まり、表は列が消えるだけ", () => {
    const b = board("依頼", {
      data: [data("依頼", `SELECT * FROM ${HISTORY}`)],
      panels: [
        p("n", "number", "件数", { data: "依頼", build: count() }),
        p("g", "chart", "結果ごと", { data: "依頼", build: count({ group: "CAPTURED" }) }),
        p("s", "selector", "結果で絞る", { data: "依頼", selector: { mode: "list", column: "CAPTURED", param: "", param2: "", style: "checks", multiple: true, values: [], initial: null } }),
        p("t", "table", "一覧", { data: "依頼", text: "SELECT * FROM 依頼" }),
        p("c", "table", "色つき", { data: "依頼", text: "SELECT * FROM 依頼", rules: [{ column: "CAPTURED", op: "=", value: "1", color: "red", background: "" }] }),
        p("x", "chart", "自分の問い", { text: `SELECT CAPTURED, COUNT(*) AS N FROM ${HISTORY} GROUP BY 1`, chart: chart("bar") }),
      ],
    });
    expect(brief(hitsOf(b, column("CAPTURED")))).toEqual(["error データ「依頼」: g,s,c", "error パネルの SQL: x", "less 表をそのまま（SELECT *）: t"]);
  });

  it("ほかの表の同じ名前の列は挙げない", () => {
    const b = board("画像", { data: [data("画像", "SELECT SENSOR FROM TBL_IMAGE_CATALOG")], panels: [p("a", "number", "件数", { data: "画像", build: count() })] });
    expect(DEF.TBL_SENSOR_MODE.fields.some((f) => f.name === "SENSOR")).toBe(true);
    expect(hitsOf(b, column("SENSOR", "gone", "TBL_SENSOR_MODE"))).toEqual([]);
    expect(brief(hitsOf(b, column("SENSOR", "gone", "TBL_IMAGE_CATALOG")))).toEqual(["data データ「画像」の SQL: a"]);
  });

  it("SQL の外: 期間の日時・ID・つなぐ列・計算する列・指標・知らせ・重ねたレイヤー", () => {
    const b = board("いろいろ", {
      data: [
        data("履歴", `SELECT * FROM ${HISTORY}`, { key: "RUN_ID", time: "RUN_DATE", calc: [{ name: "日数", kind: "diff", from: "RUN_DATE", to: "CAPTURED", by: "", unit: "day" }] }),
        data("依頼", "SELECT REQ_ID, REQ_NAME, SHAPE FROM TBL_IMAGING_REQUEST"),
      ],
      links: [{ from: "履歴", fromColumn: "REQ_ID", to: "依頼", toColumn: "REQ_ID" }],
      metrics: [{ name: "撮像率", data: "履歴", expr: "SUM(CAPTURED = 1) * 100.0 / COUNT(*)", unit: "%", digits: 0, note: "" }],
      panels: [
        p("m", "number", "撮像率", { data: "履歴", build: count({ metric: "撮像率" }) }),
        p("d", "number", "日数", { data: "履歴", build: count({ measure: "avg", of: "日数" }) }),
        p("map", "map", "地図", { data: "依頼", text: "SELECT * FROM 依頼", layers: [{ id: "l", title: "結果", data: "履歴", lang: "sql", text: "SELECT CAPTURED FROM 履歴", map: [], link: "highlight" }] }),
      ],
      alerts: [{ id: "k", panel: "m", on: "value", column: "", op: "<", value: 50, level: "warn", text: "" }],
    });
    expect(brief(hitsOf(b, column("CAPTURED")))).toEqual([
      "error データ「履歴」: d,map", "error 指標「撮像率」: m", "error データ「履歴」の計算する列「日数」: ",
    ]);
    expect(brief(hitsOf(b, column("REQ_ID")))).toEqual(["error 結合する列「履歴」と「依頼」: "]);
    expect(brief(hitsOf(b, column("RUN_ID")))).toEqual(["maybe データ「履歴」の ID の列: "]);
    // 地図に重ねたレイヤーも、その地図のパネルとして
    expect(brief(hitsOf(b, column("RUN_DATE")))).toEqual(["error データ「履歴」: d", "error データ「履歴」の計算する列「日数」: ", "value データ「履歴」の期間の日時: m,d,map"]);
  });

  it("表ごと消す", () => {
    const b = board("依頼", { data: [data("依頼", `SELECT RUN_ID FROM ${HISTORY}`)], panels: [p("a", "number", "件数", { data: "依頼", build: count() })] });
    expect(brief(hitsOf(b, { kind: "table", table: HISTORY }))).toEqual(["data データ「依頼」の SQL: a"]);
    expect(hitsOf(b, { kind: "table", table: "TBL_IMAGE_CATALOG" })).toEqual([]);
  });
});

describe("列までは分からないもの", () => {
  it("ビュー・SPARQL・MIKAGE の部品・式は「要確認」", () => {
    const b = board("ほか", {
      data: [data("範囲", "SELECT * FROM VW_PLAN_SHOT"), { ...data("つながり", "SELECT ?x WHERE { ?x a 種類:撮像依頼の出力履歴 }"), lang: "sparql" as const }, data("履歴", `SELECT * FROM ${HISTORY}`)],
      panels: [
        p("v", "number", "範囲", { data: "範囲", build: count() }),
        p("r", "table", "つながり", { data: "つながり", text: "SELECT * FROM つながり" }),
        p("q", "input", "年間", { input: { part: "quota" } }),
        p("j", "number", "式つき", { data: "履歴", build: count(), script: "function style(row) { return row.CAPTURED ? {} : { color: 'red' } }" }),
      ],
    });
    const got = brief(hitsOf(b, column("SHOT_ID")));
    expect(got).toContain("maybe ビュー VW_PLAN_SHOT: v");
    expect(got).toContain("maybe MIKAGE の部品「年間撮像上限」: q");
    expect(got.some((x) => x.startsWith("maybe データ「つながり」の SPARQL: r"))).toBe(DEF[HISTORY].fields.length > 0 && got.some((x) => x.includes("SPARQL")));
    expect(brief(hitsOf(b, column("CAPTURED")))).toContain("maybe 式（JavaScript）: j");
  });

  it("前から動かない SQL は、使っていそうなら「要確認」", () => {
    const b = board("古い", { data: [data("依頼", `SELECT CAPTURED, NOT_THERE FROM ${HISTORY}`)], panels: [p("a", "number", "件数", { data: "依頼", build: count() })] });
    expect(brief(hitsOf(b, column("CAPTURED")))).toEqual(["maybe データ「依頼」の SQL: a"]);
    expect(hitsOf(b, column("REQ_NAME"))).toEqual([]);
  });

  it("部品の表は、部品の一覧とそろい、表の定義にある", () => {
    expect(Object.keys(INPUT_TABLES).sort()).toEqual(INPUT_PARTS.map((x) => x.id).sort());
    expect(Object.keys(VIEW_TABLES).sort()).toEqual(VIEW_PARTS.map((x) => x.id).sort());
    expect(Object.keys(CARD_TABLES).sort()).toEqual(MASTER_CARDS.map((x) => x.id).sort());
    for (const x of MASTER_CARDS) expect(CARD_TABLES[x.id]).toContain(x.table);
    for (const list of [INPUT_TABLES, VIEW_TABLES, CARD_TABLES, KIND_TABLES, TREE_TABLES as Record<string, string[]>]) for (const [k, ts] of Object.entries(list)) for (const t of ts) expect(DEF[t], `${k}: ${t}`).toBeTruthy();
    // 対象の表も入っている
    for (const x of [...INPUT_PARTS, ...VIEW_PARTS]) if (x.target) expect((INPUT_TABLES[x.id] ?? VIEW_TABLES[x.id]), x.id).toContain(x.target.kind);
  });
});

describe("ほかに使っているもの", () => {
  it("ビューはもとの表までたどり、部品は名前で", () => {
    expect(sourcesOfView("VW_PLAN_QUOTA_USAGE").sort()).toEqual(["TBL_IMAGING_QUOTA", "TBL_REQUEST_HISTORY", "TBL_REQUEST_SHOT", "VW_PLAN_SHOT"]);
    expect(viewsUsing(HISTORY)).toEqual(expect.arrayContaining(["VW_PLAN_HISTORY", "VW_PLAN_SHOT", "VW_PLAN_QUOTA_USAGE"]));
    expect(viewsUsing("TBL_IMAGE_CATALOG")).toEqual([]);
    expect(["MIKAGE.VW_OBS_PART", "vw_plan_shot_2", "撮像の範囲"].map((n) => viewNamed([n]))).toEqual(["VW_OBS_PART", "VW_PLAN_SHOT", ""]);
    expect(partsUsing(HISTORY)).toEqual(expect.arrayContaining(["年間撮像上限", "撮像計画ファイル出力"]));
    expect(partsUsing("TBL_AREA_CATEGORY")).toEqual(["共有の関心地域", "基礎情報で選択する条件"]);
  });
});

describe("値や意味を変える・指標を変える", () => {
  it("そのまま渡す列は、その列を使うパネルだけ。条件・計算に使うデータはすべて", () => {
    const panels = [
      p("n", "number", "件数", { data: "依頼", build: count() }),
      p("g", "chart", "結果ごと", { data: "依頼", build: count({ group: "結果" }) }),
      p("t", "table", "一覧", { data: "依頼", text: "SELECT * FROM 依頼" }),
    ];
    const plain = board("そのまま", { data: [data("依頼", `SELECT RUN_ID, CAPTURED AS 結果 FROM ${HISTORY}`)], panels });
    expect(brief(hitsOf(plain, column("CAPTURED", "meaning")))).toEqual(["value データ「依頼」: g,t"]);
    const where = board("条件", { data: [data("依頼", `SELECT RUN_ID, CAPTURED AS 結果 FROM ${HISTORY} WHERE CAPTURED = 1`)], panels });
    expect(brief(hitsOf(where, column("CAPTURED", "meaning")))).toEqual(["value データ「依頼」: n,g,t"]);
    const all = board("すべての列", { data: [data("依頼", `SELECT * FROM ${HISTORY}`)], panels: [panels[0], p("c", "chart", "結果ごと", { data: "依頼", build: count({ group: "CAPTURED" }) })] });
    expect(brief(hitsOf(all, column("CAPTURED", "meaning")))).toEqual(["value データ「依頼」: c"]);
    expect(hitsOf(plain, column("REQ_NAME", "meaning"))).toEqual([]);
  });

  it("共通の指標は、控えの shared.id で見分け、指標の式の中で使うものも挙げる", () => {
    const b = board("撮像率", {
      data: [data("依頼", `SELECT * FROM ${HISTORY}`)],
      metrics: [
        { name: "撮像済み", data: "依頼", expr: "SUM(CAPTURED = 1)", unit: "件", digits: 0, note: "" },
        { name: "撮像率", data: "依頼", expr: "指標(撮像済み) * 100.0 / COUNT(*)", unit: "%", digits: 0, note: "" },
      ],
      panels: [p("a", "number", "撮像率", { data: "依頼", build: count({ metric: "撮像率" }) }), p("b", "number", "件数", { data: "依頼", build: count() })],
    });
    Object.assign(b.layout.metrics![0], { shared: { id: "DM-1" } });
    Object.assign(b.layout.data[0], { shared: { id: "DM-2" } });
    expect(brief(hitsOf(b, { kind: "metric", id: "DM-1" }))).toEqual(["value 共通の指標「撮像済み」: a"]);
    expect(brief(hitsOf(b, { kind: "metric", id: "DM-2" }))).toEqual(["value 共通のデータ「依頼」: a,b"]);
    expect(hitsOf(b, { kind: "metric", id: "DM-3" })).toEqual([]);
  });
});

describe("今すでに動かないもの", () => {
  it("なくなった列・表・つなぐ列・ID を挙げ、列の分からない表は「要確認」", () => {
    const b = board("古い", {
      data: [data("依頼", `SELECT NOT_THERE FROM ${HISTORY}`), data("画像", "SELECT IMAGE_ID FROM TBL_IMAGE_CATALOG", { key: "OLD_ID" }), data("観測", "SELECT OBS_ID FROM TBL_OBSERVATION")],
      links: [{ from: "画像", fromColumn: "IMAGE_ID", to: "観測", toColumn: "IMAGE_ID" }],
      panels: [p("a", "number", "件数", { data: "依頼", build: count() }), p("b", "chart", "センサー", { data: "画像", build: count({ group: "SENSOR" }) }), p("c", "table", "なし", { text: "SELECT * FROM TBL_GONE" })],
    });
    expect(brief(hitsOf(b, { kind: "now" }))).toEqual([
      "data データ「依頼」の SQL: a", "error データ「画像」のパネル: b", "error パネルの SQL: c", "error 結合する列「画像」と「観測」: ", "maybe データ「画像」の ID の列: ",
    ]);
    const map = board("Web マップ", { webMaps: [{ url: `https://example.com/sharing/rest/content/items/${"0".repeat(32)}`, title: "地図" }], panels: [p("a", "table", "層", { text: "SELECT * FROM WM_道路" })] });
    expect(hitsOf(map, { kind: "now" })).toEqual([{ at: "パネルの SQL", effect: "maybe", panels: ["a"], why: "Web マップの表を使用しているため確認不可" }]);
    const c = new ImpactCheck(tables.map((t) => (t.name === HISTORY ? { ...t, columns: [] } : t)), { kind: "now" });
    expect(c.one(b)!.hits.find((h) => h.at.startsWith("データ「依頼」"))).toMatchObject({ effect: "maybe", why: `${HISTORY} の列を読み込めないため確認不可` });
    c.close();
  });
});

describe("テンプレートで", () => {
  const r = new Resolver(tables.filter((t) => t.kind).map((t) => ({ name: t.name, kind: t.kind, roles: {}, columns: t.columns })));
  const boards = ALL_TEMPLATES.map((t): Board => {
    const m = t.make(r);
    return board(t.title, { data: m.data, links: m.links, panels: m.panels, period: m.period, ...(m.metrics ? { metrics: m.metrics } : {}) });
  });

  it("今の表では、すべて動く", async () => {
    expect((await impactOf({ kind: "now" }, boards, tables))!.map((b) => [b.board.title, brief(b.hits)])).toEqual([]);
  });

  it("撮像結果の列を消す: データごと止まるものが先で、数がまとめと合う", async () => {
    const got = (await impactOf(column("CAPTURED"), boards, tables))!;
    const stopped = got.filter((b) => b.worst === "data").map((b) => b.board.title);
    expect(stopped).toEqual(expect.arrayContaining(["今日・明日の撮像予定", "撮像依頼の状況", "年間撮像上限"]));
    expect(got.slice(0, stopped.length).every((b) => b.worst === "data")).toBe(true);
    const rate = got.find((b) => b.board.title === "撮像率")!;
    expect(rate.worst).toBe("error");
    expect(rate.stopped.length).toBe(7);
    const t = totals(got);
    expect(t.boards + t.maybe).toBe(got.length);
    expect(t.stopped).toBeLessThanOrEqual(t.panels);
  });

  it("一覧の行: 自分だけのものは作成者ごとに 1 行。コメントには影響を受けるところが付く", async () => {
    const all = [...boards, ...boards.map((b) => ({ ...b, id: `${b.id}-2`, title: "", owner: "kato", hidden: true }))];
    const got = (await impactOf(column("CAPTURED"), all, tables))!;
    const rows = rowsOf(got, (x) => x.title);
    expect(rows.filter((x) => !x.board)).toEqual([{ board: null, count: got.length / 2, owner: "kato", at: "", why: "", panels: [], n: got.filter((b) => b.board.hidden).reduce((a, b) => a + b.panels.length, 0), effect: "data" }]);
    const rate = got.find((b) => b.board.title === "撮像率")!;
    const text = commentOf("列を変えます。", rate, (x) => x.title);
    expect(text).toMatch(/^列を変えます。\n\n影響を受ける箇所\n・データ「採用した依頼」: エラー（/);
    const short = commentOf("列を変えます。", { ...rate, hits: Array.from({ length: 30 }, (_, i) => ({ ...rate.hits[0], at: `ところ ${i}` })) }, (x) => x.title, 300);
    expect(short.length).toBeLessThanOrEqual(300);
    expect(short).toMatch(/・ほか \d+ か所$/);
  });

  it("取り消すと null", async () => {
    expect(await impactOf(column("CAPTURED"), Array.from({ length: 40 }, () => boards).flat(), tables, { cancelled: () => true })).toBeNull();
  });
});
