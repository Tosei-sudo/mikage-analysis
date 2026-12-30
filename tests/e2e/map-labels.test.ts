// 地図のラベル: 編集の欄で列を選ぶと地図に文字が出る・書式と縮尺・重ねるレイヤー・ラベルの上も押せる・WebGL の描き方でも出る。
// 文字は目立つ色（赤紫）にして、地図の写真のその色の画素で見る（背景地図なし）。
import { join, resolve } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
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
const MAP = "section[data-panel=m] .panelMap";
const COLOR = "#ff00ff";
const PORTS = `SELECT '東京港' AS 地名, 1200 AS 件数, 139.80 AS LON, 35.60 AS LAT UNION ALL SELECT '千葉港', 82, 140.06, 35.58 UNION ALL SELECT '横須賀港', 45, 139.70, 35.30`;
const LAYER = { name: "層", draw: "point", place: { kind: "lonlat", lon: "LON", lat: "LAT" }, place2: null, time: "", group: "", color: "", colorMode: "category", size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 1, visible: true };

/** 1 枚の地図のダッシュボードを作って、描き終わるまで待つ。 */
async function show(text: string, map: Any[], layers: Any[] = []): Promise<void> {
  await page.evaluate(([text, map, layers]) => {
    (window as Any).__analysis.dash.create([{ id: "m", kind: "map", title: "地図", x: 0, y: 0, w: 12, h: 8, lang: "sql", text, chart: null, map, number: null, body: "", script: "", pick: null, data: "", link: "highlight", build: null, mapOpts: { popup: true, legend: false }, layers }]);
  }, [text, map, layers] as Any);
  await done();
}
async function done(): Promise<void> {
  await page.waitForFunction(() => {
    const r = Object.values((window as Any).__analysis.dash.results.value) as Any[];
    return r.length > 0 && r.every((x) => x.state === "done");
  }, null, { timeout: 60_000 });
  await page.waitForTimeout(800);
}
/** ラベルの色の画素（地図の左上からの位置）。 */
async function inked(): Promise<{ n: number; at: [number, number] | null }> {
  await page.mouse.move(5, 5);
  const src = `data:image/png;base64,${(await page.locator(MAP).screenshot()).toString("base64")}`;
  return page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement("canvas");
    [c.width, c.height] = [img.width, img.height];
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    let at: [number, number] | null = null;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] < 200 || d[i + 1] > 90 || d[i + 2] < 200) continue;
      n++;
      at ??= [(i / 4) % c.width, Math.floor(i / 4 / c.width)];
    }
    return { n, at };
  }, src);
}
const saved = () => page.evaluate(() => (window as Any).__analysis.dash.layout.value.panels[0].map);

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
  page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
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
beforeEach(() => { errors.length = 0; });

