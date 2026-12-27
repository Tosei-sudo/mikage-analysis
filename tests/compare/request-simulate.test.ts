// MIKAGE の日次の計算（mikage/core/request）と、その TS への移し（src/request）の答えを比べる。
// 乱数で作った場面（依頼・システム・衛星・雲量・出力履歴・年間撮像上限・チームの配分）を、同じ JSON で
// Python（tests/compare/request_py.py、MIKAGE_DIR の mikage）と TS に通す。MIKAGE がなければ飛ばす。
import { describe, expect, it } from "vitest";

import { allocate, chanceText, gather, kindText, occurrenceText, paceText, roomText } from "../../src/request/daily";
import type { Day } from "../../src/request/py";
import { quotaLabel } from "../../src/request/quota";
import { changedSystems, missedIds, simulate, SUMMARY } from "../../src/request/simulate";
import { exportSystemsOf } from "../../src/request/systems";
import { noClouds } from "../../src/request/weather";
import { caseOf, changesOf, cloudsOfCase, historyOf, quotaCaseOf, quotaDataOf, requestOf, satOf, systemsOut } from "./request-cases";
import { MIKAGE, runRequestPython as runPython } from "./request-run";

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
