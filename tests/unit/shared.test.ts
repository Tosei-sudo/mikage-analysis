// 共通の指標（2026-12-23 tsudo「2 つとも作る」）の決まり: ダッシュボードの控えを今の定義に・足す・同じ名前の一覧と置き換え・使っているところ・
// 登録の確かめ。はじめの 5 つの指標の値と、MIKAGE の「照合…」の撮像率と同じ値になること。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { beforeAll, describe, expect, it } from "vitest";
import SCHEMA from "../../src/schema/mikage-schema.json";
import { DataStore } from "../../src/dash/data";
import { expandMetrics, metricSql } from "../../src/dash/metrics";
import { type Layout, builtPanel, layoutValue, parseLayout } from "../../src/dash/model";
import { describeChanges } from "../../src/dash/revisions";
import {
  type Draft, type SharedItem, addShared, applyShared, changesValue, clashesOf, draftOf, draftProblem, isChanged, isNews, lineDiff, newDraft, offered, plainSql, replaceClash, usesOf, viaMetric,
} from "../../src/dash/shared";
import { adoptShared, firstItems, firstMetric } from "../../src/dash/shared-first";
import { Resolver, type TableInfo, count, panel } from "../../src/dash/templates";
import { ALL_TEMPLATES } from "../../src/dash/templates-book";
import { setSqlite } from "../../src/sql/engine";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

const item = (x: Partial<SharedItem> & Pick<SharedItem, "id" | "kind" | "name" | "text">): SharedItem => ({ revision: 1, source: "", key: "", time: "", unit: "", digits: null, note: "", retired: false, reason: "", user: "tanaka", at: 0, changed: null, ...x });
const REQ = item({ id: "D1", kind: "data", name: "採用した依頼", text: "SELECT * FROM H WHERE RESULT = '採用'", key: "OBJECTID", time: "対象日" });
const RATE = item({ id: "M1", kind: "metric", name: "撮像率", source: "D1", text: "SUM(CAPTURED = '撮像済み') * 100.0 / COUNT(*)", unit: "%", digits: 1, note: "結果待ちも数える" });
const MISS = item({ id: "M2", kind: "metric", name: "未撮像の件数", source: "D1", text: "SUM(CAPTURED = '未撮像')", unit: "件" });
const ITEMS = [REQ, RATE, MISS];
const layoutOf = (x: Record<string, unknown> = {}): Layout => parseLayout({ format: "mikage-dashboard", version: 1, refresh: 0, height: "fit", params: [], data: [], links: [], panels: [], ...x });
const LOCAL = { name: "依頼", lang: "sql", text: "SELECT *  FROM H\nWHERE RESULT = '採用';", key: "", time: "対象日" };
const own = (x: Record<string, unknown> = {}) => ({ name: "撮像率", data: "依頼", expr: "AVG(CAPTURED = '撮像済み') * 100", unit: "%", digits: null, note: "", ...x });

