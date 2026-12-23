// 画像カタログを全件読まないための範囲（src/sql/narrow.ts・src/dash/need.ts）: 期間の中だけ・期間も条件もなければ直近 90 日だけ。
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { setZone, valueText } from "../../src/core/zone";
import type { DataLink } from "../../src/dash/link";
import { type DataDef, type Panel, newLayout } from "../../src/dash/model";
import { directWant, reach, wantOf } from "../../src/dash/need";
import { periodWhere } from "../../src/dash/period";
import * as cache from "../../src/sql/cache";
import { col, setSqlite } from "../../src/sql/engine";
import type { Table } from "../../src/sql/esri-read";
import { type Want, contains, covered, merged, narrower, recentLabel, recentWhere, sparqlNarrower } from "../../src/sql/narrow";
import { conditioned, outputsOf, prepareReads, readTables, runOn } from "../../src/sql/plan";
import { referenced } from "../../src/sql/text";
import { FakeEsri, FakeLayer } from "./helpers/fake-esri";

const CAT = "https://example.com/arcgis/rest/services/Images/FeatureServer/0";
const CAT2 = "https://example.com/arcgis/rest/services/Images/FeatureServer/1";
const OBS = "https://example.com/arcgis/rest/services/Obs/FeatureServer/0";
const [S, T] = ["esriFieldTypeString", "esriFieldTypeDate"];
const NOW = Date.parse("2026-12-21T03:00:00Z"); // 日本時間 12:00

beforeAll(async () => { setSqlite(await sqlite3InitModule()); });
beforeEach(() => { cache.clear(); setZone("jst"); });

const table = (name: string, kind: string, url: string, roles: Record<string, string> = {}): Table => ({ name, title: name, kind, url, where: null, roles, spatial: null, columns: [] });
const TABLES = [table("CAT", "TBL_IMAGE_CATALOG", CAT, { id: "IMG_ID", acquired: "acq" }), table("CAT2", "TBL_IMAGE_CATALOG", CAT2, { id: "IMG_ID", acquired: "ACQ" }), table("OBS", "TBL_OBSERVATION", OBS, { imageId: "IMAGE_ID" })];

/** 画像 400 枚（今日から 1 日おきに前へ。日本時間 0:30 の撮像）と、観測記録。 */
function world() {
  const fake = new FakeEsri(true);
  for (const url of [CAT, CAT2]) {
    const cat = fake.addLayer(url, new FakeLayer({ IMG_ID: S, SENSOR: S, REGISTERED_AT: T, ACQ: T, DELETED_AT: T }, 100));
    for (let i = 0; i < 400; i++) {
      const at = Date.parse("2026-12-20T15:30:00Z") - i * 86400000;
      cat.add({ IMG_ID: `I${i}`, SENSOR: i % 2 ? "A" : "B", REGISTERED_AT: NOW, ACQ: at, DELETED_AT: null });
    }
  }
  const obs = fake.addLayer(OBS, new FakeLayer({ IMAGE_ID: S, KIND: S, AT: T }));
  for (const i of [0, 5, 200, 399]) obs.add({ IMAGE_ID: `I${i}`, KIND: "船", AT: Date.parse("2026-12-20T15:30:00Z") - i * 86400000 });
  return fake;
}

async function read(fake: FakeEsri, sql: string, want: Want, values: Record<string, unknown> = {}) {
  const client = fake.client();
  const range = narrower(sql, want);
  const used = referenced(sql, TABLES.map((t) => t.name)).map((n) => TABLES.find((t) => t.name === n)!);
  const reading = await prepareReads(client, used.map((t) => [t, null]), sql, { values, countAll: true, narrow: range.narrow });
  const reads = await readTables(client, reading, { limit: 100_000 });
  const rows = Object.fromEntries(reads.map((r) => [r.table.name, r.rows.length]));
  return { answer: runOn(reads, sql, values), rows, span: range.result.span(), time: range.result.time, where: Object.fromEntries(reading.tables.map((r) => [r.table.name, r.pushed.join(" & ")])) };
}

