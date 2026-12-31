// ダッシュボードのページの時刻（2026-12-26）: 上の欄（任意）・パネルごとの連動の付け外し・データの NOW()・選んだ行の日時へ動かす・
// 雲量マップの内挿と過ぎた日・再生。雲量は模擬の NOAA（tests/e2e/noaa.ts）、値は時刻だけで決まる。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { HOUR, type Noaa, mockNoaa } from "./noaa";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const DAY = 24 * HOUR;
let browser: Browser;
let page: Page;
let server: ChildProcess;
let noaa: Noaa;
const errors: string[] = [];
const writes: string[] = [];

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

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
type PanelOf = { id: string; clock?: boolean; clockFrom?: string };
type LayoutOf = { clockBar?: boolean; data: { name: string; clock?: boolean }[]; panels: PanelOf[] };
const layout = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.peek() as unknown) as Promise<LayoutOf>;
const panelOf = async (id: string) => (await layout()).panels.find((p) => p.id === id)!;
const box = (id: string) => page.locator(`section[data-panel=${id}]`);
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
/** パネルの答えの、はじめの行のはじめの値。 */
const valueOf = (id: string) => page.evaluate((x) => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { answer?: { rows: unknown[][] } }>;
  return String(r[x]?.answer?.rows[0]?.[0] ?? "");
}, id);

/** 日本時間の文字（YYYY-MM-DD HH:MM）と、時刻。 */
const jst = (ms: number) => new Date(ms + 9 * HOUR).toISOString().slice(0, 16).replace("T", " ");
const msOf = (text: string) => Date.parse(`${text.replace(" ", "T").slice(0, 19)}+09:00`);
/** 明日の 10:20（日本時間）。 */
const TOMORROW = msOf(`${jst(Date.now() + DAY).slice(0, 10)} 10:20:00`);

const bar = () => page.locator(".clockBar");
const modeOf = () => bar().getAttribute("data-mode");
const pageAt = async () => Number(await bar().getAttribute("data-at"));
const near = (at: number, to: number, ms = 60_000) => expect(Math.abs(at - to)).toBeLessThan(ms);
const cloud = () => box("cloud").locator(".cloudTime");
const cloudAt = async () => Number(await cloud().getAttribute("data-at"));
const drawn = () => expect.poll(() => cloud().getAttribute("data-drawn"), { timeout: 20_000 }).toBe("1");
const clockText = async () => (await box("clock").locator(".clockTime").first().innerText()).slice(0, 5);
/** 時計が実際の時刻のまま（10:20 に走ることもあるので、「10:20 でない」では確かめられない。分の変わり目は前の分も可）。 */
const realClock = () => expect.poll(async () => { const now = Date.now(); return [now - 60_000, now].map((x) => jst(x).slice(11)).includes(await clockText()); }).toBe(true);
/** 上の欄の日時に入れる。 */
const setTime = (ms: number) => page.locator("input[aria-label='ページの時刻の日時']").fill(jst(ms).replace(" ", "T"));
/** パネルの「…」のメニューの項目を押す（付け外し）。 */
async function menu(id: string, item: string) {
  await box(id).locator("button[aria-haspopup=menu]").first().click();
  await page.getByRole("menuitemcheckbox", { name: item }).click();
  await page.locator("[role=menu]").waitFor({ state: "detached" });
}
/** 地図に出ている雲量（%）。 */
async function cover(): Promise<number> {
  const r = (await box("map").locator(".ol-viewport").boundingBox())!;
  await page.mouse.move(r.x + r.width / 2 + 5, r.y + r.height / 2);
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  const tip = box("map").getByText(/雲量（%）: \d+/);
  await tip.waitFor({ timeout: 5_000 });
  return Number((await tip.innerText()).match(/雲量（%）: (\d+)/)![1]);
}

