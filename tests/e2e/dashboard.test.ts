// ダッシュボード（MIKAGE から開く）: MIKAGE の窓口（QGIS_SKYWATCH の mikage/core/dashboards.py を MIKAGE なしで立てたもの）が
// 表 TBL_DASHBOARD（模擬サーバーの Dashboards）を読み書きする。ページは mikage/dashboards に頼むだけ（ArcGIS へは query のみ）。
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;
let url = "";
let port = 0;
const errors: string[] = [];
/** ページが ArcGIS へ直接送った要求と、query 以外の要求（ないはず）。 */
const writes: string[] = [];

// 式から外へ送れないことを確かめる手元のサーバー
let trap: Server;
let trapPort = 0;
const trapped: string[] = [];

function start(): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/\S+\//);
      if (m) ok(m[0]);
    });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}

type Dash = Record<string, { value: unknown; peek?: () => unknown } & ((...a: unknown[]) => unknown)>;
type Win = { __analysis: { S: { cfg: unknown }; dash: Dash; sql: Dash } };

async function ready(p: Page): Promise<void> {
  await p.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
}

/** パネルを問い終えるまで待つ。 */
async function settled(p: Page): Promise<void> {
  await p.waitForFunction(() => {
    const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
    return Object.values(r).every((x) => x.state !== "running");
  }, null, { timeout: 60_000 });
}

const results = (p: Page) => p.evaluate(() => (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string; error?: string; scriptError?: string; answer?: { columns: string[]; rows: unknown[][] } }>);

async function runSql(text: string): Promise<void> {
  await page.click("#viewSql");
  await page.fill(".editor textarea", text);
  await page.click("button.primary:has-text('実行')");
  await page.waitForSelector(".results .resBar", { timeout: 60_000 });
}

beforeAll(async () => {
  trap = createServer((req, res) => {
    trapped.push(req.url ?? "");
    res.writeHead(200, { "Access-Control-Allow-Origin": "*" });
    res.end("x");
  });
  await new Promise<void>((ok) => trap.listen(0, "127.0.0.1", ok));
  trapPort = (trap.address() as { port: number }).port;
  url = await start();
  port = Number(new URL(url).port);
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    if (/\/(FeatureServer|MapServer)\//.test(r.url())) writes.push(r.url());
    const body = r.postData() ?? "";
    if (r.url().endsWith("mikage/esri") && !/"url":"[^"]*\/(query|FeatureServer\/\d+|MapServer\/\d+)"/.test(body)) writes.push(body);
  });
  await page.goto(url);
  await ready(page);
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  trap?.close();
});

let id = "";

