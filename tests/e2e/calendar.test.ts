// ダッシュボードのパネル「カレンダー」（2026-12-19）: MIKAGE の表から 1 押しでレイヤーを重ね、月・週・日を切り替え、
// 予定を押してほかのパネルと連動、見ている期間で上の欄の期間を決める。MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を
// MIKAGE なしで立てたもの）から開く。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];

function start(): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok(m[0]);
    });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}

type Sel = { panel: string; data: string; where: string };
type R = Record<string, { state: string; error?: string; marked?: Set<number>; answer?: { columns: string[]; rows: unknown[][] } }>;
type Dash = {
  results: { value: R }; selections: { value: Sel[] }; period: { value: string };
  blankPanel(kind: string): Record<string, unknown>; putPanel(p: Record<string, unknown>): void;
};
type Win = { __analysis: { S: { cfg: unknown }; dash: Dash } };
const results = () => page.evaluate(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value;
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { state: v.state, error: v.error, rows: v.answer?.rows.length ?? -1, marked: v.marked?.size ?? 0 }]));
});
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
const selections = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.selections.value.map((s) => ({ data: s.data, where: s.where })));
const period = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.period.value);
const cal = () => page.locator("section[data-kind=calendar]");
const events = (layer: string) => cal().locator(`.calEvent[data-group$="~${layer}"]:visible`);

