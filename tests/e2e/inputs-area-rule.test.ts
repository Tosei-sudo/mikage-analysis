// 入力「画像の評価」: 評価に出す地域の基準（設定ファイルの imageReviews.areas, 2026-12-24）。基準に合う地名だけが並び、
// 「基準外も表示」でほかの地名も出て評価できる。並べる地名は MIKAGE が決める（core/area_rule.py。QGIS の「評価…」と同じ）。
// 模擬サーバーのデータはほかの e2e と共有なので、書いた評価は最後に消す。
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const REVIEWS = `http://127.0.0.1:${Number(process.env.MOCK_PORT || 8790)}/arcgis/rest/services/Work/FeatureServer/2`;
const tmp = mkdtempSync(join(tmpdir(), "mikage-area-rule-"));
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];

function start(): Promise<string> {
  const text = readFileSync(inject("config"), "utf-8");
  const ruled = text.replace(/"imageReviews":\s*("[^"]+")/, '"imageReviews": { "url": $1, "areas": { "kinds": ["港"] } }');
  expect(ruled).not.toBe(text);
  const config = join(tmp, "config.json");
  writeFileSync(config, ruled, "utf-8");
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", config], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

async function saved(id: string): Promise<unknown[][]> {
  const r = await fetch(`${REVIEWS}/query?where=${encodeURIComponent(`IMAGE_ID='${id}'`)}&outFields=*&f=json`);
  return ((await r.json()) as { features: { attributes: Record<string, unknown> }[] }).features.map((f) => [f.attributes.NAMED_AREA_NAME, f.attributes.RATING]);
}

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as { __analysis?: { S: { cfg: unknown } } }).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
  await page.click("#dashAddPanel");
  await page.click("#addInput-review");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  rmSync(tmp, { recursive: true, force: true });
});

describe("評価に出す地域の基準", () => {
  it("基準に合う地名だけが並び、「基準外も表示」でほかの地名も評価できる", async () => {
    const box = page.locator("section[data-kind=input]");
    const pick = box.locator("select[aria-label=対象の画像]");
    await pick.locator("option").nth(1).waitFor({ state: "attached", timeout: 60_000 });
    const id = (await pick.locator("option").nth(1).getAttribute("value"))!;
    await pick.selectOption(id);
    const rows = box.locator(".reviewRow");
    const names = () => rows.locator("td:first-child > div:first-child").allTextContents();
    await rows.first().waitFor({ timeout: 60_000 });
    expect(await names()).toEqual(["画像全体", "横須賀港"]);
    await box.getByText("地名 1 件（基準: 種類 港）").waitFor();
    // 押すとほかの地名が後ろに。書きかけは残る
    await rows.nth(1).locator("input").fill("書きかけ");
    const others = box.locator(".outsideReview");
    await others.click();
    await expect.poll(names, { timeout: 30_000 }).toHaveLength(5);
    expect((await names()).slice(0, 2)).toEqual(["画像全体", "横須賀港"]);
    expect(await rows.nth(1).locator("input").inputValue()).toBe("書きかけ");
    await rows.nth(1).locator("input").fill("");
    const bay = rows.filter({ hasText: "東京湾" });
    expect(await bay.textContent()).toContain("基準外");
    // 評価したものは、戻しても見えたまま保存でき、次からは基準外でも並ぶ
    await bay.locator(".rating", { hasText: /^不可$/ }).click();
    await others.click();
    expect(await names()).toEqual(["画像全体", "横須賀港", "東京湾"]);
    await box.locator(".saveReview").click();
    await expect.poll(() => saved(id), { timeout: 30_000 }).toEqual([["東京湾", "不可"]]);
    await expect.poll(() => bay.textContent()).toContain("保存済み");
    expect(await bay.textContent()).not.toContain("基準外");
    // 評価を外して保存（後始末）: 行が消え、また基準外に
    await bay.locator(".rating", { hasText: /^不可$/ }).click();
    await box.locator(".saveReview").click();
    await expect.poll(() => saved(id), { timeout: 30_000 }).toEqual([]);
    await expect.poll(names).toEqual(["画像全体", "横須賀港"]);
    expect(errors).toEqual([]);
  });
});
