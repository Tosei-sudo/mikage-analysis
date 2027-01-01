// QGIS は動いたままで、MIKAGE の窓口への頼みだけが届かないとき（2027-01-01、tsudo「MIKAGEに接続できないとなるときがある。雲と画像が見れない」）:
// PC のネットワークが切り替わると（VPN・Wi-Fi）、Chrome・Edge は順番を待っている 127.0.0.1 への要求も取り消す。一瞬の途切れは画面に出さず、
// 続いた途切れも、つながったら雲・画像・表が自分で読み直す（選んだ画像・時刻・補正はそのまま）。起動待ちは出さない。
// 途切れは page.route で起こす。雲と画像の窓口の答えはここで作る（MIKAGE の Python に GDAL がなくても動く）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const GONE = "MIKAGE に接続不可";
const HOUR = 3600_000;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
/** 画像カタログの 2 枚。 */
let [A, B] = ["", ""];
/** 届いた頼み・監査ログに残したもの。 */
const asked: string[] = [];
const told: { action: string; name?: string; message?: string }[] = [];
/** 届かない窓口（null はすべて届く）と、残りの回数。 */
let down: RegExp | null = null;
let drops = Infinity;
const cut = (what: RegExp, times = Infinity) => { down = what; drops = times; };
const mend = () => { down = null; };

