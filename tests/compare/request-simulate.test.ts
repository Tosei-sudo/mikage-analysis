// MIKAGE の日次の計算（mikage/core/request）と、その TS への移し（src/request）の答えを比べる。
// 乱数で作った場面（依頼・システム・衛星・雲量・出力履歴・年間撮像上限・チームの配分）を、同じ JSON で
// Python（tests/compare/request_py.py、MIKAGE_DIR の mikage）と TS に通す。MIKAGE がなければ飛ばす。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { allocate, chanceText, gather, kindText, occurrenceText, paceText, roomText } from "../../src/request/daily";
import { newRequest, type ImagingRequest } from "../../src/request/model";
import type { SatelliteSpec } from "../../src/request/plan";
import { addDays, type Day } from "../../src/request/py";
import { QuotaData, quotaLabel, quotasOf, type HistoryRow, type ShotRow } from "../../src/request/quota";
import { sharesOf } from "../../src/request/shares";
import { changedSystems, missedIds, simulate, SUMMARY, type SystemChange } from "../../src/request/simulate";
import { exportSystemsOf, type ExportSystem } from "../../src/request/systems";
import { noClouds, type Clouds } from "../../src/request/weather";

const here = dirname(fileURLToPath(import.meta.url));

/** MIKAGE（QGIS_SKYWATCH）の場所: MIKAGE_DIR、なければ隣の ../QGIS_SKYWATCH。なければ null。 */
function mikageDir(): string | null {
  const given = process.env.MIKAGE_DIR;
  for (const dir of [given, resolve(here, "../../../QGIS_SKYWATCH")]) {
    if (dir && existsSync(resolve(dir, "mikage/core/request/daily.py"))) return dir;
  }
  return null;
}

const MIKAGE = mikageDir();

function runPython(cases: unknown[]): any[] {
  const got = spawnSync(process.env.PYTHON || "python3", [resolve(here, "request_py.py")], {
    input: JSON.stringify(cases),
    env: { ...process.env, PYTHONPATH: MIKAGE!, PYTHONIOENCODING: "utf-8" },
    maxBuffer: 1 << 30,
    encoding: "utf8",
  });
  if (got.status !== 0) throw new Error(`Python が止まった: ${got.stderr}`);
  return JSON.parse(got.stdout);
}

// --- 場面を作る -----------------------------------------------------------------------------

/** 決まった種からの乱数（mulberry32）。 */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)];
  const chance = (p: number) => next() < p;
  const some = <T,>(xs: readonly T[], most = xs.length): T[] => xs.filter(() => chance(0.5)).slice(0, most);
  return { next, int, pick, chance, some };
}

type Rng = ReturnType<typeof rng>;

const DAY_MS = 86_400_000;
/** JST のその日の正午（ms）。 */
const noonOf = (day: Day) => Date.parse(`${day}T12:00:00+09:00`);

const SATS: readonly Record<string, unknown>[] = [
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

const SYSTEMS = ["システムA", "システムB", "システムC"];
const TEAMS = ["第1班", "第2班", "第3班", ""];

function satsOf(r: Rng): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const s of r.some(SATS)) {
    const modes = s.modes as [string | null, number, number, number][];
    for (const [mode, resolution, scenesPerPass, maxPerDay] of modes) {
      if (modes.length > 1 && r.chance(0.2)) continue;
      out.push({
        name: s.name, id: s.id, tle1: "", tle2: "", maxOffNadir: r.pick([25, 30, 45]), minOffNadir: r.pick([0, 0, 10]),
        swath: 10, length: 10, scenesPerPass, minInterval: 60, maxPerDay: r.chance(0.2) ? 0 : maxPerDay, leadTime: 24,
        series: s.series, lookSide: r.pick(["両方", "両方", "右"]), sar: s.sar, source: "カタログ", sensor: s.sensor, mode,
        resolution, system: r.chance(0.3) ? r.pick(SYSTEMS) : null, aliases: r.chance(0.2) ? [`${s.name}別名`] : [],
        shotsPerPass: 0, kindName: s.kindName, daylight: s.daylight, minSunElevation: null, maxSquint: 0,
      });
    }
  }
  return out;
}

