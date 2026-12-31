// SQL の「組み立て」に 2026-12-28 に足した 10 個の部品: 表の上に落として設定し、実行した答えが、手で書いた SQL と同じか。
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

let browser: Browser;
let page: Page;
const errors: string[] = [];

type Win = { __analysis: { sql: Record<string, { value: any }> } };
async function go() {
  await page.click(".sqlBar button.primary");
  await page.waitForTimeout(100);
  await page.waitForFunction(() => !(window as unknown as Win).__analysis.sql.running.value, null, { timeout: 60_000 });
  return page.evaluate(() => {
    const s = (window as unknown as Win).__analysis.sql;
    const r = s.result.value;
    return { error: s.error.value as string, sql: r?.sql as string, columns: r?.columns as string[], rows: r?.rows as unknown[][] };
  });
}
const mode = (name: string) => page.getByRole("radio", { name, exact: true }).click();
/** 同じ問いを SQL の入力欄で実行した答え（図は残る）。 */
async function byHand(sql: string) {
  await mode("SQL");
  await page.fill(".editor textarea", sql);
  const r = await go();
  expect(r.error).toBe("");
  await mode("組み立て");
  await page.waitForSelector(".flowCanvas .react-flow__node");
  await still();
  return r;
}
/** 図の答えが、手で書いた SQL と同じか（並びは見ない）。 */
async function same(sql: string) {
  const r = await go();
  expect(r.error).toBe("");
  expect(r.rows.length).toBeGreaterThan(0);
  const hand = await byHand(sql);
  const sorted = (l: unknown[][]) => l.map((x) => JSON.stringify(x)).sort();
  expect(sorted(r.rows)).toEqual(sorted(hand.rows));
  return r;
}
const side = () => page.locator(".flowSide");
const node = (id: string) => page.locator(`[data-node=${id}]`);
/** 図が動き終わるまで（全体が見えるように動く）。 */
const still = () => page.waitForTimeout(400);
/** 表を置く（on: 部品の上）。 */
async function table(name: string, on = "") {
  await page.fill("[aria-label='表を検索']", name);
  const from = page.locator(".sqlNav .tbl[draggable=true]").filter({ hasText: name }).first();
  await still();
  if (on) await from.dragTo(node(on));
  else await from.dragTo(page.locator(".flowCanvas"), { targetPosition: { x: 120, y: 60 } });
  // 本当の列を聞き終わるまで
  await page.waitForFunction((n) => Boolean((window as unknown as Win).__analysis.sql.columnsOf.value[n]), name);
}
/** 部品を部品の上に落とす（その先につながる）。 */
async function part(kind: string, on: string) {
  await still();
  await page.locator(`[data-part=${kind}]`).dragTo(node(on));
  await page.waitForSelector(`[data-node=${kind}1]`);
}
const choose = (label: string, value: string) => side().getByLabel(label, { exact: true }).last().selectOption(value);
const fill = (label: string, value: string) => side().getByLabel(label, { exact: true }).last().fill(value);
const values = (label: string) => side().getByLabel(label, { exact: true }).evaluateAll((l) => l.map((x) => (x as HTMLSelectElement).value));
const wrong = (id: string) => node(id).locator(".text-destructive").allInnerTexts();

beforeAll(async () => {
  browser = await chromium.launch({ args: ["--disable-web-security"] });
  page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(inject("page"));
  await page.setInputFiles("#configInput", inject("config"));
  await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
  await toView(page, "#viewSql");
  await mode("組み立て");
  await page.waitForSelector(".flowCanvas .react-flow__pane");
});
beforeEach(async () => {
  const clear = page.getByRole("button", { name: "図をすべて消去" });
  if (await clear.isEnabled()) await clear.click();
});
afterAll(async () => { await browser?.close(); });

