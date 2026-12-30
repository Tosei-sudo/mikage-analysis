// AOI を抽出条件に: 簡易集計・SQL の IN_AOI（関心地域・地図で描いた形・:名前）と、ダッシュボードの条件「地域」の「位置」。
// ArcGIS へは、AOI のまわりだけを聞く（query の geometry）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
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
/** ArcGIS への問い（観測記録のレイヤー）。 */
let asks: URLSearchParams[] = [];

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
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (/Observations\/FeatureServer\/0\/query/.test(r.url())) asks.push(new URLSearchParams(r.postData() ?? new URL(r.url()).search));
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as Any).__analysis?.S.cfg, null, { timeout: 60_000 });
  await page.evaluate(() => (window as Any).__analysis.map.chooseBaseMap("", false));
});
beforeEach(() => { asks = []; });
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

const sql = <T,>(run: (s: Any, x: Any) => T, x: unknown = null) => page.evaluate(([f, x]) => new Function("s", "x", `return (${f})(s, x)`)((window as Any).__analysis.sql, x), [String(run), x] as Any) as Promise<T>;
const query = (text: string) => sql(async (s, x) => (await s.query("sql", x, {}, { force: true })).rows, text) as unknown as Promise<unknown[][]>;
/** 実行して、答えの行。 */
async function run(): Promise<unknown[][]> {
  await sql((s) => { s.result.value = null; });
  await page.getByRole("button", { name: "実行", exact: true }).click();
  await page.waitForFunction(() => { const s = (window as Any).__analysis.sql; return !s.running.value && (s.result.value || s.error.value); });
  expect(await sql((s) => s.error.value)).toBe("");
  return sql((s) => s.result.value.rows);
}
const check = (name: string) => page.locator(".aoiList").getByRole("checkbox", { name, exact: true });
/** 地図で四角を描く（地図の真ん中から、まわりの割合で）。 */
async function drawBox(half = 0.2): Promise<void> {
  await page.waitForSelector(".aoiMapBox canvas");
  await page.getByRole("radio", { name: "四角" }).click();
  await page.waitForTimeout(400);
  const b = (await page.locator(".aoiMapBox").boundingBox())!;
  await page.mouse.click(b.x + b.width * (0.5 - half), b.y + b.height * (0.5 - half));
  await page.waitForTimeout(350);
  await page.mouse.click(b.x + b.width * (0.5 + half), b.y + b.height * (0.5 + half));
  await page.waitForTimeout(350);
}
/** 全件を読んで、形で確かめた数（IN_AOI と同じ答えになるはずのもの）。 */
const inArea = async (ids: string[]) => {
  const areas = (await query("SELECT NAMED_AREA_ID, SHAPE FROM TBL_NAMED_AREA")).filter((r) => ids.includes(String(r[0]))).map((r) => r[1]);
  return Number((await query(`SELECT COUNT(*) FROM TBL_OBSERVATION WHERE ${areas.map((w) => `ST_INTERSECTS(SHAPE, '${w}') = 1`).join(" OR ")}`))[0][0]);
};

