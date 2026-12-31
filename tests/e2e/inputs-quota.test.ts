// 入力の部品「年間撮像上限」（チームの配分。2026-12-19）を、MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで
// 立てたもの）から開いたダッシュボードで。上限の帯とチームの行、チームの残りを別のチームへマウスでドラッグして移す（枚数・理由）、
// 「配分を設定…」、去年は見るだけ。書くのは MIKAGE（の窓口）。
// テストが模擬サーバーに足したもの・部品が書いたものは終わりに戻す（ほかのテストの数を変えない）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
const REST = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services`;
const SHOTS = `${REST}/Requests/FeatureServer/3`;
const SHARES = `${REST}/Requests/FeatureServer/7`;
const LOG = `${REST}/Requests/FeatureServer/8`;
const SPOT = "SAR-Y（スポットライト）";
let browser: Browser;
let page: Page;
let server: ChildProcess;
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

type Win = { __analysis: { S: { cfg: unknown } } };
type Feature = { attributes: Record<string, string | number | null>; geometry?: { rings?: number[][][] } };

async function rowsOf(layer: string, where = "1=1"): Promise<Feature[]> {
  const q = new URLSearchParams({ where, outFields: "*", returnGeometry: "false", f: "json" });
  const r = await fetch(`${layer}/query?${q}`);
  return ((await r.json()) as { features: Feature[] }).features;
}

/** 模擬サーバーに書く（テストの準備と後片付けだけ。ページは書かない）。 */
async function edit(layer: string, edits: { adds?: Feature[]; updates?: Feature[]; deletes?: number[] }): Promise<void> {
  const body = new URLSearchParams({ f: "json" });
  if (edits.adds) body.set("adds", JSON.stringify(edits.adds));
  if (edits.updates) body.set("updates", JSON.stringify(edits.updates));
  if (edits.deletes) body.set("deletes", edits.deletes.join(","));
  const r = await fetch(`${layer}/applyEdits`, { method: "POST", body });
  expect(r.ok).toBe(true);
}

async function removeWhere(layer: string, where: string): Promise<void> {
  const oids = (await rowsOf(layer, where)).map((f) => Number(f.attributes.OBJECTID));
  if (oids.length) await edit(layer, { deletes: oids });
}

async function addPart(id: string) {
  await page.click("#dashAddPanel");
  await page.click(`#addInput-${id}`);
  const part = page.locator(`.inputPart[data-part=${id}]`);
  await part.waitFor({ timeout: 60_000 });
  return part;
}

const said = (text: string) => page.waitForSelector(`text=${text}`, { timeout: 30_000 });
const sharesNow = async () => Object.fromEntries((await rowsOf(SHARES, "SENSOR = 'SAR-Y'")).map((f) => [f.attributes.REQUEST_GROUP, f.attributes.SHARE_SCENES]));

/** 今日（日本時間）の「YYYY-MM-DD」。 */
const today = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
const ring = [[139.85, 35.35], [139.9, 35.35], [139.9, 35.4], [139.85, 35.4], [139.85, 35.35]];
const shot = (id: string, team: string | null, scenes: number): Feature => ({
  attributes: { SHOT_ID: id, TARGET_DAY: today(), SYSTEM: "SAR-Y", SATELLITE: "SAR-Y 1", SENSOR: "SAR-Y", SENSOR_MODE: "スポットライト", SCENES: scenes,
    SHOT_COUNT: 1, CAPTURED: "撮像済み", REQUEST_GROUP: team },
  geometry: { rings: [ring] },
});

