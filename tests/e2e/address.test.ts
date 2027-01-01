// アドレスの画面で開く（2026-12-28、tsudo「URL指定しても最初の画面に行くので治してほしい」）:
// 基礎情報を読み終える前でも、MIKAGE が設定ファイルを読む前に開いても、もう開いているページでも、アドレスの画面が出る。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { type ViewId, toView, viewName } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const ID = "DB-ADDRESS1";
/** アドレスと、出る画面。 */
const PLACES: [string, string][] = [
  ["#sql", "SQL・地図"], ["#feed", "新着画像"], ["#outline", "外形の入力"], ["#logs", "ログ分析"], ["#tickets", "チケット"], ["#knowledge", "ナレッジ"], ["#knowledge/KN-SAMPLE01", "ナレッジ"], ["#data-manage/changes", "データ管理"], ["#tickets/TP-FEEDBACK/board", "チケット"],
  ["#dashboard", "ダッシュボード"], [`#dashboard/${ID}`, "ダッシュボード"], [`dashboard/${ID}`, "ダッシュボード"],
];
let browser: Browser;
let server: ChildProcess;
let url = "";
let id = "";
const errors: string[] = [];

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown } & ((...a: unknown[]) => unknown)> } };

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

const hash = (page: Page) => page.evaluate(() => decodeURIComponent(location.hash));
const go = (page: Page, to: string) => page.evaluate((h) => { location.hash = h; }, to);
const ready = (page: Page) => page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
const board = (page: Page) => page.evaluate(() => {
  const d = (window as unknown as Win).__analysis.dash;
  return { id: (d.item.value as { id: string } | null)?.id ?? "", kind: (d.values.value as Record<string, string>)["種類"] };
});
/** 新しいページで開く（before: 開く前の仕込み）。 */
async function open(at: string, before: (c: BrowserContext) => Promise<unknown> = async () => {}): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await before(context);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url + at.replaceAll(ID, id));
  return page;
}

