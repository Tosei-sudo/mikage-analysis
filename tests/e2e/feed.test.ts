// 新着画像（MIKAGE から #feed で開く）: カタログはページが読み（MIKAGE に検索の作りを聞いて、MIKAGE を通すか直接）、
// MIKAGE の窓口（QGIS_SKYWATCH の mikage/core/feed.py を MIKAGE なしで立てたもの）が条件を覚え、開く・表示を受け、
// 判読済みを模擬サーバーの判読済みの表に書く（画像の評価も読む）。
// カタログは模擬サーバー（scripts/mock_esri）の 6 枚（直近 6 日）。
// MIKAGE の「時刻の表示」は UTC で立てる（日時の後ろに UTC。日本時間はほかの画面のテスト）。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { inMenu, viewName } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
let browser: Browser;
let page: Page;
let server: ChildProcess;
let url = "";
let tmp = "";
const errors: string[] = [];
/** ページが直接サムネイルのサーバーに送った要求と、ArcGIS への読み取りでない要求（ないはず）。 */
const direct: string[] = [];
/** ページが MIKAGE に聞いた検索の作り（検索 1 回に 1 つ）。 */
const searches: string[] = [];
/** ページがカタログに聞いた問い（直接か MIKAGE を通して）。 */
const catalogAsks: string[] = [];

// サムネイルと背景地図を出す手元のサーバー（CORS の応答なし。MIKAGE が読む）
let pics: Server;
let picPort = 0;
const picAsked: string[] = [];
// 256 px 四方の灰色の PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAAAAAB5Gfe6AAABOElEQVR42u3QgQAAAAwEofdnO6iBrBBaz02AAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAioA1UPC/VEqV9mAAAAAElFTkSuQmCC", "base64");

