// ダッシュボードのテンプレート（A22, 2026-12-20）: 自分の記録・撮像率・機能の使われ方・判読の練習の成績・通報記録の確認・撮像予定の採否。
// MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの）から開く。見ている人はダッシュボードの一覧のユーザー名。
// 「自分の記録」の確かめに、模擬サーバーの観測記録へ自分の記録を 2 件（ユーザー名そのまま・CORP\ 付き）足し、終わったら消す。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
const OBS = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services/Observations/FeatureServer/0`;
const KIND = "e2e自分の記録";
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
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok(m[0]);
    });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
type R = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][] } }>;
const results = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.results.value as R);
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });

async function edit(op: "addFeatures" | "deleteFeatures", form: Record<string, string>): Promise<void> {
  const r = await fetch(`${OBS}/${op}`, { method: "POST", body: new URLSearchParams({ ...form, f: "json" }) });
  if (!r.ok) throw new Error(`Observations/0/${op}: ${r.status}`);
}

/** テンプレートから作って、データとパネルを問い終えるまで待つ。 */
async function make(id: string, panels: number): Promise<R> {
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
  await page.click("#dashTemplates");
  await page.click(`.dashTemplate[data-template=${id}]`);
  await page.waitForSelector(`section[data-panel=t${panels}]`, { timeout: 60_000 });
  await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).every((x) => x.state === "done"), null, { timeout: 60_000 });
  await settled();
  return results();
}

let user = "";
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
  await page.waitForFunction(() => Boolean(((window as unknown as Win).__analysis.dash.listing.value as { user?: string } | null)?.user), null, { timeout: 30_000 });
  user = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.listing.value as { user: string }).user);
  // 自分の記録 2 件（昨日の画像）: ユーザー名そのまま・ドメイン付き
  const at = Date.now() - 24 * 3600_000;
  const row = (observer: string, n: number) => ({
    geometry: { x: 139.75 + n * 0.001, y: 35.3, spatialReference: { wkid: 4326 } },
    attributes: { OBS_ID: `e2e-me-${n}`, IMAGE_ID: `e2e-me-image-${n}`, IMAGE_TIME: at, KIND, PRESENT: 1, OBSERVER: observer, CREATED_AT: at },
  });
  await edit("deleteFeatures", { where: `KIND = '${KIND}'` });
  await edit("addFeatures", { features: JSON.stringify([row(user, 1), row(`CORP\\${user}`, 2)]) });
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  await edit("deleteFeatures", { where: `KIND = '${KIND}'` });
});

describe("テンプレート（MIKAGE の表示）", () => {
  it("自分の記録: 上の条件「人」の自分（ユーザー名・CORP\\ 付き）だけ。ほかの人の記録は入らない", async () => {
    const r = await make("mine", 7);
    expect(Object.entries(r).filter(([, x]) => x.error)).toEqual([]);
    expect(await page.textContent("section[data-panel=t1]")).toContain("自分");
    // 記録の一覧はすべて自分の記録（模擬サーバーのほかの記録は「モック」）
    const t7 = r.t7.answer!;
    const who = t7.rows.map((x) => String(x[t7.columns.indexOf("OBSERVER")]).toLowerCase());
    expect(who.length).toBeGreaterThanOrEqual(2);
    expect(who.every((w) => w === user.toLowerCase() || w.endsWith(`\\${user.toLowerCase()}`))).toBe(true);
    expect(Number(r.t2.answer!.rows[0][0])).toBe(who.length);
  });

  it("撮像率・撮像予定の採否・機能の使われ方・通報記録の確認: 模擬サーバーの表で、どのパネルも問える", async () => {
    for (const [id, n] of [["captureRate", 7], ["adoption", 5], ["featureUse", 7], ["alertCheck", 7]] as const) {
      const r = await make(id, n);
      expect([id, Object.entries(r).filter(([, x]) => x.error).map(([k, x]) => `${k}: ${x.error}`)]).toEqual([id, []]);
      expect(Object.keys(r).length).toBe(n);
    }
  });

  it("判読の練習の成績: 設定ファイルに練習の結果の表がなければ選べない（わけを出す）", async () => {
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
    await page.click("#dashTemplates");
    const b = page.locator(".dashTemplate[data-template=training]");
    expect(await b.isDisabled()).toBe(true);
    expect(await b.textContent()).toContain("TBL_TRAINING_RESULT");
    await page.keyboard.press("Escape");
  });

  it("ページから ArcGIS へ書かない・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
