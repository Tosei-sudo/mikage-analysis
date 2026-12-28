// ネットワーク図: 設定ファイルを開き、起点から・全部・種類でまとめる。
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

const PAGE = inject("page");
let browser: Browser;
let page: Page;
const errors: string[] = [];
const S = () => page.evaluate(() => {
  const s = (window as unknown as { __analysis: { S: { nodes: Map<string, unknown>; shown: Set<string> } } }).__analysis.S;
  return { nodes: s.nodes.size, shown: s.shown.size };
});
const idle = () => page.waitForFunction(() => document.getElementById("progress")!.classList.contains("hidden"), null, { timeout: 60_000 });

beforeAll(async () => {
  // 模擬サーバーは CORS の応答を返さないので、MIKAGE なしのページ（localhost）から読めるようにする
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
    expect(await page.textContent("#status")).toMatch(/表、基礎情報 \d+ 件を取得/);
    expect((await S()).nodes).toBeGreaterThan(5);
  });

  it("起点から 2 段たどる", async () => {
    await page.fill("#search", "横須賀本港");
    await page.waitForSelector("#hits:not(.hidden)");
    await page.waitForFunction(() => !document.getElementById("hits")!.textContent!.includes("検索中"), null, { timeout: 30_000 });
    expect(await page.textContent("#hits")).toContain("NA-000102");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    await idle();
    expect((await S()).shown).toBeGreaterThan(3);
    expect(await page.textContent("#detail")).toContain("横須賀本港");
  });

  it("「段数」を変えると、すぐ描き直す。自分で広げた点は残る", async () => {
    const shown = () => page.evaluate(() => [...(window as unknown as { __analysis: { S: { shown: Set<string> } } }).__analysis.S.shown].sort());
    const steps = async (n: string) => { await page.selectOption("#steps", n); await page.waitForTimeout(100); await idle(); return shown(); };
    const two = await shown();
    const one = await steps("1");
    expect(one.length).toBeLessThan(two.length);
    expect(one.every((id) => two.includes(id))).toBe(true);
    const three = await steps("3");
    expect(two.every((id) => three.includes(id))).toBe(true);
    expect(await steps("2")).toEqual(two);
    // 続けて変えたら、最後の段数に
    await page.selectOption("#steps", "3");
    await page.selectOption("#steps", "1");
    await page.waitForTimeout(300);
    await idle();
    expect(await shown()).toEqual(one);
    // 1 段目の点を自分で広げてから増減しても、広げた点は残る
    const [from, added] = await page.evaluate(async () => {
      const { S, graph } = (window as unknown as { __analysis: { S: { shown: Set<string>; starts: Set<string>; view: { nodes: { id: string; node?: { queried?: boolean } }[]; byId: Map<string, unknown> } }; graph: { expandView: (v: unknown) => Promise<void> } } }).__analysis;
      for (const v of S.view.nodes) {
        if (!v.node || S.starts.has(v.id)) continue;
        const before = new Set(S.shown);
        await graph.expandView(v);
        const more = [...S.shown].filter((id) => !before.has(id));
        if (more.length) return [v.id, more];
      }
      return ["", []] as [string, string[]];
    });
    expect(added.length).toBeGreaterThan(0);
    await steps("2");
    const again = await steps("1");
    expect([...added, from].every((id) => again.includes(id))).toBe(true);
    // 消去したら、変えても何も出ない
    await page.click("#btnClear");
    expect(await steps("3")).toEqual([]);
    await page.selectOption("#steps", "2");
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