/** レイヤーの予定が見えるまで前の月・週へ（見本のデータは今の前後数日）。 */
async function showLayer(layer: string) {
  for (let i = 0; i < 3 && !(await events(layer).count()); i++) {
    await cal().locator("button[aria-label=前へ]").click();
    await page.waitForTimeout(300);
  }
  expect(await events(layer).count(), layer).toBeGreaterThan(0);
}

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("カレンダー", () => {
  it("「予定のカレンダー」で MIKAGE の表を選び、1 押しでレイヤーを重ねる", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addCalendar");
    await page.waitForSelector("#calendarAdd");
    // はじめはイベント・撮像依頼・撮像予定・衛星の障害（設定ファイルにある表だけ）
    for (const id of ["event", "request", "shot", "outage"]) expect(await page.locator(`#calPreset-${id}`).getAttribute("aria-checked"), id).toBe("true");
    expect(await page.locator("#calPreset-images").getAttribute("aria-checked")).toBe("false");
    await page.click("#calPreset-images");
    await page.click("#calendarAdd");
    await cal().locator(".calLayers").waitFor({ timeout: 30_000 });
    await settled();
    const r = await results();
    const ids = Object.keys(r);
    expect(ids.some((k) => k.endsWith("~request")) && ids.some((k) => k.endsWith("~shot")) && ids.some((k) => k.endsWith("~outage")) && ids.some((k) => k.endsWith("~images"))).toBe(true);
    expect(Object.values(r).filter((x) => x.state === "error")).toEqual([]);
    const layers = await cal().locator(".calLayers input[type=checkbox]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    expect(layers).toEqual(["イベントを表示", "撮像依頼を表示", "撮像予定を表示", "衛星の障害を表示", "画像（日ごとの枚数）を表示"]);
    // 撮像依頼は今を含む期間の帯（区分で色分けの凡例）
    expect(await events("request").count()).toBeGreaterThan(0);
    expect(await cal().locator(".calLayers").innerText()).toContain("定点");
    expect(await cal().locator(".calProblem").count()).toBe(0);
  });

  it("月・週・日を切り替える（週は日付の範囲、日付を押すとその日）", async () => {
    const view = (label: string) => cal().locator(`.calViews button:has-text('${label}')`);
    expect(await view("月").getAttribute("aria-pressed")).toBe("true");
    expect(await cal().locator(".calTitle").innerText()).toMatch(/^\d{4}年\d{1,2}月$/);
    await view("週").click();
    await expect.poll(() => cal().locator(".calTitle").innerText()).toMatch(/^\d{4}年\d{1,2}月\d{1,2}日〜/);
    expect(await view("週").getAttribute("aria-pressed")).toBe("true");
    // 週・日は終日の欄に帯（撮像依頼は今を含む）
    expect(await events("request").count()).toBeGreaterThan(0);
    await view("日").click();
    await expect.poll(() => cal().locator(".calTitle").innerText()).toMatch(/^\d{4}年\d{1,2}月\d{1,2}日$/);
    await view("月").click();
    await expect.poll(() => view("月").getAttribute("aria-pressed")).toBe("true");
    // 日付を押すとその日の「日」
    await cal().locator("[role=cell] [role=link][aria-label$='月15日']").first().click();
    await expect.poll(() => view("日").getAttribute("aria-pressed")).toBe("true");
    expect(await cal().locator(".calTitle").innerText()).toMatch(/月15日$/);
    await view("月").click();
    await cal().locator("button:has-text('今日')").click();
  });

  it("予定に重ねると記録の中身、押すとその記録を選び、ほかのパネルを絞る", async () => {
    // 撮像依頼の一覧のパネル（データ「撮像依頼」。ほかの選択で絞り込む）
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.putPanel({ ...d.blankPanel("table"), title: "依頼の一覧", data: "撮像依頼", x: 8, y: 0, w: 4, h: 8 });
    });
    await settled();
    const table = Object.entries(await results()).find(([k, v]) => !k.includes("~") && v.rows >= 3);
    expect(table).toBeTruthy();
    const all = table![1].rows;
    const ev = events("request").first();
    expect(await ev.getAttribute("title")).toMatch(/^撮像依頼: .+\nOBJECTID: \d+\nREQ_ID: /);
    await ev.click();
    await settled();
    expect((await selections()).map((s) => s.data)).toEqual(["撮像依頼"]);
    expect((await selections())[0].where).toContain("REQ_ID");
    expect((await results())[table![0]].rows).toBe(1);
    expect(all).toBeGreaterThan(1);
    // 選んだ予定は枠、ほかは薄く。記録の窓
    expect(await cal().locator(".calEvent.calMarked").count()).toBeGreaterThan(0);
    expect(await cal().locator(".calEvent.calDim").count()).toBeGreaterThan(0);
    await expect.poll(() => cal().locator(".calPopup").innerText()).toContain("REQ_NAME");
    await cal().locator(".calPopup button[aria-label=閉じる]").click();
    expect(await cal().locator(".calPopup").count()).toBe(0);
    // 画像の日ごとの枚数を押すと、その日の画像（日付の頭で）を選ぶ。撮像依頼の選択は外す
    await showLayer("images");
    expect(await events("images").first().innerText()).toMatch(/画像 \d+ 枚/);
    await events("images").first().click();
    await settled();
    const sel = await selections();
    expect(sel.map((s) => s.data)).toEqual(["画像"]);
    expect(sel[0].where).toMatch(/substr\("ACQ_TIME", 1, 10\) = '\d{4}-\d{2}-\d{2}'/);
    await page.click("button:has-text('すべて解除')");
    await settled();
    expect(await cal().locator(".calEvent.calDim").count()).toBe(0);
    await cal().locator("button:has-text('今日')").click();
  });

  it("レイヤーのチェックで出す・隠す", async () => {
    const box = cal().locator("input[aria-label=撮像依頼を表示]");
    await box.uncheck();
    await expect.poll(() => events("request").count()).toBe(0);
    // 出し直すと描き直すまで少しかかる（すぐ数えると 0 のことがある）
    await box.check();
    await expect.poll(() => events("request").count()).toBeGreaterThan(0);
  });

  it("見ている期間でほかのパネルを絞る（月を送ると上の欄の期間も。期間の欄で選ぶとその日へ）", async () => {
    await page.click("[data-kind=calendar] button[aria-label^=パネル]");
    await page.click("[role=menuitem]:has-text('編集…')");
    await page.waitForSelector("[role=dialog] .calMain");
    await page.click("[role=dialog] label:has-text('表示中の期間で他のパネルを絞り込む')");
    await page.click("#panelApply");
    await expect.poll(period).toMatch(/^\d{4}-\d{2}-01~\d{4}-\d{2}-\d{2}$/);
    const first = await period();
    expect(await page.locator(".dashPeriod").count()).toBe(1);
    await cal().locator("button[aria-label=次へ]").click();
    await expect.poll(period).not.toBe(first);
    const next = await period();
    expect(next > first).toBe(true);
    // 上の欄の「今日」: カレンダーは今日の月へ（期間は「今日」のまま）
    await page.click(".dashPeriod button:has-text('今日')");
    await expect.poll(period).toBe("today");
    await expect.poll(() => cal().locator(".calTitle").innerText()).toBe(first.slice(0, 7).replace(/^(\d{4})-0?(\d+)$/, "$1年$2月"));
    expect(await period()).toBe("today");
    // カレンダー自身は期間で絞らない（撮像依頼は 3 件のまま）
    await settled();
    const r = await results();
    const req = Object.entries(r).find(([k]) => k.endsWith("~request"))![1];
    expect(req.rows).toBeGreaterThanOrEqual(3);
  });

  it("書き込みの要求・画面のエラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
