// ダッシュボードの MIKAGE の部品（表示、2026-12-19）: 動静表（個体 × 日・週・月、在・消失・不在・不可）・個体・分類のカード・
// 観測記録の地図（MIKAGE と同じ印）。どれも押すとその記録を選び、ほかのパネルが絞られる。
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

/**
 * 8 個体 × 30 日（今日まで）のうち 160 件: 個体 1〜5 は個体 ID つき。分類は 船舶 > 貨物船（1・3・6）・船舶 > 支援船（2・5・7）・
 * 航空機 > 哨戒機（4・8）。日 d・個体 k で、d % 9 = k % 9 は不可（雲）、(d + 2k) % 7 が 5・6 はいない、ほかは在（停泊・航行・荷役）。
 */
// 日付は日本時間の今日まで（SQLite の 'now' は UTC なので 9 時間足す。足さないと日本時間の 0〜9 時に今日の列がない）
const DEMO = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 239),
v AS (SELECT i, i % 8 + 1 AS k, i / 8 AS d FROM n)
SELECT i + 1 AS OBJECTID, 'OBS-' || (i + 1) AS OBS_ID,
  CASE WHEN k <= 5 THEN 'M-' || k END AS MEMBER_ID,
  'T-' || k AS OBJECT_ID,
  CASE k WHEN 1 THEN 'あさひ丸' WHEN 2 THEN 'しらせ' WHEN 3 THEN '第三海洋丸' WHEN 4 THEN 'はやぶさ' WHEN 5 THEN 'みずほ' WHEN 6 THEN '貨物船-6' WHEN 7 THEN '支援船-7' ELSE '哨戒機-8' END AS OBJECT_NAME,
  CASE WHEN k IN (1, 3, 6) THEN '船舶 > 貨物船' WHEN k IN (2, 5, 7) THEN '船舶 > 支援船' ELSE '航空機 > 哨戒機' END AS KIND,
  strftime('%Y-%m-%d 10:00:00', 'now', '+9 hours', '-' || (29 - d) || ' days') AS IMAGE_TIME,
  CASE WHEN d % 9 = k % 9 THEN NULL WHEN (d + 2 * k) % 7 IN (5, 6) THEN 0 ELSE 1 END AS PRESENT,
  CASE WHEN d % 9 = k % 9 THEN '雲' END AS UNSEEN_REASON,
  CASE WHEN d % 9 = k % 9 OR (d + 2 * k) % 7 IN (5, 6) THEN NULL WHEN (d + k) % 3 = 1 THEN '停泊' WHEN (d + k) % 3 = 2 THEN '航行' ELSE '荷役' END AS ACTIVITY,
  60 + k * 15 AS LENGTH_M, 10 + k AS WIDTH_M, (k * 40 + d * 5) % 360 AS HEADING,
  'IMG-' || strftime('%Y%m%d', 'now', '+9 hours', '-' || (29 - d) || ' days') AS IMAGE_NAME,
  CASE d % 3 WHEN 0 THEN 'WorldView-3' WHEN 1 THEN 'ASNARO-2' ELSE 'Sentinel-1A' END AS SATELLITE,
  printf('POINT (%.5f %.5f)', 139.65 + (k % 4) * 0.006 + (d % 5) * 0.0004, 35.29 + (k / 4) * 0.005 + (d % 3) * 0.0003) AS SHAPE
