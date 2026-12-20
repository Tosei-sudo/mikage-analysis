// MIKAGE の日次の計算の軌道の道（mikage/core/request: passes・shots・use_time・geometry・chances・workflow と daily・simulate の
// 軌道の枝）と、その TS への移し（src/request）の答えを比べる。乱数で作った場面（TLE のある衛星・依頼・システム・雲量予報・撮像済みの
// 範囲・前回の撮り方・ほかの日の使用・年間撮像上限）を、同じ JSON で Python（tests/compare/request_orbit_py.py）と TS に通す。
// 軌道は TS が satellite.js、MIKAGE が sgp4 で、時刻と角度の数は下の桁が違う（plan-compare.test.ts と同じ幅で比べる）。画面の文は
// そのまま比べる。
// MIKAGE がなければ飛ばす。
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { keyOf, type CloudSeries } from "../../src/orbit/weather";
import { aheadSpan, chancesOf, wanted, type Chances } from "../../src/request/chances";
import { newCovered, type Covered } from "../../src/request/covered";
import {
  type Candidate, allocate, chanceText, cloudTip, coverText, gather, kindText, mergeText, occurrenceText, paceText, partText,
  passText, roomText, satelliteName,
} from "../../src/request/daily";
import { type LastLook, lookText } from "../../src/request/geometry";
import { newRequest, type ImagingRequest } from "../../src/request/model";
import { type Passes, dayPasses, findPasses } from "../../src/request/passes";
import type { SatelliteSpec } from "../../src/request/plan";
import { addDays, type Day, daysBetween } from "../../src/request/py";
import { QuotaData, quotasOf, type HistoryRow } from "../../src/request/quota";
import { missedIds, horizonDays, runPasses, simulate, SUMMARY } from "../../src/request/simulate";
import { exportSystemsOf } from "../../src/request/systems";
import { type OtherUse, UseBook } from "../../src/request/use-time";
import type { Clouds } from "../../src/request/weather";
import { cloudsOf, forecastPlaces, orbiting, radarOf } from "../../src/request/workflow";
import { MIKAGE, rng } from "./request-run";

const here = dirname(fileURLToPath(import.meta.url));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function runPython(cases: unknown[]): any[] {
  const got = spawnSync(process.env.PYTHON || "python3", [resolve(here, "request_orbit_py.py")], {
    input: JSON.stringify(cases),
    env: { ...process.env, PYTHONPATH: MIKAGE!, PYTHONIOENCODING: "utf-8", PYTHONDONTWRITEBYTECODE: "1" },
    maxBuffer: 1 << 30,
    encoding: "utf8",
  });
  if (got.status !== 0) throw new Error(`Python が止まった: ${got.stderr}`);
  return JSON.parse(got.stdout);
}

// --- 場面を作る -----------------------------------------------------------------------------

type Rng = ReturnType<typeof rng> & { between: (lo: number, hi: number) => number };
const rngOf = (seed: number): Rng => {
  const r = rng(seed);
  return { ...r, between: (lo, hi) => lo + r.next() * (hi - lo) };
};

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** JST のその日の正午（ms）。 */
const noonOf = (day: Day) => Date.parse(`${day}T12:00:00+09:00`);
const SYSTEMS = ["システムA", "システムB", "システムC"];
const SERIES = ["ALPHA", "BETA", "GAMMA", "DELTA"];
const TEAMS = ["第1班", "第2班", ""];

function checksum(line: string): string {
  let sum = 0;
  for (const ch of line.slice(0, 68)) {
    if (ch >= "0" && ch <= "9") sum += Number(ch);
    else if (ch === "-") sum += 1;
  }
  return String(sum % 10);
}