const data = (text: string, more: Partial<DataDef> = {}): DataDef => ({ name: "画像", lang: "sql", text, key: "IMG_ID", ...more });
const panel = (more: Partial<Panel>): Panel => ({ id: "p", kind: "table", link: "filter", data: "画像", text: "SELECT * FROM 画像", ...more }) as Panel;
const layout = (panels: Panel[], more: Partial<ReturnType<typeof newLayout>> = {}) => ({ ...newLayout(), panels, data: [data("SELECT * FROM CAT")], ...more });
const want = (period: string, l = layout([panel({})]), opt: Parameters<typeof wantOf>[3] = {}) => wantOf("画像", l, period, { now: NOW, ...opt });

describe("要る範囲", () => {
  it("the period, open towards today, is all that is needed", () => {
    expect(want("7d")).toEqual({ time: "", exact: [["2026-12-15", ""]], recent: [["2026-09-23", ""]], low: "2026-09-23", whole: false });
    expect(want("2026-01-01~2026-01-31").exact).toEqual([["2026-01-01", "2026-01-31"]]);
    expect(want("2026-01-01~2026-01-31").recent).toEqual([["2026-01-01", "2026-01-31"], ["2026-09-23", ""]]);
    expect(want("~2026-01-31").exact).toEqual([["", "2026-01-31"]]);
    // 期間なし・すべて・今日までずっと
    for (const p of ["", "all", "~2027-01-01"]) expect(want(p)).toMatchObject({ exact: null, recent: [["2026-09-23", ""]] });
    // 前の記録からの間隔を計算するデータは、期間の前の記録も要る（日時の差は要らない）
    const calc = (kind: "gap" | "diff") => ({ data: [data("SELECT * FROM CAT", { calc: [{ name: "x", kind, from: "ACQ", to: "ACQ", by: "", unit: "day" as const }] })] });
    expect([want("7d", layout([panel({})], calc("gap"))).exact, want("7d", layout([panel({})], calc("diff"))).exact]).toEqual([null, [["2026-12-15", ""]]]);
    // 期間で絞らないデータ・時刻の帯
    expect(want("7d", layout([panel({})], { data: [data("SELECT * FROM CAT", { time: "-" })] })).exact).toBeNull();
    expect(want("7d", layout([panel({})], { timebar: { step: "day", cumulative: false, ms: 1000 } })).exact).toBeNull();
  });

  it("the compared period, goals and picked days are needed too", () => {
    expect(want("7d", layout([panel({ kind: "number", compare: "prev" })])).exact).toEqual([["2026-12-08", ""]]);
    expect(want("7d", layout([panel({ kind: "number", compare: "year" })])).exact).toEqual([["2025-12-15", "2025-12-21"], ["2026-12-15", ""]]);
    // 期間を使わないパネルがあれば、期間の外も
    expect(want("7d", layout([panel({}), panel({ id: "q", kind: "calendar" })]))).toMatchObject({ exact: null, recent: [["2026-09-23", ""]] });
    const goal = panel({ kind: "goal", goal: { kind: "goal", time: "", value: "", target: 100, targetColumn: "", span: "year", method: "season", unit: "", digits: null } });
    expect(want("", layout([goal])).recent).toEqual([["2025-01-01", ""]]);
    expect(want("", undefined, { picks: [["2026-01-05", "2026-01-06"], ["", "2025-01-01"]] }).recent).toEqual([["2026-01-05", "2026-01-06"], ["2026-09-23", ""]]);
  });

  it("only panels that can reach the data count", () => {
    const links: DataLink[] = [{ from: "記録", fromColumn: "IMAGE_ID", to: "画像", toColumn: "IMG_ID" } as DataLink];
    const two = [data("SELECT * FROM CAT"), data("SELECT * FROM OBS", { name: "記録" })];
    const cal = panel({ id: "q", kind: "calendar", data: "記録", text: "SELECT * FROM 記録", link: "filter" });
    expect([...reach(cal, ["画像", "記録"], links)].sort()).toEqual(["画像", "記録"].sort());
    expect([...reach({ ...cal, link: "none" }, ["画像", "記録"], links)]).toEqual(["記録"]);
    expect(want("7d", layout([panel({}), cal], { data: two, links })).exact).toBeNull();
    expect(want("7d", layout([panel({}), cal], { data: two })).exact).toEqual([["2026-12-15", ""]]);
  });

  it("ranges are joined when they touch, and a read range covers what is inside", () => {
    expect(merged([["2026-02-01", "2026-02-10"], ["2026-01-01", "2026-01-31"], ["2026-03-01", ""], ["2026-05-01", "2026-05-02"]])).toEqual([["2026-01-01", "2026-02-10"], ["2026-03-01", ""]]);
    expect(contains([["2026-01-01", "2026-01-31"]], [["2026-01-01", ""]])).toBe(false);
    expect(contains([["2026-01-01", ""]], [["2026-01-01", "2026-01-31"], ["2026-05-01", ""]])).toBe(true);
    expect(recentLabel([["2026-09-23", ""]], "2026-09-23")).toBe("直近 90 日");
    expect(recentLabel([["2026-01-01", ""]], "2026-09-23")).toBe("2026-01-01 から");
    expect(recentLabel([["2026-01-01", "2026-01-31"], ["2026-09-23", ""]], "2026-09-23")).toBe("直近 90 日と期間の中");
  });
});

