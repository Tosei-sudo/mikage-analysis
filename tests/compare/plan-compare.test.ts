// 撮像計画の計算（src/orbit/）が、同じ入力で MIKAGE（QGIS_SKYWATCH の mikage.core.plan）と同じ答えになるか。
// 衛星・対象・条件を種から作り（毎回同じ）、TypeScript と Python の両方に通して比べる。SGP4 は TypeScript が satellite.js、
// MIKAGE が Python の sgp4 で、数の最後の桁が違いうる: 時刻は 50 ms まで探すので 0.15 秒、角度は 0.05° まで同じとみなす。
// MIKAGE がなければ飛ばす（MIKAGE_DIR、なければ隣の ../QGIS_SKYWATCH）。
import { describe, expect, it } from "vitest";
import { type Opportunity, type PlanOptions, type PlanTarget, leastSquint, lookOnce, planAccess, satrecOf, squintSpan } from "../../src/orbit/access";
import { type SatelliteSpec, satelliteCatalogOf, satelliteOf } from "../../src/orbit/satellites";
import { SatelliteKinds, satelliteKindsOf } from "../../src/orbit/kinds";
import { attach, leaveOut, onDay, outageOf, outageReason, stopped, summaryText, systemLimits, warningOf, dayRange, DEFAULT_OUTAGE_FIELDS } from "../../src/orbit/outages";
import { cellsOf, spreadOut } from "../../src/orbit/targets";
import { applyClouds, cloudAt, DEFAULT_CLOUD_FORECAST, forecastUrls, keyOf } from "../../src/orbit/weather";
import { plain } from "../../src/orbit/names";
import { DEFAULT_MODE_LINK_FIELDS, type ModeLink, type SensorMode, linkProblems, modeLinkOf, sensorCatalogOf, sensorModeOf, withModes } from "../../src/orbit/modes";
import { groundStateAt, passShapes } from "../../src/orbit/scene";
import { reachAngles, satelliteTrack, stepFor, tickMinutes, trackRows, trackShapes, trackTicks, wrapLine, wrapPolygon } from "../../src/orbit/track";
import { FRAME_MS, GRID_SIDE, STYLES, STYLE_LABELS, leadText, mapGrid } from "../../src/orbit/cloud-grid";
import { type Delivery, addDeliveries, best, nextOpen, spanText, wayLines } from "../../src/orbit/delivery";
import * as trial from "../../src/orbit/delivery-trial";
import { DEFAULT_STATION_FIELDS, DEFAULT_STATION_LINK_FIELDS, DEFAULT_STEP_FIELDS, hoursText, networkOf } from "../../src/orbit/stations";
import { mikageDir, runPython } from "./py";
import { type Orbit } from "../../src/orbit/earth";

// ---- 種からの乱数と、衛星・対象・条件 -------------------------------------------------------------------

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const r = {
    next,
    between: (lo: number, hi: number) => lo + (hi - lo) * next(),
    int: (lo: number, hi: number) => Math.floor(lo + (hi - lo + 1) * next()),
    chance: (p: number) => next() < p,
    pick: <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)],
  };
  return r;
}
type Rng = ReturnType<typeof rng>;

const DAY = 86400000;
/** 元期の始まり（2026-10-01 0:00 UTC）。 */
const BASE = Date.UTC(2026, 9, 1);

function checksum(line: string): string {
  let sum = 0;
  for (const ch of line.slice(0, 68)) {
    if (ch >= "0" && ch <= "9") sum += Number(ch);
    else if (ch === "-") sum += 1;
  }
  return String(sum % 10);
}

/** 元期 epoch（ms）と軌道要素の TLE の 2 行（列は TLE の決まりどおり）。 */
function tle(n: number, epoch: number, incl: number, raan: number, ecc: number, argp: number, ma: number, mm: number, bstar = "40000-4"): [string, string] {
  const sn = String(90000 + n).padStart(5, "0");
  const year = new Date(epoch).getUTCFullYear();
  const doy = (epoch - Date.UTC(year, 0, 1)) / DAY + 1;
  const ep = `${String(year % 100).padStart(2, "0")}${doy.toFixed(8).padStart(12, "0")}`;
  const l1 = `1 ${sn}U 26${String(n % 1000).padStart(3, "0")}A   ${ep}  .00000100  00000-0 ${bstar.padStart(8)} 0  999`;
  const l2 = `2 ${sn} ${incl.toFixed(4).padStart(8)} ${raan.toFixed(4).padStart(8)} ${String(Math.round(ecc * 1e7)).padStart(7, "0")} ${argp.toFixed(4).padStart(8)} ${ma.toFixed(4).padStart(8)} ${mm.toFixed(8).padStart(11)}${"1".padStart(5)}`;
  return [l1 + checksum(l1), l2 + checksum(l2)];
}

function satellites(r: Rng, n: number, epoch: number): SatelliteSpec[] {
  const out: SatelliteSpec[] = [];
  for (let i = 0; i < n; i++) {
    // 前の衛星の別のモード（同じ軌道）もときどき
    const same = i > 0 && r.chance(0.25) ? out[i - 1] : null;
    const [tle1, tle2] = same ? [same.tle1, same.tle2]
      : tle(i + 1, epoch - r.between(0, 2) * DAY, r.between(45, 99), r.between(0, 360), r.between(0.0001, 0.0015), r.between(0, 360), r.between(0, 360), r.between(14.2, 15.6));
    const sar = r.chance(0.4);
    const swath = r.between(8, 60);
    out.push({
      name: same ? same.name : `TEST-${i + 1}`, id: same ? same.id : `T${i + 1}`, tle1, tle2,
      maxOffNadir: r.between(15, 45), minOffNadir: sar && r.chance(0.6) ? r.between(12, 22) : 0, swath, length: r.chance(0.5) ? swath : swath * 1.5,
      scenesPerPass: r.int(1, 3), minInterval: 0, maxPerDay: 0, leadTime: r.chance(0.3) ? r.between(6, 48) : 0,
      series: "TEST", lookSide: r.pick(["both", "both", "both", "left", "right"] as const), sar, daylight: !sar && r.chance(0.85),
      kindName: sar ? "SAR" : "光学", source: "テスト", sensor: null, mode: same ? `モード${i}` : null, system: r.pick(["SYS-A", "SYS-B", null]),
      minSunElevation: r.chance(0.4) ? r.between(-5, 25) : null, maxSquint: r.chance(0.5) ? r.between(5, 30) : 0, aliases: [],
    });
  }
  return out;
}

function area(r: Rng, lon: number, lat: number): PlanTarget {
  const size = r.between(0.08, 1.2);
  const k = r.int(3, 6);
  const ring: [number, number][] = [];
  for (let j = 0; j < k; j++) {
    const a = (j / k) * 2 * Math.PI + r.between(-0.3, 0.3);
    const d = size * r.between(0.5, 1);
    ring.push([lon + (d * Math.cos(a)) / Math.cos((lat * Math.PI) / 180), lat + d * Math.sin(a)]);
  }
  ring.push(ring[0]);
  const cells = cellsOf([[ring]]);
  return { label: "地域", center: [lon, lat], points: spreadOut(ring, 256), cells: cells.length ? cells : null };
}

