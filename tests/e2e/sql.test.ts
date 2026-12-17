// SQL: 設定ファイルの表を SQLite で集計する。読み込み計画・サーバーでの絞り込み・覚えた答え・表とグラフ・選んだもので絞る・かんたん集計。
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { chartReady, clickMark } from "./chart";

const PAGE = pathToFileURL(join(__dirname, "..", "..", "dist", "index.html")).href;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const queries: string[] = [];
/** 模擬サーバーとページ自身のほかへ出た要求（1 つの HTML: 外から何も読まない）。 */
const outside: string[] = [];

interface Outcome { error: string; columns: string[] | null; rows: unknown[][] | null; reads: [string, number, string][] | null; selected: number }
const outcome = () => page.evaluate(() => {
  const s = (window as unknown as { __analysis: { sql: Record<string, { value: unknown }> } }).__analysis.sql;
  const r = s.result.value as { columns: string[]; rows: unknown[][]; reads: [string, number, string][] } | null;
  return { error: s.error.value as string, columns: r?.columns ?? null, rows: r?.rows ?? null, reads: r?.reads ?? null, selected: (s.selected.value as Set<number>).size } as Outcome;
});
const idle = () => page.waitForFunction(() => !(window as unknown as { __analysis: { sql: { running: { value: boolean } } } }).__analysis.sql.running.value, null, { timeout: 60_000 });

async function run(sql: string): Promise<Outcome> {
  await page.fill(".editor textarea", sql);
  queries.length = 0;
  await page.click(".sqlBar button.primary");
  await page.waitForTimeout(100);
  await idle();
  return outcome();
}

beforeAll(async () => {
  browser = await chromium.launch({ args: ["--disable-web-security"] });
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  // 問い合わせは POST のことが多いので、URL と本文の両方を見る（+ は空白）。
  page.on("request", (r) => {
    if (!/^(file|data|blob):|^http:\/\/127\.0\.0\.1:/.test(r.url())) outside.push(r.url());
    if (/\/(FeatureServer|MapServer)\/\d+\/query/.test(r.url())) queries.push(decodeURIComponent(`${r.url()}&${r.postData() ?? ""}`.replace(/\+/g, " ")));
  });
  await page.goto(PAGE);
  await page.setInputFiles("#configInput", inject("config"));
  await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
  await page.waitForFunction(() => document.getElementById("progress")!.classList.contains("hidden"), null, { timeout: 60_000 });
});
afterAll(async () => { await browser?.close(); });

