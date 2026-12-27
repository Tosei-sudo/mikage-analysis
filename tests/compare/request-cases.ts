// 日次の計算の場面作り（比べるテスト request-simulate・quota・limit-sim・daily-material が使う）: 乱数で依頼・システム・衛星・雲量・出力履歴・
// 年間撮像上限・チームの配分を作る。値の名前は TS の名前（camelCase）。Python 側の読み方は request_py.py。下半分は TS の型にするところ。
import { newRequest, type ImagingRequest } from "../../src/request/model";
import type { SatelliteSpec } from "../../src/request/plan";
import { addDays, type Day } from "../../src/request/py";
import { QuotaData, quotasOf, type HistoryRow, type ShotRow } from "../../src/request/quota";
import { sharesOf } from "../../src/request/shares";
import type { SystemChange } from "../../src/request/simulate";
import type { ExportSystem } from "../../src/request/systems";
import type { Clouds } from "../../src/request/weather";
import { rng } from "./request-run";

// --- 場面を作る -----------------------------------------------------------------------------

export type Rng = ReturnType<typeof rng>;

export const DAY_MS = 86_400_000;
/** JST のその日の正午（ms）。 */
export const noonOf = (day: Day) => Date.parse(`${day}T12:00:00+09:00`);

export const SATS: readonly Record<string, unknown>[] = [
  { name: "ALOS-4", id: "58000", series: "ALOS", sar: true, kindName: "SAR", daylight: false, sensor: "PALSAR-3",
    modes: [["スポットライト", 1, 3, 4], ["ストリップマップ", 3, 2, 6]] },
  { name: "ASNARO-2", id: "43152", series: "ASNARO", sar: true, kindName: "SAR", daylight: false, sensor: "XSAR",
    modes: [["スポットライト", 1, 2, 3]] },
  { name: "WorldView-3", id: "40115", series: "WorldView", sar: false, kindName: "光学", daylight: true, sensor: "WV3",
    modes: [[null, 0.3, 4, 5]] },
  { name: "GRUS-1A", id: "43890", series: "GRUS", sar: false, kindName: "光学", daylight: true, sensor: "GRUS",
    modes: [[null, 2.5, 3, 8]] },
  { name: "ICEYE-X2", id: "43800", series: "ICEYE", sar: true, kindName: "SAR", daylight: false, sensor: "ICEYE",
    modes: [["スポット", 1, 2, 2], ["ストリップ", 3, 2, 4]] },
  { name: "Landsat-9", id: "49260", series: "Landsat", sar: false, kindName: "IR", daylight: false, sensor: "TIRS",
    modes: [[null, 30, 1, 2]] },
];

export const SYSTEMS = ["システムA", "システムB", "システムC"];
export const TEAMS = ["第1班", "第2班", "第3班", ""];

export function satsOf(r: Rng): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const s of r.some(SATS)) {
    const modes = s.modes as [string | null, number, number, number][];
    for (const [mode, resolution, scenesPerPass, maxPerDay] of modes) {
      if (modes.length > 1 && r.chance(0.2)) continue;
      out.push({
        name: s.name, id: s.id, tle1: "", tle2: "", maxOffNadir: r.pick([25, 30, 45]), minOffNadir: r.pick([0, 0, 10]),
        swath: 10, length: 10, scenesPerPass, minInterval: 60, maxPerDay: r.chance(0.2) ? 0 : maxPerDay, leadTime: 24,
        series: s.series, lookSide: r.pick(["both", "both", "right", "left"]), sar: s.sar, source: "カタログ", sensor: s.sensor, mode,
        resolution, system: r.chance(0.3) ? r.pick(SYSTEMS) : null, aliases: r.chance(0.2) ? [`${s.name}別名`] : [],
        shotsPerPass: 0, kindName: s.kindName, daylight: s.daylight, minSunElevation: null, maxSquint: 0,
      });
    }
  }
  return out;
}

