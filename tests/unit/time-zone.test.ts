// 日時の時間帯の直し（core/time-zone.ts。MIKAGE の mikage/core/time_zone.py の移植）: 条件の TIMESTAMP をサービスの時計に、
// 答えの日付の列を本当の時刻に。夏時間のある時間帯も、MIKAGE（Python）と同じ答えになること。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type LayerTimes, UTC, clockOf, fromService, instantOf, layerTimes, parseTimeZone, serviceZoneOf, toService, whereToService, zonedQuery,
} from "../../src/core/time-zone";

const tokyo = parseTimeZone("Asia/Tokyo")!;
const ny = parseTimeZone("America/New_York")!;
const H = 3_600_000;

describe("タイムゾーンの読み方", () => {
  it("IANA・オフセット・Windows の名前、読めないものは null", () => {
    expect(parseTimeZone("Asia/Tokyo")!.name).toBe("Asia/Tokyo");
    expect(parseTimeZone("+0900")!.name).toBe("UTC+09:00");
    expect(parseTimeZone("UTC-5")!.offset(0)).toBe(-5 * H);
    expect(parseTimeZone("Tokyo Standard Time")!.name).toBe("Asia/Tokyo");
    expect(parseTimeZone("z")).toBe(UTC);
    expect(parseTimeZone("+15:00")).toBeNull();
    expect(parseTimeZone("Mars/Base")).toBeNull();
    expect(parseTimeZone(9)).toBeNull();
  });

  it("時計の時刻と本当の時刻（夏時間の切り替えも）", () => {
    const clock = Date.UTC(2026, 11, 1, 9);
    expect(instantOf(clock, tokyo)).toBe(Date.UTC(2026, 11, 1, 0));
    expect(clockOf(Date.UTC(2026, 11, 1, 0), tokyo)).toBe(clock);
    // ニューヨークの夏 (-4) と冬 (-5)
    expect(instantOf(Date.UTC(2026, 6, 1, 12), ny)).toBe(Date.UTC(2026, 6, 1, 16));
    expect(instantOf(Date.UTC(2026, 0, 1, 12), ny)).toBe(Date.UTC(2026, 0, 1, 17));
    expect(ny.offset(Number.NaN)).toBe(0);
  });
});

describe("表の直し方", () => {
  const info = { fields: [{ name: "ACQ", type: "esriFieldTypeDate" }, { name: "N", type: "esriFieldTypeInteger" }] };

  it("サービスの時間帯: serviceTimeZone、なければ dateFieldsTimeReference、なければ UTC", () => {
    expect(serviceZoneOf(info, null)).toBe(UTC);
    expect(serviceZoneOf({ dateFieldsTimeReference: { timeZone: "Tokyo Standard Time" } }, null).name).toBe("Asia/Tokyo");
    expect(serviceZoneOf({ dateFieldsTimeReference: { timeZoneIANA: "America/New_York", timeZone: "Tokyo Standard Time" } }, null).name)
      .toBe("America/New_York");
    expect(serviceZoneOf({ dateFieldsTimeReference: { timeZone: "Tokyo Standard Time" } }, UTC)).toBe(UTC);
    const t = layerTimes(info, { data: "Asia/Tokyo", service: "" })!;
    expect([t.shift.data.name, t.shift.service.name, [...t.dates]]).toEqual(["Asia/Tokyo", "UTC", ["ACQ"]]);
    expect(layerTimes(info, { data: "Asia/Tokyo", service: "+09:00" })!.shift.service.name).toBe("UTC+09:00");
    expect(layerTimes(info, { data: "Mars/Base", service: "" })).toBeNull();
    expect(layerTimes(info, { data: "Asia/Tokyo", service: "Mars/Base" })).toBeNull();
  });

  it("直すのはレイヤーの query だけ", () => {
    expect(zonedQuery("https://g/rest/services/A/FeatureServer/3/query?f=json")).toBe("https://g/rest/services/A/FeatureServer/3");
    expect(zonedQuery("https://g/rest/services/A/MapServer/0/query/")).toBe("https://g/rest/services/A/MapServer/0");
    expect(zonedQuery("https://g/rest/services/A/ImageServer/query")).toBe("https://g/rest/services/A/ImageServer");
    expect(zonedQuery("https://g/rest/services/A/FeatureServer/3")).toBeNull();
    expect(zonedQuery("https://g/rest/services/A/FeatureServer/query")).toBeNull();
  });

  it("条件の TIMESTAMP をサービスの時計に（ありえない日時はそのまま）・答えの日付を本当の時刻に", () => {
    const t = layerTimes(info, { data: "Asia/Tokyo", service: "" })!;
    expect(whereToService("ACQ >= TIMESTAMP '2026-12-01 00:00:00' AND ACQ < timestamp '2026-12-01T15:30'", t.shift))
      .toBe("ACQ >= TIMESTAMP '2026-12-01 09:00:00' AND ACQ < TIMESTAMP '2026-12-02 00:30:00'");
    expect(whereToService("ACQ < TIMESTAMP '2026-12-01 00:00:00.25'", t.shift)).toBe("ACQ < TIMESTAMP '2026-12-01 09:00:00.250'");
    expect(whereToService("ACQ < TIMESTAMP '2026-13-01 00:00:00' OR D = TIMESTAMP '2026-02-30 00:00:00'", t.shift))
      .toBe("ACQ < TIMESTAMP '2026-13-01 00:00:00' OR D = TIMESTAMP '2026-02-30 00:00:00'");
    expect(toService({ where: "1=1", outFields: "*" }, t)).toEqual({ where: "1=1", outFields: "*" });
    const params = { outFields: "*" };
    expect(toService(params, t)).toBe(params);

    const answer = {
      fields: [{ name: "REG", type: "esriFieldTypeDate" }],
      features: [{ attributes: { ACQ: Date.UTC(2026, 11, 1, 9), REG: Date.UTC(2026, 11, 2, 9), N: 5 } }, { attributes: { ACQ: null } }, {}],
    };
    expect(fromService(answer, t)).toBe(true);
    expect(answer.features[0].attributes).toEqual({ ACQ: Date.UTC(2026, 11, 1, 0), REG: Date.UTC(2026, 11, 2, 0), N: 5 });
    expect(answer.features[1].attributes).toEqual({ ACQ: null });
    expect(fromService({ count: 3 }, t)).toBe(false);
    expect(fromService({ features: [{ attributes: { N: 1 } }] }, { ...t, dates: new Set() } as LayerTimes)).toBe(false);
  });
});

