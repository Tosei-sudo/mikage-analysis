// ダッシュボードのパネル「3D マップ」: 標高（exportImage・LERC のタイル・MIKAGE 経由）の地面に背景地図を貼り、高度つきの線・面・点と
// 建物台帳の建物を立てる。設定の欄・選択の連動・はじめの見え方。標高は手元のサーバー heights.ts、背景地図は tiles.ts。
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Browser, type Page, chromium } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { PEAK, heightAt, startHeights } from "./heights";
import { COLORS, startTiles } from "./tiles";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
let browser: Browser;
let tiles: Server;
let heights: Awaited<ReturnType<typeof startHeights>>;
let tmp = "";
let baseMaps: Any[] = [];
const servers: ChildProcess[] = [];
const errors: string[] = [];
const PANEL = "section[data-panel=m]";
const MAP = `${PANEL} .panelMap3d`;
/** 山を南から見下ろす。 */
const VIEW = { lon: PEAK.lon, lat: PEAK.lat - 0.05, dist: 40_000, az: 0, el: 30 };

/** dem をその標高サービス（"" はなし）にした設定ファイルで、ページを開く。 */
async function open(dem: string): Promise<Page> {
  const config = join(tmp, `config-${servers.length}.jsonc`);
  const code = 'import json, sys\nfrom mikage.core.config import load_jsonc\nc = load_jsonc(open(sys.argv[1], encoding="utf-8-sig").read())\nc["baseMaps"] = json.loads(sys.argv[3])\nc["defaultBaseMap"] = "blue"\nc["dem"] = sys.argv[4] or None\njson.dump(c, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)';
  const r = spawnSync(PYTHON, ["-c", code, inject("config"), config, JSON.stringify(baseMaps), dem], { cwd: DIR, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  const server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", config], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  servers.push(server);
  const url = await new Promise<string>((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok(m[0]);
    });
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => (window as Any).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  return page;
}

const panel = (text: string, extra: Record<string, unknown> = {}) => ({
  id: "m", kind: "map3d", title: "立体", x: 0, y: 0, w: 7, h: 6, lang: "sql", text, chart: null, map: [], number: null, body: "", script: "", pick: null, data: "", link: "highlight", build: null,
  mapOpts: { popup: true, legend: false }, map3d: { view: VIEW }, ...extra,
});
const spec = (patch: Record<string, unknown>) => ({ name: "層", draw: "area", place: { kind: "wkt", col: "SHAPE" }, place2: null, time: "", group: "", color: "", colorMode: "category", size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 1, visible: true, icon: { color: "#ff00ff" }, ...patch });

/** 場面が落ち着く（タイル・標高・建物を読み終え、描き終わる）まで待つ。 */
async function settle(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const A = (window as Any).__analysis;
    const m = A.open3d.get("m");
    return Object.values(A.dash.results.value).every((r: Any) => r.state === "done") && m && m.state().frames > 1 && !m.state().busy;
  }, null, { timeout: 60_000, polling: 150 });
}
async function show(page: Page, panels: Any[], data: Any[] = []): Promise<void> {
  await page.evaluate(([panels, data]) => (window as Any).__analysis.dash.create(panels, data), [panels, data] as Any);
  // 前のダッシュボードの場面でなく、新しい場面ができてから
  await page.waitForTimeout(300);
  await settle(page);
}
const scene = <T>(page: Page, name: string, ...args: unknown[]): Promise<T> => page.evaluate(([name, args]) => (window as Any).__analysis.open3d.get("m")[name as string](...(args as unknown[])), [name, args] as Any) as Promise<T>;

