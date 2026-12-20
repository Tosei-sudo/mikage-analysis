// 移動体（AIS・ADS-B）: フィードの読み方（MIKAGE の core/moving.py を移したもの。MIKAGE があれば同じ入力で両方を動かして比べる）、
// 航跡と補間、フィードの設定、履歴ファイル。
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  type MovingRecord, TrackStore, detectFields, feedTypeOf, feedUrl, guessKind, historyRows, movingFeedsOf, positionAt, readRecord, recordsOf,
  timeOf, trailOf,
} from "../../src/moving/read";

const T0 = Date.UTC(2026, 11, 20); // 2026-12-20 00:00 UTC

/** フィードの形いろいろ（aisstream.io・配列・ADS-B の一覧・GeoJSON・Esri の地物（Web メルカトル））。 */
const MESSAGES: unknown[] = [
  {
    MessageType: "PositionReport",
    MetaData: { MMSI: 431000001, ShipName: "MIKAGE MARU  ", latitude: 35.28, longitude: 139.67, time_utc: "2026-12-20 00:00:00.123456789 +0000 UTC" },
    Message: { PositionReport: { Cog: 90.5, Sog: 12.3, TrueHeading: 511 } },
  },
  [{ mmsi: "431000002", lat: "35.1", lon: "139.9", heading: 45, sog: 3, timestamp: T0 / 1000 }, { mmsi: 431000003, lat: 95, lon: 0 }],
  { aircraft: [{ hex: "86d4a1", flight: "JAL123 ", lat: 35.55, lon: 139.78, track: 270, gs: 250, alt_baro: 3000, seen_pos: 0.4 }] },
  {
    type: "FeatureCollection",
    features: [{ type: "Feature", id: 7, geometry: { type: "Point", coordinates: [179.9, 10] }, properties: { name: "A", course: 10, speed: 5, time: "2026-12-20T09:00:00+09:00" } }],
  },
  { features: [{ attributes: { TRACKID: "S-1", HEADING: 180, SPEED: 7, TIME: T0 }, geometry: { x: 15550000, y: 4200000, spatialReference: { wkid: 102100 } } }] },
  { states: [{ icao24: "abc123", callsign: "ANA45", latitude: 34.0, longitude: 135.0, true_track: 359.9, velocity: 200, time_position: "20261220T010203Z" }] },
];

const TIMES: unknown[] = [T0, T0 / 1000, "2026-12-20T00:00:00Z", "2026-12-20 09:00:00+09:00", "2026-12-20 00:00:00", "2026-12-20 00:00:00.123456 +0000 UTC", "20261220T000000Z", "x", 12, null, "2026-02-30T00:00:00Z"];

const URLS = ["wss://a.example/live", "https://a.example/arcgis/rest/services/Ships/StreamServer", "https://a.example/events", "https://a.example/sse/ships", "https://a.example/positions.json", "http://a.example/x/event-stream"];

const FEEDS: unknown = [
  { label: "AIS", type: "poll", url: "https://ais.example/p.json", interval: 30, fields: { id: "MMSI", speed: "SOG" }, kind: "ship" },
  { type: "websocket", url: "https://bad.example/" },
  { type: "smoke", url: "wss://x.example/" },
  { label: "相対", type: "poll", url: "./p.json", interval: 0.5, fields: { colour: "C" }, kind: "boat" },
  "not an object",
];

const CSV = "\ufeffMMSI,BaseDateTime,LAT,LON,SOG,COG,Heading,VesselName\n431000001,2026-12-20T00:00:00,35.2,139.7,10.5,90,511,\"MIKAGE, MARU\"\n\n431000001,2026-12-20T00:01:00,35.21,139.71,10.6,91,92,MIKAGE MARU\n";

const shape = (r: MovingRecord | null) => r && { ...r, lon: Math.round(r.lon * 1e9) / 1e9, lat: Math.round(r.lat * 1e9) / 1e9 };

function readAll(message: unknown) {
  return recordsOf(message).map((row) => {
    const map = detectFields(Object.keys(row));
    return { map, kind: guessKind(Object.keys(row)), record: shape(readRecord(row, map, 1000)) };
  });
}