describe("SQL の IN_AOI", () => {
  it("簡易集計: 関心地域を選ぶと IN_AOI の条件になり、ArcGIS へはそのまわりだけを聞く", async () => {
    await toView(page, "#viewSql");
    await page.getByRole("radio", { name: "簡易集計" }).click();
    await page.locator(".builder select").first().selectOption("TBL_OBSERVATION");
    await page.click(".aoiRow .aoiPick");
    await check("横須賀港").click();
    // 下の地域は、上を選ぶと含まれる
    expect(await check("長浦港").isChecked()).toBe(true);
    expect(await check("長浦港").isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    expect(await page.locator(".aoiRow .aoiItem").innerText()).toContain("横須賀港");
    expect(await sql((s) => s.sql.value)).toContain("WHERE IN_AOI(t0.SHAPE, '横須賀港')");
    asks = [];
    const rows = await run();
    expect(asks.length).toBeGreaterThan(0);
    for (const q of asks) {
      expect(q.get("geometryType")).toBe("esriGeometryPolygon");
      expect(q.get("where")).not.toContain("MIKAGE_AOI");
    }
    expect(rows[0][0]).toBe(await inArea(["NA-000101", "NA-000102", "NA-000103"]));
    expect(Number(rows[0][0])).toBeGreaterThan(0);
  });

  it("名前・よみがなで探し、個人の関心地点とまわりの km でも", async () => {
    await page.click(".aoiRow .aoiPick");
    await page.getByPlaceholder("名前・別名・管理番号で検索").fill("岸壁");
    await check("サンプルの岸壁").click();
    expect(await check("横須賀港").count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "横須賀港を外す" }).click();
    await page.getByLabel("AOI の周り（km）").fill("0.5");
    const near = await run();
    await page.getByLabel("AOI の周り（km）").fill("500");
    const all = await run();
    expect(await sql((s) => s.sql.value)).toContain("IN_AOI(t0.SHAPE, '個人:サンプルの岸壁', 500)");
    expect(Number(all[0][0])).toBeGreaterThan(Number(near[0][0]));
    await page.getByRole("button", { name: "サンプルの岸壁を外す" }).click();
    await page.getByLabel("AOI の周り（km）").fill("");
    expect(await sql((s) => s.sql.value)).not.toContain("IN_AOI");
  });

  it("SQL: 地図で描いた形を条件に足し、もとの OR の条件とは「どちらも」に。書いてあるものは直せる", async () => {
    await page.getByRole("radio", { name: "SQL", exact: true }).click();
    await sql((s) => { s.sql.value = "SELECT OBJECTID FROM TBL_OBSERVATION WHERE OBJECTID > 0 OR KIND = 'x' ORDER BY 1"; });
    await page.click(".aoiInsert");
    await check("横須賀港").click();
    await page.getByRole("button", { name: "地図で描く" }).click();
    await drawBox();
    await page.getByRole("button", { name: "描いた形を使う" }).click();
    // 描き終えると、選ぶ窓に戻る。関心地域は外して、描いた形だけに
    expect(await page.locator(".aoiList .aoiItem").count()).toBe(2);
    await page.getByRole("button", { name: "横須賀港を外す" }).click();
    await page.getByRole("button", { name: "条件（WHERE）に追加" }).click();
    const text = await sql((s) => s.sql.value) as string;
    expect(text).toMatch(/WHERE IN_AOI\(SHAPE, 'POLYGON\(\([^']+\)\)'\)\n {2}AND \(OBJECTID > 0 OR KIND = 'x'\)\nORDER BY 1$/);
    asks = [];
    const rows = await run();
    expect(asks.every((q) => q.has("geometry"))).toBe(true);
    const wkt = /'(POLYGON[^']+)'/.exec(text)![1];
    expect(rows).toEqual(await query(`SELECT OBJECTID FROM TBL_OBSERVATION WHERE ST_INTERSECTS(SHAPE, '${wkt}') = 1 ORDER BY 1`));
    // もう一度開くと、書いてある IN_AOI が入っている
    await page.click(".aoiInsert");
    expect(await page.locator(".aoiList .aoiItem").innerText()).toContain("描いた範囲");
    await page.locator(".aoiList").getByLabel("AOI の周り（km）").fill("3");
    await page.getByRole("button", { name: "書いてある IN_AOI を変更" }).click();
    expect(await sql((s) => s.sql.value)).toContain(`IN_AOI(SHAPE, '${wkt}', 3)`);
  });

  it(":AOI は空のまま実行でき（すべて）、選ぶ画面から値を入れられる。名前違いは読む前に知らせる", async () => {
    await sql((s) => { s.values.value = {}; s.sql.value = "SELECT COUNT(*) FROM TBL_OBSERVATION WHERE IN_AOI(SHAPE, :AOI)"; });
    const all = await run();
    expect(all).toEqual(await query("SELECT COUNT(*) FROM TBL_OBSERVATION"));
    await page.click(".params .aoiPick");
    await check("横須賀港").click();
    await page.keyboard.press("Escape");
    expect(await sql((s) => s.values.value.AOI)).toBe("横須賀港");
    expect((await run())[0][0]).toBe(await inArea(["NA-000101", "NA-000102", "NA-000103"]));
    await sql((s) => { s.sql.value = "SELECT COUNT(*) FROM TBL_OBSERVATION WHERE IN_AOI(SHAPE, '須賀港')"; });
    asks = [];
    await page.getByRole("button", { name: "実行", exact: true }).click();
    await page.waitForFunction(() => (window as Any).__analysis.sql.error.value);
    expect(await sql((s) => s.error.value)).toContain("AOI が見つからない: 須賀港（似た名前: 横須賀港");
    expect(asks).toEqual([]);
  });
});

