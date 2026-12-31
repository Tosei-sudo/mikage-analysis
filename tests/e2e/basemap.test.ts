// ダッシュボードの地図の背景地図: パネルで選んだ背景地図が、寄っても・読み直しても戻らない。いちばん引いても消えない。
// 東西にいくらでも続き、隣の世界でも印を押せる・囲んで選べる（背景地図は手元のサーバー tiles.ts から）。
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Browser, type Page, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { COLORS, startTiles } from "./tiles";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
let tiles: Server;
let server: ChildProcess;
let browser: Browser;
let page: Page;
let tmp = "";
const errors: string[] = [];
const MAP = "section[data-panel=m] .panelMap";

beforeAll(async () => {
  const t = await startTiles();
  tiles = t.server;
  tmp = mkdtempSync(join(tmpdir(), "mikage-analysis-basemap-"));
  const config = join(tmp, "config.jsonc");
  const code = 'import json, sys\nfrom mikage.core.config import load_jsonc\nc = load_jsonc(open(sys.argv[1], encoding="utf-8-sig").read())\nc["baseMaps"] = json.loads(sys.argv[3])\nc["defaultBaseMap"] = "red"\njson.dump(c, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)';
  const r = spawnSync(PYTHON, ["-c", code, inject("config"), config, JSON.stringify(t.baseMaps)], { cwd: DIR, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", config], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  tiles?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

/** 地図 1 枚のダッシュボード。 */
async function show(text: string, opts: Record<string, unknown> = {}): Promise<void> {
  await page.evaluate(({ text, opts }) => {
    const A = (window as Any).__analysis;
    const spec = { name: "点", draw: "point", place: { kind: "lonlat", lon: "LON", lat: "LAT" }, place2: null, time: "", group: "", color: "", colorMode: "category", size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 1, visible: true, icon: { color: "#dc1e1e" } };
    A.dash.create([{ id: "m", kind: "map", title: "地図", x: 0, y: 0, w: 12, h: 9, lang: "sql", text, chart: null, map: [spec], number: null, body: "", script: "", pick: { column: "ID", param: "モノ" }, data: "", link: "highlight", build: null, mapOpts: { popup: true, legend: false, ...opts } }]);
  }, { text, opts });
  await page.waitForFunction(() => (window as Any).__analysis.dash.results.value.m?.state === "done", null, { timeout: 60_000 });
  await page.waitForTimeout(800);
}

/** 地図の画面の写しの、色ごとの画素の割合と、真ん中の横 1 列の色の並び（同じ色の続きは 1 つに）。 */
async function look(name = ""): Promise<{ share: Record<string, number>; row: [string, number][] }> {
  const shot = await page.locator(MAP).screenshot(name && process.env.SHOTS ? { path: join(process.env.SHOTS, `${name}.png`) } : {});
  return page.evaluate(async ({ url, colors }) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    [c.width, c.height] = [img.width, img.height];
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const nameAt = (i: number) => Object.entries(colors).find(([, v]) => v.every((x, k) => Math.abs(x - d[i + k]) < 12))?.[0] ?? "";
    const share: Record<string, number> = {};
    for (let i = 0; i < d.length; i += 4) { const n = nameAt(i); share[n] = (share[n] ?? 0) + 4 / d.length; }
    const row: [string, number][] = [];
    const y = Math.round(c.height * 0.4);
    for (let x = 0; x < c.width; x++) {
      const n = nameAt((y * c.width + x) * 4);
      if (row.length && row[row.length - 1][0] === n) row[row.length - 1][1]++;
      else row.push([n, 1]);
    }
    return { share, row };
  }, { url: `data:image/png;base64,${shot.toString("base64")}`, colors: COLORS as unknown as Record<string, number[]> });
}

/** ホイールで拡大（負）・縮小（正）。 */
async function wheel(times: number, at = [0.5, 0.5]): Promise<void> {
  const b = (await page.locator(MAP).boundingBox())!;
  await page.mouse.move(b.x + b.width * at[0], b.y + b.height * at[1]);
  // 地図は 80 ミリ秒の中のホイールを 1 段にまとめるので、それより間をあける
  for (let i = 0; i < Math.abs(times); i++) { await page.mouse.wheel(0, times > 0 ? 240 : -240); await page.waitForTimeout(160); }
  await page.waitForTimeout(600);
}
/** いちばん引く（ホイールを回しても、続けて 2 回、絵が変わらなくなるまで）。 */
async function wheelOut(): Promise<void> {
  let last = "";
  for (let i = 0, same = 0; i < 25 && same < 2; i++) {
    await wheel(1);
    const now = JSON.stringify((await look()).share);
    same = now === last ? same + 1 : 0;
    last = now;
  }
}
/** 地図を横に dx 画素ドラッグする。 */
async function drag(dx: number): Promise<void> {
  const b = (await page.locator(MAP).boundingBox())!;
  const x = b.x + b.width / 2 - dx / 2;
  const y = b.y + b.height * 0.8;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(x + (dx * i) / 10, y);
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(600);
}

async function chooseBase(label: string): Promise<void> {
  await page.click("section[data-panel=m] button[aria-label=計測・背景地図]");
  await page.click(`[role=menuitemradio]:has-text("${label}")`);
  await page.waitForTimeout(600);
}

/** 赤い点（記録）の真ん中（地図の中の画素。左から順に、くり返しの世界ごとに 1 つ）。 */
async function marks(): Promise<{ x: number; y: number }[]> {
  const shot = await page.locator(MAP).screenshot();
  return page.evaluate(async ({ url, red }) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    [c.width, c.height] = [img.width, img.height];
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const found: { x: number; y: number; n: number }[] = [];
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (!red.every((v, k) => Math.abs(v - d[i + k]) < 12)) continue;
        const f = found.find((m) => Math.hypot(m.x / m.n - x, m.y / m.n - y) < 20);
        if (f) { f.x += x; f.y += y; f.n++; } else found.push({ x, y, n: 1 });
      }
    }
    return found.filter((m) => m.n > 10).map((m) => ({ x: m.x / m.n, y: m.y / m.n })).sort((a, b) => a.x - b.x);
  }, { url: `data:image/png;base64,${shot.toString("base64")}`, red: [...COLORS.red] });
}

