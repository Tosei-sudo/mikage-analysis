// 地図・3D マップの日照域（2026-12-27）: 編集の窓で重ねる・太陽高度の下限・ページの時刻で昼と夜が変わる・連動を外す・
// 押しても反応しない（下の記録はそのまま押せる）・3D マップ・SQL の SUN_ELEVATION。時刻が動いても ArcGIS には聞かない。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { sunLine } from "../../src/orbit/daylight";
import { sunElevation } from "../../src/orbit/earth";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
/** ArcGIS で記録を読んだ数。 */
let asked = 0;

function start(): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok(m[0]);
    });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const DAY = 86_400_000;
const jst = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 16);
/** 明日の日本時間 h 時（昼 12 時・夜 0 時）。 */
const tomorrow = (h: number) => Date.parse(`${jst(Date.now() + DAY).slice(0, 10)}T${String(h).padStart(2, "0")}:00:00+09:00`);
/** 明日の東京湾の日の入り（分まで）と、そのとき昼夜の境目がある、東京湾のすぐ近くの点（記録を 1 つ置く）。 */
const DUSK = Array.from({ length: 480 }, (_x, i) => tomorrow(12) + i * 60_000).find((ms) => sunElevation([139.7, 35.3], ms) <= 0)!;
const PLACE = sunLine(DUSK, 0, 7200).sort((a, b) => Math.hypot(a[0] - 139.7, a[1] - 35.3) - Math.hypot(b[0] - 139.7, b[1] - 35.3))[0];
const heightAt = (ms: number) => sunElevation(PLACE, ms);