const base = { lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, link: "filter", build: null };
const count = (id: string, data: string, y: number) => ({ ...base, id, kind: "table", title: data, x: 5, y, w: 7, h: 2, data, text: `SELECT COUNT(*) AS N FROM "${data}"` });
const def = (name: string, text: string, key = "ID") => ({ name, lang: "sql", text, key, time: "-" });
// 点: 横須賀港のあたりに 30 件・大阪湾に 10 件。評価: 位置なし（点とつなぐ）。天気: 位置もつなぐ列もなし。記録: MIKAGE の観測記録
const DATA = [
  def("点", `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40)
SELECT i AS ID, CASE WHEN i <= 30 THEN 139.70 + i * 0.002 ELSE 135.2 + i * 0.002 END AS LON, CASE WHEN i <= 30 THEN 35.30 ELSE 34.5 END AS LAT FROM n`),
  def("評価", "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40) SELECT i AS ID, 'メモ' || i AS NOTE FROM n WHERE i % 2 = 0"),
  def("天気", "SELECT 1 AS ID, '晴れ' AS SKY UNION ALL SELECT 2, '雨'"),
  def("記録", "SELECT * FROM TBL_OBSERVATION", "OBJECTID"),
];
const LINKS = [{ from: "評価", fromColumn: "ID", to: "点", toColumn: "ID" }];
const selector = (initial: object | null = null, dock = "") => ({
  ...base, id: "aoi", kind: "selector", title: "", x: 0, y: 0, w: 5, h: 8, data: "点", text: "", dock,
  selector: { mode: "area", column: "", param: "", param2: "", style: "checks", multiple: true, values: [], initial, by: "aoi", group: "parent" },
});
const n = (id: string) => page.evaluate((id) => (window as Any).__analysis.dash.results.value[id]?.answer?.rows[0]?.[0], id);
const counts = async () => [await n("p"), await n("note"), await n("sky"), await n("rec")];
async function show(first: object): Promise<void> {
  await page.evaluate(([p, d, l]) => (window as Any).__analysis.dash.create(p, d, l), [[first, count("p", "点", 0), count("note", "評価", 2), count("sky", "天気", 4), count("rec", "記録", 6)], DATA, LINKS] as Any);
  await settled();
}
async function settled(): Promise<void> {
  await page.waitForFunction(() => { const r = (window as Any).__analysis.dash.results.value; return ["p", "note", "sky", "rec"].every((k) => r[k]?.state === "done") && !document.querySelector(".partWait"); }, null, { timeout: 60_000 });
}

