// 登録見込みと入手時間の試算（src/orbit の stations・delivery・delivery-trial・load の loadNetwork）: 稼働時間・地上局の選び方・
// 言葉と、設定ファイルの groundStations から 3 つの表を読むところ。計算の決まりが MIKAGE と同じことは tests/compare で。
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: {} as Record<string, Record<string, unknown>[]>, shapes: [] as string[], fail: "" }));
vi.mock("../../src/core/data.js", () => ({ S: { cfg: null } })); // 画面を読まない（設定ファイルだけ使う）
vi.mock("../../src/ui/sql/state", () => ({
  tables: { peek: () => Object.keys(state.rows).map((name, i) => ({ name, kind: name, at: "", roles: {}, url: `https://example.com/arcgis/rest/services/M/FeatureServer/${i}` })) },
  forgetTables: () => undefined,
  query: async (_: string, text: string, _vals: unknown, opt: { shape?: boolean }) => {
    const name = text.replace(/^SELECT \* FROM /, "").replace(/"/g, "");
    if (name === state.fail) throw new Error("表がない");
    if (opt.shape) state.shapes.push(name);
    const rows = state.rows[name], columns = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => c !== "SHAPE" || opt.shape);
    return { columns, rows: rows.map((r) => columns.map((c) => r[c] ?? null)) };
  },
}));

import { S } from "../../src/core/data.js";
import { type Route, best, deliverEach, nextOpen, spanText, wayTip } from "../../src/orbit/delivery";
import { type Flow, assumedShots, dayClock, deliverShots, firstAt, hourTicks, outKey, pathParts, typicalText } from "../../src/orbit/delivery-trial";
import { forgetSatellites, hasStations, loadNetwork, loadSatellites } from "../../src/orbit/load";
import { type ProcessStep, clockMinutes, hoursText, linksOf, stepsOf } from "../../src/orbit/stations";

const jst = (day: number, hour: number, minute = 0) => Date.UTC(2026, 11, day, hour - 9, minute); // 2026-12-26 は土曜
const step = (more: Partial<ProcessStep> = {}): ProcessStep => ({
  id: "STEP-000001", name: "検疫", order: 30, typical: 40, long: 90, satellite: "", system: "", station: "", kind: "", hours: [480, 1200], weekdays: false, source: "", ...more,
});
const route = (id: string, name: string, wait: number | null, steps: ProcessStep[]): Route => ({
  station: { id, name, lon: 140, lat: 35, minElevation: 5, operator: "", note: "" },
  link: { id, station: id, satellite: "SAT-000001", system: "", receive: 5, wait, waitLong: wait }, steps,
});

describe("工程の稼働時間", () => {
  it("時刻の書き方", () => {
    expect(["08:00", "9:30", "24:00", "10時", "１０：１５", "25:00", "800", "朝", ""].map(clockMinutes)).toEqual([480, 570, 1440, 600, 615, null, null, null, null]);
    expect([hoursText(step()), hoursText(step({ weekdays: true })), hoursText(step({ hours: null, weekdays: true })), hoursText(step({ hours: null }))])
      .toEqual(["08:00〜20:00", "平日 08:00〜20:00", "平日", ""]);
  });

  it("開いていればそのまま、閉まっていれば次に開くまで。日をまたぐ稼働時間・平日だけ", () => {
    expect(nextOpen(jst(25, 10), step())).toBe(jst(25, 10));
    expect(nextOpen(jst(25, 6), step())).toBe(jst(25, 8));
    expect(nextOpen(jst(25, 20), step())).toBe(jst(26, 8));
    expect(nextOpen(jst(25, 21), step({ weekdays: true }))).toBe(jst(28, 8));
    const night = step({ hours: [1320, 390] });
    expect(nextOpen(jst(25, 3), night)).toBe(jst(25, 3));
    expect(nextOpen(jst(25, 12), night)).toBe(jst(25, 22));
    // 平日の夜から土曜の朝まで
    expect(nextOpen(jst(26, 3), { ...night, weekdays: true })).toBe(jst(26, 3));
    expect(nextOpen(jst(26, 7), { ...night, weekdays: true })).toBe(jst(28, 22));
  });
});

