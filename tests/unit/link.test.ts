// ダッシュボードの連動: 選択 → データの条件、つなぐ列、データの置き場、データから作るパネル、グラフの option。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { setSqlite } from "../../src/sql/engine";
import { type DataLink, type Selection, classColumns, condsFor, dimsOf, guessKey, guessLinkColumns, isDataName, labelOf, literal, matching, tuplesOf, viewSql, whereOf } from "../../src/dash/link";
import { DataStore, typesOf, uniqueColumns } from "../../src/dash/data";
import { buildChart, buildSql, layoutValue, measureName, newLayout, parseLayout } from "../../src/dash/model";
import { build, type ChartSpec } from "../../src/ui/sql/chart-model";
import { chartOption, type Palette } from "../../src/ui/sql/chart-option";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

const sel = (panel: string, data: string, dims: string[], tuples: unknown[][]): Selection =>
  ({ panel, data, dims, tuples: tuples as Selection["tuples"], where: whereOf(dims, tuples as Selection["tuples"]), label: "" });

describe("選択 → データの条件", () => {
  it("値の書き方", () => {
    expect(literal(null)).toBe("NULL");
    expect(literal(3)).toBe("3");
    expect(literal(Number.NaN)).toBe("NULL");
    expect(literal("O'Neil")).toBe("'O''Neil'");
    expect(literal(new Uint8Array([1, 255]))).toBe("X'01ff'");
  });

  it("列が 1 つなら = か IN、空は IS NULL", () => {
    expect(whereOf(["種類"], [["貨物船"]])).toBe(`"種類" = '貨物船'`);
    expect(whereOf(["種類"], [["貨物船"], ["漁船"], ["貨物船"]])).toBe(`"種類" IN ('貨物船', '漁船')`);
    expect(whereOf(["種類"], [["貨物船"], [null]])).toBe(`("種類" = '貨物船' OR "種類" IS NULL)`);
    expect(whereOf([], [["x"]])).toBe("0");
    expect(whereOf(["種類"], [])).toBe("0");
  });

  it("列が 2 つ以上なら組ごとの AND を OR で", () => {
    expect(whereOf(["種類", "活動"], [["貨物船", "航行"], ["漁船", "停泊"]])).toBe(`("種類" = '貨物船' AND "活動" = '航行') OR ("種類" = '漁船' AND "活動" = '停泊')`);
  });

  it("日・月・年の値は、その日・月・年の記録（日時の頭が同じで、続きが区切り）", () => {
    const w = whereOf(["撮像日時"], [["2026-11-03"], ["2026-11-04"]]);
    expect(w).toContain(`substr("撮像日時", 1, 10) IN ('2026-11-03', '2026-11-04')`);
    expect(w).toContain(`substr("撮像日時", 11, 1) IN ('-', ' ', 'T', ':')`);
    expect(whereOf(["月"], [["2026-11"]])).toContain(`substr("月", 1, 7) = '2026-11'`);
  });

  it("行を見分ける列: ID の列が結果にあればそれだけ、なければデータにもある列", () => {
    expect(dimsOf(["OBJECTID", "種類"], ["OBJECTID", "種類", "活動"], "OBJECTID")).toEqual(["OBJECTID"]);
    expect(dimsOf(["種類", "件数"], ["OBJECTID", "種類", "活動"], "OBJECTID")).toEqual(["種類"]);
    expect(dimsOf(["日", "件数"], ["OBJECTID", "撮像日時"], "OBJECTID")).toEqual([]);
    // 形状の WKT では見分けない（ほかに列がなければ使う）
    expect(dimsOf(["SHAPE", "種類"], ["SHAPE", "種類"], "")).toEqual(["種類"]);
    expect(dimsOf(["SHAPE"], ["SHAPE", "種類"], "")).toEqual(["SHAPE"]);
  });

  it("同じ名前の列（SELECT *, SHAPE など）: 同じ値なら落とし、違えば名前_2 に", () => {
    expect(uniqueColumns({ columns: ["ID", "SHAPE", "shape"], rows: [[1, "POINT (1 2)", "POINT (1 2)"]], cut: false })).toEqual({ columns: ["ID", "SHAPE"], rows: [[1, "POINT (1 2)"]], cut: false });
    expect(uniqueColumns({ columns: ["ID", "名前", "ID"], rows: [[1, "a", 2]], cut: false }).columns).toEqual(["ID", "名前", "ID_2"]);
    const t = { columns: ["A", "B"], rows: [[1, 2]], cut: false };
    expect(uniqueColumns(t)).toBe(t);
  });

  it("選んだ行の値は重ねない。印を付ける行は値の組で探す", () => {
    const cols = ["種類", "件数"];
    const rows = [["貨物船", 3], ["漁船", 2], ["貨物船", 1]];
    expect(tuplesOf(cols, rows, [0, 2, 1, 9], ["種類"])).toEqual([["貨物船"], ["漁船"]]);
    expect([...matching(cols, rows, ["種類"], [["貨物船"]])]).toEqual([0, 2]);
    expect(matching(cols, rows, ["活動"], [["航行"]]).size).toBe(0);
  });

  it("上の欄の言葉", () => {
    expect(labelOf(["種類"], [["貨物船"]], "OBJECTID")).toBe("種類 = 貨物船");
    expect(labelOf(["種類"], [["貨物船"], ["漁船"], ["タンカー"]], "OBJECTID")).toBe("種類 = 貨物船 ほか 2");
    expect(labelOf(["OBJECTID"], [[1], [2]], "OBJECTID")).toBe("OBJECTID 2 件");
    expect(labelOf(["日", "活動"], [["2026-11-03", "航行"]], "")).toBe("日 = 2026-11-03・活動 = 航行");
    // グラフの範囲は最初の列の幅で
    expect(labelOf(["日", "活動"], [["2026-11-05", "航行"], ["2026-11-03", "停泊"], ["2026-11-04", "航行"]], "", true)).toBe("日 2026-11-03〜2026-11-05（3 点）");
    expect(labelOf(["長さ"], [[120], [9], [40]], "", true)).toBe("長さ 9〜120（3 点）");
  });

  it("データの名前・ID の列の見当", () => {
    expect(isDataName("観測記録")).toBe(true);
    expect(isDataName("__データ_0")).toBe(false);
    expect(isDataName("1つめ")).toBe(false);
    expect(isDataName("a b")).toBe(false);
    expect(guessKey(["種類", "OBJECTID"], [["a", 1], ["a", 2]])).toBe("OBJECTID");
    expect(guessKey(["IMAGE_ID", "画像ID"], [["a", "x"], ["a", "y"]])).toBe("画像ID");
    expect(guessKey(["種類"], [["a"]])).toBe("");
  });
});