describe("ダッシュボードの条件「地域」の「位置」", () => {
  let all = 0;
  it("位置のあるデータはすべて選んだ AOI の記録だけ、位置のないデータはつなぐ列の先で、つながらないデータはそのまま", async () => {
    await toView(page, "#viewDashboard");
    await show(selector());
    all = Number(await n("rec"));
    expect(await counts()).toEqual([40, 20, 2, all]);
    const box = page.locator("section[data-panel=aoi]");
    await box.getByRole("checkbox", { name: "横須賀港", exact: true }).click();
    await settled();
    const area = await inArea(["NA-000101", "NA-000102", "NA-000103"]);
    const [p, note, sky, rec] = await counts();
    expect(rec).toBe(area);
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(31);
    expect(note).toBeGreaterThan(0);
    expect(note).toBeLessThan(20);
    expect(sky).toBe(2);
    expect(await page.locator(".selChip").innerText()).toContain("地域 = 横須賀港");
  });

  it("まわりの km・描いた形・解除", async () => {
    const box = page.locator("section[data-panel=aoi]");
    const before = Number(await n("p"));
    await box.getByLabel("AOI の周り（km）").fill("1000");
    await box.getByLabel("AOI の周り（km）").press("Enter");
    await page.waitForFunction(() => (window as Any).__analysis.dash.results.value.p.answer.rows[0][0] === 40);
    expect(before).toBeLessThan(40);
    expect(await page.locator(".selChip").innerText()).toContain("周り 1000 km");
    await page.click(".selChip button");
    expect(await counts()).toEqual([40, 20, 2, all]);
    // 描いた形だけで
    await box.getByRole("button", { name: "地図で描く" }).click();
    await page.waitForSelector(".aoiMapBox canvas");
    await page.getByRole("button", { name: "見えている範囲を使う" }).click();
    await settled();
    expect(await page.locator(".selChip").innerText()).toContain("描いた範囲");
    const wkt = await page.evaluate(() => (window as Any).__analysis.dash.selections.value[0].zone.list) as string;
    expect(await n("rec")).toBe((await query(`SELECT COUNT(*) FROM TBL_OBSERVATION WHERE IN_AOI(SHAPE, '${wkt}')`))[0][0]);
    await page.click(".selChip button");
  });

  it("開いたときの値と上の欄。見つからない AOI は、黙って全件にしないで知らせる", async () => {
    await show(selector({ list: ["NA-000101"], lo: "1" }, "top"));
    expect(Number(await n("p"))).toBeLessThan(40);
    expect(await page.locator(".selChip").innerText()).toContain("地域 = 横須賀港・周り 1 km");
    expect(await page.locator("[data-mode=aoi] .treePick").innerText()).toContain("横須賀港");
    await page.click("[data-mode=aoi] .treePick");
    expect(await check("横須賀港").isChecked()).toBe(true);
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      const d = (window as Any).__analysis.dash;
      d.setSelector(d.layout.value.panels.find((p: Any) => p.id === "aoi"), { list: ["なくなった地域"] });
    });
    expect(await page.evaluate(() => (window as Any).__analysis.dash.results.value.p.error)).toContain("AOI が見つからない: なくなった地域");
  });

  it("ダッシュボードの SQL の IN_AOI と共通の条件 :AOI", async () => {
    await page.evaluate(([p, d]) => (window as Any).__analysis.dash.create(p, d, []), [[
      { ...count("p", "点", 0), text: "SELECT COUNT(*) AS N FROM 点 WHERE IN_AOI(LON, LAT, :AOI)" },
      { ...count("rec", "", 2), text: "SELECT COUNT(*) AS N FROM TBL_OBSERVATION WHERE IN_AOI(SHAPE, :AOI)" },
    ], DATA.slice(0, 1)] as Any);
    const done = () => page.waitForFunction(() => { const r = (window as Any).__analysis.dash.results.value; return ["p", "rec"].every((k) => r[k]?.state === "done"); });
    await done();
    expect([await n("p"), await n("rec")]).toEqual([40, all]);
    await page.click(".dashParams .aoiPick");
    await check("横須賀港").click();
    await page.keyboard.press("Escape");
    await done();
    expect(await n("rec")).toBe(await inArea(["NA-000101", "NA-000102", "NA-000103"]));
    expect(Number(await n("p"))).toBeLessThan(40);
  });

  it("パネルの編集の「問い」にも入れられる（地図で描いて戻っても、編集の窓はそのまま）", async () => {
    await page.evaluate(() => { const d = (window as Any).__analysis.dash; d.editorPanel.value = d.layout.value.panels[0]; });
    await page.getByLabel("問い", { exact: true }).fill("SELECT COUNT(*) AS N FROM 点");
    await page.click("[role=dialog] .aoiInsert");
    await page.locator(".aoiList").getByLabel("位置の列").fill("");
    await page.locator(".aoiList").getByRole("button", { name: "地図で描く" }).click();
    await drawBox(0.3);
    await page.getByRole("button", { name: "描いた形を使う" }).click();
    expect(await page.getByRole("button", { name: "条件（WHERE）に追加" }).isDisabled()).toBe(true);
    await page.locator(".aoiList").getByLabel("位置の列").fill("LON, LAT");
    await page.getByRole("button", { name: "条件（WHERE）に追加" }).click();
    expect(await page.getByLabel("問い", { exact: true }).inputValue()).toMatch(/FROM 点\nWHERE IN_AOI\(LON, LAT, 'POLYGON\(\(/);
    await page.click("#panelApply");
    await page.waitForFunction(() => { const r = (window as Any).__analysis.dash.results.value.p; return r?.state === "done"; });
    expect(typeof await n("p")).toBe("number");
  });

  it("画面のエラーなし", () => { expect(errors).toEqual([]); });
});
