// ページの時刻（src/dash/page-clock.ts）・連動の決まり（clock-links.ts）・その時刻の雲量（cloud-views.ts）と、問いの中の NOW()。
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { asksClock, clockDefault, clockValue, clockable, choosesTime, dataFollows, followsClock, timeOfValue, usesTime } from "../../src/dash/clock-links";
import { around, aroundText, between, spanText } from "../../src/dash/cloud-views";
import { layoutValue, parseLayout, withLayers } from "../../src/dash/model";
import { RANGE_DAYS, advance, clockAt, clockRange, goLive, holdClock, pageClock, pageNow, pauseClock, playClock, releaseClock, setPageTime, shiftClock, speed } from "../../src/dash/page-clock";
import { gfsDay, gfsPath } from "../../src/orbit/gfs";
import { NO_VALUE } from "../../src/map/raster";
import { Database, asOf, setSqlite } from "../../src/sql/engine";
import type { Clock } from "../../src/sql/condition";
import { esriText, fieldsOf, planOf } from "../../src/sql/plan";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-26T01:23:00Z"); // 日本時間 10:23
const jst = (text: string) => Date.parse(`${text}+09:00`);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  goLive();
  speed.value = 10;
});

describe("ページの時刻", () => {
  test("開いたときは今に追従（計算には実際の時刻を使う）、選ぶとその時刻、戻すと今", () => {
    expect([pageClock.value.mode, pageNow.value, clockAt()]).toEqual(["live", NOW, null]);
    setPageTime(jst("2026-12-27T10:09:00"), { panel: "p1", label: "OPT-X2" });
    expect([pageClock.value.mode, pageNow.value, clockAt()]).toEqual(["at", jst("2026-12-27T10:09:00"), jst("2026-12-27T10:09:00")]);
    shiftClock(-60);
    expect([pageNow.value, pageClock.value.from]).toEqual([jst("2026-12-27T09:09:00"), null]);
    goLive();
    expect(clockAt()).toBeNull();
  });

  test("選択を外すと、そのパネルの行で動かした時刻だけ今に戻る", () => {
    setPageTime(NOW + DAY, { panel: "p1", label: "" });
    releaseClock("p2");
    expect(pageClock.value.mode).toBe("at");
    releaseClock("p1");
    expect(pageClock.value.mode).toBe("live");
  });

  test("帯は今日の 0 時から。入らない時刻はその前の日から、入っていれば動かさない", () => {
    const today = jst("2026-12-26T00:00:00");
    expect(clockRange.value).toEqual([today, today + RANGE_DAYS * DAY]);
    setPageTime(NOW + 2 * DAY);
    expect(clockRange.value[0]).toBe(today);
    setPageTime(jst("2024-06-02T10:00:00"));
    expect(clockRange.value[0]).toBe(jst("2024-06-01T00:00:00"));
    setPageTime(jst("2024-06-05T10:00:00"));
    expect(clockRange.value[0]).toBe(jst("2024-06-01T00:00:00"));
    goLive();
    expect(clockRange.value[0]).toBe(today);
  });

  test("再生は 0.5 秒ごとに、選んだ速さで進む。読んでいる部品は待つ（待ちすぎない）。終わりまで進んだら、始めた時刻から", () => {
    playClock();
    advance();
    expect(pageNow.value).toBe(NOW + 5 * 60_000);
    holdClock("雲量", true);
    advance(NOW + 1000);
    expect(pageNow.value).toBe(NOW + 5 * 60_000);
    advance(NOW + 60_000);
    expect(pageNow.value).toBe(NOW + 10 * 60_000);
    holdClock("雲量", false);
    pauseClock();
    advance();
    expect([pageClock.value.mode, pageNow.value]).toEqual(["at", NOW + 10 * 60_000]);
    // 選んだ時刻から始めたら、その時刻に戻る。今から始めたら、そのときの今に
    setPageTime(clockRange.value[1] - 60_000);
    playClock();
    const from = pageNow.value;
    advance();
    expect(pageNow.value).toBe(from);
    goLive();
    speed.value = 180;
    playClock();
    for (let i = 0; i < 105; i++) advance(NOW);
    expect(pageNow.value).toBe(NOW + 105 * 1.5 * HOUR);
    advance(NOW);
    expect(pageNow.value).toBe(NOW);
  });
});