describe("ダッシュボードに入れる", () => {
  it("元のデータも一緒に。2 つ目は同じデータを使い、もうあるものは足さない", () => {
    const a = addShared(layoutOf(), ITEMS, "M1");
    expect(a).toMatchObject({ data: "採用した依頼", metric: "撮像率" });
    expect(a.layout.data).toEqual([{ name: "採用した依頼", lang: "sql", text: REQ.text, key: "OBJECTID", time: "対象日", shared: { id: "D1", revision: 1 } }]);
    const b = addShared(a.layout, ITEMS, "M2");
    expect(b.layout.data).toHaveLength(1);
    expect(b.layout.metrics!.map((m) => [m.name, m.data, m.shared!.id])).toEqual([["撮像率", "採用した依頼", "M1"], ["未撮像の件数", "採用した依頼", "M2"]]);
    expect(addShared(b.layout, ITEMS, "M1").layout).toBe(b.layout);
    // 保存して読み直しても、つながったまま
    const back = parseLayout(JSON.parse(JSON.stringify(layoutValue(b.layout))));
    expect(back.metrics).toEqual(b.layout.metrics);
    expect(back.data).toEqual(b.layout.data);
  });
  it("同じ SQL のデータがあればそれを共通のデータに、名前だけ同じなら別の名前で。同じ名前の指標があれば断る", () => {
    const a = addShared(layoutOf({ data: [LOCAL] }), ITEMS, "M1");
    expect(a.data).toBe("依頼");
    expect(a.layout.data.map((d) => [d.name, d.text, d.shared?.id])).toEqual([["依頼", REQ.text, "D1"]]);
    const b = addShared(layoutOf({ data: [{ ...LOCAL, name: "採用した依頼", text: "SELECT 1 AS n" }] }), ITEMS, "M1");
    expect(b.data).toBe("採用した依頼2");
    expect(() => addShared(layoutOf({ data: [LOCAL], metrics: [own()] }), ITEMS, "M1")).toThrow("このダッシュボードだけの指標「撮像率」あり");
  });
  it("値の選択に出すのは、データの行が同じ指標だけ（廃止・もう入れたもの・同じ名前があるものは除く）", () => {
    const l = layoutOf({ data: [LOCAL, { ...LOCAL, name: "別", text: "SELECT 2 AS n" }] });
    expect(offered(l, ITEMS, "依頼").map((x) => x.id)).toEqual(["M1", "M2"]);
    expect(offered(l, ITEMS, "別")).toEqual([]);
    expect(offered(l, [REQ, { ...RATE, retired: true }, MISS], "依頼").map((x) => x.id)).toEqual(["M2"]);
    expect(offered(addShared(l, ITEMS, "M1").layout, ITEMS, "依頼").map((x) => x.id)).toEqual(["M2"]);
  });
});

describe("控えを今の定義に", () => {
  const start = () => {
    const l = addShared(layoutOf(), ITEMS, "M1").layout;
    return { ...l, panels: [builtPanel({ ...panel("p1", "number", "撮像率", [0, 0]), data: "採用した依頼", build: count({ metric: "撮像率" }) })] };
  };
  it("変わらなければ同じもの。式・SQL・日時の列の変更は入れ、名前・計算する列・間隔はダッシュボードのまま", () => {
    const l = start();
    expect(applyShared(l, ITEMS)).toBe(l);
    expect(applyShared(l, [])).toBe(l);
    const own = { ...l, data: [{ ...l.data[0], calc: [{ name: "日数", kind: "diff" as const, from: "a", to: "b", by: "", unit: "day" as const }], reload: 5 }] } as Layout;
    const next = applyShared(own, [{ ...REQ, revision: 2, text: "SELECT 1 AS n", time: "" }, { ...RATE, revision: 3, text: "COUNT(*)", unit: "件", digits: 0 }]);
    expect(next.data[0]).toMatchObject({ name: "採用した依頼", text: "SELECT 1 AS n", reload: 5, shared: { id: "D1", revision: 2 } });
    expect(next.data[0].calc).toHaveLength(1);
    expect(next.data[0].time).toBeUndefined();
    expect(next.metrics![0]).toMatchObject({ expr: "COUNT(*)", unit: "件", digits: 0, shared: { id: "M1", revision: 3 } });
    expect(next.panels).toBe(own.panels);
  });
  it("指標の元のデータが替わったら、そのデータを足してパネルを移す", () => {
    const other = item({ id: "D2", kind: "data", name: "判定済みの依頼", text: "SELECT 3 AS n" });
    const next = applyShared(start(), [REQ, other, { ...RATE, revision: 2, source: "D2" }]);
    expect(next.data.map((d) => d.name)).toEqual(["採用した依頼", "判定済みの依頼"]);
    expect(next.metrics![0].data).toBe("判定済みの依頼");
    expect(next.panels[0]).toMatchObject({ data: "判定済みの依頼", text: expect.stringContaining("判定済みの依頼") });
  });
  it("定義が変わっただけでは、変更履歴の文に出さない。足した・置き換えたは文に", () => {
    const v = (layout: Layout) => ({ title: "a", description: "", shared: true, layout });
    const l = start();
    expect(describeChanges(v(l), v(applyShared(l, [{ ...REQ, revision: 2, text: "SELECT 1 AS n" }, { ...RATE, revision: 2, text: "COUNT(*)" }])))).toEqual(["変更なし（保存のみ）"]);
    expect(describeChanges(v(layoutOf()), v({ ...l, panels: [] }))).toEqual(["共通のデータ「採用した依頼」を追加", "共通の指標「撮像率」を追加"]);
    const mine = layoutOf({ data: [LOCAL], metrics: [own()] });
    expect(describeChanges(v(mine), v(replaceClash(mine, clashesOf(mine, ITEMS)[0], ITEMS).layout))).toEqual(["データ「依頼」を共通のデータに置き換え", "指標「撮像率」を共通の指標に置き換え"]);
  });
});

