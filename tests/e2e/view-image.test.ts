// 表示の部品「画像を見る」（A13）: MIKAGE の表示の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの。
// 窓口は PlainViewEnv）が模擬サーバーの画像カタログの GeoTIFF を GDAL で読み、画像補正した PNG のタイルを渡す。
// 絵はブラウザに残らない（no-store）。このページは ArcGIS へ書かない（notARead）。MIKAGE の Python に GDAL が要る。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const GDAL = spawnSync(PYTHON, ["-c", "from osgeo import gdal"], { encoding: "utf-8" }).status === 0;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
/** 表示の窓口へ送った頼み（部品/住所）。 */
const asked: string[] = [];
/** 読んだタイル（look・状態・種類・残し方）。 */
const tiles: { look: string; status: number; type: string; cache: string }[] = [];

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

type Win = { __analysis: { dash: Record<string, { value: unknown } & ((...a: unknown[]) => unknown)> } };
const box = () => page.locator("section[data-kind=view] [data-part=image_view]");
const map = () => box().locator(".imageMap");
const looks = () => [...new Set(tiles.filter((t) => t.status === 200).map((t) => t.look))];

async function mapPoint(fx: number, fy: number): Promise<[number, number]> {
  const b = (await map().boundingBox())!;
  return [b.x + b.width * fx, b.y + b.height * fy];
}

/** 新しいタイルが読まれるまで（look が変わったか）。 */
async function newTiles(before: number): Promise<void> {
  await expect.poll(() => tiles.filter((t) => t.status === 200).length, { timeout: 60_000 }).toBeGreaterThan(before);
}

