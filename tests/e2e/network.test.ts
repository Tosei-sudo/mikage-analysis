// ネットワーク図: 設定ファイルを開き、起点から・全部・種類でまとめる。
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

const PAGE = pathToFileURL(join(__dirname, "..", "..", "dist", "index.html")).href;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const S = () => page.evaluate(() => {
  const s = (window as unknown as { __analysis: { S: { nodes: Map<string, unknown>; shown: Set<string> } } }).__analysis.S;
  return { nodes: s.nodes.size, shown: s.shown.size };
});
const idle = () => page.waitForFunction(() => document.getElementById("progress")!.classList.contains("hidden"), null, { timeout: 60_000 });

beforeAll(async () => {
  // 模擬サーバーは CORS の応答を返さないので、ファイルとして開いたページから読めるようにする
  browser = await chromium.launch({ args: ["--disable-web-security"] });
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(PAGE);
});
afterAll(async () => { await browser?.close(); });

describe("ネットワーク図", () => {
  it("設定ファイルを開くと基礎情報を読む", async () => {
    await page.setInputFiles("#configInput", inject("config"));
    await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
    await idle();
    expect(await page.textContent("#status")).toMatch(/表を見つけ、基礎情報 \d+ 件を読んだ/);
    expect((await S()).nodes).toBeGreaterThan(5);
  });

  it("起点から 2 段たどる", async () => {
    await page.fill("#search", "横須賀本港");
    await page.waitForSelector("#hits:not(.hidden)");
    await page.waitForFunction(() => !document.getElementById("hits")!.textContent!.includes("探しています"), null, { timeout: 30_000 });
    expect(await page.textContent("#hits")).toContain("NA-000102");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    await idle();
    expect((await S()).shown).toBeGreaterThan(3);
    expect(await page.textContent("#detail")).toContain("横須賀本港");
  });

  it("全部を読み、種類でまとめる", async () => {
    await page.click("#modeAll");
    await page.selectOption("#period", "0");
    await page.click("#btnLoadAll");
    await page.waitForTimeout(300);
    await idle();
    const all = await S();
    expect(all.shown).toBeGreaterThan(10);
    await page.check("#byKind");
    await page.waitForTimeout(500);
    expect(await page.textContent("#info")).toMatch(/点 \d+/);
    await page.uncheck("#byKind");
  });

  it("ページのエラーがない", () => {
    expect(errors).toEqual([]);
  });
});