/** 雲量: 偶数の時（UTC）は 20 %、奇数の時は 60 %。 */
const coverAt = (time: number) => (Math.round(time / HOUR) % 2 ? 60 : 20);

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.location().url.includes("noaa-gfs")) errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  noaa = await mockNoaa(page, coverAt, (t) => Math.round(t / HOUR) % 2);
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await page.evaluate(() => {
    ((window as unknown as Win).__analysis.S.cfg as { raw: Record<string, unknown> }).raw.cloudForecast = { url: "https://api.open-meteo.com/v1/forecast", label: "Open-Meteo" };
  });
  await toView(page, "#viewDashboard");
  await page.waitForSelector("#dashNew");
  await page.evaluate(() => {
    const d = (window as unknown as Win).__analysis.dash;
    const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, build: null, data: "", link: "filter", text: "" };
    const view = (id: string, part: string, at: Record<string, number>, opts = {}) => ({ ...base, id, kind: "view", title: id, ...at, view: { part, opts } });
    d.create([
      { ...base, id: "map", kind: "map", title: "地図", x: 0, y: 0, w: 5, h: 6, mapOpts: { legend: true } },
      view("cloud", "cloud_map", { x: 5, y: 0, w: 4, h: 6 }),
      view("clock", "clock", { x: 9, y: 0, w: 3, h: 3 }, { face: "digital", clocks: [{ zone: "Asia/Tokyo" }] }),
      { ...base, id: "sat", kind: "table", title: "衛星の位置", x: 9, y: 3, w: 3, h: 3, text: "SELECT NOW() AS T, SAT_LON(TLE_LINE1, TLE_LINE2) AS LON, SAT_NAME FROM TBL_SATELLITE ORDER BY 3" },
      { ...base, id: "days", kind: "number", title: "今日", x: 9, y: 6, w: 3, h: 3, data: "日数", text: "SELECT * FROM 日数" },
      { ...base, id: "cover", kind: "number", title: "今の雲量", x: 9, y: 9, w: 3, h: 2, text: "SELECT CLOUD_COVER(139.7, 35.3) AS C, COUNT(*) AS N FROM TBL_SATELLITE" },
      { ...base, id: "images", kind: "table", title: "画像", x: 0, y: 6, w: 9, h: 5, data: "画像", text: "SELECT IMG_ID, ACQ_TIME FROM 画像 ORDER BY ACQ_TIME DESC" },
    ], [
      { name: "日数", lang: "sql", text: "SELECT NOW() AS T, COUNT(*) AS N FROM TBL_SATELLITE", key: "" },
      { name: "画像", lang: "sql", text: "SELECT IMG_ID, ACQ_TIME FROM TBL_IMAGE_CATALOG", key: "IMG_ID" },
    ]);
  });
  await settled();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("ページの時刻", () => {
  it("開いたときは今に追従。上の欄は「設定…」で出したときだけ", async () => {
    await drawn();
    expect(await bar().count()).toBe(0);
    near(await cloudAt(), Date.now());
    await page.getByRole("button", { name: "設定…" }).click();
    await page.getByText("上部に時刻の欄を表示").click();
    await page.getByRole("dialog").getByRole("button", { name: "反映" }).click();
    await bar().waitFor();
    expect(await modeOf()).toBe("live");
    near(await pageAt(), Date.now());
    expect((await layout()).clockBar).toBe(true);
    expect(await page.locator(".clockLive").innerText()).toBe("現在に追従中");
  });

  it("時刻を選ぶと、連動したパネル（雲量マップ・衛星の位置）だけがその時刻に。時計・データは実際の時刻のまま", async () => {
    await setTime(TOMORROW);
    await expect.poll(modeOf).toBe("at");
    expect(await pageAt()).toBe(TOMORROW);
    await expect.poll(cloudAt).toBe(TOMORROW);
    await drawn();
    // 10:20 は 10:00（UTC 1 時 = 60 %）と 11:00（20 %）の間の 3 分の 1
    expect(await box("cloud").locator(".cloudFrom").innerText()).toMatch(/^10:00 と 11:00 の予報から内挿・予報 \+\d+ h$/);
    near(await cover(), 47, 2);
    await expect.poll(() => valueOf("sat")).toBe(`${jst(TOMORROW)}:00`);
    expect(await box("sat").locator(".clockMark").innerText()).toBe(jst(TOMORROW).slice(5));
    // 日時を省いた CLOUD_COVER は、いちばん近い予報の時刻（10:00）の値。まだ読んでいない時刻は、読めてから
    await expect.poll(() => valueOf("cover")).toBe("60");
    await setTime(TOMORROW + 3 * HOUR);
    await expect.poll(() => valueOf("cover")).toBe("20");
    await setTime(TOMORROW);
    near(msOf(await valueOf("days")), Date.now(), 180_000);
    await realClock();
    // 今に戻る
    await page.click(".clockLive");
    await expect.poll(async () => Math.abs((await cloudAt()) - Date.now())).toBeLessThan(60_000);
    await expect.poll(async () => Math.abs(msOf(await valueOf("sat")) - Date.now())).toBeLessThan(90_000);
    expect(await box("sat").locator(".clockMark").count()).toBe(0);
  });

  it("パネルごとに付け外し: 時計を付ける・雲量マップを外す", async () => {
    await menu("clock", "ページの時刻に連動");
    await menu("cloud", "ページの時刻に連動");
    expect([(await panelOf("clock")).clock, (await panelOf("cloud")).clock]).toEqual([true, false]);
    await setTime(TOMORROW);
    await expect.poll(clockText).toBe("10:20");
    // 外した雲量マップは、自分のスライダーの予報の時刻のまま
    expect(await cloud().getAttribute("data-linked")).toBe("0");
    near(await cloudAt(), Date.now(), 31 * 60_000);
    await drawn();
    expect([20, 60]).toContain(await cover());
    // 戻すと、構成には残らない（はじめのとおり）
    await menu("clock", "ページの時刻に連動");
    await menu("cloud", "ページの時刻に連動");
    expect([(await panelOf("clock")).clock, (await panelOf("cloud")).clock]).toEqual([undefined, undefined]);
    await expect.poll(cloudAt).toBe(TOMORROW);
    await realClock();
  });

  it("データごとに、NOW() をページの時刻か実際の時刻か", async () => {
    await page.click("#dashData");
    const select = page.locator("select[aria-label='NOW() の時刻']");
    await expect.poll(() => select.count()).toBe(1); // NOW() を使う「日数」だけ
    await select.selectOption({ label: "ページの時刻" });
    await page.click("#dataApply");
    expect((await layout()).data.map((d) => d.clock)).toEqual([true, undefined]);
    await expect.poll(() => valueOf("days"), { timeout: 20_000 }).toBe(`${jst(TOMORROW)}:00`);
    // 時刻を動かすと読み直し、今に戻すと今に
    await page.click(".clockNext");
    await expect.poll(() => valueOf("days"), { timeout: 20_000 }).toBe(`${jst(TOMORROW + HOUR)}:00`);
    await page.click(".clockLive");
    await expect.poll(async () => Math.abs(msOf(await valueOf("days")) - Date.now()), { timeout: 20_000 }).toBeLessThan(90_000);
  });

  it("選んだ行の日時へは、そう決めたパネルだけが動かす。過ぎた日の雲量はその日の予報から。選択を外すと今に", async () => {
    const row = box("images").locator("tbody tr[data-row]").first();
    await row.click();
    await page.waitForTimeout(500);
    expect(await modeOf()).toBe("live");
    await row.click(); // 選択を外す
    await menu("images", "選択した行の日時へページの時刻を変更");
    expect((await panelOf("images")).clockFrom).toBe("*");
    const taken = msOf((await row.locator("td").nth(1).innerText()).trim());
    await row.click();
    await expect.poll(modeOf).toBe("at");
    expect(await pageAt()).toBe(taken);
    expect(await page.locator(".clockWhy").innerText()).toMatch(/^「画像」で選択した /);
    await expect.poll(cloudAt).toBe(taken);
    await drawn();
    const hour = Math.floor(taken / HOUR) * HOUR;
    near(await cover(), coverAt(hour) + ((coverAt(hour + HOUR) - coverAt(hour)) * (taken - hour)) / HOUR, 2);
    if (taken < noaa.run - DAY) expect(noaa.asked.some((x) => x.run < noaa.run && x.run + x.hour * HOUR === hour)).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(modeOf).toBe("live");
  });

  it("予報の外の時刻は何も描かず「予報なし」", async () => {
    await setTime(Date.now() + 40 * DAY);
    await box("cloud").locator(".cloudNone").waitFor();
    expect(await box("cloud").locator(".cloudNone").innerText()).toMatch(/^予報なし（.+〜.+ の予報あり）$/);
    await expect.poll(() => box("map").getByText("雲量 60 %").count()).toBe(0);
    await page.click(".clockLive");
    await drawn();
  });

  it("再生: 1 秒で選んだ分だけ進み、雲量マップ・衛星の位置も一緒に。止めるとその時刻", async () => {
    await page.selectOption(".clockBar select[aria-label='再生の速さ']", { label: "1 秒で 1 時間" });
    const before = await pageAt();
    await page.click(".clockPlay");
    expect(await modeOf()).toBe("play");
    await expect.poll(pageAt, { timeout: 20_000 }).toBeGreaterThan(before + 2 * HOUR);
    await page.click(".clockPlay");
    expect(await modeOf()).toBe("at");
    const at = await pageAt();
    await expect.poll(cloudAt).toBe(at);
    await drawn();
    await expect.poll(async () => msOf(await valueOf("sat"))).toBe(Math.floor(at / 1000) * 1000);
    await page.waitForTimeout(1200);
    expect(await pageAt()).toBe(at);
  });

  it("欄を出さないときは、今でない時刻だけを選択の行に出し、そこで今に戻せる。時刻は構成に残さない", async () => {
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.setClockBar(false));
    expect(await bar().count()).toBe(0);
    await page.locator(".clockChip").waitFor();
    expect(JSON.stringify(await layout())).not.toMatch(/pageClock|"at"/);
    await page.click("button[aria-label='ページの時刻を現在に戻す']");
    await expect.poll(() => page.locator(".clockChip").count()).toBe(0);
    near(await cloudAt(), Date.now());
  });

  it("書き込みなし・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
