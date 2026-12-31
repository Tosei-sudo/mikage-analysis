// ダッシュボードの「どう見せたい？」: 見たいものを言葉で書くと、MIKAGE の生成 AI（ここでは窓口の --propose の決まった答え）が部品を選び、
// 中身を仮に入れる。空のダッシュボードから、要るデータを足してパネルになるまで。ほかの候補・編集してから・該当する部品なし・設定なし。
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const servers: ChildProcess[] = [];
let browser: Browser;
let page: Page;
const errors: string[] = [];
const writes: string[] = [];

/** どう見せたい？の答え（頼み → 部品と中身。中身は部品ごと）。 */
const ANSWERS = {
  "月ごとの観測記録の件数の推移を地名で色分け": {
    picks: ["折れ線グラフ", "棒グラフ", "動静表"],
    settings: {
      折れ線グラフ: { data: "観測記録", group: "撮像日時", bin: "月ごと", measure: "件数", split: "地名" },
      棒グラフ: { data: "観測記録", group: "地名", measure: "件数" },
    },
  },
  "衛星の障害の期間を帯で": { picks: ["タイムライン（ガントチャート）"], settings: { "タイムライン（ガントチャート）": { choice: "衛星の障害の期間" } } },
  "艦艇がいつもの場所にいるか": { picks: ["動静表", "いつもと違う動き"], settings: {} },
  "注意書きを載せたい": { picks: ["文字"], settings: {} },
  "依頼の状態ごとの件数": { picks: ["円グラフ"], settings: { 円グラフ: { data: "撮像依頼", group: "状態", measure: "件数" } } },
};

function start(...more: string[]): Promise<string> {
  const server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config"), "--time-zone", "utc", ...more], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  servers.push(server);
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

type P = { id: string; kind: string; title: string; data: string; text: string; chart?: { kind: string; color: string } };
type Win = { __analysis: { S: { cfg: unknown }; mikage: { propose: boolean }; dash: { layout: { value: { panels: P[]; data: { name: string; text: string }[] } }; results: { value: Record<string, { state: string; error?: string; answer?: { rows: unknown[] } }> } } } };
const panels = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value.panels);
const data = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value.data);
/** パネルの答えが出るまで。 */
async function answered(id: string): Promise<number> {
  await page.waitForFunction((id) => !["running", undefined].includes((window as unknown as Win).__analysis.dash.results.value[id]?.state), id, { timeout: 60_000 });
  const r = await page.evaluate((id) => (window as unknown as Win).__analysis.dash.results.value[id], id);
  expect(r.state, r.error).toBe("done");
  return r.answer?.rows.length ?? 0;
}
async function board(p: Page, url: string): Promise<void> {
  await p.goto(url);
  await p.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(p, "#viewDashboard");
  await p.click("#dashNew");
  await p.waitForSelector("#dashAddPanel");
}
async function ask(words: string): Promise<void> {
  await page.click("#dashAddPanel");
  await page.click("#dashPropose");
  await page.waitForSelector("#proposeText");
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("proposeText");
  await page.keyboard.type(words);
  await page.keyboard.press("Enter");
}

beforeAll(async () => {
  const file = join(mkdtempSync(join(tmpdir(), "mikage-propose-")), "propose.json");
  writeFileSync(file, JSON.stringify(ANSWERS), "utf8");
  const url = await start("--propose", file);
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const write = notARead(r);
    if (write) writes.push(write);
  });
  await board(page, url);
});
afterAll(async () => {
  await browser?.close();
  for (const s of servers) s.kill();
});

