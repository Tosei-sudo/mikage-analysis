// MIKAGE から開く: MIKAGE の中の小さな Web サーバー（QGIS_SKYWATCH の mikage/core/analysis_server.py を MIKAGE なしで立てる）が
// ページと設定ファイルとトークンを出す。ページは表をトークンつきでサーバーへ直接読み（ブラウザの CORS の決まりのまま。
// --disable-web-security なし）、CORS の許可がないサーバーは MIKAGE を通す。書き込みは MIKAGE が断る。
// 模擬サーバーはトークンを求めるもの（--token）をこのテストで立てる。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inMenu, signTitle, toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
let browser: Browser;
let page: Page;
let server: ChildProcess;
let mock: ChildProcess;
let url = "";
const errors: string[] = [];
/** ページが直接サーバーに送った要求（URL と、POST の中身）。 */
const direct: { url: string; body: string }[] = [];
/** トークンを求める模擬サーバー（このテストのもの）と、そのトークン。 */
const MOCK = Number(process.env.MOCK_TOKEN_PORT || 8791);
const TOKEN = "e2e-secret";
/** CORS の答えを付けない中継（画像カタログの表だけここを通す: ページからは直接読めず、MIKAGE を通す）。 */
let relay: Server;
let relayPort = 0;
const relayed: string[] = [];
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");

// 背景地図のタイルを出す手元のサーバー（/tiles/ は CORS の応答なし: 直接は読めず MIKAGE を通す。/open/ は CORS を許す: 直接読む）
let tiles: Server;
let tilePort = 0;
const tileAsked: string[] = [];
// 256 px 四方の灰色の PNG
const TILE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAAAAAB5Gfe6AAABOElEQVR42u3QgQAAAAwEofdnO6iBrBBaz02AAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAioA1UPC/VEqV9mAAAAAElFTkSuQmCC", "base64");
let tmp = "";

/** トークンを求める模擬サーバーを立てる（設定ファイルは tmp/data/config.mock.jsonc）。 */
async function startMock(): Promise<string> {
  const data = join(tmp, "data");
  mock = spawn(PYTHON, [join(DIR, "scripts", "mock_esri", "mock_esri.py"), "--data", data, "--port", String(MOCK), "--reset", "--quiet", "--token", TOKEN], { stdio: "inherit" });
  const end = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`http://127.0.0.1:${MOCK}/arcgis/rest/info?f=json`)).ok) break;
    } catch { /* まだ */ }
    if (Date.now() > end) throw new Error("トークンつきの模擬サーバーが立たない");
    await new Promise((r) => setTimeout(r, 200));
  }
  return join(data, "config.mock.jsonc");
}