describe("どのパネルに効くか（つなぐ列）", () => {
  const t = (n: string) => `"__${n}"`;
  const links: DataLink[] = [{ from: "観測記録", fromColumn: "画像ID", to: "画像", toColumn: "IMG_ID" }];

  it("自分の選択では自分を絞り込まない", () => {
    const sels = [sel("p1", "観測記録", ["種類"], [["貨物船"]]), sel("p2", "観測記録", ["活動"], [["航行"]])];
    expect(condsFor("観測記録", sels, [], "p1", t)).toEqual([`"活動" = '航行'`]);
    expect(condsFor("観測記録", sels, [], null, t)).toEqual([`"種類" = '貨物船'`, `"活動" = '航行'`]);
    expect(condsFor("画像", sels, [], null, t)).toEqual([]);
  });

  it("つないだデータの選択は、つなぐ列の値として届く（どちら向きでも）", () => {
    const sels = [sel("p1", "画像", ["センサー"], [["SAR-Y1"]])];
    expect(condsFor("観測記録", sels, links, null, t)).toEqual([`"画像ID" IN (SELECT "IMG_ID" FROM "__画像" WHERE ("センサー" = 'SAR-Y1'))`]);
    const back = [sel("p2", "観測記録", ["種類"], [["漁船"]])];
    expect(condsFor("画像", back, links, null, t)).toEqual([`"IMG_ID" IN (SELECT "画像ID" FROM "__観測記録" WHERE ("種類" = '漁船'))`]);
    // 自分の選択はつないだ先からも戻ってこない
    expect(condsFor("観測記録", back, links, "p2", t)).toEqual([]);
  });

  it("3 つのデータを順につなぐ（たどったデータには戻らない）", () => {
    const chain: DataLink[] = [...links, { from: "画像", fromColumn: "SAT", to: "衛星", toColumn: "名前" }];
    const sels = [sel("p9", "衛星", ["種類"], [["SAR"]])];
    expect(condsFor("観測記録", sels, chain, null, t)).toEqual([
      `"画像ID" IN (SELECT "IMG_ID" FROM "__画像" WHERE ("SAT" IN (SELECT "名前" FROM "__衛星" WHERE ("種類" = 'SAR'))))`,
    ]);
    const loop: DataLink[] = [...chain, { from: "衛星", fromColumn: "X", to: "観測記録", toColumn: "Y" }];
    expect(() => condsFor("観測記録", sels, loop, null, t)).not.toThrow();
  });

  it("絞った表の SQL", () => {
    expect(viewSql(`"t"`, [])).toBe(`SELECT * FROM "t"`);
    expect(viewSql(`"t"`, ["a = 1", "b = 2"])).toBe(`SELECT * FROM "t" WHERE (a = 1) AND (b = 2)`);
  });
});