describe("ダッシュボード", () => {
  it("SQL の結果の「ダッシュボードに追加」で新しいダッシュボードを作り、保存する", async () => {
    await runSql("SELECT KIND, COUNT(*) AS n FROM TBL_OBSERVATION GROUP BY KIND ORDER BY n DESC");
    await page.click("#btnAddToDash");
    await page.fill("input[aria-label=パネルの題]", "種類ごとの件数");
    await page.selectOption("select[aria-label=見せ方]", "chart");
    expect(await page.inputValue("select[aria-label=追加先]")).toBe("");
    await page.click("#dashAddOk");
    expect(await page.getAttribute("#viewDashboard", "aria-selected")).toBe("true");
    await page.waitForSelector("[data-kind=chart] svg rect.mark", { timeout: 60_000 });
    expect(await page.textContent("#dashTitle")).toContain("新しいダッシュボード");
    // 設定で題を変えて保存
    await page.click("button:has-text('設定…')");
    await page.fill("input[aria-label=ダッシュボードの題]", "観測の様子");
    await page.click("[role=dialog] button:has-text('反映')");
    await page.click("#dashSave");
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.item.value as { id: string } | null)?.id);
    id = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.item.value as { id: string }).id);
    expect(id).toMatch(/^DB-[0-9A-Z]{8}$/);
    expect(await page.evaluate(() => location.hash)).toBe(`#dashboard/${id}`);
    expect(await page.textContent("#dashTitle")).toBe("観測の様子");
    // 一覧（自分の）に出る
    await page.click("button[aria-label=一覧に戻る]");
    await page.waitForSelector(".dashItem", { timeout: 30_000 });
    expect(await page.locator(".dashItem").allTextContents()).toEqual([expect.stringContaining("観測の様子")]);
    await page.click(".dashItem");
    await page.waitForSelector("[data-kind=chart] svg rect.mark", { timeout: 60_000 });
  });

  it("編集: パネルを足す（数値）・共通の条件・押して絞り込み", async () => {
    await page.click("#dashEdit");
    await page.click("#dashAddPanel");
    await page.click("[role=menuitem]:has-text('数値')");
    await page.fill("input[aria-label=題]", "観測記録");
    await page.fill("textarea[aria-label=問い]", "SELECT COUNT(*) AS 件数 FROM TBL_OBSERVATION WHERE (:種類 = '' OR KIND = :種類)");
    await page.click("button:has-text('試しに実行')");
    await page.waitForSelector("[role=dialog] .note:has-text('1 行')", { timeout: 60_000 });
    await page.selectOption("select[aria-label=値の列]", "件数");
    await page.fill("input[aria-label=単位]", "件");
    await page.click("#panelApply");
    // グラフのパネルに押して絞り込み（KIND → :種類）
    await page.click("[data-kind=chart] button[aria-label^=パネル]");
    await page.click("[role=menuitem]:has-text('編集…')");
    await page.selectOption("select[aria-label=押す列]", "KIND");
    await page.fill("input[aria-label='入れる :名前']", "種類");
    await page.click("#panelApply");
    await settled(page);
    const all = Number((await page.textContent("[data-kind=number] .number"))!.replace(/\D/g, ""));
    expect(all).toBeGreaterThan(1);
    expect(await page.isVisible(".dashParams input[aria-label=':種類 の値']")).toBe(true);
    await page.click("#dashSave");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.dash.editing.value);
    // 棒を押すと :種類 に入り、数値のパネルが絞られる（アドレスにも）
    const first = await page.evaluate(() => {
      const r = Object.values((window as unknown as Win).__analysis.dash.results.value as Record<string, { answer?: { columns: string[]; rows: unknown[][] } }>)
        .find((x) => x.answer?.columns[0] === "KIND")!;
      return { kind: String(r.answer!.rows[0][0]), n: Number(r.answer!.rows[0][1]) };
    });
    await page.locator("[data-kind=chart] svg rect.mark").first().click();
    await settled(page);
    expect(await page.inputValue(".dashParams input[aria-label=':種類 の値']")).toBe(first.kind);
    expect(Number((await page.textContent("[data-kind=number] .number"))!.replace(/\D/g, ""))).toBe(first.n);
    expect(decodeURIComponent(await page.evaluate(() => location.hash))).toBe(`#dashboard/${id}?種類=${first.kind}`.replace(/ /g, "+"));
    // もう一度押すと外れる
    await page.locator("[data-kind=chart] svg rect.mark").first().click();
    await settled(page);
    expect(await page.inputValue(".dashParams input[aria-label=':種類 の値']")).toBe("");
    expect(Number((await page.textContent("[data-kind=number] .number"))!.replace(/\D/g, ""))).toBe(all);
  });

  it("共有のリンク（合言葉なし・localhost でも）で、値を入れて開く", async () => {
    const kind = await page.evaluate(() => {
      const r = Object.values((window as unknown as Win).__analysis.dash.results.value as Record<string, { answer?: { columns: string[]; rows: unknown[][] } }>)
        .find((x) => x.answer?.columns[0] === "KIND")!;
      return String(r.answer!.rows[0][0]);
    });
    const p2 = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    try {
      await p2.goto(`http://localhost:${port}/dashboard/${id}?種類=${encodeURIComponent(kind)}`);
      expect(p2.url()).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/[\\w-]+/#dashboard/${id}\\?`));
      await ready(p2);
      await p2.waitForSelector("[data-kind=number] .number", { timeout: 60_000 });
      await settled(p2);
      expect(await p2.textContent("#dashTitle")).toBe("観測の様子");
      expect(await p2.inputValue(".dashParams input[aria-label=':種類 の値']")).toBe(kind);
      // ほかのページからは開けない（画像・iframe として読ませない）
      const res = await p2.evaluate(async (u) => (await fetch(u, { redirect: "manual" })).status, `http://127.0.0.1:${port}/dashboard/${id}`);
      expect([0, 403]).toContain(res);
    } finally {
      await p2.close();
    }
  });

  it("式（JavaScript）: 値の変更と色。外への通信・このページには届かず、止まらない式は打ち切る", async () => {
    await page.click("#dashEdit");
    await page.evaluate((trapPort) => {
      const d = (window as unknown as Win).__analysis.dash;
      const blank = d.blankPanel("table") as Record<string, unknown>;
      d.putPanel({ ...blank, title: "式", text: "SELECT KIND, COUNT(*) AS n FROM TBL_OBSERVATION GROUP BY KIND",
        script: `function transform(rows) {
  try { fetch("http://127.0.0.1:${trapPort}/leak").catch(() => {}); } catch (e) {}
  try { importScripts("http://127.0.0.1:${trapPort}/leak2"); } catch (e) {}
  const page = typeof document === "undefined" && typeof localStorage === "undefined" ? "なし" : "あり";
  return rows.map((r) => ({ ...r, 倍: r.n * 2, ページ: page }));
}
function style(r) {
  return { cells: { 倍: { color: "rgb(194, 43, 43)", text: num(r.倍) + " 件" } }, background: "url(javascript:alert(1))" };
}` });
      d.putPanel({ ...d.blankPanel("table") as Record<string, unknown>, title: "誤り", text: "SELECT 1 AS a", script: "function transform(rows) {\n  return rows.map((r) => r.no.pe);\n}" });
      d.putPanel({ ...d.blankPanel("table") as Record<string, unknown>, title: "止まらない", text: "SELECT 1 AS a", script: "function transform(rows) { for (;;) {} }" });
    }, trapPort);
    await settled(page);
    const r = Object.values(await results(page));
    const ok = r.find((x) => x.answer?.columns.includes("倍"))!;
    expect(ok.answer!.columns).toEqual(["KIND", "n", "倍", "ページ"]);
    expect(ok.answer!.rows.every((row) => row[2] === Number(row[1]) * 2 && row[3] === "なし")).toBe(true);
    const cell = page.locator("section[aria-label=式] tbody tr").first().locator("td").nth(2);
    await page.waitForFunction(() => /件$/.test(document.querySelector("section[aria-label=式] tbody tr td:nth-child(3)")?.textContent ?? ""));
    expect(await cell.evaluate((td) => getComputedStyle(td).color)).toBe("rgb(194, 43, 43)");
    // 色として読めないもの（url(…)）は使わない
    expect(await page.locator("section[aria-label=式] tbody tr").first().evaluate((tr) => (tr as HTMLElement).style.background)).toBe("");
    expect(r.find((x) => x.answer?.columns[0] === "a" && x.scriptError?.includes("行目"))?.scriptError).toBe("式の実行に失敗（2 行目）: Cannot read properties of undefined (reading 'pe')");
    expect(r.some((x) => x.scriptError?.startsWith("式が 3 秒で終わらないため中止"))).toBe(true);
    await new Promise((ok) => setTimeout(ok, 500));
    expect(trapped).toEqual([]);
    await page.click("button:has-text('やめる')");
    await page.click("dialog button:has-text('編集中の変更を破棄')");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.dash.editing.value);
  });

  it("ほかの画面で先に保存されていれば、上書きしない（E301）。「複製」で自分のものに", async () => {
    const p2 = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    try {
      await p2.goto(`${url}#dashboard/${id}`);
      await ready(p2);
      await p2.waitForSelector("#dashEdit", { timeout: 60_000 });
      await page.click("#dashEdit");
      await p2.click("#dashEdit");
      await page.evaluate(() => { const d = (window as unknown as Win).__analysis.dash; d.setItemProps({ description: "A が変更" }); });
      await page.click("#dashSave");
      await page.waitForFunction(() => !(window as unknown as Win).__analysis.dash.editing.value);
      await p2.evaluate(() => { const d = (window as unknown as Win).__analysis.dash; d.setItemProps({ description: "B が変更" }); });
      await p2.click("#dashSave");
      await p2.waitForSelector("#status .msg.bad", { timeout: 30_000 });
      expect(await p2.textContent("#status .msg.bad")).toContain("保存に失敗: ほかの人が先に変更［E301］");
      expect(await p2.evaluate(() => (window as unknown as Win).__analysis.dash.editing.value)).toBe(true);
    } finally {
      await p2.close();
    }
    await page.click("button:has-text('複製')");
    await page.waitForFunction((id) => {
      const it = (window as unknown as Win).__analysis.dash.item.value as { id: string; title: string } | null;
      return it && it.id !== id && it.title === "観測の様子（コピー）";
    }, id, { timeout: 30_000 });
    await page.click("button[aria-label=一覧に戻る]");
    await page.waitForFunction(() => document.querySelectorAll(".dashItem").length === 2, null, { timeout: 30_000 });
  });

  it("削除（作成者のみ）", async () => {
    await page.locator(".dashItem", { hasText: "（コピー）" }).click();
    await page.waitForSelector("#dashEdit");
    await page.click("#dashEdit");
    await page.click("button[aria-label=ダッシュボードの操作]");
    await page.click("[role=menuitem]:has-text('削除…')");
    await page.click("dialog button:has-text('削除')");
    await page.waitForFunction(() => document.querySelectorAll(".dashItem").length === 1, null, { timeout: 30_000 });
  });

  it("「SQL で開いて編集」→ SQL の画面で直して「パネルに反映」", async () => {
    await page.locator(".dashItem").first().click();
    await page.waitForSelector("#dashEdit");
    await page.click("#dashEdit");
    await page.click("[data-kind=chart] button[aria-label^=パネル]");
    await page.click("[role=menuitem]:has-text('SQL で開いて編集')");
    expect(await page.getAttribute("#viewSql", "aria-selected")).toBe("true");
    expect(await page.textContent(".dashEditing")).toContain("パネル「種類ごとの件数」を編集中");
    const text = "SELECT KIND, COUNT(*) AS n FROM TBL_OBSERVATION GROUP BY KIND ORDER BY KIND DESC";
    await page.fill(".editor textarea", text);
    await page.click("button.primary:has-text('実行')");
    await page.waitForSelector(".results .resBar");
    await page.click("#btnTakeToPanel");
    expect(await page.getAttribute("#viewDashboard", "aria-selected")).toBe("true");
    expect(await page.isVisible(".dashEditing")).toBe(false);
    const panel = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: { kind: string; text: string }[] }).panels.find((p) => p.kind === "chart")!.text);
    expect(panel).toBe(text);
    expect(await page.textContent("#dashTitle")).toContain("*");
    await page.click("button:has-text('やめる')");
    await page.click("dialog button:has-text('編集中の変更を破棄')");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.dash.editing.value);
  });

  it("高さ: 既定は画面に合わせる。「縦にスクロール」で縦長に、端へ運ぶと自動でスクロール", async () => {
    const box = () => page.evaluate(() => {
      const s = document.querySelector(".dashScroll")!;
      return { sh: s.scrollHeight, ch: s.clientHeight, top: s.scrollTop, row: Number((document.querySelector(".dashGrid") as HTMLElement).dataset.rowPx) };
    });
    const layout = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as { height: string; panels: { id: string; x: number; y: number; w: number; h: number }[] });
    await page.click("button[aria-label=一覧に戻る]");
    await page.locator(".dashItem").first().click();
    await page.waitForSelector("#dashEdit");
    expect((await layout()).height).toBe("fit");
    let b = await box();
    expect(b.sh).toBeLessThanOrEqual(b.ch);
    expect(b.row).toBeGreaterThan(56);
    await page.click("#dashEdit");
    await page.click("button:has-text('設定…')");
    await page.selectOption("select[aria-label=高さ]", "scroll");
    await page.click("[role=dialog] button:has-text('反映')");
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const panels = (d.layout.value as { panels: { kind: string }[] }).panels;
      const base = panels.find((p) => p.kind !== "number") ?? panels[0];
      for (let i = 0; i < 4; i++) d.putPanel({ ...base, id: `tall${i}`, title: `下の ${i + 1}`, x: 0, y: 0, w: 12, h: 8, pick: null });
    });
    b = await box();
    expect(b.row).toBe(56);
    expect(b.sh).toBeGreaterThan(b.ch + 1000);
    // 上のパネルを画面の下の端へ運んで待つ → 自動でスクロールし、パネルも下へ
    const first = (await layout()).panels.find((p) => p.y === 0)!;
    const head = page.locator(`[data-panel="${first.id}"] header`);
    const hb = (await head.boundingBox())!;
    await page.mouse.move(hb.x + 30, hb.y + 12);
    await page.mouse.down();
    await page.mouse.move(hb.x + 30, 990, { steps: 10 });
    await page.waitForFunction(() => document.querySelector(".dashScroll")!.scrollTop > 600, null, { timeout: 10_000 });
    await page.mouse.up();
    const moved = (await layout()).panels.find((p) => p.id === first.id)!;
    // 上の空きへ戻らず、下の全幅のパネルの間か下に止まる
    expect(moved.y).toBeGreaterThan(8);
    await page.click("#dashSave");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.dash.editing.value, null, { timeout: 30_000 });
    await page.click("button[aria-label=一覧に戻る]");
    await page.locator(".dashItem").first().click();
    await page.waitForSelector("#dashEdit");
    expect((await layout()).height).toBe("scroll");
    expect((await layout()).panels.find((p) => p.id === first.id)!.y).toBe(moved.y);
    await settled(page);
  });

  it("ArcGIS へは query とレイヤーの情報だけ（保存は MIKAGE が書く）。ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
