// 見た目: 文字の大きさ・色・枠を、パネルごとと全体で変える（右の欄「大きさと見た目」）。グラフ・地図（canvas）も合わせて塗り直し、押した所がずれない。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { chartReady, clickMark } from "./chart";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown } & ((...a: unknown[]) => unknown)> } };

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

/** 300 行（種別 3 つ・画像 100 枚）。 */
const SITES = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 299)
SELECT 'R' || i AS ID, CASE (i / 20) % 3 WHEN 0 THEN '船' WHEN 1 THEN '車' ELSE '機' END AS KIND,
  139.5 + ((i % 20) % 5) * 0.05 + (i / 60) * 0.001 + CASE (i / 20) % 3 WHEN 1 THEN 0.00002 ELSE 0 END AS LON,
  35.0 + ((i % 20) / 5) * 0.05 + CASE (i / 20) % 3 WHEN 2 THEN 0.0005 ELSE 0 END AS LAT,
  strftime('%Y-%m-%d %H:%M:%S', '2026-11-01 00:00:00', '+' || ((i % 20) * 2 + (i / 20) % 2) || ' days', '+' || (i % 7) || ' hours') AS AT,
  'IMG-' || (i % 20) || '-' || (i / 60) AS IMAGE_ID, i AS N FROM n`;
type Panel = { id: string; look?: Record<string, unknown> };
const layout = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as { panels: Panel[]; look?: Record<string, unknown> });
const lookOf = async (id: string) => (await layout()).panels.find((p) => p.id === id)?.look;
const call = (name: string, ...args: unknown[]) => page.evaluate(([n, a]) => { (window as unknown as Win).__analysis.dash[n as string](...(a as unknown[])); }, [name, args] as const);
const css = (sel: string, prop: string) => page.locator(sel).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);
const picked = () => page.evaluate(() => ((window as unknown as Win).__analysis.dash.selections.value as { panel: string; label: string }[]).map((x) => x.label));
/** グラフの canvas に、その色（#rrggbb）の画素があるか。 */
const painted = (id: string, color: string) => page.evaluate(([id, c]) => {
  const want = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  for (const el of document.querySelectorAll<HTMLCanvasElement>(`section[data-panel=${id}] canvas`)) {
    const d = el.getContext("2d")!.getImageData(0, 0, el.width, el.height).data;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] === 255 && d[i] === want[0] && d[i + 1] === want[1] && d[i + 2] === want[2]) return true;
  }
  return false;
}, [id, color] as const);
const pane = () => page.locator(".lookPane");
const type = async (name: string, v: string) => {
  const box = pane().getByRole("spinbutton", { name });
  await box.fill(v);
  await box.press("Enter");
};

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, colorScheme: "light" });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  const P = (id: string, kind: string, [x, y, w, h]: number[], more: object) => ({
    id, kind, title: id, x, y, w, h, lang: "sql", text: "", chart: null, map: [], number: null, body: "", script: "", pick: null, data: "地点", link: "filter", build: null, ...more,
  });
  await page.evaluate(([p, text]) => (window as unknown as Win).__analysis.dash.create(p, [{ name: "地点", lang: "sql", text, key: "ID" }], []), [[
    P("c", "chart", [0, 0, 6, 5], { text: `SELECT KIND, COUNT(*) AS N FROM "地点" GROUP BY 1 ORDER BY 1`, chart: { kind: "bar", x: "KIND", ys: ["N"], color: "" }, link: "none" }),
    P("t", "table", [6, 0, 6, 5], { text: `SELECT ID, KIND FROM "地点"`, link: "none" }),
    P("n", "view", [0, 5, 6, 6], { view: { part: "network", opts: { cols: ["KIND", "IMAGE_ID"] } }, text: `SELECT * FROM "地点"`, link: "none" }),
    P("m", "map", [6, 5, 6, 6], { text: `SELECT * FROM "地点"`, link: "none" }),
  ], SITES] as const);
  // 絞り込みの印（行・点）を見るので、図も描けてから
  await page.waitForSelector(".netView[data-nodes='103']", { timeout: 60_000 });
  await page.waitForFunction(() => ["c", "t", "m"].every((id) => ((window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>)[id]?.state === "done"), null, { timeout: 60_000 });
  await chartReady(page, "section[data-panel=c]");
  await page.click("#dashLook");
}, 120_000);

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("ダッシュボードの見た目", () => {
  it("文字の大きさ: 表の行の高さ・グラフもそろって変わり、押した所がずれない", async () => {
    await page.click("section[data-panel=t] h3");
    const row = async (id: string) => (await page.locator(`section[data-panel=${id}] tbody tr`).nth(1).boundingBox())!.height;
    const before = await row("t");
    await clickMark(page, "section[data-panel=c]", "v0", 1);
    await expect.poll(async () => (await picked()).length).toBe(1);
    const want = await picked();
    await call("clearSelection");
    await page.click("section[data-panel=t] h3");
    await type("本文（%）", "150");
    expect(await lookOf("t")).toEqual({ text: 150 });
    expect((await row("t")) / before).toBeCloseTo(1.5, 1);
    await call("setPanelLook", "c", { text: 150, head: 200 });
    expect((await page.locator("section[data-panel=c] header").boundingBox())!.height).toBe(64);
    // グラフは作り直してから（文字がぼけないよう細かく）
    await expect.poll(() => page.locator("section[data-panel=c] canvas").first().evaluate((c) => (c as HTMLCanvasElement).width / (c as HTMLCanvasElement).clientWidth)).toBeCloseTo(1.5, 1);
    await clickMark(page, "section[data-panel=c]", "v0", 1);
    await expect.poll(picked).toEqual(want);
    await call("clearSelection");
    // 表の右クリックのメニューは、押した所に出る
    const cell = (await page.locator("section[data-panel=t] tbody tr").nth(3).locator("td").first().boundingBox())!;
    await page.mouse.click(cell.x + 10, cell.y + 10, { button: "right" });
    const menu = (await page.locator(".valueMenu").boundingBox())!;
    expect(Math.abs(menu.x - (cell.x + 10)) + Math.abs(menu.y - (cell.y + 10))).toBeLessThan(20);
    await page.keyboard.press("Escape");
  });

  it("ネットワーク図・地図: 大きくしても点を押せる。地図は拡大せず凡例などの字だけ", async () => {
    await call("setPanelLook", "n", { text: 130 });
    await call("setPanelLook", "m", { text: 130 });
    await page.waitForFunction(() => { const c = document.querySelector(".netView canvas") as unknown as { __net?: { running(): boolean } } | null; return c?.__net && !c.__net.running(); }, null, { timeout: 60_000 });
    const at = await page.evaluate(() => (document.querySelector(".netView canvas") as unknown as { __net: { point(v: string): { x: number; y: number } } }).__net.point("船"));
    await page.mouse.click(at.x, at.y);
    await expect.poll(async () => (await picked()).join()).toContain("船");
    await call("clearSelection");
    expect(await page.locator("section[data-panel=n] [data-scale='1.3']").count()).toBe(1);
    expect(await page.locator("section[data-panel=m] [data-scale]").count()).toBe(0);
    expect(await css("section[data-panel=m] .panelMap", "--fs")).toBe("1.3");
    await page.click("section[data-panel=m] button[aria-label=凡例]");
    expect(await css("section[data-panel=m] .mapLegend", "font-size")).toBe("14.3px");
    await page.click("section[data-panel=m] button[aria-label=凡例]");
  });

  it("色: 背景を決めると文字も読める色に。グラフ（canvas）も塗り直す。ほかのパネルは変わらない。Ctrl+Z で戻る", async () => {
    await page.click("section[data-panel=c] h3");
    await pane().locator("input[type=color][aria-label=背景]").fill("#16324f");
    await expect.poll(() => css("section[data-panel=c]", "background-color")).toBe("rgb(22, 50, 79)");
    expect(await css("section[data-panel=c] h3", "color")).toBe("rgb(240, 240, 240)");
    expect(await css("section[data-panel=t]", "background-color")).toBe("rgb(255, 255, 255)");
    await pane().locator("[data-palette=distinct]").click();
    await expect.poll(() => painted("c", "#91edff")).toBe(true);
    await pane().locator("input[type=color][aria-label=題]").fill("#ffcc00");
    await expect.poll(() => css("section[data-panel=c] h3", "color")).toBe("rgb(255, 204, 0)");
    expect(await lookOf("c")).toEqual({ text: 150, head: 200, bg: "#16324f", chart: "distinct", title: "#ffcc00" });
    // ほかのパネルにも
    await pane().getByRole("button", { name: "ほかのパネルにも同じ見た目" }).click();
    expect(await css("section[data-panel=t]", "background-color")).toBe("rgb(22, 50, 79)");
    expect(await lookOf("m")).toEqual(await lookOf("c"));
    await page.keyboard.press("Control+z");
    expect(await lookOf("t")).toEqual({ text: 150 });
    await pane().getByRole("button", { name: "題を文字と同じに戻す" }).click();
    expect(await lookOf("c")).toEqual({ text: 150, head: 200, bg: "#16324f", chart: "distinct" });
    await pane().getByRole("button", { name: "標準に戻す" }).click();
    expect(await lookOf("c")).toBeUndefined();
    await expect.poll(() => painted("c", "#257de0")).toBe(true);
    await call("clearPanelLook", "t");
  });

  it("全体: テンプレートで画面とパネルの色。ほかの画面では元の色、戻ると同じ。標準で消える", async () => {
    await pane().getByRole("tab", { name: "全体" }).click();
    await pane().getByRole("radio", { name: "紺" }).click();
    expect(await css("section[data-panel=c]", "background-color")).toBe("rgb(19, 40, 74)");
    expect(await css("body", "background-color")).toBe("rgb(12, 26, 48)");
    expect(await css("body", "color")).toBe("rgb(240, 240, 240)");
    await expect.poll(() => painted("c", "#4c90df")).toBe(true);
    // 暗い画面の中の、明るい背景のパネル: 入力などの見た目も明るいほう
    await call("setPanelLook", "t", { bg: "#ffffff" });
    expect(await css("section[data-panel=t]", "color-scheme")).toBe("light");
    expect(await css("section[data-panel=t] td", "color")).toBe("rgb(29, 36, 51)");
    await toView(page, "#viewSql");
    expect(await css("body", "background-color")).toBe("rgb(246, 247, 249)");
    await toView(page, "#viewDashboard");
    await expect.poll(() => css("body", "background-color")).toBe("rgb(12, 26, 48)");
    await call("clearPanelLook", "t");
    await pane().getByRole("radio", { name: "標準" }).first().click();
    expect((await layout()).look).toBeUndefined();
    expect(await css("body", "background-color")).toBe("rgb(246, 247, 249)");
    expect(await page.evaluate(() => document.documentElement.getAttribute("style") ?? "")).toBe("");
  });

  it("枠: 題なしは、見ているときマウスを乗せるとメニューだけ。枠線なし・角の丸み", async () => {
    await pane().getByRole("checkbox", { name: "題を表示" }).click();
    await pane().getByRole("checkbox", { name: "枠線" }).click();
    await type("角の丸み（px）", "0");
    expect((await layout()).look).toEqual({ header: false, frame: false, round: 0 });
    // 編集中は、運ぶために題の行を出す
    expect(await page.locator("section[data-panel=c] header").textContent()).toContain("編集中だけ表示");
    // このパネルだけ題を出す
    await page.click("section[data-panel=t] h3");
    await pane().getByRole("checkbox", { name: "題を表示" }).click();
    expect(await lookOf("t")).toEqual({ header: true });
    await page.evaluate(() => { (window as unknown as Win).__analysis.dash.editing.value = false; });
    expect(await page.locator("section[data-panel=t] h3").isVisible()).toBe(true);
    expect(await css("section[data-panel=c]", "border-top-color")).toBe("rgba(0, 0, 0, 0)");
    expect(await css("section[data-panel=c]", "border-radius")).toBe("0px");
    await expect.poll(() => css("section[data-panel=c] header", "opacity")).toBe("0");
    const [box, chart] = [(await page.locator("section[data-panel=c]").boundingBox())!, (await page.locator("section[data-panel=c] .echart").boundingBox())!];
    expect(chart.y - box.y).toBeLessThan(20); // 題の行の分も中身に
    await page.hover("section[data-panel=c] .echart");
    await expect.poll(() => css("section[data-panel=c] header", "opacity")).toBe("1");
    await page.click("section[data-panel=c] header button");
    await page.getByRole("menu").waitFor();
    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
  });
});
