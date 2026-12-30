// 大きさ: どの辺・角からでも 1/4 刻みで変えられる、右の欄で数で決める、画面全体の横幅・段の高さ・パネルの間。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];

type Box = { id: string; x: number; y: number; w: number; h: number };
type Layout = { panels: Box[]; size?: Record<string, number>; height: string };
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

const layout = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as unknown as Layout);
const at = async () => Object.fromEntries((await layout()).panels.map((p) => [p.id, [p.x, p.y, p.w, p.h]]));
const rect = async (sel: string) => (await page.locator(sel).boundingBox())!;
const grid = () => rect(".dashGrid");
const gap = async () => (await layout()).size?.gap ?? 8;
/** パネルの辺・角をつかんで、列・段の数だけ動かす。 */
async function drag(id: string, grip: string, cols: number, rows: number, during?: () => Promise<void>) {
  const col = ((await grid()).width + (await gap())) / 12;
  const row = Number(await page.locator(".dashGrid").getAttribute("data-row-px")) + (await gap());
  const b = await rect(`section[data-panel=${id}] [data-grip=${grip}]`);
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + cols * col, y + rows * row, { steps: 5 });
  await during?.();
  await page.mouse.up();
}

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  const P = (id: string, [x, y, w, h]: number[]) => ({
    id, kind: "text", title: id, x, y, w, h, lang: "sql", text: "", chart: null, map: [], number: null, body: `${id} の本文`, script: "", pick: null, data: "", link: "filter", build: null,
  });
  await page.evaluate((p) => (window as unknown as Win).__analysis.dash.create(p, [], []), [P("a", [0, 0, 6, 4]), P("b", [6, 0, 6, 4]), P("c", [0, 4, 4, 4]), P("d", [4, 4, 8, 4])]);
  await page.waitForSelector("section[data-panel=d]");
}, 120_000);

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("ダッシュボードの大きさ", () => {
  it("左の辺・上の辺・左上の角から。隣との境目がいっしょに動き、大きさを数で出す", async () => {
    await drag("b", "w", -0.75, 0, async () => {
      expect(await page.locator("section[data-panel=b] .sizeTip").textContent()).toBe("幅 27 / 48 ・ 高さ 16");
    });
    expect(await at()).toEqual({ a: [0, 0, 5.25, 4], b: [5.25, 0, 6.75, 4], c: [0, 4, 4, 4], d: [4, 4, 8, 4] });
    expect(await page.locator(".sizeTip").count()).toBe(0);
    // d の上の辺: 上の a と b が縮む
    await drag("d", "n", 0, -0.5);
    expect(await at()).toEqual({ a: [0, 0, 5.25, 3.5], b: [5.25, 0, 6.75, 3.5], c: [0, 3.5, 4, 4], d: [4, 3.5, 8, 4.5] });
    await page.click("button[aria-label=元に戻す]");
    await drag("d", "nw", 0.5, 0.25);
    expect((await at()).d).toEqual([4.5, 4.25, 7.5, 3.75]);
    expect((await at()).c).toEqual([0, 4, 4.5, 4]);
    // 隣り合うパネルの間は、刻みの途中でも 8 px
    const [a, b] = [await rect("section[data-panel=a]"), await rect("section[data-panel=b]")];
    expect(b.x - (a.x + a.width)).toBeCloseTo(8, 1);
    await page.click("button[aria-label=元に戻す]");
    await page.click("button[aria-label=元に戻す]");
    expect(await at()).toEqual({ a: [0, 0, 6, 4], b: [6, 0, 6, 4], c: [0, 4, 4, 4], d: [4, 4, 8, 4] });
  });

  it("運んでいる間に並びが変わり、画面の外で離しても、そこで終わる（あとのマウスに付いてこない）", async () => {
    const start = await at();
    const h = await rect("section[data-panel=a] header");
    await page.mouse.move(h.x + 60, h.y + 12);
    await page.mouse.down();
    await page.mouse.move(h.x + 90, 600, { steps: 6 });
    await page.mouse.move(h.x + 100, 1400, { steps: 3 }); // 画面（900）の下の外
    await page.mouse.up();
    const dropped = await at();
    expect(dropped.a[1]).toBeGreaterThan(0);
    await page.mouse.move(h.x + 500, 300, { steps: 6 });
    await page.waitForTimeout(200);
    expect(await at()).toEqual(dropped);
    // 運んだことは 1 回で戻る
    await page.click("button[aria-label=元に戻す]");
    expect(await at()).toEqual(start);
  });

  it("右の欄: パネルを押すと切り替わり、幅と高さを数で。続けて変えた分は 1 回で戻る", async () => {
    await page.click("#dashLook");
    const pane = page.locator(".lookPane");
    await pane.getByRole("tab", { name: "このパネル" }).click();
    await page.click("section[data-panel=a] h3");
    expect(await pane.textContent()).toContain("「a」");
    const w = pane.getByRole("spinbutton", { name: "幅" });
    expect(await w.inputValue()).toBe("24");
    await w.fill("30");
    expect((await at()).a[2]).toBe(6); // 打っている途中では動かさない
    await w.press("Enter");
    await expect.poll(async () => (await at()).a[2]).toBe(7.5);
    expect((await at()).b).toEqual([7.5, 0, 4.5, 4]);
    await w.press("ArrowUp");
    await w.press("ArrowUp");
    await expect.poll(async () => (await at()).a[2]).toBe(8);
    await w.press("Control+z");
    await expect.poll(async () => (await at()).a[2]).toBe(6);
    await expect.poll(() => w.inputValue()).toBe("24");
    // パネルの「…」から開くと、そのパネル
    await pane.getByRole("button", { name: "大きさと見た目の欄を閉じる" }).click();
    await page.click("section[data-panel=d] button[aria-label='パネル「d」の操作']");
    await page.getByRole("menuitem", { name: "大きさと見た目…" }).click();
    expect(await pane.textContent()).toContain("「d」");
    expect(await pane.getByRole("spinbutton", { name: "高さ" }).inputValue()).toBe("16");
  });

  it("全体: 横幅・段の高さ・パネルの間。保存の形にも残る", async () => {
    const pane = page.locator(".lookPane");
    await pane.getByRole("tab", { name: "全体" }).click();
    await pane.getByRole("combobox", { name: "画面の横幅" }).selectOption("px");
    const px = pane.getByRole("spinbutton", { name: "画面の横幅（px）" });
    await px.fill("2000");
    await px.press("Enter");
    await expect.poll(async () => (await grid()).width).toBe(2000);
    // 画面より広いので、中だけ横にスクロール
    expect(await page.evaluate(() => { const s = document.querySelector(".dashScroll")!; return s.scrollWidth > s.clientWidth && document.documentElement.scrollWidth <= innerWidth; })).toBe(true);
    await px.fill("800");
    await px.press("Enter");
    await expect.poll(async () => (await grid()).width).toBe(800);
    const [g, s] = [await grid(), await rect(".dashScroll")];
    expect(Math.abs(g.x + g.width / 2 - (s.x + s.width / 2))).toBeLessThan(8); // 狭ければ中央
    await pane.getByRole("combobox", { name: "画面の高さ" }).selectOption("scroll");
    const row = pane.getByRole("spinbutton", { name: "1 段の高さ（px）" });
    await row.fill("80");
    await row.press("Enter");
    const between = pane.getByRole("spinbutton", { name: "パネルの間（px）" });
    await between.fill("20");
    await between.press("Enter");
    await expect.poll(async () => (await rect("section[data-panel=a]")).height).toBe(80 * 4 + 20 * 3);
    const [a, b, c] = [await rect("section[data-panel=a]"), await rect("section[data-panel=b]"), await rect("section[data-panel=c]")];
    expect(b.x - (a.x + a.width)).toBeCloseTo(20, 1);
    expect(c.y - (a.y + a.height)).toBe(20);
    expect((await layout()).size).toEqual({ width: 800, row: 80, gap: 20 });
    // 標準に戻すと残さない
    await pane.getByRole("combobox", { name: "画面の横幅" }).selectOption("");
    await row.fill("56");
    await row.press("Enter");
    await between.fill("8");
    await between.press("Enter");
    await expect.poll(async () => (await layout()).size).toBeUndefined();
    expect(errors).toEqual([]);
  });

  it("保存していない直しがあるまま読み直すと、ブラウザが確かめる。やめたあとは聞かない", async () => {
    const asked: string[] = [];
    page.on("dialog", (d) => { asked.push(d.type()); void d.dismiss(); });
    const before = await layout();
    await page.evaluate(() => location.reload());
    await expect.poll(() => asked).toEqual(["beforeunload"]);
    expect(await layout()).toEqual(before); // とどまり、直しは残る
    await page.evaluate(() => { (window as unknown as Win).__analysis.dash.close(true); });
    await Promise.all([page.waitForNavigation(), page.evaluate(() => location.reload())]);
    expect(asked).toEqual(["beforeunload"]);
  });
});
