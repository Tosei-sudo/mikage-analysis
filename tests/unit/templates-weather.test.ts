// テンプレート「天気ボード」の問い: 週間・3 時間ごとの天気（北から順）、雲量の移り変わり（地域の平均）、次に晴れる日。
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import sqlite3InitModule, { type SqlValue } from "@sqlite.org/sqlite-wasm";
import { DataStore } from "../../src/dash/data";
import { layoutValue, newLayout, parseLayout } from "../../src/dash/model";
import { Resolver } from "../../src/dash/templates";
import { WEATHER_TEMPLATES } from "../../src/dash/templates-weather";
import { type PointForecast, setCloudOpener, withClouds } from "../../src/orbit/cloud-point";
import { Database, col, setSqlite } from "../../src/sql/engine";

const HOUR = 3600_000;
/** 日本時間 2026-12-23（水）13:20。 */
const NOW = Date.UTC(2026, 11, 23, 4, 20);
/** 日本時間 2026-12-23 0:00。 */
const DAY0 = Date.UTC(2026, 11, 22, 15);

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});
beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }); });
afterEach(() => {
  setCloudOpener(null);
  vi.useRealTimers();
});

const columns = ["OBJECTID", "NAMED_AREA_ID", "NAME", "AREA_USE", "ACTIVE", "SHAPE"];
const box = (x: number, y: number) => `POLYGON ((${x} ${y}, ${x + 0.1} ${y}, ${x + 0.1} ${y + 0.1}, ${x} ${y + 0.1}, ${x} ${y}))`;
type Row = Record<string, SqlValue>;
const area = (id: string | null, name: string, x: number, y: number, patch: Row = {}): Row => ({ NAMED_AREA_ID: id, NAME: name, AREA_USE: "関心地域", ACTIVE: 1, SHAPE: box(x, y), ...patch });

/** cover(緯度, 日本時間の今日からの日, 時) = 雲量（%。null は値なし）。 */
async function open(areas: Row[], cover: (lat: number, day: number, hour: number) => number | null) {
  const made = WEATHER_TEMPLATES[0].make(new Resolver([{ name: "TBL_NAMED_AREA", kind: "TBL_NAMED_AREA", roles: {}, columns: columns.map((name) => ({ name })) }]));
  const db = new Database();
  db.add("TBL_NAMED_AREA", columns.map((c) => col(c, c === "OBJECTID" || c === "ACTIVE" ? "INTEGER" : "TEXT")), areas.map((r, i) => columns.map((c) => (c === "OBJECTID" ? i + 1 : r[c] ?? null))));
  const store = new DataStore();
  for (const d of made.data) store.load(d.name, db.run(d.text));
  const times = Array.from({ length: 24 * 10 }, (_, i) => DAY0 + i * HOUR);
  const forecast: PointForecast = { times, get: (_lon, lat, i) => cover(Math.floor(lat), Math.floor(i / 24), i % 24), fill: async () => "" };
  setCloudOpener(async () => forecast);
  const panel = async (id: string) => {
    const t = await withClouds(() => store.run(made.panels.find((p) => p.id === id)!.text, {}));
    return { columns: t.columns, rows: t.rows };
  };
  return { made, panel };
}

const NORTH = 43, MIDDLE = 35, SOUTH = 26;
const AREAS = [area("A1", "南", 127, SOUTH), area("A2", "北", 141, NORTH), area("A3", "中", 139, MIDDLE), area("A4", "使わない", 139, 40, { ACTIVE: 0 }), area("A5", "地名だけ", 139, 41, { AREA_USE: "地名" })];

describe("天気ボード", () => {
  it("週間の天気: 関心地域だけを北から順に、今日から 7 日の日中（9・12・15 時）の平均をアイコンと数字で", async () => {
    const o = await open(AREAS, (lat, day, hour) => (hour === 9 || hour === 12 || hour === 15 ? (lat === NORTH ? 100 - day * 10 : 10) : 99));
    const t = await o.panel("t4");
    expect(t.columns).toEqual(["地名", "今日", "明日", "明後日", "3 日後", "4 日後", "5 日後", "6 日後", "NAMED_AREA_ID"]);
    expect(t.rows.map((r) => r[0])).toEqual(["北", "中", "南"]);
    expect(t.rows[0]).toEqual(["北", "☁️ 100%", "☁️ 90%", "⛅ 80%", "⛅ 70%", "⛅ 60%", "🌤️ 50%", "🌤️ 40%", "A2"]);
    expect(t.rows[2].slice(1, 3)).toEqual(["☀️ 10%", "☀️ 10%"]);
  });
  it("今日・明日を 3 時間ごと（6〜18 時）に。予報のない時刻は空", async () => {
    const o = await open(AREAS, (_lat, day, hour) => (day === 1 && hour === 18 ? null : day * 24 + hour));
    const t = await o.panel("t5");
    expect(t.columns.slice(1, -1)).toEqual(["今日 6 時", "今日 9 時", "今日 12 時", "今日 15 時", "今日 18 時", "明日 6 時", "明日 9 時", "明日 12 時", "明日 15 時", "明日 18 時"]);
    expect(t.rows[0].slice(1, -1)).toEqual(["☀️ 6%", "☀️ 9%", "☀️ 12%", "☀️ 15%", "☀️ 18%", "🌤️ 30%", "🌤️ 33%", "🌤️ 36%", "🌤️ 39%", null]);
  });
  it("雲量の移り変わり: 今の 3 時間の枠から明後日の終わりまで、地域の平均", async () => {
    const o = await open(AREAS, (lat, day) => (lat === NORTH ? 90 : lat === MIDDLE ? 30 : 0) + day);
    const t = await o.panel("t6");
    expect(t.rows.length).toBe(4 + 8 + 8);
    expect([t.rows[0], t.rows[4], t.rows[19]]).toEqual([["23 日 12 時", 40], ["24 日 0 時", 41], ["25 日 21 時", 42]]);
  });
  it("次に晴れる日: 早い順。晴れる日がなければ「なし」と、いちばん雲の少ない日。管理番号のない地域も 1 つずつ", async () => {
    const cover = (lat: number, day: number) => (lat === NORTH ? [90, 60, 40, 70, 80, 80, 80][day] ?? 0 : lat === MIDDLE ? [90, 90, 20, 5, 90, 90, 90][day] ?? 0 : [90, 15, 90, 90, 90, 90, 90][day] ?? 0);
    const o = await open([...AREAS, area(null, "番号なし北", 141, NORTH), area(null, "番号なし南", 127, SOUTH)], cover);
    const t = await o.panel("t7");
    expect(t.rows.map((r) => r.slice(0, 3))).toEqual([
      ["南", "12/24（木） ☀️ 15%", "12/24（木） ☀️ 15%"],
      ["番号なし南", "12/24（木） ☀️ 15%", "12/24（木） ☀️ 15%"],
      ["中", "12/25（金） ☀️ 20%", "12/26（土） ☀️ 5%"],
      ["北", "なし", "12/25（金） 🌤️ 40%"],
      ["番号なし北", "なし", "12/25（金） 🌤️ 40%"],
    ]);
  });
  it("保存の形: 天気の絵の段と 30 分ごとの自動更新が残る", async () => {
    const { made } = await open(AREAS, () => 0);
    const l = parseLayout(layoutValue({ ...newLayout(), data: made.data, panels: made.panels, sky: [...made.sky!], refresh: made.refresh! }), []);
    expect([l.refresh, l.sky?.map((s) => s.art)]).toEqual([30, ["sun", "sunCloud", "cloudSun", "cloud"]]);
  });
});
