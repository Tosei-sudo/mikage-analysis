// 地図: 結果の位置の列から層を作る・描き方を替える・時間の帯で絞る・押して選ぶ・地域の ID・PNG と GeoJSON・背景地図はなしから。
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

const PAGE = inject("page");
let browser: Browser;
let page: Page;
const errors: string[] = [];
const outside: string[] = [];

type Win = { __analysis: { sql: Record<string, { value: any }>; map: Record<string, any>; mapCtl: Record<string, any> } };
const idle = () => page.waitForFunction(() => !(window as unknown as Win).__analysis.sql.running.value, null, { timeout: 60_000 });
const counts = () => page.evaluate(() => (window as unknown as Win).__analysis.mapCtl.counts() as Record<string, number>);
const specs = () => page.evaluate(() => (window as unknown as Win).__analysis.map.layers.value.map((l: { spec: unknown }) => l.spec) as Record<string, any>[]);

async function run(sql: string): Promise<{ error: string; rows: number }> {
  await toView(page, "#viewSql");
  // 地図を出しているときは、入力欄を開いてから書く
  if (await page.isVisible(".foldedInput")) await page.click(".foldedInput");
  await page.fill(".editor textarea", sql);
  await page.click(".sqlBar button.primary");
  await page.waitForTimeout(100);
  await idle();
  return page.evaluate(() => { const s = (window as unknown as Win).__analysis.sql; return { error: s.error.value, rows: s.result.value?.rows.length ?? -1 }; });
}
async function toMap() {
  await page.click(".resBar button:has-text('地図')");
  await page.waitForSelector("#mapView:not(.hidden)");
  await page.waitForTimeout(300);
}

