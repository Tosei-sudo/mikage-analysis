// ダッシュボードの地図の「表示範囲で絞り込む」: 位置のあるデータは見えている範囲の記録だけ、位置のないデータはつなぐ列の先で、
// 位置もつなぐ列もないデータはそのまま。範囲に記録がなければ 0 件（全件に戻らない）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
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

const base = { lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, link: "filter", build: null };
const count = (id: string, data: string, y: number, more: object = {}) => ({ ...base, id, kind: "table", title: data, x: 6, y, w: 6, h: 2, data, text: `SELECT COUNT(*) AS N FROM "${data}"`, ...more });
const map = (id: string, data: string, x: number, y: number, mapOpts: object = {}) =>
  ({ ...base, id, kind: "map", title: `${data}の地図`, x, y, w: 6, h: 5, data, text: `SELECT * FROM "${data}"`, mapOpts: { popup: true, legend: false, ...mapOpts } });
const def = (name: string, text: string) => ({ name, lang: "sql", text, key: "ID", time: "-" });
// 観測: 東京湾に 30 件・大阪湾に 10 件。範囲: 面 2 つ。評価: 位置なし（観測とつなぐ）。天気: 位置もつなぐ列もなし
const DATA = [
  def("観測", `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40)
SELECT i AS ID, CASE WHEN i <= 30 THEN 139.7 + i * 0.005 ELSE 135.2 + i * 0.002 END AS LON, CASE WHEN i <= 30 THEN 35.4 + i * 0.003 ELSE 34.5 + i * 0.002 END AS LAT FROM n`),
  def("範囲", `SELECT 1 AS ID, 'POLYGON ((139 35, 140.5 35, 140.5 36, 139 36, 139 35))' AS SHAPE UNION ALL SELECT 2, 'POLYGON ((135 34, 135.5 34, 135.5 35, 135 35, 135 34))'`),
  def("評価", "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40) SELECT i AS ID, 'メモ' || i AS NOTE FROM n WHERE i % 2 = 0"),
  def("天気", "SELECT 1 AS ID, '晴れ' AS SKY UNION ALL SELECT 2, '雨'"),
];
const LINKS = [{ from: "評価", fromColumn: "ID", to: "観測", toColumn: "ID" }];

const n = (id: string) => page.evaluate((id) => (window as Any).__analysis.dash.results.value[id]?.answer?.rows[0]?.[0], id);
const counts = async () => [await n("obs"), await n("area"), await n("note"), await n("sky")];
const button = (id: string) => page.locator(`section[data-panel=${id}] [aria-label="表示範囲で絞り込む"]`);

/** 地図を範囲 [西, 南, 東, 北] に寄せる（表示の部品「MIKAGE と連動」と同じ口で）。 */
async function look(box: [number, number, number, number]): Promise<void> {
  await page.evaluate((box) => { (window as Any).__analysis.followExtent.value = { box, at: Date.now() }; }, box);
  await page.waitForTimeout(900);
}