/** 元期 epoch（ms）と軌道要素の TLE の 2 行（plan-compare.test.ts と同じ作り）。 */
function tle(n: number, epoch: number, incl: number, raan: number, ecc: number, argp: number, ma: number, mm: number): [string, string] {
  const sn = String(90000 + n).padStart(5, "0");
  const year = new Date(epoch).getUTCFullYear();
  const doy = (epoch - Date.UTC(year, 0, 1)) / DAY + 1;
  const ep = `${String(year % 100).padStart(2, "0")}${doy.toFixed(8).padStart(12, "0")}`;
  const l1 = `1 ${sn}U 26${String(n % 1000).padStart(3, "0")}A   ${ep}  .00000100  00000-0 ${"40000-4".padStart(8)} 0  999`;
  const l2 = `2 ${sn} ${incl.toFixed(4).padStart(8)} ${raan.toFixed(4).padStart(8)} ${String(Math.round(ecc * 1e7)).padStart(7, "0")} ${argp.toFixed(4).padStart(8)} ${ma.toFixed(4).padStart(8)} ${mm.toFixed(8).padStart(11)}${String(1000 + n).padStart(5)}`;
  return [l1 + checksum(l1), l2 + checksum(l2)];
}

function satsOf(r: Rng, epoch: number): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  const n = r.int(4, 9);
  for (let i = 0; i < n; i++) {
    // 前の衛星の別のモード（同じ機体・軌道）もときどき
    const same = i > 0 && r.chance(0.25) ? out[i - 1] : null;
    // ときどき TLE のない衛星（数え方）
    const [tle1, tle2] = same ? [same.tle1, same.tle2] : r.chance(0.12) ? ["", ""]
      : tle(i + 1, epoch - r.between(0, 2) * DAY, r.between(45, 99), r.between(0, 360), r.between(0.0001, 0.0015), r.between(0, 360),
        r.between(0, 360), r.between(14.2, 15.6));
    const sar = same ? same.sar : r.chance(0.5);
    const kindName = sar ? "SAR" : r.chance(0.85) ? "光学" : "IR";
    const swath = r.pick([10, 15, 25, 40]);
    out.push({
      name: same ? same.name : `SAT-${i + 1}`, id: same ? same.id : `T${i + 1}`, tle1, tle2, maxOffNadir: r.pick([35, 45, 50, 55]),
      minOffNadir: sar && r.chance(0.5) ? r.pick([10, 15]) : 0, swath, length: r.chance(0.5) ? swath : swath * 1.5,
      scenesPerPass: r.int(1, 4), minInterval: r.pick([0, 0, 30, 90]), maxPerDay: r.pick([0, 0, 2, 4, 6]), leadTime: r.pick([0, 0, 0, 12, 24]),
      series: same ? same.series : r.pick(SERIES), lookSide: r.pick(["both", "both", "right", "left"]), sar, source: "テスト",
      sensor: same ? same.sensor : `SEN${i + 1}`, mode: same ? `モード${i}` : r.chance(0.5) ? "標準" : null,
      resolution: r.pick([0.3, 0.5, 1, 3, null]), system: r.chance(0.3) ? r.pick(SYSTEMS) : null, aliases: [],
      shotsPerPass: r.pick([0, 0, 1, 2]), kindName, daylight: kindName === "光学", minSunElevation: r.chance(0.2) ? r.pick([0, 20]) : null,
      maxSquint: r.chance(0.3) ? r.pick([10, 20]) : 0,
    });
  }
  return out;
}

function systemsOf(r: Rng): Record<string, unknown>[] {
  const names = SYSTEMS.slice(0, r.int(1, 3));
  return names.map((system, i) => {
    const s: Record<string, unknown> = { system, columns: [{ key: "ID", source: "id" }] };
    if (r.chance(0.2)) s.kind = r.pick(["両方", "光学", "SAR", ["光学", "IR"]]);
    // シリーズを分け合う（ときどき重ねる・抜ける）
    s.series = SERIES.filter((_, k) => (k % names.length === i ? !r.chance(0.1) : r.chance(0.15)));
    if (r.chance(0.7)) {
      const limit: Record<string, number> = {};
      if (r.chance(0.8)) limit.count = r.int(1, 10);
      if (r.chance(0.5)) limit.scenes = r.int(2, 30);
      s.limit = limit;
    }
    if (r.chance(0.2)) s.quota = { 定点: r.int(0, 4), 臨時: r.int(0, 4) };
    if (r.chance(0.15)) s.orbit = false;
    if (r.chance(0.15)) s.merge = false;
    if (r.chance(0.2)) s.mergeMargin = r.pick([0, 2000]);
    if (r.chance(0.15)) s.share = false;
    if (r.chance(0.5)) {
      s.useTime = { setupSeconds: r.int(0, 30), perPass: r.chance(0.6) ? r.int(10, 120) : null, perDay: r.chance(0.5) ? r.int(20, 300) : null };
    }
    return s;
  });
}