describe("データの置き場（ページの中の SQLite）", () => {
  it("列の型", () => {
    expect(typesOf(["a", "b", "c", "d"], [[1, 1.5, "x", null], [2, 2, "y", null]])).toEqual(["INTEGER", "REAL", "TEXT", "TEXT"]);
  });

  it("データの名前に問い、条件で絞った表に問い直す。つなぐ列の先も絞る", () => {
    const s = new DataStore();
    s.load("観測記録", { columns: ["OBJECTID", "種類", "画像ID", "撮像日時"], cut: false, rows: [
      [1, "貨物船", "A", "2026-11-03 01:30:00"], [2, "漁船", "A", "2026-11-03 02:00:00"], [3, "貨物船", "B", "2026-11-04 01:30:00"], [4, "タンカー", "C", "2026-12-01 01:30:00"],
    ] });
    s.load("画像", { columns: ["IMG_ID", "センサー"], cut: false, rows: [["A", "SAR"], ["B", "OPT"], ["C", "SAR"]] });
    expect(s.names()).toEqual(["観測記録", "画像"]);
    expect(s.columns("画像")).toEqual(["IMG_ID", "センサー"]);
    const q = `SELECT "種類", COUNT(*) AS "件数" FROM "観測記録" GROUP BY 1 ORDER BY 1`;
    expect(s.run(q, {}).rows).toEqual([["タンカー", 1], ["漁船", 1], ["貨物船", 2]]);
    const links: DataLink[] = [{ from: "観測記録", fromColumn: "画像ID", to: "画像", toColumn: "IMG_ID" }];
    const sels = [sel("p1", "画像", ["センサー"], [["SAR"]])];
    const conds = (n: string) => condsFor(n, sels, links, null, (x) => s.table(x));
    expect(s.run(q, {}, conds).rows).toEqual([["タンカー", 1], ["漁船", 1], ["貨物船", 1]]);
    // 日の値でその日の記録
    const days = [sel("p2", "観測記録", ["撮像日時"], [["2026-11-03"]])];
    expect(s.run(`SELECT COUNT(*) FROM "観測記録"`, {}, (n) => condsFor(n, days, links, null, (x) => s.table(x))).rows).toEqual([[2]]);
    expect(s.run(`SELECT "IMG_ID" FROM "画像" ORDER BY 1`, {}, (n) => condsFor(n, days, links, null, (x) => s.table(x))).rows).toEqual([["A"]]);
    // 条件なしに戻せば全部
    expect(s.run(q, {}).rows.length).toBe(3);
    // 入れ替え・落とす
    const v = s.version;
    s.load("画像", { columns: ["IMG_ID"], cut: false, rows: [["Z"]] });
    expect(s.version).toBeGreaterThan(v);
    expect(s.run(`SELECT * FROM "画像"`, {}).rows).toEqual([["Z"]]);
    s.drop("画像");
    expect(s.has("画像")).toBe(false);
    expect(() => s.run(`SELECT * FROM "画像"`, {})).toThrow();
    // 書き込みは不可
    expect(() => s.run(`DELETE FROM "観測記録"`, {})).toThrow();
    s.close();
  });
});