describe("同じ名前で式が違うもの", () => {
  it("ダッシュボードだけの指標と、式を SQL に直接書いた数値・ゲージ", () => {
    const gauge = { ...panel("g", "gauge", "", [0, 0]), data: "依頼", text: "SELECT 1 AS \"撮像率\" FROM 依頼" };
    gauge.gauge = { ...gauge.gauge!, value: "撮像率" };
    const l = layoutOf({
      data: [LOCAL], metrics: [own()],
      panels: [gauge, { ...panel("n", "number", "撮像率", [3, 0]), text: "SELECT 82 AS v" }, { ...panel("c", "chart", "撮像率", [6, 0]), text: "SELECT 1" }, { ...panel("u", "number", "撮像率", [9, 0]), data: "依頼", text: "SELECT 指標(撮像率) FROM 依頼" }],
    });
    expect(clashesOf(l, ITEMS).map((c) => [c.kind, c.at, c.how])).toEqual([["metric", "撮像率", "expr"], ["panel", "g", "sql"], ["panel", "n", "sql"]]);
    expect(clashesOf(layoutOf({ data: [LOCAL], metrics: [own({ expr: RATE.text })] }), ITEMS)[0].how).toBe("same");
    expect(clashesOf(layoutOf({ data: [{ ...LOCAL, text: "SELECT * FROM H" }], metrics: [own({ expr: RATE.text })] }), ITEMS)[0].how).toBe("data");
    expect(clashesOf(l, [REQ, { ...RATE, retired: true }])).toEqual([]);
  });
  it("置き換える: 指標は元のデータごと、パネルは指標で作るものに。ほかの指標もいっしょに使うパネルは残して知らせる", () => {
    const l = layoutOf({
      data: [{ ...LOCAL, text: "SELECT * FROM H" }], metrics: [own(), own({ name: "件数2", expr: "COUNT(*)" })],
      panels: [
        panel("a", "number", "率", [0, 0], { data: "依頼", build: count({ metric: "撮像率" }) }),
        { ...panel("b", "table", "表", [3, 0]), data: "依頼", text: "SELECT 'FROM 依頼' AS t, 指標(撮像率) AS v FROM \"依頼\"" },
        { ...panel("c", "table", "両方", [6, 0]), data: "依頼", text: "SELECT 指標(撮像率), 指標(件数2) FROM 依頼" },
        { ...panel("d", "number", "撮像率", [9, 0]), data: "依頼", text: "SELECT 1 AS v FROM 依頼", number: { value: "v", reference: "", unit: "" } },
      ],
    });
    const [first, second] = clashesOf(l, ITEMS);
    const a = replaceClash(l, first, ITEMS);
    expect(a.left).toEqual(["両方"]);
    expect(a.layout.data.map((d) => d.name)).toEqual(["依頼", "採用した依頼"]);
    const by = (x: Layout, id: string) => x.panels.find((p) => p.id === id)!;
    expect(["a", "b", "c", "d"].map((id) => by(a.layout, id).data)).toEqual(["採用した依頼", "採用した依頼", "依頼", "依頼"]);
    expect(by(a.layout, "b").text).toBe("SELECT 'FROM 依頼' AS t, 指標(撮像率) AS v FROM \"採用した依頼\"");
    expect(clashesOf(a.layout, ITEMS).map((c) => c.at)).toEqual(["d"]);
    const b = replaceClash(l, second, ITEMS);
    expect(by(b.layout, "d")).toMatchObject({ data: "採用した依頼", build: { metric: "撮像率" }, number: { value: "撮像率" } });
    expect(clashesOf(b.layout, ITEMS)).toEqual([]);
  });
  it("SQL は空白・改行・終わりの ; の違いを見ない", () => {
    expect(plainSql(" SELECT  1\n FROM t ; ")).toBe("SELECT 1 FROM t");
  });
});

