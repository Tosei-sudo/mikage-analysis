// 「どう見せたい？」: 生成 AI に見せるデータ・列・部品、部品と中身から作るパネル（どの部品も、問いが通り、グラフの列が結果にある）、
// MIKAGE の決まり（mikage/core/dashboard_propose.py）と同じ言葉・上限、MIKAGE への頼みと断り。
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import SCHEMA from "../../src/schema/mikage-schema.json";
import { Database, col, setSqlite } from "../../src/sql/engine";
import { quoteName } from "../../src/sql/text";
import { type Panel, type PanelKind, defaultLink, layoutValue, newLayout, parseLayout } from "../../src/dash/model";
import { BIN_WORDS, MAX_ASK, MEASURE_WORDS, type ProposePart, type Settings, askParts, askSettings, listsOf, prepare, proposePanel, proposeParts, proposeTitle, settingRows, usedColumns } from "../../src/dash/propose";
import { type AskData, MAX_ASK_DATA, type OwnData, STANDARD, askData, dataFor } from "../../src/dash/propose-data";
import { Resolver, type TableInfo } from "../../src/dash/templates";
import { obsData } from "../../src/dash/templates-parts";

type Field = { name: string; role?: string | null; type: string };
const TABLES = SCHEMA.tables as unknown as Record<string, { geometry: string | null; fields: Field[] }>;
const table = (kind: string): TableInfo => ({ name: kind, kind, roles: {}, columns: [{ name: "OBJECTID" }, ...(TABLES[kind].geometry ? [{ name: "SHAPE" }] : []), ...TABLES[kind].fields.map((f) => ({ name: f.name }))] });
const KINDS = Object.keys(TABLES);
const every = new Resolver(KINDS.map(table));
const infos = KINDS.map((kind) => ({ name: kind, kind }));

const NUMBERS = new Set(["DOUBLE", "FLOAT", "LONG", "SHORT", "INTEGER"]);
/** 表ごとに 12 行（日時は 1 日おき、数は 1〜、文字は 3 種類）。消した記録はなし。 */
function fake(db: Database, kind: string): void {
  const t = TABLES[kind];
  const cols = ["OBJECTID", ...(t.geometry ? ["SHAPE"] : []), ...t.fields.filter((f) => f.name !== "OBJECTID" && f.name !== "SHAPE").map((f) => f.name)];
  const typeOf = new Map(t.fields.map((f) => [f.name, f]));
  const value = (c: string, i: number) => {
    const f = typeOf.get(c);
    if (c === "OBJECTID") return i + 1;
    if (c === "SHAPE") return t.geometry === "POLYGON" ? `POLYGON ((${i} 0, ${i + 1} 0, ${i + 1} 1, ${i} 1, ${i} 0))` : `POINT (${130 + i} 35)`;
    if (f?.role === "deleted") return null;
    if (f?.type === "DATE") return `2026-${String((i % 3) + 10)}-${String(i + 1).padStart(2, "0")} 0${i % 10}:00:00`;
    if (NUMBERS.has(f?.type ?? "")) return (i % 4) + 1;
    return c === "KIND" ? ["船舶 > 艦艇", "船舶 > 貨物船", "航空機"][i % 3] : `${c}${i % 3}`;
  };
  db.add(kind, cols.map((c) => col(c, c === "OBJECTID" || NUMBERS.has(typeOf.get(c)?.type ?? "") ? "REAL" : "TEXT")), Array.from({ length: 12 }, (_x, i) => cols.map((c) => value(c, i))) as never);
}

let db: Database;
beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  db = new Database();
  for (const k of KINDS) fake(db, k);
});

const blank = (kind: PanelKind): Panel => ({
  id: "p1", kind, title: "", x: 0, y: 0, w: 4, h: 4, lang: "sql", text: "", chart: null, map: [], number: null, body: "", script: "", pick: null, data: "", link: defaultLink(kind), build: null,
});
const context = (data: AskData[], tables = KINDS) => ({ tables: new Set(tables), data, mikage: { on: true, views: true, words: true } });
const partsOf = (data: AskData[]) => proposeParts(context(data));
const named = (parts: ProposePart[], name: string) => parts.find((p) => p.name === name)!;

