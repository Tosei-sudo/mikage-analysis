// ダッシュボードの表示の部品「空間・時空間の分析」「ネットワーク図」（2026-12-20）: パネルのデータの行で計算・描き、
// ますや格子・点を押すとその行を選んでほかのパネルを絞る。ほかのパネルの選択で絞った行で計算し直す・強調する。
// データは SQL だけで作る点（地図の画面の分析と同じ: 20 か所 × 15 行。船と車は 2 m、機は 55 m 離れる）。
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

const SITES = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 299)
SELECT 'R' || i AS ID, CASE (i / 20) % 3 WHEN 0 THEN '船' WHEN 1 THEN '車' ELSE '機' END AS KIND,
  139.5 + ((i % 20) % 5) * 0.05 + (i / 60) * 0.001 + CASE (i / 20) % 3 WHEN 1 THEN 0.00002 ELSE 0 END AS LON,
  35.0 + ((i % 20) / 5) * 0.05 + CASE (i / 20) % 3 WHEN 2 THEN 0.0005 ELSE 0 END AS LAT,
  strftime('%Y-%m-%d %H:%M:%S', '2026-11-01 00:00:00', '+' || ((i % 20) * 2 + (i / 20) % 2) || ' days', '+' || (i % 7) || ' hours') AS AT,
  'IMG-' || (i % 20) || '-' || (i / 60) AS IMAGE_ID, i AS N FROM n`;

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
type Sel = { panel: string; label: string };

const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });

/** 表のパネルの今の答えの列 col（ほかのパネルの選択で絞ったもの）。 */
async function shown(col: string): Promise<string[]> {
  await settled();
  return page.evaluate((c) => {
    const a = ((window as unknown as Win).__analysis.dash.results.value as Record<string, { answer?: { columns: string[]; rows: unknown[][] } }>).list.answer!;
    return a.rows.map((r) => String(r[a.columns.indexOf(c)]));
  }, col);
}
const selections = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.selections.value as Sel[]);

/** 表で KIND が kind の行を選ぶ（空は外す）。 */
async function chooseKind(kind: string): Promise<void> {
  await settled();
  await page.evaluate((k) => {
    const d = (window as unknown as Win).__analysis.dash;
    const p = (d.layout.peek() as { panels: { id: string }[] }).panels.find((x) => x.id === "list");
    const a = (d.results.peek() as Record<string, { answer: { columns: string[]; rows: unknown[][] } }>).list.answer;
    const at = a.columns.indexOf("KIND");
    const rows = a.rows.flatMap((r, i) => (r[at] === k ? [i] : []));
    if (rows.length) d.selectRows(p, rows);
    else d.clearSelection("list");
  }, kind);
  await settled();
}
const clearAll = async () => {
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.clearSelection());
  await settled();
};

/** 表示の部品のパネルを置く（置き直す）。 */
async function putView(id: string, part: string, opts: Record<string, unknown>, link = "filter", x = 0): Promise<void> {
  await page.evaluate(([i, pt, o, l, px]) => {
    const d = (window as unknown as Win).__analysis.dash;
    const p = d.blankPanel("view") as Record<string, unknown>;
    d.putPanel({ ...p, id: i, title: i, x: px, y: 0, w: 6, h: 9, data: "地点", text: `SELECT * FROM "地点"`, build: null, link: l, view: { part: pt, opts: o } });
  }, [id, part, opts, link, x] as const);
  await settled();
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
  await page.evaluate((text) => (window as unknown as Win).__analysis.dash.create([], [{ name: "地点", lang: "sql", text, key: "ID" }]), SITES);
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.loadData(["地点"]));
  await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>)["地点"]?.state === "done", null, { timeout: 60_000 });
  await page.evaluate(() => {
    const d = (window as unknown as Win).__analysis.dash;
    const p = d.blankPanel("table") as Record<string, unknown>;
    d.putPanel({ ...p, id: "list", title: "一覧", x: 0, y: 9, w: 12, h: 4, data: "地点", build: null, link: "filter", text: `SELECT ID, KIND, IMAGE_ID FROM "地点" ORDER BY N` });
  });
  await settled();
}, 90_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("空間・時空間の分析のパネル", () => {
  it("ノックス: ますを押すと、近い組の点の行でほかのパネルを絞る（もう一度押すと外す）", async () => {
    await putView("sp", "spatial", { kind: "knox", dsList: "5, 100", dtList: "1, 5", nsim: 19 });
    await page.waitForSelector(".spatialView[data-state=done] .knox td.click", { timeout: 60_000 });
    expect(await page.textContent(".spatialView .anKind")).toBe("ノックス検定");
    expect(await page.locator(".spatialView .knox td.click").count()).toBe(4);
    expect(await shown("ID")).toHaveLength(300);
    await page.locator(".spatialView .knox td.click").first().click();
    const kinds = await shown("KIND");
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds.length).toBeLessThan(300);
    // 5 m 以内の組は船と車だけ（機は 55 m 離れる）
    expect(new Set(kinds)).toEqual(new Set(["船", "車"]));
    expect((await selections()).find((s) => s.panel === "sp")?.label).toBe("5 m・1 日以内の組");
    await page.locator(".spatialView .knox td.click").first().click();
    expect(await shown("ID")).toHaveLength(300);
    expect(await selections()).toEqual([]);
    // 入れ替え 0 回: 有意かどうかは言わない
    expect(await page.textContent(".spatialView")).not.toContain("判定なし");
    await putView("sp", "spatial", { kind: "knox", dsList: "5, 100", dtList: "1, 5", nsim: 0 });
    await page.waitForFunction(() => document.querySelector(".spatialView[data-state=done]")?.textContent?.includes("入れ替え 0 回のため、偶然との違いは判定なし"), null, { timeout: 60_000 });
    expect(await page.locator(".spatialView .knox td.click").first().textContent()).toContain("p —");
  }, 90_000);

  it("ホットスポット: ほかのパネルの選択で絞った行で計算し直し、格子を押すとその点の行を選ぶ", async () => {
    await putView("sp", "spatial", { kind: "hotspot", cellKm: 2, step: 7 });
    await page.waitForSelector(".spatialView[data-kind=hotspot][data-state=done] .anMap", { timeout: 60_000 });
    expect(Number(await page.getAttribute(".spatialView .anMap", "data-cells"))).toBeGreaterThan(0);
    expect(await page.textContent(".spatialView .anNote")).toContain("300 点");
    await expect.poll(() => page.textContent(".spatialView .anStep")).toMatch(/^\d{4}-\d{2}-\d{2}（\d+ \/ \d+）$/);
    // 表で船を選ぶ → 分析は船の 100 点で
    await chooseKind("船");
    await page.waitForFunction(() => document.querySelector(".spatialView[data-state=done] .anNote")?.textContent?.includes("100 点"), null, { timeout: 60_000 });
    await clearAll();
    await page.waitForFunction(() => document.querySelector(".spatialView[data-state=done] .anNote")?.textContent?.includes("300 点"), null, { timeout: 60_000 });
    // 格子 1 を押す: その格子の点の行（この区切りになければ、すべての時間）
    await page.evaluate(() => (document.querySelector(".spatialView .anMap") as unknown as { __pick(l: number): void }).__pick(0));
    await settled();
    const sel = (await selections()).find((s) => s.panel === "sp");
    expect(sel?.label).toMatch(/^格子 1（/);
    const ids = await shown("ID");
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThan(300);
    await clearAll();
  }, 90_000);

  it("データの列が足りなければ理由（位置の列なし）", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.peek() as { panels: Record<string, unknown>[] }).panels.find((x) => x.id === "sp")!;
      d.putPanel({ ...p, text: `SELECT ID, KIND, AT FROM "地点"`, view: { part: "spatial", opts: { kind: "knox" } } });
    });
    await page.waitForSelector(".spatialView[data-state=error] .anError", { timeout: 30_000 });
    expect(await page.textContent(".spatialView .anError")).toContain("位置の列なし");
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.removePanel("sp"));
    await settled();
  }, 60_000);
});

describe("ネットワーク図のパネル", () => {
  /** 点の画面の位置（配置が落ち着いてから）。 */
  async function point(value: string): Promise<{ x: number; y: number; rows: number }> {
    await page.waitForFunction(() => {
      const c = document.querySelector(".netView canvas") as unknown as { __net?: { running(): boolean } } | null;
      return c?.__net && !c.__net.running();
    }, null, { timeout: 60_000 });
    return page.evaluate((v) => (document.querySelector(".netView canvas") as unknown as { __net: { point(v: string): { x: number; y: number; rows: number } } }).__net.point(v), value);
  }

  it("列の値が点、同じ行の値どうしが線。点を押すとその行でほかのパネルを絞る", async () => {
    await putView("net", "network", { cols: ["KIND", "IMAGE_ID"] }, "filter", 6);
    await page.waitForSelector(".netView[data-nodes='103']", { timeout: 30_000 });
    expect(await page.getAttribute(".netView", "data-edges")).toBe("300");
    expect(await page.locator(".netView .netLegend").allTextContents()).toEqual(["KIND（3）", "IMAGE_ID（100）"]);
    const ship = await point("船");
    expect(ship.rows).toBe(100);
    await page.mouse.click(ship.x, ship.y);
    const kinds = await shown("KIND");
    expect(kinds).toHaveLength(100);
    expect(new Set(kinds)).toEqual(new Set(["船"]));
    expect((await selections()).find((s) => s.panel === "net")?.label).toBe("KIND: 船");
    // 自分の選択は自分を絞らない（船と、つながる画像を強調）
    expect(await page.getAttribute(".netView", "data-nodes")).toBe("103");
    expect(await page.getAttribute(".netView", "data-marked")).toBe("101");
    // もう一度押すと外す（選択の帯が出てパネルの大きさが変わるので、位置を読み直す）
    const again = await point("船");
    await page.mouse.click(again.x, again.y);
    expect(await shown("ID")).toHaveLength(300);
  }, 90_000);

  it("ほかのパネルの選択: 絞る（作り直す）・強調する", async () => {
    await clearAll();
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = d.blankPanel("table") as Record<string, unknown>;
      d.putPanel({ ...p, id: "kinds", title: "種類", x: 0, y: 13, w: 4, h: 4, data: "地点", build: null, link: "filter", text: `SELECT KIND, COUNT(*) AS 件数 FROM "地点" GROUP BY KIND` });
    });
    await settled();
    // 種類の表で車を選ぶ（一覧も絞る）
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.peek() as { panels: { id: string }[] }).panels.find((x) => x.id === "kinds");
      const a = (d.results.peek() as Record<string, { answer: { columns: string[]; rows: unknown[][] } }>).kinds.answer;
      d.selectRows(p, a.rows.flatMap((r, i) => (r[0] === "車" ? [i] : [])));
    });
    await settled();
    await page.waitForSelector(".netView[data-nodes='101']", { timeout: 30_000 });
    expect(await page.getAttribute(".netView", "data-edges")).toBe("100");
    // 強調する: 点はすべてのまま、車の行の点に印
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.peek() as { panels: Record<string, unknown>[] }).panels.find((x) => x.id === "net")!;
      d.putPanel({ ...p, link: "highlight" });
    });
    await settled();
    await page.waitForSelector(".netView[data-nodes='103'][data-marked='101']", { timeout: 30_000 });
    await clearAll();
    await page.waitForSelector(".netView[data-nodes='103'][data-marked='0']", { timeout: 30_000 });
  }, 90_000);

  it("データのない部品は、編集中ならデータを選ぶボタン", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.startEdit();
      const p = d.blankPanel("view") as Record<string, unknown>;
      d.putPanel({ ...p, id: "blank", title: "blank", x: 0, y: 20, w: 6, h: 6, data: "", text: "", build: null, view: { part: "network" } });
    });
    const button = page.locator(".pickData").first();
    await button.waitFor({ timeout: 30_000 });
    expect(await button.textContent()).toBe("データ「地点」");
    await button.click();
    await settled();
    const p = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string; data: string; text: string }[] }).panels.find((x) => x.id === "blank"));
    expect(p?.data).toBe("地点");
    expect(p?.text).toBe(`SELECT * FROM "地点"`);
  }, 60_000);

  it("ページの誤りなし・書き込みなし", () => {
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
});