describe("組み立ての部品", () => {
  it("分類で絞り込み → 前後・累計・順位（日時の列は自動）", async () => {
    await table("TBL_OBSERVATION");
    await part("class", "table1");
    expect(await values("分類の列")).toEqual(["KIND"]);
    await side().getByRole("checkbox", { name: "船舶", exact: true }).click();
    await expect.poll(() => node("class1").innerText()).toContain("船舶 と下");
    await part("window", "class1");
    expect(await values("並び順の列")).toEqual(["IMAGE_TIME"]);
    await side().getByLabel("まとまりの列を追加").selectOption("KIND");
    await side().getByRole("button", { name: "列を追加" }).click();
    const r = await same(`SELECT *, ROW_NUMBER() OVER w AS 何番目, ROUND(DAYS_BETWEEN(LAG(IMAGE_TIME) OVER w, IMAGE_TIME), 1) AS 前からの日数
      FROM TBL_OBSERVATION WHERE KIND = '船舶' OR KIND LIKE '船舶 >%' WINDOW w AS (PARTITION BY KIND ORDER BY IMAGE_TIME) ORDER BY KIND, IMAGE_TIME`);
    expect(r.columns.slice(-2)).toEqual(["何番目", "前からの日数"]);
  });

  it("ある・ないで残す: 表を部品の上に落とすと、空いた右の口に入る。つなぐ列は自動", async () => {
    await table("TBL_IMAGE_CATALOG");
    await part("exists", "table1");
    expect(await wrong("exists1")).toEqual(["右の入力に線を接続"]);
    await table("TBL_OBSERVATION", "exists1");
    expect([await values("左の列"), await values("右の列")]).toEqual([["IMG_ID"], ["IMAGE_ID"]]);
    await same("SELECT * FROM TBL_IMAGE_CATALOG WHERE IMG_ID IN (SELECT IMAGE_ID FROM TBL_OBSERVATION)");
    await choose("残す行", "not");
    const sql = await page.evaluate(() => (window as unknown as Win).__analysis.sql.flowSql.value as string);
    expect(sql).toContain("WHERE NOT EXISTS (");
  });

  it("まわりを集計: 地域の行は増えも減りもしない", async () => {
    await table("TBL_NAMED_AREA");
    await part("around", "table1");
    await table("TBL_OBSERVATION", "around1");
    await side().getByRole("button", { name: "集計を追加" }).click();
    await choose("集計の方法", "max");
    expect(await wrong("around1")).toEqual(["「最大」の列を選択"]);
    await choose("列", "IMAGE_TIME");
    const r = await same(`SELECT a.*, (SELECT COUNT(*) FROM TBL_OBSERVATION AS b WHERE ST_INTERSECTS(a.SHAPE, b.SHAPE)) AS 件数,
      (SELECT MAX(IMAGE_TIME) FROM TBL_OBSERVATION AS b WHERE ST_INTERSECTS(a.SHAPE, b.SHAPE)) AS 最大 FROM TBL_NAMED_AREA AS a`);
    expect(r.columns.slice(-2)).toEqual(["件数", "IMAGE_TIMEの最大"]);
    expect([[r.rows.length]]).toEqual((await byHand("SELECT COUNT(*) FROM TBL_NAMED_AREA")).rows);
    // 相手の指定方法を替えると、結合する列の欄に
    await choose("相手の指定方法", "near");
    expect(await values("距離（km）")).toEqual(["10"]);
  });

  it("時刻で結合: 始め・終わり・右の時刻は自動。いちばん近い 1 つにも", async () => {
    await table("TBL_EVENT");
    await part("time", "table1");
    await table("TBL_OBSERVATION", "time1");
    const [how, start, end, right] = [await values("時刻の結合方法"), await values("左の開始"), await values("左の終了"), await values("右の時刻")];
    expect([how, right]).toEqual([["within"], ["IMAGE_TIME"]]);
    await fill("前後の幅", "400");
    const r = await go();
    expect(r.error).toBe("");
    expect(r.columns.at(-1)).toBe("いつ");
    const n = await byHand(`SELECT COUNT(*) FROM TBL_EVENT AS a JOIN TBL_OBSERVATION AS b ON b.IMAGE_TIME BETWEEN DATETIME(a.${start[0]}, '-400 days') AND DATETIME(COALESCE(a.${end[0]}, NOW()), '+400 days')`);
    expect(r.rows).toHaveLength(Number(n.rows[0][0]));
    await choose("時刻の結合方法", "nearest");
    const one = await go();
    expect([one.error, one.rows.length, one.columns.at(-1)]).toEqual(["", 1, "差の日数"]);
  });

  it("区分を付ける → クロス集計（横の値を読み込む）", async () => {
    await table("TBL_OBSERVATION");
    await part("band", "table1");
    await fill("区分の列の名前", "系統");
    await choose("列", "KIND");
    await choose("比較方法", "starts");
    await fill("値", "船舶 > 貨物船");
    expect(await wrong("band1")).toEqual(["区分の名前を入力"]);
    await fill("区分の名前", "貨物");
    await fill("他の行の区分", "ほか");
    await part("pivot", "band1");
    await side().getByLabel("縦の列を追加").selectOption("系統");
    await choose("横の列", "ACTIVITY");
    await side().getByRole("button", { name: "値を読み込む" }).click();
    await expect.poll(() => wrong("pivot1")).toEqual([]);
    const r = await go();
    expect(r.error).toBe("");
    expect(r.columns[0]).toBe("系統");
    expect(r.columns.at(-1)).toBe("計");
    const hand = await byHand("SELECT CASE WHEN KIND LIKE '船舶 > 貨物船%' THEN '貨物' ELSE 'ほか' END AS 系統, COUNT(*) FROM TBL_OBSERVATION GROUP BY 1 ORDER BY 1");
    expect(r.rows.map((x) => [x[0], x.at(-1)])).toEqual(hand.rows);
    // 横の列の合計 = 計
    for (const row of r.rows) expect(row.slice(1, -1).reduce((a: number, x) => a + Number(x), 0)).toBe(row.at(-1));
    // 外した値は「計」にだけ残る
    // 値は足せる・外せる（外した値は「計」にだけ残る）
    await side().getByLabel("値を追加").fill("荷役");
    await side().getByLabel("値を追加").press("Enter");
    for (const v of r.columns.slice(1, -1)) await side().getByRole("button", { name: `${v}を除外` }).click();
    const more = await go();
    expect(more.columns).toEqual(["系統", "荷役", "計"]);
    expect(more.rows.map((x) => x.at(-1))).toEqual(r.rows.map((x) => x.at(-1)));
  });

  it("抜けた日を埋める", async () => {
    await table("TBL_OBSERVATION");
    await part("fill", "table1");
    expect(await values("日時の列")).toEqual(["IMAGE_TIME"]);
    const [[first, last, days, all]] = (await byHand("SELECT substr(MIN(IMAGE_TIME), 1, 10), substr(MAX(IMAGE_TIME), 1, 10), CAST(julianday(DATE(MAX(IMAGE_TIME))) - julianday(DATE(MIN(IMAGE_TIME))) AS INTEGER) + 1, COUNT(IMAGE_TIME) FROM TBL_OBSERVATION")).rows as [string, string, number, number][];
    const shape = (r: { rows: unknown[][] }) => [r.rows[0][0], r.rows.at(-1)![0], r.rows.length, r.rows.reduce((n, x) => n + Number(x[1]), 0)];
    expect(shape(await go())).toEqual([first, last, days, all]);
    // 期間を決めると、記録のない日も 0 件で
    const before = new Date(Date.parse(first) - 5 * 86_400_000).toISOString().slice(0, 10);
    await fill("期間の開始", before);
    const r = await go();
    expect(shape(r)).toEqual([before, last, days + 5, all]);
    expect(r.rows.slice(0, 5).map((x) => x[1])).toEqual([0, 0, 0, 0, 0]);
    // 日付を途中まで消しても、期間は前のまま。全部消すと空（記録のある日から）
    await side().getByLabel("期間の開始").focus();
    await page.keyboard.press("Backspace");
    await side().getByText("期間の開始が入力途中。最後まで入力か消去").waitFor();
    expect(shape(await go())).toEqual([before, last, days + 5, all]);
    await fill("期間の開始", "");
    await side().getByLabel("期間の開始").blur();
    await expect.poll(() => side().getByText("期間の開始が入力途中").count()).toBe(0);
    expect(shape(await go())).toEqual([first, last, days, all]);
  });

  it("昼夜・雲量を付ける → SQL を書く（結果の列は次の部品で選べる）。保存して開くと同じ図", async () => {
    await table("TBL_OBSERVATION");
    await part("sky", "table1");
    await part("code", "sky1");
    await fill("SQL を書く", "SELECT 昼夜, COUNT(*) AS n\nFROM 入力1\nGROUP BY 色");
    await expect.poll(() => wrong("code1")).toEqual([expect.stringContaining("色")]);
    await fill("SQL を書く", "SELECT 昼夜, COUNT(*) AS n\nFROM 入力1\nGROUP BY 1");
    await expect.poll(() => wrong("code1")).toEqual([]);
    await part("sort", "code1");
    const cols = await side().getByLabel("並べ替える列を追加").locator("option").allInnerTexts();
    expect(cols.slice(1)).toEqual(["昼夜", "n"]);
    await side().getByLabel("並べ替える列を追加").selectOption("n");
    const r = await same("SELECT CASE WHEN h >= 0 THEN '昼' WHEN h >= -6 THEN '薄明' WHEN h < -6 THEN '夜' END, COUNT(*) FROM (SELECT SUN_ELEVATION(SHAPE, IMAGE_TIME) AS h FROM TBL_OBSERVATION) GROUP BY 1");
    expect(r.columns).toEqual(["昼夜", "n"]);
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "図を保存" }).click()]);
    const saved = readFileSync((await file.path())!, "utf8");
    expect(JSON.parse(saved)).toMatchObject({ format: "mikage-sql-flow", version: 2 });
    await page.getByRole("button", { name: "図をすべて消去" }).click();
    await page.setInputFiles("input[aria-label='図を開く']", { name: "図.json", mimeType: "application/json", buffer: Buffer.from(saved) });
    await expect.poll(() => page.evaluate(() => (window as unknown as Win).__analysis.sql.flowSql.value)).toBe(r.sql);
  });

  it("ページのエラーなし", () => {
    expect(errors).toEqual([]);
  });
});
