// ひな形を選ぶ窓（見出し・検索・見取り図）と、場面ごとのひな形（2026-12-22）: 模擬サーバーの表でどのパネルも問えて、押すとほかのパネルが絞られる。
// MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの）から開く。書き込まない。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";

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
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/\S+\//);
      if (m) ok(m[0]);
    });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown } & ((...a: unknown[]) => unknown)> } };
type R = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][] } }>;
const results = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.results.value as R);
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running");
}, null, { timeout: 60_000 });

async function openDialog(): Promise<void> {
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
  await page.click("#dashTemplates");
  await page.waitForSelector("#templateSearch");
}
/** ひな形から作って、データとパネルを問い終えるまで待つ。 */
async function make(id: string): Promise<R> {
  await openDialog();
  await page.click(`.dashTemplate[data-template=${id}]`);
  await page.waitForSelector("section[data-panel=t2]", { timeout: 60_000 });
  await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).every((x) => x.state !== "running"), null, { timeout: 60_000 });
  await settled();
  return results();
}
const troubles = async () => page.evaluate(() => {
  const d = (window as unknown as Win).__analysis.dash;
  const list = (r: R) => Object.entries(r).filter(([, x]) => x.error).map(([k, x]) => `${k}: ${x.error}`);
  return [...list(d.dataResults.value as R), ...list(d.results.value as R)];
});

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await page.click("#viewDashboard");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("ひな形を選ぶ窓", () => {
  it("場面ごとの見出し・見取り図・検索（中の部品の名前でも）。合うものがなければその旨", async () => {
    await openDialog();
    expect(await page.locator("#templateList h3").allInnerTexts()).toEqual([
      expect.stringContaining("現場の作業"), expect.stringContaining("撮像計画"), expect.stringContaining("観測と分析"), expect.stringContaining("品質と報告"),
    ]);
    const all = await page.locator(".dashTemplate").count();
    expect(await page.locator(".dashTemplate svg.templatePlan rect").count()).toBeGreaterThan(all * 3);
    expect(await page.getAttribute(".dashTemplate[data-template=workbench] svg", "aria-label")).toBe("配置: 画像のカード・画像を見る・画像の観測記録・画像の評価");
    await page.fill("#templateSearch", "引き継ぎメモ");
    expect(await page.locator(".dashTemplate").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.template))).toEqual(["shift"]);
    await page.fill("#templateSearch", "ないもの");
    expect(await page.innerText("#templateList")).toContain("「ないもの」に合うひな形なし");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#templateSearch", { state: "detached" });
  });
});

describe("現場の作業", () => {
  it("判読の作業台: カードを押すと、その画像の観測記録だけに。評価の対象もその画像", async () => {
    await make("workbench");
    expect(await troubles()).toEqual([]);
    // 模擬サーバーの記録は 7 日前の画像のもの
    await page.click("text=/^30 日$/");
    await settled();
    const r = await results();
    const all = r.t4.answer!.rows.length;
    expect(all).toBeGreaterThan(0);
    await page.waitForSelector("section[data-panel=t2] .imageCard", { timeout: 60_000 });
    const cards = page.locator("section[data-panel=t2] .imageCard");
    const n = await cards.count();
    expect(n).toBe(r.t2.answer!.rows.length);
    const id = r.t2.answer!.columns.indexOf("IMG_ID");
    const counts: number[] = [];
    for (let i = 0; i < n; i++) {
      await cards.nth(i).locator("text=/^20\\d\\d-/").first().click();
      // 評価の対象の欄が、押した画像に
      await page.waitForFunction((x) => document.querySelector("section[data-panel=t5]")?.textContent?.includes(x), String(r.t2.answer!.rows[i][id]), { timeout: 30_000 });
      await settled();
      counts.push((await results()).t4.answer!.rows.length);
    }
    expect(counts.reduce((a, b) => a + b, 0)).toBe(all);
    expect(counts).toContain(0);
  });

  it.each(["recordCheck", "shift", "requestDesk", "eventDesk"])("%s: どのデータ・パネルも問える", async (id) => {
    await make(id);
    expect(await troubles()).toEqual([]);
  });

  it("イベント対応: イベントを選ぶと、範囲と期間の中の観測記録だけに", async () => {
    const r = await make("eventDesk");
    const all = r.t6.answer!.rows.length;
    const cards = r.t2.answer!.rows.length;
    expect(cards).toBeGreaterThan(0);
    const counts = await page.evaluate(async (n) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { id: string }[] }).panels.find((x) => x.id === "t2")!;
      const out: number[] = [];
      for (let i = 0; i < n; i++) {
        d.selectRows(p, [i], false);
        await new Promise((ok) => setTimeout(ok, 200));
        out.push((d.results.value as R).t6.answer!.rows.length);
      }
      return out;
    }, cards);
    // イベントと記録の組ごとに 1 行なので、イベントごとの数を足すと全部
    expect(counts.reduce((a, b) => a + b, 0)).toBe(all);
  });
});

describe("品質と報告", () => {
  it.each(["imageReviews", "weekly"])("%s: どのデータ・パネルも問える", async (id) => {
    await make(id);
    expect(await troubles()).toEqual([]);
  });

  it("AI 検出の精度: 照合・画像ごと・推移の 3 つの見方。クラスを選ぶと検出が減り、正解は検出のある画像の記録だけ", async () => {
    const r = await make("aiAccuracy");
    expect(await troubles()).toEqual([]);
    const all = r.t6.answer!.rows.length;
    expect(all).toBeGreaterThan(0);
    const shown = await page.evaluate(() => ["t3", "t4", "t5"].map((id) => document.querySelector(`section[data-panel=${id}] [aria-pressed=true], section[data-panel=${id}] [data-state=on], section[data-panel=${id}] [aria-selected=true]`)?.textContent));
    expect(shown).toEqual(["照合", "画像ごと", "モデルの推移"]);
    const images = r.t6.answer!.columns.indexOf("IMAGE_ID");
    const truth = r["t6~obs"].answer!;
    const ids = new Set(r.t6.answer!.rows.map((x) => x[images]));
    expect(truth.rows.every((x) => ids.has(x[truth.columns.indexOf("IMAGE_ID")]))).toBe(true);
    const cls = r.t2.answer!;
    await page.evaluate((v) => {
      const d = (window as unknown as Win).__analysis.dash;
      d.setSelector((d.layout.value as { panels: { id: string }[] }).panels.find((x) => x.id === "t2")!, { list: [v] });
    }, String(cls.rows[0][0]));
    await page.waitForFunction((n) => {
      const x = ((window as unknown as Win).__analysis.dash.results.value as R).t6;
      return x.state !== "running" && x.answer!.rows.length > 0 && x.answer!.rows.length < n;
    }, all, { timeout: 30_000 });
  });
});

describe("全体", () => {
  it("書き込みの要求なし・ページのエラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