export function systemsOf(r: Rng, sats: Record<string, unknown>[]): unknown[] {
  const names = SYSTEMS.slice(0, r.int(1, 3));
  return names.map((system, i) => {
    const s: Record<string, unknown> = { system, columns: [{ key: "ID", source: "id" }] };
    if (r.chance(0.3)) s.label = `${system}（衛星会社）`;
    if (r.chance(0.6)) s.kind = r.pick(["両方", "光学", "SAR", ["光学", "IR"], "IR"]);
    if (r.chance(0.8)) s.series = r.some(["ALOS", "ASNARO", "WorldView", "GRUS", "ICEYE", "Landsat"], 4);
    if (r.chance(0.2) && sats.length) s.satellites = [r.pick(sats).name];
    if (r.chance(0.5)) s.order = r.int(0, 5);
    if (r.chance(0.8)) {
      const limit: Record<string, number> = {};
      if (r.chance(0.8)) limit.count = r.int(0, 8);
      if (r.chance(0.5)) limit.scenes = r.int(0, 20);
      s.limit = limit;
    }
    if (r.chance(0.3)) s.quota = { 定点: r.int(0, 4), 臨時: r.int(0, 4) };
    if (r.chance(0.2)) s.sceneKm = r.pick([5, [10, 20], 40]);
    if (r.chance(0.1)) s.orbit = false;
    if (r.chance(0.1)) s.merge = false;
    if (r.chance(0.1)) s.share = false;
    if (r.chance(0.2)) s.useTime = { setupSeconds: r.int(0, 30), perPass: r.chance(0.5) ? r.int(10, 100) : null };
    if (r.chance(0.03)) s.limit = { count: -1 };
    void i;
    return s;
  });
}

export function ringOf(r: Rng, small: boolean): number[][][] {
  const lon = 130 + r.next() * 10, lat = 30 + r.next() * 10, w = small ? 0.01 : r.pick([0.05, 0.2, 1]);
  return [[[lon, lat], [lon + w, lat], [lon + w, lat + w], [lon, lat + w], [lon, lat]]];
}

export function requestsOf(r: Rng, start: Day, sats: Record<string, unknown>[], days: number): Record<string, unknown>[] {
  const n = r.int(3, 30);
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < n; i++) {
    const category = r.pick(["定点", "臨時"]);
    const from = addDays(start, r.int(-10, days));
    const first = noonOf(from) - r.int(0, 11) * 3_600_000;
    const req: Record<string, unknown> = {
      id: r.chance(0.1) ? `r${i}` : `R${String(i).padStart(3, "0")}`, name: `依頼${i}`, group: r.pick(TEAMS), category,
      achieve: category === "定点" ? r.pick(["毎回", "毎回", "期間内1回"]) : r.pick(["期間内1回", "期間内1回", "毎回"]),
      start: r.chance(0.03) ? null : first, end: r.chance(0.03) ? null : first + r.int(0, 25) * DAY_MS + r.int(0, 11) * 3_600_000,
      repeat: r.pick(["毎日", "毎日", "曜日:月水金", "曜日：土日", "間隔:2", "間隔:3", "毎週"]),
      status: r.pick(["有効", "有効", "有効", "有効", "有効", "停止", "申請中", "完了"]),
      priority: r.chance(0.5) ? r.pick([100, 200, 300, 400, 500, 600, 700, 800, 900]) : r.int(1, 999),
      boost: r.pick([0, 0, 0, 100, 200]), kind: r.pick(["任意", "任意", "光学", "SAR", "IR"]),
      series: r.chance(0.15) ? [r.pick(["ALOS", "WorldView", "GRUS", "ICEYE"])] : [],
      satellites: r.chance(0.15) && sats.length ? [r.pick(sats).name, ...(r.chance(0.3) ? ["なし衛星"] : [])] : [],
      modes: r.chance(0.1) ? [r.pick(["スポットライト", "ストリップマップ", "スポット"])] : [],
      offNadirMin: r.chance(0.1) ? r.pick([0, 5, 20]) : null, offNadirMax: r.chance(0.15) ? r.pick([10, 20, 30, 50]) : null,
      incidenceMin: null, incidenceMax: null,
      lookSide: r.pick(["任意", "任意", "任意", "右", "左"]), orbitDir: r.pick(["任意", "任意", "昇交", "降交"]),
      resolution: r.chance(0.2) ? r.pick([0.5, 1, 3, 10]) : null,
      timeOfDay: r.pick(["任意", "任意", "任意", "昼", "夜", "時刻"]), timeFrom: "", timeTo: "",
      cloudNoGo: r.chance(0.4) ? r.pick([10, 30, 50, 80]) : null,
      timesMin: r.chance(0.8) ? 1 : r.int(2, 3), timesMax: null, timesGap: r.chance(0.2) ? r.pick([1, 2, 3]) : null,
      systems: r.chance(0.2) ? r.some(SYSTEMS, 2) : [], shapeKind: r.pick(["範囲", "範囲", "点"]),
      created: noonOf(start) - r.int(1, 200) * 3_600_000,
    };
    if (req.timeOfDay === "時刻") {
      req.timeFrom = r.pick(["9:00", "10時", "22:30"]);
      req.timeTo = r.pick(["15:00", "3:00", ""]);
    }
    if ((req.timesMin as number) > 1 && r.chance(0.5)) req.timesMax = (req.timesMin as number) + r.int(0, 2);
    req.rings = ringOf(r, req.shapeKind === "点");
    out.push(req);
  }
  return out;
}

