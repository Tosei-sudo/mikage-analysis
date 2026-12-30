// 天気アイコン: SQL の関数 CLOUD_COVER（地点の雲量）・CLOUD_ICON（段の文字）。「パネルを追加」の表と地図、「設定…」の段・絵・自分の画像、
// リスト・詳細・文字のパネル、「SQL」の画面、テンプレート「天気ボード」。雲量の予報は模擬の NOAA GFS（noaa.ts）: 日本時間の日ごとに 10・40・70・95 % を順に、
// 西半球は 0 %。
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { HOUR, type Noaa, mockNoaa } from "./noaa";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
let browser: Browser;
let page: Page;
let server: ChildProcess;
let noaa: Noaa;
const errors: string[] = [];
const writes: string[] = [];

/** 日本時間の日の番号。 */
const dayOf = (ms: number) => Math.floor((ms + 9 * HOUR) / (24 * HOUR));
const COVER = [10, 40, 70, 95];
const coverOn = (day: number) => COVER[day % 4];
const EMOJI: Record<number, string> = { 10: "☀️", 40: "🌤️", 70: "⛅", 95: "☁️" };
const today = dayOf(Date.now());
const week = Array.from({ length: 7 }, (_, n) => today + n);
const dateText = (day: number) => new Date(day * 24 * HOUR).toISOString().slice(0, 10);

