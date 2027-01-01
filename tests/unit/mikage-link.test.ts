// MIKAGE とのつながりを見る（core/link.ts）: 起動待ち・つなぎ直し・隠れているタブ・別の版のページ。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALM_MS, DOUBT_MS, MISS_MS, WAIT_MS, away, newer, returned, watchLink } from "../../src/core/link";
import { AGAIN_MS, MIKAGE_GONE, mikage, mikageFetch, notThere, windowJson } from "../../src/core/mikage";

/** MIKAGE の様子: 起動の印と版・閉じている（null）・ほかのプログラム（404）・忙しい（slow: 答えない）。 */
let now: { server: string; page: string } | null | 404 | "slow";
let asked = 0;
let settled: boolean;
let ready: boolean;
const backs: string[] = [];
/** 聞き直しを頼まれた窓口・窓口への頼み。 */
const agains: string[] = [];
let calls: string[];
/** 窓口への頼みが、この回数だけ届かない。 */
let drops: number;
let listeners: Map<string, () => void>;
let watch: ReturnType<typeof watchLink>;
const doc = { hidden: false, addEventListener: (k: string, f: () => void) => { listeners.set(k, f); }, removeEventListener: (k: string) => { listeners.delete(k); } };
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  now = { server: "a", page: "1" };
  asked = 0;
  settled = ready = true;
  backs.length = agains.length = drops = 0;
  calls = [];
  listeners = new Map();
  doc.hidden = false;
  vi.stubGlobal("document", doc);
  vi.stubGlobal("fetch", async (url: string) => {
    if (url !== "mikage/alive") {
      calls.push(url);
      if (drops-- > 0) throw new TypeError("Failed to fetch");
      return new Response("{}");
    }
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
    again: (address) => { agains.push(address); },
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
    watch = watchLink({ version: "1", settled: () => settled, again: () => {}, back: async () => { asks++; settled = asks > 1; return true; } });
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

describe("QGIS は動いたままで、窓口への頼みが届かない（ネットワークの切り替わりなど）", () => {
  const fail = (m: string) => new Error(m);
  /** 頼んで、答えか理由（聞き直しの分まで時間を進める）。 */
  const ask = async (address: string, body?: unknown) => {
    const answer = windowJson(address, body, fail).then(() => "ok", (e: Error) => e.message);
    await pass(AGAIN_MS);
    return answer;
  };

  it("読むだけの頼みは、画面に出す前に 1 度だけ聞き直す", async () => {
    drops = 1;
    expect(await ask("mikage/view/cloud_map/info")).toBe("ok");
    drops = 1;
    expect(await ask("mikage/view/image_view/open", { image: "x" })).toBe("ok");
    expect(calls).toEqual(["mikage/view/cloud_map/info", "mikage/view/cloud_map/info", "mikage/view/image_view/open", "mikage/view/image_view/open"]);
    await pass(MISS_MS[0]);
    expect([agains, returned.value]).toEqual([[], 0]);
  });

  it("書くかもしれない頼みは聞き直さない（2 度書かない）", async () => {
    for (const address of ["mikage/input/obs_new/save", "mikage/dashboards/save", "mikage/feed/done", "mikage/audit"]) {
      drops = 1;
      calls = [];
      expect(await ask(address, {})).toBe(MIKAGE_GONE);
      expect(calls).toEqual([address]);
    }
  });

  it("取り消した頼みは、聞き直さず、届かなかったことにもしない", async () => {
    const stop = new AbortController();
    stop.abort();
    drops = 1;
    await expect(mikageFetch("mikage/view/x", { signal: stop.signal })).rejects.toThrow();
    await pass(CALM_MS);
    expect([calls.length, agains.length]).toEqual([1, 0]);
  });

  it("それでも届かなければ、起動待ちを出さずに、つながっているのを確かめて聞き直させる", async () => {
    drops = 2;
    expect(await ask("mikage/view/image_view/tile?look=a")).toBe(MIKAGE_GONE);
    expect(returned.value).toBe(0);
    await pass(MISS_MS[0]);
    expect([agains, backs, away.value, returned.value]).toEqual([["mikage/view/image_view/tile?look=a"], [], false, 1]);
    await pass(CALM_MS * 3);
    expect(returned.value).toBe(1);
  });

  it("聞き直すたびにまた届かなければ、間をあけていき、様子は見続ける。届けばはじめの間に戻る", async () => {
    const times: number[] = [];
    const from = Date.now();
    const stop = returned.subscribe((n) => {
      if (!n) return;
      times.push(Date.now() - from);
      drops = 9;
      void windowJson("mikage/view/broken/x", {}, fail).catch(() => {});
    });
    drops = 9;
    await ask("mikage/view/broken/x");
    await pass(200_000);
    stop();
    const gaps = times.map((t, i) => t - (times[i - 1] ?? 0));
    // 1 秒・3 秒・10 秒・そのあとは 1 分ほどの間
    expect(gaps.slice(0, 3).map((x) => Math.round(x / 1000))).toEqual([2, 4, 11]);
    expect(Math.min(...gaps.slice(3))).toBeGreaterThanOrEqual(MISS_MS[3]);
    expect(asked).toBeGreaterThan(15);
    // 届くようになって落ち着いたら、次の途切れはまたすぐ
    drops = 0;
    await pass(MISS_MS[3] + CALM_MS * 3);
    const before = returned.value;
    drops = 2;
    await ask("mikage/view/cloud_map/info");
    await pass(MISS_MS[0]);
    expect(returned.value).toBe(before + 1);
  });

  it("QGIS が閉じていれば起動待ち（その間の頼みは聞き直さない）。同じ MIKAGE に戻っても、届かなかったものを聞き直させる", async () => {
    now = null;
    drops = 99;
    expect(await ask("mikage/view/cloud_map/info")).toBe(MIKAGE_GONE);
    await pass(MISS_MS[0] + DOUBT_MS);
    expect([away.value, returned.value]).toEqual([true, 0]);
    calls = [];
    expect(await ask("mikage/view/image_view/open", {})).toBe(MIKAGE_GONE);
    expect(calls.length).toBe(1);
    now = { server: "a", page: "1" };
    drops = 0;
    await pass(WAIT_MS);
    expect([away.value, agains.length, returned.value]).toEqual([false, 1, 1]);
  });

  it("起動し直した MIKAGE には、つなぎ直すだけ（2 度聞き直さない）", async () => {
    drops = 2;
    await ask("mikage/view/cloud_map/info");
    now = { server: "b", page: "1" };
    await pass(MISS_MS[0] + CALM_MS);
    expect([backs, agains, returned.value]).toEqual([["b"], [], 1]);
  });

  it("404: 窓口を知らない MIKAGE は更新の案内、MIKAGE ではない相手は接続不可", () => {
    expect(notThere("ない")).toContain("MIKAGE の更新が必要");
    expect(notThere("")).toBe(MIKAGE_GONE);
    expect(notThere("この MIKAGE は空間 ETL に非対応")).toBe("この MIKAGE は空間 ETL に非対応");
  });
});
