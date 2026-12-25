// クエリの履歴（2026-12-24、tsudo「統合データ分析、実行したクエリの履歴がほしい再呼び出ししたい」）: SQL・SPARQL の画面で実行した問いが
// 「履歴」に並び、押すと入力欄へ戻る。MIKAGE から開いたときはこの PC（MIKAGE のファイル）に残り、起動し直しても・ページを開き直しても
// 呼び出せる。ブラウザには残さない。ファイルとして開いたときは、ページを閉じるまで。
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess | null = null;
let port = 0;
let url = "";
let tmp = "";
const errors: string[] = [];

const freePort = () => new Promise<number>((ok) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const n = (s.address() as AddressInfo).port;
    s.close(() => ok(n));
  });
});
/** MIKAGE を起動する（いつも同じ番号・同じ履歴のファイルで）。 */
function start(): Promise<string> {
  const p = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config"), "--port", String(port), "--query-history", join(tmp, "query_history.sqlite")],
    { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  server = p;
  return new Promise((ok, fail) => {
    let out = "";
    p.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok(m[0]);
    });
    p.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}
/** QGIS を閉じる。 */
const stop = () => new Promise<void>((ok) => {
  if (!server || server.exitCode !== null) return ok();
  server.once("exit", () => ok());
  server.kill();
  server = null;
});

type Sql = Record<string, { value: unknown }>;
type Win = { __analysis: { S: { cfg: unknown }; sql: Sql } };
const EDITOR = ".editor textarea";
const idle = (p = page) => p.waitForFunction(() => !(window as unknown as Win).__analysis.sql.running.value, null, { timeout: 60_000 });
const now = (p = page) => p.evaluate(() => {
  const s = (window as unknown as Win).__analysis.sql;
  return { mode: s.mode.value as string, sql: s.sql.value as string, sparql: s.sparql.value as string, values: s.values.value as Record<string, string>,
    conditions: s.conditions.value as Record<string, string>, error: s.error.value as string, rows: (s.result.value as { rows: unknown[][] } | null)?.rows ?? null };
});
async function run(text: string, p = page): Promise<void> {
  await p.fill(EDITOR, text);
  await p.press(EDITOR, "Control+Enter");
  await p.waitForTimeout(50);
  await idle(p);
}
async function ready(p: Page): Promise<void> {
  await p.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await p.click("#viewSql");
}
/** 履歴を開いて、並んでいる文（題か、文の頭）を読む。 */
const open = async (p = page) => {
  await p.click("#btnHistory");
  await p.waitForSelector(".historyList");
};
const list = (p = page) => p.$$eval(".historyList .historyItem", (x) => x.map((e) => (e.textContent ?? "").replace(/\s+/g, " ")));
const count = (n: number, p = page) => p.waitForFunction((k) => document.querySelectorAll(".historyList .historyItem").length === k, n, { timeout: 10_000 });
const row = (text: string, p = page) => p.locator(".historyList .historyItem", { hasText: text });
const closed = (p = page) => p.waitForSelector(".historyList", { state: "detached" });

const KINDS = "-- 種類ごとの数\nSELECT KIND, COUNT(*) AS n FROM TBL_OBSERVATION WHERE IMAGE_TIME >= :始め GROUP BY KIND ORDER BY n DESC";
const EVENTS = "SELECT COUNT(*) AS events FROM TBL_EVENT";
const WRONG = "SELECT NOTHING_HERE FROM TBL_EVENT";
const SPARQL = "SELECT ?地域 ?名前 WHERE { ?地域 a 種類:地域 ; rdfs:label ?名前 } LIMIT 3";

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "mikage-history-"));
  port = await freePort();
  url = await start();
  browser = await chromium.launch({ args: ["--disable-web-security"] });
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await ready(page);
});
afterAll(async () => {
  await browser?.close();
  await stop();
  rmSync(tmp, { recursive: true, force: true });
});