describe("どう見せたい？", () => {
  it("空のダッシュボードから: 部品と中身を見て「追加」すると、要るデータ（地名つきの観測記録）とパネルができる", async () => {
    await page.click("#dashAddPanel");
    // いちばん上にある
    expect(await page.textContent("[role=menu] [role=menuitem]")).toBe("どう見せたい？…");
    await page.keyboard.press("Escape");
    await ask("月ごとの観測記録の件数の推移を地名で色分け");
    await page.waitForSelector(".proposedSettings");
    expect(await page.textContent(".proposed")).toContain("折れ線グラフ");
    expect(await page.locator(".proposedSettings dt, .proposedSettings dd").allTextContents()).toEqual(["データ", "観測記録", "項目", "撮像日時（月ごと）", "値", "件数", "色分け", "地名"]);
    expect(await page.locator(".proposedOthers button").allTextContents()).toEqual(["棒グラフ", "動静表"]);
    await page.click("#proposePut");
    await page.waitForSelector("#proposeText", { state: "detached" });
    const [p] = await panels();
    expect(p).toMatchObject({ kind: "chart", title: "月ごとの観測記録の件数（地名別）", data: "観測記録", chart: { kind: "line", color: "地名" } });
    expect((await data()).map((d) => d.name)).toEqual(["観測記録"]);
    expect(await answered(p.id)).toBeGreaterThan(0);
    await page.waitForSelector(`section[data-panel=${p.id}] .echart canvas, section[data-panel=${p.id}] .echart svg`);
  });
  it("ほかの候補を押すとそちらの中身に。「編集してから追加」は、中身の入った編集の窓へ", async () => {
    await ask("月ごとの観測記録の件数の推移を地名で色分け");
    await page.click(".proposedOthers button:has-text('棒グラフ')");
    await page.waitForFunction(() => document.querySelector(".proposedSettings")?.textContent === "データ観測記録項目地名値件数");
    expect(await page.locator(".proposedOthers button").allTextContents()).toEqual(["折れ線グラフ", "動静表"]);
    await page.click("#proposeEdit");
    await page.waitForSelector("[role=dialog] [aria-label='グラフの形'], [role=dialog] [aria-label='項目']");
    expect((await panels()).length).toBe(1);
    await page.click("[role=dialog] button:has-text('反映')");
    const p = (await panels()).at(-1)!;
    expect(p).toMatchObject({ kind: "chart", title: "地名ごとの観測記録の件数", data: "観測記録", chart: { kind: "bar" } });
    // 同じデータを使い回す
    expect((await data()).length).toBe(1);
    expect(await answered(p.id)).toBeGreaterThan(0);
  });
  it("MIKAGE の部品: タイムライン（種類も選ぶ）・動静表（中身を聞かない）", async () => {
    await ask("衛星の障害の期間を帯で");
    await page.waitForSelector(".proposedSettings");
    expect(await page.textContent(".proposedSettings")).toBe("種類衛星の障害の期間");
    // 部品ごと足すものは「追加」だけ
    expect(await page.locator("#proposeEdit").count()).toBe(0);
    await page.click("#proposePut");
    await page.waitForFunction(() => (window as unknown as Win).__analysis.dash.layout.value.panels.length === 3);
    expect((await panels()).at(-1)).toMatchObject({ kind: "chart", chart: { kind: "timeline" } });
    await ask("艦艇がいつもの場所にいるか");
    await page.waitForSelector("#proposePut:not([disabled])");
    await page.click("#proposePut");
    await page.waitForFunction(() => (window as unknown as Win).__analysis.dash.layout.value.panels.length === 4);
    expect((await panels()).at(-1)).toMatchObject({ kind: "presence", data: "観測記録", title: "動静表" });
  });
  it("文字: 文章は人が書くので、空の編集の窓へ", async () => {
    await ask("注意書きを載せたい");
    await page.waitForSelector("#proposePut:not([disabled])");
    expect(await page.textContent("#proposePut")).toBe("文章を入力…");
    expect(await page.locator("#proposeEdit").count()).toBe(0);
    await page.click("#proposePut");
    await page.waitForFunction(() => document.querySelector("[role=dialog] button#panelApply"));
    expect((await panels()).length).toBe(4);
    await page.keyboard.press("Escape");
    await page.waitForSelector("[role=dialog]", { state: "detached" });
  });
  it("合う部品がなければそのわけ。ほかの表の中身も", async () => {
    await ask("明日の電車の時刻");
    await page.waitForSelector("[role=dialog] .box.bad");
    expect(await page.textContent("[role=dialog] .box.bad")).toContain("該当する部品なし");
    // 言い直せる
    await page.fill("#proposeText", "依頼の状態ごとの件数");
    await page.click("#proposeAsk");
    await page.waitForSelector(".proposedSettings");
    await page.click("#proposePut");
    await page.waitForFunction(() => (window as unknown as Win).__analysis.dash.layout.value.panels.length === 5);
    const p = (await panels()).at(-1)!;
    expect(p).toMatchObject({ title: "状態ごとの撮像依頼の件数", data: "撮像依頼", chart: { kind: "pie" } });
    expect(await answered(p.id)).toBeGreaterThan(0);
  });
  it("生成 AI の「部品の提案」の設定がない MIKAGE では出さない", async () => {
    const other = await browser.newPage();
    await board(other, await start());
    expect(await other.evaluate(() => (window as unknown as Win).__analysis.mikage.propose)).toBe(false);
    await other.click("#dashAddPanel");
    await other.waitForSelector("#dashWords");
    expect(await other.locator("#dashPropose").count()).toBe(0);
    await other.close();
  });
  it("エラーなし・サーバーには読むだけ", () => {
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
});
