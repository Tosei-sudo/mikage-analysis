// SQL・地図の画面: 結果の「表・グラフ・地図」の切り替え、左の欄のタブ、入力欄のたたみ、実行し直したときの地図、「残す」、ノートとパネルへ。
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { inMenu, toView, viewName } from "./menu";

let browser: Browser;
let page: Page;
const errors: string[] = [];

type Any = any;
type Win = { __analysis: { sql: Record<string, { value: Any }>; map: Any; mapCtl: Any; notes: Any; dash: Any } };
const idle = () => page.waitForFunction(() => !(window as unknown as Win).__analysis.sql.running.value, null, { timeout: 60_000 });
const layers = () => page.evaluate(() => (window as unknown as Win).__analysis.map.layers.value.map((l: Any) => ({ ...l.spec, rows: l.data.rows.length })) as Record<string, any>[]);
const side = () => page.locator(".sideTabs [role=tab][aria-selected=true]").innerText();
/** 開いているレイヤーの、決め方の 1 つ（見出しの言葉がちょうど同じ欄）。 */
const choose = (label: string, value: string) => page.locator(".layerEdit label").filter({ has: page.getByText(label, { exact: true }) }).locator("select").selectOption(value);
const show = (tab: string) => page.click(`.results [role=radio]:has-text('${tab}')`);

/** 入力欄に書いて実行（書くのはページの中から: 入力欄を開く・閉じるは、変えない）。 */
async function run(text: string): Promise<string> {
  await page.evaluate((t) => { const s = (window as unknown as Win).__analysis.sql; s.sql.value = t; }, text);
  return go();
}
async function go(): Promise<string> {
  await page.click(".sqlBar button.primary");
  await page.waitForTimeout(50);
  await idle();
  return page.evaluate(() => (window as unknown as Win).__analysis.sql.error.value as string);
}

/** n 点（KIND は 2 種類、LON は x から）。 */
const POINTS = (n: number, x = 139.5, more = "") => `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${n - 1})
SELECT 'P' || i AS ID, CASE i % 2 WHEN 0 THEN '船' ELSE '車' END AS KIND, i * 10 AS SCORE,
  ${x} + i * 0.01 AS LON, 35.0 + (i % 4) * 0.02 AS LAT${more} FROM n`;
const AREAS = "SELECT '湾' AS NAME, 'POLYGON ((139.6 35.2, 140.1 35.2, 140.1 35.7, 139.6 35.7, 139.6 35.2))' AS SHAPE";

beforeAll(async () => {
  browser = await chromium.launch({ args: ["--disable-web-security"] });
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(inject("page"));
  await page.setInputFiles("#configInput", inject("config"));
  await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
  await toView(page, "#viewSql");
  await page.waitForSelector(".editor textarea");
});
afterAll(async () => { await browser?.close(); });

describe("表・グラフ・地図の切り替え", () => {
  it("上のタブは 1 つ。地図にすると左はレイヤー、入力欄は 1 行に。表に戻すとデータと入力欄", async () => {
    expect(await viewName(page)).toBe("SQL・地図");
    expect(await inMenu(page, () => page.locator("#viewMap").count())).toBe(0);
    expect(await run(`-- 点の一覧\n${POINTS(8)}`)).toBe("");
    expect(await side()).toBe("データ");
    await show("地図");
    await page.waitForSelector("#mapView:not(.hidden) .ol-viewport");
    expect(await side()).toBe("レイヤー");
    expect(await page.isVisible(".editor textarea")).toBe(false);
    expect(await page.textContent(".foldedInput")).toContain("-- 点の一覧 WITH RECURSIVE");
    expect(await layers()).toMatchObject([{ name: "現在の結果", draw: "point", color: "KIND", rows: 8 }]);
    // 開く・たたむ
    await page.click(".foldedInput");
    expect(await page.isVisible(".editor textarea")).toBe(true);
    await page.waitForFunction(() => document.activeElement === document.querySelector(".editor textarea")); // 次の描画で入力欄へ
    // 今の入力方法をもう一度押しても開く
    await page.click(".foldInput");
    await page.getByRole("radio", { name: "SQL", exact: true }).click();
    expect(await page.isVisible(".editor textarea")).toBe(true);
    await page.click(".foldInput");
    expect(await page.isVisible(".editor textarea")).toBe(false);
    // 左でデータを選んでも、地図のまま。表の名前を入れると入力欄が開く
    await page.click(".sideTabs button:has-text('データ')");
    expect(await page.isVisible("#mapView")).toBe(true);
    await page.click(".sqlSide button:has-text('TBL_NAMED_AREA')");
    expect(await page.isVisible(".editor textarea")).toBe(true);
    await show("表");
    expect(await side()).toBe("データ");
    expect(await page.isVisible("#mapView")).toBe(false);
    expect(await page.isVisible(".foldInput")).toBe(false);
    // 左でレイヤーを選ぶと、地図に
    await page.click(".sideTabs button:has-text('レイヤー')");
    expect(await page.isVisible("#mapView")).toBe(true);
    expect(await layers()).toHaveLength(1);
  });

  it("選択した行は 3 つで共通", async () => {
    await show("表");
    await page.click(".resultTable tbody tr >> nth=2");
    await show("地図");
    expect(await page.textContent(".resBar")).toContain("選択 1 行");
    expect(await page.isEnabled(".resBar button:has-text('選択した行へ移動')")).toBe(true);
    await page.click(".resBar button:has-text('選択を解除')");
    expect(await page.isEnabled(".resBar button:has-text('選択した行へ移動')")).toBe(false);
  });
});