function systemsOf(r: Rng, sats: Record<string, unknown>[]): unknown[] {
  const names = SYSTEMS.slice(0, r.int(1, 3));
  return names.map((system, i) => {
    const s: Record<string, unknown> = { system, columns: [{ key: "ID", source: "id" }] };
    if (r.chance(0.3)) s.label = `${system}（衛星会社）`;
    if (r.chance(0.6)) s.kind = r.pick(["両方", "光学", "SAR", ["光学", "IR"], "IR"]);
    if (r.chance(0.3)) s.series = r.some(["ALOS", "ASNARO", "WorldView", "GRUS", "ICEYE", "Landsat"], 2);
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

function ringOf(r: Rng, small: boolean): number[][][] {
  const lon = 130 + r.next() * 10, lat = 30 + r.next() * 10, w = small ? 0.01 : r.pick([0.05, 0.2, 1]);
  return [[[lon, lat], [lon + w, lat], [lon + w, lat + w], [lon, lat + w], [lon, lat]]];
}

function requestsOf(r: Rng, start: Day, sats: Record<string, unknown>[], days: number): Record<string, unknown>[] {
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

function cloudsOf(r: Rng, start: Day, days: number, ids: string[]): Record<string, unknown> | null {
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

const QUOTA_FIELDS = { sensor: "SENSOR", mode: "SENSOR_MODE", limit: "ANNUAL_LIMIT", startMonth: "START_MONTH",
  initialUsed: "INITIAL_USED", countFrom: "COUNT_FROM", note: "NOTE" };
const SHARE_FIELDS = { sensor: "SENSOR", mode: "SENSOR_MODE", yearStart: "YEAR_START", team: "REQUEST_GROUP",
  share: "SHARE_SCENES", note: "NOTE" };

function quotasOfCase(r: Rng, start: Day, sats: Record<string, unknown>[], ids: string[]): Record<string, unknown> | null {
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

function caseOf(seed: number): Record<string, unknown> {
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
function quotaCaseOf(seed: number): Record<string, unknown> {
  const c = caseOf(seed);
  const r = rng(seed + 1);
  const start = c.start as Day;
  return { ...c, op: "quota", limited: r.chance(0.3),
    replanned: r.chance(0.5) ? [addDays(start, -r.int(0, 30)), addDays(start, r.int(0, 10))] : null };
}

// --- TS 側 ----------------------------------------------------------------------------------

const requestOf = (d: Record<string, unknown>): ImagingRequest =>
  newRequest(String(d.id), { ...d, start: d.start ?? NaN, end: d.end ?? NaN } as Partial<ImagingRequest>);

const satOf = (d: Record<string, unknown>): SatelliteSpec => ({ ...d, aliases: [...((d.aliases as string[]) ?? [])] }) as unknown as SatelliteSpec;

const historyOf = (d: Record<string, any>): HistoryRow => ({ day: d.day ?? "", requestId: d.requestId, result: d.result ?? "採用",
  captured: d.captured ?? "未判定", adoption: d.adoption ?? "", boostDone: d.boostDone ?? 0, shotId: d.shotId ?? "" });

const shotOf = (d: Record<string, any>): ShotRow => ({ shotId: d.shotId, day: d.day, satellite: d.satellite ?? "", passTime: d.passTime ?? null,
  scenes: d.scenes ?? null, requestId: d.requestId ?? "", sensor: d.sensor ?? "", mode: d.mode ?? "", captured: d.captured ?? "未判定",
  uncounted: d.uncounted ?? null, team: d.team ?? "" });

function quotaDataOf(d: Record<string, any>): QuotaData {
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

function cloudsOfCase(d: Record<string, any> | null): ((day: Day) => Clouds) | null {
  if (!d) return null;
  return (day) => {
    const got = d[day] ?? {};
    return { values: new Map(Object.entries(got.values ?? {})), timed: new Set(got.timed ?? []) } as Clouds;
  };
}

function systemsOut(systems: readonly ExportSystem[]): unknown[] {
  return systems.map((s) => ({ system: s.system, label: s.label, kind: s.kind, kinds: s.kinds, series: s.series, satellites: s.satellites,
    order: s.order, limit: s.limit, quota: s.quota, sceneKm: s.sceneKm, orbit: s.orbit, merge: s.merge, mergeMargin: s.mergeMargin,
    share: s.share, useTime: [s.useTime.setup, s.useTime.perPass, s.useTime.perDay] }));
}

function changesOf(d: Record<string, any>): Map<string, SystemChange> {
  return new Map(Object.entries(d).map(([k, v]) => [k, { enabled: v.enabled, count: v.count ?? null, scenes: v.scenes ?? null, quota: { ...(v.quota ?? {}) } }]));
}

function runTs(c: Record<string, any>): unknown {
  const problems: string[] = [];
  let systems = exportSystemsOf(c.systems, problems);
  if (c.op === "systems") return { systems: systemsOut(systems), problems };
  const sats = (c.sats ?? []).map(satOf);
  const requests = (c.requests ?? []).map(requestOf);
  const history = (c.history ?? []).map(historyOf);
  const quotas = c.quotas ? quotaDataOf(c.quotas) : null;
  if (c.op === "quota") {
    const day = c.start as Day;
    const usages = quotas!.usages(day, c.replanned ?? null, new Map(), c.limited ?? false);
    return { problems: quotas!.problems, usages: usages.map((u) => ({
      label: quotaLabel(u.quota), window: [u.window.first, u.window.end], initial: u.initial, used: u.used, pending: u.pending,
      uncounted: u.uncounted, remaining: u.remaining, pace: u.pace(day), text: u.text(), paceText: u.paceText(day), low: u.low(),
      teams: u.teams.map((p) => [p.team, p.share, p.used, p.pending, p.remaining]),
      shots: u.shots.map((x) => [x.shot.shotId, x.state, x.team, x.pool, x.replanned]),
    })) };
  }
  if (c.changes) systems = changedSystems(systems, changesOf(c.changes));
  const start = c.start as Day;
  const clouds = cloudsOfCase(c.clouds);
  const now = Date.now();
  if (c.op === "allocate") {
    const missed = missedIds(history);
    let cands = gather(requests, start, sats, clouds ? clouds(start) : noClouds(), missed);
    for (const cand of cands) {
      const hand = c.manual?.[cand.key];
      if (hand) cand.manual = hand;
    }
    const book = quotas !== null && quotas.quotas.length ? quotas.book(start) : undefined;
    cands = allocate(cands, systems, sats, { day: start, quotas: book, now });
    return {
      cands: cands.map((x) => ({
        key: x.key, result: x.result, reason: x.reason, system: x.system?.system ?? null,
        satellite: x.satellite ? [x.satellite.name, x.satellite.mode ?? null] : null, scenes: x.scenes, warnings: x.warnings,
        boostOffer: x.boostOffer, boostReason: x.boostReason, priority: x.priority, held: x.held, near: x.near, weather: x.weather,
        mixed: x.mixed, cloud: x.cloud, opticalCloud: x.opticalCloud, cloudyKinds: x.cloudyKinds, paced: x.paced?.[0] ?? null,
        texts: [kindText(x), paceText(x), occurrenceText(x), chanceText(x)],
      })),
      rooms: Object.fromEntries(roomText(cands, systems, sats, start, now)),
    };
  }
  const s = simulate(requests, start, c.days, systems, sats, { clouds, history, quotas, now });
  return {
    days: s.days.map((d) => ({
      day: d.day, candidates: d.candidates, taken: d.taken, over: d.over, spilled: d.spilled, cloud: d.cloud, noSystem: d.noSystem,
      noPass: d.noPass, merged: d.merged, raised: d.raised, carried: d.carried, lost: d.lost, short: d.short, quota: d.quota,
      useTime: d.useTime, outage: d.outage, partial: d.partial, expired: d.expired.map((e) => [e.request.id, e.day, e.reason]),
      used: Object.fromEntries([...d.used.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    })),
    summary: SUMMARY.map(([label, f]) => [label, f(s)]),
  };
}

// --- 比べる ---------------------------------------------------------------------------------

const CASES = Number(process.env.COMPARE_CASES || 300);

describe.skipIf(MIKAGE === null)("日次の計算（MIKAGE の Python と同じ答え）", () => {
  const cases = Array.from({ length: CASES }, (_, i) => caseOf(1000 + i));
  const systemsCases: Record<string, unknown>[] = Array.from({ length: 60 }, (_, i) => ({ ...caseOf(5000 + i), op: "systems" }));
  const quotaCases = Array.from({ length: 200 }, (_, i) => quotaCaseOf(8000 + i)).filter((c) => c.quotas !== null);
  let py: any[] = [];

  it("Python に通せる", () => {
    py = runPython([...cases, ...systemsCases, ...quotaCases]);
    expect(py.length).toBe(cases.length + systemsCases.length + quotaCases.length);
  }, 120_000);

  it("requestExports の読み方", () => {
    systemsCases.forEach((c, i) => {
      expect(runTs(c), `種 ${c.seed}`).toEqual(py[cases.length + i]);
    });
  });

  it("年間撮像上限の使った枚数・残り・チームの配分", () => {
    const at = cases.length + systemsCases.length;
    quotaCases.forEach((c, i) => {
      expect(py[at + i]?.error, `種 ${c.seed}（Python）`).toBeUndefined();
      expect(JSON.parse(JSON.stringify(runTs(c))), `種 ${c.seed}（quota）`).toEqual(py[at + i]);
    });
  });

  it("割り当て・上限シミュレーション", () => {
    let errors = 0;
    cases.forEach((c, i) => {
      if (py[i]?.error) errors++;
      expect(py[i]?.error, `種 ${c.seed}（Python）`).toBeUndefined();
      expect(JSON.parse(JSON.stringify(runTs(c))), `種 ${c.seed}（${c.op}）`).toEqual(py[i]);
    });
    expect(errors).toBe(0);
  });
});