beforeAll(async () => {
  url = await start();
  browser = await chromium.launch();
  const page = await open("");
  await ready(page);
  id = await page.evaluate(async (newId) => {
    const d = (window as unknown as Win).__analysis.dash;
    const panel = { ...(d.blankPanel("number") as object), id: "n", title: "件数", text: "SELECT COUNT(*) AS n FROM TBL_OBSERVATION WHERE (:種類 = '' OR KIND = :種類)", x: 0, y: 0, w: 4, h: 4 };
    const layout = { format: "mikage-dashboard", version: 1, refresh: 0, height: "scroll", params: [{ name: "種類", value: "" }], data: [], links: [], panels: [panel] };
    const res = await fetch("mikage/dashboards/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ newId, title: "アドレスの試し", description: "", shared: true, role: "viewer", members: [], layout }) });
    return ((await res.json()) as { item: { id: string } }).item.id;
  }, ID);
  await page.context().close();
}, 120_000);

afterAll(async () => {
  const page = await open("").catch(() => null);
  await page?.evaluate(async (gone) => {
    await fetch("mikage/dashboards/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: gone, revision: 1 }) });
  }, id).catch(() => {});
  await browser?.close();
  server?.kill();
});

describe("アドレスの画面で開く", () => {
  it("基礎情報を読み終えるのを待たない", async () => {
    await Promise.all(PLACES.map(async ([at, name]) => {
      // 表の行の答えを、ずっと返さない
      const page = await open(at, (c) => c.route(/\/FeatureServer\/\d+\/query/, () => {}));
      await expect.poll(() => viewName(page), { message: at, timeout: 40_000 }).toContain(name);
      if (at.includes(ID)) await expect.poll(async () => (await board(page)).id, { timeout: 40_000 }).toBe(id);
      await page.context().close();
    }));
  });

  it("MIKAGE が設定ファイルを読む前に開いても、つながったら出る。待つ間もアドレスは残る", async () => {
    await Promise.all(PLACES.map(async ([at, name]) => {
      let yes = false;
      const page = await open(at, (c) => c.route("**/mikage/config", async (r) => {
        if (yes) return r.continue();
        // （MIKAGE は、ページ自身の要求にだけ答える）
        const v = await (await r.fetch({ headers: { ...r.request().headers(), "sec-fetch-site": "same-origin" } })).json();
        await r.fulfill({ json: { ...v, config: null, tickets: false, logs: false, problem: "設定ファイルが未取得" } });
      }));
      await page.getByText("設定ファイルなし").first().waitFor({ state: "attached", timeout: 40_000 });
      expect(await hash(page)).toBe(at.replaceAll(ID, id).replace(/^dashboard/, "#dashboard"));
      yes = true;
      await expect.poll(() => viewName(page), { message: at, timeout: 40_000 }).toContain(name);
      if (at.includes(ID)) await expect.poll(async () => (await board(page)).id, { timeout: 40_000 }).toBe(id);
      await page.context().close();
    }));
  });

  it("もう開いているページのアドレスを変えても、その画面に。同じダッシュボードは値を入れ直す", async () => {
    const page = await open("");
    await ready(page);
    for (const [at, name] of PLACES.filter(([x]) => x.startsWith("#") && !x.includes(ID))) {
      await go(page, at);
      await expect.poll(() => viewName(page), { message: at }).toContain(name);
    }
    await go(page, `#dashboard/${id}`);
    await expect.poll(() => board(page)).toEqual({ id, kind: "" });
    await go(page, `#dashboard/${id}?種類=船`);
    await expect.poll(() => board(page)).toEqual({ id, kind: "船" });
    await go(page, `#dashboard/${id}`);
    await expect.poll(() => board(page)).toEqual({ id, kind: "" });
    await page.context().close();
  });

  it("メニューで移ってもアドレスはその画面のもので、再読み込みで同じ画面に", async () => {
    const page = await open("#feed");
    await ready(page);
    for (const [key, at, name] of [["#viewDashboard", "#dashboard", "ダッシュボード"], ["#viewSql", "#sql", "SQL・地図"], ["#viewTickets", "#tickets", "チケット"]] as [ViewId, string, string][]) {
      await toView(page, key);
      await expect.poll(() => hash(page)).toBe(at);
      await page.reload();
      await expect.poll(() => viewName(page), { message: at }).toContain(name);
    }
    await toView(page, "#viewGraph");
    expect(await hash(page)).toBe("");
    await page.context().close();
  });

  it("☰ メニューは使える画面だけを、判読・分析・管理に分けて。読んでいる間に開いても閉じない", async () => {
    let answer = () => {};
    const wait = new Promise<void>((ok) => { answer = ok; });
    const page = await open("", (c) => c.route(/\/FeatureServer\/\d+\/query/, async (r) => { await wait; await r.continue(); }));
    await ready(page);
    await page.click("#mainMenu");
    const groups = () => page.locator("#views [role=group]").evaluateAll((list) => list.map((g) => [g.getAttribute("aria-label"), ...[...g.querySelectorAll("[role=menuitem] b")].map((b) => b.textContent)]));
    // 設定ファイルに spatialEtl はないので、空間 ETL は出ない
    await expect.poll(groups).toEqual([["判読", "新着画像", "外形の入力", "ナレッジ"], ["分析", "ダッシュボード", "SQL・地図", "ネットワーク図"], ["管理", "チケット", "データ管理", "ログ分析"]]);
    // 読み終えると検索の欄に移る
    answer();
    await page.locator("#status", { hasText: /基礎情報 \d+ 件を取得/ }).waitFor({ timeout: 60_000 });
    expect(await page.isVisible("#views")).toBe(true);
    // キーでも選べる
    await page.locator("#viewDashboard").focus();
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("viewSql");
    await page.keyboard.press("Enter");
    await expect.poll(() => viewName(page)).toBe("SQL・地図");
    expect(await page.locator("#views").count()).toBe(0);
    await page.context().close();
  });

  it("使えない画面のアドレスは、理由を出す", async () => {
    const page = await open("#etl");
    await page.locator("#status", { hasText: "アドレスの画面「空間 ETL」は使用不可: MIKAGE の設定ファイルに spatialEtl なし" }).waitFor({ timeout: 40_000 });
    expect(await viewName(page)).toContain("ネットワーク図");
    await page.context().close();
  });

  it("ページの誤りなし", () => { expect(errors).toEqual([]); });
});