FROM v WHERE (d + k) % 3 != 0`;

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

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
type Sel = { panel: string; label: string; where: string };

const selections = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.selections.value as Sel[]);
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });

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
  await page.evaluate((text) => (window as unknown as Win).__analysis.dash.create([], [{ name: "観測", lang: "sql", text, key: "OBS_ID" }]), DEMO);
  await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>)["観測"]?.state === "done", null, { timeout: 60_000 });
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

const panel = (title: string) => page.locator(`section[data-panel][aria-label="${title}"]`);
/** 動静表のますの状態の数。 */
const cellStates = () => panel("動静表").locator(".presenceCell").evaluateAll((xs) => xs.reduce<Record<string, number>>((m, x) => {
  const s = (x as HTMLElement).dataset.state!;
  m[s] = (m[s] ?? 0) + 1;
  return m;
}, {}));
const today = () => page.evaluate(() => new Date(Date.now() + 9 * 3600000).getUTCDate());

describe("MIKAGE の部品（動静表・個体・分類のカード・観測記録の地図）", () => {
  it("パネルを追加 ▸ MIKAGE ▸ 動静表: 観測記録の列の見当（在不在 PRESENT・個体 MEMBER_ID・モノ OBJECT_ID）", async () => {
    await page.click("#dashAddPanel");
    await page.click("[role=menuitem].mikagePart:has-text('動静表')");
    expect(await page.locator("select[aria-label=在不在の列] option:checked").innerText()).toBe("在不在: 自動（PRESENT）");
    expect(await page.locator("select[aria-label='個体 IDの列'] option:checked").innerText()).toBe("個体 ID: 自動（MEMBER_ID）");
    await page.click("#panelApply");
    for (const label of ["個体・分類のカード", "観測記録の地図"]) {
      await page.click("#dashAddPanel");
      await page.click(`[role=menuitem].mikagePart:has-text('${label}')`);
      await page.click("#panelApply");
    }
    await page.evaluate(() => { (window as unknown as Win).__analysis.dash.editing.value = false; });
    await settled();
  });

  it("動静表: 行は個体（分類でまとめる）、列は日。在・消失・不在・不可は MIKAGE と同じ決め方、今日の列まで", async () => {
    expect((await panel("動静表").locator(".presenceGroup th").allInnerTexts()).map((x) => x.replace(/\s+/g, ""))).toEqual(["船舶>貨物船3", "船舶>支援船3", "航空機>哨戒機2"]);
    expect(await panel("動静表").locator(".presenceName").allInnerTexts()).toEqual(["あさひ丸", "貨物船-6", "第三海洋丸", "しらせ", "みずほ", "支援船-7", "はやぶさ", "哨戒機-8"]);
    expect(await cellStates()).toEqual({ 在: 101, 不可: 20, 消失: 29, 不在: 10 });
    const heads = await panel("動静表").locator("thead tr:nth-child(2) th").allInnerTexts();
    expect(heads.length).toBe(30);
    expect(heads[heads.length - 1]).toBe(String(await today()));
    expect(await panel("動静表").locator(".presenceLegend").innerText()).toContain("消失");
  });

  it("個体を押すと、その個体の記録を選ぶ（選択は個体の名前、カードは 1 枚の大きなカード）", async () => {
    expect(await panel("個体のカード").locator(".obsCard").count()).toBe(8);
    await panel("動静表").locator(".presenceName", { hasText: "しらせ" }).click();
    await settled();
    expect((await selections()).map((s) => s.label)).toEqual(["しらせ"]);
    const card = panel("個体のカード").locator(".obsCard");
    expect(await card.count()).toBe(1);
    const text = await card.innerText();
    expect(text).toContain("船舶 > 支援船");
    expect(text).toMatch(/記録\s+16 件/);
    expect(text).toContain("最後の確認");
    await page.click("text=すべて解除");
    await settled();
  });

  it("ますを押すと、その日の記録を選ぶ（選択は「名前 日」）。週ごとにも切り替えられる", async () => {
    const cell = panel("動静表").locator(".presenceCell[data-state=消失]").first();
    const title = (await cell.getAttribute("title"))!.split("\n")[0];
    await cell.click();
    await settled();
    const sel = await selections();
    expect(sel.map((s) => s.label)).toEqual([title.replace(/\s+/, " ")]);
    expect(await panel("個体のカード").locator(".obsCard").count()).toBe(1);
    await page.click("text=すべて解除");
    await settled();
    await panel("動静表").getByRole("radio", { name: "週" }).click();
    const weeks = await panel("動静表").locator("thead tr:nth-child(2) th").allInnerTexts();
    expect(weeks.length).toBeGreaterThanOrEqual(5);
    expect(weeks.every((w) => /^\d+\/\d+$/.test(w))).toBe(true);
  });

  it("活動の色: 動静表の凡例・ますと個体のカードで同じ活動は同じ色。個体を選んで絞り込んでも変わらない", async () => {
    await panel("動静表").getByRole("radio", { name: "日" }).click();
    /** 活動 → 色（同じ活動に 2 色あれば両方）。 */
    const colors = () => page.evaluate(() => {
      const out: Record<string, Record<string, string[]>> = { 凡例: {}, ます: {}, カード: {} };
      const put = (where: string, act: string, x: Element) => {
        const c = getComputedStyle(x).backgroundColor;
        const list = (out[where][act] ??= []);
        if (!list.includes(c)) list.push(c);
      };
      for (const x of document.querySelectorAll(".presenceLegend > span")) if (!/消失|不在|不可/.test(x.textContent!)) put("凡例", x.textContent!, x.firstElementChild!);
      for (const x of document.querySelectorAll(".presenceCell[data-state=在]")) put("ます", x.getAttribute("aria-label")!.split(" ").pop()!, x);
      for (const x of document.querySelectorAll(".obsCard")) {
        for (const s of x.querySelectorAll("dl:first-of-type dd > span")) put("カード", s.textContent!.split(" ")[0], s.firstElementChild!);
        const state = x.querySelector(".cardState")!;
        if (!/消失|不在|不可/.test(state.textContent!)) put("カード", state.textContent!, state.firstElementChild!);
      }
      return out;
    });
    const all = await colors();
    expect(Object.keys(all.凡例).sort()).toEqual(["停泊", "航行"].sort());
    expect(new Set(Object.values(all.凡例).flat()).size).toBe(2);
    expect(all.ます).toEqual(all.凡例);
    expect(all.カード).toEqual(all.凡例);
    for (const name of ["しらせ", "はやぶさ"]) {
      await panel("動静表").locator(".presenceName", { hasText: name }).click();
      await settled();
      expect(await panel("個体のカード").locator(".obsCard").count()).toBe(1);
      const one = await colors();
      expect(one.凡例).toEqual(all.凡例);
      expect(Object.keys(one.カード).length).toBeGreaterThan(1);
      for (const [act, c] of Object.entries(one.カード)) expect([act, c]).toEqual([act, all.凡例[act]]);
      await page.click("text=すべて解除");
      await settled();
    }
  });

  it("観測記録の地図: MIKAGE と同じ印（凡例に大分類と消失・不在・不可）", async () => {
    const text = await panel("観測記録の地図").innerText();
    expect(text).toContain("船舶");
    expect(text).toContain("航空機");
    expect(text).toContain("◇ 消失・不在");
    expect(text).toContain("? 不可");
  });

  it("読むだけ・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