function ringOf(r: Rng, lon: number, lat: number, w: number, h = w): number[][][] {
  return [[[lon, lat], [lon + w, lat], [lon + w, lat + h], [lon, lat + h], [lon, lat]]];
}

function requestsOf(r: Rng, start: Day, sats: Record<string, any>[], days: number): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const n = r.int(4, 16);
  for (let i = 0; i < n; i++) {
    const category = r.pick(["定点", "臨時"]);
    const first = noonOf(addDays(start, r.int(-5, days - 1))) - r.int(0, 11) * HOUR;
    const shapeKind = r.pick(["範囲", "範囲", "点"]);
    // 近くに集めて（まとめ）、ときどき大きな範囲（分担）
    // ときどき前の依頼のすぐ近く（1 回の撮像にまとめられる）
    const near = out.length && r.chance(0.5) ? (out[r.int(0, out.length - 1)].rings as number[][][])[0][0] : null;
    const lon = near ? near[0] + r.between(-0.02, 0.02) : 134 + r.next() * 1.5;
    const lat = near ? near[1] + r.between(-0.02, 0.02) : 34 + r.next() * 1.5;
    const w = shapeKind === "点" ? 0.005 : near ? r.pick([0.01, 0.02, 0.05]) : r.pick([0.02, 0.05, 0.1, 0.3, 0.8]);
    const req: Record<string, unknown> = {
      id: `R${String(i).padStart(3, "0")}`, name: `依頼${i}`, group: r.pick(TEAMS), category,
      achieve: category === "定点" ? r.pick(["毎回", "毎回", "期間内1回"]) : r.pick(["期間内1回", "期間内1回", "毎回"]),
      start: first, end: first + r.int(1, 12) * DAY + r.int(0, 11) * HOUR,
      repeat: r.pick(["毎日", "毎日", "毎日", "曜日:月水金", "間隔:2"]), status: r.pick(["有効", "有効", "有効", "有効", "停止"]),
      priority: r.chance(0.5) ? r.pick([100, 300, 500, 700, 900]) : r.int(1, 999), boost: r.pick([0, 0, 0, 100]),
      kind: r.pick(["任意", "任意", "任意", "光学", "SAR", "IR"]), series: r.chance(0.1) ? [r.pick(SERIES)] : [],
      satellites: r.chance(0.15) && sats.length ? [r.pick(sats).name] : [], modes: r.chance(0.08) ? ["標準"] : [],
      offNadirMin: r.chance(0.08) ? r.pick([5, 15]) : null, offNadirMax: r.chance(0.15) ? r.pick([15, 25, 35]) : null,
      incidenceMin: r.chance(0.05) ? 20 : null, incidenceMax: r.chance(0.08) ? r.pick([35, 45]) : null,
      lookSide: r.pick(["任意", "任意", "任意", "右", "左"]), orbitDir: r.pick(["任意", "任意", "昇交", "降交"]),
      resolution: r.chance(0.15) ? r.pick([0.5, 1, 3]) : null, timeOfDay: r.pick(["任意", "任意", "任意", "昼", "夜", "時刻"]),
      timeFrom: "", timeTo: "", cloudNoGo: r.chance(0.5) ? r.pick([30, 50, 80]) : null,
      timesMin: r.chance(0.85) ? 1 : 2, timesMax: null, timesGap: r.chance(0.2) ? r.pick([1, 3]) : null,
      systems: r.chance(0.15) ? r.some(SYSTEMS, 2) : [], shapeKind, rings: ringOf(r, lon, lat, w, w * r.pick([1, 0.5, 1.5])),
      created: noonOf(start) - r.int(1, 200) * HOUR,
    };
    if (req.timeOfDay === "時刻") {
      req.timeFrom = r.pick(["9:00", "6時", "21:30"]);
      req.timeTo = r.pick(["15:00", "3:00", ""]);
    }
    out.push(req);
  }
  return out;
}