describe("クエリの履歴", () => {
  it("実行した SQL・SPARQL が、値・行数・失敗の理由つきで新しい順に並ぶ", async () => {
    await open();
    expect(await page.textContent(".historyList")).toContain("実行した SQL・SPARQL をここに表示");
    await page.keyboard.press("Escape");
    await closed();
    // 値を入れていないうちは実行しない（履歴にも残らない）
    await run(KINDS);
    expect((await now()).error).toContain(":始め");
    await page.fill(".params input", "2000-01-01");
    await run(KINDS);
    await page.evaluate(() => { (window as unknown as Win).__analysis.sql.conditions.value = { TBL_EVENT: "OBJECTID > 0" }; });
    await run(EVENTS);
    await run(EVENTS);
    await page.evaluate(() => { (window as unknown as Win).__analysis.sql.conditions.value = {}; });
    await run(WRONG);
    expect((await now()).error).not.toBe("");
    await page.click("[aria-label='入力方法'] >> text=SPARQL");
    await run(SPARQL);
    expect((await now()).error).toBe("");

    await open();
    await count(4);
    const items = await list();
    expect(items[0]).toContain("SPARQL");
    expect(items[0]).toMatch(/3 行/);
    expect(items[1]).toContain("NOTHING_HERE");
    expect(items[1]).toContain("失敗:");
    expect(items[2]).toContain("2 回");
    expect(items[2]).toContain("条件 TBL_EVENT: OBJECTID > 0");
    expect(items[3]).toContain("種類ごとの数");
    expect(items[3]).toContain(":始め = 2000-01-01");
    await page.click(".historyList >> text=失敗を隠す");
    await count(3);
    await page.click(".historyList >> text=失敗を隠す");
    await page.fill(".historyList input[type=search]", "tbl_event count");
    await count(1);
    await page.fill(".historyList input[type=search]", "どこにもない");
    expect(await page.textContent(".historyList")).toContain("条件に合う履歴なし");
    await page.keyboard.press("Escape");
    await closed();
  });

  it("押すと入力欄へ（実行しない）。値と読み込み条件も実行したときのものに。書きかけは戻せる", async () => {
    await page.click("[aria-label='入力方法'] >> text=SQL");
    await page.fill(EDITOR, "SELECT '書きかけ'");
    await page.evaluate(() => { const s = (window as unknown as Win).__analysis.sql; s.values.value = {}; });
    const before = (await now()).rows;
    await open();
    await row("種類ごとの数").locator(".historyPick").click();
    await closed();
    let s = await now();
    expect(s.sql).toBe(KINDS);
    expect(s.values["始め"]).toBe("2000-01-01");
    expect(s.rows).toEqual(before);
    // 入力欄に戻る（そのまま直せる）。フォーカスが移るのは一覧が消えた次の間なので、移るまで待つ
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "SQL", null, { timeout: 5_000 });
    await open();
    await row("COUNT(*) AS events").locator(".historyPick").click();
    expect((await now()).conditions).toEqual({ TBL_EVENT: "OBJECTID > 0" });
    await open();
    await page.click(".historyDraft");
    await closed();
    s = await now();
    expect(s.sql).toBe("SELECT '書きかけ'");
    await page.evaluate(() => { (window as unknown as Win).__analysis.sql.conditions.value = {}; });
  });

  it("「実行」は呼び出してそのまま実行。検索の欄の Enter はいちばん上を入力欄へ", async () => {
    await open();
    await row("種類ごとの数").getByRole("button", { name: "実行" }).click();
    await closed();
    await page.waitForTimeout(50);
    await idle();
    const s = await now();
    expect(s.error).toBe("");
    expect(s.rows!.length).toBeGreaterThan(0);
    expect(s.rows![0]).toHaveLength(2);
    await open();
    await page.waitForFunction(() => document.querySelector(".historyList .historyItem")?.textContent?.includes("種類ごとの数"));
    expect((await list())[0]).toContain("2 回");
    await page.fill(".historyList input[type=search]", "sparql ?地域");
    await count(0);
    await page.fill(".historyList input[type=search]", "?地域");
    await count(1);
    await page.press(".historyList input[type=search]", "Enter");
    await closed();
    expect(await now()).toMatchObject({ mode: "sparql", sparql: SPARQL });
    await page.click("[aria-label='入力方法'] >> text=SQL");
  });

  it("入力欄の Alt+↑・↓ で前後の履歴へ、先まで戻ると書きかけの入力", async () => {
    await page.fill(EDITOR, "SELECT '途中'");
    const texts: string[] = [];
    for (const key of ["ArrowUp", "ArrowUp", "ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowDown"]) {
      await page.press(EDITOR, `Alt+${key}`);
      await page.waitForTimeout(80);
      texts.push((await now()).sql);
    }
    expect(texts).toEqual([KINDS, WRONG, EVENTS, EVENTS, WRONG, KINDS, "SELECT '途中'"]);
    await page.evaluate(() => { (window as unknown as Win).__analysis.sql.conditions.value = {}; });
  });

  it("固定は上に残り、すべて削除でも消えない", async () => {
    await open();
    await row("COUNT(*) AS events").hover();
    await row("COUNT(*) AS events").getByRole("button", { name: "固定" }).click();
    await page.waitForSelector(".historyList section[aria-label='固定']");
    expect((await list())[0]).toContain("COUNT(*) AS events");
    await row("NOTHING_HERE").hover();
    await row("NOTHING_HERE").getByRole("button", { name: "履歴から削除" }).click();
    await count(3);
    await page.click(".historyList >> text=すべて削除…");
    expect(await page.textContent("dialog.modal")).toContain("固定した 1 件は残る");
    await page.click("dialog.modal button:has-text('削除')");
    await page.waitForSelector("dialog.modal", { state: "detached" });
    await open();
    await count(1);
    expect((await list())[0]).toContain("COUNT(*) AS events");
    await page.keyboard.press("Escape");
    await closed();
  });

  it("QGIS を閉じている間に実行したものも、起動し直すと残る。開き直したページからも呼び出せる", async () => {
    await stop();
    // （表を読まない SQL は、MIKAGE がなくても動く）
    await run("SELECT 40 + 2 AS answer");
    expect((await now()).rows).toEqual([[42]]);
    await open();
    await page.waitForFunction(() => document.querySelector(".historyList")?.textContent?.includes("履歴の読み込みに失敗"));
    await count(2);
    await page.keyboard.press("Escape");
    await closed();
    await start();
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    // つなぎ直したら、そのとき実行したものとして MIKAGE に入る
    const saved = () => page.evaluate(async () => ((await (await fetch("mikage/history/list")).json()) as { items: { text: string; times: number }[] }).items.map((x) => [x.text, x.times]));
    await expect.poll(saved, { timeout: 30_000 }).toEqual([["SELECT 40 + 2 AS answer", 1], [EVENTS, 2]]);

    const again = await (await browser.newContext()).newPage();
    again.on("pageerror", (e) => errors.push(e.message));
    await again.goto(url);
    await ready(again);
    await again.press(EDITOR, "Alt+ArrowUp");
    await expect.poll(async () => (await now(again)).sql).toBe("SELECT 40 + 2 AS answer");
    await open(again);
    await count(2, again);
    expect(await again.textContent(".historyList")).toContain("この PC に新しい 300 件まで保存");
    // ブラウザには残さない
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain("SELECT");
    await again.context().close();
  });

  it("ファイルとして開いたときは、ページを閉じるまで", async () => {
    const alone = await browser.newPage();
    alone.on("pageerror", (e) => errors.push(e.message));
    await alone.goto(pathToFileURL(DIST).href);
    await alone.click("#viewSql");
    await run("SELECT 1 AS a", alone);
    await run("SELECT 2 AS b", alone);
    await open(alone);
    await count(2, alone);
    expect(await alone.textContent(".historyList")).toContain("ページを閉じると消去");
    await row("AS a", alone).locator(".historyPick").focus();
    await alone.keyboard.press("Enter");
    await closed(alone);
    expect((await now(alone)).sql).toBe("SELECT 1 AS a");
    await alone.close();
  });

  it("ページの誤りなし", () => { expect(errors).toEqual([]); });
});
