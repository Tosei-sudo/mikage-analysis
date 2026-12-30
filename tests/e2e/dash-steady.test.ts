// ダッシュボードの配置が揺れない: 行を押して絞り込んでも押した行はマウスの下のまま、表の列幅は中身で変わらない、
// 大きさを変えると接しているパネルの辺だけが動く（ほかの段は動かない）、編集中は段の高さを変えない。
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

const layout = () => page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: Box[] }).panels.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })));
const rowPx = () => page.evaluate(() => Number((document.querySelector(".dashGrid") as HTMLElement).dataset.rowPx));
const widths = (id: string) => page.evaluate((id) => [...document.querySelectorAll(`section[data-panel=${id}] thead th`)].map((t) => Math.round(t.getBoundingClientRect().width)), id);

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  const P = (id: string, title: string, [x, y, w, h]: number[], text: string) => ({
    id, kind: "table", title, x, y, w, h, lang: "sql", text, chart: null, map: [], number: null, body: "", script: "", pick: null, data: "観測", link: "filter", build: null,
  });
  const panels = [
    P("rec", "記録", [0, 0, 6, 6], `SELECT OBJECTID, IMAGE_ID, KIND, ACTIVITY FROM "観測"`),
    P("kind", "種別ごと", [6, 0, 6, 3], `SELECT KIND, COUNT(*) AS N, MAX(IMAGE_ID) AS 最後の画像 FROM "観測" GROUP BY 1`),
    P("img", "画像ごと", [6, 3, 6, 3], `SELECT IMAGE_ID, COUNT(*) AS N FROM "観測" GROUP BY 1`),
    P("low", "下", [0, 6, 12, 2], `SELECT COUNT(*) AS N FROM "観測"`),
  ];
  const data = [{ name: "観測", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION", key: "OBJECTID", time: "-" }];
  await page.evaluate(([p, d]) => (window as unknown as Win).__analysis.dash.create(p, d, []), [panels, data]);
  await page.waitForFunction(() => {
    const r = Object.values((window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>);
    return r.length === 4 && r.every((x) => x.state === "done");
  }, null, { timeout: 60_000 });
  await page.evaluate(() => { (window as unknown as Win).__analysis.dash.editing.value = false; });
  await page.waitForSelector("section[data-panel=rec] tbody tr[data-row]");
});

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("ダッシュボードの配置が揺れない", () => {
  it("行を押して絞り込んでも、押した行はマウスの下のまま・表の列幅も変わらない", async () => {
    await page.waitForSelector(".dashLink");
    const row = page.locator("section[data-panel=rec] tbody tr[data-row]").first();
    const before = (await row.boundingBox())!;
    const kindWidths = await widths("kind");
    const px = await rowPx();
    await row.click();
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.selections.value as unknown[]).length === 1);
    await page.waitForFunction(() => Boolean(((window as unknown as Win).__analysis.dash.results.value as Record<string, { base?: unknown }>).kind.base));
    await page.waitForSelector(".selChip");
    expect((await row.boundingBox())!.y).toBe(before.y);
    expect(await rowPx()).toBe(px);
    expect(await widths("kind")).toEqual(kindWidths);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !((window as unknown as Win).__analysis.dash.selections.value as unknown[]).length);
    expect((await row.boundingBox())!.y).toBe(before.y);
  });

  it("大きさを変えると右隣が細くなる（下の段へ飛ばない）・離しても段の高さは変わらない", async () => {
    await page.evaluate(() => { (window as unknown as Win).__analysis.dash.editing.value = true; });
    const handle = page.locator("section[data-panel=rec] [data-grip=se]");
    await handle.waitFor();
    const px = await rowPx();
    const hb = (await handle.boundingBox())!;
    const col = ((await page.locator(".dashGrid").boundingBox())!.width + 8) / 12;
    await page.mouse.move(hb.x + 5, hb.y + 5);
    await page.mouse.down();
    await page.mouse.move(hb.x + 5 + 1.6 * col, hb.y + 5, { steps: 6 });
    const during = Object.fromEntries((await layout()).map((p) => [p.id, [p.x, p.y, p.w, p.h]]));
    // 刻みは 1/4 列
    expect(during).toEqual({ rec: [0, 0, 7.5, 6], kind: [7.5, 0, 4.5, 3], img: [7.5, 3, 4.5, 3], low: [0, 6, 12, 2] });
    // 右の端を越えても左へずれず、右隣は 2 列まで
    await page.mouse.move(hb.x + 5 + 8 * col, hb.y + 5, { steps: 4 });
    expect((await layout()).find((p) => p.id === "rec")).toMatchObject({ x: 0, w: 10 });
    await page.mouse.move(hb.x + 5 + 1.6 * col, hb.y + 5, { steps: 4 });
    await page.mouse.up();
    expect(Object.fromEntries((await layout()).map((p) => [p.id, [p.x, p.y, p.w, p.h]]))).toEqual(during);
    expect(await rowPx()).toBe(px);
    // 下へ伸ばす: 下のパネルは 2 段なので下へずれる。編集中は段の高さを変えない
    const h2 = (await handle.boundingBox())!;
    await page.mouse.move(h2.x + 5, h2.y + 5);
    await page.mouse.down();
    await page.mouse.move(h2.x + 5, h2.y + 5 + (px + 8) * 1.3, { steps: 4 });
    await page.mouse.up();
    expect(Object.fromEntries((await layout()).map((p) => [p.id, [p.x, p.y, p.w, p.h]]))).toEqual({ rec: [0, 0, 7.5, 7.25], kind: [7.5, 0, 4.5, 3], img: [7.5, 3, 4.5, 3], low: [0, 7.25, 12, 2] });
    expect(await rowPx()).toBe(px);
    // 元に戻すは 1 回の大きさの変更ごと
    await page.click("button[aria-label=元に戻す]");
    expect((await layout()).find((p) => p.id === "rec")).toMatchObject({ w: 7.5, h: 6 });
    expect(errors).toEqual([]);
  });
});