it("使っているところ: 指標はパネルごと、データはそのデータのパネルごと", () => {
  const l = addShared(layoutOf(), ITEMS, "M1").layout;
  const p = viaMetric(panel("p1", "gauge", "撮像率", [0, 0]), "採用した依頼", "撮像率");
  expect(p).toMatchObject({ link: "filter", gauge: { value: "撮像率" }, text: 'SELECT 指標("撮像率") AS "撮像率" FROM "採用した依頼"' });
  const uses = usesOf({ ...l, panels: [p, { ...panel("p2", "table", "一覧", [3, 0]), data: "採用した依頼" }, panel("p3", "text", "文", [6, 0])] });
  expect([...uses.get("M1")!]).toEqual(["p1"]);
  expect([...uses.get("D1")!]).toEqual(["p1", "p2"]);
});

describe("登録の確かめ", () => {
  const d = (x: Partial<Draft>): Draft => ({ ...newDraft("metric", "D1"), name: "件数", text: "COUNT(*)", ...x });
  it("名前・元のデータ・式", () => {
    expect(draftProblem(d({}), ITEMS)).toBe("");
    expect(draftProblem(d({ name: "" }), ITEMS)).toBe("名前を入力");
    expect(draftProblem(d({ name: "「可」の割合" }), ITEMS)).toMatch("文字・数字・_ のみ");
    expect(draftProblem(d({ name: "撮像率" }), [REQ, { ...RATE, retired: true }])).toMatch("登録済み");
    expect(draftProblem(d({ source: "" }), ITEMS)).toBe("元のデータを選択");
    expect(draftProblem(d({ text: " " }), ITEMS)).toBe("式を入力");
    expect(draftProblem(d({ text: "(SELECT COUNT(*) FROM H)" }), ITEMS)).toMatch("使用不可");
    expect(draftProblem(d({ text: "指標(撮像率) * 2" }), ITEMS)).toMatch("使用不可");
    expect(draftProblem(d({ text: "SUM(x = 'SELECT FROM')" }), ITEMS)).toBe("");
    expect(draftProblem(d({ kind: "data", text: "SELECT * FROM H WHERE A = :地名" }), ITEMS)).toMatch(":名前");
    expect(draftProblem(d({ kind: "data", text: "SELECT '10:30' AS t, ':a' AS u FROM H" }), ITEMS)).toBe("");
    // 廃止していても、自分の名前は自分のもの
    expect(draftProblem({ ...draftOf(RATE), note: "x" }, ITEMS)).toBe("");
  });
  it("変えたところと、値が変わりうるところ・30 日の間の印", () => {
    expect(isChanged(draftOf(RATE), RATE)).toBe(false);
    expect([isChanged({ ...draftOf(RATE), note: "x" }, RATE), changesValue({ ...draftOf(RATE), note: "x" }, RATE)]).toEqual([true, false]);
    expect(changesValue({ ...draftOf(RATE), text: "1" }, RATE)).toBe(true);
    const day = 86_400_000;
    const changed = (at: number) => ({ changed: { revision: 2, user: "t", at, reason: "", before: { revision: 1, source: "", text: "", time: "", unit: "" } } });
    expect([isNews(changed(100 * day), 129 * day), isNews(changed(100 * day), 131 * day), isNews({ changed: null }), isNews(undefined)]).toEqual([true, false, false, false]);
  });
  it("行ごとの違い", () => {
    expect(lineDiff("a\nb\nc", "a\nx\nc\nd").map((x) => `${x.how} ${x.text}`)).toEqual(["same a", "del b", "add x", "same c", "add d"]);
  });
});