export function cloudsOf(r: Rng, start: Day, days: number, ids: string[]): Record<string, unknown> | null {
  if (r.chance(0.2)) return null;
  const out: Record<string, unknown> = {};
  for (let i = 0; i < days; i++) {
    if (r.chance(0.2)) continue;
    const values: Record<string, number | null> = {};
    for (const id of ids) if (r.chance(0.8)) values[id] = r.chance(0.1) ? null : Math.round(r.next() * 1000) / 10;
    out[addDays(start, i)] = { values, timed: ids.filter(() => r.chance(0.2)) };
  }
  return out;
}

export const QUOTA_FIELDS = { sensor: "SENSOR", mode: "SENSOR_MODE", limit: "ANNUAL_LIMIT", startMonth: "START_MONTH",
  initialUsed: "INITIAL_USED", countFrom: "COUNT_FROM", note: "NOTE" };
export const SHARE_FIELDS = { sensor: "SENSOR", mode: "SENSOR_MODE", yearStart: "YEAR_START", team: "REQUEST_GROUP",
  share: "SHARE_SCENES", note: "NOTE" };

export function quotasOfCase(r: Rng, start: Day, sats: Record<string, unknown>[], ids: string[]): Record<string, unknown> | null {
  if (r.chance(0.3) || !sats.length) return null;
  const quotaRows: Record<string, unknown>[] = [];
  const shareRows: Record<string, unknown>[] = [];
  const used = new Set<string>();
  for (let i = 0; i < r.int(1, 4); i++) {
    const s = r.pick(sats);
    const mode = r.chance(0.5) ? (s.mode as string | null) ?? "" : "";
    quotaRows.push({
      OBJECTID: i + 1, SENSOR: r.chance(0.1) ? (s.sensor as string).toLowerCase() : s.sensor, SENSOR_MODE: mode,
      ANNUAL_LIMIT: r.chance(0.15) ? null : r.chance(0.1) ? `${r.int(0, 60)}` : r.int(0, 60),
      START_MONTH: r.pick([1, 4, 4, 10, null, 13]), INITIAL_USED: r.chance(0.3) ? r.int(0, 20) : null,
      COUNT_FROM: r.chance(0.3) ? r.pick(["2026-04-01", "2026/10/01", noonOf("2026-06-01")]) : null, NOTE: "",
    });
    if (r.chance(0.5)) {
      for (const team of r.some(TEAMS.slice(0, 3))) {
        shareRows.push({ OBJECTID: shareRows.length + 1, SENSOR: s.sensor, SENSOR_MODE: mode, YEAR_START: r.pick(["2026-04-01", "2026-01-01", "2026-10-01"]),
          REQUEST_GROUP: team, SHARE_SCENES: r.int(0, 30), NOTE: "" });
      }
    }
    used.add(String(s.sensor));
  }
  const shots: Record<string, unknown>[] = [];
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < r.int(0, 25); i++) {
    const s = r.pick(sats);
    const day = addDays(start, r.int(-300, 5));
    const shotId = `S${i}`;
    const requestId = ids.length ? r.pick(ids) : "";
    shots.push({ shotId, day, satellite: s.name, passTime: noonOf(day), scenes: r.chance(0.05) ? null : r.int(0, 6), requestId,
      sensor: s.sensor, mode: s.mode ?? "", captured: r.pick(["未判定", "撮像済み", "未撮像", "撮像済み"]),
      uncounted: r.chance(0.1) ? r.int(0, 3) : null, team: r.chance(0.5) ? r.pick(TEAMS) : "" });
    if (r.chance(0.4)) rows.push({ day, requestId, shotId, result: r.pick(["採用", "見送り"]), captured: r.pick(["未判定", "撮像済み", "未撮像"]) });
  }
  return {
    quotaFields: QUOTA_FIELDS, quotaRows, shareFields: SHARE_FIELDS, shareRows, shots, rows, looked: r.chance(0.9),
    parents: { 第3班: "第1班", 第1班: "全体" }, order: { 全体: 0, 第1班: 1, 第2班: 2, 第3班: 3 },
    requestTeams: Object.fromEntries(ids.filter(() => r.chance(0.2)).map((id) => [id, r.pick(TEAMS)])),
  };
}