describe("フィードの読み方", () => {
  it("aisstream.io: 入れ子を平らにして MMSI・名前・針路・速さ（真方位 511 は不明）", () => {
    const [one] = readAll(MESSAGES[0]);
    expect(one.record).toMatchObject({ id: "431000001", lon: 139.67, lat: 35.28, course: 90.5, heading: null, speed: 12.3, name: "MIKAGE MARU", t: T0 + 123 });
    expect(one.kind).toBe("ship");
  });
  it("位置のおかしい報告は除く・数の文字も読む・秒の時刻", () => {
    const rows = readAll(MESSAGES[1]);
    expect(rows[0].record).toMatchObject({ id: "431000002", lon: 139.9, lat: 35.1, heading: 45, speed: 3, t: T0 });
    expect(rows[1].record).toBeNull();
  });
  it("ADS-B は航空機・GeoJSON と Esri の地物は図形から位置", () => {
    expect(readAll(MESSAGES[2])[0]).toMatchObject({ kind: "aircraft", record: { id: "86d4a1", name: "JAL123", course: 270, speed: 250 } });
    expect(readAll(MESSAGES[3])[0].record).toMatchObject({ id: "7", lon: 179.9, lat: 10, t: T0 });
    const esri = readAll(MESSAGES[4])[0].record!;
    expect(esri.id).toBe("S-1");
    expect(esri.lon).toBeCloseTo(139.69, 1);
    expect(esri.lat).toBeCloseTo(35.27, 1);
  });
  it("時刻: ミリ秒・秒・時差つき・時差なしは UTC・ナノ秒は切る", () => {
    expect(TIMES.map(timeOf)).toEqual([T0, T0, T0, T0, T0, T0 + 123, T0, null, null, null, null]);
  });
  it("フィードの種類と URL", () => {
    expect(URLS.map(feedTypeOf)).toEqual(["websocket", "esri-stream", "sse", "sse", "poll", "sse"]);
    expect(feedUrl("./p.json", "poll", "https://site.example/v/")).toBe("https://site.example/v/p.json");
    expect(() => feedUrl("https://a.example/", "websocket")).toThrow("ws");
    expect(() => feedUrl("https://u:p@a.example/", "poll")).toThrow("ユーザー名");
  });
  it("設定ファイルの movingFeeds: 使えないものは理由つきで除く", () => {
    const problems: string[] = [];
    const feeds = movingFeedsOf(FEEDS, problems);
    expect(feeds.map((f) => f.label)).toEqual(["AIS", "相対"]);
    expect(feeds[0]).toMatchObject({ type: "poll", interval: 30, fields: { id: "MMSI", speed: "SOG" }, kind: "ship" });
    expect(problems).toHaveLength(6);
    expect(movingFeedsOf(undefined)).toEqual([]);
  });
  it("履歴ファイル: CSV（BOM・引用符・空行）と JSON", () => {
    const rows = historyRows(new TextEncoder().encode(CSV), "ais.csv");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ MMSI: "431000001", VesselName: "MIKAGE, MARU", Heading: "511" });
    const map = detectFields(Object.keys(rows[0]));
    expect(map).toMatchObject({ id: "MMSI", time: "BaseDateTime", lat: "LAT", lon: "LON", speed: "SOG", course: "COG", heading: "Heading", name: "VesselName" });
    expect(readRecord(rows[1], map, 0)).toMatchObject({ t: T0 + 60_000, heading: 92 });
    expect(historyRows(new TextEncoder().encode(JSON.stringify(MESSAGES[3])), "a.geojson")).toHaveLength(1);
    expect(() => historyRows(new TextEncoder().encode("<html>"), "a.json")).toThrow("CSV か GeoJSON");
  });
});

describe("航跡", () => {
  const report = (t: number, lon: number, lat: number, speed = 10): MovingRecord => ({ id: "S", t, lon, lat, heading: null, course: 90, speed, name: null, kind: null, attrs: {} });

  it("時刻の順に並べ、同じ時刻は置き換え、日付変更線をまたいで補間", () => {
    const store = new TrackStore();
    store.add(report(T0 + 60_000, -179.9, 10));
    store.add(report(T0, 179.9, 10));
    store.add(report(T0, 179.8, 10));
    const track = store.tracks.get("S")!;
    expect(track.fixes.map((f) => f.lon)).toEqual([179.8, -179.9]);
    const mid = positionAt(track, T0 + 30_000, { hold: 600_000 })!;
    expect(mid.interpolated).toBe(true);
    expect(Math.abs(mid.lon)).toBeGreaterThan(179.8);
    expect(positionAt(track, T0 + 60_000 + 500_000, { hold: 600_000 })).toMatchObject({ lon: -179.9, interpolated: false });
    expect(positionAt(track, T0 + 60_000 + 700_000, { hold: 600_000 })).toBeNull();
    expect(positionAt(track, T0 - 1, { hold: 600_000 })).toBeNull();
    expect(trailOf(track, T0, T0 + 60_000, null).length).toBe(2);
  });
  it("上限を超えた報告は数えて除く", () => {
    const store = new TrackStore({ maxObjects: 1, maxFixesPerTrack: 2, maxFixes: 10 });
    expect(store.add(report(T0, 0, 0))).toBe(true);
    expect(store.add({ ...report(T0, 0, 0), id: "T" })).toBe(false);
    store.add(report(T0 + 1, 0, 0));
    store.add(report(T0 + 2, 0, 0));
    expect(store.tracks.get("S")!.fixes.map((f) => f.t)).toEqual([T0 + 1, T0 + 2]);
    expect(store.dropped).toBe(1);
  });
});