const TOKYO = "SELECT 'a' AS ID, 139.7 AS LON, 35.6 AS LAT";
/** 陸の中に離れた 2 点（寄せても引いた縮尺なので、すぐ世界全体まで引ける）。 */
const ASIA = "SELECT 'a' AS ID, 124 AS LON, 25 AS LAT UNION ALL SELECT 'b', 146, 45";

/** 世界の両側の 2 点（はじめから引いて開く）。 */
const FAR = "SELECT 'a' AS ID, 135 AS LON, 35 AS LAT UNION ALL SELECT 'b', -120, -40";

describe("ダッシュボードの背景地図", () => {
  it("パネルで選んだ背景地図は、寄っても・データを読み直しても・大きく表示しても戻らない", async () => {
    await show(TOKYO);
    // はじめての地図は、描き終わるまで長くかかることがある（混んだ CI で 0.8 秒では描きかけ）
    await expect.poll(async () => (await look()).share.red, { timeout: 10_000 }).toBeGreaterThan(0.9);
    await chooseBase("青");
    expect((await look()).share.blue).toBeGreaterThan(0.9);
    await wheel(2);
    await page.evaluate(() => (window as Any).__analysis.dash.runAll());
    await page.waitForTimeout(800);
    await wheel(-1);
    expect((await look("switched")).share.blue).toBeGreaterThan(0.9);
    await page.click("section[data-panel=m] button[aria-label='パネル「地図」の操作']");
    await page.click("[role=menuitem]:has-text('大きく表示')");
    await page.waitForSelector("section[data-panel=m].dashBig");
    await page.waitForTimeout(800);
    expect((await look()).share.blue).toBeGreaterThan(0.9);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    // パネルの編集で決めた背景地図も、読み直しで地図の画面のもの（赤）に変わらない
    await show(TOKYO, { base: "M" });
    await page.evaluate(() => (window as Any).__analysis.dash.runAll());
    await page.waitForTimeout(800);
    expect((await look()).share.land).toBeGreaterThan(0.9);
  });

  // 低い画面ほど、世界全体を出すために大きく引く（スタイルの zoom 0 より引く）
  for (const [id, name, height] of [["M", "Web メルカトルのタイル・低い画面", 520], ["G", "緯度経度のタイル", 900]] as const) {
    it(`いちばん引いても消えず、東西にどこまでも続く（${name}）`, async () => {
      await page.setViewportSize({ width: 1400, height });
      await show(ASIA, { base: id });
      expect((await look()).share.land).toBeGreaterThan(0.1);
      await wheelOut();
      for (let i = 0; i <= 4; i++) {
        if (i) await drag(-900);
        const now = await look(`${id}-${i}`);
        // 陸（経度 30 度分）が、見えている世界の数だけ同じ幅で並ぶ。ほかは海（背景の色）で、途切れない
        const lands = now.row.filter(([c, w], k) => c === "land" && w > 5 && k > 0 && k < now.row.length - 1).map(([, w]) => w);
        expect(lands.length).toBeGreaterThanOrEqual(i ? 2 : 1);
        expect(Math.max(...lands) - Math.min(...lands)).toBeLessThanOrEqual(2);
        expect(now.share.land + now.share.sea).toBeGreaterThan(0.95);
        // 記録の印も、陸といっしょに並ぶ
        expect((await marks()).length).toBeGreaterThanOrEqual(2 * lands.length);
      }
      await page.setViewportSize({ width: 1400, height: 900 });
    });
  }

  for (const [id, name] of [["pale", "段 2 から上しかタイルがない画像"], ["J", "データのない所のタイルがない緯度経度"], ["T", "平面直角座標系"], ["D", "段 4 から上しかタイルがないのに、サーバーの情報に書いていない"], ["S", "段 4 からのスタイル"]]) {
    it(`タイルの欠けたサーバーでも、どこまで引いても消えない（${name}）`, async () => {
      await show(ASIA, { base: id });
      // 平面直角座標系は世界を 1 つだけ描くので、引いたときの陸が小さい
      const least = ({ pale: 0.9, T: 0.002 } as Record<string, number>)[id] ?? 0.004;
      // 混んだ PC ではタイルが出そろう前に写るので、出そろうまで待つ（消えたままなら落ちる）
      const seen = (when: string) => expect.poll(async () => {
        const s = (await look()).share;
        if (id === "pale") return s.red ?? 0;
        return (s.land ?? 0) + (s.sea ?? 0) > 0.95 ? s.land ?? 0 : 0;
      }, { message: when, timeout: 8_000, interval: 200 }).toBeGreaterThan(least);
      // 1 段ずつ引いて、どの縮尺でも陸（画像は一面）が見える
      await seen("はじめ");
      for (let i = 1; i <= 9; i++) {
        await wheel(1);
        await seen(`${i} 段引いたとき`);
      }
      // はじめから引いて開いたとき（寄ったときのタイルを覚えていない）
      await show(FAR, { base: id });
      await seen("はじめから引いて開いたとき");
    });
  }

  it("隣の世界でも、印を押せる・四角で囲んで選べる・地図の範囲でほかのパネルを絞れる", async () => {
    await page.evaluate((text) => {
      const A = (window as Any).__analysis;
      const spec = { name: "点", draw: "point", place: { kind: "lonlat", lon: "LON", lat: "LAT" }, place2: null, time: "", group: "", color: "", colorMode: "category", size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 1, visible: true, icon: { color: "#dc1e1e" } };
      A.dash.create([
        { id: "m", kind: "map", title: "地図", x: 0, y: 0, w: 12, h: 9, lang: "sql", text: 'SELECT * FROM "地点"', chart: null, map: [spec], number: null, body: "", script: "", pick: null, data: "地点", link: "filter", build: null, mapOpts: { popup: true, legend: false, base: "G" } },
        { id: "n", kind: "table", title: "件数", x: 0, y: 9, w: 12, h: 2, lang: "sql", text: 'SELECT COUNT(*) AS N FROM "地点"', chart: null, map: [], number: null, body: "", script: "", pick: null, data: "地点", link: "filter", build: null },
      ], [{ name: "地点", lang: "sql", text, key: "ID" }]);
    }, "SELECT 'a' AS ID, 139.7 AS LON, 35.6 AS LAT UNION ALL SELECT 'b', -118.2, 34.0");
    await page.waitForFunction(() => (window as Any).__analysis.dash.results.value.m?.state === "done", null, { timeout: 60_000 });
    await page.waitForTimeout(800);
    await wheelOut();
    for (let i = 0; i < 3; i++) await drag(-900);
    const at = await marks();
    expect(at.length).toBeGreaterThanOrEqual(3);
    const b = (await page.locator(MAP).boundingBox())!;
    const first = at.find((m) => m.x > 60 && m.x < b.width - 200)!;
    await page.mouse.move(b.x + first.x, b.y + first.y);
    await page.waitForTimeout(200);
    const tip = await page.evaluate((sel) => document.querySelector(sel)!.parentElement!.innerText, MAP);
    expect(tip).toMatch(/ID: [ab]/);
    const id = /ID: ([ab])/.exec(tip)![1];
    const picked = () => page.evaluate(() => (window as Any).__analysis.dash.selections.value.map((s: Any) => s.where).join("|") as string);
    await page.click("section[data-panel=m] button[aria-label=四角で選択]");
    await page.mouse.move(b.x + first.x - 25, b.y + first.y - 25);
    await page.mouse.down();
    await page.mouse.move(b.x + first.x + 25, b.y + first.y + 25, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    expect(await picked()).toContain(`'${id}'`);
    expect(await picked()).not.toContain(`'${id === "a" ? "b" : "a"}'`);
    await page.click("section[data-panel=m] button[aria-label=四角で選択]");
    // 地図の範囲で絞る: 何周か回した先の世界でも、日付変更線をまたいでも（地図は、いる世界の中で寄る）
    await page.evaluate(() => (window as Any).__analysis.dash.clearSelection());
    await page.click("section[data-panel=m] button[aria-label=表示範囲で絞り込む]");
    const within = async (box: number[]) => {
      await page.evaluate((box) => { (window as Any).__analysis.followExtent.value = { box, at: Date.now() }; }, box);
      await page.waitForTimeout(900);
      return page.evaluate(() => (window as Any).__analysis.dash.results.value.n.answer.rows[0][0]);
    };
    expect(await within([130, 30, 150, 40])).toBe(1);
    expect(await within([170, 30, 190, 40])).toBe(0);
    expect(await within([130, 10, 250, 50])).toBe(2);
    expect(await within([-125, 30, -110, 38])).toBe(1);
  });

  it("エラーなし", () => expect(errors).toEqual([]));
});