/** 場面の画素を、色に近いものの数で（within: その px の範囲 [左, 上, 右, 下]）。 */
async function pixels(page: Page, color: readonly number[], near = 60, within?: number[]): Promise<number> {
  await page.mouse.move(2, 2);
  return page.evaluate(([color, near, within]: Any) => {
    const c = document.querySelector("section[data-panel=m] .map3dCanvas") as HTMLCanvasElement;
    const k = c.width / c.clientWidth;
    const t = document.createElement("canvas");
    [t.width, t.height] = [c.width, c.height];
    const g = t.getContext("2d")!;
    g.drawImage(c, 0, 0);
    const [x0, y0, x1, y1] = (within ?? [0, 0, c.clientWidth, c.clientHeight]).map((v: number) => Math.round(v * k));
    const d = g.getImageData(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.hypot(d[i] - color[0], d[i + 1] - color[1], d[i + 2] - color[2]) < near) n++;
    return n;
  }, [color, near, within] as Any);
}
/** 場面の点（経度・緯度・海抜）の画面の px を押す。 */
async function press(page: Page, lon: number, lat: number, z?: number): Promise<void> {
  const [x, y] = await scene<[number, number]>(page, "pixelOf", lon, lat, z);
  const b = (await page.locator(MAP).boundingBox())!;
  await page.mouse.click(b.x + x, b.y + y);
}

const MAGENTA = [255, 0, 255];
const LINE = `SELECT '機体 A' AS 名前, 'LINESTRING Z (${PEAK.lon - 0.12} ${PEAK.lat - 0.02} 4500, ${PEAK.lon + 0.12} ${PEAK.lat - 0.02} 4500)' AS SHAPE`;
const FIELD = `POLYGON ((${PEAK.lon - 0.05} ${PEAK.lat - 0.16}, ${PEAK.lon + 0.05} ${PEAK.lat - 0.16}, ${PEAK.lon + 0.05} ${PEAK.lat - 0.1}, ${PEAK.lon - 0.05} ${PEAK.lat - 0.1}, ${PEAK.lon - 0.05} ${PEAK.lat - 0.16}))`;