describe("連動の決まり", () => {
  const sql = (text: string, clock?: boolean) => ({ kind: "table" as const, text, ...(clock === undefined ? {} : { clock }) });
  const view = (part: string, opts: Record<string, unknown> = {}, clock?: boolean) => ({ kind: "view" as const, text: "", view: { part, opts }, ...(clock === undefined ? {} : { clock }) });

  test("雲量マップ・衛星パス・衛星の位置の問いは、はじめから連動。時計と NOW() だけの問いは、付ければ連動", () => {
    expect([view("cloud_map"), view("sat_pass"), sql("SELECT SAT_POINT(a, b), NOW() FROM t"), sql("SELECT CLOUD_COVER(SHAPE) FROM t")].map(followsClock)).toEqual([true, true, true, true]);
    const off = [view("sat_pass", { follow: false }), view("clock"), sql("SELECT DAYS_BETWEEN(d, NOW()) FROM t"), sql("SELECT CLOUD_COVER(SHAPE, DATE(NOW())) FROM t")];
    expect(off.map(clockable)).toEqual([true, true, true, true]);
    expect(off.map(followsClock)).toEqual([false, false, false, false]);
    expect(off.map((p) => followsClock({ ...p, clock: true }))).toEqual([true, true, true, true]);
    expect(followsClock(view("cloud_map", {}, false))).toBe(false);
  });

  test("日照域を重ねた地図・3D マップは、はじめから連動。問いが時刻を使わなければ、塗り直すだけで問い直さない", () => {
    const map = (text: string, sun?: number, clock?: boolean, kind: "map" | "map3d" | "table" = "map") => ({ kind, text, mapOpts: { popup: true, legend: false, ...(sun === undefined ? {} : { sun }) }, ...(clock === undefined ? {} : { clock }) });
    const of = (p: ReturnType<typeof map>) => [clockable(p), followsClock(p), asksClock(p)];
    expect(of(map("SELECT * FROM t", 10))).toEqual([true, true, false]);
    expect(of(map("", 0, undefined, "map3d"))).toEqual([true, true, false]);
    expect(of(map("SELECT * FROM t", 10, false))).toEqual([true, false, false]);
    expect(of(map("SELECT * FROM t"))).toEqual([false, false, false]);
    expect(of(map("SELECT * FROM t", 10, undefined, "table"))).toEqual([false, false, false]);
    // 連動はパネルに 1 つ: 問いの NOW() も日照域と同じ時刻に
    expect(of(map("SELECT * FROM t WHERE d > NOW()", 10))).toEqual([true, true, true]);
    expect([clockValue(map("", 10), false), clockValue(map("", 10, false), true)]).toEqual([false, undefined]);
  });

  test("太陽高度は、日時を省いたものだけが今の時刻で変わる", () => {
    const now = ["SELECT SUN_ELEVATION(SHAPE) FROM t", "SELECT sun_elevation (LON, LAT) FROM t", "SELECT SUN_ELEVATION(SHAPE, ACQ_TIME), SUN_ELEVATION(\"SHAPE\") FROM t", "SELECT SUN_ELEVATION(X(a, ','), 35.7) FROM t"];
    const given = ["SELECT SUN_ELEVATION(SHAPE, ACQ_TIME) FROM t", "SELECT SUN_ELEVATION(LON, LAT, '2026-12-28 12:00') FROM t", "SELECT SUN_ELEVATION(\"SHAPE\", COALESCE(a, b)) FROM t", "SELECT SUN_ELEVATION('POINT (139.7 35.7)', a) FROM t"];
    expect(now.map((t) => [usesTime(t), followsClock(sql(t))])).toEqual(now.map(() => [true, true]));
    expect(given.map((t) => [usesTime(t), clockable(sql(t))])).toEqual(given.map(() => [false, false]));
  });

  test("時刻で変わらないものは連動できない（付いていても効かない）", () => {
    for (const p of [sql("SELECT * FROM t", true), view("image_view", {}, true), sql("SELECT SAT_EPOCH(a) FROM t", true), { kind: "text" as const, text: "NOW()", clock: true }]) {
      expect([clockable(p), followsClock(p)]).toEqual([false, false]);
    }
  });

  test("保存するのは、はじめと違うときだけ", () => {
    expect([clockValue(view("cloud_map"), true), clockValue(view("cloud_map"), false), clockValue(view("clock"), true)]).toEqual([undefined, false, true]);
    expect(clockDefault(view("clock"))).toBe(false);
  });

  test("データは、そう決めたときだけ（NOW() などを使う SQL）", () => {
    expect(dataFollows({ lang: "sql", text: "SELECT * FROM t WHERE d > NOW()", clock: true })).toBe(true);
    expect(dataFollows({ lang: "sql", text: "SELECT * FROM t WHERE d > NOW()" })).toBe(false);
    expect(dataFollows({ lang: "sql", text: "SELECT * FROM t", clock: true })).toBe(false);
  });

  test("選んだ行で動かせるのは、自分の一覧で回を選ぶ部品と、データのパネル", () => {
    const of = (kind: "view" | "table" | "selector", part = "", data = "") => choosesTime({ kind, data, ...(part ? { view: { part } } : {}) });
    expect([of("view", "plan_access"), of("table", "", "画像"), of("view", "cloud_map"), of("table"), of("selector", "", "画像")]).toEqual([true, true, false, false, false]);
  });

  test("行の日時 → 時刻（日付だけなら正午）", () => {
    expect(timeOfValue("2026-12-20 10:31:05")).toBe(jst("2026-12-20T10:31:05"));
    expect(timeOfValue("2026-12-20")).toBe(jst("2026-12-20T12:00:00"));
    expect([timeOfValue("未定"), timeOfValue(null), timeOfValue(20261220)]).toEqual([null, null, null]);
  });

  test("構成に残る（重ねたレイヤーは自分の連動と、地図の「選んだ行で動かす」）", () => {
    const l = parseLayout({
      format: "mikage-dashboard", version: 1, clockBar: true, data: [{ name: "衛星", text: "SELECT NOW()", clock: true }, { name: "画像", text: "SELECT 1", clock: false }],
      panels: [
        { id: "m", kind: "map", data: "衛星", text: "SELECT * FROM 衛星", clock: false, clockFrom: "*", layers: [{ id: "a", data: "衛星", text: "SELECT SAT_POINT(x, y) FROM 衛星", clock: false }, { id: "b", data: "衛星" }] },
        { id: "v", kind: "view", view: { part: "cloud_map" } },
      ],
    });
    const saved = JSON.parse(JSON.stringify(layoutValue(l)));
    expect([saved.clockBar, saved.data.map((d: { clock?: boolean }) => d.clock)]).toEqual([true, [true, undefined]]);
    expect(saved.panels.map((p: { clock?: boolean; clockFrom?: string }) => [p.clock, p.clockFrom])).toEqual([[false, "*"], [undefined, undefined]]);
    expect(withLayers(parseLayout(saved).panels).map((p) => [p.id, p.clock, p.clockFrom])).toEqual([["m", false, "*"], ["m~a", false, "*"], ["m~b", undefined, "*"], ["v", undefined, undefined]]);
  });
});

