// 作業データ（.sqlite）と分析ノート（.json）: 保存して開き直すと、サーバーに聞かずに続きから分析でき、ノートの問いを見せ方ごと実行し直せる。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

const PAGE = pathToFileURL(join(__dirname, "..", "..", "dist", "index.html")).href;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const queries: string[] = [];
const outside: string[] = [];
let workFile = "";
let noteFile = "";

type Win = { __analysis: { sql: Record<string, { value: any }>; map: Record<string, any>; notes: Record<string, any>; work: { value: any }; mapCtl: Record<string, any> } };
const idle = () => page.waitForFunction(() => !(window as unknown as Win).__analysis.sql.running.value, null, { timeout: 60_000 });
const SQL = "SELECT KIND, COUNT(*) AS N FROM TBL_NAMED_AREA GROUP BY KIND ORDER BY KIND";

async function run(sql: string) {
  await page.click("#viewSql");
  await page.fill(".editor textarea", sql);
  queries.length = 0;
  await page.click(".sqlBar button.primary");
  await page.waitForTimeout(100);
  await idle();
  return page.evaluate(() => {
    const s = (window as unknown as Win).__analysis.sql;
    const r = s.result.value;
    return { error: s.error.value as string, rows: (r?.rows ?? null) as unknown[][] | null, reads: (r?.reads ?? []) as [string, number, string][] };
  });
}
const toNamedArea = () => queries.filter((q) => q.includes("/Alerts/FeatureServer/3/query"));

beforeAll(async () => {
  browser = await chromium.launch({ args: ["--disable-web-security"] });
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    if (!/^(file|data|blob):|^http:\/\/127\.0\.0\.1:/.test(r.url())) outside.push(r.url());
    if (/\/(FeatureServer|MapServer)\/\d+\/query/.test(r.url())) queries.push(decodeURIComponent(`${r.url()}&${r.postData() ?? ""}`.replace(/\+/g, " ")));
  });
  await page.goto(PAGE);
  await page.setInputFiles("#configInput", inject("config"));
  await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
});
afterAll(async () => { await browser?.close(); });

describe("作業データ", () => {
  let before: unknown[][] = [];

  it("選んだ表をまるごと読んで .sqlite に保存する（はじめは、この画面で読んだ表が選ばれている）", async () => {
    const r = await run(SQL);
    expect(r.error).toBe("");
    before = r.rows!;
    await page.click(".sideBox[aria-label=作業データ] button:has-text('保存…')");
    await page.waitForSelector("dialog.modal");
    const checked = await page.$$eval("dialog.modal .pickList input:checked", (x) => x.map((i) => (i as HTMLInputElement).value));
    expect(checked).toEqual(["TBL_NAMED_AREA"]);
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("dialog.modal button.primary")]);
    workFile = (await dl.path())!;
    expect(readFileSync(workFile).subarray(0, 15).toString()).toBe("SQLite format 3");
    expect(await page.textContent(".sideBox[aria-label=作業データ]")).toMatch(/1 表 4 行/);
  });

  it("開いている間は、その表をサーバーに聞かずに作業データから読む", async () => {
    const r = await run(SQL);
    expect(r.rows).toEqual(before);
    expect(r.reads[0][2]).toContain("作業データから");
    expect(toNamedArea()).toEqual([]);
  });

  it("閉じるとサーバーから、開き直すとまた作業データから", async () => {
    await page.click(".sideBox[aria-label=作業データ] button:has-text('閉じる')");
    await page.click(".sqlBar button:has-text('最新を取得')");
    expect((await run(SQL)).rows).toEqual(before);
    expect(toNamedArea().length).toBeGreaterThan(0);
    await page.setInputFiles(".sideBox[aria-label=作業データ] input[type=file]", workFile);
    await page.waitForFunction(() => (window as unknown as Win).__analysis.work.value !== null);
    const r = await run(SQL);
    expect(r.rows).toEqual(before);
    expect(toNamedArea()).toEqual([]);
  });

  it("「最新にする」で作業データをサーバーから読み直す（編集の日時を言わないレイヤーはまるごと）", async () => {
    await page.click(".sqlBar button:has-text('最新を取得')");
    await page.waitForTimeout(100);
    await idle();
    expect(await page.textContent("#status")).toContain("TBL_NAMED_AREA はすべて 4 行");
    expect(toNamedArea().length).toBeGreaterThan(0);
    await page.click(".sideBox[aria-label=作業データ] button:has-text('閉じる')");
  });
});