describe("SQL", () => {
  it("設定ファイルの表とこのページの表が並ぶ", async () => {
    await page.click("#viewSql");
    await page.waitForSelector(".sqlNav");
    const names = await page.$$eval(".sqlNav .tbl", (t) => t.map((x) => x.textContent ?? ""));
    expect(names.some((n) => n.includes("TBL_OBSERVATION"))).toBe(true);
    expect(names.some((n) => n.includes("TBL_IMAGE_CATALOG"))).toBe(true);
    expect(await page.textContent(".sqlNav")).toContain("RECORDS");
    expect(await page.$$(".sqlNav .example")).not.toHaveLength(0);
  });

  it("読み込み計画: 日付の条件と読む列をサーバーへ送る形で見せる", async () => {
    await page.fill(".editor textarea", "SELECT KIND, COUNT(*) AS n FROM TBL_OBSERVATION WHERE IMAGE_TIME >= '2000-01-01' GROUP BY KIND");
    await page.click(".sqlBar button:has-text('読み込み計画')");
    const plan = await page.waitForSelector("dialog pre.plan");
    const text = (await plan.textContent()) ?? "";
    expect(text).toContain("TIMESTAMP '1999-12-31 00:00:00'");
    expect(text).toMatch(/読む列: \d+ \/ \d+/);
    await page.click("dialog button:has-text('閉じる')");
  });

  it("実行: 条件と列をサーバーで絞り、SQLite で集計する", async () => {
    const r = await run("SELECT KIND, COUNT(*) AS n FROM TBL_OBSERVATION WHERE IMAGE_TIME >= '2000-01-01' GROUP BY KIND ORDER BY n DESC");
    expect(r.error).toBe("");
    expect(r.columns).toEqual(["KIND", "n"]);
    expect(r.rows!.length).toBeGreaterThan(0);
    expect(r.reads![0][2]).toMatch(/サーバーで絞り込み: 条件・列/);
    const read = queries.find((q) => q.includes("outFields="));
    expect(read).toContain("TIMESTAMP '1999-12-31 00:00:00'");
    expect(read).not.toContain("outFields=*");
    expect(await page.textContent(".resultTable")).toContain("KIND");
  });

  it("同じ表をすぐ読み直すときは覚えた答えを使い、「最新にする」で忘れる", async () => {
    const r = await run("SELECT KIND, COUNT(*) AS n FROM TBL_OBSERVATION WHERE IMAGE_TIME >= '2000-01-01' GROUP BY KIND ORDER BY n DESC");
    expect(r.reads![0][2]).toContain("キャッシュ");
    expect(queries.filter((q) => q.includes("outFields="))).toHaveLength(0);
    await page.click(".sqlBar button:has-text('最新を取得')");
    const again = await run("SELECT KIND, COUNT(*) AS n FROM TBL_OBSERVATION WHERE IMAGE_TIME >= '2000-01-01' GROUP BY KIND ORDER BY n DESC");
    expect(again.reads![0][2]).not.toContain("キャッシュ");
    expect(queries.some((q) => q.includes("outFields="))).toBe(true);
  });

  it("2 つの表を結合する（小さい表から読む）", async () => {
    const r = await run("SELECT c.SENSOR_NAME, COUNT(*) AS n FROM TBL_AI_RESULT a JOIN TBL_IMAGE_CATALOG c ON c.IMG_ID = a.IMAGE_ID GROUP BY 1 ORDER BY n DESC");
    expect(r.error).toBe("");
    expect(r.rows!.length).toBeGreaterThan(0);
    expect(r.reads!.map((x) => x[0]).sort()).toEqual(["TBL_AI_RESULT", "TBL_IMAGE_CATALOG"]);
  });

  it("読み取り以外の文・2 つの文・ない列は実行しない", async () => {
    expect((await run("DELETE FROM TBL_OBSERVATION")).error).toBe("読み取り（SELECT）以外の文は実行不可");
    expect((await run("SELECT 1; SELECT 2")).error).toBe("一度に実行可能な文は 1 つ");
    const bad = await run("SELECT NOPE FROM TBL_OBSERVATION");
    expect(bad.error).toContain("NOPE");
    expect(bad.rows).toBeNull();
    expect(await page.textContent("[role=alert]")).toContain("NOPE");
  });

  it(":名前 の値を聞く", async () => {
    await page.fill(".editor textarea", "SELECT COUNT(*) AS n FROM TBL_OBSERVATION WHERE KIND LIKE :kind || '%'");
    await page.waitForSelector(".params input");
    await page.click(".sqlBar button.primary");
    expect((await outcome()).error).toContain(":kind");
    await page.fill(".params input", "船舶");
    await page.click(".sqlBar button.primary");
    await page.waitForTimeout(100);
    await idle();
    const r = await outcome();
    expect(r.error).toBe("");
    expect(Number(r.rows![0][0])).toBeGreaterThan(0);
  });

  it("ネットワーク図の点（RECORDS）を選んで絞り、図で見る", async () => {
    const r = await run("SELECT ID, KIND_NAME, LABEL, LINKS FROM RECORDS WHERE LINKS > 0 ORDER BY LINKS DESC");
    expect(r.rows!.length).toBeGreaterThan(3);
    await page.click(".resultTable tbody tr >> nth=0");
    await page.click(".resultTable tbody tr >> nth=2", { modifiers: ["Shift"] });
    expect((await outcome()).selected).toBe(3);
    await page.click(".resBar button:has-text('選択した行で絞り込み')");
    expect(await page.$$(".resultTable tbody tr.sel")).toHaveLength(3);
    await page.click(".resBar button:has-text('絞り込みを解除')");
    await page.click(".resBar button:has-text('ネットワーク図に表示')");
    await page.waitForTimeout(300);
    expect(await page.isHidden("#sqlView")).toBe(true);
    expect(await page.isVisible("#graphView")).toBe(true);
    const g = await page.evaluate(() => {
      const S = (window as unknown as { __analysis: { S: { sel: string | null; view: { byId: Map<string, unknown> }; cam: { k: number } } } }).__analysis.S;
      return { sel: S.sel, drawn: Boolean(S.sel && S.view.byId.has(S.sel)), zoom: S.cam.k };
    });
    expect(g.sel).toBe(r.rows![0][0]);
    expect(g.drawn).toBe(true); // 図に描かれている（S.shown に足すだけでなく図を作り直す）
    expect(g.zoom).toBeGreaterThan(0.1); // 隠れていた図の大きさ 0 で寄せない
    await page.click("#viewSql");
  });

  it("グラフ: 結果に合う形で描き、押した棒の行を選ぶ", async () => {
    await run("SELECT KIND_NAME, COUNT(*) AS n FROM RECORDS GROUP BY 1 ORDER BY 2 DESC");
    await page.click(".resBar button:has-text('グラフ')");
    await chartReady(page, ".chartPane");
    expect(await page.$eval(".chartBar select", (s) => (s as HTMLSelectElement).value)).toBe("bar");
    expect(await page.getAttribute(".chartPane .echart", "data-kind")).toBe("bar");
    await clickMark(page, ".chartPane", "v0", 0);
    expect((await outcome()).selected).toBe(1);
    // Ctrl で 2 つ目を足し、何もないところを押すと外れる
    await clickMark(page, ".chartPane", "v0", 1, true);
    expect((await outcome()).selected).toBe(2);
    const box = (await page.locator(".chartPane .echart").boundingBox())!;
    await page.mouse.click(box.x + box.width - 20, box.y + 4);
    expect((await outcome()).selected).toBe(0);
    await page.click(".resBar button:has-text('表')");
  });

  it("かんたん集計: 表と結合を選ぶと SQL ができ、実行できる", async () => {
    await page.click(".sqlBar button:has-text('簡易集計')");
    await page.selectOption(".builder select >> nth=0", "TBL_AI_RESULT");
    await page.click(".builder button:has-text('結合を追加')");
    await page.selectOption(".builder .row:nth-child(2) select >> nth=0", "TBL_IMAGE_CATALOG");
    const sql = await page.textContent(".builder pre.preview");
    expect(sql).toContain('FROM "TBL_AI_RESULT" AS t0');
    expect(sql).toContain('JOIN "TBL_IMAGE_CATALOG" AS t1 ON t0."IMAGE_ID" = t1."IMG_ID"');
    await page.click(".sqlBar button.primary");
    await page.waitForTimeout(100);
    await idle();
    const r = await outcome();
    expect(r.error).toBe("");
    expect(r.columns).toContain("件数");
    await page.click(".sqlBar button:has-text('SQL')");
  });

  it("ページのエラーがなく、外へは何も読みに行かない", () => {
    expect(errors).toEqual([]);
    expect(outside).toEqual([]);
  });
});
