// ネットワーク図の速さ: 1 万点・約 1.7 万線の作った図で、配置が落ち着くまで・配置中に画面が止まる長さ・動かすときのコマ数を測る。
// 上限は目標（落ち着くまで 8 秒・動かす 30 コマ/秒）の 2 倍。PC の速さで変わるので、ゆるめにしてある。
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const PAGE = pathToFileURL(join(__dirname, "..", "..", "dist", "index.html")).href;
/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
let browser: Browser;
let page: Page;
const errors: string[] = [];

beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(PAGE);
  await page.waitForFunction(() => (window as Any).__analysis?.graph);
});
afterAll(async () => { await browser?.close(); });

describe("ネットワーク図の速さ（1 万点）", () => {
  let settled: { nodes: number; edges: number; settleS: number; maxLong: number; p50Frame: number };

  it("配置が 16 秒以内に落ち着き、その間も画面が 0.4 秒より長く止まらない", async () => {
    settled = await page.evaluate(async () => {
      const A = (window as Any).__analysis, D = A.graphData, S = D.S, G = A.graph, L = A.layout;
      S.cfg = { fake: true };
      let seed = 7;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const kinds: [string, number][] = [["area", 0.06], ["class", 0.02], ["org", 0.03], ["thing", 0.3], ["image", 0.3], ["request", 0.2], ["event", 0.09]];
      const by: Record<string, Any[]> = {};
      for (const [k, f] of kinds) {
        by[k] = [];
        for (let i = 0; i < Math.round(10000 * f); i++) { const n = D.nodeOf(k, `${k}${i}`, `${k} ${i}`); n.stub = false; by[k].push(n); S.shown.add(n.id); }
      }
      const pick = (k: string) => by[k][Math.floor(rnd() * by[k].length)];
      for (const a of by.area) if (rnd() < 0.5) D.link(a, pick("area"), "親");
      for (const t of by.thing) { D.link(t, pick("class"), "分類"); D.link(t, pick("area"), "場所"); if (rnd() < 0.3) D.link(t, pick("org"), "所属"); }
      for (const im of by.image) { D.link(im, pick("area"), "範囲"); if (rnd() < 0.6) D.link(im, pick("thing"), "写る"); }
      for (const rq of by.request) { D.link(rq, pick("area"), "地域"); D.link(rq, pick("image"), "撮像"); }
      for (const ev of by.event) { D.link(ev, pick("thing"), "関係"); if (rnd() < 0.5) D.link(ev, pick("org"), "組織"); }
      G.refresh(true);
      S.autoFit = true;
      const t0 = performance.now();
      // 最初の描画が終わってから数える（データを図にする計算と最初の 1 回は、点の数だけかかる）
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const from = performance.now();
      const long: number[] = [];
      const obs = new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.startTime >= from) long.push(e.duration); });
      obs.observe({ entryTypes: ["longtask"] });
      const frames: number[] = [];
      let last = performance.now();
      await new Promise<void>((res) => {
        const f = () => { const now = performance.now(); frames.push(now - last); last = now; if (!L.lay.running || now - t0 > 60000) res(); else requestAnimationFrame(f); };
        requestAnimationFrame(f);
      });
      const settleS = (performance.now() - t0) / 1000;
      await new Promise((r) => setTimeout(r, 300));
      obs.disconnect();
      frames.sort((a, b) => a - b);
      return { nodes: S.view.nodes.length, edges: S.view.edges.length, settleS, maxLong: Math.max(0, ...long), p50Frame: frames[Math.floor(frames.length / 2)] };
    });
    console.log("配置", JSON.stringify(settled));
    expect(settled.nodes).toBeGreaterThan(9900);
    expect(settled.edges).toBeGreaterThan(17000);
    expect(settled.settleS).toBeLessThan(16);
    expect(settled.maxLong).toBeLessThan(400);
    // 配置の間も、半分以上のコマは 50 ms 以内に来る（押す・ドラッグがすぐ効く）
    expect(settled.p50Frame).toBeLessThan(50);
  });

  it("全体を見て動かすと 1 秒に 15 コマ以上", async () => {
    // 点のない所（20 px 以内に点がない）からドラッグする
    const [ox, oy] = await page.evaluate(() => {
      const A = (window as Any).__analysis, G = A.graph, S = A.S;
      const r = document.getElementById("main")!.getBoundingClientRect();
      const pts = S.view.nodes.map((v: Any) => { const p = S.pos.get(v.id); return G.toScreen(p.x, p.y); });
      for (let d = 0; d < 400; d += 7) for (const [dx, dy] of [[d, 0], [-d, 0], [0, d], [0, -d], [d, d], [-d, -d]]) {
        const x = G.W / 2 + dx, y = G.H / 2 + dy;
        if (pts.every(([px, py]: number[]) => (px - x) ** 2 + (py - y) ** 2 > 400)) return [x + r.left, y + r.top];
      }
      return [r.left + 10, r.top + 10];
    });
    await page.evaluate(() => {
      const w = window as Any;
      w.__fr = []; w.__stop = false;
      let last = performance.now();
      const f = () => { const n = performance.now(); w.__fr.push(n - last); last = n; if (!w.__stop) requestAnimationFrame(f); };
      requestAnimationFrame(f);
    });
    await page.mouse.move(ox, oy);
    await page.mouse.down();
    for (let i = 1; i <= 60; i++) { await page.mouse.move(ox + 200 * Math.sin(i / 14), oy + 120 * Math.sin(i / 21)); await page.waitForTimeout(16); }
    await page.mouse.up();
    const fps = await page.evaluate(() => {
      const w = window as Any;
      w.__stop = true;
      const fr: number[] = w.__fr.slice(1);
      return fr.length / (fr.reduce((a, b) => a + b, 0) / 1000);
    });
    console.log("動かす", fps.toFixed(0), "コマ/秒");
    expect(fps).toBeGreaterThan(15);
    // 動かしたあとは、0.15 秒で描き直す
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => (window as Any).__analysis.graph.perf.blits)).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});