function targets(r: Rng, n: number): PlanTarget[] {
  const out: PlanTarget[] = [];
  for (let i = 0; i < n; i++) {
    // 近くの対象（まとまりの試し）もときどき
    const near = i > 0 && r.chance(0.3) ? out[i - 1].center : null;
    const lon = near ? near[0] + r.between(-2, 2) : r.between(-180, 180);
    const lat = near ? Math.max(-75, Math.min(75, near[1] + r.between(-2, 2))) : r.between(-70, 70);
    out.push(r.chance(0.35) ? area(r, lon, lat) : { label: `地点 ${i + 1}`, center: [lon, lat], points: [] });
  }
  return out;
}

function options(r: Rng, epoch: number): PlanOptions {
  const start = epoch + Math.round(r.between(0, 2) * DAY);
  const o: PlanOptions = {
    start, end: start + Math.round(r.between(1, 3) * DAY), maxOffNadir: r.chance(0.3) ? r.between(18, 40) : null,
    daylight: r.chance(0.75) ? "optical" : "none", minSunElevation: r.between(0, 20), step: r.pick([60, 60, 60, 30, 150]),
    now: r.chance(0.5) ? start - Math.round(r.between(0, 1) * DAY) : null, squintSpans: r.chance(0.5),
  };
  if (r.chance(0.2)) o.minIncidence = r.between(10, 25);
  if (r.chance(0.2)) o.maxIncidence = r.between(30, 50);
  if (r.chance(0.2)) o.pass = r.pick(["ascending", "descending"] as const);
  if (r.chance(0.2)) o.side = r.pick(["left", "right"] as const);
  if (r.chance(0.2)) o.azimuth = [r.between(0, 360), r.between(0, 360)];
  return o;
}

function outageRows(r: Rng, sats: SatelliteSpec[], now: number): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  const n = r.int(0, 3);
  for (let i = 0; i < n; i++) {
    const system = r.chance(0.25);
    const start = now + Math.round(r.between(-2, 1.5) * DAY);
    rows.push({
      OUTAGE_ID: `OUT-${i}`, SAT_NAME: system ? null : r.pick(sats).name, SYSTEM_NAME: system ? r.pick(["SYS-A", "SYS-B"]) : null,
      OUTAGE_REASON: r.pick(["姿勢制御の不具合", "", "定期点検"]), START_TIME: start,
      EXPECTED_END: r.chance(0.6) ? start + Math.round(r.between(0.2, 2) * DAY) : null, RECOVERED_AT: r.chance(0.2) ? start + Math.round(r.between(0.1, 1) * DAY) : null,
      STOP_IMAGING: r.chance(0.3) ? 1 : null, NO_ASC_RIGHT: r.chance(0.3) ? 1 : null, NO_ASC_LEFT: r.chance(0.2) ? "はい" : null,
      NO_DESC_RIGHT: r.chance(0.2) ? 1 : 0, NO_DESC_LEFT: null, LIMIT_OFF_NADIR: r.chance(0.3) ? r.between(10, 30) : null,
      LIMIT_PER_DAY: r.chance(0.3) ? r.int(1, 5) : null, LIMIT_SCENES_PER_PASS: r.chance(0.2) ? "2" : null, LIMIT_INTERVAL_MIN: r.chance(0.2) ? 30 : null,
      NO_NIGHT: r.chance(0.3) ? 1 : null, OTHER_IMPACT: r.chance(0.2) ? "画質の低下" : null,
      LIMIT_ORDERS_PER_DAY: r.chance(0.3) ? r.int(1, 9) : null, LIMIT_SCENES_PER_DAY: r.chance(0.3) ? 12.5 : null,
    });
  }
  return rows;
}

// ---- 比べ方 -------------------------------------------------------------------------------------------

const TOL: Record<string, number> = {
  time: 150, shift: 150, offNadir: 0.05, incidence: 0.05, elevation: 0.05, sunElevation: 0.05, azimuth: 0.05, squint: 0.05, across: 0.05,
  range: 0.5, width: 0.5, length: 0.5, tleAge: 1e-5, orbitRadius: 0.01, coverage: 0.01, satEcef: 1, window: 1e-4, along: 1e-4, cells: 1e-4, cellsAlong: 1e-4,
  squintSpan: 1100, cloud: 1,
};

/** 2 つの値が同じか（数は key の幅まで）。違えば理由の文字。 */
function differs(a: unknown, b: unknown, key: string, at: string): string | null {
  if (typeof a === "number" && Number.isNaN(a)) a = null;
  if (typeof b === "number" && Number.isNaN(b)) b = null;
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  if (typeof a === "number" && typeof b === "number") {
    const tol = TOL[key] ?? 1e-9;
    return Math.abs(a - b) <= tol * (Math.abs(b) > 1e6 && tol < 1 ? Math.abs(b) : 1) ? null : `${at}: ${a} ≠ ${b}`;
  }
  if (a instanceof Float32Array) a = [...a];
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${at}: 長さ ${a.length} ≠ ${b.length}`;
    for (let i = 0; i < a.length; i++) {
      // 時刻と方位の組（squintSpan）: 前 2 つは時刻、後ろは角度
      const k = key === "squintSpan" && i >= 2 ? "azimuth" : key;
      const d = differs(a[i], b[i], k, `${at}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  return a === b ? null : `${at}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`;
}

function compareOps(ts: Opportunity[], py: Record<string, unknown>[], at: string): string[] {
  const out: string[] = [];
  if (ts.length !== py.length) {
    const list = (xs: { satellite: unknown; target: unknown; time: unknown }[]) => xs.map((o) => `${o.satellite}/${o.target}@${o.time}`).join(" ");
    out.push(`${at}: 機会の数 ${ts.length} ≠ ${py.length}\n  TS: ${list(ts)}\n  PY: ${list(py as never)}`);
    return out;
  }
  ts.forEach((o, i) => {
    for (const [key, want] of Object.entries(py[i])) {
      const d = differs((o as unknown as Record<string, unknown>)[key], want, key, `${at} 機会 ${i}.${key}`);
      if (d) out.push(d);
    }
  });
  return out;
}

const jsonOf = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (x instanceof Float32Array ? [...x].map((y) => (Number.isNaN(y) ? null : y)) : x)));

// ---- テスト --------------------------------------------------------------------------------------------

const HAS = mikageDir() !== null;

