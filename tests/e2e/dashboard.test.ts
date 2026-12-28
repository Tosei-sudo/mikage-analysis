// ダッシュボード（MIKAGE から開く）: MIKAGE の窓口（QGIS_SKYWATCH の mikage/core/dashboards.py を MIKAGE なしで立てたもの）が
// 表 TBL_DASHBOARD（模擬サーバーの Dashboards）を読み書きする。ページは mikage/dashboards に頼むだけ（ArcGIS へは query のみ）。
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { ALL_TEMPLATES } from "../../src/dash/templates-book";
import { chartReady, clickMark, markPoint } from "./chart";
import { notARead } from "./reads";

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
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok(m[0]);
    });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}

type Dash = Record<string, { value: unknown; peek?: () => unknown } & ((...a: unknown[]) => unknown)>;
type Win = { __analysis: { S: { cfg: unknown }; dash: Dash; sql: Dash; chart: { markAt(el: Element, series?: string, index?: number): { x: number; y: number } | null } } };

async function ready(p: Page): Promise<void> {
  await p.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
}

/** パネルを問い終えるまで待つ。 */
async function settled(p: Page): Promise<void> {
  await p.waitForFunction(() => {
    const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
    return Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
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
    const write = notARead(r);
    if (write) writes.push(write);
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
    await chartReady(page, "section[data-kind=chart]");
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
    await chartReady(page, "section[data-kind=chart]");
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
    await clickMark(page, "section[data-kind=chart]");
    await settled(page);
    expect(await page.inputValue(".dashParams input[aria-label=':種類 の値']")).toBe(first.kind);
    expect(Number((await page.textContent("[data-kind=number] .number"))!.replace(/\D/g, ""))).toBe(first.n);
    expect(decodeURIComponent(await page.evaluate(() => location.hash))).toBe(`#dashboard/${id}?種類=${first.kind}`.replace(/ /g, "+"));
    // もう一度押すと外れる
    await clickMark(page, "section[data-kind=chart]");
    await settled(page);
    expect(await page.inputValue(".dashParams input[aria-label=':種類 の値']")).toBe("");
    expect(Number((await page.textContent("[data-kind=number] .number"))!.replace(/\D/g, ""))).toBe(all);
  });

  it("共有のリンク（localhost でも）で、値を入れて開く", async () => {
    const kind = await page.evaluate(() => {
      const r = Object.values((window as unknown as Win).__analysis.dash.results.value as Record<string, { answer?: { columns: string[]; rows: unknown[][] } }>)
        .find((x) => x.answer?.columns[0] === "KIND")!;
      return String(r.answer!.rows[0][0]);
    });
    const p2 = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    try {
      await p2.goto(`http://localhost:${port}/dashboard/${id}?種類=${encodeURIComponent(kind)}`);
      expect(p2.url()).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/#dashboard/${id}\\?`));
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

  it("ほかの画面で先に保存されていれば、上書きせずに合わせる窓を開く。「複製」で自分のものに", async () => {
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
      // 同じところ（説明）を両方で変えた: どちらかを選ぶ窓（合わせ方は dash-together.test.ts）
      await p2.waitForSelector("#dashMerge", { timeout: 30_000 });
      expect(await p2.textContent("#dashMerge")).toContain("A が変更");
      await p2.click("#dashMerge button:has-text('編集に戻る')");
      expect(await p2.evaluate(async (x) => ((await (await fetch(`mikage/dashboards/one?id=${x}`)).json()) as { item: { description: string } }).item.description, id)).toBe("A が変更");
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
    // 開いたときに 1 段の高さが決まりの高さ（56px）で出てから変わると、パネルが跳ねる: 出た順にすべて控える
    await page.evaluate(() => {
      const seen: number[] = ((window as unknown as { __rows: number[] }).__rows = []);
      new MutationObserver((_, me) => {
        const g = document.querySelector<HTMLElement>(".dashGrid");
        if (!document.querySelector("#dashEdit")) return;
        if (g && seen.at(-1) !== Number(g.dataset.rowPx)) seen.push(Number(g.dataset.rowPx));
        setTimeout(() => me.disconnect(), 500);
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-row-px"] });
    });
    await page.locator(".dashItem").first().click();
    await page.waitForSelector("#dashEdit");
    expect((await layout()).height).toBe("fit");
    let b = await box();
    expect(await page.evaluate(() => (window as unknown as { __rows: number[] }).__rows)).toEqual([b.row]);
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

  it("連動: SQL の結果を「データ」に。データから作ったパネルどうしで選ぶと絞り込む・強調する。つなぐ列で別のデータも", async () => {
    type R = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][] }; base?: unknown; marked?: Set<number> }>;
    const res = () => page.evaluate(() => {
      const r = (window as unknown as Win).__analysis.dash.results.value as R;
      return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { state: v.state, error: v.error ?? "", rows: v.answer?.rows.length ?? -1, cols: v.answer?.columns ?? [], filtered: Boolean(v.base), marked: v.marked?.size ?? 0, first: v.answer?.rows[0] ?? [] }]));
    });
    const loaded = (n: number) => page.waitForFunction((n) => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).filter((x) => x.state === "done").length >= n, n, { timeout: 60_000 });
    // SQL の結果 → 「データ（連動の元）」として新しいダッシュボードへ
    await runSql("SELECT OBJECTID, IMAGE_ID, KIND, ACTIVITY, SHAPE FROM TBL_OBSERVATION");
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.sql.result.value as { columns: string[] } | null)?.columns.includes("IMAGE_ID"), null, { timeout: 60_000 });
    await page.click("#btnAddToDash");
    await page.selectOption("select[aria-label=見せ方]", "data");
    await page.fill("input[aria-label=パネルの題]", "観測記録");
    await page.selectOption("select[aria-label=追加先]", "");
    await page.click("#dashAddOk");
    await page.waitForSelector("[role=dialog] .dataDef");
    await loaded(1);
    await page.waitForSelector("[role=dialog] .dataDef:has-text('読み込み済み 2 行')");
    expect(await page.inputValue("[role=dialog] .dataDef >> nth=0 >> select[aria-label='ID の列']")).toBe("OBJECTID");
    // 画像の数・センサーの数（新着画像のテストが先に走ると、模擬サーバーの画像が 1 枚増えている）
    const [images, sensors] = await page.evaluate(async () => {
      const a = await (window as unknown as Win).__analysis.sql.query("sql", "SELECT COUNT(*), COUNT(DISTINCT SENSOR_NAME) FROM TBL_IMAGE_CATALOG", {}, { force: true });
      return (a as { rows: number[][] }).rows[0].map(Number);
    });
    expect(images).toBeGreaterThanOrEqual(6);
    // 2 つ目のデータ（画像）とつなぐ列
    await page.click("[role=dialog] button:has-text('データを追加')");
    const second = page.locator("[role=dialog] .dataDef").nth(1);
    await second.locator("input[aria-label=データの名前]").fill("画像");
    await second.locator("textarea[aria-label=データの問い]").fill("SELECT IMG_ID, SENSOR_NAME AS センサー FROM TBL_IMAGE_CATALOG");
    await second.locator("button:has-text('試しに実行')").click();
    await second.locator(`.note:has-text('${images} 行')`).waitFor({ timeout: 60_000 });
    expect(await second.locator("select[aria-label='ID の列']").inputValue()).toBe("IMG_ID");
    await page.click("[role=dialog] button:has-text('つなぐ列を追加')");
    await page.selectOption("select[aria-label='つなぐ列（1 つ目）']", "IMAGE_ID");
    await page.selectOption("select[aria-label='つなぐ列（2 つ目）']", "IMG_ID");
    await page.click("#dataApply");
    await loaded(2);
    // データから作るパネル: 項目と値を選ぶ（種類ごとの件数のグラフ）
    await page.click("#dashAddPanel");
    await page.click("[role=menuitem]:has-text('グラフ')");
    expect(await page.inputValue("select[aria-label=元のデータ]")).toBe("観測記録");
    await page.fill("input[aria-label=題]", "種類");
    await page.selectOption("select[aria-label=項目の列]", "KIND");
    await page.click("#panelApply");
    // ほかは中身を直に（画像のセンサーのグラフ・画像の数・観測記録の表・地図）
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, build: null };
      d.putPanel({ ...base, id: "sens", kind: "chart", title: "センサー", x: 0, y: 20, w: 6, h: 5, data: "画像", link: "filter", text: 'SELECT "センサー", COUNT(*) AS "件数" FROM "画像" GROUP BY 1 ORDER BY 1', chart: { kind: "bar", x: "センサー", ys: ["件数"], color: "" } });
      d.putPanel({ ...base, id: "imgs", kind: "number", title: "画像", x: 6, y: 20, w: 3, h: 2, data: "画像", link: "filter", text: 'SELECT COUNT(*) AS "件数" FROM "画像"', number: { value: "件数", reference: "", unit: "枚" } });
      d.putPanel({ ...base, id: "list", kind: "table", title: "一覧", x: 0, y: 25, w: 6, h: 5, data: "観測記録", link: "filter", text: 'SELECT OBJECTID, KIND FROM "観測記録" ORDER BY OBJECTID' });
      d.putPanel({ ...base, id: "where", kind: "map", title: "場所", x: 6, y: 25, w: 6, h: 5, data: "観測記録", link: "highlight", text: 'SELECT * FROM "観測記録"' });
    });
    await settled(page);
    let r = await res();
    const kindPanel = Object.keys(r).find((k) => r[k].cols[0] === "KIND" && r[k].cols[1] === "件数")!;
    expect(r[kindPanel].rows).toBe(2);
    expect(r.sens.rows).toBe(sensors);
    expect(r.imgs.first).toEqual([images]);
    expect(r.list.rows).toBe(2);
    await page.click("#dashSave");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.dash.editing.value, null, { timeout: 30_000 });
    // 種類の棒を押す → 表は絞り込み、地図は強調、画像はつなぐ列で 1 枚に。自分は絞らず、押した棒に印
    const sec = `section[data-panel="${kindPanel}"]`;
    await clickMark(page, sec, "v0", 0);
    await page.waitForSelector(".selChip");
    r = await res();
    expect(r.list.rows).toBe(1);
    expect(r.list.filtered).toBe(true);
    expect(r.where.rows).toBe(2);
    expect(r.where.marked).toBe(1);
    expect(r.imgs.first).toEqual([1]);
    expect(r[kindPanel].rows).toBe(2);
    expect(r[kindPanel].marked).toBe(1);
    expect(await page.textContent(".selChip")).toContain("KIND = ");
    expect(await page.textContent("section[data-panel=imgs]")).toContain("絞り込み中");
    // Ctrl でもう 1 本 → 2 件
    await clickMark(page, sec, "v0", 1, true);
    await page.waitForFunction(() => {
      const r = (window as unknown as Win).__analysis.dash.results.value as R;
      return r.list.answer?.rows.length === 2;
    });
    expect((await res())[kindPanel].marked).toBe(2);
    // 選択はアドレスに入れない
    expect(await page.evaluate(() => location.hash)).not.toContain("KIND");
    // 「すべて解除」→ 画像のセンサー（観測記録のない SAR）を押す → 観測記録は 0 件（つなぐ列で）
    await page.click(".dashLink button:has-text('すべて解除')");
    await page.waitForFunction((n) => ((window as unknown as Win).__analysis.dash.results.value as R).sens.answer?.rows.length === n, sensors);
    // 解除で読み直すパネルが落ち着いてから押す（描き直しの途中の印は押しても選ばれない）
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as R).list.answer?.rows.length === 2);
    await settled(page);
    const sar = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.results.value as R).sens.answer!.rows.findIndex((x) => String(x[0]).startsWith("SAR")));
    await clickMark(page, "section[data-panel=sens]", "v0", sar);
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as R).list.answer?.rows.length === 0);
    expect(await page.locator(".selChip").count()).toBe(1);
    expect(await page.textContent(".selChip")).toContain("センサー = SAR");
    // 表の「ほかの選択で: 連動しない」→ 全部に戻る
    await page.click("section[data-panel=list] button[aria-label^=パネル]");
    await page.click("[role=menuitemradio]:has-text('連動しない')");
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as R).list.answer?.rows.length === 2);
    // Esc ですべて解除
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !((window as unknown as Win).__analysis.dash.selections.value as unknown[]).length);
    r = await res();
    expect(r.imgs.first).toEqual([images]);
    expect(r.where.marked).toBe(0);
    // 表の行を押す → ほかのパネル（地図）は強調
    await page.locator("section[data-panel=list] tbody tr[data-row]").first().click();
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as R).where.marked?.size === 1);
    expect(await page.textContent(".selChip")).toContain("OBJECTID = ");
    // 開き直してもデータとつなぐ列が残る（選択は残さない）
    const did = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.item.value as { id: string }).id);
    await page.click("button[aria-label=一覧に戻る]");
    await page.goto(`${url}#dashboard/${did}`);
    await ready(page);
    await loaded(2);
    await settled(page);
    const l = await page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as { data: { name: string; key: string }[]; links: unknown[] });
    expect(l.data.map((d) => [d.name, d.key])).toEqual([["観測記録", "OBJECTID"], ["画像", "IMG_ID"]]);
    expect(l.links).toEqual([{ from: "観測記録", fromColumn: "IMAGE_ID", to: "画像", toColumn: "IMG_ID" }]);
    expect(await page.locator(".selChip").count()).toBe(0);
    expect((await res()).list.rows).toBe(2);
  });

  it("ArcGIS の要素: 条件（上の欄・左の欄）・ゲージ・リスト・詳細・文字の差し込み・数値の色の決まり・地図の凡例", async () => {
    type R = Record<string, { state: string; error?: string; answer?: { rows: unknown[][] }; base?: unknown }>;
    const rows = (id: string) => page.evaluate((id) => ((window as unknown as Win).__analysis.dash.results.value as R)[id]?.answer?.rows.length ?? -1, id);
    await page.click("#viewDashboard");
    if (await page.locator("button[aria-label=一覧に戻る]").count()) await page.click("button[aria-label=一覧に戻る]");
    await page.click("#dashNew");
    // データ（観測記録）
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.setDataDefs([{ name: "観測", lang: "sql", text: "SELECT OBJECTID, KIND, ACTIVITY, IMAGE_TIME, LENGTH_M, SHAPE FROM TBL_OBSERVATION", key: "OBJECTID" }], []);
    });
    await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).some((x) => x.state === "done"), null, { timeout: 60_000 });
    // 条件のパネルを編集の窓から: 種類をボタンで、上の欄に
    await page.click("#dashAddPanel");
    await page.click("[role=menuitem]:has-text('条件')");
    expect(await page.inputValue("select[aria-label=元のデータ]")).toBe("観測");
    await page.selectOption("select[aria-label=一覧の見せ方]", "buttons");
    await page.selectOption("select[aria-label=条件の列]", "KIND");
    await page.selectOption("select[aria-label=置くところ]", "top");
    await page.click("#panelApply");
    // ほかは中身を直に
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, build: null, data: "観測", link: "filter" };
      d.putPanel({ ...base, id: "len", kind: "selector", title: "長さ", x: 0, y: 0, w: 3, h: 2, dock: "side", text: 'SELECT MIN("LENGTH_M") AS "最小", MAX("LENGTH_M") AS "最大" FROM "観測"', selector: { mode: "number", column: "LENGTH_M", param: "", param2: "", style: "dropdown", multiple: false, values: [], initial: null } });
      d.putPanel({ ...base, id: "cnt", kind: "number", title: "件数", x: 0, y: 0, w: 3, h: 2, text: 'SELECT COUNT(*) AS "件数" FROM "観測"', number: { value: "件数", reference: "", unit: "件", top: "選んだ記録", bottom: "全体 {全体} 件", rules: [{ on: "value", op: "<", value: 2, color: "#c22b2b", background: "#fde2e2" }] } });
      d.putPanel({ ...base, id: "gau", kind: "gauge", title: "長さの平均", x: 3, y: 0, w: 3, h: 3, text: 'SELECT AVG("LENGTH_M") AS "平均" FROM "観測"', gauge: { value: "平均", min: 0, max: 500, maxColumn: "", style: "bar", unit: "m", factor: 1, digits: 0, bands: [] } });
      d.putPanel({ ...base, id: "lst", kind: "list", title: "一覧", x: 6, y: 0, w: 3, h: 5, text: 'SELECT * FROM "観測"', list: { line: "{KIND}", sub: "{ACTIVITY}", search: true } });
      d.putPanel({ ...base, id: "det", kind: "details", title: "詳細", x: 9, y: 0, w: 3, h: 5, text: 'SELECT * FROM "観測"' });
      d.putPanel({ ...base, id: "txt", kind: "text", title: "メモ", x: 0, y: 3, w: 6, h: 2, text: 'SELECT COUNT(*) AS "件数" FROM "観測"', body: "# 今の条件で {件数} 件" });
      d.putPanel({ ...base, id: "map", kind: "map", title: "場所", x: 0, y: 5, w: 6, h: 5, link: "highlight", text: 'SELECT * FROM "観測"', mapOpts: { popup: true, legend: true } });
    });
    await settled(page);
    expect(await rows("lst")).toBe(2);
    expect(await page.textContent("section[data-panel=txt]")).toContain("今の条件で 2 件");
    expect(await page.locator(".dashTop section[data-kind=selector] [role=group] button").count()).toBe(3);
    expect(await page.locator(".dashSide section[data-panel=len] [role=slider]").count()).toBe(2);
    expect(await page.locator("section[data-panel=gau] [role=meter]").count()).toBe(1);
    expect(await page.locator("section[data-panel=map] .mapLegend").count()).toBe(1);
    // 上の欄で 1 つ目の種類を押す → ほかは 1 件に。選択の欄に条件
    const kind = (await page.locator(".dashTop section[data-kind=selector] [role=group] button").nth(1).textContent())!.replace(/（\d+）$/, "");
    await page.locator(".dashTop section[data-kind=selector] [role=group] button").nth(1).click();
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as R).lst?.answer?.rows.length === 1);
    expect(await page.textContent(".selChip")).toContain(`KIND = ${kind}`);
    expect(await page.textContent("section[data-panel=txt]")).toContain("今の条件で 1 件");
    expect(await page.textContent("section[data-panel=det] .detailsAt")).toBe("1 / 1");
    expect(await page.textContent("section[data-panel=cnt]")).toContain("全体 2 件");
    expect(await page.getAttribute("section[data-panel=cnt] .number", "style")).toContain("rgb(194, 43, 43)");
    // 背景に色があるときは、上・下の文字も値の色（薄い灰色のままだと濃い背景で読めない。2026-12-20 不具合）
    expect(await page.getAttribute("section[data-panel=cnt] .numberTop", "style")).toContain("rgb(194, 43, 43)");
    expect(await page.getAttribute("section[data-panel=cnt] .numberSub", "style")).toContain("rgb(194, 43, 43)");
    // もう一度押すと外れる
    await page.locator(".dashTop section[data-kind=selector] [role=group] button[aria-pressed=true]").last().click();
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as R).lst?.answer?.rows.length === 2);
    // 色の決まりに当たらなければ、上・下の文字はいつもの色
    expect((await page.getAttribute("section[data-panel=cnt] .numberSub", "style")) ?? "").not.toContain("rgb(194, 43, 43)");
    // リストの検索・押すと選ぶ（地図は強調）
    await page.fill("section[data-panel=lst] input[aria-label$=検索]", kind);
    expect(await page.locator("section[data-panel=lst] .listItem").count()).toBe(1);
    await page.locator("section[data-panel=lst] .listItem").first().click();
    await page.waitForFunction(() => (((window as unknown as Win).__analysis.dash.results.value as Record<string, { marked?: Set<number> }>).map?.marked?.size ?? 0) === 1);
    await page.keyboard.press("Escape");
    // 保存して開き直しても、上の欄・左の欄の条件とパネルの決め方が残る
    await page.click("#dashSave");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.dash.editing.value, null, { timeout: 30_000 });
    const did = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.item.value as { id: string }).id);
    await page.click("button[aria-label=一覧に戻る]");
    await page.goto(`${url}#dashboard/${did}`);
    await ready(page);
    await page.waitForSelector(".dashTop section[data-kind=selector] [role=group] button");
    await settled(page);
    expect(await page.locator(".dashSide section[data-panel=len]").count()).toBe(1);
    const l = await page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string; kind: string; dock?: string; gauge?: { style: string }; list?: { line: string }; mapOpts?: { legend: boolean } }[] });
    const by = Object.fromEntries(l.panels.map((p) => [p.id, p]));
    expect(by.gau.gauge?.style).toBe("bar");
    expect(by.lst.list?.line).toBe("{KIND}");
    expect(by.map.mapOpts?.legend).toBe(true);
    expect(l.panels.filter((p) => p.kind === "selector").map((p) => p.dock).sort()).toEqual(["side", "top"]);
  });

  it("操作と見た目: 位置でつなぐ・タブで重ねる・大きく表示・データを見る・行がないとき・説明・明るさ・開いたときの案内", async () => {
    type R = Record<string, { state: string; answer?: { rows: unknown[][] } }>;
    const val = (id: string) => page.evaluate((id) => ((window as unknown as Win).__analysis.dash.results.value as R)[id]?.answer?.rows[0]?.[0], id);
    await page.click("#viewDashboard");
    if (await page.locator("button[aria-label=一覧に戻る]").count()) await page.click("button[aria-label=一覧に戻る]");
    await page.click("#dashNew");
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.setDataDefs([
        { name: "観測", lang: "sql", text: "SELECT OBJECTID, KIND, SHAPE FROM TBL_OBSERVATION", key: "OBJECTID" },
        { name: "地域", lang: "sql", text: "SELECT NAMED_AREA_ID, NAME, SHAPE FROM TBL_NAMED_AREA", key: "NAMED_AREA_ID" },
      ], [{ from: "観測", fromColumn: "SHAPE", to: "地域", toColumn: "SHAPE", spatial: true }]);
    });
    await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).filter((x) => x.state === "done").length === 2, null, { timeout: 60_000 });
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, build: null, data: "観測", link: "filter" };
      d.putPanel({ ...base, id: "cnt", kind: "number", title: "地域の中の観測記録", note: "地域を押すと、その中の観測記録の数", x: 0, y: 0, w: 4, h: 3, text: 'SELECT COUNT(*) AS "件数" FROM "観測"', number: { value: "件数", reference: "", unit: "件" } });
      d.putPanel({ ...base, id: "ar", kind: "list", title: "地域（{行数}）", data: "地域", link: "none", x: 4, y: 0, w: 4, h: 5, text: 'SELECT * FROM "地域"', list: { line: "{NAME}", sub: "", search: false } });
      d.putPanel({ ...base, id: "tb", kind: "table", title: "観測の表", x: 8, y: 0, w: 4, h: 5, stack: "ar", text: 'SELECT * FROM "観測"' });
      d.putPanel({ ...base, id: "emp", kind: "chart", title: "なし", x: 0, y: 3, w: 4, h: 3, empty: "該当なし", text: `SELECT "KIND", COUNT(*) AS "件数" FROM "観測" WHERE "KIND" = '存在しない' GROUP BY 1` });
    });
    await settled(page);
    // 1 つ目の地域の中の観測記録の数（ページの中の SQLite で数える）
    const total = await val("cnt");
    const counts = await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      return ((d.results.value as R).ar.answer!.rows.map((r) => r[1] as string)).map((name) => ({
        name, n: (d.tryLocal(`SELECT COUNT(*) FROM "観測" o WHERE EXISTS (SELECT 1 FROM "地域" a WHERE a.NAME = '${name.replace(/'/g, "''")}' AND ST_INTERSECTS(o.SHAPE, a.SHAPE) = 1)`) as { rows: unknown[][] }).rows[0][0],
      }));
    });
    // 全体と数が違う地域（モックの地域のどれかは、観測記録の一部だけを含む）
    const first = counts.find((c) => c.n !== total)!;
    expect(first).toBeTruthy();
    // タブ: 地域のリストと観測の表を同じ場所に（題に行数）
    expect(await page.locator("section[data-panel=ar] [role=tab]").allTextContents()).toEqual([expect.stringMatching(/^地域（\d+）$/), "観測の表"]);
    expect(await page.locator("section[data-panel=tb]").count()).toBe(0);
    // 地域を押すと、その中の観測記録に絞る
    await page.locator("section[data-panel=ar] .listItem", { hasText: first.name }).first().click();
    await page.waitForFunction((n) => ((window as unknown as Win).__analysis.dash.results.value as R).cnt?.answer?.rows[0]?.[0] === n, first.n);
    // 説明（ⓘ）
    await page.click("button[aria-label='「地域の中の観測記録」の説明']");
    expect(await page.textContent("[role=dialog]")).toContain("その中の観測記録の数");
    await page.keyboard.press("Escape");
    expect(await page.locator(".selChip").count()).toBe(1);
    // 表のタブへ
    await page.locator("section[data-panel=ar] [role=tab]", { hasText: "観測の表" }).click();
    expect(await page.getAttribute("section[data-panel=ar]", "data-shown")).toBe("tb");
    // 大きく表示（パネルの操作から。見るときは題のダブルクリックでも）→ Esc で戻る（選択はそのまま）
    await page.click("section[data-panel=cnt] button[aria-label='パネル「地域の中の観測記録」の操作']");
    await page.click("[role=menuitem]:has-text('大きく表示')");
    expect(await page.locator("section[data-panel=cnt].dashBig").count()).toBe(1);
    await page.keyboard.press("Escape");
    expect(await page.locator(".dashBig").count()).toBe(0);
    expect(await page.locator(".selChip").count()).toBe(1);
    // データを見る（絞った行）
    await page.click("section[data-panel=ar] button[aria-label='パネル「観測の表」の操作']");
    await page.click("[role=menuitem]:has-text('データを見る')");
    expect(await page.textContent("[role=dialog]")).toContain(`${first.n} 行`);
    await page.click("[role=dialog] button:has-text('閉じる')");
    // 行がないとき
    expect(await page.textContent("section[data-panel=emp] .panelEmpty")).toBe("該当なし");
    // 明るさ・開いたときの案内を決めて保存 → 開き直すと案内と暗い色
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.setLayoutProps({ theme: "dark", splash: "地域を押して見る" }));
    expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    await page.click("#dashSave");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.dash.editing.value, null, { timeout: 30_000 });
    const did = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.item.value as { id: string }).id);
    await page.click("button[aria-label=一覧に戻る]");
    expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(false);
    await page.goto(`${url}#dashboard/${did}`);
    await ready(page);
    await page.waitForSelector(".dashSplash");
    expect(await page.textContent(".dashSplash")).toContain("地域を押して見る");
    await page.click(".dashSplash button:has-text('はじめる')");
    expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    const l = await page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as { links: { spatial?: boolean }[]; panels: { id: string; stack?: string; empty?: string }[] });
    expect(l.links[0].spatial).toBe(true);
    expect(l.panels.find((p) => p.id === "tb")?.stack).toBe("ar");
    await page.click("button[aria-label=一覧に戻る]");
  });

  it("簡単に操作: テンプレート・期間の切り替え・これを除く・元の記録・データから提案・元に戻す・整える・色の決まり・条件の組・お気に入りと最初に出す", async () => {
    type R = Record<string, { state: string; answer?: { rows: unknown[][] }; marked?: Set<number> }>;
    const first = (id: string) => page.evaluate((id) => Number(((window as unknown as Win).__analysis.dash.results.value as R)[id]?.answer?.rows[0]?.[0] ?? -1), id);
    const count = () => page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: unknown[] }).panels.length);
    const periodTo = async (label: string) => {
      await page.locator(".dashPeriod button", { hasText: label }).first().click();
      await settled(page);
    };
    await page.click("#viewDashboard");
    if (await page.locator("button[aria-label=一覧に戻る]").count()) await page.click("button[aria-label=一覧に戻る]");
    // テンプレート「観測の件数」: データ・パネル・期間（はじめは 30 日）を一式で
    await page.click("#dashTemplates");
    await page.waitForSelector(".dashTemplate");
    expect(await page.locator(".dashTemplate").count()).toBe(ALL_TEMPLATES.length);
    await page.click(".dashTemplate[data-template=observations]");
    await page.waitForSelector("section[data-panel=t2]");
    await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).some((x) => x.state === "done"), null, { timeout: 60_000 });
    await settled(page);
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.dash.period.value)).toBe("30d");
    expect(await page.getAttribute(".dashPeriod button:has-text('30 日')", "aria-pressed")).toBe("true");
    const in30 = await first("t2");
    await periodTo("すべて");
    const all = await first("t2");
    expect(all).toBeGreaterThan(0);
    expect(in30).toBeLessThanOrEqual(all);
    // 期間を指定（撮像の日時のある記録すべて）
    await page.click(".dashPeriod button:has-text('期間を指定')");
    await page.fill("input[aria-label=期間の始まり]", "2000-01-01");
    await page.fill("input[aria-label=期間の終わり]", "2099-12-31");
    // 日付を途中まで消したら（ブラウザは空として渡す）、「始まりなし」の期間にしない
    await page.focus("input[aria-label=期間の始まり]");
    await page.keyboard.press("Backspace");
    await page.getByText("期間の始まりが入力途中").waitFor();
    expect(await page.isDisabled("button:has-text('この期間')")).toBe(true);
    await page.fill("input[aria-label=期間の始まり]", "2000-01-01");
    await page.click("button:has-text('この期間')");
    await settled(page);
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.dash.period.value)).toBe("2000-01-01~2099-12-31");
    const ranged = await first("t2");
    expect(ranged).toBeGreaterThan(0);
    expect(ranged).toBeLessThanOrEqual(all);
    await periodTo("すべて");
    // 棒を右クリック →「これを除く」: ほかのパネルはその種類を除いた数、自分の棒は残りに印
    await chartReady(page, "section[data-panel=t5]");
    const kinds = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.results.value as R).t5.answer!.rows.map((r) => [String(r[0]), Number(r[1])] as [string, number]));
    const at = await markPoint(page, "section[data-panel=t5]", "v0", 0);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.click("[role=menuitem]:has-text('これを除く')");
    await page.waitForFunction((n) => Number(((window as unknown as Win).__analysis.dash.results.value as R).t2?.answer?.rows[0]?.[0]) === n, all - kinds[0][1]);
    expect(await page.textContent(".selChip")).toContain(`除く: KIND = ${kinds[0][0]}`);
    expect(await page.evaluate(() => ((window as unknown as Win).__analysis.dash.results.value as R).t5.marked?.size)).toBe(kinds.length - 1);
    // 数値を押す → 元の記録（今の条件の記録）
    await page.click("section[data-panel=t2] [role=button]");
    await page.waitForSelector(".dashRecords");
    expect(await page.textContent(".dashRecords")).toContain(`${(all - kinds[0][1]).toLocaleString("ja-JP")} 件`);
    await page.click(".dashRecords button:has-text('閉じる')");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !((window as unknown as Win).__analysis.dash.selections.value as unknown[]).length);
    // 地図で見るは MIKAGE（QGIS）からのみ（MIKAGE なしのサーバーでは出さない）
    expect(await page.locator("section[data-panel=t7] button[title='MIKAGE の地図で見る']").count()).toBe(0);
    // データから提案 → 追加 → Ctrl+Z で戻す・Ctrl+Y でやり直す
    const before = await count();
    await page.click("#dashSuggest");
    await page.waitForSelector(".suggestList");
    await page.click("#suggestApply");
    await settled(page);
    const added = await count();
    expect(added).toBeGreaterThan(before);
    await page.keyboard.press("Control+z");
    expect(await count()).toBe(before);
    await page.keyboard.press("Control+y");
    expect(await count()).toBe(added);
    await page.keyboard.press("Control+z");
    // 整える: 左下のパネルを細く・低くしてから幅をそろえると、段の列が同じ幅に戻り、すき間が残らない
    const boxes = () => page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string; x: number; y: number; w: number; h: number; dock?: string; stack?: string }[] }).panels.filter((p) => !p.dock && !p.stack));
    const gap = (list: { y: number; w: number; h: number }[]) => 12 * Math.max(...list.map((p) => p.y + p.h)) - list.reduce((sum, p) => sum + p.w * p.h, 0);
    const low = (await boxes()).filter((p) => p.x === 0).sort((a, b) => b.y - a.y)[0];
    await page.evaluate(({ id, x, y, w, h }) => (window as unknown as Win).__analysis.dash.place(id, { x, y, w: w - 2, h: h - 1 }), low);
    expect(gap(await boxes())).toBeGreaterThan(0);
    await page.click("#dashArrange");
    await page.click("[role=menuitem]:has-text('幅をそろえる')");
    const tidy = await boxes();
    expect(gap(tidy)).toBe(0);
    expect(tidy.find((p) => p.id === low.id)).toMatchObject({ x: 0, w: 6 });
    // 色の決まり（一覧の行の背景）
    await page.evaluate((kind) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { id: string }[] }).panels.find((x) => x.id === "t8")!;
      d.putPanel({ ...p, rules: [{ column: "KIND", op: "=", value: kind, color: "", background: "#fde68a", row: true }] });
    }, kinds[0][0]);
    await settled(page);
    await page.waitForSelector("section[data-panel=t8] tbody tr[data-row][style*='rgb(253, 230, 138)']");
    // 保存 → 条件の組（期間に名前）→ 別の期間から戻す
    await page.click("#dashSave");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.dash.editing.value, null, { timeout: 30_000 });
    const did = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.item.value as { id: string }).id);
    await periodTo("今年");
    await page.click("#dashMarks");
    await page.click("[role=menuitem]:has-text('今の条件に名前を付ける')");
    await page.fill("input[aria-label=条件の組の名前]", "今年");
    await page.click("[role=dialog] button:has-text('名前を付ける')");
    await page.click("[role=dialog] button:has-text('閉じる')");
    await periodTo("すべて");
    await page.click("#dashMarks");
    await page.click("[role=menuitem]:has-text('今年')");
    await page.waitForFunction(() => (window as unknown as Win).__analysis.dash.period.value === "thisYear");
    // 一覧: お気に入り・開いたときに出す（このブラウザにはダッシュボードの ID だけ）
    await page.click("button[aria-label=一覧に戻る]");
    const card = page.locator("li", { has: page.locator(".dashItem", { hasText: "観測の件数" }) }).first();
    await card.locator("button[aria-label$='をお気に入りに追加']").click();
    await card.locator("button[aria-label$='を開いたときに出す']").click();
    await page.click("[role=tab]:has-text('お気に入り')");
    expect(await page.locator(".dashItem").allTextContents()).toEqual([expect.stringContaining("観測の件数")]);
    expect(JSON.parse(await page.evaluate(() => localStorage.getItem("mikage.analysis.dashboards") ?? "{}"))).toEqual({ fav: [did], recent: expect.any(Array), home: did });
    await page.goto(url);
    await ready(page);
    await page.click("#viewDashboard");
    await page.waitForFunction((id) => location.hash === `#dashboard/${id}`, did, { timeout: 30_000 });
    await settled(page);
    // 片付け（ほかのテストのために）
    await page.click("button[aria-label=一覧に戻る]");
    await page.click("[role=tab]:has-text('自分の')");
    const again = page.locator("li", { has: page.locator(".dashItem", { hasText: "観測の件数" }) }).first();
    await again.locator("button[aria-label$='を開いたときに出すのをやめる']").click();
  });

  it("日付: 計算する列（日時の差）・幅ごと・月（1〜12 月）・日付の軸の棒（抜けた日も 0）。月を押すとほかを絞り込む", async () => {
    type R = Record<string, { state: string; answer?: { columns: string[]; rows: unknown[][] }; base?: unknown }>;
    const res = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.results.value as R);
    await page.click("#viewDashboard");
    if (await page.locator("button[aria-label=一覧に戻る]").count()) await page.click("button[aria-label=一覧に戻る]");
    await page.click("#dashNew");
    await page.click("#dashData");
    await page.click("[role=dialog] button:has-text('データを追加')");
    const d0 = page.locator("[role=dialog] .dataDef").nth(0);
    await d0.locator("input[aria-label=データの名前]").fill("画像");
    await d0.locator("textarea[aria-label=データの問い]").fill("SELECT IMG_ID, SENSOR_NAME, ACQ_TIME, REG_TIME FROM TBL_IMAGE_CATALOG");
    await d0.locator("button:has-text('試しに実行')").click();
    await d0.locator(".note:has-text(' 行・列')").waitFor({ timeout: 60_000 });
    // 計算する列: 日時の列 2 つから、名前の見当つき
    await page.click("[role=dialog] button:has-text('計算する列を追加')");
    expect(await page.inputValue("select[aria-label=始めの日時]")).toBe("ACQ_TIME");
    expect(await page.inputValue("select[aria-label=終わりの日時]")).toBe("REG_TIME");
    expect(await page.inputValue("input[aria-label=計算する列の名前]")).toBe("ACQ_TIMEからREG_TIMEまでの日数");
    await page.fill("input[aria-label=計算する列の名前]", "登録までの日数");
    await page.click("#dataApply");
    await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).some((x) => x.state === "done"), null, { timeout: 60_000 });
    const [n, months, days] = await page.evaluate(async () => {
      const a = await (window as unknown as Win).__analysis.sql.query("sql", "SELECT COUNT(*), COUNT(DISTINCT MONTH(ACQ_TIME)), CAST(DAYS_BETWEEN(MIN(substr(ACQ_TIME, 1, 10)), MAX(substr(ACQ_TIME, 1, 10))) AS INTEGER) + 1 FROM TBL_IMAGE_CATALOG", {}, { force: true });
      return (a as { rows: number[][] }).rows[0].map(Number);
    });
    const add = async (title: string, group: string, then: () => Promise<void>) => {
      await page.click("#dashAddPanel");
      await page.click("[role=menuitem]:has-text('グラフ')");
      await page.fill("input[aria-label=題]", title);
      await page.selectOption("select[aria-label=項目の列]", group);
      await then();
      await page.click("#panelApply");
    };
    await add("分布", "登録までの日数", async () => {
      await page.selectOption("select[aria-label=まとめ方]", "width");
      expect(Number(await page.inputValue("input[aria-label=幅]"))).toBeGreaterThan(0);
    });
    await add("月", "ACQ_TIME", async () => { await page.selectOption("select[aria-label=まとめ方]", "monthOfYear"); });
    await add("日", "ACQ_TIME", async () => {
      await page.selectOption("select[aria-label=まとめ方]", "day");
      await page.selectOption("select[aria-label=グラフの形]", "bar");
    });
    await settled(page);
    const ids = await page.evaluate(() => Object.fromEntries(((window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string; title: string }[] }).panels.map((p) => [p.title, p.id])));
    let r = await res();
    const sum = (id: string) => r[id].answer!.rows.reduce((a: number, x) => a + Number(x[1]), 0);
    expect(r[ids["分布"]].answer!.columns).toEqual(["登録までの日数", "件数"]);
    expect(String(r[ids["分布"]].answer!.rows[0][0])).toMatch(/^-?[\d.]+〜-?[\d.]+$/);
    expect(sum(ids["分布"])).toBe(n);
    expect(r[ids["月"]].answer!.rows.map((x) => x[0])).toEqual([...r[ids["月"]].answer!.rows.map((x) => x[0])].sort((a, b) => parseInt(String(a)) - parseInt(String(b))));
    expect(r[ids["月"]].answer!.rows.length).toBe(months);
    // 日付の軸の棒: 最初の日から最後の日まで 1 日ずつ（抜けた日も 0 の棒）。月（1〜12 月）は 12 本。どちらも縦棒
    const marks = (id: string, i: number) => page.evaluate(([id, i]) => Boolean((window as unknown as Win).__analysis.chart.markAt(document.querySelector(`section[data-panel="${id}"] .echart`)!, "v0", i as number)), [id, i] as const);
    await chartReady(page, `section[data-panel="${ids["日"]}"]`, "v0", days - 1);
    expect(await marks(ids["日"], days)).toBe(false);
    await chartReady(page, `section[data-panel="${ids["月"]}"]`, "v0", 11);
    const box = (await page.locator(`section[data-panel="${ids["月"]}"] .echart`).boundingBox())!;
    // 並ぶ向きは、記録のない隣どうしの 2 か月（高さが同じ）で見る。見本の記録の月は、きょうの日付で変わる
    const having = new Set(r[ids["月"]].answer!.rows.map((x) => parseInt(String(x[0])) - 1));
    const gap = [...Array(11).keys()].find((i) => !having.has(i) && !having.has(i + 1))!;
    const [p0, g0, g1] = await page.evaluate(([id, gap]) => [0, gap, gap + 1].map((i) => (window as unknown as Win).__analysis.chart.markAt(document.querySelector(`section[data-panel="${id}"] .echart`)!, "v0", i)!), [ids["月"], gap] as const);
    expect(g1.x - g0.x).toBeGreaterThan(Math.abs(g1.y - g0.y));
    expect(p0.x).toBeLessThan(box.x + box.width / 2);
    // 最初の月の棒を押す → ほかのパネルはその月の記録に
    const first = String(r[ids["月"]].answer!.rows[0][0]);
    const inFirst = Number(r[ids["月"]].answer!.rows[0][1]);
    const at = parseInt(first) - 1;
    await clickMark(page, `section[data-panel="${ids["月"]}"]`, "v0", at);
    await page.waitForSelector(".selChip");
    expect(await page.textContent(".selChip")).toContain(`ACQ_TIME = ${first}`);
    await page.waitForFunction((id) => Boolean(((window as unknown as Win).__analysis.dash.results.value as R)[id]?.base), ids["分布"], { timeout: 30_000 });
    await settled(page);
    r = await res();
    expect(sum(ids["分布"])).toBe(inFirst);
    await page.keyboard.press("Escape");
  });

  it("テンプレート「個体の最後の確認」: 個体ごとに最後に確認した記録。一覧で押すと、その個体の詳細とその時の画像", async () => {
    type R = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][] } }>;
    const res = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.results.value as R);
    await page.click("#viewDashboard");
    // 前のテストの保存していないダッシュボードは捨てて一覧へ
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
    await page.click("#dashTemplates");
    await page.click(".dashTemplate[data-template=lastSeen]");
    await page.waitForSelector("section[data-panel=t6]");
    await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).filter((x) => x.state === "done").length === 2, null, { timeout: 60_000 });
    await settled(page);
    let r = await res();
    expect(Object.values(r).filter((x) => x.error)).toEqual([]);
    // 個体の数 = いた記録のあるモノ・個体の数（ページの SQL で数え直す）
    const individuals = await page.evaluate(async () => {
      const a = await (window as unknown as Win).__analysis.sql.query("sql", "SELECT COUNT(DISTINCT COALESCE(MEMBER_ID, OBJECT_ID)) FROM TBL_OBSERVATION WHERE PRESENT = 1 AND DELETED_AT IS NULL", {}, { force: true });
      return Number((a as { rows: number[][] }).rows[0][0]);
    });
    expect(Number(r.t2.answer!.rows[0][0])).toBe(individuals);
    expect(r.t6.answer!.rows.length).toBe(individuals);
    // 一覧の行（いちばん古い確認）を押す → 詳細はその個体、その時の画像に絞る
    const cols = r.t6.answer!.columns;
    const first = r.t6.answer!.rows[0];
    await page.locator("section[data-panel=t6] tbody tr[data-row]").first().click();
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as R).t7?.answer?.rows.length === 1);
    await settled(page);
    r = await res();
    const d = r.t7.answer!;
    expect(d.rows[0][d.columns.indexOf("名前")]).toBe(first[cols.indexOf("名前")]);
    expect(d.rows[0][d.columns.indexOf("個体ID")]).toBe(first[cols.indexOf("個体ID")]);
    expect(d.rows[0][d.columns.indexOf("画像名")]).toBe(first[cols.indexOf("画像名")]);
    expect(r.t8.answer!.rows.length).toBeLessThanOrEqual(1);
    expect(await page.textContent(".selChip")).toContain("個体ID = ");
    await page.keyboard.press("Escape");
  });

  it("分類体系と観測記録を CLASS_ID でつなぐ: 分類の表で選ぶと、種別ごとの折れ線がその分類とその下の分類に（CLASS_ID が空の記録も KIND で）", async () => {
    type R = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][] }; base?: unknown }>;
    const kinds = () => page.evaluate(() => {
      const a = ((window as unknown as Win).__analysis.dash.results.value as R).ln?.answer;
      return a ? [...new Set(a.rows.map((r) => String(r[a.columns.indexOf("KIND")])))].sort() : null;
    });
    await page.click("#viewDashboard");
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
    await page.click("#dashNew");
    // 模擬サーバーの分類体系・観測記録は CLASS_ID が空（分類 ID を入れる前の記録）
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.setDataDefs([
      { name: "分類", lang: "sql", text: "SELECT OBJECTID, PATH, CLASS_ID, CREATED_DATE FROM TBL_TAXONOMY", key: "OBJECTID" },
      { name: "観測", lang: "sql", text: "SELECT OBJECTID, KIND, CLASS_ID, IMAGE_TIME, CREATED_DATE FROM TBL_OBSERVATION", key: "OBJECTID" },
    ], []));
    await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).filter((x) => x.state === "done").length === 2, null, { timeout: 60_000 });
    // つなぐ列の見当は CLASS_ID（どちらにもある OBJECTID・CREATED_DATE は使わない）
    await page.click("#dashData");
    await page.click("[role=dialog] button:has-text('つなぐ列を追加')");
    expect(await page.inputValue("select[aria-label='つなぐ列（1 つ目）']")).toBe("CLASS_ID");
    expect(await page.inputValue("select[aria-label='つなぐ列（2 つ目）']")).toBe("CLASS_ID");
    await page.click("#dataApply");
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, link: "filter" };
      d.putPanel({ ...base, id: "tx", kind: "table", title: "分類", x: 0, y: 0, w: 4, h: 6, data: "分類", build: null, text: 'SELECT OBJECTID, PATH FROM "分類" ORDER BY OBJECTID' });
      d.putPanel({ ...base, id: "ln", kind: "chart", title: "種別ごと", x: 4, y: 0, w: 8, h: 6, data: "観測", text: "", build: { group: "IMAGE_TIME", time: "day", measure: "count", of: "", split: "KIND" } });
    });
    await settled(page);
    const all = await kinds();
    expect(all).toEqual(["船舶 > 支援船", "船舶 > 貨物船"]);
    const row = (path: string) => page.locator("section[data-panel=tx] tbody tr[data-row]", { has: page.locator(`td:text-is('${path}')`) }).first();
    // 上の段「船舶」→ 下の貨物船・支援船の記録
    await row("船舶").click();
    await page.waitForFunction(() => Boolean(((window as unknown as Win).__analysis.dash.results.value as R).ln?.base));
    await settled(page);
    expect(await kinds()).toEqual(all);
    // 「船舶 > 貨物船」→ 貨物船だけ
    await row("船舶 > 貨物船").click();
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as R).ln?.answer?.rows.every((r) => String(r[1]) === "船舶 > 貨物船"));
    expect(await kinds()).toEqual(["船舶 > 貨物船"]);
    // 記録のない「航空機」→ なし
    await row("航空機").click();
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as R).ln?.answer?.rows.length === 0);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !((window as unknown as Win).__analysis.dash.selections.value as unknown[]).length);
  });

  it("ArcGIS へは query とレイヤーの情報だけ（保存は MIKAGE が書く）。ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