describe("読む範囲", () => {
  it("the catalog is read for the period only, with the same rows", async () => {
    const fake = world();
    const sql = "SELECT * FROM CAT";
    const w = want("7d");
    const a = await read(fake, sql, w);
    expect(a.where.CAT).toBe("ACQ >= TIMESTAMP '2026-12-14 00:00:00'");
    expect(a.rows.CAT).toBe(7);
    expect(a.span).toMatchObject({ by: "ACQ", timeBy: "ACQ", recent: "" });
    // 自動の日時の列は撮像日時（先にある REGISTERED_AT ではない）
    expect(a.time).toBe("ACQ");
    const all = await read(fake, sql, { ...want("all"), whole: true });
    expect([all.rows.CAT, all.span]).toEqual([400, undefined]);
    const inside = (r: typeof a) => r.answer.rows.filter((x) => String(x[4]).slice(0, 10) >= "2026-12-15").length;
    expect(inside(a)).toBe(7);
    expect(inside(all)).toBe(7);
    expect(periodWhere("ACQ", "7d", NOW)).toContain("2026-12-15");
  });

  it("without a period or a condition, the last 90 days only", async () => {
    const fake = world();
    for (const sql of ["SELECT * FROM CAT", "SELECT * FROM CAT WHERE DELETED_AT IS NULL", "SELECT * FROM CAT WHERE (:from = '' OR ACQ >= :from)", "WITH x AS (SELECT * FROM CAT) SELECT * FROM x",
      "SELECT c.*, o.KIND FROM CAT c LEFT JOIN OBS o ON o.IMAGE_ID = c.IMG_ID", "SELECT * FROM CAT WHERE upper(SENSOR) IN ('A', 'B')"]) {
      const a = await read(fake, sql, want("all"), { from: "" });
      expect([sql, a.rows.CAT, a.span?.recent]).toEqual([sql, 90, "直近 90 日"]);
      expect((await read(fake, sql, { ...want("all"), whole: true }, { from: "" })).rows.CAT).toBe(400);
    }
    // 選んだ時刻の日の始まりから
    expect(recentWhere("ACQ", [["2026-09-23", ""], ["2026-01-01", "2026-01-31"]])).toBe("(ACQ >= TIMESTAMP '2026-09-22 15:00:00') OR (ACQ >= TIMESTAMP '2025-12-31 15:00:00' AND ACQ < TIMESTAMP '2026-01-31 15:00:00')");
    setZone("utc");
    expect(recentWhere("ACQ", [["2026-09-23", ""]])).toBe("ACQ >= TIMESTAMP '2026-09-23 00:00:00'");
  });

  it("a condition of its own is answered as written", async () => {
    const fake = world();
    const rows = async (sql: string, values: Record<string, unknown> = {}) => { const a = await read(fake, sql, want("all"), values); return [a.rows.CAT, a.span]; };
    expect(await rows("SELECT * FROM CAT WHERE SENSOR = 'A'")).toEqual([200, undefined]);
    expect(await rows("SELECT * FROM CAT WHERE (:s = '' OR SENSOR = :s)", { s: "B" })).toEqual([200, undefined]);
    expect((await rows("SELECT * FROM CAT WHERE ACQ < '2026-01-01'"))[1]).toBeUndefined();
    // サーバーへ送れない撮像日時の条件（書いたとおりに答えるため、直近だけにしない）
    expect(await rows("SELECT * FROM CAT WHERE substr(ACQ, 6, 2) = '01'")).toEqual([400, undefined]);
    expect(await rows("WITH x AS (SELECT * FROM CAT WHERE substr(ACQ, 6, 2) = '01') SELECT * FROM x")).toEqual([400, undefined]);
    expect(await rows("WITH x AS (SELECT ACQ AS T FROM CAT) SELECT * FROM x WHERE T <> '2026-01-01'")).toEqual([400, undefined]);
    expect(await rows("WITH x AS (SELECT substr(ACQ, 6, 2) AS M FROM CAT) SELECT * FROM x WHERE M = '01'")).toEqual([400, undefined]);
    // 月の条件は、その月（と前後 1 日）だけ
    for (const sql of ["SELECT * FROM CAT WHERE substr(ACQ, 1, 7) = '2026-01'", "WITH x AS (SELECT strftime('%Y-%m', ACQ) AS M FROM CAT) SELECT * FROM x WHERE M = '2026-01'"]) {
      expect([sql, ...(await rows(sql))]).toEqual([sql, 33, undefined]);
    }
    // 送れる条件は、WITH の中に書いても外に書いても（PC の文字と時点のずれの分、1 日広く）
    const early = (await rows("SELECT * FROM CAT WHERE ACQ < '2026-01-01'"))[0] as number;
    expect(early).toBeLessThan(60);
    for (const sql of ["WITH x AS (SELECT * FROM CAT WHERE ACQ < '2026-01-01') SELECT * FROM x", "WITH x AS (SELECT ACQ AS T FROM CAT) SELECT * FROM x WHERE T < '2026-01-01'",
      "SELECT * FROM (SELECT substr(ACQ, 1, 10) AS D FROM CAT) WHERE D < '2026-01-01'"]) expect([sql, ...(await rows(sql))]).toEqual([sql, early, undefined]);
    // ほかの表の値で読む画像が決まる
    expect(await rows("SELECT c.IMG_ID FROM OBS o JOIN CAT c ON c.IMG_ID = o.IMAGE_ID")).toEqual([4, undefined]);
    // 画像カタログのない問い
    expect((await read(fake, "SELECT * FROM OBS", want("all"))).span).toBeUndefined();
    expect(conditioned("SELECT ACQ FROM CAT GROUP BY ACQ", "ACQ")).toBe(false);
    expect(conditioned('SELECT * FROM (SELECT * FROM CAT WHERE x = 1 AND (y OR "acq" > 1)) ORDER BY 1', "ACQ")).toBe(true);
  });

  it("sql that gathers rows or reads two catalogs falls back to the recent days and the period", async () => {
    const fake = world();
    const w = want("2026-01-01~2026-01-31");
    const count = await read(fake, "SELECT substr(ACQ, 1, 7) AS M, COUNT(*) AS N FROM CAT GROUP BY 1", w);
    expect([count.rows.CAT, count.span?.recent, count.span?.timeBy]).toEqual([121, "直近 90 日と期間の中", ""]);
    // 日ごとにまとめた日の列は、期間で絞っても答えが同じ
    const daily = await read(fake, 'SELECT substr(ACQ, 1, 10) AS "日", COUNT(*) AS N FROM CAT GROUP BY 1', w);
    expect([daily.time, daily.rows.CAT, daily.span?.recent, daily.span?.timeBy]).toEqual(["日", 33, "", "ACQ"]);
    const last = await read(fake, "SELECT MAX(ACQ) AS ACQ FROM CAT", w);
    expect([last.rows.CAT, last.span?.timeBy]).toEqual([121, ""]);
    const two = await read(fake, "SELECT IMG_ID, ACQ FROM CAT UNION ALL SELECT IMG_ID, ACQ FROM CAT2", w);
    expect(two.rows).toEqual({ CAT: 121, CAT2: 121 });
    // 名前を変えた列・選んだ日時の列でも、期間の中だけ
    const named = await read(fake, 'SELECT c.IMG_ID, c.ACQ AS "撮像日時", (SELECT COUNT(*) FROM OBS o WHERE o.IMAGE_ID = c.IMG_ID) AS N FROM CAT c', w);
    expect([named.time, named.rows.CAT, named.span?.recent]).toEqual(["撮像日時", 33, ""]);
    const by = await read(fake, "SELECT * FROM CAT", { ...w, time: "REGISTERED_AT" });
    expect([by.rows.CAT, by.span?.by]).toEqual([0, "REGISTERED_AT"]);
  });

  it("a table with a time column of its own is read for the period only, and never for the recent days", async () => {
    const fake = world();
    const w = { ...want("2026-06-01~2026-06-30"), time: "AT" };
    const all = (await read(fake, "SELECT * FROM OBS", want("all"))).rows.OBS;
    const a = await read(fake, "SELECT * FROM OBS", w);
    expect(a.where.OBS).toBe("AT >= TIMESTAMP '2026-05-31 00:00:00' AND AT < TIMESTAMP '2026-07-02 00:00:00'");
    expect(a.span).toMatchObject({ by: "AT", timeBy: "AT", recent: "" });
    expect([all, a.rows.OBS]).toEqual([4, 1]);
    // 期間がない・日時の列が決まっていない・まとめた後の列・rowid を使う SQL は、今までどおりすべて
    for (const [sql, x] of [["SELECT rowid AS R, AT FROM OBS", w], ["SELECT * FROM OBS", { ...want("all"), time: "AT" }], ["SELECT * FROM OBS", want("2026-06-01~2026-06-30")], ["SELECT MAX(AT) AS AT FROM OBS", w]] as const) {
      const b = await read(fake, sql, x);
      expect([sql, b.rows.OBS, b.span]).toEqual([sql, all, undefined]);
    }
    // 直近だけにする画像カタログがあれば、そちらを（読んだ範囲は 1 つだけ覚える）
    const both = await read(fake, "SELECT o.AT, (SELECT COUNT(*) FROM CAT) AS N FROM OBS o", w);
    expect([both.rows.OBS, both.rows.CAT, both.span?.by]).toEqual([all, 120, "ACQ"]);
  });

  it("what the server refuses is read as before, and is not called recent", async () => {
    const fake = world();
    const answer = fake.answer.bind(fake);
    fake.answer = (url, form) => ((form.where ?? "").includes("TIMESTAMP") ? { error: { code: 400, message: "Unable to perform query." } } : answer(url, form));
    const a = await read(fake, "SELECT * FROM CAT", want("7d"));
    expect([a.rows.CAT, a.span]).toEqual([400, undefined]);
  });

  it("the period is read again only when it grows out of what was read", async () => {
    const fake = world();
    const sql = "SELECT * FROM CAT";
    const month = want("30d");
    const { span } = await read(fake, sql, month);
    for (const p of ["30d", "7d", "today", "2026-12-01~2026-12-05"]) expect([p, covered(span, month, want(p))]).toEqual([p, true]);
    for (const p of ["90d", "all", "", "2026-01-01~2026-12-05"]) expect([p, covered(span, month, want(p))]).toEqual([p, false]);
    const all = want("all");
    const recent = (await read(fake, sql, all)).span;
    for (const p of ["90d", "7d", "all"]) expect([p, covered(recent, all, want(p))]).toEqual([p, true]);
    for (const p of ["thisYear", "2026-01-01~2026-01-05"]) expect([p, covered(recent, all, want(p))]).toEqual([p, false]);
    expect(covered(recent, all, want("all", undefined, { whole: true }))).toBe(false);
    expect(covered(undefined, all, want("thisYear"))).toBe(true);
    // 日付が変わっても、読み直さない（始まりが後ろへ動くだけ）
    expect(covered(recent, all, want("all", undefined, { now: NOW + 86400000 }))).toBe(true);
  });

  it("sparql reads the recent days, unless it filters by the acquired time", () => {
    const fields = [{ name: "ACQ", type: T }];
    const w = directWant(false, NOW);
    const of = (text: string, attributes: string[], x = w) => { const n = sparqlNarrower(text, new Set(attributes), x); return [n.narrow(TABLES[0], { fields }), n.span()?.recent]; };
    expect(of("SELECT * { ?a a 種類:画像 }", [])).toEqual(["ACQ >= TIMESTAMP '2026-09-22 15:00:00'", "直近 90 日"]);
    expect(of("SELECT * { ?a 属性:ACQ ?t FILTER(?t < '2026') }", ["ACQ"])).toEqual(["", undefined]);
    expect(of("SELECT * { ?a a 種類:画像 }", [], directWant(true, NOW))).toEqual(["", undefined]);
    expect(sparqlNarrower("", new Set(), w).narrow(TABLES[2], { fields })).toBe("");
    expect(valueText(NOW)).toBe("2026-12-21 12:00:00");
  });
});

