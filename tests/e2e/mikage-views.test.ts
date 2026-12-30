// MIKAGE の見せ方の部品（2026-12-19）: 衛星の状況と画像のカード。MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの。
// 新着画像の窓口も入っている）から開く。衛星カタログは模擬サーバーのサンプル（OPT-X1・X2 光学、SAR-Y1・Y2 SAR、障害情報の表なし）、
// 画像カタログは 6 枚（直近 6 日）。判読済みは MIKAGE（の窓口）が模擬サーバーの判読済みの表に書く（ページは ArcGIS へ書かない）。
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
const REST = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services`;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
/** 画像カタログへの問い（直近の画像の数はサーバーで撮像日時を絞る）。 */
const catalogAsks: string[] = [];
/** MIKAGE に渡した画像（新着画像の窓口の marks）。 */
const marked: string[] = [];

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
type R = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][]; at: number } }>;
const results = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.results.value as R);
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
const col = (r: R, id: string, c: string) => r[id].answer!.rows.map((x) => x[r[id].answer!.columns.indexOf(c)]);
const layout = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as {
  data: { name: string; text: string }[]; links: { from: string; to: string; fromColumn: string; toColumn: string }[]; panels: { id: string; kind: string; title: string; data: string }[];
});

/** 模擬サーバーの判読済みの表。 */
const DONE = `${REST}/Work/FeatureServer/3`;
/** 判読済みの表の行。 */
async function doneRows(): Promise<Record<string, string | number | null>[]> {
  const r = await fetch(`${DONE}/query?where=1%3D1&outFields=*&f=json`);
  return ((await r.json()) as { features: { attributes: Record<string, string | number | null> }[] }).features.map((f) => f.attributes);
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
    const asked = r.url().endsWith("mikage/esri") ? (JSON.parse(r.postData() || "{}") as { url?: string; params?: Record<string, string> }) : { url: r.url(), params: null };
    if (/\/Catalog\/FeatureServer\/0\/query/.test(asked.url ?? "")) catalogAsks.push(JSON.stringify(asked.params ?? r.postData() ?? r.url()));
    if (r.url().includes("/mikage/feed/marks")) marked.push(...((JSON.parse(r.postData() || "{}") as { images?: { key: string }[] }).images ?? []).map((x) => x.key));
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  // 衛星の条件・地図・一覧（データ「衛星」）から始める
  await page.click("#dashTemplates");
  await page.click(".dashTemplate[data-template=satellites]");
  await page.waitForSelector("section[data-panel=t1] [role=checkbox][aria-label=OPT-X]", { timeout: 60_000 });
  await settled();
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

/** 模擬サーバーの画像カタログの、センサーごとの枚数（すべて直近 6 日）。 */
async function catalogBySensor(): Promise<Record<string, number>> {
  const r = await fetch(`${REST}/Catalog/FeatureServer/0/query?where=1%3D1&outFields=SENSOR_NAME&f=json`);
  const out: Record<string, number> = {};
  for (const f of ((await r.json()) as { features: { attributes: { SENSOR_NAME: string } }[] }).features) out[f.attributes.SENSOR_NAME] = (out[f.attributes.SENSOR_NAME] ?? 0) + 1;
  return out;
}

describe("衛星の状況", () => {
  it("パネルを追加 ▸ MIKAGE ▸ 衛星の状況: 衛星ごとの状態・直近の画像の数。衛星の条件・データ「衛星」とつなぐ", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addSatStatus");
    await page.waitForSelector("section[data-kind=satStatus] .satRow", { timeout: 60_000 });
    await settled();
    const l = await layout();
    expect(l.data.map((d) => d.name)).toEqual(["衛星", "衛星の状況"]);
    expect(l.links).toEqual(expect.arrayContaining([expect.objectContaining({ from: "衛星", to: "衛星の状況", toColumn: "衛星" })]));
    const id = l.panels.find((p) => p.kind === "satStatus")!.id;
    const r = await results();
    expect(col(r, id, "衛星")).toEqual(["OPT-X1", "OPT-X2", "SAR-Y1", "SAR-Y2"]);
    expect(col(r, id, "状態")).toEqual(["稼働", "稼働", "稼働", "稼働"]);
    const box = page.locator(`section[data-panel=${id}]`);
    expect(await box.locator(".satRow").count()).toBe(4);
    expect(await box.locator(".satSummary [data-state=稼働]").textContent()).toBe("稼働4");
    // 直近の画像の数（センサーの名前が衛星名か別名の画像。画像カタログは撮像日時でサーバーが絞る）
    const by = await catalogBySensor();
    await box.locator(".satShots").first().waitFor({ timeout: 60_000 });
    const shown = await box.locator(".satRow").evaluateAll((rows) => rows.map((x) => [x.getAttribute("data-sat"), x.querySelector(".satShots")?.textContent ?? ""]));
    const total = shown.reduce((n, [, t]) => n + Number(/30 日 (\d+) 枚/.exec(t ?? "")?.[1] ?? 0), 0);
    const known = Object.entries(by).filter(([s]) => /^(OPT-X|SAR-Y|OX|SY)/i.test(s)).reduce((n, [, v]) => n + v, 0);
    expect(total).toBe(known);
    expect(catalogAsks.some((x) => /ACQ_TIME/.test(x) && /(>=|timestamp|date)/i.test(x))).toBe(true);
  });

  it("行を押すとその衛星を選び、ほかのパネルを絞る。衛星の条件で状況も絞る", async () => {
    const l = await layout();
    const id = l.panels.find((p) => p.kind === "satStatus")!.id;
    await page.locator(`section[data-panel=${id}] .satRow[data-sat=SAR-Y1]`).click();
    await settled();
    await expect.poll(async () => col(await results(), "t3", "衛星")).toEqual(["SAR-Y1"]);
    await page.keyboard.press("Escape");
    await settled();
    await expect.poll(async () => col(await results(), "t3", "衛星").length).toBe(4);
    // 衛星の条件（左の木）で SAR を選ぶと、状況も SAR の 2 機に
    await page.locator("section[data-panel=t1] [role=checkbox][aria-label=SAR]").click();
    await settled();
    await expect.poll(async () => col(await results(), id, "衛星")).toEqual(["SAR-Y1", "SAR-Y2"]);
    await page.locator("section[data-panel=t1] [role=checkbox][aria-label=SAR]").click();
    await settled();
    await expect.poll(async () => col(await results(), id, "衛星").length).toBe(4);
    // 状態の札: その衛星をまとめて選び、もう一度押すと外す
    const labels = () => page.evaluate(() => ((window as unknown as Win).__analysis.dash.selections.value as { label: string }[]).map((s) => s.label));
    const chip = page.locator(`section[data-panel=${id}] .satSummary [data-state=稼働]`);
    await chip.click();
    await expect.poll(labels).toEqual(["衛星の状況: 稼働"]);
    await settled();
    await chip.click();
    await expect.poll(labels).toEqual([]);
    await settled();
  });
});

describe("画像のカード", () => {
  it("パネルを追加 ▸ MIKAGE ▸ 画像のカード: データ「画像」を足し、新着画像と同じカード（MIKAGE に画像を渡す）", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addImageCards");
    await page.waitForSelector("section[data-kind=imageCards] article.imageCard", { timeout: 60_000 });
    await settled();
    const l = await layout();
    expect(l.data.find((d) => d.name === "画像")?.text).toBe("SELECT * FROM TBL_IMAGE_CATALOG");
    const box = page.locator("section[data-kind=imageCards]");
    // 画像カタログの画像すべて（模擬サーバーは 6 枚。ほかの試験が足した画像も）
    const n = Object.values(await catalogBySensor()).reduce((a, b) => a + b, 0);
    expect(n).toBeGreaterThanOrEqual(6);
    expect(await box.locator("article.imageCard").count()).toBe(n);
    // MIKAGE に渡したあとでボタンが使える（カードの鍵は新着画像と同じ「id:画像 ID」）
    await expect.poll(() => marked.length).toBe(n);
    expect(marked.every((k) => k.startsWith("id:"))).toBe(true);
    await box.locator("article.imageCard button:has-text('MIKAGE で開く')").first().waitFor({ state: "visible" });
    // 模擬の設定ファイルの画像カタログにはサムネイルなし: MIKAGE に頼まない
    await expect.poll(() => box.locator("article.imageCard .thumb:has-text('サムネイルなし')").count()).toBe(n);
    // （渡したという答えがページに届くまで、ボタンは押せない）
    await expect.poll(() => box.locator("article.imageCard button:has-text('MIKAGE で開く')").first().isEnabled()).toBe(true);
    // 新しい順
    const r = await results();
    const id = l.panels.find((p) => p.kind === "imageCards")!.id;
    const times = col(r, id, "ACQ_TIME") as string[];
    expect([...times].sort().reverse()).toEqual(times);
  });

  it("MIKAGE で開く・地図に表示・判読済み（MIKAGE が判読済みの表に書く）・取消", async () => {
    // 1 枚目（ほかの試験が判読済みにしていれば、いったん取り消し、終わりに戻す）
    const card = page.locator("section[data-kind=imageCards] article.imageCard").first();
    const id = (await card.locator(".id").textContent())!;
    await card.locator("button.markDone, button.undo").first().waitFor();
    const wasDone = (await card.locator("button.undo").count()) > 0;
    if (wasDone) {
      await card.locator("button.undo").click();
      await card.locator("button.markDone").waitFor();
    }
    await card.locator("button:has-text('MIKAGE で開く')").click();
    await page.waitForFunction((i) => document.getElementById("status")!.textContent!.includes(`${i}: 開いた（MIKAGE なしの試験）`), id);
    await card.locator("button[aria-label='MIKAGE の地図に表示']").click();
    await page.waitForFunction((i) => document.getElementById("status")!.textContent!.includes(`${i}: 地図に表示した`), id);
    const before = (await doneRows()).length;
    await card.locator("button.markDone").click();
    await card.locator(".doneBadge").waitFor();
    await expect.poll(async () => (await doneRows()).length).toBe(before + 1);
    expect((await doneRows()).some((x) => x.IMAGE_ID === id)).toBe(true);
    await card.locator("button.undo").click();
    await card.locator("button.markDone").waitFor();
    await expect.poll(async () => (await doneRows()).length).toBe(before);
    if (wasDone) {
      await card.locator("button.markDone").click();
      await card.locator(".doneBadge").waitFor();
    }
  });

  it("データを読み直すと、ほかの画面で変わった判読済みもカードに出る", async () => {
    const card = page.locator("section[data-kind=imageCards] article.imageCard").last();
    const id = (await card.locator(".id").textContent())!;
    await card.locator("button.markDone, button.undo").first().waitFor();
    if (await card.locator("button.undo").count()) return; // ほかの試験が判読済みにした画像
    await card.locator("button.markDone").click();
    await card.locator(".doneBadge").waitFor();
    // ほかの画面（MIKAGE の新着画像など）で取り消された
    const row = (await doneRows()).find((x) => x.IMAGE_ID === id)!;
    const gone = await fetch(`${DONE}/deleteFeatures`, { method: "POST", body: new URLSearchParams({ objectIds: String(row.OBJECTID), f: "json" }) });
    expect(((await gone.json()) as { deleteResults: { success: boolean }[] }).deleteResults[0].success).toBe(true);
    expect(await card.locator(".doneBadge").count()).toBe(1);
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.runAll());
    await card.locator("button.markDone").waitFor({ timeout: 10_000 });
    await settled();
  });

  it("カードを押すとその画像を選ぶ（ほかのパネルを絞る）", async () => {
    const l = await layout();
    const id = l.panels.find((p) => p.kind === "imageCards")!.id;
    const card = page.locator(`section[data-panel=${id}] article.imageCard`).nth(1);
    await card.click({ position: { x: 20, y: 20 } });
    await settled();
    await expect.poll(async () => page.evaluate(() => ((window as unknown as Win).__analysis.dash.selections.value as { panel: string }[]).map((s) => s.panel))).toEqual([id]);
    await page.keyboard.press("Escape");
  });

  it("読むだけ・ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