describe("実行し直したとき", () => {
  it("地図も新しい行に。描き方はそのまま、なくなった列だけ自動に戻す", async () => {
    await choose("大きさ", "SCORE");
    await choose("色", "ID");
    expect(await run(POINTS(12))).toBe("");
    expect(await layers()).toMatchObject([{ name: "現在の結果", draw: "point", color: "ID", size: "SCORE", rows: 12 }]);
    // SCORE と ID がない結果: 大きさは一定、色は自動（KIND）
    expect(await run(POINTS(6).replace("'P' || i AS ID, ", "").replace("i * 10 AS SCORE,", ""))).toBe("");
    expect(await layers()).toMatchObject([{ draw: "point", color: "KIND", size: "", rows: 6 }]);
    // 時刻の列が増えたら、時間の帯が出る
    expect(await run(POINTS(6, 139.5, ", '2026-11-0' || (i + 1) || ' 00:00:00' AS AT"))).toBe("");
    expect((await layers())[0].time).toBe("AT");
    await page.waitForSelector(".timeBand");
    // 形が変わったら（点 → 面）、描き方も決め直す
    expect(await run(AREAS)).toBe("");
    expect(await layers()).toMatchObject([{ name: "現在の結果", draw: "area", rows: 1 }]);
    expect(await page.locator(".timeBand").count()).toBe(0);
  });

  it("新しい行が見えている範囲になければ寄せ直し、あれば見ている所のまま", async () => {
    expect(await run(POINTS(8))).toBe("");
    const seen = () => page.evaluate(() => (window as unknown as Win).__analysis.mapCtl.allInView() as boolean);
    await expect.poll(seen).toBe(true);
    // 地図を動かす（寄る）
    const box = (await page.locator(".mapCanvas").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(500);
    expect(await seen()).toBe(false);
    expect(await run(POINTS(9))).toBe("");
    await page.waitForTimeout(300);
    expect(await seen()).toBe(false);
    expect(await run(POINTS(9, 141.5))).toBe("");
    await expect.poll(seen).toBe(true);
  });

  it("位置の列がない結果は理由を言い、次に位置のある結果が出たら前の描き方で戻る。失敗しても前の地図は残る", async () => {
    await choose("描き方", "heat");
    expect(await run("SELECT 1 AS N")).toBe("");
    expect(await page.textContent("#mapView .noPlace")).toContain("位置の列なし");
    expect(await layers()).toEqual([]);
    expect(await run(POINTS(7))).toBe("");
    expect(await page.locator("#mapView .noPlace").count()).toBe(0);
    expect(await layers()).toMatchObject([{ draw: "heat", rows: 7 }]);
    // 失敗: 入力欄を開いて理由を出し、地図は前のまま
    await page.click(".foldInput");
    expect(await run("SELECT X FROM NOWHERE")).toContain("該当する表なし");
    expect(await page.isVisible(".editor textarea")).toBe(true);
    expect(await layers()).toMatchObject([{ draw: "heat", rows: 7 }]);
    expect(await page.isVisible(".noResult")).toBe(true);
    expect(await run(POINTS(5))).toBe("");
    expect(await layers()).toMatchObject([{ draw: "heat", rows: 5 }]);
  });

  it("「残す」と前の行のまま重なる。名前は問いのコメントから。消すと次は描き方も自動から", async () => {
    expect(await run(`-- 11 月の点\n${POINTS(4)}`)).toBe("");
    await page.click(".mlayer button:has-text('残す')");
    expect(await run(POINTS(10))).toBe("");
    expect(await layers()).toMatchObject([{ name: "11 月の点", draw: "heat", rows: 4 }, { name: "現在の結果", draw: "point", rows: 10 }]);
    // 表で実行した結果も、地図に戻したときに
    await show("表");
    expect(await run(POINTS(3))).toBe("");
    expect((await layers()).map((l) => l.rows)).toEqual([4, 10]);
    await show("地図");
    expect((await layers()).map((l) => l.rows)).toEqual([4, 3]);
    await choose("描き方", "grid");
    await page.click(".mlayer.open .icon[title='消去']");
    expect((await layers()).map((l) => l.name)).toEqual(["11 月の点"]);
    expect(await run(POINTS(2))).toBe("");
    expect(await layers()).toMatchObject([{ name: "11 月の点" }, { name: "現在の結果", draw: "point", rows: 2 }]);
  });
});

describe("ノートとダッシュボード", () => {
  it("地図を出しているとき、ノートもダッシュボードも地図で追加", async () => {
    await choose("描き方", "grid");
    await page.click("#btnAddToDash");
    expect(await page.inputValue("select[aria-label=表示方法]")).toBe("map");
    const panel = await page.evaluate(() => (window as unknown as Win).__analysis.dash.adding.value.panel);
    expect(panel).toMatchObject({ kind: "map", map: [{ draw: "grid" }] });
    await page.click("[role=dialog] button:has-text('取消')");
    await page.click(".resBar button:has-text('ノートに追加')");
    await page.fill("dialog.modal input", "格子");
    await page.click("dialog.modal button.primary");
    const entry = await page.evaluate(() => (window as unknown as Win).__analysis.notes.note.value.entries.at(-1));
    expect(entry).toMatchObject({ view: "map", map: [{ name: "現在の結果", draw: "grid" }] });
    // 地図で決めたものがなければ、表の項目に地図は付けない
    await show("表");
    expect(await run(POINTS(4))).toBe("");
    await page.click(".resBar button:has-text('ノートに追加')");
    await page.click("dialog.modal button.primary");
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.notes.note.value.entries.at(-1))).toMatchObject({ view: "table", map: [] });
  });

  it("地図のパネルを「SQL で開いて編集」: 地図とパネルの描き方で開き、変えた描き方をパネルに戻す", async () => {
    await page.evaluate((text) => {
      const { dash } = (window as unknown as Win).__analysis;
      const panel = { id: "m1", kind: "map", title: "点の地図", x: 0, y: 0, w: 6, h: 6, lang: "sql", text, chart: null, number: null, body: "", script: "", pick: null, data: "", link: "none", build: null,
        map: [{ name: "点", draw: "point", place: { kind: "lonlat", lon: "LON", lat: "LAT" }, place2: null, time: "", group: "", color: "KIND", colorMode: "category", size: "SCORE", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 1, visible: true }] };
      dash.create([panel]);
      dash.openInSql(panel, true);
    }, POINTS(6));
    expect(await page.isVisible("#mapView")).toBe(true);
    expect(await page.isVisible(".editor textarea")).toBe(true);
    expect(await go()).toBe("");
    expect((await layers()).at(-1)).toMatchObject({ name: "点", draw: "point", color: "KIND", size: "SCORE", rows: 6 });
    await choose("大きさ", "");
    await page.click("#btnTakeToPanel");
    const map = await page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value.panels.find((p: Any) => p.id === "m1").map);
    expect(map).toMatchObject([{ name: "点", color: "KIND", size: "" }]);
  });

  it("ページのエラーがない", () => {
    expect(errors).toEqual([]);
  });
});