describe("MIKAGE の core/time_zone.py と同じ答え（MIKAGE があれば）", () => {
  const dir = process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH");
  const has = existsSync(join(dir, "mikage", "core", "time_zone.py"));
  it.skipIf(!has)("名前・時計と時刻（夏時間の切り替えの前後も）・条件・答え", () => {
    const NAMES = ["Asia/Tokyo", "America/New_York", "Europe/London", "Australia/Sydney", "+05:30", "UTC-03", "Tokyo Standard Time",
      "Eastern Standard Time", "utc", "Mars/Base", "+15:00", ""];
    // 夏時間の始まり（ない時刻）・終わり（2 度ある時刻）の前後、ふつうの日
    const CLOCKS = [
      Date.UTC(2026, 2, 8, 1, 59), Date.UTC(2026, 2, 8, 2, 30), Date.UTC(2026, 2, 8, 3, 0),
      Date.UTC(2026, 10, 1, 0, 59), Date.UTC(2026, 10, 1, 1, 30), Date.UTC(2026, 10, 1, 2, 0),
      Date.UTC(2026, 2, 29, 1, 30), Date.UTC(2026, 3, 5, 2, 30), Date.UTC(2026, 9, 4, 2, 30), Date.UTC(2026, 11, 21, 20, 34, 31, 250),
    ];
    const SHIFTS = [["Asia/Tokyo", "UTC"], ["America/New_York", "UTC"], ["UTC", "America/New_York"], ["Australia/Sydney", "Asia/Tokyo"],
      ["Europe/London", "+05:30"]];
    const WHERES = ["A >= TIMESTAMP '2026-03-08 02:30:00' AND A < TIMESTAMP '2026-11-01 01:30:00.5'",
      "B = timestamp '2026-12-21T20:34' OR C < TIMESTAMP '2026-02-29 00:00:00'", "1=1"];
    const py = `
import json, sys
sys.path.insert(0, sys.argv[1])
from mikage.core import time_zone as tz
case = json.load(sys.stdin)
names = [(lambda z: z and z.name)(tz.parse_time_zone(n)) for n in case["names"]]
zones = [tz.parse_time_zone(n) for n in case["names"]]
clocks = [[None if z is None else [tz.instant_of(c, z), tz.clock_of(c, z)] for c in case["clocks"]] for z in zones]
shifts = []
for data, service in case["shifts"]:
    shift = tz.TimeShift(tz.parse_time_zone(data), tz.parse_time_zone(service))
    times = tz.LayerTimes(shift, {"A"})
    answer = {"fields": [{"name": "B", "type": "esriFieldTypeDate"}], "features": [{"attributes": {"A": c, "B": c + 1000, "N": c}} for c in case["clocks"]]}
    tz.from_service(answer, times)
    shifts.append({"wheres": [tz.to_service({"where": w}, "query", times)["where"] for w in case["wheres"]], "answer": answer})
print(json.dumps({"names": names, "clocks": clocks, "shifts": shifts}))
`;
    const r = spawnSync("python3", ["-c", py, dir], { input: JSON.stringify({ names: NAMES, clocks: CLOCKS, shifts: SHIFTS, wheres: WHERES }), encoding: "utf-8" });
    expect(r.status, r.stderr).toBe(0);
    const want = JSON.parse(r.stdout);
    const zones = NAMES.map(parseTimeZone);
    expect(zones.map((z) => z && z.name)).toEqual(want.names);
    expect(zones.map((z) => CLOCKS.map((c) => (z ? [instantOf(c, z), clockOf(c, z)] : null)))).toEqual(want.clocks);
    const got = SHIFTS.map(([data, service]) => {
      const times = layerTimes({ fields: [{ name: "A", type: "esriFieldTypeDate" }] }, { data, service })!;
      const answer = { fields: [{ name: "B", type: "esriFieldTypeDate" }], features: CLOCKS.map((c) => ({ attributes: { A: c, B: c + 1000, N: c } })) };
      fromService(answer, times);
      return { wheres: WHERES.map((w) => toService({ where: w }, times).where), answer };
    });
    expect(got).toEqual(want.shifts);
  });
});