/** 依頼の範囲を覆う格子（0.25°）の毎時の雲量。 */
function forecastsOf(r: Rng, start: Day, days: number): Record<string, { times: number[]; cover: (number | null)[] }> {
  const out: Record<string, { times: number[]; cover: (number | null)[] }> = {};
  if (r.chance(0.25)) return out;
  const from = noonOf(addDays(start, -1)) - 12 * HOUR;
  const times = Array.from({ length: (days + 2) * 24 }, (_, h) => from + h * HOUR);
  for (let lat = 33.75; lat <= 37.5; lat += 0.25) {
    for (let lon = 133.75; lon <= 137.5; lon += 0.25) {
      const base = r.next() * 100;
      out[keyOf([lon, lat])] = { times, cover: times.map(() => (r.chance(0.02) ? null : Math.round(Math.min(100, Math.max(0, base + (r.next() - 0.5) * 60)) * 10) / 10)) };
    }
  }
  return out;
}

const QUOTA_FIELDS = { sensor: "SENSOR", mode: "SENSOR_MODE", limit: "ANNUAL_LIMIT", startMonth: "START_MONTH",
  initialUsed: "INITIAL_USED", countFrom: "COUNT_FROM", note: "NOTE" };

function quotasOfCase(r: Rng, sats: Record<string, any>[]): Record<string, unknown> | null {
  if (!r.chance(0.35) || !sats.length) return null;
  const quotaRows = Array.from({ length: r.int(1, 2) }, (_, i) => {
    const s = r.pick(sats);
    return { OBJECTID: i + 1, SENSOR: s.sensor, SENSOR_MODE: r.chance(0.5) ? s.mode ?? "" : "", ANNUAL_LIMIT: r.int(2, 12), START_MONTH: 4,
      INITIAL_USED: r.chance(0.5) ? r.int(0, 10) : null, COUNT_FROM: null, NOTE: "" };
  });
  return { quotaFields: QUOTA_FIELDS, quotaRows, shareFields: {}, shareRows: [], shots: [], rows: [], looked: true, parents: {}, order: {}, requestTeams: {} };
}

function caseOf(seed: number, op: string): Record<string, any> {
  const r = rngOf(seed);
  const start = addDays("2026-12-01", r.int(0, 90));
  const days = op === "simulate" ? r.int(2, 4) : 1;
  const epoch = noonOf(start) - r.between(0, 1) * DAY;
  const sats = satsOf(r, epoch);
  const systems = systemsOf(r);
  const requests = requestsOf(r, start, sats, days);
  const ids = requests.map((q) => String(q.id));
  const now = noonOf(addDays(start, -1)) + r.int(-6, 6) * HOUR;
  const c: Record<string, any> = { op, seed, start, days, now, sats, systems, requests, look: r.pick([0, 0, 3, 7]),
    history: ids.filter(() => r.chance(0.15)).map((id) => ({ day: addDays(start, -1), requestId: id, captured: "未撮像", boostDone: 0, result: "採用" })),
    forecasts: forecastsOf(r, start, days), quotas: quotasOfCase(r, sats) };
  if (op === "passes") {
    c.from = noonOf(start) - 12 * HOUR;
    c.to = c.from + r.int(1, 2) * DAY;
    return c;
  }
  if (op === "day") {
    const covered: Record<string, unknown> = {};
    const lastLooks: Record<string, unknown> = {};
    for (const q of requests) {
      const ring = (q.rings as number[][][])[0];
      if (q.achieve === "期間内1回" && q.shapeKind === "範囲" && r.chance(0.3)) {
        // 範囲の左の一部が撮像済み、ときどき右の一部が撮像待ち
        const [[x0, y0], [x1], , [, y1]] = [ring[0], ring[1], ring[2], ring[3]];
        const cut = x0 + (x1 - x0) * r.between(0.2, 0.7);
        covered[String(q.id)] = {
          taken: r.chance(0.7) ? [ringOf(r, x0 - 0.01, y0 - 0.01, cut - x0 + 0.01, y1 - y0 + 0.02)] : [],
          waiting: r.chance(0.5) ? [ringOf(r, cut, y0 - 0.01, (x1 - cut) * 0.5, y1 - y0 + 0.02)] : [],
          waitingDays: [addDays(start, -1)],
        };
      }
      if (q.category === "定点" && r.chance(0.8) && sats.length) {
        const s = r.pick(sats);
        lastLooks[String(q.id)] = { day: addDays(start, -r.int(1, 30)), satellite: s.name, mode: s.mode ?? "",
          orbitDir: r.pick(["昇交", "降交", ""]), lookSide: r.pick(["右", "左", ""]), incidence: r.chance(0.8) ? Math.round(r.between(15, 45) * 10) / 10 : null };
      }
    }
    c.covered = covered;
    c.lastLooks = lastLooks;
    c.others = sats.filter(() => r.chance(0.3)).map((s) => {
      const t = noonOf(start) - 12 * HOUR + r.next() * DAY;
      return { satellite: s.name, start: t, end: t + r.int(5, 60) * 1000, ascending: r.chance(0.5), passId: "" };
    });
    c.manual = Object.fromEntries(ids.filter(() => r.chance(0.08)).map((id) => [id, r.pick(["採用", "見送り"])]));
  }
  return c;
}

