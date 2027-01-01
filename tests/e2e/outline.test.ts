// 画面「外形の入力」: 1 点・2 点の記録を、画像の上で後端 → 前端 → 側面と押して 3 点にし、次の記録へ進む。画像は模擬サーバーの画像カタログの
// GeoTIFF を MIKAGE が GDAL で切り出す。書くのは MIKAGE（analysis_server の PlainInputEnv）だけで、このページは ArcGIS へ書かない（notARead）。
// 模擬サーバーのデータはほかの e2e と共有なので、足した記録は最後に消す。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { inMenu, toView, viewName } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const GDAL = spawnSync(PYTHON, ["-c", "from osgeo import gdal"], { encoding: "utf-8" }).status === 0;
const REST = `http://127.0.0.1:${Number(process.env.MOCK_PORT || 8790)}/arcgis/rest/services`;
const OBS = "Observations/FeatureServer/0";
const CATALOG = "Catalog/FeatureServer/0";
const KIND = "E2E外形 > 箱";
/** 地図の 1 m は、MIKAGE が測る 1 m より 0.1% 長い。 */
const PER = 6371008.8 / 6378137;

type Row = Record<string, string | number | null>;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];

const shared = async (layer: string, where: string): Promise<{ attributes: Row; geometry: { x: number; y: number } }[]> =>
  ((await (await fetch(`${REST}/${layer}/query?where=${encodeURIComponent(where)}&outFields=*&outSR=4326&f=json`)).json()) as { features: [] }).features;
async function send(op: string, body: Record<string, string>, layer = OBS): Promise<void> {
  const r = (await (await fetch(`${REST}/${layer}/${op}`, { method: "POST", body: new URLSearchParams({ ...body, f: "json" }) })).json()) as Record<string, { success: boolean }[]>;
  expect(Object.values(r).flat().every((x) => x.success)).toBe(true);
}
/** 足した記録（名前は「箱 n」）。 */
async function row(n: number): Promise<Row & { x: number; y: number }> {
  const [f] = await shared(OBS, `OBS_ID='e2e-ol-${n}'`);
  return { ...f.attributes, ...f.geometry } as Row & { x: number; y: number };
}
const stage = () => page.locator(".outlineStage");
const text = async (s: string): Promise<string> => (await page.locator(s).first().innerText()).replace(/\s+/g, " ");
const name = () => text(".outlineName");
/** 今の記録の絵が出るまで待つ。 */
async function at(n: number): Promise<void> {
  await expect.poll(name, { timeout: 30_000 }).toBe(`箱 ${n}`);
  await page.locator(`.outlineStage[data-ready=true][data-record="e2e-ol-${n}"]`).waitFor({ timeout: 30_000 });
  // 移った直後の押しは、二重の押しとして捨てる
  await page.waitForTimeout(300);
}
/** 絵の真ん中からの位置（画素）を押す。 */
async function press(x: number, y: number): Promise<void> {
  const b = (await stage().boundingBox())!;
  await page.mouse.click(Math.round(b.x + b.width / 2) + x, Math.round(b.y + b.height / 2) + y);
}
/** 画面の 1 画素の長さ（MIKAGE の m）。reach: 短い方の辺の広さ（地図の m）。 */
async function metre(reach: number): Promise<number> {
  const b = (await stage().boundingBox())!;
  return (reach / Math.min(b.width, b.height)) * PER;
}