describe.skipIf(!HAS)("撮像計画の計算が MIKAGE（Python）と同じ", () => {
  it("撮像の機会（衛星・地点・地域・条件・障害情報・雲量）", () => {
    const cases: { sats: SatelliteSpec[]; targets: PlanTarget[]; options: PlanOptions; outages: Record<string, unknown>[]; now: number; clouds: Record<string, { times: number[]; cover: (number | null)[] }> }[] = [];
    for (let seed = 1; seed <= 32; seed++) {
      const r = rng(seed);
      const epoch = BASE + Math.round(r.between(0, 60) * DAY);
      const sats = satellites(r, r.int(1, 4), epoch);
      const ts = targets(r, r.int(2, 6));
      const opts = options(r, epoch);
      const now = opts.start + Math.round(r.between(-1, 1) * DAY);
      const clouds: Record<string, { times: number[]; cover: (number | null)[] }> = {};
      if (r.chance(0.6)) {
        for (const t of ts) {
          const times = Array.from({ length: 72 }, (_, h) => Math.floor(opts.start / 3600000) * 3600000 + h * 3600000);
          clouds[keyOf(t.center)] = { times, cover: times.map(() => (r.chance(0.05) ? null : Math.round(r.between(0, 100)))) };
        }
      }
      // 落ちた衛星（近地点が地面の下）: 軌道は計算不可
      if (seed === 3) {
        const [tle1, tle2] = tle(99, epoch - 30 * DAY, 50, 0, 0.001, 0, 0, 16.2, "99999-1");
        sats.push({ ...sats[0], name: "DECAYED", id: "D", tle1, tle2, mode: null });
      }
      cases.push({ sats, targets: ts, options: opts, outages: r.chance(0.5) ? outageRows(r, sats, now) : [], now, clouds });
    }
    const py = runPython<{ opportunities: Record<string, unknown>[]; problems: string[]; tooSoon: number; outaged: number }[]>("plan_py.py",
      cases.map((c) => ({ cmd: "plan", ...jsonOf(c) })))!;
    const problems: string[] = [];
    let total = 0;
    cases.forEach((c, i) => {
      let sats = c.sats;
      const outages = c.outages.map((row) => outageOf(row, DEFAULT_OUTAGE_FIELDS)).filter((o) => o !== null);
      if (c.outages.length) sats = attach(sats, outages);
      const result = planAccess(sats, c.targets, c.options);
      if (c.outages.length) leaveOut(result, sats, c.now);
      if (Object.keys(c.clouds).length) {
        const forecasts = new Map(Object.entries(c.clouds).map(([k, v]) => [k, { times: v.times, cover: v.cover.map((x) => x ?? NaN) }]));
        applyClouds(result.opportunities, sats, c.targets, forecasts);
      }
      total += result.opportunities.length;
      problems.push(...compareOps(result.opportunities, py[i].opportunities, `例 ${i + 1}`));
      for (const key of ["problems", "tooSoon", "outaged"] as const) {
        const d = differs(jsonOf(result[key]), py[i][key], key, `例 ${i + 1} ${key}`);
        if (d) problems.push(d);
      }
    });
    expect(problems.slice(0, 20).join("\n")).toBe("");
    // 試す意味のある数の機会がある
    expect(total).toBeGreaterThan(80);
    expect(py[2].problems.join("")).toContain("E610");
  }, 300_000);

  it("前後の傾き（最も小さい傾き・1 つの時刻の見え方・撮れる時刻の幅）", () => {
    const r = rng(101);
    const epoch = BASE + 10 * DAY;
    const sat: SatelliteSpec = { ...satellites(r, 1, epoch)[0], maxSquint: 25, maxOffNadir: 40, minOffNadir: 10, lookSide: "both" };
    const orbit = satrecOf(sat) as Orbit;
    // パスの最も近い時刻を撮像の機会から（傾けない衛星として）
    const places = targets(r, 10).map((t) => ({ ...t, cells: null, points: [] }));
    const ops = planAccess([{ ...sat, maxSquint: 0, minOffNadir: 0, maxOffNadir: 50, daylight: false }], places, { start: epoch, end: epoch + 3 * DAY, daylight: "none" }).opportunities;
    const asks = ops.slice(0, 24).map((o, i) => ({
      target: places[o.target].center, t0: o.time, maxSquint: 25, limit: 40, minIncidence: [20, 32, null][i % 3], maxIncidence: i % 4 === 0 ? 35 : null, op: o,
    }));
    const py = runPython<Record<string, unknown>[][]>("plan_py.py", [{ cmd: "squint", sat, asks: asks.map(({ op: _op, ...a }) => a) }])![0];
    const problems: string[] = [];
    asks.forEach((a, i) => {
      const fits = (l: { offNadir: number; incidence: number }) => l.offNadir <= a.limit + 1e-9 && (a.minIncidence === null || l.incidence >= a.minIncidence) && (a.maxIncidence === null || l.incidence <= a.maxIncidence);
      const found = leastSquint(orbit, a.target, a.t0, a.maxSquint, fits);
      const once = lookOnce(orbit, a.target, a.t0);
      const pick = (l: Record<string, unknown> | null) => l && Object.fromEntries(["time", "squint", "offNadir", "across", "incidence", "elevation", "azimuth", "range", "left", "ascending"].map((k) => [k, l[k]]));
      for (const [key, got] of [["found", pick(found as never)], ["once", pick(once as never)], ["span", squintSpan(sat, orbit, a.target, a.t0, a.limit)]] as const) {
        const want = py[i][key];
        if ((got === null) !== (want === null)) problems.push(`問い ${i} ${key}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
        else if (got && want) {
          if (key === "span") {
            const d = differs(got, want, "squintSpan", `問い ${i} span`);
            if (d) problems.push(d);
          } else {
            for (const [k, v] of Object.entries(want as Record<string, unknown>)) {
              const d = differs((got as Record<string, unknown>)[k], v, k, `問い ${i} ${key}.${k}`);
              if (d) problems.push(d);
            }
          }
        }
      }
    });
    expect(asks.length).toBeGreaterThan(5);
    expect(problems.join("\n")).toBe("");
  }, 120_000);

  it("衛星の障害情報（読み方・当たる衛星・その日の値・システムの上限・注意と理由の言い方）", () => {
    const r = rng(7);
    const now = Date.now();
    const sats = satellites(r, 6, now).map((s, i) => ({ ...s, name: `SAT-${i}`, id: `S${i}`, series: i < 3 ? "SER-A" : "SER-B", maxPerDay: i % 2 ? 3 : 0 }));
    const rows = [...outageRows(r, sats, now), ...outageRows(r, sats, now), ...outageRows(r, sats, now),
      { OUTAGE_ID: "OUT-S", SAT_NAME: "SER-A", START_TIME: new Date(now - DAY).toISOString(), STOP_IMAGING: "あり", LIMIT_PER_DAY: 2.5 },
      { OUTAGE_ID: "OUT-X", SAT_NAME: "", SYSTEM_NAME: "SYS-A", START_TIME: now - 3 * DAY, EXPECTED_END: now - DAY, STOP_IMAGING: 1, OUTAGE_REASON: "年末年始" },
      { OUTAGE_ID: "", SAT_NAME: "SAT-1", START_TIME: now }];
    const day = (d: number) => new Date(now + 9 * 3600000 + d * DAY).toISOString().slice(0, 10);
    const days = [day(-1), day(0), day(1), day(2)];
    const ranges = Object.fromEntries(days.map((d) => [d, dayRange(d)]));
    const py = runPython<Record<string, unknown>[]>("plan_py.py", [{ cmd: "outages", sats, rows, now, days, ranges, systems: ["SYS-A", "SYS-B"] }])![0];
    const found = rows.map((row) => outageOf(row)).filter((o) => o !== null);
    const attached = attach(sats, found);
    const got = {
      outages: found.map((o) => ({ id: o.id, target: o.target, impacts: o.impacts(), status: o.status(now), end: o.end(now), short: o.shortText(now), limits: o.limits })),
      attached: attached.map((s) => (s.outages ?? []).map((o) => o.id)),
      days: days.map((d) => {
        const [first, last] = ranges[d];
        return {
          onDay: onDay(attached, d, now).map((s) => ({ maxOffNadir: s.maxOffNadir, maxPerDay: s.maxPerDay, scenesPerPass: s.scenesPerPass, minInterval: s.minInterval })),
          limits: Object.fromEntries(["SYS-A", "SYS-B"].map((x) => [x, systemLimits(attached, x, d, now)])),
          stopped: attached.map((s) => stopped(s, first, last, now)?.id ?? null),
          warnings: attached.map((s) => warningOf(s, first, last, now)),
          summary: summaryText(attached, first, last, now),
        };
      }),
      reason: found.length ? outageReason(found, now) : "",
      systemReason: found.some((o) => o.forSystem) ? outageReason(found.filter((o) => o.forSystem), now) : "",
    };
    expect(jsonOf(got)).toEqual(py);
    expect(found.length).toBeGreaterThan(3);
  });

  it("衛星カタログの行と衛星の種別", () => {
    const catalog = { label: "衛星カタログ", url: "https://example.com/arcgis/rest/services/S/FeatureServer/0", swathUnit: "m", defaults: { maxOffNadir: 25, maxSquint: 12 }, sarPattern: "^SR",
      fields: { name: "SAT_NAME", tle1: "TLE1", tle2: "TLE2", swath: "SWATH", length: "LEN", maxOffNadir: "MAX_OFF", minOffNadir: "MIN_OFF", lookSide: "SIDE", kind: "SENSOR_TYPE",
        scenesPerPass: "SCENES", leadTime: "LEAD", series: "SERIES", system: "SYSTEM_NAME", minSunElevation: "MIN_SUN", maxSquint: "MAX_SQUINT", id: "NORAD", resolution: "RES", satId: "SAT_ID" } };
    const [l1, l2] = tle(5, BASE, 97.5, 10, 0.001, 90, 270, 15.1);
    const rows = [
      { SAT_NAME: "WorldView-3", TLE1: l1, TLE2: l2, SWATH: 13100, LEN: "15000", MAX_OFF: 30, SIDE: "右", SENSOR_TYPE: "光学", SCENES: 2.5, MIN_SUN: "-30", MAX_SQUINT: 75, NORAD: 40115, RES: 0.31, SAT_ID: " SAT-000001 " },
      { SAT_NAME: "ICEYE-X27", TLE1: l1, TLE2: l2, SWATH: null, MAX_OFF: "35", MIN_OFF: 15, SIDE: "L", SENSOR_TYPE: "SAR(X帯)", LEAD: 24, SERIES: "", SYSTEM_NAME: " SYS-A " },
      { SAT_NAME: "TIR-1", TLE1: l1, TLE2: l2, SENSOR_TYPE: "熱赤外", MIN_SUN: "", MAX_SQUINT: "" },
      { SAT_NAME: "SR-2", TLE1: l1, TLE2: l2, SENSOR_TYPE: "SRX" },
      { SAT_NAME: null, TLE1: l1, TLE2: l2 },
      { SAT_NAME: "NOTLE", TLE1: "", TLE2: "" },
    ];
    const kindsValue = [{ name: "光学" }, { name: "SAR" }, { name: "IR", daylight: false }, { name: "夜光", match: "夜", daylight: false, clouds: true }];
    const texts = ["SAR", "光学", "熱赤外", "夜間撮像", "sar", "", "Radarsat", "TIR"];
    const py = runPython<Record<string, unknown>[]>("plan_py.py", [{ cmd: "catalog", catalog, rows, kinds: kindsValue, texts }])![0];
    const kinds: SatelliteKinds = satelliteKindsOf(kindsValue);
    const cat = satelliteCatalogOf(catalog, catalog.fields, 0);
    const pick = (s: SatelliteSpec | string) => (typeof s === "string" ? s : {
      name: s.name, id: s.id, tle1: s.tle1, tle2: s.tle2, maxOffNadir: s.maxOffNadir, minOffNadir: s.minOffNadir, swath: s.swath, length: s.length,
      scenesPerPass: s.scenesPerPass, minInterval: s.minInterval, maxPerDay: s.maxPerDay, leadTime: s.leadTime, series: s.series, lookSide: s.lookSide,
      sar: s.sar, source: s.source, sensor: s.sensor, mode: s.mode, system: s.system, minSunElevation: s.minSunElevation, maxSquint: s.maxSquint,
      shotsPerPass: s.shotsPerPass, kindName: s.kindName, daylight: s.daylight, kind: s.kind, resolution: s.resolution, satId: s.satId,
    });
    expect({
      sats: rows.map((row) => pick(satelliteOf(row, cat, kinds))),
      kinds: kinds.items.map((k) => ({ name: k.name, daylight: k.daylight, clouds: k.clouds })),
      ofText: texts.map((t) => kinds.ofText(t).name),
    }).toEqual(py);
  });

  it("地域の升・雲量の升の鍵と時刻の間・予報の URL・衛星名の比べ方", () => {
    const r = rng(33);
    const shapes = Array.from({ length: 6 }, (_, i) => {
      const t = area(r, r.between(-170, 170), r.between(-60, 60));
      const outer = t.points;
      // 穴のある多角形・2 つの多角形も
      if (i === 4) return [[outer, outer.map(([x, y]) => [t.center[0] + (x - t.center[0]) * 0.3, t.center[1] + (y - t.center[1]) * 0.3])]];
      if (i === 5) return [[outer], [outer.map(([x, y]) => [x + 2, y + 1])]];
      return [[outer]];
    });
    const places = [[139.7, 35.68], [-0.125, 51.5], [0.1249, -0.1251], [179.9, -12.375], [-179.88, 64.1]];
    const t0 = Date.UTC(2026, 11, 1);
    const series = { times: [t0, t0 + 3600000, t0 + 7200000, t0 + 10800000], cover: [10, null, 50, 80] };
    const clouds: [typeof series, number][] = [[series, t0 - 1], [series, t0], [series, t0 + 1800000], [series, t0 + 5400000], [series, t0 + 9000000], [series, t0 + 10800000], [series, t0 + 10800001]];
    const names = ["WorldView-3", "ＷＶ０３", "SAR衛星-1", "", null, "Pléiades Neo 3"];
    const py = runPython<Record<string, unknown>[]>("plan_py.py", [{ cmd: "misc", shapes, places, clouds, names }])![0];
    expect(jsonOf({
      cells: shapes.map((s) => cellsOf(s as [number, number][][][])),
      keys: places.map(keyOf),
      clouds: clouds.map(([s, t]) => cloudAt({ times: s.times, cover: s.cover.map((x) => x ?? NaN) }, t)),
      urls: forecastUrls(DEFAULT_CLOUD_FORECAST, places, 3),
      plain: names.map(plain),
    })).toEqual(py);
  });

  it("センサーの撮像モード（設定ファイルに書いたもの・表の行・衛星をモードごとに）", () => {
    const r = rng(55);
    const base = satellites(r, 6, BASE).map((x, i) => ({ ...x, mode: null, name: `SAT-${i}`, id: `S${i}`, series: i < 2 ? "SER-A" : "SER-B", shotsPerPass: 0 }));
    const sats = [
      { ...base[0], sensor: "センサーA" }, { ...base[1] }, { ...base[2], sensor: "センサーB", mode: "スポット" }, { ...base[3], sensor: "センサーB", mode: "なし" },
      { ...base[4], name: "単独" }, { ...base[5], sensor: "センサーC" },
      // 紐付けのある衛星: そのモードだけ（既定は紐付けの印・印なし・モードを名乗る衛星・モードのない行だけの衛星）
      { ...base[0], name: "紐付け1", id: "L1", sensor: "センサーA", satId: "SAT-000001" }, { ...base[1], name: "紐付け2", id: "L2", sensor: null, satId: "sat-000002" },
      { ...base[2], name: "紐付け3", id: "L3", sensor: "センサーC", mode: "標準", satId: "SAT-000003" }, { ...base[3], name: "紐付け4", id: "L4", sensor: "センサーC", satId: "SAT-000004" },
    ];
    const links = [
      { LINK_ID: "a", SAT_ID: "SAT-000001", MODE_ID: "MODE-000002", IS_DEFAULT: 1 }, { LINK_ID: "b", SAT_ID: "SAT-000001", MODE_ID: "mode-000001", IS_DEFAULT: 0 },
      { LINK_ID: "c", SAT_ID: "SAT-000002", MODE_ID: "MODE-000001" }, { LINK_ID: "d", SAT_ID: "SAT-000002", MODE_ID: "MODE-000002" }, { LINK_ID: "e", SAT_ID: "SAT-000002", MODE_ID: "MODE-000002" },
      { LINK_ID: "f", SAT_ID: "SAT-000003", MODE_ID: "MODE-000002" }, { LINK_ID: "g", SAT_ID: "SAT-000004", MODE_ID: "MODE-000009" }, { LINK_ID: "h", SAT_ID: null, MODE_ID: "MODE-000001" },
    ];
    const catalogs = [
      { label: "書いたモード", sensors: [
        { sensor: "センサーA", maxOffNadir: 40, kind: "SAR", modes: [{ mode: "ストリップ", swath: 30, primary: "はい" }, { name: "スポット", swath: 10, length: 8, maxSquint: 70, minSunElevation: -30 }] },
        { sensor: "SER-A", lookSide: "右", scenesPerPass: 2.6, kind: true },
        { sensor: "" }, "x",
        { sensor: "センサーB", modes: [{ mode: "スポット", maxPerDay: 3.5, shotsPerPass: "2", resolution: 0.5, kind: "  " }, { mode: "広域", swath: 100, primary: 1 }, 5] },
      ] },
      { label: "表のモード", url: "https://example.com/arcgis/rest/services/S/FeatureServer/2?f=json", swathUnit: "m", sarPattern: "^S",
        fields: { sensor: "SENSOR", mode: "MODE", kind: "KIND", swath: "SWATH_M", length: "LEN_M", maxOffNadir: "MAX_OFF", lookSide: "SIDE", primary: "MAIN", leadTime: "LEAD", modeId: "MODE_ID", bad: "x", minOffNadir: "bad name" } },
      { label: "壊れた", url: "https://example.com/x" },
      { url: "https://example.com/arcgis/rest/services/S/FeatureServer/3", fields: { mode: "MODE" } },
      { url: "https://example.com/arcgis/rest/services/S/FeatureServer/4" },
      [],
      { sensors: [], sarPattern: "([" },
    ];
    const rows = [[], [
      { SENSOR: "センサーC", MODE: "高分解能", KIND: "SAR", SWATH_M: 5000, LEN_M: "5000", MAX_OFF: "35", SIDE: "L", MAIN: null, LEAD: -1, MODE_ID: "MODE-000001" },
      { SENSOR: "センサーC", MODE: "標準", KIND: "光学", SWATH_M: 20000, MAX_OFF: 25, MAIN: "既定", MODE_ID: "MODE-000002" },
      { SENSOR: "", MODE: "名なし" }, { SENSOR: "SER-B", MODE: "", KIND: "SX", SWATH_M: "abc" },
    ], [], [], [], [], []];
    const py = runPython<Record<string, unknown>[]>("plan_py.py", [{ cmd: "modes", catalogs, rows, sats, links }])![0];
    const problems: string[] = [];
    const found: SensorMode[] = [];
    catalogs.forEach((v, i) => {
      const c = sensorCatalogOf(v, problems, i);
      if (!c) return;
      found.push(...c.modes, ...rows[i].map((row) => sensorModeOf(row as Record<string, unknown>, c)).filter((m) => m !== null));
    });
    const linked = links.map((row) => modeLinkOf((name) => (row as Record<string, unknown>)[name], DEFAULT_MODE_LINK_FIELDS)).filter((l): l is ModeLink => l !== null);
    problems.push(...linkProblems(found, linked));
    const out = withModes(sats, found, linked);
    const keys = ["name", "id", "tle1", "tle2", "maxOffNadir", "minOffNadir", "swath", "length", "scenesPerPass", "minInterval", "maxPerDay", "leadTime", "series",
      "lookSide", "sar", "source", "sensor", "mode", "system", "minSunElevation", "maxSquint", "shotsPerPass", "kindName", "daylight", "resolution", "satId"] as const;
    expect(jsonOf({
      problems,
      modes: found,
      sats: out.map((x) => ({ ...Object.fromEntries(keys.map((k) => [k, x[k] ?? (k === "satId" ? "" : null)])), primary: x.primary ?? null })),
    })).toEqual(py);
    expect(out.length).toBeGreaterThan(sats.length);
    expect(out.filter((x) => x.name === "紐付け1").map((x) => [x.mode, x.primary])).toEqual([["高分解能", false], ["標準", true]]);
    expect(out.filter((x) => x.name === "紐付け3").map((x) => x.mode)).toEqual(["標準"]);
    expect(out.filter((x) => x.name === "紐付け4").map((x) => x.mode)).toEqual(["高分解能", "標準"]);
  });

  it("地上局・下ろせる衛星とシステム・工程の表と、撮像から登録まで（撮像の機会・入手時間の試算）", () => {
    const row = (a: Record<string, unknown>) => (name: string) => a[name];
    const cases = Array.from({ length: 6 }, (_, seed) => {
      const r = rng(900 + seed);
      const start = BASE + Math.round(r.between(0, 6) * DAY);
      const sats = satellites(r, 6, start).map((s, i) => ({ ...s, satId: i % 3 === 2 ? "" : `SAT-${String(i + 1).padStart(6, "0")}` }));
      // モードの違う同じ衛星は、衛星 ID もシステムも同じ
      sats.forEach((s, i) => { if (i && s.name === sats[i - 1].name) Object.assign(s, { satId: sats[i - 1].satId, system: sats[i - 1].system }); });
      // TLE のない衛星（待ちの分あり・なし・地上局なし）、通りの長い衛星（離心率）
      const bare = (name: string, satId: string, sys: string | null) => ({ ...sats[0], name, id: name, satId, tle1: "", tle2: "", system: sys });
      const [far1, far2] = tle(70, start - DAY, 63.4, 40, 0.3, 270, 10, 6.5);
      sats.push({ ...sats[1], name: "楕円", id: "E1", satId: "SAT-000020", tle1: far1, tle2: far2, system: "SYS-A" },
        bare("TLEなし1", "SAT-000031", null), bare("TLEなし2", "SAT-000032", null), bare("TLEなし3", "SAT-000033", "SYS-Z"));
      const stations = [
        { attributes: { STATION_ID: "GS-000002", STATION_NAME: "北海道局", OPERATOR_NAME: "道", MIN_ELEVATION: 10 }, geometry: { x: 143.2, y: 42.5 } },
        { attributes: { STATION_ID: "GS-000001", STATION_NAME: "房総局", MIN_ELEVATION: null }, geometry: { x: 140.1, y: 35.2 } },
        { attributes: { STATION_ID: "GS-000003", STATION_NAME: " 北欧局 ", MIN_ELEVATION: "3", NOTE: "極" }, geometry: { x: 20.2, y: 67.9 } },
        { attributes: { STATION_ID: "GS-000004", STATION_NAME: "", MIN_ELEVATION: 95 }, geometry: { x: -70.9, y: -52.9 } },
        { attributes: { STATION_ID: "GS-000001", STATION_NAME: "重なり" }, geometry: { x: 1, y: 1 } },
        { attributes: { STATION_ID: "", STATION_NAME: "符号なし" }, geometry: { x: 1, y: 1 } },
        { attributes: { STATION_ID: "GS-000009", STATION_NAME: "位置なし" }, geometry: null },
      ];
      const links = [
        { LINK_ID: "c", STATION_ID: "GS-000001", SYSTEM_NAME: "SYS-A", RECEIVE_MIN: 5 }, { LINK_ID: "b", STATION_ID: "GS-000003", SYSTEM_NAME: "sys-a", RECEIVE_MIN: 6 },
        { LINK_ID: "d", STATION_ID: "GS-000002", SYSTEM_NAME: "SYS-B", RECEIVE_MIN: "7.5" }, { LINK_ID: "e", STATION_ID: "GS-000004", SYSTEM_NAME: "SYS-B", RECEIVE_MIN: null },
        // 衛星の行があればそれだけ（同じ地上局の 2 行目は使わない）
        { LINK_ID: "a", STATION_ID: "GS-000003", SAT_ID: "SAT-000001", RECEIVE_MIN: 4 }, { LINK_ID: "f", STATION_ID: "GS-000003", SAT_ID: "SAT-000001", RECEIVE_MIN: 9 },
        { LINK_ID: "g", STATION_ID: "GS-000001", SAT_ID: "SAT-000031", RECEIVE_MIN: 5, WAIT_MIN: 180, WAIT_LONG_MIN: 240 }, { LINK_ID: "h", STATION_ID: "GS-000002", SAT_ID: "SAT-000031", RECEIVE_MIN: 5, WAIT_MIN: 90 },
        { LINK_ID: "i", STATION_ID: "GS-000001", SAT_ID: "SAT-000032", RECEIVE_MIN: 5, WAIT_LONG_MIN: 30 },
        { LINK_ID: "j", STATION_ID: "GS-000077", SYSTEM_NAME: "SYS-A" }, { LINK_ID: "k", STATION_ID: "GS-000001" }, { LINK_ID: "l", STATION_ID: null, SAT_ID: "SAT-000002" },
      ];
      const steps = [
        { STEP_ID: "STEP-000001", STEP_NAME: "画像化処理", STEP_ORDER: 10, SENSOR_TYPE: "光学", TYPICAL_MIN: 20, LONG_MIN: 45, SOURCE: "2026/10 の 120 件" },
        { STEP_ID: "STEP-000002", STEP_NAME: "画像化処理", STEP_ORDER: 10, SENSOR_TYPE: "SAR", TYPICAL_MIN: 50.5, LONG_MIN: 110 },
        { STEP_ID: "STEP-000003", STEP_NAME: "システム間転送", STEP_ORDER: 20, TYPICAL_MIN: 15, LONG_MIN: 10 },
        { STEP_ID: "STEP-000004", STEP_NAME: "検疫", STEP_ORDER: 30, TYPICAL_MIN: 40, LONG_MIN: 90, TIME_FROM: "08:00", TIME_TO: "20:00", WEEKDAYS_ONLY: 1 },
        { STEP_ID: "STEP-000005", STEP_NAME: "検疫", STEP_ORDER: 30, SYSTEM_NAME: "ＳＹＳ-Ｂ", TYPICAL_MIN: 25, TIME_FROM: "22時", TIME_TO: "６：３０" },
        { STEP_ID: "STEP-000006", STEP_NAME: "検疫", STEP_ORDER: 30, SAT_ID: "SAT-000001", TYPICAL_MIN: 0, LONG_MIN: 0 },
        { STEP_ID: "STEP-000007", STEP_NAME: "中継", STEP_ORDER: 5, STATION_ID: "GS-000003", TYPICAL_MIN: "12", WEEKDAYS_ONLY: "平日" },
        { STEP_ID: "STEP-000008", STEP_NAME: "登録の点検", STEP_ORDER: null, TYPICAL_MIN: 3, TIME_FROM: "朝", TIME_TO: "20:00" },
        { STEP_ID: "STEP-000009", STEP_NAME: "登録", STEP_ORDER: 40, TYPICAL_MIN: 2, TIME_FROM: "00:00", TIME_TO: "24:00" },
        { STEP_ID: "STEP-000010", STEP_NAME: "分なし", STEP_ORDER: 40, TYPICAL_MIN: -1 }, { STEP_ID: "STEP-000011", STEP_NAME: null, TYPICAL_MIN: 1 },
      ];
      const t0 = start - (start % 60000);
      return {
        cmd: "deliveries", stations, links, steps, sats, systems: sats.map((s) => s.system ?? ""), targets: targets(r, 3),
        options: { start, end: start + 2 * DAY, daylight: "none", minSunElevation: 0, step: 60, squintSpans: false } as PlanOptions, assumed: start + 3600000,
        without: [[], [[0, "GS-000003"], [1, "GS-000001"], [1, "GS-000002"]]] as [number, string][][],
        moments: Array.from({ length: 40 }, () => t0 + r.int(0, 10 * 1440) * 60000), spans: [0, 29999, 30000, 45 * 60000, 3600000, 200 * 60000, 1440 * 60000, 1560.4 * 60000, 3 * DAY],
        clocks: [[t0, t0], [t0 + DAY, t0], [t0 + 3 * DAY, t0], [t0 + 9 * 3600000, t0]],
      };
    });
    type Json = Record<string, unknown>;
    const py = runPython<Json[]>("plan_py.py", cases)!;
    // 通過の始まりは 1 秒まで探す（SGP4 の違いで、探す刻みもわずかにずれる）
    const wayOf = (w: Delivery["usual"]) => ({ contact: w.contact, received: w.received, registered: w.registered, legs: w.legs.map((l) => [l.step.id, l.ready, l.start, l.end]) });
    const jsonDelivery = (d: Delivery | null) => (d ? { imaged: d.imaged, station: d.station.id, waited: d.waited, usual: wayOf(d.usual), long: wayOf(d.long), lines: [...wayLines(d), ...wayLines(d, true)] } : null);
    /** 分までの言葉は、1 分の境目の前後で変わりうる: 数字を外して比べる。 */
    const loose = (v: unknown, key = ""): unknown => (typeof v === "string" && ["lines", "path", "typical"].includes(key) ? v.replace(/\d+/g, "#").replace(/# (日|時間) # (時間|分)/g, "# $1").replace(/翌 /g, "").replace(/#\/# /g, "")
      : Array.isArray(v) ? v.map((x) => loose(x, key)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, loose(x, k)])) : v);
    const near = (a: unknown, b: unknown, at: string): string[] => {
      if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= (Math.abs(b) > 1e5 ? 2500 : 1e-9) ? [] : [`${at}: ${a} ≠ ${b}`];
      if (a && b && typeof a === "object" && typeof b === "object") {
        const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
        return [...keys].flatMap((k) => near((a as Json)[k], (b as Json)[k], `${at}.${k}`));
      }
      return a === b ? [] : [`${at}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`];
    };
    let received = 0;
    let missed = 0;
    let waited = 0;
    const bad: string[] = [];
    cases.forEach((c, i) => {
      const network = networkOf({
        stations: c.stations.map((f) => ({ row: row(f.attributes), shape: f.geometry ? `POINT (${f.geometry.x} ${f.geometry.y})` : null })), links: c.links.map(row), steps: c.steps.map(row),
      }, { stations: DEFAULT_STATION_FIELDS, links: DEFAULT_STATION_LINK_FIELDS, steps: DEFAULT_STEP_FIELDS });
      const { flows, of } = trial.flowsOf(c.sats, c.systems, network);
      const flying = c.sats.flatMap((s, k) => (s.tle1 ? [k] : []));
      const { opportunities: ops } = planAccess(flying.map((k) => c.sats[k]), c.targets, c.options);
      addDeliveries(ops, flying.map((k) => c.sats[k]), flying.map((k) => c.systems[k]), network);
      const shots = [...trial.assumedShots(flows, c.assumed), ...trial.shotsOf(ops, c.targets, flying.map((k) => of[k]))];
      const ts = {
        problems: network.problems, steps: network.steps.map((s) => ({ ...s, text: hoursText(s), minutes: trial.minutesText(s) })),
        stations: network.stations.map((g) => [g.id, g.name, g.lon, g.lat, g.minElevation, g.operator, g.note]),
        links: network.links.map((k) => [k.id, k.station, k.satellite, k.system, k.receive, k.wait, k.waitLong]),
        ops: ops.map((o) => jsonDelivery(best(o.deliveries))), of,
        flows: flows.map((f) => ({ name: f.name, kind: f.kind, system: f.system, orbitless: f.orbitless, names: trial.stepNames([f]), receive: f.routes.length ? trial.receiveText(f.routes) : "",
          waits: f.routes.map(trial.waitText), lines: trial.linesOf(f).map((l) => [l.steps.map((s) => s.id), l.routes.map((x) => x.station.id)]) })),
        names: trial.stepNames(flows),
        tried: c.without.map((without) => {
          const got = trial.deliverShots(shots, flows, new Set(without.map(([f, g]) => trial.outKey(flows[f], g))));
          for (const s of got) {
            if (s.delivery) received++;
            else missed++;
            if (s.delivery?.usual.legs.some((l) => l.start > l.ready)) waited++;
          }
          return {
            shots: got.map((s) => ({ flow: s.flow, imaged: s.imaged, target: s.target, assumed: s.op === null, delivery: jsonDelivery(s.delivery), taken: s.delivery ? [trial.takenMs(s.delivery), trial.takenMs(s.delivery, true)] : null,
              stretches: s.delivery ? trial.stretchesOf(s.delivery).map((x) => [x.kind === "off" ? "off_hours" : x.kind, x.step, x.start, x.end]) : [], path: trial.pathParts(s, flows[s.flow].name) })),
            typical: flows.map((_f, k) => trial.typicalText(got, k)),
          };
        }),
        open: c.moments.map((ms) => network.steps.map((s) => nextOpen(ms, s))), spans: c.spans.map(spanText), clocks: c.clocks.map(([a, b]) => trial.dayClock(a, b)),
      };
      bad.push(...near(loose(jsonOf(ts)), loose(py[i]), `例 ${i}`).slice(0, 12));
    });
    expect(bad).toEqual([]);
    expect(received).toBeGreaterThan(100);
    expect(missed).toBeGreaterThan(0);
    expect(waited).toBeGreaterThan(20);
  }, 120_000);

  it("パスの地上の形（地上軌跡・届く範囲の縁・シーン・衛星の真下と横の点）", () => {
    const r = rng(77);
    const epoch = BASE + 20 * DAY;
    const sats = satellites(r, 4, epoch).map((x, i) => ({ ...x, lookSide: (["both", "left", "right", "both"] as const)[i], maxSquint: i === 3 ? 20 : 0 }));
    const ts = targets(r, 8);
    const options: PlanOptions = { start: epoch, end: epoch + 2 * DAY, daylight: "none" };
    const most = 12;
    const py = runPython<{ time: number; shapes: Record<string, unknown> | null; ground: Record<string, unknown> | null }[][]>("plan_py.py",
      [{ cmd: "shapes", sats, targets: jsonOf(ts), options, most }])![0];
    const ops = planAccess(sats, ts, options).opportunities.slice(0, most);
    expect(ops.length).toBe(py.length);
    expect(ops.length).toBeGreaterThan(5);
    const problems: string[] = [];
    // 時刻が 0.15 秒まで違いうる: 地上で 1 km ほど（0.02°）
    const near = (a: unknown, b: unknown, at: string): void => {
      if (typeof a === "number" && typeof b === "number") {
        let d = Math.abs(a - b);
        if (d > 180) d = 360 - d;
        if (d > 0.02) problems.push(`${at}: ${a} ≠ ${b}`);
      } else if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) problems.push(`${at}: 長さ ${a.length} ≠ ${b.length}`);
        else a.forEach((x, i) => near(x, b[i], `${at}[${i}]`));
      } else if (a && b && typeof a === "object" && typeof b === "object") {
        const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
        for (const k of keys) near((a as Record<string, unknown>)[k] ?? null, (b as Record<string, unknown>)[k] ?? null, `${at}.${k}`);
      } else if (a !== b) problems.push(`${at}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
    };
    ops.forEach((op, i) => {
      const sh = passShapes(sats[op.satellite], ts[op.target], op);
      near(sh ? jsonOf(sh) : null, py[i].shapes, `機会 ${i} の形`);
      const orbit = satrecOf(sats[op.satellite]) as Orbit;
      const gs = groundStateAt(orbit, op.time + 30000, [-30, 0, 12.5]);
      const want = py[i].ground as { height: number } | null;
      near(gs ? jsonOf({ ...gs, height: 0 }) : null, want ? { ...want, height: 0 } : null, `機会 ${i} の真下`);
      if (gs && want && Math.abs(gs.height - want.height) > 0.5) problems.push(`機会 ${i} の高さ: ${gs.height} ≠ ${want.height}`);
    });
    expect(problems.slice(0, 20).join("\n")).toBe("");
  });
  it("衛星パス（地上軌跡・撮像可能な範囲の帯・前後に振って撮れる範囲・時刻の印・一覧の行・日付変更線の切り方）", () => {
    const r = rng(91);
    const epoch = BASE + 30 * DAY;
    const sides = ["both", "left", "right", "both", "both"] as const;
    const sats = satellites(r, 5, epoch).map((x, i) => ({
      ...x, lookSide: sides[i], minOffNadir: i === 3 ? 15 : x.minOffNadir, maxSquint: i === 4 ? 25 : 0, daylight: i % 2 === 0, minSunElevation: i === 2 ? 20 : null,
    }));
    const cases = [
      { start: epoch, end: epoch + DAY, maxOffNadir: null, minSun: 10, at: null, step: null },
      { start: epoch + 3 * 3600_000, end: epoch + 4.5 * 3600_000, maxOffNadir: 25, minSun: null, at: epoch + 3.75 * 3600_000, step: 20 },
    ];
    const spans = [60_000, 30 * 60_000, 3 * 3600_000, 2 * DAY, 7 * DAY];
    const minutes = [5, 30, 90, 600, 1440, 10080, 100000];
    const lines = [[[170, 10], [179, 12], [-178, 14], [-170, 16]], [[-170, 0], [175, 1], [160, 2]], [[0, 0], [10, 0]]];
    const polygons = [[[178, 0], [-178, 0], [-178, 4], [178, 4]], [[10, 10], [20, 10], [20, 20], [10, 20], [10, 10]], [[170, -5], [190, -5], [190, 5], [170, 5]]];
    const py = runPython<Record<string, unknown>[]>("plan_py.py", cases.map((c) => ({ cmd: "track", sats, ...c, spans, minutes, lines, polygons })))!;
    const problems: string[] = [];
    const near = (a: unknown, b: unknown, at: string, tol = 0.02): void => {
      if (problems.length > 30) return;
      if (typeof a === "number" && typeof b === "number") {
        let d = Math.abs(a - b);
        if (d > 180 && d < 360.0001) d = 360 - d;
        if (d > tol) problems.push(`${at}: ${a} ≠ ${b}`);
      } else if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) problems.push(`${at}: 長さ ${a.length} ≠ ${b.length}`);
        else a.forEach((x, i) => near(x, b[i], `${at}[${i}]`, tol));
      } else if (a && b && typeof a === "object" && typeof b === "object") {
        const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
        for (const k of keys) near((a as Record<string, unknown>)[k] ?? null, (b as Record<string, unknown>)[k] ?? null, `${at}.${k}`, k === "heights" ? 500 : k === "times" ? 0 : tol);
      } else if (a !== b) problems.push(`${at}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
    };
    let bands = 0;
    let squints = 0;
    cases.forEach((c, k) => {
      const want = py[k];
      const tracks = sats.map((s) => satelliteTrack(s, c.start, c.end, c));
      const got = tracks.map((t) => (t ? jsonOf({
        times: t.times, track: t.track, heights: t.heights, ascending: t.ascending, open: t.open, bands: t.bands, offNadir: t.offNadir,
        squint: t.squint, ...trackShapes(t), ticks: trackTicks(t, c.at),
      }) : null));
      near(got, want.tracks, `場合 ${k} の軌跡`);
      expect(trackRows(tracks.filter((t): t is NonNullable<typeof t> => t !== null), c.at)).toEqual(want.rows);
      near(sats.map((s) => reachAngles(s, c.maxOffNadir)), want.reach, `場合 ${k} の帯の角`);
      expect(spans.map(stepFor)).toEqual(want.steps);
      expect(minutes.map(tickMinutes)).toEqual(want.tickMinutes);
      near(lines.map(wrapLine), want.wrapLines, "線の切り方", 1e-9);
      near(polygons.map(wrapPolygon), want.wrapPolygons, "輪の切り方", 1e-9);
      bands += tracks.reduce((n, t) => n + (t?.bands.length ?? 0), 0);
      squints += tracks.reduce((n, t) => n + (t?.squint.length ?? 0), 0);
    });
    expect(problems.join("\n")).toBe("");
    // 日中だけの衛星は帯が切れる・前後に傾けられる衛星は時点で撮れるところがある
    expect(bands).toBeGreaterThan(sats.length * 2);
    expect(squints).toBeGreaterThan(0);
  });

  it("雲量マップ（地図の範囲の格子・見た目の段・再生の間隔・予報からの差の文）", () => {
    const r = rng(77);
    const boxes: [number[], number | null][] = [
      [[139, 35, 141, 36.5], null], [[141, 36.5, 139, 35], null], [[139.7, 35.6, 139.8, 35.7], null], [[-180, -90, 180, 90], null],
      [[-10, 80, 30, 95], null], [[100, -5, 160, 50], 10], [[0.1, 0.1, 0.2, 0.2], 3], [[-73.99, 40.7, -73.9, 40.8], null],
      ...Array.from({ length: 12 }, (): [number[], number | null] => {
        const w = r.between(-180, 170);
        const s = r.between(-85, 80);
        return [[w, s, w + r.between(0.05, 60), s + r.between(0.05, 40)], null];
      }),
    ];
    const t0 = Date.UTC(2026, 10, 8);
    const leads: [number, number | null][] = [[t0 + 6 * 3600000, t0], [t0 - 3 * 3600000, t0], [t0 + 1800000, t0], [t0 - 1800001, t0], [t0, null]];
    const py = runPython<Record<string, unknown>[]>("plan_py.py", [{ cmd: "clouds", boxes, leads }])![0];
    // モノクロはダッシュボードだけの塗り方
    const [{ mono: _s, ...styles }, { mono: _l, ...labels }] = [STYLES, STYLE_LABELS];
    expect(jsonOf({
      grids: boxes.map(([b, side]) => {
        const g = mapGrid(b[0], b[1], b[2], b[3], side ?? GRID_SIDE);
        return [g.step, g.lons, g.lats];
      }),
      styles, labels, frame: FRAME_MS,
      leads: leads.map(([ms, issued]) => leadText(ms, issued ?? NaN)),
    })).toEqual(py);
  });
});