beforeAll(async () => {
  if (!GDAL) return;
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, acceptDownloads: true });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
    const m = /\/mikage\/view\/(.+?)(\?|$)/.exec(r.url());
    if (m) asked.push(m[1]);
  });
  page.on("response", async (r) => {
    const m = /\/mikage\/view\/image_view\/tile\?(.+)$/.exec(r.url());
    if (!m) return;
    const q = new URLSearchParams(m[1]);
    tiles.push({ look: q.get("look") ?? "", status: r.status(), type: r.headers()["content-type"] ?? "", cache: r.headers()["cache-control"] ?? "" });
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as { __analysis?: { S: { cfg: unknown } } }).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe.skipIf(!GDAL)("画像を見る（MIKAGE が GDAL で読む）", () => {
  let first = "";
  let second = "";

  it("パネルを追加 ▸ MIKAGE の表示: 画像と地図 ▸ 画像を見る。画像を選ぶと MIKAGE が補正したタイルを地図に", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addView-image_view");
    await box().waitFor({ timeout: 60_000 });
    const l = await page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as { data: { name: string }[]; panels: { kind: string; view?: { part: string } }[] });
    expect(l.panels.find((p) => p.kind === "view")?.view).toEqual({ part: "image_view" });
    expect(l.data.map((d) => d.name)).toEqual(["画像"]);
    // 選ぶまでは案内（QGIS なしなので QGIS の画像はない）
    await expect.poll(() => box().textContent()).toContain("他のパネル（表・画像のカード・地図）か、上の欄で画像を選択");
    const pick = box().locator("select[aria-label=対象の画像]");
    await pick.locator("option").nth(2).waitFor({ state: "attached", timeout: 60_000 });
    first = (await pick.locator("option").nth(1).getAttribute("value"))!;
    second = (await pick.locator("option").nth(2).getAttribute("value"))!;
    await pick.selectOption(first);
    await expect.poll(() => box().locator(".imageInfo").textContent(), { timeout: 60_000 }).toContain(`${first}.tif`);
    expect(await box().locator(".imageInfo").textContent()).toContain("撮像 ");
    await newTiles(0);
    // タイルは PNG、ブラウザに残さない
    const ok = tiles.filter((t) => t.status === 200);
    expect(ok.every((t) => t.type === "image/png" && t.cache === "no-store")).toBe(true);
    // 地図に画像が描かれた（キャンバスに色のある画素）
    await expect.poll(() => map().evaluate((el) => {
      for (const c of el.querySelectorAll("canvas")) {
        const ctx = (c as HTMLCanvasElement).getContext("2d");
        if (!ctx || !c.width) continue;
        const d = ctx.getImageData(Math.floor(c.width / 2) - 20, Math.floor(c.height / 2) - 20, 40, 40).data;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
      }
      return false;
    }), { timeout: 30_000 }).toBe(true);
    expect(asked).toEqual(expect.arrayContaining(["state", "image_view/layers", "image_view/open", "image_view/look", "image_view/tile"]));
  });

  it("補正: プリセット（MIKAGE の画像補正と同じ）・DRA・スライダーを変えると MIKAGE が補正し直す", async () => {
    await box().getByRole("button", { name: "補正" }).click();
    const pop = page.locator(".imageCorrection");
    await pop.waitFor();
    const names = await pop.locator("select[aria-label=補正のプリセット] option").allTextContents();
    expect(names).toEqual(expect.arrayContaining(["補正なし", "自動", "鮮やか", "衛星画像", "白黒"]));
    expect(await pop.locator("select[aria-label=補正のプリセット]").inputValue()).toBe("auto");
    expect(await pop.getByRole("switch", { name: /DRA/ }).getAttribute("aria-checked")).toBe("true");
    const before = looks().length;
    const n = tiles.filter((t) => t.status === 200).length;
    await pop.locator("select[aria-label=補正のプリセット]").selectOption("vivid");
    await newTiles(n);
    await expect.poll(() => looks().length).toBeGreaterThan(before);
    // 白黒（バンド 1 つ）
    const m = tiles.filter((t) => t.status === 200).length;
    await pop.getByRole("radio", { name: "白黒" }).click();
    await newTiles(m);
    expect(await pop.locator("select[aria-label=白黒のバンド]").count()).toBe(1);
    await pop.getByRole("radio", { name: "カラー" }).click();
    expect(await pop.locator("select[aria-label=赤のバンド]").count()).toBe(1);
    await page.keyboard.press("Escape");
  });

  it("点のスペクトル・範囲のスペクトル: グラフに線（範囲は最小〜最大の帯）、CSV で保存", async () => {
    await box().getByRole("radio", { name: "点のスペクトル" }).click();
    const [x, y] = await mapPoint(0.5, 0.5);
    await page.mouse.click(x, y);
    await expect.poll(() => box().locator(".spectrumLine").count(), { timeout: 30_000 }).toBe(1);
    expect(await box().locator(".spectrumLine").first().textContent()).toMatch(/^1 点 35\.\d+, 139\.\d+（画素 \d+, \d+）/);
    await box().getByRole("radio", { name: "範囲のスペクトル" }).click();
    const [x0, y0] = await mapPoint(0.4, 0.4);
    const [x1, y1] = await mapPoint(0.6, 0.6);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 5 });
    await page.mouse.move(x1, y1, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => box().locator(".spectrumLine").count(), { timeout: 30_000 }).toBe(2);
    expect(await box().locator(".spectrumLine").nth(1).textContent()).toMatch(/^2 範囲 [\d,]+ 画素/);
    expect(await box().locator(".spectrumChart path").count()).toBeGreaterThanOrEqual(3);
    const [download] = await Promise.all([page.waitForEvent("download"), box().getByRole("button", { name: "CSV で保存" }).click()]);
    expect(download.suggestedFilename()).toMatch(/^スペクトル_.+\.csv$/);
    const text = readFileSync((await download.path())!, "utf-8").replace(/^\uFEFF/, "");
    const rows = text.trim().split("\n");
    expect(rows[0].startsWith('band,"1 点 ')).toBe(true);
    expect(rows[0]).toMatch(/,"?2 範囲 [\d,]+ 画素.* std"?$/);
    expect(rows).toHaveLength(4); // RGB 3 バンド
    expect(asked).toContain("image_view/value");
  });

  it("影から高さ: 根元を押すと撮像日時と位置から太陽を MIKAGE に聞き、影の先で高さ（太陽が分からなければ入力）", async () => {
    await box().getByRole("radio", { name: "影から高さ" }).click();
    const [x, y] = await mapPoint(0.5, 0.5);
    await page.mouse.click(x, y);
    const panel = box().locator(".imageShadow");
    await expect.poll(() => panel.textContent(), { timeout: 30_000 }).toMatch(/撮像日時.*と位置から計算|地平線の下/);
    if (!/と位置から計算/.test((await panel.textContent()) ?? "")) await panel.locator("input[aria-label='太陽高度（入力）']").fill("45");
    const [x2, y2] = await mapPoint(0.5, 0.35);
    await page.mouse.move(x2, y2, { steps: 3 });
    await expect.poll(() => panel.textContent()).toMatch(/影 [\d.]+ m・高さ [\d.]+ m/);
    await page.mouse.click(x2, y2);
    await expect.poll(() => panel.locator(".shadowRow").count()).toBe(1);
    expect(await panel.locator(".shadowRow").first().textContent()).toMatch(/^1[\d.]+ m[\d.]+ m[\d.]+°/);
    expect(asked).toContain("image_view/sun");
  });

  it("2 時期のスワイプ: もう 1 枚を選ぶと、前の画像を「比べる」で重ね、境目を動かす", async () => {
    await box().getByRole("radio", { name: "移動" }).click();
    const pick = box().locator("select[aria-label=対象の画像]");
    const n = tiles.filter((t) => t.status === 200).length;
    await pick.selectOption(second);
    await expect.poll(() => box().locator(".imageInfo").textContent(), { timeout: 60_000 }).toContain(`${second}.tif`);
    await newTiles(n);
    const compare = box().locator("select[aria-label=比較する画像]");
    expect(await compare.locator("optgroup[label=このパネルで開いた画像] option").first().getAttribute("value")).toBe(`image:${first}`);
    const m = tiles.filter((t) => t.status === 200).length;
    await compare.selectOption(`image:${first}`);
    await box().locator(".imageSwipe").waitFor({ timeout: 60_000 });
    await newTiles(m);
    expect(await box().locator(".imageInfo").textContent()).toContain(`比較: ${first}.tif`);
    const handle = box().locator(".imageSwipe");
    expect(await handle.getAttribute("aria-valuenow")).toBe("50");
    const hb = (await handle.boundingBox())!;
    const [tx] = await mapPoint(0.25, 0.5);
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(tx, hb.y + hb.height / 2, { steps: 4 });
    await page.mouse.up();
    expect(Number(await handle.getAttribute("aria-valuenow"))).toBeLessThan(35);
    await box().getByRole("radio", { name: "上下" }).click();
    await expect.poll(() => handle.getAttribute("class")).toContain("cursor-ns-resize");
  });

  it("MIKAGE が開いた画像を忘れても（ほかで多くの画像を開いた）、開き直して補正を変える", async () => {
    const key = second;
    await page.evaluate(async (image) => {
      const u = new URL("mikage/view/image_view/open", location.href);
      for (let i = 0; i < 25; i++) await fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image }) });
    }, key);
    const n = tiles.filter((t) => t.status === 200).length;
    await box().getByRole("button", { name: "補正" }).click();
    await page.locator(".imageCorrection select[aria-label=補正のプリセット]").selectOption("satellite");
    await newTiles(n);
    expect(await box().textContent()).not.toContain("画像の再表示が必要");
    expect(await page.locator(".imageCorrection select[aria-label=補正のプリセット]").inputValue()).toBe("satellite");
    await page.keyboard.press("Escape");
  });

  it("編集で変えた「はじめの補正」は、補正をいじっていなければ見ている画像にもすぐ使う", async () => {
    const put = (o: Record<string, unknown>) => page.evaluate((opts) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { kind: string }[] }).panels.find((x) => x.kind === "view")!;
      d.putPanel({ ...p, view: { part: "image_view", opts } });
    }, o);
    const preset = async () => {
      await box().getByRole("button", { name: "補正" }).click();
      const v = await page.locator(".imageCorrection select[aria-label=補正のプリセット]").inputValue();
      await page.keyboard.press("Escape");
      return v;
    };
    await put({ preset: "vivid" });
    expect(await preset()).toBe("satellite"); // いじった補正はそのまま
    await box().getByRole("button", { name: "補正" }).click();
    await page.locator(".imageCorrection").getByRole("button", { name: "初期状態に戻す" }).click();
    await page.keyboard.press("Escape");
    expect(await preset()).toBe("vivid");
    await put({ preset: "blackAndWhite" });
    await expect.poll(preset).toBe("blackAndWhite");
    await put({});
    await expect.poll(preset).toBe("auto");
  });

  it("大画面では画像だけ（MIKAGE に頼る操作は隠す）", async () => {
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.setLayoutProps({ use: "wall" }));
    await expect.poll(() => box().locator("select[aria-label=表示する画像]").count()).toBe(0);
    expect(await box().getByRole("radio", { name: "点のスペクトル" }).count()).toBe(0);
    expect(await box().locator(".imageInfo").textContent()).toContain(`${second}.tif`);
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.setLayoutProps({ use: "" }));
    await box().locator("select[aria-label=表示する画像]").waitFor();
  });

  it("見るだけ（ArcGIS に書かない）・ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