// --- TS 側 ----------------------------------------------------------------------------------

const requestOf = (d: Record<string, unknown>): ImagingRequest =>
  newRequest(String(d.id), { ...d, start: d.start ?? NaN, end: d.end ?? NaN } as Partial<ImagingRequest>);

const satOf = (d: Record<string, unknown>): SatelliteSpec => ({ ...d, aliases: [...((d.aliases as string[]) ?? [])] }) as unknown as SatelliteSpec;

const historyOf = (d: Record<string, any>): HistoryRow => ({ day: d.day ?? "", requestId: d.requestId, result: d.result ?? "採用",
  captured: d.captured ?? "未判定", adoption: d.adoption ?? "", boostDone: d.boostDone ?? 0, shotId: d.shotId ?? "" });

function quotaDataOf(d: Record<string, any>): QuotaData {
  const out = new QuotaData();
  out.quotas = quotasOf(d.quotaRows ?? [], d.quotaFields, out.problems);
  out.looked = d.looked ?? true;
  return out;
}

const forecastsOfCase = (d: Record<string, { times: number[]; cover: (number | null)[] }>): Map<string, CloudSeries> =>
  new Map(Object.entries(d ?? {}).map(([k, v]) => [k, { times: v.times, cover: v.cover.map((x) => x ?? NaN) }]));

const num = (v: number | null | undefined): number | null => (v === null || v === undefined || !Number.isFinite(v) ? null : v);

function passesOut(p: Passes, requests: readonly ImagingRequest[]) {
  return {
    known: [...p.known].sort((a, b) => a - b), problems: p.problems,
    ops: Object.fromEntries(requests.map((r) => [r.id, (p.ops.get(r.id) ?? []).map((o) => ({ satellite: o.satellite, time: o.time,
      offNadir: o.offNadir, incidence: o.incidence, side: o.side, ascending: o.ascending, sunElevation: o.sunElevation, frames: o.frames,
      squint: o.squint, cloud: num(o.cloud) }))])),
    blocked: Object.fromEntries(requests.map((r) => [r.id, (p.blocked.get(r.id) ?? []).map(([i, t]) => [i, t])])),
    offClock: Object.fromEntries(requests.map((r) => [r.id, (p.offClock.get(r.id) ?? []).map(([i, t]) => [i, t])])),
    targets: Object.fromEntries(requests.filter((r) => p.targets.has(r.id)).map((r) => {
      const t = p.targets.get(r.id)!;
      return [r.id, [t.center, t.points.length, t.cells?.length ?? 0]];
    })),
  };
}

function candOut(x: Candidate) {
  return {
    key: x.key, result: x.result, reason: x.reason, system: x.system?.system ?? null,
    satellite: x.satellite ? [x.satellite.name, x.satellite.mode ?? null] : null, scenes: x.scenes, warnings: x.warnings,
    boostOffer: x.boostOffer, boostReason: x.boostReason, priority: x.priority, held: x.held, near: x.near, weather: x.weather,
    mixed: x.mixed, cloud: x.cloud, opticalCloud: x.opticalCloud, cloudyKinds: x.cloudyKinds, paced: x.paced?.[0] ?? null,
    texts: [kindText(x), paceText(x), occurrenceText(x), chanceText(x)],
    shots: x.shots.map((s) => [s.sat, s.time, s.frames, s.side, s.ascending, s.members.length, num(s.gain)]),
    coverage: num(x.coverage), shotCloud: num(x.shotCloud), gain: num(x.gain), part: x.part, parts: x.parts, passId: x.passId,
    useText: x.useText, planned: x.planned, member: x.member, merged: x.merged,
    orbitTexts: [mergeText(x), passText(x), cloudTip(x), partText(x), lookText(x), coverText(x), satelliteName(x)],
  };
}