describe("地図のパネルのラベル", () => {
  it("編集の「ラベル」で列を選ぶと、描き方が自動のままでも決まり、地図に文字が出る", async () => {
    await show(PORTS, []);
    expect((await inked()).n).toBe(0);
    await page.evaluate(() => { const x = (window as Any).__analysis.dash; x.editing.value = true; x.editorPanel.value = x.layout.value.panels[0]; });
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "試しに実行" }).click();
    const pick = dialog.getByLabel("ラベル", { exact: true });
    await pick.waitFor();
    expect(await pick.locator("option").allInnerTexts()).toEqual(["なし", "地名", "件数", "LON", "LAT", "書式で決める…"]);
    await pick.selectOption({ label: "地名" });
    await dialog.getByLabel("ラベルの色", { exact: true }).fill(COLOR);
    // 書式に変えると、選んだ列から書き始められる
    await pick.selectOption({ label: "書式で決める…" });
    const text = dialog.getByLabel("ラベルの書式");
    expect(await text.inputValue()).toBe("{地名}");
    // 消しても欄は閉じない
    await text.fill("");
    await text.fill("{地名}\\n{件数} 件");
    await dialog.getByLabel("ラベルの大きさ").selectOption({ label: "大きさ: 大" });
    await page.click("#panelApply");
    await done();
    const map = await saved();
    expect(map).toHaveLength(1);
    expect(map[0]).toMatchObject({ draw: "point", place: { kind: "lonlat", lon: "LON", lat: "LAT" }, label: { text: "{地名}\\n{件数} 件", color: COLOR, size: 15 } });
    expect((await inked()).n).toBeGreaterThan(300);
    expect(errors).toEqual([]);
  });

  it("観測記録の印の名札は、分類名(名前)と活動が標準。「名前と活動」に変えられて、戻せる", async () => {
    const text = "SELECT 'T1' AS OBJECT_ID, 'かが' AS OBJECT_NAME, '船舶 > 護衛艦 > いずも型' AS KIND, 1 AS PRESENT, '停泊' AS ACTIVITY, 139.70 AS LON, 35.30 AS LAT";
    await show(text, [{ ...LAYER, draw: "obs" }]);
    const standard = await page.locator(MAP).screenshot();
    const choose = async (label: string): Promise<Any> => {
      await page.evaluate(() => { const x = (window as Any).__analysis.dash; x.editing.value = true; x.editorPanel.value = x.layout.value.panels[0]; });
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "試しに実行" }).click();
      const pick = dialog.getByLabel("ラベル", { exact: true });
      await pick.waitFor();
      if (label === "名前と活動") expect((await pick.locator("option").allInnerTexts()).slice(0, 3)).toEqual(["分類名(名前)と活動（標準）", "名前と活動", "なし"]);
      await pick.selectOption({ label });
      expect(await pick.locator("option:checked").innerText()).toBe(label);
      await page.click("#panelApply");
      await dialog.waitFor({ state: "hidden" });
      await done();
      await page.evaluate(() => { (window as Any).__analysis.dash.editing.value = false; });
      await page.waitForTimeout(500);
      await page.mouse.move(5, 5);
      return (await saved())[0];
    };
    expect(await choose("名前と活動")).toMatchObject({ draw: "obs", tag: "name" });
    expect((await page.locator(MAP).screenshot()).equals(standard)).toBe(false);
    const back = await choose("分類名(名前)と活動（標準）");
    expect([back.draw, back.tag, back.label]).toEqual(["obs", undefined, undefined]);
    expect(errors).toEqual([]);
  });

  it("「改良型」のような分類は、分類体系の「上の分類名も表示」の階層なら、上の分類名を付けた名札に", async () => {
    // 大分類「試験船」の派生型を、上の分類の名前を付けて呼ぶ（終わったら消す: 模擬サーバーはほかのテストも使う）
    const layer = await page.evaluate(() => ((window as Any).__analysis.sql.tables.value as Any[]).find((x) => x.kind === "TBL_TAXONOMY").url as string);
    const edit = async (form: Record<string, string>) => await (await fetch(`${layer}/applyEdits`, { method: "POST", body: new URLSearchParams({ f: "json", ...form }) })).json() as Any;
    const did = await edit({ adds: JSON.stringify([{ attributes: { PATH: "試験船", LEVELS: "大分類,級,派生型", PARENT_NAME_LEVELS: "派生型" } }]) });
    expect(did.addResults[0].success).toBe(true);
    // 地図の名札は絵なので、書いた文字を覚えておく。分類体系を読むのはページに 1 度なので、新しいページで
    const own = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const first = page;
    try {
      await own.addInitScript(() => {
        const said = ((window as Any).__said = new Set<string>());
        const fill = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (text, ...at) { said.add(text); return fill.call(this, text, ...at); };
      });
      await own.goto(first.url());
      await own.waitForFunction(() => (window as Any).__analysis?.S.cfg, null, { timeout: 60_000 });
      page = own;
      const said = () => own.evaluate(() => [...(window as Any).__said as Set<string>].filter((x) => x.includes("改良型")));
      const text = "SELECT 'T1' AS OBJECT_ID, 'しらぬい' AS OBJECT_NAME, '試験船 > あさひ級 > 改良型' AS KIND, 1 AS PRESENT, '停泊' AS ACTIVITY, 139.70 AS LON, 35.30 AS LAT";
      // SQL・地図の画面の地図
      await own.evaluate(() => (window as Any).__analysis.map.chooseBaseMap("", false));
      await toView(own, "#viewSql");
      await own.fill(".editor textarea", text);
      await own.click(".sqlBar button.primary");
      await own.click(".resBar button:has-text('地図')");
      await expect.poll(said).toContain("あさひ級 改良型(しらぬい)・停泊");
      // ダッシュボードの地図のパネル
      await own.evaluate(() => (window as Any).__said.clear());
      await toView(own, "#viewDashboard");
      await show(text, [{ ...LAYER, draw: "obs" }]);
      await expect.poll(said).toEqual(["あさひ級 改良型(しらぬい)・停泊"]);
    } finally {
      page = first;
      await own.close();
      await edit({ deletes: did.addResults[0].objectId });
    }
  });

  it("面の中のラベルの上を押しても、その面の記録が選べる", async () => {
    await show("SELECT '湾' AS N, 'POLYGON ((139.6 35.2, 140.1 35.2, 140.1 35.7, 139.6 35.7, 139.6 35.2))' AS SHAPE", [{ ...LAYER, draw: "area", place: { kind: "wkt", col: "SHAPE" }, label: { text: "{N}", color: COLOR, size: 19 } }]);
    const { at } = await inked();
    const b = (await page.locator(MAP).boundingBox())!;
    await page.mouse.click(b.x + at![0], b.y + at![1] + 2);
    await page.locator(".mapPopup").waitFor({ timeout: 5000 });
    expect(await page.locator(".mapPopup").innerText()).toContain("湾");
  });

  it("寄ったときだけのラベルは、離れていると出ず、寄ると出る", async () => {
    await show(PORTS, [{ ...LAYER, label: { text: "{地名}", color: COLOR, from: 40 } }]);
    expect((await inked()).n).toBe(0);
    // 1 つだけの点には、開いたときに寄る（いちばん寄る縮尺まで）
    await show(`SELECT * FROM (${PORTS}) LIMIT 1`, [{ ...LAYER, label: { text: "{地名}", color: COLOR, from: 40 } }]);
    expect((await inked()).n).toBeGreaterThan(20);
  });

  it("重ねるレイヤーにも。印を薄くしても文字は薄くならない", async () => {
    const area = { ...LAYER, draw: "area", place: { kind: "wkt", col: "SHAPE" }, opacity: 0.2, label: { text: "{N}", color: COLOR, size: 19 } };
    await show(PORTS, [LAYER], [{ id: "l1", title: "面", data: "", lang: "sql", text: "SELECT '湾' AS N, 'POLYGON ((139.6 35.2, 140.1 35.2, 140.1 35.7, 139.6 35.7, 139.6 35.2))' AS SHAPE", map: [area], link: "highlight" }]);
    expect((await inked()).n).toBeGreaterThan(20);
    expect(errors).toEqual([]);
  });

  it("格子はマスの値", async () => {
    await show(PORTS, [{ ...LAYER, draw: "grid", cell: 10, label: { text: "{値} 件", color: COLOR } }]);
    expect((await inked()).n).toBeGreaterThan(30);
  });

  it("GPU のある PC の描き方（WebGL）でも出る。観測記録の印も", async () => {
    await page.evaluate(() => (window as Any).__analysis.forceGl(true));
    const many = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) SELECT i AS OBJECTID, 'T' || i AS OBJECT_ID, '船舶' AS KIND, 1 AS PRESENT, 139.2 + ((i * 7919) % 10007) / 10007.0 AS LON, 35.0 + ((i * 104729) % 10009) / 10009.0 AS LAT FROM n`;
    for (const draw of ["point", "obs"]) {
      await show(many, [{ ...LAYER, draw, label: { text: "{OBJECT_ID}", color: COLOR } }]);
      expect(await page.locator(`${MAP} canvas.glMarks`).count(), draw).toBe(1);
      expect((await inked()).n, draw).toBeGreaterThan(300);
    }
    expect(errors).toEqual([]);
  });
});