/** 部品の欄を、選べるもののはじめで埋める（MIKAGE の _options と同じ決まり。n: 何番目のものを選ぶか）。 */
function filled(part: ProposePart, d: AskData, n = 0): Settings {
  const s: Settings = { data: d.name };
  const usual = { column: ["text", "date", "number"], x: ["number"], y: ["number"], group: ["text", "date"], split: ["text"] } as Record<string, string[]>;
  const at = <T,>(list: T[]) => list[Math.min(n, list.length - 1)];
  for (const f of part.fields) {
    const of = d.columns.filter((c) => (f.kinds ?? usual[f.id] ?? []).includes(c.kind as never));
    const kindOf = (name?: string) => d.columns.find((c) => c.name === name)?.kind;
    if (f.id === "choice") s.choice = at(f.options!);
    else if (f.id === "bin") { if (kindOf(s.group) === "date") s.bin = at(BIN_WORDS)[0]; }
    else if (f.id === "measure") s.measure = d.columns.some((c) => c.kind === "number") ? at(MEASURE_WORDS)[0] : "件数";
    else if (f.id === "of") { if (s.measure !== "件数") s.of = (s.measure === "種類の数" ? d.columns.find((c) => c.kind === "text" && c.name !== s.group) : d.columns.find((c) => c.kind === "number"))?.name; }
    else if (f.id === "split") s.split = of.find((c) => c.name !== s.group)?.name;
    else if (f.id === "y") s.y = of.find((c) => c.name !== s.x)?.name;
    else s[f.id] = at(of).name;
  }
  return Object.fromEntries(Object.entries(s).filter(([, v]) => v)) as Settings;
}

describe("生成 AI に見せるデータ", () => {
  it("設定ファイルにある MIKAGE の表を、画面の言葉の列で（ない列・ID は見せない）", () => {
    const data = askData(every, [], infos);
    expect(data.map((d) => d.name)).toEqual(STANDARD.map((s) => s.name));
    const obs = data[0];
    expect(obs.columns.slice(0, 4)).toEqual([
      { name: "撮像日時", column: "IMAGE_TIME", kind: "date" }, { name: "地名", column: "地名", kind: "text" }, { name: "大分類", column: "大分類", kind: "text" }, expect.objectContaining({ column: "KIND", kind: "text" }),
    ]);
    expect(obs.shape).toBe("point");
    for (const d of data) {
      expect(new Set(d.columns.map((c) => c.name)).size, d.name).toBe(d.columns.length);
      expect(d.columns.length, d.name).toBeGreaterThan(1);
    }
    // 表の一部だけの設定ファイル: その表だけ。地名の表がなければ地名の列も出さない
    const few = askData(new Resolver([table("TBL_OBSERVATION")]), [], [infos.find((t) => t.kind === "TBL_OBSERVATION")!]);
    expect(few.map((d) => d.name)).toEqual(["観測記録"]);
    expect(few[0].columns.map((c) => c.name)).not.toContain("地名");
  });
  it("どのデータの問いも通り、見せた列がその答えにある（地名・大分類は選んだときだけ付ける）", () => {
    for (const d of askData(every, [], infos)) {
      const def = d.made!(d.columns.map((c) => c.column));
      const a = db.run(def.text);
      expect(a.rows.length, d.name).toBe(12);
      for (const c of d.columns) expect(a.columns, `${d.name} ${c.name}`).toContain(c.column);
    }
    const obs = askData(every, [], infos)[0];
    expect(obs.made!(["KIND"]).text).toBe(obsData(every, "観測記録").text);
    const more = db.run(obs.made!(["地名", "大分類"]).text);
    const root = more.columns.indexOf("大分類");
    expect(new Set(more.rows.map((r) => r[root]))).toEqual(new Set(["船舶", "航空機"]));
  });
  it("ダッシュボードのデータ: 同じ表をそのまま読むものは MIKAGE の表と 1 つに、集計したものは別に", () => {
    const own = (name: string, text: string, columns: string[]): OwnData => ({ def: { name, lang: "sql", text, key: "" }, columns, kinds: { N: "number" } });
    const plain = own("記録", obsData(every, "x").text, table("TBL_OBSERVATION").columns.map((c) => c.name));
    const counted = own("数", "SELECT KIND, COUNT(*) AS N FROM TBL_OBSERVATION GROUP BY 1", ["KIND", "N"]);
    const data = askData(every, [plain, counted], infos);
    expect(data.map((d) => d.name).slice(0, 2)).toEqual(["数", "観測記録"]);
    expect(data[0].columns).toEqual([{ name: "種別", column: "KIND", kind: "other" }, { name: "N", column: "N", kind: "number" }]);
    const obs = data[1];
    expect(dataFor(obs, ["KIND"], [plain, counted], every)).toEqual({ had: "記録", add: null });
    // 地名はそのデータにないので、地名（と大分類）を付けたデータを足す。次からはそのデータも同じ「観測記録」で、大分類にも使う
    const placed = dataFor(obs, ["地名"], [plain, counted], every).add!;
    expect(placed.text).toContain('AS "地名"');
    const owns = [plain, own("観測記録", placed.text, [...plain.columns, "大分類", "地名"])];
    const again = askData(every, owns, infos)[0];
    expect([again.name, again.table]).toEqual(["観測記録", "TBL_OBSERVATION"]);
    expect(dataFor(again, ["KIND", "大分類"], owns, every)).toEqual({ had: "観測記録", add: null });
    expect(dataFor(again, ["KIND"], owns, every)).toEqual({ had: "記録", add: null });
    expect(dataFor(data[0], ["N"], [plain, counted], every)).toEqual({ had: "数", add: null });
    // 絞った問い・同じ名前の別の問いは、別のもの
    const narrowed = own("観測記録", "SELECT * FROM TBL_OBSERVATION WHERE KIND = '航空機'", ["KIND"]);
    const both = askData(every, [narrowed], infos);
    expect(both.map((d) => d.name).slice(0, 2)).toEqual(["観測記録", "観測記録2"]);
    expect(dataFor(both[1], [], [narrowed], every).add!.name).toBe("観測記録2");
  });
});