describe("その時刻の雲量", () => {
  const times = [0, 1, 2, 5].map((h) => NOW + h * HOUR);

  test("前後の予報と割合。予報の時刻ちょうどはその予報、外は null", () => {
    expect(around(times, NOW + 15 * 60_000)).toEqual({ a: 0, b: 1, f: 0.25 });
    expect(around(times, NOW + 3.5 * HOUR)).toEqual({ a: 2, b: 3, f: 0.5 });
    expect([around(times, times[1]), around(times, times[3])]).toEqual([{ a: 1, b: 1, f: 0 }, { a: 3, b: 3, f: 0 }]);
    expect([around(times, NOW - 1), around(times, times[3] + 1), around([], NOW)]).toEqual([null, null, null]);
  });

  test("間の値は時刻の割合で。片方が値なしなら、ある方", () => {
    const a = Uint8Array.from([0, 100, 40, NO_VALUE, 30, NO_VALUE]);
    const b = Uint8Array.from([100, 0, 40, 60, NO_VALUE, NO_VALUE]);
    expect([...between(a, b, 0.25)]).toEqual([25, 75, 40, 60, 30, NO_VALUE]);
    expect(between(a, b, 0)).toBe(a);
  });

  test("元にした予報の時刻を言う", () => {
    const source = { times: [jst("2026-12-27T10:00:00"), jst("2026-12-27T11:00:00")], issued: [jst("2026-12-26T03:00:00"), jst("2026-12-26T03:00:00")] };
    expect(aroundText(source, { a: 0, b: 1 })).toBe("10:00 と 11:00 の予報から内挿・予報 +31 h");
    expect(aroundText(source, { a: 1, b: 1 })).toBe("11:00 の予報・予報 +32 h");
    expect(spanText(source.times)).toBe("2026-12-27 10:00〜2026-12-27 11:00");
  });

  test("過ぎた日は、その日の回のはじめの予報から", () => {
    const day = gfsDay(Date.parse("2024-06-01T10:31:00Z"));
    expect([day.length, day[0].time, day[24].time]).toEqual([25, Date.parse("2024-06-01T00:00:00Z"), Date.parse("2024-06-02T00:00:00Z")]);
    expect(gfsPath(day[10].run, day[10].hour)).toBe("/gfs.20240601/06/atmos/gfs.t06z.pgrb2.0p25.f004");
  });
});

describe("問いの中の今", () => {
  beforeAll(async () => setSqlite(await sqlite3InitModule()));

  test("asOf の中の NOW() はその時刻（中の問いも。終われば実際の時刻）", () => {
    const db = new Database();
    const now = () => db.run("SELECT NOW()").rows[0][0];
    expect(asOf(jst("2026-12-27T10:09:00"), now)).toBe("2026-12-27 10:09:00");
    expect(asOf(null, now)).toBe("2026-12-26 10:23:00");
    expect(() => asOf(1, () => { throw new Error("x"); })).toThrow("x");
    expect(now()).toBe("2026-12-26 10:23:00");
    db.close();
  });

  test("サーバーへ送る条件の NOW() も、その時刻で（文字かもしれない日付は 1 日広く）", () => {
    const known = new Map([["t", ["T", new Set(["d"])] as [string, Set<string>]]]);
    const fields = fieldsOf([{ name: "D", type: "esriFieldTypeDate" }]);
    const sent = (clock: Clock) => (planOf("SELECT * FROM T WHERE D > NOW()", {}, known, clock)!.parts.get("t") ?? []).map((p) => esriText(p, fields, {})[0]).join();
    expect(sent(jst("2026-12-27T10:09:00"))).toBe("D >= TIMESTAMP '2026-12-26 00:00:00'");
    expect(sent(true)).toBe("D >= TIMESTAMP '2026-12-25 00:00:00'");
    expect(sent(false)).toBe("");
  });
});
