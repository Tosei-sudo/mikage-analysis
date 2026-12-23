// MIKAGE とのつながりを見る（core/link.ts）: 起動待ち・つなぎ直し・隠れているタブ・別の版のページ。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALM_MS, DOUBT_MS, WAIT_MS, away, newer, returned, watchLink } from "../../src/core/link";
import { mikage } from "../../src/core/mikage";

/** MIKAGE の様子: 起動の印と版・閉じている（null）・ほかのプログラム（404）・忙しい（slow: 答えない）。 */
let now: { server: string; page: string } | null | 404 | "slow";
let asked = 0;
let settled: boolean;
let ready: boolean;
const backs: string[] = [];
let listeners: Map<string, () => void>;
let watch: ReturnType<typeof watchLink>;
const doc = { hidden: false, addEventListener: (k: string, f: () => void) => { listeners.set(k, f); }, removeEventListener: (k: string) => { listeners.delete(k); } };
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  now = { server: "a", page: "1" };
  asked = 0;
  settled = ready = true;
  backs.length = 0;
  listeners = new Map();
  doc.hidden = false;
  vi.stubGlobal("document", doc);
  vi.stubGlobal("fetch", async (url: string) => {
    expect(url).toBe("mikage/alive");
    asked++;
    if (now === null) throw new TypeError("Failed to fetch");
    if (now === "slow") throw new DOMException("timed out", "TimeoutError");
    return now === 404 ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(now));
  });
  mikage.server = "a";
  away.value = newer.value = false;
  returned.value = 0;
  watch = watchLink({
    version: "1",
    settled: () => settled,
    back: async () => {
      backs.push(typeof now === "object" && now ? now.server : "?");
      if (!ready) return false;
      mikage.server = (now as { server: string }).server;
      settled = true;
      return true;
    },
  });
});
afterEach(() => {
  watch.stop();
  mikage.server = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("MIKAGE とのつながり", () => {
  it("つながっている間は何もしない", async () => {
    await pass(CALM_MS * 3);
    expect([asked, backs.length, away.value, newer.value, returned.value]).toEqual([3, 0, false, false, 0]);
  });

  it("2 度続けて届かなければ起動待ち。起動の印が変わって戻ったら、つなぎ直して消す", async () => {
    now = null;
    await pass(CALM_MS);
    expect(away.value).toBe(false);
    await pass(DOUBT_MS);
    expect(away.value).toBe(true);
    now = { server: "b", page: "1" };
    await pass(WAIT_MS);
    expect([away.value, backs, returned.value, mikage.server]).toEqual([false, ["b"], 1, "b"]);
    await pass(CALM_MS);
    expect(backs).toEqual(["b"]);
  });

  it("一瞬届かなかっただけ（同じ起動の印）なら、つなぎ直さない", async () => {
    now = null;
    await pass(CALM_MS + DOUBT_MS);
    expect(away.value).toBe(true);
    now = { server: "a", page: "1" };
    await pass(WAIT_MS);
    expect([away.value, backs.length, returned.value]).toEqual([false, 0, 0]);
  });

  it("閉じた所を見ていなくても、起動の印が違えばつなぎ直す", async () => {
    now = { server: "b", page: "1" };
    await pass(CALM_MS);
    expect([backs, returned.value, away.value]).toEqual([["b"], 1, false]);
  });

  it("MIKAGE がまだ設定ファイルを読んでいなければ、起動待ちのまま待って、もう一度", async () => {
    now = { server: "b", page: "1" };
    ready = false;
    await pass(CALM_MS);
    expect([away.value, returned.value]).toEqual([true, 0]);
    ready = true;
    await pass(WAIT_MS);
    expect([backs.length, away.value, returned.value]).toEqual([2, false, 1]);
  });

  it("忙しい QGIS・ほかのプログラムの答えでは、何も決めない", async () => {
    for (const x of ["slow", 404] as const) {
      now = x;
      await pass(CALM_MS * 2);
      expect([away.value, backs.length]).toEqual([false, 0]);
    }
  });

  it("設定ファイルをまだ開いていないページは、読み込まれるまで短い間隔で頼む", async () => {
    watch.stop();
    settled = false;
    let asks = 0;
    watch = watchLink({ version: "1", settled: () => settled, back: async () => { asks++; settled = asks > 1; return true; } });
    await pass(WAIT_MS * 2);
    expect([asks, away.value, returned.value]).toEqual([2, false, 0]);
  });

  it("隠れているタブは聞かず、前に出たらすぐ聞く", async () => {
    doc.hidden = true;
    listeners.get("visibilitychange")!();
    await pass(CALM_MS * 5);
    expect(asked).toBe(0);
    now = { server: "b", page: "1" };
    doc.hidden = false;
    listeners.get("visibilitychange")!();
    await pass(0);
    expect([asked, backs]).toEqual([1, ["b"]]);
  });

  it("MIKAGE のページの版が違えば知らせる", async () => {
    now = { server: "a", page: "2" };
    await pass(CALM_MS);
    expect(newer.value).toBe(true);
  });
});