let page: Page;
beforeAll(async () => {
  const t = await startTiles();
  tiles = t.server;
  baseMaps = t.baseMaps;
  heights = await startHeights();
  tmp = mkdtempSync(join(tmpdir(), "mikage-analysis-map3d-"));
  browser = await chromium.launch();
  page = await open(heights.url("D"));
});
afterAll(async () => {
  await browser?.close();
  for (const s of servers) s.kill();
  tiles?.close();
  heights?.server.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => { errors.length = 0; });

describe("標高と背景地図", () => {
  it("設定ファイルの dem の標高（exportImage）が地面の起伏になり、背景地図が貼られる", async () => {
    await show(page, [panel(LINE)]);
    for (const [lon, lat] of [[PEAK.lon, PEAK.lat], [PEAK.lon + 0.05, PEAK.lat], [PEAK.lon, PEAK.lat - 0.3]]) expect(Math.abs((await scene<number>(page, "groundAt", lon, lat)) - heightAt(lon, lat))).toBeLessThan(120);
    expect(heights.asked.filter((p) => p.endsWith("/D/ImageServer/exportImage")).length).toBeGreaterThan(0);
    const all = await pixels(page, [0, 0, 0], 1000);
    expect((await pixels(page, COLORS.blue, 70)) / all).toBeGreaterThan(0.6);
    await expect(page.locator(`${PANEL} .mapCredit`).innerText()).resolves.toContain("標高: 手元の標高");
    // 高さの強調: 山の頂が画面の上へ
    const before = await scene<number[]>(page, "pixelOf", PEAK.lon, PEAK.lat);
    await page.getByRole("button", { name: "高さの強調・背景地図" }).click();
    await page.getByRole("menuitemradio", { name: "3 倍" }).click();
    await settle(page);
    const after = await page.evaluate(([lon, lat]) => (window as Any).__analysis.open3d.get("m").pixelOf(lon, lat), [PEAK.lon, PEAK.lat]) as number[];
    expect(after[1]).toBeLessThan(before[1] - 20);
    // 背景地図を変える
    await page.getByRole("button", { name: "高さの強調・背景地図" }).click();
    await page.getByRole("menuitemradio", { name: "赤", exact: true }).click();
    await page.waitForTimeout(300);
    await settle(page);
    expect((await pixels(page, COLORS.red, 70)) / all).toBeGreaterThan(0.5);
    expect(errors).toEqual([]);
  });

  it("緯度経度の区切りの VectorTileServer も、地面に貼れる", async () => {
    await show(page, [panel(LINE, { mapOpts: { popup: true, legend: false, base: "G" } })]);
    expect((await pixels(page, COLORS.land, 70)) / (await pixels(page, [0, 0, 0], 1000))).toBeGreaterThan(0.6);
  });

  it("キャッシュされた標高サービスは LERC のタイルで読む", async () => {
    const p = await open(heights.url("L"));
    await show(p, [panel(LINE)]);
    expect(Math.abs((await scene<number>(p, "groundAt", PEAK.lon, PEAK.lat)) - PEAK.height)).toBeLessThan(120);
    expect(heights.asked.some((x) => /\/L\/ImageServer\/tile\/\d+\/\d+\/\d+$/.test(x))).toBe(true);
    expect(heights.asked.some((x) => x.endsWith("/L/ImageServer/exportImage"))).toBe(false);
    await p.close();
  });

  it("ブラウザから直接読めない標高サービス（CORS なし）は、MIKAGE 経由で読む", async () => {
    const p = await open(heights.url("X"));
    await show(p, [panel(LINE)]);
    expect(Math.abs((await scene<number>(p, "groundAt", PEAK.lon, PEAK.lat)) - PEAK.height)).toBeLessThan(120);
    expect(await p.locator(`${PANEL} .demProblem`).count()).toBe(0);
    await p.close();
  });

  it("dem がなければ起伏のない地面（理由はメニューと設定の欄）", async () => {
    const p = await open("");
    await show(p, [panel(LINE)]);
    expect(await scene(p, "groundAt", PEAK.lon, PEAK.lat)).toBe(0);
    await p.getByRole("button", { name: "高さの強調・背景地図" }).click();
    await expect(p.getByText("標高なし（設定ファイルの dem が未設定）: 起伏のない地面").count()).resolves.toBe(1);
    await p.close();
  });
});

describe("地球儀", () => {
  const HOME = { lon: 138, lat: 20, dist: 18_000_000, az: 0, el: 90 };
  const POINTS = [["東京", 139.75, 35.68], ["シドニー", 151.2, -33.87], ["リオ", -43.2, -22.9]].map(([n, x, y]) => `SELECT '${n}' AS 名前, 'POINT (${x} ${y})' AS SHAPE`).join(" UNION ALL ");
  /** 場面の画素の色。 */
  const colorAt = (x: number, y: number) => page.evaluate(([x, y]) => {
    const c = document.querySelector("section[data-panel=m] .map3dCanvas") as HTMLCanvasElement;
    const k = c.width / c.clientWidth;
    const t = document.createElement("canvas");
    [t.width, t.height] = [c.width, c.height];
    const g = t.getContext("2d")!;
    g.drawImage(c, 0, 0);
    return [...g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
  }, [x, y]);
  const far = (a: number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  it("引くと丸い地球の全体。極に穴はなく、まわりは宇宙の色。裏側の記録は出さず、押しても選ばない", async () => {
    await show(page, [panel(POINTS, { map: [spec({ draw: "point", label: { text: "{名前}" } })], map3d: { flat: true, view: HOME }, mapOpts: { popup: true, legend: false, base: "blue" } })]);
    const b = (await page.locator(MAP).boundingBox())!;
    const mid = [b.width / 2, b.height / 2];
    expect(far(await colorAt(mid[0], mid[1]), COLORS.blue)).toBeLessThan(40);
    for (const [x, y] of [[4, b.height - 40], [b.width - 4, b.height - 40]]) expect(far(await colorAt(x, y), [13, 24, 40])).toBeLessThan(25);
    expect((await scene<Any>(page, "state")).labels.sort()).toEqual(["シドニー", "東京"]);
    // 裏側の記録の所（球の上では、地球の手前の海）
    const back = await scene<[number, number]>(page, "pixelOf", -43.2, -22.9);
    expect(far(await colorAt(...back), COLORS.blue)).toBeLessThan(60);
    await page.mouse.click(b.x + back[0], b.y + back[1]);
    await page.waitForTimeout(300);
    expect(await page.locator(`${PANEL} .mapPopup`).count()).toBe(0);
    await press(page, 151.2, -33.87);
    await page.locator(`${PANEL} .mapPopup`).waitFor();
    expect(await page.locator(`${PANEL} .mapPopup`).innerText()).toContain("シドニー");
    // 北極・南極の真上から
    for (const lat of [85, -85]) {
      await page.evaluate((v) => (window as Any).__analysis.open3d.get("m").place(v), { ...HOME, lat });
      await settle(page);
      const [x, y] = await scene<[number, number]>(page, "pixelOf", 0, lat > 0 ? 89.9 : -89.9);
      expect(far(await colorAt(x, y), COLORS.blue)).toBeLessThan(40);
    }
    expect(errors).toEqual([]);
  });

  it("つかんだ所が、ドラッグで指について来る（北は上のまま）。ホイールは指した所へ寄る", async () => {
    const b = (await page.locator(MAP).boundingBox())!;
    /** 画面の点の下の経度・緯度。 */
    const under = (x: number, y: number) => page.evaluate(([x, y]) => (window as Any).__analysis.open3d.get("m").lonLatAt(x, y) as [number, number], [x, y]);
    const [from, to] = [[b.width * 0.45, b.height * 0.45], [b.width * 0.55, b.height * 0.56]];
    for (const v of [HOME, { lon: 138, lat: 60, dist: 4e6, az: 60, el: 50 }, { lon: 179.5, lat: -40, dist: 9e5, az: 200, el: 35 }, { lon: 139.7, lat: 35.6, dist: 5000, az: 30, el: 60 }]) {
      await page.evaluate((v) => (window as Any).__analysis.open3d.get("m").place(v), v);
      const held = await under(from[0], from[1]);
      await page.mouse.move(b.x + from[0], b.y + from[1]);
      await page.mouse.down();
      await page.mouse.move(b.x + to[0], b.y + to[1], { steps: 5 });
      await page.mouse.up();
      const moved = await under(to[0], to[1]);
      // 画面の 1 px ほどまで
      const near = (v.dist / 1e6) * 0.02 + 1e-5;
      expect(Math.abs(moved[0] - held[0])).toBeLessThan(near);
      expect(Math.abs(moved[1] - held[1])).toBeLessThan(near);
      await page.waitForTimeout(300);
      const seen = await scene<Any>(page, "view");
      expect(seen.az).toBeCloseTo(v.az, 0);
      await page.mouse.wheel(0, -200);
      await page.waitForTimeout(300);
      expect((await scene<Any>(page, "view")).dist).toBeLessThan(seen.dist * 0.8);
      const zoomed = await under(to[0], to[1]);
      expect(Math.abs(zoomed[0] - held[0])).toBeLessThan(near);
      expect(Math.abs(zoomed[1] - held[1])).toBeLessThan(near);
    }
    expect(errors).toEqual([]);
  });

  it("高さのある記録は、地球のまわりに浮く。大陸ほどの広い面も、地球に沿って途切れない", async () => {
    // 赤道の上空 600 km の面: まん中だけでなく、端と間も
    const wide = "SELECT 'POLYGON ((108 -30, 168 -30, 168 30, 108 30, 108 -30))' AS SHAPE, 600000 AS 高度";
    const view = { lon: 138, lat: 0, dist: 18_000_000, az: 0, el: 90 };
    await show(page, [panel(wide, { map: [spec({ height: { from: "column", col: "高度", base: "sea", fade: 1 } })], map3d: { flat: true, view }, mapOpts: { popup: true, legend: false, base: "blue" } })]);
    for (const [lon, lat] of [[138, 1], [112, -26], [165, 27], [120, 15], [150, -20]]) {
      const [x, y] = await scene<[number, number]>(page, "pixelOf", lon, lat, 600_000);
      expect(far(await colorAt(x, y), MAGENTA), `${lon},${lat}`).toBeLessThan(90);
    }
    await press(page, 120, 15, 600_000);
    await page.locator(`${PANEL} .mapPopup`).waitFor();
    // 決めた見え方がなければ、広く散らばった記録は地球の全体が入る所から
    await show(page, [panel(POINTS, { map: [spec({ draw: "point" })], map3d: { flat: true } })]);
    const v = await scene<Any>(page, "view");
    expect(v.el).toBe(90);
    expect(v.dist).toBeGreaterThan(12_000_000);
    expect(errors).toEqual([]);
  });

  it("寄る・引くをくり返しても、読み込みが終わる（同じタイルを読み続けない）", async () => {
    await show(page, [panel(LINE)]);
    for (const v of [{ ...VIEW, dist: 2_500_000, el: 50 }, { ...VIEW, dist: 60_000, az: 20, el: 15 }, { ...VIEW, dist: 14_000, az: 200, el: 20 }]) {
      await page.evaluate((v) => (window as Any).__analysis.open3d.get("m").place(v, true), v);
      await settle(page);
    }
    const frames = (await scene<Any>(page, "state")).frames;
    await page.waitForTimeout(1500);
    expect((await scene<Any>(page, "state")).frames).toBeLessThanOrEqual(frames + 2);
  });
});

describe("高度を持ったベクター", () => {
  it("線は、形の Z の高さに。地面まで下ろす幕・縦線・下ろさないを選べる", async () => {
    const drawn = async (drop?: string) => {
      await show(page, [panel(LINE, { map: [spec({ ...(drop ? { height: { from: "z", base: "sea", drop, fade: 1 } } : { height: { from: "z", base: "sea", fade: 1 } }) })] })]);
      return pixels(page, MAGENTA, 90);
    };
    const [none, posts, wall] = [await drawn("none"), await drawn("posts"), await drawn()];
    expect(none).toBeGreaterThan(300);
    expect(posts).toBeGreaterThan(none);
    expect(wall).toBeGreaterThan(posts * 5);
    // 線の高さ: 海抜 4,500 m の所を押すと、その記録
    await press(page, PEAK.lon + 0.03, PEAK.lat - 0.02, 4500);
    const popup = page.locator(`${PANEL} .mapPopup`);
    await popup.waitFor();
    expect(await popup.innerText()).toContain("機体 A");
  });

  it("面は、下限〜上限の列で立体に。高さのない面は地面に貼る", async () => {
    const draw = async (height?: Record<string, unknown>) => {
      await show(page, [panel(`SELECT '${FIELD}' AS SHAPE, 1000 AS 下限, 5000 AS 上限`, { map: [spec(height ? { height } : {})], mapOpts: { popup: true, legend: false, base: "blue" } })]);
      // 面の北の縁の、海抜 5,000 m の少し下（立体のときだけ色が付く）
      const [x, y] = await scene<[number, number]>(page, "pixelOf", PEAK.lon, PEAK.lat - 0.1, 5000);
      return pixels(page, COLORS.blue, 60, [x - 4, y + 3, x + 4, y + 11]);
    };
    expect(await draw()).toBeGreaterThan(30);
    expect(await draw({ from: "column", col: "下限", top: "上限", base: "sea", fade: 1 })).toBeLessThan(5);
  });

  it("編集の「高さ」で決めると、描き方が自動のままでもその層に残る。2D の地図には欄なし", async () => {
    await show(page, [panel(`SELECT '${FIELD}' AS SHAPE, 1000 AS 下限, 5000 AS 上限高度`)]);
    await page.evaluate(() => { const x = (window as Any).__analysis.dash; x.editing.value = true; x.editorPanel.value = x.layout.value.panels[0]; });
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "試しに実行" }).click();
    await dialog.getByLabel("高さの元").selectOption({ label: "列の値" });
    await dialog.getByLabel("高さの列").selectOption({ label: "下限: 下限" });
    await dialog.getByLabel("上限の列").selectOption({ label: "上限: 上限高度" });
    await dialog.getByLabel("高さの基準").selectOption({ label: "地面から" });
    await dialog.getByLabel("高さの補正（m）").fill("-37");
    await dialog.getByLabel("地面まで下ろす").selectOption({ label: "地面まで: 立体" });
    await dialog.getByLabel("建物を立体で表示（建物台帳）").check();
    await dialog.getByLabel("高さの強調").selectOption({ label: "高さの強調: 2 倍" });
    if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, "map3d-editor.png") });
    await page.click("#panelApply");
    const got = await page.evaluate(() => (window as Any).__analysis.dash.layout.value.panels[0]);
    expect(got.map).toHaveLength(1);
    expect(got.map[0]).toMatchObject({ draw: "area", height: { from: "column", col: "下限", top: "上限高度", base: "ground", add: -37, drop: "wall" } });
    expect(got.map3d).toMatchObject({ buildings: true, up: 2, view: VIEW });
    await settle(page);
    // 2D の地図に変えると、高さの欄は出ない
    await page.evaluate(() => { const x = (window as Any).__analysis.dash; x.editorPanel.value = { ...x.layout.value.panels[0], kind: "map" }; });
    await dialog.getByRole("button", { name: "試しに実行" }).click();
    await dialog.getByLabel("描き方").waitFor();
    expect(await dialog.getByLabel("高さの元").count()).toBe(0);
    await dialog.getByRole("button", { name: "やめる" }).click();
    expect(errors).toEqual([]);
  });
});