const panels = () => page.evaluate(() => (window as Any).__analysis.dash.layout.value.panels.map((p: Any) => [p.id, p.kind, p.title]) as [string, string, string][]);
const idOf = async (title: string) => (await panels()).find((p) => p[2] === title)![0];
const settled = () => page.waitForFunction(() => {
  const r = Object.values((window as Any).__analysis.dash.results.value) as Any[];
  return r.length > 0 && r.every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
const rowsOf = (id: string) => page.evaluate((x) => (window as Any).__analysis.dash.results.value[x].answer.rows as unknown[][], id);
const put = (p: Record<string, unknown>) => page.evaluate((patch) => (window as Any).__analysis.dash.putPanel({
  title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, build: null, data: "", link: "filter", ...patch,
}), p);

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
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.location().url.includes("noaa-gfs")) errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  noaa = await mockNoaa(page, (time, cell) => (cell % 1440 >= 720 ? 0 : coverOn(dayOf(time))), (time) => dayOf(time) % 4);
  await page.goto(url);
  await page.waitForFunction(() => (window as Any).__analysis?.S.cfg, null, { timeout: 60_000 });
  // 模擬の設定ファイルは雲量予報なし（false）: 既定のサービス（NOAA の GFS）に
  await page.evaluate(() => { (window as Any).__analysis.S.cfg.raw.cloudForecast = { url: "https://api.open-meteo.com/v1/forecast", label: "Open-Meteo" }; });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

const pics = (id: string) => page.locator(`section[data-panel="${id}"] img.skyPic`);

describe("天気アイコン", () => {
  it("「パネルを追加」の表: 関心地域ごとに今日から 7 日。日中の 3 時刻だけを 1 度ずつ読む", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addSky");
    await page.click("#addSkyTable");
    await expect.poll(async () => (await panels()).length).toBe(1);
    const id = await idOf("関心地域の天気");
    await settled();
    const rows = await rowsOf(id);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.slice(1, 8)).toEqual(week.map((d) => EMOJI[coverOn(d)]));
    const read = noaa.asked.filter((x) => !x.index).map((x) => x.run + x.hour * HOUR);
    expect([...read].sort()).toEqual(week.flatMap((d) => [9, 12, 15].map((h) => d * 24 * HOUR + (h - 9) * HOUR)).sort());
    expect(await pics(id).count()).toBe(0);
  });

  it("「パネルを追加」の地図: 今日のアイコンを関心地域の位置に、凡例は段で。予報は読み直さない", async () => {
    const before = noaa.asked.length;
    await page.click("#dashAddPanel");
    await page.click("#addSky");
    await page.click("#addSkyMap");
    await expect.poll(async () => (await panels()).length).toBe(2);
    const id = await idOf("関心地域の天気（今日）");
    await settled();
    const map = page.locator(`section[data-panel="${id}"]`);
    await map.locator(".mapLegend .skyKey").waitFor({ timeout: 20_000 });
    expect(await map.locator(".mapLegend").innerText()).toMatch(/雲量/);
    expect((await rowsOf(id))[0].slice(1, 3)).toEqual([coverOn(today), EMOJI[coverOn(today)]]);
    expect(noaa.asked.length).toBe(before);
  });

  it("経度・緯度と日時・日付。予報のない日時・場所なしは NULL", async () => {
    await put({ id: "fn", kind: "table", title: "関数", x: 0, y: 40, w: 8, h: 4, text: `SELECT CLOUD_COVER(139.7, 35.3, '${dateText(today + 1)}') AS "日", CLOUD_COVER(139.7, 35.3, '${dateText(today + 2)} 21:00') AS "時刻",
      CLOUD_COVER(-120, 35, '${dateText(today + 1)}') AS "西", CLOUD_COVER(139.7, 35.3, '${dateText(today + 40)}') AS "先", CLOUD_COVER(NULL, 35.3) AS "場所なし", CLOUD_ICON(NULL) AS "なし", CLOUD_COVER(139.7, 35.3) AS "今"` });
    await settled();
    // 「今」は、いちばん近い正時の予報（23 時半を過ぎたら、翌日の 0 時）
    expect((await rowsOf("fn"))[0]).toEqual([coverOn(today + 1), coverOn(today + 2), 0, null, null, null, coverOn(dayOf(Date.now() + HOUR / 2))]);
  });

  it("「SQL」の画面でも、読んでから答える", async () => {
    const day = today + 9;
    const got = await page.evaluate(async (d) => {
      const r = await (window as Any).__analysis.sql.query("sql", `SELECT CLOUD_COVER(135.5, 34.7, '${d}') AS c, CLOUD_ICON(CLOUD_COVER(135.5, 34.7, '${d}')) AS i`, {});
      return r.rows;
    }, dateText(day));
    expect(got).toEqual([[coverOn(day), EMOJI[coverOn(day)]]]);
  });

  it("「設定…」の「天気アイコン」: 段を同梱の絵・自分の画像・別の文字に。表・リスト・詳細・文字・地図で絵に、答えは文字のまま", async () => {
    const at = `'${dateText(today)}'`;
    const row = `SELECT 1 AS "番号", '横須賀' AS "地名", CLOUD_ICON(CLOUD_COVER(139.7, 35.3, ${at})) AS "天気"`;
    await put({ id: "lst", kind: "list", title: "一覧", x: 0, y: 44, w: 3, h: 4, text: row, list: { line: "{地名} {天気}", sub: "今日は {天気}", search: false } });
    await put({ id: "det", kind: "details", title: "詳細", x: 3, y: 44, w: 3, h: 4, text: row });
    await put({ id: "txt", kind: "text", title: "文", x: 6, y: 44, w: 3, h: 4, text: row, body: "# 今日は {天気}\n- {地名}: {天気}" });
    await settled();
    await page.click("button:has-text('設定…')");
    await page.click("#dashSky");
    const dialog = page.locator(".skyDialog");
    expect(await dialog.locator(".skyStep").count()).toBe(4);
    await dialog.locator(".skySet", { hasText: "天気の絵" }).click();
    expect(await dialog.locator(".skyArt[aria-pressed=true]").count()).toBe(4);
    // 1 段目（〜20 %）に自分の画像、3 段目は 75 % まで
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64");
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), dialog.locator(".skyStep").nth(0).locator(".skyImage").click()]);
    await chooser.setFiles({ name: "sun.png", mimeType: "image/png", buffer: png });
    await dialog.locator(".skyStep").nth(0).locator(".skyImage[aria-pressed=true]").waitFor();
    // 区切りが前の段より小さい間は決められない
    const third = dialog.locator(".skyStep").nth(2).getByLabel("雲量の上限（%）");
    await third.fill("30");
    await third.blur();
    expect(await dialog.locator(".skyStep").nth(2).innerText()).toContain("前の段より大きい値で指定");
    expect(await dialog.locator("#skyApply").isDisabled()).toBe(true);
    await third.fill("75");
    await third.blur();
    await dialog.locator(".skyStep").nth(3).getByLabel("文字").fill("くもり");
    await dialog.locator("#skyApply").click();
    await page.click("[role=dialog] button:has-text('反映')");
    await settled();
    const sky = await page.evaluate(() => (window as Any).__analysis.dash.layout.value.sky as { to: number; text: string; art?: string; image?: string }[]);
    expect(sky.map((s) => [s.to, s.text, s.art ?? ""])).toEqual([[20, "☀️", ""], [50, "🌤️", "sunCloud"], [75, "⛅", "cloudSun"], [100, "くもり", "cloud"]]);
    expect(sky[0].image).toMatch(/^data:image\/png;base64,/);
    const text = (day: number) => (coverOn(day) === 95 ? "くもり" : EMOJI[coverOn(day)]);
    const table = await idOf("関心地域の天気");
    const rows = await rowsOf(table);
    expect(rows[0].slice(1, 8)).toEqual(week.map(text));
    await expect.poll(() => pics(table).count()).toBe(rows.length * 7);
    expect(await pics(table).evaluateAll((list) => list.slice(0, 7).map((x) => x.getAttribute("alt")))).toEqual(week.map(text));
    expect(await pics("lst").count()).toBe(2);
    expect(await pics("det").count()).toBe(1);
    expect(await pics("txt").count()).toBe(2);
    const map = page.locator(`section[data-panel="${await idOf("関心地域の天気（今日）")}"]`);
    expect(await map.locator(".mapLegend .skyKey img").getAttribute("alt")).toBe(text(today));
    // CSV は文字
    const [download] = await Promise.all([page.waitForEvent("download"), (async () => {
      await page.locator(`section[data-panel="${table}"]`).getByRole("button", { name: /^パネル「.*」の操作$/ }).click();
      await page.getByRole("menuitem", { name: "CSV で保存" }).click();
    })()]);
    expect(readFileSync((await download.path())!, "utf8")).toContain(week.map(text).join(","));
  });

  it("元に戻すと、段も答えも元どおり", async () => {
    await page.getByRole("button", { name: "元に戻す" }).click();
    await settled();
    const table = await idOf("関心地域の天気");
    await expect.poll(() => pics(table).count()).toBe(0);
    expect((await rowsOf(table))[0].slice(1, 8)).toEqual(week.map((d) => EMOJI[coverOn(d)]));
    expect(await page.evaluate(() => (window as Any).__analysis.dash.layout.value.sky ?? null)).toBeNull();
  });

  it("テンプレート「天気ボード」: 天気の絵で並び、行を押すと地図は寄らずにほかの表・グラフがその地域に", async () => {
    await page.evaluate(() => (window as Any).__analysis.dash.close(true));
    await page.click("#dashTemplates");
    await page.click(".dashTemplate[data-template=weather]");
    await page.waitForSelector("section[data-panel=t4]", { timeout: 60_000 });
    await settled();
    const errorsOf = await page.evaluate(() => Object.values((window as Any).__analysis.dash.results.value).map((r: Any) => r.error).filter(Boolean));
    expect(errorsOf).toEqual([]);
    expect(await page.evaluate(() => { const l = (window as Any).__analysis.dash.layout.value; return [l.refresh, l.sky.length]; })).toEqual([30, 4]);
    const rows = await rowsOf("t4");
    expect(rows.length).toBeGreaterThan(1);
    for (const r of rows) expect(r.slice(1, 8)).toEqual(week.map((d) => `${EMOJI[coverOn(d)]} ${coverOn(d)}%`));
    await expect.poll(() => pics("t4").count()).toBe(rows.length * 7);
    // 絵の分も列の幅に入る（数字が切れない）
    expect(await page.locator("section[data-panel=t4] tbody td, section[data-panel=t7] tbody td").evaluateAll((list) => list.filter((x) => x.scrollWidth > x.clientWidth).map((x) => x.textContent))).toEqual([]);
    // 雲の動きは同じ地図に、今日の天気のアイコンは凡例にも
    await page.waitForSelector("section[data-panel=t3] .cloudTime[data-drawn='1']", { timeout: 60_000 });
    await page.locator("section[data-panel=t2] .mapLegend .skyKey").waitFor({ timeout: 20_000 });
    const clear = week.find((d) => coverOn(d) === 10)!;
    const day = new Date(clear * 24 * HOUR);
    expect((await rowsOf("t7"))[0][1]).toBe(`${day.getUTCMonth() + 1}/${day.getUTCDate()}（${"日月火水木金土"[day.getUTCDay()]}） ☀️ 10%`);
    // 地図を引いておき、縮尺の線の文字で、押しても寄らないことを見る
    const scale = () => page.locator("section[data-panel=t2] .ol-scale-line").innerText();
    for (let i = 0; i < 4; i++) {
      await page.locator("section[data-panel=t2] .ol-zoom-out").click();
      await page.waitForTimeout(400);
    }
    const before = await scale();
    expect(before).toMatch(/\d+ km/);
    await page.locator("section[data-panel=t4] tbody tr", { hasText: String(rows[0][0]) }).first().click();
    await expect.poll(async () => (await rowsOf("t7")).length).toBe(1);
    expect((await rowsOf("t4")).length).toBe(rows.length);
    await page.waitForTimeout(800);
    expect(await scale()).toBe(before);
    await page.getByText("今日・明日（3 時間ごと）").first().click();
    await expect.poll(async () => (await rowsOf("t5"))[0]?.[1]).toBe(`${EMOJI[coverOn(today)]} ${coverOn(today)}%`);
  });

  it("予報に届かなければ理由を出し、値は NULL", async () => {
    noaa.up = false;
    await page.evaluate(() => window.dispatchEvent(new Event("mikage:config")));
    await put({ id: "off", kind: "table", title: "届かない", x: 0, y: 48, w: 4, h: 3, text: `SELECT CLOUD_COVER(139.7, 35.3, '${dateText(today)}') AS "雲量"` });
    await settled();
    expect(await rowsOf("off")).toEqual([[null]]);
    await page.getByText(/雲量の予報の取得に失敗/).first().waitFor({ timeout: 10_000 });
  });

  it("書き込みなし・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
