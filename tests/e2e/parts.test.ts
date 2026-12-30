// ページの分け方（2026-12-25、tsudo「1ファイルとしてたけど、限界が来たと思うので、適切に分割していい」→「分割だけにする」）:
// 最初に読むのは開いた画面の部品だけ、残りは手のあいたときに先に読んでおく（QGIS を閉じている間も、まだ開いていない画面を開ける）。
// 部品が読めないときは、その場所に理由を出し、もう一度読める。
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
/** ページの写し（部品を消して、MIKAGE の更新で前の部品がなくなったときと同じにする）。 */
const COPY = mkdtempSync(join(tmpdir(), "mikage-parts-"));
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let server: ChildProcess;
let url = "";

function start(): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", join(COPY, "index.html"), "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

type Win = { __analysis: { S: { cfg: unknown } } };
/** ページを開き、読んだ部品の名前（中身の印と拡張子の前まで）を集める。 */
async function open(): Promise<{ page: Page; read: Set<string>; errors: string[] }> {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const read = new Set<string>();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    const name = /\/assets\/(.+)$/.exec(new URL(r.url()).pathname)?.[1];
    if (name && r.ok()) read.add(name);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  return { page, read, errors };
}
const has = (read: Set<string>, start: string) => [...read].some((n) => n.startsWith(`${start}-`));

beforeAll(async () => {
  cpSync(join(DIST, ".."), COPY, { recursive: true });
  url = await start();
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  rmSync(COPY, { recursive: true, force: true });
});

describe("ページの部品", () => {
  it("最初に読むのは共通の部分と開いた画面だけ。大きいライブラリは、使う画面を開いたときに読む", async () => {
    const { page, read, errors } = await open();
    for (const name of ["SqlView", "MapView", "FeedView", "DashView", "EtlView", "LogsView", "echarts", "three", "pptxgenjs", "jszip", "fullcalendar", "xyflow", "sqlite", "sqlite3", "web_bg"]) {
      expect(readdirSync(join(DIST, "..", "assets")).some((n) => n.startsWith(`${name}-`)), `${name} の部品がある`).toBe(true);
      expect(has(read, name), `${name} は最初に読まない`).toBe(false);
    }
    await toView(page, "#viewDashboard");
    await page.waitForSelector("#dashNew");
    expect(has(read, "DashView")).toBe(true);
    expect(has(read, "three")).toBe(false);
    expect(errors).toEqual([]);
    await page.close();
  });

  it("部品が読めないときは、その場所に理由を出し、「もう一度」で読める", async () => {
    const { page, errors } = await open();
    const assets = join(COPY, "assets");
    const file = join(assets, readdirSync(assets).find((n) => /^DashView-.*\.js$/.test(n))!);
    renameSync(file, `${file}.gone`);
    await toView(page, "#viewDashboard");
    await page.waitForSelector(".partGone");
    expect(await page.locator(".partGone").innerText()).toContain("画面の部品を読めない（QGIS を閉じているか、MIKAGE の更新あり）");
    // ほかの画面は使える
    await toView(page, "#viewSql");
    await page.click(".sideTabs button:has-text('レイヤー')");
    await page.waitForSelector(".ol-viewport");
    renameSync(`${file}.gone`, file);
    await toView(page, "#viewDashboard");
    await page.click(".partGone button:has-text('もう一度')");
    await expect.poll(() => page.locator("#dashView").innerText(), { timeout: 20_000 }).toContain("新しいダッシュボード");
    expect(await page.locator(".partGone").count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  it("残りの部品は落ち着いてから先に読む。QGIS を閉じたあとも、まだ開いていない画面が開き、SQL も動く", async () => {
    const { page, read, errors } = await open();
    const all = JSON.parse(/<script type="application\/json" id="parts">(.*?)<\/script>/.exec(readFileSync(DIST, "utf8"))![1]) as string[];
    expect(all.length).toBeGreaterThan(50);
    await expect.poll(() => all.filter((n) => !read.has(n.replace("./assets/", ""))), { timeout: 60_000 }).toEqual([]);
    await new Promise<void>((ok) => { server.once("exit", () => ok()); server.kill(); });
    // SQL の画面（SQLite の WebAssembly も控えから）
    await toView(page, "#viewSql");
    await page.fill("textarea", "SELECT 40 + 2 AS N");
    await page.keyboard.press("Control+Enter");
    await page.waitForSelector("td:has-text('42')");
    // ダッシュボードの画面（一覧は MIKAGE に聞くので、起動待ちの知らせ）
    await toView(page, "#viewDashboard");
    await page.waitForSelector("text=MIKAGE に接続不可");
    await toView(page, "#viewSql");
    await page.click(".sideTabs button:has-text('レイヤー')");
    await page.waitForSelector(".ol-viewport");
    expect(await page.locator(".partGone").count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });
});
