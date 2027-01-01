// 表示の部品「上限シミュレーション」「撮れそうにない依頼」の、画面に出す前の形（src/dash/limit-sim.ts）。
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  changesOf, dayRows, doneText, expiredRows, horizonFor, limitOf, outlookText, outlooks, rowsChanged, summaryRows, systemRows, tomorrow,
} from "../../src/dash/limit-sim";
import { newRequest } from "../../src/request/model";
import type { SatelliteSpec } from "../../src/request/plan";
import { changedSystems, simulate } from "../../src/request/simulate";
import { exportSystemsOf } from "../../src/request/systems";
import { type LimitJob, bareSats, limitJob } from "../../src/dash/limit-job";
import { attach, outageOf } from "../../src/orbit/outages";
import { simulateRun } from "../../src/request/limits";
import { QuotaData, quotasOf } from "../../src/request/quota";
import { runPasses } from "../../src/request/simulate";

const ms = (day: string, hour = 12) => Date.parse(`${day}T${String(hour).padStart(2, "0")}:00:00+09:00`);

const SAR: SatelliteSpec = {
  name: "SAR-Y1", id: "1", tle1: "", tle2: "", maxOffNadir: 45, minOffNadir: 0, swath: 10, length: 10, scenesPerPass: 4, minInterval: 60,
  maxPerDay: 10, leadTime: 24, series: "SAR-Y", lookSide: "both", sar: true, source: "カタログ", sensor: "SY", mode: null, resolution: 1,
  system: null, aliases: [], shotsPerPass: 0, kindName: "SAR", daylight: false, minSunElevation: null, maxSquint: 0,
} as unknown as SatelliteSpec;

const systems = exportSystemsOf([{ system: "A", label: "システムA", kind: "SAR", series: ["SAR-Y"], orbit: false, limit: { count: 1 }, quota: { 臨時: 1 } }], []);

describe("システムの表", () => {
  it("設定の値の行・入れた上限（空欄は上限なし・小数は切り捨て・負は 0）", () => {
    const rows = systemRows(systems);
    expect(rows).toEqual([{ system: "A", label: "システムA", use: true, count: "1", scenes: "", quota: { 定点: "", 臨時: "1" } }]);
    expect([limitOf(""), limitOf(" 3.7 "), limitOf("-2"), limitOf("x")]).toEqual([null, 3, 0, null]);
    expect(rowsChanged(rows, systems)).toBe(false);
    const tried = [{ ...rows[0], count: "3", quota: { 定点: "", 臨時: "" } }];
    expect(rowsChanged(tried, systems)).toBe(true);
    expect(changesOf(tried).get("A")).toEqual({ enabled: true, count: 3, scenes: null, quota: {} });
  });
});

describe("試算の結果", () => {
  // 3 件の臨時（期間内1回）、1 日 1 件: 期限の早い順に 1 件ずつ。期限が明日までの 2 件のうち 1 件は期限切れ
  const start = "2026-12-21";
  const reqs = [
    newRequest("R1", { name: "港A", start: ms(start, 0), end: ms(start, 23), priority: 300 }),
    newRequest("R2", { name: "港B", start: ms(start, 0), end: ms(start, 23), priority: 500 }),
    newRequest("R3", { name: "港C", start: ms(start, 0), end: ms("2026-12-23", 23), priority: 500 }),
  ];
  const base = simulate(reqs, start, 3, systems, [SAR], { now: ms(start) });
  const trial = simulate(reqs, start, 3, changedSystems(systems, changesOf([{ ...systemRows(systems)[0], count: "3", quota: { 定点: "", 臨時: "" } }])), [SAR], { now: ms(start) });

  it("合計: 設定の値・試算・差（採用が減る・期限切れが増えるのは悪い）", () => {
    const sums = summaryRows(base, trial);
    const taken = sums.find((s) => s.label === "採用")!;
    expect(taken).toMatchObject({ base: 2, trial: 3, diff: "+1", worse: false });
    const expired = sums.find((s) => s.label.startsWith("期限切れ"))!;
    expect(expired).toMatchObject({ base: 1, trial: 0, diff: "-1", worse: false });
  });

  it("日ごと: 使用は「システムA 1/1 件・2 枚」", () => {
    const rows = dayRows(base, new Map([["A", "システムA"]]));
    expect(rows[0].cells[0]).toBe(start);
    expect(String(rows[0].cells[16])).toMatch(/^システムA 1\/1 件・\d+ 枚$/);
    expect(rows[0].expired).toBe(1);
  });

  it("期限切れ: 期限・依頼・区分・優先度・最終日の理由", () => {
    expect(expiredRows(base)).toEqual([{ id: "R2", cells: [start, "港B", "臨時", "中（500）", "枠超過"] }]);
    expect(expiredRows(trial)).toEqual([]);
  });

  it("撮れそうにない依頼: 期限切れが先頭、採用はその日", () => {
    const o = outlooks(base, reqs, start);
    expect(o.map((x) => [x.request.id, x.outlook, x.taken])).toEqual([["R2", "期限切れ", null], ["R1", "採用", start], ["R3", "採用", "2026-12-22"]]);
    expect(outlookText(o[0])).toBe("最終日の理由: 枠超過");
    expect(horizonFor(reqs, start)).toBe(3);
  });

  it("撮れそうにない依頼: 一部だけ採用で残りが期限切れの依頼は期限切れ（上限シミュレーションの期限切れと同じ）", () => {
    // 1 日 2 回の依頼に 1 日 1 件の上限: 1 回だけ採用、期限の日に回数不足
    const twice = [newRequest("R4", { name: "港D", start: ms(start, 0), end: ms(start, 23), timesMin: 2 })];
    const sim = simulate(twice, start, 1, systems, [SAR], { now: ms(start) });
    expect(expiredRows(sim).map((x) => x.id)).toEqual(["R4"]);
    const [o] = outlooks(sim, twice, start);
    expect([o.outlook, o.taken]).toEqual(["期限切れ", start]);
    expect(outlookText(o)).toBe(`${start} に一部のみ採用。残りの最終日の理由: 枠超過`);
  });

  it("状態の行", () => {
    expect(doneText(start, 3, 3, 1, ["年間撮像上限の取得に失敗: x"])).toBe(`${start} から 3 日・依頼 3 件で試算（台帳への書き込みなし）。年間撮像上限の取得に失敗: x`);
    expect(doneText(start, 3, 3, 0, [])).toContain("出力するシステムなし");
    expect(tomorrow(ms("2026-12-20", 23))).toBe("2026-12-21");
  });
});