describe("結果の列", () => {
  const tables = [{ name: "CAT", columns: [col("IMG_ID"), col("ACQ"), col("SENSOR")] }, { name: "OBS", columns: [col("IMAGE_ID"), col("SENSOR")] }];
  const of = (sql: string) => { const o = outputsOf(sql, tables); return o && Object.fromEntries([...o].map(([k, v]) => [k, v && `${v[1]}.${v[2]}`])); };
  it("which column of which table a result column is", () => {
    expect(of("SELECT * FROM CAT ORDER BY ACQ")).toEqual({ img_id: "CAT.IMG_ID", acq: "CAT.ACQ", sensor: "CAT.SENSOR" });
    expect(of("SELECT DISTINCT c.*, o.IMAGE_ID x, ACQ || '' AS ACQ, upper(o.SENSOR) s FROM CAT c, OBS o")).toEqual({ img_id: "CAT.IMG_ID", acq: null, sensor: "CAT.SENSOR", x: "OBS.IMAGE_ID", s: null });
    expect(of("SELECT * FROM CAT JOIN OBS ON 1 = 1")!.sensor).toBeNull();
    expect(of("SELECT SENSOR FROM CAT JOIN OBS ON 1 = 1")).toEqual({ sensor: null });
    for (const sql of ["SELECT MAX(ACQ) AS ACQ FROM CAT", "SELECT ACQ FROM CAT LIMIT 5", "SELECT MIN(IMG_ID), ACQ FROM CAT GROUP BY SENSOR", "SELECT ACQ, ROW_NUMBER() OVER (ORDER BY ACQ) n FROM CAT",
      "SELECT ACQ FROM CAT UNION SELECT ACQ FROM CAT", "SELECT * FROM CAT WHERE ACQ = (SELECT MAX(ACQ) FROM CAT)", "WITH x AS (SELECT ACQ FROM CAT LIMIT 9) SELECT * FROM x",
      "WITH x AS (SELECT * FROM CAT) SELECT a.ACQ FROM x a, x b", "SELECT * FROM CAT RIGHT JOIN OBS ON IMAGE_ID = IMG_ID"]) expect([sql, of(sql)?.acq ?? null]).toEqual([sql, null]);
    expect(of("SELECT * FROM (CAT JOIN OBS ON 1 = 1)")).toEqual({ img_id: "CAT.IMG_ID", acq: "CAT.ACQ", sensor: null, image_id: "OBS.IMAGE_ID" });
    expect(of("SELECT * FROM main.CAT")).toBeNull();
    // 月ごとの列は、日の範囲で絞るのと同じにならない
    expect(of("SELECT substr(ACQ, 1, 7) AS M, COUNT(*) AS N FROM CAT GROUP BY 1")).toEqual({ m: null, n: null });
    expect(of("SELECT ACQ, ROW_NUMBER() OVER (PARTITION BY ACQ ORDER BY IMG_ID) n FROM CAT")).toEqual({ acq: "CAT.ACQ", n: null });
    for (const sql of ["SELECT ACQ FROM CAT GROUP BY 1", "WITH x AS (SELECT * FROM CAT) SELECT * FROM x", "SELECT * FROM (SELECT DISTINCT ACQ FROM CAT) ORDER BY 1", "WITH x(ACQ, N) AS (SELECT substr(ACQ, 1, 10), COUNT(*) FROM CAT GROUP BY 1) SELECT * FROM x"])
      expect([sql, of(sql)!.acq]).toEqual([sql, "CAT.ACQ"]);
    expect(of("SELECT ACQ, (SELECT COUNT(*) FROM OBS WHERE IMAGE_ID = IMG_ID) n FROM CAT")).toEqual({ acq: "CAT.ACQ", n: null });
  });
});

describe("はじめの共通の指標のデータ「画像と判読済み」（shared-first.ts の形）", () => {
  it("判読済みかを見る副問い合わせがあっても、画像カタログは期間の分だけを読む", async () => {
    const sql = 'SELECT i."OBJECTID", i."IMG_ID", i."ACQ",\n  CASE WHEN i."IMG_ID" IN (SELECT "IMAGE_ID" FROM OBS) THEN 1 ELSE 0 END AS "判読済み"\nFROM CAT i';
    const l = { ...layout([panel({})]), data: [data(sql, { time: "ACQ" })] };
    const got = await read(world(), sql, wantOf("画像", l, "30d", { now: NOW }));
    expect(got.rows.CAT).toBeLessThan(40);
    expect(got.rows.OBS).toBe(4);
    expect(got.answer.rows.filter((r) => r[3] === 1).length).toBe(2);
  });
});
