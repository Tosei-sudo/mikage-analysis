// 増減の要因: 数値・グラフ・表の値の右クリックから開き、値ごとの増減・たどる・比べる相手・ほかのパネルの選択・パネルとして残す。
// データは日付を今日から数えて作る（日付は UTC でそろえる）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { markPoint } from "./chart";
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

type Dash = Record<string, { value: unknown } & ((...a: unknown[]) => unknown)>;
type Win = { __analysis: { S: { cfg: unknown }; dash: Dash } };
type PanelLike = { id: string; kind: string; title: string; data: string; link: string; view?: { part: string; opts?: Record<string, unknown> } };

function start(): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config"), "--time-zone", "utc"], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

// 90 日の記録（1 日に画像 1 枚）。30 日前までは 1 日 3 件、その後は千葉港が増えて 1 日 6 件（前の 30 日 90 件 → 直近 30 日 180 件）
const RECORDS = `WITH RECURSIVE d(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM d WHERE i < 89), k(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM k WHERE n < 6)
SELECT i * 10 + n AS ID, date('now', '-' || i || ' days') || ' 10:00:00' AS DAY, 'IMG' || i AS IMAGE_ID, CASE WHEN n <= 2 THEN '東京港' ELSE '千葉港' END AS 地名,
  CASE n WHEN 2 THEN '船舶 > 支援船' WHEN 1 THEN '船舶 > 貨物船' WHEN 4 THEN '船舶 > 貨物船' ELSE '船舶 > コンテナ船' END AS 種別,
  CASE WHEN n IN (2, 5, 6) THEN '荷役' ELSE '停泊' END AS 活動, 'u' || (i % 2) AS 記録者, 100.5 + n AS 全長, 'メモ ' || i || '-' || n AS 備考
FROM d, k WHERE n <= 3 OR i < 30`;

const count = (m: Record<string, unknown> = {}) => ({ group: "", time: "", measure: "count", of: "", split: "", ...m });
const panels = () => page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: PanelLike[] }).panels);
const put = (p: Record<string, unknown>) => page.evaluate((p) => {
  const d = (window as unknown as Win).__analysis.dash;
  d.putPanel({ ...(d.blankPanel(p.kind) as Record<string, unknown>), data: "観測記録", ...p });
}, p);

