// ダッシュボードの地図の速さ: たくさんの記録を描いた地図を動かして、コマ数と、描いたもの・押した記録が合っているかを見る。
// 上限は手元の計測（GPU なしで 50 コマ/秒以上）よりずっとゆるくしてある（PC の速さで変わるため）。
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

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

/** 1 枚の地図のダッシュボードを作って、描き終わるまで待つ。 */
async function show(text: string, wait = 1500): Promise<void> {
  await page.evaluate((text) => {
    const A = (window as Any).__analysis;
    const spec = { name: "記録", draw: "obs", place: { kind: "lonlat", lon: "LON", lat: "LAT" }, place2: null, time: "", group: "", color: "", colorMode: "category", size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 1, visible: true };
    A.dash.create([{ id: "m", kind: "map", title: "地図", x: 0, y: 0, w: 12, h: 9, lang: "sql", text, chart: null, map: [spec], number: null, body: "", script: "", pick: { column: "OBJECT_ID", param: "モノ" }, data: "", link: "highlight", build: null, mapOpts: { popup: true, legend: true } }]);
  }, text);
  await page.waitForFunction(() => (window as Any).__analysis.dash.results.value.m?.state === "done", null, { timeout: 60_000 });
  await page.waitForTimeout(wait);
}

beforeAll(async () => {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  const url = await new Promise<string>((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok(m[0]);
    });
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => (window as Any).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.evaluate(() => (window as Any).__analysis.map.chooseBaseMap("", false));
  await show(records(4000));
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

/** 地図に描いてある画素（透明でない）の割合（いちばん描いてある canvas）。 */
const painted = () => page.evaluate((sel) => {
  let most = 0;
  for (const c of document.querySelectorAll<HTMLCanvasElement>(`${sel} .ol-layers canvas`)) {
    if (!c.width || !c.height) continue;
    const copy = document.createElement("canvas");
    [copy.width, copy.height] = [c.width, c.height];
    const g = copy.getContext("2d")!;
    g.drawImage(c, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++;
    most = Math.max(most, n / (d.length / 4));
  }
  return most;
}, MAP);

/** 重なった所（139.7, 35.5）の記録を、地図の真ん中あたりで探して吹き出しを読む。 */
async function hoverStack(): Promise<string> {
  const b = (await page.locator(MAP).boundingBox())!;
  let found = "";
  for (let y = 0.3; y < 0.7; y += 0.01) {
    for (let x = 0.44; x < 0.56; x += 0.006) {
      await page.mouse.move(b.x + b.width * x, b.y + b.height * y);
      found = await page.evaluate((sel) => document.querySelector(sel)!.parentElement!.innerText, MAP);
      if (/LON: 139\.7\n/.test(found)) return found;
    }
  }
  return found;
}

describe("ダッシュボードの地図の速さ（観測記録 4,000 件）", () => {
  it("印を描いている", async () => {
    expect(await painted()).toBeGreaterThan(0.01);
  });

  it("重なった記録を押すと、いちばん上（並びの最後）の記録が出る", async () => {
    const found = await hoverStack();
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

  it("描き直した層が画面に出る前にマウスを動かしても、エラーにならない", async () => {
    // 次のコマを止めておき、読み直して層を入れ替えてから、地図の上でマウスを動かす
    await page.evaluate(() => {
      const w = window as Any;
      w.__raf = window.requestAnimationFrame;
      w.__held = [];
      window.requestAnimationFrame = (f) => w.__held.push(f);
      w.__was = w.__analysis.dash.results.value.m.answer;
      w.__analysis.dash.runAll();
    });
    await page.waitForFunction(() => {
      const w = window as Any;
      const m = w.__analysis.dash.results.value.m;
      return m.state === "done" && m.answer !== w.__was;
    }, null, { timeout: 60_000, polling: 100 });
    await page.waitForTimeout(500);
    const b = (await page.locator(MAP).boundingBox())!;
    for (let i = 0; i < 5; i++) await page.mouse.move(b.x + b.width * (0.4 + i / 25), b.y + b.height / 2);
    await page.evaluate(() => {
      const w = window as Any;
      window.requestAnimationFrame = w.__raf;
      for (const f of w.__held) window.requestAnimationFrame(f);
    });
    await page.waitForTimeout(300);
    expect(errors).toEqual([]);
    expect(await painted()).toBeGreaterThan(0.01);
  });
});

describe("GPU のある PC の描き方（WebGL。テストでは CPU で代わりに描かせる）", () => {
  const marks = () => page.locator(`${MAP} canvas.glMarks`).count();
  const shot = async () => {
    await page.mouse.move(5, 5);
    await page.waitForTimeout(300);
    return `data:image/png;base64,${(await page.locator(MAP).screenshot()).toString("base64")}`;
  };
  /** 2 枚の写真で、色が大きく違う画素の割合。 */
  const apart = (a: string, b: string) => page.evaluate(async ([a, b]) => {
    const read = async (src: string) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement("canvas");
      [c.width, c.height] = [img.width, img.height];
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, c.width, c.height).data;
    };
    const [x, y] = [await read(a), await read(b)];
    let n = 0;
    for (let i = 0; i < x.length; i += 4) if (Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2])) > 110) n++;
    return n / (x.length / 4);
  }, [a, b]);
  const zoomIn = async () => {
    const b = (await page.locator(MAP).boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    for (let i = 0; i < 2; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(700); }
  };
  // 向き・長さ・幅のあるもの、ないもの、不在、不可をまぜて、2 km ほどに 1,100 件
  const mixed = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1100)
SELECT i AS OBJECTID, 'T' || i AS OBJECT_ID, CASE i % 3 WHEN 0 THEN '船舶' WHEN 1 THEN '航空機' ELSE '車両' END || ' > 種類' || (i % 6) AS KIND, CASE i % 9 WHEN 0 THEN 0 ELSE 1 END AS PRESENT,
  CASE WHEN i % 11 = 0 THEN '雲' END AS UNSEEN_REASON, 139.7 + (i % 40) * 0.0016 AS LON, 35.5 + (i / 40) * 0.0013 AS LAT,
  CASE WHEN i % 5 THEN 40.0 + (i % 7) * 15 END AS LENGTH_M, CASE WHEN i % 4 THEN 12.0 + i % 9 END AS WIDTH_M, (i * 37) % 360 AS HEADING FROM n`;

  it("Canvas と同じ見た目（名札・不可の印も）", async () => {
    await show(mixed);
    expect(await marks()).toBe(0);
    await zoomIn();
    const canvas = await shot();
    await page.evaluate(() => (window as Any).__analysis.forceGl(true));
    await show(mixed);
    expect(await marks()).toBe(1);
    await zoomIn();
    const diff = await apart(canvas, await shot());
    console.log("WebGL と Canvas で色が大きく違う画素", (diff * 100).toFixed(2), "%");
    expect(diff).toBeLessThan(0.01);
  });

  it("押すと、いちばん上の記録を選ぶ", async () => {
    await show(records(4000));
    expect(await marks()).toBe(1);
    expect(await painted()).toBeGreaterThan(0.01);
    expect(await hoverStack()).toContain("OBJECTID: 3999");
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForFunction(() => JSON.stringify((window as Any).__analysis.dash.values.value).includes("T3999"), null, { timeout: 5000 });
  });

  it("「このツールについて」で Canvas だけにできる（このブラウザに残る）", async () => {
    await page.getByRole("button", { name: "このツールについて" }).click();
    await page.selectOption("select[aria-label='地図の描画']", "canvas");
    expect(await marks()).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem("mikage.analysis.mapDraw"))).toBe("canvas");
    await page.selectOption("select[aria-label='地図の描画']", "auto");
    expect(await marks()).toBe(1);
    expect(await page.evaluate(() => localStorage.getItem("mikage.analysis.mapDraw"))).toBeNull();
    await page.getByRole("button", { name: "閉じる" }).last().click();
  });

  it("何度作り直しても WebGL を使い回す。途切れたら Canvas で描き直す", async () => {
    // 使い回さなければ、上限（8 つ）を超えて Canvas になる
    for (let i = 0; i < 10; i++) await show(records(1500 + i), 200);
    expect(await marks()).toBe(1);
    await page.evaluate((sel) => document.querySelector<HTMLCanvasElement>(`${sel} canvas.glMarks`)!.getContext("webgl2")!.getExtension("WEBGL_lose_context")!.loseContext(), MAP);
    await page.waitForFunction((sel) => !document.querySelector(`${sel} canvas.glMarks`), MAP, { timeout: 5000 });
    await page.waitForTimeout(800);
    expect(await painted()).toBeGreaterThan(0.01);
    expect(errors).toEqual([]);
  });
});
