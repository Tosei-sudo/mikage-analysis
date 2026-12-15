// MIKAGE から開く: MIKAGE の中の小さな Web サーバー（QGIS_SKYWATCH の mikage/core/analysis_server.py を MIKAGE なしで立てる）が
// ページと設定ファイルを出し、読み込みを通す。ページは CORS を気にせず（--disable-web-security なしで）読め、書き込みは MIKAGE が断る。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
let browser: Browser;
let page: Page;
let server: ChildProcess;
let url = "";
const errors: string[] = [];
/** ページが直接サーバーに送った要求（MIKAGE を通すので、ないはず）。 */
const direct: string[] = [];
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");

// 背景地図のタイルを出す手元のサーバー（CORS の応答なし。MIKAGE を通せば読める）
let tiles: Server;
let tilePort = 0;
const tileAsked: string[] = [];
// 256 px 四方の灰色の PNG
const TILE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAAAAAB5Gfe6AAABOElEQVR42u3QgQAAAAwEofdnO6iBrBBaz02AAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAioA1UPC/VEqV9mAAAAAElFTkSuQmCC", "base64");
let tmp = "";

/** 模擬サーバーの設定ファイルに、手元のタイルの背景地図（はじめから選ぶ）を足したもの。 */
function configWithTiles(): string {
  tmp = mkdtempSync(join(tmpdir(), "mikage-analysis-base-"));
  const out = join(tmp, "config.mock.jsonc");
  const code = `import json, sys\nfrom mikage.core.config import load_jsonc\nc = load_jsonc(open(sys.argv[1], encoding="utf-8-sig").read())\nc["baseMaps"] = [{"id": "local", "label": "手元のタイル", "url": "http://127.0.0.1:${tilePort}/tiles/{z}/{x}/{y}.png", "attributions": "手元"}]\nc["defaultBaseMap"] = "local"\njson.dump(c, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)`;
  const r = spawnSync(PYTHON, ["-c", code, inject("config"), out], { cwd: DIR, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return out;
}

function start(): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", configWithTiles()], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

beforeAll(async () => {
  tiles = createServer((req, res) => {
    tileAsked.push(req.url ?? "");
    res.writeHead(200, { "Content-Type": "image/png" });
    res.end(TILE);
  });
  await new Promise<void>((ok) => tiles.listen(0, "127.0.0.1", ok));
  tilePort = (tiles.address() as { port: number }).port;
  url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => { if (/\/(FeatureServer|MapServer)\//.test(r.url()) || r.url().includes(`:${tilePort}/`)) direct.push(r.url()); });
  await page.goto(url);
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  tiles?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe("MIKAGE から開く", () => {
  it("MIKAGE の設定ファイルで開き、サインインと設定ファイルのボタンは出さない", async () => {
    await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
    await page.waitForFunction(() => document.getElementById("progress")!.classList.contains("hidden"), null, { timeout: 60_000 });
    expect(await page.textContent("#fileName")).toBe("MIKAGE: config.mock.jsonc");
    expect(await page.textContent("#status")).toMatch(/表、基礎情報 \d+ 件を取得/);
    expect(await page.textContent("#signState")).toBe("サインイン: MIKAGE 経由");
    // 日時は MIKAGE の「時刻の表示」（既定の日本時間。UTC は新着画像のテスト）
    expect(await page.evaluate(() => (window as unknown as { __analysis: { zone: { zoneName: { value: string } } } }).__analysis.zone.zoneName.value)).toBe("jst");
    expect(await page.isVisible("#btnSignIn")).toBe(false);
    expect(await page.isVisible("label[for=configInput]")).toBe(false);
    // 設定ファイルはこのページのブラウザに残さない（MIKAGE から毎回もらう）。
    expect(await page.evaluate(() => localStorage.getItem("mikage.analysis.lastConfig"))).toBeNull();
  });

  it("起点からたどる（読み込みは MIKAGE を通る）", async () => {
    await page.fill("#search", "横須賀本港");
    await page.waitForSelector("#hits:not(.hidden)");
    await page.waitForFunction(() => !document.getElementById("hits")!.textContent!.includes("検索中"), null, { timeout: 30_000 });
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    await page.waitForFunction(() => document.getElementById("progress")!.classList.contains("hidden"), null, { timeout: 60_000 });
    expect(await page.textContent("#detail")).toContain("横須賀本港");
    expect(direct).toEqual([]);
  });

  it("SQL も MIKAGE を通して読む", async () => {
    await page.click("#viewSql");
    await page.waitForSelector(".sqlNav");
    await page.fill(".editor textarea", "SELECT COUNT(*) AS n FROM TBL_OBSERVATION");
    await page.click(".sqlBar button.primary");
    await page.waitForTimeout(100);
    await page.waitForFunction(() => !(window as unknown as { __analysis: { sql: { running: { value: boolean } } } }).__analysis.sql.running.value, null, { timeout: 60_000 });
    const r = await page.evaluate(() => {
      const s = (window as unknown as { __analysis: { sql: Record<string, { value: unknown }> } }).__analysis.sql;
      return { error: s.error.value as string, rows: (s.result.value as { rows: unknown[][] } | null)?.rows ?? null };
    });
    expect(r.error).toBe("");
    expect(Number(r.rows![0][0])).toBeGreaterThan(0);
    expect(direct).toEqual([]);
  });

  it("背景地図のタイルも MIKAGE を通して読み（タイルのサーバーに CORS がなくても）、地図を画像にできる", async () => {
    await page.fill(".editor textarea", "SELECT 'A' AS NAME, 139.6 AS LON, 35.3 AS LAT UNION ALL SELECT 'B', 139.7, 35.4");
    await page.click(".sqlBar button.primary");
    await page.waitForTimeout(100);
    await page.waitForFunction(() => !(window as unknown as { __analysis: { sql: { running: { value: boolean } } } }).__analysis.sql.running.value, null, { timeout: 60_000 });
    await page.click(".resBar button:has-text('地図に追加')");
    await page.waitForSelector("#mapView:not(.hidden)");
    expect(await page.inputValue(".mapSide select[aria-label=背景地図]")).toBe("local");
    expect(await page.textContent(".mapSide")).toContain("MIKAGE 経由で取得");
    await page.waitForFunction(() => performance.getEntriesByType("resource").some((e) => e.name.includes("mikage/base?u=")), null, { timeout: 30_000 });
    await page.waitForTimeout(500);
    expect(tileAsked.length).toBeGreaterThan(0);
    expect(tileAsked[0]).toMatch(/^\/tiles\/\d+\/\d+\/\d+\.png$/);
    // 設定ファイルにない所は断る
    const refused = await page.evaluate(async () => (await fetch("mikage/base?u=" + encodeURIComponent("http://127.0.0.1:1/other.png"))).status);
    expect(refused).toBe(403);
    const [png] = await Promise.all([page.waitForEvent("download"), page.click(".mapBar button:has-text('PNG で保存')")]);
    expect((await png.path()) && png.suggestedFilename()).toMatch(/\.png$/);
    expect(await page.textContent("#status")).not.toContain("画像化不可");
    expect(direct).toEqual([]);
  });

  it("書き込みと設定ファイルにない所は MIKAGE が断る", async () => {
    const answers = await page.evaluate(async () => {
      const cfg = await (await fetch("mikage/config")).json();
      const layer = String(cfg.config.observationStores[0].url ?? cfg.config.observationStores[0]).split("?")[0].replace(/\/+$/, "");
      const ask = async (u: string) => {
        const r = await fetch("mikage/esri", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: u, params: { features: "[]" } }) });
        return [r.status, (await r.json()).error?.message ?? ""];
      };
      return [await ask(`${layer}/applyEdits`), await ask(`${layer}/addFeatures`), await ask("http://127.0.0.1:1/arcgis/rest/services/X/FeatureServer/0/query")];
    });
    for (const [status, message] of answers) {
      expect(status).toBe(403);
      expect(message).toMatch(/読む/);
    }
    // 合言葉のない所は何も返さない。
    const origin = new URL(url).origin;
    expect((await page.evaluate(async (o) => (await fetch(`${o}/mikage/config`)).status, origin))).toBe(404);
  });

  it("このツールについて: 版とライセンスの全文", async () => {
    await page.click("#btnAbout");
    const d = await page.waitForSelector("dialog.modal pre.licenses");
    expect(await d.textContent()).toContain("Oxigraph");
    expect(await page.textContent("dialog.modal")).toMatch(/版 \d+\.\d+\.\d+/);
    expect(await page.textContent("dialog.modal")).toContain("MIKAGE から起動中");
    await page.click("dialog.modal button:has-text('閉じる')");
  });

  it("MIKAGE を閉じたら、開き直すよう知らせる", async () => {
    server.kill();
    await new Promise((r) => setTimeout(r, 500));
    await page.click("#viewSql");
    await page.fill(".editor textarea", "SELECT COUNT(*) AS n FROM TBL_IMAGE_CATALOG");
    await page.click(".sqlBar button.primary");
    await page.waitForTimeout(100);
    await page.waitForFunction(() => !(window as unknown as { __analysis: { sql: { running: { value: boolean } } } }).__analysis.sql.running.value, null, { timeout: 60_000 });
    const error = await page.evaluate(() => (window as unknown as { __analysis: { sql: { error: { value: string } } } }).__analysis.sql.error.value);
    expect(error).toContain("MIKAGE に接続不可");
  });

  it("ページのエラーがない", () => {
    // 閉じたあとの読み込みの失敗（ブラウザが出す ERR_CONNECTION_REFUSED）はのぞく。
    expect(errors.filter((e) => !/ERR_CONNECTION_REFUSED|Failed to load resource/.test(e))).toEqual([]);
  });
});