const box = (id: string) => page.locator(`section[data-panel=${id}]`);
const settled = () => page.waitForFunction(() => {
  const r = Object.values((window as Any).__analysis.dash.results.value) as { state: string }[];
  return r.length > 0 && r.every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
const panelOf = (id: string) => page.evaluate((x) => (window as Any).__analysis.dash.layout.peek().panels.find((p: Any) => p.id === x), id) as Promise<Any>;
const valueOf = (id: string) => page.evaluate((x) => Number((window as Any).__analysis.dash.results.value[x]?.answer?.rows[0]?.[0]), id);
const setTime = (ms: number) => page.locator("input[aria-label='ページの時刻の日時']").fill(jst(ms));

/** 2D の地図の、左下寄り（記録・ボタン・凡例のない所）に塗ってある濃さ（0〜255。背景地図なし）。 */
const shade = () => page.evaluate(() => {
  let most = 0;
  for (const c of document.querySelectorAll<HTMLCanvasElement>("section[data-panel=map] .ol-layers canvas")) {
    if (!c.width || !c.height) continue;
    const t = document.createElement("canvas");
    [t.width, t.height] = [c.width, c.height];
    const g = t.getContext("2d")!;
    g.drawImage(c, 0, 0);
    most = Math.max(most, g.getImageData(Math.round(c.width * 0.7), Math.round(c.height * 0.8), 1, 1).data[3]);
  }
  return most;
});
/** 2D の地図が、その時刻の塗り方（昼は透明・低い太陽は薄く・夜は濃く）になるのを待つ（塗るのは分ごとなので、前の分の塗り方でもよい）。 */
const shaded = (ms: number) => expect.poll(async () => {
  const a = await shade();
  const kind = a === 0 ? "昼" : a > 70 ? "夜" : "低い太陽";
  return [ms - 60_000, ms].some((t) => kind === (heightAt(t) >= 10 ? "昼" : heightAt(t) < 0 ? "夜" : "低い太陽"));
}, { timeout: 15_000 }).toBe(true);

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, timezoneId: "Asia/Tokyo" });
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
    if (/\/query\b/.test(r.url()) || /\bmikage\/esri\b/.test(r.url())) asked++;
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as Any).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.waitForSelector("#dashNew");
  await page.evaluate(([lon, lat]) => {
    const A = (window as Any).__analysis;
    const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, build: null, data: "", link: "highlight", text: "" };
    const spec = { name: "点", draw: "point", place: { kind: "wkt", col: "SHAPE" }, place2: null, time: "", group: "", color: "", colorMode: "category", size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 1, visible: true };
    const text = `SELECT '東京湾' AS 名前, 'POINT (${lon} ${lat})' AS SHAPE FROM TBL_SATELLITE LIMIT 1`;
    A.dash.create([
      { ...base, id: "map", kind: "map", title: "地図", x: 0, y: 0, w: 6, h: 7, text, map: [spec], mapOpts: { popup: true, legend: true } },
      { ...base, id: "globe", kind: "map3d", title: "地球", x: 6, y: 0, w: 6, h: 7, text, map: [spec], mapOpts: { popup: true, legend: true, sun: 10 }, map3d: { flat: true, view: { lon, lat, dist: 2e7, az: 0, el: 90 } } },
      { ...base, id: "now", kind: "table", title: "今の太陽高度", x: 0, y: 7, w: 6, h: 3, text: `SELECT SUN_ELEVATION(${lon}, ${lat}) AS 太陽高度, COUNT(*) AS N FROM TBL_SATELLITE` },
      { ...base, id: "then", kind: "table", title: "ある時刻の太陽高度", x: 6, y: 7, w: 6, h: 3, text: `SELECT SUN_ELEVATION('POINT (${lon} ${lat})', '2026-12-28 12:00:00') AS 太陽高度, COUNT(*) AS N FROM TBL_SATELLITE` },
    ]);
    A.dash.setClockBar(true);
  }, PLACE);
  await settled();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("日照域", () => {
  it("編集の窓で重ねる（はじめは太陽高度 10° 以上）。凡例は塗り分けの 3 つ。下限を変えると凡例も", async () => {
    expect(await shade()).toBe(0);
    expect(await box("map").locator(".mapLegend").innerText()).not.toContain("日照域");
    await page.evaluate(() => { const x = (window as Any).__analysis.dash; x.editing.value = true; x.editorPanel.value = x.layout.value.panels.find((p: Any) => p.id === "map"); });
    const dialog = page.getByRole("dialog");
    expect(await dialog.getByLabel("日照域の太陽高度の下限（度）").count()).toBe(0);
    await dialog.getByText("日照域を重ねる").click();
    expect(await dialog.getByLabel("日照域の太陽高度の下限（度）").inputValue()).toBe("10");
    await page.click("#panelApply");
    await settled();
    expect((await panelOf("map")).mapOpts).toMatchObject({ popup: true, legend: true, sun: 10 });
    expect((await box("map").locator(".mapLegend").innerText()).split("\n").filter(Boolean).slice(0, 4)).toEqual(["日照域", "日照域（太陽高度 10° 以上）", "太陽高度 0〜10°", "夜（太陽高度 0° 未満）"]);
    await page.evaluate(() => { const x = (window as Any).__analysis.dash; x.editorPanel.value = x.layout.value.panels.find((p: Any) => p.id === "map"); });
    await dialog.getByLabel("日照域の太陽高度の下限（度）").fill("0");
    await dialog.getByLabel("日照域の太陽高度の下限（度）").press("Tab");
    await page.click("#panelApply");
    await expect.poll(() => box("map").locator(".mapLegend").innerText()).not.toContain("太陽高度 0〜");
    expect((await panelOf("map")).mapOpts.sun).toBe(0);
    await page.evaluate(() => { const x = (window as Any).__analysis.dash; const p = x.layout.value.panels.find((q: Any) => q.id === "map"); x.putPanel({ ...p, mapOpts: { ...p.mapOpts, sun: 10 } }); x.editing.value = false; });
    await settled();
  });

  it("ページの時刻で昼と夜が変わる。SQL の SUN_ELEVATION も（日時を書いたものはそのまま）。サーバーには聞かない", async () => {
    const [noon, midnight] = [tomorrow(12), tomorrow(0)];
    await setTime(noon);
    await shaded(noon);
    await expect.poll(() => valueOf("now")).toBeCloseTo(heightAt(noon), 1);
    const n = asked;
    await setTime(midnight);
    await shaded(midnight);
    await expect.poll(() => valueOf("now")).toBeCloseTo(heightAt(midnight), 1);
    expect(await valueOf("then")).toBeCloseTo(heightAt(Date.parse("2026-12-28T12:00:00+09:00")), 1);
    expect(await box("map").locator(".clockMark").innerText()).toBe(jst(midnight).slice(5).replace("T", " "));
    expect(await box("then").locator(".clockMark").count()).toBe(0);
    await page.waitForTimeout(600);
    expect(asked).toBe(n);
  });

  it("押しても・かざしても日照域は反応しない。記録はそのまま押せる", async () => {
    const b = (await box("map").locator(".ol-viewport").boundingBox())!;
    await page.mouse.click(b.x + b.width * 0.7, b.y + b.height * 0.8);
    await page.waitForTimeout(300);
    expect(await page.locator(".mapPopup").count()).toBe(0);
    // 昼夜の境目が記録の真上を通る時刻
    await setTime(DUSK);
    await expect.poll(async () => Math.abs(await valueOf("now"))).toBeLessThan(0.05);
    const tip = box("map").getByText(/^(線|名前): /);
    // 記録の 100 px 上を端から端まで（境目の線をまたぐ）。押せる所では指の形になる
    await page.evaluate(() => {
      const map = document.querySelector<HTMLElement>("section[data-panel=map] .panelMap")!;
      const w = window as Any;
      w.__fingers = 0;
      new MutationObserver(() => { if (map.style.cursor === "pointer") w.__fingers++; }).observe(map, { attributes: true, attributeFilter: ["style"] });
    });
    const fingers = () => page.evaluate(() => (window as Any).__fingers as number);
    for (let x = 60; x < b.width - 20; x += 6) {
      await page.mouse.move(b.x + x, b.y + b.height / 2 - 100);
      await page.waitForTimeout(30);
    }
    expect(await fingers()).toBe(0);
    // 記録の上（全体の表示は、ボタンの分だけ下に寄る）
    for (let dy = 0; dy < 30 && !(await tip.count()); dy += 3) {
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + dy);
      await page.waitForTimeout(60);
    }
    expect(await tip.innerText()).toBe("名前: 東京湾");
    expect(await fingers()).toBeGreaterThan(0);
    await page.mouse.down();
    await page.mouse.up();
    await page.locator(".mapPopup").waitFor();
    expect(await page.locator(".mapPopup").innerText()).toMatch(/名前\s+東京湾/);
    await page.locator(".mapPopup button").first().click();
  });

  it("3D マップにも塗りと凡例。夜は暗く、押しても反応しない", async () => {
    expect(await box("globe").locator(".mapLegend").innerText()).toContain("夜（太陽高度 0° 未満）");
    /** 地球の、記録から少し離れた所の明るさ（0〜255）。 */
    const light = () => page.evaluate(() => {
      const c = document.querySelector("section[data-panel=globe] .map3dCanvas") as HTMLCanvasElement;
      const t = document.createElement("canvas");
      [t.width, t.height] = [c.width, c.height];
      const g = t.getContext("2d")!;
      g.drawImage(c, 0, 0);
      const d = g.getImageData(Math.round(c.width / 2), Math.round(c.height * 0.44), 1, 1).data;
      return (d[0] + d[1] + d[2]) / 3;
    });
    const quiet = () => page.waitForFunction(() => { const m = (window as Any).__analysis.open3d.get("globe"); return m && m.state().frames > 1 && !m.state().busy; }, null, { timeout: 30_000 });
    await setTime(tomorrow(12));
    await quiet();
    await page.waitForTimeout(500);
    const day = await light();
    await setTime(tomorrow(0));
    await expect.poll(light, { timeout: 15_000 }).toBeLessThan(day - 40);
    const b = (await box("globe").locator(".map3dCanvas").boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height * 0.44);
    await page.waitForTimeout(300);
    expect(await page.locator(".mapPopup").count()).toBe(0);
  });

  it("連動を外すと、ページの時刻を動かしても実際の今のまま", async () => {
    await box("map").locator("button[aria-haspopup=menu]").first().click();
    await page.getByRole("menuitemcheckbox", { name: "ページの時刻に連動" }).click();
    await page.locator("[role=menu]").waitFor({ state: "detached" });
    expect((await panelOf("map")).clock).toBe(false);
    expect(await box("map").locator(".clockMark").count()).toBe(0);
    for (const h of [0, 12]) {
      await setTime(tomorrow(h));
      await shaded(Date.now());
    }
    await box("map").locator("button[aria-haspopup=menu]").first().click();
    await page.getByRole("menuitemcheckbox", { name: "ページの時刻に連動" }).click();
    expect((await panelOf("map")).clock).toBeUndefined();
    await shaded(tomorrow(12));
  });

  it("書き込みなし・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