type Win = { __analysis: { S: { cfg: { raw: Record<string, unknown> } | null }; mikage: { direct: boolean }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
const panel = (id: string) => (id === "i" ? page.locator("section[data-kind=view]").filter({ has: page.locator("[data-part=image_view]") }) : page.locator(`section[data-panel=${id}]`));
const says = (id: string) => panel(id).innerText();
const count = (what: string) => asked.filter((x) => x.startsWith(what)).length;

const json = (route: Route, v: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(v) });
/** 雲と画像の窓口の答え。 */
function answer(route: Route, path: string): Promise<void> {
  const at = Math.floor(Date.now() / HOUR) * HOUR;
  if (path === "state") return json(route, { problem: "", parts: { image_view: { label: "画像を見る", ok: true, why: "", presets: [], complex: "" } } });
  if (path === "cloud_map/info") return json(route, { label: "試しの予報", file: "x.tif", version: "1", issued: null, times: [0, 1, 2, 3].map((k) => at + k * HOUR), west: 120, north: 50, dx: 5, dy: -5, width: 6, height: 6 });
  if (path === "cloud_map/frame") return route.fulfill({ status: 200, contentType: "application/octet-stream", body: Buffer.alloc(36, 50) });
  if (path === "image_view/layers") return json(route, { layers: [], why: "" });
  if (path === "image_view/open") {
    const { image } = route.request().postDataJSON() as { image: string };
    return json(route, {
      handle: `h-${image}`, name: `${image}.tif`, image, catalog: "", files: [`${image}.tif`], file: 0, bands: ["B1", "B2", "B3"], types: ["Byte", "Byte", "Byte"], eight: true, complex: "",
      placed: "geotransform", size: [512, 512], footprint: [[139.7, 35.3], [139.8, 35.3], [139.8, 35.2], [139.7, 35.2], [139.7, 35.3]], box: [139.7, 35.2, 139.8, 35.3], resolution: 12,
      time: at, sun: null, look: { bands: [0, 1, 2], ops: null, noData: [], from: "" }, note: "", record: image,
    });
  }
  if (path === "image_view/look") return json(route, { look: `look-${asked.length}`, black: [0, 0, 0], white: [255, 255, 255], dra: false, eight: true });
  if (path === "image_view/tile") return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
  return route.continue();
}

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
const targets = () => panel("i").locator("select[aria-label=対象の画像]");
const choose = (id: string) => targets().selectOption(id);
const shown = (id: string) => expect.poll(() => panel("i").locator(".imageInfo").innerText().catch(() => ""), { timeout: 15_000 }).toContain(`${id}.tif`);

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/mikage/**", (route) => {
    const path = route.request().url().split("/mikage/")[1];
    if (down?.test(path) && drops-- > 0) return route.abort("connectionreset");
    asked.push(path);
    if (path === "audit") told.push(...(route.request().postDataJSON() as { events: typeof told }).events);
    return path.startsWith("view/") ? answer(route, path.slice(5).split("?")[0]) : route.continue();
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.waitForSelector("#dashNew", { timeout: 30_000 });
  await page.evaluate(() => {
    const { S, dash, mikage } = (window as unknown as Win).__analysis;
    // 表も MIKAGE を通して読む（直接読むサーバーは、MIKAGE との途切れに関係しない）
    mikage.direct = false;
    S.cfg!.raw.cloudForecast = { file: "x.tif", label: "試しの予報" };
    const blank = (kind: string) => dash.blankPanel(kind) as unknown as object;
    dash.create([
      { ...blank("map"), id: "m", title: "地図", x: 0, y: 0, w: 4, h: 5 },
      { ...blank("view"), id: "c", title: "雲", view: { part: "cloud_map" }, clock: false, x: 4, y: 0, w: 4, h: 5 },
    ], [], [], { title: "途切れの試し" });
    dash.runAll();
  });
  await page.click("#dashAddPanel");
  await page.click("#addView-image_view");
  // DRA なし（地図を動かすと補正を頼み直すので、タイルだけの途切れを見分けられない）
  await page.evaluate(() => {
    const { dash } = (window as unknown as Win).__analysis;
    const p = (dash.layout.peek() as { panels: { view?: { part: string } }[] }).panels.find((x) => x.view?.part === "image_view")!;
    dash.putPanel({ ...p, view: { part: "image_view", opts: { dra: false } } });
  });
  await targets().locator("option").nth(2).waitFor({ state: "attached", timeout: 60_000 });
  [A, B] = (await targets().locator("option").evaluateAll((x) => x.map((o) => (o as HTMLOptionElement).value))).slice(1);
}, 120_000);
afterAll(async () => {
  await page?.screenshot({ path: "/tmp/rep/reach.png" }).catch(() => {});
  await browser?.close();
  server?.kill();
});

describe("QGIS は動いたままの、通信の途切れ", () => {
  it("（はじめの様子）雲と画像が出る", async () => {
    await choose(A);
    await shown(A);
    await expect.poll(() => panel("c").locator(".cloudTime").getAttribute("data-drawn"), { timeout: 20_000 }).toBe("1");
  });

  it("一瞬の途切れは、聞き直して画面に出さない", async () => {
    cut(/^view\/image_view\/open/, 1);
    const before = count("view/image_view/open");
    await choose(B);
    await shown(B);
    expect(count("view/image_view/open")).toBe(before + 1);
    expect(await says("i")).not.toContain(GONE);
    mend();
  });

  it("続いた途切れ: つながったら、雲・画像・表が自分で読み直す。選んだ画像と時刻はそのまま", async () => {
    await choose(A);
    await shown(A);
    cut(/^(?!alive)/);
    await choose(B);
    await panel("c").locator(".cloudLoad").click();
    await page.evaluate(() => {
      const { dash } = (window as unknown as Win).__analysis;
      dash.putPanel({ ...(dash.blankPanel("table") as unknown as object), id: "t", title: "通報", data: "", text: "SELECT COUNT(*) AS n FROM TBL_ALERT_LOG", x: 8, y: 0, w: 4, h: 5 });
    });
    for (const id of ["i", "c", "t"]) await expect.poll(() => says(id), { timeout: 15_000 }).toContain(GONE);
    mend();
    for (const id of ["i", "c", "t"]) await expect.poll(() => says(id), { timeout: 20_000 }).not.toContain(GONE);
    await shown(B);
    await expect.poll(() => says("t"), { timeout: 15_000 }).toMatch(/^通報\s+n\s+\d+$/);
    expect(await panel("i").locator("select[aria-label=表示する画像]").inputValue()).toBe(`image:${B}`);
    // つながりは切れていない: 起動待ちは出さない
    expect(await page.locator("#mikageAway").count()).toBe(0);
  });

  it("雲の時刻を送る途中の途切れ: その時刻のまま読み直す", async () => {
    const time = panel("c").locator(".cloudTime");
    cut(/^view\/cloud_map\/frame/);
    await panel("c").locator(".cloudNext").click();
    await panel("c").locator(".cloudNext").click();
    const index = await time.getAttribute("data-index");
    await expect.poll(() => says("c"), { timeout: 15_000 }).toContain(GONE);
    mend();
    await expect.poll(() => says("c"), { timeout: 20_000 }).not.toContain(GONE);
    await expect.poll(() => time.getAttribute("data-drawn")).toBe("1");
    expect(await time.getAttribute("data-index")).toBe(index);
  });

  it("画像のタイルだけの途切れ: 開き直さず、タイルを読み直す", async () => {
    const opens = count("view/image_view/open");
    cut(/^view\/image_view\/tile/);
    await panel("i").locator("button[title=画像の全体を表示]").click();
    const box = (await panel("i").locator(".imageMap").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -300);
    await expect.poll(() => says("i"), { timeout: 15_000 }).toContain(`画像のタイル: ${GONE}`);
    const tiles = count("view/image_view/tile");
    mend();
    await expect.poll(() => says("i"), { timeout: 20_000 }).not.toContain(GONE);
    await expect.poll(() => count("view/image_view/tile"), { timeout: 15_000 }).toBeGreaterThan(tiles);
    expect(count("view/image_view/open")).toBe(opens);
  });

  it("途切れは監査ログに残す（QGIS は起動したまま、どの窓口か）", async () => {
    await expect.poll(() => told.filter((e) => e.message?.startsWith("MIKAGE への通信の途切れ")).map((e) => e.name), { timeout: 10_000 }).toEqual(
      expect.arrayContaining(["mikage/view/cloud_map/frame", "mikage/view/image_view/tile"]));
    expect(errors).toEqual([]);
  });
});