describe("MIKAGE の core/moving.py と同じ答え（MIKAGE があれば）", () => {
  const dir = process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH");
  const has = existsSync(join(dir, "mikage", "core", "moving.py"));
  it.skipIf(!has)("同じメッセージ・時刻・URL・設定・履歴ファイル・補間", () => {
    const py = `
import json, sys, dataclasses
sys.path.insert(0, sys.argv[1])
from mikage.core import moving as m
case = json.load(sys.stdin)
def shape(r):
    if r is None: return None
    d = dataclasses.asdict(r)
    d["lon"] = round(d["lon"] * 1e9) / 1e9; d["lat"] = round(d["lat"] * 1e9) / 1e9
    return d
def read_all(message):
    out = []
    for row in m.records_of(message):
        mp = m.detect_fields(list(row.keys()))
        out.append({"map": mp, "kind": m.guess_kind(list(row.keys())), "record": shape(m.read_record(row, mp, 1000))})
    return out
problems = []
feeds = [dataclasses.asdict(f) for f in m.moving_feeds_of(case["feeds"], problems)]
store = m.TrackStore()
for r in case["fixes"]:
    store.add(m.MovingRecord(r["id"], r["t"], r["lon"], r["lat"], r["heading"], r["course"], r["speed"]))
track = store.tracks["S"]
def pos(t):
    p = m.position_at(track, t, 600000)
    return None if p is None else {"lon": round(p.lon * 1e6) / 1e6, "lat": round(p.lat * 1e6) / 1e6, "interpolated": p.interpolated}
print(json.dumps({
    "messages": [read_all(x) for x in case["messages"]],
    "times": [m.time_of(t) for t in case["times"]],
    "urls": [m.feed_type_of(u) for u in case["urls"]],
    "feeds": feeds, "problems": problems,
    "history": m.history_rows(case["csv"].encode("utf-8"), "ais.csv"),
    "positions": [pos(t) for t in case["at"]],
}))
`;
    const fixes = [0, 20_000, 60_000].map((dt, i) => ({ id: "S", t: T0 + dt, lon: [179.9, -179.95, -179.5][i], lat: 10 + i / 100, heading: null, course: 90, speed: 10, name: null, kind: null, attrs: {} }));
    const at = [T0 - 1, T0, T0 + 10_000, T0 + 40_000, T0 + 300_000, T0 + 700_000];
    const r = spawnSync("python3", ["-c", py, dir], { input: JSON.stringify({ messages: MESSAGES, times: TIMES, urls: URLS, feeds: FEEDS, csv: CSV, fixes, at }), encoding: "utf-8" });
    expect(r.status, r.stderr).toBe(0);
    const want = JSON.parse(r.stdout);
    expect(MESSAGES.map(readAll)).toEqual(want.messages);
    expect(TIMES.map(timeOf)).toEqual(want.times);
    expect(URLS.map(feedTypeOf)).toEqual(want.urls);
    const problems: string[] = [];
    const feeds = movingFeedsOf(FEEDS, problems).map((f) => ({ interval: null, kind: null, fields: {}, ...f }));
    expect(feeds).toEqual(want.feeds);
    expect(problems).toEqual(want.problems);
    expect(historyRows(new TextEncoder().encode(CSV), "ais.csv")).toEqual(want.history);
    const store = new TrackStore();
    fixes.forEach((f) => store.add(f));
    const track = store.tracks.get("S")!;
    const pos = (t: number) => {
      const p = positionAt(track, t, { hold: 600_000 });
      return p && { lon: Math.round(p.lon * 1e6) / 1e6, lat: Math.round(p.lat * 1e6) / 1e6, interpolated: p.interpolated };
    };
    expect(at.map(pos)).toEqual(want.positions);
  });
});