/** 模擬サーバーの設定ファイルに、サムネイル（手元のサーバー）・写っている地物（共有の関心地域の表）・背景地図を足したもの。 */
function config(): string {
  tmp = mkdtempSync(join(tmpdir(), "mikage-analysis-feed-"));
  const out = join(tmp, "config.json");
  const code = `import json, sys
from mikage.core.config import load_jsonc
c = load_jsonc(open(sys.argv[1], encoding="utf-8-sig").read())
cat = c["imageCatalogs"][0]
rest = cat["url"].split("/Catalog/")[0]
cat["thumbnail"] = {"url": "http://127.0.0.1:${picPort}/ql/{id}.png", "width": 270, "height": 200}
cat["footprintLayers"] = [{"label": "地域", "url": rest + "/Alerts/FeatureServer/3", "fields": ["NAME", "NAME_EN", "KIND"], "format": "{NAME}（{NAME_EN}）",
                           "background": {"field": "KIND", "colors": {"港": "#e0f2fe", "施設": "#fde2e2"}}}]
c["baseMaps"] = [{"id": "local", "label": "手元のタイル", "url": "http://127.0.0.1:${picPort}/tiles/{z}/{x}/{y}.png", "attributions": "手元"}]
c["defaultBaseMap"] = "local"
json.dump(c, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)`;
  const r = spawnSync(PYTHON, ["-c", code, inject("config"), out], { cwd: DIR, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return out;
}

function start(): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", config(), "--feed-store", join(tmp, "feed.sqlite"), "--time-zone", "utc"],
    { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

type Win = { __analysis: { feed: Record<string, { value: unknown }> } };
const REST = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services`;

/** 模擬サーバーの判読済みの表（Work/3）の行。 */
async function doneRows(): Promise<Record<string, string | number | null>[]> {
  const r = await fetch(`${REST}/Work/FeatureServer/3/query?where=1%3D1&outFields=*&f=json`);
  return ((await r.json()) as { features: { attributes: Record<string, string | number | null> }[] }).features.map((f) => f.attributes);
}

/** 模擬サーバーの画像の評価（Work/2）に行を足す（MIKAGE の「評価…」の代わり。テストだけが書く）。 */
async function addReviews(rows: Record<string, string | number>[]): Promise<void> {
  const body = new URLSearchParams({ f: "json", adds: JSON.stringify(rows.map((attributes) => ({ attributes }))) });
  const r = await fetch(`${REST}/Work/FeatureServer/2/applyEdits`, { method: "POST", body });
  expect(r.ok).toBe(true);
}

const cardOf = (id: string) => page.locator("#feedView article.card", { has: page.locator(".id", { hasText: id }) });
const cardCount = () => page.locator("#feedView article.card").count();
const idle = () => page.waitForFunction(() => !(window as unknown as Win).__analysis.feed.busy.value, null, { timeout: 60_000 });

/** 開く（開いただけでは検索しない: 左に前の条件、まん中に案内）。 */
async function open(): Promise<void> {
  // 同じアドレスへの移動はページを読み直さないので、いったん離れる
  await page.goto("about:blank");
  await page.goto(url + "#feed");
  await page.waitForSelector("#feedView .emptyList.notYet", { timeout: 60_000 });
}

/** 「この条件で表示」で検索する。 */
async function show(): Promise<void> {
  await page.click("#feedView .feedSide button:has-text('この条件で表示')");
  await idle();
}

beforeAll(async () => {
  pics = createServer((req, res) => {
    picAsked.push(req.url ?? "");
    res.writeHead(200, { "Content-Type": "image/png" });
    res.end(PNG);
  });
  await new Promise<void>((ok) => pics.listen(0, "127.0.0.1", ok));
  picPort = (pics.address() as { port: number }).port;
  url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  // 背景地図のタイルを直接読もうとして CORS で断られたもの（そのあと MIKAGE を通す）はのぞく
  page.on("console", (m) => { if (m.type() === "error" && !/CORS policy|ERR_FAILED/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => {
    // サムネイルは MIKAGE を通す（背景地図のタイルは直接を試し、CORS がなければ MIKAGE を通す）。ArcGIS へは直接でも読み取りだけ
    if (r.url().includes(`:${picPort}/`) && !r.url().includes(`:${picPort}/tiles/`)) direct.push(r.url());
    const write = notARead(r);
    if (write) direct.push(write);
    if (r.url().includes("/mikage/feed/plan")) searches.push(r.url());
    const asked = r.url().endsWith("mikage/esri") ? (JSON.parse(r.postData() || "{}") as { url?: string }).url ?? "" : r.url();
    if (/\/Catalog\/FeatureServer\/\d+\/query$/.test(asked.split("?")[0])) catalogAsks.push(r.postData() ?? "");
  });
  await open();
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  pics?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe("新着画像", () => {
  it("#feed で新着画像の画面が開くが、検索は「この条件で表示」を押してから", async () => {
    expect(await inMenu(page, () => page.isVisible("#viewFeed"))).toBe(true);
    expect(await viewName(page)).toBe("新着画像");
    expect(await page.isVisible("#graphView")).toBe(false);
    await page.waitForTimeout(800);
    expect(searches).toEqual([]);
    expect(await cardCount()).toBe(0);
    expect(await page.textContent("#feedView .emptyList")).toContain("検索前。左の条件を確認して「この条件で表示」");
    expect(await page.textContent(".feedTop")).toContain("検索前");
    expect(await page.textContent(".feedBox:has(h3:text('更新'))")).toContain("「この条件で表示」のあと自動更新を開始");
    expect(await page.title()).toBe("新着画像 - MIKAGE");
    expect(await page.isDisabled("#feedView button:has-text('最新を取得')")).toBe(true);
    // まん中の案内のボタンでも検索
    await page.click("#feedView .emptyList button:has-text('この条件で表示')");
    await idle();
    expect(searches).toHaveLength(1);
    // カタログを読むのはページ（MIKAGE に聞くのは検索の作りと、見つけた画像の判読済み・評価・観測記録の数だけ）
    expect(catalogAsks.length).toBeGreaterThan(0);
    expect(catalogAsks[0]).toContain("orderByFields");
  });

  it("直近 7 日の画像が古いものから並ぶ（未判読の数はタブの題に）", async () => {
    expect(await cardCount()).toBe(6);
    const times = await page.locator("#feedView article.card .when").allTextContents();
    expect([...times].sort()).toEqual(times);
    // MIKAGE の「時刻の表示」（UTC）で、秒まで、後ろに UTC
    for (const t of times) expect(t).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC$/);
    expect(await page.title()).toBe("（6）新着画像 - MIKAGE");
    expect(await page.textContent(".feedTop")).toContain("6 件・未判読 6 件");
    expect(await page.inputValue("select[aria-label=撮像日時の指定方法]")).toBe("days");
    expect(await page.inputValue("input[aria-label=撮像日時の日数]")).toBe("7");
  });

  it("カード: サムネイル・画像ファイル・写っている地物（色つき）・観測記録の件数を MIKAGE からもらう", async () => {
    const card = page.locator("#feedView article.card").last();
    await card.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const c = [...document.querySelectorAll("#feedView article.card")].pop()!;
      const img = c.querySelector(".thumb img") as HTMLImageElement | null;
      return img && img.complete && img.naturalWidth > 0 && c.querySelector(".features .sect");
    }, null, { timeout: 30_000 });
    expect(picAsked.some((p) => /^\/ql\/\w+\.png$/.test(p))).toBe(true);
    const id = await card.locator(".id").textContent();
    expect(await card.locator(".files label").allTextContents()).toEqual([`${id}.tif`]);
    expect(await card.locator(".files [role=checkbox]").isChecked()).toBe(true);
    const features = await card.locator(".features").textContent();
    expect(features).toContain("横須賀本港（Yokosuka Main Port）");
    const colored = card.locator(".features li.colored", { hasText: "横須賀本港（Yokosuka Main Port）" });
    // 共有の関心地域（MIKAGE なしの試験の窓口も読む）: 分類の色、行に地域の鍵（画像の評価をこの鍵で付ける）
    expect(await card.locator(".features li[data-area=NA-000102]").textContent()).toBe("横須賀本港（軍港）");
    expect(await colored.evaluate((li) => getComputedStyle(li).backgroundColor)).toBe("rgb(253, 226, 226)");
    expect(await page.locator("#feedView .recs").count()).toBe(6);
    // サムネイルは MIKAGE を通す（ページはカードの鍵だけ送る）
    expect(await card.locator(".thumb img").getAttribute("src")).toMatch(/^mikage\/feed\/thumb\?key=id%3A/);
    expect(direct).toEqual([]);
  });

  it("判読済みは MIKAGE が判読済みの表に自分の名前で書く（開き直しても判読済み、取消で行を消す）", async () => {
    const first = page.locator("#feedView article.card").first();
    const id = (await first.locator(".id").textContent())!;
    await first.locator("button.markDone").click();
    await page.waitForFunction(() => document.title.startsWith("（5）"));
    expect(await first.locator(".doneBadge").textContent()).toMatch(/^判読済み \d{1,2}\/\d{1,2} \d\d:\d\d UTC$/);
    expect(await page.textContent(".feedTop")).toContain("6 件・未判読 5 件");
    // 表の行: 画像 ID・カタログ・センサー・撮像日時・判読者・日時
    const rows = await doneRows();
    expect(rows.map((r) => r.IMAGE_ID)).toEqual([id]);
    expect(rows[0].DONE_USER).toBeTruthy();
    expect(rows[0].CATALOG_NAME).toBeTruthy();
    expect(Number(rows[0].IMAGE_TIME)).toBeGreaterThan(0);
    expect(Math.abs(Number(rows[0].DONE_AT) - Date.now())).toBeLessThan(120_000);
    await open();
    await show();
    expect(await cardOf(id).getAttribute("class")).toMatch(/\bdone\b/);
    expect(await cardOf(id).getAttribute("class")).not.toMatch(/\bundone\b/);
    expect(await page.title()).toBe("（5）新着画像 - MIKAGE");
    // 取消: 表の自分の行を消す
    await cardOf(id).locator("button.undo").click();
    await page.waitForFunction(() => document.title.startsWith("（6）"));
    expect(await doneRows()).toEqual([]);
    await cardOf(id).locator("button.markDone").click();
    await page.waitForFunction(() => document.title.startsWith("（5）"));
  });

  it("条件を変えて表示し、名前を付けて保存すると、開き直しても同じ条件が左に入る", async () => {
    await page.fill("input[aria-label=撮像日時の日数]", "3");
    await show();
    expect(await cardCount()).toBe(3);
    await page.click("#feedView button:has-text('保存…')");
    await page.fill("input[aria-label=条件の名前]", "直近3日");
    await page.click(".feedBox form.inlineForm button[type=submit]");
    await page.waitForFunction(() => (document.querySelector("select[aria-label=保存した条件]") as HTMLSelectElement).value === "直近3日");
    await page.selectOption("select[aria-label=更新の間隔]", "10");
    await page.waitForTimeout(300);
    await open();
    expect(await page.inputValue("select[aria-label=保存した条件]")).toBe("直近3日");
    expect(await page.inputValue("input[aria-label=撮像日時の日数]")).toBe("3");
    expect(await page.inputValue("select[aria-label=更新の間隔]")).toBe("10");
    expect(await cardCount()).toBe(0);
    await show();
    expect(await cardCount()).toBe(3);
    // 保存はブラウザではなく MIKAGE（ページのブラウザには残さない）
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => /feed|直近/.test(k + localStorage.getItem(k))))).toEqual([]);
  });

  it("更新で入った画像はいちばん下に「新着」で入り、画面は動かず「↓ 新着」で移る", async () => {
    await page.locator("#feedView .cardScroll").evaluate((el) => { el.scrollTop = 0; });
    const r = spawnSync(PYTHON, [join(DIR, "scripts", "mock_esri", "mock_esri.py"), "new-image", "--data", dirname(inject("config")), "--port", String(MOCK_PORT)], { cwd: DIR, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    const id = r.stdout.match(/新着画像を登録: (\S+)/)![1];
    await page.click("#feedView button:has-text('最新を取得')");
    await idle();
    expect(await cardCount()).toBe(4);
    const last = page.locator("#feedView article.card").last();
    expect(await last.locator(".id").textContent()).toBe(id);
    expect(await last.locator(".new").textContent()).toMatch(/^新着 \d\d:\d\d UTC$/);
    expect(await page.locator("#feedView .cardScroll").evaluate((el) => el.scrollTop)).toBe(0);
    const below = page.locator("button.newBelow");
    expect(await below.textContent()).toBe("新着 1 件");
    await below.click();
    await page.waitForSelector("button.newBelow", { state: "detached", timeout: 10_000 });
    expect(await page.textContent(".feedBox:has(h3:text('更新'))")).toMatch(/前の更新 \d\d:\d\d UTC・次 \d\d:\d\d UTC/);
  });

  it("MIKAGE で開く・MIKAGE の地図に表示（MIKAGE が受ける。開いても判読済みにしない）", async () => {
    const card = page.locator("#feedView article.card.undone").first();
    const id = await card.locator(".id").textContent();
    await card.locator("button", { hasText: "MIKAGE で開く" }).click();
    await page.waitForFunction((i) => document.getElementById("status")!.textContent!.includes(`${i}: 開いた（MIKAGE なしの試験）`), id);
    const same = page.locator("#feedView article.card", { has: page.locator(".id", { hasText: id! }) });
    expect(await same.getAttribute("class")).toMatch(/\bundone\b/);
    await same.locator("button", { hasText: "MIKAGE の地図に表示" }).click();
    await page.waitForFunction((i) => document.getElementById("status")!.textContent!.includes(`${i}: 地図に表示した`), id);
    // 画像ファイルのチェックを全部外すと開かない
    await same.locator(".files [role=checkbox]").uncheck();
    await same.locator("button", { hasText: "MIKAGE で開く" }).click();
    await page.waitForFunction(() => document.getElementById("status")!.textContent!.includes("開く画像ファイルにチェックなし"));
  });

  it("向き・投影法: MIKAGE の設定を出し、ここで変えると MIKAGE の設定が変わり、MIKAGE で変えるとページが前に出たときに合わせる", async () => {
    const view = () => page.evaluate(async () => (await fetch("mikage/feed/view")).json());
    const way = page.locator("#feedView .mapWay select");
    const crs = page.locator("#feedView .feedTop label:has-text('投影法を画像に合わせる') [role=checkbox]");
    expect(await way.locator("option").allTextContents()).toEqual(["北が上", "撮像方向が上（衛星が下）", "衛星が上（撮像方向が下）", "進行方向が上（SAR）"]);
    expect([await way.inputValue(), await crs.isChecked()]).toEqual(["north", false]);
    await way.selectOption({ label: "撮像方向が上（衛星が下）" });
    await expect.poll(async () => (await view()).orientation).toBe("look");
    await crs.check();
    await expect.poll(view).toMatchObject({ orientation: "look", matchCrs: true });
    // 開き直しても MIKAGE の設定のまま（ブラウザには残さない）。MIKAGE で変えたら、ページが前に出たときに合わせる
    await page.evaluate(() => fetch("mikage/feed/view", { method: "POST", body: JSON.stringify({ orientation: "satellite", matchCrs: false }), headers: { "Content-Type": "application/json" } }));
    expect(await way.inputValue()).toBe("look");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(async () => [await way.inputValue(), await crs.isChecked()]).toEqual(["satellite", false]);
    await way.selectOption("north");
    await expect.poll(async () => (await view()).orientation).toBe("north");
  });

  it("絞り込み: 未判読のみ・写っている地物の名前", async () => {
    await page.check("label:has-text('未判読のみ') [role=checkbox]");
    const undone = await page.locator("#feedView article.card.undone").count();
    expect(undone).toBeGreaterThan(0);
    expect(await cardCount()).toBe(undone);
    // 判読済みにしたカードは切り替えるまで残る
    const before = await page.title();
    await page.locator("#feedView article.card").first().locator("button.markDone").click();
    await page.waitForFunction((t) => document.title !== t, before);
    expect(await cardCount()).toBe(undone);
    await page.uncheck("label:has-text('未判読のみ') [role=checkbox]");
    await page.fill("input[aria-label=写っている地物の名前]", "どこにもない港");
    await page.waitForSelector(".emptyList:has-text('絞り込みに合う画像なし')", { timeout: 30_000 });
    await page.fill("input[aria-label=写っている地物の名前]", "横須賀本港");
    await page.waitForFunction(() => document.querySelectorAll("#feedView article.card").length === 4, null, { timeout: 30_000 });
    await page.fill("input[aria-label=写っている地物の名前]", "");
  });

  it("範囲を右の地図にすると、その範囲で探し、地図に破線で出す", async () => {
    await page.selectOption("select[aria-label=範囲]", "map");
    await page.click("#feedView button:has-text('この条件で表示')");
    await idle();
    const shown = await page.evaluate(() => (window as unknown as Win).__analysis.feed.shown.value as { area: { kind: string; box?: number[] } });
    expect(shown.area.kind).toBe("map");
    expect(shown.area.box).toHaveLength(4);
    expect(await page.inputValue("select[aria-label=保存した条件]")).toBe("");
    expect(await page.evaluate(() => ((window as unknown as Win).__analysis.feed.area.value as { rings: unknown[] } | null)?.rings.length)).toBe(1);
    expect(await cardCount()).toBe(4);
  });

  it("範囲: 描いた範囲を MIKAGE の保存した範囲に保存し、選んで探す", async () => {
    await page.selectOption("select[aria-label=範囲]", "drawn");
    await page.click("#feedView button:has-text('範囲を描く')");
    const map = (await page.locator("#feedView .feedMap").boundingBox())!;
    const at = (fx: number, fy: number) => [map.x + map.width * fx, map.y + map.height * fy] as const;
    for (const [fx, fy] of [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8]]) {
      await page.mouse.click(...at(fx, fy));
      await page.waitForTimeout(150);
    }
    await page.mouse.dblclick(...at(0.2, 0.8));
    await page.waitForSelector("#feedView .drawRow .note:has-text('描いた範囲（4 点）')");
    await page.click("#feedView .drawRow button:has-text('保存…')");
    expect(await page.inputValue("input[aria-label=範囲の名前]")).toMatch(/^範囲 \d{4}-\d\d-\d\d \d\d:\d\d UTC$/);
    await page.fill("input[aria-label=範囲の名前]", "港の北");
    await page.click("#feedView .drawRow form.inlineForm button[type=submit]");
    await page.waitForFunction(() => document.getElementById("status")!.textContent!.includes("範囲「港の北」を保存した範囲に保存"));
    await page.selectOption("select[aria-label=範囲]", "saved");
    expect(await page.locator("select[aria-label=保存した範囲] option").allTextContents()).toEqual(["港の北"]);
    await page.click("#feedView button:has-text('この条件で表示')");
    await idle();
    expect(await page.textContent(".feedTop .cond")).toContain("保存した範囲「港の北」");
    expect(await page.evaluate(() => ((window as unknown as Win).__analysis.feed.area.value as { rings: number[][][] }).rings[0].length)).toBe(5);
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.feed.error.value)).toBe("");
  });

  it("範囲: 共有の関心地域・関心地域・地点・管理番号リストは MIKAGE が読み、使えない管理番号を知らせる", async () => {
    await page.selectOption("select[aria-label=範囲]", "region");
    expect(await page.locator("select[aria-label=共有の関心地域] option").allTextContents()).toContain("横須賀港（港湾）");
    await page.selectOption("select[aria-label=共有の関心地域]", { label: "横須賀港（港湾）" });
    await page.click("#feedView button:has-text('この条件で表示')");
    await idle();
    expect(await page.textContent(".feedTop .cond")).toContain("共有の関心地域「横須賀港」");
    expect(await cardCount()).toBe(4);
    // 個人の関心地域・地点（設定ファイルの呼び方）: 地点はその点が写っている画像。地図には点で
    await page.selectOption("select[aria-label=範囲]", { label: "関心地域・地点" });
    expect(await page.locator("select[aria-label=関心地域・地点] option").allTextContents()).toEqual(["サンプルの岸壁（地点）"]);
    await page.click("#feedView button:has-text('この条件で表示')");
    await idle();
    expect(await page.evaluate(() => ((window as unknown as Win).__analysis.feed.area.value as { points: number[][] }).points.length)).toBe(1);
    // 管理番号リスト: 見つからない管理番号は状況の欄に
    await page.selectOption("select[aria-label=範囲]", "list");
    await page.selectOption("select[aria-label=管理番号リスト]", { label: "自分の確認用（2 件）" });
    await page.click("#feedView button:has-text('この条件で表示')");
    await idle();
    expect(await page.textContent("#feedView")).toContain("管理番号リスト「自分の確認用」で範囲に入れていない管理番号（見つからない: NA-999999）");
    // MIKAGE なし（QGIS なし）ではレイヤーは選べない
    expect(await page.locator("select[aria-label=範囲] option").allTextContents()).toEqual([
      "右の地図の範囲", "描いた範囲", "保存した範囲", "共有の関心地域", "関心地域・地点", "管理番号リスト", "指定なし（全域）"]);
    await page.selectOption("select[aria-label=範囲]", "none");
    await page.click("#feedView button:has-text('この条件で表示')");
    await idle();
  });

  it("撮像日時の「日時」: カレンダーの日付と時刻（空なら終日）。始めは今の n 日前、打ちかけは知らせる", async () => {
    await page.fill("input[aria-label=撮像日時の日数]", "3");
    await show();
    const recent = await cardCount();
    await page.selectOption("select[aria-label=撮像日時の指定方法]", "dates");
    // 始めは今の 3 日前（MIKAGE の「時刻の表示」= UTC）、終わりは空（最新まで）
    const day = await page.inputValue("input[aria-label=撮像日時の始めの日付]");
    const time = await page.inputValue("input[aria-label=撮像日時の始めの時刻]");
    expect(Math.abs(Date.parse(`${day}T${time}:00Z`) - (Date.now() - 3 * 86_400_000))).toBeLessThan(120_000);
    expect(await page.inputValue("input[aria-label=撮像日時の終わりの日付]")).toBe("");
    expect(await page.inputValue("input[aria-label=撮像日時の終わりの時刻]")).toBe("");
    expect(await page.textContent("#feedView .period")).toContain("時刻なしは終日・終わりなしは最新まで（UTC）");
    // 始めと終わりは別の行で、日付の欄は広い
    const [a, b] = await Promise.all(["始め", "終わり"].map((x) => page.locator(`input[aria-label=撮像日時の${x}の日付]`).boundingBox()));
    expect(b!.y).toBeGreaterThan(a!.y + a!.height - 1);
    expect(a!.width).toBeGreaterThanOrEqual(120);
    await show();
    expect(await cardCount()).toBe(recent);
    expect(await page.textContent(".feedTop .cond")).toContain(`撮像 ${day} ${time}〜…`);
    // 時刻を消すと日付だけ（その日の 0:00 から）
    await page.fill("input[aria-label=撮像日時の始めの日付]", "2000-01-01");
    await page.fill("input[aria-label=撮像日時の始めの時刻]", "");
    await show();
    expect(await page.textContent(".feedTop .cond")).toContain("撮像 2000-01-01〜…");
    expect(await cardCount()).toBe(7);
    // 終わりに日付と時刻
    await page.fill("input[aria-label=撮像日時の終わりの日付]", "2000-01-02");
    await page.fill("input[aria-label=撮像日時の終わりの時刻]", "10:30");
    expect(await page.evaluate(() => ((window as unknown as Win).__analysis.feed.form.value as { acquired: unknown }).acquired))
      .toEqual({ kind: "dates", from: "2000-01-01", to: "2000-01-02 10:30" });
    await show();
    expect(await cardCount()).toBe(0);
    // 打ちかけの日付は検索せずに知らせ、×で空に
    await page.click("button[aria-label=撮像日時の終わりを消去]");
    await page.click("input[aria-label=撮像日時の終わりの日付]");
    await page.keyboard.type("12");
    const before = searches.length;
    await page.click("#feedView .feedSide button:has-text('この条件で表示')");
    await page.waitForFunction(() => document.getElementById("status")!.textContent!.includes("撮像日時の終わりの日付が入力途中。最後まで入力か消去"));
    expect(searches.length).toBe(before);
    await page.click("button[aria-label=撮像日時の終わりを消去]");
    expect(await page.locator("input[aria-label=撮像日時の終わりの日付]").evaluate((el) => (el as HTMLInputElement).validity.badInput)).toBe(false);
    await show();
    expect(await cardCount()).toBe(7);
    await page.selectOption("select[aria-label=撮像日時の指定方法]", "days");
  });

  it("「条件をクリア」: 角度なども消し、残る「直近 7 日」を出す。次に変えるか表示したら消える", async () => {
    const side = page.locator("#feedView .feedSide");
    const form = () => page.evaluate(() => (window as unknown as Win).__analysis.feed.form.value as Record<string, unknown>);
    const left = side.getByText(/^残る条件: .+ 直近 7 日（すべての期間は「指定なし」）。「この条件で表示」で反映$/);
    await side.getByLabel(/角度?の上限$/).first().fill("30");
    expect((await form()).maxAngle).toBe(30);
    expect(await left.count()).toBe(0);
    await side.getByRole("button", { name: "条件をクリア" }).click();
    await left.waitFor();
    expect((await form()).maxAngle).toBeUndefined();
    expect((await form()).acquired).toEqual({ kind: "days", days: 7 });
    await show();
    expect(await left.count()).toBe(0);
  });

  it("おかしい条件は保存しない", async () => {
    await page.fill("input[aria-label=撮像日時の日数]", "0");
    await page.click("#feedView button:has-text('保存…')");
    await page.fill("input[aria-label=条件の名前]", "0 日");
    await page.click(".feedBox form.inlineForm button[type=submit]");
    await page.waitForFunction(() => document.getElementById("status")!.textContent!.includes("撮像日時の日数は 1 以上で入力"));
    expect(await page.locator("select[aria-label=保存した条件] option").allTextContents()).not.toContain("0 日");
    await page.click(".feedBox form.inlineForm button:has-text('取消')");
  });

  it("保存した条件の名前の変更と削除", async () => {
    await page.selectOption("select[aria-label=保存した条件]", "直近3日");
    await idle();
    // 名前は MIKAGE が整える（続いた空白など）: 選んだままになる
    await page.click("button[aria-label=保存した条件の操作]");
    await page.click("[role=menuitem]:has-text('名前の変更…')");
    await page.fill("input[aria-label=条件の名前]", ` 直近　 3日${"あ".repeat(120)}`);
    await page.click(".feedBox form.inlineForm button[type=submit]");
    await page.waitForFunction(() => (document.querySelector("select[aria-label=保存した条件]") as HTMLSelectElement).value.startsWith("直近　 3日ああ"));
    await page.click("button[aria-label=保存した条件の操作]");
    await page.click("[role=menuitem]:has-text('名前の変更…')");
    await page.fill("input[aria-label=条件の名前]", "直近3日（横須賀）");
    await page.click(".feedBox form.inlineForm button[type=submit]");
    await page.waitForFunction(() => (document.querySelector("select[aria-label=保存した条件]") as HTMLSelectElement).value === "直近3日（横須賀）");
    await page.click("button[aria-label=保存した条件の操作]");
    await page.click("[role=menuitem]:has-text('削除…')");
    await page.click(".feedBox .inlineForm button.danger");
    await page.waitForFunction(() => (document.querySelector("select[aria-label=保存した条件]") as HTMLSelectElement).value === "");
    expect(await page.locator("select[aria-label=保存した条件] option").allTextContents()).toEqual(["（保存した条件なし）"]);
  });

  it("画像の評価: カードの頭に画像カタログの「評価」と同じ文字、共有の関心地域の行にその地域の評価（更新で読み直す）", async () => {
    await page.selectOption("select[aria-label=範囲]", "none");
    await page.fill("input[aria-label=撮像日時の日数]", "7");
    await show();
    // 横須賀本港（共有の関心地域、NA-000102）の写っている画像
    await page.fill("input[aria-label=写っている地物の名前]", "横須賀本港");
    const port = page.locator("#feedView article.card:has(.features li[data-area=NA-000102])").first();
    await port.waitFor({ timeout: 30_000 });
    const id = (await port.locator(".id").textContent())!;
    await page.fill("input[aria-label=写っている地物の名前]", "");
    expect(await cardOf(id).locator(".review").count()).toBe(0);
    await addReviews([
      { REVIEW_ID: "R-E2E-1", IMAGE_ID: id, NAMED_AREA_ID: "NA-000102", NAMED_AREA_NAME: "横須賀本港", RATING: "不可", VISIBLE_PCT: 20, REASONS: "雲" },
      { REVIEW_ID: "R-E2E-2", IMAGE_ID: id, NAMED_AREA_ID: "NA-999998", NAMED_AREA_NAME: "沖", RATING: "可" },
    ]);
    await page.click("#feedView button:has-text('最新を取得')");
    await idle();
    const card = cardOf(id);
    expect(await card.locator(".review").textContent()).toBe("評価 一部（不可 1/2）");
    expect(await card.locator(".review").getAttribute("class")).toContain("text-warning");
    expect(await card.locator(".review").getAttribute("title")).toContain("横須賀本港: 不可（可視率 20%・雲）");
    await card.scrollIntoViewIfNeeded();
    const line = card.locator(".features li[data-area=NA-000102] .rating").first();
    await line.waitFor({ timeout: 30_000 });
    expect(await line.textContent()).toBe("不可（可視率 20%・雲）");
    expect(await line.getAttribute("class")).toContain("text-destructive");
  });

  it("表示中をすべて判読済み（確かめてから）と判読の履歴（日ごとの件数・カードへ）", async () => {
    const undone = await page.locator("#feedView article.card.undone").count();
    expect(undone).toBeGreaterThan(0);
    await page.click("#feedView button.doneAll");
    expect(await page.textContent("#feedView .doneAllAsk")).toContain(`表示中の未判読 ${undone} 件を判読済みに`);
    await page.click("#feedView .doneAllAsk button:has-text('判読済みにする')");
    await page.waitForFunction(() => !document.querySelector("#feedView article.card.undone"));
    expect(await page.title()).toBe("新着画像 - MIKAGE");
    expect(await page.isDisabled("#feedView button.doneAll")).toBe(true);
    const rows = await doneRows();
    await page.click("#feedView button.historyButton");
    await page.waitForSelector(".historyDialog .historyDay");
    expect(await page.textContent(".historyDialog .total")).toBe(`${rows.length} 件`);
    // どれも今日（MIKAGE の「時刻の表示」= UTC の日）
    expect(await page.locator(".historyDialog .historyDay").count()).toBe(1);
    expect(await page.textContent(".historyDialog .historyDay h4")).toBe(`${new Date().toISOString().slice(0, 10)}${rows.length} 件`);
    // 一覧にある画像はカードへ
    const id = String(rows[0].IMAGE_ID);
    await page.locator(".historyDialog button", { hasText: id }).first().click();
    await page.waitForSelector(".historyDialog", { state: "detached" });
    await page.waitForFunction((i) => document.querySelector("#feedView article.card.current .id")?.textContent === i, id);
  });

  it("背景地図はタイルのサーバーに CORS がないので MIKAGE を通し、ページのエラーはない", async () => {
    await page.waitForFunction(() => performance.getEntriesByType("resource").some((e) => e.name.includes("mikage/base?u=")), null, { timeout: 30_000 });
    expect(picAsked.some((p) => p.startsWith("/tiles/"))).toBe(true);
    expect(direct).toEqual([]);
    expect(errors).toEqual([]);
  });
});