describe("分類でつなぐ（分類体系の CLASS_ID・PATH と観測記録）", () => {
  // 分類体系: CLASS_ID を入れる前の分類（空）もある。観測記録: CLASS_ID が空の記録・道筋が古い記録・分類体系にない下の段の記録もある
  const load = () => {
    const s = new DataStore();
    s.load("分類", { columns: ["OBJECTID", "PATH", "CLASS_ID"], cut: false, rows: [
      [1, "船舶", "c-ship"], [2, "船舶 > 貨物船", "c-cargo"], [3, "船舶 > 貨物船 > コンテナ船", null], [4, "船舶 > 支援船", "c-sup"], [5, "航空機", "c-air"], [6, "船舶X", "c-x"],
    ] });
    s.load("観測", { columns: ["ID", "KIND", "CLASS_ID", "撮像日時"], cut: false, rows: [
      [1, "船舶 > 貨物船", "c-cargo", "2026-12-01"], [2, "船舶 > 貨物船 > コンテナ船", null, "2026-12-01"], [3, "船舶 > 旧名", "c-sup", "2026-12-02"],
      [4, "船舶 > 支援船", null, "2026-12-02"], [5, "航空機", "c-air", "2026-12-03"], [6, "船舶 > 貨物船 > 未登録の級", null, "2026-12-03"], [7, "船舶X", "c-x", "2026-12-03"], [8, null, null, "2026-12-03"],
      // 種別が今の分類なら、分類 ID が別の分類でも種別の分類（MIKAGE の決まり）。種別が分類体系にない下の段でも、分類 ID があればその分類
      [9, "航空機", "c-cargo", "2026-12-04"], [10, "船舶 > 貨物船 > 未登録の級2", "c-air", "2026-12-04"],
    ] });
    return s;
  };
  const ids = (s: DataStore, links: DataLink[], sels: Selection[]) =>
    s.run(`SELECT ID FROM "観測" ORDER BY 1`, {}, (n) => condsFor(n, sels, links, null, (m) => s.table(m), new Set([n]), () => [], (m) => s.columns(m))).rows.map((r) => r[0]);
  const paths = (s: DataStore, links: DataLink[], sels: Selection[]) =>
    s.run(`SELECT PATH FROM "分類" ORDER BY 1`, {}, (n) => condsFor(n, sels, links, null, (m) => s.table(m), new Set([n]), () => [], (m) => s.columns(m))).rows.map((r) => r[0]);
  const byId: DataLink[] = [{ from: "分類", fromColumn: "CLASS_ID", to: "観測", toColumn: "CLASS_ID" }];

  it("分類のデータの見分け方", () => {
    expect(classColumns(["OBJECTID", "path", "Class_Id"])).toEqual({ path: "path", id: "Class_Id" });
    expect(classColumns(["KIND", "CLASS_ID"])).toBeNull();
  });

  it("分類を選ぶと、その分類とその下の分類の記録（CLASS_ID が空なら KIND で。道筋が古くても CLASS_ID で）", () => {
    const s = load();
    // 上の段「船舶」: 貨物船・コンテナ船（ID なし）・支援船（ID なし・道筋が古い）・分類体系にない級も。「船舶X」は別の分類
    expect(ids(s, byId, [sel("t", "分類", ["OBJECTID"], [[1]])])).toEqual([1, 2, 3, 4, 6]);
    expect(ids(s, byId, [sel("t", "分類", ["OBJECTID"], [[2]])])).toEqual([1, 2, 6]);
    // CLASS_ID のない分類（コンテナ船）を選んでも、KIND で
    expect(ids(s, byId, [sel("t", "分類", ["OBJECTID"], [[3]])])).toEqual([2]);
    expect(ids(s, byId, [sel("t", "分類", ["OBJECTID"], [[5], [6]])])).toEqual([5, 7, 9, 10]);
    // 向きを逆に書いても同じ
    expect(ids(s, [{ from: "観測", fromColumn: "CLASS_ID", to: "分類", toColumn: "CLASS_ID" }], [sel("t", "分類", ["OBJECTID"], [[4]])])).toEqual([3, 4]);
    // PATH と KIND で結んでも同じ（CLASS_ID でも結ぶ）
    expect(ids(s, [{ from: "分類", fromColumn: "PATH", to: "観測", toColumn: "KIND" }], [sel("t", "分類", ["OBJECTID"], [[4]])])).toEqual([3, 4]);
    s.close();
  });

  it("記録を選ぶと、その記録の分類（CLASS_ID が空なら KIND で）", () => {
    const s = load();
    expect(paths(s, byId, [sel("c", "観測", ["撮像日時"], [["2026-12-01"]])])).toEqual(["船舶 > 貨物船", "船舶 > 貨物船 > コンテナ船"]);
    expect(paths(s, byId, [sel("c", "観測", ["ID"], [[3]])])).toEqual(["船舶 > 支援船"]);
    // 種別が今の分類なら種別の分類だけ、でなければ分類 ID の分類
    expect(paths(s, byId, [sel("c", "観測", ["撮像日時"], [["2026-12-04"]])])).toEqual(["航空機"]);
    expect(paths(s, [{ from: "分類", fromColumn: "PATH", to: "観測", toColumn: "KIND" }], [sel("c", "観測", ["ID"], [[9], [3]])])).toEqual(["航空機", "船舶 > 支援船"]);
    s.close();
  });

  it("分類体系でないデータの CLASS_ID は、これまでどおり同じ値で", () => {
    const s = load();
    s.load("検出", { columns: ["DET", "CLASS_ID"], cut: false, rows: [["a", "c-ship"], ["b", "c-cargo"]] });
    const l: DataLink[] = [{ from: "検出", fromColumn: "CLASS_ID", to: "観測", toColumn: "CLASS_ID" }];
    expect(ids(s, l, [sel("d", "検出", ["DET"], [["b"]])])).toEqual([1, 9]);
    s.close();
  });

  it("10 万件の記録・300 の分類でも速い", () => {
    const s = new DataStore();
    const classes: [number, string, string | null][] = [];
    for (let a = 0; a < 10; a++) {
      classes.push([classes.length + 1, `大${a}`, `c${classes.length}`]);
      for (let b = 0; b < 5; b++) {
        classes.push([classes.length + 1, `大${a} > 種${b}`, `c${classes.length}`]);
        for (let k = 0; k < 5; k++) classes.push([classes.length + 1, `大${a} > 種${b} > 級${k}`, k % 2 ? null : `c${classes.length}`]);
      }
    }
    s.load("分類", { columns: ["OBJECTID", "PATH", "CLASS_ID"], cut: false, rows: classes });
    const rows: unknown[][] = [];
    for (let i = 0; i < 100_000; i++) {
      const c = classes[(i * 7919) % classes.length];
      rows.push([i, i % 50 ? c[1] : `${c[1]} > 未登録`, i % 2 ? c[2] : null, "2026-12-01"]);
    }
    s.load("観測", { columns: ["ID", "KIND", "CLASS_ID", "撮像日時"], cut: false, rows: rows as Selection["tuples"] });
    const t0 = performance.now();
    const n = s.run(`SELECT COUNT(*) FROM "観測"`, {}, (m) => condsFor(m, [sel("t", "分類", ["OBJECTID"], [[1]])], byId, null, (x) => s.table(x), new Set([m]), () => [], (x) => s.columns(x))).rows[0][0];
    const ms = performance.now() - t0;
    expect(n).toBe(10_000);
    expect(ms).toBeLessThan(1500);
    s.close();
  });
});