export function caseOf(seed: number): Record<string, unknown> {
  const r = rng(seed);
  const start = addDays("2026-12-01", r.int(0, 120));
  const days = r.int(1, 20);
  const sats = satsOf(r);
  const systems = systemsOf(r, sats);
  const requests = requestsOf(r, start, sats, days);
  const ids = requests.map((q) => String(q.id));
  const history = ids.filter(() => r.chance(0.2)).map((id) => ({ day: addDays(start, -1), requestId: id,
    captured: r.pick(["未撮像", "未撮像", "撮像済み"]), boostDone: r.pick([0, 0, 1]), result: "採用" }));
  const changes: Record<string, unknown> = {};
  for (const s of systems as { system: string }[]) {
    if (r.chance(0.3)) changes[s.system] = { enabled: r.chance(0.8), count: r.chance(0.7) ? r.int(0, 6) : null,
      scenes: r.chance(0.4) ? r.int(0, 15) : null, quota: r.chance(0.3) ? { 定点: r.int(0, 3) } : {} };
  }
  return {
    op: r.pick(["simulate", "simulate", "allocate"]), seed, start, days, systems, sats, requests, history,
    clouds: cloudsOf(r, start, days, ids), quotas: quotasOfCase(r, start, sats, ids),
    changes: Object.keys(changes).length ? changes : null,
    manual: Object.fromEntries(ids.filter(() => r.chance(0.08)).map((id) => [id, r.pick(["採用", "見送り"])])),
  };
}

/** 年間撮像上限だけの場面（ある日の各上限の年）。 */
export function quotaCaseOf(seed: number): Record<string, unknown> {
  const c = caseOf(seed);
  const r = rng(seed + 1);
  const start = c.start as Day;
  return { ...c, op: "quota", limited: r.chance(0.3),
    replanned: r.chance(0.5) ? [addDays(start, -r.int(0, 30)), addDays(start, r.int(0, 10))] : null };
}

// --- TS 側 ----------------------------------------------------------------------------------

export const requestOf = (d: Record<string, unknown>): ImagingRequest =>
  newRequest(String(d.id), { ...d, start: d.start ?? NaN, end: d.end ?? NaN } as Partial<ImagingRequest>);

export const satOf = (d: Record<string, unknown>): SatelliteSpec => ({ ...d, aliases: [...((d.aliases as string[]) ?? [])] }) as unknown as SatelliteSpec;

export const historyOf = (d: Record<string, any>): HistoryRow => ({ day: d.day ?? "", requestId: d.requestId, result: d.result ?? "採用",
  captured: d.captured ?? "未判定", adoption: d.adoption ?? "", boostDone: d.boostDone ?? 0, shotId: d.shotId ?? "" });

export const shotOf = (d: Record<string, any>): ShotRow => ({ shotId: d.shotId, day: d.day, satellite: d.satellite ?? "", passTime: d.passTime ?? null,
  scenes: d.scenes ?? null, requestId: d.requestId ?? "", sensor: d.sensor ?? "", mode: d.mode ?? "", captured: d.captured ?? "未判定",
  uncounted: d.uncounted ?? null, team: d.team ?? "" });

export function quotaDataOf(d: Record<string, any>): QuotaData {
  const out = new QuotaData();
  out.quotas = quotasOf(d.quotaRows ?? [], d.quotaFields, out.problems);
  out.shots = (d.shots ?? []).map(shotOf);
  for (const row of (d.rows ?? []).map(historyOf)) {
    if (!out.rows.has(row.shotId)) out.rows.set(row.shotId, []);
    out.rows.get(row.shotId)!.push(row);
  }
  out.looked = d.looked ?? true;
  out.shares = sharesOf(d.shareRows ?? [], d.shareFields ?? {}, out.problems);
  out.parents = { ...(d.parents ?? {}) };
  out.order = { ...(d.order ?? {}) };
  out.requestTeams = { ...(d.requestTeams ?? {}) };
  return out;
}

export function cloudsOfCase(d: Record<string, any> | null): ((day: Day) => Clouds) | null {
  if (!d) return null;
  return (day) => {
    const got = d[day] ?? {};
    return { values: new Map(Object.entries(got.values ?? {})), timed: new Set(got.timed ?? []) } as Clouds;
  };
}

export function systemsOut(systems: readonly ExportSystem[]): unknown[] {
  return systems.map((s) => ({ system: s.system, label: s.label, kind: s.kind, kinds: s.kinds, series: s.series, satellites: s.satellites,
    order: s.order, limit: s.limit, quota: s.quota, sceneKm: s.sceneKm, orbit: s.orbit, merge: s.merge, mergeMargin: s.mergeMargin,
    share: s.share, useTime: [s.useTime.setup, s.useTime.perPass, s.useTime.perDay] }));
}

export function changesOf(d: Record<string, any>): Map<string, SystemChange> {
  return new Map(Object.entries(d).map(([k, v]) => [k, { enabled: v.enabled, count: v.count ?? null, scenes: v.scenes ?? null, quota: { ...(v.quota ?? {}) } }]));
}