const cloudsOut = (c: Clouds) => ({
  values: Object.fromEntries([...c.values.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, num(v)])),
  timed: [...c.timed].sort(),
});

const chancesOut = (m: Map<string, Chances> | null) =>
  Object.fromEntries([...(m ?? new Map<string, Chances>()).entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => [k, [v.today, v.left, v.until, v.whole, v.clearer ? [v.clearer[0], v.clearer[1]] : null]]));

function runTs(c: Record<string, any>): unknown {
  const problems: string[] = [];
  const systems = exportSystemsOf(c.systems, problems);
  const sats = (c.sats ?? []).map(satOf);
  const requests = (c.requests ?? []).map(requestOf);
  const now = c.now as number;
  if (c.op === "passes") return passesOut(findPasses(requests, c.from, c.to, sats, now), requests);
  const history = (c.history ?? []).map(historyOf);
  const quotas = c.quotas ? quotaDataOf(c.quotas) : null;
  const forecasts = forecastsOfCase(c.forecasts);
  const start = c.start as Day;
  const look = c.look as number;
  const missed = missedIds(history);
  if (c.op === "day") {
    const day = start;
    const passes = dayPasses(requests, day, sats, now);
    let ahead: Passes | null = null;
    const looked = look > 0 ? wanted(requests, day, missed) : [];
    if (looked.length) {
      const [a, b] = aheadSpan(day, look);
      ahead = findPasses(looked, a, b, sats, now);
    }
    const used = orbiting(systems, sats);
    const clouds = cloudsOf(requests, day, forecasts, { passes, sats: used, radar: radarOf(sats) });
    const chances = ahead ? chancesOf(looked, day, passes, ahead, sats, { forecasts, used, clouds, days: look }) : null;
    const covered = new Map<string, Covered>(Object.entries(c.covered ?? {}).map(([k, v]: [string, any]) =>
      [k, { ...newCovered(), taken: v.taken ?? [], waiting: v.waiting ?? [], waitingDays: v.waitingDays ?? [] }]));
    let cands = gather(requests, day, sats, clouds, missed, covered, chances);
    for (const cand of cands) {
      const last = c.lastLooks?.[cand.request.id];
      cand.lastLook = last ? ({ mode: "", orbitDir: "", lookSide: "", incidence: null, ...last } as LastLook) : null;
      const hand = c.manual?.[cand.key];
      if (hand) cand.manual = hand;
    }
    const book = quotas !== null && quotas.quotas.length ? quotas.book(day) : null;
    const uses = new UseBook((c.others ?? []) as OtherUse[]);
    cands = allocate(cands, systems, sats, { passes, day, quotas: book, uses, now });
    return {
      places: forecastPlaces(requests, day, sats, missed), orbiting: [...used].sort((a, b) => a - b), clouds: cloudsOut(clouds),
      chances: chancesOut(chances), passes: passesOut(passes, requests), cands: cands.map(candOut),
      rooms: Object.fromEntries(roomText(cands, systems, sats, day, now)), useTexts: uses.texts(),
      own: uses.own().map((o) => [o.satellite, o.start, o.end, o.ascending, o.passId]),
    };
  }
  const days = c.days as number;
  const passes = runPasses(requests, start, days, sats, now);
  const used = orbiting(systems, sats);
  const radar = radarOf(sats);
  const clouds = forecasts.size ? (day: Day) => cloudsOf(requests, day, forecasts, { passes, sats: used, radar }) : null;
  const run = horizonDays(start, days);
  const lastDay = run[run.length - 1];
  const chances = look > 0 ? (ledger: readonly ImagingRequest[], day: Day, dayClouds: Clouds) =>
    chancesOf(wanted(ledger, day, day === start ? missed : []), day, passes, passes, sats,
      { forecasts, used, clouds: dayClouds, days: Math.min(look, daysBetween(lastDay, day)) }) : null;
  const s = simulate(requests, start, days, systems, sats, { clouds, history, quotas, passes, chances, now });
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

// --- 比べ方 ---------------------------------------------------------------------------------

/** 数の幅（名前ごと）。軌道の時刻と角度は satellite.js と sgp4 の下の桁の違いの分。 */
const TOL: Record<string, number> = {
  time: 200, planned: 200, start: 200, end: 200, offNadir: 0.05, incidence: 0.05, sunElevation: 0.05, squint: 0.05,
  cloud: 0.05, shotCloud: 0.05, opticalCloud: 0.05, coverage: 0.01, gain: 0.01, values: 0.05, chances: 0.05,
};

/** 依頼 → … の表。 */
const MAPS = new Set(["ops", "blocked", "offClock", "targets", "values", "chances"]);

/** 配列の中の位置の名前（[衛星, 時刻, …] の組）。 */
const POSITIONS: Record<string, string[]> = {
  shots: ["", "time", "", "", "", "", "gain"], own: ["", "start", "end"], blocked: ["", "time"], offClock: ["", "time"],
};

function differs(a: unknown, b: unknown, key: string, at: string, out: string[]): void {
  if (typeof a === "number" && !Number.isFinite(a)) a = null;
  if (typeof b === "number" && !Number.isFinite(b)) b = null;
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) > (TOL[key] ?? 1e-9 * Math.max(1, Math.abs(b)))) out.push(`${at}: ${a} ≠ ${b}`);
    return;
  }
  if (typeof a === "string" && typeof b === "string") {
    if (a !== b) out.push(`${at}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      out.push(`${at}: 長さ ${a.length} ≠ ${b.length}\n  TS: ${JSON.stringify(a).slice(0, 600)}\n  PY: ${JSON.stringify(b).slice(0, 600)}`);
      return;
    }
    const names = POSITIONS[key];
    // [[…], […]] の並び（shots・own・blocked…）は中の組の位置の名前で
    a.forEach((x, i) => differs(x, b[i], names && !Array.isArray(x) ? names[i] || "" : key, `${at}[${i}]`, out));
    return;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    // 依頼 → … の表は表の名前のまま
    for (const k of keys) differs((a as any)[k], (b as any)[k], MAPS.has(key) ? key : k, `${at}.${k}`, out);
    return;
  }
  if (a !== b) out.push(`${at}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
}

// --- 比べる ---------------------------------------------------------------------------------

const CASES = Number(process.env.COMPARE_ORBIT_CASES || 40);

describe.skipIf(MIKAGE === null)("日次の計算の軌道の道（MIKAGE の Python と同じ答え）", () => {
  const cases = [
    ...Array.from({ length: Math.ceil(CASES / 4) }, (_, i) => caseOf(100 + i, "passes")),
    ...Array.from({ length: CASES }, (_, i) => caseOf(2000 + i, "day")),
    ...Array.from({ length: Math.ceil(CASES / 2) }, (_, i) => caseOf(7000 + i, "simulate")),
  ];
  let py: any[] = [];

  it("Python に通せる", () => {
    py = runPython(cases);
    expect(py.length).toBe(cases.length);
    expect(py.filter((x) => x.error).map((x) => x.trace).slice(0, 3).join("\n")).toBe("");
  }, 600_000);

  for (const op of ["passes", "day", "simulate"]) {
    it(op === "passes" ? "依頼ごとのパス" : op === "day" ? "その日の割り当て（パス・まとめ・分担・使用時間・前回の撮り方・残りの機会・雲量）" : "上限シミュレーション（軌道）", () => {
      const problems: string[] = [];
      let taken = 0, shots = 0;
      cases.forEach((c, i) => {
        if (c.op !== op || !py[i]) return;
        const ts = JSON.parse(JSON.stringify(runTs(c)));
        const found: string[] = [];
        differs(ts, py[i], "", `種 ${c.seed}（${op}）`, found);
        problems.push(...found.slice(0, 5));
        if (op === "day") {
          taken += ts.cands.filter((x: any) => x.result === "採用").length;
          shots += ts.cands.filter((x: any) => x.shots.length).length;
        }
      });
      expect(problems.slice(0, 30).join("\n")).toBe("");
      if (op === "day") {
        // 試す意味のある数の割り当て（軌道の撮像）がある
        expect(shots).toBeGreaterThan(CASES);
        expect(taken).toBeGreaterThanOrEqual(shots);
      }
    }, 600_000);
  }
});