describe("提案する部品と中身", () => {
  it("今「パネルを追加」に出ているものだけ（表・MIKAGE の窓口・ミカゲと話すの設定）。名前は重ならない", () => {
    const data = askData(every, [], infos);
    const all = partsOf(data).map((p) => p.name);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(expect.arrayContaining(["棒グラフ", "地図", "動静表", "ファネル", "衛星の位置", "雲量マップ", "条件（分類のツリー）"]));
    for (const p of partsOf(data)) expect(p.about.length, p.name).toBeGreaterThan(5);
    const r = new Resolver([table("TBL_ALERT_LOG")]);
    const few = proposeParts({ tables: new Set(["TBL_ALERT_LOG"]), data: askData(r, [], [{ name: "TBL_ALERT_LOG", kind: "TBL_ALERT_LOG" }]), mikage: { on: false, views: false, words: false } });
    const names = few.map((p) => p.name);
    expect(names).toContain("棒グラフ");
    for (const n of ["散布図", "地図", "動静表", "ファネル", "タイムライン（ガントチャート）", "衛星の位置", "画像のカード", "ミカゲと話す"]) expect(names, n).not.toContain(n);
    expect(few.find((p) => p.id === "calendar")!.fields[0].options).toEqual(["通報"]);
  });
  const OWN_WAY = new Set(["funnel", "timeline", "calendar", "masterCard", "satStatus", "satPositions", "imageCards", "quicklook", "sky", "overlays"]);

  it("データの項目と値から作る部品: どのデータでも問いが通り、グラフの列が結果にあり、保存の形を通る", () => {
    const data = askData(every, [], infos);
    let made = 0;
    for (const part of partsOf(data)) {
      for (const d of part.fits ? data.filter(part.fits) : [undefined]) {
        for (const n of [0, 2]) {
          const s = d ? filled(part, d, n) : {};
          const cols = usedColumns(d, s);
          const def = d?.made?.(cols);
          const world = new Database();
          let columns: string[] = [];
          if (def) {
            const a = db.run(def.text);
            columns = a.columns;
            world.add("記録", columns.map((c, i) => col(c, a.rows.some((r) => typeof r[i] === "number") ? "REAL" : "TEXT")), a.rows as never);
          }
          const p = proposePanel(part, s, d, d ? "記録" : "", blank, columns);
          const at = `${part.name}（${d?.name ?? ""} ${n}）`;
          // 足し方が別にある部品（propose-add.ts）のほかは、どれもパネルになる
          if (!p) {
            expect(OWN_WAY.has(part.id) || part.id.includes(":"), at).toBe(true);
            continue;
          }
          made++;
          if (p.kind === "text") continue;
          expect(p.title, at).toBe(proposeTitle(part, s));
          expect(p.title, at).not.toMatch(/undefined|の$|^$/);
          const a = world.run(p.text);
          expect(a.rows.length, at).toBeGreaterThan(0);
          const c = p.chart;
          if (c) for (const x of [c.x, ...c.ys, c.color, ...(c.levels ?? [])].filter(Boolean)) expect(a.columns, `${at} ${x}`).toContain(x);
          for (const l of p.map) for (const x of [l.color, l.group, l.time].filter(Boolean)) expect(a.columns, `${at} ${x}`).toContain(x);
          const problems: string[] = [];
          const back = parseLayout(layoutValue({ ...newLayout(), data: [{ name: "記録", lang: "sql", text: def?.text ?? "SELECT 1", key: "" }], panels: [p] }), problems);
          expect(problems, at).toEqual([]);
          expect(back.panels[0].text, at).toBe(p.text);
        }
      }
    }
    expect(made).toBeGreaterThan(300);
  }, 60_000);
  it("言葉どおりの形: 月ごとの折れ線・内訳の積み上げ・地図の色分け・組の題と行", () => {
    const data = askData(every, [], infos);
    const parts = partsOf(data);
    const obs = data[0];
    const make = (name: string, s: Settings) => proposePanel(named(parts, name), { data: "観測記録", ...s }, obs, "観測記録", blank, ["OBJECTID", "SHAPE", "KIND", "IMAGE_TIME", "LENGTH_M"])!;
    const line = make("折れ線グラフ", { group: "撮像日時", bin: "月ごと", measure: "平均", of: "長さ", split: "地名" });
    expect([line.title, line.chart!.kind, line.chart!.color, line.build!.time, line.build!.measure]).toEqual(["月ごとの観測記録の長さの平均（地名別）", "line", "地名", "month", "avg"]);
    const stacked = make("積み上げ棒グラフ", { group: "地名", measure: "件数", split: "大分類" });
    expect([stacked.title, stacked.chart!.kind, stacked.chart!.opts?.stack]).toEqual(["地名ごとの観測記録の件数（大分類別）", "bar", "stack"]);
    const map = make("地図", { split: "種別" });
    expect([map.map[0].draw, map.map[0].color, map.title]).toEqual(["point", "KIND", "観測記録の地図（種別別）"]);
    expect(make("地図", {}).map).toEqual([]);
    const cross = make("クロス集計表", { group: "地名", measure: "件数", split: "大分類" });
    expect(cross.cross).toMatchObject({ rows: [{ column: "地名" }], cols: [{ column: "大分類" }], values: [{ measure: "count", of: "" }] });
    expect(make("条件（日付の範囲）", { column: "撮像日時" }).selector).toMatchObject({ column: "IMAGE_TIME", mode: "date" });
    expect(make("目標・見通し", { column: "撮像日時" }).goal!.time).toBe("IMAGE_TIME");
    expect(make("カレンダーヒート", { group: "撮像日時" }).text).toBe(`SELECT ${quoteName("OBJECTID")}, ${quoteName("IMAGE_TIME")} FROM ${quoteName("観測記録")}`);
    expect(settingRows(named(parts, "折れ線グラフ"), { data: "観測記録", group: "撮像日時", bin: "月ごと", measure: "平均", of: "長さ", split: "地名" }))
      .toEqual([["データ", "観測記録"], ["項目", "撮像日時（月ごと）"], ["値", "長さの平均"], ["色分け", "地名"]]);
    // 項目のない表は、記録の一覧
    expect([make("表", { measure: "件数" }).title, settingRows(named(parts, "表"), { data: "観測記録", measure: "件数" })]).toEqual(["観測記録の一覧", [["データ", "観測記録"]]]);
  });
});