const DIALOG = ".dashFactors";
/** 計算し終わるまで待つ。 */
const done = (scope = DIALOG) => page.waitForSelector(`${scope} .factors[aria-busy=false]`, { timeout: 30_000 });
const sentence = async (scope = DIALOG) => { await done(scope); return (await page.textContent(`${scope} .factorSentence`))!.trim(); };
const rows = (scope = DIALOG) => page.$$eval(`${scope} .factorRow`, (els) => els.map((e) => [...e.querySelectorAll("[role=cell]")].map((c) => c.textContent!.trim()).join(" ")));
const columns = (scope = DIALOG) => page.$$eval(`${scope} .factorColumn`, (els) => els.map((e) => [...e.children].map((c) => c.textContent).filter(Boolean).join(" ")));
const crumbs = (scope = DIALOG) => page.textContent(`${scope} .factorCrumbs`);
const press = async (name: string, scope = DIALOG) => { await page.click(`${scope} .factorRow:has-text("${name}")`); await done(scope); };
const openItem = async () => { await page.click("[role=menuitem]:has-text('増減の要因を見る')"); await page.waitForSelector(DIALOG); await done(); };
const close = async () => { await page.keyboard.press("Escape"); await page.waitForSelector(DIALOG, { state: "detached" }); };

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => { const write = notARead(r); if (write) writes.push(write); });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
  await page.evaluate((text) => {
    (window as unknown as Win).__analysis.dash.setDataDefs([{ name: "観測記録", lang: "sql", text, key: "ID", time: "DAY" }], []);
  }, RECORDS);
  await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).some((x) => x.state === "done"), null, { timeout: 60_000 });
  await page.evaluate(() => { (window as unknown as Win).__analysis.dash.period.value = "30d"; });
  await put({ id: "n", kind: "number", title: "観測記録", x: 0, y: 0, w: 3, h: 3, build: count(), number: { value: "", reference: "", unit: "件" }, compare: "prev" });
  await put({ id: "k", kind: "chart", title: "種別ごと", x: 3, y: 0, w: 5, h: 5, build: count({ group: "種別" }) });
  await put({ id: "w", kind: "chart", title: "日ごと", x: 8, y: 0, w: 4, h: 5, build: count({ group: "DAY", time: "day" }), chart: { kind: "bar", x: "DAY", ys: ["件数"], color: "" } });
  await put({ id: "t", kind: "table", title: "記録者ごと", x: 0, y: 3, w: 3, h: 3, build: count({ group: "記録者" }) });
  await put({ id: "a", kind: "number", title: "平均の全長", x: 0, y: 6, w: 3, h: 2, build: count({ measure: "avg", of: "全長" }) });
  await page.waitForFunction(() => {
    const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
    return ["n", "k", "w", "t", "a"].every((id) => r[id] && r[id].state !== "running");
  }, null, { timeout: 60_000 });
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("増減の要因", () => {
  it("数値の右クリックから: 値ごとの増減・撮像の影響・内訳がいちばん変わった列", async () => {
    await page.click("[data-panel=n] .number", { button: "right" });
    expect(await page.textContent("[role=menu]")).toContain("観測記録 = 180 件");
    await openItem();
    expect(await sentence()).toBe("観測記録は 90 件から 180 件へ、90 件の増加。増えた分の 100% は千葉港（前の期間では全体の 33%）。");
    expect(await rows()).toEqual(["千葉港 +90 30 → 120", "東京港 ±0 60 → 60"]);
    expect(await page.$$eval(`${DIALOG} .factorBar`, (els) => els.map((e) => e.hasAttribute("data-chance")))).toEqual([false, false, true, false]);
    const list = await columns();
    expect(list[0]).toBe("地名 33%");
    expect(list).toContain("記録者 揺れの範囲");
    // 元の列（日時・ID・備考）では自動で分けない
    expect(list.join()).not.toMatch(/ID|備考|DAY/);
    expect(await page.textContent(`${DIALOG} .factorImages`)).toMatch(/画像が増えた分 ±0 件（30 → 30 枚）.*画像 1 枚あたりの記録が増えた分 \+90 件（3 → 6 件）/);
  });

  it("行を押すとその中の要因へ、パンくずで戻る。列を選んで分ける", async () => {
    await press("千葉港");
    expect(await sentence()).toBe("千葉港の観測記録は 30 件から 120 件へ、90 件の増加。増えた分の 67% は荷役（前の期間では 0 件）。");
    expect(await crumbs()).toContain("すべて千葉港活動ごと");
    await page.click(`${DIALOG} .factorColumn:has-text("種別")`);
    await page.waitForSelector(`${DIALOG} .factorCrumbs:has-text("種別ごと")`);
    expect(await rows()).toEqual(["コンテナ船 +60 30 → 90", "貨物船 +30 0 → 30"]);
    await press("コンテナ船");
    expect(await sentence()).toContain("千葉港・コンテナ船の観測記録は 30 件から 90 件へ");
    await page.click(`${DIALOG} .factorCrumbs button:has-text("千葉港")`);
    await page.waitForSelector(`${DIALOG} .factorSentence:has-text("千葉港の観測記録は 30 件から 120 件へ")`);
    await page.click(`${DIALOG} .factorCrumbs button:has-text("すべて")`);
    await page.waitForSelector(`${DIALOG} .factorSentence:has-text("90 件から 180 件へ")`);
    // 種類の多い列も、選べば分けられる（多い値は「ほか」に。押すとすべて）
    await page.selectOption(`${DIALOG} [aria-label="他の列で分ける"]`, "備考");
    await page.waitForSelector(`${DIALOG} .factorRow:has-text("ほか 262 種類")`);
    await page.click(`${DIALOG} .factorColumn:has-text("地名")`);
    await page.waitForSelector(`${DIALOG} .factorCrumbs:has-text("地名ごと")`);
  });

  it("比べる相手を変える。前の期間に記録がないとき", async () => {
    await page.selectOption(`${DIALOG} [aria-label="比較の対象"]`, "year");
    await page.waitForSelector(`${DIALOG} .factorSpan:has-text("前の年")`);
    await page.waitForSelector(`${DIALOG} .factorSentence:has-text("0 件から 180 件へ、180 件の増加。いちばん増えたのは")`);
    expect(await page.$(`${DIALOG} .factorImages`)).toBeNull();
    await page.selectOption(`${DIALOG} [aria-label="比較の対象"]`, "prev");
    await page.waitForSelector(`${DIALOG} .factorSentence:has-text("90 件から 180 件へ")`);
    await page.click(`${DIALOG} button:has-text("現在の期間の元の記録を表示")`);
    await page.waitForSelector("[role=dialog]:has-text('データ「観測記録」の 180 件（今の期間')");
    // 窓が出た瞬間（フォーカスが移る前）の Escape は、下の「増減の要因」の窓に届く: 移ってから押す
    await page.waitForFunction(() => document.activeElement?.closest("[role=dialog]")?.textContent?.includes("データ「観測記録」の 180 件"));
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok))));
    await page.keyboard.press("Escape");
    await page.waitForSelector("[role=dialog]:has-text('データ「観測記録」の 180 件')", { state: "detached" });
    expect(await page.$(DIALOG)).not.toBeNull();
    await close();
  });

  it("グラフの棒・表のマスの右クリックから。平均では出さない", async () => {
    // いちばん多い種別（コンテナ船）
    const at = await markPoint(page, "[data-panel=k]");
    await page.mouse.click(at.x, at.y, { button: "right" });
    await openItem();
    expect(await sentence()).toContain("コンテナ船の件数は 30 件から 90 件へ、60 件の増加");
    await close();
    // 日ごとの棒は、その日と前の日
    const day = await markPoint(page, "[data-panel=w]", "v0", 10);
    await page.mouse.click(day.x, day.y, { button: "right" });
    await openItem();
    expect(await sentence()).toContain("件数は 6 件で、増減なし");
    await close();
    await page.click("[data-panel=t] td:has-text('u1')", { button: "right" });
    await openItem();
    expect(await sentence()).toContain("u1の件数は 45 件から 90 件へ");
    await close();
    await page.click("[data-panel=a] .number", { button: "right" });
    await page.waitForSelector("[role=menuitem]:has-text('元の記録を見る')");
    expect(await page.$("[role=menuitem]:has-text('増減の要因を見る')")).toBeNull();
    await page.keyboard.press("Escape");
  });

  it("パネルとして残す: 見ていた段と列のまま。ほかのパネルの選択で計算し直し、編集で決め方を変える", async () => {
    await page.click("[data-panel=n] .number", { button: "right" });
    await openItem();
    await press("千葉港");
    await page.click(`${DIALOG} .factorColumn:has-text("種別")`);
    await page.waitForSelector(`${DIALOG} .factorCrumbs:has-text("種別ごと")`);
    await page.click(`${DIALOG} .factorKeep`);
    await page.waitForSelector(DIALOG, { state: "detached" });
    const kept = (await panels()).find((p) => p.view?.part === "factors")!;
    expect(kept).toMatchObject({ kind: "view", title: "千葉港の観測記録の増減の要因", data: "観測記録", link: "filter" });
    expect(kept.view!.opts).toEqual({ name: "観測記録", unit: "件", column: "種別", path: [{ column: "地名", values: ["千葉港"] }] });
    const box = `[data-panel="${kept.id}"]`;
    expect(await sentence(box)).toContain("千葉港の観測記録は 30 件から 120 件へ");
    expect(await rows(box)).toEqual(["コンテナ船 +60 30 → 90", "貨物船 +30 0 → 30"]);
    // 見ている間にたどっても、残した決め方は変わらない
    await press("コンテナ船", box);
    expect(await sentence(box)).toContain("コンテナ船の観測記録は 30 件から 90 件へ");
    expect((await panels()).find((p) => p.id === kept.id)!.view).toEqual(kept.view);
    await page.click(`${box} .factorCrumbs button:has-text("千葉港")`);
    // ほかのパネルの選択（記録者 u1）で、数え直す
    await page.click("[data-panel=t] td:has-text('u1')");
    await page.waitForSelector(`${box} .factorSentence:has-text("千葉港の観測記録は 15 件から 60 件へ")`);
    await page.click("[data-panel=t] td:has-text('u1')");
    await page.waitForSelector(`${box} .factorSentence:has-text("30 件から 120 件へ")`);
    // 編集: 合計・分ける列は自動・条件を外す
    await page.click(`${box} button[aria-label*="の操作"]`);
    await page.click("[role=menuitem]:has-text('編集…')");
    await page.selectOption("select[aria-label='集計する値']", "全長");
    await page.selectOption("select[aria-label='分ける列']", "");
    await page.click("button:has-text('条件を解除')");
    await page.click("#panelApply");
    await page.waitForSelector(`${box} .factorSentence:has-text("全長の合計は")`);
    expect((await panels()).find((p) => p.id === kept.id)!.view!.opts).toEqual({ measure: "sum", of: "全長" });
    // 前 30 日 × (101.5 + 102.5 + 103.5)、今 30 日 × (101.5 + … + 106.5)
    expect(await sentence(box)).toContain("全長の合計は 9,225 から 18,720 へ");
  });

  it("クロス集計表のますと、分けて並べたグラフの名前の右クリックから。平均のますでは出さない", async () => {
    await page.evaluate(() => { const d = (window as unknown as Win).__analysis.dash; d.clearSelection(); d.period.value = "30d"; });
    const kind = { column: "種別", time: "" };
    await put({ id: "x", kind: "cross", title: "種別 × 活動", x: 0, y: 20, w: 6, h: 5, build: null,
      cross: { rows: [{ ...kind, depth: 1 }, kind], cols: [{ column: "活動", time: "" }], values: [{ measure: "count", of: "" }, { measure: "avg", of: "全長" }], subtotal: true, total: true, heat: true, sort: "total", show: "value", how: "prev" } });
    await put({ id: "f", kind: "chart", title: "日ごと", x: 6, y: 20, w: 6, h: 5, build: count({ group: "DAY", time: "day" }), chart: { kind: "line", x: "DAY", ys: ["件数"], color: "" }, facet: { column: "種別", sort: "total", axis: "same", max: 12 } });
    await page.waitForFunction(() => { const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>; return ["x", "f"].every((id) => r[id]?.state === "done"); }, null, { timeout: 30_000 });
    const cell = (row: string, col: number) => page.locator(`[data-panel=x] .crossPanel tr:has(th:text-is("${row}")) td`).nth(col);
    // 列は 荷役（件数・平均）・停泊（件数・平均）・合計
    await cell("貨物船", 2).click({ button: "right" });
    await openItem();
    expect(await sentence()).toContain("件数は 30 件から 60 件へ、30 件の増加");
    await close();
    // 小計は、分類の上の段だけで
    await page.locator("[data-panel=x] .crossPanel th:has-text('船舶')").first().click({ button: "right" });
    await openItem();
    expect(await sentence()).toContain("件数は 90 件から 180 件へ");
    await close();
    await cell("貨物船", 3).click({ button: "right" });
    await page.waitForSelector("[role=menuitem]:has-text('元の記録を見る')");
    expect(await page.$("[role=menuitem]:has-text('増減の要因を見る')")).toBeNull();
    await page.keyboard.press("Escape");
    await page.locator("[data-panel=f] .facetName:has-text('コンテナ船')").click({ button: "right" });
    await openItem();
    expect(await sentence()).toContain("コンテナ船の件数は 30 件から 90 件へ、60 件の増加");
    await close();
  });

  it("書き込み・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