/** 行を別の行へマウスでドラッグ（少しずつ動かす: ページはポインターの動きで行を決める）。 */
async function dragTo(from: Locator, to: Locator): Promise<void> {
  await page.locator('.inputPart[data-part=quota] button[aria-label="最新を取得"]:not([disabled])').waitFor();
  await from.scrollIntoViewIfNeeded();
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + 30, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 40, a.y + a.height / 2 + 8, { steps: 3 });
  await page.mouse.move(b.x + 30, b.y + b.height / 2, { steps: 10 });
  await page.mouse.up();
}

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
});

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("年間撮像上限", () => {
  it("帯とチームの行、ドラッグで配分を移す、配分を設定、去年は見るだけ", async () => {
    const before = await rowsOf(SHARES);
    await edit(SHOTS, { adds: [shot("E2E-Q-1", "第1班", 140), shot("E2E-Q-2", "第2班", 126), shot("E2E-Q-3", null, 10)] });
    try {
      const part = await addPart("quota");
      const card = part.locator(`.quotaCard[data-quota-label="${SPOT}"]`);
      const row = (team: string) => card.locator(`[data-team="${team}"]`);
      const left = async (team: string) => Number(await row(team).locator(".quotaLeft").textContent());
      await card.waitFor({ timeout: 60_000 });
      // 上限 400・撮像済み 276 → 残り 124。第1班 150 − 140 = 10、第2班 150 − 126 = 24、未配分 100 − 10（チームなし）= 90
      await card.locator(".quotaRest:has-text('残り 124 枚')").waitFor();
      expect([await left("第1班"), await left("第2班"), await left("")]).toEqual([10, 24, 90]);
      expect(await part.locator(".quotaCard").count()).toBe(3);
      await part.locator("text=上限なし（集計のみ）").waitFor();

      // 第2班の残りを第1班へドラッグ → 枚数と理由 → 移す
      await dragTo(row("第2班"), row("第1班"));
      await page.locator("[role=dialog] >> text=第2班（残り 24）→ 第1班（残り 10）").waitFor();
      await page.locator("input[aria-label=移動する枚数]").fill("30");
      await page.locator("[role=dialog] >> text=移動できるのは「第2班」の残り 24 枚まで").waitFor();
      await page.locator("input[aria-label=移動する枚数]").fill("10");
      await page.locator("[role=dialog] >> text=移動後: 第2班 残り 14・第1班 残り 20").waitFor();
      await page.locator("input[aria-label=移動の理由]").fill("e2e 撮像の集中");
      await page.locator("[role=dialog] button:has-text('移動')").click();
      await said("第2班 → 第1班 10 枚");
      await card.locator("[data-team='第1班'] .quotaLeft:text-is('20')").waitFor();
      expect(await sharesNow()).toEqual({ "第1班": 160, "第2班": 140 });
      await part.locator(".quotaLog >> text=第2班 → 第1班 10 枚（SAR-Y スポットライト）理由: e2e 撮像の集中").waitFor();

      // 配分を設定: 第2班を 130 に（未配分が 10 増える）
      await card.locator("button.quotaSet").click();
      await page.locator("input[aria-label=第2班の配分]").fill("130");
      await page.locator("[role=dialog] >> text=合計 290 枚・未配分 110 枚").waitFor();
      await page.locator("input[aria-label=配分の理由]").fill("e2e 配分の見直し");
      await page.locator("[role=dialog] button:has-text('保存')").click();
      await said("年の配分を設定");
      await card.locator("[data-team=''] .quotaLeft:text-is('100')").waitFor();
      expect(await sharesNow()).toEqual({ "第1班": 160, "第2班": 130 });
      const log = (await rowsOf(LOG, "REASON LIKE 'e2e%'")).map((f) => `${f.attributes.ACTION} ${f.attributes.FROM_GROUP ?? ""}→${f.attributes.TO_GROUP ?? ""} ${f.attributes.ACTOR}`).sort();
      expect(log).toEqual(["移す 第2班→第1班 root", "設定 → root"]);

      // 去年は見るだけ（配分を設定…なし）
      await part.locator("select[aria-label=年]").selectOption("-1");
      await part.locator("text=昨年の配分は表示のみ").waitFor();
      expect(await part.locator("button.quotaSet").count()).toBe(0);
      expect(errors).toEqual([]);
      expect(writes).toEqual([]);
    } finally {
      await removeWhere(SHOTS, "SHOT_ID LIKE 'E2E-Q-%'");
      await removeWhere(LOG, "REASON LIKE 'e2e%'");
      const now = await rowsOf(SHARES);
      const kept = new Set(before.map((f) => f.attributes.OBJECTID));
      const extra = now.filter((f) => !kept.has(f.attributes.OBJECTID)).map((f) => Number(f.attributes.OBJECTID));
      if (extra.length) await edit(SHARES, { deletes: extra });
      const gone = before.filter((f) => !now.some((g) => g.attributes.OBJECTID === f.attributes.OBJECTID));
      await edit(SHARES, { updates: before.filter((f) => !gone.includes(f)).map((f) => ({ attributes: f.attributes })), ...(gone.length ? { adds: gone.map((f) => ({ attributes: { ...f.attributes, OBJECTID: null } })) } : {}) });
    }
  });
});