describe("MIKAGE との約束", () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (body: unknown, status = 200) => {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    });
    return sent;
  };
  it("頼みと一覧を送り、答えの名前を部品に戻す。中身は部品の欄とそれに使えるデータだけを送る", async () => {
    const data = askData(every, [], infos);
    const parts = partsOf(data);
    let sent = reply({ picks: ["棒グラフ", "ない部品", "表"] });
    expect((await askParts("種別ごと", parts, data)).map((p) => p.name)).toEqual(["棒グラフ", "表"]);
    expect(sent[0]).toEqual({ url: "mikage/propose", body: { question: "種別ごと", ...listsOf(parts, data) } });
    sent = reply({ settings: { data: "撮像依頼", x: "A", bad: 3 } });
    expect(await askSettings("q", named(parts, "地図"), parts, data)).toEqual({ data: "撮像依頼", x: "A" });
    expect(sent[0].body).toMatchObject({ part: "地図", fields: [{ id: "split" }] });
    expect(sent[0].body.among).toEqual(data.filter((d) => d.placed).map((d) => d.name));
    sent = reply({ settings: {} });
    await askSettings("q", named(parts, "タイムライン（ガントチャート）"), parts, data);
    expect(sent[0].body.among).toEqual([]);
  });
  it("断りは MIKAGE の理由のまま。先読みは失敗しても何も出さない", async () => {
    reply({ error: { message: "ほかの提案を作成中（少し待って再実行）" } });
    await expect(askParts("q", [], [])).rejects.toThrow("ほかの提案を作成中");
    reply({ error: { message: "ない" } }, 404);
    await expect(askParts("q", [], [])).rejects.toThrow("この MIKAGE にない機能");
    reply("<html>", 502);
    await expect(askParts("q", [], [])).rejects.toThrow("502");
    await expect(prepare([], [])).resolves.toBeUndefined();
  });
  const file = join(resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH")), "mikage", "core", "dashboard_propose.py");
  it.runIf(existsSync(file))("まとめ方・集計の言葉と欄の名前、数と長さの上限が MIKAGE と同じ", () => {
    const text = readFileSync(file, "utf8");
    const bins = text.match(/^BINS = \((.*)\)$/m)![1].match(/"[^"]+"/g)!.map((x) => x.slice(1, -1));
    expect(BIN_WORDS.map(([w]) => w)).toEqual(bins);
    expect(MEASURE_WORDS.map(([w]) => w)).toEqual(["件数", "種類の数", ...text.match(/^MEASURES = \(COUNT, DISTINCT, (.*)\)$/m)![1].match(/"[^"]+"/g)!.map((x) => x.slice(1, -1))]);
    const fields = [...text.match(/^FIELDS = \{(.*)\}$/m)![1].matchAll(/"(\w+)": /g)].map((m) => m[1]);
    const data = askData(every, [], infos);
    const parts = partsOf(data);
    for (const p of parts) for (const f of p.fields) expect(fields, p.name).toContain(f.id);
    expect(text).toContain(`MAX_QUESTION = ${MAX_ASK}\n`);
    const [maxParts, maxData, maxColumns] = text.match(/^MAX_PARTS, MAX_DATA, MAX_COLUMNS = (\d+), (\d+), (\d+)$/m)!.slice(1).map(Number);
    expect(parts.length).toBeLessThanOrEqual(maxParts);
    expect(MAX_ASK_DATA).toBeLessThanOrEqual(maxData);
    for (const d of data) expect(d.columns.length).toBeLessThanOrEqual(maxColumns);
    // 部品の説明が途中で切れない
    const maxAbout = Number(text.match(/^MAX_NAME, MAX_ABOUT = \d+, (\d+)$/m)![1]);
    for (const p of parts) expect(p.about.length, p.name).toBeLessThanOrEqual(maxAbout);
  });
});