beforeAll(async () => {
  if (!GDAL) return;
  // 画像カタログの画像の真ん中のあたりに、1 点の記録 2 件・2 点 2 件・同じ対象物の 3 点 1 件と、画像のない記録 1 件
  const images = (await shared(CATALOG, "STATUS='PUBLISHED'")).map((f) => f.attributes).sort((a, b) => Number(a.ACQ_TIME) - Number(b.ACQ_TIME));
  const [old, now] = [images[0], images.find((x) => String(x.IMG_ID).startsWith("OPT") && x !== images[0])!];
  const record = (n: number, image: Row, more: Row = {}) => ({
    attributes: {
      OBS_ID: `e2e-ol-${n}`, OBJECT_ID: `e2e-ol-o${n}`, OBJECT_NAME: `箱 ${n}`, KIND, PRESENT: 1, OBSERVER: "e2e", CREATED_AT: 1, UPDATED_AT: 1,
      IMAGE_ID: image.IMG_ID, IMAGE_NAME: `${image.IMG_ID}.tif`, IMAGE_TIME: image.ACQ_TIME, ...more,
    },
    geometry: { x: 139.74 + n * 0.001, y: 35.3, spatialReference: { wkid: 4326 } },
  });
  await send("addFeatures", { features: JSON.stringify([
    record(1, now), record(2, now), record(3, now, { LENGTH_M: 120, HEADING: 90 }), record(4, now, { LENGTH_M: 80, HEADING: 0, NOTE: "そのまま" }),
    record(9, old, { LENGTH_M: 78, HEADING: 0, WIDTH_M: 24, OBJECT_ID: "e2e-ol-o4" }), record(5, { IMG_ID: "NO_IMAGE", ACQ_TIME: 1 }),
  ]) });
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  const url = await new Promise<string>((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => { out += b.toString(); const m = /http:\/\/127\.0\.0\.1:\d+\//.exec(out); if (m) ok(m[0]); });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => { const w = notARead(r); if (w) writes.push(w); });
  await page.goto(url);
}, 120_000);
afterAll(async () => {
  if (GDAL) await send("deleteFeatures", { where: "OBS_ID LIKE 'e2e-ol-%'" });
  await browser?.close();
  server?.kill();
});

describe.skipIf(!GDAL)("外形の入力", () => {
  it("☰ メニューから開き、分類で絞ると、幅のない記録が画像ごとに西から並ぶ", async () => {
    await expect.poll(() => inMenu(page, () => page.locator("#viewOutline").count()), { timeout: 60_000 }).toBe(1);
    await toView(page, "#viewOutline");
    expect([await viewName(page), new URL(page.url()).hash]).toEqual(["外形の入力", "#outline"]);
    await page.getByRole("button", { name: /^分類:/ }).click();
    await page.getByRole("option", { name: /E2E外形 5/ }).click();
    await page.keyboard.press("Escape");
    await at(1);
    // 画像のない記録は、先に絵を取っておくときに外れる
    await expect.poll(() => text(".outlineCounts")).toBe("画像なし 1 件 残り 4 件 今日の入力 0 件");
    expect([await text(".outlinePrompt"), await text(".outlineNow")]).toEqual(["後端をクリック", "1 点（場所のみ）"]);
    expect(await page.locator(".outlineFrame").count()).toBe(4);
  });

  it("囲んだ外形の外に元の点があれば、保存の前に止まる。Esc で囲み直し、Enter でそのまま記録", async () => {
    const was = await row(1);
    const aside = async () => { await press(100, 100); await press(200, 100); await press(150, 120); };
    await aside();
    expect(await text(".outlinePrompt")).toBe("元の点が外形の外 Enter で記録、Esc で囲み直し");
    expect(await page.locator(".outlineHere").count()).toBe(1);
    // 止まっている間の押しは、点にも記録にもならない
    await press(0, 0);
    await page.keyboard.press("Escape");
    expect([await text(".outlinePrompt"), (await row(1)).WIDTH_M]).toEqual(["後端をクリック", null]);
    await aside();
    await page.keyboard.press("Enter");
    await at(2);
    await expect.poll(async () => (await row(1)).WIDTH_M).not.toBeNull();
    const r = await row(1);
    expect([r.x > was.x, r.y < was.y]).toEqual([true, true]);
    await page.keyboard.press("Backspace");
    await at(1);
    await page.getByRole("button", { name: "入力前に戻す" }).click();
    await expect.poll(() => text(".outlineCounts")).toBe("画像なし 1 件 残り 4 件 今日の入力 0 件");
    const back = await row(1);
    expect([back.WIDTH_M, back.x.toFixed(6), back.y.toFixed(6)]).toEqual([null, was.x.toFixed(6), was.y.toFixed(6)]);
  });

  it("1 点の記録は、後端 → 前端 → 側面の 3 回で保存して次へ。Esc で 1 点戻る", async () => {
    const was = await row(1);
    const per = await metre(200);
    await press(-150, 0);
    await press(-100, 40);
    await page.keyboard.press("Escape");
    expect(await text(".outlinePrompt")).toBe("前端をクリック");
    await press(250, 0);
    expect(await text(".outlinePrompt")).toBe("側面をクリック クリックすると保存して次へ");
    // 前後を結ぶ線の上は、側面にならない
    await press(20, 1);
    expect(await text(".outlinePrompt")).toContain("線から離れた所をクリック");
    await press(20, -60);
    await at(2);
    await expect.poll(() => text(".outlineCounts")).toBe("画像なし 1 件 残り 3 件 今日の入力 1 件");
    const r = await row(1);
    expect(r.LENGTH_M).toBeCloseTo(400 * per, 0);
    expect(r.WIDTH_M).toBeCloseTo(120 * per, 0);
    expect(r.HEADING).toBeCloseTo(90, 1);
    // 場所は外形の真ん中（50 画素だけ東）に
    expect((r.x - was.x) * 111_195 * Math.cos((r.y * Math.PI) / 180)).toBeCloseTo(50 * per, 0);
    expect([r.y.toFixed(5), r.OBSERVER, r.UPDATED_BY]).toEqual([was.y.toFixed(5), "e2e", "root"]);
  });

  it("ホイールで広さを変え、ドラッグで動かしても、押した所のとおりに測る", async () => {
    const b = (await stage().boundingBox())!;
    const [x, y] = [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)];
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, 200);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 30, { steps: 4 });
    await page.mouse.up();
    expect(await text(".outlinePrompt")).toBe("後端をクリック");
    const per = await metre(200 * Math.exp(200 * 0.0018));
    await press(60, 130);
    await press(60, -70);
    await press(85, 30);
    await at(3);
    await expect.poll(async () => (await row(2)).WIDTH_M).not.toBeNull();
    const r = await row(2);
    expect([Number(r.HEADING) % 360, r.LENGTH_M, r.WIDTH_M].map((v) => Math.round(Number(v)))).toEqual([0, 200 * per, 50 * per].map(Math.round));
    // 真ん中を引いた分だけ動かした所に置いたので、場所は記録の場所のまま
    expect([r.x.toFixed(5), r.y.toFixed(5)]).toEqual(["139.74200", "35.30000"]);
  });

  it("2 点の記録は側面の 1 回。長さ・向き・場所はそのまま", async () => {
    const was = await row(3);
    expect([await text(".outlinePrompt"), await text(".outlineNow")]).toEqual(["側面をクリック クリックすると保存して次へ", "2 点・120 m・090°"]);
    await press(0, 50);
    await at(4);
    await expect.poll(async () => (await row(3)).WIDTH_M).not.toBeNull();
    const r = await row(3);
    expect(r.WIDTH_M).toBeCloseTo(100 * (await metre(120 * 1.7)), 0);
    expect([r.LENGTH_M, r.HEADING, r.x, r.y]).toEqual([was.LENGTH_M, was.HEADING, was.x, was.y]);
  });

  it("Backspace で前の記録に戻って直し、入力前にも戻せる", async () => {
    await page.keyboard.press("Backspace");
    await at(3);
    expect(await text(".outlinePrompt")).toBe("側面をクリック 記録済み。クリックすると直して次へ");
    const first = (await row(3)).WIDTH_M;
    await press(0, -100);
    await at(4);
    await expect.poll(async () => Number((await row(3)).WIDTH_M)).toBeCloseTo(Number(first) * 2, 0);
    await page.keyboard.press("Backspace");
    await at(3);
    await page.getByRole("button", { name: "入力前に戻す" }).click();
    await expect.poll(async () => (await row(3)).WIDTH_M).toBeNull();
    await expect.poll(() => text(".outlineCounts")).toBe("画像なし 1 件 残り 2 件 今日の入力 2 件");
    expect(await text(".outlinePrompt")).toBe("側面をクリック クリックすると保存して次へ");
  });

  it("S で後回し、同じ対象物の 3 点の記録があれば Enter で前回の外形", async () => {
    await page.keyboard.press("s");
    await at(4);
    await expect.poll(() => text(".outlineOff")).toBe("後回し 1 件戻す");
    expect(await text(".outlineBefore")).toContain("78 m × 24 m Enter で幅を記録");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await row(4)).WIDTH_M).toBe(24);
    const r = await row(4);
    expect([r.LENGTH_M, r.HEADING, r.NOTE]).toEqual([80, 0, "そのまま"]);
    await page.locator(".outlineDone").waitFor();
    await expect.poll(() => text(".outlineCounts")).toBe("画像なし 1 件 後回し 1 件戻す 残り 0 件 今日の入力 3 件");
    await page.getByRole("button", { name: "後回しの記録を戻す" }).click();
    await at(3);
  });

  it("送れなかった保存は残り、再送できる。ほかの人が変えた記録には上書きしない", async () => {
    await page.route("**/mikage/input/outline/save*", (r) => r.abort(), { times: 1 });
    await press(0, 50);
    await expect.poll(() => text("aside[aria-label=記録]")).toContain("保存できていない記録 1 件");
    expect((await row(3)).WIDTH_M).toBeNull();
    await page.getByRole("button", { name: "再送" }).click();
    await expect.poll(async () => (await row(3)).WIDTH_M).not.toBeNull();
    await expect.poll(() => text("aside[aria-label=記録]")).not.toContain("保存できていない");
    // 一覧を開いたまま、ほかの人が直した
    await page.keyboard.press("Backspace");
    await at(3);
    const r = await row(3);
    await send("updateFeatures", { features: JSON.stringify([{ attributes: { OBJECTID: r.OBJECTID, WIDTH_M: 11, UPDATED_AT: Number(r.UPDATED_AT) + 60_000 } }]) });
    await press(0, 90);
    await expect.poll(() => text("#status")).toContain("一覧の取得後に変更されたため、上書きせず");
    expect((await row(3)).WIDTH_M).toBe(11);
  });

  it("このページは ArcGIS へ書かず、エラーもない", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