describe("つなぐ列の見当", () => {
  it("どちらにもある列（分類 ID・…ID を先に。OBJECTID・作成日時などのシステムの列は使わない）", () => {
    expect(guessLinkColumns(["OBJECTID", "PATH", "CLASS_ID", "CREATED_DATE"], ["OBJECTID", "KIND", "class_id", "CREATED_DATE"])).toEqual(["CLASS_ID", "class_id"]);
    expect(guessLinkColumns(["OBJECTID", "IMAGE_ID", "KIND"], ["OBJECTID", "KIND", "IMAGE_ID"])).toEqual(["IMAGE_ID", "IMAGE_ID"]);
    expect(guessLinkColumns(["OBJECTID", "KIND"], ["OBJECTID", "KIND"])).toEqual(["KIND", "KIND"]);
    expect(guessLinkColumns(["OBJECTID", "SHAPE", "UPDATED_USER"], ["OBJECTID", "SHAPE", "UPDATED_USER"])).toEqual(["", ""]);
  });
});

describe("データから作るパネル", () => {
  it("集計の SQL（項目の列は同じ名前で返す）", () => {
    expect(buildSql("chart", "観測記録", { group: "種類", time: "", measure: "count", of: "", split: "" }))
      .toBe(`SELECT "種類", COUNT(*) AS "件数" FROM "観測記録" GROUP BY 1 ORDER BY "件数" DESC`);
    expect(buildSql("chart", "観測記録", { group: "撮像日時", time: "month", measure: "avg", of: "長さ", split: "活動" }))
      .toBe(`SELECT substr("撮像日時", 1, 7) AS "撮像日時", "活動", AVG("長さ") AS "長さの平均" FROM "観測記録" GROUP BY 1, 2 ORDER BY 1, 2`);
    expect(buildSql("number", "観測記録", { group: "種類", time: "", measure: "sum", of: "長さ", split: "" })).toBe(`SELECT SUM("長さ") AS "長さの合計" FROM "観測記録"`);
    expect(buildSql("map", "観測記録", { group: "種類", time: "", measure: "count", of: "", split: "" })).toBe(`SELECT * FROM "観測記録"`);
    expect(buildSql("table", "観測記録", null)).toBe(`SELECT * FROM "観測記録"`);
    expect(measureName({ group: "", time: "", measure: "max", of: "長さ", split: "" })).toBe("長さの最大");
  });

  it("集計に合うグラフ（日ごとは折れ線、色と凡例は残す）", () => {
    expect(buildChart({ group: "撮像日時", time: "day", measure: "count", of: "", split: "活動" })).toEqual({ kind: "line", x: "撮像日時", ys: ["件数"], color: "活動" });
    expect(buildChart({ group: "種類", time: "", measure: "count", of: "", split: "" }, { kind: "bar", x: "", ys: [], color: "", colors: { 件数: "#ff0000" }, legend: "show" }))
      .toEqual({ colors: { 件数: "#ff0000" }, legend: "show", kind: "bar", x: "種類", ys: ["件数"], color: "" });
  });

  it("配置の JSON にデータ・つなぐ列・パネルの連動が残る（ないデータは知らせる）", () => {
    const l = newLayout();
    l.data = [{ name: "観測記録", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION", key: "OBJECTID" }, { name: "画像", lang: "sql", text: "SELECT * FROM TBL_IMAGE_CATALOG", key: "IMG_ID" }];
    l.links = [{ from: "観測記録", fromColumn: "IMAGE_ID", to: "画像", toColumn: "IMG_ID" }];
    l.panels = [{ id: "p1", kind: "chart", title: "", x: 0, y: 0, w: 6, h: 4, lang: "sql", text: buildSql("chart", "観測記録", { group: "種類", time: "", measure: "count", of: "", split: "" }), chart: { kind: "bar", x: "種類", ys: ["件数"], color: "" }, map: [], number: null, body: "", script: "", pick: null, data: "観測記録", link: "highlight", build: { group: "種類", time: "", measure: "count", of: "", split: "" } }];
    const problems: string[] = [];
    const back = parseLayout(JSON.parse(JSON.stringify(layoutValue(l))), problems);
    expect(problems).toEqual([]);
    expect(back.data).toEqual(l.data);
    expect(back.links).toEqual(l.links);
    expect(back.panels[0]).toMatchObject({ data: "観測記録", link: "highlight", build: { group: "種類", measure: "count" } });
    const bad: string[] = [];
    const lost = parseLayout({ ...JSON.parse(JSON.stringify(layoutValue(l))), data: [], links: [{ from: "x", fromColumn: "a", to: "y", toColumn: "b" }] }, bad);
    expect(lost.links).toEqual([]);
    expect(bad.join()).toContain("データ「観測記録」なし");
  });
});

describe("グラフの option（ECharts）", () => {
  const palette: Palette = { series: ["#111111", "#222222", "#333333", "#444444", "#555555", "#666666", "#777777", "#888888"], other: "#999999", ink: "#000000", muted: "#777777", grid: "#eeeeee", surface: "#ffffff", font: "sans-serif" };
  const columns = ["種類", "活動", "件数"];
  const rows = [["貨物船", "航行", 3], ["貨物船", "停泊", 2], ["漁船", "航行", 1]];
  const dcols = ["日", "活動", "件数"];
  const drows = [["2026-11-01", "航行", 3], ["2026-11-01", "停泊", 2], ["2026-11-02", "航行", 1], ["2026-11-02", "停泊", 4]];
  const all = rows.map((_r, i) => i);
  const series = (o: Record<string, unknown>) => o.series as { id: string; name: string; itemStyle?: { color?: string }; data: unknown[] }[];

  it("系列ごとの色・凡例（自動は 2 つ以上、表示・非表示）", () => {
    const spec: ChartSpec = { kind: "line", x: 0, ys: [2], color: 1, colors: { 停泊: "#abcdef" } };
    const model = build(dcols, drows, [0, 1, 2, 3], spec)!;
    const b = chartOption({ model, columns: dcols, rows: drows, spec, palette });
    const names = series(b.option).map((s) => s.name);
    expect(names).toEqual(["航行", "停泊"]);
    expect(JSON.stringify(series(b.option)[1])).toContain("#abcdef");
    expect((b.option.legend as { show: boolean }).show).toBe(true);
    expect(b.legend.map((x) => x.label)).toEqual(["航行", "停泊"]);
    const one: ChartSpec = { kind: "bar", x: 0, ys: [2], color: -1 };
    const m1 = build(columns, rows, all, one)!;
    expect((chartOption({ model: m1, columns, rows, spec: one, palette }).option.legend as { show: boolean }).show).toBe(false);
    expect((chartOption({ model: m1, columns, rows, spec: { ...one, legend: "show" }, palette }).option.legend as { show: boolean }).show).toBe(true);
    expect((chartOption({ model, columns: dcols, rows: drows, spec: { ...spec, legend: "hide" }, palette }).option.legend as { show: boolean }).show).toBe(false);
  });

  it("凡例で隠した系列（凡例がなければ隠さない）", () => {
    const spec: ChartSpec = { kind: "line", x: 0, ys: [2], color: 1 };
    const model = build(dcols, drows, [0, 1, 2, 3], spec)!;
    const legend = chartOption({ model, columns: dcols, rows: drows, spec, palette, hidden: new Set(["停泊"]) }).option.legend as { selected: Record<string, boolean> };
    expect(legend.selected).toMatchObject({ 航行: true, 停泊: false });
    const off = chartOption({ model, columns: dcols, rows: drows, spec: { ...spec, legend: "hide" }, palette, hidden: new Set(["停泊"]) }).option.legend as { selected?: Record<string, boolean> };
    expect(off.selected?.停泊).not.toBe(false);
  });

  it("絞り込み中は全体を薄く後ろに重ね、押した印は元の行に戻る", () => {
    const spec: ChartSpec = { kind: "bar", x: 0, ys: [2], color: -1 };
    const base = build(columns, rows, all, spec)!;
    const part = [["漁船", "航行", 1]];
    const model = build(columns, part, [0], spec, base)!;
    const b = chartOption({ model, base, columns, rows: part, spec, palette });
    const ids = series(b.option).map((s) => s.id);
    expect(ids).toContain("v0");
    expect(ids).toContain("g0");
    // 棒の並びは全体に合わせる（貨物船・漁船）
    const v0 = series(b.option).find((s) => s.id === "v0")!;
    expect(v0.data.length).toBe(2);
    const at = model.kind === "bar" ? model.bars.findIndex((x) => x.label === "漁船") : -1;
    expect(b.rowsAt("v0", at)).toEqual([0]);
    expect(b.tipAt("v0", at).flat().join(" ")).toContain("全体");
  });
});
