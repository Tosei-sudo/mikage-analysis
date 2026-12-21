// 衛星の関数（SAT_TRACK・SAT_REACH）の時間の引数（2026-12-22）: 数は分、日時の文字は日時。
import { beforeAll, describe, expect, it } from "vitest";
import { setZone } from "../../src/core/zone";
import { spanOf } from "../../src/orbit/span";

beforeAll(() => setZone("utc"));

const NOW = Date.UTC(2026, 9, 7, 12);
const MIN = 60_000;
const T = "2026-10-07 15:00:00";
const AT = Date.UTC(2026, 9, 7, 15);

describe("時間の引数", () => {
  it("なし・日時・NULL は時点", () => {
    expect(spanOf([], NOW)).toEqual({ at: NOW });
    expect(spanOf([T], NOW)).toEqual({ at: AT });
    expect(spanOf([null], NOW)).toEqual({ at: NOW });
    expect(spanOf(["読めない"], NOW)).toBeNull();
  });

  it("分 1 つは前後同じ、2 つは前・後、日時を足すとその日時の前後", () => {
    expect(spanOf([15], NOW)).toEqual({ start: NOW - 15 * MIN, end: NOW + 15 * MIN });
    expect(spanOf([0, 60], NOW)).toEqual({ start: NOW, end: NOW + 60 * MIN });
    expect(spanOf([30, 10], NOW)).toEqual({ start: NOW - 30 * MIN, end: NOW + 10 * MIN });
    expect(spanOf([15, T], NOW)).toEqual({ start: AT - 15 * MIN, end: AT + 15 * MIN });
    expect(spanOf([15, null], NOW)).toEqual({ start: NOW - 15 * MIN, end: NOW + 15 * MIN });
    expect(spanOf([0, 60, T], NOW)).toEqual({ start: AT, end: AT + 60 * MIN });
    expect(spanOf([60, 0, null], NOW)).toEqual({ start: NOW - 60 * MIN, end: NOW });
    expect(spanOf([2.5, 0], NOW)).toEqual({ start: NOW - 2.5 * MIN, end: NOW });
    // 負の分は向こう側へ（前 -10 は 10 分後から）。終わりが始めより前は null
    expect(spanOf([-10, 60], NOW)).toEqual({ start: NOW + 10 * MIN, end: NOW + 60 * MIN });
    expect(spanOf([-30, 10], NOW)).toBeNull();
  });

  it("始めと終わりの日時はその間（日付だけの終わりはその日の終わりまで）", () => {
    expect(spanOf([T, "2026-10-07 16:00:00"], NOW)).toEqual({ start: AT, end: AT + 60 * MIN });
    expect(spanOf(["2026-10-07", "2026-10-07"], NOW)).toEqual({ start: Date.UTC(2026, 9, 7), end: Date.UTC(2026, 9, 8) });
    expect(spanOf(["2026-10-08", "2026-10-07 00:00:00"], NOW)).toBeNull();
  });

  it("並びの合わないものは null", () => {
    expect(spanOf([T, 10], NOW)).toBeNull();
    expect(spanOf([T, T, T], NOW)).toBeNull();
    expect(spanOf([10, T, T], NOW)).toBeNull();
    expect(spanOf([1, 2, 3, 4], NOW)).toBeNull();
  });
});