/** 模擬サーバーの設定ファイルに、手元のタイルの背景地図（はじめから選ぶ）を足し、画像カタログの表を中継を通すようにしたもの。 */
function configWithTiles(mockConfig: string): string {
  const out = join(tmp, "config.mock.jsonc");
  const code = `import json, sys\nfrom mikage.core.config import load_jsonc\nc = load_jsonc(open(sys.argv[1], encoding="utf-8-sig").read())\nc["baseMaps"] = [{"id": "local", "label": "手元のタイル", "url": "http://127.0.0.1:${tilePort}/tiles/{z}/{x}/{y}.png", "attributions": "手元"}, {"id": "open", "label": "CORS を許すタイル", "url": "http://127.0.0.1:${tilePort}/open/{z}/{x}/{y}.png", "attributions": "手元"}]\nc["defaultBaseMap"] = "local"\nfor x in c["imageCatalogs"]: x["url"] = x["url"].replace(":${MOCK}/", ":${relayPort}/")\njson.dump(c, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)`;
  const r = spawnSync(PYTHON, ["-c", code, mockConfig, out], { cwd: DIR, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return out;
}

function start(config: string): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", config, "--token", TOKEN], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

beforeAll(async () => {
  tiles = createServer((req, res) => {
    tileAsked.push(req.url ?? "");
    res.writeHead(200, { "Content-Type": "image/png", ...(req.url?.startsWith("/open/") ? { "Access-Control-Allow-Origin": "*" } : {}) });
    res.end(TILE);
  });
  await new Promise<void>((ok) => tiles.listen(0, "127.0.0.1", ok));
  tilePort = (tiles.address() as { port: number }).port;
  relay = createServer((req, res) => {
    relayed.push(req.url ?? "");
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const up = httpRequest({ host: "127.0.0.1", port: MOCK, path: req.url, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${MOCK}` } }, (r) => {
        const headers = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !k.startsWith("access-control-")));
        res.writeHead(r.statusCode ?? 502, headers);
        r.pipe(res);
      });
      up.end(Buffer.concat(chunks));
    });
  });
  await new Promise<void>((ok) => relay.listen(0, "127.0.0.1", ok));
  relayPort = (relay.address() as { port: number }).port;
  tmp = mkdtempSync(join(tmpdir(), "mikage-analysis-base-"));
  url = await start(configWithTiles(await startMock()));
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  // CORS の許可のない中継で断られた読み込み（そのあと MIKAGE を通す）はのぞく
  page.on("console", (m) => { if (m.type() === "error" && !/CORS policy|ERR_FAILED/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => {
    if (/\/(FeatureServer|MapServer)\//.test(r.url()) || r.url().includes(`:${tilePort}/`)) direct.push({ url: r.url(), body: r.postData() ?? "" });
  });
  await page.goto(url);
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  mock?.kill();
  tiles?.close();
  relay?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

/** ページから直接、トークンつきで模擬サーバーへ送った要求。 */
const signedDirect = () => direct.filter((d) => d.url.startsWith(`http://127.0.0.1:${MOCK}/`) && new URLSearchParams(d.body).get("token") === TOKEN);

describe("MIKAGE から開く", () => {
  it("MIKAGE の設定ファイルで開き、サインインと設定ファイルのボタンは出さない", async () => {
    await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
    await page.waitForFunction(() => document.getElementById("progress")!.classList.contains("hidden"), null, { timeout: 60_000 });
    expect(await inMenu(page, () => page.textContent("#fileName"))).toBe("MIKAGE: config.mock.jsonc");
    expect(await page.textContent("#status")).toMatch(/表、基礎情報 \d+ 件を取得/);
    // 表はトークンつきで直接（画像カタログの表だけは中継に CORS の許可がなく MIKAGE 経由: 下のテスト）
    expect(await inMenu(page, () => page.textContent("#signState"))).toMatch(/^通信: (ArcGIS へ直接|直接・一部 MIKAGE 経由)$/);
    expect(await signTitle(page)).toContain(`127.0.0.1:${MOCK}: 直接`);
    // 日時は MIKAGE の「時刻の表示」（既定の日本時間。UTC は新着画像のテスト）
    expect(await page.evaluate(() => (window as unknown as { __analysis: { zone: { zoneName: { value: string } } } }).__analysis.zone.zoneName.value)).toBe("jst");
    expect(await page.isVisible("#btnSignIn")).toBe(false);
    expect(await page.isVisible("label[for=configInput]")).toBe(false);
    // 設定ファイルはこのページのブラウザに残さない（MIKAGE から毎回もらう）。
    expect(await page.evaluate(() => localStorage.getItem("mikage.analysis.lastConfig"))).toBeNull();
  });

  it("起点からたどる（読み込みはトークンつきで直接）", async () => {
    await page.fill("#search", "横須賀本港");
    await page.waitForSelector("#hits:not(.hidden)");
    await page.waitForFunction(() => !document.getElementById("hits")!.textContent!.includes("検索中"), null, { timeout: 30_000 });
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    await page.waitForFunction(() => document.getElementById("progress")!.classList.contains("hidden"), null, { timeout: 60_000 });
    expect(await page.textContent("#detail")).toContain("横須賀本港");
    expect(signedDirect().length).toBeGreaterThan(0);
    // トークンは URL に入れない
    expect(direct.filter((d) => d.url.includes("token="))).toEqual([]);
  });

  it("SQL も直接読む", async () => {
    await toView(page, "#viewSql");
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
    expect(signedDirect().some((d) => /\/query$/.test(d.url))).toBe(true);
  });

  it("CORS の許可がないサーバーは MIKAGE を通して読み、そう出す", async () => {
    const before = relayed.length;
    await page.fill(".editor textarea", "SELECT COUNT(*) AS n FROM TBL_IMAGE_CATALOG");
    await page.click(".sqlBar button.primary");
    await page.waitForTimeout(100);
    await page.waitForFunction(() => !(window as unknown as { __analysis: { sql: { running: { value: boolean } } } }).__analysis.sql.running.value, null, { timeout: 60_000 });
    const r = await page.evaluate(() => {
      const s = (window as unknown as { __analysis: { sql: Record<string, { value: unknown }> } }).__analysis.sql;
      return { error: s.error.value as string, rows: (s.result.value as { rows: unknown[][] } | null)?.rows ?? null };
    });
    expect(r.error).toBe("");
    expect(Number(r.rows![0][0])).toBeGreaterThan(0);
    // ページは試し（中継まで届くが、答えは読めない）、MIKAGE が中継を通して読んだ
    expect(direct.some((d) => d.url.startsWith(`http://127.0.0.1:${relayPort}/`))).toBe(true);
    expect(relayed.length - before).toBeGreaterThan(1);
    expect(await inMenu(page, () => page.textContent("#signState"))).toBe("通信: 直接・一部 MIKAGE 経由");
    expect(await signTitle(page)).toContain(`127.0.0.1:${relayPort}: MIKAGE 経由（直接の接続不可`);
  });

  it("背景地図: タイルのサーバーに CORS がなければ MIKAGE 経由に切り替えて読み、地図を画像にできる", async () => {
    await page.fill(".editor textarea", "SELECT 'A' AS NAME, 139.6 AS LON, 35.3 AS LAT UNION ALL SELECT 'B', 139.7, 35.4");
    await page.click(".sqlBar button.primary");
    await page.waitForTimeout(100);
    await page.waitForFunction(() => !(window as unknown as { __analysis: { sql: { running: { value: boolean } } } }).__analysis.sql.running.value, null, { timeout: 60_000 });
    await page.click(".resBar button:has-text('地図')");
    await page.waitForSelector("#mapView:not(.hidden)");
    expect(await page.inputValue(".mapSide select[aria-label=背景地図]")).toBe("local");
    await page.waitForFunction(() => performance.getEntriesByType("resource").some((e) => e.name.includes("mikage/base?u=")), null, { timeout: 30_000 });
    await page.waitForTimeout(500);
    // ページはまず直接読みに行き（CORS で読めない）、MIKAGE を通して読み直す
    expect(direct.some((d) => /:\d+\/tiles\/\d+\/\d+\/\d+\.png$/.test(d.url) && d.url.includes(`:${tilePort}/`))).toBe(true);
    expect(tileAsked[0]).toMatch(/^\/tiles\/\d+\/\d+\/\d+\.png$/);
    expect(await page.textContent(".mapSide")).toContain("タイルは MIKAGE 経由で取得（直接の接続不可");
    // 設定ファイルにない所は断る
    const refused = await page.evaluate(async () => (await fetch("mikage/base?u=" + encodeURIComponent("http://127.0.0.1:1/other.png"))).status);
    expect(refused).toBe(403);
    const [png] = await Promise.all([page.waitForEvent("download"), page.click(".resBar button:has-text('PNG で保存')")]);
    expect((await png.path()) && png.suggestedFilename()).toMatch(/\.png$/);
    expect(await page.textContent("#status")).not.toContain("画像化不可");
  });

  it("背景地図: CORS を許すタイルのサーバーは直接読み（MIKAGE を通さない）、地図を画像にできる", async () => {
    const before = await page.evaluate(() => performance.getEntriesByType("resource").length);
    const asked = tileAsked.length;
    await page.selectOption(".mapSide select[aria-label=背景地図]", "open");
    await page.waitForFunction((n) => performance.getEntriesByType("resource").slice(n).some((e) => e.name.includes("/open/")), before, { timeout: 30_000 });
    await page.waitForTimeout(500);
    const names = await page.evaluate((n) => performance.getEntriesByType("resource").slice(n).map((e) => e.name), before);
    expect(names.some((x) => /\/open\/\d+\/\d+\/\d+\.png$/.test(x))).toBe(true);
    expect(names.filter((x) => x.includes("mikage/base?u="))).toEqual([]);
    expect(tileAsked.slice(asked).every((p) => p.startsWith("/open/"))).toBe(true);
    expect(await page.textContent(".mapSide")).toContain("タイルは地図のサーバーから直接取得");
    expect(await signTitle(page)).toContain(`127.0.0.1:${tilePort}: 直接`);
    const [png] = await Promise.all([page.waitForEvent("download"), page.click(".resBar button:has-text('PNG で保存')")]);
    expect((await png.path()) && png.suggestedFilename()).toMatch(/\.png$/);
    expect(await page.textContent("#status")).not.toContain("画像化不可");
  });

  it("書き込みと設定ファイルにない所は MIKAGE が断る", async () => {
    const answers = await page.evaluate(async () => {
      const cfg = await (await fetch("mikage/config")).json();
      const layer = String(cfg.config.observationStores[0].url ?? cfg.config.observationStores[0]).split("?")[0].replace(/\/+$/, "");
      const ask = async (u: string) => {
        const r = await fetch("mikage/esri", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: u, params: { features: "[]" } }) });
        return [r.status, (await r.json()).error?.message ?? ""];
      };
      const token = async (u: string) => (await fetch("mikage/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: u }) })).status;
      return {
        esri: [await ask(`${layer}/applyEdits`), await ask(`${layer}/addFeatures`), await ask("http://127.0.0.1:1/arcgis/rest/services/X/FeatureServer/0/query")],
        token: [await token(`${layer}/applyEdits`), await token("http://127.0.0.1:1/arcgis/rest/services/X/FeatureServer/0")],
      };
    });
    for (const [status, message] of answers.esri) {
      expect(status).toBe(403);
      expect(message).toMatch(/読む/);
    }
    // トークンも、設定ファイルの表のレイヤーにしか渡さない
    expect(answers.token).toEqual([403, 403]);
    // このページのほかからは何も返さない（ブラウザの付ける印のない要求。ほかのサイトのページは restart.test.ts）。
    const outside = await fetch(`${url}mikage/config`, { headers: { "Sec-Fetch-Site": "none" } });
    expect(outside.status).toBe(403);
  });

  it("このツールについて: 版とライセンスの全文", async () => {
    await page.click("#mainMenu");
    await page.click("#btnAbout");
    const d = await page.waitForSelector("dialog.modal pre.licenses");
    await expect.poll(() => d.textContent(), { timeout: 30_000 }).toContain("Oxigraph");
    expect(await page.textContent("dialog.modal")).toMatch(/版 \d+\.\d+\.\d+/);
    expect(await page.textContent("dialog.modal")).toContain("MIKAGE が発行したトークンでこのページから直接取得");
    expect(await page.textContent("dialog.modal")).toContain(`127.0.0.1:${MOCK}: 直接`); // サーバーの並びは読んだ順（背景地図が先のことがある）
    await page.click("dialog.modal button:has-text('閉じる')");
  });

  it("MIKAGE を閉じたら、MIKAGE を通す表は接続できないと知らせる（直接読む表はトークンの期限まで読める）", async () => {
    server.kill();
    await new Promise((r) => setTimeout(r, 500));
    await toView(page, "#viewSql");
    await page.click(".results [role=radio]:has-text('表')");
    const run = async (sql: string) => {
      await page.fill(".editor textarea", sql);
      await page.click(".sqlBar button.primary");
      await page.waitForTimeout(100);
      await page.waitForFunction(() => !(window as unknown as { __analysis: { sql: { running: { value: boolean } } } }).__analysis.sql.running.value, null, { timeout: 60_000 });
      return page.evaluate(() => (window as unknown as { __analysis: { sql: { error: { value: string } } } }).__analysis.sql.error.value);
    };
    expect(await run("SELECT COUNT(*) AS n FROM TBL_ALERT_LOG WHERE OBJECTID > 0")).toBe("");
    expect(await run("SELECT COUNT(*) AS n FROM TBL_IMAGE_CATALOG WHERE IMG_ID = 'X'")).toContain("MIKAGE に接続不可");
  });

  it("ページのエラーがない", () => {
    // 閉じたあとの読み込みの失敗（ブラウザが出す ERR_CONNECTION_REFUSED）はのぞく。
    expect(errors.filter((e) => !/ERR_CONNECTION_REFUSED|Failed to load resource/.test(e))).toEqual([]);
  });
});
