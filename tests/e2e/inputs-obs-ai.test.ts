// 入力「観測記録の作成」の AI の結果（2026-12-25 tsudo「AI検出の連携はどうなつて？？」、カード「QGIS と同じ所までつなぐ」）: 前後の画像の
// 対象物との一致・AI 新規・誤検出・直して記録・点検での自動継続まで。模擬サーバーの「モック外部AI」は、この画像に前の画像の 2 隻
// （0.80・0.63）と、新しい 1 隻（0.97）・陸の上の誤り（0.31）を見つけている。書いたものは最後に消す。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
/** 見本の 2 枚目の画像（SAR-Y1）。名前の日時は、模擬サーバーを立てた日から決まる。 */
let IMAGE = "";
let dir = "";
let config = "";
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
const asked: string[] = [];
/** はじめの行（書いたものを消すため）。 */
const had = new Map<string, Set<number>>();

function start(): Promise<string> {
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

type Win = { __analysis: { S: { cfg: Record<string, unknown> } } };
type Row = Record<string, string | number | null>;
async function rows(layer: string, where = "1=1"): Promise<Row[]> {
  const r = await fetch(`${REST}/${layer}/query?where=${encodeURIComponent(where)}&outFields=*&f=json`);
  return ((await r.json()) as { features: { attributes: Row }[] }).features.map((f) => f.attributes);
}
/** 書かれるかもしれない表（観測記録・不可範囲と誤検出・分担・確認の流れ）。 */
const tables = [OBS, "Observations/FeatureServer/2", "Observations/FeatureServer/5", "Work/FeatureServer/0"];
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
beforeAll(async () => {
  if (!GDAL) return;
  // 模擬の設定ファイルに、点検で継続にする確信度を足し、AI のクラス「plane」の分類を外したもの
  dir = mkdtempSync(join(tmpdir(), "obs-ai-"));
  config = join(dir, "config.jsonc");
  writeFileSync(config, readFileSync(inject("config"), "utf-8").replace("{", '{\n  "aiContinuation": { "checkScore": 0.6 },').replace(/, "plane": "航空機"/, ""));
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
  IMAGE = String((await rows("Catalog/FeatureServer/0", "SENSOR_NAME='SAR-Y1'"))[0].IMG_ID);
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
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const tag = (n: string) => `[AI:モック外部AI#${IMAGE}-${n}]`;
const thing = (name: string) => box().locator(".obsNewCarried li", { hasText: name });
const found = (n: string) => box().locator(`.obsNewFound li[data-tag='${tag(n)}']`);
const said = () => box().locator(".obsNewSaid").textContent();

describe.skipIf(!GDAL)("観測記録の作成の AI の結果", () => {
  it("この画像の AI の結果: 前後の画像の対象物との一致と、新規の数", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addView-image_view");
    await view().waitFor({ timeout: 60_000 });
    const pick = view().locator("select[aria-label=対象の画像]");
    await pick.locator(`option[value='${IMAGE}']`).waitFor({ state: "attached", timeout: 60_000 });
    await pick.selectOption(IMAGE);
    await page.click("#dashAddPanel");
    await page.click("#addInput-obs_new");
    await box().waitFor({ timeout: 60_000 });
    await view().getByRole("radio", { name: "クリック記録" }).click();
    await expect.poll(() => box().locator(".obsNewAiSum").textContent(), { timeout: 60_000 }).toBe("AI 一致 2（点検で継続 2）・新規 2");
    await box().locator(".obsNewCarriedTab").click();
    await expect.poll(() => thing("船舶-1").locator(".obsNewOrigin").textContent()).toBe("AI 一致 0.80・22 m");
    expect(await thing("船舶-1").locator(".obsNewOrigin").getAttribute("data-look")).toBe("sure");
    await expect.poll(() => box().locator(".obsNewCut img").count(), { timeout: 60_000 }).toBe(4);
    await shoot("ai1");
    await box().locator(".obsNewFoundTab").click();
    expect(await box().locator(".obsNewFound li").count()).toBe(2);
    await expect.poll(() => box().locator(".obsNewCut img").count(), { timeout: 60_000 }).toBe(2);
    await shoot("ai2");
    expect(asked).toContain("obs_new/ai");
  });

  it("画像の上の紫の印を押すと、その結果のフォーム。取消で一覧はそのまま", async () => {
    await press(0.27, 0.5);
    await expect.poll(() => box().locator(".obsNewFrom").textContent(), { timeout: 15_000 }).toContain("確信度 0.31");
    expect(await box().getByRole("textbox", { name: "長さ（m）" }).inputValue()).toBe("40");
    expect(await box().locator(".obsNewKind button[aria-pressed=true]").count()).toBe(0);
    await box().getByRole("button", { name: "取消", exact: true }).click();
    await box().locator(".obsNewFoundTab").click();
    expect(await box().locator(".obsNewFound li").count()).toBe(2);
  });

  it("分類の決まらないクラスは、記録する前に分類を聞く", async () => {
    await found("fp").getByRole("button", { name: "記録", exact: true }).click();
    const ask = box().locator("[data-class=plane]");
    await ask.waitFor({ timeout: 15_000 });
    await shoot("ai5");
    expect(await box().locator(".classesGo").isDisabled()).toBe(true);
    await ask.getByRole("button", { name: "航空機", exact: true }).click();
    await box().locator(".classesGo").click();
    await expect.poll(async () => (await here(IMAGE)).map((x) => x.KIND), { timeout: 30_000 }).toEqual(["航空機"]);
    await expect.poll(() => found("fp").count(), { timeout: 30_000 }).toBe(0);
    // QGIS で消した記録（消した日時が入る）の結果は、読み直すとまた「AI 新規」に（選んだ分類はそのまま）
    const [row] = await here(IMAGE);
    const now = Date.now();
    await fetch(`${REST}/${OBS}/updateFeatures`, {
      method: "POST", body: new URLSearchParams({ features: JSON.stringify([{ attributes: { OBJECTID: row.OBJECTID, DELETED_AT: now, UPDATED_AT: now } }]), f: "json" }),
    });
    await box().getByRole("button", { name: "最新を取得" }).click();
    await expect.poll(() => found("fp").textContent(), { timeout: 30_000 }).toContain("航空機");
  });

  it("確信度の下限・確認不要の確信度。「次の要確認へ」は低い順に", async () => {
    const scores = async (menu: RegExp, value: string) => {
      await box().locator(".aiMenu").click();
      await page.getByRole("menuitem", { name: menu }).click();
      await page.getByRole("menuitemradio", { name: value, exact: true }).click();
    };
    await box().locator(".nextFound").click();
    await expect.poll(() => found("fp").getAttribute("aria-current"), { timeout: 15_000 }).toBe("true");
    await box().locator(".nextFound").click();
    await expect.poll(() => thing("船舶-2").getAttribute("aria-current"), { timeout: 15_000 }).toBe("true");
    await scores(/確信度の下限/, "0.70");
    await expect.poll(() => box().locator(".obsNewAiSum").textContent(), { timeout: 30_000 }).toBe("AI 一致 1（点検で継続 1）・新規 1・該当なし 1");
    await scores(/確信度の下限/, "なし");
    await expect.poll(() => box().locator(".obsNewAiSum").textContent(), { timeout: 30_000 }).toBe("AI 一致 2（点検で継続 2）・新規 2");
    await box().locator(".obsNewFoundTab").click();
  });

  it("新規の結果を記録・誤検出に。一覧から外れ、AI の列がつく", async () => {
    await found("fp").getByRole("button", { name: "誤検出" }).click();
    await expect.poll(async () => (await rows("Observations/FeatureServer/2", `IMAGE_ID='${IMAGE}'`)).filter((x) => x.SOURCE === "AI誤検出").length, { timeout: 30_000 }).toBe(1);
    await expect.poll(() => found("fp").count(), { timeout: 30_000 }).toBe(0);
    expect(await said()).toContain("誤検出 1 件を記録");
    await found("2").getByRole("button", { name: "編集して記録…" }).click();
    expect(await box().locator(".obsNewFrom").textContent()).toContain("AI の結果から: 外部AI");
    expect(await box().getByRole("textbox", { name: "長さ（m）" }).inputValue()).toBe("90");
    await box().getByRole("group", { name: "分類 2 段目" }).getByRole("button", { name: "貨物船", exact: true }).click();
    // 分類を細かくしても、AI の結果の活動（その分類にもあるもの）は残る
    await box().getByRole("group", { name: "分類 3 段目" }).waitFor();
    expect(await box().getByRole("group", { name: "活動" }).getByRole("button", { name: "停泊", exact: true }).getAttribute("aria-pressed")).toBe("true");
    await shoot("ai3");
    await box().locator(".saveObsNew").click();
    await expect.poll(async () => (await here(IMAGE)).length, { timeout: 30_000 }).toBe(1);
    const [row] = await here(IMAGE);
    expect(row).toMatchObject({ KIND: "船舶 > 貨物船", ACTIVITY: "停泊", LENGTH_M: 90, SOURCE: "外部AI", AI_RESULT_ID: `${IMAGE}-2`, AI_SCORE: 0.97, IMAGE_FILE: `${IMAGE}.tif` });
    await expect.poll(() => box().locator(".obsNewAiSum").textContent(), { timeout: 30_000 }).toBe("AI 一致 2（点検で継続 2）");
  });

  it("AI の一致を外すと「AI 新規」に。対象物を選んで、また一致に", async () => {
    await box().locator(".obsNewCarriedTab").click();
    await thing("船舶-2").locator(".originMenu").click();
    await page.getByRole("menuitem", { name: /一致を解除/ }).click();
    await expect.poll(() => box().locator(".obsNewAiSum").textContent(), { timeout: 30_000 }).toBe("AI 一致 1（点検で継続 1）・新規 1・該当なし 1");
    expect(await thing("船舶-2").locator(".obsNewOrigin").textContent()).toBe("AI 該当なし");
    await box().locator(".obsNewFoundTab").click();
    await found("1").locator(".continueFound").click();
    await page.getByRole("menuitem", { name: /この時点では記録なし/ }).click();
    await expect.poll(() => box().locator(".obsNewAiSum").textContent(), { timeout: 30_000 }).toBe("AI 一致 2（点検で継続 2）");
  });

  it("「継続」は AI が見つけた位置で。画像の上の印も AI の位置に", async () => {
    await box().locator(".obsNewCarriedTab").click();
    await thing("船舶-1").getByRole("button", { name: "継続", exact: true }).click();
    await expect.poll(async () => (await here(IMAGE)).find((x) => x.AI_RESULT_ID === `${IMAGE}-0`)?.AI_CONTINUATION, { timeout: 30_000 }).toBe("自動継続");
    await expect.poll(() => said(), { timeout: 30_000 }).toContain("AI の位置で");
    await expect.poll(() => thing("船舶-1").count(), { timeout: 30_000 }).toBe(0);
  });

  it("点検して完了: AI の一致で継続にするものを見せ、外さなければ継続にしてから完了", async () => {
    await expect.poll(() => box().locator(".finishObsNew").isEnabled(), { timeout: 30_000 }).toBe(true);
    await box().locator(".finishObsNew").click();
    await box().locator(".obsNewSettled").waitFor({ timeout: 30_000 });
    expect(await box().locator(".obsNewSettled li").count()).toBe(1);
    expect(await box().locator(".finishAnyway").textContent()).toBe("1 件を継続して完了");
    await shoot("ai4");
    await box().locator(".obsNewSettled li").getByRole("checkbox").click();
    expect(await box().locator(".finishAnyway").textContent()).toBe("このまま完了");
    await box().locator(".obsNewSettled li").getByRole("checkbox").click();
    await box().locator(".finishAnyway").click();
    await expect.poll(async () => (await rows("Work/FeatureServer/0", `IMAGE_ID='${IMAGE}'`)).map((x) => x.STATUS), { timeout: 30_000 }).toEqual(["完了"]);
    expect((await here(IMAGE)).find((x) => x.AI_RESULT_ID === `${IMAGE}-1`)).toMatchObject({ AI_CONTINUATION: "点検で自動継続", PRESENT: 1 });
    await expect.poll(() => said(), { timeout: 30_000 }).toContain("AI の一致で 1 の対象物を継続");
  });

  it("書いたのは MIKAGE だけ・ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
