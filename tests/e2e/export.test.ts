// 書き出しとアイコン: ネットワーク図・結果のグラフ・分析の図・地図を PNG・PowerPoint・CSV に。アイコンを変えるとブラウザに残る。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";
import { chromium, type Browser, type Download, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { chartReady } from "./chart";

const PAGE = pathToFileURL(join(__dirname, "..", "..", "dist", "index.html")).href;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const outside: string[] = [];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Win = { __analysis: Record<string, Any> };
const idle = () => page.waitForFunction(() => document.getElementById("progress")!.classList.contains("hidden"), null, { timeout: 60_000 });
const sqlIdle = () => page.waitForFunction(() => !(window as unknown as Win).__analysis.sql.running.value, null, { timeout: 60_000 });
const anIdle = () => page.waitForFunction(() => !(window as unknown as Win).__analysis.an.running.value, null, { timeout: 120_000 });
const top = () => page.locator("dialog.modal[open]").last();

async function save(click: () => Promise<unknown>): Promise<{ name: string; bytes: Buffer }> {
  const [d] = await Promise.all([page.waitForEvent("download", { timeout: 20_000 }).catch(async (e) => { throw new Error(`${e.message}（表示: ${await page.textContent("#status")}）`); }), click()]) as [Download, unknown];
  return { name: d.suggestedFilename(), bytes: readFileSync((await d.path())!) };
}
const isPng = (b: Buffer) => b.subarray(1, 4).toString() === "PNG";
const bom = (b: Buffer) => b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf;
async function pptx(b: Buffer) {
  const zip = await JSZip.loadAsync(b);
  const names = Object.keys(zip.files);
  return { names, slide: await zip.file("ppt/slides/slide1.xml")!.async("string"), chart: names.some((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n)) ? await zip.file(names.find((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n))!)!.async("string") : "" };
}

async function run(sql: string): Promise<{ error: string; rows: number }> {
  await page.click("#viewSql");
  await page.fill(".editor textarea", sql);
  await page.click(".sqlBar button.primary");
  await page.waitForTimeout(100);
  await sqlIdle();
  return page.evaluate(() => { const s = (window as unknown as Win).__analysis.sql; return { error: s.error.value, rows: s.result.value?.rows.length ?? -1 }; });
}
async function analyse(patch: Any): Promise<string> {
  await page.evaluate((p) => (window as unknown as Win).__analysis.an.setParams(p), patch);
  await page.click(".anForm button.primary");
  await page.waitForTimeout(100);
  await anIdle();
  return page.evaluate(() => (window as unknown as Win).__analysis.an.error.value as string);
}
async function openConfig() {
  await page.setInputFiles("#configInput", inject("config"));
  await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
  await idle();
}
async function loadAll() {
  await page.click("#viewGraph");
  await page.click("#modeAll");
  await page.selectOption("#period", "0");
  await page.click("#btnLoadAll");
  await page.waitForTimeout(300);
  await idle();
}

// 20 か所に 15 行ずつ（船・車・機。船と車は 2 m、機は 55 m 離れる）。場所ごとに 2 日ずつずれた日
const SITES = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 299)
SELECT 'R' || i AS ID, CASE (i / 20) % 3 WHEN 0 THEN '船' WHEN 1 THEN '車' ELSE '機' END AS KIND,
  139.5 + ((i % 20) % 5) * 0.05 + (i / 60) * 0.001 + CASE (i / 20) % 3 WHEN 1 THEN 0.00002 ELSE 0 END AS LON,
  35.0 + ((i % 20) / 5) * 0.05 + CASE (i / 20) % 3 WHEN 2 THEN 0.0005 ELSE 0 END AS LAT,
  strftime('%Y-%m-%d %H:%M:%S', '2026-11-01 00:00:00', '+' || ((i % 20) * 2 + (i / 20) % 2) || ' days', '+' || (i % 7) || ' hours') AS AT, i AS N FROM n`;

beforeAll(async () => {
  browser = await chromium.launch({ args: ["--disable-web-security"] });
  page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => { if (!/^(file|data|blob):|^http:\/\/127\.0\.0\.1:/.test(r.url())) outside.push(r.url()); });
  await page.goto(PAGE);
  await openConfig();
});
afterAll(async () => { await browser?.close(); });

describe("ネットワーク図", () => {
  let kind = "";
  it("アイコン: 種類の形・色・絵を変えると凡例が変わり、このブラウザに残る", async () => {
    await loadAll();
    // 模擬サーバーのデータで図に出る種類（地域）
    kind = "共有の地域";
    await page.click("#btnIcons");
    await top().locator(`button[aria-label='${kind}のアイコンを変更']`).click();
    await top().locator("[aria-label=形] button[aria-label=星]").click();
    await top().locator("[aria-label=図柄] button[aria-label=船]").click();
    await top().locator("input.colorPick").fill("#7a3fc0");
    await top().locator("button.primary").click();
    await page.waitForTimeout(100);
    const stored = JSON.parse((await page.evaluate(() => localStorage.getItem("mikage.analysis.icons")))!);
    expect(Object.values(stored.kinds)).toContainEqual({ shape: "star", glyph: "ship", color: "#7a3fc0" });
    // 書き出したファイルにも入る
    const file = await save(() => top().locator("button:has-text('JSON で保存')").click());
    expect(file.name).toMatch(/\.json$/);
    expect(JSON.parse(file.bytes.toString("utf8"))).toMatchObject({ format: "mikage-analysis-icons", version: 1 });
    await top().locator("button:has-text('閉じる')").click();
    // 読み込み直しても残る
    await page.reload();
    await openConfig();
    await loadAll();
    const legend = await page.evaluate((k) => [...document.querySelectorAll("#legend .kindRow")].find((r) => r.querySelector("span")?.textContent === k)!.innerHTML, kind);
    expect(legend).toContain("#7a3fc0");
    expect(legend).toContain("polygon");
  });

  it("保存: PNG・PowerPoint（点と線を図形で）・点と線の一覧（CSV は BOM つき）", async () => {
    const png = await save(async () => { await page.click("#saveMenu"); await page.click("#btnPng"); });
    expect(isPng(png.bytes)).toBe(true);
    const ppt = await save(async () => { await page.click("#saveMenu"); await page.click("#btnPptx"); });
    const p = await pptx(ppt.bytes);
    expect(p.slide).toContain("データのつながり");
    expect(p.slide).toContain('prst="star5"');
    expect(p.slide).toContain("7A3FC0");
    const nodes = await save(async () => { await page.click("#saveMenu"); await page.click("#btnNodesCsv"); });
    expect(bom(nodes.bytes)).toBe(true);
    expect(nodes.bytes.toString("utf8").slice(1).split("\n")[0]).toContain("点の ID");
    const edges = await save(async () => { await page.click("#saveMenu"); await page.click("#btnEdgesCsv"); });
    expect(bom(edges.bytes)).toBe(true);
    expect(edges.bytes.toString("utf8")).toContain("関係");
  });
});

describe("結果のグラフ", () => {
  it("棒のグラフを PNG と PowerPoint のグラフで保存（値が入る）", async () => {
    expect(await run(`SELECT KIND, COUNT(*) AS N FROM (${SITES}) GROUP BY KIND ORDER BY N DESC, KIND`)).toMatchObject({ error: "", rows: 3 });
    await page.click(".resBar button:has-text('グラフ')");
    await chartReady(page, ".chartPane");
    const png = await save(() => page.click(".chartBar button:has-text('PNG で保存')"));
    expect(isPng(png.bytes)).toBe(true);
    expect(png.name).toMatch(/^N（KIND/);
    const ppt = await save(() => page.click(".chartBar button:has-text('PowerPoint で保存')"));
    const p = await pptx(ppt.bytes);
    expect(p.chart).toContain('<c:barDir val="bar"/>');
    for (const v of ["船", "車", "機", ">100<"]) expect(p.chart).toContain(v);
    expect(p.slide).toContain("N（KINDごと）");
    const csv = await save(() => page.click(".resBar button:has-text('CSV で保存')"));
    expect(bom(csv.bytes)).toBe(true);
  });
});

describe("地図", () => {
  it("値ごとの記号と色を選ぶと、地図と凡例に出て、ノートに残す決め方に入る", async () => {
    expect(await run(SITES)).toMatchObject({ error: "", rows: 300 });
    await page.click(".resBar button:has-text('地図に追加')");
    await page.waitForSelector("#mapView:not(.hidden)");
    await page.selectOption(".layerEdit label:has-text('色') select", "KIND");
    await page.click("button[aria-label='「船」の記号と色を変更']");
    await top().locator("[aria-label=形] button[aria-label=三角]").click();
    await top().locator("[aria-label=図柄] button[aria-label=船]").click();
    await top().locator("input.colorPick").fill("#c0392b");
    await top().locator("button.primary").click();
    await page.waitForTimeout(200);
    const spec = await page.evaluate(() => (window as unknown as Win).__analysis.map.layers.value[0].spec);
    expect(spec.icons).toEqual({ 船: { shape: "triangle", glyph: "ship", color: "#c0392b" } });
    const chip = await page.locator(".mlayer .legend .chip:has-text('船')").innerHTML();
    expect(chip).toContain("svg");
    expect(chip).toContain("#c0392b");
    // 層の記号（全部の点を四角に）
    await page.click("button[aria-label='結果 1の記号を変更']");
    await top().locator("[aria-label=形] button[aria-label=四角]").click();
    await top().locator("button.primary").click();
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.map.layers.value[0].spec.icon)).toEqual({ shape: "square" });
  });

  it("層の CSV（BOM つき）と、地図の PowerPoint（凡例つきの画像）", async () => {
    const csv = await save(() => page.click(".layerEdit button:has-text('CSV で保存')"));
    expect(bom(csv.bytes)).toBe(true);
    expect(csv.bytes.toString("utf8").split("\n")).toHaveLength(302);
    const ppt = await save(() => page.click(".mapBar button:has-text('PowerPoint で保存')"));
    const p = await pptx(ppt.bytes);
    expect(p.slide).toContain("地図");
    expect(p.names.some((n) => /^ppt\/media\/.+\.png$/.test(n))).toBe(true);
  });
});

describe("分析の図", () => {
  it("K 関数: PNG・PowerPoint のグラフ（観測と包絡線）・CSV", async () => {
    await page.click(".sideTabs button:has-text('分析')");
    await page.selectOption(".anForm label:has-text('分析') select", "k");
    await page.selectOption(".anForm label:has-text('種類の列') select", "KIND");
    expect(await analyse({ a: "船", b: "v:車", nsim: 19, rmax: 3000 })).toBe("");
    const png = await save(() => page.click(".anSave button:has-text('PNG で保存')"));
    expect(isPng(png.bytes)).toBe(true);
    const p = await pptx((await save(() => page.click(".anSave button:has-text('PowerPoint で保存')"))).bytes);
    expect(p.chart).toContain("<c:scatterChart>");
    expect(p.chart).toContain("包絡線の上");
    const csv = await save(() => page.click(".anSave button:has-text('CSV で保存')"));
    expect(bom(csv.bytes)).toBe(true);
  });

  it("ノックス検定: 表を PowerPoint の表に", async () => {
    expect(await analyse({ kind: "knox", dsList: "200, 2000", dtList: "1, 3", nsim: 19 })).toBe("");
    const p = await pptx((await save(() => page.click(".anSave button:has-text('PowerPoint で保存')"))).bytes);
    expect(p.slide).toContain("<a:tbl>");
    expect(p.slide).toContain("1 日以内");
    expect(isPng((await save(() => page.click(".anSave button:has-text('PNG で保存')"))).bytes)).toBe(true);
  });
});

describe("全体", () => {
  it("ページのエラーがなく、外のサイトを読まない", () => {
    expect(errors).toEqual([]);
    expect(outside).toEqual([]);
  });
});