describe("パネルの操作", () => {
  it("「パネルを追加」に「3D マップ」。建物台帳があれば、はじめから建物つき", async () => {
    await page.evaluate(() => { const d = (window as Any).__analysis.dash; d.create([], []); d.editing.value = true; });
    await page.getByRole("button", { name: "パネルを追加" }).click();
    await page.getByRole("menuitem", { name: "3D マップ", exact: true }).click();
    await page.getByRole("dialog").waitFor();
    expect(await page.evaluate(() => (window as Any).__analysis.dash.editorPanel.value.map3d)).toEqual({ buildings: true });
    await page.getByRole("dialog").getByRole("button", { name: "やめる" }).click();
  });

  it("ほかのパネルで選ぶと印が付いて寄り、押すとほかのパネルを絞り込む", async () => {
    const pts = [["A", -0.06], ["B", 0], ["C", 0.06]].map(([n, d]) => `SELECT '${n}' AS 名前, 'POINT Z (${PEAK.lon + Number(d)} ${PEAK.lat - 0.12} 3000)' AS SHAPE`).join(" UNION ALL ");
    await show(page, [
      { ...panel('SELECT * FROM "機体"'), data: "機体", map: [spec({ draw: "point" })], mapOpts: { popup: true, legend: false, follow: true } },
      { ...panel('SELECT 名前 FROM "機体"'), id: "t", kind: "table", title: "表", x: 7, w: 5, data: "機体", link: "filter", map3d: undefined, mapOpts: undefined },
    ], [{ name: "機体", lang: "sql", text: pts, key: "名前" }]);
    // 編集をやめると上の欄が 1 段になり、地図の高さが変わる（変わる前の位置を押さないように、次の描画まで待つ）
    const tall = async () => (await page.locator(MAP).boundingBox())!.height;
    const low = await tall();
    await page.evaluate(() => { (window as Any).__analysis.dash.editing.value = false; });
    await expect.poll(tall).toBeGreaterThan(low);
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    await settle(page);
    const rows = page.locator("section[data-panel=t] tbody tr");
    expect(await rows.count()).toBe(3);
    await press(page, PEAK.lon + 0.06, PEAK.lat - 0.12, 3000);
    await expect.poll(() => rows.count(), { timeout: 10_000 }).toBe(1);
    expect(await rows.first().innerText()).toContain("C");
    // 何もない所を押すと外れる
    await press(page, PEAK.lon - 0.03, PEAK.lat - 0.15);
    await expect.poll(() => rows.count(), { timeout: 10_000 }).toBe(3);
    const was = await scene<Any>(page, "view");
    await rows.nth(0).click();
    await page.waitForTimeout(300);
    await settle(page);
    const now = await scene<Any>(page, "view");
    expect(now.dist).toBeLessThan(was.dist / 2);
    expect(now.lon).toBeCloseTo(PEAK.lon - 0.06, 2);
  });

  it("ドラッグで移動・右ドラッグで回転・北を上に・全体に戻す。編集中は、今の見え方をはじめの見え方に", async () => {
    await show(page, [panel(LINE)]);
    await page.evaluate(() => { (window as Any).__analysis.dash.editing.value = true; });
    const b = (await page.locator(MAP).boundingBox())!;
    const [cx, cy] = [b.x + b.width / 2, b.y + b.height * 0.7];
    const drag = async (button: "left" | "right") => {
      await page.mouse.move(cx, cy);
      await page.mouse.down({ button });
      await page.mouse.move(cx + 90, cy + 20, { steps: 4 });
      await page.mouse.up({ button });
      await page.waitForTimeout(300);
      await settle(page);
    };
    await drag("left");
    const moved = await scene<Any>(page, "view");
    expect(moved.lon).toBeLessThan(VIEW.lon - 0.01);
    expect(moved.az).toBeCloseTo(0, 0);
    await drag("right");
    const turned = await scene<Any>(page, "view");
    expect(Math.min(turned.az, 360 - turned.az)).toBeGreaterThan(5);
    await page.getByRole("button", { name: "高さの強調・背景地図" }).click();
    await page.getByRole("menuitem", { name: "今の見え方を「はじめの見え方」に" }).click();
    const kept = await page.evaluate(() => (window as Any).__analysis.dash.layout.value.panels[0].map3d.view);
    expect(kept.az).toBeCloseTo(turned.az, 0);
    await page.locator(PANEL).getByRole("button", { name: "北を上に" }).click();
    expect((await scene<Any>(page, "view")).az % 360).toBeCloseTo(0, 0);
    await page.locator(PANEL).getByRole("button", { name: "全体に戻す" }).click();
    expect((await scene<Any>(page, "view")).az).toBeCloseTo(turned.az, 0);
    expect(errors).toEqual([]);
  });

  it("建物台帳の建物を立てる。押すと建物の窓、BUILDING_ID の記録があればその記録", async () => {
    const view = { lon: 139.755, lat: 35.295, dist: 300, az: 0, el: 40 };
    await show(page, [panel("SELECT 'BLD-0001' AS BUILDING_ID, '点検' AS 予定, 'POINT (139.7560 35.2950)' AS SHAPE", { map: [spec({ draw: "point" })], map3d: { view, buildings: true } })]);
    expect((await scene<Any>(page, "state")).buildings).toBe(3);
    // 記録のない建物
    await press(page, 139.755385 + 0.0003, 35.295, 6);
    const popup = page.locator(`${PANEL} .mapPopup`);
    await popup.waitFor();
    expect(await popup.innerText()).toContain("BLD-0002");
    // 記録のある建物
    await press(page, 139.755, 35.295, 8);
    await expect.poll(() => popup.innerText(), { timeout: 10_000 }).toContain("点検");
    // 建物を消す
    await page.locator(PANEL).getByRole("button", { name: "建物", exact: true }).click();
    await settle(page);
    expect((await scene<Any>(page, "state")).buildings).toBe(0);
    expect(errors).toEqual([]);
  });

  it("色分けした記録とつないだ建物は、立体も同じ色。選ぶとほかの建物の色が薄くなる", async () => {
    const view = { lon: 139.7553, lat: 35.295, dist: 250, az: 0, el: 40 };
    const houses = "SELECT 'BLD-0001' AS BUILDING_ID, '使用中' AS 状態, 'POINT (139.7560 35.2954)' AS SHAPE UNION ALL SELECT 'BLD-0002', '建設中', 'POINT (139.7562 35.2954)'";
    await show(page, [panel(houses, { map: [spec({ draw: "point", color: "状態", icons: { 使用中: { color: "#ff0000" }, 建設中: { color: "#00ff00" } }, icon: undefined })], map3d: { view, buildings: true } })]);
    // 建物の屋根の色（押した所のまわりの画素の平均）
    const roof = (lon: number, z: number) => page.evaluate(([lon, z]) => {
      const [x, y] = (window as Any).__analysis.open3d.get("m").pixelOf(lon, 35.295, z);
      const c = document.querySelector("section[data-panel=m] .map3dCanvas") as HTMLCanvasElement;
      const k = c.width / c.clientWidth;
      const t = document.createElement("canvas");
      [t.width, t.height] = [c.width, c.height];
      const g = t.getContext("2d")!;
      g.drawImage(c, 0, 0);
      return [...g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
    }, [lon, z]);
    const [red, green] = [await roof(139.755, 10), await roof(139.75555, 12)];
    expect(red[0] - Math.max(red[1], red[2])).toBeGreaterThan(60);
    expect(green[1] - Math.max(green[0], green[2])).toBeGreaterThan(60);
    await page.evaluate(() => (window as Any).__analysis.open3d.get("m").select("m", new Set([0])));
    await settle(page);
    const [kept, faded] = [await roof(139.755, 10), await roof(139.75555, 12)];
    expect(kept[0] - kept[1]).toBeGreaterThan(60);
    expect(faded[1] - faded[0]).toBeLessThan(green[1] - green[0] - 30);
    expect(errors).toEqual([]);
  });

  it("三角形の多い建物（LOD3）も、まわりの建物も、細部まで立てる", async () => {
    const url = await page.evaluate(() => (window as Any).__analysis.sql.tables.value.find((t: Any) => t.kind === "TBL_BUILDING_3D").url as string);
    // 細かい段の並んだ塔（三角形 n 枚。z は海抜）
    const tower = (lon: number, n: number) => ({ parts: [{ type: "esriPatchTypeTriangles", coords: Array.from({ length: n }, (_, i) => {
      const [x, y, z] = [lon + (i % 100) * 2e-7, 35.295 + (Math.floor(i / 100) % 20) * 1e-6, Math.floor(i / 2000)];
      return [[x, y, z], [x + 2e-7, y, z], [x, y, z + 1]];
    }).flat() }] });
    const row = (id: string, geometry: unknown) => ({ attributes: { BUILDING_ID: id, LOD: 3, BASE_ELEVATION: 0, SOURCE: "試し" }, geometry });
    await page.route((u) => u.href.startsWith(`${url}/query`), (r) => r.fulfill({ json: { features: [row("BLD-0002", tower(139.7555, 50_000)), row("BLD-0003", tower(139.756, 9000))] } }));
    const view = { lon: 139.7555, lat: 35.295, dist: 300, az: 0, el: 40 };
    try {
      await show(page, [panel("SELECT 'BLD-0001' AS BUILDING_ID, 'POINT (139.7560 35.2950)' AS SHAPE", { map: [spec({ draw: "point" })], map3d: { view, buildings: true } })]);
      expect(await page.locator(`${PANEL} .buildingNote`).count()).toBe(0);
      expect((await scene<Any>(page, "state")).triangles).toBeGreaterThan(59_000);
    } finally {
      await page.unrouteAll();
    }
    expect(errors).toEqual([]);
  });

  it("ヒートマップは非対応の注記。格子は地面に貼る", async () => {
    const pts = `SELECT 'POINT (${PEAK.lon} ${PEAK.lat - 0.13})' AS SHAPE UNION ALL SELECT 'POINT (${PEAK.lon + 0.01} ${PEAK.lat - 0.13})'`;
    await show(page, [panel(pts, { map: [spec({ draw: "heat" })] })]);
    expect(await page.locator(`${PANEL} .layerNote`).innerText()).toContain("ヒートマップは 3D マップでは非対応");
    await show(page, [panel(pts, { map: [spec({ draw: "grid", cell: 5 })] })]);
    expect(await page.locator(`${PANEL} .layerNote`).count()).toBe(0);
    const [x, y] = await scene<[number, number]>(page, "pixelOf", PEAK.lon, PEAK.lat - 0.13);
    expect(await pixels(page, COLORS.blue, 40, [x - 6, y - 3, x + 6, y + 3])).toBeLessThan(20);
  });
});