describe("分析ノート", () => {
  it("問いと値をノートに足して保存する", async () => {
    const r = await run("-- 種類で絞る\nSELECT NAMED_AREA_ID, NAME, KIND, SHAPE FROM TBL_NAMED_AREA WHERE KIND = :kind");
    expect(r.error).toContain(":kind");
    await page.fill(".params input", "港");
    await page.press(".params input", "Enter");
    await page.waitForTimeout(100);
    await idle();
    await page.click(".resBar button:has-text('地図に追加')");
    await page.waitForSelector("#mapView:not(.hidden)");
    await page.selectOption(".layerEdit label:has-text('描き方') select", "point");
    await page.click(".mapBar button:has-text('ノートに追加')");
    await page.waitForSelector("dialog.modal");
    expect(await page.inputValue("dialog.modal input")).toBe("種類で絞る");
    await page.click("dialog.modal button.primary");
    await page.click("#viewSql");
    await run(SQL);
    await page.click(".resBar button:has-text('グラフ')");
    await page.click(".resBar button:has-text('ノートに追加')");
    await page.fill("dialog.modal input", "地域の種類");
    await page.click("dialog.modal button.primary");
    const note = await page.evaluate(() => (window as unknown as Win).__analysis.notes.note.value);
    expect(note.entries.map((e: { title: string; view: string }) => [e.title, e.view])).toEqual([["種類で絞る", "map"], ["地域の種類", "chart"]]);
    expect(note.entries[0].values).toEqual({ kind: "港" });
    expect(note.entries[0].map[0].draw).toBe("point");
    expect(note.entries[1].chart).toMatchObject({ x: "KIND", ys: ["N"] });
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click(".sideBox[aria-label=分析ノート] button:has-text('保存')")]);
    noteFile = (await dl.path())!;
    const saved = JSON.parse(readFileSync(noteFile, "utf8"));
    expect(saved.format).toBe("mikage-analysis-note");
    expect(JSON.stringify(saved)).not.toContain("横須賀"); // 行は入れない
  });

  it("開いて項目を押すと、値を入れて実行し、残した見せ方（地図・グラフ）で出す", async () => {
    await page.click(".sideBox[aria-label=分析ノート] button:has-text('閉じる')");
    await page.evaluate(() => { const m = (window as unknown as Win).__analysis.map; for (const l of [...m.layers.value]) m.removeLayer(l.id); (window as unknown as Win).__analysis.sql.values.value = {}; });
    await page.setInputFiles(".sideBox[aria-label=分析ノート] input[type=file]", noteFile);
    await page.waitForSelector(".sideBox .entries li");
    await page.click(".sideBox .entries li >> nth=0 >> button.link");
    await page.waitForSelector("#mapView:not(.hidden)", { timeout: 60_000 });
    const layers = await page.evaluate(() => (window as unknown as Win).__analysis.map.layers.value.map((l: { spec: { draw: string } }) => l.spec.draw));
    expect(layers).toEqual(["point"]);
    const n = await page.evaluate(() => (window as unknown as Win).__analysis.sql.result.value.rows.length);
    expect(Object.values(await page.evaluate(() => (window as unknown as Win).__analysis.mapCtl.counts()))).toEqual([n]);
    await page.click("#viewSql");
    await page.click(".sideBox .entries li >> nth=1 >> button.link");
    await idle();
    expect(await page.$(".chartPane .echart canvas")).not.toBeNull();
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.sql.resultTab.value)).toBe("chart");
  });

  it("ほかのファイルはノートとして開かない", async () => {
    await page.setInputFiles(".sideBox[aria-label=分析ノート] input[type=file]", workFile);
    // ファイルを読むのは非同期なので、出るまで待つ
    await page.waitForFunction(() => /分析ノートの読み込みに失敗/.test(document.getElementById("status")?.textContent ?? ""), null, { timeout: 10_000 });
    expect(await page.textContent("#status")).toContain("分析ノートの読み込みに失敗");
  });

  it("ページのエラーがなく、外へは何も読みに行かない", () => {
    expect(errors).toEqual([]);
    expect(outside).toEqual([]);
  });
});