// ---- はじめの 5 つ -------------------------------------------------------------------------------------

const table = (kind: string): TableInfo => ({
  name: kind, kind, roles: {},
  columns: [{ name: "OBJECTID" }, { name: "SHAPE" }, ...(SCHEMA.tables as unknown as Record<string, { fields: { name: string }[] }>)[kind].fields.map((f) => ({ name: f.name }))],
});
const all = new Resolver(Object.keys(SCHEMA.tables).map(table));
const asItems = (list: ReturnType<typeof firstItems>): SharedItem[] => list.map(({ newId, ...x }) => item({ ...x, id: newId }));

describe("はじめの 5 つの指標", () => {
  it("表のある分だけ、データを先に。登録したものは 2 度出さない", () => {
    const list = firstItems(all, []);
    expect(list.map((x) => x.name)).toEqual(["採用した依頼", "画像と判読済み", "画像の評価", "練習の結果", "撮像率", "判読済みの割合", "可の割合", "平均の可視率", "合格の割合"]);
    const items = asItems(list);
    for (const x of items) expect([x.name, draftProblem({ ...draftOf(x), id: undefined }, items.filter((y) => y !== x))]).toEqual([x.name, ""]);
    expect(firstItems(all, items)).toEqual([]);
    expect(firstItems(new Resolver([table("TBL_REQUEST_HISTORY")]), []).map((x) => x.name)).toEqual(["採用した依頼", "撮像率"]);
    // 元のデータだけ登録してあれば、その ID を使う
    const had = item({ id: "D9", kind: "data", name: "採用した依頼", text: "SELECT 1" });
    expect(firstItems(new Resolver([table("TBL_REQUEST_HISTORY")]), [had])).toMatchObject([{ name: "撮像率", source: "D9" }]);
  });
  it("テンプレート: 指標は元の SQL で使え、登録してあれば共通の指標の控えに", () => {
    const items = asItems(firstItems(all, [])).map((x) => (x.name === "撮像率" ? { ...x, revision: 4, text: "COUNT(*)" } : x));
    const using = ALL_TEMPLATES.map((t) => ({ t, m: t.make(all) })).filter(({ m }) => m.metrics?.length);
    expect(using.map(({ t }) => t.id).sort()).toEqual(["captureRate", "done", "imageReviews", "training", "weekly"]);
    for (const { t, m } of using) {
      for (const p of m.panels) if (p.build?.metric) expect([t.id, p.id, () => expandMetrics(p.text, m.metrics!)]).toEqual([t.id, p.id, expect.any(Function)]);
      for (const x of m.metrics!) expect(m.data.map((d) => d.name)).toContain(x.data);
      const got = adoptShared(m, items);
      expect(got.metrics!.every((x) => x.shared)).toBe(true);
      // 控えは、もう今の定義と同じ
      const l = layoutOf({ data: got.data, metrics: got.metrics, panels: got.panels });
      expect(applyShared(l, items)).toBe(l);
      expect(clashesOf(l, items)).toEqual([]);
      expect(adoptShared(m, []).metrics!.some((x) => x.shared)).toBe(false);
    }
    expect(adoptShared(using.find(({ t }) => t.id === "weekly")!.m, items).metrics![0]).toMatchObject({ expr: "COUNT(*)", shared: { id: "DM-00000001", revision: 4 } });
  });

  const run = (which: Parameters<typeof firstMetric>[1], columns: string[], rows: (string | number | null)[][]) => {
    const store = new DataStore();
    store.load("d", { columns, rows, cut: false });
    try {
      return store.run(metricSql(firstMetric(all, which, "d"), []), {}).rows[0][0];
    } finally {
      store.close();
    }
  };
  it("値（数えるものがなければ空）", () => {
    expect(run("captured", ["CAPTURED"], [["撮像済み"], ["撮像済み"], ["未撮像"], ["未判定"], [null]])).toBeCloseTo(66.67, 1);
    expect(run("captured", ["CAPTURED"], [["未判定"], [null]])).toBeNull();
    expect(run("done", ["判読済み"], [[1], [0], [1], [1]])).toBe(75);
    expect(run("good", ["RATING"], [["可"], ["一部"], ["不可"], ["可"]])).toBe(50);
    expect(run("visible", ["VISIBLE_PCT"], [[80], [null], [60]])).toBe(70);
    expect(run("passed", ["PASSED"], [[1], [0], [1], [1]])).toBe(75);
    expect(run("passed", ["PASSED"], [])).toBeNull();
  });

  it("撮像率は、MIKAGE の「照合…」の撮像率と同じ（MIKAGE があれば）", () => {
    const dir = process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH");
    if (!existsSync(join(dir, "mikage", "core", "request", "follow.py"))) return;
    const words = ["撮像済み", "未撮像", "未判定", "", "撮像済み"];
    // 採用・要求外などの混ざった履歴を、いくつかの割合で
    const cases = [[], [1], [2, 3], [0, 0, 1, 2, 3], ...Array.from({ length: 12 }, (_, k) => Array.from({ length: 5 + k * 7 }, (_x, i) => (i * (k + 3) + (i % 4)) % 5))]
      .map((c) => c.map((n, i) => ({ result: i % 6 === 5 ? "要求外" : i % 9 === 8 ? "見送り" : "採用", captured: words[n], system: i % 2 ? "A" : "B" })));
    const py = `
import json, sys
sys.path.insert(0, sys.argv[1])
from mikage.core.request.follow import tally
from mikage.core.request.store import HistoryRow
out = []
for rows in json.load(sys.stdin):
    t = tally([HistoryRow("r", 0.0, "2026-12-01", "q", result=x["result"], captured=x["captured"], system=x["system"]) for x in rows])
    n = t[-1].taken + t[-1].missed if t else 0
    out.append([t[-1].text if t else "", 100 * t[-1].taken / n if n else None])
print(json.dumps(out))
`;
    const r = spawnSync(process.env.PYTHON || "python3", ["-c", py, dir], { input: JSON.stringify(cases), encoding: "utf-8" });
    expect(r.status, r.stderr).toBe(0);
    const [data, metric] = firstItems(new Resolver([table("TBL_REQUEST_HISTORY")]), []);
    const store = new DataStore();
    (JSON.parse(r.stdout) as [string, number | null][]).forEach(([text, want], i) => {
      store.load("TBL_REQUEST_HISTORY", { columns: ["OBJECTID", "RESULT", "CAPTURED"], rows: cases[i].map((x, k) => [k, x.result, x.captured || null]), cut: false });
      const kept = store.run(data.text, {});
      store.load("d", { ...kept, cut: false });
      const got = store.run(metricSql({ name: "率", data: "d", expr: metric.text, unit: "", digits: null, note: "" }, []), {}).rows[0][0] as number | null;
      if (want === null) expect(got).toBeNull();
      else {
        expect(got).toBeCloseTo(want, 9);
        // 画面の言葉（整数）も同じ
        expect(text).toContain(`撮像率 ${Math.round(got!) === Math.round(want) ? Number(/撮像率 (\d+)%/.exec(text)![1]) : NaN}%`);
      }
    });
  });
});
