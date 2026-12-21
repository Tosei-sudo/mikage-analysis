// ダッシュボードの地図の速さ: たくさんの記録を描いた地図を動かして、コマ数と、描いたもの・押した記録が合っているかを見る。
// 上限は手元の計測（GPU なしで 50 コマ/秒以上）よりずっとゆるくしてある（PC の速さで変わるため）。
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const MAP = "section[data-panel=m] .panelMap";

/** 観測記録 n 件: 半分は 1 か所（139.7, 35.5）に重なり、残りは東京湾のまわりに散らばる。 */
const records = (n: number) => `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})
SELECT i AS OBJECTID, 'T' || i AS OBJECT_ID, '船舶 > 種類' || (i % 6) AS KIND, 1 AS PRESENT,
  CASE WHEN i % 2 THEN 139.7 ELSE 139.2 + ((i * 7919) % 10007) / 10007.0 END AS LON, CASE WHEN i % 2 THEN 35.5 ELSE 35.0 + ((i * 104729) % 10009) / 10009.0 END AS LAT,
  120.0 AS LENGTH_M, 20.0 AS WIDTH_M, (i * 37) % 360 AS HEADING FROM n`;

beforeAll(async () => {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  const url = await new Promise<string>((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/\S+\//);
      if (m) ok(m[0]);
    });
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => (window as Any).__analysis?.S.cfg, null, { timeout: 60_000 });
  await page.click("#viewDashboard");
  await page.evaluate((text) => {
    const A = (window as Any).__analysis;
    A.map.chooseBaseMap("", false);
    const spec = { name: "記録", draw: "obs", place: { kind: "lonlat", lon: "LON", lat: "LAT" }, place2: null, time: "", group: "", color: "", colorMode: "category", size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 1, visible: true };
    A.dash.create([{ id: "m", kind: "map", title: "地図", x: 0, y: 0, w: 12, h: 9, lang: "sql", text, chart: null, map: [spec], number: null, body: "", script: "", pick: null, data: "", link: "highlight", build: null, mapOpts: { popup: true, legend: true } }]);
  }, records(4000));
  await page.waitForFunction(() => (window as Any).__analysis.dash.results.value.m?.state === "done", null, { timeout: 60_000 });
  await page.waitForTimeout(1500);
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

/** 地図に描いてある画素（透明でない）の割合。 */
const painted = () => page.evaluate((sel) => {
  let n = 0, all = 0;
  for (const c of document.querySelectorAll<HTMLCanvasElement>(`${sel} .ol-layer canvas, ${sel} canvas.ol-layer`)) {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 4) { all++; if (d[i] > 40) n++; }
  }
  return all ? n / all : 0;
}, MAP);

describe("ダッシュボードの地図の速さ（観測記録 4,000 件）", () => {
  it("印を描いている", async () => {
    expect(await painted()).toBeGreaterThan(0.01);
  });

  it("重なった記録を押すと、いちばん上（並びの最後）の記録が出る", async () => {
    // 重なっている点の画面の位置: 地図の範囲（緯度経度は等間隔に散らばる）ではなく、吹き出しの出る所を探す
    const b = (await page.locator(MAP).boundingBox())!;
    let found = "";
    for (let y = 0.3; y < 0.7 && !/LON: 139\.7\n/.test(found); y += 0.01) {
      for (let x = 0.44; x < 0.56; x += 0.006) {
        await page.mouse.move(b.x + b.width * x, b.y + b.height * y);
        found = await page.evaluate((sel) => document.querySelector(sel)!.parentElement!.innerText, MAP);
        if (/LON: 139\.7\n/.test(found)) break;
      }
    }
    expect(found).toMatch(/LON: 139\.7\n/);
    // 同じ所の種類（6 つのうち奇数の 3 つ）は色が同じ大分類なので、残るのは最後の記録
    expect(found).toContain("OBJECTID: 3999");
  });

  it("動かしている間は描き直さず、1 秒に 15 コマ以上", async () => {
    const b = (await page.locator(MAP).boundingBox())!;
    const [cx, cy] = [b.x + b.width / 2, b.y + b.height / 2];
    await page.evaluate(() => {
      const w = window as Any;
      w.__fr = []; w.__stop = false;
      let last = performance.now();
      const f = () => { const n = performance.now(); w.__fr.push(n - last); last = n; if (!w.__stop) requestAnimationFrame(f); };
      requestAnimationFrame(f);
    });
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let i = 1; i <= 40; i++) { await page.mouse.move(cx + 200 * Math.sin(i / 9), cy + 120 * Math.sin(i / 13)); await page.waitForTimeout(12); }
    const fps = await page.evaluate(() => { const w = window as Any; w.__stop = true; const fr: number[] = w.__fr.slice(1); return fr.length / (fr.reduce((x, y) => x + y, 0) / 1000); });
    // 動かしている間も印は見えている
    expect(await painted()).toBeGreaterThan(0.01);
    await page.mouse.up();
    console.log("動かす", fps.toFixed(0), "コマ/秒");
    expect(fps).toBeGreaterThan(15);
    expect(errors).toEqual([]);
  });
});
