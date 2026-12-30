// 入力「観測記録の作成」（2026-12-25）と「画像を見る」の「クリック記録」: 開いていない画像の上を押して測り、新しい観測記録・
// 前後の画像の対象物の継続と消失・この画像の記録の直し・点検して完了まで。画像は模擬サーバーの画像カタログの GeoTIFF を MIKAGE が
// GDAL で読む。書くのは MIKAGE（analysis_server の PlainInputEnv）だけで、このページは ArcGIS へ書かない（notARead）。
// 模擬サーバーのデータはほかの e2e と共有なので、書いたものは最後に消す。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const GDAL = spawnSync(PYTHON, ["-c", "from osgeo import gdal"], { encoding: "utf-8" }).status === 0;
const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
const REST = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services`;
const OBS = "Observations/FeatureServer/0";
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
const asked: string[] = [];
/** はじめの行（書いたものを消すため）。 */
const had = new Map<string, Set<number>>();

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

type Win = { __analysis: { S: { cfg: Record<string, unknown> } } };
type Row = Record<string, string | number | null>;
async function rows(layer: string, where = "1=1"): Promise<Row[]> {
  const r = await fetch(`${REST}/${layer}/query?where=${encodeURIComponent(where)}&outFields=*&f=json`);
  return ((await r.json()) as { features: { attributes: Row }[] }).features.map((f) => f.attributes);
}
/** 書かれるかもしれない表（観測記録・分担・確認の流れ）。 */
const tables = [OBS, "Observations/FeatureServer/5", "Work/FeatureServer/0"];
async function shoot(name: string): Promise<void> {
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) });
}
const view = () => page.locator("section[data-kind=view] [data-part=image_view]");
const box = () => page.locator("section[data-kind=input] [data-part=obs_new]");
const map = () => view().locator(".imageMap");
/** 画像の上（0〜1）を押す。 */
async function press(fx: number, fy: number): Promise<void> {
  const b = (await map().boundingBox())!;
  await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
}
const here = (image: string) => rows(OBS, `IMAGE_ID='${image}' AND DELETED_AT IS NULL`);
let first = "";
let image = "";

beforeAll(async () => {
  if (!GDAL) return;
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: process.env.SHOTS ? 2 : 1 });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
    const m = /\/mikage\/(input|view)\/(.+?)(\?|$)/.exec(r.url());
    if (m) asked.push(m[2]);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  for (const t of tables) had.set(t, new Set((await rows(t)).map((x) => Number(x.OBJECTID))));
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
}, 120_000);
afterAll(async () => {
  for (const t of had.keys()) {
    const more = (await rows(t)).map((x) => Number(x.OBJECTID)).filter((id) => !had.get(t)!.has(id));
    if (more.length) await fetch(`${REST}/${t}/deleteFeatures`, { method: "POST", body: new URLSearchParams({ objectIds: more.join(","), f: "json" }) });
  }
  await browser?.close();
  server?.kill();
});

describe.skipIf(!GDAL)("観測記録の作成", () => {
  it("「観測記録の作成」があると「画像を見る」に「クリック記録」。入れると、見ている画像の記録に", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addView-image_view");
    await view().waitFor({ timeout: 60_000 });
    // 対象物の記録がある画像の、すぐあとの画像（記録なし）
    const recorded = new Set((await rows(OBS)).map((x) => String(x.IMAGE_ID)));
    const images = (await rows("Catalog/FeatureServer/0", "STATUS='PUBLISHED'")).map((x) => ({ id: String(x.IMG_ID), time: Number(x.ACQ_TIME) })).sort((a, b) => a.time - b.time);
    const at = images.findIndex((x) => recorded.has(x.id));
    first = images[at].id;
    image = images.slice(at + 1).find((x) => !recorded.has(x.id))!.id;
    const pick = view().locator("select[aria-label=対象の画像]");
    await pick.locator(`option[value='${image}']`).waitFor({ state: "attached", timeout: 60_000 });
    await pick.selectOption(image);
    await expect.poll(() => view().locator(".imageInfo").textContent(), { timeout: 60_000 }).toContain(`${image}.tif`);
    expect(await view().getByRole("radio", { name: "クリック記録" }).count()).toBe(0);
    await page.click("#dashAddPanel");
    await page.click("#addInput-obs_new");
    await box().waitFor({ timeout: 60_000 });
    await expect.poll(() => box().textContent()).toContain("記録する画像なし");
    await view().getByRole("radio", { name: "クリック記録" }).click();
    await expect.poll(() => box().locator(".obsNewImage").textContent(), { timeout: 60_000 }).toBe(image);
    await expect.poll(() => view().locator(".recordHint").textContent(), { timeout: 60_000 }).toContain("1/3 後端をクリック");
    expect(await box().locator(".obsNewCarriedTab").textContent()).toBe("前後の画像の対象物 2");
    expect(await box().locator(".obsNewWork").textContent()).toContain("担当者なし");
    await shoot("1");
  });

  it("後端 → 前端 → 側面を押すと、場所と大きさがフォームに。Esc で 1 点戻す", async () => {
    await press(0.5, 0.6);
    await expect.poll(() => box().locator(".obsNewPoints").textContent()).toBe("1 点目まで");
    await press(0.8, 0.3);
    await page.keyboard.press("Escape");
    await expect.poll(() => view().locator(".recordHint").textContent()).toContain("2/3 前端をクリック");
    await press(0.5, 0.5);
    await press(0.52, 0.55);
    const size = (name: string) => box().getByRole("textbox", { name }).inputValue();
    await expect.poll(() => size("長さ（m）"), { timeout: 30_000 }).not.toBe("");
    expect(Number(await size("向き（°）")) % 360).toBeCloseTo(0, 0);
    expect(Number(await size("幅（m）"))).toBeGreaterThan(0);
    expect(asked).toContain("obs_new/measure");
    await shoot("2");
  });

  it("分類と活動を選んで保存。MIKAGE が画素の位置もつけて書き、画像に実線の印", async () => {
    const save = box().locator(".saveObsNew");
    expect(await save.isDisabled()).toBe(true);
    expect(await box().locator(".obsNewProblem").textContent()).toBe("分類を選択");
    await box().getByRole("group", { name: "分類 1 段目" }).getByRole("button", { name: "船舶", exact: true }).click();
    await box().getByRole("group", { name: "分類 2 段目" }).getByRole("button", { name: "貨物船", exact: true }).click();
    await box().getByRole("group", { name: "活動" }).getByRole("button", { name: "停泊", exact: true }).click();
    await box().getByRole("group", { name: "確度" }).getByRole("button", { name: "推定", exact: true }).click();
    await box().getByRole("textbox", { name: "幅（m）" }).fill("32");
    await box().getByRole("textbox", { name: "備考" }).fill("e2e の新規");
    await shoot("3");
    await save.click();
    await expect.poll(async () => (await here(image)).length, { timeout: 30_000 }).toBe(1);
    const [row] = await here(image);
    expect(row).toMatchObject({ KIND: "船舶 > 貨物船", ACTIVITY: "停泊", CONFIDENCE: "推定", WIDTH_M: 32, NOTE: "e2e の新規", IMAGE_FILE: `${image}.tif`, PRESENT: 1 });
    expect(Number(row.PIXEL_X)).toBeGreaterThan(200);
    expect(Number(row.PIXEL_Y)).toBeGreaterThan(200);
    // フォームは次の記録のために空へ（分類・活動・確度は残す）。自分の担当になる
    await expect.poll(() => box().locator(".obsNewSaid").textContent(), { timeout: 30_000 }).toContain("（停泊）を記録");
    expect(await box().getByRole("textbox", { name: "長さ（m）" }).inputValue()).toBe("");
    expect(await box().getByRole("group", { name: "活動" }).getByRole("button", { name: "停泊", exact: true }).getAttribute("aria-pressed")).toBe("true");
    await expect.poll(() => box().locator(".obsNewRecordsTab").textContent(), { timeout: 30_000 }).toBe("この画像の記録 1");
    await expect.poll(() => box().locator(".obsNewWork").textContent(), { timeout: 30_000 }).toBe("自分が担当中");
  });

  it("選んだ分類のナレッジの記事を、フォームの横の窓で読む。窓を出したまま書ける。全画面でも出る", async () => {
    const guide = box().getByRole("button", { name: /^見分け方 \d+$/ });
    const win = page.getByRole("dialog", { name: "見分け方" });
    await guide.click();
    await win.getByRole("heading", { name: "コンテナ船と貨物船の見分け方" }).waitFor();
    expect(await win.getByRole("link", { name: "ナレッジで開く" }).getAttribute("href")).toBe("#knowledge/KN-SAMPLE01");
    const note = box().getByRole("textbox", { name: "備考" });
    await note.fill("読みながら");
    await win.getByRole("list", { name: "近い記事" }).getByRole("button").nth(1).click();
    await win.getByRole("heading", { name: "コンテナ船と貨物船の見分け方" }).waitFor({ state: "detached" });
    await shoot("guide");
    await win.getByRole("button", { name: "閉じる" }).click();
    expect(await note.inputValue()).toBe("読みながら");
    await note.fill("");
    await page.click(".dashBar button[aria-label=全画面]");
    await guide.click();
    await win.waitFor();
    expect(await win.evaluate((el) => Boolean(document.fullscreenElement?.contains(el)))).toBe(true);
    await win.getByRole("button", { name: "閉じる" }).click();
    await page.evaluate(() => document.exitFullscreen());
  });

  it("前後の画像の対象物: 前と今の切り出しを並べ、1 件は継続、1 件は消失。記録済みは一覧から外れる", async () => {
    await box().locator(".obsNewCarriedTab").click();
    const list = box().locator(".obsNewCarried li");
    await expect.poll(() => list.count()).toBe(2);
    await expect.poll(() => box().locator(".obsNewCut img").count(), { timeout: 60_000 }).toBe(4);
    await shoot("4");
    await list.nth(0).getByRole("button", { name: "継続", exact: true }).click();
    await expect.poll(async () => (await here(image)).length, { timeout: 30_000 }).toBe(2);
    await expect.poll(() => list.count(), { timeout: 30_000 }).toBe(1);
    await list.nth(0).getByRole("checkbox").click();
    await box().locator(".carryGone").click();
    await expect.poll(async () => (await here(image)).filter((x) => !x.PRESENT).length, { timeout: 30_000 }).toBe(1);
    await expect.poll(() => box().locator(".obsNewNone").count(), { timeout: 30_000 }).toBe(1);
    const before = await here(first);
    expect((await here(image)).filter((x) => before.some((b) => b.OBJECT_ID === x.OBJECT_ID)).length).toBe(2);
    expect(asked).toEqual(expect.arrayContaining(["obs_new/carry", "obs_flow/chip"]));
  });

  it("この画像の記録を開いて直す（場所はそのまま）。ほかの人が先に変えていれば書かない", async () => {
    await box().locator(".obsNewRecordsTab").click();
    const [mine] = (await here(image)).filter((x) => x.NOTE === "e2e の新規");
    await box().locator(`li[data-record='${mine.OBS_ID}']`).getByRole("button", { name: "直す" }).click();
    await box().getByRole("textbox", { name: "長さ（m）" }).fill("123");
    await box().locator(".saveObsNew").click();
    await expect.poll(async () => (await here(image)).find((x) => x.OBS_ID === mine.OBS_ID)?.LENGTH_M, { timeout: 30_000 }).toBe(123);
    const now = (await here(image)).find((x) => x.OBS_ID === mine.OBS_ID)!;
    expect([now.PIXEL_X, now.PIXEL_Y, now.NOTE]).toEqual([mine.PIXEL_X, mine.PIXEL_Y, "e2e の新規"]);
  });

  it("画像の上の記録の印を押すと、その記録を直すフォーム。もう一度保存しても 1 件のまま", async () => {
    await expect.poll(() => box().locator(".obsNewSaid").textContent(), { timeout: 30_000 }).toContain("更新");
    await press(0.5, 0.55);
    await expect.poll(() => box().locator(".saveObsNew").textContent(), { timeout: 30_000 }).toContain("更新");
    expect(await box().getByRole("textbox", { name: "長さ（m）" }).inputValue()).toBe("123");
    await box().locator(".cancelObsNew").click();
    expect(await box().locator(".saveObsNew").textContent()).toContain("保存");
  });

  it("点検して完了: 指摘があれば見せて、このまま完了もできる", async () => {
    await box().locator(".finishObsNew").click();
    await expect.poll(async () => (await box().locator(".obsNewCheck").count()) + ((await box().locator(".obsNewSaid").textContent())?.includes("完了") ? 1 : 0), { timeout: 30_000 }).toBeGreaterThan(0);
    await shoot("5");
    if (await box().locator(".obsNewCheck").count()) {
      await box().getByRole("textbox", { name: "このまま完了する理由" }).fill("e2e");
      await box().locator(".finishAnyway").click();
    }
    await expect.poll(async () => (await rows("Work/FeatureServer/0", `IMAGE_ID='${image}'`)).map((x) => x.STATUS), { timeout: 30_000 }).toEqual(["完了"]);
    await expect.poll(() => box().locator(".obsNewWork").textContent(), { timeout: 30_000 }).toContain("担当者なし");
  });

  it("入力中に別の画像を選んでも、保存か取消までは前の画像のまま", async () => {
    await press(0.45, 0.3);
    await page.keyboard.press("Enter");
    await expect.poll(() => box().locator(".obsNewPlace").textContent(), { timeout: 30_000 }).toContain("139.");
    await view().locator("select[aria-label=対象の画像]").selectOption(first);
    await expect.poll(() => view().locator(".recordHint").textContent(), { timeout: 60_000 }).toContain("別の画像の記録を入力中");
    expect(await box().locator(".obsNewImage").textContent()).toBe(image);
    await box().locator(".dropForm").click();
    await expect.poll(() => box().locator(".obsNewImage").textContent(), { timeout: 30_000 }).toBe(first);
    await expect.poll(() => view().locator(".recordHint").textContent(), { timeout: 60_000 }).toContain("1/3 後端をクリック");
  });

  it("書いたのは MIKAGE だけ・ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