// 2026-11-01 から 1 時間ごとに 3 つの個体が動く 120 行（時刻は結果の日時の書き方）
const MOVES = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 119)
SELECT 'M' || (i % 3) AS ID, CASE i % 3 WHEN 0 THEN '船' WHEN 1 THEN '車' ELSE '機' END AS KIND,
  139.5 + (i / 3) * 0.01 AS LON, 35.0 + (i % 3) * 0.1 + (i / 3) * 0.002 AS LAT,
  strftime('%Y-%m-%d %H:%M:%S', '2026-11-01 00:00:00', '+' || i || ' hours') AS AT, i AS N FROM n`;

beforeAll(async () => {
  browser = await chromium.launch({ args: ["--disable-web-security"] });
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => { if (!/^(data|blob):|^http:\/\/(127\.0\.0\.1|localhost):/.test(r.url())) outside.push(r.url()); });
  await page.goto(PAGE);
  await page.setInputFiles("#configInput", inject("config"));
  await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
});
afterAll(async () => { await browser?.close(); });

describe("地図", () => {
  it("レイヤーがないときは出し方を言い、背景地図ははじめなし（設定ファイルの一覧から選べる）", async () => {
    await toView(page, "#viewSql");
    await page.click(".sideTabs button:has-text('レイヤー')");
    await page.waitForSelector("#mapView:not(.hidden) .ol-viewport");
    expect(await page.textContent(".mapSide")).toContain("位置の列（形状 SHAPE・経度と緯度・地域の ID・地名）のある結果を、ここにレイヤーとして表示");
    const options = await page.$$eval(".mapSide select[aria-label=背景地図] option", (o) => o.map((x) => (x as HTMLOptionElement).textContent));
    expect(options[0]).toBe("なし");
    expect(options).toContain("地理院 淡色");
    expect(await page.inputValue(".mapSide select[aria-label=背景地図]")).toBe("");
  });

  it("面の形状（SHAPE）の結果は面の層になり、「残す」と次の結果の点の層は上に重なる", async () => {
    expect(await run("SELECT NAMED_AREA_ID, NAME, KIND, SHAPE FROM TBL_NAMED_AREA")).toMatchObject({ error: "", rows: 4 });
    await toMap();
    expect((await specs())[0]).toMatchObject({ draw: "area", place: { kind: "wkt", col: "SHAPE" }, color: "KIND" });
    expect(Object.values(await counts())).toEqual([4]);
    expect(await page.textContent(".mlayer .legend")).toContain("海域");
    expect((await specs())[0].name).toBe("現在の結果");
    await page.click(".mlayer button:has-text('残す')");
    expect((await specs()).map((s) => s.name)).toEqual(["結果 1"]);
  });

  it("経度・緯度と時刻の結果は点の層。線（動き）に替え、時間の帯で絞る", async () => {
    expect(await run(MOVES)).toMatchObject({ error: "", rows: 120 });
    await toMap();
    const all = await specs();
    expect(all.map((s) => s.draw)).toEqual(["area", "point"]);
    expect(all[1]).toMatchObject({ place: { kind: "lonlat", lon: "LON", lat: "LAT" }, time: "AT", color: "KIND" });
    expect((await counts())[all[1].name]).toBe(120);
    // 時間の帯が出て地図が低くなっても、全部が地図の中に入る（寄せ直す）
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.mapCtl.allInView())).toBe(true);
    await page.selectOption(".layerEdit label:has-text('描き方') select", "track");
    await page.selectOption(".layerEdit label:has-text('個体') select", "ID");
    expect((await counts())[all[1].name]).toBe(117 + 120); // 線 117 本 + 点 120
    // 帯の左 1/4 をドラッグ
    const band = (await page.$(".timeBand .band"))!;
    const b = (await band.boundingBox())!;
    await page.mouse.move(b.x + 2, b.y + 20);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 4, b.y + 20, { steps: 4 });
    await page.mouse.up();
    const win = await page.evaluate(() => (window as unknown as Win).__analysis.map.timeWindow.value as [number, number]);
    expect(win[1] - win[0]).toBeGreaterThan(20 * 3600_000);
    const part = (await counts())[all[1].name];
    expect(part).toBeGreaterThan(0);
    expect(part).toBeLessThan(237);
    expect(await page.textContent(".timeBand")).toMatch(/2026-11-01.*行/);
    await page.click(".timeBand button:has-text('すべての時間')");
    expect((await counts())[all[1].name]).toBe(237);
  });

  it("再生すると時間が進み、止められる", async () => {
    await page.click(".timeBand button:has-text('再生')");
    await page.waitForTimeout(600);
    const w1 = await page.evaluate(() => (window as unknown as Win).__analysis.map.timeWindow.value as [number, number]);
    await page.waitForTimeout(600);
    const w2 = await page.evaluate(() => (window as unknown as Win).__analysis.map.timeWindow.value as [number, number]);
    expect(w2[1]).toBeGreaterThan(w1[1]);
    await page.click(".timeBand button:has-text('停止')");
    await page.click(".timeBand button:has-text('すべての時間')");
  });

  it("ラベル: 線（動き）は個体のいちばん新しい位置に、時間で絞ればその中のいちばん新しい位置に。点・まとめた点・格子にも", async () => {
    const name = (await specs())[1].name;
    const texts = () => page.evaluate((n) => (window as unknown as Win).__analysis.mapCtl.labelTexts(n) as string[], name);
    const pick = page.getByLabel("ラベル", { exact: true });
    expect(await texts()).toEqual([]);
    await pick.selectOption({ label: "ID" });
    expect((await texts()).sort()).toEqual(["M0", "M1", "M2"]);
    await pick.selectOption({ label: "書式で決める…" });
    await page.fill("input[aria-label=ラベルの書式]", "{ID}: {N}");
    expect((await texts()).sort()).toEqual(["M0: 117", "M1: 118", "M2: 119"]);
    // 始めの 1 日だけ
    await page.evaluate(() => { const m = (window as unknown as Win).__analysis.map; m.timeWindow.value = [Date.UTC(2026, 9, 31), Date.UTC(2026, 10, 1, 12)]; });
    const early = (await texts()).map((t) => Number(t.split(": ")[1]));
    expect(early).toHaveLength(3);
    expect(Math.max(...early)).toBeLessThan(40);
    await page.click(".timeBand button:has-text('すべての時間')");
    // 点にしても残る。まとめた点は、1 つだけの点に
    await page.selectOption(".layerEdit label:has-text('描き方') select", "point");
    const all = (await texts()).length;
    expect(all).toBe(120);
    await page.getByLabel("近い点を件数で集約").check();
    await page.waitForTimeout(400);
    expect((await texts()).length).toBeLessThan(all);
    await page.getByLabel("近い点を件数で集約").uncheck();
    // 格子は列のラベルを外し、マスの値を選べる
    await page.selectOption(".layerEdit label:has-text('描き方') select", "grid");
    expect((await specs())[1].label).toBeUndefined();
    await pick.selectOption({ label: "マスの値" });
    expect((await texts()).reduce((a, t) => a + Number(t), 0)).toBe(120);
    await pick.selectOption({ label: "なし" });
    expect(await texts()).toEqual([]);
    await page.selectOption(".layerEdit label:has-text('描き方') select", "track");
  });

  it("点を押すと、その行を結果の表でも選ぶ（指すと行の値が出る）", async () => {
    await page.selectOption(".layerEdit label:has-text('描き方') select", "point");
    await page.click(".resBar button:has-text('全体を表示')");
    await page.waitForTimeout(500);
    const host = (await (await page.$(".mapCanvas"))!.boundingBox())!;
    let picked = 0;
    for (let i = 0; i < 600 && !picked; i++) {
      const x = host.x + 30 + ((i * 37) % (host.width - 60));
      const y = host.y + 30 + ((i * 53) % (host.height - 60));
      await page.mouse.move(x, y);
      if (await page.evaluate(() => { const t = document.querySelector(".mapTip")!; return !t.classList.contains("hidden") && /LON/.test(t.textContent ?? ""); })) {
        await page.mouse.click(x, y);
        picked = await page.evaluate(() => (window as unknown as Win).__analysis.sql.selected.value.size);
      }
    }
    expect(picked).toBe(1);
    expect(await page.textContent(".resBar")).toContain("選択 1 行");
    // 「選択した行で絞り込み」は地図にも効く（印も 1 つに）
    await page.selectOption(".layerEdit label:has-text('描き方') select", "grid");
    const name = (await specs())[1].name;
    expect((await counts())[name]).toBeGreaterThan(1);
    await page.click(".resBar button:has-text('選択した行で絞り込み')");
    expect((await counts())[name]).toBe(1);
    await page.click(".resBar button:has-text('選択を解除')");
    expect((await counts())[name]).toBeGreaterThan(1);
    await page.selectOption(".layerEdit label:has-text('描き方') select", "point");
  });

  it("ヒートマップと格子で集計", async () => {
    const name = (await specs())[1].name;
    await page.selectOption(".layerEdit label:has-text('描き方') select", "heat");
    expect((await counts())[name]).toBe(120);
    await page.selectOption(".layerEdit label:has-text('描き方') select", "grid");
    await page.fill(".layerEdit label:has-text('格子') input[type=number]", "5");
    await page.press(".layerEdit label:has-text('格子') input[type=number]", "Tab");
    const cells = (await counts())[name];
    expect(cells).toBeGreaterThan(3);
    expect(cells).toBeLessThan(120);
    expect(await page.textContent(".mlayer")).toContain("六角形 5 km・件数");
  });

  it("地域の ID の列は、地域の表の形で描く", async () => {
    expect(await run("SELECT NAMED_AREA_ID, COUNT(*) AS N FROM TBL_NAMED_AREA GROUP BY NAMED_AREA_ID")).toMatchObject({ rows: 4 });
    await toMap();
    const s = (await specs()).find((x) => x.place.kind === "area")!;
    expect(s).toMatchObject({ draw: "area", color: "N", colorMode: "value" });
    await page.waitForFunction((n) => (window as unknown as Win).__analysis.mapCtl.counts()[n] === 4, s.name, { timeout: 30_000 });
  });

  it("PNG（凡例つき）と層の GeoJSON で保存", async () => {
    const [png] = await Promise.all([page.waitForEvent("download"), page.click(".resBar button:has-text('PNG で保存')")]);
    const bytes = readFileSync((await png.path())!);
    expect(bytes.subarray(1, 4).toString()).toBe("PNG");
    expect(bytes.length).toBeGreaterThan(5000);
    await page.click(".mlayer .name >> text=結果 1");
    const [gj] = await Promise.all([page.waitForEvent("download"), page.click(".layerEdit button:has-text('GeoJSON で保存')")]);
    const json = JSON.parse(readFileSync((await gj.path())!, "utf8"));
    expect(json.type).toBe("FeatureCollection");
    expect(json.features).toHaveLength(4);
    expect(json.features[0].properties).toHaveProperty("NAME");
    expect(json.features[0].properties).not.toHaveProperty("SHAPE");
    expect(json.features[0].geometry.type).toBe("Polygon");
  });

  it("残した層は「現在の結果に置換」で今の行にでき、外せる", async () => {
    expect(await run("SELECT NAMED_AREA_ID, NAME, KIND, SHAPE FROM TBL_NAMED_AREA WHERE KIND = '港'")).toMatchObject({ error: "" });
    expect(await page.textContent(".mapSide")).toContain("前の結果");
    await page.click(".layerEdit button:has-text('現在の結果に置換')");
    const first = (await specs()).find((x) => x.name === "結果 1")!;
    expect((await counts())[first.name]).toBeLessThan(4);
    const n = (await specs()).length;
    await page.click(".mlayer.open .icon[title='消去']");
    expect(await specs()).toHaveLength(n - 1);
  });

  it("ページのエラーがなく、外へは何も読みに行かない", () => {
    expect(errors).toEqual([]);
    expect(outside).toEqual([]);
  });
});