async function show(panels: object[]): Promise<void> {
  await page.evaluate(([p, d, l]) => (window as Any).__analysis.dash.create(p, d, l), [panels, DATA, LINKS] as Any);
  await page.waitForFunction((k) => { const r = Object.values((window as Any).__analysis.dash.results.value) as Any[]; return r.length === k && r.every((x) => x.state === "done"); }, panels.length, { timeout: 60_000 });
  await page.waitForTimeout(900);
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
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

const TOKYO: [number, number, number, number] = [139.6, 35.3, 139.95, 35.6];
const SEA: [number, number, number, number] = [150, 20, 151, 21];

describe("表示範囲で絞り込む", () => {
  it("押すと、位置のあるデータは範囲の記録だけ、位置のないデータはつなぐ列の先で、つながらないデータはそのまま", async () => {
    await show([map("m", "観測", 0, 0), count("obs", "観測", 0), count("area", "範囲", 2), count("note", "評価", 4), count("sky", "天気", 6)]);
    expect(await counts()).toEqual([40, 2, 20, 2]);
    await button("m").click();
    await look(TOKYO);
    expect(await counts()).toEqual([30, 1, 15, 2]);
    expect(await button("m").getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator(".aoiChip").innerText()).toContain("地図の範囲");
    // 範囲を決めている地図の記録は絞らない（動かした先も見える）
    expect(await page.evaluate(() => (window as Any).__analysis.dash.results.value.m.answer.rows.length)).toBe(40);
  });

  it("範囲に記録がなければ 0 件（全件に戻らない）。戻せばまた絞る", async () => {
    await look(SEA);
    expect(await counts()).toEqual([0, 0, 0, 2]);
    expect(await button("m").getAttribute("aria-pressed")).toBe("true");
    await look(TOKYO);
    expect(await counts()).toEqual([30, 1, 15, 2]);
  });

  it("手で動かしても絞り直す。ほかのパネルの選択とも重なる", async () => {
    const at = (await page.locator("section[data-panel=m] .panelMap").boundingBox())!;
    await page.mouse.move(at.x + at.width * 0.5, at.y + at.height * 0.5);
    for (let i = 0; i < 3; i++) {
      await page.mouse.wheel(0, -300);
      await page.waitForTimeout(300);
    }
    await page.waitForTimeout(700);
    const some = await n("obs");
    expect(some).toBeGreaterThan(0);
    expect(some).toBeLessThan(30);
    await look(TOKYO);
    await page.evaluate(() => {
      const d = (window as Any).__analysis.dash;
      d.selectExactly(d.layout.value.panels.find((p: Any) => p.id === "note"), "ID", ["2", "4", "38"].map(Number));
    });
    // 評価で 2・4・38 を選ぶ → 観測は 3 件のうち範囲の中の 2 件
    expect(await n("obs")).toBe(2);
  });

  it("× で範囲だけ、Esc で選択も範囲も外れる", async () => {
    await page.click(".aoiChip button");
    expect(await n("obs")).toBe(3);
    expect(await button("m").getAttribute("aria-pressed")).toBe("false");
    await button("m").click();
    await page.waitForTimeout(400);
    expect(await n("obs")).toBe(2);
    await page.keyboard.press("Escape");
    expect(await counts()).toEqual([40, 2, 20, 2]);
    expect(await page.locator(".aoiChip").count()).toBe(0);
  });

  it("パソコンの明暗が変わっても、見ている範囲と絞り込みはそのまま", async () => {
    await button("m").click();
    await look(TOKYO);
    // 手で寄せた所（follow の範囲とは違う）で明暗を変える
    const at = (await page.locator("section[data-panel=m] .panelMap").boundingBox())!;
    await page.mouse.move(at.x + at.width * 0.5, at.y + at.height * 0.5);
    for (let i = 0; i < 3; i++) {
      await page.mouse.wheel(0, -300);
      await page.waitForTimeout(300);
    }
    await page.waitForTimeout(700);
    const seen = await counts();
    expect(seen[0]).toBeGreaterThan(0);
    expect(seen[0]).toBeLessThan(30);
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(900);
      expect(await counts()).toEqual(seen);
      expect(await button("m").getAttribute("aria-pressed")).toBe("true");
    }
    await page.keyboard.press("Escape");
  });

  it("「連動しない」のパネルは絞らない。地図が 2 枚なら、後から押した 1 枚の範囲で", async () => {
    await show([map("m", "観測", 0, 0), map("w", "範囲", 0, 5), count("obs", "観測", 0), count("area", "範囲", 2, { link: "none" }), count("note", "評価", 4), count("sky", "天気", 6)]);
    await button("m").click();
    await look(SEA);
    expect(await counts()).toEqual([0, 2, 0, 2]);
    await button("w").click();
    await page.waitForTimeout(400);
    expect(await button("m").getAttribute("aria-pressed")).toBe("false");
    expect(await page.locator(".aoiChip").innerText()).toContain("範囲の地図");
    await look(TOKYO);
    expect(await n("obs")).toBe(30);
  });

  it("「はじめから表示範囲で絞り込む」の地図は、開いたときから絞る。地図を消すと外れる", async () => {
    await show([map("m", "観測", 0, 0, { extent: true }), count("obs", "観測", 0), count("area", "範囲", 2), count("note", "評価", 4), count("sky", "天気", 6)]);
    expect(await button("m").getAttribute("aria-pressed")).toBe("true");
    // はじめは記録がすべて入る範囲
    expect(await counts()).toEqual([40, 2, 20, 2]);
    await look(TOKYO);
    expect(await counts()).toEqual([30, 1, 15, 2]);
    await page.evaluate(() => (window as Any).__analysis.dash.removePanel("m"));
    expect(await counts()).toEqual([40, 2, 20, 2]);
    expect(errors).toEqual([]);
  });
});