describe("撮像から登録まで", () => {
  const routes = [route("GS-000002", "北海道局", 60, [step()]), route("GS-000001", "房総局", 90, [step({ typical: 10, long: 10 })])];

  it("地上局ごとの見込みから、標準でいちばん早く登録される局。外した局は除く", () => {
    const each = deliverEach(jst(25, 10), routes, null);
    expect(each.map((d) => [d.station.name, d.usual.registered])).toEqual([["北海道局", jst(25, 11, 45)], ["房総局", jst(25, 11, 45)]]);
    // 同じ時刻なら、受信の早い局
    expect(best(each)?.station.name).toBe("北海道局");
    expect(best(each, new Set(["GS-000002"]))?.station.name).toBe("房総局");
    expect(best(each, new Set(["GS-000001", "GS-000002"]))).toBeNull();
    expect(best(undefined)).toBeNull();
    expect(wayTip(each[0])).toBe([
      "標準", "受信: 北海道局 2026-12-25 11:00（5 分）", "検疫: 2026-12-25 11:05（40 分）", "登録: 2026-12-25 11:45（撮像から 1 時間 45 分）", "",
      "長め", "受信: 北海道局 2026-12-25 11:00（5 分）", "検疫: 2026-12-25 11:05（1 時間 30 分）", "登録: 2026-12-25 12:35（撮像から 2 時間 35 分）",
    ].join("\n"));
  });

  it("入手時間の試算: 仮の撮像時刻・地上局を外す・道のり・中央値", () => {
    const flow: Flow = { key: "SAT-000001\n光学", name: "衛星A", kind: "光学", system: "", orbitless: true, routes };
    expect(firstAt(jst(25, 9), 600)).toBe(jst(25, 10));
    expect(firstAt(jst(25, 11), 600)).toBe(jst(26, 10));
    const shots = assumedShots([flow], jst(25, 19));
    const [all, some, none] = [[], ["GS-000002"], ["GS-000001", "GS-000002"]].map((ids) => deliverShots(shots, [flow], new Set(ids.map((x) => outKey(flow, x)))));
    // 20:05 に着くと、検疫は次の日の 08:00 から
    expect(pathParts(all[0], "衛星A")).toEqual(["12/25 19:00 衛星A 撮像", "房総局 20:30", "受信の終わり 20:35", "検疫は稼働時間の 翌 08:00 まで待つ", "検疫 翌 08:10", "登録 翌 08:10"]);
    expect(typicalText(some, 0)).toEqual(["撮像から登録まで", "13 時間 10 分"]);
    expect(typicalText(none, 0)).toEqual(["", "24 時間以内に受信できる回なし"]);
    expect(typicalText([], 0)).toEqual(["", "撮像機会なし"]);
    // もとの見込みは変えない
    expect(shots[0].delivery).toBeNull();
  });

  it("時間の言葉と目盛り", () => {
    expect([45, 60, 200, 1440, 1560].map((m) => spanText(m * 60_000))).toEqual(["45 分", "1 時間", "3 時間 20 分", "1 日", "1 日 2 時間"]);
    expect([dayClock(jst(25, 17, 21), jst(25, 1)), dayClock(jst(26, 8, 40), jst(25, 23)), dayClock(jst(31, 8, 40), jst(25, 23))]).toEqual(["17:21", "翌 08:40", "12/31 08:40"]);
    expect(hourTicks(2 * 3600_000)).toEqual([0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
    expect(hourTicks(20 * 3600_000, 6)).toEqual([0, 6, 12, 18]);
  });
});

describe("地上局の表を読む", () => {
  const url = (n: number) => `https://example.com/arcgis/rest/services/M/FeatureServer/${n}`;
  beforeEach(() => {
    state.fail = "";
    state.shapes = [];
    state.rows = {
      TBL_GROUND_STATION: [{ STATION_ID: "GS-000001", STATION_NAME: "房総局", MIN_ELEVATION: 7, SHAPE: "POINT (140.1 35.2)" }, { STATION_ID: "GS-000002", STATION_NAME: "北海道局", SHAPE: null }],
      TBL_GROUND_STATION_LINK: [{ LINK_ID: "a", STATION_ID: "GS-000001", SAT_ID: null, SYSTEM_NAME: "SYS-A", RECEIVE_MIN: 5 }, { LINK_ID: "b", STATION_ID: "GS-000002", SYSTEM_NAME: "SYS-A" }],
      TBL_PROCESS_STEP: [{ STEP_ID: "STEP-000001", STEP_NAME: "検疫", STEP_ORDER: 1, TYPICAL_MIN: 40, SENSOR_TYPE: "SAR" }, { STEP_ID: "STEP-000002", STEP_NAME: "検疫", STEP_ORDER: 1, TYPICAL_MIN: 20 }],
      TBL_SATELLITE: [{ SAT_ID: "SAT-000001", SAT_NAME: "衛星A", SENSOR_TYPE: "光学", TLE1: null, TLE2: null }],
    };
    forgetSatellites();
    (S as { cfg: unknown }).cfg = { raw: {
      groundStations: { url: url(0), links: url(1), steps: { url: url(2) } }, requestExports: [{ system: "SYS-A", satellites: ["衛星A"] }],
      satelliteCatalogs: [{ label: "衛星", url: url(3), fields: { name: "SAT_NAME", satId: "SAT_ID", tle1: "TLE1", tle2: "TLE2", sensorType: "SENSOR_TYPE" } }],
    } };
  });

  it("位置は地上局の表だけ形状も読む。使えない行は理由を言う。同じ工程は対象を細かく書いた行", async () => {
    expect(hasStations()).toBe(true);
    const n = (await loadNetwork())!;
    expect(state.shapes).toEqual(["TBL_GROUND_STATION"]);
    expect(n.stations).toEqual([{ id: "GS-000001", name: "房総局", lon: 140.1, lat: 35.2, minElevation: 7, operator: "", note: "" }]);
    expect(n.problems).toEqual(["地上局「北海道局」: 位置なし", "地上局の紐付け（SYS-A → GS-000002）: 地上局の表にない地上局 ID"]);
    expect(linksOf(n, "SAT-000001", "sys-a").map(([g, k]) => [g.name, k.receive])).toEqual([["房総局", 5]]);
    expect(linksOf(n, "SAT-000001", "")).toEqual([]);
    expect(stepsOf(n, "", "SYS-A", "GS-000001", "SAR").map((s) => s.id)).toEqual(["STEP-000001"]);
    expect(stepsOf(n, "", "SYS-A", "GS-000001", "光学").map((s) => s.id)).toEqual(["STEP-000002"]);
    // 覚えておき、読み直しで新しく
    expect(await loadNetwork()).toBe(n);
    expect(await loadNetwork({ force: true })).not.toBe(n);
  });

  it("表がなければ null、読めなければ理由の例外。TLE のない衛星は、機会の計算には入れずに別に返す", async () => {
    const { sats, orbitless, orbitlessSystems, problems } = await loadSatellites();
    expect([sats, orbitless.map((s) => s.name), orbitlessSystems]).toEqual([[], ["衛星A"], ["SYS-A"]]);
    expect(problems).toEqual(["衛星A: TLE なし"]);
    state.fail = "TBL_PROCESS_STEP";
    await expect(loadNetwork()).rejects.toThrow("処理の工程の取得に失敗: 表がない");
    (S as { cfg: unknown }).cfg = { raw: {} };
    expect([hasStations(), await loadNetwork()]).toEqual([false, null]);
  });
});