describe("ワーカーへ渡す計算（limit-job）", () => {
  // 年間撮像上限 1 枚（SY）と、2 日目の衛星の障害（撮像停止）。ワーカーの間はクラスが渡らない（structuredClone と同じ）
  const start = "2026-12-21";
  const reqs = ["R1", "R2", "R3"].map((id, i) => newRequest(id, { name: `港${i}`, start: ms(start, 0), end: ms("2026-12-23", 23), priority: 300 + i }));
  const quotas = new QuotaData();
  quotas.quotas = quotasOf([{ OBJECTID: 1, SENSOR: "SY", SENSOR_MODE: "", ANNUAL_LIMIT: 2, START_MONTH: 4, INITIAL_USED: 0, COUNT_FROM: null, NOTE: "" }],
    { sensor: "SENSOR", mode: "SENSOR_MODE", limit: "ANNUAL_LIMIT", startMonth: "START_MONTH", initialUsed: "INITIAL_USED", countFrom: "COUNT_FROM", note: "NOTE" });
  const outageRows = [{ OUTAGE_ID: "O1", SAT_NAME: "SAR-Y1", START_TIME: ms("2026-12-22", 0), EXPECTED_END: ms("2026-12-22", 23), STOP_IMAGING: 1 }];
  const tried = changedSystems(systems, changesOf([{ ...systemRows(systems)[0], count: "3", quota: { 定点: "", 臨時: "" } }]));
  const job: LimitJob = {
    requests: reqs, history: [], quotas, sats: bareSats([SAR]), outageRows, kindsValue: null, systems, forecasts: new Map(), lookAhead: 7,
    now: ms("2026-12-20"), utc: false, start, days: 3, want: { kind: "limits", tried, labels: [["A", "システムA"]] },
  };

  it("その場で回したものと同じ（年間撮像上限・障害情報を付け直す）", () => {
    const sats = attach([SAR], outageRows.map((r) => outageOf(r)!), () => "A");
    const passes = runPasses(reqs, start, 3, sats, job.now);
    const run = { passes, forecasts: new Map(), history: [], quotas, lookAhead: 7, now: job.now };
    const base = simulateRun(reqs, start, 3, systems, sats, run);
    const trial = simulateRun(reqs, start, 3, tried, sats, run);
    const answer = limitJob(structuredClone(job));
    expect(answer).toEqual({ kind: "limits", sums: summaryRows(base, trial), days: dayRows(trial, new Map([["A", "システムA"]])), expired: expiredRows(trial) });
    // 障害の日は撮らない・年間上限 2 枚で止まる
    if (answer.kind !== "limits") throw new Error("limits");
    const sums = Object.fromEntries(answer.sums.map((r) => [r.label, r.trial]));
    expect(sums["衛星の障害で見送り"]).toBeGreaterThan(0);
    expect(sums["採用"]).toBeLessThanOrEqual(2);
  });

  it("障害で見送った理由の日時は、MIKAGE の「時刻の表示」（日本時間・UTC）で", () => {
    // 今年でない日時には年が付くので、今日を job の今日（2026 年）にする
    vi.useFakeTimers({ toFake: ["Date"], now: job.now });
    onTestFinished(() => { vi.useRealTimers(); });
    // 期限の日まで衛星が止まっている: 最終日の理由が障害
    const rows = [{ ...outageRows[0], START_TIME: ms("2026-12-21", 0), EXPECTED_END: ms("2026-12-24", 9) }];
    const reason = (utc: boolean) => {
      const answer = limitJob(structuredClone({ ...job, outageRows: rows, utc }));
      if (answer.kind !== "limits") throw new Error("limits");
      return answer.expired.map((x) => String(x.cells[4]))[0];
    };
    expect([reason(false), reason(true), reason(false)]).toEqual([
      expect.stringContaining("復旧見込み 12/24 09:00"), expect.stringContaining("復旧見込み 12/24 00:00 UTC"), expect.not.stringContaining("UTC"),
    ]);
  });

  it("撮れそうにない依頼: 期限までの日数は今日から", () => {
    const answer = limitJob(structuredClone({ ...job, want: { kind: "outlooks", today: "2026-12-20" } }));
    if (answer.kind !== "outlooks") throw new Error("outlooks");
    expect(answer.outlooks.map((o) => o.left)).toEqual([3, 3, 3]);
  });
});
